import * as THREE from 'three';

let BaseShaderPass;
try {
    const mod = await import('three/addons/postprocessing/ShaderPass.js');
    BaseShaderPass = mod.ShaderPass;
} catch (_) {
    try {
        const mod = await import('three/examples/jsm/postprocessing/ShaderPass.js');
        BaseShaderPass = mod.ShaderPass;
    } catch (__) {
        BaseShaderPass = class FallbackShaderPass {
            constructor(shader) {
                this.name = shader.name || 'ShaderPass';
                this.uniforms = THREE.UniformsUtils ? THREE.UniformsUtils.clone(shader.uniforms) : shader.uniforms;
                this.material = new THREE.ShaderMaterial({
                    name: this.name,
                    uniforms: this.uniforms,
                    vertexShader: shader.vertexShader,
                    fragmentShader: shader.fragmentShader
                });
                this.enabled = true;
                this.renderToScreen = false;
            }
            dispose() {
                if (this.material) this.material.dispose();
            }
        };
    }
}

/**
 * SpeedLinesPass.js
 * 
 * High-Performance Sprint Speed Lines & Radial Motion Blur Pass for Project A.G.Y.
 * 
 * Features:
 * 1. Aspect-corrected 6-tap radial inward motion smear ("blur ones").
 * 2. High-speed procedural anime wind streaks with 36 Hz flicker cadence.
 * 3. Clear center targeting cone (r < 0.35) preserving crosshair and sword visibility.
 * 4. Aerodynamic chromatic dispersion (RGB split) along high-speed streaks.
 * 5. Zero-GC per-frame updates and immediate GLSL early-exit when idle/walking.
 */

export const SpeedLinesShader = {
    name: 'SpeedLinesShader',

    uniforms: {
        'tDiffuse':      { value: null },
        'uTime':         { value: 0.0 },
        'uIntensity':    { value: 0.0 },                     // 0.0 (idle/walk) -> 1.0 (sprint) -> 1.3 (dash boost)
        'uCenter':       { value: new THREE.Vector2(0.5, 0.5) },
        'uAspect':       { value: 1.0 },                     // Viewport width / height
        'uBlurStrength': { value: 0.105 },                   // Radial motion smear amplitude
        'uLineDensity':  { value: 145.0 },                   // Angular streak frequency
        'uLineFalloff':  { value: 0.60 },                    // Inner clear radius (unblurred center)
        'uLineAlpha':    { value: 0.15 },                    // Streak opacity
        'uLineColor':    { value: new THREE.Color(0.92, 0.97, 1.0) }, // Energetic white-cyan streak tint
        'uChroma':       { value: 0.02 }                     // Chromatic dispersion offset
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

        uniform sampler2D tDiffuse;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec2  uCenter;
        uniform float uAspect;
        uniform float uBlurStrength;
        uniform float uLineDensity;
        uniform float uLineFalloff;
        uniform float uLineAlpha;
        uniform vec3  uLineColor;
        uniform float uChroma;

        varying vec2 vUv;

        // Fast pseudo-random hash for procedural angular noise
        float hash(float n) {
            return fract(sin(n) * 43758.5453123);
        }

        void main() {
            // 0. Fast Early-Exit when walking, idle, or disabled
            if (uIntensity <= 0.0005) {
                gl_FragColor = texture2D(tDiffuse, vUv);
                return;
            }

            // Aspect-corrected radial distance & unit direction from center
            vec2 dUv = vUv - uCenter;
            vec2 aspectD = vec2(dUv.x * uAspect, dUv.y);
            float r = length(aspectD);
            vec2 dir = (r > 1e-5) ? (dUv / r) : vec2(0.0);

            // 1. Radial Motion Blur ("Blur Ones")
            // Quadratic falloff: zero blur at center, smooth smear towards viewport perimeter
            float blurDistFactor = smoothstep(uLineFalloff * 0.5, 0.88, r);
            // Bit-identical inner clear-cone early exit: skips 6-18 redundant texture fetches + atan/hash trig
            // across the central ~35% of screen pixels where blur, chroma, streaks & vignette are strictly zero.
            if (blurDistFactor <= 0.0001 && r <= 0.55) {
                gl_FragColor = texture2D(tDiffuse, vUv);
                return;
            }
            float blurMag = uBlurStrength * uIntensity * blurDistFactor;
            float chromaMag = uChroma * uIntensity * blurDistFactor;

            vec4 blurredCol = vec4(0.0);
            if (blurMag <= 0.0001 && chromaMag <= 0.0001) {
                blurredCol = texture2D(tDiffuse, vUv);
            } else {
                const int SAMPLES = 6;
                // 6-tap inward smear creates high-speed forward rush sensation
                for (int i = 0; i < SAMPLES; i++) {
                    float stepFrac = float(i) / float(SAMPLES - 1);
                    vec2 sampleOffset = dir * (blurMag * (stepFrac - 0.20));
                    vec2 sampleUv = clamp(vUv - sampleOffset, 0.0, 1.0);

                    if (chromaMag > 0.0001) {
                        vec2 cOffset = dir * (chromaMag * (stepFrac - 0.20));
                        float rSample = texture2D(tDiffuse, clamp(sampleUv - cOffset, 0.0, 1.0)).r;
                        float gSample = texture2D(tDiffuse, sampleUv).g;
                        float bSample = texture2D(tDiffuse, clamp(sampleUv + cOffset, 0.0, 1.0)).b;
                        blurredCol += vec4(rSample, gSample, bSample, 1.0);
                    } else {
                        blurredCol += texture2D(tDiffuse, sampleUv);
                    }
                }
                blurredCol /= float(SAMPLES);
            }

            // 2. Procedural Anime Speed Lines (skip atan + hash math inside inner clear radius)
            float radialMask = smoothstep(uLineFalloff, 0.85, r);
            float speedStreak = 0.0;
            if (radialMask > 0.0001) {
                // Angle around screen center normalized to [0, 1]
                float theta = atan(aspectD.y, aspectD.x);
                float normTheta = (theta + 3.14159265) / 6.2831853;

                // Angular line bucket index
                float lineIndex = floor(normTheta * uLineDensity);
                float lineRand = hash(lineIndex);

                // Stepped 36 Hz animation cadence for authentic anime line flicker
                float timeSlice = floor(uTime * 36.0);
                float timeRand = hash(lineIndex + timeSlice * 17.31);

                // Streak activation threshold (sparse anime streaks)
                float streakActive = step(0.48, timeRand);

                // Varied streak starting depths
                float streakLength = 0.32 + 0.58 * lineRand;
                float streakMask = smoothstep(streakLength, 1.0, r);

                // Sharp line profile across theta within bucket
                float fracAngle = fract(normTheta * uLineDensity);
                float lineProfile = 1.0 - abs(fracAngle - 0.5) * 2.0;
                lineProfile = smoothstep(0.45, 0.95, lineProfile);

                // Total speed line brightness
                speedStreak = streakActive * lineProfile * radialMask * streakMask * uLineAlpha * uIntensity;
            }

            // 3. Composite Speed Lines onto Blurred Base
            vec3 finalCol = blurredCol.rgb + uLineColor * speedStreak;

            // Subtle outer tunnel darkening to emphasize forward tunnel vision
            float tunnelVignette = smoothstep(0.55, 1.10, r) * (0.16 * uIntensity);
            finalCol *= (1.0 - tunnelVignette);

            gl_FragColor = vec4(finalCol, blurredCol.a);
        }
    `
};

export class SpeedLinesPass extends BaseShaderPass {
    constructor() {
        super(SpeedLinesShader);
        // Zero-cost when idle: auto-enables only when uIntensity > 0.0005 (eliminates full-screen FBO pass & swap when not sprinting)
        this.enabled = false;
        this.active = false;
    }

    /** Follow resolved travel speed so tapping sprint against a wall stays clear. */
    updateMovement(delta, player) {
        const body = player?.body?.physics;
        const sprinting = body?.isSprinting || player?.sprintAbility?.isActuallySprinting;
        let target = 0;
        if (sprinting && body) {
            const speed = Math.hypot(body.velocity.x, body.velocity.z);
            const walk = body.options.walkSpeed;
            const range = Math.max(0.01, body.options.sprintSpeed - walk);
            target = Math.min(1, Math.max(0, (speed - walk) / range));
            if (body.activeSlideFactor > 0) target *= 1.25;
        } else if (sprinting) {
            target = 1;
        }

        const current = this.getIntensity();
        if (!target && !current) return;
        const dt = Math.max(0, Math.min(0.1, delta ?? 0.016));
        // The boot and ground need to read clearly as soon as braking
        // takes hold. Keep the longer wind trail during a jump.
        const rate = target > current ? 14 : body?.grounded ? 20 : 8.5;
        const next = current + (target - current) * (1 - Math.exp(-rate * dt));
        // Drop the full-screen pass once the remaining smear is subpixel.
        this.setIntensity(!target && next < 0.005 ? 0 : next);
        if (this.enabled) this.setTime(this.uniforms.uTime.value + dt);
    }

    setIntensity(val) {
        const clamped = Math.max(0.0, val || 0.0);
        if (this.uniforms['uIntensity']) {
            this.uniforms['uIntensity'].value = clamped;
        }
        const isActive = clamped > 0.0005;
        this.enabled = isActive;
        this.active = isActive;
    }

    getIntensity() {
        return this.uniforms['uIntensity'] ? this.uniforms['uIntensity'].value : 0.0;
    }

    setTime(val) {
        if (this.uniforms['uTime']) {
            this.uniforms['uTime'].value = val;
        }
    }

    setAspect(aspect) {
        if (this.uniforms['uAspect']) {
            this.uniforms['uAspect'].value = aspect;
        }
    }

    setSize(width, height) {
        if (height > 0) {
            this.setAspect(width / height);
        }
    }

    setBlurStrength(val) {
        if (this.uniforms['uBlurStrength']) {
            this.uniforms['uBlurStrength'].value = val;
        }
    }

    setLineDensity(val) {
        if (this.uniforms['uLineDensity']) {
            this.uniforms['uLineDensity'].value = val;
        }
    }

    setLineFalloff(val) {
        if (this.uniforms['uLineFalloff']) {
            this.uniforms['uLineFalloff'].value = val;
        }
    }

    setLineAlpha(val) {
        if (this.uniforms['uLineAlpha']) {
            this.uniforms['uLineAlpha'].value = val;
        }
    }

    dispose() {
        if (this.material) {
            this.material.dispose();
        }
        if (this.fsQuad) {
            this.fsQuad.dispose();
        }
    }
}
