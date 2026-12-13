/**
 * SlashSplitEffect.js
 *
 * Scene-level impact debris manager for katana strikes.
 * One instance exists globally (window.slashSplitEffect).
 *
 * Features:
 *  - CPU-stepped instanced rock chips with inelastic floor bounce (1 draw call)
 *  - Transient PointLight flare at cut coordinates
 *  - Zero mesh cloning, zero clipping planes, zero head manipulation (100% smooth, no lag)
 */

import * as THREE from 'three';

const rnd   = Math.random;
const rr    = (a, b) => a + rnd() * (b - a);

const MAX_CHIPS = 120;
const _tmpBladeVel = new THREE.Vector3();

export class SlashSplitEffect {
    constructor(scene, renderer) {
        this.scene    = scene;
        this.renderer = renderer;

        this._buildChips();
        this._buildCutLight();
    }

    // ── Instanced rock chips ──────────────────────────────────────────────────
    _buildChips() {
        this._chipMesh = new THREE.InstancedMesh(
            new THREE.TetrahedronGeometry(1, 0),
            new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }),
            MAX_CHIPS
        );
        this._chipMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this._chipMesh.frustumCulled = false;
        this._chipMesh.visible = false; // Zero-cost when no rock chips are active

        this._cP   = new Float32Array(MAX_CHIPS * 3); // position
        this._cV   = new Float32Array(MAX_CHIPS * 3); // velocity
        this._cR   = new Float32Array(MAX_CHIPS * 3); // rotation euler
        this._cAV  = new Float32Array(MAX_CHIPS * 3); // angular velocity
        this._cS   = new Float32Array(MAX_CHIPS);     // scale
        this._cAge = new Float32Array(MAX_CHIPS);
        this._cLif = new Float32Array(MAX_CHIPS);
        this._cFloor = new Float32Array(MAX_CHIPS);
        this._cRst = new Uint8Array(MAX_CHIPS);        // resting flag
        this._cHead = 0;
        this._activeChipCount = 0;

        const dummy = new THREE.Object3D();
        const col   = new THREE.Color();
        dummy.scale.setScalar(0); dummy.updateMatrix();
        for (let i = 0; i < MAX_CHIPS; i++) {
            this._chipMesh.setMatrixAt(i, dummy.matrix);
            this._chipMesh.setColorAt(i, col.setHSL(0.08, 0.08, 0.3));
        }
        this.scene.add(this._chipMesh);
        this._chipDummy = dummy;
        this._chipCol   = col;
    }

    _spawnChip(x, y, z, vx, vy, vz, s, floorY = 0) {
        const i = this._cHead, k = i * 3;
        this._cHead = (this._cHead + 1) % MAX_CHIPS;
        if (this._cLif[i] <= 0) {
            this._activeChipCount++;
            this._chipMesh.visible = true;
        }
        this._cP [k] = x; this._cP [k+1] = y; this._cP [k+2] = z;
        this._cV [k] = vx; this._cV [k+1] = vy; this._cV [k+2] = vz;
        this._cR [k] = rnd()*6; this._cR [k+1] = rnd()*6; this._cR [k+2] = rnd()*6;
        this._cAV[k] = rr(-12,12); this._cAV[k+1] = rr(-12,12); this._cAV[k+2] = rr(-12,12);
        this._cS  [i] = s;
        this._cAge[i] = 0;
        this._cLif[i] = rr(1.4, 2.4);
        this._cFloor[i] = floorY;
        this._cRst[i] = 0;
        this._chipMesh.setColorAt(i, this._chipCol.setHSL(0.08, 0.08, rr(0.16, 0.36)));
        this._chipMesh.instanceColor.needsUpdate = true;
    }

    _stepChips(dt) {
        if (this._activeChipCount <= 0) return;
        let dirty = false;
        for (let i = 0; i < MAX_CHIPS; i++) {
            if (this._cLif[i] <= 0) continue;
            const k = i * 3;
            if ((this._cAge[i] += dt) >= this._cLif[i]) {
                this._cLif[i] = 0;
                if (this._activeChipCount > 0) this._activeChipCount--;
                this._chipDummy.scale.setScalar(0);
                this._chipDummy.updateMatrix();
                this._chipMesh.setMatrixAt(i, this._chipDummy.matrix);
                dirty = true;
                continue;
            }
            if (!this._cRst[i]) {
                this._cV[k+1] -= 9.8 * dt;
                this._cP[k]   += this._cV[k]   * dt;
                this._cP[k+1] += this._cV[k+1] * dt;
                this._cP[k+2] += this._cV[k+2] * dt;
                const r = this._cFloor[i] + this._cS[i] * 0.6;
                if (this._cP[k+1] < r) {
                    this._cP[k+1] = r;
                    if (this._cV[k+1] < -1.2) {
                        this._cV[k+1] *= -0.34;
                        this._cV[k]   *= 0.7;
                        this._cV[k+2] *= 0.7;
                        this._cAV[k]  *= 0.7; this._cAV[k+1] *= 0.7; this._cAV[k+2] *= 0.7;
                    } else { this._cRst[i] = 1; this._cV[k+1] = 0; }
                }
            } else {
                const fr = Math.max(0, 1 - 6 * dt);
                this._cV[k]   *= fr; this._cV[k+2] *= fr;
                this._cP[k]   += this._cV[k]   * dt;
                this._cP[k+2] += this._cV[k+2] * dt;
                const av = Math.max(0, 1 - 8 * dt);
                this._cAV[k] *= av; this._cAV[k+1] *= av; this._cAV[k+2] *= av;
            }
            this._cR[k]   += this._cAV[k]   * dt;
            this._cR[k+1] += this._cAV[k+1] * dt;
            this._cR[k+2] += this._cAV[k+2] * dt;
            const rem = this._cLif[i] - this._cAge[i];
            const sc  = this._cS[i] * (rem < 0.6 ? rem / 0.6 : 1);
            this._chipDummy.position.set(this._cP[k], this._cP[k+1], this._cP[k+2]);
            this._chipDummy.rotation.set(this._cR[k], this._cR[k+1], this._cR[k+2]);
            this._chipDummy.scale.setScalar(sc);
            this._chipDummy.updateMatrix();
            this._chipMesh.setMatrixAt(i, this._chipDummy.matrix);
            dirty = true;
        }
        if (dirty) this._chipMesh.instanceMatrix.needsUpdate = true;
        if (this._activeChipCount <= 0) {
            this._activeChipCount = 0;
            this._chipMesh.visible = false;
        }
    }

    // ── Cut light ─────────────────────────────────────────────────────────────
    _buildCutLight() {
        this._cutLight = new THREE.PointLight(0xff8a3a, 0, 12, 2);
        this._cutLightEnabled = true;
        this.scene.add(this._cutLight);
        this._lightI   = 0;
        this._lightPos = new THREE.Vector3();
    }

    /**
     * Enables or disables the transient cut PointLight (call before prewarm in PvP duels where
     * Golems are absent so scene MeshStandardMaterials compile with NUM_POINT_LIGHTS 0).
     */
    setCutLightEnabled(enabled) {
        const want = !!enabled;
        this._cutLightEnabled = want;
        if (this._cutLight) {
            this._cutLight.visible = want;
            if (!want) {
                this._cutLight.intensity = 0;
                this._lightI = 0;
            }
        }
    }

    prewarm(entity) {
        // No-op: no heavy allocations needed
    }

    // ── Public: trigger a slash hit ───────────────────────────────────────────
    trigger(entity, hitPos, bladeVel) {
        if (!hitPos) return;

        // Cut light flare
        if (this._cutLightEnabled) {
            this._lightPos.copy(hitPos);
            this._lightI = 1.0;
        }

        // Determine normal from blade velocity for chip dispersal (Zero-GC)
        if (bladeVel && bladeVel.lengthSq() > 0.0001) {
            _tmpBladeVel.copy(bladeVel).setY(0);
            if (_tmpBladeVel.lengthSq() > 0.0001) _tmpBladeVel.normalize();
            else _tmpBladeVel.set(1, 0, 0);
        } else {
            _tmpBladeVel.set(1, 0, 0);
        }
        const nx = -_tmpBladeVel.z, nz = _tmpBladeVel.x;

        // Resolve local floor elevation (entity feet or arena spawnGroundY instead of hardcoded 0)
        const floorY = (entity && entity.worldPos && Number.isFinite(entity.worldPos.y))
            ? entity.worldPos.y
            : ((entity && entity.position && Number.isFinite(entity.position.y))
                ? entity.position.y
                : ((typeof window !== 'undefined' && typeof window.spawnGroundY === 'number') ? window.spawnGroundY : (hitPos.y - 2.0)));

        // Rock chips spray outward from impact
        const hp = hitPos;
        for (let i = 0; i < 16; i++) {
            const side = rnd() < 0.5 ? -1 : 1, sp = rr(1.5, 4);
            this._spawnChip(
                hp.x + rr(-0.25, 0.25), hp.y + rr(-0.2, 0.3), hp.z + rr(-0.25, 0.25),
                nx * side * sp + rr(-0.5, 0.5),
                sp * 0.6 + rr(0.5, 2.0),
                nz * side * sp + rr(-0.5, 0.5),
                rr(0.035, 0.09),
                floorY
            );
        }
    }

    // ── Public: main loop tick ────────────────────────────────────────────────
    update(dt) {
        // Cut light fade
        if (this._lightI > 0.001) {
            this._lightI *= Math.exp(-dt * 12);
            this._cutLight.intensity = this._lightI * 7;
            this._cutLight.position.copy(this._lightPos);
        } else if (this._cutLight.intensity > 0) {
            this._cutLight.intensity = 0;
        }

        this._stepChips(dt);
    }

    dispose() {
        if (this._chipMesh) {
            this.scene.remove(this._chipMesh);
            this._chipMesh.geometry.dispose();
            this._chipMesh.material.dispose();
            if (typeof this._chipMesh.dispose === 'function') this._chipMesh.dispose();
            this._chipMesh = null;
        }
        if (this._cutLight) {
            this.scene.remove(this._cutLight);
            this._cutLight = null;
        }
    }
}
