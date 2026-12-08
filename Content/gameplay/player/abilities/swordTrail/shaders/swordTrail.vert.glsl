// =============================================================================
// swordTrail.vert.glsl — Procedural sword trail vertex shader
// -----------------------------------------------------------------------------
// The ribbon is built from per-sample vertex pairs (blade root / blade tip in
// WORLD space). Attributes are baked once per sample by the CPU; everything
// that must stay live-tunable (width envelope, tail taper, aging) is evaluated
// here so config changes apply to already-emitted geometry.
//
// LIFETIME MODEL (single source of truth — mirrored by SwordTrailGeometry):
//   ns       = max(normalize(tipSpeed), normalize(bladeAngularSpeed))
//   effLife  = uLifetime * (1.0 + uLifetimeGain * ns)
//   age      = uTime - aBirth                (fading ribbons cost zero CPU)
//
// WIDTH MODEL — fractions of blade span, driven by translation AND rotation:
//   span = (base + speedWidth*ns + attackWidth*env)
//          * widthMultiplier * (1 + powerWidth*power)
//          * (1 + curvWidth*curvature)
//   then contracted by the temporal tail taper.
//
// Feature defines (set by SwordTrailMaterial, per quality tier):
//   TIER_1 — core line + single-scale directional streaks
//   TIER_2 — + outer halo, multi-scale noise, curvature response
//   TIER_3 — + fine detail noise, stronger curvature response
//   GHOST  — secondary "ghost energy" layer variant (wider, dimmer, slower)
// =============================================================================

uniform float uTime;
uniform float uLifetime;
uniform float uLifetimeGain;

uniform float uMinSpeed;
uniform float uFullSpeed;
uniform float uMinAngSpeed;
uniform float uFullAngSpeed;

// Width envelope — values are fractions of blade span.
uniform float uBaseWidth;
uniform float uSpeedWidth;
uniform float uAttackWidth;
uniform float uMaxWidth;
uniform float uWidthMultiplier;
uniform float uPowerWidth;
uniform float uTaperPower;
uniform float uCurvWidth;
uniform float uGhostWidthScale;

// Attack envelope shape (applied to attackProgress 0..1).
uniform float uAttackEnvRise;
uniform float uAttackEnvPeak;
uniform float uAttackEnvFall;

// Baked per-sample attributes (see SwordTrailGeometry).
attribute vec3 aRoot;      // world-space blade root at sample time
attribute vec3 aTip;       // world-space blade tip at sample time
attribute vec3 aNormal;    // stabilized ribbon frame normal (sweep-plane / blade basis)
attribute float aSide;     // 0 = tip-anchored edge, 1 = trailing edge
attribute float aBirth;    // absolute time the sample was emitted
attribute float aSpeed;    // tip speed at emission (m/s)
attribute float aOmega;    // blade angular speed at emission (rad/s, any axis)
attribute float aIntensity;// emission intensity 0..1 (energy x attack envelope)
attribute float aCurvature;// normalized curvature 0..~1.5
attribute float aProgress; // attack progress 0..1 at emission
attribute float aU;        // accumulated arc length (m) at the tip
attribute float aPower;    // attack power 0..1
attribute float aSeed;     // per-attack deterministic seed

varying float vU;
varying float vSide;
varying float vLife;        // normalized age (0 new -> 1 expired)
varying float vNS;          // normalized energy (speed OR rotation), 0..1
varying float vIntensity;
varying float vCurvature;
varying float vProgress;
varying float vPower;
varying float vSeed;
varying vec3  vNormalW;
varying vec3  vWorldPos;

void main() {
    // ---- energy: translation OR rotation (a short blade spinning fast is
    //      as energetic as a long blade sweeping fast) --------------------------
    float nsSpeed = smoothstep(uMinSpeed, uFullSpeed, aSpeed);
    float nsOmega = smoothstep(uMinAngSpeed, uFullAngSpeed, aOmega);
    float ns = max(nsSpeed, nsOmega);

    // ---- lifetime model (see header) -------------------------------------------
    float age = max(0.0, uTime - aBirth);
    float effLife = max(uLifetime * (1.0 + uLifetimeGain * ns), 1e-4);
    float lifeT = clamp(age / effLife, 0.0, 1.0);

    // ---- width envelope (fraction of blade span) ---------------------------------
    float atkEnv = smoothstep(uAttackEnvRise, uAttackEnvPeak, aProgress)
                 * (1.0 - smoothstep(uAttackEnvFall, 1.0, aProgress));

    float span = uBaseWidth + uSpeedWidth * ns + uAttackWidth * atkEnv;
    span *= uWidthMultiplier * (1.0 + uPowerWidth * aPower);
    // aggressive direction changes widen the energy slightly (#15/#17)
    span *= 1.0 + uCurvWidth * min(aCurvature, 1.0);

    #ifdef GHOST
        span *= uGhostWidthScale;
    #endif

    // Temporal tail contraction: stays wide, then rapidly contracts to a point
    // (exponent > 1 keeps the head full and kills the tail quickly).
    float taper = 1.0 - pow(lifeT, uTaperPower);
    span = clamp(span, 0.0, uMaxWidth) * max(taper, 0.0);

    // Tip-anchored ribbon: at span 1.0 the ribbon spans the full blade; low
    // energy contracts the trailing edge toward the tip (energy lives at the
    // fastest part of the blade).
    vec3 pos = mix(aTip, aRoot, aSide * span);

    // ---- varyings --------------------------------------------------------------------
    vU = aU;
    vSide = aSide;
    vLife = lifeT;
    vNS = ns;
    vIntensity = aIntensity;
    vCurvature = aCurvature;
    vProgress = aProgress;
    vPower = aPower;
    vSeed = aSeed;
    vNormalW = aNormal;
    vWorldPos = pos;

    gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}
