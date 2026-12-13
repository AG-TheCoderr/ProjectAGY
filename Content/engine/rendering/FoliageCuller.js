import * as THREE from 'three';

export class FoliageCuller {
    constructor(cullDist = 110, lodDist = 26, farLodDist = 54) {
        this.foliageData = [];
        this.chunks = [];
        this._sharedGeometries = [];
        this.cullDist = cullDist;
        this.lodDist = lodDist;
        this.farLodDist = farLodDist;
        this.enabled = true;
        this.showGrass = true; // Fast chunked InstancedMesh + 3-tier blade LOD enabled by default
        this.skipInstanceCompaction = false; // Mobile perf mode skips per-frame instanceMatrix GPU uploads
        this.group = null;
        this._hiddenApplied = false;
        this._cachedSphere = new THREE.Sphere();
        this._edgePlanes = new Array(6);

        // Live zero-GC telemetry (updated every frame in update())
        this.visibleChunks = 0;
        this.visibleDrawCalls = 0;
        this.visibleInstances = 0;
        this.visibleTriangles = 0;
        this.lod0Chunks = 0;
        this.lod1Chunks = 0;
        this.lod2Chunks = 0;
    }

    /**
     * Registers spatially-chunked InstancedMesh foliage built by FoliageInstancer.
     * Supports chunk and instance culling with three levels of detail.
     *
     * @param {Array<Object>} chunks - Spatial chunks from buildChunkedInstancedFoliage()
     * @param {THREE.Group} rootGroup - Root group holding all chunk InstancedMeshes
     * @param {THREE.BufferGeometry[]} [sharedGeometries=[]] - Shared LOD0/LOD1 geometries owned for clean dispose
     */
    addInstancedChunks(chunks, rootGroup = null, sharedGeometries = []) {
        this.chunks = Array.isArray(chunks) ? chunks : [];
        this.foliageData = [];
        this.group = rootGroup;
        this._sharedGeometries = Array.isArray(sharedGeometries) ? sharedGeometries : [];
        if (this.group) {
            this.group.visible = this.showGrass;
        }
        this._hiddenApplied = false;
    }

    /**
     * Legacy non-instanced per-mesh registration (retained for backwards compatibility).
     */
    addFoliage(meshes, group = null) {
        this.chunks = [];
        this.group = group;
        const tempScale = new THREE.Vector3();
        this.foliageData = meshes.map(mesh => {
            mesh.updateWorldMatrix(true, false);

            const pos = new THREE.Vector3();
            mesh.getWorldPosition(pos);

            mesh.getWorldScale(tempScale);
            const maxWorldScale = Math.max(Math.abs(tempScale.x), Math.abs(tempScale.y), Math.abs(tempScale.z));

            if (mesh.geometry && !mesh.geometry.boundingSphere) {
                mesh.geometry.computeBoundingSphere();
            }
            const baseRadius = (mesh.geometry && mesh.geometry.boundingSphere && mesh.geometry.boundingSphere.radius > 0)
                ? mesh.geometry.boundingSphere.radius
                : 0.5;

            const radius = Math.max(baseRadius * maxWorldScale * 1.5, 4.0);

            return {
                mesh: mesh,
                pos: pos,
                radius: radius
            };
        });
        if (this.group) {
            this.group.visible = this.showGrass;
        }
        this._hiddenApplied = false;
    }

    clear() {
        // Explicitly dispose InstancedMesh GPU instanceMatrix buffers and any inactive shared LOD geometries
        for (let i = 0; i < this.chunks.length; i++) {
            const entries = this.chunks[i].entries;
            for (let j = 0; j < entries.length; j++) {
                const inst = entries[j].mesh;
                if (inst && typeof inst.dispose === 'function') {
                    try { inst.dispose(); } catch (_) {}
                }
            }
        }
        for (let i = 0; i < this._sharedGeometries.length; i++) {
            const geo = this._sharedGeometries[i];
            if (geo && typeof geo.dispose === 'function') {
                try { geo.dispose(); } catch (_) {}
            }
        }
        this.chunks = [];
        this._sharedGeometries = [];
        this.foliageData = [];
        this.group = null;
        this._hiddenApplied = false;
        this.visibleChunks = 0;
        this.visibleDrawCalls = 0;
        this.visibleInstances = 0;
        this.visibleTriangles = 0;
        this.lod0Chunks = 0;
        this.lod1Chunks = 0;
        this.lod2Chunks = 0;
    }

    dispose() {
        this.clear();
        this.enabled = false;
    }

    /**
     * Chunk LOD and conservative per-instance visibility for the wind/fade shaders.
     *
     * @param {THREE.Vector3} activeCamPos - Live camera world position
     * @param {THREE.Frustum|null} [frustum=null] - Padded camera frustum from FrustumCuller
     * @param {number} [windStrength=0.02] - Current local-space wind amplitude
     */
    update(activeCamPos, frustum = null, windStrength = 0.02) {
        if (!this.enabled || !this.showGrass) {
            this.visibleChunks = 0;
            this.visibleDrawCalls = 0;
            this.visibleInstances = 0;
            this.visibleTriangles = 0;
            this.lod0Chunks = 0;
            this.lod1Chunks = 0;
            this.lod2Chunks = 0;

            if (this.group) {
                if (this.group.visible) this.group.visible = false;
                return;
            }
            if (!this._hiddenApplied) {
                for (let i = 0; i < this.foliageData.length; i++) {
                    this.foliageData[i].mesh.visible = false;
                }
                this._hiddenApplied = true;
            }
            return;
        }

        if (this.group && !this.group.visible) {
            this.group.visible = true;
        }
        this._hiddenApplied = false;

        // Fast path: spatially-chunked InstancedMesh + 3-tier blade-subset LOD
        if (this.chunks.length > 0) {
            this._updateInstancedChunks(activeCamPos, frustum, windStrength);
            return;
        }

        // Legacy fallback path: individual Mesh visibility culling
        const cullDistSq = this.cullDist * this.cullDist;
        const hysteresisDist = Math.max(0, this.cullDist - 5);
        const hysteresisDistSq = hysteresisDist * hysteresisDist;

        let visCount = 0;
        for (let i = 0; i < this.foliageData.length; i++) {
            const item = this.foliageData[i];
            const distSq = item.pos.distanceToSquared(activeCamPos);

            let isVisible = false;
            const thresholdSq = item.mesh.visible ? cullDistSq : hysteresisDistSq;
            if (distSq <= thresholdSq) {
                isVisible = true;
                if (frustum) {
                    this._cachedSphere.set(item.pos, item.radius);
                    isVisible = frustum.intersectsSphere(this._cachedSphere);
                }
            }

            if (item.mesh.visible !== isVisible) {
                item.mesh.visible = isVisible;
            }
            if (isVisible) visCount++;
        }
        this.visibleDrawCalls = visCount;
        this.visibleInstances = visCount;
    }

    // Keep surviving matrices in their original order. A slot that still holds
    // the right source index requires neither a copy nor a GPU buffer upload.
    _compactInstances(data, attribute, count, cx, cz, edgeCount, insideHorizon, windMargin) {
        const source = data.matrices;
        const target = attribute.array;
        const slots = data.slots;
        if (insideHorizon && edgeCount === 0) {
            if (data.compacted) {
                target.set(source);
                for (let i = 0; i < slots.length; i++) slots[i] = i;
                attribute.needsUpdate = true;
                data.compacted = false;
            }
            return count;
        }

        const planes = this._edgePlanes;
        const radius = data.localRadius + windMargin;
        let written = 0;
        let changed = false;
        instances:
        for (let i = 0; i < count; i++) {
            const offset = i * 16;
            const x = source[offset + 12], y = source[offset + 13], z = source[offset + 14];
            const scale = data.scales[i];
            // The shader measures horizontal distance BEFORE wind. Beyond the
            // full fade every vertex collapses to the same point (zero area).
            if (!insideHorizon) {
                const limit = this.cullDist + data.localRadius * scale + 0.01;
                const dx = x - cx, dz = z - cz;
                if (dx * dx + dz * dz > limit * limit) continue;
            }
            const minDistance = -(radius * scale + 0.01);
            for (let p = 0; p < edgeCount; p++) {
                const plane = planes[p], n = plane.normal;
                if (n.x * x + n.y * y + n.z * z + plane.constant < minDistance) continue instances;
            }
            if (slots[written] !== i) {
                slots[written] = i;
                const dest = written * 16;
                for (let k = 0; k < 16; k++) target[dest + k] = source[offset + k];
                changed = true;
            }
            written++;
        }
        if (changed) {
            data.compacted = true;
            attribute.needsUpdate = true;
        }
        return written;
    }

    /** @private */
    _updateInstancedChunks(activeCamPos, frustum, windStrength) {
        const cullDist = Math.max(20, this.cullDist);
        // Grass displaces by at most (1.4, 0, 1.1) * strength. Flowers use less.
        const windMargin = 1.8 * Math.abs(windStrength);
        const hysteresisMargin = 5.0;
        const lod1Dist = Math.max(12, Math.min(this.lodDist, cullDist - 14));
        const lod2Dist = Math.max(lod1Dist + 12, Math.min(this.farLodDist, cullDist - 6));

        let visChunks = 0;
        let visDraws = 0;
        let visInst = 0;
        let visTris = 0;
        let lod0Cnt = 0;
        let lod1Cnt = 0;
        let lod2Cnt = 0;

        const chunks = this.chunks;
        const cx = activeCamPos.x;
        const cy = activeCamPos.y;
        const cz = activeCamPos.z;

        for (let i = 0, len = chunks.length; i < len; i++) {
            const chunk = chunks[i];
            const dx = chunk.center.x - cx;
            const dy = chunk.center.y - cy;
            const dz = chunk.center.z - cz;
            const distSq = dx * dx + dy * dy + dz * dz;

            // Keep chunk visible until its NEAREST edge exceeds cullDist (so grass smoothly
            // fades to zero height in the vertex shader BEFORE the chunk ever turns off!)
            const maxDist = (chunk.visible ? cullDist : Math.max(0, cullDist - hysteresisMargin)) + chunk.radius;
            let isVisible = false;

            if (distSq <= maxDist * maxDist) {
                isVisible = true;
                if (frustum) {
                    if (chunk.box) {
                        isVisible = frustum.intersectsBox(chunk.box);
                    } else {
                        this._cachedSphere.set(chunk.center, chunk.radius);
                        isVisible = frustum.intersectsSphere(this._cachedSphere);
                    }
                }
            }

            const entries = chunk.entries;
            if (!isVisible && chunk.visible) {
                for (let j = 0, elen = entries.length; j < elen; j++) {
                    entries[j].mesh.visible = false;
                }
            }
            chunk.visible = isVisible;
            if (!isVisible) continue;

            // 3-tier distance LOD with 3m hysteresis bands (zero flicker across boundaries!)
            const centerDist = Math.sqrt(distSq);
            // The chunk sphere contains all instance origins. A plane with
            // every origin inside cannot reject any of their bounding spheres.
            const insideHorizon = centerDist + chunk.radius <= this.cullDist;
            let edgeCount = 0;
            if (frustum) {
                for (let p = 0; p < 6; p++) {
                    const plane = frustum.planes[p];
                    if (plane.distanceToPoint(chunk.center) < chunk.radius) {
                        this._edgePlanes[edgeCount++] = plane;
                    }
                }
            }
            const curLod = chunk.lodLevel;
            let nextLod = curLod;
            if (curLod === 0) {
                if (centerDist > lod2Dist + 3.0) nextLod = 2;
                else if (centerDist > lod1Dist + 3.0) nextLod = 1;
            } else if (curLod === 1) {
                if (centerDist < lod1Dist - 3.0) nextLod = 0;
                else if (centerDist > lod2Dist + 3.0) nextLod = 2;
            } else {
                if (centerDist < lod1Dist - 3.0) nextLod = 0;
                else if (centerDist < lod2Dist - 3.0) nextLod = 1;
            }

            chunk.lodLevel = nextLod;

            // Front-to-back Early-Z depth ordering in 8m bands (renderOrder 1..16, strictly after
            // terrain & foreground characters at renderOrder 0): near LOD0 grass writes depth first so
            // hardware Early-Z rejects far LOD1/LOD2 grass PBR fragment shaders with zero visual change!
            const depthOrder = 1 + Math.min(15, (centerDist * 0.125) | 0);
            const drawsBefore = visDraws;
            for (let j = 0, elen = entries.length; j < elen; j++) {
                const entry = entries[j];
                const mesh = entry.mesh;
                if (nextLod !== curLod) {
                    mesh.geometry = nextLod === 2 && entry.hasLod2 ? entry.lod2Geo
                        : nextLod === 1 && entry.hasLod1 ? entry.lod1Geo : entry.lod0Geo;
                }
                if (chunk._lastRenderOrder !== depthOrder) mesh.renderOrder = depthOrder;
                const count = nextLod === 2 ? entry.lod2Count : entry.instanceCount;
                mesh.count = (!this.skipInstanceCompaction && entry.instances)
                    ? this._compactInstances(entry.instances, mesh.instanceMatrix, count, cx, cz, edgeCount, insideHorizon, windMargin)
                    : count;
                mesh.visible = mesh.count > 0;
                if (!mesh.visible) continue;
                const tris = nextLod === 2 ? entry.lod2Tris
                    : nextLod === 1 && entry.hasLod1 ? entry.lod1Tris : entry.lod0Tris;
                visDraws++;
                visInst += mesh.count;
                visTris += (tris / count) * mesh.count;
            }
            chunk._lastRenderOrder = depthOrder;
            if (drawsBefore === visDraws) continue;
            visChunks++;
            if (nextLod === 0) lod0Cnt++;
            else if (nextLod === 1) lod1Cnt++;
            else lod2Cnt++;
        }

        this.visibleChunks = visChunks;
        this.visibleDrawCalls = visDraws;
        this.visibleInstances = visInst;
        this.visibleTriangles = visTris;
        this.lod0Chunks = lod0Cnt;
        this.lod1Chunks = lod1Cnt;
        this.lod2Chunks = lod2Cnt;
    }
}
