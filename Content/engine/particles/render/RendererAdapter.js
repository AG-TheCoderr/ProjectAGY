/**
 * RendererAdapter.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * The contract between the (renderer-agnostic) particle core and whatever
 * actually puts pixels on screen.
 *
 * The core NEVER imports a renderer. `ParticleSystem.render(camera)` only
 * calls the methods declared here, which is why the same presets and effects
 * run on the bundled zero-dependency WebGL2 renderer, on Three.js, or on a
 * renderer you write yourself.
 *
 * ---------------------------------------------------------------------------
 * THE CAMERA CONTRACT
 * ---------------------------------------------------------------------------
 * `camera` is a plain object. Only these fields are read:
 *
 * ```js
 * {
 *   viewProjection: Float32Array(16), // column-major, clip = projection * view
 *   position: { x, y, z },            // world-space eye
 *   right:    { x, y, z },            // world-space camera right axis
 *   up:       { x, y, z },            // world-space camera up axis
 *   forward:  { x, y, z },            // world-space view direction (−Z of view)
 *   near: 0.1, far: 500,              // optional
 *   viewport: { width, height },      // optional, CSS pixels
 * }
 * ```
 *
 * For Three.js, build it once per frame with:
 * ```js
 * camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
 * viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
 * right.setFromMatrixColumn(camera.matrixWorld, 0);
 * up.setFromMatrixColumn(camera.matrixWorld, 1);
 * forward.setFromMatrixColumn(camera.matrixWorld, 2).negate();
 * ```
 *
 * ---------------------------------------------------------------------------
 * THE RENDER-DATA CONTRACT
 * ---------------------------------------------------------------------------
 * `drawEmitter()` receives the object returned by
 * `ParticleEmitter.getRenderData(camera.position)` — reused per emitter, so
 * adapters must NOT retain it across frames:
 *
 * ```js
 * {
 *   positions: Float32Array,  // vec3 per particle
 *   colors:    Float32Array,  // vec4 (rgba, 0..1) per particle
 *   params:    Float32Array,  // vec4 [size, rotationRad, stretch, uvFrame]
 *   uvs:       Float32Array,  // vec4 [uvOffsetX, uvOffsetY, uvScaleX, uvScaleY]
 *   base:  number,            // first live index inside those arrays
 *   count: number,            // number of live particles (contiguous!)
 *
 *   velocities: Float32Array, // vec3 per particle (only when useVelocity)
 *   velocityBase: number,     // -1 when velocity indexing does not match
 *   useVelocity: boolean,     // bind aVelocity for velocity-aligned stretch
 *
 *   trailPositions: Float32Array, trailParams: Float32Array,
 *   trailColors: Float32Array, trailBase: number, trailCount: number,
 *
 *   material: ParticleMaterial,
 *   orientation: 'billboard'|'horizontal'|'vertical'|'aligned'|'stretch',
 *   emitter: ParticleEmitter, // for the `aligned` basis
 *   visible: boolean,
 * }
 * ```
 *
 * @module particle/render/RendererAdapter
 */

/**
 * Base class. Subclass it and override the five lifecycle methods.
 * The defaults are no-ops so a partial adapter (e.g. a headless test double)
 * still runs.
 */
export class RendererAdapter {
    constructor() {
        /** @type {import('../ParticleSystem.js').ParticleSystem|null} */
        this.system = null;
        this.id = this.constructor.name;
        this.enabled = true;
        this.drawCalls = 0;
        this.instances = 0;
    }

    /**
     * Called once by `system.addRenderer()`.
     * @param {import('../ParticleSystem.js').ParticleSystem} system
     * @param {object} options adapter-specific
     */
    init(system, options = {}) {
        this.system = system;
        this.options = options;
        return this;
    }

    /** Per-frame setup: bind program, set camera uniforms, save GL state. */
    beginFrame(camera, system) { this.drawCalls = 0; this.instances = 0; }

    /**
     * Bind everything a material needs (texture, blend, depth, uniforms).
     * @returns {boolean} true when GPU state actually changed — the system
     * counts these so the HUD can show real state-change savings.
     */
    setMaterial(material, camera) { return false; }

    /**
     * Upload one emitter's live slab and draw it.
     * @returns {number} draw calls issued (0, 1, or 2 when trails are on)
     */
    drawEmitter(renderData, camera) { return 0; }

    /** Per-frame teardown: restore GL state so the host app is unaffected. */
    endFrame(camera, system) { }

    /** An emitter was destroyed — drop any GPU resources keyed to it. */
    onEmitterRemoved(emitter) { }

    /** Drawing-surface size changed. */
    resize(width, height, pixelRatio = 1) { }

    /** Release every GPU resource this adapter created. */
    dispose() { this.system = null; }

    /** Free-form counters for the HUD. */
    stats() {
        return { id: this.id, drawCalls: this.drawCalls, instances: this.instances };
    }
}

/** Orientation string → the integer the shaders branch on. */
export const ORIENTATION_CODE = Object.freeze({
    billboard: 0,
    horizontal: 1,
    vertical: 2,
    aligned: 3,
    stretch: 4,
});

/**
 * Build the plain camera object from a Three.js camera. Allocates nothing
 * after the first call (the returned object is reused).
 *
 * @param {object} threeCamera a THREE.Camera
 * @param {object} [out] previously returned object to reuse
 */
export function cameraFromThree(threeCamera, out) {
    const c = out || {
        viewProjection: new Float32Array(16),
        position: { x: 0, y: 0, z: 0 },
        right: { x: 1, y: 0, z: 0 },
        up: { x: 0, y: 1, z: 0 },
        forward: { x: 0, y: 0, z: -1 },
        near: 0.1, far: 1000,
        viewport: { width: 1, height: 1 },
        _m: null,
    };
    if (!c._m) {
        // Minimal 4x4 scratch — avoids requiring THREE.Matrix4 at import time.
        c._m = { tmp: new Float32Array(16) };
    }

    threeCamera.updateMatrixWorld?.();
    const mw = threeCamera.matrixWorld.elements;
    // view = inverse(matrixWorld); for a rigid transform, invert by transpose.
    const inv = c._m.tmp;
    inv[0] = mw[0]; inv[4] = mw[1]; inv[8] = mw[2];
    inv[1] = mw[4]; inv[5] = mw[5]; inv[9] = mw[6];
    inv[2] = mw[8]; inv[6] = mw[9]; inv[10] = mw[10];
    inv[3] = 0; inv[7] = 0; inv[11] = 0;
    inv[12] = -(inv[0] * mw[12] + inv[4] * mw[13] + inv[8] * mw[14]);
    inv[13] = -(inv[1] * mw[12] + inv[5] * mw[13] + inv[9] * mw[14]);
    inv[14] = -(inv[2] * mw[12] + inv[6] * mw[13] + inv[10] * mw[14]);
    inv[15] = 1;

    const p = threeCamera.projectionMatrix.elements;
    mat4Mul(c.viewProjection, p, inv);

    c.position.x = mw[12]; c.position.y = mw[13]; c.position.z = mw[14];
    c.right.x = mw[0]; c.right.y = mw[1]; c.right.z = mw[2];
    c.up.x = mw[4]; c.up.y = mw[5]; c.up.z = mw[6];
    c.forward.x = -mw[8]; c.forward.y = -mw[9]; c.forward.z = -mw[10];
    c.near = threeCamera.near ?? 0.1;
    c.far = threeCamera.far ?? 1000;
    return c;
}

function mat4Mul(out, a, b) {
    for (let c = 0; c < 4; c++) {
        const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
        out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
}

export default RendererAdapter;
