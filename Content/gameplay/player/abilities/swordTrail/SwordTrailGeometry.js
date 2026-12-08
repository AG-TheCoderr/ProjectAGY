/**
 * SwordTrailGeometry.js
 * -----------------------------------------------------------------------------
 * One trail ribbon instance: a fixed-size sample ring buffer PLUS the
 * persistent BufferGeometry built from it.
 *
 * Design notes:
 *  - Samples live in Structure-of-Arrays typed arrays (zero-GC hot path).
 *  - The BufferGeometry is allocated ONCE for maxSamples+1 vertex pairs and
 *    never recreated. Attributes use DynamicDrawUsage and drawRange limits
 *    uploads/draws to the live region.
 *  - Every frame while EMITTING, samples are compacted (oldest -> newest) into
 *    the vertex block and a "live" head pair is appended so the ribbon stays
 *    glued to the blade between committed samples.
 *  - Once emission stops, the vertex block is static: aging/fading happens
 *    entirely on the GPU via (uTime - aBirth). Fading trails cost ZERO CPU.
 *  - `break` semantics: a new attack always gets a fresh trail from the pool,
 *    so unrelated positions are never connected. Teleports clear/break through
 *    SwordTrailController/Sampler instead.
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import * as THREE from 'three';

/**
 * Safety margin (seconds) beyond a sample's effective lifetime before the CPU
 * prunes it from the visible range — the shader fade is exactly 0 at
 * age == effectiveLifetime, so pruned samples are already invisible.
 */
const PRUNE_MARGIN = 0.03;

/** Reusable field layout description for a flat sample record. */
export const SAMPLE_FIELDS = [
    'rootX', 'rootY', 'rootZ',
    'tipX', 'tipY', 'tipZ',
    'nx', 'ny', 'nz',          // stabilized ribbon normal
    'bdx', 'bdy', 'bdz',       // blade direction (unit)
    'mdx', 'mdy', 'mdz',       // motion direction (unit)
    'time', 'speed', 'normalizedSpeed', 'omega', 'intensity',
    'curvature', 'progress', 'u', 'power', 'seed',
];

/** Create a flat, reusable sample record object (preallocated, mutated in place). */
export function makeSampleRecord() {
    const rec = {};
    for (const f of SAMPLE_FIELDS) rec[f] = 0;
    rec.valid = false;
    return rec;
}

export class SwordTrailGeometry {
    /**
     * @param {number} maxSamples  ring capacity (committed samples)
     * @param {object} opts
     * @param {THREE.Material} opts.primaryMaterial
     * @param {THREE.Material} [opts.ghostMaterial]  optional second visual layer
     */
    constructor(maxSamples, { primaryMaterial, ghostMaterial = null }) {
        this.maxSamples = maxSamples;
        this.emitting = false;
        this.broken = false;         // set when a discontinuity ended emission
        this.state = 'dead';         // 'emitting' | 'fading' | 'dead'
        this.seed = 0;
        this.lastSampleTime = -Infinity;
        this.liveIntensity = 0;
        this.dirty = false;
        this.id = SwordTrailGeometry._nextId++;

        // ---- ring buffer (SoA) ------------------------------------------------
        const n = maxSamples;
        this.count = 0;
        this.head = 0; // next write slot
        this.data = {
            root: new Float32Array(n * 3),
            tip: new Float32Array(n * 3),
            normal: new Float32Array(n * 3),
            bladeDir: new Float32Array(n * 3),
            motionDir: new Float32Array(n * 3),
            time: new Float32Array(n),
            speed: new Float32Array(n),
            normalizedSpeed: new Float32Array(n),
            omega: new Float32Array(n),
            intensity: new Float32Array(n),
            curvature: new Float32Array(n),
            progress: new Float32Array(n),
            u: new Float32Array(n),
            power: new Float32Array(n),
            seed: new Float32Array(n),
        };

        // ---- persistent geometry ------------------------------------------------
        // +1 pair for the live head. Total pairs = maxSamples + 1.
        this.pairCapacity = n + 1;
        const vCount = this.pairCapacity * 2;

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3)); // root pos (compat/culling helper)
        geo.setAttribute('aRoot', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
        geo.setAttribute('aTip', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
        geo.setAttribute('aNormal', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
        geo.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aBirth', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aSpeed', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aOmega', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aIntensity', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aCurvature', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aProgress', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aU', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aPower', new THREE.BufferAttribute(new Float32Array(vCount), 1));
        geo.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(vCount), 1));

        for (const name of Object.keys(geo.attributes)) {
            geo.attributes[name].setUsage(THREE.DynamicDrawUsage);
        }

        // Prebuilt index buffer: one quad (2 triangles) between each pair.
        const quads = this.pairCapacity - 1;
        const indices = new Uint16Array(quads * 6);
        for (let q = 0; q < quads; q++) {
            const a = q * 2, b = q * 2 + 1, c = q * 2 + 2, d = q * 2 + 3;
            const o = q * 6;
            indices[o] = a; indices[o + 1] = b; indices[o + 2] = c;
            indices[o + 3] = b; indices[o + 4] = d; indices[o + 5] = c;
        }
        geo.setIndex(new THREE.BufferAttribute(indices, 1));
        geo.setDrawRange(0, 0);

        // Trail vertices are world-space; a generous static bound + no frustum
        // culling keeps the ribbon correct regardless of camera motion.
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e4);
        this.geometry = geo;

        this.mesh = new THREE.Mesh(geo, primaryMaterial);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = primaryMaterial.renderOrder;
        this.mesh.visible = false;
        this.mesh.matrixAutoUpdate = false; // identity transform, world-space verts

        this.ghostWanted = false; // whether the ghost layer should show for this ribbon
        this.ghostMesh = null;
        if (ghostMaterial) {
            this.ghostMesh = new THREE.Mesh(geo, ghostMaterial); // shares geometry
            this.ghostMesh.frustumCulled = false;
            this.ghostMesh.renderOrder = ghostMaterial.renderOrder;
            this.ghostMesh.visible = false;
            this.ghostMesh.matrixAutoUpdate = false;
        }

        this._attrNames = ['position', 'aRoot', 'aTip', 'aNormal', 'aSide', 'aBirth',
            'aSpeed', 'aOmega', 'aIntensity', 'aCurvature', 'aProgress', 'aU', 'aPower', 'aSeed'];
    }

    // -------------------------------------------------------------------------
    // lifecycle
    // -------------------------------------------------------------------------

    /** Begin a fresh trail (called by the pool when an attack starts). */
    begin(seed) {
        this.count = 0;
        this.head = 0;
        this.seed = seed;
        this.emitting = true;
        this.broken = false;
        this.state = 'emitting';
        this.lastSampleTime = -Infinity;
        this.liveIntensity = 0;
        this.dirty = true;
        this.mesh.visible = true;
        if (this.ghostMesh) this.ghostMesh.visible = this.ghostWanted;
        this.geometry.setDrawRange(0, 0);
    }

    /** Toggle the secondary ghost layer for this ribbon (attack-power driven). */
    setGhostVisible(v) {
        this.ghostWanted = !!v;
        if (this.ghostMesh && this.state !== 'dead') {
            this.ghostMesh.visible = this.ghostWanted;
        }
    }

    /** Stop adding samples; the ribbon freezes and fades on the GPU. */
    endEmission(broken = false) {
        if (!this.emitting) return;
        this.emitting = false;
        this.broken = this.broken || broken;
        if (this.count > 0) {
            this.state = 'fading';
        } else {
            this.state = 'dead';
        }
        this.dirty = true; // final rebuild drops the live pair
    }

    /**
     * True when the ribbon is fully faded (or empty) and can be recycled.
     * `maxEffectiveLifetime` = lifetime * (1 + lifetimeSpeedGain) — the worst
     * case of the per-sample lifetime model (see buildVertices). The CPU only
     * retires a ribbon AFTER the GPU has fully faded it.
     */
    isDead(now, maxEffectiveLifetime) {
        if (this.state === 'dead') return true;
        if (this.count === 0 && !this.emitting) return true;
        if (this.emitting) return false;
        return now - this.lastSampleTime > maxEffectiveLifetime + 0.05;
    }

    /** Hide meshes and mark dead (pool keeps the object for reuse). */
    retire() {
        this.state = 'dead';
        this.emitting = false;
        this.mesh.visible = false;
        if (this.ghostMesh) this.ghostMesh.visible = false;
        this.geometry.setDrawRange(0, 0);
        this.count = 0;
        this.dirty = false;
    }

    // -------------------------------------------------------------------------
    // sample intake (hot path — zero allocations)
    // -------------------------------------------------------------------------

    /**
     * Commit one sample from a flat record (see makeSampleRecord).
     * The record is COPIED into the ring; the caller reuses it afterwards.
     */
    addSample(rec) {
        const i = this.head;
        const d = this.data;
        d.root[i * 3] = rec.rootX; d.root[i * 3 + 1] = rec.rootY; d.root[i * 3 + 2] = rec.rootZ;
        d.tip[i * 3] = rec.tipX; d.tip[i * 3 + 1] = rec.tipY; d.tip[i * 3 + 2] = rec.tipZ;
        d.normal[i * 3] = rec.nx; d.normal[i * 3 + 1] = rec.ny; d.normal[i * 3 + 2] = rec.nz;
        d.bladeDir[i * 3] = rec.bdx; d.bladeDir[i * 3 + 1] = rec.bdy; d.bladeDir[i * 3 + 2] = rec.bdz;
        d.motionDir[i * 3] = rec.mdx; d.motionDir[i * 3 + 1] = rec.mdy; d.motionDir[i * 3 + 2] = rec.mdz;
        d.time[i] = rec.time;
        d.speed[i] = rec.speed;
        d.normalizedSpeed[i] = rec.normalizedSpeed;
        d.omega[i] = rec.omega || 0;
        d.intensity[i] = rec.intensity;
        d.curvature[i] = rec.curvature;
        d.progress[i] = rec.progress;
        d.u[i] = rec.u;
        d.power[i] = rec.power;
        d.seed[i] = rec.seed;
        this.lastSampleTime = rec.time;
        this.head = (this.head + 1) % this.maxSamples;
        if (this.count < this.maxSamples) this.count++;
        this.dirty = true;
    }

    /**
     * Update the "live" head pair — the blade's CURRENT root/tip — so the
     * ribbon head never lags behind the sword between committed samples.
     * Intensity is smoothed externally and decays when emission gates close.
     */
    setLive(rec) {
        this._live = rec; // borrowed flat record; consumed by buildVertices()
        this.liveIntensity = rec.intensity;
        this.dirty = true;
    }

    /** Copy the newest committed sample (ring tail) into `out` record. Returns false if empty. */
    readLastSample(out) {
        if (this.count === 0) return false;
        const i = (this.head - 1 + this.maxSamples) % this.maxSamples;
        const d = this.data;
        out.rootX = d.root[i * 3]; out.rootY = d.root[i * 3 + 1]; out.rootZ = d.root[i * 3 + 2];
        out.tipX = d.tip[i * 3]; out.tipY = d.tip[i * 3 + 1]; out.tipZ = d.tip[i * 3 + 2];
        out.nx = d.normal[i * 3]; out.ny = d.normal[i * 3 + 1]; out.nz = d.normal[i * 3 + 2];
        out.bdx = d.bladeDir[i * 3]; out.bdy = d.bladeDir[i * 3 + 1]; out.bdz = d.bladeDir[i * 3 + 2];
        out.mdx = d.motionDir[i * 3]; out.mdy = d.motionDir[i * 3 + 1]; out.mdz = d.motionDir[i * 3 + 2];
        out.time = d.time[i];
        out.speed = d.speed[i];
        out.normalizedSpeed = d.normalizedSpeed[i];
        out.omega = d.omega[i];
        out.intensity = d.intensity[i];
        out.curvature = d.curvature[i];
        out.progress = d.progress[i];
        out.u = d.u[i];
        out.power = d.power[i];
        out.seed = d.seed[i];
        return true;
    }

    /** Read sample k (0 = oldest committed). Returns false when out of range. */
    readSample(k, out) {
        if (k < 0 || k >= this.count) return false;
        const start = (this.head - this.count + this.maxSamples * 2) % this.maxSamples;
        const i = (start + k) % this.maxSamples;
        const d = this.data;
        out.rootX = d.root[i * 3]; out.rootY = d.root[i * 3 + 1]; out.rootZ = d.root[i * 3 + 2];
        out.tipX = d.tip[i * 3]; out.tipY = d.tip[i * 3 + 1]; out.tipZ = d.tip[i * 3 + 2];
        out.nx = d.normal[i * 3]; out.ny = d.normal[i * 3 + 1]; out.nz = d.normal[i * 3 + 2];
        out.bdx = d.bladeDir[i * 3]; out.bdy = d.bladeDir[i * 3 + 1]; out.bdz = d.bladeDir[i * 3 + 2];
        out.mdx = d.motionDir[i * 3]; out.mdy = d.motionDir[i * 3 + 1]; out.mdz = d.motionDir[i * 3 + 2];
        out.time = d.time[i]; out.speed = d.speed[i]; out.normalizedSpeed = d.normalizedSpeed[i];
        out.omega = d.omega[i];
        out.intensity = d.intensity[i]; out.curvature = d.curvature[i];
        out.progress = d.progress[i]; out.u = d.u[i]; out.power = d.power[i]; out.seed = d.seed[i];
        return true;
    }

    // -------------------------------------------------------------------------
    // geometry rebuild (only while emitting / once after endEmission)
    // -------------------------------------------------------------------------

    /**
     * Compact the ring into the vertex block (oldest -> newest), append the
     * live pair when emitting, and update drawRange. Pure typed-array writes.
     *
     * LIFETIME MODEL (single source of truth, mirrored in the vertex shader):
     *   effectiveLifetime(i) = lifetime * (1 + lifetimeGain * normalizedSpeed[i])
     * A sample is pruned from the visible range only once the GPU has fully
     * faded it: age > effectiveLifetime + PRUNE_MARGIN. The shader computes
     * the identical formula, so CPU pruning and GPU fading always agree.
     *
     * @param {number} now           current trail time
     * @param {number} lifetime      base sample lifetime (cfg.lifetime)
     * @param {number} lifetimeGain  cfg.lifetimeSpeedGain
     */
    buildVertices(now, lifetime, lifetimeGain = 0) {
        this.dirty = false;
        const d = this.data;
        const attrs = this.geometry.attributes;
        const pos = attrs.position.array;
        const aRoot = attrs.aRoot.array;
        const aTip = attrs.aTip.array;
        const aNormal = attrs.aNormal.array;
        const aSide = attrs.aSide.array;
        const aBirth = attrs.aBirth.array;
        const aSpeed = attrs.aSpeed.array;
        const aOmega = attrs.aOmega.array;
        const aIntensity = attrs.aIntensity.array;
        const aCurv = attrs.aCurvature.array;
        const aProg = attrs.aProgress.array;
        const aU = attrs.aU.array;
        const aPower = attrs.aPower.array;
        const aSeed = attrs.aSeed.array;

        // Prune fully-faded samples (per-sample effective lifetime, #10).
        // Ages grow monotonically along the ring, so we advance from the
        // oldest until the first still-visible sample.
        const start = (this.head - this.count + this.maxSamples * 2) % this.maxSamples;
        let firstVisible = 0;
        while (firstVisible < this.count - 1) {
            const i = (start + firstVisible) % this.maxSamples;
            const effLife = lifetime * (1 + lifetimeGain * d.normalizedSpeed[i]);
            if (now - d.time[i] <= effLife + PRUNE_MARGIN) break;
            firstVisible++;
        }
        const visible = this.count - firstVisible;

        let pair = 0;
        for (let k = 0; k < visible; k++) {
            const i = (start + firstVisible + k) % this.maxSamples;
            const v0 = pair * 2, v1 = v0 + 1;
            const rx = d.root[i * 3], ry = d.root[i * 3 + 1], rz = d.root[i * 3 + 2];
            const tx = d.tip[i * 3], ty = d.tip[i * 3 + 1], tz = d.tip[i * 3 + 2];
            aRoot[v0 * 3] = rx; aRoot[v0 * 3 + 1] = ry; aRoot[v0 * 3 + 2] = rz;
            aRoot[v1 * 3] = rx; aRoot[v1 * 3 + 1] = ry; aRoot[v1 * 3 + 2] = rz;
            aTip[v0 * 3] = tx; aTip[v0 * 3 + 1] = ty; aTip[v0 * 3 + 2] = tz;
            aTip[v1 * 3] = tx; aTip[v1 * 3 + 1] = ty; aTip[v1 * 3 + 2] = tz;
            pos[v0 * 3] = rx; pos[v0 * 3 + 1] = ry; pos[v0 * 3 + 2] = rz;
            pos[v1 * 3] = rx; pos[v1 * 3 + 1] = ry; pos[v1 * 3 + 2] = rz;
            aNormal[v0 * 3] = aNormal[v1 * 3] = d.normal[i * 3];
            aNormal[v0 * 3 + 1] = aNormal[v1 * 3 + 1] = d.normal[i * 3 + 1];
            aNormal[v0 * 3 + 2] = aNormal[v1 * 3 + 2] = d.normal[i * 3 + 2];
            aSide[v0] = 0; aSide[v1] = 1;
            const birth = d.time[i];
            aBirth[v0] = birth; aBirth[v1] = birth;
            aSpeed[v0] = aSpeed[v1] = d.speed[i];
            aOmega[v0] = aOmega[v1] = d.omega[i];
            aIntensity[v0] = aIntensity[v1] = d.intensity[i];
            aCurv[v0] = aCurv[v1] = d.curvature[i];
            aProg[v0] = aProg[v1] = d.progress[i];
            aU[v0] = aU[v1] = d.u[i];
            aPower[v0] = aPower[v1] = d.power[i];
            aSeed[v0] = aSeed[v1] = d.seed[i];
            pair++;
        }

        // Live head pair — keeps the ribbon attached to the blade.
        if (this.emitting && this._live) {
            const rec = this._live;
            const v0 = pair * 2, v1 = v0 + 1;
            const rx = rec.rootX, ry = rec.rootY, rz = rec.rootZ;
            const tx = rec.tipX, ty = rec.tipY, tz = rec.tipZ;
            aRoot[v0 * 3] = aRoot[v1 * 3] = rx;
            aRoot[v0 * 3 + 1] = aRoot[v1 * 3 + 1] = ry;
            aRoot[v0 * 3 + 2] = aRoot[v1 * 3 + 2] = rz;
            aTip[v0 * 3] = aTip[v1 * 3] = tx;
            aTip[v0 * 3 + 1] = aTip[v1 * 3 + 1] = ty;
            aTip[v0 * 3 + 2] = aTip[v1 * 3 + 2] = tz;
            pos[v0 * 3] = pos[v1 * 3] = rx;
            pos[v0 * 3 + 1] = pos[v1 * 3 + 1] = ry;
            pos[v0 * 3 + 2] = pos[v1 * 3 + 2] = rz;
            aNormal[v0 * 3] = aNormal[v1 * 3] = rec.nx;
            aNormal[v0 * 3 + 1] = aNormal[v1 * 3 + 1] = rec.ny;
            aNormal[v0 * 3 + 2] = aNormal[v1 * 3 + 2] = rec.nz;
            aSide[v0] = 0; aSide[v1] = 1;
            aBirth[v0] = aBirth[v1] = rec.time;
            aSpeed[v0] = aSpeed[v1] = rec.speed;
            aOmega[v0] = aOmega[v1] = rec.omega || 0;
            aIntensity[v0] = aIntensity[v1] = rec.intensity;
            aCurv[v0] = aCurv[v1] = rec.curvature;
            aProg[v0] = aProg[v1] = rec.progress;
            aU[v0] = aU[v1] = rec.u;
            aPower[v0] = aPower[v1] = rec.power;
            aSeed[v0] = aSeed[v1] = rec.seed;
            pair++;
        }

        const pairs = pair;
        const drawCount = pairs > 1 ? (pairs - 1) * 6 : 0;
        this.geometry.setDrawRange(0, drawCount);
        this.visiblePairs = pairs;
        this.visibleFirst = firstVisible;

        if (drawCount > 0) {
            // Whole-buffer flag only: addUpdateRange() allocates a {start,count}
            // record per attribute per frame, and these buffers are tiny
            // (≤ 130 pairs), so a full sub-buffer upload is effectively free —
            // and the hot path stays allocation-free.
            for (const name of this._attrNames) {
                attrs[name].needsUpdate = true;
            }
        }
    }

    /**
     * Adopt the full state of another ribbon (used when a quality change
     * rebuilds pool capacity mid-attack — #3). Sample history is transferred
     * oldest→newest, clamped to the new capacity (newest samples win), so the
     * ribbon continues seamlessly: same seed, same arc-length u, same frame
     * orientation, no visual restart.
     * @param {SwordTrailGeometry} other
     */
    adoptFrom(other) {
        this.emitting = other.emitting;
        this.broken = other.broken;
        this.state = other.state;
        this.seed = other.seed;
        this.lastSampleTime = other.lastSampleTime;
        this.liveIntensity = other.liveIntensity;
        this.power = other.power;
        this.ghostWanted = other.ghostWanted;
        this._live = other._live; // borrowed sampler record — stays valid
        this.dirty = true;

        this.count = 0;
        this.head = 0;
        const keep = Math.min(other.count, this.maxSamples);
        const otherStart = (other.head - other.count + other.maxSamples * 2) % other.maxSamples;
        const skip = other.count - keep;
        const src = other.data;
        const dst = this.data;
        for (let k = skip; k < other.count; k++) {
            const si = (otherStart + k) % other.maxSamples;
            const di = this.head;
            for (let c = 0; c < 3; c++) {
                dst.root[di * 3 + c] = src.root[si * 3 + c];
                dst.tip[di * 3 + c] = src.tip[si * 3 + c];
                dst.normal[di * 3 + c] = src.normal[si * 3 + c];
                dst.bladeDir[di * 3 + c] = src.bladeDir[si * 3 + c];
                dst.motionDir[di * 3 + c] = src.motionDir[si * 3 + c];
            }
            dst.time[di] = src.time[si];
            dst.speed[di] = src.speed[si];
            dst.normalizedSpeed[di] = src.normalizedSpeed[si];
            dst.omega[di] = src.omega[si];
            dst.intensity[di] = src.intensity[si];
            dst.curvature[di] = src.curvature[si];
            dst.progress[di] = src.progress[si];
            dst.u[di] = src.u[si];
            dst.power[di] = src.power[si];
            dst.seed[di] = src.seed[si];
            this.head = (this.head + 1) % this.maxSamples;
            this.count++;
        }

        this.mesh.visible = this.state !== 'dead';
        if (this.ghostMesh) this.ghostMesh.visible = this.state !== 'dead' && this.ghostWanted;
        this.geometry.setDrawRange(0, 0);
    }

    /** Number of triangles currently drawn by this ribbon. */
    get triangleCount() {
        const c = this.geometry.drawRange.count;
        return c > 0 ? c / 3 : 0;
    }

    dispose() {
        // Geometry is owned per-trail; materials are shared (pool disposer
        // handles them once, never here).
        this.geometry.dispose();
        this.mesh = null;
        this.ghostMesh = null;
    }
}

SwordTrailGeometry._nextId = 1;
