/**
 * SwordTrailMaterial.js
 * -----------------------------------------------------------------------------
 * Owns the trail's ShaderMaterials. Exactly TWO materials exist for the whole
 * system (primary ribbon + optional ghost layer), created once and shared by
 * every pooled trail instance — per-trail differences travel as vertex
 * attributes, never as per-instance materials.
 *
 * Quality tiers swap shader #defines on the SAME material objects; three.js
 * recompiles the program once per change, and never during combat.
 *
 * Shader sources are loaded from the adjacent shaders/ directory (canonical),
 * or can be supplied directly (bundlers that inline GLSL, unit tests, ...).
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import * as THREE from 'three';

const EMBEDDED_VERT_SHADER = `
uniform float uTime;
uniform float uLifetime;
uniform float uLifetimeGain;
uniform float uMinSpeed;
uniform float uFullSpeed;
uniform float uMinAngSpeed;
uniform float uFullAngSpeed;
uniform float uBaseWidth;
uniform float uSpeedWidth;
uniform float uAttackWidth;
uniform float uMaxWidth;
uniform float uWidthMultiplier;
uniform float uPowerWidth;
uniform float uTaperPower;
uniform float uCurvWidth;
uniform float uGhostWidthScale;
uniform float uAttackEnvRise;
uniform float uAttackEnvPeak;
uniform float uAttackEnvFall;

attribute vec3 aRoot;
attribute vec3 aTip;
attribute vec3 aNormal;
attribute float aSide;
attribute float aBirth;
attribute float aSpeed;
attribute float aOmega;
attribute float aIntensity;
attribute float aCurvature;
attribute float aProgress;
attribute float aU;
attribute float aPower;
attribute float aSeed;

varying float vU;
varying float vSide;
varying float vLife;
varying float vNS;
varying float vIntensity;
varying float vCurvature;
varying float vProgress;
varying float vPower;
varying float vSeed;
varying vec3  vNormalW;
varying vec3  vWorldPos;

void main() {
    float nsSpeed = smoothstep(uMinSpeed, uFullSpeed, aSpeed);
    float nsOmega = smoothstep(uMinAngSpeed, uFullAngSpeed, aOmega);
    float ns = max(nsSpeed, nsOmega);

    float age = max(0.0, uTime - aBirth);
    float effLife = max(uLifetime * (1.0 + uLifetimeGain * ns), 1e-4);
    float lifeT = clamp(age / effLife, 0.0, 1.0);

    float atkEnv = smoothstep(uAttackEnvRise, uAttackEnvPeak, aProgress)
                 * (1.0 - smoothstep(uAttackEnvFall, 1.0, aProgress));

    float span = uBaseWidth + uSpeedWidth * ns + uAttackWidth * atkEnv;
    span *= uWidthMultiplier * (1.0 + uPowerWidth * aPower);
    span *= 1.0 + uCurvWidth * min(aCurvature, 1.0);

    #ifdef GHOST
        span *= uGhostWidthScale;
    #endif

    float taper = 1.0 - pow(lifeT, uTaperPower);
    span = clamp(span, 0.0, uMaxWidth) * max(taper, 0.0);

    vec3 pos = mix(aTip, aRoot, aSide * span);

    vU = aU;
    vSide = aSide;
    vLife = lifeT;
    vNS = ns;
    vIntensity = aIntensity;
    vCurvature = aCurvature;
    vProgress = aProgress;
    vPower = aPower;
    vSeed = aSeed;
    vNormalW = aNormal;
    vWorldPos = pos;

    gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}
`;

const EMBEDDED_FRAG_SHADER = `
precision highp float;

uniform float uTime;
uniform vec3  uCoreColor;
uniform vec3  uBodyColor;
uniform vec3  uGlowColor;

uniform float uOpacity;
uniform float uCoreWidth;
uniform float uCoreBoost;
uniform float uBodyFalloff;
uniform float uEdgeSoftness;
uniform float uFadePower;
uniform float uHeadBoost;
uniform float uViewFacing;
uniform float uNoiseScale;
uniform float uNoiseStrength;
uniform float uStreakSpeed;
uniform float uStreakIntensity;
uniform float uCurvatureStrength;
uniform float uHaloStrength;
uniform float uTipBias;
uniform float uGhostIntensity;

varying float vU;
varying float vSide;
varying float vLife;
varying float vNS;
varying float vIntensity;
varying float vCurvature;
varying float vProgress;
varying float vPower;
varying float vSeed;
varying vec3  vNormalW;
varying vec3  vWorldPos;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
    float vb = mix(vSide, sqrt(vSide), uTipBias);
    float cv = abs(vb * 2.0 - 1.0);

    float fade = pow(1.0 - vLife, uFadePower);
    fade *= 1.0 + uHeadBoost * pow(1.0 - vLife, 3.0);

    vec3 V = normalize(cameraPosition - vWorldPos);
    float facing = abs(dot(normalize(vNormalW), V));
    float viewTerm = mix(1.0, 0.42 + 0.58 * facing, uViewFacing);

    float energy = vIntensity * fade * viewTerm * uOpacity;

    #ifdef GHOST
        energy *= uGhostIntensity;
    #endif

    float edge = 1.0 - smoothstep(1.0 - uEdgeSoftness, 1.0, cv);
    float body = pow(max(0.0, 1.0 - cv), uBodyFalloff);

    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        float cw = max(uCoreWidth * mix(1.18, 0.78, vNS), 1e-3);
        #ifdef GHOST
            float core = 0.0;
        #else
            float core = exp(-(cv * cv) / (cw * cw));
        #endif
    #else
        float core = 0.0;
    #endif

    #if defined(TIER_2) || defined(TIER_3)
        float halo = pow(max(0.0, 1.0 - cv), uBodyFalloff * 0.45) * uHaloStrength;
    #else
        float halo = 0.0;
    #endif

    float streaks = 1.0;
    float bands = 0.0;
    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        float flow = vU * uNoiseScale + uTime * uStreakSpeed + vSeed * 19.19;
        float nMed = vnoise(vec2(flow, vb * 4.2 + vSeed * 1.37));
        float nLarge = vnoise(vec2(flow * 0.33, vb * 1.7 + vSeed * 0.61));
        streaks = 1.0 + uNoiseStrength * (nLarge * 2.0 - 1.0) * (0.55 + 0.45 * cv);
        bands = pow(max(nMed, 0.0), 2.2) * uStreakIntensity * (0.5 + 0.5 * cv);
        #ifdef TIER_3
            float nFine = vnoise(vec2(flow * 3.7, vb * 8.0 + vSeed * 2.13));
            streaks *= 1.0 + 0.45 * uNoiseStrength * (nFine * 2.0 - 1.0) * (0.4 + 0.6 * cv);
            bands *= 0.75 + 0.5 * nFine;
        #endif
        streaks = clamp(streaks, 0.35, 1.8);
    #endif

    float curv = min(vCurvature, 1.5);
    float curvBoost = 1.0 + uCurvatureStrength * curv;
    float curvEdge = 1.0 + uCurvatureStrength * curv * 0.6;

    float powerGain = 0.65 + 0.55 * vPower;

    vec3 col =
        uBodyColor * (body * edge * curvBoost)
      + uGlowColor * (halo * edge * curvEdge)
      + uBodyColor * (bands * edge * curvEdge * 0.6);

    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        #ifndef GHOST
            col += uCoreColor * (core * uCoreBoost * powerGain);
        #endif
    #endif

    // A fine second reflection follows the faster outer edge. It tapers
    // into the main seam as the tip decelerates.
    #ifndef GHOST
        float seam = abs(vSide - (.14 + .17*vLife));
        float rim = (1.0-smoothstep(.004,.019+min(.06,fwidth(vSide)),seam))*vNS;
        col += uCoreColor * rim * 1.13;
        core += rim * .69;
    #endif
    col *= energy * streaks * powerGain;

    float alpha = clamp((body * edge * curvBoost + core + halo * 0.7) * energy, 0.0, 1.0);

    gl_FragColor = vec4(col, alpha);
}
`;

/** Cached fetch of the .glsl files (module-level, so pool rebuilds never refetch). */
const shaderCache = { vert: null, frag: null };

export class SwordTrailMaterial {
    /**
     * @param {object} opts
     * @param {object} opts.config        resolved SwordTrailConfig
     * @param {string} [opts.vertSource]  GLSL source (skips fetch)
     * @param {string} [opts.fragSource]  GLSL source (skips fetch)
     */
    constructor({ config, vertSource, fragSource }) {
        this.config = config;
        this.vertSource = vertSource ?? shaderCache.vert;
        this.fragSource = fragSource ?? shaderCache.frag;
        if (!this.vertSource || !this.fragSource) {
            throw new Error(
                '[SwordTrailMaterial] missing shader sources — call SwordTrailMaterial.loadShaders() ' +
                'first or pass vertSource/fragSource (see INTEGRATION.md for bundler setups).'
            );
        }
        shaderCache.vert = this.vertSource;
        shaderCache.frag = this.fragSource;

        this.tierIndex = 0;
        this.primary = null;
        this.ghost = null;
        this._buildMaterials();
    }

    /**
     * Fetch the GLSL files. Resolves relative to this module so the folder can
     * live anywhere in a served project. Call once before constructing.
     */
    static async loadShaders() {
        if (shaderCache.vert && shaderCache.frag) return { ...shaderCache };
        try {
            const base = new URL('./shaders/', import.meta.url);
            const [vert, frag] = await Promise.all([
                fetch(new URL('swordTrail.vert.glsl', base)).then(r => {
                    if (!r.ok) throw new Error(`trail vertex shader HTTP ${r.status}`);
                    return r.text();
                }),
                fetch(new URL('swordTrail.frag.glsl?v=2026123102', base)).then(r => {
                    if (!r.ok) throw new Error(`trail fragment shader HTTP ${r.status}`);
                    return r.text();
                }),
            ]);
            shaderCache.vert = vert;
            shaderCache.frag = frag;
            return { vert, frag };
        } catch (err) {
            console.warn('[SwordTrailMaterial] Static shader fetch failed, using embedded fallback:', err?.message || err);
            shaderCache.vert = EMBEDDED_VERT_SHADER;
            shaderCache.frag = EMBEDDED_FRAG_SHADER;
            return { vert: EMBEDDED_VERT_SHADER, frag: EMBEDDED_FRAG_SHADER };
        }
    }

    /** Static copy of cached sources (useful for tests / inspection). */
    static get cachedSources() {
        return { ...shaderCache };
    }

    // -------------------------------------------------------------------------
    // construction
    // -------------------------------------------------------------------------

    _tierDefines(tierIndex) {
        const defines = {};
        if (tierIndex >= 3) defines.TIER_3 = true;
        else if (tierIndex === 2) defines.TIER_2 = true;
        else if (tierIndex === 1) defines.TIER_1 = true;
        return defines;
    }

    _makeMaterial(isGhost) {
        const cfg = this.config;
        const mat = new THREE.ShaderMaterial({
            name: isGhost ? 'SwordTrailGhost' : 'SwordTrail',
            defines: this._tierDefines(this.tierIndex),
            uniforms: this._makeUniforms(isGhost),
            vertexShader: this.vertSource,
            fragmentShader: this.fragSource,
            transparent: true,
            // Energy effect: never write depth (the world must stay visible
            // through the trail), but keep depth TESTING so the trail is
            // correctly occluded by geometry — no giant glow through walls.
            depthWrite: false,
            depthTest: true,
            blending: THREE.AdditiveBlending,
            // The swept blade sheet is seen from both sides during a swing.
            side: THREE.DoubleSide,
            forceSinglePass: true,
            toneMapped: true,
        });
        if (isGhost) {
            mat.defines.GHOST = true;
        }
        return mat;
    }

    _makeUniforms(isGhost) {
        const cfg = this.config;
        return {
            uTime: { value: 0 },
            uLifetime: { value: cfg.lifetime },
            uLifetimeGain: { value: cfg.lifetimeSpeedGain },

            uMinSpeed: { value: cfg.minSpeed },
            uFullSpeed: { value: cfg.fullSpeed },
            uMinAngSpeed: { value: cfg.minAngularSpeed },
            uFullAngSpeed: { value: cfg.fullAngularSpeed },

            uBaseWidth: { value: cfg.baseWidth },
            uSpeedWidth: { value: cfg.speedWidth },
            uAttackWidth: { value: cfg.attackWidth },
            uMaxWidth: { value: cfg.maxWidth },
            uWidthMultiplier: { value: cfg.widthMultiplier },
            uPowerWidth: { value: cfg.powerWidth },
            uTaperPower: { value: cfg.taperPower },
            uCurvWidth: { value: cfg.curvWidth },
            uGhostWidthScale: { value: cfg.ghostWidthScale },

            uAttackEnvRise: { value: cfg.attackEnvRise },
            uAttackEnvPeak: { value: cfg.attackEnvPeak },
            uAttackEnvFall: { value: cfg.attackEnvFall },

            uCoreColor: { value: new THREE.Color(cfg.coreColor) },
            uBodyColor: { value: new THREE.Color(cfg.bodyColor) },
            uGlowColor: { value: new THREE.Color(cfg.glowColor) },

            uOpacity: { value: cfg.intensity },
            uCoreWidth: { value: cfg.coreWidth },
            uCoreBoost: { value: cfg.coreBoost },
            uBodyFalloff: { value: cfg.bodyFalloff },
            uEdgeSoftness: { value: isGhost ? Math.min(1, cfg.edgeSoftness * 1.35) : cfg.edgeSoftness },
            uFadePower: { value: cfg.fadePower },
            uHeadBoost: { value: cfg.headBoost },
            uViewFacing: { value: cfg.viewFacing },
            uNoiseScale: { value: cfg.noiseScale },
            uNoiseStrength: { value: isGhost ? cfg.noiseStrength * 1.3 : cfg.noiseStrength },
            uStreakSpeed: { value: isGhost ? cfg.streakSpeed * 0.6 : cfg.streakSpeed },
            uStreakIntensity: { value: cfg.streakIntensity },
            uCurvatureStrength: { value: cfg.curvatureStrength },
            uHaloStrength: { value: cfg.haloStrength },
            uTipBias: { value: 0.35 },
            uGhostIntensity: { value: cfg.ghostIntensity },
        };
    }

    _buildMaterials() {
        this.dispose();
        this.primary = this._makeMaterial(false);
        this.ghost = this._makeMaterial(true);
        // Ghost renders just below the primary sheet.
        this.primary.renderOrder = 5;
        this.ghost.renderOrder = 4;
        this.applyConfig(this.config);
    }

    // -------------------------------------------------------------------------
    // runtime updates
    // -------------------------------------------------------------------------

    /** Push config values into uniform objects (no allocation, no recompile). */
    applyConfig(cfg) {
        this.config = cfg;
        for (const mat of [this.primary, this.ghost]) {
            if (!mat) continue;
            const u = mat.uniforms;
            const ghost = mat === this.ghost;
            u.uLifetime.value = cfg.lifetime;
            u.uLifetimeGain.value = cfg.lifetimeSpeedGain;
            u.uMinSpeed.value = cfg.minSpeed;
            u.uFullSpeed.value = cfg.fullSpeed;
            u.uMinAngSpeed.value = cfg.minAngularSpeed;
            u.uFullAngSpeed.value = cfg.fullAngularSpeed;
            u.uBaseWidth.value = cfg.baseWidth;
            u.uSpeedWidth.value = cfg.speedWidth;
            u.uAttackWidth.value = cfg.attackWidth;
            u.uMaxWidth.value = cfg.maxWidth;
            u.uWidthMultiplier.value = cfg.widthMultiplier;
            u.uPowerWidth.value = cfg.powerWidth;
            u.uTaperPower.value = cfg.taperPower;
            u.uCurvWidth.value = cfg.curvWidth;
            u.uGhostWidthScale.value = cfg.ghostWidthScale;
            u.uAttackEnvRise.value = cfg.attackEnvRise;
            u.uAttackEnvPeak.value = cfg.attackEnvPeak;
            u.uAttackEnvFall.value = cfg.attackEnvFall;
            u.uCoreColor.value.set(cfg.coreColor);
            u.uBodyColor.value.set(cfg.bodyColor);
            u.uGlowColor.value.set(cfg.glowColor);
            u.uOpacity.value = cfg.intensity;
            u.uCoreWidth.value = cfg.coreWidth;
            u.uCoreBoost.value = cfg.coreBoost;
            u.uBodyFalloff.value = cfg.bodyFalloff;
            u.uEdgeSoftness.value = ghost ? Math.min(1, cfg.edgeSoftness * 1.35) : cfg.edgeSoftness;
            u.uFadePower.value = cfg.fadePower;
            u.uHeadBoost.value = cfg.headBoost;
            u.uViewFacing.value = cfg.viewFacing;
            u.uNoiseScale.value = cfg.noiseScale;
            u.uNoiseStrength.value = ghost ? cfg.noiseStrength * 1.3 : cfg.noiseStrength;
            u.uStreakSpeed.value = ghost ? cfg.streakSpeed * 0.6 : cfg.streakSpeed;
            u.uStreakIntensity.value = cfg.streakIntensity;
            u.uCurvatureStrength.value = cfg.curvatureStrength;
            u.uHaloStrength.value = cfg.haloStrength;
            u.uGhostIntensity.value = cfg.ghostIntensity;
            // uTime is owned by the controller tick; uTipBias stays constant.
        }
    }

    /** Advance the shared time uniform (drives fading with zero CPU per trail). */
    setTime(t) {
        this.primary.uniforms.uTime.value = t;
        this.ghost.uniforms.uTime.value = t;
    }

    /** Change quality tier (recompiles programs once; never during combat). */
    setTier(tierIndex) {
        if (tierIndex === this.tierIndex) return;
        this.tierIndex = tierIndex;
        const defines = this._tierDefines(tierIndex);
        for (const mat of [this.primary, this.ghost]) {
            if (!mat) continue;
            mat.defines = { ...defines };
            if (mat === this.ghost) mat.defines.GHOST = true;
            mat.needsUpdate = true; // triggers a single program recompile
        }
    }

    /** Whether the ghost layer should exist for the current state. */
    static ghostEnabledFor(cfg, power) {
        if (cfg.secondaryTrail === 'on') return true;
        if (cfg.secondaryTrail === 'off') return false;
        // 'auto': ultra always; high tier only for powerful attacks.
        const tier = cfg.tierIndex ?? 2;
        if (tier >= 3) return true;
        return tier === 2 && power >= 0.85;
    }

    dispose() {
        if (this.primary) { this.primary.dispose(); this.primary = null; }
        if (this.ghost) { this.ghost.dispose(); this.ghost = null; }
    }
}
