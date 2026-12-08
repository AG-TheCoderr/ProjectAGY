/**
 * SwordTrailMath.js
 * -----------------------------------------------------------------------------
 * Allocation-free math helpers for the sword trail system.
 *
 * EVERY function writes its result into a caller-provided `out` object/array.
 * None of these functions allocate. They are safe to call from the per-frame
 * hot path (60-120 Hz) without triggering garbage collection.
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

/** Linear interpolation between two scalars. */
export function lerp(a, b, t) {
    return a + (b - a) * t;
}

/** Clamp a scalar into [min, max]. */
export function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

/** Clamp a scalar into [0, 1]. */
export function saturate(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/** Clamp a scalar into [0, 1] returning a clamped value that cannot be NaN. */
export function saturateSafe(v) {
    if (!Number.isFinite(v)) return 0;
    return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/**
 * GLSL-compatible smoothstep for scalars.
 * Requires edge0 < edge1 (validated by the config layer).
 */
export function smoothstep(edge0, edge1, x) {
    const t = saturate((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
}

/**
 * Frame-rate independent exponential damping.
 * `rate` is the approximate reciprocal time-constant (higher = snappier).
 * Returns the damped value. Stable for any dt (including large hitches).
 */
export function damp(current, target, rate, dt) {
    if (rate <= 0 || dt <= 0) return current;
    const t = 1 - Math.exp(-rate * dt);
    return current + (target - current) * t;
}

/** Convert degrees to radians. */
export function degToRad(d) {
    return d * 0.017453292519943295;
}

/** Convert radians to degrees. */
export function radToDeg(r) {
    return r * 57.29577951308232;
}

/**
 * Angle (radians) between two direction vectors given as flat components.
 * Uses the numerically safe acos(clamp(dot)) form.
 */
export function angleBetween(ax, ay, az, bx, by, bz) {
    const d = ax * bx + ay * by + az * bz;
    // Inputs are expected to be near-unit length; clamp guards float error.
    const c = clamp(d, -1, 1);
    return Math.acos(c);
}

/**
 * Normalize a vector given as flat components.
 * Writes into out {x, y, z, length} (a preallocated object or a stable struct).
 * If the vector length is below `eps`, out keeps the previous direction
 * (fallback) and `out.length` is set to 0 so callers can detect degeneracy.
 */
export function normalizeInto(x, y, z, out, eps = 1e-6) {
    const len = Math.sqrt(x * x + y * y + z * z);
    if (len < eps || !Number.isFinite(len)) {
        out.length = 0;
        return out;
    }
    out.x = x / len;
    out.y = y / len;
    out.z = z / len;
    out.length = len;
    return out;
}

/** True when all three components are finite (guards NaN/Infinity from GPU-bound data). */
export function isFinite3(x, y, z) {
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
}

/**
 * Build an arbitrary unit vector orthogonal to `d` (d must be unit length).
 * Writes into out {x, y, z}. Used when no previous valid ribbon frame exists.
 */
export function anyOrthogonal(dx, dy, dz, out) {
    // Pick the smallest component axis for numerical stability.
    const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
    let ux = 0, uy = 0, uz = 0;
    if (ax <= ay && ax <= az) { ux = 1; }
    else if (ay <= az) { uy = 1; }
    else { uz = 1; }
    // out = normalize(cross(u, d))
    const cx = uy * dz - uz * dy;
    const cy = uz * dx - ux * dz;
    const cz = ux * dy - uy * dx;
    return normalizeInto(cx, cy, cz, out);
}

/**
 * Cheap deterministic 32-bit hash → [0,1). Used for per-attack seeds and
 * CPU-side diagnostics (the GPU uses its own GLSL hash).
 */
export function hash01(n) {
    let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
    x ^= x >>> 13;
    x = Math.imul(x, 0xc2b2ae35);
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
}
