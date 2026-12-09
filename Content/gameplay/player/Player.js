import * as THREE from 'three';
import { InputController } from './input/InputController.js';
import { WeaponManager } from './weapons/WeaponManager.js';
import { SkillManager } from './skills/SkillManager.js';
import { MobileControls } from '../../ui/hud/MobileControls.js?v=3';
import { PlayerBody } from './body/PlayerBody.js';
import { CameraSystem } from './body/CameraSystem.js';
import { ActionCoordinator } from './body/ActionCoordinator.js';
import { eventBus } from '../../engine/events/GameEventBus.js';
import { GameEvents } from '../../engine/events/GameEvents.js';
import RAPIER from '@dimforge/rapier3d-compat';

const _IDLE_MOVEMENT = Object.freeze({ forward: 0, right: 0, jump: false, sprint: false, crouch: false });
const _scratchSparkDir = new THREE.Vector3();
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
        this._bodyInput = { x: 0, z: 0, jump: false, sprint: false, crouch: false };
        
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
        this.stamina = 100;
        this.maxStamina = 100;
        this.staminaDrainSprint = 22;
        this.staminaRegen = 28;
        this.staminaRegenDelayTimer = 0;
        this.isStaminaExhausted = false;
        this._lastEmittedStamina = -1;
        this._lastEmittedExhausted = false;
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
                onFootstep: (isLeftFoot, isSprinting, footWorldPos = null) => {
                    const phys = this.body?.physics;
                    const speedNorm = phys?.speedNorm ?? 0.5;
                    const pos = footWorldPos || phys?.position || null;
                    if (eventBus.hasListeners(GameEvents.PLAYER_FOOTSTEP)) {
                        eventBus.emit(GameEvents.PLAYER_FOOTSTEP, 'grass', speedNorm, isLeftFoot, pos, isSprinting);
                    } else if (window.audioManager && typeof window.audioManager.playFootstep === 'function') {
                        window.audioManager.playFootstep('grass', speedNorm, isLeftFoot, pos, isSprinting);
                    }
                    // Subtle localized ground kick-up dust puff right under the planted boot during sprint strikes
                    if (
                        isSprinting && footWorldPos && phys &&
                        typeof window !== 'undefined' && window.particleIntegration && typeof window.particleIntegration.fire === 'function'
                    ) {
                        const vx = phys.velocity.x || 0;
                        const vz = phys.velocity.z || 0;
                        const hSpd = Math.hypot(vx, vz) || 1.0;
                        _scratchActionParticles.position.x = footWorldPos.x;
                        _scratchActionParticles.position.y = Math.max(phys.position.y + 0.06, footWorldPos.y - 0.16);
                        _scratchActionParticles.position.z = footWorldPos.z;
                        _scratchActionParticles.direction.x = (-vx / hSpd) * 0.65;
                        _scratchActionParticles.direction.y = 0.75;
                        _scratchActionParticles.direction.z = (-vz / hSpd) * 0.65;
                        _scratchActionParticles.forward.x = -Math.sin(phys.yaw);
                        _scratchActionParticles.forward.y = 0;
                        _scratchActionParticles.forward.z = -Math.cos(phys.yaw);
                        _scratchActionParticles.cameraPosition = this.camera.position;
                        _scratchActionParticles.power = Math.min(0.36, 0.20 + (hSpd / 46.0) * 0.14);
                        window.particleIntegration.fire('dashJump', _scratchActionParticles);
                    }
                },
                onJump: (speedNorm) => {
                    if (eventBus.hasListeners(GameEvents.PLAYER_JUMP)) {
                        eventBus.emit(GameEvents.PLAYER_JUMP, speedNorm);
                    } else if (window.audioManager && typeof window.audioManager.playJump === 'function') {
                        window.audioManager.playJump(speedNorm);
                    }
                },
                onWallKickCheck: () => !this.isStaminaExhausted && this.stamina >= 15,
                onWallKick: (wallNormal) => {
                    this.consumeStamina(15);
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
                            _scratchActionParticles.forward.x = -Math.sin(phys.yaw);
                            _scratchActionParticles.forward.y = 0;
                            _scratchActionParticles.forward.z = -Math.cos(phys.yaw);
                            _scratchActionParticles.cameraPosition = this.camera.position;
                            _scratchActionParticles.power = 1.35;
                            window.particleIntegration.fire('dashJump', _scratchActionParticles);
                        }
                    }
                },
                onLand: (impactSpeed, _slideFactor, _slideTimer, impactNormArg, fallHeightArg) => {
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

                    // Height-proportional ground contact dust burst (subtle puff on normal jump -> dramatic shockwave on high drops)
                    if (
                        (normImpact >= 0.25 || (isSlashingOnLand && impactSpeed > 4.0)) &&
                        this.body && this.body.physics &&
                        typeof window !== 'undefined' && window.particleIntegration && typeof window.particleIntegration.fire === 'function'
                    ) {
                        const p = this.body.physics.position;
                        _scratchActionParticles.position.x = p.x;
                        _scratchActionParticles.position.y = p.y + 0.12;
                        _scratchActionParticles.position.z = p.z;
                        _scratchActionParticles.direction.x = 0;
                        _scratchActionParticles.direction.y = 1;
                        _scratchActionParticles.direction.z = 0;
                        _scratchActionParticles.forward.x = -Math.sin(this.body.physics.yaw);
                        _scratchActionParticles.forward.y = 0;
                        _scratchActionParticles.forward.z = -Math.cos(this.body.physics.yaw);
                        _scratchActionParticles.cameraPosition = this.camera.position;
                        _scratchActionParticles.power = isSlashingOnLand
                            ? Math.min(2.2, 0.75 + normImpact * 1.15)
                            : Math.min(2.2, Math.max(0.32, normImpact * 1.45));
                        window.particleIntegration.fire('dashJump', _scratchActionParticles);
                    }

                    const opts = { hard: normImpact >= 0.72, fallHeight, impactSpeed };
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
        if (this.gui) {
            this.playerFolder = this.gui.addFolder('Player Settings');
            if (this.teleportAbility) {
                this.playerFolder.add(this.teleportAbility, 'distance', 1.0, 50.0, 0.5).name('Teleport Distance');
            }
            this.playerFolder.close();

            if (this.airborneSkill && typeof this.airborneSkill.setupGui === 'function') {
                this.airborneSkill.setupGui(this.gui);
            }
        }
    }

    get slashAbility() {
        return this.weapons ? this.weapons.activeWeapon : null;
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
        if (this.weapons) this.weapons.combatMode = val;
    }

    get onGround() {
        return !!this.canJump;
    }

    get isGrounded() {
        return !!this.canJump;
    }

    takeDamage(amount, kind = 'melee') {
        if (this.health <= 0 || this.isDead) return;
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
        this.isDead = false;
        this.externalControl = false;
        this.health = this.maxHealth;
        this.stamina = this.maxStamina;
        this.isStaminaExhausted = false;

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

    consumeStamina(amount) {
        if (amount <= 0) return;
        this.stamina = Math.max(0, this.stamina - amount);
        if (this.stamina <= 0) {
            this.stamina = 0;
            if (!this.isStaminaExhausted) {
                this.isStaminaExhausted = true;
                if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                    eventBus.emit(GameEvents.STAMINA_EXHAUSTED, true);
                } else if (window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                    window.audioManager.setStaminaExhausted(true);
                }
            }
            if (this.sprintAbility) {
                this.sprintAbility.isSprinting = false;
            }
        }
        this.staminaRegenDelayTimer = 0.32; // Snappy 320ms recovery breath before regen starts
        if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
            eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, true, this.isStaminaExhausted);
        } else if (window.playerHud && typeof window.playerHud.setStamina === 'function') {
            window.playerHud.setStamina(this.stamina, true /* isBurst */, this.isStaminaExhausted);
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

    update(deltaTime = 0.016) {
        if (this.mobileControls) {
            this.mobileControls.refreshActivationState();
            if (this.mobileControls.visible && window.playerHud && !window.playerHud.isVisible) {
                window.playerHud.setVisible(true);
            }
        }

        // Active 3D Humanoid Body Locomotion & Physics Integration
        if (!this.body) return;

        // Active ragdoll early recovery trigger from user input (Space / Movement)
        if (this.body.ragdollSystem && this.body.ragdollSystem.active) {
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
        const moveForward = inLaunchBlockPause ? 0 : moveInput.forward;

        // Extract baseline look yaw and pitch
        this._tempEuler.setFromQuaternion(this._baseLookQuat || this.camera.quaternion, 'YXZ');
        const camYaw = this._tempEuler.y;
        const camPitch = this._tempEuler.x;

        // Step humanoid physics, animator & foot IK
        this.body.update(deltaTime, this._bodyInput, camYaw, camPitch);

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

        // Stamina recovery when not sprinting
        if (this.isStaminaExhausted && this.stamina >= 30) {
            this.isStaminaExhausted = false;
            if (eventBus.hasListeners(GameEvents.STAMINA_EXHAUSTED)) {
                eventBus.emit(GameEvents.STAMINA_EXHAUSTED, false);
            } else if (window.audioManager && typeof window.audioManager.setStaminaExhausted === 'function') {
                window.audioManager.setStaminaExhausted(false);
            }
        }

        if (!(this._bodyInput.sprint && isMoving)) {
            if (this.staminaRegenDelayTimer > 0) {
                this.staminaRegenDelayTimer = Math.max(0, this.staminaRegenDelayTimer - deltaTime);
            } else {
                this.stamina = Math.min(this.maxStamina, this.stamina + this.staminaRegen * deltaTime);
            }
        }

        // Only emit STAMINA_CHANGE / touch HUD DOM when stamina or exhaustion actually changed (saves 60 dispatches/sec when full)
        if (Math.abs(this.stamina - this._lastEmittedStamina) >= 0.2 || this.isStaminaExhausted !== this._lastEmittedExhausted) {
            this._lastEmittedStamina = this.stamina;
            this._lastEmittedExhausted = this.isStaminaExhausted;
            if (eventBus.hasListeners(GameEvents.STAMINA_CHANGE)) {
                eventBus.emit(GameEvents.STAMINA_CHANGE, this.stamina, false, this.isStaminaExhausted);
            } else if (window.playerHud && typeof window.playerHud.setStamina === 'function') {
                window.playerHud.setStamina(this.stamina, false, this.isStaminaExhausted);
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
            this.cameraSystem.update(deltaTime, camYaw, camPitch, this.collidables);
        }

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
                const mapLimit = phys.mapLimit ?? 98;
                const posX = phys.position.x;
                const posZ = phys.position.z;
                const distBorderX = mapLimit - Math.abs(posX);
                const distBorderZ = mapLimit - Math.abs(posZ);
                const minDist = Math.min(distBorderX, distBorderZ);
                const warningDist = 14.0;
                if (minDist < warningDist) {
                    const proximity = 1.0 - (Math.max(0, minDist) / warningDist);
                    const panX = distBorderX < distBorderZ ? (posX > 0 ? 1 : -1) : 0;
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
    applyAuthoritativeHit(damage, hitPos, dir, authoritativeHp, isKO = false, isHeavy = false, slashDir = null) {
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

        let sideSign = 1;
        if (dir) {
            this.velocity.x += (Number(dir.x) || 0) * 0.45;
            this.velocity.y += Math.max(0.12, (Number(dir.y) || 0.18) * 0.35);
            this.velocity.z += (Number(dir.z) || 0) * 0.45;
            sideSign = (Number(dir.x) || 0) >= 0 ? 1 : -1;

            if (this.body) {
                const imp = this._targetVelocity.set(
                    (Number(dir.x) || 0) * (lethal ? 18.0 : 12.0),
                    Math.max(lethal ? 7.5 : 4.0, (Number(dir.y) || 0.18) * 10.0),
                    (Number(dir.z) || 0) * (lethal ? 18.0 : 12.0)
                );
                if (lethal || dmgVal >= 50) {
                    this.body.ragdoll(imp);
                } else {
                    this.body.hit(imp);
                }
            }
        }

        if (this.cameraSystem) {
            if (typeof this.cameraSystem.triggerImpactShake === 'function') {
                this.cameraSystem.triggerImpactShake(lethal ? 1.35 : (isHeavy ? 1.0 : 0.72), sideSign, lethal);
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
                    isHeavy: Boolean(lethal || isHeavy || dmgVal >= 25),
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
    applySwordClash(clashPos, oppPos) {
        const nowMs = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
        if (this._lastSwordClashMs !== undefined && (nowMs - this._lastSwordClashMs) < 240) {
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

        // Apply weighty physical push-back impulse (plus upward vault & air recovery reset when airborne)
        const wasAirborne = Boolean(this.body && this.body.physics && !this.body.physics.grounded);
        if (this.body) {
            const sepSpeed = wasAirborne ? 14.0 : 12.0;
            const imp = this._targetVelocity.set(pushX * sepSpeed, 2.5, pushZ * sepSpeed);
            this.body.hit(imp);
            if (wasAirborne && typeof this.body.physics.applyAerialClashVault === 'function') {
                this.body.physics.applyAerialClashVault(14.5);
            }
        } else {
            this.velocity.x += pushX * 8.0;
            this.velocity.y = Math.max(this.velocity.y, 6.0);
            this.velocity.z += pushZ * 8.0;
        }

        // 2. Trigger physical katana viewmodel & arm deflection recoil (1P & 3P)
        if (this.slashAbility && typeof this.slashAbility.triggerClashRecoil === 'function') {
            this.slashAbility.triggerClashRecoil(clashPos);
        }

        const impactPos = clashPos
            ? this._rayOrigin.set(clashPos.x, clashPos.y, clashPos.z)
            : this.capsule.position;

        // 3. Visual Combat Juice (2-frame anime clash strobe, slow-mo recoil, contact-centered shockwave ring, FOV punch)
        if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
            window.combatJuice.trigger('pvp_clash', 1, impactPos);
        } else if (this.cameraSystem && typeof this.cameraSystem.triggerFovPunch === 'function') {
            this.cameraSystem.triggerFovPunch(-5.0, 0.35);
        } else if (window.visualManager && window.visualManager.triggerFovPunch) {
            window.visualManager.triggerFovPunch();
        }
        if (this.cameraSystem && typeof this.cameraSystem.triggerImpactShake === 'function') {
            this.cameraSystem.triggerImpactShake(1.05, pushX >= 0 ? 1 : -1, false);
        }
        if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
            window.audioManager.playImpactBassDrop(0.95, false, impactPos);
        }

        // 4. Directional Friction Sparks (bursting outward from contact point)
        if (window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
            _scratchSparkDir.set(pushX, 0.35, pushZ).normalize();
            window.particleIntegration.fire('swordSpark', {
                verb: 'impact',
                position: impactPos,
                direction: _scratchSparkDir,
                power: 2.2
            });
        }

        // 5. Directional 3D Katana Steel Clash Chime
        if (eventBus.hasListeners(GameEvents.SWORD_CLASH)) {
            eventBus.emit(GameEvents.SWORD_CLASH, 1.0, impactPos);
        } else if (window.audioManager && typeof window.audioManager.playSwordClash === 'function') {
            window.audioManager.playSwordClash(1.0, impactPos);
        } else if (window.audioManager && typeof window.audioManager.playMeleeImpact === 'function') {
            window.audioManager.playMeleeImpact({
                isHeavy: true,
                position: impactPos
            });
        }
    }
}
