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

const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };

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
      capsuleRadius: 0.30 * SCALE,
      footClearance: 0.02 * SCALE,
      stepHeight: 0.40 * SCALE,
      wallKickProbeDist: 0.68 * SCALE,     // Horizontal reach past capsule radius for steep-wall / ridge kick-off
      ...options
    };

    // Pre-allocated Rapier rays for zero GC
    this._downRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this._leadRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this._wallRay = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    this._laneStart = new THREE.Vector3();
    this._laneSweep = new THREE.Vector3();

    // Public state (cached, zero GC)
    this.hit = false;
    this.groundY = 0;
    this.normal = new THREE.Vector3(0, 1, 0);
    this.wallNormal = new THREE.Vector3(0, 0, 1);
    this.hasWallKickTarget = false;
    this.slopeAngle = 0;                   // Slope angle in degrees
    this.isWalkable = true;
    this.isFlat = true;
    this.supportGap = 0;
    this.supportStep = 0;
    this.crestDrop = 0;
    this.distanceToGround = 0;             // Distance from bottom of capsule to ground
    this.aheadSlopeDetected = false;
    this._aheadNormal = new THREE.Vector3(0, 1, 0);
    this._aheadY = 0;
    this._isValley = false;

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
    const hit = this.world.castRayAndGetNormal(
      r, probeDist, true, 0, CollisionGroups.GROUND_QUERY, null, excludeBody
    );
    this.aheadSlopeDetected = false;
    this.supportGap = Infinity;
    this.supportStep = 0;
    this.crestDrop = 0;
    if (!hit || hit.normal.y <= 0.15) {
      this.hit = false;
      this.normal.set(0, 1, 0);
      this.slopeAngle = 0;
      this.isWalkable = true;
      this.isFlat = true;
      this.distanceToGround = 999.0;
      return;
    }

    this.hit = true;
    this.groundY = charPos.y - (hit.timeOfImpact ?? hit.toi);
    this.normal.copy(hit.normal);
    this.slopeAngle = Math.acos(Math.min(1, this.normal.y)) * RAD_TO_DEG;
    this.isWalkable = this.slopeAngle <= this.options.maxWalkableAngle;
    this.isFlat = this.normal.y > 0.99;
    const baseY = charPos.y - this.options.capsuleTotalHeight * 0.5;
    this.distanceToGround = baseY - this.groundY;
    if (!this.isWalkable) return;

    // At rest the capsule's lower hemisphere is tangent to the ground.
    // Track the sphere centre so a slope change doesn't push the feet
    // through the floor or apply a false sideways impulse.
    const radius = this.options.capsuleRadius;
    const reach = radius + this.options.footClearance;
    const centerY = baseY + radius;
    const supportY = this.groundY + reach / this.normal.y;
    const vy = this.computeSlopeTangentVy(velocity.x, velocity.z);
    this.supportGap = centerY - supportY;
    this.supportStep = vy * dt - this.supportGap;

    // A descent starts at the lip of the higher plane. Don't lift
    // the player to meet the extended face of a ramp below that lip.
    if (vy < 0 && this.supportGap < -this.options.footClearance) {
      this.crestDrop = Math.max(0, -this.supportStep);
      this.supportStep = 0;
    }
    const speed = Math.hypot(velocity.x, velocity.z);
    if (speed < 0.05) return;
    // The toe can meet an incline before the centre ray reaches it.
    // Sample at least a footprint ahead, even at walking speed.
    const travel = speed * dt;
    const lead = travel + Math.max(reach, Math.min(this.options.maxForwardLead,
      travel * this.options.forwardLeadFactor));
    // Size the lead ray for a full stride on a steep face. At 20 Hz
    // the toe can already be on the flat beyond a 60° descent.
    const verticalReach = lead * 1.8;
    const lr = this._leadRay;
    lr.origin.x = charPos.x + velocity.x * (lead / speed);
    lr.origin.y = Math.max(charPos.y + 0.25 * SCALE, this.groundY + verticalReach);
    lr.origin.z = charPos.z + velocity.z * (lead / speed);
    const ahead = this.world.castRayAndGetNormal(
      lr, Math.max(probeDist, lr.origin.y - this.groundY + verticalReach),
      true, 0, CollisionGroups.GROUND_QUERY, null, excludeBody
    );
    if (!ahead || ahead.normal.y < 0.20) return;
    const n = ahead.normal;
    const nextVy = -(velocity.x * n.x + velocity.z * n.z) / n.y;
    const change = nextVy - vy;

    // Project both planes to the same position. Only join them where
    // they really meet between the rays, never across a step or ledge.
    const aheadY = lr.origin.y - (ahead.timeOfImpact ?? ahead.toi);
    const planeY = aheadY - nextVy * lead / speed;
    const rise = planeY - this.groundY;
    if (Math.abs(change) < 0.001) {
      // Once autostep has lifted the toe, don't pull the heel back down
      // onto the old tread before the capsule centre clears the riser.
      if (rise > 0 && rise <= this.options.stepHeight && this.supportGap > 0.001) {
        this.supportStep += Math.min(rise, this.supportGap + travel * 1.8);
      }
      return;
    }
    const crossing = -rise * speed / change;
    if (crossing < -0.001 || crossing > lead + 0.001) return;
    this.aheadSlopeDetected = true;
    this._aheadNormal.copy(n);
    this._aheadY = planeY;
    this._isValley = change > 0;
    const nextSupport = planeY + reach / n.y;
    const otherStep = nextSupport + nextVy * dt - centerY;
    // A valley supports the boot on the higher face. A straight sweep
    // between faces at a convex crest would cut through the lip. Finish
    // the stride along the first tangent, then settle on the new face.
    if (this._isValley) {
      this.supportGap = centerY - Math.max(supportY, nextSupport);
      this.supportStep = Math.max(this.supportStep, otherStep);
      this.crestDrop = 0;
    } else {
      this.supportGap = centerY - Math.min(supportY, nextSupport);
      if (supportY <= nextSupport && this.supportStep - otherStep > this.options.footClearance) {
        this.crestDrop = this.supportStep - otherStep;
      } else {
        this.supportStep = Math.min(this.supportStep, otherStep);
      }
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

  // Only called on a threatened retreat. Check clearance with the real
  // capsule, including the curved first half, and require a landing for
  // each foot. The regular KCC still resolves every tick of the dodge.
  hasRetreatLane(phys, dx, dz, distance, bend) {
    const start = this._laneStart, sweep = this._laneSweep;
    const foot = phys.position, ray = this._leadRay;
    const height = this.options.capsuleTotalHeight * .5 + this.options.footClearance;
    const step = this.options.stepHeight;
    start.set(foot.x, foot.y + height, foot.z);
    for (let i = 1; i <= 2; ++i) {
      const d = distance * .5 * i;
      ray.origin.x = foot.x + dx * d + (i === 1 ? dz * bend : 0);
      ray.origin.z = foot.z + dz * d - (i === 1 ? dx * bend : 0);
      ray.origin.y = start.y - height + step;
      const floor = this.world.castRayAndGetNormal(ray, step * 2, true,
        0, CollisionGroups.GROUND_QUERY, null, phys.body);
      if (!floor || floor.normal.y < .65) return false;
      const y = ray.origin.y - (floor.timeOfImpact ?? floor.toi) + height;
      sweep.set(ray.origin.x - start.x, y - start.y, ray.origin.z - start.z);
      if (this.world.castShape(start, UPRIGHT, sweep, phys.collider.shape, 0, 1, true,
          0, CollisionGroups.CHARACTER_CAPSULE, phys.collider, phys.body)) return false;
      start.set(ray.origin.x, y, ray.origin.z);
    }
    return true;
  }

  /** Reuse the pre-sweep planes at the actual boot or shadow position. */
  projectGroundY(x, z, outNormal = null) {
    const dx = x - this._downRay.origin.x;
    const dz = z - this._downRay.origin.z;
    const y = this.groundY + this.computeSlopeTangentVy(dx, dz);
    if (this.aheadSlopeDetected) {
      const n = this._aheadNormal;
      const other = this._aheadY - (dx * n.x + dz * n.z) / n.y;
      if (this._isValley ? other > y : other < y) {
        outNormal?.copy(n);
        return other;
      }
    }
    outNormal?.copy(this.normal);
    return y;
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
