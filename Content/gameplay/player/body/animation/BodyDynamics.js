import { MotionTransfer } from './MotionTransfer.js';
import { CombatFlow } from './CombatFlow.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

// Shared by the player and network puppet. These are pose offsets only.
// CharacterPhysics owns travel and PostureSystem owns instability and trips.
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const follow = (x, target, rate, dt) => {
  if (x === target || (target === 0 && Math.abs(x) < 1e-5)) return target;
  return x + (target - x) * (1 - Math.exp(-rate * dt));
};

export class BodyDynamics {
  constructor(skeleton) {
    this.flow = new CombatFlow();
    this.transfer = new MotionTransfer();
    this.left = skeleton.getBone('uarmL');
    this.right = skeleton.getBone('uarmR');
    this.leftRest = this.left.position.clone();
    this.rightRest = this.right.position.clone();
    this.reset();
  }

  reset() {
    this.flow.reset();
    this.transfer.reset();
    this._strideSide = this._strideForward = 0;
    this.sway = this.carry = 0;
    this.left.position.copy(this.leftRest);
    this.right.position.copy(this.rightRest);
    this.shoulderLoad = this.impact = 0;
    this.ready = this.readyTime = 0;
    this.opponent = null;
    this.hip = this.chest = this.arm = this.shift = this.compress = 0;
    this.bladeSpeed = this.swing = this.followThrough = this.step = 0;
    this.lead = this.lastX = this.lastY = this.lastZ = 0;
    this.hasBlade = false;
    this.speed = this.contactTime = 0;
  }

  // Compare unit blade vectors in body space. Running, camera translation
  // and rotating the entire rig must not count as extra sword speed.
  sampleBlade(dt, x, y, z, cutting) {
    if (dt <= 0) return;
    let speed = 0;
    if (this.hasBlade && cutting) {
      const dx = x - this.lastX, dy = y - this.lastY, dz = z - this.lastZ;
      speed = Math.min(1, Math.sqrt(dx * dx + dy * dy + dz * dz) / (dt * 12));
    }
    this.lastX = x;
    this.lastY = y;
    this.lastZ = z;
    this.hasBlade = true;
    this.bladeSpeed = follow(this.bladeSpeed, speed, 26, dt);
  }

  // Absorb part of the follow-through on a connected strike. No hit or
  // damage decisions are made here, and a fresh windup releases the load.
  contact() {
    this.contactTime = 0.14;
    this.transfer.connected = true;
  }

  update(a, physics, speed, dt, firstPerson) {
    if (a.getUp.active) { this.reset(); return; }
    if (dt <= 0) return;
    this.speed = speed;
    const grounded = physics.grounded && !physics.isDashing3D && !physics.isSliding;
    const weight = grounded ? (1 - a.airTime) * (1 - a.slidePoseWeight) : 0;
    const clash = a.actionPoseType === 'clash_recoil';
    const free = !a.actionPoseType && !a._tpSpinActive;
    // Difference between two time scales of measured stride velocity.
    // A short key tap with no real displacement contributes almost nothing.
    const lateral = a.localLateralSpeed || 0;
    const forward = a.localForwardSpeed || 0;
    const response = free && !a.tpAttackActive ? weight * (firstPerson ? 0.45 : 1) : 0;
    this.sway = follow(this.sway, response * clamp((this._strideSide - lateral) / 9, -1, 1), 20, dt);
    this.carry = follow(this.carry, response * clamp((this._strideForward - forward) / 13, -1, 1), 18, dt);
    this._strideSide = follow(this._strideSide, lateral, 8, dt);
    this._strideForward = follow(this._strideForward, forward, 8, dt);
    const turn = firstPerson ? 0 : clamp((physics.turnLeadYaw || 0) * 1.7 + (physics.yawVel || 0) * 0.055, -1, 1);
    const cut = a.tpAttackActive && a._tpMove?.category === 'ground';
    const manual = !a.tpAttackActive && a._bladeLoad > 0.25;
    const load = cut ? (a.tpAttackIsHeavy ? 1 : 0.60) * a.tpAttackWeight :
      manual ? (0.27 + 0.73 * this.bladeSpeed) * a._bladeLoad : 0;
    const phase = a.tpAttackPhase;
    const driving = free && (cut ? phase === 2 : manual);
    this.contactTime = phase === 1 || !free ? 0 : Math.max(0, this.contactTime - dt);
    const drive = driving ? load * weight * (1 - 0.62 * this.contactTime / 0.14) : 0;

    // Let a missed cut carry the chest through recovery. A new action owns
    // the pose immediately. This never extends a hit window or input lock.
    if (!free || !grounded) {
      this.swing = this.followThrough = 0;
    } else {
      this.swing = follow(this.swing, drive, drive > this.swing ? 28 : 15, dt);
      const release = 7 + Math.min(speed, 12) * 0.8 + 90 * this.contactTime;
      this.followThrough = follow(this.followThrough, this.swing,
        this.swing > this.followThrough ? 17 : release, dt);
    }

    // The stance lead is +1 for the left boot (local +X). Latch a manual
    // lead for the stroke so crossing the centre cannot swap both feet.
    if (cut) this.lead = a._tpStanceLead;
    else if (manual && !this.lead) this.lead = a._bladeSide > 0 ? 1 : -1;
    else if (!manual && this.step < 0.02) this.lead = 0;
    const planted = a._footIkStanceSide;
    const brace = clash ? a.actionPoseWeight : 0;
    // Follow the final arm rotations, including manual cuts and interrupted
    // swings. Keep the authored tumble and aerial poses in control.
    const attacking = cut || (a.tpAttackActive && a._tpMove?.category === 'sprint');
    const effort = free ? (attacking ? a.tpAttackWeight : manual ? load : 0) : 0;
    // Between taps keep the knees soft and the free hand up, then ease
    // back to idle. Never raise the sword against a first-person aim target.
    if (!grounded || !free || manual || firstPerson || (a.tpAttackActive && !attacking)) {
      this.readyTime = 0;
    } else if (attacking && (phase === 2 || phase === 3)) {
      this.readyTime = a.tpAttackIsHeavy ? 1.04 : 0.96;
    } else {
      // Keep the existing sword recovery stance alive when facing a nearby
      // rival. Ease out as the gap opens, including on the remote puppet.
      const pos = physics.position;
      let floor = 0;
      if (this.opponent && pos && !a.guard?.held) {
        const dx = this.opponent.x - pos.x, dz = this.opponent.z - pos.z;
        const dist = Math.hypot(dx, dz);
        const facing = dx * Math.sin(physics.yaw) + dz * Math.cos(physics.yaw);
        if (facing > dist * 0.22 && Math.abs(this.opponent.y - pos.y) < 4.5) {
          floor = 0.74 * clamp((13 - dist) / 5, 0, 1);
        }
      }
      this.readyTime = floor > this.readyTime ? Math.min(floor, this.readyTime + dt * 2.3) :
        Math.max(floor, this.readyTime - dt);
    }
    const t = Math.min(1, this.readyTime / 0.85);
    this.ready = t * t * (3 - 2 * t) * (1 - a.tpAttackWeight) * weight *
      (1 - clamp(speed / 5, 0, 1)) * (1 - (physics.crouchAmount || 0));
    this.flow.update(a, physics, speed, dt, firstPerson, free, grounded, this.ready);
    this.transfer.update(a, physics, this, dt, firstPerson, weight);
    this.impact = weight * brace;
    this.shoulderLoad = follow(this.shoulderLoad, weight * effort, effort > this.shoulderLoad ? 34 : 18, dt);
    const spread = free ? (cut ? a._tpStanceSpread : manual ? load * 0.86 : 0) : 0;
    this.step = follow(this.step, weight * clamp(spread, 0, 1), 23, dt);
    const transfer = cut ? clamp((a.tpAttackProgress - 0.15) * 2.2, 0, 1) : this.swing;
    const support = this.lead * this.step * (2 * transfer - 1);
    const plant = Math.max(physics.skidRatio || 0, physics.replant || 0);
    const bias = free ? this.transfer.shift + 0.68 * support + 0.32 * planted * (this.step + plant) - 0.28 * turn : 0;
    this.shift = follow(this.shift, weight * clamp(bias + brace * a.actionPoseSide * 0.64, -1, 1), 22, dt);
    this.compress = follow(this.compress, weight * (this.flow.drop + this.transfer.drop + (free ? 0.55 * plant + 0.45 * this.swing + 0.80 * this.ready : 0)), 20, dt);

    // Hips lead. The ribcage follows, then the free arm. Only the difference
    // is added at child joints so a held turn cannot accumulate extra twist.
    // Preserve the opposite hip rotation already authored for manual cuts.
    const torque = cut ? a._tpEvalPelvis[1] * 1.4 * a.tpAttackWeight : -0.58 * a._bladeSide;
    const twist = free ? turn * (1 - load) + torque : 0;
    this.hip = follow(this.hip, weight * clamp(twist, -1, 1), 31, dt);
    this.chest = follow(this.chest, this.hip, 17, dt);
    this.arm = follow(this.arm, this.chest, 11, dt);
    if (Math.abs(this.hip) + Math.abs(this.chest) + Math.abs(this.arm) < 0.0001) {
      this.hip = this.chest = this.arm = 0;
    }
  }

  // The rig has no clavicles. Move the shoulder socket along the ribcage
  // from its bind position, before the sword IK reads it. Never add to the
  // previous frame's position or scale the arm bones.
  poseShoulders(fists) {
    if (!this.shoulderLoad && !this.impact) {
      this.left.position.copy(this.leftRest);
      this.right.position.copy(this.rightRest);
    } else {
      this._shoulder(this.left, this.leftRest, 1);
      this._shoulder(this.right, this.rightRest, -1);
    }
    // The striking scapula slides forward while the other retracts.
    if (fists?.weight) {
      const w = fists.weight * (fists.fp ? 0.5 : 1);
      const turn = (fists.left - fists.right - 0.34 * fists.coil + 0.58 * fists.support) * w;
      this.left.position.z += 0.14 * turn;
      this.right.position.z -= 0.14 * turn;
      this.left.position.y += 0.09 * w * (fists.left + fists.guard);
      this.right.position.y += 0.09 * w * (fists.right + fists.guard);
    }
  }

  _shoulder(bone, rest, side) {
    // Forward and vertical components of the upper arm's local -Y axis.
    const q = bone.quaternion;
    const reach = -2 * (q.y * q.z + q.w * q.x);
    const lift = 2 * (q.x * q.x + q.z * q.z);
    const load = this.shoulderLoad;
    const shrug = clamp((lift - 0.28) * 0.72, 0, 1);
    const catchLoad = this.impact * (side < 0 ? 1 : 0.32);
    bone.position.set(
      rest.x - side * SCALE * 0.012 * load * (reach * reach + 0.4 * shrug),
      rest.y + SCALE * (load * (0.042 * shrug - 0.008) + 0.021 * catchLoad),
      rest.z + SCALE * (load * (0.036 * reach + side * 0.015 * this.chest) - 0.028 * catchLoad)
    );
  }

  apply(name, angles) {
    const pull = 0.075 * this.swing + 0.085 * this.followThrough + 0.12 * this.ready;
    if (name === 'pelvis') {
      angles[1] += 0.11 * this.hip - this.ready * 0.12;
      angles[2] -= 0.055 * this.shift;
    } else if (name === 'spine') {
      angles[0] += pull + 0.085 * this.carry;
      angles[2] -= 0.095 * this.sway;
      angles[1] += 0.11 * (this.chest - this.hip);
      angles[2] += 0.036 * this.shift;
    } else if (name === 'head') {
      angles[0] -= pull * 0.72 + 0.067 * this.carry;
      angles[2] += 0.075 * this.sway;
      angles[1] -= 0.085 * this.chest;
    } else if (name === 'thighL' || name === 'thighR') {
      angles[0] -= 0.15 * this.ready;
      angles[2] += (name === 'thighL' ? 0.07 : -0.07) * this.ready;
    } else if (name === 'shinL' || name === 'shinR') {
      angles[0] += 0.26 * this.ready;
    } else if (name === 'uarmL') {
      angles[0] += 0.32 * (this.arm - this.chest) - 0.22 * this.ready;
      angles[2] += 0.14 * this.sway + 0.13 * this.followThrough + 0.12 * this.ready;
    } else if (name === 'farmL') {
      angles[0] -= 0.14 * this.swing + 0.16 * this.followThrough + 0.56 * this.ready;
    } else if (name === 'uarmR') {
      angles[0] -= 0.16 * this.ready;
    } else if (name === 'farmR') {
      angles[0] -= 0.29 * this.ready;
    }
  }
}
