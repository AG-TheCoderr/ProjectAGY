import * as THREE from 'three';
import { TwoBoneIKSolver } from './TwoBoneIK.js';
import { CollisionGroups } from '../physics/CollisionGroups.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — FootIK.js
 *
 * World-Locked Step-Driven Foot Placement & Contact-Strike Sprint IK:
 * - Walk / Jog / Stop / Turn-in-Place: True world-space stance pinning ('PLANTED' <-> 'SWING')
 *   so planted feet stay nailed to exact 3D terrain coordinates with zero foot skating.
 * - Anatomical heel-strike -> flat-foot load -> toe-off plantarflexion roll + push-off surge signal.
 * - Velocity-predicted asymmetric swing arcs with mid-swing terrain clearance over stairs & ramps.
 * - High-Speed Bounding Sprint: Per-leg Contact-Strike Window locks each striking forefoot to real
 *   world terrain for ground compression & explosive push-off while the opposite leg flies freely
 *   in athletic bounding FK.
 * - Ground-Aware Slide Foot IK: Preserved seamlessly at all slide speeds on flat & 30°+ slopes.
 * - Zero heap allocations per frame via module-level scratch instances.
 */

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const TWO_PI = Math.PI * 2.0;

function _wrapAngle(a) {
  let r = a;
  while (r > Math.PI) r -= TWO_PI;
  while (r < -Math.PI) r += TWO_PI;
  return r;
}

function _smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Pre-allocated scratch instances for zero per-frame garbage collection
const _hipPos = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _poleVec = new THREE.Vector3();
const _fwdDir = new THREE.Vector3();
const _sideDir = new THREE.Vector3();
const _predSideDir = new THREE.Vector3();
const _footFwdDir = new THREE.Vector3();
const _velDir = new THREE.Vector3();
const _slideFwd = new THREE.Vector3();
const _slideSide = new THREE.Vector3();
const _activeFwd = new THREE.Vector3();
const _activeSide = new THREE.Vector3();
const _slidePole = new THREE.Vector3();
const _footPitchQuat = new THREE.Quaternion();
const _axisYLocal = new THREE.Vector3(0, 1, 0);
const _axisXLocal = new THREE.Vector3(1, 0, 0);
const _tangentFwd = new THREE.Vector3();
const _tangentRight = new THREE.Vector3();
const _soleMat = new THREE.Matrix4();
const _targetFootQuat = new THREE.Quaternion();
const _parentWorldQuat = new THREE.Quaternion();
const _invParentQuat = new THREE.Quaternion();
const _targetThighQuat = new THREE.Quaternion();
const _targetShinQuat = new THREE.Quaternion();
const _targetFootLocalQuat = new THREE.Quaternion();
const _ankleWorldScratch = new THREE.Vector3();
const _SIDES = Object.freeze(['L', 'R']);

// Reusable probe result object
const _probeResult = {
  hit: false,
  groundY: 0,
  normal: new THREE.Vector3(0, 1, 0)
};

const _midProbeResult = {
  hit: false,
  groundY: 0,
  normal: new THREE.Vector3(0, 1, 0)
};

export class FootIKSystem {
  /**
   * @param {Object} RAPIER - Initialized Rapier3D module
   * @param {Object} world - Rapier3D World instance
   * @param {HumanoidSkeleton} skeleton - HumanoidSkeleton instance
   * @param {Object} [options]
   */
  constructor(RAPIER, world, skeleton, options = {}) {
    this.R = RAPIER;
    this.world = world;
    this.skeleton = skeleton;

    this.options = {
      ankleHeight: 0.09 * SCALE,          // Rest height of ankle joint above foot bottom
      thighLength: 0.42 * SCALE,          // Rest length of thigh (0.93 - 0.51 = 0.42m * SCALE)
      shinLength: 0.42 * SCALE,           // Rest length of shin (0.51 - 0.09 = 0.42m * SCALE)
      stanceWidth: 0.094 * SCALE,         // Anatomical hip-aligned lateral foot spacing (eliminates duck stance)
      rayOriginOffset: 0.90 * SCALE,      // Cast from hip/pelvis reference so raycast origin never starts beneath slopes
      rayLength: 2.15 * SCALE,            // Downward probe distance to reach terrain below
      stepLift: 0.16 * SCALE,             // Max lift height during swing phase
      maxPelvisDrop: 0.35 * SCALE,        // Max pelvis descent on uneven ground
      footAlignSpeed: 18.0,               // Sole normal alignment smoothing rate
      pelvisSpeed: 14.0,                  // Pelvis height smoothing rate
      enableWorldPinning: true,           // True world-space stance locking (walk, stop, turn, sprint contact)
      onFootStrike: options.onFootStrike ?? null,
      enabled: true,
      ...options
    };

    // Analytical IK solver for legs
    this.solver = new TwoBoneIKSolver(this.options.thighLength, this.options.shinLength);

    // Pre-allocated Rapier Ray to avoid per-frame instantiation
    this.ray = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

    // Per-foot state
    // In this skeleton coordinate system: +Z is Forward, +X is Left, -X is Right
    this.feet = {
      L: this._createFootState('footL', 'shinL', 'thighL', 1),
      R: this._createFootState('footR', 'shinR', 'thighR', -1)
    };

    // IK Solver output targets
    this._ikResult = {
      upperWorldQuaternion: new THREE.Quaternion(),
      lowerWorldQuaternion: new THREE.Quaternion(),
      kneePosition: new THREE.Vector3(),
      kneeAngle: 0
    };

    // Dynamic vertical compensation & stepper coordination state
    this.pelvisOffset = 0.0;
    this._slidePelvisOffset = 0.0;
    this._reachSagOffset = 0.0;
    this.ikWeight = 1.0;
    this.stanceSideWeight = 0.0;          // +1 = weight over Left stance leg, -1 = Right, 0 = neutral
    this.liveStrideSplit = 0.0;           // +1 = Left foot forward / Right back, -1 = opposite (phase-locks arms & hips!)
    this.lastStepSide = 'R';
    this._wasGrounded = false;
    this._wasInSlide = false;
    this._wasInSprint = false;
    this._hasPrevRoot = false;
    this._prevRootPos = new THREE.Vector3();
    this._isWorldPinnedActive = false;
  }

  _createFootState(boneName, shinName, thighName, sideSign) {
    return {
      boneName,
      shinName,
      thighName,
      sideSign,
      state: 'PLANTED',                   // 'PLANTED' | 'SWING'
      groundY: 0,
      groundNormal: new THREE.Vector3(0, 1, 0),
      plantedPos: new THREE.Vector3(sideSign * 0.105 * SCALE, 0.09 * SCALE, 0),
      plantedNormal: new THREE.Vector3(0, 1, 0),
      swingStartPos: new THREE.Vector3(sideSign * 0.105 * SCALE, 0.09 * SCALE, 0),
      swingTargetPos: new THREE.Vector3(sideSign * 0.105 * SCALE, 0.09 * SCALE, 0),
      targetPos: new THREE.Vector3(sideSign * 0.105 * SCALE, 0.09 * SCALE, 0),
      worldQuat: new THREE.Quaternion(),
      swingProgress: 1.0,
      swingDuration: 0.22,
      swingLiftHeight: 0.16 * SCALE,
      contactTimer: 0.0,
      lastStepYaw: 0.0,
      footPitchOffset: 0.0,               // Heel-strike (-) -> flat (0) -> toe-off (+) pitch
      legIkWeight: 1.0,                   // Per-leg IK weight (allows sprint 1-leg contact + 1-leg flight!)
      inSprintContact: false,
      sprintContactStartU: 0.0,
      justPlanted: false,
      justLifted: false,
      hasGroundHit: true,
      initialized: false,
      pinnedInitialized: false
    };
  }

  /**
   * Resets foot targets and world-pinned stepper states to neutral standing pose.
   */
  reset() {
    this.pelvisOffset = 0.0;
    this._slidePelvisOffset = 0.0;
    this._reachSagOffset = 0.0;
    this.ikWeight = 1.0;
    this.stanceSideWeight = 0.0;
    this.liveStrideSplit = 0.0;
    this.lastStepSide = 'R';
    this._wasGrounded = false;
    this._wasInSlide = false;
    this._wasInSprint = false;
    this._hasPrevRoot = false;
    this._isWorldPinnedActive = false;
    for (const side of _SIDES) {
      const foot = this.feet[side];
      foot.state = 'PLANTED';
      foot.groundY = 0;
      foot.groundNormal.set(0, 1, 0);
      foot.plantedNormal.set(0, 1, 0);
      foot.worldQuat.identity();
      foot.swingProgress = 1.0;
      foot.contactTimer = 0.0;
      foot.footPitchOffset = 0.0;
      foot.legIkWeight = 1.0;
      foot.inSprintContact = false;
      foot.justPlanted = false;
      foot.justLifted = false;
      foot.hasGroundHit = true;
      foot.initialized = false;
      foot.pinnedInitialized = false;
    }
  }

  /**
   * Probes the ground beneath a world position (x, z) using Rapier raycasting.
   * Filters out everything except static WORLD geometry (stairs, terrain, props).
   *
   * @param {number} x - World X position
   * @param {number} startY - Top of raycast probe
   * @param {number} z - World Z position
   * @param {Object} out - Output destination { groundY, normal, hit }
   */
  probeGround(x, startY, z, out) {
    this.ray.origin.x = x;
    this.ray.origin.y = startY;
    this.ray.origin.z = z;

    // Cast downward ray using Rapier's query pipeline
    const hit = this.world.castRayAndGetNormal(
      this.ray,
      this.options.rayLength,
      true,
      0,
      CollisionGroups.GROUND_QUERY
    );

    if (hit) {
      out.hit = true;
      out.groundY = startY - (hit.timeOfImpact ?? hit.toi);
      out.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
    } else {
      out.hit = false;
      out.groundY = startY - this.options.rayOriginOffset;
      out.normal.set(0, 1, 0);
    }
  }

  /**
   * Snaps both feet onto real terrain directly beneath their home stance spots (spawn, landing, teleport).
   * @private
   */
  _snapFeetToTerrain(rootPos, visYaw, crouchY, landingLead = 0) {
    const stanceW = this.options.stanceWidth;
    const probeStartY = rootPos.y + this.options.rayOriginOffset;
    for (const side of _SIDES) {
      const foot = this.feet[side];
      const offset = foot.sideSign * landingLead;
      const hx = rootPos.x + _sideDir.x * (foot.sideSign * stanceW) + _fwdDir.x * offset;
      const hz = rootPos.z + _sideDir.z * (foot.sideSign * stanceW) + _fwdDir.z * offset;
      this.probeGround(hx, probeStartY, hz, _probeResult);
      foot.groundY = _probeResult.groundY;
      foot.groundNormal.copy(_probeResult.normal);
      foot.plantedNormal.copy(_probeResult.normal);
      foot.hasGroundHit = _probeResult.hit;
      const ankY = foot.groundY + this.options.ankleHeight;
      foot.plantedPos.set(hx, ankY, hz);
      foot.swingStartPos.copy(foot.plantedPos);
      foot.swingTargetPos.copy(foot.plantedPos);
      foot.targetPos.copy(foot.plantedPos);
      foot.state = 'PLANTED';
      foot.swingProgress = 1.0;
      foot.contactTimer = 0.1;
      foot.footPitchOffset = 0.0;
      foot.lastStepYaw = visYaw;
      foot.inSprintContact = false;
      foot.pinnedInitialized = true;
    }
  }

  /**
   * Computes a foot's predicted landing world position along current travel velocity with anti-crossing clamp.
   * @private
   */
  _computePredictedLanding(foot, rootPos, stanceW, velDirX, velDirZ, leadDist, sw, strafeDir, probeStartY, crouchY, outVec, sideBasis = _sideDir, retarget = 1) {
    // Anti-crossing rule during lateral combat strafing
    let latOffset = foot.sideSign * stanceW;
    if (sw > 0.1) {
      const isLead = (foot.sideSign * strafeDir) > 0;
      latOffset += foot.sideSign * (isLead ? 0.03 * SCALE * sw : 0.0);
    }

    let predX = rootPos.x + sideBasis.x * latOffset + velDirX * leadDist;
    let predZ = rootPos.z + sideBasis.z * latOffset + velDirZ * leadDist;

    // Predict freely at toe-off, then commit to the step. A late change
    // from travel to fighting stance must not move the ankle across the
    // body in one frame. Probe the actual destination, including on stairs.
    if (retarget < 1) {
      predX = lerp(outVec.x, predX, retarget);
      predZ = lerp(outVec.z, predZ, retarget);
    }

    // Enforce anti-crossing relative to predicted body centerline so legs never tangle on sharp reversals
    const relX = predX - rootPos.x;
    const relZ = predZ - rootPos.z;
    const latProj = relX * sideBasis.x + relZ * sideBasis.z;
    const minLat = 0.055 * SCALE;
    if (foot.sideSign > 0 && latProj < minLat) {
      const corr = minLat - latProj;
      predX += sideBasis.x * corr;
      predZ += sideBasis.z * corr;
    } else if (foot.sideSign < 0 && latProj > -minLat) {
      const corr = -minLat - latProj;
      predX += sideBasis.x * corr;
      predZ += sideBasis.z * corr;
    }

    this.probeGround(predX, probeStartY, predZ, _probeResult);
    foot.groundY = _probeResult.groundY;
    foot.groundNormal.copy(_probeResult.normal);
    foot.hasGroundHit = _probeResult.hit;
    outVec.set(predX, _probeResult.groundY + this.options.ankleHeight, predZ);
  }

  /**
   * Transitions a planted foot into swing phase and triggers visual push-off surge on the animator.
   * @private
   */
  _beginWalkSwing(side, foot, animator, groundSpeed, distFromHome, isTurnStep, isStopStep, stepDuration, liftHeight) {
    foot.state = 'SWING';
    foot.swingStartPos.copy(foot.plantedPos);
    foot.swingProgress = 0.0;
    foot.swingDuration = stepDuration;
    foot.swingLiftHeight = liftHeight;
    foot.justLifted = true;
    foot.contactTimer = 0.0;
    this.lastStepSide = side;

    // Fire visual push-off surge on forward/jog push-off (makes the planted foot visibly propel the body!)
    if (!isTurnStep && !isStopStep && groundSpeed > 1.2 && animator && typeof animator.triggerPushOffSurge === 'function') {
      const strength = clamp((groundSpeed / 10.5) * clamp(distFromHome / (0.30 * SCALE), 0.45, 1.15), 0.25, 1.0);
      animator.triggerPushOffSurge(strength, false, foot.sideSign);
    }
  }

  /**
   * Main per-frame update for World-Locked Foot Planting, Sprint Contact-Strike IK, and Slide Foot IK.
   *
   * @param {number} dt - Timestep in seconds
   * @param {CharacterPhysics} physics - Physics state of the character
   * @param {ProceduralAnimator} animator - Procedural locomotion animator
   */
  update(dt, physics, animator) {
    if (!this.options.enabled) {
      if (animator) {
        animator._footIkStrideBlend = 0.0;
        animator._footIkDrivesFootsteps = false;
      }
      return;
    }

    const h = Math.min(Math.max(dt || 0, 0.0001), 0.05);
    const rootPos = physics.position;
    const vx = physics.velocity.x || 0;
    const vz = physics.velocity.z || 0;
    const groundSpeed = Math.hypot(vx, vz);

    const slideW = clamp(animator.slidePoseWeight ?? 0, 0.0, 1.0);
    const slideSmooth = slideW * slideW * (3.0 - 2.0 * slideW);
    const powerW = animator.powerSlideWeight ?? 0;
    const skidW = animator.skidBrakeWeight ?? 0;
    const powerMix = clamp(powerW / Math.max(0.001, powerW + skidW * 0.90), 0.0, 1.0);
    const slideSide = animator.activeSlideSide ?? 1;

    const usePinning = Boolean(
      this.options.enableWorldPinning &&
      (animator.trajectoryTuning ? animator.trajectoryTuning.enableFootPinning !== false : true)
    );

    // Clear per-frame one-shot flags
    this.feet.L.justPlanted = false;
    this.feet.L.justLifted = false;
    this.feet.R.justPlanted = false;
    this.feet.R.justLifted = false;

    // Speed regime blend (strictly speed-based so entering a high-speed slide never flips into walk stepper!):
    // - Walk / Jog (<= 9.5 m/s): 100% world-locked stance stepper (0.000m foot skate)
    // - Bounding Sprint (>= 16.5 m/s): smooth handoff to C-infinity bounding sprint FK + terrain footstrike telemetry
    const sprintBlend = usePinning
      ? _smoothstep(9.5, 16.5, groundSpeed)
      : 0.0;
    const runRatio = clamp(
      (groundSpeed - (animator.options?.walkSpeed || 10.374)) /
      Math.max(1.0, (animator.options?.sprintSpeed || 45.6456) - (animator.options?.walkSpeed || 10.374)),
      0.0,
      1.0
    );

    // Master IK envelope:
    // - Grounded walk/jog: 1.0 (full world-pinned terrain IK — no longer fades out at 4 m/s!)
    // - Grounded sprint: 1.0 envelope while individual legs modulate cleanly to 0.0
    // - Grounded slide: 1.0 (Slide Foot IK)
    // - Sculpted grounded martial poses ('launch_stance', 'hard_stop', 'pivot_whip', 'ground_grip', 'break_fall_roll')
    //   and full-body spinning/stance-draw attacks ('turn_l/r', 'sprint_3', 'slide_2', 'stance_draw'): yield cleanly to FK silhouette
    // - Airborne: fast clean fade to 0.0 so jump/air-kick FK takes over immediately
    const actType = animator ? animator.actionPoseType : '';
    const tpMoveId = animator ? animator.tpAttackMoveId : '';
    const inSculptedCombatPose = Boolean(
      animator &&
      animator.tpAttackActive &&
      animator.tpAttackWeight > 0.25 &&
      (animator._tpSpinActive || tpMoveId === 'stance_draw' || tpMoveId === 'slide_2')
    );
    const inSculptedGroundPose = Boolean(
      inSculptedCombatPose || (
        animator &&
        (
          actType === 'launch_stance' ||
          actType === 'hard_stop' ||
          actType === 'pivot_whip' ||
          actType === 'ground_grip' ||
          (actType === 'sidestep' && animator.actionPoseTimer < 0.214) ||
          (actType === 'dodge_roll' && animator.actionPoseTimer < 0.421) ||
          actType === 'break_fall_roll' ||
          actType === 'posture_stumble'
        ) &&
        animator.actionPoseWeight > 0.14
      )
    );
    const braking = usePinning && physics.grounded && !animator.tpAttackActive &&
      (actType === 'hard_stop' || actType === 'pivot_whip');
    const legacyFade = clamp(1.0 - (groundSpeed - 4.0) / 14.0, 0.0, 1.0);
    // Restore the regular stance solver while the rear foot settles so
    // its first frame after the stop already carries the player's weight.
    const settling = braking && actType === 'hard_stop' && animator.actionPoseTimer >= 0.30;
    const targetMasterWeight = (physics.grounded && (!inSculptedGroundPose || settling))
      ? (usePinning ? 1.0 : Math.max(legacyFade, slideSmooth))
      : 0.0;
    // A grounded launch braces on the rear toes for only ~100 ms. Give
    // the ankle to the launch pose before the old flat-foot pin pulls it back.
    const releaseRate = actType === 'launch_stance' && inSculptedGroundPose ? 38 : (physics.grounded ? 18 : 24);
    this.ikWeight += (targetMasterWeight - this.ikWeight) * (1.0 - Math.exp(-releaseRate * h));
    if (this.ikWeight < 0.005) this.ikWeight = 0.0;

    // Inform animator whether FootIK owns grounded footstep strike timing
    this._isWorldPinnedActive = Boolean(physics.grounded && usePinning && slideSmooth < 0.35 && this.ikWeight > 0.35);
    if (animator) {
      animator._footIkDrivesFootsteps = this._isWorldPinnedActive;
    }

    if (!physics.grounded) {
      this._wasGrounded = false;
      this.feet.L.inSprintContact = false;
      this.feet.R.inSprintContact = false;
      this.stanceSideWeight += (0.0 - this.stanceSideWeight) * (1.0 - Math.exp(-14.0 * h));
    }

    if (braking || this.ikWeight < 0.01) {
      if (braking) {
        // The gait solver yields to the pose, but the loaded leg still
        // needs a real contact. Release it as the other knee drives out.
        const pivot = actType === 'pivot_whip';
        const t = animator.actionPoseTimer;
        const release = pivot ? _smoothstep(0.16, 0.25, t) : 0;
        const weight = _smoothstep(0, 0.038, t + h) * (1 - release);
        if (weight > 0.01) {
          const yaw = this.skeleton.root.rotation.y;
          _fwdDir.set(Math.sin(yaw), 0, Math.cos(yaw));
          _sideDir.set(_fwdDir.z, 0, -_fwdDir.x);
          const right = animator.actionPoseSide > 0;
          this._braceFoot(right ? 'R' : 'L', rootPos, weight, pivot, t);
          // Catch the trailing toe after the heel bites. A pivot needs
          // the free knee for its next stride, so only stops use both.
          const catchWeight = pivot ? 0 : weight * _smoothstep(0.015, 0.105, t);
          if (catchWeight > 0.01) this._braceFoot(right ? 'L' : 'R', rootPos, catchWeight, false, t, true);
        }
        this.feet.L.pinnedInitialized = this.feet.R.pinnedInitialized = false;
      }
      if (animator) {
        animator._footIkStrideBlend = 0.0;
        animator._footIkDrivesFootsteps = false;
      }
      this._prevRootPos.copy(rootPos);
      this._hasPrevRoot = true;
      return;
    }

    const root = this.skeleton.root;
    // Align FootIK heading with actual skeleton root visual yaw (matches 3P sprint carving!)
    const visYaw = physics.yaw + (animator._sprintHeadingOffset || 0.0);
    const sinYaw = Math.sin(visYaw);
    const cosYaw = Math.cos(visYaw);

    _fwdDir.set(sinYaw, 0, cosYaw);
    _sideDir.set(cosYaw, 0, -sinYaw); // Local +X is Left

    if (groundSpeed > 0.15) {
      _velDir.set(vx / groundSpeed, 0, vz / groundSpeed);
    } else {
      _velDir.copy(_fwdDir);
    }

    // Slide travel basis (gently aligns slide foot placement toward real ground velocity vector)
    if (slideSmooth > 0.01 && groundSpeed > 1.5) {
      const fwdDot = _velDir.x * _fwdDir.x + _velDir.z * _fwdDir.z;
      if (fwdDot > -0.25) {
        _slideFwd.set(
          lerp(_fwdDir.x, _velDir.x, 0.65),
          0,
          lerp(_fwdDir.z, _velDir.z, 0.65)
        );
        if (_slideFwd.lengthSq() > 1e-4) _slideFwd.normalize();
        else _slideFwd.copy(_fwdDir);
      } else {
        _slideFwd.copy(_fwdDir);
      }
      _slideSide.set(_slideFwd.z, 0, -_slideFwd.x);
    } else {
      _slideFwd.copy(_fwdDir);
      _slideSide.copy(_sideDir);
    }

    _activeFwd.lerpVectors(_fwdDir, _slideFwd, slideSmooth);
    if (_activeFwd.lengthSq() > 1e-4) _activeFwd.normalize();
    else _activeFwd.copy(_fwdDir);
    _activeSide.set(_activeFwd.z, 0, -_activeFwd.x);

    const crouchY = (physics.crouchAmount || 0) * 0.35 * SCALE;
    const sw = animator.strafeWeight ?? 0;
    const fw = 1.0 - sw;
    const strafeDir = (animator.dirLateral >= 0 ? 1 : -1);
    const dynamics = animator.dynamics;
    const scythe = animator.scytheWeight && !inSculptedGroundPose && slideSmooth < .15 ? animator.scytheStroke : null;
    const plant = scythe?.plant || 0;
    const landingSide = plant > .1 && scythe.touchdown && !physics.isSprinting ? scythe.support : 0;
    const combatSpread = (!physics.isSprinting && slideSmooth < 0.15 && !inSculptedGroundPose)
      ? Math.max(plant, animator.unarmed?.plant || 0, dynamics?.step || 0, clamp(animator._tpStanceSpread || 0, 0, 1), (animator.guard?.weight || 0) * 0.54)
      : 0;
    const combatLeadSide = plant > .05 ? scythe.lead : animator.unarmed?.weight > 0.1 ? 1 : animator._tpStanceLead || dynamics?.lead || (animator.guard?.weight > 0.1 ? -1 : 0);
    const stanceW = this.options.stanceWidth * (1.0 + 0.18 * sw + 0.15 * (physics.crouchAmount || 0) + 0.22 * combatSpread + 0.40 * (animator.unarmed?.plant || 0));
    const probeStartY = rootPos.y + this.options.rayOriginOffset + (0.35 * SCALE * slideSmooth);

    // Detect spawn, landing, teleport, or slide-exit -> cleanly seat feet on live terrain!
    const jumpedTeleport = this._hasPrevRoot && rootPos.distanceToSquared(this._prevRootPos) > 25.0;
    const justLanded = !this._wasGrounded && physics.grounded;
    const justExitedSlide = this._wasInSlide && slideSmooth < 0.12;
    const justExitedSprint = this._wasInSprint && sprintBlend < 0.35;

    if (
      physics.grounded &&
      (!this.feet.L.pinnedInitialized || !this.feet.R.pinnedInitialized || jumpedTeleport || justLanded || (justExitedSlide && sprintBlend < 0.55))
    ) {
      // Preserve the split of a descending cut. Probe both actual landing
      // points, so the leading heel can plant on a different stair.
      const stroke = animator.scytheStroke;
      const landingLead = justLanded && !jumpedTeleport && stroke?.flightPose > 0 && !physics.isSprinting
        ? stroke.lead * .36 * SCALE * stroke.extendLeg * stroke.flightPose : 0;
      this._snapFeetToTerrain(rootPos, visYaw, crouchY, landingLead);
    } else if (physics.grounded && (justExitedSprint || (justExitedSlide && sprintBlend >= 0.55))) {
      // Smoothly seed walk stepper from current sprint foot locations (zero pop decelerating from sprint -> walk!)
      root.updateMatrixWorld(true);
      for (const side of _SIDES) {
        const foot = this.feet[side];
        const fBone = this.skeleton.getBone(foot.boneName);
        if (fBone) {
          fBone.getWorldPosition(_ankleWorldScratch);
          this.probeGround(_ankleWorldScratch.x, probeStartY, _ankleWorldScratch.z, _probeResult);
          foot.groundY = _probeResult.groundY;
          foot.groundNormal.copy(_probeResult.normal);
          foot.plantedNormal.copy(_probeResult.normal);
          foot.plantedPos.set(_ankleWorldScratch.x, _probeResult.groundY + this.options.ankleHeight, _ankleWorldScratch.z);
          foot.swingStartPos.copy(foot.plantedPos);
          foot.swingTargetPos.copy(foot.plantedPos);
          foot.state = 'PLANTED';
          foot.swingProgress = 1.0;
          foot.inSprintContact = false;
          foot.lastStepYaw = visYaw;
        }
      }
    }

    this._wasGrounded = physics.grounded;
    this._wasInSlide = slideSmooth >= 0.12;
    this._wasInSprint = sprintBlend >= 0.35;
    this._prevRootPos.copy(rootPos);
    this._hasPrevRoot = true;

    const slopeReachScale = clamp(physics.groundNormal ? physics.groundNormal.y : 1.0, 0.72, 1.0);
    const isMoving = groundSpeed > 0.30 && physics.grounded;
    const isBraking = groundSpeed > 0.25 && (physics.normAccel ?? 0) < -0.15;
    const turnVel = Number.isFinite(physics.yawVel) ? physics.yawVel : 0.0;
    const turnLead = Number.isFinite(physics.turnLeadYaw) ? physics.turnLeadYaw : 0.0;
    const activePivot = Boolean(
      physics.isTurningInPlace ||
      physics.isPivoting ||
      Math.abs(turnVel) > 1.2 ||
      Math.abs(turnLead) > 0.35
    );
    const turnOpenSign = Math.abs(turnLead) > 0.15
      ? Math.sign(turnLead)
      : (Math.abs(turnVel) > 0.25 ? Math.sign(turnVel) : (physics.turnInPlaceDir || 0));

    let minGroundY = rootPos.y;
    let maxGroundY = rootPos.y;
    let maxPlantedHorizStretch = 0.0;

    // -------------------------------------------------------------------------
    // 1. UPDATE EACH FOOT (World-Locked Walk Stepper OR Sprint Ground-Strike Sync)
    // -------------------------------------------------------------------------
    const walkLegIkW = clamp(1.0 - sprintBlend, 0.0, 1.0);
    if (physics.grounded && usePinning && slideSmooth < 0.98) {
      if (sprintBlend < 0.85) {
        // --- A. WORLD-LOCKED WALK / JOG / STOP / TURN-IN-PLACE STEPPER ---
        // Mathematically phase-locked 180° anti-phase human walk (~6.3 m/s = 2.2*SCALE):
        // - Full athletic stride (~0.80*SCALE / ~2.30m per step -> ~2.7 steps/s, calm & long-striding)
        // - swingDuration = 84% of stepPeriod -> ~16% natural double-support overlap, ZERO bunny-hop!
        // - Crisp startup split: separates feet immediately from standstill (no double-foot drag!)
        const walkRefSpd = Math.max(4.0, animator.options?.walkSpeed || (2.2 * SCALE));
        const speedNormWalk = clamp(groundSpeed / walkRefSpd, 0.0, 1.35);
        const speedT = clamp(speedNormWalk, 0.0, 1.0);
        const rearTriggerDist = lerp(0.18 * SCALE, 0.36 * SCALE, speedT) * slopeReachScale;
        const leadDist = isMoving
          ? lerp(0.18 * SCALE, 0.40 * SCALE, speedT) * (isBraking ? 0.50 : 1.0) * slopeReachScale
          : 0.0;
        const stepSpan = rearTriggerDist + leadDist;
        // Give the advancing boot time to settle before the edge arrives.
        // Keep the normal stride timing when running through a swing.
        const swingDuration = plant > .1 && groundSpeed < 4 && scythe.move
          ? clamp(scythe.move.contact * .00058, .115, .205) : clamp(
          isMoving
            ? (stepSpan * 0.84) / Math.max(1.8, groundSpeed)
            : (physics.isTurningInPlace ? 0.20 : 0.22),
          0.20,
          0.36
        );
        const baseLift = lerp(0.050 * SCALE, 0.085 * SCALE, speedT) * (1.0 - 0.20 * sw)
          + (scythe ? .18 * scythe.pushOff + .10 * scythe.checkStep : 0);

        // Evaluate which planted foot needs to step most urgently (prevents both lifting on same frame)
        const bothPlanted = (this.feet.L.state === 'PLANTED' && this.feet.R.state === 'PLANTED');
        // Anti-clumping / crisp startup split: when BOTH feet are planted close together (e.g. walk start
        // or stop-go transition), lift the first foot early so stride opens cleanly into 180° anti-phase!
        const plantedSeparation = bothPlanted
          ? Math.abs(
              (this.feet.L.plantedPos.x - this.feet.R.plantedPos.x) * _velDir.x +
              (this.feet.L.plantedPos.z - this.feet.R.plantedPos.z) * _velDir.z
            )
          : stepSpan;
        const feetTooClose = bothPlanted && isMoving && (plantedSeparation < stepSpan * 0.48);
        const effectiveRearTrigger = feetTooClose
          ? Math.min(rearTriggerDist, Math.max(0.035 * SCALE, plantedSeparation * 0.35))
          : rearTriggerDist;
        const latTriggerDist = 0.24 * SCALE * slopeReachScale;
        // Bias the existing swing target, never a planted ankle. At speed
        // the gait has priority. Both phases use the same uphill reach cap.
        const reach = combatLeadSide && combatSpread > 0.02
          ? SCALE * combatSpread * slopeReachScale * (1 - 0.82 * speedT) : 0;
        const split = plant || animator.unarmed?.plant || 0;
        // Reach with the lead boot and gather the trailing boot during
        // recovery. Only a lifted foot can take a new terrain target.
        const fists = animator.unarmed;
        const advance = scythe?.pushOff || fists?.pushOff || 0;
        const gather = scythe?.checkStep || fists?.checkStep || 0;
        const frontStep = reach * (0.24 + 0.15 * advance + 0.04 * (dynamics?.swing || 0) + 0.04 * split + 0.038 * (dynamics?.transfer?.stride || 0));
        const rearStep = -(0.17 + 0.05 * split - 0.14 * gather) * reach;
        let wantStepL = false;
        let wantStepR = false;
        let urgencyL = 0.0;
        let urgencyR = 0.0;
        let isTurnL = false;
        let isTurnR = false;
        let isStopL = false;
        let isStopR = false;

        for (const side of _SIDES) {
          const foot = this.feet[side];
          foot.inSprintContact = false;
          if (foot.state !== 'PLANTED') continue;

          foot.contactTimer += h;
          // Staggered kendo lunge home offsets during standing/slow 3P sword attacks
          const combatFwdHome = foot.sideSign === combatLeadSide ? frontStep : rearStep;
          const hx = rootPos.x + _sideDir.x * (foot.sideSign * stanceW) + _fwdDir.x * combatFwdHome;
          const hz = rootPos.z + _sideDir.z * (foot.sideSign * stanceW) + _fwdDir.z * combatFwdHome;
          const errX = hx - foot.plantedPos.x;
          const errZ = hz - foot.plantedPos.z;
          const distFromHome = Math.hypot(errX, errZ);
          // Positive behindDist means hip has walked PAST the planted foot; negative means foot is still ahead!
          const behindDist = errX * _velDir.x + errZ * _velDir.z;
          const latErr = Math.abs(errX * (-_velDir.z) + errZ * _velDir.x);
          const yawErr = Math.abs(_wrapAngle(visYaw - foot.lastStepYaw));

          let trigger = false;
          let turnStep = false;
          let stopStep = false;

          if (isMoving) {
            // ONLY trigger once hip passes behind planted foot (or sharp lateral cut / boot twist / emergency reach)!
            // Prevents freshly planted front feet from stuttering or double-stepping.
            if (
              behindDist >= effectiveRearTrigger ||
              latErr >= latTriggerDist ||
              distFromHome >= 0.56 * SCALE ||
              (yawErr > 0.62 && foot.contactTimer > 0.08)
            ) {
              trigger = true;
              if (yawErr > 0.62 && behindDist < effectiveRearTrigger * 0.6) {
                turnStep = true;
              }
            }
          } else if (physics.isTurningInPlace || activePivot || yawErr > 0.34) {
            if (yawErr > 0.28 || distFromHome > 0.13 * SCALE) {
              trigger = true;
              turnStep = true;
            }
          } else if (distFromHome > (combatSpread > 0.02 ? 0.10 * SCALE : 0.11 * SCALE)) {
            // Settling stop-step back into neutral standing posture OR stepping into 3P sword lunge stance
            trigger = true;
            stopStep = true;
          }

          // The kick itself is the swing. Keep its supporting foot down
          // until the shin folds, unless the emergency reach guard releases it.
          if (groundSpeed < 5 && (side === 'L' ? fists?.rear?.lift : fists?.lead?.lift) > 0.44) trigger = false;
          // Do not lift the boot taking the cut for a small correction.
          // The emergency reach guard below can still free it on a shove.
          if (landingSide === foot.sideSign || (groundSpeed < 5 && scythe?.support === foot.sideSign && !turnStep)) trigger = false;
          if (trigger) {
            // When initiating a pivot from double-support, prioritize the opening turn-side foot
            // (+1 Left turn -> L foot opens first; -1 Right turn -> R foot opens first) so opposite foot anchors the pivot!
            const leadOpenBonus = (bothPlanted && activePivot && turnOpenSign !== 0 && foot.sideSign === turnOpenSign)
              ? (0.16 * SCALE)
              : 0.0;
            const urg = Math.max(behindDist, latErr, distFromHome * 0.5) + yawErr * 0.6 + leadOpenBonus +
              (bothPlanted && !isMoving && foot.sideSign === combatLeadSide ? 0.18 * reach : 0) + (this.lastStepSide !== side ? 0.10 * SCALE : 0.0);
            if (side === 'L') {
              wantStepL = true; urgencyL = urg; isTurnL = turnStep; isStopL = stopStep;
            } else {
              wantStepR = true; urgencyR = urg; isTurnR = turnStep; isStopR = stopStep;
            }
          }
        }

        // Enforce alternating single-foot lift (true double-support walk invariant!)
        const allowEarlyLift = groundSpeed > walkRefSpd * 1.15 ? 0.85 : 0.96;
        const canLiftL = this.feet.R.state === 'PLANTED' || this.feet.R.swingProgress >= allowEarlyLift;
        const canLiftR = this.feet.L.state === 'PLANTED' || this.feet.L.swingProgress >= allowEarlyLift;

        if (wantStepL && wantStepR) {
          if (urgencyL >= urgencyR && canLiftL) {
            this._beginWalkSwing('L', this.feet.L, animator, groundSpeed, urgencyL, isTurnL, isStopL, swingDuration, isTurnL ? 0.060 * SCALE : baseLift);
          } else if (canLiftR) {
            this._beginWalkSwing('R', this.feet.R, animator, groundSpeed, urgencyR, isTurnR, isStopR, swingDuration, isTurnR ? 0.060 * SCALE : baseLift);
          }
        } else if (wantStepL && canLiftL) {
          this._beginWalkSwing('L', this.feet.L, animator, groundSpeed, urgencyL, isTurnL, isStopL, swingDuration, isTurnL ? 0.060 * SCALE : baseLift);
        } else if (wantStepR && canLiftR) {
          this._beginWalkSwing('R', this.feet.R, animator, groundSpeed, urgencyR, isTurnR, isStopR, swingDuration, isTurnR ? 0.060 * SCALE : baseLift);
        }

        // Advance each foot's world target & anatomical ankle roll
        for (const side of _SIDES) {
          const foot = this.feet[side];
          const combatFwdHome = foot.sideSign === combatLeadSide ? frontStep : rearStep;
          const hx = rootPos.x + _sideDir.x * (foot.sideSign * stanceW) + _fwdDir.x * combatFwdHome;
          const hz = rootPos.z + _sideDir.z * (foot.sideSign * stanceW) + _fwdDir.z * combatFwdHome;

          // Emergency anti-hyperextension guard (e.g. sudden knockback or cliff impulse)
          if (foot.state === 'PLANTED') {
            const stretch = Math.hypot(hx - foot.plantedPos.x, hz - foot.plantedPos.z);
            if (stretch > 0.64 * SCALE) {
              this._beginWalkSwing(side, foot, animator, groundSpeed, stretch, false, false, 0.16, baseLift);
            }
          }

          if (foot.state === 'PLANTED') {
            // TRUE WORLD-SPACE PINNING: X and Z stay 100% locked to plantedPos!
            const errX = hx - foot.plantedPos.x;
            const errZ = hz - foot.plantedPos.z;
            const behindDist = errX * _velDir.x + errZ * _velDir.z;
            const stretch = Math.hypot(errX, errZ);
            if (stretch > maxPlantedHorizStretch) maxPlantedHorizStretch = stretch;

            // Anatomical stance foot roll: heel-strike (-) -> flat (0) -> toe-off (+)
            let targetPitch = 0.0;
            let toeOffLift = 0.0;
            if (isMoving) {
              const prog = clamp(behindDist / Math.max(0.20, rearTriggerDist), -1.0, 1.0);
              if (prog < -0.25) {
                // Smooth heel-strike roll down onto flat sole
                targetPitch = -0.14 * clamp((-0.25 - prog) / 0.75, 0.0, 1.0);
              } else if (prog > 0.28) {
                // Late stance toe-off push (heel rises while ball of foot pushes backward!)
                const toeT = _smoothstep(0.28, 1.0, prog);
                targetPitch = 0.28 * toeT;
                toeOffLift = 0.026 * SCALE * toeT;
              }
            }
            foot.footPitchOffset += (targetPitch - foot.footPitchOffset) * (1.0 - Math.exp(-20.0 * h));

            foot.groundY = foot.plantedPos.y - this.options.ankleHeight;
            foot.groundNormal.copy(foot.plantedNormal);
            foot.targetPos.set(
              foot.plantedPos.x,
              foot.plantedPos.y + toeOffLift,
              foot.plantedPos.z
            );
            foot.legIkWeight = walkLegIkW;
          } else {
            // SWING PHASE: continuously re-predict landing target along live velocity & rotational anticipation!
            const adjust = (animator.unarmed?.weight > 0.1 || plant > .1) && foot.swingProgress > 0
              ? 1 - Math.exp(-h * 32 * (1 - _smoothstep(0.28, 0.95, foot.swingProgress))) : 1;
            foot.swingProgress = Math.min(1.0, foot.swingProgress + h / Math.max(0.08, foot.swingDuration));
            // A second tap can accelerate a cut after this step began.
            // Finish the same terrain-aware stride in time for contact.
            if (landingSide === foot.sideSign) foot.swingProgress = Math.max(foot.swingProgress, scythe.touchdown);
            if (!isMoving && combatFwdHome !== 0.0) {
              this._computePredictedLanding(
                foot, rootPos, stanceW, _fwdDir.x, _fwdDir.z, combatFwdHome, 0, strafeDir, probeStartY, crouchY,
                foot.swingTargetPos, _sideDir, adjust
              );
            } else {
              // Predict upcoming rotated stance basis during active turns so the stepping boot opens INTO the turn!
              const predYawDelta = clamp(turnVel * (1.0 - foot.swingProgress) * foot.swingDuration * 0.60, -0.50, 0.50);
              const predYaw = visYaw + predYawDelta;
              _predSideDir.set(Math.cos(predYaw), 0, -Math.sin(predYaw));
              const stride = leadDist + combatFwdHome * 0.42 * clamp(animator.dirForward || 0, -1, 1);
              this._computePredictedLanding(
                foot, rootPos, stanceW, _velDir.x, _velDir.z, stride, sw, strafeDir, probeStartY, crouchY,
                foot.swingTargetPos, _predSideDir, adjust
              );
            }

            const p = foot.swingProgress;
            // Smooth S-curve horizontal glide from push-off into calm heel-strike
            const tH = p * p * (3.0 - 2.0 * p);
            const curX = lerp(foot.swingStartPos.x, foot.swingTargetPos.x, tH);
            const curZ = lerp(foot.swingStartPos.z, foot.swingTargetPos.z, tH);
            const baseArcY = lerp(foot.swingStartPos.y, foot.swingTargetPos.y, tH);

            // Clean natural swing clearance arc
            const liftBell = Math.sin(p * Math.PI);
            let curY = baseArcY + liftBell * foot.swingLiftHeight;

            // Terrain clearance probe under mid-swing boot so stairs/ramps never clip shin or toes
            if (p > 0.14 && p < 0.86) {
              this.probeGround(curX, probeStartY, curZ, _midProbeResult);
              if (_midProbeResult.hit) {
                const minClearY = _midProbeResult.groundY + this.options.ankleHeight + 0.02 * SCALE;
                if (curY < minClearY) curY = minClearY;
              }
            }

            // Swing ankle pitch: toe-off trail (+0.20) -> level -> pre-heel-strike dorsiflexion (-0.16)
            let swingPitch = 0.0;
            if (p < 0.35) {
              swingPitch = lerp(0.20, 0.0, p / 0.35);
            } else if (p > 0.65) {
              swingPitch = lerp(0.0, -0.16, (p - 0.65) / 0.35);
            }
            foot.footPitchOffset += (swingPitch - foot.footPitchOffset) * (1.0 - Math.exp(-22.0 * h));
            foot.targetPos.set(curX, curY, curZ);
            foot.legIkWeight = walkLegIkW;

            // TOUCHDOWN: Lock plantedPos permanently to exact terrain contact point!
            if (foot.swingProgress >= 1.0) {
              foot.state = 'PLANTED';
              foot.plantedPos.copy(foot.swingTargetPos);
              foot.plantedNormal.copy(foot.groundNormal);
              foot.targetPos.copy(foot.plantedPos);
              foot.contactTimer = 0.0;
              foot.lastStepYaw = visYaw;
              foot.justPlanted = true;

              if (typeof this.options.onFootStrike === 'function') {
                this.options.onFootStrike(side === 'L', false, foot.plantedPos, groundSpeed);
              }
            }
          }

          if (foot.groundY < minGroundY) minGroundY = foot.groundY;
          if (foot.groundY > maxGroundY) maxGroundY = foot.groundY;
        }
      } else {
        // --- B. HIGH-SPEED BOUNDING SPRINT: SMOOTH FK HANDOFF + EXACT TERRAIN FOOTSTRIKE SYNC ---
        // Releases leg IK smoothly (legIkWeight = 0) so C-infinity bounding sprint FK drives clean,
        // flicker-free high-speed legs while still raycasting exact terrain under each mid-stance
        // footstrike to trigger boot-position audio, dust puffs, and bounding push-off surge!
        const cStart = 0.43;
        const cEnd = 0.57;

        for (const side of _SIDES) {
          const foot = this.feet[side];
          const phaseOffset = side === 'L' ? 0.0 : Math.PI;
          const rawTh = ((animator.theta + phaseOffset) % TWO_PI + TWO_PI) % TWO_PI;
          const u = rawTh / TWO_PI; // 0.50 = vertical mid-stance sweeping beneath pelvis
          const inWindow = (u >= cStart && u <= cEnd) && (slideSmooth < 0.05);

          // Probe terrain cleanly beneath runner's lane for slope elevation tracking
          const hx = rootPos.x + _sideDir.x * (foot.sideSign * stanceW);
          const hz = rootPos.z + _sideDir.z * (foot.sideSign * stanceW);

          if (inWindow) {
            if (!foot.inSprintContact) {
              this.probeGround(hx, probeStartY, hz, _probeResult);
              foot.groundY = _probeResult.groundY;
              foot.groundNormal.copy(_probeResult.normal);
              foot.plantedNormal.copy(_probeResult.normal);
              foot.hasGroundHit = _probeResult.hit;
              foot.plantedPos.set(hx, _probeResult.groundY + this.options.ankleHeight, hz);
              foot.inSprintContact = true;
              foot.state = 'PLANTED';
              foot.lastStepYaw = visYaw;
              foot.justPlanted = true;

              if (typeof this.options.onFootStrike === 'function') {
                this.options.onFootStrike(side === 'L', true, foot.plantedPos, groundSpeed);
              }
            }
            if (foot.groundY < minGroundY) minGroundY = foot.groundY;
            if (foot.groundY > maxGroundY) maxGroundY = foot.groundY;
          } else {
            if (foot.inSprintContact) {
              foot.inSprintContact = false;
              foot.state = 'SWING';
              foot.justLifted = true;
              if (animator && typeof animator.triggerPushOffSurge === 'function') {
                animator.triggerPushOffSurge(clamp(0.65 + 0.45 * runRatio, 0.5, 1.15), true, foot.sideSign);
              }
            }
          }

          // Zero X/Z IK fighting during high-speed bounding sprint (smooth monotonic handoff)
          foot.legIkWeight = walkLegIkW;
          foot.footPitchOffset = 0.0;
        }
      }
    } else if (!usePinning && slideSmooth < 0.98) {
      // Legacy relative-stride fallback (when enableWorldPinning === false)
      const strideAmp = lerp(0.35 * SCALE, 0.70 * SCALE, clamp(groundSpeed / (5.0 * SCALE), 0, 1));
      for (const side of _SIDES) {
        const foot = this.feet[side];
        const phaseOffset = side === 'L' ? 0 : Math.PI;
        const th = animator.theta + phaseOffset;
        const sinTh = Math.sin(th);
        const isSwing = isMoving && sinTh > 0;
        const forwardStride = strideAmp * sinTh * animator.walkWeight * animator.dirForward * fw;
        const lateralOffset = foot.sideSign * this.options.stanceWidth;
        const walkProbeX = rootPos.x + _sideDir.x * lateralOffset + _fwdDir.x * forwardStride;
        const walkProbeZ = rootPos.z + _sideDir.z * lateralOffset + _fwdDir.z * forwardStride;
        let swingLift = isSwing ? this.options.stepLift * Math.pow(Math.max(0, sinTh), 1.4) * animator.walkWeight : 0;
        this.probeGround(walkProbeX, probeStartY, walkProbeZ, _probeResult);
        foot.groundY = _probeResult.groundY;
        foot.groundNormal.copy(_probeResult.normal);
        foot.hasGroundHit = _probeResult.hit;
        foot.targetPos.set(walkProbeX, foot.groundY + this.options.ankleHeight + swingLift, walkProbeZ);
        foot.footPitchOffset = 0.0;
        foot.legIkWeight = 1.0;
        if (foot.groundY < minGroundY) minGroundY = foot.groundY;
        if (foot.groundY > maxGroundY) maxGroundY = foot.groundY;
      }
    }

    // -------------------------------------------------------------------------
    // 2. GROUND-AWARE SLIDE / SKID FOOT IK BLEND (Preserved 100% at All Speeds)
    // -------------------------------------------------------------------------
    if (slideSmooth > 0.005) {
      for (const side of _SIDES) {
        const foot = this.feet[side];
        const isLeadSlide = (foot.sideSign === slideSide);
        const slideSlopeScale = clamp(foot.groundNormal ? foot.groundNormal.y : 1.0, 0.72, 1.0);
        const slideFwdDist = (isLeadSlide
          ? lerp(0.36, 0.58, powerMix) * slideSlopeScale
          : lerp(-0.34, -0.22, powerMix) * slideSlopeScale) * SCALE;
        const slideLatDist = foot.sideSign * (
          isLeadSlide ? lerp(0.16, 0.14, powerMix) : lerp(0.18, 0.28, powerMix)
        ) * SCALE;
        const slideProbeX = rootPos.x + _slideFwd.x * slideFwdDist + _slideSide.x * slideLatDist;
        const slideProbeZ = rootPos.z + _slideFwd.z * slideFwdDist + _slideSide.z * slideLatDist;

        this.probeGround(slideProbeX, probeStartY, slideProbeZ, _probeResult);
        const slideGroundY = _probeResult.groundY;
        if (slideSmooth > 0.5) {
          foot.groundY = slideGroundY;
          foot.groundNormal.copy(_probeResult.normal);
          foot.hasGroundHit = _probeResult.hit;
        }
        if (slideGroundY < minGroundY) minGroundY = slideGroundY;
        if (slideGroundY > maxGroundY) maxGroundY = slideGroundY;

        const slideHeelClearance = (isLeadSlide ? 0.025 * SCALE * powerMix : 0.0);
        const slideTargetY = slideGroundY + this.options.ankleHeight + slideHeelClearance;

        // If this leg was in sprint flight (legIkWeight ~ 0), target slideProbe directly so effectiveW=slideSmooth
        // slerps monotonically from the live FK pose into Slide Foot IK without pulling toward a stale stride point!
        const hasLiveTarget = (foot.legIkWeight > 0.08);
        if (slideSmooth >= 0.98 || !hasLiveTarget) {
          foot.targetPos.set(slideProbeX, slideTargetY, slideProbeZ);
          foot.footPitchOffset = hasLiveTarget ? foot.footPitchOffset * (1.0 - slideSmooth) : 0.0;
          foot.legIkWeight = slideSmooth;
        } else {
          foot.targetPos.set(
            lerp(foot.targetPos.x, slideProbeX, slideSmooth),
            lerp(foot.targetPos.y, slideTargetY, slideSmooth),
            lerp(foot.targetPos.z, slideProbeZ, slideSmooth)
          );
          foot.footPitchOffset *= (1.0 - slideSmooth);
          foot.legIkWeight = lerp(foot.legIkWeight, 1.0, slideSmooth);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. COMPUTE FOOT SOLE ORIENTATIONS (Planted boots grip terrain; swinging boots open into turns!)
    // -------------------------------------------------------------------------
    for (const side of _SIDES) {
      const foot = this.feet[side];
      if (usePinning && slideSmooth < 0.15 && walkLegIkW > 0.35) {
        if (foot.state === 'PLANTED') {
          // Grounded pivot grip: keep planted sole anchored near step-down heading with gentle ball-of-foot compliance
          const yawDiff = _wrapAngle(visYaw - foot.lastStepYaw);
          const gripYaw = foot.lastStepYaw + clamp(yawDiff, -0.58, 0.58) * 0.38;
          _footFwdDir.set(Math.sin(gripYaw), 0, Math.cos(gripYaw));
          this._computeFootSoleOrientation(foot, _footFwdDir, h);
        } else {
          // Swinging foot opens toes proactively toward upcoming heading
          const swingAimYaw = visYaw + clamp(turnVel * 0.11, -0.42, 0.42);
          _footFwdDir.set(Math.sin(swingAimYaw), 0, Math.cos(swingAimYaw));
          this._computeFootSoleOrientation(foot, _footFwdDir, h);
        }
      } else {
        this._computeFootSoleOrientation(foot, _activeFwd, h);
      }
    }

    // -------------------------------------------------------------------------
    // 4. GEOMETRIC PELVIS WEIGHT TRANSFER, LEG-REACH SAG & TERRAIN ADAPTATION
    // -------------------------------------------------------------------------
    const bobFactor = animator.currentBobFactor ?? 1.0;
    const isLPlanted = this.feet.L.state === 'PLANTED' && this.feet.L.legIkWeight > 0.25;
    const isRPlanted = this.feet.R.state === 'PLANTED' && this.feet.R.legIkWeight > 0.25;
    let targetStanceSide = 0.0;
    if (isLPlanted && !isRPlanted) targetStanceSide = 1.0;
    else if (isRPlanted && !isLPlanted) targetStanceSide = -1.0;
    this.stanceSideWeight += (targetStanceSide - this.stanceSideWeight) * (1.0 - Math.exp(-10.0 * h));

    // Export exact world-locked foot separation phase to ProceduralAnimator (Zero-GC)
    // Guarantees 100% arm/pelvis/chest synchronization with the real planted & swinging feet!
    const walkIkBlend = this.ikWeight * (1.0 - sprintBlend) * (1.0 - slideSmooth);
    const footLFwd = (this.feet.L.targetPos.x - rootPos.x) * _fwdDir.x + (this.feet.L.targetPos.z - rootPos.z) * _fwdDir.z;
    const footRFwd = (this.feet.R.targetPos.x - rootPos.x) * _fwdDir.x + (this.feet.R.targetPos.z - rootPos.z) * _fwdDir.z;
    const rawSplit = clamp((footLFwd - footRFwd) / (0.64 * SCALE), -1.0, 1.0);
    this.liveStrideSplit += (rawSplit - this.liveStrideSplit) * (1.0 - Math.exp(-18.0 * h));
    if (animator) {
      animator._footIkStrideSplit = this.liveStrideSplit;
      animator._footIkStrideBlend = walkIkBlend;
      animator._footIkStanceSide = this.stanceSideWeight;
    }

    // Geometric inverted-pendulum hip vault: pelvis stands tall (~0.956*SCALE) over mid-stance
    // and drops gently ONLY as planted foot stretches fore/aft, keeping knees sleek (~10-18° stance, ~45° swing)!
    const totalLegLen = (this.options.thighLength + this.options.shinLength) * 0.994;
    const clampedStretch = Math.min(maxPlantedHorizStretch, totalLegLen * 0.60);
    const geomVertical = Math.sqrt(Math.max(0.01, totalLegLen * totalLegLen - clampedStretch * clampedStretch));
    const rawReachSag = -clamp((totalLegLen - geomVertical) * 0.85, 0.0, 0.072 * SCALE) * (1.0 - slideSmooth);
    this._reachSagOffset += (rawReachSag - this._reachSagOffset) * (1.0 - Math.exp(-14.0 * h));

    const pelvisDeficit = minGroundY - rootPos.y;
    const targetPelvisOffset = clamp(pelvisDeficit, -this.options.maxPelvisDrop, 0.15 * SCALE);
    this.pelvisOffset += (targetPelvisOffset - this.pelvisOffset) * (1.0 - Math.exp(-this.options.pelvisSpeed * h));

    const slideTerrainMid = ((minGroundY + maxGroundY) * 0.5) - rootPos.y;
    const targetSlidePelvisOffset = clamp(slideTerrainMid, -0.35 * SCALE, 0.30 * SCALE);
    this._slidePelvisOffset += (targetSlidePelvisOffset - this._slidePelvisOffset) * (1.0 - Math.exp(-14.0 * h));

    const pelvisBone = this.skeleton.getBone('pelvis');
    if (pelvisBone) {
      const animPelvisX = pelvisBone.position.x;
      const animPelvisY = pelvisBone.position.y;

      const strafeCrouch = 0.06 * SCALE * sw;
      const idleBreathe = Math.sin(animator.time * 2.2) * 0.006 * SCALE * (1.0 - animator.walkWeight) * bobFactor;
      const landDropY = Math.min(0.45, (animator.landImpactPose || 0) * 0.36) * SCALE * (1.0 - slideSmooth);
      const scytheDrop = scythe ? scythe.drop * animator.scytheWeight : 0;
      const combatDropY = ((animator._tpPelvisDrop || 0) * SCALE + (animator.unarmed?.drop || 0) + scytheDrop) * (1.0 - slideSmooth);
      // The action drop already includes SCALE in ProceduralAnimator.
      const actionDropY = (animator._actionPelvisDrop || 0) * (1.0 - slideSmooth);
      const turnDropY = (animator._turnPelvisDrop || 0) * SCALE * (1.0 - slideSmooth);

      // Subtle, natural lateral weight transfer over planted support leg (+X is Left)
      const weightShiftX = this.stanceSideWeight * 0.014 * SCALE * (0.15 + 0.85 * animator.walkWeight) * bobFactor;

      // Tall, athletic natural posture (0.956*SCALE upright mid-stance -> ~0.905*SCALE at long stride peaks)
      const walkPelvisY = Math.max(
        0.42 * SCALE,
        (0.956 * SCALE) - strafeCrouch + (this._reachSagOffset * (0.55 + 0.45 * bobFactor)) + idleBreathe + (this.pelvisOffset * this.ikWeight) - crouchY - landDropY - combatDropY - actionDropY - turnDropY - (dynamics?.compress || 0) * 0.042 * SCALE
      );

      // Slide preserves ProceduralAnimator's low slide drop while adapting cleanly to terrain slope height
      const slidePelvisY = Math.max(0.34 * SCALE, animPelvisY + this._slidePelvisOffset);

      // A swinging leg cannot accept weight. Restrict the transfer to
      // the supporting side until the other sole makes contact.
      const shift = dynamics?.shift || 0;
      const supported = targetStanceSide && targetStanceSide * shift < 0 ? 0 : shift;
      const offset = animator.player?.cameraSystem?.mode === 'FIRST_PERSON' ? 0 : 0.061 * SCALE * supported;
      const across = scythe ? scythe.shiftX * animator.scytheWeight : 0;
      const nonSlideX = lerp(animPelvisX, weightShiftX + offset + (animator.unarmed?.shiftX || 0) + across, walkIkBlend);
      const nonSlideY = lerp(animPelvisY, walkPelvisY, walkIkBlend);

      pelvisBone.position.x = lerp(nonSlideX, animPelvisX, slideSmooth);
      pelvisBone.position.y = lerp(nonSlideY, slidePelvisY, slideSmooth);
    }

    // Update skeleton matrix world so hip bones reflect updated pelvis height
    root.updateMatrixWorld(true);

    // -------------------------------------------------------------------------
    // 5. SOLVE TWO-BONE IK PER LEG (Independent Per-Leg Blend Weights!)
    // -------------------------------------------------------------------------
    // Release only the striking side. Rotate the supporting boot in its
    // terrain plane, keeping the original ground pin intact.
    const fists = animator.unarmed;
    const l = fists?.lead?.lift || fists?.lead?.tuck, r = fists?.rear?.lift || fists?.rear?.tuck;
    const pivot = fists?.pivot || 0;
    const spin = fists?.spin || 0;
    const heel = this.feet.R.state === 'PLANTED' ? fists?.heel || 0 : 0;
    const lw = l ? this.ikWeight * this.feet.L.legIkWeight * fists.lead.pin : null;
    const rw = r ? this.ikWeight * this.feet.R.legIkWeight * fists.rear.pin : null;
    // Follow the hip with both knee poles. Only a planted trailing boot
    // rolls onto its toes. Leave the other boot's terrain pin intact.
    const swivel = scythe?.pivot || 0;
    const leftRoll = scythe && this.feet.L.state === 'PLANTED' ? scythe.heelL : 0;
    const rightRoll = scythe && this.feet.R.state === 'PLANTED' ? scythe.heelR : heel;
    this._solveLegIK('L', _activeFwd, _activeSide, slideSmooth, powerMix, slideSide === 1, lw, leftRoll,
      Math.max(0, pivot) + spin + swivel * (.38 + .62 * leftRoll), spin + swivel);
    this._solveLegIK('R', _activeFwd, _activeSide, slideSmooth, powerMix, slideSide === -1, rw, rightRoll,
      Math.min(0, pivot) + spin + swivel * (.38 + .62 * rightRoll), spin + swivel);
  }

  /**
   * Project the animated boot onto its tread. Intersect the leg's reach
   * sphere with the tread plane to keep the heel reachable while the hip
   * drops, including when braking across a slope.
   */
  _braceFoot(side, rootPos, weight, pivot, time, trailing = false) {
    const foot = this.feet[side];
    const target = foot.targetPos;
    this.skeleton.getBone(foot.boneName).getWorldPosition(target);
    if (!pivot) {
      // Keep a split stance as the hips turn across the direction of travel.
      const across = (target.x - rootPos.x) * _sideDir.x + (target.z - rootPos.z) * _sideDir.z;
      target.addScaledVector(_sideDir, foot.sideSign * Math.max(0, 0.18 * SCALE - foot.sideSign * across));
      // Bring the trailing leg home first, then the heel. Releasing both
      // at once exposes the last running stride underneath the stop pose.
      const settle = trailing ? _smoothstep(0.17, 0.35, time) : _smoothstep(0.27, 0.46, time);
      const stance = this.options.stanceWidth * foot.sideSign;
      target.x += (rootPos.x + _sideDir.x * stance - target.x) * settle;
      target.z += (rootPos.z + _sideDir.z * stance - target.z) * settle;
    }
    this.probeGround(target.x, rootPos.y + this.options.rayOriginOffset, target.z, _probeResult);
    const n = _probeResult.normal;
    if (!_probeResult.hit || n.y < 0.35) return;
    this.skeleton.getBone(foot.thighName).getWorldPosition(_hipPos);
    const reach = this.solver.totalLength * 0.995;
    const roll = trailing ? 0.42 * (1 - _smoothstep(0.13, 0.34, time)) : 0;
    const toeLift = trailing ? 0.17 * SCALE * Math.sin(roll) : 0;
    target.y = _probeResult.groundY + (this.options.ankleHeight + toeLift) / n.y;
    _ankleWorldScratch.subVectors(target, _hipPos);
    const distance = _ankleWorldScratch.dot(n);
    if (Math.abs(distance) > reach + this.options.ankleHeight) return;
    _ankleWorldScratch.addScaledVector(n, -distance);
    const radius = Math.sqrt(Math.max(0, reach * reach - distance * distance));
    _ankleWorldScratch.clampLength(0, radius);
    target.copy(_hipPos).addScaledVector(n, distance).add(_ankleWorldScratch);
    foot.groundNormal.copy(n);
    foot.initialized = false;
    this._computeFootSoleOrientation(foot, _fwdDir, 0);
    foot.footPitchOffset = trailing ? roll : pivot ? 0.32 * _smoothstep(0.09, 0.18, time)
      : -0.48 * (1 - _smoothstep(0.09, 0.24, time));
    this._solveLegIK(side, _fwdDir, _sideDir, 0, 0, false, weight);
  }

  /**
   * Computes desired world orientation of foot sole to match terrain normal.
   * @private
   */
  _computeFootSoleOrientation(foot, fwdDir, dt) {
    const norm = foot.groundNormal;

    // If slope is walkable (normal Y > 0.35)
    if (norm.y > 0.35) {
      _tangentFwd.copy(fwdDir).addScaledVector(norm, -fwdDir.dot(norm));
      if (_tangentFwd.lengthSq() > 1e-6) _tangentFwd.normalize();
      else _tangentFwd.copy(fwdDir);

      _tangentRight.crossVectors(norm, _tangentFwd);
      if (_tangentRight.lengthSq() > 1e-6) _tangentRight.normalize();
      else _tangentRight.set(1, 0, 0);

      _soleMat.makeBasis(_tangentRight, norm, _tangentFwd);
      _targetFootQuat.setFromRotationMatrix(_soleMat);

      if (!foot.initialized) {
        foot.worldQuat.copy(_targetFootQuat);
        foot.initialized = true;
      } else {
        const slerpFactor = 1.0 - Math.exp(-this.options.footAlignSpeed * dt);
        if (foot.worldQuat.dot(_targetFootQuat) < 0) {
          _targetFootQuat.set(-_targetFootQuat.x, -_targetFootQuat.y, -_targetFootQuat.z, -_targetFootQuat.w);
        }
        foot.worldQuat.slerp(_targetFootQuat, slerpFactor);
      }
    }
  }

  /**
   * Solves two-bone IK for a leg using per-leg effective weight (supports sprint 1-leg contact + 1-leg flight),
   * heel-strike/toe-off ankle articulation, and slide knee pole splaying.
   * @private
   */
  _solveLegIK(side, fwdDir, sideDir, slideSmooth = 0, powerMix = 0, isLeadSlide = false, braceWeight = null, heel = 0, pivot = 0, spin = 0) {
    const footData = this.feet[side];
    const effectiveW = braceWeight ?? clamp(this.ikWeight * footData.legIkWeight, 0.0, 1.0);
    if (effectiveW < 0.01) return;

    const thighBone = this.skeleton.getBone(footData.thighName);
    const shinBone = this.skeleton.getBone(footData.shinName);
    const footBone = this.skeleton.getBone(footData.boneName);
    const pelvisBone = this.skeleton.getBone('pelvis');

    if (!thighBone || !shinBone || !footBone || !pelvisBone) return;

    // 1. Hip World Position
    thighBone.getWorldPosition(_hipPos);

    // 2. Ankle Target World Position
    _targetPos.copy(footData.targetPos);
    _targetPos.y += 0.17 * heel;

    // 3. Knee Pole Vector: straight athletic tracking (minimal outward bow) blended smoothly into slide knee splay
    _poleVec.copy(fwdDir).addScaledVector(sideDir, footData.sideSign * 0.045).normalize();
    if (slideSmooth > 0.01) {
      if (isLeadSlide) {
        _slidePole.copy(fwdDir).addScaledVector(sideDir, footData.sideSign * 0.16);
        _slidePole.y += 0.25 * powerMix;
      } else {
        _slidePole.copy(fwdDir).multiplyScalar(lerp(0.90, 0.50, powerMix)).addScaledVector(sideDir, footData.sideSign * lerp(0.25, 0.95, powerMix));
      }
      if (_slidePole.lengthSq() > 1e-4) {
        _slidePole.normalize();
        _poleVec.lerp(_slidePole, slideSmooth).normalize();
      }
    }

    // Let the support heel swivel under the hip. Keeping the pole
    // facing the camera through a full turn twists the thigh backwards.
    if (spin) _poleVec.applyAxisAngle(_axisYLocal, spin);

    // 4. Run Analytical Two-Bone IK Solver
    this.solver.solve(_hipPos, _targetPos, _poleVec, this._ikResult);

    // 5. Apply Thigh Local Rotation
    pelvisBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetThighQuat.copy(_invParentQuat).multiply(this._ikResult.upperWorldQuaternion);

    if (effectiveW < 0.999) {
      if (thighBone.quaternion.dot(_targetThighQuat) < 0) {
        _targetThighQuat.set(-_targetThighQuat.x, -_targetThighQuat.y, -_targetThighQuat.z, -_targetThighQuat.w);
      }
      thighBone.quaternion.slerp(_targetThighQuat, effectiveW);
    } else {
      thighBone.quaternion.copy(_targetThighQuat);
    }
    if (typeof thighBone.updateWorldMatrix === 'function') {
      thighBone.updateWorldMatrix(false, false);
    } else {
      thighBone.updateMatrixWorld(true);
    }

    // 6. Apply Shin Local Rotation
    thighBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetShinQuat.copy(_invParentQuat).multiply(this._ikResult.lowerWorldQuaternion);

    if (effectiveW < 0.999) {
      if (shinBone.quaternion.dot(_targetShinQuat) < 0) {
        _targetShinQuat.set(-_targetShinQuat.x, -_targetShinQuat.y, -_targetShinQuat.z, -_targetShinQuat.w);
      }
      shinBone.quaternion.slerp(_targetShinQuat, effectiveW);
    } else {
      shinBone.quaternion.copy(_targetShinQuat);
    }
    if (typeof shinBone.updateWorldMatrix === 'function') {
      shinBone.updateWorldMatrix(false, false);
    } else {
      shinBone.updateMatrixWorld(true);
    }

    // 7. Apply Foot Local Rotation (terrain normal + heel-strike/toe-off roll + slide heel-dig)
    shinBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetFootLocalQuat.copy(_invParentQuat).multiply(footData.worldQuat);

    if (Math.abs(pivot) > 0.002) {
      _footPitchQuat.setFromAxisAngle(_axisYLocal, pivot);
      _targetFootLocalQuat.multiply(_footPitchQuat);
    }
    let pitchDelta = (footData.footPitchOffset || 0.0) + 0.39 * heel;
    if (isLeadSlide && slideSmooth > 0.02) {
      pitchDelta += -0.26 * slideSmooth * Math.max(0.35, powerMix);
    }
    if (Math.abs(pitchDelta) > 0.002) {
      _footPitchQuat.setFromAxisAngle(_axisXLocal, pitchDelta);
      _targetFootLocalQuat.multiply(_footPitchQuat);
    }

    if (effectiveW < 0.999) {
      if (footBone.quaternion.dot(_targetFootLocalQuat) < 0) {
        _targetFootLocalQuat.set(-_targetFootLocalQuat.x, -_targetFootLocalQuat.y, -_targetFootLocalQuat.z, -_targetFootLocalQuat.w);
      }
      footBone.quaternion.slerp(_targetFootLocalQuat, effectiveW);
    } else {
      footBone.quaternion.copy(_targetFootLocalQuat);
    }
    if (typeof footBone.updateWorldMatrix === 'function') {
      footBone.updateWorldMatrix(false, false);
    } else {
      footBone.updateMatrixWorld(true);
    }
  }
}
