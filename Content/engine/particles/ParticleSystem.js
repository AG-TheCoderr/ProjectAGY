/**
 * ParticleSystem.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * The single owner of the particle engine.
 *
 *   ┌──────────────────────────────────────────────────────────────────────┐
 *   │ ParticleSystem                                                       │
 *   │  • ParticlePool      — every particle, one contiguous typed-array store│
 *   │  • MaterialLibrary   — materials + procedural textures, refcounted    │
 *   │  • CommandBuffer     — pooled command records (deferred mode)         │
 *   │  • emitters[]        — live ParticleEmitters, each owning a slab      │
 *   │  • renderer adapters — WebGL2 / Three / anything implementing the API │
 *   └──────────────────────────────────────────────────────────────────────┘
 *
 * Separation of concerns (enforced, not just documented):
 *   • SIMULATION lives in ParticleEmitter — it never touches the GPU.
 *   • RENDERING lives in render/*Renderer — it never mutates particle state.
 *   • CONTROL lives here and in ParticleCommands — verbs, not visuals.
 *   • PRESETS live in ParticlePresets + effects/ — pure configuration.
 *
 * Nothing in this file knows what a sword is.
 *
 * @module particle/ParticleSystem
 */

import { ParticlePool } from './ParticlePool.js';
import { ParticleEmitter, SortMode } from './ParticleEmitter.js';
import { ParticleCursorPool } from './Particle.js';
import { MaterialLibrary } from './ParticleMaterial.js';
import { CommandBuffer, CommandDispatcher, CMD, ParticleCommand, commandName } from './ParticleCommands.js';
import { PresetRegistry } from './ParticlePresets.js';
import { vec3 } from './ParticleAccessor.js';

// Test the actual world-space upload slab, including repacked local emitters.
// Stop on the first visible quad. A rotated unit quad fits inside a radius
// of sqrt(0.5), with extra room for velocity stretch and the emitter basis.
function anyQuadVisible(planes, positions, params, base, count, scale, stretch) {
    for (let i = base, end = base + count; i < end; i++) {
        const j = i * 3, k = i * 4;
        const x = positions[j], y = positions[j + 1], z = positions[j + 2];
        const extent = Math.abs(params[k] * scale) * (stretch ? 1 + Math.abs(params[k + 2]) : 1);
        let p = 0;
        for (; p < planes.length; p++) {
            const plane = planes[p], n = plane.normal;
            if (n.x * x + n.y * y + n.z * z + plane.constant < -extent) break;
        }
        if (p === planes.length) return true;
    }
    return false;
}

function emitterInView(data, frustum) {
    const scale = data.material.sizeScale ?? 1;
    return anyQuadVisible(frustum.planes, data.positions, data.params, data.base, data.count, scale, data.useVelocity)
        || (data.trailCount > 0 && anyQuadVisible(frustum.planes, data.trailPositions, data.trailParams,
            data.trailBase, data.trailCount, scale, false));
}

const _now = (typeof performance !== 'undefined' && performance.now)
    ? () => performance.now()
    : () => Date.now();

let _systemUid = 0;

export class ParticleSystem {
    /**
     * @param {object} [options]
     * @param {number} [options.maxTotalParticles=60000] hard ceiling across ALL emitters
     * @param {number} [options.commandBufferCapacity=4096]
     * @param {boolean} [options.record=false] queue commands instead of applying immediately
     * @param {number} [options.maxDeltaTime=0.05] clamp to survive tab-switches
     * @param {number} [options.timeScale=1]
     * @param {boolean} [options.debug=false]
     * @param {object} [options.disposer] Project A.G.Y core/disposerV2 instance
     * @param {number} [options.groundY=null] default collision floor
     */
    constructor(options = {}) {
        this.uid = ++_systemUid;
        this.options = options;
        this.debug = !!options.debug;
        this.disposed = false;

        /* ---- core stores ---- */
        this.pool = new ParticlePool({ maxParticles: options.maxTotalParticles ?? 60000 });
        this.materials = new MaterialLibrary({ textureFactory: options.textureFactory });
        this.cursors = new ParticleCursorPool(options.cursorPoolSize ?? 64);

        /* ---- commands ---- */
        this.commands = new CommandBuffer(options.commandBufferCapacity ?? 4096);
        this.dispatcher = new CommandDispatcher({ system: this });
        /** When true, `dispatch()` queues instead of applying. */
        this.record = !!options.record;

        /* ---- emitters ---- */
        /** @type {ParticleEmitter[]} */
        this.emitters = [];
        this.emittersById = new Map();
        this.emittersByName = new Map();
        this._toRemove = [];

        /* ---- global simulation fields ---- */
        this.gravity = vec3(this, 0, options.gravityY ?? -9.81, 0);
        this.wind = vec3(this, 0, 0, 0);
        this.groundY = options.groundY !== undefined ? options.groundY : null;
        this.timeScale = options.timeScale ?? 1;
        this.maxDeltaTime = options.maxDeltaTime ?? 0.05;
        this.elapsedTime = 0;
        this.frameCount = 0;
        this.paused = false;

        /* ---- rendering ---- */
        /** @type {Array<import('./render/RendererAdapter.js').RendererAdapter>} */
        this.renderers = [];
        this._batches = [];
        this._batchIndex = new Map();
        this._batchesValid = false;
        this.depthSortEmitters = true;

        /* ---- perf ---- */
        this.perf = {
            updateMs: 0,
            renderMs: 0,
            frameMs: 0,
            fps: 0,
            drawCalls: 0,
            stateChanges: 0,
            instances: 0,
            trailInstances: 0,
            _fpsAccum: 0,
            _fpsFrames: 0,
        };

        /* ---- hooks ---- */
        this.onEmitterCreated = null;
        this.onEmitterDestroyed = null;

        /* ---- disposer integration ---- */
        this.disposer = options.disposer || null;
        if (this.disposer) registerWithDisposer(this.disposer, this);

        /* ---- scratch reused by _sortedForDepth / render ---- */
        this._depthKeys = null;
        this._viewPos = { x: 0, y: 0, z: 0 };
    }

    /** High-resolution clock used for per-emitter profiling. */
    now() { return _now(); }

    /* ====================================================================== */
    /* Emitter lifecycle                                                       */
    /* ====================================================================== */

    /**
     * Create an emitter.
     *
     * ```js
     * const fx = system.createEmitter('swordSpark');                 // preset by name
     * const fx = system.createEmitter({ emissionRate: 40 });         // raw config
     * const fx = system.createEmitter(ParticlePresets.dust(), 'dust');
     * ```
     *
     * @param {string|object|Function} [presetOrConfig]
     * @param {string} [name]
     * @returns {ParticleEmitter}
     */
    createEmitter(presetOrConfig, name) {
        if (this.disposed) throw new Error('[ParticleSystem] system is disposed');

        let config = {};
        if (typeof presetOrConfig === 'string') {
            config = PresetRegistry.create(presetOrConfig);
            if (!config) throw new Error(`[ParticleSystem] unknown particle preset "${presetOrConfig}"`);
            name = name || presetOrConfig;
        } else if (typeof presetOrConfig === 'function') {
            config = presetOrConfig() || {};
        } else if (presetOrConfig && typeof presetOrConfig === 'object') {
            config = presetOrConfig;
        }
        if (name) config = { ...config, name };

        const emitter = new ParticleEmitter(this, config, config.name);
        this.emitters.push(emitter);
        this.emittersById.set(emitter.id, emitter);
        if (emitter.name) {
            const bucket = this.emittersByName.get(emitter.name);
            if (bucket) bucket.push(emitter);
            else this.emittersByName.set(emitter.name, [emitter]);
        }
        this.invalidateBatches();
        if (this.onEmitterCreated) this.onEmitterCreated(emitter);
        if (this.disposer) registerWithDisposer(this.disposer, emitter);
        return emitter;
    }

    /**
     * Create + play a one-shot emitter that destroys itself when finished.
     * This is the workhorse for gameplay: `system.oneShot('explosion', pos)`.
     * @returns {ParticleEmitter}
     */
    oneShot(presetOrConfig, position, direction, overrides) {
        let config = typeof presetOrConfig === 'string'
            ? PresetRegistry.create(presetOrConfig)
            : (typeof presetOrConfig === 'function' ? presetOrConfig() : { ...presetOrConfig });
        if (!config) throw new Error(`[ParticleSystem] unknown preset "${presetOrConfig}"`);
        if (overrides) config = { ...config, ...overrides };
        if (position !== undefined) config.position = position;
        if (direction !== undefined) config.direction = direction;
        config.autoDestroy = true;
        config.loop = false;
        if (!Number.isFinite(config.duration)) config.duration = estimateOneShotDuration(config);
        const e = this.createEmitter(config);
        e.play();
        return e;
    }

    /** Fire a preset as an instant burst at a position, with no continuous emission. */
    burstAt(presetOrConfig, position, count, direction) {
        const e = this.oneShot(presetOrConfig, position, direction);
        if (count) { e.clearBursts(); e.emissionRate(0); e.burst(count); }
        return e;
    }

    /** Look up an emitter by instance, id, or name. */
    getEmitter(key) {
        if (key instanceof ParticleEmitter) return key;
        if (typeof key === 'number') return this.emittersById.get(key) || null;
        if (typeof key === 'string') {
            const bucket = this.emittersByName.get(key);
            return bucket && bucket.length ? bucket[0] : null;
        }
        return null;
    }

    /** All emitters sharing a name. Returned array is reused — do not store it. */
    getEmitters(name) {
        return this.emittersByName.get(name) || EMPTY_LIST;
    }

    /**
     * Command target resolution. Accepts an emitter, an id, a name, or a
     * Particle cursor.
     */
    resolve(target) {
        if (!target) return null;
        if (target instanceof ParticleEmitter) return target.destroyed ? null : target;
        if (typeof target === 'number') {
            const e = this.emittersById.get(target);
            return e && !e.destroyed ? e : null;
        }
        if (typeof target === 'string') return this.getEmitter(target);
        if (target.emitter) return target.emitter;      // Particle cursor
        return null;
    }

    /**
     * Destroy an emitter and release everything it holds.
     * @param {ParticleEmitter|number|string} target
     * @param {boolean} [immediate=true] false = let particles finish, then destroy
     */
    destroyEmitter(target, immediate = true) {
        const emitter = this.resolve(target);
        if (!emitter || emitter.destroyed) return false;
        if (!immediate) {
            emitter.stop();
            emitter.autoDestroy = true;
            return false;
        }
        this._toRemove.push(emitter);
        return true;
    }

    _flushRemovals() {
        if (this._toRemove.length === 0) return;
        for (let i = 0; i < this._toRemove.length; i++) {
            const e = this._toRemove[i];
            this.disposer?.unregister?.(e);
            e._release();
            const idx = this.emitters.indexOf(e);
            if (idx >= 0) {
                this.emitters[idx] = this.emitters[this.emitters.length - 1];
                this.emitters.pop();
            }
            this.emittersById.delete(e.id);
            const bucket = this.emittersByName.get(e.name);
            if (bucket) {
                const bi = bucket.indexOf(e);
                if (bi >= 0) bucket.splice(bi, 1);
                if (bucket.length === 0) this.emittersByName.delete(e.name);
            }
            if (this.onEmitterDestroyed) this.onEmitterDestroyed(e);
        }
        this._toRemove.length = 0;
        this.invalidateBatches();
    }

    /** Mark an emitter as needing simulation even though it isn't "playing". */
    _markActive() { /* emitters are always ticked; kept for API symmetry */ }

    /** Kill every particle of every emitter, keep the emitters. */
    clearAll() {
        for (let i = 0; i < this.emitters.length; i++) this.emitters[i].clear();
        return this;
    }

    /** Destroy every emitter. */
    destroyAllEmitters() {
        for (let i = 0; i < this.emitters.length; i++) this._toRemove.push(this.emitters[i]);
        this._flushRemovals();
        return this;
    }

    /* ====================================================================== */
    /* Global fields                                                           */
    /* ====================================================================== */

    setWind(x, y, z) { this.wind.set(x, y, z); return this; }
    setGravity(x, y, z) { this.gravity.set(x, y, z); return this; }
    setGroundY(y) { this.groundY = y; return this; }
    setTimeScale(s) { this.timeScale = s; return this; }

    /**
     * Set the hard ceiling on total live particle slots across ALL emitters.
     * This raises/lowers the budget — it does not pre-allocate it. The pool
     * grows on demand up to this number and refuses to go past it.
     */
    setMaxTotalParticles(n) {
        this.pool.maxParticles = Math.max(1, n | 0);
        this.invalidateBatches();
        return this;
    }

    /** Forbid/allow the pool from growing beyond its current capacity. */
    setPoolGrowth(allowed) { this.pool.allowGrowth = !!allowed; return this; }

    /* ====================================================================== */
    /* Commands                                                                */
    /* ====================================================================== */

    /**
     * Dispatch a command.
     *
     * ```js
     * system.dispatch(CMD.SET_EMISSION_RATE, fx, 120);
     * system.dispatch(CMD.SET_COLOR_OVER_LIFE, fx, 0, 0, 0, 0, ['#fff', '#f80']);
     * ```
     *
     * When `system.record` is true the call is queued into the pooled ring
     * buffer instead and replayed at the start of the next `update()`.
     *
     * @param {number} op
     * @param {*} target emitter | id | name | Particle cursor
     */
    dispatch(op, target = null, a = 0, b = 0, c = 0, d = 0, obj = null, obj2 = null) {
        if (this.record) {
            const rec = this.commands.acquire();
            rec.op = op; rec.target = target;
            rec.a = a; rec.b = b; rec.c = c; rec.d = d;
            rec.obj = obj; rec.obj2 = obj2;
            rec.time = this.elapsedTime;
            return rec;
        }
        return this._execute(op, target, a, b, c, d, obj, obj2);
    }

    /** Apply a command immediately, bypassing the queue. */
    execute(op, target = null, a = 0, b = 0, c = 0, d = 0, obj = null, obj2 = null) {
        return this._execute(op, target, a, b, c, d, obj, obj2);
    }

    _execute(op, target, a, b, c, d, obj, obj2) {
        _sharedRecord.op = op;
        _sharedRecord.target = target;
        _sharedRecord.a = a; _sharedRecord.b = b; _sharedRecord.c = c; _sharedRecord.d = d;
        _sharedRecord.obj = obj; _sharedRecord.obj2 = obj2;
        const ok = this.dispatcher.execute(_sharedRecord);
        if (!ok && this.debug) console.warn(`[ParticleSystem] command ${commandName(op)} not applied`);
        _sharedRecord.target = null; _sharedRecord.obj = null; _sharedRecord.obj2 = null;
        return ok;
    }

    /** Named shortcuts so gameplay code never needs the numeric enum. */
    get cmd() {
        return this._cmdProxy || (this._cmdProxy = buildCommandProxy(this));
    }

    /** Start recording commands into the ring buffer. */
    startRecording() { this.record = true; this.commands.clear(); return this; }

    /** Stop recording and flush everything queued. */
    stopRecording() {
        this.record = false;
        this.flushCommands();
        return this;
    }

    flushCommands() {
        this.commands.flush((rec) => this.dispatcher.execute(rec));
        return this;
    }

    /* ====================================================================== */
    /* Update                                                                  */
    /* ====================================================================== */

    /**
     * Advance the whole simulation. Call once per frame, BEFORE render().
     * @param {number} dt seconds since the last call (unscaled)
     */
    update(dt) {
        if (this.disposed) return this;
        const t0 = _now();

        if (this.commands.length > 0) this.flushCommands();
        this._flushRemovals();

        if (dt === undefined || dt === null) dt = 1 / 60;
        if (!Number.isFinite(dt) || dt < 0) dt = 0;
        if (dt > 0) {
            // Rolling FPS over ~0.5 s, measured on raw frame time.
            this.perf._fpsAccum += dt;
            this.perf._fpsFrames++;
            if (this.perf._fpsAccum >= 0.5) {
                this.perf.fps = Math.round(this.perf._fpsFrames / this.perf._fpsAccum);
                this.perf._fpsAccum = 0;
                this.perf._fpsFrames = 0;
            }
        }
        if (dt > this.maxDeltaTime) dt = this.maxDeltaTime;
        dt *= this.timeScale;
        if (this.paused) dt = 0;

        this.elapsedTime += dt;
        this.frameCount++;

        const emitters = this.emitters;
        let live = 0;
        for (let i = 0; i < emitters.length; i++) {
            const e = emitters[i];
            if (e.destroyed) continue;
            e.update(dt);
            live += e.count;
        }
        this._flushRemovals();

        this.pool.liveCount = live;
        if (live > this.pool.peakLive) this.pool.peakLive = live;

        this.perf.updateMs = _now() - t0;
        return this;
    }

    /* ====================================================================== */
    /* Batching                                                                */
    /* ====================================================================== */

    invalidateBatches() { this._batchesValid = false; }

    notifyRendererEmitterRemoved(emitter) {
        for (let i = 0; i < this.renderers.length; i++) {
            const r = this.renderers[i];
            if (typeof r.onEmitterRemoved === 'function') r.onEmitterRemoved(emitter);
        }
        this.invalidateBatches();
    }

    /**
     * Group visible emitters by material key. Emitters sharing a material are
     * drawn back-to-back with ONE state change, which is where the batching
     * win actually comes from.
     */
    _rebuildBatches() {
        this._batches.length = 0;
        this._batchIndex.clear();
        const emitters = this.emitters;
        for (let i = 0; i < emitters.length; i++) {
            const e = emitters[i];
            if (e.destroyed || !e.visible || !e.enabled || !e.material) continue;
            const key = `${e.material.key}#${e.renderLayer}`;
            let batch = this._batchIndex.get(key);
            if (!batch) {
                batch = {
                    key,
                    material: e.material,
                    layer: e.renderLayer,
                    order: e.material.renderOrder,
                    emitters: [],
                    depthSorted: false,
                };
                this._batchIndex.set(key, batch);
                this._batches.push(batch);
            }
            batch.emitters.push(e);
        }
        // Opaque-ish/additive batches first, then by layer, then render order.
        this._batches.sort(compareBatches);
        this._batchesValid = true;
    }

    get batches() {
        if (!this._batchesValid) this._rebuildBatches();
        return this._batches;
    }

    /* ====================================================================== */
    /* Renderers                                                               */
    /* ====================================================================== */

    /**
     * Attach a renderer adapter (WebGLParticleRenderer, ThreeParticleRenderer,
     * or anything implementing render/RendererAdapter.js).
     */
    addRenderer(renderer, options = {}) {
        if (!renderer) return this;
        if (typeof renderer.init === 'function') renderer.init(this, options);
        this.renderers.push(renderer);
        this.invalidateBatches();
        return renderer;
    }

    removeRenderer(renderer) {
        const i = this.renderers.indexOf(renderer);
        if (i >= 0) this.renderers.splice(i, 1);
        if (typeof renderer.dispose === 'function') renderer.dispose();
        return this;
    }

    get renderer() { return this.renderers[0] || null; }

    /**
     * Draw every visible emitter through every attached renderer.
     * @param {object} camera see render/RendererAdapter.js for the contract
     */
    render(camera) {
        if (this.disposed || this.renderers.length === 0 || !camera) return 0;
        const t0 = _now();

        const batches = this.batches;
        let draws = 0, instances = 0, trails = 0, stateChanges = 0;

        const vp = camera.position || this._viewPos;
        this._viewPos.x = vp ? vp.x : 0;
        this._viewPos.y = vp ? vp.y : 0;
        this._viewPos.z = vp ? vp.z : 0;

        for (let r = 0; r < this.renderers.length; r++) {
            const renderer = this.renderers[r];
            renderer.beginFrame(camera, this);
            for (let b = 0; b < batches.length; b++) {
                const batch = batches[b];
                const rawList = batch.emitters;
                // Avoid sorting empty batches even when the rest of the system is busy.
                let first = 0;
                while (first < rawList.length && rawList[first].count === 0) first++;
                if (first === rawList.length) continue;
                let bound = false;
                const list = this.depthSortEmitters ? this._sortedForDepth(batch, this._viewPos) : rawList;
                for (let i = 0; i < list.length; i++) {
                    const e = list[i];
                    if (e.count === 0) continue;
                    const data = e.getRenderData(this._viewPos);
                    if (!data.visible || (camera.frustum?.planes && !emitterInView(data, camera.frustum))) continue;
                    if (!bound) {
                        stateChanges += renderer.setMaterial(batch.material, camera) ? 1 : 0;
                        bound = true;
                    }
                    draws += renderer.drawEmitter(data, camera);
                    instances += data.count;
                    trails += data.trailCount;
                }
            }
            renderer.endFrame(camera, this);
        }

        this.perf.renderMs = _now() - t0;
        this.perf.drawCalls = draws;
        this.perf.stateChanges = stateChanges;
        this.perf.instances = instances;
        this.perf.trailInstances = trails;
        this.perf.frameMs = this.perf.updateMs + this.perf.renderMs;
        return draws;
    }

    /**
     * Reorder a batch's emitters back-to-front, in place, with no allocation.
     * Additive blending is order-independent so those batches are left alone —
     * most particle-heavy effects are additive, so this normally costs nothing.
     */
    _sortedForDepth(batch, viewPos) {
        const list = batch.emitters;
        const n = list.length;
        if (n < 2 || batch.material.blendMode === 'add') return list;

        let keys = this._depthKeys;
        if (!keys || keys.length < n) { keys = this._depthKeys = new Float32Array(Math.max(n, 32)); }
        for (let i = 0; i < n; i++) {
            const e = list[i];
            const dx = e.position.x - viewPos.x;
            const dy = e.position.y - viewPos.y;
            const dz = e.position.z - viewPos.z;
            keys[i] = dx * dx + dy * dy + dz * dz;
        }
        // Insertion sort on (list, keys) together. Batch sizes are small and
        // the previous frame's order is nearly sorted, so this is ~O(n).
        for (let i = 1; i < n; i++) {
            const key = keys[i];
            const val = list[i];
            let j = i - 1;
            while (j >= 0 && keys[j] < key) { keys[j + 1] = keys[j]; list[j + 1] = list[j]; j--; }
            keys[j + 1] = key;
            list[j + 1] = val;
        }
        return list;
    }

    /* ====================================================================== */
    /* Stats / debug                                                           */
    /* ====================================================================== */

    stats() {
        const pool = this.pool.stats();
        const mat = this.materials.stats();
        let playing = 0, trailing = 0;
        for (let i = 0; i < this.emitters.length; i++) {
            if (this.emitters[i].isPlaying) playing++;
            if (this.emitters[i].trail.enabled) trailing++;
        }
        return {
            emitters: this.emitters.length,
            playing,
            trailing,
            particles: pool.live,
            peakParticles: pool.peakLive,
            capacity: pool.capacity,
            reserved: pool.reserved,
            spawnedTotal: pool.spawnedTotal,
            killedTotal: pool.killedTotal,
            poolMB: pool.particleMB,
            trailMB: Math.round((pool.trailHistoryMB + pool.trailInstanceMB) * 100) / 100,
            materials: mat.materials,
            textures: mat.textures,
            batches: this.batches.length,
            drawCalls: this.perf.drawCalls,
            stateChanges: this.perf.stateChanges,
            instances: this.perf.instances,
            trailInstances: this.perf.trailInstances,
            updateMs: Math.round(this.perf.updateMs * 100) / 100,
            renderMs: Math.round(this.perf.renderMs * 100) / 100,
            commands: this.commands.stats(),
        };
    }

    /** Human-readable dump for the console. */
    describe() {
        const lines = [`ParticleSystem #${this.uid} — ${this.emitters.length} emitters, ${this.pool.liveCount} live particles`];
        for (const e of this.emitters) {
            lines.push(`  ${e.name.padEnd(22)} ${String(e.count).padStart(5)}/${String(e.capacity).padEnd(5)} ` +
                `${e.shape.type.padEnd(11)} ${e.material ? e.material.blendMode : '-'.padEnd(6)} ` +
                `${e.isPlaying ? 'playing' : e.finished ? 'finished' : 'idle'}`);
        }
        return lines.join('\n');
    }

    /* ====================================================================== */
    /* Teardown                                                                */
    /* ====================================================================== */

    /** Release every GPU and CPU resource owned by the system. */
    dispose() {
        if (this.disposed) return;
        this.destroyAllEmitters();
        for (let i = 0; i < this.renderers.length; i++) {
            const r = this.renderers[i];
            if (typeof r.dispose === 'function') r.dispose();
        }
        this.renderers.length = 0;
        this.materials.dispose();
        this.cursors.dispose();
        this.commands.clear();
        this.pool.dispose();
        this.emitters.length = 0;
        this.emittersById.clear();
        this.emittersByName.clear();
        this._batches.length = 0;
        this._batchIndex.clear();
        this.disposer = null;
        this.disposed = true;
    }

    /** Alias used by core/disposerV2 style registrars. */
    destroy() { this.dispose(); }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const EMPTY_LIST = Object.freeze([]);

/** One record reused by `execute()` so immediate commands never allocate. */
const _sharedRecord = { op: 0, target: null, a: 0, b: 0, c: 0, d: 0, obj: null, obj2: null, time: 0 };

/**
 * A one-shot must have a FINITE duration or `autoDestroy` can never fire.
 * Derive one from the burst schedule when the preset loops forever.
 */
function estimateOneShotDuration(config) {
    let d = 0;
    if (Array.isArray(config.bursts)) {
        for (const b of config.bursts) {
            const end = (b.time || 0) + (b.interval || 0) * Math.max(0, (b.cycles || 1) - 1);
            if (end > d) d = end;
        }
    }
    const life = Array.isArray(config.lifetime) ? config.lifetime[1]
        : (config.lifetime && typeof config.lifetime === 'object' ? config.lifetime.max : config.lifetime);
    if (typeof life === 'number' && life > 0) d += life;
    return d > 0 ? d + 0.05 : 2;
}

function compareBatches(a, b) {
    if (a.layer !== b.layer) return a.layer - b.layer;
    if (a.order !== b.order) return a.order - b.order;
    // Additive last is wrong; additive first keeps bright cores readable.
    const aa = a.material.blendMode === 'add' ? 0 : 1;
    const bb = b.material.blendMode === 'add' ? 0 : 1;
    return aa - bb;
}

/**
 * Duck-typed disposer registration. Project A.G.Y's `core/disposerV2.js` can
 * expose any of these shapes and it will be used; otherwise we no-op.
 */
export function registerWithDisposer(disposer, disposable) {
    if (!disposer || !disposable) return false;
    if (typeof disposer.register === 'function') { disposer.register(disposable); return true; }
    if (typeof disposer.add === 'function') { disposer.add(disposable); return true; }
    if (typeof disposer.track === 'function') { disposer.track(disposable); return true; }
    if (typeof disposer.manage === 'function') { disposer.manage(disposable); return true; }
    return false;
}

/**
 * Build `system.cmd.SET_POSITION(emitter, x, y, z)` style helpers — one bound
 * closure per command name, created lazily and cached.
 */
function buildCommandProxy(system) {
    const proxy = Object.create(null);
    for (const name of Object.keys(CMD)) {
        const op = CMD[name];
        // SET_EMISSION_RATE → setEmissionRate
        const camel = name.toLowerCase().replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
        const fn = (target, a, b, c, d, obj, obj2) => system.dispatch(op, target, a ?? 0, b ?? 0, c ?? 0, d ?? 0, obj ?? null, obj2 ?? null);
        proxy[name] = fn;
        proxy[camel] = fn;
    }
    return proxy;
}

export { CMD, ParticleCommand, SortMode, commandName };
export default ParticleSystem;
