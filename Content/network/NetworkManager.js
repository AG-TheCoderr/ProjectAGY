import * as THREE from 'three';
import { CombatValidator } from './CombatValidator.js?v=2';
import { RemotePlayer } from './RemotePlayer.js?v=3';
import { COMPACT_STATE_LEN, createReusableStateObject, packCompactState, unpackCompactState } from './NetworkProtocol.js';
import { getConfiguredServerWsUrl, isLocalDevHost } from '../engine/config/ReleaseConfig.js';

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
        this.localId = 'p_' + Math.random().toString(36).substring(2, 9);
        this.localSlot = typeof config.slot === 'number' ? config.slot : 0;
        this.roomCode = this.config.roomCode || this._generateRoomCode();

        this.validator = new CombatValidator();     // Used by Host in P2P mode
        this.peerValidator = new CombatValidator(); // Used by Guest in P2P mode to cross-check Host sanity
        this.remotePlayers = new Map();             // id -> RemotePlayer

        this.sendInterval = 1 / 60; // 60 Hz outbound state tick for smooth 1v1 duels
        this._sendAccumulator = 0;
        this.pingMs = 0;
        this._lastPingSent = 0;
        this._pingTimer = null;
        this._roundResetTimeout = null;
        this.scores = { 0: 0, 1: 0 };

        this._tempSwordWorldPos = new THREE.Vector3();
        this._tempSwordWorldQuat = new THREE.Quaternion();
        this._tempBladeBase = new THREE.Vector3();
        this._tempBladeTip = new THREE.Vector3();
        this._tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');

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

    async connect() {
        this._updateHudStatus('CONNECTING TO DUEL ARENA...');
        const isStaticCloudHost = typeof window !== 'undefined' && /github\.io|netlify\.app|vercel\.app|pages\.dev/i.test(window.location.hostname);
        const hasConfiguredRender = Boolean(getConfiguredServerWsUrl(this.config.serverUrl));

        // Same-Wi-Fi direct low-latency WebRTC P2P path (falls back cleanly to Render WS if AP-isolated)
        if (this.config.preferSameWifiP2P && this.config.transport === 'auto') {
            this._updateHudStatus('SAME WI-FI DETECTED · DIRECT P2P LINK...');
            const p2pOk = await this._connectPeerJS({ waitForPeerHandshakeMs: 4500 });
            if (p2pOk) return;
            console.warn('[NetworkManager] Same-Wi-Fi P2P handshake timed out, falling back to Render WebSocket...');
            if (this.peer) {
                try { this.peer.destroy(); } catch (_) {}
                this.peer = null;
                this.p2pConn = null;
            }
            const wsFallbackOk = await this._tryConnectWebSocket();
            if (wsFallbackOk) return;
            this._updateHudStatus('CONNECTION FAILED · RETRY DUEL');
            return;
        }

        const preferred = this.config.transport === 'auto'
            ? ((isStaticCloudHost && !hasConfiguredRender) ? 'p2p' : 'ws')
            : this.config.transport;

        if (preferred === 'ws' || preferred === 'auto') {
            const wsOk = await this._tryConnectWebSocket();
            if (wsOk) return;
            if (this.config.transport === 'ws') {
                this._updateHudStatus('SERVER OFFLINE · TRY AUTO OR P2P MODE');
                return;
            }
            console.warn('[NetworkManager] Dedicated WebSocket server unreachable, attempting PeerJS WebRTC P2P fallback...');
        }

        const p2pOk = await this._connectPeerJS();
        if (!p2pOk && !this.ws) {
            this._updateHudStatus('SERVER OFFLINE · CHECK CONNECTION OR RETRY');
        }
    }

    async _tryConnectWebSocket() {
        const candidates = this._getWsCandidates();
        for (const url of candidates) {
            const ok = await this._probeWebSocket(url);
            if (ok) {
                this.config.serverUrl = url;
                return true;
            }
        }
        return false;
    }

    _probeWebSocket(url) {
        return new Promise((resolve) => {
            let settled = false;
            let socket;
            try {
                socket = new WebSocket(url);
            } catch (e) {
                resolve(false);
                return;
            }

            const probeTimeoutMs = /^wss:\/\//i.test(url) ? 4500 : 1500;
            const timeout = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    try { socket.close(); } catch (_) {}
                    resolve(false);
                }
            }, probeTimeoutMs);

            socket.onopen = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                this.ws = socket;
                this.activeTransport = 'ws';
                this._setupWebSocketHandlers(socket);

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
                resolve(true);
            };

            socket.onerror = () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timeout);
                    resolve(false);
                }
            };
        });
    }

    _setupWebSocketHandlers(socket) {
        socket.onmessage = (event) => {
            let msg;
            try {
                msg = JSON.parse(event.data);
            } catch (_) {
                return;
            }
            this._handleIncomingPacket(msg);
        };

        socket.onclose = () => {
            this._updateHudStatus('DISCONNECTED FROM SERVER');
        };
    }

    async _loadPeerJSClass() {
        if (window.Peer) return window.Peer;
        try {
            const mod = await import('https://esm.sh/peerjs@1.5.4');
            return mod.Peer || mod.default;
        } catch (err) {
            console.error('[NetworkManager] Failed to import PeerJS:', err);
            throw err;
        }
    }

    async _connectPeerJS(opts = {}) {
        this.activeTransport = 'p2p';
        const waitForPeerHandshakeMs = Number(opts.waitForPeerHandshakeMs) || 0;
        let PeerClass;
        try {
            PeerClass = await this._loadPeerJSClass();
        } catch (_) {
            this._updateHudStatus('P2P SIGNAL UNAVAILABLE · CHECK CONNECTION');
            return false;
        }

        const effectiveMode = this.config.p2pRole
            ? this.config.p2pRole
            : ((this.config.mode === 'join' && this.config.roomCode) ? 'join' : 'host');
        this.isHost = (effectiveMode === 'host');

        // Give host a brief head-start to claim the PeerJS room ID when both players transition simultaneously
        if (!this.isHost && waitForPeerHandshakeMs > 0) {
            await new Promise(r => setTimeout(r, 350));
        }

        return new Promise((resolve) => {
            let settled = false;
            const finish = (ok) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve(ok);
            };
            const timeout = setTimeout(() => {
                finish(false);
            }, waitForPeerHandshakeMs > 0 ? Math.max(5000, waitForPeerHandshakeMs + 1500) : 6000);

            if (this.isHost) {
                this.localSlot = 0;
                this.localId = 'host_0';
                const safeCode = String(this.roomCode || '').replace(/[^A-Z0-9]/g, '').slice(0, 6);
                const peerId = `aethoria-duel-${safeCode}`;
                try {
                    this.peer = new PeerClass(peerId);
                } catch (e) {
                    finish(false);
                    return;
                }

                this.peer.on('open', () => {
                    this.validator.initPlayer(this.localId, 0, { x: 0, y: 6, z: 14 });
                    this._applyLocalSpawnSlot(0);
                    this._updateHudStatus(`ROOM CODE: ${safeCode} — WAITING FOR CHALLENGER...`);
                    if (waitForPeerHandshakeMs <= 0) {
                        finish(true);
                    }
                });

                this.peer.on('connection', (conn) => {
                    this.p2pConn = conn;
                    this._setupP2PConnection(conn, 'guest_1', () => finish(true));
                });

                this.peer.on('error', (err) => {
                    if (err && err.type === 'unavailable-id' && waitForPeerHandshakeMs <= 0) {
                        // If room code already exists, join it as guest!
                        this.isHost = false;
                        this.config.mode = 'join';
                        this.config.p2pRole = 'join';
                        try { this.peer.destroy(); } catch (_) {}
                        this._connectPeerJS(opts).then(finish);
                    } else {
                        finish(false);
                        this._updateHudStatus(`P2P ERROR: ${err.type || 'SIGNAL'}`);
                    }
                });
            } else {
                this.localSlot = 1;
                this.localId = 'guest_1';
                try {
                    this.peer = new PeerClass();
                } catch (e) {
                    finish(false);
                    return;
                }

                this.peer.on('open', () => {
                    const safeCode = String(this.roomCode || '').replace(/[^A-Z0-9]/g, '').slice(0, 6);
                    const targetPeerId = `aethoria-duel-${safeCode}`;
                    this._updateHudStatus(`CONNECTING TO ROOM ${safeCode}...`);
                    const conn = this.peer.connect(targetPeerId, { reliable: true });
                    this.p2pConn = conn;
                    this._setupP2PConnection(conn, 'host_0', () => finish(true));
                    if (waitForPeerHandshakeMs <= 0) {
                        finish(true);
                    }
                });

                this.peer.on('error', (err) => {
                    finish(false);
                    this._updateHudStatus(`ROOM ${this.roomCode} NOT FOUND (${err.type || 'ERR'})`);
                });
            }
        });
    }

    _setupP2PConnection(conn, remotePeerId, onConnected = null) {
        conn.on('open', () => {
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

        conn.on('close', () => {
            this._removeRemotePlayer(remotePeerId);
            this._updateHudStatus(`OPPONENT LEFT · ROOM ${this.roomCode}`);
        });
    }

    _sendPacket(payload) {
        if (this.activeTransport === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(payload));
        } else if (this.activeTransport === 'p2p' && this.p2pConn && this.p2pConn.open) {
            this.p2pConn.send(payload);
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
        if (!msg || !msg.type) return;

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
                    const rp = this._spawnOrGetRemotePlayer(senderId, 1, msg.name || 'CHALLENGER');
                    rp.displayName = msg.name || 'CHALLENGER';
                    this._updateHudStatus(`VS ${rp.displayName} · ROOM ${this.roomCode}`);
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
                const rp = this._spawnOrGetRemotePlayer(oppId, oppSlot, msg.name || 'CHALLENGER');
                rp.displayName = msg.name || 'CHALLENGER';
                this._updateHudStatus(`VS ${msg.name || 'CHALLENGER'} · ROOM ${this.roomCode}`);
                break;
            }

            case 'opponent_left': {
                if (msg.opponentId) this._removeRemotePlayer(msg.opponentId);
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
                const fromId = msg.id || senderId;
                if (!fromId || fromId === this.localId) return;

                // Zero-GC decode compact 60Hz 's' wire array OR legacy 'state' object
                const stateData = (msg.type === 's' && Array.isArray(msg.d))
                    ? unpackCompactState(msg.d, this._inboundState)
                    : msg.state;
                if (!stateData) return;

                // If we are P2P Host, run CombatValidator velocity & blade tether clamping first (Zero-GC in-place)
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const validated = this.validator.updatePlayerState(fromId, stateData, Date.now());
                    stateData.pos.x = validated.validPos.x; stateData.pos.y = validated.validPos.y; stateData.pos.z = validated.validPos.z;
                    stateData.bladeBase.x = validated.bladeBase.x; stateData.bladeBase.y = validated.bladeBase.y; stateData.bladeBase.z = validated.bladeBase.z;
                    stateData.bladeTip.x = validated.bladeTip.x; stateData.bladeTip.y = validated.bladeTip.y; stateData.bladeTip.z = validated.bladeTip.z;
                    stateData.hp = validated.hp;
                } else if (this.activeTransport === 'p2p' && !this.isHost) {
                    // Guest cross-verifies Host's state velocity/tether in local peerValidator
                    const checked = this.peerValidator.updatePlayerState(fromId, stateData, Date.now());
                    stateData.pos.x = checked.validPos.x; stateData.pos.y = checked.validPos.y; stateData.pos.z = checked.validPos.z;
                    stateData.bladeBase.x = checked.bladeBase.x; stateData.bladeBase.y = checked.bladeBase.y; stateData.bladeBase.z = checked.bladeBase.z;
                    stateData.bladeTip.x = checked.bladeTip.x; stateData.bladeTip.y = checked.bladeTip.y; stateData.bladeTip.z = checked.bladeTip.z;
                }

                const rp = this._spawnOrGetRemotePlayer(fromId, 1 - this.localSlot);
                rp.applyNetworkState(stateData);
                this._updateHudHealth();
                break;
            }

            case 'hit_claim': {
                // Only processed by P2P Host Authority
                if (this.activeTransport === 'p2p' && this.isHost) {
                    const attackerId = senderId || msg.attackerId;
                    const result = this.validator.validateHit(attackerId, msg.targetId, msg, Date.now());
                    if (result.valid) {
                        if (result.outcome === 'clash') {
                            const clashMsg = { type: 'authoritative_clash', clashPos: result.clashPos };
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
                        const clashMsg = { type: 'authoritative_clash', clashPos: res.clashPos };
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
                const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                const alreadyTriggeredLocalClash = Boolean(
                    player && player._lastSwordClashMs !== undefined && (nowMs - player._lastSwordClashMs) < 240
                );
                if (player && typeof player.applySwordClash === 'function') {
                    player.applySwordClash(msg.clashPos);
                }
                for (const rp of this.remotePlayers.values()) {
                    if (rp && typeof rp.triggerClash === 'function') {
                        rp.triggerClash(msg.clashPos);
                    }
                }
                if (typeof window !== 'undefined') {
                    // Only fire clash juice/audio/sparks here if player.applySwordClash didn't already trigger them this burst
                    if (!alreadyTriggeredLocalClash && (!player || typeof player.applySwordClash !== 'function')) {
                        if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                            window.combatJuice.trigger('pvp_clash', 1, msg.clashPos);
                        }
                        if (window.audioManager) {
                            if (typeof window.audioManager.playSwordClash === 'function') {
                                window.audioManager.playSwordClash(1.0, msg.clashPos);
                            }
                            if (typeof window.audioManager.playImpactBassDrop === 'function') {
                                window.audioManager.playImpactBassDrop(0.95, false, msg.clashPos);
                            }
                        }
                        if (window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
                            window.particleIntegration.fire('swordSpark', {
                                verb: 'impact',
                                position: msg.clashPos,
                                power: 2.2
                            });
                        }
                    }
                    if (typeof window.recordDuelClash === 'function') {
                        window.recordDuelClash();
                    }
                }
                // UI clash banner suppressed per combat clarity preference ("remove the ui only")
                break;
            }

            case 'round_reset': {
                this._executeRoundReset();
                break;
            }

            case 'match_rematch': {
                this.scores = { 0: 0, 1: 0 };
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
                if (typeof msg.t === 'number') {
                    this.pingMs = Math.max(1, Math.round(performance.now() - msg.t));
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
        // Fast early exit if offline in single player with no active remote entities
        if (!this.isConnected && this.remotePlayers.size === 0) return;

        // Always step remote player visual interpolation & GPU sword trails using dilated sim dt
        if (this.remotePlayers.size > 0) {
            for (const rp of this.remotePlayers.values()) {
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

        const round3 = (v) => Math.round(v * 1000) * 0.001;
        const round4 = (v) => Math.round(v * 10000) * 0.0001;

        const st = this._outboundState;
        const slash = player.slashAbility;

        const armIk = player.body && player.body.swordArmIK;
        const anim = player.body && player.body.animator;
        const round2 = (v) => Math.round(v * 100) * 0.01;

        if (slash && slash.sword) {
            if (player.body && player.body.skeleton && player.body.skeleton.root) {
                player.body.skeleton.root.updateMatrixWorld(true);
            } else if (slash.swordPivot) {
                slash.swordPivot.updateMatrixWorld(true);
                slash.sword.updateMatrixWorld(true);
            } else {
                slash.sword.updateMatrixWorld(true);
            }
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

        this._tempEuler.setFromQuaternion(player.camera.quaternion, 'YXZ');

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
                    const clashMsg = { type: 'authoritative_clash', clashPos: result.clashPos };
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
                const msg = { type: 'authoritative_clash', clashPos: res.clashPos };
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

    _spawnOrGetRemotePlayer(id, slot = 1, name = 'CHALLENGER') {
        if (this.remotePlayers.has(id)) {
            return this.remotePlayers.get(id);
        }

        const spawnZ = slot === 0 ? 14 : -14;
        const spawnBodyYaw = slot === 0 ? Math.PI : 0;
        let spawnY = 6.0;
        if (this.engine && this.engine.groundMesh && this.engine.player && this.engine.player.raycaster) {
            const rayOrigin = new THREE.Vector3(0, 80, spawnZ);
            this.engine.player.raycaster.set(rayOrigin, new THREE.Vector3(0, -1, 0));
            this.engine.player.raycaster.far = 160;
            const hits = this.engine.player.raycaster.intersectObject(this.engine.groundMesh, false);
            if (hits.length > 0) {
                spawnY = hits[0].point.y + 0.02; // Feet sit flush on ground surface
            }
        }

        const rp = new RemotePlayer(id, this.engine.scene, this.engine.swordTemplate, this, {
            name,
            spawnPos: { x: 0, y: spawnY, z: spawnZ },
            spawnYaw: spawnBodyYaw
        });

        this.remotePlayers.set(id, rp);
        if (this.engine && Array.isArray(this.engine.mobs) && !this.engine.mobs.includes(rp)) {
            this.engine.mobs.push(rp);
        }
        if (this.engine && Array.isArray(this.engine.entities) && !this.engine.entities.includes(rp)) {
            this.engine.entities.push(rp);
        }
        if (window.entities && Array.isArray(window.entities) && !window.entities.includes(rp)) {
            window.entities.push(rp);
        }
        this._updateHudHealth();
        return rp;
    }

    _removeRemotePlayer(id) {
        const rp = this.remotePlayers.get(id);
        if (!rp) return;
        rp.dispose();
        this.remotePlayers.delete(id);
        if (this.engine && Array.isArray(this.engine.mobs)) {
            const idx = this.engine.mobs.indexOf(rp);
            if (idx !== -1) this.engine.mobs.splice(idx, 1);
        }
        if (this.engine && Array.isArray(this.engine.entities)) {
            const eIdx = this.engine.entities.indexOf(rp);
            if (eIdx !== -1) this.engine.entities.splice(eIdx, 1);
        }
        if (window.entities && Array.isArray(window.entities)) {
            const wIdx = window.entities.indexOf(rp);
            if (wIdx !== -1) window.entities.splice(wIdx, 1);
        }
    }

    _applyLocalSpawnSlot(slot) {
        const player = this.engine && this.engine.player;
        if (!player) return;

        const spawnZ = slot === 0 ? 14 : -14;
        const camYaw = slot === 0 ? 0 : Math.PI;
        const bodyYaw = slot === 0 ? Math.PI : 0;
        let spawnY = 10.0;
        let groundY = -10.74;

        if (this.engine.groundMesh && player.raycaster) {
            const rayOrigin = new THREE.Vector3(0, 80, spawnZ);
            player.raycaster.set(rayOrigin, new THREE.Vector3(0, -1, 0));
            player.raycaster.far = 160;
            const hits = player.raycaster.intersectObject(this.engine.groundMesh, false);
            if (hits.length > 0) {
                groundY = hits[0].point.y;
                spawnY = groundY + player.eyeLevelOffset;
            }
        }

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

        const banner = document.getElementById('duelRoundBanner');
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
                        this.scores = { 0: 0, 1: 0 };
                        this.validator.resetRound();
                        this.peerValidator.resetRound();
                        this._sendPacket({ type: 'match_rematch' });
                        this._executeRoundReset();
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

    _executeRoundReset() {
        const banner = document.getElementById('duelRoundBanner');
        if (banner) banner.style.display = 'none';

        this.validator.resetRound();
        this.peerValidator.resetRound();

        const player = this.engine && this.engine.player;
        if (player) {
            player.health = player.maxHealth;
            if (window.playerHud && typeof window.playerHud.setHealth === 'function') {
                window.playerHud.setHealth(player.health, player.maxHealth);
            }
            this._applyLocalSpawnSlot(this.localSlot);
        }

        for (const rp of this.remotePlayers.values()) {
            const oppSlot = 1 - this.localSlot;
            const oppZ = oppSlot === 0 ? 14 : -14;
            const oppBodyYaw = oppSlot === 0 ? Math.PI : 0;
            let oppY = 6.0;
            if (this.engine && this.engine.groundMesh && player && player.raycaster) {
                const rayOrigin = new THREE.Vector3(0, 80, oppZ);
                player.raycaster.set(rayOrigin, new THREE.Vector3(0, -1, 0));
                player.raycaster.far = 160;
                const hits = player.raycaster.intersectObject(this.engine.groundMesh, false);
                if (hits.length > 0) {
                    oppY = hits[0].point.y + 0.02;
                }
            } else if (player) {
                oppY = player.playerY - player.eyeLevelOffset + 0.02;
            }
            rp.respawn({ x: 0, y: oppY, z: oppZ }, oppBodyYaw);
        }

        this._updateHudHealth();
    }

    _showClashBanner() {
        // UI clash banner suppressed per combat clarity preference ("remove the ui only")
    }

    _startPingLoop() {
        clearInterval(this._pingTimer);
        this._pingTimer = setInterval(() => {
            this._sendPacket({ type: 'ping_req', t: performance.now() });
        }, 2000);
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
                    navigator.clipboard.writeText(this.roomCode);
                    copyBtn.textContent = `COPIED: ${this.roomCode} ✓`;
                    setTimeout(() => {
                        copyBtn.textContent = `CODE: ${this.roomCode} 📋`;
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
        const oppNameEl = els.oppName || document.getElementById('duelHudOppName');
        const oppTitleEl = els.oppTitle || document.getElementById('duelHudOppTitle');
        const oppAvatarEl = els.oppAvatar || document.getElementById('duelHudOppAvatar');
        if (oppNameEl) oppNameEl.textContent = this.opponentProfile.name || 'CHALLENGER';
        if (oppTitleEl) oppTitleEl.textContent = `«${this.opponentProfile.title || 'ASHEN BLADE'}»`;
        if (oppAvatarEl && this.opponentProfile.avatar) {
            oppAvatarEl.src = this.opponentProfile.avatar;
        }
    }

    _updateHudStatus(text) {
        const els = this._hudEls || {};
        const statusEl = els.status || document.getElementById('duelHudStatus');
        const codeEl = els.roomCopy || document.getElementById('duelHudRoomCopy');
        if (statusEl) statusEl.textContent = `[${(this.activeTransport || 'NET').toUpperCase()}] ${text}`;
        if (codeEl) codeEl.textContent = `CODE: ${this.roomCode} 📋`;
    }

    _updateHudPing() {
        const els = this._hudEls || {};
        const pingEl = els.ping || document.getElementById('duelHudPing');
        if (pingEl) pingEl.textContent = `${this.pingMs} ms`;
    }

    _updateHudHealth() {
        const els = this._hudEls || {};
        const myHpEl = els.myHp || document.getElementById('duelHudMyHp');
        const oppHpEl = els.oppHp || document.getElementById('duelHudOppHp');
        const scoreEl = els.score || document.getElementById('duelHudScore');
        const oppNameEl = els.oppName || document.getElementById('duelHudOppName');

        const player = this.engine && this.engine.player;
        if (myHpEl && player) {
            myHpEl.style.width = `${Math.max(0, Math.min(100, (player.health / player.maxHealth) * 100))}%`;
        }

        const rp = this.remotePlayers.values().next().value;
        if (oppHpEl && rp) {
            oppHpEl.style.width = `${Math.max(0, Math.min(100, (rp.health / rp.maxHealth) * 100))}%`;
            if (oppNameEl) oppNameEl.textContent = rp.displayName || 'CHALLENGER';
        }

        if (scoreEl) {
            const myScore = this.scores[this.localSlot] || 0;
            const oppScore = this.scores[1 - this.localSlot] || 0;
            scoreEl.textContent = `${myScore} — ${oppScore}`;
        }
    }

    dispose() {
        clearInterval(this._pingTimer);
        clearTimeout(this._roundResetTimeout);
        if (this.ws) {
            try { this.ws.close(); } catch (_) {}
            this.ws = null;
        }
        if (this.p2pConn) {
            try { this.p2pConn.close(); } catch (_) {}
            this.p2pConn = null;
        }
        if (this.peer) {
            try { this.peer.destroy(); } catch (_) {}
            this.peer = null;
        }
        for (const id of Array.from(this.remotePlayers.keys())) {
            this._removeRemotePlayer(id);
        }
        this.remotePlayers.clear();

        if (typeof document !== 'undefined') {
            if (document.body) document.body.classList.remove('pvp-duel-active');
            const hud = (this._hudEls && this._hudEls.root) || document.getElementById('duelHudBar');
            if (hud) hud.remove();
        }
        this._hudEls = null;
    }
}
