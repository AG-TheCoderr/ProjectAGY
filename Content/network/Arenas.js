// Stable wire IDs. Only the selected arena is loaded by the game engine.
export const ARENAS = Object.freeze({
    meadow: 'Golden Meadow',
    sky: 'Sky Shrine'
});

// This 32-character alphabet avoids visually ambiguous letters and digits.
// Room codes locate a lobby. Admission to a paired arena is separate.
export function newRoomCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.getRandomValues(new Uint8Array(4));
    let code = '';
    for (const n of bytes) code += alphabet[n & 31];
    return code;
}

export function validArena(id) {
    return typeof id === 'string' && Object.hasOwn(ARENAS, id);
}

export function agreedArena(a, b) {
    return validArena(a) && a === b ? a : null;
}

// A Ready packet can confirm an existing agreement, never change the vote and confirm at once.
export function confirmArena(current, other, packet) {
    return packet.ready === true && packet.arenaId === current && !!agreedArena(current, other);
}
