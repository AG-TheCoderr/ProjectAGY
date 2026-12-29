/**
 * CombatJuice.js — screen-space impact feedback for Three.js
 *
 * One post pass (shockwave ring + lens warp + 3-tap chroma + luma-masked desat + screen vignette),
 * a real-time hit-stop clock, and an additive FOV punch channel.
 *
 * Zero allocations after construction (trigger / update / applyFov are GC-free).
 * All timers run on performance.now(), so they never slow down with the sim timescale.
 *
 * ─── Integration (4 lines) ───────────────────────────────────────────────────────────────
 *  // VisualManager (after TeleportPass, BEFORE CombinedPass so letterbox bars don't warp):
 *  this.juice = new CombatJuice({ camera, composer, before: this.combinedPass });
 *
 *  // GameEngine loop:
 *  juice.update();                       // once per frame, first thing
 *  const dt = realDt * juice.frameScale(multiplayer);  // at zero, render without stepping physics
 *
 *  // Player camera rig — do NOT lerp camera.fov yourself against the live value:
 *  juice.applyFov(camera, baseFov + sprintBoost);   // replaces camera.fov = ...; updateProjectionMatrix()
 *
 *  // Gameplay:
 *  juice.trigger('heavy', 1, hitWorldPoint);   // slash landed
 *  juice.trigger('parry', 1, hitWorldPoint);
 *  juice.trigger('dash');                      // charged dash / leap release
 *
 * If your importmap doesn't resolve 'three/addons/', change the ShaderPass import path below.
 */
import { Color, Vector2, Vector3 } from 'three';
import { eventBus } from '../events/GameEventBus.js';
import { GameEvents } from '../events/GameEvents.js';
import { DRIVE_FRAMES, DRIVE_MS, driveRate } from '../../network/Strikes.js';

// Browser importmap resolves 'three/addons/...'; Node.js resolves 'three/examples/jsm/...' or headless stub
let ShaderPass = class HeadlessShaderPass {
  constructor(shader) {
    this.enabled = true;
    this.uniforms = {};
    if (shader && shader.uniforms) {
      for (const k in shader.uniforms) {
        const v = shader.uniforms[k].value;
        this.uniforms[k] = { value: (v && typeof v.clone === 'function') ? v.clone() : v };
      }
    }
  }
  setSize() {}
  dispose() {}
};

try {
  const mod = await import('three/addons/postprocessing/ShaderPass.js');
  ShaderPass = mod.ShaderPass;
} catch (_) {
  try {
    const mod = await import('three/examples/jsm/postprocessing/ShaderPass.js');
    ShaderPass = mod.ShaderPass;
  } catch (__) {}
}

/* ─────────────────────────────── helpers ─────────────────────────────── */

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth01 = (x) => {
  x = clamp01(x);
  return x * x * (3 - 2 * x);
};
const _v = new Vector3(); // scratch for world → UV projection
const _v2 = new Vector3(); // scratch for directional world → screen slash angle projection

/* ─────────────────────────────── shader ──────────────────────────────── */

export const ImpactShader = {
  name: 'CombatImpactShader',

  uniforms: {
    tDiffuse: { value: null },
    uCenter: { value: new Vector2(0.5, 0.5) }, // impact point (UV)
    uDriveKick: { value: 0 },
    uContactRadius: { value: 0 }, // fraction of shorter screen axis, zero for full-frame effects
    uAspect: { value: 1.0 }, // width / height
    uWarp: { value: 0.0 }, // radial lens displacement (UV units at d = 1)
    uShock: { value: 0.0 }, // expanding ring displacement amplitude (UV units)
    uShockRadius: { value: 0.0 }, // ring radius (aspect-corrected units)
    uShockWidth: { value: 0.1 }, // ring thickness
    uContactBlur: { value: 0.0 },  // short, directional release after a sharp contact
    uChroma: { value: 0.0 }, // RGB split amplitude
    uDesat: { value: 0.0 }, // 0..1 desaturation
    uVignette: { value: 0.0 }, // 0..1 edge darkening
    // Pixels brighter than uProtect.y keep full colour (sparks / trails / bloom).
    // Tuned for linear HDR input (pass sits before OutputPass). After tone mapping use ~(0.5, 0.9).
    uProtect: { value: new Vector2(0.6, 1.4) },
    // Anime Impact Frame, Directional Slash Flash, Radial Impact Rays & Rim Tint (Zero extra FBO passes)
    uImpactFrame: { value: 0.0 },   // 0..1 high-contrast sumi-e ink silhouette blend
    uImpactInvert: { value: 0.0 },  // 0..1 stark negative-invert Sakuga cut-frame
    uSlashFlash: { value: 0.0 },    // 0..1 razor katana cut flash line through uCenter
    uSlashAngle: { value: 0.35 },   // screen-space strike angle (rad)
    uFistInk: { value: 0.0 },
    uImpactRays: { value: 0.0 },    // 0..1 radial anime speed/impact burst spikes from uCenter
    uTintColor: { value: new Color(1.0, 1.0, 1.0) },
    uTintStrength: { value: 0.0 },  // 0..1 event-coded rim & flash tint
  },

  vertexShader: /* glsl */ `
    uniform float uSlashAngle;
    uniform float uDriveKick;
    varying vec2 vUv;
    varying vec2 vStrikeAxis;
    void main() {
      vUv = uv + vec2(0.0, uDriveKick);
      // Share the axis across the blur, brush and edge flash.
      vStrikeAxis = vec2(cos(uSlashAngle), sin(uSlashAngle));
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,

  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2  uCenter;
    uniform float uAspect;
    uniform float uContactRadius;
    uniform float uWarp;
    uniform float uShock;
    uniform float uShockRadius;
    uniform float uShockWidth;
    uniform float uContactBlur;
    uniform float uChroma;
    uniform float uDesat;
    uniform float uVignette;
    uniform vec2  uProtect;
    uniform float uImpactFrame;
    uniform float uImpactInvert;
    uniform float uSlashFlash;
    varying vec2 vStrikeAxis;
    uniform float uImpactRays;
    uniform float uFistInk;
    uniform vec3  uTintColor;
    uniform float uTintStrength;
    varying vec2 vUv;

    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

    void main() {
      // Aspect-correct radial space so rings / lens are circular, not elliptical.
      vec2  dv  = vUv - uCenter;
      vec2  da  = vec2(dv.x * uAspect, dv.y);
      float d   = length(da);
      vec2  n   = da / max(d, 1e-5);
      float mask = 1.0;
      float scale = 1.0;
      if (uContactRadius > 0.0) {
        // Clash distances are in contact radii. Skip ring math and split samples outside.
        scale = uContactRadius * min(uAspect, 1.0);
        if (d >= scale) {
          gl_FragColor = texture2D(tDiffuse, vUv);
          return;
        }
        d /= scale;
        da /= scale; // keep the slash and rays in the same space as the contact ring
        mask = 1.0 - smoothstep(0.35, 1.0, d);
        // Preserve the blade silhouette within the ring.
        scale *= 0.38;
      }
      vec2  dir = vec2(n.x / uAspect, n.y); // back to UV-space unit-ish direction

      // Expanding shockwave ring (gaussian profile) + global lens bulge.
      float t    = (d - uShockRadius) / max(uShockWidth, 1e-4);
      float ring = exp(-t * t);
      float mag  = (uWarp * d + uShock * ring) * scale * mask;
      float chroma = uChroma * (d + 0.5 * ring) * scale * mask;

      // Sampling toward the centre makes content appear pushed outward.
      vec2 uvG = clamp(vUv - dir * mag, 0.0, 1.0);
      vec4 g   = texture2D(tDiffuse, uvG);
      vec3 col = g.rgb;

      // Use the existing two outer samples for a short streak along the
      // strike. Keep the centre sharp and the silhouette outside untouched.
      float blur = uContactBlur * mask * smoothstep(0.10, 0.42, d);
      if (chroma > 1e-5 || blur > 1e-5) {
        vec2 axis = vec2(vStrikeAxis.x / uAspect, vStrikeAxis.y);
        vec2 offset = dir * chroma + axis * (0.085 * blur * scale);
        vec3 a = texture2D(tDiffuse, clamp(uvG - offset, 0.0, 1.0)).rgb;
        vec3 b = texture2D(tDiffuse, clamp(uvG + offset, 0.0, 1.0)).rgb;
        // A directional streak alone must sample all three channels together.
        vec3 base = chroma > 1e-5 ? vec3(a.r, col.g, b.b) : col;
        col = mix(base, col * 0.5 + (a + b) * 0.25, min(1.0, blur * 1.6));
      }

      // Luma-masked desaturation: dim/mid pixels drain, emissive pixels keep their colour.
      float lum = dot(col, LUMA);
      col = mix(col, vec3(lum), uDesat * mask * (1.0 - smoothstep(uProtect.x, uProtect.y, lum)));

      // Anime Impact Frame stylization: sumi-e ink posterization & stark negative invert cut-frame
      if (uImpactFrame > 0.001 || uImpactInvert > 0.001) {
        float lumF = dot(col, LUMA);
        float inkBand = smoothstep(0.20, 0.55, lumF);
        vec3 inkCol = mix(vec3(0.025, 0.025, 0.04), vec3(1.06, 1.04, 1.08), inkBand);
        float edgeGlow = smoothstep(0.16, 0.42, lumF) * (1.0 - smoothstep(0.46, 0.78, lumF));
        inkCol += uTintColor * edgeGlow * 0.55;
        // Feather the contrast along the blade. An unmasked ink frame
        // draws a hard disc where the contact pass returns to the scene.
        float ink = uImpactFrame;
        if (uContactRadius > 0.0) {
          float across = abs(dot(da, vec2(-vStrikeAxis.y, vStrikeAxis.x)));
          ink *= mask * mask * (1.0 - 0.76 * smoothstep(0.03, 0.48, across));
        }
        col = mix(col, inkCol, ink);

        if (uImpactInvert > 0.001) {
          vec3 invCol = vec3(1.0) - clamp(col, 0.0, 1.0);
          invCol = mix(invCol, invCol * (vec3(0.75) + uTintColor * 0.55), 0.35);
          // Keep the dark steel silhouette of the original clash. Lift shadows
          // less than hot sparks so the surrounding arena stays readable.
          float amount = uImpactInvert;
          if (uContactRadius > 0.0) {
            amount *= mask * mix(0.40 * mask, 1.0, smoothstep(0.22, 0.95, lumF));
          }
          col = mix(col, invCol, amount);
        }
      }

      // Radial anime impact burst lines emanating from exact 3D contact UV uCenter
      if (uImpactRays > 0.001) {
        // Fewer spikes keep individual streaks legible at blade scale.
        bool localBurst = uContactRadius > 0.0;
        float ang = atan(da.y, da.x);
        float spikeA = pow(0.5 + 0.5 * sin(ang * (localBurst ? 17.0 : 26.0) + 1.1), 7.0);
        float spikeB = pow(0.5 + 0.5 * sin(ang * (localBurst ? 29.0 : 44.0) - 2.3), 9.0);
        float rayPattern = clamp(spikeA * 0.75 + spikeB * 0.65, 0.0, 1.0);
        float radialMask = smoothstep(0.09, 0.46, d) * mask;
        vec3 rayCol = mix(vec3(1.0), uTintColor, 0.35);
        col += rayCol * rayPattern * radialMask * uImpactRays * 0.85;
      }

      // Tapered brush marks along the strike. The contact mask clips
      // this work to a small patch in the existing impact pass.
      if (uFistInk > 0.001) {
        float x = dot(da, vStrikeAxis);
        float y = dot(da, vec2(-vStrikeAxis.y, vStrikeAxis.x));
        float drift = 0.16 * uShockRadius;
        float u = x - drift;
        float edge = abs(y + u * (0.24 - 0.65 * u)) - max(0.0, 0.065 - abs(u + 0.12) * 0.115);
        float flick = abs(y - 0.22 + u * 0.65) - max(0.0, 0.033 - abs(u - 0.16) * 0.095);
        float tip = abs(y + 0.22 + u * 1.1) - max(0.0, 0.026 - abs(u + 0.04) * 0.098);
        float ink = 1.0 - smoothstep(-0.013, 0.0, min(edge, min(flick, tip)));
        // Use a broken light edge on black sleeves. On bright water
        // the same strokes read as dark ink, without a radial starburst.
        float glint = (1.0 - smoothstep(0.012, 0.038, abs(edge))) * (1.0 - smoothstep(0.06, 0.46, abs(u)));
        float shade = 1.0 - smoothstep(0.04, 0.21, lum);
        vec3 brush = mix(col * 0.14, col + vec3(0.33), shade);
        col = mix(col, brush, (0.83 * ink + 0.17 * glint) * mask * uFistInk);
      }

      // Directional razor katana slash-cut flash line aligned to exact screen-space strike angle
      if (uSlashFlash > 0.001) {
        float sAlong = dot(da, vStrikeAxis);
        float sPerp  = dot(da, vec2(-vStrikeAxis.y, vStrikeAxis.x));
        if (uContactRadius > 0.0) sPerp /= 1.8; // keep a fine line at low resolutions
        float spanMask = exp(-sAlong * sAlong * 2.4);
        float coreLine = exp(-abs(sPerp) / 0.0065) * spanMask;
        float haloLine = exp(-abs(sPerp) / 0.032) * spanMask * 0.45;
        vec3 slashCol = mix(vec3(1.15), uTintColor * 1.25, 0.35);
        col += slashCol * (coreLine + haloLine) * uSlashFlash * mask;
      }

      // Screen-centred vignette + event-coded directional rim tint (corner distance normalised to 1).
      vec2  sc = vec2((vUv.x - 0.5) * uAspect, vUv.y - 0.5);
      float vd = length(sc) / (0.5 * length(vec2(uAspect, 1.0)));
      if (uTintStrength > 0.001) {
        float rim = smoothstep(0.28, 1.0, vd);
        col = mix(col, col * (1.0 - 0.35 * rim) + uTintColor * rim * 0.72, uTintStrength * mask);
      }
      col *= 1.0 - uVignette * mask * smoothstep(0.35, 1.0, vd);

      gl_FragColor = vec4(col, g.a);
    }
  `,
};

/* ─────────────────────────────── presets ─────────────────────────────── */
/*
 * duration / fovDuration / fovAttack / stopHold / stopRecover are in ms.
 * stopScale = sim timescale during hold (0.05 ≈ near-freeze). stopHold 0 disables hit-stop.
 * fovKick: negative = zoom-in thud, positive = dilation.
 */
export const COMBAT_JUICE_PRESETS = {
  light: {
    duration: 150, attack: 0, contactRadius: 0.23, blur: 0.48,
    slashFlash: 0.55, rays: 0.12,
    warp: 0.03, shock: 0.008, shockRadius: 0.55, chroma: 0.010, desat: 0.2, vignette: 0.25,
    fovKick: -1.5, fovDuration: 90, fovAttack: 12,
    stopScale: 0.13, stopHold: 35, sloMoScale: 0.62, sloMoHold: 23, stopRecover: 54,
  },
  heavy: {
    duration: 242, attack: 0, contactRadius: 0.25, blur: 1,
    frameStyle: 'ink', frameDur: 28, slashFlash: 0.86, rays: 0.28,
    warp: 0.06, shock: 0.022, shockRadius: 0.8, chroma: 0.028, desat: 0.45, vignette: 0.6,
    fovKick: -4.0, fovDuration: 130, fovAttack: 16,
    stopScale: 0.045, stopHold: 64, sloMoScale: 0.30, sloMoHold: 54, stopRecover: 108,
  },
  parry: {
    duration: 280, attack: 0,
    warp: 0.088, shock: 0.056, shockRadius: 1.08, chroma: 0.082, chromaDecay: 6.4, desat: 0.58, vignette: 0.55,
    fovKick: -3.8, fovRebound: 5.2, fovDuration: 220, fovAttack: 10,
    stopScale: 0.03, stopHold: 82, stopRecover: 120,
  },
  dash: {
    duration: 410, attack: 0,
    warp: 0.149, shock: 0.071, shockRadius: 1.14, chroma: 0.078, desat: 0.85, vignette: 0.85,
    fovKick: 8.3, fovDuration: 345, fovAttack: 51,
    stopScale: 0.7, stopHold: 86, stopRecover: 217,
  },
  teleport: {
    duration: 180, attack: 0,
    warp: 0.045, shock: 0.025, shockRadius: 0.85, chroma: 0.040, desat: 0.35, vignette: 0.40,
    fovKick: -5.0, fovDuration: 140, fovAttack: 12,
    stopScale: 1.0, stopHold: 0, stopRecover: 0,
  },
  // ── Dedicated PvP Duel Impact Frames & 2-Stage Impact Slow-Mo Presets ──
  punch: {
    duration: 148, attack: 0, contactRadius: 0.16, blur: 0.42,
    warp: 0.038, shock: 0.024, shockRadius: 0.76, chroma: 0, desat: 0, vignette: 0,
    fovKick: -1.25, fovDuration: 115, fovAttack: 14,
    stopScale: 0.23, stopHold: 26, sloMoScale: 0.63, sloMoHold: 18, stopRecover: 46, fistInk: 1, rays: 0
  },
  knee: {
    duration: 245, attack: 0, contactRadius: 0.24, blur: 0.87,
    warp: 0.067, shock: 0.042, shockRadius: 0.89, chroma: 0, desat: 0, vignette: 0,
    fovKick: -3.4, fovDuration: 205, fovAttack: 12,
    stopScale: 0.08, stopHold: 52, sloMoScale: 0.35, sloMoHold: 42, stopRecover: 102, fistInk: 1, rays: 0
  },
  pvp_light: {
    duration: 145, attack: 0, contactRadius: 0.21, blur: 0.48,
    warp: 0.028, shock: 0.012, shockRadius: 0.58, chroma: 0.014, desat: 0.22, vignette: 0.24,
    fovKick: -1.8, fovDuration: 95, fovAttack: 10,
    stopScale: 0.16, stopHold: 32, sloMoScale: 0.55, sloMoHold: 22, stopRecover: 48,
    frameStyle: 'none', frameDur: 0, slashFlash: 0.72, rays: 0.22,
    tintR: 1.0, tintG: 0.96, tintB: 0.88, tintStrength: 0.12,
  },
  pvp_heavy: {
    duration: 260, attack: 0, contactRadius: 0.25, blur: 1.0,
    warp: 0.068, shock: 0.030, shockRadius: 0.88, chroma: 0.036, desat: 0.52, vignette: 0.58,
    fovKick: -4.4, fovDuration: 165, fovAttack: 14,
    stopScale: 0.05, stopHold: 62, sloMoScale: 0.30, sloMoHold: 55, stopRecover: 105,
    frameStyle: 'ink', frameDur: 30, slashFlash: 1.0, rays: 0.34,
    tintR: 1.0, tintG: 0.32, tintB: 0.22, tintStrength: 0.26,
  },
  pvp_hurt: {
    duration: 240, attack: 0, contactRadius: 0.28, blur: 0.84,
    warp: 0.052, shock: 0.022, shockRadius: 0.72, chroma: 0.032, desat: 0.42, vignette: 0.65,
    fovKick: -3.5, fovDuration: 145, fovAttack: 12,
    stopScale: 0.08, stopHold: 50, sloMoScale: 0.38, sloMoHold: 40, stopRecover: 90,
    frameStyle: 'none', frameDur: 0, slashFlash: 0.48, rays: 0.25,
    tintR: 1.0, tintG: 0.12, tintB: 0.16, tintStrength: 0.52,
  },
  pvp_clash: {
    duration: 210, attack: 0, contactRadius: 0.22, blur: 0.72,
    warp: 0.145, shock: 0.085, shockRadius: 1.30, chroma: 0.130, chromaDecay: 12.5, desat: 0.12, vignette: 0,
    fovKick: -5.6, fovRebound: 9.2, fovDuration: 285, fovAttack: 9,
    stopScale: 0.03, stopHold: 76, sloMoScale: 0.24, sloMoHold: 72, stopRecover: 130,
    frameStyle: 'invert', frameDur: 95, slashFlash: 0.90, rays: 0.78,
    tintR: 0.68, tintG: 0.94, tintB: 1.0, tintStrength: 0,
  },
  pvp_clash_1p: {
    duration: 220, attack: 0, contactRadius: 0.22, blur: 0.54,
    warp: 0.175, shock: 0.100, shockRadius: 1.42, chroma: 0.155, chromaDecay: 14.0, desat: 0.12, vignette: 0,
    fovKick: -7.8, fovRebound: 12.0, fovDuration: 310, fovAttack: 7,
    stopScale: 0.02, stopHold: 90, sloMoScale: 0.20, sloMoHold: 82, stopRecover: 140,
    frameStyle: 'invert', frameDur: 105, slashFlash: 1.02, rays: 0.88,
    tintR: 1.0, tintG: 0.93, tintB: 0.74, tintStrength: 0,
  },
  pvp_ko: {
    duration: 780, attack: 0,
    warp: 0.092, shock: 0.052, shockRadius: 1.22, chroma: 0.068, desat: 0.78, vignette: 0.76,
    fovKick: -7.5, fovDuration: 520, fovAttack: 18,
    stopScale: 0.02, stopHold: 115, sloMoScale: 0.14, sloMoHold: 480, stopRecover: 420,
    bypassStopCap: true,
    frameStyle: 'ko_climax', frameDur: 115, slashFlash: 1.25, rays: 1.0,
    tintR: 1.0, tintG: 0.14, tintB: 0.18, tintStrength: 0.48,
  },
};

// Accessibility multipliers. "Reduced" removes strobe/invert & spatial warp, keeps soft tint & gentle slow-mo.
const FX_FULL = { warp: 1, shock: 1, chroma: 1, desat: 1, vig: 1, fov: 1, stop: 1, impactFrame: 1, slash: 1, rays: 1 };
const FX_REDUCED = { warp: 0, shock: 0, chroma: 0.35, desat: 0.5, vig: 0.5, fov: 0, stop: 0.4, impactFrame: 0, slash: 0.35, rays: 0 };

/* ─────────────────────────────── controller ──────────────────────────── */

export class CombatJuice {
  /**
   * @param {object}  o
   * @param {THREE.PerspectiveCamera} [o.camera]   needed for world-point projection / applyFov
   * @param {EffectComposer}          [o.composer] if given, the pass is inserted automatically
   * @param {Pass}                    [o.before]   insert immediately before this pass (default: before last pass)
   * @param {object}                  [o.presets]  override / add presets
   * @param {boolean}                 [o.reduced]  default: false (full juice)
   */
  constructor({ camera = null, composer = null, before = null, presets = null, reduced = null } = {}) {
    this.camera = camera;
    this._contactPoint = new Vector3();
    this._trackContact = false;
    this.enabled = true;
    this.master = 1; // global intensity multiplier 0..1

    // Outputs consumed by the engine
    this.timeScale = 1; // sim timescale (hit-stop + 2-stage impact slow-mo)
    this.fovOffset = 0; // degrees, additive
    this.impactFrameActive = false; // true while an anime impact cut-frame is displayed
    this.isInSloMo = false;         // true while timeScale < 0.99

    // Hit-stop safety rails (prevent freeze-locking during rapid combos; bypassed for KO climax)
    this.maxStopMs = 160;
    this.stopCooldownMs = 80;
    this.impactFramesEnabled = true; // Toggleable anime ink/invert impact frames
    this._lastUpdateNow = -Infinity;

    this.presets = {};
    const src = presets ? { ...COMBAT_JUICE_PRESETS, ...presets } : COMBAT_JUICE_PRESETS;
    for (const k in src) this.presets[k] = { ...src[k] };

    if (reduced === null) {
      reduced = false; // Always default to unticked/full effects
    }
    this._fx = reduced ? FX_REDUCED : FX_FULL;

    // Post pass (starts disabled → zero GPU cost while idle)
    this.pass = new ShaderPass(ImpactShader);
    this.pass.enabled = false;
    this._u = this.pass.uniforms;
    if (camera && camera.aspect) this._u.uAspect.value = camera.aspect;
    this.pass.setSize = (w, h) => {
      this._u.uAspect.value = w / Math.max(1, h);
    };
    this._composer = null;
    if (composer) this.attach(composer, before);

    // Visual envelope
    this._vActive = false;
    this._vStart = 0; this._vDur = 1; this._vAttack = 0; this._vChromaDecay = 0;
    this._pWarp = 0; this._pShock = 0; this._pChroma = 0; this._pDesat = 0; this._pVig = 0; this._pRadius = 0.8;
    this._pBlur = 0;
    this._pSlash = 0; this._pRays = 0; this._pTintStrength = 0;

    // Anime impact-frame multi-phase strobe envelope (real-time ms clock)
    this._ifActive = false;
    this._ifStart = 0;
    this._ifDur = 0;
    this._ifStyle = 'none';
    this._ifIntensity = 0;

    // FOV envelope (supports 2-phase crunch -> dash-like expansion rebound)
    this._fActive = false;
    this._fStart = 0; this._fDur = 1; this._fAttack = 0; this._fKick = 0; this._fRebound = 0;

    this.driveAt = this._releaseAt = -Infinity;
    this._holdFrames = 0;
    // 2-stage Hit-stop + Impact Slow-Mo envelope
    this._sActive = false;
    this._sStart = 0; this._sHold = 0; this._sSloMoHold = 0; this._sRecover = 0;
    this._sMin = 1; this._sSloMoScale = 1; this._sCooldownUntil = 0;

    // EventBus Subscriptions
    this._eventUnsubs = null;
    this.initEventSubscriptions();
  }

  /* ───────── public API ───────── */

  get reduced() {
    return this._fx === FX_REDUCED;
  }
  set reduced(v) {
    this._fx = v ? FX_REDUCED : FX_FULL;
    if (v) this._pBlur = this._u.uContactBlur.value = this._u.uDriveKick.value = 0;
  }

  /** Insert the pass into an EffectComposer. */
  attach(composer, before = null) {
    if (this._composer) this.detach();
    let idx = before ? composer.passes.indexOf(before) : -1;
    if (idx < 0) idx = Math.max(0, composer.passes.length - 1);
    composer.insertPass(this.pass, idx);
    this._composer = composer;
  }

  detach() {
    if (!this._composer) return;
    const i = this._composer.passes.indexOf(this.pass);
    if (i >= 0) this._composer.passes.splice(i, 1);
    this._composer = null;
  }

  /**
   * Fire an effect. Zero-allocation.
   * @param {string|object} preset       preset name or preset object
   * @param {number}        intensity    0..1
   * @param {THREE.Vector3} [worldPoint] impact in world space (defaults to screen centre)
   * @param {THREE.Vector3} [worldDir]   optional 3D strike velocity/direction for screen-space slash flash angle
   */
  trigger(preset, intensity = 1, worldPoint = null, worldDir = null) {
    this._trackContact = false;
    if (worldPoint && this.camera) {
      const p = typeof preset === 'string' ? this.presets[preset] : preset;
      this._trackContact = p?.contactRadius > 0;
      if (this._trackContact) this._contactPoint.copy(worldPoint);
      this._projectCenter(worldPoint, this._trackContact);
      if (worldDir) {
        this._projectSlashAngle(worldPoint, worldDir);
      } else {
        this._u.uSlashAngle.value = 0.42;
      }
    } else {
      this._u.uCenter.value.set(0.5, 0.5);
      this._u.uSlashAngle.value = 0.42;
    }
    this._fire(preset, intensity);
  }

  /** Same as trigger() but with an explicit screen-space UV centre (0..1, y up) and optional slash angle (rad). */
  triggerUV(preset, intensity, u, v, slashAngle = 0.42) {
    this._trackContact = false;
    this._u.uCenter.value.set(clamp01(u), clamp01(v));
    this._u.uSlashAngle.value = slashAngle;
    this._fire(preset, intensity);
  }

  // Gameplay timing is shared by both fighters, independent of local
  // graphics options. Reduced effects still suppress the visual impulses.
  startDriveImpact(now = performance.now()) {
    if (now - this.driveAt < DRIVE_MS) return;
    this.driveAt = now;
    this._holdFrames = DRIVE_FRAMES;
    this._releaseAt = now;
    this._sActive = false;
    this.timeScale = 1;
  }

  // Called once per presented simulation frame, never by trigger() or
  // render previews. A suspended tab must not replay a stale freeze.
  frameScale(multiplayer, now = performance.now()) {
    if (this._holdFrames && now - this.driveAt < 250) {
      // Nudge the image on the first held sample, then settle. The
      // camera and aim stay fixed until the body takes over on release.
      this._holdFrames--;
      const kick = this._holdFrames === 2 ? 0.004 : this._holdFrames === 1 ? -0.0015 : 0;
      this._u.uDriveKick.value = this.reduced ? 0 : this.master * kick;
      this._releaseAt = now;
      return 0;
    }
    if (this._holdFrames) this._u.uDriveKick.value = 0;
    this._holdFrames = 0;
    const elapsed = now - this._releaseAt;
    if (elapsed < DRIVE_MS) return driveRate(elapsed);
    return multiplayer ? 1 : this.timeScale;
  }

  /** Call once per frame, before reading timeScale / fovOffset. */
  update(now = performance.now()) {
    if (Math.abs(now - this._lastUpdateNow) < 1.5) return;
    this._lastUpdateNow = now;

    if (!this.enabled) {
      if (this._vActive || this._fActive || this._sActive || this._ifActive) this.reset();
      return;
    }
    this._stepStop(now);
    this._stepFov(now);
    this._stepVisual(now);
    this._stepImpactFrame(now);
    this.pass.enabled = Boolean(this._vActive || this._ifActive);
  }

  /**
   * Writes camera.fov = baseFov + punch. Only touches the projection matrix when the value changes.
   * Pass your *own* target FOV (base + sprint boost), never the camera's live value.
   */
  applyFov(camera, baseFov) {
    const target = baseFov + this.fovOffset;
    if (Math.abs(camera.fov - target) > 1e-3) {
      camera.fov = target;
      camera.updateProjectionMatrix();
    }
    return target;
  }

  /** Kill everything instantly. */
  reset() {
    this.driveAt = this._releaseAt = -Infinity;
    this._holdFrames = this._u.uDriveKick.value = 0;
    this._clearVisual();
    this._clearImpactFrame();
    this._fActive = false; this.fovOffset = 0; this._fRebound = 0;
    this._sActive = false; this.timeScale = 1; this.isInSloMo = false; this._sCooldownUntil = 0;
    this._lastUpdateNow = -Infinity;
  }

  dispose() {
    this.detach();
    this.reset();
    this.pass.dispose();

    if (this._eventUnsubs) {
      for (let i = 0; i < this._eventUnsubs.length; i++) {
        this._eventUnsubs[i]();
      }
      this._eventUnsubs = null;
    }
  }

  /**
   * Initializes subscriptions to GameEventBus events.
   * @param {GameEventBus} [bus=eventBus]
   */
  initEventSubscriptions(bus = eventBus) {
    if (!bus) return;
    this._eventUnsubs = [
      bus.on(GameEvents.COMBAT_HITSTOP, (preset = 'light', intensity = 1, worldPoint = null, worldDir = null) => {
        this.trigger(preset, intensity, worldPoint, worldDir);
      }),
      bus.on(GameEvents.SHOCKWAVE, (preset = 'heavy', intensity = 1, worldPoint = null, worldDir = null) => {
        this.trigger(preset, intensity, worldPoint, worldDir);
      }),
      bus.on(GameEvents.FOV_PUNCH, (preset = 'dash', intensity = 1) => {
        this.trigger(preset, intensity);
      }),
      bus.on(GameEvents.SKILL_LAUNCH_LEAP, () => {
        this.trigger('dash');
      })
    ];
  }


  /* ───────── internals ───────── */

  // Camera follow and FOV can change after the sword sweep. Keep the
  // small post effect over the same point as the world-space sparks.
  projectContact() {
    if (this._trackContact && this.camera && this._u.uContactRadius.value > 0) {
      this._projectCenter(this._contactPoint, true);
    }
  }

  _projectCenter(point, contact = false) {
    const cam = this.camera;
    // Behind the camera → fall back to screen centre (project() would mirror it).
    _v.set(point.x || 0, point.y || 0, point.z || 0).applyMatrix4(cam.matrixWorldInverse);
    if (_v.z >= -cam.near) {
      this._u.uCenter.value.set(contact ? -1 : 0.5, contact ? -1 : 0.5);
      return;
    }
    _v.set(point.x || 0, point.y || 0, point.z || 0).project(cam);
    const x = _v.x * 0.5 + 0.5;
    const y = _v.y * 0.5 + 0.5;
    this._u.uCenter.value.set(contact ? x : clamp01(x), contact ? y : clamp01(y));
  }

  _projectSlashAngle(point, dir) {
    const cam = this.camera;
    const dx = dir.x || 0;
    const dy = dir.y || 0;
    const dz = dir.z || 0;
    const len = Math.hypot(dx, dy, dz);
    if (!cam || len < 1e-4) {
      this._u.uSlashAngle.value = 0.42;
      return;
    }
    const inv = 0.85 / len;
    _v.set(point.x || 0, point.y || 0, point.z || 0).project(cam);
    _v2.set((point.x || 0) + dx * inv, (point.y || 0) + dy * inv, (point.z || 0) + dz * inv).project(cam);
    const sx = (_v2.x - _v.x) * (this._u.uAspect.value || 1.0);
    const sy = (_v2.y - _v.y);
    if (sx * sx + sy * sy < 1e-6) {
      this._u.uSlashAngle.value = 0.42;
      return;
    }
    this._u.uSlashAngle.value = Math.atan2(sy, sx);
  }

  _fire(preset, intensity, nowOverride = null) {
    if (!this.enabled) return;
    const p = typeof preset === 'string' ? this.presets[preset] : preset;
    if (!p) return;
    const k = clamp01(intensity) * this.master;
    if (k <= 0) return;
    const now = typeof nowOverride === 'number' ? nowOverride : performance.now();
    this._fireVisual(now, p, k);
    this._fireImpactFrame(now, p, k);
    this._fireFov(now, p, k);
    this._fireStop(now, p, k);
    this._lastUpdateNow = -Infinity;
    this.update(now); // apply this frame, no 1-frame latency
  }

  /* ── visual ── */

  _visualEnv(now) {
    if (!this._vActive) return 0;
    const t = Math.max(0, now - this._vStart);
    if (t >= this._vDur) return 0;
    const q = 1 - t / this._vDur;
    let e = q * q; // quadratic decay
    if (this._vAttack > 0 && t < this._vAttack) e *= smooth01(t / this._vAttack);
    return e;
  }

  _fireVisual(now, p, k) {
    if (p.duration <= 0) return;
    const f = this._fx;
    // Retrigger = restart timer, take max(new peak, what's currently showing). Never stacks, never pops down.
    const radius = (p.contactRadius || 0) * Math.sqrt(k);
    // Never carry full-frame peaks into a clash or expand a contact impulse on the next hit.
    const e = !p.fistInk && this._u.uContactRadius.value === radius ? this._visualEnv(now) : 0;
    // A contact frame must never outlive its mask, even if a dash interrupts it.
    if (this._ifActive && (radius || this._u.uContactRadius.value)) this._clearImpactFrame();
    this._pWarp = Math.max(p.warp * k * f.warp, this._pWarp * e);
    this._pShock = Math.max(p.shock * k * f.shock, this._pShock * e);
    this._pChroma = Math.max(p.chroma * k * f.chroma, this._pChroma * e);
    this._pDesat = Math.max(p.desat * k * f.desat, this._pDesat * e);
    this._pVig = Math.max(p.vignette * k * f.vig, this._pVig * e);
    this._pBlur = radius && !this.reduced ? Math.min(1, (p.blur || 0) * k) : 0;
    this._pInk = (p.fistInk || 0) * k * f.impactFrame;
    this._pSlash = Math.max((p.slashFlash || 0) * k * f.slash, this._pSlash * e);
    this._pRays = Math.max((p.rays || 0) * k * f.rays, this._pRays * e);
    this._pTintStrength = Math.max((p.tintStrength || 0) * k, this._pTintStrength * e);

    const tr = p.tintR !== undefined ? p.tintR : 1.0;
    const tg = p.tintG !== undefined ? p.tintG : 1.0;
    const tb = p.tintB !== undefined ? p.tintB : 1.0;
    this._u.uTintColor.value.setRGB(tr, tg, tb);

    if (
      this._pWarp + this._pShock + this._pChroma + this._pDesat +
      this._pVig + this._pBlur + this._pInk + this._pSlash + this._pRays + this._pTintStrength < 1e-4
    ) return;

    this._u.uContactRadius.value = radius;
    this._pRadius = p.shockRadius;
    this._vStart = now;
    this._vDur = p.duration;
    this._vAttack = p.attack || 0;
    this._vChromaDecay = Math.max(0, Number(p.chromaDecay) || 0);
    this._vActive = true;
    this.pass.enabled = true;
  }

  _stepVisual(now) {
    if (!this._vActive) return;
    const t = Math.max(0, now - this._vStart);
    if (t >= this._vDur) {
      this._clearVisual();
      return;
    }
    const env = this._visualEnv(now);
    const pr = t / this._vDur;
    const inv = 1 - pr;
    const u = this._u;
    u.uWarp.value = this._pWarp * env;
    u.uShock.value = this._pShock * env;
    // Fast immediate-damping chromatic aberration when chromaDecay > 0 (razor frame-0 split that clears cleanly)
    const chromaEnv = this._vChromaDecay > 0
      ? (Math.exp(-pr * this._vChromaDecay) * inv)
      : env;
    u.uChroma.value = this._pChroma * chromaEnv;
    // The impact frame is sharp. Blur follows the expanding ring and
    // clears well before recovery, even on an extended heavy effect.
    u.uContactBlur.value = this._pBlur * smooth01(t / 44) * (1 - smooth01((t - 44) / 82));
    u.uDesat.value = this._pDesat * env;
    u.uVignette.value = this._pVig * env;
    // Crisp fast ease-out shockwave expansion (stronger burst punch when chromaDecay/clash preset active)
    u.uShockRadius.value = this._pRadius * (1 - inv * inv * (this._vChromaDecay > 0 ? inv : 1));
    u.uShockWidth.value = 0.045 + 0.13 * pr; // crisp razor leading rim -> widens/softens as it travels
    // Razor katana slash line & radial rays flash fast and crisp in the opening ~38% of the burst
    const slashEnv = Math.max(0, 1.0 - pr * 2.6);
    u.uFistInk.value = this._pInk * smooth01(1 - pr * 1.55);
    u.uSlashFlash.value = this._pSlash * slashEnv * slashEnv;
    // Let the contact rays ease out over hit-stop instead of flashing off between frames.
    const raysEnv = Math.max(0, 1.0 - pr * 1.9);
    u.uImpactRays.value = this._pRays * (u.uContactRadius.value ? smooth01(1 - pr * 1.7) : raysEnv * raysEnv);
    u.uTintStrength.value = this._pTintStrength * env;
  }

  _clearVisual() {
    this._trackContact = false;
    const u = this._u;
    this._pBlur = u.uContactBlur.value = 0;
    u.uContactRadius.value = 0;
    u.uWarp.value = u.uShock.value = u.uChroma.value = u.uDesat.value = u.uVignette.value = 0;
    u.uFistInk.value = u.uSlashFlash.value = u.uImpactRays.value = u.uTintStrength.value = 0;
    this._pWarp = this._pShock = this._pChroma = this._pDesat = this._pVig = 0;
    this._pSlash = this._pRays = this._pTintStrength = 0;
    this._vActive = false;
    if (!this._ifActive) this.pass.enabled = false;
  }

  /* ── anime impact frames (multi-phase Sakuga cut-frame sequencer) ── */

  _fireImpactFrame(now, p, k) {
    if (!this.impactFramesEnabled || !p.frameStyle || p.frameStyle === 'none' || !p.frameDur) return;
    if (p.contactRadius && (!this._vActive || !this._u.uContactRadius.value)) return;
    const amp = k * this._fx.impactFrame;
    if (amp <= 0.01) return;
    this._ifActive = true;
    this._ifStart = now;
    this._ifDur = p.contactRadius ? Math.min(p.frameDur, p.duration) : p.frameDur;
    this._ifStyle = p.frameStyle;
    this._ifIntensity = amp;
    this.impactFrameActive = true;
    this.pass.enabled = true;
  }

  _stepImpactFrame(now) {
    if (!this._ifActive) return;
    const t = Math.max(0, now - this._ifStart);
    if (t >= this._ifDur) {
      this._clearImpactFrame();
      return;
    }
    const u = this._u;
    const amp = this._ifIntensity;
    const style = this._ifStyle;
    const frac = t / Math.max(1, this._ifDur);

    if (style === 'ink') {
      // Single razor-sharp high-contrast sumi-e ink cut frame
      const fade = frac < 0.72 ? 1.0 : (1.0 - (frac - 0.72) / 0.28);
      u.uImpactFrame.value = 0.92 * amp * fade;
      u.uImpactInvert.value = 0.0;
    } else if (style === 'invert') {
      const fade = u.uContactRadius.value ? 1 - smooth01(frac) : 1 - clamp01((frac - 0.65) / 0.35);
      u.uImpactFrame.value = 0.0;
      u.uImpactInvert.value = 0.95 * amp * fade;
    } else if (style === 'ko_climax') {
      // 3-stage legendary KO impact sequence:
      // [0..26%] stark negative invert -> [26..66%] stark black/white sumi-e ink -> [66..100%] clean luminous fade
      if (frac < 0.26) {
        u.uImpactInvert.value = 1.0 * amp;
        u.uImpactFrame.value = 0.35 * amp;
      } else if (frac < 0.66) {
        u.uImpactInvert.value = 0.0;
        u.uImpactFrame.value = 1.0 * amp;
      } else {
        const tail = 1.0 - smooth01((frac - 0.66) / 0.34);
        u.uImpactInvert.value = 0.0;
        u.uImpactFrame.value = 0.85 * amp * tail;
      }
    }
    this.impactFrameActive = true;
  }

  _clearImpactFrame() {
    this._u.uImpactFrame.value = 0;
    this._u.uImpactInvert.value = 0;
    this._ifActive = false;
    this._ifStyle = 'none';
    this._ifIntensity = 0;
    this.impactFrameActive = false;
    if (!this._vActive) this.pass.enabled = false;
  }

  /* ── fov ── */

  _fovAt(now) {
    if (!this._fActive) return 0;
    const t = Math.max(0, now - this._fStart);
    if (t >= this._fDur) return 0;
    const pr = t / this._fDur;
    if (this._fRebound !== 0) {
      // 2-Phase Dash-Grade Impact FOV: sharp inward steel-contact crunch -> explosive outward shockwave snap -> elastic settle
      const split = 0.24;
      if (pr < split) {
        const u = pr / split;
        // Fast attack to crunch peak, snapping straight through 0 toward rebound
        const attackEnv = this._fAttack > 0 && t < this._fAttack ? smooth01(t / this._fAttack) : 1.0;
        return this._fKick * Math.sin(u * Math.PI) * attackEnv;
      }
      const u = (pr - split) / (1 - split);
      // Fast rise to outward expansion peak, then crisp exponential spring decay to 0
      const rise = smooth01(Math.min(1, u * 4.5));
      const settle = Math.pow(1 - u, 1.85);
      return this._fRebound * rise * settle;
    }
    let off = this._fKick * (1 - Math.pow(pr, 0.4)); // fast recovery, soft tail
    if (this._fAttack > 0 && t < this._fAttack) off *= smooth01(t / this._fAttack); // 1–2 frame ramp, no pop
    return off;
  }

  _fireFov(now, p, k) {
    let kick = p.fovKick * k * this._fx.fov;
    let rebound = (p.fovRebound || 0) * k * this._fx.fov;
    if ((kick === 0 && rebound === 0) || p.fovDuration <= 0) return;
    const cur = this._fovAt(now);
    if (rebound === 0 && Math.abs(cur) > Math.abs(kick)) kick = cur; // take max magnitude, never stack
    this._fKick = kick;
    this._fRebound = rebound;
    this._fStart = now;
    this._fDur = p.fovDuration;
    this._fAttack = p.fovAttack || 0;
    this._fActive = true;
  }

  _stepFov(now) {
    if (!this._fActive) {
      this.fovOffset = 0;
      return;
    }
    if (now - this._fStart >= this._fDur) this._fActive = false;
    this.fovOffset = this._fovAt(now);
  }

  /* ── 2-stage hit-stop + impact slow-mo ── */

  _fireStop(now, p, k) {
    const min = 1 - (1 - p.stopScale) * k * this._fx.stop;
    const sloMoRaw = (p.sloMoScale !== undefined) ? p.sloMoScale : p.stopScale;
    const sloMoScale = Math.max(min, 1 - (1 - sloMoRaw) * k * this._fx.stop);
    const sloMoHold = Math.max(0, (p.sloMoHold || 0) * (this._fx.stop < 0.99 ? 0.45 : 1.0));
    const bypassCap = Boolean(p.bypassStopCap);
    if ((p.stopHold <= 0 && sloMoHold <= 0) || (min > 0.999 && sloMoScale > 0.999)) return;

    const cappedHold = bypassCap ? p.stopHold : Math.min(p.stopHold, this.maxStopMs);

    if (this._sActive && !bypassCap) {
      const e = Math.max(0, now - this._sStart);
      if (e >= this._sHold) return; // already in slow-mo/recovery → ignore, don't stunlock-freeze
      if (min < this._sMin) this._sMin = min;
      this._sHold = Math.max(this._sHold, Math.min(e + p.stopHold, this.maxStopMs));
      this._sSloMoHold = Math.max(this._sSloMoHold, sloMoHold);
      this._sSloMoScale = Math.min(this._sSloMoScale, sloMoScale);
      this._sRecover = Math.max(this._sRecover, p.stopRecover);
    } else {
      if (!bypassCap && now < this._sCooldownUntil) return;
      this._sStart = now;
      this._sHold = cappedHold;
      this._sSloMoHold = sloMoHold;
      this._sSloMoScale = sloMoScale;
      this._sRecover = p.stopRecover;
      this._sMin = min;
      this._sActive = true;
    }
    this._sCooldownUntil = this._sStart + this._sHold + this._sSloMoHold + this._sRecover + this.stopCooldownMs;
  }

  _stepStop(now) {
    if (!this._sActive) {
      this.timeScale = 1;
      this.isInSloMo = false;
      return;
    }
    const e = Math.max(0, now - this._sStart);
    const tHoldEnd = this._sHold;
    const tSloMoEnd = tHoldEnd + this._sSloMoHold;
    const tTotal = tSloMoEnd + this._sRecover;

    if (e < tHoldEnd) {
      // Stage 1: Crisp Impact Hit-Stop Freeze
      this.timeScale = this._sMin;
      this.isInSloMo = this.timeScale < 0.99;
    } else if (e < tSloMoEnd && this._sSloMoHold > 0) {
      // Stage 2: Smooth Impact Slow-Mo Plateau (e.g. dramatic Clash recoil or KO slice!)
      const u = (e - tHoldEnd) / this._sSloMoHold;
      // Ease rapidly out of near-freeze into steady slow-mo flow
      const ramp = smooth01(Math.min(1.0, u * 3.2));
      this.timeScale = this._sMin + (this._sSloMoScale - this._sMin) * ramp;
      this.isInSloMo = this.timeScale < 0.99;
    } else if (e < tTotal && this._sRecover > 0) {
      // Stage 3: Smooth ease-out acceleration back to 1.0x real-time
      const u = (e - tSloMoEnd) / this._sRecover;
      const fromScale = this._sSloMoHold > 0 ? this._sSloMoScale : this._sMin;
      this.timeScale = fromScale + (1 - fromScale) * smooth01(u);
      this.isInSloMo = this.timeScale < 0.99;
    } else {
      this._sActive = false;
      this.timeScale = 1;
      this.isInSloMo = false;
    }
  }
}

export default CombatJuice;
