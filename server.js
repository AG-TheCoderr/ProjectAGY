import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CombatValidator } from './Content/network/CombatValidator.js';
import { COMPACT_STATE_LEN, createReusableStateObject, unpackCompactState } from './Content/network/NetworkProtocol.js';

const _serverStateScratch = createReusableStateObject();
const _cleanCompactScratch = new Array(COMPACT_STATE_LEN).fill(0);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONTENT_DIR = path.join(__dirname, 'Content');
const PORT = Number(process.env.PORT) || 8080;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS) || 200;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 100;
const MAX_CLIENTS_PER_IP = Number(process.env.MAX_CLIENTS_PER_IP) || 8;
const MAX_MESSAGES_PER_SEC = Number(process.env.MAX_MESSAGES_PER_SEC) || 140;
const MAX_LOBBY_EVENTS_PER_5S = Number(process.env.MAX_LOBBY_EVENTS_PER_5S) || 20;
const MAX_CHALLENGES_PER_10S = Number(process.env.MAX_CHALLENGES_PER_10S) || 3;
const MAX_HTTP_REQ_PER_10S = Number(process.env.MAX_HTTP_REQ_PER_10S) || 180;
const MAX_WS_CONNECTS_PER_10S = Number(process.env.MAX_WS_CONNECTS_PER_10S) || 16;
const MAX_SOCKET_BACKPRESSURE_DROP = 262144; // 256 KB: drop non-critical 60Hz frames
const MAX_SOCKET_BACKPRESSURE_KILL = 524288; // 512 KB: disconnect stalled consumer (OOM guard)
const MATCH_TARGET_WINS = 2; // Best of 3 (matches NetworkManager.js)
const FLOOD_BAN_MS = 30000;
const SERVER_START_MS = Date.now();
const NETWORK_HASH_SALT = crypto.randomBytes(16).toString('hex');
const ALLOWED_ORIGINS = new Set(
    (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map(s => s.trim().toLowerCase().replace(/\/+$/, ''))
        .filter(Boolean)
);

// Bounded per-IP abuse tracking maps (swept every 5s)
const httpRateBuckets = new Map();  // ipHash -> { start, count }
const wsConnectBuckets = new Map(); // ipHash -> { start, count }
const bannedIpHashes = new Map();   // ipHash -> expiresAtMs

function isPrivateOrLoopbackIp(ip) {
    if (!ip) return true;
    const clean = ip.replace(/^::ffff:/i, '');
    return clean === '::1' ||
        clean === '127.0.0.1' ||
        /^10\./.test(clean) ||
        /^192\.168\./.test(clean) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(clean) ||
        /^fc00:|^fd[0-9a-f]{2}:|^fe80:/i.test(clean);
}

/**
 * Reverse-proxy-safe client IP extractor (blocks X-Forwarded-For spoofing on Render/Cloudflare).
 * Priority: Cloudflare's authoritative `cf-connecting-ip` / `true-client-ip` -> rightmost public
 * proxy-appended entry in `x-forwarded-for` -> raw TCP socket remoteAddress.
 */
function getClientIp(req) {
    const cfIp = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
        return cfIp.trim().slice(0, 64);
    }
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        const parts = xff.split(',').map(s => s.trim()).filter(Boolean);
        // Walk from rightmost (most-recently proxy-appended) to ignore attacker-prepended spoofed IPs
        for (let i = parts.length - 1; i >= 0; i--) {
            if (!isPrivateOrLoopbackIp(parts[i])) {
                return parts[i].slice(0, 64);
            }
        }
        if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
    }
    return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function hashNetworkIp(ip) {
    if (!ip || ip === 'unknown') return '';
    return crypto.createHmac('sha256', NETWORK_HASH_SALT).update(ip).digest('hex').slice(0, 16);
}

function checkRateBucket(map, key, limit, windowMs, now = Date.now()) {
    if (!key) return true;
    if (map.size > 4000) {
        // Hard cap prevents memory growth under distributed IP spray
        map.clear();
    }
    let entry = map.get(key);
    if (!entry || now - entry.start >= windowMs) {
        entry = { start: now, count: 1 };
        map.set(key, entry);
        return true;
    }
    entry.count++;
    return entry.count <= limit;
}

function isIpBanned(ipHash, now = Date.now()) {
    if (!ipHash) return false;
    const exp = bannedIpHashes.get(ipHash);
    if (!exp) return false;
    if (now >= exp) {
        bannedIpHashes.delete(ipHash);
        return false;
    }
    return true;
}

function banIpTemporarily(ipHash, durationMs = FLOOD_BAN_MS) {
    if (!ipHash) return;
    if (bannedIpHashes.size > 2000) bannedIpHashes.clear();
    bannedIpHashes.set(ipHash, Date.now() + durationMs);
}

function isOriginAllowed(req) {
    if (ALLOWED_ORIGINS.size === 0) return true;
    const rawOrigin = (req.headers.origin || '').trim().toLowerCase().replace(/\/+$/, '');
    if (!rawOrigin) return !IS_PROD;
    if (ALLOWED_ORIGINS.has(rawOrigin)) return true;
    const host = (req.headers.host || '').trim().toLowerCase();
    if (host && (rawOrigin === `https://${host}` || rawOrigin === `http://${host}`)) return true;
    return false;
}

function applySecurityHeaders(headers = {}) {
    const base = {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'geolocation=(), microphone=(), payment=()',
        'Cross-Origin-Resource-Policy': 'same-origin'
    };
    if (IS_PROD) {
        base['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    return { ...base, ...headers };
}

function countClientsByNetworkHash(hash) {
    if (!hash) return 0;
    let count = 0;
    for (const c of connectedClients.values()) {
        if (c.readyState === 1 && c.networkHash === hash) count++;
    }
    return count;
}

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.cube': 'text/plain; charset=utf-8',
    '.wasm': 'application/wasm'
};

/**
 * Lightweight RFC-6455 WebSocket wrapper using native Node.js `net.Socket` + `crypto`.
 * Runs out-of-the-box with zero npm dependencies required.
 */
class NativeWebSocketClient {
    constructor(socket) {
        this.socket = socket;
        this.readyState = 1; // OPEN
        this.id = 'c_' + crypto.randomBytes(8).toString('hex');
        this.name = 'RONIN';
        this.roomCode = null;
        this.slot = 0;
        this.networkHash = '';
        this.connectedAt = Date.now();
        this.hasReceivedMessage = false;
        this._buffer = Buffer.alloc(0);
        this._msgWindowStart = Date.now();
        this._msgCount = 0;
        this._lobbyWindowStart = Date.now();
        this._lobbyCount = 0;
        this._challengeWindowStart = Date.now();
        this._challengeCount = 0;
        this._rateViolations = 0;

        this.onmessage = null;
        this.onclose = null;

        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._handleClose());
        socket.on('end', () => this._handleClose());
        socket.on('error', () => this._handleClose());
    }

    send(data, droppable = false) {
        if (this.readyState !== 1) return;
        const queuedBytes = this.socket.writableLength || 0;
        if (queuedBytes > MAX_SOCKET_BACKPRESSURE_KILL) {
            // Stalled consumer OOM protection
            this.close();
            return;
        }
        if (droppable && queuedBytes > MAX_SOCKET_BACKPRESSURE_DROP) {
            return;
        }
        const str = typeof data === 'string' ? data : JSON.stringify(data);
        const payload = Buffer.from(str, 'utf8');
        const len = payload.length;

        let header;
        if (len < 126) {
            header = Buffer.alloc(2);
            header[0] = 0x81; // FIN + text frame
            header[1] = len;
        } else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x81;
            header[1] = 126;
            header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.alloc(10);
            header[0] = 0x81;
            header[1] = 127;
            header.writeBigUInt64BE(BigInt(len), 2);
        }

        try {
            this.socket.write(Buffer.concat([header, payload]));
        } catch (_) {
            this._handleClose();
        }
    }

    _onData(chunk) {
        const MAX_WS_FRAME_BYTES = 16384;
        if (this._buffer.length + chunk.length > MAX_WS_FRAME_BYTES * 2) {
            this.close();
            return;
        }
        this._buffer = Buffer.concat([this._buffer, chunk]);

        while (this._buffer.length >= 2) {
            const firstByte = this._buffer[0];
            const secondByte = this._buffer[1];
            const fin = (firstByte & 0x80) !== 0;
            const rsv = firstByte & 0x70;
            const opcode = firstByte & 0x0f;
            const isMasked = (secondByte & 0x80) !== 0;
            let payloadLen = secondByte & 0x7f;
            let offset = 2;

            // Reject non-zero reserved bits, fragmented frames, or unsupported/binary/reserved opcodes
            if (rsv !== 0 || !fin || (opcode !== 0x01 && opcode !== 0x08 && opcode !== 0x09 && opcode !== 0x0a)) {
                this.close();
                return;
            }

            if (opcode === 0x08) {
                // Close frame
                this.close();
                return;
            }

            // RFC-6455: Client-to-server frames MUST be masked
            if (!isMasked) {
                this.close();
                return;
            }

            if (payloadLen === 126) {
                if (this._buffer.length < 4) return;
                payloadLen = this._buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (this._buffer.length < 10) return;
                payloadLen = Number(this._buffer.readBigUInt64BE(2));
                offset = 10;
            }

            if (payloadLen > MAX_WS_FRAME_BYTES) {
                this.close();
                return;
            }

            const maskLen = isMasked ? 4 : 0;
            const totalFrameLen = offset + maskLen + payloadLen;
            if (this._buffer.length < totalFrameLen) return;

            let payload = this._buffer.subarray(offset + maskLen, totalFrameLen);
            if (isMasked) {
                const mask = this._buffer.subarray(offset, offset + 4);
                const unmasked = Buffer.allocUnsafe(payloadLen);
                for (let i = 0; i < payloadLen; i++) {
                    unmasked[i] = payload[i] ^ mask[i & 3];
                }
                payload = unmasked;
            }

            this._buffer = this._buffer.subarray(totalFrameLen);

            if (opcode === 0x01 && this.onmessage) {
                this.onmessage({ data: payload.toString('utf8') });
            } else if (opcode === 0x09) {
                // RFC 6455 Ping -> Pong echoing exact payload (up to 125 bytes)
                try {
                    const pongPayload = payload.length <= 125 ? payload : payload.subarray(0, 125);
                    const pongFrame = Buffer.allocUnsafe(2 + pongPayload.length);
                    pongFrame[0] = 0x8a;
                    pongFrame[1] = pongPayload.length;
                    pongPayload.copy(pongFrame, 2);
                    this.socket.write(pongFrame);
                } catch (_) {}
            }
        }
    }

    close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        try {
            this.socket.end();
        } catch (_) {}
        this._handleClose();
    }

    _handleClose() {
        if (this.readyState === 3 && this._closedFired) return;
        this.readyState = 3;
        this._closedFired = true;
        if (this.onclose) this.onclose();
    }
}

/* ================= ROOM, PRESENCE & MATCHMAKING REGISTRY ================= */
const rooms = new Map(); // roomCode -> { code, clients: [client0, client1], validator, resetTimer, isPreMatchLobby, readyMap, countdownActive, countdownRemaining, countdownTotal, countdownInterval, countdownCancelledBy, orphanTimer }
const connectedClients = new Map(); // client.id -> client
const matchmakingQueue = new Map(); // clientId -> { client, profile, queuedAt }
const pendingChallenges = new Map(); // challengeId -> { id, fromClientId, targetClientId, roomCode, createdAt, timeout }
const CHALLENGE_EXPIRY_MS = 30000;
const LOBBY_COUNTDOWN_SECONDS = 5;
const LOBBY_COUNTDOWN_TICK_MS = Math.max(50, Math.min(1000, Number(process.env.AGY_LOBBY_COUNTDOWN_TICK_MS) || 1000));
let _challengeSeq = 1;
let quickMatchWaitingRoom = null;

function clearRoomTimers(room) {
    if (!room) return;
    if (room.resetTimer) {
        clearTimeout(room.resetTimer);
        room.resetTimer = null;
    }
    if (room.countdownInterval) {
        clearInterval(room.countdownInterval);
        room.countdownInterval = null;
    }
    if (room.orphanTimer) {
        clearTimeout(room.orphanTimer);
        room.orphanTimer = null;
    }
}

function cancelChallengesForClient(clientId, reason = 'cancelled') {
    for (const [cid, ch] of pendingChallenges.entries()) {
        if (ch.fromClientId === clientId || ch.targetClientId === clientId) {
            if (ch.timeout) clearTimeout(ch.timeout);
            pendingChallenges.delete(cid);
            if (ch.fromClientId === clientId) {
                const target = connectedClients.get(ch.targetClientId);
                if (target && target.readyState === 1) {
                    target.send({
                        type: 'duel_challenge_cancelled',
                        challengeId: cid,
                        roomCode: ch.roomCode,
                        reason
                    });
                }
            } else {
                const sender = connectedClients.get(ch.fromClientId);
                if (sender && sender.readyState === 1) {
                    sender.send({
                        type: 'duel_challenge_declined',
                        challengeId: cid,
                        roomCode: ch.roomCode,
                        reason
                    });
                }
            }
        }
    }
}

// Periodic 5s zombie socket, silent idle socket, unclaimed room & rate-bucket sweep
setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [id, client] of connectedClients.entries()) {
        const silentIdle = !client.hasReceivedMessage && (now - client.connectedAt > 20000);
        const stale = client.lastSeen && (now - client.lastSeen > 35000);
        if (client.readyState !== 1 || silentIdle || stale) {
            try { client.close(); } catch (_) {}
            connectedClients.delete(id);
            removeFromMatchmakingQueue(id);
            cancelChallengesForClient(id, 'offline');
            removeClientFromRoom(client);
            changed = true;
        }
    }
    for (const [code, room] of rooms.entries()) {
        const isReservedTransition = Boolean(room.reservedFor && now < room.reservedFor.until);
        if (room.clients.length === 0 && !isReservedTransition && room.createdAt && (now - room.createdAt > 45000)) {
            clearRoomTimers(room);
            rooms.delete(code);
        }
    }
    for (const [k, v] of httpRateBuckets.entries()) {
        if (now - v.start > 15000) httpRateBuckets.delete(k);
    }
    for (const [k, v] of wsConnectBuckets.entries()) {
        if (now - v.start > 15000) wsConnectBuckets.delete(k);
    }
    for (const [k, exp] of bannedIpHashes.entries()) {
        if (now >= exp) bannedIpHashes.delete(k);
    }
    if (changed) {
        broadcastOnlineRoster();
    }
}, 5000);

function removeFromMatchmakingQueue(clientId) {
    if (matchmakingQueue.has(clientId)) {
        matchmakingQueue.delete(clientId);
        broadcastMatchmakingQueueStatus();
    }
}

function broadcastMatchmakingQueueStatus() {
    const queueCount = matchmakingQueue.size;
    for (const item of matchmakingQueue.values()) {
        if (item.client.readyState === 1) {
            item.client.send({
                type: 'matchmaking_waiting',
                queueCount
            });
        }
    }
}

function sanitizeText(raw, maxLen = 24, fallback = '') {
    if (typeof raw !== 'string') return fallback;
    // Strip HTML delimiters, ASCII control chars, zero-width & BiDi spoofing characters
    const clean = raw
        .replace(/[<>"'`\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
        .trim()
        .slice(0, maxLen);
    return clean || fallback;
}

function sanitizeAvatarDataUrl(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (trimmed.length > 12288) return '';
    if (/^data:image\/(webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^data:image\/svg\+xml[;,]/i.test(trimmed)) {
        if (/<script|javascript:|foreignObject|\bon[a-z]+\s*=/i.test(trimmed)) {
            return '';
        }
        return trimmed.replace(/["`]/g, '%22');
    }
    return '';
}

function applyClientProfile(client, msg = {}) {
    if (msg.operatorId || msg.id) {
        client.operatorId = sanitizeText(String(msg.operatorId || msg.id), 32, client.operatorId || client.id);
    }
    if (msg.name) client.name = sanitizeText(String(msg.name), 18, 'RONIN');
    if (msg.tag) client.tag = String(msg.tag).replace(/[^0-9A-Z#]/gi, '').slice(0, 6);
    if (msg.title) client.title = sanitizeText(String(msg.title), 24, '');
    if (msg.accent) client.accent = sanitizeText(String(msg.accent), 16, '');
    if (msg.avatar !== undefined) {
        const cleanAv = sanitizeAvatarDataUrl(msg.avatar);
        if (cleanAv) client.avatar = cleanAv;
    }
}

let _rosterBroadcastTimer = null;

function _flushOnlineRoster() {
    _rosterBroadcastTimer = null;
    const active = [];
    for (const c of connectedClients.values()) {
        if (c.readyState !== 1) continue;
        const room = c.roomCode ? rooms.get(c.roomCode) : null;
        let status = 'IN LOBBY';
        let openRoomCode = null;
        if (room) {
            if (room.isPreMatchLobby) {
                if (room.clients.length >= 2) {
                    status = 'IN ROOM';
                } else {
                    status = `HOSTING [${room.code}]`;
                    openRoomCode = room.code;
                }
            } else {
                if (room.clients.length >= 2) {
                    status = 'IN DUEL';
                } else {
                    status = `HOSTING [${room.code}]`;
                    openRoomCode = room.code;
                }
            }
        }
        active.push({
            client: c,
            publicEntry: {
                id: c.id,
                name: c.name || 'RONIN',
                tag: c.tag || '0001',
                title: c.title || 'ASHEN BLADE',
                accent: c.accent || 'Crimson',
                avatar: c.avatar || '',
                roomCode: openRoomCode,
                status
            }
        });
    }
    // Never leak another player's private operatorId (prevents room-slot hijacking).
    // Include operatorId ONLY on entries belonging to the recipient's own operator+network so self-filtering works cleanly.
    for (const recipient of connectedClients.values()) {
        if (recipient.readyState !== 1) continue;
        const players = active.map(({ client: c, publicEntry }) => {
            const isOwnOperator = c.id === recipient.id || Boolean(
                c.operatorId &&
                recipient.operatorId &&
                c.operatorId === recipient.operatorId &&
                c.networkHash === recipient.networkHash
            );
            return isOwnOperator
                ? { ...publicEntry, operatorId: c.operatorId || c.id }
                : publicEntry;
        });
        recipient.send({ type: 'online_roster', players }, true);
    }
}

function broadcastOnlineRoster() {
    if (connectedClients.size <= 20) {
        if (_rosterBroadcastTimer) {
            clearTimeout(_rosterBroadcastTimer);
            _rosterBroadcastTimer = null;
        }
        _flushOnlineRoster();
        return;
    }
    if (!_rosterBroadcastTimer) {
        _rosterBroadcastTimer = setTimeout(_flushOnlineRoster, 150);
    }
}

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    do {
        code = '';
        for (let i = 0; i < 4; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (rooms.has(code));
    return code;
}

function createRoom(customCode = null, options = {}) {
    if (rooms.size >= MAX_ROOMS) return null;
    const code = (customCode && !rooms.has(customCode)) ? customCode : generateRoomCode();
    const room = {
        code,
        clients: [],
        validator: new CombatValidator(),
        resetTimer: null,
        createdAt: Date.now(),
        isPreMatchLobby: Boolean(options.isPreMatchLobby),
        readyMap: new Map(),
        countdownActive: false,
        countdownRemaining: 0,
        countdownTotal: LOBBY_COUNTDOWN_SECONDS,
        countdownInterval: null,
        countdownCancelledBy: null,
        orphanTimer: null
    };
    rooms.set(code, room);
    return room;
}

function stopRoomCountdown(room, cancelledByName = null) {
    if (!room) return false;
    const wasActive = Boolean(room.countdownActive || room.countdownInterval);
    if (room.countdownInterval) {
        clearInterval(room.countdownInterval);
        room.countdownInterval = null;
    }
    room.countdownActive = false;
    room.countdownRemaining = 0;
    room.countdownCancelledBy = wasActive ? (cancelledByName || 'PLAYER') : null;
    return wasActive;
}

function buildLobbyRoomStateFor(room, recipient, extra = {}) {
    const sorted = room.clients
        .slice()
        .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
    const sameNetwork = Boolean(
        sorted.length === 2 &&
        sorted[0].networkHash &&
        sorted[1].networkHash &&
        sorted[0].networkHash === sorted[1].networkHash
    );
    const players = sorted.map(c => ({
        id: c.id,
        slot: c.slot ?? 0,
        name: c.name || 'RONIN',
        tag: c.tag || '0001',
        title: c.title || 'ASHEN BLADE',
        accent: c.accent || 'Crimson',
        avatar: c.avatar || '',
        ready: Boolean(room.readyMap && room.readyMap.get(c.id)),
        isYou: c.id === recipient.id
    }));
    return {
        type: 'lobby_room_state',
        roomCode: room.code,
        yourId: recipient.id,
        yourSlot: recipient.slot ?? 0,
        sameNetwork,
        players,
        countdownActive: Boolean(room.countdownActive),
        countdownRemaining: room.countdownRemaining || 0,
        countdownTotal: room.countdownTotal || LOBBY_COUNTDOWN_SECONDS,
        countdownCancelledBy: room.countdownCancelledBy || null,
        ...extra
    };
}

function broadcastLobbyRoomState(room, extra = {}) {
    if (!room || !room.isPreMatchLobby) return;
    for (const c of room.clients) {
        if (c.readyState === 1) {
            c.send(buildLobbyRoomStateFor(room, c, extra));
        }
    }
}

function launchLobbyRoomToArena(room) {
    if (!room || !rooms.has(room.code) || room.clients.length < 2) return;
    stopRoomCountdown(room, null);
    const sorted = room.clients.slice().sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
    const c0 = sorted[0];
    const c1 = sorted[1];
    if (!c0 || !c1 || c0.readyState !== 1 || c1.readyState !== 1) return;

    const sameNetwork = Boolean(
        c0.networkHash &&
        c1.networkHash &&
        c0.networkHash === c1.networkHash
    );

    // Transition room from pre-match lobby into reserved 1v1 arena handoff
    room.isPreMatchLobby = false;
    room.readyMap.clear();
    room.reservedFor = {
        ids: new Set([c0.id, c1.id]),
        operators: new Set([c0.operatorId, c1.operatorId].filter(Boolean)),
        until: Date.now() + 25000
    };
    c0.roomCode = null;
    c1.roomCode = null;
    room.clients = [];
    room.validator = new CombatValidator();

    if (room.orphanTimer) clearTimeout(room.orphanTimer);
    room.orphanTimer = setTimeout(() => {
        room.orphanTimer = null;
        if (rooms.get(room.code) === room && room.clients.length === 0) {
            clearRoomTimers(room);
            rooms.delete(room.code);
        }
    }, 30000);
    if (typeof room.orphanTimer.unref === 'function') room.orphanTimer.unref();

    const makeOpponentProfile = (opp) => ({
        id: opp.id,
        name: opp.name || 'RONIN',
        tag: opp.tag || '0001',
        title: opp.title || 'ASHEN BLADE',
        accent: opp.accent || 'Crimson',
        avatar: opp.avatar || ''
    });

    c0.send({
        type: 'room_launch_match',
        roomCode: room.code,
        yourSlot: 0,
        opponentSlot: 1,
        sameNetwork,
        opponent: makeOpponentProfile(c1)
    });
    c1.send({
        type: 'room_launch_match',
        roomCode: room.code,
        yourSlot: 1,
        opponentSlot: 0,
        sameNetwork,
        opponent: makeOpponentProfile(c0)
    });
    broadcastOnlineRoster();
}

function startLobbyCountdown(room) {
    if (!room || !room.isPreMatchLobby || room.clients.length < 2) return;
    if (room.countdownInterval) {
        clearInterval(room.countdownInterval);
        room.countdownInterval = null;
    }
    room.countdownActive = true;
    room.countdownRemaining = room.countdownTotal || LOBBY_COUNTDOWN_SECONDS;
    room.countdownCancelledBy = null;
    broadcastLobbyRoomState(room, { event: 'countdown_started' });

    room.countdownInterval = setInterval(() => {
        if (!rooms.has(room.code) || !room.isPreMatchLobby) {
            stopRoomCountdown(room, null);
            return;
        }
        const bothReady = room.clients.length === 2 &&
            room.clients.every(c => c.readyState === 1 && Boolean(room.readyMap.get(c.id)));
        if (!bothReady) {
            stopRoomCountdown(room, 'PLAYER');
            broadcastLobbyRoomState(room, { event: 'countdown_cancelled' });
            return;
        }
        room.countdownRemaining -= 1;
        if (room.countdownRemaining > 0) {
            broadcastLobbyRoomState(room, { event: 'countdown_tick' });
        } else {
            launchLobbyRoomToArena(room);
        }
    }, LOBBY_COUNTDOWN_TICK_MS);
}

function scheduleServerRoundReset(room) {
    if (!room) return;
    const s = (room.validator && room.validator.scores) || { 0: 0, 1: 0 };
    if (Math.max(s[0] || 0, s[1] || 0) >= MATCH_TARGET_WINS) return;
    if (room.resetTimer) clearTimeout(room.resetTimer);
    room.resetTimer = setTimeout(() => {
        room.resetTimer = null;
        if (!rooms.has(room.code)) return;
        const curScores = (room.validator && room.validator.scores) || { 0: 0, 1: 0 };
        if (Math.max(curScores[0] || 0, curScores[1] || 0) >= MATCH_TARGET_WINS) return;
        room.validator.resetRound();
        for (const c of room.clients) {
            c.send({ type: 'round_reset' });
        }
    }, 3000);
}

function addClientToRoom(client, room, preferredSlot = null) {
    removeFromMatchmakingQueue(client.id);
    if (room.orphanTimer) {
        clearTimeout(room.orphanTimer);
        room.orphanTimer = null;
    }
    if (client.roomCode && client.roomCode !== room.code) {
        removeClientFromRoom(client);
    }

    // Seamlessly hand off slot ONLY for active arena rooms when both operatorId AND networkHash match
    let inheritedSlot = null;
    if (!room.isPreMatchLobby && client.operatorId) {
        const existingSameOp = room.clients.find(
            c => c.id !== client.id &&
                c.operatorId === client.operatorId &&
                c.networkHash === client.networkHash
        );
        if (existingSameOp) {
            inheritedSlot = existingSameOp.slot;
            existingSameOp.roomCode = null;
            room.clients = room.clients.filter(c => c.id !== existingSameOp.id);
            room.validator.removePlayer(existingSameOp.id);
        }
    }

    if (room.clients.some(c => c.id === client.id)) {
        if (room.isPreMatchLobby) broadcastLobbyRoomState(room);
        return;
    }

    const usedSlots = new Set(room.clients.map(c => c.slot));
    let slot;
    if (inheritedSlot !== null && !usedSlots.has(inheritedSlot)) {
        slot = inheritedSlot;
    } else if ((preferredSlot === 0 || preferredSlot === 1) && !usedSlots.has(preferredSlot)) {
        slot = preferredSlot;
    } else {
        slot = usedSlots.has(0) ? 1 : 0;
    }
    client.slot = slot;
    client.roomCode = room.code;
    room.clients.push(client);

    if (room.isPreMatchLobby) {
        room.readyMap.set(client.id, false);
        stopRoomCountdown(room, null);
        broadcastLobbyRoomState(room, { event: 'player_joined' });
        broadcastOnlineRoster();
        return;
    }

    room.validator.initPlayer(client.id, slot, { x: 0, y: 6, z: slot === 0 ? 14 : -14 });

    const opponent = room.clients.find(c => c.id !== client.id);
    const sameNetwork = Boolean(
        opponent &&
        client.networkHash &&
        opponent.networkHash &&
        client.networkHash === opponent.networkHash
    );

    // Notify joining client
    client.send({
        type: 'room_joined',
        roomCode: room.code,
        yourId: client.id,
        slot,
        sameNetwork,
        opponentId: opponent ? opponent.id : null,
        opponentSlot: opponent ? opponent.slot : null,
        opponentName: opponent ? opponent.name : null,
        opponentTag: opponent ? (opponent.tag || '') : null,
        opponentTitle: opponent ? (opponent.title || '') : null,
        opponentAccent: opponent ? (opponent.accent || '') : null,
        opponentAvatar: opponent ? (opponent.avatar || '') : null
    });

    // Notify already-present opponent
    if (opponent) {
        opponent.send({
            type: 'opponent_joined',
            opponentId: client.id,
            slot,
            sameNetwork,
            name: client.name,
            tag: client.tag || '',
            title: client.title || '',
            accent: client.accent || '',
            avatar: client.avatar || ''
        });
    }
    broadcastOnlineRoster();
}

function removeClientFromRoom(client) {
    if (!client.roomCode) return;
    const room = rooms.get(client.roomCode);
    client.roomCode = null;
    if (!room) return;

    const wasCountdown = stopRoomCountdown(room, client.name || 'OPPONENT');
    if (room.readyMap) room.readyMap.delete(client.id);
    room.clients = room.clients.filter(c => c.id !== client.id);
    room.validator.removePlayer(client.id);

    if (quickMatchWaitingRoom === room.code) {
        quickMatchWaitingRoom = null;
    }

    if (room.clients.length === 0) {
        const isReservedTransition = Boolean(room.reservedFor && Date.now() < room.reservedFor.until);
        if (!isReservedTransition) {
            clearRoomTimers(room);
            rooms.delete(room.code);
        }
    } else {
        if (room.isPreMatchLobby) {
            // Reset remaining player's ready state so a future joiner won't auto-start unannounced
            for (const other of room.clients) {
                if (room.readyMap) room.readyMap.set(other.id, false);
                other.send({
                    type: 'opponent_left',
                    opponentId: client.id,
                    opponentName: client.name || 'OPPONENT',
                    wasPreMatchLobby: true
                });
            }
            broadcastLobbyRoomState(room, {
                event: wasCountdown ? 'countdown_cancelled' : 'opponent_left',
                leftPlayerName: client.name || 'OPPONENT'
            });
        } else {
            // Reset abandoned duel state & timers so any new challenger joining this room starts a fresh 0-0 match
            if (room.resetTimer) {
                clearTimeout(room.resetTimer);
                room.resetTimer = null;
            }
            if (room.validator) {
                room.validator.scores = { 0: 0, 1: 0 };
                room.validator.resetRound();
            }
            for (const other of room.clients) {
                other.send({
                    type: 'opponent_left',
                    opponentId: client.id
                });
            }
        }
    }
    broadcastOnlineRoster();
}

function sanitizeFiniteVec3(v, fx = 0, fy = 0, fz = 0) {
    if (Array.isArray(v)) {
        const x = Number(v[0]);
        const y = Number(v[1]);
        const z = Number(v[2]);
        return [
            Number.isFinite(x) ? x : fx,
            Number.isFinite(y) ? y : fy,
            Number.isFinite(z) ? z : fz
        ];
    }
    if (!v || typeof v !== 'object') return { x: fx, y: fy, z: fz };
    const x = Number(v.x);
    const y = Number(v.y);
    const z = Number(v.z);
    return {
        x: Number.isFinite(x) ? x : fx,
        y: Number.isFinite(y) ? y : fy,
        z: Number.isFinite(z) ? z : fz
    };
}

function sanitizeLegacyStateRelay(rawState, validated, slot) {
    const out = {
        slot,
        pos: validated.validPos,
        bladeBase: validated.bladeBase,
        bladeTip: validated.bladeTip,
        hp: validated.hp,
        yaw: validated.yaw,
        isSwinging: validated.isSwinging,
        swordHeld: validated.swordHeld,
        isGuarding: validated.isGuarding
    };
    if (rawState.vel) out.vel = sanitizeFiniteVec3(rawState.vel, 0, 0, 0);
    if (Array.isArray(rawState.rot) && rawState.rot.length === 4) {
        out.rot = rawState.rot.map((n, i) => Number.isFinite(Number(n)) ? Number(n) : (i === 3 ? 1 : 0));
    }
    if (typeof rawState.pitch === 'number' && Number.isFinite(rawState.pitch)) out.pitch = rawState.pitch;
    if (typeof rawState.camYaw === 'number' && Number.isFinite(rawState.camYaw)) out.camYaw = rawState.camYaw;
    if (rawState.swordPos) out.swordPos = sanitizeFiniteVec3(rawState.swordPos, 0, 0, 0);
    if (Array.isArray(rawState.swordQuat) && rawState.swordQuat.length === 4) {
        out.swordQuat = rawState.swordQuat.map((n, i) => Number.isFinite(Number(n)) ? Number(n) : (i === 3 ? 1 : 0));
    }
    if (typeof rawState.ikWeight === 'number' && Number.isFinite(rawState.ikWeight)) {
        out.ikWeight = Math.max(0, Math.min(1, rawState.ikWeight));
    }
    if (typeof rawState.hasSword === 'boolean') out.hasSword = rawState.hasSword;
    if (typeof rawState.tpMove === 'string') out.tpMove = sanitizeText(rawState.tpMove, 24, '');
    if (typeof rawState.tpSeq === 'number' && Number.isFinite(rawState.tpSeq)) out.tpSeq = rawState.tpSeq | 0;
    if (typeof rawState.tpPhase === 'number' && Number.isFinite(rawState.tpPhase)) out.tpPhase = rawState.tpPhase;
    if (typeof rawState.animState === 'string') out.animState = sanitizeText(rawState.animState, 24, '');
    if (rawState.locomotion && typeof rawState.locomotion === 'object') {
        const l = rawState.locomotion;
        out.locomotion = {
            state: sanitizeText(String(l.state || 'GROUNDED'), 16, 'GROUNDED'),
            grounded: !!l.grounded,
            isSprinting: !!l.isSprinting,
            isSliding: !!l.isSliding,
            slideFactor: Number.isFinite(Number(l.slideFactor)) ? Number(l.slideFactor) : 0,
            skidRatio: Number.isFinite(Number(l.skidRatio)) ? Number(l.skidRatio) : 0,
            crouch: Number.isFinite(Number(l.crouch)) ? Number(l.crouch) : 0,
            isDashing3D: !!l.isDashing3D,
            groundNormal: Array.isArray(l.groundNormal) && l.groundNormal.length === 3
                ? l.groundNormal.map((n, i) => Number.isFinite(Number(n)) ? Number(n) : (i === 1 ? 1 : 0))
                : [0, 1, 0],
            actionType: sanitizeText(String(l.actionType || ''), 24, ''),
            actionSeq: Number.isFinite(Number(l.actionSeq)) ? (Number(l.actionSeq) | 0) : 0,
            actionSide: Number.isFinite(Number(l.actionSide)) ? Number(l.actionSide) : 1,
            actionIntensity: Number.isFinite(Number(l.actionIntensity)) ? Number(l.actionIntensity) : 1
        };
    }
    return out;
}

const LOBBY_RATE_LIMITED_TYPES = new Set([
    'presence_announce',
    'duel_challenge',
    'matchmaking_queue',
    'quick_match',
    'create_room',
    'join_room'
]);

function handleClientMessage(client, rawData) {
    const now = Date.now();
    client.hasReceivedMessage = true;
    if (now - client._msgWindowStart >= 1000) {
        client._msgWindowStart = now;
        client._msgCount = 0;
        if (client._rateViolations > 0) client._rateViolations--;
    }
    if (++client._msgCount > MAX_MESSAGES_PER_SEC) {
        if (client._msgCount === MAX_MESSAGES_PER_SEC + 1 || client._msgCount > MAX_MESSAGES_PER_SEC * 3) {
            client._rateViolations++;
            if (client._rateViolations >= 5) {
                banIpTemporarily(client.networkHash, FLOOD_BAN_MS);
                client.close();
            }
        }
        return;
    }

    let msg;
    try {
        msg = JSON.parse(rawData);
    } catch (_) {
        client._rateViolations++;
        if (client._rateViolations >= 5) client.close();
        return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') return;
    client.lastSeen = now;

    if (LOBBY_RATE_LIMITED_TYPES.has(msg.type)) {
        if (now - client._lobbyWindowStart >= 5000) {
            client._lobbyWindowStart = now;
            client._lobbyCount = 0;
        }
        if (++client._lobbyCount > MAX_LOBBY_EVENTS_PER_5S) {
            client._rateViolations++;
            if (client._rateViolations >= 5) {
                banIpTemporarily(client.networkHash, FLOOD_BAN_MS);
                client.close();
            }
            return;
        }
    }

    switch (msg.type) {
        case 'presence_announce': {
            applyClientProfile(client, msg);
            broadcastOnlineRoster();
            break;
        }

        case 'leave_room':
        case 'room_leave': {
            removeClientFromRoom(client);
            break;
        }

        case 'presence_offline': {
            connectedClients.delete(client.id);
            removeFromMatchmakingQueue(client.id);
            cancelChallengesForClient(client.id, 'offline');
            removeClientFromRoom(client);
            broadcastOnlineRoster();
            break;
        }

        case 'duel_challenge': {
            if (now - client._challengeWindowStart >= 10000) {
                client._challengeWindowStart = now;
                client._challengeCount = 0;
            }
            if (++client._challengeCount > MAX_CHALLENGES_PER_10S) {
                return;
            }
            applyClientProfile(client, msg);
            const rawCode = String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
            const cleanCode = (rawCode.length >= 4 && !rooms.has(rawCode)) ? rawCode : generateRoomCode();
            const target = typeof msg.targetId === 'string' && msg.targetId
                ? (connectedClients.get(msg.targetId) || Array.from(connectedClients.values()).find(c => c.operatorId === msg.targetId))
                : null;
            // Block self-challenges and offline targets
            if (!target || target.id === client.id || target.readyState !== 1) {
                client.send({
                    type: 'duel_challenge_error',
                    message: 'Challenger is no longer online'
                });
                return;
            }
            // Block challenging a player already in a full duel/room
            const targetRoom = target.roomCode ? rooms.get(target.roomCode) : null;
            if (targetRoom && targetRoom.clients.length >= 2) {
                client.send({
                    type: 'duel_challenge_error',
                    message: `${target.name || 'Player'} is currently busy in a room or duel`
                });
                return;
            }

            // Replace any prior outgoing challenge from this sender cleanly
            for (const [cid, existing] of pendingChallenges.entries()) {
                if (existing.fromClientId === client.id) {
                    if (existing.timeout) clearTimeout(existing.timeout);
                    pendingChallenges.delete(cid);
                    const prevTarget = connectedClients.get(existing.targetClientId);
                    if (prevTarget && prevTarget.readyState === 1) {
                        prevTarget.send({
                            type: 'duel_challenge_cancelled',
                            challengeId: cid,
                            roomCode: existing.roomCode,
                            reason: 'replaced'
                        });
                    }
                }
            }

            const challengeId = `chg_${_challengeSeq++}_${crypto.randomBytes(3).toString('hex')}`;
            const timeout = setTimeout(() => {
                const entry = pendingChallenges.get(challengeId);
                if (!entry) return;
                pendingChallenges.delete(challengeId);
                const s = connectedClients.get(entry.fromClientId);
                const t = connectedClients.get(entry.targetClientId);
                if (s && s.readyState === 1) {
                    s.send({
                        type: 'duel_challenge_expired',
                        challengeId,
                        targetName: t ? (t.name || 'OPPONENT') : 'OPPONENT',
                        roomCode: entry.roomCode
                    });
                }
                if (t && t.readyState === 1) {
                    t.send({
                        type: 'duel_challenge_cancelled',
                        challengeId,
                        roomCode: entry.roomCode,
                        reason: 'expired'
                    });
                }
            }, CHALLENGE_EXPIRY_MS);
            if (typeof timeout.unref === 'function') timeout.unref();

            pendingChallenges.set(challengeId, {
                id: challengeId,
                fromClientId: client.id,
                targetClientId: target.id,
                roomCode: cleanCode,
                createdAt: now,
                timeout
            });

            // Sender stays in the menu — NEVER booted into arena until target accepts!
            client.send({
                type: 'duel_challenge_sent',
                challengeId,
                targetId: target.id,
                targetName: target.name || 'RONIN',
                targetTag: target.tag || '0001',
                targetTitle: target.title || 'ASHEN BLADE',
                targetAccent: target.accent || 'Crimson',
                targetAvatar: target.avatar || '',
                roomCode: cleanCode,
                expiresInMs: CHALLENGE_EXPIRY_MS
            });

            target.send({
                type: 'duel_challenge',
                challengeId,
                fromId: client.id,
                fromName: client.name || 'RONIN',
                fromTag: client.tag || '0001',
                fromTitle: client.title || 'ASHEN BLADE',
                fromAccent: client.accent || 'Crimson',
                fromAvatar: client.avatar || '',
                roomCode: cleanCode,
                expiresInMs: CHALLENGE_EXPIRY_MS
            });
            break;
        }

        case 'duel_challenge_cancel': {
            let matchedId = null;
            if (typeof msg.challengeId === 'string' && pendingChallenges.has(msg.challengeId)) {
                const ch = pendingChallenges.get(msg.challengeId);
                if (ch.fromClientId === client.id) matchedId = msg.challengeId;
            } else {
                for (const [cid, ch] of pendingChallenges.entries()) {
                    if (ch.fromClientId === client.id) {
                        matchedId = cid;
                        break;
                    }
                }
            }
            if (!matchedId) return;
            const ch = pendingChallenges.get(matchedId);
            if (ch.timeout) clearTimeout(ch.timeout);
            pendingChallenges.delete(matchedId);
            const target = connectedClients.get(ch.targetClientId);
            if (target && target.readyState === 1) {
                target.send({
                    type: 'duel_challenge_cancelled',
                    challengeId: matchedId,
                    fromName: client.name || 'CHALLENGER',
                    roomCode: ch.roomCode,
                    reason: 'cancelled'
                });
            }
            client.send({
                type: 'duel_challenge_cancelled',
                challengeId: matchedId,
                roomCode: ch.roomCode,
                reason: 'cancelled'
            });
            break;
        }

        case 'duel_challenge_decline': {
            let matchedId = null;
            if (typeof msg.challengeId === 'string' && pendingChallenges.has(msg.challengeId)) {
                const ch = pendingChallenges.get(msg.challengeId);
                if (ch.targetClientId === client.id) matchedId = msg.challengeId;
            } else {
                for (const [cid, ch] of pendingChallenges.entries()) {
                    if (ch.targetClientId === client.id) {
                        matchedId = cid;
                        break;
                    }
                }
            }
            if (!matchedId) return;
            const ch = pendingChallenges.get(matchedId);
            if (ch.timeout) clearTimeout(ch.timeout);
            pendingChallenges.delete(matchedId);
            const sender = connectedClients.get(ch.fromClientId);
            if (sender && sender.readyState === 1) {
                sender.send({
                    type: 'duel_challenge_declined',
                    challengeId: matchedId,
                    targetName: client.name || 'OPPONENT',
                    roomCode: ch.roomCode,
                    reason: 'declined'
                });
            }
            break;
        }

        case 'duel_challenge_accept': {
            applyClientProfile(client, msg);
            let matchedId = null;
            if (typeof msg.challengeId === 'string' && pendingChallenges.has(msg.challengeId)) {
                const ch = pendingChallenges.get(msg.challengeId);
                if (ch.targetClientId === client.id) matchedId = msg.challengeId;
            } else {
                for (const [cid, ch] of pendingChallenges.entries()) {
                    if (ch.targetClientId === client.id) {
                        matchedId = cid;
                        break;
                    }
                }
            }
            if (!matchedId) {
                client.send({
                    type: 'duel_challenge_error',
                    message: 'Challenge invite expired or was cancelled'
                });
                return;
            }
            const ch = pendingChallenges.get(matchedId);
            if (ch.timeout) clearTimeout(ch.timeout);
            pendingChallenges.delete(matchedId);

            const sender = connectedClients.get(ch.fromClientId);
            if (!sender || sender.readyState !== 1) {
                client.send({
                    type: 'duel_challenge_error',
                    message: 'Challenger is no longer online'
                });
                return;
            }

            // Clear any other pending invites for both players now that they are entering a Duel Room
            cancelChallengesForClient(sender.id, 'busy');
            cancelChallengesForClient(client.id, 'busy');

            const room = createRoom(ch.roomCode, { isPreMatchLobby: true });
            if (!room) {
                sender.send({ type: 'server_busy' });
                client.send({ type: 'server_busy' });
                return;
            }

            // Place BOTH sender (Slot 0) and accepter (Slot 1) simultaneously into Pre-Match Room Lobby
            removeFromMatchmakingQueue(sender.id);
            removeFromMatchmakingQueue(client.id);
            if (sender.roomCode) removeClientFromRoom(sender);
            if (client.roomCode) removeClientFromRoom(client);

            sender.slot = 0;
            sender.roomCode = room.code;
            client.slot = 1;
            client.roomCode = room.code;
            room.clients = [sender, client];
            room.readyMap.set(sender.id, false);
            room.readyMap.set(client.id, false);

            broadcastLobbyRoomState(room, { event: 'room_opened' });
            broadcastOnlineRoster();
            break;
        }

        case 'room_ready_toggle': {
            const room = client.roomCode ? rooms.get(client.roomCode) : null;
            if (!room || !room.isPreMatchLobby) return;
            if (!room.clients.some(c => c.id === client.id)) return;

            const currentReady = Boolean(room.readyMap.get(client.id));
            const nextReady = (typeof msg.ready === 'boolean') ? msg.ready : !currentReady;
            room.readyMap.set(client.id, nextReady);

            const bothReady = room.clients.length === 2 &&
                room.clients.every(c => c.readyState === 1 && Boolean(room.readyMap.get(c.id)));

            if (bothReady) {
                if (!room.countdownActive) {
                    startLobbyCountdown(room);
                } else {
                    broadcastLobbyRoomState(room, { event: 'ready_updated' });
                }
            } else {
                const wasActive = stopRoomCountdown(room, client.name || 'PLAYER');
                if (nextReady) {
                    room.countdownCancelledBy = null;
                }
                broadcastLobbyRoomState(room, {
                    event: wasActive ? 'countdown_cancelled' : 'ready_updated'
                });
            }
            break;
        }

        case 'matchmaking_queue': {
            applyClientProfile(client, msg);
            matchmakingQueue.delete(client.id);

            let opponentItem = null;
            for (const [otherId, item] of matchmakingQueue.entries()) {
                if (otherId !== client.id && item.client.readyState === 1) {
                    opponentItem = item;
                    matchmakingQueue.delete(otherId);
                    break;
                } else if (item.client.readyState !== 1) {
                    matchmakingQueue.delete(otherId);
                }
            }

            if (opponentItem) {
                const room = createRoom();
                if (!room) {
                    client.send({ type: 'server_busy' });
                    return;
                }
                const oppClient = opponentItem.client;
                // Reserve this Quick Match room exclusively for the two paired duelists during arena transition
                room.reservedFor = {
                    ids: new Set([client.id, oppClient.id]),
                    operators: new Set([client.operatorId, oppClient.operatorId].filter(Boolean)),
                    until: Date.now() + 25000
                };
                const sameNetwork = Boolean(
                    client.networkHash &&
                    oppClient.networkHash &&
                    client.networkHash === oppClient.networkHash
                );

                const c1Payload = {
                    type: 'matchmaking_matched',
                    roomCode: room.code,
                    yourSlot: 0,
                    opponentSlot: 1,
                    sameNetwork,
                    opponent: {
                        id: client.id,
                        name: client.name || 'RONIN',
                        tag: client.tag || '0001',
                        title: client.title || 'ASHEN BLADE',
                        accent: client.accent || 'Crimson',
                        avatar: client.avatar || ''
                    }
                };

                const c2Payload = {
                    type: 'matchmaking_matched',
                    roomCode: room.code,
                    yourSlot: 1,
                    opponentSlot: 0,
                    sameNetwork,
                    opponent: {
                        id: oppClient.id,
                        name: oppClient.name || 'RONIN',
                        tag: oppClient.tag || '0001',
                        title: oppClient.title || 'ASHEN BLADE',
                        accent: oppClient.accent || 'Crimson',
                        avatar: oppClient.avatar || ''
                    }
                };

                oppClient.send(c1Payload);
                client.send(c2Payload);
                broadcastMatchmakingQueueStatus();
            } else {
                matchmakingQueue.set(client.id, {
                    client,
                    profile: {
                        name: client.name,
                        tag: client.tag,
                        title: client.title,
                        accent: client.accent,
                        avatar: client.avatar
                    },
                    queuedAt: Date.now()
                });

                client.send({
                    type: 'matchmaking_waiting',
                    queueCount: matchmakingQueue.size
                });
            }
            break;
        }

        case 'matchmaking_cancel': {
            removeFromMatchmakingQueue(client.id);
            client.send({ type: 'matchmaking_cancelled' });
            break;
        }

        case 'quick_match': {
            applyClientProfile(client, msg);
            let room = quickMatchWaitingRoom ? rooms.get(quickMatchWaitingRoom) : null;
            if (!room || room.clients.length >= 2) {
                room = createRoom();
                if (!room) {
                    client.send({ type: 'server_busy' });
                    return;
                }
                quickMatchWaitingRoom = room.code;
            } else {
                quickMatchWaitingRoom = null;
            }
            addClientToRoom(client, room);
            break;
        }

        case 'create_room': {
            applyClientProfile(client, msg);
            const code = String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
            const room = createRoom(code || null, { isPreMatchLobby: Boolean(msg.lobbyMode) });
            if (!room) {
                client.send({ type: 'server_busy' });
                return;
            }
            addClientToRoom(client, room);
            break;
        }

        case 'join_room': {
            applyClientProfile(client, msg);
            const code = String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
            const room = rooms.get(code);
            if (!room) {
                client.send({ type: 'room_not_found', roomCode: code });
                return;
            }
            // Enforce Quick Match / Pre-Match room reservation so third-party attackers cannot snipe a paired match
            if (room.reservedFor && Date.now() < room.reservedFor.until) {
                const isReserved = room.reservedFor.ids.has(client.id) ||
                    Boolean(client.operatorId && room.reservedFor.operators.has(client.operatorId));
                if (!isReserved) {
                    client.send({ type: 'room_full', roomCode: code });
                    return;
                }
            }
            const hasSameOperator = Boolean(
                !room.isPreMatchLobby &&
                client.operatorId &&
                room.clients.some(c => c.operatorId === client.operatorId && c.networkHash === client.networkHash)
            );
            if (room.clients.length >= 2 && !hasSameOperator) {
                client.send({ type: 'room_full', roomCode: code });
                return;
            }
            const prefSlot = (msg.slot === 0 || msg.slot === 1) ? msg.slot : null;
            addClientToRoom(client, room, prefSlot);
            break;
        }

        case 's': {
            const room = rooms.get(client.roomCode);
            if (!room || !Array.isArray(msg.d) || msg.d.length < 34) return;

            // Strict fixed-length numeric sanitization (blocks oversized array/string/NaN injection relays)
            const rawD = msg.d;
            for (let i = 0; i < COMPACT_STATE_LEN; i++) {
                const v = Number(rawD[i]);
                _cleanCompactScratch[i] = Number.isFinite(v) ? v : (i === 18 || i === 31 || i === 39 || i === 40 ? 1 : (i === 33 ? 100 : 0));
            }
            _cleanCompactScratch[0] = client.slot;

            // Zero-GC Compact 60Hz State Validation & Server-Authoritative Clamping
            const state = unpackCompactState(_cleanCompactScratch, _serverStateScratch);
            const validated = room.validator.updatePlayerState(client.id, state, Date.now());
            _cleanCompactScratch[1] = Math.round(validated.validPos.x * 1000) * 0.001;
            _cleanCompactScratch[2] = Math.round(validated.validPos.y * 1000) * 0.001;
            _cleanCompactScratch[3] = Math.round(validated.validPos.z * 1000) * 0.001;
            _cleanCompactScratch[19] = Math.round(validated.bladeBase.x * 1000) * 0.001;
            _cleanCompactScratch[20] = Math.round(validated.bladeBase.y * 1000) * 0.001;
            _cleanCompactScratch[21] = Math.round(validated.bladeBase.z * 1000) * 0.001;
            _cleanCompactScratch[22] = Math.round(validated.bladeTip.x * 1000) * 0.001;
            _cleanCompactScratch[23] = Math.round(validated.bladeTip.y * 1000) * 0.001;
            _cleanCompactScratch[24] = Math.round(validated.bladeTip.z * 1000) * 0.001;
            _cleanCompactScratch[33] = validated.hp;

            const relay = JSON.stringify({ type: 's', id: client.id, d: _cleanCompactScratch });
            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send(relay, true);
                }
            }
            break;
        }

        case 'state': {
            const room = rooms.get(client.roomCode);
            if (!room || !msg.state || typeof msg.state !== 'object' || Array.isArray(msg.state)) return;

            // Server-Authoritative Velocity & Blade Tether Clamping + Strict Field Whitelist Relay
            const validated = room.validator.updatePlayerState(client.id, msg.state, Date.now());
            const cleanState = sanitizeLegacyStateRelay(msg.state, validated, client.slot);

            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send({
                        type: 'state',
                        id: client.id,
                        state: cleanState
                    }, true);
                }
            }
            break;
        }

        case 'teleport': {
            const room = rooms.get(client.roomCode);
            if (!room || !msg.toPos) return;
            const res = room.validator.validateTeleport(client.id, msg.toPos, Date.now());
            if (!res.valid) return;
            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send({
                        type: 'authoritative_teleport',
                        id: client.id,
                        pos: res.validPos
                    });
                }
            }
            break;
        }

        case 'airborne_dash': {
            const room = rooms.get(client.roomCode);
            if (!room) return;
            const res = room.validator.validateAirborneDash(client.id, msg, Date.now());
            if (!res.valid) return;
            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send({
                        type: 'authoritative_airborne_dash',
                        id: client.id,
                        platePos: res.platePos,
                        dashDir: res.dashDir,
                        duration: res.duration,
                        scale: res.scale,
                        color: res.color,
                        chainCount: res.chainCount
                    });
                }
            }
            break;
        }

        case 'hit_claim': {
            const room = rooms.get(client.roomCode);
            if (!room) return;

            // Always resolve target authoritatively to the room opponent (never trust client-supplied targetId)
            const opponent = room.clients.find(c => c.id !== client.id);
            if (!opponent) return;
            const targetId = opponent.id;

            const result = room.validator.validateHit(client.id, targetId, msg, Date.now());
            if (!result.valid) return;

            if (result.outcome === 'clash') {
                const clashPayload = {
                    type: 'authoritative_clash',
                    clashPos: result.clashPos,
                    attackerId: result.attackerId,
                    attackerHp: result.attackerHp,
                    targetId: result.targetId,
                    targetHp: result.targetHp
                };
                for (const c of room.clients) c.send(clashPayload);
            } else if (result.outcome === 'hit') {
                const hitPayload = {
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
                for (const c of room.clients) c.send(hitPayload);
                if (result.isKO) {
                    scheduleServerRoundReset(room);
                }
            }
            break;
        }

        case 'clash_claim': {
            const room = rooms.get(client.roomCode);
            if (!room) return;
            const opponent = room.clients.find(c => c.id !== client.id);
            if (!opponent) return;
            const clashRes = room.validator.validateClash(client.id, opponent.id, Date.now());
            if (!clashRes.valid) return;
            const clashPayload = {
                type: 'authoritative_clash',
                clashPos: clashRes.clashPos,
                attackerId: clashRes.attackerId,
                attackerHp: clashRes.attackerHp,
                targetId: clashRes.targetId,
                targetHp: clashRes.targetHp
            };
            for (const c of room.clients) c.send(clashPayload);
            break;
        }

        case 'request_round_reset': {
            const room = rooms.get(client.roomCode);
            // Block premature reset exploits while a round is active or after match completion
            const s = (room && room.validator && room.validator.scores) || { 0: 0, 1: 0 };
            if (!room || room.validator.roundActive || Math.max(s[0] || 0, s[1] || 0) >= MATCH_TARGET_WINS) return;
            if (!room.resetTimer) {
                scheduleServerRoundReset(room);
            }
            break;
        }

        case 'match_rematch': {
            const room = rooms.get(client.roomCode);
            if (!room) return;
            // Block mid-match score-wipe griefing: rematch is only allowed once a match reaches MATCH_TARGET_WINS
            const s = room.validator.scores || { 0: 0, 1: 0 };
            if (Math.max(s[0] || 0, s[1] || 0) < MATCH_TARGET_WINS) return;
            room.validator.scores = { 0: 0, 1: 0 };
            room.validator.resetRound();
            if (room.resetTimer) {
                clearTimeout(room.resetTimer);
                room.resetTimer = null;
            }
            for (const c of room.clients) {
                c.send({ type: 'match_rematch' });
            }
            break;
        }

        case 'ping_req': {
            const safeT = Number(msg.t);
            client.send({ type: 'ping_res', t: Number.isFinite(safeT) ? safeT : 0 });
            break;
        }
    }
}

/* ================= HTTP + WEBSOCKET SERVER ================= */
const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    if (rawUrl.length > 512) {
        res.writeHead(414, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('414 URI Too Long');
        return;
    }

    const reqNetHash = hashNetworkIp(getClientIp(req));
    if (isIpBanned(reqNetHash) || !checkRateBucket(httpRateBuckets, reqNetHash, MAX_HTTP_REQ_PER_10S, 10000)) {
        res.writeHead(429, applySecurityHeaders({ 'Content-Type': 'text/plain', 'Retry-After': '10' }));
        res.end('429 Too Many Requests');
        return;
    }

    let urlPath = rawUrl.split('?')[0];

    // Lightweight health & Render pre-warm endpoint (CORS-enabled for static GitHub Pages frontend)
    if (urlPath === '/health' || urlPath === '/healthz') {
        const corsHeaders = applySecurityHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS'
        });
        if (method === 'OPTIONS') {
            res.writeHead(204, corsHeaders);
            res.end();
            return;
        }
        if (method !== 'GET' && method !== 'HEAD') {
            res.writeHead(405, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
            res.end('405 Method Not Allowed');
            return;
        }
        const payload = JSON.stringify({
            status: 'ok',
            service: 'projectagy-multiplayer',
            uptimeSec: Math.floor((Date.now() - SERVER_START_MS) / 1000),
            onlinePlayers: connectedClients.size,
            activeRooms: rooms.size
        });
        res.writeHead(200, corsHeaders);
        res.end(method === 'HEAD' ? undefined : payload);
        return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('405 Method Not Allowed');
        return;
    }

    if (urlPath === '/' || urlPath === '/index.html') {
        res.writeHead(302, applySecurityHeaders({ Location: '/Content/index.html' }));
        res.end();
        return;
    }

    let decodedPath;
    try {
        decodedPath = decodeURIComponent(urlPath);
    } catch (_) {
        res.writeHead(400, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('400 Bad Request');
        return;
    }

    // Block dotfiles / hidden segments everywhere
    if (/(^|[\\/])\./.test(decodedPath)) {
        res.writeHead(403, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('403 Forbidden');
        return;
    }

    // Route /Lab/... to Lab directory in dev only; otherwise /Content/... inside CONTENT_DIR jail
    let fullPath;
    const LAB_DIR = path.join(__dirname, 'Lab');
    if (!IS_PROD && fs.existsSync(LAB_DIR) && (decodedPath.startsWith('/Lab/') || decodedPath === '/Lab' || decodedPath.startsWith('/lab/'))) {
        const stripped = decodedPath.replace(/^\/+/, '').replace(/^lab[\/\\]/i, '');
        fullPath = path.resolve(LAB_DIR, stripped);
        if (!fullPath.startsWith(LAB_DIR + path.sep) && fullPath !== LAB_DIR) {
            res.writeHead(403, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
            res.end('403 Forbidden');
            return;
        }
    } else {
        const stripped = decodedPath.replace(/^\/+/, '').replace(/^Content[\/\\]/i, '');
        if (IS_PROD && (/^tests([\\/]|$)/i.test(stripped) || /\.md$/i.test(stripped))) {
            res.writeHead(404, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
            res.end('404 Not Found');
            return;
        }
        fullPath = path.resolve(CONTENT_DIR, stripped);
        if (!fullPath.startsWith(CONTENT_DIR + path.sep) && fullPath !== CONTENT_DIR) {
            res.writeHead(403, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
            res.end('403 Forbidden');
            return;
        }
    }

    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        const indexHtml = path.join(fullPath, 'index.html');
        if (fs.existsSync(indexHtml)) {
            fullPath = indexHtml;
        }
    }

    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('404 Not Found');
        return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, applySecurityHeaders({
        'Content-Type': mime,
        'Cache-Control': 'no-cache, no-store, must-revalidate'
    }));
    if (method === 'HEAD') {
        res.end();
        return;
    }
    const stream = fs.createReadStream(fullPath);
    stream.on('error', () => {
        try { res.destroy(); } catch (_) {}
    });
    res.on('error', () => {
        try { stream.destroy(); } catch (_) {}
    });
    stream.pipe(res);
});

// Slowloris & HTTP header flood protection
server.headersTimeout = 10000;
server.requestTimeout = 15000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 40;

server.on('upgrade', (req, socket) => {
    socket.on('error', () => {
        try { socket.destroy(); } catch (_) {}
    });

    if ((req.url || '').length > 512) {
        try { socket.end('HTTP/1.1 414 URI Too Long\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    if (!isOriginAllowed(req)) {
        try { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    const netHash = hashNetworkIp(getClientIp(req));
    if (isIpBanned(netHash) || !checkRateBucket(wsConnectBuckets, netHash, MAX_WS_CONNECTS_PER_10S, 10000)) {
        try { socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    if (connectedClients.size >= MAX_CLIENTS) {
        try { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    if (netHash && countClientsByNetworkHash(netHash) >= MAX_CLIENTS_PER_IP) {
        try { socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9+/=]{16,32}$/.test(key.trim())) {
        socket.destroy();
        return;
    }

    const acceptKey = crypto
        .createHash('sha1')
        .update(key.trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');

    socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );

    const client = new NativeWebSocketClient(socket);
    client.networkHash = netHash;
    client.lastSeen = Date.now();
    connectedClients.set(client.id, client);
    client.onmessage = (ev) => handleClientMessage(client, ev.data);
    client.onclose = () => {
        connectedClients.delete(client.id);
        removeFromMatchmakingQueue(client.id);
        cancelChallengesForClient(client.id, 'offline');
        removeClientFromRoom(client);
        broadcastOnlineRoster();
    };
    broadcastOnlineRoster();
});

server.on('error', (err) => {
    console.error('[Aethoria Multiplayer Server Error]', err);
});

process.on('uncaughtException', (err) => {
    console.error('[Aethoria Server UncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[Aethoria Server UnhandledRejection]', reason);
});

function gracefulShutdown(signal) {
    console.log(`[Aethoria Multiplayer Server] Received ${signal}, shutting down cleanly...`);
    for (const c of connectedClients.values()) {
        try { c.close(); } catch (_) {}
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(PORT, '0.0.0.0', () => {
    if (!IS_PROD) {
        console.log(`[Aethoria Multiplayer Server] PC URL:     http://localhost:${PORT}/Content/index.html`);
        const nets = os.networkInterfaces();
        for (const name of Object.keys(nets)) {
            for (const net of nets[name]) {
                if (net.family === 'IPv4' && !net.internal) {
                    console.log(`[Aethoria Multiplayer Server] Mobile URL: http://${net.address}:${PORT}/Content/index.html (${name})`);
                }
            }
        }
    }
    console.log(`[Aethoria Multiplayer Server] WebSocket Authority listening on 0.0.0.0:${PORT} (${IS_PROD ? 'PRODUCTION' : 'DEV'})`);
});

