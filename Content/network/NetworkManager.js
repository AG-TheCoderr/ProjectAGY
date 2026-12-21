import * as THREE from 'three';
import { CombatValidator } from './CombatValidator.js';
import { RemotePlayer } from './RemotePlayer.js';
import { COMPACT_STATE_LEN, createReusableStateObject, packCompactState, unpackCompactState } from './NetworkProtocol.js';
import { getConfiguredServerWsUrl, isLocalDevHost } from '../engine/config/ReleaseConfig.js';
import { eventBus } from '../engine/events/GameEventBus.js';
import { GameEvents } from '../engine/events/GameEvents.js';

const round2 = (v) => Math.round(v * 100) * 0.01;
const round3 = (v) => Math.round(v * 1000) * 0.001;
const round4 = (v) => Math.round(v * 10000) * 0.0001;

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeAvatarSrc(raw, fallback = '') {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    const trimmed = raw.trim();
    if (/^data:image\/(webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^data:image\/svg\+xml[;,]/i.test(trimmed)) {
        if (/<script|javascript:|foreignObject|\bon[a-z]+\s*=/i.test(trimmed)) return fallback;
        return trimmed.replace(/["`]/g, '%22');
    }
    return fallback;
}

/**
 * NetworkManager
 *
 * Dual-Transport 1v1 Multiplayer Orchestrator for Project A.G.Y / Aethoria:
 * - Transport 1: WebSocket Server (`ws`) for instant Quick-Match Queue + Room Codes + neutral server authority
 * - Transport 2: PeerJS WebRTC DataChannel (`p2p`) for 100% serverless static hosting (GitHub Pages / Netlify)
 * - Automatic fallback from `ws` to `p2p` if no WebSocket server is reachable
 * - Enforces `CombatValidator` (velocity clamping, blade tether clamping, reach check, rate limit, 120ms clash window)
 */
export class NetworkManager {
    constructor(gameEngine, config = {}) {
        this.engine = gameEngine;
        const prof = (typeof window !== 'undefined' && typeof window.getPlayerProfile === 'function')
            ? window.getPlayerProfile()
            : null;
        this.config = {
            mode: config.mode || 'quick',          // 'quick' | 'host' | 'join'
            p2pRole: config.p2pRole || null,       // optional 'host' | 'join' override for PeerJS
            preferSameWifiP2P: Boolean(config.preferSameWifiP2P),
            roomCode: String(config.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6),
            transport: config.transport || 'auto', // 'auto' | 'ws' | 'p2p'
            serverUrl: config.serverUrl || this._getDefaultWsUrl(),
            playerName: config.playerName || (prof && prof.callsign) || 'RONIN',
            playerTag: config.playerTag || (prof && prof.tag) || '0001',
            playerTitle: config.playerTitle || (prof && prof.title) || 'ASHEN BLADE',
            playerAccent: config.playerAccent || (prof && prof.accent) || 'Crimson',
            playerAvatar: config.playerAvatar || (prof && prof.avatarDataUrl) || ''
        };
        this.opponentProfile = {
            name: (config.opponentProfile && config.opponentProfile.name) || 'OPPONENT',
            tag: (config.opponentProfile && config.opponentProfile.tag) || '',
            title: (config.opponentProfile && config.opponentProfile.title) || 'CHALLENGER',
            accent: (config.opponentProfile && config.opponentProfile.accent) || 'Crimson',
            avatar: (config.opponentProfile && config.opponentProfile.avatar) || ''
        };

        this.activeTransport = null; // 'ws' | 'p2p'
        this.ws = null;
        this.peer = null;
        this.p2pConn = null;
        this.isHost = false;
        this._disposed = false;
        this._connectGeneration = 0;
        this._pendingAbortFns = new Set();
        this.localId = 'p_' + Math.random().toString(36).substring(2, 9);
        this.localSlot = typeof config.slot === 'number' ? config.slot : 0;
        this.roomCode = this.config.roomCode || this._generateRoomCode();

        this.validator = new CombatValidator();     // Used by Host in P2P mode
        this.peerValidator = new CombatValidator(); // Used by Guest in P2P mode to cross-check Host sanity
        this.remotePlayers = new Map();             // id -> RemotePlayer
        this._remoteList = [];                      // Zero-GC mirrored array for per-frame loops

        this.sendInterval = 1 / 60; // 60 Hz outbound state tick for smooth 1v1 duels
        this._sendAccumulator = 0;
        this.pingMs = 0;
        this._lastPingSent = 0;
        this._pingTimer = null;
        this._roundResetTimeout = null;
        this._copyResetTimer = null;
        this.scores = { 0: 0, 1: 0 };

        // Dirty-check cache for _updateHudHealth() so 60Hz state packets never thrash DOM styles
        this._lastHudMyHp = '';
        this._lastHudOppHp = '';
        this._lastHudScore = '';
        this._lastHudOppName = '';

        this._tempSwordWorldPos = new THREE.Vector3();
        this._tempSwordWorldQuat = new THREE.Quaternion();
        this._tempBladeBase = new THREE.Vector3();
        this._tempBladeTip = new THREE.Vector3();
        this._tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
        this._spawnRaycaster = new THREE.Raycaster();
        this._spawnRayOrigin = new THREE.Vector3();
        this._spawnRayDown = new THREE.Vector3(0, -1, 0);

        // Pre-allocated state objects & compact 43-number wire array for zero-GC 60Hz outbound/inbound sync
        this._outboundState = createReusableStateObject();
        this._inboundState = createReusableStateObject();
        this._compactOutbound = new Array(COMPACT_STATE_LEN).fill(0);
        this._outboundPacket = {
            type: 's',
            id: this.localId,
            d: this._compactOutbound
        };

        this._createDuelHud();
    }

    _getDefaultWsUrl() {
        const configured = getConfiguredServerWsUrl();
        if (configured) return configured;
        const proto = (typeof window !== 'undefined' && window.location.protocol === 'https:') ? 'wss:' : 'ws:';
        const host = (typeof window !== 'undefined' && window.location.hostname) ? window.location.hostname : 'localhost';
        const port = (typeof window !== 'undefined' && window.location.port) ? window.location.port : '';
        if (typeof window !== 'undefined' && window.location.protocol === 'https:' && !port) {
            return `${proto}//${host}`;
        }
        if (port && port !== '5500' && port !== '3000' && port !== '5173') {
            return `${proto}//${host}:${port}`;
        }
        return `${proto}//${host}:8080`;
    }

    _getWsCandidates() {
        const candidates = [];
        const configured = getConfiguredServerWsUrl(this.config.serverUrl);
        if (configured) {
            candidates.push(configured);
        } else if (this.config.serverUrl && !this.config.serverUrl.includes(':undefined')) {
            candidates.push(this.config.serverUrl);
        }

        const isStaticCloudHost = typeof window !== 'undefined' && /github\.io|netlify\.app|vercel\.app|pages\.dev/i.test(window.location.hostname);
        if (isStaticCloudHost) {
            // Static hosts never run local WebSockets; only probe configured Render/cloud backend
            return Array.from(new Set(candidates));
        }

        const proto = (typeof window !== 'undefined' && window.location.protocol === 'https:') ? 'wss:' : 'ws:';
        const host = (typeof window !== 'undefined' && window.location.hostname) ? window.location.hostname : 'localhost';
        const port = (typeof window !== 'undefined' && window.location.port) ? window.location.port : '';

        if (typeof window !== 'undefined' && window.location.protocol === 'https:' && !port) {
            candidates.push(`${proto}//${host}`);
        } else if (port === '8080') {
            candidates.push(`${proto}//${host}:8080`);
        } else {
            if (port && port !== '5500' && port !== '3000' && port !== '5173') {
                candidates.push(`${proto}//${host}:${port}`);
            }
            candidates.push(`${proto}//${host}:8080`);
        }
        if (isLocalDevHost() && host !== '127.0.0.1' && host !== 'localhost') {
            candidates.push(`${proto}//127.0.0.1:8080`);
            candidates.push(`${proto}//localhost:8080`);
        }
        return Array.from(new Set(candidates));
    }

    _generateRoomCode() {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let code = '';
        for (let i = 0; i < 4; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        return code;
    }

    _isConnectStale(gen) {
        return Boolean(this._disposed || gen !== this._connectGeneration);
    }

    /**
     * Synchronously aborts any in-flight WebSocket probes, PeerJS handshakes,
     * and delayed connection timers so leaving a duel mid-connect can never
     * trigger a late join or spawn a remote opponent.
     */
    cancelPendingConnections() {
        this._connectGeneration++;
        if (this._pendingAbortFns.size > 0) {
            const fns = Array.from(this._pendingAbortFns);
            this._pendingAbortFns.clear();
            for (let i = 0; i < fns.length; i++) {
                try { fns[i](); } catch (_) {}
            }
        }
    }

    /**
     * Cancels pending connections, closes active transports, and purges stale opponents.
     * @param {string} [statusText='DISCONNECTED']
     */
    disconnect(statusText = 'DISCONNECTED') {
        this.cancelPendingConnections();
        this._stopPingLoop();
        clearTimeout(this._roundResetTimeout);
        this._roundResetTimeout = null;

        if (this.ws) {
            const sock = this.ws;
            this.ws = null;
            try {
                sock.onopen = null;
                sock.onmessage = null;
                sock.onerror = null;
                sock.onclose = null;
                sock.close();
            } catch (_) {}
        }
        if (this.p2pConn) {
            const conn = this.p2pConn;
            this.p2pConn = null;
            try { conn.close(); } catch (_) {}
        }
        if (this.peer) {
            const peer = this.peer;
            this.peer = null;
            try { peer.destroy(); } catch (_) {}
        }

        this.activeTransport = null;
        this.pingMs = 0;
        this._clearAllRemotePlayers();
        if (!this._disposed) {
            this._updateHudPing();
            this._updateHudStatus(statusText);
        }
    }

    async connect() {
        if (this._disposed) return false;
        // Close any active transport before starting a fresh connection attempt
        if (this.ws || this.peer || this.p2pConn) {
            this.disconnect('RECONNECTING...');
        } else {
            this.cancelPendingConnections();
        }
        const gen = this._connectGeneration;

        this._updateHudStatus('CONNECTING TO DUEL ARENA...');
        const isStaticCloudHost = typeof window !== 'undefined' && /github\.io|netlify\.app|vercel\.app|pages\.dev/i.test(window.location.hostname);
        const hasConfiguredRender = Boolean(getConfiguredServerWsUrl(this.config.serverUrl));

        // Same-Wi-Fi direct low-latency WebRTC P2P path (falls back cleanly to Render WS if AP-isolated)
        if (this.config.preferSameWifiP2P && this.config.transport === 'auto') {
            this._updateHudStatus('SAME WI-FI DETECTED · DIRECT P2P LINK...');
            const p2pOk = await this._connectPeerJS({ waitForPeerHandshakeMs: 4500 }, gen);
            if (this._isConnectStale(gen)) return false;
            if (p2pOk) return true;
            console.warn('[NetworkManager] Same-Wi-Fi P2P handshake timed out, falling back to Render WebSocket...');
            if (this.peer) {
                const oldPeer = this.peer;
                this.peer = null;
                this.p2pConn = null;
                try { oldPeer.destroy(); } catch (_) {}
            }
            const wsFallbackOk = await this._tryConnectWebSocket(gen);
            if (this._isConnectStale(gen)) return false;
            if (wsFallbackOk) return true;
            this._updateHudStatus('CONNECTION FAILED · RETRY DUEL');
            return false;
        }

        const preferred = this.config.transport === 'auto'
            ? ((isStaticCloudHost && !hasConfiguredRender) ? 'p2p' : 'ws')
            : this.config.transport;

        if (preferred === 'ws' || preferred === 'auto') {
            const wsOk = await this._tryConnectWebSocket(gen);
            if (this._isConnectStale(gen)) return false;
            if (wsOk) return true;
            if (this.config.transport === 'ws') {
                this._updateHudStatus('SERVER OFFLINE · TRY AUTO OR P2P MODE');
                return false;
            }
            console.warn('[NetworkManager] Dedicated WebSocket server unreachable, attempting PeerJS WebRTC P2P fallback...');
        }

        const p2pOk = await this._connectPeerJS({}, gen);
        if (this._isConnectStale(gen)) return false;
        if (!p2pOk && !this.ws) {
            this._updateHudStatus('SERVER OFFLINE · CHECK CONNECTION OR RETRY');
        }
        return Boolean(p2pOk);
    }

    async _tryConnectWebSocket(gen = this._connectGeneration) {
        const candidates = this._getWsCandidates();
        for (const url of candidates) {
            if (this._isConnectStale(gen)) return false;
            const ok = await this._probeWebSocket(url, gen);
            if (this._isConnectStale(gen)) return false;
            if (ok) {
                this.config.serverUrl = url;
                return true;
            }
        }
        return false;
    }

    _probeWebSocket(url, gen = this._connectGeneration) {
        if (this._isConnectStale(gen)) return Promise.resolve(false);
        return new Promise((resolve) => {
            let settled = false;
            let socket;
            try {
                socket = new WebSocket(url);
            } catch (e) {
                resolve(false);
                return;
            }

            const detachAndClose = () => {
                try {
                    socket.onopen = null;
                    socket.onerror = null;
                    socket.onclose = null;
                    socket.onmessage = null;
                    socket.close();
                } catch (_) {}
            };

            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                this._pendingAbortFns.delete(abortProbe);
                resolve(ok);
            };

            const abortProbe = () => {
                if (settled) return;
                detachAndClose();
                finish(false);
            };
            this._pendingAbortFns.add(abortProbe);

            const probeTimeoutMs = /^wss:\/\//i.test(url) ? 4500 : 1500;
            const timeout = setTimeout(() => {
                if (!settled) {
                    detachAndClose();
                    finish(false);
                }
            }, probeTimeoutMs);

            socket.onopen = () => {
                if (settled || this._isConnectStale(gen)) {
                    detachAndClose();
                    finish(false);
                    return;
                }
                this.ws = socket;
                this.activeTransport = 'ws';
                this._setupWebSocketHandlers(socket, gen);

                const prof = (typeof window !== 'undefined' && typeof window.getPlayerProfile === 'function')
                    ? window.getPlayerProfile()
                    : null;
                const profilePayload = {
                    operatorId: (prof && prof.id) || this.config.operatorId || this.localId,
                    name: this.config.playerName,
                    tag: this.config.playerTag,
                    title: this.config.playerTitle,
                    accent: this.config.playerAccent,
                    avatar: this.config.playerAvatar
                };

                // Send initial lobby join action
                if (this.config.mode === 'quick') {
                    this._sendPacket({ type: 'quick_match', ...profilePayload });
                } else if (this.config.mode === 'host') {
                    this._sendPacket({ type: 'create_room', roomCode: this.roomCode, ...profilePayload });
                } else if (this.config.mode === 'join') {
                    this._sendPacket({ type: 'join_room', roomCode: this.roomCode, slot: this.localSlot, ...profilePayload });
                }
                this._startPingLoop();
                finish(true);
            };

            socket.onerror = () => {
                if (!settled) {
                    detachAndClose();
                    finish(false);
                }
            };

            socket.onclose = () => {
                if (!settled) {
                    finish(false);
                }
            };
        });
    }

    _setupWebSocketHandlers(socket, gen = this._connectGeneration) {
        socket.onmessage = (event) => {
            if (this._isConnectStale(gen) || this.ws !== socket) return;
            let msg;
            try {
                msg = JSON.parse(event.data);
            } catch (_) {
                return;
            }
            this._handleIncomingPacket(msg);
        };

        socket.onerror = () => {
            if (this._isConnectStale(gen) || this.ws !== socket) return;
            this.ws = null;
            try {
                socket.onopen = null;
                socket.onmessage = null;
                socket.onerror = null;
                socket.onclose = null;
                socket.close();
            } catch (_) {}
            this._handleConnectionDropped('DISCONNECTED FROM SERVER');
        };

        socket.onclose = () => {
            if (this._isConnectStale(gen) || this.ws !== socket) return;
            this.ws = null;
            this._handleConnectionDropped('DISCONNECTED FROM SERVER');
        };
    }

    async _loadPeerJSClass() {
        if (typeof window !== 'undefined' && window.Peer) return window.Peer;
        if (typeof globalThis !== 'undefined' && globalThis.Peer) return globalThis.Peer;
        try {
            const mod = await import('https://esm.sh/peerjs@1.5.4');
            return mod.Peer || mod.default;
        } catch (err) {
            console.error('[NetworkManager] Failed to import PeerJS:', err);
            throw err;
        }
    }

    async _connectPeerJS(opts = {}, gen = this._connectGeneration) {
        if (this._isConnectStale(gen)) return false;
        this.activeTransport = 'p2p';
        const waitForPeerHandshakeMs = Number(opts.waitForPeerHandshakeMs) || 0;
        let PeerClass;
        try {
            PeerClass = await this._loadPeerJSClass();
        } catch (_) {
            if (!this._isConnectStale(gen)) {
                this._updateHudStatus('P2P SIGNAL UNAVAILABLE · CHECK CONNECTION');
            }
            return false;
        }
        if (this._isConnectStale(gen)) return false;

        const effectiveMode = this.config.p2pRole
            ? this.config.p2pRole
            : ((this.config.mode === 'join' && this.config.roomCode) ? 'join' : 'host');
        this.isHost = (effectiveMode === 'host');

        // Give host a brief head-start to claim the PeerJS room ID when both players transition simultaneously
        if (!this.isHost && waitForPeerHandshakeMs > 0) {
            const delayOk = await new Promise((resolve) => {
                let done = false;
                const finishDelay = (ok) => {
                    if (done) return;
                    done = true;
                    clearTimeout(t);
                    this._pendingAbortFns.delete(abortDelay);
                    resolve(ok);
                };
                const abortDelay = () => finishDelay(false);
                this._pendingAbortFns.add(abortDelay);
                const t = setTimeout(() => finishDelay(true), 350);
            });
            if (!delayOk || this._isConnectStale(gen)) return false;
        }

        return new Promise((resolve) => {
            let settled = false;
            let peerInstance = null;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                this._pendingAbortFns.delete(abortPeer);
                resolve(ok);
            };
            const abortPeer = () => {
                if (peerInstance) {
                    try { peerInstance.destroy(); } catch (_) {}
                    if (this.peer === peerInstance) this.peer = null;
                    peerInstance = null;
                }
                if (this.p2pConn) {
                    try { this.p2pConn.close(); } catch (_) {}
                    this.p2pConn = null;
                }
                finish(false);
            };
            this._pendingAbortFns.add(abortPeer);

            const timeout = setTimeout(() => {
                if (!settled) {
                    abortPeer();
                }
            }, waitForPeerHandshakeMs > 0 ? Math.max(5000, waitForPeerHandshakeMs + 1500) : 6000);

            if (this.isHost) {
                this.localSlot = 0;
                this.localId = 'host_0';
                const safeCode = String(this.roomCode || '').replace(/[^A-Z0-9]/g, '').slice(0, 6);
                const peerId = `aethoria-duel-${safeCode}`;
                try {
                    peerInstance = new PeerClass(peerId);
                    this.peer = peerInstance;
                } catch (e) {
                    finish(false);
                    return;
                }

                peerInstance.on('open', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) {
                        try { peerInstance.destroy(); } catch (_) {}
                        finish(false);
                        return;
                    }
                    this.validator.initPlayer(this.localId, 0, { x: 0, y: 6, z: 14 });
                    this._applyLocalSpawnSlot(0);
                    this._updateHudStatus(`ROOM CODE: ${safeCode} — WAITING FOR CHALLENGER...`);
                    if (waitForPeerHandshakeMs <= 0) {
                        finish(true);
                    }
                });

                peerInstance.on('connection', (conn) => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) {
                        try { conn.close(); } catch (_) {}
                        return;
                    }
                    if (this.p2pConn && this.p2pConn !== conn) {
                        const prevConn = this.p2pConn;
                        this.p2pConn = conn;
                        try { prevConn.close(); } catch (_) {}
                    } else {
                        this.p2pConn = conn;
                    }
                    this._setupP2PConnection(conn, 'guest_1', () => finish(true), gen);
                });

                peerInstance.on('disconnected', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) return;
                    if (!this.p2pConn || !this.p2pConn.open) {
                        this._handleConnectionDropped(`P2P SIGNAL LOST · ROOM ${this.roomCode}`);
                    }
                });

                peerInstance.on('close', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) return;
                    this.peer = null;
                    this.p2pConn = null;
                    this._handleConnectionDropped(`P2P CLOSED · ROOM ${this.roomCode}`);
                    finish(false);
                });

                peerInstance.on('error', (err) => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) {
                        finish(false);
                        return;
                    }
                    if (err && err.type === 'unavailable-id' && waitForPeerHandshakeMs <= 0) {
                        // If room code already exists, join it as guest!
                        // Null this.peer BEFORE destroy() and clear outer timeout/abort so close handler cannot race
                        clearTimeout(timeout);
                        this._pendingAbortFns.delete(abortPeer);
                        if (this.peer === peerInstance) this.peer = null;
                        const oldPeer = peerInstance;
                        peerInstance = null;
                        try { oldPeer.destroy(); } catch (_) {}
                        this.isHost = false;
                        this.config.mode = 'join';
                        this.config.p2pRole = 'join';
                        this._connectPeerJS(opts, gen).then(finish);
                    } else {
                        if (this.peer === peerInstance) this.peer = null;
                        const badPeer = peerInstance;
                        peerInstance = null;
                        try { badPeer.destroy(); } catch (_) {}
                        finish(false);
                        this._updateHudStatus(`P2P ERROR: ${(err && err.type) || 'SIGNAL'}`);
                    }
                });
            } else {
                this.localSlot = 1;
                this.localId = 'guest_1';
                try {
                    peerInstance = new PeerClass();
                    this.peer = peerInstance;
                } catch (e) {
                    finish(false);
                    return;
                }

                peerInstance.on('open', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) {
                        try { peerInstance.destroy(); } catch (_) {}
                        finish(false);
                        return;
                    }
                    const safeCode = String(this.roomCode || '').replace(/[^A-Z0-9]/g, '').slice(0, 6);
                    const targetPeerId = `aethoria-duel-${safeCode}`;
                    this._updateHudStatus(`CONNECTING TO ROOM ${safeCode}...`);
                    const conn = peerInstance.connect(targetPeerId, { reliable: true });
                    this.p2pConn = conn;
                    this._setupP2PConnection(conn, 'host_0', () => finish(true), gen);
                    if (waitForPeerHandshakeMs <= 0) {
                        finish(true);
                    }
                });

                peerInstance.on('disconnected', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) return;
                    if (!this.p2pConn || !this.p2pConn.open) {
                        this._handleConnectionDropped(`P2P SIGNAL LOST · ROOM ${this.roomCode}`);
                    }
                });

                peerInstance.on('close', () => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) return;
                    this.peer = null;
                    this.p2pConn = null;
                    this._handleConnectionDropped(`P2P CLOSED · ROOM ${this.roomCode}`);
                    finish(false);
                });

                peerInstance.on('error', (err) => {
                    if (this._isConnectStale(gen) || this.peer !== peerInstance) {
                        finish(false);
                        return;
                    }
                    if (this.peer === peerInstance) this.peer = null;
                    const badPeer = peerInstance;
                    peerInstance = null;
                    try { badPeer.destroy(); } catch (_) {}
                    finish(false);
                    this._updateHudStatus(`ROOM ${this.roomCode} NOT FOUND (${(err && err.type) || 'ERR'})`);
                });
            }
        });
    }

    _setupP2PConnection(conn, remotePeerId, onConnected = null, gen = this._connectGeneration) {
        conn.on('open', () => {
            if (this._isConnectStale(gen) || this.p2pConn !== conn) {
                try { conn.close(); } catch (_) {}
                return;
            }
            if (typeof onConnected === 'function') onConnected();
            this._startPingLoop();
            if (this.isHost) {
                this.validator.initPlayer(remotePeerId, 1, { x: 0, y: 6, z: -14 });
                this._spawnOrGetRemotePlayer(remotePeerId, 1, 'CHALLENGER');
                this._sendPacket({
                    type: 'room_joined',
                    roomCode: this.roomCode,
                    yourId: remotePeerId,
                    slot: 1,
                    opponentId: this.localId,
                    opponentSlot: 0,
                    opponentName: this.config.playerName,
                    opponentTag: this.config.playerTag,
                    opponentTitle: this.config.playerTitle,
                    opponentAccent: this.config.playerAccent,
                    opponentAvatar: this.config.playerAvatar
                });
                this._updateHudStatus(`DUEL ACTIVE · P2P ROOM ${this.roomCode}`);
            } else {
                this._sendPacket({
                    type: 'hello_guest',
                    name: this.config.playerName,
                    tag: this.config.playerTag,
                    title: this.config.playerTitle,
                    accent: this.config.playerAccent,
                    avatar: this.config.playerAvatar
                });
            }
        });

        conn.on('data', (data) => {
            if (this._isConnectStale(gen) || this.p2pConn !== conn) return;
            let msg = data;
            if (typeof data === 'string') {
                try {
                    msg = JSON.parse(data);
                } catch (_) {
                    return;
                }
            }
            if (!msg || typeof msg !== 'object') return;
            this._handleIncomingPacket(msg, remotePeerId);
        });

        let dropped = false;
        const onP2PDrop = () => {
            if (dropped || this._isConnectStale(gen) || (this.p2pConn && this.p2pConn !== conn)) return;
            dropped = true;
            if (this.p2pConn === conn) this.p2pConn = null;
            this._handleConnectionDropped(`OPPONENT LEFT · ROOM ${this.roomCode}`);
        };

        conn.on('close', onP2PDrop);
        conn.on('error', onP2PDrop);
    }

    _sendPacket(payload) {
        if (this._disposed) return;
        try {
            if (this.activeTransport === 'ws' && this.ws && this.ws.readyState === 1) {
                this.ws.send(JSON.stringify(payload));
            } else if (this.activeTransport === 'p2p' && this.p2pConn && this.p2pConn.open) {
                this.p2pConn.send(payload);
            }
        } catch (err) {
            console.warn('[NetworkManager] _sendPacket failed:', err);
        }
    }

    _applyOpponentProfileMeta(meta = {}) {
        if (meta.name) this.opponentProfile.name = String(meta.name).replace(/[<>"'`]/g, '').slice(0, 18) || 'CHALLENGER';
        if (meta.tag) this.opponentProfile.tag = String(meta.tag).replace(/[^0-9A-Z#]/gi, '').slice(0, 6);
        if (meta.title) this.opponentProfile.title = String(meta.title).replace(/[<>"'`]/g, '').slice(0, 24);
        if (meta.accent) this.opponentProfile.accent = String(meta.accent).replace(/[<>"'`]/g, '').slice(0, 16);
        if (meta.avatar) this.opponentProfile.avatar = sanitizeAvatarSrc(meta.avatar, '');
        this._updateHudOpponentCard();
    }

    _handleIncomingPacket(msg, senderId = null) {
        if (this._disposed || !msg || !msg.type) return;

        switch (msg.type) {
            case 'room_joined': {
                this.roomCode = msg.roomCode || this.roomCode;
                this.localId = msg.yourId || this.localId;
                this.localSlot = typeof msg.slot === 'number' ? msg.slot : 0;
                this._applyLocalSpawnSlot(this.localSlot);

                if (msg.opponentId) {
                    this._applyOpponentProfileMeta({
                        name: msg.opponentName || 'CHALLENGER',
                        tag: msg.opponentTag || '',
                        title: msg.opponentTitle || 'ASHEN BLADE',
                        accent: msg.opponentAccent || 'Crimson',
                        avatar: msg.opponentAvatar || ''
                    });
                    this._spawnOrGetRemotePlayer(msg.opponentId, msg.opponentSlot ?? (1 - this.localSlot), msg.opponentName || 'CHALLENGER');
                    this._updateHudStatus(`DUEL ACTIVE · ROOM ${this.roomCode}`);
                } else {
                    this._updateHudStatus(`ROOM CODE: ${this.roomCode} — WAITING FOR CHALLENGER...`);
                }
                break;
            }

            case 'hello_guest': {
                if (this.isHost && senderId) {
                    this._applyOpponentProfileMeta({
                        name: msg.name || 'CHALLENGER',
                        tag: msg.tag || '',
                        title: msg.title || 'ASHEN BLADE',
                        accent: msg.accent || 'Crimson',
                        avatar: msg.avatar || ''
                    });
                    const rp = this._spawnOrGetRemotePlayer(senderId, 1, this.opponentProfile.name || 'CHALLENGER');
                    if (rp) {
                        rp.displayName = this.opponentProfile.name || 'CHALLENGER';
                        this._updateHudStatus(`VS ${rp.displayName} · ROOM ${this.roomCode}`);
                    }
                }
                break;
            }

            case 'opponent_joined': {
                const oppId = msg.opponentId || senderId || 'remote_1';
                const oppSlot = typeof msg.slot === 'number' ? msg.slot : (1 - this.localSlot);
                this._applyOpponentProfileMeta({
                    name: msg.name || 'CHALLENGER',
                    tag: msg.tag || '',
                    title: msg.title || 'ASHEN BLADE',
                    accent: msg.accent || 'Crimson',
                    avatar: msg.avatar || ''
                });
                const rp = this._spawnOrGetRemotePlayer(oppId, oppSlot, this.opponentProfile.name || 'CHALLENGER');
                if (rp) {
                    rp.displayName = this.opponentProfile.name || 'CHALLENGER';
                    this._updateHudStatus(`VS ${rp.displayName} · ROOM ${this.roomCode}`);
                }
                break;
            }

            case 'opponent_left': {
                if (msg.opponentId && this.remotePlayers.has(msg.opponentId)) {
                    this._removeRemotePlayer(msg.opponentId);
                } else {
                    this._clearAllRemotePlayers();
                }
                clearTimeout(this._roundResetTimeout);
                this._roundResetTimeout = null;
                this.scores = { 0: 0, 1: 0 };
                this.validator.scores = { 0: 0, 1: 0 };
                this.peerValidator.scores = { 0: 0, 1: 0 };
                this.validator.resetRound();
                this.peerValidator.resetRound();
                // If local player was KO'd/ragdolled when opponent quit mid-banner, recover cleanly
                const localPlayer = this.engine && this.engine.player;
                if (localPlayer && (localPlayer.isDead || localPlayer.health <= 0)) {
                    this._resetLocalPlayerForRound(localPlayer);
                }
                if (typeof document !== 'undefined') {
                    const banner = document.getElementById('duelRoundBanner');
                    if (banner) banner.style.display = 'none';
                }
                this._updateHudHealth();
                this._updateHudStatus(`OPPONENT DISCONNECTED · ROOM ${this.roomCode}`);
                break;
            }

            case 'room_not_found': {
                this._updateHudStatus(`ROOM ${msg.roomCode || this.roomCode} NOT FOUND — HOST NEW ROOM OR QUICK MATCH`);
                break;
            }

            case 'room_full': {
                this._updateHudStatus(`ROOM ${msg.roomCode || this.roomCode} IS FULL (2/2)`);
                break;
            }

            case 'teleport': {
                // Processed by P2P Host Authority
                if (this.activeTransport === 'p2p' && this.isHost && msg.toPos) {
                    const fromId = senderId || msg.id;
                    const res = this.validator.validateTeleport(fromId, msg.toPos, Date.now());
                    if (res.valid) {
                        const teleMsg = { type: 'authoritative_teleport', id: fromId, pos: res.validPos };
                        this._sendPacket(teleMsg);
                        this._handleIncomingPacket(teleMsg, fromId);
                    }
                }
                break;
            }

            case 'authoritative_teleport': {
                const fromId = msg.id || senderId;
                if (!fromId || fromId === this.localId || !msg.pos) break;
                if (this.activeTransport === 'p2p' && !this.isHost) {
                    this.peerValidator.validateTeleport(fromId, msg.pos, Date.now());
                }
                const rp = this.remotePlayers.get(fromId) || this.remotePlayers.values().next().value;
                if (rp && typeof rp.applyTeleport === 'function') {
                    rp.applyTeleport(msg.pos);
                }
                break;
            }

            case 'airborne_dash': {
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const fromId = senderId || msg.id;
                    const res = this.validator.validateAirborneDash(fromId, msg, Date.now());
                    if (res.valid) {
                        const dashMsg = {
                            type: 'authoritative_airborne_dash',
                            id: fromId,
                            platePos: res.platePos,
                            dashDir: res.dashDir,
                            duration: res.duration,
                            scale: res.scale,
                            color: res.color,
                            chainCount: res.chainCount
                        };
                        this._sendPacket(dashMsg);
                        this._handleIncomingPacket(dashMsg, fromId);
                    }
                }
                break;
            }

            case 'authoritative_airborne_dash': {
                const fromId = msg.id || senderId;
                if (!fromId || fromId === this.localId) break;
                if (this.activeTransport === 'p2p' && !this.isHost) {
                    this.peerValidator.validateAirborneDash(fromId, msg, Date.now());
                }
                const rp = this.remotePlayers.get(fromId) || this.remotePlayers.values().next().value;
                if (rp && typeof rp.spawnAirbornePlate === 'function') {
                    rp.spawnAirbornePlate(msg.platePos, msg.dashDir, msg.duration, msg.scale, msg.color, msg.chainCount || 1);
                }
                break;
            }

            case 's':
            case 'state': {
                const fromId = this.activeTransport === 'p2p'
                    ? (senderId || msg.id)
                    : (msg.id || senderId);
                if (!fromId || fromId === this.localId) return;

                // Zero-GC decode compact 60Hz 's' wire array OR legacy 'state' object
                const stateData = (msg.type === 's' && Array.isArray(msg.d))
                    ? unpackCompactState(msg.d, this._inboundState)
                    : msg.state;
                if (!stateData || typeof stateData !== 'object') return;

                // If we are P2P Host, run CombatValidator velocity & blade tether clamping first (Zero-GC in-place)
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const validated = this.validator.updatePlayerState(fromId, stateData, Date.now());
                    if (stateData.pos) {
                        stateData.pos.x = validated.validPos.x; stateData.pos.y = validated.validPos.y; stateData.pos.z = validated.validPos.z;
                    }
                    if (stateData.bladeBase) {
                        stateData.bladeBase.x = validated.bladeBase.x; stateData.bladeBase.y = validated.bladeBase.y; stateData.bladeBase.z = validated.bladeBase.z;
                    }
                    if (stateData.bladeTip) {
                        stateData.bladeTip.x = validated.bladeTip.x; stateData.bladeTip.y = validated.bladeTip.y; stateData.bladeTip.z = validated.bladeTip.z;
                    }
                    stateData.hp = validated.hp;
                } else if (this.activeTransport === 'p2p' && !this.isHost) {
                    // Guest cross-verifies Host's state velocity/tether in local peerValidator
                    const checked = this.peerValidator.updatePlayerState(fromId, stateData, Date.now());
                    if (stateData.pos) {
                        stateData.pos.x = checked.validPos.x; stateData.pos.y = checked.validPos.y; stateData.pos.z = checked.validPos.z;
                    }
                    if (stateData.bladeBase) {
                        stateData.bladeBase.x = checked.bladeBase.x; stateData.bladeBase.y = checked.bladeBase.y; stateData.bladeBase.z = checked.bladeBase.z;
                    }
                    if (stateData.bladeTip) {
                        stateData.bladeTip.x = checked.bladeTip.x; stateData.bladeTip.y = checked.bladeTip.y; stateData.bladeTip.z = checked.bladeTip.z;
                    }
                }

                const rp = this._spawnOrGetRemotePlayer(fromId, 1 - this.localSlot);
                if (rp) {
                    rp.applyNetworkState(stateData);
                    this._updateHudHealth();
                }
                break;
            }

            case 'hit_claim': {
                // Only processed by P2P Host Authority (authoritatively resolve target to localId)
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const attackerId = senderId || msg.attackerId;
                    const result = this.validator.validateHit(attackerId, this.localId, msg, Date.now());
                    if (result.valid) {
                        if (result.outcome === 'clash') {
                            const clashMsg = {
                                type: 'authoritative_clash',
                                clashPos: result.clashPos,
                                attackerId: result.attackerId,
                                attackerHp: result.attackerHp,
                                targetId: result.targetId,
                                targetHp: result.targetHp
                            };
                            this._sendPacket(clashMsg);
                            this._handleIncomingPacket(clashMsg);
                        } else if (result.outcome === 'hit') {
                            const hitMsg = {
                                type: 'authoritative_hit',
                                attackerId: result.attackerId,
                                targetId: result.targetId,
                                damage: result.damage,
                                targetHp: result.targetHp,
                                hitPos: result.hitPos,
                                dir: result.dir,
                                slashDir: result.slashDir,
                                isHeavy: !!result.isHeavy,
                                isKO: result.isKO,
                                scores: result.scores
                            };
                            this._sendPacket(hitMsg);
                            this._handleIncomingPacket(hitMsg);
                        }
                    }
                }
                break;
            }

            case 'clash_claim': {
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const attackerId = senderId || msg.attackerId || 'guest_1';
                    const res = this.validator.validateClash(attackerId, this.localId, Date.now());
                    if (res.valid) {
                        const clashMsg = {
                            type: 'authoritative_clash',
                            clashPos: res.clashPos,
                            attackerId: res.attackerId,
                            attackerHp: res.attackerHp,
                            targetId: res.targetId,
                            targetHp: res.targetHp
                        };
                        this._sendPacket(clashMsg);
                        this._handleIncomingPacket(clashMsg);
                    }
                }
                break;
            }

            case 'authoritative_hit': {
                // Guest sanity check on incoming host hit
                const clampedDmg = Math.min(35, Math.max(5, Number(msg.damage) || 25));
                const isHeavyHit = Boolean(msg.isHeavy || clampedDmg >= 30);
                const slashDir = msg.slashDir || msg.dir || null;
                if (msg.scores) {
                    this.scores = msg.scores;
                }

                const player = this.engine && this.engine.player;
                if (msg.targetId === this.localId) {
                    const lethal = Boolean(msg.isKO || (typeof msg.targetHp === 'number' && msg.targetHp <= 0));
                    if (player && typeof player.applyAuthoritativeHit === 'function') {
                        player.applyAuthoritativeHit(clampedDmg, msg.hitPos, msg.dir, msg.targetHp, lethal, isHeavyHit, slashDir);
                    }
                    if (lethal) {
                        this._onRoundEnd(false);
                    }
                } else {
                    const rp = this.remotePlayers.get(msg.targetId) || Array.from(this.remotePlayers.values())[0];
                    if (rp) {
                        rp.health = typeof msg.targetHp === 'number' ? msg.targetHp : Math.max(0, rp.health - clampedDmg);
                        rp.triggerHitFlash();
                        const lethal = Boolean(msg.isKO || rp.health <= 0);
                        if (lethal) {
                            // Dramatic PvP KO Impact Frame + Slow-Mo Finisher + Sub-Bass Drop + Spark Burst
                            if (typeof window !== 'undefined') {
                                if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                                    window.combatJuice.trigger('pvp_ko', 1, msg.hitPos || rp.worldPos, slashDir);
                                }
                                if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                                    window.audioManager.playImpactBassDrop(1.35, true, msg.hitPos || rp.worldPos);
                                }
                                if (window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
                                    window.particleIntegration.fire('swordSpark', {
                                        verb: 'impact',
                                        position: msg.hitPos || rp.worldPos,
                                        power: 2.8
                                    });
                                }
                            }
                            if (player && player.cameraSystem && typeof player.cameraSystem.triggerImpactShake === 'function') {
                                player.cameraSystem.triggerImpactShake(1.35, 1, true);
                            }
                            rp.triggerDeathSlice(msg.hitPos, msg.dir);
                            this._onRoundEnd(true);
                        } else {
                            // Deduplicate against immediate local prediction fired inside Slash.js
                            const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                            const recentlyPredicted = rp._lastLocalHitPredMs !== undefined && (nowMs - rp._lastLocalHitPredMs) < 160;
                            if (!recentlyPredicted) {
                                if (typeof window !== 'undefined' && window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                                    window.combatJuice.trigger(isHeavyHit ? 'pvp_heavy' : 'pvp_light', 1, msg.hitPos || rp.worldPos, slashDir);
                                }
                                if (isHeavyHit && typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                                    window.audioManager.playImpactBassDrop(0.85, false, msg.hitPos || rp.worldPos);
                                }
                                if (player && player.cameraSystem && typeof player.cameraSystem.triggerImpactShake === 'function') {
                                    player.cameraSystem.triggerImpactShake(isHeavyHit ? 0.95 : 0.45, 1, false);
                                }
                            }
                        }
                    }
                }
                this._updateHudHealth();
                break;
            }

            case 'authoritative_clash': {
                const player = this.engine && this.engine.player;
                // Sync any mutual-strike HP refund from authoritative validator
                if (typeof msg.attackerHp === 'number' && Number.isFinite(msg.attackerHp)) {
                    if (msg.attackerId === this.localId && player) {
                        player.health = Math.max(0, Math.min(player.maxHealth || 100, msg.attackerHp));
                        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setHealth === 'function') {
                            window.playerHud.setHealth(player.health, player.maxHealth || 100);
                        }
                    } else if (msg.attackerId) {
                        const rpA = this.remotePlayers.get(msg.attackerId);
                        if (rpA) rpA.health = Math.max(0, Math.min(rpA.maxHealth || 100, msg.attackerHp));
                    }
                }
                if (typeof msg.targetHp === 'number' && Number.isFinite(msg.targetHp)) {
                    if (msg.targetId === this.localId && player) {
                        player.health = Math.max(0, Math.min(player.maxHealth || 100, msg.targetHp));
                        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setHealth === 'function') {
                            window.playerHud.setHealth(player.health, player.maxHealth || 100);
                        }
                    } else if (msg.targetId) {
                        const rpT = this.remotePlayers.get(msg.targetId);
                        if (rpT) rpT.health = Math.max(0, Math.min(rpT.maxHealth || 100, msg.targetHp));
                    }
                }
                this._updateHudHealth();

                const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                const alreadyTriggeredLocalClash = Boolean(
                    player && player._lastSwordClashMs !== undefined && (nowMs - player._lastSwordClashMs) < 240
                );
                if (player && typeof player.applySwordClash === 'function') {
                    player.applySwordClash(msg.clashPos);
                }
                for (let i = 0; i < this._remoteList.length; i++) {
                    const rp = this._remoteList[i];
                    if (rp && typeof rp.triggerClash === 'function') {
                        rp.triggerClash(msg.clashPos);
                    }
                }
                if (typeof window !== 'undefined') {
                    // Only fire clash juice/audio/sparks here if player.applySwordClash didn't already trigger them this burst
                    if (!alreadyTriggeredLocalClash && (!player || typeof player.applySwordClash !== 'function')) {
                        const is1P = Boolean(player && player.cameraSystem && player.cameraSystem.mode === 'FIRST_PERSON');
                        if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                            window.combatJuice.trigger(is1P ? 'pvp_clash_1p' : 'pvp_clash', 1, msg.clashPos);
                        }
                        if (window.audioManager) {
                            if (typeof window.audioManager.playSwordClash === 'function') {
                                window.audioManager.playSwordClash(is1P ? 1.25 : 1.0, msg.clashPos, { isFirstPerson: is1P });
                            }
                            if (typeof window.audioManager.playImpactBassDrop === 'function') {
                                window.audioManager.playImpactBassDrop(is1P ? 1.25 : 0.98, false, msg.clashPos);
                            }
                        }
                        if (window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
                            window.particleIntegration.fire('swordSpark', {
                                verb: 'clash',
                                position: msg.clashPos,
                                power: is1P ? 1.65 : 1.30
                            });
                        }
                    }
                    if (typeof window.recordDuelClash === 'function') {
                        window.recordDuelClash();
                    }
                }
                break;
            }

            case 'round_reset': {
                const s0 = this.scores[0] || 0;
                const s1 = this.scores[1] || 0;
                if (Math.max(s0, s1) >= 2) break; // Ignore stale round reset after Match Victory/Defeat
                this._executeRoundReset();
                break;
            }

            case 'match_rematch': {
                if (this.activeTransport === 'p2p') {
                    const s = this.scores || { 0: 0, 1: 0 };
                    if (Math.max(s[0] || 0, s[1] || 0) < 2) break;
                }
                this.scores = { 0: 0, 1: 0 };
                this.validator.scores = { 0: 0, 1: 0 };
                this.peerValidator.scores = { 0: 0, 1: 0 };
                this.validator.resetRound();
                this.peerValidator.resetRound();
                this._executeRoundReset();
                break;
            }

            case 'ping_req': {
                this._sendPacket({ type: 'ping_res', t: msg.t });
                break;
            }

            case 'ping_res': {
                const nowMs = performance.now();
                if (typeof msg.t === 'number' && Number.isFinite(msg.t) && msg.t >= 0 && msg.t <= nowMs + 5) {
                    this.pingMs = Math.max(1, Math.min(9999, Math.round(nowMs - msg.t)));
                    this._updateHudPing();
                }
                break;
            }
        }
    }

    get isConnected() {
        return (this.activeTransport === 'ws' && this.ws && this.ws.readyState === 1) ||
               (this.activeTransport === 'p2p' && this.p2pConn && this.p2pConn.open);
    }

    /**
     * Per-frame remote player interpolation + outbound 60Hz state sync (zero string/object allocations per tick).
     * @param {number} dt - Simulation timestep (scaled by CombatJuice slow-mo so puppets freeze/slice in sync)
     * @param {number} [realDt=dt] - Unscaled wall-clock timestep so 60Hz network send rate never stalls during slow-mo
     */
    update(dt, realDt = dt) {
        if (this._disposed) return;
        // Fast early exit if offline in single player with no active remote entities
        if (!this.isConnected && this.remotePlayers.size === 0) return;

        // Step remote players here ONLY if GameEngine.mobs loop is not already driving them (prevents 2x update/frame!)
        const drivenByEngineMobs = Boolean(this.engine && Array.isArray(this.engine.mobs));
        if (!drivenByEngineMobs && this._remoteList.length > 0) {
            for (let i = 0; i < this._remoteList.length; i++) {
                const rp = this._remoteList[i];
                if (rp && typeof rp.update === 'function') {
                    rp.update(dt);
                }
            }
        }

        const player = this.engine && this.engine.player;
        if (!player) return;

        // Keep outbound packet cadence locked to wall-clock realDt so hit-stop/slow-mo never throttles PvP sync!
        this._sendAccumulator += (typeof realDt === 'number' && realDt > 0 ? realDt : dt);
        if (this._sendAccumulator < this.sendInterval) return;
        this._sendAccumulator %= this.sendInterval;

        const st = this._outboundState;
        const slash = player.slashAbility;

        const armIk = player.body && player.body.swordArmIK;
        const anim = player.body && player.body.animator;

        if (slash && slash.sword) {
            // Reuse world matrices if Slash.update() already finalized the skeleton + sword this frame
            if (!slash._worldMatricesSynced) {
                if (player.body && player.body.skeleton && player.body.skeleton.root) {
                    player.body.skeleton.root.updateMatrixWorld(true);
                } else if (slash.swordPivot) {
                    slash.swordPivot.updateMatrixWorld(true);
                    if (slash.sword.parent !== slash.swordPivot) {
                        slash.sword.updateMatrixWorld(true);
                    }
                } else {
                    slash.sword.updateMatrixWorld(true);
                }
            }
            slash._worldMatricesSynced = false;
            slash.sword.getWorldPosition(this._tempSwordWorldPos);
            slash.sword.getWorldQuaternion(this._tempSwordWorldQuat);
            st.swordPos.x = round3(this._tempSwordWorldPos.x);
            st.swordPos.y = round3(this._tempSwordWorldPos.y);
            st.swordPos.z = round3(this._tempSwordWorldPos.z);

            st.swordQuat[0] = round4(this._tempSwordWorldQuat.x);
            st.swordQuat[1] = round4(this._tempSwordWorldQuat.y);
            st.swordQuat[2] = round4(this._tempSwordWorldQuat.z);
            st.swordQuat[3] = round4(this._tempSwordWorldQuat.w);

            if (slash.swordEdgeNodes && slash.swordEdgeNodes.length >= 2) {
                const nodes = slash.swordEdgeNodes;
                nodes[0].getWorldPosition(this._tempBladeBase);
                nodes[nodes.length - 1].getWorldPosition(this._tempBladeTip);
                st.bladeBase.x = round3(this._tempBladeBase.x);
                st.bladeBase.y = round3(this._tempBladeBase.y);
                st.bladeBase.z = round3(this._tempBladeBase.z);
                st.bladeTip.x = round3(this._tempBladeTip.x);
                st.bladeTip.y = round3(this._tempBladeTip.y);
                st.bladeTip.z = round3(this._tempBladeTip.z);
            } else if (slash._nodeWorldPositions && slash._nodeWorldPositions.length >= 2) {
                const nwp = slash._nodeWorldPositions;
                const b = nwp[0];
                const t = nwp[nwp.length - 1];
                st.bladeBase.x = round3(b.x);
                st.bladeBase.y = round3(b.y);
                st.bladeBase.z = round3(b.z);
                st.bladeTip.x = round3(t.x);
                st.bladeTip.y = round3(t.y);
                st.bladeTip.z = round3(t.z);
            }
            st.isSwinging = !!(slash._strokeActive || slash._procIsCutting || (anim && anim.tpIsCutting) || (slash.macroPlayer && slash.macroPlayer.isSwinging));
            st.swordHeld = !!slash.swordHeld;
            st.ikWeight = armIk ? round3(armIk.effectiveIkWeight) : 0;
            st.hasSword = true;
            st.tpMove = (anim && anim.tpAttackActive) ? (anim.tpAttackMoveId || '') : '';
            st.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
            st.tpPhase = anim ? (anim.tpAttackPhase || 0) : 0;
        } else {
            st.swordPos.x = round3(player.capsule.position.x);
            st.swordPos.y = round3(player.capsule.position.y + 1.0);
            st.swordPos.z = round3(player.capsule.position.z);
            st.swordQuat[0] = 0;
            st.swordQuat[1] = 0;
            st.swordQuat[2] = 0;
            st.swordQuat[3] = 1;
            st.bladeBase.x = st.swordPos.x;
            st.bladeBase.y = st.swordPos.y;
            st.bladeBase.z = st.swordPos.z;
            st.bladeTip.x = st.swordPos.x;
            st.bladeTip.y = st.swordPos.y + 1.8;
            st.bladeTip.z = st.swordPos.z;
            st.isSwinging = false;
            st.swordHeld = false;
            st.ikWeight = 0;
            st.hasSword = false;
            st.tpMove = '';
            st.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
            st.tpPhase = 0;
        }

        this._tempEuler.setFromQuaternion(player._baseLookQuat || player.camera.quaternion, 'YXZ');

        st.slot = this.localSlot;
        if (player.body && player.body.physics) {
            st.pos.x = round3(player.body.physics.position.x);
            st.pos.y = round3(player.body.physics.position.y);
            st.pos.z = round3(player.body.physics.position.z);
        } else {
            st.pos.x = round3(player.capsule.position.x);
            st.pos.y = round3(player.capsule.position.y - (player.capsuleOffset || 1.568));
            st.pos.z = round3(player.capsule.position.z);
        }
        const phys = player.body && player.body.physics;
        const srcVel = (phys && phys.velocity) ? phys.velocity : player.velocity;
        st.vel.x = round3(srcVel.x);
        st.vel.y = round3(srcVel.y);
        st.vel.z = round3(srcVel.z);

        let bodyYaw = phys ? phys.yaw : (this._tempEuler.y + Math.PI);
        bodyYaw = Math.atan2(Math.sin(bodyYaw), Math.cos(bodyYaw));
        st.yaw = round3(bodyYaw);
        st.pitch = round3(this._tempEuler.x);
        st.camYaw = round3(this._tempEuler.y);
        st.yawVel = phys ? round2(phys.yawVel || 0) : 0;
        st.turnLeadYaw = phys ? round2(phys.turnLeadYaw || 0) : 0;
        st.hp = player.health;
        st.isGuarding = !!(player.isGuarding || (slash && slash.isGuarding));
        if (phys) {
            st.locomotion.state = (player.body.stateMachine && player.body.stateMachine.state) || (phys.grounded ? 'GROUNDED' : 'AIRBORNE');
            st.locomotion.grounded = !!phys.grounded;
            st.locomotion.isSprinting = !!phys.isSprinting;
            st.locomotion.isSliding = !!phys.isSliding;
            st.locomotion.slideFactor = round2(phys.activeSlideFactor || 0);
            st.locomotion.skidRatio = round2(phys.skidRatio || 0);
            st.locomotion.crouch = round2(phys.crouchAmount || 0);
            st.locomotion.isDashing3D = !!(phys.isDashing3D || (phys._dashActiveTime > 0) || (phys._dashContactTimer > 0));
            st.locomotion.actionType = (anim && anim.actionPoseType) ? anim.actionPoseType : '';
            st.locomotion.actionSeq = anim ? (anim.actionPoseSeq || 0) : 0;
            st.locomotion.actionSide = anim ? (anim.actionPoseSide || 1) : 1;
            st.locomotion.actionIntensity = anim ? round2(anim.actionPoseIntensity || 1.0) : 1.0;
            st.locomotion.actionPitch = anim ? round2(anim.actionPosePitch || 0.0) : 0.0;
            st.locomotion.actionLateral = anim ? round2(anim.actionPoseLateral || 0.0) : 0.0;
            const gn = phys.groundNormal;
            if (gn) {
                st.locomotion.groundNormal[0] = round2(gn.x || 0);
                st.locomotion.groundNormal[1] = round2(gn.y !== undefined ? gn.y : 1);
                st.locomotion.groundNormal[2] = round2(gn.z || 0);
            } else {
                st.locomotion.groundNormal[0] = 0;
                st.locomotion.groundNormal[1] = 1;
                st.locomotion.groundNormal[2] = 0;
            }
        }

        // Keep Host's own CombatValidator updated with Host's movement/blade state
        if (this.activeTransport === 'p2p' && this.isHost) {
            this.validator.updatePlayerState(this.localId, st, Date.now());
        } else if (this.activeTransport === 'p2p' && !this.isHost) {
            this.peerValidator.updatePlayerState(this.localId, st, Date.now());
        }

        // Zero-GC compact 43-number wire packing (~4.4x smaller than nested JSON!)
        packCompactState(st, this._compactOutbound);
        this._outboundPacket.id = this.localId;
        this._sendPacket(this._outboundPacket);
    }

    /**
     * Authorizes a local Teleport / Sword-Warp blink with the authoritative validator.
     */
    sendTeleport(toPos) {
        if (!toPos) return;
        if (this.activeTransport === 'p2p' && this.isHost) {
            const res = this.validator.validateTeleport(this.localId, toPos, Date.now());
            if (res.valid) {
                this._sendPacket({ type: 'authoritative_teleport', id: this.localId, pos: res.validPos });
            }
            return;
        }
        this._sendPacket({
            type: 'teleport',
            id: this.localId,
            toPos
        });
    }

    /**
     * Authorizes an AirBorne 3D Crystal Tile Dash burst and replicates the fractured tile + chain level to the opponent.
     */
    sendAirborneDash(platePos, dashDir, duration = 1.35, scale = 1.35, color = '#e1bf00', chainCount = 1) {
        if (!platePos || !dashDir) return;
        const payload = {
            type: 'airborne_dash',
            id: this.localId,
            platePos: { x: platePos.x, y: platePos.y, z: platePos.z },
            dashDir: { x: dashDir.x, y: dashDir.y, z: dashDir.z },
            duration,
            scale,
            color,
            chainCount: Math.max(1, Math.min(6, Math.round(Number(chainCount) || 1)))
        };
        if (this.activeTransport === 'p2p' && this.isHost) {
            const res = this.validator.validateAirborneDash(this.localId, payload, Date.now());
            if (res.valid) {
                this._sendPacket({
                    type: 'authoritative_airborne_dash',
                    id: this.localId,
                    platePos: res.platePos,
                    dashDir: res.dashDir,
                    duration: res.duration,
                    scale: res.scale,
                    color: res.color,
                    chainCount: res.chainCount
                });
            }
            return;
        }
        if (this.activeTransport === 'p2p' && !this.isHost) {
            this.peerValidator.validateAirborneDash(this.localId, payload, Date.now());
        }
        this._sendPacket(payload);
    }

    /**
     * Dispatches a lag-compensated hit claim from the local player's sword strike.
     */
    sendHit(targetId, damage, hitPos, dir, meta = null) {
        const isHeavy = Boolean(meta && meta.isHeavy);
        const slashDir = (meta && meta.slashDir) ? meta.slashDir : dir;
        // Estimate one-way network latency + puppet Hermite render delay (server strictly caps <= 140ms)
        const rp = this.remotePlayers.get(targetId) || this.remotePlayers.values().next().value;
        const interpMs = (rp && typeof rp._interpDelayMs === 'number') ? rp._interpDelayMs : 30;
        const rewindMs = Math.min(140, Math.max(0, Math.round((this.pingMs || 0) * 0.55 + interpMs * 0.65)));

        if (this.activeTransport === 'p2p' && this.isHost) {
            // Host validates immediately via CombatValidator with bounded lag compensation
            const result = this.validator.validateHit(this.localId, targetId, { damage, hitPos, dir, isHeavy, slashDir, rewindMs }, Date.now());
            if (result.valid) {
                if (result.outcome === 'clash') {
                    const clashMsg = {
                        type: 'authoritative_clash',
                        clashPos: result.clashPos,
                        attackerId: result.attackerId,
                        attackerHp: result.attackerHp,
                        targetId: result.targetId,
                        targetHp: result.targetHp
                    };
                    this._sendPacket(clashMsg);
                    this._handleIncomingPacket(clashMsg);
                } else if (result.outcome === 'hit') {
                    const hitMsg = {
                        type: 'authoritative_hit',
                        attackerId: result.attackerId,
                        targetId: result.targetId,
                        damage: result.damage,
                        targetHp: result.targetHp,
                        hitPos: result.hitPos,
                        dir: result.dir,
                        slashDir: result.slashDir,
                        isHeavy: !!result.isHeavy,
                        isKO: result.isKO,
                        scores: result.scores
                    };
                    this._sendPacket(hitMsg);
                    this._handleIncomingPacket(hitMsg);
                }
            }
            return;
        }

        this._sendPacket({
            type: 'hit_claim',
            attackerId: this.localId,
            targetId,
            damage,
            hitPos,
            dir,
            slashDir,
            isHeavy,
            rewindMs
        });
    }

    sendClash(clashPos) {
        if (this.activeTransport === 'p2p' && this.isHost) {
            const oppId = Array.from(this.remotePlayers.keys())[0] || 'guest_1';
            const res = this.validator.validateClash(this.localId, oppId, Date.now());
            if (res.valid) {
                const msg = {
                    type: 'authoritative_clash',
                    clashPos: res.clashPos,
                    attackerId: res.attackerId,
                    attackerHp: res.attackerHp,
                    targetId: res.targetId,
                    targetHp: res.targetHp
                };
                this._sendPacket(msg);
                this._handleIncomingPacket(msg);
            }
            return;
        }
        this._sendPacket({
            type: 'clash_claim',
            attackerId: this.localId,
            clashPos
        });
    }

    _sampleArenaGroundY(x, z, fallbackY = -10.74) {
        if (!this.engine || !this.engine.groundMesh) return fallbackY;
        this._spawnRayOrigin.set(x, 80, z);
        this._spawnRaycaster.set(this._spawnRayOrigin, this._spawnRayDown);
        this._spawnRaycaster.far = 160;
        const hits = this._spawnRaycaster.intersectObject(this.engine.groundMesh, false);
        return hits.length > 0 ? hits[0].point.y : fallbackY;
    }

    _spawnOrGetRemotePlayer(id, slot = 1, name = 'CHALLENGER') {
        if (this._disposed) return null;
        if (this.remotePlayers.has(id)) {
            return this.remotePlayers.get(id);
        }

        const spawnZ = slot === 0 ? 14 : -14;
        const spawnBodyYaw = slot === 0 ? Math.PI : 0;
        const groundY = this._sampleArenaGroundY(0, spawnZ, 5.98);
        const spawnY = groundY + 0.02;

        const rp = new RemotePlayer(id, this.engine.scene, this.engine.swordTemplate, this, {
            name,
            spawnPos: { x: 0, y: spawnY, z: spawnZ },
            spawnYaw: spawnBodyYaw
        });

        this.remotePlayers.set(id, rp);
        this._remoteList.push(rp);
        if (this.engine && Array.isArray(this.engine.mobs) && !this.engine.mobs.includes(rp)) {
            this.engine.mobs.push(rp);
        }
        if (this.engine && Array.isArray(this.engine.entities) && !this.engine.entities.includes(rp)) {
            this.engine.entities.push(rp);
        }
        if (typeof window !== 'undefined' && window.entities && Array.isArray(window.entities) && !window.entities.includes(rp)) {
            window.entities.push(rp);
        }
        this._updateHudHealth();
        return rp;
    }

    _removeRemotePlayer(id) {
        const rp = this.remotePlayers.get(id);
        if (!rp) return;
        try { rp.dispose(); } catch (_) {}
        this.remotePlayers.delete(id);
        const rIdx = this._remoteList.indexOf(rp);
        if (rIdx !== -1) this._remoteList.splice(rIdx, 1);
        if (this.validator && typeof this.validator.removePlayer === 'function') {
            this.validator.removePlayer(id);
        }
        if (this.peerValidator && typeof this.peerValidator.removePlayer === 'function') {
            this.peerValidator.removePlayer(id);
        }
        if (this.engine && Array.isArray(this.engine.mobs)) {
            const idx = this.engine.mobs.indexOf(rp);
            if (idx !== -1) this.engine.mobs.splice(idx, 1);
        }
        if (this.engine && Array.isArray(this.engine.entities)) {
            const eIdx = this.engine.entities.indexOf(rp);
            if (eIdx !== -1) this.engine.entities.splice(eIdx, 1);
            this.engine.entitiesDirty = true;
        }
        if (typeof window !== 'undefined' && window.entities && Array.isArray(window.entities)) {
            const wIdx = window.entities.indexOf(rp);
            if (wIdx !== -1) window.entities.splice(wIdx, 1);
            window.entitiesDirty = true;
        }
    }

    /**
     * Purges all active RemotePlayer puppets from scene, physics/entity lists, validators,
     * round timers, and Duel HUD so dropped connections never leave ghost opponents on screen.
     */
    _clearAllRemotePlayers() {
        for (const id of Array.from(this.remotePlayers.keys())) {
            this._removeRemotePlayer(id);
        }
        this.remotePlayers.clear();
        this._remoteList.length = 0;
        clearTimeout(this._roundResetTimeout);
        this._roundResetTimeout = null;
        if (typeof document !== 'undefined') {
            const banner = document.getElementById('duelRoundBanner');
            if (banner) banner.style.display = 'none';
        }
        if (!this._disposed) {
            this._updateHudHealth();
        }
    }

    _handleConnectionDropped(statusText = 'DISCONNECTED FROM SERVER') {
        this._stopPingLoop();
        this.pingMs = 0;
        this._clearAllRemotePlayers();
        if (!this._disposed) {
            this._updateHudPing();
            this._updateHudStatus(statusText);
        }
    }

    _applyLocalSpawnSlot(slot) {
        const player = this.engine && this.engine.player;
        if (!player) return;

        const spawnZ = slot === 0 ? 14 : -14;
        const camYaw = slot === 0 ? 0 : Math.PI;
        const bodyYaw = slot === 0 ? Math.PI : 0;
        const groundY = this._sampleArenaGroundY(0, spawnZ, -10.74);
        const spawnY = this.engine && this.engine.groundMesh
            ? groundY + (player.eyeLevelOffset || 3.1)
            : 10.0;

        player.playerY = spawnY;
        player.camera.position.set(0, spawnY, spawnZ);
        player.camera.rotation.set(0, camYaw, 0, 'YXZ');
        if (player._baseLookQuat) {
            player._baseLookQuat.setFromEuler(player.camera.rotation);
        }
        if (player.input && player.input._baseLookQuat) {
            player.input._baseLookQuat.setFromEuler(player.camera.rotation);
        }
        if (player.capsule) {
            player.capsule.position.set(0, groundY + player.capsuleOffset, spawnZ);
        }
        player.velocity.set(0, 0, 0);

        if (player.body && typeof player.body.teleport === 'function') {
            player.body.teleport(0, groundY + 0.02, spawnZ, bodyYaw);
        }
        if (player.cameraSystem && typeof player.cameraSystem.snap === 'function') {
            player.cameraSystem.snap();
        }
    }

    _onRoundEnd(localWon) {
        const player = this.engine && this.engine.player;
        const flawless = localWon && player && player.health >= player.maxHealth;
        const myScore = this.scores[this.localSlot] || 0;
        const oppScore = this.scores[1 - this.localSlot] || 0;

        if (typeof window !== 'undefined' && typeof window.recordDuelResult === 'function') {
            window.recordDuelResult({
                won: localWon,
                flawless,
                myScore,
                oppScore,
                opponentName: this.opponentProfile.name || 'CHALLENGER',
                opponentTag: this.opponentProfile.tag || '',
                opponentTitle: this.opponentProfile.title || 'ASHEN BLADE',
                opponentAvatar: this.opponentProfile.avatar || ''
            });
        }

        const MATCH_TARGET_WINS = 2; // Best of 3
        const isMatchOver = (myScore >= MATCH_TARGET_WINS || oppScore >= MATCH_TARGET_WINS);

        const banner = typeof document !== 'undefined' ? document.getElementById('duelRoundBanner') : null;
        if (banner) {
            const rawPic = localWon
                ? (this.config.playerAvatar || '')
                : (this.opponentProfile.avatar || '');
            const winnerPic = sanitizeAvatarSrc(rawPic, '');
            const rawWinnerName = localWon
                ? `${this.config.playerName} «${this.config.playerTitle}»`
                : `${this.opponentProfile.name} «${this.opponentProfile.title}»`;
            const winnerName = escapeHtml(rawWinnerName);
            const picHtml = winnerPic
                ? `<img src="${winnerPic}" style="width:42px;height:42px;border-radius:8px;object-fit:cover;border:1.5px solid ${localWon ? '#2bd9ff' : '#ff2f2f'}">`
                : '';

            banner.style.display = 'flex';
            banner.style.borderColor = localWon ? '#2bd9ff' : '#ff2f2f';

            if (isMatchOver) {
                const matchWon = myScore >= MATCH_TARGET_WINS;
                banner.innerHTML = `
                    <div style="display:flex;align-items:center;gap:12px">
                        ${picHtml}
                        <div>
                            <div style="font-size:20px;font-weight:800;letter-spacing:.22em;color:${matchWon ? '#2bd9ff' : '#ff2f2f'}">${matchWon ? '🏆 MATCH VICTORY 🏆' : '💀 MATCH DEFEAT 💀'}</div>
                            <div style="font-size:11px;letter-spacing:.16em;color:#fff;margin-top:2px">CHAMPION: ${winnerName} (${myScore} — ${oppScore})</div>
                        </div>
                    </div>
                    <div style="display:flex;gap:10px;margin-top:14px">
                        <button id="btnDuelRematch" style="padding:6px 16px;background:var(--accent,#ff2f2f);color:#fff;font-family:monospace;font-size:11px;font-weight:700;border:none;border-radius:4px;cursor:pointer;letter-spacing:.14em">REMATCH ⚔️</button>
                        <button id="btnDuelQuitHub" style="padding:6px 16px;background:rgba(255,255,255,0.08);color:#fff;font-family:monospace;font-size:11px;border:1px solid rgba(255,255,255,0.2);border-radius:4px;cursor:pointer;letter-spacing:.14em">RETURN TO HUB</button>
                    </div>`;

                const btnRematch = document.getElementById('btnDuelRematch');
                if (btnRematch) {
                    btnRematch.onclick = () => {
                        if (btnRematch.disabled) return;
                        btnRematch.disabled = true;
                        btnRematch.textContent = 'STARTING REMATCH...';
                        this.scores = { 0: 0, 1: 0 };
                        this.validator.scores = { 0: 0, 1: 0 };
                        this.peerValidator.scores = { 0: 0, 1: 0 };
                        this.validator.resetRound();
                        this.peerValidator.resetRound();
                        this._sendPacket({ type: 'match_rematch' });
                        // In WS mode the server echoes match_rematch to both clients; avoid double reset
                        if (this.activeTransport !== 'ws') {
                            this._executeRoundReset();
                        }
                    };
                }
                const btnQuitHub = document.getElementById('btnDuelQuitHub');
                if (btnQuitHub) {
                    btnQuitHub.onclick = () => {
                        if (typeof window !== 'undefined' && typeof window.terminateGame === 'function') {
                            window.terminateGame();
                            const ui = document.querySelector('.ui');
                            if (ui) ui.style.display = 'flex';
                            const bg = document.getElementById('bg');
                            if (bg) bg.style.display = 'block';
                            window.gameState = 'MENU';
                            window.inGame = false;
                        }
                    };
                }
                return;
            }

            banner.innerHTML = `
                <div style="display:flex;align-items:center;gap:12px">
                    ${picHtml}
                    <div>
                        <div style="font-size:20px;font-weight:800;letter-spacing:.22em;color:${localWon ? '#2bd9ff' : '#ff2f2f'}">${localWon ? 'ROUND VICTORY' : 'STANCE BROKEN'}</div>
                        <div style="font-size:11px;letter-spacing:.16em;color:#fff;margin-top:2px">VICTOR: ${winnerName}</div>
                    </div>
                </div>
                <div style="font-size:10px;letter-spacing:.18em;color:rgba(255,255,255,.65);margin-top:6px">NEXT ROUND INITIALIZING IN 3.0s...</div>`;
        }

        clearTimeout(this._roundResetTimeout);
        this._roundResetTimeout = setTimeout(() => {
            if (this.activeTransport === 'p2p' && this.isHost) {
                this.validator.resetRound();
                this._sendPacket({ type: 'round_reset' });
                this._executeRoundReset();
            } else if (this.activeTransport === 'ws') {
                this._sendPacket({ type: 'request_round_reset' });
            }
        }, 3000);
    }

    /**
     * Performs a complete, fair local duelist reset for a new PvP round or rematch:
     * restores HP, stamina (clearing exhaustion), cancels active actions/ragdoll,
     * re-equips dropped katanas, refills mobility skill charges to match CombatValidator,
     * and warps cleanly to the assigned arena spawn slot.
     * @private
     */
    _resetLocalPlayerForRound(player) {
        if (!player) return;
        const maxHp = player.maxHealth || 100;
        const maxStamina = player.maxStamina || 100;
        const wasExhausted = Boolean(player.isStaminaExhausted);

        player.isDead = false;
        player.externalControl = false;
        player.canJump = true;
        player.isGuarding = false;
        player.health = maxHp;
        player.stamina = maxStamina;
        player.isStaminaExhausted = false;
        player.staminaRegenDelayTimer = 0;
        player._lastEmittedStamina = -1;
        player._lastEmittedExhausted = false;
        player._lastEmittedDraining = false;
        player._staminaDrainedThisFrame = false;
        if (player.posture && typeof player.posture.reset === 'function') {
            player.posture.reset(false);
        }

        if (player.actionCoordinator && typeof player.actionCoordinator.cancelConflictingActions === 'function') {
            player.actionCoordinator.cancelConflictingActions('hard_interrupt');
        }

        const slash = player.slashAbility;
        if (slash) {
            slash._clashRecoilTimer = 0;
            slash.isGuarding = false;
            // Re-equip katana automatically if the player dropped it during the prior round
            if (!slash.sword && slash.droppedSword && typeof slash.equip === 'function') {
                const dropped = slash.droppedSword;
                slash.droppedSword = null;
                slash.equip(dropped);
            }
        }

        // Refill mobility skills & cancel active launch charge to stay 1:1 with CombatValidator.resetRound()
        const airborne = player.airborneSkill;
        if (airborne) {
            airborne.charges = airborne.maxCharges || 2;
            airborne.rechargeTimer = 0;
            airborne.chainCount = 0;
            airborne._chainTimer = 0;
            airborne._chainWindowTimer = 0;
            airborne.isDashing = false;
            airborne._dashActiveTimer = 0;
        }
        const teleport = player.teleportAbility;
        if (teleport) {
            teleport.charges = teleport.maxCharges || 3;
            teleport.rechargeTimer = 0;
            teleport.isTeleporting = false;
            teleport._animElapsed = undefined;
        }
        const launch = player.launchAbility;
        if (launch && typeof launch.cancelCharging === 'function') {
            launch.cancelCharging();
        }

        if (wasExhausted) {
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }
        if (eventBus.hasListeners(GameEvents.PLAYER_HEAL)) {
            eventBus.emit(GameEvents.PLAYER_HEAL, player.health, maxHp, maxHp);
        } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setHealth === 'function') {
            window.playerHud.setHealth(player.health, maxHp);
        }
        if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
            eventBus.emit(GameEvents.STAMINA_CHANGE, player.stamina, false, false, false);
        } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setStamina === 'function') {
            window.playerHud.setStamina(player.stamina, false, false, false);
        }
        const activeMob = player.activeMobilitySkill || airborne || teleport;
        if (activeMob && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
            window.playerHud.setTeleportCharges(activeMob.charges, activeMob.maxCharges);
        }

        this._applyLocalSpawnSlot(this.localSlot);
    }

    _executeRoundReset() {
        const banner = typeof document !== 'undefined' ? document.getElementById('duelRoundBanner') : null;
        if (banner) banner.style.display = 'none';

        clearTimeout(this._roundResetTimeout);
        this._roundResetTimeout = null;

        this.validator.resetRound();
        this.peerValidator.resetRound();

        const player = this.engine && this.engine.player;
        if (player) {
            this._resetLocalPlayerForRound(player);
        }

        for (let i = 0; i < this._remoteList.length; i++) {
            const rp = this._remoteList[i];
            const oppSlot = 1 - this.localSlot;
            const oppZ = oppSlot === 0 ? 14 : -14;
            const oppBodyYaw = oppSlot === 0 ? Math.PI : 0;
            const fallbackGroundY = player ? (player.playerY - (player.eyeLevelOffset || 3.1)) : 5.98;
            const oppY = this._sampleArenaGroundY(0, oppZ, fallbackGroundY) + 0.02;
            rp.respawn({ x: 0, y: oppY, z: oppZ }, oppBodyYaw);
        }

        this._updateHudHealth();
    }

    _stopPingLoop() {
        if (this._pingTimer !== null) {
            clearInterval(this._pingTimer);
            this._pingTimer = null;
        }
    }

    _startPingLoop() {
        if (this._disposed) return;
        this._stopPingLoop();
        this._pingTimer = setInterval(() => {
            if (this._disposed) {
                this._stopPingLoop();
                return;
            }
            this._sendPacket({ type: 'ping_req', t: performance.now() });
        }, 2000);
        if (this._pingTimer && typeof this._pingTimer.unref === 'function') {
            this._pingTimer.unref();
        }
    }

    _getDefaultAvatarSvg(color = '#2bd9ff') {
        const enc = encodeURIComponent(color);
        return `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='%230b0d12'/><path d='M32 10 L50 32 L32 54 L14 32 Z' fill='none' stroke='${enc}' stroke-width='3.5'/><circle cx='32' cy='32' r='7' fill='${enc}'/></svg>`;
    }

    _injectDuelHudStyles() {
        if (typeof document === 'undefined' || document.getElementById('agy-duel-hud-css')) return;
        const style = document.createElement('style');
        style.id = 'agy-duel-hud-css';
        style.textContent = `
            #duelHudBar {
                position: fixed;
                top: 12px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 900;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 4px;
                pointer-events: auto;
                font-family: 'JetBrains Mono', monospace;
                user-select: none;
                max-width: 96vw;
            }
            .duel-main-card {
                display: flex;
                align-items: center;
                gap: 12px;
                background: rgba(10, 11, 15, 0.78);
                border: 1px solid rgba(255, 255, 255, 0.15);
                padding: 6px 14px;
                border-radius: 8px;
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
            }
            .duel-side {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .duel-avatar {
                width: 32px;
                height: 32px;
                border-radius: 6px;
                object-fit: cover;
                background: #090a0e;
                flex-shrink: 0;
            }
            .duel-avatar.me { border: 1.5px solid #2bd9ff; }
            .duel-avatar.opp { border: 1.5px solid #ff3838; }
            .duel-bar-col {
                display: flex;
                flex-direction: column;
                width: 136px;
            }
            .duel-bar-col.me { align-items: flex-end; }
            .duel-bar-col.opp { align-items: flex-start; }
            .duel-name-row {
                display: flex;
                align-items: center;
                gap: 5px;
                max-width: 100%;
                overflow: hidden;
            }
            .duel-title {
                font-size: 8px;
                letter-spacing: 0.12em;
                color: rgba(255, 255, 255, 0.48);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .duel-name {
                font-size: 10.5px;
                font-weight: 800;
                letter-spacing: 0.12em;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .duel-name.me { color: #2bd9ff; }
            .duel-name.opp { color: #ff3838; }
            .duel-hp-track {
                width: 100%;
                height: 6px;
                background: rgba(255, 255, 255, 0.12);
                margin-top: 3px;
                border-radius: 3px;
                overflow: hidden;
            }
            .duel-hp-fill {
                width: 100%;
                height: 100%;
                transition: width 0.12s ease-out;
            }
            .duel-hp-fill.me { background: #2bd9ff; }
            .duel-hp-fill.opp { background: #ff3838; }
            .duel-score {
                font-size: 15px;
                font-weight: 800;
                letter-spacing: 0.18em;
                color: #fff;
                min-width: 54px;
                text-align: center;
                white-space: nowrap;
            }
            .duel-meta-strip {
                display: flex;
                align-items: center;
                gap: 8px;
                font-size: 9.5px;
                letter-spacing: 0.14em;
                color: rgba(255, 255, 255, 0.68);
                background: rgba(10, 11, 15, 0.56);
                padding: 3px 10px;
                border-radius: 4px;
                border: 1px solid rgba(255, 255, 255, 0.08);
            }
            .duel-meta-sep { opacity: 0.35; }
            .duel-room-copy { color: #ffd23f; cursor: pointer; }
            #duelRoundBanner {
                display: none;
                flex-direction: column;
                align-items: center;
                margin-top: 18px;
                padding: 12px 24px;
                background: rgba(10, 11, 15, 0.90);
                border: 1px solid #2bd9ff;
                border-radius: 6px;
                backdrop-filter: blur(10px);
                max-width: 88vw;
            }

            /* Ultra-Compact Mobile PvP Duel Bar (prevents covering sky / overlapping touch controls) */
            body.mobile-hud-active #duelHudBar {
                top: max(4px, env(safe-area-inset-top, 4px));
                gap: 2px;
            }
            body.mobile-hud-active .duel-main-card {
                gap: 7px;
                padding: 4px 9px;
                border-radius: 6px;
                background: rgba(10, 11, 16, 0.56);
            }
            body.mobile-hud-active .duel-side { gap: 5px; }
            body.mobile-hud-active .duel-avatar { width: 22px; height: 22px; border-radius: 4px; }
            body.mobile-hud-active .duel-bar-col { width: 74px; }
            body.mobile-hud-active .duel-title { display: none; }
            body.mobile-hud-active .duel-name { font-size: 9px; letter-spacing: 0.08em; }
            body.mobile-hud-active .duel-hp-track { height: 5px; margin-top: 2px; }
            body.mobile-hud-active .duel-score { font-size: 12px; letter-spacing: 0.12em; min-width: 38px; }
            body.mobile-hud-active .duel-meta-strip {
                font-size: 8px;
                letter-spacing: 0.10em;
                padding: 1px 7px;
                gap: 5px;
                background: rgba(10, 11, 16, 0.44);
            }
            body.mobile-hud-active #duelRoundBanner {
                margin-top: 8px;
                padding: 8px 14px;
                transform: scale(0.88);
                transform-origin: top center;
            }

            @media (max-width: 900px), (max-height: 460px) {
                #duelHudBar {
                    top: max(4px, env(safe-area-inset-top, 4px));
                    gap: 2px;
                }
                .duel-main-card {
                    gap: 7px;
                    padding: 4px 9px;
                    border-radius: 6px;
                    background: rgba(10, 11, 16, 0.56);
                }
                .duel-side { gap: 5px; }
                .duel-avatar { width: 22px; height: 22px; border-radius: 4px; }
                .duel-bar-col { width: 74px; }
                .duel-title { display: none; }
                .duel-name { font-size: 9px; letter-spacing: 0.08em; }
                .duel-hp-track { height: 5px; margin-top: 2px; }
                .duel-score { font-size: 12px; letter-spacing: 0.12em; min-width: 38px; }
                .duel-meta-strip {
                    font-size: 8px;
                    letter-spacing: 0.10em;
                    padding: 1px 7px;
                    gap: 5px;
                    background: rgba(10, 11, 16, 0.44);
                }
                #duelRoundBanner {
                    margin-top: 8px;
                    padding: 8px 14px;
                    transform: scale(0.88);
                    transform-origin: top center;
                }
            }
            @media (max-width: 560px) {
                .duel-avatar { display: none; }
                .duel-bar-col { width: 64px; }
                .duel-meta-status { display: none; }
                .duel-meta-sep-first { display: none; }
            }
        `;
        document.head.appendChild(style);
    }

    _createDuelHud() {
        if (typeof document === 'undefined') return;
        this._injectDuelHudStyles();
        if (document.body) {
            document.body.classList.add('pvp-duel-active');
        }
        let hud = document.getElementById('duelHudBar');
        if (hud) hud.remove();

        const myPic = sanitizeAvatarSrc(this.config.playerAvatar, this._getDefaultAvatarSvg('#2bd9ff'));
        const oppPic = sanitizeAvatarSrc(this.opponentProfile.avatar, this._getDefaultAvatarSvg('#ff3838'));
        const safeMyTitle = escapeHtml(this.config.playerTitle);
        const safeMyName = escapeHtml(this.config.playerName);
        const safeOppName = escapeHtml(this.opponentProfile.name);
        const safeOppTitle = escapeHtml(this.opponentProfile.title);
        const safeRoomCode = escapeHtml(this.roomCode);

        hud = document.createElement('div');
        hud.id = 'duelHudBar';
        hud.innerHTML = `
            <div class="duel-main-card">
                <div class="duel-side">
                    <img id="duelHudMyAvatar" class="duel-avatar me" src="${myPic}">
                    <div class="duel-bar-col me">
                        <div class="duel-name-row">
                            <span class="duel-title">«${safeMyTitle}»</span>
                            <span id="duelHudMyName" class="duel-name me">${safeMyName}</span>
                        </div>
                        <div class="duel-hp-track">
                            <div id="duelHudMyHp" class="duel-hp-fill me"></div>
                        </div>
                    </div>
                </div>
                <div id="duelHudScore" class="duel-score">0 — 0</div>
                <div class="duel-side">
                    <div class="duel-bar-col opp">
                        <div class="duel-name-row">
                            <span id="duelHudOppName" class="duel-name opp">${safeOppName}</span>
                            <span id="duelHudOppTitle" class="duel-title">«${safeOppTitle}»</span>
                        </div>
                        <div class="duel-hp-track">
                            <div id="duelHudOppHp" class="duel-hp-fill opp"></div>
                        </div>
                    </div>
                    <img id="duelHudOppAvatar" class="duel-avatar opp" src="${oppPic}">
                </div>
            </div>
            <div class="duel-meta-strip">
                <span id="duelHudStatus" class="duel-meta-status">CONNECTING...</span>
                <span class="duel-meta-sep duel-meta-sep-first">|</span>
                <span id="duelHudRoomCopy" class="duel-room-copy" title="Click to copy Room Code">CODE: ${safeRoomCode} 📋</span>
                <span class="duel-meta-sep">|</span>
                <span id="duelHudPing">-- ms</span>
            </div>
            <div id="duelRoundBanner"></div>
        `;
        document.body.appendChild(hud);

        const copyBtn = document.getElementById('duelHudRoomCopy');
        if (copyBtn) {
            copyBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (navigator.clipboard) {
                    navigator.clipboard.writeText(this.roomCode).catch(() => {});
                    copyBtn.textContent = `COPIED: ${this.roomCode} ✓`;
                    clearTimeout(this._copyResetTimer);
                    this._copyResetTimer = setTimeout(() => {
                        this._copyResetTimer = null;
                        if (!this._disposed) copyBtn.textContent = `CODE: ${this.roomCode} 📋`;
                    }, 1500);
                }
            });
        }

        this._hudEls = {
            root: hud,
            myHp: document.getElementById('duelHudMyHp'),
            oppHp: document.getElementById('duelHudOppHp'),
            score: document.getElementById('duelHudScore'),
            oppName: document.getElementById('duelHudOppName'),
            oppTitle: document.getElementById('duelHudOppTitle'),
            oppAvatar: document.getElementById('duelHudOppAvatar'),
            status: document.getElementById('duelHudStatus'),
            roomCopy: copyBtn,
            ping: document.getElementById('duelHudPing')
        };
    }

    _updateHudOpponentCard() {
        const els = this._hudEls || {};
        const hasDoc = typeof document !== 'undefined';
        const oppNameEl = els.oppName || (hasDoc ? document.getElementById('duelHudOppName') : null);
        const oppTitleEl = els.oppTitle || (hasDoc ? document.getElementById('duelHudOppTitle') : null);
        const oppAvatarEl = els.oppAvatar || (hasDoc ? document.getElementById('duelHudOppAvatar') : null);
        if (oppNameEl) oppNameEl.textContent = this.opponentProfile.name || 'CHALLENGER';
        if (oppTitleEl) oppTitleEl.textContent = `«${this.opponentProfile.title || 'ASHEN BLADE'}»`;
        if (oppAvatarEl && this.opponentProfile.avatar) {
            oppAvatarEl.src = this.opponentProfile.avatar;
        }
    }

    _updateHudStatus(text) {
        this.lastHudStatus = `[${(this.activeTransport || 'NET').toUpperCase()}] ${text}`;
        const els = this._hudEls || {};
        const hasDoc = typeof document !== 'undefined';
        const statusEl = els.status || (hasDoc ? document.getElementById('duelHudStatus') : null);
        const codeEl = els.roomCopy || (hasDoc ? document.getElementById('duelHudRoomCopy') : null);
        if (statusEl) statusEl.textContent = this.lastHudStatus;
        if (codeEl) codeEl.textContent = `CODE: ${this.roomCode} 📋`;
    }

    _updateHudPing() {
        const els = this._hudEls || {};
        const pingEl = els.ping || (typeof document !== 'undefined' ? document.getElementById('duelHudPing') : null);
        if (pingEl) pingEl.textContent = this.pingMs > 0 ? `${this.pingMs} ms` : '-- ms';
    }

    _updateHudHealth() {
        const els = this._hudEls || {};
        const myHpEl = els.myHp || (typeof document !== 'undefined' ? document.getElementById('duelHudMyHp') : null);
        const oppHpEl = els.oppHp || (typeof document !== 'undefined' ? document.getElementById('duelHudOppHp') : null);
        const scoreEl = els.score || (typeof document !== 'undefined' ? document.getElementById('duelHudScore') : null);
        const oppNameEl = els.oppName || (typeof document !== 'undefined' ? document.getElementById('duelHudOppName') : null);

        const player = this.engine && this.engine.player;
        if (myHpEl && player) {
            const pct = `${Math.max(0, Math.min(100, (player.health / (player.maxHealth || 100)) * 100))}%`;
            if (pct !== this._lastHudMyHp) {
                this._lastHudMyHp = pct;
                myHpEl.style.width = pct;
            }
        }

        const rp = this._remoteList[0];
        if (oppHpEl) {
            const oppPct = rp ? `${Math.max(0, Math.min(100, (rp.health / (rp.maxHealth || 100)) * 100))}%` : '0%';
            if (oppPct !== this._lastHudOppHp) {
                this._lastHudOppHp = oppPct;
                oppHpEl.style.width = oppPct;
            }
            if (rp && oppNameEl) {
                const name = rp.displayName || 'CHALLENGER';
                if (name !== this._lastHudOppName) {
                    this._lastHudOppName = name;
                    oppNameEl.textContent = name;
                }
            }
        }

        if (scoreEl) {
            const myScore = this.scores[this.localSlot] || 0;
            const oppScore = this.scores[1 - this.localSlot] || 0;
            const scoreText = `${myScore} — ${oppScore}`;
            if (scoreText !== this._lastHudScore) {
                this._lastHudScore = scoreText;
                scoreEl.textContent = scoreText;
            }
        }
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        clearTimeout(this._copyResetTimer);
        this._copyResetTimer = null;
        this.disconnect('DISPOSED');

        if (typeof document !== 'undefined') {
            if (document.body) document.body.classList.remove('pvp-duel-active');
            const hud = (this._hudEls && this._hudEls.root) || document.getElementById('duelHudBar');
            if (hud) hud.remove();
        }
        this._hudEls = null;
    }
}
