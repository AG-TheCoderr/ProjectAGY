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

// WebGL2 filters RGBA16F volumes in hardware. Keep the allocation while
// dragging controls and preserve sub-byte differences in the shadow range.
export function buildLUTTexture(data, size, previous = null) {
    const reuse = previous?.image?.width === size && previous.type === THREE.HalfFloatType;
    const tex = reuse ? previous : new THREE.Data3DTexture(new Uint16Array(size ** 3 * 4), size, size, size);
    const rgba = tex.image.data;
    const half = THREE.DataUtils.toHalfFloat;
    for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
        rgba[j] = half(data[i]);
        rgba[j + 1] = half(data[i + 1]);
        rgba[j + 2] = half(data[i + 2]);
        rgba[j + 3] = 0x3c00;
    }
    if (!reuse) {
        tex.format = THREE.RGBAFormat;
        tex.type = THREE.HalfFloatType;
        tex.minFilter = tex.magFilter = THREE.LinearFilter;
        tex.wrapS = tex.wrapT = tex.wrapR = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = false;
        tex.unpackAlignment = 1;
    }
    tex.needsUpdate = true;
    return tex;
}

export const MAX_CUBE_BYTES = 16 * 1024 * 1024;

// The working space is linear RGB in [0,1]. Reject incompatible domains
// explicitly instead of silently applying a log or HDR transform as SDR.
export function parseCubeLUT(text) {
    if (text.length > MAX_CUBE_BYTES) throw new Error('File exceeds 16 MB');
    let size = 0, data = null, index = 0, params = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (line.startsWith('# AGY_PARAMS')) {
            try { params = JSON.parse(line.slice(12)); } catch { /* Optional metadata */ }
        }
        if (!line || line.startsWith('#') || /^TITLE\s/i.test(line)) continue;
        const parts = line.split('#', 1)[0].trim().split(/\s+/);
        if (parts[0] === 'LUT_3D_SIZE') {
            size = Number(parts[1]);
            if (data || parts.length !== 2 || !Number.isInteger(size) || size < 2 || size > 65)
                throw new Error('Use one 3D cube with 2–65 points per axis');
            data = new Float32Array(size ** 3 * 3);
        } else if (parts[0] === 'DOMAIN_MIN' || parts[0] === 'DOMAIN_MAX') {
            const limit = parts[0] === 'DOMAIN_MIN' ? 0 : 1;
            if (parts.length !== 4 || parts.slice(1).some(x => Number(x) !== limit))
                throw new Error('Use a linear 0–1 input domain');
        } else if (parts[0] === 'LUT_3D_INPUT_RANGE') {
            if (parts.length !== 3 || +parts[1] !== 0 || +parts[2] !== 1)
                throw new Error('Use a linear 0–1 input domain');
        } else {
            if (!data || parts.length !== 3 || index >= data.length) throw new Error('Invalid 3D cube data');
            for (const value of parts) {
                const channel = Number(value);
                if (!Number.isFinite(channel)) throw new Error('Invalid color sample');
                data[index++] = THREE.MathUtils.clamp(channel, 0, 1);
            }
        }
    }
    if (!data || index !== data.length) throw new Error('Incomplete 3D cube');
    return { data, size, params };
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
