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
    if (lane) lane[entry] = Object.freeze(beats);
}

// Guarded stance. Double level change, then drive up through the centre.
chain(punch, 'stand',
    stroke('jab',        'straight',  1, 120, 218, 2.38, 4.12, .74, 10, 6, .61, 357),
    stroke('cross',      'straight', -1, 151, 263, 2.55, 3.67, .73, 14, 8, 1.13, 420),
    stroke('hook',       'hook',      1, 183, 302, 2.12, 4.10, .39, 17, 5, 1.38, 475),
    stroke('liver_shot', 'shovel',   -1, 155, 271, 2.19, 2.94, .57, 13, 4, 1.02, 413),
    stroke('rising_fist','uppercut',  1, 211, 455, 2.09, 3.91, .61, 21, 7, 1.21, 520));
chain(kick, 'stand',
    stroke('front_snap', 'snap',      1, 153, 286, 2.68, 2.94, .72, 12, 3, .57, 432),
    stroke('rib_round',  'round',    -1, 180, 328, 2.65, 3.36, .47, 15, 5, 1.16, 473),
    stroke('low_check',  'cut',       1, 161, 300, 2.43, 1.29, .52, 12, 3, .92, 445),
    stroke('knee',       'knee',     -1, 210, 363, 1.91, 3.22, .62, 23, 9, .72, 528),
    stroke('high_heel',  'heel',      1, 237, 494, 2.26, 3.97, .56, 21, 3, 1.22, 557));

// Step off line and attack back across the opponent's path.
chain(punch, 'move',
    stroke('step_jab',   'straight',  1, 134, 238, 2.43, 3.86, .70, 10, 7, .76, 385),
    stroke('slip_cross', 'shovel',   -1, 155, 266, 2.32, 3.16, .54, 13, 5, 1.06, 413),
    stroke('turn_backfist','backfist',1, 170, 297, 2.31, 4.07, .49, 14, 4, 1.13, 444),
    stroke('walk_hook',  'hook',     -1, 181, 317, 2.20, 3.64, .44, 16, 6, 1.29, 464),
    stroke('step_over',  'overhand',  1, 217, 466, 2.40, 3.74, .65, 20, 7, 1.10, 534));
chain(kick, 'move',
    stroke('outside_low','cut',       1, 168, 311, 2.56, 1.45, .49, 12, 4, 1.05, 468),
    stroke('step_push',  'push',     -1, 190, 340, 2.75, 2.72, .71, 14, 6, .79, 496),
    stroke('lead_crescent','crescent',1, 203, 359, 2.36, 3.59, .42, 15, 4, 1.08, 516),
    stroke('inside_snap','snap',     -1, 174, 336, 2.51, 2.94, .69, 13, 3, .67, 493),
    stroke('pivot_side', 'side',      1, 235, 513, 2.83, 3.06, .66, 21, 5, 1.27, 581));

// Air entries tuck the free leg. The chain can continue through landing.
chain(punch, 'jump',
    stroke('jump_hammer','hammer',   -1, 176, 313, 2.26, 3.41, .61, 16, 0, .98, 466),
    stroke('drop_hook',  'hook',      1, 169, 301, 2.12, 3.38, .42, 13, 3, 1.10, 455),
    stroke('land_scoop', 'uppercut', -1, 197, 336, 2.14, 3.74, .57, 16, 5, 1.18, 489),
    stroke('check_jab',  'straight',  1, 138, 252, 2.37, 3.56, .73, 10, 4, .66, 406),
    stroke('drop_cross', 'overhand', -1, 228, 499, 2.44, 3.89, .66, 21, 7, 1.17, 570));
chain(kick, 'jump',
    stroke('flying_knee','knee',     -1, 172, 344, 1.96, 2.96, .62, 21, 0, .78, 530),
    stroke('scissor',    'snap',      1, 170, 334, 2.55, 2.32, .69, 12, 3, .71, 498),
    stroke('land_cut',   'cut',      -1, 191, 349, 2.51, 1.54, .48, 13, 4, 1.01, 512),
    stroke('rise_knee',  'knee',      1, 201, 376, 1.95, 3.13, .60, 16, 8, .83, 539),
    stroke('crown_round','round',    -1, 256, 556, 2.38, 3.86, .46, 21, 4, 1.31, 627));

chain(punch, 'sprint',
    stroke('drive',      'straight', -1, 195, 363, 2.65, 3.88, .70, 16, 10, 1.15, 515),
    stroke('brake_hook', 'hook',      1, 175, 316, 2.15, 3.92, .43, 14, 3, 1.24, 476),
    stroke('split_line', 'straight', -1, 155, 285, 2.46, 3.13, .71, 12, 6, .96, 445),
    stroke('run_shovel', 'shovel',    1, 193, 334, 2.24, 3.40, .54, 15, 4, 1.11, 494),
    stroke('run_upper',  'uppercut', -1, 233, 514, 2.18, 4.03, .61, 22, 8, 1.25, 588));
chain(kick, 'sprint',
    stroke('running_boot','push',    -1, 212, 388, 2.88, 2.83, .72, 17, 8, .91, 558),
    stroke('run_cut',     'cut',      1, 185, 354, 2.46, 1.37, .48, 12, 3, .98, 524),
    stroke('run_round',   'round',   -1, 223, 404, 2.57, 3.31, .49, 16, 5, 1.20, 574),
    stroke('check_push',  'push',     1, 197, 374, 2.67, 2.38, .68, 13, 4, .76, 544),
    stroke('driving_knee','knee',    -1, 234, 536, 1.97, 3.44, .61, 22, 9, .89, 610));

// A full sprint jump rises above a standing head. The fist lands on
// descent, while the longer leg can already reach on the way up.
chain(punch, 'sprintJump',
    stroke('leap_cross', 'overhand', -1, 608, 760, 2.57, 3.52, .69, 17, 0, 1.16, 914),
    stroke('leap_hammer','hammer',    1, 176, 313, 2.26, 3.12, .59, 14, 2, .95, 466),
    stroke('crash_hook', 'hook',     -1, 188, 330, 2.19, 3.78, .44, 15, 5, 1.26, 483),
    stroke('low_drive',  'straight',  1, 148, 263, 2.38, 3.04, .67, 11, 6, .86, 416),
    stroke('vault_backfist','backfist',-1, 224, 492, 2.49, 4.11, .49, 22, 6, 1.32, 562));
chain(kick, 'sprintJump',
    stroke('flying_side','side',     -1, 176, 350, 2.86, 2.82, .68, 18, 0, 1.16, 514),
    stroke('switch_knee','knee',      1, 168, 336, 1.91, 2.89, .65, 15, 5, .76, 500),
    stroke('heel_drop',  'heel',     -1, 247, 415, 2.31, 3.35, .59, 17, 4, 1.06, 579),
    stroke('skip_cut',   'cut',       1, 178, 340, 2.50, 1.58, .50, 12, 3, .96, 504),
    stroke('vault_push', 'push',     -1, 238, 526, 2.84, 3.14, .69, 21, 7, .92, 597));

chain(punch, 'dash',
    stroke('dart_fist',  'backfist',  1, 146, 272, 2.47, 3.84, .52, 13, 5, 1.04, 425),
    stroke('dart_body',  'straight', -1, 151, 266, 2.45, 3.12, .71, 12, 5, .89, 419),
    stroke('dart_lift',  'uppercut',  1, 178, 307, 2.10, 3.73, .58, 15, 3, 1.13, 460),
    stroke('dart_hook',  'hook',     -1, 191, 329, 2.25, 4.07, .41, 16, 4, 1.29, 482),
    stroke('dart_hammer','hammer',    1, 225, 493, 2.33, 3.36, .58, 21, 6, 1.15, 563));
chain(kick, 'dash',
    stroke('dart_round', 'round',     1, 183, 345, 2.57, 2.71, .49, 15, 4, 1.12, 508),
    stroke('dart_snap',  'snap',     -1, 178, 322, 2.54, 2.34, .71, 12, 3, .65, 485),
    stroke('dart_side',  'side',      1, 218, 384, 2.72, 3.13, .65, 16, 6, 1.14, 547),
    stroke('dart_knee',  'knee',     -1, 193, 369, 1.92, 3.01, .60, 16, 8, .78, 532),
    stroke('dart_crescent','butterfly',1, 296, 535, 2.39, 3.84, .44, 21, 3, 1.24, 606));

// A punch pressed after takeoff has already spent part of the jump
// gathering momentum. Give it a shorter windup into the same second beat.
moves.fall_cross = Object.freeze({
    ...punch.sprintJump[0], id: 'fall_cross', contact: 215, link: 363, duration: 527, turn: 1.06
});
moves.sweep = Object.freeze({ ...stroke('sweep', 'cut', -1, 240, 482, 2.70, 0.84, .40, 15, 3, 1.16, 578), kick: true, next: '' });
// The grip leads with the short limb. Its return is a wider, slower beat
// that clears space for an arrow. Append the new code after every existing move.
moves.bow_bash = Object.freeze({
    ...stroke('bow_bash', 'bash', 1, 145, 282, 2.20, 3.65, .65, 12, 9.1, 1, 414),
    entry: 'yumi', stage: 0, next: 'bow_sweep'
});
moves.bow_sweep = Object.freeze({
    ...stroke('bow_sweep', 'cut', -1, 196, 510, 2.86, 3.92, .44, 20, 5.6, 1.2, 510),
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
// Keep the original low, knee and axe finish available from a crouch.
// Append the high line here so every existing network code stays stable.
export const LOW_LINE = kick.stand;
moves.hook_kick = Object.freeze({
    ...moves.low_check, id: 'hook_kick', form: 'hook_kick', height: 3.56, reach: 2.65,
    turn: 1.19, contact: 201, link: 362, duration: 515, next: 'spin_heel'
});
moves.spin_heel = Object.freeze({
    ...moves.knee, id: 'spin_heel', form: 'spin_heel', height: 3.64, reach: 2.78,
    step: 5, turn: 1.22, arc: 0.46, contact: 284, link: 458, duration: 617, next: 'tornado'
});
moves.tornado = Object.freeze({
    ...moves.high_heel, id: 'tornado', form: 'tornado', height: 3.96, reach: 2.62,
    step: 6, turn: 1.29, arc: 0.44, contact: 329, link: 537, duration: 627
});
moves.rib_round = Object.freeze({ ...moves.rib_round, next: 'hook_kick' });
kick.stand = Object.freeze([moves.front_snap, moves.rib_round, moves.hook_kick, moves.spin_heel, moves.tornado]);

// Append-only wire order. The returning blade has its own swept volume,
// never the melee cone. Each link plants before the cutting edge arrives.
chain(null, 'scythe',
    { ...stroke('reap', 'cut', -1, 268, 440, 4.25, 3.25, .30, 16, 9.6, 1, 684),
      feel: feel(36, 112, .27), jolt: .43 },
    { ...stroke('reap_back', 'cut', 1, 254, 424, 4.02, 3.65, .38, 18, 7.6, 1, 678),
      feel: feel(26, 76, .19), jolt: .32, knockback: Object.freeze({ push: 5, lift: 1.55 }) },
    { ...stroke('reap_slam', 'hammer', -1, 422, 876, 4.55, 2.78, .83, 30, 10.8, 1, 876),
      feel: feel(70, 278, .57), jolt: .93, knockback: Object.freeze({ push: 18, lift: 7 }) });
// Pose, collision, dodging and the two referees share the same clock.
export const CAST_RELEASE = 560;
export const CAST_TURN = CAST_RELEASE + 800;
export const CAST_CATCH = CAST_TURN + 680;
const settled = CAST_CATCH + 320;
chain(null, 'scythe',
    { ...stroke('reap_throw', 'orbit', -1, CAST_RELEASE, settled, 22, 4.13, 1, 14, 6, 1, settled),
      feel: feel(22, 62, .16), jolt: .25 });
// Append after the cast so existing compact pose codes stay stable.
chain(null, 'scythe',
    { ...stroke('reap_dive', 'dive', -1, 340, 856, 4.46, 3.12, .71, 26, 8, 1, 856),
      feel: feel(60, 240, .51), jolt: .84, knockback: Object.freeze({ push: 15, lift: 5.6 }) });

export function heelPull(form) {
    return form === 'hook_kick' || form === 'spin_heel';
}

export function roundKick(form) {
    return form === 'round' || form === 'cut' || form === 'crescent' || heelPull(form) ||
        form === 'tornado' || form === 'butterfly';
}

export const CHAINS = Object.freeze({ punch: Object.freeze(punch), kick: Object.freeze(kick) });
export const STRIKES = Object.freeze(moves);
export const STRIKE_IDS = Object.freeze(Object.keys(STRIKES));
export const LINK_GRACE = 150;
export const ACTIVE_MS = 85;

// Only the grounded chain accelerates on repeated presses. A dive can
// stretch its windup, but never hit earlier than the 1x clock.
export const REAP_SLOW = .86;
export const REAP_FAST = 1.36;
export const DIVE_GATHER = .32;
export function isReap(move) {
    return move?.entry === 'scythe' && move !== STRIKES.reap_throw && move !== STRIKES.reap_dive;
}

// Hit stop and recovery use wall time on both clients. The same curve
// bounds late packets without opening an earlier attack window.
function feel(hold, release, depth) {
    return Object.freeze({ hold, release, depth });
}
const light = feel(25, 0, 0);
const boot = feel(40, 100, 0.32);
const heavy = feel(55, 180, 0.49);
const flying = feel(65, 350, 0.64);
const critical = feel(75, 450, 0.70);
const knockout = feel(100, 1200, 0.81);

export function strikeFeel(move, impact, ko) {
    if (!move || impact?.blocked || impact?.defended) return null;
    if (ko) return knockout;
    if (impact?.critical) return critical;
    if (move.feel && (!impact?.broken || move.feel.hold >= heavy.hold)) return move.feel;
    if (move.launch && move.entry === 'sprintJump') return flying;
    if (move.launch || move.damage >= 20 || impact?.broken) return heavy;
    return move.kick ? boot : light;
}

export function driveAllowance(start, impactAt, profile) {
    if (!profile || !Number.isFinite(impactAt)) return 0;
    const age = Math.max(0, start - impactAt);
    const { hold, release, depth } = profile;
    const left = release ? Math.max(0, 1 - Math.max(0, age - hold) / release) : 0;
    return Math.max(0, hold - age) + depth * release * 0.25 * left ** 4;
}

export function getStrike(id) {
    return typeof id === 'string' && Object.hasOwn(STRIKES, id) ? STRIKES[id] : null;
}

// Drop the line of an airborne strike as the fighter rises above a target.
// Standing head shots stay high so crouching or rolling can evade them.
export function strikeHeight(m, feetY, targetY) {
    if (!m.entry || feetY <= targetY) return m.height;
    if (m === STRIKES.reap_dive) return Math.max(1.14, m.height - (feetY - targetY) * .72);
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
    const round = form === 'hook' || roundKick(form);
    const heel = heelPull(form);
    const across = move.side * (heel ? 0.93 : round ? -0.93 : form === 'backfist' ? 0.83 :
        move === STRIKES.reap_slam ? -.06 : -.28);
    const up = move === STRIKES.reap_dive ? -.88 : move === STRIKES.reap_back ? .49 : move === STRIKES.reap ? -.18 :
        form === 'bash' ? 0.32 : form === 'knee' || form === 'uppercut' ? 0.82 : form === 'shovel' ? 0.53 :
        form === 'hammer' || form === 'overhand' || form === 'heel' ? -0.76 : move === STRIKES.cross ? -0.42 : 0.08;
    const forward = Math.sqrt(1 - across * across);
    out.x = Math.sin(yaw) * forward + Math.cos(yaw) * across;
    out.y = up;
    out.z = Math.cos(yaw) * forward - Math.sin(yaw) * across;
    return out;
}
