/**
 * WebGLParticleRenderer.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * The bundled reference renderer. ZERO dependencies — plain WebGL2. No
 * Three.js, no bundler, no external assets.
 *
 * Technique
 *   • Camera-facing QUADS via `drawElementsInstanced`, one instance per
 *     particle. Quads rather than gl.POINTS because point sprites have a
 *     hardware size cap and cannot rotate, stretch, or address a flipbook.
 *   • Per-instance attributes point DIRECTLY at the pool's typed arrays, which
 *     are already laid out as vec3/vec4. Uploading is a `bufferSubData` of the
 *     live sub-range — no packing, no intermediate format, no per-frame copy
 *     into a JS-side staging buffer.
 *   • One VAO + buffer set per emitter, created when the emitter first draws
 *     and freed in `onEmitterRemoved()`. Emitters sharing a material are drawn
 *     back-to-back, so blend/texture/depth state changes once per group.
 *   • Rotation, velocity stretch, orientation (billboard / horizontal /
 *     vertical / aligned), flipbook UVs and colour are all resolved in the
 *     vertex shader. The CPU never builds a matrix per quad.
 *   • Dead particles collapse to a degenerate clip position in the vertex
 *     shader, so no CPU-side filtering pass is needed.
 *
 * Program variants
 *   Exactly two, chosen ONCE per material in `setMaterial()` — never switched
 *   mid-draw:
 *     'base' — normal
 *     'soft' — soft particles, only when a scene depth texture was supplied
 *              via `setDepthTexture()` AND the material asks for it
 *   `aVelocity` is always declared. Emitters that do not stretch simply leave
 *   attribute 5 disabled, so it reads the constant (0,0,0,0) pinned in
 *   `beginFrame()` and the stretch branch evaluates to a no-op.
 *
 * State discipline
 *   `beginFrame()` snapshots the host app's GL state, `endFrame()` restores it,
 *   so embedding this in an existing WebGL scene cannot corrupt it.
 *
 * @module particle/render/WebGLParticleRenderer
 */

import { RendererAdapter, ORIENTATION_CODE } from './RendererAdapter.js';
import { resolveBlendMode } from '../ParticleMaterial.js';

/* -------------------------------------------------------------------------- */
/* Shaders                                                                     */
/* -------------------------------------------------------------------------- */

const VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;      // quad corner, -0.5..0.5
layout(location = 1) in vec3 aOffset;      // particle world position
layout(location = 2) in vec4 aColor;       // rgba, 0..1
layout(location = 3) in vec4 aParams;      // size, rotation(rad), stretch, uvFrame
layout(location = 4) in vec4 aUv;          // uv offset xy, uv scale zw
layout(location = 5) in vec3 aVelocity;    // constant (0,0,0) unless stretching

uniform mat4  uViewProj;
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamForward;
uniform vec3  uBasisRight;
uniform vec3  uBasisUp;
uniform vec3  uBasisForward;
uniform float uSizeScale;
uniform int   uOrientation;

out vec2 vUv;
out vec4 vColor;

void main() {
    float size = aParams.x * uSizeScale;
    float alpha = aColor.a;

    if (size <= 0.0 || alpha <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // collapse: clipped away
        vUv = vec2(0.0);
        vColor = vec4(0.0);
        return;
    }

    vec3 rightAxis;
    vec3 upAxis;

    if (uOrientation == 1) {                    // horizontal: flat on world XZ
        rightAxis = vec3(1.0, 0.0, 0.0);
        upAxis    = vec3(0.0, 0.0, 1.0);
    } else if (uOrientation == 2) {             // vertical: yaw-only billboard
        vec3 f = uCamForward;
        float l = length(vec3(f.x, 0.0, f.z));
        f = l > 1e-5 ? vec3(f.x, 0.0, f.z) / l : vec3(0.0, 0.0, -1.0);
        rightAxis = normalize(cross(vec3(0.0, 1.0, 0.0), f));
        upAxis    = vec3(0.0, 1.0, 0.0);
    } else if (uOrientation == 3) {             // aligned to the emitter basis
        rightAxis = uBasisRight;
        upAxis    = uBasisUp;
    } else {                                    // 0/4: camera billboard
        rightAxis = uCamRight;
        upAxis    = uCamUp;
    }

    float rot = aParams.y;
    float stretch = 1.0;

    if (uOrientation == 4) {                    // velocity-aligned stretch
        vec2 screen = vec2(dot(aVelocity, rightAxis), dot(aVelocity, upAxis));
        float len = length(screen);
        if (len > 1e-4) {
            rot += atan(screen.y, screen.x);
            stretch = 1.0 + aParams.z;          // magnitude precomputed on CPU
        }
    }

    float c = cos(rot);
    float s = sin(rot);
    vec2 rc = vec2(aCorner.x * c - aCorner.y * s,
                   aCorner.x * s + aCorner.y * c);
    rc.x *= stretch;

    vec3 world = aOffset + rightAxis * (rc.x * size) + upAxis * (rc.y * size);

    vUv    = aUv.xy + (aCorner + 0.5) * aUv.zw;
    vColor = aColor;
    gl_Position = uViewProj * vec4(world, 1.0);
}
`;

const FRAG_BASE = `#version 300 es
precision highp float;

in vec2 vUv;
in vec4 vColor;

uniform sampler2D uTex;
uniform float uOpacity;
uniform int   uTintMode;      // 0 = multiply, 1 = add
uniform float uGamma;

out vec4 outColor;

void main() {
    vec4 tex = texture(uTex, vUv);
    vec3 rgb = uTintMode == 1 ? tex.rgb + vColor.rgb : tex.rgb * vColor.rgb;
    float a = tex.a * vColor.a * uOpacity;
    if (a < 0.0035) discard;
    outColor = vec4(pow(max(rgb, 0.0), vec3(uGamma)), a);
}
`;

const FRAG_SOFT = `#version 300 es
precision highp float;

in vec2 vUv;
in vec4 vColor;

uniform sampler2D uTex;
uniform sampler2D uDepthTex;
uniform vec2  uInvResolution;
uniform float uOpacity;
uniform float uSoftness;
uniform float uNear;
uniform float uFar;
uniform int   uTintMode;
uniform float uGamma;

out vec4 outColor;

float linearize(float d) {
    float z = d * 2.0 - 1.0;
    return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

void main() {
    vec4 tex = texture(uTex, vUv);
    vec3 rgb = uTintMode == 1 ? tex.rgb + vColor.rgb : tex.rgb * vColor.rgb;
    float a = tex.a * vColor.a * uOpacity;

    // Fade the particle out where it intersects scene geometry.
    vec2 screenUv = gl_FragCoord.xy * uInvResolution;
    float sceneDepth = linearize(texture(uDepthTex, screenUv).r);
    float fragDepth  = linearize(gl_FragCoord.z);
    a *= clamp((sceneDepth - fragDepth) / max(uSoftness, 1e-4), 0.0, 1.0);

    if (a < 0.0035) discard;
    outColor = vec4(pow(max(rgb, 0.0), vec3(uGamma)), a);
}
`;

/* -------------------------------------------------------------------------- */
/* Renderer                                                                    */
/* -------------------------------------------------------------------------- */

export class WebGLParticleRenderer extends RendererAdapter {
    /**
     * @param {WebGL2RenderingContext} gl
     * @param {object} [options]
     * @param {boolean} [options.clear=false] clear colour+depth before drawing
     * @param {number} [options.gamma=1] artistic trim: >1 darkens, <1 brightens
     * @param {boolean} [options.restoreState=true] snapshot/restore host GL state
     */
    constructor(gl, options = {}) {
        super();
        this.id = 'webgl2';
        if (!gl) throw new Error('[WebGLParticleRenderer] a WebGL2RenderingContext is required');
        this.gl = gl;
        this.clear = !!options.clear;
        this.gamma = options.gamma ?? 1;
        this.restoreState = options.restoreState !== false;
        this.contextLost = false;

        /** @type {Map<number, object>} emitterId → GPU resources */
        this._emitterGL = new Map();
        /** @type {Map<string, {texture:WebGLTexture,ready:boolean,bytes:number}>} */
        this._textures = new Map();
        /** @type {Map<string, object>} 'base' | 'soft' → program bundle */
        this._programs = new Map();

        this._cornerBuffer = null;
        this._indexBuffer = null;
        this._currentMaterial = null;
        this._currentProgram = null;
        this._lastCamera = null;
        this._saved = null;
        this._savedScratch = {
            program: null, vao: null, arrayBuffer: null, elementBuffer: null,
            blend: false, blendSrcRgb: 0, blendDstRgb: 0, blendSrcA: 0, blendDstA: 0,
            blendEqRgb: 0, blendEqA: 0, depthTest: false, depthMask: true, depthFunc: 0,
            cull: false, activeTexture: 0, tex2d: null
        };
        this._basisIsDefault = false;

        /** Optional scene depth, enables the 'soft' variant. */
        this._depthTexture = null;
        this._depthWidth = 1;
        this._depthHeight = 1;

        /* Per-frame counters — reset in beginFrame(). These are what stats()
           reports, because a HUD that says "draw calls" means "this frame".
           The base class already resets drawCalls/instances; we own the rest. */
        this.uploadedBytes = 0;
        this.textureUploads = 0;
        this.vaoBinds = 0;
        this.stateChanges = 0;

        /* Lifetime totals, for leak hunting and "how much did this cost over
           the whole session" questions. Never reset except by dispose(). */
        this.totalDrawCalls = 0;
        this.totalInstances = 0;
        this.totalStateChanges = 0;
        this.totalVaoBinds = 0;
        this.totalUploadedBytes = 0;
        this.totalTextureUploads = 0;

        this._initStatic();
    }

    /* ---------------------------------------------------------------------- */
    /* Setup                                                                   */
    /* ---------------------------------------------------------------------- */

    init(system, options = {}) {
        super.init(system, options);
        const gl = this.gl;
        const canvas = gl.canvas;
        if (canvas && typeof canvas.addEventListener === 'function') {
            this._canvas = canvas;
            this._onContextLost = (e) => {
                e.preventDefault();
                this.contextLost = true;
            };
            this._onContextRestored = () => {
                this.contextLost = false;
                this._emitterGL.clear();
                this._textures.clear();
                this._programs.clear();
                this._initStatic();
            };
            canvas.addEventListener('webglcontextlost', this._onContextLost);
            canvas.addEventListener('webglcontextrestored', this._onContextRestored);
        }
        return this;
    }

    _initStatic() {
        const gl = this.gl;

        this._cornerBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this._cornerBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
            -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5,
        ]), gl.STATIC_DRAW);

        this._indexBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._indexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);

        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }

    /**
     * Supply the scene's linearizable depth buffer to enable soft particles.
     * Without this, `material.softParticles` is silently ignored.
     * @param {WebGLTexture|null} texture depth packed as RGBA/DEPTH_COMPONENT
     * @param {number} width @param {number} height
     */
    setDepthTexture(texture, width, height) {
        this._depthTexture = texture || null;
        this._depthWidth = width || 1;
        this._depthHeight = height || 1;
        this._currentMaterial = null;      // force variant re-evaluation
        return this;
    }

    /* ---------------------------------------------------------------------- */
    /* Programs                                                                */
    /* ---------------------------------------------------------------------- */

    _program(variant) {
        let p = this._programs.get(variant);
        if (p) return p;
        const gl = this.gl;
        const vs = this._shader(gl.VERTEX_SHADER, VERT);
        const fs = this._shader(gl.FRAGMENT_SHADER, variant === 'soft' ? FRAG_SOFT : FRAG_BASE);
        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(program);
            gl.deleteProgram(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            throw new Error(`[WebGLParticleRenderer] program link failed (${variant}): ${log}`);
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);

        const loc = (n) => gl.getUniformLocation(program, n);
        p = {
            variant,
            program,
            uViewProj: loc('uViewProj'),
            uCamRight: loc('uCamRight'),
            uCamUp: loc('uCamUp'),
            uCamForward: loc('uCamForward'),
            uBasisRight: loc('uBasisRight'),
            uBasisUp: loc('uBasisUp'),
            uBasisForward: loc('uBasisForward'),
            uSizeScale: loc('uSizeScale'),
            uOrientation: loc('uOrientation'),
            uTex: loc('uTex'),
            uOpacity: loc('uOpacity'),
            uTintMode: loc('uTintMode'),
            uGamma: loc('uGamma'),
            uDepthTex: loc('uDepthTex'),
            uInvResolution: loc('uInvResolution'),
            uSoftness: loc('uSoftness'),
            uNear: loc('uNear'),
            uFar: loc('uFar'),
        };
        this._programs.set(variant, p);
        return p;
    }

    _shader(type, source) {
        const gl = this.gl;
        const sh = gl.createShader(type);
        gl.shaderSource(sh, source);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            const log = gl.getShaderInfoLog(sh);
            gl.deleteShader(sh);
            throw new Error(`[WebGLParticleRenderer] shader compile failed: ${log}\n${source}`);
        }
        return sh;
    }

    _useProgram(p, camera) {
        const gl = this.gl;
        gl.useProgram(p.program);
        this._currentProgram = p;
        this._applyCameraUniforms(p, camera);
    }

    _applyCameraUniforms(p, camera) {
        const gl = this.gl;
        gl.uniformMatrix4fv(p.uViewProj, false, camera.viewProjection);
        gl.uniform3f(p.uCamRight, camera.right.x, camera.right.y, camera.right.z);
        gl.uniform3f(p.uCamUp, camera.up.x, camera.up.y, camera.up.z);
        gl.uniform3f(p.uCamForward, camera.forward.x, camera.forward.y, camera.forward.z);
        gl.uniform1f(p.uGamma, this.gamma);
        if (p.variant === 'soft') {
            gl.uniform1i(p.uDepthTex, 1);
            gl.uniform2f(p.uInvResolution, 1 / this._depthWidth, 1 / this._depthHeight);
            gl.uniform1f(p.uNear, camera.near ?? 0.1);
            gl.uniform1f(p.uFar, camera.far ?? 1000);
        }
        this._lastCamera = camera;
    }

    /* ---------------------------------------------------------------------- */
    /* Textures                                                                */
    /* ---------------------------------------------------------------------- */

    _texture(texSource) {
        if (!texSource) return null;
        const gl = this.gl;
        const hit = this._textures.get(texSource.key);
        if (hit) {
            // A URL texture may still have been loading when first uploaded.
            if (!hit.ready && texSource.ready) this._uploadTexture(hit, texSource);
            return hit.texture;
        }
        const texture = gl.createTexture();
        const record = { texture, ready: false, bytes: 0, key: texSource.key };
        this._textures.set(texSource.key, record);
        texSource.addHandle(this.id, {
            texture,
            update: (src) => this._uploadTexture(record, src),
            dispose: () => {
                if (!this.contextLost) gl.deleteTexture(record.texture);
                this._textures.delete(texSource.key);
            },
        });
        this._uploadTexture(record, texSource);
        return texture;
    }

    _uploadTexture(record, src) {
        const gl = this.gl;
        if (!src || !src.data || !src.ready) return;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, record.texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, src.width, src.height, 0,
            gl.RGBA, gl.UNSIGNED_BYTE, src.data);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.generateMipmap(gl.TEXTURE_2D);
        record.ready = true;
        record.bytes = src.width * src.height * 4 * 1.34;   // incl. mip chain
        this.textureUploads++;
        this.totalTextureUploads++;
    }

    /* ---------------------------------------------------------------------- */
    /* Per-emitter GPU resources                                               */
    /* ---------------------------------------------------------------------- */

    _emitterResources(data) {
        const gl = this.gl;
        const id = data.emitter.id;
        const capacity = data.emitter.capacity;
        let g = this._emitterGL.get(id);

        if (g && (g.capacity !== capacity || g.useVelocity !== data.useVelocity)) {
            this._freeEmitterGL(g);
            g = null;
        }
        if (!g) {
            g = this._createEmitterGL(capacity, data.useVelocity);
            this._emitterGL.set(id, g);
        }

        // The trail instance slab is shared and can grow; track its capacity.
        if (data.trailCount > 0) {
            const need = this.system ? this.system.pool.trailInstanceCapacity : data.trailBase + data.trailCount;
            if (!g.trailVao || g.trailCapacity < need) this._createTrailGL(g, need);
        }
        void gl;
        return g;
    }

    _createEmitterGL(capacity, useVelocity) {
        const gl = this.gl;
        const g = {
            capacity,
            useVelocity,
            vao: gl.createVertexArray(),
            posBuf: gl.createBuffer(),
            colBuf: gl.createBuffer(),
            paramBuf: gl.createBuffer(),
            uvBuf: gl.createBuffer(),
            velBuf: useVelocity ? gl.createBuffer() : null,
            posBytes: 0, colBytes: 0, paramBytes: 0, uvBytes: 0, velBytes: 0,
            trailVao: null, trailPosBuf: null, trailParamBuf: null, trailColBuf: null,
            trailCapacity: 0,
        };

        gl.bindVertexArray(g.vao);

        // location 0 — shared quad corner, per-vertex
        gl.bindBuffer(gl.ARRAY_BUFFER, this._cornerBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(0, 0);

        const inst = (loc, buffer, size) => {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, capacity * size * 4, gl.DYNAMIC_DRAW);
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
            gl.vertexAttribDivisor(loc, 1);
        };
        inst(1, g.posBuf, 3);
        inst(2, g.colBuf, 4);
        inst(3, g.paramBuf, 4);
        inst(4, g.uvBuf, 4);
        if (useVelocity) {
            inst(5, g.velBuf, 3);
        } else {
            // Disabled → reads the constant (0,0,0,0) pinned in beginFrame(),
            // which makes the shader's stretch branch a no-op.
            gl.disableVertexAttribArray(5);
        }

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._indexBuffer);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);

        g.posBytes = capacity * 3 * 4;
        g.colBytes = capacity * 4 * 4;
        g.paramBytes = capacity * 4 * 4;
        g.uvBytes = capacity * 4 * 4;
        g.velBytes = useVelocity ? capacity * 3 * 4 : 0;
        return g;
    }

    _createTrailGL(g, capacity) {
        const gl = this.gl;
        if (g.trailVao) this._freeTrailGL(g);
        g.trailCapacity = capacity;
        g.trailVao = gl.createVertexArray();
        g.trailPosBuf = gl.createBuffer();
        g.trailParamBuf = gl.createBuffer();
        g.trailColBuf = gl.createBuffer();

        gl.bindVertexArray(g.trailVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._cornerBuffer);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(0, 0);

        const inst = (loc, buffer, size) => {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, capacity * size * 4, gl.DYNAMIC_DRAW);
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
            gl.vertexAttribDivisor(loc, 1);
        };
        inst(1, g.trailPosBuf, 3);
        inst(2, g.trailColBuf, 4);
        inst(3, g.trailParamBuf, 4);

        // Trails use the full texture tile and never stretch.
        gl.disableVertexAttribArray(4);
        gl.disableVertexAttribArray(5);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._indexBuffer);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    _freeTrailGL(g) {
        const gl = this.gl;
        if (!g.trailVao) return;
        gl.deleteVertexArray(g.trailVao);
        gl.deleteBuffer(g.trailPosBuf);
        gl.deleteBuffer(g.trailParamBuf);
        gl.deleteBuffer(g.trailColBuf);
        g.trailVao = null;
        g.trailPosBuf = g.trailParamBuf = g.trailColBuf = null;
        g.trailCapacity = 0;
    }

    _freeEmitterGL(g) {
        if (!g) return;
        const gl = this.gl;
        this._freeTrailGL(g);
        gl.deleteVertexArray(g.vao);
        gl.deleteBuffer(g.posBuf);
        gl.deleteBuffer(g.colBuf);
        gl.deleteBuffer(g.paramBuf);
        gl.deleteBuffer(g.uvBuf);
        if (g.velBuf) gl.deleteBuffer(g.velBuf);
    }

    /* ---------------------------------------------------------------------- */
    /* Frame                                                                   */
    /* ---------------------------------------------------------------------- */

    beginFrame(camera, system) {
        super.beginFrame(camera, system);
        this.stateChanges = 0;
        this.vaoBinds = 0;
        this.uploadedBytes = 0;
        this.textureUploads = 0;
        if (this.contextLost) return;
        const gl = this.gl;

        if (this.restoreState) {
            const s = this._savedScratch;
            s.program = gl.getParameter(gl.CURRENT_PROGRAM);
            s.vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
            s.arrayBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
            s.elementBuffer = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
            s.blend = gl.isEnabled(gl.BLEND);
            s.blendSrcRgb = gl.getParameter(gl.BLEND_SRC_RGB);
            s.blendDstRgb = gl.getParameter(gl.BLEND_DST_RGB);
            s.blendSrcA = gl.getParameter(gl.BLEND_SRC_ALPHA);
            s.blendDstA = gl.getParameter(gl.BLEND_DST_ALPHA);
            s.blendEqRgb = gl.getParameter(gl.BLEND_EQUATION_RGB);
            s.blendEqA = gl.getParameter(gl.BLEND_EQUATION_ALPHA);
            s.depthTest = gl.isEnabled(gl.DEPTH_TEST);
            s.depthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
            s.depthFunc = gl.getParameter(gl.DEPTH_FUNC);
            s.cull = gl.isEnabled(gl.CULL_FACE);
            s.activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
            s.tex2d = gl.getParameter(gl.TEXTURE_BINDING_2D);
            this._saved = s;
        }

        if (this.clear) gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

        gl.enable(gl.BLEND);
        gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(false);
        gl.disable(gl.CULL_FACE);

        // Pin the constant values read by disabled instanced attributes:
        //   location 4 (aUv)      → full texture tile, used by trail quads
        //   location 5 (aVelocity)→ zero, so the stretch branch is a no-op
        gl.vertexAttrib4f(4, 0, 0, 1, 1);
        gl.vertexAttrib4f(5, 0, 0, 0, 1);

        this._currentMaterial = null;
        this._currentProgram = null;
        this._basisIsDefault = false;
        this._lastCamera = camera;
        this._camera = camera;
    }

    /**
     * Bind everything a material needs. Returns true when GPU state actually
     * changed, so ParticleSystem can report real state-change savings.
     */
    setMaterial(material, camera) {
        if (this.contextLost || !material) return false;
        const gl = this.gl;
        if (this._currentMaterial === material) return false;
        this._currentMaterial = material;
        this.stateChanges++;
        this.totalStateChanges++;

        /* program variant — decided here, never mid-draw */
        const wantSoft = !!material.softParticles && !!this._depthTexture;
        const p = this._program(wantSoft ? 'soft' : 'base');
        if (this._currentProgram !== p) {
            this._useProgram(p, camera);
            this._basisIsDefault = false;
        } else if (this._lastCamera !== camera) {
            this._applyCameraUniforms(p, camera);
        }

        /* blend */
        gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
        switch (resolveBlendMode(material.blendMode)) {
            case 'add':
                gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
                break;
            case 'premultiplied':
                gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                break;
            case 'multiply':
                gl.blendFuncSeparate(gl.DST_COLOR, gl.ZERO, gl.ZERO, gl.ONE);
                break;
            case 'screen':
                gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                break;
            case 'subtract':
                gl.blendEquationSeparate(gl.FUNC_SUBTRACT, gl.FUNC_ADD);
                gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
                break;
            case 'normal':
            default:
                gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                break;
        }

        /* depth */
        if (material.depthTest) gl.enable(gl.DEPTH_TEST);
        else gl.disable(gl.DEPTH_TEST);
        gl.depthMask(!!material.depthWrite);

        /* texture + per-material uniforms */
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._texture(material.texture));
        if (p.variant === 'soft') {
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D, this._depthTexture);
            gl.activeTexture(gl.TEXTURE0);
            gl.uniform1f(p.uSoftness, material.softness);
        }
        gl.uniform1i(p.uTex, 0);
        gl.uniform1f(p.uOpacity, material.opacity);
        gl.uniform1i(p.uTintMode, material.tintMode === 'add' ? 1 : 0);
        gl.uniform1f(p.uSizeScale, material.sizeScale);

        return true;
    }

    /**
     * Upload one emitter's live slab and draw it (plus its trail, if any).
     * @returns {number} draw calls issued
     */
    drawEmitter(data, camera) {
        if (this.contextLost || !data || !data.visible || data.count === 0) return 0;
        const gl = this.gl;
        const p = this._currentProgram;
        if (!p) return 0;

        const g = this._emitterResources(data);
        if (!g) return 0;

        gl.uniform1i(p.uOrientation, ORIENTATION_CODE[data.orientation] ?? 0);
        if (data.orientation === 'aligned') {
            const e = data.emitter;
            gl.uniform3f(p.uBasisRight, e.right.x, e.right.y, e.right.z);
            gl.uniform3f(p.uBasisUp, e.up.x, e.up.y, e.up.z);
            gl.uniform3f(p.uBasisForward, e.direction.x, e.direction.y, e.direction.z);
            this._basisIsDefault = false;
        } else if (!this._basisIsDefault) {
            gl.uniform3f(p.uBasisRight, 1, 0, 0);
            gl.uniform3f(p.uBasisUp, 0, 1, 0);
            gl.uniform3f(p.uBasisForward, 0, 0, 1);
            this._basisIsDefault = true;
        }

        let draws = 0;
        const n = data.count;
        const b = data.base;

        /* ---- main quad pass ---- */
        gl.bindVertexArray(g.vao);
        this.vaoBinds++;
        this.totalVaoBinds++;

        gl.bindBuffer(gl.ARRAY_BUFFER, g.posBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.positions, b * 3, n * 3);
        this.uploadedBytes += n * 12;
        this.totalUploadedBytes += n * 12;

        gl.bindBuffer(gl.ARRAY_BUFFER, g.colBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.colors, b * 4, n * 4);
        this.uploadedBytes += n * 16;
        this.totalUploadedBytes += n * 16;

        gl.bindBuffer(gl.ARRAY_BUFFER, g.paramBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.params, b * 4, n * 4);
        this.uploadedBytes += n * 16;
        this.totalUploadedBytes += n * 16;

        gl.bindBuffer(gl.ARRAY_BUFFER, g.uvBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.uvs, b * 4, n * 4);
        this.uploadedBytes += n * 16;
        this.totalUploadedBytes += n * 16;

        if (g.useVelocity && g.velBuf && data.useVelocity && data.velocityBase >= 0) {
            gl.bindBuffer(gl.ARRAY_BUFFER, g.velBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.velocities, data.velocityBase * 3, n * 3);
            this.uploadedBytes += n * 12;
            this.totalUploadedBytes += n * 12;
        }

        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, n);
        draws++;
        this.drawCalls++;
        this.instances += n;
        this.totalDrawCalls++;
        this.totalInstances += n;

        /* ---- trail pass: same program, same material state ---- */
        if (data.trailCount > 0 && g.trailVao) {
            const tn = data.trailCount;
            const tb = data.trailBase;
            gl.bindVertexArray(g.trailVao);
            this.vaoBinds++;
        this.totalVaoBinds++;

            gl.bindBuffer(gl.ARRAY_BUFFER, g.trailPosBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.trailPositions, tb * 3, tn * 3);

            gl.bindBuffer(gl.ARRAY_BUFFER, g.trailColBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.trailColors, tb * 4, tn * 4);

            gl.bindBuffer(gl.ARRAY_BUFFER, g.trailParamBuf);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.trailParams, tb * 4, tn * 4);

            this.uploadedBytes += tn * 44;
            this.totalUploadedBytes += tn * 44;
            gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, tn);
            draws++;
            this.drawCalls++;
            this.instances += tn;
            this.totalDrawCalls++;
            this.totalInstances += tn;
        }

        gl.bindVertexArray(null);
        return draws;
    }

    endFrame(camera, system) {
        if (this.contextLost) return;
        const gl = this.gl;
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
        gl.depthMask(true);

        if (this.restoreState && this._saved) {
            const s = this._saved;
            gl.useProgram(s.program);
            gl.bindVertexArray(s.vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, s.arrayBuffer);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.elementBuffer);
            if (s.blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
            gl.blendFuncSeparate(s.blendSrcRgb, s.blendDstRgb, s.blendSrcA, s.blendDstA);
            gl.blendEquationSeparate(s.blendEqRgb, s.blendEqA);
            if (s.depthTest) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
            gl.depthMask(s.depthMask);
            gl.depthFunc(s.depthFunc);
            if (s.cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
            gl.activeTexture(s.activeTexture);
            gl.bindTexture(gl.TEXTURE_2D, s.tex2d);
            this._saved = null;
        }
        this._currentMaterial = null;
        this._currentProgram = null;
    }

    onEmitterRemoved(emitter) {
        const g = this._emitterGL.get(emitter.id);
        if (g) {
            this._freeEmitterGL(g);
            this._emitterGL.delete(emitter.id);
        }
    }

    resize(width, height, pixelRatio = 1) {
        this.viewportWidth = width;
        this.viewportHeight = height;
        this.pixelRatio = pixelRatio;
    }

    stats() {
        let textureBytes = 0, bufferBytes = 0;
        for (const t of this._textures.values()) textureBytes += t.bytes || 0;
        for (const g of this._emitterGL.values()) {
            bufferBytes += g.posBytes + g.colBytes + g.paramBytes + g.uvBytes + g.velBytes;
            if (g.trailCapacity) bufferBytes += g.trailCapacity * 11 * 4;
        }
        return {
            id: this.id,
            /* ---- this frame ---- */
            drawCalls: this.drawCalls,
            instances: this.instances,
            vaoBinds: this.vaoBinds,
            stateChanges: this.stateChanges,
            textureUploads: this.textureUploads,
            uploadedKB: Math.round(this.uploadedBytes / 1024 * 10) / 10,
            /* ---- since init ---- */
            totalDrawCalls: this.totalDrawCalls,
            totalInstances: this.totalInstances,
            totalStateChanges: this.totalStateChanges,
            totalVaoBinds: this.totalVaoBinds,
            totalTextureUploads: this.totalTextureUploads,
            totalUploadedMB: Math.round(this.totalUploadedBytes / 1048576 * 100) / 100,
            /* ---- resident resources ---- */
            emitterVAOs: this._emitterGL.size,
            programs: this._programs.size,
            textures: this._textures.size,
            textureMB: Math.round(textureBytes / 1048576 * 100) / 100,
            bufferMB: Math.round(bufferBytes / 1048576 * 100) / 100,
            softParticles: !!this._depthTexture,
            contextLost: this.contextLost,
        };
    }

    /** Release every GPU object this adapter created. */
    dispose() {
        if (this._canvas && typeof this._canvas.removeEventListener === 'function') {
            if (this._onContextLost) this._canvas.removeEventListener('webglcontextlost', this._onContextLost);
            if (this._onContextRestored) this._canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
            this._canvas = null;
            this._onContextLost = null;
            this._onContextRestored = null;
        }
        const gl = this.gl;
        if (gl && !this.contextLost) {
            for (const g of this._emitterGL.values()) this._freeEmitterGL(g);
            for (const t of this._textures.values()) gl.deleteTexture(t.texture);
            for (const p of this._programs.values()) gl.deleteProgram(p.program);
            if (this._cornerBuffer) gl.deleteBuffer(this._cornerBuffer);
            if (this._indexBuffer) gl.deleteBuffer(this._indexBuffer);
        }
        this._emitterGL.clear();
        this._textures.clear();
        this._programs.clear();
        this._cornerBuffer = this._indexBuffer = null;
        this._currentMaterial = this._currentProgram = null;
        this._depthTexture = null;
        this.gl = null;
        this.system = null;
    }
}

export default WebGLParticleRenderer;
