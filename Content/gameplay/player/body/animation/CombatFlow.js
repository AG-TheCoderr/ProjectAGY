const unit = x => Math.min(1, Math.max(0, x));
const ease = x => x * x * (3 - 2 * x);

// A fast catch followed by a much slower release. Evaluate in seconds so
// a low frame rate doesn't change the timing of the different body parts.
function pulse(time, duration) {
  if (time <= 0 || time >= duration) return 0;
  return ease(unit(time / 0.065)) * (1 - ease(time / duration));
}

// Runs once per pose on both rigs. Only the rendered joints are held at
// contact. Input, attack phases, networking and root travel keep advancing.
export class CombatFlow {
  constructor() {
    this.reset();
  }

  reset() {
    this.move = this.exit = null;
    this.memory = this.airCut = this.landing = this.stop = this.run = 0;
    this.side = this.high = this.rest = this.brace = this.tilt = 0;
    this.hitTime = this.catchTime = Infinity;
    this.hitSide = this.down = this.strength = 0;
    this.arm = this.chest = this.knee = this.hold = this.drop = 0;
    this.active = false;
  }

  contact(a, heavy, received = false) {
    this.catchTime = Infinity;
    if (globalThis.window?.combatJuice?.reduced || !a._hasSmoothedPose) return;
    // Never keep a snapshot across an interruption or another stroke.
    this.move = a._tpMove;
    this.catchTime = 0;
    this.duration = (heavy ? 0.050 : 0.029) + (received ? 0.007 : 0);
    this.wx = a.tpWristEuler.x;
    this.wy = a.tpWristEuler.y;
    this.wz = a.tpWristEuler.z;
    this.ww = a.tpWristWeight;
    for (const slot of a._boneSlots) {
      for (let i = 0; i < 3; i++) slot.atContact[i] = slot.liveAngle[i];
    }
  }

  receive(a, yaw, dir, slash, heavy) {
    // Lateral blade travel distinguishes opposite cuts from the same foe.
    const x = slash?.x || 0, z = slash?.z || 0;
    const across = x * Math.cos(yaw) - z * Math.sin(yaw);
    const push = (dir?.x || 0) * Math.cos(yaw) - (dir?.z || 0) * Math.sin(yaw);
    this.hitSide = (Math.abs(across) > 0.08 ? across : push) < 0 ? -1 : 1;
    this.down = Math.max(-1, Math.min(1, -(slash?.y || 0) / (Math.hypot(x, slash?.y || 0, z) || 1)));
    this.strength = heavy ? 1 : 0.68;
    this.hitTime = 0;
    this.contact(a, heavy, true);
    return this.hitSide;
  }

  update(a, physics, speed, dt, firstPerson, free, grounded, ready) {
    const phase = a.tpAttackPhase;
    const move = a._tpMove;
    const guard = a.guard.weight;
    const combat = free && !guard && !firstPerson;
    this.memory = Math.max(0, this.memory - dt);
    if (move && (phase === 2 || phase === 3)) {
      this.memory = 1.12;
      this.exit = move;
      this.side = Math.sign(move.pelvisEnd[1]) || 1;
      this.high = unit((-move.uarmREnd[0] - 0.96) / 1.0);
      if (move.category === 'air' && !grounded) this.airCut = 1;
    }
    if (!this.memory || !free || guard) this.exit = null;
    this.rest = combat && this.exit ? ready : 0;

    // Let the wrists finish after the trunk. Keep the actual grip rotation
    // going into another windup, even if the combo timer has just expired.
    if (this.rest > 0 && phase !== 1) {
      const w = this.rest * 0.78;
      const total = Math.min(1, w + a.tpAttackWeight);
      const mix = w / total;
      const e = a.tpWristEuler;
      e.x += (0.56 + 0.32 * this.high - e.x) * mix;
      e.y += (0.44 * this.side - e.y) * mix;
      e.z += (this.side * (0.66 + 0.42 * this.high) - e.z) * mix;
      a.tpWristWeight = total;
    }

    // Track the envelope of actual travel. A decelerating lunge and a
    // sprint both settle on the planted boot. A redirect unloads it.
    const running = unit((speed - 3) * 0.11);
    if (running !== this.run) {
      this.run += (running - this.run) * (1 - Math.exp(-(running > this.run ? 9 : 4.8) * dt));
      if (this.run < 0.001) this.run = 0;
    }
    this.stop = grounded && combat ? Math.max(0, this.run - running) * (1 - a.tpAttackWeight) : 0;
    if (this.airCut) {
      if (physics.grounded && !physics.isSliding) {
        this.landing = Math.max(0.56, unit(a.landImpactPose || 0));
        this.airCut = 0;
      } else this.airCut = Math.max(0, this.airCut - dt);
    }
    if (this.landing) this.landing *= Math.exp(-5.5 * dt);
    if (!grounded || !free || this.landing < 0.002) this.landing = 0;
    this.brace = this.stop + this.landing * (1 - 0.7 * a.tpAttackWeight);
    this.tilt = this.rest * this.side;

    if (!free || guard || move !== this.move || phase === 1 || firstPerson) this.catchTime = Infinity;
    this.catchTime += dt;
    this.hold = this.catchTime < 0.20 ? 1 - ease(unit((this.catchTime - this.duration) / 0.104)) : 0;
    if (this.hold) {
      const w = a.tpWristEuler;
      w.x += (this.wx - w.x) * this.hold;
      w.y += (this.wy - w.y) * this.hold;
      w.z += (this.wz - w.z) * this.hold;
      a.tpWristWeight += (this.ww - a.tpWristWeight) * this.hold;
    }

    this.hitTime += dt;
    if (!free) this.hitTime = Infinity;
    const hit = this.strength * (1 - 0.84 * a.tpAttackWeight) * (firstPerson ? 0.38 : 1);
    this.arm = hit * pulse(this.hitTime, 0.36);
    this.chest = hit * pulse(this.hitTime - 0.032, 0.47);
    this.knee = grounded ? hit * pulse(this.hitTime - 0.081, 0.56) : 0;
    this.drop = this.knee * (0.64 + 0.28 * this.down) + this.brace * 0.68;
    this.active = this.rest + this.brace + this.arm + this.chest + this.knee > 0;
  }

  apply(name, v) {
    const r = this.rest, turn = this.tilt, d = this.hitSide;
    const hit = this.chest, load = this.drop;
    switch (name) {
      case 'pelvis':
        v[1] += 0.14 * turn + 0.13 * d * this.knee;
        v[2] -= 0.065 * d * this.knee;
        break;
      case 'spine':
        v[0] += 0.22 * this.brace - (0.29 - 0.24 * this.down) * hit - 0.11 * this.high * r;
        v[1] += 0.21 * turn + 0.34 * d * hit;
        v[2] -= 0.11 * turn + 0.19 * d * hit;
        break;
      case 'head':
        v[0] += 0.16 * this.knee - 0.14 * this.brace;
        v[1] -= 0.24 * turn + 0.19 * d * this.knee;
        break;
      case 'uarmR':
        v[0] += 0.18 * this.arm - r * (0.28 + this.high * 0.51);
        v[1] += 0.36 * turn + 0.25 * d * this.arm;
        v[2] -= 0.17 * r + 0.28 * this.arm;
        break;
      case 'farmR': v[0] -= 0.23 * r + 0.36 * this.arm; break;
      case 'uarmL':
        v[0] += 0.23 * turn + 0.28 * this.brace;
        v[2] += 0.35 * this.arm + 0.15 * this.brace;
        break;
      case 'farmL': v[0] -= 0.35 * this.arm; break;
      case 'thighL': case 'thighR':
        v[0] -= 0.20 * load;
        break;
      case 'shinL': case 'shinR':
        v[0] += 0.37 * load;
        break;
    }
  }
}
