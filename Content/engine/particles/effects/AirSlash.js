/**
 * AirSlash.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * A travelling crescent of compressed air: bright core, wide blade, and a
 * short mist trail. The whole thing is one forward-moving group of emitters,
 * so `fire()` is the only verb gameplay code needs.
 *
 * Usage:
 * ```js
 * const air = new AirSlash(system, { autoDestroy: true });
 * air.fire(player.position, sword.forward, { speed: 14, color: '#bfe6ff' });
 * ```
 *
 * @module particle/effects/AirSlash
 */

import { EffectBase } from './EffectBase.js';
import { TAU, DEG2RAD } from '../ParticleMath.js';

export class AirSlash extends EffectBase {
    static effectName = 'airSlash';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: true,
        speed: 12,
        width: 1,
        roll: 0,          // rotation of the crescent around the travel axis, radians
        color: null,
    };

    _build(options) {
        this.speed = options.speed ?? 12;
        this.roll = options.roll ?? 0;

        /* 1. Blade — the visible crescent. Travels forward, grows, dissolves. */
        this.blade = this.addEmitter({
            name: 'airSlash_blade',
            shape: { type: 'point', randomDirection: 0 },
            emissionRate: 0,
            duration: 0.62,
            loop: false,
            maxParticles: 96,
            lifetime: [0.26, 0.44],
            speed: this.speed,
            size: [0.42, 0.78],
            rotation: [this.roll - 0.06, this.roll + 0.06],
            rotationSpeed: [-0.35, 0.35],
            alpha: 0.95,
            drag: 1.6,
            gravity: 0,
            sizeOverLife: [0.3, 1.05, 1.35, 1.1, 0.55],
            alphaOverLife: [0, 0.95, 0.72, 0.28, 0],
            colorOverLife: ['#ffffff', '#eaf7ff', '#a9dcff', '#5b93e0'],
            randomize: { position: 0.015, velocity: 0.35, scale: 0.22 },
            material: { name: 'airSlash_blade', texture: 'slash', blendMode: 'add' },
            orientation: 'billboard',
            renderLayer: 11,
        });
        this.blade.clearBursts();

        /* 2. Core — a thin, brighter streak riding the same path. */
        this.core = this.addEmitter({
            name: 'airSlash_core',
            shape: { type: 'point' },
            emissionRate: 0,
            duration: 0.5,
            loop: false,
            maxParticles: 64,
            lifetime: [0.16, 0.3],
            speed: this.speed * 1.12,
            size: [0.1, 0.2],
            rotation: [0, TAU],
            alpha: 1,
            drag: 1.1,
            gravity: 0,
            sizeOverLife: [0.5, 1.2, 0.8, 0],
            alphaOverLife: [1, 0.85, 0.3, 0],
            colorOverLife: ['#ffffff', '#f2fbff', '#bfe4ff'],
            randomize: { position: 0.03, velocity: 0.5, scale: 0.4 },
            material: { name: 'airSlash_core', texture: 'flare', blendMode: 'add' },
            orientation: 'stretch',
            stretchScale: 0.07,
            maxStretch: 5,
            renderLayer: 12,
        });
        this.core.clearBursts();

        /* 3. Mist — slow droplets left behind so the slash has a wake. */
        this.mist = this.addEmitter({
            name: 'airSlash_mist',
            shape: { type: 'sphere', radius: 0.12, randomDirection: 0.6 },
            emissionRate: 0,
            duration: 0.45,
            loop: false,
            maxParticles: 128,
            lifetime: [0.3, 0.7],
            speed: [this.speed * 0.25, this.speed * 0.6],
            size: [0.05, 0.16],
            rotation: [0, TAU],
            rotationSpeed: [-2, 2],
            alpha: 0.55,
            drag: 2.8,
            gravity: -0.4,
            sizeOverLife: [0.35, 0.9, 1.2, 0.7],
            alphaOverLife: [0, 0.6, 0.4, 0],
            colorOverLife: ['#e8f4ff', '#b9d6f2', '#7e9dc4'],
            turbulence: { strength: 1.4, scale: 1.2, speed: 1.5 },
            randomize: { position: 0.05, velocity: 0.9, scale: 0.6 },
            material: { name: 'airSlash_mist', texture: 'cloud', blendMode: 'add', opacity: 0.7 },
            orientation: 'billboard',
            renderLayer: 10,
        });
        this.mist.clearBursts();

        if (options.color) this.setTint(options.color);
        if (options.width && options.width !== 1) this.setScale(options.width);
    }

    /**
     * Fire the slash.
     * @param {{x,y,z}} position muzzle / blade position
     * @param {{x,y,z}} direction travel direction (normalised internally)
     * @param {object} [opts] `{speed, width, roll, color, count, intensity}`
     */
    fire(position, direction, opts = {}) {
        if (this.disposed) return this;
        const speed = opts.speed ?? this.speed;
        const count = opts.count ?? 1;
        const width = opts.width ?? this.options.width ?? 1;
        const intensity = opts.intensity ?? 1;

        if (position) this.setPosition(position);
        if (direction) this.setDirection(direction);
        if (opts.roll !== undefined) this.roll = opts.roll;
        if (opts.color) this.setTint(opts.color);

        this.speed = speed;
        this.setIntensity(intensity, width);

        // Per-emitter overrides that intensity scaling does not cover.
        this.blade.startSpeed(speed);
        this.blade.startRotation([this.roll - 0.06, this.roll + 0.06]);
        this.core.startSpeed(speed * 1.12);
        this.mist.startSpeed([speed * 0.25, speed * 0.6]);

        const spread = (opts.spread ?? 10) * DEG2RAD;
        this._finished = false;
        this._pending = this.emitters.length;
        for (const e of this.emitters) e.onFinish = () => this._onEmitterFinished();

        for (let i = 0; i < count; i++) {
            const jitter = count === 1 ? 0 : (i / (count - 1) - 0.5) * 2 * spread;
            const dir = rotateAround(this.direction, this._axis(), jitter, _dirScratch);
            this.blade.reset().play();
            this.blade.direction(dir);
            this.blade.emit(6 + Math.round(4 * intensity));

            this.core.reset().play();
            this.core.direction(dir);
            this.core.emit(3 + Math.round(3 * intensity));

            this.mist.reset().play();
            this.mist.direction(dir);
            this.mist.emit(Math.round(14 * intensity));
        }

        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /** Axis perpendicular to travel and world-up — the crescent's roll axis. */
    _axis() {
        const d = this.direction;
        let ax = 0, ay = 1, az = 0;
        // Fall back to world X if travelling straight up/down.
        if (Math.abs(d.y) > 0.95) { ax = 1; ay = 0; az = 0; }
        _axisScratch.x = ay * d.z - az * d.y;
        _axisScratch.y = az * d.x - ax * d.z;
        _axisScratch.z = ax * d.y - ay * d.x;
        const l = Math.hypot(_axisScratch.x, _axisScratch.y, _axisScratch.z) || 1;
        _axisScratch.x /= l; _axisScratch.y /= l; _axisScratch.z /= l;
        return _axisScratch;
    }

    /** Convenience aliases. */
    slash(position, direction, opts) { return this.fire(position, direction, opts); }
    shoot(position, direction, opts) { return this.fire(position, direction, opts); }
}

/* Scratch — module level so `fire()` never allocates. */
const _dirScratch = { x: 0, y: 0, z: 0 };
const _axisScratch = { x: 0, y: 0, z: 0 };

/** Rodrigues rotation of `v` around unit `axis` by `angle`, into `out`. */
function rotateAround(v, axis, angle, out) {
    if (angle === 0) { out.x = v.x; out.y = v.y; out.z = v.z; return out; }
    const c = Math.cos(angle), s = Math.sin(angle);
    const dot = v.x * axis.x + v.y * axis.y + v.z * axis.z;
    const cx = axis.y * v.z - axis.z * v.y;
    const cy = axis.z * v.x - axis.x * v.z;
    const cz = axis.x * v.y - axis.y * v.x;
    out.x = v.x * c + cx * s + axis.x * dot * (1 - c);
    out.y = v.y * c + cy * s + axis.y * dot * (1 - c);
    out.z = v.z * c + cz * s + axis.z * dot * (1 - c);
    return out;
}

export default AirSlash;
