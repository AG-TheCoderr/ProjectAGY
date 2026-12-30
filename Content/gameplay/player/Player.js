import * as THREE from 'three';
import { InputController } from './input/InputController.js';
import { WeaponManager } from './weapons/WeaponManager.js';
import { SkillManager } from './skills/SkillManager.js';
import { MobileControls } from "../../ui/hud/MobileControls.js";
import { PlayerBody } from './body/PlayerBody.js';
import { CameraSystem } from './body/CameraSystem.js';
import { ActionCoordinator } from './body/ActionCoordinator.js';
import { PostureSystem } from './PostureSystem.js';
import { getStrike } from '../../network/Strikes.js';
import { COMBAT_CONSTANTS } from '../../network/CombatValidator.js';
import { eventBus } from '../../engine/events/GameEventBus.js';
import { GameEvents } from '../../engine/events/GameEvents.js';
import RAPIER from '@dimforge/rapier3d-compat';

const _IDLE_MOVEMENT = Object.freeze({ forward: 0, right: 0, jump: false, sprint: false, crouch: false });

export const STAMINA_CONFIG = Object.freeze({
    enabled: false, // Temporarily disabled per user request (set true to re-enable stamina)
    maxStamina: 100,
    sprintDrainPerSec: 20,
    sprintJumpCost: 10,
    wallKickCost: 15,
    launchChargeDrainPerSec: 12,
    launchLeapMinCost: 10,
    launchLeapMaxCost: 18,
    slash3PCost: 8,
    slash1PCost: 7,
    clashRefund: 18,
    exhaustionRecoveryThreshold: 30,
    regenDelayNormal: 0.35,
    regenDelayExhausted: 0.85,
    regenRateIdle: 34,
    regenRateWalk: 26,
    regenRateAir: 12
});
const _CLASH_OPTS_1P = Object.freeze({ isFirstPerson: true });
const _CLASH_OPTS_3P = Object.freeze({ isFirstPerson: false });
const _scratchSparkDir = new THREE.Vector3();
const _scratchClashParticleOpts = {
    verb: 'clash',
    position: null,
    direction: _scratchSparkDir,
    power: 1.35
};
const _scratchActionParticles = {
    position: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 1, z: 0 },
    forward: { x: 0, y: 0, z: -1 },
    cameraPosition: null,
    power: 1.35
};

export class Player {
    constructor(scene, camera, domElement, gui, rapierWorld = null) {
        this.scene = scene;
        this.camera = camera;
        this.gui = gui;
        this.rapierWorld = rapierWorld;
        this.body = null;
        this.cameraSystem = null;
        this.actionCoordinator = new ActionCoordinator(this);
        this._bodyInput = { dodge: null, bowAim: 0, x: 0, z: 0, jump: false, sprint: false, crouch: false };
        // Synchronous PLAYER_LAND payload. Horizontal speed is sampled before
        // the palm plant, slide or ragdoll can redirect the body.
        this._landing = {
            position: null, impactSpeed: 0, horizontalSpeed: 0, fallHeight: 0,
            hard: false, braced: false, plunge: false
        };
        
        // Player stats & Locomotion Tuning
        this.velocity = new THREE.Vector3();
        this.canJump = true;

        // Cached vectors for performance (Zero GC)
        this._rayOrigin = new THREE.Vector3();
        this._forward = new THREE.Vector3();
        this._targetVelocity = new THREE.Vector3();
        this.collidables = [];
        this.grabbables = [];

        this.playerY = 100.0;
        this.strikeInputMode = 'freestyle';
        this.aimSensitivity = 1.0;
        this.headBobbing = 1.0;
        this.headBobStrength = 1.0;

        // Camera Kinematics (Isolated from PointerLock pure look)
        this._baseLookQuat = new THREE.Quaternion().copy(this.camera.quaternion);
        this._tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');

        // Health & Combat State
        this.health = 100;
        this.maxHealth = 100;
        this.staminaEnabled = STAMINA_CONFIG.enabled;
        this.stamina = STAMINA_CONFIG.maxStamina;
        this.maxStamina = STAMINA_CONFIG.maxStamina;
        this.staminaDrainSprint = STAMINA_CONFIG.sprintDrainPerSec;
        this.staminaRegen = STAMINA_CONFIG.regenRateIdle;
        this.staminaRegenDelayTimer = 0;
        this.isStaminaExhausted = false;
        this._lastEmittedStamina = -1;
        this._lastEmittedExhausted = false;
        this._lastEmittedDraining = false;
        this._staminaDrainedThisFrame = false;
        this._lastStaminaDeniedTime = 0;
        this._wasSprintIntent = false;
        this.externalControl = false;

        // Scaling & Networking proxy properties
        this.scaleOffset = 1.568;
        this.eyeLevelOffset = 3.0 * 1.568;
        this.capsuleOffset = 1.0 * 1.568;
        this.camera.position.set(0, this.playerY, 0);

        // Lightweight proxy Object3D for AI targeting and multiplayer state scraping
        this.capsule = new THREE.Object3D();
        this.scene.add(this.capsule);

        // 3D Humanoid Body Subsystem (Rapier KCC, Skeleton, Procedural Animator, Foot IK, Ragdoll)
        if (this.rapierWorld) {
            this.body = new PlayerBody(RAPIER, this.rapierWorld, this.scene, this.camera, this, {
                position: { x: 0, y: this.playerY, z: 0 },
                yaw: Math.PI,
                onFootstep: (isLeftFoot, isSprinting, footWorldPos = null, hasContactEffect = false) => {
                    const phys = this.body?.physics;
                    const speedNorm = phys?.speedNorm ?? 0.5;
                    const pos = footWorldPos || phys?.position || null;
                    const water = phys && window.gameEngine?.arena?.step(pos, phys.velocity, false, hasContactEffect);
                    const surface = water ? 'water' : 'grass';
                    if (eventBus.hasListeners(GameEvents.PLAYER_FOOTSTEP)) {
                        eventBus.emit(GameEvents.PLAYER_FOOTSTEP, surface, speedNorm, isLeftFoot, pos, isSprinting);
                    } else if (window.audioManager && typeof window.audioManager.playFootstep === 'function') {
                        window.audioManager.playFootstep(surface, speedNorm, isLeftFoot, pos, isSprinting);
                    }
                    // Stops, pivots and recovery poses stage their own contact.
                    if (!water && isSprinting && footWorldPos && phys && !hasContactEffect) {
                        const { x, z } = phys.velocity;
                        const speed = Math.hypot(x, z) || 1;
                        this.body.kickUpDust(footWorldPos, -x / speed, -z / speed, Math.min(0.36, 0.20 + speed * 0.003));
                    }
                },
                onJump: (speedNorm) => {
                    if (this.posture) this.posture.recordJump();
                    if (eventBus.hasListeners(GameEvents.PLAYER_JUMP)) {
                        eventBus.emit(GameEvents.PLAYER_JUMP, speedNorm);
                    } else if (window.audioManager && typeof window.audioManager.playJump === 'function') {
                        window.audioManager.playJump(speedNorm);
                    }
                },
                onWallKickCheck: () => this.staminaEnabled === false || (!this.isStaminaExhausted && this.stamina >= STAMINA_CONFIG.wallKickCost),
                onWallKick: (wallNormal) => {
                    this.consumeStamina(STAMINA_CONFIG.wallKickCost, true);
                    const phys = this.body?.physics;
                    if (phys && typeof this.body.playActionPose === 'function') {
                        // Character Left (+X) is (cos(yaw), -sin(yaw)).
                        // If wallNormal points toward +Left (leftDot > 0), the wall was on our Right (+1) -> Right boot kicks off.
                        // If wallNormal points toward -Left (leftDot < 0), the wall was on our Left (-1) -> Left boot kicks off.
                        let wallSide = 1;
                        if (wallNormal) {
                            const leftDot = (wallNormal.x || 0) * Math.cos(phys.yaw) - (wallNormal.z || 0) * Math.sin(phys.yaw);
                            wallSide = leftDot >= 0 ? 1 : -1;
                        }
                        this.body.playActionPose('wall_kick', 1.0, wallSide);
                    }
                    if (typeof window !== 'undefined' && window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
                        if (phys) {
                            const p = phys.position;
                            _scratchActionParticles.position.x = p.x;
                            _scratchActionParticles.position.y = p.y + 1.5;
                            _scratchActionParticles.position.z = p.z;
                            _scratchActionParticles.direction.x = wallNormal ? wallNormal.x : 0;
                            _scratchActionParticles.direction.y = 0.65;
                            _scratchActionParticles.direction.z = wallNormal ? wallNormal.z : 1;
                            _scratchActionParticles.forward.x = Math.sin(phys.yaw);
                            _scratchActionParticles.forward.y = 0;
                            _scratchActionParticles.forward.z = Math.cos(phys.yaw);
                            _scratchActionParticles.cameraPosition = this.cameraSystem?.mode === 'FIRST_PERSON' ? this.camera.position : null;
                            _scratchActionParticles.power = 1.35;
                            window.particleIntegration.fire('dashJump', _scratchActionParticles);
                        }
                    }
                },
                onLand: (impactSpeed, _slideFactor, _slideTimer, impactNormArg, fallHeightArg, horizontalSpeed = 0, willRagdoll = false) => {
                    const slash = this.slashAbility;
                    const anim3P = this.body?.animator;
                    const isSlashingOnLand = Boolean(
                        (slash && (slash._strokeActive || slash._procIsCutting || (slash.macroPlayer && slash.macroPlayer.isSwinging))) ||
                        (anim3P && anim3P.tpIsCutting)
                    );
                    const normImpact = (typeof impactNormArg === 'number')
                        ? impactNormArg
                        : Math.min(1.5, Math.max(0, (impactSpeed - 4.0) / 36.0));
                    const fallHeight = (typeof fallHeightArg === 'number') ? fallHeightArg : 0;

                    if (isSlashingOnLand && this.body && this.body.physics) {
                        // Landing follow-through cancel: carry forward momentum into a smooth low-friction slide
                        this.body.physics.triggerFollowThroughSlide(0.45, 0.36);
                    }
                    const physics = this.body.physics;
                    const opts = this._landing;
                    opts.position = physics.position;
                    opts.hard = normImpact >= 0.72;
                    opts.fallHeight = fallHeight;
                    opts.impactSpeed = impactSpeed;
                    opts.horizontalSpeed = horizontalSpeed;
                    opts.braced = physics.isGroundGripping || physics.lastBreakFallSaved;
                    opts.plunge = physics.isPlungeAttacking;
                    // Grips and rolls already applied their own balance recovery.
                    // Only an unprotected landing can trip the player here.
                    if (!opts.braced && !willRagdoll && !opts.plunge && normImpact > 0) {
                        this.posture?.recordLanding(normImpact);
                    }

                    // Leave the centre of the frame clear for the compression
                    // and terrain fracture. Grips and plunges own their bursts.
                    if (!opts.braced && !opts.plunge && !willRagdoll && !this.body.ragdollSystem.active &&
                        (normImpact >= 0.25 || (isSlashingOnLand && impactSpeed > 4))) {
                        const power = isSlashingOnLand ? 0.75 + normImpact : normImpact * 1.45;
                        this.body.kickUpDust(physics.position, 0, 0, power);
                    }

                    const audioIntensity = Math.min(1.0, normImpact * 0.85);
                    if (eventBus.hasListeners(GameEvents.PLAYER_LAND)) {
                        eventBus.emit(GameEvents.PLAYER_LAND, normImpact, opts);
                    } else if (window.audioManager && typeof window.audioManager.playLanding === 'function') {
                        window.audioManager.playLanding(audioIntensity, opts);
                    }
                }
            });
            this.body.actionCoordinator = this.actionCoordinator;
            this.cameraSystem = new CameraSystem(this.camera, this.scene, this, this.body);
        }

        // Weapons and Skills Subsystems (Decoupled Architecture)
        this.weapons = new WeaponManager(this);
        this.skills = new SkillManager(this);
        // Zanshin / Calm Mind Balance Posture Prototype (toggleable & modular)
        this.posture = new PostureSystem(this);

        // Setup centralized InputController
        this.input = new InputController(this, this.camera, domElement);
        this.controls = this.input.controls;
        this.keys = this.input.keys;
        this._baseLookQuat = this.input._baseLookQuat;
        this.mobileControls = new MobileControls(this);
        this.setCombatMode('SWORD');

        // Initial HUD synchronization
        if (window.playerHud) {
            if (typeof window.playerHud.setHealth === 'function') {
                window.playerHud.setHealth(this.health, this.maxHealth);
            }
            if (typeof window.playerHud.setStamina === 'function') {
                window.playerHud.setStamina(this.stamina);
            }
            const mobSkill = this.activeMobilitySkill || this.teleportAbility;
            if (typeof window.playerHud.setTeleportCharges === 'function' && mobSkill) {
                window.playerHud.setTeleportCharges(mobSkill.charges, mobSkill.maxCharges);
            }
            if (typeof window.playerHud.setWeaponMode === 'function') {
                window.playerHud.setWeaponMode('KATANA');
            }
        }

        // Optional GUI tuning
    }

    get slashAbility() {
        return this.weapons?.getWeapon('katana') ?? null;
    }

    get sprintAbility() {
        return this.skills ? this.skills.getSkill('sprint') : null;
    }

    get teleportAbility() {
        return this.skills ? this.skills.getSkill('teleport') : null;
    }

    get airborneSkill() {
        return this.skills ? this.skills.getSkill('airborne') : null;
    }

    get activeMobilitySkill() {
        return this.skills ? this.skills.getActiveMobilitySkill() : (this.teleportAbility || this.airborneSkill);
    }

    get launchAbility() {
        return this.skills ? this.skills.getSkill('launch') : null;
    }

    get combatMode() {
        return this.weapons ? this.weapons.combatMode : 'SWORD';
    }

    set combatMode(val) {
        this.weapons?.setCombatMode(val);
    }

    get onGround() {
        return !!this.canJump;
    }

    get isGrounded() {
        return !!this.canJump;
    }

    takeDamage(amount, kind = 'melee') {
        if (this.health <= 0 || this.isDead) return;
        this.weapons?.bow?.cancel();
        this.actionCoordinator?.dodge?.cancel(this);
        this.weapons?.unarmed?.interrupt(105);
        this.weapons?.scythe?.interrupt(105);
        this.health = Math.max(0, this.health - amount);

        if (eventBus.hasListeners(GameEvents.PLAYER_DAMAGE)) {
            eventBus.emit(GameEvents.PLAYER_DAMAGE, this.health, this.maxHealth, amount);
        } else if (window.playerHud && typeof window.playerHud.setHealth === 'function') {
            window.playerHud.setHealth(this.health, this.maxHealth);
        }

        // Solo / Training mode KO handling: trigger ragdoll & automatic respawn
        const isMultiplayer = Boolean(typeof window !== 'undefined' && window.multiplayerConfig && window.multiplayerConfig.enabled);
        if (this.health <= 0 && !isMultiplayer) {
            this.isDead = true;
            this.externalControl = false;
            if (this.body && typeof this.body.ragdoll === 'function') {
                this.body.ragdoll(this._targetVelocity.set(0, 6.5, 0));
            }
            if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.showToast === 'function') {
                window.playerHud.showToast('STANCE BROKEN — RESPAWNING...');
            }
            if (this._respawnTimeout) clearTimeout(this._respawnTimeout);
            this._respawnTimeout = setTimeout(() => {
                this._respawnTimeout = null;
                this.revive();
            }, 2200);
        }
    }

    revive() {
        this.weapons?.bow?.reset();
        this.weapons?.unarmed?.reset();
        this.weapons?.scythe?.reset();
        const wasExhausted = this.isStaminaExhausted;
        this.isDead = false;
        this.externalControl = false;
        this.health = this.maxHealth;
        this.posture?.reset(true);
        this.stamina = this.maxStamina;
        this.isStaminaExhausted = false;
        this.staminaRegenDelayTimer = 0;
        this._lastEmittedStamina = -1;
        this._lastEmittedExhausted = false;
        this._lastEmittedRegen = false;

        if (wasExhausted) {
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }

        const respawnY = (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number')
            ? window.spawnGroundY
            : -10.74;
        if (this.actionCoordinator) {
            this.actionCoordinator.cancelConflictingActions('hard_interrupt');
        }
        if (this.body) {
            this.body.teleport(0, respawnY + 0.1, 0);
        }
        this.velocity.set(0, 0, 0);
        this.playerY = respawnY + 0.1;
        this.canJump = true;
        if (this.cameraSystem) this.cameraSystem.snap();

        if (eventBus.hasListeners(GameEvents.PLAYER_HEAL)) {
            eventBus.emit(GameEvents.PLAYER_HEAL, this.health, this.maxHealth, this.maxHealth);
        } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setHealth === 'function') {
            window.playerHud.setHealth(this.health, this.maxHealth);
        }
        if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
            eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, false, false);
        } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setStamina === 'function') {
            window.playerHud.setStamina(this.stamina, false, false);
        }
    }

    heal(amount) {
        if (this.health <= 0 || this.isDead) return;
        this.health = Math.min(this.maxHealth, this.health + amount);

        if (eventBus.hasListeners(GameEvents.PLAYER_HEAL)) {
            eventBus.emit(GameEvents.PLAYER_HEAL, this.health, this.maxHealth, amount);
        } else if (window.playerHud && typeof window.playerHud.setHealth === 'function') {
            window.playerHud.setHealth(this.health, this.maxHealth);
        }
    }

    /**
     * Consumes stamina for either discrete bursts (jumps, slashes, leaps, wall-kicks)
     * or smooth continuous drains (sprinting, leap charging).
     * @param {number} amount
     * @param {boolean} [isBurst=true] - Pass false for per-frame continuous drains
     */
    consumeStamina(amount, isBurst = true) {
        if (this.staminaEnabled === false || amount <= 0) return;
        this._staminaDrainedThisFrame = true;
        const wasExhausted = this.isStaminaExhausted;
        this.stamina = Math.max(0, this.stamina - amount);

        let justExhausted = false;
        if (this.stamina <= 0) {
            this.stamina = 0;
            if (!wasExhausted) {
                this.isStaminaExhausted = true;
                justExhausted = true;
                if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                    eventBus.emit(GameEvents.STAMINA_EXHAUSTED, true);
                } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                    window.audioManager.setStaminaExhausted(true);
                }
            }
            if (this.sprintAbility) {
                this.sprintAbility.isSprinting = false;
            }
            this.staminaRegenDelayTimer = STAMINA_CONFIG.regenDelayExhausted;
        } else {
            const targetDelay = this.isStaminaExhausted
                ? STAMINA_CONFIG.regenDelayExhausted
                : STAMINA_CONFIG.regenDelayNormal;
            if (this.staminaRegenDelayTimer < targetDelay) {
                this.staminaRegenDelayTimer = targetDelay;
            }
        }

        // Only emit immediate burst events on discrete spends or newly triggered exhaustion.
        // Continuous per-frame drains flow cleanly through Player.update() without 60Hz burst-timer spam.
        if (isBurst || justExhausted) {
            this._lastEmittedStamina = this.stamina;
            this._lastEmittedExhausted = this.isStaminaExhausted;
            this._lastEmittedDraining = !isBurst;
            if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
                eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, true, this.isStaminaExhausted, !isBurst);
            } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setStamina === 'function') {
                window.playerHud.setStamina(this.stamina, true /* isBurst */, this.isStaminaExhausted, !isBurst);
            }
        }
    }

    /**
     * Restores stamina (e.g., high-skill Sword Clash momentum refund) and clears exhaustion if threshold reached.
     * @param {number} amount
     * @param {boolean} [isRefund=true]
     */
    restoreStamina(amount, isRefund = true) {
        if (amount <= 0) return;
        const prev = this.stamina;
        this.stamina = Math.min(this.maxStamina, this.stamina + amount);
        this.staminaRegenDelayTimer = 0;

        if (this.isStaminaExhausted && this.stamina >= STAMINA_CONFIG.exhaustionRecoveryThreshold) {
            this.isStaminaExhausted = false;
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }

        if (this.stamina > prev || isRefund) {
            this._lastEmittedStamina = this.stamina;
            this._lastEmittedExhausted = this.isStaminaExhausted;
            this._lastEmittedDraining = false;
            if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
                eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, false, this.isStaminaExhausted, false);
            } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setStamina === 'function') {
                window.playerHud.setStamina(this.stamina, false, this.isStaminaExhausted, false);
            }
            if (isRefund) {
                if (eventBus.hasListeners(GameEvents.STAMINA_REFUND)) {
                    eventBus.emit(GameEvents.STAMINA_REFUND, amount, this.stamina);
                } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.triggerStaminaRefund === 'function') {
                    window.playerHud.triggerStaminaRefund(amount);
                }
            }
        }
    }

    /**
     * Rate-limited Zero-GC feedback when the player attempts an exertion action while exhausted or low on stamina.
     */
    notifyStaminaDenied() {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - this._lastStaminaDeniedTime < 280) return;
        this._lastStaminaDeniedTime = now;

        if (eventBus.hasListeners(GameEvents.STAMINA_DENIED)) {
            eventBus.emit(GameEvents.STAMINA_DENIED, this.stamina, this.isStaminaExhausted);
        } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.triggerStaminaDenied === 'function') {
            window.playerHud.triggerStaminaDenied();
        }
    }

    setCombatMode(mode) {
        if (this.weapons) {
            this.weapons.setCombatMode(mode);
        }
    }

    get isControlActive() {
        return this.input ? this.input.isControlActive : false;
    }

    get isWeaponWheelOpen() {
        return this.input ? this.input.isWeaponWheelOpen : false;
    }

    set isWeaponWheelOpen(val) {
        if (this.input) this.input.isWeaponWheelOpen = val;
    }

    get wheelUI() {
        return this.input ? this.input.wheelUI : null;
    }

    get wheelSword() {
        return this.input ? this.input.wheelSword : null;
    }

    get _isAttackDown() {
        return this.input ? this.input.isAttackDown : false;
    }

    set _isAttackDown(val) {
        if (this.input) this.input.isAttackDown = val;
    }

    get _isLmbDown() {
        return this.input ? this.input.isLmbDown : false;
    }

    set _isLmbDown(val) {
        if (this.input) this.input.isLmbDown = val;
    }

    get _jumpTriggered() {
        return this.input ? this.input.jumpTriggered : false;
    }

    set _jumpTriggered(val) {
        if (this.input) this.input.jumpTriggered = val;
    }

    applyMobileLook(dx, dy, isSwordSlash = false) {
        if (this.input) this.input.applyMobileLook(dx, dy, isSwordSlash);
    }

    triggerMobileJumpDown() {
        if (this.input) this.input.triggerMobileJumpDown();
    }

    triggerMobileJumpUp() {
        if (this.input) this.input.triggerMobileJumpUp();
    }

    lock() {
        if (this.input) this.input.lock();
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        if (this.isStaminaExhausted) {
            this.isStaminaExhausted = false;
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }
        if (this._respawnTimeout) {
            clearTimeout(this._respawnTimeout);
            this._respawnTimeout = null;
        }
        if (this.comboTimeout) {
            clearTimeout(this.comboTimeout);
            this.comboTimeout = null;
        }
        if (this.input) {
            this.input.dispose();
            this.input = null;
        }
        if (this.mobileControls) {
            this.mobileControls.dispose();
            this.mobileControls = null;
        }
        this.controls = null;
        if (this.playerFolder) this.playerFolder.destroy();
        if (this.capsule) {
            if (this.capsule.parent) this.capsule.parent.remove(this.capsule);
            else this.scene.remove(this.capsule);
            this.capsule = null;
        }
        if (this.weapons && typeof this.weapons.dispose === 'function') {
            this.weapons.dispose();
            this.weapons = null;
        }
        if (this.skills && typeof this.skills.dispose === 'function') {
            this.skills.dispose();
            this.skills = null;
        }
        if (this.posture && typeof this.posture.dispose === 'function') {
            this.posture.dispose();
            this.posture = null;
        }
        this._baseLookQuat = null;
        this._tempEuler = null;
        if (this.body && typeof this.body.dispose === 'function') {
            this.body.dispose();
            this.body = null;
        }
        if (this.cameraSystem && typeof this.cameraSystem.dispose === 'function') {
            this.cameraSystem.dispose();
        }
        this.cameraSystem = null;
        this.collidables = [];
        this.grabbables = [];
    }

    update(deltaTime = 0.016, realDt = deltaTime) {
        if (this.mobileControls) {
            this.mobileControls.refreshActivationState();
            if (this.mobileControls.visible && window.playerHud && !window.playerHud.isVisible) {
                window.playerHud.setVisible(true);
            }
        }

        // Active 3D Humanoid Body Locomotion & Physics Integration
        if (!this.body) return;

        // Active ragdoll early recovery trigger from user input (Space / Movement) — never while dead
        if (!this.isDead && this.body.ragdollSystem && this.body.ragdollSystem.active) {
            const hasInput = (this.keys && (this.keys.space || this.keys.w || this.keys.a || this.keys.s || this.keys.d)) || this._jumpTriggered;
            if (hasInput && this.body.ragdollSystem.ragTime > 0.6) {
                this.body.ragdollSystem.triggerRecovery();
            }
        }

        // Flush frame-synchronized action queue & enforce priority/lockout rules BEFORE physics & animation step
        if (this.actionCoordinator) {
            this.actionCoordinator.flushQueuedActions(deltaTime);
        }

        const moveInput = this.input ? this.input.getMovement() : _IDLE_MOVEMENT;
        const inLaunchBlockPause = Boolean(this.launchAbility && this.launchAbility.isSpringPausing);
        if (inLaunchBlockPause) {
            // Hold runner locked crisply in the starting-block pause stance (~80–112ms) without sprint input fighting brake
            this._bodyInput.x = 0;
            this._bodyInput.z = 0;
            this._bodyInput.jump = false;
            this._bodyInput.sprint = false;
            this._bodyInput.crouch = false;
        } else {
            this._bodyInput.x = moveInput.right;
            this._bodyInput.z = moveInput.forward;
            this._bodyInput.jump = moveInput.jump;
            this._bodyInput.sprint = moveInput.sprint;
            this._bodyInput.crouch = moveInput.crouch;
        }
        this._tempEuler.setFromQuaternion(this._baseLookQuat || this.camera.quaternion, 'YXZ');
        const camYaw = this._tempEuler.y;
        const camPitch = this._tempEuler.x;
        this.actionCoordinator?.dodge?.prepare(this, this._bodyInput, camYaw, deltaTime);
        this.slashAbility?.updateGuard?.();
        this.slashAbility?.bind?.update(deltaTime, this._bodyInput);
        this.weapons?.bow?.prepare(deltaTime, this._bodyInput);
        this.weapons?.unarmed?.prepare(deltaTime, this._bodyInput);
        this.weapons?.scythe?.prepare(deltaTime, this._bodyInput, camPitch);
        const moveForward = this._bodyInput.z;

        // Step humanoid physics, animator & foot IK
        this.body.update(deltaTime, this._bodyInput, camYaw, camPitch);
        this.actionCoordinator?.dodge?.checkPass(this);

        // Step Zanshin Posture Prototype (input cadence, jitter/balance wobble & calm mind recovery)
        if (this.posture) {
            this.posture.update(deltaTime, this._bodyInput, this.body.physics, camYaw, this.body.animator);
        }

        // Synchronize physics values
        this.velocity.copy(this.body.physics.velocity);
        this.playerY = this.body.physics.position.y;
        this.canJump = this.body.physics.grounded;

        // Fall into the void respawn safety
        if (this.playerY < -50) {
            const respawnY = (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number')
                ? window.spawnGroundY
                : -10.74;
            this.body.teleport(0, respawnY + 0.1, 0);
            this.velocity.set(0, 0, 0);
            this.playerY = respawnY + 0.1;
            this.canJump = true;
            if (this.cameraSystem) this.cameraSystem.snap();
        }

        // Update proxy capsule position for AI targeting and networking
        this.capsule.position.set(
            this.body.physics.position.x,
            this.body.physics.position.y + this.capsuleOffset,
            this.body.physics.position.z
        );

        // Update Skills (Sprint, Teleport, Launch & stamina coordination)
        const hasFreeHeadingMove = Boolean(
            this.body.physics.freeHeadingMode &&
            (moveForward * moveForward + moveInput.right * moveInput.right) > 0.02
        );
        const isMoving = this.body.physics.isMoving && (hasFreeHeadingMove || moveForward > 0);
        if (this.skills) {
            this.skills.update(deltaTime, isMoving, hasFreeHeadingMove ? 1 : moveForward);
        }

        // Context-aware stamina recovery (pauses during active exertion: sprint, leap charge, voluntary slide, or active cut)
        if (this.staminaEnabled === false) {
            this.stamina = this.maxStamina;
            this.isStaminaExhausted = false;
            this.staminaRegenDelayTimer = 0;
            this._staminaDrainedThisFrame = false;
        }
        const physRef = this.body ? this.body.physics : null;
        const animRef = this.body ? this.body.animator : null;
        const isChargingLeap = Boolean(this.launchAbility && (this.launchAbility.isCharging || this.launchAbility.isSpringPausing));
        const isActivelySprinting = Boolean((this.sprintAbility && this.sprintAbility.isActuallySprinting) || (this._bodyInput.sprint && isMoving && !this.isStaminaExhausted));
        const isVoluntarySliding = Boolean(physRef && physRef.isVoluntarySlide);
        const isMidCut = Boolean(animRef && animRef.tpIsCutting);
        const isDrainingStamina = this._staminaDrainedThisFrame || isActivelySprinting || isChargingLeap;
        const isRegenPaused = isDrainingStamina || isVoluntarySliding || isMidCut;
        this._staminaDrainedThisFrame = false;

        if (!isRegenPaused) {
            if (this.staminaRegenDelayTimer > 0) {
                this.staminaRegenDelayTimer = Math.max(0, this.staminaRegenDelayTimer - deltaTime);
            } else if (this.stamina < this.maxStamina) {
                let regenRate = STAMINA_CONFIG.regenRateIdle;
                if (physRef && !physRef.grounded) {
                    regenRate = STAMINA_CONFIG.regenRateAir;
                } else if (isMoving || (physRef && physRef.isMoving)) {
                    regenRate = STAMINA_CONFIG.regenRateWalk;
                }
                this.stamina = Math.min(this.maxStamina, this.stamina + regenRate * deltaTime);
            }
        }

        // Unlock exhaustion once stamina crosses the recovery threshold (30%)
        if (this.isStaminaExhausted && this.stamina >= STAMINA_CONFIG.exhaustionRecoveryThreshold) {
            this.isStaminaExhausted = false;
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }

        // Only emit STAMINA_CHANGE / touch HUD DOM when stamina, exhaustion, or drain state actually changed
        if (
            Math.abs(this.stamina - this._lastEmittedStamina) >= 0.2 ||
            this.isStaminaExhausted !== this._lastEmittedExhausted ||
            isDrainingStamina !== this._lastEmittedDraining
        ) {
            this._lastEmittedStamina = this.stamina;
            this._lastEmittedExhausted = this.isStaminaExhausted;
            this._lastEmittedDraining = isDrainingStamina;
            if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
                eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, false, this.isStaminaExhausted, isDrainingStamina);
            } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setStamina === 'function') {
                window.playerHud.setStamina(this.stamina, false, this.isStaminaExhausted, isDrainingStamina);
            }
        }

        // Update Weapons (Sword / Katana kinematics, hit detection, trails)
        if (this.weapons) {
            this.weapons.update(deltaTime);
        }

        if (this.actionCoordinator) {
            this.actionCoordinator.refreshState();
        }

        // Update Camera System
        if (this.cameraSystem) {
            this.cameraSystem.update(deltaTime, camYaw, camPitch, this.collidables, realDt);
        }

        this.weapons?.bow?.afterCamera(deltaTime);

        // Update Movement Audio & Boundary Proximity Audio (Zero-GC)
        if (window.audioManager) {
            const phys = this.body?.physics;
            if (phys) {
                if (typeof window.audioManager.updateMovementAudio === 'function') {
                    let airSpeedNorm = 0;
                    let lateralPan = 0;
                    if (!phys.grounded || phys.isSliding) {
                        const pv = phys.velocity;
                        if (!phys.grounded) {
                            const spd3D = Math.hypot(pv.x, pv.y, pv.z);
                            airSpeedNorm = Math.min(1.4, spd3D / 48.0);
                        }
                        const rightX = Math.cos(camYaw);
                        const rightZ = -Math.sin(camYaw);
                        const latVel = pv.x * rightX + pv.z * rightZ;
                        lateralPan = Math.max(-1.0, Math.min(1.0, latVel / 22.0));
                    }
                    window.audioManager.updateMovementAudio(phys.speedNorm, phys.isSprinting, deltaTime, airSpeedNorm, lateralPan);
                }
                const mapLimit = window.envParams?.mapLimit ?? phys.mapLimit ?? 98;
                const posX = phys.position.x;
                const posZ = phys.position.z;
                const distBorderX = mapLimit - Math.abs(posX);
                const distBorderZ = mapLimit - Math.abs(posZ);
                const bank = window.gameEngine?.arena?.bankProximity?.(posX, posZ, camYaw);
                const minDist = bank?.distance ?? Math.min(distBorderX, distBorderZ);
                const warningDist = 14.0;
                if (minDist < warningDist) {
                    const proximity = 1.0 - (Math.max(0, minDist) / warningDist);
                    const panX = bank?.pan ?? (distBorderX < distBorderZ ? (posX > 0 ? 1 : -1) : 0);
                    if (eventBus.hasListeners(GameEvents.BOUNDARY_PULSE)) {
                        eventBus.emit(GameEvents.BOUNDARY_PULSE, proximity, panX);
                    } else if (typeof window.audioManager.updateBoundaryPulse === 'function') {
                        window.audioManager.updateBoundaryPulse(proximity, panX);
                    }
                } else {
                    if (eventBus.hasListeners(GameEvents.BOUNDARY_PULSE)) {
                        eventBus.emit(GameEvents.BOUNDARY_PULSE, 0, 0);
                    } else if (typeof window.audioManager.updateBoundaryPulse === 'function') {
                        window.audioManager.updateBoundaryPulse(0, 0);
                    }
                }
            }
        }
    }


    /**
     * Applies an authoritative multiplayer hit to the local player (health update, knockback,
     * PvP impact frames / KO slow-mo, camera shudder, bass drop & spatial melee SFX).
     */
    applyAuthoritativeHit(damage, hitPos, dir, authoritativeHp, isKO = false, isHeavy = false, slashDir = null, strike = '', impact = null) {
        this.weapons?.bow?.cancel();
        this.actionCoordinator?.dodge?.cancel(this);
        this.weapons?.unarmed?.interrupt(strike ? (isHeavy ? 185 : 88) : 105);
        this.weapons?.scythe?.interrupt(strike ? (isHeavy ? 185 : 88) : 105);
        if (impact?.broken) {
            this.slashAbility?.onGuardEnd?.();
            this.actionCoordinator?.clearQueuedAttack?.();
        }
        if (typeof authoritativeHp === 'number') {
            this.health = Math.max(0, Math.min(this.maxHealth, authoritativeHp));
        } else {
            this.health = Math.max(0, this.health - (Number(damage) || 25));
        }
        const lethal = Boolean(isKO || this.health <= 0);
        const dmgVal = Number(damage) || 25;

        if (eventBus.hasListeners(GameEvents.PLAYER_DAMAGE)) {
            eventBus.emit(GameEvents.PLAYER_DAMAGE, this.health, this.maxHealth, dmgVal);
        } else if (window.playerHud && typeof window.playerHud.setHealth === 'function') {
            window.playerHud.setHealth(this.health, this.maxHealth);
        }

        if (lethal) {
            this.isDead = true;
            this.externalControl = false;
            if (this.actionCoordinator) {
                this.actionCoordinator.cancelConflictingActions('hard_interrupt');
            }
        }

        let sideSign = 1;
        if (dir) {
            this.velocity.x += (Number(dir.x) || 0) * 0.45;
            this.velocity.y += Math.max(0.12, (Number(dir.y) || 0.18) * 0.35);
            this.velocity.z += (Number(dir.z) || 0) * 0.45;
            sideSign = (Number(dir.x) || 0) >= 0 ? 1 : -1;

            if (this.body) {
                // Keep short links in reach. Only running openers and
                // finishers carry the defender off the ground.
                const move = getStrike(strike);
                const launch = move?.knockback || move?.launch;
                const finish = isHeavy && !move?.next;
                const push = lethal ? 18 : impact ? impact.push : launch ? launch.push : strike ? (finish ? 14 : isHeavy ? 5.2 : 3.7) : 12;
                const lift = impact && !lethal ? impact.lift : strike && !lethal ? (launch ? launch.lift : finish ? 6.4 : 0) : Math.max(lethal ? 7.5 : 4, (Number(dir.y) || 0.18) * 10);
                const v = this.body.physics?.velocity;
                if ((launch || impact) && !lethal && v) {
                    // Absorb a head-on sprint before the blow. Preserve
                    // lateral movement and avoid stacking launches.
                    const horizontal = dir.x * dir.x + dir.z * dir.z;
                    const closing = (v.x * dir.x + v.z * dir.z) / Math.max(0.001, horizontal);
                    v.x -= dir.x * closing;
                    v.z -= dir.z * closing;
                    if (launch || impact?.thrown) v.y = 0;
                }
                const imp = this._targetVelocity.set((Number(dir.x) || 0) * push, lift, (Number(dir.z) || 0) * push);
                if (lethal || dmgVal >= 50) {
                    this.body.ragdoll(imp);
                } else {
                    this.body.hit(imp);
                    if (impact) this.body.physics?.carryImpact?.(imp, impact.thrown);
                    // Keep the backstep from being read as a 180° turn to run away.
                    if (strike || impact) this.body.physics?.alignToAim?.(isHeavy ? 0.52 : 0.24);
                    const anim = this.body.animator;
                    sideSign = anim?.dynamics?.flow?.receive(anim, this.body.physics?.yaw || 0, dir, slashDir, isHeavy, strike) ?? sideSign;
                    if (this.posture) {
                        this.posture.recordDamageTaken(dmgVal, Boolean(isHeavy), sideSign);
                    }
                }
            }
        } else if (lethal && this.body && typeof this.body.ragdoll === 'function') {
            this.body.ragdoll(this._targetVelocity.set(0, 7.5, 0));
        }

        // Both sides of an unarmed hit use the same contact effects in NetworkManager.
        if (strike) return;
        if (this.cameraSystem) {
            if (typeof this.cameraSystem.triggerImpactShake === 'function') {
                this.cameraSystem.triggerImpactShake(lethal ? 1.35 : (isHeavy ? 1.0 : 0.72), sideSign, lethal, slashDir?.y || 0, slashDir || dir);
            }
            if (typeof this.cameraSystem.triggerFovPunch === 'function') {
                this.cameraSystem.triggerFovPunch(lethal ? -6.5 : -3.8, lethal ? 0.16 : 0.28);
            }
        } else if (window.visualManager && window.visualManager.triggerFovPunch) {
            window.visualManager.triggerFovPunch();
        }

        const impactPreset = lethal ? 'pvp_ko' : 'pvp_hurt';
        if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
            window.combatJuice.trigger(impactPreset, 1, hitPos, slashDir || dir);
        } else if (window.visualManager && window.visualManager.triggerTimeDilation) {
            window.visualManager.triggerTimeDilation();
        }

        const impactPos = hitPos
            ? this._rayOrigin.set(hitPos.x, hitPos.y, hitPos.z)
            : this.capsule.position;

        if (window.audioManager) {
            if (typeof window.audioManager.playMeleeImpact === 'function') {
                window.audioManager.playMeleeImpact({
                    isHeavy: Boolean(lethal || isHeavy || dmgVal >= 30),
                    position: impactPos
                });
            }
            if ((lethal || isHeavy) && typeof window.audioManager.playImpactBassDrop === 'function') {
                window.audioManager.playImpactBassDrop(lethal ? 1.35 : 0.85, lethal, impactPos);
            }
        }
    }

    /**
     * Applies a mutual Sword Clash recoil, directional steel chime, contact shockwave, and separation push-back.
     */
    applySwordClash(clashPos, oppPos, clashNormal = null, duel = true, pressure = 0) {
        const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
        if (this._lastSwordClashMs !== undefined && (nowMs - this._lastSwordClashMs) < COMBAT_CONSTANTS.CLASH_RECOVERY_MS) {
            return;
        }
        this._lastSwordClashMs = nowMs;
        this.camera.getWorldDirection(this._forward);

        // 1. Calculate physical separation push-back vector away from clash contact point
        const playerPos = (this.body && this.body.physics) ? this.body.physics.position : this.camera.position;
        let pushX = -this._forward.x;
        let pushZ = -this._forward.z;
        if (clashPos) {
            const dx = playerPos.x - (clashPos.x || 0);
            const dz = playerPos.z - (clashPos.z || 0);
            const dLen = Math.hypot(dx, dz);
            if (dLen > 0.001) {
                pushX = dx / dLen;
                pushZ = dz / dLen;
            }
        }

        // Use the state at contact. A heavy move ID can outlive the cut.
        const wasAirborne = Boolean(this.body && this.body.physics && !this.body.physics.grounded);
        const animRefClash = this.body ? this.body.animator : null;
        const isKineticHeavy = Boolean(
            animRefClash?.tpAttackActive && (
                animRefClash.tpAttackIsHeavy ||
                animRefClash.tpAttackMoveId === 'stance_draw' ||
                animRefClash.tpAttackMoveId === 'turn_l' ||
                animRefClash.tpAttackMoveId === 'turn_r' ||
                animRefClash.tpAttackMoveId === 'sprint_3'
            )
        );
        const postureClash = this.posture ? this.posture.resolveClash(wasAirborne, isKineticHeavy, pressure) : null;
        const clashPushMult = postureClash ? postureClash.pushMult : 1.0;
        const clashSparkMult = postureClash ? postureClash.sparkPowerMult : 1.0;

        const groundedDuel = duel && this.body?.physics?.grounded;
        const outcome = !groundedDuel ? null : postureClash?.brokePosture ? 'shattered' :
            pressure > 0 ? 'dominant' : pressure < 0 ? 'overpowered' : (postureClash?.outcome || 'even');
        const planted = outcome === 'even' || outcome === 'dominant';
        const guarding = !!this.slashAbility?.isGuarding;
        if (this.body && !(postureClash && postureClash.brokePosture)) {
            // Absorb the approach along the blade normal. Keep tangential
            // velocity for a sidestep, and leave vertical motion to the KCC.
            let pushSpeed = (wasAirborne ? 14.5 : 12.0) * clashPushMult;
            if (groundedDuel) {
                const v = this.body.physics.velocity;
                const approaching = v ? Math.max(0, -v.x * pushX - v.z * pushZ) : 0;
                const separation = pressure < 0 ? 11 : pressure > 0 ? 0.65 :
                    planted ? (guarding ? 0.55 : 2.8) : 8.4;
                pushSpeed = Math.min(18, approaching + separation * clashPushMult);
            }
            const imp = this._targetVelocity.set(pushX * pushSpeed, groundedDuel ? 0 : 2.5, pushZ * pushSpeed);
            this.body.hit(imp);
            if (wasAirborne && typeof this.body.physics.applyAerialClashVault === 'function') {
                this.body.physics.applyAerialClashVault(14.5);
            }
        } else if (!this.body) {
            this.velocity.x += pushX * 8.0 * clashPushMult;
            this.velocity.y = Math.max(this.velocity.y, 6.0);
            this.velocity.z += pushZ * 8.0 * clashPushMult;
        }

        // 2. Trigger physical katana viewmodel & arm deflection recoil (1P & 3P) + high-skill clash stamina refund
        if (this.slashAbility && typeof this.slashAbility.triggerClashRecoil === 'function') {
            this.slashAbility.triggerClashRecoil(clashPos, clashNormal, outcome);
        }
        this.restoreStamina(STAMINA_CONFIG.clashRefund, true);

        const is1P = Boolean(this.cameraSystem && this.cameraSystem.mode === 'FIRST_PERSON');
        const impactPos = clashPos
            ? this._rayOrigin.set(clashPos.x, clashPos.y, clashPos.z)
            : this.capsule.position;

        // Keep frequent exchanges legible. Reserve the larger burst for lost footing.
        const impactScale = planted ? (guarding ? 0.48 : 0.62) : 1.0;
        if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
            window.combatJuice.trigger(is1P ? 'pvp_clash_1p' : 'pvp_clash', impactScale, impactPos);
        } else if (this.cameraSystem && typeof this.cameraSystem.triggerFovPunch === 'function') {
            this.cameraSystem.triggerFovPunch((is1P ? -7.2 : -5.0) * impactScale, 0.32);
        } else if (window.visualManager && window.visualManager.triggerFovPunch) {
            window.visualManager.triggerFovPunch();
        }
        if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
            window.audioManager.playImpactBassDrop((is1P ? 1.25 : 0.98) * impactScale, false, impactPos);
        }

        // 4. Use one contact burst. Sprite particles are the fallback for the physical renderer.
        const side = this.slashAbility?._clashResponse?.side || 1;
        const skim = planted ? side * 0.85 : 0;
        _scratchSparkDir.set(pushX + pushZ * skim, 0.35, pushZ - pushX * skim).normalize();
        if (window.physicalSparks && !window.physicalSparks.disposed && typeof window.physicalSparks.clash === 'function') {
            window.physicalSparks.clash(impactPos, _scratchSparkDir, (is1P ? 1.38 : 1.05) * clashSparkMult * impactScale, playerPos.y);
        } else if (window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
            _scratchClashParticleOpts.position = impactPos;
            _scratchClashParticleOpts.power = (is1P ? 1.65 : 1.30) * impactScale;
            window.particleIntegration.fire('swordSpark', _scratchClashParticleOpts);
        }

        // 5. Camera Clash Recoil + Multi-Layer Katana Steel Clash Audio (1P boosted & close-fielded)
        const clashIntensity = (is1P ? 1.25 : 1.0) * Math.sqrt(impactScale);
        const clashOpts = is1P ? _CLASH_OPTS_1P : _CLASH_OPTS_3P;
        if (eventBus.hasListeners(GameEvents.SWORD_CLASH)) {
            eventBus.emit(GameEvents.SWORD_CLASH, clashIntensity, impactPos, clashOpts);
        } else {
            if (this.cameraSystem && typeof this.cameraSystem.triggerClashRecoil === 'function') {
                this.cameraSystem.triggerClashRecoil(clashIntensity, impactPos);
            }
            if (window.audioManager && typeof window.audioManager.playSwordClash === 'function') {
                window.audioManager.playSwordClash(clashIntensity, impactPos, clashOpts);
            } else if (window.audioManager && typeof window.audioManager.playMeleeImpact === 'function') {
                window.audioManager.playMeleeImpact({
                    isHeavy: true,
                    position: impactPos
                });
            }
        }
    }
}
