import * as THREE from 'three';

/**
 * ContactShadow.js
 * ---------------------------------------------------------------------------
 * Ultra-lightweight Zero-GC height-fading contact / blob shadow decal system.
 *
 * Key benefits:
 *   - Grounded silhouettes even when `shadowQuality === 'OFF'` (zero shadow pass!)
 *   - Stacks subtly as ambient boot occlusion when directional shadows are ON
 *   - Single shared radial DataTexture + single shared PlaneGeometry across all entities
 *   - Tilts smoothly to match terrain slope normal with polygonOffset (zero z-fighting)
 *   - Scales slightly outward & fades quadratically with height above ground
 */

const _WORLD_UP = new THREE.Vector3(0, 1, 0);
const _tmpNormal = new THREE.Vector3(0, 1, 0);
const _tmpQuat = new THREE.Quaternion();

const BASE_COLOR = 0x0c1322; // Cool dark slate-indigo matching golden-hour sky bounce
const SUN_OFF_MAX_OPACITY = 0.50;
const SUN_ON_MAX_OPACITY = 0.25;
const GROUND_LIFT_OFFSET = 0.045;
const DEFAULT_MAX_HEIGHT = 7.0;

/**
 * Builds a smooth 64x64 RGBA radial falloff DataTexture (works in browser AND headless Node).
 * Avoids hard circular rims with a dense soft core + smooth cubic outer tail.
 */
function createRadialShadowTexture(size = 64) {
    const data = new Uint8Array(size * size * 4);
    const half = (size - 1) * 0.5;
    let idx = 0;

    for (let y = 0; y < size; y++) {
        const ny = (y - half) / half;
        for (let x = 0; x < size; x++) {
            const nx = (x - half) / half;
            const r = Math.min(1.0, Math.sqrt(nx * nx + ny * ny));
            // Dense soft inner core + smooth cubic decay to exactly 0 at rim
            const inv = 1.0 - r;
            const core = inv * inv * inv;
            const soft = inv * inv * 0.45;
            const alpha = Math.max(0.0, Math.min(1.0, core * 0.72 + soft * 0.28));
            data[idx++] = 255;
            data[idx++] = 255;
            data[idx++] = 255;
            data[idx++] = Math.round(alpha * 255);
        }
    }

    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

export class ContactShadowSystem {
    /**
     * @param {THREE.Scene} scene
     */
    constructor(scene) {
        this.scene = scene || null;
        this.texture = createRadialShadowTexture(64);
        this.geometry = new THREE.PlaneGeometry(2, 2);
        this.geometry.rotateX(-Math.PI / 2);

        this._entries = new Map();
        this._disposed = false;
    }

    /**
     * Ensures a reusable contact shadow decal exists for `key`.
     * @param {string|object} key
     * @param {{ radius?: number, maxHeight?: number }} [opts]
     */
    ensure(key, opts = {}) {
        if (this._disposed || !this.scene || !key) return null;
        let entry = this._entries.get(key);
        if (entry) return entry;

        const mat = new THREE.MeshBasicMaterial({
            color: BASE_COLOR,
            map: this.texture,
            transparent: true,
            opacity: SUN_OFF_MAX_OPACITY,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2
        });

        const mesh = new THREE.Mesh(this.geometry, mat);
        mesh.name = typeof key === 'string' ? `ContactShadow_${key}` : 'ContactShadow';
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        mesh.renderOrder = -1;
        mesh.visible = false;
        this.scene.add(mesh);

        entry = {
            mesh,
            material: mat,
            baseRadius: opts.radius ?? 1.85,
            maxHeight: opts.maxHeight ?? DEFAULT_MAX_HEIGHT
        };
        this._entries.set(key, entry);
        return entry;
    }

    /**
     * Updates one contact shadow entry in-place with Zero-GC allocations.
     * @param {string|object} key
     * @param {number} x - Entity world X
     * @param {number} feetY - Entity feet/bottom world Y
     * @param {number} z - Entity world Z
     * @param {number} groundY - Terrain surface height directly beneath entity
     * @param {THREE.Vector3|null} normal - Terrain normal (defaults to world up)
     * @param {boolean} sunShadowsEnabled - Lowers opacity when real sun shadow is active
     * @param {boolean} [visible=true] - Explicit visibility toggle (e.g. dead/culled)
     * @param {number} [baseRadius] - Optional dynamic radius override (e.g. crouch/ragdoll/golem)
     */
    updateEntry(key, x, feetY, z, groundY, normal, sunShadowsEnabled, visible = true, baseRadius = undefined) {
        if (this._disposed) return;
        const entry = this.ensure(key, baseRadius !== undefined ? { radius: baseRadius } : undefined);
        if (!entry) return;

        if (!visible) {
            entry.mesh.visible = false;
            return;
        }

        const heightAboveGround = Math.max(0.0, feetY - groundY);
        const maxH = entry.maxHeight;
        if (heightAboveGround >= maxH) {
            entry.mesh.visible = false;
            return;
        }

        const heightFrac = heightAboveGround / maxH;
        const inv = 1.0 - heightFrac;
        const peakOpacity = sunShadowsEnabled ? SUN_ON_MAX_OPACITY : SUN_OFF_MAX_OPACITY;
        const opacity = peakOpacity * inv * inv;

        if (opacity <= 0.01) {
            entry.mesh.visible = false;
            return;
        }

        const rBase = baseRadius !== undefined ? baseRadius : entry.baseRadius;
        const radius = rBase * (1.0 + heightFrac * 0.55);

        entry.mesh.visible = true;
        entry.mesh.position.set(x, groundY + GROUND_LIFT_OFFSET, z);
        entry.mesh.scale.set(radius, 1.0, radius);
        entry.material.opacity = opacity;

        if (normal && normal.y > 0.15) {
            _tmpNormal.set(normal.x, normal.y, normal.z).normalize();
            _tmpQuat.setFromUnitVectors(_WORLD_UP, _tmpNormal);
            entry.mesh.quaternion.copy(_tmpQuat);
        } else {
            entry.mesh.quaternion.identity();
        }
    }

    /**
     * Hides a single contact shadow without disposing it.
     * @param {string|object} key
     */
    hide(key) {
        const entry = this._entries.get(key);
        if (entry) entry.mesh.visible = false;
    }

    /**
     * Removes and disposes a single contact shadow entry (e.g. when opponent leaves or mob despawns).
     * @param {string|object} key
     */
    remove(key) {
        const entry = this._entries.get(key);
        if (!entry) return;
        if (this.scene) this.scene.remove(entry.mesh);
        entry.material.dispose();
        this._entries.delete(key);
    }

    /**
     * Hides any mob entries no longer present in `activeSet`.
     * @param {Set<object>} activeSet
     */
    pruneExcept(activeSet) {
        for (const [key, entry] of this._entries) {
            if (typeof key === 'object' && !activeSet.has(key)) {
                if (this.scene) this.scene.remove(entry.mesh);
                entry.material.dispose();
                this._entries.delete(key);
            }
        }
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        for (const [, entry] of this._entries) {
            if (this.scene) this.scene.remove(entry.mesh);
            entry.material.dispose();
        }
        this._entries.clear();
        if (this.geometry) {
            this.geometry.dispose();
            this.geometry = null;
        }
        if (this.texture) {
            this.texture.dispose();
            this.texture = null;
        }
        this.scene = null;
    }
}
