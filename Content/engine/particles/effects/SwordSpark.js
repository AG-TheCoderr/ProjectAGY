/**
 * SwordSpark.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Blade effects: a swing trail, a spark cone, and an impact flash.
 *
 * This file contains ZERO particle-engine code and ZERO engine-core changes —
 * it is three emitters wired to two verbs. That is the intended pattern for
 * every gameplay effect in Project A.G.Y.
 *
 * Usage:
 * ```js
 * import { SwordSpark } from './particle/effects/SwordSpark.js';
 *
 * const blade = new SwordSpark(system, {
 *     blade: player.swordNode,   // any Object3D / {position}
 *     swingDuration: 0.18,
 * });
 *
 * // In Slash.js, on the frame the swing starts:
 * blade.swing(sword.position, sword.forward, power);
 *
 * // In Slash.js, when a hit connects:
 * blade.impact(hitPoint, hitNormal, 1.2);
 *
 * // On player death / scene change:
 * blade.destroy();
 * ```
 *
 * @module particle/effects/SwordSpark
 */

import { EffectBase } from './EffectBase.js';
import { TAU } from '../ParticleMath.js';

export class SwordSpark extends EffectBase {
    static effectName = 'swordSpark';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: false,
        swingDuration: 0.18,
        trailRate: 260,
        sparkCount: 24,
        color: null,
    };

    _build(options) {
        this.swingDuration = options.swingDuration ?? 0.18;
        this.sparkCount = options.sparkCount ?? 24;

        /* 1. Swing trail — continuous streaks shed along the blade's path.
              Runs only for the duration of a swing, then stops by itself. */
        this.trail = this.addEmitter({
            name: 'swordSpark_trail',
            shape: { type: 'sphere', radius: 0.05, alignToDirection: false, randomDirection: 0.9 },
            emissionRate: options.trailRate ?? 260,
            duration: this.swingDuration,
            loop: false,
            maxParticles: 320,
            lifetime: [0.09, 0.22],
            speed: [0.4, 1.6],
            size: [0.02, 0.06],
            rotation: [0, TAU],
            alpha: 0.95,
            drag: 3.5,
            gravity: -1.5,
            sizeOverLife: [0.4, 1.1, 0.7, 0],
            alphaOverLife: [0.9, 0.7, 0.3, 0],
            colorOverLife: ['#ffffff', '#fff0bd', '#ffab45', '#ff6a1c'],
            randomize: { position: 0.02, velocity: 0.5, scale: 0.5 },
            material: { name: 'swordSpark_trail', texture: 'spark', blendMode: 'add' },
            orientation: 'stretch',
            stretchScale: 0.09,
            maxStretch: 4,
            renderLayer: 10,
        });

        /* 2. Spark cone — the sharp burst at the start (and on impact). */
        this.sparks = this.addEmitter('swordSpark', { name: 'swordSpark_sparks' }, 'swordSpark_sparks');
        this.sparks.clearBursts();     // we drive bursts manually from swing()/impact()

        /* 3. Impact flash — one bright, very short flare where steel meets something. */
        this.flash = this.addEmitter('flash', {
            name: 'swordSpark_flash',
            duration: 0.22,
            lifetime: [0.05, 0.13],
            size: [0.18, 0.5],
        }, 'swordSpark_flash');
        this.flash.clearBursts();

        if (options.color) this.setTint(options.color);
        if (options.blade) this.attachTo(options.blade, { inheritRotation: !!options.inheritRotation });
    }

    /**
     * Play a swing.
     * @param {{x,y,z}} [position] blade position; defaults to the attached entity
     * @param {{x,y,z}} [direction] blade travel direction
     * @param {number} [power=1] scales spark count, trail rate and size
     */
    swing(position, direction, power = 1) {
        if (this.disposed) return this;
        power = Math.max(0.05, power);

        if (position) this.setPosition(position);
        if (direction) this.setDirection(direction);
        this.setIntensity(power, 0.75 + power * 0.35);

        this._finished = false;

        // Trail runs for exactly one swing, then stops emitting on its own.
        this.trail.duration(this.swingDuration * (0.7 + power * 0.5));
        this.trail.reset().play();

        // Sparks fire as an immediate cone along the swing.
        this.sparks.shape({ type: 'cone', radius: 0.02, angle: 24 + power * 10 });
        this.sparks.reset().play();
        this.sparks.emit(Math.round(this.sparkCount * power));

        this._pending = this.emitters.length;
        for (const e of this.emitters) e.onFinish = () => this._onEmitterFinished();
        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /**
     * Sparks where the blade struck something.
     * @param {{x,y,z}} position contact point
     * @param {{x,y,z}} [normal] surface normal — sparks fly back along it
     * @param {number} [power=1]
     */
    impact(position, normal, power = 1) {
        if (this.disposed) return this;
        power = Math.max(0.05, power);

        const n = normal || this.direction;
        this.sparks.position(position);
        this.sparks.direction(n);
        this.sparks.shape({ type: 'cone', radius: 0.012, angle: 40 });
        this.sparks.reset().play();
        this.sparks.emit(Math.round(16 * power));

        this.flash.position(position);
        this.flash.direction(n);
        this.flash.startSize([0.18 * power, 0.5 * power]);
        this.flash.reset().play();
        this.flash.emit(Math.max(2, Math.round(5 * power)));

        this._finished = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) e.onFinish = () => this._onEmitterFinished();
        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /** Convenience alias matching Slash.js vocabulary. */
    slash(position, direction, power) { return this.swing(position, direction, power); }
    hit(position, normal, power) { return this.impact(position, normal, power); }

    /** Point the effect at a blade node and follow it. */
    setBlade(node) { return this.attachTo(node, { inheritRotation: true }); }
}

export default SwordSpark;
