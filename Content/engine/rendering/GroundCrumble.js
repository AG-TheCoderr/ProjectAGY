import * as THREE from 'three';
import { applySoil } from './SurfaceDetail.js';
import { eventBus } from '../events/GameEventBus.js';
import { GameEvents } from '../events/GameEvents.js';

// The fourth component is zero between impacts. Both foliage shaders share it.
export const PRESS_FOLIAGE = `
    if (uGroundImpact.w > 0.0) {
        vec2 offset = instWorldPos.xz - uGroundImpact.xy;
        float r2 = dot(offset, offset) * uGroundImpact.z;
        transformed.y *= 1.0 - uGroundImpact.w * (1.0 - smoothstep(0.30, 1.0, r2));
    }
`;

const SLAB_SCALE = 0.94;
const DURATION = 1.35;

/**
 * A temporary, terrain-textured fracture under a heavy vertical landing.
 * Only the impact samples the terrain BVH. One opaque mesh holds every slab,
 * exposed seam and chip. The original ground and collision mesh stay intact.
 */
export class GroundCrumble {
    constructor(scene, ground, impact, mobile = false) {
        this.ground = ground;
        this.impact = impact;
        this.age = DURATION;
        this.sectors = mobile ? 6 : 10;
        this._seed = 1;
        this._ray = new THREE.Raycaster();
        this._ray.firstHitOnly = true;
        this._ray.ray.direction.set(0, -1, 0);
        this._ray.far = 7;
        this._hits = [];
        this._samples = Array.from({ length: 2 * this.sectors + 1 },
            () => ({ x: 0, y: 0, z: 0, u: 0, v: 0 }));

        // Each sector has three adjoining slabs plus a smaller tumbling chip.
        // Split the top vertices from the rim so only the exposed earth is dark.
        const count = this.sectors * 45;
        const geo = new THREE.BufferGeometry();
        this._positions = new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
        this._uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2);
        const colors = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
        const normals = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
        const indices = [];
        this._pieces = [];
        let base = 0;
        for (let i = 0; i < 4 * this.sectors; i++) {
            const chip = i % 4 === 3;
            const piece = {
                base, chip, corners: new Float32Array(9),
                x: 0, y: 0, z: 0, dx: 0, dz: 0, slope: 0,
                delay: 0, height: 0, flight: 0, travel: 0, spin: 0, thickness: 0
            };
            this._pieces.push(piece);
            indices.push(base, base + 1, base + 2, base + 8, base + 7, base + 6);
            if (!chip) indices.push(base + 9, base + 10, base + 11);
            for (let j = 0; j < 3; j++) {
                const a = base + 3 + j, b = base + 3 + (j + 1) % 3;
                indices.push(a, a + 3, b, b, a + 3, b + 3);
                colors.setXYZ(base + j, 1, 1, 1);
                colors.setXYZ(a, 0.54, 0.36, 0.22);
                colors.setXYZ(a + 3, 0.16, 0.08, 0.045);
                if (!chip) colors.setXYZ(a + 6, 0.12, 0.06, 0.03);
            }
            base += chip ? 9 : 12;
        }
        // Flat shading uses derivatives. Supply the up vector for shadow bias.
        for (let i = 0; i < count; i++) normals.setY(i, 1);
        geo.setIndex(indices);
        geo.setAttribute('position', this._positions);
        geo.setAttribute('uv', this._uv);
        geo.setAttribute('color', colors);
        geo.setAttribute('normal', normals);
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);

        const surface = Array.isArray(ground.material) ? ground.material[0] : ground.material;
        this.mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
            map: surface?.map ?? null, color: surface?.color ?? 0xffffff, roughness: 0.85,
            flatShading: true, vertexColors: true
        }));
        if (surface?.normalMap) applySoil(this.mesh.material, surface.normalMap);
        this.mesh.name = 'GroundCrumble';
        this.mesh.receiveShadow = true;
        this.mesh.visible = false;
        scene.add(this.mesh);
        this._unsubscribe = eventBus.on(GameEvents.PLAYER_LAND, (power, hit) => this.trigger(power, hit));
    }

    // Cosmetic variation must not consume the gameplay RNG used for trips.
    _random() {
        this._seed = (Math.imul(this._seed, 1664525) + 1013904223) >>> 0;
        return this._seed / 4294967296;
    }

    _sample(index, center, x, z) {
        const ray = this._ray;
        ray.ray.origin.set(center.x + x, center.y + 3.5, center.z + z);
        const hits = this._hits;
        hits.length = 0;
        ray.intersectObject(this.ground, false, hits);
        const hit = hits[0];
        if (!hit?.uv) return false;
        const dy = hit.point.y - center.y;
        // Reject contact on props, cliff edges and disconnected surfaces.
        if (Math.abs(dy) > 0.42 + Math.hypot(x, z) * 0.85) return false;
        const p = this._samples[index];
        p.x = x;
        p.y = dy;
        p.z = z;
        p.u = hit.uv.x;
        p.v = hit.uv.y;
        return true;
    }

    trigger(power, hit) {
        const center = hit?.position;
        if (!center || !this.ground || this.age < 0.25 || !(power >= 0.52) ||
            !(hit.impactSpeed >= 23) || !(hit.horizontalSpeed < hit.impactSpeed * 0.60)) return false;

        const strength = Math.min(1, (power - 0.40) / 0.90);
        const radius = 1.9 + 1.85 * strength;
        const n = this.sectors;
        const points = this._samples;
        if (!this._sample(0, center, 0, 0)) return false;
        this._seed = (Math.round(center.x * 100) * 73856093) ^ (Math.round(center.z * 100) * 19349663);
        const origin = this._random() * Math.PI * 2;
        for (let i = 0; i < n; i++) {
            const theta = origin - (i + 0.32 * this._random()) * 2 * Math.PI / n;
            const inner = radius * (0.34 + 0.18 * this._random());
            const outer = radius * (0.80 + 0.20 * this._random());
            // Stagger the two rings so the seams don't form straight spokes.
            if (!this._sample(1 + i, center, inner * Math.cos(theta), inner * Math.sin(theta)) ||
                !this._sample(1 + n + i, center, outer * Math.cos(theta + 0.15), outer * Math.sin(theta + 0.15))) return false;
        }
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const a = points[1 + i], b = points[1 + n + i];
            const c = points[1 + n + j], d = points[1 + j];
            this._prepare(this._pieces[4 * i], points[0], a, d, strength);
            this._prepare(this._pieces[4 * i + 1], a, b, c, strength);
            this._prepare(this._pieces[4 * i + 2], a, c, d, strength);
            this._prepare(this._pieces[4 * i + 3], a, c, d, strength);
        }
        this._uv.needsUpdate = true;
        this.age = 0;
        this.mesh.position.copy(center);
        this.mesh.visible = true;
        this.impact.set(center.x, center.z, 0.72 / (radius * radius), 0);
        this._pose(0);
        return true;
    }

    _prepare(p, a, b, c, strength) {
        p.x = (a.x + b.x + c.x) / 3;
        p.y = (a.y + b.y + c.y) / 3;
        p.z = (a.z + b.z + c.z) / 3;
        const u = (a.u + b.u + c.u) / 3, v = (a.v + b.v + c.v) / 3;
        const distance = Math.hypot(p.x, p.z);
        p.dx = p.x / distance;
        p.dz = p.z / distance;
        p.slope = (p.y - this._samples[0].y) / distance;
        const size = p.chip ? 0.17 + 0.16 * this._random() : SLAB_SCALE;
        const force = (0.50 + 0.50 * strength) * (0.60 + this._random() * 0.40);
        p.height = force * (p.chip ? 2.85 : 1.05);
        p.flight = Math.sqrt(8 * p.height / 48);
        p.delay = distance * 0.022 + 0.018 * this._random();
        p.travel = force * (p.chip ? 2.8 : 0.32);
        p.thickness = (p.chip ? 0.18 : 0.38) * force + 0.08;
        p.spin = (this._random() - 0.5) * (p.chip ? 16 : 1.45);
        for (let j = 0; j < 3; j++) {
            const q = j === 0 ? a : j === 1 ? b : c;
            const k = p.base + j;
            p.corners[3 * j] = (q.x - p.x) * size;
            p.corners[3 * j + 1] = (q.y - p.y) * size;
            p.corners[3 * j + 2] = (q.z - p.z) * size;
            const tu = u + (q.u - u) * size, tv = v + (q.v - v) * size;
            this._uv.setXY(k, tu, tv);
            this._uv.setXY(k + 3, tu, tv);
            this._uv.setXY(k + 6, tu, tv - p.thickness * 0.005);
            if (!p.chip) {
                this._uv.setXY(k + 9, q.u, q.v);
                this._positions.setXYZ(k + 9, q.x, q.y + 0.012, q.z);
            }
        }
    }

    update(dt) {
        if (!this.mesh.visible || !(dt > 0)) return;
        this.age += dt;
        if (this.age >= DURATION) {
            this.mesh.visible = false;
            this.impact.w = 0;
            return;
        }
        this._pose(this.age);
    }

    _pose(age) {
        const close = THREE.MathUtils.smoothstep(age, 0.85, DURATION);
        this.impact.w = 0.96 * THREE.MathUtils.smoothstep(age, 0, 0.10) * (1 - close);
        const positions = this._positions;
        for (let i = 0; i < this._pieces.length; i++) {
            const p = this._pieces[i];
            const elapsed = Math.max(0, age - p.delay);
            const t = Math.min(1, elapsed / p.flight);
            const bounce = THREE.MathUtils.clamp((elapsed - p.flight) / (0.27 * p.flight), 0, 1);
            const lift = 4 * (t * (1 - t) + 0.073 * bounce * (1 - bounce));
            const travel = p.travel * (p.chip ? t : lift);
            const sink = p.chip ? 2 * bounce : close * 0.65;
            const y = p.y + 0.055 + p.height * lift + p.slope * travel - sink;
            // Rotate the prism around its tangential axis as it lifts away.
            const angle = p.spin * (p.chip ? t : lift);
            const cos = Math.cos(angle), sin = Math.sin(angle);
            for (let j = 0; j < 3; j++) {
                const k = p.base + j;
                const x = p.corners[3 * j], h = p.corners[3 * j + 1], z = p.corners[3 * j + 2];
                const radial = x * p.dx + z * p.dz;
                const along = travel + radial * (cos - 1) - h * sin;
                const px = p.x + x + p.dx * along, pz = p.z + z + p.dz * along;
                const py = y + radial * sin + h * cos;
                positions.setXYZ(k, px, py, pz);
                positions.setXYZ(k + 3, px, py, pz);
                positions.setXYZ(k + 6, px + p.dx * p.thickness * sin, py - p.thickness * cos, pz + p.dz * p.thickness * sin);
                if (!p.chip) positions.setY(k + 9, p.y + h / SLAB_SCALE + 0.012 - close * 0.65);
            }
        }
        positions.needsUpdate = true;
    }

    dispose() {
        this._unsubscribe();
        this.impact.w = 0;
        this.mesh.visible = false;
        this.mesh.removeFromParent();
        this.mesh.geometry.dispose();
        this.mesh.material.dispose(); // The terrain owns the shared map.
        this.ground = null;
        this._hits.length = 0;
    }
}
