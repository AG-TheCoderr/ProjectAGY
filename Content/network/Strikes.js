// The first eight strike codes are already on the wire. Append new codes
// after them even when a move changes its place in a combination.
const moves = { jab: null, cross: null, hook: null, knee: null, drive: null, sweep: null, flying_knee: null, bow_bash: null };
const punch = {}, kick = {};

// Side +1 is left. Times are milliseconds. The first beat chooses the
// footwork. Each subsequent beat can switch between hands and legs.
function stroke(id, form, side, contact, link, reach, height, arc, damage, step, turn, duration = 0) {
    return { id, form, side, contact, link, reach, height, arc, damage, step, turn, duration };
}

// A running opener carries the attacker into range and can launch a target.
// Knockback is in world units per second. Damage and wire codes stay unchanged.
const launches = Object.freeze({
    drive: Object.freeze({ push: 15, lift: 5.2 }),
    running_boot: Object.freeze({ push: 17, lift: 6.4 }),
    leap_cross: Object.freeze({ push: 18, lift: 7.4 }),
    flying_side: Object.freeze({ push: 20, lift: 8.6 })
});

function chain(lane, entry, ...beats) {
    for (let i = 0; i < beats.length; i++) {
        const m = beats[i];
        m.entry = entry;
        m.stage = i;
        m.kick = lane === kick;
        m.launch = launches[m.id] || null;
        m.next = beats[i + 1]?.id || '';
        // Leave time to re-chamber and transfer support to the other boot.
        m.duration ||= m.link + (m.next ? (m.kick ? 196 : 184) : 85);
        moves[m.id] = Object.freeze(m);
    }
    lane[entry] = Object.freeze(beats);
}

// Guarded stance. Double level change, then drive up through the centre.
chain(punch, 'stand',
    stroke('jab',        'straight',  1, 156, 284, 2.38, 4.12, .74, 10, 6, .61, 464),
    stroke('cross',      'straight', -1, 196, 341, 2.55, 3.67, .73, 14, 8, 1.13, 546),
    stroke('hook',       'hook',      1, 238, 393, 2.12, 4.10, .39, 17, 5, 1.38, 618),
    stroke('liver_shot', 'shovel',   -1, 201, 352, 2.19, 2.94, .57, 13, 4, 1.02),
    stroke('rising_fist','uppercut',  1, 274, 591, 2.09, 3.91, .61, 21, 7, 1.21));
chain(kick, 'stand',
    stroke('front_snap', 'snap',      1, 206, 386, 2.56, 2.52, .72, 12, 3, .57),
    stroke('rib_round',  'round',    -1, 243, 443, 2.59, 3.04, .47, 15, 5, 1.16),
    stroke('low_check',  'cut',       1, 218, 405, 2.43, 1.29, .52, 12, 3, .92),
    stroke('knee',       'knee',     -1, 284, 490, 1.91, 3.22, .62, 23, 9, .72, 713),
    stroke('high_heel',  'heel',      1, 320, 667, 2.26, 3.97, .56, 21, 3, 1.22));

// Step off line and attack back across the opponent's path.
chain(punch, 'move',
    stroke('step_jab',   'straight',  1, 168, 298, 2.43, 3.86, .70, 10, 7, .76),
    stroke('slip_cross', 'shovel',   -1, 194, 333, 2.32, 3.16, .54, 13, 5, 1.06),
    stroke('turn_backfist','backfist',1, 212, 371, 2.31, 4.07, .49, 14, 4, 1.13),
    stroke('walk_hook',  'hook',     -1, 226, 396, 2.20, 3.64, .44, 16, 6, 1.29),
    stroke('step_over',  'overhand',  1, 271, 582, 2.40, 3.74, .65, 20, 7, 1.10));
chain(kick, 'move',
    stroke('outside_low','cut',       1, 210, 389, 2.56, 1.45, .49, 12, 4, 1.05),
    stroke('step_push',  'push',     -1, 237, 424, 2.75, 2.72, .71, 14, 6, .79),
    stroke('lead_crescent','crescent',1, 254, 449, 2.36, 3.59, .42, 15, 4, 1.08),
    stroke('inside_snap','snap',     -1, 218, 421, 2.51, 2.94, .69, 13, 3, .67),
    stroke('pivot_side', 'side',      1, 294, 642, 2.83, 3.06, .66, 21, 5, 1.27));

// Air entries tuck the free leg. The chain can continue through landing.
chain(punch, 'jump',
    stroke('jump_hammer','hammer',   -1, 211, 375, 2.26, 3.41, .61, 16, 0, .98),
    stroke('drop_hook',  'hook',      1, 203, 362, 2.12, 3.38, .42, 13, 3, 1.10),
    stroke('land_scoop', 'uppercut', -1, 236, 403, 2.14, 3.74, .57, 16, 5, 1.18),
    stroke('check_jab',  'straight',  1, 166, 303, 2.37, 3.56, .73, 10, 4, .66),
    stroke('drop_cross', 'overhand', -1, 274, 599, 2.44, 3.89, .66, 21, 7, 1.17));
chain(kick, 'jump',
    stroke('flying_knee','knee',     -1, 207, 413, 1.96, 2.96, .62, 21, 0, .78, 637),
    stroke('scissor',    'snap',      1, 204, 401, 2.55, 2.32, .69, 12, 3, .71),
    stroke('land_cut',   'cut',      -1, 229, 418, 2.51, 1.54, .48, 13, 4, 1.01),
    stroke('rise_knee',  'knee',      1, 241, 451, 1.95, 3.13, .60, 16, 8, .83),
    stroke('crown_round','round',    -1, 307, 667, 2.38, 3.86, .46, 21, 4, 1.31));

chain(punch, 'sprint',
    stroke('drive',      'straight', -1, 224, 417, 2.65, 3.88, .70, 16, 10, 1.15, 592),
    stroke('brake_hook', 'hook',      1, 201, 363, 2.15, 3.92, .43, 14, 3, 1.24),
    stroke('split_line', 'straight', -1, 178, 328, 2.46, 3.13, .71, 12, 6, .96),
    stroke('run_shovel', 'shovel',    1, 222, 384, 2.24, 3.40, .54, 15, 4, 1.11),
    stroke('run_upper',  'uppercut', -1, 268, 591, 2.18, 4.03, .61, 22, 8, 1.25));
chain(kick, 'sprint',
    stroke('running_boot','push',    -1, 244, 446, 2.88, 2.83, .72, 17, 8, .91),
    stroke('run_cut',     'cut',      1, 213, 407, 2.46, 1.37, .48, 12, 3, .98),
    stroke('run_round',   'round',   -1, 257, 465, 2.57, 3.31, .49, 16, 5, 1.20),
    stroke('check_push',  'push',     1, 226, 429, 2.67, 2.38, .68, 13, 4, .76),
    stroke('driving_knee','knee',    -1, 269, 616, 1.97, 3.44, .61, 22, 9, .89));

// A full sprint jump rises above a standing head. The fist lands on
// descent, while the longer leg can already reach on the way up.
chain(punch, 'sprintJump',
    stroke('leap_cross', 'overhand', -1, 608, 791, 2.57, 3.52, .69, 17, 0, 1.16),
    stroke('leap_hammer','hammer',    1, 211, 375, 2.26, 3.12, .59, 14, 2, .95),
    stroke('crash_hook', 'hook',     -1, 226, 396, 2.19, 3.78, .44, 15, 5, 1.26),
    stroke('low_drive',  'straight',  1, 177, 315, 2.38, 3.04, .67, 11, 6, .86),
    stroke('vault_backfist','backfist',-1,269,590, 2.49, 4.11, .49, 22, 6, 1.32));
chain(kick, 'sprintJump',
    stroke('flying_side','side',     -1, 211, 420, 2.86, 2.82, .68, 18, 0, 1.16),
    stroke('switch_knee','knee',      1, 202, 404, 1.91, 2.89, .65, 15, 5, .76),
    stroke('heel_drop',  'heel',     -1, 296, 498, 2.31, 3.35, .59, 17, 4, 1.06),
    stroke('skip_cut',   'cut',       1, 214, 409, 2.50, 1.58, .50, 12, 3, .96),
    stroke('vault_push', 'push',     -1, 286, 632, 2.84, 3.14, .69, 21, 7, .92));

chain(punch, 'dash',
    stroke('dart_fist',  'backfist',  1, 175, 326, 2.47, 3.84, .52, 13, 5, 1.04),
    stroke('dart_body',  'straight', -1, 181, 319, 2.45, 3.12, .71, 12, 5, .89),
    stroke('dart_lift',  'uppercut',  1, 213, 368, 2.10, 3.73, .58, 15, 3, 1.13),
    stroke('dart_hook',  'hook',     -1, 229, 394, 2.25, 4.07, .41, 16, 4, 1.29),
    stroke('dart_hammer','hammer',    1, 270, 591, 2.33, 3.36, .58, 21, 6, 1.15));
chain(kick, 'dash',
    stroke('dart_round', 'round',     1, 220, 414, 2.57, 2.71, .49, 15, 4, 1.12),
    stroke('dart_snap',  'snap',     -1, 198, 386, 2.54, 2.34, .71, 12, 3, .65),
    stroke('dart_side',  'side',      1, 262, 461, 2.72, 3.13, .65, 16, 6, 1.14),
    stroke('dart_knee',  'knee',     -1, 232, 443, 1.92, 3.01, .60, 16, 8, .78),
    stroke('dart_crescent','crescent',1, 294, 642, 2.39, 3.84, .44, 21, 3, 1.24));

// A punch pressed after takeoff has already spent part of the jump
// gathering momentum. Give it a shorter windup into the same second beat.
moves.fall_cross = Object.freeze({
    ...punch.sprintJump[0], id: 'fall_cross', contact: 258, link: 436, duration: 632, turn: 1.06
});
moves.sweep = Object.freeze({ ...stroke('sweep', 'cut', -1, 292, 586, 2.70, 0.84, .40, 15, 3, 1.16, 701), kick: true, next: '' });
// The grip leads with the short limb. Its return is a wider, slower beat
// that clears space for an arrow. Append the new code after every existing move.
moves.bow_bash = Object.freeze({
    ...stroke('bow_bash', 'bash', 1, 165, 325, 2.20, 3.65, .65, 12, 8.1, 1, 475),
    entry: 'yumi', stage: 0, next: 'bow_sweep'
});
moves.bow_sweep = Object.freeze({
    ...stroke('bow_sweep', 'cut', -1, 235, 610, 2.86, 3.92, .44, 20, 3.8, 1.2, 610),
    entry: 'yumi', stage: 1, next: '', knockback: Object.freeze({ push: 16, lift: 2.8 })
});
// Alternate entries share the original hit volume, timing and next beat.
// Only the path of the limb and direction of the reaction change.
moves.bow_hook = Object.freeze({ ...moves.bow_bash, id: 'bow_hook', form: 'hook' });
moves.bow_drive = Object.freeze({ ...moves.bow_bash, id: 'bow_drive', form: 'hammer' });
moves.slip_hook = Object.freeze({ ...punch.move[0], id: 'slip_hook', form: 'hook', turn: 1.12 });
moves.slip_backfist = Object.freeze({ ...punch.move[0], id: 'slip_backfist', form: 'backfist', turn: 1.04 });
moves.roll_rise = Object.freeze({ ...punch.move[0], id: 'roll_rise', form: 'uppercut', side: -1, turn: 1.11 });
moves.pivot_heel = Object.freeze({ ...kick.stand[0], id: 'pivot_heel', form: 'round', turn: 1.04 });
export const CHAINS = Object.freeze({ punch: Object.freeze(punch), kick: Object.freeze(kick) });
export const STRIKES = Object.freeze(moves);
export const STRIKE_IDS = Object.freeze(Object.keys(STRIKES));
export const LINK_GRACE = 150;
export const ACTIVE_MS = 85;

// Only the running opener starts this clock. Three displayed frames precede
// a two-second ease-out. Neither packet cadence nor input polling uses it.
export const DRIVE_FRAMES = 3;
export const DRIVE_MS = 2000;
const DEPTH = 0.84;
export function driveRate(elapsed) {
    const left = Math.max(0, 1 - elapsed / DRIVE_MS);
    return 1 - DEPTH * left * left * left;
}

// Bound the extra wall time a link or late sample can need. Integrating
// 1 - driveRate gives a fourth power. Allow up to 50 ms per held frame.
export function driveAllowance(start, impactAt) {
    if (!Number.isFinite(impactAt)) return 0;
    const hold = DRIVE_FRAMES * 50;
    const age = Math.max(0, start - impactAt);
    const left = Math.max(0, 1 - Math.max(0, age - hold) / DRIVE_MS);
    return Math.max(0, hold - age) + DEPTH * DRIVE_MS * 0.25 * left ** 4;
}

export function getStrike(id) {
    return typeof id === 'string' && Object.hasOwn(STRIKES, id) ? STRIKES[id] : null;
}

// Drop the line of an airborne strike as the fighter rises above a target.
// Standing head shots stay high so crouching or rolling can evade them.
export function strikeHeight(m, feetY, targetY) {
    if (!m.entry || feetY <= targetY) return m.height;
    const dive = m.entry === 'jump' || m.entry === 'sprintJump' || m.entry === 'dash';
    if (!dive) return m.height;
    // The flying heel stays level with the ribs until it must angle down.
    if (m === STRIKES.flying_side) return Math.max(0.88, Math.min(m.height, 4.26 - (feetY - targetY)));
    const floor = m.kick ? (m.form === 'knee' ? 1.90 : 0.88) : 1.88;
    return Math.min(m.height, Math.max(floor, m.height - (feetY - targetY) * 0.78));
}

export function inReach(move, feet, yaw, target, height, radius) {
    const dx = target.x - feet.x, dz = target.z - feet.z;
    const y = feet.y + strikeHeight(move, feet.y, target.y) - target.y;
    const d = Math.hypot(dx, dz);
    if (y < 0 || y > height + 0.15 || d > move.reach + radius) return false;
    const forward = Math.sin(yaw) * dx + Math.cos(yaw) * dz;
    return forward >= move.arc * d;
}

export function strikeDirection(out, move, yaw) {
    const form = move.form;
    const round = form === 'hook' || form === 'round' || form === 'cut' || form === 'crescent';
    const across = move.side * (round ? -0.93 : form === 'backfist' ? 0.83 : -0.28);
    const up = form === 'bash' ? 0.32 : form === 'knee' || form === 'uppercut' ? 0.82 : form === 'shovel' ? 0.53 :
        form === 'hammer' || form === 'overhand' || form === 'heel' ? -0.76 : move === STRIKES.cross ? -0.42 : 0.08;
    const forward = Math.sqrt(1 - across * across);
    out.x = Math.sin(yaw) * forward + Math.cos(yaw) * across;
    out.y = up;
    out.z = Math.cos(yaw) * forward - Math.sin(yaw) * across;
    return out;
}
