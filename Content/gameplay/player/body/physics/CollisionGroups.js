/**
 * Project A.G.Y — CollisionGroups.js
 * 
 * Collision filtering bitmasks for Rapier3D.
 * In Rapier, collision groups are packed into a single 32-bit integer:
 * - High 16 bits: Membership (what layers this collider belongs to)
 * - Low 16 bits: Filter (what layers this collider can collide with)
 * Formula: (membership << 16) | filter
 */

// 16-bit Layer Flags
export const CollisionLayer = Object.freeze({
  NONE:        0,
  WORLD:       1 << 0, // 0x0001 - Static environment (terrain, floor, walls, stairs, ramps)
  CHARACTER:   1 << 1, // 0x0002 - Kinematic player capsule (used for KCC movement)
  DYNAMIC:     1 << 2, // 0x0004 - Dynamic objects (crates, barrels, interactive props)
  HITBOX:      1 << 3, // 0x0008 - Kinematic limb hurtboxes/hitboxes during normal animation
  RAGDOLL:     1 << 4, // 0x0010 - Dynamic ragdoll bodies during ragdoll simulation
  PROJECTILE:  1 << 5, // 0x0020 - Thrown balls, arrows, sword slash sweeps
  ALL:         0xFFFF  // All 16 layers
});

/**
 * Packs membership and filter masks into Rapier's 32-bit collision group integer.
 * @param {number} membership - Bitmask of layers this body belongs to (0 - 0xFFFF)
 * @param {number} filter - Bitmask of layers this body can collide with (0 - 0xFFFF)
 * @returns {number} 32-bit packed integer
 */
export function packCollisionGroup(membership, filter) {
  return ((membership & 0xFFFF) << 16) | (filter & 0xFFFF);
}

// Pre-packaged standard groups
export const CollisionGroups = Object.freeze({
  // Static world geometry: belongs to WORLD, collides with CHARACTER, DYNAMIC, RAGDOLL, PROJECTILE
  WORLD: packCollisionGroup(
    CollisionLayer.WORLD,
    CollisionLayer.CHARACTER | CollisionLayer.DYNAMIC | CollisionLayer.RAGDOLL | CollisionLayer.PROJECTILE
  ),

  // Kinematic player capsule: belongs to CHARACTER, collides with WORLD and DYNAMIC (excludes HITBOX & RAGDOLL)
  CHARACTER_CAPSULE: packCollisionGroup(
    CollisionLayer.CHARACTER,
    CollisionLayer.WORLD | CollisionLayer.DYNAMIC
  ),

  // Dynamic interactive props (crates, barrels): collides with everything except hitboxes
  DYNAMIC_OBJECT: packCollisionGroup(
    CollisionLayer.DYNAMIC,
    CollisionLayer.WORLD | CollisionLayer.CHARACTER | CollisionLayer.DYNAMIC | CollisionLayer.RAGDOLL | CollisionLayer.PROJECTILE
  ),

  // Kinematic limb hitboxes: belongs to HITBOX, collides with PROJECTILE and DYNAMIC (never self or capsule)
  KINEMATIC_HITBOX: packCollisionGroup(
    CollisionLayer.HITBOX,
    CollisionLayer.PROJECTILE | CollisionLayer.DYNAMIC
  ),

  // Dynamic ragdoll limbs: belongs to RAGDOLL, collides with WORLD and DYNAMIC (never with other ragdoll parts by default)
  // Per-joint contact suppression handles adjacent limbs when supported.
  RAGDOLL_PART: packCollisionGroup(
    CollisionLayer.RAGDOLL,
    CollisionLayer.WORLD | CollisionLayer.DYNAMIC
  ),

  // Dynamic ragdoll limbs with self-collision:
  RAGDOLL_SELF_COLLIDING: packCollisionGroup(
    CollisionLayer.RAGDOLL,
    CollisionLayer.WORLD | CollisionLayer.DYNAMIC | CollisionLayer.RAGDOLL
  ),

  // Thrown projectiles / weapons: collides with WORLD, CHARACTER, DYNAMIC, HITBOX, RAGDOLL
  PROJECTILE: packCollisionGroup(
    CollisionLayer.PROJECTILE,
    CollisionLayer.WORLD | CollisionLayer.CHARACTER | CollisionLayer.DYNAMIC | CollisionLayer.HITBOX | CollisionLayer.RAGDOLL
  ),

  // Ground raycast filter mask: only hits WORLD geometry
  GROUND_QUERY: packCollisionGroup(
    0xFFFF,
    CollisionLayer.WORLD
  )
});
