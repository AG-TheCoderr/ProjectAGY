/**
 * SwordTrailDebug.js
 * -----------------------------------------------------------------------------
 * Developer diagnostics + calibration overlays for the sword trail.
 *
 * Visual overlays (all allocated once, disabled in production):
 *   - blade root marker (red)   and blade tip marker (green)
 *   - blade axis line (root -> tip)
 *   - motion vector line (tip -> tip + motionDirection * scale)
 *   - sampled point history (one point per committed sample of each ribbon)
 *
 * Text telemetry is exposed through getStatsText() for the game's HUD/debug
 * system (sample counts, speeds, curvature, triangles, breaks, ...).
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import * as THREE from 'three';

export class SwordTrailDebug {
    /** @param {import('./SwordTrailController.js').SwordTrailController} controller */
    constructor(controller) {
        this.controller = controller;
        this.enabled = false;

        this.group = new THREE.Group();
        this.group.name = 'SwordTrailDebug';
        this.group.visible = false;
        if (controller.scene) controller.scene.add(this.group);

        // ---- markers (created once) -------------------------------------------
        const markerGeo = new THREE.SphereGeometry(0.028, 10, 8);
        this.rootMarker = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ color: 0xff3040 }));
        this.tipMarker = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ color: 0x30ff60 }));
        this.rootMarker.renderOrder = 999;
        this.tipMarker.renderOrder = 999;

        // ---- lines (2-point dynamic buffers) -------------------------------------
        this.axisLine = this._makeLine(0xffe066);
        this.motionLine = this._makeLine(0x66c8ff);
        this.velocityLine = this._makeLine(0xff88cc);

        // ---- sample history points -------------------------------------------------
        const maxPts = 512;
        this._pointsGeo = new THREE.BufferGeometry();
        this._pointsPos = new THREE.BufferAttribute(new Float32Array(maxPts * 3), 3);
        this._pointsPos.setUsage(THREE.DynamicDrawUsage);
        this._pointsCol = new THREE.BufferAttribute(new Float32Array(maxPts * 3), 3);
        this._pointsCol.setUsage(THREE.DynamicDrawUsage);
        this._pointsGeo.setAttribute('position', this._pointsPos);
        this._pointsGeo.setAttribute('color', this._pointsCol);
        this._pointsGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
        this.points = new THREE.Points(this._pointsGeo, new THREE.PointsMaterial({
            size: 0.045, vertexColors: true, sizeAttenuation: true,
            depthTest: true, transparent: true, opacity: 0.9,
        }));
        this.points.frustumCulled = false;
        this._maxPoints = maxPts;

        for (const o of [this.rootMarker, this.tipMarker, this.axisLine, this.motionLine, this.velocityLine, this.points]) {
            this.group.add(o);
        }

        // scratch
        this._v = new THREE.Vector3();
        this._rec = null;
        this.socketInfo = { root: null, tip: null };
    }

    _makeLine(color) {
        const geo = new THREE.BufferGeometry();
        const attr = new THREE.BufferAttribute(new Float32Array(6), 3);
        attr.setUsage(THREE.DynamicDrawUsage);
        geo.setAttribute('position', attr);
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
            color, transparent: true, opacity: 0.95, depthTest: false,
        }));
        line.frustumCulled = false;
        line.renderOrder = 998;
        return line;
    }

    setSocketInfo(root, tip) {
        this.socketInfo.root = root;
        this.socketInfo.tip = tip;
    }

    setEnabled(v) {
        this.enabled = !!v;
        this.group.visible = this.enabled;
        if (!v) {
            this._pointsGeo.setDrawRange(0, 0);
        }
    }

    /** Per-frame overlay update (only when enabled). */
    update() {
        const c = this.controller;
        const sampler = c.sampler;
        const tel = sampler.telemetry;

        const hasSockets = sampler.rootObj && sampler.tipObj && !tel.missingSockets;
        this.rootMarker.visible = hasSockets;
        this.tipMarker.visible = hasSockets;
        this.axisLine.visible = hasSockets;
        this.motionLine.visible = hasSockets;
        this.velocityLine.visible = hasSockets;

        if (hasSockets) {
            sampler.rootObj.getWorldPosition(this._v);
            this.rootMarker.position.copy(this._v);
            this._setLine(this.axisLine, 0, this._v);
            sampler.tipObj.getWorldPosition(this._v);
            this.tipMarker.position.copy(this._v);
            this._setLine(this.axisLine, 1, this._v);
            this._finishLine(this.axisLine);

            // motion direction from tip (scaled for visibility)
            const m = sampler._motion;
            this._setLine(this.motionLine, 0, this._v);
            this._setLine(this.motionLine, 1,
                this._v.x + m.x * 0.45, this._v.y + m.y * 0.45, this._v.z + m.z * 0.45);
            this._finishLine(this.motionLine);

            // velocity magnitude line (1 m = 0.1 units)
            const speed = tel.smoothedSpeed;
            this._setLine(this.velocityLine, 0, this._v);
            this._setLine(this.velocityLine, 1,
                this._v.x, this._v.y + speed * 0.1, this._v.z);
            this._finishLine(this.velocityLine);
        }

        // ---- sample history points --------------------------------------------
        let n = 0;
        const pos = this._pointsPos.array;
        const col = this._pointsCol.array;
        const rec = this._ensureRec();
        if (c.pool) {
            for (const t of c.pool.trails) {
                if (t.state === 'dead' || t.count === 0) continue;
                for (let k = 0; k < t.count && n < this._maxPoints; k++) {
                    if (!t.readSample(k, rec)) break;
                    const o = n * 3;
                    pos[o] = rec.tipX; pos[o + 1] = rec.tipY; pos[o + 2] = rec.tipZ;
                    // color: intensity -> cyan->white ramp
                    const i = rec.intensity;
                    col[o] = 0.3 + 0.7 * i; col[o + 1] = 0.8 + 0.2 * i; col[o + 2] = 1.0;
                    n++;
                }
            }
        }
        this._pointsGeo.setDrawRange(0, n);
        this._pointsPos.needsUpdate = true;
        this._pointsCol.needsUpdate = true;
    }

    _ensureRec() {
        if (!this._rec) {
            // Lazy import shape from SwordTrailGeometry without a cycle.
            this._rec = { rootX: 0, rootY: 0, rootZ: 0, tipX: 0, tipY: 0, tipZ: 0, nx: 0, ny: 0, nz: 0, bdx: 0, bdy: 0, bdz: 0, mdx: 0, mdy: 0, mdz: 0, time: 0, speed: 0, normalizedSpeed: 0, intensity: 0, curvature: 0, progress: 0, u: 0, power: 0, seed: 0 };
        }
        return this._rec;
    }

    _setLine(line, idx, x, y, z) {
        const a = line.geometry.attributes.position.array;
        if (typeof x === 'number') {
            a[idx * 3] = x; a[idx * 3 + 1] = y; a[idx * 3 + 2] = z;
        } else {
            a[idx * 3] = x.x; a[idx * 3 + 1] = x.y; a[idx * 3 + 2] = x.z;
        }
    }

    _finishLine(line) {
        line.geometry.attributes.position.needsUpdate = true;
    }

    /** Human-readable telemetry block for HUDs (call at ~5-10 Hz, not per frame). */
    getStatsText() {
        const c = this.controller;
        const tel = c.sampler.telemetry;
        const s = c.stats;
        const lines = [
            `SwordTrail ${s.enabled ? 'ON' : 'OFF'}  quality=${s.quality}`,
            `speed ${s.speed.toFixed(2)} m/s  (n=${s.normalizedSpeed.toFixed(2)})  ang ${(s.angularSpeed).toFixed(1)} rad/s`,
            `curvature ${s.curvature.toFixed(2)}  emitting=${s.emitting}`,
            `samples ${s.samples}  visiblePairs ${s.visibleSamples}`,
            `trails active ${s.activeTrails}/${c.config.maxActiveTrails}  tris ${s.triangles}`,
            `cpu ${s.cpuMsAvg.toFixed(3)} ms`,
        ];
        if (tel.lastBreak) lines.push(`last break: ${tel.lastBreak.reason}`);
        if (tel.missingSockets) lines.push('BLADE SOCKETS MISSING');
        return lines.join('\n');
    }

    dispose() {
        if (this.group.parent) this.group.parent.remove(this.group);
        this.group.traverse((o) => {
            if (o.geometry) o.geometry.dispose();
            if (o.material) o.material.dispose();
        });
    }
}
