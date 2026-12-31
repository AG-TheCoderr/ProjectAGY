/**
 * Project A.G.Y — ActionCoordinator.js
 *
 * Zero-GC Animation-Coordinated Action State & Frame-Synced Input Queue.
 *
 * Solves action-vs-animation desynchronization by providing:
 * 1. A single canonical ActionState derived from body, animator, weapon, and skill states.
 * 2. An explicit priority & lockout matrix (canPerform) preventing illegal overlaps
 *    such as slashing, dashing, teleporting, or swapping weapons while ragdolled,
 *    getting up, dead, externally held, or rebounding from a sword clash.
 * 3. A zero-allocation frame-synchronized input buffer so discrete DOM key/mouse
 *    actions execute cleanly at the start of Player.update() — locked 1:1 with the
 *    exact physics, procedural pose, VFX, SFX, and camera tick of Frame N.
 *
 * Strictly preserves 1P (FIRST_PERSON) direct hold-LMB freestyle sword & 0ms jump takeoff.
 */

import { DuelStep } from './DuelStep.js';

export const ActionState = Object.freeze({
  LOCOMOTION: 'LOCOMOTION',
  DODGE: 'DODGE',
  SLIDING: 'SLIDING',
  LAUNCH_CHARGE: 'LAUNCH_CHARGE',
  ATTACK_3P: 'ATTACK_3P',
  WALL_KICK: 'WALL_KICK',
  AIRBORNE_DASH: 'AIRBORNE_DASH',
  LAUNCH_LEAP: 'LAUNCH_LEAP',
  TELEPORT_BLINK: 'TELEPORT_BLINK',
  WEAPON_SWAP: 'WEAPON_SWAP',
  HEAVY_LAND: 'HEAVY_LAND',
  CLASH_RECOIL: 'CLASH_RECOIL',
  GET_UP: 'GET_UP',
  RAGDOLL: 'RAGDOLL'
});

const DEFAULT_BUFFER_SEC = 0.14;

export class ActionCoordinator {
  /**
   * @param {Object} player - Local Player instance
   */
  constructor(player) {
    this.player = player || null;
    this.state = ActionState.LOCOMOTION;
    this.previousState = ActionState.LOCOMOTION;

    // Pre-allocated zero-GC action input queue timers (seconds remaining in buffer window)
    this.dodge = new DuelStep();
    this._attackContext = { is3P: true };
    this._handoffTime = 0;
    this._qAttack3P = 0.0;
    this._qMobility = 0.0;
    this._qLaunchRelease = 0.0;
    this._qWeaponToggle = 0.0;
    this._qWeaponPickup = 0.0;

    // Edge-detection for hard interrupt states (ragdoll / getUp / dead)
    this._wasHardLocked = false;
  }

  /**
   * Resolves and returns the current canonical ActionState from live subsystems.
   * Zero-GC: pure property reads.
   * @returns {string}
   */
  refreshState() {
    const p = this.player;
    const body = p ? p.body : null;
    const phys = body ? body.physics : null;
    const anim = body ? body.animator : null;
    const slash = p ? p.slashAbility : null;
    const airborne = p ? p.airborneSkill : null;
    const teleport = p ? p.teleportAbility : null;
    const launch = p ? p.launchAbility : null;

    let next = ActionState.LOCOMOTION;

    const isRagdoll = Boolean((body && body.ragdollSystem && body.ragdollSystem.active) || (p && p.isDead));
    const isGettingUp = Boolean(anim && anim.getUp && anim.getUp.active);
    const isClashRecoil = Boolean(
      (slash && slash._clashRecoilTimer > 0.04) ||
      (anim && anim.actionPoseType === 'clash_recoil' && anim.actionPoseWeight > 0.15)
    );
    const isHeavyLand = Boolean(
      anim && anim.landImpactPose > 0.65 && (anim._landImpactPeak || 0) >= 0.90
    );
    const isTeleporting = Boolean(
      (teleport && teleport.isTeleporting) ||
      (anim && anim.actionPoseType === 'teleport_blink' && anim.actionPoseWeight > 0.12)
    );
    const isAirborneDash = Boolean(
      (airborne && airborne.isDashing) ||
      (anim && anim.actionPoseType === 'airborne_kick' && anim.actionPoseWeight > 0.12)
    );
    const isLaunchLeap = Boolean(
      (launch && launch.isSpringPausing) ||
      (anim && (anim.actionPoseType === 'launch_leap' || anim.actionPoseType === 'launch_stance') && anim.actionPoseWeight > 0.12)
    );
    const isWallKick = Boolean(
      anim && anim.actionPoseType === 'wall_kick' && anim.actionPoseWeight > 0.12
    );
    const isAttack3P = Boolean(anim?.tpAttackActive || p?.weapons?.scythe?.isAttacking || p?.weapons?.unarmed?.isAttacking || p?.weapons?.bow?.bashAge >= 0);
    const isWeaponSwap = Boolean(
      anim && anim.actionPoseType === 'weapon_swap' && anim.actionPoseWeight > 0.12
    );
    const isLaunchCharge = Boolean(launch && launch.isCharging);
    const isSliding = Boolean(
      (phys && phys.isSliding) ||
      (anim && anim.slidePoseWeight > 0.30)
    );

    if (isRagdoll) next = ActionState.RAGDOLL;
    else if (isGettingUp) next = ActionState.GET_UP;
    else if (isClashRecoil) next = ActionState.CLASH_RECOIL;
    else if (isHeavyLand) next = ActionState.HEAVY_LAND;
    else if (isTeleporting) next = ActionState.TELEPORT_BLINK;
    else if (isAirborneDash) next = ActionState.AIRBORNE_DASH;
    else if (isLaunchLeap) next = ActionState.LAUNCH_LEAP;
    else if (isWallKick) next = ActionState.WALL_KICK;
    else if (this.dodge.active) next = ActionState.DODGE;
    else if (isAttack3P) next = ActionState.ATTACK_3P;
    else if (isWeaponSwap) next = ActionState.WEAPON_SWAP;
    else if (isLaunchCharge) next = ActionState.LAUNCH_CHARGE;
    else if (isSliding) next = ActionState.SLIDING;

    if (next !== this.state) {
      this.previousState = this.state;
      this.state = next;
    }
    return this.state;
  }

  /**
   * Returns true if the character is in a hard-locked physical incapacitation state
   * (dead, externally grabbed, active ragdoll, or standing up from ragdoll).
   * @returns {boolean}
   */
  isHardLocked() {
    const p = this.player;
    if (!p) return false;
    if (p.isDead || p.externalControl) return true;
    const body = p.body;
    if (body && body.ragdollSystem && body.ragdollSystem.active) return true;
    if (body && body.animator && body.animator.getUp && body.animator.getUp.active) return true;
    return false;
  }

  /**
   * Evaluates the action priority & lockout matrix for a requested discrete action.
   *
   * @param {'attack'|'mobility'|'launch'|'weapon_swap'|'jump'|'guard'} actionKind
   * @returns {boolean}
   */
  canPerform(actionKind) {
    const p = this.player;
    if (!p) return true;
    if (this.isHardLocked() || p.slashAbility?.bind?.id) return false;

    const body = p.body;
    const anim = body ? body.animator : null;
    const slash = p.slashAbility;
    const teleport = p.teleportAbility;

    const isTeleporting = Boolean(teleport && teleport.isTeleporting);
    const clashTimer = slash ? (slash._clashRecoilTimer || 0) : 0;
    const stumbleLock = (p.posture && p.posture.enabled) ? (p.posture.stumbleLockTimer || 0) : 0;
    const isHeavyLandBrace = Boolean(
      anim && anim.landImpactPose > 0.72 && (anim._landImpactPeak || 0) >= 0.92
    );

    if (this.dodge.lock > 0 && actionKind !== 'jump') return false;
    switch (actionKind) {
      case 'attack':
        // Cannot start/continue attacks while rebounding from a clash, stumbling off-balance, mid-teleport, or at the deepest frame of an extreme cliff drop
        if (this._handoffTime > 0 || p.launchAbility?.isSpringPausing) return false;
        if (clashTimer > 0.04) return false;
        if (stumbleLock > 0.0 || slash?.guardRecovery > 0) return false;
        if (isTeleporting) return false;
        if (isHeavyLandBrace) return false;
        return true;

      case 'mobility':
        // Allow responsive dodge/dash cancel except during the first 60ms of clash shock or while already mid-teleport
        if (clashTimer > 0.18) return false;
        if (isTeleporting) return false;
        return true;

      case 'launch':
        if (clashTimer > 0.04) return false;
        if (isTeleporting) return false;
        return true;

      case 'weapon_swap':
        if (p.weapons?.scythe?.isAttacking || p.weapons?.unarmed?.isAttacking || p.weapons?.bow?.isAttacking) return false;
        if (this._handoffTime > 0 || p.launchAbility?.isSpringPausing) return false;
        if (anim?.tpAttackActive && anim.tpAttackPhase <= 2) return false;
        if (clashTimer > 0.04) return false;
        if (isTeleporting) return false;
        if (anim && anim.tpIsCutting) return false;
        return true;

      case 'jump':
        if (isTeleporting) return false;
        return true;

      case 'guard':
        return !isTeleporting && !isHeavyLandBrace && stumbleLock <= 0;

      default:
        return true;
    }
  }

  /**
   * Queues a discrete action from DOM input listeners to execute cleanly at the start
   * of the next Player.update() simulation tick (zero-GC, buffered up to bufferSec).
   *
   * @param {'attack_3p'|'dodge'|'mobility'|'launch_release'|'weapon_toggle'|'weapon_pickup'} kind
   * @param {number} [bufferSec=0.14]
   */
  queueAction(kind, bufferSec = DEFAULT_BUFFER_SEC) {
    if (this.player?.slashAbility?.bind?.id || this.isHardLocked()) return;
    const dur = Math.max(0.02, bufferSec);
    switch (kind) {
      case 'dodge':
        this.dodge.request(this.player?.input, dur);
        break;
      case 'attack_3p':
        this._qWeaponToggle = this._qWeaponPickup = 0;

        // One fresh press during a deflection may outlive its short recoil.
        // Repeated presses replace this same slot, never stack extra cuts.
        const slash = this.player?.slashAbility;
        this._qAttack3P = slash?.returnWindow > 0 ? Math.max(dur, slash._clashRecoilTimer + 0.05) : dur;
        break;
      case 'mobility':
        this._qMobility = dur;
        break;
      case 'launch_release':
        this._qLaunchRelease = dur;
        break;
      case 'weapon_toggle':
        this.clearQueuedAttack();
        this._qWeaponPickup = 0;
        this._qWeaponToggle = dur;
        break;
      case 'weapon_pickup':
        this.clearQueuedAttack();
        this._qWeaponToggle = 0;
        this._qWeaponPickup = dur;
        break;
    }
  }

  /**
   * Clears all queued action buffers (e.g. on blur, ragdoll, get-up, respawn).
   */
  clearQueuedAttack() {
    this._qAttack3P = 0.0;
  }

  clearQueue() {
    this.dodge.clearRequest();
    this.clearQueuedAttack();
    this._qMobility = 0.0;
    this._qLaunchRelease = 0.0;
    this._qWeaponToggle = 0.0;
    this._qWeaponPickup = 0.0;
  }

  /**
   * Cancels conflicting lower-priority actions cleanly when a higher-priority action
   * or hard interrupt (ragdoll / getUp / mobility dash / clash) takes over.
   *
   * @param {'hard_interrupt'|'mobility_cancel'|'launch_cancel'|'clash_cancel'} reason
   */
  cancelConflictingActions(reason = 'mobility_cancel') {
    const p = this.player;
    if (!p) return;
    const body = p.body;
    const slash = p.slashAbility;
    const launch = p.launchAbility;
    this.dodge.cancel(p, reason === 'hard_interrupt');
    p.weapons?.bow?.cancel();
    p.weapons?.unarmed?.cancel();
    p.weapons?.scythe?.cancel();

    if (reason !== 'clash_cancel') slash?.resetExchange?.();
    if (reason === 'hard_interrupt') {
      this._handoffTime = 0;
      this.clearQueue();
      if (body && typeof body.cancel3PAttack === 'function') {
        body.cancel3PAttack();
      }
      if (body && body.animator) {
        body.animator.actionPoseType = '';
        body.animator.actionPoseWeight = 0.0;
      }
      if (slash) {
        slash.swordHeld = false;
        slash._strokeActive = false;
        slash._tpTrailStarted = false;
        if (typeof slash._cancelProceduralSlash === 'function') {
          slash._cancelProceduralSlash();
        }
        if (slash.macroPlayer && slash.macroPlayer.isPlaying) {
          slash.macroPlayer.stop(slash.swordPivot);
        }
        if (slash.trail && typeof slash.trail.breakTrail === 'function') {
          slash.trail.breakTrail();
        }
      }
      if (launch && (launch.isCharging || launch.isSpringPausing) && typeof launch.cancelCharging === 'function') {
        launch.cancelCharging();
      }
      if (p.input) {
        p.input._spacePendingCharge = false;
        p.input._spaceChargingActive = false;
      }
      return;
    }

    if (reason === 'mobility_cancel' || reason === 'launch_cancel') {
      this.clearQueue();
      // Cancel 3P attack posture & active ribbon trail so dash/leap doesn't freeze mid-swing
      if (body && body.animator && body.animator.tpAttackActive) {
        body.cancel3PAttack();
        if (slash) {
          slash._tpTrailStarted = false;
          if (slash.trail && typeof slash.trail.endAttack === 'function') {
            slash.trail.endAttack();
          }
        }
      }
      if (reason === 'mobility_cancel' && launch && (launch.isCharging || launch.isSpringPausing) && typeof launch.cancelCharging === 'function') {
        launch.cancelCharging();
        if (p.input) {
          p.input._spacePendingCharge = false;
          p.input._spaceChargingActive = false;
        }
      }
    }
  }

  /**
   * Drains queued DOM actions in deterministic priority order at the exact start
   * of Player.update() — before physics, animation, IK, weapons, and camera step.
   * Zero-GC.
   *
   * @param {number} dt
   */
  flushQueuedActions(dt = 0.016) {
    this._handoffTime = Math.max(0, this._handoffTime - Math.max(0, dt));
    const p = this.player;
    if (!p) return;
    const h = Math.min(0.05, Math.max(0.0, dt));

    // 1. Detect hard lock transitions (ragdoll / getUp / dead) and immediately purge conflicting states
    const hardLocked = this.isHardLocked();
    if (hardLocked) {
      if (!this._wasHardLocked) {
        this.cancelConflictingActions('hard_interrupt');
      }
      this._wasHardLocked = true;
      this.clearQueue();
      this.refreshState();
      return;
    }
    this._wasHardLocked = false;

    // 2. Priority execution of buffered discrete inputs
    // (a) Mobility skill (AirBorne Dash / Teleport) — highest player-initiated priority
    if (this._qMobility > 0) {
      if (this.canPerform('mobility')) {
        this._qMobility = 0;
        const mobSkill = p.activeMobilitySkill || p.teleportAbility;
        if (mobSkill && typeof mobSkill.execute === 'function') {
          const fists = p.weapons?.unarmed;
          const fresh = fists?.freshPress;
          const kick = fists?.pendingKick;
          if (mobSkill.execute() !== false) {
            this._commitMovement();
            if (fresh) fists.queue(kick);
            this.refreshState();
            return;
          }
        }
      } else {
        this._qMobility = Math.max(0, this._qMobility - h);
      }
    }

    // (b) Charged Launch release
    if (this._qLaunchRelease > 0) {
      if (this.canPerform('launch')) {
        this._qLaunchRelease = 0;
        const launch = p.launchAbility;
        if (launch && launch.isCharging && typeof launch.executeLaunch === 'function') {
          if (launch.executeLaunch() !== false) {
            this._commitMovement();
            this.refreshState();
            return;
          }
        }
      } else {
        this._qLaunchRelease = Math.max(0, this._qLaunchRelease - h);
      }
    }

    // Dodge has priority, but holding its buffer must not keep stale
    // attack or equip commands alive through a recovery.
    if (this.dodge.pending) {
      this._qAttack3P = Math.max(0, this._qAttack3P - h);
      this._qWeaponToggle = Math.max(0, this._qWeaponToggle - h);
      this._qWeaponPickup = Math.max(0, this._qWeaponPickup - h);
      return;
    }

    // (c) Full-Body Procedural Tap-Attack (3P always, and 1P when strikeInputMode === 'tap')
    if (this._qAttack3P > 0) {
      if (this.canPerform('attack')) {
        this._qAttack3P = 0;
        const is3P = Boolean(p.cameraSystem && p.cameraSystem.mode === 'THIRD_PERSON');
        const useFullBodyTap = is3P || (p.strikeInputMode === 'tap');
        if (useFullBodyTap) {
          if (p.weapons && typeof p.weapons.startAttack === 'function') {
            this._attackContext.is3P = is3P;
            p.weapons.startAttack(this._attackContext);
          } else if (p.slashAbility && typeof p.slashAbility.triggerThirdPersonAttack === 'function') {
            p.slashAbility.swordHeld = false;
            p.slashAbility.triggerThirdPersonAttack();
          }
        }
      } else {
        this._qAttack3P = Math.max(0, this._qAttack3P - h);
      }
    }

    // (d) Weapon Drop / Equip toggle (Key X)
    if (p.combatMode === 'BOW' || p.combatMode === 'SCYTHE') this._qWeaponToggle = this._qWeaponPickup = 0;
    if (this._qWeaponToggle > 0) {
      if (this.canPerform('weapon_swap')) {
        this._qWeaponToggle = 0;
        const slash = p.slashAbility;
        if (slash) {
          if (p.combatMode === 'UNARMED') {
            p.weapons.setCombatMode('SWORD');
          } else if (slash.sword) {
            slash.drop();
          } else if (slash.droppedSword) {
            slash.equip(slash.droppedSword);
            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
              window.audioManager.playKatanaChime(0.5);
            }
          }
        }
      } else {
        this._qWeaponToggle = Math.max(0, this._qWeaponToggle - h);
      }
    }

    // (e) Proximity weapon pickup (LMB when unarmed near dropped sword)
    if (this._qWeaponPickup > 0) {
      if (this.canPerform('weapon_swap')) {
        this._qWeaponPickup = 0;
        const slash = p.slashAbility;
        if (slash && !slash.sword && slash.droppedSword) {
          const pPos = (p.body && p.body.physics) ? p.body.physics.position : p.camera?.position;
          if (pPos && pPos.distanceTo(slash.droppedSword.position) <= 4.0) {
            slash.equip(slash.droppedSword);
            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
              window.audioManager.playKatanaChime(0.5);
            }
          }
        }
      } else {
        this._qWeaponPickup = Math.max(0, this._qWeaponPickup - h);
      }
    }

    this.refreshState();
  }

  // The displacement owns this frame. Discard requests made before it,
  // but let a fresh tap buffer through the first part of the weight shift.
  _commitMovement() {
    this.clearQueue();
    this._handoffTime = 0.075;
  }
}
