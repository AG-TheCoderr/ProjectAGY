/**
 * ParticleEmitter.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Emitter = configuration + emission + simulation of ONE contiguous slab of
 * the global ParticlePool.
 *
 * Responsibilities (deliberately narrow):
 *   • decide WHEN and WHERE particles are born   (shapes, rate, bursts)
 *   • integrate them                             (forces, drag, noise, collision)
 *   • age them out                               (over-life curves, swap-remove)
 *   • hand their slab to a renderer              (there is no drawing code here)
 *
 * It contains zero gameplay knowledge. A "sword spark" is a configuration
 * object, not a special case — see ParticlePresets.js and effects/.
 *
 * PERFORMANCE CONTRACT
 *   • No allocations inside update(). Every vector/colour/scratch value is a
 *     module-level or instance-level reusable object.
 *   • Particles are integer indices, never objects.
 *   • Death is an O(1) swap-remove, so live particles always occupy
 *     `[base, base + count)` — the simulation loop and the GPU upload are both
 *     a single linear pass with no gaps.
 *   • Curves are baked into 64-entry LUTs once, at configure time.
 *
 * EVERY configurable field is a "callable property" (see ParticleAccessor.js):
 *   emitter.position.x = 3;          // read/write as data
 *   emitter.position(player.pos);    // or chain as a builder
 *
 * @module particle/ParticleEmitter
 */

import {
    RNG, Curve1D, Gradient, parseColor, basisFromDirection,
    clamp01, TAU, DEG2RAD, EPSILON,
    cheapTurbulence, curlNoise,
} from './ParticleMath.js';
import { vec3, scalar, config, curve, gradient } from './ParticleAccessor.js';
import { resolveBlendMode } from './ParticleMaterial.js';

/* Module-level scratch — reused by every emitter, never exposed. */
const _s0 = { x: 0, y: 0, z: 0 };
const _s1 = { x: 0, y: 0, z: 0 };
const _s2 = { x: 0, y: 0, z: 0 };
const _s3 = { x: 0, y: 0, z: 0 };
const _sc = { r: 1, g: 1, b: 1 };

export const EmitterShape = Object.freeze({
    POINT: 'point',
    SPHERE: 'sphere',
    SHELL: 'shell',
    HEMISPHERE: 'hemisphere',
    CONE: 'cone',
    BOX: 'box',
    CIRCLE: 'circle',
    RING: 'ring',
    DIRECTIONAL: 'directional',
});

export const Orientation = Object.freeze({
    BILLBOARD: 'billboard',   // always faces the camera
    STRETCH: 'stretch',       // elongated along velocity (sparks, rain)
    HORIZONTAL: 'horizontal', // flat on the world XZ plane (shockwaves, decals)
    VERTICAL: 'vertical',     // upright, yaw only (fire, teleport columns)
    ALIGNED: 'aligned',       // locked to the emitter's own basis
});

export const SortMode = Object.freeze({ NONE: 'none', BACK: 'back', FRONT: 'front' });

let _emitterUid = 0;

export class ParticleEmitter {
    /**
     * @param {import('./ParticleSystem.js').ParticleSystem} system
     * @param {object} [cfg] emitter configuration (see ParticlePresets.js)
     * @param {string} [name]
     */
    constructor(system, cfg = {}, name) {
        this.system = system;
        this.pool = system.pool;
        this.id = ++_emitterUid;
        this.destroyed = false;
        this.visible = true;
        this.enabled = true;

        /* ---------------- callable config fields ---------------- */
        const dirty = () => { this._transformDirty = true; };

        this.position = vec3(this, 0, 0, 0, dirty);
        this.direction = vec3(this, 0, 1, 0, dirty);
        this.gravity = vec3(this, 0, -9.81, 0);
        this.acceleration = vec3(this, 0, 0, 0);
        this.wind = vec3(this, 0, 0, 0);

        this.right = { x: 1, y: 0, z: 0 };
        this.up = { x: 0, y: 0, z: 1 };

        this.shape = config(this, {
            type: EmitterShape.POINT,
            radius: 0.1,
            radius2: 0,
            angle: 25 * DEG2RAD,
            arc: TAU,
            scale: { x: 1, y: 1, z: 1 },
            offset: { x: 0, y: 0, z: 0 },
            alignToDirection: false,
            randomDirection: 0,
            edgeOnly: false,
        }, null, (spec) => normalizeShape(spec));

        this.duration = scalar(this, Infinity);
        this.loop = scalar(this, false);
        this.delay = scalar(this, 0);
        this.playbackSpeed = scalar(this, 1);
        this.emissionRate = scalar(this, 0);
        this.maxParticles = scalar(this, 512, (v) => { this._pendingResize = v | 0; });
        this.drag = scalar(this, 0);

        this.startLifetime = scalar(this, 1);
        this.startSpeed = scalar(this, 1);
        this.startSize = scalar(this, 0.1);
        this.startRotation = scalar(this, 0);
        this.startRotationSpeed = scalar(this, 0);
        this.startAlpha = scalar(this, 1);
        this.colorVariance = scalar(this, 0);

        this.sizeOverLife = curve(this, null);
        this.alphaOverLife = curve(this, null);
        this.colorOverLife = gradient(this, null);
        this.speedOverLife = curve(this, null);
        this.rotationOverLife = curve(this, null);

        // A noise/turbulence spec that supplies a non-zero strength but omits
        // `enabled` means "turn this on" — otherwise every preset that writes
        // {strength, scale, speed} would be silently inert.
        const normalizeField = (s) => {
            if (typeof s === 'number') return { enabled: s !== 0, strength: s };
            if (s && typeof s === 'object' && s.enabled === undefined) {
                const strength = s.strength === undefined ? 0 : s.strength;
                return { ...s, enabled: !!strength };
            }
            return s;
        };
        this.turbulence = config(this, { enabled: false, strength: 0, scale: 1, speed: 1 }, null, normalizeField);
        this.noise = config(this, {
            enabled: false, strength: 0, scale: 1, speed: 1, quality: 'fast',
            scroll: { x: 0, y: 0, z: 0 },
        }, null, normalizeField);

        this.collision = config(this, {
            enabled: false,
            groundY: null,
            planes: [],
            spheres: [],
            bounce: 0.4,
            friction: 0.2,
            radius: 0,
            dieOnRest: 0,
        }, null, (s) => {
            if (s === true) return { enabled: true };
            if (s === false) return { enabled: false };
            if (typeof s === 'number') return { enabled: true, groundY: s };
            return s;
        });

        this.trail = config(this, {
            enabled: false, length: 6, width: 0.05, interval: 1 / 40,
            falloff: 1.6, widthFalloff: 1,
        }, () => this._syncTrail(), (s) => {
            if (typeof s === 'boolean') return { enabled: s };
            if (typeof s === 'number') return { enabled: true, length: s | 0 };
            return s;
        });

        this.randomize = config(this, {
            position: 0, velocity: 0, rotation: null, scale: null, color: null, lifetime: null,
        });

        this.forceFields = [];

        /* ---------------- plain fields ---------------- */
        this.name = name || cfg.name || `emitter_${this.id}`;
        this.simulationSpace = 'world';
        this.startColor = Gradient.solid(1, 1, 1);
        this.windMode = 'global';
        this.useGlobalGravity = false;
        this.orientation = Orientation.BILLBOARD;
        this.stretchScale = 0.06;
        this.maxStretch = 4;
        this.sortMode = SortMode.NONE;
        this.renderLayer = 0;
        this.flipbookFps = 24;

        this.time = 0;
        this.playing = false;
        this.paused = false;
        this.finished = false;
        this.autoDestroy = false;
        this.onFinish = null;

        /** @type {Array<{time:number,count:number,cycles:number,interval:number,fired:number}>} */
        this.bursts = [];
        this._emitAccumulator = 0;

        this.attachedTo = null;
        this.attachOffset = { x: 0, y: 0, z: 0 };
        this.attachInheritVelocity = false;
        this.attachInheritRotation = false;
        this._prevEntityPos = { x: 0, y: 0, z: 0 };
        this._entityVelocity = { x: 0, y: 0, z: 0 };
        this._hasPrevEntityPos = false;

        this.material = system.materials.get(cfg.material || 'glow');

        this.rng = new RNG(cfg.seed !== undefined ? cfg.seed : ((this.id * 2654435761) >>> 0));
        this.seedValue = this.rng.seed;

        this.base = -1;
        this.capacity = 0;
        this.count = 0;
        this.overflowPolicy = cfg.overflowPolicy || 'recycle';
        this._recycleCursor = 0;
        this._transformDirty = true;
        this._pendingResize = 0;

        this.trailBase = -1;
        this.trailHistorySize = 0;
        this.trailInstanceBase = -1;
        this.trailInstanceSize = 0;
        this.trailInstanceCount = 0;
        this._trailRing = null;
        this._trailHead = null;
        this._trailFill = null;
        this._trailTimer = null;

        this._sortKeys = null;
        this._sortOrder = null;
        this._uploadPos = null;
        this._uploadLocalPos = null;
        this._uploadCol = null;
        this._uploadParams = null;
        this._uploadUv = null;

        this._renderData = null;
        this._bounds = null;
        this._fieldCenters = null;

        this.lastUpdateMs = 0;
        this.spawnedThisFrame = 0;
        this.killedThisFrame = 0;

        this._applyConfig(cfg);
        this._allocate(this.maxParticles.value | 0);
        this.updateBasis();
    }

    /* ====================================================================== */
    /* Convenience reads                                                       */
    /* ====================================================================== */

    get alive() { return this.count; }
    get isPlaying() { return this.playing && !this.paused && !this.finished; }
    get rate() { return this.emissionRate.value; }
    set rate(v) { this.emissionRate.value = v; }

    /* ====================================================================== */
    /* Configuration                                                           */
    /* ====================================================================== */

    _applyConfig(c) {
        if (!c) return;

        if (c.position !== undefined) this.position(c.position);
        if (c.direction !== undefined) this.direction(c.direction);
        if (c.rotationEuler !== undefined) this.setDirectionFromEuler(c.rotationEuler);
        if (c.simulationSpace) this.simulationSpace = c.simulationSpace === 'local' ? 'local' : 'world';
        if (c.shape !== undefined) this.shape(c.shape);

        if (c.duration !== undefined) this.duration(c.duration);
        if (c.loop !== undefined) this.loop(c.loop);
        if (c.delay !== undefined) this.delay(c.delay);
        if (c.playbackSpeed !== undefined) this.playbackSpeed(c.playbackSpeed);
        if (c.emissionRate !== undefined) this.emissionRate(c.emissionRate);
        if (c.rate !== undefined) this.emissionRate(c.rate);
        if (c.maxParticles !== undefined) this.maxParticles(c.maxParticles);
        if (c.capacity !== undefined) this.maxParticles(c.capacity);
        if (c.overflowPolicy) this.overflowPolicy = c.overflowPolicy;
        if (c.bursts) for (const b of c.bursts) this.addBurst(b.time ?? 0, b.count ?? 1, b.cycles ?? 1, b.interval ?? 0.1);
        if (typeof c.burst === 'number') this.addBurst(0, c.burst | 0, 1, 0);

        if (c.lifetime !== undefined) this.startLifetime(c.lifetime);
        if (c.startLifetime !== undefined) this.startLifetime(c.startLifetime);
        if (c.speed !== undefined) this.startSpeed(c.speed);
        if (c.startSpeed !== undefined) this.startSpeed(c.startSpeed);
        if (c.velocity !== undefined && typeof c.velocity !== 'object') this.startSpeed(c.velocity);
        if (c.velocity !== undefined && typeof c.velocity === 'object' && c.velocity !== null && 'x' in c.velocity) {
            this.direction(c.velocity);
            this.startSpeed(Math.hypot(c.velocity.x, c.velocity.y, c.velocity.z));
        }
        if (c.size !== undefined) this.startSize(c.size);
        if (c.startSize !== undefined) this.startSize(c.startSize);
        if (c.scale !== undefined) this.startSize(c.scale);
        if (c.rotation !== undefined) this.startRotation(c.rotation);
        if (c.rotationSpeed !== undefined) this.startRotationSpeed(c.rotationSpeed);
        if (c.alpha !== undefined) this.startAlpha(c.alpha);
        if (c.color !== undefined) this.setColor(c.color);
        if (c.colorVariance !== undefined) this.colorVariance(c.colorVariance);
        if (c.gravity !== undefined) this.setGravity(c.gravity);
        if (c.acceleration !== undefined) this.acceleration(c.acceleration);
        if (c.drag !== undefined) this.drag(c.drag);

        if (c.sizeOverLife !== undefined) this.sizeOverLife(c.sizeOverLife);
        if (c.alphaOverLife !== undefined) this.alphaOverLife(c.alphaOverLife);
        if (c.colorOverLife !== undefined) this.colorOverLife(c.colorOverLife);
        if (c.speedOverLife !== undefined) this.speedOverLife(c.speedOverLife);
        if (c.rotationOverLife !== undefined) this.rotationOverLife(c.rotationOverLife);

        if (c.wind !== undefined) this.setWindConfig(c.wind);
        if (c.turbulence !== undefined) this.turbulence(c.turbulence);
        if (c.noise !== undefined) this.noise(c.noise);
        if (c.forceFields) for (const f of c.forceFields) this.addForceField(f);

        if (c.collision !== undefined) this.collision(c.collision);
        if (c.bounce !== undefined) this.collision({ enabled: true, bounce: c.bounce });
        if (c.friction !== undefined) this.collision({ friction: c.friction });

        if (c.trail !== undefined) this.trail(c.trail);
        if (c.trailLength !== undefined) this.trail({ enabled: true, length: c.trailLength });
        if (c.trailWidth !== undefined) this.trail({ enabled: true, width: c.trailWidth });

        if (c.randomize) this.randomize(c.randomize);
        if (c.randomPosition !== undefined) this.randomize({ position: c.randomPosition });
        if (c.randomVelocity !== undefined) this.randomize({ velocity: c.randomVelocity });
        if (c.randomRotation !== undefined) this.randomize({ rotation: c.randomRotation });
        if (c.randomScale !== undefined) this.randomize({ scale: c.randomScale });

        if (c.blendMode !== undefined) this.setBlendMode(c.blendMode);
        if (c.texture !== undefined && c.material === undefined) this.setTexture(c.texture);
        if (c.orientation !== undefined) this.orientation = c.orientation;
        if (c.stretchScale !== undefined) this.stretchScale = c.stretchScale;
        if (c.maxStretch !== undefined) this.maxStretch = c.maxStretch;
        if (c.sortMode !== undefined) this.sortMode = c.sortMode;
        if (c.sort !== undefined) this.sortMode = c.sort === true ? SortMode.BACK : (c.sort || SortMode.NONE);
        if (c.renderLayer !== undefined) this.renderLayer = c.renderLayer | 0;
        if (c.opacity !== undefined) this.material.opacity = c.opacity;
        if (c.sizeScale !== undefined) this.material.sizeScale = c.sizeScale;
        if (c.flipbookFps !== undefined) this.flipbookFps = c.flipbookFps;

        if (c.attach) this.attachTo(c.attach.entity || c.attach, c.attach);
        if (c.autoDestroy !== undefined) this.autoDestroy = !!c.autoDestroy;
        if (c.onFinish) this.onFinish = c.onFinish;
        if (c.seed !== undefined) this.setSeed(c.seed);
    }

    /* ====================================================================== */
    /* Slab management                                                         */
    /* ====================================================================== */

    _allocate(capacity) {
        capacity = Math.max(1, capacity | 0);
        const base = this.pool.allocateParticles(capacity);
        if (base < 0) {
            throw new Error(
                `[ParticleEmitter:${this.name}] particle pool exhausted — wanted ${capacity}, ` +
                `${this.pool.particles.available} free. Raise ParticleSystem({maxTotalParticles}).`
            );
        }
        this.base = base;
        this.capacity = capacity;
        this.count = 0;
        const eid = this.pool.emitterId;
        for (let i = 0; i < capacity; i++) eid[base + i] = this.id;
        if (this.trail.enabled) this._allocateTrail(capacity);
        this._pendingResize = 0;
        return base;
    }

    /**
     * Change the hard cap. Live particles are preserved; if the new cap is
     * smaller, the excess (newest) particles are dropped.
     */
    setMaxParticles(n) {
        n = Math.max(1, n | 0);
        if (n === this.capacity) return this;
        const newBase = this.pool.reallocateParticles(this.base, this.capacity, n);
        if (newBase < 0) {
            if (this.system.debug) console.warn(`[ParticleEmitter:${this.name}] cannot resize ${this.capacity} → ${n}`);
            return this;
        }
        this.base = newBase;
        this.capacity = n;
        if (this.count > n) this.count = n;
        this.maxParticles.value = n;
        this._pendingResize = 0;
        const eid = this.pool.emitterId;
        for (let i = 0; i < n; i++) eid[newBase + i] = this.id;
        if (this.trail.enabled) { this._releaseTrail(); this._allocateTrail(n); }
        if (this._uploadPos) this._allocUploadScratch(n);
        return this;
    }

    _allocUploadScratch(n) {
        if (this._uploadPos && this._uploadPos.length >= n * 3) return;
        this._uploadPos = new Float32Array(n * 3);
        this._uploadLocalPos = new Float32Array(n * 3);
        this._uploadCol = new Float32Array(n * 4);
        this._uploadParams = new Float32Array(n * 4);
        this._uploadUv = new Float32Array(n * 4);
        this._sortKeys = new Float32Array(n);
        this._sortOrder = new Int32Array(n);
    }

    /* ====================================================================== */
    /* Transform                                                               */
    /* ====================================================================== */

    markTransformDirty() { this._transformDirty = true; return this; }

    setPosition(x, y, z) { this.position(x, y, z); return this; }

    setDirection(x, y, z) {
        this.direction.x = x; this.direction.y = y; this.direction.z = z;
        return this.markTransformDirty();
    }

    setDirection3(v) { this.direction(v); return this; }

    /** Aim using euler angles in degrees. */
    setDirectionFromEuler(e) {
        const rx = (Array.isArray(e) ? e[0] : e.x) * DEG2RAD;
        const ry = (Array.isArray(e) ? e[1] : e.y) * DEG2RAD;
        const rz = ((Array.isArray(e) ? e[2] : e.z) || 0) * DEG2RAD;
        const cx = Math.cos(rx), sx = Math.sin(rx);
        const cy = Math.cos(ry), sy = Math.sin(ry);
        const cz = Math.cos(rz), sz = Math.sin(rz);
        let x = 0, y = 0, z = 1;
        const y1 = y * cx - z * sx, z1 = y * sx + z * cx; y = y1; z = z1;
        const x2 = x * cy + z * sy, z2 = -x * sy + z * cy; x = x2; z = z2;
        const x3 = x * cz - y * sz, y3 = x * sz + y * cz; x = x3; y = y3;
        return this.setDirection(x, y, z);
    }

    /** Point the emitter at a world position. */
    lookAt(target) {
        const t = target.position || target;
        return this.setDirection(t.x - this.position.x, t.y - this.position.y, t.z - this.position.z);
    }

    /** Rebuild the orthonormal emission basis. At most once per frame. */
    updateBasis() {
        const d = this.direction;
        const l = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
        if (l < EPSILON) { d.x = 0; d.y = 1; d.z = 0; }
        else { d.x /= l; d.y /= l; d.z /= l; }
        basisFromDirection(d, this.right, this.up);
        this._transformDirty = false;
        return this;
    }

    /** Shape-local point → world space, written into `out`. */
    localToWorld(lx, ly, lz, out) {
        const p = this.position, r = this.right, u = this.up, f = this.direction, o = this.shape.offset;
        lx += o.x; ly += o.y; lz += o.z;
        out.x = p.x + r.x * lx + u.x * ly + f.x * lz;
        out.y = p.y + r.y * lx + u.y * ly + f.y * lz;
        out.z = p.z + r.z * lx + u.z * ly + f.z * lz;
        return out;
    }

    /* ====================================================================== */
    /* Shape                                                                   */
    /* ====================================================================== */

    setShape(spec) { this.shape(spec); return this; }

    setRadius(radius, radius2) {
        this.shape.radius = radius;
        if (radius2 !== undefined) this.shape.radius2 = radius2;
        return this;
    }

    /**
     * Sample the emission shape: spawn POSITION → `outPos`, spawn DIRECTION →
     * `outDir`, both world-space. Allocation-free.
     */
    sampleShape(outPos, outDir) {
        const s = this.shape;
        const rng = this.rng;
        const sc = s.scale;
        let lx = 0, ly = 0, lz = 0;
        let dx = this.direction.x, dy = this.direction.y, dz = this.direction.z;

        switch (s.type) {
            case EmitterShape.SPHERE: {
                rng.inUnitSphere(_s0);
                lx = _s0.x * s.radius * sc.x; ly = _s0.y * s.radius * sc.y; lz = _s0.z * s.radius * sc.z;
                if (s.alignToDirection) { dx = _s0.x; dy = _s0.y; dz = _s0.z; }
                break;
            }
            case EmitterShape.SHELL: {
                rng.onUnitSphere(_s0);
                lx = _s0.x * s.radius * sc.x; ly = _s0.y * s.radius * sc.y; lz = _s0.z * s.radius * sc.z;
                if (s.alignToDirection) { dx = _s0.x; dy = _s0.y; dz = _s0.z; }
                break;
            }
            case EmitterShape.HEMISPHERE: {
                rng.onUnitSphere(_s0);
                if (_s0.y < 0) _s0.y = -_s0.y;
                lx = _s0.x * s.radius * sc.x; ly = _s0.y * s.radius * sc.y; lz = _s0.z * s.radius * sc.z;
                if (s.alignToDirection) { dx = _s0.x; dy = _s0.y; dz = _s0.z; }
                break;
            }
            case EmitterShape.CIRCLE: {
                const a = rng.range(0, s.arc);
                const rr = s.edgeOnly ? s.radius : s.radius * Math.sqrt(rng.next());
                lx = Math.cos(a) * rr * sc.x; ly = 0; lz = Math.sin(a) * rr * sc.z;
                break;
            }
            case EmitterShape.RING: {
                const a = rng.range(0, s.arc);
                const rr = s.radius + (s.radius2 - s.radius) * rng.next();
                lx = Math.cos(a) * rr * sc.x; ly = 0; lz = Math.sin(a) * rr * sc.z;
                break;
            }
            case EmitterShape.BOX: {
                lx = rng.signed() * 0.5 * sc.x;
                ly = rng.signed() * 0.5 * sc.y;
                lz = rng.signed() * 0.5 * sc.z;
                break;
            }
            case EmitterShape.CONE: {
                const a = rng.range(0, s.arc);
                const ca = Math.cos(a), sa = Math.sin(a);
                const rr = s.edgeOnly ? s.radius : s.radius * Math.sqrt(rng.next());
                lx = ca * rr * sc.x; ly = sa * rr * sc.y; lz = 0;
                const spread = Math.tan(s.angle);
                dx = this.direction.x + (this.right.x * ca + this.up.x * sa) * spread;
                dy = this.direction.y + (this.right.y * ca + this.up.y * sa) * spread;
                dz = this.direction.z + (this.right.z * ca + this.up.z * sa) * spread;
                const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                dx /= l; dy /= l; dz /= l;
                break;
            }
            case EmitterShape.DIRECTIONAL:
            case EmitterShape.POINT:
            default: {
                lx = ly = lz = 0;
                break;
            }
        }

        this.localToWorld(lx, ly, lz, outPos);

        const rd = s.randomDirection;
        if (rd > 0) {
            rng.inUnitSphere(_s1);
            dx += _s1.x * rd; dy += _s1.y * rd; dz += _s1.z * rd;
            const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
            dx /= l; dy /= l; dz /= l;
        }
        outDir.x = dx; outDir.y = dy; outDir.z = dz;
        return outPos;
    }

    /* ====================================================================== */
    /* Material / render configuration                                         */
    /* ====================================================================== */

    setTexture(spec) {
        const prev = this.material;
        const next = this.system.materials.create({
            name: `${this.name}_tex`,
            texture: spec,
            blendMode: prev.blendMode,
            opacity: prev.opacity,
            sizeScale: prev.sizeScale,
            softParticles: prev.softParticles,
        });
        this.material = next;
        if (prev) this.system.materials.release(prev);
        this.system.invalidateBatches();
        return this;
    }

    setMaterial(spec) {
        const prev = this.material;
        const next = this.system.materials.get(spec);
        if (next === prev) return this;
        this.material = next;
        if (prev) this.system.materials.release(prev);
        this.system.invalidateBatches();
        return this;
    }

    setBlendMode(mode) {
        const resolved = resolveBlendMode(mode);
        if (this.material && this.material.blendMode === resolved) return this;
        const prev = this.material;
        this.material = this.system.materials.create({
            name: `${this.name}_blend`,
            texture: prev ? prev.textureSpec : 'glow',
            blendMode: resolved,
            opacity: prev ? prev.opacity : 1,
            sizeScale: prev ? prev.sizeScale : 1,
            softParticles: prev ? prev.softParticles : false,
        });
        if (prev) this.system.materials.release(prev);
        this.system.invalidateBatches();
        return this;
    }

    /* ====================================================================== */
    /* Trails                                                                  */
    /* ====================================================================== */

    setTrail(enabled, length, width, interval, opts) {
        this.trail(typeof opts === 'object' && opts !== null
            ? { ...opts, enabled, length, width, interval }
            : { enabled, length, width, interval });
        return this;
    }

    setTrailLength(n) { this.trail({ length: Math.max(2, n | 0) }); return this; }
    setTrailWidth(w) { this.trail({ width: w }); return this; }

    _syncTrail() {
        if (this.capacity <= 0) return;
        const want = this.trail.enabled;
        const have = this.trailBase >= 0;
        const wantSize = this.capacity * (this.trail.length | 0);
        if (want && (!have || wantSize !== this.trailHistorySize)) {
            this._releaseTrail();
            this._allocateTrail(this.capacity);
        } else if (!want && have) {
            this._releaseTrail();
        }
        this.system.invalidateBatches();
    }

    _allocateTrail(capacity) {
        const len = Math.max(2, this.trail.length | 0);
        const hist = this.pool.allocateTrailHistory(capacity, len);
        const inst = this.pool.allocateTrailInstances(capacity, len);
        if (hist.base < 0 || inst.base < 0) {
            if (hist.base >= 0) this.pool.releaseTrailHistory(hist.base, hist.size);
            if (inst.base >= 0) this.pool.releaseTrailInstances(inst.base, inst.size);
            this.trail.enabled = false;
            if (this.system.debug) console.warn(`[ParticleEmitter:${this.name}] trail memory unavailable — trails disabled`);
            return;
        }
        this.trail.length = len;
        this.trailBase = hist.base;
        this.trailHistorySize = hist.size;
        this.trailInstanceBase = inst.base;
        this.trailInstanceSize = inst.size;
        this.trailInstanceCount = 0;
        this._trailRing = new Int32Array(capacity);
        this._trailHead = new Int32Array(capacity);
        this._trailFill = new Int32Array(capacity);
        this._trailTimer = new Float32Array(capacity);
        for (let i = 0; i < capacity; i++) this._trailRing[i] = i;
    }

    _releaseTrail() {
        if (this.trailBase >= 0) this.pool.releaseTrailHistory(this.trailBase, this.trailHistorySize);
        if (this.trailInstanceBase >= 0) this.pool.releaseTrailInstances(this.trailInstanceBase, this.trailInstanceSize);
        this.trailBase = -1; this.trailHistorySize = 0;
        this.trailInstanceBase = -1; this.trailInstanceSize = 0;
        this.trailInstanceCount = 0;
        this._trailRing = this._trailHead = this._trailFill = this._trailTimer = null;
    }

    /* ====================================================================== */
    /* Forces                                                                  */
    /* ====================================================================== */

    setWind(x, y, z, override) {
        this.wind.x = x; this.wind.y = y; this.wind.z = z;
        this.windMode = override ? 'override' : ((x || y || z) ? 'add' : 'global');
        return this;
    }

    setWindConfig(w) {
        if (typeof w === 'number') return this.setWind(w, 0, 0, false);
        if (Array.isArray(w)) return this.setWind(w[0], w[1] ?? 0, w[2] ?? 0, false);
        if (w && typeof w === 'object') {
            this.wind(w);
            this.windMode = w.mode || ((this.wind.x || this.wind.y || this.wind.z) ? 'add' : 'global');
        }
        return this;
    }

    setTurbulence(strength, scale = 1, speed = 1) {
        this.turbulence({ enabled: strength > 0, strength, scale: scale || 1, speed });
        return this;
    }

    setNoise(spec) {
        this.noise(spec);
        if (typeof spec === 'number') this.noise.enabled = spec > 0;
        else if (spec && typeof spec === 'object' && spec.enabled === undefined) {
            this.noise.enabled = (spec.strength ?? this.noise.strength) > 0;
        }
        return this;
    }

    setGravity(g) {
        if (g === 'global' || g === true) { this.useGlobalGravity = true; return this; }
        this.useGlobalGravity = false;
        if (typeof g === 'number') { this.gravity.x = 0; this.gravity.y = g; this.gravity.z = 0; }
        else this.gravity(g);
        return this;
    }

    /**
     * Add a radial force field: `'attract'`, `'repel'` or `'vortex'`.
     *
     * `follow: true` (the default when no `position` is given) keeps the field
     * centred on the emitter, which is what you want for teleport implosions
     * and orbiting energy — those emitters move with the player.
     */
    addForceField(spec) {
        if (!spec) return this;
        const follow = spec.follow !== undefined ? !!spec.follow : !spec.position;
        this.forceFields.push({
            type: spec.type || 'attract',
            follow,
            position: { x: spec.position?.x ?? 0, y: spec.position?.y ?? 0, z: spec.position?.z ?? 0 },
            radius: spec.radius ?? 3,
            strength: spec.strength ?? 1,
            falloff: spec.falloff ?? 2,
        });
        this._fieldCentersDirty = true;
        return this;
    }

    setColor(color) {
        this.startColor = Gradient.from(color);
        return this;
    }

    setSeed(seed) {
        this.seedValue = seed >>> 0;
        this.rng.reset(this.seedValue);
        return this;
    }

    setCollision(spec) { this.collision(spec); return this; }

    /* ====================================================================== */
    /* Bursts                                                                  */
    /* ====================================================================== */

    addBurst(time = 0, count = 1, cycles = 1, interval = 0.1) {
        this.bursts.push({ time, count: count | 0, cycles: Math.max(1, cycles | 0), interval, fired: 0 });
        return this;
    }

    clearBursts() { this.bursts.length = 0; return this; }

    /**
     * `.burst(30)` — fire 30 particles.
     *
     *   • already running  → they appear this instant
     *   • not running yet  → scheduled at t = 0, and any t = 0 burst the preset
     *                        brought with it is REPLACED. That is what makes
     *                        `createEmitter('swordSlash').burst(30).play()`
     *                        emit exactly 30 rather than 30 + the preset's own.
     *
     * `.burst(30, 1.5)` always ADDS a scheduled burst at t = 1.5 s.
     * Use `addBurst()` directly when you want explicit, additive control.
     */
    burst(count, time) {
        count = count | 0;
        if (time === undefined) {
            if (this.playing && !this.paused && !this.finished) {
                this.emit(count);
            } else {
                for (let i = this.bursts.length - 1; i >= 0; i--) {
                    if (this.bursts[i].time === 0) this.bursts.splice(i, 1);
                }
                this.addBurst(0, count, 1, 0);
            }
        } else {
            this.addBurst(time, count, 1, 0);
        }
        return this;
    }

    /** Always emit immediately, regardless of transport state. */
    emit(count) {
        count = count | 0;
        for (let k = 0; k < count; k++) this.spawnParticle();
        return this;
    }

    /* ====================================================================== */
    /* Attachment                                                              */
    /* ====================================================================== */

    /**
     * Follow a game entity. Accepts THREE.Object3D, anything with `.position`,
     * or a bare `{x,y,z}`.
     * @param {object} entity
     * @param {object} [options] `{offset, inheritVelocity, inheritRotation, bone}`
     */
    attachTo(entity, options = {}) {
        if (!entity) return this;
        let target = entity;
        if (options.bone && typeof entity.getObjectByName === 'function') {
            const found = entity.getObjectByName(options.bone);
            if (found) target = found;
        }
        if (options.child && typeof target.getObjectByName === 'function') {
            const found = target.getObjectByName(options.child);
            if (found) target = found;
        }
        this.attachedTo = target;
        this.attachOffset.x = options.offset?.x ?? options.x ?? 0;
        this.attachOffset.y = options.offset?.y ?? options.y ?? 0;
        this.attachOffset.z = options.offset?.z ?? options.z ?? 0;
        this.attachInheritVelocity = !!options.inheritVelocity;
        this.attachInheritRotation = !!options.inheritRotation;
        this._readEntityPosition(_s0);
        this.position(_s0);
        // Seed the history so the very first update() can estimate entity
        // velocity, and orient right away rather than a frame late.
        this._prevEntityPos.x = _s0.x;
        this._prevEntityPos.y = _s0.y;
        this._prevEntityPos.z = _s0.z;
        this._entityVelocity.x = 0;
        this._entityVelocity.y = 0;
        this._entityVelocity.z = 0;
        this._hasPrevEntityPos = true;
        if (this.attachInheritRotation) this._applyEntityRotation();
        this._transformDirty = true;
        return this;
    }

    /** Point the emitter along the attached entity's forward axis, if it has one. */
    _applyEntityRotation() {
        const e = this.attachedTo;
        if (!e) return;
        if (e.isObject3D && e.matrixWorld) {
            if (typeof e.updateWorldMatrix === 'function') e.updateWorldMatrix(true, false);
            const m = e.matrixWorld.elements;
            const fx = m[8], fy = m[9], fz = m[10];
            const len = Math.hypot(fx, fy, fz);
            if (len > EPSILON) this.setDirection(fx / len, fy / len, fz / len);
        } else if (typeof e.getWorldDirection === 'function') {
            e.getWorldDirection(_s1);
            this.setDirection(_s1.x, _s1.y, _s1.z);
        } else if (e.direction) {
            this.setDirection(e.direction.x, e.direction.y, e.direction.z);
        }
    }

    detach() {
        this.attachedTo = null;
        this._hasPrevEntityPos = false;
        return this;
    }

    _readEntityPosition(out) {
        const e = this.attachedTo;
        if (!e) return out;
        if (e.isObject3D && e.matrixWorld) {
            if (typeof e.updateWorldMatrix === 'function') e.updateWorldMatrix(true, false);
            const m = e.matrixWorld.elements;
            out.x = m[12]; out.y = m[13]; out.z = m[14];
        } else if (typeof e.getWorldPosition === 'function' && e.parent) {
            e.getWorldPosition(_s2);
            out.x = _s2.x; out.y = _s2.y; out.z = _s2.z;
        } else {
            const p = e.position || e;
            out.x = p.x; out.y = p.y; out.z = p.z;
        }
        out.x += this.attachOffset.x;
        out.y += this.attachOffset.y;
        out.z += this.attachOffset.z;
        return out;
    }

    _updateAttachment(dt) {
        if (!this.attachedTo) return;
        this._readEntityPosition(_s0);
        if (this._hasPrevEntityPos && dt > EPSILON) {
            const inv = 1 / dt;
            this._entityVelocity.x = (_s0.x - this._prevEntityPos.x) * inv;
            this._entityVelocity.y = (_s0.y - this._prevEntityPos.y) * inv;
            this._entityVelocity.z = (_s0.z - this._prevEntityPos.z) * inv;
        }
        this._prevEntityPos.x = _s0.x; this._prevEntityPos.y = _s0.y; this._prevEntityPos.z = _s0.z;
        this._hasPrevEntityPos = true;
        this.position.x = _s0.x; this.position.y = _s0.y; this.position.z = _s0.z;

        if (this.attachInheritRotation) this._applyEntityRotation();
        this._transformDirty = true;
    }

    /* ====================================================================== */
    /* Transport                                                               */
    /* ====================================================================== */

    play() {
        if (this.destroyed) return this;
        this.playing = true;
        this.paused = false;
        this.finished = false;
        this.enabled = true;
        this.system._markActive(this);
        return this;
    }

    pause() { this.paused = true; return this; }
    /**
     * Un-pause. A FINISHED emitter is deliberately not resurrected — `restart()`
     * is the verb for that. Without this guard an effect's completed flash
     * sub-emitters would be flipped back to `playing` by a blanket resume().
     */
    resume() {
        if (this.destroyed || this.finished) return this;
        this.paused = false;
        this.playing = true;
        return this;
    }

    /** Stop emitting; existing particles live out their lives. */
    stop() { this.playing = false; this.paused = false; return this; }

    /** Stop emitting and kill everything now. */
    stopAndClear() { return this.stop().clear(); }

    /** Stop, wipe, rewind to t = 0 (stays stopped). */
    reset() {
        this.clear();
        this.time = 0;
        this._emitAccumulator = 0;
        this.finished = false;
        this.paused = false;
        this.playing = false;
        this._recycleCursor = 0;
        for (let i = 0; i < this.bursts.length; i++) this.bursts[i].fired = 0;
        this.rng.reset(this.seedValue);
        if (this._trailHead) { this._trailHead.fill(0); this._trailFill.fill(0); this._trailTimer.fill(0); }
        return this;
    }

    /** reset() then play(). */
    restart() { return this.reset().play(); }

    /* ====================================================================== */
    /* Spawning                                                                */
    /* ====================================================================== */

    /**
     * Birth one particle. @returns {number} local index, or -1 if refused.
     * @param {object} [overrides] one-off field overrides (CREATE_PARTICLE)
     */
    spawnParticle(overrides) {
        if (this.destroyed || this.base < 0) return -1;

        let i;
        if (this.count < this.capacity) {
            i = this.count++;
        } else if (this.overflowPolicy === 'recycle') {
            i = this._recycleCursor;
            this._recycleCursor = this._recycleCursor + 1 >= this.capacity ? 0 : this._recycleCursor + 1;
        } else {
            return -1;
        }

        const idx = this.base + i;
        const pool = this.pool;
        const rng = this.rng;

        if (this._transformDirty) this.updateBasis();

        /* position + direction from the shape */
        this.sampleShape(_s0, _s1);

        const rp = this.randomize.position;
        if (rp) {
            const amt = rng.spec(rp);
            if (amt) {
                rng.inUnitSphere(_s2);
                _s0.x += _s2.x * amt; _s0.y += _s2.y * amt; _s0.z += _s2.z * amt;
            }
        }

        const p3 = idx * 3;
        const pos = pool.positions;
        pos[p3] = _s0.x; pos[p3 + 1] = _s0.y; pos[p3 + 2] = _s0.z;

        /* velocity */
        const speed = rng.spec(this.startSpeed.value);
        let vx = _s1.x * speed, vy = _s1.y * speed, vz = _s1.z * speed;
        const rv = this.randomize.velocity;
        if (rv) {
            const amt = rng.spec(rv);
            if (amt) {
                rng.inUnitSphere(_s2);
                vx += _s2.x * amt; vy += _s2.y * amt; vz += _s2.z * amt;
            }
        }
        if (this.attachInheritVelocity) {
            vx += this._entityVelocity.x; vy += this._entityVelocity.y; vz += this._entityVelocity.z;
        }
        const vel = pool.velocities;
        vel[p3] = vx; vel[p3 + 1] = vy; vel[p3 + 2] = vz;

        const acc = pool.accelerations;
        acc[p3] = this.acceleration.x; acc[p3 + 1] = this.acceleration.y; acc[p3 + 2] = this.acceleration.z;

        /* lifetime */
        let life = rng.spec(this.startLifetime.value);
        const rl = this.randomize.lifetime;
        if (rl) life *= 1 + rng.spec(rl);
        if (life <= EPSILON) life = EPSILON;
        pool.life[idx] = life;
        pool.invLife[idx] = 1 / life;
        pool.age[idx] = 0;

        /* size + rotation */
        let size = rng.spec(this.startSize.value);
        const rs = this.randomize.scale;
        if (rs) size *= 1 + rng.spec(rs);
        pool.startSize[idx] = size;

        let rot = rng.spec(this.startRotation.value);
        const rr = this.randomize.rotation;
        if (rr) rot += rng.spec(rr);
        pool.rotSpeed[idx] = rng.spec(this.startRotationSpeed.value);

        /* colour */
        const c4 = idx * 4;
        const ramp = this.startColor;
        ramp.eval(ramp.times.length > 2 ? rng.next() : 0, _sc);
        const cv = this.colorVariance.value;
        if (cv > 0) {
            const h = rng.signed() * cv;
            _sc.r = clamp01(_sc.r + h);
            _sc.g = clamp01(_sc.g + h * 0.75);
            _sc.b = clamp01(_sc.b - h * 0.35);
        }
        const rc = this.randomize.color;
        if (rc) {
            if (Array.isArray(rc)) parseColor(rc[(rng.next() * rc.length) | 0], _sc);
            else {
                const h = rng.signed() * rng.spec(rc);
                _sc.r = clamp01(_sc.r + h); _sc.g = clamp01(_sc.g + h); _sc.b = clamp01(_sc.b + h);
            }
        }
        const a0 = rng.spec(this.startAlpha.value);
        const scol = pool.startColors, col = pool.colors;
        scol[c4] = _sc.r; scol[c4 + 1] = _sc.g; scol[c4 + 2] = _sc.b; scol[c4 + 3] = a0;
        col[c4] = _sc.r; col[c4 + 1] = _sc.g; col[c4 + 2] = _sc.b;
        col[c4 + 3] = a0 * this.alphaOverLife.eval(0);

        /* render params */
        const params = pool.renderParams;
        params[c4] = size * this.sizeOverLife.eval(0);
        params[c4 + 1] = rot;
        params[c4 + 2] = 0;
        params[c4 + 3] = 0;

        pool.drag[idx] = this.drag.value;
        pool.gravityScale[idx] = 1;
        pool.seed[idx] = rng.next();

        /* flipbook / uv */
        const uvs = pool.uvs;
        const tex = this.material && this.material.texture;
        const fb = tex && tex.flipbook;
        if (fb) {
            const fbook = pool.flipbook;
            fbook[idx * 2] = this.flipbookFps;
            fbook[idx * 2 + 1] = fb.frames;
            const sw = 1 / fb.cols, sh = 1 / fb.rows;
            uvs[c4] = 0; uvs[c4 + 1] = (fb.rows - 1) * sh; uvs[c4 + 2] = sw; uvs[c4 + 3] = sh;
        } else {
            uvs[c4] = 0; uvs[c4 + 1] = 0; uvs[c4 + 2] = 1; uvs[c4 + 3] = 1;
        }

        /* trails */
        if (this.trail.enabled && this._trailHead) {
            this._trailHead[i] = 0;
            this._trailFill[i] = 0;
            this._trailTimer[i] = this.trail.interval;
        }

        if (overrides) this._applyOverrides(idx, overrides);

        pool.spawnedTotal++;
        this.spawnedThisFrame++;
        return i;
    }

    _applyOverrides(idx, o) {
        const pool = this.pool;
        if (o.position) { const q = idx * 3; pool.positions[q] = o.position.x; pool.positions[q + 1] = o.position.y; pool.positions[q + 2] = o.position.z; }
        if (o.velocity) { const q = idx * 3; pool.velocities[q] = o.velocity.x; pool.velocities[q + 1] = o.velocity.y; pool.velocities[q + 2] = o.velocity.z; }
        if (o.color !== undefined) this.writeParticleColor(idx, o.color);
        if (o.alpha !== undefined) pool.colors[idx * 4 + 3] = o.alpha;
        if (o.size !== undefined) { pool.startSize[idx] = o.size; pool.renderParams[idx * 4] = o.size; }
        if (o.lifetime !== undefined) { pool.life[idx] = o.lifetime; pool.invLife[idx] = 1 / Math.max(EPSILON, o.lifetime); }
        if (o.rotation !== undefined) pool.renderParams[idx * 4 + 1] = o.rotation;
        if (o.rotationSpeed !== undefined) pool.rotSpeed[idx] = o.rotationSpeed;
        if (o.drag !== undefined) pool.drag[idx] = o.drag;
        if (o.gravity !== undefined) pool.gravityScale[idx] = o.gravity;
    }

    /* ====================================================================== */
    /* Killing                                                                 */
    /* ====================================================================== */

    /** Kill by LOCAL index using swap-remove. */
    killParticle(i) {
        i = i | 0;
        if (i < 0 || i >= this.count) return false;
        const last = this.count - 1;
        if (i !== last) {
            this.pool.copyParticle(this.base + last, this.base + i);
            if (this._trailRing) {
                const deadRing = this._trailRing[i];
                this._trailRing[i] = this._trailRing[last];
                this._trailRing[last] = deadRing;
                this._trailHead[i] = this._trailHead[last];
                this._trailFill[i] = this._trailFill[last];
                this._trailTimer[i] = this._trailTimer[last];
                this._trailHead[last] = 0;
                this._trailFill[last] = 0;
                this._trailTimer[last] = 0;
            }
        }
        this.count = last;
        const vacated = (this.base + last) * 4;
        this.pool.colors[vacated + 3] = 0;
        this.pool.renderParams[vacated] = 0;
        this.pool.killedTotal++;
        this.killedThisFrame++;
        return true;
    }

    /** Kill every particle; the emitter itself stays usable. */
    clear() {
        const col = this.pool.colors, rp = this.pool.renderParams;
        for (let i = this.base, end = this.base + this.count; i < end; i++) {
            col[i * 4 + 3] = 0;
            rp[i * 4] = 0;
        }
        this.pool.killedTotal += this.count;
        this.count = 0;
        this.trailInstanceCount = 0;
        if (this._trailFill) { this._trailFill.fill(0); this._trailHead.fill(0); }
        return this;
    }

    /* ====================================================================== */
    /* Simulation                                                              */
    /* ====================================================================== */

    /**
     * Advance by `dt` seconds (real time; playbackSpeed is applied inside).
     * @returns {boolean} false once finished AND empty
     */
    update(rawDt) {
        if (this.destroyed || !this.enabled) return false;
        const t0 = this.system.now();

        this.spawnedThisFrame = 0;
        this.killedThisFrame = 0;

        const dt = rawDt * this.playbackSpeed.value;

        this._updateAttachment(dt);
        if (this._transformDirty) this.updateBasis();
        if (this._pendingResize > 0 && this._pendingResize !== this.capacity) {
            const want = this._pendingResize;
            this._pendingResize = 0;
            this.setMaxParticles(want);
        }

        if (this.playing && !this.paused && !this.finished) this._advanceTime(dt);
        if (this.count > 0) this._simulate(dt);
        if (this.trail.enabled && this.count > 0) this._buildTrails();
        else this.trailInstanceCount = 0;

        this.lastUpdateMs = this.system.now() - t0;

        if (this.finished && this.count === 0) {
            if (this.onFinish) this.onFinish(this);
            this.onFinish = null;
            if (this.autoDestroy) { this.system.destroyEmitter(this); return false; }
        }
        return true;
    }

    /** Timeline: delay, duration, loop, continuous rate, bursts. */
    _advanceTime(dt) {
        this.time += dt;
        const delay = this.delay.value;
        if (this.time < delay) return;
        const local = this.time - delay;

        const rate = this.emissionRate.value;
        if (rate > 0) {
            this._emitAccumulator += rate * dt;
            let n = this._emitAccumulator | 0;
            if (n > 0) {
                this._emitAccumulator -= n;
                const cap = this.capacity;
                if (n > cap) n = cap;                 // clamp huge catch-up steps
                for (let k = 0; k < n; k++) this.spawnParticle();
            }
        }

        const bursts = this.bursts;
        for (let b = 0; b < bursts.length; b++) {
            const burst = bursts[b];
            while (burst.fired < burst.cycles && local >= burst.time + burst.fired * burst.interval) {
                this.emit(burst.count);
                burst.fired++;
            }
        }

        const duration = this.duration.value;
        if (Number.isFinite(duration) && local >= duration) {
            if (this.loop.value) {
                this.time -= duration;
                for (let b = 0; b < bursts.length; b++) bursts[b].fired = 0;
            } else {
                this.finished = true;
                this.playing = false;
            }
        }
    }

    /**
     * THE HOT LOOP. Everything is hoisted out; the per-particle body is flat
     * arithmetic over typed arrays with no calls and no allocation.
     */
    _simulate(dt) {
        const pool = this.pool;
        const pos = pool.positions, vel = pool.velocities, acc = pool.accelerations;
        const col = pool.colors, scol = pool.startColors, params = pool.renderParams;
        const age = pool.age, life = pool.life, invLife = pool.invLife;
        const sSize = pool.startSize, rotSpd = pool.rotSpeed, dragArr = pool.drag, gScale = pool.gravityScale;
        const uvs = pool.uvs, fbook = pool.flipbook;

        const base = this.base;
        let count = this.count;
        if (count === 0) return;

        /* ---- hoisted emitter state ---- */
        const g = this.useGlobalGravity ? this.system.gravity : this.gravity;
        const gx = g.x, gy = g.y, gz = g.z;
        const w = this._resolveWind(_s3);
        const wx = w.x, wy = w.y, wz = w.z;

        const turb = this.turbulence, noiseCfg = this.noise;
        const useTurb = turb.enabled && turb.strength !== 0;
        const useNoise = noiseCfg.enabled && noiseCfg.strength !== 0;
        const fEnabled = useTurb || useNoise;
        const fScale = useNoise ? noiseCfg.scale : turb.scale;
        const fSpeed = useNoise ? noiseCfg.speed : turb.speed;
        const fStrength = useNoise ? noiseCfg.strength : turb.strength;
        const useCurl = useNoise && noiseCfg.quality === 'curl';
        const nScroll = noiseCfg.scroll;
        const elapsed = this.system.elapsedTime;

        const sizeCurve = this.sizeOverLife, alphaCurve = this.alphaOverLife;
        const colorRamp = this.colorOverLife.ramp, speedCurve = this.speedOverLife.curve;
        const rotCurve = this.rotationOverLife.curve;

        const orient = this.orientation;
        const stretchy = orient === Orientation.STRETCH;
        const horizontal = orient === Orientation.HORIZONTAL;
        const stretchScale = this.stretchScale, maxStretch = this.maxStretch;

        const coll = this.collision;
        const useCollision = coll.enabled;
        const groundY = coll.groundY !== null && coll.groundY !== undefined ? coll.groundY : this.system.groundY;
        const bounce = coll.bounce;
        const keep = 1 - clamp01(coll.friction);
        const pr = coll.radius;
        const dieOnRest = coll.dieOnRest;
        const planes = coll.planes, nPlanes = planes.length;
        const spheres = coll.spheres, nSpheres = spheres.length;

        const fields = this.forceFields, nFields = fields.length;
        let fieldCenters = null;
        if (nFields > 0) {
            fieldCenters = this._fieldCenters;
            if (!fieldCenters || fieldCenters.length < nFields * 3) {
                fieldCenters = this._fieldCenters = new Float32Array(Math.max(nFields * 3, 12));
            }
            for (let f = 0; f < nFields; f++) {
                const ff = fields[f];
                const src = ff.follow ? this.position : ff.position;
                fieldCenters[f * 3] = src.x;
                fieldCenters[f * 3 + 1] = src.y;
                fieldCenters[f * 3 + 2] = src.z;
            }
        }

        const trailOn = this.trail.enabled && this._trailHead !== null;
        const trailInterval = this.trail.interval;
        const trailLen = this.trail.length | 0;
        const trailBase = this.trailBase;
        const hist = pool.trailHistory;
        const tRing = this._trailRing, tHead = this._trailHead, tFill = this._trailFill, tTimer = this._trailTimer;

        const tex = this.material && this.material.texture;
        const fb = tex && tex.flipbook;
        const flipFrames = fb ? fb.frames : 0;
        const flipCols = fb ? fb.cols : 1;
        const flipRows = fb ? fb.rows : 1;
        const flipSw = fb ? 1 / fb.cols : 1;
        const flipSh = fb ? 1 / fb.rows : 1;

        for (let i = 0; i < count; i++) {
            const idx = base + i;

            /* ---------- age / death ---------- */
            let a = age[idx] + dt;
            const l = life[idx];
            if (a >= l) {
                const last = count - 1;
                if (i !== last) {
                    pool.copyParticle(base + last, idx);
                    if (trailOn) {
                        const deadRing = tRing[i];
                        tRing[i] = tRing[last];
                        tRing[last] = deadRing;
                        tHead[i] = tHead[last];
                        tFill[i] = tFill[last];
                        tTimer[i] = tTimer[last];
                        tHead[last] = 0;
                        tFill[last] = 0;
                        tTimer[last] = 0;
                    }
                }
                count = last;
                const dead4 = (base + last) * 4;
                col[dead4 + 3] = 0;
                params[dead4] = 0;
                pool.killedTotal++;
                this.killedThisFrame++;
                i--;
                continue;
            }
            age[idx] = a;

            const p3 = idx * 3;
            const c4 = idx * 4;
            const t = a * invLife[idx];
            let killNow = false;

            /* ---------- accumulate forces ---------- */
            let px = pos[p3], py = pos[p3 + 1], pz = pos[p3 + 2];
            let ax = acc[p3] + gx * gScale[idx] + wx;
            let ay = acc[p3 + 1] + gy * gScale[idx] + wy;
            let az = acc[p3 + 2] + gz * gScale[idx] + wz;

            if (fEnabled) {
                if (useCurl) {
                    curlNoise(px * fScale + nScroll.x, py * fScale + nScroll.y, pz * fScale + elapsed * fSpeed + nScroll.z, _s2);
                } else {
                    cheapTurbulence(px * fScale + nScroll.x, py * fScale + nScroll.y, pz * fScale + nScroll.z, elapsed * fSpeed, _s2);
                }
                ax += _s2.x * fStrength;
                ay += _s2.y * fStrength;
                az += _s2.z * fStrength;
            }

            for (let f = 0; f < nFields; f++) {
                const ff = fields[f];
                const fc = f * 3;
                const dx = fieldCenters[fc] - px, dy = fieldCenters[fc + 1] - py, dz = fieldCenters[fc + 2] - pz;
                const d2 = dx * dx + dy * dy + dz * dz;
                const rad = ff.radius;
                if (d2 > rad * rad || d2 < EPSILON) continue;
                const dist = Math.sqrt(d2);
                const s = (ff.strength * Math.pow(1 - dist / rad, ff.falloff)) / dist;
                if (ff.type === 'vortex') { ax += -dz * s; az += dx * s; ay += dy * s * 0.25; }
                else if (ff.type === 'repel') { ax -= dx * s; ay -= dy * s; az -= dz * s; }
                else { ax += dx * s; ay += dy * s; az += dz * s; }
            }

            /* ---------- integrate ---------- */
            let vx = vel[p3] + ax * dt;
            let vy = vel[p3 + 1] + ay * dt;
            let vz = vel[p3 + 2] + az * dt;

            const d = dragArr[idx];
            if (d > 0) {
                const damp = 1 / (1 + d * dt);
                vx *= damp; vy *= damp; vz *= damp;
            }
            if (speedCurve) {
                const m = speedCurve.eval(t);
                vx *= m; vy *= m; vz *= m;
            }
            vel[p3] = vx; vel[p3 + 1] = vy; vel[p3 + 2] = vz;

            px += vx * dt; py += vy * dt; pz += vz * dt;

            /* ---------- collision ---------- */
            if (useCollision) {
                if (groundY !== null && groundY !== undefined && py - pr < groundY) {
                    py = groundY + pr;
                    if (vy < 0) vy = -vy * bounce;
                    vx *= keep; vz *= keep;
                    vel[p3] = vx; vel[p3 + 1] = vy; vel[p3 + 2] = vz;
                    if (dieOnRest > 0 && vy * vy + vx * vx + vz * vz < dieOnRest * dieOnRest) killNow = true;
                }
                for (let pi = 0; pi < nPlanes; pi++) {
                    const pl = planes[pi];
                    const n = pl.normal;
                    const dist = (px - pl.point.x) * n.x + (py - pl.point.y) * n.y + (pz - pl.point.z) * n.z;
                    if (dist < pr) {
                        const push = pr - dist;
                        px += n.x * push; py += n.y * push; pz += n.z * push;
                        const vn = vx * n.x + vy * n.y + vz * n.z;
                        if (vn < 0) {
                            const rest = pl.restitution !== undefined ? pl.restitution : bounce;
                            const j = -(1 + rest) * vn;
                            vx = (vx + n.x * j) * keep;
                            vy = (vy + n.y * j) * keep;
                            vz = (vz + n.z * j) * keep;
                            vel[p3] = vx; vel[p3 + 1] = vy; vel[p3 + 2] = vz;
                        }
                    }
                }
                for (let si = 0; si < nSpheres; si++) {
                    const sp = spheres[si];
                    const dx = px - sp.center.x, dy = py - sp.center.y, dz = pz - sp.center.z;
                    const rad = sp.radius + pr;
                    const d2 = dx * dx + dy * dy + dz * dz;
                    if (d2 < rad * rad && d2 > EPSILON) {
                        const dist = Math.sqrt(d2);
                        const nx = dx / dist, ny = dy / dist, nz = dz / dist;
                        px = sp.center.x + nx * rad; py = sp.center.y + ny * rad; pz = sp.center.z + nz * rad;
                        const vn = vx * nx + vy * ny + vz * nz;
                        if (vn < 0) {
                            const j = -(1 + bounce) * vn;
                            vx = (vx + nx * j) * keep;
                            vy = (vy + ny * j) * keep;
                            vz = (vz + nz * j) * keep;
                            vel[p3] = vx; vel[p3 + 1] = vy; vel[p3 + 2] = vz;
                        }
                    }
                }
            }

            pos[p3] = px; pos[p3 + 1] = py; pos[p3 + 2] = pz;

            /* ---------- appearance ---------- */
            let rot = params[c4 + 1] + rotSpd[idx] * dt;
            if (rotCurve) rot += (rotCurve.eval(t) - rotCurve.eval(t - dt * invLife[idx] < 0 ? 0 : t - dt * invLife[idx])) * TAU;
            if (horizontal) rot = 0;
            params[c4 + 1] = rot;

            params[c4] = sSize[idx] * sizeCurve.eval(t);

            if (stretchy) {
                const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
                const st = sp * stretchScale;
                params[c4 + 2] = st > maxStretch ? maxStretch : st;
            } else if (params[c4 + 2] !== 0) {
                params[c4 + 2] = 0;
            }

            const alpha = scol[c4 + 3] * alphaCurve.eval(t);
            col[c4 + 3] = alpha > 0 ? alpha : 0;

            if (colorRamp) {
                colorRamp.eval(t, _sc);
                col[c4] = scol[c4] * _sc.r;
                col[c4 + 1] = scol[c4 + 1] * _sc.g;
                col[c4 + 2] = scol[c4 + 2] * _sc.b;
            } else {
                col[c4] = scol[c4];
                col[c4 + 1] = scol[c4 + 1];
                col[c4 + 2] = scol[c4 + 2];
            }

            /* ---------- retire particles that are done ----------
               Two cases: settled on a collider (dieOnRest), or fully faded out.
               The age gate matters: curves that ramp UP from zero would
               otherwise cull every particle on its very first frame. */
            if (killNow || (t > 0.25 && alpha <= 0.0008 && params[c4] <= 0.0002)) {
                const lastCull = count - 1;
                if (i !== lastCull) {
                    pool.copyParticle(base + lastCull, idx);
                    if (trailOn) {
                        const deadRing = tRing[i];
                        tRing[i] = tRing[lastCull];
                        tRing[lastCull] = deadRing;
                        tHead[i] = tHead[lastCull];
                        tFill[i] = tFill[lastCull];
                        tTimer[i] = tTimer[lastCull];
                        tHead[lastCull] = 0;
                        tFill[lastCull] = 0;
                        tTimer[lastCull] = 0;
                    }
                }
                count = lastCull;
                const culled4 = (base + lastCull) * 4;
                col[culled4 + 3] = 0;
                params[culled4] = 0;
                pool.killedTotal++;
                this.killedThisFrame++;
                i--;
                continue;
            }

            /* ---------- flipbook ---------- */
            if (flipFrames > 1) {
                let frame = (a * fbook[idx * 2]) | 0;
                if (frame >= flipFrames) frame = flipFrames - 1;
                const cx = frame % flipCols;
                const cy = (frame / flipCols) | 0;
                uvs[c4] = cx * flipSw;
                uvs[c4 + 1] = (flipRows - 1 - cy) * flipSh;
                uvs[c4 + 2] = flipSw;
                uvs[c4 + 3] = flipSh;
                params[c4 + 3] = frame;
            }

            /* ---------- trail sampling ---------- */
            if (trailOn) {
                let tt = tTimer[i] + dt;
                if (tt >= trailInterval) {
                    tTimer[i] = tt - trailInterval;
                    const ho = (trailBase + tRing[i] * trailLen + tHead[i]) * 3;
                    hist[ho] = px; hist[ho + 1] = py; hist[ho + 2] = pz;
                    tHead[i] = tHead[i] + 1 >= trailLen ? 0 : tHead[i] + 1;
                    if (tFill[i] < trailLen) tFill[i] = tFill[i] + 1;
                }
            }
        }

        this.count = count;
    }

    _resolveWind(out) {
        const mode = this.windMode;
        if (mode === 'override') { out.x = this.wind.x; out.y = this.wind.y; out.z = this.wind.z; }
        else if (mode === 'add') {
            const gw = this.system.wind;
            out.x = gw.x + this.wind.x; out.y = gw.y + this.wind.y; out.z = gw.z + this.wind.z;
        } else {
            const gw = this.system.wind;
            out.x = gw.x; out.y = gw.y; out.z = gw.z;
        }
        return out;
    }

    /** Pack the per-particle ring buffers into draw-ready trail quad instances. */
    _buildTrails() {
        const pool = this.pool;
        const hist = pool.trailHistory;
        const tp = pool.trailPositions, tq = pool.trailParams, tc = pool.trailColors;
        if (!hist || !tp || this.trailBase < 0) { this.trailInstanceCount = 0; return; }

        const len = this.trail.length | 0;
        const width = this.trail.width;
        const falloff = this.trail.falloff;
        const wFalloff = this.trail.widthFalloff;
        const instBase = this.trailInstanceBase;
        const instMax = this.trailInstanceSize;
        const col = pool.colors;
        const tRing = this._trailRing, tHead = this._trailHead, tFill = this._trailFill;
        let n = 0;

        for (let i = 0, len2 = this.count; i < len2; i++) {
            const fill = tFill[i];
            if (fill < 2) continue;
            const ring = tRing[i];
            const head = tHead[i];
            const c4 = (this.base + i) * 4;
            const br = col[c4], bg = col[c4 + 1], bb = col[c4 + 2], ba = col[c4 + 3];
            if (ba <= 0.001) continue;
            const ringBase = this.trailBase + ring * len;

            for (let j = 0; j < fill; j++) {
                if (n >= instMax) break;
                let slot = head - 1 - j;
                while (slot < 0) slot += len;
                const ho = (ringBase + slot) * 3;
                const f = 1 - j / fill;
                const io = (instBase + n) * 3;
                const iq = (instBase + n) * 4;
                tp[io] = hist[ho]; tp[io + 1] = hist[ho + 1]; tp[io + 2] = hist[ho + 2];
                tq[iq] = width * Math.pow(f, wFalloff);
                tq[iq + 1] = 0; tq[iq + 2] = 0; tq[iq + 3] = 0;
                tc[iq] = br; tc[iq + 1] = bg; tc[iq + 2] = bb;
                tc[iq + 3] = ba * Math.pow(f, falloff);
                n++;
            }
        }
        this.trailInstanceCount = n;
    }

    /* ====================================================================== */
    /* Per-particle commands                                                   */
    /* ====================================================================== */

    /** A reusable cursor bound to local index `i`. Release it when done. */
    getParticle(i) { return this.system.cursors.acquire().bind(this, i); }
    releaseParticle(cursor) { this.system.cursors.release(cursor); }

    writeParticleColor(idx, color) {
        parseColor(color, _sc);
        const c4 = idx * 4, p = this.pool;
        p.startColors[c4] = _sc.r; p.startColors[c4 + 1] = _sc.g; p.startColors[c4 + 2] = _sc.b;
        p.colors[c4] = _sc.r; p.colors[c4 + 1] = _sc.g; p.colors[c4 + 2] = _sc.b;
        return this;
    }

    setParticleField(localIndex, field, x, y, z) {
        if (localIndex < 0 || localIndex >= this.count) return this;
        const o = (this.base + localIndex) * 3;
        const arr = field === 'position' ? this.pool.positions
            : field === 'velocity' ? this.pool.velocities : this.pool.accelerations;
        arr[o] = x; arr[o + 1] = y; arr[o + 2] = z;
        return this;
    }

    setParticleScalar(localIndex, field, value) {
        if (localIndex < 0 || localIndex >= this.count) return this;
        const idx = this.base + localIndex;
        const p = this.pool;
        switch (field) {
            case 'size': p.renderParams[idx * 4] = value; p.startSize[idx] = value; break;
            case 'scale': p.startSize[idx] = value; break;
            case 'rotation': p.renderParams[idx * 4 + 1] = value; break;
            case 'alpha': p.colors[idx * 4 + 3] = value; p.startColors[idx * 4 + 3] = value; break;
            case 'lifetime': p.life[idx] = value; p.invLife[idx] = value > 0 ? 1 / value : 0; break;
            case 'gravityScale': p.gravityScale[idx] = value; break;
            case 'drag': p.drag[idx] = value; break;
            case 'rotationSpeed': p.rotSpeed[idx] = value; break;
            default: break;
        }
        return this;
    }

    setParticleColor(localIndex, color) {
        if (localIndex < 0 || localIndex >= this.count) return this;
        return this.writeParticleColor(this.base + localIndex, color);
    }

    /** UPDATE_PARTICLE — advance one particle only (scripted set-pieces, tests). */
    updateParticle(localIndex, dt = 1 / 60) {
        if (localIndex < 0 || localIndex >= this.count) return false;
        const idx = this.base + localIndex;
        const pool = this.pool;
        const p3 = idx * 3, c4 = idx * 4;

        pool.age[idx] += dt;
        if (pool.age[idx] >= pool.life[idx]) { this.killParticle(localIndex); return false; }

        const g = this.useGlobalGravity ? this.system.gravity : this.gravity;
        const w = this._resolveWind(_s3);
        let vx = pool.velocities[p3] + (pool.accelerations[p3] + g.x * pool.gravityScale[idx] + w.x) * dt;
        let vy = pool.velocities[p3 + 1] + (pool.accelerations[p3 + 1] + g.y * pool.gravityScale[idx] + w.y) * dt;
        let vz = pool.velocities[p3 + 2] + (pool.accelerations[p3 + 2] + g.z * pool.gravityScale[idx] + w.z) * dt;
        const d = pool.drag[idx];
        if (d > 0) { const damp = 1 / (1 + d * dt); vx *= damp; vy *= damp; vz *= damp; }
        pool.velocities[p3] = vx; pool.velocities[p3 + 1] = vy; pool.velocities[p3 + 2] = vz;
        pool.positions[p3] += vx * dt;
        pool.positions[p3 + 1] += vy * dt;
        pool.positions[p3 + 2] += vz * dt;

        const t = pool.age[idx] * pool.invLife[idx];
        pool.renderParams[c4] = pool.startSize[idx] * this.sizeOverLife.eval(t);
        pool.renderParams[c4 + 1] += pool.rotSpeed[idx] * dt;
        pool.colors[c4 + 3] = pool.startColors[c4 + 3] * this.alphaOverLife.eval(t);
        return true;
    }

    /* ====================================================================== */
    /* Render hand-off (no drawing code lives here)                            */
    /* ====================================================================== */

    /**
     * Everything a renderer needs for one frame. The returned object is REUSED
     * per emitter, so calling this every frame allocates nothing.
     * @param {{x:number,y:number,z:number}|null} [viewPos] camera position, for sorting
     */
    getRenderData(viewPos) {
        const out = this._renderData || (this._renderData = {
            emitter: this, id: this.id, name: this.name,
            positions: null, colors: null, params: null, uvs: null,
            base: 0, count: 0, material: null, orientation: 'billboard',
            velocities: null, velocityBase: 0, useVelocity: false,
            trailPositions: null, trailParams: null, trailColors: null,
            trailBase: 0, trailCount: 0,
            renderLayer: 0, sortMode: 'none', visible: false,
            stretchScale: 0, maxStretch: 4,
        });

        const needsRepack = this.sortMode !== SortMode.NONE || this.simulationSpace === 'local';
        let positions = this.pool.positions;
        let colors = this.pool.colors;
        let params = this.pool.renderParams;
        let uvs = this.pool.uvs;
        let base = this.base;

        if (needsRepack && this.count > 0) {
            this._repackForUpload(viewPos);
            positions = this._uploadPos; colors = this._uploadCol;
            params = this._uploadParams; uvs = this._uploadUv;
            base = 0;
        }

        out.positions = positions;
        out.colors = colors;
        out.params = params;
        out.uvs = uvs;
        out.base = base;
        out.count = this.count;
        out.material = this.material;
        out.orientation = this.orientation;
        out.velocities = this.pool.velocities;
        // Velocity-aligned stretching needs the velocity array indexed the same
        // way as the position array, which is not true while repacking.
        out.velocityBase = needsRepack ? -1 : this.base;
        out.useVelocity = this.orientation === Orientation.STRETCH && !needsRepack;
        out.trailPositions = this.pool.trailPositions;
        out.trailParams = this.pool.trailParams;
        out.trailColors = this.pool.trailColors;
        out.trailBase = this.trailInstanceBase;
        out.trailCount = this.trail.enabled ? this.trailInstanceCount : 0;
        out.renderLayer = this.renderLayer;
        out.sortMode = this.sortMode;
        out.stretchScale = this.stretchScale;
        out.maxStretch = this.maxStretch;
        out.visible = this.visible && this.enabled && this.count > 0 && this.material !== null;
        return out;
    }

    /** Local-space transform and/or depth sort into reusable scratch buffers. */
    _repackForUpload(viewPos) {
        const n = this.count;
        if (!this._uploadPos || this._uploadPos.length < n * 3) this._allocUploadScratch(n);

        const pool = this.pool;
        const dstP = this._uploadPos, dstC = this._uploadCol, dstQ = this._uploadParams, dstU = this._uploadUv;
        const srcP = pool.positions, srcC = pool.colors, srcQ = pool.renderParams, srcU = pool.uvs;
        const local = this.simulationSpace === 'local';
        const sorted = this.sortMode !== SortMode.NONE && viewPos;

        const localP = this._uploadLocalPos;
        if (local) {
            const targetP = sorted ? localP : dstP;
            const r = this.right, u = this.up, f = this.direction;
            const ox = this.position.x, oy = this.position.y, oz = this.position.z;
            for (let i = 0, s = this.base * 3, d = 0; i < n; i++, s += 3, d += 3) {
                const wx = srcP[s] - ox, wy = srcP[s + 1] - oy, wz = srcP[s + 2] - oz;
                targetP[d] = wx * r.x + wy * r.y + wz * r.z;
                targetP[d + 1] = wx * u.x + wy * u.y + wz * u.z;
                targetP[d + 2] = wx * f.x + wy * f.y + wz * f.z;
            }
        }

        if (sorted) {
            const keys = this._sortKeys, order = this._sortOrder;
            const pp = local ? localP : srcP;
            const off = local ? 0 : this.base * 3;
            const vx = viewPos.x, vy = viewPos.y, vz = viewPos.z;
            for (let i = 0; i < n; i++) {
                const s = off + i * 3;
                const dx = pp[s] - vx, dy = pp[s + 1] - vy, dz = pp[s + 2] - vz;
                keys[i] = dx * dx + dy * dy + dz * dz;
                order[i] = i;
            }
            // Insertion sort: the previous frame's order is nearly correct, so
            // this runs in ~O(n) in practice and allocates nothing.
            const back = this.sortMode === SortMode.BACK;
            for (let i = 1; i < n; i++) {
                const key = keys[order[i]], val = order[i];
                let j = i - 1;
                while (j >= 0 && (back ? keys[order[j]] < key : keys[order[j]] > key)) {
                    order[j + 1] = order[j]; j--;
                }
                order[j + 1] = val;
            }
            for (let k = 0; k < n; k++) {
                const i = order[k];
                const s3 = (this.base + i) * 3, s4 = (this.base + i) * 4;
                const d3 = k * 3, d4 = k * 4;
                if (local) { const t3 = i * 3; dstP[d3] = localP[t3]; dstP[d3 + 1] = localP[t3 + 1]; dstP[d3 + 2] = localP[t3 + 2]; }
                else { dstP[d3] = srcP[s3]; dstP[d3 + 1] = srcP[s3 + 1]; dstP[d3 + 2] = srcP[s3 + 2]; }
                dstC[d4] = srcC[s4]; dstC[d4 + 1] = srcC[s4 + 1]; dstC[d4 + 2] = srcC[s4 + 2]; dstC[d4 + 3] = srcC[s4 + 3];
                dstQ[d4] = srcQ[s4]; dstQ[d4 + 1] = srcQ[s4 + 1]; dstQ[d4 + 2] = srcQ[s4 + 2]; dstQ[d4 + 3] = srcQ[s4 + 3];
                dstU[d4] = srcU[s4]; dstU[d4 + 1] = srcU[s4 + 1]; dstU[d4 + 2] = srcU[s4 + 2]; dstU[d4 + 3] = srcU[s4 + 3];
            }
            return;
        }

        if (local) {
            for (let i = 0; i < n; i++) {
                const s4 = (this.base + i) * 4, d4 = i * 4;
                dstC[d4] = srcC[s4]; dstC[d4 + 1] = srcC[s4 + 1]; dstC[d4 + 2] = srcC[s4 + 2]; dstC[d4 + 3] = srcC[s4 + 3];
                dstQ[d4] = srcQ[s4]; dstQ[d4 + 1] = srcQ[s4 + 1]; dstQ[d4 + 2] = srcQ[s4 + 2]; dstQ[d4 + 3] = srcQ[s4 + 3];
                dstU[d4] = srcU[s4]; dstU[d4 + 1] = srcU[s4 + 1]; dstU[d4 + 2] = srcU[s4 + 2]; dstU[d4 + 3] = srcU[s4 + 3];
            }
        }
    }

    /** World-space AABB of the live particles. Returned object is reused. */
    computeBounds(out) {
        const b = out || this._bounds || (this._bounds = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, valid: false });
        if (this.count === 0) { b.valid = false; return b; }
        const p = this.pool.positions;
        let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
        for (let i = 0, s = this.base * 3; i < this.count; i++, s += 3) {
            const x = p[s], y = p[s + 1], z = p[s + 2];
            if (x < mnx) mnx = x; if (x > mxx) mxx = x;
            if (y < mny) mny = y; if (y > mxy) mxy = y;
            if (z < mnz) mnz = z; if (z > mxz) mxz = z;
        }
        b.minX = mnx; b.minY = mny; b.minZ = mnz;
        b.maxX = mxx; b.maxY = mxy; b.maxZ = mxz;
        b.valid = true;
        return b;
    }

    /* ====================================================================== */
    /* Teardown                                                                */
    /* ====================================================================== */

    /** Public API — completely release GPU and CPU resources. */
    destroy() {
        if (this.destroyed) return this;
        this.system.destroyEmitter(this, true);
        return this;
    }

    /** Internal, called by ParticleSystem.destroyEmitter(). */
    _release() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.playing = false;
        this.clear();
        this._releaseTrail();
        if (this.base >= 0) {
            this.pool.releaseParticles(this.base, this.capacity);
            this.base = -1;
        }
        if (this.material) { this.system.materials.release(this.material); this.material = null; }
        this.system.notifyRendererEmitterRemoved(this);
        this.attachedTo = null;
        this.onFinish = null;
        this.forceFields.length = 0;
        this.bursts.length = 0;
        this.collision.planes.length = 0;
        this.collision.spheres.length = 0;
        this._uploadPos = this._uploadCol = this._uploadParams = this._uploadUv = null;
        this._sortKeys = this._sortOrder = null;
        this._fieldCenters = null;
        this._renderData = null;
        this._bounds = null;
        this._fieldCenters = null;
        this.capacity = 0;
        this.count = 0;
    }

    /* ====================================================================== */
    /* Fluent aliases (data fields keep the natural names; these are the verbs) */
    /* ====================================================================== */

    lifetime(v) { this.startLifetime(v); return this; }
    speed(v) { this.startSpeed(v); return this; }
    velocity(v) {
        if (v && typeof v === 'object' && 'x' in v) { this.direction(v); this.startSpeed(Math.hypot(v.x, v.y, v.z)); }
        else this.startSpeed(v);
        return this;
    }
    size(v) { this.startSize(v); return this; }
    scale(v) { this.startSize(v); return this; }
    color(v) { return this.setColor(v); }
    alpha(v) { this.startAlpha(v); return this; }
    rotation(v) { this.startRotation(v); return this; }
    rotationSpeed(v) { this.startRotationSpeed(v); return this; }
    rate(v) { this.emissionRate(v); return this; }
    emission(v) { this.emissionRate(v); return this; }
    /** `.texture('slash_spark.png')` — swap the sprite; material is re-resolved. */
    texture(v) { return this.setTexture(v); }
    /** `.blendMode('add')` — 'add' | 'normal' | 'premultiplied' | 'multiply' | 'screen' | 'subtract' */
    blendMode(v) { return this.setBlendMode(v); }
    /** Alias of blendMode(). (`material` itself is the live ParticleMaterial.) */
    blend(v) { return this.setBlendMode(v); }
    orient(v) { this.orientation = v; return this; }
    sort(v) { this.sortMode = v === true ? SortMode.BACK : (v || SortMode.NONE); return this; }
    space(v) { this.simulationSpace = v === 'local' ? 'local' : 'world'; return this; }
    visible_(v) { this.visible = !!v; return this; }
    autoDestroyOnFinish(v = true) { this.autoDestroy = !!v; return this; }
    then(fn) { this.onFinish = fn; return this; }

    /** Raw command dispatch against this emitter. */
    dispatch(op, a = 0, b = 0, c = 0, d = 0, obj = null) {
        return this.system.dispatch(op, this, a, b, c, d, obj);
    }

    /** Serializable snapshot — handy for saving effects or writing presets. */
    toJSON() {
        return {
            name: this.name,
            position: this.position.clone(),
            direction: this.direction.clone(),
            shape: this.shape.toJSON(),
            emissionRate: this.emissionRate.value,
            maxParticles: this.maxParticles.value,
            duration: this.duration.value,
            loop: this.loop.value,
            lifetime: this.startLifetime.value,
            speed: this.startSpeed.value,
            size: this.startSize.value,
            alpha: this.startAlpha.value,
            drag: this.drag.value,
            gravity: this.gravity.clone(),
            blendMode: this.material ? this.material.blendMode : 'normal',
            texture: this.material ? this.material.textureSpec : null,
            alive: this.count,
        };
    }

    toString() {
        return `[ParticleEmitter ${this.name} id=${this.id} ${this.count}/${this.capacity} ${this.playing ? (this.paused ? 'paused' : 'playing') : 'idle'}]`;
    }
}

/* -------------------------------------------------------------------------- */

function normalizeShape(spec) {
    if (typeof spec === 'string') return { type: spec };
    if (!spec || typeof spec !== 'object') return spec;
    const out = { ...spec };
    if (spec.angle !== undefined && spec.angleInRadians !== true) out.angle = spec.angle * DEG2RAD;
    if (spec.arc !== undefined && spec.arcInRadians !== true) out.arc = spec.arc * DEG2RAD;
    if (spec.height !== undefined) out.scale = { ...(out.scale || {}), y: spec.height };
    if (spec.width !== undefined) out.scale = { ...(out.scale || {}), x: spec.width };
    if (spec.depth !== undefined) out.scale = { ...(out.scale || {}), z: spec.depth };
    if (typeof out.scale === 'number') out.scale = { x: out.scale, y: out.scale, z: out.scale };
    return out;
}

export { Curve1D, Gradient };
export default ParticleEmitter;
