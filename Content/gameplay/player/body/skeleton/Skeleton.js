import * as THREE from 'three';
import { createRoninSkin } from './RoninSkin.js';
import { WRIST_OFFSET, HUMANOID_DEFINITION, HUMANOID_DEF_BY_NAME, SCALE } from './HumanoidDefinition.js';

/**
 * Project A.G.Y — Skeleton.js
 * 
 * Manages the hierarchical 22-bone Three.js humanoid rig, bone transforms,
 * debug/visual segment meshes, and forward kinematics matrix updates.
 * 
 * Zero heap allocations during update loops through pre-allocated scratch objects.
 */

// Scratch vectors/matrices for zero-allocation queries
const _v1 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();

export class HumanoidSkeleton {
  /**
   * @param {Object} [options]
   * @param {number} [options.color=0x4f8cff] - Default material color for bone segment meshes
   * @param {number} [options.roughness=0.6]
   * @param {boolean} [options.castShadow=true]
   * @param {boolean} [options.createVisualMeshes=true]
   */
  constructor(options = {}) {
    this.options = {
      color: 0x4f8cff,
      roughness: 0.6,
      metalness: 0.1,
      castShadow: true,
      createVisualMeshes: true,
      ...options
    };

    this.root = new THREE.Group();
    this.root.name = 'HumanoidRoot';

    this.bones = {};
    this.visualMeshes = {};
    this.definitions = HUMANOID_DEFINITION;
    this.defByName = HUMANOID_DEF_BY_NAME;

    this.boneList = [];
    this.facingNose = null;
    this.faceAnchor = null;

    this._buildRig();
    this.ronin = createRoninSkin(this);
  }

  /**
   * Builds the THREE.Bone hierarchy and visual segment meshes from the definitions.
   * @private
   */
  _buildRig() {
    // 1. Instantiate each bone and parent it in hierarchical order
    for (const def of this.definitions) {
      const bone = new THREE.Bone();
      bone.name = def.name;
      this.bones[def.name] = bone;
      this.boneList.push(bone);

      // Relative translation: in Three.js, child position is relative to parent
      if (def.parent && this.defByName[def.parent]) {
        const parentDef = this.defByName[def.parent];
        bone.position.set(
          def.at[0] - parentDef.at[0],
          def.at[1] - parentDef.at[1],
          def.at[2] - parentDef.at[2]
        );
        this.bones[def.parent].add(bone);
      } else {
        // Root bone (Pelvis) is parented directly to root group
        bone.position.fromArray(def.at);
        this.root.add(bone);
      }

      // 2. Attach visual segment mesh if enabled
      if (this.options.createVisualMeshes) {
        const mat = new THREE.MeshStandardMaterial({
          color: this.options.color,
          roughness: this.options.roughness,
          metalness: this.options.metalness,
          emissive: new THREE.Color(0x000000),
          emissiveIntensity: 0.0
        });
        const mesh = this._createSegmentMesh(def.shape, mat);
        if (mesh) {
          mesh.name = `Mesh_${def.name}`;
          mesh.position.fromArray(def.center);
          mesh.castShadow = this.options.castShadow;
          mesh.receiveShadow = true;
          bone.add(mesh);
          this.visualMeshes[def.name] = mesh;
        }
      }
    }

    // 3. Facing indicator (+Z) attached to head
    if (this.options.createVisualMeshes && this.bones.head) {
      const noseGeom = new THREE.BoxGeometry(0.05 * SCALE, 0.04 * SCALE, 0.05 * SCALE);
      const noseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
      const noseMesh = new THREE.Mesh(noseGeom, noseMat);
      noseMesh.name = 'FacingNose';
      noseMesh.position.set(0, 0.12 * SCALE, 0.11 * SCALE);
      this.bones.head.add(noseMesh);
      this.facingNose = noseMesh;
    }

    // 3.5 Face camera mount anchor (+Z facing, eye level on the front face)
    this.faceAnchor = new THREE.Object3D();
    this.faceAnchor.name = 'FaceCameraAnchor';
    // Head bone joint origin is at [0, 1.54 * SCALE, 0]
    // Eye line and bridge of nose sits at y = +0.10 * SCALE, z = +0.14 * SCALE
    // (Total rest world height = (1.54 + 0.10) * SCALE = 1.64 * (4.704 / 1.64) = 4.704 exactly!)
    this.faceAnchor.position.set(0, 0.10 * SCALE, 0.14 * SCALE);
    // Three.js camera forward gaze is local -Z. A rotation of Math.PI around Y
    // aligns local -Z with character forward +Z.
    this.faceAnchor.rotation.y = Math.PI;
    if (this.bones.head) {
      this.bones.head.add(this.faceAnchor);
    }

    // 3.6 Right and Left Hand weapon/item sockets attached to forearms
    this.handR = new THREE.Object3D();
    this.handR.name = 'handR';
    this.handR.position.set(0, -WRIST_OFFSET, 0);
    // Visual joint only. Leave the physical bone list and ragdoll unchanged.
    this.palmR = new THREE.Bone();
    this.palmR.name = 'palmR';
    this.handR.add(this.palmR);
    if (this.bones.farmR) {
      this.bones.farmR.add(this.handR);
      this.bones.handR = this.handR;
    }

    // The left glove can now turn around the Yumi grip independently of the sleeve.
    this.handL = new THREE.Bone();
    this.handL.name = 'handL';
    this.handL.position.set(0, -WRIST_OFFSET, 0);
    if (this.bones.farmL) {
      this.bones.farmL.add(this.handL);
      this.bones.handL = this.handL;
    }

    // Attach stylized hand/fist meshes if enabled
    if (this.options.createVisualMeshes) {
      const handMat = new THREE.MeshStandardMaterial({
        color: this.options.color,
        roughness: this.options.roughness,
        metalness: this.options.metalness
      });
      const handGeom = new THREE.BoxGeometry(0.045 * SCALE, 0.065 * SCALE, 0.05 * SCALE);
      const handMeshR = new THREE.Mesh(handGeom, handMat);
      handMeshR.name = 'Mesh_handR';
      handMeshR.position.set(0, -0.042 * SCALE, 0);
      handMeshR.castShadow = this.options.castShadow;
      handMeshR.receiveShadow = true;
      this.palmR.add(handMeshR);
      this.visualMeshes.handR = handMeshR;

      const handMeshL = new THREE.Mesh(handGeom, handMat);
      handMeshL.name = 'Mesh_handL';
      handMeshL.position.set(0, -0.025 * SCALE, 0.01 * SCALE);
      handMeshL.castShadow = this.options.castShadow;
      handMeshL.receiveShadow = true;
      this.handL.add(handMeshL);
      this.visualMeshes.handL = handMeshL;
    }

    // 4. Create THREE.Skeleton for skinning compatibility
    this.threeSkeleton = new THREE.Skeleton(this.boneList);

    // Initial matrix world calculation
    this.root.updateMatrixWorld(true);
  }

  /**
   * Sets visibility of head mesh and nose indicator for first person rendering.
   * Keeps torso, limbs, and feet visible when looking down.
   * @param {boolean} visible
   */
  setHeadMeshVisible(visible) {
    if (this.ronin?.mesh) return this.ronin.setHeadVisible(visible);
    if (this.visualMeshes.head) {
      this.visualMeshes.head.visible = visible;
    }
    if (this.facingNose) {
      this.facingNose.visible = visible;
    }
  }

  /**
   * Gets world transform (position and quaternion) of face anchor for first-person camera.
   * Zero allocation by writing directly into target parameters.
   * @param {THREE.Vector3} outPos
   * @param {THREE.Quaternion} outQuat
   */
  getFaceTransform(outPos, outQuat) {
    if (!this.faceAnchor) return;
    this.faceAnchor.updateWorldMatrix(true, false);
    if (outPos) this.faceAnchor.getWorldPosition(outPos);
    if (outQuat) this.faceAnchor.getWorldQuaternion(outQuat);
  }

  /**
   * Highlights specific bone segment meshes by name.
   * Gives affected joints an electric neon glow and subtle scale boost for real-time tuning feedback.
   * 
   * @param {string[]} boneNames - Canonical bone names (e.g. ['shinL', 'shinR'])
   * @param {number} [color=0xffb300] - Highlight diffuse color (electric gold/orange)
   * @param {number} [emissive=0xff5500] - Highlight emissive glow
   * @param {number} [intensity=1.2] - Emissive intensity
   * @param {number} [scaleBoost=1.08] - Visual scale pop
   */
  highlightBones(boneNames = [], color = 0xffb300, emissive = 0xff5500, intensity = 1.2, scaleBoost = 1.08) {
    if (this.ronin?.mesh) return;
    this.clearHighlights();
    for (const name of boneNames) {
      const mesh = this.visualMeshes[name];
      if (mesh && mesh.material) {
        mesh.material.color.setHex(color);
        mesh.material.emissive.setHex(emissive);
        mesh.material.emissiveIntensity = intensity;
        mesh.scale.set(scaleBoost, scaleBoost, scaleBoost);
      }
    }
  }

  /**
   * Clears highlights on all bone meshes, returning them to canonical state.
   */
  clearHighlights() {
    if (this.ronin?.mesh) return;
    const baseColor = this.options.color ?? 0x4f8cff;
    for (const mesh of Object.values(this.visualMeshes)) {
      if (mesh && mesh.material) {
        mesh.material.color.setHex(baseColor);
        mesh.material.emissive.setHex(0x000000);
        mesh.material.emissiveIntensity = 0.0;
        mesh.scale.set(1.0, 1.0, 1.0);
      }
    }
  }

  /**
   * Creates a primitive geometry mesh for a bone shape descriptor.
   * @private
   */
  _createSegmentMesh(shape, material) {
    let geometry = null;

    if (shape.box) {
      // shape.box is [halfX, halfY, halfZ]
      geometry = new THREE.BoxGeometry(
        shape.box[0] * 2,
        shape.box[1] * 2,
        shape.box[2] * 2
      );
    } else if (shape.ball) {
      geometry = new THREE.SphereGeometry(shape.ball, 16, 12);
    } else if (shape.cap) {
      // shape.cap is [halfHeight, radius]
      const halfHeight = shape.cap[0];
      const radius = shape.cap[1];
      geometry = new THREE.CapsuleGeometry(radius, halfHeight * 2, 4, 10);
    }

    return geometry ? new THREE.Mesh(geometry, material) : null;
  }

  /**
   * Retrieves a bone instance by its canonical name.
   * @param {string} name
   * @returns {THREE.Bone|undefined}
   */
  getBone(name) {
    return this.bones[name];
  }

  /**
   * Resets all bone rotations and positions to the canonical rest pose.
   */
  resetPose() {
    for (const def of this.definitions) {
      const bone = this.bones[def.name];
      if (!bone) continue;

      bone.quaternion.identity();
      if (def.parent && this.defByName[def.parent]) {
        const parentDef = this.defByName[def.parent];
        bone.position.set(
          def.at[0] - parentDef.at[0],
          def.at[1] - parentDef.at[1],
          def.at[2] - parentDef.at[2]
        );
      } else {
        bone.position.fromArray(def.at);
      }
    }
    this.root.updateMatrixWorld(true);
  }

  /**
   * Gets world position of a specific bone without heap allocations.
   * @param {string} name
   * @param {THREE.Vector3} target
   * @returns {THREE.Vector3}
   */
  getBoneWorldPosition(name, target) {
    const bone = this.bones[name];
    if (!bone) return target.set(0, 0, 0);
    return target.setFromMatrixPosition(bone.matrixWorld);
  }

  /**
   * Gets world quaternion of a specific bone without heap allocations.
   * @param {string} name
   * @param {THREE.Quaternion} target
   * @returns {THREE.Quaternion}
   */
  getBoneWorldQuaternion(name, target) {
    const bone = this.bones[name];
    if (!bone) return target.identity();
    bone.getWorldQuaternion(target);
    return target;
  }

  /**
   * Sets local Euler rotation for a specific bone.
   * @param {string} name
   * @param {number} x - Radians
   * @param {number} y - Radians
   * @param {number} z - Radians
   */
  setBoneRotation(name, x, y, z) {
    const bone = this.bones[name];
    if (bone) {
      bone.rotation.set(x, y, z, 'XYZ');
    }
  }

  /**
   * Sets local quaternion for a specific bone.
   * @param {string} name
   * @param {THREE.Quaternion} quat
   */
  setBoneQuaternion(name, quat) {
    const bone = this.bones[name];
    if (bone) {
      bone.quaternion.copy(quat);
    }
  }

  /**
   * Evaluates world matrices through the hierarchy.
   * @param {boolean} [force=false]
   */
  updateMatrixWorld(force = false) {
    this.root.updateMatrixWorld(force);
  }

  /**
   * Disposes skeleton-owned meshes, geometries, materials, and THREE.Skeleton
   * without touching foreign socketed attachments (e.g. shared Sword.glb geometry).
   */
  dispose() {
    this.ronin?.dispose();
    this.ronin = null;
    if (this.visualMeshes) {
      for (const key in this.visualMeshes) {
        const mesh = this.visualMeshes[key];
        if (!mesh) continue;
        mesh.removeFromParent();
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose());
          else mesh.material.dispose();
        }
      }
      this.visualMeshes = {};
    }
    if (this.facingNose) {
      this.facingNose.removeFromParent();
      if (this.facingNose.geometry) this.facingNose.geometry.dispose();
      if (this.facingNose.material) this.facingNose.material.dispose();
      this.facingNose = null;
    }
    if (this.threeSkeleton) {
      this.threeSkeleton.dispose();
      this.threeSkeleton = null;
    }
    this.root.removeFromParent();
  }
}
