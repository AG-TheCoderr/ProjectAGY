import * as THREE from 'three';

const _zAxis = new THREE.Vector3(0, 0, 1);
const _tempQuat = new THREE.Quaternion();
const _scratchColor = new THREE.Color();
const _hotWhite = new THREE.Color(0xfff9d6);

const SHARD_COUNT = 6;

const TILE_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const TILE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uHotColor;
uniform float uProgress;
uniform float uAgeSec;
uniform float uChain;
uniform float uSeed;

varying vec2 vUv;

float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
}

void main() {
    // Centered coordinates on CircleGeometry(R, 6): outer hex flat edges sit at hexD == 1.0
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float a = atan(p.y, p.x);

    float hexD = max(abs(p.y), abs(p.x) * 0.8660254 + abs(p.y) * 0.5) / 0.8660254;
    if (hexD > 1.02) discard;

    // 1. Sharp double-bevel hexagonal crystal frame
    float outerRim = smoothstep(0.84, 0.96, hexD) * (1.0 - smoothstep(0.985, 1.02, hexD));
    float innerBevel = exp(-abs(hexD - 0.77) * 42.0) * 0.72;

    // 2. Rotating sacred rune ring & 6-point hex lattice
    float rotA = a + uAgeSec * (1.7 + uChain * 2.3) + uSeed * 6.28318;
    float runeRing = exp(-abs(r - 0.46) * 34.0) * (0.55 + 0.45 * sin(rotA * 12.0));
    float spokeWave = abs(sin(rotA * 3.0));
    float spokes = exp(-spokeWave * 28.0) * smoothstep(0.14, 0.30, r) * (1.0 - smoothstep(0.76, 0.86, hexD)) * 0.52;

    // 3. Center boot-contact diamond core
    float diam = abs(p.x) + abs(p.y);
    float core = exp(-diam * 9.0) * (1.25 + uChain * 0.45);

    // 4. Frame-0 Boot-Plant Lock-In Flash (0..50ms)
    float plantFlash = exp(-uAgeSec * 38.0) * (1.0 - hexD * 0.35);

    // 5. Kick-off expanding radial pressure ripple (launches right after 28ms plant beat)
    float waveT = max(0.0, (uAgeSec - 0.022) * 4.8);
    float waveR = waveT * 1.15;
    float ripple = exp(-abs(r - waveR) * 18.0) * exp(-waveT * 2.2) * (1.0 + uChain * 0.5);

    // 6. Procedural jagged spiderweb crystal fracture lines propagating outward on kick
    float sectorCount = 7.0;
    float jitter = sin(r * 22.0 + uSeed * 19.0) * 0.08 + sin(r * 47.0 - uSeed * 11.0) * 0.035;
    float angNorm = (a + 3.14159265) / 6.2831853 + uSeed;
    float sectorId = floor(angNorm * sectorCount + jitter * 0.45);
    float sectorFrac = fract(angNorm * sectorCount + jitter * 0.45);
    float distToCrack = min(sectorFrac, 1.0 - sectorFrac) * max(0.12, r);
    float crackFront = clamp((uAgeSec - 0.028) * 7.8, 0.0, 1.18);
    float crackMask = smoothstep(0.038, 0.004, distToCrack) * smoothstep(crackFront + 0.08, crackFront - 0.06, r) * step(0.026, uAgeSec);
    // Secondary ring fracture at r ~ 0.56
    float ringCrack = exp(-abs(r - (0.54 + jitter * 0.5)) * 55.0) * smoothstep(0.06, 0.14, uAgeSec) * 0.65;
    float cracks = clamp(crackMask + ringCrack, 0.0, 1.3);

    // 7. Faceted crystal shard dissolve in the final half of tile lifespan
    float facetId = sectorId + floor(r * 3.0) * 13.0 + uSeed * 31.0;
    float facetSeed = hash11(facetId);
    float dissolveStart = 0.38 + facetSeed * 0.46;
    float facetAlive = 1.0 - smoothstep(dissolveStart, min(0.99, dissolveStart + 0.16), uProgress);
    float dissolveEdge = smoothstep(dissolveStart - 0.05, dissolveStart + 0.02, uProgress) * facetAlive;

    // 8. Glass base fill with subtle crystal facet shading
    float glassFill = (0.18 + 0.12 * (1.0 - hexD) + 0.06 * facetSeed) * facetAlive;

    // Combine layers into luminous anime gold + white-hot highlight energy
    float lineEnergy = (outerRim * 1.45 + innerBevel + runeRing + spokes + core + ripple * 1.35 + cracks * 1.25 + dissolveEdge * 0.85) * (0.35 + 0.65 * facetAlive);
    float hotMix = clamp(plantFlash * 0.95 + core * 0.55 + ripple * 0.65 + cracks * 0.55 + outerRim * 0.35 + uChain * 0.22, 0.0, 1.0);
    vec3 col = mix(uColor, uHotColor, hotMix);
    col *= (1.0 + plantFlash * 1.4 + uChain * 0.35);

    float lifeFade = clamp(1.0 - uProgress * uProgress, 0.0, 1.0);
    float alpha = clamp((glassFill + lineEnergy + plantFlash * 0.85) * lifeFade, 0.0, 1.0);
    if (alpha < 0.006) discard;

    gl_FragColor = vec4(col * (0.95 + lineEnergy * 0.45), alpha);
}
`;

/**
 * Builds a tiny sharp faceted diamond crystal shard BufferGeometry (shared across all pooled tiles).
 * @returns {THREE.BufferGeometry}
 */
function createShardGeometry() {
    const geo = new THREE.BufferGeometry();
    // 4-sided diamond prism lying along local X/Y with crisp tip
    const verts = new Float32Array([
        // Front faces
         0.00,  0.22,  0.00,  -0.08,  0.00,  0.03,   0.08,  0.00,  0.03,
         0.00, -0.18,  0.00,   0.08,  0.00,  0.03,  -0.08,  0.00,  0.03,
        // Back faces
         0.00,  0.22,  0.00,   0.08,  0.00, -0.03,  -0.08,  0.00, -0.03,
         0.00, -0.18,  0.00,  -0.08,  0.00, -0.03,   0.08,  0.00, -0.03
    ]);
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.computeVertexNormals();
    return geo;
}

/**
 * Creates a single pooled fractured golden crystal foothold tile with:
 * - Custom GLSL hex crystal pane (rune lattice, boot-plant flash, radial ripple, spiderweb cracks & facet dissolve)
 * - Compressed-air sonic pressure shockwave ring punching backward along -dashNormal
 * - 6 flying golden crystal splinter shards bursting radially off the fractured face
 * @param {THREE.BufferGeometry} hexGeo
 * @param {THREE.BufferGeometry} shockGeo
 * @param {THREE.BufferGeometry} shardGeo
 */
function createTilePoolEntry(hexGeo, shockGeo, shardGeo) {
    const group = new THREE.Group();
    group.name = 'AirBorneCrystalTile';
    group.visible = false;

    // 1. Main GLSL Hex Crystal Energy Pane
    const tileMat = new THREE.ShaderMaterial({
        uniforms: {
            uColor: { value: new THREE.Color(0xe1bf00) },
            uHotColor: { value: new THREE.Color(0xfff9d6) },
            uProgress: { value: 0.0 },
            uAgeSec: { value: 0.0 },
            uChain: { value: 0.0 },
            uSeed: { value: 0.0 }
        },
        vertexShader: TILE_VERTEX_SHADER,
        fragmentShader: TILE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending
    });
    const tileMesh = new THREE.Mesh(hexGeo, tileMat);
    group.add(tileMesh);

    // 2. Compressed-air backward sonic shockwave ring
    const shockMat = new THREE.MeshBasicMaterial({
        color: 0xfff2a6,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const shockRing = new THREE.Mesh(shockGeo, shockMat);
    shockRing.position.z = -0.03;
    group.add(shockRing);

    // 3. Six pre-allocated flying crystal splinter shards (Zero-GC!)
    const shardMat = new THREE.MeshBasicMaterial({
        color: 0xffeb7a,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const shards = [];
    for (let s = 0; s < SHARD_COUNT; s++) {
        const mesh = new THREE.Mesh(shardGeo, shardMat);
        mesh.visible = false;
        group.add(mesh);
        shards.push({
            mesh,
            vx: 0,
            vy: 0,
            vz: 0,
            rx: 0,
            ry: 0,
            rz: 0,
            scale: 1.0
        });
    }

    return {
        mesh: group,
        tileMesh,
        tileMat,
        shockRing,
        shockMat,
        shardMat,
        shards,
        active: false,
        life: 0,
        maxLife: 1.35,
        ageSec: 0,
        initialScale: 1.35,
        chainNorm: 0.0,
        lastColorHex: null,
        lastChainNorm: -1.0
    };
}

export class AirBornePlatformManager {
    /**
     * @param {number} [poolSize=14]
     */
    constructor(poolSize = 14) {
        this.poolSize = poolSize;
        this.pool = [];
        this.activePlates = [];
        this._spawnCounter = 0;

        // Shared pooled geometries (disposed once on teardown)
        this._hexGeo = new THREE.CircleGeometry(1.65, 6);
        this._shockGeo = new THREE.RingGeometry(1.22, 1.68, 24);
        this._shardGeo = createShardGeometry();

        // Pre-allocate crystal tile pool (Zero-GC at runtime)
        for (let i = 0; i < this.poolSize; i++) {
            this.pool.push(createTilePoolEntry(this._hexGeo, this._shockGeo, this._shardGeo));
        }
    }

    /**
     * Spawns an angled glowing crystal tile at `position` whose flat surface is
     * perpendicular to `dashNormal` (surface normal points along `dashNormal`).
     * @param {THREE.Scene} scene
     * @param {THREE.Vector3} position
     * @param {THREE.Vector3} dashNormal - Unit vector pointing along the player's kick trajectory
     * @param {number} [duration=1.35] - Seconds before tile fully dissolves
     * @param {number} [scale=1.35]
     * @param {string|number} [colorHex=null] - Optional hex color override (default #e1bf00 gold)
     * @param {number} [chainLevel=1] - Consecutive aerial chain kick (1..5) for escalating glow & shatter energy
     */
    spawn(scene, position, dashNormal, duration = 1.35, scale = 1.35, colorHex = null, chainLevel = 1) {
        if (!scene || !position || !dashNormal) return null;

        // Find available tile in pool
        let plate = null;
        for (let i = 0; i < this.pool.length; i++) {
            if (!this.pool[i].active) {
                plate = this.pool[i];
                break;
            }
        }

        // Steal oldest tile if pool exhausted (Zero-GC index scan & swap)
        if (!plate && this.activePlates.length > 0) {
            let oldestIdx = 0;
            let minLife = this.activePlates[0].life;
            for (let i = 1; i < this.activePlates.length; i++) {
                if (this.activePlates[i].life < minLife) {
                    minLife = this.activePlates[i].life;
                    oldestIdx = i;
                }
            }
            plate = this.activePlates[oldestIdx];
            const last = this.activePlates.length - 1;
            this.activePlates[oldestIdx] = this.activePlates[last];
            this.activePlates.pop();
        }
        if (!plate) return null;

        this._spawnCounter = (this._spawnCounter + 1) & 0xffff;
        const chainNorm = THREE.MathUtils.clamp(((Number(chainLevel) || 1) - 1) / 4.0, 0.0, 1.0);

        plate.active = true;
        plate.life = duration;
        plate.maxLife = Math.max(0.08, duration);
        plate.ageSec = 0.0;
        plate.initialScale = scale;
        plate.chainNorm = chainNorm;

        // Ensure attached to scene
        if (plate.mesh.parent !== scene) {
            scene.add(plate.mesh);
        }

        this._setPlateColor(plate, colorHex || '#e1bf00', chainNorm);

        // Configure shader uniforms (Zero-GC)
        const u = plate.tileMat.uniforms;
        u.uProgress.value = 0.0;
        u.uAgeSec.value = 0.0;
        u.uChain.value = chainNorm;
        u.uSeed.value = ((this._spawnCounter * 0.6180339) % 1.0);

        // Position flush at kicking boot origin
        plate.mesh.position.copy(position);

        // Align tile normal (+Z) directly along dashNormal so surface sits perpendicular to kick vector
        if (dashNormal.lengthSq() > 1e-6) {
            _tempQuat.setFromUnitVectors(_zAxis, dashNormal);
            plate.mesh.quaternion.copy(_tempQuat);
        } else {
            plate.mesh.quaternion.identity();
        }

        // Snap-in scale starts slightly compressed on Frame 0 and pops to 1.08 -> 1.0 within 45ms
        const popStart = scale * 0.55;
        plate.mesh.scale.set(popStart, popStart, popStart);
        plate.mesh.visible = true;

        // Reset compressed-air sonic ring
        plate.shockRing.visible = true;
        plate.shockRing.position.set(0, 0, -0.03);
        plate.shockRing.scale.set(0.60, 0.60, 1.0);
        plate.shockMat.opacity = 0.90;

        // Seed 6 deterministic radial crystal shards (zero allocation)
        const baseAng = u.uSeed.value * Math.PI * 2.0;
        const speedBoost = 1.0 + chainNorm * 0.45;
        for (let s = 0; s < SHARD_COUNT; s++) {
            const sh = plate.shards[s];
            const ang = baseAng + (s / SHARD_COUNT) * Math.PI * 2.0 + ((s % 2 === 0) ? 0.14 : -0.14);
            const rStart = 0.32 + (s % 3) * 0.24;
            const c = Math.cos(ang);
            const sn = Math.sin(ang);
            sh.mesh.position.set(c * rStart, sn * rStart, -0.02);
            sh.mesh.rotation.set(ang * 0.7, ang * 1.1, ang);
            sh.scale = 0.75 + (s % 3) * 0.30;
            sh.mesh.scale.set(sh.scale, sh.scale, sh.scale);
            sh.mesh.visible = false; // Ignites right when the boot kicks off at 26ms!

            const radSpd = (2.8 + (s % 3) * 1.35) * speedBoost;
            sh.vx = c * radSpd;
            sh.vy = sn * radSpd;
            sh.vz = -(2.4 + (s % 2) * 1.6) * speedBoost; // Blasts backward off the kicked crystal face!
            sh.rx = (s % 2 === 0 ? 1 : -1) * (9.0 + s * 1.4);
            sh.ry = (s % 3 === 0 ? -1 : 1) * (8.0 + s * 1.2);
            sh.rz = (s % 2 === 0 ? -1 : 1) * (11.0 + s * 1.1);
        }
        plate.shardMat.opacity = 0.95;

        this.activePlates.push(plate);
        return plate;
    }

    /**
     * Zero-GC update loop: drives boot-plant snap-in, sonic pressure ring blast,
     * flying crystal shard splinters, and shader fracture dissolve.
     * @param {number} dt
     */
    update(dt) {
        const h = Math.min(Math.max(dt || 0, 0), 0.05);
        for (let i = this.activePlates.length - 1; i >= 0; i--) {
            const plate = this.activePlates[i];
            plate.life -= h;
            plate.ageSec += h;

            if (plate.life <= 0) {
                plate.active = false;
                plate.mesh.visible = false;
                // Zero-GC swap-pop removal (avoids Array.splice() return array allocation!)
                const last = this.activePlates.length - 1;
                if (i !== last) {
                    this.activePlates[i] = this.activePlates[last];
                }
                this.activePlates.pop();
                continue;
            }

            const progress = THREE.MathUtils.clamp(1.0 - (plate.life / plate.maxLife), 0.0, 1.0);
            const age = plate.ageSec;

            // Update GLSL uniforms
            const u = plate.tileMat.uniforms;
            u.uProgress.value = progress;
            u.uAgeSec.value = age;

            // 1. Crisp pop-in overshoot (0..55ms) followed by gentle dispersion expansion
            let scaleMult = 1.0;
            if (age < 0.055) {
                const tPop = age / 0.055;
                scaleMult = 0.55 + Math.sin(tPop * Math.PI * 0.65) * 0.54; // Pops briskly to ~1.09
            } else {
                const postT = Math.min(1.0, (age - 0.055) / Math.max(0.1, plate.maxLife - 0.055));
                const settle = 1.0 + 0.08 * Math.exp(-(age - 0.055) * 18.0);
                scaleMult = settle + postT * 0.14;
            }
            const curScale = plate.initialScale * scaleMult;
            plate.mesh.scale.set(curScale, curScale, curScale);

            // 2. Backward compressed-air sonic shockwave ring (0.02s -> 0.28s)
            const shockAge = age - 0.022;
            if (shockAge >= 0 && shockAge < 0.26) {
                const st = shockAge / 0.26;
                const easeOut = 1.0 - (1.0 - st) * (1.0 - st);
                const ringScale = 0.68 + easeOut * (2.05 + plate.chainNorm * 0.55);
                plate.shockRing.visible = true;
                plate.shockRing.scale.set(ringScale, ringScale, 1.0);
                plate.shockRing.position.z = -0.04 - easeOut * 1.45;
                plate.shockMat.opacity = (1.0 - st) * (1.0 - st) * (0.88 + plate.chainNorm * 0.12);
            } else if (shockAge >= 0.26) {
                plate.shockRing.visible = false;
            }

            // 3. Flying crystal shard splinters blasting off fractured face (0.026s -> 0.50s)
            const shardAge = age - 0.026;
            if (shardAge >= 0 && shardAge < 0.48) {
                const st = shardAge / 0.48;
                const drag = Math.exp(-3.4 * h);
                const shrink = 1.0 - st * st;
                plate.shardMat.opacity = shrink * 0.95;
                for (let s = 0; s < SHARD_COUNT; s++) {
                    const sh = plate.shards[s];
                    sh.mesh.visible = true;
                    sh.mesh.position.x += sh.vx * h;
                    sh.mesh.position.y += sh.vy * h;
                    sh.mesh.position.z += sh.vz * h;
                    sh.vx *= drag;
                    sh.vy *= drag;
                    sh.vz *= drag;
                    sh.mesh.rotation.x += sh.rx * h;
                    sh.mesh.rotation.y += sh.ry * h;
                    sh.mesh.rotation.z += sh.rz * h;
                    const sc = Math.max(0.01, sh.scale * shrink);
                    sh.mesh.scale.set(sc, sc, sc);
                }
            } else if (shardAge >= 0.48 && plate.shards[0].mesh.visible) {
                for (let s = 0; s < SHARD_COUNT; s++) {
                    plate.shards[s].mesh.visible = false;
                }
            }
        }
    }

    /**
     * Zero-GC color assignment with subtle chain-heat brightening toward solar white-gold.
     * @private
     */
    _setPlateColor(plate, colorHex, chainNorm = 0.0) {
        if (plate.lastColorHex === colorHex && Math.abs(plate.lastChainNorm - chainNorm) < 1e-4) {
            return;
        }
        plate.lastColorHex = colorHex;
        plate.lastChainNorm = chainNorm;
        _scratchColor.set(colorHex);
        // Escalate slightly hotter toward radiant white-gold on consecutive sky-step chains
        if (chainNorm > 0.01) {
            _scratchColor.lerp(_hotWhite, chainNorm * 0.28);
        }
        plate.tileMat.uniforms.uColor.value.copy(_scratchColor);
        plate.tileMat.uniforms.uHotColor.value.copy(_scratchColor).lerp(_hotWhite, 0.78);
        plate.shockMat.color.copy(_scratchColor).lerp(_hotWhite, 0.55);
        plate.shardMat.color.copy(_scratchColor).lerp(_hotWhite, 0.42);
    }

    /**
     * Cleanly purges pooled meshes, shared geometries, and materials.
     */
    dispose() {
        for (let i = 0; i < this.pool.length; i++) {
            const p = this.pool[i];
            if (p.mesh.parent) {
                p.mesh.parent.remove(p.mesh);
            }
            if (p.tileMat) p.tileMat.dispose();
            if (p.shockMat) p.shockMat.dispose();
            if (p.shardMat) p.shardMat.dispose();
        }
        if (this._hexGeo) { this._hexGeo.dispose(); this._hexGeo = null; }
        if (this._shockGeo) { this._shockGeo.dispose(); this._shockGeo = null; }
        if (this._shardGeo) { this._shardGeo.dispose(); this._shardGeo = null; }
        this.pool.length = 0;
        this.activePlates.length = 0;
    }
}
