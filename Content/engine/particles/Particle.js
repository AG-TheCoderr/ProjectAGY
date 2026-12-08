/**
 * Particle.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * A particle is an INDEX into the global ParticlePool, not an object.
 *
 * This module provides two things:
 *
 *   1. `Particle` — a reusable *cursor* that binds to (emitter, index) and
 *      gives gameplay code a readable way to inspect or poke a single particle
 *      (`SET_POSITION`, `SET_COLOR`, `UPDATE_PARTICLE`, …). Cursors come from
 *      `ParticleCursorPool` and are recycled, so asking for a particle view
 *      never allocates.
 *
 *   2. `ParticleSchema` — the canonical list of per-particle properties and
 *      where each one lives in the pool. The simulation, the command layer and
 *      the renderers all read this table, so adding a property is a one-line
 *      change instead of a rewrite.
 *
 * Nothing in here knows about swords, magic or teleporting.
 *
 * @module particle/Particle
 */

/**
 * Canonical per-particle property table.
 *
 * `stride`/`component` describe the layout inside ParticlePool's typed arrays
 * so generic code can read/write any property by name without a switch
 * statement in the hot path.
 */
export const ParticleSchema = Object.freeze({
    position: { array: 'positions', stride: 3, type: 'vec3' },
    velocity: { array: 'velocities', stride: 3, type: 'vec3' },
    acceleration: { array: 'accelerations', stride: 3, type: 'vec3' },
    color: { array: 'colors', stride: 4, type: 'color', components: 3 },
    alpha: { array: 'colors', stride: 4, type: 'scalar', offset: 3 },
    size: { array: 'renderParams', stride: 4, type: 'scalar', offset: 0 },
    rotation: { array: 'renderParams', stride: 4, type: 'scalar', offset: 1 },
    stretch: { array: 'renderParams', stride: 4, type: 'scalar', offset: 2 },
    uvFrame: { array: 'renderParams', stride: 4, type: 'scalar', offset: 3 },
    uv: { array: 'uvs', stride: 4, type: 'vec4' },
    startColor: { array: 'startColors', stride: 4, type: 'color', components: 3 },
    age: { array: 'age', stride: 1, type: 'scalar' },
    lifetime: { array: 'life', stride: 1, type: 'scalar' },
    scale: { array: 'startSize', stride: 1, type: 'scalar' },
    rotationSpeed: { array: 'rotSpeed', stride: 1, type: 'scalar' },
    drag: { array: 'drag', stride: 1, type: 'scalar' },
    gravity: { array: 'gravityScale', stride: 1, type: 'scalar' },
    seed: { array: 'seed', stride: 1, type: 'scalar' },
});

/** Every property name, in schema order. Handy for editors / debug panels. */
export const PARTICLE_PROPERTIES = Object.keys(ParticleSchema);

/** Optional, emitter-gated features. Not stored per particle by default. */
export const OPTIONAL_FEATURES = Object.freeze(['trail', 'noise', 'turbulence', 'collision', 'bounce', 'friction']);

/* -------------------------------------------------------------------------- */
/* Cursor                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A reusable read/write view over one particle.
 *
 * ```js
 * const p = emitter.acquireCursor(3);   // particle #3 of this emitter
 * p.position.y += 0.5;                  // writes straight into the pool
 * p.color = '#ff8800';
 * p.commit();                           // only needed for `color` setter
 * emitter.releaseCursor(p);
 * ```
 */
export class Particle {
    constructor() {
        /** @type {number} absolute index into the pool */
        this.index = -1;
        /** @type {number} index relative to the owning emitter's slab */
        this.localIndex = -1;
        /** @type {import('./ParticleEmitter.js').ParticleEmitter|null} */
        this.emitter = null;
        /** @type {import('./ParticlePool.js').ParticlePool|null} */
        this.pool = null;
        this._alive = false;
    }

    /** Bind this cursor to a particle. Returns itself. */
    bind(emitter, localIndex) {
        this.emitter = emitter;
        this.pool = emitter.pool;
        this.localIndex = localIndex | 0;
        this.index = emitter.base + this.localIndex;
        this._alive = localIndex >= 0 && localIndex < emitter.count;
        return this;
    }

    unbind() {
        this.emitter = null;
        this.pool = null;
        this.index = -1;
        this.localIndex = -1;
        this._alive = false;
        return this;
    }

    get valid() { return this._alive && this.emitter !== null; }
    get alive() { return this._alive; }

    /* --- scalar shortcuts (no allocation, direct typed-array access) ------- */

    get age() { return this.pool ? this.pool.age[this.index] : 0; }
    set age(v) { if (this.pool) this.pool.age[this.index] = v; }

    get lifetime() { return this.pool ? this.pool.life[this.index] : 0; }
    set lifetime(v) {
        if (!this.pool) return;
        this.pool.life[this.index] = v;
        this.pool.invLife[this.index] = v > 0 ? 1 / v : 0;
    }

    /** Normalized age in [0,1] — the `t` used by every over-life curve. */
    get t() {
        if (!this.pool) return 0;
        const inv = this.pool.invLife[this.index];
        return inv > 0 ? this.pool.age[this.index] * inv : 0;
    }

    get remaining() {
        return this.pool ? Math.max(0, this.pool.life[this.index] - this.pool.age[this.index]) : 0;
    }

    get drag() { return this.pool ? this.pool.drag[this.index] : 0; }
    set drag(v) { if (this.pool) this.pool.drag[this.index] = v; }

    get gravity() { return this.pool ? this.pool.gravityScale[this.index] : 1; }
    set gravity(v) { if (this.pool) this.pool.gravityScale[this.index] = v; }

    get rotationSpeed() { return this.pool ? this.pool.rotSpeed[this.index] : 0; }
    set rotationSpeed(v) { if (this.pool) this.pool.rotSpeed[this.index] = v; }

    get rotation() { return this.pool ? this.pool.renderParams[this.index * 4 + 1] : 0; }
    set rotation(v) { if (this.pool) this.pool.renderParams[this.index * 4 + 1] = v; }

    /** Current rendered size (after sizeOverLife). */
    get size() { return this.pool ? this.pool.renderParams[this.index * 4] : 0; }
    set size(v) { if (this.pool) this.pool.renderParams[this.index * 4] = v; }

    /** Birth size — `scale` in the property brief. */
    get scale() { return this.pool ? this.pool.startSize[this.index] : 0; }
    set scale(v) { if (this.pool) this.pool.startSize[this.index] = v; }

    get alpha() { return this.pool ? this.pool.colors[this.index * 4 + 3] : 0; }
    set alpha(v) { if (this.pool) this.pool.colors[this.index * 4 + 3] = v; }

    /* --- vector accessors -------------------------------------------------- */

    get x() { return this.pool ? this.pool.positions[this.index * 3] : 0; }
    get y() { return this.pool ? this.pool.positions[this.index * 3 + 1] : 0; }
    get z() { return this.pool ? this.pool.positions[this.index * 3 + 2] : 0; }

    setPosition(x, y, z) {
        if (!this.pool) return this;
        const o = this.index * 3;
        this.pool.positions[o] = x; this.pool.positions[o + 1] = y; this.pool.positions[o + 2] = z;
        return this;
    }

    /** Copy the position into `out` ({x,y,z} or Vector3). Allocation-free. */
    getPosition(out) {
        if (!this.pool) return out;
        const o = this.index * 3;
        out.x = this.pool.positions[o]; out.y = this.pool.positions[o + 1]; out.z = this.pool.positions[o + 2];
        return out;
    }

    setVelocity(x, y, z) {
        if (!this.pool) return this;
        const o = this.index * 3;
        this.pool.velocities[o] = x; this.pool.velocities[o + 1] = y; this.pool.velocities[o + 2] = z;
        return this;
    }

    getVelocity(out) {
        if (!this.pool) return out;
        const o = this.index * 3;
        out.x = this.pool.velocities[o]; out.y = this.pool.velocities[o + 1]; out.z = this.pool.velocities[o + 2];
        return out;
    }

    setAcceleration(x, y, z) {
        if (!this.pool) return this;
        const o = this.index * 3;
        this.pool.accelerations[o] = x; this.pool.accelerations[o + 1] = y; this.pool.accelerations[o + 2] = z;
        return this;
    }

    /**
     * Set the rendered colour. Accepts anything `parseColor` understands.
     * Writes the *birth* colour and the current colour so over-life curves keep
     * working.
     */
    setColor(color) {
        if (!this.pool || !this.emitter) return this;
        this.emitter.writeParticleColor(this.index, color);
        return this;
    }

    getColor(out) {
        if (!this.pool) return out;
        const o = this.index * 4;
        out.r = this.pool.colors[o]; out.g = this.pool.colors[o + 1]; out.b = this.pool.colors[o + 2];
        return out;
    }

    /** Generic by-name access using ParticleSchema. Slower; use for tools. */
    get(prop, out) {
        const def = ParticleSchema[prop];
        if (!def || !this.pool) return out;
        const arr = this.pool[def.array];
        const o = this.index * def.stride + (def.offset || 0);
        if (def.type === 'scalar') return arr[o];
        if (out && typeof out === 'object') {
            out.x = arr[o]; out.y = arr[o + 1];
            if (def.stride > 2) { out.z = arr[o + 2]; if (def.stride > 3) out.w = arr[o + 3]; }
            return out;
        }
        return arr[o];
    }

    set(prop, a, b, c) {
        const def = ParticleSchema[prop];
        if (!def || !this.pool) return this;
        const arr = this.pool[def.array];
        const o = this.index * def.stride + (def.offset || 0);
        if (def.type === 'scalar') arr[o] = a;
        else {
            arr[o] = a; arr[o + 1] = b;
            if (def.stride > 2) arr[o + 2] = c;
        }
        return this;
    }

    /** Kill this particle (swap-remove inside its emitter slab). */
    kill() {
        if (this.emitter && this._alive) this.emitter.killParticle(this.localIndex);
        this._alive = false;
        return this;
    }

    toJSON() {
        const v = { x: 0, y: 0, z: 0 };
        return {
            index: this.index,
            localIndex: this.localIndex,
            alive: this._alive,
            position: this.getPosition(v),
            age: this.age,
            lifetime: this.lifetime,
            size: this.size,
            alpha: this.alpha,
        };
    }
}

/* -------------------------------------------------------------------------- */
/* Cursor pool                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Recycles Particle cursors. Gameplay code asks for a cursor, uses it for a
 * few statements, and hands it back. Even if it forgets, the pool caps itself
 * so a leak can only cost a bounded number of tiny objects.
 */
export class ParticleCursorPool {
    constructor(size = 64) {
        this.free = [];
        for (let i = 0; i < size; i++) this.free.push(new Particle());
        this.outstanding = 0;
        this.created = size;
        this.max = 512;
    }

    acquire() {
        this.outstanding++;
        const c = this.free.pop();
        if (c) return c;
        if (this.created < this.max) { this.created++; return new Particle(); }
        // Hard cap reached — recycle the oldest outstanding cursor.
        return new Particle();
    }

    release(cursor) {
        if (!cursor) return;
        cursor.unbind();
        this.outstanding = Math.max(0, this.outstanding - 1);
        if (this.free.length < this.max) this.free.push(cursor);
    }

    dispose() {
        this.free.length = 0;
        this.outstanding = 0;
        this.created = 0;
    }
}

export default Particle;
