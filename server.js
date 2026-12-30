import { securityPolicy, beginRoundFor, admitAction } from './security.mjs';
import { COMBAT_TITLES } from './Content/network/PlayerNames.js';
import { validArena, agreedArena, confirmArena } from './Content/network/Arenas.js';
import http from 'node:http';
import { isGameAsset } from './release-files.mjs';
import { clientPacketAllowed, arenaAction, acceptMotion } from './Content/network/PacketPolicy.js';
import { safePortrait, rosterPortrait } from './Content/ui/menu/Emblems.js';
import { createNameRegistry, nameOwner } from './name-registry.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { isIP } from 'node:net';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CombatValidator, COMBAT_CONSTANTS } from './Content/network/CombatValidator.js';
import { getStrike } from './Content/network/Strikes.js';
import { TP_MOVE_LIST, COMPACT_STATE_LEN, createReusableStateObject, unpackCompactState } from './Content/network/NetworkProtocol.js';

const WS_CLOSE_FRAME = Buffer.from([0x88, 0x00]);
const decodeText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const _serverStateScratch = createReusableStateObject();
const _cleanCompactScratch = new Array(COMPACT_STATE_LEN).fill(0);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONTENT_DIR = path.join(__dirname, 'Content');
const LOOPBACK = process.env.AGY_LOOPBACK === '1';
const PORT = LOOPBACK && process.env.PORT === '0' ? 0 : Number(process.env.PORT) || 8080;
const IS_PROD = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
const RENDER_GAME_ORIGIN = 'https://projectagy-server.onrender.com';
// Build policy verifies this inventory. Production never serves unreviewed files.
const reviewed = IS_PROD ? JSON.parse(fs.readFileSync(path.join(__dirname, '.security/public-files.json'), 'utf8')) : null;
const publicGamePaths = new Set(reviewed ? [...reviewed.source, ...Object.keys(reviewed.digests)]
    .filter(name => name.startsWith('Content/') && isGameAsset(name.slice(8))).map(name => '/' + name) : []);
const gameCsp = IS_PROD ? fs.readFileSync(path.join(CONTENT_DIR, 'index.html'), 'utf8')
    .match(/<meta http-equiv="Content-Security-Policy" content="([^"\r\n]+)">/i)?.[1] : '';
if (IS_PROD && !gameCsp) throw Error('Missing reviewed game content policy');
const MAX_CLIENTS = Number(process.env.MAX_CLIENTS) || 200;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 100;
const MAX_CLIENTS_PER_IP = Number(process.env.MAX_CLIENTS_PER_IP) || 8;
const MAX_MESSAGES_PER_SEC = Number(process.env.MAX_MESSAGES_PER_SEC) || 140;
const MAX_LOBBY_EVENTS_PER_5S = Number(process.env.MAX_LOBBY_EVENTS_PER_5S) || 20;
const MAX_CHALLENGES_PER_10S = Number(process.env.MAX_CHALLENGES_PER_10S) || 3;
const MAX_HTTP_REQ_PER_10S = Number(process.env.MAX_HTTP_REQ_PER_10S) || 400;
const MAX_STATIC_REQ_PER_10S = Math.min(1200, Math.max(1, Number(process.env.MAX_STATIC_REQ_PER_10S) || 600));
// A cold duel loads over 180 ES modules per browser. Give those small,
// cacheable source files a separate bounded budget for two players on
// one network. Production only counts reviewed game asset requests separately.
const MODULE_PATH = /^\/Content\/(?:engine|gameplay|network|ui)\/[a-z0-9_/-]+\.js$/i;
const MAX_WS_CONNECTS_PER_10S = Number(process.env.MAX_WS_CONNECTS_PER_10S) || 16;
const MAX_WIRE_BYTES_PER_SEC = 256 * 1024;
const MAX_CONTROL_FRAMES_PER_SEC = 16;
const MAX_SOCKET_BACKPRESSURE_DROP = 262144; // Non-critical roster updates
const MAX_QUEUED_MOTION_BYTES = 2048; // A few compact poses at most
const MAX_SOCKET_BACKPRESSURE_KILL = 524288; // 512 KB: disconnect stalled consumer (OOM guard)
const MATCH_TARGET_WINS = 2; // Best of 3 (matches NetworkManager.js)
const policy = securityPolicy();
setInterval(() => policy.report(), 60000).unref();
const NETWORK_HASH_SALT = crypto.randomBytes(16).toString('hex');
const ALLOWED_ORIGINS = new Set(
    (process.env.ALLOWED_ORIGINS || (IS_PROD ? 'https://ag-thecoderr.github.io' : ''))
        .split(',')
        .map(s => s.trim().toLowerCase().replace(/\/+$/, ''))
        .filter(Boolean)
);
// The canonical game origin is fixed, never inferred from request headers.
if (IS_PROD) ALLOWED_ORIGINS.add(RENDER_GAME_ORIGIN);

// Bounded per-IP abuse tracking maps (swept every 5s)
const httpRateBuckets = new Map();  // ipHash -> { start, count }
const wsConnectBuckets = new Map(); // ipHash -> { start, count }
const upgradeAttempts = new Map();

// Only enable behind an ingress that sets or appends the last X-Forwarded-For
// hop and prevents direct connections to this process.
const TRUST_PROXY = (process.env.TRUST_PROXY ?? (process.env.RENDER === 'true' ? '1' : '0')) === '1';
function getClientIp(req) {
    let ip = req.socket?.remoteAddress || 'unknown';
    const header = req.headers['x-forwarded-for'];
    if (TRUST_PROXY && typeof header === 'string') {
        const lastHop = header.slice(header.lastIndexOf(',') + 1).trim();
        if (isIP(lastHop)) ip = lastHop;
    }
    return ip.replace(/^::ffff:(?=\d+\.)/i, '');
}

function hashNetworkIp(ip) {
    if (!ip || ip === 'unknown') return '';
    return crypto.createHmac('sha256', NETWORK_HASH_SALT).update(ip).digest('hex').slice(0, 16);
}

function checkRateBucket(map, key, limit, windowMs, now = Date.now()) {
    if (!key) return true;
    let entry = map.get(key);
    if (!entry && map.size >= 4000) return false;
    if (!entry || now - entry.start >= windowMs) {
        entry = { start: now, count: 1 };
        map.set(key, entry);
        return true;
    }
    entry.count++;
    return entry.count <= limit;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

function isOriginAllowed(req) {
    const origin = req.headers.origin;
    if (origin === undefined) return !IS_PROD; // Local native clients and test harnesses.
    if (req.headersDistinct.origin.length !== 1) return false;
    try {
        const parsed = new URL(origin);
        if (parsed.protocol !== 'https:' && (IS_PROD || parsed.protocol !== 'http:')) return false;
        // Browsers send a serialized origin, without paths, credentials or fragments.
        if (parsed.origin !== origin.toLowerCase()) return false;
        if (IS_PROD) return ALLOWED_ORIGINS.has(parsed.origin);
        const host = req.headers.host.toLowerCase();
        if (ALLOWED_ORIGINS.has(parsed.origin) || parsed.host === host) return true;
        return !IS_PROD && !ALLOWED_ORIGINS.size && LOCAL_HOSTS.has(parsed.hostname) &&
            LOCAL_HOSTS.has(new URL('http://' + host).hostname);
    } catch { return false; }
}

function applySecurityHeaders(headers = {}) {
    const base = {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "base-uri 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'none'",
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
        'Cross-Origin-Resource-Policy': 'same-origin'
    };
    if (IS_PROD) {
        base['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
        base['X-Frame-Options'] = 'DENY';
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
    '.webp': 'image/webp',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.glsl': 'text/plain; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.cube': 'text/plain; charset=utf-8',
    '.woff2': 'font/woff2',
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
        this.nameOwner = '';
        this.name = guestName(this, this.id.slice(2));
        this.profileQueue = null;
        this.roomCode = null;
        this.slot = 0;
        this.networkHash = '';
        this.motionSeq = 0;
        this.motionTime = -1;
        this.connectedAt = Date.now();
        this.hasReceivedMessage = false;
        this._buffer = Buffer.alloc(0);
        this._wireWindowStart = this.connectedAt;
        this._wireBytes = 0;
        this._controlFrames = 0;
        this._msgWindowStart = this.connectedAt;
        this._msgCount = 0;
        this._lobbyWindowStart = Date.now();
        this._lobbyCount = 0;
        this._challengeWindowStart = Date.now();
        this._challengeCount = 0;
        this.sessionOwner = '';
        this._actionStart = this.connectedAt;
        this._actions = 0;

        this.onmessage = null;
        this.onclose = null;

        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._handleClose());
        socket.on('end', () => this._handleClose());
        socket.on('error', () => this._handleClose());
    }

    send(data, dropAfter = Infinity) {
        if (this.readyState !== 1) return;
        const queuedBytes = this.socket.writableLength || 0;
        if (queuedBytes > MAX_SOCKET_BACKPRESSURE_KILL) {
            // Stalled consumer OOM protection
            this.close();
            return;
        }
        if (queuedBytes > dropAfter) {
            return;
        }
        const str = typeof data === 'string' ? data : JSON.stringify(data);
        // One allocation and one UTF-8 encoding per outbound frame.
        const len = Buffer.byteLength(str);
        const offset = len < 126 ? 2 : len < 65536 ? 4 : 10;
        const frame = Buffer.allocUnsafe(offset + len);
        frame[0] = 0x81;
        frame[1] = offset === 2 ? len : offset === 4 ? 126 : 127;
        if (offset === 4) frame.writeUInt16BE(len, 2);
        if (offset === 10) frame.writeBigUInt64BE(BigInt(len), 2);
        if (frame.write(str, offset, len, 'utf8') !== len) return this.close();
        try {
            this.socket.write(frame);
        } catch (_) {
            this._handleClose();
        }
    }

    _onData(chunk) {
        if (this.readyState !== 1) return;
        const now = Date.now();
        if (now - this._wireWindowStart >= 1000) {
            this._wireWindowStart = now;
            this._wireBytes = this._controlFrames = 0;
        }
        // Count bytes before assembly, decoding or parsing, including control frames.
        this._wireBytes += chunk.length;
        if (this._wireBytes > MAX_WIRE_BYTES_PER_SEC) return policy.violation(this, 'wire_limit', 5);
        const MAX_WS_FRAME_BYTES = 16384;
        if (this._buffer.length + chunk.length > MAX_WS_FRAME_BYTES * 2) {
            this.close();
            return;
        }
        this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;

        while (this.readyState === 1 && this._buffer.length >= 2) {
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

            // Clients must mask all frames. Control frames cannot be extended.
            if (!isMasked || opcode === 0x08 || (opcode >= 0x08 && payloadLen > 125)) {
                this.close();
                return;
            }

            if (payloadLen === 126) {
                if (this._buffer.length < 4) return;
                payloadLen = this._buffer.readUInt16BE(2);
                offset = 4;
                if (payloadLen < 126) return this.close();
            } else if (payloadLen === 127) {
                // Minimum legal 64-bit encoded length already exceeds our limit.
                return this.close();
            }
            if (payloadLen > MAX_WS_FRAME_BYTES) return this.close();

            const start = offset + 4;
            const end = start + payloadLen;
            if (this._buffer.length < end) return;
            if (opcode >= 0x08 && (++this._controlFrames > MAX_CONTROL_FRAMES_PER_SEC ||
                this.socket.writableLength > MAX_SOCKET_BACKPRESSURE_KILL)) return this.close();
            // This socket exclusively owns its receive buffer. Unmask only the
            // current payload and leave any following/partial frames intact.
            const payload = this._buffer.subarray(start, end);
            for (let i = 0; i < payloadLen; i++) payload[i] ^= this._buffer[offset + (i & 3)];
            this._buffer = this._buffer.subarray(end);

            if (opcode === 0x01 && this.onmessage) {
                let data;
                try { data = decodeText.decode(payload); }
                catch { return this.close(); }
                this.onmessage({ data });
            } else if (opcode === 0x09) {
                // RFC 6455 Ping -> Pong echoing exact payload (up to 125 bytes)
                try {
                    const pongPayload = payload;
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
            this.socket.setTimeout(2000, () => this.socket.destroy());
            this.socket.end(WS_CLOSE_FRAME, () => this.socket.destroy());
        } catch { this.socket.destroy(); }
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
const names = createNameRegistry();
const nameWrites = new Map();
const nameChecks = new Map();
const profileJobs = new Map();
const connectedClients = new Map(); // client.id -> client
const matchmakingQueue = new Map(); // clientId -> { client, profile, queuedAt }
const pendingChallenges = new Map(); // challengeId -> { id, fromClientId, targetClientId, roomCode, createdAt, timeout }
const CHALLENGE_EXPIRY_MS = 30000;
const LOBBY_COUNTDOWN_SECONDS = 5;
// Leave time for shader compilation on the slower device during arena handoff.
const ARENA_HANDOFF_MS = 75000;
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
        const isReservedTransition = hasPendingTickets(room, now);
        if (room.clients.length === 0 && !isReservedTransition && room.createdAt && (now - room.createdAt > 45000)) {
            clearRoomTimers(room);
            rooms.delete(code);
        }
    }
    for (const [k, v] of httpRateBuckets.entries()) {
        if (now - v.start > 15000) httpRateBuckets.delete(k);
    }
    for (const [key, bucket] of nameChecks) {
        if (now - bucket.start > 60000) nameChecks.delete(key);
    }
    for (const [key, bucket] of nameWrites) {
        if (now - bucket.start > 60000) nameWrites.delete(key);
    }
    for (const [k, v] of wsConnectBuckets.entries()) {
        if (now - v.start > 15000) wsConnectBuckets.delete(k);
    }
    for (const [key, item] of upgradeAttempts) {
        if (now - item.start > 15000) upgradeAttempts.delete(key);
    }
    policy.sweep(now);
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

function sameProfile(a, b) {
    return Boolean(a.nameOwner && a.nameOwner === b.nameOwner);
}

function guestName(client, seed) {
    let name = 'GUEST-' + seed.slice(0, 6).toUpperCase();
    const used = new Set();
    for (const peer of connectedClients.values()) {
        if (client === peer) continue;
        if (sameProfile(client, peer)) return peer.name;
        used.add(peer.name);
    }
    while (used.has(name)) name = 'GUEST-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    return name;
}

async function updateName(client, msg, owner, requestId) {
    if (client.readyState !== 1) return;
    const reply = (status, name) => client.send({ type: 'profile_result', requestId, status, name });
    try {
        if (msg.type === 'profile_open') {
            client.nameOwner = owner;
            client.name = guestName(client, client.id.slice(2));
            const registered = await names.lookup(owner);
            if (registered) client.name = registered;
            client.profileReady = true;
            reply(registered ? 'named' : 'guest', client.name);
            broadcastOnlineRoster();
            return;
        }
        const save = msg.type === 'profile_claim';
        if (save) {
            for (const peer of connectedClients.values()) {
                if (sameProfile(client, peer) && (peer.roomCode || peer.inGame || matchmakingQueue.has(peer.id))) {
                    return reply('busy');
                }
            }
            if (!checkRateBucket(nameWrites, client.networkHash, 12, 60000)) return reply('slow');
        }
        const result = await names.request(owner, msg.name, save);
        if (result.status === 'claimed') {
            for (const peer of connectedClients.values()) {
                if (!sameProfile(client, peer)) continue;
                peer.name = result.name;
                if (peer !== client) peer.send({ type: 'profile_result', status: 'named', name: result.name });
            }
            broadcastOnlineRoster();
        }
        reply(result.status, result.name);
    } catch {
        // A storage outage cannot grant or overwrite a name.
        reply('offline', client.name);
    }
}

// Keep an arena join behind its identity lookup. Normal gameplay messages
// never create promises, and a slow storage provider cannot grow this queue.
function startProfileJob(client, msg, first) {
    const requestId = Number.isSafeInteger(msg.requestId) ? msg.requestId : 0;
    const owner = msg.type === 'profile_open' ? first && (client.sessionOwner || nameOwner(msg.secret)) : client.nameOwner;
    if (!owner || (msg.type !== 'profile_open' && !client.profileReady)) {
        client.send({ type: 'profile_result', status: 'offline', requestId, name: client.name });
        return;
    }
    // Availability is advisory and must never delay an invitation or ready check.
    if (msg.type === 'profile_check') {
        if (client.pendingChecks >= 2 || !checkRateBucket(nameChecks, client.networkHash, 90, 60000)) {
            client.send({ type: 'profile_result', status: 'slow', requestId });
            return;
        }
        client.pendingChecks = (client.pendingChecks || 0) + 1;
        updateName(client, msg, owner, requestId).finally(() => client.pendingChecks--);
        return;
    }
    const queue = client.profileQueue = [];
    const previous = profileJobs.get(owner) || Promise.resolve();
    const job = previous.then(() => updateName(client, msg, owner, requestId)).finally(() => {
        if (profileJobs.get(owner) === job) profileJobs.delete(owner);
        client.profileQueue = null;
        for (const packet of queue) {
            if (client.readyState !== 1) break;
            dispatchClientMessage(client, packet, false, Date.now());
        }
    });
    profileJobs.set(owner, job);
}

function applyClientProfile(client, msg = {}) {
    if (!client.operatorId && (msg.operatorId || msg.id)) {
        client.operatorId = sanitizeText(msg.operatorId || msg.id, 32, client.id);
    }
    // Only the name registry can change the display name, including on arena joins.
    if (typeof msg.tag === 'string' && /^[0-9]{4}$/.test(msg.tag)) client.tag = msg.tag;
    if (COMBAT_TITLES.includes(msg.title)) client.title = msg.title;
    if (msg.accent) client.accent = sanitizeText(String(msg.accent), 16, '');
    if (msg.avatar !== undefined) {
        const cleanAv = safePortrait(msg.avatar);
        if (cleanAv) client.avatar = cleanAv;
    }
}

let _rosterBroadcastTimer = null;

function _flushOnlineRoster() {
    _rosterBroadcastTimer = null;
    const active = [];
    const byOwner = new Map();
    const inArena = new Set();
    for (const c of connectedClients.values()) {
        if (c.nameOwner && c.readyState === 1 && (c.roomCode || !byOwner.has(c.nameOwner))) {
            byOwner.set(c.nameOwner, c);
        }
        if (!c.sessionOwner && c.operatorId && c.roomCode && !rooms.get(c.roomCode)?.isPreMatchLobby) {
            inArena.add(c.networkHash + '/' + c.operatorId);
        }
    }
    for (const c of connectedClients.values()) {
        if (c.readyState !== 1) continue;
        const room = c.roomCode ? rooms.get(c.roomCode) : null;
        if (c.nameOwner && byOwner.get(c.nameOwner) !== c) continue;
        // An arena client and its menu socket represent the same duelist.
        if (!c.sessionOwner && !room && c.operatorId && inArena.has(c.networkHash + '/' + c.operatorId)) continue;
        // A private invitation code belongs only to the participants.
        const status = !room ? (c.inGame ? 'IN DUEL' : 'IN LOBBY') : room.isPreMatchLobby ? 'IN ROOM' : 'IN DUEL';
        const entry = {
            id: c.id,
            name: c.name || 'RONIN',
            tag: c.tag || '0001',
            title: c.title || 'ASHEN BLADE',
            accent: c.accent || 'Crimson',
            avatar: rosterPortrait(c.avatar) || '',
            status
        };
        const publicEntry = JSON.stringify(entry);
        entry.isSelf = true;
        active.push({ client: c, publicEntry, ownEntry: JSON.stringify(entry) });
    }
    // Keep profile identifiers server-side. Clients only need a self marker.
    const players = new Array(active.length);
    for (const recipient of connectedClients.values()) {
        if (recipient.readyState !== 1 || (recipient.nameOwner &&
            byOwner.get(recipient.nameOwner)?.roomCode && !recipient.roomCode)) continue;
        for (let i = 0; i < active.length; i++) {
            const { client, publicEntry, ownEntry } = active[i];
            const own = client === recipient || sameProfile(client, recipient);
            players[i] = own ? ownEntry : publicEntry;
        }
        recipient.send('{"type":"online_roster","players":[' + players.join(',') + ']}', MAX_SOCKET_BACKPRESSURE_DROP);
    }
}

function broadcastOnlineRoster() {
    // Batch changes and avoid recursively rebuilding the roster when a
    // stalled recipient disconnects during a write.
    if (!_rosterBroadcastTimer) {
        _rosterBroadcastTimer = setTimeout(_flushOnlineRoster, connectedClients.size > 20 ? 150 : 25);
    }
}

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    do {
        code = '';
        for (let i = 0; i < 4; i++) {
            code += chars.charAt(crypto.randomInt(chars.length));
        }
    } while (rooms.has(code));
    return code;
}

// A cancel can precede the server acknowledgement. Scope it to that
// sender's request ID. A stale accept/decline can never select a new invite.
function findInvitation(client, msg, role) {
    if (typeof msg.challengeId === 'string') {
        const invite = pendingChallenges.get(msg.challengeId);
        return invite?.[role] === client.id ? msg.challengeId : null;
    }
    if (role === 'fromClientId' && typeof msg.requestId === 'string') {
        for (const [id, invite] of pendingChallenges) {
            if (invite.fromClientId === client.id && invite.requestId === msg.requestId) return id;
        }
    }
    return null;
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
        arenaVotes: new Map(),
        arenaId: null,
        rematchVotes: new Set(),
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
    const players = sorted.map(c => ({
        id: c.id,
        slot: c.slot ?? 0,
        name: c.name || 'RONIN',
        tag: c.tag || '0001',
        title: c.title || 'ASHEN BLADE',
        accent: c.accent || 'Crimson',
        avatar: c.avatar || '',
        arenaId: room.arenaVotes.get(c.id) ?? null,
        ready: Boolean(room.readyMap && room.readyMap.get(c.id)),
        isYou: c.id === recipient.id
    }));
    return {
        type: 'lobby_room_state',
        roomCode: room.code,
        yourId: recipient.id,
        yourSlot: recipient.slot ?? 0,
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

// Transfer each lobby slot to its own arena socket. Only the intended player
// receives the one-use ticket, never the roster or the other participant.
function reserveArena(room, owners) {
    const tickets = [crypto.randomBytes(24).toString('hex'), crypto.randomBytes(24).toString('hex')];
    room.reservedFor = { tickets, owners, until: Date.now() + ARENA_HANDOFF_MS };
    return tickets;
}

function hasPendingTickets(room, now) {
    const reservation = room.reservedFor;
    return Boolean(reservation && now < reservation.until && reservation.tickets.some(Boolean));
}

function readyArena(room) {
    if (room.clients.length !== 2 || !room.clients.every(c => c.readyState === 1 && room.readyMap.get(c.id))) return null;
    return agreedArena(room.arenaVotes.get(room.clients[0].id), room.arenaVotes.get(room.clients[1].id));
}

function launchLobbyRoomToArena(room) {
    if (!room || !rooms.has(room.code) || room.clients.length < 2) return;
    stopRoomCountdown(room, null);
    const sorted = room.clients.slice().sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
    const c0 = sorted[0];
    const c1 = sorted[1];
    if (!c0 || !c1 || c0.readyState !== 1 || c1.readyState !== 1) return;

    room.arenaId = readyArena(room);
    if (!room.arenaId) return;
    room.arenaVotes.clear();

    // Transition room from pre-match lobby into reserved 1v1 arena handoff
    room.isPreMatchLobby = false;
    room.readyMap.clear();
    const tickets = reserveArena(room, [c0.sessionOwner, c1.sessionOwner]);
    c0.roomCode = null;
    c1.roomCode = null;
    room.clients = [];
    room.validator = new CombatValidator();

    if (room.orphanTimer) clearTimeout(room.orphanTimer);
    room.orphanTimer = setTimeout(() => {
        room.orphanTimer = null;
        if (rooms.get(room.code) !== room || room.clients.length === 2) return;
        // A partially joined room never turns into a public room on expiry.
        for (const waiting of room.clients) {
            waiting.roomCode = null;
            waiting.send({ type: 'room_not_found', roomCode: room.code });
        }
        clearRoomTimers(room);
        rooms.delete(room.code);
        broadcastOnlineRoster();
    }, ARENA_HANDOFF_MS);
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
        transport: 'ws',
        arenaId: room.arenaId,
        roomCode: room.code,
        yourSlot: 0,
        ticket: tickets[0],
        opponentSlot: 1,
        opponent: makeOpponentProfile(c1)
    });
    c1.send({
        type: 'room_launch_match',
        transport: 'ws',
        arenaId: room.arenaId,
        roomCode: room.code,
        yourSlot: 1,
        ticket: tickets[1],
        opponentSlot: 0,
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
        if (!readyArena(room)) {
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
            c.send({ type: 'round_reset', round: beginRoundFor(c) });
        }
    }, 3000);
}

function addClientToRoom(client, room, preferredSlot = null) {

    if (room.clients.some(c => c.id === client.id)) {
        if (room.isPreMatchLobby) broadcastLobbyRoomState(room);
        return;
    }

    if ((room.reservedFor && preferredSlot !== 0 && preferredSlot !== 1) ||
        room.clients.length >= 2 || room.clients.some(c => sameProfile(c, client))) {
        client.send({ type: 'room_full', roomCode: room.code });
        return;
    }
    removeFromMatchmakingQueue(client.id);
    if (room.orphanTimer && room.clients.length === 1) {
        clearTimeout(room.orphanTimer);
        room.orphanTimer = null;
    }
    if (client.roomCode && client.roomCode !== room.code) removeClientFromRoom(client);
    const usedSlots = new Set(room.clients.map(c => c.slot));
    let slot;
    if ((preferredSlot === 0 || preferredSlot === 1) && !usedSlots.has(preferredSlot)) {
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

    // Notify joining client
    client.send({
        type: 'room_joined', round: beginRoundFor(client),
        roomCode: room.code,
        yourId: client.id,
        slot,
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
    room.rematchVotes.clear();
    room.readyMap.delete(client.id);
    room.arenaVotes.delete(client.id);
    room.clients = room.clients.filter(c => c.id !== client.id);
    room.validator.removePlayer(client.id);

    if (quickMatchWaitingRoom === room.code) {
        quickMatchWaitingRoom = null;
    }

    if (room.clients.length === 0) {
        const isReservedTransition = hasPendingTickets(room, Date.now());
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

function isBoundedState(value, depth = 0) {
    if (depth > 3) return false;
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 10000;
    if (typeof value === 'string') return value.length <= 40;
    if (!value || typeof value !== 'object') return true;
    return Object.values(value).every(child => isBoundedState(child, depth + 1));
}

function relayContact(room, result) {
    if (!result) return;
    for (const client of room.clients) client.send(result);
    if (result.isKO) scheduleServerRoundReset(room);
}

function advanceCombat(room, player) {
    relayContact(room, room.validator.arrows.advance(player));
    relayContact(room, room.validator.strikes.advance(player));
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
        pressure: validated.pressure,
        isGuarding: validated.isGuarding || validated.cover,
        scythe: validated.scythe,
        unarmed: validated.unarmed,
        hasBow: validated.hasBow,
        bowHeld: validated.drawStart != null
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
            actionIntensity: Number.isFinite(Number(l.actionIntensity)) ? Number(l.actionIntensity) : 1,
            actionPitch: Number.isFinite(l.actionPitch) ? Math.max(-1, Math.min(1, l.actionPitch)) : 0,
            actionLateral: Number.isFinite(l.actionLateral) ? Math.max(-1, Math.min(1, l.actionLateral)) : 0
        };
    }
    return out;
}

const LOBBY_RATE_LIMITED_TYPES = new Set([
    'profile_open', 'profile_claim', 'profile_check',
    'presence_announce', 'room_ready_toggle', 'leave_room', 'room_leave',
    'duel_challenge_cancel', 'duel_challenge_accept', 'duel_challenge_decline',
    'matchmaking_cancel', 'match_rematch', 'request_round_reset',
    'duel_challenge',
    'matchmaking_queue',
    'quick_match',
    'create_room',
    'join_room'
]);

function handleClientMessage(client, rawData) {
    const now = Date.now();
    if (client.profileQueue && rawData.length > 16384) return client.close();
    const first = !client.hasReceivedMessage;
    client.hasReceivedMessage = true;
    if (now - client._msgWindowStart >= 1000) {
        client._msgWindowStart = now;
        client._msgCount = 0;
    }
    if (++client._msgCount > MAX_MESSAGES_PER_SEC) {
        if (client._msgCount === MAX_MESSAGES_PER_SEC + 1 || client._msgCount > MAX_MESSAGES_PER_SEC * 3) {
            policy.violation(client, 'message_limit');
        }
        return;
    }

    let msg;
    try {
        msg = JSON.parse(rawData);
    } catch (_) {
        policy.violation(client, 'invalid_json');
        return;
    }
    // Motion can start before profile lookup or admission finishes. Discard
    // stale snapshots after rate accounting without queuing them or penalizing sign-in.
    if ((msg?.type === 's' || msg?.type === 'state') && (!client.roomCode || client.profileQueue)) return;
    if (!clientPacketAllowed(msg) || (client.sessionOwner && msg.type === 'profile_open')) {
        policy.violation(client, 'invalid_packet');
        return;
    }
    client.lastSeen = now;

    if (arenaAction(msg.type)) {
        const arena = rooms.get(client.roomCode);
        if (!arena || arena.isPreMatchLobby || !arena.clients.includes(client)) return;
        if (client.sessionOwner) {
            // Recheck against the currently joined round. An action must
            // never wait behind a profile write and run in a later room.
            if (client.profileQueue) return;
            if (msg.type !== 's') {
                if (now - client._actionStart >= 1000) {
                    client._actionStart = now;
                    client._actions = 0;
                }
                if (++client._actions > 28) {
                    if (client._actions === 29) policy.violation(client, 'action_limit');
                    return;
                }
            }
            const error = admitAction(client, arena, msg, now);
            if (error) {
                if (error === 'replay' || error === 'invalid_frame') policy.violation(client, error);
                else policy.count(error);
                return;
            }
        }
    }

    if (LOBBY_RATE_LIMITED_TYPES.has(msg.type)) {
        if (now - client._lobbyWindowStart >= 5000) {
            client._lobbyWindowStart = now;
            client._lobbyCount = 0;
        }
        if (++client._lobbyCount > MAX_LOBBY_EVENTS_PER_5S) {
            policy.violation(client, 'lobby_limit');
            return;
        }
    }

    dispatchClientMessage(client, msg, first, now);
}

function dispatchClientMessage(client, msg, first, now) {
    if (client.profileQueue && msg.type !== 'ping_req') {
        if (client.profileQueue.length >= 12) return client.close();
        client.profileQueue.push(msg);
        return;
    }
    // The public menu always goes through a consent lobby. A room code
    // alone must never start an arena or replace an active opponent.
    if (client.sessionOwner && (msg.type === 'quick_match' ||
        (msg.type === 'create_room' && msg.lobbyMode !== true) ||
        (msg.type === 'join_room' && msg.lobbyMode !== true && !msg.ticket))) {
        policy.count('missing_lobby');
        client.send({ type: 'room_not_found' });
        return;
    }
    switch (msg.type) {
        case 'profile_open':
        case 'profile_claim':
        case 'profile_check':
            startProfileJob(client, msg, first);
            break;

        case 'presence_announce': {
            client.inGame = msg.status === 'IN DUEL';
            applyClientProfile(client, msg);
            broadcastOnlineRoster();
            break;
        }

        case 'leave_room':
        case 'room_leave': {
            if (!msg.roomCode || msg.roomCode === client.roomCode) removeClientFromRoom(client);
            break;
        }

        case 'presence_offline': {
            // Account for the socket until disconnect. Use one cleanup path
            // for rooms, invitations and per-network connection counts.
            client.close();
            break;
        }

        case 'duel_challenge': {
            const requestId = typeof msg.requestId === 'string' ? msg.requestId.slice(0, 64) : undefined;
            if (now - client._challengeWindowStart >= 10000) {
                client._challengeWindowStart = now;
                client._challengeCount = 0;
            }
            if (++client._challengeCount > MAX_CHALLENGES_PER_10S) {
                client.send({ type: 'duel_challenge_error', requestId, message: 'Wait a moment before inviting again' });
                return;
            }
            applyClientProfile(client, msg);
            const rawCode = String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
            const cleanCode = (rawCode.length >= 4 && !rooms.has(rawCode)) ? rawCode : generateRoomCode();
            const target = typeof msg.targetId === 'string' && msg.targetId
                ? connectedClients.get(msg.targetId)
                : null;
            // Block self-challenges and offline targets
            if (!target || target.id === client.id || sameProfile(client, target) || target.readyState !== 1) {
                client.send({
                    type: 'duel_challenge_error', requestId,
                    message: 'Challenger is no longer online'
                });
                return;
            }
            // Block challenging a player already in a full duel/room
            const targetRoom = target.roomCode ? rooms.get(target.roomCode) : null;
            if (target.inGame || targetRoom || client.roomCode) {
                client.send({
                    type: 'duel_challenge_error', requestId,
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
                id: challengeId, requestId,
                fromClientId: client.id,
                targetClientId: target.id,
                roomCode: cleanCode,
                createdAt: now,
                timeout
            });

            // Sender stays in the menu — NEVER booted into arena until target accepts!
            client.send({
                type: 'duel_challenge_sent', requestId,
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
            const matchedId = findInvitation(client, msg, 'fromClientId');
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
            const matchedId = findInvitation(client, msg, 'targetClientId');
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
            const matchedId = findInvitation(client, msg, 'targetClientId');
            if (!matchedId) {
                client.send({
                    type: 'duel_challenge_error', challengeId: msg.challengeId,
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
                    type: 'duel_challenge_error', challengeId: msg.challengeId,
                    message: 'Challenger is no longer online'
                });
                return;
            }

            // Do not pull a player out of a different room on a late accept.
            if (client.roomCode || sender.roomCode || client.inGame || sender.inGame) {
                client.send({ type: 'duel_challenge_error', challengeId: matchedId, message: 'Player already in a room' });
                sender.send({ type: 'duel_challenge_declined', challengeId: matchedId, reason: 'busy' });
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

            broadcastLobbyRoomState(room, { event: 'room_opened', challengeId: matchedId });
            broadcastOnlineRoster();
            break;
        }

        case 'room_ready_toggle': {
            const room = client.roomCode ? rooms.get(client.roomCode) : null;
            if (!room || !room.isPreMatchLobby) return;
            if (!room.clients.some(c => c.id === client.id)) return;

            if (msg.roomCode && msg.roomCode !== room.code) return;
            if (!validArena(msg.arenaId) || typeof msg.ready !== 'boolean') return;
            const opponent = room.clients.find(c => c !== client);
            const nextReady = confirmArena(room.arenaVotes.get(client.id), room.arenaVotes.get(opponent?.id), msg);
            room.arenaVotes.set(client.id, msg.arenaId);
            room.readyMap.set(client.id, nextReady);

            if (readyArena(room)) {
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
            if (client.roomCode || client.inGame) return;
            const searchId = typeof msg.searchId === 'number' ? msg.searchId : undefined;
            applyClientProfile(client, msg);
            matchmakingQueue.delete(client.id);

            let opponentItem = null;
            for (const [otherId, item] of matchmakingQueue.entries()) {
                if (otherId !== client.id && !sameProfile(client, item.client) && item.client.readyState === 1) {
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
                    opponentItem.client.send({ type: 'server_busy' });
                    return;
                }
                const oppClient = opponentItem.client;
                // Quick match uses the same opt-in lobby as invites and room codes.
                room.isPreMatchLobby = true;
                room.clients = [oppClient, client];
                for (const [slot, member] of room.clients.entries()) {
                    if (member.roomCode) removeClientFromRoom(member);
                    member.roomCode = room.code;
                    member.slot = slot;
                    room.readyMap.set(member.id, false);
                }
                for (const member of room.clients) {
                    member.send(buildLobbyRoomStateFor(room, member, {
                        event: 'room_opened',
                        searchId: member === client ? searchId : opponentItem.searchId
                    }));
                }
                broadcastOnlineRoster();
                broadcastMatchmakingQueueStatus();
            } else {
                matchmakingQueue.set(client.id, {
                    client, searchId,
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
            if (room.arenaId && (msg.lobbyMode || msg.arenaId !== room.arenaId)) {
                client.send({ type: 'arena_mismatch', roomCode: code });
                return;
            }
            let prefSlot = null;
            if (room.reservedFor) {
                const { tickets, owners, until } = room.reservedFor;
                const slot = typeof msg.ticket === 'string' ? tickets.indexOf(msg.ticket) : -1;
                if (now >= until || slot < 0 || owners[slot] !== client.sessionOwner ||
                    room.clients.some(c => c.slot === slot || sameProfile(c, client))) {
                    policy.count('seat_rejected');
                    client.send({ type: 'room_full', roomCode: code });
                    return;
                }
                tickets[slot] = null;
                prefSlot = slot;
            } else if (msg.ticket || room.clients.length >= 2) {
                client.send({ type: 'room_full', roomCode: code });
                return;
            }
            addClientToRoom(client, room, prefSlot);
            break;
        }

        case 's': {
            const room = rooms.get(client.roomCode);
            if (!room || !acceptMotion(client, msg)) return;
            client.lastPoseAt = now;

            // The packet policy already checked every supplied number.
            // Fill trailing defaults for older clients before relay.
            const rawD = msg.d;
            for (let i = 0; i < COMPACT_STATE_LEN; i++) {
                _cleanCompactScratch[i] = rawD[i] ?? (i === 39 || i === 40 ? 1 : 0);
            }
            _cleanCompactScratch[0] = client.slot;
            // Bound animation and pose fields before relaying them to another browser.
            for (let i = 4; i <= 6; i++) _cleanCompactScratch[i] = Math.max(-150, Math.min(150, _cleanCompactScratch[i]));
            for (let i = 7; i <= 11; i++) _cleanCompactScratch[i] = Math.max(-100, Math.min(100, _cleanCompactScratch[i]));
            for (let i = 12; i <= 14; i++) _cleanCompactScratch[i] = Math.max(-510, Math.min(510, _cleanCompactScratch[i]));
            for (let i = 15; i <= 18; i++) _cleanCompactScratch[i] = Math.max(-1, Math.min(1, _cleanCompactScratch[i]));
            _cleanCompactScratch[25] &= 0x3ffff; // Action, pressure, bow, unarmed and scythe flags.
            for (let i = 26; i <= 32; i++) _cleanCompactScratch[i] = Math.max(-1, Math.min(1, _cleanCompactScratch[i]));
            // Sword phases run from 0 to 4, including fractional windup. A hand strike or bow bash carries elapsed milliseconds.
            const strike = getStrike(TP_MOVE_LIST[_cleanCompactScratch[34] | 0]);
            _cleanCompactScratch[36] = Math.max(0, Math.min(strike?.duration ?? 4, _cleanCompactScratch[36]));
            for (let i = 39; i <= 42; i++) _cleanCompactScratch[i] = Math.max(-4, Math.min(4, _cleanCompactScratch[i]));

            // Zero-GC Compact 60Hz State Validation & Server-Authoritative Clamping
            const state = unpackCompactState(_cleanCompactScratch, _serverStateScratch);
            const validated = room.validator.updatePlayerState(client.id, state, now);
            // An outlier can be delayed input. Correct and count it without
            // penalizing the network or disclosing a player's coordinates.
            if (Math.abs(state.pos.x - validated.validPos.x) > 4 ||
                Math.abs(state.pos.z - validated.validPos.z) > 4 ||
                Math.abs(state.pos.y - validated.validPos.y) > 6) policy.count('movement_corrected');
            // Use the same speed envelope for the remote player's prediction
            // as the authoritative position. No allocation in the pose loop.
            const dash = now <= validated.dashBoostUntil;
            const speed = dash ? COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS : COMBAT_CONSTANTS.MAX_HORIZONTAL_SPEED_MPS;
            const vertical = dash ? speed : COMBAT_CONSTANTS.MAX_VERTICAL_SPEED_MPS;
            const xz = Math.hypot(state.vel.x, state.vel.z);
            if (xz > speed) {
                _cleanCompactScratch[4] *= speed / xz;
                _cleanCompactScratch[6] *= speed / xz;
            }
            _cleanCompactScratch[5] = Math.max(-vertical, Math.min(vertical, state.vel.y));
            if (!validated.isSwinging) _cleanCompactScratch[25] &= ~16;
            if (!validated.swordHeld) _cleanCompactScratch[25] &= ~32;
            if (!validated.isGuarding && validated.hasSword) _cleanCompactScratch[25] &= ~64;
            advanceCombat(room, validated);
            const release = room.validator.bind.advance(validated.lastStateTime);
            if (release) for (const c of room.clients) c.send(release);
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

            for (const other of room.clients) {
                // Drop superseded poses before serialization. Contacts, votes
                // and round events use the normal reliable queue.
                if (other.id !== client.id) {
                    other.send({ type: 's', id: client.id, n: msg.n, t: msg.t, d: _cleanCompactScratch }, MAX_QUEUED_MOTION_BYTES);
                }
            }
            break;
        }

        case 'state': {
            const room = rooms.get(client.roomCode);
            if (!room || client.motionSeq) return;

            // Legacy clients use the same finite world bounds as compact clients.
            if (!isBoundedState(msg.state)) return;
            // Server-Authoritative Velocity & Blade Tether Clamping + Strict Field Whitelist Relay
            const validated = room.validator.updatePlayerState(client.id, msg.state, Date.now());
            advanceCombat(room, validated);
            const release = room.validator.bind.advance(validated.lastStateTime);
            if (release) for (const c of room.clients) c.send(release);
            const cleanState = sanitizeLegacyStateRelay(msg.state, validated, client.slot);

            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send({
                        type: 'state',
                        id: client.id,
                        state: cleanState
                    }, MAX_QUEUED_MOTION_BYTES);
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

        case 'bow_fire': {
            const room = rooms.get(client.roomCode);
            const opponent = room?.clients.find(c => c.id !== client.id);
            if (!opponent) return;
            const packet = room.validator.arrows.fire(client.id, opponent.id, msg);
            if (packet) opponent.send(packet);
            break;
        }

        case 'hit_claim': {
            const room = rooms.get(client.roomCode);
            if (!room) return;

            // Always resolve target authoritatively to the room opponent (never trust client-supplied targetId)
            const opponent = room.clients.find(c => c.id !== client.id);
            if (!opponent) return;
            const targetId = opponent.id;

            const attacker = room.validator.players.get(client.id);
            if (!attacker || !attacker.lastSwingTime || now - attacker.lastSwingTime > 190) return;
            // Derive damage from the validated motion history, never the requested damage.
            const heavy = attacker.heavySwing;
            msg.damage = heavy ? 32 : 25;
            msg.isHeavy = heavy;
            const result = room.validator.validateHit(client.id, targetId, msg, now);
            if (!result.valid) return;

            if (result.outcome === 'clash') {
                const clashPayload = {
                    type: 'authoritative_clash',
                    clashPos: result.clashPos,
                    pressure: result.pressure,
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
                    damage: result.damage, impact: result.impact, blocked: result.blocked,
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
            const a = room.validator.players.get(client.id);
            const b = room.validator.players.get(opponent.id);
            if (!a || !b || now - Math.max(a.lastSwingTime, b.lastSwingTime) > 190) return;
            if (!(a.isGuarding || now - a.lastSwingTime <= 190) ||
                !(b.isGuarding || now - b.lastSwingTime <= 190)) return;
            const clashRes = room.validator.validateClash(client.id, opponent.id, now);
            if (!clashRes.valid) return;
            const clashPayload = {
                type: 'authoritative_clash',
                clashPos: clashRes.clashPos,
                pressure: clashRes.pressure,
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
            if (!room || room.isPreMatchLobby || room.clients.length !== 2) return;
            // Block mid-match score-wipe griefing: rematch is only allowed once a match reaches MATCH_TARGET_WINS
            const s = room.validator.scores || { 0: 0, 1: 0 };
            if (Math.max(s[0] || 0, s[1] || 0) < MATCH_TARGET_WINS) return;
            if (room.rematchVotes.has(client.id)) return;
            room.rematchVotes.add(client.id);
            if (!room.clients.every(c => room.rematchVotes.has(c.id))) {
                for (const c of room.clients) {
                    c.send({ type: 'rematch_waiting', requestedByYou: c === client });
                }
                return;
            }
            room.rematchVotes.clear();
            room.validator.scores = { 0: 0, 1: 0 };
            room.validator.resetRound();
            if (room.resetTimer) {
                clearTimeout(room.resetTimer);
                room.resetTimer = null;
            }
            for (const c of room.clients) {
                c.send({ type: 'match_rematch', round: beginRoundFor(c) });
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
const server = http.createServer({
    maxHeaderSize: 16384, headersTimeout: 10000, requestTimeout: 15000,
    connectionsCheckingInterval: 5000, keepAliveTimeout: 5000
}, (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    if (rawUrl.length > 512) {
        res.writeHead(414, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
        res.end('414 URI Too Long');
        return;
    }

    const reqNetHash = hashNetworkIp(getClientIp(req));
    const urlPath = rawUrl.split('?')[0];
    const reviewedRequest = IS_PROD && (method === 'GET' || method === 'HEAD') && publicGamePaths.has(urlPath);
    const moduleRequest = !IS_PROD && !process.env.MAX_HTTP_REQ_PER_10S && method === 'GET' && MODULE_PATH.test(urlPath);
    if (!checkRateBucket(httpRateBuckets,
        reviewedRequest ? 'asset:' + reqNetHash : moduleRequest ? 'js:' + reqNetHash : reqNetHash,
        reviewedRequest ? MAX_STATIC_REQ_PER_10S : moduleRequest ? 384 : MAX_HTTP_REQ_PER_10S, 10000)) {
        res.writeHead(429, applySecurityHeaders({ 'Content-Type': 'text/plain', 'Retry-After': '10' }));
        res.end('429 Too Many Requests');
        return;
    }

    // A browser proves possession of its existing profile credential once
    // per connection. Only a single-use grant travels in the WS handshake.
    if (rawUrl === '/session') {
        const origin = req.headers.origin;
        const headers = applySecurityHeaders({
            'Cache-Control': 'no-store', 'Vary': 'Origin',
            'Cross-Origin-Resource-Policy': 'cross-origin'
        });
        const end = (status, data) => { res.writeHead(status, headers); res.end(data); };
        if (!origin || !isOriginAllowed(req)) return end(403);
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
        headers['Access-Control-Allow-Headers'] = 'Authorization';
        headers['Access-Control-Max-Age'] = '600';
        if (method === 'OPTIONS') return end(204);
        if (method !== 'POST') return end(405);
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0 ||
            req.headersDistinct.authorization?.length !== 1) return end(400);
        const owner = nameOwner(/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization)?.[1]);
        if (!owner) return end(401);
        const grant = policy.issue(owner, reqNetHash, origin, Date.now());
        if (!grant) return end(429);
        headers['Content-Type'] = 'application/json';
        return end(200, JSON.stringify({ grant }));
    }

    // Lightweight health & Render pre-warm endpoint (CORS-enabled for static GitHub Pages frontend)
    if (urlPath === '/health' || urlPath === '/healthz') {
        const corsHeaders = applySecurityHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Vary': 'Origin',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS'
        });
        if (req.headers.origin && isOriginAllowed(req)) {
            corsHeaders['Access-Control-Allow-Origin'] = req.headers.origin;
        }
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
            version: '1.14.1'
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

    // Only exact canonical paths in the checked release inventory reach disk.
    if (IS_PROD && !publicGamePaths.has(urlPath)) {
        res.writeHead(404, applySecurityHeaders({ 'Cache-Control': 'no-store' }));
        return res.end();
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

    if (decodedPath.includes('\0') || decodedPath.includes('\\')) {
        res.writeHead(400, applySecurityHeaders());
        res.end();
        return;
    }
    serveStatic(req, res, decodedPath).catch(() => {
        if (res.headersSent || res.destroyed) return res.destroy();
        res.writeHead(404, applySecurityHeaders({ 'Cache-Control': 'no-store' }));
        res.end('404 Not Found');
    });
});

const gzipAsync = promisify(gzip);
const staticBodies = new Map();
const BODY_BUDGET = 8 * 1024 * 1024;
let reservedBytes = 0;

// Share in-flight reads and compression between clients. Charge raw size
// up front, including unfinished reads. Fall back to streaming when full.
function cachedBody(file, tag, size, compress) {
    const key = (compress ? 'gzip:' : 'raw:') + file;
    const old = staticBodies.get(key);
    if (old?.tag === tag) return old.promise;
    if (old) {
        if (!old.ready) return null;
        staticBodies.delete(key);
        reservedBytes -= old.bytes;
    }
    if (staticBodies.size >= 192 || reservedBytes + size + 1024 > BODY_BUDGET) return null;
    const entry = { tag, bytes: size + 1024, ready: false, promise: null };
    reservedBytes += entry.bytes;
    entry.promise = fs.promises.readFile(file).then(bytes =>
        compress ? gzipAsync(bytes, { level: 2 }) : bytes
    ).then(bytes => {
        entry.ready = true;
        return bytes;
    }).catch(error => {
        staticBodies.delete(key);
        reservedBytes -= entry.bytes;
        throw error;
    });
    staticBodies.set(key, entry);
    return entry.promise;
}

async function serveStatic(req, res, urlPath) {
    const root = CONTENT_DIR;
    const relative = urlPath.replace(/^\/+/, '').replace(/^content(\/|$)/i, '');
    let file = path.resolve(root, relative);
    if (file !== root && !file.startsWith(root + path.sep)) throw Error('Outside static root');
    // Resolve the final file, including a directory's index, before applying
    // production rules. A symlink must never expose files outside this root.
    let info = await fs.promises.stat(file);
    if (info.isDirectory()) {
        file = path.join(file, 'index.html');
        info = await fs.promises.stat(file);
    }
    const requestedFile = file;
    file = await fs.promises.realpath(file);
    const name = path.relative(root, file);
    if (!file.startsWith(root + path.sep) || /(^|[\\/])\./.test(name) ||
        /^tests([\\/]|$)/i.test(name) || /\.md$/i.test(name) ||
        (IS_PROD && (file !== requestedFile || !isGameAsset(name.split(path.sep).join('/')) ||
            !publicGamePaths.has('/Content/' + name.split(path.sep).join('/'))))) {
        throw Error('Private file');
    }

    if (!info.isFile()) throw Error('Not a file');
    if (res.destroyed) return;
    const tag = '"' + info.size.toString(16) + '-' + info.mtimeMs.toString(16) + '"';
    const headers = applySecurityHeaders({
        'Cache-Control': 'public, no-cache',
        'Last-Modified': info.mtime.toUTCString(),
        'ETag': 'W/' + tag
    });
    const ext = path.extname(file).toLowerCase();
    // The game's meta policy already pins entry scripts. Apply the same policy
    // as a response header instead of the API's deny-all document policy.
    if (IS_PROD && name === 'index.html') headers['Content-Security-Policy'] = gameCsp + "; frame-ancestors 'none'";
    const compressible = info.size > 1024 && info.size <= 3 * 1024 * 1024 &&
        /^\.(js|mjs|html|css|json|cube|svg|wasm)$/.test(ext);
    if (compressible) headers.Vary = 'Accept-Encoding';
    const matches = req.headers['if-none-match']?.split(',').some(value =>
        value.trim() === '*' || value.trim().replace(/^W\//, '') === tag);
    if (matches) {
        res.writeHead(304, headers);
        res.end();
        return;
    }
    headers['Content-Type'] = MIME_TYPES[ext] || 'application/octet-stream';
    const compress = compressible && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding'] || '');
    if (compress || (req.method === 'GET' && info.size <= 256 * 1024)) {
        const body = await cachedBody(file, tag, info.size, compress);
        if (res.destroyed) return;
        if (body) {
            if (compress) headers['Content-Encoding'] = 'gzip';
            headers['Content-Length'] = body.length;
            res.writeHead(200, headers);
            return res.end(req.method === 'HEAD' ? undefined : body);
        }
    }
    headers['Content-Length'] = info.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD' || !info.size) return res.end();
    const stream = fs.createReadStream(file, { end: info.size - 1 });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
}

// Inspect all headers within the byte cap. Truncation can hide duplicates.
server.maxHeadersCount = 0;
server.maxRequestsPerSocket = 512;

server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {
        try { socket.destroy(); } catch (_) {}
    });

    if ((req.url || '').length > 512) {
        try { socket.end('HTTP/1.1 414 URI Too Long\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    const netHash = hashNetworkIp(getClientIp(req));
    if (!checkRateBucket(upgradeAttempts, netHash, 3 * MAX_WS_CONNECTS_PER_10S, 10000)) {
        socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        return;
    }
    if (IS_PROD && req.url !== '/') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        return;
    }
    if (!isOriginAllowed(req)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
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
    const fields = req.headersDistinct;
    if (req.httpVersion !== '1.1' || req.method !== 'GET' || fields.host?.length !== 1 ||
        fields['sec-websocket-key']?.length !== 1 || fields['sec-websocket-version']?.length !== 1 ||
        req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' ||
        !req.headers.connection?.split(',').some(t => t.trim().toLowerCase() === 'upgrade') ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
        !/^[A-Za-z0-9+/]{22}==$/.test(key) || Buffer.from(key, 'base64').toString('base64') !== key) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
    }

    let sessionOwner = '';
    if (IS_PROD || fields['sec-websocket-protocol']) {
        sessionOwner = policy.redeem(req.headers['sec-websocket-protocol'], netHash, req.headers.origin, Date.now());
        if (!sessionOwner) {
            socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            return;
        }
    }
    if (!checkRateBucket(wsConnectBuckets, netHash, MAX_WS_CONNECTS_PER_10S, 10000)) {
        policy.count('connection_limited');
        socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
        return;
    }
    if (sessionOwner) {
        let sessions = 0;
        for (const peer of connectedClients.values()) {
            if (peer.sessionOwner === sessionOwner && ++sessions >= 4) {
                policy.count('profile_connection_limit');
                socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
                return;
            }
        }
    }
    const acceptKey = crypto
        .createHash('sha1')
        .update(key.trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');

    socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        (sessionOwner ? 'Sec-WebSocket-Protocol: ' + policy.protocol + '\r\n' : '') +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );

    socket.setNoDelay(true);
    const client = new NativeWebSocketClient(socket);
    client.networkHash = netHash;
    client.sessionOwner = sessionOwner;
    client.lastSeen = Date.now();
    connectedClients.set(client.id, client);
    client.onmessage = (ev) => {
        try {
            handleClientMessage(client, ev.data);
        } catch {
            // Isolate malformed messages without recording private packet contents.
            client.close();
        }
    };
    client.onclose = () => {
        connectedClients.delete(client.id);
        removeFromMatchmakingQueue(client.id);
        cancelChallengesForClient(client.id, 'offline');
        removeClientFromRoom(client);
        broadcastOnlineRoster();
    };
    broadcastOnlineRoster();
    if (sessionOwner) {
        client.nameOwner = sessionOwner;
        startProfileJob(client, { type: 'profile_open' }, true);
    }
    if (head.length) client._onData(head);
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

server.listen(PORT, LOOPBACK ? '127.0.0.1' : '0.0.0.0', () => {
    if (LOOPBACK) {
        console.log('Loopback server ready on port ' + server.address().port);
        return;
    }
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

