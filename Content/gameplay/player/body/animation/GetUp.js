import * as THREE from 'three';
import { SCALE } from '../skeleton/HumanoidDefinition.js';
import { TwoBoneIKSolver } from '../ik/TwoBoneIK.js';

/**
 * Project A.G.Y — GetUp.js
 *
 * Orientation-Aware Weighty Martial Recovery Engine with Ground-Pinned Arm IK:
 * Transitions seamlessly from any settled ragdoll orientation (Prone Face-Down,
 * Supine Face-Up, Left/Right Side) into a poised standing stance using:
 *
 *  1. Face-Down (Prone) Choreography — Arm -> Chest/Body -> Knee -> Stand:
 *     - 0.00 -> 0.22: Arms drag in & plant palms firmly into dirt FIRST; head lifts awareness.
 *     - 0.22 -> 0.50: Heavy Arm Press — 2-Bone Arm IK pins pushing palm(s) to exact ground point
 *                     while elbows straighten under load, lifting chest & drawing hips back.
 *     - 0.50 -> 0.75: Lead boot plants flat; palm transfers to knee to lever heavy torso forward.
 *     - 0.75 -> 0.91: Weighted quadriceps drive upward to standing height.
 *     - 0.91 -> 1.00: Breath & stance settle.
 *
 *  2. Face-Up (Supine) Choreography — Arm -> Head -> Body -> Stand (auto-mirrored to fall side):
 *     - 0.00 -> 0.24: Posting arm reaches down & plants palm into dirt FIRST; chin tucks & head lifts!
 *     - 0.24 -> 0.52: Head leads spine crunching up while Ground-Pinned Posting Arm pushes torso & hips
 *                     off the turf and sweeps the base leg underneath (Technical Stand-Up).
 *     - 0.52 -> 0.76: Posting palm releases turf as weight shifts forward onto lead combat boot.
 *     - 0.76 -> 0.92: Weighted quadriceps drive & torso unwind.
 *     - 0.92 -> 1.00: Breath & stance settle.
 *
 *  3. Non-Hard-Locked Responsive Pacing:
 *     - Natural weighty recovery (~2.75–2.85s) when passive.
 *     - Holding movement/jump/sprint urgently scrambles up faster (~1.75–1.80s) and smoothly unlocks
 *       player control early (~82% progress once legs are under hips) with zero stiffness!
 *
 * Zero-GC: all poses, IK solver outputs, and scratch math objects are pre-allocated.
 */

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _vCheck = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();
const _axisY = new THREE.Vector3(0, 1, 0);
const _forwardVec = new THREE.Vector3();
const _rightVec = new THREE.Vector3();
const _identityQuat = new THREE.Quaternion();

// Zero-GC Ground-Pinned Pushing Arm IK scratch objects
const _shoulderW = new THREE.Vector3();
const _handW = new THREE.Vector3();
const _elbowW = new THREE.Vector3();
const _handTargetW = new THREE.Vector3();
const _elbowPoleW = new THREE.Vector3();
const _parentWorldQ = new THREE.Quaternion();
const _invParentQ = new THREE.Quaternion();
const _uarmWorldQ = new THREE.Quaternion();
const _invUarmQ = new THREE.Quaternion();
const _ikUpperQ = new THREE.Quaternion();
const _ikLowerQ = new THREE.Quaternion();
const _armIkResult = {
  kneePosition: new THREE.Vector3(),
  upperWorldQuaternion: new THREE.Quaternion(),
  lowerWorldQuaternion: new THREE.Quaternion(),
  kneeAngle: 0
};

function degQuat(x, y, z) {
  const DEG = Math.PI / 180;
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x * DEG, y * DEG, z * DEG, 'XYZ'));
}

function mirrorPoseX(pose) {
  const out = {};
  const swapMap = {
    uarmL: 'uarmR', uarmR: 'uarmL',
    farmL: 'farmR', farmR: 'farmL',
    thighL: 'thighR', thighR: 'thighL',
    shinL: 'shinR', shinR: 'shinL',
    footL: 'footR', footR: 'footL'
  };
  const e = new THREE.Euler(0, 0, 0, 'XYZ');
  for (const name of Object.keys(pose)) {
    const srcName = swapMap[name] || name;
    e.setFromQuaternion(pose[srcName], 'XYZ');
    out[name] = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, -e.y, -e.z, 'XYZ'));
  }
  return out;
}

function smoothEase(t, power = 1.0) {
  const u = clamp(t, 0.0, 1.0);
  const p = power !== 1.0 ? Math.pow(u, power) : u;
  return p * p * (3.0 - 2.0 * p);
}

// ---------------------------------------------------------------------------
// Pre-Calculated Biomechanical Keyframe Poses (Zero-GC)
// Coordinate conventions (HumanoidDefinition.js):
//   pelvis/spine/head: +X forward tilt, +Y left yaw, +Z right roll
//   uarm/thigh:        -X forward swing, +X backward; +Z left abduction / -Z right abduction
//   farm:              -X elbow flexion [-145°, 0°]
//   shin:              +X knee flexion [0°, +140°]
//   foot:              -X toes up (dorsiflex), +X toes down (plantarflex)
// ---------------------------------------------------------------------------

const READY_STANCE_POSE = Object.freeze({
  pelvis: degQuat(2, 0, 0),
  spine:  degQuat(3, 0, 0),
  head:   degQuat(-4, 0, 0),
  uarmL:  degQuat(2, 0, 7),
  uarmR:  degQuat(2, 0, -7),
  farmL:  degQuat(-14, 0, 0),
  farmR:  degQuat(-14, 0, 0),
  thighL: degQuat(-4, 0, 2),
  thighR: degQuat(-4, 0, -2),
  shinL:  degQuat(8, 0, 0),
  shinR:  degQuat(8, 0, 0),
  footL:  degQuat(-2, 0, 0),
  footR:  degQuat(-2, 0, 0)
});

// --- 1. PRONE (FACE-DOWN) CHOREOGRAPHY: Arm Plant -> Heavy Arm Push-Up -> Knee Lever -> Stand ---
const PRONE_TIMES = Object.freeze([0.0, 0.22, 0.50, 0.75, 0.91, 1.00]);
const PRONE_PELVIS_POS = Object.freeze([
  [0.00, 0.21 * SCALE, -0.04 * SCALE],          // Stage 1: heavy flat on turf while palms drag & plant!
  [0.025 * SCALE, 0.49 * SCALE, -0.15 * SCALE], // Stage 2: arms press chest off earth & draw hips back
  [0.048 * SCALE, 0.65 * SCALE, 0.055 * SCALE], // Stage 3: half-kneel lunge (palm presses knee for leverage)
  [0.01 * SCALE, 0.968 * SCALE, 0.018 * SCALE], // Stage 4: weighted quad drive upward crest
  [0.00, 0.95 * SCALE, 0.00]                    // Stage 5: poised settle
]);
const PRONE_STAGE_POWERS = Object.freeze([0.88, 1.22, 0.96, 0.88, 1.0]);

const PRONE_POSES = Object.freeze([
  // Stage 1: Arm-First Palm Plant Beside Ribs & Groggy Head Lift (pelvis stays heavy flat ~74°)
  Object.freeze({
    pelvis: degQuat(74, -4, -4),
    spine:  degQuat(-18, 4, 3),
    head:   degQuat(-44, 0, 0),
    uarmL:  degQuat(-34, 8, 30),
    uarmR:  degQuat(-30, -8, -30),
    farmL:  degQuat(-118, 0, 0),
    farmR:  degQuat(-114, 0, 0),
    thighL: degQuat(-14, 0, 6),
    thighR: degQuat(-8, 0, -5),
    shinL:  degQuat(34, 0, 0),
    shinR:  degQuat(22, 0, 0),
    footL:  degQuat(28, 0, 0),
    footR:  degQuat(24, 0, 0)
  }),
  // Stage 2: Heavy Arm Push-Up Lifting Chest Off Ground & Lead Boot Sweeping Forward
  Object.freeze({
    pelvis: degQuat(40, -10, -4),
    spine:  degQuat(14, 10, 4),
    head:   degQuat(-46, 0, 0),
    uarmL:  degQuat(-68, 4, 16),
    uarmR:  degQuat(-62, -6, -20),
    farmL:  degQuat(-24, 0, 0),
    farmR:  degQuat(-32, 0, 0),
    thighL: degQuat(-104, 0, 10),
    thighR: degQuat(-46, 0, -8),
    shinL:  degQuat(112, 0, 0),
    shinR:  degQuat(98, 0, 0),
    footL:  degQuat(-10, 0, 0),
    footR:  degQuat(38, 0, 0)
  }),
  // Stage 3: Samurai Half-Kneel / Combat Lunge (Left hand presses knee for leverage, Right arm clears)
  Object.freeze({
    pelvis: degQuat(16, -12, 3),
    spine:  degQuat(24, 12, -2),
    head:   degQuat(-32, 0, 0),
    uarmL:  degQuat(-44, -10, 14),
    uarmR:  degQuat(16, -8, -24),
    farmL:  degQuat(-46, 0, 0),
    farmR:  degQuat(-62, 0, 0),
    thighL: degQuat(-90, 0, 8),
    thighR: degQuat(-10, 0, -6),
    shinL:  degQuat(88, 0, 0),
    shinR:  degQuat(94, 0, 0),
    footL:  degQuat(-6, 0, 0),
    footR:  degQuat(38, 0, 0)
  }),
  // Stage 4: Weighted Quadriceps Drive Upward Crest
  Object.freeze({
    pelvis: degQuat(5, -3, 1),
    spine:  degQuat(8, 3, -1),
    head:   degQuat(-10, 0, 0),
    uarmL:  degQuat(6, 0, 12),
    uarmR:  degQuat(-5, 0, -14),
    farmL:  degQuat(-24, 0, 0),
    farmR:  degQuat(-28, 0, 0),
    thighL: degQuat(-10, 0, 4),
    thighR: degQuat(-14, 0, -3),
    shinL:  degQuat(14, 0, 0),
    shinR:  degQuat(22, 0, 0),
    footL:  degQuat(-4, 0, 0),
    footR:  degQuat(4, 0, 0)
  }),
  // Stage 5: Poised Breath Settle
  READY_STANCE_POSE
]);

// --- 2. SUPINE (FACE-UP) CHOREOGRAPHY: Arm Plant -> Head Crunch -> Body Lift -> Stand ---
const SUPINE_TIMES = Object.freeze([0.0, 0.24, 0.52, 0.76, 0.92, 1.00]);
const SUPINE_PELVIS_POS_R = Object.freeze([
  [-0.055 * SCALE, 0.23 * SCALE, -0.02 * SCALE], // Stage 1: arm plants behind hip, head crunches forward!
  [-0.065 * SCALE, 0.49 * SCALE, -0.09 * SCALE], // Stage 2: pinned posting arm lifts torso/hips & sweeps leg
  [0.038 * SCALE, 0.65 * SCALE, 0.055 * SCALE],  // Stage 3: athletic lunge forward over planted lead boot
  [0.01 * SCALE, 0.968 * SCALE, 0.018 * SCALE],  // Stage 4: weighted quad drive upward crest
  [0.00, 0.95 * SCALE, 0.00]                     // Stage 5: poised settle
]);
const SUPINE_PELVIS_POS_L = Object.freeze(
  SUPINE_PELVIS_POS_R.map(p => Object.freeze([-p[0], p[1], p[2]]))
);
const SUPINE_STAGE_POWERS = Object.freeze([0.90, 1.20, 0.95, 0.88, 1.0]);

const SUPINE_POSES_R = Object.freeze([
  // Stage 1: Posting Arm Reaches Down & Plants Beside Hip FIRST + Head Crunches Up Forward!
  Object.freeze({
    pelvis: degQuat(-54, 14, 30),
    spine:  degQuat(34, -12, -12),
    head:   degQuat(32, -10, -10),
    uarmR:  degQuat(42, -18, -36),
    farmR:  degQuat(-78, 0, 0),
    uarmL:  degQuat(-64, 18, 22),
    farmL:  degQuat(-46, 0, 0),
    thighL: degQuat(-90, 0, 14),
    shinL:  degQuat(108, 0, 0),
    footL:  degQuat(4, 0, 0),
    thighR: degQuat(-52, 0, -12),
    shinR:  degQuat(86, 0, 0),
    footR:  degQuat(16, 0, 0)
  }),
  // Stage 2: Ground-Pinned Arm Pushes Head & Body Off Turf (Technical Stand-Up Base Sweep!)
  Object.freeze({
    pelvis: degQuat(18, 22, 18),
    spine:  degQuat(26, -20, -12),
    head:   degQuat(-26, 6, -8),
    uarmR:  degQuat(30, -14, -26),
    farmR:  degQuat(-16, 0, 0),
    uarmL:  degQuat(-48, 12, 24),
    farmL:  degQuat(-54, 0, 0),
    thighL: degQuat(-98, 0, 12),
    shinL:  degQuat(96, 0, 0),
    footL:  degQuat(-6, 0, 0),
    thighR: degQuat(10, 0, -14),
    shinR:  degQuat(96, 0, 0),
    footR:  degQuat(36, 0, 0)
  }),
  // Stage 3: Combat Lunge Plant (Posting palm releases earth, weight shifts onto front boot)
  Object.freeze({
    pelvis: degQuat(16, 10, 4),
    spine:  degQuat(24, -10, -4),
    head:   degQuat(-30, 0, 0),
    uarmL:  degQuat(-36, -8, 16),
    farmL:  degQuat(-56, 0, 0),
    uarmR:  degQuat(14, -6, -22),
    farmR:  degQuat(-60, 0, 0),
    thighL: degQuat(-86, 0, 8),
    shinL:  degQuat(84, 0, 0),
    footL:  degQuat(-6, 0, 0),
    thighR: degQuat(-8, 0, -6),
    shinR:  degQuat(88, 0, 0),
    footR:  degQuat(36, 0, 0)
  }),
  // Stage 4: Weighted Quadriceps Drive & Twist Unwind
  Object.freeze({
    pelvis: degQuat(5, 3, 1),
    spine:  degQuat(8, -3, -1),
    head:   degQuat(-10, 0, 0),
    uarmL:  degQuat(-6, 0, 12),
    uarmR:  degQuat(6, 0, -12),
    farmL:  degQuat(-24, 0, 0),
    farmR:  degQuat(-24, 0, 0),
    thighL: degQuat(-10, 0, 4),
    shinL:  degQuat(14, 0, 0),
    footL:  degQuat(-4, 0, 0),
    thighR: degQuat(-14, 0, -3),
    shinR:  degQuat(20, 0, 0),
    footR:  degQuat(4, 0, 0)
  }),
  // Stage 5: Poised Breath Settle
  READY_STANCE_POSE
]);

const SUPINE_POSES_L = Object.freeze(SUPINE_POSES_R.map(p => Object.freeze(mirrorPoseX(p))));

// Orientation-specific anatomical phase lead/lag (Zero-GC):
// - Prone (Face-Down): Arms move FIRST to plant on dirt (+0.075), Head lifts (+0.055), Pelvis/Spine follow heavy!
const PRONE_PHASE_LEAD = Object.freeze({
  uarmL:  0.078,
  farmL:  0.082,
  uarmR:  0.068,
  farmR:  0.072,
  head:   0.058,
  spine: -0.024,
  pelvis: -0.032,
  thighL: 0.004,
  shinL: -0.004,
  footL: -0.008,
  thighR: 0.002,
  shinR: -0.004,
  footR: -0.008
});

// - Supine (Face-Up): Posting Arm reaches ground FIRST (+0.085), Head crunches SECOND (+0.068), Spine (+0.015), Pelvis LAST (-0.030)!
const SUPINE_PHASE_LEAD = Object.freeze({
  uarmR:  0.086,
  farmR:  0.088,
  uarmL:  0.076,
  farmL:  0.078,
  head:   0.068,
  spine:  0.016,
  pelvis: -0.030,
  thighL: 0.018,
  shinL:  0.012,
  footL:  0.004,
  thighR: 0.008,
  shinR:  0.004,
  footR: -0.004
});

const _FLOOR_CHECK_BONES = Object.freeze(['footL', 'footR', 'shinL', 'shinR', 'farmL', 'farmR']);

export class GetUpController {
  /**
   * @param {HumanoidSkeleton} skeleton
   * @param {Object} [options]
   */
  constructor(skeleton, options = {}) {
    this.skeleton = skeleton;
    this.definitions = skeleton.definitions;

    this.options = {
      proneDuration: 2.75,        // Weighty arm-first push-up recovery when passive (~2.75s)
      supineDuration: 2.85,       // Weighty arm -> head -> body stand-up when passive (~2.85s)
      urgentSpeedMult: 1.58,      // Holding WASD / Space scrambles up briskly (~1.75–1.80s, never hard-locked!)
      earlyUnlockProgress: 0.82,  // Smoothly releases control once legs are driving upright if player inputs movement
      duration: 2.80,             // Legacy fallback override
      ...options
    };

    // Analytical 2-Bone Arm IK for world-pinned ground push-up palms (Zero-GC)
    this.armIK = new TwoBoneIKSolver(0.30 * SCALE, 0.24 * SCALE, { bendBackward: true });

    this.active = false;
    this.progress = 0;
    this.isProne = true;
    this.rollSide = 1;
    this.activeDuration = this.options.proneDuration;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;
    this._urgentBlend = 0.0;

    // Ground-pinned palm world anchors captured when hands plant onto dirt!
    this._leftPalmPinned = false;
    this._rightPalmPinned = false;
    this._leftPalmAnchor = new THREE.Vector3();
    this._rightPalmAnchor = new THREE.Vector3();
    this.activeArmIkWeight = 0.0; // Exposed telemetry for verification

    // Captured start pose
    this.startQuaternions = {};
    this.startPelvisOffset = new THREE.Vector3();
    this.onComplete = null;
    this.onStep = null;

    for (const def of this.definitions) {
      this.startQuaternions[def.name] = new THREE.Quaternion();
    }
  }

  /**
   * Begins orientation-aware biomechanical recovery from the exact settled ragdoll pose.
   */
  start(poseData, targetYaw, onComplete = null, onStep = null) {
    this.progress = 0;
    this.active = true;
    this.onComplete = onComplete;
    this.onStep = onStep;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;
    this._urgentBlend = 0.0;
    this._leftPalmPinned = false;
    this._rightPalmPinned = false;
    this.activeArmIkWeight = 0.0;

    const skel = this.skeleton;
    const invRootYaw = _qA.setFromAxisAngle(_axisY, -targetYaw);

    // Detect Prone (face-down) vs Supine (face-up) AND natural roll side from fallen pelvis orientation
    _forwardVec.set(0, 0, 1).applyQuaternion(poseData.pelvisRotation);
    _rightVec.set(-1, 0, 0).applyQuaternion(poseData.pelvisRotation); // Character Right is -X
    this.isProne = _forwardVec.y < 0.0;
    this.rollSide = (_rightVec.y <= 0.0) ? 1 : -1;
    this.activeDuration = this.isProne
      ? (this.options.proneDuration || this.options.duration)
      : (this.options.supineDuration || this.options.duration);

    // Store starting quaternions relative to target facing yaw (zero pop from settled ragdoll!)
    for (const def of this.definitions) {
      const q = this.startQuaternions[def.name];
      if (poseData.quaternions && poseData.quaternions[def.name]) {
        q.copy(poseData.quaternions[def.name]);
      } else {
        q.identity();
      }
      if (def.name === 'pelvis') {
        q.premultiply(invRootYaw);
      }
    }

    // Relative pelvis start offset (clamped safely near ground so recovery never starts underground)
    this.startPelvisOffset.copy(poseData.pelvisPosition);
    this.startPelvisOffset.sub(skel.root.position).applyAxisAngle(_axisY, -targetYaw);
    this.startPelvisOffset.y = Math.max(0, this.startPelvisOffset.y);

    // The root has already moved to the feet this frame. Rebase the
    // pelvis immediately, before the camera or cloth sees the new root.
    const pelvis = skel.getBone('pelvis');
    pelvis.quaternion.copy(this.startQuaternions.pelvis);
    pelvis.position.copy(this.startPelvisOffset);
    skel.root.updateMatrixWorld(true);
  }

  /** Immediately aborts an in-progress get-up sequence. */
  cancel() {
    this.active = false;
    this.progress = 0;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;
    this._urgentBlend = 0.0;
    this._leftPalmPinned = false;
    this._rightPalmPinned = false;
    this.activeArmIkWeight = 0.0;
    this.onComplete = null;
    this.onStep = null;
  }

  /** @private */
  _evalBoneTrack(boneName, t, times, poses, powers, outQuat) {
    const u = clamp(t, 0.0, 1.0);
    let seg = 0;
    for (let i = 0; i < 5; i++) {
      if (u <= times[i + 1] || i === 4) {
        seg = i;
        break;
      }
    }
    const t0 = times[seg];
    const t1 = times[seg + 1];
    const localT = clamp((u - t0) / Math.max(1e-4, t1 - t0), 0.0, 1.0);
    const k = smoothEase(localT, powers[seg]);

    const srcQ = (seg === 0)
      ? (this.startQuaternions[boneName] || _identityQuat)
      : (poses[seg - 1][boneName] || _identityQuat);
    const dstQ = poses[seg][boneName] || _identityQuat;

    _qB.copy(dstQ);
    if (srcQ.dot(_qB) < 0) {
      _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
    }
    outQuat.copy(srcQ).slerp(_qB, k);
    return outQuat;
  }

  /**
   * Solves analytical 2-Bone Arm IK to lock a pushing palm firmly onto its exact world ground anchor
   * so the arm physically pushes the heavy Ronin torso upward off the earth (Zero-GC!).
   * @private
   */
  _applyGroundedPalmIK(side, anchorPos, ikWeight, rootY) {
    if (ikWeight <= 0.01) return;
    const skel = this.skeleton;
    const isLeft = (side === 'L');
    const uarm = skel.getBone(isLeft ? 'uarmL' : 'uarmR');
    const farm = skel.getBone(isLeft ? 'farmL' : 'farmR');
    const hand = skel.getBone(isLeft ? 'handL' : 'handR');
    const spine = skel.getBone('spine');
    if (!uarm || !farm || !hand) return;

    uarm.getWorldPosition(_shoulderW);
    farm.getWorldPosition(_elbowW);
    hand.getWorldPosition(_handW);

    // Clamp target within natural arm reach while keeping palm pressed firmly onto turf height!
    _handTargetW.copy(anchorPos);
    _handTargetW.y = rootY + 0.055 * SCALE;

    // Derive elbow bend pole cleanly from current FK elbow orientation + slight outward/rearward anatomical bias
    _elbowPoleW.subVectors(_elbowW, _shoulderW);
    _elbowPoleW.y += 0.25 * SCALE;
    if (_elbowPoleW.lengthSq() < 1e-4) {
      _elbowPoleW.set(isLeft ? 1 : -1, 0.5, -0.5);
    }
    _elbowPoleW.normalize();

    this.armIK.solve(_shoulderW, _handTargetW, _elbowPoleW, _armIkResult);

    if (spine) spine.getWorldQuaternion(_parentWorldQ);
    else _parentWorldQ.identity();
    _invParentQ.copy(_parentWorldQ).invert();
    _ikUpperQ.multiplyQuaternions(_invParentQ, _armIkResult.upperWorldQuaternion);

    _uarmWorldQ.copy(_armIkResult.upperWorldQuaternion);
    _invUarmQ.copy(_uarmWorldQ).invert();
    _ikLowerQ.multiplyQuaternions(_invUarmQ, _armIkResult.lowerWorldQuaternion);

    // Shortest-arc slerp blend between FK and Ground-Pinned Arm IK (smooth plant & smooth lift-off!)
    if (uarm.quaternion.dot(_ikUpperQ) < 0) {
      _ikUpperQ.set(-_ikUpperQ.x, -_ikUpperQ.y, -_ikUpperQ.z, -_ikUpperQ.w);
    }
    if (farm.quaternion.dot(_ikLowerQ) < 0) {
      _ikLowerQ.set(-_ikLowerQ.x, -_ikLowerQ.y, -_ikLowerQ.z, -_ikLowerQ.w);
    }
    uarm.quaternion.slerp(_ikUpperQ, ikWeight);
    farm.quaternion.slerp(_ikLowerQ, ikWeight);
  }

  /**
   * Updates orientation-aware get-up animation with Ground-Pinned Arm IK, overlapping
   * anatomical timing, and responsive non-hard-locked recovery speed.
   *
   * @param {number} dt - Timestep in seconds
   * @param {boolean} [hasUrgentInput=false] - True when player presses movement/jump/sprint to scramble up faster
   * @returns {boolean} True if get-up is still active
   */
  update(dt, hasUrgentInput = false) {
    if (!this.active) return false;

    const h = Math.min(Math.max(dt || 0, 0.0001), 0.05);
    const targetUrgent = hasUrgentInput ? 1.0 : 0.0;
    this._urgentBlend += (targetUrgent - this._urgentBlend) * (1.0 - Math.exp(-8.0 * h));
    const speedMult = lerp(1.0, this.options.urgentSpeedMult || 1.58, this._urgentBlend);

    this.progress += (h * speedMult) / Math.max(0.25, this.activeDuration);
    const p = Math.min(this.progress, 1.0);

    const skel = this.skeleton;
    const pelvisBone = skel.getBone('pelvis');

    const times = this.isProne ? PRONE_TIMES : SUPINE_TIMES;
    const poses = this.isProne
      ? PRONE_POSES
      : (this.rollSide > 0 ? SUPINE_POSES_R : SUPINE_POSES_L);
    const pelvisTrack = this.isProne
      ? PRONE_PELVIS_POS
      : (this.rollSide > 0 ? SUPINE_PELVIS_POS_R : SUPINE_PELVIS_POS_L);
    const powers = this.isProne ? PRONE_STAGE_POWERS : SUPINE_STAGE_POWERS;
    const phaseLead = this.isProne ? PRONE_PHASE_LEAD : SUPINE_PHASE_LEAD;

    const overlapTaper = Math.sin(p * Math.PI);

    // 1. Evaluate every bone with orientation-specific biological lead/lag
    //    (Prone: Arms -> Head -> Body; Supine: Posting Arm -> Head Crunch -> Spine -> Pelvis)
    for (let i = 0, len = this.definitions.length; i < len; i++) {
      const name = this.definitions[i].name;
      const bone = skel.getBone(name);
      if (!bone) continue;

      const lead = (phaseLead[name] || 0.0) * overlapTaper;
      const boneT = clamp(p + lead, 0.0, 1.0);
      this._evalBoneTrack(name, boneT, times, poses, powers, _qOut);
      bone.quaternion.copy(_qOut);
    }

    // 2. Evaluate multi-stage 3D pelvis trajectory + subtle physical push-up muscular effort wave
    if (pelvisBone) {
      let seg = 0;
      for (let i = 0; i < 5; i++) {
        if (p <= times[i + 1] || i === 4) {
          seg = i;
          break;
        }
      }
      const localT = clamp((p - times[seg]) / Math.max(1e-4, times[seg + 1] - times[seg]), 0.0, 1.0);
      const k = smoothEase(localT, powers[seg]);

      if (seg === 0) {
        _v1.copy(this.startPelvisOffset);
      } else {
        const pPrev = pelvisTrack[seg - 1];
        _v1.set(pPrev[0], pPrev[1], pPrev[2]);
      }
      const pNext = pelvisTrack[seg];
      _v2.set(pNext[0], pNext[1], pNext[2]);
      pelvisBone.position.lerpVectors(_v1, _v2, k);

      // Subtle heavy push-up effort micro-wave during arm press (Stage 2) & quad drive (Stage 4)
      if (p > 0.22 && p < 0.52) {
        const pressU = (p - 0.22) / 0.30;
        pelvisBone.position.y -= Math.sin(pressU * Math.PI * 2.0) * 0.007 * SCALE * (1.0 - pressU * 0.5);
      } else if (p > 0.52 && p < 0.90) {
        const effortT = (p - 0.52) / 0.38;
        pelvisBone.position.y += Math.sin(effortT * Math.PI) * 0.014 * SCALE;
      }
    }

    // 3. Ground-Pinned Pushing Arm IK (locks palm solidly onto turf while arm lifts heavy torso!)
    skel.root.updateMatrixWorld(true);
    const rootY = skel.root.position.y;
    let armIkW = 0.0;
    if (p >= 0.14 && p <= 0.58) {
      const fadeIn = smoothEase((p - 0.14) / 0.09);
      const fadeOut = 1.0 - smoothEase((p - 0.46) / 0.12);
      armIkW = clamp(fadeIn * fadeOut, 0.0, 1.0) * 0.88;
    }
    this.activeArmIkWeight = armIkW;

    if (armIkW > 0.01) {
      if (this.isProne) {
        // Face-down: pin both palms (left primary push + right brace) on dirt during chest lift!
        if (!this._leftPalmPinned) {
          const hL = skel.getBone('handL');
          if (hL) {
            hL.getWorldPosition(this._leftPalmAnchor);
            this._leftPalmAnchor.y = rootY + 0.055 * SCALE;
            this._leftPalmPinned = true;
          }
        }
        if (!this._rightPalmPinned) {
          const hR = skel.getBone('handR');
          if (hR) {
            hR.getWorldPosition(this._rightPalmAnchor);
            this._rightPalmAnchor.y = rootY + 0.055 * SCALE;
            this._rightPalmPinned = true;
          }
        }
        if (this._leftPalmPinned) this._applyGroundedPalmIK('L', this._leftPalmAnchor, armIkW, rootY);
        if (this._rightPalmPinned) this._applyGroundedPalmIK('R', this._rightPalmAnchor, armIkW * 0.82, rootY);
      } else {
        // Face-up: pin the posting arm (Right if rollSide > 0, Left if rollSide < 0) behind/beside hip!
        const postSide = this.rollSide > 0 ? 'R' : 'L';
        const isPostLeft = (postSide === 'L');
        if (isPostLeft && !this._leftPalmPinned) {
          const hL = skel.getBone('handL');
          if (hL) {
            hL.getWorldPosition(this._leftPalmAnchor);
            this._leftPalmAnchor.y = rootY + 0.055 * SCALE;
            this._leftPalmPinned = true;
          }
        } else if (!isPostLeft && !this._rightPalmPinned) {
          const hR = skel.getBone('handR');
          if (hR) {
            hR.getWorldPosition(this._rightPalmAnchor);
            this._rightPalmAnchor.y = rootY + 0.055 * SCALE;
            this._rightPalmPinned = true;
          }
        }
        if (isPostLeft && this._leftPalmPinned) {
          this._applyGroundedPalmIK('L', this._leftPalmAnchor, armIkW, rootY);
        } else if (!isPostLeft && this._rightPalmPinned) {
          this._applyGroundedPalmIK('R', this._rightPalmAnchor, armIkW, rootY);
        }
      }
      skel.root.updateMatrixWorld(true);
    }

    // 4. Live Ground-Clearance Anti-Clipping Safety Clamp (Zero hands/knees/boots sinking underground!)
    if (pelvisBone) {
      let lowestLocalY = 10.0;
      for (let i = 0; i < _FLOOR_CHECK_BONES.length; i++) {
        const b = skel.getBone(_FLOOR_CHECK_BONES[i]);
        if (!b) continue;
        _vCheck.setFromMatrixPosition(b.matrixWorld);
        const ly = _vCheck.y - rootY;
        if (ly < lowestLocalY) lowestLocalY = ly;
      }
      const minClearance = 0.055 * SCALE;
      const endFade = p > 0.90 ? (1.0 - (p - 0.90) / 0.10) : 1.0;
      const targetLift = Math.max(0, minClearance - lowestLocalY, 0.14 * SCALE - pelvisBone.position.y) * endFade;
      const liftAlpha = 1.0 - Math.exp(-22.0 * h);
      this._floorLiftSmooth += (targetLift - this._floorLiftSmooth) * liftAlpha;
      if (this._floorLiftSmooth > 0.0005) {
        pelvisBone.position.y += this._floorLiftSmooth;
        skel.root.updateMatrixWorld(true);
      }
    }

    // 5. Foley cues: palm plant onto turf (~20% / ~48%) & heavy driving boot plant (~76%)
    if (!this._step1Fired && p >= 0.46) {
      this._step1Fired = true;
      this.onStep?.(this.rollSide > 0);
    }
    if (!this._step2Fired && p >= 0.76) {
      this._step2Fired = true;
      this.onStep?.(this.rollSide <= 0);
    }

    // 6. Non-Hard-Locked Early Control Release: if player actively pushes WASD/Space once rising past ~82%,
    //    seamlessly complete & hand off with C1 inertialization straight into Walk/Sprint/Jump!
    const earlyUnlock = Boolean(hasUrgentInput && p >= (this.options.earlyUnlockProgress || 0.82));
    if (this.progress >= 1.0 || earlyUnlock) {
      this.active = false;
      this.activeArmIkWeight = 0.0;
      const callback = this.onComplete;
      this.onComplete = null;
      this.onStep = null;
      callback?.();
      return false;
    }

    return true;
  }
}
