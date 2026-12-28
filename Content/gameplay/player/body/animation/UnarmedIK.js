import * as THREE from 'three';
import { SCALE, WRIST_OFFSET } from '../skeleton/HumanoidDefinition.js';
import { TwoBoneIKSolver } from '../ik/TwoBoneIK.js';
import { STRIKES } from '../../../../network/Strikes.js';

// Work in character space. These targets follow the same yaw and contact
// heights as the referee without tracking or steering toward an opponent.
const arm = new TwoBoneIKSolver(0.30 * SCALE, WRIST_OFFSET, { bendBackward: true });
const leg = new TwoBoneIKSolver(0.42 * SCALE, 0.42 * SCALE);
const joint = new THREE.Vector3();
const point = new THREE.Vector3();
const pole = new THREE.Vector3();
const parent = new THREE.Quaternion();
const roll = new THREE.Quaternion();
const up = new THREE.Vector3(0, 1, 0);
const normal = new THREE.Vector3();
const slope = new THREE.Quaternion();
const local = new THREE.Quaternion();
const result = {
    upperWorldQuaternion: new THREE.Quaternion(),
    lowerWorldQuaternion: new THREE.Quaternion(),
    kneeAngle: 0
};

function solve(chain, upper, lower, weight) {
    chain.solve(joint, point, pole, result);
    local.copy(parent).invert().multiply(result.upperWorldQuaternion);
    upper.quaternion.slerp(local, weight);
    const hinge = Math.min(result.kneeAngle, chain === arm ? 2.53 : 2.44);
    lower.rotation.x += ((chain === arm ? -hinge : hinge) - lower.rotation.x) * weight;
}

function punch(b, pose, left, amount, elbow) {
    const upper = left ? b.uarmL : b.uarmR;
    const lower = left ? b.farmL : b.farmR;
    const s = left ? 1 : -1;
    const hook = left ? pose.hook : 0;
    const drive = left ? 0 : pose.drive;
    const height = left ? STRIKES.jab.height : STRIKES.cross.height;
    const reach = left ? STRIKES.jab.reach : STRIKES.cross.reach;
    const arc = left ? pose.arc * hook : 0;
    parent.multiplyQuaternions(b.pelvis.quaternion, b.spine.quaternion);
    joint.copy(upper.position).applyQuaternion(parent);
    joint.add(point.copy(b.spine.position).applyQuaternion(b.pelvis.quaternion)).add(b.pelvis.position);
    // The hook leads with the elbow, then the hand wraps around the
    // guard. Keep the straights tucked until the elbow opens.
    // Preserve the outgoing fist on a quick link. Only the current side
    // follows the weight-dependent elbow path into and out of the guard.
    const open = pose.move && left === (pose.move.side > 0) ? elbow : 0;
    point.set(s * (0.09 + 0.43 * (1 - amount) + 0.34 * open) + 1.33 * arc,
        height + (STRIKES.drive.height - height) * drive - 0.15 * (1 - amount),
        reach - 0.77 * (1 - amount) - 0.32 * hook - 0.36 * pose.bounce + 0.10 * drive);
    pole.set(s * (0.42 + 0.66 * hook + 0.40 * open), -1 + 0.59 * hook + 0.22 * open, -0.12);
    solve(arm, upper, lower, amount * pose.weight);
}

// Remote puppets have a replicated ground plane instead of a collision
// world. Replant the feet on that plane as the pelvis shifts and twists.
function plantFoot(b, left, weight, heel) {
    const upper = left ? b.thighL : b.thighR;
    const lower = left ? b.shinL : b.shinR;
    const boot = left ? b.footL : b.footR;
    const s = left ? 1 : -1;
    const x = s * 0.44, z = left ? 0.79 : -0.62;
    const ground = -(normal.x * x + normal.z * z) / Math.max(normal.y, 0.65);
    point.set(x, 0.09 * SCALE + ground + 0.17 * heel, z);
    joint.copy(upper.position).applyQuaternion(parent).add(b.pelvis.position);
    pole.set(0.24 * s, 0, 1);
    solve(leg, upper, lower, weight);
    local.copy(result.lowerWorldQuaternion).invert().multiply(slope);
    pole.set(1, 0, 0);
    local.multiply(roll.setFromAxisAngle(pole, 0.39 * heel));
    boot.quaternion.slerp(local, weight);
}

export function settleUnarmedPose(a, phys) {
    const p = a.unarmed, b = a.skeleton.bones;
    const elbow = a.dynamics.transfer.elbow;
    if (p.left > 0.01) punch(b, p, true, p.left, elbow);
    if (p.right > 0.01) punch(b, p, false, p.right, elbow);
    if (a.player?.isRemotePlayer && p.plant > 0.01 && phys.grounded) {
        const n = phys.groundNormal;
        const sin = Math.sin(phys.yaw), cos = Math.cos(phys.yaw);
        normal.set(n.x * cos - n.z * sin, n.y, n.x * sin + n.z * cos);
        slope.setFromUnitVectors(up, normal);
        parent.copy(b.pelvis.quaternion);
        plantFoot(b, true, p.plant, 0);
        if (p.leg < 0.99) plantFoot(b, false, p.plant * (1 - p.leg), p.heel);
    }
    if (p.sweepLeg > 0.01) {
        parent.copy(b.pelvis.quaternion);
        joint.copy(b.thighR.position).applyQuaternion(parent).add(b.pelvis.position);
        // Fold the knee first. Blending straight into a fully extended
        // kick would drag the toe through the ground during the windup.
        point.set(-0.66 + 0.52 * p.sweep - 1.62 * p.arc,
            STRIKES.sweep.height + 0.12 * Math.abs(p.arc),
            -0.20 + 2.31 * p.sweep - 0.84 * Math.abs(p.arc));
        pole.set(-0.72, 1, 0.18);
        solve(leg, b.thighR, b.shinR, p.sweepLeg * p.weight);
    }
}
