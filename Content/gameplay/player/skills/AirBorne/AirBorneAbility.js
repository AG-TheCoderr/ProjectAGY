import * as THREE from 'three';
import { AirBornePlatformManager } from './AirBornePlatform.js';
import { SCALE } from '../../body/skeleton/HumanoidDefinition.js';

const STORAGE_KEY = 'agy_airborne_config_v2';

export const DEFAULT_AIRBORNE_CONFIG = {
    propulsionMode: 'ricochet',  // 'ricochet' | 'force' | 'velocity' | 'hybrid'
    dashForce: 62.0,             // Explosive kick impulse force magnitude (N)
    continuousForce: 14.0,       // Sustained straight-line bullet thrust off tile (N)
    masterSpeed: 54.0,           // Base anime wall-kick launch velocity (m/s)
    upwardBoostMult: 0.78,       // Multiplier when sky-stepping upward (~42 m/s climb)
    downwardBoostMult: 1.25,     // Multiplier when meteor-diving downward (~67 m/s plunge)
    horizontalBoostMult: 1.15,   // Multiplier for horizontal air-wall ricochet (~62 m/s)
    sustainDurationMs: 65,       // Crisp bullet-kick straight-line window off tile (ms)
    postDashFloatSec: 0.14,      // Brief anime hang-time beat to aim next tile/slash (s)
    contactBeatMs: 32,           // ~2-frame solid boot-plant contact catch before snap launch (ms)
    maxCharges: 5,               // Rapid sky-step / air-wall tile pool (1..6)
    rechargeCooldownSec: 1.35,   // Airborne charge recovery time per tile (s)
    groundRechargeSec: 0.42,     // Fast grounded tile refill per pip (s)
    chainDelayMs: 65,            // Minimum lockout between rapid tile kicks (ms)
    plateDistance: 0.22,         // Distance crystal tile spawns flush behind kicking boot (m / SCALE)
    plateScale: 1.35,            // Visual scale of the fractured golden crystal tile
    plateDurationSec: 1.35,      // Lifespan so 4-5 recent sky-step tiles trail visibly in air (s)
    plateColor: '#e1bf00'        // Radiant anime psychic gold
};

export class AirBorneAbility {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        this.player = player;

        // Load persisted tuning parameters or defaults
        this.params = { ...DEFAULT_AIRBORNE_CONFIG };
        this.loadSavedConfig();

        // 5-Charge Sky-Step Pool with fast grounded refill
        this.maxCharges = this.params.maxCharges;
        this.charges = this.params.maxCharges;
        this.rechargeCooldown = this.params.rechargeCooldownSec;
        this.rechargeTimer = 0;

        // Dynamic State & Aerial Wall-Kick Chain Tracking
        this._chainTimer = 0;
        this.chainCount = 0;          // Active consecutive tile-kick chain (1..maxCharges)
        this._chainWindowTimer = 0;   // Seconds remaining to escalate chain
        this._groundedChainReset = 0; // Grounded grace before clearing chain count
        this._kickSide = -1;          // Alternates +1 (Right boot) <-> -1 (Left boot)
        this.isDashing = false;
        this._dashActiveTimer = 0;

        // Pooled glowing fractured crystal tile manager (14 tiles -> 5-6 visible trailing sky steps!)
        this.platformManager = new AirBornePlatformManager(14);

        // Pre-allocated scratch objects (Zero-GC)
        this._dashDir = new THREE.Vector3();
        this._platformPos = new THREE.Vector3();
        this._footWorldPos = new THREE.Vector3();
        this._fxPos = { x: 0, y: 0, z: 0 };
        this._fxDir = { x: 0, y: 0, z: 0 };
        this._fxOpts = { position: this._fxPos, direction: this._fxDir, power: 1.0 };

        // Mobility skill switcher binding for GUI
        this.activeMobilityChoice = 'airborne';

        // Auto-register GUI if player already has lil-gui
        if (this.player && this.player.gui) {
            this.setupGui(this.player.gui);
        }
    }

    /**
     * Loads saved config from localStorage with fallback to defaults.
     */
    loadSavedConfig() {
        const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
        if (!storage) return;
        try {
            const raw = storage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                for (const key of Object.keys(DEFAULT_AIRBORNE_CONFIG)) {
                    if (parsed[key] !== undefined) {
                        this.params[key] = parsed[key];
                    }
                }
            }
        } catch (e) {
            console.warn('[AirBorneAbility] Could not read saved config, using defaults:', e);
        }
    }

    /**
     * Persists current config to localStorage.
     */
    saveConfig() {
        const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
        if (!storage) return;
        try {
            storage.setItem(STORAGE_KEY, JSON.stringify(this.params));
        } catch (e) {
            console.warn('[AirBorneAbility] Could not save config:', e);
        }
    }

    /**
     * Resets parameters back to default config.
     */
    resetDefaults() {
        Object.assign(this.params, DEFAULT_AIRBORNE_CONFIG);
        this.maxCharges = this.params.maxCharges;
        this.charges = Math.min(this.charges, this.maxCharges);
        this.rechargeCooldown = this.params.rechargeCooldownSec;
        this.saveConfig();
        if (this._guiControllers) {
            for (const ctrl of this._guiControllers) {
                ctrl.updateDisplay();
            }
        }
    }

    /**
     * Mounts the live tuning GUI panel in lil-gui.
     * @param {Object} parentGui
     * @returns {Object} lil-gui folder
     */
    setupGui(parentGui) {
        if (!parentGui) return null;
        if (this.guiFolder) {
            try { this.guiFolder.destroy(); } catch (_) {}
        }

        const folder = parentGui.addFolder('AirBorne Platform Dash (E)');
        const p = this.params;
        const onEdit = () => {
            this.maxCharges = Math.round(p.maxCharges);
            this.charges = Math.min(this.charges, this.maxCharges);
            this.rechargeCooldown = p.rechargeCooldownSec;
            this.saveConfig();
        };

        this._guiControllers = [
            folder.add(p, 'propulsionMode', ['ricochet', 'force', 'velocity', 'hybrid']).name('Propulsion Mode').onChange(onEdit),
            folder.add(p, 'dashForce', 10.0, 200.0, 1.0).name('Kick Impulse (N)').onChange(onEdit),
            folder.add(p, 'continuousForce', 0.0, 150.0, 1.0).name('Continuous Thrust (N)').onChange(onEdit),
            folder.add(p, 'masterSpeed', 10.0, 120.0, 1.0).name('Launch Velocity (m/s)').onChange(onEdit),
            folder.add(p, 'upwardBoostMult', 0.2, 2.5, 0.05).name('Sky-Step Up Mult').onChange(onEdit),
            folder.add(p, 'downwardBoostMult', 0.2, 2.5, 0.05).name('Meteor Dive Mult').onChange(onEdit),
            folder.add(p, 'horizontalBoostMult', 0.2, 2.5, 0.05).name('Air-Wall Ricochet Mult').onChange(onEdit),
            folder.add(p, 'sustainDurationMs', 0, 300, 5).name('Bullet Sustain (ms)').onChange(onEdit),
            folder.add(p, 'postDashFloatSec', 0.0, 0.6, 0.02).name('Apex Hang-Time (s)').onChange(onEdit),
            folder.add(p, 'contactBeatMs', 0, 80, 2).name('Boot Plant Beat (ms)').onChange(onEdit),
            folder.add(p, 'maxCharges', 1, 6, 1).name('Max Tile Charges').onChange(onEdit),
            folder.add(p, 'rechargeCooldownSec', 0.2, 5.0, 0.05).name('Air Recharge (s)').onChange(onEdit),
            folder.add(p, 'groundRechargeSec', 0.1, 3.0, 0.02).name('Ground Refill (s)').onChange(onEdit),
            folder.add(p, 'chainDelayMs', 0, 250, 5).name('Chain Lockout (ms)').onChange(onEdit),
            folder.add(p, 'plateDistance', 0.0, 1.5, 0.02).name('Boot Offset').onChange(onEdit),
            folder.add(p, 'plateScale', 0.3, 3.0, 0.05).name('Tile Size').onChange(onEdit),
            folder.add(p, 'plateDurationSec', 0.2, 3.0, 0.05).name('Tile Trail Life (s)').onChange(onEdit),
            folder.addColor(p, 'plateColor').name('Crystal Tile Color').onChange(onEdit)
        ];

        // Active mobility switcher (toggle between Airborne Dash and Teleport on E)
        folder.add(this, 'activeMobilityChoice', ['airborne', 'teleport']).name('Active Skill on [E]').onChange(choice => {
            if (this.player && this.player.skills && typeof this.player.skills.setActiveMobilitySkill === 'function') {
                this.player.skills.setActiveMobilitySkill(choice);
                const activeSkill = this.player.skills.getActiveMobilitySkill();
                if (typeof window !== 'undefined' && window.playerHud) {
                    if (activeSkill && typeof window.playerHud.setTeleportCharges === 'function') {
                        window.playerHud.setTeleportCharges(activeSkill.charges, activeSkill.maxCharges);
                    }
                    if (typeof window.playerHud.showToast === 'function') {
                        window.playerHud.showToast(`MOBILITY: ${choice === 'airborne' ? 'AIRBORNE DASH' : 'SPATIAL TELEPORT'}`);
                    }
                }
            }
        });

        // Trigger buttons
        folder.add(this, 'execute').name('>> Test Dash Now <<');
        folder.add(this, 'resetDefaults').name('Reset to Defaults');
        folder.close();

        this.guiFolder = folder;
        return folder;
    }

    /**
     * Executes the omnidirectional psychic dash.
     * Launches the player straight in the 3D camera look direction and spawns
     * a perpendicular psychic plate on the exact opposite side of the launch.
     * @returns {boolean} Whether activation succeeded
     */
    execute() {
        if (!this.player || !this.player.isControlActive) return false;
        const ac = this.player.actionCoordinator;
        if (ac && !ac.canPerform('mobility')) return false;
        if (this.charges <= 0) return false;
        if (this._chainTimer > 0) return false;

        if (ac) {
            ac.cancelConflictingActions('mobility_cancel');
        }
        // Alternate kicking boot every sky-step / air-wall kick (+1 Right boot <-> -1 Left boot)
        this._kickSide = this._kickSide === 1 ? -1 : 1;

        // Escalate consecutive aerial chain (1 -> maxCharges) within rhythm window
        if (this._chainWindowTimer > 0) {
            this.chainCount = Math.min(this.maxCharges, this.chainCount + 1);
        } else {
            this.chainCount = 1;
        }
        this._chainWindowTimer = 1.45;
        this._groundedChainReset = 0;

        this.charges--;
        this._chainTimer = (this.params.chainDelayMs ?? 65) / 1000;
        this.isDashing = true;
        this._dashActiveTimer = 0.24;

        // 1. Exact 3D camera look direction (pitch + yaw in full 3D space)
        const cam = this.player.camera;
        if (cam) {
            this._dashDir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
        } else {
            this._dashDir.set(0, 0, -1);
        }

        // 2. Compute effective force & speed with angle-based + chain-escalation multipliers
        const horizMult = this.params.horizontalBoostMult ?? 1.15;
        const upMult = this.params.upwardBoostMult ?? 0.78;
        const downMult = this.params.downwardBoostMult ?? 1.25;
        let boost = horizMult;
        if (this._dashDir.y > 0.02) {
            const upRatio = Math.min(1.0, this._dashDir.y);
            boost = THREE.MathUtils.lerp(horizMult, upMult, upRatio);
        } else if (this._dashDir.y < -0.02) {
            const downRatio = Math.min(1.0, -this._dashDir.y);
            boost = THREE.MathUtils.lerp(horizMult, downMult, downRatio);
        }
        // Subtle escalating momentum across chained kicks (1.00 -> 1.17x on Chain 5 finisher!)
        const chainBonus = 1.0 + Math.min(4, Math.max(0, this.chainCount - 1)) * 0.042;
        const totalBoost = boost * chainBonus;

        const effectiveSpeed = (this.params.masterSpeed ?? 54.0) * totalBoost;
        const effectiveForce = (this.params.dashForce ?? 62.0) * totalBoost;
        const effectiveContinuous = (this.params.continuousForce ?? 14.0) * totalBoost;
        const sustainSec = (this.params.sustainDurationMs ?? 65) / 1000;
        const floatSec = this.params.postDashFloatSec ?? 0.14;
        const contactHoldSec = (this.params.contactBeatMs ?? 32) / 1000;
        const mode = this.params.propulsionMode || 'ricochet';

        // 3. Compute exact crystal tile spawn flush against the kicking boot (scaled cleanly to SCALE)
        const body = this.player.body;
        const phys = body ? body.physics : null;
        const skel = body ? body.skeleton : null;
        const pPos = phys ? phys.position : (cam ? cam.position : this._platformPos);

        const kickBoneName = this._kickSide > 0 ? 'footR' : 'footL';
        const kickBone = skel && typeof skel.getBone === 'function' ? skel.getBone(kickBoneName) : null;
        if (kickBone) {
            if (skel.root) skel.root.updateMatrixWorld(true);
            kickBone.getWorldPosition(this._footWorldPos);
            // Sanity guard: keep tile anchored cleanly near character even on uninitialized rigs
            if (this._footWorldPos.distanceToSquared(pPos) <= (2.4 * SCALE) * (2.4 * SCALE)) {
                this._platformPos.copy(this._footWorldPos);
            } else {
                this._platformPos.copy(pPos);
                this._platformPos.y += 0.24 * SCALE;
            }
        } else {
            this._platformPos.copy(pPos);
            this._platformPos.y += 0.24 * SCALE;
        }
        // Offset flush against kicking sole opposite the launch vector (-dashDir)
        const dist = (this.params.plateDistance ?? 0.22) * SCALE * 0.45;
        this._platformPos.addScaledVector(this._dashDir, -dist);
        // When sky-stepping steep upward, nudge tile cleanly directly under the sole
        if (this._dashDir.y > 0.35) {
            this._platformPos.y -= 0.08 * SCALE;
        }

        // Compute directional pose cues relative to character facing (for wall-ricochet bank vs sky-step vs dive)
        let dashLateral = 0.0;
        if (phys) {
            const sinY = Math.sin(phys.yaw);
            const cosY = Math.cos(phys.yaw);
            // Character Left is (+cosY, 0, -sinY), Right is (-cosY, 0, +sinY)
            dashLateral = THREE.MathUtils.clamp(this._dashDir.x * cosY - this._dashDir.z * sinY, -1.0, 1.0);
        }

        // 4. Spawn fractured golden crystal tile & replicate to multiplayer opponent
        const duration = this.params.plateDurationSec ?? 1.35;
        const scale = (this.params.plateScale ?? 1.35) * (1.0 + Math.min(4, this.chainCount - 1) * 0.045);
        const color = this.params.plateColor || '#e1bf00';
        const scene = this.player.scene || (typeof window !== 'undefined' ? window.scene : null);
        if (scene) {
            this.platformManager.spawn(scene, this._platformPos, this._dashDir, duration, scale, color, this.chainCount);
        }
        if (typeof window !== 'undefined' && window.networkManager && typeof window.networkManager.sendAirborneDash === 'function') {
            window.networkManager.sendAirborneDash(this._platformPos, this._dashDir, duration, scale, color, this.chainCount);
        }

        // 5. Inject solid wall-ricochet 3D kinetic launch into CharacterPhysics
        if (phys) {
            if (typeof phys.alignToAim === 'function') {
                phys.alignToAim(0.22);
            }
            if (typeof phys.applyDirectional3DDash === 'function') {
                phys.applyDirectional3DDash(
                    this._dashDir.x,
                    this._dashDir.y,
                    this._dashDir.z,
                    effectiveSpeed,
                    sustainSec,
                    floatSec,
                    mode,
                    effectiveForce,
                    effectiveContinuous,
                    contactHoldSec
                );
            } else if (typeof phys.applyDashSurge === 'function') {
                phys.applyDashSurge(this._dashDir.x, this._dashDir.z, effectiveSpeed);
                phys.velocity.y = this._dashDir.y * effectiveSpeed;
                phys.grounded = false;
            }
            if (this.player.velocity) {
                this.player.velocity.copy(phys.velocity);
            }
        }

        // 5.5 Trigger synchronized 3D-aware alternating boot wall-kick / sky-step pose
        if (body && typeof body.playActionPose === 'function') {
            body.playActionPose(
                'airborne_kick',
                Math.min(1.45, 0.90 + totalBoost * 0.22),
                this._kickSide,
                this._dashDir.y,
                dashLateral
            );
        }

        // 6. Snappy anime camera delay-whip, FOV snap & lateral roll kick
        if (this.player.cameraSystem) {
            if (typeof this.player.cameraSystem.triggerAirborneKick === 'function') {
                this.player.cameraSystem.triggerAirborneKick(this._kickSide, this.chainCount, this._dashDir.y, dashLateral);
            } else if (typeof this.player.cameraSystem.snapFovChannel === 'function') {
                this.player.cameraSystem.snapFovChannel('airborne', 10.0, 0, 0.16);
            }
        }

        // 6.5 Procedural two-layer anime SFX (crystal tile lock-in + rising sonic air-crack)
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playAirborneKick === 'function') {
            window.audioManager.playAirborneKick(this.chainCount, Math.min(1.35, totalBoost * 0.85));
        }

        // 6.6 GPU Particle kick-off air burst & golden sparks spraying off the fractured tile!
        if (typeof window !== 'undefined' && window.particleSystem && typeof window.particleSystem.fire === 'function') {
            this._fxPos.x = this._platformPos.x;
            this._fxPos.y = this._platformPos.y;
            this._fxPos.z = this._platformPos.z;
            this._fxDir.x = this._dashDir.x;
            this._fxDir.y = this._dashDir.y;
            this._fxDir.z = this._dashDir.z;
            this._fxOpts.power = 0.65 + Math.min(4, this.chainCount - 1) * 0.12;
            try {
                window.particleSystem.fire('dashJump', this._fxOpts);
                // Backward heel spark spray off the tile face
                this._fxDir.x = -this._dashDir.x;
                this._fxDir.y = -this._dashDir.y;
                this._fxDir.z = -this._dashDir.z;
                this._fxOpts.power = 0.55 + Math.min(4, this.chainCount - 1) * 0.14;
                window.particleSystem.fire('swordSpark', this._fxOpts);
            } catch (_) {}
        }

        // 7. Update HUD pips (only when AirBorne is the active mobility skill)
        const isActiveSlot = !this.player.skills || this.player.skills.activeMobilitySkillId === 'airborne';
        if (isActiveSlot && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
            window.playerHud.setTeleportCharges(this.charges, this.maxCharges);
        }

        return true;
    }

    /**
     * Advances smart ground/air charge recovery, aerial chain rhythm window, and fractured tile dispersal.
     * Zero-GC update loop.
     * @param {number} dt
     */
    update(dt) {
        if (this._chainTimer > 0) {
            this._chainTimer = Math.max(0, this._chainTimer - dt);
        }

        if (this._dashActiveTimer > 0) {
            this._dashActiveTimer = Math.max(0, this._dashActiveTimer - dt);
            if (this._dashActiveTimer <= 0) {
                this.isDashing = false;
            }
        }

        const isGrounded = Boolean(this.player?.body?.physics?.grounded);
        if (this._chainWindowTimer > 0) {
            this._chainWindowTimer = Math.max(0, this._chainWindowTimer - dt);
            if (this._chainWindowTimer <= 0) {
                this.chainCount = 0;
            }
        }
        if (isGrounded && !this.isDashing) {
            this._groundedChainReset += dt;
            if (this._groundedChainReset > 0.16) {
                this.chainCount = 0;
                this._chainWindowTimer = 0;
            }
        } else {
            this._groundedChainReset = 0;
        }

        // Smart ground vs. air progressive charge recovery (fast refill once feet touch ground!)
        const airCd = Math.max(0.15, this.params.rechargeCooldownSec ?? 1.35);
        const groundCd = Math.max(0.08, this.params.groundRechargeSec ?? 0.42);
        const activeCd = isGrounded ? groundCd : airCd;
        this.rechargeCooldown = activeCd;

        if (this.charges < this.maxCharges) {
            // Normalize progress cleanly across ground/air speed shifts
            this.rechargeTimer += dt / activeCd;
            while (this.rechargeTimer >= 1.0 && this.charges < this.maxCharges) {
                this.charges++;
                this.rechargeTimer -= 1.0;
                const isActiveSlot = !this.player || !this.player.skills || this.player.skills.activeMobilitySkillId === 'airborne';
                if (isActiveSlot && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
                    window.playerHud.setTeleportCharges(this.charges, this.maxCharges);
                }
            }
            if (this.charges >= this.maxCharges) {
                this.rechargeTimer = 0;
            }
        } else {
            this.rechargeTimer = 0;
        }

        // Update active fractured crystal tiles
        this.platformManager.update(dt);
    }

    /**
     * Cleans up pooled platforms, GUI folders, and dereferences scene.
     */
    dispose() {
        if (this.guiFolder) {
            try { this.guiFolder.destroy(); } catch (_) {}
            this.guiFolder = null;
        }
        this.platformManager.dispose();
        this.player = null;
    }
}
