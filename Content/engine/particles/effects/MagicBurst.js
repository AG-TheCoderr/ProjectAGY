/**
 * MagicBurst.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * A castable spell burst: an expanding shell, a bright core, orbiting motes
 * held by a vortex field, and rising sparks.
 *
 * The colour is a single parameter, so one instance covers every school of
 * magic in the game — fire, frost, arcane, void — without touching the engine.
 *
 * Usage:
 * ```js
 * const burst = new MagicBurst(system);
 * burst.cast(caster.position, { color: '#c04bff', radius: 1.4 });
 *
 * // Charge-up variant: a looping orb that grows while the button is held.
 * const charge = new MagicBurst(system, { mode: 'charge', autoDestroy: false });
 * charge.start(hand.position, { color: '#7cc7ff' });
 * charge.stop();   // releases the burst
 * ```
 *
 * @module particle/effects/MagicBurst
 */

import { EffectBase } from './EffectBase.js';
import { TAU } from '../ParticleMath.js';

export class MagicBurst extends EffectBase {
    static effectName = 'magicBurst';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: true,
        mode: 'burst',       // 'burst' | 'charge'
        radius: 1,
        color: null,
        orbit: true,
        sparks: true,
    };

    /**
     * Per-role tuning for the two modes. Kept as a table so `cast()` can
     * restore finite burst timing after `start()` flipped everything to an
     * infinite loop — otherwise a charge that is cast instead of released
     * would never finish, never auto-destroy, and leak its emitters.
     */
    static burstDuration = { shell: 1.4, core: 0.55, orbit: 1.3, sparks: 1.9 };
    static chargeRate = { shell: 46, core: 60, orbit: 70, sparks: 24 };
    /** How long the flare lasts when a held charge is let go. */
    static releaseDuration = 1.6;

    _build(options) {
        const radius = options.radius ?? 1;
        const D = MagicBurst.burstDuration;
        const R = MagicBurst.chargeRate;
        this.mode = options.mode || 'burst';
        const looping = this.mode === 'charge';
        this._charging = false;

        /* 1. Shell — the expanding sphere of flares. */
        this.shell = this.addEmitter('magicBurst', {
            name: 'magicBurst_shell',
            duration: looping ? Infinity : D.shell,
            loop: looping,
            emissionRate: looping ? R.shell : 0,
            shape: { type: 'shell', radius: 0.08 * radius, alignToDirection: true, randomDirection: 0.12 },
            speed: [2.4 * radius, 5.2 * radius],
        }, 'magicBurst_shell');
        this.shell.clearBursts();

        /* 2. Core — a tight, very bright centre that reads as the source. */
        this.core = this.addEmitter({
            name: 'magicBurst_core',
            shape: { type: 'sphere', radius: 0.05 * radius, randomDirection: 0.3 },
            emissionRate: looping ? R.core : 0,
            duration: looping ? Infinity : D.core,
            loop: looping,
            maxParticles: 160,
            lifetime: [0.16, 0.4],
            speed: [0.2, 1.0],
            size: [0.16 * radius, 0.42 * radius],
            rotation: [0, TAU],
            rotationSpeed: [-1.5, 1.5],
            alpha: 1,
            drag: 3.2,
            gravity: 0,
            sizeOverLife: [0.45, 1.15, 1.3, 0.6, 0],
            alphaOverLife: [0, 1, 0.85, 0.3, 0],
            colorOverLife: ['#ffffff', '#ffffff', '#d8f4ff', '#8fb6ff'],
            randomize: { position: 0.02, velocity: 0.35, scale: 0.4 },
            material: { name: 'magicBurst_core', texture: 'flare', blendMode: 'add', softParticles: true },
            orientation: 'billboard',
            renderLayer: 13,
        }, 'magicBurst_core');
        this.core.clearBursts();

        /* 3. Orbit — motes spiralling around the cast point on a vortex field. */
        if (options.orbit !== false) {
            this.orbit = this.addEmitter({
                name: 'magicBurst_orbit',
                shape: { type: 'ring', radius: 0.55 * radius, radius2: 0.95 * radius, arc: 360 },
                emissionRate: looping ? R.orbit : 0,
                duration: looping ? Infinity : D.orbit,
                loop: looping,
                maxParticles: 320,
                lifetime: [0.6, 1.2],
                speed: [0.5, 1.4],
                size: [0.03, 0.09],
                rotation: [0, TAU],
                alpha: 1,
                drag: 0.5,
                gravity: 0.15,
                forceFields: [{ type: 'vortex', follow: true, radius: 1.8 * radius, strength: 7.5, falloff: 1.3 }],
                noise: { enabled: true, strength: 0.9, scale: 1.6, speed: 1.2, quality: 'curl' },
                sizeOverLife: [0.2, 1, 1.1, 0.4, 0],
                alphaOverLife: [0, 1, 0.9, 0.35, 0],
                colorOverLife: ['#ffffff', '#cfe9ff', '#8f7bff', '#3d2a99'],
                trail: { enabled: true, length: 8, width: 0.03, interval: 1 / 55, falloff: 2.2, widthFalloff: 1.4 },
                randomize: { position: 0.06, velocity: 0.45, scale: 0.6 },
                material: { name: 'magicBurst_orbit', texture: 'glow', blendMode: 'add', softParticles: true },
                orientation: 'billboard',
                renderLayer: 12,
            }, 'magicBurst_orbit');
            this.orbit.clearBursts();
        }

        /* 4. Sparks — slow risers that give the burst a tail. */
        if (options.sparks !== false) {
            this.sparks = this.addEmitter({
                name: 'magicBurst_sparks',
                shape: { type: 'sphere', radius: 0.3 * radius, alignToDirection: true },
                emissionRate: looping ? R.sparks : 0,
                duration: looping ? Infinity : D.sparks,
                loop: looping,
                maxParticles: 200,
                lifetime: [0.8, 1.8],
                speed: [0.4, 1.6],
                size: [0.02, 0.06],
                rotation: [0, TAU],
                rotationSpeed: [-3, 3],
                alpha: 1,
                drag: 1.1,
                gravity: 0.9,
                sizeOverLife: [0.3, 1, 0.9, 0.25, 0],
                alphaOverLife: [0, 0.95, 0.75, 0.2, 0],
                colorOverLife: ['#ffffff', '#e2f2ff', '#a48bff', '#4a2f9c'],
                turbulence: { strength: 1.1, scale: 0.7, speed: 1.3 },
                randomize: { position: 0.08, velocity: 0.5, scale: 0.7 },
                material: { name: 'magicBurst_sparks', texture: 'star', blendMode: 'add' },
                orientation: 'billboard',
                renderLayer: 12,
            }, 'magicBurst_sparks');
            this.sparks.clearBursts();
        }

        if (options.color) this.setTint(options.color);
    }

    /**
     * Cast the burst.
     * @param {{x,y,z}} position cast origin
     * @param {object} [opts] `{color, radius, intensity, direction, count}`
     */
    cast(position, opts = {}) {
        if (this.disposed) return this;
        const intensity = opts.intensity ?? 1;
        const radius = opts.radius ?? this.options.radius ?? 1;

        if (opts.color) this.setTint(opts.color);
        if (position) this.setPosition(position);
        if (opts.direction) this.setDirection(opts.direction);
        this.setIntensity(intensity, radius);

        this._finished = false;
        this._charging = false;
        this.mode = 'burst';
        this._pending = this.emitters.length;
        const D = MagicBurst.burstDuration;
        for (const e of this.emitters) {
            e.loop(false);
            e.clearBursts();
            e.reset();
            // Undo whatever start() did to the timeline.
            if (!Number.isFinite(e.duration.value)) {
                e.duration(this._burstDurationFor(e, D));
            }
            e.emissionRate(0);
            e.onFinish = () => this._onEmitterFinished();
            e.play();
        }

        const n = (base) => Math.max(1, Math.round(base * intensity));
        this.shell.emit(n(70));
        this.shell.addBurst(0.09, n(34));
        this.core.emit(n(14));
        if (this.orbit) this.orbit.emit(n(56));
        if (this.sparks) this.sparks.emit(n(30));

        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /**
     * Charge-up mode: a looping orb that grows while held.
     * @param {{x,y,z}} position usually the caster's hand
     * @param {object} [opts] `{color, intensity}`
     */
    start(position, opts = {}) {
        if (this.disposed) return this;
        this.mode = 'charge';
        if (position) this.setPosition(position);
        if (opts.color) this.setTint(opts.color);
        for (const e of this.emitters) {
            e.loop(true);
            e.duration(Infinity);
            e.clearBursts();
            e.reset();
            e.play();
        }
        const R = MagicBurst.chargeRate;
        this.shell.emissionRate(R.shell);
        this.core.emissionRate(R.core);
        if (this.orbit) this.orbit.emissionRate(R.orbit);
        if (this.sparks) this.sparks.emissionRate(R.sparks);
        this.setIntensity(opts.intensity ?? 0.65, opts.radius ?? 0.7);
        this._charging = true;
        return this;
    }

    /**
     * Release a charge. Ramps the orb up briefly, then fires the full burst.
     * @param {number} [power=1] 0..1+ — how long the button was held
     */
    release(power = 1) {
        if (this.disposed) return this;
        this._charging = false;
        const p = Math.max(0.15, power);
        this.setIntensity(0.5 + p * 1.3, 0.6 + p * 0.9);
        // Let the charge flare for a beat, then convert to a burst.
        this.shell.stop();
        this.core.stop();
        if (this.orbit) this.orbit.stop();
        if (this.sparks) this.sparks.stop();

        for (const e of this.emitters) {
            e.loop(false);
            e.duration(MagicBurst.releaseDuration);
            e.emissionRate(0);
            e.clearBursts();
            e.finished = false;
            e.onFinish = () => this._onEmitterFinished();
        }
        this._pending = this.emitters.length;
        this._finished = false;

        const n = (base) => Math.max(1, Math.round(base * (0.5 + p)));
        this.shell.emit(n(70));
        this.core.emit(n(16));
        if (this.orbit) this.orbit.emit(n(56));
        if (this.sparks) this.sparks.emit(n(30));
        return this;
    }

    /**
     * The finite duration this sub-emitter should have in burst mode, looked up
     * by role and falling back to the longest role so nothing loops forever.
     */
    _burstDurationFor(e, D = MagicBurst.burstDuration) {
        if (e === this.shell) return D.shell;
        if (e === this.core) return D.core;
        if (e === this.orbit) return D.orbit;
        if (e === this.sparks) return D.sparks;
        return Math.max(D.shell, D.core, D.orbit, D.sparks);
    }

    get charging() { return !!this._charging; }

    /** Aliases. */
    burstAt(position, opts) { return this.cast(position, opts); }
    spell(position, opts) { return this.cast(position, opts); }
}

export default MagicBurst;
