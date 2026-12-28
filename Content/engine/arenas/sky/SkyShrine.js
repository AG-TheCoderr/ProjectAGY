import * as T from 'three';
import R from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CollisionGroups } from '../../../gameplay/player/body/physics/CollisionGroups.js';
import { Disposer } from '../../memory/Disposer.js';
import { sky, tintScene } from './surfaces.js';
import { garden } from './garden.js';
import { water, DEPTH } from './water.js?v=151';
import { SKY_FILES } from './files.js';
import { SHRINE_SCALE, shorelineLimit, fitBank, installBanks } from './Shoreline.js?v=151';

const textureKeys = ['grain', 'slate', 'wave', 'basin', 'wood'];
const levelFor = (key) => (key === 'LOW' ? 0 : key === 'MEDIUM' ? 1 : 2);

async function readAsset(loader, key) {
    const response = await fetch(new URL('../../../assets/arenas/sky/' + key, import.meta.url), {
        integrity: SKY_FILES[key],
        mode: 'same-origin'
    });
    if (!response.ok) throw new Error('Cannot load ' + key);
    const url = URL.createObjectURL(await response.blob());
    try {
        return await loader.loadAsync(url);
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function loadArena(engine, progress) {
    const tex = new T.TextureLoader();
    const tasks = [
        progress.track('terrain', readAsset(new GLTFLoader(), 'SkyShrine.glb')),
        progress.track('sky', readAsset(tex, 'ridge.webp')),
        ...textureKeys.map((k) => readAsset(tex, k + '.webp'))
    ];
    const results = await Promise.allSettled(tasks);
    const failed = results.find((x) => x.status === 'rejected');
    const [model, panorama, ...details] = results.map((x) => x.value);
    const cleanup = () => {
        if (model) Disposer.purgeObject3D(model.scene);
        panorama?.dispose();
        for (const detail of details) detail?.dispose();
    };
    if (failed) {
        cleanup();
        throw failed.reason;
    }
    progress.complete('ground');
    return {
        cleanup,
        install() {
            return mount(engine, progress, model.scene, panorama, details);
        }
    };
}

// Bank physics and the water grid read raw vertices rather than world transforms.
function expandShrine(map) {
    const scaled = new Set();
    map.traverse(node => {
        if (node !== map) {
            node.position.x *= SHRINE_SCALE;
            node.position.z *= SHRINE_SCALE;
        }
        if (!node.isMesh || scaled.has(node.geometry)) return;
        node.geometry.scale(SHRINE_SCALE, 1, SHRINE_SCALE);
        scaled.add(node.geometry);
    });
    const { canopy, bushes, lamps, lights } = map.userData;
    for (const list of [canopy, bushes, lamps, lights]) {
        for (const point of list) {
            point[0] *= SHRINE_SCALE;
            point[2] *= SHRINE_SCALE;
        }
    }
    for (const crown of canopy) {
        crown[3] *= SHRINE_SCALE;
        crown[5] *= SHRINE_SCALE;
    }
}

// Stand-in for the continuous lake bed used by the game's ground rays.
function addFloor(engine, map) {
    const ground = new T.Mesh(
        new T.PlaneGeometry(162 * SHRINE_SCALE, 138 * SHRINE_SCALE).rotateX(-Math.PI / 2),
        new T.MeshBasicMaterial({ visible: false })
    );
    ground.name = 'Shrine floor';
    ground.geometry.computeBoundsTree();
    engine.groundMesh = ground;
    engine.player.collidables.push(ground);
    engine.scene.add(ground);
    const attr = map.getObjectByName('Lake').geometry.attributes.position;
    const points = Array.from({ length: attr.count }, (_, i) => [attr.getX(i), attr.getZ(i)]);
    return floor(engine, map, points);
}

function mount(engine, progress, map, ridge, details) {
    const { renderer, scene } = engine;
    const U = {
        clock: { value: 0 },
        runner: { value: new T.Vector3(900, 0, 900) },
        opponent: { value: new T.Vector3(900, 0, 900) }
    };
    const cap = Math.min(
        engine.isMobilePerfMode || matchMedia('(pointer:coarse)').matches ? 3072 : 4096,
        renderer.capabilities.maxTextureSize
    );
    if (ridge.image.width > cap) {
        const c = document.createElement('canvas');
        c.width = cap;
        c.height = cap / 2;
        c.getContext('2d').drawImage(ridge.image, 0, 0, c.width, c.height);
        ridge.image = c;
    }
    ridge.generateMipmaps = false;
    ridge.minFilter = T.LinearFilter;
    function use(k, t) {
        t.flipY = false;
        t.colorSpace = T.NoColorSpace;
        if (k !== 'basin') t.wrapS = T.RepeatWrapping;
        if (k !== 'basin' && k !== 'ridge') t.wrapT = T.RepeatWrapping;
        if (k === 'slate' || k === 'wood') t.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
        U[k] = { value: t };
    }
    use('ridge', ridge);
    textureKeys.forEach((name, i) => use(name, details[i]));
    scene.fog = null;
    sky(scene, U);
    progress.complete('environment');
    expandShrine(map);
    scene.add(map);
    engine.terrain = map;
    const limitTeleport = addFloor(engine, map);
    tintScene(map, U);
    map.getObjectByName('Falls').position.y = DEPTH - 0.29;
    progress.complete('geometry');
    const grove = garden(scene, map.userData, U);
    const pool = water(map, U, renderer, grove);
    progress.complete('foliage');
    progress.complete('collisions');
    map.updateMatrixWorld(true);
    const fighter = () => ({
        lastStep: -1,
        ground: true,
        down: false,
        tip: new T.Vector3(),
        dip: false,
        vy: 0
    });
    const local = fighter(),
        other = fighter();
    let level = -1,
        width = 0,
        height = 0,
        remote = null;

    function quality() {
        const next = levelFor(engine.visualManager.params.quality);
        const canvas = renderer.domElement;
        if (next === level && canvas.width === width && canvas.height === height) return;
        level = next;
        width = canvas.width;
        height = canvas.height;
        pool.quality(level, Math.max(1, width) / Math.max(1, height));
        grove.quality(level);
    }
    quality();
    function burst(x, z, power, dx = 0, dz = 0) {
        if (!Number.isFinite(x + z + power + dx + dz) || Math.abs(x) > 72 * SHRINE_SCALE || Math.abs(z) > 58 * SHRINE_SCALE) return;
        pool.drop(x, z, power, dx, dz);
        if (power > 0.28) grove.splash(x, z, power, dx, dz);
    }
    function step(pos, velocity, isRemote = false, brake = false) {
        if (!pos || pos.y > DEPTH + 0.42) return false;
        const body = isRemote ? other : local;
        if (U.clock.value - body.lastStep < 0.068) return true;
        body.lastStep = U.clock.value;
        const speed = Math.hypot(velocity.x, velocity.z);
        const power = brake ? 0.94 : Math.min(0.96, 0.36 + speed * 0.015);
        const k = (brake ? 1 : -1) * Math.min(0.18, 5 / Math.max(1, speed));
        burst(pos.x, pos.z, power, velocity.x * k, velocity.z * k);
        return true;
    }
    function sample(state, feet, velocity, grounded, ragdoll, tip, cut) {
        if (feet.y < DEPTH + 0.25) {
            if (ragdoll && !state.down) burst(feet.x, feet.z, 1.9);
            else if (!state.ground && grounded && state.vy < -3)
                burst(feet.x, feet.z, Math.min(1.9, 0.91 - state.vy * 0.023));
        }
        state.down = ragdoll;
        state.ground = grounded;
        state.vy = velocity.y;
        if (!tip || !cut) {
            state.dip = false;
            return;
        }
        tip.getWorldPosition(state.tip);
        const below = state.tip.y <= DEPTH;
        if (below && !state.dip) burst(state.tip.x, state.tip.z, 0.84, velocity.x * 0.07, velocity.z * 0.07);
        state.dip = below;
    }
    return {
        limitTeleport,
        underWater(y) {
            return y < DEPTH + 0.42;
        },
        step,
        arrowImpact(pos) {
            if (pos.y <= DEPTH + 0.1) burst(pos.x, pos.z, 0.46);
        },
        clash(pos) {
            if (pos && pos.y < 8) burst(pos.x, pos.z, 1.44);
        },
        update(dt) {
            U.clock.value += dt;
            quality();
            const p = engine.player,
                phys = p.body.physics,
                sword = p.slashAbility;
            U.runner.value.copy(phys.position);
            sample(
                local,
                phys.position,
                phys.velocity,
                phys.grounded,
                !!p.body.ragdollSystem?.active,
                p.combatMode === 'BOW' ? null : sword?.swordEdgeNodes?.at(-1),
                p.body.animator.tpIsCutting || sword?._strokeActive
            );
            const next = engine.networkManager?.remotePlayer;
            if (next !== remote) {
                other.ground = true;
                other.dip = false;
                other.down = false;
                other.lastStep = -1;
                remote = next;
            }
            if (remote) {
                U.opponent.value.copy(remote.worldPos);
                sample(
                    other,
                    remote.worldPos,
                    remote.velocity,
                    remote.isGrounded,
                    false,
                    remote.hasSword ? remote.bladeTipNode : null,
                    remote.isSwinging || remote.animator?.tpIsCutting
                );
            } else U.opponent.value.set(900, 0, 900);
            grove.update();
            pool.prepare();
        },
        reset() {
            grove.reset();
            pool.reset();
            local.ground = other.ground = true;
            local.dip = other.dip = false;
        },
        dispose() {
            pool.dispose();
            ridge.dispose();
            for (const t of details) t.dispose();
            scene.getObjectByName('Pine needles and sakura')?.material.uniforms.leafMask.value.dispose();
        }
    };
}

function floor(engine, map, points) {
    const world = engine.rapierWorld;
    const solid = (desc, x = 0, y = 0, z = 0) =>
        world.createCollider(desc.setTranslation(x, y, z).setCollisionGroups(CollisionGroups.WORLD));
    engine.terrainCollider = solid(R.ColliderDesc.cuboid(81 * SHRINE_SCALE, 0.5, 69 * SHRINE_SCALE), 0, -0.5);
    const edge = fitBank(points);
    for (let i = 0; i < edge.length; i++) {
        const [x, z] = edge[i],
            [a, b] = edge[(i + 1) % edge.length];
        const angle = Math.atan2(z - b, a - x) * 0.5;
        const wall = R.ColliderDesc.cuboid(Math.hypot(a - x, b - z) * 0.5 + 0.3, 72, 0.42);
        solid(
            wall.setRotation({ x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) }),
            (x + a) / 2,
            70,
            (z + b) / 2
        );
    }
    const obstacles = [];
    function obstacle(x, z, radius, center, height) {
        obstacles.push([x, z, radius]);
        solid(R.ColliderDesc.cylinder(height, radius), x, center, z);
    }
    for (const side of [-1, 1]) obstacle(side * 8.14 * SHRINE_SCALE, -46.2 * SHRINE_SCALE, 1.38 * SHRINE_SCALE, 9.85, 10);
    for (const [x, y, z, k] of map.userData.lamps) obstacle(x, z, 0.97 * k * SHRINE_SCALE, y + 2.25 * k, 2.25 * k);
    installBanks(map, engine.player.collidables, (vertices, indices) => {
        solid(R.ColliderDesc.trimesh(vertices, indices, R.TriMeshFlags?.FIX_INTERNAL_EDGES ?? 0));
    });
    for (const [x, z, r] of [
        [-49, -12, 2.4],
        [49, -18, 2.3],
        [34, -30, 1.2]
    ])
        obstacle(x * SHRINE_SCALE, z * SHRINE_SCALE, r * SHRINE_SCALE, 8, 8);
    return shorelineLimit(edge, obstacles);
}
