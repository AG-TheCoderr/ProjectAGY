import * as THREE from 'three';
import { segmentToSegmentDistance } from '../../../network/Contact.js';
import { strikeHeight } from '../../../network/Strikes.js';
import { CollisionLayer, packCollisionGroup } from '../body/physics/CollisionGroups.js';

const obstacles = packCollisionGroup(CollisionLayer.PROJECTILE, CollisionLayer.WORLD | CollisionLayer.DYNAMIC);
const start = new THREE.Vector3(), end = new THREE.Vector3(), axis = new THREE.Vector3();
const joint = new THREE.Vector3(), other = new THREE.Vector3();

// Only query an active stroke. Use the same calibrated blade samples as
// the trail and duel packets. The owner's hand must remain free to grip.
export class WeaponContact {
    constructor() {
        this.point = new THREE.Vector3();
        this.normal = new THREE.Vector3();
        this.ray = { origin: new THREE.Vector3(), dir: new THREE.Vector3() };
        this.spark = { position: this.point, power: 0.32, verb: 'impact' };
    }

    world(phys, from, to) {
        if (!phys?.R?.Ray || !phys.world?.castRayAndGetNormal) return false;
        const length = axis.subVectors(to, from).length();
        if (length < 0.002 || length > 10) return false;
        this.ray.origin.copy(from);
        this.ray.dir.copy(axis).multiplyScalar(1 / length);
        const hit = phys.world.castRayAndGetNormal(this.ray, length, true, 0, obstacles, phys.collider, phys.body);
        if (!hit) return false;
        this.point.copy(from).addScaledVector(this.ray.dir, hit.timeOfImpact ?? hit.toi);
        this.normal.copy(hit.normal);
        return true;
    }

    limb(from, to, a, b, radius) {
        if (!a || !b) return false;
        a.getWorldPosition(joint);
        b.getWorldPosition(other);
        if (segmentToSegmentDistance(from, to, joint, other, this.point) > radius) return false;
        this.normal.subVectors(this.point, joint).normalize();
        return true;
    }

    owner(bones, from, to) {
        return !!bones && (
            this.limb(from, to, bones.pelvis, bones.spine, 0.30) ||
            this.limb(from, to, bones.spine, bones.head, 0.27) ||
            this.limb(from, to, bones.thighL, bones.shinL, 0.15) ||
            this.limb(from, to, bones.thighR, bones.shinR, 0.15));
    }

    blade(body, nodes, previous) {
        if (!body?.physics || nodes.length < 2) return null;
        const tip = nodes.length - 1, mid = tip >> 1;
        const phys = body.physics;
        // Two chords preserve the camber. Sweep the tip and belly as well
        // so a low frame rate cannot tunnel through a thin obstacle.
        if (this.world(phys, nodes[0], nodes[mid]) || this.world(phys, nodes[mid], nodes[tip]) ||
            (previous && (this.world(phys, previous[tip], nodes[tip]) ||
                          this.world(phys, previous[mid], nodes[mid])))) return 'world';
        const b = body.skeleton?.bones;
        const edge = nodes[Math.floor(tip * 0.26)];
        if (this.owner(b, edge, nodes[tip]) ||
            this.limb(edge, nodes[tip], b?.uarmL, b?.farmL, 0.12) ||
            this.limb(edge, nodes[tip], b?.farmL, b?.handL, 0.10)) return 'owner';
        return null;
    }

    // Test the attacking limb's line through solid cover before publishing
    // the active phase. Use a short segment to the near surface of the foe.
    strike(player, move, target, bow) {
        const p = player.body?.physics;
        if (!p?.position) return false;
        const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
        start.copy(p.position);
        start.y += move.kick ? 2.3 : 3.68;
        start.x += cos * move.side * 0.29;
        start.z -= sin * move.side * 0.29;
        let reach = move.reach;
        if (target) {
            const x = target.x - start.x, z = target.z - start.z;
            const distance = Math.hypot(x, z) || 1;
            reach = Math.min(reach, Math.max(0, distance - 0.74));
            end.set(start.x + x * reach / distance, 0, start.z + z * reach / distance);
        } else end.set(start.x + sin * reach, 0, start.z + cos * reach);
        end.y = p.position.y + strikeHeight(move, p.position.y, target?.y ?? p.position.y);
        if (this.world(p, start, end)) return true;
        if (bow?.visible) {
            const grip = bow.position;
            const bones = player.body.skeleton?.bones;
            end.set(0, 3.36, 0.48).applyQuaternion(bow.quaternion).add(grip);
            if (this.world(p, grip, end) || this.owner(bones, grip, end)) return true;
            end.set(0, -2.44, 0.48).applyQuaternion(bow.quaternion).add(grip);
            if (this.world(p, grip, end) || this.owner(bones, grip, end)) return true;
        }
        return false;
    }

    feedback(player, steel) {
        const env = globalThis.window;
        if (steel) env?.particleIntegration?.fire?.('swordSpark', this.spark);
        player.cameraSystem?.triggerImpactShake?.(steel ? 0.22 : 0.10, 1, false, 0, this.normal);
    }
}
