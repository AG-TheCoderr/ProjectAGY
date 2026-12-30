// Shared by the WebSocket referee and a private duel host. Only a confirmed
// contact spends guard pressure. No client can supply damage or a critical roll.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const BRACE_MS = 335;
export const BREAK_MS = 820;
const PRESSURE_GRACE = 620;
const HEAVY_CUTS = new Set(['ground_4', 'sprint_2', 'sprint_3', 'slide_1', 'slide_2', 'turn_l', 'turn_r', 'stance_draw', 'air_3', 'air_rush']);
export const swordDamage = move => HEAVY_CUTS.has(move) ? 32 : 25;

export function resetDefense(p) {
    p.lastGuardHit = p.exposedUntil = p.openUntil = -Infinity;
    p.strain = p.exposure = 0;
    p.braced = false;
    p.cut = '';
    p.bladeReady = false;
    p.quietAt = Infinity;
}

export function observeDefense(p, state, now, dx, dz, dt) {
    const loc = state.locomotion;
    // Also measure accepted travel. Disabling a sprint flag cannot turn
    // fast travel into a passive block. Ignore tiny pose corrections.
    const distance = Math.hypot(dx, dz);
    const fast = loc?.isSprinting || distance > Math.max(0.26, 13 * dt);
    const committed = p.isSwinging || !!p.strike || !!state.bowHeld || !!p.pressure ||
        (p.hasSword && !!state.tpMove && state.tpPhase > 0 && state.tpPhase < 3);
    const air = !p.isGrounded || !!loc?.isDashing3D || now < p.dashBoostUntil;
    const risk = (committed ? 2 : 0) + (fast ? 1 : 0) + (air ? 2 : 0) + (loc?.isSliding ? 1 : 0);
    if (risk) {
        p.exposure = risk;
        p.exposedUntil = now + 115;
    }
    // Neither a missing stream nor one idle packet can grant a brace.
    if (risk || p.stepUntil > now || now < p.openUntil || distance > Math.max(0.08, 2.4 * dt)) {
        p.quietAt = Infinity;
    } else if (!Number.isFinite(p.quietAt) || dt > 0.25) p.quietAt = now;
    p.braced = now - p.quietAt >= BRACE_MS;
    p.cut = p.isSwinging ? state.tpMove || '' : '';
}

// In the rig's frame +X is left, +Z is forwards. Preserve the point in
// that frame so interpolating an opponent cannot move a hit to the other side.
export function locateImpact(pos, yaw, height, point) {
    const x = point.x - pos.x, z = point.z - pos.z;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const lateral = clamp(x * cos - z * sin, -1.2, 1.2);
    const depth = clamp(x * sin + z * cos, -1.2, 1.2);
    const y = clamp((point.y - pos.y) * 5 / height, 0, 5);
    const side = lateral < 0 ? -1 : 1;
    const outside = Math.abs(lateral);
    const zone = y < 1.24 ? 'shin' : y < 2.32 ? 'thigh' : y < 2.93 ? 'hip' :
        y >= 4.32 && outside < 0.48 ? 'head' :
        outside >= 0.39 && y >= 3.68 ? 'shoulder' :
        outside >= 0.58 ? 'arm' : y < 3.54 ? 'ribs' : 'chest';
    return { zone, side, lateral, depth, y };
}

// Resolve only AFTER a miss, dodge, clash or parry has been ruled out.
// A quiet stance absorbs a fraction. A deliberate matching guard stops
// melee completely, but both can be broken by sustained pressure.
export function resolveImpact(t, now, point, feet, height, dir, base, heavy, move = null, arrow = false, intercepted = false) {
    const hit = locateImpact(feet, t.yaw, height, point);
    const front = dir.x * Math.sin(t.yaw) + dir.z * Math.cos(t.yaw) < -0.38;
    const low = hit.zone === 'shin';
    const open = now < t.openUntil;
    const recent = Math.abs(t.lastStateTime - now) <= 320;
    const cover = !arrow && !!(t.isGuarding || (t.cover && (!low || t.crouch >= 0.2)));
    const ready = intercepted || (!open && recent && front && (cover || (t.braced && !low)));
    if (ready && !intercepted) {
        const recovery = Math.max(0, now - t.lastGuardHit - PRESSURE_GRACE) / 850;
        t.strain = Math.max(0, t.strain - recovery) + (heavy ? 0.52 : base >= 15 ? 0.40 : 0.34);
        t.lastGuardHit = now;
    }
    hit.broken = ready && !intercepted && t.strain >= 1;
    if (hit.broken) {
        t.openUntil = now + BREAK_MS;
        t.strain = 0;
        t.quietAt = Infinity;
        t.braced = t.cover = t.isGuarding = false;
    }
    hit.defended = ready && !hit.broken;
    hit.blocked = intercepted || (hit.defended && cover);
    // A clean hit interrupts the quiet stance. A successful defense
    // remains in place until its accumulated pressure breaks through.
    if (!ready) {
        t.braced = false;
        t.quietAt = Infinity;
    }
    const risk = recent && now <= t.exposedUntil ? t.exposure : 0;
    const vulnerable = hit.zone === 'head' || hit.zone === 'chest' || hit.zone === 'ribs';
    hit.critical = !ready && (risk >= 3 || (risk >= 2 && vulnerable) || (risk > 0 && hit.zone === 'head'));
    const scale = hit.blocked ? 0 : hit.defended ? (arrow ? 0.72 : 0.42) :
        hit.broken ? 1.12 : hit.critical ? (hit.zone === 'head' ? 1.5 : 1.32) : 1;
    hit.damage = Math.min(35, Math.round(base * scale));

    const launch = move?.knockback || move?.launch;
    const finish = move && heavy && !move.next;
    const drive = launch ? launch.push : arrow ? (4 + base * 0.21) :
        move ? (finish ? 14 : heavy ? 8 : 5.5) : heavy ? 15 : 10;
    hit.thrown = !hit.defended && !!(move?.launch || finish || hit.broken ||
        (hit.critical && (heavy || risk >= 3)));
    hit.push = hit.blocked ? 0 : hit.defended ? 2.6 :
        Math.min(22, Math.max(hit.thrown ? 14 : 0, drive * (hit.critical ? 1.3 : 1)));
    hit.lift = hit.defended ? 0 : hit.thrown ? (low ? 3.2 : Math.max(6.4, launch?.lift || 0)) :
        launch?.lift || (heavy && !arrow ? 2.6 : 0);
    return hit;
}
