import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createIdentityLUT, buildLUTTexture } from './LUTPass.js?v=2';

/**
 * UnifiedPostFXPass.js
 * ---------------------------------------------------------------------------
 * High-performance fused post-processing pass combining:
 *   1. 3D LUT Color Grading (Data3DTexture trilinear sample with HDR preservation)
 *   2. Base Color Tuning (Brightness, Contrast, Saturation)
 *   3. Teleport Combat Flash / Desaturation
 *   4. Cinematic Framing (Letterbox bars with early-out & smooth vignette falloff)
 *
 * Performance Advantage:
 *   Fusing these 3 previously separate passes (LUTPass, TeleportPass, CombinedPass)
 *   into 1 single render pass eliminates 2-3 full-screen framebuffer ping-pong blits
 *   per frame, saving millions of pixel read/writes to VRAM at 60-144 FPS.
 */

export const UnifiedPostFXShader = {
    uniforms: {
        'tDiffuse':            { value: null },

        // 1. 3D LUT Color Grading
        'lut':                 { value: null },
        'lutSize':             { value: 32.0 },
        'lutIntensity':        { value: 1.0 },
        'lutEnabled':          { value: false },

        // 2. Base Color Correction (Filtre)
        'filtreEnabled':       { value: false },
        'brightness':          { value: 1.0 },
        'contrast':            { value: 1.0 },
        'saturation':          { value: 1.0 },

        // 3. Teleport Flash / Combat Juice
        'teleportActive':      { value: false },
        'teleportBrightness':  { value: 1.0 },
        'teleportSaturation':  { value: 1.0 },

        // 4. Cinematic Overlay
        'cinematicEnabled':    { value: false },
        'vignetteDarkness':    { value: 1.5 },
        'vignetteOffset':      { value: 1.0 },
        'letterboxSize':       { value: 0.1 }
    },

    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,

    fragmentShader: /* glsl */`
        precision highp float;
        precision highp sampler3D;

        uniform sampler2D tDiffuse;

        // 3D LUT
        uniform sampler3D lut;
        uniform float lutSize;
        uniform float lutIntensity;
        uniform bool lutEnabled;

        // Filtre
        uniform bool filtreEnabled;
        uniform float brightness;
        uniform float contrast;
        uniform float saturation;

        // Teleport
        uniform bool teleportActive;
        uniform float teleportBrightness;
        uniform float teleportSaturation;

        // Cinematic
        uniform bool cinematicEnabled;
        uniform float vignetteDarkness;
        uniform float vignetteOffset;
        uniform float letterboxSize;

        varying vec2 vUv;

        void main() {
            // 1. Fast Letterbox Early-Exit (skips texture reads and all color math)
            if (cinematicEnabled && letterboxSize > 0.001) {
                if (vUv.y < letterboxSize || vUv.y > (1.0 - letterboxSize)) {
                    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
                    return;
                }
            }

            vec4 texel = texture2D(tDiffuse, vUv);

            // 2. 3D LUT Trilinear Color Grading (with HDR dynamic range preservation)
            if (lutEnabled && lutIntensity > 0.001) {
                float scale = (lutSize - 1.0) / lutSize;
                float offset = 1.0 / (2.0 * lutSize);

                float maxVal = max(texel.r, max(texel.g, texel.b));
                float boost = max(1.0, maxVal);
                vec3 norm = texel.rgb / boost;
                vec3 uvw = clamp(norm, 0.0, 1.0) * scale + offset;
                vec3 graded = texture(lut, uvw).rgb * boost;

                texel.rgb = mix(texel.rgb, graded, lutIntensity);
            }

            // 3. Consolidated Color Tuning & Teleport Flash
            float totalContrast = contrast;
            float totalBrightness = brightness;
            float totalSaturation = saturation;

            if (teleportActive) {
                totalBrightness *= teleportBrightness;
                totalSaturation *= teleportSaturation;
            }

            bool needsColorCorrection = filtreEnabled || teleportActive;
            if (needsColorCorrection) {
                if (abs(totalContrast - 1.0) > 0.001) {
                    texel.rgb = (texel.rgb - 0.5) * totalContrast + 0.5;
                }
                if (abs(totalBrightness - 1.0) > 0.001) {
                    texel.rgb *= totalBrightness;
                }
                if (abs(totalSaturation - 1.0) > 0.001) {
                    float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
                    texel.rgb = mix(vec3(lum), texel.rgb, totalSaturation);
                }
            }

            // 4. Smooth Cinematic Vignette
            if (cinematicEnabled && vignetteDarkness > 0.001) {
                vec2 vigUv = vUv - vec2(0.5);
                if (letterboxSize > 0.001 && letterboxSize < 0.49) {
                    vigUv.y = (vUv.y - 0.5) / (1.0 - 2.0 * letterboxSize);
                }
                float dist = length(vigUv * vec2(vignetteOffset));
                float vig = smoothstep(0.80, 0.25, dist);
                float darkFactor = clamp(vignetteDarkness / 2.5, 0.0, 1.0);
                texel.rgb *= mix(1.0 - darkFactor, 1.0, vig);
            }

            gl_FragColor = texel;
        }
    `
};

export class UnifiedPostFXPass extends ShaderPass {
    constructor() {
        super(UnifiedPostFXShader);
        this.enabled = false;

        // Seed with a 2x2x2 identity LUT so WebGL never binds an invalid sampler3D
        const initial = createIdentityLUT(2);
        this.uniforms.lut.value = buildLUTTexture(initial.data, 2);
        this.uniforms.lutSize.value = 2.0;

        // Subsystem active states to automatically enable/disable the pass
        this._lutActive = false;
        this._filtreActive = false;
        this._teleportActive = false;
        this._cinematicActive = false;
    }

    _refreshEnabled() {
        const lutOn = Boolean((this._lutActive || this.uniforms['lutEnabled'].value) && this.uniforms['lutIntensity'].value > 0.001);
        const filtreOn = Boolean(this._filtreActive || this.uniforms['filtreEnabled'].value);
        const teleportOn = Boolean(this._teleportActive || this.uniforms['teleportActive'].value);
        const cinematicOn = Boolean(this._cinematicActive || this.uniforms['cinematicEnabled'].value);
        this.enabled = lutOn || filtreOn || teleportOn || cinematicOn;
    }

    render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
        this._refreshEnabled();
        if (!this.enabled) return;
        super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    }

    setLutEnabled(active) {
        this._lutActive = !!active;
        this.uniforms['lutEnabled'].value = this._lutActive;
        this._refreshEnabled();
    }

    setFiltreEnabled(active) {
        this._filtreActive = !!active;
        this.uniforms['filtreEnabled'].value = this._filtreActive;
        this._refreshEnabled();
    }

    setTeleportActive(active) {
        this._teleportActive = !!active;
        this.uniforms['teleportActive'].value = this._teleportActive;
        this._refreshEnabled();
    }

    setCinematicEnabled(active) {
        this._cinematicActive = !!active;
        this.uniforms['cinematicEnabled'].value = this._cinematicActive;
        this._refreshEnabled();
    }

    dispose() {
        if (this.uniforms && this.uniforms.lut && this.uniforms.lut.value) {
            this.uniforms.lut.value.dispose();
            this.uniforms.lut.value = null;
        }
        if (this.material) {
            this.material.dispose();
        }
    }
}
