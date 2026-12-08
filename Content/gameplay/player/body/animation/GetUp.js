import * as THREE from 'three';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — GetUp.js
 * 
 * Realistic Deliberate Recovery Engine:
 * Manages procedural 3-phase get-up animation when transitioning from
 * a settled ragdoll state back into standing locomotion.
 * 
 * Features:
 * - Prone vs Supine automatic pose detection.
 * - Phase 1 (0% - 35%): Arm post & knee tuck into the floor.
 * - Phase 2 (35% - 70%): Asymmetric half-kneel / squat plant.
 * - Phase 3 (70% - 100%): Quadriceps drive into balanced standing ready stance.
 * - Zero per-frame heap allocations (all quaternions & vectors pre-calculated).
 */

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _axisY = new THREE.Vector3(0, 1, 0);
const _forwardVec = new THREE.Vector3();
const _identityQuat = new THREE.Quaternion();

function degQuat(x, y, z) {
  const DEG = Math.PI / 180;
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x * DEG, y * DEG, z * DEG, 'YXZ'));
}

// ---------------------------------------------------------------------------
// Pre-calculated Keyframe Target Poses
// ---------------------------------------------------------------------------

// 1. Prone (Face Down) Key Poses
const PRONE_P1_PELVIS_H = 0.32 * SCALE;
const PRONE_P2_PELVIS_H = 0.62 * SCALE;

const PRONE_POSE_1 = {
  pelvis: degQuat(-10, 0, 0),
  spine: degQuat(-18, 0, 0),       // Spine extension arch
  head: degQuat(-22, 0, 0),        // Head looking up
  uarmL: degQuat(26, 0, 22),       // Arms posted down at chest
  uarmR: degQuat(26, 0, -22),
  farmL: degQuat(-100, 0, 0),      // Elbows bent pushing floor
  farmR: degQuat(-100, 0, 0),
  thighL: degQuat(-68, 0, 8),      // Knees tucking forward
  thighR: degQuat(-68, 0, -8),
  shinL: degQuat(105, 0, 0),       // Shins on ground
  shinR: degQuat(105, 0, 0),
  footL: degQuat(-18, 0, 0),       // Toes digging into floor
  footR: degQuat(-18, 0, 0)
};

const PRONE_POSE_2 = {
  pelvis: degQuat(5, 4, 0),
  spine: degQuat(8, 0, 0),         // Torso nearly upright
  head: degQuat(-4, 0, 0),
  uarmL: degQuat(-16, 0, 16),      // Hands lifting into guard
  uarmR: degQuat(-16, 0, -16),
  farmL: degQuat(-48, 0, 0),
  farmR: degQuat(-48, 0, 0),
  thighL: degQuat(-82, 0, 6),      // Left lead leg lunged forward
  shinL: degQuat(68, 0, 0),        // Left foot flat under hip
  footL: degQuat(0, 0, 0),
  thighR: degQuat(-24, 0, -6),     // Right trailing knee on floor
  shinR: degQuat(96, 0, 0),
  footR: degQuat(-14, 0, 0)
};

// 2. Supine (Face Up) Key Poses
const SUPINE_P1_PELVIS_H = 0.28 * SCALE;
const SUPINE_P2_PELVIS_H = 0.56 * SCALE;

const SUPINE_POSE_1 = {
  pelvis: degQuat(12, 10, 0),
  spine: degQuat(28, -6, 0),       // Torso curling forward into sit-up
  head: degQuat(18, 0, 0),         // Chin tucked forward
  uarmR: degQuat(40, -15, -30),    // Right arm braced behind hip
  farmR: degQuat(-85, 0, 0),
  uarmL: degQuat(-36, 10, 18),     // Left arm reaching forward for counterweight
  farmL: degQuat(-25, 0, 0),
  thighL: degQuat(-74, 0, 12),     // Knees pulling in
  thighR: degQuat(-74, 0, -12),
  shinL: degQuat(102, 0, 0),
  shinR: degQuat(102, 0, 0),
  footL: degQuat(6, 0, 0),
  footR: degQuat(6, 0, 0)
};

const SUPINE_POSE_2 = {
  pelvis: degQuat(8, 0, 0),
  spine: degQuat(22, 0, 0),        // Torso forward over knees
  head: degQuat(-8, 0, 0),
  uarmL: degQuat(-22, 0, 14),      // Hands balanced in front
  uarmR: degQuat(-22, 0, -14),
  farmL: degQuat(-42, 0, 0),
  farmR: degQuat(-42, 0, 0),
  thighL: degQuat(-72, 0, 14),     // Deep squat plant
  thighR: degQuat(-72, 0, -14),
  shinL: degQuat(84, 0, 0),
  shinR: degQuat(84, 0, 0),
  footL: degQuat(0, 0, 0),
  footR: degQuat(0, 0, 0)
};

const STANDING_PELVIS_H = 0.95 * SCALE;

export class GetUpController {
  /**
   * @param {HumanoidSkeleton} skeleton
   * @param {Object} [options]
   */
  constructor(skeleton, options = {}) {
    this.skeleton = skeleton;
    this.definitions = skeleton.definitions;

    this.options = {
      duration: 1.2, // Realistic deliberate recovery duration (1.2s)
      ...options
    };

    this.active = false;
    this.progress = 0;
    this.isProne = true;

    // Captured start pose
    this.startQuaternions = {};
    this.startPelvisOffset = new THREE.Vector3();
    this.onComplete = null;

    // Pre-allocate start quaternions for zero allocations
    for (const def of this.definitions) {
      this.startQuaternions[def.name] = new THREE.Quaternion();
    }
  }

  /**
   * Begins the recovery sequence.
   * @param {Object} poseData - { quaternions, pelvisPosition, pelvisTranslation, pelvisRotation }
   * @param {number} targetYaw - Yaw angle to face
   * @param {Function} [onComplete] - Callback when standing pose is reached
   */
  start(poseData, targetYaw, onComplete = null) {
    this.progress = 0;
    this.active = true;
    this.onComplete = onComplete;

    const skel = this.skeleton;
    const invRootYaw = _q1.setFromAxisAngle(_axisY, -targetYaw);

    // Detect whether fallen Prone (face-down) or Supine (face-up)
    // Local forward of pelvis is +Z. We transform (0, 0, 1) by pelvisRotation.
    _forwardVec.set(0, 0, 1).applyQuaternion(poseData.pelvisRotation);
    this.isProne = _forwardVec.y < 0.0;

    // Store starting quaternions relative to target facing yaw
    for (const def of this.definitions) {
      const q = this.startQuaternions[def.name];
      q.copy(poseData.quaternions[def.name]);
      if (def.name === 'pelvis') {
        q.premultiply(invRootYaw);
      }
    }

    // Relative pelvis offset
    this.startPelvisOffset.copy(poseData.pelvisPosition);
    this.startPelvisOffset.sub(skel.root.position).applyAxisAngle(_axisY, -targetYaw);
  }

  /**
   * Updates get-up interpolation.
   * @param {number} dt - Timestep in seconds
   * @returns {boolean} True if get-up is still active
   */
  update(dt) {
    if (!this.active) return false;

    this.progress += dt / this.options.duration;
    const p = Math.min(this.progress, 1.0);

    const skel = this.skeleton;
    const pelvisBone = skel.getBone('pelvis');

    const pose1 = this.isProne ? PRONE_POSE_1 : SUPINE_POSE_1;
    const pose2 = this.isProne ? PRONE_POSE_2 : SUPINE_POSE_2;
    const p1Height = this.isProne ? PRONE_P1_PELVIS_H : SUPINE_P1_PELVIS_H;
    const p2Height = this.isProne ? PRONE_P2_PELVIS_H : SUPINE_P2_PELVIS_H;

    if (p <= 0.35) {
      // Phase 1 (0.0 to 0.35): Fallen ragdoll -> Arm Post & Knee Tuck
      const tau = p / 0.35;
      const k = tau * tau * (3.0 - 2.0 * tau); // Smoothstep

      for (const def of this.definitions) {
        const bone = skel.getBone(def.name);
        if (!bone) continue;
        const targetQ = pose1[def.name] || _identityQuat;
        bone.quaternion.copy(this.startQuaternions[def.name]).slerp(targetQ, k);
      }

      _v1.set(0, p1Height, 0);
      pelvisBone.position.lerpVectors(this.startPelvisOffset, _v1, k);

    } else if (p <= 0.70) {
      // Phase 2 (0.35 to 0.70): Arm Post -> Half-Kneel / Squat Plant
      const tau = (p - 0.35) / 0.35;
      const k = tau * tau * (3.0 - 2.0 * tau);

      for (const def of this.definitions) {
        const bone = skel.getBone(def.name);
        if (!bone) continue;
        const qA = pose1[def.name] || _identityQuat;
        const qB = pose2[def.name] || _identityQuat;
        bone.quaternion.copy(qA).slerp(qB, k);
      }

      _v1.set(0, p1Height, 0);
      _v2.set(0, p2Height, 0);
      pelvisBone.position.lerpVectors(_v1, _v2, k);

    } else {
      // Phase 3 (0.70 to 1.00): Half-Kneel / Squat -> Standing Drive
      const tau = (p - 0.70) / 0.30;
      const k = tau * tau * (3.0 - 2.0 * tau);

      for (const def of this.definitions) {
        const bone = skel.getBone(def.name);
        if (!bone) continue;
        const qA = pose2[def.name] || _identityQuat;
        bone.quaternion.copy(qA).slerp(_identityQuat, k);
      }

      _v1.set(0, p2Height, 0);
      _v2.set(0, STANDING_PELVIS_H, 0);
      pelvisBone.position.lerpVectors(_v1, _v2, k);
    }

    // Keep world matrices consistent throughout recovery
    skel.root.updateMatrixWorld(true);

    if (this.progress >= 1.0) {
      this.active = false;
      const callback = this.onComplete;
      this.onComplete = null;
      callback?.();
      return false;
    }

    return true;
  }
}
