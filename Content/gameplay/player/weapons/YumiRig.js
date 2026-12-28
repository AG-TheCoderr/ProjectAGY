import * as THREE from 'three';
import { sightDirection } from '../../../network/Archery.js';
import { STRIKES } from '../../../network/Strikes.js';
import { TwoBoneIKSolver } from '../body/ik/TwoBoneIK.js';
import { SCALE, WRIST_OFFSET } from '../body/skeleton/HumanoidDefinition.js';
import { createYumi, createQuiver, createArrow, brace, nockHeight, ARROW_LENGTH, disposeProp } from './YumiModel.js';

const { clamp, smoothstep } = THREE.MathUtils;
const bash = STRIKES.bow_bash;
const REST_OFFSET = 0.088;
const FOLLOW = 0.36;
const up = new THREE.Vector3(0, 1, 0);
const right = new THREE.Vector3(), front = new THREE.Vector3(), vertical = new THREE.Vector3();
const back = new THREE.Vector3(), shoulder = new THREE.Vector3(), grip = new THREE.Vector3();
const wrist = new THREE.Vector3(), pole = new THREE.Vector3(), target = new THREE.Vector3();
const side = new THREE.Vector3(), head = new THREE.Vector3(), left = new THREE.Vector3();
const turnQuat = new THREE.Quaternion();
const parent = new THREE.Quaternion(), rotation = new THREE.Quaternion(), basis = new THREE.Matrix4();
const angles = new THREE.Euler(0, 0, 0, 'YXZ');
const solver = new TwoBoneIKSolver(0.30 * SCALE, WRIST_OFFSET, { bendBackward: true });
const arm = { upperWorldQuaternion: new THREE.Quaternion(), lowerWorldQuaternion: new THREE.Quaternion(), kneeAngle: 0 };

// Both targets are authored from the current shoulder in world space.
function poseArm(upper, lower, hand, amount, palmWeight) {
    solver.solve(shoulder, wrist, pole, arm);
    upper.parent.getWorldQuaternion(parent).invert();
    upper.quaternion.slerp(parent.multiply(arm.upperWorldQuaternion), amount);
    // Elbows are hinges. Preserve a soft bend on extension and avoid folding
    // the forearm through the sleeve when the hand comes up to the jaw.
    const bend = clamp(arm.kneeAngle, 0.16, 2.53);
    lower.rotation.set(lower.rotation.x + (-bend - lower.rotation.x) * amount, 0, 0);
    // The glove extends along local -Y and its thumb faces +Z.
    left.copy(right).negate();
    rotation.setFromRotationMatrix(basis.makeBasis(left, back, vertical));
    lower.getWorldQuaternion(parent).invert();
    hand.quaternion.identity().slerp(parent.multiply(rotation), palmWeight * amount);
}

// +Y runs along the stave. Keep the same side of the stave up through steep aim.
function orient(mesh, dir, cant) {
    back.copy(dir).negate();
    right.crossVectors(up, back);
    if (right.lengthSq() < 1e-6) right.copy(side);
    right.normalize().applyAxisAngle(back, cant);
    vertical.crossVectors(back, right).normalize();
    mesh.quaternion.setFromRotationMatrix(basis.makeBasis(right, vertical, back));
}

export class YumiRig {
    constructor(scene, skeleton) {
        this.bones = skeleton.bones;
        this.bow = createYumi();
        this.arrow = createArrow();
        this.quiver = createQuiver();
        this.bones.spine.add(this.quiver);
        scene.add(this.bow, this.arrow);
        this.origin = new THREE.Vector3();
        this.direction = new THREE.Vector3(0, 0, -1);
        this.anchor = new THREE.Vector3();
        this.clock = this.eye = 0;
        this.hide();
    }

    hide() {
        if (this.bow.visible) {
            this.bones.handL.quaternion.identity();
            this.bones.handR.quaternion.identity();
        }
        this.bow.visible = this.arrow.visible = this.quiver.visible = false;
        this.ready = this.lift = this.raise = this.pull = this.recoil = this.tension = this.kick = 0;
        this.flight = this.drift = this.heave = 0;
        this.bashSeq = this.swingSeq = this.bump = 0;
    }

    release(power) {
        this.kick = 0.42 + power * 0.58;
        this.releaseLift = this.lift;
        this.recoil = FOLLOW;
        this.arrow.visible = false;
    }

    contact(seq, blocked) {
        if (seq === this.bashSeq) this.bump = blocked ? 1 : 0.55;
    }

    update(dt, yaw, axis, aimPoint, held, power, firstPerson, age = -1, seq = 0, pressed = held, physics = null) {
        const bones = this.bones;
        // Follow the same launch arc on the local body and the remote puppet.
        // Relative lateral travel rolls the ribs while the hat stays level.
        const airborne = physics?.grounded === false;
        const velocity = physics?.velocity;
        const lateral = airborne && velocity ? -velocity.x * Math.cos(yaw) + velocity.z * Math.sin(yaw) : 0;
        this.flight += ((airborne ? 1 : 0) - this.flight) * (1 - Math.exp(-dt * (airborne ? 20 : 14)));
        this.drift += (clamp(lateral / 16, -1, 1) - this.drift) * (1 - Math.exp(-dt * 12));
        this.heave += ((airborne ? clamp((velocity?.y || 0) / 21, -1, 1) : 0) - this.heave) * (1 - Math.exp(-dt * 18));
        this.clock += dt;
        this.eye += ((firstPerson ? 1 : 0) - this.eye) * (1 - Math.exp(-16 * dt));
        this.recoil = Math.max(0, this.recoil - dt);
        const time = FOLLOW - this.recoil;
        const follow = this.recoil > 0 ? this.kick * (1 - smoothstep(time, 0.10, FOLLOW)) : 0;
        const snap = follow * Math.sin(94 * time) * Math.exp(-22 * time);
        const lifting = held || this.recoil > 0.25;
        const lift = held ? 1 : lifting ? this.releaseLift : pressed ? 0.24 : 0;
        this.lift += clamp(lift - this.lift, -3.45 * dt, (airborne ? 7.4 : 4.5) * dt);
        const raise = this.raise = smoothstep(this.lift, 0, 1);
        const ready = pressed || lifting || this.lift > 0.58;
        this.ready = clamp(this.ready + (ready ? (airborne ? 9.6 : 6.4) : -5.2) * dt, 0, 1);
        // Push the grip away first, then pull through the back. Ease into the
        // last inch of draw. The hand stays loaded after the string is free.
        // Even a light shot needs a short pull before the fingers open.
        // Blend that tension into the normal draw without adding arrow power.
        const draw = power * (1 + 0.78 * power * (1 - power));
        const preload = held ? 0.25 * this.flight * raise : 0;
        const load = draw + preload * (1 - draw) * (1 - draw);
        this.pull += (load - this.pull) * (1 - Math.exp(-35 * dt));
        this.tension += (load - this.tension) * (1 - Math.exp(-(held ? 19 : 9) * dt));
        const pull = held ? this.pull : 0;
        const breath = Math.sin(this.clock * 2.25) * 0.012;
        const wind = smoothstep(age, 0, 63) * (1 - smoothstep(age, 63, 146));
        const drive = smoothstep(age, 43, bash.contact) * (1 - smoothstep(age, bash.contact + 30, bash.duration));
        const guard = smoothstep(age, 0, 96) * (1 - smoothstep(age, 218, bash.duration));
        this.bump *= Math.exp(-19 * dt);
        this.bashSeq = age >= 0 ? seq : 0;
        if (age >= 48 && age < bash.contact && seq !== this.swingSeq) {
            this.swingSeq = seq;
            globalThis.window?.audioManager?.playUnarmedSwing?.(bash.id, bones.farmL, bash.contact - age);
        }
        this.bow.visible = true;
        this.quiver.visible = !firstPerson;
        this.arrow.visible = held && raise > 0.68;
        this.bow.morphTargetInfluences[0] = pull - snap * 0.105;

        const offset = Math.atan2(axis.x, axis.z) - yaw;
        const turn = clamp(Math.atan2(Math.sin(offset), Math.cos(offset)), -1.15, 1.15);
        const pitch = Math.asin(clamp(axis.y, -1, 1));
        const loaded = Math.max(this.tension, follow);
        const flight = this.flight * raise;
        const bank = (0.085 - 0.17 * this.drift) * flight;
        const lean = (0.09 - 0.13 * this.heave) * flight;
        const twist = (0.64 + 0.49 * loaded) * raise + 0.86 * drive - 0.16 * wind
            - flight * (0.11 + 0.08 * this.heave + 0.13 * follow);
        const active = Math.max(raise, guard);
        // Solve against the pelvis each frame so running yaw cannot fold
        // the drawing elbow across the chest or wind up a stationary rig.
        bones.spine.parent.getWorldQuaternion(parent).invert();
        rotation.setFromEuler(angles.set(-pitch * 0.49 * raise + drive * 0.16 + lean, yaw + turn * raise, bank));
        rotation.multiply(turnQuat.setFromAxisAngle(up, -twist));
        bones.spine.quaternion.slerp(parent.multiply(rotation), active);
        rotation.setFromEuler(angles.set(-pitch * 0.32 * raise - 0.7 * lean, twist * 0.87, -0.8 * bank));
        bones.head.quaternion.slerp(rotation, active);
        bones.head.getWorldPosition(head);

        side.set(-Math.cos(yaw), 0, Math.sin(yaw));
        // Bring the whole bow onto the sight line. With a shoulder camera
        // a nearby target can be well off the parallel camera axis.
        if (held && aimPoint && head.distanceToSquared(aimPoint) > 0.25) {
            target.copy(head).addScaledVector(side, 0.36);
            sightDirection(target, target, aimPoint, power);
        } else target.copy(axis);
        front.set(Math.sin(yaw), -0.32 + 0.22 * drive, Math.cos(yaw)).normalize().lerp(target, raise).normalize();
        const cant = (-0.88 + this.eye * 0.28) * (1 - raise) + (0.09 - this.eye * 0.38) * raise
            - 0.48 * drive + 0.14 * wind + follow * 0.085 + breath
            - flight * (0.32 - 0.14 * this.eye + 0.16 * this.drift + 0.07 * this.heave);
        orient(this.bow, front, cant);
        bones.uarmL.getWorldPosition(shoulder);
        wrist.copy(shoulder).addScaledVector(front, 0.79 - 0.28 * wind)
            .addScaledVector(side, -0.37 + 0.23 * wind).addScaledVector(up, -0.68 + breath + 0.16 * wind);
        target.copy(head).addScaledVector(front, 1.65 + 0.36 * loaded - 0.055 * snap)
            .addScaledVector(side, 0.32 - this.eye * 0.12)
            .addScaledVector(up, -0.16 - this.eye * 0.22 - 0.18 * (1 - loaded) + breath + 0.035 * follow);
        // Give the drawing elbow room to fold when aiming overhead.
        // Keep the nock forward of the shoulder as the grip rises.
        const overhead = 0.38 * loaded * smoothstep(pitch, 0.40, 1.24);
        target.x += overhead * side.z;
        target.z -= overhead * side.x;
        wrist.lerp(target, raise);
        target.copy(head).addScaledVector(front, 2.01 - 0.32 * this.bump).addScaledVector(side, -0.15);
        target.y = head.y - 0.72;
        wrist.lerp(target, drive);
        pole.copy(side).multiplyScalar(-0.72).addScaledVector(up, -1);
        poseArm(bones.uarmL, bones.farmL, bones.handL, 1, 0.65 + 0.35 * raise);
        // The grip runs through the glove, not the wrist joint.
        bones.handL.localToWorld(grip.set(-0.018, -0.13, 0));
        this.bow.position.copy(grip);

        // Converge from the actual rest. The shaft passes beside the stave,
        // but its tail sits on the middle of the string at every draw length.
        const depth = brace(pull);
        const cantToRest = Math.atan2(REST_OFFSET, depth);
        this.direction.copy(front);
        for (let i = 0; i < 2; i++) {
            if (i) {
                sightDirection(this.direction, this.origin, aimPoint, power);
                this.direction.lerp(front, (1 - raise) ** 3).normalize();
                orient(this.bow, this.direction, cant);
            }
            this.arrow.quaternion.copy(this.bow.quaternion);
            this.bow.rotateY(cantToRest);
            target.set(REST_OFFSET, nockHeight, 0).applyQuaternion(this.bow.quaternion);
            this.origin.copy(grip).add(target);
            if (!aimPoint || !held || this.origin.distanceToSquared(aimPoint) <= 0.01) break;
        }
        const string = Math.hypot(depth, REST_OFFSET);
        this.arrow.position.copy(this.origin).addScaledVector(this.direction, ARROW_LENGTH - string);

        // Release the string at the jaw. Save the offset from the shoulder
        // so the elbow stays on its own side while the shoulders unwind.
        bones.uarmR.getWorldPosition(shoulder);
        if (held) {
            this.anchor.copy(this.origin).addScaledVector(this.direction, -string - 0.11)
                .addScaledVector(side, 0.055).sub(shoulder).applyAxisAngle(up, -yaw);
        }
        const trail = follow * smoothstep(time, 0, 0.115);
        target.copy(this.anchor).applyAxisAngle(up, yaw).add(shoulder)
            .addScaledVector(side, 0.19 * trail).addScaledVector(front, -0.095 * trail);
        const drawHand = Math.max(guard, smoothstep(this.ready, 0, 1));
        wrist.copy(head).addScaledVector(side, 0.59).addScaledVector(front, 0.58 - 0.28 * drive);
        wrist.y = head.y - 0.72 + 0.26 * guard;
        const grasp = smoothstep(raise, 0.14, 0.68);
        wrist.lerp(target, grasp);
        pole.copy(side).multiplyScalar(1.25).addScaledVector(front, -0.30);
        pole.y = -0.98 + raise * (0.83 + 0.19 * loaded) + 0.14 * flight * this.heave;
        poseArm(bones.uarmR, bones.farmR, bones.handR, drawHand, 0.72 * raise);
    }

    dispose() {
        disposeProp(this.bow);
        disposeProp(this.arrow);
        disposeProp(this.quiver);
    }
}
