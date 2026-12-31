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
import { ARROW_LENGTH, brace, createArrow, disposeProp } from './YumiModel.js';

// Only live arrows and a brief shaft vibration need per-frame work.
const SWEEP_HZ = 16;
const MAX_EMBEDDED = 128;
const MAX_BODY_ARROWS = 8;
const inverse = new THREE.Quaternion();
const pinAxis = new THREE.Vector3();
const SETTLE = 0.16;
const forward = new THREE.Vector3(0, 0, -1);
const heading = new THREE.Vector3(),
    start = new THREE.Vector3(),
    end = new THREE.Vector3();
const rest = new THREE.Vector3(),
    delta = new THREE.Vector3();
const surface = new THREE.Vector3();
const spark = { verb: 'impact', position: new THREE.Vector3(), power: 0.55 };

// One tapered wake per active flight. Sample the same parabola as the
// projectile so the streak cannot cut corners or extend behind the rest.
const normal = new THREE.Vector3(), previous = new THREE.Vector3();
const SEGMENTS = 5;
class ArrowWakes {
    constructor(scene, capacity) {
        const geometry = new THREE.BufferGeometry(), indices = [];
        const n = capacity * (SEGMENTS + 1) * 3;
        this.positions = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
        const colors = new THREE.BufferAttribute(new Float32Array(n * 4), 4);
        for (let i = 0; i < n; i += 3) {
            const segment = (i / 3) % (SEGMENTS + 1);
            colors.setXYZW(i, 0.96, 0.41, 0.12, 0);
            colors.setXYZW(i + 1, 1, 0.88, 0.57, 0.89 * (1 - segment / SEGMENTS));
            colors.setXYZW(i + 2, 0.96, 0.41, 0.12, 0);
            if (segment) indices.push(i - 3, i - 2, i, i, i - 2, i + 1, i - 2, i - 1, i + 1, i + 1, i - 1, i + 2);
        }
        geometry.setAttribute('position', this.positions);
        geometry.setAttribute('color', colors);
        geometry.setIndex(indices);
        const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true,
            depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
        material.forceSinglePass = true;
        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.name = 'Arrow wakes';
        this.mesh.frustumCulled = this.mesh.visible = false;
        scene.add(this.mesh);
    }

    trace(s, eye, index) {
        const span = Math.min(s.age, 0.038 + 0.026 * s.power);
        normal.subVectors(eye, s.mesh.position).cross(heading);
        if (normal.lengthSq() < 0.0001) normal.set(1, 0, 0);
        else normal.normalize();
        const p = this.positions;
        for (let j = 0; j <= SEGMENTS; j++) {
            const u = j / SEGMENTS;
            const k = 3 * (index * (SEGMENTS + 1) + j);
            const radius = (0.036 + 0.048 * s.power) * (1 - u * u);
            flightPoint(previous, s.origin, s.dir, s.speed, s.age - span * u);
            const x = normal.x * radius, y = normal.y * radius, z = normal.z * radius;
            p.setXYZ(k, previous.x - x, previous.y - y, previous.z - z);
            p.setXYZ(k + 1, previous.x, previous.y, previous.z);
            p.setXYZ(k + 2, previous.x + x, previous.y + y, previous.z + z);
        }
    }
}

export class ArrowPool {
    constructor(player) {
        this.player = player;
        const physics = player.body?.physics;
        this.ray = physics?.R ? new physics.R.Ray(new THREE.Vector3(), new THREE.Vector3()) : null;
        this.slots = [];
        this.cursor = 0;
        this.shot = { type: 'bow_fire', origin: new THREE.Vector3(), dir: new THREE.Vector3(), power: 0, duration: 0, seq: 0 };
        const arrow = createArrow();
        // Bone children follow the animated skin without a per-frame
        // matrix upload. Share one geometry and material with the flights.
        this.pins = [];
        this.pinCursor = 0;
        for (let i = 0; i < MAX_BODY_ARROWS; ++i) {
            const mesh = arrow.clone();
            mesh.name = 'Lodged arrow';
            mesh.castShadow = false;
            this.pins.push({ mesh, seq: 0, local: false, mob: null });
        }
        this.embedded = new THREE.InstancedMesh(arrow.geometry, arrow.material, MAX_EMBEDDED);
        this.embedded.name = 'Embedded arrows';
        this.embedded.count = 0;
        this.embedded.visible = false;
        this.embedded.boundingSphere = new THREE.Sphere();
        this.embeddedIds = new Float64Array(MAX_EMBEDDED);
        player.scene.add(this.embedded);
        const capacity = 14;
        this.wakes = new ArrowWakes(player.scene, capacity);
        for (let i = 0; i < capacity; i++) {
            const mesh = i ? arrow.clone() : arrow;
            mesh.visible = mesh.castShadow = false;
            player.scene.add(mesh);
            this.slots.push({
                mesh, origin: new THREE.Vector3(), dir: new THREE.Vector3(), point: new THREE.Vector3(), age: 0
            });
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
    pick(target, camera) {
        camera.updateWorldMatrix(true, false);
        heading.set(0, 0, 0.5).unproject(camera).sub(camera.position).normalize();
        const range = this.worldDistance(camera.position, heading, FLIGHT_SECONDS * arrowSpeed(1));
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
            const next = Math.min(FLIGHT_SECONDS, age + 1 / SWEEP_HZ);
            flightPoint(end, origin, dir, speed, next);
            const length = delta.subVectors(end, start).length();
            const distance = this.worldDistance(start, delta.normalize(), length);
            if (distance < length) return age + ((next - age) * distance) / length;
            start.copy(end);
            age = next;
        }
        return FLIGHT_SECONDS;
    }

    launch(shot, remote, overhang = ARROW_LENGTH - brace(shot.power)) {
        const slot = this.slots[this.cursor];
        this.cursor = (this.cursor + 1) % this.slots.length;
        slot.mesh.visible = true;
        slot.origin.copy(shot.origin);
        slot.dir.copy(shot.dir).normalize();
        slot.point.copy(slot.origin);
        slot.mesh.quaternion.setFromUnitVectors(forward, slot.dir);
        slot.duration = shot.duration;
        slot.age = slot.settle = 0;
        slot.seq = shot.seq;
        slot.power = shot.power;
        slot.speed = arrowSpeed(shot.power);
        // The visible tip already projects past the grip. Ease that extra
        // length out without skipping any part of the referee's sweep.
        slot.lead = Math.min(overhang, slot.speed * Math.min(0.04, shot.duration * 0.5));
        slot.mesh.position.copy(slot.origin).addScaledVector(slot.dir, slot.lead);
        slot.remote = remote;
        globalThis.window?.gameEngine?.combatEffects?.release(slot.origin, slot.dir, shot.power);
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

    release(origin, direction, power, seq, overhang) {
        if (!this.clearRest(origin)) return false;
        const duration = this.flightLimit(origin, direction, arrowSpeed(power));
        if (duration <= 0) return false;
        // Both launch and the ordered transport consume this scratch packet
        // synchronously. The flight keeps its own copy of the release pose.
        const shot = this.shot;
        shot.origin.copy(origin);
        shot.dir.copy(direction);
        shot.power = power;
        shot.duration = duration;
        shot.seq = seq;
        this.launch(shot, false, overhang);
        // Put the release pose immediately before the shot on the same ordered
        // channel. A long frame or a sprint must not leave the referee using
        // an old shoulder position. The draw timer still starts on press.
        const network = globalThis.window?.networkManager;
        network?.publishBowPose?.();
        network?.sendArrow?.(shot);
        return true;
    }

    // Keep the sharp head (mesh origin at the tip) inside the surface.
    // On a glancing shot the head also needs a little normal clearance.
    embed(s, dir) {
        const tip = s.mesh.position;
        const depth = 0.32 + 0.22 * s.power;
        const p = this.player.body.physics;
        if (this.ray) {
            // Revisit only the final chord for the surface normal. A remote
            // duration can differ after power validation. Never pin a
            // projectile in open air just because its flight timer ended.
            const from = (Math.ceil(s.duration * SWEEP_HZ) - 1) / SWEEP_HZ;
            const until = Math.min(FLIGHT_SECONDS, from + 1 / SWEEP_HZ);
            flightPoint(start, s.origin, s.dir, s.speed, from);
            flightPoint(end, s.origin, s.dir, s.speed, until);
            const length = delta.subVectors(end, start).length();
            this.ray.origin.copy(start);
            this.ray.dir.copy(delta.normalize());
            const hit = p.world.castRayAndGetNormal(this.ray, length, true, 0, CollisionGroups.GROUND_QUERY, p.collider, p.body);
            if (!hit) {
                s.mesh.visible = false;
                return;
            }
            tip.copy(start).addScaledVector(delta, hit.timeOfImpact ?? hit.toi);
            surface.copy(hit.normal);
        } else surface.set(0, 0, 0);
        const env = globalThis.window;
        env?.gameEngine?.arena?.arrowImpact?.(tip);
        env?.audioManager?.playArrowImpact?.(s.power, tip);
        tip.addScaledVector(dir, depth).addScaledVector(surface, -Math.max(0, 0.08 + (depth - 0.16) * surface.dot(dir)));
        s.dir.copy(dir);
        s.settle = SETTLE;
    }

    // Compact only on impact or a late referee correction. Insertion order
    // doubles as the eviction order, independent of the flight slots.
    removeEmbedded(index) {
        const batch = this.embedded;
        this.embeddedIds.copyWithin(index, index + 1, batch.count);
        batch.instanceMatrix.array.copyWithin(index * 16, (index + 1) * 16, batch.count * 16);
        batch.visible = --batch.count > 0;
        batch.instanceMatrix.needsUpdate = true;
    }

    settle(s) {
        const batch = this.embedded;
        if (batch.count === MAX_EMBEDDED) this.removeEmbedded(0);
        this.embeddedIds[batch.count] = s.remote ? -s.seq : s.seq;
        s.mesh.updateMatrix();
        batch.setMatrixAt(batch.count++, s.mesh.matrix);
        batch.instanceMatrix.needsUpdate = true;
        batch.computeBoundingSphere();
        batch.visible = true;
        s.mesh.visible = false;
    }

    pin(parent, axis, seq, local, mob = null) {
        const slot = this.pins[this.pinCursor];
        this.pinCursor = (this.pinCursor + 1) % MAX_BODY_ARROWS;
        slot.seq = seq;
        slot.local = local;
        slot.mob = mob;
        const mesh = slot.mesh;
        parent.add(mesh);
        parent.getWorldQuaternion(inverse).invert();
        pinAxis.copy(axis).normalize().applyQuaternion(inverse);
        mesh.quaternion.setFromUnitVectors(forward, pinAxis);
        mesh.visible = !local || this.player.cameraSystem?.mode !== 'FIRST_PERSON';
        return mesh;
    }

    lodge(msg, skeleton, local) {
        const b = skeleton?.bones, h = msg.impact;
        if (!b || !h || !msg.dir || !msg.seq || h.blocked) return;
        const key = local ? -msg.seq : msg.seq;
        for (const pin of this.pins) if (pin.seq === key && pin.mesh.parent) return;
        // Anchor within the struck segment. The current rendered skeleton
        // may already be a stride ahead of the referee's contact position.
        const left = h.side > 0;
        let bone, along, radius;
        switch (h.zone) {
            case 'head': bone = b.head; along = 0.16; radius = 0.14; break;
            case 'shoulder': bone = left ? b.uarmL : b.uarmR; along = -0.12; radius = 0.08; break;
            case 'arm': bone = left ? b.uarmL : b.uarmR; along = -0.59; radius = 0.07; break;
            case 'hip': bone = b.pelvis; along = 0; radius = 0.27; break;
            case 'thigh': bone = left ? b.thighL : b.thighR; along = Math.max(-1, h.y - 2.63); radius = 0.08; break;
            case 'shin': bone = left ? b.shinL : b.shinR; along = Math.max(-1, h.y - 1.41); radius = 0.055; break;
            default: bone = b.spine; along = Math.max(0.1, Math.min(1.14, h.y - 2.95)); radius = 0.32;
        }
        if (!bone) return;
        const mesh = this.pin(bone, msg.dir, key, local);
        mesh.position.set(h.lateral * radius, along, h.depth * radius).addScaledVector(pinAxis, 0.12);
    }

    clearPins() {
        for (const pin of this.pins) {
            pin.mesh.removeFromParent();
            pin.mob = null;
            pin.seq = 0;
        }
        this.pinCursor = 0;
    }

    resolve(msg, localId, skeleton) {
        const remote = msg.attackerId !== localId;
        if (msg.type === 'authoritative_hit') this.lodge(msg, skeleton, msg.targetId === localId);
        const index = this.embeddedIds.indexOf(remote ? -msg.seq : msg.seq);
        if (index >= 0 && index < this.embedded.count) this.removeEmbedded(index);
        for (let i = 0; i < this.slots.length; i++) {
            const slot = this.slots[i];
            if (slot.seq !== msg.seq || slot.remote !== remote) continue;
            slot.mesh.visible = false;
            if (msg.type === 'arrow_parry' && msg.hitPos) {
                spark.position.copy(msg.hitPos);
                window.gameEngine?.combatEffects?.impact(spark.position, slot.dir, false, true);
                window.particleIntegration?.fire?.('swordSpark', spark);
                window.audioManager?.playSwordClash?.(0.48, spark.position);
                // The broken trajectory is cosmetic and can never damage another target.
                slot.origin.copy(spark.position);
                slot.point.copy(slot.origin);
                slot.lead = 0;
                slot.dir.y = 0.62;
                slot.dir.x *= -0.7;
                slot.dir.z *= -0.7;
                slot.dir.normalize();
                slot.speed *= 0.32;
                slot.age = slot.settle = 0;
                slot.duration = 0.28;
                slot.remote = true;
                slot.seq = -1;
                slot.mesh.visible = true;
            }
            break;
        }
    }

    update(dt) {
        for (let i = 0; i < this.pins.length; ++i) {
            const pin = this.pins[i];
            if (pin.local) pin.mesh.visible = this.player.cameraSystem?.mode !== 'FIRST_PERSON';
            if (pin.mob && (pin.mob.isDead || !pin.mob.mesh?.parent)) {
                pin.mesh.removeFromParent();
                pin.mob = null;
            }
        }
        const mobs = globalThis.window?.mobs;
        const eye = !globalThis.window?.combatJuice?.reduced && this.player.camera?.position;
        let count = 0;
        for (let i = 0; i < this.slots.length; i++) {
            const s = this.slots[i];
            if (!s.mesh.visible) continue;
            if (s.settle > 0) {
                s.settle = Math.max(0, s.settle - dt);
                const t = SETTLE - s.settle;
                s.mesh.quaternion.setFromUnitVectors(forward, s.dir);
                if (s.settle) s.mesh.rotateX((0.025 + s.power * 0.035) * Math.sin(t * 108) * Math.exp(-22 * t));
                else this.settle(s);
                continue;
            }
            const pos = s.point;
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
                window.gameEngine?.combatEffects?.impact(pos, heading, s.power > .82, false, target.isDead, 'bow');
                if (!target.isDead && target.mesh?.isObject3D) {
                    const mesh = this.pin(target.mesh, heading, 0, false, target);
                    target.mesh.worldToLocal(mesh.position.copy(pos));
                    mesh.position.addScaledVector(pinAxis, 0.39);
                }
                window.audioManager?.playMeleeImpact?.(s.power > 0.82, pos);
                s.mesh.visible = false;
            } else {
                pos.copy(end);
                s.mesh.position.copy(end);
                if (s.age < 0.08 && s.age < s.duration) {
                    const fade = 1 - s.age / Math.min(0.08, s.duration);
                    s.mesh.position.addScaledVector(s.dir, s.lead * fade * fade);
                }
                if (s.age >= s.duration) {
                    if (s.duration >= FLIGHT_SECONDS || s.seq === -1) s.mesh.visible = false;
                    else this.embed(s, heading);
                } else if (eye && s.seq !== -1 && s.age > 0 && s.age * s.speed > ARROW_LENGTH) {
                    this.wakes.trace(s, eye, count++);
                }
            }
        }
        this.wakes.mesh.visible = count > 0;
        if (count) {
            this.wakes.mesh.geometry.setDrawRange(0, count * SEGMENTS * 12);
            this.wakes.positions.needsUpdate = true;
        }
    }

    clear(keepPins = false) {
        if (!keepPins) this.clearPins();
        this.wakes.mesh.visible = false;
        this.embedded.count = 0;
        this.embedded.visible = false;
        for (let i = 0; i < this.slots.length; i++) {
            this.slots[i].mesh.visible = false;
            this.slots[i].seq = 0;
        }
    }

    dispose() {
        this.clearPins();
        for (let i = 1; i < this.slots.length; i++) this.slots[i].mesh.removeFromParent();
        this.embedded.removeFromParent();
        this.embedded.dispose();
        disposeProp(this.wakes.mesh);
        disposeProp(this.slots[0].mesh);
        this.slots.length = 0;
    }
}
