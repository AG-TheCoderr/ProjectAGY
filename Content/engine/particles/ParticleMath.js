/**
 * ParticleMath.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Dependency-free math kernel for the particle engine.
 *
 * Design rules:
 *   • ZERO allocations in hot paths. Every function that returns a vector
 *     writes into a caller-supplied `out` object/array.
 *   • Works with any "vec3-like": THREE.Vector3, {x,y,z}, or [x,y,z].
 *   • Deterministic seeded RNG so effects can be replayed/recorded.
 *
 * @module particle/ParticleMath
 */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const TAU = Math.PI * 2;
export const EPSILON = 1e-6;

/* -------------------------------------------------------------------------- */
/* Seeded RNG (mulberry32) — 1 function call, no allocation, good distribution */
/* -------------------------------------------------------------------------- */

export class RNG {
    /** @param {number} [seed] */
    constructor(seed = 0x9e3779b9) {
        this.seed = seed >>> 0;
        this._s = this.seed;
    }

    reset(seed = this.seed) {
        this.seed = seed >>> 0;
        this._s = this.seed;
        return this;
    }

    /** @returns {number} float in [0,1) */
    next() {
        this._s = (this._s + 0x6d2b79f5) >>> 0;
        let t = this._s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    /** @returns {number} float in [-1,1) */
    signed() {
        return this.next() * 2 - 1;
    }

    /** @returns {number} float in [min,max) */
    range(min, max) {
        return min + (max - min) * this.next();
    }

    /**
     * Resolves a "randomizable" value: a number, a [min,max] pair, or an
     * object with `.min` / `.max`. Used by every emitter start-* property so
     * presets can be written naturally.
     * @param {number|number[]|{min:number,max:number}} spec
     * @returns {number}
     */
    spec(spec) {
        // Unwrap "callable property" scalars (see ParticleAccessor.js).
        if (typeof spec === 'function' && spec.value !== undefined) spec = spec.value;
        if (typeof spec === 'number') return spec;
        if (Array.isArray(spec)) return this.range(spec[0], spec[1]);
        if (spec && typeof spec === 'object') return this.range(spec.min, spec.max);
        return 0;
    }

    /** Uniform point inside a unit sphere (rejection-free, trig based). */
    inUnitSphere(out) {
        const u = this.next();
        const v = this.next();
        const theta = TAU * u;
        const phi = Math.acos(2 * v - 1);
        const r = Math.cbrt(this.next());
        const sp = Math.sin(phi);
        out.x = r * sp * Math.cos(theta);
        out.y = r * sp * Math.sin(theta);
        out.z = r * Math.cos(phi);
        return out;
    }

    /** Uniform point on a unit sphere surface. */
    onUnitSphere(out) {
        const u = this.next();
        const v = this.next();
        const theta = TAU * u;
        const phi = Math.acos(2 * v - 1);
        const sp = Math.sin(phi);
        out.x = sp * Math.cos(theta);
        out.y = sp * Math.sin(theta);
        out.z = Math.cos(phi);
        return out;
    }

    /** Uniform point inside a unit disc on the XZ plane. */
    inUnitDisc(out) {
        const a = TAU * this.next();
        const r = Math.sqrt(this.next());
        out.x = Math.cos(a) * r;
        out.y = 0;
        out.z = Math.sin(a) * r;
        return out;
    }

    /** Uniform point on a unit ring (XZ plane). */
    onUnitRing(out) {
        const a = TAU * this.next();
        out.x = Math.cos(a);
        out.y = 0;
        out.z = Math.sin(a);
        return out;
    }
}

/* -------------------------------------------------------------------------- */
/* Vec3 helpers — accept {x,y,z} or [x,y,z], always write into `out`          */
/* -------------------------------------------------------------------------- */

/** Scratch vectors — module-private, reused by the engine. Never leak these. */
export const _v0 = { x: 0, y: 0, z: 0 };
export const _v1 = { x: 0, y: 0, z: 0 };
export const _v2 = { x: 0, y: 0, z: 0 };
export const _v3 = { x: 0, y: 0, z: 0 };

export function vRead(v, out) {
    if (Array.isArray(v)) { out.x = v[0]; out.y = v[1]; out.z = v[2]; }
    else { out.x = v.x; out.y = v.y; out.z = v.z; }
    return out;
}

export function vSet(out, x, y, z) { out.x = x; out.y = y; out.z = z; return out; }
export function vCopy(out, a) { return vRead(a, out); }
export function vAdd(out, a, b) { out.x = a.x + b.x; out.y = a.y + b.y; out.z = a.z + b.z; return out; }
export function vSub(out, a, b) { out.x = a.x - b.x; out.y = a.y - b.y; out.z = a.z - b.z; return out; }
export function vScale(out, a, s) { out.x = a.x * s; out.y = a.y * s; out.z = a.z * s; return out; }
export function vDot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
export function vLen(a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }
export function vLenSq(a) { return a.x * a.x + a.y * a.y + a.z * a.z; }

export function vNormalize(out, a) {
    const l = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    if (l > EPSILON) { out.x = a.x / l; out.y = a.y / l; out.z = a.z / l; }
    else { out.x = 0; out.y = 0; out.z = 1; }
    return out;
}

export function vCross(out, a, b) {
    const ax = a.x, ay = a.y, az = a.z, bx = b.x, by = b.y, bz = b.z;
    out.x = ay * bz - az * by;
    out.y = az * bx - ax * bz;
    out.z = ax * by - ay * bx;
    return out;
}

export function vLerp(out, a, b, t) {
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.z = a.z + (b.z - a.z) * t;
    return out;
}

export function vDistance(a, b) {
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Build an orthonormal basis where +Z (or the supplied `forward`) is `dir`.
 * Used by cone / directional emission. Allocation-free.
 * @param {{x:number,y:number,z:number}} dir  normalized direction
 * @param {{x:number,y:number,z:number}} right out
 * @param {{x:number,y:number,z:number}} up    out
 */
export function basisFromDirection(dir, right, up) {
    // Pick the axis least aligned with dir to avoid degenerate cross products.
    const ax = Math.abs(dir.x), ay = Math.abs(dir.y), az = Math.abs(dir.z);
    let hx, hy, hz;
    if (ax <= ay && ax <= az) { hx = 1; hy = 0; hz = 0; }
    else if (ay <= az) { hx = 0; hy = 1; hz = 0; }
    else { hx = 0; hy = 0; hz = 1; }
    // right = normalize(cross(helper, dir))
    let rx = hy * dir.z - hz * dir.y;
    let ry = hz * dir.x - hx * dir.z;
    let rz = hx * dir.y - hy * dir.x;
    let l = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (l < EPSILON) { rx = 1; ry = 0; rz = 0; l = 1; }
    right.x = rx / l; right.y = ry / l; right.z = rz / l;
    // up = cross(dir, right)
    up.x = dir.y * right.z - dir.z * right.y;
    up.y = dir.z * right.x - dir.x * right.z;
    up.z = dir.x * right.y - dir.y * right.x;
    return right;
}

/* -------------------------------------------------------------------------- */
/* Color                                                                       */
/* -------------------------------------------------------------------------- */

const _hexCache = new Map();

/**
 * Parse `#rgb`, `#rrggbb`, `0xrrggbb`, `'rgb(r,g,b)'`, or `[r,g,b]` (0..1 or
 * 0..255 auto-detected) into normalized {r,g,b}. Cached — no per-call alloc
 * for string inputs after the first parse.
 */
export function parseColor(input, out) {
    if (typeof input === 'number') {
        out.r = ((input >> 16) & 255) / 255;
        out.g = ((input >> 8) & 255) / 255;
        out.b = (input & 255) / 255;
        return out;
    }
    if (Array.isArray(input)) {
        const max = input[0] > 1 || input[1] > 1 || input[2] > 1 ? 255 : 1;
        out.r = input[0] / max; out.g = input[1] / max; out.b = input[2] / max;
        return out;
    }
    if (input && typeof input === 'object' && 'r' in input) {
        // THREE.Color stores 0..1 already; a plain {r,g,b} 0..255 is normalised.
        const max = input.r > 1 || input.g > 1 || input.b > 1 ? 255 : 1;
        out.r = input.r / max; out.g = input.g / max; out.b = input.b / max;
        return out;
    }
    if (typeof input !== 'string') { out.r = out.g = out.b = 1; return out; }

    const cached = _hexCache.get(input);
    if (cached) { out.r = cached.r; out.g = cached.g; out.b = cached.b; return out; }

    let r = 1, g = 1, b = 1;
    let s = input.trim().toLowerCase();
    if (s[0] === '#') s = s.slice(1);
    if (s.length === 3) {
        r = parseInt(s[0] + s[0], 16) / 255;
        g = parseInt(s[1] + s[1], 16) / 255;
        b = parseInt(s[2] + s[2], 16) / 255;
    } else if (s.length === 6 || s.length === 8) {
        r = parseInt(s.slice(0, 2), 16) / 255;
        g = parseInt(s.slice(2, 4), 16) / 255;
        b = parseInt(s.slice(4, 6), 16) / 255;
    } else if (s.startsWith('rgb')) {
        const m = s.match(/-?\d*\.?\d+/g);
        if (m && m.length >= 3) {
            const max = +m[0] > 1 || +m[1] > 1 || +m[2] > 1 ? 255 : 1;
            r = +m[0] / max; g = +m[1] / max; b = +m[2] / max;
        }
    } else {
        const n = parseInt(s, 16);
        if (!Number.isNaN(n)) { r = ((n >> 16) & 255) / 255; g = ((n >> 8) & 255) / 255; b = (n & 255) / 255; }
    }
    out.r = r; out.g = g; out.b = b;
    if (_hexCache.size < 512) _hexCache.set(input, { r, g, b });
    return out;
}

/** HSV -> RGB written into out (h in [0,1]). */
export function hsvToRgb(h, s, v, out) {
    h = h - Math.floor(h);
    const i = Math.floor(h * 6);
    const f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    switch (i % 6) {
        case 0: out.r = v; out.g = t; out.b = p; break;
        case 1: out.r = q; out.g = v; out.b = p; break;
        case 2: out.r = p; out.g = v; out.b = t; break;
        case 3: out.r = p; out.g = q; out.b = v; break;
        case 4: out.r = t; out.g = p; out.b = v; break;
        default: out.r = v; out.g = p; out.b = q; break;
    }
    return out;
}

/* -------------------------------------------------------------------------- */
/* Curve1D — evenly or explicitly spaced scalar control points                 */
/* -------------------------------------------------------------------------- */

/**
 * A 1-D animation curve. Accepts:
 *   • number                        → constant
 *   • [a, b, c, ...]                → evenly spaced control points
 *   • { times:[...], values:[...] } → explicit keyframes
 *
 * Evaluation is branch-light and allocation-free; results are cached in a
 * baked 64-entry LUT when `bake()` is called (done automatically by emitters).
 */
export class Curve1D {
    constructor(times, values) {
        this.times = times || [0, 1];
        this.values = values || [1, 1];
        this.lut = null;
        this.min = 0;
        this.max = 1;
    }

    static from(spec) {
        if (spec instanceof Curve1D) return spec;
        if (typeof spec === 'number') return new Curve1D([0, 1], [spec, spec]);
        if (Array.isArray(spec)) {
            const n = Math.max(2, spec.length);
            const times = new Array(n);
            for (let i = 0; i < n; i++) times[i] = n === 1 ? 0 : i / (n - 1);
            return new Curve1D(times, spec.slice());
        }
        if (spec && spec.times && spec.values) return new Curve1D(spec.times.slice(), spec.values.slice());
        return new Curve1D([0, 1], [1, 1]);
    }

    /** Raw (unbaked) evaluation. t is clamped to [0,1]. */
    evalRaw(t) {
        const times = this.times, values = this.values, n = times.length;
        if (n === 1) return values[0];
        if (t <= times[0]) return values[0];
        if (t >= times[n - 1]) return values[n - 1];
        // Linear scan is fine: control-point counts are tiny (2-8).
        let i = 1;
        while (i < n - 1 && times[i] < t) i++;
        const t0 = times[i - 1], t1 = times[i];
        const span = t1 - t0;
        const k = span > EPSILON ? (t - t0) / span : 0;
        // Smoothstep interpolation gives nicer-looking falloffs than linear.
        const ks = k * k * (3 - 2 * k);
        return values[i - 1] + (values[i] - values[i - 1]) * ks;
    }

    /** Bake into a 64-entry LUT so the per-particle loop is a single lookup. */
    bake(size = 64) {
        if (this.lut && this.lut.length === size) return this;
        this.lut = new Float32Array(size);
        let min = Infinity, max = -Infinity;
        for (let i = 0; i < size; i++) {
            const v = this.evalRaw(i / (size - 1));
            this.lut[i] = v;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        this.min = min; this.max = max;
        return this;
    }

    /** LUT evaluation — the hot-path entry point. */
    eval(t) {
        if (!this.lut) return this.evalRaw(t);
        const lut = this.lut;
        const n = lut.length - 1;
        let f = t * n;
        if (f <= 0) return lut[0];
        if (f >= n) return lut[n];
        const i = f | 0;
        const k = f - i;
        return lut[i] + (lut[i + 1] - lut[i]) * k;
    }
}

/* -------------------------------------------------------------------------- */
/* Gradient — color-over-life                                                  */
/* -------------------------------------------------------------------------- */

export class Gradient {
    /**
     * @param {Float32Array} times
     * @param {Float32Array} rgb  length = times.length * 3, normalized 0..1
     */
    constructor(times, rgb) {
        this.times = times;
        this.rgb = rgb;
        this.lut = null;
    }

    static from(spec) {
        if (spec instanceof Gradient) return spec;
        if (spec == null) return Gradient.solid(1, 1, 1);
        let entries = Array.isArray(spec) ? spec : [spec];
        if (entries.length && entries[0] && entries[0].time !== undefined) {
            // [{time:0, color:'#fff'}, ...]
            const times = new Float32Array(entries.length);
            const rgb = new Float32Array(entries.length * 3);
            const c = { r: 1, g: 1, b: 1 };
            for (let i = 0; i < entries.length; i++) {
                times[i] = entries[i].time;
                parseColor(entries[i].color, c);
                rgb[i * 3] = c.r; rgb[i * 3 + 1] = c.g; rgb[i * 3 + 2] = c.b;
            }
            return new Gradient(times, rgb);
        }
        const times = new Float32Array(entries.length);
        const rgb = new Float32Array(entries.length * 3);
        const c = { r: 1, g: 1, b: 1 };
        for (let i = 0; i < entries.length; i++) {
            times[i] = entries.length === 1 ? 0 : i / (entries.length - 1);
            parseColor(entries[i], c);
            rgb[i * 3] = c.r; rgb[i * 3 + 1] = c.g; rgb[i * 3 + 2] = c.b;
        }
        return new Gradient(times, rgb);
    }

    static solid(r, g, b) {
        return new Gradient(new Float32Array([0, 1]), new Float32Array([r, g, b, r, g, b]));
    }

    /** Bake a 64-entry RGB LUT (hot-path lookup). */
    bake(size = 64) {
        if (this.lut && this.lut.length === size * 3) return this;
        this.lut = new Float32Array(size * 3);
        const out = { r: 0, g: 0, b: 0 };
        for (let i = 0; i < size; i++) {
            this.evalRaw(i / (size - 1), out);
            this.lut[i * 3] = out.r; this.lut[i * 3 + 1] = out.g; this.lut[i * 3 + 2] = out.b;
        }
        return this;
    }

    evalRaw(t, out) {
        const times = this.times, rgb = this.rgb, n = times.length;
        if (n === 1) { out.r = rgb[0]; out.g = rgb[1]; out.b = rgb[2]; return out; }
        if (t <= times[0]) { out.r = rgb[0]; out.g = rgb[1]; out.b = rgb[2]; return out; }
        if (t >= times[n - 1]) {
            const j = (n - 1) * 3;
            out.r = rgb[j]; out.g = rgb[j + 1]; out.b = rgb[j + 2];
            return out;
        }
        let i = 1;
        while (i < n - 1 && times[i] < t) i++;
        const span = times[i] - times[i - 1];
        const k = span > EPSILON ? (t - times[i - 1]) / span : 0;
        const a = (i - 1) * 3, b = i * 3;
        out.r = rgb[a] + (rgb[b] - rgb[a]) * k;
        out.g = rgb[a + 1] + (rgb[b + 1] - rgb[a + 1]) * k;
        out.b = rgb[a + 2] + (rgb[b + 2] - rgb[a + 2]) * k;
        return out;
    }

    /** LUT evaluation into out. */
    eval(t, out) {
        if (!this.lut) return this.evalRaw(t, out);
        const lut = this.lut, n = lut.length / 3 - 1;
        let f = t * n;
        if (f <= 0) { out.r = lut[0]; out.g = lut[1]; out.b = lut[2]; return out; }
        if (f >= n) { const j = n * 3; out.r = lut[j]; out.g = lut[j + 1]; out.b = lut[j + 2]; return out; }
        const i = f | 0, k = f - i, a = i * 3, b = a + 3;
        out.r = lut[a] + (lut[b] - lut[a]) * k;
        out.g = lut[a + 1] + (lut[b + 1] - lut[a + 1]) * k;
        out.b = lut[a + 2] + (lut[b + 2] - lut[a + 2]) * k;
        return out;
    }
}

/* -------------------------------------------------------------------------- */
/* Perlin noise + curl — used by SET_NOISE / SET_TURBULENCE                     */
/* -------------------------------------------------------------------------- */

const _perm = new Uint8Array(512);

function buildPerm(seed) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    let s = seed >>> 0 || 1;
    for (let i = 255; i > 0; i--) {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        const j = ((t ^ (t >>> 14)) >>> 0) % (i + 1);
        const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) _perm[i] = p[i & 255];
}
buildPerm(1337);

function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
function grad3(hash, x, y, z) {
    switch (hash & 15) {
        case 0: return x + y;
        case 1: return -x + y;
        case 2: return x - y;
        case 3: return -x - y;
        case 4: return x + z;
        case 5: return -x + z;
        case 6: return x - z;
        case 7: return -x - z;
        case 8: return y + z;
        case 9: return -y + z;
        case 10: return y - z;
        case 11: return -y - z;
        case 12: return x + y;
        case 13: return -y + z;
        case 14: return -x + y;
        default: return -y - z;
    }
}

function _lerp(t, a, b) {
    return a + t * (b - a);
}

/** Classic improved-Perlin 3D. Returns roughly [-1,1]. */
export function noise3(x, y, z) {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
    x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
    const u = fade(x), v = fade(y), w = fade(z);
    const p = _perm;
    const A = p[X] + Y, AA = p[A & 511] + Z, AB = p[(A + 1) & 511] + Z;
    const B = p[(X + 1) & 255] + Y, BA = p[B & 511] + Z, BB = p[(B + 1) & 511] + Z;
    return _lerp(w,
        _lerp(v,
            _lerp(u, grad3(p[AA & 511], x, y, z), grad3(p[BA & 511], x - 1, y, z)),
            _lerp(u, grad3(p[AB & 511], x, y - 1, z), grad3(p[BB & 511], x - 1, y - 1, z))),
        _lerp(v,
            _lerp(u, grad3(p[(AA + 1) & 511], x, y, z - 1), grad3(p[(BA + 1) & 511], x - 1, y, z - 1)),
            _lerp(u, grad3(p[(AB + 1) & 511], x, y - 1, z - 1), grad3(p[(BB + 1) & 511], x - 1, y - 1, z - 1))));
}

/** Re-seed the global permutation table (affects every noise consumer). */
export function seedNoise(seed) { buildPerm(seed); }

/**
 * Curl noise — divergence-free, so it looks like swirling fluid instead of
 * mush. Three offset noise fields (psi_x, psi_y, psi_z) + central differences.
 * @param {number} x @param {number} y @param {number} z
 * @param {{x:number,y:number,z:number}} out
 */
export function curlNoise(x, y, z, out) {
    const e = 0.1;
    const yx = x + 31.416, yy = y - 47.853, yz = z + 12.793;
    const zx = x - 19.191, zy = y + 23.627, zz = z - 53.142;

    const dPz_dy = noise3(zx, zy + e, zz) - noise3(zx, zy - e, zz);
    const dPy_dz = noise3(yx, yy, yz + e) - noise3(yx, yy, yz - e);
    const dPx_dz = noise3(x, y, z + e) - noise3(x, y, z - e);
    const dPz_dx = noise3(zx + e, zy, zz) - noise3(zx - e, zy, zz);
    const dPy_dx = noise3(yx + e, yy, yz) - noise3(yx - e, yy, yz);
    const dPx_dy = noise3(x, y + e, z) - noise3(x, y - e, z);

    const inv = 1 / (2 * e);
    out.x = (dPz_dy - dPy_dz) * inv;
    out.y = (dPx_dz - dPz_dx) * inv;
    out.z = (dPy_dx - dPx_dy) * inv;
    return out;
}

/**
 * Cheap "fake turbulence" — 3 sin/cos waves. ~10x cheaper than curl noise and
 * visually convincing for dust, wind and ambient effects. This is the default
 * so thousands of particles stay fast.
 */
export function cheapTurbulence(x, y, z, t, out) {
    const s1 = Math.sin(x * 1.7 + t * 0.9) * Math.cos(z * 1.3 - t * 0.7);
    const s2 = Math.sin(y * 2.1 - t * 1.1) * Math.cos(x * 1.1 + t * 0.5);
    const s3 = Math.sin(z * 1.9 + t * 0.8) * Math.cos(y * 1.6 - t * 0.6);
    out.x = s1 * 0.6 + s3 * 0.4;
    out.y = s2 * 0.5 + s1 * 0.2;
    out.z = s3 * 0.6 + s2 * 0.4;
    return out;
}

/* -------------------------------------------------------------------------- */
/* Misc                                                                        */
/* -------------------------------------------------------------------------- */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (t) => t * t * (3 - 2 * t);
export const invLerp = (a, b, v) => (b === a ? 0 : clamp01((v - a) / (b - a)));

/** 4x4 column-major multiply: out = a * b (matrices as Float32Array(16)). */
export function mat4Multiply(out, a, b) {
    for (let c = 0; c < 4; c++) {
        const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
        out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
}

export function mat4Identity(out) {
    out.fill(0);
    out[0] = out[5] = out[10] = out[15] = 1;
    return out;
}

export function mat4Perspective(out, fovyRad, aspect, near, far) {
    const f = 1 / Math.tan(fovyRad / 2);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = (2 * far * near) / (near - far);
    return out;
}

export function mat4LookAt(out, eye, target, up) {
    let zx = eye.x - target.x, zy = eye.y - target.y, zz = eye.z - target.z;
    let l = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
    zx /= l; zy /= l; zz /= l;
    let xx = up.y * zz - up.z * zy, xy = up.z * zx - up.x * zz, xz = up.x * zy - up.y * zx;
    l = Math.sqrt(xx * xx + xy * xy + xz * xz) || 1;
    xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * eye.x + xy * eye.y + xz * eye.z);
    out[13] = -(yx * eye.x + yy * eye.y + yz * eye.z);
    out[14] = -(zx * eye.x + zy * eye.y + zz * eye.z);
    out[15] = 1;
    return out;
}
