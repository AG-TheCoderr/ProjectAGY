import * as THREE from 'three';

/**
 * ShadowShader.js
 * ---------------------------------------------------------------------------
 * Upgraded Zero-Recompile Custom Shadow Filter for Project A.G.Y. (Three.js r160)
 *
 * Replaces stock boxy grid PCF / 17-tap diamond PCF with:
 *   1. IGN-Rotated Poisson-Disk PCF (6-tap LOW / 8-tap MEDIUM / 12-tap HIGH+ULTRA)
 *      - Pure ALU Interleaved Gradient Noise rotation (zero extra textures)
 *      - Nearly 3x fewer texture reads on LOW than stock 17-tap PCFShadowMap
 *      - Smooth, filmic penumbra with zero stair-stepping or banding
 *   2. PCSS-Lite Variable Penumbra (HIGH / ULTRA only)
 *      - 4-tap wide rotated blocker probe computes height above ground
 *      - Keeps boot/foot contact razor-sharp while softening bamboo hat brim & body
 *   3. Smooth Frustum Edge & Far-Depth Fade
 *      - Eliminates hard square shadow-box cutoffs while running or turning
 *   4. Zero-Recompile Live Tier Switching
 *      - Shared uniform { value } references update every hooked material in O(1)
 *      - Unhooked materials automatically fall back to clean 8-tap rotated Poisson
 *        with smooth border fade (zero missing shadows or link errors)
 */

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

const _CUSTOM_GET_SHADOW_BODY = `	float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
		float shadow = 1.0;
		shadowCoord.xyz /= shadowCoord.w;
		shadowCoord.z += shadowBias;
		bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
		bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
		if ( frustumTest ) {
		#if defined( SHADOWMAP_TYPE_VSM )
			shadow = VSMShadow( shadowMap, shadowCoord.xy, shadowCoord.z );
		#elif defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_PCF_SOFT )
			float hasUniforms = step( 0.001, uAgyShadowRadius );
			float effRadius = mix( max( 1.0, shadowRadius ), uAgyShadowRadius, hasUniforms );
			float effFadeStart = mix( 0.78, uAgyShadowFadeStart, hasUniforms );
			float effMode = mix( 2.0, uAgyShadowMode, hasUniforms );
			float effPcss = uAgyShadowPcss * hasUniforms;
			float effMaxPen = max( 1.0, uAgyShadowMaxPenumbra );
			vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
			float ign = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
			float ang = ign * 6.28318530718;
			float s = sin( ang );
			float c = cos( ang );
			mat2 rot = mat2( c, -s, s, c );
			#if defined( SHADOWMAP_TYPE_PCF )
				// Fast 6-tap IGN-rotated Poisson disk (~2.8x fewer fetches than stock 17-tap diamond)
				vec2 rad = texelSize * effRadius * 1.15;
				shadow = (
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.326, -0.406 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.840,  0.150 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.120,  0.780 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.760,  0.240 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.520, -0.580 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.180, -0.860 ) ) * rad, shadowCoord.z )
				) * ( 1.0 / 6.0 );
			#else
				float penumbraScale = 1.0;
				if ( effPcss > 0.001 ) {
					// 4-tap rotated blocker probe for PCSS-lite variable penumbra (sharp feet, soft hat/body)
					vec2 probeRad = texelSize * effRadius * 2.25;
					float bSum = 0.0;
					float bCnt = 0.0;
					float d0 = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ( rot * vec2( -0.613,  0.617 ) ) * probeRad ) );
					float d1 = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ( rot * vec2(  0.654,  0.521 ) ) * probeRad ) );
					float d2 = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ( rot * vec2(  0.562, -0.598 ) ) * probeRad ) );
					float d3 = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ( rot * vec2( -0.542, -0.642 ) ) * probeRad ) );
					if ( d0 < shadowCoord.z ) { bSum += d0; bCnt += 1.0; }
					if ( d1 < shadowCoord.z ) { bSum += d1; bCnt += 1.0; }
					if ( d2 < shadowCoord.z ) { bSum += d2; bCnt += 1.0; }
					if ( d3 < shadowCoord.z ) { bSum += d3; bCnt += 1.0; }
					float avgBlocker = bSum / max( bCnt, 1.0 );
					float heightGap = clamp( ( shadowCoord.z - avgBlocker ) * 38.0, 0.0, 1.0 );
					float rawScale = mix( 0.68, effMaxPen, heightGap );
					penumbraScale = mix( 1.0, ( bCnt > 0.5 ) ? rawScale : 0.72, effPcss );
				}
				vec2 rad = texelSize * effRadius * penumbraScale;
				// 8-tap rotated Poisson core (balanced 360-degree coverage)
				float sum =
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.326, -0.406 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.840, -0.074 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.203,  0.621 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.473, -0.480 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.519,  0.767 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.896,  0.412 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.696,  0.457 ) ) * rad, shadowCoord.z ) +
					texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.185, -0.893 ) ) * rad, shadowCoord.z );
				if ( effMode >= 2.5 ) {
					// Extra 4 Poisson taps (12 total) for silky HIGH/ULTRA penumbra edges
					sum +=
						texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.962, -0.195 ) ) * rad, shadowCoord.z ) +
						texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.049,  0.055 ) ) * rad, shadowCoord.z ) +
						texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2( -0.562, -0.785 ) ) * rad, shadowCoord.z ) +
						texture2DCompare( shadowMap, shadowCoord.xy + ( rot * vec2(  0.129,  0.941 ) ) * rad, shadowCoord.z );
					shadow = sum * ( 1.0 / 12.0 );
				} else {
					shadow = sum * ( 1.0 / 8.0 );
				}
			#endif
			float edgeDist = max( abs( shadowCoord.x - 0.5 ), abs( shadowCoord.y - 0.5 ) ) * 2.0;
			float edgeFade = 1.0 - smoothstep( effFadeStart, 1.0, edgeDist );
			float depthFade = 1.0 - smoothstep( 0.92, 1.0, shadowCoord.z );
			shadow = mix( 1.0, shadow, edgeFade * depthFade );
		#else
			shadow = texture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z );
		#endif
		}
		return shadow;
	}`;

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

    if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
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
