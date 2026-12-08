/**
 * ParticlePool.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * One global, contiguous, Structure-of-Arrays store for every particle in the
 * game, plus a slab allocator that hands out contiguous ranges to emitters.
 *
 * Why this shape:
 *   • Particles are NOT objects. There is no `new Particle()` anywhere in the
 *     hot path — a particle is an integer index into these typed arrays.
 *   • Each emitter owns a contiguous slab `[base, base + capacity)`, so its
 *     simulation loop is a tight linear scan over cache-friendly memory and
 *     the renderer can upload a whole emitter with one buffer update.
 *   • Several arrays are laid out exactly like GPU vertex attributes
 *     (`positions` = vec3, `colors` = vec4, `renderParams` = vec4, `uvs` =
 *     vec4) so uploading is a straight memcpy — no per-frame packing step.
 *   • Dead particles are removed with swap-remove inside the slab, keeping
 *     live particles packed at `[base, base + count)`.
 *
 * The same allocator is reused for trail history and trail instance slabs, so
 * trails cost nothing when they are switched off.
 *
 * Memory at the default 60 000 particles ≈ 12 MB (plus trails on demand).
 *
 * @module particle/ParticlePool
 */

import { Curve1D, Gradient } from './ParticleMath.js';

/* -------------------------------------------------------------------------- */
/* Slab allocator                                                              */
/* -------------------------------------------------------------------------- */

/**
 * First-fit range allocator over a fixed integer space, with coalescing on
 * free. Allocation happens only when an emitter is created/resized — never per
 * frame, never per particle.
 */
export class SlabAllocator {
    constructor(capacity) {
        this.capacity = Math.max(0, capacity | 0);
        /**
         * @type {Array<{start:number,size:number}>} sorted by start.
         * A zero-capacity allocator starts EMPTY — a `{start:0,size:0}` block
         * would sit in front of every later block and defeat coalescing.
         */
        this.freeList = this.capacity > 0 ? [{ start: 0, size: this.capacity }] : [];
        this.reserved = 0;
        this.allocations = 0;
        this.releases = 0;
    }

    get available() { return this.capacity - this.reserved; }

    allocate(size) {
        size = Math.max(1, size | 0);
        const list = this.freeList;
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r.size >= size) {
                const base = r.start;
                if (r.size === size) list.splice(i, 1);
                else { r.start = base + size; r.size -= size; }
                this.reserved += size;
                this.allocations++;
                return base;
            }
        }
        return -1;
    }

    release(base, size) {
        if (base < 0 || size <= 0) return;
        this.reserved -= size;
        this.releases++;
        this._insertFree({ start: base | 0, size: size | 0 });
    }

    /**
     * Insert a free range in sorted order, coalescing with both neighbours.
     * Deliberately does NOT touch `reserved` — `grow()` uses it to hand out
     * address space that was never reserved in the first place.
     */
    _insertFree(range) {
        const list = this.freeList;
        let i = 0;
        while (i < list.length && list[i].start < range.start) i++;
        list.splice(i, 0, range);
        const next = list[i + 1];
        if (next && range.start + range.size === next.start) {
            range.size += next.size;
            list.splice(i + 1, 1);
        }
        const prev = list[i - 1];
        if (prev && prev.start + prev.size === range.start) {
            prev.size += range.size;
            list.splice(i, 1);
        }
    }

    /** Can `base..base+oldSize` grow to `newSize` without moving? */
    canExpandInPlace(base, oldSize, newSize) {
        if (newSize <= oldSize) return true;
        const r = this.freeList.find((f) => f.start === base + oldSize);
        return !!r && r.size >= newSize - oldSize;
    }

    expandInPlace(base, oldSize, newSize) {
        const need = newSize - oldSize;
        if (need <= 0) return true;
        const i = this.freeList.findIndex((f) => f.start === base + oldSize);
        if (i < 0) return false;
        const r = this.freeList[i];
        if (r.size < need) return false;
        if (r.size === need) this.freeList.splice(i, 1);
        else { r.start += need; r.size -= need; }
        this.reserved += need;
        return true;
    }

    /**
     * Extend the address space. The new tail is merged into the trailing free
     * block when possible, so growing never fragments the allocator.
     */
    grow(newCapacity) {
        newCapacity = Math.max(0, newCapacity | 0);
        if (newCapacity <= this.capacity) return false;
        const old = this.capacity;
        this.capacity = newCapacity;
        const fl = this.freeList;
        const last = fl[fl.length - 1];
        if (last && last.start + last.size === old) last.size += newCapacity - old;
        else this._insertFree({ start: old, size: newCapacity - old });
        return true;
    }

    largestFreeBlock() {
        let best = 0;
        for (let i = 0; i < this.freeList.length; i++) if (this.freeList[i].size > best) best = this.freeList[i].size;
        return best;
    }

    reset(capacity = this.capacity) {
        this.capacity = Math.max(0, capacity | 0);
        this.freeList.length = 0;
        if (this.capacity > 0) this.freeList.push({ start: 0, size: this.capacity });
        this.reserved = 0;
    }
}

/* -------------------------------------------------------------------------- */
/* Layout description (used by the debug HUD and by adapters)                  */
/* -------------------------------------------------------------------------- */

export const POOL_LAYOUT = Object.freeze({
    positions: { stride: 3, role: 'sim + gpu:aOffset' },
    velocities: { stride: 3, role: 'sim' },
    accelerations: { stride: 3, role: 'sim' },
    colors: { stride: 4, role: 'gpu:aColor' },
    renderParams: { stride: 4, role: 'gpu:aParams [size, rotation, stretch, uvFrame]' },
    uvs: { stride: 4, role: 'gpu:aUv [offsetXY, scaleXY]' },
    startColors: { stride: 4, role: 'sim' },
    flipbook: { stride: 2, role: 'sim [fps, frames]' },
    age: { stride: 1, role: 'sim' },
    life: { stride: 1, role: 'sim' },
    invLife: { stride: 1, role: 'sim' },
    startSize: { stride: 1, role: 'sim' },
    rotSpeed: { stride: 1, role: 'sim' },
    drag: { stride: 1, role: 'sim' },
    gravityScale: { stride: 1, role: 'sim' },
    seed: { stride: 1, role: 'sim' },
});

export const FLOATS_PER_PARTICLE =
    3 + 3 + 3 + 4 + 4 + 4 + 4 + 2 + 1 + 1 + 1 + 1 + 1 + 1 + 1 + 1;

/* -------------------------------------------------------------------------- */
/* ParticlePool                                                                */
/* -------------------------------------------------------------------------- */

export class ParticlePool {
    /**
     * @param {object} [options]
     * @param {number} [options.maxParticles=60000] hard ceiling — growth stops here
     * @param {number} [options.initialCapacity=0] starting slots (0 = a small default)
     * @param {boolean} [options.allowGrowth=true] set false for a fixed-size pool
     * @param {number} [options.trailHistory=0] trail vertices (0 = on demand)
     * @param {number} [options.trailInstances=0] trail quads (0 = on demand)
     */
    constructor({ maxParticles = 60000, initialCapacity = 0, allowGrowth = true, trailHistory = 0, trailInstances = 0 } = {}) {
        this.maxParticles = Math.max(1, maxParticles | 0);
        this.allowGrowth = !!allowGrowth;
        // Never pay for the whole ceiling up front — 60k slots of SoA arrays is
        // several MB before a single emitter exists. Start small, grow on demand.
        this.capacity = Math.max(1, Math.min(this.maxParticles, (initialCapacity | 0) || 4096));
        this._allocParticleArrays(this.capacity);
        this.particles = new SlabAllocator(this.capacity);

        /* --- trails (lazily sized) --- */
        this.trailHistoryCapacity = trailHistory | 0;
        this.trailInstanceCapacity = trailInstances | 0;
        this.trailHistory = this.trailHistoryCapacity ? new Float32Array(this.trailHistoryCapacity * 3) : null;
        this.trailPositions = this.trailInstanceCapacity ? new Float32Array(this.trailInstanceCapacity * 3) : null;
        this.trailParams = this.trailInstanceCapacity ? new Float32Array(this.trailInstanceCapacity * 4) : null;
        this.trailColors = this.trailInstanceCapacity ? new Float32Array(this.trailInstanceCapacity * 4) : null;
        this.trailHistoryAlloc = new SlabAllocator(this.trailHistoryCapacity);
        this.trailInstanceAlloc = new SlabAllocator(this.trailInstanceCapacity);

        /* --- counters --- */
        this.liveCount = 0;
        this.peakLive = 0;
        this.spawnedTotal = 0;
        this.killedTotal = 0;
        this.growths = 0;
        this.disposed = false;
    }

    /* ---------------------------------------------------------------------- */
    /* Buffers                                                                 */
    /* ---------------------------------------------------------------------- */

    _allocParticleArrays(n) {
        this.positions = new Float32Array(n * 3);
        this.velocities = new Float32Array(n * 3);
        this.accelerations = new Float32Array(n * 3);
        this.colors = new Float32Array(n * 4);
        this.renderParams = new Float32Array(n * 4);
        this.uvs = new Float32Array(n * 4);
        this.startColors = new Float32Array(n * 4);
        this.flipbook = new Float32Array(n * 2);
        this.age = new Float32Array(n);
        this.life = new Float32Array(n);
        this.invLife = new Float32Array(n);
        this.startSize = new Float32Array(n);
        this.rotSpeed = new Float32Array(n);
        this.drag = new Float32Array(n);
        this.gravityScale = new Float32Array(n);
        this.seed = new Float32Array(n);
        this.emitterId = new Int32Array(n);

        // Sensible defaults so untouched particles still render sanely.
        for (let i = 0; i < n; i++) {
            const o = i * 4;
            this.uvs[o + 2] = 1; this.uvs[o + 3] = 1;   // full tile
            this.renderParams[o] = 0.1;                  // size
            this.colors[o + 3] = 1;                      // alpha
            this.gravityScale[i] = 1;
            this.life[i] = 1; this.invLife[i] = 1;
        }
    }

    /** Grow every particle array, preserving live data. O(capacity), rare. */
    /**
     * Grow the SoA arrays. `maxParticles` is a hard ceiling: growth is clamped
     * to it and refused outright once reached, so a game that budgets
     * `maxTotalParticles` can never be surprised by unbounded memory.
     * @returns {boolean} whether the capacity actually changed
     */
    grow(newCapacity) {
        if (!this.allowGrowth) return false;
        let n = Math.max(newCapacity | 0, this.capacity + 4096);
        if (n > this.maxParticles) n = this.maxParticles;
        if (n <= this.capacity) return false;
        newCapacity = n;
        const keys = Object.keys(POOL_LAYOUT).concat(['emitterId']);
        const prev = {};
        for (const k of keys) prev[k] = this[k];
        this._allocParticleArrays(newCapacity);
        for (const k of keys) this[k].set(prev[k]);
        this.capacity = newCapacity;
        this.particles.grow(newCapacity);
        this.growths++;
        return true;
    }

    _ensureTrailHistory(points) {
        if (points <= this.trailHistoryCapacity) return;
        const n = Math.max(points, this.trailHistoryCapacity * 2, 8192);
        const next = new Float32Array(n * 3);
        if (this.trailHistory) next.set(this.trailHistory);
        this.trailHistory = next;
        this.trailHistoryCapacity = n;
        this.trailHistoryAlloc.grow(n);
    }

    _ensureTrailInstances(instances) {
        if (instances <= this.trailInstanceCapacity) return;
        const n = Math.max(instances, this.trailInstanceCapacity * 2, 8192);
        const np = new Float32Array(n * 3);
        const nq = new Float32Array(n * 4);
        const nc = new Float32Array(n * 4);
        if (this.trailPositions) np.set(this.trailPositions);
        if (this.trailParams) nq.set(this.trailParams);
        if (this.trailColors) nc.set(this.trailColors);
        this.trailPositions = np;
        this.trailParams = nq;
        this.trailColors = nc;
        this.trailInstanceCapacity = n;
        this.trailInstanceAlloc.grow(n);
    }

    /* ---------------------------------------------------------------------- */
    /* Particle slabs                                                          */
    /* ---------------------------------------------------------------------- */

    /** Reserve `capacity` contiguous slots, growing if needed. @returns {number} base or -1 */
    _tryAllocateParticles(capacity) {
        let base = this.particles.allocate(capacity);
        if (base < 0 && this.grow(this.capacity + Math.max(capacity * 2, 4096))) {
            base = this.particles.allocate(capacity);
        }
        return base;
    }

    /**
     * Reserve `capacity` contiguous particle slots.
     * @throws {Error} with a fix-it message when the pool cannot satisfy the
     *         request — silently returning -1 here would corrupt every caller.
     * @returns {number} slab base
     */
    allocateParticles(capacity) {
        capacity = Math.max(1, capacity | 0);
        const base = this._tryAllocateParticles(capacity);
        if (base < 0) {
            throw new Error(
                `ParticlePool exhausted: cannot reserve ${capacity} contiguous particle slots ` +
                `(capacity ${this.capacity}, reserved ${this.particles.reserved}, ` +
                `largest free block ${this.particles.largestFreeBlock()}, ` +
                `ceiling ${this.maxParticles}, growth ${this.allowGrowth ? 'allowed' : 'DISABLED'}). ` +
                `Raise ParticleSystem maxTotalParticles, lower the emitter's maxParticles, ` +
                `or destroy finished emitters to reclaim their slabs.`
            );
        }
        return base;
    }

    /**
     * Resize a slab, moving (and preserving) particle data if it cannot grow
     * in place.
     * @returns {number} new base, or -1 on failure (old slab untouched)
     */
    reallocateParticles(base, oldCapacity, newCapacity) {
        newCapacity = Math.max(1, newCapacity | 0);
        if (newCapacity === oldCapacity) return base;
        if (newCapacity > oldCapacity &&
            this.particles.canExpandInPlace(base, oldCapacity, newCapacity)) {
            this.particles.expandInPlace(base, oldCapacity, newCapacity);
            if (newCapacity > this.capacity) this.grow(newCapacity);
            return base;
        }
        const newBase = this._tryAllocateParticles(newCapacity);
        if (newBase < 0) return -1;
        this.copyRange(base, newBase, Math.min(oldCapacity, newCapacity));
        this.releaseParticles(base, oldCapacity);
        return newBase;
    }

    releaseParticles(base, capacity) {
        this.particles.release(base, capacity);
    }

    /** Copy `count` particles between absolute indices (all arrays). */
    copyRange(from, to, count) {
        if (count <= 0 || from === to) return;
        const cp = (dst, src, stride) => {
            if (!dst || !src) return;
            dst.set(src.subarray(from * stride, (from + count) * stride), to * stride);
        };
        cp(this.positions, this.positions, 3);
        cp(this.velocities, this.velocities, 3);
        cp(this.accelerations, this.accelerations, 3);
        cp(this.colors, this.colors, 4);
        cp(this.renderParams, this.renderParams, 4);
        cp(this.uvs, this.uvs, 4);
        cp(this.startColors, this.startColors, 4);
        cp(this.flipbook, this.flipbook, 2);
        cp(this.age, this.age, 1);
        cp(this.life, this.life, 1);
        cp(this.invLife, this.invLife, 1);
        cp(this.startSize, this.startSize, 1);
        cp(this.rotSpeed, this.rotSpeed, 1);
        cp(this.drag, this.drag, 1);
        cp(this.gravityScale, this.gravityScale, 1);
        cp(this.seed, this.seed, 1);
        cp(this.emitterId, this.emitterId, 1);
    }

    /** Copy ONE particle between absolute indices (used by swap-remove). */
    copyParticle(from, to) {
        if (from === to) return;
        const f3 = from * 3, t3 = to * 3;
        const f4 = from * 4, t4 = to * 4;
        const p = this.positions, v = this.velocities, a = this.accelerations;
        p[t3] = p[f3]; p[t3 + 1] = p[f3 + 1]; p[t3 + 2] = p[f3 + 2];
        v[t3] = v[f3]; v[t3 + 1] = v[f3 + 1]; v[t3 + 2] = v[f3 + 2];
        a[t3] = a[f3]; a[t3 + 1] = a[f3 + 1]; a[t3 + 2] = a[f3 + 2];
        const c = this.colors, rp = this.renderParams, uv = this.uvs, sc = this.startColors, fb = this.flipbook;
        c[t4] = c[f4]; c[t4 + 1] = c[f4 + 1]; c[t4 + 2] = c[f4 + 2]; c[t4 + 3] = c[f4 + 3];
        rp[t4] = rp[f4]; rp[t4 + 1] = rp[f4 + 1]; rp[t4 + 2] = rp[f4 + 2]; rp[t4 + 3] = rp[f4 + 3];
        uv[t4] = uv[f4]; uv[t4 + 1] = uv[f4 + 1]; uv[t4 + 2] = uv[f4 + 2]; uv[t4 + 3] = uv[f4 + 3];
        sc[t4] = sc[f4]; sc[t4 + 1] = sc[f4 + 1]; sc[t4 + 2] = sc[f4 + 2]; sc[t4 + 3] = sc[f4 + 3];
        fb[to * 2] = fb[from * 2]; fb[to * 2 + 1] = fb[from * 2 + 1];
        this.age[to] = this.age[from];
        this.life[to] = this.life[from];
        this.invLife[to] = this.invLife[from];
        this.startSize[to] = this.startSize[from];
        this.rotSpeed[to] = this.rotSpeed[from];
        this.drag[to] = this.drag[from];
        this.gravityScale[to] = this.gravityScale[from];
        this.seed[to] = this.seed[from];
        this.emitterId[to] = this.emitterId[from];
    }

    /* ---------------------------------------------------------------------- */
    /* Trail slabs                                                             */
    /* ---------------------------------------------------------------------- */

    /** Reserve history for `capacity` particles x `length` samples. */
    allocateTrailHistory(particleCapacity, trailLength) {
        const need = particleCapacity * trailLength;
        this._ensureTrailHistory(this.trailHistoryAlloc.reserved + need);
        return { base: this.trailHistoryAlloc.allocate(need), size: need };
    }

    releaseTrailHistory(base, size) {
        this.trailHistoryAlloc.release(base, size);
    }

    /** Reserve trail quad instances for `particleCapacity` x `trailLength`. */
    allocateTrailInstances(particleCapacity, trailLength) {
        const need = particleCapacity * trailLength;
        this._ensureTrailInstances(this.trailInstanceAlloc.reserved + need);
        return { base: this.trailInstanceAlloc.allocate(need), size: need };
    }

    releaseTrailInstances(base, size) {
        this.trailInstanceAlloc.release(base, size);
    }

    /* ---------------------------------------------------------------------- */
    /* Housekeeping                                                            */
    /* ---------------------------------------------------------------------- */

    clearRange(base, count) {
        if (count <= 0) return;
        this.positions.fill(0, base * 3, (base + count) * 3);
        this.velocities.fill(0, base * 3, (base + count) * 3);
        this.accelerations.fill(0, base * 3, (base + count) * 3);
        this.colors.fill(0, base * 4, (base + count) * 4);
        this.age.fill(0, base, base + count);
        this.life.fill(1, base, base + count);
        this.invLife.fill(1, base, base + count);
    }

    stats() {
        return {
            capacity: this.capacity,
            reserved: this.particles.reserved,
            free: this.particles.available,
            largestFreeBlock: this.particles.largestFreeBlock(),
            freeBlocks: this.particles.freeList.length,
            live: this.liveCount,
            peakLive: this.peakLive,
            spawnedTotal: this.spawnedTotal,
            killedTotal: this.killedTotal,
            allocations: this.particles.allocations,
            growths: this.growths,
            particleMB: Math.round((this.capacity * FLOATS_PER_PARTICLE * 4) / 1048576 * 100) / 100,
            trailHistoryMB: Math.round((this.trailHistoryCapacity * 3 * 4) / 1048576 * 100) / 100,
            trailInstanceMB: Math.round((this.trailInstanceCapacity * 11 * 4) / 1048576 * 100) / 100,
        };
    }

    /** Release all CPU memory. GPU handles belong to the renderer adapters. */
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const k of Object.keys(POOL_LAYOUT).concat(['emitterId'])) this[k] = null;
        this.trailHistory = null;
        this.trailPositions = this.trailParams = this.trailColors = null;
        this.particles.reset(0);
        this.trailHistoryAlloc.reset(0);
        this.trailInstanceAlloc.reset(0);
        this.capacity = 0;
        this.trailHistoryCapacity = 0;
        this.trailInstanceCapacity = 0;
        this.liveCount = 0;
    }
}

/* Convenience re-export so consumers need only one import path. */
export { Curve1D, Gradient };
