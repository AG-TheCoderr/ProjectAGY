// Validate WebSocket packets before applying the match rules.
import { validArrow } from './Archery.js';
import { COMPACT_STATE_LEN, TP_MOVE_LIST, ACTION_POSE_LIST } from './NetworkProtocol.js';

const guestActions = new Set([
    'teleport', 'airborne_dash', 'bow_fire', 'hit_claim', 'clash_claim'
]);
const serverActions = new Set([
    'profile_open', 'profile_check', 'profile_claim', 'presence_announce', 'presence_offline',
    'leave_room', 'room_leave', 'duel_challenge', 'duel_challenge_cancel', 'duel_challenge_decline',
    'duel_challenge_accept', 'room_ready_toggle', 'matchmaking_queue', 'matchmaking_cancel',
    'quick_match', 'create_room', 'join_room', 'request_round_reset', 'match_rematch'
]);

// Metadata lives outside the 43-number pose. The sender clock is
// relative to the match and is used only to space rendered samples.
export function validFrame(msg) {
    if (msg.n === undefined && msg.t === undefined) return validCompactState(msg.d);
    return Number.isInteger(msg.n) && msg.n > 0 && msg.n <= 0x7fffffff &&
        Number.isSafeInteger(msg.t) && msg.t >= 0 && msg.t < 2 ** 40 && validCompactState(msg.d);
}

// One ordered stream per opponent. Never let an older pose restart a
// move, replace the current guard, or change the referee's wall clock.
export function acceptMotion(stream, msg) {
    if (msg.n === undefined) return !stream.motionSeq;
    if (msg.n <= stream.motionSeq || msg.t <= stream.motionTime) return false;
    stream.motionSeq = msg.n;
    stream.motionTime = msg.t;
    return true;
}

// No allocation or string conversion in the 60 Hz path. Old snapshots
// end at HP. Later fields were appended, never inserted into the array.
export function validCompactState(d) {
    if (!Array.isArray(d) || d.length < 34 || d.length > COMPACT_STATE_LEN) return false;
    for (let i = 0; i < d.length; i++) {
        const n = d[i];
        if (!Number.isFinite(n)) return false;
        if (i === 35 || i === 38) {
            if (!Number.isInteger(n) || n < 0 || n > 0x7fffffff) return false;
        } else if (i === 25) {
            if (!Number.isInteger(n) || n < 0 || n > 0x3ffff) return false;
            const weapon = n & (128 | 16384 | 65536 | 131072);
            if (weapon & (weapon - 1)) return false; // At most one equipped slot.
            if ((n & 131072) && (d[29] < 0 || d[29] > 1)) return false;
            if ((n & 32768) && !(n & 16384)) return false;
        } else if ((i >= 15 && i <= 18) || (i >= 30 && i <= 32)) {
            if (Math.abs(n) > 1.001) return false; // Quaternion and surface normal components.
        } else if (i === 29 || i >= 39) {
            if (Math.abs(n) > 8) return false;
        } else if (Math.abs(n) > 10000) return false;
    }
    if (d.length > 34 && (!Number.isInteger(d[34]) || d[34] < 0 || d[34] >= TP_MOVE_LIST.length)) return false;
    return d.length <= 37 || (Number.isInteger(d[37]) && d[37] >= 0 && d[37] < ACTION_POSE_LIST.length);
}

function record(v) {
    return !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
}

function vector(v) {
    return record(v) && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) &&
        Math.abs(v.x) <= 10000 && Math.abs(v.y) <= 10000 && Math.abs(v.z) <= 10000;
}

// Limit the shape of low-frequency events before reading or echoing
// fields. No arbitrary conversions of nested values or inherited fields.
function bounded(value, depth = 0) {
    if (value == null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
    if (typeof value === 'string') return value.length <= 12288;
    if (depth > 3) return false;
    if (Array.isArray(value)) {
        if (value.length > 4) return false;
        for (const n of value) if (!Number.isFinite(n) || Math.abs(n) > 10000) return false;
        return true;
    }
    if (!record(value)) return false;
    let count = 0;
    for (const key in value) {
        if (++count > 48 || key.length > 48 || !Object.hasOwn(value, key) ||
            Object.hasOwn(Object.prototype, key) || !bounded(value[key], depth + 1)) return false;
    }
    return true;
}

const textFields = ['operatorId', 'roomCode', 'ticket', 'secret', 'name', 'tag', 'title', 'accent'];

function validEvent(msg) {
    if (!bounded(msg)) return false;
    for (const key of textFields) {
        if (msg[key] != null && (typeof msg[key] !== 'string' || msg[key].length > 128)) return false;
    }
    if (msg.avatar != null && typeof msg.avatar !== 'string') return false;
    switch (msg.type) {
        case 'state':
            // Older clients send three-number arrays. Convert after the
            // bounded shape check so the same validator checks both formats.
            if (!record(msg.state)) return false;
            for (const key of ['pos', 'vel', 'bladeBase', 'bladeTip', 'swordPos']) {
                const v = msg.state[key];
                if (Array.isArray(v) && v.length === 3) msg.state[key] = { x: v[0], y: v[1], z: v[2] };
            }
            return vector(msg.state.pos) &&
                (msg.state.swordPos == null || vector(msg.state.swordPos)) &&
                (msg.state.vel == null || vector(msg.state.vel)) &&
                (msg.state.bladeBase == null || vector(msg.state.bladeBase)) &&
                (msg.state.bladeTip == null || vector(msg.state.bladeTip)) &&
                (msg.state.locomotion == null || record(msg.state.locomotion)) &&
                (msg.state.swordQuat == null || (Array.isArray(msg.state.swordQuat) && msg.state.swordQuat.length === 4));
        case 'teleport': return vector(msg.toPos);
        case 'airborne_dash': return vector(msg.platePos) && vector(msg.dashDir);
        case 'bow_fire': return validArrow(msg);
        case 'ping_req': return Number.isFinite(msg.t);
        default: return true;
    }
}

export function arenaAction(type) {
    return type === 's' || type === 'state' || type === 'request_round_reset' ||
        type === 'match_rematch' || guestActions.has(type);
}

export function clientPacketAllowed(msg) {
    if (!record(msg)) return false;
    if (msg.type === 's') return validFrame(msg);
    return (msg.type === 'state' || msg.type === 'ping_req' ||
        guestActions.has(msg.type) || serverActions.has(msg.type)) && validEvent(msg);
}
