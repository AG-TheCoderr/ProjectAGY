import * as THREE from 'three';
import { AirBornePlatformManager } from './AirBornePlatform.js';
import { SCALE } from '../../body/skeleton/HumanoidDefinition.js';

const STORAGE_KEY = 'agy_airborne_config_v3';

export const DEFAULT_AIRBORNE_CONFIG = {
    propulsionMode: 'redirect',  // 'redirect' | 'ricochet' | 'force' | 'velocity' | 'hybrid'
    momentumPreserve: 0.96,      // Fraction of earned 3D speed conserved & redirected (0.5..1.15)
    minRedirectSpeed: 20.0,      // Modest tactical sidestep/bank floor when triggered from low speed (m/s)
    maxRedirectSpeed: 52.0,      // Upper cap on redirected momentum speed (m/s)
    maxUpwardDirY: 0.34,         // Max upward redirect angle sine (~20°): allows crisp vault/hop, blocks flying
    maxUpwardVel: 15.5,          // Hard vertical climb speed cap (m/s) so high falls convert horizontally, not skyward
    dashForce: 38.0,             // Legacy force-mode impulse magnitude (N)
    continuousForce: 0.0,        // Zero sustained rocket thrust (real gravity takes over immediately)
    masterSpeed: 26.0,           // Fallback speed for legacy propulsion modes (m/s)
    upwardBoostMult: 0.85,       // Energy cost when redirecting slightly upward
    downwardBoostMult: 1.12,     // Subtle gravity-assisted bonus when banking into a downward dive
    horizontalBoostMult: 1.00,   // Pure horizontal momentum redirection conservation
    sustainDurationMs: 0,        // Zero rocket sustain window (ms)
    postDashFloatSec: 0.0,       // Zero artificial hang-time/hover (s)
    contactBeatMs: 24,           // ~1.5-frame solid boot-plant catch off crystal tile before snap redirect (ms)
    maxCharges: 2,               // Tactical 2-charge pool (no infinite sky-chaining)
    airRechargeEnabled: false,   // Ground-only refill: charges only recharge once feet touch ground
    rechargeCooldownSec: 1.80,   // Optional airborne recovery time if airRechargeEnabled is toggled on in GUI (s)
    groundRechargeSec: 0.48,     // Crisp grounded tile refill per charge (s)
    chainDelayMs: 90,            // Minimum beat between consecutive vector redirects (ms)
    plateDistance: 0.22,         // Distance crystal tile spawns flush behind kicking boot (m / SCALE)
    plateScale: 1.30,            // Visual scale of the fractured golden crystal deflection tile
    plateDurationSec: 1.25,      // Lifespan of trailing crystal deflection tiles (s)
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

        // 2-Charge Tactical Vector Redirect Pool (ground-only refill by default)
        this.maxCharges = this.params.maxCharges;
        this.charges = this.params.maxCharges;
        this.rechargeCooldown = this.params.groundRechargeSec;
        this.rechargeTimer = 0;

        // Dynamic State & Aerial Redirect Chain Tracking
        this._chainTimer = 0;
        this.chainCount = 0;          // Active consecutive redirect chain (1..maxCharges)
        this._chainWindowTimer = 0;   // Seconds remaining to escalate chain
        this._groundedChainReset = 0; // Grounded grace before clearing chain count
        this._kickSide = -1;          // Alternates +1 (Right boot) <-> -1 (Left boot)
        this.isDashing = false;
        this._dashActiveTimer = 0;

        // Pooled glowing fractured crystal deflection tile manager
        this.platformManager = new AirBornePlatformManager(10);

        // Pre-allocated scratch objects (Zero-GC)
        this._dashDir = new THREE.Vector3();
        this._camForward = new THREE.Vector3();
        this._oldVelDir = new THREE.Vector3();
        this._plateNormal = new THREE.Vector3();
        this._platformPos = new THREE.Vector3();
        this._footWorldPos = new THREE.Vector3();
        this._fxPos = { x: 0, y: 0, z: 0 };
        this._fxDir = { x: 0, y: 0, z: 0 };
        this._fxOpts = { position: this._fxPos, direction: this._fxDir, power: 1.0 };

        // Mobility skill switcher binding for GUI
        this.activeMobilityChoice = (this.player && this.player.skills && this.player.skills.activeMobilitySkillId) || 'airborne';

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
        this.rechargeCooldown = this.params.groundRechargeSec;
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

        const folder = parentGui.addFolder('AirBorne Vector Redirect (E)');
        const p = this.params;
        const onEdit = () => {
            this.maxCharges = Math.round(p.maxCharges);
            this.charges = Math.min(this.charges, this.maxCharges);
            this.rechargeCooldown = p.groundRechargeSec;
            this.saveConfig();
        };

        this._guiControllers = [
            folder.add(p, 'propulsionMode', ['redirect', 'ricochet', 'force', 'velocity', 'hybrid']).name('Mode').onChange(onEdit),
            folder.add(p, 'momentumPreserve', 0.4, 1.2, 0.02).name('Momentum Preserve').onChange(onEdit),
            folder.add(p, 'minRedirectSpeed', 8.0, 40.0, 1.0).name('Min Floor Speed (m/s)').onChange(onEdit),
            folder.add(p, 'maxRedirectSpeed', 25.0, 80.0, 1.0).name('Max Redirect Speed').onChange(onEdit),
            folder.add(p, 'maxUpwardDirY', 0.0, 0.65, 0.02).name('Max Upward Angle (sin)').onChange(onEdit),
            folder.add(p, 'maxUpwardVel', 4.0, 28.0, 0.5).name('Max Climb Vel (m/s)').onChange(onEdit),
            folder.add(p, 'downwardBoostMult', 0.6, 1.6, 0.02).name('Dive Mult').onChange(onEdit),
            folder.add(p, 'contactBeatMs', 0, 60, 2).name('Boot Plant Beat (ms)').onChange(onEdit),
            folder.add(p, 'maxCharges', 1, 4, 1).name('Max Charges').onChange(onEdit),
            folder.add(p, 'airRechargeEnabled').name('Allow Air Recharge').onChange(onEdit),
            folder.add(p, 'groundRechargeSec', 0.1, 2.5, 0.02).name('Ground Refill (s)').onChange(onEdit),
            folder.add(p, 'chainDelayMs', 0, 250, 5).name('Chain Lockout (ms)').onChange(onEdit),
            folder.add(p, 'plateDistance', 0.0, 1.5, 0.02).name('Boot Offset').onChange(onEdit),
            folder.add(p, 'plateScale', 0.3, 3.0, 0.05).name('Tile Size').onChange(onEdit),
            folder.add(p, 'plateDurationSec', 0.2, 3.0, 0.05).name('Tile Trail Life (s)').onChange(onEdit),
            folder.addColor(p, 'plateColor').name('Crystal Tile Color').onChange(onEdit)
        ];

        // Active mobility switcher (toggle between Airborne Vector Redirect and Teleport on E)
        this._mobilityChoiceCtrl = folder.add(this, 'activeMobilityChoice', ['airborne', 'teleport']).name('Active Skill on [E]').onChange(choice => {
            if (this.player && this.player.skills && typeof this.player.skills.setActiveMobilitySkill === 'function') {
                this.player.skills.setActiveMobilitySkill(choice);
                if (typeof window !== 'undefined' && typeof window.syncSkillTreeSelection === 'function') {
                    window.syncSkillTreeSelection(choice);
                }
                const activeSkill = this.player.skills.getActiveMobilitySkill();
                if (typeof window !== 'undefined' && window.playerHud) {
                    if (activeSkill && typeof window.playerHud.setTeleportCharges === 'function') {
                        window.playerHud.setTeleportCharges(activeSkill.charges, activeSkill.maxCharges);
                    }
                    if (typeof window.playerHud.showToast === 'function') {
                        window.playerHud.showToast(`MOBILITY: ${choice === 'airborne' ? 'AIRBORNE REDIRECT' : 'PHASE TELEPORT'}`);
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

        // 1. WASD + Camera-Relative Hybrid Redirect Direction (Zero-GC)
        // Holding WASD lets you snap-bank sideways (A+E / D+E) or back (S+E) while keeping crosshair on opponent;
        // neutral E redirects along camera look. Upward pitch is strictly capped so it redirects momentum without flying!
        const cam = this.player.camera;
        if (cam) {
            this._camForward.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
        } else {
            this._camForward.set(0, 0, -1);
        }

        const keys = this.player.keys || (this.player.input ? this.player.input.keys : null);
        const mc = this.player.mobileControls;
        const joyFwd = (mc && mc.visible) ? (mc.moveY || 0) : 0;
        const joyRight = (mc && mc.visible) ? (mc.moveX || 0) : 0;
        const keyFwd = keys ? ((keys.w ? 1 : 0) - (keys.s ? 1 : 0)) : 0;
        const keyRight = keys ? ((keys.d ? 1 : 0) - (keys.a ? 1 : 0)) : 0;
        const inFwd = Math.abs(joyFwd) > Math.abs(keyFwd) ? joyFwd : keyFwd;
        const inRight = Math.abs(joyRight) > Math.abs(keyRight) ? joyRight : keyRight;
        const inMag = Math.hypot(inFwd, inRight);

        const hLen = Math.hypot(this._camForward.x, this._camForward.z);
        const cfX = hLen > 0.001 ? (this._camForward.x / hLen) : 0.0;
        const cfZ = hLen > 0.001 ? (this._camForward.z / hLen) : -1.0;
        // Camera Right = cross(camFwdXZ, +Y) = (-cfZ, 0, cfX)
        const crX = -cfZ;
        const crZ = cfX;
        const maxUpY = THREE.MathUtils.clamp(this.params.maxUpwardDirY ?? 0.34, 0.0, 0.65);

        if (inMag > 0.1) {
            const normF = inFwd / inMag;
            const normR = inRight / inMag;
            const dirX = cfX * normF + crX * normR;
            const dirZ = cfZ * normF + crZ * normR;
            // Forward (W) honors downward dive pitch & capped hop; lateral/back jukes (A/D/S) stay crisp & flat
            const dirY = (normF > 0.25)
                ? THREE.MathUtils.clamp(this._camForward.y, -0.88, maxUpY)
                : THREE.MathUtils.clamp(this._camForward.y * 0.25, -0.42, Math.min(0.18, maxUpY));
            const horizScale = Math.sqrt(Math.max(0.04, 1.0 - dirY * dirY));
            this._dashDir.set(dirX * horizScale, dirY, dirZ * horizScale).normalize();
        } else {
            const clampedY = THREE.MathUtils.clamp(this._camForward.y, -0.90, maxUpY);
            const horizScale = Math.sqrt(Math.max(0.04, 1.0 - clampedY * clampedY));
            this._dashDir.set(cfX * horizScale, clampedY, cfZ * horizScale).normalize();
        }

        // 2. Momentum Conservation & Redirection Speed (conserves earned speed from leaps, slides, clash vaults & falls!)
        const body = this.player.body;
        const phys = body ? body.physics : null;
        const skel = body ? body.skeleton : null;
        const curVx = phys ? (phys.velocity.x || 0) : 0;
        const curVy = phys ? (phys.velocity.y || 0) : 0;
        const curVz = phys ? (phys.velocity.z || 0) : 0;
        const curSpeed3D = Math.hypot(curVx, curVy, curVz);

        const horizMult = this.params.horizontalBoostMult ?? 1.0;
        const upMult = this.params.upwardBoostMult ?? 0.85;
        const downMult = this.params.downwardBoostMult ?? 1.12;
        let angleMult = horizMult;
        if (this._dashDir.y > 0.04) {
            const upRatio = Math.min(1.0, this._dashDir.y / Math.max(0.1, maxUpY));
            angleMult = THREE.MathUtils.lerp(horizMult, upMult, upRatio);
        } else if (this._dashDir.y < -0.08) {
            const downRatio = Math.min(1.0, -this._dashDir.y);
            angleMult = THREE.MathUtils.lerp(horizMult, downMult, downRatio);
        }

        const mode = this.params.propulsionMode || 'redirect';
        const preserve = this.params.momentumPreserve ?? 0.96;
        const minSpd = this.params.minRedirectSpeed ?? 20.0;
        const maxSpd = this.params.maxRedirectSpeed ?? 52.0;
        const maxUpVel = this.params.maxUpwardVel ?? 15.5;
        const effectiveMax = this._dashDir.y < -0.25 ? (maxSpd * 1.08) : maxSpd;

        const effectiveSpeed = (mode === 'redirect')
            ? THREE.MathUtils.clamp(Math.max(minSpd, curSpeed3D * preserve * angleMult), minSpd, effectiveMax)
            : (this.params.masterSpeed ?? 26.0) * angleMult;
        const effectiveForce = (this.params.dashForce ?? 38.0) * angleMult;
        const effectiveContinuous = (this.params.continuousForce ?? 0.0) * angleMult;
        const sustainSec = (this.params.sustainDurationMs ?? 0) / 1000;
        const floatSec = this.params.postDashFloatSec ?? 0.0;
        const contactHoldSec = (this.params.contactBeatMs ?? 24) / 1000;
        const intensityNorm = THREE.MathUtils.clamp(effectiveSpeed / Math.max(1.0, maxSpd), 0.35, 1.25);

        // 2.5 Compute True Momentum-Deflection Crystal Plate Normal (bisector between incoming & outgoing vector!)
        if (curSpeed3D > 4.0) {
            this._oldVelDir.set(curVx / curSpeed3D, curVy / curSpeed3D, curVz / curSpeed3D);
            this._plateNormal.subVectors(this._dashDir, this._oldVelDir);
            if (this._plateNormal.lengthSq() > 0.04) {
                this._plateNormal.normalize();
            } else {
                this._plateNormal.copy(this._dashDir);
            }
        } else {
            this._plateNormal.copy(this._dashDir);
        }

        // 3. Compute exact crystal tile spawn flush against the kicking boot (scaled cleanly to SCALE)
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
        // Offset flush against kicking sole opposite the crystal deflection normal
        const dist = (this.params.plateDistance ?? 0.22) * SCALE * 0.45;
        this._platformPos.addScaledVector(this._plateNormal, -dist);
        if (this._plateNormal.y > 0.35) {
            this._platformPos.y -= 0.08 * SCALE;
        }

        // Compute directional pose cues relative to character facing (for wall-ricochet bank vs hop vs dive)
        let dashLateral = 0.0;
        if (phys) {
            const sinY = Math.sin(phys.yaw);
            const cosY = Math.cos(phys.yaw);
            // Character Left is (+cosY, 0, -sinY), Right is (-cosY, 0, +sinY)
            dashLateral = THREE.MathUtils.clamp(this._dashDir.x * cosY - this._dashDir.z * sinY, -1.0, 1.0);
        }

        // 4. Spawn fractured golden crystal deflection tile & replicate to multiplayer opponent
        const duration = this.params.plateDurationSec ?? 1.25;
        const scale = (this.params.plateScale ?? 1.30) * (1.0 + Math.min(3, this.chainCount - 1) * 0.05);
        const color = this.params.plateColor || '#e1bf00';
        const scene = this.player.scene || (typeof window !== 'undefined' ? window.scene : null);
        if (scene) {
            this.platformManager.spawn(scene, this._platformPos, this._plateNormal, duration, scale, color, this.chainCount);
        }
        if (typeof window !== 'undefined' && window.networkManager && typeof window.networkManager.sendAirborneDash === 'function') {
            window.networkManager.sendAirborneDash(this._platformPos, this._plateNormal, duration, scale, color, this.chainCount);
        }

        // 5. Inject momentum vector redirection into CharacterPhysics (no rocket sustain / no artificial float)
        if (phys) {
            if (inMag <= 0.1 && typeof phys.alignToAim === 'function') {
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
                    contactHoldSec,
                    maxUpVel
                );
            } else if (typeof phys.applyDashSurge === 'function') {
                phys.applyDashSurge(this._dashDir.x, this._dashDir.z, effectiveSpeed);
                phys.velocity.y = Math.min(maxUpVel, this._dashDir.y * effectiveSpeed);
                phys.grounded = false;
            }
            if (this.player.velocity) {
                this.player.velocity.copy(phys.velocity);
            }
        }

        // 5.5 Trigger synchronized 3D-aware alternating boot kick-bank pose
        if (body && typeof body.playActionPose === 'function') {
            body.playActionPose(
                'airborne_kick',
                Math.min(1.40, 0.85 + intensityNorm * 0.35),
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
                this.player.cameraSystem.snapFovChannel('airborne', 8.5, 0, 0.16);
            }
        }

        // 6.5 Procedural two-layer anime SFX (crystal tile lock-in + sonic air-crack)
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playAirborneKick === 'function') {
            window.audioManager.playAirborneKick(this.chainCount, Math.min(1.25, 0.65 + intensityNorm * 0.45));
        }

        // 6.6 GPU Particle kick-off air burst & golden sparks spraying off the fractured tile!
        const fxSys = typeof window !== 'undefined' ? (window.particleIntegration || window.particleSystem) : null;
        if (fxSys && !fxSys.disposed && typeof fxSys.fire === 'function') {
            this._fxPos.x = this._platformPos.x;
            this._fxPos.y = this._platformPos.y;
            this._fxPos.z = this._platformPos.z;
            this._fxDir.x = this._dashDir.x;
            this._fxDir.y = this._dashDir.y;
            this._fxDir.z = this._dashDir.z;
            this._fxOpts.power = 0.65 + Math.min(4, this.chainCount - 1) * 0.12;
            try {
                fxSys.fire('dashJump', this._fxOpts);
                // Backward heel spark spray off the tile face
                this._fxDir.x = -this._dashDir.x;
                this._fxDir.y = -this._dashDir.y;
                this._fxDir.z = -this._dashDir.z;
                this._fxOpts.power = 0.55 + Math.min(4, this.chainCount - 1) * 0.14;
                fxSys.fire('swordSpark', this._fxOpts);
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

        // Ground-only progressive charge recovery by default (blocks infinite mid-air flying!)
        const groundCd = Math.max(0.10, this.params.groundRechargeSec ?? 0.48);
        const allowAir = Boolean(this.params.airRechargeEnabled);
        const airCd = Math.max(0.25, this.params.rechargeCooldownSec ?? 1.80);
        this.rechargeCooldown = isGrounded ? groundCd : (allowAir ? airCd : 0);

        if (this.charges < this.maxCharges && (isGrounded || allowAir)) {
            const activeCd = isGrounded ? groundCd : airCd;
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
        } else if (this.charges >= this.maxCharges) {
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
