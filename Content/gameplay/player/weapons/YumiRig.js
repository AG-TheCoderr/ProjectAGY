import * as THREE from 'three';
import { sightDirection } from '../../../network/Archery.js';
import { ActionTrail } from '../body/animation/CombatFlow.js';
import { STRIKES } from '../../../network/Strikes.js';
import { TwoBoneIKSolver } from '../body/ik/TwoBoneIK.js';
import { SCALE, WRIST_OFFSET } from '../body/skeleton/HumanoidDefinition.js';
import { createYumi, createQuiver, createArrow, brace, nockHeight, ARROW_LENGTH, disposeProp } from './YumiModel.js';

const { clamp, smoothstep } = THREE.MathUtils;
const REST_OFFSET = 0.088;
const FOLLOW = 0.36;
const up = new THREE.Vector3(0, 1, 0);
const line = new THREE.Vector3();
const right = new THREE.Vector3(), front = new THREE.Vector3(), vertical = new THREE.Vector3();
const back = new THREE.Vector3(), shoulder = new THREE.Vector3(), grip = new THREE.Vector3();
const wrist = new THREE.Vector3(), pole = new THREE.Vector3(), target = new THREE.Vector3();
const side = new THREE.Vector3(), head = new THREE.Vector3(), left = new THREE.Vector3();
const turnQuat = new THREE.Quaternion();
const parent = new THREE.Quaternion(), rotation = new THREE.Quaternion(), basis = new THREE.Matrix4();
const angles = new THREE.Euler(0, 0, 0, 'YXZ');
const solver = new TwoBoneIKSolver(0.30 * SCALE, WRIST_OFFSET, { bendBackward: true });
const arm = { upperWorldQuaternion: new THREE.Quaternion(), lowerWorldQuaternion: new THREE.Quaternion(), kneeAngle: 0 };

const pulse = (age, start, peak, fall, end) =>
    smoothstep(age, start, peak) * (1 - smoothstep(age, fall, end));

// Sample before the gait pass. The same values then drive the hand targets
// after the camera and the foot solver have finished. All distances are
// in game units and the contact clock comes from the shared move table.
class YumiStroke {
    constructor() { this.clear(); }

    clear() {
        this.weight = this.wind = this.drive = this.turn = this.sweep = 0;
        this.hook = this.chop = this.stance = this.across = this.catch = 0;
        this.hip = this.brace = this.plant = this.drop = this.shiftX = this.shiftZ = 0;
    }

    sample(move, age, dt, physics) {
        if (!move && this.weight < 0.001) {
            if (this.weight) this.clear();
            return;
        }
        const returning = move === STRIKES.bow_sweep;
        const at = move?.contact || 0, end = move?.duration || 0;
        const t = move ? age : -1;
        // The foot takes weight before the hips rotate. The stave trails the
        // shoulder through contact and continues past it on the return.
        const w = move ? pulse(t, 0, returning ? 48 : at * 0.43, at + 50, end - 18) : 0;
        const wind = move ? pulse(t, 0, at * 0.33, at * 0.37, at * 0.97) : 0;
        const drive = move ? pulse(t, at * 0.37, at + 8, at + 27, end - 48) : 0;
        // The grip passes through the contact line while the stave still
        // has angular speed. Lead the joint smoothing by about one frame.
        const arc = w * (2 * smoothstep(t, at - (returning ? 91 : 73), at + (returning ? 73 : 55)) - 1);
        const turn = returning ? pulse(t, at - 80, at + 72, at + 86, end - 32) : 0;
        const plant = move ? pulse(t, 0, at * 0.31, at * 0.40, at * 0.94) : 0;
        const pivot = move ? pulse(t, at * 0.21, at * 0.88, at + 34, end - 80) : 0;
        const settle = move ? pulse(t, at + 22, at + 91, at + 98, end - 10) : 0;
        // Keep the previous grip and shoulder angle at the link. Blend
        // directly into the high chamber, skipping an idle frame.
        const blend = returning ? smoothstep(t, 0, 82) : 1;
        const catchUp = 1 - Math.exp(-dt * (move ? 61 * blend : 22));
        // Retain the outgoing pose across a link or an interrupted swing.
        this.weight += (w - this.weight) * catchUp;
        this.wind += (wind - this.wind) * catchUp;
        this.drive += (drive - this.drive) * catchUp;
        this.turn += (turn - this.turn) * catchUp;
        this.across += (arc - this.across) * catchUp;
        this.catch += (settle - this.catch) * (1 - Math.exp(-dt * 27));
        this.sweep += ((returning ? w : 0) - this.sweep) * catchUp;
        this.hook += ((move === STRIKES.bow_hook ? w : 0) - this.hook) * catchUp;
        this.chop += ((move === STRIKES.bow_drive ? w : 0) - this.chop) * catchUp;
        this.hip += ((returning ? 0.56 * pivot - 0.46 * wind : 0.29 * wind - 0.46 * pivot) - this.hip) * catchUp;
        const v = physics?.velocity;
        const gait = v ? 1 - 0.75 * smoothstep(v.x * v.x + v.z * v.z, 4, 180) : 1;
        this.brace = gait * this.weight;
        this.plant += (gait * plant - this.plant) * catchUp;
        this.drop = 0.10 * this.brace + 0.23 * this.wind + 0.09 * this.turn + 0.12 * this.catch;
        this.shiftX = -0.22 * this.wind + 0.24 * this.drive - 0.45 * this.turn +
            this.hook * (0.24 * this.wind - 0.24 * this.drive);
        this.shiftZ = (0.34 + 0.12 * this.chop) * this.drive - 0.17 * this.wind - 0.10 * this.catch;
    }

    apply(name, v) {
        const brace = this.brace + this.stance * 0.46, step = this.plant;
        switch (name) {
            case 'pelvis':
                v[0] += 0.09 * this.wind + 0.06 * this.drive;
                v[1] += this.hip + 0.23 * this.stance - 0.18 * this.hook * this.drive;
                v[2] -= 0.54 * this.shiftX;
                break;
            case 'thighL':
                v[0] -= 0.46 * brace + 0.39 * step + 0.12 * this.catch;
                v[1] -= this.hip * 0.46;
                v[2] += 0.14 * brace;
                break;
            case 'thighR':
                v[0] -= 0.07 * brace + 0.23 * step + 0.31 * this.turn;
                v[1] -= this.hip * 0.74;
                v[2] -= 0.16 * brace;
                break;
            case 'shinL': v[0] += 0.51 * brace + 0.38 * step + 0.16 * this.catch; break;
            case 'shinR': v[0] += 0.38 * brace + 0.22 * step + 0.39 * this.turn; break;
            case 'footL': v[0] -= 0.12 * brace; break;
            case 'footR': v[0] -= 0.19 * brace - 0.23 * this.drive; break;
        }
    }
}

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
        this.stroke = new YumiStroke();
        this.arc = new ActionTrail(scene);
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
        this.flight = this.drift = this.heave = this.strafe = 0;
        this.bashSeq = this.swingSeq = this.bump = this.resistance = 0;
        this.stroke.clear();
        this.move = null;
        this.arc.hide();
    }

    release(power) {
        this.kick = 0.42 + power * 0.58;
        this.releaseLift = this.lift;
        this.recoil = FOLLOW;
        this.arrow.visible = false;
    }

    get releasePulse() {
        return this.recoil > 0 ? this.kick * (1 - smoothstep(FOLLOW - this.recoil, 0.018, 0.165)) : 0;
    }

    stage(move, age, seq, dt, physics) {
        this.move = move;
        this.stroke.sample(move, age, dt, physics);
        const v = physics?.velocity;
        const plant = v ? 1 - smoothstep(v.x * v.x + v.z * v.z, 4, 126) : 1;
        this.stroke.stance = physics?.grounded ? this.raise * plant * (0.38 + 0.62 * this.tension) : 0;
        this.bashSeq = move ? seq : 0;
        if (move && seq !== this.swingSeq && age >= move.contact - 92 && age < move.contact) {
            this.swingSeq = seq;
            globalThis.window?.audioManager?.playUnarmedSwing?.(move.id, this.bones.farmL, move.contact - age);
        }
    }

    contact(seq, blocked) {
        if (seq === this.bashSeq) this.resistance = blocked ? 1 : 0.55;
    }

    update(dt, yaw, axis, aimPoint, held, power, firstPerson, age = -1, seq = 0, pressed = held, physics = null) {
        const bones = this.bones;
        // Follow the same launch arc on the local body and the remote puppet.
        // Relative lateral travel rolls the ribs while the hat stays level.
        const airborne = physics?.grounded === false;
        const velocity = physics?.velocity;
        const lateral = velocity ? -velocity.x * Math.cos(yaw) + velocity.z * Math.sin(yaw) : 0;
        this.flight += ((airborne ? 1 : 0) - this.flight) * (1 - Math.exp(-dt * (airborne ? 20 : 14)));
        this.strafe += ((airborne ? 0 : clamp(lateral / 12, -1, 1)) - this.strafe) * (1 - Math.exp(-14 * dt));
        this.drift += ((airborne ? clamp(lateral / 16, -1, 1) : 0) - this.drift) * (1 - Math.exp(-dt * 12));
        this.heave += ((airborne ? clamp((velocity?.y || 0) / 21, -1, 1) : 0) - this.heave) * (1 - Math.exp(-dt * 18));
        this.clock += dt;
        this.eye += ((firstPerson ? 1 : 0) - this.eye) * (1 - Math.exp(-16 * dt));
        this.recoil = Math.max(0, this.recoil - dt);
        const time = FOLLOW - this.recoil;
        const follow = this.recoil > 0 ? this.kick * (1 - smoothstep(time, 0.10, FOLLOW)) : 0;
        const snap = follow * Math.sin(94 * time) * Math.exp(-22 * time);
        // Unload the ribs first. The drawing elbow keeps travelling past
        // the jaw as the grip rolls out, then settles with the wrist.
        const loose = follow * smoothstep(time, 0, 0.082);
        const rollOut = loose * (1 - this.eye * 0.62) * (0.69 + 0.31 * this.kick);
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
        const preload = held ? (0.12 + 0.13 * this.flight) * raise : 0;
        const load = draw + preload * (1 - draw) * (1 - draw);
        this.pull += (load - this.pull) * (1 - Math.exp(-35 * dt));
        this.tension += (load - this.tension) * (1 - Math.exp(-(held ? 19 : 9) * dt));
        const pull = held ? this.pull : 0;
        const breath = Math.sin(this.clock * 2.25) * 0.012;
        const { wind, drive, turn: sweep, weight: guard, hook, chop } = this.stroke;
        const reverse = this.stroke.sweep;
        this.bump += (this.resistance - this.bump) * (1 - Math.exp(-dt * 58));
        this.resistance *= Math.exp(-dt * 18);
        const across = this.stroke.across * (1 - 0.78 * this.bump);
        const catchStep = this.stroke.catch;
        this.bow.visible = true;
        this.quiver.visible = !firstPerson;
        this.arrow.visible = held && raise > 0.68;
        this.bow.morphTargetInfluences[0] = pull - snap * 0.105;

        const offset = Math.atan2(axis.x, axis.z) - yaw;
        const turn = clamp(Math.atan2(Math.sin(offset), Math.cos(offset)), -1.15, 1.15);
        const pitch = Math.asin(clamp(axis.y, -1, 1));
        const loaded = Math.max(this.tension, follow);
        const flight = this.flight * raise;
        const bank = (0.085 - 0.17 * this.drift) * flight - 0.11 * this.strafe * raise
            + 0.16 * hook * (wind - drive) - 0.12 * rollOut;
        const coil = hook * (0.41 * wind - 0.24 * drive);
        const lean = (0.09 - 0.13 * this.heave) * flight;
        const twist = (0.64 + 0.49 * loaded) * raise + 0.84 * drive - 0.37 * wind
            + reverse * (0.97 * wind - 0.26 * drive) - 1.09 * sweep + 0.13 * across - 0.29 * this.bump - coil - 0.29 * loose
            - flight * (0.11 + 0.08 * this.heave + 0.13 * follow);
        const active = Math.max(raise, guard);
        // Solve against the pelvis each frame so running yaw cannot fold
        // the drawing elbow across the chest or wind up a stationary rig.
        bones.spine.parent.getWorldQuaternion(parent).invert();
        rotation.setFromEuler(angles.set(-pitch * 0.49 * raise + drive * 0.21 + 0.17 * wind + lean + chop * (0.17 * drive - 0.26 * wind) - loose * 0.085, yaw + turn * raise, bank + 0.16 * sweep - 0.095 * drive));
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
        // Keep hand travel relative to the fighter. Rotate the stave
        // independently so the return crosses from the far shoulder.
        line.set(Math.sin(yaw), 0, Math.cos(yaw));
        const sweepTurn = reverse * (0.61 * drive + 0.55 * across - 0.15 * wind);
        front.applyAxisAngle(up, (0.19 * wind + 0.14 * drive - 0.24 * across +
            sweepTurn + 0.48 * coil) * (1 - raise));
        const cant = (-0.88 + this.eye * 0.28) * (1 - raise) + (0.09 - this.eye * 0.38) * raise
            - 0.43 * drive + 0.27 * wind - 0.41 * reverse + 0.29 * sweep
            - 0.24 * across + 0.15 * this.bump + 0.40 * rollOut + breath + 0.19 * this.strafe * raise
            + hook * (-0.50 + 0.35 * drive) + chop * (0.76 * wind - 0.34 * drive)
            - flight * (0.32 - 0.14 * this.eye + 0.16 * this.drift + 0.07 * this.heave);
        orient(this.bow, front, cant);
        bones.uarmL.getWorldPosition(shoulder);
        wrist.copy(shoulder).addScaledVector(front, 0.79 - 0.28 * wind)
            .addScaledVector(side, -0.37 + 0.23 * wind).addScaledVector(up, -0.68 + breath + 0.16 * wind);
        target.copy(head).addScaledVector(front, 1.65 + 0.36 * loaded - 0.081 * snap + 0.08 * loose)
            .addScaledVector(side, 0.32 - this.eye * 0.12 - rollOut * 0.32)
            .addScaledVector(up, -0.16 - this.eye * 0.22 - 0.18 * (1 - loaded) + breath + 0.035 * follow);
        // Give the drawing elbow room to fold when aiming overhead.
        // Keep the nock forward of the shoulder as the grip rises.
        const overhead = 0.38 * loaded * smoothstep(pitch, 0.40, 1.24);
        target.x += overhead * side.z;
        target.z -= overhead * side.x;
        wrist.lerp(target, raise);
        if (guard > 0) {
            // Load beside the hip, then punch up through the ribs. A
            // running chop starts above the shoulder. The second press
            // lifts across the chest and cuts back with the upper limb.
            const lateralHit = -0.11 - 0.64 * reverse + across * (0.50 + 0.46 * hook - 1.33 * reverse);
            const rise = across * (0.43 - 0.39 * hook - 1.09 * chop - 0.65 * reverse);
            const distance = 2.02 - 0.57 * this.bump - 0.26 * catchStep;
            target.copy(head).addScaledVector(line, distance).addScaledVector(side, lateralHit);
            target.y = head.y - 0.61 + 0.09 * reverse + rise - 0.20 * this.eye;
            wrist.addScaledVector(side, (0.11 - 0.19 * hook + 0.91 * reverse) * wind);
            wrist.addScaledVector(line, (0.08 + 0.73 * reverse) * wind);
            wrist.y += (chop * 1.48 + hook * 0.64 + reverse * 1.21 - 0.32) * wind;
            wrist.lerp(target, drive);
        }
        pole.copy(side).multiplyScalar(-0.72 - 0.59 * hook - 0.29 * reverse).addScaledVector(up, -1 + 0.45 * chop);
        poseArm(bones.uarmL, bones.farmL, bones.handL, 1, 0.65 + 0.35 * Math.max(raise, guard));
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
        this.arc.bow(this.bow, this.move, age, seq, this.eye);
        const string = Math.hypot(depth, REST_OFFSET);
        this.arrow.position.copy(this.origin).addScaledVector(this.direction, ARROW_LENGTH - string);

        // Release the string at the jaw. Save the offset from the shoulder
        // so the elbow stays on its own side while the shoulders unwind.
        bones.uarmR.getWorldPosition(shoulder);
        if (held) {
            this.anchor.copy(this.origin).addScaledVector(this.direction, -string - 0.11)
                .addScaledVector(side, 0.055).sub(shoulder).applyAxisAngle(up, -yaw);
        }
        target.copy(this.anchor).applyAxisAngle(up, yaw).add(shoulder)
            .addScaledVector(side, 0.38 * loose).addScaledVector(front, -0.37 * loose)
            .addScaledVector(up, (0.10 - 0.19 * flight) * loose);
        const drawHand = Math.max(guard, smoothstep(this.ready, 0, 1));
        wrist.copy(head).addScaledVector(side, 0.59).addScaledVector(front, 0.58 - 0.28 * drive);
        wrist.y = head.y - 0.72 + 0.26 * guard;
        // The free elbow checks the rotation while the glove covers
        // the jaw, then reaches out to balance the end of the sweep.
        wrist.addScaledVector(side, 0.28 * drive - 0.25 * wind + 0.31 * catchStep)
            .addScaledVector(line, 0.31 * wind - 0.32 * drive + 0.72 * sweep);
        wrist.y += 0.18 * wind - 0.13 * drive - 0.18 * sweep - 0.25 * catchStep;
        const grasp = smoothstep(raise, 0.14, 0.68);
        wrist.lerp(target, grasp);
        pole.copy(side).multiplyScalar(1.25).addScaledVector(front, -0.30);
        pole.y = -0.98 + raise * (0.83 + 0.19 * loaded) + 0.14 * flight * this.heave;
        poseArm(bones.uarmR, bones.farmR, bones.handR, drawHand, 0.72 * raise);
    }

    dispose() {
        this.arc.dispose();
        disposeProp(this.bow);
        disposeProp(this.arrow);
        disposeProp(this.quiver);
    }
}
