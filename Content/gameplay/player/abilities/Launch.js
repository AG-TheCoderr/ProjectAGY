import * as THREE from 'three';
import { SCALE } from '../body/skeleton/HumanoidDefinition.js';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';

/**
 * Project A.G.Y — LaunchAbility (Charged Dash Leap)
 * 
 * Reconnected kinematic ability:
 * - Holding Space while sprinting charges kinetic momentum along the camera aim direction.
 * - Quick tap (<0.15s) delegates to standard 0ms instant sprint jump.
 * - Releasing Space after charging (>0.15s) unleashes a high-velocity directional leap.
 * - Smooth pitch modulation controls horizontal thrust vs vertical pop.
 * - Automatically queues momentum slide upon landing with reduced friction.
 */
export class LaunchAbility {
    constructor(player) {
        this.player = player;
        this.isLaunched = false;
        this.isCharging = false;
        this.chargeTime = 0;
        
        this.params = {
            baseLaunchForce: 2.35 * SCALE, // Base directional surge (~6.74 m/s, scales up to ~35 m/s)
            maxChargeTime: 1.7,            // Seconds to reach maximum charge
            maxMultiplier: 2.1,            // Total force multiplier at max charge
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
        this.isLaunched = false;
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.startLaunchCharge === 'function') {
            if (this._chargeSfx) this._chargeSfx.stop();
            this._chargeSfx = window.audioManager.startLaunchCharge();
        }
    }

    /**
     * Cancels charge without firing if released prematurely or interrupted.
     */
    cancelCharging() {
        this.isCharging = false;
        this.chargeTime = 0;
        if (this._chargeSfx) {
            this._chargeSfx.stop();
            this._chargeSfx = null;
        }
    }
    
    dispose() {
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
     * Executes the charged dash leap upon releasing Space.
     */
    executeLaunch() {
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

        this.isCharging = false;
        this.isLaunched = true;
        this.player.canJump = false;
        
        // 1. Calculate Charge Multiplier
        // Charging started after the 300ms hold gate; chargeTime accumulates continuously
        const effectiveCharge = Math.max(0, this.chargeTime);
        const maxEffective = Math.max(0.1, this.params.maxChargeTime);
        const chargeRatio = Math.min(effectiveCharge / maxEffective, 1.0);
        const multiplier = 1.0 + (chargeRatio * (this.params.maxMultiplier - 1.0));
        const totalForce = this.params.baseLaunchForce * multiplier;
        
        // 2. Get Camera Aim Direction and Pitch
        const cam = this.player.camera;
        if (cam) {
            this._tempAimDir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
            this._tempEuler.setFromQuaternion(cam.quaternion, 'YXZ');
        } else {
            this._tempAimDir.set(0, 0, -1);
            this._tempEuler.set(0, 0, 0, 'YXZ');
        }
        
        const pitch = this._tempEuler.x; // Looking forward = 0, straight up/down = +/- 1.57 (PI/2)
        
        // 3. Calculate Slide Factor based on pitch angle (looking level = 1.0, straight up/down = 0.0)
        const absPitch = Math.abs(pitch);
        const slideFactor = Math.max(0, 1.0 - (absPitch / (Math.PI / 2)));

        // 4. Apply Horizontal Boost Override & Vertical Dampener
        const horizontalBoost = 1.0 + (slideFactor * 1.5); // Up to 2.5x horizontal thrust
        const verticalDampener = 1.0 - (slideFactor * 0.4); // Reduce vertical pop by up to 40%

        this._tempAimDir.x *= totalForce * horizontalBoost;
        this._tempAimDir.z *= totalForce * horizontalBoost;

        // Ensure sufficient upward pop so the capsule clears ground geometry
        const verticalLift = Math.max(this._tempAimDir.y * verticalDampener, 3.5 * SCALE);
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

        // 7. Consume moderate stamina based on charge ratio (12 to 20)
        if (typeof this.player.consumeStamina === 'function') {
            this.player.consumeStamina(12 + chargeRatio * 8);
        }

        // 7.5 Trigger synchronized ballistic uncoil pose on the exact launch impulse frame
        if (this.player.body && typeof this.player.body.playActionPose === 'function') {
            this.player.body.playActionPose('launch_leap', Math.min(1.5, 0.75 + chargeRatio * 0.75), 1);
        }

        // 8. Fire High-Velocity Kinetic Dash Jump Particle Effect
        this._fireDashJumpParticles(multiplier);

        // 9. Audio & Visual Punch Feedback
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
        if (this.isCharging) {
            this.chargeTime += deltaTime;
            
            // Dynamic kinetic crouch coil during charge (zero-GC)
            if (this.player && this.player.body && this.player.body.physics) {
                const coilRatio = Math.min(1.0, this.chargeTime / 0.35);
                this.player.body.physics.crouchAmount = Math.max(
                    this.player.body.physics.crouchAmount,
                    coilRatio * 0.35
                );
            }

            // Real-time kinetic harmonic frequency ramp
            const maxEffective = Math.max(0.1, this.params.maxChargeTime);
            const chargeRatio = Math.min(this.chargeTime / maxEffective, 1.0);
            if (this._chargeSfx && typeof this._chargeSfx.setLevel === 'function') {
                this._chargeSfx.setLevel(chargeRatio);
            }

            // Abort charge if player stamina was depleted
            if (this.player.stamina <= 0 || this.player.isStaminaExhausted) {
                this.cancelCharging();
            }
        }
    }
}
