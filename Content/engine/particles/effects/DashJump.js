/**
 * DashJump.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * High-velocity kinetic dash jump effect:
 *   • Ground blast ring (horizontal expanding planar shockwave)
 *   • Reverse dust kickback (dirt, pebbles, smoke blasted opposite the jump vector)
 *   • Launch impulse flash (instant explosive pop at the feet)
 *   • Supersonic slipstream (velocity-stretched air needles in the leap direction)
 *   • Trailing speed sparks (ionized motes with 3D curl turbulence in the wake)
 *
 * Usage:
 * ```js
 * import { DashJump } from './particle/effects/DashJump.js';
 * const jumpFx = new DashJump(system, { autoDestroy: true });
 * jumpFx.leap(player.position, jumpDirection, 1.25);
 * ```
 *
 * @module particle/effects/DashJump
 */

import { EffectBase } from './EffectBase.js';
import { TAU } from '../ParticleMath.js';

export class DashJump extends EffectBase {
    static effectName = 'dashJump';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: true,
        power: 1.0,
        radius: 0.6,
        color: null,
        dust: true,
    };

    _build(options) {
        const radius = options.radius ?? 0.6;
        this.power = options.power ?? 1.0;
        this.enableDust = options.dust !== false;

        /* 1. Ground Blast Ring — expands horizontally across the floor */
        this.groundRing = this.addEmitter({
            name: 'dashJump_ring',
            shape: { type: 'ring', radius: radius * 0.6, radius2: radius * 1.4, arc: 360 },
            emissionRate: 0,
            duration: 0.45,
            loop: false,
            maxParticles: 128,
            lifetime: [0.26, 0.45],
            speed: [radius * 12, radius * 22],
            size: [0.18, 0.42],
            rotation: [0, TAU],
            alpha: 0.95,
            drag: 3.6,
            gravity: 0,
            sizeOverLife: [0.5, 1.25, 0.85, 0],
            alphaOverLife: [0, 1, 0.6, 0],
            colorOverLife: ['#ffffff', '#a5f3fc', '#38bdf8', '#0284c7', '#082f49'],
            randomize: { position: 0.05, velocity: 0.4, scale: 0.35 },
            material: { name: 'dashJump_ring', texture: 'glow', blendMode: 'add', depthTest: false },
            orientation: 'horizontal',
            renderLayer: 12,
        }, 'dashJump_ring');
        this.groundRing.clearBursts();

        /* 2. Reverse Dust Kickback — dirt & dust blasted backward and outward */
        this.groundDust = this.addEmitter({
            name: 'dashJump_dust',
            shape: { type: 'circle', radius: radius * 0.9, arc: 360 },
            emissionRate: 0,
            duration: 0.7,
            loop: false,
            maxParticles: 96,
            lifetime: [0.35, 0.65],
            speed: [2.5, 6.5],
            size: [0.25, 0.6],
            rotation: [0, TAU],
            rotationSpeed: [-1.8, 1.8],
            alpha: 0.75,
            drag: 3.2,
            gravity: -4.5,
            // The arena extends above and below zero. Let the short-lived
            // dust fade in place instead of snapping it to a global floor.
            collision: false,
            sizeOverLife: [0.3, 1.1, 1.45, 1.6],
            alphaOverLife: [0, 0.8, 0.45, 0],
            colorOverLife: ['#f5eedc', '#d6c4a8', '#9e896d', '#4b3f30'],
            randomize: { position: 0.08, velocity: 0.8, scale: 0.4 },
            material: { name: 'dashJump_dust', texture: 'cloud', blendMode: 'normal' },
            orientation: 'billboard',
            renderLayer: 8,
        }, 'dashJump_dust');
        this.groundDust.clearBursts();

        /* 3. Launch Flash — intense instantaneous pop at the launch point */
        this.launchFlash = this.addEmitter('flash', {
            name: 'dashJump_flash',
            duration: 0.2,
            lifetime: [0.08, 0.16],
            size: [0.8, 1.8],
            colorOverLife: ['#ffffff', '#cffafe', '#38bdf8', '#0369a1'],
            material: { name: 'dashJump_flash', texture: 'flare', blendMode: 'add', depthTest: false },
        }, 'dashJump_flash');
        this.launchFlash.clearBursts();

        /* 4. Supersonic Slipstream — velocity-stretched air needles along jump vector */
        this.slipstream = this.addEmitter({
            name: 'dashJump_slipstream',
            shape: { type: 'cone', angle: 22, radius: 0.4 },
            emissionRate: 0,
            duration: 0.5,
            loop: false,
            maxParticles: 160,
            lifetime: [0.20, 0.38],
            speed: [20, 36],
            size: [0.08, 0.22],
            alpha: 0.95,
            drag: 1.5,
            gravity: 0,
            sizeOverLife: [0.4, 1.2, 0.9, 0],
            alphaOverLife: [0, 1, 0.75, 0],
            colorOverLife: ['#ffffff', '#e0f2fe', '#7dd3fc', '#0284c7'],
            randomize: { position: 0.05, velocity: 1.2, scale: 0.4 },
            material: { name: 'dashJump_slipstream', texture: 'streak', blendMode: 'add', depthTest: false },
            orientation: 'stretch',
            stretchScale: 0.16,
            maxStretch: 7.0,
            renderLayer: 12,
        }, 'dashJump_slipstream');
        this.slipstream.clearBursts();

        /* 5. Speed Sparks — trailing energetic motes with curl turbulence in the wake */
        this.speedSparks = this.addEmitter({
            name: 'dashJump_sparks',
            shape: { type: 'sphere', radius: 0.45, randomDirection: 0.7 },
            emissionRate: 0,
            duration: 0.65,
            loop: false,
            maxParticles: 128,
            lifetime: [0.28, 0.55],
            speed: [4.0, 9.0],
            size: [0.04, 0.10],
            rotation: [0, TAU],
            alpha: 1.0,
            drag: 2.2,
            gravity: -1.2,
            turbulence: { strength: 2.5, scale: 1.0, speed: 2.6 },
            sizeOverLife: [0.5, 1.2, 0.7, 0],
            alphaOverLife: [1, 0.95, 0.6, 0],
            colorOverLife: ['#ffffff', '#fef08a', '#38bdf8', '#0369a1'],
            randomize: { position: 0.05, velocity: 1.5, scale: 0.45 },
            material: { name: 'dashJump_sparks', texture: 'spark', blendMode: 'add', depthTest: false },
            orientation: 'stretch',
            stretchScale: 0.10,
            maxStretch: 4.0,
            renderLayer: 11,
        }, 'dashJump_sparks');
        this.speedSparks.clearBursts();

        if (options.color) this.setTint(options.color);
    }

    /** A boot scuff borrows just the dust pool, with no camera-space flash. */
    scuff(position, direction, power = 1) {
        if (!this.enableDust) return this;
        const count = Math.min(20, Math.round(11 * power * this.intensity));
        if (count <= 0) return this;
        this.groundDust.setPosition(position.x, position.y, position.z);
        this.groundDust.setDirection(direction.x, direction.y, direction.z);
        this.groundDust.play().emit(count);
        return this;
    }

    /** A running jump uses two existing emitters and stays below the runner. */
    takeoff(position, direction, power = 1) {
        const count = Math.min(16, Math.round(10 * power * this.intensity));
        if (count > 0) {
            this.groundRing.setPosition(position.x, position.y, position.z);
            this.groundRing.setDirection(0, 1, 0);
            this.groundRing.play().emit(count);
        }
        return this.scuff(position, direction, power);
    }

    /**
     * Trigger a dash jump.
     * @param {{x,y,z}|[number,number,number]} position Jump launch point (feet on ground)
     * @param {{x,y,z}|[number,number,number]} [direction] Jump travel vector (forward + upward)
     * @param {number} [power=1.0] Intensity / launch power multiplier
     * @param {object} [opts] Options including cameraPosition and forward for first-person staging
     */
    leap(position, direction = null, power = 1.0, opts = {}) {
        const p = this._resolveVec(position, { x: 0, y: 0, z: 0 });
        let dir = this._resolveVec(direction, { x: 0, y: 1, z: 0 });

        // Normalize direction vector
        const len = Math.hypot(dir.x, dir.y, dir.z);
        if (len > 0.0001) {
            dir = { x: dir.x / len, y: dir.y / len, z: dir.z / len };
        } else {
            dir = { x: 0, y: 1, z: 0 };
        }

        const pow = (power || 1.0) * this.intensity;
        const color = opts.color || opts.tint || this.tint;
        if (color) this.setTint(color);

        const camPos = opts.cameraPosition ? this._resolveVec(opts.cameraPosition, null) : null;
        const forward = opts.forward ? this._resolveVec(opts.forward, null) : null;

        // Determine horizontal heading for forward shockwave and camera alignment
        let fwdX = forward ? forward.x : dir.x;
        let fwdZ = forward ? forward.z : dir.z;
        const fwdLen = Math.hypot(fwdX, fwdZ);
        if (fwdLen > 0.001) {
            fwdX /= fwdLen;
            fwdZ /= fwdLen;
        } else {
            fwdX = 0;
            fwdZ = -1;
        }

        // 1. Ground Blast Ring (expanded shockwave projected slightly forward so visible in first-person)
        const ringX = camPos ? (p.x + fwdX * 1.4) : p.x;
        const ringZ = camPos ? (p.z + fwdZ * 1.4) : p.z;
        this.groundRing.setPosition(ringX, p.y + 0.05, ringZ);
        this.groundRing.setDirection(0, 1, 0);
        this.groundRing.burst(Math.round(32 * pow));
        this.groundRing.play();

        // 2. Launch Flash (in front of camera in first-person, or at feet in 3rd-person)
        if (camPos) {
            this.launchFlash.setPosition(
                camPos.x + fwdX * 0.55,
                camPos.y - 0.18,
                camPos.z + fwdZ * 0.55
            );
        } else {
            this.launchFlash.setPosition(p.x, p.y + 0.15, p.z);
        }
        this.launchFlash.burst(1);
        this.launchFlash.play();

        // 3. Ground Dust Kickback (blasts backward and outward against jump direction)
        if (this.enableDust) {
            this.groundDust.setPosition(p.x, p.y + 0.05, p.z);
            this.groundDust.setDirection(-fwdX * 0.75, 0.35, -fwdZ * 0.75);
            this.groundDust.play().emit(Math.round(24 * pow));
        }

        // 4. Supersonic Slipstream (air needles along jump vector in front of camera)
        if (camPos) {
            this.slipstream.setPosition(
                camPos.x + fwdX * 0.40,
                camPos.y - 0.20,
                camPos.z + fwdZ * 0.40
            );
        } else {
            this.slipstream.setPosition(p.x, p.y + 0.40, p.z);
        }
        this.slipstream.setDirection(dir.x, dir.y, dir.z);
        this.slipstream.burst(Math.round(40 * pow));
        this.slipstream.play();

        // 5. Speed Sparks (trailing wake motes)
        if (camPos) {
            this.speedSparks.setPosition(
                camPos.x + fwdX * 0.35,
                camPos.y - 0.25,
                camPos.z + fwdZ * 0.35
            );
        } else {
            this.speedSparks.setPosition(p.x, p.y + 0.30, p.z);
        }
        this.speedSparks.setDirection(dir.x * 0.5, dir.y * 0.5, dir.z * 0.5);
        this.speedSparks.burst(Math.round(28 * pow));
        this.speedSparks.play();

        return this;
    }

    /* Common aliases */
    fire(pos, dir, opts = {}) {
        return this.leap(pos, dir, opts.power ?? 1.0, opts);
    }

    dash(pos, dir, power = 1.0, opts = {}) {
        return this.leap(pos, dir, power, opts);
    }

    jump(pos, dir, power = 1.0, opts = {}) {
        return this.leap(pos, dir, power, opts);
    }

    _resolveVec(v, fallback) {
        if (!v) return fallback;
        if (Array.isArray(v) && v.length >= 3) return { x: v[0], y: v[1], z: v[2] };
        if (typeof v === 'object') return { x: v.x ?? fallback.x, y: v.y ?? fallback.y, z: v.z ?? fallback.z };
        return fallback;
    }
}

export default DashJump;
