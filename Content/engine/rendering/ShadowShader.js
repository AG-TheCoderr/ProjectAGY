import * as THREE from 'three';

// Three r160 shares this filter across lit materials. Dense foliage only reads
// the depth once. Medium and above refine mixed visibility at shadow edges.
export const SHADOW_SHADER_UNIFORMS = Object.freeze({
    uAgyShadowMode: { value: 2.0 },
    uAgyShadowRadius: { value: 1.55 },
    uAgyShadowFadeStart: { value: 0.78 },
    uAgyShadowPcss: { value: 0.0 },
    uAgyShadowMaxPenumbra: { value: 1.0 }
});

export const SHADOW_SHADER_TIER_PARAMS = Object.freeze({
    OFF: Object.freeze({ mode: 0.0, radius: 1.0, fadeStart: 0.78, pcss: 0.0, maxPenumbra: 1.0 }),
    LOW: Object.freeze({ mode: 1.0, radius: 1.35, fadeStart: 0.76, pcss: 0.0, maxPenumbra: 1.0 }),
    MEDIUM: Object.freeze({ mode: 2.0, radius: 1.55, fadeStart: 0.78, pcss: 0.0, maxPenumbra: 1.0 }),
    HIGH: Object.freeze({ mode: 3.0, radius: 1.35, fadeStart: 0.80, pcss: 0.85, maxPenumbra: 3.1 }),
    ULTRA: Object.freeze({ mode: 3.0, radius: 1.45, fadeStart: 0.82, pcss: 1.0, maxPenumbra: 3.8 })
});

const _attachedMaterials = new WeakSet();
const _visitedAttach = new Set();

const _CUSTOM_UNIFORM_DECL = `
	uniform float uAgyShadowMode;
	uniform float uAgyShadowRadius;
	uniform float uAgyShadowFadeStart;
	uniform float uAgyShadowPcss;
	uniform float uAgyShadowMaxPenumbra;
`;

const _CUSTOM_GET_SHADOW_BODY = `
    float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
        shadowCoord.xyz /= shadowCoord.w;
        shadowCoord.z += shadowBias;
        vec2 uv = shadowCoord.xy;
        float z = shadowCoord.z;
        float edgeDist = 2.0 * max( abs( uv.x - 0.5 ), abs( uv.y - 0.5 ) );
        if ( edgeDist >= 1.0 || z <= 0.0 || z >= 1.0 ) return 1.0;

        float shadow;
        #if defined( SHADOWMAP_TYPE_VSM )
            shadow = VSMShadow( shadowMap, uv, z );
        #elif defined( AGY_FOLIAGE )
            // A blade is often narrower than a texel. Never do a full PCSS
            // search per fragment across thousands of overlapping blades.
            shadow = texture2DCompare( shadowMap, uv, z );
        #elif defined( SHADOWMAP_TYPE_PCF )
            // Four nearest depth comparisons, interpolated in shadow space.
            vec2 pixel = uv * shadowMapSize - 0.5;
            vec2 f = fract( pixel );
            vec2 stepUV = 1.0 / shadowMapSize;
            vec2 base = ( floor( pixel ) + 0.5 ) * stepUV;
            shadow = mix(
                mix( texture2DCompare( shadowMap, base, z ), texture2DCompare( shadowMap, base + vec2( stepUV.x, 0.0 ), z ), f.x ),
                mix( texture2DCompare( shadowMap, base + vec2( 0.0, stepUV.y ), z ), texture2DCompare( shadowMap, base + stepUV, z ), f.x ), f.y );
        #elif defined( SHADOWMAP_TYPE_PCF_SOFT )
            float radius = uAgyShadowRadius > 0.0 ? uAgyShadowRadius : max( 1.0, shadowRadius );
            float effPcss = uAgyShadowPcss;
            vec2 rad = radius / shadowMapSize;
            vec2 probe = rad * ( 0.64 + 0.82 * effPcss );
            // Keep a center tap so a thin blade or foot inside the probes
            // still registers. Reuse the four depths for blocker estimation.
            float center = texture2DCompare( shadowMap, uv, z );
            vec4 depths = vec4(
                unpackRGBAToDepth( texture2D( shadowMap, uv + probe ) ),
                unpackRGBAToDepth( texture2D( shadowMap, uv - probe ) ),
                unpackRGBAToDepth( texture2D( shadowMap, uv + vec2( probe.x, -probe.y ) ) ),
                unpackRGBAToDepth( texture2D( shadowMap, uv + vec2( -probe.x, probe.y ) ) ) );
            vec4 lit = step( vec4( z ), depths );
            float sum = center + dot( lit, vec4( 1.0 ) );
            shadow = sum * 0.2;
            if ( sum > 0.0 && sum < 5.0 ) {
                // Anchor interleaved gradient noise to the sun's texels so
                // panning the camera doesn't crawl across stationary edges.
                float ign = fract( 52.9829189 * fract( dot( floor( uv * shadowMapSize ), vec2( 0.06711056, 0.00583715 ) ) ) );
                float angle = ign * 1.5707963;
                float s = sin( angle ), c = cos( angle );
                mat2 rot = mat2( c, -s, s, c );
                bool soft = uAgyShadowMode >= 2.5;
                if ( soft ) {
                    vec4 blockers = 1.0 - lit;
                    float gap = dot( blockers, vec4( z ) - depths ) / max( 1.0, dot( blockers, vec4( 1.0 ) ) );
                    float penumbra = mix( 0.68, uAgyShadowMaxPenumbra, clamp( gap * 38.0, 0.0, 1.0 ) );
                    rad *= mix( 1.0, penumbra, effPcss );
                    sum = center;
                }
                sum += texture2DCompare( shadowMap, uv + ( rot * vec2( -0.326, -0.406 ) ) * rad, z )
                     + texture2DCompare( shadowMap, uv + ( rot * vec2( -0.840, -0.074 ) ) * rad, z )
                     + texture2DCompare( shadowMap, uv + ( rot * vec2(  0.185,  0.761 ) ) * rad, z )
                     + texture2DCompare( shadowMap, uv + ( rot * vec2(  0.684, -0.294 ) ) * rad, z );
                if ( soft ) {
                    sum += texture2DCompare( shadowMap, uv + ( rot * vec2( -0.503,  0.618 ) ) * rad, z )
                         + texture2DCompare( shadowMap, uv + ( rot * vec2(  0.829,  0.427 ) ) * rad, z )
                         + texture2DCompare( shadowMap, uv + ( rot * vec2( -0.049,  0.384 ) ) * rad, z )
                         + texture2DCompare( shadowMap, uv + ( rot * vec2(  0.244, -0.861 ) ) * rad, z );
                }
                shadow = sum / 9.0;
            }
        #else
            shadow = texture2DCompare( shadowMap, uv, z );
        #endif
        float fadeStart = uAgyShadowFadeStart > 0.0 ? uAgyShadowFadeStart : 0.78;
        float edgeFade = 1.0 - smoothstep( fadeStart, 1.0, edgeDist );
        float depthFade = 1.0 - smoothstep( 0.92, 1.0, z );
        return mix( 1.0, shadow, edgeFade * depthFade );
    }`;

// Reuse the directional visibility already sampled in lights_fragment_begin.
// These instructions are compiled out with shadows OFF. Keep the grazing
// highlight on actors and props, away from the ground plane and dense grass.
const _SUN_RESPONSE = `
    #ifdef AGY_SUN_RESPONSE
        vec3 shade = mix( vec3( 0.64, 0.74, 0.91 ), vec3( 1.0 ), agySunVisibility );
        reflectedLight.indirectDiffuse *= shade;
        reflectedLight.indirectSpecular *= mix( 0.58, 1.0, agySunVisibility );
        #if ( defined( STANDARD ) || defined( PHONG ) ) && !defined( AGY_GROUND ) && !defined( AGY_FOLIAGE )
            float grazing = 1.0 - saturate( dot( geometryNormal, geometryViewDir ) );
            float rim = grazing * grazing;
            float sunFacing = smoothstep( -0.10, 0.55, dot( geometryNormal, directionalLights[ 0 ].direction ) );
            reflectedLight.directSpecular += directionalLights[ 0 ].color * vec3( 1.0, 0.90, 0.75 )
                * ( 0.32 * rim * rim * sunFacing * agySunVisibility );
        #endif
    #endif
`;

/**
 * Idempotently patches Three.js r160's global `shadowmap_pars_fragment` chunk.
 * Must be called before compiling scene materials (safe to call multiple times).
 * @returns {boolean} True if patch was installed on this call, false if already installed or incompatible.
 */
export function installShadowShaderPatch() {
    const chunk = THREE.ShaderChunk?.shadowmap_pars_fragment;
    if (typeof chunk !== 'string') return false;
    if (chunk.includes('uAgyShadowMode')) return false;

    const getShadowAnchor = '	float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowBias, float shadowRadius, vec4 shadowCoord ) {';
    const nextFnAnchor = '	vec2 cubeToUV(';
    const startIdx = chunk.indexOf(getShadowAnchor);
    const endIdx = chunk.indexOf(nextFnAnchor);

    const lights = THREE.ShaderChunk.lights_fragment_begin;
    const declaration = 'DirectionalLightShadow directionalLightShadow;';
    const directional = /directLight\.color \*= (\( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap[^;]+;)/;
    if (startIdx === -1 || endIdx <= startIdx || !lights?.includes(declaration) || !directional.test(lights)) {
        console.warn('[ShadowShader] Incompatible THREE.ShaderChunk.shadowmap_pars_fragment layout; keeping stock shadow filter.');
        return false;
    }

    const uniformAnchor = '#ifdef USE_SHADOWMAP';
    let patched = chunk.slice(0, startIdx) + _CUSTOM_GET_SHADOW_BODY + '\n' + chunk.slice(endIdx);
    const uIdx = patched.indexOf(uniformAnchor);
    if (uIdx !== -1) {
        patched = patched.slice(0, uIdx + uniformAnchor.length) + _CUSTOM_UNIFORM_DECL + patched.slice(uIdx + uniformAnchor.length);
    }

    THREE.ShaderChunk.shadowmap_pars_fragment = patched;
    THREE.ShaderChunk.lights_fragment_begin = lights
        .replace(declaration, declaration + '\n\t#define AGY_SUN_RESPONSE\n\tfloat agySunVisibility = 1.0;')
        .replace(directional, 'agySunVisibility = $1\n\t\tdirectLight.color *= agySunVisibility;');
    THREE.ShaderChunk.lights_fragment_end += _SUN_RESPONSE;
    return true;
}

/**
 * Updates shared shadow shader uniforms in O(1) with ZERO shader recompiles.
 * @param {'OFF'|'LOW'|'MEDIUM'|'HIGH'|'ULTRA'} tier
 */
export function applyShadowShaderTier(tier) {
    const key = (typeof tier === 'string') ? tier.trim().toUpperCase() : 'MEDIUM';
    const p = SHADOW_SHADER_TIER_PARAMS[key] || SHADOW_SHADER_TIER_PARAMS.MEDIUM;
    SHADOW_SHADER_UNIFORMS.uAgyShadowMode.value = p.mode;
    SHADOW_SHADER_UNIFORMS.uAgyShadowRadius.value = p.radius;
    SHADOW_SHADER_UNIFORMS.uAgyShadowFadeStart.value = p.fadeStart;
    SHADOW_SHADER_UNIFORMS.uAgyShadowPcss.value = p.pcss;
    SHADOW_SHADER_UNIFORMS.uAgyShadowMaxPenumbra.value = p.maxPenumbra;
}

/**
 * Binds the shared SHADOW_SHADER_UNIFORMS references to a material safely,
 * chaining any existing onBeforeCompile hook (e.g. grass wind shader).
 * @param {THREE.Material} material
 * @returns {boolean} True if newly hooked.
 */
export function attachShadowUniforms(material) {
    if (!material || typeof material !== 'object') return false;
    if (!material.isMaterial || material.isShaderMaterial || material.isRawShaderMaterial) return false;
    if (material.isMeshBasicMaterial) return false;
    if (_attachedMaterials.has(material)) return false;

    const prevOnBeforeCompile = (typeof material.onBeforeCompile === 'function')
        ? material.onBeforeCompile
        : null;

    // Three's default key is onBeforeCompile.toString(). Wrapping distinct
    // material customizations with the same function must not merge programs.
    if (material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey) {
        const originalKey = material.customProgramCacheKey();
        material.customProgramCacheKey = () => originalKey;
    }
    material.onBeforeCompile = function agyShadowBeforeCompile(shader, renderer) {
        if (prevOnBeforeCompile) {
            prevOnBeforeCompile.call(this, shader, renderer);
        }
        shader.uniforms.uAgyShadowMode = SHADOW_SHADER_UNIFORMS.uAgyShadowMode;
        shader.uniforms.uAgyShadowRadius = SHADOW_SHADER_UNIFORMS.uAgyShadowRadius;
        shader.uniforms.uAgyShadowFadeStart = SHADOW_SHADER_UNIFORMS.uAgyShadowFadeStart;
        shader.uniforms.uAgyShadowPcss = SHADOW_SHADER_UNIFORMS.uAgyShadowPcss;
        shader.uniforms.uAgyShadowMaxPenumbra = SHADOW_SHADER_UNIFORMS.uAgyShadowMaxPenumbra;
    };

    _attachedMaterials.add(material);
    return true;
}

/**
 * Attaches shared shadow shader uniforms to all unique lit materials under `root`.
 * Zero heap leaks via module-level reusable visited Set.
 * @param {THREE.Object3D} root
 * @returns {number} Count of newly attached materials.
 */
export function attachShadowUniformsToObject(root) {
    if (!root || typeof root.traverse !== 'function') return 0;
    let count = 0;
    _visitedAttach.clear();
    try {
        root.traverse((obj) => {
            const mat = obj && obj.material;
            if (!mat) return;
            if (Array.isArray(mat)) {
                for (let i = 0; i < mat.length; i++) {
                    const sub = mat[i];
                    if (sub && !_visitedAttach.has(sub)) {
                        _visitedAttach.add(sub);
                        if (attachShadowUniforms(sub)) count++;
                    }
                }
            } else if (!_visitedAttach.has(mat)) {
                _visitedAttach.add(mat);
                if (attachShadowUniforms(mat)) count++;
            }
        });
    } finally {
        _visitedAttach.clear();
    }
    return count;
}
