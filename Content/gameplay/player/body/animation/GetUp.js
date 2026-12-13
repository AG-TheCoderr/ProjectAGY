import * as THREE from 'three';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — GetUp.js
 *
 * Biomechanical Multi-Stage Martial Recovery Engine:
 * Transitions seamlessly from any settled ragdoll orientation (Prone, Supine, Left/Right Side)
 * into a poised standing athletic stance using overlapping anatomical timing, weight transfer,
 * martial-arts Technical Stand-Up mechanics, and live ground-clearance floor clamping.
 *
 * Prone Choreography (5 stages):
 *   0.00 -> 0.20: Head-Up Awareness & Palm Plant beside ribs
 *   0.20 -> 0.44: Push-Up Chest Lift, Hip Draw-Back & Lead Boot Sweep Forward
 *   0.44 -> 0.70: Athletic Half-Kneel Lunge (Hand-Off-Knee Leverage & Weight Transfer)
 *   0.70 -> 0.90: Quadriceps Drive & Elastic Rise Peak
 *   0.90 -> 1.00: Poised Breath Settle into Ready Stance
 *
 * Supine Choreography (5 stages, auto-mirrored to roll WITH body's settled lean):
 *   0.00 -> 0.24: Chin Tuck, Knee Draw & Side-Hip Roll onto Posting Arm
 *   0.24 -> 0.50: Technical Stand-Up Arm-Post & Base-Leg Sweep Under Hips
 *   0.50 -> 0.74: Combat Lunge Plant (Weight Forward Over Lead Boot)
 *   0.74 -> 0.91: Quadriceps Drive, Twist Unwind & Elastic Rise Peak
 *   0.91 -> 1.00: Poised Breath Settle into Ready Stance
 *
 * Guarantees zero per-frame heap allocations (all poses & scratch objects pre-allocated).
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
    // Mirroring left <-> right negates Y (yaw) and Z (roll), preserves X (pitch)
    out[name] = new THREE.Quaternion().setFromEuler(new THREE.Euler(e.x, -e.y, -e.z, 'XYZ'));
  }
  return out;
}

// Weighted smooth ease-in-out (heavier start push, crisp middle, cushioned arrival)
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

// Final poised athletic ready stance (avoids stiff T-pose / locked-knee pop into idle)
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

// --- 1. PRONE (FACE-DOWN) CHOREOGRAPHY ---
const PRONE_TIMES = Object.freeze([0.0, 0.20, 0.44, 0.70, 0.90, 1.00]);
const PRONE_PELVIS_POS = Object.freeze([
  [0.00, 0.22 * SCALE, -0.04 * SCALE], // Stage 1: flat palm-plant gather
  [0.02 * SCALE, 0.48 * SCALE, -0.14 * SCALE], // Stage 2: push-up & hip draw-back
  [0.045 * SCALE, 0.64 * SCALE, 0.05 * SCALE], // Stage 3: half-kneel lunge over lead boot
  [0.01 * SCALE, 0.968 * SCALE, 0.018 * SCALE], // Stage 4: quad drive upward crest
  [0.00, 0.95 * SCALE, 0.00]                    // Stage 5: poised settle
]);
const PRONE_STAGE_POWERS = Object.freeze([0.92, 1.08, 0.95, 0.88, 1.0]);

const PRONE_POSES = Object.freeze([
  // Stage 1: Head-Up Awareness & Palm Plant beside ribs (still low, pelvis pitched ~68° prone)
  Object.freeze({
    pelvis: degQuat(68, -4, -5),
    spine:  degQuat(-16, 4, 3),
    head:   degQuat(-42, 0, 0),
    uarmL:  degQuat(-28, 6, 28),
    uarmR:  degQuat(-24, -6, -28),
    farmL:  degQuat(-112, 0, 0),
    farmR:  degQuat(-110, 0, 0),
    thighL: degQuat(-16, 0, 6),
    thighR: degQuat(-8, 0, -5),
    shinL:  degQuat(38, 0, 0),
    shinR:  degQuat(24, 0, 0),
    footL:  degQuat(28, 0, 0),
    footR:  degQuat(24, 0, 0)
  }),
  // Stage 2: Push-Up Chest Lift & Lead Left Boot Sweeping Flat Under Body
  Object.freeze({
    pelvis: degQuat(42, -10, -4),
    spine:  degQuat(12, 10, 4),
    head:   degQuat(-44, 0, 0),
    uarmL:  degQuat(-64, 4, 18),
    uarmR:  degQuat(-58, -6, -22),
    farmL:  degQuat(-30, 0, 0),
    farmR:  degQuat(-36, 0, 0),
    thighL: degQuat(-102, 0, 10),
    thighR: degQuat(-44, 0, -8),
    shinL:  degQuat(110, 0, 0),
    shinR:  degQuat(96, 0, 0),
    footL:  degQuat(-10, 0, 0),
    footR:  degQuat(36, 0, 0)
  }),
  // Stage 3: Samurai Half-Kneel / Combat Lunge (Left hand presses knee for leverage, Right arm clears)
  Object.freeze({
    pelvis: degQuat(16, -12, 3),
    spine:  degQuat(22, 12, -2),
    head:   degQuat(-32, 0, 0),
    uarmL:  degQuat(-40, -10, 14),
    uarmR:  degQuat(14, -8, -24),
    farmL:  degQuat(-48, 0, 0),
    farmR:  degQuat(-64, 0, 0),
    thighL: degQuat(-88, 0, 8),
    thighR: degQuat(-10, 0, -6),
    shinL:  degQuat(86, 0, 0),
    shinR:  degQuat(92, 0, 0),
    footL:  degQuat(-6, 0, 0),
    footR:  degQuat(38, 0, 0)
  }),
  // Stage 4: Quadriceps Drive Upward Crest (Trailing leg stepping under hips, torso rising tall)
  Object.freeze({
    pelvis: degQuat(5, -3, 1),
    spine:  degQuat(7, 3, -1),
    head:   degQuat(-9, 0, 0),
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

// --- 2. SUPINE (FACE-UP) MARTIAL TECHNICAL STAND-UP (Roll Right by Default, Mirrored Auto for Left!) ---
const SUPINE_TIMES = Object.freeze([0.0, 0.24, 0.50, 0.74, 0.91, 1.00]);
const SUPINE_PELVIS_POS_R = Object.freeze([
  [-0.05 * SCALE, 0.24 * SCALE, -0.02 * SCALE], // Stage 1: chin tuck & roll onto right hip/elbow
  [-0.06 * SCALE, 0.48 * SCALE, -0.08 * SCALE], // Stage 2: right arm post & left-foot/right-leg sweep
  [0.035 * SCALE, 0.65 * SCALE, 0.05 * SCALE],  // Stage 3: athletic lunge forward over planted left foot
  [0.01 * SCALE, 0.968 * SCALE, 0.018 * SCALE], // Stage 4: quad drive upward crest
  [0.00, 0.95 * SCALE, 0.00]                    // Stage 5: poised settle
]);
const SUPINE_PELVIS_POS_L = Object.freeze(
  SUPINE_PELVIS_POS_R.map(p => Object.freeze([-p[0], p[1], p[2]]))
);
const SUPINE_STAGE_POWERS = Object.freeze([0.95, 1.10, 0.94, 0.88, 1.0]);

const SUPINE_POSES_R = Object.freeze([
  // Stage 1: Chin Tuck, Knee Draw & Roll onto Right Hip + Right Arm Brace Behind Hip
  Object.freeze({
    pelvis: degQuat(-46, 16, 34),
    spine:  degQuat(30, -14, -14),
    head:   degQuat(24, -10, -12),
    uarmR:  degQuat(36, -16, -34),
    farmR:  degQuat(-74, 0, 0),
    uarmL:  degQuat(-58, 18, 22),
    farmL:  degQuat(-42, 0, 0),
    thighL: degQuat(-88, 0, 14),
    shinL:  degQuat(106, 0, 0),
    footL:  degQuat(4, 0, 0),
    thighR: degQuat(-50, 0, -12),
    shinR:  degQuat(84, 0, 0),
    footR:  degQuat(16, 0, 0)
  }),
  // Stage 2: Technical Stand-Up Arm-Post (Right arm straightens lifting hips, Right leg sweeps back under!)
  Object.freeze({
    pelvis: degQuat(18, 22, 18),
    spine:  degQuat(24, -20, -12),
    head:   degQuat(-26, 6, -8),
    uarmR:  degQuat(28, -14, -28),
    farmR:  degQuat(-20, 0, 0),
    uarmL:  degQuat(-46, 12, 24),
    farmL:  degQuat(-54, 0, 0),
    thighL: degQuat(-96, 0, 12),
    shinL:  degQuat(94, 0, 0),
    footL:  degQuat(-6, 0, 0),
    thighR: degQuat(10, 0, -14),
    shinR:  degQuat(96, 0, 0),
    footR:  degQuat(36, 0, 0)
  }),
  // Stage 3: Combat Lunge Plant (Posting hand lifts off ground, weight shifts forward onto planted Left boot!)
  Object.freeze({
    pelvis: degQuat(16, 10, 4),
    spine:  degQuat(22, -10, -4),
    head:   degQuat(-30, 0, 0),
    uarmL:  degQuat(-32, -8, 16),
    farmL:  degQuat(-56, 0, 0),
    uarmR:  degQuat(12, -6, -22),
    farmR:  degQuat(-60, 0, 0),
    thighL: degQuat(-84, 0, 8),
    shinL:  degQuat(82, 0, 0),
    footL:  degQuat(-6, 0, 0),
    thighR: degQuat(-8, 0, -6),
    shinR:  degQuat(88, 0, 0),
    footR:  degQuat(36, 0, 0)
  }),
  // Stage 4: Quadriceps Drive & Twist Unwind Crest
  Object.freeze({
    pelvis: degQuat(5, 3, 1),
    spine:  degQuat(7, -3, -1),
    head:   degQuat(-9, 0, 0),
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

// Per-bone biological phase overlap offsets (Disney Principle: Overlapping Action)
// Head leads awareness, arms reach & plant ahead of hips, spine has subtle organic follow-through!
const BONE_PHASE_LEAD = Object.freeze({
  head:   0.060,
  uarmL:  0.032,
  uarmR:  0.032,
  farmL:  0.038,
  farmR:  0.038,
  pelvis: 0.000,
  spine: -0.022,
  thighL: 0.004,
  thighR: 0.004,
  shinL: -0.004,
  shinR: -0.004,
  footL: -0.008,
  footR: -0.008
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
      proneDuration: 1.32,   // Deliberate athletic shinobi push-up & lunge rise (s)
      supineDuration: 1.38,  // Martial-arts Technical Stand-Up roll & rise (s)
      duration: 1.35,        // Legacy fallback override if explicitly specified
      ...options
    };

    this.active = false;
    this.progress = 0;
    this.isProne = true;
    this.rollSide = 1; // +1 = roll onto Right arm/hip, -1 = roll onto Left arm/hip
    this.activeDuration = this.options.proneDuration;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;

    // Captured start pose
    this.startQuaternions = {};
    this.startPelvisOffset = new THREE.Vector3();
    this.onComplete = null;
    this.onStep = null;

    // Pre-allocate start quaternions for zero allocations
    for (const def of this.definitions) {
      this.startQuaternions[def.name] = new THREE.Quaternion();
    }
  }

  /**
   * Begins the multi-stage biomechanical recovery sequence from the exact settled ragdoll pose.
   * @param {Object} poseData - { quaternions, pelvisPosition, pelvisTranslation, pelvisRotation }
   * @param {number} targetYaw - Yaw angle to face
   * @param {Function} [onComplete] - Callback when poised standing stance is reached
   * @param {Function} [onStep] - Optional foley callback (isLeftFoot) on ground plant & drive steps
   */
  start(poseData, targetYaw, onComplete = null, onStep = null) {
    this.progress = 0;
    this.active = true;
    this.onComplete = onComplete;
    this.onStep = onStep;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;

    const skel = this.skeleton;
    const invRootYaw = _qA.setFromAxisAngle(_axisY, -targetYaw);

    // Detect Prone (face-down) vs Supine (face-up) AND natural roll side from fallen pelvis orientation
    _forwardVec.set(0, 0, 1).applyQuaternion(poseData.pelvisRotation);
    _rightVec.set(-1, 0, 0).applyQuaternion(poseData.pelvisRotation); // Character Right is -X
    this.isProne = _forwardVec.y < 0.0;
    // Roll toward whichever shoulder/hip is already closer to the ground!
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
    this.startPelvisOffset.y = Math.max(0.14 * SCALE, this.startPelvisOffset.y);
  }

  /**
   * Immediately aborts an in-progress get-up sequence (e.g. on teleport or respawn).
   */
  cancel() {
    this.active = false;
    this.progress = 0;
    this._floorLiftSmooth = 0.0;
    this._step1Fired = false;
    this._step2Fired = false;
    this.onComplete = null;
    this.onStep = null;
  }

  /**
   * Evaluates a single bone's rotation at normalized time `t` along a 5-stage pose track (Zero-GC).
   * @private
   */
  _evalBoneTrack(boneName, t, times, poses, powers, outQuat) {
    const u = clamp(t, 0.0, 1.0);
    // Locate active stage segment [idx, idx+1] among 5 segments (times length = 6)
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
    // Ensure shortest-arc quaternion slerp (prevents 360° limb spin flips from arbitrary ragdoll poses!)
    if (srcQ.dot(_qB) < 0) {
      _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
    }
    outQuat.copy(srcQ).slerp(_qB, k);
    return outQuat;
  }

  /**
   * Updates multi-stage biomechanical get-up animation with overlapping bone timing
   * and live ground-clearance floor clamping.
   * @param {number} dt - Timestep in seconds
   * @returns {boolean} True if get-up is still active
   */
  update(dt) {
    if (!this.active) return false;

    const h = Math.min(Math.max(dt || 0, 0.0001), 0.05);
    this.progress += h / Math.max(0.25, this.activeDuration);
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

    // Taper overlapping phase offsets smoothly to 0 at p=0 (exact ragdoll start) and p=1 (clean finish)
    const overlapTaper = Math.sin(p * Math.PI);

    // 1. Evaluate every bone with biological phase lead/lag (head -> hands -> pelvis/legs -> spine follow-through)
    for (let i = 0, len = this.definitions.length; i < len; i++) {
      const name = this.definitions[i].name;
      const bone = skel.getBone(name);
      if (!bone) continue;

      const lead = (BONE_PHASE_LEAD[name] || 0.0) * overlapTaper;
      const boneT = clamp(p + lead, 0.0, 1.0);
      this._evalBoneTrack(name, boneT, times, poses, powers, _qOut);
      bone.quaternion.copy(_qOut);
    }

    // 2. Evaluate multi-stage 3D pelvis trajectory (includes backward hip draw, lateral weight shift & rise crest!)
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

      // Subtle muscular effort breath-rise micro-curve during heavy quad push (Stage 3 -> 4)
      if (p > 0.45 && p < 0.90) {
        const effortT = (p - 0.45) / 0.45;
        pelvisBone.position.y += Math.sin(effortT * Math.PI) * 0.012 * SCALE;
      }
    }

    // 3. Live Ground-Clearance Anti-Clipping Safety Clamp (Zero hands/knees/boots sinking underground!)
    skel.root.updateMatrixWorld(true);
    if (pelvisBone) {
      const rootY = skel.root.position.y;
      let lowestLocalY = 10.0;
      for (let i = 0; i < _FLOOR_CHECK_BONES.length; i++) {
        const b = skel.getBone(_FLOOR_CHECK_BONES[i]);
        if (!b) continue;
        _vCheck.setFromMatrixPosition(b.matrixWorld);
        const ly = _vCheck.y - rootY;
        if (ly < lowestLocalY) lowestLocalY = ly;
      }
      const minClearance = 0.055 * SCALE;
      // Taper safety lift gently off in final 8% so standing pelvis settles accurately at 0.95*SCALE
      const endFade = p > 0.92 ? (1.0 - (p - 0.92) / 0.08) : 1.0;
      const targetLift = Math.max(0.0, minClearance - lowestLocalY) * endFade;
      const liftAlpha = 1.0 - Math.exp(-22.0 * h);
      this._floorLiftSmooth += (targetLift - this._floorLiftSmooth) * liftAlpha;
      if (this._floorLiftSmooth > 0.0005) {
        pelvisBone.position.y += this._floorLiftSmooth;
        skel.root.updateMatrixWorld(true);
      }
    }

    // 4. Subtle foley step triggers (lead foot/hand plant & standing drive step)
    if (!this._step1Fired && p >= 0.44) {
      this._step1Fired = true;
      this.onStep?.(this.rollSide > 0);
    }
    if (!this._step2Fired && p >= 0.76) {
      this._step2Fired = true;
      this.onStep?.(this.rollSide <= 0);
    }

    if (this.progress >= 1.0) {
      this.active = false;
      const callback = this.onComplete;
      this.onComplete = null;
      this.onStep = null;
      callback?.();
      return false;
    }

    return true;
  }
}
