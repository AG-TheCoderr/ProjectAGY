import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnifiedPostFXPass } from './UnifiedPostFXPass.js';
import { ParticlePass } from '../particles/ParticlePass.js?v=3';
import { CombatJuice } from './CombatJuice.js';
import { SpeedLinesPass } from './SpeedLinesPass.js';
import {
    ANISOTROPY_LEVELS,
    normalizeAnisotropyLevel,
    applyTextureAnisotropy,
    applyObjectAnisotropy
} from './TextureAnisotropy.js';
import {
    AA_MODES,
    resolveEffectiveAAConfig,
    createOptimizedComposerTargets
} from './AntiAliasing.js';
import {
    SHADOW_QUALITY_TIERS,
    applyShadowQuality
} from './ShadowQuality.js';
import { attachShadowUniformsToObject } from './ShadowShader.js';


const TeleportShader = {
    uniforms: {
        'tDiffuse': { value: null },
        'saturation': { value: 1.0 }, 
        'brightness': { value: 1.0 }  
    },
    vertexShader: `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float saturation;
        uniform float brightness;
        varying vec2 vUv;
        void main() {
            vec4 texel = texture2D(tDiffuse, vUv);
            
            // Apply Brightness
            texel.rgb *= brightness;
            
            // Apply Saturation
            float luminance = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
            texel.rgb = mix(vec3(luminance), texel.rgb, saturation);
            
            gl_FragColor = texel;
        }
    `
};

export const TimeDilationShader = {
    uniforms: {
        'tDiffuse': { value: null },
        'warpStrength': { value: 0.0 },
        'chromaticOffset': { value: 0.0 },
        'vignetteStrength': { value: 0.0 },
        'desaturation': { value: 0.0 },
        'center': { value: new THREE.Vector2(0.5, 0.5) }
    },
    vertexShader: `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float warpStrength;
        uniform float chromaticOffset;
        uniform float vignetteStrength;
        uniform float desaturation;
        uniform vec2 center;
        varying vec2 vUv;

        void main() {
            vec2 dir = vUv - center;
            float dist = length(dir);

            float totalEffect = warpStrength + chromaticOffset + vignetteStrength + desaturation;
            if (totalEffect <= 0.0001) {
                gl_FragColor = texture2D(tDiffuse, vUv);
                return;
            }

            float warp = warpStrength * dist;
            float chroma = chromaticOffset * dist;

            vec2 offset1 = dir * (warp * 0.45);
            vec2 offset2 = dir * warp;
            vec2 cOffset = dir * chroma;

            vec4 cCenter = texture2D(tDiffuse, vUv);
            vec4 cP1     = texture2D(tDiffuse, vUv + offset1 + cOffset);
            vec4 cM1     = texture2D(tDiffuse, vUv - offset1 - cOffset);
            vec4 cP2     = texture2D(tDiffuse, vUv + offset2);
            vec4 cM2     = texture2D(tDiffuse, vUv - offset2);

            // Synthesize radial speed blur with chromatic fringe in 5 total texture reads (82% reduction in GPU fillrate)
            float r = cP1.r * 0.40 + cP2.r * 0.35 + cCenter.r * 0.25;
            float g = cCenter.g * 0.50 + cP1.g * 0.25 + cM1.g * 0.25;
            float b = cM1.b * 0.40 + cM2.b * 0.35 + cCenter.b * 0.25;
            vec4 col = vec4(r, g, b, cCenter.a);

            // Cinematic Desaturation Pulse (tones down background so emissive sparks/blade pop)
            if (desaturation > 0.001) {
                float lum = dot(col.rgb, vec3(0.299, 0.587, 0.114));
                col.rgb = mix(col.rgb, vec3(lum), desaturation);
            }

            // Cinematic Vignette (frames the impact)
            if (vignetteStrength > 0.001) {
                float vig = smoothstep(0.85, 0.25, dist);
                col.rgb *= mix(1.0 - vignetteStrength, 1.0, vig);
            }

            gl_FragColor = col;
        }
    `
};
export const ChromaticImpactShader = TimeDilationShader;

export const MotionBlurShader = {
    uniforms: {
        'tDiffuse': { value: null },
        'velocity': { value: new THREE.Vector2(0, 0) },
        'strength': { value: 1.0 },
        'enabled': { value: false }
    },
    vertexShader: `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform vec2 velocity;
        uniform float strength;
        uniform bool enabled;
        varying vec2 vUv;

        void main() {
            if (!enabled) {
                gl_FragColor = texture2D(tDiffuse, vUv);
                return;
            }

            vec2 dir = velocity * (strength * 0.05);
            float speed = length(dir);
            if (speed < 0.0006) {
                gl_FragColor = texture2D(tDiffuse, vUv);
                return;
            }

            // Clamp maximum smear length to 0.045 to keep visuals comfortable and readable
            if (speed > 0.045) {
                dir = (dir / speed) * 0.045;
            }

            vec4 color = vec4(0.0);
            const int SAMPLES = 5;
            for (int i = 0; i < SAMPLES; i++) {
                float offset = (float(i) / float(SAMPLES - 1)) - 0.5;
                color += texture2D(tDiffuse, vUv + dir * offset);
            }

            gl_FragColor = color / float(SAMPLES);
        }
    `
};

// Pre-allocated temporary objects to prevent GC spikes in render loop
const _tmpQInv = new THREE.Quaternion();
const _tmpQDelta = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

export class VisualManager {
    constructor(renderer, scene, camera, gui, options = {}) {
        this.renderer = renderer;
        this.scene = scene;
        this.camera = camera;
        this.isMobilePerfMode = Boolean(options && options.mobilePerfMode);
        this._size = new THREE.Vector2(); 
        this._currentDpr = null;
        this._activeTargetType = null;
        this.maxAnisotropy = Math.max(
            1,
            (renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function')
                ? renderer.capabilities.getMaxAnisotropy()
                : 1
        );
        this.isWebGL2 = Boolean(renderer && renderer.capabilities && renderer.capabilities.isWebGL2);
        this.maxMsaaSamples = this.isWebGL2
            ? Math.max(0, Number(renderer?.capabilities?.maxSamples) || 0)
            : 0;
        this.maxTextureSize = Math.max(512, Number(renderer?.capabilities?.maxTextureSize) || 4096);
        this._activeMsaaSamples = -1;
        this.effectiveAntiAliasing = 'OFF';
        this.effectiveShadowQuality = 'HIGH';
        this.directionalLight = null;
        this._onShadowQualityChanged = null;

        // Quality Profiles Dictionary
        this.QUALITY_PROFILES = {
            'LOW':       { dpr: 0.8,  bloom: false, bloomScale: 0.0,  bloomThreshold: 0.8,  motionBlur: false, anisotropy: 1,  antiAliasing: 'OFF',     shadowQuality: 'LOW' },
            'MEDIUM':    { dpr: 1.0,  bloom: true,  bloomScale: 0.25, bloomThreshold: 0.6,  motionBlur: false, anisotropy: 4,  antiAliasing: 'FXAA',    shadowQuality: 'MEDIUM' },
            'HIGH':      { dpr: 1.0,  bloom: true,  bloomScale: 0.35, bloomThreshold: 0.44, motionBlur: true,  anisotropy: 8,  antiAliasing: 'MSAA_2X', shadowQuality: 'HIGH' },
            'ULTRA':     { dpr: 1.25, bloom: true,  bloomScale: 0.5,  bloomThreshold: 0.35, motionBlur: true,  anisotropy: 16, antiAliasing: 'MSAA_4X', shadowQuality: 'ULTRA' }
        };
        // Aliases for backward compatibility with lil-gui / title case
        this.QUALITY_PROFILES['Ultra Low'] = this.QUALITY_PROFILES['LOW'];
        this.QUALITY_PROFILES['Low'] = this.QUALITY_PROFILES['LOW'];
        this.QUALITY_PROFILES['Medium'] = this.QUALITY_PROFILES['MEDIUM'];
        this.QUALITY_PROFILES['High'] = this.QUALITY_PROFILES['HIGH'];
        this.QUALITY_PROFILES['Ultra'] = this.QUALITY_PROFILES['ULTRA'];

        // --- Post-Processing Pipeline ---
        this.composer = new EffectComposer(renderer);
        
        // 1. Render Scene
        this.renderPass = new RenderPass(scene, camera);
        this.composer.addPass(this.renderPass);
        
        // 1.5 WebGL2 Particles (depth-tested directly onto 3D scene, before bloom & blur)
        this.particlePass = new ParticlePass(window.particleIntegration || null, camera);
        this.composer.addPass(this.particlePass);
        
        // Tracking camera rotation for Camera Velocity Motion Blur
        this._prevCamQuat = new THREE.Quaternion();
        if (this.camera) this._prevCamQuat.copy(this.camera.quaternion);
        this.motionBlurVelocity = new THREE.Vector2(0, 0);

        // 2. Camera Velocity Motion Blur Pass (auto-bypasses GPU FBO pass when camera is steady)
        this.motionBlurPass = new ShaderPass(MotionBlurShader);
        if (this.motionBlurPass.material) {
            this.motionBlurPass.material.depthTest = false;
            this.motionBlurPass.material.depthWrite = false;
        }
        this.motionBlurPass.enabled = false;
        this._motionBlurUserEnabled = false;
        this.composer.addPass(this.motionBlurPass);
        
        // 3. Bloom
        this.bloomPass = new UnrealBloomPass(
            new THREE.Vector2(1, 1), 
            0.31, // strength
            0.06, // radius
            0.44  // threshold
        );
        this.bloomPass.enabled = false;
        this._bloomUserEnabled = false;
        this.composer.addPass(this.bloomPass);
        
        // 3.5 Sprint Speed Lines & Radial Motion Blur Pass
        this.speedLinesPass = new SpeedLinesPass();
        if (this.speedLinesPass.material) {
            this.speedLinesPass.material.depthTest = false;
            this.speedLinesPass.material.depthWrite = false;
        }
        this.composer.addPass(this.speedLinesPass);
        this.speedLinesEnabled = true;
        this.player = null;
        this.directionalLight = null;
        this._onShadowQualityChanged = null;
        this._speedLinesIntensity = 0.0;
        this._speedLinesElapsedTime = 0.0;

        // 4. Unified PostFX Pass (Fuses FXAA, 3D LUT, Teleport Flash, and Cinematic Filter into 1 single pass)
        this.unifiedPostPass = new UnifiedPostFXPass();
        if (this.unifiedPostPass.material) {
            this.unifiedPostPass.material.depthTest = false;
            this.unifiedPostPass.material.depthWrite = false;
        }
        this.composer.addPass(this.unifiedPostPass);

        // Backward compatibility proxies for LUTEditor, TeleportAbility, and existing controllers
        const postHost = this.unifiedPostPass;
        this.lutPass = {
            uniforms: {
                lut: postHost.uniforms.lut,
                lutSize: postHost.uniforms.lutSize,
                intensity: postHost.uniforms.lutIntensity,
                enabled: postHost.uniforms.lutEnabled
            },
            get enabled() { return postHost.uniforms.lutEnabled.value; },
            set enabled(v) { postHost.setLutEnabled(v); },
            dispose: () => postHost.dispose(),
            material: postHost.material
        };

        this.teleportPass = {
            uniforms: {
                brightness: postHost.uniforms.teleportBrightness,
                saturation: postHost.uniforms.teleportSaturation
            },
            get enabled() { return postHost.uniforms.teleportActive.value; },
            set enabled(v) { postHost.setTeleportActive(v); }
        };

        this.combinedPass = {
            uniforms: postHost.uniforms,
            get enabled() { return postHost._cinematicActive || postHost._filtreActive; },
            set enabled(v) {
                postHost.setCinematicEnabled(v);
                postHost.setFiltreEnabled(v);
            }
        };

        // 5. Output Pass (sRGB and Tone Mapping)
        this.outputPass = new OutputPass();
        this.composer.addPass(this.outputPass);

        // 4.7 Modern Combat Juice Pass (Lens warp + shockwave ring + chroma + luma-masked desat)
        this.combatJuice = new CombatJuice({
            camera: this.camera,
            composer: this.composer,
            before: this.outputPass
        });
        if (this.combatJuice?.pass?.material) {
            this.combatJuice.pass.material.depthTest = false;
            this.combatJuice.pass.material.depthWrite = false;
        }
        window.combatJuice = this.combatJuice;
        this.timeDilationPass = this.combatJuice.pass;
        this.chromaticPass = this.combatJuice.pass;

        // --- Params & Shader Updaters (always initialized even when dev GUI is disabled) ---
        this.params = { 
            quality: 'High',
            anisotropy: 8,
            antiAliasing: 'MSAA_2X',
            shadowQuality: 'HIGH',
            fov: 105,
            anamorphic: 1.26,
            motionBlur: 50,
            bloomStrength: 0.31,
            bloomRadius: 0.06,
            bloomThreshold: 0.44,
            // Filtre defaults
            filtreBrightness: 1.0,
            filtreContrast: 1.0,
            filtreSaturation: 1.0,
            // Cinematic Settings
            cinematicEnabled: false,
            vignetteDarkness: 1.5,
            letterboxSize: 0.1,
            colorProfile: 'Default'
        };

        // Color Profiles Dictionary
        this.COLOR_PROFILES = {
            'Default': {
                filtreBrightness: 1.0,
                filtreContrast: 1.0,
                filtreSaturation: 1.0,
                cinematicEnabled: false,
                vignetteDarkness: 1.5,
                letterboxSize: 0.1
            },
            'Cinematic Dark': {
                filtreBrightness: 0.75,
                filtreContrast: 1.03,
                filtreSaturation: 0.87,
                cinematicEnabled: true,
                vignetteDarkness: 2.0,
                letterboxSize: 0.1
            }
        };

        this.updateFiltre = () => {
            if (!this.combinedPass) return;
            const b = this.params.filtreBrightness;
            const c = this.params.filtreContrast;
            const s = this.params.filtreSaturation;
            
            const filtreActive = !(b === 1.0 && c === 1.0 && s === 1.0);
            const cinematicActive = !!this.params.cinematicEnabled && (this.params.letterboxSize > 0.001 || this.params.vignetteDarkness > 0.001);

            if (this.unifiedPostPass) {
                this.unifiedPostPass.uniforms['brightness'].value = b;
                this.unifiedPostPass.uniforms['contrast'].value = c;
                this.unifiedPostPass.uniforms['saturation'].value = s;
                this.unifiedPostPass.uniforms['vignetteDarkness'].value = cinematicActive ? this.params.vignetteDarkness : 0.0;
                this.unifiedPostPass.uniforms['letterboxSize'].value = cinematicActive ? this.params.letterboxSize : 0.0;
                this.unifiedPostPass.setFiltreEnabled(filtreActive);
                this.unifiedPostPass.setCinematicEnabled(cinematicActive);
            } else if (!filtreActive && !cinematicActive) {
                this.combinedPass.enabled = false;
            } else {
                this.combinedPass.enabled = true;
                this.combinedPass.uniforms['filtreEnabled'].value = filtreActive;
                this.combinedPass.uniforms['brightness'].value = b;
                this.combinedPass.uniforms['contrast'].value = c;
                this.combinedPass.uniforms['saturation'].value = s;
                this.combinedPass.uniforms['cinematicEnabled'].value = cinematicActive;
                this.combinedPass.uniforms['vignetteDarkness'].value = cinematicActive ? this.params.vignetteDarkness : 0.0;
                this.combinedPass.uniforms['letterboxSize'].value = cinematicActive ? this.params.letterboxSize : 0.0;
            }
        };

        this.updateCinematic = () => {
            this.updateFiltre();
            if (window.lutEditor && window.lutEditor.params) {
                window.lutEditor.params.letterbox = this.params.letterboxSize;
                window.lutEditor.params.vignetting = this.params.vignetteDarkness;
                if (window.lutEditor._syncUI) window.lutEditor._syncUI();
            }
        };

        // --- Optional Dev GUI Setup ---
        this.slowmoFolder = null;
        this.visualFolder = null;
        this.filtreFolder = null;
        this.cinematicFolder = null;
        this.speedFolder = null;

        if (gui) {
            this.slowmoFolder = this.combatJuice.addGui(gui, 'Combat Juice');
            this.visualFolder = gui.addFolder('Visuals');

            this.visualFolder.add(this.params, 'quality', Object.keys(this.QUALITY_PROFILES)).name('Quality').onChange((val) => {
                this.setQuality(val);
            });
            this.anisotropyCtrl = this.visualFolder.add(this.params, 'anisotropy', [1, 2, 4, 8, 16]).name('Anisotropic Filtering').onChange((val) => {
                this.setAnisotropy(val);
            });
            this.aaCtrl = this.visualFolder.add(this.params, 'antiAliasing', [...AA_MODES]).name('Anti-Aliasing').onChange((val) => {
                this.setAntiAliasing(val);
            });
            this.shadowCtrl = this.visualFolder.add(this.params, 'shadowQuality', [...SHADOW_QUALITY_TIERS]).name('Shadow Quality').onChange((val) => {
                this.setShadowQuality(val);
            });
            this.visualFolder.add({ toggleLUT: () => window.lutEditor?.toggle() }, 'toggleLUT').name('LUT Studio (F9)');

            this.visualFolder.add(this.params, 'colorProfile', Object.keys(this.COLOR_PROFILES)).name('Color Profile').onChange((val) => {
                const profile = this.COLOR_PROFILES[val];
                if (!profile) return;
                
                // Apply values
                this.params.filtreBrightness = profile.filtreBrightness;
                this.params.filtreContrast = profile.filtreContrast;
                this.params.filtreSaturation = profile.filtreSaturation;
                this.params.cinematicEnabled = profile.cinematicEnabled;
                this.params.vignetteDarkness = profile.vignetteDarkness;
                this.params.letterboxSize = profile.letterboxSize;
                
                // Update GUI controllers
                if (this.filtreFolder) {
                    this.filtreFolder.controllers.forEach(c => c.updateDisplay());
                }
                if (this.cinematicFolder) {
                    this.cinematicFolder.controllers.forEach(c => c.updateDisplay());
                }
                
                // Trigger the actual shader updates
                if (this.updateFiltre) this.updateFiltre();
                if (this.updateCinematic) this.updateCinematic();
            });

            // --- Filtre GUI ---
            this.filtreFolder = this.visualFolder.addFolder('Filtre');
            this.filtreFolder.add(this.params, 'filtreBrightness', 0.0, 2.0, 0.01).name('Brightness').onChange(this.updateFiltre);
            this.filtreFolder.add(this.params, 'filtreContrast', 0.0, 2.0, 0.01).name('Contrast').onChange(this.updateFiltre);
            this.filtreFolder.add(this.params, 'filtreSaturation', 0.0, 2.0, 0.01).name('Saturation').onChange(this.updateFiltre);

            // --- Cinematic Filter ---
            this.cinematicFolder = this.visualFolder.addFolder('Cinematic Filter');
            this.cinematicFolder.add(this.params, 'cinematicEnabled').name('Enable Cinematic').onChange(this.updateCinematic);
            this.cinematicFolder.add(this.params, 'vignetteDarkness', 0.0, 3.0, 0.1).name('Vignette Darkness').onChange(this.updateCinematic);
            this.cinematicFolder.add(this.params, 'letterboxSize', 0.0, 0.4, 0.01).name('Letterbox Size').onChange(this.updateCinematic);
            
            // Camera Settings
            this.fovCtrl = this.visualFolder.add(this.params, 'fov', 30, 120, 1).name('Field of View').onChange((val) => {
                this.setFov(val);
            });
            this.anamorphicCtrl = this.visualFolder.add(this.params, 'anamorphic', 0.5, 3.0, 0.01).name('Anamorphic Desqueeze').onChange((val) => {
                this.setAnamorphic(val);
            });

            // Motion Blur
            this.motionBlurCtrl = this.visualFolder.add(this.params, 'motionBlur', 0.0, 100.0, 1.0).name('Motion Blur %').onChange((val) => {
                this.setMotionBlur(undefined, val);
            });

            // Bloom
            this.bloomStrengthCtrl = this.visualFolder.add(this.params, 'bloomStrength', 0.0, 3.0, 0.01).name('Bloom Strength').onChange((val) => {
                this.bloomPass.strength = val;
                const shouldEnable = Boolean(this._bloomUserEnabled && val > 0.001);
                if (this.bloomPass.enabled !== shouldEnable) {
                    this.bloomPass.enabled = shouldEnable;
                    if (shouldEnable) this._applyBloomResolution();
                }
            });
            this.bloomRadiusCtrl = this.visualFolder.add(this.params, 'bloomRadius', 0.0, 1.0, 0.01).name('Bloom Radius').onChange((val) => {
                this.bloomPass.radius = val;
            });
            this.bloomThresholdCtrl = this.visualFolder.add(this.params, 'bloomThreshold', 0.0, 1.0, 0.01).name('Bloom Threshold').onChange((val) => {
                this.bloomPass.threshold = val;
            });

            if (this.speedLinesPass) {
                this.speedFolder = this.visualFolder.addFolder('Sprint Speed Lines');
                this.speedFolder.add(this, 'speedLinesEnabled').name('Enabled');
                this.speedFolder.add(this.speedLinesPass.uniforms.uBlurStrength, 'value', 0.0, 0.12, 0.005).name('Blur Strength');
                this.speedFolder.add(this.speedLinesPass.uniforms.uLineDensity, 'value', 40.0, 300.0, 5.0).name('Line Density');
                this.speedFolder.add(this.speedLinesPass.uniforms.uLineFalloff, 'value', 0.1, 0.85, 0.02).name('Inner Clear Radius');
                this.speedFolder.add(this.speedLinesPass.uniforms.uLineAlpha, 'value', 0.05, 1.0, 0.01).name('Line Opacity');
                this.speedFolder.add(this.speedLinesPass.uniforms.uChroma, 'value', 0.0, 0.05, 0.001).name('Chromatic Split');
                this.speedFolder.close();
            }

            if (this.filtreFolder) this.filtreFolder.close();
            if (this.cinematicFolder) this.cinematicFolder.close();
            if (this.visualFolder) this.visualFolder.close();
        }

        // Init Default Quality
        this.setQuality('High');
    }

    _applyResolution(width = null, height = null) {
        const profile = this.QUALITY_PROFILES[this.params.quality];
        if (!profile) return;
        
        // 1. Establish one authoritative DPR and only update if changed
        // On high-resolution displays (>= 1080p), cap DPR to 1.0 to prevent massive offscreen render target fill-rate throttling
        let dpr;
        if (this.isMobilePerfMode) {
            const mobileTierCap = this.params.quality === 'LOW' ? 0.75
                : (this.params.quality === 'MEDIUM' ? 0.85 : 1.0);
            dpr = Math.min(window.devicePixelRatio || 1, profile.dpr, mobileTierCap);
        } else {
            const screenCap = (window.innerWidth >= 1920 || window.innerHeight >= 1080) ? 1.0 : 1.25;
            dpr = Math.min(window.devicePixelRatio || 1, profile.dpr, screenCap);
        }
        if (dpr !== this._currentDpr) {
            this._currentDpr = dpr;
            this.renderer.setPixelRatio(dpr);
            this.composer.setPixelRatio(dpr);
        }
        
        // 2. Synchronize composer bounds correctly
        if (width == null || height == null) {
            this.renderer.getSize(this._size);
            width = this._size.x;
            height = this._size.y;
        }
        this.composer.setSize(width, height);
        
        // 3. Apply exact GPU drawing buffer scale to bloom
        this._applyBloomResolution();
    }

    _applyBloomResolution() {
        const profile = this.QUALITY_PROFILES[this.params.quality];
        if (profile && this.bloomPass.enabled) {
            if (!profile.bloomScale || profile.bloomScale <= 0) {
                this.bloomPass.enabled = false;
                return;
            }
            // Use actual drawing buffer size (physical pixels)
            this.renderer.getDrawingBufferSize(this._size);
            
            // Actually resize UnrealBloomPass's internal render targets with a safe minimum!
            const effectiveBloomScale = this.isMobilePerfMode
                ? Math.min(profile.bloomScale, 0.22)
                : profile.bloomScale;
            const targetW = Math.max(16, Math.round(this._size.x * effectiveBloomScale));
            const targetH = Math.max(16, Math.round(this._size.y * effectiveBloomScale));
            this.bloomPass.setSize(targetW, targetH);
        }
    }

    setQuality(tier) {
        if (!tier) return;
        const key = typeof tier === 'string' ? tier.toUpperCase() : tier;
        const profile = this.QUALITY_PROFILES[key] || this.QUALITY_PROFILES[tier];
        if (!profile) return;
        this.params.quality = key;
        
        // Configure passes
        this._bloomUserEnabled = !!profile.bloom;
        this.bloomPass.enabled = Boolean(this._bloomUserEnabled && (this.params.bloomStrength > 0.001));
        const mbEnabled = !!profile.motionBlur && (this.params.motionBlur > 0);
        this._motionBlurUserEnabled = mbEnabled;
        this.motionBlurPass.enabled = false; // Dynamically activated inside render() only when camera angular velocity > 0
        this.motionBlurPass.uniforms['enabled'].value = mbEnabled;
        
        // Adjust threshold strictly for performance/visual tiers
        this.params.bloomThreshold = profile.bloomThreshold;
        this.bloomPass.threshold = profile.bloomThreshold;
        if (this.bloomThresholdCtrl) {
            this.bloomThresholdCtrl.updateDisplay();
        }
        
        // Synchronize and apply resolutions, anisotropy, anti-aliasing & shadow tier defaults
        this._applyResolution();
        if (profile.anisotropy !== undefined) {
            this.setAnisotropy(profile.anisotropy);
        }
        if (profile.antiAliasing !== undefined) {
            this.setAntiAliasing(profile.antiAliasing);
        }
        if (profile.shadowQuality !== undefined) {
            this.setShadowQuality(profile.shadowQuality);
        }
        if (typeof window !== 'undefined' && window.physicalSparks && typeof window.physicalSparks.setQuality === 'function') {
            window.physicalSparks.setQuality(key);
        }
    }

    /**
     * Registers the scene's directional sun light for live shadow quality control
     * and immediately applies the active shadowQuality tier before shader pre-compilation.
     * @param {THREE.DirectionalLight} light
     * @param {Function|null} [onChanged=null] - Callback to invalidate texel-snap caches
     */
    setDirectionalLight(light, onChanged = null) {
        this.directionalLight = light || null;
        this._onShadowQualityChanged = (typeof onChanged === 'function') ? onChanged : null;
        if (this.directionalLight) {
            this.setShadowQuality(this.params.shadowQuality);
        }
    }

    /**
     * Switches live Shadow Quality ('OFF', 'LOW', 'MEDIUM', 'HIGH', 'ULTRA') with
     * hardware maxTextureSize clamping, clean shadow-map disposal, and minimal shader recompiles.
     * @param {'OFF'|'LOW'|'MEDIUM'|'HIGH'|'ULTRA'} tier
     */
    setShadowQuality(tier) {
        const res = applyShadowQuality({
            renderer: this.renderer,
            directionalLight: this.directionalLight,
            scene: this.scene,
            tier,
            maxTextureSize: this.maxTextureSize
        });
        this.params.shadowQuality = res.requestedTier;
        this.effectiveShadowQuality = res.effectiveTier;
        if (this.scene) {
            attachShadowUniformsToObject(this.scene);
        }
        if (this.shadowCtrl) {
            this.shadowCtrl.updateDisplay();
        }
        if (typeof this._onShadowQualityChanged === 'function') {
            this._onShadowQualityChanged(res);
        }
    }

    /**
     * Rebuilds EffectComposer's render target pair with asymmetric MSAA allocation:
     *   - renderTarget1: MSAA + Depth (no stencil) for RenderPass & ParticlePass
     *   - renderTarget2: 1x non-MSAA, no depth/stencil for post-FX ping-pong
     * Disposes previous targets cleanly to guarantee zero GPU VRAM leaks.
     * @param {number} samples - 0, 2, or 4
     * @private
     */
    _rebuildComposerTargets(samples) {
        if (!this.composer || !this.renderer) return;
        const clampedSamples = Math.max(0, Math.floor(samples || 0));
        // On public mobile builds with Bloom disabled, use 8-bit UnsignedByteType FBOs to cut
        // mobile TBDR post-FX DRAM bandwidth in half (32-bit vs 64-bit per pixel).
        const desiredType = (this.isMobilePerfMode && (!this.bloomPass || !this.bloomPass.enabled))
            ? THREE.UnsignedByteType
            : THREE.HalfFloatType;
        if (
            this._activeMsaaSamples === clampedSamples &&
            this._activeTargetType === desiredType &&
            this.composer.renderTarget1 &&
            this.composer.renderTarget2
        ) {
            return;
        }

        this.renderer.getDrawingBufferSize(this._size);
        const w = Math.max(1, Math.floor(this._size.x || 1));
        const h = Math.max(1, Math.floor(this._size.y || 1));

        // Explicitly dispose previous targets before swapping (EffectComposer.reset does not dispose old FBOs)
        const oldRt1 = this.composer.renderTarget1;
        const oldRt2 = this.composer.renderTarget2;
        if (oldRt1 && typeof oldRt1.dispose === 'function') oldRt1.dispose();
        if (oldRt2 && oldRt2 !== oldRt1 && typeof oldRt2.dispose === 'function') oldRt2.dispose();

        const { renderTarget1, renderTarget2 } = createOptimizedComposerTargets(w, h, clampedSamples, { textureType: desiredType });
        this.composer.renderTarget1 = renderTarget1;
        this.composer.renderTarget2 = renderTarget2;
        // CRITICAL: Three.js RenderPass & ParticlePass both have needsSwap=false and draw into readBuffer!
        // Pin readBuffer to renderTarget1 (MSAA + Depth) and writeBuffer to renderTarget2 (1x post-FX).
        this.composer.readBuffer = renderTarget1;
        this.composer.writeBuffer = renderTarget2;
        this._activeMsaaSamples = clampedSamples;
        this._activeTargetType = desiredType;

        if (this.unifiedPostPass && typeof this.unifiedPostPass.setSize === 'function') {
            this.unifiedPostPass.setSize(w, h);
        }
    }

    /**
     * Configures live Anti-Aliasing ('OFF', 'FXAA', 'MSAA_2X', 'MSAA_4X') with zero reload:
     *   - 'FXAA' fuses HDR-safe FXAA 3.11 inside UnifiedPostFXPass (zero extra FBO blit)
     *   - 'MSAA_2X' / 'MSAA_4X' allocate asymmetric WebGL2 hardware MSAA (rt1 only)
     *   - Falls back cleanly to fused FXAA on WebGL1 or 0-sample GPUs.
     * @param {'OFF'|'FXAA'|'MSAA_2X'|'MSAA_4X'} mode
     */
    setAntiAliasing(mode) {
        const cfg = resolveEffectiveAAConfig(mode, {
            isWebGL2: this.isWebGL2,
            maxSamples: this.maxMsaaSamples
        });
        this.params.antiAliasing = cfg.requestedMode;
        this.effectiveAntiAliasing = cfg.effectiveMode;
        if (this.aaCtrl) {
            this.aaCtrl.updateDisplay();
        }
        if (this.unifiedPostPass && typeof this.unifiedPostPass.setFxaaEnabled === 'function') {
            this.unifiedPostPass.setFxaaEnabled(cfg.fxaaEnabled);
        }
        this._rebuildComposerTargets(cfg.msaaSamples);
    }

    /**
     * Returns hardware-clamped effective texture anisotropy level [1..maxAnisotropy].
     * @returns {number}
     */
    getEffectiveAnisotropy() {
        const clampedReq = normalizeAnisotropyLevel(this.params.anisotropy, 1);
        return Math.max(1, Math.min(this.maxAnisotropy || 1, clampedReq));
    }

    /**
     * Applies hardware-clamped anisotropic filtering to a single mipmapped 2D texture.
     * Safely skips non-mipmapped textures (skybox, UI sprites), 3D LUTs, cube maps, and render targets.
     * @param {THREE.Texture|null} tex
     * @param {number} [level]
     * @returns {boolean} True if texture anisotropy was updated
     */
    applyAnisotropyToTexture(tex, level = this.getEffectiveAnisotropy()) {
        return applyTextureAnisotropy(tex, level, this.maxAnisotropy || 1);
    }

    /**
     * Applies anisotropic filtering across all mipmapped material textures in a Three.js Object3D subtree.
     * Uses a shared reusable Set so shared textures (terrain, Ronin atlas) upload once cleanly.
     * @param {THREE.Object3D|null} root
     * @param {number} [level]
     * @returns {number} Number of textures updated
     */
    applyAnisotropyToObject(root, level = this.getEffectiveAnisotropy()) {
        return applyObjectAnisotropy(root, level, this.maxAnisotropy || 1);
    }

    /**
     * Sets active anisotropic filtering level (1, 2, 4, 8, or 16), clamped to GPU capabilities,
     * and immediately refreshes all mipmapped textures in the live scene.
     * @param {number|string} level
     */
    setAnisotropy(level) {
        const parsed = Number(level);
        if (!Number.isFinite(parsed)) return;
        const normalized = normalizeAnisotropyLevel(parsed, this.params.anisotropy || 8);
        this.params.anisotropy = normalized;
        if (this.anisotropyCtrl) {
            this.anisotropyCtrl.updateDisplay();
        }
        const effective = this.getEffectiveAnisotropy();
        if (this.scene) {
            this.applyAnisotropyToObject(this.scene, effective);
        }
    }

    setBrightness(factor) {
        const val = typeof factor === 'number' ? factor : parseFloat(factor);
        if (isNaN(val)) return;
        // Apply global exposure strictly via toneMappingExposure so filtreBrightness doesn't double-apply brightness
        if (this.renderer) {
            this.renderer.toneMappingExposure = val;
        }
    }

    setBloom(enabled, strengthPct) {
        if (enabled !== undefined && this.bloomPass) {
            this._bloomUserEnabled = !!enabled;
        }
        if (strengthPct !== undefined && this.bloomPass) {
            const val = typeof strengthPct === 'number' ? strengthPct : parseFloat(strengthPct);
            if (!isNaN(val)) {
                const strength = (Math.max(0, Math.min(100, val)) / 100) * 1.0;
                this.params.bloomStrength = strength;
                this.bloomPass.strength = strength;
                if (this.bloomStrengthCtrl) this.bloomStrengthCtrl.updateDisplay();
            }
        }
        if (this.bloomPass) {
            const shouldEnable = Boolean(this._bloomUserEnabled && this.params.bloomStrength > 0.001);
            this.bloomPass.enabled = shouldEnable;
            if (this.isMobilePerfMode && this._activeMsaaSamples >= 0) {
                this._rebuildComposerTargets(this._activeMsaaSamples);
            }
            if (shouldEnable) {
                this._applyBloomResolution();
            }
        }
    }

    setMotionBlur(enabled, strengthPct) {
        if (enabled !== undefined && this.motionBlurPass) {
            const wasEnabled = this._motionBlurUserEnabled;
            this._motionBlurUserEnabled = !!enabled;
            this.motionBlurPass.uniforms['enabled'].value = !!enabled;
            if (!this._motionBlurUserEnabled) {
                this.motionBlurPass.enabled = false;
                this.motionBlurVelocity.set(0, 0);
                this.motionBlurPass.uniforms['velocity'].value.set(0, 0);
            } else if (!wasEnabled && this.camera && this._prevCamQuat) {
                this._prevCamQuat.copy(this.camera.quaternion);
                this.motionBlurVelocity.set(0, 0);
                this.motionBlurPass.uniforms['velocity'].value.set(0, 0);
            }
        }
        if (strengthPct !== undefined && this.motionBlurPass) {
            const val = typeof strengthPct === 'number' ? strengthPct : parseFloat(strengthPct);
            if (!isNaN(val)) {
                this.params.motionBlur = val;
                // Scale 0-100% -> 0.0 to 2.0 strength multiplier (50% = 1.0 standard)
                this.motionBlurPass.uniforms['strength'].value = (val / 50.0);
                if (val <= 0) {
                    this.motionBlurPass.enabled = false;
                }
                if (this.motionBlurCtrl) this.motionBlurCtrl.updateDisplay();
            }
        }
    }

    setFov(val) {
        const num = typeof val === 'number' ? val : parseFloat(val);
        if (!isNaN(num)) {
            this.params.fov = num;
            const isSprinting = (window.player && window.player.sprintAbility && window.player.sprintAbility.isActuallySprinting);
            const sprintBoost = isSprinting
                ? (window.player.sprintAbility.params.sprintFovBoost !== undefined ? window.player.sprintAbility.params.sprintFovBoost : 13)
                : 0;
            if (this.camera) {
                this.camera.fov = num + sprintBoost;
                this.camera.updateProjectionMatrix();
            }
            if (window.player && window.player.camera && window.player.camera !== this.camera) {
                window.player.camera.fov = num + sprintBoost;
                window.player.camera.updateProjectionMatrix();
            }
            if (this.fovCtrl) this.fovCtrl.updateDisplay();
            if (window.player && window.player.sprintAbility) {
                window.player.sprintAbility.baseFov = num;
            }
            if (window.player && window.player.slashAbility && window.player.slashAbility.macroPlayer) {
                window.player.slashAbility.macroPlayer.baseFov = num;
            }
        }
    }

    setAnamorphic(val) {
        const num = typeof val === 'number' ? val : parseFloat(val);
        if (!isNaN(num)) {
            this.params.anamorphic = num;
            const targetAspect = (window.innerWidth / window.innerHeight) * num;
            if (this.camera) {
                this.camera.aspect = targetAspect;
                this.camera.updateProjectionMatrix();
            }
            if (window.player && window.player.camera && window.player.camera !== this.camera) {
                window.player.camera.aspect = targetAspect;
                window.player.camera.updateProjectionMatrix();
            }
            if (this.anamorphicCtrl) this.anamorphicCtrl.updateDisplay();
        }
    }

    setSize(width, height) {
        this._size.set(width, height);
        if (this.composer) {
            this.composer.setSize(width, height);
            this._applyBloomResolution();
        }
        if (this.speedLinesPass && typeof this.speedLinesPass.setSize === 'function') {
            this.speedLinesPass.setSize(width, height);
        }
        if (this.combatJuice && this.combatJuice.pass && this.combatJuice.pass.setSize) {
            this.combatJuice.pass.setSize(width, height);
        }
    }

    setCamera(newCamera) {
        this.camera = newCamera;
        this.renderPass.camera = newCamera;
        if (this.particlePass) this.particlePass.setCamera(newCamera);
        if (this.combatJuice) {
            this.combatJuice.camera = newCamera;
            if (newCamera && newCamera.aspect && this.combatJuice.pass && this.combatJuice.pass.uniforms.uAspect) {
                this.combatJuice.pass.uniforms.uAspect.value = newCamera.aspect;
            }
        }
        if (this._prevCamQuat && newCamera) {
            this._prevCamQuat.copy(newCamera.quaternion);
            this.motionBlurVelocity.set(0, 0);
            if (this.motionBlurPass) {
                this.motionBlurPass.uniforms['velocity'].value.set(0, 0);
            }
        }
    }
    
    setTeleportEffect(saturation, brightness) {
        const inactive = Math.abs(saturation - 1.0) < 0.001 && Math.abs(brightness - 1.0) < 0.001;
        
        if (inactive) {
            this.teleportPass.enabled = false;
        } else {
            this.teleportPass.enabled = true;
            this.teleportPass.uniforms['saturation'].value = saturation;
            this.teleportPass.uniforms['brightness'].value = brightness;
        }
    }

    get slowmoParams() {
        return this.combatJuice ? this.combatJuice.presets.heavy : null;
    }

    get currentFovPunchOffset() {
        return this.combatJuice ? this.combatJuice.fovOffset : 0;
    }

    triggerTimeDilation(
        durationMs = 200,
        warp = 0.06,
        chroma = 0.028,
        vignette = 0.6,
        desat = 0.45,
        screenCenter = null
    ) {
        if (!this.combatJuice) return;
        if (screenCenter && screenCenter.isVector2) {
            this.combatJuice.triggerUV('heavy', 1, screenCenter.x, screenCenter.y);
        } else {
            this.combatJuice.trigger('heavy', 1);
        }
    }

    triggerChromaticPulse(durationMs = 140, strength = 0.025) {
        if (this.combatJuice) {
            this.combatJuice.trigger('dash', 1);
        }
    }

    triggerFovPunch(
        kickDegrees = -4.0,
        durationMs = 130
    ) {
        if (this.combatJuice) {
            this.combatJuice._fireFov(performance.now(), { fovKick: kickDegrees, fovDuration: durationMs }, 1);
        }
    }

    triggerJuice(preset = 'heavy', intensity = 1, worldPoint = null) {
        if (this.combatJuice) {
            this.combatJuice.trigger(preset, intensity, worldPoint);
        }
    }

    testVisualSlowmo() {
        if (this.combatJuice) {
            this.combatJuice.trigger('heavy', 1);
            console.log('[VisualManager] Test CombatJuice heavy triggered');
        }
    }

    prewarm() {
        if (!this.composer) return;
        // Only the temporary effects need this pass. The normal frame immediately
        // afterwards warms the scene, particles and bloom with the saved settings.
        const prevScene = this.renderPass.enabled;
        const prevParticles = this.particlePass.enabled;
        const prevBloom = this.bloomPass.enabled;
        const prevTarget = this.renderer.getRenderTarget();
        const prevJuice = (this.combatJuice && this.combatJuice.pass) ? this.combatJuice.pass.enabled : false;
        const prevTeleport = this.teleportPass ? this.teleportPass.enabled : false;
        const prevMotionBlur = this.motionBlurPass ? this.motionBlurPass.enabled : false;
        const prevSpeedLines = this.speedLinesPass ? this.speedLinesPass.enabled : false;
        const prevSpeedIntensity = this.speedLinesPass ? this.speedLinesPass.getIntensity() : 0.0;
        const prevOutputEnabled = this.outputPass ? this.outputPass.enabled : true;
        const prevApplyOut = this.unifiedPostPass?.uniforms?.applyOutputTransform
            ? this.unifiedPostPass.uniforms.applyOutputTransform.value
            : false;

        if (this.unifiedPostPass && this.unifiedPostPass.uniforms && this.unifiedPostPass.uniforms.applyOutputTransform) {
            this.unifiedPostPass.uniforms.applyOutputTransform.value = false;
        }
        if (this.outputPass) {
            this.outputPass.enabled = true;
        }

        if (this.combatJuice && this.combatJuice.pass) {
            this.combatJuice.pass.enabled = true;
            this.combatJuice.pass.uniforms.uWarp.value = 0.05;
            this.combatJuice.pass.uniforms.uChroma.value = 0.02;
        }
        if (this.teleportPass) {
            this.teleportPass.enabled = true;
        }
        if (this.motionBlurPass) {
            this.motionBlurPass.enabled = true;
        }
        if (this.speedLinesPass) {
            this.speedLinesPass.setIntensity(0.05);
        }

        try {
            this.renderPass.enabled = false;
            this.particlePass.enabled = false;
            this.bloomPass.enabled = false;
            this.composer.render(0.016);
        } catch (e) {
            console.warn('[VisualManager] Pre-warm render error (non-fatal):', e);
        } finally {
            this.renderPass.enabled = prevScene;
            this.particlePass.enabled = prevParticles;
            this.bloomPass.enabled = prevBloom;
            this.renderer.setRenderTarget(prevTarget);
            if (this.combatJuice && this.combatJuice.pass) {
                this.combatJuice.pass.enabled = prevJuice;
                this.combatJuice.pass.uniforms.uWarp.value = 0.0;
                this.combatJuice.pass.uniforms.uChroma.value = 0.0;
            }
            if (this.teleportPass) {
                this.teleportPass.enabled = prevTeleport;
            }
            if (this.motionBlurPass) {
                this.motionBlurPass.enabled = prevMotionBlur;
            }
            if (this.speedLinesPass) {
                this.speedLinesPass.setIntensity(prevSpeedIntensity);
                this.speedLinesPass.enabled = prevSpeedLines;
            }
            if (this.unifiedPostPass && this.unifiedPostPass.uniforms && this.unifiedPostPass.uniforms.applyOutputTransform) {
                this.unifiedPostPass.uniforms.applyOutputTransform.value = prevApplyOut;
            }
            if (this.outputPass) {
                this.outputPass.enabled = prevOutputEnabled;
            }
        }
    }
    
    setPlayer(player) {
        this.player = player;
    }

    setSpeedLinesEnabled(enabled) {
        this.speedLinesEnabled = !!enabled;
        if (!this.speedLinesEnabled && this.speedLinesPass) {
            this.speedLinesPass.setIntensity(0.0);
            this._speedLinesIntensity = 0.0;
        }
    }

    dispose() {
        if (this.composer) {
            if (this.composer.passes) {
                for (const pass of this.composer.passes) {
                    if (pass.material && typeof pass.material.dispose === 'function') {
                        pass.material.dispose();
                    }
                    if (pass.fsQuad && typeof pass.fsQuad.dispose === 'function') {
                        pass.fsQuad.dispose();
                    }
                    if (pass.dispose && typeof pass.dispose === 'function') {
                        pass.dispose();
                    }
                }
            }
            this.composer.dispose();
        }
        
        if (this.speedLinesPass) {
            this.speedLinesPass.dispose();
            this.speedLinesPass = null;
        }
        if (this.speedFolder) {
            try { this.speedFolder.destroy(); } catch(e) {}
        }
        this.player = null;
        this.directionalLight = null;
        this._onShadowQualityChanged = null;

        if (this.combatJuice) {
            this.combatJuice.dispose();
        }
        if (this.slowmoFolder) {
            try { this.slowmoFolder.destroy(); } catch(e) {}
        }
        if (this.visualFolder) {
            try { this.visualFolder.destroy(); } catch(e) {}
        }
    }
    
    render(delta, skipCombatJuiceUpdate = false) {
        if (this.motionBlurPass && this._motionBlurUserEnabled && this.params.motionBlur > 0 && this.camera) {
            _tmpQInv.copy(this._prevCamQuat).invert();
            _tmpQDelta.multiplyQuaternions(_tmpQInv, this.camera.quaternion);
            _tmpEuler.setFromQuaternion(_tmpQDelta, 'YXZ');

            // -euler.y is horizontal yaw turn, euler.x is vertical pitch turn
            const targetVx = -_tmpEuler.y;
            const targetVy = _tmpEuler.x;

            // Exponential smoothing for silky natural blur across variable frame rates
            const dt = Math.max(0.001, Math.min(0.1, delta || 0.016));
            const smooth = Math.min(1.0, dt * 30.0);
            this.motionBlurVelocity.x += (targetVx - this.motionBlurVelocity.x) * smooth;
            this.motionBlurVelocity.y += (targetVy - this.motionBlurVelocity.y) * smooth;

            const blurScale = (this.motionBlurPass.uniforms['strength'].value || 1.0) * 0.05;
            const effectiveBlurSq = (this.motionBlurVelocity.x * this.motionBlurVelocity.x + this.motionBlurVelocity.y * this.motionBlurVelocity.y) * (blurScale * blurScale);
            if (effectiveBlurSq >= 3.6e-7) { // Matches shader speed >= 0.0006 threshold
                this.motionBlurPass.enabled = true;
                this.motionBlurPass.uniforms['velocity'].value.copy(this.motionBlurVelocity);
            } else {
                // Zero-cost bypass: skips full-screen FBO bind & swap when camera is stationary
                this.motionBlurPass.enabled = false;
                if (effectiveBlurSq < 1e-10) {
                    this.motionBlurVelocity.set(0, 0);
                }
            }
            this._prevCamQuat.copy(this.camera.quaternion);
        } else if (this.motionBlurPass && this.motionBlurPass.enabled) {
            this.motionBlurPass.enabled = false;
        }

        // Sprint Speed Lines & Radial Motion Blur (auto-bypasses FBO pass when intensity == 0)
        if (this.speedLinesPass && this.speedLinesEnabled) {
            const dt = Math.max(0.001, Math.min(0.1, delta || 0.016));

            let targetIntensity = 0.0;
            const p = this.player || (typeof window !== 'undefined' ? window.player : null);
            if (p) {
                const isSprinting = (p.sprintAbility && p.sprintAbility.isActuallySprinting)
                    || (p.body && p.body.physics && p.body.physics.isSprinting);

                if (isSprinting) {
                    if (p.body && p.body.physics) {
                        const vel = p.body.physics.velocity;
                        const hSpeed = Math.hypot(vel.x, vel.z);
                        const walkSpd = p.body.physics.options.walkSpeed || 10.4;
                        const sprintSpd = p.body.physics.options.sprintSpeed || 45.5;
                        targetIntensity = Math.min(1.0, Math.max(0.0, (hSpeed - walkSpd) / (sprintSpd - walkSpd)));
                        // Extra rush boost during dynamic momentum slide or launch leap
                        if (p.body.physics.activeSlideFactor > 0) {
                            targetIntensity = Math.min(1.25, targetIntensity + 0.25);
                        }
                    } else {
                        targetIntensity = 1.0;
                    }
                }
            }

            if (targetIntensity > 0 || this._speedLinesIntensity > 0) {
                this._speedLinesElapsedTime += dt;
                const smoothRate = targetIntensity > this._speedLinesIntensity ? 14.0 : 8.5;
                this._speedLinesIntensity += (targetIntensity - this._speedLinesIntensity) * (1.0 - Math.exp(-smoothRate * dt));

                if (this._speedLinesIntensity < 0.0005) {
                    this._speedLinesIntensity = 0.0;
                }

                this.speedLinesPass.setIntensity(this._speedLinesIntensity);
                if (this._speedLinesIntensity > 0.0) {
                    this.speedLinesPass.setTime(this._speedLinesElapsedTime);
                }
            } else if (this.speedLinesPass.enabled) {
                this.speedLinesPass.setIntensity(0.0);
            }
        } else if (this.speedLinesPass && this.speedLinesPass.enabled) {
            this.speedLinesPass.setIntensity(0.0);
        }

        // Update Combat Juice (deduplicated when GameEngine._animate already stepped it this frame)
        if (!skipCombatJuiceUpdate && this.combatJuice) {
            this.combatJuice.update();
        }

        // Fuse ACESFilmic tone mapping + sRGB output directly into UnifiedPostFXPass whenever CombatJuice is inactive,
        // eliminating a full-screen 2+ megapixel FBO blit (OutputPass) on ~99% of frames with bit-identical visuals!
        if (this.unifiedPostPass && this.outputPass) {
            this.unifiedPostPass._refreshEnabled();
            const juiceActive = Boolean(this.combatJuice && this.combatJuice.pass && this.combatJuice.pass.enabled);
            const fuseOutput = Boolean(this.unifiedPostPass.enabled && !juiceActive);
            this.unifiedPostPass.uniforms.applyOutputTransform.value = fuseOutput;
            this.outputPass.enabled = !fuseOutput;
        }

        // Pin readBuffer to renderTarget1 (MSAA + Depth) every frame because RenderPass and ParticlePass
        // both render directly into readBuffer (needsSwap=false), while writeBuffer uses lightweight 1x renderTarget2.
        if (this.composer && this.composer.renderTarget1 && this.composer.renderTarget2) {
            this.composer.readBuffer = this.composer.renderTarget1;
            this.composer.writeBuffer = this.composer.renderTarget2;
        }

        this.composer.render(delta);
    }
}












