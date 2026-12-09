/**
 * Disposer.js — Content/core/Disposer.js
 * The single authoritative "Existence Eliminator" for the engine.
 *
 * Design goals:
 *  - Zero per-entity-type knowledge inside Disposer itself (no "if mob, if projectile...").
 *  - Entities self-register their own cleanup work; Disposer just executes it.
 *  - Idempotent: calling eliminateEntity twice on the same thing never throws.
 *  - One call from anywhere kills: registries, timers, listeners, physics bodies, GPU memory.
 *
 * USAGE CONVENTION — entities with a death animation:
 *   Disposer disposes geometry/materials immediately on eliminateEntity(),
 *   so calling it the instant health hits 0 will cut a death animation off
 *   on frame one. Standard pattern for any mob with a die() animation:
 *
 *     this.isDead = true;
 *     this.state = 'dead';
 *     this.visual.die(() => Disposer.eliminateEntity(this));
 *
 *   i.e. eliminate from the animation's onComplete callback, not from the
 *   damage handler directly. Entities with no death animation can call
 *   eliminateEntity() immediately.
 */

// ---------------------------------------------------------------------------
// 1. Global registries Disposer knows how to scrub.
//    Add new arrays/sets here as the engine grows — this is the ONLY place
//    that needs to know about "where entities live".
// ---------------------------------------------------------------------------
// Registries that store the raw entity or its mesh directly (flat arrays).
// FrustumCuller/FoliageCuller are handled separately below via their own
// removeEntity()-style APIs — do NOT also list their internal arrays here,
// since that would mean two different removal paths racing on the same array.
const GLOBAL_REGISTRIES = () => ([
  window.mobs,
  window.entities,
  window.physicsObjects,
  window.player?.collidables,
  window.player?.grabbables,
]);

// Systems that manage their own membership and expose a dedicated removal
// method rather than a flat array Disposer can splice directly.
const CULLER_SYSTEMS = () => ([
  window.frustumCuller,
  window.foliageCuller,
]);

function removeFromRegistry(registry, item) {
  if (!registry || !item) return;
  if (Array.isArray(registry)) {
    // While-loop, not a single splice: guards against an item that was
    // ever accidentally double-registered leaving a stray copy behind.
    let i;
    while ((i = registry.indexOf(item)) !== -1) {
      registry.splice(i, 1);
    }
  } else if (registry instanceof Set) {
    registry.delete(item);
  } else if (registry instanceof Map) {
    registry.delete(item.id ?? item);
  }
}

// ---------------------------------------------------------------------------
// 2. Entity-side mixin: call Disposable.track(entity) once in your entity's
//    constructor. It gives the entity a `_disposables` bag and helper methods,
//    so entities register their OWN cleanup without Disposer knowing their type.
// ---------------------------------------------------------------------------
export const Disposable = {
  track(entity) {
    if (entity._disposables) return entity; // already tracked
    entity._disposables = {
      timers: new Set(),      // setTimeout/setInterval ids
      listeners: [],          // {target, type, fn, opts}
      customCleanup: [],      // arbitrary () => {} callbacks
    };

    // Convenience wrappers so entity code never calls raw setTimeout again.
    entity.setTimeout = (fn, delay, ...args) => {
      let id;
      id = setTimeout((...cbArgs) => {
        entity._disposables?.timers.delete(id); // self-clean on natural fire
        fn(...cbArgs);
      }, delay, ...args);
      entity._disposables.timers.add(id);
      return id;
    };
    // Intervals are NOT self-cleaned (they don't "complete" naturally) —
    // they stay tracked until the entity is eliminated or clearInterval
    // is called manually.
    entity.setInterval = (fn, delay, ...args) => {
      const id = setInterval(fn, delay, ...args);
      entity._disposables.timers.add(id);
      return id;
    };
    entity.addTrackedListener = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      entity._disposables.listeners.push({ target, type, fn, opts });
    };
    entity.onDispose = (fn) => {
      entity._disposables.customCleanup.push(fn);
    };

    return entity;
  },
};

// ---------------------------------------------------------------------------
// 3. Deep GPU/hierarchy purge — pure Three.js, knows nothing about game logic.
// ---------------------------------------------------------------------------

// Reference-count registry for shared GPU textures.
// Key: THREE.Texture instance → Value: number of live materials referencing it.
// We use a plain Map (not WeakMap) so we can iterate counts if needed;
// entries are deleted when count reaches 0 so it doesn't grow unbounded.
const _texRefCounts = new Map();

const _TEX_MAPS = [
  'map', 'lightMap', 'bumpMap', 'normalMap', 'displacementMap',
  'specularMap', 'emissiveMap', 'metalnessMap', 'roughnessMap',
  'alphaMap', 'envMap', 'aoMap', 'gradientMap', 'clearcoatMap',
  'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap',
  'sheenRoughnessMap', 'transmissionMap', 'thicknessMap',
];

/**
 * Call once when a material is first loaded/created to register its textures.
 * Prevents Disposer from freeing a texture that other live materials still use.
 */
export function trackMaterialTextures(material) {
  if (!material) return;
  for (const key of _TEX_MAPS) {
    const tex = material[key];
    if (tex?.isTexture) {
      _texRefCounts.set(tex, (_texRefCounts.get(tex) ?? 0) + 1);
    }
  }
}

function _releaseTexture(tex) {
  if (!tex?.isTexture) return;
  const count = (_texRefCounts.get(tex) ?? 1) - 1;
  if (count <= 0) {
    _texRefCounts.delete(tex);
    tex.dispose();
  } else {
    _texRefCounts.set(tex, count);
  }
}

function disposeMaterial(material) {
  if (!material) return;
  for (const key of _TEX_MAPS) {
    if (material[key]) _releaseTexture(material[key]);
  }
  material.dispose();
}

function purgeObject3D(object) {
  if (!object) return;

  object.traverse((node) => {
    if (node.geometry) {
      // Frees Three-Mesh-BVH spatial partition memory if present.
      if (typeof node.geometry.disposeBoundsTree === 'function') {
        node.geometry.disposeBoundsTree();
      }
      node.geometry.dispose();
    }

    if (node.material) {
      if (Array.isArray(node.material)) {
        node.material.forEach(disposeMaterial);
      } else {
        disposeMaterial(node.material);
      }
    }

    // Shadow map render targets on lights.
    if (node.shadow?.map) {
      node.shadow.map.dispose();
      node.shadow.map = null;
    }

    // InstancedMesh allocates its own GPU instanceMatrix / instanceColor buffers.
    if (node.isInstancedMesh && typeof node.dispose === 'function') {
      node.dispose();
    }

    // Skinned mesh skeletons hold their own GPU textures on some setups.
    if (node.skeleton?.boneTexture) {
      node.skeleton.boneTexture.dispose();
    }
  });

  object.parent?.remove(object);
}

// ---------------------------------------------------------------------------
// 4. The eliminator itself.
// ---------------------------------------------------------------------------
export const Disposer = {
  /**
   * Kill one entity, completely, once and for all.
   * Safe to call multiple times on the same entity.
   */
  eliminateEntity(entity) {
    if (!entity || entity._eliminated) return;
    entity._eliminated = true;
    entity.isDead = true;

    // -- Freeze physics/AI state immediately so nothing acts on it mid-teardown.
    if (entity.velocity) entity.velocity.set?.(0, 0, 0);

    const d = entity._disposables;

    // -- Cancel every timer this entity ever scheduled.
    if (d) {
      for (const id of d.timers) {
        clearTimeout(id);
        clearInterval(id);
      }
      d.timers.clear();

      // -- Rip off every event listener it attached.
      for (const { target, type, fn, opts } of d.listeners) {
        target.removeEventListener(type, fn, opts);
      }
      d.listeners.length = 0;

      // -- Run any bespoke cleanup the entity registered.
      for (const fn of d.customCleanup) {
        try { fn(); } catch (err) { console.warn('[Disposer] customCleanup error:', err); }
      }
      d.customCleanup.length = 0;
    }

    // Call standard entity.dispose() if present
    if (typeof entity.dispose === 'function') {
      try { entity.dispose(); } catch (err) { console.warn('[Disposer] entity.dispose error:', err); }
    }

    // -- Scrub every global registry that might still be holding a reference.
    // Some registries (physicsObjects, collidables, grabbables) store the
    // mesh directly rather than the entity instance, so both are scrubbed.
    const mesh = entity.mesh ?? entity.model ?? entity.object3D;
    for (const registry of GLOBAL_REGISTRIES()) {
      removeFromRegistry(registry, entity);
      if (mesh) removeFromRegistry(registry, mesh);
    }

    // -- Cullers manage their own membership; use their removal API rather
    //    than reaching into their internal arrays directly.
    for (const culler of CULLER_SYSTEMS()) {
      culler?.removeEntity?.(entity);
    }

    // -- Deep GPU/hierarchy purge (mesh, geometry, materials, textures, BVH).
    if (mesh?.isObject3D) purgeObject3D(mesh);
    else if (entity?.isObject3D) purgeObject3D(entity);
  },

  /** Recursive Three.js purge, exposed standalone for one-off meshes/props. */
  purgeObject3D,

  /**
   * Full engine teardown — call on returning to main menu / switching levels.
   * Takes references it needs rather than reaching for globals, so it stays testable.
   */
  purgeWorld({ scene, rafId, visualManager, allEntities = [] } = {}) {
    if (rafId) cancelAnimationFrame(rafId);

    for (const entity of [...allEntities]) {
      this.eliminateEntity(entity);
    }

    visualManager?.dispose?.(); // tear down EffectComposer passes/framebuffers

    // Clean up pooled projectile GPU resources if present
    if (window.WindBlade?.disposeAll) {
      window.WindBlade.disposeAll();
    }

    // Clean up Player HUD (DOM nodes, timers, damage vignettes) if present
    if (window.playerHud?.dispose) {
      try {
        window.playerHud.dispose();
      } catch (err) {
        console.warn('[Disposer] playerHud.dispose error:', err);
      }
      window.playerHud = null;
    }

    if (scene) {
      // Catch anything left in the scene graph that wasn't a tracked entity
      // (static props, decorations, stray lights).
      [...scene.children].forEach((child) => purgeObject3D(child));
    }
  },
};
