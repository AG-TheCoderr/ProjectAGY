import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { Player } from '../gameplay/player/Player.js';
import { VisualManager } from './rendering/VisualManager.js';
import { PhysicsEngine } from './physics/PhysicsEngine.js';
import { BasicMobV2 } from '../gameplay/enemies/BasicMob.js';
import { WindBlade } from '../gameplay/enemies/effects/WindBlade.js';
import { PlayerHud } from '../ui/hud/PlayerHud.js';
import { FrustumCuller } from './rendering/FrustumCuller.js';
import { FoliageCuller } from './rendering/FoliageCuller.js';
import { buildChunkedInstancedFoliage } from './rendering/FoliageInstancer.js';
import { UIManager } from '../ui/UIManager.js';
import { Disposer, trackMaterialTextures } from './memory/Disposer.js';
import { LUTEditor } from './rendering/LUTEditor.js';
import { SlashSplitEffect } from '../gameplay/enemies/effects/SlashSplitEffect.js';
import { createParticleIntegration } from './particles/ParticleIntegration.js';
import { PhysicalSparks } from './particles/effects/PhysicalSparks.js';
import { AudioManager } from './audio/AudioManager.js';
import { NetworkManager } from '../network/NetworkManager.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import RAPIER from '@dimforge/rapier3d-compat';
import { SCALE } from '../gameplay/player/body/skeleton/HumanoidDefinition.js';
import { CollisionGroups } from '../gameplay/player/body/physics/CollisionGroups.js';
import { EngineContext, EngineState } from './EngineContext.js';
import { RELEASE_CONFIG, shouldUseMobilePerfProfile } from './config/ReleaseConfig.js';
import { detectMobileDevice } from '../ui/hud/MobileControls.js';
import { installShadowShaderPatch, attachShadowUniformsToObject } from './rendering/ShadowShader.js';
import { applySunLighting } from './rendering/ShadowQuality.js';
import { ContactShadowSystem } from './rendering/ContactShadow.js';
import { GroundCrumble, PRESS_FOLIAGE } from './rendering/GroundCrumble.js';

export { EngineState };

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

// Pre-allocated scratch objects for zero-GC operations
const _bvhRayOrigin = new THREE.Vector3();
const _bvhRayDir = new THREE.Vector3();
const _bvhRay = new THREE.Raycaster();
_bvhRay.firstHitOnly = true;
const _bvhHits = [];

const _freeCamDir = new THREE.Vector3();
const _freeCamRight = new THREE.Vector3();
const _freeCamTargetOffset = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _shadowSunDir = new THREE.Vector3(10, 20, 10).normalize();
const _shadowRight = new THREE.Vector3().crossVectors(_worldUp, _shadowSunDir).normalize();
const _shadowUp = new THREE.Vector3().crossVectors(_shadowSunDir, _shadowRight).normalize();
const _shadowSnapped = new THREE.Vector3();
const _shadowLookDir = new THREE.Vector3();
const _shadowFocusPos = new THREE.Vector3();
const _contactActiveMobs = new Set();
const _contactMobRayOrigin = new THREE.Vector3();
const _contactMobRayDir = new THREE.Vector3(0, -1, 0);
const _contactFallbackNormal = new THREE.Vector3(0, 1, 0);
const _contactNormalMatrix = new THREE.Matrix3();

// Grass and flowers use the same visibility envelope. Narrow the foreground
// only along the third-person sightline, leaving the rest of the field intact.
const FOLIAGE_VISIBILITY = `
    vec2 offsetXZ = instWorldPos.xz - uCameraPos.xz;
    float camHorizDist = length(offsetXZ);
    float horizonFade = 1.0 - smoothstep(max(12.0, uCullDist - 18.0), uCullDist, camHorizDist);
    if (uChaseView.w > 0.0 && camHorizDist < 14.0) {
        float t = clamp(dot(offsetXZ, uChaseView.xy) * uChaseView.z, 0.0, 1.0);
        vec2 across = offsetXZ - t * uChaseView.xy;
        float mask = 1.0 - smoothstep(0.16, 3.6, dot(across, across));
        horizonFade *= 1.0 - uChaseView.w * mask;
    }
`;

function createContactSample() {
    return { x: NaN, y: NaN, z: NaN, castY: NaN, normal: new THREE.Vector3(0, 1, 0) };
}

function sampleContactGround(ground, pos, sample) {
    const x = pos.x, feetY = pos.y, z = pos.z;
    // Reuse a real surface throughout a vertical jump. After a miss above
    // the terrain, retry on descent in time for the seven-metre fade.
    if (Math.abs(x - sample.x) <= 0.15 && Math.abs(z - sample.z) <= 0.15 &&
        (Number.isFinite(sample.y) || feetY >= sample.castY - 0.5)) return;
    const normal = sample.normal;
    // During ragdoll the virtual foot can be below the surface.
    _contactMobRayOrigin.set(x, feetY + 3.5, z);
    _bvhRay.set(_contactMobRayOrigin, _contactMobRayDir);
    _bvhRay.far = 10.5;
    _bvhHits.length = 0;
    _bvhRay.intersectObject(ground, false, _bvhHits);
    const hit = _bvhHits[0];
    if (hit?.face) {
        normal.copy(hit.face.normal).applyNormalMatrix(_contactNormalMatrix.getNormalMatrix(ground.matrixWorld));
        if (normal.y < 0) normal.negate();
    } else {
        normal.copy(_contactFallbackNormal);
    }
    sample.x = x;
    sample.z = z;
    sample.castY = feetY;
    sample.y = hit ? hit.point.y : NaN;
}

const _sparkGroundRay = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: -1, z: 0 } };

function loadTextureAsync(loader, url) {
    return new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
    });
}

function loadGLTFAsync(loader, url) {
    return new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
    });
}

/**
 * GameEngine - Central orchestrator for 3D world lifecycle, rendering,
 * physics, combat simulation, audio, and player/enemy management.
 */
import { classifyInitError } from './InitErrorClassifier.js';
export { classifyInitError };

export class GameEngine {
    constructor() {
        this.state = EngineState.UNINITIALIZED;
        this.context = new EngineContext(this);
        this.isTerrainLoaded = false;
        this.isPaused = false;
        this.entitiesDirty = false;
        this.scene = null;
        this.camera = null;
        this.debugCamera = null;
        this.orbitControls = null;
        this.renderer = null;
        this.clock = new THREE.Clock();
        this.animFrameId = null;
        this._initErrorTimer = null;

        // Subsystems
        this.visualManager = null;
        this.physicsEngine = null;
        this.audioManager = null;
        this.player = null;
        this.playerHud = null;
        this.uiManager = null;
        this.lutEditor = null;
        this.particleIntegration = null;
        this.slashSplitEffect = null;
        this.frustumCuller = null;
        this.foliageCuller = null;
        this.networkManager = null;

        // GUIs
        this.gui = null;
        this.audioGui = null;
        this.mobGui = null;

        // Entities & Collections
        this.mobs = [];
        this.entities = [];
        this.physicsObjects = [];
        this.groundMesh = null;
        this.groundCrumble = null;
        this.terrain = null;
        this.foliageRoot = null;
        this.sword = null;
        this.envMapRenderTarget = null;
        this.skyImage = null;
        this.groundTexture = null;
        this.rapierWorld = null;
        this.terrainCollider = null;

        // Parameters
        this.isMobilePerfMode = shouldUseMobilePerfProfile(detectMobileDevice());
        this.isFreeCam = false;
        this.isStudioOpen = false;
        this.wasPaused = false;
        this._smoothDelta = 1 / 60;
        this._mobileRafSamples = 0;
        this._mobileRafAccumMs = 0;
        this._mobileLastRafMs = 0;
        this._mobileHighHzActive = false;
        this._mobileFrameParity = 0;
        this.debugKeys = { w: false, a: false, s: false, d: false };

        // Bound Event Handlers for deterministic cleanup
        this._boundAnimate = this._animate.bind(this);
        this._boundOnResize = this._onResize.bind(this);
        this._boundOnGameClick = this._onGameClick.bind(this);
        this._boundOnKeyToggleP = this._onKeyToggleP.bind(this);
        this._boundOnKeyToggleO = this._onKeyToggleO.bind(this);
        this._boundOnKeyToggleLUT = this._onKeyToggleLUT.bind(this);
        this._boundOnDebugKeyDown = this._onDebugKeyDown.bind(this);
        this._boundOnDebugKeyUp = this._onDebugKeyUp.bind(this);
        this._boundOnVisibilityChange = this._onVisibilityChange.bind(this);
    }

    /**
     * Boots the game engine, streams assets, initializes subsystems,
     * pre-warms shaders, and begins the animation loop.
     */
    async start() {
        if (this.state === EngineState.INITIALIZING || this.state === EngineState.RUNNING) {
            console.warn('[GameEngine] Already initializing or running, ignoring start request.');
            return;
        }

        this.state = EngineState.INITIALIZING;
        this.isTerrainLoaded = false;
        this.isPaused = false;
        window.isGameInitializing = true;
        window.terrainLoaded = false;
        window.inGame = true;
        window.gameState = 'PLAYING';

        try {
            this._setupDOMStyles();
            this._setupThreeCore();
            this._setupGUIPanels();
            window.edgeParams = {
                numNodes: 12,
                startY: -0.85,
                endY: 1.7,
                curveX: -0.24,
                curveZ: 0.03,
                offsetX: 0.0,
                offsetZ: 0.0,
                radius: 0.05,
                rotX: 0.0,
                rotY: 0.0,
                rotZ: 80.0,
                particleSize: 0.09
            };

            // Initialize Rapier Physics Engine
            if (window.updateGameLoadingProgress) window.updateGameLoadingProgress(10, 'INITIALIZING PHYSICS & SPATIAL KERNEL...');
            await RAPIER.init();
            if (this.state === EngineState.DISPOSED || window.gameState === 'MENU' || !window.inGame) {
                this.dispose();
                return;
            }
            this.rapierWorld = new RAPIER.World({ x: 0.0, y: -22.0 * SCALE, z: 0.0 });
            window.rapierWorld = this.rapierWorld;

            this._setupSubsystems();
            this._setupInputListeners();
            this._setupResolutionAndResize();
            this._setupEnvironmentDefaults();

            // Stream assets & build scene
            await this._streamAssetsAndBuildScene();

            // Check if user cancelled or returned to menu while loading
            if (this.state === EngineState.DISPOSED || window.gameState === 'MENU' || !window.inGame) {
                this.dispose();
                return;
            }

            // Snap player and pre-warm pipeline
            await this._prewarmPipeline();

            if (this.state === EngineState.DISPOSED || window.gameState === 'MENU' || !window.inGame) {
                this.dispose();
                return;
            }

            // Ready!
            this.state = EngineState.RUNNING;
            this.isTerrainLoaded = true;
            this.isPaused = false;
            window.isGameInitializing = false;
            window.terrainLoaded = true;

            if (window.updateGameLoadingProgress) {
                window.updateGameLoadingProgress(100, 'FIELD READY.');
            }

            await new Promise(r => setTimeout(r, 120));

            if (this.state === EngineState.DISPOSED || window.gameState === 'MENU' || !window.inGame) {
                this.dispose();
                return;
            }

            if (window.hideGameLoadingScreen) {
                window.hideGameLoadingScreen();
            }

            if (this.playerHud) {
                this.playerHud.setVisible(true);
            }

            // Attempt seamless pointer lock engagement if permitted
            if (this.player && typeof this.player.lock === 'function' && (!this.player.controls || !this.player.controls.isLocked)) {
                try {
                    this.player.lock();
                } catch (_) {}
            }

            // Start animation loop
            this.clock.start();
            this.animFrameId = requestAnimationFrame(this._boundAnimate);

        } catch (error) {
            console.error('[GameEngine] Fatal initialization error:', error);
            this._handleInitError(error);
        }
    }

    _setupDOMStyles() {
        if (typeof document !== 'undefined' && document.body && document.body.classList) {
            document.body.classList.toggle('agy-mobile-perf', this.isMobilePerfMode);
        }
        if (!document.getElementById('game-canvas-styles')) {
            const canvasStyles = document.createElement('style');
            canvasStyles.id = 'game-canvas-styles';
            canvasStyles.innerHTML = 'canvas { display: block !important; }';
            document.head.appendChild(canvasStyles);
        }
    }

    _createWebGLRenderer() {
        let primaryErr = null;
        try {
            // High-performance GPU preference (prevents dual-GPU laptops from selecting integrated GPU)
            // and stencil: false (unused in our pipeline, saves VRAM bandwidth every clear & render pass)
            const r = new THREE.WebGLRenderer({
                antialias: false,
                powerPreference: 'high-performance',
                stencil: false
            });
            if (r && typeof r.getContext === 'function' && r.getContext()) {
                return r;
            }
            if (r && typeof r.dispose === 'function') r.dispose();
        } catch (err) {
            primaryErr = err;
        }

        // Fallback attempt without high-performance hint (works on some software / low-power GPU drivers)
        try {
            const fallback = new THREE.WebGLRenderer({
                antialias: false,
                stencil: false
            });
            if (fallback && typeof fallback.getContext === 'function' && fallback.getContext()) {
                return fallback;
            }
            if (fallback && typeof fallback.dispose === 'function') fallback.dispose();
        } catch (fallbackErr) {
            const webglErr = new Error(
                `WebGL rendering context is unavailable (${(fallbackErr && fallbackErr.message) || (primaryErr && primaryErr.message) || 'no WebGL context'}).`
            );
            webglErr.code = 'WEBGL_UNAVAILABLE';
            webglErr.cause = fallbackErr || primaryErr;
            throw webglErr;
        }

        const webglErr = new Error('WebGL rendering context is unavailable in this browser or device.');
        webglErr.code = 'WEBGL_UNAVAILABLE';
        webglErr.cause = primaryErr;
        throw webglErr;
    }

    _setupThreeCore() {
        installShadowShaderPatch();
        this.scene = new THREE.Scene();
        // The world origin is fixed. Re-composing it would force a full matrix
        // rebuild, including static children, on every Three.js render.
        this.scene.matrixAutoUpdate = false;
        this.scene.background = new THREE.Color('#ffac51');
        this.contactShadows = new ContactShadowSystem(this.scene);
        this._lastContactMobCount = -1;
        this._contactSurface = createContactSample();
        this._remoteSurface = createContactSample();
        this._shadowAge = 0;

        this.camera = new THREE.PerspectiveCamera(105, (window.innerWidth / window.innerHeight) * 1.26, 0.1, 1000);

        this.renderer = this._createWebGLRenderer();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.setPixelRatio(this.isMobilePerfMode ? Math.min(window.devicePixelRatio || 1, 1.0) : Math.min(window.devicePixelRatio, 1.5));
        this.renderer.shadowMap.enabled = false;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.0;
        document.body.appendChild(this.renderer.domElement);

        const initialAnamorphic = 1.26;
        const initialFov = 105;
        this.debugCamera = new THREE.PerspectiveCamera(initialFov, (window.innerWidth / window.innerHeight) * initialAnamorphic, 0.1, 1000);
        this.orbitControls = new OrbitControls(this.debugCamera, this.renderer.domElement);
        this.orbitControls.enabled = false;
    }

    _setupGUIPanels() {
        window.mobParams = {
            windBladeSpeed: 100,
            windBladeAcceleration: -30
        };
        this.mobGui = null;

        if (!RELEASE_CONFIG.enableDevGui) {
            this.gui = null;
            this.audioGui = null;
            window.audioGui = null;
            return;
        }

        this.gui = new GUI({ width: 300 });
        this.gui.hide();

        this.audioGui = new GUI({ title: 'Audio Customizer (O Key)', width: 330 });
        this.audioGui.domElement.style.position = 'fixed';
        this.audioGui.domElement.style.top = '15px';
        this.audioGui.domElement.style.setProperty('left', '15px', 'important');
        this.audioGui.domElement.style.setProperty('right', 'auto', 'important');
        this.audioGui.domElement.style.setProperty('z-index', '99999', 'important');
        this.audioGui.hide();
        window.audioGui = this.audioGui;

        const mobFolder = this.gui.addFolder('Enemies & Mobs');
        const windBladeFolder = mobFolder.addFolder('Wind Blade');
        windBladeFolder.add(window.mobParams, 'windBladeSpeed', 0, 150, 1).name('Speed').onChange(val => {
            this.mobs.forEach(m => { m.windBladeSpeed = val; });
        });
        windBladeFolder.add(window.mobParams, 'windBladeAcceleration', -100, 100, 1).name('Acceleration').onChange(val => {
            this.mobs.forEach(m => { m.windBladeAcceleration = val; });
        });
        mobFolder.close();
    }

    _updateGuiLayout() {
        // Layout managed directly by main gui instance
    }

    _setupSubsystems() {
        window.uiManager = new UIManager();
        this.uiManager = window.uiManager;

        this.physicsObjects = [];
        window.physicsObjects = this.physicsObjects;
        this.physicsEngine = new PhysicsEngine(this.physicsObjects);
        window.physicsEngine = this.physicsEngine;

        // GPU Particle Engine
        try {
            this.particleIntegration = createParticleIntegration({
                gl: this.renderer.getContext(),
                disposer: Disposer,
                maxTotalParticles: this.isMobilePerfMode ? 8000 : 40000,
                renderer: { restoreState: false }
            });
            window.particleIntegration = this.particleIntegration;
            window.particleSystem = this.particleIntegration;
            window.getParticles = () => window.particleIntegration;
        } catch (e) {
            console.error('[ParticleEngine] Failed to boot particles:', e);
        }

        // Optimized Physically-Based High-Carbon Steel Sparks (compact active pool, zero idle cost)
        try {
            this.physicalSparks = new PhysicalSparks(this.scene, this.renderer, {
                mobilePerfMode: this.isMobilePerfMode,
                getGroundY: (x, z, refY) => {
                    const pPos = this.player?.body?.physics?.position;
                    if (pPos) {
                        const dx = x - pPos.x;
                        const dz = z - pPos.z;
                        if (dx * dx + dz * dz < 36.0) return pPos.y;
                    }
                    if (this.rapierWorld) {
                        _sparkGroundRay.origin.x = x;
                        _sparkGroundRay.origin.y = (refY || 10) + 2.0;
                        _sparkGroundRay.origin.z = z;
                        const hit = this.rapierWorld.castRay(_sparkGroundRay, 40.0, true, 0, CollisionGroups.GROUND_QUERY);
                        const toi = hit ? (hit.timeOfImpact ?? hit.toi) : null;
                        if (typeof toi === 'number' && toi < 40.0) {
                            return _sparkGroundRay.origin.y - toi;
                        }
                    }
                    return (typeof window.spawnGroundY === 'number') ? window.spawnGroundY : -10.74;
                }
            });
            window.physicalSparks = this.physicalSparks;
        } catch (e) {
            console.error('[PhysicalSparks] Failed to boot physical sparks:', e);
        }

        // Visual Post-Processing Manager
        this.visualManager = new VisualManager(this.renderer, this.scene, this.camera, this.gui, {
            mobilePerfMode: this.isMobilePerfMode
        });
        window.visualManager = this.visualManager;

        // Slash Split Effect
        this.slashSplitEffect = new SlashSplitEffect(this.scene, this.renderer);
        window.slashSplitEffect = this.slashSplitEffect;

        // Apply saved video/visual settings
        const initialSettings = (window.state && window.state.settings) || window.savedSettings;
        if (initialSettings) {
            if (initialSettings.quality) this.visualManager.setQuality(initialSettings.quality, initialSettings);
            if (initialSettings.anisotropy !== undefined && this.visualManager.setAnisotropy) {
                this.visualManager.setAnisotropy(initialSettings.anisotropy);
            }
            if (initialSettings.antiAliasing !== undefined && this.visualManager.setAntiAliasing) {
                this.visualManager.setAntiAliasing(initialSettings.antiAliasing);
            }
            if (initialSettings.shadowQuality !== undefined && this.visualManager.setShadowQuality) {
                this.visualManager.setShadowQuality(initialSettings.shadowQuality);
            }
            if (initialSettings.brightness !== undefined) this.visualManager.setBrightness(initialSettings.brightness / 100);
            if (initialSettings.bloomEnabled !== undefined || initialSettings.bloomStrength !== undefined) {
                this.visualManager.setBloom(initialSettings.bloomEnabled, initialSettings.bloomStrength);
            }
            const mbStrength = initialSettings.motionBlurStrength !== undefined ? initialSettings.motionBlurStrength : initialSettings.motionBlurDamp;
            if (initialSettings.motionBlurEnabled !== undefined || mbStrength !== undefined) {
                this.visualManager.setMotionBlur(initialSettings.motionBlurEnabled, mbStrength);
            }
            if (initialSettings.fov !== undefined && this.visualManager.setFov) {
                this.visualManager.setFov(initialSettings.fov);
            }
            if (initialSettings.anamorphic !== undefined && this.visualManager.setAnamorphic) {
                this.visualManager.setAnamorphic(initialSettings.anamorphic);
            }
            if (initialSettings.sprintSpeedLines !== undefined && this.visualManager.setSpeedLinesEnabled) {
                this.visualManager.setSpeedLinesEnabled(initialSettings.sprintSpeedLines);
            }
        }

        // LUT Editor
        this.lutEditor = new LUTEditor(this.visualManager.lutPass, this.visualManager);
        this.lutEditor.mount(document.body);
        window.lutEditor = this.lutEditor;

        const lutPreset = (initialSettings && initialSettings.lutPreset) || 'Standard';
        const lutIntensity = (initialSettings && initialSettings.lutIntensity !== undefined) ? initialSettings.lutIntensity / 100 : 1.0;
        if (this.visualManager.lutPass && this.visualManager.lutPass.uniforms && this.visualManager.lutPass.uniforms['intensity']) {
            this.visualManager.lutPass.uniforms['intensity'].value = lutIntensity;
            this.visualManager.lutPass.enabled = (lutIntensity > 0.001);
        }
        this.lutEditor.params.intensity = lutIntensity;

        if (lutPreset === 'Cinematic') {
            this.lutLoadPromise = this.lutEditor.loadPreset('./assets/lut/Cinematic.cube', 'Cinematic');
        } else if (lutPreset === 'Neutral') {
            this.lutEditor.reset();
            this.lutLoadPromise = Promise.resolve();
        } else {
            this.lutLoadPromise = this.lutEditor.loadPreset('./assets/lut/Standard.cube', 'Standard');
        }

        // Player HUD
        if (!window.playerHud) {
            window.playerHud = new PlayerHud(document.body);
        }
        this.playerHud = window.playerHud;
        this.playerHud.setVisible(false);

        // Player Entity
        this.player = new Player(this.scene, this.camera, document.body, this.gui, this.rapierWorld);
        window.player = this.player;
        if (this.visualManager && typeof this.visualManager.setPlayer === 'function') {
            this.visualManager.setPlayer(this.player);
        }

        this.playerHud.setHealth(this.player.health, this.player.maxHealth);
        this.playerHud.setStamina(this.player.stamina);
        const activeMob = this.player.activeMobilitySkill || this.player.teleportAbility;
        if (activeMob) this.playerHud.setTeleportCharges(activeMob.charges, activeMob.maxCharges);
        this.playerHud.setWeaponMode(this.player.combatMode === 'SWORD' ? 'KATANA' : 'GRAB');
        if (typeof this.playerHud.setPerspective === 'function') {
            const camMode = this.player?.cameraSystem?.mode || 'THIRD_PERSON';
            this.playerHud.setPerspective(camMode);
        }
        if (typeof this.playerHud.setupGui === 'function' && this.gui) {
            this.playerHud.setupGui(this.gui);
        }
        if (this.player?.cameraSystem && typeof this.player.cameraSystem.setupGui === 'function' && this.gui) {
            this.player.cameraSystem.setupGui(this.gui);
        }
        if (this.player?.body?.animator && typeof this.player.body.animator.setupGui === 'function' && this.gui) {
            this.player.body.animator.setupGui(this.gui);
        }

        if (window.applyGameplaySettings) {
            window.applyGameplaySettings(initialSettings);
        }

        // Audio Manager
        if (!window.audioManager) {
            window.audioManager = new AudioManager();
        }
        this.audioManager = window.audioManager;
        this.audioManager.unlock();
        if (window.applyAudioSettings) {
            window.applyAudioSettings(initialSettings);
        }
        this.audioManager.initSpatial(this.scene, this.camera, {
            occluders: this.player.collidables
        });
        this.audioManager.startAmbientBreeze();

        // Wire Audio Customizer GUI (O key panel)
        if (this.audioGui && typeof this.audioManager.addTeleportGui === 'function') {
            this.audioManager.addTeleportGui(this.audioGui);
        }

        // Cullers
        this.foliageCuller = this.isMobilePerfMode
            ? new FoliageCuller(68, 16, 34)
            : new FoliageCuller(110, 26, 54);
        this.foliageCuller.skipInstanceCompaction = this.isMobilePerfMode;
        window.foliageCuller = this.foliageCuller;

        this.frustumCuller = new FrustumCuller(this.camera);
        window.frustumCuller = this.frustumCuller;

        // Register core subsystems into zero-GC EngineContext
        this.context.register('physics', this.physicsEngine);
        this.context.register('visual', this.visualManager);
        this.context.register('audio', this.audioManager);
        this.context.register('particles', this.particleIntegration);
        this.context.register('player', this.player);
        this.context.register('hud', this.playerHud);
        this.context.register('ui', this.uiManager);
        this.context.register('lut', this.lutEditor);
        this.context.register('frustumCuller', this.frustumCuller);
        this.context.register('foliageCuller', this.foliageCuller);
        this.context.register('slashSplitEffect', this.slashSplitEffect);
        if (this.networkManager) {
            this.context.register('network', this.networkManager);
        }

        window.mobs = this.mobs;
        window.entities = this.entities;
        window.entitiesDirty = false;
        window.BasicMobClass = BasicMobV2;
        window.Disposer = Disposer;
        window.WindBlade = WindBlade;
    }

    _setupInputListeners() {
        window.addEventListener('keydown', this._boundOnKeyToggleP);
        window.addEventListener('keydown', this._boundOnKeyToggleO);
        window.addEventListener('keydown', this._boundOnKeyToggleLUT);
        window.addEventListener('keydown', this._boundOnDebugKeyDown);
        window.addEventListener('keyup', this._boundOnDebugKeyUp);
        document.body.addEventListener('click', this._boundOnGameClick);
        window.addEventListener('resize', this._boundOnResize, false);
        document.addEventListener('visibilitychange', this._boundOnVisibilityChange);
    }

    _setupResolutionAndResize() {
        const initialSettings = (window.state && window.state.settings) || window.savedSettings;
        window.currentResolution = (initialSettings && initialSettings.resolution) || 'NATIVE';

        window.setScreenResolution = (resStr) => {
            if (!resStr) resStr = 'NATIVE';
            window.currentResolution = resStr;
            let targetW = window.innerWidth;
            let targetH = window.innerHeight;

            if (resStr !== 'NATIVE') {
                const parts = resStr.toLowerCase().split('x');
                const baseH = parts.length === 2 ? parseInt(parts[1], 10) : 720;
                if (!isNaN(baseH) && baseH > 0) {
                    const aspect = window.innerWidth / window.innerHeight;
                    targetH = Math.min(window.innerHeight, baseH);
                    targetW = Math.round(targetH * aspect);
                }
            }

            if (this.renderer && this.renderer.domElement) {
                this.renderer.domElement.style.width = '100vw';
                this.renderer.domElement.style.height = '100vh';
                this.renderer.setSize(targetW, targetH, false);
            }
            if (this.visualManager) {
                this.visualManager.setSize(targetW, targetH);
            }
            const anamorphic = (this.visualManager && this.visualManager.params) ? this.visualManager.params.anamorphic : 1.26;
            const targetAspect = (window.innerWidth / window.innerHeight) * anamorphic;
            if (this.camera) {
                this.camera.aspect = targetAspect;
                this.camera.updateProjectionMatrix();
            }
            if (this.debugCamera) {
                this.debugCamera.aspect = targetAspect;
                this.debugCamera.updateProjectionMatrix();
            }
        };

        window.setScreenResolution(window.currentResolution);
    }

    _setupEnvironmentDefaults() {
        this.envParams = {
            skyColor: '#ffac51',
            useSkyImage: true,
            skyGlow: 1,
            fogType: 'Exponential',
            fogNear: 0,
            fogFar: 113,
            fogDensity: 0.01,
            waterHeight: -1.5,
            mapLimit: 98.0,
            showBorders: false
        };
        window.envParams = this.envParams;
        this.scene.backgroundIntensity = this.envParams.skyGlow;
        this.scene.fog = new THREE.FogExp2(this.envParams.skyColor, this.envParams.fogDensity);

        // Map Boundaries setup
        const borderMaterial = new THREE.MeshBasicMaterial({ 
            color: 0xff0000, 
            wireframe: true, 
            transparent: true, 
            opacity: 0.5 
        });
        this.borderWalls = new THREE.Group();
        const wallGeo = new THREE.PlaneGeometry(1, 100);
        for (let i = 0; i < 4; i++) {
            this.borderWalls.add(new THREE.Mesh(wallGeo, borderMaterial));
        }
        this.scene.add(this.borderWalls);
        this._updateBorders();

        // Lighting: cool sky fill in shadows + warm golden sun for depth contrast (freeze static transforms)
        const hemiLight = new THREE.HemisphereLight(0x9cb9dc, 0x73563f, 0.62);
        hemiLight.updateMatrix();
        hemiLight.matrixAutoUpdate = false;
        this.hemiLight = hemiLight;
        this.scene.add(hemiLight);
        const directionalLight = new THREE.DirectionalLight(0xffe7c7, 1.18);
        directionalLight.position.set(10, 20, 10);
        directionalLight.castShadow = false;
        directionalLight.shadow.mapSize.width = 1024;
        directionalLight.shadow.mapSize.height = 1024;
        directionalLight.shadow.camera.near = 1.0;
        directionalLight.shadow.camera.far = 120.0;
        const shadowD = 18.0;
        directionalLight.shadow.camera.left = -shadowD;
        directionalLight.shadow.camera.right = shadowD;
        directionalLight.shadow.camera.top = shadowD;
        directionalLight.shadow.camera.bottom = -shadowD;
        directionalLight.shadow.bias = -0.00028;
        directionalLight.shadow.normalBias = 0.013;
        directionalLight.shadow.camera.updateProjectionMatrix();
        directionalLight.updateMatrix();
        directionalLight.matrixAutoUpdate = false;
        directionalLight.target.updateMatrix();
        directionalLight.target.matrixAutoUpdate = false;
        this.directionalLight = directionalLight;
        this.scene.add(directionalLight);
        this.scene.add(directionalLight.target);
        if (this.visualManager && typeof this.visualManager.setDirectionalLight === 'function') {
            this.visualManager.setDirectionalLight(this.directionalLight, (quality) => {
                applySunLighting(directionalLight, hemiLight, quality.enabled);
                this._lastShadowProjR = undefined;
                this._lastShadowProjU = undefined;
                this._lastShadowProjD = undefined;
            });
        }

        // Plasma Edge Parameters
        window.edgeParams = {
            numNodes: 12,
            startY: -0.85,
            endY: 1.7,
            curveX: -0.24,
            curveZ: 0.03,
            offsetX: 0.0,
            offsetZ: 0.0,
            radius: 0.05,
            rotX: 0.0,
            rotY: 0.0,
            rotZ: 80.0,
            particleSize: 0.09
        };

        // Hook GUI folders
        this._addEnvironmentGUIFolders();
    }

    _updateBorders() {
        const limit = this.envParams.mapLimit;
        this.borderWalls.visible = this.envParams.showBorders;
        this.borderWalls.children[0].position.set(0, 50, limit);
        this.borderWalls.children[0].scale.set(limit * 2, 1, 1);
        this.borderWalls.children[0].rotation.y = Math.PI;

        this.borderWalls.children[1].position.set(0, 50, -limit);
        this.borderWalls.children[1].scale.set(limit * 2, 1, 1);
        this.borderWalls.children[1].rotation.y = 0;

        this.borderWalls.children[2].position.set(limit, 50, 0);
        this.borderWalls.children[2].scale.set(limit * 2, 1, 1);
        this.borderWalls.children[2].rotation.y = -Math.PI / 2;

        this.borderWalls.children[3].position.set(-limit, 50, 0);
        this.borderWalls.children[3].scale.set(limit * 2, 1, 1);
        this.borderWalls.children[3].rotation.y = Math.PI / 2;
    }

    _addEnvironmentGUIFolders() {
        if (!this.gui) return;
        const envFolder = this.gui.addFolder('Environment');
        const updateFog = () => {
            if (this.envParams.fogType === 'None') this.scene.fog = null;
            else if (this.envParams.fogType === 'Linear') this.scene.fog = new THREE.Fog(this.envParams.skyColor, this.envParams.fogNear, this.envParams.fogFar);
            else if (this.envParams.fogType === 'Exponential') this.scene.fog = new THREE.FogExp2(this.envParams.skyColor, this.envParams.fogDensity);
        };

        envFolder.add(this.envParams, 'useSkyImage').name('Use Sky Image').onChange(val => {
            if (val && this.skyImage) {
                this.scene.background = this.skyImage;
                this.scene.environment = this.envMapRenderTarget ? this.envMapRenderTarget.texture : this.skyImage;
            } else {
                this.scene.background = new THREE.Color(this.envParams.skyColor);
                this.scene.environment = null;
            }
        });
        envFolder.add(this.envParams, 'skyGlow', 0.1, 5.0, 0.1).name('Sky Glow Multiplier').onChange(val => {
            this.scene.backgroundIntensity = val;
        });
        envFolder.addColor(this.envParams, 'skyColor').name('Sky/Fog Color').onChange(val => {
            if (!this.envParams.useSkyImage) this.scene.background = new THREE.Color(val);
            if (this.scene.fog) this.scene.fog.color.set(val);
            this.envParams.skyColor = val;
        });
        envFolder.add(this.envParams, 'fogType', ['None', 'Linear', 'Exponential']).name('Fog Type').onChange(updateFog);
        envFolder.add(this.envParams, 'fogNear', 0, 200, 1).name('Linear Fog Start').onChange(updateFog);
        envFolder.add(this.envParams, 'fogFar', 10, 1000, 1).name('Linear Fog End').onChange(updateFog);
        envFolder.close();

        const boundsFolder = this.gui.addFolder('Map Boundaries');
        boundsFolder.add(this.envParams, 'mapLimit', 10, 200, 1).name('Map Boundary Limit').onChange(() => this._updateBorders());
        boundsFolder.add(this.envParams, 'showBorders').name('Show Invisible Walls').onChange(() => this._updateBorders());
        boundsFolder.close();

        const edgeFolder = this.gui.addFolder('Sword Plasma Edge');
        edgeFolder.add(window.edgeParams, 'particleSize', 0.01, 0.3, 0.005).name('Spark Size').onChange(val => {
            if (this.player && this.player.slashAbility && this.player.slashAbility.trail && this.player.slashAbility.trail.particleMesh) {
                this.player.slashAbility.trail.particleMesh.material.size = val;
            }
        });
        edgeFolder.add(window.edgeParams, 'startY', -2.0, 5.0, 0.05).name('Edge Start Y');
        edgeFolder.add(window.edgeParams, 'endY', -2.0, 5.0, 0.05).name('Edge End Y');
        edgeFolder.add(window.edgeParams, 'offsetX', -1.0, 1.0, 0.01).name('Offset X');
        edgeFolder.add(window.edgeParams, 'offsetZ', -1.0, 1.0, 0.01).name('Offset Z');
        edgeFolder.add(window.edgeParams, 'curveX', -0.5, 0.5, 0.01).name('Curve X Amount');
        edgeFolder.add(window.edgeParams, 'curveZ', -0.5, 0.5, 0.01).name('Curve Z Amount');
        edgeFolder.add(window.edgeParams, 'radius', 0.01, 0.2, 0.005).name('Visual Thickness');
        edgeFolder.add(window.edgeParams, 'rotX', -180, 180, 1).name('Rotation X');
        edgeFolder.add(window.edgeParams, 'rotY', -180, 180, 1).name('Rotation Y');
        edgeFolder.add(window.edgeParams, 'rotZ', -180, 180, 1).name('Rotation Z');
        edgeFolder.close();

        const debugFolder = this.gui.addFolder('Debug Tools');
        debugFolder.add(this, 'isFreeCam').name('Free Cam (Orbit)').onChange(val => {
            window.isFreeCam = val;
            if (val) {
                this.player.controls.unlock();
                this.debugCamera.position.copy(this.camera.position);
                this.debugCamera.fov = this.camera.fov;
                this.debugCamera.aspect = this.camera.aspect;
                this.debugCamera.updateProjectionMatrix();
                this.orbitControls.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10));
                this.visualManager.setCamera(this.debugCamera);
                this.orbitControls.enabled = true;
            } else {
                this.camera.fov = this.visualManager.params.fov;
                this.camera.aspect = (window.innerWidth / window.innerHeight) * (this.visualManager.params.anamorphic || 1.26);
                this.camera.updateProjectionMatrix();
                this.visualManager.setCamera(this.camera);
                this.orbitControls.enabled = false;
            }
        });
        debugFolder.close();

        const lodFolder = this.gui.addFolder('Foliage LOD Optimization');
        lodFolder.add(this.foliageCuller, 'showGrass').name('Show Grass');
        lodFolder.add(this.foliageCuller, 'cullDist', 50, 350, 10).name('Max Distance');
        lodFolder.add(this.foliageCuller, 'lodDist', 15, 120, 2).name('High-Detail Dist');
        lodFolder.close();

        const cullingFolder = this.gui.addFolder('Optimization (Culling)');
        cullingFolder.add(this.frustumCuller.params, 'fovOffset', -80, 80, 1).name('Frustum View Offset');
        cullingFolder.close();
    }

    async _streamAssetsAndBuildScene() {
        if (window.updateGameLoadingProgress) window.updateGameLoadingProgress(15, 'STREAMING GEOMETRY & ASSETS...');
        const textureLoader = new THREE.TextureLoader();
        const loader = new GLTFLoader();

        const macroPromise = (this.player.slashAbility && this.player.slashAbility.macroPromise)
            ? this.player.slashAbility.macroPromise
            : Promise.resolve();

        const [terrainGltf, swordGltf, loadedGroundTex, loadedSkyTex] = await Promise.all([
            loadGLTFAsync(loader, './assets/models/terrainmain.glb'),
            loadGLTFAsync(loader, './assets/models/Sword.glb'),
            loadTextureAsync(textureLoader, './assets/textures/terrainmaintexture.jpg'),
            loadTextureAsync(textureLoader, './assets/textures/Sky.png').catch(err => {
                console.warn('[GameEngine] Sky texture fallback:', err);
                return null;
            }),
            this.lutLoadPromise,
            macroPromise
        ]);

        if (this.state === EngineState.DISPOSED || window.gameState === 'MENU' || !window.inGame) {
            if (terrainGltf && terrainGltf.scene) Disposer.purgeObject3D(terrainGltf.scene);
            if (swordGltf && swordGltf.scene) Disposer.purgeObject3D(swordGltf.scene);
            if (loadedGroundTex) loadedGroundTex.dispose();
            if (loadedSkyTex) loadedSkyTex.dispose();
            return;
        }

        this.groundTexture = loadedGroundTex;
        this.groundTexture.flipY = false;
        this.groundTexture.colorSpace = THREE.SRGBColorSpace;
        this.groundTexture.wrapS = THREE.RepeatWrapping;
        this.groundTexture.wrapT = THREE.RepeatWrapping;
        this.groundTexture.repeat.set(43.5564, 43.5564);
        if (this.visualManager && typeof this.visualManager.applyAnisotropyToTexture === 'function') {
            this.visualManager.applyAnisotropyToTexture(this.groundTexture);
        }

        this.skyImage = loadedSkyTex;
        if (this.skyImage) {
            this.skyImage.mapping = THREE.EquirectangularReflectionMapping;
            this.skyImage.colorSpace = THREE.SRGBColorSpace;
            this.skyImage.generateMipmaps = false;
            this.skyImage.minFilter = THREE.LinearFilter;
            this.skyImage.magFilter = THREE.LinearFilter;
            if (this.envParams.useSkyImage) {
                this.scene.background = this.skyImage;
                const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
                pmremGenerator.compileEquirectangularShader();
                this.envMapRenderTarget = pmremGenerator.fromEquirectangular(this.skyImage);
                this.scene.environment = this.envMapRenderTarget.texture;
                pmremGenerator.dispose();
            }
        }

        if (window.updateGameLoadingProgress) window.updateGameLoadingProgress(55, 'BUILDING SPATIAL COLLISION TREES...');

        this.terrain = terrainGltf.scene;
        this.terrain.scale.set(100, 100, 100);
        this.terrain.rotation.x = -1.49539;
        this.terrain.rotation.y = 0.092654;
        this.terrain.rotation.z = -3.14159;

        const grassWindUniforms = {
            uChaseView: { value: new THREE.Vector4(0, 0, 0, 0) },
            uGroundImpact: { value: new THREE.Vector4(0, 0, 0, 0) },
            uTime: { value: 0.0 },
            uWindSpeed: { value: 1.0 },
            uWindStrength: { value: 0.02 },
            uGrassRootColor: { value: new THREE.Color('#000000') },
            uGrassTipColor: { value: new THREE.Color('#bb9704') },
            uCameraPos: { value: new THREE.Vector3() },
            uCullDist: { value: this.foliageCuller ? this.foliageCuller.cullDist : 110.0 }
        };
        this.grassWindUniforms = grassWindUniforms;
        window.grassWindUniforms = grassWindUniforms;

        const speciesMaterials = {};
        const unusedOriginalFoliageMats = new Set();
        const flowerMaterials = [];
        const daisyParams = { color: '#ffffff', emissiveColor: '#fff5c0', emissiveIntensity: 0.2 };
        const foliageMeshes = [];

        this.terrain.traverse((child) => {
            if (child.isMesh) {
                const nameLower = (child.name || '').toLowerCase();
                const isFoliage = nameLower.includes('grass') || nameLower.includes('daisy') || nameLower.includes('flower');
                if (isFoliage) {
                    foliageMeshes.push(child);
                    child.receiveShadow = false;
                    child.castShadow = false;
                }
                const originalMats = Array.isArray(child.material) ? child.material : [child.material];
                const newMats = originalMats.map(m => {
                    if (!m) return m;
                    let species = 'other';
                    if (nameLower.includes('daisy') || nameLower.includes('flower')) species = 'Flower';
                    else if (nameLower.includes('grass')) species = 'Grass';
                    if (species === 'other') return m;

                    unusedOriginalFoliageMats.add(m);
                    const matKey = m.uuid + '_' + species;
                    if (!speciesMaterials[matKey]) {
                        const cloned = m.clone();
                        cloned.vertexColors = false;
                        cloned.defines = { ...cloned.defines, AGY_FOLIAGE: 1 };
                        cloned.metalness = 0.0;
                        cloned.side = THREE.DoubleSide;
                        if (this.isMobilePerfMode) {
                            // Skip expensive PMREM cubemap reflection lookups on dense grass/flowers on mobile TBDR GPUs
                            cloned.envMapIntensity = 0.0;
                        }

                        if (species === 'Flower') {
                            cloned.roughness = 0.6;
                            cloned.color.set(daisyParams.color);
                            cloned.emissive.set(daisyParams.emissiveColor);
                            cloned.emissiveIntensity = daisyParams.emissiveIntensity;
                            cloned.customProgramCacheKey = () => 'daisy_instanced_wind_fade_v3';
                            cloned.onBeforeCompile = (shader) => {
                                shader.uniforms.uTime = grassWindUniforms.uTime;
                                shader.uniforms.uWindSpeed = grassWindUniforms.uWindSpeed;
                                shader.uniforms.uWindStrength = grassWindUniforms.uWindStrength;
                                shader.uniforms.uCameraPos = grassWindUniforms.uCameraPos;
                                shader.uniforms.uCullDist = grassWindUniforms.uCullDist;
                                shader.uniforms.uChaseView = grassWindUniforms.uChaseView;
                                shader.uniforms.uGroundImpact = grassWindUniforms.uGroundImpact;

                                shader.vertexShader = `
                                    uniform float uTime;
                                    uniform float uWindSpeed;
                                    uniform float uWindStrength;
                                    uniform vec3 uCameraPos;
                                    uniform float uCullDist;
                                    uniform vec4 uChaseView;
                                    uniform vec4 uGroundImpact;
                                ` + shader.vertexShader;

                                shader.vertexShader = shader.vertexShader.replace(
                                    '#include <begin_vertex>',
                                    `
                                    #include <begin_vertex>
                                    vec4 instWorldPos = vec4(position, 1.0);
                                    #ifdef USE_INSTANCING
                                        instWorldPos = instanceMatrix * instWorldPos;
                                    #else
                                        instWorldPos = modelMatrix * instWorldPos;
                                    #endif
                                    ${FOLIAGE_VISIBILITY}
                                    if (horizonFade <= 0.001) {
                                        transformed = vec3(0.0);
                                    } else {
                                        transformed.y *= horizonFade;
                                        ${PRESS_FOLIAGE}
                                        float fHeight = clamp((position.y + 0.005) / 0.17, 0.0, 1.0);
                                        float fSway = fHeight * fHeight;
                                        if (fSway > 0.0001) {
                                            float fWave1 = sin(uTime * uWindSpeed + instWorldPos.x * 0.65 + instWorldPos.z * 0.48);
                                            float fWave2 = cos(uTime * (uWindSpeed * 0.75) + instWorldPos.x * 0.45 - instWorldPos.z * 0.72);
                                            float fAmp = (uWindStrength * 0.65) * fSway * horizonFade;
                                            transformed.x += (fWave1 + fWave2 * 0.35) * fAmp;
                                            transformed.z += (fWave1 * 0.55 - fWave2 * 0.45) * fAmp;
                                        }
                                    }
                                    `
                                );
                            };
                            flowerMaterials.push(cloned);
                        } else {
                            cloned.roughness = 0.55;
                            cloned.color.set('#6ba324');
                            cloned.emissive.setHex(0x000000);
                            cloned.emissiveIntensity = 0;
                            cloned.customProgramCacheKey = () => 'grass_instanced_wind_fade_v3';

                            cloned.onBeforeCompile = (shader) => {
                                shader.uniforms.uTime = grassWindUniforms.uTime;
                                shader.uniforms.uWindSpeed = grassWindUniforms.uWindSpeed;
                                shader.uniforms.uWindStrength = grassWindUniforms.uWindStrength;
                                shader.uniforms.uGrassRootColor = grassWindUniforms.uGrassRootColor;
                                shader.uniforms.uGrassTipColor = grassWindUniforms.uGrassTipColor;
                                shader.uniforms.uCameraPos = grassWindUniforms.uCameraPos;
                                shader.uniforms.uCullDist = grassWindUniforms.uCullDist;
                                shader.uniforms.uChaseView = grassWindUniforms.uChaseView;
                                shader.uniforms.uGroundImpact = grassWindUniforms.uGroundImpact;

                                shader.vertexShader = `
                                    uniform float uTime;
                                    uniform float uWindSpeed;
                                    uniform float uWindStrength;
                                    uniform vec3 uCameraPos;
                                    uniform float uCullDist;
                                    uniform vec4 uChaseView;
                                    uniform vec4 uGroundImpact;
                                    varying float vHeightFactor;
                                ` + shader.vertexShader;

                                shader.vertexShader = shader.vertexShader.replace(
                                    '#include <defaultnormal_vertex>',
                                    `
                                    #include <defaultnormal_vertex>
                                    transformedNormal = normalize(mix(transformedNormal, vec3(0.0, 1.0, 0.0), 0.60));
                                    `
                                );

                                shader.vertexShader = shader.vertexShader.replace(
                                    '#include <begin_vertex>',
                                    `
                                    #include <begin_vertex>
                                    float hFactor = clamp((position.y + 0.01) / 0.22, 0.0, 1.0);
                                    vHeightFactor = hFactor;
                                    vec4 instWorldPos = vec4(position, 1.0);
                                    #ifdef USE_INSTANCING
                                        instWorldPos = instanceMatrix * instWorldPos;
                                    #else
                                        instWorldPos = modelMatrix * instWorldPos;
                                    #endif
                                    ${FOLIAGE_VISIBILITY}
                                    if (horizonFade <= 0.001) {
                                        transformed = vec3(0.0);
                                    } else {
                                        transformed.y *= horizonFade;
                                        ${PRESS_FOLIAGE}
                                        float swayWeight = hFactor * hFactor;
                                        if (swayWeight > 0.0001) {
                                            float wave1 = sin(uTime * uWindSpeed + instWorldPos.x * 0.65 + instWorldPos.z * 0.48);
                                            float wave2 = cos(uTime * (uWindSpeed * 0.75) + instWorldPos.x * 0.45 - instWorldPos.z * 0.72);
                                            float wAmp = uWindStrength * swayWeight * horizonFade;
                                            transformed.x += (wave1 + wave2 * 0.4) * wAmp;
                                            transformed.z += (wave1 * 0.6 - wave2 * 0.5) * wAmp;
                                        }
                                    }
                                    `
                                );

                                shader.fragmentShader = `
                                    uniform vec3 uGrassRootColor;
                                    uniform vec3 uGrassTipColor;
                                    varying float vHeightFactor;
                                ` + shader.fragmentShader;

                                shader.fragmentShader = shader.fragmentShader.replace(
                                    '#include <color_fragment>',
                                    `
                                    #include <color_fragment>
                                    diffuseColor.rgb = mix(uGrassRootColor, uGrassTipColor, vHeightFactor);
                                    `
                                );

                                shader.fragmentShader = shader.fragmentShader.replace(
                                    '#include <lights_fragment_end>',
                                    `
                                    #include <lights_fragment_end>
                                    #if NUM_DIR_LIGHTS > 0
                                        float backScatter = max(0.0, dot(geometryNormal, -directionalLights[0].direction));
                                        #ifdef AGY_SUN_RESPONSE
                                            // Translucency follows the same sunlight as the ground underneath.
                                            backScatter *= agySunVisibility * mix(0.68, 1.44, vHeightFactor);
                                        #endif
                                        reflectedLight.directDiffuse += directionalLights[0].color * diffuseColor.rgb * (backScatter * 0.42);
                                    #endif
                                    `
                                );
                            };
                        }
                        speciesMaterials[matKey] = cloned;
                    }
                    return speciesMaterials[matKey];
                });
                child.material = Array.isArray(child.material) ? newMats : newMats[0];
                if (child.name === 'Plane' || child.name === 'Plane.001') {
                    this.groundMesh = child;
                    this.player.collidables.push(child);
                    child.receiveShadow = true;
                    child.castShadow = false;
                    if (child.geometry) {
                        child.geometry.computeBoundsTree();
                    }
                    if (child.material) {
                        child.material.map = this.groundTexture;
                        child.material.defines = { ...child.material.defines, AGY_GROUND: 1 };
                        child.material.roughness = 0.0;
                        child.material.metalness = 0.0;
                        child.material.needsUpdate = true;
                        trackMaterialTextures(child.material);
                    }
                }
            }
        });

        // Synchronize spatial audio occluders now that terrain collidables are populated
        if (this.audioManager && typeof this.audioManager.setOccluders === 'function') {
            this.audioManager.setOccluders(this.player.collidables);
        }

        // Hook WindBlade terrain obstruction raycasting
        WindBlade.worldBlocked = (from, to) => {
            if (!this.groundMesh) return false;
            _bvhRayOrigin.copy(from);
            _bvhRayDir.subVectors(to, from);
            const dist = _bvhRayDir.length();
            if (dist < 0.001) return false;
            _bvhRayDir.normalize();
            _bvhRay.set(_bvhRayOrigin, _bvhRayDir);
            _bvhRay.far = dist;
            _bvhHits.length = 0;
            _bvhRay.intersectObject(this.groundMesh, false, _bvhHits);
            return _bvhHits.length > 0;
        };

        this.scene.add(this.terrain);
        this.terrain.updateMatrix();
        this.terrain.updateMatrixWorld(true);

        // Build spatially-chunked InstancedMesh foliage + 3-tier blade-subset LOD directly in world space
        // AFTER terrain.updateMatrixWorld(true) so every clump's exact matrixWorld is finalized (no double-transform!)
        const instancedFoliage = buildChunkedInstancedFoliage(foliageMeshes, {
            chunkSize: 35,
            lod1KeepEveryN: 4,
            lod1BladeWidenXZ: 1.55,
            lod2KeepEveryN: 9,
            lod2BladeWidenXZ: 2.25,
            detachSourceMeshes: true
        });
        this.foliageRoot = instancedFoliage.rootGroup;
        // All transforms are already baked into world-space instance matrices.
        this.foliageRoot.matrixWorldAutoUpdate = false;
        this.scene.add(this.foliageRoot);

        // Dispose unused uncloned GLB foliage materials now that cloned instanced materials are active
        for (const origMat of unusedOriginalFoliageMats) {
            try { origMat.dispose(); } catch (_) {}
        }

        if (this.groundMesh) {
            this._setupRapierTerrainCollider(this.groundMesh);
            this.groundCrumble = new GroundCrumble(this.scene, this.groundMesh,
                grassWindUniforms.uGroundImpact.value, this.isMobilePerfMode);
        }

        this.terrain.matrixAutoUpdate = false;
        this.terrain.traverse((child) => {
            child.matrixAutoUpdate = false;
        });

        if (this.foliageCuller) {
            this.foliageCuller.addInstancedChunks(
                instancedFoliage.chunks,
                this.foliageRoot,
                instancedFoliage.sharedGeometries
            );
        }
        console.log(
            `[GameEngine] Chunked Instanced Foliage built: ${instancedFoliage.stats.sourceMeshes} clumps -> ` +
            `${instancedFoliage.stats.chunkCount} chunks (${instancedFoliage.stats.instancedMeshCount} InstancedMeshes), ` +
            `LOD0=${(instancedFoliage.stats.lod0Tris / 1e6).toFixed(2)}M, LOD1=${(instancedFoliage.stats.lod1Tris / 1e6).toFixed(2)}M, LOD2=${(instancedFoliage.stats.lod2Tris / 1e6).toFixed(2)}M tris`
        );

        // Keep a pristine clone of Sword.glb for multiplayer RemotePlayer avatars
        this.swordTemplate = swordGltf.scene.clone(true);

        // Setup Grabbable Sword
        this.sword = swordGltf.scene;
        this.sword.position.set(0, 30, -5);
        this.sword.scale.set(1, 1, 1);
        this.sword.traverse((child) => {
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
                Object.defineProperty(child.userData, 'grabbableRoot', { value: this.sword, enumerable: false, writable: true });
                child.userData.isSword = true;
                if (this.player.grabbables) this.player.grabbables.push(child);
            }
        });
        this.scene.add(this.sword);
        if (this.player.grabbables) this.player.grabbables.push(this.sword);
        this.sword.userData.isSword = true;
        this.player.slashAbility.equip(this.sword);

        if (this.player.slashAbility && this.player.slashAbility.trail) {
            this.player.slashAbility.trail.ensureInScene();
        }
        if (typeof window.applyCustomizationToActivePlayer === 'function') {
            window.applyCustomizationToActivePlayer();
        }
        // Apply saved hardware-clamped anisotropic filtering & live shadow shader uniforms
        if (this.visualManager && typeof this.visualManager.applyAnisotropyToObject === 'function') {
            this.visualManager.applyAnisotropyToObject(this.scene);
            if (this.swordTemplate) {
                this.visualManager.applyAnisotropyToObject(this.swordTemplate);
            }
        }
        attachShadowUniformsToObject(this.scene);
        if (this.swordTemplate) {
            attachShadowUniformsToObject(this.swordTemplate);
        }

        const isMultiplayerDuel = !!(window.multiplayerConfig && window.multiplayerConfig.enabled);

        if (isMultiplayerDuel) {
            // In 1v1 PvP duels there are no Golems, so disable the Golem cut PointLight before shader
            // compilation — lets every grass/terrain/character PBR shader compile with NUM_POINT_LIGHTS 0!
            if (this.slashSplitEffect && typeof this.slashSplitEffect.setCutLightEnabled === 'function') {
                this.slashSplitEffect.setCutLightEnabled(false);
            }
            if (this.state !== EngineState.DISPOSED && window.gameState !== 'MENU' && window.inGame) {
                this.networkManager = new NetworkManager(this, window.multiplayerConfig);
                window.networkManager = this.networkManager;
                this.context.register('network', this.networkManager);
                this.networkManager.connect();
            }
        } else {
            // Spawn Mobs onto terrain (Solo / Training Mode)
            for (let i = 0; i < 4; i++) {
                const angle = (i / 4) * Math.PI * 2;
                const spawnX = Math.cos(angle) * 15;
                const spawnZ = Math.sin(angle) * 15;
                let spawnY = 5.0;
                if (this.groundMesh) {
                    _bvhRayOrigin.set(spawnX, 50, spawnZ);
                    _bvhRayDir.set(0, -1, 0);
                    _bvhRay.set(_bvhRayOrigin, _bvhRayDir);
                    _bvhRay.far = 100.0;
                    _bvhHits.length = 0;
                    _bvhRay.intersectObject(this.groundMesh, false, _bvhHits);
                    if (_bvhHits.length > 0) {
                        spawnY = _bvhHits[0].point.y + 1.5;
                    }
                }
                const spawnPos = new THREE.Vector3(spawnX, spawnY, spawnZ);
                const mob = new BasicMobV2(this.scene, this.physicsObjects, spawnPos, {
                    windBladeSpeed: window.mobParams ? window.mobParams.windBladeSpeed : 100,
                    windBladeAcceleration: window.mobParams ? window.mobParams.windBladeAcceleration : -30,
                });
                this.mobs.push(mob);
                if (!this.entities.includes(mob)) this.entities.push(mob);
                if (this.frustumCuller) this.frustumCuller.addEntity(mob, 3.0);
            }
        }
    }

    _setupRapierTerrainCollider(mesh) {
        if (!this.rapierWorld || !mesh || !mesh.geometry) return;
        try {
            mesh.updateMatrixWorld(true);
            const posAttr = mesh.geometry.attributes.position;
            const indexAttr = mesh.geometry.index;
            const matrix = mesh.matrixWorld;

            const numVertices = posAttr.count;
            const transformedVertices = new Float32Array(numVertices * 3);
            const v = new THREE.Vector3();

            for (let i = 0; i < numVertices; i++) {
                v.fromBufferAttribute(posAttr, i).applyMatrix4(matrix);
                transformedVertices[i * 3] = v.x;
                transformedVertices[i * 3 + 1] = v.y;
                transformedVertices[i * 3 + 2] = v.z;
            }

            let indices;
            if (indexAttr) {
                indices = new Uint32Array(indexAttr.array);
            } else {
                indices = new Uint32Array(numVertices);
                for (let i = 0; i < numVertices; i++) indices[i] = i;
            }

            const trimeshFlags = (RAPIER && RAPIER.TriMeshFlags && RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES) || 0;
            const terrainColliderDesc = RAPIER.ColliderDesc.trimesh(transformedVertices, indices, trimeshFlags)
                .setCollisionGroups(CollisionGroups.WORLD);
            this.terrainCollider = this.rapierWorld.createCollider(terrainColliderDesc);
            console.log('[GameEngine] Rapier terrain trimesh collider created with', numVertices, 'vertices. Flags:', trimeshFlags);
        } catch (e) {
            console.error('[GameEngine] Failed to build Rapier terrain collider:', e);
        }
    }

    async _prewarmPipeline() {
        try {
            if (this.groundMesh && this.player) {
                _bvhRayOrigin.set(0, 100, 0);
                _bvhRayDir.set(0, -1, 0);
                _bvhRay.set(_bvhRayOrigin, _bvhRayDir);
                _bvhRay.far = 200.0;
                const hits = _bvhRay.intersectObject(this.groundMesh, false);
                const groundY = hits.length > 0 ? hits[0].point.y : -10.74;
                window.spawnGroundY = groundY;
                if (this.player.body) {
                    this.player.body.teleport(0, groundY + 0.1, 0);
                    this.player.playerY = groundY + 0.1;
                    if (this.player.capsule) {
                        this.player.capsule.position.set(0, groundY + 0.1 + this.player.capsuleOffset, 0);
                    }
                    if (this.player.cameraSystem) {
                        this.player.cameraSystem.snap();
                    }
                }
            }
            this.player.update(0.016);
            this.camera.updateMatrixWorld(true);
            this.scene.updateMatrixWorld(true);
            // Sync instanced foliage uniforms, arena-wide shadow & chunk visibility before shader pre-compilation
            this._updateFoliageView(this.camera);
            const pPhysInit = this.player?.body?.physics;
            if (this.directionalLight && pPhysInit) {
                this._updateDirectionalShadow(pPhysInit.position);
            }
            if (this.frustumCuller) this.frustumCuller.update(this.camera);
            if (this.foliageCuller) {
                this.foliageCuller.update(this.camera.position, this.frustumCuller?.frustum, this.grassWindUniforms?.uWindStrength.value);
            }
        } catch (e) {
            console.warn('[GameEngine] Initial snap warning:', e);
        }

        if (window.updateGameLoadingProgress) {
            window.updateGameLoadingProgress(80, 'PRE-COMPILING SHADERS & PIPELINE...');
        }

        // Three selects different shader variants for the screen and for the
        // composer's linear render target. Compile the one used during play.
        const renderer = this.renderer;
        const previousTarget = renderer.getRenderTarget();
        let compiled;
        try {
            try {
                renderer.setRenderTarget(this.visualManager.composer.readBuffer);
                compiled = renderer.compileAsync
                    ? renderer.compileAsync(this.scene, this.camera)
                    : renderer.compile(this.scene, this.camera);
            } finally {
                renderer.setRenderTarget(previousTarget);
            }
            await compiled;
        } catch (e) {
            console.warn('[GameEngine] Shader compilation warning:', e);
        }

        if (this.state === EngineState.DISPOSED || !window.inGame || window.gameState === 'MENU') return;
        try {
            // The trail meshes are already in the scene. Warm optional effects
            // separately, then draw the world exactly once with the user's settings.
            this.visualManager.prewarm();
            this.visualManager.render(0.016, true);
        } catch (e) {
            console.warn('[GameEngine] Pre-warm render non-fatal:', e);
        }
    }

    _animate() {
        if (this.state === EngineState.DISPOSED || !window.inGame || window.gameState === 'TERMINATED') return;
        this.animFrameId = requestAnimationFrame(this._boundAnimate);

        // Mobile 120Hz+ anti-thermal frame pacer (public mobile builds only):
        // Detects >= 110Hz displays (avg rAF < 9.5ms) and paces to clean locked 60 FPS without affecting 60/90Hz screens.
        if (this.isMobilePerfMode) {
            const nowMs = performance.now();
            if (this._mobileLastRafMs > 0) {
                const rafGap = nowMs - this._mobileLastRafMs;
                if (this._mobileRafSamples < 24 && rafGap > 2 && rafGap < 40) {
                    this._mobileRafAccumMs += rafGap;
                    this._mobileRafSamples++;
                    if (this._mobileRafSamples === 24) {
                        this._mobileHighHzActive = (this._mobileRafAccumMs / 24) < 9.5;
                    }
                }
            }
            this._mobileLastRafMs = nowMs;
            if (this._mobileHighHzActive) {
                this._mobileFrameParity ^= 1;
                if (this._mobileFrameParity === 1) return;
            }
        }

        let rawDelta = this.clock.getDelta();
        if (rawDelta > 0.05) rawDelta = 0.05; // Tight 50ms ceiling prevents single-frame lurches on browser hiccups
        if (rawDelta < 0.0005) rawDelta = 0.0005;

        // Micro-jitter frame-pacing filter: irons out 1-2ms rAF scheduling noise at steady 60/120/144Hz
        // while reacting instantaneously to real framerate shifts (> 6ms change)
        if (Math.abs(rawDelta - this._smoothDelta) < 0.006) {
            this._smoothDelta += (rawDelta - this._smoothDelta) * 0.25;
        } else {
            this._smoothDelta = rawDelta;
        }
        let delta = this._smoothDelta;

        const isPausedOrLoading = (this.state !== EngineState.RUNNING || this.isPaused || !this.isTerrainLoaded) && !this.isFreeCam;
        if (isPausedOrLoading || (window.gameState === 'MENU' && !this.isFreeCam)) {
            this.wasPaused = true;
            return;
        }

        if (this.wasPaused) {
            this.wasPaused = false;
            this.clock.getDelta();
            this._smoothDelta = 1 / 60;
            delta = 0.016;
        }

        // Preserve real wall-clock dt for network send cadence & slow-mo audio filter,
        // while applying CombatJuice hit-stop & impact slow-mo timescale to simulation delta (Zero-GC)
        const realDt = delta;
        let simTimeScale = 1.0;
        if (this.visualManager && this.visualManager.combatJuice) {
            this.visualManager.combatJuice.update();
            simTimeScale = this.visualManager.combatJuice.timeScale;
            delta *= simTimeScale;
        }

        // Step Rapier Physics World (sync timestep to scaled frame dt for hit-stop/slow-mo & high-Hz parity)
        if (this.rapierWorld) {
            this.rapierWorld.timestep = delta;
            this.rapierWorld.step();
        }

        // Update Player & Camera
        if (!this.isFreeCam) {
            this.player.update(delta);
        }

        const activeCam = this.isFreeCam ? this.debugCamera : this.camera;

        // Move the free camera before testing individual clumps at the view edges.
        if (this.isFreeCam) {
            const speed = 0.2 * (delta * 60);
            this.debugCamera.getWorldDirection(_freeCamDir);
            _freeCamRight.crossVectors(_freeCamDir, _worldUp).normalize();
            _freeCamTargetOffset.subVectors(this.orbitControls.target, this.debugCamera.position);
            if (this.debugKeys.w) this.debugCamera.position.addScaledVector(_freeCamDir, speed);
            if (this.debugKeys.s) this.debugCamera.position.addScaledVector(_freeCamDir, -speed);
            if (this.debugKeys.a) this.debugCamera.position.addScaledVector(_freeCamRight, -speed);
            if (this.debugKeys.d) this.debugCamera.position.addScaledVector(_freeCamRight, speed);
            this.orbitControls.target.copy(this.debugCamera.position).add(_freeCamTargetOffset);
            this.orbitControls.update();
        }

        // Cullers
        if (this.frustumCuller) {
            this.frustumCuller.update(activeCam);
        } else {
            activeCam.updateMatrixWorld();
        }
        if (this.foliageCuller) {
            const frustum = this.frustumCuller ? this.frustumCuller.frustum : null;
            this.foliageCuller.update(activeCam.position, frustum, this.grassWindUniforms?.uWindStrength.value);
        }

        this._updateFoliageView(activeCam, delta);
        // Physics & Mobs
        this.physicsEngine.update(this.player.collidables, delta);
        for (let i = 0; i < this.mobs.length; i++) {
            this.mobs[i].update(this.player, delta);
        }

        if (this.networkManager) {
            this.networkManager.update(delta, realDt);
        }

        if (this.audioManager) {
            if (typeof this.audioManager.setTimeScale === 'function') {
                this.audioManager.setTimeScale(simTimeScale, realDt);
            }
            this.audioManager.update(delta);
        }

        // In-place entity compaction (zero-GC)
        const isDirty = this.entitiesDirty || window.entitiesDirty;
        const ents = this.entities || window.entities;
        if (isDirty && ents && ents.length > 0) {
            let writeIdx = 0;
            const len = ents.length;
            for (let readIdx = 0; readIdx < len; readIdx++) {
                const e = ents[readIdx];
                if (e && !e._markedForEntityRemoval) {
                    ents[writeIdx++] = e;
                }
            }
            ents.length = writeIdx;
            this.entitiesDirty = false;
            window.entitiesDirty = false;
        }

        if (this.isFreeCam && this.player) {
            if (this.player.teleportAbility) this.player.teleportAbility.update(delta);
            if (this.player.airborneSkill) this.player.airborneSkill.update(delta);
        }
        const pPhysShadow = this.player?.body?.physics;
        if (this.directionalLight && pPhysShadow) {
            this._updateDirectionalShadow(pPhysShadow.position, activeCam, realDt);
        }

        this._updateContactShadows();
        if (this.slashSplitEffect) this.slashSplitEffect.update(delta);
        if (this.particleIntegration) this.particleIntegration.update(delta);
        this.groundCrumble?.update(delta);
        if (this.physicalSparks) this.physicalSparks.update(delta, realDt, simTimeScale, activeCam);
        if (this.uiManager) this.uiManager.update(delta, this.camera);

        // Render pass
        const studioOpen = this.isStudioOpen || !!window.isStudioOpen;
        const canRender = (this.isTerrainLoaded || window.terrainLoaded) &&
            (this.state === EngineState.RUNNING || this.isFreeCam || studioOpen || window.gameState !== 'MENU');
        if (canRender) {
            try {
                // combatJuice.update() already ran above in _animate; skip duplicate call inside VisualManager.render
                this.visualManager.render(delta, true);
            } catch (e) {
                console.error('[GameEngine] Render crash:', e);
            }
        }
    }

    /**
     * Tracks the tight directional shadow frustum ahead of the active camera around `focusPos`,
     * snapped to exact shadow-map texel increments to prevent shadow edge shimmer (Zero-GC).
     * @private
     */
    _updateDirectionalShadow(focusPos, activeCam = null, dt = 0) {
        const light = this.directionalLight;
        if (!light || !light.castShadow || !light.shadow || !light.shadow.camera || !focusPos) return;
        const sc = light.shadow.camera;
        const texelSize = (sc.right - sc.left) / Math.max(256, light.shadow.mapSize.width || 1024);

        _shadowFocusPos.copy(focusPos);
        if (activeCam && typeof activeCam.getWorldDirection === 'function') {
            activeCam.getWorldDirection(_shadowLookDir);
            _shadowLookDir.y = 0;
            const lenSq = _shadowLookDir.x * _shadowLookDir.x + _shadowLookDir.z * _shadowLookDir.z;
            if (lenSq > 0.0001) {
                const invLen = 1.0 / Math.sqrt(lenSq);
                const biasDist = Math.min(6.0, sc.right * 0.30);
                _shadowFocusPos.x += _shadowLookDir.x * invLen * biasDist;
                _shadowFocusPos.z += _shadowLookDir.z * invLen * biasDist;
            }
        }

        const projR = Math.round(_shadowFocusPos.dot(_shadowRight) / texelSize) * texelSize;
        const projU = Math.round(_shadowFocusPos.dot(_shadowUp) / texelSize) * texelSize;
        const projD = _shadowFocusPos.dot(_shadowSunDir);

        // Idle breathing only needs 30 shadow frames per second. Any change
        // in focus, combat, or moving opponents keeps full-rate tracking.
        const shadow = light.shadow;
        shadow.autoUpdate = false;
        this._shadowAge += dt;
        if (
            this._lastShadowProjR === projR &&
            this._lastShadowProjU === projU &&
            Math.abs((this._lastShadowProjD ?? Infinity) - projD) < texelSize
        ) {
            const body = this.player?.body;
            const remote = this.networkManager?.remotePlayer;
            const movingRemote = remote && !remote.isDead && remote.mesh?.visible !== false &&
                (remote.isSwinging || remote.swordHeld || remote.animator?.tpAttackActive ||
                 !remote.isGrounded || remote.velocity?.lengthSq() > 0.04);
            let dynamic = !shadow.map || movingRemote || body?.physics?.isMoving || body?.animator?.tpAttackActive ||
                body?.ragdollSystem?.active || body?.physics?.landImpactAge < 0.32 ||
                this.player?.slashAbility?._strokeActive;
            for (let i = 0; !dynamic && i < this.mobs.length; i++) {
                const mob = this.mobs[i];
                dynamic = mob && !mob.isCulled && !mob.isDead && mob.state !== 'idle';
            }
            if (dynamic || this._shadowAge >= 1 / 30 - 1e-5) {
                shadow.needsUpdate = true;
                this._shadowAge = dynamic ? 0 : Math.min(1 / 30, this._shadowAge - 1 / 30);
            }
            return;
        }
        this._shadowAge = 0;
        shadow.needsUpdate = true;
        this._lastShadowProjR = projR;
        this._lastShadowProjU = projU;
        this._lastShadowProjD = projD;

        _shadowSnapped
            .copy(_shadowRight).multiplyScalar(projR)
            .addScaledVector(_shadowUp, projU)
            .addScaledVector(_shadowSunDir, projD);

        light.target.position.copy(_shadowSnapped);
        light.position.copy(_shadowSnapped).addScaledVector(_shadowSunDir, 45.0);
        light.target.updateMatrix();
        light.target.updateMatrixWorld(true);
        light.updateMatrix();
        light.updateMatrixWorld(true);
    }

    /** Cache the sightline and its inverse squared length once for both foliage shaders. */
    _updateFoliageView(activeCam, dt = 0) {
        const uniforms = this.grassWindUniforms;
        if (!uniforms) return;
        uniforms.uTime.value += dt;
        const eye = uniforms.uCameraPos.value.copy(activeCam.position);
        if (this.foliageCuller) uniforms.uCullDist.value = this.foliageCuller.cullDist;

        const view = uniforms.uChaseView.value;
        const feet = this.player?.body?.physics?.position;
        if (this.isFreeCam || !feet || this.player.cameraSystem?.mode !== 'THIRD_PERSON') {
            view.w = 0;
            return;
        }
        const dx = feet.x - eye.x, dz = feet.z - eye.z;
        const lengthSq = dx * dx + dz * dz;
        const strength = THREE.MathUtils.smoothstep(lengthSq, 0.4, 4) *
            (1 - THREE.MathUtils.smoothstep(eye.y - feet.y, 4.5, 8));
        view.set(dx, dz, 1 / Math.max(0.01, lengthSq), 0.82 * strength);
    }

    /**
     * Updates height-fading contact / blob shadows for local player, remote PvP opponent,
     * and active golems. Runs cleanly even when directional sun shadows are OFF (Zero-GC).
     * @private
     */
    _updateContactShadows() {
        const cs = this.contactShadows;
        if (!cs) return;
        const sunOn = Boolean(this.directionalLight && this.directionalLight.castShadow);

        // GroundSensor is only refreshed on foot. In air or ragdoll, cache
        // the actual terrain below the body until it moves horizontally.
        const pBody = this.player?.body;
        const pPhys = pBody?.physics;
        if (pPhys && pPhys.position) {
            const p = pPhys.position;
            const gs = pPhys.groundSensor;
            const isRagdoll = Boolean(pBody.ragdollSystem?.active);
            const surface = this._contactSurface;
            if (!isRagdoll && pPhys.grounded && gs?.hit) {
                surface.x = p.x;
                surface.y = gs.projectGroundY(p.x, p.z, surface.normal);
                surface.z = p.z;
            } else if (this.groundMesh) {
                sampleContactGround(this.groundMesh, p, surface);
            }
            cs.updateEntry('player', p.x, p.y, p.z, surface.y, surface.normal, sunOn,
                Number.isFinite(surface.y), isRagdoll ? 2.65 : 1.95);
        } else {
            cs.hide('player');
        }

        // 2. Remote PvP Opponent (at most 1 in 1v1; raycasts only when airborne)
        const remote = this.networkManager?.remotePlayer;
        if (remote && remote.worldPos && !remote.isDead && remote.mesh?.visible !== false) {
            const rp = remote.worldPos;
            const surface = this._remoteSurface;
            if (remote.isGrounded) {
                surface.x = rp.x;
                surface.y = rp.y;
                surface.z = rp.z;
                surface.normal.copy(remote.targetGroundNormal || _contactFallbackNormal);
            } else if (this.groundMesh) {
                sampleContactGround(this.groundMesh, rp, surface);
            }
            cs.updateEntry('remote', rp.x, rp.y, rp.z, surface.y, surface.normal, sunOn,
                Number.isFinite(surface.y), 1.95);
        } else {
            cs.hide('remote');
        }

        // 3. Active Stone Golem Enemies (cached terrain Y refreshed only when moved >0.15m)
        const mobs = this.mobs;
        if (mobs && mobs.length > 0) {
            let needPrune = this._lastContactMobCount !== mobs.length;
            for (let i = 0; i < mobs.length; i++) {
                const mob = mobs[i];
                if (!mob || !mob.mesh) continue;
                if (!needPrune && !_contactActiveMobs.has(mob)) needPrune = true;
                if (mob.isDead || mob.isCulled) {
                    cs.hide(mob);
                    continue;
                }
                const mp = mob.mesh.position;
                const feetY = mp.y - (mob.mesh.physicsOffsetY || 0);
                let gY = mob._contactGroundY;
                if (
                    this.groundMesh &&
                    (gY === undefined || Math.abs(mp.x - (mob._contactLastX ?? Infinity)) > 0.15 || Math.abs(mp.z - (mob._contactLastZ ?? Infinity)) > 0.15)
                ) {
                    mob._contactLastX = mp.x;
                    mob._contactLastZ = mp.z;
                    _contactMobRayOrigin.set(mp.x, feetY + 1.5, mp.z);
                    _bvhRay.set(_contactMobRayOrigin, _contactMobRayDir);
                    _bvhRay.far = 10.0;
                    _bvhHits.length = 0;
                    _bvhRay.intersectObject(this.groundMesh, false, _bvhHits);
                    if (_bvhHits.length > 0) {
                        gY = _bvhHits[0].point.y;
                        mob._contactGroundY = gY;
                    } else {
                        gY = feetY;
                        mob._contactGroundY = gY;
                    }
                }
                if (gY === undefined) gY = feetY;
                const mobRadius = Math.max(1.8, (mob.collisionRadius || 1.2) * 1.65);
                cs.updateEntry(mob, mp.x, feetY, mp.z, gY, _contactFallbackNormal, sunOn, true, mobRadius);
            }
            if (needPrune) {
                _contactActiveMobs.clear();
                for (let i = 0; i < mobs.length; i++) if (mobs[i]) _contactActiveMobs.add(mobs[i]);
                cs.pruneExcept(_contactActiveMobs);
                this._lastContactMobCount = mobs.length;
            }
        } else if (this._lastContactMobCount !== 0) {
            _contactActiveMobs.clear();
            cs.pruneExcept(_contactActiveMobs);
            this._lastContactMobCount = 0;
        }
    }

    _onResize() {
        if (typeof window.setScreenResolution === 'function') {
            window.setScreenResolution(window.currentResolution || 'NATIVE');
        }
    }

    _onGameClick(e) {
        if (this.isFreeCam || this.isStudioOpen || window.isStudioOpen) return;
        const inputCtrl = this.player?.input;
        if (inputCtrl && inputCtrl.isAltHeld) return;
        const isGuiOpen = (this.gui && this.gui.domElement && this.gui.domElement.style.display !== 'none') ||
                          (this.audioGui && this.audioGui.domElement && this.audioGui.domElement.style.display !== 'none') ||
                          (this.mobGui && this.mobGui.domElement && this.mobGui.domElement.style.display !== 'none');
        if (isGuiOpen) return;
        const isUI = e.target && (
            e.target.closest('#pauseMenu') ||
            e.target.closest('#modalRoot') ||
            e.target.closest('.lil-gui') ||
            e.target.closest('#quitScreen') ||
            e.target.closest('.ui')
        );
        if (isUI) return;
        if (this.player && !this.player.controls.isLocked) {
            this.player.lock();
        }
    }

    _syncTuningGuiState() {
        const mainVis = Boolean(this.gui && this.gui.domElement && this.gui.domElement.style.display !== 'none');
        const audioVis = Boolean(this.audioGui && this.audioGui.domElement && this.audioGui.domElement.style.display !== 'none');
        window.isTuningGuiOpen = mainVis || audioVis;
    }

    _onKeyToggleP(e) {
        if (!RELEASE_CONFIG.enableDevGui || !this.gui) return;
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key.toLowerCase() === 'p' && window.inGame) {
            const binds = window.keybinds || {};
            const isMapped = Object.values(binds).some(b => typeof b === 'string' && b.toUpperCase() === 'P');
            if (isMapped) return;
            if (this.gui.domElement.style.display === 'none') {
                window.isTuningGuiOpen = true;
                this.gui.show();
                this.gui.domElement.style.display = '';
                this._updateGuiLayout();
                this._syncTuningGuiState();
                if (document.pointerLockElement) document.exitPointerLock();
            } else {
                this.gui.hide();
                this._updateGuiLayout();
                this._syncTuningGuiState();
                if (!window.isTuningGuiOpen && !this.isFreeCam && !this.isStudioOpen && !window.isStudioOpen && window.gameState === 'PLAYING' && this.player) {
                    this.player.lock();
                }
            }
        }
    }

    _onKeyToggleO(e) {
        if (!RELEASE_CONFIG.enableDevGui || !this.audioGui) return;
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key.toLowerCase() === 'o' && window.inGame) {
            const binds = window.keybinds || {};
            const isMapped = Object.values(binds).some(b => typeof b === 'string' && b.toUpperCase() === 'O');
            if (isMapped) return;
            if (!this.audioGui) return;
            if (this.audioGui.domElement.style.display === 'none') {
                window.isTuningGuiOpen = true;
                this.audioGui.show();
                this.audioGui.domElement.style.display = '';
                this._syncTuningGuiState();
                if (document.pointerLockElement) document.exitPointerLock();
            } else {
                this.audioGui.hide();
                this._syncTuningGuiState();
                if (!window.isTuningGuiOpen && !this.isFreeCam && !this.isStudioOpen && !window.isStudioOpen && window.gameState === 'PLAYING' && this.player) {
                    this.player.lock();
                }
            }
        }
    }

    _onKeyToggleLUT(e) {
        if (!RELEASE_CONFIG.enableLutStudio) return;
        if ((e.key === 'F9' || e.code === 'F9') && window.inGame) {
            const binds = window.keybinds || {};
            const isMapped = Object.values(binds).some(b => typeof b === 'string' && b.toUpperCase() === 'F9');
            if (isMapped) return;
            e.preventDefault();
            if (this.lutEditor) this.lutEditor.toggle();
        }
    }

    _onVisibilityChange() {
        this.wasPaused = true;
        if (this.clock) {
            this.clock.getDelta();
        }
    }

    pause() {
        if (this.state === EngineState.RUNNING) {
            this.state = EngineState.PAUSED;
            this.isPaused = true;
            this.wasPaused = true;
        }
    }

    resume() {
        if (this.state === EngineState.PAUSED) {
            this.state = EngineState.RUNNING;
            this.isPaused = false;
            this.wasPaused = true;
            if (this.clock) this.clock.getDelta();
        }
    }

    /**
     * Seamlessly transitions the active simulation into 1v1 PvP Multiplayer mode
     * without requiring a full page reload or rebuilding the WebGL pipeline.
     */
    async connectMultiplayer(config) {
        window.multiplayerConfig = config || { enabled: true };

        // 1. Despawn solo training mobs and purge from entity lists/cullers/physics
        if (this.mobs && this.mobs.length > 0) {
            for (let i = 0; i < this.mobs.length; i++) {
                const mob = this.mobs[i];
                if (!mob) continue;
                if (Disposer && typeof Disposer.eliminateEntity === 'function') {
                    try { Disposer.eliminateEntity(mob); } catch (_) {}
                } else if (typeof mob.dispose === 'function') {
                    try { mob.dispose(); } catch (_) {}
                }
            }
            this.mobs.length = 0;
            this.entities = this.entities.filter(e => !(e instanceof BasicMobV2));
            window.mobs = this.mobs;
            window.entities = this.entities;
            this.entitiesDirty = true;
            window.entitiesDirty = true;
        }
        if (this.slashSplitEffect && typeof this.slashSplitEffect.setCutLightEnabled === 'function') {
            this.slashSplitEffect.setCutLightEnabled(false);
        }

        // 2. Dispose previous network session if already active
        if (this.networkManager) {
            this.networkManager.dispose();
            this.networkManager = null;
            window.networkManager = null;
        }

        // 3. Ensure pristine swordTemplate clone exists for RemotePlayer avatar
        if (!this.swordTemplate && this.sword) {
            this.swordTemplate = this.sword.clone(true);
        }

        // 4. Instantiate and connect NetworkManager
        if (this.state === EngineState.DISPOSED) return;
        const nm = new NetworkManager(this, window.multiplayerConfig);
        this.networkManager = nm;
        window.networkManager = nm;
        this.context.register('network', nm);

        await nm.connect();
        if (this.state === EngineState.DISPOSED || this.networkManager !== nm) {
            nm.dispose();
        }
    }

    /**
     * Disconnects active multiplayer duel session and resets back to single player.
     */
    disconnectMultiplayer() {
        if (this.networkManager) {
            this.networkManager.dispose();
            this.networkManager = null;
            window.networkManager = null;
        }
        if (this.context && typeof this.context.unregister === 'function') {
            this.context.unregister('network');
        }
        window.multiplayerConfig = { enabled: false };
    }

    _onDebugKeyDown(e) {
        const k = e.key.toLowerCase();
        if (this.isFreeCam && k in this.debugKeys) this.debugKeys[k] = true;
    }

    _onDebugKeyUp(e) {
        const k = e.key.toLowerCase();
        if (this.isFreeCam && k in this.debugKeys) this.debugKeys[k] = false;
    }

    _handleInitError(error) {
        const errorInfo = classifyInitError(error);
        this.lastInitError = errorInfo;
        this.state = EngineState.UNINITIALIZED;
        this.isTerrainLoaded = false;
        this.isPaused = false;
        window.isGameInitializing = false;
        window.inGame = false;
        window.gameState = 'MENU';
        if (window.updateGameLoadingProgress) {
            window.updateGameLoadingProgress(100, errorInfo.loadingMessage);
        }
        if (this._initErrorTimer) {
            clearTimeout(this._initErrorTimer);
            this._initErrorTimer = null;
        }
        this._initErrorTimer = setTimeout(() => {
            this._initErrorTimer = null;
            if (this.state === EngineState.DISPOSED || (window.gameEngine && window.gameEngine !== this)) return;
            if (window.hideGameLoadingScreen) window.hideGameLoadingScreen();
            const dash = document.querySelector('.ui');
            if (dash) dash.style.display = 'flex';
            const bg = document.getElementById('bg');
            if (bg) bg.style.display = 'block';
            const spotlight = document.getElementById('spotlight');
            if (spotlight) spotlight.style.display = 'block';
            if (typeof window.setOnlineSidebarVisible === 'function') {
                window.setOnlineSidebarVisible(true);
            }
            if (typeof window.toast === 'function') {
                window.toast(errorInfo.toastMessage, 'gold');
            }
            this.dispose();
        }, 1200);
    }

    /**
     * Completely cleans up all WebGL resources, geometries, materials, event listeners,
     * and sub-managers without destroying the WebGL rendering context.
     */
    dispose() {
        if (this.state === EngineState.DISPOSED) return;
        this.state = EngineState.DISPOSED;
        this.isTerrainLoaded = false;
        this.isPaused = false;
        window.inGame = false;
        window.gameState = 'MENU';
        window.isFreeCam = false;
        this.isFreeCam = false;
        window.isStudioOpen = false;
        this.isStudioOpen = false;
        window.isTuningGuiOpen = false;
        window.isGameInitializing = false;
        window.terrainLoaded = false;
        window.setScreenResolution = null;

        if (this._initErrorTimer) {
            clearTimeout(this._initErrorTimer);
            this._initErrorTimer = null;
        }
        WindBlade.worldBlocked = null;

        // Cancel Animation Loop
        const currentRaf = this.animFrameId;
        this.animFrameId = null;

        // Remove Event Listeners
        window.removeEventListener('keydown', this._boundOnKeyToggleP);
        window.removeEventListener('keydown', this._boundOnKeyToggleO);
        window.removeEventListener('keydown', this._boundOnKeyToggleLUT);
        window.removeEventListener('keydown', this._boundOnDebugKeyDown);
        window.removeEventListener('keyup', this._boundOnDebugKeyUp);
        document.body.removeEventListener('click', this._boundOnGameClick);
        window.removeEventListener('resize', this._boundOnResize, false);
        document.removeEventListener('visibilitychange', this._boundOnVisibilityChange);

        // Clear registry references before deterministic single-pass teardown (prevents double-dispose)
        if (this.context) {
            this.context.clear();
        }

        // Subsystems cleanup in dependency order (Rapier colliders BEFORE rapierWorld.free)
        if (this.networkManager) {
            try { this.networkManager.dispose(); } catch (_) {}
            this.networkManager = null;
            window.networkManager = null;
        }
        if (this.contactShadows) {
            this.contactShadows.dispose();
            this.contactShadows = null;
        }
        _contactActiveMobs.clear();
        this.groundCrumble?.dispose();
        this.groundCrumble = null;
        if (this.terrainCollider && this.rapierWorld) {
            try { this.rapierWorld.removeCollider(this.terrainCollider, true); } catch (_) {}
            this.terrainCollider = null;
        }
        if (this.player && this.player.dispose) {
            try { this.player.dispose(); } catch (_) {}
        }
        this.player = null;
        window.player = null;
        if (this.rapierWorld) {
            try {
                if (typeof this.rapierWorld.free === 'function') this.rapierWorld.free();
            } catch (_) {}
            this.rapierWorld = null;
            window.rapierWorld = null;
        }

        // Purge detached swordTemplate clone so GPU buffers never leak across session restarts
        if (this.swordTemplate && Disposer) {
            try { Disposer.purgeObject3D(this.swordTemplate); } catch (_) {}
            this.swordTemplate = null;
        }

        // Purge deduplicated Entities, Scene, VisualManager, and PlayerHud once via Disposer
        if (Disposer) {
            const uniqueEntities = Array.from(new Set([...(this.mobs || []), ...(this.entities || [])]));
            Disposer.purgeWorld({
                scene: this.scene,
                rafId: currentRaf,
                visualManager: this.visualManager,
                allEntities: uniqueEntities
            });
        }
        this.visualManager = null;
        window.visualManager = null;
        window.combatJuice = null;
        if (this.playerHud && window.playerHud === this.playerHud && typeof this.playerHud.dispose === 'function') {
            try { this.playerHud.dispose(); } catch (_) {}
        }
        this.playerHud = null;
        window.playerHud = null;

        this.mobs = [];
        this.entities = [];
        this.physicsObjects = [];
        window.mobs = [];
        window.entities = [];
        window.physicsObjects = [];
        if (this.physicsEngine) this.physicsEngine.physicsObjects = [];
        this.physicsEngine = null;
        window.physicsEngine = null;

        // Dispose Cullers
        if (this.frustumCuller) {
            if (this.frustumCuller.dispose) this.frustumCuller.dispose();
            this.frustumCuller = null;
            window.frustumCuller = null;
        }
        if (this.foliageCuller) {
            if (this.foliageCuller.dispose) this.foliageCuller.dispose();
            this.foliageCuller = null;
            window.foliageCuller = null;
        }
        this.foliageRoot = null;
        this.grassWindUniforms = null;
        window.grassWindUniforms = null;

        if (this.uiManager && this.uiManager.dispose) this.uiManager.dispose();
        this.uiManager = null;
        window.uiManager = null;

        if (this.particleIntegration) {
            try { this.particleIntegration.dispose(); } catch (e) {}
            this.particleIntegration = null;
            window.particleIntegration = null;
            window.particleSystem = null;
            window.getParticles = null;
        }

        if (this.physicalSparks) {
            try { this.physicalSparks.dispose(); } catch (e) {}
            this.physicalSparks = null;
            window.physicalSparks = null;
        }

        if (this.slashSplitEffect) {
            this.slashSplitEffect.dispose();
            this.slashSplitEffect = null;
            window.slashSplitEffect = null;
        }

        if (this.lutEditor && this.lutEditor.dispose) {
            this.lutEditor.dispose();
            this.lutEditor = null;
            window.lutEditor = null;
        }

        // Detach 3D spatial loops while preserving shared AudioManager for 2D Main Menu UI SFX
        if (this.audioManager) {
            if (typeof this.audioManager.detachSpatial === 'function') {
                this.audioManager.detachSpatial();
            } else if (this.audioManager.stopAmbientBreeze) {
                this.audioManager.stopAmbientBreeze();
            }
            this.audioManager = null;
        }

        if (this.orbitControls) {
            this.orbitControls.dispose();
            this.orbitControls = null;
        }

        if (this.envMapRenderTarget) {
            this.envMapRenderTarget.dispose();
            this.envMapRenderTarget = null;
        }
        if (this.skyImage) {
            this.skyImage.dispose();
            this.skyImage = null;
        }
        if (this.groundTexture) {
            this.groundTexture.dispose();
            this.groundTexture = null;
        }

        // Renderer cleanup WITHOUT forceContextLoss
        if (this.renderer) {
            if (this.renderer.domElement) this.renderer.domElement.remove();
            this.renderer.dispose();
            this.renderer = null;
        }

        window._sharedMobGeo = null;
        if (window.hideGameLoadingScreen && !window.isGameInitializing) {
            window.hideGameLoadingScreen();
        }

        if (this.gui) { try { this.gui.destroy(); } catch (e) {} this.gui = null; }
        if (this.audioGui) { try { this.audioGui.destroy(); } catch (e) {} this.audioGui = null; window.audioGui = null; }
        if (this.mobGui) { try { this.mobGui.destroy(); } catch (e) {} this.mobGui = null; window.mobGui = null; }
        document.querySelectorAll('.lil-gui').forEach(g => g.remove());

        const crosshair = document.getElementById('crosshair');
        if (crosshair) crosshair.style.display = 'none';

        document.querySelectorAll('#game-canvas-styles').forEach(s => s.remove());
    }
}
