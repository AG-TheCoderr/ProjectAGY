import * as THREE from 'three';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';

export class TeleportAbility {
    constructor(player) {
        this.player = player;
        this.distance = 6.0; // 6 blocks (units) away
        
        // 3-Charge Pool with progressive recharge
        this.maxCharges = 3;
        this.charges = 3;
        this.rechargeCooldown = 2.2; // seconds per charge
        this.rechargeTimer = 0;
        
        this.params = {
            warpFov: 124,
            warpAnamorphic: 1.24,
            recoveryTime: 310,
            flashBrightness: 2.7,
            flashSaturation: 0.0,
            flashRecoveryTime: 1175
        };
        
        if (this.player.gui) {
            this.teleportFolder = this.player.gui.addFolder('Teleport FX');
            const folder = this.teleportFolder;
            folder.add(this.params, 'warpFov', 30, 180, 1).name('Warp FOV');
            folder.add(this.params, 'warpAnamorphic', 0.1, 5.0, 0.01).name('Anamorphic Stretch/Shrink');
            folder.add(this.params, 'recoveryTime', 100, 2000, 10).name('Recovery Time (ms)');
            folder.add(this.params, 'flashBrightness', 1.0, 5.0, 0.1).name('Flash Brightness');
            folder.add(this.params, 'flashSaturation', 0.0, 1.0, 0.01).name('Flash Saturation');
            folder.add(this.params, 'flashRecoveryTime', 50, 2000, 5).name('Flash Recovery (ms)');
            folder.close();
        }

        // Cached allocation-friendly vectors and raycaster
        this._teleRay = new THREE.Raycaster();
        this._teleRay.firstHitOnly = true;
        this._teleRay.far = 8.0; // Clamped to immediate arrival ground check instead of searching to infinity
        this._teleRayOrigin = new THREE.Vector3();
        this._teleRayDir = new THREE.Vector3(0, -1, 0);
        this._forward = new THREE.Vector3();
        this._right = new THREE.Vector3();
        this._direction = new THREE.Vector3();
        this._teleIntersects = [];
        
        // Ghost pool
        this._ghostSource = null;
        this._ghostPool = [];
        this.ghostMat = new THREE.MeshBasicMaterial({
            color: 0xffac51, // Sunset orange
            transparent: true,
            opacity: 0.6,
            blending: THREE.AdditiveBlending,
            depthWrite: false
        });
        
        this._endSwordPos = new THREE.Vector3();
        this._endSwordQuat = new THREE.Quaternion();
        this._endSwordScale = new THREE.Vector3();
        this._deltaPos = new THREE.Vector3();
        this._startSwordPos = new THREE.Vector3();
        this._startPos = new THREE.Vector3();
        this._endPos = new THREE.Vector3();
        this.isTeleporting = false;
    }

    dispose() {
        // Cancel the state-machine animation (new system — no rAF handle needed).
        // update() guards on `this._animElapsed === undefined`, so clearing it is the cancel.
        this._animElapsed = undefined;
        this._animFovDone = true;

        this.isTeleporting = false;
        if (typeof window !== 'undefined' && window.visualManager && typeof window.visualManager.setTeleportEffect === 'function') {
            window.visualManager.setTeleportEffect(1.0, 1.0);
        }
        if (this.player?.cameraSystem && typeof this.player.cameraSystem.clearFovChannel === 'function') {
            this.player.cameraSystem.clearFovChannel('teleport');
        }
        if (this.player && this.player.camera) {
            const hasWin = typeof window !== 'undefined';
            const baseFov = (hasWin && window.visualManager && window.visualManager.params && window.visualManager.params.fov)
                ? window.visualManager.params.fov
                : 105;
            const anamorphic = (hasWin && window.visualManager && window.visualManager.params && window.visualManager.params.anamorphic)
                ? window.visualManager.params.anamorphic
                : 1.26;
            const aspectWidth = hasWin ? window.innerWidth : 1920;
            const aspectHeight = hasWin ? window.innerHeight : 1080;
            this.player.camera.fov = baseFov;
            this.player.camera.aspect = (aspectWidth / aspectHeight) * anamorphic;
            this.player.camera.updateProjectionMatrix();
        }
        if (this.ghostMat) this.ghostMat.dispose();
        if (this._fallbackGeo) this._fallbackGeo.dispose();
        if (this._fallbackMat) this._fallbackMat.dispose();
        if (this._fallbackMesh) this.player.scene.remove(this._fallbackMesh);
        
        for (let shadow of this._ghostPool) {
            this.player.scene.remove(shadow);
        }
        this._ghostPool = [];

        if (this.teleportFolder && typeof this.teleportFolder.destroy === 'function') {
            this.teleportFolder.destroy();
            this.teleportFolder = null;
        }
    }

    execute() {
        if (!this.player.isControlActive) return false;
        const ac = this.player.actionCoordinator;
        if (ac && !ac.canPerform('mobility')) return false;
        
        // Require at least 1 charge
        if (this.charges <= 0) return false;

        // Prevent spamming E which breaks the FOV/Aspect base states
        if (this.isTeleporting) return false;
        if (ac) {
            ac.cancelConflictingActions('mobility_cancel');
        }
        this.isTeleporting = true;
        if (this.player.body && typeof this.player.body.playActionPose === 'function') {
            this.player.body.playActionPose('teleport_blink', 1.0, 1);
        }

        this.charges--;

        // Get the direction based on WASD input
        this.player.camera.getWorldDirection(this._forward);
        this._forward.y = 0;
        if (this._forward.lengthSq() < 1e-6) {
            // Looking straight up or down: derive forward from body facing (+Z at yaw=0)
            const yaw = (this.player.body && this.player.body.physics) ? this.player.body.physics.yaw : 0;
            this._forward.set(Math.sin(yaw), 0, Math.cos(yaw));
        } else {
            this._forward.normalize();
        }
        
        this._right.set(1, 0, 0).applyQuaternion(this.player.camera.quaternion);
        this._right.y = 0;
        if (this._right.lengthSq() < 1e-6) {
            this._right.set(this._forward.z, 0, -this._forward.x);
        } else {
            this._right.normalize();
        }
        
        this._direction.set(0, 0, 0);
        let isMoving = false;
        
        if (this.player.keys.w) { this._direction.add(this._forward); isMoving = true; }
        if (this.player.keys.s) { this._direction.sub(this._forward); isMoving = true; }
        if (this.player.keys.d) { this._direction.add(this._right); isMoving = true; }
        if (this.player.keys.a) { this._direction.sub(this._right); isMoving = true; }

        const mc = this.player.mobileControls;
        if (!isMoving && mc && mc.visible && (Math.abs(mc.moveX) > 0.1 || Math.abs(mc.moveY) > 0.1)) {
            this._direction.addScaledVector(this._forward, mc.moveY);
            this._direction.addScaledVector(this._right, mc.moveX);
            isMoving = true;
        }
        
        if (!isMoving || this._direction.lengthSq() < 0.0001) {
            this._direction.copy(this._forward);
        } else {
            this._direction.normalize();
        }

        // Emit SKILL_TELEPORT AFTER _direction is computed so listeners receive the current blink vector
        const isActiveSlot = !this.player.skills || this.player.skills.activeMobilitySkillId === 'teleport';
        if (eventBus.hasListeners(GameEvents.SKILL_TELEPORT)) {
            eventBus.emit(GameEvents.SKILL_TELEPORT, this.player.camera.position, this._direction, isActiveSlot ? this.charges : undefined);
        } else {
            if (isActiveSlot && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
                window.playerHud.setTeleportCharges(this.charges, this.maxCharges);
            }
            if (typeof window !== 'undefined' && window.audioManager) {
                window.audioManager.playTeleport();
            }
        }

        // --- FOV & Anamorphic Warp Setup ---
        const baseFov = (window.visualManager && window.visualManager.params && window.visualManager.params.fov)
            ? window.visualManager.params.fov
            : (this.player.camera ? this.player.camera.fov : 105);
        const anamorphic = (window.visualManager && window.visualManager.params && window.visualManager.params.anamorphic)
            ? window.visualManager.params.anamorphic
            : 1.26;
        const baseAspect = (window.innerWidth / window.innerHeight) * anamorphic;
        
        const warpFov = this.params.warpFov;
        const warpAspect = baseAspect * this.params.warpAnamorphic;
        
        const warpBrightness = this.params.flashBrightness;
        const warpSaturation = this.params.flashSaturation;
        
        this.isTeleporting = true;
        if (this.player.cameraSystem && typeof this.player.cameraSystem.snapFovChannel === 'function') {
            const activeBase = (this.player.cameraSystem.mode === 'THIRD_PERSON') ? this.player.cameraSystem.thirdPersonFov : baseFov;
            this.player.cameraSystem.snapFovChannel('teleport', warpFov - activeBase, 0, 0.16);
        } else {
            this.player.camera.fov = warpFov;
            this.player.camera.aspect = warpAspect;
            this.player.camera.updateProjectionMatrix();
        }

        // Save start position for the trail / shadows
        const startX = this.player.body ? this.player.body.physics.position.x : this.player.camera.position.x;
        const startY = this.player.body ? this.player.body.physics.position.y : this.player.playerY;
        const startZ = this.player.body ? this.player.body.physics.position.z : this.player.camera.position.z;
        this._startPos.set(startX, startY + (this.player.eyeLevelOffset || 1.4), startZ);

        // Calculate target positions
        let targetX = startX + this._direction.x * this.distance;
        let targetY = (this.player.body ? startY : this.player.playerY) + this._direction.y * this.distance;
        let targetZ = startZ + this._direction.z * this.distance;

        // Respect Map Boundaries during teleport
        const mapLimit = window.envParams ? window.envParams.mapLimit : 98.0; 
        if (targetX > mapLimit) targetX = mapLimit;
        if (targetX < -mapLimit) targetX = -mapLimit;
        if (targetZ > mapLimit) targetZ = mapLimit;
        if (targetZ < -mapLimit) targetZ = -mapLimit;

        // Collision Check: Don't teleport under the ground
        if (this.player.collidables && this.player.collidables.length > 0) {
            const checkOriginY = (this.player.body ? targetY : targetY - this.player.eyeLevelOffset) + 25.0;
            this._teleRayOrigin.set(targetX, checkOriginY, targetZ);
            this._teleRay.set(this._teleRayOrigin, this._teleRayDir);
            this._teleRay.far = 80.0;
            this._teleIntersects.length = 0;
            this._teleRay.intersectObjects(this.player.collidables, false, this._teleIntersects);
            const intersects = this._teleIntersects;
            if (intersects.length > 0) {
                const groundHeight = intersects[0].point.y;
                if (this.player.body) {
                    if (targetY < groundHeight) {
                        targetY = groundHeight;
                    }
                } else {
                    const minEyeHeight = groundHeight + this.player.eyeLevelOffset;
                    if (targetY < minEyeHeight) {
                        targetY = minEyeHeight;
                    }
                }
            }
        }

        if (this.player.body) {
            this.player.body.teleport(targetX, targetY, targetZ);
            this.player.body.applyDashSurge(this._direction.x, this._direction.z);
            this.player.playerY = targetY;
            if (this.player.capsule) {
                this.player.capsule.position.set(targetX, targetY + this.player.capsuleOffset, targetZ);
            }
            this._endPos.set(targetX, targetY + (this.player.eyeLevelOffset || 1.4), targetZ);
        } else {
            this.player.playerY = targetY;
            this.player.camera.position.x = targetX;
            this.player.camera.position.y = this.player.playerY;
            this.player.camera.position.z = targetZ;
            this._endPos.copy(this.player.camera.position);
            this.player.camera.updateMatrixWorld(true);
        }

        // Trigger Combat Juice screen-space shockwave ring & lens warp
        if (typeof window !== 'undefined' && window.combatJuice && typeof window.combatJuice.trigger === 'function') {
            window.combatJuice.trigger('teleport');
        }

        // Trigger GPU instanced teleport particle burst (from origin to destination)
        if (typeof window !== 'undefined' && window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
            window.particleIntegration.fire('teleport', {
                from: this._startPos,
                to: this._endPos
            });
        }

        // Notify authoritative multiplayer validator of authorized blink/teleport
        if (window.networkManager && typeof window.networkManager.sendTeleport === 'function') {
            window.networkManager.sendTeleport({
                x: targetX,
                y: this.player.body ? targetY : (this.player.playerY - this.player.capsuleOffset),
                z: targetZ
            });
        }
        
        // Break sword trail instantly on teleport so no ribbon draws across the map
        if (this.player.slashAbility && this.player.slashAbility.trail && typeof this.player.slashAbility.trail.breakTrail === 'function') {
            this.player.slashAbility.trail.breakTrail();
        }

        let shadowActive = false;
        let trailActive = false;
        
        const teleportDistance = this._startPos.distanceTo(this._endPos);
        
        const originalSword = (this.player.slashAbility && this.player.slashAbility.sword);
        if (originalSword) {
            shadowActive = true;
            
            // Rebuild ghost pool if grabbing a new object
            if (this._ghostSource !== originalSword) {
                for (let shadow of this._ghostPool) {
                    this.player.scene.remove(shadow);
                }
                this._ghostPool = [];
                this._ghostSource = originalSword;
                
                for (let i = 0; i < 4; i++) {
                    const shadow = originalSword.clone();
                    shadow.userData = {};
                    shadow.traverse((child) => {
                        if (child.isMesh) {
                            child.material = this.ghostMat;
                            child.castShadow = false;
                            child.receiveShadow = false;
                        }
                    });
                    shadow.visible = false;
                    this.player.scene.add(shadow);
                    this._ghostPool.push(shadow);
                }
            }
            
            this._endSwordPos.set(0, 0, 0);
            this._endSwordQuat.identity();
            this._endSwordScale.set(1, 1, 1);
            
            originalSword.updateMatrixWorld(true);
            originalSword.getWorldPosition(this._endSwordPos);
            originalSword.getWorldQuaternion(this._endSwordQuat);
            originalSword.getWorldScale(this._endSwordScale);
            
            this._deltaPos.subVectors(this._endPos, this._startPos);
            this._startSwordPos.copy(this._endSwordPos).sub(this._deltaPos);
            
            for (let i = 0; i < 4; i++) {
                const t = (i + 1) / 5;
                const shadow = this._ghostPool[i];
                shadow.position.copy(this._startSwordPos).lerp(this._endSwordPos, t);
                shadow.quaternion.copy(this._endSwordQuat);
                shadow.scale.copy(this._endSwordScale);
                shadow.visible = true;
            }
            
            this.ghostMat.opacity = 0.6;
        } else {
            if (teleportDistance > 0.1) {
                trailActive = true;
                if (!this._fallbackMesh) {
                    this._fallbackGeo = new THREE.CylinderGeometry(0.1, 0.02, 1.0, 8);
                    this._fallbackGeo.rotateX(Math.PI / 2);
                    this._fallbackMat = new THREE.MeshBasicMaterial({ 
                        color: 0x00ffff, transparent: true, opacity: 0.8,
                        blending: THREE.AdditiveBlending, depthWrite: false
                    });
                    this._fallbackMesh = new THREE.Mesh(this._fallbackGeo, this._fallbackMat);
                    this.player.scene.add(this._fallbackMesh);
                }
                this._fallbackMesh.scale.set(1, 1, teleportDistance);
                this._fallbackMesh.position.copy(this._startPos).lerp(this._endPos, 0.5);
                this._fallbackMesh.lookAt(this._endPos);
                this._fallbackMesh.visible = true;
                this._fallbackMat.opacity = 0.8;
            }
        }
        
        // --- Animation State Setup (driven by update(deltaTime), not rAF) ---
        // Store all animation parameters as instance state so update() can read them.
        this._animElapsed = 0;          // Total game-time elapsed since teleport
        this._animFovDuration = this.params.recoveryTime / 1000;
        this._animFlashDuration = this.params.flashRecoveryTime / 1000;
        this._animWarpFov = warpFov;
        this._animWarpAspect = warpAspect;
        this._animBaseAspect = baseAspect;
        this._animBaseFov = baseFov;
        this._animWarpBrightness = warpBrightness;
        this._animWarpSaturation = warpSaturation;
        this._animShadowActive = shadowActive;
        this._animTrailActive = trailActive;
        this._animTeleportDistance = teleportDistance;
        this._animFovDone = false;
        return true;
    }

    /**
     * Called every frame by Player.js update(). Drives the teleport animation
     * using game-delta time so it is fully pausable and frame-rate independent.
     */
    update(deltaTime) {
        // 1. Charge Recharge System (Ticks every frame regardless of animation state)
        if (this.charges < this.maxCharges) {
            this.rechargeTimer += deltaTime;
            while (this.rechargeTimer >= this.rechargeCooldown && this.charges < this.maxCharges) {
                this.rechargeTimer -= this.rechargeCooldown;
                this.charges = Math.min(this.maxCharges, this.charges + 1);
                const isActiveSlot = !this.player || !this.player.skills || this.player.skills.activeMobilitySkillId === 'teleport';
                if (isActiveSlot) {
                    if (eventBus.hasListeners(GameEvents.SKILL_TELEPORT)) {
                        eventBus.emit(GameEvents.SKILL_TELEPORT, null, null, this.charges);
                    } else if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
                        window.playerHud.setTeleportCharges(this.charges, this.maxCharges);
                    }
                }
            }
        } else {
            this.rechargeTimer = 0;
        }

        // Guard: only run while an animation is active.
        // Do NOT guard on isTeleporting — it's cleared when FOV recovers, but
        // shadow and trail effects may still need several more frames to finish fading.
        if (this._animElapsed === undefined) return;

        this._animElapsed += deltaTime;
        const elapsed = this._animElapsed;

        const fovProgress   = Math.min(elapsed / this._animFovDuration, 1.0);
        const flashProgress = Math.min(elapsed / this._animFlashDuration, 1.0);

        const isSprinting  = (this.player.sprintAbility && this.player.sprintAbility.isActuallySprinting);
        const sprintBoost  = isSprinting
            ? (this.player.sprintAbility.params.sprintFovBoost !== undefined ? this.player.sprintAbility.params.sprintFovBoost : 13)
            : 0;
        const macroOffset = (this.player.slashAbility && this.player.slashAbility.macroPlayer && this.player.slashAbility.macroPlayer.currentFovKickOffset) || 0;
        const punchOffset = (typeof window !== 'undefined' && window.visualManager && window.visualManager.currentFovPunchOffset) || 0;
        const targetEndFov = this._animBaseFov + sprintBoost + macroOffset + punchOffset;

        if (this.player.cameraSystem) {
            if (fovProgress >= 1.0 && !this._animFovDone) {
                this.isTeleporting = false;
                this._animFovDone = true;
                if (typeof this.player.cameraSystem.clearFovChannel === 'function') {
                    this.player.cameraSystem.clearFovChannel('teleport');
                }
            }
        } else {
            if (fovProgress >= 1.0 && !this._animFovDone) {
                this.player.camera.fov = targetEndFov;
                this.player.camera.aspect = this._animBaseAspect;
                this.player.camera.updateProjectionMatrix();
                this.isTeleporting = false;
                this._animFovDone = true;
            }

            if (!this._animFovDone) {
                const easeOutFov = 1 - Math.pow(1 - fovProgress, 3);
                this.player.camera.fov    = this._animWarpFov + (targetEndFov - this._animWarpFov) * easeOutFov;
                this.player.camera.aspect = this._animWarpAspect + (this._animBaseAspect - this._animWarpAspect) * easeOutFov;
                this.player.camera.updateProjectionMatrix();
            }
        }

        if (window.visualManager) {
            const easeOutFlash    = 1 - Math.pow(1 - flashProgress, 4);
            const currentBrightness = this._animWarpBrightness + (1.0 - this._animWarpBrightness) * easeOutFlash;
            const currentSaturation = this._animWarpSaturation + (1.0 - this._animWarpSaturation) * easeOutFlash;
            window.visualManager.setTeleportEffect(currentSaturation, currentBrightness);
        }

        let shadowsDone = !this._animShadowActive;
        if (this._animShadowActive) {
            const shadowProgress = Math.min(elapsed / 2.0, 1.0);
            if (shadowProgress >= 1.0) {
                for (let s of this._ghostPool) s.visible = false;
                shadowsDone = true;
            } else {
                this.ghostMat.opacity = 0.6 * (1.0 - Math.pow(shadowProgress, 1.5));
            }
        }

        let trailDone = !this._animTrailActive;
        if (this._animTrailActive) {
            const trailProgress = Math.min(elapsed / 0.4, 1.0);
            if (trailProgress >= 1.0) {
                if (this._fallbackMesh) this._fallbackMesh.visible = false;
                trailDone = true;
            } else {
                if (this._fallbackMat) this._fallbackMat.opacity = 0.8 * (1.0 - Math.pow(trailProgress, 2));
                if (this._fallbackMesh) {
                    const scale = 1.0 - trailProgress;
                    this._fallbackMesh.scale.set(scale, scale, this._animTeleportDistance);
                }
            }
        }

        // All animations complete — clean up
        if (this._animFovDone && flashProgress >= 1.0 && shadowsDone && trailDone) {
            if (window.visualManager) window.visualManager.setTeleportEffect(1.0, 1.0);
            this._animElapsed = undefined;
        }
    }
}
