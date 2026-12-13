import * as THREE from 'three';
import { SCALE } from '../body/skeleton/HumanoidDefinition.js';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';

/**
 * Project A.G.Y — LaunchAbility (Sprinter-Block Charged Dash Leap)
 *
 * Three-beat cinematic & fast-paced PvP choreography:
 * 1. HOLD (W + Sprint + Space >= 300ms): Runner coils progressively while 3P camera smoothly zooms
 *    in (FOV compression + low close-in framing) building kinetic tension.
 * 2. RELEASE (Space Up on ground): Instant crisp Sprinter-Block Pause Stance (~80–115ms) — runner
 *    digs boots into starting-block posture with a final camera compression beat.
 * 3. DETONATION: Explosive spring forward along live camera aim vector, elastic FOV & camera
 *    spring-back overshoot, ballistic spear uncoil pose, and untouched CombatJuice 'dash' shockwave.
 *    (Airborne release skips ground pause stance for 0ms instant launch.)
 */
export class LaunchAbility {
    constructor(player) {
        this.player = player;
        this.isLaunched = false;
        this._launchAirTimer = 0;
        this.isCharging = false;
        this.chargeTime = 0;
        this.chargeRatio = 0;

        // Sprinter-block pause stance state (Zero-GC)
        this.isSpringPausing = false;
        this.springPauseTimer = 0;
        this.springPauseDuration = 0.095;
        this.springPauseProgress = 0;
        this._pendingChargeRatio = 0;
        this._storedRunSpeed = 0;

        this.params = {
            baseLaunchForce: 2.75 * SCALE, // Explosive athletic leap thrust (faster than flat dash)
            maxChargeTime: 1.7,            // Seconds to reach maximum charge
            maxMultiplier: 2.25,           // Total force multiplier at max charge
            leapMinUpForce: 5.5 * SCALE,   // Crisp athletic leap pop (~15.8 m/s -> dips decisively back down)
            leapMaxUpForce: 7.0 * SCALE,   // Full-charge athletic leap pop (~20.1 m/s, never floaty flying)
            pauseStanceMinMs: 78,          // Snappy starting-block pause at light charge (ms)
            pauseStanceMaxMs: 112,         // Dramatic starting-block pause at full charge (ms)
            chargeFovZoom3P: -14.5,        // 3P camera FOV compression while holding charge (deg)
            releaseFovSpring: 10.5         // Elastic FOV spring-back overshoot upon spring-forward (deg)
        };

        // Zero-GC pre-allocated vectors and scratch structs
        this._tempAimDir = new THREE.Vector3();
        this._tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
        this._particlePos = { x: 0, y: 0, z: 0 };
        this._particleDir = { x: 0, y: 1, z: 0 };
        this._particleForward = { x: 0, y: 0, z: -1 };
        this._chargeSfx = null;

        this.dashFolder = null;
        if (this.player.gui) {
            const dashFolder = this.player.gui.addFolder('Charged Dash Intensity');
            dashFolder.add(this.params, 'baseLaunchForce', 1.0, 15.0, 0.5).name('Base Force');
            dashFolder.add(this.params, 'maxMultiplier', 1.0, 5.0, 0.1).name('Max Charge Multiplier');
            dashFolder.add(this.params, 'maxChargeTime', 0.2, 3.0, 0.1).name('Max Charge Time (s)');
            dashFolder.add(this.params, 'pauseStanceMinMs', 0, 180, 5).name('Block Pause Min (ms)');
            dashFolder.add(this.params, 'pauseStanceMaxMs', 0, 220, 5).name('Block Pause Max (ms)');
            dashFolder.add(this.params, 'chargeFovZoom3P', -24, 0, 0.5).name('3P Charge Zoom (deg)');
            dashFolder.add(this.params, 'releaseFovSpring', 0, 18, 0.5).name('Launch FOV Spring (deg)');
            dashFolder.close();
            this.dashFolder = dashFolder;
        }
    }

    /**
     * Begins charging kinetic energy when jump key is held during sprint.
     */
    startCharging() {
        this.isCharging = true;
        this.chargeTime = 0;
        this.chargeRatio = 0;
        this.isSpringPausing = false;
        this.springPauseTimer = 0;
        this.springPauseProgress = 0;
        this.isLaunched = false;
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.startLaunchCharge === 'function') {
            if (this._chargeSfx) this._chargeSfx.stop();
            this._chargeSfx = window.audioManager.startLaunchCharge();
        }
    }

    /**
     * Cancels charge or active starting-block pause without firing if interrupted.
     */
    cancelCharging() {
        this.isCharging = false;
        this.isSpringPausing = false;
        this.isLaunched = false;
        this._launchAirTimer = 0;
        this.chargeTime = 0;
        this.chargeRatio = 0;
        this.springPauseTimer = 0;
        this.springPauseProgress = 0;
        this._pendingChargeRatio = 0;
        this._storedRunSpeed = 0;
        if (this._chargeSfx) {
            this._chargeSfx.stop();
            this._chargeSfx = null;
        }
        if (this.player?.cameraSystem && typeof this.player.cameraSystem.clearLaunchFov === 'function') {
            this.player.cameraSystem.clearLaunchFov();
        }
    }

    dispose() {
        this.isLaunched = false;
        this._launchAirTimer = 0;
        if (this._chargeSfx) {
            this._chargeSfx.stop();
            this._chargeSfx = null;
        }
        if (this.dashFolder) {
            this.dashFolder.destroy();
            this.dashFolder = null;
        }
        this._particlePos = null;
        this._particleDir = null;
        this._particleForward = null;
    }

    /**
     * Triggered upon releasing Space after charging:
     * - When grounded: snaps instantly into the iconic Sprinter-Block Pause Stance (~80–112ms)
     *   before exploding forward with elastic FOV spring-back.
     * - When airborne (or pauseStance disabled): detonates immediately at 0ms.
     * @param {boolean} [immediate=false] - Force 0ms immediate detonation (bypasses ground pause)
     */
    executeLaunch(immediate = false) {
        if (!this.isCharging) {
            this.cancelCharging();
            return;
        }
        const ac = this.player?.actionCoordinator;
        if (ac && !ac.canPerform('launch')) {
            this.cancelCharging();
            return;
        }
        if (ac) {
            ac.cancelConflictingActions('launch_cancel');
        }

        const effectiveCharge = Math.max(0, this.chargeTime);
        const maxEffective = Math.max(0.1, this.params.maxChargeTime);
        const chargeRatio = Math.min(effectiveCharge / maxEffective, 1.0);
        this.isCharging = false;
        this.chargeTime = 0;
        this.chargeRatio = chargeRatio;

        const phys = this.player?.body?.physics || null;
        const isGrounded = phys ? Boolean(phys.grounded) : Boolean(this.player?.canJump);
        const minMs = Math.max(0, Number(this.params.pauseStanceMinMs) || 0);
        const maxMs = Math.max(minMs, Number(this.params.pauseStanceMaxMs) || 0);
        const pauseDur = (minMs + (maxMs - minMs) * chargeRatio) * 0.001;

        if (!immediate && isGrounded && pauseDur >= 0.015) {
            // BEAT 2: Instant Sprinter-Block Pause Stance ("Set...")
            this.isSpringPausing = true;
            this._pendingChargeRatio = chargeRatio;
            // Store pre-pause sprint kinetic energy so springing out of the block redirects 100% of it along live aim!
            this._storedRunSpeed = phys ? Math.hypot(phys.velocity.x || 0, phys.velocity.z || 0) : 0;
            this.springPauseDuration = pauseDur;
            this.springPauseTimer = 0;
            this.springPauseProgress = 0;

            // Lock body heading cleanly down camera aim direction
            if (phys && typeof phys.alignToAim === 'function') {
                phys.alignToAim(pauseDur + 0.12);
            }

            // Snap cleanly into Olympic track / shinobi starting-block stance pose
            if (this.player?.body && typeof this.player.body.playActionPose === 'function') {
                this.player.body.playActionPose('launch_stance', Math.min(1.35, 1.0 + chargeRatio * 0.30), 1);
            }

            // Final tight 3P camera pinch right onto the starting-block silhouette
            if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerLaunchPausePinch === 'function') {
                this.player.cameraSystem.triggerLaunchPausePinch(chargeRatio);
            }

            // Crisp boot-plant skid dust puff as runner digs heels/toes into the turf
            this._fireDashJumpParticles(0.28 + chargeRatio * 0.18);

            // Hold charge audio right at peak harmonic tension until detonation
            if (this._chargeSfx && typeof this._chargeSfx.setLevel === 'function') {
                this._chargeSfx.setLevel(1.0);
            }
            return;
        }

        // Airborne or immediate release -> detonate immediately at 0ms
        this._detonateLaunch(chargeRatio, false);
    }

    /**
     * BEAT 3: Explosive spring forward out of starting-block stance (or airborne launch),
     * firing elastic FOV spring-back and untouched CombatJuice 'dash' shockwave & punch.
     * @param {number} chargeRatio - Normalized charge ratio [0..1]
     * @param {boolean} [fromPauseStance=false] - True when springing out of braked ground pause stance
     * @private
     */
    _detonateLaunch(chargeRatio, fromPauseStance = false) {
        this.isCharging = false;
        this.isSpringPausing = false;
        this.isLaunched = false;
        this._launchAirTimer = 0;
        this.springPauseTimer = 0;
        this.springPauseProgress = 0;
        this.chargeRatio = 0;
        this.isLaunched = true;
        this._launchAirTimer = 0;
        this.player.canJump = false;

        // 1. Calculate Charge Multiplier
        const multiplier = 1.0 + (chargeRatio * (this.params.maxMultiplier - 1.0));
        const totalForce = this.params.baseLaunchForce * multiplier;

        // 2. Get Live Camera Aim Direction and Pitch (allows flick-aiming during the pause stance!)
        const cam = this.player.camera;
        if (cam) {
            this._tempAimDir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
            this._tempEuler.setFromQuaternion(cam.quaternion, 'YXZ');
        } else {
            this._tempAimDir.set(0, 0, -1);
            this._tempEuler.set(0, 0, 0, 'YXZ');
        }

        const pitch = this._tempEuler.x;

        // 3. Calculate Slide Factor based on pitch angle (looking level = 1.0, straight up/down = 0.0)
        const absPitch = Math.abs(pitch);
        const slideFactor = Math.max(0, 1.0 - (absPitch / (Math.PI / 2)));

        // 4. Athletic Leap Horizontal Burst & Soaring Parabolic Vertical Lift
        // Faster & more soaring than a flat dash: conserves 100% of stored pre-pause sprint speed
        // along the live aim vector + stronger forward burst + genuine athletic leap arc!
        const horizontalBoost = 1.15 + (slideFactor * 1.55); // Up to 2.70x horizontal leap thrust
        const verticalDampener = 1.0 - (slideFactor * 0.25);
        const storedKick = fromPauseStance ? (this._storedRunSpeed * 1.02) : 0.0;
        this._storedRunSpeed = 0;

        const aimHorizLen = Math.hypot(this._tempAimDir.x, this._tempAimDir.z) || 1.0;
        const aimYRaw = this._tempAimDir.y;
        this._tempAimDir.x = (this._tempAimDir.x * totalForce * horizontalBoost) + ((this._tempAimDir.x / aimHorizLen) * storedKick);
        this._tempAimDir.z = (this._tempAimDir.z * totalForce * horizontalBoost) + ((this._tempAimDir.z / aimHorizLen) * storedKick);

        // Athletic leap vertical pop: rises cleanly then dips decisively back to ground (not flying!)
        const minUp = this.params.leapMinUpForce ?? (5.5 * SCALE);
        const maxUp = this.params.leapMaxUpForce ?? (7.0 * SCALE);
        const baseLeapPop = minUp + (maxUp - minUp) * chargeRatio;
        const aimUpComponent = aimYRaw > 0.12
            ? ((aimYRaw * totalForce * verticalDampener) + (2.0 * SCALE))
            : (baseLeapPop * (1.0 + Math.max(-0.32, aimYRaw * 0.45)));
        const verticalLift = Math.max(aimUpComponent, baseLeapPop * 0.72);
        this._tempAimDir.y = verticalLift;

        // 5. Apply Propulsion to Rapier Kinematic Physics
        if (this.player.body && this.player.body.physics) {
            const phys = this.player.body.physics;
            phys.applyLaunchImpulse(this._tempAimDir);
            phys.queueSlide(slideFactor);
            this.player.velocity.copy(phys.velocity);
        } else {
            this.player.velocity.x += this._tempAimDir.x;
            this.player.velocity.y = Math.max(this.player.velocity.y, 0) + this._tempAimDir.y;
            this.player.velocity.z += this._tempAimDir.z;
            this.player.canJump = false;
        }

        // 6. Queue the slide factor on player
        this.player.queuedSlideFactor = slideFactor;

        // 7. Consume discrete burst stamina based on charge ratio (10 to 18)
        if (typeof this.player.consumeStamina === 'function') {
            this.player.consumeStamina(10 + chargeRatio * 8, true);
        }

        // 7.5 Trigger synchronized ballistic spear uncoil pose on the exact spring-forward frame
        if (this.player.body && typeof this.player.body.playActionPose === 'function') {
            this.player.body.playActionPose('launch_leap', Math.min(1.5, 0.85 + chargeRatio * 0.65), 1);
        }

        // 7.6 Trigger elastic 3P FOV & camera distance spring-back (harmonizes with untouched CombatJuice 'dash'!)
        if (this.player?.cameraSystem && typeof this.player.cameraSystem.triggerLaunchSpringBack === 'function') {
            this.player.cameraSystem.triggerLaunchSpringBack(chargeRatio, this.params.releaseFovSpring);
        }

        // 8. Fire High-Velocity Kinetic Dash Jump Particle Effect
        this._fireDashJumpParticles(multiplier);

        // 9. Audio & Untouched CombatJuice 'dash' Visual Punch Feedback
        if (this._chargeSfx) {
            this._chargeSfx.stop();
            this._chargeSfx = null;
        }
        if (eventBus.hasListeners(GameEvents.SKILL_LAUNCH_LEAP)) {
            eventBus.emit(GameEvents.SKILL_LAUNCH_LEAP, multiplier);
        } else if (typeof window !== 'undefined') {
            if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                window.combatJuice.trigger('dash');
            } else {
                if (window.visualManager && typeof window.visualManager.triggerFovPunch === 'function') {
                    window.visualManager.triggerFovPunch(-6.0, 160);
                }
                if (window.visualManager && typeof window.visualManager.triggerChromaticPulse === 'function') {
                    window.visualManager.triggerChromaticPulse(140, 0.025);
                }
            }
            if (window.audioManager) {
                if (typeof window.audioManager.playLaunchLeap === 'function') {
                    window.audioManager.playLaunchLeap(multiplier);
                } else if (typeof window.audioManager.playSwordSwoosh === 'function') {
                    window.audioManager.playSwordSwoosh(1.4);
                }
            }
        }

        this.chargeTime = 0;
    }

    _fireDashJumpParticles(power = 1.0) {
        if (typeof window === 'undefined' || !window.particleIntegration || window.particleIntegration.disposed) return;
        const cam = this.player.camera;
        if (!cam || !this._particlePos) return;

        // Launch position at player's feet
        if (this.player.body && this.player.body.physics) {
            const p = this.player.body.physics.position;
            this._particlePos.x = p.x;
            this._particlePos.y = p.y + 0.1;
            this._particlePos.z = p.z;
        } else {
            const footY = (this.player.playerY !== undefined && this.player.eyeLevelOffset !== undefined)
                ? (this.player.playerY - this.player.eyeLevelOffset)
                : (cam.position.y - 1.6);
            this._particlePos.x = cam.position.x;
            this._particlePos.y = footY;
            this._particlePos.z = cam.position.z;
        }

        // Camera horizontal look forward vector
        this._tempAimDir.set(0, 0, -1).applyQuaternion(cam.quaternion);
        this._particleForward.x = this._tempAimDir.x;
        this._particleForward.y = this._tempAimDir.y;
        this._particleForward.z = this._tempAimDir.z;

        // Direction of leap from current velocity or look direction
        const vx = this.player.velocity.x;
        const vy = Math.max(0.2, this.player.velocity.y);
        const vz = this.player.velocity.z;
        const vLen = Math.hypot(vx, vy, vz);

        if (vLen > 0.001) {
            this._particleDir.x = vx / vLen;
            this._particleDir.y = vy / vLen;
            this._particleDir.z = vz / vLen;
        } else {
            this._particleDir.x = this._particleForward.x;
            this._particleDir.y = 0.85;
            this._particleDir.z = this._particleForward.z;
            const l = Math.hypot(this._particleDir.x, this._particleDir.y, this._particleDir.z) || 1;
            this._particleDir.x /= l;
            this._particleDir.y /= l;
            this._particleDir.z /= l;
        }

        window.particleIntegration.fire('dashJump', {
            position: this._particlePos,
            direction: this._particleDir,
            forward: this._particleForward,
            cameraPosition: cam.position,
            power: Math.min(2.5, power),
        });
    }

    update(deltaTime = 0.016) {
        const dt = Math.min(Math.max(deltaTime || 0, 0.0), 0.05);

        if (this.isCharging) {
            this.chargeTime += dt;

            const maxEffective = Math.max(0.1, this.params.maxChargeTime);
            this.chargeRatio = Math.min(this.chargeTime / maxEffective, 1.0);

            // Progressive kinetic crouch coil during charge (zero-GC)
            if (this.player && this.player.body && this.player.body.physics) {
                const coilRatio = Math.min(1.0, this.chargeTime / 0.35);
                this.player.body.physics.crouchAmount = Math.max(
                    this.player.body.physics.crouchAmount,
                    coilRatio * 0.40
                );
            }

            // Real-time kinetic harmonic frequency ramp
            if (this._chargeSfx && typeof this._chargeSfx.setLevel === 'function') {
                this._chargeSfx.setLevel(this.chargeRatio);
            }

            // Light continuous coil tension stamina drain while charging leap (prevents free regen while holding charge)
            if (this.player && typeof this.player.consumeStamina === 'function') {
                this.player.consumeStamina(12 * dt, false);
            }

            // Abort charge if player stamina was depleted
            if (this.player.stamina <= 0 || this.player.isStaminaExhausted) {
                this.cancelCharging();
            }
            return;
        }

        if (this.isSpringPausing) {
            // Abort cleanly if hard-interrupted (ragdoll/death/clash recoil)
            const ac = this.player?.actionCoordinator;
            if (ac && !ac.canPerform('launch')) {
                this.cancelCharging();
                return;
            }

            this.springPauseTimer += dt;
            this.springPauseProgress = Math.min(1.0, this.springPauseTimer / Math.max(0.01, this.springPauseDuration));

            // Crisp kinetic check-step brake & deep sprinter-block crouch while holding starting-block stance
            const phys = this.player?.body?.physics;
            if (phys) {
                const brake = Math.exp(-20.0 * dt);
                phys.velocity.x *= brake;
                phys.velocity.z *= brake;
                phys.crouchAmount = Math.max(phys.crouchAmount, 0.52);
                if (typeof phys.alignToAim === 'function') {
                    phys.alignToAim(0.10);
                }
            }

            if (this.springPauseTimer >= this.springPauseDuration) {
                this._detonateLaunch(this._pendingChargeRatio, true);
            }
            return;
        }

        // Clear isLaunched cleanly upon landing (or after failsafe timeout) so SkillManager/Network snapshots stay accurate
        if (this.isLaunched) {
            this._launchAirTimer += dt;
            const phys = this.player?.body?.physics;
            const grounded = phys ? Boolean(phys.grounded) : Boolean(this.player?.canJump);
            if ((this._launchAirTimer > 0.12 && grounded) || this._launchAirTimer > 3.5) {
                this.isLaunched = false;
                this._launchAirTimer = 0;
            }
        }
    }
}
