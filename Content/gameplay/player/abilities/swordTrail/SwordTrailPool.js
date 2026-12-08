/**
 * SwordTrailPool.js
 * -----------------------------------------------------------------------------
 * Fixed-size pool of trail ribbons (SwordTrailGeometry).
 *
 * Purpose: when a new attack starts, the previous trail must keep fading while
 * the new one emits — combos produce several overlapping ribbons. The pool
 * guarantees a hard upper bound on GPU resources and NEVER allocates during
 * combat (all instances + geometries are created once at init / quality
 * change).
 *
 * Reuse policy:
 *   1. a dead trail (fully faded, invisible) if available;
 *   2. otherwise the fading trail with the least remaining visibility
 *      (oldest last sample) — never the currently emitting one.
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import { SwordTrailGeometry } from './SwordTrailGeometry.js';

export class SwordTrailPool {
    /**
     * @param {object} opts
     * @param {number} opts.size              max simultaneous ribbons
     * @param {number} opts.maxSamples        ring capacity per ribbon
     * @param {THREE.Scene|THREE.Object3D} opts.scene  parent for meshes
     * @param {THREE.Material} opts.primaryMaterial
     * @param {THREE.Material|null} [opts.ghostMaterial]
     */
    constructor({ size, maxSamples, scene, primaryMaterial, ghostMaterial = null }) {
        this.size = Math.max(1, size | 0);
        this.scene = scene;
        this.primaryMaterial = primaryMaterial;
        this.ghostMaterial = ghostMaterial;
        this.maxSamples = maxSamples;
        this.trails = [];

        for (let i = 0; i < this.size; i++) {
            const trail = new SwordTrailGeometry(maxSamples, {
                primaryMaterial,
                ghostMaterial,
            });
            this.trails.push(trail);
            scene.add(trail.mesh);
            if (trail.ghostMesh) scene.add(trail.ghostMesh);
        }
    }

    /**
     * Acquire a trail for a new attack.
     * @param {number} seed
     * @param {number} now  trail clock (used for the steal decision)
     * @returns {SwordTrailGeometry}
     */
    acquire(seed, now = 0) {
        // 1) prefer a dead ribbon
        for (const t of this.trails) {
            if (t.state === 'dead') return this._activate(t, seed);
        }
        // 2) steal the fading ribbon closest to fully faded (oldest last sample)
        let victim = null;
        let oldest = Infinity;
        for (const t of this.trails) {
            if (t.emitting) continue; // never steal the active emitter
            if (t.lastSampleTime < oldest) {
                oldest = t.lastSampleTime;
                victim = t;
            }
        }
        if (victim) return this._activate(victim, seed);
        // 3) all emitting (shouldn't happen — controller owns the only emitter):
        // fall back to the first trail.
        return this._activate(this.trails[0], seed);
    }

    _activate(trail, seed) {
        trail.begin(seed);
        return trail;
    }

    /** Retire dead trails (called by the controller each frame). */
    sweep(now, lifetime) {
        for (const t of this.trails) {
            if (t.state !== 'dead' && !t.emitting && t.isDead(now, lifetime)) {
                t.retire();
            }
        }
    }

    /** Trails currently visible (emitting or fading). */
    get activeCount() {
        let n = 0;
        for (const t of this.trails) if (t.state !== 'dead' && t.count > 0) n++;
        return n;
    }

    /** The trail currently emitting, if any. */
    get emittingTrail() {
        for (const t of this.trails) if (t.emitting) return t;
        return null;
    }

    /** Hide + clear everything (instant). */
    clearAll() {
        for (const t of this.trails) t.retire();
    }

    /** Dispose GPU resources. Materials are shared — disposed by the owner. */
    dispose() {
        for (const t of this.trails) {
            if (t.mesh && t.mesh.parent) t.mesh.parent.remove(t.mesh);
            if (t.ghostMesh && t.ghostMesh.parent) t.ghostMesh.parent.remove(t.ghostMesh);
            t.dispose();
        }
        this.trails.length = 0;
    }
}
