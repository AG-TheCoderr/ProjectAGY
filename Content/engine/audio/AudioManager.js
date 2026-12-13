/**
 * AudioManager.js — High-Immersion Low-Allocation Procedural & Hybrid Sound Engine
 * 
 * Implements zero-download, low-trigger-latency procedural synthesis and hybrid layering
 * for Project A.G.Y. using the native Web Audio API (48,000 Hz hardware thread).
 * 
 * Features:
 * - Warm, low-noise stereo meadow breeze with dual-pole filtering & wide LFO decorrelation.
 * - Higher-pitched katana slicing with tuned resonant whistling blade edge.
 * - Dynamic forward sprint wind rush (binaural speed buffeting).
 * - Multi-tap ping-pong spatial delay network for teleport echoes.
 * - Alternating left/right stereo footsteps (foot plant imaging).
 * - Hardened for Safari/WebKit synchronous gesture unlock & tab visibility recovery.
 * - TRUE 360° 3D AUDIO: every procedural sound can be placed in the world through an HRTF
 *   PannerNode (front/back/above/below, distance rolloff, air absorption, reverb send).
 *   The ambient bed is a ring of decorrelated HRTF wind emitters that rotates as you turn,
 *   sprint wind is head-locked either side of the ears, and footsteps/swooshes/chimes are
 *   positioned relative to the camera (or at any world position you pass in).
 *   Call initSpatial(scene, camera) once at boot and update(dt) every frame.
 */

import * as THREE from 'three';
import { eventBus } from '../events/GameEventBus.js';
import { GameEvents } from '../events/GameEvents.js';

// Reverb presets: decay (seconds) and wet send level
// Head-locked emitter offsets for sprint wind (camera space, -Z is forward)
const SPRINT_EAR_OFFSETS = [new THREE.Vector3(-0.5, 0.1, -0.2), new THREE.Vector3(0.5, 0.1, -0.2)];

export const ENVIRONMENTS = {
    open:   { decay: 0.3, wet: 0.05 },
    forest: { decay: 1.2, wet: 0.20 },
    room:   { decay: 0.8, wet: 0.30 },
    cave:   { decay: 3.5, wet: 0.50 },
};

/**
 * Raycast acoustic occlusion test using a THREE.Raycaster against an array of colliders/meshes.
 * Returns true if line-of-sight between from and to is blocked.
 */
export function raycastOcclusion(occluders) {
    const ray = new THREE.Raycaster();
    ray.firstHitOnly = true;
    const dir = new THREE.Vector3();
    const hits = [];
    const validOccluders = Array.isArray(occluders) ? occluders : (occluders ? [occluders] : []);
    return (from, to) => {
        if (!validOccluders || validOccluders.length === 0) return false;
        dir.subVectors(to, from);
        const dist = dir.length();
        if (dist < 0.05) return false;
        ray.set(from, dir.normalize());
        ray.far = dist - 0.1;
        hits.length = 0;
        for (let i = 0; i < validOccluders.length; i++) {
            const obj = validOccluders[i];
            if (obj && obj.isObject3D) {
                ray.intersectObject(obj, true, hits);
                if (hits.length > 0) return true;
            }
        }
        return false;
    };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const TELEPORT_PRESETS = {
    'Default (Cyber Blink)': {
        masterVolume: 1.0,
        duration: 0.13,
        subEnabled: true,
        subVolume: 0.55,
        subStartFreq: 75,
        subEndFreq: 340,
        subSweepTime: 0.07,
        noiseEnabled: true,
        noiseVolume: 0.35,
        noiseStartFreq: 3600,
        noiseEndFreq: 1200,
        noiseQ: 3.2,
        chordEnabled: true,
        chordVolume: 0.09,
        chordBaseFreq: 329.6,
        chordPitchBend: 1.08,
        chordDuration: 0.16,
        echoEnabled: true,
        delayTime: 0.095,
        feedback: 0.36,
        dampFreq: 1300
    },
    'Deep Vacuum Implosion': {
        masterVolume: 1.15,
        duration: 0.18,
        subEnabled: true,
        subVolume: 0.85,
        subStartFreq: 45,
        subEndFreq: 220,
        subSweepTime: 0.11,
        noiseEnabled: true,
        noiseVolume: 0.18,
        noiseStartFreq: 2400,
        noiseEndFreq: 600,
        noiseQ: 2.0,
        chordEnabled: false,
        chordVolume: 0.0,
        chordBaseFreq: 220.0,
        chordPitchBend: 1.04,
        chordDuration: 0.14,
        echoEnabled: true,
        delayTime: 0.12,
        feedback: 0.55,
        dampFreq: 750
    },
    'High-Tech Cyber Warp': {
        masterVolume: 1.0,
        duration: 0.11,
        subEnabled: true,
        subVolume: 0.40,
        subStartFreq: 95,
        subEndFreq: 480,
        subSweepTime: 0.05,
        noiseEnabled: true,
        noiseVolume: 0.55,
        noiseStartFreq: 5800,
        noiseEndFreq: 1800,
        noiseQ: 5.5,
        chordEnabled: true,
        chordVolume: 0.12,
        chordBaseFreq: 440.0,
        chordPitchBend: 1.22,
        chordDuration: 0.14,
        echoEnabled: true,
        delayTime: 0.055,
        feedback: 0.48,
        dampFreq: 2800
    },
    'Ethereal Spirit Step': {
        masterVolume: 0.95,
        duration: 0.22,
        subEnabled: true,
        subVolume: 0.25,
        subStartFreq: 65,
        subEndFreq: 180,
        subSweepTime: 0.09,
        noiseEnabled: true,
        noiseVolume: 0.22,
        noiseStartFreq: 4200,
        noiseEndFreq: 1600,
        noiseQ: 1.8,
        chordEnabled: true,
        chordVolume: 0.22,
        chordBaseFreq: 392.0,
        chordPitchBend: 1.02,
        chordDuration: 0.32,
        echoEnabled: true,
        delayTime: 0.165,
        feedback: 0.62,
        dampFreq: 2400
    },
    'Heavy Mech Stutter': {
        masterVolume: 1.1,
        duration: 0.14,
        subEnabled: true,
        subVolume: 0.70,
        subStartFreq: 110,
        subEndFreq: 280,
        subSweepTime: 0.06,
        noiseEnabled: true,
        noiseVolume: 0.45,
        noiseStartFreq: 2800,
        noiseEndFreq: 900,
        noiseQ: 1.2,
        chordEnabled: false,
        chordVolume: 0.0,
        chordBaseFreq: 164.8,
        chordPitchBend: 1.05,
        chordDuration: 0.10,
        echoEnabled: true,
        delayTime: 0.038,
        feedback: 0.72,
        dampFreq: 950
    }
};

export class AudioManager {
    constructor() {
        this.audioCtx = null;
        this.isUnlocked = false;
        
        // Persistent Master Audio Busses & Anti-Clip Limiter
        this.masterLimiter = null;
        this.masterGain = null;
        this.sfxGain = null;
        this.ambientGain = null;
        this._masterPct = 78;
        this._sfxPct = 82;
        this._ambientPct = 64;

        // Pre-allocated Shared Buffers (Populated once in _initBuffers)
        this.whiteNoiseBuffer = null;
        this.pinkNoiseBuffer = null;

        // Ambient Breeze Active State
        this.ambientSource = null;
        this.ambientFilter1 = null;
        this.ambientFilter2 = null;
        this.ambientPanner = null;
        this.ambientGainNode = null;
        this.ambientLfoInterval = null;
        this.isAmbientPlaying = false;

        // Dynamic Sprint Wind Rush State
        this.sprintWindSource = null;
        this.sprintWindFilter = null;
        this.sprintWindGain = null;
        this.sprintWindPanner = null;
        this.currentSprintWindVol = 0;
        this.isSprintWindActive = false;

        // Teleport Echo Network (Damped spatial delay loop) & Parametric Customizer
        this.teleportDelayNode = null;
        this.teleportFeedbackGain = null;
        this.teleportDampFilter = null;
        this.teleportParams = {
            preset: 'Default (Cyber Blink)',
            ...TELEPORT_PRESETS['Default (Cyber Blink)']
        };
        this._teleportFolder = null;
        this._teleportGuiControllers = null;
        this._isApplyingTeleportPreset = false;

        // Adaptive Device Tiering & Voice Limiting
        this.deviceTier = this.detectDeviceTier();
        this.maxSfxVoices = this.deviceTier === 'high' ? 16 : (this.deviceTier === 'mid' ? 10 : 6);
        this.activeVoices = [];

        // Cooldown Timers for Rapid Gameplay Actions
        this.lastSwooshTime = 0;
        this.lastFootstepTime = 0;
        this._activeSwooshGains = [];

        // Sword Swing Sound Profile ('original' | 'tonal' | 'crisp')
        this.swordSwingProfile = 'original';

        // Spatial Audio & Algorithmic Convolution Reverb State
        this.scene = null;
        this.camera = null;
        this.listener = null;
        this.reverb = null;
        this.reverbIn = null;
        this.currentEnvironment = 'open';
        this._wet = ENVIRONMENTS.open.wet;
        this.occlusionTest = null;
        this.occlusionInterval = 1 / 10; // 10 Hz checks
        this.buffers = new Map();
        this.activeSpatialVoices = new Set();
        this._loader = null;
        this._tmpPos = new THREE.Vector3();
        this._listenerPos = new THREE.Vector3();
        this._emitterPos = new THREE.Vector3();
        this._localTmp = new THREE.Vector3();
        this.eyeHeight = 1.7; // camera height above ground (metres) - used to place footsteps under the player
        this.ambientEmitters = [];
        this.sprintWindEmitters = [];
        this.sprintWindDelay = null;

        // Pre-allocated Zero-Allocation Footstep Panners (Left/Right) & Impulse Cache
        this.leftFootPanner = null;
        this.rightFootPanner = null;
        this._irCache = new Map();

        // Pre-rendered Procedural Melee Hit Buffers (populated in _initBuffers)
        this.lightHitBuffer = null;
        this.heavyHitBuffer = null;

        // SFX pack state (debris buffer, launch charge, boundary hum, wind-blade whizzers, exhaustion loop)
        this.debrisBuffer = null;
        this._launchCharge = null;
        this._boundary = null;
        this._whizzers = new Set();
        this._exhausted = false;
        this._exhaustTimer = 0;
        this._lastUiTime = -1;
        this._sfxCam = new THREE.Vector3();
        this._sfxPos = new THREE.Vector3();

        // Setup synchronous gesture unlock and iOS visibility recovery
        this._setupUnlockListeners();

        // EventBus Subscriptions (Zero-GC Decoupled Audio)
        this._eventUnsubs = null;
        this.initEventSubscriptions();
    }

    /**
     * Initializes subscriptions to GameEventBus events.
     * @param {GameEventBus} [bus=eventBus]
     */
    initEventSubscriptions(bus = eventBus) {
        if (!bus) return;
        this._eventUnsubs = [
            bus.on(GameEvents.PLAYER_FOOTSTEP, (kind, speedNorm, isLeftFoot, pos, isSprinting) => {
                this.playFootstep(kind, speedNorm, isLeftFoot, pos, isSprinting);
            }),
            bus.on(GameEvents.PLAYER_JUMP, (speedNorm) => {
                this.playJump(speedNorm);
            }),
            bus.on(GameEvents.PLAYER_LAND, (normImpact, opts) => {
                this.playLanding(normImpact, opts);
            }),
            bus.on(GameEvents.PLAYER_SLIDE, (intensity) => {
                this.playSlide(intensity);
            }),
            bus.on(GameEvents.PLAYER_DRAG, (intensity) => {
                this.playDrag(intensity);
            }),
            bus.on(GameEvents.SWORD_SWING, (speedRatio, forceCrisp) => {
                const pan = typeof forceCrisp === 'number' ? forceCrisp : 0;
                this.playSwordSwoosh(speedRatio, pan);
            }),
            bus.on(GameEvents.SWORD_HIT, (isHeavy, pos, occluded) => {
                this.playMeleeImpact(isHeavy, pos, occluded);
            }),
            bus.on(GameEvents.SWORD_CLASH, (intensityOrPos, pos, opts) => {
                if (typeof intensityOrPos === 'object' && intensityOrPos !== null) {
                    this.playSwordClash(0.95, intensityOrPos, pos);
                } else {
                    this.playSwordClash(intensityOrPos ?? 0.95, pos, opts);
                }
            }),
            bus.on(GameEvents.SWORD_SHEATHE, (opts) => {
                this.playSwordSheathe(opts);
            }),
            bus.on(GameEvents.SKILL_TELEPORT, (pos) => {
                if (pos !== null && pos !== undefined) {
                    this.playTeleport();
                }
            }),
            bus.on(GameEvents.SKILL_LAUNCH_LEAP, (dir) => {
                this.playLaunchLeap(dir);
            }),
            bus.on(GameEvents.BOUNDARY_PULSE, (proximity, panX) => {
                this.updateBoundaryPulse(proximity, panX);
            }),
            bus.on(GameEvents.STAMINA_EXHAUSTED, (isExhausted) => {
                this.setStaminaExhausted(isExhausted);
            })
        ];
    }

    /**
     * Detects hardware capability tier to dynamically scale voice polyphony & DSP complexity.
     */
    detectDeviceTier() {
        const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 4;
        const isMobile = (typeof navigator !== 'undefined' && navigator.userAgent) 
            ? /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) 
            : false;

        if (isMobile && cores <= 4) return 'low';
        if (isMobile || cores <= 4) return 'mid';
        return 'high';
    }

    /**
     * Set up listeners for the first user interaction and tab visibility changes.
     */
    _setupUnlockListeners() {
        if (typeof window === 'undefined') return;

        this._boundUnlock = () => {
            this.unlock();
        };

        window.addEventListener('pointerdown', this._boundUnlock, { once: true, capture: true });
        window.addEventListener('keydown', this._boundUnlock, { once: true, capture: true });

        // iOS Safari & Mobile background recovery: auto-resume suspended AudioContext on foreground
        this._boundVisibilityChange = () => {
            if (typeof document !== 'undefined' && !document.hidden && this.audioCtx && this.audioCtx.state === 'suspended') {
                this.audioCtx.resume().catch(() => {});
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', this._boundVisibilityChange);
        }
    }

    /**
     * Lazily instantiates and unlocks the AudioContext synchronously inside a user gesture.
     */
    unlock() {
        if (!this.audioCtx) {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) {
                console.warn('[AudioManager] Web Audio API is not supported in this browser.');
                return;
            }
            this.audioCtx = new AudioContextClass();
            this._initBusses();
            this._initBuffers();
            this._initTeleportEchoNetwork();
        }

        if (this.audioCtx.state === 'suspended') {
            this.audioCtx.resume().then(() => {
                this.isUnlocked = true;
            }).catch(() => {});
        } else if (this.audioCtx.state === 'running') {
            this.isUnlocked = true;
        }
    }

    /**
     * Safe helper to create a native StereoPannerNode with graceful fallback for legacy browsers.
     */
    _createPanner(pan = 0) {
        if (!this.audioCtx) return null;
        if (typeof this.audioCtx.createStereoPanner === 'function') {
            const panner = this.audioCtx.createStereoPanner();
            panner.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), this.audioCtx.currentTime);
            return panner;
        }
        // Fallback: regular gain node
        return this.audioCtx.createGain();
    }

    // =========================================================================
    // 3D EMITTER FACTORY (HRTF binaural panning for procedural sounds)
    // =========================================================================

    _spatialReady() {
        return !!(this.audioCtx && this.listener && this.camera && typeof this.audioCtx.createPanner === 'function');
    }

    /**
     * Creates a positioned output for a procedural sound. Connect the sound's last node to `.input`.
     *  - Spatial (initSpatial called): world-space HRTF PannerNode -> full 360 degrees incl. behind, above
     *    and below, distance rolloff, air-absorption lowpass on far sources, and a reverb send.
     *  - Fallback (no camera/listener yet): the old StereoPannerNode, so nothing breaks.
     * @param {object} o
     * @param {THREE.Vector3|THREE.Object3D} [o.position] world position (an Object3D is read once)
     * @param {THREE.Vector3} [o.local] position in camera space (-Z forward) for player-attached sounds
     * @param {number} [o.pan] stereo pan used by the fallback only
     * @param {AudioNode} [o.bus] destination bus (default sfxGain)
     * @param {number} [o.refDistance=2] @param {number} [o.maxDistance=60] @param {number} [o.rolloff=1.4]
     * @param {boolean} [o.reverb=true] @param {boolean} [o.airAbsorption=true]
     * @returns {{ input: AudioNode, isSpatial: boolean, setWorldPos: Function, dispose: Function }}
     */
    _createEmitter(o = {}) {
        const ctx = this.audioCtx;
        const bus = o.bus || this.sfxGain;
        const nodes = [];
        let disposed = false;
        const teardown = () => {
            if (disposed) return;
            disposed = true;
            for (const n of nodes) { try { n.disconnect(); } catch (e) {} }
        };
        // Deferred by default so the last HRTF block can finish; dispose(0) tears down immediately
        const dispose = (delayMs = 80) => (delayMs > 0 ? setTimeout(teardown, delayMs) : teardown());

        const pos = this._emitterPos;
        let hasPos = false;
        if (this._spatialReady()) {
            this.camera.updateWorldMatrix(true, false);
            if (o.position && o.position.isObject3D) {
                o.position.getWorldPosition(pos);
                hasPos = true;
            } else if (o.position) {
                pos.copy(o.position);
                hasPos = true;
            } else if (o.local) {
                pos.copy(o.local);
                this.camera.localToWorld(pos);
                hasPos = true;
            }
        }

        // Fallback: plain stereo pan
        if (!hasPos) {
            const p = this._createPanner(o.pan || 0);
            p.connect(bus);
            nodes.push(p);
            return { input: p, isSpatial: false, setWorldPos() {}, dispose };
        }

        const panner = ctx.createPanner();
        panner.panningModel = this.deviceTier === 'low' ? 'equalpower' : 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = o.refDistance ?? 2;
        panner.maxDistance = o.maxDistance ?? 60;
        panner.rolloffFactor = o.rolloff ?? 1.4;
        nodes.push(panner);

        const setWorldPos = (x, y, z) => {
            if (panner.positionX) {
                const t = ctx.currentTime;
                panner.positionX.setValueAtTime(x, t);
                panner.positionY.setValueAtTime(y, t);
                panner.positionZ.setValueAtTime(z, t);
            } else {
                panner.setPosition(x, y, z);
            }
        };
        if (panner.positionX) {
            panner.positionX.value = pos.x;
            panner.positionY.value = pos.y;
            panner.positionZ.value = pos.z;
        } else {
            panner.setPosition(pos.x, pos.y, pos.z);
        }

        // Air absorption: far sources lose treble
        let input = panner;
        if (o.airAbsorption !== false) {
            const d = pos.distanceTo(this.camera.getWorldPosition(this._listenerPos));
            if (d > 8) {
                const lp = ctx.createBiquadFilter();
                lp.type = 'lowpass';
                lp.frequency.value = Math.max(1800, 16000 * Math.exp(-d / 55));
                lp.connect(panner);
                nodes.push(lp);
                input = lp;
            }
        }

        panner.connect(bus);

        // Reverb send (post-panner, same as play3D)
        if (o.reverb !== false && this.reverbIn) {
            const send = ctx.createGain();
            send.gain.value = this._wet;
            panner.connect(send);
            send.connect(this.reverbIn);
            nodes.push(send);
        }

        return { input, isSpatial: true, setWorldPos, dispose };
    }

    /**
     * Keeps head-locked and listener-anchored emitters (ambient bed, sprint wind) glued to the player.
     * Called from update(). World positions follow the camera, orientation is handled by the AudioListener,
     * so turning your head rotates the whole soundfield.
     */
    _updateHeadLocked() {
        if (!this._spatialReady()) return;
        const cam = this.camera;

        if (this.ambientEmitters.length) {
            const lp = cam.getWorldPosition(this._listenerPos);
            for (const e of this.ambientEmitters) {
                if (e.emitter.isSpatial) {
                    e.emitter.setWorldPos(lp.x + e.offset.x, lp.y + e.offset.y, lp.z + e.offset.z);
                }
            }
        }

        for (let i = 0; i < this.sprintWindEmitters.length; i++) {
            const em = this.sprintWindEmitters[i];
            if (!em.isSpatial) continue;
            this._tmpPos.copy(SPRINT_EAR_OFFSETS[i]).applyMatrix4(cam.matrixWorld);
            em.setWorldPos(this._tmpPos.x, this._tmpPos.y, this._tmpPos.z);
        }
    }

    /**
     * Initializes persistent master and bus GainNodes.
     */
    _initBusses() {
        if (!this.audioCtx) return;

        // Master Limiter (DynamicsCompressorNode prevents digital DAC clipping when boosted 5x)
        this.masterLimiter = this.audioCtx.createDynamicsCompressor();
        this.masterLimiter.threshold.setValueAtTime(-1.0, this.audioCtx.currentTime);
        this.masterLimiter.knee.setValueAtTime(6.0, this.audioCtx.currentTime);
        this.masterLimiter.ratio.setValueAtTime(16.0, this.audioCtx.currentTime);
        this.masterLimiter.attack.setValueAtTime(0.002, this.audioCtx.currentTime);
        this.masterLimiter.release.setValueAtTime(0.12, this.audioCtx.currentTime);
        this.masterLimiter.connect(this.audioCtx.destination);

        // Slow-Mo Dynamic Low-Pass Filter (masterGain -> sloMoFilter -> masterLimiter, 20 kHz transparent at 1.0x)
        this.sloMoFilter = this.audioCtx.createBiquadFilter();
        this.sloMoFilter.type = 'lowpass';
        this.sloMoFilter.frequency.setValueAtTime(20000, this.audioCtx.currentTime);
        this.sloMoFilter.Q.setValueAtTime(0.85, this.audioCtx.currentTime);
        this.sloMoFilter.connect(this.masterLimiter);
        this._currentSloMoCutoff = 20000;

        // Master Gain -> Slow-Mo Filter -> Master Limiter -> Destination (100 on slider maps to 5.0 gain)
        const mLin = this._masterPct / 100;
        this.masterGain = this.audioCtx.createGain();
        this.masterGain.gain.setValueAtTime((mLin * mLin) * 5.0, this.audioCtx.currentTime);
        this.masterGain.connect(this.sloMoFilter);

        // SFX Bus -> Master
        const sLin = this._sfxPct / 100;
        this.sfxGain = this.audioCtx.createGain();
        this.sfxGain.gain.setValueAtTime(sLin * sLin, this.audioCtx.currentTime);
        this.sfxGain.connect(this.masterGain);

        // Ambient / Music Bus -> Master
        const aLin = this._ambientPct / 100;
        this.ambientGain = this.audioCtx.createGain();
        this.ambientGain.gain.setValueAtTime(aLin * aLin, this.audioCtx.currentTime);
        this.ambientGain.connect(this.masterGain);

        // Persistent Left/Right Stereo Panners for zero-allocation player footsteps
        this.leftFootPanner = this._createPanner(-0.22);
        this.rightFootPanner = this._createPanner(0.22);
        if (this.leftFootPanner) this.leftFootPanner.connect(this.sfxGain);
        if (this.rightFootPanner) this.rightFootPanner.connect(this.sfxGain);
    }

    /**
     * Pre-allocates reusable White and Pink noise buffers in RAM once at boot.
     * Prevents per-frame buffer allocations in the 60-144 Hz render loop.
     */
    _initBuffers() {
        if (!this.audioCtx) return;

        const sampleRate = this.audioCtx.sampleRate;
        const duration = 2.0; // 2-second shared noise loop
        const bufferSize = Math.floor(sampleRate * duration);

        // 1. White Noise Buffer (Uniform [-1, 1])
        this.whiteNoiseBuffer = this.audioCtx.createBuffer(1, bufferSize, sampleRate);
        const whiteData = this.whiteNoiseBuffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
            whiteData[i] = Math.random() * 2 - 1;
        }

        // 2. Pink Noise Buffer (Paul Kellet's filtered algorithm for -3dB/octave slope)
        this.pinkNoiseBuffer = this.audioCtx.createBuffer(1, bufferSize, sampleRate);
        const pinkData = this.pinkNoiseBuffer.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < bufferSize; i++) {
            const white = Math.random() * 2 - 1;
            b0 = 0.99886 * b0 + white * 0.0555179;
            b1 = 0.99332 * b1 + white * 0.0750759;
            b2 = 0.96900 * b2 + white * 0.1538520;
            b3 = 0.86650 * b3 + white * 0.3104856;
            b4 = 0.55000 * b4 + white * 0.5329522;
            b5 = -0.7616 * b5 - white * 0.0168980;
            pinkData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
            b6 = white * 0.115926;
        }

        // 3. Pre-render Procedural Melee Hit Buffers for zero-allocation 3D spatial playback
        this._initHitBuffers();
        this._initSfxBuffers();
    }

    /**
     * Synthesizes procedural melee hit impact audio buffers for zero-allocation 3D playback.
     */
    _initHitBuffers() {
        if (!this.audioCtx) return;
        const sampleRate = this.audioCtx.sampleRate;

        // Light hit buffer: 90ms duration
        this.lightHitBuffer = this._renderHitBuffer({
            duration: 0.09,
            startFreq: 125,
            endFreq: 35,
            peakThump: 0.70,
            peakCrack: 0.35,
            crackDuration: 0.035,
            sampleRate
        });

        // Heavy hit buffer: 140ms duration
        this.heavyHitBuffer = this._renderHitBuffer({
            duration: 0.14,
            startFreq: 150,
            endFreq: 35,
            peakThump: 0.90,
            peakCrack: 0.55,
            crackDuration: 0.045,
            sampleRate
        });
    }

    _renderHitBuffer({ duration, startFreq, endFreq, peakThump, peakCrack, crackDuration, sampleRate }) {
        const len = Math.floor(sampleRate * duration);
        const buf = this.audioCtx.createBuffer(1, len, sampleRate);
        const data = buf.getChannelData(0);

        let phase = 0;
        const dt = 1 / sampleRate;
        const attackSamples = Math.floor(sampleRate * 0.006); // 6ms attack

        for (let i = 0; i < len; i++) {
            const t = i * dt;
            const u = t / duration; // [0, 1]

            // Downward pitch bend exponential curve
            const freq = startFreq * Math.pow(endFreq / startFreq, u);
            phase += 2 * Math.PI * freq * dt;
            if (phase > 2 * Math.PI) phase -= 2 * Math.PI;

            // Triangle wave
            const normPhase = phase / (2 * Math.PI); // [0, 1]
            const tri = 2 * Math.abs(2 * (normPhase - Math.floor(normPhase + 0.5))) - 1;

            // Thump envelope
            let thumpEnv = 0;
            if (i < attackSamples) {
                thumpEnv = (i / attackSamples) * peakThump;
            } else {
                thumpEnv = peakThump * Math.exp(-5.5 * ((i - attackSamples) / (len - attackSamples)));
            }
            const thump = tri * thumpEnv;

            // Crack noise burst
            let crack = 0;
            if (t < crackDuration) {
                const crackEnv = (1 - t / crackDuration) * peakCrack;
                const white = (Math.random() * 2 - 1);
                crack = white * crackEnv;
            }

            // Sum and soft-clip to avoid any digital distortion
            const sample = thump + crack;
            data[i] = Math.tanh(sample);
        }

        return buf;
    }

    /**
     * Initializes the spatial feedback delay echo network for teleportation and large strikes.
     */
    _initTeleportEchoNetwork() {
        if (!this.audioCtx) return;

        const p = this.teleportParams;

        // Spatial delay
        this.teleportDelayNode = this.audioCtx.createDelay(0.5);
        this.teleportDelayNode.delayTime.setValueAtTime(p.delayTime, this.audioCtx.currentTime);

        // Feedback gain
        this.teleportFeedbackGain = this.audioCtx.createGain();
        this.teleportFeedbackGain.gain.setValueAtTime(p.echoEnabled ? p.feedback : 0.0001, this.audioCtx.currentTime);

        // Damping lowpass filter so each echo gets progressively darker and warmer
        this.teleportDampFilter = this.audioCtx.createBiquadFilter();
        this.teleportDampFilter.type = 'lowpass';
        this.teleportDampFilter.frequency.setValueAtTime(p.dampFreq, this.audioCtx.currentTime);

        // Feedback loop: Delay -> Filter -> FeedbackGain -> Delay
        this.teleportDelayNode.connect(this.teleportDampFilter);
        this.teleportDampFilter.connect(this.teleportFeedbackGain);
        this.teleportFeedbackGain.connect(this.teleportDelayNode);

        // Delay output routes to SFX bus
        this.teleportDampFilter.connect(this.sfxGain);
    }

    /**
     * Updates spatial delay feedback and filter cutoff dynamically in response to GUI changes.
     */
    updateTeleportEchoParams() {
        if (!this.audioCtx) return;
        const p = this.teleportParams;
        const now = this.audioCtx.currentTime;
        if (this.teleportDelayNode && this.teleportDelayNode.delayTime) {
            this.teleportDelayNode.delayTime.setValueAtTime(p.delayTime, now);
        }
        if (this.teleportFeedbackGain && this.teleportFeedbackGain.gain) {
            this.teleportFeedbackGain.gain.setValueAtTime(p.echoEnabled ? p.feedback : 0.0001, now);
        }
        if (this.teleportDampFilter && this.teleportDampFilter.frequency) {
            this.teleportDampFilter.frequency.setValueAtTime(p.dampFreq, now);
        }
    }

    /**
     * Applies a named preset to teleport parameters and updates controllers and audio nodes.
     * @param {string} presetName
     */
    applyTeleportPreset(presetName) {
        const preset = TELEPORT_PRESETS[presetName];
        if (!preset) return;
        this._isApplyingTeleportPreset = true;
        this.teleportParams.preset = presetName;
        Object.assign(this.teleportParams, preset);
        this.updateTeleportEchoParams();
        if (this._teleportGuiControllers) {
            this._teleportGuiControllers.forEach(c => {
                if (c && typeof c.updateDisplay === 'function') c.updateDisplay();
            });
        }
        this._isApplyingTeleportPreset = false;
    }

    /**
     * Attaches Teleport sound customization controls to the provided lil-gui instance.
     * @param {any} gui 
     * @returns {any} folder
     */
    addTeleportGui(gui) {
        if (!gui) return null;

        if (this._teleportFolder) {
            try { this._teleportFolder.destroy(); } catch (_) {}
            this._teleportFolder = null;
        }

        const folder = gui.addFolder('⚡ Teleport Sound Customizer');
        this._teleportFolder = folder;
        this._teleportGuiControllers = [];

        // Actions: Instant test & Presets
        const actions = {
            test: () => {
                this.unlock();
                this.playTeleport();
            },
            resetDefaults: () => {
                this.applyTeleportPreset('Default (Cyber Blink)');
            }
        };

        folder.add(actions, 'test').name('▶ Test Teleport Sound');

        const presetList = [...Object.keys(TELEPORT_PRESETS), 'Custom'];
        const presetCtrl = folder.add(this.teleportParams, 'preset', presetList).name('Preset').onChange(presetName => {
            if (presetName !== 'Custom') {
                this.applyTeleportPreset(presetName);
            }
        });
        this._teleportGuiControllers.push(presetCtrl);

        folder.add(actions, 'resetDefaults').name('↺ Reset Defaults');

        const onParamChange = () => {
            if (!this._isApplyingTeleportPreset) {
                this.teleportParams.preset = 'Custom';
                if (presetCtrl && typeof presetCtrl.updateDisplay === 'function') {
                    presetCtrl.updateDisplay();
                }
            }
        };

        // Master Envelope
        const masterFolder = folder.addFolder('Master Envelope');
        const c1 = masterFolder.add(this.teleportParams, 'masterVolume', 0.0, 2.5, 0.05).name('Master Vol').onChange(onParamChange);
        const c2 = masterFolder.add(this.teleportParams, 'duration', 0.03, 0.50, 0.01).name('Transient Dur (s)').onChange(onParamChange);
        this._teleportGuiControllers.push(c1, c2);

        // Sub-Bass Body (Vacuum Pop)
        const subFolder = folder.addFolder('Sub-Bass (Vacuum Pop)');
        const c3 = subFolder.add(this.teleportParams, 'subEnabled').name('Enabled').onChange(onParamChange);
        const c4 = subFolder.add(this.teleportParams, 'subVolume', 0.0, 2.0, 0.05).name('Volume').onChange(onParamChange);
        const c5 = subFolder.add(this.teleportParams, 'subStartFreq', 20, 250, 1).name('Start Freq (Hz)').onChange(onParamChange);
        const c6 = subFolder.add(this.teleportParams, 'subEndFreq', 50, 800, 5).name('End Freq (Hz)').onChange(onParamChange);
        const c7 = subFolder.add(this.teleportParams, 'subSweepTime', 0.01, 0.25, 0.005).name('Sweep Time (s)').onChange(onParamChange);
        this._teleportGuiControllers.push(c3, c4, c5, c6, c7);

        // High Shimmer (Noise Burst)
        const noiseFolder = folder.addFolder('High Shimmer (Noise)');
        const c8 = noiseFolder.add(this.teleportParams, 'noiseEnabled').name('Enabled').onChange(onParamChange);
        const c9 = noiseFolder.add(this.teleportParams, 'noiseVolume', 0.0, 2.0, 0.05).name('Volume').onChange(onParamChange);
        const c10 = noiseFolder.add(this.teleportParams, 'noiseStartFreq', 500, 12000, 100).name('Start Freq (Hz)').onChange(onParamChange);
        const c11 = noiseFolder.add(this.teleportParams, 'noiseEndFreq', 200, 6000, 50).name('End Freq (Hz)').onChange(onParamChange);
        const c12 = noiseFolder.add(this.teleportParams, 'noiseQ', 0.2, 15.0, 0.1).name('Resonance (Q)').onChange(onParamChange);
        this._teleportGuiControllers.push(c8, c9, c10, c11, c12);

        // Ethereal Harmonics (Chord)
        const chordFolder = folder.addFolder('Harmonics (Chord)');
        const c13 = chordFolder.add(this.teleportParams, 'chordEnabled').name('Enabled').onChange(onParamChange);
        const c14 = chordFolder.add(this.teleportParams, 'chordVolume', 0.0, 0.8, 0.01).name('Volume').onChange(onParamChange);
        const c15 = chordFolder.add(this.teleportParams, 'chordBaseFreq', 80, 1200, 5).name('Base Freq (Hz)').onChange(onParamChange);
        const c16 = chordFolder.add(this.teleportParams, 'chordPitchBend', 0.5, 2.0, 0.01).name('Pitch Bend Multi').onChange(onParamChange);
        const c17 = chordFolder.add(this.teleportParams, 'chordDuration', 0.04, 0.80, 0.01).name('Duration (s)').onChange(onParamChange);
        this._teleportGuiControllers.push(c13, c14, c15, c16, c17);

        // Spatial Echo & Feedback Delay Loop
        const echoFolder = folder.addFolder('Spatial Echo & Delay');
        const onEchoChange = () => {
            onParamChange();
            this.updateTeleportEchoParams();
        };
        const c18 = echoFolder.add(this.teleportParams, 'echoEnabled').name('Enabled').onChange(onEchoChange);
        const c19 = echoFolder.add(this.teleportParams, 'delayTime', 0.01, 0.45, 0.005).name('Delay Time (s)').onChange(onEchoChange);
        const c20 = echoFolder.add(this.teleportParams, 'feedback', 0.0, 0.95, 0.02).name('Feedback Gain').onChange(onEchoChange);
        const c21 = echoFolder.add(this.teleportParams, 'dampFreq', 200, 8000, 50).name('Damping Cutoff (Hz)').onChange(onEchoChange);
        this._teleportGuiControllers.push(c18, c19, c20, c21);

        folder.open();
        return folder;
    }

    /**
     * Tracks ephemeral audio nodes and enforces max voice polyphony via voice stealing.
     */
    _registerVoice(voice) {
        this.activeVoices.push(voice);
        if (this.activeVoices.length > this.maxSfxVoices) {
            const oldest = this.activeVoices.shift();
            if (oldest && typeof oldest.stop === 'function') {
                try { oldest.stop(); } catch (e) {}
            }
        }
    }

    _removeVoice(voice) {
        const idx = this.activeVoices.indexOf(voice);
        if (idx !== -1) {
            this.activeVoices.splice(idx, 1);
        }
    }

    // =========================================================================
    // VOLUME CONTROL (Logarithmic perceptual curve: linear^2)
    // =========================================================================

    setMasterVolume(percent) {
        const clamped = Math.max(0, Math.min(100, Number(percent)));
        if (!Number.isFinite(clamped)) return;
        this._masterPct = clamped;
        if (!this.masterGain || !this.audioCtx) return;
        const linear = clamped / 100;
        // 5x volume boost: 100 on the slider reaches 5.0 gain
        this.masterGain.gain.setValueAtTime((linear * linear) * 5.0, this.audioCtx.currentTime);
    }

    setSfxVolume(percent) {
        const clamped = Math.max(0, Math.min(100, Number(percent)));
        if (!Number.isFinite(clamped)) return;
        this._sfxPct = clamped;
        if (!this.sfxGain || !this.audioCtx) return;
        const linear = clamped / 100;
        this.sfxGain.gain.setValueAtTime(linear * linear, this.audioCtx.currentTime);
    }

    setAmbientVolume(percent) {
        const clamped = Math.max(0, Math.min(100, Number(percent)));
        if (!Number.isFinite(clamped)) return;
        this._ambientPct = clamped;
        if (!this.ambientGain || !this.audioCtx) return;
        const linear = clamped / 100;
        this.ambientGain.gain.setValueAtTime(linear * linear, this.audioCtx.currentTime);
    }

    setSwordSwingProfile(profile) {
        if (profile === 'original' || profile === 'tonal' || profile === 'crisp') {
            this.swordSwingProfile = profile;
        }
    }

    // =========================================================================
    // SPATIAL AUDIO, ALGORITHMIC REVERB & ACOUSTIC OCCLUSION
    // =========================================================================

    /**
     * Initializes Three.js 3D Positional Audio, procedural convolution reverb, and raycast occlusion.
     * @param {THREE.Scene} scene
     * @param {THREE.Camera} camera
     * @param {object} [opts]
     * @param {(from: THREE.Vector3, to: THREE.Vector3) => boolean} [opts.occlusionTest]
     * @param {Array<THREE.Object3D>} [opts.occluders]
     * @param {number} [opts.occlusionRate=10]
     */
    initSpatial(scene, camera, { occlusionTest = null, occluders = null, occlusionRate = 10 } = {}) {
        this.scene = scene;
        this.camera = camera;

        this.unlock();

        if (this.audioCtx) {
            THREE.AudioContext.setContext(this.audioCtx);
        }

        if (!this.listener) {
            this.listener = new THREE.AudioListener();
            camera.add(this.listener);

            // If audioCtx was not initialized, borrow context from listener
            if (!this.audioCtx) {
                this.audioCtx = this.listener.context;
                this._initBusses();
                this._initBuffers();
                this._initTeleportEchoNetwork();
            }

            // Route Three.js AudioListener gain through sfxGain so audio settings scale properly
            if (this.listener.gain && this.sfxGain) {
                try {
                    this.listener.gain.disconnect();
                } catch (e) {}
                this.listener.gain.connect(this.sfxGain);
            }
        } else if (this.listener.parent !== camera) {
            if (this.listener.parent) {
                try { this.listener.parent.remove(this.listener); } catch (_) {}
            }
            camera.add(this.listener);
        }

        // Reverb bus: positional sounds send into this, it feeds into the SFX bus
        if (!this.reverb && this.audioCtx) {
            this.reverb = this.audioCtx.createConvolver();
            this.reverbIn = this.audioCtx.createGain();
            this.reverbIn.connect(this.reverb);
            this.reverb.connect(this.sfxGain || this.masterGain);
            this.setEnvironment(this.currentEnvironment || 'open');
        }

        // Occlusion tester
        if (occlusionTest) {
            this.occlusionTest = occlusionTest;
        } else if (occluders) {
            this.setOccluders(occluders);
        }
        this.occlusionInterval = 1 / Math.max(1, occlusionRate);

        // An ambient bed started before initSpatial is stereo-only: rebuild it as a 360-degree HRTF bed
        if (this.isAmbientPlaying) {
            this.stopAmbientBreeze();
            this.startAmbientBreeze();
        }
    }

    setOccluders(occluders) {
        this.occlusionTest = raycastOcclusion(occluders);
    }

    setEnvironment(name) {
        const env = ENVIRONMENTS[name] ?? ENVIRONMENTS.open;
        this.currentEnvironment = name;
        if (this.reverb && this.audioCtx) {
            this.reverb.buffer = this._makeImpulse(env.decay);
        }
        this._wet = env.wet;
        const now = this.audioCtx ? this.audioCtx.currentTime : 0;
        for (const s of this.activeSpatialVoices) {
            if (s.send && s.send.gain && this.audioCtx) {
                s.send.gain.setValueAtTime(this._wet, now);
            }
        }
    }

    _makeImpulse(seconds) {
        if (!this.audioCtx) return null;
        if (!this._irCache) this._irCache = new Map();
        if (this._irCache.has(seconds)) return this._irCache.get(seconds);

        const rate = this.audioCtx.sampleRate;
        const len = Math.max(1, Math.floor(rate * seconds));
        const ir = this.audioCtx.createBuffer(2, len, rate);
        for (let c = 0; c < 2; c++) {
            const d = ir.getChannelData(c);
            for (let i = 0; i < len; i++) {
                d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
            }
        }
        this._irCache.set(seconds, ir);
        return ir;
    }

    async load(name, url) {
        if (!this._loader) this._loader = new THREE.AudioLoader();
        const buf = await this._loader.loadAsync(url);
        this.buffers.set(name, buf);
        return buf;
    }

    loadAll(map) {
        return Promise.all(Object.entries(map).map(([n, u]) => this.load(n, u)));
    }

    /**
     * Play a sound at a world position, or attached to a moving Object3D.
     * @param {string|AudioBuffer} bufferOrName
     * @param {THREE.Vector3|THREE.Object3D} target
     * @param {object} [o] { loop, volume, refDistance, maxDistance, rolloff, detune, distanceModel }
     * @returns {{ stop: () => void, audio: THREE.PositionalAudio }|null}
     */
    play3D(bufferOrName, target, o = {}) {
        if (!this.audioCtx || !this.listener) return null;

        let buffer = null;
        if (typeof bufferOrName === 'string') {
            buffer = this.buffers.get(bufferOrName);
        } else if (bufferOrName && typeof bufferOrName.duration === 'number') {
            buffer = bufferOrName;
        }

        if (!buffer) {
            console.warn(`[AudioManager] play3D: not loaded or invalid buffer:`, bufferOrName);
            return null;
        }

        let parent = null;
        let holder = null;
        if (target && target.isObject3D) {
            parent = target;
        } else if (target) {
            holder = new THREE.Object3D();
            holder.position.copy(target);
            if (this.scene) this.scene.add(holder);
            parent = holder;
        } else {
            console.warn(`[AudioManager] play3D: no target position or Object3D provided`);
            return null;
        }

        const audio = new THREE.PositionalAudio(this.listener);
        // Three.js defaults to HRTF; drop to cheaper equal-power on low-tier devices
        if (this.deviceTier === 'low' && audio.panner) audio.panner.panningModel = 'equalpower';
        audio.setBuffer(buffer);
        audio.setLoop(!!o.loop);
        audio.setRefDistance(o.refDistance ?? 3);
        audio.setMaxDistance(o.maxDistance ?? 100);
        audio.setRolloffFactor(o.rolloffFactor ?? o.rolloff ?? 1.2);
        audio.setDistanceModel(o.distanceModel ?? 'inverse');
        if (o.detune) audio.setDetune(o.detune);

        // Occlusion low-pass filter
        const lp = this.audioCtx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(20000, this.audioCtx.currentTime);
        audio.setFilter(lp);

        // Reverb send (post-panner so the reverb gets the spatialised signal)
        let send = null;
        if (this.reverbIn && audio.panner) {
            send = this.audioCtx.createGain();
            send.gain.setValueAtTime(this._wet, this.audioCtx.currentTime);
            audio.panner.connect(send);
            send.connect(this.reverbIn);
        }

        parent.add(audio);

        const baseVolume = o.volume ?? 1;
        const s = { audio, lp, send, baseVolume, holder, parent, timer: 0, occluded: false };

        const cleanup = () => {
            if (!this.activeSpatialVoices.has(s)) return;
            this.activeSpatialVoices.delete(s);
            if (send && audio.panner) {
                try { audio.panner.disconnect(send); } catch (e) {}
                try { send.disconnect(); } catch (e) {}
            }
            if (parent) {
                try { parent.remove(audio); } catch (e) {}
            }
            if (holder && this.scene) {
                try { this.scene.remove(holder); } catch (e) {}
            }
            try { audio.disconnect(); } catch (e) {}
            try { if (audio.gain) audio.gain.disconnect(); } catch (e) {}
        };

        s.cleanup = cleanup;
        audio.onEnded = function() {
            this.isPlaying = false;
            cleanup();
        };

        audio.setVolume(baseVolume);
        audio.play();
        this.activeSpatialVoices.add(s);

        // Voice cap on active 3D voices
        if (this.activeSpatialVoices.size > this.maxSfxVoices) {
            const oldest = this.activeSpatialVoices.values().next().value;
            if (oldest && oldest.audio && oldest.audio.isPlaying) {
                try { oldest.audio.stop(); } catch (e) {}
            }
            // stop() detaches onended in Three.js, so clean up explicitly or the voice leaks forever
            if (oldest && oldest.cleanup) oldest.cleanup();
        }

        return {
            audio,
            stop: () => {
                if (audio.isPlaying) {
                    try { audio.stop(); } catch (e) {}
                }
                cleanup();
            }
        };
    }

    /**
     * Call once per frame from the game animation loop.
     * Updates geometric acoustic occlusion at throttled intervals.
     */
    update(dt) {
        if (!this.audioCtx || this.audioCtx.state !== 'running') return;
        this._updateHeadLocked();
        this._updateSfx(dt);
        if (!this.occlusionTest || this.activeSpatialVoices.size === 0 || !this.listener) return;

        this.listener.getWorldPosition(this._listenerPos);

        for (const s of this.activeSpatialVoices) {
            s.timer += dt;
            if (s.timer < this.occlusionInterval) continue;
            s.timer = 0;

            s.audio.getWorldPosition(this._tmpPos);
            const occluded = !!this.occlusionTest(this._listenerPos, this._tmpPos);
            if (occluded === s.occluded) continue;
            s.occluded = occluded;

            const t = this.audioCtx.currentTime;
            if (s.lp && s.lp.frequency) {
                s.lp.frequency.setTargetAtTime(occluded ? 700 : 20000, t, 0.08);
            }
            if (s.audio && s.audio.gain && s.audio.gain.gain) {
                s.audio.gain.gain.setTargetAtTime(s.baseVolume * (occluded ? 0.35 : 1.0), t, 0.08);
            }
        }
    }

    // =========================================================================
    // RECIPE 1: HIGH-PITCHED KATANA SWOOSH & BLADE WHISTLE (Directional Stereo)
    // =========================================================================

    /**
     * Plays a procedural sword whoosh coupled to swing velocity.
     * Supports multiple sound profiles via Settings -> Audio ('original', 'tonal', 'crisp').
     * @param {number} angularSpeed - Magnitude of sword drag speed (e.g. 0.05 to 2.5+)
     * @param {number} [panX=0] - Left/right swing direction; places the whoosh in front-left/right of the head
     * @param {THREE.Vector3|THREE.Object3D} [position] - Optional world position (e.g. blade tip, enemy weapon)
     */
    playSwordSwoosh(angularSpeed = 0.5, panX = 0, position = null) {
        if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.whiteNoiseBuffer) return;

        const now = this.audioCtx.currentTime;
        const cooldown = (this.swordSwingProfile === 'tonal') ? 0.20 : 0.14;
        if (now - this.lastSwooshTime < cooldown) return;
        this.lastSwooshTime = now;

        // Graceful voice choke: duck previous swoosh tail to prevent stacking distortion
        if (this._activeSwooshGains && this._activeSwooshGains.length > 0) {
            for (let i = 0; i < this._activeSwooshGains.length; i++) {
                const g = this._activeSwooshGains[i];
                try {
                    g.gain.cancelScheduledValues(now);
                    g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
                    g.gain.linearRampToValueAtTime(0.0001, now + 0.025);
                } catch (e) {}
            }
            this._activeSwooshGains.length = 0;
        }

        const normalizedSpeed = Math.max(0.1, Math.min(3.0, angularSpeed));
        const speedNorm = (normalizedSpeed - 0.1) / 2.9; // [0, 1]

        // 3D placement: caller position, else in front of the head, offset toward the swing side
        const clampedPan = Math.max(-0.65, Math.min(0.65, panX));
        const emitter = this._createEmitter({
            position,
            local: this._localTmp.set(clampedPan * 1.8, -0.1, -0.9),
            pan: clampedPan,
            refDistance: position ? 3 : 1.5,
            rolloff: position ? 1.4 : 0
        });

        // --- PROFILE 1: TONAL (SINGING STEEL KATANA - DULLED & ATTENUATED) ---
        if (this.swordSwingProfile === 'tonal') {
            const duration = 0.36 - speedNorm * 0.06;
            const attackTime = 0.045 + speedNorm * 0.015;

            const panner = emitter.input;

            // Layer A: Low-mid body
            const bodySource = this.audioCtx.createBufferSource();
            bodySource.buffer = this.whiteNoiseBuffer;
            bodySource.playbackRate.setValueAtTime(0.70 + speedNorm * 0.18, now);

            const bodyFilter = this.audioCtx.createBiquadFilter();
            bodyFilter.type = 'bandpass';
            bodyFilter.Q.setValueAtTime(1.0, now);
            bodyFilter.frequency.setValueAtTime(160 + speedNorm * 70, now);
            bodyFilter.frequency.exponentialRampToValueAtTime(420 + speedNorm * 220, now + attackTime + 0.03);
            bodyFilter.frequency.exponentialRampToValueAtTime(180 + speedNorm * 60, now + duration);

            const bodyGain = this.audioCtx.createGain();
            bodyGain.gain.setValueAtTime(0.0001, now);
            bodyGain.gain.linearRampToValueAtTime(0.12 + speedNorm * 0.12, now + attackTime);
            bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            bodySource.connect(bodyFilter);
            bodyFilter.connect(bodyGain);
            bodyGain.connect(panner);
            bodySource.start(now);
            bodySource.stop(now + duration + 0.03);
            this._registerVoice(bodySource);

            // Layer B: Vortex whip (dulled and attenuated)
            const whipSource = this.audioCtx.createBufferSource();
            whipSource.buffer = this.whiteNoiseBuffer;
            whipSource.playbackRate.setValueAtTime(0.85 + speedNorm * 0.20, now);

            const whipFilter = this.audioCtx.createBiquadFilter();
            whipFilter.type = 'bandpass';
            whipFilter.Q.setValueAtTime(1.1, now);
            whipFilter.frequency.setValueAtTime(500 + speedNorm * 180, now);
            whipFilter.frequency.exponentialRampToValueAtTime(900 + speedNorm * 350, now + attackTime + 0.02);
            whipFilter.frequency.exponentialRampToValueAtTime(600 + speedNorm * 180, now + duration);

            const whipGain = this.audioCtx.createGain();
            whipGain.gain.setValueAtTime(0.0001, now);
            whipGain.gain.linearRampToValueAtTime(0.08 + speedNorm * 0.10, now + attackTime * 0.85);
            whipGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            whipSource.connect(whipFilter);
            whipFilter.connect(whipGain);
            whipGain.connect(panner);
            whipSource.start(now);
            whipSource.stop(now + duration + 0.03);
            this._registerVoice(whipSource);

            // Layer C: Subtle singing inharmonic steel cluster (gentle warmth)
            const baseNote = 460 + speedNorm * 180;
            const partials = [
                { freq: baseNote, gain: 0.035 },
                { freq: baseNote * 2.12, gain: 0.018 },
                { freq: baseNote * 3.92, gain: 0.008 }
            ];
            const tonalGain = this.audioCtx.createGain();
            tonalGain.gain.setValueAtTime(0.0001, now);
            tonalGain.gain.linearRampToValueAtTime(0.20 + speedNorm * 0.10, now + attackTime + 0.02);
            tonalGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.90);
            tonalGain.connect(panner);
            this._activeSwooshGains.push(bodyGain, whipGain, tonalGain);

            const oscList = [];
            partials.forEach(p => {
                const osc = this.audioCtx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(p.freq * 0.98, now);
                osc.frequency.exponentialRampToValueAtTime(p.freq * 1.03, now + attackTime + 0.02);
                osc.frequency.exponentialRampToValueAtTime(p.freq * 0.96, now + duration);
                const pGain = this.audioCtx.createGain();
                pGain.gain.setValueAtTime(p.gain, now);
                osc.connect(pGain);
                pGain.connect(tonalGain);
                osc.start(now);
                osc.stop(now + duration + 0.03);
                this._registerVoice(osc);
                oscList.push(osc);
            });

            bodySource.onended = () => {
                this._removeVoice(bodySource);
                bodySource.disconnect();
                bodyFilter.disconnect();
                bodyGain.disconnect();
            };
            whipSource.onended = () => {
                this._removeVoice(whipSource);
                whipSource.disconnect();
                whipFilter.disconnect();
                whipGain.disconnect();
            };
            setTimeout(() => {
                oscList.forEach(osc => {
                    this._removeVoice(osc);
                    osc.disconnect();
                });
                tonalGain.disconnect();
                emitter.dispose();
            }, (duration + 0.06) * 1000);
            return;
        }

        // --- PROFILE 2: CRISP (HIGH-PITCH ANIME SLICE - MODERATED & DULLED) ---
        if (this.swordSwingProfile === 'crisp') {
            const startFreq = 260 + speedNorm * 120;
            const endFreq = 650 + speedNorm * 450;
            const qFactor = 1.5 + speedNorm * 0.4;
            const duration = 0.14 - speedNorm * 0.03;

            const source = this.audioCtx.createBufferSource();
            source.buffer = this.whiteNoiseBuffer;
            source.playbackRate.setValueAtTime(0.82 + speedNorm * 0.20, now);

            const filter = this.audioCtx.createBiquadFilter();
            filter.type = 'bandpass';
            filter.Q.setValueAtTime(qFactor, now);
            filter.frequency.setValueAtTime(startFreq, now);
            filter.frequency.exponentialRampToValueAtTime(endFreq, now + duration * 0.55);
            filter.frequency.exponentialRampToValueAtTime(Math.max(120, endFreq * 0.45), now + duration);

            const gain = this.audioCtx.createGain();
            const peakVol = (0.12 + speedNorm * 0.16);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(peakVol, now + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            source.connect(filter);
            filter.connect(gain);
            gain.connect(emitter.input);
            this._activeSwooshGains.push(gain);

            source.start(now);
            source.stop(now + duration + 0.02);
            this._registerVoice(source);
            source.onended = () => {
                this._removeVoice(source);
                source.disconnect();
                filter.disconnect();
                gain.disconnect();
                emitter.dispose();
            };
            return;
        }

        // --- PROFILE 3: ORIGINAL (THE FIRST IMPLEMENTATION - DEFAULT: DULLED & LOWERED) ---
        // Velocity-coupled bandpass white noise sweep (140 Hz -> 380 Hz / 800 Hz)
        const startFreq = 140 + speedNorm * 80;
        const endFreq = 380 + speedNorm * 420;
        const qFactor = 1.0 + speedNorm * 0.35;
        const duration = 0.16 - speedNorm * 0.03; // 130ms to 160ms

        const source = this.audioCtx.createBufferSource();
        source.buffer = this.whiteNoiseBuffer;
        source.playbackRate.setValueAtTime(0.70 + speedNorm * 0.18, now);

        const filter = this.audioCtx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.Q.setValueAtTime(qFactor, now);
        filter.frequency.setValueAtTime(startFreq, now);
        filter.frequency.exponentialRampToValueAtTime(endFreq, now + duration * 0.55);
        filter.frequency.exponentialRampToValueAtTime(Math.max(70, endFreq * 0.45), now + duration);

        const gain = this.audioCtx.createGain();
        const peakVol = (0.10 + speedNorm * 0.16);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peakVol, now + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        source.connect(filter);
        filter.connect(gain);
        gain.connect(emitter.input);
        this._activeSwooshGains.push(gain);

        source.start(now);
        source.stop(now + duration + 0.02);

        this._registerVoice(source);
        source.onended = () => {
            this._removeVoice(source);
            source.disconnect();
            filter.disconnect();
            gain.disconnect();
            emitter.dispose();
        };
    }

    // =========================================================================
    // RECIPE 2: KATANA STEEL RESONANCE & PARRY RING ("Shiiing!")
    // =========================================================================

    /**
     * Plays a high-carbon steel ring using inharmonic modal resonance.
     * @param {number} intensity - Strike intensity / chime volume (0.1 to 1.0)
     * @param {THREE.Vector3|THREE.Object3D} [position] - Optional world position of the blade contact
     */
    playKatanaChime(intensity = 0.5, position = null) {
        if (!this.audioCtx || this.audioCtx.state !== 'running') return;

        const now = this.audioCtx.currentTime;
        const masterVolume = Math.max(0.1, Math.min(1.0, intensity));

        const emitter = this._createEmitter({
            position,
            local: this._localTmp.set(0.25, -0.05, -1.0),
            refDistance: position ? 3 : 1.5,
            rolloff: position ? 1.2 : 0
        });

        // Highpass filter to eliminate lower rumble and isolate chime
        const hpFilter = this.audioCtx.createBiquadFilter();
        hpFilter.type = 'highpass';
        hpFilter.frequency.setValueAtTime(1400, now);

        const envelopeGain = this.audioCtx.createGain();
        envelopeGain.gain.setValueAtTime(0.0001, now);
        envelopeGain.gain.linearRampToValueAtTime(masterVolume * 0.35, now + 0.003); // 3ms attack
        envelopeGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.4); // 1.4s crystalline decay

        // Inharmonic metallic sine bank (2400 Hz, 4850 Hz, 7220 Hz)
        const partials = [
            { freq: 2400, gain: 0.40 },
            { freq: 4850, gain: 0.22 },
            { freq: 7220, gain: 0.12 }
        ];

        const oscList = [];
        partials.forEach(p => {
            const osc = this.audioCtx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(p.freq, now);

            const pGain = this.audioCtx.createGain();
            pGain.gain.setValueAtTime(p.gain, now);

            osc.connect(pGain);
            pGain.connect(hpFilter);

            osc.start(now);
            osc.stop(now + 1.45);
            oscList.push(osc);
            this._registerVoice(osc);
        });

        hpFilter.connect(envelopeGain);
        envelopeGain.connect(emitter.input);

        setTimeout(() => {
            oscList.forEach(osc => {
                this._removeVoice(osc);
                osc.disconnect();
            });
            hpFilter.disconnect();
            envelopeGain.disconnect();
            emitter.dispose(0);
        }, 1500);
    }

    // =========================================================================
    // RECIPE 3: BIOMECHANICAL MEADOW FOOTSTEPS (Alternating Stereo Foot Plants)
    // =========================================================================

    /**
     * Plays a grass compression footstep burst with alternating stereo imaging.
     * @param {string} surface - Surface type ('grass', 'earth')
     * @param {number} speedNorm - Player movement speed factor [0, 1]
     * @param {boolean} isLeftFoot - True for left foot plant, false for right
     * @param {THREE.Vector3|THREE.Object3D} [position] - World position for other characters' steps (enemies, NPCs)
     * @param {boolean} [isSprinting=false] - Whether character is actively sprinting
     * @param {object} [tuning=null] - Optional runtime tuning overrides (from moveParams)
     */
    playFootstep(surface = 'grass', speedNorm = 0.5, isLeftFoot = true, position = null, isSprinting = false, tuning = null) {
        if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.pinkNoiseBuffer) return;

        const now = this.audioCtx.currentTime;
        // Player steps are rate-limited; steps at a world position are independent voices
        if (!position) {
            const minInterval = isSprinting ? 0.055 : 0.12; // Snappier retrigger guard for rapid sprint cadence (up to 25.0 rad/s)
            if (now - this.lastFootstepTime < minInterval) return;
            this.lastFootstepTime = now;
        }

        const duration = isSprinting ? 0.035 : 0.042; // Snappier high-velocity strike when sprinting
        const source = this.audioCtx.createBufferSource();
        source.buffer = this.pinkNoiseBuffer;

        // Subtle randomized pitch jitter prevents robotic repetition
        const pitchJitter = 0.95 + Math.random() * 0.10;
        source.playbackRate.setValueAtTime(pitchJitter, now);

        // Lowpass filter shaped for surface compression
        const filter = this.audioCtx.createBiquadFilter();
        filter.type = 'lowpass';
        // Base cutoff: 580-720 Hz walking (soft stalk compression), 950-1350 Hz sprinting (sharp turf scuff)
        const baseCutoff = isSprinting ? (950 + speedNorm * 300) : (580 + speedNorm * 140);
        const cutoffJitter = baseCutoff + (Math.random() * 80 - 40);
        filter.frequency.setValueAtTime(cutoffJitter, now);

        const gain = this.audioCtx.createGain();
        // Volume: walking is calibrated (~1.0), sprinting is heavy (~1.5)
        const baseVol = isSprinting 
            ? ((tuning && tuning.sprintFootstepVol !== undefined) ? tuning.sprintFootstepVol : 1.5)
            : ((tuning && tuning.walkFootstepVol !== undefined) ? tuning.walkFootstepVol : 1.0);
        const speedScale = isSprinting ? (0.75 + 0.25 * speedNorm) : (0.65 + 0.35 * speedNorm);
        const stepVol = baseVol * speedScale;

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(stepVol, now + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        source.connect(filter);
        filter.connect(gain);

        // Procedural sub-bass bodyweight impact thump (only on heavy sprint strikes)
        let subOsc = null;
        let subGain = null;
        const bassThumpStrength = (tuning && tuning.sprintBassThump !== undefined) ? tuning.sprintBassThump : 1.0;
        if (isSprinting && bassThumpStrength > 0.001) {
            try {
                subOsc = this.audioCtx.createOscillator();
                subGain = this.audioCtx.createGain();
                subOsc.type = 'sine';
                // Pitch drops rapidly: 110 Hz down to 45 Hz simulating ground inertia absorption
                subOsc.frequency.setValueAtTime(110, now);
                subOsc.frequency.exponentialRampToValueAtTime(45, now + 0.035);

                const subVol = bassThumpStrength * (0.8 + 0.2 * speedNorm);
                subGain.gain.setValueAtTime(0.0001, now);
                subGain.gain.linearRampToValueAtTime(subVol, now + 0.003);
                subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

                subOsc.connect(subGain);
            } catch (e) {
                subOsc = null;
                subGain = null;
            }
        }

        if (position) {
            // World entity / enemy step: full 3D HRTF emitter
            const emitter = this._createEmitter({ position, refDistance: 3, maxDistance: 45, rolloff: 1.6 });
            gain.connect(emitter.input);
            if (subGain) subGain.connect(emitter.input);

            source.start(now);
            source.stop(now + duration + 0.01);
            if (subOsc) {
                subOsc.start(now);
                subOsc.stop(now + 0.040);
            }
            this._registerVoice(source);
            source.onended = () => {
                this._removeVoice(source);
                source.disconnect();
                filter.disconnect();
                gain.disconnect();
                if (subOsc) {
                    try { subOsc.disconnect(); subGain.disconnect(); } catch (_) {}
                }
                emitter.dispose();
            };
        } else {
            // Player's own step: zero-allocation persistent panner
            const panner = (isLeftFoot ? this.leftFootPanner : this.rightFootPanner) || this.sfxGain;
            gain.connect(panner);
            if (subGain) subGain.connect(panner);

            source.start(now);
            source.stop(now + duration + 0.01);
            if (subOsc) {
                subOsc.start(now);
                subOsc.stop(now + 0.040);
            }
            this._registerVoice(source);
            source.onended = () => {
                this._removeVoice(source);
                source.disconnect();
                filter.disconnect();
                gain.disconnect();
                if (subOsc) {
                    try { subOsc.disconnect(); subGain.disconnect(); } catch (_) {}
                }
            };
        }
    }

    // =========================================================================
    // RECIPE 4: TELEPORT / DASH-JUMP WARP (Spatial Ping-Pong Delay Echo)
    // =========================================================================

    /**
     * Plays a visceral vacuum pop accompanied by an ethereal spatial ping-pong echo tail.
     * Fully parameterized via this.teleportParams and customizer GUI.
     */
    playTeleport() {
        if (!this.audioCtx || this.audioCtx.state !== 'running') return;

        const p = this.teleportParams || TELEPORT_PRESETS['Default (Cyber Blink)'];
        const now = this.audioCtx.currentTime;
        const masterVol = Math.max(0, p.masterVolume ?? 1.0);
        const duration = Math.max(0.02, p.duration ?? 0.13);

        // 1. Sub-Bass Body: rapid upward pitch bend for vacuum suction
        if (p.subEnabled && (p.subVolume ?? 0.55) > 0.001) {
            const subVol = (p.subVolume ?? 0.55) * masterVol;
            const startF = Math.max(20, p.subStartFreq ?? 75);
            const endF = Math.max(20, p.subEndFreq ?? 340);
            const sweepTime = Math.max(0.01, p.subSweepTime ?? 0.07);

            const subOsc = this.audioCtx.createOscillator();
            subOsc.type = 'sine';
            subOsc.frequency.setValueAtTime(startF, now);
            subOsc.frequency.exponentialRampToValueAtTime(endF, now + sweepTime);

            const subGain = this.audioCtx.createGain();
            subGain.gain.setValueAtTime(0.0001, now);
            subGain.gain.linearRampToValueAtTime(subVol, now + 0.015);
            subGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            subOsc.connect(subGain);
            subGain.connect(this.sfxGain);

            // Feed sub punch into the echo delay network
            if (p.echoEnabled && this.teleportDelayNode) {
                subGain.connect(this.teleportDelayNode);
            }

            subOsc.start(now);
            subOsc.stop(now + duration + 0.01);
            this._registerVoice(subOsc);

            subOsc.onended = () => {
                this._removeVoice(subOsc);
                subOsc.disconnect();
                subGain.disconnect();
            };
        }

        // 2. High Shimmer: falling bandpass noise burst
        if (p.noiseEnabled && (p.noiseVolume ?? 0.35) > 0.001 && this.whiteNoiseBuffer) {
            const noiseVol = (p.noiseVolume ?? 0.35) * masterVol;
            const startF = Math.max(100, p.noiseStartFreq ?? 3600);
            const endF = Math.max(100, p.noiseEndFreq ?? 1200);
            const q = Math.max(0.1, p.noiseQ ?? 3.2);

            const noiseSource = this.audioCtx.createBufferSource();
            noiseSource.buffer = this.whiteNoiseBuffer;

            const noiseFilter = this.audioCtx.createBiquadFilter();
            noiseFilter.type = 'bandpass';
            noiseFilter.Q.setValueAtTime(q, now);
            noiseFilter.frequency.setValueAtTime(startF, now);
            noiseFilter.frequency.exponentialRampToValueAtTime(endF, now + duration);

            const noiseGain = this.audioCtx.createGain();
            noiseGain.gain.setValueAtTime(0.0001, now);
            noiseGain.gain.linearRampToValueAtTime(noiseVol, now + 0.012);
            noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            noiseSource.connect(noiseFilter);
            noiseFilter.connect(noiseGain);
            noiseGain.connect(this.sfxGain);

            // Feed high shimmer into the echo delay network for that shimmering dimensional tail
            if (p.echoEnabled && this.teleportDelayNode) {
                noiseGain.connect(this.teleportDelayNode);
            }

            noiseSource.start(now);
            noiseSource.stop(now + duration + 0.01);
            this._registerVoice(noiseSource);

            noiseSource.onended = () => {
                this._removeVoice(noiseSource);
                noiseSource.disconnect();
                noiseFilter.disconnect();
                noiseGain.disconnect();
            };
        }

        // 3. Ethereal Tonal Shimmer: harmonic open-fifth chord feeding into echo delay
        if (p.chordEnabled && (p.chordVolume ?? 0.09) > 0.001) {
            const chordVol = (p.chordVolume ?? 0.09) * masterVol;
            const baseF = Math.max(40, p.chordBaseFreq ?? 329.6);
            const pitchBend = Math.max(0.1, p.chordPitchBend ?? 1.08);
            const chordDur = Math.max(0.05, p.chordDuration ?? 0.16);
            const teleportNotes = [baseF, baseF * 1.49848, baseF * 2.0];

            const chordGain = this.audioCtx.createGain();
            chordGain.gain.setValueAtTime(0.0001, now);
            chordGain.gain.linearRampToValueAtTime(chordVol, now + 0.025);
            chordGain.gain.exponentialRampToValueAtTime(0.0001, now + chordDur);
            chordGain.connect(this.sfxGain);
            if (p.echoEnabled && this.teleportDelayNode) {
                chordGain.connect(this.teleportDelayNode);
            }

            const chordOscs = [];
            teleportNotes.forEach(freq => {
                const osc = this.audioCtx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now);
                osc.frequency.exponentialRampToValueAtTime(freq * pitchBend, now + Math.min(chordDur, 0.08));
                osc.connect(chordGain);
                osc.start(now);
                osc.stop(now + chordDur + 0.02);
                this._registerVoice(osc);
                chordOscs.push(osc);
            });

            setTimeout(() => {
                chordOscs.forEach(o => {
                    this._removeVoice(o);
                    o.disconnect();
                });
                chordGain.disconnect();
            }, Math.round((chordDur + 0.06) * 1000));
        }
    }

    // =========================================================================
    // RECIPE 5: 360° AMBIENT MEADOW BREEZE (Ring of Decorrelated HRTF Wind Emitters)
    // =========================================================================

    /**
     * Starts a continuous warm wind bed built from several decorrelated noise emitters spread around the
     * listener (front, back, sides, some above). They are world-axis anchored, so turning your head
     * rotates the whole bed, and slow per-emitter gusts make the wind seem to travel around you.
     * Falls back to a stereo spread if initSpatial() has not been called yet.
     */
    startAmbientBreeze() {
        if (!this.audioCtx || this.isAmbientPlaying || !this.pinkNoiseBuffer) return;
        this.isAmbientPlaying = true;

        const ctx = this.audioCtx;
        const now = ctx.currentTime;

        // Shared fade-in / level (soft 3.0s fade to warm background volume 0.075)
        this.ambientGainNode = ctx.createGain();
        this.ambientGainNode.gain.setValueAtTime(0.0001, now);
        this.ambientGainNode.gain.linearRampToValueAtTime(0.075, now + 3.0);
        this.ambientGainNode.connect(this.ambientGain);

        const count = this.deviceTier === 'high' ? 4 : (this.deviceTier === 'mid' ? 3 : 2);
        const bufDur = this.pinkNoiseBuffer.duration;
        const ready = this._spatialReady();
        if (ready) this.camera.getWorldPosition(this._listenerPos);

        this.ambientEmitters = [];
        for (let i = 0; i < count; i++) {
            // Evenly spread around the compass with jittered radius/height so it is not a perfect ring
            const az = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.6;
            const radius = 9 + Math.random() * 6;
            const offset = new THREE.Vector3(Math.sin(az) * radius, 0.5 + Math.random() * 3.5, Math.cos(az) * radius);

            // Each emitter has its own noise read-head + filters so the channels are uncorrelated
            const src = ctx.createBufferSource();
            src.buffer = this.pinkNoiseBuffer;
            src.loop = true;
            src.playbackRate.setValueAtTime(0.95 + Math.random() * 0.10, now);

            // Dual-pole steep lowpass filtering to eliminate mid/high treble hiss
            const f1 = ctx.createBiquadFilter();
            f1.type = 'lowpass';
            f1.frequency.setValueAtTime(260, now);
            f1.Q.setValueAtTime(1.0, now);

            const f2 = ctx.createBiquadFilter();
            f2.type = 'lowpass';
            f2.frequency.setValueAtTime(360, now);
            f2.Q.setValueAtTime(0.7, now);

            const base = 1 / Math.sqrt(count); // keeps total level constant regardless of emitter count
            const gust = ctx.createGain();
            gust.gain.setValueAtTime(base, now);

            const emitter = this._createEmitter({
                position: ready ? new THREE.Vector3().copy(this._listenerPos).add(offset) : offset,
                pan: Math.sin(az) * 0.7, // fallback stereo spread
                bus: this.ambientGainNode,
                reverb: false,
                airAbsorption: false,
                refDistance: 25,
                rolloff: 0
            });

            src.connect(f1);
            f1.connect(f2);
            f2.connect(gust);
            gust.connect(emitter.input);
            src.start(now, Math.random() * bufDur);

            this.ambientEmitters.push({ src, f1, f2, gust, emitter, offset, base, phase: Math.random() * Math.PI * 2 });
        }

        // Low-power devices skip live LFO parameter sweeps to save CPU
        if (this.deviceTier !== 'low') {
            let lfoPhase = 0;
            const lfoSpeed = (Math.PI * 2) / 10.0; // Slow 10-second breath cycle
            this.ambientLfoInterval = setInterval(() => {
                if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.isAmbientPlaying) return;
                lfoPhase += lfoSpeed * 0.1;
                const ct = this.audioCtx.currentTime;
                for (const e of this.ambientEmitters) {
                    const p = lfoPhase + e.phase;
                    // Warm cutoff drifts 200-380 Hz
                    e.f1.frequency.linearRampToValueAtTime(290 + Math.sin(p) * 90, ct + 0.1);
                    // Gusts swell/fade at different times per emitter, so wind seems to move around you
                    e.gust.gain.linearRampToValueAtTime(e.base * (0.8 + 0.2 * Math.sin(p * 0.7)), ct + 0.1);
                }
            }, 100);
        }
    }

    /**
     * Stops the continuous ambient breeze.
     */
    stopAmbientBreeze() {
        if (!this.isAmbientPlaying) return;
        this.isAmbientPlaying = false;

        if (this.ambientLfoInterval) {
            clearInterval(this.ambientLfoInterval);
            this.ambientLfoInterval = null;
        }

        for (const e of this.ambientEmitters) {
            try { e.src.stop(); } catch (err) {}
            try { e.src.disconnect(); } catch (err) {}
            try { e.f1.disconnect(); } catch (err) {}
            try { e.f2.disconnect(); } catch (err) {}
            try { e.gust.disconnect(); } catch (err) {}
            e.emitter.dispose(0);
        }
        this.ambientEmitters = [];

        if (this.ambientGainNode) {
            this.ambientGainNode.disconnect();
            this.ambientGainNode = null;
        }
    }

    // =========================================================================
    // DYNAMIC SPRINT & FORWARD MOVEMENT WIND RUSH (High-Immersion Speed Layer)
    // =========================================================================

    /**
     * Dynamically updates the sprint & airborne wind rushing past the player's ears,
     * with subtle directional ear balance panning during mid-air banks & slides.
     * @param {number} speedNorm - Normalized ground speed [0, 1+]
     * @param {boolean} isActuallySprinting - Whether the player is actively sprinting on ground
     * @param {number} deltaTime - Frame delta time
     * @param {number} [airSpeedNorm=0] - Normalized 3D airborne speed [0, 1+] (dives, launches, AirBorne dashes)
     * @param {number} [lateralPan=0] - Camera-relative lateral velocity pan [-1 = left, +1 = right]
     */
    updateMovementAudio(speedNorm = 0, isActuallySprinting = false, deltaTime = 0.016, airSpeedNorm = 0, lateralPan = 0) {
        if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.pinkNoiseBuffer) return;

        // Lazy initialize the sprint wind stream once
        if (!this.isSprintWindActive) {
            this._initSprintWindStream();
        }
        if (!this.sprintWindGain || !this.sprintWindFilter) return;

        // Target volume swells during fast ground sprint OR high-speed airborne flight/dives/dashes
        const groundWind = (isActuallySprinting && speedNorm > 0.2)
            ? Math.min(0.16, (speedNorm - 0.2) * 0.20)
            : 0.0;
        const airWind = (airSpeedNorm > 0.25)
            ? Math.min(0.19, (airSpeedNorm - 0.25) * 0.24)
            : 0.0;
        const targetVol = Math.max(0.0001, Math.max(groundWind, airWind));

        // Smooth volume interpolation (avoids audio popping)
        const lerpSpeed = targetVol > this.currentSprintWindVol ? 8.0 : 6.0;
        this.currentSprintWindVol += (targetVol - this.currentSprintWindVol) * Math.min(1.0, lerpSpeed * deltaTime);

        const now = this.audioCtx.currentTime;
        this.sprintWindGain.gain.setValueAtTime(Math.max(0.0001, this.currentSprintWindVol), now);

        // Filter cutoff swells with velocity (220 Hz to 560 Hz during high-speed dives/dashes)
        const effSpeed = Math.max(speedNorm, airSpeedNorm * 1.15);
        const targetCutoff = Math.min(580, 220 + (effSpeed * 260));
        this.sprintWindFilter.frequency.setValueAtTime(targetCutoff, now);

        // Subtle directional stereo wind bias when banking/cutting laterally mid-air or sliding
        if (this.sprintWindLeftGain && this.sprintWindRightGain) {
            const clampedPan = Math.max(-1.0, Math.min(1.0, lateralPan || 0));
            const targetPan = clampedPan * 0.28;
            this.currentSprintWindPan = (this.currentSprintWindPan || 0) + (targetPan - (this.currentSprintWindPan || 0)) * Math.min(1.0, 10.0 * deltaTime);
            this.sprintWindLeftGain.gain.setValueAtTime(1.0 - this.currentSprintWindPan, now);
            this.sprintWindRightGain.gain.setValueAtTime(1.0 + this.currentSprintWindPan, now);
        }
    }

    _initSprintWindStream() {
        if (!this.audioCtx || !this.pinkNoiseBuffer) return;
        this.isSprintWindActive = true;

        const ctx = this.audioCtx;
        const now = ctx.currentTime;
        this.sprintWindSource = ctx.createBufferSource();
        this.sprintWindSource.buffer = this.pinkNoiseBuffer;
        this.sprintWindSource.loop = true;

        this.sprintWindFilter = ctx.createBiquadFilter();
        this.sprintWindFilter.type = 'lowpass';
        this.sprintWindFilter.frequency.setValueAtTime(220, now);
        this.sprintWindFilter.Q.setValueAtTime(1.4, now);

        this.sprintWindGain = ctx.createGain();
        this.sprintWindGain.gain.setValueAtTime(0.0001, now);
        this.currentSprintWindVol = 0.0001;
        this.currentSprintWindPan = 0.0;

        this.sprintWindLeftGain = ctx.createGain();
        this.sprintWindLeftGain.gain.setValueAtTime(1.0, now);
        this.sprintWindRightGain = ctx.createGain();
        this.sprintWindRightGain.gain.setValueAtTime(1.0, now);

        // Two head-locked HRTF emitters just outside each ear. The right branch is delayed ~11 ms so the
        // two sides decorrelate into a wide rushing envelope instead of a centre blob.
        const mk = (i) => this._createEmitter({
            local: SPRINT_EAR_OFFSETS[i],
            pan: i === 0 ? -0.6 : 0.6,
            refDistance: 1,
            rolloff: 0,
            reverb: false,
            airAbsorption: false
        });
        const left = mk(0);
        const right = mk(1);
        this.sprintWindEmitters = [left, right];

        this.sprintWindDelay = ctx.createDelay(0.05);
        this.sprintWindDelay.delayTime.setValueAtTime(0.011, now);

        this.sprintWindSource.connect(this.sprintWindFilter);
        this.sprintWindFilter.connect(this.sprintWindGain);
        this.sprintWindGain.connect(this.sprintWindLeftGain);
        this.sprintWindLeftGain.connect(left.input);
        this.sprintWindGain.connect(this.sprintWindDelay);
        this.sprintWindDelay.connect(this.sprintWindRightGain);
        this.sprintWindRightGain.connect(right.input);

        this.sprintWindSource.start(now);
    }

    _stopSprintWindStream() {
        if (!this.isSprintWindActive) return;
        this.isSprintWindActive = false;

        if (this.sprintWindSource) {
            try {
                this.sprintWindSource.stop();
                this.sprintWindSource.disconnect();
            } catch (e) {}
            this.sprintWindSource = null;
        }
        if (this.sprintWindFilter) {
            this.sprintWindFilter.disconnect();
            this.sprintWindFilter = null;
        }
        if (this.sprintWindGain) {
            this.sprintWindGain.disconnect();
            this.sprintWindGain = null;
        }
        if (this.sprintWindLeftGain) {
            this.sprintWindLeftGain.disconnect();
            this.sprintWindLeftGain = null;
        }
        if (this.sprintWindRightGain) {
            this.sprintWindRightGain.disconnect();
            this.sprintWindRightGain = null;
        }
        if (this.sprintWindDelay) {
            this.sprintWindDelay.disconnect();
            this.sprintWindDelay = null;
        }
        for (const em of this.sprintWindEmitters) em.dispose(0);
        this.sprintWindEmitters = [];
    }

    // =========================================================================
    // RECIPE 6: HEAVY MELEE IMPACT / HIT-STOP CRUNCH (Hybrid Synthesis)
    // =========================================================================

    /**
     * Plays a visceral kinetic hit impact synchronized with HitStop.js frame freeze.
     * @param {Object} options - { isHeavy: boolean, position: THREE.Vector3 }
     */
    playMeleeImpact(options = {}, posArg = null) {
        if (!this.audioCtx || this.audioCtx.state !== 'running') return;

        const isHeavy = (typeof options === 'object' && options !== null) ? !!options.isHeavy : !!options;
        const pos = (typeof options === 'object' && options !== null) ? (options.position || options.target) : posArg;

        // If spatial audio is initialized and a 3D position is provided, spatialize it in the world!
        if (pos && this.listener && this.scene) {
            const buf = isHeavy ? this.heavyHitBuffer : this.lightHitBuffer;
            if (buf) {
                const voice = this.play3D(buf, pos, {
                    volume: isHeavy ? 0.95 : 0.70,
                    refDistance: 3.5,
                    maxDistance: 65,
                    rolloffFactor: 1.2
                });
                if (isHeavy && this.teleportDelayNode && voice && voice.audio && voice.audio.gain) {
                    try { voice.audio.gain.connect(this.teleportDelayNode); } catch (e) {}
                }
                return voice;
            }
        }

        const now = this.audioCtx.currentTime;
        const duration = isHeavy ? 0.14 : 0.09;

        // 1. Kinetic Sub-Thump: Pitch drop (140 Hz -> 35 Hz) for chest punch
        const subOsc = this.audioCtx.createOscillator();
        subOsc.type = 'triangle';
        subOsc.frequency.setValueAtTime(isHeavy ? 150 : 125, now);
        subOsc.frequency.exponentialRampToValueAtTime(35, now + duration);

        const subGain = this.audioCtx.createGain();
        const peakSub = isHeavy ? 0.65 : 0.42;
        subGain.gain.setValueAtTime(0.0001, now);
        subGain.gain.linearRampToValueAtTime(peakSub, now + 0.008);
        subGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        subOsc.connect(subGain);
        subGain.connect(this.sfxGain);

        // Heavy strikes also feed a touch into the spatial echo delay
        if (isHeavy && this.teleportDelayNode) {
            subGain.connect(this.teleportDelayNode);
        }

        subOsc.start(now);
        subOsc.stop(now + duration + 0.01);
        this._registerVoice(subOsc);

        // 2. High Blade Friction / Crack Transient
        if (this.whiteNoiseBuffer) {
            const crackSource = this.audioCtx.createBufferSource();
            crackSource.buffer = this.whiteNoiseBuffer;

            const crackFilter = this.audioCtx.createBiquadFilter();
            crackFilter.type = 'bandpass';
            crackFilter.frequency.setValueAtTime(2600, now);
            crackFilter.Q.setValueAtTime(2.2, now);

            const crackGain = this.audioCtx.createGain();
            const peakCrack = isHeavy ? 0.45 : 0.28;
            crackGain.gain.setValueAtTime(0.0001, now);
            crackGain.gain.linearRampToValueAtTime(peakCrack, now + 0.003);
            crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

            crackSource.connect(crackFilter);
            crackFilter.connect(crackGain);
            crackGain.connect(this.sfxGain);

            crackSource.start(now);
            crackSource.stop(now + 0.05);
            this._registerVoice(crackSource);

            crackSource.onended = () => {
                this._removeVoice(crackSource);
                crackSource.disconnect();
                crackFilter.disconnect();
                crackGain.disconnect();
            };
        }

        subOsc.onended = () => {
            this._removeVoice(subOsc);
            subOsc.disconnect();
            subGain.disconnect();
        };
    }

    // =========================================================================
    // SFX PACK: jump/landing, clash, sheathe, launch, exhaustion, boundary,
    //           Golem set, UI. Built on the shared _fx() voice builder below.
    // =========================================================================

    /**
     * Pre-renders the shared stone-debris buffer (randomly timed clacks, density + level decaying).
     * Called once from _initBuffers(). One BufferSource replaces dozens of tiny voices on shatter/stomp.
     */
    _initSfxBuffers() {
        if (!this.audioCtx || this.debrisBuffer) return;
        const sr = this.audioCtx.sampleRate;
        const len = Math.floor(sr * 1.3);
        const buf = this.audioCtx.createBuffer(1, len, sr);
        const d = buf.getChannelData(0);
        const clacks = this.deviceTier === 'low' ? 18 : 34;
        for (let n = 0; n < clacks; n++) {
            const u = Math.pow(Math.random(), 1.8); // front-loaded: most clacks early
            const start = Math.floor(u * (len - sr * 0.1));
            const clen = Math.floor(sr * (0.006 + Math.random() * 0.016));
            const amp = (1 - u) * (0.35 + Math.random() * 0.65);
            const k = 0.15 + Math.random() * 0.6; // one-pole lowpass: dull vs sharp stones
            let lp = 0;
            for (let i = 0; i < clen && start + i < len; i++) {
                lp += k * ((Math.random() * 2 - 1) - lp);
                d[start + i] += lp * Math.exp(-6 * i / clen) * amp;
            }
        }
        let peak = 0;
        for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
        if (peak > 0) for (let i = 0; i < len; i++) d[i] *= 0.9 / peak;
        this.debrisBuffer = buf;
    }

    /**
     * Tiny one-shot voice builder. Routes everything through _createEmitter (3D / centered fallback)
     * or straight to the SFX bus for UI. One pseudo-voice per effect counts against maxSfxVoices.
     *
     * o: { position | local | pan, refDistance, maxDistance, rolloff, ui:true (skip spatial) }
     * build({ tone, noise }) where
     *   tone({ type, f0, f1, t0, attack, hold, dur, vol, ft, ff, ff2, q, pan, echo })
     *   noise({ pink, buffer, rate, ...same filter/envelope fields })
     *   - f1 / ff2: exponential sweep end over the whole envelope
     *   - echo: also feed the shared teleport echo network
     */
    _fx(o, build) {
        const ctx = this.audioCtx;
        if (!ctx || ctx.state !== 'running' || !this.sfxGain) return null;
        const now = ctx.currentTime;
        const em = o.ui ? null : this._createEmitter(o);
        const out = em ? em.input : this.sfxGain;
        const nodes = [];
        const sources = [];
        let end = now;

        const total = (p) => (p.attack ?? 0.003) + (p.hold || 0) + (p.dur ?? 0.1);

        const finish = (src, chainNodes, p, t) => {
            let last = chainNodes[chainNodes.length - 1];
            if (p.pan !== undefined) {
                const pn = this._createPanner(p.pan);
                if (pn) { last.connect(pn); nodes.push(pn); last = pn; }
            }
            last.connect(out);
            if (p.echo && this.teleportDelayNode) last.connect(this.teleportDelayNode);
            nodes.push(src, ...chainNodes);
            sources.push(src);
            end = Math.max(end, t + total(p) + 0.05);
        };

        const chain = (p, t) => {
            const list = [];
            if (p.ft) {
                const f = ctx.createBiquadFilter();
                f.type = p.ft;
                f.Q.value = p.q ?? 1;
                f.frequency.setValueAtTime(p.ff, t);
                if (p.ff2) f.frequency.exponentialRampToValueAtTime(p.ff2, t + total(p));
                list.push(f);
            }
            const g = ctx.createGain();
            const a = p.attack ?? 0.003;
            const vol = p.vol ?? 0.3;
            g.gain.setValueAtTime(0.0001, t);
            g.gain.linearRampToValueAtTime(vol, t + a);
            if (p.hold) g.gain.setValueAtTime(vol, t + a + p.hold);
            g.gain.exponentialRampToValueAtTime(0.0001, t + total(p));
            list.push(g);
            for (let i = 0; i < list.length - 1; i++) list[i].connect(list[i + 1]);
            return list;
        };

        const tone = (p) => {
            const t = now + (p.t0 || 0);
            const osc = ctx.createOscillator();
            osc.type = p.type || 'sine';
            osc.frequency.setValueAtTime(p.f0, t);
            if (p.f1) osc.frequency.exponentialRampToValueAtTime(p.f1, t + total(p));
            const list = chain(p, t);
            osc.connect(list[0]);
            finish(osc, list, p, t);
            osc.start(t);
            osc.stop(t + total(p) + 0.02);
        };

        const noise = (p) => {
            const buf = p.buffer || (p.pink ? this.pinkNoiseBuffer : this.whiteNoiseBuffer);
            if (!buf) return;
            const t = now + (p.t0 || 0);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            if (p.rate) src.playbackRate.setValueAtTime(p.rate, t);
            const list = chain(p, t);
            src.connect(list[0]);
            finish(src, list, p, t);
            // Random start offset keeps repeated hits from sounding identical (debris is pre-timed: no offset)
            const offset = p.buffer ? 0 : Math.random() * Math.max(0, buf.duration - total(p) - 0.05);
            src.start(t, offset);
            src.stop(t + total(p) + 0.02);
        };

        build({ tone, noise });

        const voice = { stop: () => { for (const s of sources) { try { s.stop(); } catch (e) {} } } };
        this._registerVoice(voice);
        setTimeout(() => {
            this._removeVoice(voice);
            for (const n of nodes) { try { n.disconnect(); } catch (e) {} }
            if (em) em.dispose(0);
        }, Math.max(0, (end - now) * 1000) + 120);
        return voice;
    }

    /** Placement helpers: a world position, or in front of the player's hands/body when null. */
    _at(position, near = 3, far = 60, rolloff = 1.3) {
        return position ? { position, refDistance: near, maxDistance: far, rolloff } : null;
    }

    // ---- 4/5/6: JUMP + LANDING + SLIDE / DRAG ---------------------------------

    /** Snappy athletic push-off: warm turf release whoosh + sub-bass leg propulsion. */
    playJump(speedNorm = 0.5) {
        const v = 0.65 + 0.35 * clamp(speedNorm, 0, 1);
        return this._fx({}, ({ tone, noise }) => {
            noise({ pink: true, ft: 'bandpass', ff: 240, ff2: 550, q: 0.8, attack: 0.015, dur: 0.11, vol: 0.28 * v });
            tone({ f0: 120, f1: 52, dur: 0.08, vol: 0.35 * v });
        });
    }

    /**
     * Pure touchdown impact: soft knee-flex cushion or heavy solid turf thump.
     * Free of high-frequency static noise.
     * @param {number} impact 0..1 (e.g. fall speed / terminal speed)
     * @param {{hard?: boolean, slide?: boolean, slideDuration?: number}} [opts] hard defaults to impact > 0.65
     */
    playLanding(impact = 0.4, opts = {}) {
        const k = clamp(impact, 0.25, 1);
        const hard = opts.hard ?? impact > 0.65;
        const slide = opts.slide ? clamp(opts.slideDuration ?? 0.45, 0.15, 0.9) : 0;

        // Trigger decoupled slide friction if requested via legacy options
        if (slide > 0) {
            this.playSlide(k, slide);
        }

        return this._fx({}, ({ tone, noise }) => {
            if (!hard) {
                // Soft knee-flex cushion
                tone({ f0: 95, f1: 42, dur: 0.12, vol: 0.30 * k });
                noise({ pink: true, ft: 'lowpass', ff: 260, ff2: 120, attack: 0.006, dur: 0.09, vol: 0.20 * k });
            } else {
                // Heavy solid boot-to-turf thud (warm sub-bass, zero static hiss)
                tone({ f0: 78, f1: 32, dur: 0.24, vol: 0.45 * k });
                tone({ f0: 120, f1: 45, type: 'triangle', dur: 0.09, vol: 0.25 * k });
                noise({ pink: true, ft: 'lowpass', ff: 360, ff2: 140, attack: 0.005, dur: 0.12, vol: 0.22 * k });
            }
        });
    }

    /**
     * Ground momentum friction slide / skid sound.
     * Muffled turf/gravel friction with dynamic deceleration curve.
     * @param {number} [factor=0.5] Slide intensity / speed factor (0..1)
     * @param {number} [duration=0.4] Slide duration in seconds (0.15..0.9)
     * @param {THREE.Vector3|THREE.Object3D} [position] Optional spatial origin
     */
    playSlide(factor = 0.5, duration = 0.4, position = null) {
        const k = clamp(factor, 0.1, 1.0);
        const dur = clamp(duration, 0.15, 0.9);
        const o = this._at(position, 2, 40, 1.2) || { local: this._localTmp.set(0, -this.eyeHeight, 0), rolloff: 0 };
        return this._fx(o, ({ tone, noise }) => {
            // Muffled ground friction scuff (lowpass, eliminating high-frequency static)
            noise({
                pink: true,
                ft: 'lowpass',
                ff: 280 + k * 80,
                ff2: 130,
                q: 0.8,
                attack: 0.035,
                hold: dur * 0.4,
                dur: dur * 0.6,
                vol: 0.18 * k,
                t0: 0.01
            });
            // Subtle low-frequency ground drag rumble
            tone({
                f0: 82,
                f1: 42,
                type: 'sine',
                attack: 0.02,
                hold: dur * 0.3,
                dur: dur * 0.6,
                vol: 0.14 * k
            });
        });
    }

    /**
     * Alias for playSlide (ground drag / momentum slide).
     * @param {number} [factor=0.5]
     * @param {number} [duration=0.4]
     * @param {THREE.Vector3|THREE.Object3D} [position]
     */
    playDrag(factor = 0.5, duration = 0.4, position = null) {
        return this.playSlide(factor, duration, position);
    }

    // ---- 9 / 12: SWORD CLASH + SHEATHE / DROP ---------------------------------

    /**
     * Multi-layer tempered katana steel clash:
     *  1) 0ms: Razor edge-bite transient + chest-punch sub-concussion
     *  2) 0..65ms: Dual detuned steel-on-steel scraping "SHING!" friction sweeps
     *  3) 4..950ms: Paired slightly-detuned high-carbon steel partials (stereo beating shimmer + echo tail)
     *  4) 18ms: Synchronized pressurized air-shockwave expansion boom
     * When `opts.isFirstPerson` is true, locks closer to listener ears with wider stereo shimmer and extra punch.
     * @param {number} [intensity=0.95]
     * @param {THREE.Vector3|Object|null} [position=null]
     * @param {{isFirstPerson?: boolean}|null} [opts=null]
     */
    playSwordClash(intensity = 0.95, position = null, opts = null) {
        const is1P = Boolean(opts && opts.isFirstPerson);
        const k = clamp(intensity, 0.25, 1.35) * (is1P ? 1.16 : 1.0);
        const pitchJitter = 0.97 + Math.random() * 0.06; // keeps rapid clashes organic, never robotic
        const o = (!is1P && position)
            ? (this._at(position, 3.5, 65, 1.15) || { local: this._localTmp.set(0.12, -0.05, -0.85), rolloff: 0 })
            : { local: this._localTmp.set(0.0, -0.06, is1P ? -0.42 : -0.95), rolloff: 0 };

        return this._fx(o, ({ tone, noise }) => {
            // Layer 1 (0ms): Razor hard-edge steel crack + heavy chest-punch sub-concussion
            noise({ ft: 'bandpass', ff: 6800 * pitchJitter, ff2: 2200, q: 1.7, attack: 0.0006, dur: 0.032, vol: 0.68 * k });
            noise({ ft: 'bandpass', ff: 2450 * pitchJitter, q: 2.2, attack: 0.0008, dur: 0.044, vol: 0.44 * k });
            tone({ f0: is1P ? 156 : 144, f1: 32, type: 'sine', attack: 0.0008, dur: is1P ? 0.27 : 0.22, vol: (is1P ? 0.78 : 0.62) * k });
            tone({ f0: 285 * pitchJitter, f1: 58, type: 'triangle', attack: 0.0008, dur: 0.084, vol: 0.42 * k });

            // Layer 2 (0..82ms): Dual steel-on-steel scraping + electric spark shear crackle
            tone({
                type: 'sawtooth',
                f0: 1720 * pitchJitter,
                f1: 4900 * pitchJitter,
                ft: 'bandpass',
                ff: 2500 * pitchJitter,
                ff2: 5600 * pitchJitter,
                q: 3.4,
                attack: 0.0015,
                dur: 0.070,
                vol: 0.23 * k,
                pan: is1P ? -0.40 : -0.20,
                echo: true
            });
            tone({
                type: 'sawtooth',
                f0: 2520 * pitchJitter,
                f1: 6600 * pitchJitter,
                ft: 'bandpass',
                ff: 3300 * pitchJitter,
                ff2: 6800 * pitchJitter,
                q: 3.2,
                attack: 0.002,
                dur: 0.064,
                vol: 0.21 * k,
                pan: is1P ? 0.40 : 0.20,
                echo: true
            });
            noise({
                ft: 'bandpass',
                ff: 5600 * pitchJitter,
                ff2: 9600 * pitchJitter,
                q: 2.2,
                attack: 0.0015,
                dur: 0.082,
                vol: 0.36 * k,
                t0: 0.003
            });

            // Layer 3 (3..1000ms): Forged katana steel resonance (harmonic + inharmonic metallic partials)
            const stereoSpread = is1P ? 0.38 : 0.18;
            const ringPairs = [
                [1385, 1404, 0.28, 1.00, true],   // Deep resonant katana spine ring (19 Hz shimmer beat)
                [2640, 2668, 0.21, 0.80, true],   // Bright singing steel harmonic (28 Hz shimmer beat)
                [3310, 3342, 0.16, 0.44, false],  // Inharmonic forged-blade metallic bite
                [4320, 4362, 0.13, 0.50, false],  // Razor high-carbon edge brilliance
            ];
            for (const [fA, fB, g, d, useEcho] of ringPairs) {
                const dur = d * (0.70 + 0.34 * Math.min(1.2, k));
                tone({
                    type: 'sine',
                    f0: fA * pitchJitter,
                    attack: 0.001,
                    dur,
                    vol: g * k,
                    t0: 0.003,
                    pan: -stereoSpread,
                    echo: useEcho
                });
                tone({
                    type: 'sine',
                    f0: fB * pitchJitter,
                    attack: 0.001,
                    dur: dur * 0.94,
                    vol: g * 0.88 * k,
                    t0: 0.004,
                    pan: stereoSpread,
                    echo: useEcho
                });
            }
            // High crystalline spark ping
            tone({
                type: 'triangle',
                f0: 6680 * pitchJitter,
                f1: 6180 * pitchJitter,
                attack: 0.001,
                dur: 0.32,
                vol: 0.095 * k,
                t0: 0.002,
                echo: true
            });

            // Layer 4 (14ms): Expanding pressurized air-shockwave boom synchronized with the shockwave ring
            noise({
                pink: true,
                ft: 'lowpass',
                ff: is1P ? 2800 : 2200,
                ff2: 160,
                attack: 0.004,
                dur: is1P ? 0.32 : 0.26,
                vol: (is1P ? 0.56 : 0.42) * k,
                t0: 0.014,
                echo: true
            });
        });
    }

    /**
     * Muffled metallic click for stowing, or a short clatter when the weapon is dropped.
     * @param {{drop?: boolean, position?: THREE.Vector3|THREE.Object3D}} [opts]
     */
    playSwordSheathe(opts = {}) {
        const { drop = false, position = null } = opts;
        const o = this._at(position, 3, 40, 1.2) || { local: this._localTmp.set(0.3, -0.5, -0.3), rolloff: 0 };
        return this._fx(o, ({ tone, noise }) => {
            if (!drop) {
                noise({ pink: true, ft: 'bandpass', ff: 2400, ff2: 1400, q: 1.2, attack: 0.02, dur: 0.12, vol: 0.30 });
                const t = 0.14;
                noise({ ft: 'bandpass', ff: 1800, q: 2, attack: 0.001, dur: 0.018, vol: 0.30, t0: t });
                tone({ f0: 640, f1: 520, ft: 'lowpass', ff: 1800, dur: 0.07, vol: 0.22, t0: t });
                tone({ f0: 130, f1: 70, dur: 0.06, vol: 0.30, t0: t });
            } else {
                [0, 0.13, 0.22].forEach((t0, i) => {
                    const k = 1 - i * 0.35;
                    noise({ ft: 'bandpass', ff: 2200 - i * 300, q: 1.6, attack: 0.001, dur: 0.03, vol: 0.4 * k, t0 });
                    tone({ f0: 420 * (1 + i * 0.08), ft: 'lowpass', ff: 2200, dur: 0.2 * k + 0.05, vol: 0.25 * k, t0 });
                    tone({ f0: 120, f1: 60, dur: 0.07, vol: 0.4 * k, t0 });
                });
            }
        });
    }

    // ---- 14 / 15: LAUNCH CHARGE + LEAP ----------------------------------------

    /**
     * Starts the rising kinetic hum while Space is held. Returns { setLevel(0..1), stop() }.
     * Call setLevel() each frame with charge progress, stop() on release/cancel (then playLaunchLeap()).
     */
    startLaunchCharge() {
        const ctx = this.audioCtx;
        if (!ctx || ctx.state !== 'running' || !this.sfxGain) return null;
        if (this._launchCharge) return this._launchCharge.api;
        const now = ctx.currentTime;
        const em = this._createEmitter({ local: this._localTmp.set(0, -0.3, -0.2), rolloff: 0 });

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.05, now + 0.05);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.Q.value = 3;
        lp.frequency.setValueAtTime(300, now);

        const oscs = [['sawtooth', 80, 0.5], ['sine', 160, 0.8], ['triangle', 241, 0.35]].map(([type, f, g]) => {
            const o = ctx.createOscillator();
            const og = ctx.createGain();
            o.type = type;
            o.frequency.setValueAtTime(f, now);
            og.gain.value = g;
            o.connect(og);
            og.connect(lp);
            return { o, og, base: f };
        });
        // Tremolo for the "coiling energy" flutter
        const lfo = ctx.createOscillator();
        const lfoGain = ctx.createGain();
        lfo.frequency.value = 7;
        lfoGain.gain.value = 0.03;
        lfo.connect(lfoGain);
        lfoGain.connect(gain.gain);

        lp.connect(gain);
        gain.connect(em.input);
        oscs.forEach(x => x.o.start(now));
        lfo.start(now);

        const state = { em, gain, lp, oscs, lfo, lfoGain };
        const api = {
            setLevel: (n) => {
                const l = clamp(n, 0, 1);
                const t = ctx.currentTime;
                for (const x of oscs) x.o.frequency.setTargetAtTime(x.base * (1 + l * 3.5), t, 0.06);
                lp.frequency.setTargetAtTime(300 + l * 2600, t, 0.06);
                gain.gain.setTargetAtTime(0.05 + l * 0.30, t, 0.06);
                lfo.frequency.setTargetAtTime(7 + l * 14, t, 0.1);
            },
            stop: () => {
                if (this._launchCharge !== state) return;
                this._launchCharge = null;
                const t = ctx.currentTime;
                gain.gain.cancelScheduledValues(t);
                gain.gain.setTargetAtTime(0.0001, t, 0.025);
                setTimeout(() => {
                    for (const x of oscs) { try { x.o.stop(); x.o.disconnect(); x.og.disconnect(); } catch (e) {} }
                    try { lfo.stop(); lfo.disconnect(); lfoGain.disconnect(); lp.disconnect(); gain.disconnect(); } catch (e) {}
                    em.dispose(0);
                }, 160);
            }
        };
        state.api = api;
        this._launchCharge = state;
        return api;
    }

    /** Explosive propulsion blast + high-velocity air rush on release. */
    playLaunchLeap(power = 1) {
        const k = clamp(power, 0.3, 1.3);
        return this._fx({}, ({ tone, noise }) => {
            tone({ f0: 130, f1: 38, dur: 0.40, vol: 0.85 * k, echo: true });
            noise({ ft: 'lowpass', ff: 5200, ff2: 380, attack: 0.002, dur: 0.35, vol: 0.5 * k, echo: true });
            noise({ pink: true, ft: 'bandpass', ff: 900, ff2: 2600, q: 0.8, attack: 0.06, hold: 0.2, dur: 0.5, vol: 1.0 * k, t0: 0.04 });
            tone({ type: 'sawtooth', f0: 200, f1: 760, ft: 'lowpass', ff: 2200, attack: 0.01, dur: 0.28, vol: 0.14 * k, t0: 0.02 });
        });
    }

    /**
     * Two-layer anime crystal tile sky-step / air-wall ricochet kick SFX:
     * 1) t=0ms: Crystalline golden tile materialize chime + solid boot-plant clack (pitches up across chains 1..5!)
     * 2) t=26ms: Pressurized compressed-air sonic crack + punchy kick-off thump + crystal shimmer tail
     * @param {number} [chainCount=1] - Consecutive aerial kick count (1..5)
     * @param {number} [power=1.0] - Velocity intensity scalar
     * @param {THREE.Vector3|null} [position=null] - Optional 3D world position for multiplayer opponents
     */
    playAirborneKick(chainCount = 1, power = 1.0, position = null) {
        const chainIdx = clamp((Number(chainCount) || 1) - 1, 0, 5);
        const k = clamp(power, 0.4, 1.35);
        const pitchMult = 1.0 + chainIdx * 0.088; // Musical rising pitch on rapid 1 -> 2 -> 3 -> 4 -> 5 sky-steps!
        const opts = position ? (this._at(position, 4, 65, 1.2) || {}) : {};
        return this._fx(opts, ({ tone, noise }) => {
            // Layer 1 (0ms): Crystal tile lock-in "ting" + solid boot-plant tap
            tone({ type: 'triangle', f0: 1280 * pitchMult, f1: 1620 * pitchMult, attack: 0.002, dur: 0.13, vol: 0.22 * k, echo: true });
            tone({ type: 'sine', f0: 1920 * pitchMult, f1: 2420 * pitchMult, attack: 0.002, dur: 0.16, vol: 0.14 * k, echo: true });
            tone({ f0: 310, f1: 105, attack: 0.002, dur: 0.042, vol: 0.34 * k });
            // Layer 2 (26ms): Pressurized sonic air-crack kick-off + sub punch + fractured glass sparkle
            tone({ f0: 165 * (1.0 + chainIdx * 0.04), f1: 46, attack: 0.003, dur: 0.19, vol: 0.56 * k, t0: 0.026 });
            noise({ ft: 'bandpass', ff: 1450 * pitchMult, ff2: 4600, q: 1.6, attack: 0.004, dur: 0.14, vol: 0.44 * k, t0: 0.026, echo: true });
            noise({ pink: true, ft: 'lowpass', ff: 2200, ff2: 520, attack: 0.006, dur: 0.20, vol: 0.32 * k, t0: 0.030 });
            if (chainIdx >= 3) {
                // Radiant high harmonic overtone on deep chains (4th & 5th sky-step finisher!)
                tone({ type: 'sine', f0: 2880 * pitchMult, f1: 3600 * pitchMult, attack: 0.004, dur: 0.22, vol: 0.11 * k, t0: 0.024, echo: true });
            }
        });
    }

    // ---- 16: STAMINA EXHAUSTION -------------------------------------------------

    /** One heartbeat (lub-dub) with a strained breath swell. */
    playExhaustionCue(intensity = 1) {
        const k = clamp(intensity, 0.3, 1);
        return this._fx({}, ({ tone, noise }) => {
            tone({ f0: 68, f1: 42, dur: 0.11, vol: 0.55 * k });
            tone({ f0: 58, f1: 40, dur: 0.10, vol: 0.42 * k, t0: 0.17 });
            noise({ pink: true, ft: 'bandpass', ff: 700, ff2: 1100, q: 0.6, attack: 0.22, dur: 0.35, vol: 0.5 * k, t0: 0.3 });
        });
    }

    /** Call with true while stamina is fully depleted, false once it recovers. Repeats the cue from update(). */
    setStaminaExhausted(on) {
        on = !!on;
        if (on && !this._exhausted) this._exhaustTimer = 0;
        this._exhausted = on;
    }

    // ---- 23: MAP BOUNDARY FORCEFIELD -------------------------------------------

    /**
     * Call every frame from the boundary check. proximity 0 = far / silent, 1 = touching the wall.
     * @param {number} proximity 0..1
     * @param {number} [panX=0] -1 (wall on the left) .. 1 (wall on the right)
     */
    updateBoundaryPulse(proximity = 0, panX = 0) {
        const ctx = this.audioCtx;
        if (!ctx || ctx.state !== 'running' || !this.ambientGain) return;
        const p = clamp(proximity, 0, 1);
        const t = ctx.currentTime;
        let b = this._boundary;

        if (!b) {
            if (p < 0.01) return;
            const gain = ctx.createGain();
            gain.gain.setValueAtTime(0.0001, t);
            const pan = this._createPanner(panX);
            const oscs = [['sine', 52, 1.0], ['sine', 78, 0.6], ['triangle', 104, 0.25]].map(([type, f, g]) => {
                const o = ctx.createOscillator();
                const og = ctx.createGain();
                o.type = type;
                o.frequency.value = f;
                og.gain.value = g;
                o.connect(og);
                og.connect(gain);
                o.start(t);
                return { o, og };
            });
            const lfo = ctx.createOscillator();
            const lfoGain = ctx.createGain();
            lfo.frequency.value = 1.2;
            lfo.connect(lfoGain);
            lfoGain.connect(gain.gain);
            lfo.start(t);
            if (pan) { gain.connect(pan); pan.connect(this.ambientGain); } else { gain.connect(this.ambientGain); }
            b = this._boundary = { gain, pan, oscs, lfo, lfoGain, dying: false, dieTimer: null };
        }

        const level = 0.30 * p * p + (p > 0.01 ? 0.02 : 0);
        b.gain.gain.setTargetAtTime(level * 0.5, t, 0.12);       // tremolo baseline
        b.lfoGain.gain.setTargetAtTime(level * 0.5, t, 0.12);    // tremolo depth: pulses 0..level
        b.lfo.frequency.setTargetAtTime(1.2 + 3.2 * p, t, 0.15); // pulse speeds up near the wall
        if (b.pan && b.pan.pan) b.pan.pan.setTargetAtTime(clamp(panX, -1, 1), t, 0.1);

        if (p < 0.01 && !b.dying) {
            b.dying = true;
            b.dieTimer = setTimeout(() => {
                b.dieTimer = null;
                if (this._boundary === b) this._stopBoundaryPulse();
            }, 450);
        } else if (p >= 0.01) {
            b.dying = false;
            if (b.dieTimer) {
                clearTimeout(b.dieTimer);
                b.dieTimer = null;
            }
        }
    }

    _stopBoundaryPulse() {
        const b = this._boundary;
        if (!b) return;
        this._boundary = null;
        if (b.dieTimer) {
            clearTimeout(b.dieTimer);
            b.dieTimer = null;
        }
        for (const x of b.oscs) { try { x.o.stop(); x.o.disconnect(); x.og.disconnect(); } catch (e) {} }
        try { b.lfo.stop(); b.lfo.disconnect(); b.lfoGain.disconnect(); b.gain.disconnect(); } catch (e) {}
        if (b.pan) { try { b.pan.disconnect(); } catch (e) {} }
    }

    // ---- 17-21: GOLEM SET ---------------------------------------------------------

    /** Shared stone-on-ground impact used by stomp, grab-slam and shatter. */
    _stoneImpact(tone, noise, k, t0 = 0) {
        tone({ f0: 72, f1: 32, dur: 0.38, vol: 0.95 * k, t0 });
        tone({ f0: 140, f1: 55, type: 'triangle', dur: 0.12, vol: 0.55 * k, t0 });
        noise({ ft: 'lowpass', ff: 1200, ff2: 300, attack: 0.002, dur: 0.25, vol: 0.55 * k, t0 });
        noise({ ft: 'bandpass', ff: 1800, q: 1.5, attack: 0.001, dur: 0.04, vol: 0.30 * k, t0 });
        if (this.debrisBuffer) {
            noise({ buffer: this.debrisBuffer, ft: 'bandpass', ff: 1400, q: 0.5, attack: 0.002, hold: 0.15, dur: 0.45, vol: 0.30 * k, t0: t0 + 0.04 });
        }
    }

    /** Deep, reverberant stone footstep in world space. */
    playGolemStomp(position, intensity = 1) {
        const k = clamp(intensity, 0.4, 1.6);
        return this._fx(this._at(position, 5, 80, 1.3) || {}, ({ tone, noise }) => this._stoneImpact(tone, noise, k));
    }

    /** Sonic crescent slice leaving the Golem's arm. */
    playWindBladeLaunch(position) {
        return this._fx(this._at(position, 4, 70, 1.2) || {}, ({ tone, noise }) => {
            noise({ ft: 'bandpass', ff: 700, ff2: 4200, q: 5, attack: 0.03, dur: 0.26, vol: 0.5 });
            noise({ pink: true, ft: 'lowpass', ff: 1500, attack: 0.01, dur: 0.18, vol: 0.7 });
            tone({ f0: 1500, f1: 3300, ft: 'bandpass', ff: 2400, q: 3, attack: 0.02, dur: 0.22, vol: 0.12 });
            tone({ f0: 110, f1: 50, dur: 0.14, vol: 0.35 });
        });
    }

    /**
     * Doppler whistle that follows a flying WindBlade. Pass the projectile's Object3D.
     * Returns { stop() }; call stop() when the projectile dies (auto-stops after 6 s as a safety).
     * Needs initSpatial(); returns null otherwise.
     */
    startWindBladeWhiz(target) {
        const ctx = this.audioCtx;
        if (!target || !this._spatialReady() || !this.whiteNoiseBuffer || ctx.state !== 'running') return null;
        const now = ctx.currentTime;
        const em = this._createEmitter({ position: target, refDistance: 3, maxDistance: 50, rolloff: 1.8, airAbsorption: false, reverb: false });

        const src = ctx.createBufferSource();
        src.buffer = this.whiteNoiseBuffer;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 2400;
        bp.Q.value = 5;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.35, now + 0.04);
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = 1900;
        const og = ctx.createGain();
        og.gain.value = 0.06;

        src.connect(bp); bp.connect(g);
        osc.connect(og); og.connect(g);
        g.connect(em.input);
        src.start(now);
        osc.start(now);

        const v = { target, em, src, bp, g, osc, og, lastDist: -1, age: 0, stopped: false };
        v.stop = () => {
            if (v.stopped) return;
            v.stopped = true;
            this._whizzers.delete(v);
            const t = ctx.currentTime;
            g.gain.cancelScheduledValues(t);
            g.gain.setTargetAtTime(0.0001, t, 0.03);
            setTimeout(() => {
                try { src.stop(); osc.stop(); } catch (e) {}
                for (const n of [src, bp, g, osc, og]) { try { n.disconnect(); } catch (e) {} }
                em.dispose(0);
            }, 160);
        };
        this._whizzers.add(v);
        return v;
    }

    /** Golem grab sequence. phase: 'lunge' (arm sweep) | 'latch' (grip) | 'slam' (ground impact). */
    playGolemGrab(position, phase = 'slam') {
        return this._fx(this._at(position, 5, 80, 1.3) || {}, ({ tone, noise }) => {
            if (phase === 'lunge') {
                noise({ pink: true, ft: 'bandpass', ff: 260, ff2: 900, q: 0.9, attack: 0.12, dur: 0.30, vol: 1.1 });
                noise({ ft: 'bandpass', ff: 1200, ff2: 500, q: 1, attack: 0.08, dur: 0.25, vol: 0.18 });
                tone({ f0: 60, f1: 90, type: 'triangle', attack: 0.10, dur: 0.25, vol: 0.30 });
            } else if (phase === 'latch') {
                noise({ ft: 'bandpass', ff: 1500, q: 2.5, attack: 0.001, dur: 0.03, vol: 0.45 });
                noise({ ft: 'bandpass', ff: 900, q: 2, attack: 0.001, dur: 0.03, vol: 0.35, t0: 0.07 });
                tone({ f0: 110, f1: 60, dur: 0.12, vol: 0.5 });
                noise({ pink: true, ft: 'bandpass', ff: 500, ff2: 380, q: 1, attack: 0.05, dur: 0.30, vol: 0.7, t0: 0.10 });
            } else {
                this._stoneImpact(tone, noise, 1.3);
            }
        });
    }

    /** Crumbling rock explosion + tumbling debris when a Golem is sliced apart. */
    playGolemShatter(position, scale = 1) {
        const k = clamp(scale, 0.5, 1.5);
        return this._fx(this._at(position, 5, 80, 1.2) || {}, ({ tone, noise }) => {
            noise({ ft: 'bandpass', ff: 2600, ff2: 900, q: 1.2, attack: 0.001, dur: 0.09, vol: 0.5 * k });
            tone({ f0: 95, f1: 32, dur: 0.45, vol: 0.9 * k });
            noise({ ft: 'lowpass', ff: 2200, ff2: 300, attack: 0.002, dur: 0.5, vol: 0.6 * k });
            if (this.debrisBuffer) {
                noise({ buffer: this.debrisBuffer, ft: 'highpass', ff: 350, attack: 0.002, hold: 0.7, dur: 0.6, vol: 0.9 * k, t0: 0.05 });
                noise({ buffer: this.debrisBuffer, ft: 'bandpass', ff: 900, q: 0.6, rate: 0.8, attack: 0.002, hold: 0.8, dur: 0.7, vol: 0.7 * k, t0: 0.12 });
            }
        });
    }

    // ---- 24 / 25 / 26: UI ---------------------------------------------------------

    _uiGate(ms) {
        const t = this.audioCtx ? this.audioCtx.currentTime : 0;
        if (t - this._lastUiTime < ms / 1000) return false;
        this._lastUiTime = t;
        return true;
    }

    /** Crisp micro-click tick. */
    playUiHover() {
        if (!this._uiGate(30)) return null;
        return this._fx({ ui: true }, ({ tone, noise }) => {
            noise({ ft: 'highpass', ff: 5000, attack: 0.0005, dur: 0.006, vol: 0.14 });
            tone({ f0: 2600, f1: 2100, attack: 0.001, dur: 0.014, vol: 0.08 });
        });
    }

    /**
     * Confirmation click. kind: 'click' | 'toggleOn' | 'toggleOff' | 'slider' (value 0..1 sets tick pitch).
     */
    playUiClick(kind = 'click', value = 0.5) {
        if (kind === 'slider') {
            if (!this._uiGate(35)) return null;
            const f = 500 + clamp(value, 0, 1) * 1500;
            return this._fx({ ui: true }, ({ tone, noise }) => {
                tone({ f0: f, f1: f * 0.9, attack: 0.001, dur: 0.02, vol: 0.10 });
                noise({ ft: 'highpass', ff: 4000, attack: 0.0005, dur: 0.005, vol: 0.08 });
            });
        }
        return this._fx({ ui: true }, ({ tone, noise }) => {
            noise({ ft: 'highpass', ff: 3500, attack: 0.0005, dur: 0.008, vol: 0.22 });
            if (kind === 'toggleOn') tone({ f0: 880, f1: 1320, attack: 0.002, dur: 0.08, vol: 0.16 });
            else if (kind === 'toggleOff') tone({ f0: 1100, f1: 660, attack: 0.002, dur: 0.08, vol: 0.16 });
            else {
                tone({ f0: 1500, f1: 1000, attack: 0.001, dur: 0.04, vol: 0.16 });
                tone({ f0: 500, attack: 0.001, dur: 0.03, vol: 0.10 });
            }
        });
    }

    /** Radial air sweep for the weapon wheel (rising on open, falling on close). */
    playWeaponWheel(open = true) {
        const a = open ? [500, 3600] : [3200, 420];
        return this._fx({ ui: true }, ({ tone, noise }) => {
            noise({ ft: 'bandpass', ff: a[0], ff2: a[1], q: 1.1, attack: 0.06, dur: 0.20, vol: 0.28, pan: -0.35 });
            noise({ ft: 'bandpass', ff: a[0] * 1.15, ff2: a[1] * 0.9, q: 1.1, attack: 0.06, dur: 0.20, vol: 0.28, pan: 0.35 });
            tone({ f0: open ? 700 : 900, f1: open ? 1100 : 500, attack: 0.01, dur: 0.10, vol: 0.07, t0: open ? 0.20 : 0 });
        });
    }

    // ---- Per-frame upkeep + name-based entry point ---------------------------------

    /** Doppler for WindBlade whizzers, exhaustion heartbeat loop. Called from update(). */
    _updateSfx(dt) {
        if (this._exhausted) {
            this._exhaustTimer -= dt;
            if (this._exhaustTimer <= 0) {
                this._exhaustTimer = 1.25;
                this.playExhaustionCue(1);
            }
        }
        if (this._whizzers.size === 0 || !this.camera) return;
        const cam = this.camera.getWorldPosition(this._sfxCam);
        const t = this.audioCtx.currentTime;
        for (const v of this._whizzers) {
            v.age += dt;
            if (v.age > 6) { v.stop(); continue; }
            if (v.target.isObject3D) v.target.getWorldPosition(this._sfxPos); else this._sfxPos.copy(v.target);
            v.em.setWorldPos(this._sfxPos.x, this._sfxPos.y, this._sfxPos.z);
            const d = this._sfxPos.distanceTo(cam);
            if (v.lastDist >= 0 && dt > 0) {
                const radialSpeed = (d - v.lastDist) / dt; // + receding, - approaching
                // Speed of sound is exaggerated (90 m/s) so a ~25 m/s blade gets an audible pitch bend
                const f = clamp(1 / (1 + radialSpeed / 90), 0.7, 1.4);
                v.osc.frequency.setTargetAtTime(1900 * f, t, 0.03);
                v.bp.frequency.setTargetAtTime(2400 * f, t, 0.03);
                v.src.playbackRate.setTargetAtTime(f, t, 0.03);
            }
            v.lastDist = d;
        }
    }

    _disposeSfx(keepBuffers = false) {
        if (this._launchCharge) this._launchCharge.api.stop();
        this._stopBoundaryPulse();
        for (const v of [...this._whizzers]) v.stop();
        this._whizzers.clear();
        this._exhausted = false;
        if (!keepBuffers) {
            this.debrisBuffer = null;
        }
    }

    /**
     * Name-based trigger for an event bus. All 26 game sounds:
     * walkStep sprintStep sprintWind(update) jump landSoft landHard | swing unsheathe clash hitLight hitHeavy sheathe drop
     * teleport leap exhausted | golemStomp windBladeLaunch golemGrabLunge golemGrabLatch golemGrabSlam golemShatter
     * uiHover uiClick uiToggleOn uiToggleOff uiSlider wheelOpen wheelClose
     * (launch charge, wind whiz, ambient, boundary and exhaustion loop use their start/update methods.)
     */
    playSfx(name, o = {}) {
        switch (name) {
            case 'walkStep':        return this.playFootstep('grass', o.speedNorm ?? 0.5, o.left ?? true, o.position ?? null, false, o.tuning ?? null);
            case 'sprintStep':      return this.playFootstep('grass', o.speedNorm ?? 1, o.left ?? true, o.position ?? null, true, o.tuning ?? null);
            case 'jump':            return this.playJump(o.speedNorm ?? 0.5);
            case 'land':            return this.playLanding(o.impact ?? 0.5, { hard: !!o.hard });
            case 'landSoft':        return this.playLanding(o.impact ?? 0.35, { hard: false });
            case 'landHard':        return this.playLanding(o.impact ?? 0.9, { hard: true, slide: !!o.slide, slideDuration: o.slideDuration });
            case 'slide':           return this.playSlide(o.factor ?? o.speedNorm ?? 0.5, o.duration ?? 0.4, o.position ?? null);
            case 'drag':            return this.playDrag(o.factor ?? o.speedNorm ?? 0.5, o.duration ?? 0.4, o.position ?? null);
            case 'swing':           return this.playSwordSwoosh(o.angularSpeed ?? 0.8, o.panX ?? 0, o.position ?? null);
            case 'unsheathe':       return this.playKatanaChime(o.intensity ?? 0.6, o.position ?? null);
            case 'clash':           return this.playSwordClash(o.intensity ?? 0.95, o.position ?? null, o.isFirstPerson ? { isFirstPerson: true } : null);
            case 'hitLight':        return this.playMeleeImpact({ isHeavy: false, position: o.position });
            case 'hitHeavy':        return this.playMeleeImpact({ isHeavy: true, position: o.position });
            case 'sheathe':         return this.playSwordSheathe({ position: o.position });
            case 'drop':            return this.playSwordSheathe({ drop: true, position: o.position });
            case 'teleport':        return this.playTeleport();
            case 'leap':            return this.playLaunchLeap(o.power ?? 1);
            case 'airborneKick':    return this.playAirborneKick(o.chainCount ?? 1, o.power ?? 1, o.position ?? null);
            case 'exhausted':       return this.playExhaustionCue(o.intensity ?? 1);
            case 'golemStomp':      return this.playGolemStomp(o.position, o.intensity ?? 1);
            case 'windBladeLaunch': return this.playWindBladeLaunch(o.position);
            case 'golemGrabLunge':  return this.playGolemGrab(o.position, 'lunge');
            case 'golemGrabLatch':  return this.playGolemGrab(o.position, 'latch');
            case 'golemGrabSlam':   return this.playGolemGrab(o.position, 'slam');
            case 'golemShatter':    return this.playGolemShatter(o.position, o.scale ?? 1);
            case 'uiHover':         return this.playUiHover();
            case 'uiClick':         return this.playUiClick('click');
            case 'uiToggleOn':      return this.playUiClick('toggleOn');
            case 'uiToggleOff':     return this.playUiClick('toggleOff');
            case 'uiSlider':        return this.playUiClick('slider', o.value ?? 0.5);
            case 'wheelOpen':       return this.playWeaponWheel(true);
            case 'wheelClose':      return this.playWeaponWheel(false);
            default:
                console.warn(`[AudioManager] playSfx: unknown sound "${name}"`);
                return null;
        }
    }

    // =========================================================================
    // DISPOSAL & CLEANUP
    // =========================================================================

    /**
     * Stops 3D world spatial loops & detaches scene/camera references when returning to Main Menu,
     * while keeping the Web Audio busses alive for 2D Main Menu UI hover & click SFX.
     */
    detachSpatial() {
        this._disposeSfx(true);
        this.stopAmbientBreeze();
        this._stopSprintWindStream();

        if (this.sloMoFilter && this.audioCtx) {
            try { this.sloMoFilter.frequency.setValueAtTime(20000, this.audioCtx.currentTime); } catch (_) {}
            this._currentSloMoCutoff = 20000;
        }

        for (const s of [...this.activeSpatialVoices]) {
            if (s.audio && s.audio.isPlaying) {
                try { s.audio.stop(); } catch (e) {}
            }
            if (typeof s.cleanup === 'function') {
                s.cleanup();
            } else if (s.holder && this.scene) {
                try { this.scene.remove(s.holder); } catch (e) {}
            }
        }
        this.activeSpatialVoices.clear();

        if (this.listener && this.listener.parent) {
            try { this.listener.parent.remove(this.listener); } catch (e) {}
        }
        if (this._teleportFolder) {
            try { this._teleportFolder.destroy(); } catch (_) {}
            this._teleportFolder = null;
        }
        this._teleportGuiControllers = null;
        this.scene = null;
        this.camera = null;
        this.occlusionTest = null;
    }

    /**
     * Smoothly modulates the master slow-mo low-pass filter to match CombatJuice time dilation
     * (20 kHz transparent at 1.0x -> ~720 Hz deep anime focus muffle during impact slow-mo).
     * Zero-GC: pure scalar update.
     * @param {number} [timeScale=1.0] - Current simulation timescale [0.02..1.0]
     * @param {number} [realDt=0.016]  - Unscaled wall-clock delta time (s)
     */
    setTimeScale(timeScale = 1.0, realDt = 0.016) {
        if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.sloMoFilter) return;
        const ts = Math.max(0.02, Math.min(1.0, Number(timeScale) || 1.0));
        const targetCutoff = ts >= 0.98
            ? 20000
            : (620 * Math.pow(20000 / 620, Math.pow(ts, 0.65)));
        const cur = this._currentSloMoCutoff || 20000;
        if (Math.abs(targetCutoff - cur) < 8 && ts >= 0.98) {
            if (cur !== 20000) {
                this._currentSloMoCutoff = 20000;
                this.sloMoFilter.frequency.setValueAtTime(20000, this.audioCtx.currentTime);
            }
            return;
        }
        const rate = targetCutoff < cur ? 28.0 : 12.0;
        const next = cur + (targetCutoff - cur) * Math.min(1.0, rate * Math.max(0.004, realDt));
        this._currentSloMoCutoff = next;
        this.sloMoFilter.frequency.setValueAtTime(next, this.audioCtx.currentTime);
    }

    /**
     * Synthesizes a visceral anime impact sub-bass drop + razor metallic shear transient
     * for PvP heavy hits, mutual clashes, and round-ending KO finishers.
     * @param {number} [intensity=1.0]
     * @param {boolean} [isKO=false]
     * @param {THREE.Vector3|Object} [position=null]
     */
    playImpactBassDrop(intensity = 1.0, isKO = false, position = null) {
        if (!this.audioCtx || this.audioCtx.state !== 'running' || !this.masterLimiter) return;
        const ctx = this.audioCtx;
        const now = ctx.currentTime;
        const amp = Math.max(0.25, Math.min(1.5, Number(intensity) || 1.0));
        const dur = isKO ? 0.62 : 0.28;

        const osc = ctx.createOscillator();
        const subGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(isKO ? 115 : 96, now);
        osc.frequency.exponentialRampToValueAtTime(isKO ? 24 : 30, now + dur * 0.85);
        subGain.gain.setValueAtTime(0.0001, now);
        subGain.gain.linearRampToValueAtTime((isKO ? 0.44 : 0.26) * amp, now + 0.008);
        subGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        const dest = this.masterGain || this.masterLimiter;
        osc.connect(subGain);
        subGain.connect(dest);
        osc.start(now);
        osc.stop(now + dur + 0.02);

        if (this.whiteNoiseBuffer) {
            const noise = ctx.createBufferSource();
            noise.buffer = this.whiteNoiseBuffer;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.setValueAtTime(isKO ? 2800 : 2100, now);
            bp.frequency.exponentialRampToValueAtTime(520, now + (isKO ? 0.22 : 0.10));
            bp.Q.setValueAtTime(1.8, now);

            const nGain = ctx.createGain();
            nGain.gain.setValueAtTime(0.0001, now);
            nGain.gain.linearRampToValueAtTime((isKO ? 0.28 : 0.14) * amp, now + 0.004);
            nGain.gain.exponentialRampToValueAtTime(0.0001, now + (isKO ? 0.24 : 0.11));

            const em = position ? this._createEmitter({ position, bus: this.sfxGain, reverb: true }) : null;
            noise.connect(bp);
            bp.connect(nGain);
            if (em) {
                nGain.connect(em.input);
                em.dispose(350);
            } else {
                nGain.connect(this.sfxGain || dest);
            }
            noise.start(now);
            noise.stop(now + (isKO ? 0.26 : 0.13));
        }
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;

        if (typeof window !== 'undefined' && this._boundUnlock) {
            window.removeEventListener('pointerdown', this._boundUnlock, { capture: true });
            window.removeEventListener('keydown', this._boundUnlock, { capture: true });
            this._boundUnlock = null;
        }
        if (typeof document !== 'undefined' && this._boundVisibilityChange) {
            document.removeEventListener('visibilitychange', this._boundVisibilityChange);
            this._boundVisibilityChange = null;
        }

        this._disposeSfx();
        this.stopAmbientBreeze();
        this._stopSprintWindStream();

        for (const s of [...this.activeSpatialVoices]) {
            if (s.audio && s.audio.isPlaying) {
                try { s.audio.stop(); } catch (e) {}
            }
            if (typeof s.cleanup === 'function') {
                s.cleanup();
            } else if (s.holder && this.scene) {
                try { this.scene.remove(s.holder); } catch (e) {}
            }
        }
        this.activeSpatialVoices.clear();

        if (this.reverbIn) {
            try { this.reverbIn.disconnect(); } catch (e) {}
            this.reverbIn = null;
        }
        if (this.reverb) {
            try { this.reverb.disconnect(); } catch (e) {}
            this.reverb = null;
        }

        if (this.listener) {
            if (this.camera) {
                try { this.camera.remove(this.listener); } catch (e) {}
            }
            if (this.listener.gain) {
                try { this.listener.gain.disconnect(); } catch (e) {}
            }
            this.listener = null;
        }

        this.activeVoices.forEach(v => {
            if (v && typeof v.stop === 'function') {
                try { v.stop(); } catch (e) {}
            }
        });
        this.activeVoices.length = 0;

        if (this.teleportDelayNode) {
            this.teleportDelayNode.disconnect();
            this.teleportDelayNode = null;
        }
        if (this.teleportFeedbackGain) {
            this.teleportFeedbackGain.disconnect();
            this.teleportFeedbackGain = null;
        }
        if (this.teleportDampFilter) {
            this.teleportDampFilter.disconnect();
            this.teleportDampFilter = null;
        }

        if (this.masterGain) {
            this.masterGain.disconnect();
            this.masterGain = null;
        }
        if (this.sloMoFilter) {
            try { this.sloMoFilter.disconnect(); } catch (e) {}
            this.sloMoFilter = null;
        }
        if (this.masterLimiter) {
            try { this.masterLimiter.disconnect(); } catch (e) {}
            this.masterLimiter = null;
        }
        if (this.sfxGain) {
            this.sfxGain.disconnect();
            this.sfxGain = null;
        }
        if (this.ambientGain) {
            this.ambientGain.disconnect();
            this.ambientGain = null;
        }

        if (this.leftFootPanner) {
            try { this.leftFootPanner.disconnect(); } catch (e) {}
            this.leftFootPanner = null;
        }
        if (this.rightFootPanner) {
            try { this.rightFootPanner.disconnect(); } catch (e) {}
            this.rightFootPanner = null;
        }
        if (this._irCache) {
            this._irCache.clear();
            this._irCache = null;
        }

        if (this.audioCtx) {
            this.audioCtx.close().catch(() => {});
            this.audioCtx = null;
        }

        if (this._teleportFolder) {
            try { this._teleportFolder.destroy(); } catch (_) {}
            this._teleportFolder = null;
        }
        this._teleportGuiControllers = null;

        if (this._eventUnsubs) {
            for (let i = 0; i < this._eventUnsubs.length; i++) {
                this._eventUnsubs[i]();
            }
            this._eventUnsubs = null;
        }

        this.isUnlocked = false;
    }
}
