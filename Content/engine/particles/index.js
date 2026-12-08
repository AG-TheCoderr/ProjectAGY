/**
 * particle/index.js — single import surface for the whole particle engine.
 *
 *   import { ParticleSystem, WebGLParticleRenderer, PresetRegistry } from './particle/index.js';
 *
 * The engine is deliberately dependency-free: nothing under `particle/` imports
 * anything from outside it, so this folder can be dropped into any project
 * (Project A.G.Y. included) or used completely standalone. Rendering is
 * pluggable — `WebGLParticleRenderer` is the bundled adapter, and
 * `RendererAdapter` is the contract any other backend must satisfy.
 *
 * Layer map (each layer only ever talks downward):
 *
 *   ParticleMath       seeded RNG, vec3/curve/gradient/noise kernels
 *   ParticleAccessor   callable-property accessors (the fluent API substrate)
 *   ParticlePool       SoA storage + slab allocator (CPU memory)
 *   Particle           reusable cursor over one pool slot
 *   ParticleMaterial   render state, textures, refcounted library (batching key)
 *   ParticleEmitter    simulation + emission (the unit of work)
 *   ParticleCommands   opcode table, pooled ring buffer, dispatcher
 *   ParticleSystem     ownership, update/render loop, batching
 *   ParticlePresets    named emitter configurations (data, no logic)
 *   effects/*          named choreographies built from emitters
 *   render/*           swappable GPU backends
 *
 * @module particle/index
 */

/* ---- core ---- */
export { ParticleSystem, registerWithDisposer } from './ParticleSystem.js';
export { ParticleEmitter, EmitterShape, Orientation, SortMode } from './ParticleEmitter.js';
export { Particle, ParticleCursorPool, ParticleSchema, PARTICLE_PROPERTIES, OPTIONAL_FEATURES } from './Particle.js';
export { ParticlePool, SlabAllocator, POOL_LAYOUT, FLOATS_PER_PARTICLE } from './ParticlePool.js';
export {
    ParticleMaterial, MaterialLibrary, TextureSource, TextureFactory,
    BlendMode, PROCEDURAL_TEXTURES, resolveBlendMode,
} from './ParticleMaterial.js';

/* ---- commands ---- */
export {
    ParticleCommand, CMD, commandName, CommandRecord, CommandBuffer, CommandDispatcher,
    PARTICLE_SCOPE, SYSTEM_SCOPE, CURVE_COMMANDS,
} from './ParticleCommands.js';

/* ---- presets ---- */
export {
    ParticlePresets, PresetRegistry, mergeConfig, cloneConfig,
    swordSpark, airSlash, teleport, magicBurst, explosion, explosionSmoke,
    dust, wind, impact, energy, ambient, embers, shockwave, rain, snow, footstep, flash, dashJump,
} from './ParticlePresets.js';

/* ---- effects ---- */
export {
    EffectBase, SwordSpark, AirSlash, Teleport, Explosion, MagicBurst, DashJump,
    EFFECTS, EFFECT_NAMES, createEffect,
} from './effects/index.js';

/* ---- renderers ---- */
export { RendererAdapter, ORIENTATION_CODE, cameraFromThree } from './render/RendererAdapter.js';
export { WebGLParticleRenderer } from './render/WebGLParticleRenderer.js';

/* ---- math (exported for demos, tools and custom emitters) ---- */
export {
    RNG, Curve1D, Gradient,
    noise3, seedNoise, curlNoise, cheapTurbulence,
    parseColor, hsvToRgb, basisFromDirection,
    mat4Identity, mat4Multiply, mat4Perspective, mat4LookAt,
    vRead, vSet, vCopy, vAdd, vSub, vScale, vDot, vLen, vLenSq,
    vNormalize, vCross, vLerp, vDistance,
    clamp, clamp01, lerp, smoothstep, invLerp,
    DEG2RAD, RAD2DEG, TAU, EPSILON,
} from './ParticleMath.js';

export { vec3, scalar, config, curve, gradient, describeSpec, valueOf } from './ParticleAccessor.js';

/* ---- defaults so `new ParticleSystem()` works with zero config ---- */
export { ParticleSystem as default } from './ParticleSystem.js';
