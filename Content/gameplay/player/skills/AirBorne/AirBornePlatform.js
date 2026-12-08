import * as THREE from 'three';

const _zAxis = new THREE.Vector3(0, 0, 1);
const _tempQuat = new THREE.Quaternion();
const _tempScale = new THREE.Vector3();

/**
 * Creates the geometric meshes that make up a single psychic foothold plate.
 * Composed of an inner psychic glass hexagon disc, glowing concentric ring, and outer faceted edge.
 * @returns {THREE.Group}
 */
function createPlatformMesh() {
    const group = new THREE.Group();
    group.name = 'AirBornePsychicPlate';

    // 1. Semi-transparent psychic glass hexagon plate
    const innerGeo = new THREE.CircleGeometry(1.6, 6);
    const innerMat = new THREE.MeshBasicMaterial({
        color: 0xe1bf00, // Vibrant anime psychic gold
        transparent: true,
        opacity: 0.38,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const innerDisc = new THREE.Mesh(innerGeo, innerMat);
    group.add(innerDisc);

    // 2. Outer glowing faceted border ring
    const borderGeo = new THREE.RingGeometry(1.52, 1.66, 6);
    const borderMat = new THREE.MeshBasicMaterial({
        color: 0xfff275, // Bright yellow-gold accent border
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const border = new THREE.Mesh(borderGeo, borderMat);
    border.position.z = 0.002;
    group.add(border);

    // 3. Concentric energy rune circle
    const runeGeo = new THREE.RingGeometry(0.72, 0.82, 32);
    const runeMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b, // Warm amber-gold rune ring
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const runeCircle = new THREE.Mesh(runeGeo, runeMat);
    runeCircle.position.z = 0.003;
    group.add(runeCircle);

    // 4. Center energy diamond core
    const coreGeo = new THREE.CircleGeometry(0.28, 4);
    const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.position.z = 0.004;
    group.add(core);

    return group;
}

export class AirBornePlatformManager {
    /**
     * @param {number} [poolSize=8]
     */
    constructor(poolSize = 8) {
        this.poolSize = poolSize;
        this.pool = [];
        this.activePlates = [];

        // Pre-allocate platform mesh pool (Zero-GC)
        for (let i = 0; i < this.poolSize; i++) {
            const mesh = createPlatformMesh();
            mesh.visible = false;
            this.pool.push({
                mesh,
                active: false,
                life: 0,
                maxLife: 1.0,
                baseOpacity: 0.85,
                initialScale: 1.0
            });
        }
    }

    /**
     * Spawns an angled psychic platform at `position` whose flat surface is
     * perpendicular to `dashNormal` (surface normal points in `dashNormal` direction).
     * @param {THREE.Scene} scene
     * @param {THREE.Vector3} position
     * @param {THREE.Vector3} dashNormal - Unit vector pointing along the player's dash trajectory
     * @param {number} [duration=0.9] - Seconds before plate disperses
     * @param {number} [scale=1.0]
     * @param {string|number} [colorHex=null] - Optional hex color override
     */
    spawn(scene, position, dashNormal, duration = 0.9, scale = 1.0, colorHex = null) {
        if (!scene || !position || !dashNormal) return null;

        // Find available plate in pool
        let plate = null;
        for (let i = 0; i < this.pool.length; i++) {
            if (!this.pool[i].active) {
                plate = this.pool[i];
                break;
            }
        }

        // Steal oldest plate if pool exhausted
        if (!plate && this.activePlates.length > 0) {
            plate = this.activePlates.shift();
        }
        if (!plate) return null;

        plate.active = true;
        plate.life = duration;
        plate.maxLife = Math.max(0.05, duration);
        plate.initialScale = scale;

        // Ensure attached to scene
        if (plate.mesh.parent !== scene) {
            scene.add(plate.mesh);
        }

        if (colorHex) {
            this._setMeshColor(plate.mesh, colorHex);
        }

        // Position exactly at launch foothold
        plate.mesh.position.copy(position);

        // Align plate normal: Disc lies in XY plane (normal = +Z).
        // Rotate +Z to point directly along dashNormal so plate is perpendicular behind player.
        if (dashNormal.lengthSq() > 1e-6) {
            _tempQuat.setFromUnitVectors(_zAxis, dashNormal);
            plate.mesh.quaternion.copy(_tempQuat);
        } else {
            plate.mesh.quaternion.identity();
        }

        _tempScale.set(scale, scale, scale);
        plate.mesh.scale.copy(_tempScale);
        plate.mesh.visible = true;

        this._setMeshOpacity(plate.mesh, 1.0);
        this.activePlates.push(plate);
        return plate;
    }

    /**
     * Zero-GC update loop: expands dispersion shockwave and fades opacity.
     * @param {number} dt
     */
    update(dt) {
        for (let i = this.activePlates.length - 1; i >= 0; i--) {
            const plate = this.activePlates[i];
            plate.life -= dt;

            if (plate.life <= 0) {
                plate.active = false;
                plate.mesh.visible = false;
                this.activePlates.splice(i, 1);
                continue;
            }

            // Dispersion pulse: Expands by +20% as psychic energy dissipates
            const progress = 1.0 - (plate.life / plate.maxLife);
            const currentScale = plate.initialScale * (1.0 + progress * 0.22);
            plate.mesh.scale.set(currentScale, currentScale, currentScale);

            // Smooth cubic fade-out
            const fadeFactor = Math.max(0, plate.life / plate.maxLife);
            const opacity = fadeFactor * fadeFactor;
            this._setMeshOpacity(plate.mesh, opacity);
        }
    }

    /**
     * Helper to update opacities across multi-part platform materials.
     * @private
     */
    _setMeshOpacity(group, factor) {
        for (let i = 0; i < group.children.length; i++) {
            const child = group.children[i];
            if (child.material) {
                const base = child === group.children[0] ? 0.38 : (child === group.children[3] ? 0.95 : 0.85);
                child.material.opacity = base * factor;
            }
        }
    }

    /**
     * Helper to update colors across multi-part platform materials.
     * @private
     */
    _setMeshColor(group, colorHex) {
        if (!group) return;
        const col = new THREE.Color(colorHex);
        if (group.children[0]?.material) group.children[0].material.color.copy(col);
        if (group.children[1]?.material) group.children[1].material.color.copy(col).lerp(new THREE.Color(0xffffff), 0.35);
        if (group.children[2]?.material) group.children[2].material.color.copy(col);
    }

    /**
     * Cleanly purges meshes, geometries, and materials.
     */
    dispose() {
        for (let i = 0; i < this.pool.length; i++) {
            const mesh = this.pool[i].mesh;
            if (mesh.parent) {
                mesh.parent.remove(mesh);
            }
            mesh.traverse((obj) => {
                if (obj.geometry) obj.geometry.dispose();
                if (obj.material) obj.material.dispose();
            });
        }
        this.pool.length = 0;
        this.activePlates.length = 0;
    }
}
