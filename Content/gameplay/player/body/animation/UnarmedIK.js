import * as THREE from 'three';
import { STRIKES, heelPull, roundKick } from '../../../../network/Strikes.js';
import { SCALE, WRIST_OFFSET } from '../skeleton/HumanoidDefinition.js';
import { TwoBoneIKSolver } from '../ik/TwoBoneIK.js';

// Work in character space. These targets follow the same yaw and contact
// heights as the referee. Body-space adjustments never steer the controller.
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

// Ease into full extension. At the exact reach limit the derivative of
// the cosine rule is infinite, so the elbow can otherwise pop straight in
// a single sample. Keep the pinned support leg on its exact terrain target.
function softenReach(chain) {
    const distance = joint.distanceTo(point);
    const margin = chain.totalLength * 0.10;
    const start = chain.totalLength - margin - 0.007;
    if (distance > start) {
        const reach = start + margin * (1 - Math.exp((start - distance) / margin));
        point.lerp(joint, 1 - reach / distance);
    }
}

// Leave room in front of the joint as the arm folds or the leg
// chambers. This keeps the bend plane away from a singularity.
function keepForward(minimum) {
    const clearance = point.z - joint.z - minimum;
    if (clearance < 0.25) point.z = joint.z + minimum + 0.25 * Math.exp(4 * clearance - 1);
}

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
    const limb = left ? pose.lead : pose.rear;
    const m = limb.move;
    if (!m || m.kick) return;
    const backfist = m.form === 'backfist';
    const hook = m.form === 'hook' || backfist;
    const up = m.form === 'uppercut' || m.form === 'shovel';
    const down = m.form === 'hammer' || m.form === 'overhand';
    const arc = hook ? limb.arc * amount : 0;
    parent.multiplyQuaternions(b.pelvis.quaternion, b.spine.quaternion);
    joint.copy(upper.position).applyQuaternion(parent);
    joint.add(point.copy(b.spine.position).applyQuaternion(b.pelvis.quaternion)).add(b.pelvis.position);
    // The hook leads with the elbow, then the hand wraps around the
    // guard. Keep the straights tucked until the elbow opens.
    // Preserve the outgoing fist on a quick link. Only the current side
    // follows the weight-dependent elbow path into and out of the guard.
    const open = pose.move && left === (pose.move.side > 0) ? elbow : 0;
    // A hook thrown above a lower opponent cuts diagonally down.
    // Keep it level when the fighters are on the same ground.
    const drop = m.form === 'hook' ? THREE.MathUtils.smoothstep(limb.dive, 0.15, 1.25) : 0;
    const lift = up ? -0.94 : down ? 0.98 : 0.84 * drop;
    const flare = m.form === 'shovel' ? 0.72 : m.form === 'overhand' ? 0.53 : 0;
    point.set(s * (0.09 + 0.43 * (1 - amount) + 0.34 * open + flare * limb.rise) +
            (backfist ? 1.20 : 1.44) * arc + limb.aim * amount,
        m.height - limb.dive + lift * limb.rise - 0.15 * (1 - amount),
        m.reach - (hook || down ? 1.58 : 1.30) * (1 - amount) - 0.36 * pose.bounce - limb.shorten - 0.24 * Math.abs(arc));
    // A short inside hook can put the target behind its own shoulder.
    // Keep the wrist in front of the chest and rotate the bend plane with
    // it. The elbow stays outside and below the fist even on the return.
    keepForward(0.43);
    const flareOut = (backfist ? 0.44 : hook ? 0.98 : down ? 0.76 : up ? 0.29 : 0.43) + 0.30 * open;
    const below = m.form === 'hook' ? 0.68 : down ? 0.53 : 1;
    pole.set(s * flareOut, -below, 0);
    softenReach(arm);
    solve(arm, upper, lower, amount * pose.weight);
}

// Bring the knee up before opening the lower leg. Round and crescent
// kicks orbit the supporting foot. A push drives the heel straight out.
function kick(b, pose, limb, s) {
    const m = limb.move;
    if (!m?.kick || m.form === 'knee') return;
    const upper = s > 0 ? b.thighL : b.thighR;
    const lower = s > 0 ? b.shinL : b.shinR;
    parent.copy(b.pelvis.quaternion);
    joint.copy(upper.position).applyQuaternion(parent).add(b.pelvis.position);
    const hit = limb.boot;
    const side = m.form === 'side', cut = m.form === 'cut';
    const crescent = m.form === 'crescent', heel = m.form === 'heel';
    const round = roundKick(m.form);
    const hook = heelPull(m.form);
    const arc = round ? limb.arc * hit : 0;
    const chamber = side ? 1.17 : round ? 0.96 : 0.46;
    // Bring the ankle underneath the raised knee before the heel fires.
    const fold = m.launch ? 0.60 : round ? 0.37 : m === STRIKES.front_snap ? 0.55 : 0.16;
    const rise = heel ? 0.99 * limb.rise : hook ? 0.30 * limb.rise : crescent ? -0.40 * Math.abs(arc) : cut ? 0.12 * Math.abs(arc) : 0;
    // Lead the axe kick with a raised heel, then drive it down.
    const height = m.height - limb.dive + rise;
    const reach = m.reach - limb.shorten - 0.35 * pose.bounce;
    point.set(s * (chamber * (1 - hit) + 0.14 * hit) + (crescent ? -1.36 : hook ? 1.89 : 1.70) * arc + limb.aim * hit,
        ((cut ? 0.88 : side ? 1.74 : heel ? 2.16 : 1.31) + fold) * (1 - hit) + height * hit,
        (joint.z + (s > 0 ? 0.69 : 0.43)) * (1 - hit) + reach * hit - 0.68 * Math.abs(arc));
    // The knee leads as the hip folds, then turns out for the roundhouse.
    keepForward(0.40);
    pole.set(s * (side ? 1.28 : round ? 1.11 : 0.22), side ? 0.90 - 0.62 * hit : 1, (joint.y - point.y) / (point.z - joint.z));
    softenReach(leg);
    // Drive through the target with a soft knee. Short-range tracking
    // steers the chamber, but must not fold the shin back at impact.
    const extension = THREE.MathUtils.smoothstep(hit, 0.63, 1);
    if (extension) {
        const length = leg.totalLength * (hook ? 0.964 : 0.985);
        const dx = point.x - joint.x, dy = point.y - joint.y;
        const forward = Math.sqrt(Math.max(0, length * length - dx * dx - dy * dy));
        point.z += Math.max(0, joint.z + forward - point.z) * extension;
    }
    solve(leg, upper, lower, limb.lift * pose.weight);
}

// Remote puppets have a replicated ground plane instead of a collision
// world. Replant the feet on that plane as the pelvis shifts and twists.
function plantFoot(b, left, weight, heel, pivot, spin) {
    const upper = left ? b.thighL : b.thighR;
    const lower = left ? b.shinL : b.shinR;
    const boot = left ? b.footL : b.footR;
    const s = left ? 1 : -1;
    const x = s * 0.44, z = left ? 0.79 : -0.62;
    const ground = -(normal.x * x + normal.z * z) / Math.max(normal.y, 0.65);
    point.set(x, 0.09 * SCALE + ground + 0.17 * heel, z);
    joint.copy(upper.position).applyQuaternion(parent).add(b.pelvis.position);
    pole.set(0.24 * s, 0, 1);
    if (spin) pole.applyAxisAngle(up, spin);
    solve(leg, upper, lower, weight);
    local.copy(result.lowerWorldQuaternion).invert().multiply(slope);
    local.multiply(roll.setFromAxisAngle(up, pivot + spin));
    pole.set(1, 0, 0);
    local.multiply(roll.setFromAxisAngle(pole, 0.39 * heel));
    boot.quaternion.slerp(local, weight);
}

export function settleUnarmedPose(a, phys, dt) {
    const p = a.unarmed, b = a.skeleton.bones;
    const elbow = a.dynamics.transfer.elbow;
    if (p.enabled) p.blend.torso(b, p, dt);
    else p.blend.reset();
    if (p.left > 0.01) punch(b, p, true, p.left, elbow);
    if (p.right > 0.01) punch(b, p, false, p.right, elbow);
    if (p.lead.lift > 0.01) kick(b, p, p.lead, 1);
    if (p.rear.lift > 0.01) kick(b, p, p.rear, -1);
    // Apply both local and replicated terrain constraints last so a
    // planted foot never inherits lag from the raised leg.
    if (p.enabled) p.blend.limbs(b, p, dt);
    // Do not feed a full turn back into the joint springs. The supporting
    // foot gets its terrain constraint after this rotation on both rigs.
    if (p.spin) b.pelvis.quaternion.premultiply(roll.setFromAxisAngle(up, p.spin));
    if (a.player?.isRemotePlayer && p.plant > 0.01 && phys.grounded) {
        const n = phys.groundNormal;
        const sin = Math.sin(phys.yaw), cos = Math.cos(phys.yaw);
        normal.set(n.x * cos - n.z * sin, n.y, n.x * sin + n.z * cos);
        slope.setFromUnitVectors(up, normal);
        parent.copy(b.pelvis.quaternion);
        plantFoot(b, true, p.plant * p.lead.pin, 0, Math.max(0, p.pivot), p.spin);
        plantFoot(b, false, p.plant * p.rear.pin, p.heel, Math.min(0, p.pivot), p.spin);
    }
}
