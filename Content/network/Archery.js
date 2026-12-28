// Shared by the local projectile pool and WebSocket referee.
// Distances use the same scaled world units as the character capsule.
export const HOLD_MS = 160;
export const DRAW_MS = 790;
export const RECOVERY_MS = 360;
export const FLIGHT_SECONDS = 2.2;
export const GRAVITY = 41;
const SIGHT_RANGE = 40;

export function drawPower(heldMs) {
    return Math.min(1, Math.max(0, (heldMs - HOLD_MS) / DRAW_MS));
}

export function arrowSpeed(power) {
    return 53 + 82 * power + 10 * power * power;
}

// Zero the sight at full draw out to SIGHT_RANGE. Beyond that distance
// the launch angle stops rising and the archer has to allow for drop.
// Only elevation changes. The point is always on the camera centre ray.
export function sightDirection(out, origin, target, power) {
    const dx = target.x - origin.x, dy = target.y - origin.y, dz = target.z - origin.z;
    const distanceSq = dx * dx + dy * dy + dz * dz;
    const speed = arrowSpeed(power);
    // For a gravity offset h, flight time squared is |target + h - origin|² / speed².
    // Use the smaller root. Fade the compensation with draw strength.
    const scale = SIGHT_RANGE / Math.max(SIGHT_RANGE, Math.sqrt(distanceSq));
    const k = (0.5 * GRAVITY * power * power * scale) / (speed * speed);
    const a = 1 - 2 * k * dy;
    const lift = (2 * k * distanceSq) / (a + Math.sqrt(a * a - 4 * k * k * distanceSq));
    const inv = 1 / (Math.hypot(dx, dy + lift, dz) || 1);
    out.x = dx * inv;
    out.y = (dy + lift) * inv;
    out.z = dz * inv;
    return out;
}

export function arrowDamage(power) {
    return 9 + Math.round(25 * power);
}

export function flightPoint(out, origin, dir, speed, seconds) {
    const d = speed * seconds;
    out.x = origin.x + dir.x * d;
    out.y = origin.y + dir.y * d - GRAVITY * seconds * seconds * 0.5;
    out.z = origin.z + dir.z * d;
    return out;
}

// First contact on a finite segment with an upright capsule, including the caps.
// Use the same query for reticle convergence, fast moving arrows and PvP hits.
export function capsuleFraction(start, end, feet, height = 5, radius = 0.86) {
    const x = start.x - feet.x,
        y = start.y - feet.y,
        z = start.z - feet.z;
    const dx = end.x - start.x,
        dy = end.y - start.y,
        dz = end.z - start.z;
    const top = height - radius;
    const a = dx * dx + dz * dz,
        b = x * dx + z * dz;
    const c = x * x + z * z - radius * radius;
    const gap = y - Math.max(radius, Math.min(top, y));
    if (c + gap * gap <= 0) return 0;
    let nearest = Infinity;
    const disc = b * b - a * c;
    if (a > 1e-10 && disc >= 0) {
        const t = (-b - Math.sqrt(disc)) / a;
        const atY = y + t * dy;
        if (t >= 0 && t <= 1 && atY >= radius && atY <= top) nearest = t;
    }
    const lenSq = a + dy * dy;
    if (lenSq > 1e-10) {
        for (let i = 0; i < 2; i++) {
            const h = y - (i ? top : radius);
            const f = b + h * dy;
            const d = f * f - lenSq * (c + h * h);
            if (d < 0) continue;
            const t = (-f - Math.sqrt(d)) / lenSq;
            if (t >= 0 && t <= 1 && t < nearest) nearest = t;
        }
    }
    return nearest;
}

export function validArrow(shot) {
    const p = shot?.origin,
        v = shot?.dir;
    return !!(
        p &&
        v &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        Number.isFinite(p.z) &&
        Number.isFinite(v.x) &&
        Number.isFinite(v.y) &&
        Number.isFinite(v.z) &&
        Math.abs(Math.hypot(v.x, v.y, v.z) - 1) < 0.005 &&
        Number.isFinite(shot.power) &&
        shot.power >= 0 &&
        shot.power <= 1 &&
        Number.isFinite(shot.duration) &&
        shot.duration > 0 &&
        shot.duration <= FLIGHT_SECONDS &&
        Number.isSafeInteger(shot.seq) &&
        shot.seq > 0
    );
}
