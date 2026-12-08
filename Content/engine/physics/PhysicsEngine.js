import * as THREE from 'three';

export class PhysicsEngine {
    constructor(objectsArray) {
        this.physicsObjects = objectsArray || [];
        this.raycaster = new THREE.Raycaster();
        this.raycaster.firstHitOnly = true;
        this._v1 = new THREE.Vector3();
        this._v2 = new THREE.Vector3();
        this._dir = new THREE.Vector3();
        this._push = new THREE.Vector3();
        this._up = new THREE.Vector3(0, 1.0, 0);
        this._down = new THREE.Vector3(0, -1.0, 0);
        this._rayOrigin = new THREE.Vector3();
        this._wallHits = []; // Reusable target array: zero GC allocation at 60-144 FPS
        this._groundHits = []; // Reusable target array: zero GC allocation at 60-144 FPS
    }

    update(collidables, delta = 0.016) {
        const timeScale = delta * 60; // Baseline 60 FPS scaling

        for (let i = 0; i < this.physicsObjects.length; i++) {
            const obj = this.physicsObjects[i];

            if (!obj.velocity) {
                obj.velocity = new THREE.Vector3(0, 0, 0);
                obj.angularVelocity = new THREE.Vector3(0, 0, 0);
            }

            // Resting prop sleep: skip per-frame terrain BVH raycasts for stationary settled props until woken
            const velSq = obj.velocity.lengthSq();
            const angSq = obj.angularVelocity.lengthSq();
            if (obj._physicsSleeping) {
                if (velSq < 1e-5 && angSq < 1e-5 && !(obj.userData && obj.userData.isProjectile)) {
                    continue;
                }
                obj._physicsSleeping = false;
            }

            // 1. Gravity
            obj.velocity.y -= 0.012 * timeScale; 

            // 2. Apply Velocity
            obj.position.addScaledVector(obj.velocity, timeScale);

            // 3. Apply Spin (Angular Velocity)
            obj.rotation.x += obj.angularVelocity.x * timeScale;
            obj.rotation.y += obj.angularVelocity.y * timeScale;
            obj.rotation.z += obj.angularVelocity.z * timeScale;

            // 4. Air Friction (Slows down over time)
            obj.velocity.x *= Math.pow(0.98, timeScale);
            obj.velocity.z *= Math.pow(0.98, timeScale);
            obj.angularVelocity.multiplyScalar(Math.pow(0.96, timeScale));

            // Lateral (Wall/Border) Collision Check
            this._v1.set(obj.velocity.x, 0, obj.velocity.z);
            if (this._v1.lengthSq() > 0.0001) {
                this._dir.copy(this._v1).normalize();
                const radius = (obj.geometry && obj.geometry.parameters && obj.geometry.parameters.radius) ? obj.geometry.parameters.radius : 0.8;
                
                // Cast ray forward from waist-height to detect walls/borders
                this._v2.copy(obj.position).add(this._up);
                this.raycaster.set(this._v2, this._dir);
                this.raycaster.near = 0;
                this.raycaster.far = radius + this._v1.length() + 0.1;
                
                this._wallHits.length = 0;
                this.raycaster.intersectObjects(collidables, false, this._wallHits);
                const wallHits = this._wallHits;
                if (wallHits.length > 0) {
                    const hit = wallHits[0];
                    // IMPORTANT: Only bounce off vertical walls, not sloped floors!
                    const isWall = hit.face && Math.abs(hit.face.normal.y) < 0.6;
                    if (isWall) {
                    // Push back directly away from the hit point horizontally
                    this._v1.set(obj.position.x, 0, obj.position.z);
                    this._v2.set(hit.point.x, 0, hit.point.z);
                    this._push.subVectors(this._v1, this._v2).normalize();
                    
                    if (this._push.lengthSq() > 0) {
                        // Kill forward velocity so they don't slide wildly
                        obj.velocity.x *= 0.1;
                        obj.velocity.z *= 0.1;
                        
                        // Physically push them out of the wall
                        const overlap = (radius + 0.1) - hit.distance;
                        if (overlap > 0) {
                            obj.position.addScaledVector(this._push, overlap);
                        }
                    }
                    }
                }
            }

            // 5. Ground Collision Check
            const castHeight = Math.max(2.0, (obj.physicsOffsetY || 1.0) * 1.5);
            this._rayOrigin.set(obj.position.x, obj.position.y + castHeight, obj.position.z);
            // Dynamic far: must reach the floor even if the object is falling very fast this frame.
            // Without this, a fast-falling object tunnels straight through the terrain.
            const fallDist = Math.abs(Math.min(0, obj.velocity.y) * timeScale);
            this.raycaster.far = castHeight + Math.max(4.0, (obj.physicsOffsetY || 1.0) * 2.5) + fallDist + 0.5;
            this.raycaster.set(this._rayOrigin, this._down);
            this._groundHits.length = 0;
            this.raycaster.intersectObjects(collidables, false, this._groundHits);
            const intersects = this._groundHits;
            
            if (intersects.length > 0) {
                const groundY = intersects[0].point.y;
                const offset = obj.physicsOffsetY !== undefined ? obj.physicsOffsetY : 0.1;
                
                // If the object hits or sinks below the ground
                if (obj.position.y < groundY + offset) { 
                    obj.position.y = groundY + offset; // Snap to ground surface
                    
                    // Bounce! (Reverse Y velocity and lose some energy)
                    obj.velocity.y *= -0.3;
                    if (Math.abs(obj.velocity.y) < 0.05) obj.velocity.y = 0; // Stop micro-bouncing
                    
                    // Ground friction (slide to a halt)
                    obj.velocity.x *= Math.pow(0.8, timeScale);
                    obj.velocity.z *= Math.pow(0.8, timeScale);

                    // Put completely settled props to sleep (avoids unnecessary BVH terrain raycasts while idle)
                    if (obj.velocity.y === 0 && (obj.velocity.x * obj.velocity.x + obj.velocity.z * obj.velocity.z) < 1e-5 && obj.angularVelocity.lengthSq() < 1e-5) {
                        obj.velocity.set(0, 0, 0);
                        obj.angularVelocity.set(0, 0, 0);
                        obj._physicsSleeping = true;
                    }
                }
            }
            
            // 6. Projectile vs Entity Collision Check
            if (obj.userData && obj.userData.isProjectile && window.mobs) {
                // Only dangerous if moving fast enough
                if (obj.velocity.lengthSq() > 0.05) {
                    for (let j = 0; j < window.mobs.length; j++) {
                        const entity = window.mobs[j];
                        if (!entity || entity.isDead || entity.mesh === obj) continue;
                        
                        // O(1) Cylinder check avoids traversing 17 sub-meshes on CPU every frame
                        const ep = entity.mesh ? entity.mesh.position : entity.position;
                        if (!ep) continue;
                        
                        const r = (entity.hitboxRadius !== undefined ? entity.hitboxRadius : 1.6);
                        const h = (entity.hitboxHeight !== undefined ? entity.hitboxHeight : 2.8);
                        
                        const dx = obj.position.x - ep.x;
                        const dz = obj.position.z - ep.z;
                        if ((dx * dx + dz * dz) <= (r * r)) {
                            const dy = obj.position.y - ep.y;
                            if (dy >= -0.5 && dy <= h) {
                                // Hit!
                                if (entity.onHit) entity.onHit(obj.position, null, obj.velocity);
                                
                                // Deflect off the enemy
                                obj.velocity.negate().multiplyScalar(0.4);
                                obj.velocity.y = 0.2; // Pop up slightly
                                obj.angularVelocity.multiplyScalar(3.0); // Spin wildly
                                
                                // Disarm projectile status so it doesn't hit every frame
                                obj.userData.isProjectile = false;
                                break;
                            }
                        }
                    }
                }
            }
            
            // 7. Map Limits & Void Killer
            const mapLimit = window.envParams ? window.envParams.mapLimit : 48.0;
            if (obj.position.x > mapLimit) { obj.position.x = mapLimit; obj.velocity.x *= -0.5; }
            if (obj.position.x < -mapLimit) { obj.position.x = -mapLimit; obj.velocity.x *= -0.5; }
            if (obj.position.z > mapLimit) { obj.position.z = mapLimit; obj.velocity.z *= -0.5; }
            if (obj.position.z < -mapLimit) { obj.position.z = -mapLimit; obj.velocity.z *= -0.5; }

            if (obj.position.y < -50) {
                // Never destroy the player's Katana (Sword.glb) if dropped off the island!
                if (obj.userData && obj.userData.isSword) {
                    const pCam = window.player && window.player.camera;
                    obj.position.set(
                        pCam ? THREE.MathUtils.clamp(pCam.position.x, -35, 35) : 0,
                        (pCam ? pCam.position.y : 8) + 2.5,
                        pCam ? THREE.MathUtils.clamp(pCam.position.z, -35, 35) : 0
                    );
                    obj.velocity.set(0, 0, 0);
                    obj.angularVelocity.set(0, 0, 0);
                    continue;
                }

                console.warn("Object fell into the void and was killed!", obj.position);
                // Find if this mesh belongs to a mob and kill it
                let isMob = false;
                if (window.mobs) {
                    for (let j = 0; j < window.mobs.length; j++) {
                        if (window.mobs[j].mesh === obj) {
                            isMob = true;
                            if (!window.mobs[j].isDead && window.mobs[j].die) window.mobs[j].die();
                            break;
                        }
                    }
                }
                
                // Properly dispose GPU resources before removing from scene.
                // Previously this just called obj.parent.remove(obj), leaking geometry/materials on the GPU.
                if (!isMob) {
                    if (window.Disposer) {
                        window.Disposer.purgeObject3D(obj);
                    } else if (obj.parent) {
                        obj.parent.remove(obj);
                    }
                }
                this.physicsObjects.splice(i, 1);
                i--;
            }
        }
    }
}
