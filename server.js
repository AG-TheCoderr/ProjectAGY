import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CombatValidator } from './Content/network/CombatValidator.js';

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
const SERVER_START_MS = Date.now();
const NETWORK_HASH_SALT = crypto.randomBytes(16).toString('hex');
const ALLOWED_ORIGINS = new Set(
    (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map(s => s.trim().toLowerCase().replace(/\/+$/, ''))
        .filter(Boolean)
);

function getClientIp(req) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
        return xff.split(',')[0].trim();
    }
    return req.socket?.remoteAddress || 'unknown';
}

function hashNetworkIp(ip) {
    if (!ip || ip === 'unknown') return '';
    return crypto.createHmac('sha256', NETWORK_HASH_SALT).update(ip).digest('hex').slice(0, 16);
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
    return {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'geolocation=(), microphone=(), payment=()',
        ...headers
    };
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
        this.id = 'c_' + crypto.randomBytes(4).toString('hex');
        this.name = 'RONIN';
        this.roomCode = null;
        this.slot = 0;
        this.networkHash = '';
        this._buffer = Buffer.alloc(0);
        this._msgWindowStart = Date.now();
        this._msgCount = 0;
        this._lobbyWindowStart = Date.now();
        this._lobbyCount = 0;

        this.onmessage = null;
        this.onclose = null;

        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._handleClose());
        socket.on('end', () => this._handleClose());
        socket.on('error', () => this._handleClose());
    }

    send(data) {
        if (this.readyState !== 1) return;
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
            const opcode = firstByte & 0x0f;
            const isMasked = (secondByte & 0x80) !== 0;
            let payloadLen = secondByte & 0x7f;
            let offset = 2;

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
const rooms = new Map(); // roomCode -> { code, clients: [client0, client1], validator: CombatValidator, resetTimer: null }
const connectedClients = new Map(); // client.id -> client
const matchmakingQueue = new Map(); // clientId -> { client, profile, queuedAt }
let quickMatchWaitingRoom = null;

// Periodic 5s zombie socket & unclaimed room sweep
setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [id, client] of connectedClients.entries()) {
        if (client.readyState !== 1 || (client.lastSeen && (now - client.lastSeen > 35000))) {
            try { client.close(); } catch (_) {}
            connectedClients.delete(id);
            removeFromMatchmakingQueue(id);
            removeClientFromRoom(client);
            changed = true;
        }
    }
    for (const [code, room] of rooms.entries()) {
        if (room.clients.length === 0 && room.createdAt && (now - room.createdAt > 45000)) {
            if (room.resetTimer) clearTimeout(room.resetTimer);
            rooms.delete(code);
        }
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
    const clean = raw.replace(/[<>"'`]/g, '').trim().slice(0, maxLen);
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
    const players = [];
    for (const c of connectedClients.values()) {
        if (c.readyState !== 1) continue;
        const room = c.roomCode ? rooms.get(c.roomCode) : null;
        let status = 'IN LOBBY';
        if (room) {
            status = room.clients.length >= 2 ? 'IN DUEL' : `HOSTING [${room.code}]`;
        }
        players.push({
            id: c.id,
            operatorId: c.operatorId || c.id,
            name: c.name || 'RONIN',
            tag: c.tag || '0001',
            title: c.title || 'ASHEN BLADE',
            accent: c.accent || 'Crimson',
            avatar: c.avatar || '',
            roomCode: c.roomCode || null,
            status
        });
    }
    const packet = { type: 'online_roster', players };
    for (const c of connectedClients.values()) {
        if (c.readyState === 1) {
            c.send(packet);
        }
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

function createRoom(customCode = null) {
    if (rooms.size >= MAX_ROOMS) return null;
    const code = (customCode && !rooms.has(customCode)) ? customCode : generateRoomCode();
    const room = {
        code,
        clients: [],
        validator: new CombatValidator(),
        resetTimer: null,
        createdAt: Date.now()
    };
    rooms.set(code, room);
    return room;
}

function scheduleServerRoundReset(room) {
    if (!room) return;
    if (room.resetTimer) clearTimeout(room.resetTimer);
    room.resetTimer = setTimeout(() => {
        room.resetTimer = null;
        if (!rooms.has(room.code)) return;
        room.validator.resetRound();
        for (const c of room.clients) {
            c.send({ type: 'round_reset' });
        }
    }, 3000);
}

function addClientToRoom(client, room, preferredSlot = null) {
    removeFromMatchmakingQueue(client.id);
    if (client.roomCode && client.roomCode !== room.code) {
        removeClientFromRoom(client);
    }

    // Seamlessly hand off slot if this same operator still has their lobby presence socket in the room
    let inheritedSlot = null;
    if (client.operatorId) {
        const existingSameOp = room.clients.find(c => c.id !== client.id && c.operatorId === client.operatorId);
        if (existingSameOp) {
            inheritedSlot = existingSameOp.slot;
            existingSameOp.roomCode = null;
            room.clients = room.clients.filter(c => c.id !== existingSameOp.id);
            room.validator.removePlayer(existingSameOp.id);
        }
    }

    if (room.clients.some(c => c.id === client.id)) {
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

    room.clients = room.clients.filter(c => c.id !== client.id);
    room.validator.removePlayer(client.id);

    if (quickMatchWaitingRoom === room.code) {
        quickMatchWaitingRoom = null;
    }

    if (room.clients.length === 0) {
        if (room.resetTimer) clearTimeout(room.resetTimer);
        rooms.delete(room.code);
    } else {
        for (const other of room.clients) {
            other.send({
                type: 'opponent_left',
                opponentId: client.id
            });
        }
    }
    broadcastOnlineRoster();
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
    if (now - client._msgWindowStart >= 1000) {
        client._msgWindowStart = now;
        client._msgCount = 0;
    }
    if (++client._msgCount > MAX_MESSAGES_PER_SEC) {
        return;
    }

    let msg;
    try {
        msg = JSON.parse(rawData);
    } catch (_) {
        return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    client.lastSeen = now;

    if (LOBBY_RATE_LIMITED_TYPES.has(msg.type)) {
        if (now - client._lobbyWindowStart >= 5000) {
            client._lobbyWindowStart = now;
            client._lobbyCount = 0;
        }
        if (++client._lobbyCount > MAX_LOBBY_EVENTS_PER_5S) {
            return;
        }
    }

    switch (msg.type) {
        case 'presence_announce': {
            applyClientProfile(client, msg);
            broadcastOnlineRoster();
            break;
        }

        case 'leave_room': {
            removeClientFromRoom(client);
            break;
        }

        case 'presence_offline': {
            connectedClients.delete(client.id);
            removeFromMatchmakingQueue(client.id);
            removeClientFromRoom(client);
            broadcastOnlineRoster();
            break;
        }

        case 'duel_challenge': {
            applyClientProfile(client, msg);
            const target = msg.targetId
                ? (connectedClients.get(msg.targetId) || Array.from(connectedClients.values()).find(c => c.operatorId === msg.targetId))
                : null;
            if (target && target.readyState === 1) {
                target.send({
                    type: 'duel_challenge',
                    fromId: client.id,
                    fromName: client.name || 'RONIN',
                    fromTag: client.tag || '0001',
                    fromTitle: client.title || 'ASHEN BLADE',
                    fromAvatar: client.avatar || '',
                    roomCode: String(msg.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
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
            const room = createRoom(code || null);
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
            const hasSameOperator = Boolean(client.operatorId && room.clients.some(c => c.operatorId === client.operatorId));
            if (room.clients.length >= 2 && !hasSameOperator) {
                client.send({ type: 'room_full', roomCode: code });
                return;
            }
            const prefSlot = (msg.slot === 0 || msg.slot === 1) ? msg.slot : null;
            addClientToRoom(client, room, prefSlot);
            break;
        }

        case 'state': {
            const room = rooms.get(client.roomCode);
            if (!room || !msg.state) return;

            // Server-Authoritative Velocity & Blade Tether Clamping (In-Place Mutation)
            const state = msg.state;
            const validated = room.validator.updatePlayerState(client.id, state, Date.now());
            state.pos = validated.validPos;
            state.bladeBase = validated.bladeBase;
            state.bladeTip = validated.bladeTip;
            state.hp = validated.hp;

            for (const other of room.clients) {
                if (other.id !== client.id) {
                    other.send({
                        type: 'state',
                        id: client.id,
                        state
                    });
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
                        color: res.color
                    });
                }
            }
            break;
        }

        case 'hit_claim': {
            const room = rooms.get(client.roomCode);
            if (!room) return;

            const opponent = room.clients.find(c => c.id !== client.id);
            const targetId = msg.targetId || (opponent ? opponent.id : null);
            if (!targetId) return;

            const result = room.validator.validateHit(client.id, targetId, msg, Date.now());
            if (!result.valid) return;

            if (result.outcome === 'clash') {
                const clashPayload = { type: 'authoritative_clash', clashPos: result.clashPos };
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
            const clashPayload = { type: 'authoritative_clash', clashPos: clashRes.clashPos };
            for (const c of room.clients) c.send(clashPayload);
            break;
        }

        case 'request_round_reset': {
            const room = rooms.get(client.roomCode);
            // Block premature reset exploits while a round is still actively running
            if (!room || room.validator.roundActive) return;
            if (!room.resetTimer) {
                scheduleServerRoundReset(room);
            }
            break;
        }

        case 'match_rematch': {
            const room = rooms.get(client.roomCode);
            if (!room) return;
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
            client.send({ type: 'ping_res', t: msg.t });
            break;
        }
    }
}

/* ================= HTTP + WEBSOCKET SERVER ================= */
const server = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    let urlPath = (req.url || '/').split('?')[0];

    // Lightweight health & Render pre-warm endpoint (CORS-enabled for static GitHub Pages frontend)
    if (urlPath === '/health' || urlPath === '/healthz') {
        const corsHeaders = applySecurityHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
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

server.on('upgrade', (req, socket) => {
    socket.on('error', () => {
        try { socket.destroy(); } catch (_) {}
    });

    if (!isOriginAllowed(req)) {
        try { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    if (connectedClients.size >= MAX_CLIENTS) {
        try { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); } catch (_) {}
        return;
    }

    const netHash = hashNetworkIp(getClientIp(req));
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

