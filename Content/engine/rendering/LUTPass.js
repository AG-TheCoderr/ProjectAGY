import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * LUT color grading pass.
 * Uses a 3D texture (Data3DTexture) — single trilinear sample, cheaper than
 * doing brightness/contrast/saturation arithmetic per-fragment.
 */
export const LUTShader = {
    uniforms: {
        'tDiffuse': { value: null },
        'lut': { value: null },
        'lutSize': { value: 32.0 },
        'intensity': { value: 1.0 },   // 0 = original, 1 = full LUT
        'enabled': { value: true }
    },
    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */`
        precision highp float;
        precision highp sampler3D;

        uniform sampler2D tDiffuse;
        uniform sampler3D lut;
        uniform float lutSize;
        uniform float intensity;
        uniform bool enabled;
        varying vec2 vUv;

        void main() {
            vec4 texel = texture2D(tDiffuse, vUv);

            if (enabled && intensity > 0.001) {
                // Inset by half a texel on each side so we sample texel centers,
                // not edges — prevents clipping at pure black / pure white.
                float scale = (lutSize - 1.0) / lutSize;
                float offset = 1.0 / (2.0 * lutSize);

                // Branchless HDR dynamic range preservation:
                // If maxVal > 1.0, normalize into [0, 1] for 3D LUT sampling, then re-boost.
                // If maxVal <= 1.0, boost is 1.0, executing seamlessly in 1 hardware texture cycle.
                float maxVal = max(texel.r, max(texel.g, texel.b));
                float boost = max(1.0, maxVal);
                vec3 norm = texel.rgb / boost;
                vec3 uvw = clamp(norm, 0.0, 1.0) * scale + offset;
                vec3 graded = texture(lut, uvw).rgb * boost;

                texel.rgb = mix(texel.rgb, graded, intensity);
            }

            gl_FragColor = texel;
        }
    `
};

export function createLUTPass() {
    const pass = new ShaderPass(LUTShader);
    pass.enabled = false;

    // Seed with a 2x2x2 identity texture so uniforms are never null/unbound in WebGL
    const initial = createIdentityLUT(2);
    pass.uniforms.lut.value = buildLUTTexture(initial.data, 2);
    pass.uniforms.lutSize.value = 2.0;

    const origDispose = pass.dispose ? pass.dispose.bind(pass) : null;
    pass.dispose = function() {
        if (pass.uniforms && pass.uniforms.lut && pass.uniforms.lut.value) {
            pass.uniforms.lut.value.dispose();
            pass.uniforms.lut.value = null;
        }
        if (origDispose) origDispose();
        else if (pass.material) pass.material.dispose();
    };

    return pass;
}

/**
 * Builds a Data3DTexture from a flat RGB Float32Array (size^3 * 3 entries).
 */
export function buildLUTTexture(data, size) {
    const rgba = new Uint8Array(size * size * size * 4);
    for (let i = 0; i < size * size * size; i++) {
        rgba[i * 4 + 0] = Math.round(THREE.MathUtils.clamp(data[i * 3 + 0], 0, 1) * 255);
        rgba[i * 4 + 1] = Math.round(THREE.MathUtils.clamp(data[i * 3 + 1], 0, 1) * 255);
        rgba[i * 4 + 2] = Math.round(THREE.MathUtils.clamp(data[i * 3 + 2], 0, 1) * 255);
        rgba[i * 4 + 3] = 255;
    }

    const tex = new THREE.Data3DTexture(rgba, size, size, size);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.wrapR = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.unpackAlignment = 1;
    tex.needsUpdate = true;
    return tex;
}

/**
 * Parses an Adobe .cube LUT file (text).
 * Returns { data: Float32Array, size: number, params: object|null }.
 */
export function parseCubeLUT(text) {
    const lines = text.split(/\r?\n/);
    let size = 0;
    let metaParams = null;
    const values = [];

    for (const raw of lines) {
        const trimmed = raw.trim();
        if (trimmed.startsWith('# AGY_PARAMS')) {
            try {
                const jsonStr = trimmed.slice('# AGY_PARAMS'.length).trim();
                metaParams = JSON.parse(jsonStr);
            } catch (e) {
                console.warn('Failed to parse AGY_PARAMS metadata from .cube:', e);
            }
            continue;
        }

        const line = raw.split('#')[0].trim();
        if (!line) continue;

        if (line.startsWith('LUT_3D_SIZE')) {
            size = parseInt(line.split(/\s+/)[1], 10);
            continue;
        }
        // Skip metadata keywords (e.g. TITLE, DOMAIN_MIN, DOMAIN_MAX, LUT_1D_SIZE)
        if (/^[A-Z_]+/.test(line)) continue;

        const parts = line.split(/\s+/).map(Number);
        if (parts.length === 3 && parts.every(n => !isNaN(n))) {
            values.push(parts[0], parts[1], parts[2]);
        }
    }

    if (!size) throw new Error('No LUT_3D_SIZE found in .cube file');
    const expected = size * size * size * 3;
    if (values.length !== expected) {
        throw new Error(`LUT data mismatch: got ${values.length / 3} entries, expected ${expected / 3} (${size}^3)`);
    }

    return { data: new Float32Array(values), size, params: metaParams };
}

/**
 * Generates a neutral identity LUT — the starting point for the in-game editor.
 */
export function createIdentityLUT(size = 32) {
    const data = new Float32Array(size * size * size * 3);
    let i = 0;
    for (let b = 0; b < size; b++) {
        for (let g = 0; g < size; g++) {
            for (let r = 0; r < size; r++) {
                data[i++] = r / (size - 1);
                data[i++] = g / (size - 1);
                data[i++] = b / (size - 1);
            }
        }
    }
    return { data, size };
}
