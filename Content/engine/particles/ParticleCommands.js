/**
 * ParticleCommands.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * The command vocabulary of the particle engine.
 *
 * Everything in the system can be driven two ways:
 *
 *   1. IMMEDIATE (default) — `system.dispatch(CMD.SET_POSITION, emitter, x, y, z)`
 *      applies straight away. Zero allocation, zero queueing.
 *
 *   2. DEFERRED — `system.record = true` pushes the same call into a
 *      pre-allocated ring buffer of command records which is flushed at the
 *      start of `system.update()`. Useful for replay, networking, or driving
 *      effects from a data file / timeline.
 *
 * Command records are POOLED: the ring buffer is allocated once at a fixed
 * capacity and records are reused forever. No object is created per command.
 *
 * @module particle/ParticleCommands
 */

/* -------------------------------------------------------------------------- */
/* Command identifiers                                                         */
/* -------------------------------------------------------------------------- */

export const ParticleCommand = Object.freeze({
    /* --- particle lifecycle ------------------------------------------------ */
    CREATE_PARTICLE: 1,
    DELETE_PARTICLE: 2,
    CLEAR_PARTICLES: 3,

    /* --- per-particle state ------------------------------------------------ */
    SET_POSITION: 10,
    SET_ROTATION: 11,
    SET_SCALE: 12,
    SET_COLOR: 13,
    SET_ALPHA: 14,
    SET_VELOCITY: 15,
    SET_ACCELERATION: 16,
    SET_GRAVITY: 17,
    SET_LIFETIME: 18,
    SET_SIZE: 19,
    SET_SIZE_OVER_LIFE: 20,
    SET_ALPHA_OVER_LIFE: 21,
    SET_COLOR_OVER_LIFE: 22,

    /* --- emitter shape / emission ------------------------------------------ */
    SET_EMITTER_POSITION: 30,
    SET_EMITTER_DIRECTION: 31,
    SET_EMITTER_RADIUS: 32,
    SET_EMISSION_RATE: 33,
    SET_BURST: 34,
    SET_MAX_PARTICLES: 35,
    SET_LOOP: 36,
    SET_PLAYBACK_SPEED: 37,
    SET_SHAPE: 38,
    SET_DURATION: 39,
    SET_SIMULATION_SPACE: 40,

    /* --- material / render -------------------------------------------------- */
    SET_TEXTURE: 50,
    SET_MATERIAL: 51,
    SET_BLEND_MODE: 52,
    SET_SORT_MODE: 53,
    SET_ORIENTATION: 54,
    SET_RENDER_LAYER: 55,

    /* --- trails ------------------------------------------------------------- */
    SET_TRAIL: 60,
    SET_TRAIL_LENGTH: 61,
    SET_TRAIL_WIDTH: 62,

    /* --- forces ------------------------------------------------------------- */
    SET_DRAG: 70,
    SET_TURBULENCE: 71,
    SET_NOISE: 72,
    SET_WIND: 73,
    SET_FORCE_FIELD: 74,

    /* --- collision ---------------------------------------------------------- */
    SET_COLLISION: 80,
    SET_BOUNCE: 81,
    SET_FRICTION: 82,

    /* --- randomization ------------------------------------------------------ */
    SET_RANDOM_POSITION: 90,
    SET_RANDOM_VELOCITY: 91,
    SET_RANDOM_ROTATION: 92,
    SET_RANDOM_SCALE: 93,
    SET_RANDOM_COLOR: 94,
    SET_RANDOM_LIFETIME: 95,
    SET_SEED: 96,

    /* --- attachment --------------------------------------------------------- */
    ATTACH_TO_ENTITY: 100,
    DETACH_FROM_ENTITY: 101,

    /* --- transport ---------------------------------------------------------- */
    PLAY_PARTICLES: 110,
    PAUSE_PARTICLES: 111,
    STOP_PARTICLES: 112,
    RESET_PARTICLES: 113,

    /* --- ticking ------------------------------------------------------------ */
    UPDATE_PARTICLE: 120,
    UPDATE_EMITTER: 121,

    /* --- teardown ----------------------------------------------------------- */
    DESTROY_EMITTER: 130,

    /* --- system level ------------------------------------------------------- */
    CREATE_EMITTER: 140,
    SET_TIME_SCALE: 141,
    SET_GLOBAL_WIND: 142,
    SET_GLOBAL_GRAVITY: 143,
    SET_MAX_TOTAL_PARTICLES: 144,
    CLEAR_ALL: 145,
});

/** Short alias, matching the brief's naming. */
export const CMD = ParticleCommand;

/** Reverse lookup table for logging / debugging (`commandName(34) → "SET_BURST"`). */
const _names = new Map();
for (const key of Object.keys(ParticleCommand)) _names.set(ParticleCommand[key], key);
export function commandName(op) {
    return _names.get(op) || `UNKNOWN(${op})`;
}

/** Commands that target a single particle rather than an emitter. */
export const PARTICLE_SCOPE = new Set([
    CMD.CREATE_PARTICLE, CMD.DELETE_PARTICLE, CMD.SET_POSITION, CMD.SET_ROTATION,
    CMD.SET_SCALE, CMD.SET_COLOR, CMD.SET_ALPHA, CMD.SET_VELOCITY, CMD.SET_ACCELERATION,
    CMD.SET_GRAVITY, CMD.SET_LIFETIME, CMD.SET_SIZE, CMD.UPDATE_PARTICLE,
]);

/** Commands that apply to the whole system rather than one emitter. */
export const SYSTEM_SCOPE = new Set([
    CMD.SET_TIME_SCALE, CMD.SET_GLOBAL_WIND, CMD.SET_GLOBAL_GRAVITY,
    CMD.SET_MAX_TOTAL_PARTICLES, CMD.CLEAR_ALL, CMD.CREATE_EMITTER,
]);

/**
 * Curve-bearing commands. Their payload is stored on the record's `obj` slot
 * and converted to a baked Curve1D/Gradient at apply time, never per frame.
 */
export const CURVE_COMMANDS = new Set([
    CMD.SET_SIZE_OVER_LIFE, CMD.SET_ALPHA_OVER_LIFE, CMD.SET_COLOR_OVER_LIFE,
]);

/* -------------------------------------------------------------------------- */
/* Command record + ring buffer                                                */
/* -------------------------------------------------------------------------- */

/**
 * A pooled command record. Fixed shape — never re-allocated, never grows.
 * `a..d` carry scalars; `obj` carries vectors/curves/entities; `target`
 * carries the emitter or particle handle.
 */
export class CommandRecord {
    constructor() {
        this.op = 0;
        this.target = null;
        this.a = 0;
        this.b = 0;
        this.c = 0;
        this.d = 0;
        this.obj = null;
        this.obj2 = null;
        this.time = 0;
    }

    reset() {
        this.op = 0;
        this.target = null;
        this.a = this.b = this.c = this.d = 0;
        this.obj = this.obj2 = null;
        return this;
    }
}

/**
 * Fixed-capacity ring buffer of CommandRecords.
 *
 * Overflow policy is `drop-oldest` by default so a runaway effect script can
 * never stall the frame; set `onOverflow = 'throw'` while authoring to catch
 * mistakes.
 */
export class CommandBuffer {
    /** @param {number} [capacity=4096] */
    constructor(capacity = 4096) {
        this.capacity = capacity;
        this.records = new Array(capacity);
        for (let i = 0; i < capacity; i++) this.records[i] = new CommandRecord();
        this.head = 0;      // next write slot
        this.count = 0;     // pending commands
        this.onOverflow = 'drop-oldest';
        this.dropped = 0;
        this.executed = 0;
    }

    get length() { return this.count; }
    get empty() { return this.count === 0; }

    /** Acquire the next record (reused, never allocated). */
    acquire() {
        if (this.count >= this.capacity) {
            this.dropped++;
            if (this.onOverflow === 'throw') {
                throw new Error(`[ParticleCommands] command buffer overflow (${this.capacity})`);
            }
            // drop-oldest: overwrite the tail-most pending record
            const idx = (this.head - this.count + this.capacity * 2) % this.capacity;
            return this.records[idx];
        }
        const rec = this.records[this.head];
        this.head = (this.head + 1) % this.capacity;
        this.count++;
        return rec;
    }

    /** Peek the i-th pending record (0 = oldest). */
    at(i) {
        if (i < 0 || i >= this.count) return null;
        const idx = (this.head - this.count + i + this.capacity * 2) % this.capacity;
        return this.records[idx];
    }

    /** Consume the oldest record. Returns null when empty. */
    shift() {
        if (this.count === 0) return null;
        const idx = (this.head - this.count + this.capacity * 2) % this.capacity;
        this.count--;
        this.executed++;
        const rec = this.records[idx];
        return rec;
    }

    /** Drain into a callback: `fn(record)`. */
    flush(fn) {
        while (this.count > 0) {
            const rec = this.shift();
            fn(rec);
            rec.reset();
        }
        return this;
    }

    clear() {
        for (let i = 0; i < this.count; i++) {
            const rec = this.at(i);
            if (rec) rec.reset();
        }
        this.head = 0;
        this.count = 0;
        return this;
    }

    stats() {
        return { pending: this.count, executed: this.executed, dropped: this.dropped, capacity: this.capacity };
    }
}

/* -------------------------------------------------------------------------- */
/* Dispatcher                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Routes a CommandRecord to the right handler.
 *
 * The dispatcher owns NO particle logic — it only translates
 * `command + target + args` into calls on ParticleEmitter / ParticlePool /
 * ParticleSystem. Keeping this separate means the simulation and the command
 * vocabulary can evolve independently, and gameplay code can drive the engine
 * either through commands or through the fluent API (which dispatches the very
 * same commands).
 */
export class CommandDispatcher {
    /**
     * @param {object} deps
     * @param {import('./ParticleSystem.js').ParticleSystem} deps.system
     */
    constructor({ system }) {
        this.system = system;
    }

    /**
     * @param {CommandRecord} rec
     * @returns {boolean} true if handled
     */
    execute(rec) {
        const sys = this.system;
        const op = rec.op;
        const t = rec.target;

        /* ---- system scope ---- */
        switch (op) {
            case CMD.CREATE_EMITTER:
                rec.obj = sys.createEmitter(rec.obj || {}, rec.a ? String(rec.a) : undefined);
                return true;
            case CMD.SET_TIME_SCALE:
                sys.timeScale = rec.a; return true;
            case CMD.SET_GLOBAL_WIND:
                sys.setWind(rec.a, rec.b, rec.c); return true;
            case CMD.SET_GLOBAL_GRAVITY:
                sys.setGravity(rec.a, rec.b, rec.c); return true;
            case CMD.SET_MAX_TOTAL_PARTICLES:
                sys.setMaxTotalParticles(rec.a | 0); return true;
            case CMD.CLEAR_ALL:
                sys.clearAll(); return true;
            case CMD.CREATE_PARTICLE: {
                // `t` is an emitter; spawn a single particle with overrides in rec.
                const e = sys.resolve(t);
                if (e) e.spawnParticle(rec.obj);
                return true;
            }
            case CMD.DESTROY_EMITTER: {
                const e = sys.resolve(t);
                if (e) sys.destroyEmitter(e, rec.a === 1);
                return true;
            }
            default: break;
        }

        /* ---- emitter scope ---- */
        const emitter = sys.resolve(t);
        if (!emitter) return false;

        switch (op) {
            case CMD.DELETE_PARTICLE: emitter.killParticle(rec.a | 0); return true;
            case CMD.CLEAR_PARTICLES: emitter.clear(); return true;

            case CMD.SET_POSITION: emitter.setParticleField(rec.a | 0, 'position', rec.b, rec.c, rec.d); return true;
            case CMD.SET_VELOCITY: emitter.setParticleField(rec.a | 0, 'velocity', rec.b, rec.c, rec.d); return true;
            case CMD.SET_ACCELERATION: emitter.setParticleField(rec.a | 0, 'acceleration', rec.b, rec.c, rec.d); return true;
            case CMD.SET_ROTATION: emitter.setParticleScalar(rec.a | 0, 'rotation', rec.b); return true;
            case CMD.SET_SCALE: emitter.setParticleScalar(rec.a | 0, 'scale', rec.b); return true;
            case CMD.SET_SIZE: emitter.setParticleScalar(rec.a | 0, 'size', rec.b); return true;
            case CMD.SET_ALPHA: emitter.setParticleScalar(rec.a | 0, 'alpha', rec.b); return true;
            case CMD.SET_LIFETIME: emitter.setParticleScalar(rec.a | 0, 'lifetime', rec.b); return true;
            case CMD.SET_GRAVITY: emitter.setParticleScalar(rec.a | 0, 'gravityScale', rec.b); return true;
            case CMD.SET_COLOR: emitter.setParticleColor(rec.a | 0, rec.obj); return true;

            case CMD.SET_SIZE_OVER_LIFE: emitter.sizeOverLife(rec.obj); return true;
            case CMD.SET_ALPHA_OVER_LIFE: emitter.alphaOverLife(rec.obj); return true;
            case CMD.SET_COLOR_OVER_LIFE: emitter.colorOverLife(rec.obj); return true;

            case CMD.SET_EMITTER_POSITION: emitter.position.set(rec.a, rec.b, rec.c); emitter.markTransformDirty(); return true;
            case CMD.SET_EMITTER_DIRECTION: emitter.setDirection(rec.a, rec.b, rec.c); return true;
            case CMD.SET_EMITTER_RADIUS: emitter.shape.radius = rec.a; emitter.shape.radius2 = rec.b; return true;
            case CMD.SET_EMISSION_RATE: emitter.emissionRate(rec.a); return true;
            case CMD.SET_BURST: emitter.addBurst(rec.a, rec.b | 0, rec.c | 0, rec.d); return true;
            case CMD.SET_MAX_PARTICLES: emitter.setMaxParticles(rec.a | 0); return true;
            case CMD.SET_LOOP: emitter.loop(!!rec.a); return true;
            case CMD.SET_PLAYBACK_SPEED: emitter.playbackSpeed(rec.a); return true;
            case CMD.SET_SHAPE: emitter.setShape(rec.obj || rec.a); return true;
            case CMD.SET_DURATION: emitter.duration(rec.a); return true;
            case CMD.SET_SIMULATION_SPACE: emitter.simulationSpace = rec.a === 1 ? 'local' : 'world'; return true;

            case CMD.SET_TEXTURE: emitter.setTexture(rec.obj); return true;
            case CMD.SET_MATERIAL: emitter.setMaterial(rec.obj); return true;
            case CMD.SET_BLEND_MODE: emitter.setBlendMode(rec.obj || rec.a); return true;
            case CMD.SET_SORT_MODE: emitter.sortMode = rec.obj || rec.a; return true;
            case CMD.SET_ORIENTATION: emitter.orientation = rec.obj || rec.a; return true;
            case CMD.SET_RENDER_LAYER: emitter.renderLayer = rec.a | 0; return true;

            case CMD.SET_TRAIL: emitter.setTrail(!!rec.a, rec.b | 0, rec.c, rec.d); return true;
            case CMD.SET_TRAIL_LENGTH: emitter.setTrailLength(rec.a | 0); return true;
            case CMD.SET_TRAIL_WIDTH: emitter.setTrailWidth(rec.a); return true;

            case CMD.SET_DRAG: emitter.drag(rec.a); return true;
            case CMD.SET_TURBULENCE: emitter.setTurbulence(rec.a, rec.b, rec.c); return true;
            case CMD.SET_NOISE: emitter.setNoise(rec.obj); return true;
            case CMD.SET_WIND: emitter.setWind(rec.a, rec.b, rec.c, !!rec.d); return true;
            case CMD.SET_FORCE_FIELD: emitter.addForceField(rec.obj); return true;

            case CMD.SET_COLLISION: emitter.setCollision(rec.obj); return true;
            case CMD.SET_BOUNCE: emitter.collision.bounce = rec.a; emitter.collision.enabled = rec.a > 0; return true;
            case CMD.SET_FRICTION: emitter.collision.friction = rec.a; return true;

            case CMD.SET_RANDOM_POSITION: emitter.randomize.position = rec.obj; return true;
            case CMD.SET_RANDOM_VELOCITY: emitter.randomize.velocity = rec.obj; return true;
            case CMD.SET_RANDOM_ROTATION: emitter.randomize.rotation = rec.obj; return true;
            case CMD.SET_RANDOM_SCALE: emitter.randomize.scale = rec.obj; return true;
            case CMD.SET_RANDOM_COLOR: emitter.randomize.color = rec.obj; return true;
            case CMD.SET_RANDOM_LIFETIME: emitter.randomize.lifetime = rec.obj; return true;
            case CMD.SET_SEED: emitter.setSeed(rec.a | 0); return true;

            case CMD.ATTACH_TO_ENTITY: emitter.attachTo(rec.obj, rec.obj2); return true;
            case CMD.DETACH_FROM_ENTITY: emitter.detach(); return true;

            case CMD.PLAY_PARTICLES: emitter.play(); return true;
            case CMD.PAUSE_PARTICLES: emitter.pause(); return true;
            case CMD.STOP_PARTICLES: emitter.stop(); return true;
            case CMD.RESET_PARTICLES: emitter.reset(); return true;

            case CMD.UPDATE_PARTICLE: emitter.updateParticle(rec.a | 0, rec.b); return true;
            case CMD.UPDATE_EMITTER: emitter.update(rec.a); return true;

            default:
                if (sys.debug) console.warn(`[ParticleCommands] unhandled command ${commandName(op)}`);
                return false;
        }
    }
}
