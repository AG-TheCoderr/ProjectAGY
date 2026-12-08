/**
 * EffectBase.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Shared base for every composed effect in `particle/effects/`.
 *
 * An EFFECT is not a particle type — it is a small, named group of emitters
 * plus the verbs gameplay code actually wants (`swing()`, `detonate()`,
 * `cast()`, `fire()`). Effects own their emitters, so disposing an effect
 * disposes exactly the GPU/CPU resources it created and nothing else.
 *
 * The base class holds all the plumbing (creation, transport, attachment,
 * completion, disposal) so subclasses contain ONLY configuration.
 *
 * @module particle/effects/EffectBase
 */

import { PresetRegistry, mergeConfig } from '../ParticlePresets.js';
import { registerWithDisposer } from '../ParticleSystem.js';
import { parseColor, clamp, Gradient } from '../ParticleMath.js';

const _tmpColor = { r: 1, g: 1, b: 1 };

export class EffectBase {
    /** Override in subclasses. Used for naming and debugging. */
    static effectName = 'effect';

    /** Override in subclasses: defaults merged under user-supplied options. */
    static defaultOptions = {};

    /**
     * @param {import('../ParticleSystem.js').ParticleSystem} system
     * @param {object} [options]
     * @param {{x,y,z}|object} [options.position]
     * @param {{x,y,z}|object} [options.direction]
     * @param {object} [options.attachTo] entity to follow
     * @param {number} [options.intensity=1] scales counts, sizes and speeds
     * @param {number} [options.scale=1] uniform size multiplier
     * @param {string|number|number[]} [options.tint] multiplied into every emitter's start colour
     * @param {boolean} [options.autoDestroy=true] destroy the effect once every emitter has finished
     * @param {boolean} [options.autoPlay=true] play immediately on construction
     * @param {(effect:EffectBase)=>void} [options.onFinish]
     */
    constructor(system, options = {}) {
        if (!system) throw new Error(`[${this.constructor.effectName}] a ParticleSystem instance is required`);
        options = { ...(this.constructor.defaultOptions || {}), ...options };
        this.system = system;
        this.name = options.name || this.constructor.effectName;
        this.options = options;

        /** @type {import('../ParticleEmitter.js').ParticleEmitter[]} */
        this.emitters = [];
        this.disposed = false;

        this.position = { x: 0, y: 0, z: 0 };
        this.direction = { x: 0, y: 1, z: 0 };
        this.intensity = options.intensity ?? 1;
        this.scale = options.scale ?? 1;
        this.tint = options.tint ?? null;

        this.autoDestroy = options.autoDestroy !== undefined ? !!options.autoDestroy : true;
        this.onFinish = options.onFinish || null;
        this.onTrigger = options.onTrigger || null;

        this._pending = 0;
        this._finished = false;
        this._triggered = false;

        this._build(options);

        if (options.position) this.setPosition(options.position);
        if (options.direction) this.setDirection(options.direction);
        if (options.tint) this.setTint(options.tint);
        if (options.intensity !== undefined || options.scale !== undefined) {
            this.setIntensity(this.intensity, this.scale);
        }
        if (options.attachTo) this.attachTo(options.attachTo, options.attach || options);

        this._pending = this.emitters.length;
        for (const e of this.emitters) {
            e.onFinish = () => this._onEmitterFinished();
        }

        registerWithDisposer(system.disposer, this);
        if (options.autoPlay !== false) this.play();
    }

    /* ====================================================================== */
    /* Construction helpers for subclasses                                     */
    /* ====================================================================== */

    /** Override: create this effect's emitters. */
    _build() { /* no-op */ }

    /**
     * Create an emitter from a registered preset plus overrides and adopt it.
     * @param {string|object} preset preset name or a raw config object
     * @param {object} [overrides]
     * @param {string} [name]
     */
    addEmitter(preset, overrides, name) {
        if (this.disposed) return null;
        let config;
        if (typeof preset === 'string') {
            config = PresetRegistry.create(preset, overrides);
            if (!config) throw new Error(`[${this.name}] unknown preset "${preset}"`);
        } else {
            config = mergeConfig(preset || {}, overrides);
        }
        if (name) config.name = name;
        else if (!config.name) config.name = `${this.name}_${this.emitters.length}`;

        config.position = config.position || { ...this.position };
        config.direction = config.direction || { ...this.direction };
        config.autoDestroy = false;   // the EFFECT owns teardown, not the emitter

        const emitter = this.system.createEmitter(config);
        this.emitters.push(emitter);
        return emitter;
    }

    /** Look up one of this effect's emitters by (partial) name. */
    get(fragment) {
        for (let i = 0; i < this.emitters.length; i++) {
            if (this.emitters[i].name === fragment || this.emitters[i].name.includes(fragment)) return this.emitters[i];
        }
        return null;
    }

    /* ====================================================================== */
    /* Transform                                                               */
    /* ====================================================================== */

    setPosition(p) {
        if (!p) return this;
        const t = p.position || p;
        this.position.x = t.x; this.position.y = t.y; this.position.z = t.z;
        for (const e of this.emitters) {
            if (!e.attachedTo) e.position(this.position);
        }
        return this;
    }

    setDirection(d) {
        if (!d) return this;
        const t = d.direction || d;
        const l = Math.hypot(t.x, t.y, t.z) || 1;
        this.direction.x = t.x / l; this.direction.y = t.y / l; this.direction.z = t.z / l;
        for (const e of this.emitters) {
            if (!e.attachedTo || e.attachInheritRotation === false) e.direction(this.direction);
        }
        return this;
    }

    /** Move the whole effect to `position`, aiming along `direction`. */
    place(position, direction) {
        this.setPosition(position);
        if (direction) this.setDirection(direction);
        return this;
    }

    /**
     * Follow an entity. Every emitter in the effect is attached; offsets are
     * preserved relative to each emitter's current local position.
     */
    attachTo(entity, options = {}) {
        if (!entity) return this;
        for (const e of this.emitters) {
            const local = {
                x: e.position.x - this.position.x,
                y: e.position.y - this.position.y,
                z: e.position.z - this.position.z,
            };
            e.attachTo(entity, {
                offset: options.offset
                    ? { x: local.x + (options.offset.x || 0), y: local.y + (options.offset.y || 0), z: local.z + (options.offset.z || 0) }
                    : local,
                inheritVelocity: options.inheritVelocity,
                inheritRotation: options.inheritRotation,
                bone: options.bone,
                child: options.child,
            });
        }
        this._attached = entity;
        return this;
    }

    detach() {
        for (const e of this.emitters) e.detach();
        this._attached = null;
        return this;
    }

    /* ====================================================================== */
    /* Look                                                                    */
    /* ====================================================================== */

    /**
     * Multiply every emitter's birth-colour ramp by `color`.
     * The original ramp is remembered so repeated tints don't compound.
     */
    setTint(color) {
        if (color == null) return this;
        parseColor(color, _tmpColor);
        this.tint = color;
        for (const e of this.emitters) {
            const base = e._untintedColor || (e._untintedColor = e.startColor);
            const times = base.times;
            const rgb = new Float32Array(times.length * 3);
            for (let i = 0; i < times.length; i++) {
                rgb[i * 3] = clamp(base.rgb[i * 3] * _tmpColor.r * 2.0, 0, 1);
                rgb[i * 3 + 1] = clamp(base.rgb[i * 3 + 1] * _tmpColor.g * 2.0, 0, 1);
                rgb[i * 3 + 2] = clamp(base.rgb[i * 3 + 2] * _tmpColor.b * 2.0, 0, 1);
            }
            e.startColor = new Gradient(Float32Array.from(times), rgb);
        }
        return this;
    }

    /**
     * Uniformly scale the effect's punch.
     * @param {number} intensity multiplies counts, speeds and alpha
     * @param {number} [scale] multiplies sizes and radii
     */
    setIntensity(intensity = 1, scale = this.scale) {
        this.intensity = intensity;
        this.scale = scale;
        for (const e of this.emitters) {
            const b = e._baseTuning || (e._baseTuning = captureTuning(e));
            applyTuning(e, b, intensity, scale);
        }
        return this;
    }

    /** Scale only the geometry (sizes, radii, speeds), leaving counts alone. */
    setScale(scale) { return this.setIntensity(this.intensity, scale); }

    /* ====================================================================== */
    /* Transport — the contract every emitter and effect must expose           */
    /* ====================================================================== */

    play() {
        if (this.disposed) return this;
        this._finished = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) e.play();
        return this;
    }

    pause() {
        for (const e of this.emitters) e.pause();
        return this;
    }

    resume() {
        for (const e of this.emitters) e.resume();
        return this;
    }

    /** Stop emitting, let what is airborne finish. */
    stop() {
        for (const e of this.emitters) e.stop();
        return this;
    }

    /** Stop and wipe every particle immediately. */
    clear() {
        for (const e of this.emitters) e.clear();
        return this;
    }

    /** Rewind to t = 0 and wipe (stays stopped). */
    reset() {
        this._finished = false;
        this._triggered = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) {
            e.reset();
            e.onFinish = () => this._onEmitterFinished();
        }
        return this;
    }

    /** reset() then play(). */
    restart() { return this.reset().play(); }

    /**
     * Release every emitter, material reference, trail slab, entity reference
     * and GPU handle this effect created. Safe to call twice.
     */
    destroy() {
        if (this.disposed) return this;
        this.disposed = true;
        for (let i = 0; i < this.emitters.length; i++) {
            const e = this.emitters[i];
            e.onFinish = null;
            if (!e.destroyed) this.system.destroyEmitter(e, true);
        }
        this.emitters.length = 0;
        this._attached = null;
        this.onFinish = null;
        this.onTrigger = null;
        return this;
    }

    /** Alias so effects can be handed to anything expecting a disposable. */
    dispose() { return this.destroy(); }

    /* ====================================================================== */
    /* State                                                                   */
    /* ====================================================================== */

    get alive() {
        let n = 0;
        for (const e of this.emitters) n += e.count;
        return n;
    }

    get playing() {
        for (const e of this.emitters) if (e.isPlaying) return true;
        return false;
    }

    get finished() { return this._finished; }

    get capacity() {
        let n = 0;
        for (const e of this.emitters) n += e.capacity;
        return n;
    }

    /** Chainable completion hook: `fx.cast(pos).then(() => …)`. */
    then(fn) { this.onFinish = fn; return this; }

    _onEmitterFinished() {
        if (this.disposed) return;
        this._pending--;
        if (this._pending > 0) return;
        this._finished = true;
        const cb = this.onFinish;
        this.onFinish = null;
        if (cb) cb(this);
        if (this.autoDestroy) this.destroy();
    }

    /**
     * Re-fire a one-shot effect without recreating it. Subclasses with a
     * specific verb (`swing`, `detonate`, `cast`, `fire`) override this.
     */
    trigger(position, direction) {
        if (position) this.setPosition(position);
        if (direction) this.setDirection(direction);
        this._triggered = true;
        this._finished = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) {
            e.reset();
            e.onFinish = () => this._onEmitterFinished();
            e.play();
        }
        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    toString() {
        return `[Effect ${this.name} emitters=${this.emitters.length} alive=${this.alive} ${this.disposed ? 'disposed' : this.playing ? 'playing' : 'idle'}]`;
    }
}

/* -------------------------------------------------------------------------- */
/* Intensity tuning                                                            */
/* -------------------------------------------------------------------------- */

function captureTuning(e) {
    const num = (v) => (Array.isArray(v) ? [v[0], v[1]] : v);
    return {
        emissionRate: e.emissionRate.value,
        startSize: num(e.startSize.value),
        startSpeed: num(e.startSpeed.value),
        radius: e.shape.radius,
        radius2: e.shape.radius2,
        shapeScale: { ...e.shape.scale },
        drag: e.drag.value,
        turbulence: e.turbulence.strength,
        noise: e.noise.strength,
        bursts: e.bursts.map((b) => b.count),
    };
}

function applyTuning(e, b, intensity, scale) {
    const k = clamp(intensity, 0, 8);
    const s = clamp(scale, 0.01, 16);

    e.emissionRate(b.emissionRate * k);
    e.startSize(scaleSpec(b.startSize, s));
    e.startSpeed(scaleSpec(b.startSpeed, Math.sqrt(k) * (0.6 + 0.4 * s)));
    e.shape.radius = b.radius * s;
    e.shape.radius2 = b.radius2 * s;
    e.shape.scale.x = b.shapeScale.x * s;
    e.shape.scale.y = b.shapeScale.y * s;
    e.shape.scale.z = b.shapeScale.z * s;
    e.turbulence.strength = b.turbulence * (0.5 + 0.5 * k);
    e.noise.strength = b.noise * (0.5 + 0.5 * k);
    for (let i = 0; i < e.bursts.length && i < b.bursts.length; i++) {
        e.bursts[i].count = Math.max(1, Math.round(b.bursts[i] * k));
    }
    // NOTE: never mutate `e.material` here — materials are shared/refcounted
    // across emitters for batching. Per-effect punch goes through startSize.
}

function scaleSpec(spec, s) {
    if (Array.isArray(spec)) return [spec[0] * s, spec[1] * s];
    if (spec && typeof spec === 'object' && 'min' in spec) return { min: spec.min * s, max: spec.max * s };
    return typeof spec === 'number' ? spec * s : spec;
}

export default EffectBase;
