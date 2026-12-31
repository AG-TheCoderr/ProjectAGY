/**
 * SwordTrailConfig.js
 * -----------------------------------------------------------------------------
 * Configuration object + quality presets + validation for the sword trail.
 *
 * The trail's architecture never changes between quality tiers — only these
 * parameters do (sample budget, enabled shader layers, pooling, ghost layer).
 *
 * Semantics worth knowing:
 *  - "width" values are FRACTIONS OF BLADE SPAN (root->tip distance), not
 *    meters. This keeps the system scale-independent across sword models.
 *    width=1.0 means the ribbon visually spans the full blade.
 *  - "speed" values are world-space m/s measured at the blade tip.
 *  - `u` (arc length) is accumulated world-space distance traveled by the tip.
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

/** Quality tiers (index 0..3). */
export const QUALITY_LEVELS = ['low', 'medium', 'high', 'ultra'];

/**
 * Per-tier overrides. Applied on top of DEFAULT_CONFIG.
 * tierIndex feeds shader #define feature toggles (see SwordTrailMaterial).
 */
export const QUALITY_PRESETS = {
    low: {
        tierIndex: 0,
        maxSamples: 48,
        subdivisionMax: 4,
        secondaryTrail: 'off',
        curvatureStrength: 0.0,
        haloStrength: 0.0,
        noiseStrength: 0.22,
    },
    medium: {
        tierIndex: 1,
        maxSamples: 72,
        subdivisionMax: 6,
        secondaryTrail: 'off',
        curvatureStrength: 0.35,
        haloStrength: 0.25,
        noiseStrength: 0.30,
    },
    high: {
        tierIndex: 2,
        maxSamples: 96,
        subdivisionMax: 8,
        secondaryTrail: 'auto',
        curvatureStrength: 0.7,
        haloStrength: 0.5,
        noiseStrength: 0.35,
    },
    ultra: {
        tierIndex: 3,
        maxSamples: 128,
        subdivisionMax: 10,
        secondaryTrail: 'on',
        curvatureStrength: 0.95,
        haloStrength: 0.62,
        noiseStrength: 0.4,
    },
};

/**
 * Full default configuration. Every key here is overridable through
 * SwordTrailController's constructor / applyConfig / set* tuning API.
 */
export const DEFAULT_CONFIG = {
    // -- lifecycle ---------------------------------------------------------
    enabled: true,
    quality: 'medium',

    // -- sampling ----------------------------------------------------------
    maxSamples: 96,            // ring buffer capacity (per trail ribbon)
    minSampleDistance: 0.035,  // m of tip travel before a sample is committed
    angularSampleThreshold: 2.0, // degrees of blade rotation before a sample
    maxSegmentDistance: 0.22,  // m; above this, insert interpolated samples
    maxSegmentAngle: 8.0,      // degrees; angular version of the above
    subdivisionMax: 8,         // hard cap of interpolated samples per step

    // -- lifetime / speed ----------------------------------------------------
    // ONE lifetime model (documented in SwordTrailController):
    //   effectiveLifetime(sample) = lifetime * (1 + lifetimeSpeedGain * ns)
    //   where ns = max(normalized tip speed, normalized blade rotation).
    //   GPU fade, CPU pruning and pool retirement all use this same formula.
    lifetime: 0.1,             // s; base visible lifetime of a sample
        lifetimeSpeedGain: 0.45,  // fraction; energetic samples fade up to this
                                   // much later (fast slashes stay visible ~0.38s
                                   // at default lifetime 0.26s)
    minSpeed: 1.0,             // m/s; below this the trail is (nearly) invisible
    fullSpeed: 8.0,            // m/s; at/above this the trail is at full power
    minAngularSpeed: 1.2,      // rad/s; blade rotation (ANY axis incl. axial) ramp start
    fullAngularSpeed: 10.0,    // rad/s; rotation at full energy
    emissionMode: 'attack',    // 'attack' = need attack state, 'motion' = speed only
    speedSmoothing: 16,        // damping rate for smoothed tip speed
    dtClamp: 0.1,              // s; anything larger is treated as a hitch
    discontinuityDt: 0.5,      // s; larger gaps break the trail (loading hitch)

    // -- width envelope (fractions of blade span) ----------------------------
    baseWidth: 0.32,           // narrow anchoring width at low energy
    maxWidth: 1.08,            // full blade (plus slight overshoot) at peak
    speedWidth: 0.72,          // width gained from normalized speed
    attackWidth: 0.28,         // width gained from the attack envelope
    widthMultiplier: .81,      // global user scale (setWidth)
    powerWidth: 0.35,          // extra width from attackPower (0..1)
    taperPower: 2.6,           // tail contraction exponent (rapid near end)

    // -- attack envelope (applied to attackProgress 0..1) --------------------
    attackEnvRise: 0.04,       // progress where the attack starts to bloom
    attackEnvPeak: 0.32,       // progress where it reaches full strength
    attackEnvFall: 0.72,       // progress where recovery fade begins

    // -- emission gates (motion-based trail selection) -----------------------
    emissionSpeedFactor: 0.5,  // emit only above minSpeed * this factor
    emissionAngularSpeed: 0.9, // rad/s of blade rotation that alone enables emission

    // -- shape / energy -----------------------------------------------------
    coreWidth: 0.072,           // fraction of span; gaussian core half-width
    coreBoost: 1.44,            // core brightness multiplier
    bodyFalloff: 1.9,          // exponent of the energy body across the span
    edgeSoftness: 0.55,        // 0 = hard ribbon edge, 1 = fully feathered
    fadePower: 2.4,            // nonlinear temporal fade exponent
    headBoost: 1.1,            // extra brightness on the newest portion
    viewFacing: 0.55,          // how strongly ribbon normals shade energy

    // -- procedural noise -----------------------------------------------------
    noiseScale: 9.0,           // noise cells per meter of arc length
    noiseStrength: 0.35,       // overall energy variation
    streakSpeed: 1.6,          // flow speed of directional streaks along u
    streakIntensity: 0.55,     // brightness of moving streak bands

    // -- curvature response ----------------------------------------------------
    curvatureStrength: 0.7,    // energy boost from aggressive direction change
    curvatureRef: 0.55,        // radians of blade-direction change = curvature 1.0
    curvWidth: 0.18,           // fraction-of-span width gain from curvature

    // -- color system ----------------------------------------------------------
    coreColor: '#f1fbff',
    bodyColor: '#839fb2',
    glowColor: '#b7e1e8',

    // -- pooling / stability -----------------------------------------------------
    maxActiveTrails: 3,        // simultaneous ribbons (fade-outs included)
    teleportThreshold: 3.0,    // m; jump larger than this breaks the trail

    // -- secondary "ghost energy" layer ------------------------------------------
    // 'off' | 'on' | 'auto' (auto = enabled at tier 3, or high tier + high power)
    secondaryTrail: 'auto',
    ghostIntensity: 0.3,       // relative brightness of the ghost layer
    ghostWidthScale: 1.45,     // ghost ribbon is wider/softer than primary

    // -- global intensity -----------------------------------------------------------
    intensity: 0.55,

    // -- blade sockets (resolved against the sword hierarchy) ----------------------
    // Either Object3D references (set via setBladeNodes) or node names looked
    // up inside the sword object. Empty names fall back to bounding-box
    // detection of the blade's longest axis.
    bladeRootNode: 'BladeRoot',
    bladeTipNode: 'BladeTip',
};

const COLOR_KEYS = ['coreColor', 'bodyColor', 'glowColor'];

/** Numeric ranges used by validation. [min, max] inclusive. */
const RANGES = {
    maxSamples: [8, 256],
    minSampleDistance: [0.001, 1],
    angularSampleThreshold: [0.1, 30],
    maxSegmentDistance: [0.02, 5],
    maxSegmentAngle: [1, 90],
    subdivisionMax: [1, 24],
    lifetime: [0.05, 2],
    lifetimeSpeedGain: [0, 1],
    minSpeed: [0.01, 50],
    fullSpeed: [0.05, 100],
    minAngularSpeed: [0.05, 50],
    fullAngularSpeed: [0.1, 100],
    curvWidth: [0, 1],
    speedSmoothing: [0, 60],
    dtClamp: [0.016, 1],
    discontinuityDt: [0.05, 5],
    baseWidth: [0, 2],
    maxWidth: [0.01, 2],
    speedWidth: [0, 2],
    attackWidth: [0, 2],
    widthMultiplier: [0, 4],
    powerWidth: [0, 2],
    taperPower: [0.5, 8],
    attackEnvRise: [0, 0.9],
    attackEnvPeak: [0.01, 0.95],
    attackEnvFall: [0.05, 0.99],
    emissionSpeedFactor: [0, 5],
    emissionAngularSpeed: [0, 20],
    coreWidth: [0.01, 1],
    coreBoost: [0, 8],
    bodyFalloff: [0.2, 8],
    edgeSoftness: [0.02, 1],
    fadePower: [0.2, 8],
    headBoost: [0, 4],
    viewFacing: [0, 1],
    noiseScale: [0.1, 64],
    noiseStrength: [0, 2],
    streakSpeed: [0, 10],
    streakIntensity: [0, 3],
    curvatureStrength: [0, 3],
    curvatureRef: [0.05, 3.2],
    maxActiveTrails: [1, 8],
    teleportThreshold: [0.1, 1000],
    ghostIntensity: [0, 1],
    ghostWidthScale: [1, 4],
    intensity: [0, 4],
};

/**
 * Produce a validated, quality-resolved config object.
 * Quality preset values are applied first (they define the tier), then the
 * user's explicit overrides win.
 */
export function resolveConfig(overrides = {}) {
    const cfg = {};
    Object.assign(cfg, DEFAULT_CONFIG);

    const quality = QUALITY_LEVELS.includes(overrides.quality)
        ? overrides.quality
        : DEFAULT_CONFIG.quality;
    Object.assign(cfg, QUALITY_PRESETS[quality]);
    cfg.quality = quality;

    // User overrides (quality-aware: explicit user keys beat presets).
    for (const key of Object.keys(overrides)) {
        if (key === 'quality') continue;
        if (key in DEFAULT_CONFIG || key in QUALITY_PRESETS[quality]) {
            cfg[key] = overrides[key];
        }
    }
    // Re-apply tier-only keys that the user did not explicitly pass, so
    // switching quality re-derives tier parameters unless pinned by the user.
    const tier = QUALITY_PRESETS[quality];
    const tierKeys = ['maxSamples', 'subdivisionMax', 'curvatureStrength',
        'haloStrength', 'noiseStrength', 'secondaryTrail'];
    for (const k of tierKeys) {
        if (!(k in overrides)) cfg[k] = tier[k];
    }

    return validateConfig(cfg);
}

/**
 * Clamp every numeric into its safe range, repair ordering constraints,
 * normalize colors to '#rrggbb'. Never throws: a broken value degrades to a
 * safe default instead of reaching the GPU.
 */
export function validateConfig(cfg) {
    for (const key of Object.keys(RANGES)) {
        if (typeof cfg[key] !== 'number' || !Number.isFinite(cfg[key])) {
            cfg[key] = DEFAULT_CONFIG[key] !== undefined ? DEFAULT_CONFIG[key]
                : QUALITY_PRESETS[cfg.quality][key];
            if (!Number.isFinite(cfg[key])) cfg[key] = RANGES[key][0];
            continue;
        }
        cfg[key] = Math.min(RANGES[key][1], Math.max(RANGES[key][0], cfg[key]));
    }
    // Ordering constraints.
    if (cfg.fullSpeed <= cfg.minSpeed) cfg.fullSpeed = cfg.minSpeed + 0.25;
    if (cfg.fullAngularSpeed <= cfg.minAngularSpeed) cfg.fullAngularSpeed = cfg.minAngularSpeed + 0.5;
    if (cfg.maxSegmentDistance <= cfg.minSampleDistance) {
        cfg.maxSegmentDistance = cfg.minSampleDistance * 2;
    }
    if (cfg.maxSegmentAngle <= cfg.angularSampleThreshold) {
        cfg.maxSegmentAngle = cfg.angularSampleThreshold * 2;
    }
    if (cfg.attackEnvPeak <= cfg.attackEnvRise) cfg.attackEnvPeak = cfg.attackEnvRise + 0.02;
    if (cfg.attackEnvFall <= cfg.attackEnvPeak) cfg.attackEnvFall = Math.min(0.98, cfg.attackEnvPeak + 0.05);

    if (!QUALITY_LEVELS.includes(cfg.quality)) cfg.quality = DEFAULT_CONFIG.quality;
    if (cfg.emissionMode !== 'motion') cfg.emissionMode = 'attack';
    if (!['off', 'on', 'auto'].includes(cfg.secondaryTrail)) cfg.secondaryTrail = 'auto';
    if (!Number.isInteger(cfg.maxSamples)) cfg.maxSamples = Math.round(cfg.maxSamples);
    if (!Number.isInteger(cfg.maxActiveTrails)) cfg.maxActiveTrails = Math.round(cfg.maxActiveTrails);
    if (!Number.isInteger(cfg.subdivisionMax)) cfg.subdivisionMax = Math.round(cfg.subdivisionMax);

    for (const key of COLOR_KEYS) {
        if (typeof cfg[key] !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(cfg[key])) {
            cfg[key] = DEFAULT_CONFIG[key];
        } else {
            cfg[key] = cfg[key].toLowerCase();
        }
    }
    return cfg;
}

/** Named color presets used by the demo harness and exposed for game UIs. */
export const COLOR_PRESETS = {
    azure:   { coreColor: '#fff6e8', bodyColor: '#57c8ff', glowColor: '#2f6dff' },
    crimson: { coreColor: '#fff2ea', bodyColor: '#ff5a3c', glowColor: '#ff2050' },
    violet:  { coreColor: '#f6f2ff', bodyColor: '#b46cff', glowColor: '#6a2cff' },
    gold:    { coreColor: '#fffbe8', bodyColor: '#ffc65a', glowColor: '#ff8c1a' },
    emerald: { coreColor: '#f0fff4', bodyColor: '#4dff9d', glowColor: '#17d1a0' },
};
