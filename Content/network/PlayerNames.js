import { getConfiguredServerWsUrl } from '../engine/config/ReleaseConfig.js';

export const COMBAT_TITLES = [
    'ASHEN BLADE', 'VOID WALKER', 'STORM CALLER', 'CRIMSON FANG',
    'UNBROKEN', 'PHANTOM EDGE', 'GRAND DUELIST', 'RONIN'
];

// Preserve display capitalization. The registry compares new claims case-insensitively.
export function canonicalName(raw) {
    if (typeof raw !== 'string' || raw.length > 64) return '';
    const trimmed = raw.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,15}$/.test(trimmed)) return '';
    return /^guest-/i.test(trimmed) ? '' : trimmed;
}

export const isGuestName = name => /^GUEST-[A-F0-9]{6}$/.test(name);

// The existing installation credential stays scoped to the configured
// server. Private browsing without storage gets one identity for this tab.
let temporarySecret;
function credential(origin) {
    const key = 'agy_owner_v1:' + origin;
    let secret;
    try { secret = localStorage.getItem(key); } catch {}
    if (/^[a-f0-9]{64}$/.test(secret || '')) return secret;
    if (temporarySecret) return temporarySecret;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    secret = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(key, secret); } catch { temporarySecret = secret; }
    return secret;
}

// Never send credentials in query strings or automatically follow redirects.
// Only the short-lived, single-use grant goes into the WebSocket handshake.
export async function requestProtocols(url, signal) {
    const target = new URL(url);
    if (target.href !== new URL(getConfiguredServerWsUrl()).href ||
        target.username || target.password || target.pathname !== '/' || target.search || target.hash ||
        (target.protocol !== 'wss:' && !(target.protocol === 'ws:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)))) throw Error('Invalid game server');
    const endpoint = new URL('/session', target);
    endpoint.protocol = target.protocol === 'wss:' ? 'https:' : 'http:';
    const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal,
        headers: { Authorization: 'Bearer ' + credential(target.origin) }
    });
    if (!response.ok) throw Error('Session unavailable');
    const { grant } = await response.json();
    if (typeof grant !== 'string' || !/^[a-f0-9]{64}$/.test(grant)) throw Error('Invalid session');
    return ['agy-v1', 'grant.' + grant];
}

export function openNameSession(socket) {
    // The server starts profile lookup before it processes the first message.
    return socket.protocol === 'agy-v1';
}

// A tab can transition into one arena at a time. Keep arena tickets out
// of window.multiplayerConfig, persisted settings and player profiles.
let guestSeat = null;

export function rememberGuestSeat(socket, launch) {
    guestSeat = socket?.url && typeof launch.ticket === 'string' && /^[a-f0-9]{48}$/.test(launch.ticket)
        ? { url: socket.url, room: launch.roomCode, pass: launch.ticket, expires: Date.now() + 75000 }
        : null;
}

export function takeGuestSeat(socket, room) {
    if (!guestSeat || socket.url !== guestSeat.url || room !== guestSeat.room) return;
    const seat = guestSeat;
    guestSeat = null;
    if (Date.now() < seat.expires) return seat.pass;
}
