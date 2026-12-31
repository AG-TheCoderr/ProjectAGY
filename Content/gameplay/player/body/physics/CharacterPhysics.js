import * as THREE from 'three';
import { CollisionGroups } from './CollisionGroups.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';
import { GroundSensor } from './GroundSensor.js';
import { LocomotionStateMachine, LocomotionState } from './LocomotionStateMachine.js';

/**
 * Project A.G.Y — CharacterPhysics.js
 * 
 * Manages the kinematic character capsule, Rapier Character Controller (KCC),
 * ground detection, slope climbing/sliding, autostep, coyote jumping, and collision response.
 */

const DEG_TO_RAD = Math.PI / 180;
const CAPSULE_TOTAL_HEIGHT = 1.75 * SCALE;
const CAPSULE_RADIUS = 0.30 * SCALE;
const CAPSULE_HALF_HEIGHT = (CAPSULE_TOTAL_HEIGHT * 0.5) - CAPSULE_RADIUS;
// Rest just outside the controller's contact margin. Tangential motion can
// then sweep for walls without grinding the capsule into its own support.
const FOOT_CLEARANCE = 0.02 * SCALE;
const STEP_HEIGHT = 0.40 * SCALE;
const BODY_OFFSET = CAPSULE_TOTAL_HEIGHT * 0.5 + FOOT_CLEARANCE;
const _ragdollImpulse = new THREE.Vector3();
const _upright = { x: 0, y: 0, z: 0, w: 1 };
const _down = { x: 0, y: -1, z: 0 };

export class CharacterPhysics {
  /**
   * @param {Object} RAPIER - Rapier3D module
   * @param {Object} world - Rapier3D World instance
   * @param {Object} [options]
   */
  constructor(RAPIER, world, options = {}) {
    this.R = RAPIER;
    this.world = world;

    this.options = {
      walkSpeed: 2.2 * SCALE,       // Natural athletic human walk (~6.31 m/s, 2.2 m/s at 1:1 human scale)
      sprintSpeed: 45.6456,         // Canonical sprint speed from Content/Sprint.js (20.748 * 2.2)
      crouchSpeed: 1.2 * SCALE,     // Stealth crouch walk (~3.44 m/s)
      jumpSpeed: 7.2 * SCALE,
      sprintJumpSpeed: 8.5 * SCALE, // Athletic explosive pop during sprint jumps (24.4 m/s)
      sprintJumpBoost: 1.15,        // 15% forward momentum leap boost
      gravity: 22.0 * SCALE,
      coyoteDuration: 0.10,
      jumpBufferDuration: 0.12,
      ragdollFallThreshold: 15.0 * SCALE, // Falling faster than threshold triggers ragdoll on land
      airGripSaveChance: 0.40,     // 40% ragdoll-prevention chance when holding Crouch/Grip early in air
      breakFallWindowSec: 0.26,    // Pressing Crouch within 260ms of touchdown guarantees Perfect Break-Fall (Ukemi)
      breakFallRollMinSpeed: 12.0, // Horizontal speed threshold to convert Break-Fall save into Shinobi Shoulder Roll
      // Analytical exponential smoothing parameters from CONTENT_PLAYER_MECHANICS_REFERENCE.md
      walkAccelRate: 8.5,          // Walk acceleration rate (1/s)
      walkBrakeRate: 12.0,         // Walk deceleration rate when keys released (1/s)
      counterStrafeRate: 20.0,     // High-traction bite when reversing direction (1/s)
      backwardSpeedRatio: 1.0,     // Normalized to 1.0 (backward walk equals forward walk at 10.374 m/s)
      sprintAccelRate: 5.3,        // Acceleration rate into full sprint (1/s)
      sprintBrakeRate: 10.0,        // Deceleration rate from sprint (1/s)
      airAccelRate: 1.8,           // Air steering rate (1/s)
      sprintAirControl: 0.36,     // Fraction of sprint pace available from a standing takeoff
      airDragRate: 0.6,            // Air drag rate for normal jumps (1/s)
      sprintAirDragRate: 0.10,     // Low air drag during sprint jumps to conserve soaring trajectory
      // Biomechanical Weight & Startup Inertia parameters
      startupDelay: 0.115,         // Time to full drive during the first planted step (seconds)
      startupCoilDrop: 0.10,       // Hip drop depth during coil (m)
      startupLean: 0.30,           // Forward torso lean during push-off surge (rad)
      reversalSkidTime: 0.24,      // Heel plant and release pose duration (seconds)
      // Slide mechanics from CONTENT_PLAYER_MECHANICS_REFERENCE.md Section 4
      slideDragRate: 6.0,          // Independent of the initial walk push-off
      maxFrictionReduction: 0.65,  // Friction reduced by up to 65% during slide
      slideDurationBase: 0.20,     // Base minimum slide duration (seconds)
      slideDurationMultiplier: 3.8,// Extra duration scaled by launch slide factor
      minSlideSpeed: 24.0,         // Minimum horizontal speed (m/s) required to engage ground power slide
      slideEndSpeed: 12.0,         // Speed (m/s) below which a ground slide smoothly finishes into walk/run
      // Pre-Jump Spring Compression parameters
      jumpWindupTime: 0.0,         // Duration of ground compression squat before vertical takeoff (s) (0.0 for instant takeoff)
      // Blended Slope-Normal Takeoff & Airborne Wall/Ridge Kick-Off parameters
      slopeJumpNormalFactor: 0.34, // Lateral normal kick fraction on non-flat ground
      slopeJumpPreserveUpFactor: 0.42, // Preserved uphill tangent vertical boost on steep ramps
      wallKickUpSpeed: 6.2 * SCALE,
      wallKickHorizSpeed: 6.8 * SCALE,
      wallKickCooldown: 0.22,
      ...options
    };

    // Movement & state variables
    this.position = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.yaw = options.yaw ?? Math.PI;
    this.targetYaw = this.yaw;
    this.yawVel = 0;             // Live rotational angular velocity (rad/s, + = CCW / Left)
    this.yawAccel = 0;           // Live rotational angular acceleration (rad/s²)
    this.turnLeadYaw = 0;        // Remaining signed heading error (targetYaw - yaw) driving head->chest->hip lead
    this.isPivoting = false;     // True during active weighted body turns / pivots
    this._preferredTurnSign = 1; // Stabilizes exact 180° reversals across ±PI seam

    // Decoupled Gaze & Turn-in-Place states
    this.camYaw = (this.yaw - Math.PI);
    this.cutHeading = null;
    this.lookDeltaYaw = 0;       // Signed angular difference between camera aim and character facing
    this.isTurningInPlace = false;
    this.turnInPlaceDir = 0;     // +1: turning right, -1: turning left
    this.turnInPlaceTime = 0;
    this._combatAlignTimer = 0;  // Smoothly turns body toward crosshair during 3P attacks
    this._strikeYaw = null;
    this.freeHeadingMode = false; // Armored Core 3P free-heading locomotion (synced by CameraSystem; always false in 1P)

    // Weight transfer & momentum states
    this.startupTimer = 0;
    this.startupFactor = 1.0;
    this.startupCoilRatio = 0.0;
    this.isStarting = false;
    this.isSkidding = false;
    this.skidTimer = 0;
    this.skidRatio = 0.0;
    this._skidStrength = 0;
    this._lastDriveX = this._lastDriveZ = 0;
    this._plantTime = this.replant = 0;
    this._isInputActive = false;
    this.steeringLoad = 0;       // 0..1 from PostureSystem, only affects changes of course

    // Dynamic Momentum Slide states
    this.queuedSlideFactor = 0;
    this.activeSlideFactor = 0;
    this.slideTimer = 0;
    this.isSliding = false;
    this.isVoluntarySlide = false;
    this.slideDirection = new THREE.Vector3(0, 0, 1);
    this._slideCooldown = 0;
    this._wasCrouchHeld = false;
    this._wasSprintHeld = false;

    // 3D Sudden Motion / Trajectory Impulse Telemetry (Zero-GC)
    this.isDashing3D = false;
    this.suddenImpulse = new THREE.Vector3();
    this._carryTime = this._carryDuration = this._carrySpeed = 0;
    this._carryX = this._carryZ = 0;
    this.suddenImpulseAge = 10.0;

    // Pre-jump spring compression & heavy leap arc state
    this.isJumpCompressing = false;
    this.jumpCompressTimer = 0;
    this.jumpCompressRatio = 0.0;
    this._isLeapArc = false;     // Heavy downward-dip athletic leap gravity (only for charged Launch leaps)

    // Kinematic speed & weight metrics (MD Section 3 & 7)
    this.isSprinting = false;
    this.speedNorm = 0;
    this.normAccel = 0;
    this.prevSpeed = 0;

    this.grounded = false;
    this.wasGrounded = false;
    this.airborneTimer = 0;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.jumpHeld = false;

    this.crouchAmount = 0;
    this.crouchVelocity = 0;

    // Height-proportional landing impact telemetry (Zero-GC)
    this._airPeakY = options.position?.y ?? 0;
    this.lastLandImpact = 0.0;
    this.lastFallHeight = 0.0;
    this.landImpactAge = 10.0;

    // Flinch / knockback spring offset (x = pitch flinch, z = roll flinch)
    this.flinch = { x: 0, z: 0, vx: 0, vz: 0 };

    // Callbacks
    this.onJump = options.onJump ?? null;
    this.onLand = options.onLand ?? null;
    this.onCollision = options.onCollision ?? null;
    this.onRagdollTrigger = options.onRagdollTrigger ?? null;
    this.onSprintJump = options.onSprintJump ?? null;
    this.onWallKick = options.onWallKick ?? null;
    this.onWallKickCheck = options.onWallKickCheck ?? null;
    this.onHardStop = options.onHardStop ?? null;
    this.onPivotWhip = options.onPivotWhip ?? null;
    this.onGroundGrip = options.onGroundGrip ?? null;
    this.onBreakFallRoll = options.onBreakFallRoll ?? null;
    this._hardStopCooldown = 0;
    this._pivotWhipCooldown = 0;
    this._wallContactTime = 0;
    this._hardStopLeadSide = 1;
    this.isAirBracing = false;
    this._airCrouchHeldTime = 0;
    this.isGroundGripping = false;
    this._groundGripMinTimer = 0;
    this.isPlungeAttacking = false;
    this._groundGripSide = 1;
    this.lastBreakFallSaved = false;
    this.lastBreakFallPerfect = false;
    this.isPlungeAttacking = false;
    this.wasSprintJump = false;
    this._isLeapArc = false;
    this.airWallKicksRemaining = 1;
    this._wallKickCooldown = 0;
    this._airAttackLiftCount = 0;
    this.isImmuneToFallRagdoll = false;
    this._dashActiveTime = 0;
    this._dashFloatTime = 0;
    this._dashContactTimer = 0;
    this._dashContactPendingSustain = 0;
    this._dashContactPendingFloat = 0;
    this._dashVelocity = new THREE.Vector3();
    this._dashPendingVelocity = new THREE.Vector3();
    this._dashContinuousForce = new THREE.Vector3();
    this._dashPendingContinuous = new THREE.Vector3();
    this._dashMode = 'force';

    // Centralized terrain probe and locomotion state machine
    this.groundSensor = new GroundSensor(this.R, this.world, {
      capsuleRadius: CAPSULE_RADIUS,
      capsuleTotalHeight: CAPSULE_TOTAL_HEIGHT,
      footClearance: FOOT_CLEARANCE,
      stepHeight: STEP_HEIGHT
    });
    this.groundNormal = this.groundSensor.normal;
    this.stateMachine = new LocomotionStateMachine();

    // Temporary scratch vectors
    this._wasTeleported = false;
    this._scratchVec = new THREE.Vector3();
    this._scratchMovement = { x: 0, y: 0, z: 0 };
    this._scratchTranslation = { x: 0, y: 0, z: 0 };

    this._initKinematicCapsule(options.position ?? { x: 0, y: 0, z: 0 });
  }

  /**
   * Whether the character is actively translating across the ground or airborne with horizontal momentum.
   * @returns {boolean}
   */
  get isMoving() {
    return (this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z) > 0.04 || this._isInputActive;
  }

  /**
   * Initializes Rapier kinematic rigid body, capsule collider, and KCC.
   * @private
   */
  _initKinematicCapsule(pos) {
    const R = this.R;
    const w = this.world;

    // Body origin sits at the center of the capsule
    const spawnY = pos.y + BODY_OFFSET;
    const bodyDesc = R.RigidBodyDesc.kinematicPositionBased().setTranslation(pos.x, spawnY, pos.z);
    this.body = w.createRigidBody(bodyDesc);

    // Collider
    const colliderDesc = R.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS)
      .setCollisionGroups(CollisionGroups.CHARACTER_CAPSULE);
    this.collider = w.createCollider(colliderDesc, this.body);

    // Character Controller (KCC)
    this.kcc = w.createCharacterController(0.015 * SCALE);
    this.kcc.setUp({ x: 0, y: 1, z: 0 });
    this.kcc.enableAutostep(STEP_HEIGHT, 0.10 * SCALE, true);
    this.kcc.enableSnapToGround(0.85 * SCALE);
    this.kcc.setMaxSlopeClimbAngle(78 * DEG_TO_RAD);
    this.kcc.setMinSlopeSlideAngle(78 * DEG_TO_RAD);
    this.kcc.setApplyImpulsesToDynamicBodies(true);
    this.kcc.setCharacterMass(70.0 * SCALE);

    this.position.set(pos.x, pos.y, pos.z);
  }

  /**
   * Updates kinematic physics movement against camera yaw and player input.
   * @param {number} dt - Timestep in seconds
   * @param {Object} input - { x, z, jump, sprint, crouch }
   * @param {number} [camYaw=this.yaw] - Camera facing angle
   * @param {number} [footwork=0] - Unarmed ground response, from planted (0) to free (1)
   * @param {Object} [striking] - Equipped weapon during a melee stroke
   */
  update(dt, input, camYaw = (this.yaw - Math.PI), footwork = 0, striking = null) {
    if (!(dt > 0)) return;
    const v = this.velocity;
    const was = this.grounded;
    const startVx = v.x, startVz = v.z;
    this.wasGrounded = was;
    this._plantTime = Math.max(0, this._plantTime - dt);
    this.replant = Math.max(0, this.replant - dt / 0.16);
    if (!was || input.crouch || this.isGroundGripping || this.activeSlideFactor > 0.12) {
      this._lastDriveX = this._lastDriveZ = this._plantTime = this.replant = 0;
    }
    this._wasTeleported = false;

    this.camYaw = camYaw;

    // Decay sudden-motion impulse telemetry & slide cooldown
    const impDecay = Math.exp(-8.5 * dt);
    this.suddenImpulse.multiplyScalar(impDecay);
    if (this.suddenImpulse.lengthSq() < 1e-4) this.suddenImpulse.set(0, 0, 0);
    this.suddenImpulseAge = Math.min(10.0, this.suddenImpulseAge + dt);
    if (this._slideCooldown > 0) this._slideCooldown = Math.max(0, this._slideCooldown - dt);
    if (this._combatAlignTimer > 0) this._combatAlignTimer = Math.max(0, this._combatAlignTimer - dt);
    if (this._hardStopCooldown > 0) this._hardStopCooldown = Math.max(0, this._hardStopCooldown - dt);
    if (this._pivotWhipCooldown > 0) this._pivotWhipCooldown = Math.max(0, this._pivotWhipCooldown - dt);
    this.landImpactAge = Math.min(10.0, this.landImpactAge + dt);
    this.isDashing3D = (this._dashContactTimer > 0 || this._dashActiveTime > 0 || this._dashFloatTime > 0);

    // 1. Resolve world-space movement vector from input and camera yaw
    // In Three.js, camera looks along -Z (yaw=0), right is along +X
    const inX = input.x ?? 0;
    const inZ = input.z ?? 0;
    const sinCam = Math.sin(camYaw);
    const cosCam = Math.cos(camYaw);
    let worldX = inX * cosCam - inZ * sinCam;
    let worldZ = -inX * sinCam - inZ * cosCam;
    const inputMag = Math.hypot(inX, inZ);
    const hasMoveInput = inputMag > 0.10;
    const jumpPressed = input.jump && !this.jumpHeld;
    this.jumpHeld = !!input.jump;
    if (jumpPressed) this.jump();
    // Evaluate the press at the start of this tick, before charging
    // the frame against its buffer. A held button cannot queue a refill.
    const jumpRequested = jumpPressed || this.jumpBufferTimer > 0;
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    if (inputMag > 1.0) {
      worldX /= inputMag;
      worldZ /= inputMag;
    }

    // Keep movement and look free. The committed edge can still correct
    // about ten degrees, but cannot follow a sidestep through a full turn.
    if (this.cutHeading != null && !jumpRequested) {
      const angle = camYaw - this.cutHeading;
      camYaw = this.cutHeading + Math.max(-0.18, Math.min(0.18, Math.atan2(Math.sin(angle), Math.cos(angle))));
    }

    // 2. Decoupled Look Gaze & Weighted 2nd-Order Rotational Inertia
    // - Aim-Locked mode (1P & Classic 3P): character faces camera aim (camYaw + PI)
    // - Free-Heading mode (Armored Core 3P): character turns with physical angular momentum
    //   toward 360° movement vector inside camera view, allows free 360° camera orbit while idle,
    //   and pivots crisply to crosshair during combat attacks!
    let deltaYaw = (camYaw + Math.PI) - this.yaw;
    deltaYaw = Math.atan2(Math.sin(deltaYaw), Math.cos(deltaYaw));

    const currentSpeedSq = v.x * v.x + v.z * v.z;
    const currentHorizSpeed = Math.sqrt(currentSpeedSq);
    const isMoving = hasMoveInput || currentSpeedSq > 0.04;
    const walkSpdRef = Math.max(1.0, this.options.walkSpeed);
    const sprintSpdRef = Math.max(walkSpdRef + 1.0, this.options.sprintSpeed);
    const speedInertiaT = THREE.MathUtils.clamp((currentHorizSpeed - walkSpdRef) / (sprintSpdRef - walkSpdRef), 0.0, 1.0);
    const hYaw = Math.min(Math.max(dt || 0, 0.0001), 0.05);
    // Only the combat pivot gets a correction. The view, stored camera
    // yaw and world-space movement axes stay entirely input-driven.
    const assist = striking?.assist;
    assist?.prepare(this, striking, input, jumpRequested);
    // Finish an assisted cut on its committed line for the remainder of
    // the combat pivot. No actor or target is sampled during recovery.
    if (!this._combatAlignTimer || jumpRequested || input.dodge) this._strikeYaw = null;
    else if (assist?.active && assist.direct && assist.phase >= 1) this._strikeYaw = assist.heading;
    const combatYaw = assist?.active ? assist.heading : this._strikeYaw ?? camYaw + Math.PI;

    if (this.freeHeadingMode) {
      this.isTurningInPlace = false;
      this.turnInPlaceTime = 0;

      if (this._combatAlignTimer > 0) {
        // Follow the planted attack line or the manual guard direction.
        this.turnLeadYaw = this._stepYawSpring(combatYaw, 24.0, 18.5, hYaw);
        this.lookDeltaYaw += (0 - this.lookDeltaYaw) * (1 - Math.exp(-18.0 * hYaw));
      } else if (hasMoveInput) {
        // Free 360° locomotion heading: athletic 2nd-order angular momentum (heavier carve inertia at sprint speed)
        const moveHeadingYaw = Math.atan2(worldX, worldZ);
        const rawErr = Math.atan2(Math.sin(moveHeadingYaw - this.yaw), Math.cos(moveHeadingYaw - this.yaw));
        const reversalWeight = (Math.abs(rawErr) > 2.05 && currentHorizSpeed > walkSpdRef * 0.55) ? 0.88 : 1.0;
        const turnOmega = THREE.MathUtils.lerp(13.4, 10.6, speedInertiaT) * reversalWeight;
        const maxTurnSpd = THREE.MathUtils.lerp(11.2, 8.8, speedInertiaT);
        this.turnLeadYaw = this._stepYawSpring(moveHeadingYaw, turnOmega, maxTurnSpd, hYaw);
        this.lookDeltaYaw += (0 - this.lookDeltaYaw) * (1 - Math.exp(-14.0 * hYaw));
      } else if (currentSpeedSq > 1.0 && !this.isSkidding) {
        // Coasting / sliding / airborne momentum: gently align along travel trajectory
        const velHeadingYaw = Math.atan2(v.x, v.z);
        this.turnLeadYaw = this._stepYawSpring(velHeadingYaw, 7.5, 6.5, hYaw);
        this.lookDeltaYaw += (0 - this.lookDeltaYaw) * (1 - Math.exp(-10.0 * hYaw));
      } else {
        // Idle free-camera orbit: settle residual rotational momentum smoothly & allow subtle camera glance
        this._coastYawToRest(hYaw);
        this.turnLeadYaw += (0 - this.turnLeadYaw) * (1 - Math.exp(-14.0 * hYaw));
        deltaYaw = Math.atan2(Math.sin((camYaw + Math.PI) - this.yaw), Math.cos((camYaw + Math.PI) - this.yaw));
        const gazeTarget = Math.abs(deltaYaw) <= 1.25 ? (deltaYaw * 0.45) : 0.0;
        this.lookDeltaYaw += (gazeTarget - this.lookDeltaYaw) * (1 - Math.exp(-8.0 * hYaw));
      }
    } else if (isMoving || this._combatAlignTimer > 0) {
      // Classic Aim-Locked / 1P: weighted 2nd-order body rotation tracking camera facing
      // (1P camera & 1P combatMount remain 100% mouse-locked with zero latency!)
      this.isTurningInPlace = false;
      this.turnInPlaceTime = 0;
      const isCombatAlign = this._combatAlignTimer > 0;
      const turnOmega = isCombatAlign ? 24.0 : THREE.MathUtils.lerp(13.2, 10.5, speedInertiaT);
      const maxTurnSpd = isCombatAlign ? 18.5 : THREE.MathUtils.lerp(11.0, 8.8, speedInertiaT);
      this.turnLeadYaw = this._stepYawSpring(combatYaw, turnOmega, maxTurnSpd, hYaw);
      // Look delta yaw returns to zero while live turnLeadYaw drives head -> chest -> hip kinetic lead
      this.lookDeltaYaw += (0 - this.lookDeltaYaw) * (1 - Math.exp(-16.0 * hYaw));
    } else {
      // Stationary / Idle (Classic Aim-Locked / 1P): Keep feet planted and decouple gaze until pivot threshold
      const TURN_THRESHOLD = 1.22; // ~70 degrees in radians
      const EXIT_THRESHOLD = 0.08; // ~4.5 degrees in radians

      if (!this.isTurningInPlace) {
        if (Math.abs(deltaYaw) > TURN_THRESHOLD) {
          this.isTurningInPlace = true;
          this.turnInPlaceDir = Math.sign(deltaYaw);
          this.turnInPlaceTime = 0;
        }
      }

      if (this.isTurningInPlace) {
        // Weighted S-curve stepping pivot (replaces flat constant-speed linear turret turn!)
        deltaYaw = this._stepYawSpring(camYaw + Math.PI, 9.5, 6.2, hYaw);
        this.turnInPlaceDir = Math.sign(deltaYaw || this.yawVel || this.turnInPlaceDir || 1);
        this.turnInPlaceTime += hYaw;

        if (Math.abs(deltaYaw) < EXIT_THRESHOLD && Math.abs(this.yawVel) < 1.2) {
          this.isTurningInPlace = false;
          this.turnInPlaceTime = 0;
        }
      } else {
        this._coastYawToRest(hYaw);
        deltaYaw = Math.atan2(Math.sin((camYaw + Math.PI) - this.yaw), Math.cos((camYaw + Math.PI) - this.yaw));
      }

      // Stationary idle gaze is carried by lookDeltaYaw; zero turnLeadYaw so head/chest never double-twist
      this.lookDeltaYaw = deltaYaw;
      this.turnLeadYaw += (0 - this.turnLeadYaw) * (1 - Math.exp(-16.0 * hYaw));
    }

    this.isPivoting = Boolean(
      this.isTurningInPlace ||
      Math.abs(this.turnLeadYaw) > 0.24 ||
      Math.abs(this.yawVel) > 1.6
    );

    // 3. Determine movement speed and gait state
    const isMovingForward = (input.z ?? 0) > 0.1;
    const isMovingBackward = (input.z ?? 0) < -0.1;
    const isPureStrafe = Math.abs(input.x ?? 0) > 0.1 && Math.abs(input.z ?? 0) <= 0.1;

    const quick = was && !input.crouch && !this.isGroundGripping && !this.isSliding && !this.isDashing3D ? footwork : 0;
    let targetSpeed = this.options.walkSpeed;
    this.isSprinting = false;

    if (input.crouch) {
      targetSpeed = this.options.crouchSpeed;
    } else if (this.freeHeadingMode && this._combatAlignTimer <= 0) {
      // In Armored Core Free-Heading 3P mode, character turns to run forward in any 360° WASD direction
      if (input.sprint && hasMoveInput) {
        targetSpeed = this.options.sprintSpeed;
        this.isSprinting = true;
      }
    } else if (input.sprint && isMovingForward) {
      targetSpeed = this.options.sprintSpeed;
      this.isSprinting = true;
    } else if (input.sprint && isPureStrafe) {
      // Pressing A or D while sprinting smoothly carves at high speed instead of snapping down to walk crab-strafe
      targetSpeed = this.options.sprintSpeed * 0.88;
      this.isSprinting = true;
    } else if (isMovingBackward) {
      targetSpeed *= this.options.backwardSpeedRatio; // 0.5 from MD
    } else if (isPureStrafe) {
      targetSpeed *= 0.85 + 0.09 * quick; // Pure strafe speed
    }

    // 4. Horizontal Acceleration & Deceleration (Exact Exponential Smoothing from MD Section 3)
    let targetVx = worldX * targetSpeed;
    let targetVz = worldZ * targetSpeed;
    const curSpeed = currentHorizSpeed;

    if (was) {
      // Voluntary Power Ground Slide trigger (only engages at high speed >= minSlideSpeed)
      const crouchHeld = !!input.crouch;
      const crouchJustPressed = crouchHeld && !this._wasCrouchHeld;
      this._wasCrouchHeld = crouchHeld;
      const sprintHeld = !!input.sprint;
      const sprintJustPressed = sprintHeld && !this._wasSprintHeld;
      this._wasSprintHeld = sprintHeld;
      const minSlideSpd = this.options.minSlideSpeed ?? 24.0;

      // Ground-Grip Hold Management: stays locked in 3-point palm grip while Crouch is held
      // (cancels cleanly on releasing Crouch, moving after impact lock, Sprint+Move, or 0ms Jump takeoff)
      if (this.isGroundGripping) {
        this._groundGripMinTimer = Math.max(0, this._groundGripMinTimer - dt);
        if (
          (!crouchHeld && this._groundGripMinTimer <= 0) ||
          (hasMoveInput && this._groundGripMinTimer <= 0) ||
          (sprintHeld && hasMoveInput) ||
          jumpRequested
        ) {
          this.isGroundGripping = false;
          this._groundGripMinTimer = 0;
        } else {
          // Earth-anchored impact catch: zero target velocity while palm slams and arrests drift
          targetVx = 0;
          targetVz = 0;
        }
      }

      if (!jumpRequested && crouchJustPressed && curSpeed >= minSlideSpd && this._slideCooldown <= 0 && this.activeSlideFactor < 0.35) {
        const slideFactor = THREE.MathUtils.clamp(curSpeed / this.options.sprintSpeed, 0.50, 0.92);
        this.activeSlideFactor = Math.max(this.activeSlideFactor, slideFactor);
        this.slideTimer = Math.max(this.slideTimer, 0.55 + slideFactor * 0.65);
        this.isVoluntarySlide = true;
        this._slideCooldown = 0.35;
        // Drop the hips into the glide. Only the approach and the slope
        // supply horizontal momentum, even on a one-frame slide cancel.
        this._recordSuddenImpulse(0, -3.5, 0);
      } else if (
        this.activeSlideFactor > 0 &&
        hasMoveInput &&
        ((sprintHeld && !crouchHeld) || sprintJustPressed)
      ) {
        // Sprinting immediately after (or pressing Sprint freshly during) ANY slide — voluntary,
        // landing auto-slide, or charged launch slide — cancels the slide immediately so the
        // character rises straight into an upright sprint stride instead of staying stuck sliding!
        this.activeSlideFactor = 0;
        this.slideTimer = 0;
        this.isVoluntarySlide = false;
        this.isSliding = false;
        // Ensure sprint speed target applies immediately even if crouch overlapped for a frame
        if (sprintJustPressed) {
          targetSpeed = this.options.sprintSpeed;
          targetVx = worldX * targetSpeed;
          targetVz = worldZ * targetSpeed;
          this.isSprinting = true;
        }
      } else if (this.isVoluntarySlide && !crouchHeld) {
        // Releasing crouch/slide key without sprinting tapers cleanly back to walk/coast
        this.slideTimer = Math.min(this.slideTimer, 0.08);
        this.isVoluntarySlide = false;
      }

      // While actively sliding (not cancelled), keep isSprinting mutually exclusive with slide stance
      if (this.activeSlideFactor > 0.08 && this.slideTimer > 0) {
        this.isSprinting = false;
      }

      // At takeoff the foot has already left the ground. Preserve the
      // approach speed instead of braking for a whole render frame.
      if (jumpRequested && curSpeed > 0.05 && (this.isSprinting || !this.options.jumpWindupTime)) {
        this.isStarting = this.isSkidding = this._isInputActive = false;
        this.startupCoilRatio = this.skidRatio = this.skidTimer = 0;
      } else if (input.dodge && !jumpRequested) {
        // Only replace the ground drive. The usual terrain projection,
        // collidable sweep, wall slide and ledge tests still own the step.
        this.isStarting = this.isSkidding = this._isInputActive = this.isSprinting = false;
        this.startupCoilRatio = this.skidRatio = this.skidTimer = 0;
        v.x = input.dodge.vx;
        v.z = input.dodge.vz;
      } else if (hasMoveInput) {
        const stick = Math.min(1, inputMag);
        const dirX = worldX / stick;
        const dirZ = worldZ / stick;
        const along = v.x * dirX + v.z * dirZ;

        // Startup Weight & Delay Detection (Initiating movement from stop/low speed)
        if (!this._isInputActive) {
          this._isInputActive = true;
          if (curSpeed < this.options.walkSpeed * 0.35) {
            this.isStarting = true;
            this.startupTimer = 0;
          }
        }

        // Weight the plant by both stick pressure and opposition. A small
        // correction shouldn't consume the next full pivot or kick the camera.
        if (!this.isSkidding && !this.isGroundGripping && this.activeSlideFactor <= 0.15 &&
            curSpeed > this.options.walkSpeed * 0.65) {
          const strength = stick * THREE.MathUtils.smoothstep(-along / curSpeed, 0.35, 0.94);
          if (strength > 0.35) {
            this.isSkidding = true;
            this._skidStrength = strength;
            this.skidTimer = Math.max(0.01, this.options.reversalSkidTime ?? 0.14);
            this._recordSuddenImpulse(-v.x * 0.45 * strength, 0, -v.z * 0.45 * strength);

            // Trigger dramatic 180° Pivot Whip pose when cutting hard at fast run / sprint speed
            const minPivotSpd = Math.max(11.5, this.options.walkSpeed * 1.45);
            if (curSpeed >= minPivotSpd && this._pivotWhipCooldown <= 0) {
              const crossY = (v.z * dirX - v.x * dirZ) / curSpeed;
              let whipSide;
              if (Math.abs(crossY) > 0.08) {
                whipSide = crossY > 0 ? -1 : 1; // +1 = whip right, -1 = whip left
              } else {
                whipSide = (this._preferredTurnSign || 1) >= 0 ? -1 : 1;
              }
              const whipIntensity = THREE.MathUtils.clamp((curSpeed - 9.0) / 24.0, 0.72, 1.42);
              this._pivotWhipCooldown = 0.34;
              this.onPivotWhip?.(whipIntensity * strength, whipSide, dirX, dirZ, curSpeed);
            }
          }
        }

        // The heel-plant pose can finish after velocity crosses zero. Restarting
        // the startup coil here used to cause a second dip at full stride.
        if (this.isSkidding) {
          this.skidTimer = Math.max(0, this.skidTimer - dt);
          this.isSkidding = this.skidTimer > 0;
          this.skidRatio = this._skidStrength * this.skidTimer / Math.max(0.01, this.options.reversalSkidTime ?? 0.14);
        } else {
          this.skidRatio = 0;
        }

        if (this.isStarting) {
          const duration = Math.max(0.0001, this.options.startupDelay);
          // Sample the push halfway through this tick for similar 30–144 Hz starts.
          const t = Math.min(1, (this.startupTimer + dt * 0.5) / duration);
          const drive = 0.36 + 0.64 * t * t * (3 - 2 * t);
          targetVx *= drive;
          targetVz *= drive;
          this.startupTimer += dt;
          this.startupFactor = Math.min(1, this.startupTimer / duration);
          // Load the first foot, then extend into the run. The curve starts
          // and ends at rest and peaks one third of the way through the step.
          const phase = this.startupFactor;
          this.startupCoilRatio = stick * 6.75 * phase * (1 - phase) * (1 - phase);
          this.isStarting = this.startupFactor < 1;
        } else {
          this.startupFactor = 1;
          this.startupCoilRatio = 0;
        }

        // Dynamic momentum slide timer countdown (sustained longer when sliding downhill)
        if (this.slideTimer > 0) {
          let decayRate = 1.0;
          if (crouchHeld && this.groundSensor.hit && !this.groundSensor.isFlat) {
            const slopeVy = this.groundSensor.computeSlopeTangentVy(v.x, v.z);
            if (slopeVy < -1.5) {
              decayRate = 0.25;
              const boostAccel = Math.min(18.0, -slopeVy * 0.95) * dt;
              const spd = Math.hypot(v.x, v.z);
              if (spd > 1.0 && spd < this.options.sprintSpeed * 1.08) {
                v.x += (v.x / spd) * boostAccel;
                v.z += (v.z / spd) * boostAccel;
              }
            }
          }
          this.slideTimer -= dt * decayRate;
          if (this.slideTimer <= 0) {
            this.slideTimer = 0;
            this.activeSlideFactor = 0;
            this.isVoluntarySlide = false;
          }
        }

        if (this.activeSlideFactor > 0) {
          // Keep power slides low-friction, including downhill carry.
          const frictionScale = along >= 0 ? 0.85 : 0.70;
          const rate = this.options.slideDragRate * Math.max(0.18, 1 - this.options.maxFrictionReduction * this.activeSlideFactor * frictionScale);
          const blend = 1 - Math.exp(-rate * dt);
          v.x += (targetVx - v.x) * blend;
          v.z += (targetVz - v.z) * blend;
        } else {
          const rate = this.isSprinting ? this.options.sprintAccelRate : this.options.walkAccelRate;
          const target = targetVx * dirX + targetVz * dirZ;
          this._driveGround(dt, dirX, dirZ, along, target, rate, curSpeed, stick, quick);
        }
      } else {
        // Braking / keys released:
        const wasMovingInput = this._isInputActive;
        this._isInputActive = false;
        this.isStarting = false;
        this.startupTimer = 0;
        this.startupFactor = 0;
        this.startupCoilRatio = 0;
        this.isSkidding = false;
        this.skidTimer = 0;

        // Sprint Hard-Stop Heel-Dig Plant trigger on releasing movement from sprint/dash speed
        const minHardStopSpd = Math.max(18.0, this.options.walkSpeed * 2.2);
        if (wasMovingInput && curSpeed >= minHardStopSpd && this.activeSlideFactor <= 0.12 && this._hardStopCooldown <= 0) {
          const stopIntensity = THREE.MathUtils.clamp((curSpeed - 14.0) / 24.0, 0.68, 1.38);
          this._hardStopLeadSide = -this._hardStopLeadSide;
          this._hardStopCooldown = 0.36;
          this._recordSuddenImpulse(-v.x * 0.26, 0, -v.z * 0.26);
          const invSpd = 1.0 / Math.max(0.001, curSpeed);
          this.onHardStop?.(stopIntensity, this._hardStopLeadSide, v.x * invSpd, v.z * invSpd, curSpeed);
        }

        // High-speed sprint/dash brake skid ratio (only triggers when braking from great speed > 28 m/s)
        const minBrakeSkidSpd = Math.max(28.0, (this.options.minSlideSpeed ?? 24.0) * 1.15);
        if (curSpeed > minBrakeSkidSpd && this.activeSlideFactor <= 0.08) {
          this.skidRatio = THREE.MathUtils.clamp((curSpeed - (minBrakeSkidSpd - 4.0)) / 22.0, 0.0, 1.0);
        } else {
          this.skidRatio = 0;
        }

        // Dynamic momentum slide timer countdown during braking
        if (this.slideTimer > 0) {
          this.slideTimer -= dt;
          if (this.slideTimer <= 0) {
            this.slideTimer = 0;
            this.activeSlideFactor = 0;
            this.isVoluntarySlide = false;
          }
        }

        const rate = (curSpeed > this.options.walkSpeed * 1.1)
          ? this.options.sprintBrakeRate
          : this.options.walkBrakeRate;

        if (curSpeed > 0) {
          // Sliding keeps its glide. On foot, a planted boot supplies a
          // final, constant braking force so the last stride actually ends.
          const sliding = this.activeSlideFactor > 0;
          const drag = sliding ? rate * Math.max(0.15, 1 - this.options.maxFrictionReduction * this.activeSlideFactor)
            : rate + (this.isGroundGripping ? 20 : 0);
          const bias = sliding ? 0 : this.options.walkSpeed * 3.4 / Math.max(0.001, drag);
          const nextSpeed = Math.max(0, (curSpeed + bias) * Math.exp(-drag * dt) - bias);
          const scale = nextSpeed / curSpeed;
          v.x *= scale;
          v.z *= scale;
        }
      }
    } else {
      // Airborne (Air Control & Drag from MD Section 3):
      const airCrouch = !!input.crouch;
      if (airCrouch) {
        if (!this.isAirBracing) {
          this.isAirBracing = true;
          this._airCrouchHeldTime = 0.0;
        } else {
          this._airCrouchHeldTime += dt;
        }
      } else {
        this.isAirBracing = false;
        this._airCrouchHeldTime = 0.0;
      }
      this.isGroundGripping = false;
      this._groundGripMinTimer = 0;
      this._wasCrouchHeld = airCrouch;
      this._wasSprintHeld = !!input.sprint;
      this.isVoluntarySlide = false;
      this._isInputActive = false;
      this.isStarting = false;
      this.startupTimer = 0;
      this.startupFactor = 1.0;
      this.startupCoilRatio = 0;
      this.isSkidding = false;
      this.skidTimer = 0;
      this.skidRatio = 0;

      if (this._dashContactTimer > 0) {
        // Anime micro boot-plant contact beat (~32ms): holds cleanly against manifested crystal tile
        // before exploding off along _dashPendingVelocity!
        this._dashContactTimer = Math.max(0, this._dashContactTimer - dt);
        const holdBrake = Math.exp(-26.0 * dt);
        v.x *= holdBrake;
        v.y *= holdBrake;
        v.z *= holdBrake;
        if (this._dashContactTimer <= 0) {
          v.copy(this._dashPendingVelocity);
          this._dashVelocity.copy(this._dashPendingVelocity);
          this._dashContinuousForce.copy(this._dashPendingContinuous);
          this._dashActiveTime = this._dashContactPendingSustain;
          this._dashFloatTime = this._dashContactPendingFloat;
          this._recordSuddenImpulse(v.x, v.y, v.z);
          const dMag = Math.hypot(v.x, v.y, v.z) || 1.0;
          const dHoriz = Math.hypot(v.x, v.z);
          const horizRatio = dHoriz / dMag;
          if (horizRatio > 0.55 && dHoriz >= (this.options.minSlideSpeed ?? 24.0)) {
            this.queueSlide(THREE.MathUtils.clamp(horizRatio * 0.72, 0.32, 0.78));
          }
        }
      } else if (this._dashActiveTime > 0) {
        this._dashActiveTime = Math.max(0, this._dashActiveTime - dt);
        if (this._dashMode === 'force' || this._dashMode === 'ricochet' || this._dashMode === 'hybrid') {
          // Force / Ricochet mode: continuous thrust sustains crisp straight-line launch off tile
          if (this._dashContinuousForce.lengthSq() > 1e-4) {
            v.x += this._dashContinuousForce.x * dt;
            v.y += this._dashContinuousForce.y * dt;
            v.z += this._dashContinuousForce.z * dt;
          }
          const drag = Math.exp(-0.06 * dt);
          v.x *= drag;
          v.z *= drag;
        } else {
          // Direct velocity lock mode
          v.x = this._dashVelocity.x;
          v.y = this._dashVelocity.y;
          v.z = this._dashVelocity.z;
        }
      } else {
        if (hasMoveInput) {
          // Steer with a bounded impulse. A sprint jump or skill can carry
          // excess speed, but holding a key cannot keep adding to that speed.
          const control = this.wasSprintJump
            ? Math.max(this.options.walkSpeed, this.options.sprintSpeed * this.options.sprintAirControl)
            : this.options.walkSpeed;
          const drive = Math.min(targetSpeed, Math.max(curSpeed, control));
          // An archer can carve across the sight line faster. The same
          // speed ceiling, drag and gravity still apply through the jump.
          const steering = 1 + 1.1 * (input.bowAim || 0);
          const impulse = drive * (1 - Math.exp(-this.options.airAccelRate * steering * dt));
          v.x += worldX * impulse;
          v.z += worldZ * impulse;
          const limit = Math.max(curSpeed, drive * Math.min(1, inputMag));
          const speedSq = v.x * v.x + v.z * v.z;
          if (speedSq > limit * limit) {
            const scale = limit / Math.sqrt(speedSq);
            v.x *= scale;
            v.z *= scale;
          }
        }
        const dragRate = this.wasSprintJump ? (this.options.sprintAirDragRate ?? 0.10) : this.options.airDragRate;
        const drag = Math.exp(-dragRate * dt);
        v.x *= drag;
        v.z *= drag;
      }
    }

    // 5. Jump buffering, pre-jump spring compression & Coyote time
    if (this._wallKickCooldown > 0) this._wallKickCooldown = Math.max(0, this._wallKickCooldown - dt);
    this.coyoteTimer = was && this.stateMachine.airborneHysteresisTimer === 0
      ? this.options.coyoteDuration : Math.max(0, this.coyoteTimer - dt);

    if (!was) {
      this.isJumpCompressing = false;
      this.jumpCompressTimer = 0;
      this.jumpCompressRatio = 0.0;
    }

    if (jumpRequested && this.coyoteTimer > 0 && !this.isJumpCompressing) {
      const isSprinting = this.isSprinting;
      // Sprint jumps take off instantaneously with 0ms windup for snappy athletic responsiveness
      const windup = isSprinting ? 0.0 : Math.max(0, this.options.jumpWindupTime ?? 0.0);
      if (windup > 0.001 && was) {
        this.isJumpCompressing = true;
        this.jumpCompressTimer = windup;
        this.jumpCompressRatio = 1.0;
        this.jumpBufferTimer = 0;
        this.coyoteTimer = 0;
      } else {
        const jSpeed = isSprinting ? (this.options.sprintJumpSpeed ?? (this.options.jumpSpeed * 1.15)) : this.options.jumpSpeed;
        const gs = this.groundSensor;
        if (gs.hit && !gs.isFlat && gs.normal.y > 0.15) {
          // Blended Slope-Normal Takeoff: preserve uphill climb rate + moderate outward slope push
          const slopeVy = gs.computeSlopeTangentVy(v.x, v.z);
          const preserveFactor = this.options.slopeJumpPreserveUpFactor ?? 0.42;
          v.y = Math.min(36.0, jSpeed + Math.max(0, slopeVy) * preserveFactor);

          const moveBlend = hasMoveInput ? 1.0 : 0.20;
          const normalKick = jSpeed * (this.options.slopeJumpNormalFactor ?? 0.34) * moveBlend;
          v.x += gs.normal.x * normalKick;
          v.z += gs.normal.z * normalKick;
        } else {
          v.y = jSpeed;
        }

        if (isSprinting && this.options.sprintJumpBoost > 1) {
          // A leap rewards a run-up in the requested direction. A last-frame
          // reversal must not boost travel away from the new heading.
          const speed = Math.max(0.001, Math.hypot(v.x, v.z));
          const forward = Math.max(0, (v.x * worldX + v.z * worldZ) / speed);
          const boost = this.options.sprintJumpBoost;
          const scale = Math.min(1 + (boost - 1) * forward, this.options.sprintSpeed * boost / speed);
          v.x *= scale;
          v.z *= scale;
        }
        this.jumpBufferTimer = 0;
        this.coyoteTimer = 0;
        this.grounded = false;
        this.isJumpCompressing = false;
        this.jumpCompressRatio = 0.0;
        this.wasSprintJump = isSprinting;
        this._isLeapArc = false;
        // Jumping out of a ground slide cancels ground slide smoothly into aerial leap
        if (this.activeSlideFactor > 0) {
          this.activeSlideFactor = 0;
          this.slideTimer = 0;
          this.isVoluntarySlide = false;
          this.isSliding = false;
        }
        if (isSprinting) {
          this._recordSuddenImpulse(v.x * 0.25, v.y, v.z * 0.25);
        }
        if (isSprinting && typeof this.onSprintJump === 'function') {
          this.onSprintJump();
        }
        if (typeof this.onJump === 'function') {
          this.onJump(this.speedNorm);
        }
      }
    } else if (!was && !this.isJumpCompressing && jumpRequested && this.coyoteTimer <= 0 &&
               this.airWallKicksRemaining > 0 && this._wallKickCooldown <= 0 &&
               (!this.onWallKickCheck || this.onWallKickCheck())) {
      // Airborne Steep-Wall / Ridge Kick-Off along surface normal
      if (this.groundSensor.probeWallKick(this.body.translation(), this.body)) {
        const wn = this.groundSensor.wallNormal;
        const hLen = Math.hypot(wn.x, wn.z) || 1.0;
        const wnx = wn.x / hLen;
        const wnz = wn.z / hLen;

        const kickHoriz = this.options.wallKickHorizSpeed ?? (6.8 * SCALE);
        const steerBoost = 2.8 * SCALE;
        v.x = wnx * kickHoriz + worldX * steerBoost;
        v.z = wnz * kickHoriz + worldZ * steerBoost;

        const kickedHoriz = Math.hypot(v.x, v.z);
        if (kickedHoriz > this.options.sprintSpeed) {
          const cap = this.options.sprintSpeed / kickedHoriz;
          v.x *= cap;
          v.z *= cap;
        }
        v.y = this.options.wallKickUpSpeed ?? (6.2 * SCALE);

        this.airWallKicksRemaining--;
        this._wallKickCooldown = this.options.wallKickCooldown ?? 0.22;
        this.jumpBufferTimer = 0;
        this.grounded = false;
        this.wasSprintJump = false;
        this._isLeapArc = false;
        this._recordSuddenImpulse(v.x, v.y, v.z);
        this.onWallKick?.(wn);
        this.onJump?.(this.speedNorm);
      }
    }

    let gravityStep = 0;
    if (this.isJumpCompressing) {
      this.jumpCompressTimer -= dt;
      const windup = Math.max(0.001, this.options.jumpWindupTime ?? 0.0);
      this.jumpCompressRatio = Math.max(0.0, this.jumpCompressTimer / windup);
      v.y = 0; // Solid ground hold during compression squat

      if (this.jumpCompressTimer <= 0) {
        this.isJumpCompressing = false;
        this.jumpCompressRatio = 0.0;
        const jSpeed = this.options.jumpSpeed;
        const gs = this.groundSensor;
        if (gs.hit && !gs.isFlat && gs.normal.y > 0.15) {
          const slopeVy = gs.computeSlopeTangentVy(v.x, v.z);
          const preserveFactor = this.options.slopeJumpPreserveUpFactor ?? 0.42;
          v.y = Math.min(36.0, jSpeed + Math.max(0, slopeVy) * preserveFactor);
          const moveBlend = hasMoveInput ? 1.0 : 0.20;
          const normalKick = jSpeed * (this.options.slopeJumpNormalFactor ?? 0.34) * moveBlend;
          v.x += gs.normal.x * normalKick;
          v.z += gs.normal.z * normalKick;
        } else {
          v.y = jSpeed;
        }
        this.grounded = false;
        this.wasSprintJump = false;
        this._isLeapArc = false;
        if (this.activeSlideFactor > 0) {
          this.activeSlideFactor = 0;
          this.slideTimer = 0;
          this.isVoluntarySlide = false;
          this.isSliding = false;
        }
        if (typeof this.onJump === 'function') {
          this.onJump(this.speedNorm);
        }
      }
    } else if (!this.grounded || v.y > 0) {
      // Track the velocity change so displacement uses the average velocity
      // during the tick, including the very first frame of a jump.
      if (this._dashContactTimer > 0 || this._dashActiveTime > 0) {
        // Active boot-plant contact catch or straight-line bullet kick off crystal tile (zero gravity sag)
      } else if (this._dashFloatTime > 0) {
        this._dashFloatTime = Math.max(0, this._dashFloatTime - dt);
        gravityStep = this.options.gravity * 0.15 * dt;
      } else if (this._isLeapArc) {
        // Heavy-arc athletic leap gravity: crisp rise to apex (1.16x) followed by decisive downward dip (1.78x)
        // so charged leap feels like an explosive panther pounce rather than floaty flying!
        const leapGravityMult = (v.y > 2.5) ? 1.16 : 1.78;
        gravityStep = this.options.gravity * leapGravityMult * dt;
      } else {
        gravityStep = this.options.gravity * dt;
      }
      v.y -= gravityStep;
    } else {
      // Grounded resting/walking: vertical velocity resets unless jumping
      v.y = 0;
    }

    if (striking?.stride && (!jumpRequested || striking.move.entry === 'sprintJump')) striking.stride(this, input, dt);
    if (assist?.active && !jumpRequested) assist.stride(this, input, dt);

    // The initial shove survives sprint braking. Release directional
    // control smoothly, before the normal sweep against walls and slopes.
    if (this._carryTime > 0) {
      const remaining = this._carryTime / this._carryDuration;
      const min = this._carrySpeed * remaining * remaining;
      const along = v.x * this._carryX + v.z * this._carryZ;
      const correction = Math.max(0, min - along) * Math.min(1, 4 * remaining);
      v.x += correction * this._carryX;
      v.z += correction * this._carryZ;
      this._carryTime = Math.max(0, this._carryTime - dt);
    }

    // 6. Compute KCC movement query
    const currentTranslation = this.body.translation();
    const desiredDelta = this._scratchMovement;
    const sweepSpeedSq = v.x * v.x + v.z * v.z;
    let supported = false;
    let downStep = 0;

    if (!this.grounded || this.isJumpCompressing || v.y > 0) {
      // Airborne or jumping: parabolic ballistic trajectory
      desiredDelta.x = v.x * dt;
      desiredDelta.y = (v.y + gravityStep * 0.5) * dt;
      desiredDelta.z = v.z * dt;
    } else {
      // Integrate the whole stride, including the part before a reversal
      // crosses zero. End-of-frame velocity alone favours low frame rates.
      // DuelStep already supplies the average over this exact time slice.
      // Averaging again delays the plant by half a frame on slow machines.
      const vx = input.dodge ? v.x : (startVx + v.x) * 0.5;
      const vz = input.dodge ? v.z : (startVz + v.z) * 0.5;
      const gs = this.groundSensor;
      desiredDelta.x = vx;
      desiredDelta.z = vz;
      gs.update(currentTranslation, desiredDelta, dt, this.body);
      desiredDelta.x *= dt;
      desiredDelta.z *= dt;

      // Correct only the measured gap. A speed-scaled downward force can
      // turn a flat floor into a wall or drive the capsule right through it.
      supported = Math.abs(gs.supportGap) <= STEP_HEIGHT;
      if (supported) {
        // Settle onto a lower tread even if the player stops at the lip.
        downStep = Math.max(3.4 * SCALE, Math.hypot(vx, vz) * 1.8) * dt;
        desiredDelta.y = Math.max(-downStep, gs.supportStep);
      } else if (gs.distanceToGround > STEP_HEIGHT + FOOT_CLEARANCE) {
        // Start falling during the seam grace period. Coyote time still
        // allows an immediate jump just past the lip.
        v.y = -this.options.gravity * (this.stateMachine.airborneHysteresisTimer + dt);
        desiredDelta.y = (v.y + this.options.gravity * dt * 0.5) * dt;
      } else {
        desiredDelta.y = -0.4 * SCALE * dt;
      }
    }

    // Toggle snap-to-ground: disable during vertical jump takeoff to prevent ground-gluing
    if (v.y > 0 || this.isJumpCompressing || !this.grounded) {
      this.kcc.disableSnapToGround();
    } else {
      this.kcc.enableSnapToGround(1.2 * SCALE);
    }

    this.kcc.computeColliderMovement(this.collider, desiredDelta);
    const computedMovement = this.kcc.computedMovement();

    // The component the sweep rejected points into the wall. Remove
    // that component only, so a glancing hit carries the runner along it.
    // A walkable slope also redirects motion vertically (cot 78° > 0.21).
    const lostX = desiredDelta.x - computedMovement.x;
    const lostZ = desiredDelta.z - computedMovement.z;
    const lostSq = lostX * lostX + lostZ * lostZ;
    const rise = computedMovement.y - desiredDelta.y;
    this._wallContactTime = Math.max(0, this._wallContactTime - dt);
    if (lostSq > 4e-6 && rise * rise < lostSq * 0.04) {
      const into = v.x * lostX + v.z * lostZ;
      if (into > 0) {
        const incoming = (startVx * lostX + startVz * lostZ) / Math.sqrt(lostSq);
        if (incoming > 3 && this._wallContactTime <= 0) this.onCollision?.(incoming);
        this._wallContactTime = 0.09;
        const fraction = into / lostSq;
        v.x -= lostX * fraction;
        v.z -= lostZ * fraction;
        // Tiny normal fluctuations on large faces shouldn't walk us sideways.
        if (v.x * v.x + v.z * v.z < sweepSpeedSq * 0.004) {
          v.x = v.z = 0;
        }
      }
    }

    // 7. Apply movement to kinematic body
    let nextX = currentTranslation.x + computedMovement.x;
    let nextY = currentTranslation.y + computedMovement.y;
    let nextZ = currentTranslation.z + computedMovement.z;

    // Prevent any micro-drift when stationary on slopes (zero-drift lock)
    if (!hasMoveInput && sweepSpeedSq < 0.05 * 0.05) {
      nextX = currentTranslation.x;
      nextZ = currentTranslation.z;
    }

    const mapLimit = (typeof window !== 'undefined' && window.envParams && typeof window.envParams.mapLimit === 'number')
      ? window.envParams.mapLimit
      : (this.options.mapLimit || 98.0);

    if (nextX > mapLimit) { nextX = mapLimit; v.x = 0; }
    else if (nextX < -mapLimit) { nextX = -mapLimit; v.x = 0; }
    if (nextZ > mapLimit) { nextZ = mapLimit; v.z = 0; }
    else if (nextZ < -mapLimit) { nextZ = -mapLimit; v.z = 0; }

    this._scratchTranslation.x = nextX;
    this._scratchTranslation.y = nextY;
    this._scratchTranslation.z = nextZ;
    // A long tangent sweep can also be deflected off an internal mesh
    // edge. Settle at the *resolved* position so walls still block travel.
    const ground = this.groundSensor;
    let drop = ground.crestDrop;
    if (supported && !ground.isFlat && rise > FOOT_CLEARANCE) {
      const floorY = ground.projectGroundY(nextX, nextZ, this._scratchVec);
      drop = nextY - floorY - CAPSULE_HALF_HEIGHT - (CAPSULE_RADIUS + FOOT_CLEARANCE) / this._scratchVec.y;
    }
    // Complete only the remaining part of the stride. Sweep the whole
    // capsule, stopping early if the lip or another obstacle is in the way.
    drop = Math.min(drop, computedMovement.y + downStep);
    if (supported && drop > 0) {
      const floor = this.world.castShape(this._scratchTranslation, _upright, _down,
        this.collider.shape, FOOT_CLEARANCE, drop, true,
        0, CollisionGroups.CHARACTER_CAPSULE, this.collider, this.body);
      nextY -= floor ? floor.time_of_impact : drop;
      this._scratchTranslation.y = nextY;
    }
    this.body.setNextKinematicTranslation(this._scratchTranslation);

    // A planted redirect must release even when it starts a few millimetres
    // above the floor. The tile owns contact until its brief catch ends.
    let kccGrounded = this._dashContactTimer <= 0 && (supported || this.kcc.computedGrounded());
    // At speed Rapier can stop the sweep on a floor one tick before its
    // grounded flag catches up. Confirm that contact at the new footprint.
    const checkTouchdown = !was && this._dashContactTimer <= 0 &&
      (kccGrounded || (v.y < 0 && computedMovement.y > desiredDelta.y + 0.001));
    if (checkTouchdown) {
      const gs = this.groundSensor;
      gs.update(this._scratchTranslation, v, dt, this.body);
      if (Math.abs(gs.supportGap) <= FOOT_CLEARANCE) kccGrounded = true;
    }
    this.stateMachine.update(dt, kccGrounded, v.y, this.isJumpCompressing, false);
    this.grounded = this.stateMachine.isGrounded;

    // Ground position is bottom of capsule
    this.position.set(
      nextX,
      nextY - BODY_OFFSET,
      nextZ
    );

    // Void fall-off safety protection
    if (this.position.y < -50) {
      const respawnY = (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number')
        ? window.spawnGroundY
        : -10.74;
      this.teleport(0, respawnY + 0.1, 0, this.yaw);
      return;
    }

    // Track peak airborne elevation for true height-proportional landing impact
    if (!this.grounded || this.stateMachine.airborneHysteresisTimer > 0) {
      this._airPeakY = Math.max(this._airPeakY, this.position.y);
    } else if (was) {
      this._airPeakY = this.position.y;
    }

    // 8. Landing detection
    if (!was && this.grounded) {
      this._dashActiveTime = this._dashFloatTime = 0;
      this.isDashing3D = false;
      this.wasSprintJump = false;
      this._isLeapArc = false;
      this.airWallKicksRemaining = 1;
      this._wallKickCooldown = 0;
      this._airAttackLiftCount = 0;
      // The ground can cut a fall short partway through the frame. Remove
      // the unused gravity work before deciding impact strength and ragdoll.
      const blockedFall = Math.max(0, computedMovement.y - desiredDelta.y);
      const impactSpeed = v.y < 0
        ? Math.sqrt(Math.max(0, v.y * v.y - 2 * (gravityStep / dt) * blockedFall)) : 0;
      const horizontalSpeed = Math.hypot(v.x, v.z);
      const fallHeight = Math.max(0, this._airPeakY - this.position.y);
      this._airPeakY = this.position.y;

      // Continuous height & impact-speed energy curve calibrated for SCALE = 2.8683:
      // Normal standing jump (~20.6 m/s, 3.2m) -> ~0.35 (small weighty impact)
      // Sprint jump (~24.4 m/s, 4.5m) -> ~0.48 (athletic punch)
      // Charged launch / ledge (~32 m/s, 8m) -> ~0.79 (heavy cushion)
      // High cliff / sky drop (~42+ m/s, 14m+) -> 1.25..1.50 (massive seismic landing)
      const spdNorm = Math.max(0, (impactSpeed - 4.0) / 36.0);
      const hNorm = Math.max(0, (fallHeight - 0.5) / 11.5);
      const rawImpact = spdNorm * 0.55 + hNorm * 0.45;
      const impactNorm = (impactSpeed > 4.5)
        ? THREE.MathUtils.clamp(Math.pow(rawImpact, 1.15) * 1.15, 0.04, 1.5)
        : 0.0;

      this.lastLandImpact = impactNorm;
      this.lastFallHeight = fallHeight;
      if (impactNorm > 0.01) {
        this.landImpactAge = 0.0;
      }

      const minSlideSpd = this.options.minSlideSpeed ?? 24.0;
      const autoLandSlideSpd = Math.max(30.0, minSlideSpd * 1.25);
      const wantsUprightSprintOnLand = Boolean(input.sprint && hasMoveInput && !input.crouch);
      const wasAirBracing = Boolean(this.isAirBracing || input.crouch);
      const braceHoldSec = this._airCrouchHeldTime;
      this.isAirBracing = false;
      this._airCrouchHeldTime = 0.0;
      this.lastBreakFallSaved = false;
      this.lastBreakFallPerfect = false;

      const wouldRagdoll = Boolean(v.y < -3.0 && impactSpeed > this.options.ragdollFallThreshold && !this.isImmuneToFallRagdoll && !this.isPlungeAttacking);
      let breakFallSaved = false;
      let triggeredGroundGrip = false;
      let triggeredBreakFallRoll = false;

      // 1. Hybrid Break-Fall (Ukemi) Ragdoll Prevention when pressing/holding Crouch in air:
      //    - Timed within breakFallWindowSec (260ms) of impact -> Guaranteed Perfect Ukemi save!
      //    - Held early in air -> 40% save chance (airGripSaveChance), 60% breaks grip into ragdoll.
      if (wouldRagdoll && wasAirBracing) {
        const isPerfectUkemi = braceHoldSec <= (this.options.breakFallWindowSec ?? 0.26);
        const saveChance = THREE.MathUtils.clamp(this.options.airGripSaveChance ?? 0.40, 0.0, 1.0);
        const rngVal = (typeof this.options._breakFallRng === 'function') ? this.options._breakFallRng() : Math.random();
        if (isPerfectUkemi || rngVal < saveChance) {
          breakFallSaved = true;
          this.lastBreakFallSaved = true;
          this.lastBreakFallPerfect = isPerfectUkemi;
          this._groundGripSide = -this._groundGripSide;
          const rollMinSpd = this.options.breakFallRollMinSpeed ?? 12.0;

          if (horizontalSpeed >= rollMinSpd) {
            // High-momentum Break-Fall Save -> Shinobi Forward Shoulder Roll conserving speed!
            triggeredBreakFallRoll = true;
            this.queuedSlideFactor = 0;
            this.activeSlideFactor = 0;
            this.slideTimer = 0;
            this.isVoluntarySlide = false;
            const rollSpd = Math.min(this.options.sprintSpeed * 0.86, Math.max(16.0, horizontalSpeed * 0.92));
            const invH = 1.0 / Math.max(0.001, horizontalSpeed);
            const rDirX = v.x * invH;
            const rDirZ = v.z * invH;
            v.x = rDirX * rollSpd;
            v.z = rDirZ * rollSpd;
            this._recordSuddenImpulse(rDirX * 8.0, -4.5, rDirZ * 8.0);
            this.onBreakFallRoll?.(isPerfectUkemi ? 1.35 : 1.15, this._groundGripSide, isPerfectUkemi, rDirX, rDirZ);
          } else {
            // Vertical / tight-space Break-Fall Save -> Seismic 3-Point Palm-Slam Ground-Grip!
            triggeredGroundGrip = true;
            this.queuedSlideFactor = 0;
            this.activeSlideFactor = 0;
            this.slideTimer = 0;
            this.isVoluntarySlide = false;
            v.x *= 0.12;
            v.z *= 0.12;
            this.isGroundGripping = true;
            this._groundGripMinTimer = 0.24;
            this._recordSuddenImpulse(0, -8.5, 0);
            this.onGroundGrip?.(isPerfectUkemi ? 1.42 : 1.22, this._groundGripSide, true, isPerfectUkemi, impactNorm);
          }
        }
      }

      // 2. Stylish Airborne Ground-Grip on normal/medium landings when holding Crouch in air
      //    (keeps high-speed Sprint+W+Crouch power slide intact when player intentionally sprints into a slide)
      const wantsHighSpeedSlide = Boolean(input.crouch && input.sprint && hasMoveInput && horizontalSpeed >= minSlideSpd);
      if (!wouldRagdoll && wasAirBracing && !wantsHighSpeedSlide && (impactSpeed >= 6.0 || fallHeight >= 0.65)) {
        triggeredGroundGrip = true;
        this.queuedSlideFactor = 0;
        this.activeSlideFactor = 0;
        this.slideTimer = 0;
        this.isVoluntarySlide = false;
        this._groundGripSide = -this._groundGripSide;
        v.x *= 0.18;
        v.z *= 0.18;
        this.isGroundGripping = true;
        this._groundGripMinTimer = 0.18;
        const gripIntensity = THREE.MathUtils.clamp(0.78 + impactNorm * 0.45, 0.78, 1.32);
        this.onGroundGrip?.(gripIntensity, this._groundGripSide, false, false, impactNorm);
      }

      if (!triggeredGroundGrip && !triggeredBreakFallRoll) {
        if (this.queuedSlideFactor > 0) {
          if (horizontalSpeed >= 14.0) {
            this.activeSlideFactor = this.queuedSlideFactor;
            this.slideTimer = (this.options.slideDurationBase ?? 0.20) + (this.activeSlideFactor * (this.options.slideDurationMultiplier ?? 3.8));
          }
          this.queuedSlideFactor = 0;
        } else if (
          (this.options.autoLandingSlide !== false && !wantsUprightSprintOnLand && horizontalSpeed >= autoLandSlideSpd) ||
          (input.crouch && horizontalSpeed >= minSlideSpd)
        ) {
          // High-speed horizontal landing (e.g., fast AirBorne dash skim or crouch-land at great speed) flows into a momentum slide,
          // unless the player is actively holding Sprint without crouch to land straight into an upright sprint!
          const autoFactor = THREE.MathUtils.clamp((horizontalSpeed - minSlideSpd) / 24.0, 0.36, 0.88);
          this.activeSlideFactor = Math.max(this.activeSlideFactor, autoFactor);
          this.slideTimer = Math.max(this.slideTimer, 0.28 + autoFactor * 0.92);
          this.isVoluntarySlide = !!input.crouch;
        }
      }
      if (typeof this.onLand === 'function') {
        this.onLand(impactSpeed, this.activeSlideFactor, this.slideTimer, impactNorm, fallHeight,
          horizontalSpeed, wouldRagdoll && !breakFallSaved);
      }
      if (v.y < -3.0) {
        this.crouchVelocity += THREE.MathUtils.clamp(impactNorm * 14.5, 1.2, 22.0);

        if (wouldRagdoll && !breakFallSaved) {
          // Pass true directional fall momentum (horizontal carry + mild vertical crumple energy)
          // so RagdollSystem can create a natural shoulder-roll / collapse tumble instead of sliding stiffly
          _ragdollImpulse.set(v.x * 0.65, -Math.min(10.0, impactSpeed * 0.16), v.z * 0.65);
          this.onRagdollTrigger?.(_ragdollImpulse);
          return;
        }
      }
    }

    // Ceiling head bump
    if (v.y > 0 && computedMovement.y < desiredDelta.y * 0.5) {
      v.y = 0;
    }

    // Update public ground slide state & normalized horizontal slide direction (consumed by CameraSystem & ProceduralAnimator)
    const postSpeed = Math.hypot(v.x, v.z);
    // Drive the body from resolved motion. Pushing into a wall must not
    // keep the running cadence or acceleration lean alive.
    const denom = Math.max(0.001, dt * this.options.walkSpeed * 40);
    this.normAccel = THREE.MathUtils.clamp((postSpeed - this.prevSpeed) / denom, -1, 1);
    this.prevSpeed = postSpeed;
    this.speedNorm = THREE.MathUtils.clamp(postSpeed / this.options.walkSpeed, 0, 2.5);
    if (postSpeed > 0.5) {
      this.slideDirection.set(v.x / postSpeed, 0, v.z / postSpeed);
    }
    const slideEndSpd = this.options.slideEndSpeed ?? 12.0;
    if (this.grounded && this.activeSlideFactor > 0 && postSpeed < slideEndSpd) {
      // Momentum has dropped near walk speed: cleanly conclude ground slide instead of crawling slowly
      this.activeSlideFactor = 0;
      this.slideTimer = 0;
      this.isVoluntarySlide = false;
    }
    this.isSliding = Boolean(this.grounded && this.activeSlideFactor > 0.08 && this.slideTimer > 0 && postSpeed >= slideEndSpd);

    // 10. Update spring dynamics (crouch and flinch)
    this._updateSprings(dt, Boolean(input.crouch && !this.isSprinting));
  }

  /**
   * Advances character body yaw using a critically-damped 2nd-order angular inertia spring
   * with a physical angular velocity cap and 180° flip branch-cut stability (Zero-GC).
   *
   * @param {number} targetYaw - Desired world-space heading (rad)
   * @param {number} omega - Critically-damped angular natural frequency (rad/s)
   * @param {number} maxYawSpeed - Peak rotational velocity cap (rad/s)
   * @param {number} h - Clamped timestep (seconds)
   * @returns {number} Remaining signed angular lead error (targetYaw - this.yaw) in [-PI, PI]
   * @private
   */
  _stepYawSpring(targetYaw, omega, maxYawSpeed, h) {
    let err = targetYaw - this.yaw;
    err = Math.atan2(Math.sin(err), Math.cos(err));

    // Stabilize exact ~180° flips against branch-cut left/right oscillation
    const absErr = Math.abs(err);
    if (absErr > 2.85) {
      const sign = Math.abs(this.yawVel) > 0.35
        ? Math.sign(this.yawVel)
        : (this._preferredTurnSign || 1);
      err = sign * absErr;
    } else if (absErr > 0.10) {
      this._preferredTurnSign = Math.sign(err);
    }

    const w = Math.max(1.0, omega);
    const eh = Math.exp(-w * h);
    const x = -err;
    const prevVel = this.yawVel;
    const nextX = (x * (1.0 + w * h) + prevVel * h) * eh;
    let nextVel = (prevVel * (1.0 - w * h) - (w * w * h) * x) * eh;

    let stepYaw = nextX - x;
    if (maxYawSpeed > 0 && Math.abs(nextVel) > maxYawSpeed) {
      nextVel = Math.sign(nextVel) * maxYawSpeed;
      stepYaw = 0.5 * (prevVel + nextVel) * h;
      if (Math.sign(stepYaw) === Math.sign(err) && Math.abs(stepYaw) > absErr) {
        stepYaw = err;
      }
    }

    this.yaw += stepYaw;
    this.yawAccel = (nextVel - prevVel) / h;
    this.yawVel = nextVel;
    this.targetYaw = targetYaw;

    let remErr = targetYaw - this.yaw;
    remErr = Math.atan2(Math.sin(remErr), Math.cos(remErr));
    if (Math.abs(remErr) > 2.85 && Math.abs(this.yawVel) > 0.35) {
      remErr = Math.sign(this.yawVel) * Math.abs(remErr);
    }
    if (Math.abs(remErr) < 0.0008 && Math.abs(this.yawVel) < 0.015) {
      this.yawVel = 0;
      this.yawAccel = 0;
      remErr = 0;
    }
    return remErr;
  }

  /**
   * Smoothly damps residual body yaw momentum to rest when releasing input mid-turn (Zero-GC).
   * @param {number} h - Clamped timestep (seconds)
   * @private
   */
  _coastYawToRest(h) {
    if (Math.abs(this.yawVel) > 0.015) {
      const prevVel = this.yawVel;
      const nextVel = prevVel * Math.exp(-13.5 * h);
      this.yaw += 0.5 * (prevVel + nextVel) * h;
      this.yawAccel = (nextVel - prevVel) / h;
      this.yawVel = nextVel;
    } else {
      this.yawVel = 0;
      this.yawAccel = 0;
    }
    this.targetYaw = this.yaw;
  }

  /**
   * Records a sudden 3D motion impulse for procedural trajectory pose whip reactions (Zero-GC).
   * @param {number} ix
   * @param {number} iy
   * @param {number} iz
   * @private
   */
  _recordSuddenImpulse(ix, iy, iz) {
    this.suddenImpulse.set(ix || 0, iy || 0, iz || 0);
    this.suddenImpulseAge = 0.0;
  }

  /**
   * Split traction along and across the commanded direction. Integrate the
   * opposing momentum down to zero first, then spend the rest of the tick
   * accelerating. Repeated reversals can never turn braking into propulsion.
   */
  _driveGround(dt, dx, dz, along, target, rate, speed, stick, quick = 0) {
    const v = this.velocity;
    const crossX = v.x - along * dx;
    const crossZ = v.z - along * dz;
    const cut = speed > 0.01 ? 1 - Math.max(0, along / speed) : 0;
    const load = this.isSprinting ? this.steeringLoad * Math.max(cut, this.skidRatio) : 0;
    // A second opposed command before the boot clears its plant reduces
    // push-off, never braking. Ignore stick noise and continuous steering.
    if (stick >= 0.55 && !this.isGroundGripping && !this._wasCrouchHeld) {
      const opposition = -(dx * this._lastDriveX + dz * this._lastDriveZ);
      if (opposition > 0.15 && along < -0.2 * this.options.walkSpeed) {
        const pressure = THREE.MathUtils.smoothstep(opposition, 0.15, 0.95) * stick;
        this.replant = Math.max(this.replant, pressure * Math.min(1, this._plantTime / 0.14));
        this._plantTime = 0.26;
      }
      this._lastDriveX = dx;
      this._lastDriveZ = dz;
    }
    // Bare hands can redirect a planted step sooner. Keep straight-line
    // sprint acceleration, posture load and repeated reversal costs intact.
    const push = 1 + quick * (this.isSprinting ? 0.12 * cut : 0.16 + 0.09 * cut);
    const driveRate = rate * push * (1 - Math.max(0.32 * load, 0.28 * this.replant));
    const lateralDecay = Math.exp(-(driveRate + 2.6 * (1 - load)) * dt);

    let driveTime = dt;
    if (along < 0) {
      // dv/dt = constant boot traction - drag * v. The zero crossing is
      // independent of the render rate, including on a 180-degree pivot.
      const drag = Math.max(0.001, this.options.sprintBrakeRate * (1 + 0.6 * stick));
      const traction = this.options.walkSpeed * THREE.MathUtils.lerp(3.4, this.options.counterStrafeRate, stick);
      const bias = Math.max(0.001, traction * (1 + quick * 0.23)) / drag;
      const stopTime = Math.log1p(-along / bias) / drag;
      if (stopTime >= dt) {
        along += (bias - along) * (1 - Math.exp(-drag * dt));
        driveTime = 0;
      } else {
        along = 0;
        driveTime -= stopTime;
      }
    }
    along += (target - along) * (1 - Math.exp(-driveRate * driveTime));
    v.x = dx * along + crossX * lateralDecay;
    v.z = dz * along + crossZ * lateralDecay;
  }

  /**
   * Updates critically damped spring physics for crouch compression and impact flinch.
   * @private
   */
  _updateSprings(dt, isCrouching) {
    const slideCrouch = (this.activeSlideFactor > 0) ? (this.activeSlideFactor * 0.35) : 0;
    const targetCrouch = isCrouching ? 0.4 : slideCrouch;
    // Exact damped spring steps. A 30 Hz crouch lands at the same depth
    // as a 144 Hz crouch, even if the next input reverses mid-descent.
    const omega = isCrouching || slideCrouch > 0 ? 16.0 : 13.5;
    const decay = Math.exp(-omega * dt);
    const error = this.crouchAmount - targetCrouch;
    const slope = this.crouchVelocity + omega * error;
    this.crouchAmount = targetCrouch + (error + slope * dt) * decay;
    this.crouchVelocity = (this.crouchVelocity - omega * slope * dt) * decay;
    if (this.crouchAmount > 1 || this.crouchAmount < 0) {
      this.crouchAmount = THREE.MathUtils.clamp(this.crouchAmount, 0, 1);
      this.crouchVelocity = 0;
    } else if (Math.abs(error) < 0.0001 && Math.abs(this.crouchVelocity) < 0.001) {
      this.crouchAmount = targetCrouch;
      this.crouchVelocity = 0;
    }

    const f = this.flinch;
    if (f.x || f.z || f.vx || f.vz) {
      // Preserve the small rebound of the existing impact spring.
      const w = Math.sqrt(120 - 5.5 * 5.5);
      const d = Math.exp(-5.5 * dt);
      const c = d * Math.cos(dt * w);
      const s = d * Math.sin(dt * w) / w;
      const x = f.x, z = f.z;
      f.x = x * (c + 5.5 * s) + f.vx * s;
      f.z = z * (c + 5.5 * s) + f.vz * s;
      f.vx = f.vx * (c - 5.5 * s) - 120 * x * s;
      f.vz = f.vz * (c - 5.5 * s) - 120 * z * s;
      if (Math.abs(f.x) + Math.abs(f.z) + Math.abs(f.vx) + Math.abs(f.vz) < 0.0001) {
        f.x = f.z = f.vx = f.vz = 0;
      }
    }
  }

  /**
   * Triggers jump input buffer (with pre-jump spring compression squat).
   */
  jump() {
    this.jumpBufferTimer = this.options.jumpBufferDuration;
  }

  // Called once per accepted hit, after applyImpulse. Never add another
  // impulse on the observing peer. It follows confirmed capsule travel.
  carryImpact(impulse, thrown) {
    const speed = Math.hypot(impulse.x, impulse.z);
    if (speed < 0.001) return;
    this._carrySpeed = Math.min(22, speed);
    this._carryX = impulse.x / speed;
    this._carryZ = impulse.z / speed;
    this._carryTime = this._carryDuration = thrown ? 0.32 : speed >= 9 ? 0.19 : 0.09;
    if (thrown) {
      this._dashActiveTime = this._dashContactTimer = this._dashFloatTime = 0;
      this.activeSlideFactor = this.slideTimer = this.jumpBufferTimer = 0;
      this.isSliding = this.isGroundGripping = false;
    }
  }

  /**
   * Applies an external velocity impulse (e.g. from an attack or explosion).
   * @param {THREE.Vector3} impulse
   */
  applyImpulse(impulse) {
    const mag = impulse.length();
    if (!mag) return;

    this.velocity.add(impulse);
    if (impulse.y > 1.0) {
      this.grounded = false;
    }

    // Convert world impulse into local flinch pitch and roll
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const scale = Math.min(mag, 8.0) / mag * 0.96;

    this.flinch.vx += (impulse.x * sinY + impulse.z * cosY) * scale;
    this.flinch.vz -= (impulse.x * cosY - impulse.z * sinY) * scale;
    this.crouchVelocity += Math.min(mag * 0.4, 4.0);
  }

  /**
   * Moves the kinematic capsule directly from external constraints (e.g. Golem grab/lift)
   * with zero heap allocations and keeps grounded = false so release free-falls cleanly.
   * @param {number} px
   * @param {number} py
   * @param {number} pz
   */
  setExternalPosition(px, py, pz) {
    const centerY = py + BODY_OFFSET;
    this._scratchTranslation.x = px;
    this._scratchTranslation.y = centerY;
    this._scratchTranslation.z = pz;
    this.body.setTranslation(this._scratchTranslation, true);
    this.body.setNextKinematicTranslation(this._scratchTranslation);
    this._carryTime = 0;
    this.position.set(px, py, pz);
    this._airPeakY = py;
    this.lastLandImpact = 0.0;
    this.lastFallHeight = 0.0;
    this.landImpactAge = 10.0;
    this.velocity.set(0, 0, 0);
    this.grounded = false;
    this.wasGrounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
  }

  /**
   * Teleports the kinematic character to a specific position.
   * Supports both teleport({x, y, z}, yaw) and teleport(x, y, z, yaw).
   * @param {{ x: number, y: number, z: number } | number} posOrX
   * @param {number} [yawOrY]
   * @param {number} [z]
   * @param {number} [yaw]
   */
  teleport(posOrX, yawOrY = this.yaw, z, yaw = this.yaw) {
    this._strikeYaw = null;
    let px, py, pz, finalYaw;
    if (typeof posOrX === 'object' && posOrX !== null) {
      px = posOrX.x;
      py = posOrX.y;
      pz = posOrX.z;
      finalYaw = typeof yawOrY === 'number' ? yawOrY : this.yaw;
    } else {
      px = posOrX;
      py = yawOrY;
      pz = z;
      finalYaw = typeof yaw === 'number' ? yaw : this.yaw;
    }

    const spawnY = py + BODY_OFFSET;
    this._scratchTranslation.x = px;
    this._scratchTranslation.y = spawnY;
    this._scratchTranslation.z = pz;
    this.body.setTranslation(this._scratchTranslation, true);
    this.body.setNextKinematicTranslation(this._scratchTranslation);
    this._carryTime = 0;
    this.position.set(px, py, pz);
    this._airPeakY = py;
    this.lastLandImpact = 0.0;
    this.lastFallHeight = 0.0;
    this.landImpactAge = 10.0;
    this.velocity.set(0, 0, 0);
    this.yaw = finalYaw;
    this.targetYaw = finalYaw;
    this.yawVel = 0;
    this.yawAccel = 0;
    this.turnLeadYaw = 0;
    this.isPivoting = false;
    this.isAirBracing = false;
    this._airCrouchHeldTime = 0;
    this.isGroundGripping = false;
    this._groundGripMinTimer = 0;
    this.isPlungeAttacking = false;
    this.camYaw = finalYaw - Math.PI;
    this.lookDeltaYaw = 0;
    this.isTurningInPlace = false;
    this.turnInPlaceDir = 0;
    this.turnInPlaceTime = 0;
    this.grounded = true;
    this.wasGrounded = true;
    this._wasTeleported = true;
    this.groundSensor.hit = false;
    this.groundSensor.normal.set(0, 1, 0);
    if (this.stateMachine && typeof this.stateMachine.reset === 'function') {
      this.stateMachine.reset();
    }
    this.crouchAmount = 0;
    this.crouchVelocity = 0;
    this._isInputActive = this.isStarting = this.isSkidding = this.isSprinting = false;
    this._wasCrouchHeld = this._wasSprintHeld = false;
    this._hardStopCooldown = this._pivotWhipCooldown = this._wallContactTime = this.startupFactor = 0;
    this.startupTimer = this.startupCoilRatio = this.skidTimer = this.skidRatio = 0;
    this.prevSpeed = this.normAccel = this.speedNorm = this.steeringLoad = 0;
    this._lastDriveX = this._lastDriveZ = this._plantTime = this.replant = 0;
    this.isJumpCompressing = false;
    this.jumpCompressTimer = 0;
    this.jumpCompressRatio = 0.0;
    this.jumpBufferTimer = 0;
    this.coyoteTimer = 0;
    this.jumpHeld = false;
    this.wasSprintJump = false;
    this._isLeapArc = false;
    this.airWallKicksRemaining = 1;
    this._wallKickCooldown = 0;
    this._airAttackLiftCount = 0;
    this.queuedSlideFactor = 0;
    this.activeSlideFactor = 0;
    this.slideTimer = 0;
    this.isSliding = false;
    this.isVoluntarySlide = false;
    this._slideCooldown = 0;
    this.isDashing3D = false;
    this._dashActiveTime = 0;
    this._dashFloatTime = 0;
    this._dashContactTimer = 0;
    this.suddenImpulse.set(0, 0, 0);
    this.suddenImpulseAge = 10.0;
    this.flinch.x = this.flinch.z = this.flinch.vx = this.flinch.vz = 0;
  }

  /**
   * Applies an immediate directional dash surge velocity.
   * @param {number} dirX
   * @param {number} dirZ
   * @param {number} [speed=this.options.sprintSpeed]
   */
  applyDashSurge(dirX, dirZ, speed = this.options.sprintSpeed) {
    this.velocity.x = dirX * speed;
    this.velocity.z = dirZ * speed;
    this.wasSprintJump = true;
    this._recordSuddenImpulse(this.velocity.x, 0, this.velocity.z);
  }

  /**
   * Applies a full 3D directional dash (supports Ricochet, Force, Velocity, and Hybrid modes).
   * In 'ricochet' mode, strips opposing/falling momentum like kicking off a solid mid-air wall
   * and optionally holds a brief boot-plant contact beat (~32ms) before detonating along aim!
   * @param {number} dirX
   * @param {number} dirY
   * @param {number} dirZ
   * @param {number} [speed=this.options.sprintSpeed]
   * @param {number} [sustainSec=0.14] - Seconds of sustained straight-line propulsion
   * @param {number} [floatSec=0.18] - Seconds of post-dash gravity dampening
   * @param {string} [mode='velocity'] - 'ricochet' | 'force' | 'velocity' | 'hybrid'
   * @param {number} [forceMagnitude=65.0] - Impulse force magnitude (N)
   * @param {number} [continuousForce=0.0] - Sustained acceleration thrust (N)
   * @param {number} [contactHoldSec=0.0] - Optional micro boot-plant contact catch (seconds)
   */
  applyDirectional3DDash(dirX, dirY, dirZ, speed = this.options.sprintSpeed, sustainSec = 0.14, floatSec = 0.18, mode = 'velocity', forceMagnitude = 65.0, continuousForce = 0.0, contactHoldSec = 0.0, maxUpwardVel = 0.0) {
    const dLen = Math.hypot(dirX, dirY, dirZ) || 1.0;
    const nx = dirX / dLen;
    const ny = dirY / dLen;
    const nz = dirZ / dLen;

    this._dashMode = mode || 'velocity';
    this._isLeapArc = false;

    let outVx = 0;
    let outVy = 0;
    let outVz = 0;
    let outContX = 0;
    let outContY = 0;
    let outContZ = 0;

    if (this._dashMode === 'redirect') {
      // Pure Motion-Vector Redirection (no free rocket thrust / no artificial float):
      // Redirects the character's earned speed cleanly along (nx, ny, nz) with a hard vertical climb ceiling
      // and resets fall apex height so converting a high fall into a horizontal ground-skim prevents fall ragdoll!
      outVx = nx * speed;
      outVy = ny * speed;
      if (maxUpwardVel > 0 && outVy > maxUpwardVel) {
        outVy = maxUpwardVel;
      }
      outVz = nz * speed;
      outContX = 0;
      outContY = 0;
      outContZ = 0;
      this._airPeakY = this.position.y;
    } else if (this._dashMode === 'ricochet') {
      // Solid mid-air wall-kick redirect:
      // 1) Strip opposing velocity & heavy downward fall speed cleanly
      // 2) Heavily damp perpendicular sideways drift so zig-zag ricochets stay razor-sharp
      // 3) Preserve 65% of forward-aligned speed and explode into the new 3D aim line!
      const curAlong = this.velocity.x * nx + this.velocity.y * ny + this.velocity.z * nz;
      const alignedSpd = Math.max(0.0, curAlong);
      const perpX = this.velocity.x - nx * curAlong;
      const perpY = this.velocity.y - ny * curAlong;
      const perpZ = this.velocity.z - nz * curAlong;
      const launchSpd = Math.min(86.0, Math.max(speed, alignedSpd * 0.65 + forceMagnitude * 0.72));
      outVx = nx * launchSpd + perpX * 0.14;
      outVy = ny * launchSpd + (ny >= -0.10 ? Math.max(0.0, perpY * 0.10) : perpY * 0.14);
      outVz = nz * launchSpd + perpZ * 0.14;
      outContX = nx * continuousForce;
      outContY = ny * continuousForce;
      outContZ = nz * continuousForce;
    } else if (this._dashMode === 'force') {
      // Force / Impulse mode: additive kick to existing velocity
      outVx = this.velocity.x + nx * forceMagnitude;
      outVy = this.velocity.y + ny * forceMagnitude;
      outVz = this.velocity.z + nz * forceMagnitude;
      outContX = nx * continuousForce;
      outContY = ny * continuousForce;
      outContZ = nz * continuousForce;
    } else if (this._dashMode === 'hybrid') {
      // Hybrid mode: ensures baseline directional speed plus additive force kick
      const curDot = this.velocity.x * nx + this.velocity.y * ny + this.velocity.z * nz;
      const effectiveSpeed = Math.max(speed, curDot + forceMagnitude * 0.5);
      outVx = nx * effectiveSpeed;
      outVy = ny * effectiveSpeed;
      outVz = nz * effectiveSpeed;
      outContX = nx * continuousForce;
      outContY = ny * continuousForce;
      outContZ = nz * continuousForce;
    } else {
      // Direct Velocity mode: locks velocity along exact aim vector
      outVx = nx * speed;
      outVy = ny * speed;
      outVz = nz * speed;
    }

    const holdSec = Math.max(0, Number(contactHoldSec) || 0);
    if (holdSec > 0.001) {
      // Micro boot-plant catch beat (~32ms): instantly brakes fall/drift against crystal tile
      // before detonating into full ricochet velocity on release!
      this._dashContactTimer = holdSec;
      this._dashContactPendingSustain = Math.max(0, sustainSec);
      this._dashContactPendingFloat = Math.max(0, floatSec);
      this._dashPendingVelocity.set(outVx, outVy, outVz);
      this._dashPendingContinuous.set(outContX, outContY, outContZ);
      this._dashActiveTime = 0;
      this._dashFloatTime = 0;
      this.velocity.multiplyScalar(0.12);
    } else {
      this._dashContactTimer = 0;
      this._dashActiveTime = Math.max(0, sustainSec);
      this._dashFloatTime = Math.max(0, floatSec);
      this._dashVelocity.set(outVx, outVy, outVz);
      this.velocity.set(outVx, outVy, outVz);
      this._dashContinuousForce.set(outContX, outContY, outContZ);
      this._recordSuddenImpulse(this.velocity.x, this.velocity.y, this.velocity.z);
      // Queue a proportional landing slide only for genuinely fast low/horizontal AirBorne dashes
      const horizRatio = Math.hypot(nx, nz);
      const dashHorizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      if (horizRatio > 0.55 && dashHorizSpeed >= (this.options.minSlideSpeed ?? 24.0)) {
        this.queueSlide(THREE.MathUtils.clamp(horizRatio * 0.72, 0.32, 0.78));
      }
    }

    this.grounded = false;
    this.isSliding = false;
    this.isVoluntarySlide = false;
    this.wasSprintJump = true;
    this.isDashing3D = true;
    // Explicit takeoff bypasses seam hysteresis. A zero-speed catch otherwise
    // reports a phantom landing and stalls the redirect for up to 80 ms.
    this.stateMachine.reset(outVy > 0 ? LocomotionState.AIRBORNE_ASCENT : LocomotionState.AIRBORNE_FALL);
    this.coyoteTimer = this.jumpBufferTimer = 0;
    this.refreshAerialRecovery();
  }

  /**
   * Applies an explosive launch propulsion impulse without combat flinch recoil.
   * Conserves low air drag (0.10) for a soaring parabolic leap trajectory.
   * @param {THREE.Vector3} impulse
   */
  applyLaunchImpulse(impulse) {
    this.velocity.add(impulse);
    if (impulse.y > 0.5) {
      this.grounded = false;
      this.isSliding = false;
    }
    this.wasSprintJump = true;
    this._isLeapArc = true;
    this._recordSuddenImpulse(impulse.x, impulse.y, impulse.z);
  }

  /**
   * Queues momentum slide upon landing.
   * @param {number} factor - Slide factor [0..1]
   */
  queueSlide(factor) {
    this.queuedSlideFactor = Math.max(this.queuedSlideFactor, factor);
  }

  /**
   * Refreshes single-use aerial recovery charges (e.g. after an airborne clash or wall kick reset).
   */
  refreshAerialRecovery() {
    this.airWallKicksRemaining = 1;
    this._wallKickCooldown = 0;
    this._airAttackLiftCount = 0;
  }

  /**
   * Launches an upward vault and resets aerial recovery when clashing swords mid-air.
   * @param {number} [vaultY=14.5] - Minimum upward vault velocity (m/s)
   */
  applyAerialClashVault(vaultY = 14.5) {
    this.velocity.y = Math.min(34.0, Math.max(this.velocity.y + 11.5, vaultY));
    this.grounded = false;
    this.isSliding = false;
    this.wasSprintJump = true;
    this._recordSuddenImpulse(this.velocity.x * 0.25, this.velocity.y, this.velocity.z * 0.25);
    this.refreshAerialRecovery();
  }

  /**
   * Triggers an immediate low-friction follow-through slide on landing (e.g. landing mid-slash).
   * @param {number} [factor=0.45]
   * @param {number} [duration=0.36]
   */
  triggerFollowThroughSlide(factor = 0.45, duration = 0.36) {
    this.activeSlideFactor = Math.max(this.activeSlideFactor, factor);
    this.slideTimer = Math.max(this.slideTimer, duration);
  }

  /**
   * Smoothly pivots character body toward camera crosshair during 3P attacks.
   * @param {number} [duration=0.30]
   */
  alignToAim(duration = 0.30) {
    this._strikeYaw = null;
    this._combatAlignTimer = Math.max(this._combatAlignTimer, duration);
  }

  /**
   * Applies a directional forward combat lunge step, sprint flash-burst, slide heel-vault pop,
   * air-rush blitz carry, & capped aerial slash hang/plunge drive (Zero-GC).
   * Used by Third-Person Procedural Tap-Attacks for crisp step-in reach and aerial follow-through.
   * @param {number} [forwardImpulse=0] - Forward step impulse (m/s)
   * @param {number} [airLiftVy=0] - Positive = subtle aerial hang cushion (max 2/jump); negative = plunge dive boost
   * @param {Object|null} [opts=null] - Kinetic cut flags and optional return step
   * @param {Object|null} [input=null] - Movement sampled before this frame's cut callback
   */
  applyCombatLunge(forwardImpulse = 0, airLiftVy = 0, opts = null, input = null) {
    const v = this.velocity;
    // A late mouse flick must not send a lunge away from its blade.
    const aimYaw = this.cutHeading != null ? this.yaw :
      (typeof this.camYaw === 'number' ? this.camYaw + Math.PI : this.yaw);
    const fwdX = Math.sin(aimYaw);
    const fwdZ = Math.cos(aimYaw);
    this._combatAlignTimer = Math.max(this._combatAlignTimer, 0.28);

    if (opts?.stepSide && this.grounded && !this.isSliding && !this.isSprinting) {
      // Redirect the lunge into the held sidestep. Limit the added
      // speed so repeated cuts cannot stack acceleration.
      const side = THREE.MathUtils.clamp(input?.x || 0, -1, 1);
      if (input?.z < -0.15) return;
      const offset = side * 0.85;
      const advance = Math.sqrt(1 - offset * offset);
      const dx = fwdX * advance - fwdZ * offset;
      const dz = fwdZ * advance + fwdX * offset;
      const speed = Math.hypot(v.x, v.z);
      const drive = Math.max(0, Math.min(forwardImpulse, this.options.walkSpeed * 1.3 - speed));
      v.x += dx * drive;
      v.z += dz * drive;
      return;
    }

    const sprintBurst = opts ? (opts.sprintBurst || 0) : 0;
    const slideVaultPop = Boolean(opts && opts.slideVaultPop);
    const airRush = Boolean(opts && opts.airRush);
    const plungeHold = Boolean(opts && opts.plungeHold);

    // Slide 2 Heel-Vault Pop-Up: exits low ground slide cleanly & vaults forward back onto boots!
    if (slideVaultPop && this.grounded) {
      this.activeSlideFactor = 0;
      this.slideTimer = 0;
      this.isVoluntarySlide = false;
      this.isSliding = false;
      this.isGroundGripping = false;
      this._groundGripMinTimer = 0;
      const curH = Math.hypot(v.x, v.z);
      const popSpd = Math.min(this.options.sprintSpeed * 0.92, Math.max(curH * 0.85, 16.0));
      v.x = fwdX * popSpd;
      v.z = fwdZ * popSpd;
      this._recordSuddenImpulse(fwdX * 9.0, 4.0, fwdZ * 9.0);
    }

    if (forwardImpulse > 0.01) {
      const curHoriz = Math.hypot(v.x, v.z);
      if (this.grounded) {
        if (!this.isSliding) {
          const hasBurst = (sprintBurst > 0.01);
          const maxLungeCap = this.isSprinting
            ? (this.options.sprintSpeed * (hasBurst ? 1.16 : 1.04))
            : Math.max(curHoriz + forwardImpulse, this.options.walkSpeed * (hasBurst ? 3.2 : 1.95));
          const addSpd = this.isSprinting
            ? (hasBurst ? Math.min(sprintBurst, 12.5) : Math.min(forwardImpulse * 0.45, 5.5))
            : forwardImpulse;
          const nextVx = v.x + fwdX * addSpd;
          const nextVz = v.z + fwdZ * addSpd;
          const nextSpd = Math.hypot(nextVx, nextVz);
          if (nextSpd > maxLungeCap && nextSpd > 0.001) {
            const scale = maxLungeCap / nextSpd;
            v.x = nextVx * scale;
            v.z = nextVz * scale;
          } else {
            v.x = nextVx;
            v.z = nextVz;
          }
          if (hasBurst) {
            this._recordSuddenImpulse(fwdX * addSpd, 0, fwdZ * addSpd);
          }
        }
      } else if (airRush) {
        // Air-Rush Piercing Flash-Blitz: rides & boosts high-speed aerial momentum cleanly along aim!
        const rushSpd = Math.min(this.options.sprintSpeed * 1.05, Math.max(curHoriz + 7.0, 28.0));
        v.x = fwdX * rushSpd;
        v.z = fwdZ * rushSpd;
        this._dashFloatTime = Math.max(this._dashFloatTime, 0.12);
        this._recordSuddenImpulse(fwdX * 10.0, 0, fwdZ * 10.0);
      } else {
        // Airborne slash carry: mild forward follow-through without breaking air control
        const airAdd = forwardImpulse * 0.45;
        const maxAirCap = Math.max(curHoriz, this.options.sprintSpeed * 0.92);
        const nextVx = v.x + fwdX * airAdd;
        const nextVz = v.z + fwdZ * airAdd;
        const nextSpd = Math.hypot(nextVx, nextVz);
        if (nextSpd > maxAirCap && nextSpd > 0.001) {
          const scale = maxAirCap / nextSpd;
          v.x = nextVx * scale;
          v.z = nextVz * scale;
        } else {
          v.x = nextVx;
          v.z = nextVz;
        }
      }
    }

    if (!this.grounded && airLiftVy !== 0) {
      if (airLiftVy > 0 && this._airAttackLiftCount < 2) {
        if (v.y < airLiftVy) {
          v.y = Math.max(v.y, airLiftVy);
        }
        this._airAttackLiftCount++;
      } else if (airLiftVy < 0) {
        // Descending Air Helm-Breaker downward drive
        v.y = Math.min(v.y, airLiftVy);
        if (plungeHold) {
          this.isPlungeAttacking = true;
        }
      }
    }
  }

  /**
   * Enables or disables the kinematic capsule collider (e.g. during ragdoll).
   * @param {boolean} enabled
   */
  setColliderEnabled(enabled) {
    this.collider.setEnabled(enabled);
  }

  /**
   * Disposes the rigid body and collider from the Rapier world.
   */
  dispose() {
    if (this.kcc && typeof this.world.removeCharacterController === 'function') {
      this.world.removeCharacterController(this.kcc);
      this.kcc = null;
    }
    this.world.removeCollider(this.collider, false);
    this.world.removeRigidBody(this.body);
  }
}
