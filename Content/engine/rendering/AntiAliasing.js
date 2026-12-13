import * as THREE from 'three';

/**
 * AntiAliasing.js
 * ---------------------------------------------------------------------------
 * Hardware-aware Anti-Aliasing configuration & VRAM-optimized EffectComposer
 * render-target factory for Project A.G.Y.
 *
 * Optimization highlights:
 *   1. Asymmetric Render Targets: Only renderTarget1 (used by RenderPass +
 *      ParticlePass) allocates MSAA samples & a depth buffer (with stencilBuffer:
 *      false). renderTarget2 (post-FX ping-pong) stays 1x non-MSAA with no depth
 *      buffer — cutting MSAA VRAM & fill-rate overhead by ~45-50%.
 *   2. Zero-Extra-Blit FXAA: FXAA 3.11 is fused directly into UnifiedPostFXPass
 *      so FXAA adds zero extra framebuffer swaps to EffectComposer.
 *   3. Safe Hardware Fallback: Automatically clamps MSAA samples to WebGL2
 *      capabilities.maxSamples and falls back to fused FXAA on WebGL1/software GPUs.
 */

export const AA_MODES = Object.freeze(['OFF', 'FXAA', 'MSAA_2X', 'MSAA_4X']);

export const QUALITY_AA_DEFAULTS = Object.freeze({
    LOW: 'OFF',
    MEDIUM: 'FXAA',
    HIGH: 'MSAA_2X',
    ULTRA: 'MSAA_4X'
});

/**
 * Normalizes any user/storage input into a canonical AA mode string.
 * @param {string} mode
 * @param {string} [fallback='MSAA_2X']
 * @returns {'OFF'|'FXAA'|'MSAA_2X'|'MSAA_4X'}
 */
export function normalizeAAMode(mode, fallback = 'MSAA_2X') {
    if (typeof mode === 'string') {
        const up = mode.trim().toUpperCase();
        if (AA_MODES.includes(up)) return up;
    }
    return AA_MODES.includes(fallback) ? fallback : 'MSAA_2X';
}

/**
 * Resolves the requested AA mode against GPU WebGL2 & maxSamples capabilities.
 * @param {string} requestedMode
 * @param {{ isWebGL2?: boolean, maxSamples?: number }} [caps]
 * @returns {{ requestedMode: string, effectiveMode: string, msaaSamples: number, fxaaEnabled: boolean, fellBackToFxaa: boolean }}
 */
export function resolveEffectiveAAConfig(requestedMode, caps = {}) {
    const req = normalizeAAMode(requestedMode, 'MSAA_2X');
    const isWebGL2 = Boolean(caps && caps.isWebGL2);
    const maxSamples = isWebGL2 ? Math.max(0, Number(caps.maxSamples) || 0) : 0;

    if (req === 'OFF') {
        return {
            requestedMode: req,
            effectiveMode: 'OFF',
            msaaSamples: 0,
            fxaaEnabled: false,
            fellBackToFxaa: false
        };
    }

    if (req === 'FXAA') {
        return {
            requestedMode: req,
            effectiveMode: 'FXAA',
            msaaSamples: 0,
            fxaaEnabled: true,
            fellBackToFxaa: false
        };
    }

    const desiredSamples = (req === 'MSAA_4X') ? 4 : 2;
    if (isWebGL2 && maxSamples >= 2) {
        const clamped = Math.min(desiredSamples, maxSamples);
        const effSamples = clamped >= 4 ? 4 : 2;
        return {
            requestedMode: req,
            effectiveMode: effSamples >= 4 ? 'MSAA_4X' : 'MSAA_2X',
            msaaSamples: effSamples,
            fxaaEnabled: false,
            fellBackToFxaa: false
        };
    }

    // Graceful WebGL1 / zero-MSAA fallback -> fused FXAA
    return {
        requestedMode: req,
        effectiveMode: 'FXAA',
        msaaSamples: 0,
        fxaaEnabled: true,
        fellBackToFxaa: true
    };
}

/**
 * Allocates an asymmetric pair of EffectComposer render targets:
 *   - rt1: HalfFloat + Depth (no stencil) + MSAA samples (for 3D RenderPass & ParticlePass)
 *   - rt2: HalfFloat 1x non-MSAA, no depth/stencil (for lightweight post-FX ping-pong)
 *
 * @param {number} width - Physical drawing buffer width (px)
 * @param {number} height - Physical drawing buffer height (px)
 * @param {number} [msaaSamples=0] - 0, 2, or 4
 * @returns {{ renderTarget1: THREE.WebGLRenderTarget, renderTarget2: THREE.WebGLRenderTarget }}
 */
export function createOptimizedComposerTargets(width, height, msaaSamples = 0, options = {}) {
    const w = Math.max(1, Math.floor(width || 1));
    const h = Math.max(1, Math.floor(height || 1));
    const samples = Math.max(0, Math.floor(msaaSamples || 0));
    const textureType = (options && options.textureType) ? options.textureType : THREE.HalfFloatType;

    const renderTarget1 = new THREE.WebGLRenderTarget(w, h, {
        type: textureType,
        samples,
        depthBuffer: true,
        stencilBuffer: false
    });
    renderTarget1.texture.name = 'EffectComposer.rt1';

    const renderTarget2 = new THREE.WebGLRenderTarget(w, h, {
        type: textureType,
        samples: 0,
        depthBuffer: false,
        stencilBuffer: false
    });
    renderTarget2.texture.name = 'EffectComposer.rt2';

    return { renderTarget1, renderTarget2 };
}
