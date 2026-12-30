// Local +X is the left boot, +Z is forward. All values describe the pose.
// The attack clock, travel, contact tests and weapon targets stay independent.
const signed = x => Math.max(-1, Math.min(1, x));
const unit = x => Math.max(0, Math.min(1, x));
const smooth = x => x * x * (3 - 2 * x);
const pulse = x => 16 * x * x * (1 - x) * (1 - x);

export class MotionTransfer {
  constructor() {
    this.reset();
  }

  reset() {
    this.bridge = this.active = this.connected = false;
    this.balance = this.approach = this.exertion = this.pressure = 0;
    this.entrySide = this.entryDrive = this.entryLoad = this.direction = 0;
    this.hip = this.ribs = this.bank = this.pitch = this.counter = 0;
    this.shift = this.drop = this.reach = this.stride = 0;
    this.armLoad = this.stepLag = this.elbow = 0;
    this.turn = this.lag = this.load = this.loadRate = 0;
    this.fistSeq = -1;
    this.wind = this.release = this.resistance = 0;
    this.open = this.trail = this.gather = 0;
  }

  // Take one sample per stroke. Foot changes during the step cannot reverse
  // a windup. An early link borrows the previous stroke's remaining torque.
  _gather(direction) {
    this.direction = direction;
    this.entrySide = signed(this.balance + this.turn * 0.38);
    this.entryDrive = signed(this.approach + 0.33 * this.load);
    this.entryLoad = unit(0.55 * this.pressure + 0.45 * this.exertion);
    this.connected = false;
  }

  begin(a, move) {
    this.bridge = !a._tpIsFirstPersonStrike && a.player?.cameraSystem?.mode !== 'FIRST_PERSON' &&
      !move.flipPitchWind;
    if (!this.bridge) return;
    this._gather(Math.sign(move.pelvisEnd[1]) || -move.stanceLead || 1);
    for (let i = 0; i < a._boneSlots.length; i++) {
      const slot = a._boneSlots[i];
      if (!slot.windStart) continue;
      const held = a.dynamics.flow.jointHold(slot);
      // A catch holds the rendered arm while the underlying timeline runs.
      for (let k = 0; k < 3; k++) {
        const live = slot.liveAngle[k];
        slot.windStart[k] = live + (slot.atContact[k] - live) * held;
        slot.windVelocity[k] = slot.liveVel[k] * (1 - held);
      }
    }
  }

  // Hermite interpolation from the last displayed pose to the raised guard.
  // Offset the timing inside the windup only. At release every joint is on
  // its authored target, even when a buffered link skips the entire hold.
  connect(slot, v, duration) {
    const u = this.wind;
    // The foot and pelvis gather first. The free elbow opens while the
    // sword hand is still travelling, then the ribs catch the turning hips.
    const lead = slot.name === 'pelvis' ? 0.94 : slot.isCore ? 0.59 :
      slot.isHead ? 0.78 : slot.name === 'farmR' ? -0.12 : slot.isRightArm ? 0.19 :
      slot.name === 'uarmL' ? 0.65 : 0.28;
    const t = smooth(unit(u + (lead + 0.14 * this.entryDrive) * u * (1 - u)));
    const tangent = duration * u * (1 - u) * (1 - u);
    for (let k = 0; k < 3; k++) {
      const from = slot.windStart[k];
      const delta = v[k] - from;
      // Limit the carry from a fast reversal to a short follow-through.
      const cap = Math.min(10, (0.42 + 0.8 * Math.abs(delta)) / duration);
      v[k] = from + delta * t + tangent * Math.max(-cap, Math.min(cap, slot.windVelocity[k]));
      slot.offset[k] = slot.offsetVel[k] = 0;
    }
  }

  update(a, p, d, dt, fp, weight) {
    const fists = a.unarmed;
    const m = fists.move;
    const phase = a.tpAttackPhase;
    const sword = this.bridge && a.tpAttackActive;
    if (!sword) this.bridge = false;
    const turn = signed((p.turnLeadYaw || 0) * 1.6 + (p.yawVel || 0) * 0.06);
    const n = p.groundNormal;
    const sin = Math.sin(p.yaw), cos = Math.cos(p.yaw);
    const sideSlope = n ? n.x * cos - n.z * sin : 0;
    const grade = n ? -n.x * sin - n.z * cos : 0;
    const gait = -Math.sin(a.theta) * a.walkWeight;
    const foot = a._footIkStanceSide;
    const support = foot + (1 - Math.abs(foot)) * gait;
    const landing = unit(a.landImpactPose);
    const brake = unit(Math.abs(d.sway) + Math.abs(d.carry) + (p.replant || 0) + d.flow.chest * 0.55);
    const fast = 1 - Math.exp(-16 * dt);
    const slow = 1 - Math.exp(-7 * dt);

    // Remember travel through crouches, sidesteps and landings. Breathing
    // transfers a little pressure between boots even during a stationary duel.
    const breath = Math.sin(a.time * 1.8);
    const side = 0.56 * support + 0.74 * signed(a.localLateralSpeed / 9) + 0.32 * turn +
      0.65 * sideSlope + 0.31 * breath + 0.34 * d.shift + 0.32 * fists.rock;
    this.balance += (signed(side) - this.balance) * fast;
    this.approach += (signed(a.localForwardSpeed / 12) - this.approach) * slow;
    this.pressure += (unit(brake + landing + (p.crouchAmount || 0) * 0.5) - this.pressure) * fast;

    if (m && this.fistSeq !== fists.seq) {
      this._gather(-m.side);
      this.fistSeq = fists.seq;
    }
    if (!fists.enabled) this.fistSeq = -1;
    const bow = a.player?.hasBow || a.player?.combatMode === 'BOW';
    const free = !fp && !bow && !p.isDashing3D && !p.isSliding && !a._tpSpinActive &&
      !a.actionPoseType && (!a.tpAttackActive || sword) && !a._tpIsFirstPersonStrike;
    const scale = free ? weight * (1 - a.guard.weight) * (1 - fists.guard) *
      (1 - a._aimWeight) * (globalThis.window?.combatJuice?.reduced ? 0.25 : 1) : 0;
    // Reach the authored strike before contact. Keep the cut clear through
    // its entire active window, then roll the residual weight back in.
    let live = 1, prep = 0, release = 0;
    if (m) {
      const progress = fists.poseAge / m.contact;
      prep = unit(progress / 0.82);
      release = unit((fists.poseAge - m.contact) / (m.duration - m.contact));
      live = 1 - smooth(unit((progress - 0.52) / 0.32)) + smooth(unit(release * 4));
    } else if (sword) {
      if (phase === 1) {
        prep = unit(a._tpTime / a._tpWindupDur);
        live = 1 - smooth(prep);
      } else if (phase === 2) {
        live = 0;
      } else if (phase === 3) {
        release = unit(a._tpTime / a._tpHoldDur);
        live = smooth(unit(a._tpTime / 0.09));
      }
    }
    this.wind = prep;
    const power = m ? Math.min(1.15, m.turn * 0.88) : a.tpAttackIsHeavy ? 1.16 : 0.84;
    const drive = power * (1 + 0.24 * this.entryDrive + 0.16 * this.entryLoad);
    const coil = pulse(prep) * drive;
    const caught = m ? Number.isFinite(fists.impactAge) : sword && this.connected;
    this.resistance += ((caught ? 1 : 0) - this.resistance) * (1 - Math.exp(-38 * dt));
    this.release = smooth(unit(release * 3.8)) * (1 - smooth(release)) * drive;
    const push = this.release * (1 - 1.5 * this.resistance);
    const effort = m || sword ? unit(coil + this.release + (phase === 2 ? drive : fists.follow)) : 0;
    this.exertion += (effort - this.exertion) * (effort > this.exertion ? fast : 1 - Math.exp(-3.6 * dt));

    // A critically damped knee bend carries braking force into the next
    // stride. Keep velocity when the target changes, including a reversal.
    const target = scale * unit(brake * 0.76 + landing * 0.62 + coil * 0.52 +
      this.release * (0.42 + this.resistance * 0.44));
    const omega = target > this.load ? 32 : 18;
    const e = Math.exp(-omega * dt);
    const gap = this.load - target, impulse = this.loadRate + omega * gap;
    this.load = target + (gap + impulse * dt) * e;
    this.loadRate = (this.loadRate - omega * impulse * dt) * e;

    // The pelvis catches a change of direction. The chest and empty elbow
    // trail it. A checked strike folds back, a miss carries across the body.
    const twist = this.direction * (push * 0.85 - coil * 0.74) + this.entrySide * coil;
    this.turn += (twist - this.turn) * fast;
    this.lag += (this.turn - this.lag) * slow;
    // A planted boot moves the hips immediately. Let the opposite elbow
    // follow the ribcage a little later, including on an interrupted stride.
    const stride = a.walkWeight * a.currentBobFactor * (1 - fists.plant) * (1 - a._bladeLoad);
    this.stepLag += (support - this.stepLag) * fast;
    const catchStep = stride * (support - this.stepLag);
    // The captured shoulders already include the last stride. Feed new
    // offsets in gradually, or the first windup frame counts it twice.
    const carry = scale * live * (sword && phase === 1 ? smooth(unit(prep * 3)) : 1);
    const weightShift = this.balance * this.load;
    this.hip = scale * 0.12 * twist + carry * (0.08 * this.turn - 0.056 * weightShift + 0.04 * catchStep);
    this.ribs = scale * (m ? (m.kick ? 0.135 : 0.165) : 0.11) * twist + carry * (0.18 * this.lag - 0.12 * this.turn - 0.058 * catchStep);
    this.bank = scale * (0.12 * coil * this.entrySide - 0.07 * push * this.direction) +
      carry * (0.085 * weightShift + 0.06 * (this.lag - this.turn) + 0.045 * stride * sideSlope);
    this.pitch = scale * (coil * (0.05 + 0.08 * this.entryDrive) + push * 0.073) +
      carry * (0.064 * this.load + 0.038 * this.exertion + stride * (0.13 * grade + 0.014 * breath));
    this.counter = scale * (0.23 * coil * this.entrySide - 0.19 * twist) +
      carry * (0.29 * (this.lag - this.turn) - 0.12 * weightShift + 0.14 * catchStep);
    // The loaded side opens the striking elbow. Retreating behind the
    // guard tucks it in. Both paths return to the same line at contact.
    this.elbow = m ? scale * signed(this.entrySide * m.side - 0.52 * this.entryDrive) *
      (coil + 0.56 * this.release) * (1 - fists.leg) : 0;
    this.shift = scale * (0.38 * coil * this.entrySide + live * 0.44 * weightShift);
    this.armLoad = carry * this.load;
    this.drop = scale * live * this.load * 0.74;
    this.reach = scale * (0.097 * push - 0.08 * coil * (1 - this.entryDrive)) + scale * live * 0.065 * d.carry;
    this.stride = sword ? scale * signed(this.entryDrive - this.direction * this.entrySide * 0.7) : 0;
    // Throw the empty arm away from the planted side during the load.
    // A crouched draw stays low, a sprint reaches forward, and the free
    // hand opens wider for balance in the air. Use the live stance rather
    // than snapping to a new pose if a boot lands during preparation.
    this.open = this.trail = this.gather = 0;
    if (sword && !fp && !bow && !a.actionPoseType && (phase === 1 || phase === 3)) {
      const air = unit(a.airTime);
      const low = unit((p.crouchAmount || 0) * 2.5 + a.slidePoseWeight);
      const run = unit(a.localForwardSpeed / 23);
      const amount = (globalThis.window?.combatJuice?.reduced ? 0.35 : 1) * (1 - a.guard.weight);
      const load = phase === 1 ? pulse(unit((prep - 0.16) / 0.84)) : 0;
      const settle = phase === 3 ? pulse(unit(release * 1.18)) : 0;
      const trailing = phase === 1 ? pulse(unit((prep - 0.35) / 0.65)) : pulse(release);
      this.gather = (load - 0.62 * settle) * amount * power;
      this.open = this.gather * (0.18 + 0.12 * run + 0.23 * air + 0.10 * low);
      this.trail = trailing * (phase === 1 ? 1 : -0.76) * amount * power;
      const plant = this.gather * (1 - air) * (1 - a.slidePoseWeight);
      this.shift -= (a._tpStanceLead || this.direction) * 0.096 * plant;
      this.reach += plant * (0.115 * run - 0.046);
      this.pitch += this.gather * (0.051 + 0.08 * run - 0.042 * low);
      this.bank += this.direction * (0.056 * this.gather - 0.042 * this.trail);
      this.hip += this.direction * 0.10 * this.trail;
      this.ribs -= this.direction * 0.086 * this.trail;
    }
    this.active = Math.abs(this.open) + Math.abs(this.trail) + this.armLoad + Math.abs(this.elbow) + Math.abs(this.hip) + Math.abs(this.ribs) + Math.abs(this.bank) +
      Math.abs(this.pitch) + Math.abs(this.counter) > 0.0001;
  }

  apply(name, v, fists) {
    switch (name) {
      case 'pelvis':
        v[1] += this.hip;
        v[2] -= this.bank * 0.60;
        break;
      case 'spine':
        v[0] += this.pitch;
        v[1] += this.ribs;
        v[2] += this.bank;
        break;
      case 'head':
        v[0] -= 0.76 * this.pitch;
        v[1] -= 0.84 * (this.hip + this.ribs);
        v[2] -= 0.32 * this.bank;
        break;
      case 'uarmL':
      case 'uarmR': {
        const left = name === 'uarmL';
        const free = left ? 1 - fists.left : fists.weight * (1 - fists.right);
        if (left) {
          v[0] -= 0.12 * this.trail;
          v[1] += 0.15 * this.direction * this.gather;
          v[2] += this.open;
        }
        if (fists.move && left === (fists.move.side > 0)) {
          v[0] += 0.13 * this.elbow;
          v[2] += (left ? 0.33 : -0.33) * this.elbow;
        }
        v[0] += free * this.counter * (left ? 1 : -1);
        v[2] += free * (this.counter * 0.62 + (left ? 1 : -1) * 0.09 * this.armLoad);
        break;
      }
      case 'farmL':
        v[0] -= (1 - fists.left) * (0.14 * this.armLoad + 0.54 * this.counter);
        v[0] += 0.19 * this.trail - 0.12 * this.gather;
        break;
    }
  }
}
