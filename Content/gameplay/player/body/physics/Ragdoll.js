import * as THREE from 'three';
import { CollisionGroups } from './CollisionGroups.js';
import { HUMANOID_DEF_BY_NAME, SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — Ragdoll.js
 * 
 * Manages dynamic Rapier rigid bodies, impulse joints (revolute & spherical),
 * anatomical swing/twist restoring torque springs, CCD, and skeleton synchronization.
 */

// Module scratch objects to ensure zero heap allocations in 120 Hz loop
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _worldPos = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _relEuler = new THREE.Euler();
const _torque = new THREE.Vector3();
const _negTorque = { x: 0, y: 0, z: 0 };
const _clampVel = { x: 0, y: 0, z: 0 };
const _angVelDiff = new THREE.Vector3();
const _angles = [0, 0, 0];
// Matches RoninSkin.js local boundingSphere.center.y so world frustum & shadow bounds stay centered on the pelvis
const _PELVIS_ROOT_Y_OFFSET = 0.85 * SCALE;
const _TRIP_UPPER_BONES = Object.freeze(['pelvis', 'spine', 'head', 'uarmL', 'uarmR']);

export class RagdollSystem {
  /**
   * @param {Object} RAPIER - Rapier3D module
   * @param {Object} world - Rapier3D World instance
   * @param {HumanoidSkeleton} skeleton - HumanoidSkeleton instance
   * @param {Object} [options]
   */
  constructor(RAPIER, world, skeleton, options = {}) {
    this.R = RAPIER;
    this.world = world;
    this.skeleton = skeleton;
    this.definitions = skeleton.definitions;
    this.defByName = HUMANOID_DEF_BY_NAME;

    this.options = {
      linearDamping: 0.72,         // Natural air & surface resistance
      angularDamping: 2.6,         // Allows expressive tumble before progressive settle damping
      friction: 0.82,              // Realistic ground grip so feet catch & body rolls naturally
      restitution: 0.04,           // Heavy dead-weight impact without rubber bouncing
      autoRecover: true,
      autoRecoverSettleTime: 0.30, // Responsive settle window once body comes to rest
      minSettleRagTime: 0.85,      // Minimum tumble time before settling allowed
      maxRagdollTime: 2.4,         // Allow a grounded recovery despite residual sliding
      settleSpeedThreshold: 0.90,  // Tolerates slopes and micro-jitter
      maxLinearSpeed: 30.0,        // Max velocity cap (prevents physics explosions)
      maxAngularSpeed: 20.0,       // Max rotation rate cap
      ...options
    };

    this.active = false;
    this.ragdollBodies = {};
    this._bodyList = [];           // Cached body array for zero-GC per-frame iteration
    this.impulseJoints = [];
    this.sphericalTorqueJoints = [];
    this._settleDampingApplied = false;

    this.ragTime = 0;
    this.settleTime = 0;
    this.onSettle = options.onSettle ?? null;

    // Cache for bone world quaternions during sync
    this._syncedWorldQuats = {};
    this._floorProbe = { origin: new THREE.Vector3(), dir: new THREE.Vector3(0, -1, 0) };
    this._samples = [];
    this._sampleCount = 0;
    this._sampleDt = 0;
    for (const def of this.definitions) {
      const previous = new THREE.Quaternion();
      this._syncedWorldQuats[def.name] = previous;
      this._samples.push({ bone: skeleton.getBone(def.name), previous, current: new THREE.Quaternion() });
    }
  }

  // Two copies per joint after IK. Reuse the ragdoll sync buffer while
  // inactive and reconstruct world angular velocity only on takeover.
  samplePose(dt) {
    if (this.active || dt <= 0) return;
    this._sampleDt = dt;
    this._sampleCount = Math.min(2, this._sampleCount + 1);
    for (let i = 0; i < this._samples.length; i++) {
      const sample = this._samples[i];
      sample.previous.copy(sample.current);
      sample.current.copy(sample.bone.quaternion);
    }
  }

  resetPoseHistory() { this._sampleCount = 0; }

  /**
   * Activates the ragdoll: spawns dynamic rigid bodies, creates joints, and inherits momentum.
   * @param {THREE.Vector3} initialVelocity - Linear velocity to inherit from kinematic movement
   * @param {THREE.Vector3} [impulse] - Optional point impulse or directional tumble
   * @param {Object|null} [opts] - Optional mode flags (e.g. `{ isTrip: true, sideSign: 1 }`)
   */
  activate(initialVelocity, impulse = null, opts = null) {
    if (this.active) return;

    const R = this.R;
    const w = this.world;
    const skel = this.skeleton;
    const isTrip = Boolean(opts && opts.isTrip);
    const tripSide = (opts && typeof opts.sideSign === 'number') ? (opts.sideSign >= 0 ? 1 : -1) : 1;

    skel.updateMatrixWorld(true);
    this.ragdollBodies = {};
    this._bodyList = [];
    this.impulseJoints = [];
    this.sphericalTorqueJoints = [];
    this._settleDampingApplied = false;

    const baseVx = initialVelocity.x || 0;
    const baseVy = initialVelocity.y || 0;
    const baseVz = initialVelocity.z || 0;
    const baseHorizSpd = Math.hypot(baseVx, baseVz);
    // Determine facing forward vector from current pelvis world orientation for vertical-drop crumple direction
    const pelvisBoneRef = skel.getBone('pelvis');
    if (pelvisBoneRef) {
      pelvisBoneRef.getWorldQuaternion(_worldQuat);
      _v3.set(0, 0, 1).applyQuaternion(_worldQuat);
      _v3.y = 0;
      if (_v3.lengthSq() > 1e-4) _v3.normalize();
      else _v3.set(0, 0, 1);
    } else {
      _v3.set(0, 0, 1);
    }

    // Travel direction unit vector for natural caught-boot momentum trip pitch-over
    let travelDirX = _v3.x;
    let travelDirZ = _v3.z;
    if (baseHorizSpd > 0.5) {
      travelDirX = baseVx / baseHorizSpd;
      travelDirZ = baseVz / baseHorizSpd;
    }

    const linDamp = isTrip ? 0.36 : this.options.linearDamping;
    const angDamp = isTrip ? 1.55 : this.options.angularDamping;
    const partFriction = isTrip ? 0.52 : this.options.friction;

    const inheritPose = this._sampleCount === 2 && this._sampleDt <= 0.06;
    this.resetPoseHistory();
    let sampleIndex = 0;
    // 1. Create dynamic bodies for each physical bone with realistic biomechanical fall-crumple velocity gradient
    for (const def of this.definitions) {
      const bone = skel.getBone(def.name);
      bone.getWorldQuaternion(_worldQuat);
      bone.getWorldPosition(_worldPos);

      // Compute world position of collider center
      _v1.fromArray(def.center).applyQuaternion(_worldQuat).add(_worldPos);

      // Anti-abyss safety: ensure colliders never spawn below void threshold
      if (_v1.y < -50.0) {
        _v1.y = -50.0;
      }

      // Differential ground-catch gradient:
      // - Normal fall: feet grip turf while upper body crumples forward.
      // - Momentum Trip (`isTrip`): boots SNAG hard behind (0.16x) while torso, chest, head & arms
      //   whip OVER the caught feet (1.26x + downward dive) so the Ronin pitches naturally into a momentum roll!
      let horizScale = isTrip ? 0.94 : 0.78;
      let extraVy = 0.0;
      if (def.name === 'footL' || def.name === 'footR' || def.name === 'shinL' || def.name === 'shinR') {
        horizScale = isTrip ? 0.16 : 0.42;
        if (isTrip) extraVy = 0.85; // caught heels flick slightly upward behind as chest pitches over!
      } else if (def.name === 'thighL' || def.name === 'thighR') {
        horizScale = isTrip ? 0.58 : 0.68;
      } else if (def.name === 'spine' || def.name === 'head') {
        horizScale = isTrip ? 1.26 : 0.96;
        if (isTrip) extraVy = -1.65; // upper body dives forward & down over snagged boots
      } else if (def.name.startsWith('uarm') || def.name.startsWith('farm')) {
        horizScale = isTrip ? 1.20 : 0.92;
        if (isTrip) extraVy = -0.95; // arms reach forward instinctively toward the ground
      } else if (isTrip && def.name === 'pelvis') {
        extraVy = -0.45;
      }

      // If falling almost straight down, add gentle forward/shoulder crumple push on upper body so character
      // collapses organically forward/sideways instead of balancing vertically on their heels
      let crumpleX = 0;
      let crumpleZ = 0;
      if (baseHorizSpd < 3.5 && (def.name === 'spine' || def.name === 'head')) {
        crumpleX = _v3.x * 2.8 + (-_v3.z) * 1.1;
        crumpleZ = _v3.z * 2.8 + (_v3.x) * 1.1;
      }

      const maxPartSpd = isTrip ? 36.0 : this.options.maxLinearSpeed;
      let vx = (baseVx * horizScale) + crumpleX;
      let vz = (baseVz * horizScale) + crumpleZ;
      const hSpd = Math.hypot(vx, vz);
      if (hSpd > maxPartSpd) {
        const sClamp = maxPartSpd / hSpd;
        vx *= sClamp;
        vz *= sClamp;
      }
      const vy = Math.max(-14.0, (isTrip ? baseVy * 0.72 : baseVy * 0.55) + extraVy);

      // Rigid body descriptor
      const bodyDesc = R.RigidBodyDesc.dynamic()
        .setTranslation(_v1.x, _v1.y, _v1.z)
        .setRotation({ x: _worldQuat.x, y: _worldQuat.y, z: _worldQuat.z, w: _worldQuat.w })
        .setLinvel(vx, vy, vz)
        .setLinearDamping(linDamp)
        .setAngularDamping(angDamp)
        .setCcdEnabled(true);

      if (inheritPose) {
        const sample = this._samples[sampleIndex++];
        // Shortest quaternion delta in the parent frame. Include the
        // parent's angular velocity so a bending elbow carries the hand.
        _q1.copy(sample.previous).invert().premultiply(sample.current);
        _v2.set(_q1.x, _q1.y, _q1.z).multiplyScalar((_q1.w < 0 ? -2 : 2) / this._sampleDt);
        _q2.copy(sample.current).invert().premultiply(_worldQuat);
        _v2.applyQuaternion(_q2).multiplyScalar(0.68);
        const parent = this.ragdollBodies[def.parent];
        if (parent) _v2.add(parent.angvel());
        bodyDesc.setAngvel(_v2.clampLength(0, 7));
      }
      const body = w.createRigidBody(bodyDesc);

      // Collider descriptor
      const s = def.shape;
      let colliderDesc;
      if (s.box) {
        colliderDesc = R.ColliderDesc.cuboid(s.box[0], s.box[1], s.box[2]);
      } else if (s.ball) {
        colliderDesc = R.ColliderDesc.ball(s.ball);
      } else if (s.cap) {
        colliderDesc = R.ColliderDesc.capsule(s.cap[0], s.cap[1]);
      }

      colliderDesc
        .setMass(def.mass)
        .setFriction(partFriction)
        .setRestitution(this.options.restitution)
        .setCollisionGroups(CollisionGroups.RAGDOLL_PART);

      w.createCollider(colliderDesc, body);
      this.ragdollBodies[def.name] = body;
      this._bodyList.push(body);

      // 2. Connect to parent with Rapier ImpulseJoint
      if (!def.parent) continue;

      const parentDef = this.defByName[def.parent];
      const parentBody = this.ragdollBodies[def.parent];

      // Joint anchors in parent and child local frames
      const anchorParent = {
        x: bone.position.x - parentDef.center[0],
        y: bone.position.y - parentDef.center[1],
        z: bone.position.z - parentDef.center[2]
      };
      const anchorChild = {
        x: -def.center[0],
        y: -def.center[1],
        z: -def.center[2]
      };

      if (def.type === 'hinge') {
        // Revolute hinge joint about local X axis
        const jointData = R.JointData.revolute(anchorParent, anchorChild, { x: 1, y: 0, z: 0 });
        const joint = w.createImpulseJoint(jointData, parentBody, body, true);
        if (def.limits) {
          joint.setLimits(def.limits[0], def.limits[1]);
        }
        this.impulseJoints.push(joint);
      } else {
        // Spherical ball joint with active torque limits
        const jointData = R.JointData.spherical(anchorParent, anchorChild);
        const joint = w.createImpulseJoint(jointData, parentBody, body, true);
        this.impulseJoints.push(joint);
        this.sphericalTorqueJoints.push({
          def,
          parentBody,
          childBody: body
        });
      }
    }

    // 3. Apply impact force & organic shoulder-roll tumble torque with safe clamping
    if (isTrip) {
      // Natural Momentum Trip: pitch torso & pelvis forward OVER the snagged feet into an organic shoulder tumble!
      const tripPower = THREE.MathUtils.clamp(baseHorizSpd * 3.8 + 42.0, 48.0, 155.0);
      // Right-hand pitch-over axis perpendicular to travelDir: (travelDirZ, 0, -travelDirX)
      const pitchTx = travelDirZ * tripPower;
      const pitchTz = -travelDirX * tripPower;
      const twistTy = tripSide * THREE.MathUtils.clamp(baseHorizSpd * 1.15 + 16.0, 18.0, 52.0);
      if (this.ragdollBodies.spine) {
        this.ragdollBodies.spine.applyTorqueImpulse({ x: pitchTx, y: twistTy, z: pitchTz }, true);
      }
      if (this.ragdollBodies.pelvis) {
        this.ragdollBodies.pelvis.applyTorqueImpulse({ x: pitchTx * 0.55, y: twistTy * 0.45, z: pitchTz * 0.55 }, true);
      }
      // Subtle directional lean nudge applied ONLY to upper body (keeps caught boots anchored behind!)
      if (impulse) {
        for (let i = 0; i < _TRIP_UPPER_BONES.length; i++) {
          const name = _TRIP_UPPER_BONES[i];
          const b = this.ragdollBodies[name];
          if (!b) continue;
          const wt = name === 'pelvis' ? 0.45 : 0.90;
          const lin = b.linvel();
          b.setLinvel({
            x: lin.x + THREE.MathUtils.clamp(impulse.x * wt, -12.0, 12.0),
            y: lin.y + THREE.MathUtils.clamp(impulse.y * wt, -4.0, 2.5),
            z: lin.z + THREE.MathUtils.clamp(impulse.z * wt, -12.0, 12.0)
          }, true);
        }
      }
    } else if (impulse) {
      const maxImpulseSpd = 18.0;
      const impX = THREE.MathUtils.clamp(impulse.x, -maxImpulseSpd, maxImpulseSpd);
      const impY = THREE.MathUtils.clamp(impulse.y, -maxImpulseSpd, maxImpulseSpd);
      const impZ = THREE.MathUtils.clamp(impulse.z, -maxImpulseSpd, maxImpulseSpd);

      for (let i = 0; i < this._bodyList.length; i++) {
        const b = this._bodyList[i];
        const lin = b.linvel();
        b.setLinvel({
          x: lin.x + impX,
          y: lin.y + impY,
          z: lin.z + impZ
        }, true);
      }
      if (this.ragdollBodies.spine) {
        const torqueLimit = 140.0;
        const horizImp = Math.hypot(impX, impZ);
        // Pitch forward along travel vector + subtle shoulder twist for organic tumble roll
        const tx = horizImp > 0.5 ? impZ * 2.4 : _v3.z * 26.0;
        const tz = horizImp > 0.5 ? -impX * 2.4 : -_v3.x * 26.0;
        this.ragdollBodies.spine.applyTorqueImpulse({
          x: THREE.MathUtils.clamp(tx, -torqueLimit, torqueLimit),
          y: THREE.MathUtils.clamp((impX - impZ) * 0.45 + 14.0, -45.0, 45.0),
          z: THREE.MathUtils.clamp(tz, -torqueLimit, torqueLimit)
        }, true);
      }
    }

    this.active = true;
    this.ragTime = 0;
    this.settleTime = 0;

    // Immediately anchor skeleton.root under the pelvis and sync bones on Frame 0
    // (prevents 1-frame world-origin flash and keeps SkinnedMesh frustum/shadow bounds on the body)
    this._syncSkeleton();
  }

  /**
   * Physics step update: applies joint limit torques, synchronizes bones, and checks settling.
   * @param {number} dt - Timestep in seconds
   */
  update(dt) {
    if (!this.active) return;

    this.ragTime += dt;

    // 1. Soft angular limits & muscle damping for spherical ball joints
    for (const { def, parentBody, childBody } of this.sphericalTorqueJoints) {
      const rotParent = parentBody.rotation();
      const rotChild = childBody.rotation();
      const angVelParent = parentBody.angvel();
      const angVelChild = childBody.angvel();

      _q1.set(rotParent.x, rotParent.y, rotParent.z, rotParent.w);
      _q2.set(rotChild.x, rotChild.y, rotChild.z, rotChild.w);

      // Relative rotation in parent frame: q_rel = q_parent^-1 * q_child
      _q3.copy(_q1).invert();
      _angVelDiff.set(
        angVelChild.x - angVelParent.x,
        angVelChild.y - angVelParent.y,
        angVelChild.z - angVelParent.z
      ).applyQuaternion(_q3);

      _relEuler.setFromQuaternion(_q3.multiply(_q2), 'XYZ');
      _angles[0] = _relEuler.x;
      _angles[1] = _relEuler.y;
      _angles[2] = _relEuler.z;

      for (let i = 0; i < 3; i++) {
        const minLim = def.limits[2 * i];
        const maxLim = def.limits[2 * i + 1];
        const angle = _angles[i];
        const error = angle < minLim ? minLim - angle : angle > maxLim ? maxLim - angle : 0;

        // Damped spring: wn=18 rad/s, zeta=0.8 with safe torque impulse ceiling
        const rawTorque = def.inertia * (324.0 * error - 28.8 * _angVelDiff.getComponent(i) * (error ? 1.0 : 0.12));
        const maxTorque = def.inertia * 250.0;
        const clampedTorque = THREE.MathUtils.clamp(rawTorque, -maxTorque, maxTorque);
        _torque.setComponent(i, clampedTorque);
      }

      // Convert torque into world space and apply equal/opposite impulse
      _torque.applyQuaternion(_q1).multiplyScalar(dt);
      childBody.applyTorqueImpulse(_torque, true);
      _negTorque.x = -_torque.x;
      _negTorque.y = -_torque.y;
      _negTorque.z = -_torque.z;
      parentBody.applyTorqueImpulse(_negTorque, true);
    }

    // 2. High-Velocity Penetration, Energy Clamping & Progressive Settle Damping (Zero-GC)
    const maxLinSpd = this.options.maxLinearSpeed ?? 30.0;
    const maxAngSpd = this.options.maxAngularSpeed ?? 20.0;
    let shouldApplySettleDamp = false;
    if (!this._settleDampingApplied && this.ragTime > 0.55 && this.ragdollBodies.pelvis) {
      const pv = this.ragdollBodies.pelvis.linvel();
      if (Math.hypot(pv.x, pv.y, pv.z) < 2.8) {
        shouldApplySettleDamp = true;
        this._settleDampingApplied = true;
      }
    }

    for (let i = 0; i < this._bodyList.length; i++) {
      const body = this._bodyList[i];
      if (shouldApplySettleDamp) {
        // Gently quiet micro-jitter on limbs as the body comes to a heavy rest before GetUp begins
        body.setAngularDamping(5.2);
        body.setLinearDamping(1.35);
      }

      // Clamp linear runaway velocity
      const lv = body.linvel();
      const linSpeed = Math.hypot(lv.x, lv.y, lv.z);
      if (linSpeed > maxLinSpd) {
        const factor = maxLinSpd / linSpeed;
        _clampVel.x = lv.x * factor;
        _clampVel.y = lv.y * factor;
        _clampVel.z = lv.z * factor;
        body.setLinvel(_clampVel, true);
      }

      // Clamp angular runaway velocity
      const av = body.angvel();
      const angSpeed = Math.hypot(av.x, av.y, av.z);
      if (angSpeed > maxAngSpd) {
        const factor = maxAngSpd / angSpeed;
        _clampVel.x = av.x * factor;
        _clampVel.y = av.y * factor;
        _clampVel.z = av.z * factor;
        body.setAngvel(_clampVel, true);
      }
    }

    // 3. Synchronize visual skeleton transforms from physics rigid bodies
    this._syncSkeleton();

    // 3. Settle detection
    if (this.ragdollBodies.pelvis) {
      const pelvisVel = this.ragdollBodies.pelvis.linvel();
      const speed = Math.hypot(pelvisVel.x, pelvisVel.y, pelvisVel.z);
      const thresh = this.options.settleSpeedThreshold ?? 0.85;

      if (this.ragTime > this.options.minSettleRagTime && speed < thresh) {
        this.settleTime += dt;
      } else {
        this.settleTime = 0;
      }

      const settled = this.settleTime > this.options.autoRecoverSettleTime;
      const timedOut = this.ragTime >= (this.options.maxRagdollTime ?? 2.5);
      if (this.options.autoRecover && (settled || timedOut) && this._hasSupport(pelvisVel)) {
        this.onSettle?.();
      }
    }
  }

  // The timeout covers sliding, never a long fall. Probe only on an
  // attempted recovery and exclude the ragdoll's own colliders.
  _hasSupport(velocity) {
    if (!velocity || Math.abs(velocity.y) > 3.5) return false;
    const ray = this._floorProbe;
    ray.origin.copy(this.ragdollBodies.pelvis.translation());
    ray.origin.y += 0.12 * SCALE;
    return !!this.world.castRay(ray, 1.02 * SCALE, true, 0, CollisionGroups.GROUND_QUERY);
  }

  /**
   * Manually triggers get-up recovery (e.g. from player pressing Space / movement keys).
   * @returns {boolean} True if recovery was initiated
   */
  triggerRecovery() {
    if (!this.active) return false;
    if (this.ragTime < 0.6) return false; // Prevent cancelling initial launch impulse within first 0.6s
    if (!this._hasSupport(this.ragdollBodies.pelvis?.linvel())) return false;
    this.onSettle?.();
    return true;
  }

  /**
   * Returns the current world-space position of the pelvis rigid body or bone.
   * @param {THREE.Vector3} [out]
   * @returns {THREE.Vector3}
   */
  getPelvisPosition(out = _v1) {
    if (this.ragdollBodies.pelvis) {
      const trans = this.ragdollBodies.pelvis.translation();
      return out.set(trans.x, trans.y, trans.z);
    }
    const pelvisBone = this.skeleton.getBone('pelvis');
    if (pelvisBone) {
      return pelvisBone.getWorldPosition(out);
    }
    return out.set(0, 0, 0);
  }

  /**
   * Synchronizes bone positions and quaternions from the simulated rigid bodies.
   * @private
   */
  _syncSkeleton() {
    const skel = this.skeleton;

    for (const def of this.definitions) {
      const body = this.ragdollBodies[def.name];
      if (!body) continue;

      const rot = body.rotation();
      const worldQ = this._syncedWorldQuats[def.name].set(rot.x, rot.y, rot.z, rot.w);
      const bone = skel.getBone(def.name);

      if (!def.parent) {
        // Anchor skeleton.root under the tumbling pelvis (identity rotation, Y offset by _PELVIS_ROOT_Y_OFFSET)
        // so AGY_Ronin's SkinnedMesh local boundingSphere ((0, 0.85*SCALE, 0), r=1.85*SCALE) stays dead-center
        // on the pelvis for camera frustum culling & directional shadow-map culling at any map coordinate.
        const trans = body.translation();
        skel.root.position.set(trans.x, trans.y - _PELVIS_ROOT_Y_OFFSET, trans.z);
        skel.root.rotation.set(0, 0, 0);
        bone.quaternion.copy(worldQ);
        bone.position.set(0, _PELVIS_ROOT_Y_OFFSET, 0).sub(
          _v2.fromArray(def.center).applyQuaternion(worldQ)
        );
      } else {
        // Child bones: q_local = q_parent^-1 * q_child (root has identity rotation, so worldQ maps 1:1)
        bone.quaternion.copy(this._syncedWorldQuats[def.parent]).invert().multiply(worldQ);
      }
    }

    // Refresh bone world matrices & SkinnedMesh bindMatrixInverse immediately
    skel.root.updateMatrixWorld(true);
  }

  /**
   * Captures the current ragdoll pose data needed for procedural recovery.
   * @returns {{ quaternions: Object.<string, THREE.Quaternion>, pelvisPosition: THREE.Vector3, pelvisTranslation: Object, pelvisRotation: THREE.Quaternion }}
   */
  capturePoseForRecovery() {
    this._syncSkeleton();
    const pose = {};
    for (const def of this.definitions) {
      const bone = this.skeleton.getBone(def.name);
      pose[def.name] = bone ? bone.quaternion.clone() : new THREE.Quaternion();
    }
    const pelvisBody = this.ragdollBodies.pelvis;
    const pelvisBone = this.skeleton.getBone('pelvis');
    return {
      quaternions: pose,
      pelvisPosition: pelvisBone ? pelvisBone.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(),
      pelvisTranslation: pelvisBody ? pelvisBody.translation() : { x: 0, y: 0, z: 0 },
      pelvisRotation: this._syncedWorldQuats.pelvis ? this._syncedWorldQuats.pelvis.clone() : new THREE.Quaternion()
    };
  }

  /**
   * Deactivates the ragdoll and disposes all dynamic bodies and joints from the Rapier world.
   */
  deactivate() {
    if (!this.active) return;

    for (const joint of this.impulseJoints) {
      this.world.removeImpulseJoint(joint, true);
    }
    for (const body of Object.values(this.ragdollBodies)) {
      this.world.removeRigidBody(body);
    }

    this.ragdollBodies = {};
    this._bodyList = [];
    this.impulseJoints = [];
    this.sphericalTorqueJoints = [];
    this._settleDampingApplied = false;
    this.active = false;
  }

  /**
   * Complete lifecycle disposal called when character is unloaded or respawned.
   */
  dispose() {
    this.deactivate();
  }
}
