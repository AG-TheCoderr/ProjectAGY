import * as THREE from 'three';
import { HumanoidSkeleton } from './skeleton/Skeleton.js';
import { CharacterPhysics } from './physics/CharacterPhysics.js';
import { ActionTrail } from './animation/CombatFlow.js';
import { ProceduralAnimator } from './animation/ProceduralAnimator.js';
import { FootIKSystem } from './ik/FootIK.js';
import { RagdollSystem } from './physics/Ragdoll.js';
import { SwordArmIK } from './ik/SwordArmIK.js';
import { SCALE } from './skeleton/HumanoidDefinition.js';
import { CollisionGroups } from './physics/CollisionGroups.js';

/**
 * Project A.G.Y — PlayerBody.js
 * 
 * Master facade bridging Player.js to:
 * - HumanoidSkeleton (22-bone hierarchy + anime-stylized visual meshes & shadows)
 * - CharacterPhysics (Rapier continuous KCC, autostep, inertia S-curve, pre-jump squat)
 * - ProceduralAnimator (Shinobi sprint, walk forward, strafe roll, backward reach, separated jumps)
 * - FootIKSystem (two-bone IK terrain slope adaptation)
 * - RagdollSystem (active ragdoll dynamics, torque springs, get-up recovery)
 * 
 * Guarantees zero heap allocations in 60-144 FPS loops.
 */

const _vFocus = new THREE.Vector3();
const _tempPelvis = new THREE.Vector3();
const _tempVel = new THREE.Vector3();
const _combatEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _combatWorldQuat = new THREE.Quaternion();
const _spineWorldQuat = new THREE.Quaternion();
const _invSpineQuat = new THREE.Quaternion();
const _identityQuat = new THREE.Quaternion();
const _spineForwardQuat = new THREE.Quaternion(0, 1, 0, 0);
const _combatLocal1P = new THREE.Quaternion();
const _GETTING_UP_INPUT = Object.freeze({ x: 0, z: 0, jump: false, sprint: false, crouch: false });
const _ragdollRay = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: -1, z: 0 } };
const _vSpineDir = new THREE.Vector3();
const _vPelvisFront = new THREE.Vector3();
const _bootDust = {
    verb: 'scuff',
    position: new THREE.Vector3(),
    direction: new THREE.Vector3(),
    power: 1
};
const _groundSparks = { position: _bootDust.position, direction: _bootDust.direction, power: 1 };

export class PlayerBody {
    /**
     * @param {Object} RAPIER - Rapier3D module
     * @param {Object} world - Rapier3D World instance
     * @param {THREE.Scene} scene - Three.js Scene
     * @param {THREE.Camera} camera - Three.js Camera
     * @param {Object} player - Master Player instance
     * @param {Object} [options]
     */
    constructor(RAPIER, world, scene, camera, player, options = {}) {
        this.R = RAPIER;
        this.world = world;
        this.scene = scene;
        this.camera = camera;
        this.player = player;

        this.options = {
            walkSpeed: 2.2 * SCALE,       // Natural athletic human walk (~6.31 m/s)
            sprintSpeed: 45.6456,         // 20.748 * 2.2 from Sprint.js
            crouchSpeed: 1.2 * SCALE,     // Stealth crouch walk (~3.44 m/s)
            jumpSpeed: 7.2 * SCALE,
            gravity: 22.0 * SCALE,
            color: 0x4f8cff,
            enableFootIK: true,
            onFootstep: options.onFootstep ?? null,
            ...options
        };

        // 1. Initialize Skeleton & Visual Meshes
        this.skeleton = new HumanoidSkeleton({
            color: this.options.color,
            castShadow: true,
            createVisualMeshes: true
        });
        this.root = this.skeleton.root;
        this.scene.add(this.root);
        this.bones = this.skeleton.bones;

        // 2. Initialize Kinematic Character Physics (Rapier KCC)
        const spawnPos = options.position ?? { x: 0, y: 100.0, z: 0 };
        this.physics = new CharacterPhysics(RAPIER, world, {
            position: spawnPos,
            yaw: options.yaw ?? Math.PI,
            walkSpeed: this.options.walkSpeed,
            sprintSpeed: this.options.sprintSpeed,
            crouchSpeed: this.options.crouchSpeed,
            jumpSpeed: this.options.jumpSpeed,
            gravity: this.options.gravity,
            onJump: options.onJump ?? null,
            onLand: options.onLand ?? null,
            onWallKickCheck: options.onWallKickCheck ?? null,
            onWallKick: options.onWallKick ?? null,
            onCollision: options.onCollision ?? null,
            onRagdollTrigger: (imp) => this.ragdoll(imp),
            onHardStop: (intensity, side, dirX, dirZ) => {
                // Pick the boot already leading the stride. Only use the
                // alternating fallback if the ankles are level in travel.
                const right = this.bones.footR.getWorldPosition(_tempVel);
                const left = this.bones.footL.getWorldPosition(_tempPelvis);
                const lead = (right.x - left.x) * dirX + (right.z - left.z) * dirZ;
                if (Math.abs(lead) > 0.02 * SCALE) side = lead > 0 ? 1 : -1;
                if (this.animator && !this.animator.tpAttackActive) {
                    this.playActionPose('hard_stop', intensity, side);
                }
                if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerHardStopFeel === 'function') {
                    this.player.cameraSystem.triggerHardStopFeel(intensity, side);
                }
                const boot = side < 0 ? left : right;
                boot.y = this.physics.position.y;
                this.options.onFootstep?.(side < 0, true, boot, true);
                this.kickUpDust(boot, dirX, dirZ, 0.85 * intensity);
                this._hardStopDustTimer = 0.11;
                this._hardStopDustDirX = dirX;
                this._hardStopDustDirZ = dirZ;
                this._hardStopDustPower = 0.78 * intensity;
            },
            onGroundGrip: (intensity, side, isBreakFallSave, isPerfect, impactNorm) => {
                if (this.animator && !this.animator.tpAttackActive) {
                    this.playActionPose('ground_grip', intensity, side, isBreakFallSave ? 1.0 : 0.0, isPerfect ? 1.0 : 0.0);
                }
                if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerGroundGripFeel === 'function') {
                    this.player.cameraSystem.triggerGroundGripFeel(intensity, side, isBreakFallSave, isPerfect);
                }
                if (this.player?.posture && typeof this.player.posture.recordGroundGrip === 'function') {
                    this.player.posture.recordGroundGrip(Boolean(isPerfect));
                }
                const p = this.physics.position;
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(side < 0, true, p, true);
                }
                if (typeof window !== 'undefined') {
                    if (isBreakFallSave && window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                        window.audioManager.playImpactBassDrop(isPerfect ? 0.82 : 0.58, false, p);
                    }
                    this.kickUpDust(p, 0, 0, (isBreakFallSave ? 1.25 : 0.82) * intensity, isPerfect ? 0.85 : 0);
                }
            },
            onBreakFallRoll: (intensity, side, isPerfect, dirX, dirZ) => {
                if (this.animator && !this.animator.tpAttackActive) {
                    this.playActionPose('break_fall_roll', intensity, side, 1.0, isPerfect ? 1.0 : 0.0);
                }
                if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerBreakFallRollFeel === 'function') {
                    this.player.cameraSystem.triggerBreakFallRollFeel(intensity, side, isPerfect);
                }
                if (this.player?.posture && typeof this.player.posture.recordBreakFall === 'function') {
                    this.player.posture.recordBreakFall(Boolean(isPerfect));
                }
                const p = this.physics.position;
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(side < 0, true, p, true);
                }
                if (typeof window !== 'undefined') {
                    if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                        window.audioManager.playImpactBassDrop(isPerfect ? 0.65 : 0.45, false, p);
                    }
                    this.kickUpDust(p, -dirX, -dirZ, 1.05 * intensity, isPerfect ? 0.80 : 0);
                }
            },
            onPivotWhip: (intensity, side, turnX, turnZ) => {
                if (this.animator && !this.animator.tpAttackActive) {
                    this.playActionPose('pivot_whip', intensity, side, 0.0, side * Math.min(1.0, intensity * 0.8));
                }
                if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerPivotWhipFeel === 'function') {
                    this.player.cameraSystem.triggerPivotWhipFeel(intensity, side);
                }
                const boot = (side < 0 ? this.bones.footL : this.bones.footR).getWorldPosition(_tempVel);
                boot.y = this.physics.position.y;
                this.options.onFootstep?.(side < 0, true, boot, true);
                this.kickUpDust(boot, -turnX, -turnZ, 0.72 * intensity);
            },
            onSprintJump: () => {
                if (this.player && typeof this.player.consumeStamina === 'function') {
                    this.player.consumeStamina(10);
                }
                // A running jump leaves a wake at the push-off. The chase
                // camera travels straight through a full dash slipstream.
                const { x, z } = this.physics.velocity;
                const speed = Math.hypot(x, z) || 1;
                const power = 0.6 + 0.8 * Math.min(1, speed / this.options.sprintSpeed);
                this.kickUpDust(this.physics.position, -x / speed, -z / speed, power, 0, true);
            }
        });

        // 3. Initialize Procedural Gait Animator
        this.actionTrail = new ActionTrail(scene);
        this.animator = new ProceduralAnimator(this.skeleton, {
            player: this.player,
            walkSpeed: this.options.walkSpeed,
            sprintSpeed: this.options.sprintSpeed,
            onFootstep: (isLeftFoot, isSprinting) => {
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(isLeftFoot, isSprinting);
                }
            },
            onPlungeImpact: (pos, power = 1.5) => {
                const p = pos || this.physics.position;
                if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerPlungeImpactFeel === 'function') {
                    this.player.cameraSystem.triggerPlungeImpactFeel(Math.min(1.6, Math.max(0.9, power * 0.82)));
                }
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(false, true, p, true);
                }
                if (typeof window !== 'undefined') {
                    if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                        window.audioManager.playImpactBassDrop(0.88, false, p);
                    }
                    this.kickUpDust(p, 0, 0, power * 1.05, Math.min(1.35, power * 0.85));
                }
            }
        });

        // 4. Initialize Active Ragdoll System
        this.ragdollSystem = new RagdollSystem(RAPIER, world, this.skeleton, {
            autoRecover: true,
            onSettle: () => this.recover()
        });

        // 5. Initialize Foot IK System (world-locked foot planting & sprint contact-strike IK)
        this.footIK = new FootIKSystem(RAPIER, world, this.skeleton, {
            enabled: this.options.enableFootIK,
            onFootStrike: (isLeftFoot, isSprinting, footWorldPos) => {
                const motion = globalThis.window?.particleIntegration?.motion;
                const ground = this.physics.groundSensor;
                if (motion && !globalThis.window?.gameEngine?.arena?.underWater(footWorldPos.y) && this.physics.grounded && !this.physics.isSliding && ground.hit && ground.isWalkable) {
                    motion.step(footWorldPos, this.physics.velocity, ground.projectGroundY(footWorldPos.x, footWorldPos.z));
                }
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(isLeftFoot, isSprinting, footWorldPos);
                }
            }
        });

        // 5.5 Dedicated Third-Person Combat Mount (attached to chest/spine)
        this.combatMount = new THREE.Object3D();
        this.combatMount.name = 'PlayerBodyCombatMount';
        // Chest height slightly offset to the right in front of torso
        this.combatMount.position.set(0.14 * SCALE, 0.22 * SCALE, 0.15 * SCALE);
        if (this.skeleton.bones.spine) {
            this.skeleton.bones.spine.add(this.combatMount);
        } else {
            this.root.add(this.combatMount);
        }

        // 6. Initialize Right Arm Sword Grip & IK System
        this.swordArmIK = new SwordArmIK(this.skeleton, { combatMount: this.combatMount });


        // Recovery & get-up grace period protection timer
        this._recoveryGraceTimer = 0;

        this._hardStopDustTimer = 0;
        this._hardStopDustDirX = 0;
        this._hardStopDustDirZ = 1;
        this._hardStopDustPower = 1.0;
    }

    /** Stage a short, world-space puff at the boot or landing point. */
    kickUpDust(foot, dx, dz, power, sparkPower = 0, takeoff = false) {
        if (typeof window === 'undefined') return;
        if (window.gameEngine?.arena?.underWater(foot.y)) {
            if (takeoff) window.gameEngine.arena.step(foot, this.physics.velocity);
            return;
        }
        const particles = window.particleIntegration;
        if (!particles?.fire && !sparkPower) return;
        const ground = this.physics.groundSensor;
        const y = ground.hit && ground.isWalkable ? ground.projectGroundY(foot.x, foot.z) : this.physics.position.y;
        _bootDust.verb = takeoff ? 'takeoff' : 'scuff';
        _bootDust.position.set(foot.x, y + 0.08, foot.z);
        _bootDust.direction.set(dx, 0.55, dz);
        _bootDust.power = power;
        particles?.fire?.('dashJump', _bootDust);
        if (sparkPower > 0) {
            if (window.physicalSparks?.grindBurst) {
                window.physicalSparks.grindBurst(_bootDust.position, _bootDust.direction, sparkPower, y);
            } else {
                _groundSparks.power = sparkPower;
                particles?.fire?.('swordSpark', _groundSparks);
            }
        }
    }

    /**
     * Main per-frame update loop.
     * @param {number} delta - Frame timestep in seconds
     * @param {Object} input - { x, z, jump, sprint, crouch }
     * @param {number} camYaw - Mouse look horizontal yaw angle (rad)
     * @param {number} camPitch - Mouse look vertical pitch angle (rad)
     */
    update(delta, input = {}, camYaw = (this.physics.yaw - Math.PI), camPitch = 0) {
        // Keep the body on the same clock as the engine down to 20 Hz.
        delta = Math.min(delta, 0.05);

        if (this._recoveryGraceTimer > 0) {
            this._recoveryGraceTimer = Math.max(0, this._recoveryGraceTimer - delta);
        }

        // If ragdoll is actively simulating, update dynamic rigid bodies
        if (this.ragdollSystem.active) {
            this.actionTrail.hide();
            this.ragdollSystem.update(delta);
            if (this.ragdollSystem.active) {
                const pelvisPos = this.ragdollSystem.getPelvisPosition(_tempPelvis);
                // When standing, pelvis is at ~0.95 * SCALE above ground.
                // Keeping physics.position at (pelvisPos.y - 0.95 * SCALE) keeps camera centered on the tumbling body.
                this.physics.position.set(pelvisPos.x, pelvisPos.y - 0.95 * SCALE, pelvisPos.z);
                if (this.ragdollSystem.ragdollBodies.pelvis) {
                    const pv = this.ragdollSystem.ragdollBodies.pelvis.linvel();
                    this.physics.velocity.set(pv.x, pv.y, pv.z);
                }

                this.skeleton.ronin?.cloth?.update(delta, this.physics);

                // Void fall-off safety during ragdoll
                if (pelvisPos.y < -50) {
                    const respawnY = (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number')
                        ? window.spawnGroundY
                        : -10.74;
                    this.teleport(0, respawnY + 0.1, 0);
                }
            }
            return;
        }

        // If character is getting up from the ground, suppress horizontal & vertical movement,
        // but forward live urgent input (WASD/Space/Sprint) so GetUp scrambles faster & unlocks control early (~82%)!
        const isGettingUp = this.animator.getUp.active;
        const hasUrgentGetUpInput = Boolean(
            isGettingUp && (
                Math.abs(input.x || 0) > 0.1 ||
                Math.abs(input.z || 0) > 0.1 ||
                input.jump ||
                input.sprint
            )
        );
        this.animator._getUpUrgentInput = hasUrgentGetUpInput;
        const effectiveInput = isGettingUp ? _GETTING_UP_INPUT : input;
        this.animator.guard.held = !!this.player?.slashAbility?.isGuarding;

        // Kinematic KCC Physics (paused when externally held, e.g. Golem grab)
        if (this.player && this.player.externalControl) {
            this.physics.velocity.set(0, 0, 0);
            this.physics.grounded = false;
            this.physics.isSprinting = false;
            this.physics.speedNorm = 0;
            this.skeleton.root.position.copy(this.physics.position);
        } else {
            // Resolve a fresh opener after takeoff or planting. Once underway,
            // advance before physics so lunge, blade and sound release together.
            const anim = this.animator;
            const opening = !isGettingUp && anim?._tpOpening && anim.tpAttackPhase === 1 && anim._tpTime === 0;
            if (!opening && !isGettingUp) anim?.advanceActionPhases?.(delta, this.physics);
            this.physics.isImmuneToFallRagdoll = (isGettingUp || this._recoveryGraceTimer > 0);
            // The final weight shift sets the line of the cut. Camera look
            // and movement stay free, including during the short release.
            const move = anim?._tpMove;
            const planted = anim?.tpAttackPhase === 1 && anim._tpTime >= anim._tpWindupDur * 0.70;
            const commit = (planted || anim?.tpIsCutting) && move && !move.spinYaw &&
                this.player?.cameraSystem?.mode === 'THIRD_PERSON';
            if (!commit) this.physics.cutHeading = null;
            else if (this.physics.cutHeading == null) this.physics.cutHeading = this.physics.yaw - Math.PI;
            this.physics.steeringLoad = isGettingUp ? 0 : (this.player?.posture?.steeringLoad ?? 0);
            // Keep the supporting palm planted while the player looks around.
            const plantedYaw = this.physics.yaw;
            const weapons = !isGettingUp && this.player?.weapons;
            const fists = weapons?.unarmed;
            // Wait for resolveOpening to choose the ground or air cut.
            // Freestyle sword control, guard and blade locks stay manual.
            const sword = weapons?.activeWeapon;
            const tapping = sword?.id === 'katana' && !opening && move && !sword.swordHeld &&
                !sword.isGuarding && !sword.bind?.id && (anim.tpAttackPhase === 1 || anim.tpAttackPhase === 2);
            const striking = weapons?.scythe?.move ? weapons.scythe :
                fists?.move ? fists : weapons?.bow?.move ? weapons.bow : tapping ? sword : null;
            this.physics.update(delta, effectiveInput, isGettingUp ? plantedYaw - Math.PI : camYaw,
                fists?.footwork || 0, striking);
            if (opening) {
                anim.resolveOpening(this.physics, effectiveInput, camPitch);
                anim.advanceActionPhases(delta, this.physics);
            }
            if (isGettingUp) {
                this.physics.yaw = plantedYaw;
                this.physics.yawVel = 0;
                this.physics.velocity.set(0, 0, 0);
                this.physics.grounded = true;
            }
        }

        // If a severe fall triggered ragdoll inside physics, exit
        if (this.ragdollSystem.active) return;

        // Procedural Locomotion Animation & Bone FK
        const slash = this.player?.slashAbility;
        const edge = slash?._nodeWorldPositions;
        const cutting = slash && (slash._strokeActive || slash._procIsCutting || slash.macroPlayer?.isSwinging);
        const engaged = slash?.sword && !slash.isGuarding && (slash.swordHeld || cutting);
        const opponent = (this.player?.networkManager || globalThis.window?.networkManager)?.remotePlayer;
        this.animator.dynamics.opponent = slash?.sword && this.player.combatMode === 'SWORD' && !opponent?.isDead
            ? opponent?.worldPos : null;
        this.animator.updateSwordBalance(delta, edge?.[0], edge?.[edge.length - 1], this.physics.yaw, engaged, cutting);
        this.animator.update(delta, this.physics, camPitch);

        // Combat Mount Orientation Tracking (Perspective-Dependent)
        // Slaves combatMount to camera look angles (pitch & yaw) so 1P viewmodel aligns with crosshair
        // In 3P, effectiveIkWeight is 0.0 so arm FK has full authority with zero fighting or spin
        if (this.combatMount && this.skeleton.bones.spine) {
            _combatEuler.set(camPitch, camYaw, 0, 'YXZ');
            _combatWorldQuat.setFromEuler(_combatEuler);

            this.skeleton.bones.spine.getWorldQuaternion(_spineWorldQuat);
            _invSpineQuat.copy(_spineWorldQuat).invert();
            _combatLocal1P.multiplyQuaternions(_invSpineQuat, _combatWorldQuat);

            this.combatMount.quaternion.copy(_combatLocal1P);
            this.combatMount.updateMatrix();
        }

        // Right Arm Sword Grip & IK Kinematics
        if (this.swordArmIK && !isGettingUp && (!this.player?.combatMode || this.player.combatMode === 'SWORD')) {
            const camSys = this.player?.cameraSystem;
            const camMode = camSys?.mode || 'THIRD_PERSON';
            const transProgress = camSys?.transitionProgress ?? 1.0;
            const isTrans = camSys?.isTransitioning ?? false;
            const transTo = camSys?.transitionTo || camMode;
            this.swordArmIK.update(delta, this.physics, camPitch, camMode, transProgress, isTrans, transTo, this.animator, camSys?.motion?.arm);
        }

        // Foot IK Terrain Adaptation
        if (this.footIK.options.enabled && !isGettingUp) {
            this.footIK.update(delta, this.physics, this.animator);
        }

        if (isGettingUp || this.player?.isDead) this.actionTrail.hide();
        else this.actionTrail.body(this.animator, this.player?.cameraSystem?.mode === 'FIRST_PERSON');

        // Use the planted pelvis and knees for cloth contacts.
        this.skeleton.ronin?.cloth?.update(delta, this.physics, false, this.animator.unarmed.weight);

        // Wait until the loaded heel is in position. Releasing input for
        // a frame or skidding off a ledge cannot earn a balance recovery.
        if (this._hardStopDustTimer > 0) {
            if (this.animator.actionPoseType !== 'hard_stop' || this.animator.tpAttackActive ||
                this.physics._isInputActive || !this.physics.grounded || this.physics.isSliding ||
                this.physics.stateMachine.airborneHysteresisTimer > 0) {
                this._hardStopDustTimer = 0;
            } else if ((this._hardStopDustTimer -= delta) <= 0) {
                this._hardStopDustTimer = 0;
                const boot = this.animator.actionPoseSide > 0 ? this.bones.footR : this.bones.footL;
                this.player?.posture?.recordHardStop?.();
                this.kickUpDust(boot.getWorldPosition(_tempVel), this._hardStopDustDirX, this._hardStopDustDirZ, this._hardStopDustPower);
            }
        }

        // Capture true on-screen post-IK bone rotations so IK -> FK handoffs inertialize seamlessly
        if (!isGettingUp && this.animator && typeof this.animator.capturePostIKState === 'function') {
            let footIkW = 0;
            if (this.footIK?.options?.enabled) {
                const maxLegW = Math.max(this.footIK.feet?.L?.legIkWeight ?? 1, this.footIK.feet?.R?.legIkWeight ?? 1);
                footIkW = (this.footIK.ikWeight || 0) * maxLegW;
            }
            const armIkW = this.player?.combatMode && this.player.combatMode !== 'SWORD' ? 0 : this.swordArmIK ? (this.swordArmIK.effectiveIkWeight || 0) : 0;
            this.animator.capturePostIKState(footIkW, armIkW);
        }

        this.ragdollSystem.samplePose(delta);

    }

    /**
     * Returns the dedicated 3P combat mount anchor.
     * @returns {THREE.Object3D}
     */
    getCombatMount() {
        return this.combatMount;
    }

    /**
     * Returns chest focus position for camera tracking.
     * @param {THREE.Vector3} [outVec]
     * @returns {THREE.Vector3}
     */
    getFocus(outVec = _vFocus) {
        const p = this.physics.position;
        return outVec.set(p.x, p.y + 2.8, p.z);
    }

    /**
     * Applies external combat impulse (flinch or ragdoll).
     * @param {THREE.Vector3} impulse
     */
    hit(impulse) {
        const mag = impulse ? impulse.length() : 0;
        if (!mag) return;

        if (this.ragdollSystem.active) {
            for (const body of Object.values(this.ragdollSystem.ragdollBodies)) {
                const lin = body.linvel();
                body.setLinvel({
                    x: lin.x + impulse.x,
                    y: lin.y + impulse.y,
                    z: lin.z + impulse.z
                }, true);
            }
            return;
        }

        // Protect getting-up state from ragdoll interruption
        if (this.animator.getUp.active || this._recoveryGraceTimer > 0) {
            this.physics.applyImpulse(impulse);
            return;
        }

        const ragdollThreshold = 9.0 * SCALE;
        if (mag > ragdollThreshold) {
            this.ragdoll(impulse);
        } else {
            this.physics.applyImpulse(impulse);
        }
    }

    /**
     * Triggers active ragdoll physics.
     * @param {THREE.Vector3} [impulse]
     * @param {Object|null} [opts] - Optional ragdoll flags (`{ isTrip: true, carryVelocity, sideSign }`)
     */
    ragdoll(impulse = null, opts = null) {
        if (this.ragdollSystem.active || this.animator.getUp.active || this._recoveryGraceTimer > 0) return;
        const ac = this.actionCoordinator || this.player?.actionCoordinator;
        if (ac) {
            ac.cancelConflictingActions('hard_interrupt');
        } else {
            this.cancel3PAttack();
        }
        this.skeleton.ronin?.cloth?.reset();
        this._hardStopDustTimer = 0;
        this.physics.setColliderEnabled(false);
        if (opts && opts.carryVelocity) {
            _tempVel.copy(opts.carryVelocity);
        } else {
            _tempVel.copy(this.physics.velocity);
        }
        if (this.physics.grounded && _tempVel.y < 0) {
            _tempVel.y = 0;
        }
        this.ragdollSystem.activate(_tempVel, impulse, opts);

        // Heavy fall-to-ragdoll sensory feedback (impact camera shudder, thud sub-bass & ground dust)
        if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerImpactShake === 'function') {
            this.player.cameraSystem.triggerImpactShake(1.15, 1, false);
        }
        if (typeof window !== 'undefined') {
            const p = this.physics.position;
            if (window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                window.audioManager.playImpactBassDrop(0.75, false, p);
            }
            if (this.physics.grounded) this.kickUpDust(p, 0, 0, 1.45);
        }
    }

    /**
     * Recovers from ragdoll back into standing locomotion.
     */
    recover() {
        if (!this.ragdollSystem.active || this.player?.isDead) return;
        const poseData = this.ragdollSystem.capturePoseForRecovery();
        const settlePos = this.ragdollSystem.getPelvisPosition(_tempPelvis);
        this.ragdollSystem.deactivate();

        this.physics.setColliderEnabled(true);
        this._recoveryGraceTimer = 3.25; // Covers full ~2.85s natural get-up + 0.4s stance stabilization (trimmed on early scramble)

        // 1. Raycast downwards to acquire exact terrain surface elevation at (settlePos.x, settlePos.z)
        let feetY = settlePos.y - 0.25 * SCALE;
        const world = this.physics.world;
        if (world && this.R) {
            const probeStartY = settlePos.y + 2.5 * SCALE;
            _ragdollRay.origin.x = settlePos.x;
            _ragdollRay.origin.y = probeStartY;
            _ragdollRay.origin.z = settlePos.z;
            _ragdollRay.dir.x = 0;
            _ragdollRay.dir.y = -1;
            _ragdollRay.dir.z = 0;

            const maxProbeDist = 16.0 * SCALE;
            const hit = world.castRayAndGetNormal(
                _ragdollRay,
                maxProbeDist,
                true,
                0,
                CollisionGroups.GROUND_QUERY,
                null,
                this.physics.body
            );
            const toi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
            if (typeof toi === 'number' && toi < maxProbeDist) {
                const groundHitY = probeStartY - toi;
                feetY = groundHitY + 0.02 * SCALE;
            } else {
                const fallbackGround = (typeof window !== 'undefined' && typeof window.spawnGroundY === 'number')
                    ? window.spawnGroundY
                    : -10.74;
                feetY = Math.max(settlePos.y - 0.25 * SCALE, fallbackGround);
            }
        }

        // 2. Derive natural recovery yaw from the fallen body's horizontal orientation
        let recoveryYaw = this.physics.yaw;
        if (poseData.pelvisRotation) {
            _vSpineDir.set(0, 1, 0).applyQuaternion(poseData.pelvisRotation);
            _vPelvisFront.set(0, 0, 1).applyQuaternion(poseData.pelvisRotation);
            const isProne = _vPelvisFront.y < 0.0;
            const dirX = isProne ? _vSpineDir.x : -_vSpineDir.x;
            const dirZ = isProne ? _vSpineDir.z : -_vSpineDir.z;
            if (dirX * dirX + dirZ * dirZ > 0.04) {
                recoveryYaw = Math.atan2(dirX, dirZ);
            }
        }

        this.physics.teleport(settlePos.x, feetY, settlePos.z, recoveryYaw);
        this.physics.velocity.set(0, 0, 0);
        this.physics.grounded = true;
        this.physics.isImmuneToFallRagdoll = true;

        this.skeleton.root.position.set(settlePos.x, feetY, settlePos.z);
        this.skeleton.root.rotation.set(0, recoveryYaw, 0);
        this.skeleton.root.updateMatrixWorld(true);

        // NOTE: Do NOT call cameraSystem.snap() here — let the elastic chase spring glide smoothly
        // over the rising character throughout the entire GetUp choreography (zero jarring camera pop!).

        const ac = this.actionCoordinator || this.player?.actionCoordinator;
        if (ac) {
            ac.cancelConflictingActions('hard_interrupt');
        } else {
            this.cancel3PAttack();
        }
        if (this.swordArmIK) {
            this.swordArmIK.isSpringInitialized = false;
            this.swordArmIK.isModeInitialized = true;
            this.swordArmIK.effectiveIkWeight = 0;
        }
        this.animator.getUp.start(
            poseData,
            recoveryYaw,
            () => {
                // Recovery complete: trim grace to crisp 0.40s post-stand stabilization & re-anchor FootIK
                this._recoveryGraceTimer = Math.min(this._recoveryGraceTimer, 0.40);
                this.physics.isImmuneToFallRagdoll = false;
                if (this.footIK && typeof this.footIK.reset === 'function') {
                    this.footIK.reset();
                    // Let the standing solver take load over its normal
                    // contact ramp. Full pinning would pop a bent knee upright.
                    this.footIK.ikWeight = 0;
                }
            },
            (isLeftFoot) => {
                // Subtle foley sound on hand/foot plant and standing drive step during get-up
                if (typeof this.options.onFootstep === 'function') {
                    this.options.onFootstep(isLeftFoot, false, this.physics.position);
                }
            }
        );
    }

    /**
     * Triggers character jump with spring windup compression.
     */
    jump() {
        this.physics.jump();
    }

    /**
     * Instantly warps character to a specific location (e.g. for TeleportAbility or map respawn).
     * @param {number|{x: number, y: number, z: number}} xOrPos
     * @param {number} [y]
     * @param {number} [z]
     * @param {number} [yaw]
     */
    teleport(xOrPos, y, z, yaw) {
        this.actionCoordinator?.dodge?.cancel(this.player, true);
        this.skeleton.ronin?.cloth?.reset();
        let exitedRagdollOrGetUp = false;
        if (this.ragdollSystem && this.ragdollSystem.active) {
            this.ragdollSystem.deactivate();
            this.physics.setColliderEnabled(true);
            exitedRagdollOrGetUp = true;
        }
        if (this.animator?.getUp?.active) {
            if (typeof this.animator.getUp.cancel === 'function') {
                this.animator.getUp.cancel();
            } else {
                this.animator.getUp.active = false;
            }
            this.physics.isImmuneToFallRagdoll = false;
            exitedRagdollOrGetUp = true;
        }
        let px, py, pz, finalYaw;
        if (typeof xOrPos === 'object' && xOrPos !== null) {
            px = xOrPos.x;
            py = xOrPos.y;
            pz = xOrPos.z;
            finalYaw = y;
        } else {
            px = xOrPos;
            py = y;
            pz = z;
            finalYaw = yaw;
        }
        this._hardStopDustTimer = 0;
        this.physics.teleport(px, py, pz, finalYaw);
        this.actionTrail.hide();
        this.animator.dynamics.reset();
        this.animator.unarmed.blend.reset();
        this.ragdollSystem.resetPoseHistory();
        if (exitedRagdollOrGetUp) {
            this.skeleton.resetPose();
            if (this.animator) this.animator._hasSmoothedPose = false;
        }
        this.skeleton.root.position.set(px, py, pz);
        if (typeof finalYaw === 'number' && Number.isFinite(finalYaw)) {
            this.skeleton.root.rotation.set(0, finalYaw, 0);
        }
        this.skeleton.root.updateMatrixWorld(true);
        if (this.swordArmIK) {
            this.swordArmIK.isSpringInitialized = false;
        }
        if (this.footIK && typeof this.footIK.reset === 'function') {
            this.footIK.reset();
        }
        if (this.player && this.player.cameraSystem) {
            this.player.cameraSystem.snap();
        }
    }

    /**
     * Applies an immediate directional dash surge velocity to physics.
     * @param {number} dirX
     * @param {number} dirZ
     * @param {number} [speed]
     */
    applyDashSurge(dirX, dirZ, speed) {
        if (this.physics && typeof this.physics.applyDashSurge === 'function') {
            this.physics.applyDashSurge(dirX, dirZ, speed);
        }
    }

    /**
     * Plays a procedural weapon slash animation on the upper body (legacy / 1P fallback).
     * @param {'horizontal'|'thrust'} [type='horizontal']
     * @param {number} [duration=0.28]
     */
    playSlash(type = 'horizontal', duration = 0.28) {
        if (this.animator && typeof this.animator.triggerSlash === 'function') {
            this.animator.triggerSlash(type, duration);
        }
        if (this.swordArmIK && typeof this.swordArmIK.triggerSlash === 'function') {
            this.swordArmIK.triggerSlash(type, duration);
        }
    }

    /**
     * Triggers a context-aware Full-Body Procedural Tap-Attack (Standing/Moving, Sprint, Slide, Air).
     * Works in both 3P and 1P (with optional live mouse-sway & strafe steering hint).
     * @param {number} [lookPitch=0]
     * @param {Function|null} [onCutStart=null]
     * @param {Object|null} [steerHint=null]
     * @returns {boolean}
     */
    play3PAttack(lookPitch = 0, onCutStart = null, steerHint = null) {
        const ac = this.actionCoordinator || this.player?.actionCoordinator;
        if (ac && !ac.canPerform('attack')) {
            return false;
        }
        if (this.animator && typeof this.animator.trigger3PAttack === 'function') {
            return this.animator.trigger3PAttack(this.physics, lookPitch, onCutStart, steerHint);
        }
        return false;
    }

    /**
     * Triggers a dedicated procedural action pose (wall-kick, airborne crystal tile push-off,
     * charged launch uncoil, teleport blink arrival, clash recoil, weapon swap).
     * @param {string} type
     * @param {number} [intensity=1.0]
     * @param {number} [side=1]
     * @param {number} [pitchHint=0.0]
     * @param {number} [lateralHint=0.0]
     */
    playActionPose(type, intensity = 1.0, side = 1, pitchHint = 0.0, lateralHint = 0.0) {
        if (this.animator && typeof this.animator.triggerActionPose === 'function') {
            this.animator.triggerActionPose(type, intensity, side, pitchHint, lateralHint);
        }
    }

    /**
     * Cancels any active 3P procedural attack cleanly.
     */
    cancel3PAttack() {
        if (this.animator && typeof this.animator.cancel3PAttack === 'function') {
            this.animator.cancel3PAttack();
        }
    }

    /**
     * Updates manual mouse-aim tracking for freestyle drag in 3rd person.
     * @param {number} pitch
     * @param {number} yaw
     * @param {boolean} active
     */
    setManualAim(pitch, yaw, active) {
        if (this.animator && typeof this.animator.setManualAim === 'function') {
            this.animator.setManualAim(pitch, yaw, active);
        }
        if (this.swordArmIK && typeof this.swordArmIK.setAim === 'function') {
            this.swordArmIK.setAim(pitch, yaw, active);
        }
    }

    /**
     * Cleanly disposes Three.js meshes, materials, and Rapier rigidbodies/colliders.
     */
    dispose() {
        this.actionTrail.dispose();
        if (this.animator && typeof this.animator.dispose === 'function') {
            this.animator.dispose();
        }
        if (this.swordArmIK && typeof this.swordArmIK.dispose === 'function') {
            this.swordArmIK.dispose();
        }
        if (this.skeleton && typeof this.skeleton.dispose === 'function') {
            this.skeleton.dispose();
        }
        if (this.ragdollSystem && typeof this.ragdollSystem.dispose === 'function') {
            this.ragdollSystem.dispose();
        }
        if (this.physics && typeof this.physics.dispose === 'function') {
            this.physics.dispose();
        }
    }
}
