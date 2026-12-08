import * as THREE from 'three';
import { TwoBoneIKSolver } from './TwoBoneIK.js';
import { CollisionGroups } from '../physics/CollisionGroups.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — FootIK.js
 * 
 * Comprehensive Terrain Adaptation & Foot Ground Probing System:
 * - Downward Rapier raycasting under each foot (CollisionGroups.GROUND_QUERY)
 * - Automatic ground height and surface normal detection
 * - Foot pitch & roll sole alignment to stairs, ramps, and slopes
 * - Dynamic pelvis height compensation to prevent leg hyper-extension
 * - Analytical TwoBoneIK solver driving thigh, shin, and ankle bones
 * - Smooth stance planting and swing lift trajectories
 * - Zero heap allocations per frame via module-level scratch instances
 */

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

// Pre-allocated scratch instances for zero per-frame garbage collection
const _hipPos = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _poleVec = new THREE.Vector3();
const _fwdDir = new THREE.Vector3();
const _sideDir = new THREE.Vector3();
const _slideFwd = new THREE.Vector3();
const _slideSide = new THREE.Vector3();
const _activeFwd = new THREE.Vector3();
const _activeSide = new THREE.Vector3();
const _slidePole = new THREE.Vector3();
const _heelDigQuat = new THREE.Quaternion();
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
const _SIDES = Object.freeze(['L', 'R']);

// Reusable probe result object
const _probeResult = {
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
      stanceWidth: 0.105 * SCALE,         // Lateral distance of each foot from centerline
      rayOriginOffset: 0.90 * SCALE,      // Cast from hip/pelvis reference so raycast origin never starts beneath slopes
      rayLength: 2.00 * SCALE,            // Downward probe distance to reach terrain below
      stepLift: 0.16 * SCALE,             // Max lift height during swing phase
      maxPelvisDrop: 0.35 * SCALE,        // Max pelvis descent on uneven ground
      footAlignSpeed: 16.0,               // Sole normal alignment smoothing rate
      pelvisSpeed: 12.0,                  // Pelvis height smoothing rate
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
      L: {
        boneName: 'footL',
        shinName: 'shinL',
        thighName: 'thighL',
        sideSign: 1,              // +X is Left
        groundY: 0,
        groundNormal: new THREE.Vector3(0, 1, 0),
        targetPos: new THREE.Vector3(0.105 * SCALE, 0.09 * SCALE, 0),
        worldQuat: new THREE.Quaternion(),
        hasGroundHit: true,
        initialized: false
      },
      R: {
        boneName: 'footR',
        shinName: 'shinR',
        thighName: 'thighR',
        sideSign: -1,             // -X is Right
        groundY: 0,
        groundNormal: new THREE.Vector3(0, 1, 0),
        targetPos: new THREE.Vector3(-0.105 * SCALE, 0.09 * SCALE, 0),
        worldQuat: new THREE.Quaternion(),
        hasGroundHit: true,
        initialized: false
      }
    };

    // IK Solver output targets
    this._ikResult = {
      upperWorldQuaternion: new THREE.Quaternion(),
      lowerWorldQuaternion: new THREE.Quaternion(),
      kneePosition: new THREE.Vector3(),
      kneeAngle: 0
    };

    // Dynamic vertical compensation
    this.pelvisOffset = 0.0;
    this._slidePelvisOffset = 0.0;
    this.ikWeight = 1.0;
  }

  /**
   * Resets foot targets to neutral standing pose.
   */
  reset() {
    this.pelvisOffset = 0.0;
    this._slidePelvisOffset = 0.0;
    this.ikWeight = 1.0;
    for (const side of _SIDES) {
      const foot = this.feet[side];
      foot.groundY = 0;
      foot.groundNormal.set(0, 1, 0);
      foot.worldQuat.identity();
      foot.hasGroundHit = true;
      foot.initialized = false;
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
   * Main per-frame update for Foot IK and Terrain Adaptation.
   * 
   * @param {number} dt - Timestep in seconds
   * @param {CharacterPhysics} physics - Physics state of the character
   * @param {ProceduralAnimator} animator - Procedural locomotion animator
   */
  update(dt, physics, animator) {
    if (!this.options.enabled) return;

    const groundSpeed = Math.hypot(physics.velocity.x, physics.velocity.z);
    const slideW = clamp(animator.slidePoseWeight ?? 0, 0.0, 1.0);
    const slideSmooth = slideW * slideW * (3.0 - 2.0 * slideW);
    const powerW = animator.powerSlideWeight ?? 0;
    const skidW = animator.skidBrakeWeight ?? 0;
    const powerMix = clamp(powerW / Math.max(0.001, powerW + skidW * 0.90), 0.0, 1.0);
    const slideSide = animator.activeSlideSide ?? 1;

    // Speed-aware & Ground-Aware Slide Foot IK blending:
    // - Idle/slow walk (< 4 m/s): full terrain adaptation on stairs, ramps, and slopes.
    // - Running (4 to 18 m/s): fades smoothly to 0 so sweeping bounding strides aren't locked.
    // - Ground Slide / Skid (ANY speed, including 45 m/s downhill power slides!):
    //   engages ground-aware Slide Foot IK so both the outstretched lead boot and tucked trailing boot
    //   raycast and skim/plant directly on the real 3D terrain surface with zero floating or clipping.
    const speedFade = clamp(1.0 - (groundSpeed - 4.0) / 14.0, 0.0, 1.0);
    const targetWeight = physics.grounded ? Math.max(speedFade, slideSmooth) : 0.0;
    this.ikWeight += (targetWeight - this.ikWeight) * (1 - Math.exp((physics.grounded ? -14 : -20) * dt));

    // If airborne or at high velocity (non-sliding) and IK weight has settled near zero, let FK control limbs
    if (this.ikWeight < 0.01) return;

    const root = this.skeleton.root;
    const yaw = physics.yaw;
    const sinYaw = Math.sin(yaw);
    const cosYaw = Math.cos(yaw);

    // Coordinate convention:
    // +Z is Forward
    // +X is Left (sideSign = +1)
    // -X is Right (sideSign = -1)
    _fwdDir.set(sinYaw, 0, cosYaw);
    _sideDir.set(cosYaw, 0, -sinYaw); // Local +X in world space

    // Slide travel basis: gently aligns slide foot placement toward real ground velocity vector
    if (slideSmooth > 0.01 && groundSpeed > 1.5) {
      const vxN = physics.velocity.x / groundSpeed;
      const vzN = physics.velocity.z / groundSpeed;
      const fwdDot = vxN * _fwdDir.x + vzN * _fwdDir.z;
      if (fwdDot > -0.25) {
        _slideFwd.set(
          lerp(_fwdDir.x, vxN, 0.65),
          0,
          lerp(_fwdDir.z, vzN, 0.65)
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

    const rootPos = physics.position;
    const isMoving = groundSpeed > 0.2 * SCALE && physics.grounded;
    const strideAmp = lerp(0.35 * SCALE, 0.70 * SCALE, clamp(groundSpeed / (5.0 * SCALE), 0, 1));
    const crouchY = physics.crouchAmount * 0.35 * SCALE;

    const sw = animator.strafeWeight ?? 0;
    const fw = 1.0 - sw;
    const strafeDir = (animator.dirLateral >= 0 ? 1 : -1);

    // 1. Determine Foot Targets & Probe Real 3D Ground Under Each Foot
    let minGroundY = rootPos.y;
    let maxGroundY = rootPos.y;

    for (const side of _SIDES) {
      const foot = this.feet[side];
      const phaseOffset = side === 'L' ? 0 : Math.PI;
      const th = animator.theta + phaseOffset;
      const sinTh = Math.sin(th);
      const isSwing = isMoving && sinTh > 0;
      const isLead = (foot.sideSign * strafeDir) > 0;
      const isLeadSlide = (foot.sideSign === slideSide);

      // 1. Forward Stride Component (attenuated when strafing)
      const forwardStride = strideAmp * sinTh * animator.walkWeight * animator.dirForward * fw;

      // 2. Tactical Sidestep Shuffle Component (The Anti-Crossing Rule)
      let lateralOffset = foot.sideSign * this.options.stanceWidth;

      if (isMoving && sw > 0.05) {
        if (isLead) {
          const leadReach = Math.max(0, sinTh) * (0.15 * SCALE * sw);
          lateralOffset += foot.sideSign * leadReach;
        } else {
          const trailCatch = Math.max(0, sinTh) * (0.07 * SCALE * sw);
          lateralOffset += strafeDir * trailCatch;
          if (foot.sideSign > 0) {
            lateralOffset = Math.max(0.05 * SCALE, lateralOffset);
          } else {
            lateralOffset = Math.min(-0.05 * SCALE, lateralOffset);
          }
        }
      }

      // Walk / standing probe coordinates
      const neutralX = rootPos.x + _sideDir.x * lateralOffset;
      const neutralZ = rootPos.z + _sideDir.z * lateralOffset;
      const walkProbeX = neutralX + _fwdDir.x * forwardStride;
      const walkProbeZ = neutralZ + _fwdDir.z * forwardStride;

      // Ground-Aware Slide / Skid probe coordinates (extended lead heel forward, tucked trailing boot back-outward)
      // Scale horizontal reach by slope cos(theta) (~groundNormal.y) so steep 30° downhill slides stay 100% within leg reach!
      const slopeReachScale = clamp(foot.groundNormal ? foot.groundNormal.y : 1.0, 0.72, 1.0);
      const slideFwdDist = (isLeadSlide
        ? lerp(0.36, 0.58, powerMix) * slopeReachScale
        : lerp(-0.34, -0.22, powerMix) * slopeReachScale) * SCALE;
      const slideLatDist = foot.sideSign * (
        isLeadSlide
          ? lerp(0.16, 0.14, powerMix)
          : lerp(0.18, 0.28, powerMix)
      ) * SCALE;
      const slideProbeX = rootPos.x + _slideFwd.x * slideFwdDist + _slideSide.x * slideLatDist;
      const slideProbeZ = rootPos.z + _slideFwd.z * slideFwdDist + _slideSide.z * slideLatDist;

      // Blend probe coordinates smoothly between gait and slide
      const probeX = lerp(walkProbeX, slideProbeX, slideSmooth);
      const probeZ = lerp(walkProbeZ, slideProbeZ, slideSmooth);

      // Swing lift: crisp lift during normal gait, suppressed smoothly to 0 during ground slide
      let swingLift = 0;
      if (isSwing) {
        const liftPhase = Math.max(0, sinTh);
        const maxLift = lerp(this.options.stepLift, 0.11 * SCALE, sw);
        swingLift = maxLift * Math.pow(liftPhase, 1.4) * animator.walkWeight;
      } else if (physics.isTurningInPlace && !isMoving) {
        const turnLeadSide = physics.turnInPlaceDir > 0 ? 'R' : 'L';
        const isTurnLead = side === turnLeadSide;
        const turnPhase = (physics.turnInPlaceTime ?? 0) * 16.0;
        const turnSin = Math.sin(turnPhase + (isTurnLead ? 0 : Math.PI));
        if (turnSin > 0) {
          swingLift = (0.07 * SCALE) * Math.pow(turnSin, 1.4);
        }
      }
      swingLift *= (1.0 - slideSmooth);

      // Start ray slightly higher during slides so steep uphill terrain directly ahead never starts above ray origin
      const probeStartY = rootPos.y + this.options.rayOriginOffset + (0.35 * SCALE * slideSmooth);

      // Raycast probe for exact 3D ground height & surface normal under each boot
      if (physics.grounded) {
        this.probeGround(probeX, probeStartY, probeZ, _probeResult);
        foot.groundY = _probeResult.groundY;
        foot.groundNormal.copy(_probeResult.normal);
        foot.hasGroundHit = _probeResult.hit;
      } else {
        _probeResult.hit = false;
        _probeResult.groundY = rootPos.y;
        _probeResult.normal.set(0, 1, 0);
        foot.groundY = rootPos.y;
        foot.groundNormal.set(0, 1, 0);
        foot.hasGroundHit = false;
      }

      if (foot.groundY < minGroundY) minGroundY = foot.groundY;
      if (foot.groundY > maxGroundY) maxGroundY = foot.groundY;

      // Exact ground-aware ankle target in world space (hugs slopes/hills/stairs during slides!)
      const slideHeelClearance = (isLeadSlide ? 0.025 * SCALE * powerMix : 0.0) * slideSmooth;
      const targetAnkleY = foot.groundY + this.options.ankleHeight + swingLift + slideHeelClearance - (crouchY * (1.0 - slideSmooth));
      foot.targetPos.set(probeX, targetAnkleY, probeZ);

      // 2. Compute Foot Sole Rotation (Pitch & Roll aligned to terrain normal under this boot)
      this._computeFootSoleOrientation(foot, _activeFwd, dt);
    }

    // 3. Dynamic Pelvis Compensation & Ground-Aware Slide Height Integration
    const strafeCrouch = 0.06 * SCALE * sw;
    const bobAmp = lerp(0.024 * SCALE, 0.048 * SCALE, clamp(groundSpeed / (5.0 * SCALE), 0, 1)) * animator.walkWeight;
    const walkBob = -bobAmp * Math.abs(Math.sin(animator.theta));
    const swayAmp = lerp(0.016 * SCALE, 0.030 * SCALE, clamp(groundSpeed / (5.0 * SCALE), 0, 1)) * animator.walkWeight;
    const walkSway = Math.sin(animator.theta) * swayAmp;
    const idleBreathe = Math.sin(animator.time * 2.2) * 0.008 * SCALE * (1 - animator.walkWeight);

    const pelvisDeficit = minGroundY - rootPos.y;
    const targetPelvisOffset = clamp(pelvisDeficit, -this.options.maxPelvisDrop, 0.15 * SCALE);
    this.pelvisOffset += (targetPelvisOffset - this.pelvisOffset) * (1 - Math.exp(-this.options.pelvisSpeed * dt));

    // Slide terrain height adaptation: tracks slope elevation between lead & trail foot so hips never sink
    // into uphill slopes or leave legs hyper-extended on steep downhill slopes
    const slideTerrainMid = ((minGroundY + maxGroundY) * 0.5) - rootPos.y;
    const targetSlidePelvisOffset = clamp(slideTerrainMid, -0.35 * SCALE, 0.30 * SCALE);
    this._slidePelvisOffset += (targetSlidePelvisOffset - this._slidePelvisOffset) * (1 - Math.exp(-14.0 * dt));

    const pelvisBone = this.skeleton.getBone('pelvis');
    if (pelvisBone) {
      const animPelvisX = pelvisBone.position.x;
      const animPelvisY = pelvisBone.position.y;
      const landDropY = Math.min(0.45, (animator.landImpactPose || 0) * 0.36) * SCALE * (1.0 - slideSmooth);
      const combatDropY = (animator._tpPelvisDrop || 0) * SCALE * (1.0 - slideSmooth);
      const actionDropY = (animator._actionPelvisDrop || 0) * (1.0 - slideSmooth);
      const walkPelvisY = Math.max(
        0.42 * SCALE,
        (0.93 * SCALE) - strafeCrouch + walkBob + idleBreathe + (this.pelvisOffset * this.ikWeight) - crouchY - landDropY - combatDropY - actionDropY
      );
      // Preserve ProceduralAnimator's low slide drop while adapting cleanly to terrain slope height
      const slidePelvisY = Math.max(0.34 * SCALE, animPelvisY + this._slidePelvisOffset);
      const targetIkPelvisX = lerp(walkSway, animPelvisX, slideSmooth);
      const targetIkPelvisY = lerp(walkPelvisY, slidePelvisY, slideSmooth);
      // Blend smoothly by ikWeight so crossing ikWeight = 0.01 (sprint / jump takeoff) NEVER pops pelvis height!
      pelvisBone.position.x = lerp(animPelvisX, targetIkPelvisX, this.ikWeight);
      pelvisBone.position.y = lerp(animPelvisY, targetIkPelvisY, this.ikWeight);
    }
    // Update skeleton matrix world so hip bones reflect updated pelvis height
    root.updateMatrixWorld(true);

    // 4. Solve Two-Bone IK for each leg (with slide-aware knee poles & lead heel-dig sole tilt)
    this._solveLegIK('L', _activeFwd, _activeSide, slideSmooth, powerMix, slideSide === 1);
    this._solveLegIK('R', _activeFwd, _activeSide, slideSmooth, powerMix, slideSide === -1);
  }

  /**
   * Computes desired world orientation of foot sole to match terrain normal.
   * @private
   */
  _computeFootSoleOrientation(foot, fwdDir, dt) {
    const norm = foot.groundNormal;

    // If slope is walkable (normal Y > 0.35)
    if (norm.y > 0.35) {
      // Tangent forward direction projected onto surface plane
      _tangentFwd.copy(fwdDir).addScaledVector(norm, -fwdDir.dot(norm)).normalize();
      // Tangent right direction = Normal x TangentFwd
      _tangentRight.crossVectors(norm, _tangentFwd).normalize();

      // Construct rotation matrix: columns are [Right, Normal (Up), Forward]
      _soleMat.makeBasis(_tangentRight, norm, _tangentFwd);
      _targetFootQuat.setFromRotationMatrix(_soleMat);

      // Snap on first frame, smooth slerp thereafter
      if (!foot.initialized) {
        foot.worldQuat.copy(_targetFootQuat);
        foot.initialized = true;
      } else {
        const slerpFactor = 1 - Math.exp(-this.options.footAlignSpeed * dt);
        if (foot.worldQuat.dot(_targetFootQuat) < 0) {
          _targetFootQuat.set(-_targetFootQuat.x, -_targetFootQuat.y, -_targetFootQuat.z, -_targetFootQuat.w);
        }
        foot.worldQuat.slerp(_targetFootQuat, slerpFactor);
      }
    }
  }

  /**
   * Solves two-bone IK for a leg and writes local rotations to skeleton bones.
   * Supports slide-aware knee pole vectors (splaying the tucked trailing knee outward)
   * and terrain-normal heel-dig pitch for the outstretched sliding lead boot.
   * @private
   */
  _solveLegIK(side, fwdDir, sideDir, slideSmooth = 0, powerMix = 0, isLeadSlide = false) {
    const footData = this.feet[side];
    const thighBone = this.skeleton.getBone(footData.thighName);
    const shinBone = this.skeleton.getBone(footData.shinName);
    const footBone = this.skeleton.getBone(footData.boneName);
    const pelvisBone = this.skeleton.getBone('pelvis');

    if (!thighBone || !shinBone || !footBone || !pelvisBone) return;

    // 1. Hip World Position
    thighBone.getWorldPosition(_hipPos);

    // 2. Ankle Target World Position
    _targetPos.copy(footData.targetPos);

    // 3. Knee Pole Vector: normal forward flare blended smoothly into slide knee orientation
    _poleVec.copy(fwdDir).addScaledVector(sideDir, footData.sideSign * 0.12).normalize();
    if (slideSmooth > 0.01) {
      if (isLeadSlide) {
        // Outstretched sliding lead knee angles forward & slightly upward-outward
        _slidePole.copy(fwdDir).addScaledVector(sideDir, footData.sideSign * 0.16);
        _slidePole.y += 0.25 * powerMix;
      } else {
        // Tucked trailing knee splays cleanly outward to the side like an athletic power slide
        _slidePole.copy(fwdDir).multiplyScalar(lerp(0.90, 0.50, powerMix)).addScaledVector(sideDir, footData.sideSign * lerp(0.25, 0.95, powerMix));
      }
      if (_slidePole.lengthSq() > 1e-4) {
        _slidePole.normalize();
        _poleVec.lerp(_slidePole, slideSmooth).normalize();
      }
    }

    // 4. Run Analytical Two-Bone IK Solver
    this.solver.solve(_hipPos, _targetPos, _poleVec, this._ikResult);

    // 5. Apply Thigh Local Rotation:
    // Q_thigh_local = Q_pelvis_world^-1 * Q_thigh_world
    pelvisBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetThighQuat.copy(_invParentQuat).multiply(this._ikResult.upperWorldQuaternion);

    if (this.ikWeight < 0.999) {
      if (thighBone.quaternion.dot(_targetThighQuat) < 0) {
        _targetThighQuat.set(-_targetThighQuat.x, -_targetThighQuat.y, -_targetThighQuat.z, -_targetThighQuat.w);
      }
      thighBone.quaternion.slerp(_targetThighQuat, this.ikWeight);
    } else {
      thighBone.quaternion.copy(_targetThighQuat);
    }
    thighBone.updateMatrixWorld(true);

    // 6. Apply Shin Local Rotation:
    // Q_shin_local = Q_thigh_world^-1 * Q_shin_world
    thighBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetShinQuat.copy(_invParentQuat).multiply(this._ikResult.lowerWorldQuaternion);

    if (this.ikWeight < 0.999) {
      if (shinBone.quaternion.dot(_targetShinQuat) < 0) {
        _targetShinQuat.set(-_targetShinQuat.x, -_targetShinQuat.y, -_targetShinQuat.z, -_targetShinQuat.w);
      }
      shinBone.quaternion.slerp(_targetShinQuat, this.ikWeight);
    } else {
      shinBone.quaternion.copy(_targetShinQuat);
    }
    shinBone.updateMatrixWorld(true);

    // 7. Apply Foot Local Rotation (aligned to real terrain slope + heel-dig tilt on outstretched sliding lead boot)
    // Q_foot_local = Q_shin_world^-1 * Q_foot_world
    shinBone.getWorldQuaternion(_parentWorldQuat);
    _invParentQuat.copy(_parentWorldQuat).invert();
    _targetFootLocalQuat.copy(_invParentQuat).multiply(footData.worldQuat);

    if (isLeadSlide && slideSmooth > 0.02) {
      // Negative local X dorsiflexion angles toes up (~15°) relative to the exact ground slope so the heel skims cleanly
      _heelDigQuat.setFromAxisAngle(_axisXLocal, -0.26 * slideSmooth * Math.max(0.35, powerMix));
      _targetFootLocalQuat.multiply(_heelDigQuat);
    }

    if (this.ikWeight < 0.999) {
      if (footBone.quaternion.dot(_targetFootLocalQuat) < 0) {
        _targetFootLocalQuat.set(-_targetFootLocalQuat.x, -_targetFootLocalQuat.y, -_targetFootLocalQuat.z, -_targetFootLocalQuat.w);
      }
      footBone.quaternion.slerp(_targetFootLocalQuat, this.ikWeight);
    } else {
      footBone.quaternion.copy(_targetFootLocalQuat);
    }
    footBone.updateMatrixWorld(true);
  }
}
