import * as THREE from 'three';
import { CollisionGroups } from '../body/physics/CollisionGroups.js';
import {
    FLIGHT_SECONDS,
    GRAVITY,
    arrowDamage,
    arrowSpeed,
    capsuleFraction,
    flightPoint
} from '../../../network/Archery.js';
import { createArrow, disposeProp } from './YumiModel.js';

const forward = new THREE.Vector3(0, 0, -1);
const heading = new THREE.Vector3(),
    start = new THREE.Vector3(),
    end = new THREE.Vector3();
const rest = new THREE.Vector3(),
    delta = new THREE.Vector3();
const spark = { verb: 'impact', position: new THREE.Vector3(), power: 0.55 };

export class ArrowPool {
    constructor(player) {
        this.player = player;
        const physics = player.body?.physics;
        this.ray = physics?.R ? new physics.R.Ray(new THREE.Vector3(), new THREE.Vector3()) : null;
        this.slots = [];
        this.cursor = 0;
        const arrow = createArrow();
        for (let i = 0; i < 14; i++) {
            const mesh = i ? arrow.clone() : arrow;
            mesh.visible = mesh.castShadow = false;
            player.scene.add(mesh);
            this.slots.push({ mesh, origin: new THREE.Vector3(), dir: new THREE.Vector3(), age: 0 });
        }
    }

    worldDistance(origin, axis, limit) {
        if (!this.ray) return limit;
        const p = this.player.body.physics;
        this.ray.origin.copy(origin);
        this.ray.dir.copy(axis);
        const hit = p.world.castRay(this.ray, limit, true, 0, CollisionGroups.GROUND_QUERY, p.collider, p.body);
        return hit?.timeOfImpact ?? hit?.toi ?? limit;
    }

    // Pick a distance on the exact projection ray, never pull aim toward a target's centre.
    pick(target, camera, x, y) {
        camera.updateWorldMatrix(true, false);
        heading.set(x, y, 0.5).unproject(camera).sub(camera.position).normalize();
        const range = this.worldDistance(camera.position, heading, 250);
        target.copy(camera.position).addScaledVector(heading, range);
        let fraction = 1;
        const entities = globalThis.window?.entities;
        for (let i = 0; i < entities?.length; i++) {
            const e = entities[i];
            if (e.isDead || !e.worldPos || !e.hitboxHeight) continue;
            const height = e.isRemotePlayer ? 5 - (e._puppetPhysics?.crouchAmount || 0) * 1.45 : e.hitboxHeight;
            const radius = e.isRemotePlayer ? 0.86 : e.hitboxRadius;
            const contact = capsuleFraction(camera.position, target, e.worldPos, height, radius);
            if (contact < fraction) fraction = contact;
        }
        target.lerpVectors(camera.position, target, fraction);
    }

    // Pre-sweep the parabolic arc once per release. At 16 Hz the chord differs
    // from the parabola by < 0.021 world units. Only moving actors need retests.
    flightLimit(origin, dir, speed) {
        start.copy(origin);
        for (let age = 0; age < FLIGHT_SECONDS;) {
            const next = Math.min(FLIGHT_SECONDS, age + 1 / 16);
            flightPoint(end, origin, dir, speed, next);
            const length = delta.subVectors(end, start).length();
            const distance = this.worldDistance(start, delta.normalize(), length);
            if (distance < length) return age + ((next - age) * distance) / length;
            start.copy(end);
            age = next;
        }
        return FLIGHT_SECONDS;
    }

    launch(shot, remote) {
        const slot = this.slots[this.cursor];
        this.cursor = (this.cursor + 1) % this.slots.length;
        slot.mesh.visible = true;
        slot.origin.copy(shot.origin);
        slot.dir.copy(shot.dir).normalize();
        slot.mesh.position.copy(slot.origin);
        slot.mesh.quaternion.setFromUnitVectors(forward, slot.dir);
        slot.duration = shot.duration;
        slot.age = slot.stuck = 0;
        slot.seq = shot.seq;
        slot.power = shot.power;
        slot.speed = arrowSpeed(shot.power);
        slot.remote = remote;
        globalThis.window?.audioManager?.playBowRelease?.(shot.power, remote ? slot.origin : null);
    }

    // A shoulder camera can see over cover that still separates the
    // archer from the arrow rest. Test that short segment before loosing.
    clearRest(origin) {
        const p = this.player.body.physics;
        rest.copy(p.position);
        rest.y += 3.65 - p.crouchAmount;
        const gap = delta.subVectors(origin, rest).length();
        return gap < 0.002 || this.worldDistance(rest, delta.normalize(), gap) >= gap - 0.002;
    }

    release(origin, direction, power, seq) {
        if (!this.clearRest(origin)) return false;
        const duration = this.flightLimit(origin, direction, arrowSpeed(power));
        if (duration <= 0) return false;
        const shot = { type: 'bow_fire', origin: origin.clone(), dir: direction.clone(), power, duration, seq };
        this.launch(shot, false);
        // Put the release pose immediately before the shot on the same ordered
        // channel. A long frame or a sprint must not leave the referee using
        // an old shoulder position. The draw timer still starts on press.
        const network = globalThis.window?.networkManager;
        network?.publishBowPose?.();
        network?.sendArrow?.(shot);
        return true;
    }

    resolve(msg, localId) {
        const remote = msg.attackerId !== localId;
        for (let i = 0; i < this.slots.length; i++) {
            const slot = this.slots[i];
            if (slot.seq !== msg.seq || slot.remote !== remote) continue;
            slot.mesh.visible = false;
            if (msg.type === 'arrow_parry' && msg.hitPos) {
                spark.position.copy(msg.hitPos);
                window.particleIntegration?.fire?.('swordSpark', spark);
                window.audioManager?.playSwordClash?.(0.48, spark.position);
                // The broken trajectory is cosmetic and can never damage another target.
                slot.origin.copy(spark.position);
                slot.dir.y = 0.62;
                slot.dir.x *= -0.7;
                slot.dir.z *= -0.7;
                slot.dir.normalize();
                slot.speed *= 0.32;
                slot.age = slot.stuck = 0;
                slot.duration = 0.28;
                slot.remote = true;
                slot.seq = -1;
                slot.mesh.visible = true;
            }
            break;
        }
    }

    update(dt) {
        const mobs = globalThis.window?.mobs;
        for (let i = 0; i < this.slots.length; i++) {
            const s = this.slots[i];
            if (!s.mesh.visible) continue;
            if (s.stuck > 0) {
                s.stuck -= dt;
                if (s.stuck <= 0) s.mesh.visible = false;
                continue;
            }
            const pos = s.mesh.position;
            s.age = Math.min(s.duration, s.age + dt);
            flightPoint(end, s.origin, s.dir, s.speed, s.age);
            heading.copy(s.dir);
            heading.y -= (GRAVITY * s.age) / s.speed;
            heading.normalize();
            s.mesh.quaternion.setFromUnitVectors(forward, heading);
            let fraction = Infinity,
                target = null;
            if (!s.remote) {
                for (let j = 0; j < mobs?.length; j++) {
                    const mob = mobs[j];
                    // RemotePlayer also lives in engine.mobs. Its onHit() issues a
                    // melee claim, so only the referee may resolve that contact.
                    if (mob.isRemotePlayer || mob.isDead || !mob.mesh) continue;
                    const contact = capsuleFraction(pos, end, mob.mesh.position, mob.hitboxHeight, mob.hitboxRadius);
                    if (contact < fraction) {
                        fraction = contact;
                        target = mob;
                    }
                }
            }
            if (target) {
                pos.lerp(end, fraction);
                target.onHit(pos, s.origin, heading, arrowDamage(s.power));
                window.audioManager?.playMeleeImpact?.(s.power > 0.82, pos);
                s.mesh.visible = false;
            } else {
                pos.copy(end);
                if (s.age >= s.duration) {
                    if (s.duration >= FLIGHT_SECONDS || s.seq === -1) s.mesh.visible = false;
                    else {
                        s.stuck = 2.6;
                        window.gameEngine?.arena?.arrowImpact?.(pos);
                    }
                }
            }
        }
    }

    clear() {
        for (let i = 0; i < this.slots.length; i++) this.slots[i].mesh.visible = false;
    }

    dispose() {
        for (let i = 1; i < this.slots.length; i++) this.slots[i].mesh.removeFromParent();
        disposeProp(this.slots[0].mesh);
        this.slots.length = 0;
    }
}
