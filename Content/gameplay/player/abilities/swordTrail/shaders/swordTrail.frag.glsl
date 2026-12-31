// =============================================================================
// swordTrail.frag.glsl — Procedural sword trail fragment shader
// -----------------------------------------------------------------------------
// Every visual layer is generated mathematically from baked vertex attributes:
//
//   A. Main energy body     — strongest mid-span, falls off toward both edges
//   B. Trail length fade    — per-sample effective lifetime, nonlinear falloff
//   C. Edge softness        — feathered ribbon edges, never a hard rectangle
//   D. Directional energy   — streaks flowing along the arc (away from blade)
//   E. Multi-scale noise    — large variation + medium streaks + fine breakup
//   F. Core line            — narrow, substantially brighter, speed-tightened
//   G. Outer energy (halo)  — broad soft falloff computed analytically
//
// The noise domain is tied to ARC LENGTH (meters) and the per-attack seed, so
// energy follows the actual sword path instead of reading as generic animated
// noise: streak cells are anchored to physical distance traveled, and breakup
// concentrates toward the edges while the center stays coherent.
//
// No textures. Deterministic per-attack via aSeed. Blending is additive, so
// transparent sorting between trail instances is a non-issue.
//
// Feature defines mirror the vertex shader tiers (TIER_1/2/3, GHOST).
// =============================================================================

precision highp float;

uniform float uTime;
uniform vec3  uCoreColor;
uniform vec3  uBodyColor;
uniform vec3  uGlowColor;

uniform float uOpacity;          // global intensity (setIntensity)
uniform float uCoreWidth;        // gaussian half-width across the span (0..1)
uniform float uCoreBoost;        // core brightness
uniform float uBodyFalloff;      // exponent of the energy body
uniform float uEdgeSoftness;     // feather width of ribbon edges
uniform float uFadePower;        // nonlinear temporal fade
uniform float uHeadBoost;        // extra brightness near the sword
uniform float uViewFacing;       // normal-shading strength (readability)
uniform float uNoiseScale;       // noise cells per meter of arc
uniform float uNoiseStrength;    // overall energy variation
uniform float uStreakSpeed;      // flow speed along the arc
uniform float uStreakIntensity;  // brightness of moving bands
uniform float uCurvatureStrength;// response to aggressive direction changes
uniform float uHaloStrength;     // outer energy gain
uniform float uTipBias;          // skews energy toward the blade tip
uniform float uGhostIntensity;   // brightness scale for the ghost variant

varying float vU;
varying float vSide;
varying float vLife;
varying float vNS;
varying float vIntensity;
varying float vCurvature;
varying float vProgress;
varying float vPower;
varying float vSeed;
varying vec3  vNormalW;
varying vec3  vWorldPos;

// ---- cheap deterministic hash / value noise ---------------------------------

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f); // smoothstep interpolation
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
    // ---- cross-span coordinate -----------------------------------------------
    // v=0 at the tip-anchored edge, v=1 at the trailing (root) edge. sqrt()
    // skews the center of energy toward the tip — the fastest, hottest part
    // of the blade.
    float vb = mix(vSide, sqrt(vSide), uTipBias);
    float cv = abs(vb * 2.0 - 1.0); // 0 center, 1 edge

    // ---- B. temporal fade (per-sample effective lifetime, nonlinear, head-bright)
    float fade = pow(1.0 - vLife, uFadePower);
    fade *= 1.0 + uHeadBoost * pow(1.0 - vLife, 3.0);

    // ---- view-facing readability ------------------------------------------------
    // Ribbon normals are continuity-stabilized on the CPU; this term keeps the
    // sheet readable when seen edge-on without changing its world-space shape.
    vec3 V = normalize(cameraPosition - vWorldPos);
    float facing = abs(dot(normalize(vNormalW), V));
    float viewTerm = mix(1.0, 0.42 + 0.58 * facing, uViewFacing);

    float energy = vIntensity * fade * viewTerm * uOpacity;

    #ifdef GHOST
        energy *= uGhostIntensity;
    #endif

    // ---- C. edge feather -----------------------------------------------------
    float edge = 1.0 - smoothstep(1.0 - uEdgeSoftness, 1.0, cv);

    // ---- A. main energy body ---------------------------------------------------
    float body = pow(max(0.0, 1.0 - cv), uBodyFalloff);

    // ---- F. core line ------------------------------------------------------------
    // The core tightens as the blade moves faster: quick strikes leave a thin
    // white-hot seam, slow arcs a softer one.
    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        float cw = max(uCoreWidth * mix(1.18, 0.78, vNS), 1e-3);
        #ifdef GHOST
            float core = 0.0;
        #else
            float core = exp(-(cv * cv) / (cw * cw));
        #endif
    #else
        float core = 0.0;
    #endif

    // ---- G. outer halo (analytic, no second geometry) ------------------------------
    #if defined(TIER_2) || defined(TIER_3)
        float halo = pow(max(0.0, 1.0 - cv), uBodyFalloff * 0.45) * uHaloStrength;
    #else
        float halo = 0.0;
    #endif

    // ---- D + E. directional / multi-scale procedural energy --------------------------
    // Cells are anchored to ARC LENGTH (vU, meters) — energy structure follows
    // the physical path. Variation concentrates toward the edges (wispy rim)
    // while the center stays a coherent flowing sheet.
    float streaks = 1.0;
    float bands = 0.0;
    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        float flow = vU * uNoiseScale + uTime * uStreakSpeed + vSeed * 19.19;
        float nMed = vnoise(vec2(flow, vb * 4.2 + vSeed * 1.37));   // elongated streak cells
        float nLarge = vnoise(vec2(flow * 0.33, vb * 1.7 + vSeed * 0.61));
        streaks = 1.0 + uNoiseStrength * (nLarge * 2.0 - 1.0) * (0.55 + 0.45 * cv);
        bands = pow(max(nMed, 0.0), 2.2) * uStreakIntensity * (0.5 + 0.5 * cv);
        #ifdef TIER_3
            float nFine = vnoise(vec2(flow * 3.7, vb * 8.0 + vSeed * 2.13));
            streaks *= 1.0 + 0.45 * uNoiseStrength * (nFine * 2.0 - 1.0) * (0.4 + 0.6 * cv);
            bands *= 0.75 + 0.5 * nFine;
        #endif
        streaks = clamp(streaks, 0.35, 1.8);
    #endif

    // ---- 15. curvature response -----------------------------------------------------
    // Aggressive direction changes produce stronger edges and streaking.
    float curv = min(vCurvature, 1.5);
    float curvBoost = 1.0 + uCurvatureStrength * curv;
    float curvEdge = 1.0 + uCurvatureStrength * curv * 0.6;

    // ---- assemble layers --------------------------------------------------------------
    // power modulates brightness and pushes the core toward white-hot.
    float powerGain = 0.65 + 0.55 * vPower;

    vec3 col =
        uBodyColor * (body * edge * curvBoost)
      + uGlowColor * (halo * edge * curvEdge)
      + uBodyColor * (bands * edge * curvEdge * 0.6);

    #if defined(TIER_1) || defined(TIER_2) || defined(TIER_3)
        #ifndef GHOST
            col += uCoreColor * (core * uCoreBoost * powerGain);
        #endif
    #endif

    // A fine second reflection follows the faster outer edge. It tapers
    // into the main seam as the tip decelerates.
    #ifndef GHOST
        float seam = abs(vSide - (.14 + .17*vLife));
        float rim = (1.0-smoothstep(.004,.019+min(.06,fwidth(vSide)),seam))*vNS;
        col += uCoreColor * rim * 1.13;
        core += rim * .69;
    #endif
    col *= energy * streaks * powerGain;

    float alpha = clamp((body * edge * curvBoost + core + halo * 0.7) * energy, 0.0, 1.0);

    gl_FragColor = vec4(col, alpha);
}
