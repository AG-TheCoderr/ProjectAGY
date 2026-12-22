/**
 * ParticleIntegration — the thin facade Project A.G.Y. (or any game) wires up.
 *
 * WHAT THIS IS
 *   One call boots the whole particle stack against a canvas and hands back a
 *   small handle with everything a gameplay programmer needs: the system, the
 *   renderer, the five composed effects, a per-frame tick, and a single
 *   `dispose()` that releases CPU + GPU resources.
 *
 * WHAT THIS IS NOT
 *   Gameplay logic. The facade only forwards to `particle/`; every tuning
 *   decision lives in presets (`particle/ParticlePresets.js`) and effect
 *   choreographies (`particle/effects/*`). Nothing here knows what a sword or
 *   a teleport *is* — only that some code asked for `fire('swordSpark', …)`.
 *
 * IMPORT RULE
 *   `integration/` may import from `particle/` and from itself — never from
 *   game code, and `particle/` never imports from here. The bridge to game
 *   infrastructure (disposerV2) is duck-typed through DisposerAdapter, so the
 *   library stays usable with zero project files present.
 *
 * TYPICAL WIRING (see integration/README.md for main.js / Player.js /
 * Slash.js / Teleport.js paste-in snippets):
 *
 *   import { createParticleIntegration } from './integration/ParticleIntegration.js';
 *   const particles = createParticleIntegration({ canvas, disposer });
 *   // in the game loop:  particles.frame(dt, camera);
 *   // on hit:           particles.fire('swordSpark', { position: hitPoint, direction: normal });
 *   // on shutdown:      particles.dispose();
 */

import {
    ParticleSystem,
    WebGLParticleRenderer,
    SwordSpark,
    AirSlash,
    Teleport,
    Explosion,
    MagicBurst,
    DashJump,
} from './index.js';
import { DisposerAdapter } from './DisposerAdapter.js';

/** Effect classes exposed as lazy singletons on `handle.effects`. */
const EFFECT_CLASSES = {
    swordSpark: SwordSpark,
    airSlash: AirSlash,
    teleport: Teleport,
    explosion: Explosion,
    magicBurst: MagicBurst,
    dashJump: DashJump,
};

/** Default verb used by `handle.fire(name, …)` per effect. */
const DEFAULT_VERBS = {
    swordSpark: 'swing',     // (position, direction, power)
    airSlash: 'fire',        // (position, direction, opts)
    teleport: 'warp',        // (position, opts) — use dash(from, to) directly for trails
    explosion: 'detonate',   // (position, opts)
    magicBurst: 'cast',      // (position, opts)
    dashJump: 'leap',        // (position, direction, power)
};

const FALLBACK_DIRECTION = { x: 0, y: 0, z: 1 };

/** Normalise {x,y,z} | [x,y,z] | number[] into a plain object; null-safe. */
export function toVec3(v, fallback = null) {
    if (v == null) return fallback;
    if (typeof v === 'object' && !Array.isArray(v)) {
        if (typeof v.x === 'number' || typeof v.y === 'number' || typeof v.z === 'number') {
            return { x: v.x || 0, y: v.y || 0, z: v.z || 0 };
        }
        return fallback;
    }
    if (Array.isArray(v) && v.length >= 3) return { x: v[0], y: v[1], z: v[2] };
    return fallback;
}

/**
 * Boot the particle stack.
 *
 * @param {object} [options]
 * @param {HTMLCanvasElement} [options.canvas] canvas for the bundled WebGL2 renderer.
 * @param {WebGL2RenderingContext} [options.gl] existing context instead of a canvas.
 * @param {object|Function} [options.disposer] Project A.G.Y `core/disposerV2`
 *        instance (any registry shape — see DisposerAdapter). When omitted the
 *        adapter tracks teardowns itself and `handle.dispose()` runs them.
 * @param {number} [options.maxTotalParticles=60000] hard ceiling across emitters.
 * @param {object} [options.system] extra ParticleSystem options (groundY, wind…).
 * @param {object} [options.renderer] extra WebGLParticleRenderer options.
 * @param {object} [options.context] WebGL context attributes when creating from canvas.
 * @param {boolean} [options.effects=true] create the lazy effect singletons.
 * @param {number} [options.intensity=1] default effect intensity.
 * @param {string|number|number[]} [options.tint] default effect tint.
 * @returns {object} integration handle.
 */
export function createParticleIntegration(options = {}) {
    const adapter = DisposerAdapter.wrap(options.disposer ?? null);

    /* ---- GL context (renderer is optional: sim-only mode is valid) ---- */
    let gl = options.gl || null;
    if (!gl && options.canvas) {
        gl = options.canvas.getContext('webgl2', {
            alpha: true,
            antialias: false,
            depth: true,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: 'high-performance',
            ...options.context,
        });
    }

    /* ---- system ---- */
    const system = new ParticleSystem({
        maxTotalParticles: options.maxTotalParticles ?? 60000,
        disposer: adapter,
        ...options.system,
    });

    /* ---- renderer ---- */
    let renderer = null;
    if (gl) {
        renderer = new WebGLParticleRenderer(gl, options.renderer || {});
        system.addRenderer(renderer);
    }

    const defaults = {
        intensity: options.intensity ?? 1,
        tint: options.tint ?? null,
    };

    /* ---- lazy effect singletons (never pay for effects you don't use) ---- */
    const effects = {};
    const effectState = {};
    if (options.effects !== false) {
        for (const key of Object.keys(EFFECT_CLASSES)) {
            Object.defineProperty(effects, key, {
                configurable: true,
                enumerable: true,
                get() {
                    let fx = effectState[key];
                    if (!fx) {
                        fx = new EFFECT_CLASSES[key](system, {
                            autoDestroy: false,
                            autoPlay: false,
                            intensity: defaults.intensity,
                            tint: defaults.tint,
                        });
                        effectState[key] = fx;
                    }
                    return fx;
                },
            });
        }
    }

    let disposed = false;

    const handle = {
        /** The underlying engine objects, for advanced use. */
        system,
        renderer,
        gl,
        canvas: options.canvas || null,
        adapter,
        effects,

        /** Names available on `effects` / `fire()`. */
        effectNames: Object.keys(EFFECT_CLASSES),

        /**
         * Advance the simulation and draw. Call once per game frame.
         * @param {number} dt seconds, clamped by the system
         * @param {object} [camera] camera contract (viewProjection, position, …);
         *        falls back to `options.getCamera()` when omitted.
         */
        frame(dt, camera) {
            if (disposed) return 0;
            system.update(dt);
            const cam = camera || (typeof options.getCamera === 'function' ? options.getCamera() : null);
            if (cam && renderer) return system.render(cam);
            return 0;
        },

        /** update-only tick, for fixed-step loops that render elsewhere. */
        update(dt) { if (!disposed) system.update(dt); return handle; },

        /** draw-only pass, for loops that render after all systems update. */
        render(camera) {
            if (disposed || !renderer) return 0;
            const cam = camera || (typeof options.getCamera === 'function' ? options.getCamera() : null);
            return cam ? system.render(cam) : 0;
        },

        /**
         * Fire a composed effect with one verb.
         * @param {string} name key of `effects`
         * @param {object} [opts]
         * @param {{x,y,z}|number[]} [opts.position] world-space origin
         * @param {{x,y,z}|number[]} [opts.from] teleport-only start point
         * @param {{x,y,z}|number[]} [opts.to] teleport-only end point
         * @param {{x,y,z}|number[]} [opts.direction] aim for directional effects
         * @param {number} [opts.power] swordSpark strength (0..1+)
         * @param {string} [opts.verb] override the default verb
         * @returns {object|null} whatever the effect verb returned
         */
        fire(name, opts = {}) {
            if (disposed) return null;
            const fx = effects[name];
            if (!fx) throw new Error(`[ParticleIntegration] unknown effect "${name}"`);
            // The rig supplies reusable XYZ vectors on every footfall.
            if (name === 'dashJump' && (opts.verb === 'scuff' || opts.verb === 'takeoff') &&
                opts.position?.x != null && opts.direction?.x != null) {
                return fx[opts.verb](opts.position, opts.direction, opts.power);
            }
            const position = toVec3(opts.position, toVec3(opts.from, { x: 0, y: 0, z: 0 }));
            const direction = toVec3(opts.direction, FALLBACK_DIRECTION);

            if (name === 'teleport') {
                const from = toVec3(opts.from, position);
                const to = toVec3(opts.to, position);
                return fx.fire(from, to, opts);
            }
            const verb = opts.verb || DEFAULT_VERBS[name];
            if (name === 'swordSpark') return fx[verb](position, direction, opts.power ?? 1);
            if (name === 'airSlash') return fx[verb](position, direction, opts);
            if (name === 'dashJump') return fx[verb](position, direction, opts.power ?? 1, opts);
            return fx[verb](position, opts); // explosion / magicBurst
        },

        /**
         * Attach an effect (or emitter) to a moving entity.
         * @param {object} entity anything with a position the emitter can read
         * @param {string|object} what effect name, effect instance, or emitter
         * @param {object} [attachOpts] see ParticleEmitter.attachTo
         */
        attach(entity, what, attachOpts = {}) {
            if (disposed) return handle;
            const target = typeof what === 'string' ? effects[what] : what;
            if (!target) throw new Error('[ParticleIntegration] attach(): unknown target');
            target.attachTo(entity, attachOpts);
            return handle;
        },

        /** Move every live effect singleton to a world position. */
        setTarget(position) {
            const p = toVec3(position);
            if (!p) return handle;
            for (const key of Object.keys(effectState)) effectState[key].setPosition(p);
            return handle;
        },

        /** Scale counts/sizes/speeds of every effect (current + future). */
        setIntensity(v) {
            defaults.intensity = v;
            for (const key of Object.keys(effectState)) effectState[key].setIntensity(v);
            return handle;
        },

        /** Multiply into every effect's colours. */
        setTint(tint) {
            defaults.tint = tint;
            for (const key of Object.keys(effectState)) effectState[key].setTint(tint);
            return handle;
        },

        /** Combined stats for HUDs / tests. */
        stats() {
            return {
                system: system.stats(),
                renderer: renderer ? renderer.stats() : null,
                adapter: adapter.describe(),
            };
        },

        /**
         * Full teardown: effects → emitters → system → renderer → GPU buffers.
         * Also runs the adapter fallback list, so nothing survives even when
         * the host disposer never fires.
         */
        dispose() {
            if (disposed) return handle;
            disposed = true;
            for (const key of Object.keys(effectState)) {
                const fx = effectState[key];
                if (fx && typeof fx.dispose === 'function') { try { fx.dispose(); } catch { /* already gone */ } }
            }
            try { system.dispose(); } catch { /* already gone */ }
            adapter.disposeAll();
            return handle;
        },

        get disposed() { return disposed; },
    };

    /* If the host registry is callback/scope based, make sure OUR teardown
       runs with it even when the game forgets to call handle.dispose(). */
    adapter.onDispose(() => handle.dispose());

    return handle;
}

export { DisposerAdapter };
export default createParticleIntegration;
