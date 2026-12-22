import * as THREE from 'three';
import { applyShadowShaderTier, attachShadowUniforms } from './ShadowShader.js';

/**
 * ShadowQuality.js
 * ---------------------------------------------------------------------------
 * Hardware-clamped Shadow Quality presets & live zero-leak shadow-map manager
 * for Project A.G.Y.
 *
 * Optimization highlights:
 *   1. Proper Shadow Map Disposal: Resizing shadow maps explicitly disposes
 *      previous WebGLRenderTargets (light.shadow.map / mapPass) so switching
 *      resolutions live never leaks GPU VRAM.
 *   2. Minimal Shader Recompiles: Only marks scene materials needsUpdate when
 *      shadowMap.enabled (OFF <-> ON) or shadowMap.type (PCF <-> PCFSoft)
 *      actually changes; switching MEDIUM <-> HIGH <-> ULTRA is zero-recompile.
 *   3. Per-Tier Frustum & Bias Calibration: Tighter frustum on LOW maximizes
 *      texel density at 512²; tighter normalBias on HIGH/ULTRA keeps character
 *      boot/hat shadows crisp with zero detachment or acne.
 */

export const SHADOW_QUALITY_TIERS = Object.freeze(['OFF', 'LOW', 'MEDIUM', 'HIGH', 'ULTRA']);

export const SHADOW_QUALITY_PRESETS = Object.freeze({
    OFF: Object.freeze({
        enabled: false,
        mapSize: 0,
        frustumHalf: 18.0,
        bias: -0.0003,
        normalBias: 0.015,
        radius: 1.0,
        filterType: THREE.PCFSoftShadowMap
    }),
    LOW: Object.freeze({
        enabled: true,
        mapSize: 512,
        frustumHalf: 14.0,
        bias: -0.0004,
        normalBias: 0.018,
        radius: 1.35,
        filterType: THREE.PCFShadowMap
    }),
    MEDIUM: Object.freeze({
        enabled: true,
        mapSize: 1024,
        frustumHalf: 18.0,
        bias: -0.00028,
        normalBias: 0.013,
        radius: 1.55,
        filterType: THREE.PCFSoftShadowMap
    }),
    HIGH: Object.freeze({
        enabled: true,
        mapSize: 2048,
        frustumHalf: 24.0,
        bias: -0.0002,
        normalBias: 0.009,
        radius: 1.35,
        filterType: THREE.PCFSoftShadowMap
    }),
    ULTRA: Object.freeze({
        enabled: true,
        mapSize: 4096,
        frustumHalf: 32.0,
        bias: -0.00015,
        normalBias: 0.006,
        radius: 1.45,
        filterType: THREE.PCFSoftShadowMap
    })
});

export const QUALITY_SHADOW_DEFAULTS = Object.freeze({
    LOW: 'LOW',
    MEDIUM: 'MEDIUM',
    HIGH: 'HIGH',
    ULTRA: 'ULTRA'
});

const _visitedMaterials = new Set();

/**
 * Normalizes any user/storage input into a canonical shadow quality tier.
 * @param {string} tier
 * @param {string} [fallback='HIGH']
 * @returns {'OFF'|'LOW'|'MEDIUM'|'HIGH'|'ULTRA'}
 */
export function normalizeShadowQuality(tier, fallback = 'HIGH') {
    if (typeof tier === 'string') {
        const up = tier.trim().toUpperCase();
        if (SHADOW_QUALITY_TIERS.includes(up)) return up;
    }
    return SHADOW_QUALITY_TIERS.includes(fallback) ? fallback : 'HIGH';
}

/**
 * Resolves effective shadow configuration clamped to GPU capabilities.maxTextureSize.
 * @param {string} requestedTier
 * @param {number} [maxTextureSize=4096]
 * @returns {{ requestedTier: string, effectiveTier: string, enabled: boolean, mapSize: number, frustumHalf: number, bias: number, normalBias: number, radius: number, filterType: number }}
 */
export function resolveShadowQualityConfig(requestedTier, maxTextureSize = 4096) {
    const req = normalizeShadowQuality(requestedTier, 'HIGH');
    const preset = SHADOW_QUALITY_PRESETS[req];
    if (!preset.enabled) {
        return {
            requestedTier: req,
            effectiveTier: 'OFF',
            enabled: false,
            mapSize: 0,
            frustumHalf: preset.frustumHalf,
            bias: preset.bias,
            normalBias: preset.normalBias,
            radius: preset.radius,
            filterType: preset.filterType
        };
    }

    const hwMax = Math.max(512, Number(maxTextureSize) || 2048);
    // Clamp to largest power-of-two <= min(preset.mapSize, hwMax)
    let effSize = preset.mapSize;
    while (effSize > hwMax && effSize > 512) {
        effSize = effSize >> 1;
    }

    let effectiveTier = req;
    if (effSize < preset.mapSize) {
        if (effSize >= 2048) effectiveTier = 'HIGH';
        else if (effSize >= 1024) effectiveTier = 'MEDIUM';
        else effectiveTier = 'LOW';
    }

    // The frustum, bias and filter must match the actual texel density.
    return { ...SHADOW_QUALITY_PRESETS[effectiveTier], requestedTier: req, effectiveTier };
}

/** Warm the sun and cool the sky fill without extra lights or a screen pass.
 *  Always restore the original unshadowed grade exactly on OFF. */
export function applySunLighting(sun, sky, enabled) {
    sun.color.setHex(enabled ? 0xffe5bf : 0xffe7c7);
    sun.intensity = enabled ? 1.46 : 1.18;
    sky.color.setHex(enabled ? 0x9bbdef : 0x9cb9dc);
    sky.groundColor.setHex(enabled ? 0x695144 : 0x73563f);
    sky.intensity = enabled ? 0.55 : 0.62;
}

/**
 * Applies shadow quality configuration live to renderer, directional sun light, and scene materials.
 * Properly disposes stale shadow render targets and only triggers material recompiles when
 * shadow enablement or filter type actually changes.
 *
 * @param {{ renderer?: THREE.WebGLRenderer, directionalLight?: THREE.DirectionalLight, scene?: THREE.Scene, tier: string, maxTextureSize?: number }} opts
 * @returns {{ requestedTier: string, effectiveTier: string, enabled: boolean, mapSize: number, disposedMap: boolean, recompiledMaterials: number }}
 */
export function applyShadowQuality({ renderer = null, directionalLight = null, scene = null, tier = 'HIGH', maxTextureSize = null } = {}) {
    const hwMax = maxTextureSize !== null
        ? maxTextureSize
        : (renderer?.capabilities?.maxTextureSize || 4096);
    const cfg = resolveShadowQualityConfig(tier, hwMax);
    applyShadowShaderTier(cfg.effectiveTier);

    let disposedMap = false;
    let needsMaterialRefresh = false;

    if (renderer && renderer.shadowMap) {
        const prevEnabled = Boolean(renderer.shadowMap.enabled);
        const prevType = renderer.shadowMap.type;

        if (prevEnabled !== cfg.enabled) {
            renderer.shadowMap.enabled = cfg.enabled;
            needsMaterialRefresh = true;
        }
        if (cfg.enabled && prevType !== cfg.filterType) {
            renderer.shadowMap.type = cfg.filterType;
            needsMaterialRefresh = true;
        }
        renderer.shadowMap.needsUpdate = true;
    }

    if (directionalLight && directionalLight.shadow) {
        const sh = directionalLight.shadow;
        directionalLight.castShadow = cfg.enabled;

        if (!cfg.enabled) {
            if (sh.map) {
                sh.map.dispose();
                sh.map = null;
                disposedMap = true;
            }
            if (sh.mapPass) {
                sh.mapPass.dispose();
                sh.mapPass = null;
            }
        } else {
            const sizeChanged = (sh.mapSize.width !== cfg.mapSize || sh.mapSize.height !== cfg.mapSize);
            if (sizeChanged) {
                sh.mapSize.set(cfg.mapSize, cfg.mapSize);
                if (sh.map) {
                    sh.map.dispose();
                    sh.map = null;
                    disposedMap = true;
                }
                if (sh.mapPass) {
                    sh.mapPass.dispose();
                    sh.mapPass = null;
                }
            }

            sh.bias = cfg.bias;
            sh.normalBias = cfg.normalBias;
            sh.radius = cfg.radius;

            const sc = sh.camera;
            if (sc) {
                const d = cfg.frustumHalf;
                if (sc.left !== -d || sc.right !== d || sc.top !== d || sc.bottom !== -d) {
                    sc.left = -d;
                    sc.right = d;
                    sc.top = d;
                    sc.bottom = -d;
                    sc.updateProjectionMatrix();
                }
            }
            sh.needsUpdate = true;
        }
    }

    let recompiledMaterials = 0;
    if (needsMaterialRefresh && scene && typeof scene.traverse === 'function') {
        _visitedMaterials.clear();
        try {
            scene.traverse((obj) => {
                const mat = obj && obj.material;
                if (!mat) return;
                if (Array.isArray(mat)) {
                    for (let i = 0; i < mat.length; i++) {
                        const sub = mat[i];
                        if (sub && !_visitedMaterials.has(sub)) {
                            _visitedMaterials.add(sub);
                            if (cfg.enabled) attachShadowUniforms(sub);
                            sub.needsUpdate = true;
                            recompiledMaterials++;
                        }
                    }
                } else if (!_visitedMaterials.has(mat)) {
                    _visitedMaterials.add(mat);
                    if (cfg.enabled) attachShadowUniforms(mat);
                    mat.needsUpdate = true;
                    recompiledMaterials++;
                }
            });
        } finally {
            _visitedMaterials.clear();
        }
    }

    return {
        requestedTier: cfg.requestedTier,
        effectiveTier: cfg.effectiveTier,
        enabled: cfg.enabled,
        mapSize: cfg.mapSize,
        disposedMap,
        recompiledMaterials
    };
}
