import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export const CombinedFiltreShader = {
    uniforms: {
        'tDiffuse': { value: null },
        
        // Color Correction
        'filtreEnabled': { value: false },
        'brightness': { value: 1.0 },
        'contrast': { value: 1.0 },
        'saturation': { value: 1.0 },

        // Cinematic Overlay
        'cinematicEnabled': { value: false },
        'vignetteDarkness': { value: 1.5 },
        'vignetteOffset': { value: 1.0 },
        'letterboxSize': { value: 0.1 } 
    },
    vertexShader: [
        'varying vec2 vUv;',
        'void main() {',
        '    vUv = uv;',
        '    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
        '}'
    ].join('\n'),
    fragmentShader: [
        'uniform sampler2D tDiffuse;',
        'uniform bool filtreEnabled;',
        'uniform float brightness;',
        'uniform float contrast;',
        'uniform float saturation;',
        
        'uniform bool cinematicEnabled;',
        'uniform float vignetteDarkness;',
        'uniform float vignetteOffset;',
        'uniform float letterboxSize;',
        
        'varying vec2 vUv;',
        'void main() {',
        '    // 1. Check Letterbox first to render black bars and save texture operations',
        '    if (cinematicEnabled && letterboxSize > 0.001) {',
        '        if (vUv.y < letterboxSize || vUv.y > (1.0 - letterboxSize)) {',
        '            gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);',
        '            return;',
        '        }',
        '    }',
        '    ',
        '    vec4 texel = texture2D(tDiffuse, vUv);',
        '    ',
        '    // 2. Color Correction',
        '    if (filtreEnabled) {',
        '        texel.rgb = (texel.rgb - 0.5) * contrast + 0.5;',
        '        texel.rgb *= brightness;',
        '        float luminance = dot(texel.rgb, vec3(0.299, 0.587, 0.114));',
        '        texel.rgb = mix(vec3(luminance), texel.rgb, saturation);',
        '    }',
        '    ',
        '    // 3. Smooth Cinematic Vignette',
        '    if (cinematicEnabled && vignetteDarkness > 0.001) {',
        '        vec2 vigUv = vUv - vec2(0.5);',
        '        if (letterboxSize > 0.001 && letterboxSize < 0.49) {',
        '            vigUv.y = (vUv.y - 0.5) / (1.0 - 2.0 * letterboxSize);',
        '        }',
        '        float dist = length(vigUv * vec2(vignetteOffset));',
        '        float vig = smoothstep(0.80, 0.25, dist);',
        '        float darkFactor = clamp(vignetteDarkness / 2.5, 0.0, 1.0);',
        '        texel.rgb *= mix(1.0 - darkFactor, 1.0, vig);',
        '    }',
        '    ',
        '    gl_FragColor = texel;',
        '}'
    ].join('\n')
};

export function createCombinedPass() {
    const pass = new ShaderPass(CombinedFiltreShader);
    pass.enabled = false;
    return pass;
}
