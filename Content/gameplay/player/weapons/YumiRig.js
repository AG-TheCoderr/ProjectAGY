import * as THREE from 'three';
import { TwoBoneIKSolver } from '../body/ik/TwoBoneIK.js';
import { SCALE, WRIST_OFFSET } from '../body/skeleton/HumanoidDefinition.js';
import { createYumi, createQuiver, createArrow, brace, nockHeight, ARROW_LENGTH, disposeProp } from './YumiModel.js';

const up = new THREE.Vector3(0, 1, 0);
const right = new THREE.Vector3(),
    front = new THREE.Vector3(),
    vertical = new THREE.Vector3();
const back = new THREE.Vector3(),
    shoulder = new THREE.Vector3(),
    grip = new THREE.Vector3();
const wrist = new THREE.Vector3(),
    pole = new THREE.Vector3(),
    nock = new THREE.Vector3();
const parent = new THREE.Quaternion(),
    basis = new THREE.Matrix4();
const solver = new TwoBoneIKSolver(0.3 * SCALE, WRIST_OFFSET, { bendBackward: true });
const arm = { upperWorldQuaternion: new THREE.Quaternion(), lowerWorldQuaternion: new THREE.Quaternion() };

function poseArm(upper, lower, hand, point, elbow, amount) {
    upper.getWorldPosition(shoulder);
    solver.solve(shoulder, point, elbow, arm);
    upper.parent.getWorldQuaternion(parent).invert();
    upper.quaternion.slerp(parent.multiply(arm.upperWorldQuaternion), amount);
    parent.copy(arm.upperWorldQuaternion).invert();
    lower.quaternion.slerp(parent.multiply(arm.lowerWorldQuaternion), amount);
    hand.quaternion.identity();
    upper.updateMatrix();
    lower.updateMatrix();
    hand.updateMatrix();
}

// +Y runs along the stave. The arrow leaves along local -Z.
function orient(mesh, dir, cant) {
    back.copy(dir).negate();
    right.crossVectors(up, back).normalize();
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    right.applyAxisAngle(back, cant);
    vertical.crossVectors(back, right);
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
        this.clock = 0;
        this.hide();
    }

    hide() {
        this.bow.visible = this.arrow.visible = this.quiver.visible = false;
        this.raise = this.pull = this.recoil = this.tension = 0;
    }

    release(power) {
        this.kick = 0.42 + power * 0.58;
        this.recoil = 0.34;
        this.arrow.visible = false;
    }

    update(dt, yaw, axis, aimPoint, held, power, firstPerson, dodge = 0) {
        const bones = this.bones;
        this.clock += dt;
        this.recoil = Math.max(0, this.recoil - dt);
        const time = 0.34 - this.recoil;
        const follow = this.recoil > 0 ? this.kick * Math.exp(-10 * time) : 0;
        const snap = follow * Math.sin(83 * time);
        const raising = held || this.recoil > 0.21;
        this.raise += ((raising ? 1 : 0) - this.raise) * (1 - Math.exp(-(raising ? 16 : 8) * dt));
        // The string snaps forward immediately. The shoulders and fingers
        // keep their load for a few frames before settling back into guard.
        this.pull += (power - this.pull) * (1 - Math.exp(-28 * dt));
        this.tension += (power - this.tension) * (1 - Math.exp(-(held ? 23 : 9) * dt));
        const raise = this.raise,
            pull = held ? this.pull : 0;
        const lean = Math.sin(this.clock * 2.25) * 0.012;
        this.bow.visible = true;
        this.quiver.visible = !firstPerson;
        this.arrow.visible = held && raise > 0.1;
        this.bow.morphTargetInfluences[0] = pull + snap * 0.07;
        const angle = Math.atan2(axis.x, axis.z) - yaw;
        const twist =
            (THREE.MathUtils.clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -0.82, 0.82) -
                0.52 -
                0.33 * this.tension -
                follow * 0.23) *
            raise;
        bones.spine.rotateY(twist);
        bones.spine.rotateX(-0.36 * dodge - 0.1 * axis.y * raise);
        bones.head?.rotateY(raise * (0.42 + 0.32 * this.tension));
        bones.spine.updateMatrix();
        bones.head?.updateMatrix();

        front.set(Math.sin(yaw), -0.24, Math.cos(yaw)).lerp(axis, raise).normalize();
        const cant =
            (firstPerson ? 0.43 : -0.91) * (1 - raise) + (firstPerson ? 0.31 : -0.33) * raise + follow * 0.08 + lean;
        orient(this.bow, front, cant);
        bones.uarmL.getWorldPosition(shoulder);
        // Reach with the left palm, keeping a slight bend at full extension.
        wrist
            .copy(shoulder)
            .addScaledVector(front, 0.89 + (firstPerson ? 0.56 : 0.46) * raise)
            .addScaledVector(right, -0.31 + (firstPerson ? 0.42 : 0.93) * raise)
            .addScaledVector(vertical, -0.84 + (firstPerson ? 0.61 : 0.76) * raise + lean - 0.22 * dodge);
        pole.copy(right).multiplyScalar(-0.56).addScaledVector(up, -1);
        poseArm(bones.uarmL, bones.farmL, bones.handL, wrist, pole, 1);
        bones.handL.getWorldPosition(grip);
        grip.addScaledVector(front, 0.115);
        this.bow.position.copy(grip);

        // Converge the actual arrow rest with the picked point (3P shoulder parallax).
        // Remote puppets already receive the final world axis.
        this.direction.copy(front);
        for (let i = 0; i < 2; i++) {
            this.origin.copy(grip).addScaledVector(vertical, nockHeight).addScaledVector(right, 0.076);
            if (aimPoint && held && this.origin.distanceToSquared(aimPoint) > 0.01) {
                this.direction.subVectors(aimPoint, this.origin).normalize();
                // Blend from the carried angle while the elbow is still rising.
                this.direction.lerp(front, (1 - raise) ** 3).normalize();
                orient(this.bow, this.direction, cant);
            }
        }
        this.arrow.position.copy(this.origin).addScaledVector(this.direction, ARROW_LENGTH - brace(pull));
        this.arrow.quaternion.copy(this.bow.quaternion);
        const reach = held ? brace(pull) : brace(this.tension + follow * 0.23);
        nock.copy(this.origin).addScaledVector(this.direction, -reach).addScaledVector(right, 0.055);
        pole.copy(right)
            .multiplyScalar(1.3)
            .addScaledVector(front, -0.7 * raise);
        pole.y = -0.72 + raise * (0.54 + 0.24 * this.tension);
        poseArm(bones.uarmR, bones.farmR, bones.handR, nock, pole, raise);
    }

    dispose() {
        disposeProp(this.bow);
        disposeProp(this.arrow);
        disposeProp(this.quiver);
    }
}
