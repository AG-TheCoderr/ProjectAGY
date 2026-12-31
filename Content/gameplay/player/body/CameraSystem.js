import * as THREE from 'three';
import { CameraMotion, HALF_RIG_HEIGHT, trackRunner } from './CameraMotion.js';
import { CameraResponse, softLimit } from './CameraResponse.js';
import { fighterPosition } from '../weapons/MeleeAssist.js';
import { CollisionGroups } from './physics/CollisionGroups.js';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';

/**
 * Project A.G.Y — CameraSystem.js
 * 
 * High-performance, zero-allocation Dual-Mode Camera Controller for the 3D Player:
 * 1. THIRD_PERSON (Action Cam - Default): Over-the-shoulder chase cam with spherical orbit,
 *    smooth lag interpolation, and terrain/wall occlusion raycast clamping.
 * 2. FIRST_PERSON (True Body Cam): Snaps directly to the face bone anchor with the head mesh
 *    hidden. Looking down reveals the animated chest, swinging arms, legs, and footsteps,
 *    harmonized with biomechanical kinetic head nod/lean.
 * 
 * Toggled via key 'V' or settings UI. Zero GC allocations in 60-144 FPS render loops.
 */

const HEAD_VISIBLE_DISTANCE = 0.13;
const _vTarget = new THREE.Vector3();
const _vAnchorTarget = new THREE.Vector3();
const _vVisualAnchor = new THREE.Vector3();
const _vLagDelta = new THREE.Vector3();
const _vWindowDelta = new THREE.Vector3();
const _vCamIdeal = new THREE.Vector3();
const _vCamClamped = new THREE.Vector3();
const _vRayDir = new THREE.Vector3();
const _fpsFacePos = new THREE.Vector3();
const _fpsFaceQuat = new THREE.Quaternion();
const _fpsEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _vCamQuat = new THREE.Quaternion();
const _localFacePos = new THREE.Vector3();
const _zeroPos = new THREE.Vector3();
const _wallRayHits = [];
const _cameraRight = new THREE.Vector3();
const _noObstacles = Object.freeze([]);
const _rapierRay = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 0 } };
const _springOut = { x: 0, v: 0 };

const STORAGE_KEY_3P_DYNAMICS = 'agy_cam3p_dynamics';
const STORAGE_KEY_1P_KINETICS = 'agy_cam1p_kinetics';

const DEFAULT_1P_KINETICS = Object.freeze({
    enableKinetics: true,        // Master toggle for 1P aerial tilt, slide roll, landing cushion, air FOV & combat head coupling
    maxTiltAngle: 9.5,           // Hard safety cap on 1P camera Z-roll (deg) — crisp kinetic feel without motion sickness
    airBankIntensity: 1.0,       // Mid-air lateral velocity drift, direction-change whip & 3D body air-slide tilt coupling
    airTurnBank: 0.65,           // Mid-air mouse turn-rate bank multiplier
    wallKickTilt: 8.0,           // Snappy spring roll kick away from wall on wall-kick (deg)
    slideTiltAngle: 6.0,         // Subtle horizon bank during high-speed ground power slides (deg)
    landingWeight: 1.0,          // Proportional 1P landing vertical head cushion + subtle FOV breath (zero aim pitch drift)
    airFovBoost: 6.5,            // Dynamic 1P FOV expansion during high-speed 3D flight, dives & AirBorne dashes (deg)
    combatHeadCoupling: 0.90,    // Aim-safe visual 1P combat head pitch/yaw/roll coupling matching 3P attacks (0.0 - 1.5)
    combatMaxPitchDeg: 13.5,     // Hard safety cap on visual 1P combat head pitch nod (deg)
    combatMaxYawDeg: 9.5,        // Hard safety cap on visual 1P combat head yaw follow-through (deg)
    combatMaxRollDeg: 11.0       // Hard safety cap on visual 1P combat head Z-roll tilt (deg)
});

const DEFAULT_3P_ORBIT = Object.freeze({
    thirdPersonDistance: 4.6,
    thirdPersonShoulderOffset: 1.0,
    thirdPersonHeightOffset: 1.5
});

const DEFAULT_3P_CINEMATIC = Object.freeze({
    enableDynamics: true,        // Master toggle for 3P elastic chase lag & orbital rotation inertia
    chaseSpringFreq: 11.0,       // Reference stiffness for the pace-dependent chase spring
    verticalLagFreq: 7.5,        // Base vertical frequency for jumps and falls (rad/s)
    maxChaseLag: 2.6,            // Soft asymptotic cap on elastic camera trailing stretch (m)
    orbitYawFreq: 9.0,           // Camera boom orbit yaw spring (rad/s) — sweeps around player on turns
    orbitPitchFreq: 11.0,        // Camera boom orbit pitch spring (rad/s)
    lookYawFreq: 15.5,           // Yaw reference for turn banking and orbit control (rad/s)
    lookPitchFreq: 17.5,         // Pitch reference for orbit control (rad/s)
    flickLookYawFreq: 56.0,      // Turn reference during a flick (rad/s)
    flickOrbitYawFreq: 28.0,     // Fast-flick boom orbit stiffness (rad/s) — keeps boom tight on fast whips
    flickThreshold: 4.5,         // Mouse angular speed (rad/s) where fast-flick stiffness begins ramping in
    flickFullSpeed: 14.0,        // Mouse angular speed (rad/s) for full fast-flick responsiveness
    velocityPullMax: 2.4,        // Extra 3D speed-driven pullback (m) for sprint, launches & AirBorne dash
    velocityPullThreshold: 11.0, // Speed (m/s) above normal walk (10.4 m/s) where velocity pull-back activates
    velocityPullRateOut: 6.5,    // Crisp expand rate when accelerating / dashing
    velocityPullRateIn: 2.4,     // Graceful glide-back rate when decelerating
    strafeLeadAmount: 0.65,      // Lateral movement framing lead (m) — opens space in movement direction
    strafeOrbitSwing: 5.5,       // Dynamic orbital yaw swing (deg) when strafing left/right
    airHeightBias: 0.55,         // Dynamic vertical framing offset on fast ascents & dives
    enableBanking: true,
    maxBankAngle: 3.6,           // Maximum camera roll in degrees
    bankIntensity: 1.0,          // Multiplier for lateral velocity banking roll
    turnBankStrength: 0.55,      // Smooth turn-rate banking roll strength
    enableAdaptiveFraming: true,
    sprintDistPull: 1.2,         // Extra pull-back distance during sprint (m)
    combatTighten: 0.7,          // Tighten distance in combat (m)
    slideHeightDip: 0.65,        // Extra height dip during slope slides (m)
    enableSwingPunch: true,
    punchPower: 0.16,            // Forward push on melee swing (m)
    thumpPower: 1.0,             // Landing thump vertical intensity multiplier
    landingFramingIntensity: 1.0,// Proportional 3P landing framing (push-in, low crouch angle, pitch nod, FOV & seismic shake)
    enableSlopeBias: true,       // Slope pitch look-ahead
    // Armored Core-Inspired 3P Free-Window Delay Follow & Free-Heading Addition (Additive on top of 3P Dynamics)
    enableFreeWindow: true,      // Allow character to roam freely within a soft viewport deadzone before camera delay-follows
    freeMoveHeading: true,       // Allow character to turn & run freely in 360° camera-relative motion instead of always facing aim (snaps to aim on attack/guard)
    freeWindowWidth: 1.85,       // Horizontal viewport free-roam half-width (m) before delay-follow engages
    freeWindowDepth: 1.50,       // Forward/backward viewport free-roam half-depth (m) before delay-follow engages
    freeWindowHeight: 1.15,      // Vertical viewport free-roam half-height (m) before vertical delay-follow engages
    freeWindowDelay: 0.20,       // Hold beat (s) after stopping before camera gently re-centers off-center framing
    freeWindowFollowRate: 5.5,   // Delay-follow tracking speed (rad/s) once character reaches the window edge
    freeWindowRecenterRate: 4.6  // Graceful automatic re-center speed (rad/s) when stationary or rotating aim
});

function _wrapAngle(a) {
    return Math.atan2(Math.sin(a), Math.cos(a));
}

// Share the actual stride across the lens, shoulder height and chase distance.
function _sprintWeight(phys) {
    if (!phys.isSprinting) return 0;
    // The gait's speedNorm saturates at 2.5 walking speeds, well below
    // sprint pace. Use the resolved stride so half stick still has headroom.
    const pace = phys.options?.sprintSpeed;
    if (!pace || phys.prevSpeed == null) return 1;
    return THREE.MathUtils.smoothstep(phys.prevSpeed / pace, 0.08, 0.86);
}

function _stepCriticalSpring(x, v, target, omega, h) {
    const w = Math.max(0.5, omega);
    const eh = Math.exp(-w * h);
    const c1 = (1.0 + w * h) * eh;
    const c2 = h * eh;
    const c3 = -(w * w * h) * eh;
    const c4 = (1.0 - w * h) * eh;
    const dx = x - target;
    _springOut.x = target + dx * c1 + v * c2;
    _springOut.v = dx * c3 + v * c4;
    return _springOut;
}

function _stepCriticalAngleSpring(angle, v, target, omega, h) {
    const w = Math.max(0.5, omega);
    const eh = Math.exp(-w * h);
    const c1 = (1.0 + w * h) * eh;
    const c2 = h * eh;
    const c3 = -(w * w * h) * eh;
    const c4 = (1.0 - w * h) * eh;
    const dx = _wrapAngle(angle - target);
    _springOut.x = target + dx * c1 + v * c2;
    _springOut.v = dx * c3 + v * c4;
    return _springOut;
}

export class CameraSystem {
    /**
     * @param {THREE.Camera} camera
     * @param {THREE.Scene} scene
     * @param {Object} player - Reference to Player instance
     * @param {Object} body - Reference to PlayerBody instance
     */
    constructor(camera, scene, player, body) {
        this.camera = camera;
        this._viewportAspect = camera.aspect;
        this._firstPersonDesqueeze = 1;
        this.scene = scene;
        this.player = player;
        this.body = body;
        this.motion = new CameraMotion();
        this.response = new CameraResponse();
        this._reducedMotion = false;
        this._impactVertical = 0;
        this._duelOpponent = null;

        // Restore saved camera mode or default to THIRD_PERSON (Option A)
        let savedMode = 'THIRD_PERSON';
        try {
            if (typeof localStorage !== 'undefined') {
                savedMode = localStorage.getItem('agy_camera_mode') || 'THIRD_PERSON';
            }
        } catch (_) {}
        this.mode = savedMode; // 'THIRD_PERSON' | 'FIRST_PERSON'

        // 3rd Person Tuning (Dynamic Cinematic Over-The-Shoulder Action Cam)
        this.thirdPersonDistance = DEFAULT_3P_ORBIT.thirdPersonDistance;
        this.thirdPersonShoulderOffset = DEFAULT_3P_ORBIT.thirdPersonShoulderOffset;
        this.thirdPersonHeightOffset = DEFAULT_3P_ORBIT.thirdPersonHeightOffset;
        this.thirdPersonMinDistance = 0.6;
        this.thirdPersonFollowSpeed = 24.0;
        this.chestFocusOffsetY = 2.4;
        this.currentThirdPersonDistance = this.thirdPersonDistance;
        this.wallRecoverySpeed = 8.0;
        this._vTargetSmooth = new THREE.Vector3();
        this._lastAnchor = new THREE.Vector3();
        this._vTargetVel = new THREE.Vector3();
        this._vLeadSmooth = new THREE.Vector3();
        this._hasTargetSmooth = false;
        this._isRecoveringFromWall = false;

        // Armored Core-Inspired Free-Window Delay-Follow State (Zero-GC, 3P only)
        this._freeWindowAnchor = new THREE.Vector3();
        this._hasFreeWindow = false;
        this._freeIdleTimer = 0.0;
        this._freeWindowOffsetX = 0.0;
        this._freeWindowOffsetY = 0.0;
        this._freeWindowOffsetZ = 0.0;

        // 3rd Person Smooth Orbital & Look Rotation State (Strictly isolated to THIRD_PERSON)
        this._orbitYaw = 0.0;
        this._orbitPitch = 0.0;
        this._orbitYawVel = 0.0;
        this._orbitPitchVel = 0.0;
        this._lookYaw = 0.0;
        this._lookPitch = 0.0;
        this._lookYawVel = 0.0;
        this._lookPitchVel = 0.0;
        this._hasOrbitAngles = false;
        this._prevRawCamYaw = 0.0;
        this._prevRawCamPitch = 0.0;
        this._unwrappedCamYaw = 0.0;
        this._flickBlend = 0.0;
        this._duelYaw = this._duelYawVel = this._duelPan = this._duelWeight = 0;
        this._passPulse = 0;
        this._strafeYawOffset = 0.0;
        this._cinematicOrbitYaw = 0.0;
        this._cinematicOrbitYawVel = 0.0;
        this._cinematicRoll = 0.0;
        this._cinematicRollVel = 0.0;
        this._velPullOffset = 0.0;
        this._airHeightOffset = 0.0;
        this._orbitControllers = [];
        this._cinematicControllers = [];
        this._fpControllers = [];

        // 1P Kinetic Immersion State (Zero-GC: aerial direction-change bank, slide tilt, wall-kick spring & landing cushion)
        this.fpKineticParams = { ...DEFAULT_1P_KINETICS };
        this.currentFirstPersonRoll = 0.0;
        this._fpRollVel = 0.0;
        this._fpRollKick = 0.0;
        this._fpRollKickVel = 0.0;
        this._fpLandDip = 0.0;
        this._fpLandDipVel = 0.0;
        this._fpLatAccel = 0.0;
        this._fpPrevVelX = 0.0;
        this._fpPrevVelZ = 0.0;
        this._fpHasPrevVel = false;
        this._fpYawRate = 0.0;
        this._fpPrevCamYaw = 0.0;
        this._fpHasPrevCamYaw = false;
        this._fpLastActionSeq = -1;
        this._fpCombatPitch = 0.0;
        this._fpCombatPitchVel = 0.0;
        this._fpCombatYaw = 0.0;
        this._fpCombatYawVel = 0.0;
        this._fpCombatRoll = 0.0;
        this._fpCombatRollVel = 0.0;

        // VOR Camera Stabilization Filter (Physical Head-Bone Camera)
        // Critically damped second-order filter suppressing >15Hz skeletal/physics micro-jitter
        // while preserving 1-2Hz intentional gait cadence, breathing, and zero-latency aiming.
        this.stabilizationFrequency = 36.0; // rad/s (~5.7 Hz natural frequency)
        this._smoothedFacePos = new THREE.Vector3();
        this._smoothedLocalFacePos = new THREE.Vector3();
        this._facePosVel = new THREE.Vector3();
        this._hasFacePos = false;
        this._wasFalling = false;

        // Dedicated FOV for Third-Person Perspective (Cinematic Action Cam standard: 67 deg)
        // First-person perspective preserves baseFov (105 deg viewmodel)
        this.thirdPersonFov = 67;
        try {
            if (typeof localStorage !== 'undefined') {
                const saved3pFov = localStorage.getItem('agy_fov_3p');
                if (saved3pFov && !isNaN(+saved3pFov)) {
                    this.thirdPersonFov = Number(saved3pFov);
                }
            }
        } catch (_) {}

        // Dynamic Sprint & Kinetics
        this.currentSprintFovOffset = 0;
        this.currentSprintDip = 0;
        this.baseFov = (typeof window !== 'undefined' && window.visualManager && window.visualManager.params && window.visualManager.params.fov)
            ? window.visualManager.params.fov
            : 105;

        // --- Multi-Channel Camera FOV Blender ---
        // Pre-allocated channels for zero-GC 60-144 FPS blending:
        // Channels: 'sprint', 'teleport', 'macro', 'punch', 'custom'
        this._fovChannels = {
            sprint: { target: 0, current: 0, speed: 0.15, weight: 1.0 },
            air: { target: 0, current: 0, speed: 0.16, weight: 1.0 },
            launchCharge: { target: 0, current: 0, speed: 0.16, weight: 1.0 },
            teleport: { target: 0, current: 0, speed: 0.22, weight: 1.0 },
            macro: { target: 0, current: 0, speed: 0.25, weight: 1.0 },
            punch: { target: 0, current: 0, speed: 0.30, weight: 1.0 }
        };

        // --- 3P Cinematic Camera Dynamics & Kinematics ---
        this.cinematicParams = { ...DEFAULT_3P_CINEMATIC };
        this._load3pSettings();
        this._load1pSettings();
        this.currentThirdPersonDistance = this.thirdPersonDistance;

        // Optional GUI tuning

        this.currentCameraRoll = 0.0;     // Current camera roll angle in radians (Z-axis)
        this._lastCamYaw = 0.0;           // Track yaw angular velocity
        this._hasLastCamYaw = false;
        this._dynamicDistOffset = 0.0;    // Adaptive framing distance offset
        this._dynamicHeightOffset = 0.0;  // Adaptive framing height offset
        this._dynamicShoulderOffset = 0.0;// Adaptive framing shoulder offset
        this._actionPunch = 0.0;          // Melee swing forward push (decays to 0)
        this._clashJitterX = 0.0;         // Sword clash recoil X
        this._clashJitterY = 0.0;         // Sword clash recoil Y
        this._landingThump = 0.0;         // Hard landing vertical impulse (negative Y, decays to 0)
        this._landingDistOffset = 0.0;    // Proportional landing hero framing push-in (m)
        this._landingDistVel = 0.0;       // Critical spring velocity for landing framing push-in
        this._landingHeightOffset = 0.0;  // Proportional low-angle crouch framing drop (m)
        this._landingHeightVel = 0.0;     // Critical spring velocity for landing crouch framing drop
        this._landingPitchDip = 0.0;      // Proportional downward camera pitch nod on impact (rad)
        this._landingPitchVel = 0.0;      // Critical spring velocity for landing pitch nod
        this._landingShakeAmp = 0.0;
        this._landingReveal = 0.0;        // Hold framing briefly while the terrain breaks
        this._landingShakePhase = 0.0;    // Seismic shake oscillator phase
        this._impactShakeAmp = 0.0;       // PvP hit / clash / KO directional micro-shake amplitude
        this._impactShakePhase = 0.0;     // PvP impact shake phase
        this._impactShakeDir = 1.0;       // Directional bias (+1 / -1)
        this._impactZoomOffset = 0.0;     // Dramatic 3P clash/KO framing zoom-in offset (m)
        this._impactZoomVel = 0.0;        // Critical spring velocity for impact zoom-in
        this._fpClashKickBack = 0.0;      // 1P backward camera shock recoil along -camForward (m)
        this._fpClashKickBackVel = 0.0;   // Critical spring velocity for 1P clash kick-back
        this._fpClashShakeAmp = 0.0;      // 1P high-frequency close-up steel shock micro-shudder (m)
        this._fpClashShakePhase = 0.0;    // 1P clash shudder oscillator phase
        this._fpClashShakeDir = 1.0;      // 1P clash directional kick sign (+1 / -1)
        this._launchCamPull = 0.0;        // 3P charged dash tension pull-in / elastic spring-back (m)
        this._launchCamPullVel = 0.0;     // Spring velocity for 3P charged dash pull-in/out
        this._launchCamDip = 0.0;         // 3P low sprinter-block framing height dip (m)
        this._launchFovSpring = 0.0;      // Elastic FOV spring-back overshoot upon launch detonation (deg)
        this._launchFovSpringVel = 0.0;   // Spring velocity for elastic FOV spring-back
        this._leapLagTimer = 0.0;         // Stage 1: longer follow delay so player visibly rockets far ahead of camera
        this._leapLagDuration = 0.25;     // Stage 1 duration (s)
        this._leapCatchupTimer = 0.0;     // Stage 2: fast high-stiffness whip catch-up onto soaring player
        this._leapCatchupDuration = 0.36; // Stage 2 duration (s)
        this._slopePitchBias = 0.0;       // Vertical target bias on steep slopes
        this._eventUnsubs = [];           // EventBus clean teardown callbacks

        // Subscribe to GameEventBus for dynamic kinematic reactions
        if (typeof eventBus !== 'undefined' && eventBus.on) {
            this._eventUnsubs.push(
                eventBus.on(GameEvents.PLAYER_LAND, (normImpact, landing) => {
                    this.triggerLandingThump(normImpact, landing);
                })
            );
            this._eventUnsubs.push(
                eventBus.on(GameEvents.SWORD_SWING, (speed, isCombo) => {
                    this.triggerSwingPunch(speed, isCombo);
                })
            );
            this._eventUnsubs.push(
                eventBus.on(GameEvents.SWORD_CLASH, (intensity, impactPos) => {
                    this.triggerClashRecoil(intensity, impactPos);
                })
            );
        }

        // Raycaster for 3rd Person Camera Wall Clamping (zero GC)
        this.raycaster = new THREE.Raycaster();
        this.raycaster.firstHitOnly = true;

        // Instant snap flag for initial spawn and teleports (prevents lerping from sky)
        this._needSnap = true;

        // Staged Transition State between 1P and 3P (Key 'V')
        this.isTransitioning = false;
        this.transitionTime = 0.0;
        this.transitionDuration = 0.48; // seconds
        this.transitionFrom = this.mode;
        this.transitionTo = this.mode;
        this.transitionProgress = 1.0;

        // Apply initial visual visibility based on mode
        this._applyModeVisuals();

        if (this.player.slashAbility && typeof this.player.slashAbility.onCameraModeChange === 'function') {
            this.player.slashAbility.onCameraModeChange(this.mode);
        }
    }

    /**
     * Sets or updates an FOV offset channel in the blender.
     * @param {string} channel - Channel identifier ('sprint', 'teleport', 'macro', 'punch', etc.)
     * @param {number} targetOffset - Degrees of FOV offset (+ for wide, - for zoom/punch)
     * @param {number} [speed=0.20] - Lerp responsiveness factor per 60Hz tick
     * @param {number} [weight=1.0] - Channel blending weight (0.0 to 1.0)
     */
    setFovChannel(channel, targetOffset, speed = 0.20, weight = 1.0) {
        let ch = this._fovChannels[channel];
        if (!ch) {
            ch = { target: 0, current: 0, speed: 0.20, weight: 1.0 };
            this._fovChannels[channel] = ch;
        }
        ch.target = targetOffset;
        if (speed !== undefined) ch.speed = speed;
        if (weight !== undefined) ch.weight = weight;
    }

    /**
     * Instantly snaps the current value of a channel (for instant kicks, e.g. Teleport warp or impact punch).
     * @param {string} channel - Channel identifier
     * @param {number} currentOffset - Starting offset value in degrees
     * @param {number} [targetOffset=0] - Target settling offset (usually 0 to decay back)
     * @param {number} [speed=0.20] - Decay responsiveness
     */
    snapFovChannel(channel, currentOffset, targetOffset = 0, speed = 0.20) {
        let ch = this._fovChannels[channel];
        if (!ch) {
            ch = { target: 0, current: 0, speed: 0.20, weight: 1.0 };
            this._fovChannels[channel] = ch;
        }
        ch.current = currentOffset;
        ch.target = targetOffset;
        ch.speed = speed;
    }

    /**
     * Clears a channel by smoothly targetting 0 offset.
     * @param {string} channel
     */
    clearFovChannel(channel) {
        if (this._fovChannels[channel]) {
            this._fovChannels[channel].target = 0;
        }
    }

    /**
     * Returns the current computed offset of a channel.
     * @param {string} channel
     * @returns {number}
     */
    getFovChannelOffset(channel) {
        return this._fovChannels[channel] ? this._fovChannels[channel].current : 0;
    }

    /**
     * Triggers an instantaneous camera FOV punch (e.g. from parry, heavy strike, or dash leap).
     * @param {number} [kickDegrees=-4.0] - FOV kick in degrees (negative = zoom in, positive = punch out)
     * @param {number} [decaySpeed=0.25] - Recovery speed factor
     */
    triggerFovPunch(kickDegrees = -4.0, decaySpeed = 0.25) {
        this.snapFovChannel('punch', kickDegrees, 0, decaySpeed);
    }

    onBowRelease(power) {
        if (!this.isTransitioning && !globalThis.window?.combatJuice?.reduced) this.response.loose(power);
    }

    /**
     * Triggers height-proportional 3P landing impact framing (vertical drop, hero push-in,
     * low-angle crouch dip, pitch nod, 3P-only FOV compression, and high-drop seismic micro-shake).
     * First person gets a vertical cushion and FOV pulse with no aim rotation.
     * @param {number} [normImpact=1.0] - Height-proportional landing energy (0.0 to 1.5; ~0.35 normal jump, 1.0+ high drop)
     */
    triggerLandingThump(normImpact = 1.0, landing = null) {
        const cp = this.cinematicParams;
        if (!cp.thumpPower || normImpact <= 0) return;
        // A vertical drop loads the knees directly. A fast skim carries
        // energy through the landing instead. Grip and plunge have their
        // own third-person camera impulses and must only fire once.
        const down = landing?.impactSpeed || 0;
        const across = landing?.horizontalSpeed || 0;
        const vertical = down > 0 ? down / Math.hypot(down, across) : 0.75;
        const power = THREE.MathUtils.clamp(normImpact * (0.76 + 0.32 * vertical), 0.05, 1.5);
        const framedAction = landing?.braced || landing?.plunge;
        if (this.mode === 'THIRD_PERSON' && down > 0) {
            this._landingReveal = THREE.MathUtils.smoothstep(normImpact, 0.40, 0.63) * vertical * vertical;
        }
        // Super-linear weight curve: normal jump (~0.35) feels small & weighty; high drops (1.0..1.5) feel huge!
        const curve = Math.pow(power, 1.25);

        // 1. Immediate vertical impact jolt (clears within ~0.45s)
        const rawThump = -Math.min(0.62, (0.14 * power + 0.24 * curve) * cp.thumpPower);
        this._landingThump = Math.min(this._landingThump, framedAction ? rawThump * 0.5 : rawThump);

        // 2. Weighty 3P framing springs (hero tighten, low crouch dip, downward impact pitch nod)
        const frameScale = (cp.landingFramingIntensity ?? 1.0) * cp.thumpPower;
        if (!framedAction && frameScale > 0.001) {
            this._landingDistVel = Math.min(this._landingDistVel, -Math.min(8.5, (1.8 * power + 3.4 * curve) * frameScale));
            this._landingHeightVel = Math.min(this._landingHeightVel, -Math.min(6.5, (1.4 * power + 2.8 * curve) * frameScale));
            this._landingPitchVel = Math.min(this._landingPitchVel, -Math.min(1.6, (0.22 * power + 0.58 * curve) * frameScale));

            // 3. Proportional 3P micro-FOV squeeze & subtle 1P landing breath
            if (this.mode === 'THIRD_PERSON') {
                const fovKick = -Math.min(6.0, (1.8 * power + 2.2 * curve) * frameScale);
                const fovDecay = THREE.MathUtils.lerp(0.26, 0.14, THREE.MathUtils.clamp(power / 1.4, 0, 1));
                this.triggerFovPunch(fovKick, fovDecay);
            }

            // 4. High-drop seismic micro-shake (ZERO on small normal/sprint jumps < 0.55; scales cleanly on cliff/sky drops)
            if (power > 0.55) {
                const heavyExcess = (power - 0.55) / 0.95;
                this._landingShakeAmp = Math.max(this._landingShakeAmp, Math.min(0.14, heavyExcess * heavyExcess * 0.14 * frameScale));
                this._landingShakePhase = 0.0;
            }
        }

        // 5. Proportional 1P landing vertical cushion + crisp FOV breath (pure vertical + FOV, zero aim pitch drift)
        const fp = this.fpKineticParams;
        const fpComfort = this._get1pComfortScale();
        const fpLandScale = (fp && fp.enableKinetics) ? ((fp.landingWeight ?? 1.0) * fpComfort) : 0.0;
        if (fpLandScale > 0.001) {
            this._fpLandDipVel = Math.min(this._fpLandDipVel, -Math.min(5.2, (1.25 * power + 2.25 * curve) * fpLandScale));
            if (this.mode === 'FIRST_PERSON') {
                const fpFovKick = -Math.min(3.6, (0.95 * power + 1.35 * curve) * fpLandScale);
                const fpFovDecay = THREE.MathUtils.lerp(0.28, 0.16, THREE.MathUtils.clamp(power / 1.4, 0, 1));
                this.triggerFovPunch(fpFovKick, fpFovDecay);
            }
        }
    }

    /**
     * Triggers a snappy critically-damped 1P Z-roll kick (e.g. leaning away from a wall on wall-kick).
     * Pure view-axis roll: leaves mouse aim yaw/pitch 100% untouched.
     * @param {number} [sideSign=1] +1 = wall on right (tilt left/+Z), -1 = wall on left (tilt right/-Z)
     * @param {number} [intensity=1.0]
     */
    triggerFirstPersonTiltKick(sideSign = 1, intensity = 1.0) {
        const fp = this.fpKineticParams;
        if (!fp || !fp.enableKinetics || fp.wallKickTilt <= 0) return;
        const comfort = this._get1pComfortScale();
        if (comfort <= 0.001) return;
        const sign = sideSign >= 0 ? 1 : -1;
        const rad = THREE.MathUtils.degToRad(fp.wallKickTilt) * THREE.MathUtils.clamp(intensity, 0.25, 1.5) * comfort;
        // Critically damped impulse peak = v0 / (e * omega); for omega=13, v0 = rad * 13 * e (~35.3 * rad)
        this._fpRollKickVel = softLimit(this._fpRollKickVel + sign * rad * 35, 8);
    }

    /**
     * Returns motion-comfort scaling factor [0..1] for 1P kinetic tilt, respecting headBobbing setting.
     * @returns {number}
     * @private
     */
    _get1pComfortScale() {
        const animBob = this.body?.animator?.headBobbing;
        if (typeof animBob === 'number') return THREE.MathUtils.clamp(animBob, 0.0, 1.0);
        const playerBob = this.player?.headBobbing;
        if (typeof playerBob === 'number') return THREE.MathUtils.clamp(playerBob, 0.0, 1.0);
        return 1.0;
    }

    /**
     * Loads saved 1P kinetic immersion preferences from localStorage (browser only).
     * @private
     */
    _load1pSettings() {
        try {
            const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
            if (!storage) return;
            const raw = storage.getItem(STORAGE_KEY_1P_KINETICS);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;
            for (const key in DEFAULT_1P_KINETICS) {
                if (Object.prototype.hasOwnProperty.call(parsed, key)) {
                    const defVal = DEFAULT_1P_KINETICS[key];
                    const val = parsed[key];
                    if (typeof defVal === 'boolean' && typeof val === 'boolean') {
                        this.fpKineticParams[key] = val;
                    } else if (typeof defVal === 'number' && typeof val === 'number' && Number.isFinite(val)) {
                        this.fpKineticParams[key] = val;
                    }
                }
            }
        } catch (_) {}
    }

    /**
     * Persists current 1P kinetic immersion settings to localStorage (browser only).
     * @private
     */
    _save1pSettings() {
        try {
            const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
            if (!storage) return;
            storage.setItem(STORAGE_KEY_1P_KINETICS, JSON.stringify(this.fpKineticParams));
        } catch (_) {}
    }

    /**
     * Restores all 1P kinetic immersion settings to defaults.
     */
    reset1pDefaults() {
        Object.assign(this.fpKineticParams, DEFAULT_1P_KINETICS);
        this._save1pSettings();
        for (let i = 0; i < this._fpControllers.length; i++) {
            this._fpControllers[i].updateDisplay();
        }
    }

    /**
     * Triggers a subtle forward micro-punch on melee swings.
     * @param {number} [speed=1.0] - Attack swing velocity
     * @param {boolean} [isCombo=false] - Whether this is a combo finisher
     */
    triggerSwingPunch(speed = 1.0, isCombo = false) {
        if (!this.cinematicParams.enableSwingPunch) return;
        const baseP = isCombo ? 0.18 : 0.12;
        this._actionPunch = Math.min(0.25, this._actionPunch + baseP * Math.min(1.5, Number(speed) || 1.0));
    }

    /**
     * Triggers cinematic 3P-only Akira/Sekiro momentum arrest framing during Sprint Hard-Stop Heel-Dig Plant:
     * sweeps the orbit boom ~17° off-axis to expose the carving side silhouette, drops low with a tight
     * pull-in and upward horizon cant, then eases the FOV back out.
     * Leaves FIRST_PERSON aim 100% untouched. Zero-GC.
     * @param {number} [intensity=1.0]
     * @param {number} [side=1] - +1/-1 lead braking leg side
     */
    triggerHardStopFeel(intensity = 1.0, side = 1) {
        if (this.mode !== 'THIRD_PERSON') return;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.45, 1.45);
        const s = (side >= 0) ? 1 : -1;
        this._cinematicOrbitYawVel += s * 4.35 * p;
        this._cinematicRollVel += -s * 1.18 * p;
        this._landingDistVel -= 15.8 * p;
        this._landingHeightVel -= 10.5 * p;
        this._landingPitchVel += 0.92 * p;
        this._actionPunch = Math.min(0.26, this._actionPunch + 0.16 * p);
        this.snapFovChannel('punch', -5.8 * p, 0, 0.14);
    }

    /**
     * Triggers cinematic 3P-only 3-Point Palm-Slam Ground-Grip & Break-Fall Ukemi framing:
     * heavy low-angle compression, tight hero pull-in, downward impact nod, and FOV crunch.
     * On Break-Fall saves from ragdoll height, adds a dramatic side-carve swing & seismic micro-shake.
     * Leaves FIRST_PERSON aim 100% untouched. Zero-GC.
     * @param {number} [intensity=1.0]
     * @param {number} [side=1]
     * @param {boolean} [isBreakFallSave=false]
     * @param {boolean} [isPerfect=false]
     */
    triggerGroundGripFeel(intensity = 1.0, side = 1, isBreakFallSave = false, isPerfect = false) {
        if (this.mode !== 'THIRD_PERSON') return;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.5, 1.5);
        const s = (side >= 0) ? 1 : -1;
        this._landingDistVel -= (isBreakFallSave ? 14.5 : 9.8) * p;
        this._landingHeightVel -= (isBreakFallSave ? 11.8 : 8.5) * p;
        this._landingPitchVel -= (isBreakFallSave ? 1.65 : 1.15) * p;
        this._actionPunch = Math.min(0.26, this._actionPunch + 0.14 * p);
        this.snapFovChannel('punch', -(isBreakFallSave ? 6.4 : 4.6) * p, 0, 0.15);
        if (isBreakFallSave) {
            this._cinematicOrbitYawVel += s * (isPerfect ? 3.2 : 2.2) * p;
            this._cinematicRollVel += -s * 0.85 * p;
            this.triggerImpactShake(isPerfect ? 0.95 : 0.68, s, false);
        } else {
            this._cinematicOrbitYawVel += s * 1.45 * p;
        }
    }

    /**
     * Triggers dynamic 3P-only Shinobi Break-Fall Shoulder Roll framing:
     * sweeping low-angle dip, subtle roll cant, FOV tuck compression, and fast follow catch-up.
     * Leaves FIRST_PERSON aim 100% untouched. Zero-GC.
     * @param {number} [intensity=1.0]
     * @param {number} [side=1]
     * @param {boolean} [isPerfect=false]
     */
    triggerBreakFallRollFeel(intensity = 1.0, side = 1, isPerfect = false) {
        if (this.mode !== 'THIRD_PERSON') return;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.5, 1.5);
        const s = (side >= 0) ? 1 : -1;
        this._landingHeightVel -= 8.8 * p;
        this._landingDistVel -= 7.2 * p;
        this._cinematicOrbitYawVel += s * 2.15 * p;
        this._cinematicRollVel += s * 0.92 * p;
        this.snapFovChannel('punch', -4.6 * p, 0, 0.16);
        if (this._leapLagTimer < 0.085) {
            this._leapLagDuration = 0.085;
            this._leapLagTimer = 0.085;
            this._leapCatchupDuration = 0.28;
            this._leapCatchupTimer = 0.28;
        }
        if (isPerfect) {
            this.triggerImpactShake(0.65, s, false);
        }
    }

    /**
     * Zanshin Posture Prototype: tactile camera lurch & stumble dip when tripping/losing balance.
     * Keeps 1P aim strictly locked (subtle micro-shake & FOV dip only). Zero-GC.
     * @param {number} [intensity=1.0]
     * @param {number} [side=1]
     * @param {boolean} [isRagdollTrip=false]
     */
    triggerPostureTripFeel(intensity = 1.0, side = 1, isRagdollTrip = false) {
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.4, 1.5);
        const s = (side >= 0) ? 1 : -1;
        this.triggerImpactShake(isRagdollTrip ? 0.95 * p : 0.62 * p, s, false);
        if (this.mode === 'THIRD_PERSON') {
            this._landingHeightVel -= (isRagdollTrip ? 7.5 : 5.2) * p;
            this._landingPitchVel -= (isRagdollTrip ? 0.95 : 0.65) * p;
            this._cinematicRollVel += s * (isRagdollTrip ? 1.15 : 0.85) * p;
            this._cinematicOrbitYawVel += s * 1.45 * p;
            this.snapFovChannel('punch', (isRagdollTrip ? -5.2 : -3.4) * p, 0, 0.16);
        } else {
            this.snapFovChannel('punch', (isRagdollTrip ? -3.8 : -2.2) * p, 0, 0.22);
        }
    }

    /**
     * Triggers dynamic 3P-only velocity-reactive combat camera framing for Turning Spin-Slashes,
     * Sprint Flash-Pass / Skid-Spin Finisher, Slide Uppercut / Heel-Vault, Stance-Break Iaido Draw,
     * Air-Rush Blitz, and Air Corkscrew / Plunge Launch.
     * Leaves FIRST_PERSON aim & FOV 100% untouched. Zero-GC.
     * @param {Object} meta - Pre-allocated cut descriptor from ProceduralAnimator
     */
    triggerCombatAttackFeel(meta) {
        if (this.mode !== 'THIRD_PERSON' || !meta) return;
        const id = meta.id || '';
        const spinDir = meta.spinDir || 0;

        if (id === 'turn_l' || id === 'turn_r') {
            // Centrifugal 360° Turning Spin-Slash: quick 11-14° orbit whip matching turn direction!
            const s = (spinDir >= 0) ? 1 : -1;
            this._cinematicOrbitYawVel += s * 2.95;
            this._cinematicRollVel += -s * 0.72;
            this._landingDistVel -= 6.5;
            this.snapFovChannel('punch', -3.8, 0, 0.16);
        } else if (id === 'stance_draw') {
            // Stance-Break Flash Iaido Draw: razor-low tight pull-in + flash-lag pop!
            this._landingDistVel -= 8.8;
            this._landingHeightVel -= 4.5;
            this._cinematicOrbitYawVel += 1.65;
            this.snapFovChannel('punch', -4.6, 0, 0.15);
            if (this._leapLagTimer < 0.065) {
                this._leapLagDuration = 0.065;
                this._leapLagTimer = 0.065;
                this._leapCatchupDuration = 0.22;
                this._leapCatchupTimer = 0.22;
            }
        } else if (id === 'sprint_1' || id === 'sprint_2') {
            // High-Speed Flash-Pass Gale Rush: brief follow-lag + outward speed-FOV burst!
            const bankSign = (id === 'sprint_1') ? 1 : -1;
            this._cinematicRollVel += bankSign * 0.56;
            this.snapFovChannel('punch', 4.2, 0, 0.18);
            if (this._leapLagTimer < 0.065) {
                this._leapLagDuration = 0.065;
                this._leapLagTimer = 0.065;
                this._leapCatchupDuration = 0.22;
                this._leapCatchupTimer = 0.22;
            }
        } else if (id === 'sprint_3') {
            // 360° Skid-Spin Whirlwind Finisher: Akira side-carve orbit swing + low hero drop!
            this._cinematicOrbitYawVel -= 3.15;
            this._cinematicRollVel += 0.85;
            this._landingHeightVel -= 7.2;
            this._landingDistVel -= 10.5;
            this.snapFovChannel('punch', -5.0, 0, 0.14);
        } else if (id === 'slide_1') {
            // Ground-Scraper Rising Uppercut: low ground-skimming drop + upward rising follow-through
            this._landingHeightVel -= 5.8;
            this._landingPitchVel += 0.55;
            this._cinematicRollVel += 0.60;
            this.snapFovChannel('punch', -3.2, 0, 0.16);
        } else if (id === 'slide_2') {
            // Heel-Vault 360° Corkscrew Pop-Up: dynamic rising whip + expansion pop
            this._landingHeightVel += 3.5;
            this._cinematicOrbitYawVel += 2.65;
            this._cinematicRollVel -= 0.65;
            this.snapFovChannel('punch', 3.8, 0, 0.17);
        } else if (id === 'air_rush') {
            // Air-Rush Piercing Flash-Blitz: speed-FOV pop + micro follow-lag
            this.snapFovChannel('punch', 5.4, 0, 0.18);
            this._launchCamPullVel = Math.max(this._launchCamPullVel, 4.5);
            if (this._leapLagTimer < 0.075) {
                this._leapLagDuration = 0.075;
                this._leapLagTimer = 0.075;
                this._leapCatchupDuration = 0.22;
                this._leapCatchupTimer = 0.22;
            }
        } else if (id === 'air_2') {
            // Mid-Air 360° Corkscrew Cross-Cut: crisp aerial orbit whip
            this._cinematicOrbitYawVel -= 1.85;
            this._cinematicRollVel += 0.48;
            this.snapFovChannel('punch', -3.0, 0, 0.16);
        } else if (id === 'air_3') {
            // Meteor Helm-Breaker Dive Launch: elevated trail + tight plunge-focus FOV
            this._landingHeightVel += 3.2;
            this.snapFovChannel('punch', -4.0, 0, 0.14);
        }
    }

    /**
     * Triggers seismic 3P-only camera impact crunch when an Air Meteor Helm-Breaker (`air_3`)
     * slams into the ground. Leaves FIRST_PERSON aim 100% untouched. Zero-GC.
     * @param {number} [intensity=1.25]
     */
    triggerPlungeImpactFeel(intensity = 1.25) {
        if (this.mode !== 'THIRD_PERSON') return;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.25, 0.6, 1.7);
        this._landingHeightVel -= 12.2 * p;
        this._landingDistVel -= 13.5 * p;
        this._landingPitchVel -= 1.55 * p;
        this._cinematicOrbitYawVel += 2.25 * p;
        this._cinematicRollVel -= 0.78 * p;
        this.snapFovChannel('punch', -6.2 * p, 0, 0.14);
        this.triggerImpactShake(1.05 * p, 1, false);
    }

    /**
     * Triggers crisp 3P-only lateral whip-catch framing feel during a 180° Pivot Whip reversal.
     * Leaves FIRST_PERSON aim 100% untouched. Zero-GC.
     * @param {number} [intensity=1.0]
     * @param {number} [side=1]
     */
    triggerPivotWhipFeel(intensity = 1.0, side = 1) {
        if (this.mode !== 'THIRD_PERSON') return;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.4, 1.5);
        this._landingHeightVel -= 1.4 * p;
        this._impactZoomVel = Math.min(this._impactZoomVel, -2.6 * p);
        // A ground plant should keep the existing follow distance. The
        // extended leap delay would kick the lens backwards on contact.
        this._cinematicRollVel += (side >= 0 ? -1 : 1) * 0.46 * p;
    }

    /**
     * Triggers dash-grade directional clash camera shock for both 1st-Person and 3rd-Person.
     * 1st-Person fires a noticeably more intense close-up steel kick-back, high-frequency
     * camera-local micro-shudder, and snappy Z-roll recoil (leaving mouse aim 100% locked).
     * 3rd-Person fires a crisp close-in framing crunch, micro follow-lag pop, and directional shake.
     * Zero-GC: mutates pre-allocated scalar state only.
     * @param {number} [intensity=1.0] - Clash force
     * @param {THREE.Vector3} [impactPos=null] - World impact position
     */
    triggerClashRecoil(intensity = 1.0, impactPos = null) {
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.2, 2.0);
        const pos = this.body.physics.position;
        _cameraRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
        const lateral = impactPos ? (impactPos.x - pos.x) * _cameraRight.x +
            (impactPos.z - pos.z) * _cameraRight.z : 0;
        const sideSign = Math.abs(lateral) > 0.04 ? -Math.sign(lateral) :
            (this.body.animator?.actionPoseSide || this._impactShakeDir);
        const force = this.mode === 'FIRST_PERSON' ? 1.42 : 1.30;
        if (!this.triggerImpactShake(force * p, sideSign)) return;
        if (this.mode === 'FIRST_PERSON') {
            // 1P Intense Close-Up Clash: sharp backward head-jolt, high-freq steel shudder, strong Z-roll snap
            // (2-phase FOV crunch -> outward snap is driven cleanly by CombatJuice pvp_clash_1p without double-stacking)
            this._fpClashKickBackVel = Math.max(this._fpClashKickBackVel, 5.4 * p);
            this._fpClashShakeAmp = Math.max(this._fpClashShakeAmp, Math.min(0.135, 0.082 * p));
            this._fpClashShakePhase = 0.0;
            this._fpClashShakeDir = sideSign;
        } else {
            // 3P Dash-Grade Clash Framing: punchy crunch-in, brief follow-lag pop & directional recoil
            // (2-phase FOV crunch -> outward snap is driven cleanly by CombatJuice pvp_clash without opposing springs)
            this._clashJitterX = sideSign * 0.20 * p;
            const high = impactPos ? (impactPos.y - pos.y - this.chestFocusOffsetY) : 0;
            this._clashJitterY = -0.064 * p * THREE.MathUtils.clamp(high || 0, -1, 1);
            this._actionPunch = -0.26 * p;
            this._impactZoomVel = Math.min(this._impactZoomVel, -7.2 * p);
            this._leapLagDuration = Math.max(this._leapLagDuration, 0.09);
            this._leapLagTimer = Math.max(this._leapLagTimer, 0.09);
            this._leapCatchupDuration = Math.max(this._leapCatchupDuration, 0.24);
            this._leapCatchupTimer = Math.max(this._leapCatchupTimer, 0.24);
        }
    }

    /**
     * Triggers a directional PvP combat impact shudder & dramatic 3P clash/KO zoom-in impulse.
     * In 1P: uses pure view-axis Z-roll kick so mouse camPitch & camYaw remain 100% locked.
     * Zero-GC: mutates pre-allocated scalar state only.
     *
     * @param {number} [intensity=1.0] - 0.3 (light) .. 1.5 (KO climax)
     * @param {number} [sideSign=1]    - +1 / -1 lateral kick direction
     * @param {boolean} [isKO=false]   - True for round-ending KO finisher dramatic framing zoom
     * @param {number} [vertical=0]    - Fallback vertical force
     * @param {object|null} [direction] - World-space travel of the blade or fist
     * @returns {boolean} Whether the camera accepted a new impulse.
     */
    triggerImpactShake(intensity = 1.0, sideSign = 1, isKO = false, vertical = 0, direction = null) {
        if (this.isTransitioning || globalThis.window?.combatJuice?.reduced) return false;
        const p = THREE.MathUtils.clamp(Number(intensity) || 1.0, 0.2, 1.8);
        // Scale the catch on a directed heavy blow. Traversal and landing
        // kicks share this path and keep their own envelopes.
        const heavy = direction && !isKO ? THREE.MathUtils.smoothstep(p, 0.5, 0.95) : 0;
        if (!this.response.contact(p * (1 + 0.18 * heavy), isKO)) return false;
        // Authored limb side is only a fallback. Resolve hits using the
        // visible camera basis, including an orbit around the opponent.
        if (direction) {
            const x = direction.x || 0, y = direction.y || 0, z = direction.z || 0;
            const length = Math.hypot(x, y, z);
            if (length > 0.001) {
                _cameraRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
                const across = (x * _cameraRight.x + y * _cameraRight.y + z * _cameraRight.z) / length;
                if (Math.abs(across) > 0.08) sideSign = across;
                vertical = y / length;
            }
        }
        this._impactVertical = THREE.MathUtils.clamp(vertical || 0, -1, 1);
        const sign = sideSign >= 0 ? 1 : -1;
        this._impactShakeAmp = Math.max(this._impactShakeAmp, Math.min(0.24, (isKO ? 0.16 : 0.095 + 0.023 * heavy) * p));
        this._impactShakePhase = 0.0;
        this._impactShakeDir = sign;

        // Dramatic brief 3P close-in framing punch on clashes, heavy hits & KO finishers
        const zoomKick = -(isKO ? 8.8 : 3.4 + 0.85 * heavy) * p;
        this._impactZoomVel = Math.min(this._impactZoomVel, zoomKick);

        // In 1P: crisp pure Z-roll kick (zero pitch/yaw drift!)
        if (this.mode === 'FIRST_PERSON') {
            this.triggerFirstPersonTiltKick(sign, isKO ? 1.25 : (0.65 * p));
        }
        return true;
    }

    /**
     * Final tight 3P camera compression pinch right as the runner snaps into the
     * sprinter starting-block pause stance before detonating forward. Zero-GC.
     * @param {number} [chargeRatio=0.5]
     */
    triggerLaunchPausePinch(chargeRatio = 0.5) {
        const c = THREE.MathUtils.clamp(Number(chargeRatio) || 0, 0, 1);
        if (this.mode === 'THIRD_PERSON') {
            this._launchCamPullVel = Math.min(this._launchCamPullVel, -(4.2 + 2.8 * c));
        }
    }

    /**
     * Releases charged dash FOV compression with an elastic spring-back overshoot and 3P camera
     * distance rebound as the runner rockets out of the starting-block stance. Zero-GC.
     * @param {number} [chargeRatio=0.5]
     * @param {number} [springOvershoot=9.5]
     */
    triggerLaunchSpringBack(chargeRatio = 0.5, springOvershoot = 9.5) {
        const c = THREE.MathUtils.clamp(Number(chargeRatio) || 0, 0, 1);
        const is3P = (this.mode === 'THIRD_PERSON');
        // Release zoom-in channel rapidly toward 0
        this.setFovChannel('launchCharge', 0, 0.44);
        // Kick elastic FOV spring outward (critically-damped peak = v0 / (e * omega), omega = 9.5)
        const desiredPeak = Math.max(0, Number(springOvershoot) || 0) * (0.55 + 0.45 * c) * (is3P ? 1.0 : 0.35);
        this._launchFovSpringVel = Math.max(this._launchFovSpringVel, desiredPeak * 26.0);
        if (is3P) {
            // Elastic 3P distance rebound + Extended 2-Stage Follow Delay -> Fast Whip Catch-Up (speed contrast!)
            this._launchCamPullVel = Math.max(this._launchCamPullVel, 11.5 + 6.0 * c);
            this._leapLagDuration = 0.220 + 0.065 * c; // 220-285ms unmistakable follow delay while runner rockets far ahead
            this._leapLagTimer = this._leapLagDuration;
            this._leapCatchupDuration = 0.36;
            this._leapCatchupTimer = this._leapCatchupDuration;
        }
    }

    /**
     * Smoothly clears charged dash FOV & framing pull if charge is cancelled. Zero-GC.
     */
    clearLaunchFov() {
        this.setFovChannel('launchCharge', 0, 0.22);
    }

    /**
     * Snappy anime air-wall / sky-step crystal tile kick camera response (Zero-GC):
     * - 3P: Razor-tight 78-100ms micro follow-delay -> fast whip catch-up + chain-scaled FOV snap + distance breath
     * - 1P: Pure view-axis Z-roll wall-kick tilt (zero mouse pitch/yaw latency) + crisp subtle FOV snap
     * @param {number} [kickSide=1] - +1 Right boot, -1 Left boot
     * @param {number} [chainCount=1] - Consecutive aerial tile chain (1..5)
     * @param {number} [dashDirY=0] - Normalized vertical launch component [-1..1]
     * @param {number} [dashLateral=0] - Normalized lateral wall-kick component [-1..1]
     */
    triggerAirborneKick(kickSide = 1, chainCount = 1, dashDirY = 0, dashLateral = 0) {
        const chainT = THREE.MathUtils.clamp(((Number(chainCount) || 1) - 1) / 4.0, 0.0, 1.0);
        const is3P = (this.mode === 'THIRD_PERSON');

        // Chain-escalating FOV burst (crisp & readable for rapid 5-kick zigzags)
        const fovPeak = (8.5 + chainT * 4.5) * (is3P ? 1.0 : 0.48);
        this.snapFovChannel('airborne', fovPeak, 0, 0.22);

        if (is3P) {
            // Micro 78-100ms follow-delay -> rapid whip catch-up (never truncates a longer Leap delay)
            const airLagDur = 0.078 + chainT * 0.022;
            if (this._leapLagTimer < airLagDur) {
                this._leapLagDuration = airLagDur;
                this._leapLagTimer = airLagDur;
                this._leapCatchupDuration = 0.22;
                this._leapCatchupTimer = 0.22;
            }
            this._launchCamPullVel = Math.max(this._launchCamPullVel, 5.2 + chainT * 3.8);
            this._actionPunch = Math.min(0.24, this._actionPunch + 0.08 + chainT * 0.05);
        } else {
            const rollSign = Math.abs(dashLateral) > 0.20 ? Math.sign(dashLateral) : (kickSide >= 0 ? 1 : -1);
            this.triggerFirstPersonTiltKick(rollSign, 0.52 + chainT * 0.34);
        }
    }

    /**
     * Loads saved 3P dynamics & orbit preferences from localStorage (browser only).
     * @private
     */
    _load3pSettings() {
        try {
            const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
            if (!storage) return;
            const raw = storage.getItem(STORAGE_KEY_3P_DYNAMICS);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;

            for (const key in DEFAULT_3P_CINEMATIC) {
                if (Object.prototype.hasOwnProperty.call(parsed, key)) {
                    const defVal = DEFAULT_3P_CINEMATIC[key];
                    const val = parsed[key];
                    if (typeof defVal === 'boolean' && typeof val === 'boolean') {
                        this.cinematicParams[key] = val;
                    } else if (typeof defVal === 'number' && typeof val === 'number' && Number.isFinite(val)) {
                        this.cinematicParams[key] = val;
                    }
                }
            }
            for (const key in DEFAULT_3P_ORBIT) {
                if (typeof parsed[key] === 'number' && Number.isFinite(parsed[key])) {
                    this[key] = parsed[key];
                }
            }
        } catch (_) {}
    }

    /**
     * Persists current 3P dynamics & orbit settings to localStorage (browser only).
     * @private
     */
    _save3pSettings() {
        try {
            const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
            if (!storage) return;
            const payload = {
                ...this.cinematicParams,
                thirdPersonDistance: this.thirdPersonDistance,
                thirdPersonShoulderOffset: this.thirdPersonShoulderOffset,
                thirdPersonHeightOffset: this.thirdPersonHeightOffset
            };
            storage.setItem(STORAGE_KEY_3P_DYNAMICS, JSON.stringify(payload));
        } catch (_) {}
    }

    /**
     * Restores all 3P camera dynamics and orbit framing settings to defaults.
     */
    reset3pDefaults() {
        Object.assign(this.cinematicParams, DEFAULT_3P_CINEMATIC);
        this.thirdPersonDistance = DEFAULT_3P_ORBIT.thirdPersonDistance;
        this.thirdPersonShoulderOffset = DEFAULT_3P_ORBIT.thirdPersonShoulderOffset;
        this.thirdPersonHeightOffset = DEFAULT_3P_ORBIT.thirdPersonHeightOffset;
        this._save3pSettings();
        for (let i = 0; i < this._orbitControllers.length; i++) {
            this._orbitControllers[i].updateDisplay();
        }
        for (let i = 0; i < this._cinematicControllers.length; i++) {
            this._cinematicControllers[i].updateDisplay();
        }
    }


    // Both cuts and perspective blends retire the outgoing impulses.
    // Otherwise a dormant third-person spring can resume after a round
    // spent in first person.
    _resetFeedback() {
        this.response.reset();
        this._duelOpponent = null;
        this._impactShakeDir = this._fpClashShakeDir = 1;
        this._clashJitterX = this._clashJitterY = this._actionPunch = 0;
        this._fpClashKickBack = this._fpClashKickBackVel = this._fpClashShakeAmp = this._fpClashShakePhase = 0;
        this._impactVertical = this.currentCameraRoll = 0;
        this._duelYaw = this._duelYawVel = this._duelPan = this._duelWeight = 0;
        this._passPulse = 0;
        this._dynamicDistOffset = this._dynamicHeightOffset = this._dynamicShoulderOffset = 0;
        this._cinematicOrbitYaw = 0;
        this._cinematicOrbitYawVel = 0;
        this._cinematicRoll = 0;
        this._cinematicRollVel = 0;
        this._landingThump = 0;
        this._landingDistOffset = 0;
        this._landingDistVel = 0;
        this._landingHeightOffset = 0;
        this._landingHeightVel = 0;
        this._landingPitchDip = 0;
        this._landingPitchVel = 0;
        this._landingShakeAmp = 0;
        this._landingReveal = 0;
        this._landingShakePhase = 0;
        this._impactShakeAmp = 0;
        this._impactShakePhase = 0;
        this._impactZoomOffset = 0;
        this._impactZoomVel = 0;
        this._leapLagTimer = 0;
        this._leapCatchupTimer = 0;
        if (this._fovChannels && this._fovChannels.punch) {
            this._fovChannels.punch.target = 0;
            this._fovChannels.punch.current = 0;
        }
        this.currentFirstPersonRoll = 0;
        this._fpRollVel = 0;
        this._fpRollKick = 0;
        this._fpRollKickVel = 0;
        this._fpLandDip = 0;
        this._fpLandDipVel = 0;
        this._fpCombatPitch = 0;
        this._fpCombatPitchVel = 0;
        this._fpCombatYaw = 0;
        this._fpCombatYawVel = 0;
        this._fpCombatRoll = 0;
        this._fpCombatRollVel = 0;
    }

    /**
     * Instantly snaps the camera to the target position on the next update (zero lerp).
     */
    snap() {
        this.motion.reset();
        this._resetFeedback();
        this._needSnap = true;
        this._hasFacePos = false;
        this._wasFalling = false;
        this._hasTargetSmooth = false;
        this._hasFreeWindow = false;
        this._hasOrbitAngles = false;
        this._hasLastCamYaw = false;
        if (this._facePosVel) this._facePosVel.set(0, 0, 0);
        if (this._vTargetVel) this._vTargetVel.set(0, 0, 0);
        if (this._vLeadSmooth) this._vLeadSmooth.set(0, 0, 0);
        if (this._freeWindowAnchor) this._freeWindowAnchor.set(0, 0, 0);
        this._freeIdleTimer = 0;
        this._freeWindowOffsetX = 0;
        this._freeWindowOffsetY = 0;
        this._freeWindowOffsetZ = 0;
        this._orbitYawVel = 0;
        this._orbitPitchVel = 0;
        this._lookYawVel = 0;
        this._lookPitchVel = 0;
        this._flickBlend = 0;
        this._strafeYawOffset = 0;
        this._velPullOffset = 0;
        this._airHeightOffset = 0;
        this._launchCamPull = 0;
        this._launchCamPullVel = 0;
        this._launchCamDip = 0;
        this._launchFovSpring = 0;
        this._launchFovSpringVel = 0;
        if (this._fovChannels && this._fovChannels.launchCharge) {
            this._fovChannels.launchCharge.target = 0;
            this._fovChannels.launchCharge.current = 0;
        }
        this._fpLatAccel = 0;
        this._fpHasPrevVel = false;
        this._fpYawRate = 0;
        this._fpHasPrevCamYaw = false;
        this._isRecoveringFromWall = false;
        this.currentThirdPersonDistance = this.thirdPersonDistance;
    }

    setLensAspect(viewportAspect, desqueeze) {
        this._viewportAspect = viewportAspect;
        this._firstPersonDesqueeze = desqueeze;
        this._updateLensAspect();
    }

    _updateLensAspect() {
        // Ease the lens only on the eye side of the head-visibility threshold.
        // Boom distance stays continuous when the player reverses a transition.
        const weight = this.isTransitioning
            ? 1 - THREE.MathUtils.smoothstep(this.motion.distance, 0, HEAD_VISIBLE_DISTANCE)
            : (this.mode === 'FIRST_PERSON' ? 1 : 0);
        const aspect = this._viewportAspect * (1 + (this._firstPersonDesqueeze - 1) * weight);
        if (this.camera.aspect === aspect) return;
        this.camera.aspect = aspect;
        this.camera.updateProjectionMatrix();
    }

    /**
     * Initiates a smooth, staged perspective transition between 1P and 3P.
     * @param {'THIRD_PERSON'|'FIRST_PERSON'} targetMode
     */
    startTransition(targetMode) {
        const reversing = this.isTransitioning;
        const previous = reversing ? this.transitionTo : this.mode;
        if (previous === targetMode) return;
        this._resetFeedback();
        this.motion.begin(this.camera, this.mode === 'THIRD_PERSON', reversing);
        this.isTransitioning = true;
        this.transitionFrom = previous;
        this.transitionTo = targetMode;
        this.transitionTime = 0;
        const remaining = targetMode === 'THIRD_PERSON' ? 1 - this.motion.distance : this.motion.distance;
        this.transitionDuration = reversing ? 0.18 + 0.30 * remaining : 0.48;
        this.transitionProgress = 0.0;

        if (this.player.slashAbility && typeof this.player.slashAbility.onTransitionStart === 'function') {
            this.player.slashAbility.onTransitionStart(this.transitionFrom, this.transitionTo, this.transitionDuration);
        }

        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setPerspective === 'function') {
            window.playerHud.setPerspective(targetMode);
        }
        const mc = (this.player && this.player.mobileControls) || (typeof window !== 'undefined' ? window.mobileControls : null);
        if (mc && typeof mc.updateCameraModeLabel === 'function') {
            mc.updateCameraModeLabel(targetMode);
        }
    }

    /**
     * Toggles between THIRD_PERSON and FIRST_PERSON modes with staged animation.
     * @returns {string} The targeted new camera mode
     */
    toggleMode() {
        const activeMode = this.isTransitioning ? this.transitionTo : this.mode;
        const nextMode = (activeMode === 'THIRD_PERSON') ? 'FIRST_PERSON' : 'THIRD_PERSON';
        this.startTransition(nextMode);
        return nextMode;
    }

    /**
     * Sets a specific camera mode explicitly with staged animation.
     * @param {'THIRD_PERSON'|'FIRST_PERSON'} mode
     */
    setMode(mode) {
        if (this.mode === mode && !this.isTransitioning) return;
        this.startTransition(mode);
    }

    /**
     * Updates bone mesh visibility depending on camera mode.
     * In FIRST_PERSON: head mesh is hidden so the camera does not self-clip.
     * In THIRD_PERSON: entire humanoid body is visible.
     * @private
     */
    _applyModeVisuals() {
        if (this.body && this.body.skeleton) {
            const isFP = (this.mode === 'FIRST_PERSON');
            this.body.skeleton.setHeadMeshVisible(!isFP);
        }
        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setPerspective === 'function') {
            window.playerHud.setPerspective(this.mode);
        }
        const mc = (this.player && this.player.mobileControls) || (typeof window !== 'undefined' ? window.mobileControls : null);
        if (mc && typeof mc.updateCameraModeLabel === 'function') {
            mc.updateCameraModeLabel(this.mode);
        }
    }

    /**
     * Updates camera position, orientation, and FOV dynamically each frame.
     * @param {number} delta - Frame delta time in seconds
     * @param {number} camYaw - Mouse look horizontal yaw angle (rad)
     * @param {number} camPitch - Mouse look vertical pitch angle (rad)
     * @param {Array<THREE.Object3D>} [collidables=[]] - Terrain/wall meshes for occlusion clamping
     * @param {number} [realDt=delta] - Frame time before local hit stop
     */
    update(delta, camYaw, camPitch, collidables = _noObstacles, realDt = delta) {
        if (!this.body || !this.body.physics) return;

        // Sync Armored Core Free-Heading mode strictly for THIRD_PERSON (FIRST_PERSON stays 100% aim-locked)
        this.body.physics.freeHeadingMode = Boolean(
            this.mode === 'THIRD_PERSON' &&
            !this.isTransitioning &&
            this.cinematicParams.enableDynamics &&
            this.cinematicParams.freeMoveHeading
        );
        if (this.body.physics.freeHeadingMode && this.player?.slashAbility?.isGuarding && typeof this.body.physics.alignToAim === 'function') {
            this.body.physics.alignToAim(0.12);
        }

        const juice = globalThis.window?.combatJuice;
        const reduced = !!juice?.reduced;
        if (reduced && !this._reducedMotion) this._resetFeedback();
        this._reducedMotion = reduced;
        this.response.advance(THREE.MathUtils.clamp(realDt, 0, 0.1), reduced);
        const timeScale = delta * 60;

        // 1. Kinetic Sprint Dip and Sprint FOV channel
        // Read the resolved stride on keyboard and touch. A blocked runner
        // or a short stick flick should not pump the lens to full sprint.
        const sprint = _sprintWeight(this.body.physics);
        // Ease into the existing sprint lens. The boom takes the first
        // acceleration, so short sprint taps barely affect the zoom.
        const chase = this.mode === 'THIRD_PERSON' && this.cinematicParams.enableDynamics;
        const targetSprintOffset = (chase && reduced ? 4 : 13) * sprint;
        const targetDip = 1.1 * sprint;
        const sprintLerp = 1.0 - Math.pow(1.0 - 0.15, timeScale);

        this.currentSprintDip += (targetDip - this.currentSprintDip) * sprintLerp;
        this.setFovChannel('sprint', targetSprintOffset, chase ? .105 : .15);
        this.currentSprintFovOffset = this.getFovChannelOffset('sprint');

        // 1.5. Dynamic 1P Aerial Speed FOV breath (high-speed dives, launches & AirBorne dashes — 3P untouched)
        let targetAirFov = 0;
        const fp = this.fpKineticParams;
        const physFov = this.body.physics;
        const isGroundedFov = (physFov.grounded !== undefined)
            ? !!physFov.grounded
            : (physFov.isGrounded !== undefined ? !!physFov.isGrounded : true);
        if (this.mode === 'FIRST_PERSON' && !this.isTransitioning && fp && fp.enableKinetics && fp.airFovBoost > 0 && !isGroundedFov && physFov.velocity) {
            const vFov = physFov.velocity;
            const speed3D = Math.hypot(vFov.x || 0, vFov.y || 0, vFov.z || 0);
            if (speed3D > 18.0) {
                const airNorm = THREE.MathUtils.clamp((speed3D - 18.0) / 40.0, 0.0, 1.0);
                targetAirFov = airNorm * fp.airFovBoost * this._get1pComfortScale();
            }
        }
        this.setFovChannel('air', targetAirFov, targetAirFov > this.getFovChannelOffset('air') ? 0.18 : 0.10);

        // 1.75. Sprinter-Block Charged Dash: 3P FOV Tension Zoom-In -> Pause Pinch -> Elastic Spring-Back
        const launch = this.player?.launchAbility;
        const isThirdPersonFov = (this.mode === 'THIRD_PERSON');
        if (launch && launch.isCharging) {
            const c = THREE.MathUtils.clamp(launch.chargeRatio || 0, 0, 1);
            const cEase = 1.0 - Math.pow(1.0 - c, 1.8);
            const maxZoom = isThirdPersonFov ? (launch.params?.chargeFovZoom3P ?? -14.5) : -3.2;
            const targetLaunchFov = maxZoom * (0.28 + 0.72 * cEase);
            this.setFovChannel('launchCharge', targetLaunchFov, 0.15);
        } else if (launch && launch.isSpringPausing) {
            const maxZoom = isThirdPersonFov ? ((launch.params?.chargeFovZoom3P ?? -14.5) - 3.5) : -4.2;
            this.setFovChannel('launchCharge', maxZoom, 0.42);
        } else if (this._fovChannels.launchCharge && this._fovChannels.launchCharge.target !== 0) {
            this.setFovChannel('launchCharge', 0, 0.24);
        }

        // Step elastic FOV spring-back overshoot (Zero-GC critically-damped impulse spring)
        const hFov = Math.min(Math.max(delta || 0, 0.0001), 0.05);
        if (this._launchFovSpring !== 0 || this._launchFovSpringVel !== 0) {
            const rFov = _stepCriticalSpring(this._launchFovSpring, this._launchFovSpringVel, 0.0, 9.5, hFov);
            this._launchFovSpring = THREE.MathUtils.clamp(rFov.x, -6.0, 14.0);
            this._launchFovSpringVel = rFov.v;
            if (Math.abs(this._launchFovSpring) < 0.01 && Math.abs(this._launchFovSpringVel) < 0.05) {
                this._launchFovSpring = 0.0;
                this._launchFovSpringVel = 0.0;
            }
        }

        // Advance sustained and transient FOV channels before combining the impulses.
        let totalFovOffset = 0;
        for (const key in this._fovChannels) {
            const ch = this._fovChannels[key];
            const chLerp = 1.0 - Math.pow(1.0 - ch.speed, timeScale);
            ch.current += (ch.target - ch.current) * chLerp;
            if (Math.abs(ch.target - ch.current) < 0.01) {
                ch.current = ch.target;
            }
            totalFovOffset += ch.current * ch.weight;
        }

        // Perspective-dependent base FOV
        if (typeof window !== 'undefined' && window.visualManager && window.visualManager.params && window.visualManager.params.fov) {
            this.baseFov = window.visualManager.params.fov;
        }
        const isThirdPerson = (this.mode === 'THIRD_PERSON');
        const activeBaseFov = isThirdPerson ? this.thirdPersonFov : this.baseFov;
        // One hit can arrive through the punch channel and CombatJuice.
        // Give the timed contact priority, including its outward rebound.
        const juiceFov = reduced ? 0 : juice?.fovOffset || 0;
        const bow = this.player?.weapons?.bow;
        const focus = bow?.focus || 0;
        // Keep peripheral space for a moving landing. Let the longer pull
        // bring the lens in, rather than zooming fully on each quick shot.
        const tension = bow?.rig?.tension ?? 1;
        const zoom = focus * (0.59 + 0.41 * THREE.MathUtils.smoothstep(tension, 0.08, 1))
            * (1 - 0.55 * (bow?.rig?.flight || 0) * (1 - 0.6 * tension));
        const strength = isThirdPerson ? Number(this.cinematicParams.enableDynamics)
            : fp.enableKinetics ? 0.62 * this._get1pComfortScale() : 0;
        this.response.frameAction(this.body.animator, bow, this.player?.actionCoordinator?.dodge,
            reduced || this.isTransitioning || this.motion.down ? 0 : strength);
        const punch = this._fovChannels.punch;
        const kick = punch.current * punch.weight;
        const overlap = THREE.MathUtils.smoothstep(Math.abs(juiceFov), 0, 2.5);
        const impulse = (this._launchFovSpring + kick * (1 - overlap) + juiceFov) * (reduced ? 0.25 : 1);
        // A release happens while aim is still fading. Do not multiply
        // the bow kick by (1 - focus), or the first frames disappear.
        const wind = chase && !reduced && !this.isTransitioning && !this.motion.down && this.response.windup.value > .001 ?
            this.response.windup.value * (1 - focus) : 0;
        const action = (this.response.actionFov + 1.45 * wind) * (1 - overlap);
        const targetFov = activeBaseFov + (totalFovOffset - kick) * (1 - focus)
            + softLimit(impulse * (1 - focus) + action, isThirdPerson ? 11 : 8)
            - Math.min(14, activeBaseFov * 0.17) * zoom;

        if (this._needSnap) {
            this.camera.fov = targetFov;
            this.camera.updateProjectionMatrix();
        } else {
            const fovLerp = juiceFov || action
                ? 1 - Math.exp(-32 * this.response.realDt)
                : 1.0 - Math.pow(1.0 - 0.20, timeScale);
            const error = targetFov - this.camera.fov;
            // Compare remaining error, not this frame's smaller fraction of it.
            if (Math.abs(error) > 0.005) {
                this.camera.fov += error * fovLerp;
                this.camera.updateProjectionMatrix();
            }
        }

        const motion = this.motion;
        motion.update(this.body, this.chestFocusOffsetY, THREE.MathUtils.clamp(delta, 0, 0.05));
        if (this.isTransitioning) {
            this._updateTransition(delta, camYaw, camPitch, collidables);
        } else if (this.mode === 'FIRST_PERSON') {
            this._updateFirstPerson(delta, camYaw, camPitch);
        } else {
            this._updateThirdPerson(delta, camYaw, camPitch, collidables);
        }
        if (focus > 0 && !this.isTransitioning && this.player._baseLookQuat) {
            this.camera.quaternion.slerp(this.player._baseLookQuat, THREE.MathUtils.smoothstep(focus, 0, 0.9));
        }
        motion.origin.copy(this.body.physics.position);
        motion.yaw = camYaw;
        motion.pitch = camPitch;
        motion.initialized = true;
    }

    /**
     * Staged perspective transition:
     * 1P -> 3P: Arm & sword lower out of view first, then camera smoothly pulls back into 3P orbit.
     * 3P -> 1P: Camera smoothly pushes forward toward face, then arm & sword draw up into On-Guard.
     * @private
     */
    _updateTransition(delta, camYaw, camPitch, collidables) {
        this.transitionTime += delta;
        const t = THREE.MathUtils.clamp(this.transitionTime / this.transitionDuration, 0, 1);
        this.transitionProgress = t;

        // 1. Calculate 1P face target
        this.body.skeleton.getFaceTransform(_fpsFacePos, _fpsFaceQuat);

        // 2. Calculate 3P target & clamped camera position
        const charPos = this.body.physics.position;
        _vTarget.set(charPos.x, charPos.y + this.chestFocusOffsetY + this.motion.focus.value, charPos.z);

        const dist = this.thirdPersonDistance;
        const shoulderOffset = this.thirdPersonShoulderOffset;
        const heightOffset = this.thirdPersonHeightOffset;

        const cosPitch = Math.cos(camPitch);
        const sinPitch = Math.sin(camPitch);
        const cosYaw = Math.cos(camYaw);
        const sinYaw = Math.sin(camYaw);

        const fwdX = -sinYaw * cosPitch;
        const fwdY = sinPitch;
        const fwdZ = -cosYaw * cosPitch;

        const rightX = cosYaw;
        const rightZ = -sinYaw;

        const idealX = _vTarget.x - fwdX * dist + rightX * shoulderOffset;
        const idealY = Math.max(charPos.y + 0.6, _vTarget.y - fwdY * dist + heightOffset - this.currentSprintDip * 0.35);
        const idealZ = _vTarget.z - fwdZ * dist + rightZ * shoulderOffset;
        _vCamIdeal.set(idealX, idealY, idealZ);
        if (this.cinematicParams.enableDynamics && this.cinematicParams.enableAdaptiveFraming) {
            this._frameRunner(charPos, sinYaw, cosYaw, sinPitch, cosPitch);
        }

        // Resolve occlusion along the actual blended boom, including a
        // mid-flight reversal, rather than testing only the endpoint.
        _fpsFacePos.y += this.motion.stepLift.value - this.currentSprintDip * 0.3;
        this.motion.transition(t, this.transitionTo === 'THIRD_PERSON', camYaw, camPitch,
            charPos, _fpsFacePos, _vCamIdeal, _vCamQuat, shoulderOffset);
        _vRayDir.subVectors(_vCamIdeal, _vTarget);
        const maxRayDist = _vRayDir.length();
        let actualDist = maxRayDist;
        if (maxRayDist > 0.001) {
            _vRayDir.normalize();
            const rapierWorld = this.body?.physics?.world;
            if (rapierWorld) {
                _rapierRay.origin.x = _vTarget.x;
                _rapierRay.origin.y = _vTarget.y;
                _rapierRay.origin.z = _vTarget.z;
                _rapierRay.dir.x = _vRayDir.x;
                _rapierRay.dir.y = _vRayDir.y;
                _rapierRay.dir.z = _vRayDir.z;

                const hit = rapierWorld.castRay(
                    _rapierRay,
                    maxRayDist,
                    true,
                    0,
                    CollisionGroups.GROUND_QUERY,
                    null,
                    this.body.physics.body
                );
                const hitToi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
                if (typeof hitToi === 'number' && hitToi < maxRayDist) {
                    actualDist = Math.min(maxRayDist, Math.max(this.thirdPersonMinDistance, hitToi - 0.25));
                }
            }
        }
        const distFraction = actualDist / (maxRayDist || 1.0);
        _vCamClamped.lerpVectors(_vTarget, _vCamIdeal, distFraction);

        this.camera.position.copy(_vCamClamped);
        this.camera.quaternion.copy(_vCamQuat);
        this.body.skeleton.setHeadMeshVisible(this.motion.distance > HEAD_VISIBLE_DISTANCE);
        this._updateLensAspect();

        // Finish transition
        if (t >= 1.0) {
            this.isTransitioning = false;
            this.mode = this.transitionTo;
            this.transitionProgress = 1.0;
            this._needSnap = false;
            if (this.mode === 'FIRST_PERSON') {
                _fpsFacePos.y += this.currentSprintDip * 0.3 - this.motion.stepLift.value;
                this._smoothedFacePos.copy(_fpsFacePos);
                this._smoothedLocalFacePos.subVectors(_fpsFacePos, charPos);
                this._facePosVel.set(0, 0, 0);
                this._hasFacePos = true;
            } else {
                this.currentThirdPersonDistance = actualDist;
                this._vTargetSmooth.copy(_vTarget);
                this._lastAnchor.copy(_vTarget);
                this._vTargetVel.set(0, 0, 0);
                this._vLeadSmooth.set(0, 0, 0);
                this._hasTargetSmooth = true;
                this._orbitYaw = camYaw;
                this._orbitPitch = camPitch;
                this._orbitYawVel = 0;
                this._orbitPitchVel = 0;
                this._lookYaw = camYaw;
                this._lookPitch = camPitch;
                this._lookYawVel = 0;
                this._lookPitchVel = 0;
                this._unwrappedCamYaw = camYaw;
                this._prevRawCamYaw = camYaw;
                this._prevRawCamPitch = camPitch;
                this._flickBlend = 0;
                this._hasFreeWindow = false;
                this._hasOrbitAngles = true;
                this._strafeYawOffset = 0;
                this._velPullOffset = 0;
                this._airHeightOffset = 0;
                this._isRecoveringFromWall = false;
            }
            try {
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('agy_camera_mode', this.mode);
                }
            } catch (_) {}
            this._applyModeVisuals();
            if (this.player.slashAbility && typeof this.player.slashAbility.onCameraModeChange === 'function') {
                this.player.slashAbility.onCameraModeChange(this.mode);
            }
        }
    }

    /**
     * First-Person Camera: Physically driven by head bone faceAnchor, stabilized
     * via critically damped VOR filter, with zero redundant pitch/nod rotation.
     * @private
     */
    _updateFirstPerson(delta, camYaw, camPitch) {
        // Query physical humanoid head bone face anchor transform
        this.body.skeleton.getFaceTransform(_fpsFacePos, _fpsFaceQuat);
        const charPos = this.body?.physics?.position || _zeroPos;
        _localFacePos.subVectors(_fpsFacePos, charPos);

        // Critically damped VOR stabilization filter:
        // Operates on the local head bone offset relative to character body base.
        // Guarantees ZERO macro-movement world lag (eliminates 30Hz sawtooth stutter on slopes)
        // while smoothing high-frequency skeletal/stepping micro-jitter (>15Hz) and preserving
        // low-frequency biomechanical gait cadence (1-2Hz) and zero-latency aiming.
        const animRef = this.body?.animator;
        const inCombatAttack = Boolean(animRef && animRef.tpAttackActive && animRef.tpAttackWeight > 0.01);

        const motion = this.motion;
        if (motion.rebased || (motion.falling && !this._wasFalling)) {
            this._smoothedLocalFacePos.subVectors(this._smoothedFacePos, charPos);
        }
        this._wasFalling = motion.falling;
        if (this._needSnap || !this._hasFacePos || this._smoothedLocalFacePos.distanceToSquared(_localFacePos) > 36) {
            this._smoothedLocalFacePos.copy(_localFacePos);
            this._smoothedFacePos.copy(_fpsFacePos);
            this._facePosVel.set(0, 0, 0);
            this._hasFacePos = true;
        } else {
            // Tighten VOR tracking during active full-body strikes so 3P head sway/dip/lunge reads 1:1 in 1P
            const baseOmega = this.stabilizationFrequency || 28.0;
            const omega = motion.down || this.player?.actionCoordinator?.dodge?.active ? 18 : inCombatAttack ? Math.max(baseOmega, 40) : baseOmega;
            const h = Math.min(delta, 0.05);
            const eh = Math.exp(-omega * h);
            const c1 = (1.0 + omega * h) * eh;
            const c2 = h * eh;
            const c3 = -(omega * omega * h) * eh;
            const c4 = (1.0 - omega * h) * eh;

            const dx = this._smoothedLocalFacePos.x - _localFacePos.x;
            const vx = this._facePosVel.x;
            this._smoothedLocalFacePos.x = _localFacePos.x + (dx * c1 + vx * c2);
            this._facePosVel.x = dx * c3 + vx * c4;

            const dy = this._smoothedLocalFacePos.y - _localFacePos.y;
            const vy = this._facePosVel.y;
            this._smoothedLocalFacePos.y = _localFacePos.y + (dy * c1 + vy * c2);
            this._facePosVel.y = dy * c3 + vy * c4;

            const dz = this._smoothedLocalFacePos.z - _localFacePos.z;
            const vz = this._facePosVel.z;
            this._smoothedLocalFacePos.z = _localFacePos.z + (dz * c1 + vz * c2);
            this._facePosVel.z = dz * c3 + vz * c4;

            this._smoothedFacePos.addVectors(charPos, this._smoothedLocalFacePos);
        }

        const h = Math.min(Math.max(delta || 0, 0), 0.05);
        const fp = this.fpKineticParams;
        const comfort = this._get1pComfortScale();
        const fpEnabled = Boolean(fp && fp.enableKinetics && comfort > 0.001);

        // Proportional 1P vertical landing cushion spring (pure Y translation, zero aim drift)
        if (this._fpLandDip !== 0 || this._fpLandDipVel !== 0) {
            const rLand = _stepCriticalSpring(this._fpLandDip, this._fpLandDipVel, 0.0, 12.5, h);
            this._fpLandDip = THREE.MathUtils.clamp(rLand.x, -0.38, 0.05);
            this._fpLandDipVel = rLand.v;
            if (Math.abs(this._fpLandDip) < 0.0005 && Math.abs(this._fpLandDipVel) < 0.002) {
                this._fpLandDip = 0.0;
                this._fpLandDipVel = 0.0;
            }
        }

        // Keep the close-up recoil on the render clock, independent of simulation speed.
        let fpClashOffX = 0.0;
        let fpClashOffY = 0.0;
        let fpClashOffZ = 0.0;
        let fpClashRoll = 0.0;
        if (this._fpClashKickBack !== 0 || this._fpClashKickBackVel !== 0) {
            const kickH = this.response.realDt;
            const rBack = _stepCriticalSpring(this._fpClashKickBack, this._fpClashKickBackVel, 0.0, 19.5, kickH);
            this._fpClashKickBack = THREE.MathUtils.clamp(rBack.x, -0.04, 0.20);
            this._fpClashKickBackVel = rBack.v;
            if (Math.abs(this._fpClashKickBack) < 0.0004 && Math.abs(this._fpClashKickBackVel) < 0.002) {
                this._fpClashKickBack = 0.0;
                this._fpClashKickBackVel = 0.0;
            }
        }
        if (this._fpClashShakeAmp > 0.0004) {
            const clashH = this.response.realDt;
            this._fpClashShakePhase += clashH * 64.0; // A single readable recoil even at 30 Hz.
            this._fpClashShakeAmp *= Math.exp(-16.5 * clashH);
            const a = this._fpClashShakeAmp * comfort;
            const cosY = Math.cos(camYaw);
            const sinY = Math.sin(camYaw);
            const jitterR = Math.sin(this._fpClashShakePhase) * a * 0.78 * this._fpClashShakeDir;
            const jitterU = Math.cos(this._fpClashShakePhase * 1.31) * a * 0.62;
            fpClashOffX += cosY * jitterR;
            fpClashOffZ += -sinY * jitterR;
            fpClashOffY += jitterU;
            // Intense directional Z-roll shock that damps immediately with the shudder
            fpClashRoll = Math.sin(this._fpClashShakePhase * 0.88) * a * 0.72 * this._fpClashShakeDir;
            if (this._fpClashShakeAmp < 0.0004) this._fpClashShakeAmp = 0.0;
        }
        if (Math.abs(this._fpClashKickBack) > 0.0004) {
            const cosP = Math.cos(camPitch);
            const sinP = Math.sin(camPitch);
            const cosY = Math.cos(camYaw);
            const sinY = Math.sin(camYaw);
            // Push along camera-back (+Z in camera local space = sinY*cosP, -sinP, cosY*cosP)
            fpClashOffX += sinY * cosP * this._fpClashKickBack;
            fpClashOffY += -sinP * this._fpClashKickBack * 0.45;
            fpClashOffZ += cosY * cosP * this._fpClashKickBack;
        }

        this.camera.position.copy(this._smoothedFacePos);
        const clashWeight = 1 - THREE.MathUtils.smoothstep(this.player?.weapons?.bow?.focus || 0, 0, 0.9);
        this.camera.position.x += fpClashOffX * clashWeight;
        this.camera.position.y += motion.stepLift.value - this.currentSprintDip * 0.3 +
            (fpEnabled ? this._fpLandDip : 0.0) + fpClashOffY * clashWeight;
        this.camera.position.z += fpClashOffZ * clashWeight;
        this._needSnap = false;

        if (motion.down) {
            const rise = animRef?.getUp;
            motion.fallView(_fpsFaceQuat, camYaw, rise?.active ? rise.progress : 0, fpEnabled ? comfort : 0, h);
            const pitch = THREE.MathUtils.clamp(camPitch + motion.nod.value, -1.55, 1.55);
            this.currentCameraRoll = motion.bank.value;
            this.camera.quaternion.setFromEuler(_fpsEuler.set(pitch, camYaw, motion.bank.value, 'YXZ'));
            this._impactShakeAmp *= Math.exp(-15 * h);
            this.currentFirstPersonRoll = 0.0;
            this._fpRollVel = 0.0;
            this._fpRollKick = 0.0;
            this._fpRollKickVel = 0.0;
            this._fpHasPrevVel = false;
            this._fpHasPrevCamYaw = false;
            this._fpCombatPitch = 0.0;
            this._fpCombatPitchVel = 0.0;
            this._fpCombatYaw = 0.0;
            this._fpCombatYawVel = 0.0;
            this._fpCombatRoll = 0.0;
            this._fpCombatRollVel = 0.0;
        } else {
            const phys = this.body?.physics;
            const anim = this.body?.animator;
            const k = (anim && typeof anim.getKineticAngles === 'function')
                ? anim.getKineticAngles()
                : null;
            const baseRoll = k ? (k.roll || 0) : 0;

            let targetRoll = baseRoll * comfort;

            if (fpEnabled && phys) {
                // The horizon follows only a small part of the torso roll.
                targetRoll -= (anim?.postureWobbleRoll || 0) * 0.065 * comfort;
                const isGrounded = (phys.grounded !== undefined)
                    ? !!phys.grounded
                    : (phys.isGrounded !== undefined ? !!phys.isGrounded : true);
                const airW = Math.max(isGrounded ? 0.0 : 1.0, anim ? THREE.MathUtils.clamp(anim.airTime || 0, 0.0, 1.0) : 0.0);

                // Camera right basis in world XZ
                const cosY = Math.cos(camYaw);
                const sinY = Math.sin(camYaw);
                const rightX = cosY;
                const rightZ = -sinY;

                const vel = phys.velocity;
                const vx = vel ? (vel.x || 0) : 0;
                const vz = vel ? (vel.z || 0) : 0;
                const latVel = vx * rightX + vz * rightZ;

                // Track camera-relative lateral acceleration for instant mid-air direction-change whip tilt
                if (!this._fpHasPrevVel) {
                    this._fpPrevVelX = vx;
                    this._fpPrevVelZ = vz;
                    this._fpLatAccel = 0.0;
                    this._fpHasPrevVel = true;
                } else if (h > 0.0005) {
                    const dvx = vx - this._fpPrevVelX;
                    const dvz = vz - this._fpPrevVelZ;
                    const instLatAcc = THREE.MathUtils.clamp((dvx * rightX + dvz * rightZ) / Math.max(0.008, h), -55.0, 55.0);
                    this._fpLatAccel += (instLatAcc - this._fpLatAccel) * (1.0 - Math.exp(-16.0 * h));
                    this._fpPrevVelX = vx;
                    this._fpPrevVelZ = vz;
                }

                // Track smooth camera mouse yaw rate for mid-air turn banking
                if (!this._fpHasPrevCamYaw) {
                    this._fpPrevCamYaw = camYaw;
                    this._fpYawRate = 0.0;
                    this._fpHasPrevCamYaw = true;
                } else if (h > 0.0005) {
                    const dYaw = _wrapAngle(camYaw - this._fpPrevCamYaw);
                    const instYawRate = THREE.MathUtils.clamp(dYaw / Math.max(0.008, h), -14.0, 14.0);
                    this._fpYawRate += (instYawRate - this._fpYawRate) * (1.0 - Math.exp(-14.0 * h));
                    this._fpPrevCamYaw = camYaw;
                }

                // Auto-detect discrete wall-kick action pose onset for snappy wall push-off roll kick
                if (anim && typeof anim.actionPoseSeq === 'number' && anim.actionPoseSeq !== this._fpLastActionSeq) {
                    this._fpLastActionSeq = anim.actionPoseSeq;
                    if (anim.actionPoseType === 'wall_kick') {
                        this.triggerFirstPersonTiltKick(anim.actionPoseSide || 1, anim.actionPoseIntensity || 1.0);
                    }
                }

                // A. Mid-air direction-change whip, lateral drift, 3D skeleton air-slide coupling & mid-air turn bank
                if (airW > 0.01) {
                    const airBankScale = (fp.airBankIntensity ?? 1.0) * airW * comfort;
                    const driftRoll = -THREE.MathUtils.clamp(latVel / 18.0, -1.0, 1.0) * THREE.MathUtils.degToRad(4.8) * airBankScale;
                    const whipRoll = -THREE.MathUtils.clamp(this._fpLatAccel / 32.0, -1.0, 1.0) * THREE.MathUtils.degToRad(3.4) * airBankScale;
                    // Coupling a subtle harmonic fraction of 3D skeleton's currentTrajBank (negated from +Z body basis into -Z camera basis)
                    const bodyAirBank = (anim && typeof anim.currentTrajBank === 'number')
                        ? (-anim.currentTrajBank * 0.14 * airBankScale)
                        : 0.0;
                    const turnRoll = THREE.MathUtils.clamp(this._fpYawRate / 6.0, -1.0, 1.0) * THREE.MathUtils.degToRad(3.2) * (fp.airTurnBank ?? 0.65) * airW * comfort;
                    targetRoll += driftRoll + whipRoll + bodyAirBank + turnRoll;
                }

                // B. Ground power-slide horizon lean (cleanly levels to 0 on sprint-cancel)
                const slideW = anim
                    ? THREE.MathUtils.clamp(anim.powerSlideWeight || 0, 0.0, 1.0)
                    : (phys.isSliding ? 1.0 : 0.0);
                if (slideW > 0.01 && isGrounded) {
                    const slideSide = (anim && anim.activeSlideSide) ? anim.activeSlideSide : 1;
                    targetRoll += -slideSide * THREE.MathUtils.degToRad(fp.slideTiltAngle ?? 6.0) * slideW * comfort;
                }
            } else {
                this._fpLatAccel = 0.0;
                this._fpYawRate = 0.0;
                this._fpHasPrevVel = false;
                this._fpHasPrevCamYaw = false;
            }

            // Step critically-damped wall-kick / impact roll impulse spring
            if (this._fpRollKick !== 0 || this._fpRollKickVel !== 0) {
                const rKick = _stepCriticalSpring(this._fpRollKick, this._fpRollKickVel, 0.0, 13.0, h);
                this._fpRollKick = rKick.x;
                this._fpRollKickVel = rKick.v;
                if (Math.abs(this._fpRollKick) < 0.0002 && Math.abs(this._fpRollKickVel) < 0.001) {
                    this._fpRollKick = 0.0;
                    this._fpRollKickVel = 0.0;
                }
            }

            // Directional 1P impact Z-roll on the presentation clock (
            // zero pitch/yaw aim drift, respects 1P comfort scale).
            let fpImpactRoll = 0.0;
            if (this._impactShakeAmp > 0.0005) {
                const shakeH = this.response.impactDt;
                this._impactShakePhase += shakeH * 46.0;
                this._impactShakeAmp *= Math.exp(-15.0 * shakeH);
                fpImpactRoll = Math.cos(this._impactShakePhase) * this._impactShakeAmp * 0.45 * this._impactShakeDir * comfort;
                if (this._impactShakeAmp < 0.0005) this._impactShakeAmp = 0.0;
            }
            if (this._impactZoomOffset !== 0 || this._impactZoomVel !== 0) {
                this._impactZoomOffset = 0.0;
                this._impactZoomVel = 0.0;
            }

            const maxTiltRad = THREE.MathUtils.degToRad(Math.max(0.0, fp ? (fp.maxTiltAngle ?? 9.5) : 9.5));
            const clashRollCap = Math.max(maxTiltRad, THREE.MathUtils.degToRad(12.5));
            const clampedTarget = fpEnabled
                ? THREE.MathUtils.clamp(targetRoll + this._fpRollKick, -maxTiltRad, maxTiltRad)
                : THREE.MathUtils.clamp(baseRoll * comfort, -maxTiltRad, maxTiltRad);

            if (h > 0.0005) {
                const rRoll = _stepCriticalSpring(this.currentFirstPersonRoll, this._fpRollVel, clampedTarget, 13.5, h);
                this.currentFirstPersonRoll = THREE.MathUtils.clamp(rRoll.x, -maxTiltRad, maxTiltRad);
                this._fpRollVel = rRoll.v;
                if (Math.abs(this.currentFirstPersonRoll) < 0.0001 && Math.abs(clampedTarget) < 0.0001 && Math.abs(this._fpRollVel) < 0.001) {
                    this.currentFirstPersonRoll = 0.0;
                    this._fpRollVel = 0.0;
                }
            } else {
                this.currentFirstPersonRoll = clampedTarget;
                this._fpRollVel = 0.0;
            }

            const appliedFpRoll = softLimit(this.currentFirstPersonRoll + fpImpactRoll + fpClashRoll + this.response.actionRoll, clashRollCap);

            // Aim-Safe Visual 1P Combat Head Coupling (matches 3P head pitch nod, yaw follow-through & Z-roll tilt)
            // Mouse camYaw/camPitch stay 100% authoritative via _baseLookQuat — zero crosshair aim drift!
            const combatHead = (anim && typeof anim.getCombatHeadAngles === 'function')
                ? anim.getCombatHeadAngles()
                : null;
            const combatComfort = (comfort <= 0.001) ? 0.0 : (0.72 + 0.28 * comfort);
            const combatScale = (fp && fp.enableKinetics && combatComfort > 0.001)
                ? Math.max(0.0, fp.combatHeadCoupling ?? 0.90) * combatComfort
                : 0.0;
            const maxCPitch = THREE.MathUtils.degToRad(Math.max(0.0, fp ? (fp.combatMaxPitchDeg ?? 13.5) : 13.5));
            const maxCYaw = THREE.MathUtils.degToRad(Math.max(0.0, fp ? (fp.combatMaxYawDeg ?? 9.5) : 9.5));
            const maxCRoll = THREE.MathUtils.degToRad(Math.max(0.0, fp ? (fp.combatMaxRollDeg ?? 11.0) : 11.0));

            let tgtCPitch = 0.0;
            let tgtCYaw = 0.0;
            let tgtCRoll = 0.0;
            if (combatScale > 0.001 && combatHead && combatHead.weight > 0.001) {
                tgtCPitch = THREE.MathUtils.clamp(combatHead.pitch * combatScale, -maxCPitch, maxCPitch);
                tgtCYaw = THREE.MathUtils.clamp(combatHead.yaw * combatScale, -maxCYaw, maxCYaw);
                tgtCRoll = THREE.MathUtils.clamp(combatHead.roll * combatScale, -maxCRoll, maxCRoll);
            }

            const hasCombatSpring = (
                tgtCPitch !== 0.0 || tgtCYaw !== 0.0 || tgtCRoll !== 0.0 ||
                this._fpCombatPitch !== 0.0 || this._fpCombatPitchVel !== 0.0 ||
                this._fpCombatYaw !== 0.0 || this._fpCombatYawVel !== 0.0 ||
                this._fpCombatRoll !== 0.0 || this._fpCombatRollVel !== 0.0
            );
            if (hasCombatSpring) {
                if (h > 0.0005) {
                    const cOmega = inCombatAttack ? 21.0 : 14.5;
                    let rC = _stepCriticalSpring(this._fpCombatPitch, this._fpCombatPitchVel, tgtCPitch, cOmega, h);
                    this._fpCombatPitch = THREE.MathUtils.clamp(rC.x, -maxCPitch, maxCPitch);
                    this._fpCombatPitchVel = rC.v;

                    rC = _stepCriticalSpring(this._fpCombatYaw, this._fpCombatYawVel, tgtCYaw, cOmega, h);
                    this._fpCombatYaw = THREE.MathUtils.clamp(rC.x, -maxCYaw, maxCYaw);
                    this._fpCombatYawVel = rC.v;

                    rC = _stepCriticalSpring(this._fpCombatRoll, this._fpCombatRollVel, tgtCRoll, cOmega, h);
                    this._fpCombatRoll = THREE.MathUtils.clamp(rC.x, -maxCRoll, maxCRoll);
                    this._fpCombatRollVel = rC.v;

                    if (
                        tgtCPitch === 0.0 && tgtCYaw === 0.0 && tgtCRoll === 0.0 &&
                        Math.abs(this._fpCombatPitch) < 0.0002 && Math.abs(this._fpCombatPitchVel) < 0.001 &&
                        Math.abs(this._fpCombatYaw) < 0.0002 && Math.abs(this._fpCombatYawVel) < 0.001 &&
                        Math.abs(this._fpCombatRoll) < 0.0002 && Math.abs(this._fpCombatRollVel) < 0.001
                    ) {
                        this._fpCombatPitch = 0.0; this._fpCombatPitchVel = 0.0;
                        this._fpCombatYaw = 0.0; this._fpCombatYawVel = 0.0;
                        this._fpCombatRoll = 0.0; this._fpCombatRollVel = 0.0;
                    }
                } else {
                    this._fpCombatPitch = tgtCPitch; this._fpCombatPitchVel = 0.0;
                    this._fpCombatYaw = tgtCYaw; this._fpCombatYawVel = 0.0;
                    this._fpCombatRoll = tgtCRoll; this._fpCombatRollVel = 0.0;
                }
            }

            const combatRollCap = Math.max(clashRollCap, maxTiltRad + maxCRoll * 0.65);
            const finalFpPitch = THREE.MathUtils.clamp(camPitch + this._fpCombatPitch, -Math.PI * 0.495, Math.PI * 0.495);
            const finalFpYaw = camYaw + this._fpCombatYaw;
            const finalFpRoll = THREE.MathUtils.clamp(appliedFpRoll + this._fpCombatRoll, -combatRollCap, combatRollCap);
            this.currentCameraRoll = finalFpRoll;

            // Visual camera orientation: mouse camPitch & camYaw remain 100% aim-locked via _baseLookQuat!
            _fpsEuler.set(finalFpPitch, finalFpYaw, finalFpRoll, 'YXZ');
            this.camera.quaternion.setFromEuler(_fpsEuler);
        }
    }

    /**
     * Third-Person Dynamic Action Cam: Over-the-shoulder chase cam with critically-damped
     * elastic chase spring (separate horizontal & vertical weight), lagged spherical orbit arm,
     * direct aim, speed-driven pull-back, strafe lead and swing framing,
     * aerodynamic + turn-rate banking roll, and terrain/wall occlusion raycast clamping.
     * Strictly isolated to THIRD_PERSON (FIRST_PERSON path is completely untouched).
     * @private
     */
    _updateThirdPerson(delta, camYaw, camPitch, collidables) {
        const phys = this.body.physics;
        const charPos = phys.position;
        const vel = phys.velocity;
        const cp = this.cinematicParams;
        const h = Math.min(Math.max(delta || 0, 0), 0.05);
        const useDynamics = Boolean(cp.enableDynamics);
        const response = this.response;
        const automaticDt = h * response.rate;
        const reduced = this._reducedMotion;
        let whip = false;
        response.manualHold = Math.max(0, response.manualHold - h);

        // Raw aim right/forward basis (used for velocity decomposition & slope probing)
        const rawCosYaw = Math.cos(camYaw);
        const rawSinYaw = Math.sin(camYaw);
        const rawFwdX = -rawSinYaw;
        const rawFwdZ = -rawCosYaw;
        const rawRightX = rawCosYaw;
        const rawRightZ = -rawSinYaw;

        const velX = vel ? (vel.x || 0) : 0;
        const velY = vel ? (vel.y || 0) : 0;
        const velZ = vel ? (vel.z || 0) : 0;
        const latVel = velX * rawRightX + velZ * rawRightZ;
        const fwdVel = velX * rawFwdX + velZ * rawFwdZ;
        const horizSpeed = Math.hypot(velX, velZ);
        const speed3D = Math.hypot(velX, velY, velZ);

        // The faster look spring measures a turn for banking and flick
        // detection. The orbit spring carries the shoulder through the arc.
        const maxPitch = Math.PI * 0.5 - 0.05;
        const clampedCamPitch = THREE.MathUtils.clamp(camPitch, -maxPitch, maxPitch);

        if (this._needSnap || !this._hasOrbitAngles || !useDynamics) {
            this._prevRawCamYaw = camYaw;
            this._prevRawCamPitch = clampedCamPitch;
            this._unwrappedCamYaw = camYaw;
            this._flickBlend = 0;
            this._orbitYaw = camYaw;
            this._orbitPitch = clampedCamPitch;
            this._orbitYawVel = 0;
            this._orbitPitchVel = 0;
            this._lookYaw = camYaw;
            this._lookPitch = clampedCamPitch;
            this._lookYawVel = 0;
            this._lookPitchVel = 0;
            this._strafeYawOffset = 0;
            this._cinematicOrbitYaw = 0;
            this._cinematicOrbitYawVel = 0;
            this._cinematicRoll = 0;
            this._cinematicRollVel = 0;
            this._hasOrbitAngles = true;
        } else {
            // Continuous unwrapped mouse yaw: guarantees fast 180°-360°+ whips NEVER cross a ±PI
            // shortest-arc branch cut or flip/reverse mid-turn!
            const rawDeltaYaw = _wrapAngle(camYaw - this._prevRawCamYaw);
            const rawDeltaPitch = clampedCamPitch - this._prevRawCamPitch;
            this._prevRawCamYaw = camYaw;
            this._prevRawCamPitch = clampedCamPitch;
            this._unwrappedCamYaw += rawDeltaYaw;

            // Periodic 2*PI recentering keeps unbounded unwrapped angles high-precision forever (zero visual jump)
            const TWO_PI = Math.PI * 2.0;
            if (Math.abs(this._unwrappedCamYaw) > 50.0) {
                const shift = Math.round(this._unwrappedCamYaw / TWO_PI) * TWO_PI;
                this._unwrappedCamYaw -= shift;
                this._lookYaw -= shift;
                this._orbitYaw -= shift;
            }

            // Velocity-Adaptive Dual-Speed Flick Blend:
            // - Slow/normal panning keeps silky cinematic inertia (lookYawFreq=15.5, orbitYawFreq=9.0)
            // - Fast mouse flicks ramp smoothly into crisp snap stiffness (56 / 28 rad/s) until caught up!
            const invH = 1.0 / Math.max(0.004, h);
            const rawAngSpeed = Math.hypot(rawDeltaYaw * invH, rawDeltaPitch * invH);
            // Let a fast pan shed automatic framing through its springs.
            // A single large change of view must clear the old shot immediately.
            whip = Math.hypot(rawDeltaYaw, rawDeltaPitch) > .95;
            if (rawAngSpeed >= (cp.flickFullSpeed ?? 14)) response.manualHold = .18;
            const flickLow = cp.flickThreshold ?? 4.5;
            const flickSpan = Math.max(1.0, (cp.flickFullSpeed ?? 14.0) - flickLow);
            const rawFlickT = THREE.MathUtils.clamp((rawAngSpeed - flickLow) / flickSpan, 0.0, 1.0);
            const yawLagMag = Math.abs(this._unwrappedCamYaw - this._lookYaw);
            const lagUrgency = THREE.MathUtils.clamp((yawLagMag - 0.28) / 0.85, 0.0, 1.0);
            const targetFlick = response.manualHold > 0 ? 1 : Math.max(rawFlickT, lagUrgency);
            const flickRate = targetFlick > this._flickBlend ? 36.0 : 12.0;
            this._flickBlend += (targetFlick - this._flickBlend) * (1.0 - Math.exp(-flickRate * h));
            if (this._flickBlend < 0.002 && targetFlick === 0) this._flickBlend = 0;

            // Instant reversal braking: if mouse snaps opposite to stale spring momentum, shed old momentum
            // so left-right combat flick jukes never feel mushy or confused
            const remainingYaw = this._unwrappedCamYaw - this._lookYaw;
            if (rawDeltaYaw * this._lookYawVel < -0.02 && remainingYaw * this._lookYawVel < 0) {
                this._lookYawVel *= 0.25;
                this._orbitYawVel *= 0.30;
            }

            const effLookYawFreq = THREE.MathUtils.lerp(cp.lookYawFreq, cp.flickLookYawFreq ?? 56.0, this._flickBlend);
            const effLookPitchFreq = THREE.MathUtils.lerp(cp.lookPitchFreq, Math.max(cp.lookPitchFreq, 46.0), this._flickBlend);
            const effOrbitYawFreq = THREE.MathUtils.lerp(cp.orbitYawFreq, cp.flickOrbitYawFreq ?? 28.0, this._flickBlend);
            const effOrbitPitchFreq = THREE.MathUtils.lerp(cp.orbitPitchFreq, Math.max(cp.orbitPitchFreq, 28.0), this._flickBlend);

            // Filter the turn estimate on continuous unwrapped yaw.
            const lookYRes = _stepCriticalSpring(this._lookYaw, this._lookYawVel, this._unwrappedCamYaw, effLookYawFreq, h);
            this._lookYaw = lookYRes.x;
            this._lookYawVel = lookYRes.v;

            const lookPRes = _stepCriticalSpring(this._lookPitch, this._lookPitchVel, clampedCamPitch, effLookPitchFreq, h);
            this._lookPitch = THREE.MathUtils.clamp(lookPRes.x, -maxPitch, maxPitch);
            this._lookPitchVel = lookPRes.v;

            // Smooth orbital boom arm (trails cinematically on slow pans, whips tightly on fast flicks)
            const orbitYRes = _stepCriticalSpring(this._orbitYaw, this._orbitYawVel, this._unwrappedCamYaw, effOrbitYawFreq, h);
            this._orbitYaw = orbitYRes.x;
            this._orbitYawVel = orbitYRes.v;

            const orbitPRes = _stepCriticalSpring(this._orbitPitch, this._orbitPitchVel, clampedCamPitch, effOrbitPitchFreq, h);
            this._orbitPitch = THREE.MathUtils.clamp(orbitPRes.x, -maxPitch, maxPitch);
            this._orbitPitchVel = orbitPRes.v;

            // Keep boom-to-lens divergence within a dynamic cone (tightens during fast flicks)
            // and sync boom velocity on clamp so stopping/reversing never fights stale momentum
            const maxYawCone = THREE.MathUtils.lerp(0.34, 0.22, this._flickBlend);
            const yawDiff = this._lookYaw - this._orbitYaw;
            if (Math.abs(yawDiff) > maxYawCone) {
                const sgn = Math.sign(yawDiff);
                this._orbitYaw = this._lookYaw - sgn * maxYawCone;
                if ((this._lookYawVel - this._orbitYawVel) * sgn > 0) {
                    this._orbitYawVel = this._lookYawVel;
                }
            }
            const maxPitchCone = THREE.MathUtils.lerp(0.22, 0.16, this._flickBlend);
            const pitchDiff = this._lookPitch - this._orbitPitch;
            if (Math.abs(pitchDiff) > maxPitchCone) {
                const sgn = Math.sign(pitchDiff);
                this._orbitPitch = THREE.MathUtils.clamp(
                    this._lookPitch - sgn * maxPitchCone,
                    -maxPitch,
                    maxPitch
                );
                if ((this._lookPitchVel - this._orbitPitchVel) * sgn > 0) {
                    this._orbitPitchVel = this._lookPitchVel;
                }
            }

            // Dynamic Strafe Orbit Swing: when strafing left/right without moving the mouse,
            // gently swing the boom arm into the strafe direction for kinetic curve feel
            const strafeSwingRad = THREE.MathUtils.degToRad(cp.strafeOrbitSwing || 0);
            const targetStrafeYaw = THREE.MathUtils.clamp(latVel / 10.0, -1.0, 1.0) * strafeSwingRad;
            const strafeYawLerp = 1.0 - Math.exp(-5.0 * h);
            this._strafeYawOffset += (targetStrafeYaw - this._strafeYawOffset) * strafeYawLerp;
        }

        // Cinematic 3P action orbit side-carve & horizon Dutch roll springs (Hard-Stop / Ground-Grip / Break-Fall Roll)
        if (!this._needSnap && (this._cinematicOrbitYaw !== 0 || this._cinematicOrbitYawVel !== 0)) {
            const rCO = _stepCriticalSpring(this._cinematicOrbitYaw, THREE.MathUtils.clamp(this._cinematicOrbitYawVel, -7, 7), 0.0, 5.4, automaticDt);
            this._cinematicOrbitYaw = THREE.MathUtils.clamp(rCO.x, -0.42, 0.42);
            this._cinematicOrbitYawVel = rCO.v;
            if (Math.abs(this._cinematicOrbitYaw) < 0.0004 && Math.abs(this._cinematicOrbitYawVel) < 0.002) {
                this._cinematicOrbitYaw = 0.0;
                this._cinematicOrbitYawVel = 0.0;
            }
        }
        if (!this._needSnap && (this._cinematicRoll !== 0 || this._cinematicRollVel !== 0)) {
            const rCR = _stepCriticalSpring(this._cinematicRoll, THREE.MathUtils.clamp(this._cinematicRollVel, -2.3, 2.3), 0.0, 6.8, automaticDt);
            this._cinematicRoll = THREE.MathUtils.clamp(rCR.x, -0.12, 0.12);
            this._cinematicRollVel = rCR.v;
            if (Math.abs(this._cinematicRoll) < 0.0002 && Math.abs(this._cinematicRollVel) < 0.001) {
                this._cinematicRoll = 0.0;
                this._cinematicRollVel = 0.0;
            }
        }

        // Keep the springs warm for release, but move the shoulder and lens
        // together on a drawn bow. A fast turn should not need a second correction.
        const bowFocus = this.player?.weapons?.bow?.focus || 0;
        const aimLock = THREE.MathUtils.smoothstep(bowFocus, 0, 0.9);
        const step = this.player?.actionCoordinator?.dodge;
        const anim = this.body.animator;
        const scythe = this.player?.weapons?.scythe;
        const reap = scythe?.move && !scythe.obstructed && !scythe.airborneBlade;
        const slash = this.player?.slashAbility;
        const striking = anim?.tpAttackActive || anim?.unarmed?.move || reap ||
            this.player?.weapons?.bow?.move || slash?.swordHeld || slash?._strokeActive;
        const fighting = striking || step?.active || slash?.isGuarding;
        const heavy = reap || step?.active || (anim?.tpAttackActive && anim.tpAttackIsHeavy) || anim?.unarmed?.move?.launch;
        const sprint = _sprintWeight(phys);
        const active = useDynamics && !this._needSnap && !this.motion.down && !reduced && !whip;
        const strength = active ? (1 - aimLock) * (1 - this._flickBlend) : 0;
        const adaptive = active && cp.enableAdaptiveFraming;
        this._frameDuel(h, rawSinYaw, rawCosYaw, adaptive, aimLock, fighting);
        const duel = this._duelWeight * (1 - aimLock);
        const duelYaw = this._duelYaw * (1 - aimLock);
        response.track(phys, this.motion, step, this._duelOpponent, duel, rawSinYaw, rawCosYaw,
            adaptive ? strength : 0, h);
        const free = adaptive && cp.enableFreeWindow ? strength : 0;
        const slide = response.slide * free * Math.min(1, cp.freeWindowWidth / 1.85);
        const sweep = adaptive ? response.sweep.value * strength : 0;
        const pitchArc = response.elevation.value * strength *
            (1 - THREE.MathUtils.smoothstep(Math.abs(clampedCamPitch), .45, 1.12));
        response.pace(horizSpeed, sprint, duel, fighting, heavy, aimLock, reduced, h);
        response.follow(this.body, step, camYaw, rawSinYaw, rawCosYaw, strength, h, scythe);
        const effect = (reduced ? 0.18 : 1) * (1 - aimLock);
        const orbitCue = softLimit(this._cinematicOrbitYaw + sweep * .088, .18) *
            effect * (1 - .43 * duel) * (whip ? 0 : 1 - this._flickBlend);
        // A quick look steers immediately. Keep the shoulder's curved
        // path within the visible cone as the orbit catches up.
        const orbitLag = softLimit(this._orbitYaw - this._unwrappedCamYaw, .20);
        const effectiveOrbitYaw = this._unwrappedCamYaw +
            (orbitLag + this._strafeYawOffset * (1 - .85 * duel) + orbitCue + duelYaw) * (1 - aimLock);
        const effectiveOrbitPitch = clampedCamPitch + pitchArc + softLimit(this._orbitPitch - clampedCamPitch, .12) * (1 - aimLock);

        // Orbit arm basis vectors (determine where camera sits on the sphere around the character)
        const cosOrbitPitch = Math.cos(effectiveOrbitPitch);
        const sinOrbitPitch = Math.sin(effectiveOrbitPitch);
        const cosOrbitYaw = Math.cos(effectiveOrbitYaw);
        const sinOrbitYaw = Math.sin(effectiveOrbitYaw);

        const fwdX = -sinOrbitYaw * cosOrbitPitch;
        const fwdY = sinOrbitPitch;
        const fwdZ = -cosOrbitYaw * cosOrbitPitch;

        const rightX = cosOrbitYaw;
        const rightZ = -sinOrbitYaw;

        // 2. Slope Look-Ahead Bias (supports both CharacterPhysics.grounded and test mock isGrounded)
        let targetSlopeBias = 0.0;
        if (cp.enableSlopeBias && phys) {
            const gn = phys.groundNormal;
            if ((phys.grounded || phys.isGrounded) && gn && Math.abs(gn.y) > 0.15) {
                const slopeGrad = -(rawFwdX * gn.x + rawFwdZ * gn.z) / gn.y;
                if (slopeGrad > 0.12) {
                    targetSlopeBias = Math.min(0.40, (slopeGrad - 0.12) * 0.5);
                } else if (slopeGrad < -0.12) {
                    targetSlopeBias = Math.max(-0.35, (slopeGrad + 0.12) * 0.4);
                }
            }
        }
        const slopeLerp = 1.0 - Math.exp(-6.0 * h);
        this._slopePitchBias += (targetSlopeBias - this._slopePitchBias) * slopeLerp;

        // True character chest world position (used as raycast origin so player is never occluded)
        _vTarget.set(charPos.x, charPos.y + this.chestFocusOffsetY + this.motion.focus.value + this._slopePitchBias, charPos.z);

        // 2.5. Armored Core-Inspired Free-Window Deadzone & Delay Follow (Additive 3P Framing Layer)
        // Allows the player to move freely across the viewport inside a soft elliptical window
        // before the camera smoothly delay-follows, then gracefully re-centers after a brief hold beat.
        const useFreeWindow = Boolean(useDynamics && cp.enableFreeWindow);
        if (this._needSnap || !this._hasFreeWindow || !useFreeWindow || this._freeWindowAnchor.distanceToSquared(_vTarget) > 400.0) {
            this._freeWindowAnchor.copy(_vTarget);
            this._hasFreeWindow = true;
            this._freeIdleTimer = 0.0;
            this._freeWindowOffsetX = 0.0;
            this._freeWindowOffsetY = 0.0;
            this._freeWindowOffsetZ = 0.0;
        } else {
            _vWindowDelta.subVectors(_vTarget, this._freeWindowAnchor);
            const horizFwdX = -sinOrbitYaw;
            const horizFwdZ = -cosOrbitYaw;

            const offX = _vWindowDelta.x * rightX + _vWindowDelta.z * rightZ;
            const offZ = _vWindowDelta.x * horizFwdX + _vWindowDelta.z * horizFwdZ;
            const offY = _vWindowDelta.y;

            const rx = Math.max(0.05, cp.freeWindowWidth ?? 1.85);
            const rz = Math.max(0.05, cp.freeWindowDepth ?? 1.50);
            const ry = Math.max(0.05, cp.freeWindowHeight ?? 1.15);

            const isMovingNow = horizSpeed > 0.45 || Math.abs(velY) > 1.2;
            const isTurningMouse = Math.abs(this._lookYawVel) > 0.35 || Math.abs(this._lookPitchVel) > 0.35;

            // A. Horizontal elliptical deadzone edge engagement + delay follow
            const nx = offX / rx;
            const nz = offZ / rz;
            const radH = Math.hypot(nx, nz);
            if (radH > 1.0) {
                const pullFrac = (radH - 1.0) / radH;
                const baseFollow = cp.freeWindowFollowRate ?? 5.5;
                // Scales smoothly upward during high-speed sprints/AirBorne dashes so bursts stay well framed
                const effFollow = baseFollow + Math.min(9.0, Math.max(0.0, horizSpeed - 12.0) * 0.18);
                const followLerp = 1.0 - Math.exp(-effFollow * h);
                const pullX = (offX * pullFrac) * followLerp;
                const pullZ = (offZ * pullFrac) * followLerp;
                this._freeWindowAnchor.x += rightX * pullX + horizFwdX * pullZ;
                this._freeWindowAnchor.z += rightZ * pullX + horizFwdZ * pullZ;

                // Soft safety leash so extreme 80+ m/s bursts never escape the viewport frame
                const remDx = _vTarget.x - this._freeWindowAnchor.x;
                const remDz = _vTarget.z - this._freeWindowAnchor.z;
                const remX = remDx * rightX + remDz * rightZ;
                const remZ = remDx * horizFwdX + remDz * horizFwdZ;
                const remRad = Math.hypot(remX / rx, remZ / rz);
                const maxLeashRad = 1.55;
                if (remRad > maxLeashRad) {
                    const clampFrac = (remRad - maxLeashRad) / remRad;
                    const cx = remX * clampFrac;
                    const cz = remZ * clampFrac;
                    this._freeWindowAnchor.x += rightX * cx + horizFwdX * cz;
                    this._freeWindowAnchor.z += rightZ * cx + horizFwdZ * cz;
                }
            }

            // B. Vertical free-roam deadzone (lets jumps/hops rise visibly inside camera frame before following)
            if (Math.abs(offY) > ry) {
                const excessY = offY - Math.sign(offY) * ry;
                const vFollow = (cp.freeWindowFollowRate ?? 5.5) * 1.15 + Math.min(7.0, Math.abs(velY) * 0.14);
                this._freeWindowAnchor.y += excessY * (1.0 - Math.exp(-vFollow * h));
                const remY = _vTarget.y - this._freeWindowAnchor.y;
                const maxLeashY = ry * 1.65;
                if (Math.abs(remY) > maxLeashY) {
                    this._freeWindowAnchor.y = _vTarget.y - Math.sign(remY) * maxLeashY;
                }
            }

            // C. Delayed graceful re-center when stationary, rotating aim, or engaging combat
            if (isTurningMouse || aimLock > 0 || ((fighting || duel > .35) && !isMovingNow && !step?.active)) {
                this._freeIdleTimer = cp.freeWindowDelay ?? 0.20;
                const fastRecenter = Math.max(5.5, (cp.freeWindowRecenterRate ?? 4.6) * 1.45) + 5 * duel;
                const rLerp = 1.0 - Math.exp(-fastRecenter * h);
                this._freeWindowAnchor.lerp(_vTarget, rLerp);
            } else if (!isMovingNow) {
                this._freeIdleTimer += h;
                const delay = Math.max(0.0, cp.freeWindowDelay ?? 0.20);
                if (this._freeIdleTimer >= delay) {
                    const recenterRate = Math.max(0.2, cp.freeWindowRecenterRate ?? 4.6);
                    const rLerp = 1.0 - Math.exp(-recenterRate * h);
                    this._freeWindowAnchor.lerp(_vTarget, rLerp);
                }
            } else {
                this._freeIdleTimer = 0.0;
            }

            // Update live viewport-relative offset telemetry (Zero-GC)
            _vWindowDelta.subVectors(_vTarget, this._freeWindowAnchor);
            this._freeWindowOffsetX = _vWindowDelta.x * rightX + _vWindowDelta.z * rightZ;
            this._freeWindowOffsetZ = _vWindowDelta.x * horizFwdX + _vWindowDelta.z * horizFwdZ;
            this._freeWindowOffsetY = _vWindowDelta.y;
        }

        // 3. Kinetic Movement Lead Framing (opens view space in strafe / lateral motion direction)
        // Gently attenuated when Armored Core Free Window is active so lateral lead never fights free-roam parallax
        if (this._needSnap || !useDynamics) {
            this._vLeadSmooth.set(0, 0, 0);
        } else {
            const leadAmt = (cp.strafeLeadAmount || 0) * (useFreeWindow ? 0.25 : 1.0);
            // Follow resolved lateral momentum through a reversal, then
            // return to center quickly during a stop or a change of footing.
            const latFactor = this.motion.down ? 0 : Math.tanh(latVel / 11);
            const targetLeadX = rawRightX * latFactor * leadAmt;
            const targetLeadZ = rawRightZ * latFactor * leadAmt;
            const crossing = this._vLeadSmooth.x * targetLeadX + this._vLeadSmooth.z * targetLeadZ <= 0;
            const leadLerp = 1 - Math.exp(-(crossing ? 12 : 6.5) * h);
            this._vLeadSmooth.x += (targetLeadX - this._vLeadSmooth.x) * leadLerp;
            this._vLeadSmooth.z += (targetLeadZ - this._vLeadSmooth.z) * leadLerp;
            this._vLeadSmooth.y = 0;
        }

        // Shift the boom's pivot across the line between the fighters.
        // Suppress velocity lead when it would chase the evader out of frame.
        const pan = this._duelPan * (1 - aimLock);
        const lead = (1 - .88 * duel) * (1 - aimLock) * (1 - .80 * response.brake);
        const drift = useFreeWindow ? response.windowShare : 0;
        // The leading shoulder already opens up the outside of a turn.
        // Avoid applying a second full push on a dodge or a hard stop.
        const anticipation = step?.active ? .12 : .46;
        _vAnchorTarget.set(
            THREE.MathUtils.lerp(_vTarget.x, this._freeWindowAnchor.x, drift) +
                (this._vLeadSmooth.x + response.leadX * anticipation) * lead + rawRightX * pan,
            THREE.MathUtils.lerp(_vTarget.y + (useDynamics ? this.motion.stepLift.value : 0), this._freeWindowAnchor.y, drift),
            THREE.MathUtils.lerp(_vTarget.z, this._freeWindowAnchor.z, drift) +
                (this._vLeadSmooth.z + response.leadZ * anticipation) * lead + rawRightZ * pan
        );

        // 4. Elastic Critically-Damped 2nd-Order Chase Spring (Separate Horizontal & Vertical Weight)
        // Includes 2-Stage Leap Follow Delay -> Fast Whip Catch-Up so leaping players rocket visibly
        // far away from the lens for ~220-285ms before the camera whips rapidly forward to catch up!
        let maxLag = Math.max(0.25, cp.maxChaseLag || 3.4);
        // Resolve a planted turn faster than a sustained sprint. Only the
        // elastic follow eases at impact, never the mouse or wall solver.
        const frequency = (cp.chaseSpringFreq / DEFAULT_3P_CINEMATIC.chaseSpringFreq) *
            2 / (response.delay * (1 - drift));
        let freqH = THREE.MathUtils.clamp(frequency * (1 + .32 * response.brake) *
            (.62 + .38 * response.rate), 4, 150);
        let freqV = (cp.verticalLagFreq || DEFAULT_3P_CINEMATIC.verticalLagFreq) *
            (1.80 + .68 * duel + .55 * THREE.MathUtils.smoothstep(-velY, 1, 16));
        freqV = THREE.MathUtils.lerp(freqV, 80, aimLock);

        if (this._leapLagTimer > 0) {
            // Stage 1 (Extended Follow Delay): soften chase spring deeply & widen lag leash so player rockets far ahead!
            this._leapLagTimer = Math.max(0.0, this._leapLagTimer - h);
            const lagFrac = this._leapLagTimer / Math.max(0.01, this._leapLagDuration);
            const delayW = 0.55 + 0.45 * lagFrac;
            freqH = THREE.MathUtils.lerp(freqH, 0.52, delayW);
            freqV = THREE.MathUtils.lerp(freqV, 0.95, delayW);
            maxLag = Math.max(maxLag, THREE.MathUtils.lerp(maxLag, 13.8, delayW));
        } else if (this._leapCatchupTimer > 0) {
            // Stage 2 (Fast Whip Catch-Up): crank chase spring stiffness high to reel the leaping player back rapidly!
            this._leapCatchupTimer = Math.max(0.0, this._leapCatchupTimer - h);
            const uCatch = 1.0 - (this._leapCatchupTimer / Math.max(0.01, this._leapCatchupDuration));
            const whipCurve = Math.sin(uCatch * Math.PI); // smooth 0 -> 1 -> 0 boost
            freqH = THREE.MathUtils.lerp(freqH, 21.5, whipCurve);
            freqV = THREE.MathUtils.lerp(freqV, 17.5, whipCurve);
            maxLag = Math.max(maxLag, THREE.MathUtils.lerp(13.8, maxLag, uCatch * uCatch));
        }

        if (this._needSnap || !this._hasTargetSmooth || this._vTargetSmooth.distanceToSquared(_vAnchorTarget) > 400.0) {
            this._vTargetSmooth.copy(_vAnchorTarget);
            this._vTargetVel.set(0, 0, 0);
            this._hasTargetSmooth = true;
            _vVisualAnchor.copy(_vAnchorTarget);
        } else if (useDynamics) {
            trackRunner(this._vTargetSmooth, this._vTargetVel, this._lastAnchor, _vAnchorTarget, freqH, freqV, h);

            // Separate the vertical travel budget. A jump should not
            // pull a sprinting camera forward, or vice versa.
            _vLagDelta.subVectors(this._vTargetSmooth, _vAnchorTarget);
            const lagLen = Math.hypot(_vLagDelta.x, _vLagDelta.z);
            const verticalLimit = Math.max(1.35, maxLag * .55);
            _vVisualAnchor.copy(_vAnchorTarget);
            _vVisualAnchor.y += verticalLimit * Math.tanh(_vLagDelta.y / verticalLimit);
            _vLagDelta.y = 0;
            if (lagLen > 0.0001) {
                const softLen = maxLag * Math.tanh(lagLen / maxLag);
                _vVisualAnchor.addScaledVector(_vLagDelta, softLen / lagLen);
                // Hard safety leash on internal spring state to avoid runaway lag during sustained 100 m/s flight
                const hardMax = maxLag * 2.5;
                if (lagLen > hardMax) {
                    this._vTargetSmooth.x = _vAnchorTarget.x + _vLagDelta.x * hardMax / lagLen;
                    this._vTargetSmooth.z = _vAnchorTarget.z + _vLagDelta.z * hardMax / lagLen;
                }
            }
        } else {
            const followFactor = 1.0 - Math.exp(-this.thirdPersonFollowSpeed * h);
            this._vTargetSmooth.lerp(_vAnchorTarget, followFactor);
            this._vTargetVel.set(0, 0, 0);
            _vVisualAnchor.copy(this._vTargetSmooth);
        }

        this._lastAnchor.copy(_vAnchorTarget);

        // Keep a quiet guard steady at grip range. Leave more lateral room
        // during a committed move and allow the shoulder to coast to rest.
        if (duel > 0.001) {
            const gather = (.76 - .40 * Math.abs(response.lean)) * duel;
            _vVisualAnchor.x += (charPos.x - _vVisualAnchor.x) * gather;
            _vVisualAnchor.z += (charPos.z - _vVisualAnchor.z) * gather;
        }

        // 5. Adaptive Stance Framing (Sprint Pull-back, Slide Dip, Combat Tighten)
        let targetDistOffset = 0.0;
        let targetHeightOffset = 0.0;
        let targetShoulderOffset = 0.0;

        if (cp.enableAdaptiveFraming && phys) {
            const isSliding = Boolean(phys.isSliding);
            const isCombat = striking || slash?.combatAlertTimer > 0;

            targetDistOffset += cp.sprintDistPull * sprint;
            targetHeightOffset -= 0.15 * sprint;
            if (adaptive && phys.grounded && globalThis.window?.gameEngine?.arena?.underWater?.(charPos.y)) {
                // Lower the eye over a fast wake. Keep the recovery after the plant.
                const wake = Math.max(Math.abs(response.lean), THREE.MathUtils.smoothstep(horizSpeed, 10, 28));
                targetHeightOffset -= .54 * wake * strength;
            }
            if (isSliding) {
                targetDistOffset -= 0.35;
                targetHeightOffset -= cp.slideHeightDip;
            }
            if (isCombat) {
                // Leave room for the long edge of a scythe and the
                // windup of a heavy swing before following the hands.
                const tighten = reap ? .28 : 1 - .66 * Math.min(1, response.windup.value);
                targetDistOffset -= cp.combatTighten * tighten * (1 - 0.72 * duel);
                targetShoulderOffset += 0.15;
            }
        }

        const frameLerp = 1.0 - Math.exp(-8.5 * automaticDt);
        this._dynamicDistOffset += (targetDistOffset - this._dynamicDistOffset) * frameLerp;
        this._dynamicHeightOffset += (targetHeightOffset - this._dynamicHeightOffset) * frameLerp;
        this._dynamicShoulderOffset += (targetShoulderOffset - this._dynamicShoulderOffset) * frameLerp;

        // 6. True 3D Velocity-Driven Pull-Back & Airborne Vertical Framing
        // Dynamically opens camera distance during AirBorne dashes, sprint leaps, high-speed dives,
        // and backpedaling — expands crisply on burst, eases gracefully back in when slowing down.
        let targetVelPull = 0.0;
        let targetAirHeight = 0.0;
        if (useDynamics) {
            const threshold = cp.velocityPullThreshold ?? 11.0;
            const excessSpeed = Math.max(0, speed3D - threshold);
            if (excessSpeed > 0 && cp.velocityPullMax > 0) {
                const speedPull = cp.velocityPullMax * (1 - Math.exp(-excessSpeed / 28));
                targetVelPull = Math.max(0, speedPull - Math.max(0, this._dynamicDistOffset));
            }
            // Smooth backpedal buffer so moving back toward camera never crowds the lens
            if (fwdVel < -1.0) {
                targetVelPull += Math.min(2.2, (-fwdVel - 1.0) * 0.20);
            }
            // Heroic upward framing on fast ascent; clear landing visibility on fast dive/fall
            const airBias = cp.airHeightBias || 0;
            if (velY > 4.0) {
                targetAirHeight = -0.45 * Math.min(1.0, (velY - 4.0) / 22.0) * airBias;
            }
            // Follow a steep descent without changing aim. Keep the ground
            // visible through the first rebound, even on a narrow 3P lens.
            const steep = velY < -12 ? -velY / speed3D : 0;
            const fall = THREE.MathUtils.smoothstep(-velY, 12, 28) * steep * steep;
            const reveal = Math.max(fall, this._landingReveal) * (cp.landingFramingIntensity ?? 1);
            if (reveal > 0.001) {
                const narrow = THREE.MathUtils.clamp((95 - this.thirdPersonFov) / 45, 0, 1);
                targetAirHeight -= 1.25 * reveal * airBias;
                targetVelPull += reveal * (0.85 + 5.5 * narrow);
            }
        }
        if (this._landingReveal > 0) {
            this._landingReveal *= Math.exp(-2.4 * h);
            if (this._landingReveal < 0.001) this._landingReveal = 0;
        }

        if (this._needSnap) {
            this._velPullOffset = targetVelPull;
            this._airHeightOffset = targetAirHeight;
        } else {
            const pullRate = (targetVelPull > this._velPullOffset)
                ? (cp.velocityPullRateOut || 7.0)
                : (cp.velocityPullRateIn || 2.6);
            const velPullLerp = 1.0 - Math.exp(-pullRate * automaticDt);
            this._velPullOffset += (targetVelPull - this._velPullOffset) * velPullLerp;

            const airLerp = 1.0 - Math.exp(-3.8 * h);
            this._airHeightOffset += (targetAirHeight - this._airHeightOffset) * airLerp;
        }

        // Both the free window and chase spring trail a descent. Limit their
        // combined vertical error so the feet stay in frame when the ground
        // breaks. Keep horizontal lag, upward jump travel and mouse aim intact.
        if (useDynamics && _vVisualAnchor.y > _vTarget.y) {
            const lag = _vVisualAnchor.y - _vTarget.y;
            const limit = THREE.MathUtils.clamp(0.35 + (this.thirdPersonFov - 50) * 0.03, 0.35, 1.1);
            _vVisualAnchor.y = _vTarget.y + limit * Math.tanh(lag / limit);
        }

        // 7. Action Impulse Decay & Critically-Damped 3P Landing Impact Framing Springs
        this._actionPunch *= Math.exp(-12.0 * response.impactDt);
        if (Math.abs(this._actionPunch) < 0.001) this._actionPunch = 0;

        this._clashJitterX *= Math.exp(-16.0 * response.impactDt);
        if (Math.abs(this._clashJitterX) < 0.001) this._clashJitterX = 0;

        this._clashJitterY *= Math.exp(-16.0 * response.impactDt);
        if (Math.abs(this._clashJitterY) < 0.001) this._clashJitterY = 0;

        this._landingThump *= Math.exp(-10.5 * h);
        if (Math.abs(this._landingThump) < 0.001) this._landingThump = 0;

        // Critically-damped landing & hero action framing springs (smooth weighty compression -> graceful hero rise)
        if (this._landingDistOffset !== 0 || this._landingDistVel !== 0) {
            const rD = _stepCriticalSpring(this._landingDistOffset, THREE.MathUtils.clamp(this._landingDistVel, -28, 28), 0, 7.5, h);
            this._landingDistOffset = THREE.MathUtils.clamp(rD.x, -2.20, 0.35);
            this._landingDistVel = rD.v;
            if (Math.abs(this._landingDistOffset) < 0.0005 && Math.abs(this._landingDistVel) < 0.002) {
                this._landingDistOffset = 0;
                this._landingDistVel = 0;
            }
        }
        if (this._landingHeightOffset !== 0 || this._landingHeightVel !== 0) {
            const rH = _stepCriticalSpring(this._landingHeightOffset, THREE.MathUtils.clamp(this._landingHeightVel, -20, 20), 0, 6.8, h);
            this._landingHeightOffset = THREE.MathUtils.clamp(rH.x, -1.55, 0.25);
            this._landingHeightVel = rH.v;
            if (Math.abs(this._landingHeightOffset) < 0.0005 && Math.abs(this._landingHeightVel) < 0.002) {
                this._landingHeightOffset = 0;
                this._landingHeightVel = 0;
            }
        }
        if (this._landingPitchDip !== 0 || this._landingPitchVel !== 0) {
            const rP = _stepCriticalSpring(this._landingPitchDip, THREE.MathUtils.clamp(this._landingPitchVel, -2.3, 2.3), 0, 8.5, h);
            this._landingPitchDip = THREE.MathUtils.clamp(rP.x, -0.12, 0.07);
            this._landingPitchVel = rP.v;
            if (Math.abs(this._landingPitchDip) < 0.0002 && Math.abs(this._landingPitchVel) < 0.001) {
                this._landingPitchDip = 0;
                this._landingPitchVel = 0;
            }
        }

        // High-altitude seismic landing micro-shake + PvP impact shudder & KO zoom-in (Zero-GC)
        let landShakeX = 0.0;
        let landShakeY = 0.0;
        let landShakeRoll = 0.0;
        if (this._landingShakeAmp > 0.0005) {
            // One downward compression, then a short rebound. Keep the
            // frequency below the 30 Hz frame rate's Nyquist limit.
            this._landingShakePhase += h * 58.0;
            this._landingShakeAmp *= Math.exp(-16.0 * h);
            landShakeY = -Math.sin(this._landingShakePhase) * this._landingShakeAmp * 1.65;
            if (this._landingShakeAmp < 0.0005) this._landingShakeAmp = 0.0;
        }
        if (this._impactShakeAmp > 0.0005) {
            // Sample at the end of the frame so different refresh rates
            // agree at the same instant during the recoil.
            this._impactShakePhase += response.impactDt * 43;
            this._impactShakeAmp *= Math.exp(-13.5 * response.impactDt);
            const t = this._impactShakePhase;
            const s = this._impactShakeAmp;
            landShakeX += Math.cos(t) * s * 0.94 * this._impactShakeDir;
            landShakeY += Math.cos(t * 0.82) * s * (0.45 + 0.86 * this._impactVertical);
            landShakeRoll += Math.cos(t * 0.70) * s * 0.19 * this._impactShakeDir;
            if (this._impactShakeAmp < 0.0005) this._impactShakeAmp = 0.0;
        }
        if (this._impactZoomOffset !== 0 || this._impactZoomVel !== 0) {
            const zoomH = this.response.realDt;
            const rZoom = _stepCriticalSpring(this._impactZoomOffset, this._impactZoomVel, 0.0, 7.2, zoomH);
            this._impactZoomOffset = THREE.MathUtils.clamp(rZoom.x, -1.25, 0.25);
            this._impactZoomVel = rZoom.v;
            if (Math.abs(this._impactZoomOffset) < 0.001 && Math.abs(this._impactZoomVel) < 0.005) {
                this._impactZoomOffset = 0.0;
                this._impactZoomVel = 0.0;
            }
        }

        // 3P Sprinter-Block Charged Dash Framing Pull-In & Elastic Spring-Out (Zero-GC)
        const launchCam = this.player?.launchAbility;
        let targetLaunchPull = 0.0;
        let targetLaunchDip = 0.0;
        if (launchCam && launchCam.isCharging) {
            const c = THREE.MathUtils.clamp(launchCam.chargeRatio || 0, 0, 1);
            const cEase = 1.0 - Math.pow(1.0 - c, 1.7);
            targetLaunchPull = -(0.32 + 0.62 * cEase);
            targetLaunchDip = -(0.16 + 0.24 * cEase);
        } else if (launchCam && launchCam.isSpringPausing) {
            targetLaunchPull = -1.25;
            targetLaunchDip = -0.46;
        }
        if (this._launchCamPull !== 0 || this._launchCamPullVel !== 0 || targetLaunchPull !== 0) {
            const pullOmega = (launchCam && launchCam.isSpringPausing) ? 14.0 : 8.8;
            const rLP = _stepCriticalSpring(this._launchCamPull, this._launchCamPullVel, targetLaunchPull, pullOmega, h);
            this._launchCamPull = THREE.MathUtils.clamp(rLP.x, -1.65, 1.10);
            this._launchCamPullVel = rLP.v;
            if (targetLaunchPull === 0 && Math.abs(this._launchCamPull) < 0.002 && Math.abs(this._launchCamPullVel) < 0.01) {
                this._launchCamPull = 0.0;
                this._launchCamPullVel = 0.0;
            }
        }
        this._launchCamDip += (targetLaunchDip - this._launchCamDip) * (1.0 - Math.exp(-11.0 * h));
        if (Math.abs(this._launchCamDip) < 0.001 && targetLaunchDip === 0) this._launchCamDip = 0.0;

        // Mix each transient once in camera space. The chase arm, slope and
        // runner framing retain their range even under overlapping impulses.
        const kick = softLimit(this._landingDistOffset + this._impactZoomOffset + this._launchCamPull -
            this._actionPunch + .58 * response.windup.value - .18 * response.drive.value, 1.65) * effect;
        const clearance = adaptive ? response.clearance.value * strength : 0;
        const dist = Math.max(this.thirdPersonMinDistance + 0.4,
            this.thirdPersonDistance + this._dynamicDistOffset + this._velPullOffset + kick + clearance +
            (response.stepWidth.value + this._passPulse) * (1 - aimLock) + 1.48 * duel);
        const sway = softLimit(this._clashJitterX + landShakeX + .34 * response.carve.value + .19 * sweep, .62);
        // Reserve space on the near side for a dodge on portrait displays.
        // The drawn Yumi keeps the same shoulder at every aspect ratio.
        const narrow = useDynamics && cp.enableAdaptiveFraming && cp.enableFreeWindow ?
            (1 - THREE.MathUtils.smoothstep(this.camera.aspect, .5, 1.25)) * (1 - aimLock) : 0;
        const shoulderOffset = THREE.MathUtils.lerp(this.thirdPersonShoulderOffset,
            response.shoulder * (Math.abs(this.thirdPersonShoulderOffset) + .97), duel) * (1 - .54 * narrow) +
            this._dynamicShoulderOffset + 1.34 * bowFocus + sway * effect - slide * (.94 + .18 * duel) * (1 - .6 * narrow);
        const dip = softLimit(this._landingHeightOffset + this._launchCamDip + this._landingThump +
            landShakeY + this._clashJitterY + .095 * response.windup.value - .069 * response.drive.value, 1.35);
        const heightOffset = this.thirdPersonHeightOffset + this._dynamicHeightOffset + this._airHeightOffset +
            dip * effect + 0.84 * bowFocus;
        _vCamIdeal.set(
            _vVisualAnchor.x - fwdX * dist + rightX * shoulderOffset,
            Math.max(charPos.y + 0.4, _vVisualAnchor.y - fwdY * dist + heightOffset - this.currentSprintDip * 0.35),
            _vVisualAnchor.z - fwdZ * dist + rightZ * shoulderOffset
        );
        // Evaluate the lens before fitting the pair so roll is included in the margins.
        let targetRoll = 0.0;
        if (cp.enableBanking && phys && !reduced) {
            const maxRad = THREE.MathUtils.degToRad(cp.maxBankAngle);
            // Keep the horizon quiet at cruise. Most of the lean belongs
            // to the change of direction and the initial push of a dodge.
            if (vel) {
                const lateral = response.fastX * rawRightX + response.fastZ * rawRightZ;
                targetRoll -= (Math.tanh(lateral / 12) * .37 + response.lean * .88 + sweep * .19) *
                    maxRad * cp.bankIntensity;
            }
            // Smooth camera turn banking (driven by spring-filtered _lookYawVel — zero mouse jitter)
            if (useDynamics && cp.turnBankStrength > 0) {
                const turnNorm = THREE.MathUtils.clamp(this._lookYawVel / 5.5, -1.0, 1.0);
                targetRoll += turnNorm * maxRad * cp.turnBankStrength * .65;
            }
            // Project local balance onto camera right even during a free orbit.
            if (anim?.postureWobble > 0.005) {
                const relativeYaw = (phys.yaw ?? camYaw + Math.PI) - camYaw;
                const lean = -Math.cos(relativeYaw) * anim.postureWobbleRoll
                    + Math.sin(relativeYaw) * anim.postureWobblePitch;
                targetRoll -= lean * 0.11;
            }
            targetRoll = THREE.MathUtils.clamp(targetRoll + response.bank + .62 * response.actionRoll, -maxRad, maxRad);
        }
        this._lastCamYaw = camYaw;
        this._hasLastCamYaw = true;

        const rollLerp = 1.0 - Math.exp(-12.0 * h);
        this.currentCameraRoll += (targetRoll - this.currentCameraRoll) * rollLerp;
        if (Math.abs(this.currentCameraRoll) < 0.0001) this.currentCameraRoll = 0;

        // The spring carries the shoulder. The sight takes this frame's
        // input even in hit stop, then the existing duel and impact cues.
        const finalYaw = camYaw + orbitCue * .48 + duelYaw;
        const finalPitch = clampedCamPitch + pitchArc + this._landingPitchDip * effect;
        const bank = (this.currentCameraRoll + .55 * this._cinematicRoll) *
            (1 - (.55 - .42 * Math.abs(response.lean)) * duel);
        _fpsEuler.set(finalPitch, finalYaw, softLimit(bank + landShakeRoll, .075) * effect, 'YXZ');
        this.camera.quaternion.setFromEuler(_fpsEuler);
        if (useDynamics && cp.enableAdaptiveFraming) {
            this._frameRunner(charPos, sinOrbitYaw, cosOrbitYaw, sinOrbitPitch, cosOrbitPitch);
            if (free) response.fitTravel(this.camera, _vCamIdeal, charPos, this.motion.fold.value, free);
            response.fitPair(this.camera, _vCamIdeal, charPos, this._duelOpponent, duel, this.motion.fold.value, h);
        }

        // 9. Wall & Terrain Occlusion Clamping Raycast (origin at true player chest _vTarget so
        // dynamic lag around corners never lets walls occlude the player)
        _vRayDir.subVectors(_vCamIdeal, _vTarget);
        const maxRayDist = _vRayDir.length();
        let actualDist = maxRayDist;

        if (maxRayDist > 0.001) {
            _vRayDir.normalize();

            // Try fast, zero-allocation Rapier world raycast first (matches true physics geometry)
            const rapierWorld = phys?.world;
            if (rapierWorld) {
                _rapierRay.origin.x = _vTarget.x;
                _rapierRay.origin.y = _vTarget.y;
                _rapierRay.origin.z = _vTarget.z;
                _rapierRay.dir.x = _vRayDir.x;
                _rapierRay.dir.y = _vRayDir.y;
                _rapierRay.dir.z = _vRayDir.z;

                const hit = rapierWorld.castRay(
                    _rapierRay,
                    maxRayDist,
                    true,
                    0,
                    CollisionGroups.GROUND_QUERY,
                    null,
                    phys.body
                );
                const hitToi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
                if (typeof hitToi === 'number' && hitToi < maxRayDist) {
                    actualDist = Math.max(this.thirdPersonMinDistance, hitToi - 0.25);
                }
            } else if (collidables && collidables.length > 0) {
                // Fallback to visual mesh raycast
                this.raycaster.set(_vTarget, _vRayDir);
                this.raycaster.near = 0.2;
                this.raycaster.far = maxRayDist;

                _wallRayHits.length = 0;
                this.raycaster.intersectObjects(collidables, false, _wallRayHits);
                if (_wallRayHits.length > 0) {
                    const hit = _wallRayHits[0];
                    if (hit.distance < maxRayDist) {
                        actualDist = Math.max(this.thirdPersonMinDistance, hit.distance - 0.25);
                    }
                }
            }
        }

        // Asymmetric distance recovery:
        // Immediate inward push on collision to prevent wall clipping.
        // Smooth exponential damping on recovery when obstruction disappears;
        // unrestricted dynamic elastic distance in open air.
        const isObstructed = (actualDist < maxRayDist - 0.05);

        if (this._needSnap) {
            this.currentThirdPersonDistance = actualDist;
            this._isRecoveringFromWall = isObstructed;
        } else if (isObstructed) {
            this._isRecoveringFromWall = true;
            if (actualDist < this.currentThirdPersonDistance - 0.02) {
                this.currentThirdPersonDistance = actualDist;
            } else {
                const recovery = 1.0 - Math.exp(-this.wallRecoverySpeed * h);
                this.currentThirdPersonDistance += (actualDist - this.currentThirdPersonDistance) * recovery;
            }
        } else if (this._isRecoveringFromWall && this.currentThirdPersonDistance < maxRayDist - 0.01) {
            const recovery = 1.0 - Math.exp(-this.wallRecoverySpeed * h);
            this.currentThirdPersonDistance += (maxRayDist - this.currentThirdPersonDistance) * recovery;
            if (Math.abs(maxRayDist - this.currentThirdPersonDistance) < 0.02) {
                this.currentThirdPersonDistance = maxRayDist;
                this._isRecoveringFromWall = false;
            }
        } else {
            this.currentThirdPersonDistance = maxRayDist;
            this._isRecoveringFromWall = false;
        }

        const distFraction = maxRayDist > 0.001 ? (this.currentThirdPersonDistance / maxRayDist) : 1.0;
        _vCamClamped.lerpVectors(_vTarget, _vCamIdeal, distFraction);

        this.camera.position.copy(_vCamClamped);
        this._needSnap = false;
    }

    onBladePass(side) {
        if (!this.cinematicParams.enableDynamics || this.isTransitioning || globalThis.window?.combatJuice?.reduced) return;
        // Give a near miss a glancing motion without restarting the impact ramp.
        if (this._impactShakeAmp > 0.01) return;
        if (this.mode === 'THIRD_PERSON') {
            this._passPulse = 0.26;
            this._clashJitterX = side >= 0 ? 0.06 : -0.06;
        } else {
            this.triggerFirstPersonTiltKick(side, 0.25);
        }
    }

    // Follow a visible exchange without writing to the input yaw. A deliberate
    // flick can leave the duel immediately. Nothing tracks through a U-turn.
    _frameDuel(h, sinYaw, cosYaw, enabled, aimLock, fighting) {
        this._duelOpponent = null;
        if (!enabled || this._needSnap || aimLock >= 1) {
            this.response.resetFraming();
            this._duelYaw = this._duelYawVel = this._duelPan = this._duelWeight = 0;
            this._passPulse = 0;
            return;
        }
        const p = this.player;
        const step = p?.actionCoordinator?.dodge;
        const response = this.response;
        const peer = (p?.networkManager || globalThis.window?.networkManager)?.remotePlayer;
        const phys = this.body.physics, pos = phys.position;
        const other = peer || response.trainingSubject(phys, sinYaw, cosYaw, fighting, h);
        const feet = fighterPosition(other, peer);
        const preferred = this.thirdPersonShoulderOffset < 0 ? -1 : 1;
        if (!response.side || this._duelWeight < .01) response.side = response.shoulder = preferred;
        const incoming = other?.animator?.tpAttackActive || other?.animator?.tpIsCutting ||
            other?.animator?.scytheStroke?.move || other?.bowMove || other?.animator?.unarmed?.move ||
            other?.isSwinging || other?.state === 'attack' || other?.state === 'grab';
        // Decide at push-off. A late packet must not switch the camera
        // halfway through the dodge or its chained roll.
        if (!step?.active) response.keepSide = false;
        else if (!response.stepping) response.keepSide = !!(feet && incoming && this._duelWeight > .1);
        response.stepping = !!step?.active;
        let weight = 0, yaw = 0, pan = 0;
        if (feet && !p?.isDead) {
            const dx = feet.x - pos.x, dz = feet.z - pos.z;
            const across = dx * cosYaw - dz * sinYaw;
            const ahead = -dx * sinYaw - dz * cosYaw;
            const dist = Math.hypot(across, ahead);
            const height = Math.abs(feet.y - pos.y);
            if (ahead > 0 && dist < 15 && height < 10) {
                const engaged = fighting || !peer || incoming;
                const cone = THREE.MathUtils.smoothstep(ahead / dist, 0.13, 0.65);
                const near = 1 - THREE.MathUtils.smoothstep(dist, 8.5, 15);
                // A head-on camera hides the windup behind the player's hat.
                // Open the shoulders to expose the space between blades.
                const close = 1 - THREE.MathUtils.smoothstep(dist, 6, 11.5);
                // A committed lateral escape can cross the line of action.
                // Change shoulders once the feet have cleared it, and keep
                // the new side through a counter. Peer jitter cannot flip it.
                if (step?.active && !response.keepSide && step.start && this.cinematicParams.enableFreeWindow) {
                    const moved = (pos.x - step.start.x) * cosYaw - (pos.z - step.start.z) * sinYaw;
                    if (Math.abs(moved) > .52 && across * Math.sign(moved) < -.6) response.side = -Math.sign(moved);
                }
                const shoulder = response.side;
                // At grip range a head-on roll can stack both silhouettes.
                // Ease around the near shoulder only as the gap closes.
                const inside = 1 - THREE.MathUtils.smoothstep(dist, 1.7, 4.5);
                // Predict only a short lateral crossing. Bound noisy remote
                // velocity and never lead a target behind the player.
                this._duelOpponent = feet;
                const velocity = phys.velocity;
                const vx = (other.velocity?.x || 0) - (velocity?.x || 0);
                const vz = (other.velocity?.z || 0) - (velocity?.z || 0);
                const horizon = step?.active ? (response.keepSide ? .066 : .022) : engaged ? .083 : .045;
                const lateral = THREE.MathUtils.clamp((vx * cosYaw - vz * sinYaw) * horizon, -1.15, 1.15);
                const bearing = Math.atan2(across + lateral, ahead);
                const visible = near * cone * (1 - THREE.MathUtils.smoothstep(height, 6, 10));
                weight = visible * (engaged ? 1 : 0.32 + 0.68 * close) * (1 - this._flickBlend);
                // Open the view along the shoulder for close punches and kicks.
                const angle = close * (.49 + .24 * response.inside.value) + inside * .31;
                yaw = THREE.MathUtils.clamp(shoulder * angle - bearing * (.50 + .38 * close), -1.01, 1.01) * weight;
                pan = THREE.MathUtils.clamp((across + lateral) * 0.22, -1.5, 1.5) * weight;
            }
        }
        const blend = 1 - Math.exp(-(weight > this._duelWeight ? 13 : 5.5) * h);
        response.shoulder += (response.side - response.shoulder) * (1 - Math.exp(-9 * h));
        this._duelWeight += (weight - this._duelWeight) * blend;
        this._duelPan += (pan - this._duelPan) * blend;
        if (!weight && this._duelWeight < 0.0001) this._duelWeight = this._duelPan = 0;
        // A roll can leave close range within a few frames. Let the orbit
        // unwind over the landing instead of snapping back during the tuck.
        const unwinding = step?.rolling && Math.abs(yaw) < Math.abs(this._duelYaw);
        const follow = unwinding ? 8 : response.keepSide ? 24 : step?.active ? 13 : 12;
        const spring = _stepCriticalSpring(this._duelYaw, this._duelYawVel, yaw, follow + this._flickBlend * 14, h);
        this._duelYaw = spring.x;
        this._duelYawVel = spring.v;
        const width = step?.active && !this._reducedMotion ? (step.rolling ? 1.9 : .88) : 0;
        this.response.stepWidth.step(width, width > 0 ? 20 : 12, h);
        this._passPulse *= Math.exp(-12 * h);
    }

    _frameRunner(feet, sinYaw, cosYaw, sinPitch, cosPitch) {
        const closeUp = THREE.MathUtils.smoothstep(this._dynamicShoulderOffset, 0, 0.15);
        // Keep the feet in the composition as the attack comes forward.
        // Disabling the fit entirely here made every link raise the camera.
        const weight = (1 - .18 * closeUp) *
            THREE.MathUtils.smoothstep(this.thirdPersonDistance, 3.75, DEFAULT_3P_ORBIT.thirdPersonDistance);
        if (weight <= 0) return;
        const arm = _vCamIdeal;
        // Fit the current silhouette. A standing-height constraint would
        // lift the lens back up when the knees bend, or kick on root rebase.
        const half = HALF_RIG_HEIGHT - this.motion.fold.value;
        const midpoint = feet.y + HALF_RIG_HEIGHT + this.motion.focus.value + this.motion.stepLift.value;
        const slope = 0.93 / this.camera.projectionMatrix.elements[5];
        // Express the camera's offset from the body midpoint along its
        // backward and up axes. Leave a little travel for the chase spring.
        const back = (arm.x - feet.x) * sinYaw + (arm.z - feet.z) * cosYaw;
        const y = arm.y - midpoint;
        const depth = back * cosPitch - y * sinPitch;
        const up = back * sinPitch + y * cosPitch;
        const span = half * cosPitch;
        // Smooth the transition from free travel to constrained depth.
        const deficit = (span + 0.38) / slope - depth;
        const extra = 0.5 * (deficit + Math.sqrt(deficit * deficit + 0.25));
        // Top and bottom are at different depths when the lens is pitched.
        const margin = (depth + extra) * slope - span;
        const offset = up + slope * half * sinPitch;
        const lift = margin * Math.tanh(offset / margin) - offset;
        // At a high upward pitch the floor prevents a full orbit. Keep
        // the eye behind the torso even when sprinting toward the lens.
        let shift = extra * cosPitch + lift * sinPitch;
        if (sinPitch > 0) shift = Math.max(shift, half * sinPitch - back);
        shift *= weight;
        arm.x += sinYaw * shift;
        arm.y = Math.max(feet.y + 0.4, arm.y + (lift * cosPitch - extra * sinPitch) * weight);
        arm.z += cosYaw * shift;
    }

    /**
     * Cleanly clears references when player is destroyed or re-initialized.
     */
    dispose() {
        if (this._eventUnsubs && this._eventUnsubs.length > 0) {
            this._eventUnsubs.forEach(unsub => {
                if (typeof unsub === 'function') unsub();
            });
            this._eventUnsubs.length = 0;
        }
        if (this.body && this.body.physics) {
            this.body.physics.freeHeadingMode = false;
        }
        if (this._cinFolder && typeof this._cinFolder.destroy === 'function') {
            try { this._cinFolder.destroy(); } catch (_) {}
            this._cinFolder = null;
        }
        if (this._fpFolder && typeof this._fpFolder.destroy === 'function') {
            try { this._fpFolder.destroy(); } catch (_) {}
            this._fpFolder = null;
        }
        this.camera = null;
        this.scene = null;
        this.player = null;
        this.body = null;
        this.raycaster = null;
        this._smoothedFacePos = null;
        this._smoothedLocalFacePos = null;
        this._facePosVel = null;
        this._vTargetVel = null;
        this._vLeadSmooth = null;
        this._freeWindowAnchor = null;
        this._orbitControllers = [];
        this._cinematicControllers = [];
        this._fpControllers = [];
    }
}
