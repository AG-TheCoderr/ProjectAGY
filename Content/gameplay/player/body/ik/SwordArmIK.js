import * as THREE from 'three';
import { TwoBoneIKSolver } from './TwoBoneIK.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — SwordArmIK.js
 * 
 * Manages right arm sword gripping with Loose Ragdoll Physics & Two-Bone Inverse Kinematics.
 * Bones the right arm chain (Shoulder -> Elbow -> Wrist) to the handle of the katana with
 * dynamic spring-damper compliance, centrifugal elbow flaring, and organic momentum lag.
 * 
 * Guarantees zero heap allocations in 60-144 FPS render loops.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const DEFAULT_SWORD_CONFIG = Object.freeze({
  // Handle Grip Anchor Offset on Sword Model in handR socket space
  gripX: -0.05,
  gripY: -0.02,
  gripZ: 1.115,
  rotX: 86,
  rotY: -3,
  rotZ: -89,
  scale: 1.0,

  // Loose Ragdoll Spring Dynamics (Frequency in Hz, Damping ratio)
  springFreqOffGuard: 14.0,   // Hz (loose, natural breathing/weight)
  springFreqOnGuard: 24.0,    // Hz (snappy combat tracking)
  springFreqSprint: 20.0,     // Hz (aerodynamic rear follow)
  dampingRatio: 0.82,         // Subcritical damping (no oscillations, rich momentum)
  elbowFlaringK: 0.025,       // Centrifugal elbow flare strength

  // Wrist alignment tweak offsets (deg)
  wristOffsetPitch: 0.0,
  wristOffsetYaw: 0.0,
  wristOffsetRoll: 0.0,

  // IK Master Weight
  ikWeight: 1.0,
  ikWeight3P: 0.0             // 3P mode: 0.0 allows ProceduralAnimator full control over gait, shinobi sprint, and slashes
});

// Pre-allocated scratch instances for zero-GC 144 FPS loops
const _tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tempQuat = new THREE.Quaternion();
const _tpWristQuat = new THREE.Quaternion();
const _gripOffsetQuat = new THREE.Quaternion();
const _parentWorldQuat = new THREE.Quaternion();
const _invParentQuat = new THREE.Quaternion();
const _spineWorldQuat = new THREE.Quaternion();
const _uarmWorldQuat = new THREE.Quaternion();
const _farmWorldQuat = new THREE.Quaternion();
const _invUarmQuat = new THREE.Quaternion();
const _invFarmQuat = new THREE.Quaternion();
const _shoulderWorldPos = new THREE.Vector3();
const _handleWorldPos = new THREE.Vector3();
const _handleWorldQuat = new THREE.Quaternion();
const _elbowPoleVec = new THREE.Vector3();
const _tempAcc = new THREE.Vector3();
const _fkUarmQuat = new THREE.Quaternion();
const _fkFarmQuat = new THREE.Quaternion();
const _fkHandQuat = new THREE.Quaternion();
const _ikUpperQuat = new THREE.Quaternion();
const _ikLowerQuat = new THREE.Quaternion();
const _ikHandQuat = new THREE.Quaternion();
const _ikResult = {
  kneePosition: new THREE.Vector3(),
  upperWorldQuaternion: new THREE.Quaternion(),
  lowerWorldQuaternion: new THREE.Quaternion(),
  kneeAngle: 0
};

export class SwordArmIK {
  /**
   * @param {HumanoidSkeleton} skeleton
   * @param {Object} [options]
   */
  constructor(skeleton, options = {}) {
    this.skeleton = skeleton;
    this.options = { ...options };

    // Upper arm (0.30 * SCALE) and forearm (0.24 * SCALE)
    this.upperArmLength = 0.30 * SCALE;
    this.forearmLength = 0.24 * SCALE;
    this.ikSolver = new TwoBoneIKSolver(this.upperArmLength, this.forearmLength, { bendBackward: true });

    // Active configuration
    this.config = { ...DEFAULT_SWORD_CONFIG };
    this.loadSavedConfig();

    // References to arm bones and sockets
    this.uarmR = skeleton.bones.uarmR || null;
    this.farmR = skeleton.bones.farmR || null;
    this.handR = skeleton.bones.handR || null;
    this.spine = skeleton.bones.spine || null;

    // Attached sword & handle anchor
    this.sword = null;
    this.handleAnchor = null;
    this.gizmo = null;
    this.showGizmo = false;

    // Loose Ragdoll Spring-Damper Simulation State
    this.handSpringPos = new THREE.Vector3();
    this.handSpringVel = new THREE.Vector3();
    this.isSpringInitialized = false;

    // Perspective-dependent IK blending state
    this.effectiveIkWeight = 1.0;
    this.isModeInitialized = false;

    // Combat tracking state
    this.aimPitch = 0.0;
    this.aimYaw = 0.0;
    this.isAiming = false;
    this.isSlashing = false;
    this.slashTime = 0.0;
    this.slashDuration = 0.28;

    // Dynamic physical sword clash recoil
    this._recoilTimer = 0.0;
    this._recoilDuration = 0.24;
    this._recoilIntensity = 1.0;
    this._recoilNormal = new THREE.Vector3(0, 0, -1);
    this._recoilEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._recoilQuat = new THREE.Quaternion();
  }

  /**
   * Triggers an explosive physical blade recoil deflection wave across arm bones.
   * @param {THREE.Vector3|Object} [normal] - Clash impulse normal
   * @param {number} [duration=0.24] - Recoil wave duration in seconds
   * @param {number} [intensity=1.0] - Intensity multiplier
   */
  triggerRecoil(normal = null, duration = 0.24, intensity = 1.0) {
    this._recoilTimer = duration;
    this._recoilDuration = Math.max(0.05, duration);
    this._recoilIntensity = intensity;
    if (normal) {
      this._recoilNormal.set(normal.x || 0, normal.y || 0, normal.z || -1).normalize();
    } else {
      this._recoilNormal.set(0, 0, -1);
    }
    // Also give a strong spring impulse kick to the 1P/IK tracking spring
    if (this.isSpringInitialized) {
      this.handSpringVel.addScaledVector(this._recoilNormal, -12.0 * intensity);
    }
  }

  /**
   * Loads saved grip & arm settings from browser localStorage.
   */
  loadSavedConfig() {
    try {
      if (typeof localStorage !== 'undefined') {
        const saved = localStorage.getItem('agy_sword_grip');
        if (saved) {
          const parsed = JSON.parse(saved);
          // Auto-migrate if legacy/broken offset is stored (e.g. legacy gripZ: -0.92, rotY: -90, or previous intermediary default)
          if (parsed.gripZ === -0.92 || parsed.rotY === -90 || (parsed.gripZ === 0.06 && parsed.gripY === -0.92)) {
            console.log('[SwordArmIK] Migrated legacy sword grip config to user calibrated alignment');
            Object.assign(this.config, DEFAULT_SWORD_CONFIG);
            this.saveConfig();
            return;
          }
          if (parsed.ikWeight3P === undefined) {
            parsed.ikWeight3P = DEFAULT_SWORD_CONFIG.ikWeight3P;
          }
          Object.assign(this.config, parsed);
        }
      }
    } catch (_) {}
  }

  /**
   * Saves current grip & arm settings to browser localStorage.
   */
  saveConfig() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('agy_sword_grip', JSON.stringify(this.config));
      }
    } catch (_) {}
  }

  /**
   * Resets all parameters to canonical defaults.
   */
  resetConfig() {
    Object.assign(this.config, DEFAULT_SWORD_CONFIG);
    this.saveConfig();
    this.applyGripTransform();
  }

  /**
   * Connects the active sword mesh and combat target effector.
   * Ensures the sword mesh is permanently socketed to handR.
   * @param {THREE.Object3D} [gripTarget] - Virtual target anchor in swordPivot
   * @param {THREE.Object3D} [swordMesh] - Katana visual model
   */
  attachCombatTarget(gripTarget, swordMesh) {
    if (gripTarget) {
      this.handleAnchor = gripTarget;
    }
    if (swordMesh) {
      this.sword = swordMesh;
      if (this.handR && this.sword.parent !== this.handR) {
        this.handR.add(this.sword);
      }
      this.applyGripTransform();
    }
    this.isSpringInitialized = false;
  }

  /**
   * Backwards-compatible alias for attaching the sword.
   * @param {THREE.Object3D} swordMesh
   * @param {THREE.Object3D} [gripTarget]
   */
  attachSword(swordMesh, gripTarget = null) {
    this.attachCombatTarget(gripTarget, swordMesh);
  }

  /**
   * Detaches and releases the sword from handR for world physics drop.
   */
  detachWeapon() {
    if (this.sword) {
      if (this.handR && this.sword.parent === this.handR) {
        this.handR.remove(this.sword);
      }
      this.sword = null;
    }
  }

  /**
   * Updates handle grip relative position & rotation on the sword model inside handR.
   */
  applyGripTransform() {
    if (!this.sword) return;
    const c = this.config;
    // Sword in handR local coordinate space
    this.sword.position.set(c.gripX, c.gripY, c.gripZ);
    this.sword.rotation.set(
      c.rotX * DEG_TO_RAD,
      c.rotY * DEG_TO_RAD,
      c.rotZ * DEG_TO_RAD
    );
    const s = typeof c.scale === 'number' ? c.scale : 1.0;
    this.sword.scale.set(s, s, s);
    this.sword.updateMatrix();

    if (this.gizmo && this.handR) {
      this.gizmo.position.copy(this.sword.position);
      this.gizmo.rotation.copy(this.sword.rotation);
    }
  }

  /**
   * Toggles a visual 3D coordinate gizmo at the sword grip socket.
   * @param {boolean} [force]
   */
  toggleGizmo(force) {
    this.showGizmo = (force !== undefined) ? force : !this.showGizmo;
    if (this.showGizmo) {
      if (!this.gizmo && this.handR) {
        this.gizmo = new THREE.AxesHelper(0.18 * SCALE);
        this.gizmo.renderOrder = 999;
        this.gizmo.material.depthTest = false;
        this.handR.add(this.gizmo);
      }
      if (this.gizmo) {
        this.gizmo.visible = true;
        if (this.sword) {
          this.gizmo.position.copy(this.sword.position);
          this.gizmo.rotation.copy(this.sword.rotation);
        }
      }
    } else {
      if (this.gizmo) this.gizmo.visible = false;
    }
  }

  /**
   * Triggers a procedural weapon attack slash signal.
   * @param {'horizontal'|'thrust'} [type='horizontal']
   * @param {number} [duration=0.28]
   */
  triggerSlash(type = 'horizontal', duration = 0.28) {
    this.slashTime = 0.0;
    this.slashDuration = Math.max(0.1, duration);
    this.isSlashing = true;
  }

  /**
   * Updates manual mouse-aim tracking.
   * @param {number} pitch
   * @param {number} yaw
   * @param {boolean} isAiming
   */
  setAim(pitch, yaw, isAiming) {
    this.aimPitch = pitch || 0;
    this.aimYaw = yaw || 0;
    this.isAiming = Boolean(isAiming);
  }

  /**
   * Main per-frame update loop.
   * Bones the right arm to the sword handle with loose ragdoll physics and 2-bone IK.
   * 
   * @param {number} dt - Timestep in seconds
   * @param {Object} physics - CharacterPhysics instance
   * @param {number} camPitch - Mouse look pitch in radians
   * @param {'THIRD_PERSON'|'FIRST_PERSON'} [camMode='THIRD_PERSON']
   * @param {number} [transProgress=1.0] - Perspective transition progress (0 to 1)
   * @param {boolean} [isTrans=false] - Whether perspective transition is active
   * @param {'THIRD_PERSON'|'FIRST_PERSON'} [transTo=null] - Target perspective mode during transition
   */
  update(dt, physics, camPitch = 0, camMode = 'THIRD_PERSON', transProgress = 1.0, isTrans = false, transTo = null, animator = null) {
    if (!this.uarmR || !this.farmR || !this.handR || !this.sword || !this.handleAnchor) return;

    const c = this.config;
    const isSprinting = physics && physics.isSprinting && physics.isMoving;

    // 0. Compute perspective-dependent IK weight blending
    // In 1P, seamlessly hand off arm authority to ProceduralAnimator FK during full-body Tap attacks
    const effectiveTargetMode = isTrans ? (transTo || (camMode === 'FIRST_PERSON' ? 'THIRD_PERSON' : 'FIRST_PERSON')) : camMode;
    const tpAttackW = (animator && animator.tpAttackActive)
      ? THREE.MathUtils.clamp(animator.tpAttackWeight || 0, 0.0, 1.0)
      : 0.0;
    let targetWeight = (camMode === 'FIRST_PERSON') ? (c.ikWeight ?? 1.0) : (c.ikWeight3P ?? 0.0);

    if (isTrans) {
      if (effectiveTargetMode === 'THIRD_PERSON') {
        // 1P -> 3P: Arm lowers down and relaxes first in [0.0, 0.35], smoothly blending IK out to 0.0
        targetWeight = (1.0 - THREE.MathUtils.smoothstep(transProgress, 0.0, 0.35)) * (c.ikWeight ?? 1.0);
      } else {
        // 3P -> 1P: Arm moves up first in [0.0, 0.35], smoothly blending IK in to 1.0
        targetWeight = THREE.MathUtils.smoothstep(transProgress, 0.0, 0.35) * (c.ikWeight ?? 1.0);
      }
      if (tpAttackW > 0.001) {
        targetWeight *= (1.0 - tpAttackW);
      }
      this.effectiveIkWeight = targetWeight;
    } else {
      const baseTarget = (camMode === 'FIRST_PERSON') ? (c.ikWeight ?? 1.0) : (c.ikWeight3P ?? 0.0);
      targetWeight = (camMode === 'FIRST_PERSON' && tpAttackW > 0.001)
        ? baseTarget * (1.0 - tpAttackW)
        : baseTarget;

      if (!this.isModeInitialized) {
        this.effectiveIkWeight = targetWeight;
        this.isModeInitialized = true;
      } else {
        // Snappy handoff into full-body FK strike, smooth glide back to 1P ready stance on recovery
        const blendSpeed = (camMode === 'FIRST_PERSON' && targetWeight < this.effectiveIkWeight && tpAttackW > 0.01)
          ? 40.0
          : ((camMode === 'FIRST_PERSON' && tpAttackW > 0.01) ? 20.0 : 22.0);
        const blendRate = 1.0 - Math.exp(-blendSpeed * dt);
        this.effectiveIkWeight += (targetWeight - this.effectiveIkWeight) * blendRate;
        if (Math.abs(this.effectiveIkWeight - targetWeight) < 0.002) {
          this.effectiveIkWeight = targetWeight;
        }
      }
    }

    // When IK is fully disabled (3P Off-Guard / Locomotion / 3P Tap Combat):
    // ProceduralAnimator has full authority over uarmR, farmR, and 3P wrist blade-edge alignment.
    // 1P mode (effectiveIkWeight > 0.001) never enters this branch.
    if (this.effectiveIkWeight <= 0.001) {
      if (c.wristOffsetPitch || c.wristOffsetYaw || c.wristOffsetRoll) {
        _tempEuler.set(
          c.wristOffsetPitch * DEG_TO_RAD,
          c.wristOffsetYaw * DEG_TO_RAD,
          c.wristOffsetRoll * DEG_TO_RAD,
          'YXZ'
        );
        this.handR.quaternion.setFromEuler(_tempEuler);
      } else {
        this.handR.quaternion.identity();
      }

      // Layer 3P Procedural Tap-Attack wrist blade-edge alignment & apex whip (strictly 3P)
      if (animator && animator.tpWristWeight > 0.001 && animator.tpWristEuler) {
        _tempQuat.setFromEuler(animator.tpWristEuler);
        _tpWristQuat.multiplyQuaternions(this.handR.quaternion, _tempQuat);
        if (animator.tpWristWeight >= 0.999) {
          this.handR.quaternion.copy(_tpWristQuat);
        } else {
          this.handR.quaternion.slerp(_tpWristQuat, animator.tpWristWeight);
        }
      }

      // Dynamic physical sword clash recoil deflection in 3P mode
      if (this._recoilTimer > 0) {
        this._recoilTimer = Math.max(0, this._recoilTimer - dt);
        const progress = 1.0 - (this._recoilTimer / this._recoilDuration);
        const wave = Math.sin(progress * Math.PI) * this._recoilIntensity;

        // 1. Upper arm: kicks backward in sagittal pitch and flares out
        this._recoilEuler.set(-0.55 * wave, (-this._recoilNormal.x * 0.35) * wave, 0.30 * wave, 'YXZ');
        this._recoilQuat.setFromEuler(this._recoilEuler);
        this.uarmR.quaternion.multiply(this._recoilQuat);

        // 2. Forearm: strong flexion/extension shock deflection
        this._recoilEuler.set(-0.75 * wave, 0, 0, 'YXZ');
        this._recoilQuat.setFromEuler(this._recoilEuler);
        this.farmR.quaternion.multiply(this._recoilQuat);

        // 3. Hand: wrist backward snap
        this._recoilEuler.set(0.40 * wave, 0, 0.15 * wave, 'YXZ');
        this._recoilQuat.setFromEuler(this._recoilEuler);
        this.handR.quaternion.multiply(this._recoilQuat);
      }

      this.uarmR.updateMatrix();
      this.farmR.updateMatrix();
      this.handR.updateMatrix();

      // Keep spring anchor synced to current hand world position for seamless 1P transitions
      this.handR.getWorldPosition(this.handSpringPos);
      this.handSpringVel.set(0, 0, 0);

      if (this.isSlashing) {
        this.slashTime += dt;
        if (this.slashTime >= this.slashDuration) {
          this.isSlashing = false;
        }
      }
      return;
    }

    if (this._recoilTimer > 0) {
      this._recoilTimer = Math.max(0, this._recoilTimer - dt);
    }

    // Save current FK quaternions from ProceduralAnimator for slerp blending
    _fkUarmQuat.copy(this.uarmR.quaternion);
    _fkFarmQuat.copy(this.farmR.quaternion);
    if (c.wristOffsetPitch || c.wristOffsetYaw || c.wristOffsetRoll) {
      _tempEuler.set(
        c.wristOffsetPitch * DEG_TO_RAD,
        c.wristOffsetYaw * DEG_TO_RAD,
        c.wristOffsetRoll * DEG_TO_RAD,
        'YXZ'
      );
      _fkHandQuat.setFromEuler(_tempEuler);
    } else {
      _fkHandQuat.identity();
    }
    // Include active full-body combat wrist alignment during IK <-> FK handoff frames so blade slerps cleanly
    if (animator && animator.tpWristWeight > 0.001 && animator.tpWristEuler) {
      _tempQuat.setFromEuler(animator.tpWristEuler);
      _tpWristQuat.multiplyQuaternions(_fkHandQuat, _tempQuat);
      if (animator.tpWristWeight >= 0.999) {
        _fkHandQuat.copy(_tpWristQuat);
      } else {
        _fkHandQuat.slerp(_tpWristQuat, animator.tpWristWeight);
      }
    }

    // 1. Acquire current handle world transform
    this.handleAnchor.updateMatrixWorld(true);
    this.handleAnchor.getWorldPosition(_handleWorldPos);
    this.handleAnchor.getWorldQuaternion(_handleWorldQuat);

    // Initialize or reset spring on first frame or instant teleport
    if (!this.isSpringInitialized || (physics && physics._wasTeleported)) {
      this.handSpringPos.copy(_handleWorldPos);
      this.handSpringVel.set(0, 0, 0);
      this.isSpringInitialized = true;
    }

    // 2. Select spring natural frequency based on state
    let targetFreq = c.springFreqOffGuard;
    if (camMode === 'FIRST_PERSON') {
      targetFreq = 32.0; // Crisp 1:1 viewmodel tracking for 1P mouse dragging
    } else if (isSprinting) {
      targetFreq = c.springFreqSprint;
    } else if (this.isAiming || this.isSlashing) {
      targetFreq = c.springFreqOnGuard;
    }

    const omega = 2.0 * Math.PI * targetFreq;
    const zeta = c.dampingRatio ?? 0.82;

    // Unconditionally stable implicit Euler 2nd-order harmonic spring integration:
    // v_{n+1} = (v_n + dt * omega^2 * (x_target - x_n)) / (1 + 2 * zeta * omega * dt + omega^2 * dt^2)
    // x_{n+1} = x_n + dt * v_{n+1}
    const stepDt = Math.min(dt, 0.05);
    const dtOmega2 = stepDt * omega * omega;
    const denom = 1.0 + 2.0 * zeta * omega * stepDt + dtOmega2 * stepDt;
    const invDenom = 1.0 / denom;

    _tempAcc.copy(_handleWorldPos)
      .sub(this.handSpringPos)
      .multiplyScalar(dtOmega2)
      .add(this.handSpringVel)
      .multiplyScalar(invDenom);

    this.handSpringVel.copy(_tempAcc);
    this.handSpringPos.addScaledVector(this.handSpringVel, stepDt);

    // 3. Dynamic Centrifugal Elbow Pole Vector
    // In local body space, rest elbow points outward & back: (-0.40, -0.25, -0.70)
    if (this.spine) {
      this.spine.getWorldQuaternion(_spineWorldQuat);
    } else {
      _spineWorldQuat.identity();
    }
    _elbowPoleVec.set(-0.40, -0.25, -0.70).applyQuaternion(_spineWorldQuat);

    // Apply counter-acceleration to elbow bend plane for physical elbow flaring
    const flareK = c.elbowFlaringK ?? 0.025;
    _elbowPoleVec.addScaledVector(this.handSpringVel, -flareK).normalize();

    // 4. Solve Analytical Two-Bone Inverse Kinematics
    this.uarmR.getWorldPosition(_shoulderWorldPos);
    this.ikSolver.solve(_shoulderWorldPos, this.handSpringPos, _elbowPoleVec, _ikResult);

    // 5. Convert Solved World Quaternions to Local Bone Quaternions
    // Shoulder (uarmR) local quaternion relative to spine parent
    if (this.spine) {
      this.spine.getWorldQuaternion(_parentWorldQuat);
    } else {
      _parentWorldQuat.identity();
    }
    _invParentQuat.copy(_parentWorldQuat).invert();
    _ikUpperQuat.multiplyQuaternions(_invParentQuat, _ikResult.upperWorldQuaternion);

    // Elbow hinge (farmR) local quaternion relative to uarmR
    _uarmWorldQuat.copy(_ikResult.upperWorldQuaternion);
    _invUarmQuat.copy(_uarmWorldQuat).invert();
    _ikLowerQuat.multiplyQuaternions(_invUarmQuat, _ikResult.lowerWorldQuaternion);

    // Wrist / Palm (handR) grip lock aligned to sword handle
    _farmWorldQuat.copy(_ikResult.lowerWorldQuaternion);
    _invFarmQuat.copy(_farmWorldQuat).invert();
    _ikHandQuat.multiplyQuaternions(_invFarmQuat, _handleWorldQuat);

    // Apply fine-tuned wrist offset if set
    if (c.wristOffsetPitch || c.wristOffsetYaw || c.wristOffsetRoll) {
      _tempEuler.set(
        c.wristOffsetPitch * DEG_TO_RAD,
        c.wristOffsetYaw * DEG_TO_RAD,
        c.wristOffsetRoll * DEG_TO_RAD,
        'YXZ'
      );
      _gripOffsetQuat.setFromEuler(_tempEuler);
      _ikHandQuat.multiply(_gripOffsetQuat);
    }

    // 6. Enforce double-cover shortest-arc quaternion alignment to prevent flips
    if (_fkUarmQuat.dot(_ikUpperQuat) < 0) {
      _ikUpperQuat.set(-_ikUpperQuat.x, -_ikUpperQuat.y, -_ikUpperQuat.z, -_ikUpperQuat.w);
    }
    if (_fkFarmQuat.dot(_ikLowerQuat) < 0) {
      _ikLowerQuat.set(-_ikLowerQuat.x, -_ikLowerQuat.y, -_ikLowerQuat.z, -_ikLowerQuat.w);
    }
    if (_fkHandQuat.dot(_ikHandQuat) < 0) {
      _ikHandQuat.set(-_ikHandQuat.x, -_ikHandQuat.y, -_ikHandQuat.z, -_ikHandQuat.w);
    }

    // Slerp blend between FK and IK quaternions
    if (this.effectiveIkWeight >= 0.999) {
      this.uarmR.quaternion.copy(_ikUpperQuat);
      this.farmR.quaternion.copy(_ikLowerQuat);
      this.handR.quaternion.copy(_ikHandQuat);
    } else {
      this.uarmR.quaternion.copy(_fkUarmQuat).slerp(_ikUpperQuat, this.effectiveIkWeight);
      this.farmR.quaternion.copy(_fkFarmQuat).slerp(_ikLowerQuat, this.effectiveIkWeight);
      this.handR.quaternion.copy(_fkHandQuat).slerp(_ikHandQuat, this.effectiveIkWeight);
    }

    // Finalize bone matrices
    this.uarmR.updateMatrix();
    this.farmR.updateMatrix();
    this.handR.updateMatrix();

    // Track slash timer
    if (this.isSlashing) {
      this.slashTime += dt;
      if (this.slashTime >= this.slashDuration) {
        this.isSlashing = false;
      }
    }
  }

  /**
   * Lifecycle disposal.
   */
  dispose() {
    if (this.gizmo && this.handR) {
      this.handR.remove(this.gizmo);
      if (this.gizmo.geometry) this.gizmo.geometry.dispose();
      if (this.gizmo.material) this.gizmo.material.dispose();
      this.gizmo = null;
    }
  }
}
