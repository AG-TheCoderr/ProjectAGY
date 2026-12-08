/**
 * ParticleMaterial.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Material = a *description* of how particles look. It owns NO GPU objects.
 *
 * The renderer adapter (WebGL / Three / your own) reads a ParticleMaterial and
 * builds the real program + texture, registering them back on the material via
 * `attachHandle()` so `dispose()` can release them exactly once. That keeps
 * "what it looks like" separate from "how it is drawn", which is what lets the
 * same presets run on Three.js or on raw WebGL2 without changes.
 *
 * Also ships a procedural texture factory: every default texture is generated
 * mathematically into an RGBA byte array, so the engine has ZERO external
 * assets and works headless. Real files (`slash_spark.png`) are supported too.
 *
 * @module particle/ParticleMaterial
 */

import { noise3, clamp01, TAU } from './ParticleMath.js';

/* -------------------------------------------------------------------------- */
/* Blend modes                                                                 */
/* -------------------------------------------------------------------------- */

export const BlendMode = Object.freeze({
    /** src * srcAlpha + dst — classic fire/spark/energy look. */
    ADD: 'add',
    /** Standard alpha blending. */
    NORMAL: 'normal',
    /** Pre-multiplied alpha; correct for soft smoke over bright scenes. */
    PREMULTIPLIED: 'premultiplied',
    /** dst * src — shadows, ink, dark magic. */
    MULTIPLY: 'multiply',
    /** 1 - (1-src)(1-dst) — brighten without blowing out to pure white. */
    SCREEN: 'screen',
    /** dst - src — subtractive darkening. */
    SUBTRACT: 'subtract',
});

/** Aliases so presets read naturally. */
const BLEND_ALIASES = {
    add: 'add', additive: 'add', glow: 'add',
    normal: 'normal', alpha: 'normal', alphablend: 'normal', standard: 'normal',
    premultiplied: 'premultiplied', premult: 'premultiplied',
    multiply: 'multiply', mul: 'multiply', dark: 'multiply',
    screen: 'screen',
    subtract: 'subtract', sub: 'subtract',
};

export function resolveBlendMode(value) {
    if (!value) return BlendMode.NORMAL;
    if (typeof value !== 'string') return BlendMode.NORMAL;
    return BLEND_ALIASES[value.toLowerCase()] || BlendMode.NORMAL;
}

/* -------------------------------------------------------------------------- */
/* Texture descriptor                                                          */
/* -------------------------------------------------------------------------- */

/**
 * A CPU-side image: `{ width, height, data: Uint8Array(RGBA) }`.
 * Renderer adapters upload it however they like (gl.texImage2D, DataTexture…).
 */
export class TextureSource {
    constructor(key, width, height, data) {
        this.key = key;
        this.width = width;
        this.height = height;
        this.data = data;
        /** GPU handles registered by adapters: Map<rendererId, {texture, dispose}> */
        this.handles = new Map();
        this.refCount = 0;
        this.isProcedural = true;
        this.url = null;
        this.ready = true;
    }

    retain() { this.refCount++; return this; }

    addHandle(rendererId, handle) {
        this.handles.set(rendererId, handle);
        return handle;
    }

    getHandle(rendererId) { return this.handles.get(rendererId); }

    /** Release every GPU handle and drop the CPU pixels. */
    dispose() {
        for (const handle of this.handles.values()) {
            if (handle && typeof handle.dispose === 'function') handle.dispose();
        }
        this.handles.clear();
        this.data = null;
        this.refCount = 0;
        this.ready = false;
    }
}

/* -------------------------------------------------------------------------- */
/* Procedural texture factory                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Generates RGBA textures from pure math. Each generator receives normalized
 * `u,v` in [-1,1] (centered) and writes `[r,g,b,a]` in 0..1.
 */
const GENERATORS = {
    /** Hard round dot with a smooth edge. */
    dot(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const a = clamp01(1 - d);
        const core = clamp01(1 - d * 1.6);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = a * a * (3 - 2 * a) * 0.85 + core * core * 0.15;
    },

    /** Soft radial glow — the workhorse for magic and energy. */
    glow(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const a = clamp01(1 - d);
        const g = Math.pow(a, 2.6);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = g;
    },

    /** Tight white core + wide halo. */
    flare(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const core = Math.pow(clamp01(1 - d * 3.2), 3);
        const halo = Math.pow(clamp01(1 - d), 3.5) * 0.55;
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(core + halo);
    },

    /** Horizontal streak — sword sparks and speed lines. */
    spark(u, v, out) {
        const ax = Math.abs(u), ay = Math.abs(v);
        const coreY = clamp01(1 - ay * 9.0);
        const bodyX = clamp01(1 - ax);
        const streak = Math.pow(bodyX, 1.6) * Math.pow(coreY, 1.3);
        const head = Math.pow(clamp01(1 - Math.sqrt(u * u * 6 + v * v * 26)), 2);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(streak * 0.9 + head * 0.6);
    },

    /** Vertical soft streak — rain, teleport columns, energy rain. */
    streak(u, v, out) {
        const ax = Math.abs(u), ay = Math.abs(v);
        const bodyX = Math.pow(clamp01(1 - ax * 3.0), 1.5);
        const bodyY = Math.pow(clamp01(1 - ay), 0.8);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(bodyX * bodyY);
    },

    /** Four-point star with a soft centre. */
    star(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const ang = Math.atan2(v, u);
        const spikes = Math.pow(Math.abs(Math.cos(ang * 2)), 14) * clamp01(1 - d * 1.15);
        const core = Math.pow(clamp01(1 - d * 2.6), 2.4);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(spikes * 0.85 + core);
    },

    /** Thin annulus — shockwaves and teleport rings. */
    ring(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const band = clamp01(1 - Math.abs(d - 0.72) * 7.5);
        const inner = clamp01(1 - Math.abs(d - 0.72) * 2.2) * 0.25;
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(Math.pow(band, 1.6) + inner);
    },

    /** Crescent arc — air slashes. Sweeps ~200° around the sprite. */
    slash(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const ang = Math.atan2(v, u);
        // Band centered on radius 0.62, tapering toward the tips.
        const band = clamp01(1 - Math.abs(d - 0.62) * 8.0);
        // Angular window: bright in the middle, feathered at both ends.
        const t = (ang + Math.PI) / TAU;               // 0..1 around the circle
        const window = Math.pow(Math.sin(clamp01(t * 1.55) * Math.PI), 0.7);
        const tipFade = clamp01(1 - Math.abs(t - 0.32) * 3.2);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(Math.pow(band, 1.4) * window * 1.15 * (0.35 + tipFade * 0.65));
    },

    /** Fractal smoke puff — dust, explosions, ambient. */
    smoke(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const mask = Math.pow(clamp01(1 - d * 1.05), 1.7);
        let n = 0;
        n += noise3(u * 2.2 + 11.3, v * 2.2 - 4.7, 0.5) * 0.55;
        n += noise3(u * 4.6 - 7.1, v * 4.6 + 3.3, 1.5) * 0.28;
        n += noise3(u * 9.3 + 2.9, v * 9.3 + 8.1, 2.5) * 0.15;
        const density = clamp01(0.62 + n * 0.95);
        out[0] = 0.86 + n * 0.22;
        out[1] = 0.86 + n * 0.2;
        out[2] = 0.88 + n * 0.16;
        out[3] = mask * density;
    },

    /** Soft irregular blob — dust motes, environmental floaters. */
    cloud(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const n = noise3(u * 3.1 + 5.5, v * 3.1 - 2.2, 3.3);
        const mask = Math.pow(clamp01(1 - d + n * 0.28), 2.0);
        out[0] = 1; out[1] = 1; out[2] = 1;
        out[3] = clamp01(mask);
    },

    /** Hot ember with a molten core. */
    ember(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const n = noise3(u * 5.0, v * 5.0, 7.7) * 0.5;
        const body = Math.pow(clamp01(1 - d * 1.35 + n * 0.35), 2.2);
        const core = Math.pow(clamp01(1 - d * 3.6), 3.0);
        out[0] = 1;
        out[1] = 0.55 + core * 0.45;
        out[2] = 0.18 + core * 0.6;
        out[3] = clamp01(body + core * 0.7);
    },

    /** Small 6-pointed snow/ice crystal. */
    crystal(u, v, out) {
        const d = Math.sqrt(u * u + v * v);
        const ang = Math.atan2(v, u);
        const spikes = Math.pow(Math.abs(Math.cos(ang * 3)), 26) * clamp01(1 - d * 1.05);
        const core = Math.pow(clamp01(1 - d * 4.0), 2);
        const ring = clamp01(1 - Math.abs(d - 0.42) * 22) * 0.5;
        out[0] = 0.85; out[1] = 0.95; out[2] = 1;
        out[3] = clamp01(spikes + core + ring);
    },

    /** Tileable Perlin field — used to visualize turbulence in debug mode. */
    noiseTile(u, v, out) {
        let n = 0;
        n += noise3(u * 2, v * 2, 0.25) * 0.5;
        n += noise3(u * 4, v * 4, 0.75) * 0.25;
        n += noise3(u * 8, v * 8, 1.25) * 0.125;
        const g = clamp01(0.5 + n);
        out[0] = g; out[1] = g; out[2] = g; out[3] = 1;
    },
};

export const PROCEDURAL_TEXTURES = Object.freeze(Object.keys(GENERATORS));

/**
 * Builds and caches TextureSources.
 *
 * Everything is generated on the CPU with plain loops — no canvas, no DOM, so
 * it also works in a Worker or under Node for offline baking.
 */
export class TextureFactory {
    constructor({ size = 64 } = {}) {
        this.defaultSize = size;
        /** @type {Map<string, TextureSource>} */
        this.cache = new Map();
        /** @type {Map<string, Promise<TextureSource>>} */
        this.pending = new Map();
    }

    /**
     * Get (or build) a texture.
     * @param {string|TextureSource|{name?:string,url?:string,size?:number}} spec
     */
    get(spec) {
        if (spec instanceof TextureSource) return spec.retain();
        if (!spec) return this.procedural('glow');
        if (typeof spec === 'object') {
            if (spec.url) return this.fromURL(spec.url, spec.size);
            if (spec.name) return this.procedural(spec.name, spec.size);
        }
        const s = String(spec);
        if (GENERATORS[s]) return this.procedural(s);
        // Anything else is treated as a URL/path (e.g. "slash_spark.png").
        return this.fromURL(s);
    }

    /** Build (or fetch from cache) a procedural texture. */
    procedural(name, size = this.defaultSize) {
        const key = `${name}@${size}`;
        const hit = this.cache.get(key);
        if (hit) return hit.retain();
        const gen = GENERATORS[name] || GENERATORS.glow;
        const data = new Uint8Array(size * size * 4);
        const px = new Float32Array(4);
        const half = size * 0.5;
        for (let y = 0; y < size; y++) {
            const v = 1 - (y + 0.5) / half;   // flip so +v is up
            for (let x = 0; x < size; x++) {
                const u = (x + 0.5) / half - 1;
                px[0] = px[1] = px[2] = px[3] = 0;
                gen(u, v, px);
                const o = (y * size + x) * 4;
                data[o] = clamp01(px[0]) * 255;
                data[o + 1] = clamp01(px[1]) * 255;
                data[o + 2] = clamp01(px[2]) * 255;
                data[o + 3] = clamp01(px[3]) * 255;
            }
        }
        const tex = new TextureSource(key, size, size, data);
        tex.isProcedural = true;
        this.cache.set(key, tex);
        return tex.retain();
    }

    /**
     * 4x4 flipbook atlas for animated smoke/fire. Frames advance left→right,
     * top→bottom; the emitter writes the current frame into `renderParams.w`
     * and `uvs`.
     */
    flipbook(name = 'smoke', frames = 16, size = 128) {
        const key = `flip:${name}:${frames}@${size}`;
        const hit = this.cache.get(key);
        if (hit) return hit.retain();

        const cols = Math.ceil(Math.sqrt(frames));
        const rows = Math.ceil(frames / cols);
        const cell = Math.max(8, Math.floor(size / cols));
        const w = cell * cols, h = cell * rows;
        const data = new Uint8Array(w * h * 4);
        const base = this.procedural(name, cell);
        const px = new Float32Array(4);

        for (let f = 0; f < frames; f++) {
            const cx = (f % cols) * cell;
            const cy = Math.floor(f / cols) * cell;
            const t = f / Math.max(1, frames - 1);
            const expand = 0.45 + t * 0.85;            // puff grows
            const fade = Math.pow(1 - t, 1.35);        // puff dissipates
            const drift = (t - 0.5) * 0.35;
            for (let y = 0; y < cell; y++) {
                for (let x = 0; x < cell; x++) {
                    let u = (x + 0.5) / (cell * 0.5) - 1;
                    let v = 1 - (y + 0.5) / (cell * 0.5);
                    u = u / expand + drift;
                    v = v / expand - t * 0.18;
                    // Sample the base generator directly for crisp sub-frames.
                    px[0] = px[1] = px[2] = px[3] = 0;
                    (GENERATORS[name] || GENERATORS.smoke)(u, v, px);
                    const o = ((cy + y) * w + (cx + x)) * 4;
                    data[o] = clamp01(px[0]) * 255;
                    data[o + 1] = clamp01(px[1]) * 255;
                    data[o + 2] = clamp01(px[2]) * 255;
                    data[o + 3] = clamp01(px[3]) * fade * 255;
                }
            }
        }
        base.release?.();
        const tex = new TextureSource(key, w, h, data);
        tex.isProcedural = true;
        tex.flipbook = { frames, cols, rows };
        this.cache.set(key, tex);
        return tex.retain();
    }

    /**
     * Load a real image file. Returns a TextureSource immediately (marked
     * `ready = false`) and upgrades it in place once decoded, so emitters can
     * be configured synchronously and simply pop in when the file arrives.
     * @param {string} url
     */
    fromURL(url, size = 0) {
        const key = `url:${url}`;
        const hit = this.cache.get(key);
        if (hit) return hit.retain();

        // Placeholder keeps the emitter rendering something immediately.
        const tex = new TextureSource(key, 4, 4, new Uint8Array(4 * 4 * 4).fill(255));
        tex.isProcedural = false;
        tex.url = url;
        tex.ready = false;
        this.cache.set(key, tex);

        const load = async () => {
            try {
                const res = await fetch(url, { mode: 'cors' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const blob = await res.blob();
                const bitmap = await createImageBitmap(blob);
                const w = size || bitmap.width;
                const h = size || bitmap.height;
                const { data } = await this._rasterize(bitmap, w, h);
                tex.width = w; tex.height = h; tex.data = data; tex.ready = true;
                // Tell every adapter to re-upload.
                for (const handle of tex.handles.values()) {
                    if (handle && typeof handle.update === 'function') handle.update(tex);
                }
                if (this.onTextureReady) this.onTextureReady(tex);
            } catch (err) {
                tex.loadError = err;
                // Fall back to a procedural glow so the effect never vanishes.
                const fallback = this.procedural('glow', 64);
                tex.width = fallback.width; tex.height = fallback.height;
                tex.data = fallback.data; tex.ready = true;
                tex.fellBack = true;
                if (this.onTextureError) this.onTextureError(tex, err);
            }
        };

        this.pending.set(key, load());
        load();
        return tex.retain();
    }

    /** Decode an ImageBitmap into raw RGBA using a canvas (browser only). */
    _rasterize(bitmap, w, h) {
        return new Promise((resolve, reject) => {
            try {
                const canvas = typeof OffscreenCanvas !== 'undefined'
                    ? new OffscreenCanvas(w, h)
                    : Object.assign(document.createElement('canvas'), { width: w, height: h });
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (!ctx) return reject(new Error('2D context unavailable'));
                ctx.drawImage(bitmap, 0, 0, w, h);
                const img = ctx.getImageData(0, 0, w, h);
                resolve({ data: new Uint8Array(img.data.buffer), width: w, height: h });
            } catch (err) { reject(err); }
        });
    }

    /** Free every cached texture and its GPU handles. */
    dispose() {
        for (const tex of this.cache.values()) tex.dispose();
        this.cache.clear();
        this.pending.clear();
    }
}

/* -------------------------------------------------------------------------- */
/* ParticleMaterial                                                            */
/* -------------------------------------------------------------------------- */

let _materialId = 0;

/**
 * Describes how a batch of particles is shaded.
 *
 * Two materials with the same `key` are considered identical by the renderer
 * and are batched together (one state change instead of N).
 */
export class ParticleMaterial {
    /**
     * @param {object} [options]
     * @param {string} [options.name]
     * @param {string|TextureSource} [options.texture='glow']
     * @param {string} [options.blendMode='add']
     * @param {number} [options.opacity=1]
     * @param {number} [options.sizeScale=1] global multiplier applied in the shader
     * @param {boolean} [options.depthTest=true]
     * @param {boolean} [options.depthWrite=false] almost always false for particles
     * @param {boolean} [options.softParticles=false] fade where they intersect geometry
     * @param {number} [options.softness=0.35]
     * @param {boolean} [options.flipbook=false]
     * @param {boolean} [options.stretch=false] velocity-aligned stretching
     * @param {number} [options.renderOrder=0]
     */
    constructor(options = {}) {
        this.id = ++_materialId;
        this.name = options.name || `material_${this.id}`;
        this.textureSpec = options.texture ?? 'glow';
        this.blendMode = resolveBlendMode(options.blendMode);
        this.opacity = options.opacity ?? 1;
        this.sizeScale = options.sizeScale ?? 1;
        this.depthTest = options.depthTest ?? true;
        this.depthWrite = options.depthWrite ?? false;
        this.softParticles = !!options.softParticles;
        this.softness = options.softness ?? 0.35;
        this.flipbook = !!options.flipbook;
        this.stretch = !!options.stretch;
        this.renderOrder = options.renderOrder ?? 0;
        this.tintMode = options.tintMode || 'multiply';
        this.vertexColorIntensity = options.vertexColorIntensity ?? 1;
        /** Extra uniforms forwarded verbatim to the adapter's shader. */
        this.uniforms = options.uniforms ? { ...options.uniforms } : {};
        /** Shader keyword list — adapters translate to defines/variants. */
        this.defines = options.defines ? [...options.defines] : [];

        /** @type {TextureSource|null} resolved texture (set by MaterialLibrary) */
        this.texture = null;
        /** Map<rendererId, gpuHandle> */
        this.handles = new Map();
        this.refCount = 0;
        this.disposed = false;
    }

    /**
     * Batching identity.
     *
     * Deliberately EXCLUDES `name`, `opacity`, `sizeScale` and `renderOrder`:
     * those are per-draw uniforms, not GPU state. Two emitters whose materials
     * differ only by name therefore collapse into one batch and one state
     * change, which is where the batching win comes from.
     */
    get key() {
        const texKey = this.texture ? this.texture.key : String(this.textureSpec);
        return [
            texKey,
            this.blendMode,
            this.softParticles ? 1 : 0,
            this.flipbook ? 1 : 0,
            this.stretch ? 1 : 0,
            this.depthTest ? 1 : 0,
            this.depthWrite ? 1 : 0,
            this.tintMode,
        ].join('|');
    }

    clone(overrides = {}) {
        return new ParticleMaterial({
            name: overrides.name || `${this.name}_copy`,
            texture: this.textureSpec,
            blendMode: this.blendMode,
            opacity: this.opacity,
            sizeScale: this.sizeScale,
            depthTest: this.depthTest,
            depthWrite: this.depthWrite,
            softParticles: this.softParticles,
            softness: this.softness,
            flipbook: this.flipbook,
            stretch: this.stretch,
            renderOrder: this.renderOrder,
            tintMode: this.tintMode,
            uniforms: this.uniforms,
            defines: this.defines,
            ...overrides,
        });
    }

    attachHandle(rendererId, handle) {
        this.handles.set(rendererId, handle);
        return handle;
    }

    retain() { this.refCount++; return this; }

    /**
     * Fully release CPU + GPU resources. Called by ParticleSystem.destroyEmitter
     * (via the library refcount) and by DisposerV2.
     */
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const handle of this.handles.values()) {
            if (handle && typeof handle.dispose === 'function') handle.dispose();
        }
        this.handles.clear();
        if (this.texture) {
            this.texture.refCount = Math.max(0, this.texture.refCount - 1);
            this.texture = null;
        }
        this.refCount = 0;
    }
}

/* -------------------------------------------------------------------------- */
/* MaterialLibrary                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Owns the TextureFactory, deduplicates materials by key, and makes disposal
 * deterministic. Emitters ask the library for a material and never touch GPU
 * objects directly.
 */
export class MaterialLibrary {
    constructor({ textureFactory } = {}) {
        this.textures = textureFactory || new TextureFactory();
        /** @type {Map<string, ParticleMaterial>} */
        this.byKey = new Map();
        /** @type {Map<string, ParticleMaterial>} */
        this.byName = new Map();
        this._registerDefaults();
    }

    _registerDefaults() {
        const defs = {
            spark: { texture: 'spark', blendMode: 'add', stretch: true },
            glow: { texture: 'glow', blendMode: 'add' },
            flare: { texture: 'flare', blendMode: 'add' },
            star: { texture: 'star', blendMode: 'add' },
            magic: { texture: 'flare', blendMode: 'add', softParticles: true },
            energy: { texture: 'glow', blendMode: 'add', softParticles: true },
            slash: { texture: 'slash', blendMode: 'add' },
            ring: { texture: 'ring', blendMode: 'add' },
            smoke: { texture: 'smoke', blendMode: 'normal', opacity: 0.85, softParticles: true },
            dust: { texture: 'cloud', blendMode: 'normal', opacity: 0.6, softParticles: true },
            ember: { texture: 'ember', blendMode: 'add' },
            crystal: { texture: 'crystal', blendMode: 'add' },
            streak: { texture: 'streak', blendMode: 'add', stretch: true },
        };
        for (const name of Object.keys(defs)) {
            const m = new ParticleMaterial({ name, ...defs[name] });
            this._bind(m);
            this.byName.set(name, m);
            this.byKey.set(m.key, m);
        }
    }

    _bind(material) {
        if (!material.texture) {
            material.texture = this.textures.get(material.textureSpec);
            if (material.texture && material.texture.flipbook) material.flipbook = true;
        }
        return material;
    }

    /**
     * Resolve a material from: a name, a ParticleMaterial, or a descriptor.
     * Materials created here are cached and refcounted.
     */
    get(spec) {
        if (!spec) return this.byName.get('glow');
        if (spec instanceof ParticleMaterial) {
            if (!spec.texture) this._bind(spec);
            const key = spec.key;
            const existing = this.byKey.get(key);
            if (existing && existing !== spec) return existing.retain();
            if (!this.byKey.has(key)) { this.byKey.set(key, spec); this.byName.set(spec.name, spec); }
            return spec.retain();
        }
        if (typeof spec === 'string') {
            const named = this.byName.get(spec);
            if (named) return named.retain();
            // A bare string that isn't a known material name is a texture key.
            return this.create({ name: `mat_${spec}`, texture: spec });
        }
        return this.create(spec);
    }

    /** Create (or reuse, by key) a material from a descriptor object. */
    create(descriptor) {
        const probe = new ParticleMaterial(descriptor);
        this._bind(probe);
        const existing = this.byKey.get(probe.key);
        if (existing) {
            probe.texture.refCount = Math.max(0, probe.texture.refCount - 1);
            return existing.retain();
        }
        this.byKey.set(probe.key, probe);
        if (probe.name && !this.byName.has(probe.name)) this.byName.set(probe.name, probe);
        return probe.retain();
    }

    /** Drop one reference; dispose when nobody uses it any more. */
    release(material) {
        if (!material) return;
        material.refCount--;
        if (material.refCount <= 0) {
            this.byKey.delete(material.key);
            if (this.byName.get(material.name) === material) this.byName.delete(material.name);
            material.dispose();
        }
    }

    list() { return [...this.byName.values()]; }

    stats() {
        return {
            materials: this.byKey.size,
            textures: this.textures.cache.size,
            gpuHandles: [...this.byKey.values()].reduce((n, m) => n + m.handles.size, 0),
        };
    }

    dispose() {
        for (const m of this.byKey.values()) m.dispose();
        this.byKey.clear();
        this.byName.clear();
        this.textures.dispose();
    }
}

export default ParticleMaterial;
