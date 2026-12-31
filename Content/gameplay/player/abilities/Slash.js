import { WeaponContact } from '../weapons/WeaponContact.js';
import { BladeBind, presentBlade } from '../weapons/BladeBind.js';
import { SWORD_EDGE, orientEdge } from '../weapons/SwordEdge.js';
import { ClashResponse } from '../body/animation/ClashResponse.js';
import * as THREE from 'three';
import { SwordTrailController } from './swordTrail/SwordTrailController.js';
import { MacroPlayer } from './MacroPlayer.js';
import { SwordStabilizer } from './SwordStabilizer.js';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';
import { COMBAT_CONSTANTS, edgeTolerance, CUT_RADIUS, STEP_CONTACT_RADIUS, bladeGap, segmentToSegmentDistance, isFacingTargetXZ } from '../../../network/CombatValidator.js';

// Roll around the handle so the ready blade faces out and the wrist stays
// behind the knuckles. Keep the existing reach, pitch and yaw for mouse aim.
function createGripTarget(pivot) {
    const target = new THREE.Object3D();
    target.name = 'SwordGripTargetAnchor';
    target.position.set(0.88865, 1.03, 0.23811);
    const rad = Math.PI / 180;
    target.rotation.set(-102.57 * rad, 3.34 * rad, -152 * rad, 'YXZ');
    pivot.add(target);
    return target;
}

const _excessMouseScratch = { movementX: 0, movementY: 0 };

const FALLBACK_MACRO_HORIZONTAL = {
  "name": "slash_horizontal",
  "version": 1,
  "space": "camera",
  "duration": 0.15,
  "loop": false,
  "hit": { "start": 0.03, "end": 0.15, "radius": 0.5, "damage": 35 },
  "tip": [ 0, 1.05, 0 ],
  "keys": [
    { "t": 0, "p": [ 1.281, -0.484, -1 ], "r": [ 19.3, 22.7, 79.4 ], "fov": 0, "ease": "inout" },
    { "t": 0.0557, "p": [ 1.243, -0.557, -1 ], "r": [ 10.5, 21.4, 74.8 ], "fov": 0, "ease": "inout" },
    { "t": 0.0876, "p": [ 1.015, -0.792, -1 ], "r": [ -17.6, 13.6, 47.5 ], "fov": 0, "ease": "inout" },
    { "t": 0.1219, "p": [ 0.63, -0.998, -1 ], "r": [ -42.4, 0.4, 1.3 ], "fov": 0, "ease": "inout" },
    { "t": 0.15, "p": [ 0.147, -1.093, -1 ], "r": [ -53.8, -16.2, -56.7 ], "fov": 0, "ease": "inout" }
  ]
};

const FALLBACK_MACRO_THRUST = {
  "name": "slash_thrust",
  "version": 1,
  "space": "camera",
  "duration": 0.15,
  "loop": false,
  "hit": { "start": 0.04, "end": 0.15, "radius": 0.5, "damage": 35 },
  "tip": [ 0, 1.05, 0 ],
  "keys": [
    { "t": 0.0064, "p": [ 0.62, -1.21, -1 ], "r": [ 0, 0, 0 ], "fov": 0, "ease": "inout" },
    { "t": 0.04, "p": [ 0.62, -1.21, -1 ], "r": [ 0, 0, 0 ], "fov": 0, "ease": "inout" },
    { "t": 0.048, "p": [ 0.62, -1.283, -1 ], "r": [ -8.8, 0, 0 ], "fov": 0, "ease": "inout" },
    { "t": 0.0676, "p": [ 0.62, -1.661, -1 ], "r": [ -54.2, 0, 0 ], "fov": 0, "ease": "inout" },
    { "t": 0.0744, "p": [ 0.648, -1.766, -1 ], "r": [ -66.8, 1, 3.4 ], "fov": 0, "ease": "inout" },
    { "t": 0.1012, "p": [ 0.697, -1.906, -1 ], "r": [ -83.6, 2.6, 9.2 ], "fov": 0, "ease": "inout" },
    { "t": 0.1196, "p": [ 0.704, -1.931, -1 ], "r": [ -86.5, 2.9, 10.1 ], "fov": 0, "ease": "inout" }
  ]
};

export const DEFAULT_SPRINT_CONFIG = Object.freeze({
    // 1P Viewmodel Sprint Placement & Rotation (Tactical athletic low carry)
    sprintPivotX: 0.32,
    sprintPivotY: -0.78,
    sprintPivotZ: -0.64,
    sprintRotX: 35,
    sprintRotY: -15,
    sprintRotZ: -25,

    // 1P Viewmodel Sprint Bobbing
    bobSprintAmpY: 0.045,
    bobSprintAmpX: 0.035,
    bobSprintRotPitch: 2.8,
    bobSprintRotRoll: 3.5,
    bobSprintRotYaw: 1.8,

    // 3P Stance Parameters (Shinobi rear carry)
    sprint3PX: 0.38,
    sprint3PY: -0.28,
    sprint3PZ: -0.55,
    sprint3PRotX: 45,
    sprint3PRotY: -15,
    sprint3PRotZ: -80,

    // 3P Arm Angles in ProceduralAnimator
    sprintArmPitch: 0.38,
    sprintArmAbduction: 0.56,
    sprintElbowFlex: 0,
    ikWeight3P: 0
});

export const DEFAULT_PROCEDURAL_SLASH_CONFIG = Object.freeze({
    speedMultiplier: 2.0,
    windupMs: 96,
    cutMs: 235,
    recoverMs: 175,
    comboHoldMs: 250,
    sweepYaw: 1.6,
    sweepPitch: 1.02,
    windupPull: 0.6,
    lungeZ: 0.65,
    swayWidth: 0.75,
    bladeRollDeg: 86.0,
    arcCurve: 0.34,
    swayInfluence: 2.0,
    angleJitterDeg: 35.0,
    comboWindowMs: 500
});

export const PROCEDURAL_SLASH_PRESETS = Object.freeze({
    'Balanced Katana': Object.freeze({ ...DEFAULT_PROCEDURAL_SLASH_CONFIG }),
    'Razor Quick': Object.freeze({
        speedMultiplier: 1.65,
        windupMs: 85,
        cutMs: 165,
        recoverMs: 120,
        comboHoldMs: 240,
        sweepYaw: 1.75,
        sweepPitch: 0.85,
        windupPull: 0.35,
        lungeZ: 0.28,
        swayWidth: 1.35,
        bladeRollDeg: 68.0,
        arcCurve: 0.38,
        swayInfluence: 1.6,
        angleJitterDeg: 14.0,
        comboWindowMs: 550
    }),
    'Heavy Sweep': Object.freeze({
        speedMultiplier: 1.15,
        windupMs: 170,
        cutMs: 270,
        recoverMs: 210,
        comboHoldMs: 340,
        sweepYaw: 2.25,
        sweepPitch: 1.12,
        windupPull: 0.65,
        lungeZ: 0.42,
        swayWidth: 1.65,
        bladeRollDeg: 86.0,
        arcCurve: 0.54,
        swayInfluence: 1.4,
        angleJitterDeg: 18.0,
        comboWindowMs: 850
    }),
    'Wide Arc': Object.freeze({
        speedMultiplier: 1.45,
        windupMs: 130,
        cutMs: 235,
        recoverMs: 165,
        comboHoldMs: 300,
        sweepYaw: 2.40,
        sweepPitch: 1.05,
        windupPull: 0.58,
        lungeZ: 0.38,
        swayWidth: 1.80,
        bladeRollDeg: 82.0,
        arcCurve: 0.52,
        swayInfluence: 2.0,
        angleJitterDeg: 20.0,
        comboWindowMs: 750
    })
});

export class SlashAbility {
    constructor(player) {
        this.player = player;
        this.sword = null;
        this.previewSprintStance = false;
        
        // --- Clean Architecture Sword Pivot ---
        this.swordHeld = false;
        this.swordYaw = 0;
        this.swordPitch = 0;
        this.swordRoll = 0;
        this.handTarget = new THREE.Vector2(0, 0);
        this.idleBreathPhase = 0;
        this.currentSwordBobFactor = 1.0;
        // Pre-allocated 1P non-LMB aerial & camera-bank sword inertia scalars (Zero-GC)
        this._airSwordLagX = 0.0;
        this._airSwordLagY = 0.0;
        this._airSwordLagPitch = 0.0;
        this._airSwordLagRoll = 0.0;
        this.stabilizer = new SwordStabilizer();
        this.swordParams = {
            restPivotX: 0.5,
            restPivotY: -0.9,
            restPivotZ: -0.8,
            restRotX: 0,
            restRotY: 0,
            restRotZ: 0,
            readyPivotX: 0.62,
            readyPivotY: -1.21,
            readyPivotZ: -1.0,
            readyRotX: 0,
            readyRotY: 0,
            readyRotZ: 0,
            sprintPivotX: DEFAULT_SPRINT_CONFIG.sprintPivotX,
            sprintPivotY: DEFAULT_SPRINT_CONFIG.sprintPivotY,
            sprintPivotZ: DEFAULT_SPRINT_CONFIG.sprintPivotZ,
            sprintRotX: DEFAULT_SPRINT_CONFIG.sprintRotX,
            sprintRotY: DEFAULT_SPRINT_CONFIG.sprintRotY,
            sprintRotZ: DEFAULT_SPRINT_CONFIG.sprintRotZ,
            swordSensitivity: 0.0081,
            cameraSensitivity: 1.5,
            maxYawDegrees: 180,
            maxPitchDegrees: 55,
            followSpeed: 0.84,
            returnSpeed: 0.15,
            handSwayMultiplier: 1.0,
            crosshairReach: 4.5,
            crosshairAimTolerance: 0.6,
            // Viewmodel Bobbing Parameters
            bobWalkAmpY: 0.038,
            bobWalkAmpX: 0.026,
            bobWalkRotPitch: 2.2,
            bobWalkRotRoll: 2.8,
            bobWalkRotYaw: 1.2,
            bobSprintAmpY: DEFAULT_SPRINT_CONFIG.bobSprintAmpY,
            bobSprintAmpX: DEFAULT_SPRINT_CONFIG.bobSprintAmpX,
            bobSprintRotPitch: DEFAULT_SPRINT_CONFIG.bobSprintRotPitch,
            bobSprintRotRoll: DEFAULT_SPRINT_CONFIG.bobSprintRotRoll,
            bobSprintRotYaw: DEFAULT_SPRINT_CONFIG.bobSprintRotYaw,
            idleBreathingAmpY: 0.009,
            idleBreathingAmpX: 0.004,
            idleBreathingRotPitch: 0.8,
            idleBreathingSpeed: 1.6
        };
        this.swordSensitivityMultiplier = 1.0;

        this.trailParams = {
            quality: 'medium',
            coreColor: '#f1fbff',
            bodyColor: '#839fb2',
            glowColor: '#b7e1e8',
            widthMultiplier: .81,
            lifetime: 0.1,
            intensity: 0.55,
            triggerVelocity: 0.35
        };

        this.trail = new SwordTrailController({
            quality: this.trailParams.quality,
            coreColor: this.trailParams.coreColor,
            bodyColor: this.trailParams.bodyColor,
            glowColor: this.trailParams.glowColor,
            widthMultiplier: this.trailParams.widthMultiplier,
            lifetime: this.trailParams.lifetime,
            intensity: this.trailParams.intensity
        });

        // Preallocated state object for zero-GC per-frame trail feeding
        this._trailState = { active: false, phase: 'idle', progress: 0.5, power: 1.0, seed: 0 };
        this._trailInitialized = false;
        this._wasSwinging = false;

        // --- Stroke State Machine for Audio & Attack Dynamics (Zero-GC) ---
        this._strokeActive = false;
        this._strokeDuration = 0;
        this._strokeLowSpeedTime = 0;
        this._strokeDirX = 0;
        this._strokeDirY = 0;

        // --- Procedural Sway-Driven Slash State Machine (Zero-GC) ---
        this._procActive = false;
        this._procIsCutting = false;
        this._procBuffered = false;
        this._procPhase = 0; // 0: idle, 1: windup, 2: cut, 3: combo hold, 4: recover
        this._procTime = 0;
        this._procWindupDur = 0.1;
        this._procCutDur = 0.16;
        this._procHoldDur = 0.18;
        this._procRecoverDur = 0.11;
        this._procStartYaw = 0;
        this._procStartPitch = 0;
        this._procStartRoll = 0;
        this._procWindYaw = 0;
        this._procWindPitch = 0;
        this._procWindRoll = 0;
        this._procEndYaw = 0;
        this._procEndPitch = 0;
        this._procEndRoll = 0;
        this._procRoll = 0;
        this._procArcBowYaw = 0;
        this._procArcBowPitch = 0;
        this._procLastEndYaw = 0;
        this._procLastEndPitch = 0;
        this._procLastEndRoll = 0;
        this._procHasLastPose = false;
        this._procDirX = 0.92;
        this._procDirY = -0.39;
        this._procCurrentLungeZ = 0;
        this._procComboStep = 0;
        this._procComboResetTimer = 0;
        this.procParams = { ...DEFAULT_PROCEDURAL_SLASH_CONFIG };
        this.procPresetName = 'Balanced Katana';
        this._procGuiControllers = null;
        this.procFolder = null;
        this._tpTrailSeed = 500;
        this._tpTrailStarted = false;
        this._tpMouseSwayX = 0.0;
        this._tpMouseSwayY = 0.0;
        this._tpSteerScratch = {
            returnSide: 0,
            active: false,
            swayX: 0.0,
            swayY: 0.0,
            swayInfluence: 1.4,
            angleJitterDeg: 18.0,
            isFirstPerson: false
        };
        this._on3PCutStartBound = (meta) => this._on3PCutStart(meta);
        this.loadSavedProceduralSlashConfig();


        this.currentRotOffset = new THREE.Vector3();
        this.swordPivot = new THREE.Group();
        this.swordPivot.name = 'SwordCombatEffector';
        this.swordPivot.position.set(
            this.swordParams.restPivotX,
            this.swordParams.restPivotY,
            this.swordParams.restPivotZ
        );

        // Mount swordPivot to combatMount on the character body (NEVER to camera!)
        const combatMount = this.player?.body?.getCombatMount?.();
        if (combatMount) {
            combatMount.add(this.swordPivot);
        }

        // Dedicated grip target anchor on swordPivot
        this.gripAnchor = createGripTarget(this.swordPivot);
        
        // Cached vectors for collision — avoids per-frame allocations
        this._tempNodePos = new THREE.Vector3();
        this._hitPos = new THREE.Vector3();
        this._pushDir = new THREE.Vector3();
        this._swordCenter = new THREE.Vector3();
        this._entityWorldPos = new THREE.Vector3(); // explicit world-space entity center
        this._tempHitNormal = new THREE.Vector3();
        this._tempCamDir = new THREE.Vector3();
        this._tempToEntity = new THREE.Vector3();
        this._dropTargetPos = new THREE.Vector3();
        this._dropTargetQuat = new THREE.Quaternion();
        this._dropThrowDir = new THREE.Vector3();
        this.droppedSword = null;
        this._lastNumNodes = null;
        this._lastStartY = null;
        this._lastEndY = null;
        this._lastCurveX = null;
        this._lastCurveZ = null;
        this._lastOffsetX = null;
        this._lastOffsetZ = null;

        // --- Mid-air Katana Clash Dynamics (Zero-GC) ---
        this.guardHeld = false;
        this.isGuarding = false;
        this.returnWindow = 0;
        this.guardRecovery = 0;
        this.bind = new BladeBind(this);
        this.contactProbe = new WeaponContact();
        this._clashCooldown = 0;
        this._clashRecoilTimer = 0;
        this._clashRecoilDuration = 0.24;
        this._clashRecoilYaw = 0;
        this._clashRecoilPitch = -0.28;
        this._clashRecoilRoll = 0;
        this._scratchClashPos = new THREE.Vector3();
        this._scratchClashNormal = new THREE.Vector3();
        this._clashResponse = new ClashResponse();
        this._scratchLocalMid = new THREE.Vector3();
        this._scratchRemoteMid = new THREE.Vector3();

        // --- 3P Stance Parameters & Off-Guard State Machine ---
        this.swordParams3P = {
            // Off-Guard (Relaxed hip carry at side of right thigh)
            offGuardX: 0.30,
            offGuardY: -0.42,
            offGuardZ: -0.15,
            offGuardRotX: 18,
            offGuardRotY: -35,
            offGuardRotZ: -45,

            // On-Guard (Combat ready in front of chest)
            readyX: 0.18,
            readyY: 0.02,
            readyZ: 0.36,
            readyRotX: -10,
            readyRotY: 15,
            readyRotZ: 10,

            // Sprint (Shinobi aerodynamic rear carry)
            sprintX: DEFAULT_SPRINT_CONFIG.sprint3PX,
            sprintY: DEFAULT_SPRINT_CONFIG.sprint3PY,
            sprintZ: DEFAULT_SPRINT_CONFIG.sprint3PZ,
            sprintRotX: DEFAULT_SPRINT_CONFIG.sprint3PRotX,
            sprintRotY: DEFAULT_SPRINT_CONFIG.sprint3PRotY,
            sprintRotZ: DEFAULT_SPRINT_CONFIG.sprint3PRotZ
        };
        this.loadSavedSprintConfig();
        this.combatAlertTimer = 0.0;
        this.isOffGuard = true;
        this.isTransitioning = false;
        this.transFrom = 'THIRD_PERSON';
        this.transTo = 'THIRD_PERSON';
        this.transDuration = 0.42;
        this.transTime = 0.0;

        // --- Macro Attacks & Combo Setup ---
        this.macroPlayer = new MacroPlayer(this.player.camera);
        this.macroPlayer.setRestStance(this.swordParams.restPivotX, this.swordParams.restPivotY, this.swordParams.restPivotZ);
        this.macroPlayer.setReadyStance(this.swordParams.readyPivotX, this.swordParams.readyPivotY, this.swordParams.readyPivotZ);
        this.macroPlayer.isHeldSupplier = () => this.swordHeld;

        this.macroCombos = [];
        this.horizontalMacro = null;
        this.thrustMacro = null;
        this.currentComboIndex = 0;
        this.comboResetTimeout = null;
        this.comboWindowDuration = 900; // ms to chain next combo hit
        this.macroSpeedMultiplier = 1.0;

        // Zero-GC particle scratch for ground-scraper sparks & spin-slash skid dust
        this._tpFxParams = {
            position: { x: 0, y: 0, z: 0 },
            direction: { x: 0, y: 1, z: 0 },
            forward: { x: 0, y: 0, z: -1 },
            cameraPosition: null,
            power: 1.0
        };

        this.macroPromise = this._loadMacros();

    }

    async _loadMacros() {
        const fetchOrFallback = async (path, fallback) => {
            try {
                const res = await fetch(path);
                if (res.ok) {
                    const data = await res.json();
                    return data;
                }
            } catch (e) {
                console.warn(`[SlashAbility] Could not fetch ${path}, using fallback:`, e);
            }
            return fallback;
        };

        const horizontalPath = new URL('./macros/macrohorizontal.json', import.meta.url).href;
        const thrustPath = new URL('./macros/macro1v3.json', import.meta.url).href;

        const [horizData, thrustData] = await Promise.all([
            fetchOrFallback(horizontalPath, FALLBACK_MACRO_HORIZONTAL),
            fetchOrFallback(thrustPath, FALLBACK_MACRO_THRUST)
        ]);

        if (this.macroPlayer) {
            this.horizontalMacro = this.macroPlayer.loadMacro(horizData);
            this.thrustMacro = this.macroPlayer.loadMacro(thrustData);
            this.macroCombos = [this.horizontalMacro, this.thrustMacro].filter(Boolean);
        }
        return this.macroCombos || [];
    }

    playHorizontalSlash() {
        if (!this.sword || !this.horizontalMacro) return false;
        this._cancelProceduralSlash();
        const success = this.macroPlayer.play(this.horizontalMacro, this.swordPivot);
        if (success) {
            if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
                this.player.body.playSlash('horizontal', 0.28);
            }
            if (this.trail) this.trail.beginAttack({ power: 1.0, seed: 101.5 });
            if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
                eventBus.emit(GameEvents.SWORD_SWING, 1.5, true);
            } else if (window.audioManager) {
                window.audioManager.playSwordSwoosh(1.5);
            }
        }
        return success;
    }

    playThrust() {
        if (!this.sword || !this.thrustMacro) return false;
        this._cancelProceduralSlash();
        const success = this.macroPlayer.play(this.thrustMacro, this.swordPivot);
        if (success) {
            if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
                this.player.body.playSlash('thrust', 0.28);
            }
            if (this.trail) this.trail.beginAttack({ power: 1.0, seed: 202.8 });
            if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
                eventBus.emit(GameEvents.SWORD_SWING, 1.8, true);
            } else if (window.audioManager) {
                window.audioManager.playSwordSwoosh(1.8);
            }
        }
        return success;
    }

    triggerMacroCombo() {
        if (!this.sword || !this.macroCombos.length) return false;
        this._cancelProceduralSlash();

        if (this.comboResetTimeout) {
            clearTimeout(this.comboResetTimeout);
            this.comboResetTimeout = null;
        }

        const macroToPlay = this.macroCombos[this.currentComboIndex];
        const success = this.macroPlayer.play(macroToPlay, this.swordPivot);

        if (success) {
            if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
                const slashType = (this.currentComboIndex === 0) ? 'horizontal' : 'thrust';
                this.player.body.playSlash(slashType, 0.28);
            }
            if (this.trail) {
                const comboSeed = (this.currentComboIndex + 1) * 333.3;
                this.trail.beginAttack({ power: 1.0, seed: comboSeed });
            }
            const comboSpeed = 1.3 + this.currentComboIndex * 0.35;
            if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
                eventBus.emit(GameEvents.SWORD_SWING, comboSpeed, true);
            } else if (window.audioManager) {
                window.audioManager.playSwordSwoosh(comboSpeed);
            }
            this.currentComboIndex = (this.currentComboIndex + 1) % this.macroCombos.length;
            this.comboResetTimeout = setTimeout(() => {
                this.currentComboIndex = 0;
            }, this.comboWindowDuration);
        }

        return success;
    }

    /**
     * Triggers a context-aware Third-Person Procedural Tap-Attack (Standing 4-Hit Combo,
     * Sprint 2-Hit Gale Rush, Ground Slide Sweep, or Aerial 3-Hit Combo / Diving Helm-Breaker).
     * Used by third-person attacks and first-person Tap mode.
     * @returns {boolean}
     */
    triggerThirdPersonAttack() {
        if (!this.sword) return false;
        const ac = this.player?.actionCoordinator;
        if (ac && !ac.canPerform('attack')) return false;
        if (this.player && this.player.isStaminaExhausted) {
            if (typeof this.player.notifyStaminaDenied === 'function') this.player.notifyStaminaDenied();
            return false;
        }
        if (this.player?.posture && typeof this.player.posture.recordAttackInput === 'function') {
            const animP = this.player.body?.animator;
            const isMidBusy = Boolean(animP && animP.tpAttackActive && animP.tpAttackPhase <= 2);
            const isRhythm = Boolean(animP && animP.tpAttackActive && animP.tpAttackPhase === 3);
            this.player.posture.recordAttackInput(isMidBusy, isRhythm);
        }
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';

        if (this.player && this.player.body && typeof this.player.body.play3PAttack === 'function') {
            this._cancelProceduralSlash();
            if (this.macroPlayer && this.macroPlayer.isPlaying) {
                this.macroPlayer.stop(this.swordPivot);
            }
            this.swordHeld = false;
            this.combatAlertTimer = 2.8;
            this.isOffGuard = false;

            let lookPitch = 0;
            if (this.player._baseLookQuat) {
                this._tempCamDir.set(0, 0, -1).applyQuaternion(this.player._baseLookQuat);
                lookPitch = Math.asin(THREE.MathUtils.clamp(this._tempCamDir.y, -1, 1));
            } else if (this.player.camera) {
                this.player.camera.getWorldDirection(this._tempCamDir);
                lookPitch = Math.asin(THREE.MathUtils.clamp(this._tempCamDir.y, -1, 1));
            }

            const steer = this._tpSteerScratch;
            const phys = this.player.body.physics;
            const dodge = this.player.actionCoordinator?.dodge;
            const evadeCounter = dodge?.counter > 0;
            const eligible = (evadeCounter || this.returnWindow > 0) && phys?.grounded &&
                !phys.isSliding && !phys.isSprinting && !phys.isGroundGripping;
            const keys = this.player.keys;
            const mobile = this.player.mobileControls;
            const step = ((keys?.d ? 1 : 0) - (keys?.a ? 1 : 0)) || (mobile?.visible ? mobile.moveX : 0);
            const side = evadeCounter ? dodge.side : this._clashResponse.side;
            steer.returnSide = eligible ? (Math.abs(step) > 0.25 ? Math.sign(step) : side) : 0;
            if (evadeCounter) dodge.counter = 0;
            this.returnWindow = 0;
            this.isGuarding = false;
            if (strikeMode === 'tap') {
                steer.active = true;
                steer.swayX = this._tpMouseSwayX;
                steer.swayY = this._tpMouseSwayY;
                steer.swayInfluence = Math.max(0.0, Number(this.procParams?.swayInfluence) || 1.4);
                steer.angleJitterDeg = Math.max(0.0, Number(this.procParams?.angleJitterDeg) || 18.0);
                steer.isFirstPerson = !is3P;
                return this.player.body.play3PAttack(lookPitch, this._on3PCutStartBound, steer);
            }
            steer.active = false;
            return this.player.body.play3PAttack(lookPitch, this._on3PCutStartBound, steer.returnSide ? steer : null);
        }

        // Headless fallback when no 3D PlayerBody is attached
        if (this.macroPlayer && this.macroPlayer.isPlaying) {
            this.macroPlayer.stop(this.swordPivot);
        }
        this.swordHeld = false;
        this.combatAlertTimer = 2.8;
        this.isOffGuard = false;
        if (!is3P && strikeMode === 'tap') {
            return this.triggerProceduralSlash();
        }
        this._cancelProceduralSlash();
        return this.triggerMacroCombo();
    }

    /**
     * Zero-GC cut-phase activation callback fired by ProceduralAnimator when a 3P strike enters its cut arc.
     * Synchronizes GPU ribbon trail, spatial swoosh SFX, 3P camera swing punch, and forward lunge impulse.
     * @param {Object} meta - Pre-allocated cut descriptor from ProceduralAnimator
     * @private
     */
    _on3PCutStart(meta) {
        if (!meta) return;
        this.combatAlertTimer = 2.8;
        this.isOffGuard = false;

        if (this.trail) {
            this._tpTrailSeed = (this._tpTrailSeed + 173.7) % 10000;
            this.trail.beginAttack({ power: meta.trailPower || 1.2, seed: this._tpTrailSeed });
            this._tpTrailStarted = true;
            this._wasSwinging = true;
        }

        const speed = meta.swooshSpeed || 1.65;
        const pan = meta.swooshPan || 0.0;
        if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
            eventBus.emit(GameEvents.SWORD_SWING, speed, true);
        } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
            window.audioManager.playSwordSwoosh(speed, pan);
        }

        const phys = this.player?.body?.physics;
        if (phys && typeof phys.applyCombatLunge === 'function') {
            // A close step has already spent the lunge during windup.
            // Do not shove the player through the rival on release.
            const planted = this.assist?.plant(this.player.body.animator?.tpAttackSeq);
            phys.applyCombatLunge(planted ? 0 : meta.lungeFwd || 0, meta.airLift || 0, meta, this.player._bodyInput);
        }
        const camSys = this.player?.cameraSystem;
        if (camSys && typeof camSys.triggerCombatAttackFeel === 'function') {
            camSys.triggerCombatAttackFeel(meta);
        }
        // Kinetic combat particle feedback (Zero-GC): ground-scraper slide sparks, spin-slash dust, air-rush burst
        if (phys && typeof window !== 'undefined' && window.particleIntegration && typeof window.particleIntegration.fire === 'function') {
            const p = phys.position;
            const aimYaw = (typeof phys.camYaw === 'number') ? (phys.camYaw + Math.PI) : (phys.yaw || 0);
            const fxFwdX = Math.sin(aimYaw);
            const fxFwdZ = Math.cos(aimYaw);
            const fx = this._tpFxParams;
            if (meta.scrapeSparks) {
                // Slide 1 Ground-Scraper: blade skims turf spitting real bouncing physical sparks + low dirt spray
                fx.position.x = p.x + fxFwdX * 0.75;
                fx.position.y = p.y + 0.14;
                fx.position.z = p.z + fxFwdZ * 0.75;
                fx.direction.x = -fxFwdX * 0.65;
                fx.direction.y = 0.75;
                fx.direction.z = -fxFwdZ * 0.65;
                fx.forward.x = fxFwdX;
                fx.forward.y = 0;
                fx.forward.z = fxFwdZ;
                fx.cameraPosition = this.player?.camera ? this.player.camera.position : null;
                if (window.physicalSparks && typeof window.physicalSparks.grindBurst === 'function') {
                    window.physicalSparks.grindBurst(fx.position, fx.direction, 0.95, p.y);
                } else {
                    fx.power = 1.15;
                    window.particleIntegration.fire('swordSpark', fx);
                }
                fx.power = 0.85;
                window.particleIntegration.fire('dashJump', fx);
            } else if (meta.skidSpinDust || meta.airRush) {
                // Turning 360° Spin-Slash, Sprint 3 Skid-Spin, Stance-Break Iaido Draw, Slide 2 Vault, or Air-Rush Blitz
                fx.position.x = p.x;
                fx.position.y = p.y + (meta.airRush ? 0.85 : 0.14);
                fx.position.z = p.z;
                fx.direction.x = -fxFwdX * 0.80;
                fx.direction.y = meta.airRush ? 0.15 : 0.52;
                fx.direction.z = -fxFwdZ * 0.80;
                fx.forward.x = fxFwdX;
                fx.forward.y = 0;
                fx.forward.z = fxFwdZ;
                fx.cameraPosition = this.player?.camera ? this.player.camera.position : null;
                fx.power = meta.id === 'sprint_3' ? 1.35 : 0.95;
                window.particleIntegration.fire('dashJump', fx);
            }
        }
        if (this.player && typeof this.player.consumeStamina === 'function') {
            this.player.consumeStamina(8, true);
        }
        if (this.player?.posture && typeof this.player.posture.recordSwing === 'function') {
            this.player.posture.recordSwing(meta);
        }
    }

    /**
     * Cancels any active procedural sway-driven slash and resets swing state.
     */
    _cancelProceduralSlash() {
        this._procActive = false;
        this._procIsCutting = false;
        this._procBuffered = false;
        this._procPhase = 0;
        this._procTime = 0;
        this._procCurrentLungeZ = 0;
        this._procHasLastPose = false;
    }

    /**
     * Triggers an organic 1P katana slash driven by live blade sway & stabilizer momentum.
     * Supports coordinate-to-coordinate combos: chained clicks begin at the previous slash's
     * final coordinates and sweep across an opposing curved crescent arc.
     * Zero-GC: uses only pre-allocated scalar state.
     * @returns {boolean}
     */
    triggerProceduralSlash() {
        if (!this.sword) {
            this._procBuffered = false;
            return false;
        }
        if (this.player && this.player.isStaminaExhausted) {
            this._procBuffered = false;
            if (typeof this.player.notifyStaminaDenied === 'function') this.player.notifyStaminaDenied();
            return false;
        }

        if (this._procActive && (this._procPhase === 1 || this._procPhase === 2)) {
            if (this.player?.posture) this.player.posture.recordAttackInput(true, false);
            this._procBuffered = true;
            return true;
        }
        if (this.player?.posture) {
            const isRhythm = Boolean(this._procActive && this._procPhase === 3);
            this.player.posture.recordAttackInput(false, isRhythm);
            this.player.posture.recordSwing(null);
        }

        if (this.player && typeof this.player.consumeStamina === 'function') {
            this.player.consumeStamina(7, true);
        }

        if (this.macroPlayer && this.macroPlayer.isPlaying) {
            this.macroPlayer.stop(this.swordPivot);
        }

        const p = this.procParams;
        const swayInf = Math.max(0.0, Number(p.swayInfluence) || 0);
        const chaining = Boolean(
            (this._procActive && (this._procPhase === 3 || this._procPhase === 4)) ||
            (this._procHasLastPose && this._procComboResetTimer > 0)
        );

        const curYaw = chaining ? this.handTarget.x : (this.swordYaw || this.handTarget.x || 0);
        const curPitch = chaining ? this.handTarget.y : (this.swordPitch || this.handTarget.y || 0);
        const curRoll = this._procRoll || 0;
        const velYaw = this.stabilizer ? (this.stabilizer._velYaw.val || 0) : 0;
        const velPitch = this.stabilizer ? (this.stabilizer._velPitch.val || 0) : 0;

        let dirX = 0;
        let dirY = 0;
        const velMag = Math.hypot(velYaw, velPitch);
        const poseMag = Math.hypot(curYaw, curPitch);
        const velThreshold = swayInf > 0.05 ? (0.75 / Math.max(0.25, swayInf)) : Infinity;
        const poseThreshold = swayInf > 0.05 ? (0.12 / Math.max(0.25, swayInf)) : Infinity;

        if (chaining) {
            // Coordinate-to-coordinate combo: always sweep from Hit N's ending coordinate across to the opposite side
            const oppX = (Math.abs(curYaw) > 0.1) ? -Math.sign(curYaw) : -Math.sign(this._procDirX || 1);
            const step = this._procComboStep % 4;
            let stepY = -0.35;
            if (step === 0) stepY = -0.58;       // high-to-low diagonal
            else if (step === 1) stepY = 0.52;   // rising uppercut diagonal
            else if (step === 2) stepY = -0.14;  // wide horizontal level slash
            else stepY = -0.75;                  // steep downward cross-cut

            dirX = oppX;
            dirY = stepY;

            // Blend subtle live sway steering into the chained cut plane
            if (swayInf > 0.05 && velMag >= velThreshold) {
                dirY = THREE.MathUtils.clamp(dirY + (velPitch / velMag) * 0.35 * Math.min(1.5, swayInf), -0.9, 0.9);
            }
        } else if (velMag >= velThreshold) {
            // Continue and amplify existing live angular sway velocity
            dirX = velYaw / velMag;
            dirY = velPitch / velMag;
        } else if (poseMag >= poseThreshold) {
            // Cut back across center from the side the blade is currently leaning toward
            const animBob = this.player?.body?.animator;
            const bobPhase = (animBob && typeof animBob.theta === 'number') ? animBob.theta : ((this.player && this.player.bobPhase) || 0);
            const bobW = (animBob && typeof animBob.walkWeight === 'number') ? animBob.walkWeight : ((this.player && this.player._bobWeight) || 0);
            dirX = (-curYaw + Math.cos(bobPhase) * bobW * 0.22) * swayInf;
            dirY = -curPitch * swayInf;
            if (Math.abs(dirX) < 0.25) {
                dirX = (this._procComboStep % 2 === 0) ? 0.9 : -0.9;
            }
        } else {
            // Cycle 4 natural katana angles when triggered from neutral rest
            const step = this._procComboStep % 4;
            if (step === 0) { dirX = 0.92; dirY = -0.39; }
            else if (step === 1) { dirX = -0.92; dirY = 0.39; }
            else if (step === 2) { dirX = 0.98; dirY = -0.18; }
            else { dirX = -0.85; dirY = -0.52; }
        }

        // Apply configured organic angle variation while preserving cross-body side when chaining
        const jitterRad = THREE.MathUtils.degToRad(Math.max(0, Number(p.angleJitterDeg) || 0));
        const jitter = jitterRad > 0 ? (Math.random() - 0.5) * 2.0 * jitterRad : 0;
        const cosJ = Math.cos(jitter);
        const sinJ = Math.sin(jitter);
        const rotX = dirX * cosJ - dirY * sinJ;
        const rotY = dirX * sinJ + dirY * cosJ;
        const invLen = 1.0 / (Math.hypot(rotX, rotY) || 1.0);
        dirX = rotX * invLen;
        dirY = rotY * invLen;

        if (chaining && (dirX * this._procDirX) > 0.2) {
            dirX = -this._procDirX;
        }

        const maxYawRad = Math.max(Math.PI, THREE.MathUtils.degToRad(this.swordParams.maxYawDegrees));
        const maxPitchRad = Math.max(1.35, THREE.MathUtils.degToRad(this.swordParams.maxPitchDegrees));
        const sweepYaw = Math.max(0.20, Number(p.sweepYaw) || 1.95);
        const sweepPitch = Math.max(0.08, Number(p.sweepPitch) || 0.98);
        const basePull = Math.max(0.02, Number(p.windupPull) || 0.5);
        const speedMult = Math.max(0.25, Number(p.speedMultiplier) || 1.5);

        const windupSec = Math.max(0.008, (Number(p.windupMs) || 150) * 0.001) / speedMult;
        const cutSec = Math.max(0.03, (Number(p.cutMs) || 240) * 0.001) / speedMult;
        const holdSec = Math.max(0.04, (Number(p.comboHoldMs) || 280) * 0.001) / speedMult;
        const recoverSec = Math.max(0.04, (Number(p.recoverMs) || 160) * 0.001) / speedMult;

        const bladeRollRad = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Number(p.bladeRollDeg) || 74.0, 0, 120));
        const cutRollSign = dirX >= 0 ? 1.0 : -1.0;
        const arcCurve = THREE.MathUtils.clamp(Number(p.arcCurve) || 0.44, 0, 1.0);

        this._procDirX = dirX;
        this._procDirY = dirY;
        this._procStartYaw = curYaw;
        this._procStartPitch = curPitch;
        this._procStartRoll = curRoll;

        // End coordinate for this strike
        this._procEndYaw = THREE.MathUtils.clamp(dirX * sweepYaw, -maxYawRad, maxYawRad);
        this._procEndPitch = THREE.MathUtils.clamp(dirY * sweepPitch, -maxPitchRad, maxPitchRad);
        this._procEndRoll = cutRollSign * bladeRollRad * 0.85;

        // Parabolic crescent bow perpendicular to the straight chord for organic swinging arc
        const bowSign = dirY > 0.25 ? 0.65 : -1.0;
        this._procArcBowPitch = sweepPitch * arcCurve * bowSign;
        this._procArcBowYaw = dirX * sweepYaw * arcCurve * 0.14;

        this._procCutDur = cutSec;
        this._procHoldDur = holdSec;
        this._procRecoverDur = recoverSec;
        this._procTime = 0;
        this._procBuffered = false;
        this._procActive = true;
        this._procComboStep = (this._procComboStep + 1) % 4;
        this._procComboResetTimer = Math.max(holdSec + 0.14, (Number(p.comboWindowMs) || 650) * 0.001);
        this.combatAlertTimer = 2.5;
        this.isOffGuard = false;

        if (chaining) {
            // Coordinate combo: start immediately at previous stroke's final pose with zero pullback reset
            this._procWindYaw = curYaw;
            this._procWindPitch = curPitch;
            this._procWindRoll = curRoll;
            this._procWindupDur = 0;
            this._enterProceduralCutPhase();
        } else {
            // Initial strike from idle/sway: cock blade back cleanly into the cut plane
            this._procWindYaw = THREE.MathUtils.clamp(curYaw * 0.25 - dirX * (sweepYaw * 0.36 + basePull), -maxYawRad, maxYawRad);
            this._procWindPitch = THREE.MathUtils.clamp(curPitch * 0.25 - dirY * (sweepPitch * 0.35 + basePull * 0.3), -maxPitchRad, maxPitchRad);
            this._procWindRoll = -cutRollSign * bladeRollRad * 0.55;
            this._procWindupDur = windupSec;
            this._procPhase = 1;
            this._procIsCutting = false;
        }

        return true;
    }

    _enterProceduralCutPhase() {
        this._procPhase = 2;
        this._procTime = 0;
        this._procIsCutting = true;

        const slashType = (Math.abs(this._procDirY) > 0.7 && Math.abs(this._procDirX) < 0.35) ? 'thrust' : 'horizontal';
        if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
            this.player.body.playSlash(slashType, 0.28);
        }

        const pan = THREE.MathUtils.clamp(-this._procDirX * 0.6, -0.65, 0.65);
        const speedIntensity = 1.45 + (this._procComboStep % 2) * 0.25;
        if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
            eventBus.emit(GameEvents.SWORD_SWING, speedIntensity, false);
        } else if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
            window.audioManager.playSwordSwoosh(speedIntensity, pan);
        }
    }

    _updateProceduralSlash(deltaTime) {
        if (this._procComboResetTimer > 0) {
            this._procComboResetTimer -= deltaTime;
            if (this._procComboResetTimer <= 0) {
                this._procComboResetTimer = 0;
                this._procComboStep = 0;
                this._procHasLastPose = false;
            }
        }

        if (!this._procActive) {
            this._procIsCutting = false;
            this._procCurrentLungeZ = 0;
            if (Math.abs(this._procRoll) > 0.0005) {
                this._procRoll = THREE.MathUtils.lerp(this._procRoll, 0, Math.min(1.0, Math.max(0, deltaTime) * 14.0));
            } else {
                this._procRoll = 0;
            }
            return;
        }

        const safeDt = Math.min(0.05, Math.max(0, deltaTime));
        this._procTime += safeDt;

        // Phase 1: Windup draw
        if (this._procPhase === 1) {
            const u = Math.min(1.0, this._procTime / (this._procWindupDur || 0.08));
            const f = u * u * (3.0 - 2.0 * u);
            this.handTarget.x = THREE.MathUtils.lerp(this._procStartYaw, this._procWindYaw, f);
            this.handTarget.y = THREE.MathUtils.lerp(this._procStartPitch, this._procWindPitch, f);
            this._procRoll = THREE.MathUtils.lerp(this._procStartRoll, this._procWindRoll, f);
            this._procCurrentLungeZ = 0.08 * f;
            this._procIsCutting = false;

            if (u >= 1.0) {
                this._enterProceduralCutPhase();
            }
            return;
        }

        // Phase 2: Fluid Curved Whip Cut
        if (this._procPhase === 2) {
            const u = Math.min(1.0, this._procTime / (this._procCutDur || 0.16));
            // Quintic S-curve blended with fast-out whip for non-rigid acceleration & follow-through
            const sCurve = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
            const inv = 1.0 - u;
            const fastOut = 1.0 - Math.pow(inv, 2.35);
            const whip = THREE.MathUtils.lerp(sCurve, fastOut, 0.38);
            const arcSin = Math.sin(u * Math.PI);

            this.handTarget.x = THREE.MathUtils.lerp(this._procWindYaw, this._procEndYaw, whip) + this._procArcBowYaw * arcSin;
            this.handTarget.y = THREE.MathUtils.lerp(this._procWindPitch, this._procEndPitch, whip) + this._procArcBowPitch * arcSin;

            // Dynamic wrist cut roll peaks mid-arc before settling smoothly into end coordinate roll
            const baseRoll = THREE.MathUtils.lerp(this._procWindRoll, this._procEndRoll, whip);
            const peakRollBoost = (this._procEndRoll >= 0 ? 1 : -1) * 0.35 * arcSin;
            this._procRoll = baseRoll + peakRollBoost;

            const lungeZ = Number(this.procParams?.lungeZ);
            this._procCurrentLungeZ = -(Number.isFinite(lungeZ) ? lungeZ : 0.34) * arcSin;
            this._procIsCutting = true;

            if (u >= 1.0) {
                this._procIsCutting = false;
                this._procLastEndYaw = this._procEndYaw;
                this._procLastEndPitch = this._procEndPitch;
                this._procLastEndRoll = this._procEndRoll;
                this._procHasLastPose = true;

                this.handTarget.x = this._procEndYaw;
                this.handTarget.y = this._procEndPitch;
                this._procRoll = this._procEndRoll;
                this._procStartYaw = this._procEndYaw;
                this._procStartPitch = this._procEndPitch;
                this._procStartRoll = this._procEndRoll;

                if (this._procBuffered) {
                    this._procBuffered = false;
                    this._procPhase = 3;
                    this._procTime = 0;
                    this.triggerProceduralSlash();
                } else {
                    this._procPhase = 3;
                    this._procTime = 0;
                }
            }
            return;
        }

        // Phase 3: Coordinated Combo Hold (poised at Hit N end coordinate ready for Hit N+1)
        if (this._procPhase === 3) {
            if (this._procBuffered) {
                this._procBuffered = false;
                if (this.triggerProceduralSlash()) return;
            }
            const u = Math.min(1.0, this._procTime / (this._procHoldDur || 0.18));
            const settle = Math.sin(u * Math.PI) * 0.04;
            this.handTarget.x = this._procEndYaw + this._procDirX * settle;
            this.handTarget.y = this._procEndPitch + this._procDirY * settle * 0.5;
            this._procRoll = THREE.MathUtils.lerp(this._procStartRoll, this._procEndRoll * 0.85, u);
            this._procCurrentLungeZ = THREE.MathUtils.lerp(this._procCurrentLungeZ, 0, Math.min(1.0, safeDt * 14.0));
            this._procIsCutting = false;

            if (u >= 1.0) {
                this._procPhase = 4;
                this._procTime = 0;
                this._procStartYaw = this.handTarget.x;
                this._procStartPitch = this.handTarget.y;
                this._procStartRoll = this._procRoll;
            }
            return;
        }

        // Phase 4: Graceful recovery back to neutral stance once combo window pauses
        if (this._procPhase === 4) {
            if (this._procBuffered) {
                this._procBuffered = false;
                if (this.triggerProceduralSlash()) return;
            }
            const u = Math.min(1.0, this._procTime / (this._procRecoverDur || 0.11));
            const f = u * u * (3.0 - 2.0 * u);
            this.handTarget.x = THREE.MathUtils.lerp(this._procStartYaw, 0, f);
            this.handTarget.y = THREE.MathUtils.lerp(this._procStartPitch, 0, f);
            this._procRoll = THREE.MathUtils.lerp(this._procStartRoll, 0, f);
            this._procCurrentLungeZ = THREE.MathUtils.lerp(this._procCurrentLungeZ, 0, Math.min(1.0, safeDt * 18.0));
            this._procIsCutting = false;

            if (u >= 1.0) {
                this._cancelProceduralSlash();
                this._procRoll = 0;
                this.handTarget.set(0, 0);
            }
        }
    }

    /**
     * Captures live mouse look-turn momentum for Tap/Procedural cut-steering in both 1P and 3P,
     * and drives idle 1P katana look-turn inertia sway when not actively swinging.
     * Zero-GC: mutates pre-allocated scalar state only.
     * @param {{movementX?: number, movementY?: number}} event
     */
    handleProceduralLookSway(event) {
        if (!this.sword || this.isGuarding || this.swordHeld) return;
        const dx = event?.movementX || 0;
        const dy = event?.movementY || 0;
        if (dx === 0 && dy === 0) return;

        const sensMult = this.swordSensitivityMultiplier !== undefined ? this.swordSensitivityMultiplier : 1.0;
        const swayWidth = Math.max(0.5, Number(this.procParams?.swayWidth) || 1.45);

        // Accumulate normalized mouse-sway steering vector in BOTH 1P and 3P (+X right, +Y up)
        const steerGain = 0.015 * Math.max(0.35, sensMult) * Math.min(1.6, swayWidth);
        this._tpMouseSwayX = THREE.MathUtils.clamp(this._tpMouseSwayX + dx * steerGain, -1.0, 1.0);
        this._tpMouseSwayY = THREE.MathUtils.clamp(this._tpMouseSwayY - dy * steerGain * 0.85, -1.0, 1.0);

        // Idle 1P katana viewmodel look-turn inertia sway (skipped in 3P or during active strikes)
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        const isTpActive = Boolean(this.player?.body?.animator?.tpAttackActive);
        if (is3P || this._procActive || isTpActive) return;

        const rawSens = this.swordParams.swordSensitivity * sensMult;
        const lookScale = Math.max(0.0001, rawSens) * 0.55 * swayWidth;

        this.handTarget.x = THREE.MathUtils.clamp(this.handTarget.x - dx * lookScale, -1.35, 1.35);
        this.handTarget.y = THREE.MathUtils.clamp(this.handTarget.y - dy * lookScale * 0.7, -0.75, 0.75);
    }

    applyProceduralSlashPreset(presetName) {
        const preset = PROCEDURAL_SLASH_PRESETS[presetName];
        if (!preset) return;
        this.procPresetName = presetName;
        Object.assign(this.procParams, preset);
        this.saveProceduralSlashConfig();
        this._refreshProceduralSlashGui();
    }

    loadSavedProceduralSlashConfig() {
        try {
            if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
                const saved = localStorage.getItem('agy_proc_slash');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed && typeof parsed === 'object') {
                        for (const key of Object.keys(DEFAULT_PROCEDURAL_SLASH_CONFIG)) {
                            if (typeof parsed[key] === 'number' && Number.isFinite(parsed[key])) {
                                this.procParams[key] = parsed[key];
                            }
                        }
                        if (typeof parsed.preset === 'string' && (PROCEDURAL_SLASH_PRESETS[parsed.preset] || parsed.preset === 'Custom')) {
                            this.procPresetName = parsed.preset;
                        }
                    }
                }
            }
        } catch (_) {}
    }

    saveProceduralSlashConfig() {
        try {
            if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
                localStorage.setItem('agy_proc_slash', JSON.stringify({
                    preset: this.procPresetName,
                    ...this.procParams
                }));
            }
        } catch (_) {}
    }

    resetProceduralSlashConfig() {
        this.applyProceduralSlashPreset('Balanced Katana');
    }

    _refreshProceduralSlashGui() {
        if (!this._procGuiControllers) return;
        for (let i = 0; i < this._procGuiControllers.length; i++) {
            const ctrl = this._procGuiControllers[i];
            if (ctrl && typeof ctrl.updateDisplay === 'function') ctrl.updateDisplay();
        }
    }


    onTransitionStart(fromMode, toMode, duration) {
        this.isTransitioning = true;
        this.transFrom = fromMode;
        this.transTo = toMode;
        this.transDuration = duration;
        this.transTime = 0.0;
    }

    onCameraModeChange(mode) {
        if (!this.sword) {
            // Keep ticking GPU trail pool while fading after dropping the katana
            if (this.trail && this._trailInitialized) {
                this._trailState.active = false;
                this._trailState.phase = 'idle';
                this.trail.update(0.016, performance.now() * 0.001, this._trailState);
            }
            return;
        }
        this._cancelProceduralSlash();
        const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';
        if (mode === 'FIRST_PERSON' && strikeMode === 'freestyle') {
            this._tpTrailStarted = false;
            this.player?.body?.cancel3PAttack?.();
        }
        this.isTransitioning = false;
        const combatMount = this.player.body?.getCombatMount?.();

        // Ensure swordPivot is ALWAYS attached to combatMount (never to camera)
        if (combatMount && this.swordPivot.parent !== combatMount) {
            combatMount.add(this.swordPivot);
        }

        // Ensure sword is permanently socketed into right hand (handR)
        const handR = this.player.body?.skeleton?.bones?.handR;
        if (handR && this.sword.parent !== handR) {
            handR.add(this.sword);
        }

        this.swordPivot.visible = true;

        if (this.player.body?.swordArmIK) {
            this.player.body.swordArmIK.attachCombatTarget(this.gripAnchor, this.sword);
        }
    }

    /**
     * Loads saved sprint placement and rotation parameters from browser localStorage.
     */
    loadSavedSprintConfig() {
        try {
            if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
                const saved = localStorage.getItem('agy_sword_sprint');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed.sprintPivotX !== undefined) this.swordParams.sprintPivotX = parsed.sprintPivotX;
                    if (parsed.sprintPivotY !== undefined) this.swordParams.sprintPivotY = parsed.sprintPivotY;
                    if (parsed.sprintPivotZ !== undefined) this.swordParams.sprintPivotZ = parsed.sprintPivotZ;
                    if (parsed.sprintRotX !== undefined) this.swordParams.sprintRotX = parsed.sprintRotX;
                    if (parsed.sprintRotY !== undefined) this.swordParams.sprintRotY = parsed.sprintRotY;
                    if (parsed.sprintRotZ !== undefined) this.swordParams.sprintRotZ = parsed.sprintRotZ;
                    if (parsed.bobSprintAmpY !== undefined) this.swordParams.bobSprintAmpY = parsed.bobSprintAmpY;
                    if (parsed.bobSprintAmpX !== undefined) this.swordParams.bobSprintAmpX = parsed.bobSprintAmpX;
                    if (parsed.bobSprintRotPitch !== undefined) this.swordParams.bobSprintRotPitch = parsed.bobSprintRotPitch;
                    if (parsed.bobSprintRotRoll !== undefined) this.swordParams.bobSprintRotRoll = parsed.bobSprintRotRoll;
                    if (parsed.bobSprintRotYaw !== undefined) this.swordParams.bobSprintRotYaw = parsed.bobSprintRotYaw;

                    if (parsed.sprint3PX !== undefined) this.swordParams3P.sprintX = parsed.sprint3PX;
                    if (parsed.sprint3PY !== undefined) this.swordParams3P.sprintY = parsed.sprint3PY;
                    if (parsed.sprint3PZ !== undefined) this.swordParams3P.sprintZ = parsed.sprint3PZ;
                    if (parsed.sprint3PRotX !== undefined) this.swordParams3P.sprintRotX = parsed.sprint3PRotX;
                    if (parsed.sprint3PRotY !== undefined) this.swordParams3P.sprintRotY = parsed.sprint3PRotY;
                    if (parsed.sprint3PRotZ !== undefined) this.swordParams3P.sprintRotZ = parsed.sprint3PRotZ;

                    const anim = this.player?.body?.animator;
                    if (anim?.sprintTuning) {
                        if (parsed.sprintArmPitch !== undefined) anim.sprintTuning.armPitch = parsed.sprintArmPitch;
                        if (parsed.sprintArmAbduction !== undefined) anim.sprintTuning.armAbduction = parsed.sprintArmAbduction;
                        if (parsed.sprintElbowFlex !== undefined) anim.sprintTuning.elbowFlex = parsed.sprintElbowFlex;
                    }
                }
            }
        } catch (_) {}
    }

    /**
     * Persists active sprint stance and kinematics to browser localStorage.
     */
    saveSprintConfig() {
        try {
            if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
                const anim = this.player?.body?.animator;
                const data = {
                    sprintPivotX: this.swordParams.sprintPivotX,
                    sprintPivotY: this.swordParams.sprintPivotY,
                    sprintPivotZ: this.swordParams.sprintPivotZ,
                    sprintRotX: this.swordParams.sprintRotX,
                    sprintRotY: this.swordParams.sprintRotY,
                    sprintRotZ: this.swordParams.sprintRotZ,
                    bobSprintAmpY: this.swordParams.bobSprintAmpY,
                    bobSprintAmpX: this.swordParams.bobSprintAmpX,
                    bobSprintRotPitch: this.swordParams.bobSprintRotPitch,
                    bobSprintRotRoll: this.swordParams.bobSprintRotRoll,
                    bobSprintRotYaw: this.swordParams.bobSprintRotYaw,

                    sprint3PX: this.swordParams3P.sprintX,
                    sprint3PY: this.swordParams3P.sprintY,
                    sprint3PZ: this.swordParams3P.sprintZ,
                    sprint3PRotX: this.swordParams3P.sprintRotX,
                    sprint3PRotY: this.swordParams3P.sprintRotY,
                    sprint3PRotZ: this.swordParams3P.sprintRotZ,

                    sprintArmPitch: anim?.sprintTuning?.armPitch ?? DEFAULT_SPRINT_CONFIG.sprintArmPitch,
                    sprintArmAbduction: anim?.sprintTuning?.armAbduction ?? DEFAULT_SPRINT_CONFIG.sprintArmAbduction,
                    sprintElbowFlex: anim?.sprintTuning?.elbowFlex ?? DEFAULT_SPRINT_CONFIG.sprintElbowFlex
                };
                localStorage.setItem('agy_sword_sprint', JSON.stringify(data));
            }
        } catch (_) {}
    }

    /**
     * Resets sprint stance parameters across 1P viewmodel and 3P kinematics to canonical defaults.
     */
    resetSprintConfig() {
        const d = DEFAULT_SPRINT_CONFIG;
        this.swordParams.sprintPivotX = d.sprintPivotX;
        this.swordParams.sprintPivotY = d.sprintPivotY;
        this.swordParams.sprintPivotZ = d.sprintPivotZ;
        this.swordParams.sprintRotX = d.sprintRotX;
        this.swordParams.sprintRotY = d.sprintRotY;
        this.swordParams.sprintRotZ = d.sprintRotZ;
        this.swordParams.bobSprintAmpY = d.bobSprintAmpY;
        this.swordParams.bobSprintAmpX = d.bobSprintAmpX;
        this.swordParams.bobSprintRotPitch = d.bobSprintRotPitch;
        this.swordParams.bobSprintRotRoll = d.bobSprintRotRoll;
        this.swordParams.bobSprintRotYaw = d.bobSprintRotYaw;

        this.swordParams3P.sprintX = d.sprint3PX;
        this.swordParams3P.sprintY = d.sprint3PY;
        this.swordParams3P.sprintZ = d.sprint3PZ;
        this.swordParams3P.sprintRotX = d.sprint3PRotX;
        this.swordParams3P.sprintRotY = d.sprint3PRotY;
        this.swordParams3P.sprintRotZ = d.sprint3PRotZ;

        const anim = this.player?.body?.animator;
        if (anim?.sprintTuning) {
            anim.sprintTuning.armPitch = d.sprintArmPitch;
            anim.sprintTuning.armAbduction = d.sprintArmAbduction;
            anim.sprintTuning.elbowFlex = d.sprintElbowFlex;
        }
        this.saveSprintConfig();
    }

    equip(sword) {
        this.sword = sword;
        this.droppedSword = null;
        this.loadSavedSprintConfig();

        if (!this.gripAnchor) this.gripAnchor = createGripTarget(this.swordPivot);

        // Ensure swordPivot is on combatMount
        const combatMount = this.player.body?.getCombatMount?.();
        if (combatMount && this.swordPivot.parent !== combatMount) {
            combatMount.add(this.swordPivot);
        }

        // Permanently socket sword into handR
        const handR = this.player.body?.skeleton?.bones?.handR;
        if (handR) {
            handR.add(this.sword);
        }

        if (this.player.body?.swordArmIK) {
            this.player.body.swordArmIK.attachCombatTarget(this.gripAnchor, this.sword);
        }

        const currentMode = this.player.cameraSystem ? this.player.cameraSystem.mode : 'THIRD_PERSON';
        this.onCameraModeChange(currentMode);
        
        if (this.stabilizer) {
            this.stabilizer.reset();
        }
        
        // Make sure it doesn't fall through ground while held
        if (typeof window !== 'undefined' && window.physicsObjects) {
            const physIndex = window.physicsObjects.indexOf(this.sword);
            if (physIndex > -1) {
                window.physicsObjects.splice(physIndex, 1);
            }
        }

        // Pre-initialize edge nodes and trail meshes immediately (zero first-hit allocation stutter)
        this._initSwordEdgeNodes();
        if (this.trail) {
            this.trail.ensureInScene();
            if (!this._trailInitialized) {
                this.trail.init({
                    motion: globalThis.window?.particleIntegration?.motion,
                    scene: this.player.scene,
                    sword: this.sword,
                    camera: this.player.camera,
                    bladeRoot: this.swordEdgeNodes[0],
                    bladeTip: this.swordEdgeNodes[this.swordEdgeNodes.length - 1]
                }).then(() => {
                    this._trailInitialized = true;
                }).catch(e => {
                    console.warn('[SlashAbility] trail init:', e);
                });
            } else {
                this.trail.setBladeNodes(this.swordEdgeNodes[0], this.swordEdgeNodes[this.swordEdgeNodes.length - 1]);
            }
        }

        // Sync player combat mode and HUD
        if (this.player && typeof this.player.setCombatMode === 'function') {
            this.player.setCombatMode('SWORD');
        }
        if (this._hasEquippedOnce && this.player?.body?.playActionPose) {
            this.player.body.playActionPose('weapon_swap', 0.9, 1);
        }
        this._hasEquippedOnce = true;
    }

    _initSwordEdgeNodes() {
        if (!this.sword || this.swordEdgeNodes) return;
        const params = (typeof window !== 'undefined' && window.edgeParams) || SWORD_EDGE;
        this.swordEdgeNodes = [];
        this.swordEdgeMaster = new THREE.Group();
        orientEdge(this.swordEdgeMaster.rotation, params);
        this.sword.add(this.swordEdgeMaster);

        for(let i=0; i < params.numNodes; i++) {
            const node = new THREE.Object3D();
            const t = i / (params.numNodes - 1);
            node.position.set(
                params.offsetX + Math.sin(t * Math.PI) * params.curveX,
                THREE.MathUtils.lerp(params.startY, params.endY, t),
                params.offsetZ + Math.sin(t * Math.PI) * params.curveZ
            );
            this.swordEdgeMaster.add(node);
            this.swordEdgeNodes.push(node);
        }

        this._nodeWorldPositions = this.swordEdgeNodes.map(() => new THREE.Vector3());
        this._prevNodeWorldPositions = this.swordEdgeNodes.map(() => new THREE.Vector3());
        this._bladeVelocity = new THREE.Vector3();

        const firstPos = this.swordEdgeNodes[0].position;
        const lastPos  = this.swordEdgeNodes[params.numNodes - 1].position;
        const localSpan = firstPos.distanceTo(lastPos);
        const maxSagitta = Math.hypot(params.curveX || 0, params.curveZ || 0);
        this._broadPhaseRadiusSq = (localSpan * 0.5 + maxSagitta + 4.0) ** 2;
    }

    resetExchange() {
        this.assist?.clear();
        this.bind?.reset();
        if (this.returnWindow > 0) this.player?.actionCoordinator?.clearQueuedAttack?.();
        this.returnWindow = this.guardRecovery = 0;
        this.guardHeld = this.isGuarding = false;
        this.player?.body?.animator?.guard?.reset();
    }

    drop() {
        if (!this.sword) {
            // Keep ticking GPU trail pool while fading after dropping the katana
            if (this.trail && this._trailInitialized) {
                this._trailState.active = false;
                this._trailState.phase = 'idle';
                this.trail.update(0.016, performance.now() * 0.001, this._trailState);
            }
            return;
        }
        const ac = this.player?.actionCoordinator;
        if (ac && !ac.canPerform('weapon_swap')) return;
        this.resetExchange();
        const droppedSword = this.sword;

        // 1. Capture exact world-space position & orientation before detaching
        droppedSword.getWorldPosition(this._dropTargetPos);
        droppedSword.getWorldQuaternion(this._dropTargetQuat);

        // 2. Detach from 3P character skeleton handR and SwordArmIK
        if (this.player.body?.swordArmIK) {
            this.player.body.swordArmIK.detachWeapon();
        }
        if (this.swordPivot) {
            this.swordPivot.remove(droppedSword);
        }

        // 3. Add to the world scene at exact transform
        this.player.scene.add(droppedSword);
        droppedSword.position.copy(this._dropTargetPos);
        droppedSword.quaternion.copy(this._dropTargetQuat);
        droppedSword.scale.set(1, 1, 1);

        // Ensure all visual meshes remain 100% visible in the world
        droppedSword.traverse((child) => {
            if (child.isMesh) {
                child.visible = true;
                child.castShadow = true;
                child.receiveShadow = true;
            }
        });

        // 4. Initialize physical velocities for PhysicsEngine (Pure drop, no forward throw)
        if (!droppedSword.velocity) droppedSword.velocity = new THREE.Vector3();
        
        const playerVel = this.player?.body?.physics?.velocity || this.player?.velocity;
        if (playerVel) {
            // Inherit subtle horizontal drift if the player is moving, with slight downward release
            droppedSword.velocity.set(playerVel.x * 0.25, -0.2, playerVel.z * 0.25);
        } else {
            // Fall straight down under gravity
            droppedSword.velocity.set(0, -0.2, 0);
        }
        
        if (!droppedSword.angularVelocity) droppedSword.angularVelocity = new THREE.Vector3();
        // Gentle natural tilt so the blade settles flat toward the ground
        droppedSword.angularVelocity.set(0.15, 0.0, 0.05);
        
        // Mark as dropped physics prop (not a projectile)
        droppedSword.userData.isProjectile = false;
        droppedSword.userData.isSword = true;
        droppedSword.physicsOffsetY = 0.15; // Ground bounce clearance

        // Clean up edge nodes and trail attached to the sword
        if (this.swordEdgeMaster) {
            droppedSword.remove(this.swordEdgeMaster);
            this.swordEdgeMaster = null;
        }
        this.swordEdgeNodes = null;
        this._nodeWorldPositions = null;

        if (this.trail) {
            this.trail.breakTrail();
        }

        // Register in PhysicsEngine for gravity, ground bounce, friction, and mob collisions
        const physArr = (typeof window !== 'undefined' && window.physicsObjects) || (this.player.scene && this.player.scene.physicsObjects);
        if (physArr && physArr.indexOf(droppedSword) === -1) {
            physArr.push(droppedSword);
        }

        // 5. Retain dropped sword reference for retrieval / pickup
        this.droppedSword = droppedSword;
        this.sword = null;
        this.swordHeld = false;
        this._cancelProceduralSlash();
        this._tpTrailStarted = false;
        this.player?.body?.cancel3PAttack?.();
        if (this.stabilizer) {
            this.stabilizer.reset();
        }
        this._strokeActive = false;
        this._strokeDuration = 0;
        this._strokeLowSpeedTime = 0;

        // Switch combat mode to UNARMED / GRAB
        if (this.player && typeof this.player.setCombatMode === 'function') {
            this.player.setCombatMode('GRAB');
        }
        if (this.player?.body?.playActionPose) {
            this.player.body.playActionPose('weapon_swap', 0.85, -1);
        }

        // Play sheathe / drop audio chime
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSheathe === 'function') {
            window.audioManager.playSwordSheathe({ drop: true });
        }
    }

    /**
     * Triggers physical katana rebound recoil and cancels the active stroke.
     * Invoked when this sword clashes with an opposing blade in mid-air.
     * @param {THREE.Vector3|Object} clashPos - 3D world coordinates of contact
     * @param {THREE.Vector3|Object} [normal] - Clash impulse normal
     */
    triggerClashRecoil(clashPos, normal = null, outcome = null) {
        this.bind.pending = 0;
        this.contactSwing = false;
        const body = this.player?.body;
        const response = this._clashResponse;
        response.resolve(body?.physics?.position, body?.physics?.yaw || 0, clashPos, body?.animator, normal);
        const side = response.side;
        // A tap from before contact must not fire a return automatically.
        this.player?.actionCoordinator?.clearQueuedAttack?.();
        // Only grounded, balanced contacts grant a single player-initiated return.
        this.returnWindow = outcome === 'dominant' ? 0.56 : outcome === 'even' ? 0.46 : 0;
        if (outcome === 'overpowered' || outcome === 'shattered') this.onGuardEnd?.();
        if (this.returnWindow && this.isGuarding) response.intensity *= 0.78;
        this.swordHeld = false;
        // 1. Interrupt active mouse-drag stroke, procedural slash, or macro
        this._strokeActive = false;
        this._strokeDuration = 0;
        this._strokeLowSpeedTime = 0;
        this._cancelProceduralSlash();
        this._tpTrailStarted = false;
        this.player?.body?.cancel3PAttack?.();
        if (this.macroPlayer && this.macroPlayer.isPlaying) {
            this.macroPlayer.stop(this.swordPivot);
        }

        const is1P = !(this.player && this.player.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');

        // 2. Physical 2nd-order harmonic spring rebound impulse (more violent in close-up 1P)
        if (this.stabilizer && typeof this.stabilizer.addRecoilImpulse === 'function') {
            const dirX = side * 0.75;
            const dirY = Math.abs(this._strokeDirY) > 0.05 ? this._strokeDirY : 0.65;
            const scale = is1P ? 1.48 : 1.15;
            const recoilYaw = -dirX * 26.0 * scale;
            const recoilPitch = -dirY * 22.0 * scale;
            const recoilRoll = -dirX * 0.55 * scale;
            this.stabilizer.addRecoilImpulse(recoilYaw, recoilPitch, recoilRoll);
        }

        // 3. Set visual deflection impulse timer & angles (punchier 1P steel shock + rapid tremor)
        const dur = is1P ? 0.29 : 0.25;
        this._clashRecoilTimer = dur;
        this._clashRecoilDuration = dur;
        this._clashCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
        const kickScale = (is1P ? 1.45 : 1.1) * response.intensity;
        this._clashRecoilYaw = (-side * 0.26) * kickScale;
        this._clashRecoilPitch = -0.36 * kickScale;
        this._clashRecoilRoll = (-side * 0.18) * kickScale;

        // 4. Trigger 3P humanoid right arm & full-body recoil deflection
        if (this.player && this.player.body && this.player.body.swordArmIK) {
            this.player.body.swordArmIK.triggerRecoil(normal, 0.22, response.intensity, side);
        }
        if (outcome !== 'shattered' && typeof body?.playActionPose === 'function') {
            body.playActionPose('clash_recoil', response.intensity, side, response.pitch);
        }

        // 5. Break GPU sword ribbon trail
        if (this.trail && typeof this.trail.breakTrail === 'function') {
            this.trail.breakTrail();
        }
    }

    update(deltaTime = 0.016) {
        const timeScale = deltaTime * 60;
        if (this.guardRecovery > 0) this.guardRecovery = Math.max(0, this.guardRecovery - deltaTime);
        if (this.returnWindow > 0) {
            const phys = this.player?.body?.physics;
            this.returnWindow = phys?.grounded && !phys.isSliding && !this.swordHeld
                ? Math.max(0, this.returnWindow - deltaTime) : 0;
        }
        if (this._clashCooldown > 0) this._clashCooldown = Math.max(0, this._clashCooldown - deltaTime);
        if (this._clashRecoilTimer > 0) this._clashRecoilTimer = Math.max(0, this._clashRecoilTimer - deltaTime);
        if (this._tpMouseSwayX !== 0.0 || this._tpMouseSwayY !== 0.0) {
            const swayDecay = Math.exp(-6.5 * Math.min(0.05, Math.max(0, deltaTime)));
            this._tpMouseSwayX *= swayDecay;
            this._tpMouseSwayY *= swayDecay;
            if (Math.abs(this._tpMouseSwayX) < 0.002) this._tpMouseSwayX = 0.0;
            if (Math.abs(this._tpMouseSwayY) < 0.002) this._tpMouseSwayY = 0.0;
        }

        // Tick all entity cooldowns every frame regardless of sword state
        if (typeof window !== 'undefined' && window.entities) {
            for (let i = 0; i < window.entities.length; i++) {
                const entity = window.entities[i];
                // RemotePlayer already advances these timers with the same dt.
                if (entity.isRemotePlayer) continue;
                if (entity.hitCooldown > 0) entity.hitCooldown -= deltaTime;
                if (entity.pushCooldown > 0) entity.pushCooldown -= deltaTime;
            }
        }

        if (!this.sword) {
            // Keep ticking GPU trail pool while fading after dropping the katana
            if (this.trail && this._trailInitialized) {
                this._trailState.active = false;
                this._trailState.phase = 'idle';
                this.trail.update(deltaTime, performance.now() * 0.001, this._trailState);
            }
            return;
        }

        const isMacroActive = Boolean(this.macroPlayer && this.macroPlayer.isPlaying);
        let isSwinging = false;

        if (!isMacroActive) {
            this._updateProceduralSlash(deltaTime);
            const isProcActive = Boolean(this._procActive);
            const isSwordControlActive = Boolean(this.swordHeld || isProcActive);

            if (!isSwordControlActive) {
                this.handTarget.x = THREE.MathUtils.lerp(this.handTarget.x, 0, 1.0 - Math.pow(1.0 - this.swordParams.returnSpeed, timeScale));
                this.handTarget.y = THREE.MathUtils.lerp(this.handTarget.y, 0, 1.0 - Math.pow(1.0 - this.swordParams.returnSpeed, timeScale));
            }

            let curSpeed = 0;
            let strokeVelX = 0;
            let strokeVelY = 0;

            if (this.stabilizer && this.stabilizer.enabled) {
                const stab = this.stabilizer.update(this.handTarget.x, this.handTarget.y, deltaTime, isSwordControlActive);
                this.swordYaw = stab.yaw;
                this.swordPitch = stab.pitch;
                this.swordRoll = stab.roll;
                // Frame-rate normalized angular velocity for stroke trigger and swoosh
                curSpeed = stab.speed * (1.0 / 60.0);
                strokeVelX = stab.velYaw * (1.0 / 60.0);
                strokeVelY = stab.velPitch * (1.0 / 60.0);
            } else {
                this.swordYaw += (this.handTarget.x - this.swordYaw) * (1.0 - Math.pow(1.0 - this.swordParams.followSpeed, timeScale));
                this.swordPitch += (this.handTarget.y - this.swordPitch) * (1.0 - Math.pow(1.0 - this.swordParams.followSpeed, timeScale));
                this.swordRoll = 0;

                // Calculate raw input velocity to detect intentional slashes
                if (!this.lastHandTarget) this.lastHandTarget = { x: this.handTarget.x, y: this.handTarget.y };
                const deltaYaw = this.handTarget.x - this.lastHandTarget.x;
                const deltaPitch = this.handTarget.y - this.lastHandTarget.y;
                this.lastHandTarget.x = this.handTarget.x;
                this.lastHandTarget.y = this.handTarget.y;

                const safeTimeScale = Math.max(0.001, timeScale);
                strokeVelX = deltaYaw / safeTimeScale;
                strokeVelY = deltaPitch / safeTimeScale;
                curSpeed = Math.hypot(strokeVelX, strokeVelY);
            }

            const is3P = (this.player.cameraSystem ? this.player.cameraSystem.mode === 'THIRD_PERSON' : true);
            const animBody = (this.player && this.player.body) ? this.player.body.animator : null;
            const is3PAttackActive = Boolean(animBody && animBody.tpAttackActive);
            const is3PCutting = Boolean(animBody && animBody.tpIsCutting);
            if (this.player && this.player.body && typeof this.player.body.setManualAim === 'function') {
                if (!is3P && isSwordControlActive && !is3PAttackActive) {
                    this.player.body.setManualAim(this.swordPitch, this.swordYaw, isSwordControlActive);
                } else {
                    this.player.body.setManualAim(0, 0, false);
                }
            }

            const baseTriggerVel = this.trailParams.triggerVelocity || 0.06;
            const strokeStartVel = baseTriggerVel * 1.15; // Requires deliberate acceleration
            const strokeStopVel = baseTriggerVel * 0.45;  // Low cutoff for debounce hysteresis

            let triggerSwoosh = false;
            let swooshPan = 0;

            if (this.swordHeld) {
                if (!this._strokeActive) {
                    // Rising-edge trigger: initiate stroke on deliberate mouse acceleration
                    if (curSpeed >= strokeStartVel) {
                        this._strokeActive = true;
                        this._strokeDuration = 0;
                        this._strokeLowSpeedTime = 0;
                        const invLen = 1.0 / (curSpeed || 1.0);
                        this._strokeDirX = strokeVelX * invLen;
                        this._strokeDirY = strokeVelY * invLen;
                        triggerSwoosh = true;
                        // Spatial pan: moving sword left (strokeVelX > 0) pans left, moving right pans right
                        swooshPan = THREE.MathUtils.clamp(-this._strokeDirX * 0.6, -0.65, 0.65);
                        if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
                            this.player.body.playSlash('horizontal', 0.28);
                        }
                    }
                } else {
                    // Stroke active: accumulate time and track hysteresis
                    this._strokeDuration += deltaTime;

                    if (curSpeed < strokeStopVel) {
                        this._strokeLowSpeedTime += deltaTime;
                    } else {
                        this._strokeLowSpeedTime = 0;
                    }

                    // Intentional combo reversal detection:
                    // Mid-stroke swoosh only allowed if stroke has lasted >= 180ms AND
                    // movement vector flips direction (dot product < -0.38, > 112 deg reversal)
                    if (curSpeed >= strokeStartVel && this._strokeDuration >= 0.18) {
                        const invLen = 1.0 / (curSpeed || 1.0);
                        const curDirX = strokeVelX * invLen;
                        const curDirY = strokeVelY * invLen;
                        const dirDot = (this._strokeDirX * curDirX) + (this._strokeDirY * curDirY);

                        if (dirDot < -0.38) {
                            // Combo reversal stroke
                            this._strokeDuration = 0;
                            this._strokeLowSpeedTime = 0;
                            this._strokeDirX = curDirX;
                            this._strokeDirY = curDirY;
                            triggerSwoosh = true;
                            swooshPan = THREE.MathUtils.clamp(-this._strokeDirX * 0.6, -0.65, 0.65);
                            if (this.player && this.player.body && typeof this.player.body.playSlash === 'function') {
                                this.player.body.playSlash('horizontal', 0.28);
                            }
                        }
                    }

                    // Release stroke when speed drops for >= 80ms or max stroke time (420ms) expires
                    if (this._strokeLowSpeedTime >= 0.08 || this._strokeDuration >= 0.42) {
                        this._strokeActive = false;
                        this._strokeDuration = 0;
                        this._strokeLowSpeedTime = 0;
                    }
                }
            } else {
                // Sword is not actively held (passive return or idle) -> reset stroke, no audio
                this._strokeActive = false;
                this._strokeDuration = 0;
                this._strokeLowSpeedTime = 0;
            }

            if (triggerSwoosh) {
                if (eventBus.hasListeners(GameEvents.SWORD_SWING)) {
                    eventBus.emit(GameEvents.SWORD_SWING, curSpeed * 3.0, false);
                } else if (window.audioManager) {
                    window.audioManager.playSwordSwoosh(curSpeed * 3.0, swooshPan);
                }
            }

            isSwinging = (is3P || is3PAttackActive)
                ? Boolean(is3PCutting)
                : Boolean(this._strokeActive || this._procIsCutting || (curSpeed > baseTriggerVel));

            // 3P Off-Guard / Combat Alert Timer Management
            if (isSwordControlActive || isSwinging || is3PAttackActive || this.isGuarding) {
                this.combatAlertTimer = 2.5;
                this.isOffGuard = false;
            } else {
                if (this.combatAlertTimer > 0) {
                    this.combatAlertTimer -= deltaTime;
                }
                if (this.combatAlertTimer <= 0) {
                    this.isOffGuard = true;
                }
            }

            const isSprinting = Boolean((this.player.sprintAbility && this.player.sprintAbility.isActuallySprinting) || this.previewSprintStance);

            let targetRotX, targetRotY, targetRotZ;
            let targetX, targetY, targetZ;

            const p3 = this.swordParams3P;
            let p3X, p3Y, p3Z, p3RotX, p3RotY, p3RotZ;
            if (isSprinting) {
                p3X = p3.sprintX;
                p3Y = p3.sprintY;
                p3Z = p3.sprintZ;
                p3RotX = p3.sprintRotX;
                p3RotY = p3.sprintRotY;
                p3RotZ = p3.sprintRotZ;
            } else if (!this.isOffGuard) {
                p3X = p3.readyX;
                p3Y = p3.readyY;
                p3Z = p3.readyZ;
                p3RotX = p3.readyRotX;
                p3RotY = p3.readyRotY;
                p3RotZ = p3.readyRotZ;
            } else {
                p3X = p3.offGuardX;
                p3Y = p3.offGuardY;
                p3Z = p3.offGuardZ;
                p3RotX = p3.offGuardRotX;
                p3RotY = p3.offGuardRotY;
                p3RotZ = p3.offGuardRotZ;
            }

            const p1RotX = isSprinting ? this.swordParams.sprintRotX : (isSwordControlActive ? this.swordParams.readyRotX : this.swordParams.restRotX);
            const p1RotY = isSprinting ? this.swordParams.sprintRotY : (isSwordControlActive ? this.swordParams.readyRotY : this.swordParams.restRotY);
            const p1RotZ = isSprinting ? this.swordParams.sprintRotZ : (isSwordControlActive ? this.swordParams.readyRotZ : this.swordParams.restRotZ);
            const p1X = isSprinting ? this.swordParams.sprintPivotX : (isSwordControlActive ? this.swordParams.readyPivotX : this.swordParams.restPivotX);
            const p1Y = isSprinting ? this.swordParams.sprintPivotY : (isSwordControlActive ? this.swordParams.readyPivotY : this.swordParams.restPivotY);
            const p1Z = isSprinting ? this.swordParams.sprintPivotZ : (isSwordControlActive ? this.swordParams.readyPivotZ : this.swordParams.restPivotZ);

            // Staged Transition Animation (1P <-> 3P)
            // Continuously interpolate stance targets across the entire transition duration
            // to eliminate sudden Euler snaps and 360° hand whipping
            const camSys = this.player.cameraSystem;
            const isTrans = Boolean((camSys && camSys.isTransitioning) || this.isTransitioning);

            if (isTrans) {
                this.transTime += deltaTime;
                const duration = (camSys && camSys.transitionDuration) || this.transDuration || 0.48;
                const t = (camSys && typeof camSys.transitionProgress === 'number')
                    ? camSys.transitionProgress
                    : THREE.MathUtils.clamp(this.transTime / duration, 0, 1);

                if (t >= 1.0) {
                    this.isTransitioning = false;
                }

                const transTo = (camSys && camSys.transitionTo) || this.transTo || (is3P ? 'FIRST_PERSON' : 'THIRD_PERSON');
                const blend3P = camSys?.motion?.sword ?? ((transTo === 'THIRD_PERSON')
                    ? THREE.MathUtils.smoothstep(t, 0.0, 1.0)
                    : (1.0 - THREE.MathUtils.smoothstep(t, 0.0, 1.0)));

                targetX = THREE.MathUtils.lerp(p1X, p3X, blend3P);
                targetY = THREE.MathUtils.lerp(p1Y, p3Y, blend3P);
                targetZ = THREE.MathUtils.lerp(p1Z, p3Z, blend3P);
                targetRotX = THREE.MathUtils.lerp(p1RotX, p3RotX, blend3P);
                targetRotY = THREE.MathUtils.lerp(p1RotY, p3RotY, blend3P);
                targetRotZ = THREE.MathUtils.lerp(p1RotZ, p3RotZ, blend3P);
            } else if (is3P) {
                targetX = p3X;
                targetY = p3Y;
                targetZ = p3Z;
                targetRotX = p3RotX;
                targetRotY = p3RotY;
                targetRotZ = p3RotZ;
            } else {
                targetX = p1X;
                targetY = p1Y;
                targetZ = p1Z;
                targetRotX = p1RotX;
                targetRotY = p1RotY;
                targetRotZ = p1RotZ;
            }

            const rawPosSpeed = isTrans
                ? 0.45
                : (isSwordControlActive ? this.swordParams.followSpeed : this.swordParams.returnSpeed);
            const posSpeed = 1.0 - Math.pow(1.0 - rawPosSpeed, timeScale);

            this.currentRotOffset.x = THREE.MathUtils.lerp(this.currentRotOffset.x, THREE.MathUtils.degToRad(targetRotX), posSpeed);
            this.currentRotOffset.y = THREE.MathUtils.lerp(this.currentRotOffset.y, THREE.MathUtils.degToRad(targetRotY), posSpeed);
            this.currentRotOffset.z = THREE.MathUtils.lerp(this.currentRotOffset.z, THREE.MathUtils.degToRad(targetRotZ), posSpeed);

            // --- Viewmodel Bobbing & Idle Breathing ---
            // Fade out bobbing when sword is actively held/dragged or mid procedural slash, fade in when resting or ready
            const targetBobFactor = isSwordControlActive ? 0.0 : 1.0;
            this.currentSwordBobFactor = THREE.MathUtils.lerp(this.currentSwordBobFactor, targetBobFactor, Math.min(1.0, 10.0 * deltaTime));

            let swordBobX = 0;
            let swordBobY = 0;
            let swordBobRotX = 0;
            let swordBobRotY = 0;
            let swordBobRotZ = 0;

            if (this.currentSwordBobFactor > 0.001) {
                const bobStrength = (this.player.headBobStrength !== undefined ? this.player.headBobStrength : 0.3);

                if (bobStrength > 0.001) {
                    const animBob = this.player?.body?.animator;
                    const rawBobWeight = (animBob && typeof animBob.walkWeight === 'number') ? animBob.walkWeight : (this.player._bobWeight || 0);
                    const stepWeight = rawBobWeight * bobStrength;
                    const bobPhase = (animBob && typeof animBob.theta === 'number') ? animBob.theta : (this.player.bobPhase || 0);

                    // Footstep bobbing (synchronized with player step cadence, 0 to max intensity)
                    if (stepWeight > 0.001) {
                        const ampY = isSprinting ? this.swordParams.bobSprintAmpY : this.swordParams.bobWalkAmpY;
                        const ampX = isSprinting ? this.swordParams.bobSprintAmpX : this.swordParams.bobWalkAmpX;
                        const rotPitch = isSprinting ? this.swordParams.bobSprintRotPitch : this.swordParams.bobWalkRotPitch;
                        const rotRoll = isSprinting ? this.swordParams.bobSprintRotRoll : this.swordParams.bobWalkRotRoll;
                        const rotYaw = isSprinting ? this.swordParams.bobSprintRotYaw : this.swordParams.bobWalkRotYaw;

                        // Vertical dip: 2 cycles per stride (dips down as foot lands)
                        swordBobY += Math.sin(bobPhase * 2.0) * ampY * stepWeight;
                        // Lateral sway: 1 cycle per stride (weight shift left/right)
                        swordBobX += Math.sin(bobPhase) * ampX * stepWeight;
                        // Rotational tilt: pitch with dip, roll and yaw with sway
                        swordBobRotX += Math.sin(bobPhase * 2.0) * THREE.MathUtils.degToRad(rotPitch) * stepWeight;
                        swordBobRotY += Math.sin(bobPhase) * THREE.MathUtils.degToRad(rotYaw) * stepWeight;
                        swordBobRotZ += Math.cos(bobPhase) * THREE.MathUtils.degToRad(rotRoll) * stepWeight;
                    }

                    // Idle breathing aliveness (active when standing still, scaled by bobStrength)
                    const idleWeight = Math.max(0, 1.0 - (this.player._bobWeight || 0)) * Math.min(1.0, bobStrength * 2.0);
                    if (idleWeight > 0.001) {
                        this.idleBreathPhase = (this.idleBreathPhase || 0) + (this.swordParams.idleBreathingSpeed || 1.6) * deltaTime;
                        swordBobY += Math.sin(this.idleBreathPhase) * this.swordParams.idleBreathingAmpY * idleWeight;
                        swordBobX += Math.cos(this.idleBreathPhase * 0.5) * this.swordParams.idleBreathingAmpX * idleWeight;
                        swordBobRotX += Math.sin(this.idleBreathPhase) * THREE.MathUtils.degToRad(this.swordParams.idleBreathingRotPitch || 0.8) * idleWeight;
                    }

                    swordBobX *= this.currentSwordBobFactor;
                    swordBobY *= this.currentSwordBobFactor;
                    swordBobRotX *= this.currentSwordBobFactor;
                    swordBobRotY *= this.currentSwordBobFactor;
                    swordBobRotZ *= this.currentSwordBobFactor;
                }

                // 1P Subtle Aerial & Camera-Bank Sword Momentum Inertia (Strictly Non-LMB / Non-Slashing)
                // Fades smoothly to 0 via currentSwordBobFactor the instant LMB is held or a slash/guard begins.
                if (!is3P) {
                    const camSys = this.player?.cameraSystem;
                    const fpCfg = camSys?.fpKineticParams;
                    const phys = this.player?.body?.physics;
                    const fpOn = Boolean(fpCfg && fpCfg.enableKinetics);
                    const comfort = (camSys && typeof camSys._get1pComfortScale === 'function')
                        ? camSys._get1pComfortScale()
                        : 1.0;
                    const inertiaActive = fpOn && comfort > 0.001 && phys;

                    let tgtLagX = 0.0;
                    let tgtLagY = 0.0;
                    let tgtLagPitch = 0.0;
                    let tgtLagRoll = 0.0;

                    if (inertiaActive) {
                        const camRoll = camSys.currentFirstPersonRoll || 0.0;
                        const vy = (phys.velocity && !phys.grounded) ? (phys.velocity.y || 0.0) : 0.0;
                        const vyNorm = THREE.MathUtils.clamp(vy / 28.0, -1.0, 1.0);
                        // Upward launch gently drops sword handle by inertia; downward fall floats blade tip slightly up
                        tgtLagY = -vyNorm * 0.055 * comfort;
                        tgtLagPitch = -vyNorm * THREE.MathUtils.degToRad(4.2) * comfort;
                        // Camera bank / mid-air tilt subtly counter-sways the katana across the view
                        const rollNorm = THREE.MathUtils.clamp(camRoll / 0.16, -1.0, 1.0);
                        tgtLagX = -rollNorm * 0.048 * comfort;
                        tgtLagRoll = -camRoll * 0.55 * comfort;
                    }

                    const lagAlpha = 1.0 - Math.exp(-10.5 * deltaTime);
                    this._airSwordLagX += (tgtLagX - this._airSwordLagX) * lagAlpha;
                    this._airSwordLagY += (tgtLagY - this._airSwordLagY) * lagAlpha;
                    this._airSwordLagPitch += (tgtLagPitch - this._airSwordLagPitch) * lagAlpha;
                    this._airSwordLagRoll += (tgtLagRoll - this._airSwordLagRoll) * lagAlpha;

                    const fBob = this.currentSwordBobFactor;
                    swordBobX += this._airSwordLagX * fBob;
                    swordBobY += this._airSwordLagY * fBob;
                    swordBobRotX += this._airSwordLagPitch * fBob;
                    swordBobRotZ += this._airSwordLagRoll * fBob;
                }
            } else if (!is3P) {
                // Smoothly decay inertia back to 0 while player actively controls the blade in 1P
                const clearAlpha = 1.0 - Math.exp(-18.0 * deltaTime);
                this._airSwordLagX *= (1.0 - clearAlpha);
                this._airSwordLagY *= (1.0 - clearAlpha);
                this._airSwordLagPitch *= (1.0 - clearAlpha);
                this._airSwordLagRoll *= (1.0 - clearAlpha);
            }

            const effPitch = is3P ? 0 : this.swordPitch;
            const effYaw = is3P ? 0 : this.swordYaw;
            const effRoll = is3P ? 0 : ((this.swordRoll || 0) + (this._procRoll || 0));

            this.swordPivot.rotation.order = 'YXZ'; 
            this.swordPivot.rotation.x = effPitch + this.currentRotOffset.x + swordBobRotX;
            this.swordPivot.rotation.y = effYaw + this.currentRotOffset.y + swordBobRotY;
            this.swordPivot.rotation.z = this.currentRotOffset.z + swordBobRotZ + effRoll;

            const swayScale = (!is3P && !is3PAttackActive && (isProcActive || (this.player && this.player.strikeInputMode === 'tap')))
                ? (Number(this.procParams?.swayWidth) || 1.45)
                : 1.0;
            const swayX = is3P ? 0 : (-this.swordYaw * this.swordParams.handSwayMultiplier * swayScale);
            const swayY = is3P ? 0 : (this.swordPitch * this.swordParams.handSwayMultiplier * swayScale);
            const lungeZ = is3P ? 0 : this._procCurrentLungeZ;
            
            this.swordPivot.position.x = THREE.MathUtils.lerp(this.swordPivot.position.x, targetX + swayX + swordBobX, posSpeed);
            this.swordPivot.position.y = THREE.MathUtils.lerp(this.swordPivot.position.y, targetY - swayY + swordBobY, posSpeed);
            this.swordPivot.position.z = THREE.MathUtils.lerp(this.swordPivot.position.z, targetZ + lungeZ, posSpeed);

            // Punchy rebound deflection + high-frequency steel tremor on swordPivot when clashing (Zero-GC)
            if (this._clashRecoilTimer > 0) {
                const dur = this._clashRecoilDuration || 0.26;
                const t = THREE.MathUtils.clamp(1.0 - (this._clashRecoilTimer / dur), 0, 1);
                // Asymmetric fast-snap attack (peaks at ~22%) then crisp damped recovery
                const recoilWave = Math.sin(Math.pow(t, 0.55) * Math.PI);
                // High-frequency steel vibration ring (visibly trembles katana in close-up 1P!)
                const tremorAmp = is3P ? 0.012 : 0.042;
                const tremor = Math.sin(t * 78.0) * Math.exp(-t * 5.8) * tremorAmp;
                const kickZ = is3P ? 0.20 : 0.30;
                const kickY = is3P ? 0.15 : 0.21;
                this.swordPivot.position.y += recoilWave * kickY + tremor * 0.6;
                this.swordPivot.position.z += recoilWave * kickZ; // kicks sharply back toward camera
                this.swordPivot.position.x += recoilWave * (this._clashRecoilYaw || 0) * 0.45 + tremor;
                this.swordPivot.rotation.x += recoilWave * (this._clashRecoilPitch || -0.36) + tremor * 1.6;
                this.swordPivot.rotation.y += recoilWave * (this._clashRecoilYaw || 0.26) - tremor * 1.4;
                this.swordPivot.rotation.z += recoilWave * (this._clashRecoilRoll || 0.18) + tremor * 2.4;
            }
        } else {
            this.currentSwordBobFactor = 0.0;
            this.combatAlertTimer = 2.5;
            this.isOffGuard = false;
            this.macroPlayer.update(deltaTime, this.swordPivot);
            isSwinging = this.macroPlayer.isSwinging;
            // Reset manual tracking deltas and stroke state so exiting macro doesn't jump or misfire
            this.swordYaw = 0;
            this.swordPitch = 0;
            this.swordRoll = 0;
            this.handTarget.set(0, 0);
            if (this.lastHandTarget) {
                this.lastHandTarget.x = 0;
                this.lastHandTarget.y = 0;
            }
            if (this.stabilizer) {
                this.stabilizer.reset(0, 0);
            }
            this._strokeActive = false;
            this._strokeDuration = 0;
            this._strokeLowSpeedTime = 0;
        }

        const is3PFinal = Boolean(this.player && this.player.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        const anim3PFinal = (this.player && this.player.body)
            ? this.player.body.animator
            : null;
        const isTpAttackActiveFinal = Boolean(anim3PFinal && anim3PFinal.tpAttackActive);
        const is3PCuttingFinal = Boolean(anim3PFinal && anim3PFinal.tpIsCutting);
        // In 3P or during 1P full-body Tap attacks: sweep blade hitbox/clash strictly during the active cut arc.
        // In 1P Freestyle: preserve exact hold-LMB drag behavior untouched.
        const isBladeActive = (is3PFinal || isTpAttackActiveFinal)
            ? Boolean(is3PCuttingFinal || isMacroActive || this.isGuarding)
            : Boolean(this.swordHeld || this._procActive || isMacroActive || isSwinging || this.isGuarding);
        const shouldSweep = isBladeActive && !this.bind.id;
        this.contactSwing = false;
        if ((this.bind.id || anim3PFinal?.pressWeight) && this.swordEdgeNodes?.length) {
            const nodes = this.swordEdgeNodes;
            const hand = this.player.body.skeleton.bones.handR;
            const phys = this.player.body.physics;
            if (this.bind.id) this.bind.align(hand, nodes[0], nodes[nodes.length - 1]);
            else presentBlade(hand, nodes[0], nodes[nodes.length - 1], phys.position, phys.yaw, anim3PFinal.pressWeight);
        }
        this.swingActive = shouldSweep && isSwinging;

        // --- Correct order: finalize skeleton + sword world transforms FIRST, then collision, then trail ---
        // Skip recursive updateMatrixWorld(true) when sword is completely idle and not emitting a trail!
        const isTrailEmitting = Boolean(this.trail && this.trail.currentTrail && this.trail.currentTrail.emitting);
        this._worldMatricesSynced = false;
        if (this.sword && (shouldSweep || isTrailEmitting)) {
            const skelRoot = (is3PFinal || isTpAttackActiveFinal) ? this.player?.body?.skeleton?.root : null;
            if (skelRoot) {
                skelRoot.updateMatrixWorld(true);
                // In 3P, sword is parented inside skeleton.root (hand socket); only re-update sword if mounted elsewhere
                if (this.sword.parent === this.swordPivot && this.swordPivot && this.swordPivot.parent !== skelRoot) {
                    this.swordPivot.updateMatrixWorld(true);
                }
            } else {
                if (this.swordPivot && this.swordPivot.visible) {
                    this.swordPivot.updateMatrixWorld(true);
                }
                if (this.sword.parent !== this.swordPivot || !this.swordPivot || !this.swordPivot.visible) {
                    this.sword.updateMatrixWorld(true);
                }
            }
            this._worldMatricesSynced = true;
        }

        if (!shouldSweep) this._sweptLastFrame = false;
        if (shouldSweep && typeof window !== 'undefined' && window.entities) {
            const params = window.edgeParams || SWORD_EDGE;
            
            if (!this.swordEdgeNodes) {
                this._initSwordEdgeNodes();
            }

            // If edgeParams changed at runtime, rebuild baked positions and radius.
            // Scalar comparisons avoid per-frame string allocations on heap
            if (this._lastNumNodes !== params.numNodes ||
                this._lastStartY !== params.startY ||
                this._lastEndY !== params.endY ||
                this._lastCurveX !== params.curveX ||
                this._lastCurveZ !== params.curveZ ||
                this._lastOffsetX !== params.offsetX ||
                this._lastOffsetZ !== params.offsetZ) {
                this._lastNumNodes = params.numNodes;
                this._lastStartY = params.startY;
                this._lastEndY = params.endY;
                this._lastCurveX = params.curveX;
                this._lastCurveZ = params.curveZ;
                this._lastOffsetX = params.offsetX;
                this._lastOffsetZ = params.offsetZ;
                for(let i=0; i < this.swordEdgeNodes.length; i++) {
                    const t = i / (this.swordEdgeNodes.length - 1);
                    this.swordEdgeNodes[i].position.set(
                        params.offsetX + Math.sin(t * Math.PI) * params.curveX,
                        THREE.MathUtils.lerp(params.startY, params.endY, t),
                        params.offsetZ + Math.sin(t * Math.PI) * params.curveZ
                    );
                }
                const fp = this.swordEdgeNodes[0].position;
                const lp = this.swordEdgeNodes[this.swordEdgeNodes.length - 1].position;
                this._broadPhaseRadiusSq = (fp.distanceTo(lp) * 0.5 + 4.0) ** 2;
            }

            orientEdge(this.swordEdgeMaster.rotation, params);

            // Node local positions are static unless params changed — no per-frame loop needed.


            // Precompute all node world positions ONCE per frame (matrix already updated above)
            const nwp = this._nodeWorldPositions;
            for(let n = 0; n < this.swordEdgeNodes.length; n++) {
                this.swordEdgeNodes[n].getWorldPosition(nwp[n]);
            }
            
            // Track previous frame positions for directional momentum calculation
            if (!this._prevNodeWorldPositions) {
                this._prevNodeWorldPositions = this.swordEdgeNodes.map(() => new THREE.Vector3());
            }

            if (isSwinging && this._clashCooldown <= 0) {
                const prev = this._sweptLastFrame && this._sweepSeq === anim3PFinal?.tpAttackSeq;
                const stop = this.contactProbe.blade(this.player.body, nwp, prev ? this._prevNodeWorldPositions : null);
                // Clip the usable edge on low authored cuts. Keep the
                // landing, slide and sprint recovery running. The plunge
                // and slide already have their own ground response.
                const id = anim3PFinal?.tpAttackMoveId;
                const floor = stop === 'world' && this.contactProbe.normal.y > 0.58 &&
                    this.contactProbe.point.y <= this.player.body.physics.position.y + 0.35;
                const skim = floor && (id === 'air_3' || id === 'slide_1' ||
                    id === 'sprint_1' || id === 'sprint_3' || id === 'ground_4');
                if (skim) {
                    const probe = this.contactProbe;
                    if (id !== 'air_3' && id !== 'slide_1' && this._scrapeSeq !== anim3PFinal.tpAttackSeq) {
                        this._scrapeSeq = anim3PFinal.tpAttackSeq;
                        probe.feedback(this.player, true);
                    }
                    for (let i = 1; i < nwp.length; ++i) {
                        if (nwp[i].y < probe.point.y) nwp[i].copy(probe.point);
                    }
                } else if (stop) {
                    // Catch the hilt rather than dealing damage to the owner.
                    // An obstacle does not earn a parry counter or duel hit.
                    this.triggerClashRecoil(this.contactProbe.point, this.contactProbe.normal);
                    this.contactProbe.feedback(this.player, stop === 'world');
                    isSwinging = false;
                }
            }
            this.contactSwing = isSwinging && this._clashCooldown <= 0;

            // Sword center for broad-phase — mid-node world position
            this._swordCenter.copy(nwp[Math.floor(nwp.length / 2)]);
            const SWORD_BROAD_RADIUS_SQ = this._broadPhaseRadiusSq;

            // --- Mid-air continuous blade-vs-blade clash check against remote players ---
            const isActiveLocalClash = Boolean(isSwinging || this.isGuarding);
            if (isActiveLocalClash && this._clashCooldown <= 0 && nwp && nwp.length >= 2 && window.entities.length > 0) {
                const localBase = nwp[0];
                const localTip = nwp[nwp.length - 1];
                const phys = this.player && this.player.body && this.player.body.physics;
                const localAttackerPos = phys
                    ? phys.position
                    : ((this.player && this.player.camera) ? this.player.camera.position : localBase);
                let localYaw;
                if (phys && typeof phys.yaw === 'number') {
                    localYaw = phys.yaw;
                } else if (this.player && this.player.camera) {
                    this.player.camera.getWorldDirection(this._tempCamDir);
                    localYaw = Math.atan2(this._tempCamDir.x, this._tempCamDir.z);
                }

                for (let i = 0; i < window.entities.length; i++) {
                    const entity = window.entities[i];
                    if (!entity || entity.isDead || entity.hitCooldown > 0) continue;

                    // Remote opponent with active frontal katana (swinging or guarding)
                    if (
                        entity.bladeBase &&
                        entity.bladeTip &&
                        (entity.isSwinging || (!this.isGuarding && isSwinging && entity.isGuarding)) &&
                        isFacingTargetXZ(entity.worldPos, entity.currentYaw, localAttackerPos) &&
                        isFacingTargetXZ(localAttackerPos, localYaw, entity.worldPos)
                    ) {
                        const clashDist = segmentToSegmentDistance(localBase, localTip,
                            entity.bladeBase, entity.bladeTip, this._scratchClashPos);
                        if (clashDist <= edgeTolerance(this.bind.intent || entity.pressure)) {
                            this._scratchLocalMid.set((localBase.x + localTip.x) * 0.5, (localBase.y + localTip.y) * 0.5, (localBase.z + localTip.z) * 0.5);
                            this._scratchRemoteMid.set((entity.bladeBase.x + entity.bladeTip.x) * 0.5, (entity.bladeBase.y + entity.bladeTip.y) * 0.5, (entity.bladeBase.z + entity.bladeTip.z) * 0.5);
                            this._scratchClashNormal.subVectors(this._scratchLocalMid, this._scratchRemoteMid).normalize();
                            if (this._scratchClashNormal.lengthSq() < 0.001) {
                                this._scratchClashNormal.set(0, 1, 0);
                            }

                            const netMgr = this.player?.networkManager || window.gameEngine?.networkManager;
                            const pressure = this.bind.intent || entity.pressure;
                            netMgr?.sendClash?.(this._scratchClashPos);
                            if (pressure && netMgr?.isConnected) {
                                // Wait for the host before separating a possible bind.
                                if (!this._clashRecoilTimer) this.bind.anticipate();
                                this._clashCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
                                break;
                            }
                            // Trigger mutual clash (single recoil call via applySwordClash when available)
                            if (typeof entity.triggerClash === 'function') {
                                entity.triggerClash(this._scratchClashPos);
                            }
                            if (this.player && typeof this.player.applySwordClash === 'function') {
                                this.player.applySwordClash(this._scratchClashPos, entity.worldPos, this._scratchClashNormal);
                            } else {
                                this.triggerClashRecoil(this._scratchClashPos, this._scratchClashNormal);
                            }

                            entity.hitCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
                            this._clashCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
                            break;
                        }
                    }
                }
            }

            // --- PvE Mid-air blade clash: Slicing incoming WindBlade projectiles in mid-air ---
            if (isBladeActive && this._clashCooldown <= 0 && nwp && nwp.length >= 2) {
                const activeBlades = (typeof window !== 'undefined' && window.WindBlade && window.WindBlade.activeBlades)
                    ? window.WindBlade.activeBlades
                    : null;
                if (activeBlades && activeBlades.length > 0) {
                    for (let b = 0; b < activeBlades.length; b++) {
                        const blade = activeBlades[b];
                        if (!blade || !blade.active) continue;

                        const bladePos = blade.pos;
                        const bladeRadius = (blade.halfWidth || 1.2) + 0.65;
                        const bladeRadiusSq = bladeRadius * bladeRadius;
                        let hitBlade = false;

                        for (let n = 0; n < nwp.length; n++) {
                            if (nwp[n].distanceToSquared(bladePos) <= bladeRadiusSq) {
                                hitBlade = true;
                                break;
                            }
                        }

                        if (hitBlade) {
                            this._scratchClashPos.copy(bladePos);
                            this._scratchClashNormal.set(-blade.dir.x, 0.25, -blade.dir.z).normalize();
                            if (typeof blade.deflect === 'function') blade.deflect();
                            else blade.release(); // Deflect & silence projectile cleanly without pool aliasing

                            // Trigger complete physical clash: recoil, directional sound, shockwave, pushback
                            if (this.player && typeof this.player.applySwordClash === 'function') {
                                this.player.applySwordClash(this._scratchClashPos, bladePos, this._scratchClashNormal, false);
                            } else {
                                this.triggerClashRecoil(this._scratchClashPos, this._scratchClashNormal);
                            }
                            this._clashCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
                            break;
                        }
                    }
                }
            }

            // A guard can catch an active blade, but cannot push a body.
            // A cut consumed by a clash must not continue through to a hit.
            for (let i = this.isGuarding || this._clashCooldown > 0 ? -1 : window.entities.length - 1; i >= 0; i--) {
                const entity = window.entities[i];

                // Skip dead entities or those in cooldown
                if (entity.isDead || (entity.isRemotePlayer && !isSwinging) || (isSwinging ? entity.hitCooldown > 0 : entity.pushCooldown > 0)) continue;

                // Explicit world-space center — use cached worldPos if present, fallback to getWorldPosition
                if (entity.worldPos) {
                    this._entityWorldPos.copy(entity.worldPos);
                } else if (entity.mesh) {
                    entity.mesh.getWorldPosition(this._entityWorldPos);
                } else {
                    continue;
                }
                const ep = this._entityWorldPos;

                // Capsule/Cylinder test - rotation-invariant (assuming upright Y-axis)
                let hitDetected = false;
                let radius = (entity.hitboxRadius !== undefined) ? entity.hitboxRadius : ((entity.collisionRadius !== undefined) ? entity.collisionRadius : 2.0);
                let halfHeight = (entity.hitboxHeight !== undefined) ? (entity.hitboxHeight / 2) : radius;
                
                // A PvP cut must intersect the body. Sweep each calibrated
                // edge sample between successive frames of the same cut
                // so a low frame rate cannot skip straight over the target.
                const evading = entity.isRemotePlayer && isSwinging && entity.dodgeHeight;
                const duelCut = entity.isRemotePlayer && isSwinging;
                if (duelCut) {
                    const continuous = this._sweptLastFrame && this._sweepSeq === anim3PFinal?.tpAttackSeq;
                    radius = evading ? STEP_CONTACT_RADIUS : CUT_RADIUS;
                    const hurtHeight = evading || 5 - Math.min(1, (entity._puppetPhysics?.crouchAmount || 0) / 0.4) * 1.45;
                    for (let n = 0; n < nwp.length; ++n) {
                        const end = nwp[n], start = continuous ? this._prevNodeWorldPositions[n] : end;
                        const dx = end.x - start.x, dz = end.z - start.z;
                        const len = dx * dx + dz * dz;
                        const t = len > 0.0001 ? THREE.MathUtils.clamp(((ep.x - start.x) * dx + (ep.z - start.z) * dz) / len, 0, 1) : 1;
                        const x = start.x + dx * t - ep.x, z = start.z + dz * t - ep.z;
                        const y = start.y + (end.y - start.y) * t - ep.y;
                        if (x * x + z * z <= radius * radius && y >= 0 && y <= 2 * halfHeight + 0.8 &&
                            bladeGap(start, end, ep, hurtHeight) <= radius) {
                            this._hitPos.lerpVectors(start, end, t);
                            this._bladeVelocity.subVectors(end, start);
                            hitDetected = true;
                            break;
                        }
                    }
                }

                // Hardcoded padding from playtesting
                radius += 0.7;
                halfHeight += 2.9; // (5.8 height bonus / 2)
                const radiusSq = radius * radius;

                // 1. Physical blade node check (if within sword center broad-phase)
                const ex = ep.x - this._swordCenter.x;
                const ey = ep.y - this._swordCenter.y;
                const ez = ep.z - this._swordCenter.z;
                if (!duelCut && (ex*ex + ey*ey + ez*ez) <= SWORD_BROAD_RADIUS_SQ) {
                    for(let n = 0; n < nwp.length; n++) {
                        const dx = nwp[n].x - ep.x;
                        const dy = nwp[n].y - ep.y; // Y distance from center
                        const dz = nwp[n].z - ep.z;
                        
                        // Check if within vertical bounds
                        if (Math.abs(dy) <= halfHeight) {
                            // Check horizontal distance
                            if (dx*dx + dz*dz <= radiusSq) {
                                hitDetected = true;
                                this._hitPos.copy(nwp[n]);
                                this._bladeVelocity.subVectors(nwp[n], this._prevNodeWorldPositions[n]);
                                break;
                            }
                        }
                    }
                }

                // 2. Guaranteed crosshair hit check (if aiming at enemy within sword reach)
                // In 3P, gate fallback crosshair reach to the visual mid-swing contact window
                // AND require the animated blade to be in front of the torso so enemies never
                // take damage before the animated sword visibly reaches the strike zone.
                let allowCrosshairFallback = true;
                if (is3PFinal && is3PCuttingFinal && anim3PFinal) {
                    const prog = anim3PFinal.tpAttackProgress || 0;
                    allowCrosshairFallback = (prog >= 0.34 && prog <= 0.80);
                    if (allowCrosshairFallback && this.player.body && this.player.body.physics) {
                        const pOrigin = this.player.body.physics.position;
                        const bodyYaw = this.player.body.physics.yaw || 0;
                        const fwdX = Math.sin(bodyYaw);
                        const fwdZ = Math.cos(bodyYaw);
                        const bladeFrontDot = (this._swordCenter.x - pOrigin.x) * fwdX + (this._swordCenter.z - pOrigin.z) * fwdZ;
                        if (bladeFrontDot < -0.35) {
                            allowCrosshairFallback = false;
                        }
                    }
                }
                if (!duelCut && !hitDetected && isSwinging && allowCrosshairFallback) {
                    this.player.camera.getWorldDirection(this._tempCamDir);

                    // In 3rd person mode, measure forward reach and distance from player body/torso, not from camera behind
                    const playerOrigin = (this.player.body && this.player.body.physics)
                        ? this.player.body.physics.position
                        : this.player.camera.position;
                    const originY = playerOrigin.y + (this.player.eyeLevelOffset || 1.4);

                    this._tempToEntity.set(ep.x - playerOrigin.x, ep.y - originY, ep.z - playerOrigin.z);
                    const forwardDist = this._tempToEntity.dot(this._tempCamDir);
                    
                    if (forwardDist > 0.2 && forwardDist <= this.swordParams.crosshairReach) {
                        const perpDistSq = this._tempToEntity.lengthSq() - (forwardDist * forwardDist);
                        const aimTolerance = radius + this.swordParams.crosshairAimTolerance;
                        
                        // Check radial distance to ray and vertical height alignment
                        const dy = ep.y - originY;
                        if (perpDistSq <= (aimTolerance * aimTolerance) && Math.abs(dy) <= (halfHeight + 1.2)) {
                            hitDetected = true;
                            // Target hit position at entity facing player
                            this._hitPos.set(playerOrigin.x, originY, playerOrigin.z).addScaledVector(this._tempCamDir, forwardDist);
                            this._bladeVelocity.copy(this._tempCamDir).multiplyScalar(0.4);
                        }
                    }
                }
                
                if (hitDetected) {
                    if (isSwinging) {
                        if (entity.onHit) {
                            const attackerPos = (this.player.body && this.player.body.physics)
                                ? this.player.body.physics.position
                                : this.player.camera.position;
                            // A late guard can resolve during onHit. Do not stack damage FX or award a combo.
                            if (entity.onHit(this._hitPos, attackerPos, this._bladeVelocity) === 'clash') {
                                this._clashCooldown = COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000;
                                break;
                            }
                            this.player.body?.animator?.dynamics?.contact();
                            if (entity.isRemotePlayer) {
                                // Let the hand catch immediately, even at high ping.
                                // Only the referee can confirm a flinch or a combo.
                                const rig = this.player.body?.animator;
                                rig?.dynamics?.flow?.contact(rig, !!rig.tpAttackIsHeavy);
                                entity.hitCooldown = COMBAT_CONSTANTS.MIN_HIT_INTERVAL_MS / 1000;
                                continue;
                            }
                            if (this.player?.posture && typeof this.player.posture.recordHitLanded === 'function') {
                                this.player.posture.recordHitLanded();
                            }

                            const phys = this.player?.body?.physics;
                            const isFallingHeavy = Boolean(phys && !phys.grounded && phys.velocity.y < -8.0);
                            if (isFallingHeavy && entity.onPush) {
                                this.player.camera.getWorldDirection(this._pushDir);
                                this._pushDir.y = -0.35;
                                this._pushDir.normalize();
                                entity.onPush(this._pushDir, 0.55);
                            }

                            const isHeavyHit = isFallingHeavy ||
                                Boolean(is3PCuttingFinal && anim3PFinal && anim3PFinal.tpAttackIsHeavy) ||
                                (this.player.comboCount !== undefined && this.player.comboCount >= 2);

                            const juicePreset = isHeavyHit ? 'heavy' : 'light';
                            window.gameEngine?.combatEffects?.impact(this._hitPos, this._bladeVelocity, isHeavyHit);

                            // Visual Combat Juice (Anime Impact Frame, 2-Stage Slow-Mo, Directional Slash Flash & Shockwave Ring)
                            if (eventBus.hasListeners(GameEvents.COMBAT_HITSTOP)) {
                                eventBus.emit(GameEvents.COMBAT_HITSTOP, juicePreset, 1, this._hitPos, this._bladeVelocity);
                            } else if (window.combatJuice && typeof window.combatJuice.trigger === 'function') {
                                window.combatJuice.trigger(juicePreset, 1, this._hitPos, this._bladeVelocity);
                            } else if (window.visualManager) {
                                if (window.visualManager.triggerTimeDilation) {
                                    window.visualManager.triggerTimeDilation();
                                }
                                if (window.visualManager.triggerFovPunch) {
                                    window.visualManager.triggerFovPunch();
                                }
                            }
                            if (this.player && this.player.cameraSystem && typeof this.player.cameraSystem.triggerImpactShake === 'function') {
                                const yaw = phys?.yaw || 0;
                                const sideSign = this._bladeVelocity.x * Math.cos(yaw) >= this._bladeVelocity.z * Math.sin(yaw) ? 1 : -1;
                                this.player.cameraSystem.triggerImpactShake(isHeavyHit ? 0.95 : 0.42, sideSign, false, this._bladeVelocity.y, this._bladeVelocity);
                            }
                            if (isHeavyHit && typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playImpactBassDrop === 'function') {
                                window.audioManager.playImpactBassDrop(0.85, false, this._hitPos);
                            }

                            // Steel contact is handled exclusively by applySwordClash.
                            if (eventBus.hasListeners(GameEvents.SWORD_HIT)) {
                                eventBus.emit(GameEvents.SWORD_HIT, isHeavyHit, this._hitPos, false);
                            } else if (window.audioManager) {
                                window.audioManager.playMeleeImpact({
                                    isHeavy: isHeavyHit,
                                    position: this._hitPos
                                });
                            }

                            // Maintain combo count on the player
                            if (this.player.comboCount === undefined) this.player.comboCount = 0;
                            this.player.comboCount++;
                            clearTimeout(this.player.comboTimeout);
                            this.player.comboTimeout = setTimeout(() => { this.player.comboCount = 0; }, 1500);
                        }
                        entity.hitCooldown = 0.5;
                    } else {
                        if (entity.onPush) {
                            this.player.camera.getWorldDirection(this._pushDir);
                            this._pushDir.normalize();
                            entity.onPush(this._pushDir, 0.15);
                        }
                        entity.pushCooldown = 0.25;
                    }
                }
            }
            
            this._sweptLastFrame = isSwinging && this._clashCooldown <= 0;
            this._sweepSeq = anim3PFinal?.tpAttackSeq;
            // Update previous positions for next frame
            for(let n = 0; n < this.swordEdgeNodes.length; n++) {
                this._prevNodeWorldPositions[n].copy(nwp[n]);
            }
        }

        // Procedural GPU Sword Trail update (evaluated in world space after sword posing)
        if (this.trail) {
            this.gameTime = (this.gameTime || 0) + deltaTime;
            const now = this.gameTime;
            const isMacroActive = this.macroPlayer && this.macroPlayer.isPlaying;
            const isAttacking = shouldSweep && (isSwinging || isMacroActive || is3PCuttingFinal);

            // Manage ribbon trail lifecycle: 3P procedural tap cuts vs 1P manual/procedural swings
            if (!isMacroActive) {
                if (is3PCuttingFinal) {
                    if (!this._tpTrailStarted) {
                        this._tpTrailSeed = (this._tpTrailSeed + 173.7) % 10000;
                        this.trail.beginAttack({ power: (anim3PFinal && anim3PFinal.tpAttackPower) || 1.2, seed: this._tpTrailSeed });
                        this._tpTrailStarted = true;
                    }
                } else if (this._tpTrailStarted) {
                    this.trail.endAttack();
                    this._tpTrailStarted = false;
                } else if (isSwinging && !this._wasSwinging) {
                    this.trail.beginAttack({ power: 1.0 });
                } else if (!isSwinging && this._wasSwinging) {
                    this.trail.endAttack();
                }
            }
            this._wasSwinging = isSwinging;

            this._trailState.active = isAttacking;
            this._trailState.phase = isMacroActive
                ? (this.macroPlayer.phase || 'active')
                : ((isSwinging || is3PCuttingFinal) ? 'active' : 'idle');
            this._trailState.progress = isMacroActive
                ? (this.macroPlayer.duration > 0 ? Math.min(1, Math.max(0, this.macroPlayer.time / this.macroPlayer.duration)) : 0.5)
                : (is3PCuttingFinal && anim3PFinal ? anim3PFinal.tpAttackProgress : 0.5);
            this._trailState.power = isMacroActive
                ? (this.macroSpeedMultiplier || 1.0)
                : (is3PCuttingFinal && anim3PFinal ? (anim3PFinal.tpAttackPower || 1.2) : 1.0);

            this.trail.update(deltaTime, now, this._trailState);
        }
    }

    handleMouseMovement(event, origMouseMove) {
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        if (is3P) {
            if (typeof origMouseMove === 'function') {
                origMouseMove.call(this.player?.controls, event);
            }
            return;
        }

        const dx = event.movementX || 0;
        const dy = event.movementY || 0;

        if (this._procActive) {
            this._cancelProceduralSlash();
        }

        const SWORD_MAX_YAW = THREE.MathUtils.degToRad(this.swordParams.maxYawDegrees);
        const SWORD_MAX_PITCH = THREE.MathUtils.degToRad(this.swordParams.maxPitchDegrees);

        const rawSens = this.swordParams.swordSensitivity * (this.swordSensitivityMultiplier !== undefined ? this.swordSensitivityMultiplier : 1.0);
        const effectiveSwordSens = Math.max(0.0001, rawSens);
        const swordMovementX = -dx * effectiveSwordSens; 
        const swordMovementY = -dy * effectiveSwordSens;

        this.handTarget.x += swordMovementX;
        this.handTarget.y += swordMovementY;

        const unclampedYaw = this.handTarget.x;
        const unclampedPitch = this.handTarget.y;

        // Independent clamping prevents horizontal swipes from dragging pitch up/down
        this.handTarget.x = Math.max(-SWORD_MAX_YAW, Math.min(SWORD_MAX_YAW, this.handTarget.x));
        this.handTarget.y = Math.max(-SWORD_MAX_PITCH, Math.min(SWORD_MAX_PITCH, this.handTarget.y));

        const excessX = (this.handTarget.x - unclampedYaw) / effectiveSwordSens;
        const excessY = (this.handTarget.y - unclampedPitch) / effectiveSwordSens;

        if (Math.abs(excessX) > 0.01 || Math.abs(excessY) > 0.01) {
            const aimSens = (this.player && this.player.aimSensitivity !== undefined ? this.player.aimSensitivity : 1.0);
            _excessMouseScratch.movementX = excessX * this.swordParams.cameraSensitivity * aimSens;
            _excessMouseScratch.movementY = excessY * this.swordParams.cameraSensitivity * aimSens;
            origMouseMove.call(this.player.controls, _excessMouseScratch);
        }
    }

    dispose() {
        this._cancelProceduralSlash();
        this._tpTrailStarted = false;
        this.player?.body?.cancel3PAttack?.();
        if (this.comboResetTimeout) {
            clearTimeout(this.comboResetTimeout);
            this.comboResetTimeout = null;
        }
        if (this.player && this.player.comboTimeout) {
            clearTimeout(this.player.comboTimeout);
            this.player.comboTimeout = null;
        }
        if (this.macroPlayer) {
            this.macroPlayer.stop(this.swordPivot);
            this.macroPlayer = null;
        }
        if (this.trail) {
            this.trail.dispose();
            this.trail = null;
        }
        if (this.swordPivot) {
            this.swordPivot.removeFromParent();
            this.swordPivot = null;
        }
        if (this.sword) {
            this.sword.removeFromParent();
        }
        if (this.droppedSword) {
            this.droppedSword.removeFromParent();
            if (typeof window !== 'undefined' && Array.isArray(window.physicsObjects)) {
                const pIdx = window.physicsObjects.indexOf(this.droppedSword);
                if (pIdx !== -1) window.physicsObjects.splice(pIdx, 1);
            }
            this.droppedSword = null;
        }
        if (this.swordEdgeMaster && this.sword) {
            this.sword.remove(this.swordEdgeMaster);
        }
        if (this.stabilizer) {
            this.stabilizer.dispose();
            this.stabilizer = null;
        }
        this.swordEdgeNodes = null;
        this.swordEdgeMaster = null;

        if (this.trailFolder && typeof this.trailFolder.destroy === 'function') {
            this.trailFolder.destroy();
            this.trailFolder = null;
        }
        if (this.bobFolder && typeof this.bobFolder.destroy === 'function') {
            this.bobFolder.destroy();
            this.bobFolder = null;
        }
        if (this.macroFolder && typeof this.macroFolder.destroy === 'function') {
            this.macroFolder.destroy();
            this.macroFolder = null;
        }
        if (this.procFolder && typeof this.procFolder.destroy === 'function') {
            this.procFolder.destroy();
            this.procFolder = null;
        }
        this._procGuiControllers = null;
        this._procPresetCtrl = null;
    }
}
