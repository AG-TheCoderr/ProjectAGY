// Stable wire IDs. Only the selected arena is loaded by the game engine.
export const ARENAS = Object.freeze({
    meadow: 'Golden Meadow',
    sky: 'Sky Shrine'
});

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
