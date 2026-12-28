// Times in ms. Contact, the earliest link and the end of recovery are
// distinct so a follow-up can borrow motion from the preceding strike.
function strike(id, contact, link, duration, reach, height, arc, damage, step, side, next = '') {
    return Object.freeze({ id, contact, link, duration, reach, height, arc, damage, step, side, next });
}

export const STRIKES = Object.freeze({
    jab:   strike('jab',   156, 284, 464, 2.38, 4.12, 0.74, 10,  6,  1, 'cross'),
    cross: strike('cross', 196, 341, 546, 2.55, 3.67, 0.73, 14,  8, -1, 'hook'),
    hook:  strike('hook',  238, 393, 618, 2.12, 4.10, 0.39, 17,  5,  1, 'knee'),
    knee:  strike('knee',  284, 658, 713, 1.91, 3.22, 0.62, 23,  9, -1),
    drive: strike('drive', 224, 417, 592, 2.65, 3.88, 0.70, 16, 10, -1, 'hook'),
    sweep: strike('sweep', 292, 586, 701, 2.70, 0.84, 0.40, 15,  3, -1),
    flying_knee: strike('flying_knee', 207, 557, 637, 1.96, 2.96, 0.62, 21, 0, -1),
    bow_bash: strike('bow_bash', 165, 475, 475, 2.20, 3.65, 0.65, 12, 4, 1)
});
export const STRIKE_IDS = Object.freeze(Object.keys(STRIKES));
export const LINK_GRACE = 150;
export const ACTIVE_MS = 85;

export function getStrike(id) {
    return typeof id === 'string' && Object.hasOwn(STRIKES, id) ? STRIKES[id] : null;
}

// Evaluate a short forward volume against the opponent's standing or
// crouching capsule. A low kick can pass under guard, a jab can miss high.
export function inReach(move, feet, yaw, target, height, radius) {
    const dx = target.x - feet.x, dz = target.z - feet.z;
    const y = feet.y + move.height - target.y;
    const d = Math.hypot(dx, dz);
    if (y < 0 || y > height + 0.15 || d > move.reach + radius) return false;
    const forward = Math.sin(yaw) * dx + Math.cos(yaw) * dz;
    return forward >= move.arc * d;
}

export function strikeDirection(out, move, yaw) {
    const across = move.side * (move === STRIKES.hook || move === STRIKES.sweep ? -0.93 : -0.28);
    const up = move === STRIKES.knee || move === STRIKES.flying_knee ? 0.82 : move === STRIKES.cross ? -0.42 : 0.08;
    const forward = Math.sqrt(1 - across * across);
    out.x = Math.sin(yaw) * forward + Math.cos(yaw) * across;
    out.y = up;
    out.z = Math.cos(yaw) * forward - Math.sin(yaw) * across;
    return out;
}
