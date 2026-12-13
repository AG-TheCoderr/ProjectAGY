import * as THREE from 'three';

/**
 * TextureAnisotropy.js
 * ---------------------------------------------------------------------------
 * Hardware-clamped anisotropic filtering helpers for Project A.G.Y.
 * Pure THREE.js (zero addon imports) so both VisualManager and headless tests
 * execute the exact same texture filtering pipeline.
 */

export const ANISOTROPY_LEVELS = Object.freeze([1, 2, 4, 8, 16]);

export const ANISOTROPY_TEXTURE_SLOTS = Object.freeze([
    'map',
    'normalMap',
    'roughnessMap',
    'metalnessMap',
    'aoMap',
    'emissiveMap',
    'bumpMap',
    'alphaMap',
    'specularMap'
]);

export const QUALITY_ANISOTROPY_DEFAULTS = Object.freeze({
    LOW: 1,
    MEDIUM: 4,
    HIGH: 8,
    ULTRA: 16
});

// Shared reusable visited-texture Set so shared atlases/terrain textures upload once per traversal
const _visitedTextures = new Set();

/**
 * Normalizes any numeric/string input to the nearest supported anisotropy tier (1, 2, 4, 8, 16).
 * @param {number|string} level
 * @param {number} [fallback=8]
 * @returns {number}
 */
export function normalizeAnisotropyLevel(level, fallback = 8) {
    const parsed = Number(level);
    if (!Number.isFinite(parsed)) return fallback;
    if (ANISOTROPY_LEVELS.includes(parsed)) return parsed;
    return ANISOTROPY_LEVELS.reduce(
        (best, cur) => (Math.abs(cur - parsed) < Math.abs(best - parsed) ? cur : best),
        1
    );
}

/**
 * Applies hardware-clamped anisotropic filtering to a single mipmapped 2D texture.
 * Safely skips non-mipmapped textures (skybox, UI sprites), 3D LUTs, cube maps, and render targets.
 *
 * @param {THREE.Texture|null} tex
 * @param {number} requestedLevel
 * @param {number} [maxAnisotropy=16]
 * @returns {boolean} True when texture anisotropy was changed & flagged needsUpdate
 */
export function applyTextureAnisotropy(tex, requestedLevel, maxAnisotropy = 16) {
    if (!tex || tex.isData3DTexture || tex.isCubeTexture || tex.isRenderTargetTexture) return false;
    if (tex.generateMipmaps === false) return false;
    if (tex.minFilter === THREE.LinearFilter || tex.minFilter === THREE.NearestFilter) return false;

    const hwMax = Math.max(1, Number(maxAnisotropy) || 1);
    const target = Math.max(1, Math.min(hwMax, normalizeAnisotropyLevel(requestedLevel, 1)));
    if (tex.anisotropy !== target) {
        tex.anisotropy = target;
        tex.needsUpdate = true;
        return true;
    }
    return false;
}

/**
 * Traverses a Three.js Object3D subtree and applies hardware-clamped anisotropic filtering
 * across every mipmapped material texture slot (handling both single materials and material arrays).
 *
 * @param {THREE.Object3D|null} root
 * @param {number} requestedLevel
 * @param {number} [maxAnisotropy=16]
 * @returns {number} Number of unique textures updated
 */
export function applyObjectAnisotropy(root, requestedLevel, maxAnisotropy = 16) {
    if (!root || typeof root.traverse !== 'function') return 0;
    const hwMax = Math.max(1, Number(maxAnisotropy) || 1);
    const target = Math.max(1, Math.min(hwMax, normalizeAnisotropyLevel(requestedLevel, 1)));
    let updated = 0;

    _visitedTextures.clear();
    try {
        root.traverse((obj) => {
            const mat = obj && obj.material;
            if (!mat) return;
            if (Array.isArray(mat)) {
                for (let m = 0; m < mat.length; m++) {
                    const sub = mat[m];
                    if (!sub) continue;
                    for (let s = 0; s < ANISOTROPY_TEXTURE_SLOTS.length; s++) {
                        const tex = sub[ANISOTROPY_TEXTURE_SLOTS[s]];
                        if (tex && !_visitedTextures.has(tex)) {
                            _visitedTextures.add(tex);
                            if (applyTextureAnisotropy(tex, target, hwMax)) updated++;
                        }
                    }
                }
            } else {
                for (let s = 0; s < ANISOTROPY_TEXTURE_SLOTS.length; s++) {
                    const tex = mat[ANISOTROPY_TEXTURE_SLOTS[s]];
                    if (tex && !_visitedTextures.has(tex)) {
                        _visitedTextures.add(tex);
                        if (applyTextureAnisotropy(tex, target, hwMax)) updated++;
                    }
                }
            }
        });
    } finally {
        _visitedTextures.clear();
    }
    return updated;
}
