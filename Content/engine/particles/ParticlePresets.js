/**
 * ParticlePresets.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * PRESETS ARE DATA. Nothing here imports the simulation, the renderer or any
 * gameplay module — every entry is a plain configuration object that
 * `ParticleSystem.createEmitter()` can consume.
 *
 * That is the whole point of the split: the core engine stays generic, and a
 * "sword spark" is just numbers. Swap the texture for your own
 * `slash_spark.png` and the preset still works, because the preset never
 * touches GPU code.
 *
 * Units are metres and seconds. Gravity defaults to -9.81 on Y.
 *
 * Every factory returns a FRESH, deeply-cloned object, so two emitters created
 * from the same preset can never alias each other's config.
 *
 * @module particle/ParticlePresets
 */

import { TAU } from './ParticleMath.js';

/* -------------------------------------------------------------------------- */
/* Config utilities                                                            */
/* -------------------------------------------------------------------------- */

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
    && !(v instanceof Float32Array) && !(v instanceof Uint8Array);

/**
 * Deep-merge `overrides` onto `base` (returns a new object; never mutates).
 * Arrays are replaced wholesale — that is what you want for curve keyframes.
 */
export function mergeConfig(base, overrides) {
    if (!overrides) return cloneConfig(base);
    if (!base) return cloneConfig(overrides);
    const out = cloneConfig(base);
    for (const key of Object.keys(overrides)) {
        const v = overrides[key];
        if (isPlainObject(v) && isPlainObject(out[key])) out[key] = mergeConfig(out[key], v);
        else out[key] = cloneConfig(v);
    }
    return out;
}

export function cloneConfig(value) {
    if (Array.isArray(value)) return value.map(cloneConfig);
    if (isPlainObject(value)) {
        const out = {};
        for (const k of Object.keys(value)) out[k] = cloneConfig(value[k]);
        return out;
    }
    return value;
}

/* -------------------------------------------------------------------------- */
/* Registry                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Name → factory. `ParticleSystem.createEmitter('swordSpark')` resolves
 * through here, and gameplay code can register its own presets at boot.
 */
export const PresetRegistry = {
    /** @type {Map<string, Function>} */
    _factories: new Map(),
    /** @type {Map<string, string[]>} */
    _aliases: new Map(),

    register(name, factory, aliases = []) {
        if (typeof factory !== 'function') {
            const config = cloneConfig(factory);
            factory = () => cloneConfig(config);
        }
        this._factories.set(name, factory);
        for (const a of aliases) {
            const list = this._aliases.get(a) || [];
            list.push(name);
            this._aliases.set(a, list);
        }
        return this;
    },

    unregister(name) {
        this._factories.delete(name);
        for (const [alias, list] of this._aliases) {
            const i = list.indexOf(name);
            if (i >= 0) list.splice(i, 1);
        }
        return this;
    },

    has(name) {
        return this._factories.has(name) || this._resolveAlias(name) !== null;
    },

    _resolveAlias(name) {
        const list = this._aliases.get(name);
        for (let i = 0; list && i < list.length; i++) {
            if (this._factories.has(list[i])) return list[i];
        }
        // Case-insensitive fallback so "SwordSpark" and "sword_spark" both work.
        const lower = String(name).toLowerCase();
        for (const key of this._factories.keys()) {
            if (key.toLowerCase() === lower) return key;
        }
        const normalized = lower.replace(/[_\-\s]/g, '');
        for (const key of this._factories.keys()) {
            if (key.toLowerCase().replace(/[_\-\s]/g, '') === normalized) return key;
        }
        return null;
    },

    /** Build a fresh config, optionally merged with overrides. */
    create(name, overrides) {
        const factory = this._factories.get(name);
        if (factory) return mergeConfig(factory(), overrides);
        const resolved = this._resolveAlias(name);
        if (resolved) return mergeConfig(this._factories.get(resolved)(), overrides);
        return null;
    },

    /** Raw factory, without cloning — for inspection/tools. */
    factory(name) {
        return this._factories.get(name) || this._factories.get(this._resolveAlias(name)) || null;
    },

    list() { return [...this._factories.keys()].sort(); },

    clear() { this._factories.clear(); this._aliases.clear(); return this; },
};

/* -------------------------------------------------------------------------- */
/* Presets                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Sword sparks — a tight forward cone of stretched, additive streaks that die
 * in a third of a second. Attach to the blade and fire on the swing frame.
 */
export function swordSpark(overrides) {
    return mergeConfig({
        name: 'swordSpark',
        shape: { type: 'cone', radius: 0.02, angle: 26, arc: 360, alignToDirection: false, randomDirection: 0.35 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 24, cycles: 1 }],
        duration: 0.6,
        loop: false,
        maxParticles: 256,

        lifetime: [0.16, 0.38],
        speed: [3.2, 7.5],
        size: [0.035, 0.085],
        rotation: [0, TAU],
        rotationSpeed: [-9, 9],
        alpha: 1,
        drag: 4.5,
        gravity: -3.2,
        acceleration: { x: 0, y: 0, z: 0 },

        sizeOverLife: [0.35, 1.25, 0.85, 0],
        alphaOverLife: [1, 0.95, 0.45, 0],
        colorOverLife: ['#ffffff', '#fff3c4', '#ffb347', '#ff5a1f'],
        colorVariance: 0.08,

        randomize: { position: 0.015, velocity: 1.1, scale: 0.45, rotation: TAU },

        material: { name: 'swordSpark', texture: 'spark', blendMode: 'add', sizeScale: 1 },
        orientation: 'stretch',
        stretchScale: 0.055,
        maxStretch: 3.2,
        sortMode: 'none',
        renderLayer: 10,
    }, overrides);
}

/**
 * Air slash — a crescent that sweeps outward, grows, and dissolves.
 * Uses `horizontal`-facing arc emission so it reads as a blade of air.
 */
export function airSlash(overrides) {
    return mergeConfig({
        name: 'airSlash',
        shape: { type: 'ring', radius: 0.05, radius2: 0.12, arc: 150, alignToDirection: false },
        emissionRate: 0,
        bursts: [{ time: 0, count: 18, cycles: 1 }],
        duration: 0.8,
        loop: false,
        maxParticles: 192,

        lifetime: [0.24, 0.42],
        speed: [7.5, 13],
        size: [0.35, 0.75],
        rotation: [-0.35, 0.35],
        rotationSpeed: [-1.6, 1.6],
        alpha: 0.9,
        drag: 3.2,
        gravity: 0,

        sizeOverLife: [0.35, 1.15, 1.35, 0.9],
        alphaOverLife: [0, 0.95, 0.5, 0],
        colorOverLife: ['#ffffff', '#dff3ff', '#8fd0ff', '#3f7fd6'],

        randomize: { position: 0.03, velocity: 1.6, scale: 0.3 },

        material: { name: 'airSlash', texture: 'slash', blendMode: 'add', sizeScale: 1 },
        orientation: 'aligned',
        sortMode: 'none',
        renderLayer: 11,
    }, overrides);
}

/**
 * Teleport — inward-spiralling motes that collapse on the origin and shoot up.
 * The multi-layer version (imploding ring + column + flash) lives in
 * effects/Teleport.js; this preset is the single-emitter core.
 */
export function teleport(overrides) {
    return mergeConfig({
        name: 'teleport',
        shape: { type: 'ring', radius: 0.9, radius2: 1.35, arc: 360, edgeOnly: false },
        emissionRate: 0,
        bursts: [
            { time: 0, count: 60, cycles: 1 },
            { time: 0.06, count: 40, cycles: 1 },
        ],
        duration: 1.1,
        loop: false,
        maxParticles: 320,

        lifetime: [0.34, 0.62],
        speed: [0.4, 1.1],
        size: [0.05, 0.13],
        rotation: [0, TAU],
        rotationSpeed: [-4, 4],
        alpha: 1,
        drag: 0.35,
        gravity: 0,
        acceleration: { x: 0, y: 3.2, z: 0 },

        // Pull everything to the origin, then fling it upward.
        forceFields: [{ type: 'attract', follow: true, radius: 2.6, strength: 26, falloff: 1.4 }],

        sizeOverLife: [0.5, 1.15, 0.9, 0],
        alphaOverLife: [0, 1, 0.85, 0],
        colorOverLife: ['#eaf6ff', '#7cc7ff', '#6a5cff', '#2a1a6b'],

        turbulence: { strength: 1.4, scale: 1.1, speed: 1.6 },
        randomize: { position: 0.12, velocity: 0.5, scale: 0.5 },

        material: { name: 'teleport', texture: 'flare', blendMode: 'add', softParticles: true },
        orientation: 'stretch',
        stretchScale: 0.05,
        maxStretch: 2.4,
        sortMode: 'none',
        renderLayer: 12,
    }, overrides);
}

/**
 * Magic burst — an expanding shell of soft flares with a colour ramp.
 */
export function magicBurst(overrides) {
    return mergeConfig({
        name: 'magicBurst',
        shape: { type: 'shell', radius: 0.08, alignToDirection: true, randomDirection: 0.1 },
        emissionRate: 0,
        bursts: [
            { time: 0, count: 70, cycles: 1 },
            { time: 0.09, count: 34, cycles: 1 },
        ],
        duration: 1.4,
        loop: false,
        maxParticles: 384,

        lifetime: [0.5, 1.05],
        speed: [2.4, 5.2],
        size: [0.09, 0.22],
        rotation: [0, TAU],
        rotationSpeed: [-2.5, 2.5],
        alpha: 1,
        drag: 2.1,
        gravity: 0.6,

        sizeOverLife: [0.3, 1.0, 1.25, 0.6, 0],
        alphaOverLife: [0, 1, 0.8, 0.3, 0],
        colorOverLife: ['#ffffff', '#a8f0ff', '#7b6bff', '#c04bff', '#2a0b45'],

        turbulence: { strength: 0.9, scale: 0.9, speed: 1.1 },
        randomize: { position: 0.04, velocity: 0.9, scale: 0.55 },

        trail: { enabled: true, length: 5, width: 0.05, interval: 1 / 45, falloff: 2, widthFalloff: 1.2 },

        material: { name: 'magicBurst', texture: 'flare', blendMode: 'add', softParticles: true },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 12,
    }, overrides);
}

/**
 * Explosion — fireball core + sparks in one emitter. The layered version
 * (smoke, shockwave, debris, light flash) lives in effects/Explosion.js.
 */
export function explosion(overrides) {
    return mergeConfig({
        name: 'explosion',
        shape: { type: 'sphere', radius: 0.18, alignToDirection: true, randomDirection: 0.25 },
        emissionRate: 0,
        bursts: [
            { time: 0, count: 90, cycles: 1 },
            { time: 0.05, count: 50, cycles: 1 },
            { time: 0.14, count: 30, cycles: 1 },
        ],
        duration: 2.2,
        loop: false,
        maxParticles: 640,

        lifetime: [0.42, 1.15],
        speed: [3.5, 9.5],
        size: [0.3, 0.85],
        rotation: [0, TAU],
        rotationSpeed: [-2.2, 2.2],
        alpha: 1,
        drag: 2.6,
        gravity: 1.4,

        sizeOverLife: [0.35, 1.0, 1.45, 1.7, 1.2],
        alphaOverLife: [0, 1, 0.75, 0.28, 0],
        colorOverLife: ['#ffffff', '#ffe9a8', '#ff9a2e', '#e03a12', '#3a2018'],

        turbulence: { strength: 2.6, scale: 0.7, speed: 2.2 },
        randomize: { position: 0.1, velocity: 2.2, scale: 0.5 },

        material: { name: 'explosion', texture: 'ember', blendMode: 'add' },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 9,
    }, overrides);
}

/**
 * Explosion smoke — dark, buoyant, flipbook-animated. Pair with `explosion()`.
 */
export function explosionSmoke(overrides) {
    return mergeConfig({
        name: 'explosionSmoke',
        shape: { type: 'sphere', radius: 0.3, alignToDirection: true },
        emissionRate: 0,
        bursts: [{ time: 0.06, count: 26, cycles: 1 }],
        duration: 3.2,
        loop: false,
        maxParticles: 192,

        lifetime: [1.5, 3.0],
        speed: [0.8, 2.4],
        size: [0.9, 1.9],
        rotation: [0, TAU],
        rotationSpeed: [-0.7, 0.7],
        alpha: 0.75,
        drag: 1.5,
        gravity: 1.1,

        sizeOverLife: [0.45, 0.9, 1.25, 1.5],
        alphaOverLife: [0, 0.7, 0.55, 0.25, 0],
        colorOverLife: ['#6b5a4e', '#4a4038', '#2c2622', '#141110'],

        turbulence: { strength: 1.1, scale: 0.35, speed: 0.55 },
        randomize: { velocity: 0.6, scale: 0.45, rotation: TAU },

        material: {
            name: 'explosionSmoke',
            texture: { name: 'smoke', url: null },
            blendMode: 'normal',
            opacity: 0.85,
            softParticles: true,
        },
        texture: 'smoke',
        orientation: 'billboard',
        sortMode: 'back',
        renderLayer: 4,
    }, overrides);
}

/**
 * Dust — low, slow, ground-hugging motes kicked up by footsteps and landings.
 */
export function dust(overrides) {
    return mergeConfig({
        name: 'dust',
        shape: { type: 'circle', radius: 0.28, arc: 360 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 16, cycles: 1 }],
        duration: 2.4,
        loop: false,
        maxParticles: 160,

        lifetime: [0.8, 1.9],
        speed: [0.35, 1.35],
        size: [0.16, 0.42],
        rotation: [0, TAU],
        rotationSpeed: [-1.1, 1.1],
        alpha: 0.5,
        drag: 2.2,
        gravity: 0.35,

        sizeOverLife: [0.4, 0.85, 1.2, 1.35],
        alphaOverLife: [0, 0.55, 0.45, 0.15, 0],
        colorOverLife: ['#cbbfa8', '#a89a83', '#7d7263'],

        turbulence: { strength: 0.55, scale: 0.8, speed: 0.7 },
        randomize: { position: 0.06, velocity: 0.45, scale: 0.6 },

        material: { name: 'dust', texture: 'cloud', blendMode: 'normal', opacity: 0.65, softParticles: true },
        orientation: 'billboard',
        sortMode: 'back',
        renderLayer: 3,
    }, overrides);
}

/**
 * Wind — long, fast, nearly invisible streaks that sell air movement.
 * Continuous, so leave it looping on a large box around the play area.
 */
export function wind(overrides) {
    return mergeConfig({
        name: 'wind',
        shape: { type: 'box', scale: { x: 14, y: 5, z: 14 } },
        emissionRate: 26,
        duration: Infinity,
        loop: true,
        maxParticles: 420,

        lifetime: [1.1, 2.4],
        speed: [7, 15],
        size: [0.03, 0.09],
        rotation: [0, TAU],
        rotationSpeed: 0,
        alpha: 0.35,
        drag: 0.15,
        gravity: 0.05,
        wind: { x: 3.5, y: 0.2, z: 0.6, mode: 'add' },

        sizeOverLife: [0.2, 1, 1, 0.3],
        alphaOverLife: [0, 0.55, 0.5, 0],

        turbulence: { strength: 0.9, scale: 0.22, speed: 0.9 },
        randomize: { position: 0.2, velocity: 1.2, scale: 0.7 },

        material: { name: 'wind', texture: 'streak', blendMode: 'add', opacity: 0.7 },
        orientation: 'stretch',
        stretchScale: 0.14,
        maxStretch: 9,
        sortMode: 'none',
        renderLayer: 2,
    }, overrides);
}

/**
 * Impact — the generic "something hit something" puff: a ring plus sparks
 * fired back along the surface normal. Point `direction` at the normal.
 */
export function impact(overrides) {
    return mergeConfig({
        name: 'impact',
        shape: { type: 'cone', radius: 0.01, angle: 42, randomDirection: 0.3 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 20, cycles: 1 }],
        duration: 0.7,
        loop: false,
        maxParticles: 192,

        lifetime: [0.14, 0.4],
        speed: [2.2, 6.0],
        size: [0.03, 0.09],
        rotation: [0, TAU],
        rotationSpeed: [-12, 12],
        alpha: 1,
        drag: 5.5,
        gravity: -6.5,

        sizeOverLife: [0.5, 1.2, 0.7, 0],
        alphaOverLife: [1, 0.85, 0.35, 0],
        colorOverLife: ['#ffffff', '#ffe6a3', '#ff9d3c'],

        collision: { enabled: true, groundY: 0, bounce: 0.35, friction: 0.45, radius: 0.01, dieOnRest: 0.35 },
        randomize: { position: 0.01, velocity: 1.0, scale: 0.5 },

        material: { name: 'impact', texture: 'spark', blendMode: 'add' },
        orientation: 'stretch',
        stretchScale: 0.05,
        maxStretch: 2.4,
        sortMode: 'none',
        renderLayer: 10,
    }, overrides);
}

/**
 * Glowing energy — a slow, breathing orb of motes held together by an
 * attractor. Perfect for charges, cores, held spells and pickups.
 */
export function energy(overrides) {
    return mergeConfig({
        name: 'energy',
        shape: { type: 'shell', radius: 0.42, alignToDirection: true },
        emissionRate: 55,
        duration: Infinity,
        loop: true,
        maxParticles: 384,

        lifetime: [0.9, 1.7],
        speed: [0.25, 0.85],
        size: [0.05, 0.14],
        rotation: [0, TAU],
        rotationSpeed: [-2, 2],
        alpha: 1,
        drag: 0.9,
        gravity: 0,
        forceFields: [{ type: 'vortex', follow: true, radius: 1.4, strength: 3.4, falloff: 1.6 }],

        sizeOverLife: [0.2, 1, 1.15, 0.4, 0],
        alphaOverLife: [0, 0.95, 0.85, 0.35, 0],
        colorOverLife: ['#ffffff', '#b6f5ff', '#4aa8ff', '#1b3fa8'],

        noise: { enabled: true, strength: 1.1, scale: 1.4, speed: 0.9, quality: 'curl' },
        randomize: { position: 0.05, velocity: 0.3, scale: 0.55 },

        trail: { enabled: true, length: 7, width: 0.035, interval: 1 / 50, falloff: 2.2, widthFalloff: 1.3 },

        material: { name: 'energy', texture: 'glow', blendMode: 'add', softParticles: true },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 12,
    }, overrides);
}

/**
 * Environmental particles — floating motes for a whole room. Cheap, looping,
 * one emitter covers a large volume.
 */
export function ambient(overrides) {
    return mergeConfig({
        name: 'ambient',
        shape: { type: 'box', scale: { x: 22, y: 9, z: 22 } },
        emissionRate: 14,
        duration: Infinity,
        loop: true,
        maxParticles: 460,

        lifetime: [4, 9],
        speed: [0.05, 0.28],
        size: [0.015, 0.055],
        rotation: [0, TAU],
        rotationSpeed: [-0.5, 0.5],
        alpha: 0.55,
        drag: 0.6,
        gravity: -0.05,

        sizeOverLife: [0, 0.7, 1, 0.8, 0],
        alphaOverLife: [0, 0.65, 0.6, 0.3, 0],
        colorOverLife: ['#fff6d8', '#ffe9b0', '#c9d8ff'],

        turbulence: { strength: 0.32, scale: 0.18, speed: 0.35 },
        randomize: { position: 0.4, velocity: 0.12, scale: 0.8 },

        material: { name: 'ambient', texture: 'glow', blendMode: 'add', opacity: 0.8 },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 1,
    }, overrides);
}

/**
 * Rising embers — campfires, torches, burning debris.
 */
export function embers(overrides) {
    return mergeConfig({
        name: 'embers',
        shape: { type: 'circle', radius: 0.35, arc: 360 },
        emissionRate: 22,
        duration: Infinity,
        loop: true,
        maxParticles: 260,

        lifetime: [1.2, 2.8],
        speed: [0.5, 1.6],
        size: [0.02, 0.07],
        rotation: [0, TAU],
        rotationSpeed: [-3, 3],
        alpha: 1,
        drag: 0.8,
        gravity: 1.25,

        sizeOverLife: [0.4, 1, 0.9, 0.2, 0],
        alphaOverLife: [0, 1, 0.75, 0.2, 0],
        colorOverLife: ['#fff2b0', '#ffab3d', '#ff5f1f', '#8c2a0c'],

        turbulence: { strength: 1.25, scale: 0.55, speed: 1.4 },
        randomize: { position: 0.08, velocity: 0.35, scale: 0.7 },

        material: { name: 'embers', texture: 'ember', blendMode: 'add' },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 8,
    }, overrides);
}

/**
 * Shockwave — a flat, fast-expanding ring. Point `direction` along +Y.
 */
export function shockwave(overrides) {
    return mergeConfig({
        name: 'shockwave',
        shape: { type: 'ring', radius: 0.12, radius2: 0.2, arc: 360 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 44, cycles: 1 }],
        duration: 0.9,
        loop: false,
        maxParticles: 96,

        lifetime: [0.3, 0.5],
        speed: [8, 13],
        size: [0.22, 0.42],
        rotation: [0, TAU],
        alpha: 0.9,
        drag: 3.4,
        gravity: 0,

        sizeOverLife: [0.6, 1.1, 1.4, 1.6],
        alphaOverLife: [0.9, 0.55, 0.2, 0],
        colorOverLife: ['#ffffff', '#cfe8ff', '#6f9fd8'],

        material: { name: 'shockwave', texture: 'glow', blendMode: 'add' },
        orientation: 'horizontal',
        sortMode: 'none',
        renderLayer: 6,
    }, overrides);
}

/**
 * Rain — stretched streaks falling from a box overhead, with ground collision.
 */
export function rain(overrides) {
    return mergeConfig({
        name: 'rain',
        shape: { type: 'box', scale: { x: 26, y: 0.4, z: 26 } },
        emissionRate: 320,
        duration: Infinity,
        loop: true,
        maxParticles: 1400,

        lifetime: [0.9, 1.5],
        speed: [16, 24],
        size: [0.012, 0.03],
        alpha: 0.45,
        drag: 0.02,
        gravity: -14,
        direction: { x: 0.12, y: -1, z: 0.05 },
        wind: { x: 2.2, y: 0, z: 0.4, mode: 'add' },

        sizeOverLife: 1,
        alphaOverLife: [0, 0.8, 0.8, 0],
        colorOverLife: ['#dfeaff', '#a9c4e8'],
        randomize: { position: 0.1, scale: 0.5 },

        collision: { enabled: true, groundY: 0, bounce: 0, friction: 1, radius: 0, dieOnRest: 0.01 },

        material: { name: 'rain', texture: 'streak', blendMode: 'add', opacity: 0.75 },
        orientation: 'stretch',
        stretchScale: 0.09,
        maxStretch: 8,
        sortMode: 'none',
        renderLayer: 5,
    }, overrides);
}

/**
 * Snow — slow, drifting, collision-free crystals.
 */
export function snow(overrides) {
    return mergeConfig({
        name: 'snow',
        shape: { type: 'box', scale: { x: 26, y: 0.4, z: 26 } },
        emissionRate: 55,
        duration: Infinity,
        loop: true,
        maxParticles: 700,

        lifetime: [5, 9],
        speed: [0.5, 1.2],
        size: [0.03, 0.09],
        rotation: [0, TAU],
        rotationSpeed: [-1.4, 1.4],
        alpha: 0.9,
        drag: 1.1,
        gravity: -0.55,
        direction: { x: 0, y: -1, z: 0 },

        sizeOverLife: 1,
        alphaOverLife: [0, 0.9, 0.9, 0],
        turbulence: { strength: 0.85, scale: 0.28, speed: 0.75 },
        randomize: { position: 0.2, velocity: 0.25, scale: 0.6 },

        material: { name: 'snow', texture: 'crystal', blendMode: 'add', opacity: 0.85 },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 5,
    }, overrides);
}

/**
 * Footstep puff — tiny dust burst at ground level.
 */
export function footstep(overrides) {
    return mergeConfig(dust({
        name: 'footstep',
        shape: { type: 'circle', radius: 0.09, arc: 360 },
        bursts: [{ time: 0, count: 7, cycles: 1 }],
        duration: 1.1,
        maxParticles: 48,
        lifetime: [0.4, 0.85],
        speed: [0.25, 0.8],
        size: [0.08, 0.2],
        alpha: 0.4,
    }), overrides);
}

/**
 * Muzzle / cast flash — a very short, very bright forward cone.
 */
export function flash(overrides) {
    return mergeConfig({
        name: 'flash',
        shape: { type: 'cone', radius: 0.02, angle: 34, randomDirection: 0.2 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 12, cycles: 1 }],
        duration: 0.25,
        loop: false,
        maxParticles: 64,

        lifetime: [0.06, 0.16],
        speed: [5, 11],
        size: [0.16, 0.42],
        rotation: [0, TAU],
        alpha: 1,
        drag: 7,
        gravity: 0,

        sizeOverLife: [0.6, 1.3, 0.8, 0],
        alphaOverLife: [1, 0.7, 0.2, 0],
        colorOverLife: ['#ffffff', '#fff0b8', '#ffab3d'],

        material: { name: 'flash', texture: 'flare', blendMode: 'add' },
        orientation: 'billboard',
        sortMode: 'none',
        renderLayer: 13,
    }, overrides);
}

/**
 * Dash jump — supersonic kinetic ground blast, slipstream needles & wake sparks.
 */
export function dashJump(overrides) {
    return mergeConfig({
        name: 'dashJump',
        shape: { type: 'cone', angle: 25, radius: 0.35 },
        emissionRate: 0,
        bursts: [{ time: 0, count: 42, cycles: 1 }],
        duration: 0.55,
        loop: false,
        maxParticles: 160,

        lifetime: [0.18, 0.35],
        speed: [14, 24],
        size: [0.06, 0.18],
        rotation: [0, TAU],
        alpha: 0.95,
        drag: 2.2,
        gravity: -1.0,

        sizeOverLife: [0.4, 1.25, 0.9, 0],
        alphaOverLife: [0, 1, 0.7, 0],
        colorOverLife: ['#ffffff', '#a5f3fc', '#38bdf8', '#0284c7'],

        randomize: { position: 0.05, velocity: 1.2, scale: 0.4 },

        material: { name: 'dashJump', texture: 'streak', blendMode: 'add', sizeScale: 1 },
        orientation: 'stretch',
        stretchScale: 0.12,
        maxStretch: 5.5,
        sortMode: 'none',
        renderLayer: 12,
    }, overrides);
}

/* -------------------------------------------------------------------------- */
/* Public surface                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The API named in the brief. Every entry returns a fresh config object.
 *
 * ```js
 * system.createEmitter(ParticlePresets.swordSpark());
 * system.createEmitter(ParticlePresets.dust({ emissionRate: 40 }));  // + overrides
 * ```
 */
export const ParticlePresets = {
    swordSpark,
    airSlash,
    teleport,
    magicBurst,
    explosion,
    explosionSmoke,
    dust,
    wind,
    impact,
    energy,
    ambient,
    embers,
    shockwave,
    rain,
    snow,
    footstep,
    flash,
    dashJump,

    /** Register a custom preset under a name usable by `createEmitter('mine')`. */
    register(name, factoryOrConfig, aliases = []) {
        PresetRegistry.register(name, factoryOrConfig, aliases);
        ParticlePresets[name] = typeof factoryOrConfig === 'function'
            ? (overrides) => mergeConfig(factoryOrConfig(), overrides)
            : (overrides) => mergeConfig(factoryOrConfig, overrides);
        return ParticlePresets;
    },

    /** Look a preset up by name (alias- and case-insensitive). */
    get(name, overrides) { return PresetRegistry.create(name, overrides); },

    has(name) { return PresetRegistry.has(name); },

    list() { return PresetRegistry.list(); },

    mergeConfig,
    cloneConfig,
};

/* Register every built-in so `createEmitter('explosion')` works. */
const BUILT_IN = {
    swordSpark: [swordSpark, ['sword_slash', 'swordSlash', 'sword-spark', 'sword_spark', 'spark', 'bladespark']],
    airSlash: [airSlash, ['air_slash', 'air-slash', 'slash', 'windslash']],
    teleport: [teleport, ['teleport', 'blink', 'warp', 'dash']],
    magicBurst: [magicBurst, ['magic_burst', 'magic', 'spellburst', 'burst']],
    explosion: [explosion, ['explode', 'boom', 'detonation']],
    explosionSmoke: [explosionSmoke, ['smoke_plume', 'smoke']],
    dust: [dust, ['dustpuff', 'puff']],
    wind: [wind, ['windstream', 'gust', 'air']],
    impact: [impact, ['hit', 'hitspark', 'clash']],
    energy: [energy, ['glow', 'glowingenergy', 'core', 'charge']],
    ambient: [ambient, ['environment', 'environmental', 'motes', 'floaters']],
    embers: [embers, ['ember', 'fire', 'flame']],
    shockwave: [shockwave, ['shockring', 'ring', 'wave']],
    rain: [rain, ['rainfall']],
    snow: [snow, ['snowfall']],
    footstep: [footstep, ['step', 'footprint']],
    flash: [flash, ['muzzle', 'muzzleflash', 'castflash']],
    dashJump: [dashJump, ['dash_jump', 'dashjump', 'leap', 'sonicjump', 'dash_leap']],
};

for (const name of Object.keys(BUILT_IN)) {
    const [factory, aliases] = BUILT_IN[name];
    PresetRegistry.register(name, factory, aliases);
}

export default ParticlePresets;
