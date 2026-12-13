import * as THREE from 'three';
import { CollisionGroups } from './CollisionGroups.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — GroundSensor.js
 * 
 * Centralized, zero-allocation terrain sensing and slope query service.
 * Serves as the single source of truth for:
 * - CharacterPhysics (slope climbing, adherence, grounding)
 * - FootIK (foot target elevation, sole normal alignment)
 * - CameraSystem (ground occlusion, tracking focus)
 * 
 * Guarantees zero heap allocation per frame during hot gameplay loops.
 */

const RAD_TO_DEG = 180 / Math.PI;
const SQRT1_2 = Math.SQRT1_2;
// Pre-allocated 8-direction horizontal unit vectors [dx, dz, ...] for Zero-GC wall-kick probing
const _WALL_PROBE_DIRS = new Float32Array([
  1, 0,  -1, 0,   0, 1,   0, -1,
  SQRT1_2, SQRT1_2,  -SQRT1_2, SQRT1_2,  SQRT1_2, -SQRT1_2,  -SQRT1_2, -SQRT1_2
]);

export class GroundSensor {
  /**
   * @param {Object} RAPIER - Rapier3D wasm module
   * @param {Object} world - Rapier3D World instance
   * @param {Object} [options]
   */
  constructor(RAPIER, world, options = {}) {
    this.R = RAPIER;
    this.world = world;

    this.options = {
      maxWalkableAngle: 78.0,              // Max walkable slope angle in degrees
      downwardProbeDist: 2.2 * SCALE,      // Downward raycast probe length
      forwardLeadFactor: 1.5,              // Velocity lead multiplier for anticipation
      maxForwardLead: 0.35 * SCALE,        // Max forward probe distance
      capsuleTotalHeight: 1.75 * SCALE,    // Height of character capsule
      wallKickProbeDist: 0.68 * SCALE,     // Horizontal reach past capsule radius for steep-wall / ridge kick-off
      ...options
    };

    // Pre-allocated Rapier rays for zero GC
    this._downRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this._leadRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this._wallRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });

    // Public state (cached, zero GC)
    this.hit = false;
    this.groundY = 0;
    this.normal = new THREE.Vector3(0, 1, 0);
    this.wallNormal = new THREE.Vector3(0, 0, 1);
    this.hasWallKickTarget = false;
    this.slopeAngle = 0;                   // Slope angle in degrees
    this.isWalkable = true;
    this.isFlat = true;
    this.distanceToGround = 0;             // Distance from bottom of capsule to ground
    this.aheadSlopeDetected = false;

    // Contact normal from Rapier KCC collision (if available)
    this.contactNormal = new THREE.Vector3(0, 1, 0);
  }

  /**
   * Updates terrain probe around the character capsule.
   * 
   * @param {THREE.Vector3|Object} charPos - Current capsule center translation
   * @param {THREE.Vector3|Object} velocity - Current horizontal velocity
   * @param {number} dt - Timestep in seconds
   * @param {Object} [excludeBody=null] - Character's own rigid body to exclude from query
   */
  update(charPos, velocity, dt, excludeBody = null) {
    const r = this._downRay;
    r.origin.x = charPos.x;
    r.origin.y = charPos.y;
    r.origin.z = charPos.z;

    const probeDist = this.options.downwardProbeDist;
    let hit = this.world.castRayAndGetNormal(
      r,
      probeDist,
      true,
      0,
      CollisionGroups.GROUND_QUERY,
      null,
      excludeBody
    );

    const horizSpeed = Math.hypot(velocity.x, velocity.z);
    this.aheadSlopeDetected = false;

    let rayOriginY = charPos.y;

    // If flat or missing directly beneath, probe slightly ahead along velocity direction
    // to anticipate downhill slope transitions before outrunning convex crests
    if ((!hit || hit.normal.y > 0.99) && horizSpeed > 0.4) {
      const lead = Math.min(this.options.maxForwardLead, horizSpeed * dt * this.options.forwardLeadFactor);
      const invSpd = 1.0 / horizSpeed;
      const lr = this._leadRay;
      lr.origin.x = charPos.x + velocity.x * invSpd * lead;
      lr.origin.y = charPos.y + 0.25 * SCALE;
      lr.origin.z = charPos.z + velocity.z * invSpd * lead;

      const leadHit = this.world.castRayAndGetNormal(
        lr,
        probeDist,
        true,
        0,
        CollisionGroups.GROUND_QUERY,
        null,
        excludeBody
      );

      if (leadHit && leadHit.normal.y > 0.20 && leadHit.normal.y < 0.99) {
        hit = leadHit;
        rayOriginY = lr.origin.y;
        this.aheadSlopeDetected = true;
      }
    }

    if (hit && hit.normal.y > 0.15) {
      this.hit = true;
      const toi = hit.timeOfImpact ?? hit.toi;
      this.groundY = rayOriginY - toi;
      this.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      
      const dotUp = Math.min(1.0, Math.max(0.0, this.normal.y));
      this.slopeAngle = Math.acos(dotUp) * RAD_TO_DEG;
      this.isWalkable = this.slopeAngle <= this.options.maxWalkableAngle;
      this.isFlat = dotUp > 0.99;

      const capsuleHalfTotal = this.options.capsuleTotalHeight * 0.5;
      this.distanceToGround = (charPos.y - capsuleHalfTotal) - this.groundY;
    } else {
      this.hit = false;
      this.normal.set(0, 1, 0);
      this.slopeAngle = 0;
      this.isWalkable = true;
      this.isFlat = true;
      this.distanceToGround = 999.0;
    }
  }

  /**
   * Calculates the exact vertical velocity required to follow the probed terrain slope
   * with zero normal resistance or upward ballistic lift.
   * 
   * Formula: vy = -(vx * nx + vz * nz) / ny
   * 
   * @param {number} vx - Horizontal X velocity
   * @param {number} vz - Horizontal Z velocity
   * @returns {number} Required vertical velocity (vy)
   */
  computeSlopeTangentVy(vx, vz) {
    const ny = this.normal.y > 0.05 ? this.normal.y : 1.0;
    return -(vx * this.normal.x + vz * this.normal.z) / ny;
  }

  /**
   * Probes 8 horizontal directions from the capsule torso/hips for a steep wall or ridge
   * suitable for an airborne wall kick-off. Invoked only on airborne jump press (Zero-GC).
   *
   * @param {THREE.Vector3|Object} charPos - Current capsule center translation
   * @param {Object} [excludeBody=null] - Character's own rigid body to exclude from query
   * @returns {boolean} True if a steep wall/ridge normal was captured in `this.wallNormal`
   */
  probeWallKick(charPos, excludeBody = null) {
    const maxDist = this.options.wallKickProbeDist;
    const ray = this._wallRay;
    ray.origin.x = charPos.x;
    ray.origin.y = charPos.y;
    ray.origin.z = charPos.z;

    let bestToi = maxDist + 1.0;
    let found = false;

    for (let i = 0; i < _WALL_PROBE_DIRS.length; i += 2) {
      ray.dir.x = _WALL_PROBE_DIRS[i];
      ray.dir.z = _WALL_PROBE_DIRS[i + 1];

      const hit = this.world.castRayAndGetNormal(
        ray,
        maxDist,
        true,
        0,
        CollisionGroups.GROUND_QUERY,
        null,
        excludeBody
      );

      if (!hit) continue;
      // Only kick off surfaces steeper than ~49 deg (not flat floors)
      if (Math.abs(hit.normal.y) <= 0.65) {
        const toi = hit.timeOfImpact ?? hit.toi ?? maxDist;
        const horizLen = Math.hypot(hit.normal.x, hit.normal.z);
        if (horizLen > 0.05 && toi < bestToi) {
          bestToi = toi;
          this.wallNormal.set(hit.normal.x, hit.normal.y, hit.normal.z).normalize();
          found = true;
        }
      }
    }

    this.hasWallKickTarget = found;
    return found;
  }
}
