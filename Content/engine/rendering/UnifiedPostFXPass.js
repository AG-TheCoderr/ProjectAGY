import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { createIdentityLUT, buildLUTTexture } from './LUTPass.js';

/**
 * UnifiedPostFXPass.js
 * ---------------------------------------------------------------------------
 * High-performance fused post-processing pass combining:
 *   1. HDR-Safe FXAA 3.11 Edge Anti-Aliasing (zero extra FBO blit, early-exit on flat pixels)
 *   2. 3D LUT Color Grading (Data3DTexture trilinear sample with HDR preservation)
 *   3. Base Color Tuning (Brightness, Contrast, Saturation)
 *   4. Teleport Combat Flash / Desaturation
 *   5. Cinematic Framing (Letterbox bars with early-out & smooth vignette falloff)
 *   6. Fused ACESFilmic Tone Mapping & sRGB Encoding (skips OutputPass blit)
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
        'gradeSplit':          { value: 0.0 },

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
        'letterboxSize':       { value: 0.1 },

        // 5. Fused Output Tone Mapping & sRGB Transform (eliminates separate OutputPass FBO blit when last active pass)
        'applyOutputTransform': { value: false },

        // 6. Fused HDR-Safe FXAA 3.11 (Zero extra FBO pass; early-exits ~75% flat pixels)
        'fxaaEnabled':          { value: false },
        'texelSize':            { value: new THREE.Vector2(1.0 / 1920.0, 1.0 / 1080.0) }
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
        uniform float gradeSplit;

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

        // Fused Output Transform (ACESFilmic tone mapping + sRGB encoding when rendering directly to screen)
        uniform bool applyOutputTransform;

        // Fused HDR-Safe FXAA 3.11
        uniform bool fxaaEnabled;
        uniform vec2 texelSize;

        varying vec2 vUv;

        float _fxaaLuma(vec3 rgb) {
            // Perceptual HDR-compressed luma prevents bloom highlights (>1.0) from causing dark edge halos
            float l = max(0.0, dot(rgb, vec3(0.299, 0.587, 0.114)));
            return sqrt(l / (1.0 + l));
        }

        vec4 _sampleFXAA(sampler2D tex, vec2 uv, vec2 invRes) {
            vec4 centerSample = texture2D(tex, uv);
            vec3 rgbM = centerSample.rgb;

            // 4-neighbor cardinal cross for fast early exit on flat interior pixels
            float lumaM = _fxaaLuma(rgbM);
            float lumaN = _fxaaLuma(texture2D(tex, uv + vec2(0.0, -invRes.y)).rgb);
            float lumaS = _fxaaLuma(texture2D(tex, uv + vec2(0.0,  invRes.y)).rgb);
            float lumaW = _fxaaLuma(texture2D(tex, uv + vec2(-invRes.x, 0.0)).rgb);
            float lumaE = _fxaaLuma(texture2D(tex, uv + vec2( invRes.x, 0.0)).rgb);

            float lumaMin = min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE)));
            float lumaMax = max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE)));
            float lumaRange = lumaMax - lumaMin;

            // Skip diagonals & edge search on non-edge pixels (~75% of screen -> huge GPU savings)
            if (lumaRange < max(0.0312, lumaMax * 0.125)) {
                return centerSample;
            }

            // Sample 4 corners only on detected contrast edges
            float lumaNW = _fxaaLuma(texture2D(tex, uv + vec2(-invRes.x, -invRes.y)).rgb);
            float lumaNE = _fxaaLuma(texture2D(tex, uv + vec2( invRes.x, -invRes.y)).rgb);
            float lumaSW = _fxaaLuma(texture2D(tex, uv + vec2(-invRes.x,  invRes.y)).rgb);
            float lumaSE = _fxaaLuma(texture2D(tex, uv + vec2( invRes.x,  invRes.y)).rgb);

            float lumaNS = lumaN + lumaS;
            float lumaWE = lumaW + lumaE;
            float lumaNWSW = lumaNW + lumaSW;
            float lumaNESE = lumaNE + lumaSE;
            float lumaNWNE = lumaNW + lumaNE;
            float lumaSWSE = lumaSW + lumaSE;

            float edgeHorz = abs(-2.0 * lumaW + lumaNWSW) + abs(-2.0 * lumaM + lumaNS) * 2.0 + abs(-2.0 * lumaE + lumaNESE);
            float edgeVert = abs(-2.0 * lumaN + lumaNWNE) + abs(-2.0 * lumaM + lumaWE) * 2.0 + abs(-2.0 * lumaS + lumaSWSE);
            bool isHorizontal = (edgeHorz >= edgeVert);

            // luma1 is always the negative-axis neighbor (N = -Y, W = -X); luma2 is positive-axis (S = +Y, E = +X)
            float luma1 = isHorizontal ? lumaN : lumaW;
            float luma2 = isHorizontal ? lumaS : lumaE;
            float grad1 = abs(luma1 - lumaM);
            float grad2 = abs(luma2 - lumaM);
            bool is1Steepest = (grad1 >= grad2);
            float gradScaled = 0.25 * max(grad1, grad2);

            float stepLength = isHorizontal ? invRes.y : invRes.x;
            float lumaLocalAvg;
            if (is1Steepest) {
                stepLength = -stepLength;
                lumaLocalAvg = 0.5 * (luma1 + lumaM);
            } else {
                lumaLocalAvg = 0.5 * (luma2 + lumaM);
            }

            vec2 currentUv = uv;
            if (isHorizontal) {
                currentUv.y += stepLength * 0.5;
            } else {
                currentUv.x += stepLength * 0.5;
            }

            // Progressive 4-tap edge-endpoint search (1.0, 1.5, 2.0, 4.0) — crisp long diagonals at low ALU cost
            vec2 offset = isHorizontal ? vec2(invRes.x, 0.0) : vec2(0.0, invRes.y);
            vec2 uv1 = currentUv - offset;
            vec2 uv2 = currentUv + offset;
            float lumaEnd1 = _fxaaLuma(texture2D(tex, uv1).rgb) - lumaLocalAvg;
            float lumaEnd2 = _fxaaLuma(texture2D(tex, uv2).rgb) - lumaLocalAvg;
            bool reached1 = abs(lumaEnd1) >= gradScaled;
            bool reached2 = abs(lumaEnd2) >= gradScaled;

            for (int i = 0; i < 3; i++) {
                if (reached1 && reached2) break;
                float mult = (i == 0) ? 1.5 : ((i == 1) ? 2.0 : 4.0);
                if (!reached1) {
                    uv1 -= offset * mult;
                    lumaEnd1 = _fxaaLuma(texture2D(tex, uv1).rgb) - lumaLocalAvg;
                    reached1 = abs(lumaEnd1) >= gradScaled;
                }
                if (!reached2) {
                    uv2 += offset * mult;
                    lumaEnd2 = _fxaaLuma(texture2D(tex, uv2).rgb) - lumaLocalAvg;
                    reached2 = abs(lumaEnd2) >= gradScaled;
                }
            }

            float dist1 = isHorizontal ? (uv.x - uv1.x) : (uv.y - uv1.y);
            float dist2 = isHorizontal ? (uv2.x - uv.x) : (uv2.y - uv.y);
            bool isDir1 = dist1 < dist2;
            float distFinal = min(dist1, dist2);
            float edgeLen = max(dist1 + dist2, 0.0001);
            float pixelOffset = -distFinal / edgeLen + 0.5;

            bool isLumaCenterSmaller = lumaM < lumaLocalAvg;
            bool correctVariation = ((isDir1 ? lumaEnd1 : lumaEnd2) < 0.0) != isLumaCenterSmaller;
            float finalOffset = correctVariation ? pixelOffset : 0.0;

            // Controlled sub-pixel smoothing (0.65 cap preserves sharp anisotropic textures)
            float lumaAvg = (1.0 / 12.0) * (2.0 * (lumaNS + lumaWE) + lumaNWSW + lumaNESE);
            float subPix1 = clamp(abs(lumaAvg - lumaM) / lumaRange, 0.0, 1.0);
            float subPix2 = (-2.0 * subPix1 + 3.0) * subPix1 * subPix1;
            float subPixOffset = subPix2 * subPix2 * 0.65;
            finalOffset = max(finalOffset, subPixOffset);

            vec2 finalUv = uv;
            if (isHorizontal) {
                finalUv.y += finalOffset * stepLength;
            } else {
                finalUv.x += finalOffset * stepLength;
            }
            return vec4(texture2D(tex, finalUv).rgb, centerSample.a);
        }

        void main() {
            // 1. Fast Letterbox Early-Exit (skips texture reads and all color math)
            // The comparison only bypasses the look. FXAA, flash and the
            // final output transform remain identical on both sides.
            bool gradedSide = vUv.x >= gradeSplit;
            if (gradedSide && cinematicEnabled && letterboxSize > 0.001) {
                if (vUv.y < letterboxSize || vUv.y > (1.0 - letterboxSize)) {
                    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
                    return;
                }
            }

            vec4 texel = fxaaEnabled ? _sampleFXAA(tDiffuse, vUv, texelSize) : texture2D(tDiffuse, vUv);

            // 2. 3D LUT Trilinear Color Grading (with HDR dynamic range preservation)
            if (gradedSide && lutEnabled && lutIntensity > 0.001) {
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
            if (gradedSide && cinematicEnabled && vignetteDarkness > 0.001) {
                vec2 vigUv = vUv - vec2(0.5);
                if (letterboxSize > 0.001 && letterboxSize < 0.49) {
                    vigUv.y = (vUv.y - 0.5) / (1.0 - 2.0 * letterboxSize);
                }
                float dist = length(vigUv * vec2(vignetteOffset));
                float vig = 1.0 - smoothstep(0.25, 0.80, dist);
                float darkFactor = clamp(vignetteDarkness / 2.5, 0.0, 1.0);
                texel.rgb *= mix(1.0 - darkFactor, 1.0, vig);
            }

            gl_FragColor = texel;

            if (applyOutputTransform) {
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }
        }
    `
};

export class UnifiedPostFXPass extends ShaderPass {
    constructor() {
        super(UnifiedPostFXShader);
        this.enabled = false;
        // Enable renderer tone mapping chunk injection when rendering directly to screen (renderTarget === null)
        if (this.material) {
            this.material.toneMapped = true;
        }

        // Seed with a 2x2x2 identity LUT so WebGL never binds an invalid sampler3D
        const initial = createIdentityLUT(2);
        this.uniforms.lut.value = buildLUTTexture(initial.data, 2);
        this.uniforms.lutSize.value = 2.0;

        // Subsystem active states to automatically enable/disable the pass
        this._lutActive = false;
        this._filtreActive = false;
        this._teleportActive = false;
        this._cinematicActive = false;
        this._fxaaActive = false;
    }

    _refreshEnabled() {
        const lutOn = Boolean((this._lutActive || this.uniforms['lutEnabled'].value) && this.uniforms['lutIntensity'].value > 0.001);
        const filtreOn = Boolean(this._filtreActive || this.uniforms['filtreEnabled'].value);
        const teleportOn = Boolean(this._teleportActive || this.uniforms['teleportActive'].value);
        const cinematicOn = Boolean(this._cinematicActive || this.uniforms['cinematicEnabled'].value);
        const fxaaOn = Boolean(this._fxaaActive || this.uniforms['fxaaEnabled'].value);
        this.enabled = lutOn || filtreOn || teleportOn || cinematicOn || fxaaOn;
    }

    setSize(width, height) {
        if (this.uniforms && this.uniforms.texelSize && this.uniforms.texelSize.value) {
            this.uniforms.texelSize.value.set(
                1.0 / Math.max(1, width || 1),
                1.0 / Math.max(1, height || 1)
            );
        }
    }

    setFxaaEnabled(active) {
        this._fxaaActive = !!active;
        this.uniforms['fxaaEnabled'].value = this._fxaaActive;
        this._refreshEnabled();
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
