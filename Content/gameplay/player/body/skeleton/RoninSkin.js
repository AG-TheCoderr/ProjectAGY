import * as THREE from 'three';
import { attachShadowUniforms } from '../../../../engine/rendering/ShadowShader.js';
import { withSurface } from '../../../../engine/rendering/SurfaceDetail.js';
import { RoninCloth } from './RoninCloth.js';
import { SCALE, WRIST_OFFSET } from './HumanoidDefinition.js';
import { detectMobileDevice } from '../../../../ui/hud/MobileControls.js';

// A single load per character quality. The material and draw range belong to
// each player, so camera changes and hit flashes cannot affect the opponent.
const templates = new Map();

// Both atlas sizes ship with rigid forearm weights on the entire glove.
// Rebind once per shared template. Use the rest pose, even on a mid-cut load.
export function bindGlove(geometry, names, inverses, side) {
    const forearm = names.indexOf('farm' + side);
    if (forearm < 0) throw new Error('Missing forearm in Ronin skin.');
    const palm = inverses.length;
    const inverse = inverses[forearm].clone();
    inverse.elements[13] += WRIST_OFFSET;
    inverses.push(inverse);

    const { position, skinIndex, skinWeight } = geometry.attributes;
    for (let i = 0; i < position.count; i++) {
        if (skinIndex.getX(i) !== forearm || skinWeight.getX(i) !== 1) continue;
        const distance = -inverse.elements[13] - position.getY(i);
        // Keep the cuff on the sleeve and blend through the wrist seam.
        const weight = THREE.MathUtils.smoothstep(distance, -0.010 * SCALE, 0.024 * SCALE);
        if (weight === 1) {
            skinIndex.setX(i, palm);
        } else if (weight > 0) {
            skinIndex.setY(i, palm);
            skinWeight.setXY(i, 1 - weight, weight);
        }
    }
}

async function readSkin(url) {
    // The game serves Three's addons through its browser import map.
    const [{ GLTFLoader }, { mergeGeometries }] = await Promise.all([
        import('three/addons/loaders/GLTFLoader.js'),
        import('three/addons/utils/BufferGeometryUtils.js')
    ]);
    const { asset: { scene }, detail } = await withSurface(
        new GLTFLoader().loadAsync(url), url.includes('/BlackRonin') ? 'RoninSurface' : null);
    const body = scene.getObjectByName('RoninBody');
    const head = scene.getObjectByName('RoninHead');
    if (!body?.isSkinnedMesh || !head?.isSkinnedMesh || !body.material.map ||
        body.material !== head.material || body.skeleton !== head.skeleton ||
        !body.geometry.index || !head.geometry.index) {
        detail?.dispose();
        throw new Error('Expected the two indexed parts of the A.G.Y ronin skin.');
    }

    // Merge once, retaining the split at the first head triangle. Do not
    // calculate bind transforms from a player who may already be moving.
    const geometry = mergeGeometries([body.geometry, head.geometry], false);
    if (!geometry) {
        detail?.dispose();
        throw new Error('Incompatible ronin mesh attributes.');
    }
    if (detail && geometry.hasAttribute('_drape')) {
        body.material.normalMap = detail;
        body.material.normalScale.setScalar(.82);
    } else {
        detail?.dispose();
    }
    const result = {
        geometry,
        bodyCount: body.geometry.index.count,
        material: body.material,
        names: body.skeleton.bones.map(b => b.name),
        inverses: body.skeleton.boneInverses.map(matrix => matrix.clone())
    };
    bindGlove(geometry, result.names, result.inverses, 'R');
    bindGlove(geometry, result.names, result.inverses, 'L');
    body.geometry.dispose();
    head.geometry.dispose();
    body.skeleton.dispose();
    return result;
}

function acquire(url) {
    let entry = templates.get(url);
    if (!entry) {
        entry = { users: 0, url, ready: readSkin(url) };
        templates.set(url, entry);
    }
    entry.users++;
    return entry;
}

function release(entry) {
    if (--entry.users !== 0) return;
    templates.delete(entry.url);
    entry.ready.then(source => {
        source.geometry.dispose();
        const atlas = source.material.map;
        source.material.normalMap?.dispose();
        source.material.dispose();
        atlas.dispose();
        atlas.image?.close?.();
    }, () => {});
}

function makeMesh(rig, source) {
    const bones = source.names.map((name, index) => {
        const bone = rig.bones[name];
        const anchor = rig.defByName[name]?.at;
        const inv = source.inverses[index].elements;
        if (!bone?.isBone || !anchor || Math.abs(anchor[0] + inv[12]) > 0.0001 ||
            Math.abs(anchor[1] + inv[13]) > 0.0001 || Math.abs(anchor[2] + inv[14]) > 0.0001) {
            throw new Error('Ronin bind pose does not match joint ' + name);
        }
        return bone;
    });
    if (bones.length !== rig.boneList.length) throw new Error('Ronin joint count mismatch.');

    bones.push(rig.palmR, rig.handL);

    const skinned = new THREE.SkinnedMesh(source.geometry.clone(), source.material.clone());
    skinned.name = 'AGY_Ronin';
    skinned.castShadow = rig.options.castShadow;
    skinned.receiveShadow = true;
    skinned.bind(new THREE.Skeleton(bones, source.inverses), new THREE.Matrix4());
    // The animation can lean almost horizontally. A fixed local bound avoids
    // a per-vertex bounds scan and popping at the screen edge.
    skinned.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.85 * SCALE, 0), 1.85 * SCALE);
    return skinned;
}

/** Optional visual replacement for the local and remote HumanoidSkeleton. */
export function createRoninSkin(rig) {
    if (!rig.options.createVisualMeshes || typeof window === 'undefined' ||
        typeof window.WebGLRenderingContext === 'undefined') return null;

    // Three r160 fetches the skinning palette with WebGL2 texelFetch.
    // Preserve the existing articulated fallback on WebGL1 renderers.
    if (window.visualManager?.isWebGL2 === false) return null;
    const mode = new URLSearchParams(window.location.search).get('ronin');
    const light = detectMobileDevice();
    const name = mode === 'classic' ? 'Ronin' : 'BlackRonin';
    const file = name + (light ? '-Mobile.glb' : '.glb');
    const url = new URL('../../../../assets/models/' + file + '?v=2026122903', import.meta.url).href;
    const entry = acquire(url);
    let disposed = false;
    let bodyCount = 0;
    let headVisible = true;
    const skin = {
        mesh: null,
        cloth: null,
        ready: null,
        setHeadVisible(visible) {
            if (visible === headVisible) return;
            headVisible = visible;
            if (!skin.mesh) return;
            if (skin.cloth) skin.cloth.eyeClearance.value = visible ? 0 : 0.20 * SCALE;
            const geometry = skin.mesh.geometry;
            geometry.setDrawRange(0, visible ? geometry.index.count : bodyCount);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            if (skin.mesh) {
                skin.mesh.removeFromParent();
                skin.mesh.geometry.dispose();
                skin.mesh.customDepthMaterial?.dispose();
                skin.cloth = null;
                skin.mesh.material.dispose();
                skin.mesh.skeleton.dispose();
                delete rig.visualMeshes.ronin;
                skin.mesh = null;
            }
            release(entry);
        }
    };

    skin.ready = entry.ready.then(source => {
        if (disposed) return false;
        const mesh = makeMesh(rig, source);
        if (mesh.geometry.hasAttribute('_drape')) skin.cloth = new RoninCloth(mesh, rig);
        attachShadowUniforms(mesh.material);
        const showHead = headVisible && (rig.visualMeshes.head?.visible !== false);
        // Leave the original rig untouched until loading and validation succeed.
        // Only the placeholder visuals are retired. Sockets are separate children.
        const old = Object.values(rig.visualMeshes);
        if (rig.facingNose) old.push(rig.facingNose);
        for (const part of old) {
            part.removeFromParent();
            part.geometry.dispose();
            part.material.dispose();
        }
        rig.facingNose = null;
        rig.visualMeshes = { ronin: mesh };
        bodyCount = source.bodyCount;
        // Hiding the face for the eye camera must not remove the hat from
        // the sun silhouette. The depth pass can reuse this same draw.
        mesh.onBeforeShadow = () => {
            if (!headVisible) mesh.geometry.setDrawRange(0, mesh.geometry.index.count);
        };
        mesh.onAfterShadow = () => {
            if (!headVisible) mesh.geometry.setDrawRange(0, bodyCount);
        };
        skin.mesh = mesh;
        rig.root.add(mesh);
        if (typeof window !== 'undefined' && window.visualManager && typeof window.visualManager.applyAnisotropyToObject === 'function') {
            window.visualManager.applyAnisotropyToObject(mesh);
        }
        headVisible = !showHead;
        skin.setHeadVisible(showHead);
        return true;
    }).catch(error => {
        if (!disposed) console.warn('[Ronin] Keeping the original mannequin.', error);
        skin.dispose();
        return false;
    });
    return skin;
}
