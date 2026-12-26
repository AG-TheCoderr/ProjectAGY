// Shared by the editor and server. Only trim whitespace. Capitalization is part of the name.
export function canonicalName(raw) {
    if (typeof raw !== 'string' || raw.length > 64) return '';
    const trimmed = raw.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,15}$/.test(trimmed)) return '';
    return /^guest-/i.test(trimmed) ? '' : trimmed;
}

export const isGuestName = name => /^GUEST-[A-F0-9]{6}$/.test(name);

// The secret only goes to the selected WebSocket server, never into the
// public profile, roster, or a room invitation.
export function openNameSession(socket) {
    try {
        const url = new URL(socket.url);
        if (url.protocol !== 'wss:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return false;
        const storageKey = 'agy_owner_v1:' + url.origin;
        let secret = localStorage.getItem(storageKey);
        if (!/^[a-f0-9]{64}$/.test(secret || '')) {
            const bytes = crypto.getRandomValues(new Uint8Array(32));
            secret = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
            localStorage.setItem(storageKey, secret);
        }
        socket.send(JSON.stringify({ type: 'profile_open', secret }));
        return true;
    } catch {
        // Browsers with storage disabled can still play as guests.
        return false;
    }
}
