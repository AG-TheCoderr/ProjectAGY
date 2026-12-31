import * as THREE from 'three';
import { ActionTrail } from '../body/animation/CombatFlow.js';
import { TwoBoneIKSolver } from '../body/ik/TwoBoneIK.js';
import { SCALE, WRIST_OFFSET } from '../body/skeleton/HumanoidDefinition.js';
import { STRIKES, getStrike, isReap, REAP_FAST, REAP_SLOW, DIVE_GATHER } from '../../../network/Strikes.js';
import { RELEASE, TURN, CATCH, ScytheFlight } from '../../../network/ScytheFlight.js';
import { createScythe, bladePoint } from './ScytheModel.js';
import { ScythePose } from './ScythePose.js';

const { smoothstep, clamp } = THREE.MathUtils;
const solver = new TwoBoneIKSolver(.30 * SCALE, WRIST_OFFSET, { bendBackward: true });
const jointRotations = { upperWorldQuaternion: new THREE.Quaternion(), lowerWorldQuaternion: new THREE.Quaternion() };
const parent = new THREE.Quaternion(), rot = new THREE.Quaternion(), spin = new THREE.Quaternion();
const basis = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
const axis = new THREE.Vector3(), edge = new THREE.Vector3(), normal = new THREE.Vector3();
const center = new THREE.Vector3(), side = new THREE.Vector3(), front = new THREE.Vector3();
const r = new THREE.Vector3(), l = new THREE.Vector3(), delta = new THREE.Vector3();
const wrist = new THREE.Vector3(), pole = new THREE.Vector3(), handY = new THREE.Vector3();
const handX = new THREE.Vector3(), handZ = new THREE.Vector3();
const legSolver = new TwoBoneIKSolver(.42 * SCALE, .42 * SCALE);
const hip = new THREE.Vector3(), ankle = new THREE.Vector3();
const localX = new THREE.Vector3(1, 0, 0), boot = new THREE.Quaternion();

function orientation(out, yaw, pitch, roll) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    edge.set(c, 0, -s);
    axis.set(s * Math.cos(pitch), Math.sin(pitch), c * Math.cos(pitch));
    normal.crossVectors(edge, axis);
    out.setFromRotationMatrix(basis.makeBasis(edge, axis, normal));
    out.multiply(rot.setFromAxisAngle(up, roll));
}

// Project the centre into BOTH shoulder reach spheres before solving.
// Clamping each wrist independently lets the handle slide out of a glove.
function limit(shoulder, offset, weight = 1) {
    delta.copy(center).addScaledVector(axis, offset).sub(shoulder);
    const d = delta.length(), reach = solver.totalLength + .112;
    if (d > reach) center.addScaledVector(delta, (reach / d - 1) * weight);
}

// The remote puppet has no terrain stepper. Keep the animated stride and
// bend the knees against the ground plane already in the movement packet.
function plantBoot(phys, thigh, shin, foot, heel, turn, weight, step, lift) {
    const n = phys.groundNormal, p = phys.position;
    thigh.getWorldPosition(hip);
    foot.getWorldPosition(ankle);
    ankle.x += Math.sin(phys.yaw) * step;
    ankle.z += Math.cos(phys.yaw) * step;
    const rise = n.y > .5 ? ((p.x - ankle.x) * n.x + (p.z - ankle.z) * n.z) / n.y : 0;
    ankle.y = p.y + rise + .09 * SCALE + .17 * heel + lift;
    const yaw = phys.yaw + turn;
    pole.set(Math.sin(yaw), 0, Math.cos(yaw));
    legSolver.solve(hip, ankle, pole, jointRotations);
    thigh.quaternion.slerp(rot.multiplyQuaternions(parent, jointRotations.upperWorldQuaternion), weight);
    rot.copy(jointRotations.upperWorldQuaternion).invert().multiply(jointRotations.lowerWorldQuaternion);
    shin.quaternion.slerp(rot, weight);
    boot.setFromUnitVectors(up, n).multiply(rot.setFromAxisAngle(up, yaw));
    boot.multiply(rot.setFromAxisAngle(localX, .39 * heel));
    foot.quaternion.slerp(rot.copy(jointRotations.lowerWorldQuaternion).invert().multiply(boot), weight);
}

function grip(shoulder, upper, lower, hand, offset, release, direction, t, flare) {
    wrist.copy(center).addScaledVector(axis, offset);
    if (release > 0) {
        // The guide arm points down the throwing lane, then folds back
        // as the right elbow extends. Only then swing across the chest.
        const follow = 1 - smoothstep(t, RELEASE + 135, RELEASE + 525);
        const reach = smoothstep(t, CATCH - 374, CATCH - 65);
        if (direction < 0) {
            const drive = 1 - smoothstep(t, RELEASE + 18, RELEASE + 155);
            delta.copy(shoulder).addScaledVector(side, -.19 + 1.10 * follow - .65 * drive - .16 * reach)
                .addScaledVector(front, .70 + .27 * follow + .60 * drive + .65 * reach)
                .addScaledVector(up, -.87 + .34 * follow + .84 * drive + .53 * reach);
        } else {
            const point = 1 - smoothstep(t, RELEASE - 142, RELEASE + 29);
            delta.copy(shoulder).addScaledVector(side, .26 + .78 * follow - .64 * point - .49 * reach)
                .addScaledVector(front, .79 - 1.25 * follow + 1.78 * point + .17 * reach)
                .addScaledVector(up, -.46 - .32 * follow + .91 * point);
        }
        wrist.lerp(delta, release);
    }
    // The palm centre lies .13 below the wrist, along local -Y.
    handY.subVectors(shoulder, wrist).normalize();
    wrist.addScaledVector(handY, .13);
    pole.copy(side).multiplyScalar(direction * (.85 + flare)).addScaledVector(front, -.44);
    pole.y = -1.12 + .56 * flare;
    solver.solve(shoulder, wrist, pole, jointRotations);
    upper.parent.getWorldQuaternion(parent).invert();
    upper.quaternion.multiplyQuaternions(parent, jointRotations.upperWorldQuaternion);
    lower.quaternion.copy(jointRotations.upperWorldQuaternion).invert().multiply(jointRotations.lowerWorldQuaternion);
    handZ.copy(axis).multiplyScalar(-direction).lerp(up, release);
    handX.crossVectors(handY, handZ);
    if (handX.lengthSq() < .0001) handX.crossVectors(handY, side);
    handX.normalize();
    handZ.crossVectors(handX, handY).normalize();
    rot.setFromRotationMatrix(basis.makeBasis(handX, handY, handZ));
    hand.quaternion.copy(jointRotations.lowerWorldQuaternion).invert().multiply(rot);
}

export class ScytheRig {
    constructor(scene, skeleton, flight = new ScytheFlight()) {
        this.bones = skeleton.bones;
        this.mesh = createScythe();
        scene.add(this.mesh);
        this.arc = new ActionTrail(scene);
        this.stroke = new ScythePose();
        this.flight = flight;
        this.edge = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        this.clock = this.eye = this.seq = this.age = this.presented = 0;
        this.rate = 1;
        this.move = null;
    }

    // Advance between snapshots, but never rewind through release or
    // re-throw the weapon when the same pose arrives twice.
    sync(state, feet, yaw, pitch) {
        const move = getStrike(state.tpMove);
        if (move?.entry !== 'scythe' || !Number.isFinite(state.tpPhase)) {
            this.move = null;
            this.flight.reset();
            return;
        }
        if (state.tpSeq !== this.seq || move !== this.move) {
            this.age = this.presented = 0;
            this.flight.reset();
        }
        this.seq = state.tpSeq;
        this.move = move;
        const dive = move === STRIKES.reap_dive;
        this.rate = (isReap(move) || dive) && state.ikWeight > 0
            ? clamp(state.ikWeight * REAP_FAST, dive ? DIVE_GATHER : REAP_SLOW, dive ? 1 : REAP_FAST) : 1;
        // Replace the next frame's prediction when a sample arrives.
        // Keep the last displayed frame as the floor so a slowing swing
        // doesn't accumulate a lead or play its previous frames twice.
        this.age = clamp(Math.max(isReap(move) || dive ? this.presented : this.age, state.tpPhase), 0, move.duration);
        if (move === STRIKES.reap_throw && !this.flight.live && state.tpPhase >= RELEASE)
            this.flight.launch(feet, yaw, pitch, state.ikWeight);
    }

    stage(move, age, seq, dt, phys) {
        if (this.seq !== seq) this.age = 0;
        this.move = move;
        this.age = this.presented = age;
        this.seq = seq;
        this.stroke.sample(move, age, seq, dt, phys);
    }

    contact(seq, blocked) {
        if (seq === this.seq) this.stroke.contact(blocked);
    }

    plantRemoteFeet(phys) {
        const b = this.bones, pose = this.stroke;
        const weight = smoothstep(pose.plant, 0, .8);
        if (!weight || phys.isSliding || phys.isSprinting) return;
        // The puppet has no FootIK stepper. Reconstruct the lift and
        // gather from the strike clock, keeping one boot on the plane.
        const phase = this.move ? this.age / this.move.contact : 0;
        const forward = .42 * pose.pushOff * smoothstep(phase, .30, .83);
        const rear = .24 * (pose.checkStep - pose.pushOff);
        const leadLift = .24 * pose.pushOff * (1 - smoothstep(phase, .46, .86));
        const rearLift = .17 * pose.checkStep;
        const left = pose.lead > 0;
        b.pelvis.getWorldQuaternion(parent).invert();
        plantBoot(phys, b.thighL, b.shinL, b.footL, pose.heelL, pose.pivot, weight,
            left ? forward : rear, left ? leadLift : rearLift);
        plantBoot(phys, b.thighR, b.shinR, b.footR, pose.heelR, pose.pivot, weight,
            left ? rear : forward, left ? rearLift : leadLift);
    }

    update(dt, phys, firstPerson) {
        const flight = this.flight;
        const b = this.bones, m = this.mesh, pose = this.stroke, v = pose.values;
        const move = this.move, t = this.age, yaw = phys.yaw;
        this.clock += dt;
        this.eye += ((firstPerson ? 1 : 0) - this.eye) * (1 - Math.exp(-21 * dt));
        const fp = this.eye, cast = move === STRIKES.reap_throw;
        const loose = cast && flight.live ? smoothstep(t, RELEASE, RELEASE + 80) * (1 - smoothstep(t, CATCH - 103, CATCH)) : 0;
        const free = cast && (t < RELEASE || flight.live) ? smoothstep(t, RELEASE - 263, RELEASE - 147) * (1 - smoothstep(t, CATCH - 16, CATCH + 83)) : 0;
        const breath = Math.sin(this.clock * 2.6) * .025;
        const run = pose.gait * (1 - pose.weight);
        const recoil = pose.resistance, hammer = move === STRIKES.reap_slam || move === STRIKES.reap_dive;
        side.set(Math.cos(yaw), 0, -Math.sin(yaw));
        front.set(Math.sin(yaw), 0, Math.cos(yaw));
        // A hook resists sideways. The hammer kicks back up the shaft.
        orientation(m.quaternion, yaw + v[1] - .15 * run + (hammer ? 0 : pose.lead * recoil * .28),
            v[2] + breath - .36 * run + (hammer ? .22 : .04) * recoil, v[3]);
        b.uarmR.getWorldPosition(r);
        b.uarmL.getWorldPosition(l);
        center.lerpVectors(r, l, .5).addScaledVector(side, v[4] - .09 * fp)
            .addScaledVector(front, v[6] + .14 * fp - .18 * recoil);
        center.y += v[5] + breath - .16 * fp;
        // Slide the guide hand up the haft on the lift and close the grip
        // as the lever extends. Both palms still share one rigid transform.
        const chest = delta.subVectors(l, r).cross(up).normalize();
        const forward = Math.max(smoothstep(axis.dot(front), .28, .82), smoothstep(axis.dot(chest), .48, .82));
        const width = .46 - .25 * Math.max(smoothstep(axis.dot(side), -.12, .68), forward)
            + .16 * smoothstep(v[5], .05, .88);
        // Pass the butt in front of the trunk on cross-body cuts. The
        // overhead strike instead tracks down the outside of the hip.
        // Choke down on the haft as it rises past the tucked right knee.
        const tuck = move === STRIKES.reap_dive ? smoothstep(t, 106, 161) * (1 - smoothstep(t, 192, 258)) : 0;
        const slide = forward * (.16 + .79 * pose.extension) + .62 * tuck;
        // Use the actual edge, including its roll, to raise both hands
        // together on low cuts. No extra ground rays or detached blade.
        if (phys.grounded && !flight.live) {
            const tipY = bladePoint(delta, 1).applyQuaternion(m.quaternion).y;
            const bellyY = bladePoint(delta, .5).applyQuaternion(m.quaternion).y;
            const low = center.y + slide * axis.y + Math.min(tipY, bellyY, 2.94 * axis.y);
            center.y += Math.max(0, phys.position.y + .14 - low);
        }
        for (let i = 0; i < 3; ++i) {
            limit(l, -width, 1 - free);
            limit(r, width);
        }
        const flare = .52 * smoothstep(v[5], -.68, .85) + .38 * recoil;
        grip(r, b.uarmR, b.farmR, b.handR, width, loose, -1, t, flare - .28 * v[4]);
        grip(l, b.uarmL, b.farmL, b.handL, -width, Math.max(free, loose), 1, t, flare + .28 * v[4]);
        m.position.copy(center).addScaledVector(axis, slide);
        if (cast && flight.live && t >= RELEASE && t <= CATCH) {
            const u = (t - RELEASE) / (CATCH - RELEASE);
            const airborne = smoothstep(t, RELEASE, RELEASE + 60) * (1 - smoothstep(t, CATCH - 70, CATCH));
            flight.sample(delta, t, phys.position, yaw);
            m.position.lerp(delta, airborne);
            // Start and finish at the grip rotation. Rotate in world space
            // so interpolation never takes the short way around a full spin.
            const bank = Math.sin(Math.PI * u);
            orientation(spin, flight.yaw - .48 - .46 * u, .14 - .10 * u + .22 * bank,
                -.10 + .44 * Math.sin(2 * Math.PI * u));
            m.quaternion.slerp(spin, airborne);
            // Five full rotations. Preserve spin across the far turn,
            // then brake over the last 124 ms to meet the waiting palm.
            const brake = 124, left = CATCH - t, time = CATCH - RELEASE - brake / 2;
            const turns = left < brake ? 1 - left * left / (2 * brake * time) : (t - RELEASE) / time;
            const phase = 2 * Math.PI * turns;
            m.quaternion.premultiply(rot.setFromAxisAngle(up, 5 * (phase + .18 * Math.sin(phase))));
        }
        m.visible = true;
        const e = this.edge;
        for (let i = 0; i < 3; ++i) bladePoint(e[i], .5 * i).applyQuaternion(m.quaternion).add(m.position);
        const reverse = move === STRIKES.reap_back;
        const lead = hammer ? 135 : reverse ? 105 : cast ? 156 : 117;
        const swing = move ? smoothstep(t, move.contact - lead, move.contact - 12) *
            (1 - smoothstep(t, (cast ? CATCH : move.contact) + (cast ? 18 : 58),
                (cast ? CATCH : move.contact) + (hammer ? 135 : cast ? 142 : 182))) : 0;
        const glint = cast ? (.67 - .38 * fp) * (1 - loose * .32) : .86 - .56 * fp;
        this.arc.scythe(e[2], e[1], this.seq, t, swing * glint, cast ? null : m.position);

        const last = this.soundSeq === this.seq ? this.soundAge : -1;
        const audio = globalThis.window?.audioManager;
        if (move && last < move.contact - lead && t >= move.contact - lead && t <= move.contact + 20)
            audio?.playSwordSwoosh?.(hammer ? 1.44 : reverse ? 1.25 : cast ? 1.08 : .91, move.side * .23, m.position);
        if (cast && last < TURN + 144 && t >= TURN + 144 && t < TURN + 264)
            audio?.playSwordSwoosh?.(.56, -.28, m.position);
        if (cast && last < CATCH && t >= CATCH && t < CATCH + 90)
            audio?.playKatanaChime?.(.23, m.position);
        this.soundSeq = this.seq;
        this.soundAge = t;
    }

    hide() {
        this.move = null;
        this.age = this.presented = this.seq = this.soundSeq = this.soundAge = 0;
        this.flight.reset();
        this.stroke.reset();
        this.mesh.visible = false;
        this.arc.hide();
    }

    dispose() {
        this.mesh.removeFromParent();
        this.mesh.geometry.dispose();
        this.mesh.material.dispose();
        this.arc.dispose();
    }
}
