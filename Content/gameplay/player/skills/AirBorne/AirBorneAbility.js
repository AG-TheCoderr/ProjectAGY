import * as THREE from 'three';
import { AirBornePlatformManager } from './AirBornePlatform.js';

const STORAGE_KEY = 'agy_airborne_config';

export const DEFAULT_AIRBORNE_CONFIG = {
    propulsionMode: 'force',     // 'force' | 'velocity' | 'hybrid'
    dashForce: 55.0,             // Additive impulse force magnitude (N)
    continuousForce: 9.0,        // Sustained acceleration thrust during flight (N)
    masterSpeed: 10.0,           // Master velocity (when in velocity/hybrid mode) (m/s)
    upwardBoostMult: 0.55,       // Multiplier when aiming upward into the air
    downwardBoostMult: 1.2,      // Multiplier when aiming downward into a dive
    horizontalBoostMult: 1.4,    // Multiplier for level/forward dashes
    sustainDurationMs: 30,       // Sustained straight-line rocket propulsion (ms)
    postDashFloatSec: 0.0,       // Post-propulsion low-gravity float window (s)
    maxCharges: 3,               // Charge pips
    rechargeCooldownSec: 2.0,    // Seconds per charge pip recovery
    chainDelayMs: 20,            // Lockout delay between rapid chain dashes (ms)
    plateDistance: 0.1,          // Distance platform spawns behind launch origin (m)
    plateScale: 1.55,            // Visual scale of the psychic plate
    plateDurationSec: 1.1,       // Visual lifespan before plate disperses (s)
    plateColor: '#e1bf00'        // Hex color of the psychic disc (Gold)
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

        // 3-Charge Pool with progressive recharge
        this.maxCharges = this.params.maxCharges;
        this.charges = this.params.maxCharges;
        this.rechargeCooldown = this.params.rechargeCooldownSec;
        this.rechargeTimer = 0;

        // Dynamic State
        this._chainTimer = 0;
        this.isDashing = false;
        this._dashActiveTimer = 0;

        // Visual platform manager (Zero Sound)
        this.platformManager = new AirBornePlatformManager(8);

        // Pre-allocated scratch objects (Zero-GC)
        this._dashDir = new THREE.Vector3();
        this._platformPos = new THREE.Vector3();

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
            folder.add(p, 'propulsionMode', ['force', 'velocity', 'hybrid']).name('Propulsion Mode').onChange(onEdit),
            folder.add(p, 'dashForce', 10.0, 200.0, 1.0).name('Impulse Force (N)').onChange(onEdit),
            folder.add(p, 'continuousForce', 0.0, 150.0, 1.0).name('Continuous Thrust (N)').onChange(onEdit),
            folder.add(p, 'masterSpeed', 10.0, 150.0, 1.0).name('Master Velocity (m/s)').onChange(onEdit),
            folder.add(p, 'upwardBoostMult', 0.1, 3.5, 0.05).name('Upward Boost Mult').onChange(onEdit),
            folder.add(p, 'downwardBoostMult', 0.1, 3.5, 0.05).name('Downward Dive Mult').onChange(onEdit),
            folder.add(p, 'horizontalBoostMult', 0.1, 3.0, 0.05).name('Horizontal Boost Mult').onChange(onEdit),
            folder.add(p, 'sustainDurationMs', 0, 450, 5).name('Sustained Thrust (ms)').onChange(onEdit),
            folder.add(p, 'postDashFloatSec', 0.0, 0.8, 0.02).name('Post-Dash Float (s)').onChange(onEdit),
            folder.add(p, 'maxCharges', 1, 6, 1).name('Max Charges').onChange(onEdit),
            folder.add(p, 'rechargeCooldownSec', 0.2, 6.0, 0.1).name('Recharge Cooldown (s)').onChange(onEdit),
            folder.add(p, 'chainDelayMs', 0, 300, 5).name('Chain Delay (ms)').onChange(onEdit),
            folder.add(p, 'plateDistance', 0.0, 2.5, 0.05).name('Plate Distance (m)').onChange(onEdit),
            folder.add(p, 'plateScale', 0.2, 3.5, 0.05).name('Plate Size').onChange(onEdit),
            folder.add(p, 'plateDurationSec', 0.1, 3.0, 0.05).name('Plate Duration (s)').onChange(onEdit),
            folder.addColor(p, 'plateColor').name('Psychic Plate Color').onChange(onEdit)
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
        this._kickSide = this._kickSide === 1 ? -1 : 1;

        this.charges--;
        this._chainTimer = (this.params.chainDelayMs || 90) / 1000;
        this.isDashing = true;
        this._dashActiveTimer = 0.22;

        // 1. Exact 3D camera look direction (pitch + yaw in full 3D space)
        const cam = this.player.camera;
        if (cam) {
            this._dashDir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
        } else {
            this._dashDir.set(0, 0, -1);
        }

        // 2. Compute effective force & speed with angle-based boost multipliers
        let boost = this.params.horizontalBoostMult || 1.0;
        if (this._dashDir.y > 0.02) {
            // Upward flight: blend from horizontal to upward boost
            const upRatio = Math.min(1.0, this._dashDir.y);
            boost = THREE.MathUtils.lerp(this.params.horizontalBoostMult, this.params.upwardBoostMult, upRatio);
        } else if (this._dashDir.y < -0.02) {
            // Downward dive: blend from horizontal to downward boost
            const downRatio = Math.min(1.0, -this._dashDir.y);
            boost = THREE.MathUtils.lerp(this.params.horizontalBoostMult, this.params.downwardBoostMult, downRatio);
        }

        const effectiveSpeed = this.params.masterSpeed * boost;
        const effectiveForce = (this.params.dashForce || 65.0) * boost;
        const effectiveContinuous = (this.params.continuousForce || 35.0) * boost;
        const sustainSec = (this.params.sustainDurationMs || 140) / 1000;
        const floatSec = (this.params.postDashFloatSec || 0.20);
        const mode = this.params.propulsionMode || 'force';

        // 3. Compute platform spawn position on the OPPOSITE side of the launch
        const pPos = (this.player.body && this.player.body.physics)
            ? this.player.body.physics.position
            : (cam ? cam.position : this._platformPos);

        this._platformPos.copy(pPos);
        // Position at feet / lower-torso launch origin
        this._platformPos.y += 0.45;
        // Shift backward along opposite direction of dash vector (-dashDir)
        const dist = this.params.plateDistance || 0.65;
        this._platformPos.addScaledVector(this._dashDir, -dist);

        // 4. Spawn the angled psychic platform & replicate to multiplayer duel opponent
        const duration = this.params.plateDurationSec || 1.1;
        const scale = this.params.plateScale || 1.55;
        const color = this.params.plateColor || '#e1bf00';
        const scene = this.player.scene || (typeof window !== 'undefined' ? window.scene : null);
        if (scene) {
            this.platformManager.spawn(scene, this._platformPos, this._dashDir, duration, scale, color);
        }
        if (typeof window !== 'undefined' && window.networkManager && typeof window.networkManager.sendAirborneDash === 'function') {
            window.networkManager.sendAirborneDash(this._platformPos, this._dashDir, duration, scale, color);
        }

        // 5. Inject 3D kinetic impulse / velocity into CharacterPhysics
        if (this.player.body && this.player.body.physics) {
            const phys = this.player.body.physics;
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
                    effectiveContinuous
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

        // 5.5 Trigger synchronized psychic-plate foot-kick procedural pose on the exact launch frame
        if (this.player.body && typeof this.player.body.playActionPose === 'function') {
            this.player.body.playActionPose('airborne_kick', Math.min(1.4, 0.85 + boost * 0.25), this._kickSide || 1);
        }

        // 6. Subtle cinematic speed FOV pulse (Zero Sound)
        if (this.player.cameraSystem && typeof this.player.cameraSystem.snapFovChannel === 'function') {
            this.player.cameraSystem.snapFovChannel('airborne', 10.0, 0, 0.16);
        }

        // 7. Update HUD pips (only when AirBorne is the active mobility skill)
        const isActiveSlot = !this.player.skills || this.player.skills.activeMobilitySkillId === 'airborne';
        if (isActiveSlot && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
            window.playerHud.setTeleportCharges(this.charges, this.maxCharges);
        }

        return true;
    }

    /**
     * Advances progressive charge recharge, chain lockout, and visual platform dispersal.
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

        // Progressive charge recovery
        if (this.charges < this.maxCharges) {
            this.rechargeTimer += dt;
            while (this.rechargeTimer >= this.rechargeCooldown && this.charges < this.maxCharges) {
                this.charges++;
                this.rechargeTimer -= this.rechargeCooldown;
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

        // Update active psychic platforms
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
