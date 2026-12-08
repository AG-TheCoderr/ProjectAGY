/**
 * Explosion.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * A layered detonation: flash → fireball → shockwave → debris → smoke →
 * embers. Six emitters, one verb.
 *
 * Usage:
 * ```js
 * const boom = new Explosion(system);
 * boom.detonate(hitPoint, { scale: 1.6, color: '#ff9a2e' });
 *
 * // or, cheaper, for distant/background blasts:
 * boom.detonate(hitPoint, { smoke: false, debris: false, intensity: 0.6 });
 * ```
 *
 * @module particle/effects/Explosion
 */

import { EffectBase } from './EffectBase.js';
import { TAU } from '../ParticleMath.js';

export class Explosion extends EffectBase {
    static effectName = 'explosion';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: true,
        scale: 1,
        smoke: true,
        debris: true,
        embers: true,
        shockwave: true,
        groundY: 0,
        color: null,
    };

    _build(options) {
        const groundY = options.groundY ?? 0;

        /* 1. Flash — the one-frame white punch that sells the blast. */
        this.flash = this.addEmitter('flash', {
            name: 'explosion_flash',
            duration: 0.3,
            lifetime: [0.06, 0.16],
            size: [0.9, 2.2],
            shape: { type: 'sphere', radius: 0.15, randomDirection: 0.4 },
            drag: 9,
            colorOverLife: ['#ffffff', '#fff4cf', '#ffc46b'],
            material: { name: 'explosion_flash', texture: 'flare', blendMode: 'add' },
            renderLayer: 14,
        }, 'explosion_flash');
        this.flash.clearBursts();

        /* 2. Fireball — the main body. */
        this.fireball = this.addEmitter('explosion', { name: 'explosion_fireball' }, 'explosion_fireball');
        this.fireball.clearBursts();

        /* 3. Shockwave — a flat ring racing outward along the ground. */
        if (options.shockwave !== false) {
            this.shock = this.addEmitter('shockwave', {
                name: 'explosion_shock',
                position: { x: 0, y: groundY + 0.05, z: 0 },
            }, 'explosion_shock');
            this.shock.clearBursts();
        }

        /* 4. Debris — heavy sparks with gravity and ground bounce. */
        if (options.debris !== false) {
            this.debris = this.addEmitter({
                name: 'explosion_debris',
                shape: { type: 'sphere', radius: 0.2, alignToDirection: true, randomDirection: 0.35 },
                emissionRate: 0,
                duration: 2.4,
                loop: false,
                maxParticles: 320,
                lifetime: [0.6, 1.5],
                speed: [4, 12],
                size: [0.03, 0.09],
                rotation: [0, TAU],
                rotationSpeed: [-14, 14],
                alpha: 1,
                drag: 0.55,
                gravity: -11,
                sizeOverLife: [0.7, 1.1, 0.9, 0.3, 0],
                alphaOverLife: [1, 0.95, 0.7, 0.25, 0],
                colorOverLife: ['#fff0c0', '#ffb347', '#ff5f1f', '#7a2b0c'],
                collision: { enabled: true, groundY, bounce: 0.42, friction: 0.35, radius: 0.02, dieOnRest: 0.5 },
                randomize: { position: 0.08, velocity: 2.6, scale: 0.6 },
                trail: { enabled: true, length: 5, width: 0.03, interval: 1 / 40, falloff: 2.2 },
                material: { name: 'explosion_debris', texture: 'ember', blendMode: 'add' },
                orientation: 'stretch',
                stretchScale: 0.035,
                maxStretch: 2.6,
                renderLayer: 9,
            }, 'explosion_debris');
            this.debris.clearBursts();
        }

        /* 5. Smoke — the lingering column. Sorted back-to-front for correct alpha. */
        if (options.smoke !== false) {
            this.smoke = this.addEmitter('explosionSmoke', { name: 'explosion_smoke' }, 'explosion_smoke');
            this.smoke.clearBursts();
        }

        /* 6. Embers — slow floaters that keep the crater alive for a moment. */
        if (options.embers !== false) {
            this.embers = this.addEmitter({
                name: 'explosion_embers',
                shape: { type: 'sphere', radius: 0.5, alignToDirection: true },
                emissionRate: 0,
                duration: 3.0,
                loop: false,
                maxParticles: 220,
                lifetime: [1.2, 2.6],
                speed: [0.4, 1.8],
                size: [0.025, 0.075],
                rotation: [0, TAU],
                rotationSpeed: [-2, 2],
                alpha: 1,
                drag: 1.2,
                gravity: 0.7,
                sizeOverLife: [0.3, 1, 0.85, 0.2, 0],
                alphaOverLife: [0, 0.95, 0.7, 0.25, 0],
                colorOverLife: ['#ffe9a8', '#ff9a2e', '#e0410f', '#4a1a08'],
                turbulence: { strength: 1.3, scale: 0.5, speed: 1.1 },
                randomize: { position: 0.2, velocity: 0.6, scale: 0.6 },
                material: { name: 'explosion_embers', texture: 'ember', blendMode: 'add' },
                orientation: 'billboard',
                renderLayer: 8,
            }, 'explosion_embers');
            this.embers.clearBursts();
        }

        if (options.color) this.setTint(options.color);
        if (options.scale && options.scale !== 1) this.setScale(options.scale);
    }

    /**
     * Detonate.
     * @param {{x,y,z}} position blast centre
     * @param {object} [opts] `{scale, intensity, color, groundY, direction}`
     */
    detonate(position, opts = {}) {
        if (this.disposed) return this;
        const scale = opts.scale ?? 1;
        const intensity = opts.intensity ?? 1;

        if (opts.color) this.setTint(opts.color);
        this.setIntensity(intensity, scale);

        const groundY = opts.groundY ?? this.options.groundY ?? 0;
        const p = position || this.position;

        this.flash.position(p);
        this.fireball.position(p);
        if (this.shock) this.shock.position({ x: p.x, y: Math.max(groundY + 0.05, p.y - 0.2), z: p.z });
        if (this.debris) {
            this.debris.position(p);
            this.debris.collision({ enabled: true, groundY, bounce: 0.42, friction: 0.35, radius: 0.02, dieOnRest: 0.5 });
        }
        if (this.smoke) this.smoke.position({ x: p.x, y: p.y + 0.15 * scale, z: p.z });
        if (this.embers) this.embers.position(p);

        if (opts.direction) this.setDirection(opts.direction);

        this._finished = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) {
            e.clearBursts();
            e.reset();
            e.onFinish = () => this._onEmitterFinished();
            e.play();
        }

        const n = (base) => Math.max(1, Math.round(base * intensity));
        this.flash.emit(n(6));
        this.fireball.emit(n(96));
        if (this.shock) this.shock.emit(n(44));
        if (this.debris) this.debris.emit(n(48));
        if (this.smoke) this.smoke.addBurst(0.06, n(26));
        if (this.embers) this.embers.emit(n(40));

        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /** Alias used by damage/ability code. */
    explode(position, opts) { return this.detonate(position, opts); }
}

export default Explosion;
