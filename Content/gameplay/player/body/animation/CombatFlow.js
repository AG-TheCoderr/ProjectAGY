import * as THREE from 'three';
import { ImpactMotion } from './ImpactMotion.js';
import { getStrike } from '../../../../network/Strikes.js';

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
    this.wave = new ImpactMotion();
    this.reset();
  }

  reset() {
    this.wave.reset();
    this.move = this.exit = null;
    this.memory = this.airCut = this.landing = this.stop = this.run = 0;
    this.side = this.high = this.rest = this.brace = this.tilt = 0;
    this.hitTime = this.catchTime = Infinity;
    this.duration = this.release = this.coreHold = this.legHold = 0;
    this.hitSide = this.down = this.strength = 0;
    this.strike = '';
    this.pitch = this.twist = this.snap = this.nod = this.spill = this.retreat = 0;
    this.arm = this.chest = this.knee = this.hold = this.drop = 0;
    this.active = false;
  }

  contact(a, heavy, received = false) {
    if (globalThis.window?.combatJuice?.reduced || !a._hasSmoothedPose) return;
    if (this.catchTime < 0.06 && this.move === a._tpMove) return;
    // Never keep a snapshot across an interruption or another stroke.
    this.move = a._tpMove;
    this.catchTime = 0;
    this.duration = (heavy ? 0.061 : 0.034) + (received ? 0.006 : 0);
    this.release = heavy ? 0.129 : 0.089;
    this.wx = a.tpWristEuler.x;
    this.wy = a.tpWristEuler.y;
    this.wz = a.tpWristEuler.z;
    this.ww = a.tpWristWeight;
    for (const slot of a._boneSlots) {
      for (let i = 0; i < 3; i++) slot.atContact[i] = slot.liveAngle[i];
    }
  }

  receive(a, yaw, dir, slash, heavy, strike = '') {
    // Lateral blade travel distinguishes opposite cuts from the same foe.
    const x = slash?.x || 0, z = slash?.z || 0;
    const across = x * Math.cos(yaw) - z * Math.sin(yaw);
    const push = (dir?.x || 0) * Math.cos(yaw) - (dir?.z || 0) * Math.sin(yaw);
    this.hitSide = (Math.abs(across) > 0.08 ? across : push) < 0 ? -1 : 1;
    this.down = Math.max(-1, Math.min(1, -(slash?.y || 0) / (Math.hypot(x, slash?.y || 0, z) || 1)));
    // A body blow folds the ribs around the point of contact. A
    // sweep buckles the knees, and a cover absorbs most of the turn.
    this.strike = strike;
    const blow = getStrike(strike);
    this.sweep = blow?.form === 'cut';
    this.fold = !!blow && !this.sweep && (blow.height < 3.48 || blow.form === 'knee' || strike === 'cross');
    this.hook = blow?.form === 'hook' || blow?.form === 'round' || blow?.form === 'backfist' || blow?.form === 'crescent';
    this.strength = strike === 'guard' ? 0.26 : heavy ? 1 : 0.68;
    this.hitTime = 0;
    // A fist compresses the contact point immediately. Holding a full
    // pose here hid the first part of the reaction for nearly 100 ms.
    if (strike || this.wave.active) this.catchTime = Infinity;
    else this.contact(a, heavy, true);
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
    if (!this.memory || !free || guard >= 0.99) this.exit = null;
    // With a nearby opponent the ready stance has a nonzero floor. Fade
    // the old cut independently so its raised elbow and wrist cannot pop.
    this.rest = !firstPerson && this.exit ? ready * (1 - guard) * ease(unit(this.memory / 0.40)) : 0;

    // Let the wrists finish after the trunk. Keep the actual grip rotation
    // going into another windup, even if the combo timer has just expired.
    if (this.rest > 0 && phase !== 1) {
      const w = this.rest * 0.78;
      const total = Math.min(1, w + a.tpAttackWeight + guard);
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

    if (!free || guard || this.wave.active || move !== this.move || phase === 1 || firstPerson ||
        globalThis.window?.combatJuice?.reduced) this.catchTime = Infinity;
    this.catchTime += dt;
    this.hold = this.coreHold = this.legHold = 0;
    if (this.catchTime < this.duration + this.release) {
      // The legs absorb the load first. Keep the edge on contact while the
      // hips and ribs start to recover. All weights expire in real pose time.
      this.legHold = 1 - ease(unit((this.catchTime - this.duration * 0.35) / (this.release * 0.66)));
      this.coreHold = 1 - ease(unit((this.catchTime - this.duration * 0.74) / (this.release * 0.88)));
      this.hold = 1 - ease(unit((this.catchTime - this.duration) / this.release));
      const w = a.tpWristEuler;
      w.x += (this.wx - w.x) * this.hold;
      w.y += (this.wy - w.y) * this.hold;
      w.z += (this.wz - w.z) * this.hold;
      a.tpWristWeight += (this.ww - a.tpWristWeight) * this.hold;
    }

    if (this.wave.active) this.wave.update(dt, firstPerson, grounded);
    this.hitTime += dt;
    if (!free) this.hitTime = Infinity;
    const hit = this.strength * (this.wave.active ? 0.29 : 1) * (1 - 0.84 * a.tpAttackWeight) * (firstPerson ? 0.38 : 1);
    if (this.strike && this.hitTime < 0.73) {
      this._absorb(dt, grounded, hit * (globalThis.window?.combatJuice?.reduced ? 0.62 : 1));
    } else {
      this.strike = '';
      this.pitch = this.twist = this.snap = this.nod = this.spill = this.retreat = 0;
      this.arm = hit * pulse(this.hitTime, 0.36);
      this.chest = hit * pulse(this.hitTime - 0.032, 0.47);
      this.knee = grounded ? hit * pulse(this.hitTime - 0.081, 0.56) : 0;
      this.drop = this.knee * (0.64 + 0.28 * this.down) + this.brace * 0.68;
    }
    this.active = !!this.strike || this.rest + this.brace + this.arm + this.chest + this.knee > 0;
  }

  jointHold(slot) {
    return slot.isLeg ? this.legHold : slot.isRightArm ? this.hold : this.coreHold;
  }

  _absorb(dt, grounded, hit) {
    const t = this.hitTime, d = this.hitSide;
    const hook = this.hook, block = this.strike === 'guard';
    const high = !this.fold && !this.sweep;
    const quick = 1 - Math.exp(-dt * 54), slow = 1 - Math.exp(-dt * 29);
    // Carry the previous angular displacement through a second contact.
    // A sweep starts at the knee. A hook turns the chin before the ribs.
    const shock = hit * pulse(t - (this.sweep ? 0.104 : 0), 0.23);
    const ribs = hit * pulse(t - (this.sweep ? 0.058 : high ? 0.021 : 0), 0.39);
    const legs = grounded ? hit * pulse(t - (this.sweep ? 0 : 0.071), 0.47) : 0;
    const returnPose = hit * pulse(t - 0.21, 0.37);
    const pitch = this.fold ? 0.82 : this.sweep ? 0.48 : -0.66;
    this.nod += ((high ? -0.61 : 0.32) * shock + 0.24 * returnPose - this.nod) * quick;
    this.snap += ((hook ? 1.04 : 0.36) * d * shock - this.snap) * quick;
    this.pitch += (pitch * (ribs - 0.26 * returnPose) - this.pitch) * quick;
    this.twist += ((hook ? 0.94 : 0.43) * d * (ribs - 0.20 * returnPose) - this.twist) * slow;
    this.spill += ((block ? -0.54 : this.fold ? 0.29 : 0.92) * ribs - this.spill) * slow;
    this.arm += (shock - this.arm) * quick;
    this.chest += (ribs - this.chest) * quick;
    this.knee += (legs - this.knee) * slow;
    this.retreat = -0.28 * this.chest - 0.085 * this.knee;
    this.drop = this.knee * (this.sweep ? 3.05 : this.fold ? 1.65 : 0.98) + this.brace * 0.68;
  }

  apply(name, v) {
    const r = this.rest, turn = this.tilt, d = this.hitSide;
    const hit = this.strike ? 0 : this.chest, load = this.drop;
    if (this.strike) {
      switch (name) {
        case 'pelvis':
          v[1] += 0.30 * this.twist;
          break;
        case 'spine':
          v[0] += this.pitch;
          v[1] += this.twist;
          v[2] -= 0.50 * this.twist;
          break;
        case 'head':
          v[0] += this.nod;
          v[1] += this.snap - 0.25 * this.twist;
          v[2] -= 0.38 * this.snap;
          break;
        case 'uarmL': case 'uarmR': {
          const side = name === 'uarmL' ? 1 : -1;
          v[0] += this.spill * (0.76 + side * d * 0.52);
          v[2] += this.spill * (side * 0.48 + 0.31 * d);
          break;
        }
        case 'farmL': case 'farmR':
          v[0] += 1.28 * this.spill;
          break;
      }
    }
    switch (name) {
      case 'pelvis':
        v[1] += 0.14 * turn + 0.13 * d * this.knee;
        v[2] -= 0.065 * d * this.knee;
        break;
      case 'spine':
        v[0] += 0.22 * this.brace + (-0.29 + 0.24 * this.down) * hit - 0.11 * this.high * r;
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

// World-space accents are sampled after the hands and feet settle.
// A single strip keeps the fast part of the stroke.
const COUNT = 24, LIFE = 90;
const edge = new THREE.Vector3(), inside = new THREE.Vector3(), prior = new THREE.Vector3();
const oldTip = new THREE.Vector3(), oldGrip = new THREE.Vector3(), pivot = new THREE.Vector3();

// One double-sided strip. The edge threads converge toward the tail. The
// wider veil is only visible during acceleration, never in the guard pose.
const TRAIL = {
    vertexShader: `
        attribute vec4 stroke;
        varying vec4 brush;
        void main(){
            vec4 eye = modelViewMatrix * vec4(position, 1.);
            brush = stroke;
            brush.w *= smoothstep(.32, 1.24, -eye.z);
            gl_Position = projectionMatrix * eye;
        }`,
    fragmentShader: `
        varying vec4 brush;
        uniform vec3 tint;
        void main(){
            float age = brush.y;
            float x = brush.x / max(.16, 1.-age*age);
            float seam = .16+.065*age;
            float feather = clamp(fwidth(x), .014, .17);
            float thread = 1.-smoothstep(.016,.049+feather,abs(x-seam));
            float split = 1.-smoothstep(.008,.027+feather,abs(x-(.56-.29*age)));
            float veil = smoothstep(0.,.23,x)*(1.-smoothstep(.2,.95,x));
            float glint = thread + split*.46*brush.z;
            vec3 rgb = mix(tint,vec3(1.26,1.23,1.18),glint*.84);
            float alpha=brush.w*(glint + veil*(.19+.17*brush.z));
            gl_FragColor=vec4(rgb,min(.89,alpha));
            #include <colorspace_fragment>
        }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
};

export class ActionTrail {
    constructor(scene) {
        const geo = new THREE.BufferGeometry();
        const pos = new THREE.BufferAttribute(new Float32Array(COUNT * 6), 3).setUsage(THREE.DynamicDrawUsage);
        const stroke = new THREE.BufferAttribute(new Float32Array(COUNT * 8), 4).setUsage(THREE.DynamicDrawUsage);
        const indices = [];
        for (let i = 0; i < COUNT; ++i) {
            const j = i * 2;
            if (i) indices.push(j - 2, j - 1, j, j, j - 1, j + 1);
        }
        geo.setAttribute('position', pos);
        geo.setAttribute('stroke', stroke);
        geo.setIndex(indices);
        this.tint = new THREE.Color();
        const mat = new THREE.ShaderMaterial({ ...TRAIL, uniforms: { tint: { value: this.tint } } });
        mat.forceSinglePass = true;
        this.mesh = new THREE.Mesh(geo, mat);
        this.mesh.name = 'Motion glint';
        this.mesh.frustumCulled = false;
        scene.add(this.mesh);
        this.times = new Float32Array(COUNT);
        this.speeds = new Float32Array(COUNT);
        this.hide();
    }

    hide() {
        this.mesh.visible = false;
        this.count = this.seq = 0;
        this.sweepSeq = null;
    }

    dispose() {
        this.mesh.removeFromParent();
        this.mesh.geometry.dispose();
        this.mesh.material.dispose();
    }

    scythe(tip, belly, seq, age, opacity, handle = null) {
        if (opacity <= .01 || globalThis.window?.combatJuice?.reduced) return this.hide();
        this.tint.setHex(0xe49a4e);
        if (handle) {
            // At high tempo the hook can cross several units in one
            // frame. Fill in its arc about the moving grip, never a
            // straight chord through the fighter or across a blink.
            const last = this.times[0], gap = age - last;
            const pos = this.mesh.geometry.attributes.position;
            const width = .32;
            if (this.count && seq === this.seq && gap > 0 && gap <= 75) {
                oldTip.fromBufferAttribute(pos, 0);
                const n = Math.min(5, Math.ceil(tip.distanceTo(oldTip) / 1.28));
                if (n > 1) {
                    oldGrip.fromBufferAttribute(pos, 1).sub(oldTip).multiplyScalar(1 / width).add(oldTip);
                    if (oldGrip.distanceToSquared(handle) < 9) {
                        const radius = tip.distanceTo(handle);
                        for (let i = 1; i < n; ++i) {
                            const u = i / n;
                            pivot.lerpVectors(oldGrip, handle, u);
                            edge.lerpVectors(oldTip, tip, u).sub(pivot).setLength(radius).add(pivot);
                            inside.copy(edge).lerp(pivot, width);
                            this.sample(seq, last + gap * u, opacity, 136);
                        }
                    }
                }
            }
            edge.copy(tip);
            inside.copy(tip).lerp(handle, width);
            this.sample(seq, age, opacity, 136);
            return;
        }
        edge.copy(tip);
        inside.copy(belly).lerp(tip, .38);
        this.sample(seq, age, opacity);
    }

    bow(bow, move, age, seq, eye) {
        if (!move || age < move.contact * 0.44 || age > move.contact + 165 || globalThis.window?.combatJuice?.reduced)
            return this.hide();
        this.tint.setHex(0xffc068);
        edge.set(0, 3.25, 0.53).applyQuaternion(bow.quaternion).add(bow.position);
        inside.set(0, 2.87, 0.60).applyQuaternion(bow.quaternion).add(bow.position);
        const fade = 1 - THREE.MathUtils.smoothstep(age, move.contact + 34, move.contact + 165);
        this.sample(seq, age, (move.stage ? 0.68 : 0.5) * fade * (1 - 0.54 * eye));
    }

    body(anim, firstPerson) {
        const hands = anim.unarmed, m = hands.move;
        const roll = anim.actionPoseType === 'dodge_roll';
        const evade = roll || anim.actionPoseType === 'sidestep';
        if ((!evade && !m) || globalThis.window?.combatJuice?.reduced) {
            if (this.count) this.hide();
            return;
        }
        const bones = anim.skeleton.bones;
        if (evade) {
            const t = anim.actionPoseTimer;
            const u = t / anim.actionPoseDuration;
            if (firstPerson || u > 0.82) return this.hide();
            // Trail the outside shoulder. Keep the view clear through
            // a roll and separate a new step from the preceding strike.
            const shoulder = anim.actionPoseSide > 0 ? bones.uarmL : bones.uarmR;
            shoulder.getWorldPosition(edge);
            bones.spine.getWorldPosition(inside);
            inside.lerp(edge, 0.55);
            inside.y -= 0.19;
            const fade = 1 - THREE.MathUtils.smoothstep(u, 0.42, 0.82);
            this.tint.setHex(0x81c2db);
            this.sample(-anim.actionPoseSeq, t * 1000, .45 * fade, 117);
            return;
        }
        const age = hands.poseAge;
        if (age < m.contact * 0.45 || age > m.contact + 122) return this.hide();
        const left = m.side > 0;
        const limb = m.kick ? (left ? bones.footL : bones.footR) : (left ? bones.handL : bones.handR);
        // Leave a thin line on the outside of the wrap. The other edge
        // falls off toward the forearm or shin, including on a round kick.
        limb.localToWorld(edge.set(0, m.kick ? -0.06 : -0.16, m.kick ? 0.26 : 0));
        limb.parent.getWorldPosition(inside);
        // Keep the two edges separated along the back of the glove during
        // straight punches, when wrist and elbow travel on nearly one line.
        inside.lerp(edge, m.kick ? .51 : .72);
        inside.y += m.kick ? .13 : .19;
        edge.y -= m.kick ? .065 : .105;
        this.tint.setHex(m.kick ? 0xffbc76 : 0xffdcab);
        if (!firstPerson && this.count && this.seq === hands.seq && hands.seq !== this.sweepSeq &&
            age >= m.contact * .78 && age <= m.contact + 12 && age - this.times[0] <= 75) {
            prior.fromBufferAttribute(this.mesh.geometry.attributes.position, 0).sub(edge).negate();
            const dist = prior.lengthSq();
            if (dist > .015 && dist < 8) {
                this.sweepSeq = hands.seq;
                globalThis.window?.gameEngine?.combatEffects?.sweep(edge, prior, m.kick);
            }
        }
        const fade = 1 - THREE.MathUtils.smoothstep(age, m.contact + 5, m.contact + 122);
        const alpha = m.launch ? .89 : m.kick ? .77 : m.turn > 1 ? .68 : .59;
        this.sample(hands.seq, age, alpha * fade * (firstPerson ? .41 : 1), m.kick ? 114 : 82);
    }

    sample(seq, age, opacity, lifetime = LIFE) {
        const mesh = this.mesh, geo = mesh.geometry;
        const { position, stroke } = geo.attributes;
        const t = this.times, speeds = this.speeds;
        const distance = edge.distanceToSquared(prior.fromBufferAttribute(position, 0));
        // Never draw across a teleport, skipped frame or new stroke.
        if (seq !== this.seq || age < t[0] - 0.001 || age - t[0] > 75 ||
            distance > 8) this.count = 0;
        this.seq = seq;
        if (this.count && Math.abs(age - t[0]) < 0.001) return;
        while (this.count && age - t[this.count - 1] >= lifetime) this.count--;
        const speed = this.count ? Math.sqrt(distance) * 1000 / (age - t[0]) : 0;
        this.count = Math.min(COUNT, this.count + 1);
        speeds.copyWithin(1, 0, this.count - 1);
        speeds[0] = THREE.MathUtils.smoothstep(speed, 1.5, 19);
        if (this.count === 2) speeds[1] = speeds[0];
        t.copyWithin(1, 0, this.count - 1);
        t[0] = age;
        position.array.copyWithin(6, 0, (this.count - 1) * 6);
        position.setXYZ(0, edge.x, edge.y, edge.z);
        position.setXYZ(1, inside.x, inside.y, inside.z);
        for (let i = 0; i < this.count; i++) {
            const phase = (age - t[i]) / lifetime;
            const strength = opacity * (1 - phase) * (.17 + .83 * speeds[i]);
            stroke.setXYZW(i * 2, 0, phase, speeds[i], strength);
            stroke.setXYZW(i * 2 + 1, 1, phase, speeds[i], strength);
        }
        position.needsUpdate = stroke.needsUpdate = true;
        geo.setDrawRange(0, (this.count - 1) * 6);
        mesh.visible = this.count > 1 && opacity > 0.01;
    }
}
