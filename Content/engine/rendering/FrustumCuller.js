import * as THREE from 'three';

export class FrustumCuller {
    constructor(camera) {
        this.camera = camera;
        this.frustumCamera = camera.clone(false);
        this.frustum = new THREE.Frustum();
        this.projScreenMatrix = new THREE.Matrix4();
        this.managedEntities = []; 
        
        this.params = {
            fovOffset: 6 // Positive safety padding (>0): frustum is padded slightly wider than camera so objects never clip or pop at screen borders
        };
        this._cachedSphere = new THREE.Sphere();
    }

    addEntity(entity, boundingRadius = 1.0) {
        this.managedEntities.push({
            entity: entity,
            radius: boundingRadius,
            active: true
        });
    }

    removeEntity(entity) {
        for (let i = 0; i < this.managedEntities.length; i++) {
            if (this.managedEntities[i].entity === entity) {
                this.managedEntities.splice(i, 1);
                break;
            }
        }
    }

    clear() {
        this.managedEntities = [];
    }

    dispose() {
        this.clear();
        this.camera = null;
        this.frustumCamera = null;
    }

    update(activeCamera = null) {
        const cam = activeCamera || this.camera;
        if (!cam) return;

        // Force camera world matrix synchronization so culling matches this exact frame (no 1-frame lag)
        cam.updateMatrixWorld();

        // Multiply projection matrix with camera's world inverse (zero CPU matrix inversion)
        if (Math.abs(this.params.fovOffset) < 0.001) {
            this.projScreenMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        } else {
            const targetFov = cam.fov + this.params.fovOffset;
            if (this.frustumCamera.fov !== targetFov || this.frustumCamera.aspect !== cam.aspect || this.frustumCamera.near !== cam.near || this.frustumCamera.far !== cam.far) {
                this.frustumCamera.fov = targetFov;
                this.frustumCamera.aspect = cam.aspect;
                this.frustumCamera.near = cam.near;
                this.frustumCamera.far = cam.far;
                this.frustumCamera.updateProjectionMatrix();
            }
            this.projScreenMatrix.multiplyMatrices(this.frustumCamera.projectionMatrix, cam.matrixWorldInverse);
        }
        this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

        let culledCount = 0;
        for (let i = 0; i < this.managedEntities.length; i++) {
            const item = this.managedEntities[i];
            
            // Assuming entity has a position property or is a Three.js Object3D
            const pos = item.entity.position || (item.entity.mesh && item.entity.mesh.position);
            
            if (pos) {
                this._cachedSphere.set(pos, item.radius);
                const isVisible = this.frustum.intersectsSphere(this._cachedSphere);

                if (!isVisible) culledCount++;

                if (isVisible !== item.active) {
                    item.active = isVisible;
                    
                    // We can tell the entity it has been culled to stop physics/AI updates
                    if (typeof item.entity.setCulled === 'function') {
                        item.entity.setCulled(!isVisible);
                    }
                }
            }
        }

    }
}
