import * as THREE from 'three';

export class FoliageCuller {
    constructor(cullDist = 110) {
        this.foliageData = [];
        this.cullDist = cullDist;
        this.enabled = true;
        this.showGrass = false; // Hardcoded default: temporarily disabled per user instruction
        this.group = null;
        this._hiddenApplied = false;
        this._cachedSphere = new THREE.Sphere();
    }

    addFoliage(meshes, group = null) {
        this.group = group;
        const tempScale = new THREE.Vector3();
        this.foliageData = meshes.map(mesh => {
            // Force world matrix update so coordinates and world scale are exact
            mesh.updateWorldMatrix(true, false);
            
            const pos = new THREE.Vector3();
            mesh.getWorldPosition(pos);
            
            mesh.getWorldScale(tempScale);
            const maxWorldScale = Math.max(Math.abs(tempScale.x), Math.abs(tempScale.y), Math.abs(tempScale.z));
            
            if (mesh.geometry && !mesh.geometry.boundingSphere) {
                mesh.geometry.computeBoundingSphere();
            }
            const baseRadius = (mesh.geometry && mesh.geometry.boundingSphere && mesh.geometry.boundingSphere.radius > 0)
                ? mesh.geometry.boundingSphere.radius
                : 0.5;
            
            // True world-space bounding radius with a generous safety margin (1.5x)
            // Ensures foliage tips and wind sway never falsely clip the frustum
            const radius = Math.max(baseRadius * maxWorldScale * 1.5, 4.0); 
            
            return { 
                mesh: mesh, 
                pos: pos, 
                radius: radius
            };
        });
        if (this.group) {
            this.group.visible = this.showGrass;
        }
        this._hiddenApplied = false;
    }

    clear() {
        this.foliageData = [];
        this.group = null;
        this._hiddenApplied = false;
    }

    dispose() {
        this.clear();
        this.enabled = false;
    }

    update(activeCamPos, frustum = null) {
        if (!this.enabled || !this.showGrass) {
            if (this.group) {
                if (this.group.visible) this.group.visible = false;
                return;
            }
            if (!this._hiddenApplied) {
                for (let i = 0; i < this.foliageData.length; i++) {
                    this.foliageData[i].mesh.visible = false;
                }
                this._hiddenApplied = true;
            }
            return;
        }
        if (this.group && !this.group.visible) {
            this.group.visible = true;
        }
        this._hiddenApplied = false;

        const cullDistSq = this.cullDist * this.cullDist;
        // 5m hysteresis buffer to prevent horizon edge flickering on micro-movements
        const hysteresisDist = Math.max(0, this.cullDist - 5);
        const hysteresisDistSq = hysteresisDist * hysteresisDist;
        this._cachedSphere = this._cachedSphere || new THREE.Sphere();

        for (let i = 0; i < this.foliageData.length; i++) {
            const item = this.foliageData[i];
            const distSq = item.pos.distanceToSquared(activeCamPos);
            
            let isVisible = false;

            // Clean full-density horizon culling with hysteresis (no random pop-in/pop-out steps)
            const thresholdSq = item.mesh.visible ? cullDistSq : hysteresisDistSq;
            if (distSq <= thresholdSq) {
                isVisible = true;

                if (frustum) {
                    this._cachedSphere.set(item.pos, item.radius);
                    isVisible = frustum.intersectsSphere(this._cachedSphere);
                }
            }

            if (item.mesh.visible !== isVisible) {
                item.mesh.visible = isVisible;
            }
        }
    }
}
