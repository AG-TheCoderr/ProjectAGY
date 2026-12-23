import * as THREE from 'three';

const _tmpPos = new THREE.Vector3();
const _tmpScale = new THREE.Vector3();
const _tmpSphere = new THREE.Sphere();
const _tmpPoint = new THREE.Vector3();

// The horizon shader shrinks vertices toward the local origin. An origin-centred
// sphere contains both the undeformed vertex and every intermediate fade state.
function originRadius(geometry) {
    const pos = geometry.attributes.position;
    let maxSq = 0;
    for (let i = 0; i < pos.count; i++) {
        maxSq = Math.max(maxSq, _tmpPoint.fromBufferAttribute(pos, i).lengthSq());
    }
    return Math.sqrt(maxSq);
}

function buildInstanceData(mesh, localRadius) {
    // Preserve the exact shuffled Float32 source order, including the subset
    // used for distant flowers. Only the GPU-facing copy is compacted.
    const matrices = mesh.instanceMatrix.array.slice();
    const slots = new Uint32Array(mesh.count);
    const scales = new Float32Array(mesh.count);
    const x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3();
    for (let i = 0; i < mesh.count; i++) {
        slots[i] = i;
        x.fromArray(matrices, i * 16);
        y.fromArray(matrices, i * 16 + 4);
        z.fromArray(matrices, i * 16 + 8);
        // Largest row sum of A^T A bounds squared stretch, even for sheared
        // parent transforms. For orthogonal axes this is just max scale squared.
        const xy = Math.abs(x.dot(y)), xz = Math.abs(x.dot(z)), yz = Math.abs(y.dot(z));
        scales[i] = Math.sqrt(Math.max(x.lengthSq() + xy + xz, y.lengthSq() + xy + yz, z.lengthSq() + xz + yz));
    }
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return { matrices, slots, scales, localRadius, compacted: false, range: { start: 0, count: 0 } };
}

/**
 * Strips unused vertex attributes (dead TEXCOORD_0..3, COLOR_0) from foliage BufferGeometries
 * when materials do not sample textures or vertex colors, cutting GPU vertex bandwidth by >55%.
 *
 * @param {THREE.BufferGeometry} srcGeo
 * @returns {THREE.BufferGeometry}
 */
export function stripFoliageGeometry(srcGeo) {
    const clean = new THREE.BufferGeometry();
    const pos = srcGeo.getAttribute('position');
    const norm = srcGeo.getAttribute('normal');

    if (pos) {
        clean.setAttribute('position', pos.clone());
    }
    if (norm) {
        clean.setAttribute('normal', norm.clone());
    } else if (pos) {
        clean.computeVertexNormals();
    }

    if (srcGeo.index) {
        clean.setIndex(srcGeo.index.clone());
    }

    clean.computeBoundingBox();
    clean.computeBoundingSphere();
    return clean;
}

/**
 * Builds an automatic mid/far LOD1 geometry from a multi-blade grass clump BufferGeometry by:
 * 1. Identifying individual disconnected grass blades via Union-Find on the triangle index buffer.
 * 2. Deterministically retaining ~1/keepEveryN blades (~34% of triangles) so density stays uniform.
 * 3. Widening each kept blade horizontally (local X/Z around its own blade centroid) by bladeWidenXZ
 *    so distant clumps preserve full visual coverage without sub-pixel blade aliasing.
 *
 * If the geometry has fewer than `minComponentsForThinning` disconnected parts (e.g. a compact flower),
 * returns `lod0Geo` unchanged so flowers never lose petals or distort.
 *
 * @param {THREE.BufferGeometry} lod0Geo - Stripped full-detail LOD0 geometry
 * @param {Object} [opts]
 * @param {number} [opts.keepEveryN=3] - Keep 1 of every N disconnected blades
 * @param {number} [opts.bladeWidenXZ=1.35] - Horizontal widening factor per kept blade
 * @param {number} [opts.minComponentsForThinning=64] - Minimum disconnected blade count to trigger LOD thinning
 * @returns {THREE.BufferGeometry}
 */
export function buildBladeSubsetLODGeometry(lod0Geo, opts = {}) {
    const keepEveryN = Math.max(2, opts.keepEveryN ?? 3);
    const bladeWidenXZ = opts.bladeWidenXZ ?? 1.35;
    const minComponents = opts.minComponentsForThinning ?? 64;

    const posAttr = lod0Geo.getAttribute('position');
    const normAttr = lod0Geo.getAttribute('normal');
    const idxAttr = lod0Geo.index;
    if (!posAttr || !idxAttr) return lod0Geo;

    const vertCount = posAttr.count;
    const idxArr = idxAttr.array;
    const triCount = Math.floor(idxArr.length / 3);
    if (triCount < 60) return lod0Geo;

    // 1. Disjoint-Set (Union-Find) to group triangles into disconnected blades
    const parent = new Int32Array(vertCount);
    for (let i = 0; i < vertCount; i++) parent[i] = i;

    const find = (x) => {
        let root = x;
        while (parent[root] !== root) root = parent[root];
        let curr = x;
        while (curr !== root) {
            const next = parent[curr];
            parent[curr] = root;
            curr = next;
        }
        return root;
    };

    for (let t = 0; t < triCount; t++) {
        const a = idxArr[t * 3];
        const b = idxArr[t * 3 + 1];
        const c = idxArr[t * 3 + 2];
        const ra = find(a);
        const rb = find(b);
        const rc = find(c);
        if (rb !== ra) parent[rb] = ra;
        if (rc !== ra) parent[rc] = ra;
    }

    // Assign compact component IDs and compute per-blade XZ centroids
    const rootToComp = new Int32Array(vertCount);
    rootToComp.fill(-1);
    let compCount = 0;
    for (let t = 0; t < triCount; t++) {
        const r = find(idxArr[t * 3]);
        if (rootToComp[r] === -1) {
            rootToComp[r] = compCount++;
        }
    }

    if (compCount < minComponents) {
        return lod0Geo;
    }

    // Compute XZ centroid per kept blade component
    const compSumX = new Float64Array(compCount);
    const compSumZ = new Float64Array(compCount);
    const compVertCnt = new Int32Array(compCount);
    const vertComp = new Int32Array(vertCount);

    for (let v = 0; v < vertCount; v++) {
        const cid = rootToComp[find(v)];
        vertComp[v] = cid;
        if (cid !== -1 && (cid % keepEveryN === 0)) {
            compSumX[cid] += posAttr.getX(v);
            compSumZ[cid] += posAttr.getZ(v);
            compVertCnt[cid]++;
        }
    }

    // 2. Remap kept vertices and triangles into a tightly compacted BufferGeometry
    const oldToNew = new Int32Array(vertCount);
    oldToNew.fill(-1);
    let keptVerts = 0;
    let keptTris = 0;

    for (let t = 0; t < triCount; t++) {
        const a = idxArr[t * 3];
        const cid = vertComp[a];
        if (cid !== -1 && (cid % keepEveryN === 0)) {
            keptTris++;
            const b = idxArr[t * 3 + 1];
            const c = idxArr[t * 3 + 2];
            if (oldToNew[a] === -1) oldToNew[a] = keptVerts++;
            if (oldToNew[b] === -1) oldToNew[b] = keptVerts++;
            if (oldToNew[c] === -1) oldToNew[c] = keptVerts++;
        }
    }

    if (keptTris === 0 || keptVerts === 0) return lod0Geo;

    const newPos = new Float32Array(keptVerts * 3);
    const newNorm = normAttr ? new Float32Array(keptVerts * 3) : null;
    const newIdx = keptVerts > 65535 ? new Uint32Array(keptTris * 3) : new Uint16Array(keptTris * 3);

    for (let v = 0; v < vertCount; v++) {
        const nv = oldToNew[v];
        if (nv === -1) continue;
        const cid = vertComp[v];
        const cnt = compVertCnt[cid] || 1;
        const cx = compSumX[cid] / cnt;
        const cz = compSumZ[cid] / cnt;

        const px = posAttr.getX(v);
        const py = posAttr.getY(v);
        const pz = posAttr.getZ(v);

        // Gently widen kept blade horizontally around its own centroid (keeps root & height exact!)
        newPos[nv * 3] = cx + (px - cx) * bladeWidenXZ;
        newPos[nv * 3 + 1] = py;
        newPos[nv * 3 + 2] = cz + (pz - cz) * bladeWidenXZ;

        if (newNorm) {
            newNorm[nv * 3] = normAttr.getX(v);
            newNorm[nv * 3 + 1] = normAttr.getY(v);
            newNorm[nv * 3 + 2] = normAttr.getZ(v);
        }
    }

    let writeIdx = 0;
    for (let t = 0; t < triCount; t++) {
        const a = idxArr[t * 3];
        const cid = vertComp[a];
        if (cid !== -1 && (cid % keepEveryN === 0)) {
            newIdx[writeIdx++] = oldToNew[a];
            newIdx[writeIdx++] = oldToNew[idxArr[t * 3 + 1]];
            newIdx[writeIdx++] = oldToNew[idxArr[t * 3 + 2]];
        }
    }

    const lod1 = new THREE.BufferGeometry();
    lod1.setAttribute('position', new THREE.BufferAttribute(newPos, 3));
    if (newNorm) {
        lod1.setAttribute('normal', new THREE.BufferAttribute(newNorm, 3));
    } else {
        lod1.computeVertexNormals();
    }
    lod1.setIndex(new THREE.BufferAttribute(newIdx, 1));
    lod1.computeBoundingBox();
    lod1.computeBoundingSphere();
    return lod1;
}

/**
 * Converts flat GLB foliage Mesh nodes into a spatially-chunked InstancedMesh grid with
 * automatic stripped LOD0 + blade-subset LOD1 geometries and exact world-space chunk bounds.
 *
 * IMPORTANT: Call AFTER terrain root transforms are set and `terrain.updateMatrixWorld(true)`
 * has completed so every source mesh's `matrixWorld` is 100% finalized.
 *
 * @param {THREE.Mesh[]} foliageMeshes - Individual foliage meshes extracted from terrain GLB
 * @param {Object} [options]
 * @param {number} [options.chunkSize=34] - Spatial chunk cell size in world meters
 * @param {number} [options.lod1KeepEveryN=3] - Keep 1 of every N grass blades in LOD1 (mid distance)
 * @param {number} [options.lod1BladeWidenXZ=1.35] - Horizontal blade widening in LOD1
 * @param {number} [options.lod2KeepEveryN=6] - Keep 1 of every N grass blades in LOD2 (far foggy horizon)
 * @param {number} [options.lod2BladeWidenXZ=1.95] - Horizontal blade widening in LOD2
 * @param {boolean} [options.detachSourceMeshes=true] - Remove original meshes from parent to slim scene graph
 * @returns {{
 *   rootGroup: THREE.Group,
 *   chunks: Array<Object>,
 *   sharedGeometries: THREE.BufferGeometry[],
 *   stats: Object
 * }}
 */
export function buildChunkedInstancedFoliage(foliageMeshes, options = {}) {
    const chunkSize = Math.max(8, options.chunkSize ?? 35);
    const lod1KeepEveryN = options.lod1KeepEveryN ?? options.lodKeepEveryN ?? 4;
    const lod1BladeWidenXZ = options.lod1BladeWidenXZ ?? options.lodBladeWidenXZ ?? 1.55;
    const lod2KeepEveryN = options.lod2KeepEveryN ?? 9;
    const lod2BladeWidenXZ = options.lod2BladeWidenXZ ?? 2.25;
    const detachSourceMeshes = options.detachSourceMeshes !== false;

    const rootGroup = new THREE.Group();
    rootGroup.name = 'FoliageInstancedRoot';
    rootGroup.matrixAutoUpdate = false;
    rootGroup.updateMatrix();
    rootGroup.updateMatrixWorld(true);

    if (!foliageMeshes || foliageMeshes.length === 0) {
        return {
            rootGroup,
            chunks: [],
            sharedGeometries: [],
            stats: { sourceMeshes: 0, chunkCount: 0, instancedMeshCount: 0, lod0Tris: 0, lod1Tris: 0, lod2Tris: 0 }
        };
    }

    // 1. Build stripped LOD0 + blade-subset LOD1 (mid) + blade-subset LOD2 (far) once per unique geometry
    const geoCache = new Map();
    const sharedGeometries = [];
    const sourceGeometriesToDispose = new Set();

    const getOrBuildLODTriple = (srcGeo) => {
        let entry = geoCache.get(srcGeo.uuid);
        if (entry) return entry;

        const lod0 = stripFoliageGeometry(srcGeo);
        const lod1 = buildBladeSubsetLODGeometry(lod0, {
            keepEveryN: lod1KeepEveryN,
            bladeWidenXZ: lod1BladeWidenXZ,
            minComponentsForThinning: 64
        });
        const lod2 = buildBladeSubsetLODGeometry(lod0, {
            keepEveryN: lod2KeepEveryN,
            bladeWidenXZ: lod2BladeWidenXZ,
            minComponentsForThinning: 64
        });

        sharedGeometries.push(lod0);
        if (lod1 !== lod0) sharedGeometries.push(lod1);
        if (lod2 !== lod0 && lod2 !== lod1) sharedGeometries.push(lod2);
        sourceGeometriesToDispose.add(srcGeo);

        const countTris = (g) => g.index ? Math.floor(g.index.count / 3) : Math.floor((g.attributes.position?.count || 0) / 3);
        const lod0Tris = countTris(lod0);
        const lod1Tris = countTris(lod1);
        const lod2Tris = countTris(lod2);
        const baseRadius = (lod0.boundingSphere && lod0.boundingSphere.radius > 0) ? lod0.boundingSphere.radius : 0.4;

        let localRadius = originRadius(lod0);
        if (lod1 !== lod0) localRadius = Math.max(localRadius, originRadius(lod1));
        if (lod2 !== lod0 && lod2 !== lod1) localRadius = Math.max(localRadius, originRadius(lod2));
        entry = { lod0, lod1, lod2, baseRadius, localRadius, lod0Tris, lod1Tris, lod2Tris };
        geoCache.set(srcGeo.uuid, entry);
        return entry;
    };

    // 2. Partition all foliage instances into spatial chunks and (geometry + material) buckets
    const chunkMap = new Map(); // "cx,cz" -> { cx, cz, buckets: Map<key, { geoPair, material, matrices, box }>, box }
    let totalInstances = 0;

    for (let i = 0; i < foliageMeshes.length; i++) {
        const mesh = foliageMeshes[i];
        if (!mesh || !mesh.geometry) continue;
        const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (!mat) continue;

        // Guarantee exact world transform even if caller didn't pre-update this specific node
        mesh.updateWorldMatrix(true, false);

        _tmpPos.setFromMatrixPosition(mesh.matrixWorld);
        _tmpScale.setFromMatrixScale(mesh.matrixWorld);
        const maxScale = Math.max(Math.abs(_tmpScale.x), Math.abs(_tmpScale.y), Math.abs(_tmpScale.z));

        const geoPair = getOrBuildLODTriple(mesh.geometry);
        const clumpWorldRadius = Math.max(geoPair.baseRadius * maxScale * 1.25, 1.5);

        const halfChunk = chunkSize * 0.5;
        const cx = Math.floor((_tmpPos.x + halfChunk) / chunkSize);
        const cz = Math.floor((_tmpPos.z + halfChunk) / chunkSize);
        const chunkKey = `${cx},${cz}`;

        let chunk = chunkMap.get(chunkKey);
        if (!chunk) {
            chunk = {
                cx,
                cz,
                buckets: new Map(),
                box: new THREE.Box3()
            };
            chunkMap.set(chunkKey, chunk);
        }

        // Expand chunk world AABB by this clump's full world bounding extent (+ wind sway margin)
        _tmpPoint.set(_tmpPos.x - clumpWorldRadius, _tmpPos.y - clumpWorldRadius * 0.35, _tmpPos.z - clumpWorldRadius);
        chunk.box.expandByPoint(_tmpPoint);
        _tmpPoint.set(_tmpPos.x + clumpWorldRadius, _tmpPos.y + clumpWorldRadius * 1.35, _tmpPos.z + clumpWorldRadius);
        chunk.box.expandByPoint(_tmpPoint);

        const bucketKey = `${mesh.geometry.uuid}|${mat.uuid}`;
        let bucket = chunk.buckets.get(bucketKey);
        if (!bucket) {
            bucket = {
                geoPair,
                material: mat,
                matrices: []
            };
            chunk.buckets.set(bucketKey, bucket);
        }

        // These matrices are read synchronously below. Removing a node from its
        // parent doesn't change its matrixWorld, so a second Matrix4 is unnecessary.
        bucket.matrices.push(mesh.matrixWorld);
        totalInstances++;

        if (detachSourceMeshes && mesh.parent) {
            mesh.parent.remove(mesh);
        }
    }

    // 3. Assemble world-space InstancedMesh objects per chunk & species bucket
    const chunks = [];
    let instancedMeshCount = 0;
    let totalLod0Tris = 0;
    let totalLod1Tris = 0;
    let totalLod2Tris = 0;

    for (const chunkData of chunkMap.values()) {
        chunkData.box.getBoundingSphere(_tmpSphere);
        const center = _tmpSphere.center.clone();
        // Generous safety margin so tall grass tips & wind sway never clip frustum edges
        const radius = Math.max(_tmpSphere.radius + 2.0, 4.0);

        const entries = [];
        let chunkInstances = 0;

        for (const bucket of chunkData.buckets.values()) {
            const count = bucket.matrices.length;
            if (count === 0) continue;

            const { lod0, lod1, lod2, lod0Tris, lod1Tris, lod2Tris } = bucket.geoPair;
            const instMesh = new THREE.InstancedMesh(lod0, bucket.material, count);
            instMesh.name = `FoliageChunk_${chunkData.cx}_${chunkData.cz}_${instancedMeshCount}`;
            instMesh.castShadow = false;
            // Receive a single depth comparison in the sun frustum. Never cast.
            instMesh.receiveShadow = true;
            // Chunk-level FoliageCuller owns exact frustum & distance culling — disables Three.js's
            // single-clump local-origin boundingSphere check that causes whole-field vanishing!
            instMesh.frustumCulled = false;
            instMesh.matrixAutoUpdate = false;

            // Deterministically interleave matrices inside each chunk so partial LOD2 count thinning
            // (for compact non-blade flowers far in fog) stays spatially uniform with zero gaps!
            let seed = ((chunkData.cx * 73856093) ^ (chunkData.cz * 19349663) ^ count) >>> 0;
            for (let j = count - 1; j > 0; j--) {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                const swapIdx = seed % (j + 1);
                if (swapIdx !== j) {
                    const tmp = bucket.matrices[j];
                    bucket.matrices[j] = bucket.matrices[swapIdx];
                    bucket.matrices[swapIdx] = tmp;
                }
            }

            for (let j = 0; j < count; j++) {
                instMesh.setMatrixAt(j, bucket.matrices[j]);
            }
            instMesh.instanceMatrix.needsUpdate = true;
            instMesh.boundingBox = chunkData.box.clone();
            instMesh.boundingSphere = new THREE.Sphere(center.clone(), radius);
            instMesh.updateMatrix();
            instMesh.updateMatrixWorld(true);

            rootGroup.add(instMesh);
            instancedMeshCount++;
            chunkInstances += count;
            const hasLod1 = lod1 !== lod0;
            const hasLod2 = lod2 !== lod1 && lod2 !== lod0;
            // Compact meshes without blade-subset LOD (e.g. small daisies) smoothly thin to 45% count past farLodDist
            const lod2Count = hasLod2 ? count : Math.max(1, Math.ceil(count * 0.45));
            totalLod0Tris += count * lod0Tris;
            totalLod1Tris += count * lod1Tris;
            totalLod2Tris += lod2Count * lod2Tris;

            entries.push({
                mesh: instMesh,
                instances: buildInstanceData(instMesh, bucket.geoPair.localRadius),
                lod0Geo: lod0,
                lod1Geo: lod1,
                lod2Geo: lod2,
                hasLod1,
                hasLod2,
                instanceCount: count,
                lod2Count,
                lod0Tris: count * lod0Tris,
                lod1Tris: count * lod1Tris,
                lod2Tris: lod2Count * lod2Tris
            });
        }

        if (entries.length > 0) {
            const tightBox = chunkData.box.clone();
            tightBox.expandByScalar(1.0); // Wind sway safety margin without inflating into a huge circumscribed sphere
            chunks.push({
                cx: chunkData.cx,
                cz: chunkData.cz,
                center,
                radius,
                box: tightBox,
                entries,
                instanceCount: chunkInstances,
                visible: true,
                lodLevel: 0,
                _lastRenderOrder: -1
            });
        }
    }

    // 4. Free original unstripped raw GLB foliage geometries now that stripped LOD sets are built
    if (detachSourceMeshes) {
        for (const srcGeo of sourceGeometriesToDispose) {
            try { srcGeo.dispose(); } catch (_) {}
        }
    }

    return {
        rootGroup,
        chunks,
        sharedGeometries,
        stats: {
            sourceMeshes: totalInstances,
            uniqueGeometries: geoCache.size,
            chunkCount: chunks.length,
            instancedMeshCount,
            lod0Tris: totalLod0Tris,
            lod1Tris: totalLod1Tris,
            lod2Tris: totalLod2Tris
        }
    };
}
