import * as THREE from 'three';

const mix = THREE.MathUtils.lerp;
const ease = THREE.MathUtils.smoothstep;

// Visual follow-through is shared by both rigs. A returning blade is only
// defensive when the weapon's explicit isGuarding flag is set.
export class SwordGuard {
  constructor() {
    this.contactArm = new THREE.Vector3();
    this.contactElbow = 0;
    this.contactHand = new THREE.Quaternion();
    this.wrist = new THREE.Quaternion();
    this.reset();
  }

  reset() {
    this.held = this.bound = false;
    this.effort = this.close = 0;
    this.weight = this.catchWeight = this.turn = 0;
    this.elapsed = Infinity;
  }

  catchBlade(animator) {
    this.contactArm.fromArray(animator._smoothedPose.uarmR);
    this.contactElbow = animator._smoothedPose.farmR[0];
    this.contactHand.copy(animator.skeleton.bones.handR.quaternion);
    this.elapsed = 0;
    this.weight = 1;
  }

  update(dt, animator, physics) {
    if (animator.tpAttackActive || animator.getUp.active || physics?.isSliding ||
        (!this.bound && animator.actionPoseType && animator.actionPoseType !== 'clash_recoil')) {
      this.reset();
      return;
    }
    if (!this.bound && !this.held && this.weight === 0) return;
    const h = Math.min(0.05, Math.max(dt, 0));
    this.elapsed += h;
    // Resist for the first 30 ms, then roll the forearm out. No time dilation.
    this.catchWeight = 1 - ease(this.elapsed, 0.030, 0.145);
    const carry = 1 - ease(this.elapsed, 0.24, 0.46);
    this.turn = animator.actionPoseSide * carry * (1 - this.catchWeight);
    const target = this.bound || this.held ? 1 : carry;
    this.weight += (target - this.weight) * (1 - Math.exp(-(target > this.weight ? 29 : 21) * h));
    if (this.weight < 0.001 && !target) { this.reset(); return; }

    const wrist = animator.tpWristEuler;
    wrist.set(0.50 - 0.18 * this.turn, 0.76 - 0.34 * this.turn, -0.26 - 0.32 * this.turn, 'YXZ');
    if (this.catchWeight > 0) {
      this.wrist.setFromEuler(wrist).slerp(this.contactHand, this.catchWeight);
      wrist.setFromQuaternion(this.wrist, 'YXZ');
    }
    animator.tpWristWeight = this.weight;
  }

  apply(name, a) {
    const w = this.weight, s = this.turn, c = this.catchWeight;
    if (this.bound) {
      const effort = this.effort;
      if (name === 'uarmR') {
        a[0] = mix(a[0], -0.69 - 0.23 * effort + 0.37 * this.close, w);
        a[1] = mix(a[1], 0.06, w);
        a[2] = mix(a[2], -0.39, w);
      } else if (name === 'farmR') {
        a[0] = mix(a[0], -0.95 + 0.36 * effort - 0.38 * this.close, w);
      } else if (name === 'spine') {
        a[0] += (0.23 + 0.15 * effort - 0.11 * this.close) * w;
        a[1] += 0.22 * w;
      } else if (name === 'pelvis') {
        a[1] -= (0.18 - 0.09 * effort) * w;
      } else if (name === 'thighR' || name === 'thighL') {
        a[0] -= (name === 'thighR' ? 0.41 : 0.09) * w;
        a[2] += (name === 'thighR' ? -0.12 : 0.12) * w;
      } else if (name === 'shinR' || name === 'shinL') {
        a[0] += (name === 'shinR' ? 0.53 : 0.29) * w;
      } else if (name === 'head') {
        a[0] -= 0.16 * w;
      } else if (name === 'uarmL') {
        a[0] = mix(a[0], 0.17 + 0.37 * effort, w);
        a[2] = mix(a[2], 0.72 + 0.17 * effort, w);
      } else if (name === 'farmL') {
        a[0] = mix(a[0], -0.91 + 0.37 * effort, w);
      }
      return;
    }
    if (name === 'uarmR') {
      a[0] = mix(a[0], mix(-0.51 - 0.18 * s, this.contactArm.x, c), w);
      a[1] = mix(a[1], mix(0.24 - 0.34 * s, this.contactArm.y, c), w);
      a[2] = mix(a[2], mix(-0.31 - 0.16 * s, this.contactArm.z, c), w);
    } else if (name === 'farmR') {
      a[0] = mix(a[0], mix(-0.86, this.contactElbow, c), w);
    } else if (name === 'uarmL') {
      a[0] = mix(a[0], -0.55 + 0.26 * s, w);
      a[1] = mix(a[1], -0.28, w);
      a[2] = mix(a[2], 0.48 + 0.19 * s, w);
    } else if (name === 'farmL') {
      a[0] = mix(a[0], -1.40 + 0.28 * s, w);
    } else if (name === 'pelvis') {
      a[1] -= (0.16 + 0.11 * s) * w;
    } else if (name === 'spine') {
      a[0] += 0.09 * w * (1 - Math.abs(s));
      a[1] += 0.09 * w;
    } else if (name === 'head') {
      a[1] += (0.07 + 0.11 * s) * w;
    }
  }
}
