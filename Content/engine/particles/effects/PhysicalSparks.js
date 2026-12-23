/**
 * PhysicalSparks.js — Project A.G.Y.
 *
 * High-performance, physically-based high-carbon steel spark engine engineered for Project A.G.Y.'s SCALE (2.8683),
 * linear HDR + UnrealBloom pipeline, CombatJuice hit-stop/slow-mo, and mobile/desktop tiers.
 *
 * Key Optimizations:
 *  1. Swap-Remove Compact Active Pool: CPU simulates ONLY [0..activeCount), GPU draws ONLY
 *     `instanceCount = activeCount`, and Three.js uploads ONLY the active sub-range via
 *     pre-allocated updateRange objects (0.00 ms CPU / 0 draw calls when idle!).
 *  2. Quality-Tier Budgets & Zero-Overdraw Floor Spill: Floor light-spill uses a separate
 *     tiny compact buffer capped to the hottest near-ground sparks (0 on LOW/mobile, 12 MED,
 *     18 HIGH, 24 ULTRA).
 *  3. Per-Burst Cached Terrain Elevation: Resolves ground Y once per burst/grind (zero
 *     per-spark raycasts), storing `FLOOR_Y[i]` so sparks bounce & rest flush on hills/valleys.
 *  4. 100% Zero-GC Hot Path: Flat Float32Array/Uint8Array SOA buffers + inline xorshift32
 *     PRNG + cached Box-Muller spare normal — zero heap allocations per frame or burst.
 */

import * as THREE from 'three';

const TAU = Math.PI * 2.0;
const WORLD_SCALE = 2.8683;

const QUALITY_TIERS = Object.freeze({
    LOW:    Object.freeze({ maxSparks: 420,  spillMax: 0,   burstScale: 0.48, coolBoost: 1.35 }),
    MEDIUM: Object.freeze({ maxSparks: 760,  spillMax: 12,  burstScale: 0.72, coolBoost: 1.12 }),
    HIGH:   Object.freeze({ maxSparks: 1120, spillMax: 18,  burstScale: 1.00, coolBoost: 1.00 }),
    ULTRA:  Object.freeze({ maxSparks: 1500, spillMax: 24,  burstScale: 1.25, coolBoost: 0.92 }),
});

// Pre-allocated scratch vectors (Zero-GC)
const _dirScratch = { x: 0, y: 0, z: 0 };
const _normDir = { x: 1, y: 0.25, z: 0 };
const _camForward = new THREE.Vector3();
const _sparkBounds = new THREE.Sphere();
const _resSize = new THREE.Vector2(1280, 720);

const SPARK_VERT = /* glsl */ `
uniform vec2 uRes;
uniform float uPx;
uniform float uShutter;
attribute vec4 aPS;
attribute vec4 aVH;
attribute float aSeed;
varying vec2 vLoc;
varying float vL;
varying float vR;
varying float vHeat;
varying float vSeed;

void main() {
    float h = aVH.w;
    vec4 vPos0 = viewMatrix * vec4(aPS.xyz, 1.0);
    vec4 vPos1 = viewMatrix * vec4(aPS.xyz - aVH.xyz * uShutter, 1.0);
    vec4 c0 = projectionMatrix * vPos0;
    vec4 c1 = projectionMatrix * vPos1;
    if (h <= 0.02 || c0.w <= 0.12 || c1.w <= 0.12) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vLoc = vec2(0.0);
        vL = 0.0;
        vR = 1.0;
        vHeat = 0.0;
        vSeed = 0.0;
        return;
    }
    vec2 s0 = (c0.xy / c0.w) * 0.5 * uRes;
    vec2 s1 = (c1.xy / c1.w) * 0.5 * uRes;
    vec2 d = s0 - s1;
    float L = min(length(d), min(uRes.x, uRes.y) * 0.12);
    vec2 ax = L > 0.0001 ? d / max(length(d), 0.0001) : vec2(1.0, 0.0);
    vec2 pp = vec2(-ax.y, ax.x);
    float r = clamp(aPS.w * uPx / c0.w, 1.1, 4.5);
    float hw = r * 4.5;
    float along = position.x < 0.0 ? -hw : L + hw;
    float across = position.y * hw;
    vec2 sp = s0 + ax * (along - L) + pp * across;
    gl_Position = vec4((sp / (0.5 * uRes)) * c0.w, c0.z, c0.w);
    vLoc = vec2(along, across);
    vL = L;
    vR = r;
    // Fade fragments crossing the eye instead of drawing an opaque cluster.
    vHeat = h * smoothstep(0.12, 1.05, c0.w);
    vSeed = aSeed;
}
`;

const SPARK_FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vLoc;
varying float vL;
varying float vR;
varying float vHeat;
varying float vSeed;

vec3 blackbody(float h) {
    vec3 c = mix(vec3(0.42, 0.035, 0.004), vec3(1.0, 0.32, 0.045), smoothstep(0.03, 0.30, h));
    c = mix(c, vec3(1.0, 0.64, 0.16), smoothstep(0.28, 0.56, h));
    c = mix(c, vec3(1.0, 0.88, 0.52), smoothstep(0.55, 0.80, h));
    c = mix(c, vec3(1.0, 0.98, 0.90), smoothstep(0.80, 1.00, h));
    return c;
}

void main() {
    float dx = vLoc.x - clamp(vLoc.x, 0.0, vL);
    float d = length(vec2(dx, vLoc.y));
    float u = mix(1.0, clamp(vLoc.x / max(vL, 0.001), 0.0, 1.0), smoothstep(0.5, 3.0, vL));
    float w = vR * mix(0.34, 1.0, u);
    float core = exp(-(d * d) / max(w * w, 0.25) * 1.12);
    float glow = exp(-d / max(vR * 2.1, 0.5)) * 0.36;
    float tail = mix(0.10, 1.0, pow(u, 1.45));
    float fl = 0.84 + 0.16 * sin(uTime * (46.0 + vSeed * 68.0) + vSeed * 40.0);
    float I = (core + glow) * tail * fl;
    float b = pow(vHeat, 1.15) * 2.4;
    vec3 col = blackbody(vHeat) * b * I;
    // White-hot HDR core radiance (>1.0 triggers UnrealBloomPass & stays vivid under CombatJuice desat)
    col += vec3(1.45, 1.32, 1.08) * core * tail * pow(vHeat, 2.8) * 1.15;
    // Soft HDR shoulder so overlapping additive sparks stay rich without clipping harshly
    col = col / (1.0 + col * 0.28);
    gl_FragColor = vec4(col, 1.0);
}
`;

const SPILL_VERT = /* glsl */ `
attribute vec4 aSpill; // xyz = world floor pos (y = groundY + 0.04), w = radius
attribute float aSpillI;
varying vec2 vC;
varying float vI;

void main() {
    float I = aSpillI;
    if (I <= 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vC = vec2(0.0);
        vI = 0.0;
        return;
    }
    float R = aSpill.w;
    vec3 w = vec3(aSpill.x + position.x * R, aSpill.y, aSpill.z - position.y * R);
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
    vC = position.xy;
    vI = I;
}
`;

const SPILL_FRAG = /* glsl */ `
varying vec2 vC;
varying float vI;

void main() {
    float r = length(vC);
    float f = exp(-r * r * 4.2) * (1.0 - smoothstep(0.68, 1.0, r));
    gl_FragColor = vec4(vec3(1.15, 0.56, 0.22) * vI * f, 1.0);
}
`;

const FLASH_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FLASH_FRAG = /* glsl */ `
uniform float uI;
varying vec2 vUv;

void main() {
    vec2 p = vUv;
    float r = length(p);
    float core = exp(-r * r * 18.0);
    float halo = exp(-r * 3.6) * 0.28;
    float rays = exp(-abs(p.x) * 38.0) * exp(-abs(p.y) * 2.4)
               + exp(-abs(p.y) * 38.0) * exp(-abs(p.x) * 2.4);
    float I = (core * 1.9 + halo + rays * 0.72) * uI * (1.0 - smoothstep(0.58, 1.0, r));
    vec3 col = vec3(1.35, 1.08, 0.68) * I;
    gl_FragColor = vec4(col, 1.0);
}
`;

export class PhysicalSparks {
    /**
     * @param {THREE.Scene} scene
     * @param {THREE.WebGLRenderer|null} [renderer=null]
     * @param {Object} [options]
     * @param {boolean} [options.mobilePerfMode=false]
     * @param {'LOW'|'MEDIUM'|'HIGH'|'ULTRA'} [options.quality]
     * @param {Function|null} [options.getGroundY=null] - Optional fast terrain elevation resolver (x, z, fallbackY) => y
     */
    constructor(scene, renderer = null, options = {}) {
        this.scene = scene;
        this.renderer = renderer;
        this.mobilePerfMode = Boolean(options.mobilePerfMode);
        this.getGroundY = typeof options.getGroundY === 'function' ? options.getGroundY : null;
        this.disposed = false;

        // Hard buffer capacity (allocated once, never reallocated on quality changes)
        this._bufferCap = this.mobilePerfMode ? QUALITY_TIERS.LOW.maxSparks : QUALITY_TIERS.ULTRA.maxSparks;
        this._spillCap = this.mobilePerfMode ? 0 : QUALITY_TIERS.ULTRA.spillMax;

        // Active runtime budget (adjusted dynamically by setQuality)
        this.maxSparks = this._bufferCap;
        this.spillMax = this._spillCap;
        this.burstScale = 1.0;
        this.coolBoost = 1.0;
        this.gravity = 24.0;      // Calibrated for SCALE = 2.8683 (heroic glowing arcs)
        this.shutter = 0.024;     // Motion-blur shutter time (scaled live by CombatJuice timeScale)

        // Compact active SOA buffers [0 .. activeCount)
        const N = this._bufferCap;
        this.PS = new Float32Array(N * 4);       // x, y, z, radius
        this.VH = new Float32Array(N * 4);       // vx, vy, vz, heat [0..1]
        this.SEED = new Float32Array(N);         // per-spark flicker & flutter seed
        this.AGE = new Float32Array(N);          // seconds alive
        this.COOL = new Float32Array(N);         // cooling rate
        this.DRAG = new Float32Array(N);         // quadratic air drag coeff
        this.FATE_AT = new Float32Array(N);      // age threshold for burst/fizzle
        this.FLOOR_Y = new Float32Array(N);      // cached local ground elevation
        this.FATE = new Uint8Array(N);           // 0 = normal, 1 = carbon-steel star burst, 2 = fizzle
        this.REST = new Uint8Array(N);           // 0 = airborne, 1 = resting ember on floor

        this.activeCount = 0;
        this._evictCursor = 0;
        this._simTime = 0;
        this._lastFov = -1;
        this._lastResW = -1;
        this._lastResH = -1;

        // Fast zero-GC PRNG state (xorshift32 + Box-Muller spare)
        this._rngState = 0x9e3779b9;
        this._hasGaussSpare = false;
        this._gaussSpare = 0;

        // Pre-allocated Three.js partial upload ranges (Zero-GC, no deprecated updateRange)
        this._psRange = { start: 0, count: 0 };
        this._vhRange = { start: 0, count: 0 };
        this._seedRange = { start: 0, count: 0 };
        this._spillPosRange = { start: 0, count: 0 };
        this._spillIRange = { start: 0, count: 0 };

        // Impact flash state
        this._flashIntensity = 0;
        this._flashScale = 1.0;
        this._flashPos = new THREE.Vector3();

        this._buildMeshes();
        this.setQuality(options.quality || (this.mobilePerfMode ? 'LOW' : 'HIGH'));
    }

    /** @private */
    _rnd() {
        let x = this._rngState;
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        this._rngState = x;
        return (x >>> 0) * 2.3283064365386963e-10; // [0, 1)
    }

    /** @private */
    _gauss() {
        if (this._hasGaussSpare) {
            this._hasGaussSpare = false;
            return this._gaussSpare;
        }
        let u1 = this._rnd();
        if (u1 < 1e-6) u1 = 1e-6;
        const u2 = this._rnd() * TAU;
        const mag = Math.sqrt(-2.0 * Math.log(u1));
        this._gaussSpare = mag * Math.sin(u2);
        this._hasGaussSpare = true;
        return mag * Math.cos(u2);
    }

    /** @private */
    _randUnit() {
        const z = this._rnd() * 2.0 - 1.0;
        const a = this._rnd() * TAU;
        const r = Math.sqrt(Math.max(0.0, 1.0 - z * z));
        _dirScratch.x = r * Math.cos(a);
        _dirScratch.y = r * Math.sin(a);
        _dirScratch.z = z;
        return _dirScratch;
    }

    /** @private */
    _coneDir(dx, dy, dz, ang) {
        let ux, uy, uz;
        if (Math.abs(dy) < 0.9) {
            ux = -dz; uy = 0; uz = dx;
        } else {
            ux = 0; uy = dz; uz = -dy;
        }
        const ul = Math.hypot(ux, uy, uz) || 1.0;
        ux /= ul; uy /= ul; uz /= ul;
        const vx = dy * uz - dz * uy;
        const vy = dz * ux - dx * uz;
        const vz = dx * uy - dy * ux;
        const cosT = 1.0 - Math.pow(this._rnd(), 1.4) * (1.0 - Math.cos(ang));
        const sinT = Math.sqrt(Math.max(0.0, 1.0 - cosT * cosT));
        const phi = this._rnd() * TAU;
        const c = Math.cos(phi) * sinT;
        const s = Math.sin(phi) * sinT;
        _dirScratch.x = dx * cosT + ux * c + vx * s;
        _dirScratch.y = dy * cosT + uy * c + vy * s;
        _dirScratch.z = dz * cosT + uz * c + vz * s;
        return _dirScratch;
    }

    /** @private */
    _buildMeshes() {
        const quadPos = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
        const quadIdx = [0, 1, 2, 0, 2, 3];

        // 1. Motion-Blurred Physical Sparks Mesh (1 draw call, dynamic instanceCount)
        this._aPS = new THREE.InstancedBufferAttribute(this.PS, 4).setUsage(THREE.DynamicDrawUsage);
        this._aVH = new THREE.InstancedBufferAttribute(this.VH, 4).setUsage(THREE.DynamicDrawUsage);
        this._aSeed = new THREE.InstancedBufferAttribute(this.SEED, 1).setUsage(THREE.DynamicDrawUsage);

        this._sparkGeo = new THREE.InstancedBufferGeometry();
        this._sparkGeo.setAttribute('position', new THREE.BufferAttribute(quadPos, 3));
        this._sparkGeo.setIndex(quadIdx);
        this._sparkGeo.setAttribute('aPS', this._aPS);
        this._sparkGeo.setAttribute('aVH', this._aVH);
        this._sparkGeo.setAttribute('aSeed', this._aSeed);
        this._sparkGeo.instanceCount = 0;

        this._sparkMat = new THREE.ShaderMaterial({
            transparent: true,
            depthTest: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: {
                uTime: { value: 0 },
                uRes: { value: new THREE.Vector2(1280, 720) },
                uPx: { value: 720 },
                uShutter: { value: this.shutter },
            },
            vertexShader: SPARK_VERT,
            fragmentShader: SPARK_FRAG,
        });

        this.sparkMesh = new THREE.Mesh(this._sparkGeo, this._sparkMat);
        this.sparkMesh.name = 'PhysicalSparksMesh';
        this.sparkMesh.frustumCulled = false;
        this.sparkMesh.renderOrder = 14;
        this.sparkMesh.visible = false;
        if (this.scene) this.scene.add(this.sparkMesh);

        // 2. Bounded Low-Overdraw Floor Light Spill Mesh (disabled on mobile/LOW)
        this._spillMesh = null;
        if (this._spillCap > 0) {
            this._spillPosArr = new Float32Array(this._spillCap * 4);
            this._spillIArr = new Float32Array(this._spillCap);
            this._aSpill = new THREE.InstancedBufferAttribute(this._spillPosArr, 4).setUsage(THREE.DynamicDrawUsage);
            this._aSpillI = new THREE.InstancedBufferAttribute(this._spillIArr, 1).setUsage(THREE.DynamicDrawUsage);

            this._spillGeo = new THREE.InstancedBufferGeometry();
            this._spillGeo.setAttribute('position', new THREE.BufferAttribute(quadPos, 3));
            this._spillGeo.setIndex(quadIdx);
            this._spillGeo.setAttribute('aSpill', this._aSpill);
            this._spillGeo.setAttribute('aSpillI', this._aSpillI);
            this._spillGeo.instanceCount = 0;

            this._spillMat = new THREE.ShaderMaterial({
                transparent: true,
                depthTest: true,
                depthWrite: false,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                vertexShader: SPILL_VERT,
                fragmentShader: SPILL_FRAG,
            });

            this._spillMesh = new THREE.Mesh(this._spillGeo, this._spillMat);
            this._spillMesh.name = 'PhysicalSparksSpill';
            this._spillMesh.frustumCulled = false;
            this._spillMesh.renderOrder = 12;
            this._spillMesh.visible = false;
            if (this.scene) this.scene.add(this._spillMesh);
        }

        // 3. Anamorphic Cross-Ray Contact Flash Mesh
        this._flashGeo = new THREE.PlaneGeometry(2, 2);
        this._flashMat = new THREE.ShaderMaterial({
            transparent: true,
            depthTest: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: { uI: { value: 0 } },
            vertexShader: FLASH_VERT,
            fragmentShader: FLASH_FRAG,
        });

        this.flashMesh = new THREE.Mesh(this._flashGeo, this._flashMat);
        this.flashMesh.name = 'PhysicalSparksFlash';
        this.flashMesh.frustumCulled = true;
        this.flashMesh.renderOrder = 15;
        this.flashMesh.visible = false;
        if (this.scene) this.scene.add(this.flashMesh);
    }

    /**
     * Dynamically scales spark pool cap, burst density, and floor light-spill budget
     * to match VisualManager's active quality tier (zero buffer reallocation).
     * @param {'LOW'|'MEDIUM'|'HIGH'|'ULTRA'} tier
     */
    setQuality(tier) {
        const key = (typeof tier === 'string') ? tier.toUpperCase() : 'HIGH';
        const cfg = this.mobilePerfMode
            ? QUALITY_TIERS.LOW
            : (QUALITY_TIERS[key] || QUALITY_TIERS.HIGH);
        this.maxSparks = Math.min(this._bufferCap, cfg.maxSparks);
        this.spillMax = Math.min(this._spillCap, cfg.spillMax);
        this.burstScale = cfg.burstScale;
        this.coolBoost = cfg.coolBoost;
        if (this.activeCount > this.maxSparks) {
            this.activeCount = this.maxSparks;
        }
        if (this._spillMesh && this.spillMax <= 0) {
            this._spillMesh.visible = false;
        }
    }

    /**
     * Resolves local terrain elevation once per burst (zero per-spark raycasts).
     * @private
     */
    _resolveFloorY(x, y, z, explicitFloorY) {
        if (typeof explicitFloorY === 'number' && Number.isFinite(explicitFloorY)) {
            return explicitFloorY;
        }
        if (this.getGroundY) {
            const resolved = this.getGroundY(x, z, y);
            if (typeof resolved === 'number' && Number.isFinite(resolved)) {
                return resolved;
            }
        }
        if (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number') {
            return Math.min(y - 0.1, window.spawnGroundY);
        }
        return y - 1.5 * WORLD_SCALE;
    }

    /** @private */
    _spawn(x, y, z, vx, vy, vz, size, heat, fate, fateAt, floorY) {
        let i;
        if (this.activeCount < this.maxSparks) {
            i = this.activeCount++;
        } else {
            // Pool saturated: overwrite oldest/rotating slot cleanly (Zero-GC, never drops fresh bursts)
            i = this._evictCursor % this.maxSparks;
            this._evictCursor = (i + 1) % this.maxSparks;
        }
        const a = i * 4;
        this.PS[a] = x;
        this.PS[a + 1] = y;
        this.PS[a + 2] = z;
        this.PS[a + 3] = size;
        this.VH[a] = vx;
        this.VH[a + 1] = vy;
        this.VH[a + 2] = vz;
        this.VH[a + 3] = heat;
        this.SEED[i] = this._rnd();
        this.AGE[i] = 0;
        this.REST[i] = 0;
        const sizeNorm = size / 2.0; // scale-calibrated cooling & drag
        this.COOL[i] = (0.0155 / sizeNorm) * (0.85 + this._rnd() * 0.30) * this.coolBoost;
        this.DRAG[i] = (0.0022 / sizeNorm) * (0.80 + this._rnd() * 0.40);
        this.FATE[i] = fate;
        this.FATE_AT[i] = fateAt;
        this.FLOOR_Y[i] = floorY;
    }

    /** @private */
    _emitOne(x, y, z, dx, dy, dz, cone, meanSpeed, iso, floorY, fragChance = 0.42) {
        const d = this._rnd() < iso ? this._randUnit() : this._coneDir(dx, dy, dz, cone);
        let sp = meanSpeed * Math.exp(this._gauss() * 0.52);
        if (sp < 2.8) sp = 2.8;
        else if (sp > 42.0) sp = 42.0;
        // Scale-calibrated molten iron radii (12mm..52mm at SCALE=2.8683)
        const size = 0.012 + Math.pow(this._rnd(), 2.55) * 0.040;
        let fate = 0;
        let fateAt = 0;
        const q = this._rnd();
        if (size > 0.026) {
            if (q < fragChance) {
                fate = 1; // Carbon-steel mid-air star fragmentation!
                fateAt = 0.09 + this._rnd() * 0.36;
            } else if (q < fragChance + 0.12) {
                fate = 2; // Sudden cool fizzle
                fateAt = 0.14 + this._rnd() * 0.34;
            }
        } else if (q < 0.22) {
            fate = 2;
            fateAt = 0.05 + this._rnd() * 0.26;
        }
        this._spawn(
            x, y, z,
            d.x * sp, d.y * sp, d.z * sp,
            size, 0.86 + this._rnd() * 0.14,
            fate, fateAt, floorY
        );
    }

    /**
     * Mid-air high-carbon steel star fragmentation (4..8 white-hot sub-fragments).
     * Frees the parent slot before spawning children so saturated pools never clobber slot i.
     * @private
     */
    _fragment(i) {
        const a = i * 4;
        const x = this.PS[a];
        const y = this.PS[a + 1];
        const z = this.PS[a + 2];
        const sz = this.PS[a + 3];
        const floorY = this.FLOOR_Y[i];
        const pvx = this.VH[a] * 0.55;
        const pvy = this.VH[a + 1] * 0.55;
        const pvz = this.VH[a + 2] * 0.55;
        this._removeAt(i);
        const n = this.mobilePerfMode ? (3 + ((this._rnd() * 3) | 0)) : (4 + ((this._rnd() * 5) | 0));
        for (let k = 0; k < n; k++) {
            const d = this._randUnit();
            const s = 3.0 + this._rnd() * 8.2;
            const childSize = Math.max(0.009, sz * (0.36 + this._rnd() * 0.28));
            this._spawn(
                x, y, z,
                pvx + d.x * s, pvy + d.y * s, pvz + d.z * s,
                childSize, 1.0, 0, 0, floorY
            );
        }
    }

    /**
     * Fires a full high-carbon steel Sword Clash spark explosion + anamorphic star flash.
     * @param {{x:number,y:number,z:number}} position - 3D blade contact point
     * @param {{x:number,y:number,z:number}|null} [direction=null] - Separation/spray axis
     * @param {number} [power=1.0] - Intensity scale (higher in 1P for close-up spectacle)
     * @param {number|null} [floorY=null] - Optional cached terrain height beneath clash
     */
    clash(position, direction = null, power = 1.0, floorY = null) {
        if (this.disposed || !position) return;
        const px = position.x || 0;
        const py = position.y || 0;
        const pz = position.z || 0;

        let dx = direction ? (direction.x || 0) : 0;
        let dy = direction ? (direction.y || 0) : 0.35;
        let dz = direction ? (direction.z || 0) : 1;
        const dLen = Math.hypot(dx, dy, dz);
        if (dLen > 0.001) {
            dx /= dLen; dy /= dLen; dz /= dLen;
        } else {
            dx = 0; dy = 0.35; dz = 0.936;
        }

        const p = Math.min(1.65, Math.max(0.35, Number(power) || 1.0));
        const resolvedFloor = this._resolveFloorY(px, py, pz, floorY);
        const count = Math.max(24, Math.round(80 * p * this.burstScale));
        const meanSpeed = 16.5 * (0.85 + 0.15 * p);

        for (let i = 0; i < count; i++) {
            this._emitOne(px, py, pz, dx, dy, dz, 1.08, meanSpeed, 0.28, resolvedFloor, 0.44);
        }

        this._flashPos.set(px, py, pz);
        this._flashIntensity = Math.min(0.82, Math.max(this._flashIntensity, 0.60 * p));
        this._flashScale = 0.72 + 0.24 * p;
    }

    /**
     * Fires a focused directional grind/scrape spark spray (Slide 1 Ground-Scraper,
     * Air 3 Meteor Plunge impact, Perfect Ukemi spark flash, or blade-lock grind).
     * @param {{x:number,y:number,z:number}} position
     * @param {{x:number,y:number,z:number}|null} [direction=null]
     * @param {number} [power=0.85]
     * @param {number|null} [floorY=null]
     */
    grindBurst(position, direction = null, power = 0.85, floorY = null) {
        if (this.disposed || !position) return;
        const px = position.x || 0;
        const py = position.y || 0;
        const pz = position.z || 0;

        let dx = direction ? (direction.x || 0) : 0;
        let dy = direction ? (direction.y || 0) : 0.55;
        let dz = direction ? (direction.z || 0) : 1;
        const dLen = Math.hypot(dx, dy, dz);
        if (dLen > 0.001) {
            dx /= dLen; dy /= dLen; dz /= dLen;
        } else {
            dx = 0; dy = 0.55; dz = 0.835;
        }

        const p = Math.min(1.5, Math.max(0.25, Number(power) || 0.85));
        const resolvedFloor = this._resolveFloorY(px, py, pz, floorY);
        const count = Math.max(14, Math.round(52 * p * this.burstScale));
        const meanSpeed = 13.5 * (0.85 + 0.15 * p);

        for (let i = 0; i < count; i++) {
            this._emitOne(px, py, pz, dx, dy, dz, 0.68, meanSpeed, 0.12, resolvedFloor, 0.30);
        }

        this._flashPos.set(px, py, pz);
        this._flashIntensity = Math.min(1.25, Math.max(this._flashIntensity, 0.58 * p));
        this._flashScale = 0.95 + 0.35 * p;
    }

    /**
     * Advances live spark physics, O(1) swap-remove compaction, bounded floor light-spill,
     * anamorphic flash decay, and partial GPU sub-buffer uploads (Zero-GC; 0.00ms when idle!).
     *
     * @param {number} dt - Simulation delta time (scaled by CombatJuice hit-stop/slow-mo)
     * @param {number} [realDt=dt] - Wall-clock real delta time (for crisp flash decay)
     * @param {number} [timeScale=1.0] - Current sim timeScale (accurately scales shutter streak length!)
     * @param {THREE.PerspectiveCamera|null} [camera=null]
     * @param {THREE.Frustum|null} [frustum=null] Padded active camera frustum
     */
    update(dt, realDt = dt, timeScale = 1.0, camera = null, frustum = null) {
        if (this.disposed) return;

        // Zero-cost idle fast-path: 0 CPU loop, 0 GPU uploads, 0 draw calls!
        if (this.activeCount === 0 && this._flashIntensity <= 0.005) {
            if (this.sparkMesh.visible) this.sparkMesh.visible = false;
            if (this._spillMesh && this._spillMesh.visible) this._spillMesh.visible = false;
            if (this.flashMesh.visible) this.flashMesh.visible = false;
            return;
        }

        const simDt = Math.min(Math.max(dt || 0, 0), 0.05);
        const wallDt = Math.min(Math.max(realDt || simDt, 0.0001), 0.05);
        this._simTime += wallDt;

        // 1. Sync screen resolution & vertical pixel focal length uniform (zero allocs)
        if (camera) {
            let rw = 1280;
            let rh = 720;
            if (this.renderer && typeof this.renderer.getDrawingBufferSize === 'function') {
                this.renderer.getDrawingBufferSize(_resSize);
                rw = Math.max(1, _resSize.x);
                rh = Math.max(1, _resSize.y);
            }
            const fov = camera.fov || 67;
            if (rw !== this._lastResW || rh !== this._lastResH || Math.abs(fov - this._lastFov) > 0.01) {
                this._lastResW = rw;
                this._lastResH = rh;
                this._lastFov = fov;
                this._sparkMat.uniforms.uRes.value.set(rw, rh);
                this._sparkMat.uniforms.uPx.value = rh / (2.0 * Math.tan(fov * Math.PI / 360.0));
            }
        }

        // 2. Simulate ONLY packed live sparks [0..activeCount) with O(1) swap-remove on death
        const PS = this.PS;
        const VH = this.VH;
        const SEED = this.SEED;
        const AGE = this.AGE;
        const COOL = this.COOL;
        const DRAG = this.DRAG;
        const FATE_AT = this.FATE_AT;
        const FLOOR_Y = this.FLOOR_Y;
        const FATE = this.FATE;
        const REST = this.REST;
        const G = this.gravity;

        const spillEnabled = Boolean(this._spillMesh && this.spillMax > 0);
        const spillPos = this._spillPosArr;
        const spillI = this._spillIArr;
        const spillLimit = this.spillMax;
        let spillCount = 0;

        if (simDt > 0 && this.activeCount > 0) {
            let i = 0;
            while (i < this.activeCount) {
                const a = i * 4;
                let h = VH[a + 3];
                const age = (AGE[i] += simDt);

                // Mid-air fragmentation or sudden fizzle
                const f = FATE[i];
                if (f !== 0 && age >= FATE_AT[i]) {
                    if (f === 1) {
                        this._fragment(i);
                        continue; // parent removed; process swapped-in particle at same index i
                    }
                    COOL[i] = 14.0 * this.coolBoost;
                    FATE[i] = 0;
                }

                let vx = VH[a];
                let vy = VH[a + 1];
                let vz = VH[a + 2];
                const r = PS[a + 3];
                const fy = FLOOR_Y[i];

                if (REST[i]) {
                    const fr = Math.max(0.0, 1.0 - 7.5 * simDt);
                    vx *= fr;
                    vz *= fr;
                    vy = 0;
                    PS[a] += vx * simDt;
                    PS[a + 2] += vz * simDt;
                    PS[a + 1] = fy + r;
                } else {
                    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
                    const dmp = 1.0 / (1.0 + (0.16 + DRAG[i] * sp) * simDt);
                    vx *= dmp;
                    vy *= dmp;
                    vz *= dmp;
                    vy -= G * simDt;

                    // Subtle aerodynamic ember flutter
                    const flutter = SEED[i] * 61.0 + age * 37.0;
                    vx += Math.sin(flutter) * 1.8 * simDt;
                    vz += Math.cos(flutter * 1.3) * 1.8 * simDt;

                    PS[a] += vx * simDt;
                    PS[a + 1] += vy * simDt;
                    PS[a + 2] += vz * simDt;

                    // Terrain bounce + resting ember transition
                    if (PS[a + 1] < fy + r) {
                        PS[a + 1] = fy + r;
                        if (vy < -2.2) {
                            const vn = -vy;
                            const e = 0.28 + this._rnd() * 0.28;
                            vy = vn * e;
                            vx *= 0.72;
                            vz *= 0.72;
                            const scatter = vn * 0.24;
                            vx += (this._rnd() - 0.5) * scatter * 2.0;
                            vz += (this._rnd() - 0.5) * scatter * 2.0;
                            h -= 0.04;
                        } else {
                            REST[i] = 1;
                            vy = 0;
                        }
                    }
                }

                // Radiative blackbody cooling
                h -= simDt * COOL[i] * (0.30 + h) * (REST[i] ? 0.85 : 1.0);
                if (h <= 0.03) {
                    this._removeAt(i);
                    continue;
                }

                VH[a] = vx;
                VH[a + 1] = vy;
                VH[a + 2] = vz;
                VH[a + 3] = h;

                // Collect bounded near-ground hottest sparks for zero-overdraw floor light spill
                if (spillEnabled && spillCount < spillLimit && h > 0.22) {
                    const heightAboveFloor = PS[a + 1] - fy;
                    if (heightAboveFloor < 1.5) {
                        const sa = spillCount * 4;
                        spillPos[sa] = PS[a];
                        spillPos[sa + 1] = fy + 0.04;
                        spillPos[sa + 2] = PS[a + 2];
                        spillPos[sa + 3] = 0.35 + heightAboveFloor * 0.22;
                        spillI[spillCount] = h * h * 0.032 * (1 - heightAboveFloor / 1.5);
                        spillCount++;
                    }
                }

                i++;
            }
        }

        // 3. Partial GPU sub-buffer upload for ONLY live sparks (Zero-GC)
        const nLive = this.activeCount;
        this._sparkGeo.instanceCount = nLive;
        const shutter = this.shutter * Math.max(0.18, Math.min(1.2, timeScale));
        let visible = !frustum;
        // Positions are shader attributes. Three cannot infer the swept bounds
        // from the unit quad. Keep simulating invisible bursts for re-entry.
        for (let i = 0; !visible && i < nLive; i++) {
            const a = i * 4;
            const speed = Math.abs(VH[a]) + Math.abs(VH[a + 1]) + Math.abs(VH[a + 2]);
            _sparkBounds.center.set(PS[a], PS[a + 1], PS[a + 2]);
            _sparkBounds.radius = 0.5 + shutter * speed;
            visible = frustum.intersectsSphere(_sparkBounds);
        }
        this.sparkMesh.visible = nLive > 0 && visible;
        if (this.sparkMesh.visible) {
            this._sparkMat.uniforms.uTime.value = this._simTime;
            // Scale shutter by simTimeScale so hit-stop freezes razor streaks cleanly without blowing up
            this._sparkMat.uniforms.uShutter.value = shutter;

            this._psRange.start = 0;
            this._psRange.count = nLive * 4;
            this._aPS.updateRanges.length = 0;
            this._aPS.updateRanges[0] = this._psRange;
            this._aPS.needsUpdate = true;

            this._vhRange.start = 0;
            this._vhRange.count = nLive * 4;
            this._aVH.updateRanges.length = 0;
            this._aVH.updateRanges[0] = this._vhRange;
            this._aVH.needsUpdate = true;

            this._seedRange.start = 0;
            this._seedRange.count = nLive;
            this._aSeed.updateRanges.length = 0;
            this._aSeed.updateRanges[0] = this._seedRange;
            this._aSeed.needsUpdate = true;
        }

        // 4. Keep the frozen samples during hit-stop but recheck the moving camera.
        if (this._spillMesh) {
            const wasVisible = this._spillMesh.visible;
            if (simDt === 0 && nLive > 0 && spillEnabled) spillCount = this._spillGeo.instanceCount;
            this._spillGeo.instanceCount = spillCount;
            let spillVisible = !frustum;
            for (let i = 0; !spillVisible && i < spillCount; i++) {
                _sparkBounds.center.fromArray(spillPos, i * 4);
                _sparkBounds.radius = spillPos[i * 4 + 3] * Math.SQRT2;
                spillVisible = frustum.intersectsSphere(_sparkBounds);
            }
            this._spillMesh.visible = spillCount > 0 && spillVisible;
            if (this._spillMesh.visible && (simDt > 0 || !wasVisible)) {
                this._spillPosRange.start = 0;
                this._spillPosRange.count = spillCount * 4;
                this._aSpill.updateRanges.length = 0;
                this._aSpill.updateRanges[0] = this._spillPosRange;
                this._aSpill.needsUpdate = true;

                this._spillIRange.start = 0;
                this._spillIRange.count = spillCount;
                this._aSpillI.updateRanges.length = 0;
                this._aSpillI.updateRanges[0] = this._spillIRange;
                this._aSpillI.needsUpdate = true;
            }
        }

        // 5. Anamorphic Cross-Ray Contact Flash billboard (decays on real wall-clock)
        if (this._flashIntensity > 0.005) {
            this._flashIntensity *= Math.exp(-wallDt * 15.0);
            if (this._flashIntensity <= 0.005) {
                this._flashIntensity = 0;
                this.flashMesh.visible = false;
            } else {
                this.flashMesh.visible = true;
                this.flashMesh.position.copy(this._flashPos);
                let sc = this._flashScale * (0.45 + Math.min(1.0, this._flashIntensity) * 0.55);
                if (camera) {
                    this.flashMesh.quaternion.copy(camera.quaternion);
                    if (camera.isPerspectiveCamera) {
                        // Plane spans [-1,1]. Limit its diameter to 12% of the shorter screen axis,
                        // including during a first-person FOV kick or near-plane crossing.
                        camera.getWorldDirection(_camForward);
                        const view = camera.matrixWorldInverse.elements;
                        const depth = -(view[2] * this._flashPos.x + view[6] * this._flashPos.y +
                            view[10] * this._flashPos.z + view[14]);
                        const shift = Math.min(0.10, Math.max(0, depth - camera.near) * 0.08);
                        const projection = camera.projectionMatrix.elements;
                        const limit = 0.12 * (depth - shift) / Math.max(projection[0], projection[5]);
                        this.flashMesh.visible = depth > camera.near;
                        this.flashMesh.position.addScaledVector(_camForward, -shift);
                        sc = Math.min(sc, Math.max(0, limit));
                    }
                }
                this.flashMesh.scale.setScalar(sc);
                this._flashMat.uniforms.uI.value = this._flashIntensity;
            }
        } else if (this.flashMesh.visible) {
            this.flashMesh.visible = false;
        }
    }

    /**
     * O(1) swap-remove keeping live particles tightly packed in [0..activeCount).
     * @private
     */
    _removeAt(i) {
        const last = --this.activeCount;
        if (i !== last) {
            const dst4 = i * 4;
            const src4 = last * 4;
            this.PS[dst4] = this.PS[src4];
            this.PS[dst4 + 1] = this.PS[src4 + 1];
            this.PS[dst4 + 2] = this.PS[src4 + 2];
            this.PS[dst4 + 3] = this.PS[src4 + 3];

            this.VH[dst4] = this.VH[src4];
            this.VH[dst4 + 1] = this.VH[src4 + 1];
            this.VH[dst4 + 2] = this.VH[src4 + 2];
            this.VH[dst4 + 3] = this.VH[src4 + 3];

            this.SEED[i] = this.SEED[last];
            this.AGE[i] = this.AGE[last];
            this.COOL[i] = this.COOL[last];
            this.DRAG[i] = this.DRAG[last];
            this.FATE_AT[i] = this.FATE_AT[last];
            this.FLOOR_Y[i] = this.FLOOR_Y[last];
            this.FATE[i] = this.FATE[last];
            this.REST[i] = this.REST[last];
        }
    }

    /** Clears all live sparks immediately (e.g., match reset / respawn). */
    clear() {
        this.activeCount = 0;
        this._flashIntensity = 0;
        this.sparkMesh.visible = false;
        if (this._spillMesh) this._spillMesh.visible = false;
        this.flashMesh.visible = false;
    }

    /** Frees all GPU buffers, geometries, and shader materials cleanly. */
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.clear();
        if (this.scene) {
            if (this.sparkMesh) this.scene.remove(this.sparkMesh);
            if (this._spillMesh) this.scene.remove(this._spillMesh);
            if (this.flashMesh) this.scene.remove(this.flashMesh);
        }
        if (this._sparkGeo) this._sparkGeo.dispose();
        if (this._sparkMat) this._sparkMat.dispose();
        if (this._spillGeo) this._spillGeo.dispose();
        if (this._spillMat) this._spillMat.dispose();
        if (this._flashGeo) this._flashGeo.dispose();
        if (this._flashMat) this._flashMat.dispose();
        this.scene = null;
        this.renderer = null;
        this.getGroundY = null;
    }
}

export default PhysicalSparks;
