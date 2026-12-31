import { isEvading, STEP_TIME, ROLL_TIME } from '../DuelStep.js';
import { UnarmedPose } from './UnarmedPose.js';
import { settleUnarmedPose } from './UnarmedIK.js';
import { SwordGuard } from './SwordGuard.js';
import { BodyDynamics } from './BodyDynamics.js';
import * as THREE from 'three';
import { clampEulerAngles } from '../skeleton/JointLimits.js';
import { GetUpController } from './GetUp.js';
import { SCALE } from '../skeleton/HumanoidDefinition.js';

/**
 * Project A.G.Y — ProceduralAnimator.js
 * 
 * Procedural locomotion engine providing:
 * - Anti-skating gait phase oscillator tied to ground velocity
 * - Omnidirectional walk/sprint/strafe/backward motion
 * - Natural jump-rise tuck and fall-descent leg extension
 * - Pelvis bob, sway, spine lean, and head gaze stabilization
 * - Ground foot clamping and pelvis height compensation
 * - Smooth transition from ragdoll recovery
 */

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Pre-allocated scratch vectors and constants for zero GC
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _postIkEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _springOut = { x: 0, v: 0 };

const STORAGE_KEY_TRAJECTORY_POSE = 'agy_trajectory_pose';
const STORAGE_KEY_TP_COMBAT = 'agy_tp_combat_v1';

export const DEFAULT_TP_COMBAT_TUNING = Object.freeze({
  masterSpeed: 1.0,       // Master 3P swing cadence multiplier (0.5 - 2.2)
  swingPower: 1.0,        // Arm extension, follow-through overshoot & slash energy (0.6 - 1.6)
  torsoTwist: 1.0,        // Pelvis + spine rotational torque into cuts (0.0 - 1.6)
  wristWhip: 1.0,         // Blade-edge alignment & apex wrist whip snap (0.0 - 1.6)
  arcCurvature: 1.0,      // Outward 3D spherical crescent arc bow (0.0 - 1.5)
  lungePower: 1.0,        // Forward combat step-in momentum impulse (0.0 - 2.0)
  swayCoupling: 1.0,      // Live lateral movement & camera-turn sway into swings (0.0 - 1.6)
  comboWindowMs: 650      // Tap combo chain window after cut completes (ms)
});

function _isGroundMotionPose(type) {
  return isEvading(type) || type === 'hard_stop' || type === 'pivot_whip' ||
    type === 'ground_grip' || type === 'break_fall_roll';
}

/**
 * Third-Person Procedural Tap-Attack Move Descriptors (Zero-GC frozen tables).
 * The hilt points along handR +Z, with the sharp edge on -Y. The third
 * hand angle rolls that edge into the cut without steering its axis.
 */
const _TP_MOVES = Object.freeze({
  // --- STANDING / MOVING 4-HIT SAMURAI COMBO ---
  // 1. Kesagiri: High-Right -> Low-Left Diagonal Cleave (Right-foot kendo lunge step!)
  ground_1: Object.freeze({
    id: 'ground_1', category: 'ground', isHeavy: false,
    windup: 0.310, cut: 0.202, hold: 0.24, recover: 0.20,
    swooshSpeed: 1.58, swooshPan: 0.55, lungeFwd: 6.8, airLift: 0.0, trailPower: 1.18,
    pelvisDropWind: 0.067, pelvisDrop: 0.095,
    pelvisZWind: -0.078, pelvisZEnd: 0.088,
    stanceLead: -1, stanceSpread: 0.85,
    pelvisWind: Object.freeze([0.03, -0.38, 0.09]),
    pelvisApex: Object.freeze([0.16, 0.18, -0.06]),
    pelvisEnd:  Object.freeze([0.12, 0.46, -0.12]),
    spineWind:  Object.freeze([0.04, -0.54, 0.16]),
    spineApex:  Object.freeze([0.36, 0.12, -0.08]),
    spineEnd:   Object.freeze([0.28, 0.58, -0.18]),
    uarmRWind:  Object.freeze([-2.28, -0.40, -0.60]),
    uarmRApex:  Object.freeze([-1.30, 0.08, -0.64]),
    uarmREnd:   Object.freeze([-0.92, 0.66, 0.04]),
    farmRWind: -1.52, farmRApex: -0.20, farmREnd: -0.44,
    handRWind:  Object.freeze([0.46, -0.10, 0.32]),
    handRApex:  Object.freeze([1.26, 0.14, 1.61]),
    handREnd:   Object.freeze([0.82, 0.28, 1.96]),
    uarmLWind:  Object.freeze([-0.82, 0.36, 0.38]),
    uarmLApex:  Object.freeze([-0.06, -0.22, 0.78]),
    uarmLEnd:   Object.freeze([0.44, -0.50, 0.94]),
    farmLWind: -1.24, farmLApex: -0.62, farmLEnd: -0.46,
    legLWind:   Object.freeze([-0.14, 0.06, 0.26, -0.08]),
    legLEnd:    Object.freeze([0.28, 0.08, 0.22, 0.20]),
    legRWind:   Object.freeze([0.10, -0.05, 0.22, 0.06]),
    legREnd:    Object.freeze([-0.52, -0.06, 0.62, -0.12]),
    arcBow: Object.freeze([-0.28, -0.18]),
    overshoot: Object.freeze([0.08, 0.13, 0.09])
  }),

  // 2. Gyaku-Kesa: Low-Left -> High-Right Rising Cross-Cut (Coils LOW -> explodes UP with Left-foot step-in!)
  ground_2: Object.freeze({
    id: 'ground_2', category: 'ground', isHeavy: false,
    windup: 0.226, cut: 0.185, hold: 0.24, recover: 0.20,
    swooshSpeed: 1.76, swooshPan: -0.58, lungeFwd: 7.8, airLift: 0.0, trailPower: 1.24,
    pelvisDropWind: 0.105, pelvisDrop: -0.015,
    pelvisZWind: -0.035, pelvisZEnd: 0.096,
    stanceLead: 1, stanceSpread: 0.92,
    pelvisWind: Object.freeze([0.14, 0.45, -0.10]),
    pelvisApex: Object.freeze([0.05, -0.10, 0.05]),
    pelvisEnd:  Object.freeze([-0.08, -0.48, 0.14]),
    spineWind:  Object.freeze([0.32, 0.56, -0.17]),
    spineApex:  Object.freeze([0.12, -0.04, 0.06]),
    spineEnd:   Object.freeze([-0.16, -0.56, 0.20]),
    uarmRWind:  Object.freeze([-0.86, 0.70, 0.03]),
    uarmRApex:  Object.freeze([-1.24, 0.04, -0.54]),
    uarmREnd:   Object.freeze([-1.94, -0.34, -0.58]),
    farmRWind: -0.72, farmRApex: -0.16, farmREnd: -0.57,
    handRWind:  Object.freeze([0.66, 0.18, -0.69]),
    handRApex:  Object.freeze([1.26, -0.14, -1.56]),
    handREnd:   Object.freeze([1.18, -0.24, -2.47]),
    uarmLWind:  Object.freeze([0.40, -0.46, 0.86]),
    uarmLApex:  Object.freeze([-0.34, 0.16, 0.54]),
    uarmLEnd:   Object.freeze([-0.92, 0.50, 0.34]),
    farmLWind: -0.52, farmLApex: -0.88, farmLEnd: -1.32,
    legLWind:   Object.freeze([0.14, 0.06, 0.34, 0.08]),
    legLEnd:    Object.freeze([-0.46, 0.06, 0.44, -0.10]),
    legRWind:   Object.freeze([-0.36, -0.06, 0.54, -0.08]),
    legREnd:    Object.freeze([0.24, -0.06, 0.16, 0.22]),
    arcBow: Object.freeze([-0.26, 0.16]),
    overshoot: Object.freeze([-0.10, -0.14, -0.09])
  }),

  // 3. Nagi-Harai: Wide 175° Waist-Level Horizontal Whirl Sweep (Deep anchored rotational kendo stance!)
  ground_3: Object.freeze({
    id: 'ground_3', category: 'ground', isHeavy: false,
    windup: 0.267, cut: 0.209, hold: 0.25, recover: 0.22,
    swooshSpeed: 1.96, swooshPan: 0.65, lungeFwd: 9.2, airLift: 0.0, trailPower: 1.34,
    pelvisDropWind: 0.060, pelvisDrop: 0.135,
    pelvisZWind: -0.055, pelvisZEnd: 0.105,
    stanceLead: -1, stanceSpread: 1.00,
    pelvisWind: Object.freeze([0.12, -0.50, 0.12]),
    pelvisApex: Object.freeze([0.18, 0.18, -0.05]),
    pelvisEnd:  Object.freeze([0.14, 0.54, -0.12]),
    spineWind:  Object.freeze([0.24, -0.58, 0.18]),
    spineApex:  Object.freeze([0.34, 0.14, -0.06]),
    spineEnd:   Object.freeze([0.26, 0.58, -0.16]),
    uarmRWind:  Object.freeze([-1.12, -0.84, -1.12]),
    uarmRApex:  Object.freeze([-1.46, 0.08, -0.94]),
    uarmREnd:   Object.freeze([-1.04, 1.18, 0.20]),
    farmRWind: -1.10, farmRApex: -0.12, farmREnd: -0.44,
    handRWind:  Object.freeze([0.88, -0.18, 1.38]),
    handRApex:  Object.freeze([1.38, 0.18, 2.42]),
    handREnd:   Object.freeze([1.18, 0.38, 2.19]),
    uarmLWind:  Object.freeze([-0.92, 0.48, 0.30]),
    uarmLApex:  Object.freeze([0.08, -0.26, 0.84]),
    uarmLEnd:   Object.freeze([0.52, -0.56, 1.08]),
    farmLWind: -1.24, farmLApex: -0.54, farmLEnd: -0.32,
    legLWind:   Object.freeze([-0.24, 0.10, 0.42, -0.08]),
    legLEnd:    Object.freeze([0.32, 0.12, 0.34, 0.24]),
    legRWind:   Object.freeze([0.14, -0.08, 0.30, 0.08]),
    legREnd:    Object.freeze([-0.62, -0.10, 0.78, -0.14]),
    arcBow: Object.freeze([-0.34, -0.08]),
    overshoot: Object.freeze([0.05, 0.16, 0.08])
  }),

  // 4. Kabutowari (FINISHER): Tall Overhead Gather (rises onto toes!) -> Crushing Deep Fumikomi Helm-Splitter!
  ground_4: Object.freeze({
    id: 'ground_4', category: 'ground', isHeavy: true,
    windup: 0.405, cut: 0.235, hold: 0.34, recover: 0.26,
    swooshSpeed: 2.30, swooshPan: 0.0, lungeFwd: 13.5, airLift: 0.0, trailPower: 1.54,
    pelvisDropWind: -0.045, pelvisDrop: 0.242,
    pelvisZWind: -0.068, pelvisZEnd: 0.138,
    stanceLead: -1, stanceSpread: 1.15,
    pelvisWind: Object.freeze([-0.14, -0.18, 0.05]),
    pelvisApex: Object.freeze([0.16, 0.14, -0.03]),
    pelvisEnd:  Object.freeze([0.28, 0.32, -0.08]),
    spineWind:  Object.freeze([-0.26, -0.18, 0.05]),
    spineApex:  Object.freeze([0.30, 0.10, -0.03]),
    spineEnd:   Object.freeze([0.60, 0.26, -0.08]),
    uarmRWind:  Object.freeze([-2.78, -0.12, -0.26]),
    uarmRApex:  Object.freeze([-1.52, 0.08, -0.18]),
    uarmREnd:   Object.freeze([-1.54, 0.18, -0.18]),
    farmRWind: -1.32, farmRApex: -0.08, farmREnd: -0.47,
    handRWind:  Object.freeze([0.60, 0.0, 0.19]),
    handRApex:  Object.freeze([1.13, 0.0, 0.45]),
    handREnd:   Object.freeze([1.43, -0.39, 0.57]),
    uarmLWind:  Object.freeze([-2.28, -0.38, 0.38]),
    uarmLApex:  Object.freeze([-0.55, 0.16, 0.68]),
    uarmLEnd:   Object.freeze([0.54, -0.40, 1.00]),
    farmLWind: -1.38, farmLApex: -0.72, farmLEnd: -0.38,
    legLWind:   Object.freeze([0.08, 0.05, 0.12, 0.22]),
    legLEnd:    Object.freeze([0.42, 0.10, 0.42, 0.30]),
    legRWind:   Object.freeze([-0.22, -0.05, 0.28, -0.04]),
    legREnd:    Object.freeze([-0.82, -0.08, 1.04, -0.18]),
    arcBow: Object.freeze([-0.16, -0.30]),
    overshoot: Object.freeze([0.15, 0.06, -0.05])
  }),

  // --- SPRINTING 3-HIT GALE RUSH COMBO (FLASH-PASS -> DRIFT CLEAVE -> 360° SKID-SPIN WHIRLWIND) ---
  // Sprint 1: Hayate-Giri — Low Aerodynamic Flash-Pass Iaido Draw out of Shinobi Sprint
  sprint_1: Object.freeze({
    id: 'sprint_1', category: 'sprint', isHeavy: false,
    windup: 0.225, cut: 0.173, hold: 0.19, recover: 0.17,
    swooshSpeed: 2.24, swooshPan: 0.68, lungeFwd: 13.5, sprintBurst: 9.5, airLift: 0.0, trailPower: 1.48,
    pelvisDropWind: 0.08, pelvisDrop: 0.16,
    pelvisZWind: -0.02, pelvisZEnd: 0.11,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.24, -0.54, 0.20]),
    pelvisApex: Object.freeze([0.32, 0.22, -0.14]),
    pelvisEnd:  Object.freeze([0.26, 0.56, -0.20]),
    spineWind:  Object.freeze([0.52, -0.62, 0.24]),
    spineApex:  Object.freeze([0.58, 0.18, -0.14]),
    spineEnd:   Object.freeze([0.44, 0.66, -0.24]),
    uarmRWind:  Object.freeze([0.34, -0.64, -0.82]),
    uarmRApex:  Object.freeze([-1.38, 0.18, -0.84]),
    uarmREnd:   Object.freeze([-1.74, 1.06, 0.20]),
    farmRWind: -1.04, farmRApex: -0.12, farmREnd: -0.34,
    handRWind:  Object.freeze([0.26, -0.18, 1.42]),
    handRApex:  Object.freeze([1.36, 0.20, 2.65]),
    handREnd:   Object.freeze([1.16, 0.30, 2.18]),
    uarmLWind:  Object.freeze([-0.78, 0.42, 0.52]),
    uarmLApex:  Object.freeze([0.32, -0.30, 0.88]),
    uarmLEnd:   Object.freeze([0.74, -0.52, 1.08]),
    farmLWind: -1.16, farmLApex: -0.48, farmLEnd: -0.24,
    arcBow: Object.freeze([-0.36, -0.16]),
    overshoot: Object.freeze([-0.10, 0.18, 0.10])
  }),

  // Sprint 2: Tsubame-Gaeshi — Heavy Motorcycle-Bank Reverse Drift Cleave!
  sprint_2: Object.freeze({
    id: 'sprint_2', category: 'sprint', isHeavy: true,
    windup: 0.221, cut: 0.179, hold: 0.20, recover: 0.18,
    swooshSpeed: 2.34, swooshPan: -0.68, lungeFwd: 11.5, sprintBurst: 7.5, airLift: 0.0, trailPower: 1.50,
    pelvisDropWind: 0.09, pelvisDrop: 0.14,
    pelvisZWind: -0.02, pelvisZEnd: 0.095,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.24, 0.54, -0.20]),
    pelvisApex: Object.freeze([0.28, -0.16, 0.14]),
    pelvisEnd:  Object.freeze([0.20, -0.54, 0.22]),
    spineWind:  Object.freeze([0.44, 0.64, -0.24]),
    spineApex:  Object.freeze([0.52, -0.14, 0.16]),
    spineEnd:   Object.freeze([0.46, -0.60, 0.26]),
    uarmRWind:  Object.freeze([-1.72, 1.02, 0.18]),
    uarmRApex:  Object.freeze([-1.34, -0.16, -0.90]),
    uarmREnd:   Object.freeze([0.38, -0.52, -0.88]),
    farmRWind: -0.52, farmRApex: -0.12, farmREnd: -0.18,
    handRWind:  Object.freeze([1.10, 0.24, -1.02]),
    handRApex:  Object.freeze([1.36, -0.20, -1.00]),
    handREnd:   Object.freeze([0.42, -0.22, -0.87]),
    uarmLWind:  Object.freeze([0.62, -0.48, 0.96]),
    uarmLApex:  Object.freeze([-0.28, 0.20, 0.72]),
    uarmLEnd:   Object.freeze([0.44, 0.0, 0.68]),
    farmLWind: -0.38, farmLApex: -0.80, farmLEnd: -0.26,
    arcBow: Object.freeze([-0.34, -0.14]),
    overshoot: Object.freeze([0.12, -0.18, -0.10])
  }),

  // Sprint 3 (FINISHER): Tatsumaki-Giri — Heel-Plant 360° Skidding Whirlwind Cleave!
  sprint_3: Object.freeze({
    id: 'sprint_3', category: 'sprint', isHeavy: true,
    windup: 0.312, cut: 0.252, hold: 0.28, recover: 0.22,
    swooshSpeed: 2.48, swooshPan: 0.0, lungeFwd: 9.0, sprintBurst: 4.0, airLift: 0.0, trailPower: 1.66,
    spinYaw: -Math.PI * 2.0, spinDir: -1, skidSpinDust: true,
    pelvisDropWind: 0.14, pelvisDrop: 0.24,
    pelvisZWind: -0.04, pelvisZEnd: 0.11,
    stanceLead: 1, stanceSpread: 1.05,
    pelvisWind: Object.freeze([0.22, 0.36, -0.14]),
    pelvisApex: Object.freeze([0.16, -0.18, 0.16]),
    pelvisEnd:  Object.freeze([0.18, -0.44, 0.14]),
    spineWind:  Object.freeze([0.42, 0.44, -0.16]),
    spineApex:  Object.freeze([0.36, -0.22, 0.18]),
    spineEnd:   Object.freeze([0.34, -0.52, 0.16]),
    uarmRWind:  Object.freeze([-0.68, 0.65, -0.35]),
    uarmRApex:  Object.freeze([-1.42, -0.12, -1.06]),
    uarmREnd:   Object.freeze([0.46, -0.56, -0.96]),
    farmRWind: -1.18, farmRApex: -0.08, farmREnd: -0.22,
    handRWind:  Object.freeze([0.52, 0.12, -0.90]),
    handRApex:  Object.freeze([1.44, -0.20, -0.98]),
    handREnd:   Object.freeze([0.82, -0.24, -0.84]),
    uarmLWind:  Object.freeze([-0.55, 0.35, 0.58]),
    uarmLApex:  Object.freeze([0.48, -0.44, 1.12]),
    uarmLEnd:   Object.freeze([0.62, -0.48, 0.94]),
    farmLWind: -1.05, farmLApex: -0.28, farmLEnd: -0.42,
    legLWind:   Object.freeze([-0.78, 0.16, 1.02, -0.22]),
    legLEnd:    Object.freeze([-0.86, 0.18, 0.88, -0.28]),
    legRWind:   Object.freeze([0.32, -0.16, 0.72, 0.32]),
    legREnd:    Object.freeze([0.50, -0.24, 1.24, 0.44]),
    arcBow: Object.freeze([-0.42, 0.06]),
    overshoot: Object.freeze([0.12, -0.18, -0.10])
  }),

  // --- GROUND POWER SLIDE 2-HIT SEQUENCE (GROUND-SCRAPER UPPERCUT -> HEEL-VAULT CORKSCREW POP-UP) ---
  // Slide 1: Low-Slung Ground-Scraper Rising Uppercut (drags blade low spitting sparks, rips skyward!)
  slide_1: Object.freeze({
    id: 'slide_1', category: 'slide', isHeavy: true,
    windup: 0.184, cut: 0.174, hold: 0.22, recover: 0.18,
    swooshSpeed: 2.12, swooshPan: 0.62, lungeFwd: 5.5, airLift: 0.0, trailPower: 1.48,
    scrapeSparks: true,
    pelvisDropWind: 0.0, pelvisDrop: 0.0,
    pelvisZWind: 0.0, pelvisZEnd: 0.05,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.0, -0.38, 0.10]),
    pelvisApex: Object.freeze([0.0, 0.22, -0.08]),
    pelvisEnd:  Object.freeze([0.0, 0.46, -0.14]),
    spineWind:  Object.freeze([0.18, -0.56, 0.18]),
    spineApex:  Object.freeze([0.24, 0.16, -0.12]),
    spineEnd:   Object.freeze([-0.06, 0.60, -0.22]),
    uarmRWind:  Object.freeze([0.16, -0.58, -1.04]),
    uarmRApex:  Object.freeze([-1.40, 0.14, -0.74]),
    uarmREnd:   Object.freeze([-2.34, 0.90, 0.18]),
    farmRWind: -0.34, farmRApex: -0.12, farmREnd: -0.28,
    handRWind:  Object.freeze([0.42, -0.14, 1.56]),
    handRApex:  Object.freeze([1.34, 0.20, 2.88]),
    handREnd:   Object.freeze([1.14, 0.26, 2.27]),
    uarmLWind:  Object.freeze([0.46, -0.26, 1.02]),
    uarmLApex:  Object.freeze([0.56, -0.40, 1.14]),
    uarmLEnd:   Object.freeze([0.62, -0.48, 1.22]),
    farmLWind: -0.30, farmLApex: -0.24, farmLEnd: -0.20,
    arcBow: Object.freeze([-0.32, 0.18]),
    overshoot: Object.freeze([-0.12, 0.16, 0.10])
  }),

  // Slide 2: Heel-Vault 360° Corkscrew Pop-Up Slash (springs cleanly upright off sliding heel!)
  slide_2: Object.freeze({
    id: 'slide_2', category: 'slide', isHeavy: true,
    windup: 0.207, cut: 0.234, hold: 0.22, recover: 0.20,
    swooshSpeed: 2.38, swooshPan: -0.58, lungeFwd: 10.5, airLift: 0.0, trailPower: 1.58,
    spinYaw: Math.PI * 2.0, spinDir: 1, slideVaultPop: true, skidSpinDust: true,
    pelvisDropWind: 0.22, pelvisDrop: -0.02,
    pelvisZWind: -0.04, pelvisZEnd: 0.12,
    stanceLead: -1, stanceSpread: 0.90,
    pelvisWind: Object.freeze([-0.14, -0.36, 0.12]),
    pelvisApex: Object.freeze([0.10, 0.20, -0.14]),
    pelvisEnd:  Object.freeze([0.14, 0.36, -0.08]),
    spineWind:  Object.freeze([0.28, -0.44, 0.14]),
    spineApex:  Object.freeze([0.12, 0.22, -0.16]),
    spineEnd:   Object.freeze([0.18, 0.44, -0.10]),
    uarmRWind:  Object.freeze([0.36, -0.52, -0.92]),
    uarmRApex:  Object.freeze([-1.44, 0.16, -0.82]),
    uarmREnd:   Object.freeze([-2.16, 0.96, 0.22]),
    farmRWind: -0.76, farmRApex: -0.10, farmREnd: -0.30,
    handRWind:  Object.freeze([0.46, -0.14, 1.58]),
    handRApex:  Object.freeze([1.40, 0.20, 2.65]),
    handREnd:   Object.freeze([1.08, 0.28, 2.22]),
    uarmLWind:  Object.freeze([-0.82, 0.40, 0.44]),
    uarmLApex:  Object.freeze([0.36, -0.32, 0.98]),
    uarmLEnd:   Object.freeze([0.56, -0.46, 0.90]),
    farmLWind: -1.10, farmLApex: -0.40, farmLEnd: -0.32,
    legLWind:   Object.freeze([-0.92, 0.16, 1.32, -0.12]),
    legLEnd:    Object.freeze([0.34, 0.12, 0.32, 0.26]),
    legRWind:   Object.freeze([0.36, -0.12, 0.96, 0.40]),
    legREnd:    Object.freeze([-0.74, -0.10, 0.86, -0.12]),
    arcBow: Object.freeze([-0.36, 0.16]),
    overshoot: Object.freeze([-0.10, 0.16, 0.08])
  }),

  // --- CENTRIFUGAL TURNING SPIN-SLASHES (KAITEN-GIRI LEFT / RIGHT) & STANCE-BREAK IAIDO DRAW ---
  // Turn Left: Harnesses CCW (+yawVel) body spin into a razor-fast +360° whipping cleave!
  turn_l: Object.freeze({
    id: 'turn_l', category: 'turn', isHeavy: true,
    windup: 0.243, cut: 0.238, hold: 0.24, recover: 0.20,
    swooshSpeed: 2.42, swooshPan: -0.78, lungeFwd: 11.0, airLift: 0.0, trailPower: 1.58,
    spinYaw: Math.PI * 2.0, spinDir: 1, skidSpinDust: true,
    pelvisDropWind: 0.14, pelvisDrop: 0.18,
    pelvisZWind: -0.04, pelvisZEnd: 0.11,
    stanceLead: -1, stanceSpread: 1.0,
    pelvisWind: Object.freeze([0.16, -0.42, 0.16]),
    pelvisApex: Object.freeze([0.20, 0.22, -0.18]),
    pelvisEnd:  Object.freeze([0.16, 0.48, -0.12]),
    spineWind:  Object.freeze([0.36, -0.50, 0.18]),
    spineApex:  Object.freeze([0.38, 0.28, -0.22]),
    spineEnd:   Object.freeze([0.28, 0.56, -0.14]),
    uarmRWind:  Object.freeze([0.38, -0.58, -0.88]),
    uarmRApex:  Object.freeze([-1.38, 0.16, -1.04]),
    uarmREnd:   Object.freeze([-1.66, 1.08, 0.24]),
    farmRWind: -0.92, farmRApex: -0.08, farmREnd: -0.30,
    handRWind:  Object.freeze([0.38, -0.16, 1.57]),
    handRApex:  Object.freeze([1.44, 0.22, 2.65]),
    handREnd:   Object.freeze([1.14, 0.34, 2.16]),
    uarmLWind:  Object.freeze([-0.86, 0.42, 0.38]),
    uarmLApex:  Object.freeze([0.44, -0.42, 1.12]),
    uarmLEnd:   Object.freeze([0.64, -0.54, 1.02]),
    farmLWind: -1.16, farmLApex: -0.28, farmLEnd: -0.34,
    legLWind:   Object.freeze([-0.66, 0.14, 0.94, -0.10]),
    legLEnd:    Object.freeze([0.38, 0.16, 0.48, 0.28]),
    legRWind:   Object.freeze([0.34, -0.14, 0.68, 0.32]),
    legREnd:    Object.freeze([-0.78, -0.14, 0.92, -0.16]),
    arcBow: Object.freeze([-0.40, -0.04]),
    overshoot: Object.freeze([0.08, 0.18, 0.10])
  }),

  // Turn Right: Harnesses CW (-yawVel) body spin into a razor-fast -360° reverse backhand whirl!
  turn_r: Object.freeze({
    id: 'turn_r', category: 'turn', isHeavy: true,
    windup: 0.243, cut: 0.238, hold: 0.24, recover: 0.20,
    swooshSpeed: 2.42, swooshPan: 0.78, lungeFwd: 11.0, airLift: 0.0, trailPower: 1.58,
    spinYaw: -Math.PI * 2.0, spinDir: -1, skidSpinDust: true,
    pelvisDropWind: 0.14, pelvisDrop: 0.18,
    pelvisZWind: -0.04, pelvisZEnd: 0.11,
    stanceLead: 1, stanceSpread: 1.0,
    pelvisWind: Object.freeze([0.16, 0.42, -0.16]),
    pelvisApex: Object.freeze([0.20, -0.22, 0.18]),
    pelvisEnd:  Object.freeze([0.16, -0.48, 0.12]),
    spineWind:  Object.freeze([0.36, 0.50, -0.18]),
    spineApex:  Object.freeze([0.38, -0.28, 0.22]),
    spineEnd:   Object.freeze([0.28, -0.56, 0.14]),
    uarmRWind:  Object.freeze([-1.58, 0.96, 0.18]),
    uarmRApex:  Object.freeze([-1.38, -0.16, -1.04]),
    uarmREnd:   Object.freeze([0.44, -0.58, -0.92]),
    farmRWind: -0.68, farmRApex: -0.08, farmREnd: -0.22,
    handRWind:  Object.freeze([0.96, 0.20, -0.86]),
    handRApex:  Object.freeze([1.44, -0.22, -1.23]),
    handREnd:   Object.freeze([0.62, -0.24, -0.75]),
    uarmLWind:  Object.freeze([0.52, -0.42, 0.92]),
    uarmLApex:  Object.freeze([-0.34, 0.24, 0.78]),
    uarmLEnd:   Object.freeze([0.48, -0.14, 0.84]),
    farmLWind: -0.48, farmLApex: -0.84, farmLEnd: -0.32,
    legLWind:   Object.freeze([0.34, 0.14, 0.68, 0.32]),
    legLEnd:    Object.freeze([-0.78, 0.14, 0.92, -0.16]),
    legRWind:   Object.freeze([-0.66, -0.14, 0.94, -0.10]),
    legREnd:    Object.freeze([0.38, -0.16, 0.48, 0.28]),
    arcBow: Object.freeze([-0.40, -0.04]),
    overshoot: Object.freeze([0.10, -0.18, -0.10])
  }),

  // Stance-Break Flash Iaido Draw (Battojutsu): Explodes forward out of Ground-Grip, Hard-Stop, or Ronin Crouch!
  stance_draw: Object.freeze({
    id: 'stance_draw', category: 'stance', isHeavy: true,
    windup: 0.283, cut: 0.170, hold: 0.26, recover: 0.20,
    swooshSpeed: 2.55, swooshPan: 0.55, lungeFwd: 17.5, sprintBurst: 11.0, airLift: 0.0, trailPower: 1.62,
    skidSpinDust: true,
    pelvisDropWind: 0.30, pelvisDrop: 0.14,
    pelvisZWind: -0.06, pelvisZEnd: 0.16,
    stanceLead: -1, stanceSpread: 1.18,
    pelvisWind: Object.freeze([0.28, -0.56, 0.16]),
    pelvisApex: Object.freeze([0.26, 0.18, -0.12]),
    pelvisEnd:  Object.freeze([0.20, 0.58, -0.18]),
    spineWind:  Object.freeze([0.58, -0.64, 0.18]),
    spineApex:  Object.freeze([0.48, 0.18, -0.12]),
    spineEnd:   Object.freeze([0.36, 0.68, -0.18]),
    uarmRWind:  Object.freeze([0.52, -0.72, -0.72]),
    uarmRApex:  Object.freeze([-1.44, 0.16, -0.96]),
    uarmREnd:   Object.freeze([-1.62, 1.12, 0.26]),
    farmRWind: -1.36, farmRApex: -0.06, farmREnd: -0.24,
    handRWind:  Object.freeze([0.18, -0.14, 1.48]),
    handRApex:  Object.freeze([1.46, 0.22, 2.60]),
    handREnd:   Object.freeze([1.22, 0.36, 2.20]),
    uarmLWind:  Object.freeze([-1.06, 0.38, 0.28]),
    uarmLApex:  Object.freeze([0.22, -0.28, 0.92]),
    uarmLEnd:   Object.freeze([0.66, -0.54, 1.12]),
    farmLWind: -0.78, farmLApex: -0.44, farmLEnd: -0.26,
    legLWind:   Object.freeze([-1.04, 0.16, 1.38, -0.16]),
    legLEnd:    Object.freeze([0.48, 0.14, 0.34, 0.38]),
    legRWind:   Object.freeze([0.42, -0.16, 1.34, 0.48]),
    legREnd:    Object.freeze([-0.86, -0.12, 0.94, -0.18]),
    arcBow: Object.freeze([-0.42, -0.06]),
    overshoot: Object.freeze([0.08, 0.18, 0.10])
  }),

  // --- AIRBORNE ACROBATIC SWORDPLAY (AIR 1 -> 360° CORKSCREW AIR 2 -> FLIP-PLUNGE METEOR AIR 3 + AIR-RUSH BLITZ) ---
  // Air 1: Crisp Mid-Air Diagonal Crescent Cleave
  air_1: Object.freeze({
    id: 'air_1', category: 'air', isHeavy: false,
    windup: 0.194, cut: 0.176, hold: 0.20, recover: 0.18,
    swooshSpeed: 1.78, swooshPan: 0.58, lungeFwd: 5.8, airLift: 6.5, trailPower: 1.30,
    pelvisDropWind: 0.0, pelvisDrop: 0.0,
    pelvisZWind: -0.025, pelvisZEnd: 0.055,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.08, -0.42, 0.16]),
    pelvisApex: Object.freeze([0.18, 0.20, -0.12]),
    pelvisEnd:  Object.freeze([0.14, 0.48, -0.18]),
    spineWind:  Object.freeze([0.12, -0.52, 0.18]),
    spineApex:  Object.freeze([0.36, 0.14, -0.10]),
    spineEnd:   Object.freeze([0.26, 0.58, -0.20]),
    uarmRWind:  Object.freeze([-2.32, -0.44, -0.66]),
    uarmRApex:  Object.freeze([-1.34, 0.10, -0.66]),
    uarmREnd:   Object.freeze([-0.44, 0.98, 0.18]),
    farmRWind: -1.46, farmRApex: -0.16, farmREnd: -0.40,
    handRWind:  Object.freeze([0.52, -0.12, 0.52]),
    handRApex:  Object.freeze([1.30, 0.16, 1.81]),
    handREnd:   Object.freeze([0.88, 0.30, 1.98]),
    uarmLWind:  Object.freeze([-0.74, 0.32, 0.65]),
    uarmLApex:  Object.freeze([0.14, -0.24, 0.96]),
    uarmLEnd:   Object.freeze([0.54, -0.50, 1.16]),
    farmLWind: -1.10, farmLApex: -0.50, farmLEnd: -0.34,
    legLWind:   Object.freeze([-0.72, 0.12, 1.15, 0.25]),
    legLEnd:    Object.freeze([-0.98, 0.18, 1.42, 0.35]),
    legRWind:   Object.freeze([-0.24, -0.08, 0.72, 0.28]),
    legREnd:    Object.freeze([0.32, -0.16, 0.52, 0.42]),
    arcBow: Object.freeze([-0.30, -0.18]),
    overshoot: Object.freeze([0.08, 0.14, 0.09])
  }),

  // Air 2: Mid-Air 360° Horizontal Corkscrew Reverse Cross-Cut!
  air_2: Object.freeze({
    id: 'air_2', category: 'air', isHeavy: false,
    windup: 0.206, cut: 0.222, hold: 0.20, recover: 0.18,
    swooshSpeed: 2.12, swooshPan: -0.66, lungeFwd: 6.8, airLift: 7.5, trailPower: 1.44,
    spinYaw: -Math.PI * 2.0, spinDir: -1,
    pelvisDropWind: 0.0, pelvisDrop: 0.0,
    pelvisZWind: -0.025, pelvisZEnd: 0.065,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.16, 0.45, -0.18]),
    pelvisApex: Object.freeze([0.08, -0.14, 0.24]),
    pelvisEnd:  Object.freeze([-0.10, -0.50, 0.18]),
    spineWind:  Object.freeze([0.28, 0.56, -0.20]),
    spineApex:  Object.freeze([0.16, -0.08, 0.24]),
    spineEnd:   Object.freeze([-0.14, -0.56, 0.22]),
    uarmRWind:  Object.freeze([-0.44, 0.92, 0.16]),
    uarmRApex:  Object.freeze([-1.34, -0.06, -0.84]),
    uarmREnd:   Object.freeze([-2.26, -0.60, -0.94]),
    farmRWind: -0.66, farmRApex: -0.10, farmREnd: -0.26,
    handRWind:  Object.freeze([0.68, 0.18, -0.88]),
    handRApex:  Object.freeze([1.36, -0.18, -1.29]),
    handREnd:   Object.freeze([1.22, -0.24, -2.15]),
    uarmLWind:  Object.freeze([0.46, -0.46, 1.02]),
    uarmLApex:  Object.freeze([-0.28, 0.18, 0.86]),
    uarmLEnd:   Object.freeze([-0.88, 0.46, 0.56]),
    farmLWind: -0.44, farmLApex: -0.74, farmLEnd: -1.18,
    legLWind:   Object.freeze([-0.86, 0.14, 1.32, 0.30]),
    legLEnd:    Object.freeze([0.32, 0.14, 0.48, 0.40]),
    legRWind:   Object.freeze([0.18, -0.10, 0.72, 0.32]),
    legREnd:    Object.freeze([-1.14, -0.16, 1.54, 0.28]),
    arcBow: Object.freeze([-0.34, 0.18]),
    overshoot: Object.freeze([-0.10, -0.16, -0.10])
  }),

  // Air 3: Hiten Meteor Helm-Breaker — 360° Forward Flip Windup -> Sustained Falling Plunge-Hold -> Ground Impact Detonation!
  air_3: Object.freeze({
    id: 'air_3', category: 'air', isHeavy: true,
    windup: 0.238, cut: 0.215, hold: 0.28, recover: 0.22,
    swooshSpeed: 2.48, swooshPan: 0.0, lungeFwd: 8.5, airLift: -24.0, trailPower: 1.68,
    flipPitchWind: Math.PI * 2.0, plungeHold: true,
    pelvisDropWind: 0.0, pelvisDrop: 0.24,
    pelvisZWind: -0.055, pelvisZEnd: 0.10,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([-0.22, -0.20, 0.06]),
    pelvisApex: Object.freeze([0.28, 0.16, -0.06]),
    pelvisEnd:  Object.freeze([0.44, 0.34, -0.10]),
    spineWind:  Object.freeze([-0.30, -0.20, 0.06]),
    spineApex:  Object.freeze([0.40, 0.12, -0.06]),
    spineEnd:   Object.freeze([0.66, 0.32, -0.10]),
    uarmRWind:  Object.freeze([-2.84, -0.14, -0.28]),
    uarmRApex:  Object.freeze([-1.54, 0.08, -0.20]),
    uarmREnd:   Object.freeze([-0.30, 0.36, -0.08]),
    farmRWind: -1.36, farmRApex: -0.06, farmREnd: -0.22,
    handRWind:  Object.freeze([0.62, 0.0, 0.12]),
    handRApex:  Object.freeze([1.46, 0.0, 0.38]),
    handREnd:   Object.freeze([1.08, 0.06, 0.63]),
    uarmLWind:  Object.freeze([-2.32, -0.34, 0.48]),
    uarmLApex:  Object.freeze([-0.42, 0.14, 0.94]),
    uarmLEnd:   Object.freeze([0.66, -0.44, 1.18]),
    farmLWind: -1.36, farmLApex: -0.62, farmLEnd: -0.30,
    legLWind:   Object.freeze([-1.28, 0.12, 1.84, 0.36]),
    legLEnd:    Object.freeze([0.44, 0.12, 0.46, 0.48]),
    legRWind:   Object.freeze([-1.20, -0.12, 1.78, 0.36]),
    legREnd:    Object.freeze([0.26, -0.12, 0.64, 0.44]),
    arcBow: Object.freeze([-0.20, -0.34]),
    overshoot: Object.freeze([0.18, 0.08, -0.06])
  }),

  // Air-Rush: Shippu-Tsuki — Momentum-Riding High-Speed Aerial Piercing Flash-Blitz!
  air_rush: Object.freeze({
    id: 'air_rush', category: 'air', isHeavy: true,
    windup: 0.176, cut: 0.192, hold: 0.18, recover: 0.18,
    swooshSpeed: 2.38, swooshPan: 0.52, lungeFwd: 12.5, airLift: 2.0, trailPower: 1.56,
    airRush: true,
    pelvisDropWind: 0.0, pelvisDrop: 0.0,
    pelvisZWind: -0.04, pelvisZEnd: 0.11,
    stanceLead: 0, stanceSpread: 0.0,
    pelvisWind: Object.freeze([0.36, -0.46, 0.18]),
    pelvisApex: Object.freeze([0.48, 0.18, -0.16]),
    pelvisEnd:  Object.freeze([0.40, 0.50, -0.20]),
    spineWind:  Object.freeze([0.48, -0.54, 0.20]),
    spineApex:  Object.freeze([0.62, 0.16, -0.16]),
    spineEnd:   Object.freeze([0.46, 0.58, -0.20]),
    uarmRWind:  Object.freeze([0.48, -0.62, -0.78]),
    uarmRApex:  Object.freeze([-1.56, 0.12, -0.48]),
    uarmREnd:   Object.freeze([-1.78, 0.96, 0.20]),
    farmRWind: -1.32, farmRApex: -0.06, farmREnd: -0.24,
    handRWind:  Object.freeze([0.26, -0.12, 1.46]),
    handRApex:  Object.freeze([1.48, 0.14, 2.54]),
    handREnd:   Object.freeze([1.22, 0.26, 2.10]),
    uarmLWind:  Object.freeze([-0.82, 0.36, 0.42]),
    uarmLApex:  Object.freeze([0.58, -0.34, 0.88]),
    uarmLEnd:   Object.freeze([0.82, -0.44, 0.96]),
    farmLWind: -1.04, farmLApex: -0.28, farmLEnd: -0.22,
    legLWind:   Object.freeze([-1.06, 0.14, 1.52, 0.38]),
    legLEnd:    Object.freeze([-1.18, 0.16, 1.58, 0.42]),
    legRWind:   Object.freeze([0.56, -0.14, 0.42, 0.52]),
    legREnd:    Object.freeze([0.72, -0.16, 0.28, 0.58]),
    arcBow: Object.freeze([-0.36, -0.12]),
    overshoot: Object.freeze([-0.08, 0.16, 0.08])
  })
});

// Short return cuts from a raised guard. Reuse the ground chain's hand
// alignment and leg poses, with a shallower draw and shorter recovery.
const _RETURNS = Object.freeze({
  return_r: Object.freeze({
    ..._TP_MOVES.ground_1, id: 'return_r', stepSide: 1,
    windup: 0.114, cut: 0.152, hold: 0.125, recover: 0.17,
    lungeFwd: 4.4, trailPower: 1.04, stanceSpread: 0.92,
    pelvisDropWind: 0.086, pelvisDrop: 0.110, pelvisZWind: -0.018,
    pelvisWind: Object.freeze([0.10, -0.28, 0.10]),
    spineWind: Object.freeze([0.09, -0.32, 0.12]),
    uarmRWind: Object.freeze([-1.78, -0.36, -0.76]), farmRWind: -1.08,
    handRWind: Object.freeze([0.70, -0.12, 0.49]),
    uarmLEnd: Object.freeze([0.48, -0.42, 1.04]),
    arcBow: Object.freeze([-0.16, -0.10])
  }),
  return_l: Object.freeze({
    ..._TP_MOVES.ground_2, id: 'return_l', stepSide: -1,
    windup: 0.114, cut: 0.152, hold: 0.125, recover: 0.17,
    lungeFwd: 4.4, trailPower: 1.04, stanceSpread: 0.92,
    pelvisDropWind: 0.116, pelvisDrop: 0.040, pelvisZWind: -0.018,
    pelvisWind: Object.freeze([0.10, 0.28, -0.06]),
    spineWind: Object.freeze([0.22, 0.34, -0.12]),
    uarmRWind: Object.freeze([-1.19, 0.62, -0.03]), farmRWind: -0.94,
    handRWind: Object.freeze([0.84, 0.22, -0.57]),
    uarmLWind: Object.freeze([0.24, -0.48, 0.95]),
    arcBow: Object.freeze([-0.14, 0.10])
  })
});

const _TP_GROUND_CHAIN = Object.freeze([_TP_MOVES.ground_1, _TP_MOVES.ground_2, _TP_MOVES.ground_3, _TP_MOVES.ground_4]);
const _TP_SPRINT_CHAIN = Object.freeze([_TP_MOVES.sprint_1, _TP_MOVES.sprint_2, _TP_MOVES.sprint_3]);
const _TP_SLIDE_CHAIN  = Object.freeze([_TP_MOVES.slide_1, _TP_MOVES.slide_2]);
const _TP_AIR_CHAIN    = Object.freeze([_TP_MOVES.air_1, _TP_MOVES.air_2, _TP_MOVES.air_3]);

function _quadThruApex(a, apex, b, t) {
  const c = 2.0 * apex - 0.5 * (a + b);
  const inv = 1.0 - t;
  return inv * inv * a + 2.0 * inv * t * c + t * t * b;
}

function _whipEase(u) {
  const s = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
  const inv = 1.0 - u;
  const snap = 1.0 - inv * inv * Math.sqrt(Math.max(0, inv)); // 1 - (1-u)^2.5
  return s + (snap - s) * 0.42;
}

const DEFAULT_TRAJECTORY_TUNING = Object.freeze({
  enabled: true,
  enableInertialization: true,  // C1 velocity-preserving per-bone inertialization (motion continues from live limb angles)
  inertializeDuration: 0.16,    // Target per-bone inertialization settle window (seconds: 0.05 snappy -> 0.32 weighty)
  motionBlendSpeed: 15.0,       // Fallback 1st-order blend rate when inertialization is disabled (rad/s)
  impulseWhipStrength: 0.85,    // Intensity of sudden motion impulse whip on dashes, launches & reversals
  impulseSpringFreq: 11.0,      // Critically-damped spring frequency for impulse whip (rad/s)
  airTrajectoryPitch: 0.85,     // 3D pitch alignment strength during air-slide, ascent & dive
  airLateralBank: 0.90,         // Aerial lateral drift bank roll & twist into sideways velocity
  airSlideSpeedThreshold: 24.0, // High horizontal speed (m/s) where jumps smoothly transition into Air-Slide pose
  airLeadLegExtension: 1.0,     // Leg split, sky-skate & psychic plate push-off kick amplitude
  airArmSweep: 0.95,            // Aerodynamic stabilizer wing arm sweep in air
  minSlideSpeed: 24.0,          // Minimum ground speed (m/s) tolerance required to enter ground slide pose
  groundSlideDrop: 0.44,        // Pelvis drop depth during ground power slide (m / SCALE)
  groundSlideLeanBack: 0.38,    // Pelvis backward recline angle during ground power slide (rad, ~22°)
  groundSlideYaw: 0.42,         // Sideways hip twist angle during ground power slide (rad, ~24°)
  groundSkidIntensity: 1.0,     // Hard brake & 180° reversal heel-dig skid intensity
  autoLandingSlide: true,       // Automatically flow into ground slide on high-speed horizontal landings
  enableFootPinning: true,      // True world-space foot pinning & sprint contact-strike IK
  stepDriveSurge: 1.0           // Visual pelvis push-off drive surge intensity synced to foot toe-off (0 - 1.8)
});

function _wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function _stepSpring(x, v, target, omega, h) {
  const w = Math.max(0.5, omega);
  const eh = Math.exp(-w * h);
  const c1 = (1.0 + w * h) * eh;
  const c2 = h * eh;
  const c3 = -(w * w * h) * eh;
  const c4 = (1.0 - w * h) * eh;
  const dx = x - target;
  _springOut.x = target + dx * c1 + v * c2;
  _springOut.v = dx * c3 + v * c4;
  return _springOut;
}
const _ZERO_FLINCH = Object.freeze({ x: 0, z: 0 });
const _SIDES_GROUND = Object.freeze([
  Object.freeze({ side: 'L', phaseOffset: 0, sideSign: 1, thigh: 'thighL', shin: 'shinL', foot: 'footL', uarm: 'uarmL', farm: 'farmL' }),
  Object.freeze({ side: 'R', phaseOffset: Math.PI, sideSign: -1, thigh: 'thighR', shin: 'shinR', foot: 'footR', uarm: 'uarmR', farm: 'farmR' })
]);
const _AIR_SIDES_HURDLE = Object.freeze([
  Object.freeze({ side: 'L', sideSign: 1, swapMatch: 0, thigh: 'thighL', shin: 'shinL', foot: 'footL', uarm: 'uarmL', farm: 'farmL' }),
  Object.freeze({ side: 'R', sideSign: -1, swapMatch: 1, thigh: 'thighR', shin: 'shinR', foot: 'footR', uarm: 'uarmR', farm: 'farmR' })
]);
const _AIR_SIDES_STANDING = Object.freeze([
  Object.freeze({ side: 'L', sideSign: 1, thigh: 'thighL', shin: 'shinL', foot: 'footL', uarm: 'uarmL', farm: 'farmL' }),
  Object.freeze({ side: 'R', sideSign: -1, thigh: 'thighR', shin: 'shinR', foot: 'footR', uarm: 'uarmR', farm: 'farmR' })
]);
const _scratchBlended = [0, 0, 0];

export class ProceduralAnimator {
  /**
   * @param {HumanoidSkeleton} skeleton
   * @param {Object} [options]
   */
  constructor(skeleton, options = {}) {
    this.skeleton = skeleton;
    this.guard = new SwordGuard();
    this.unarmed = new UnarmedPose();
    this.yumiStroke = this.scytheStroke = null;
    this.definitions = skeleton.definitions;
    this.defByName = skeleton.defByName;

    this.options = {
      walkSpeed: 2.2 * SCALE,
      sprintSpeed: 4.84 * SCALE,
      ...options
    };

    // Locomotion dynamics
    this.time = 0;
    this.theta = 0;           // Gait phase angle
    this.bobPhase = 0;        // Footstep impact cadence phase (MD Section 6)
    this.walkWeight = 0;
    this._walkRate = 0;
    this._sprintPosture = 0;
    this._sprintRate = 0;
    this._strideDirection = 1;
    this._strideRate = 0;
    this._strafeBlend = 0;
    this._strafeRate = 0;
    this._airRate = 0;
    this._chestCrouch = this._chestRate = 0;
    this._blendLegs = false;
    this._releaseLegs = this._releaseArm = false;
    this.airTime = 0;         // Smoothed 0 (ground) -> 1 (airborne)
    this.leadLegSwap = 0;     // Alternates 0 or 1 on jump launch

    // Player coordinator reference & HeadBobbing amplitude scaling (0.0 = 0%, 1.0 = 100%)
    this.player = options.player ?? null;
    this.headBobbing = options.headBobbing ?? undefined;
    this.currentBobFactor = 1.0;

    // Footstep audio trigger tracking (MD Section 6.4)
    this.onFootstep = options.onFootstep ?? null;
    this._hasPlantedFoot = false;
    this._stepIndex = 0;
    this._turnStepIndex = 0;
    this._pushOffPhaseIndex = 0;
    this._footIkDrivesFootsteps = false;
    this._footIkStrideSplit = 0.0;
    this._footIkStrideBlend = 0.0;
    this._footIkStanceSide = 0.0;
    // Visual Foot-Driven Push-Off Surge springs (Zero-GC: fired on toe-off by FootIK or FK fallback)
    this._strideSurgeZ = 0.0;
    this._strideSurgeVel = 0.0;
    this._strideSurgeLift = 0.0;
    this._strideSurgeLiftVel = 0.0;
    this._strideDrivePitch = 0.0;
    this._strideDrivePitchVel = 0.0;
    this.swordArmActive = true; // Kept for backwards compatibility
    this.previewSprintStance = false; // When true, forces preview sprint arm pose

    // Decoupled Gaze & Turn-in-Place smoothing
    this.smoothLookDeltaYaw = 0;
    this.smoothLookPitch = 0;

    // Body Kinetics tuning & tracking from CONTENT_PLAYER_MECHANICS_REFERENCE.md (Section 7)
    this.kinetics = {
      strafeBankStrength: 0.044,   // Banking roll when strafing left/right
      turnBankStrength: 0.062,     // Banking roll when turning camera rapidly
      accelPitchStrength: 0.066,   // Forward pitch hunch on accel / backward settle on brake
      strideNodStrength: 0.029,    // Head nodding coupled to footstep impact
      strideRollStrength: 0.017,   // Lateral head roll coupled to footstep sway
      strideImpulseStrength: 0.08  // Forward impulse surge on foot push-off
    };

    this.prevYaw = 0;
    this._hasPrevYaw = false;
    this.filteredYawRate = 0;
    this._kineticAnglesOut = { pitch: 0, roll: 0, yaw: 0 };
    this._guiFolders = [];
    this.accelPitch = 0;
    this.bankRoll = 0;
    this.strideNod = 0;
    this.strideRoll = 0;

    // Upper-body Combat / Sword Slash Gestures (Legacy / Remote fallback)
    this.isSlashing = false;
    this.slashType = 'horizontal';

    // --- Third-Person Procedural Tap-Attack Engine (Zero-GC) ---
    this.tpCombatTuning = { ...DEFAULT_TP_COMBAT_TUNING };
    this._loadTpCombatSettings();
    this._tpCombatControllers = [];
    this.tpAttackActive = false;
    this.tpIsCutting = false;
    this.pressing = false;
    this.pressWeight = this._pressDelay = 0;
    this.tpAttackPhase = 0; // 0: idle, 1: windup, 2: cut, 3: combo hold, 4: recover
    this.tpAttackProgress = 0.0;
    this.tpAttackPower = 1.0;
    this.tpAttackIsHeavy = false;
    this.tpAttackMoveId = '';
    this.tpAttackSeq = 0;
    this.tpAttackWeight = 0.0;
    this.tpComboStep = 0;
    this.tpSprintComboStep = 0;
    this.tpSlideComboStep = 0;
    this.tpAirComboStep = 0;
    this._tpSpinYaw = 0.0;
    this._tpFlipPitch = 0.0;
    this._tpSpinActive = false;
    this._tpPlungeHolding = false;
    this._tpPlungeHoldTime = 0.0;
    this._tpPlungeImpacted = false;
    this.onPlungeImpact = options.onPlungeImpact ?? null;
    this.tpWristEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    this.tpWristWeight = 0.0;
    this._tpMove = null;
    this._stepPush = this._stepPlant = this._stepTuck = this._stepSlip = 0;
    this._rollAxis = new THREE.Vector3();
    this._rollAngle = 0;
    this._tpTime = 0.0;
    this._tpWindupDur = 0.07;
    this._tpCutDur = 0.16;
    this._tpHoldDur = 0.22;
    this._tpRecoverDur = 0.20;
    this._tpComboResetTimer = 0.0;
    this._tpBuffered = false;
    this._tpOpening = false;
    this._tpBufferedPitch = 0.0;
    this._tpBufferedCallback = null;
    this._tpCutCallback = null;
    this._tpLastPhysics = null;
    this._tpEntryWeight = 0.0;
    this._tpEntryDrop = this._tpEntryReach = 0;
    this._tpPelvisDrop = 0.0;
    this._tpPelvisShiftZ = 0.0;
    this._tpStanceLead = 0;
    this._tpStanceSpread = 0.0;
    this._tpHasLegPose = false;
    this._tpSwayRoll = 0.0;
    this._tpSwayYaw = 0.0;
    this._tpSteerPitchBias = 0.0;
    this._tpSteerYawBias = 0.0;
    this._tpSteerArcJitter = 0.0;
    this._tpSteerWristJitter = 0.0;
    this._tpIsFirstPersonStrike = false;
    this._tpBufferedSteer = {
      active: false, swayX: 0.0, swayY: 0.0, swayInfluence: 1.0, angleJitterDeg: 18.0, isFirstPerson: false
    };
    this._combatHeadAnglesOut = { pitch: 0.0, yaw: 0.0, roll: 0.0, weight: 0.0 };
    this._tpEntryUarmR = [0, 0, 0];
    this._tpEntryFarmR = 0;
    this._tpEntryUarmL = [0, 0, 0];
    this._tpEntryFarmL = 0;
    this._tpEntryHandR = [0, 0, 0];
    this._tpEntryPelvis = [0, 0, 0];
    this._tpEntrySpine = [0, 0, 0];
    this._tpEntryLegL = [0, 0, 0, 0];
    this._tpEntryLegR = [0, 0, 0, 0];
    this._tpEvalUarmR = [0, 0, 0];
    this._tpEvalFarmR = 0;
    this._tpEvalUarmL = [0, 0, 0];
    this._tpEvalFarmL = 0;
    this._tpEvalHandR = [0, 0, 0];
    this._tpEvalPelvis = [0, 0, 0];
    this._tpEvalSpine = [0, 0, 0];
    this._tpEvalHead = [0, 0, 0];
    this._tpEvalLegL = [0, 0, 0, 0];
    this._tpEvalLegR = [0, 0, 0, 0];
    this._tpCutMeta = {
      id: '', category: 'ground', isHeavy: false, stepSide: 0,
      swooshSpeed: 1.5, swooshPan: 0.0, lungeFwd: 0.0, sprintBurst: 0.0, airLift: 0.0,
      trailPower: 1.0, comboStep: 0, slideVaultPop: false, airRush: false,
      plungeHold: false, spinDir: 0, scrapeSparks: false, skidSpinDust: false
    };
    this.slashTime = 0;
    this.slashDuration = 0.28;
    this.manualAimPitch = 0;
    this.manualAimYaw = 0;
    this.manualAimActive = false;
    this._aimWeight = 0;
    this._aimRate = 0;
    this.dynamics = new BodyDynamics(skeleton);
    this._bladeLoad = 0;
    this._bladeSide = 0;
    this._bladeLift = 0;

    // Sprint & Running Locomotion Tuning Parameters (User Tuned Defaults)
    this.sprintTuning = {
      // Legs & Knees
      baseKneeBend: 0.85,      // Base knee flexion at full sprint (rad)
      swingFlex: 2.2,          // High-knee forward swing drive peak (rad)
      heelTuck: 0.55,          // Rear heel recovery tuck (rad)
      stanceFlex: 1.0,         // Mid-stance weight-bearing knee cushion (rad)
      fwdThighLift: 0.6,       // Extra forward/upward swing thigh lift (rad)
      strideAmp: 1.26,         // Stride bounding angular amplitude (rad)
      
      // Pelvis & Torso Posture
      pelvisRunTilt: 0.35,     // Anterior pelvis tilt at full sprint (rad)
      spineLean: 0.82,         // Deep spine forward lean at full sprint (rad)
      athleticRunDrop: 0.11,   // Center of gravity drop (meters / SCALE)
      flightLift: 0.18,        // Parabolic bounding aerial suspension (meters / SCALE)
      headStabilize: 1.2,      // Cervical counter-rotation to lock gaze on horizon
      
      // Arms
      armPitch: 0.38,          // Upper arm pitch angle (rad)
      armAbduction: 0.56,      // Upper arm distance from ribs (rad)
      elbowFlex: 0.0           // Forearm acute tuck angle (rad)
    };

    // Forward Walk Kinematics Tuning (tall, poised athletic samurai posture)
    this.walkForwardTuning = {
      strideAmp: 0.90,         // Forward walk stride pitch amplitude (rad)
      kneeFlex: 0.65,          // Forward swing knee flexion (rad)
      heelTuck: 0.35,          // Forward swing heel lift height (rad)
      stanceFlex: 0.40,        // Mid-stance knee cushion (rad)
      thighSwing: 0.35,        // Thigh forward/backward pitch excursion (rad)
      spineLean: 0.036,        // Tall, confident upright chest (~2.1°, total ~3.7° with pelvis)
      pelvisTilt: 0.028,       // Neutral athletic pelvis tilt (~1.6°)
      pelvisBob: 0.010,        // Vertical footstep compression (meters / SCALE)
      armSwing: 0.32,          // Calm, natural relaxed arm counter-swing (~18°)
      armAbduction: 0.072,     // Relaxed natural arms near sides (~4.1°, zero A-pose stiffness)
      elbowFlex: 0.22          // Natural relaxed elbow carry (~12.6°, bends softly on forward swing)
    };

    // Combat Strafe & Sidestep Guard Tuning
    this.strafeTuning = {
      strideWidth: 0.40,       // Coronal lateral stepping stride amplitude (rad)
      stanceRoll: 0.26,        // Lateral thigh roll angle (rad)
      kneeLift: 0.50,          // High-clearance lateral knee lift (rad)
      crouchDrop: 0.20,        // Lowered athletic combat stance depth (meters / SCALE)
      pelvisYaw: 0.135,        // Pelvis angle into direction of sidestep (rad)
      leadArmPitch: 0.26,      // Lead ready guard arm pitch (rad)
      leadArmRoll: 0.42,       // Lead guard abduction outward (rad)
      leadElbowFlex: 0.85,     // Lead forearm high guard flex (rad)
      trailArmPitch: -0.15,    // Counter-balance trailing arm pitch (rad)
      trailArmRoll: 0.20,      // Trailing arm closeness to flank (rad)
      trailElbowFlex: 0.55     // Trailing forearm ready flex (rad)
    };

    // Backward Walk / Tactical Retreat Tuning
    this.walkBackwardTuning = {
      strideAmp: 0.20,         // Backward step pitch amplitude (rad)
      kneeFlex: 0.90,          // Backward swing knee flexion (rad)
      toeReach: 0.60,          // Backward reaching plantarflexion toe trajectory (rad)
      stanceFlex: 0.40,        // Front-foot push cushion (rad)
      spineLean: -0.10,        // Defensive torso lean / hunch (rad)
      armSwing: 0.19,          // Low defensive arm counter-swing (rad)
      elbowFlex: 0.42          // Ready guard elbow bend (rad)
    };

    // Separated Airborne Jumps Tuning (Sprint Hurdle vs Walk Hop vs Standing Tuck)
    this.jumpTuning = {
      // Sprint Leap (Shinobi Hurdle)
      sprintSpineLean: 0.75,   // Forward spear lean maintained in flight (rad)
      sprintLeadThigh: 1.50,   // Hurdle lead knee punch elevation (rad)
      sprintTrailThigh: 0.0,   // Trailing leg rear extension (rad)
      sprintLeadKnee: 2.00,    // Forward knee fold tuck (rad)
      sprintTrailKnee: 0.80,   // Trailing leg straightening for reach (rad)
      sprintArmPitch: 0.85,    // Flank wing arms swept backward (rad)
      sprintArmRoll: 0.75,     // Wing abduction flare (rad)

      // Walk Jump
      walkSpineLean: 0.26,     // Balanced forward lean (rad)
      walkLeadThigh: 0.20,     // Moderate hurdle step (rad)
      walkTrailThigh: -0.34,   // Moderate trail extension (rad)
      walkKneeFlex: 0.75,      // Knee tuck (rad)
      walkArmRaise: 0.0,       // Outward balance arm raise (rad)

      // Standing Jump
      standingDualKnee: 1.32,  // Knee flexion at the apex (rad)
      standingSpineLean: -0.07,// Vertical spine lock (rad)
      standingArmHeave: -0.79, // Dual arm upward heave for momentum (rad)

      // Pre-Jump Spring Compression (0ms default for instant jump takeoff)
      jumpWindupTime: 0.0,     // Ground wind-up duration before takeoff (s)
      jumpCompressDrop: 0.080, // Pelvis drop depth during countermovement squat (m)
      jumpKneeSquat: 0.45,     // Knee bend angle during wind-up (rad)
      jumpArmWindup: 0.35      // Arm wind-up swing angle (rad)
    };

    // Sudden Motion Trajectory, Ground Slide & Air-Slide Pose Tuning
    this.trajectoryTuning = { ...DEFAULT_TRAJECTORY_TUNING };
    this._loadTrajectorySettings();
    this._trajectoryControllers = [];

    // Sudden Motion Impulse Spring & Trajectory State (Zero-GC)
    this._prevWorldVel = new THREE.Vector3();
    this._hasPrevVel = false;
    this._lastImpulseAge = 10.0;
    this._impFwd = 0.0;
    this._impFwdVel = 0.0;
    this._impLat = 0.0;
    this._impLatVel = 0.0;
    this._impUp = 0.0;
    this._impUpVel = 0.0;
    this._impKickWeight = 0.0;
    this._smoothTrajPitch = 0.0;
    this._smoothTrajSlip = 0.0;
    this._smoothAirFwdSign = 1.0;

    // Public dynamic pose blend weights & diagnostics (consumed by FootIK & test suites)
    this.slidePoseWeight = 0.0;
    this.powerSlideWeight = 0.0;
    this.skidBrakeWeight = 0.0;
    this.airSlideWeight = 0.0;
    this.currentTrajPitch = 0.0;
    this.currentTrajBank = 0.0;
    this.activeSlideSide = 1; // Locked slide leg side (+1 = Left lead, -1 = Right lead) to prevent mid-slide flipping
    this._smoothSlopePitch = 0.0;
    this._smoothSlopeRoll = 0.0;

    // Universal Per-Bone C1 Inertialization Engine (Zero-GC: motion always starts from live bone angles & velocities)
    this._smoothedPose = {};
    this._smoothedPelvisPos = new THREE.Vector3();
    this._pelvisPosVel = new THREE.Vector3();
    this._hasSmoothedPose = false;
    this._transitionBlendTimer = 0.0;
    this._prevGroundedForBlend = true;
    this._prevSlidingForBlend = false;
    this._prevLeadLegForBlend = 0;
    this._prevActionTypeForBlend = '';
    this._wasGettingUp = false;
    this._inertializePending = false;
    this._inertializeOmega = 0.0;
    this._prevFootIkWeight = 0.0;
    this._prevArmIkWeight = 0.0;
    this._boneSlots = [];

    // Takeoff state tracking for separated jumps
    this._takeoffState = 'standing'; // 'sprint' | 'walk' | 'standing' | 'fall'
    this._wasGrounded = true;

    // Filtered velocity components in local character frame
    this.localForwardSpeed = 0;
    this.localLateralSpeed = 0;
    this.dirForward = 1.0;
    this.dirLateral = 0.0;
    this.smoothPelvisSafetyLift = 0.0;

    // 3P High-Speed Sprint Directional Carving & Centripetal Cornering Bank (Zero-GC)
    this._sprintHeadingOffset = 0.0;
    this._sprintHeadingVel = 0.0;
    this._sprintCarveRoll = 0.0;
    this._sprintCarveTurnRate = 0.0;

    // Weighted Hierarchical Body Rotation Chain: Head -> Shoulders -> Hips + Pivot Weight (Zero-GC)
    this._smoothTurnLead = 0.0;
    this._smoothYawVel = 0.0;
    this._turnPelvisLag = 0.0;
    this._turnSpineLocal = 0.0;
    this._turnHeadLocal = 0.0;
    this._turnBankRoll = 0.0;
    this._turnPelvisDrop = 0.0;

    // Height-Proportional Landing Impact Absorption Spring (Zero-GC)
    this.landImpactPose = 0.0;
    this._landImpactVel = 0.0;
    this._landImpactPeak = 0.0;
    this._lastLandImpactAge = 10.0;

    // Discrete Coordinated Action Pose Layer (Wall-Kick, AirBorne Kick, Launch Uncoil, Teleport Arrival, Clash Recoil, Weapon Swap, Hard-Stop Plant, 180° Pivot Whip)
    this.actionPoseType = '';
    this.actionPoseTimer = 0.0;
    this.actionPoseDuration = 0.25;
    this.actionPoseIntensity = 1.0;
    this.actionPoseSide = 1;
    this.actionPosePitch = 0.0;
    this.actionPoseLateral = 0.0;
    this.actionPoseWeight = 0.0;
    this._actionEntryTime = 0.052;
    this.actionPoseSeq = 0;
    this._actionPelvisDrop = 0.0;
    this._actionPelvisShiftZ = 0.0;
    this._actionPelvisShiftX = 0.0;
    this._actionOwnsWrist = false;
    this._airBraceBlend = 0.0;
    this._phasesAdvancedThisTick = false;

    // Zanshin Posture Prototype: continuous physical balance-wobble & Mushin poise scalars (Zero-GC)
    this.postureStrainNorm = 0.0;
    this.postureWobble = 0.0;
    this.postureWobbleRoll = 0.0;
    this.postureWobblePitch = 0.0;
    this.postureWobbleJolt = 0.0;
    this.postureCalmBlend = 0.0;
    this.postureBalanceX = 0.0;
    this.postureBalanceZ = 0.0;

    // Pose angle tables (Float64Array(3) in radians [x, y, z] for zero-GC unboxed float storage)
    this.groundPose = {};
    this.airPose = {};
    this.slidePose = {};
    this.airSlidePose = {};
    for (const def of this.definitions) {
      const name = def.name;
      const gArr = new Float64Array(3);
      const aArr = new Float64Array(3);
      const sArr = new Float64Array(3);
      const asArr = new Float64Array(3);
      const liveArr = new Float64Array(3);
      this.groundPose[name] = gArr;
      this.airPose[name] = aArr;
      this.slidePose[name] = sArr;
      this.airSlidePose[name] = asArr;
      this._smoothedPose[name] = liveArr;

      // Per-limb anatomical inertia scaling (weightier torso core, crisp athletic limbs)
      const isCore = (name === 'pelvis' || name === 'spine');
      const isHead = (name === 'head' || name === 'neck');
      const isLeg = (name === 'thighL' || name === 'thighR' || name === 'shinL' || name === 'shinR' || name === 'footL' || name === 'footR');
      const isRightArm = (name === 'uarmR' || name === 'farmR' || name === 'handR');
      const isArm = isRightArm || (name === 'uarmL' || name === 'farmL' || name === 'handL');
      const stiffScale = isCore ? 0.84 : (isHead ? 1.05 : (isLeg ? 1.12 : (isArm ? 1.20 : 1.0)));

      this._boneSlots.push({
        name,
        def,
        bone: skeleton.getBone(name),
        gAngles: gArr,
        aAngles: aArr,
        prevTarget: new Float64Array(3),
        liveAngle: liveArr,
        atContact: [0, 0, 0],
        windStart: isArm || isCore || isHead ? new Float64Array(3) : null,
        windVelocity: isArm || isCore || isHead ? new Float64Array(3) : null,
        liveVel: new Float64Array(3),
        offset: new Float64Array(3),
        offsetVel: new Float64Array(3),
        activeOmega: 0.0,
        stiffScale,
        isCore,
        isLeg,
        isRightArm,
        isArm
      });
    }

    // Recovery controller
    this.getUp = new GetUpController(skeleton);
  }

  /**
   * Loads saved Trajectory & Slide Pose preferences from localStorage (browser only).
   * @private
   */
  _loadTrajectorySettings() {
    try {
      const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
      if (!storage) return;
      const raw = storage.getItem(STORAGE_KEY_TRAJECTORY_POSE);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const key in DEFAULT_TRAJECTORY_TUNING) {
        if (Object.prototype.hasOwnProperty.call(parsed, key)) {
          const defVal = DEFAULT_TRAJECTORY_TUNING[key];
          const val = parsed[key];
          if (typeof defVal === 'boolean' && typeof val === 'boolean') {
            this.trajectoryTuning[key] = val;
          } else if (typeof defVal === 'number' && typeof val === 'number' && Number.isFinite(val)) {
            this.trajectoryTuning[key] = val;
          }
        }
      }
    } catch (_) {}
  }

  /**
   * Persists current Trajectory & Slide Pose tuning to localStorage (browser only).
   * @private
   */
  _saveTrajectorySettings() {
    try {
      const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
      if (!storage) return;
      storage.setItem(STORAGE_KEY_TRAJECTORY_POSE, JSON.stringify(this.trajectoryTuning));
    } catch (_) {}
  }

  /**
   * Restores all Trajectory & Slide Pose tuning parameters to defaults.
   */
  resetTrajectoryDefaults() {
    Object.assign(this.trajectoryTuning, DEFAULT_TRAJECTORY_TUNING);
    this._saveTrajectorySettings();
    for (let i = 0; i < this._trajectoryControllers.length; i++) {
      this._trajectoryControllers[i].updateDisplay();
    }
  }

  _loadTpCombatSettings() {
    try {
      const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
      if (!storage) return;
      const raw = storage.getItem(STORAGE_KEY_TP_COMBAT);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const key in DEFAULT_TP_COMBAT_TUNING) {
        if (Object.prototype.hasOwnProperty.call(parsed, key)) {
          const val = parsed[key];
          if (typeof val === 'number' && Number.isFinite(val)) {
            this.tpCombatTuning[key] = val;
          }
        }
      }
    } catch (_) {}
  }

  _saveTpCombatSettings() {
    try {
      const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
      if (!storage) return;
      storage.setItem(STORAGE_KEY_TP_COMBAT, JSON.stringify(this.tpCombatTuning));
    } catch (_) {}
  }

  resetTpCombatDefaults() {
    Object.assign(this.tpCombatTuning, DEFAULT_TP_COMBAT_TUNING);
    this._saveTpCombatSettings();
    for (let i = 0; i < this._tpCombatControllers.length; i++) {
      this._tpCombatControllers[i].updateDisplay();
    }
  }


  /**
   * Helper to set Euler angles for a bone in a pose table.
   * @private
   */
  _setPoseAngle(poseTable, boneName, x = 0, y = 0, z = 0) {
    const a = poseTable[boneName];
    if (a) {
      a[0] = x;
      a[1] = y;
      a[2] = z;
    }
  }

  /**
   * Advances animation-driven discrete action phases & AnimNotifies (3P cut phase transitions,
   * combat lunge notifies, and discrete action pose envelopes).
   * Advance before physics for same-frame cut lunges and lifts. Only a fresh
   * opening waits for the first movement result before it enters windup.
   * Standalone callers of update() without PlayerBody invoke this automatically.
   * @param {number} dt
   * @param {Object} physics
   */
  advanceActionPhases(dt, physics) {
    this._tpOpening = false;
    this._tpLastPhysics = physics || this._tpLastPhysics;
    if (this.isSlashing) {
      this.slashTime += dt;
      if (this.slashTime >= this.slashDuration) {
        this.isSlashing = false;
      }
    }
    this._updateThirdPersonAttack(dt, physics);
    this._updateActionPose(dt, physics);
    this.guard.update(dt, this, physics);
    this._phasesAdvancedThisTick = true;
  }

  /**
   * Triggers a dedicated procedural action pose synchronized with a gameplay ability or contact event.
   * Zero-GC: mutates pre-allocated scalar state only.
   *
   * @param {'airborne_kick'|'wall_kick'|'launch_stance'|'launch_leap'|'teleport_blink'|'clash_recoil'|'weapon_swap'|'hard_stop'|'pivot_whip'|'ground_grip'|'break_fall_roll'|'sidestep'|'dodge_roll'} type
   * @param {number} [intensity=1.0]
   * @param {number} [side=1] +1 = Right-side emphasis, -1 = Left-side emphasis
   */
  triggerActionPose(type, intensity = 1.0, side = 1, pitchHint = 0.0, lateralHint = 0.0) {
    if (!type) return;
    let dur = 0.25;
    if (type === 'airborne_kick') dur = 0.28;
    else if (type === 'wall_kick') dur = 0.28;
    else if (type === 'launch_stance') dur = 0.18;
    else if (type === 'launch_leap') dur = 0.38;
    else if (type === 'teleport_blink') dur = 0.24;
    else if (type === 'clash_recoil') {
      dur = 0.24;
      if (this._tpLastPhysics?.grounded !== false) this.guard.catchBlade(this);
    }
    else if (type === 'weapon_swap') dur = 0.22;
    else if (type === 'hard_stop') dur = 0.56;
    else if (type === 'pivot_whip') dur = 0.38;
    else if (type === 'ground_grip') dur = 0.56;
    else if (type === 'break_fall_roll') dur = 0.58;
    else if (type === 'sidestep') dur = STEP_TIME;
    else if (type === 'dodge_roll') dur = ROLL_TIME;
    else if (type === 'posture_stumble') dur = 0.88;

    this.actionPoseType = type;
    this.actionPoseTimer = 0.0;
    this.actionPoseDuration = dur;
    this.actionPoseIntensity = clamp(intensity, 0.35, 1.6);
    this.actionPoseSide = side >= 0 ? 1 : -1;
    this.actionPosePitch = clamp(Number(pitchHint) || 0.0, -1.0, 1.0);
    this.actionPoseLateral = clamp(Number(lateralHint) || 0.0, -1.0, 1.0);
    // Start immediately visible on Frame N so motion coincides 1:1 with VFX/SFX/impulse
    const isStrongEntry = _isGroundMotionPose(type) || type === 'posture_stumble';
    const initFloor = (type === 'launch_stance' || type === 'ground_grip') ? 0.86 : (isStrongEntry ? 0.72 : 0.60);
    this.actionPoseWeight = clamp(initFloor * this.actionPoseIntensity, 0.0, 1.25);
    this.actionPoseSeq = ((this.actionPoseSeq + 1) & 0xffff) || 1;
    if (isEvading(type)) globalThis.window?.audioManager?.playDodge?.(type === 'dodge_roll', this.skeleton.bones.pelvis);
    this._transitionBlendTimer = Math.max(this._transitionBlendTimer, isStrongEntry ? 0.20 : 0.14);
    // The action and its gameplay notifies start on this tick. Carry the
    // rendered limb velocities into the new pose, with less give on impact.
    const impact = type === 'clash_recoil' || type === 'ground_grip' || type === 'break_fall_roll' || type === 'launch_stance';
    const quick = isEvading(type) || type === 'airborne_kick' || type === 'wall_kick' || type === 'launch_leap';
    this._actionEntryTime = impact ? 0.024 : quick ? 0.036 : 0.052;
    this.requestInertialize(impact ? 0.060 : quick ? 0.074 : 0.095);
  }

  /**
   * Requests a full-body C1 inertialization blend starting from every bone's current live angle & velocity.
   * Zero-GC: mutates pre-allocated scalar state only.
   *
   * @param {number|null} [durationSec=null] - Desired settle window (seconds); defaults to trajectoryTuning.inertializeDuration
   * @param {number} [omegaMult=1.0] - Stiffness multiplier (>1 for snappy martial bursts)
   */
  requestInertialize(durationSec = null, omegaMult = 1.0) {
    this._inertializePending = true;
    const baseDur = clamp(this.trajectoryTuning?.inertializeDuration ?? 0.16, 0.04, 0.45);
    const dur = (typeof durationSec === 'number' && durationSec > 0) ? clamp(durationSec, 0.04, 0.45) : baseDur;
    const reqOmega = (3.8 / dur) * clamp(omegaMult, 0.4, 3.0);
    this._inertializeOmega = this._inertializeOmega > 0
      ? Math.max(this._inertializeOmega, reqOmega)
      : reqOmega;
  }

  /**
   * Captures the true on-screen post-IK bone transforms after FootIK & SwordArmIK execute,
   * so when IK releases control back to FK (e.g. slide -> sprint, walk -> jump, 1P -> 3P),
   * inertialization starts seamlessly from the exact rendered limb angles instead of stale pre-IK FK poses.
   * Zero-GC: reuses pre-allocated Float64Array buffers and module-level _postIkEuler.
   *
   * @param {number} [footIkWeight=0] - Active FootIK weight [0..1]
   * @param {number} [armIkWeight=0] - Active SwordArmIK weight [0..1]
   */
  capturePostIKState(footIkWeight = 0, armIkWeight = 0) {
    if (!this._hasSmoothedPose) return;
    const slots = this._boneSlots;
    const captureLegs = footIkWeight > 0.02;
    const captureArm = armIkWeight > 0.02;

    if (captureLegs || captureArm) {
      for (let i = 0, len = slots.length; i < len; i++) {
        const slot = slots[i];
        const bone = slot.bone;
        if (!bone) continue;
        if ((captureLegs && slot.isLeg) || (captureArm && slot.isRightArm)) {
          if (bone.rotation.order === 'XYZ') {
            slot.liveAngle[0] = bone.rotation.x;
            slot.liveAngle[1] = bone.rotation.y;
            slot.liveAngle[2] = bone.rotation.z;
          } else {
            _postIkEuler.setFromQuaternion(bone.quaternion, 'XYZ');
            slot.liveAngle[0] = _postIkEuler.x;
            slot.liveAngle[1] = _postIkEuler.y;
            slot.liveAngle[2] = _postIkEuler.z;
          }
        }
      }
      if (captureLegs && !this.getUp.active) {
        const pelvisBone = this.skeleton.getBone('pelvis');
        if (pelvisBone) {
          this._smoothedPelvisPos.x = pelvisBone.position.x;
          this._smoothedPelvisPos.y = pelvisBone.position.y;
        }
      }
    }

    // Seed only the limb whose IK released. A foot lift should not restart
    // a drag, and an arm release should not break the running cadence.
    const inBurstPose = Boolean(this.actionPoseType && this.actionPoseTimer < 0.10);
    const footReleased = (this._prevFootIkWeight > 0.15 && footIkWeight <= 0.15);
    const armReleased = (this._prevArmIkWeight > 0.12 && armIkWeight <= 0.12);
    if (!inBurstPose) {
      this._releaseLegs ||= footReleased;
      this._releaseArm ||= armReleased;
    }

    this._prevFootIkWeight = footIkWeight;
    this._prevArmIkWeight = armIkWeight;
  }

  /**
   * Fires a zero-GC visual push-off surge impulse synced to stance toe-off (called by FootIK
   * on exact world-pinned push-off release, or internally on FK gait push-off crossings for remote puppets).
   *
   * @param {number} [strength=1.0] - Normalized stride drive energy (0.25 - 1.35)
   * @param {boolean} [isSprint=false] - True for explosive bounding sprint push-off
   * @param {number} [sideSign=1] - +1 Left foot, -1 Right foot
   */
  triggerPushOffSurge(strength = 1.0, isSprint = false, sideSign = 1) {
    const surgeGain = clamp(this.trajectoryTuning?.stepDriveSurge ?? 1.0, 0.0, 2.0) * (this.currentBobFactor ?? 1.0);
    if (surgeGain <= 0.001) return;
    const s = clamp(Number(strength) || 0.5, 0.15, 1.35) * surgeGain;
    // Critically-damped impulse peaks at v0 / (e * omega):
    // Walk (~0.009*SCALE subtle natural drive), Sprint (~0.036*SCALE athletic bounding propulsion)
    this._strideSurgeVel = clamp(this._strideSurgeVel + (isSprint ? 1.28 : 0.48) * SCALE * s, -4.5 * SCALE, 5.5 * SCALE);
    this._strideSurgeLiftVel = clamp(this._strideSurgeLiftVel + (isSprint ? 0.68 : 0.10) * SCALE * s, -3.0 * SCALE, 4.0 * SCALE);
    this._strideDrivePitchVel = clamp(this._strideDrivePitchVel + (isSprint ? 0.52 : 0.14) * s, -4.0, 4.0);
  }

  _clearActionPose() {
    this.actionPoseType = '';
    this.actionPoseTimer = 0;
    this.actionPoseWeight = 0;
    this._actionPelvisDrop = 0;
    this._actionPelvisShiftZ = 0;
    this._actionPelvisShiftX = 0;
    if (this._actionOwnsWrist && !this.tpAttackActive) {
      this.tpWristWeight = 0;
      this.tpWristEuler.set(0, 0, 0, 'YXZ');
      this._actionOwnsWrist = false;
    }
  }

  /**
   * Advances the active discrete action pose envelope (Zero-GC).
   * @private
   */
  _updateActionPose(dt, physics = null) {
    const type = this.actionPoseType;
    if (!type) {
      this._clearActionPose();
      return;
    }
    const h = Math.min(0.05, Math.max(0, dt));
    const holdingGroundGrip = Boolean(type === 'ground_grip' && physics && physics.isGroundGripping && !this.tpAttackActive);
    const gripHoldTime = this.actionPoseDuration * 0.36;
    if (holdingGroundGrip && this.actionPoseTimer >= gripHoldTime) {
      // Hold stylish 3-Point Palm-Slam Ground-Grip smoothly while C/Ctrl remains pressed!
      this.actionPoseTimer = gripHoldTime;
    } else {
      this.actionPoseTimer += h;
    }
    if (this.actionPoseTimer >= this.actionPoseDuration) {
      this._clearActionPose();
      return;
    }

    const u = clamp(this.actionPoseTimer / Math.max(0.01, this.actionPoseDuration), 0.0, 1.0);
    const isStanceHold = (type === 'launch_stance' || type === 'ground_grip');
    const isGroundMotionPose = _isGroundMotionPose(type);
    const inStart = isStanceHold ? 0.86 : (isGroundMotionPose ? 0.72 : 0.60);
    const attackIn = u < 0.12 ? lerp(inStart, 1.0, u / 0.12) : 1.0;
    let fadeOut = 1.0;
    const holdEnd = type === 'sidestep' ? 0.58 : type === 'dodge_roll' ? 0.72
      : (type === 'launch_stance') ? 0.72
      : (type === 'break_fall_roll' ? 0.78
      : (type === 'posture_stumble' ? 0.68
      : (type === 'ground_grip' ? 0.54
      : (type === 'pivot_whip' ? 0.56
      : (type === 'hard_stop' ? 0.54 : 0.32)))));
    if (u > holdEnd) {
      const f = clamp((u - holdEnd) / Math.max(0.05, 1.0 - holdEnd), 0.0, 1.0);
      fadeOut = 1.0 - (f * f * (3.0 - 2.0 * f));
    }
    this.actionPoseWeight = clamp(attackIn * fadeOut * this.actionPoseIntensity, 0.0, 1.25);

    // Pelvis translation and the wrist socket bypass the per-bone spring.
    const wClamped = clamp(this.actionPoseWeight, 0.0, 1.0) *
      smoothstep(0, this._actionEntryTime, this.actionPoseTimer);
    const s = this.actionPoseSide;
    this._actionPelvisShiftZ = 0.0;
    this._actionPelvisShiftX = 0.0;

    if (isEvading(type)) {
      // Compress, drive past the supporting foot and absorb the catch on the other leg.
      const roll = type === 'dodge_roll';
      const push = 1 - smoothstep(0.14, 0.49, u);
      const plant = smoothstep(0.35, 0.57, u) * (1 - smoothstep(0.62, 1, u));
      // Slip the head and lead shoulder off the line first. The hips
      // follow through the push, then the rear foot brakes the retreat.
      const retreat = roll ? 0 : Math.max(0, -this.actionPosePitch);
      const slip = Math.min(1, 2 * retreat * Math.abs(this.actionPoseLateral));
      this._stepSlip = slip * (1 - smoothstep(.13, .44, u));
      this._stepPush = push;
      this._stepPlant = plant;
      this._stepTuck = roll ? smoothstep(0, .21, u) * (1 - smoothstep(.48, .79, u)) : 0;
      this._actionPelvisDrop = (roll ? 0.36 - this._stepTuck * 0.12 :
        0.10 + 0.15 * push + 0.16 * plant + .055 * this._stepSlip) * SCALE * wClamped;
      const drift = (roll ? 0.04 : 0.137 * push - 0.066 * plant) * SCALE * wClamped;
      this._actionPelvisShiftX = -this.actionPoseLateral * drift;
      this._actionPelvisShiftZ = this.actionPosePitch * drift;
      if (!this.tpAttackActive) {
        this.tpWristEuler.set(0.36 + 0.26 * push, -0.44, -0.70, 'YXZ');
        this.tpWristWeight = wClamped;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'launch_stance') {
      // Deep Olympic starting-block crouch drop right before explosive spring launch
      this._actionPelvisDrop = 0.34 * SCALE * wClamped;
    } else if (type === 'hard_stop') {
      // Beat 1 (u: 0..0.56): deep Akira/Sekiro carving heel-dig drop + rearward sit (front-loaded snap!)
      // Beat 2 (u: 0.28..0.78): forward mass-inertia snap-catch before rising cleanly to poised stance
      const digT = clamp(u / 0.56, 0.0, 1.0);
      const digEnv = digT > 0.0001 ? Math.sin(Math.pow(digT, 0.55) * Math.PI) : 0.48;
      const catchWave = Math.sin(clamp((u - 0.28) / 0.48, 0.0, 1.0) * Math.PI);
      this._actionPelvisDrop = (0.32 * digEnv + 0.09 * catchWave) * SCALE * wClamped;
      this._actionPelvisShiftZ = (-0.075 * digEnv + 0.056 * catchWave) * SCALE * wClamped;
      this._actionPelvisShiftX = -s * 0.052 * SCALE * digEnv * wClamped;
      if (!this.tpAttackActive) {
        const bladeSweep = clamp(digEnv * 0.96 + catchWave * 0.32, 0.0, 1.0);
        this.tpWristEuler.set(0.68 * bladeSweep, -0.34 * bladeSweep, -0.58 * bladeSweep, 'YXZ');
        this.tpWristWeight = wClamped * bladeSweep * 0.94;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'pivot_whip') {
      // Beat 1 (u: 0..0.46): deep lateral coil over planted pivot boot (front-loaded snap!)
      // Beat 2 (u: 0.28..0.84): explosive hip-unload forward drive into the reversed sprint!
      const coilT = clamp(u / 0.46, 0.0, 1.0);
      const coilEnv = coilT > 0.0001 ? Math.sin(Math.pow(coilT, 0.60) * Math.PI) : 0.45;
      const driveEnv = Math.sin(clamp((u - 0.28) / 0.56, 0.0, 1.0) * Math.PI);
      this._actionPelvisDrop = (0.24 * coilEnv + 0.08 * driveEnv) * SCALE * wClamped;
      this._actionPelvisShiftZ = (-0.046 * coilEnv + 0.074 * driveEnv) * SCALE * wClamped;
      this._actionPelvisShiftX = -s * 0.056 * SCALE * coilEnv * wClamped;
      if (!this.tpAttackActive) {
        const whipSweep = clamp(coilEnv * 0.70 + driveEnv * 0.95, 0.0, 1.0);
        this.tpWristEuler.set(0.68 * whipSweep, 0.34 * s * whipSweep, -0.56 * whipSweep, 'YXZ');
        this.tpWristWeight = wClamped * whipSweep * 0.90;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'ground_grip') {
      // Iconic 3-Point Palm-Slam Ground-Grip: deep earth-hugging drop (0.38*SCALE) + flat wing katana wrist
      const impactPulse = Math.sin(clamp(u / 0.38, 0.0, 1.0) * Math.PI * 0.5);
      const breathPulse = holdingGroundGrip ? Math.sin(this.time * 3.2) * 0.014 : 0.0;
      this._actionPelvisDrop = (0.38 * impactPulse + breathPulse) * SCALE * wClamped;
      this._actionPelvisShiftZ = 0.042 * impactPulse * SCALE * wClamped;
      this._actionPelvisShiftX = s * 0.032 * impactPulse * SCALE * wClamped;
      if (!this.tpAttackActive) {
        this.tpWristEuler.set(0.74 * impactPulse, -0.32 * impactPulse, -0.62 * impactPulse, 'YXZ');
        this.tpWristWeight = wClamped * impactPulse * 0.95;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'break_fall_roll') {
      // Shinobi 360° Break-Fall Shoulder Roll: hips drop low near earth during the roll apex then spring up!
      const rollEnv = Math.sin(clamp(u / 0.82, 0.0, 1.0) * Math.PI);
      this._actionPelvisDrop = 0.42 * rollEnv * SCALE * wClamped;
      this._actionPelvisShiftZ = 0.065 * rollEnv * SCALE * wClamped;
      if (!this.tpAttackActive) {
        this.tpWristEuler.set(0.45 * rollEnv, -0.25 * rollEnv, -0.35 * rollEnv, 'YXZ');
        this.tpWristWeight = wClamped * rollEnv * 0.85;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'posture_stumble') {
      // Physical Stumble / Near-Trip Catch (Kuzushi!): knees buckle & hips lurch forward/sideways then catch balance
      const tripEnv = Math.sin(clamp(u / 0.62, 0.0, 1.0) * Math.PI);
      const catchWave = Math.sin(clamp((u - 0.30) / 0.58, 0.0, 1.0) * Math.PI);
      this._actionPelvisDrop = (0.28 * tripEnv + 0.12 * catchWave) * SCALE * wClamped;
      this._actionPelvisShiftZ = (0.095 * tripEnv + 0.035 * catchWave) * SCALE * wClamped;
      this._actionPelvisShiftX = s * 0.075 * tripEnv * SCALE * wClamped;
      if (!this.tpAttackActive) {
        // Drop katana tip down/out safely while catching stumble
        this.tpWristEuler.set(0.55 * tripEnv, -0.35 * s * tripEnv, -0.42 * tripEnv, 'YXZ');
        this.tpWristWeight = wClamped * tripEnv * 0.85;
        this._actionOwnsWrist = true;
      }
    } else if (type === 'teleport_blink') {
      this._actionPelvisDrop = 0.22 * SCALE * wClamped;
    } else if (type === 'clash_recoil') {
      // Knees absorb the load after the hands and shoulders have caught it.
      this._actionPelvisDrop = 0.105 * SCALE * wClamped * smoothstep(0.10, 0.42, u);
    } else {
      this._actionPelvisDrop = 0.0;
    }

    if (!isGroundMotionPose && type !== 'posture_stumble' && this._actionOwnsWrist && !this.tpAttackActive) {
      this.tpWristWeight = 0.0;
      this.tpWristEuler.set(0, 0, 0, 'YXZ');
      this._actionOwnsWrist = false;
    }
  }

  /**
   * Updates procedural animation based on physics state, delta time, and vertical look pitch.
   * @param {number} dt - Timestep in seconds
   * @param {CharacterPhysics} physics - Current character physics state
   * @param {number} [lookPitch=0] - Camera vertical pitch angle in radians
   */
  update(dt, physics, lookPitch = 0) {
    this.time = (this.time + dt) % 10000.0;

    // Only forward the live jump and slide controls. CharacterPhysics owns
    // the timing of the first step and heel plant across all render modes.
    if (physics?.options) {
      physics.options.jumpWindupTime = this.jumpTuning.jumpWindupTime;
      physics.options.autoLandingSlide = this.trajectoryTuning.autoLandingSlide;
      physics.options.minSlideSpeed = this.trajectoryTuning.minSlideSpeed;
    }

    // Tick action phases if PlayerBody did not already advance them pre-physics this frame
    if (!this._phasesAdvancedThisTick) {
      this.advanceActionPhases(dt, physics);
    }
    this._phasesAdvancedThisTick = false;

    // Combat notifies advance before physics. Check locomotion poses here
    // against this frame's actual motion so a new stride or jump wins now.
    const pose = this.actionPoseType;
    if (_isGroundMotionPose(pose) && (!physics.grounded || physics.activeSlideFactor > 0.25 ||
        (pose === 'hard_stop' && physics._isInputActive) ||
        (pose !== 'break_fall_roll' && (this.tpAttackActive || this.isSlashing)))) {
      this._clearActionPose();
      this.requestInertialize(0.095);
    }

    // Smooth look delta yaw and vertical pitch
    const lookYawTarget = physics.lookDeltaYaw ?? 0;
    this.smoothLookDeltaYaw += (lookYawTarget - this.smoothLookDeltaYaw) * (1 - Math.exp(-16 * dt));
    this.smoothLookPitch += (lookPitch - this.smoothLookPitch) * (1 - Math.exp(-16 * dt));

    // Resolve HeadBobbing setting (0.0 = 0% gait bob, 1.0 = 100% full physical gait)
    let bobFactor = this.headBobbing ?? (this.player ? (this.player.headBobbing ?? this.player.headBobStrength) : null);
    if (bobFactor == null && typeof window !== 'undefined') {
      bobFactor = window.settings?.headBobbing ?? window.headBobbing ?? 1.0;
    }
    if (bobFactor == null || !Number.isFinite(bobFactor)) bobFactor = 1.0;
    if (bobFactor > 1.0) bobFactor *= 0.01;
    bobFactor = clamp(bobFactor, 0.0, 1.0);
    this.currentBobFactor = bobFactor;

    // 1. Resolve local velocity components relative to character yaw
    const v = physics.velocity;
    const yaw = physics.yaw;
    const sinYaw = Math.sin(yaw);
    const cosYaw = Math.cos(yaw);
    const smoothFactor = 1 - Math.exp(-12 * dt);

    const targetForward = v.x * sinYaw + v.z * cosYaw;
    const targetLateral = v.x * cosYaw - v.z * sinYaw;
    this.localForwardSpeed += (targetForward - this.localForwardSpeed) * smoothFactor;
    this.localLateralSpeed += (targetLateral - this.localLateralSpeed) * smoothFactor;

    // 1.5. Sudden Motion 3D Impulse Detection & Critically-Damped Whip Spring (Ground & Air)
    const tt = this.trajectoryTuning;
    const h = Math.min(Math.max(dt || 0, 0), 0.05);
    const prevVelY = this._hasPrevVel ? this._prevWorldVel.y : 0.0;
    if (!this._hasPrevVel) {
      this._prevWorldVel.copy(v);
      this._hasPrevVel = true;
    } else if (tt.enabled) {
      const dvx = v.x - this._prevWorldVel.x;
      const dvy = v.y - this._prevWorldVel.y;
      const dvz = v.z - this._prevWorldVel.z;
      const dvSq = dvx * dvx + dvy * dvy + dvz * dvz;

      // Ignore teleport discontinuity (> 158 m/s instant delta)
      if (dvSq < 25000.0) {
        const dvLocalFwd = dvx * sinYaw + dvz * cosYaw;
        const dvLocalLat = dvx * cosYaw - dvz * sinYaw;
        const dvLocalUp = dvy;
        const whip = tt.impulseWhipStrength;

        // Detect fresh explicit sudden impulse (AirBorne dash, Launch, Wall Kick, Slide kick, Reversal)
        // Note: Normal jump takeoff (vy ~ 20.6 m/s from ground) should NOT trigger an aerial dash kick!
        const impAge = physics.suddenImpulseAge ?? 10.0;
        const freshExplicit = impAge < (this._lastImpulseAge - 0.004);
        this._lastImpulseAge = impAge;

        const isMidAirBurst = !physics.grounded && !this._wasGrounded;
        const rawMidAirDelta = isMidAirBurst && dvSq > 324.0; // > 18 m/s instant mid-air velocity kick

        if (freshExplicit || rawMidAirDelta) {
          const mag = Math.sqrt(dvSq);
          const burst = freshExplicit ? Math.max(0.75, clamp(mag / 26.0, 0.55, 1.0)) : clamp(mag / 28.0, 0.45, 1.0);
          this._impKickWeight = Math.max(this._impKickWeight, burst);
          // Alternate lead leg on chained mid-air sudden dashes/kicks (blended smoothly by per-bone motion blender!)
          if (!physics.grounded && (freshExplicit || rawMidAirDelta)) {
            this.leadLegSwap = 1 - this.leadLegSwap;
          }
        }

        // Inject sudden delta-v kick into critically-damped 3-axis whip spring (only on genuine high-delta impulses)
        if (freshExplicit || dvSq > 144.0) {
          this._impFwdVel += clamp(dvLocalFwd, -45.0, 45.0) * 0.20 * whip;
          this._impLatVel += clamp(dvLocalLat, -45.0, 45.0) * 0.20 * whip;
          this._impUpVel += clamp(dvLocalUp, -45.0, 45.0) * 0.16 * whip;
        }

        // Target follows decaying physics.suddenImpulse when present, otherwise relaxes to 0
        let impTgtFwd = 0.0;
        let impTgtLat = 0.0;
        let impTgtUp = 0.0;
        const pImp = physics.suddenImpulse;
        if (pImp) {
          impTgtFwd = clamp((pImp.x * sinYaw + pImp.z * cosYaw) / 30.0, -1.35, 1.35) * whip;
          impTgtLat = clamp((pImp.x * cosYaw - pImp.z * sinYaw) / 30.0, -1.35, 1.35) * whip;
          impTgtUp = clamp(pImp.y / 30.0, -1.35, 1.35) * whip;
        }

        const freq = tt.impulseSpringFreq || 11.0;
        const rF = _stepSpring(this._impFwd, this._impFwdVel, impTgtFwd, freq, h);
        this._impFwd = clamp(rF.x, -1.6, 1.6);
        this._impFwdVel = rF.v;

        const rL = _stepSpring(this._impLat, this._impLatVel, impTgtLat, freq, h);
        this._impLat = clamp(rL.x, -1.6, 1.6);
        this._impLatVel = rL.v;

        const rU = _stepSpring(this._impUp, this._impUpVel, impTgtUp, freq, h);
        this._impUp = clamp(rU.x, -1.6, 1.6);
        this._impUpVel = rU.v;
      }

      this._impKickWeight *= Math.exp(-5.5 * h);
      if (this._impKickWeight < 0.005) this._impKickWeight = 0.0;
      this._prevWorldVel.copy(v);
    } else {
      this._impFwd = 0; this._impFwdVel = 0;
      this._impLat = 0; this._impLatVel = 0;
      this._impUp = 0; this._impUpVel = 0;
      this._impKickWeight = 0;
      this._prevWorldVel.copy(v);
    }

    const groundSpeed = Math.hypot(this.localForwardSpeed, this.localLateralSpeed);
    const runRatio = clamp(
      (groundSpeed - this.options.walkSpeed) / Math.max(1.0, this.options.sprintSpeed - this.options.walkSpeed),
      0.0,
      1.0
    );

    if (groundSpeed > 0.2) {
      this.dirForward = this.localForwardSpeed / groundSpeed;
      this.dirLateral = this.localLateralSpeed / groundSpeed;
    }

    // Takeoff & Height-Proportional Landing Impact Detection
    const landAge = physics.landImpactAge ?? 10.0;
    const freshExplicitLand = landAge < (this._lastLandImpactAge - 0.004);
    this._lastLandImpactAge = landAge;
    const justLanded = !this._wasGrounded && physics.grounded;

    if (this._wasGrounded && !physics.grounded) {
      if (groundSpeed > this.options.walkSpeed * 1.1 || physics.isSprinting) {
        this._takeoffState = 'sprint';
      } else if (groundSpeed > 0.2) {
        this._takeoffState = 'walk';
      } else {
        this._takeoffState = v.y > 0 ? 'standing' : 'fall';
      }
      // Dynamic takeoff lead leg: leap off the foot that was actively swinging forward
      this.leadLegSwap = (Math.sin(this.theta) > 0) ? 0 : 1;
    }

    if (physics.grounded && (freshExplicitLand || justLanded)) {
      let landNorm = 0.0;
      if (freshExplicitLand && typeof physics.lastLandImpact === 'number') {
        landNorm = physics.lastLandImpact;
      } else {
        const preFallSpd = Math.max(0, -prevVelY);
        if (preFallSpd > 4.5) {
          const sNorm = Math.max(0, (preFallSpd - 4.0) / 36.0);
          landNorm = clamp(Math.pow(sNorm, 1.15) * 1.15, 0.04, 1.5);
        }
      }
      if (landNorm > 0.04) {
        this._landImpactPeak = Math.max(this._landImpactPeak, landNorm);
        // Immediate Frame-N contact impulse so knees & pelvis visibly absorb on the exact frame dust & camera thump fire
        this.landImpactPose = Math.max(this.landImpactPose, clamp(landNorm * 0.20, 0.04, 0.28));
        this._landImpactVel = Math.max(this._landImpactVel, landNorm * 14.5);
      }
    }

    if (!physics.grounded) {
      this.landImpactPose *= Math.exp(-16.0 * h);
      this._landImpactVel *= Math.exp(-16.0 * h);
      if (this.landImpactPose < 0.002) {
        this.landImpactPose = 0.0;
        this._landImpactVel = 0.0;
        this._landImpactPeak = 0.0;
      }
    } else if (this.landImpactPose > 0.0005 || Math.abs(this._landImpactVel) > 0.005) {
      // Snappy cushion on small normal jumps (~10 rad/s), heavier heroic rise on high-altitude drops (~6 rad/s)
      const landFreq = lerp(10.8, 5.8, clamp(this._landImpactPeak / 1.4, 0.0, 1.0));
      const rLand = _stepSpring(this.landImpactPose, this._landImpactVel, 0.0, landFreq, h);
      this.landImpactPose = clamp(rLand.x, 0.0, 1.35);
      this._landImpactVel = rLand.v;
      if (this.landImpactPose < 0.002 && Math.abs(this._landImpactVel) < 0.01) {
        this.landImpactPose = 0.0;
        this._landImpactVel = 0.0;
        this._landImpactPeak = 0.0;
      }
    }

    this._wasGrounded = physics.grounded;

    // Smooth movement and airborne weights (calibrated smooth transition rates for zero snapping)
    const isMoving = groundSpeed > 0.2 && physics.grounded;
    // Only blend the pose. Keep the contact clock tied to distance and
    // give the physics controller the unfiltered command on this tick.
    let blend = _stepSpring(this.walkWeight, this._walkRate, isMoving ? 1 : 0, 23, h);
    this.walkWeight = blend.x;
    this._walkRate = blend.v;
    blend = _stepSpring(this._sprintPosture, this._sprintRate, physics.isSprinting ? 1 : 0, 28, h);
    this._sprintPosture = blend.x;
    this._sprintRate = blend.v;
    if (this.manualAimActive || this._aimWeight > 0) {
      // Blend control of the arm, keeping the player's actual aim immediate.
      blend = _stepSpring(this._aimWeight, this._aimRate, this.manualAimActive ? 1 : 0, 50, h);
      this._aimWeight = blend.x;
      this._aimRate = blend.v;
      if (!this.manualAimActive && this._aimWeight < 0.001) {
        this._aimWeight = this._aimRate = 0;
      }
    }
    // Keep vertical pose velocity through short ledge contacts and re-jumps.
    // The actual jump impulse and attack notifies stay on the input tick.
    blend = _stepSpring(this.airTime, this._airRate, physics.grounded ? 0 : 1, physics.grounded ? 26 : 24, h);
    this.airTime = clamp(blend.x, 0, 1);
    this._airRate = blend.v;
    if (this.airTime < 0.002) this.airTime = 0.0;
    else if (this.airTime > 0.998) this.airTime = 1.0;

    // Strafe ratio: 0 = forward/back locomotion, 1 = pure lateral sidestep.
    // During high-speed sprint (runRatio > 0.08), smoothly suppress walking crab-strafe so A/D
    // carves in a full athletic forward sprint aligned to velocity rather than sidestepping sideways.
    const sprintCarveBlend = THREE.MathUtils.smoothstep(runRatio, 0.08, 0.55);
    const fwdMag = Math.abs(this.localForwardSpeed);
    const latMag = Math.abs(this.localLateralSpeed);
    const rawStrafeRatio = clamp(latMag / (fwdMag + latMag + 0.001), 0, 1) * this.walkWeight;
    // A signed blend passes through neutral before exchanging the lead
    // and trailing limbs, even on a one-frame left/right reversal.
    const strafeTarget = Math.sign(this.localLateralSpeed) * rawStrafeRatio * (1.0 - sprintCarveBlend);
    blend = _stepSpring(this._strafeBlend, this._strafeRate, strafeTarget, 44, h);
    this._strafeBlend = blend.x;
    this._strafeRate = blend.v;
    this.strafeWeight = Math.abs(this._strafeBlend);
    const sw = this.strafeWeight;
    const fw = 1.0 - sw;
    const strafeDir = this._strafeBlend >= 0 ? 1 : -1;

    // 3P High-Speed Sprint Directional Heading Alignment & Centripetal Carve Bank
    const isFP = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'FIRST_PERSON');
    const isForwardOrSideSprint = sprintCarveBlend > 0.01 && groundSpeed > 2.0 && this.dirForward > -0.35;
    let targetSprintHeading = 0.0;
    if (!isFP && physics.grounded && isForwardOrSideSprint && this.slidePoseWeight < 0.25) {
      const rawHeading = Math.atan2(this.localLateralSpeed, Math.max(0.5, this.localForwardSpeed));
      const attackSuppress = 1.0 - this.tpAttackWeight;
      targetSprintHeading = clamp(rawHeading, -1.48, 1.48) * sprintCarveBlend * (1.0 - this.slidePoseWeight) * attackSuppress;
    }
    if (this.getUp.active) {
      this._sprintHeadingOffset = 0.0;
      this._sprintHeadingVel = 0.0;
    } else {
      const prevSprintHeading = this._sprintHeadingOffset;
      const headingOmega = Math.abs(targetSprintHeading) > Math.abs(prevSprintHeading) ? 22.0 : 24.0;
      const headingErr = _wrapAngle(targetSprintHeading - prevSprintHeading);
      const rHead = _stepSpring(prevSprintHeading, this._sprintHeadingVel, prevSprintHeading + headingErr, headingOmega, h);
      this._sprintHeadingOffset = rHead.x;
      this._sprintHeadingVel = clamp(rHead.v, -16.0, 16.0);
      if (Math.abs(this._sprintHeadingOffset) < 0.0005 && Math.abs(this._sprintHeadingVel) < 0.005 && Math.abs(targetSprintHeading) < 0.0005) {
        this._sprintHeadingOffset = 0.0;
        this._sprintHeadingVel = 0.0;
      }
      const rawCarveTurnRate = _wrapAngle(this._sprintHeadingOffset - prevSprintHeading) / Math.max(0.001, h);
      this._sprintCarveTurnRate += (rawCarveTurnRate - this._sprintCarveTurnRate) * (1.0 - Math.exp(-12.0 * h));
    }

    // Centripetal shinobi cornering bank: leans top of body INTO the turn (-Z leans Left +X, +Z leans Right -X)
    const carveAngleBias = Math.sin(this._sprintHeadingOffset) * 0.24;
    const yawTurnGain = physics.freeHeadingMode ? 0.15 : 0.10;
    const carveTurnBias = clamp((this._sprintCarveTurnRate * 0.14) + (this.filteredYawRate * yawTurnGain), -0.36, 0.36);
    const targetCarveRoll = (!isFP && physics.grounded && this.slidePoseWeight < 0.30)
      ? clamp(-(carveAngleBias + carveTurnBias) * sprintCarveBlend * (1.0 - this.tpAttackWeight * 0.65), -0.42, 0.42)
      : 0.0;
    this._sprintCarveRoll += (targetCarveRoll - this._sprintCarveRoll) * (1.0 - Math.exp(-10.5 * h));
    if (Math.abs(this._sprintCarveRoll) < 0.0005 && Math.abs(targetCarveRoll) < 0.0005) {
      this._sprintCarveRoll = 0.0;
    }

    // Effective forward stride direction along the skeleton's visual heading (stays 1.0 when sprint-carving!)
    const align = isFP ? 0 : sprintCarveBlend * smoothstep(-0.5, -0.2, this.dirForward);
    const forward = lerp(this.dirForward, 1, align);
    blend = _stepSpring(this._strideDirection, this._strideRate, forward, 48, h);
    this._strideDirection = blend.x;
    const effectiveDirForward = this._strideDirection;
    this._strideRate = blend.v;
    const retreat = 1 - smoothstep(-0.55, 0.02, effectiveDirForward);

    // Stride angular pitch amplitude in radians (MD Section 6)
    // Seamlessly blends walk forward into sprint leaping stride, or uses backward retreat stride
    const fwdStride = lerp(this.walkForwardTuning.strideAmp, this.sprintTuning.strideAmp, runRatio);
    const strideAmp = lerp(fwdStride, this.walkBackwardTuning.strideAmp, retreat);
    const speedNormClamped = clamp(physics.speedNorm ?? (groundSpeed / (this.options.walkSpeed || 1)), 0.0, 1.0);
    const w = this.walkWeight;
    const c = physics.crouchAmount ?? 0;
    // The knees lead the chest into a crouch. Releasing mid-dip reverses
    // the same spring, so the shoulder and wrist don't swap poses instantly.
    blend = _stepSpring(this._chestCrouch, this._chestRate, c, 29, h);
    this._chestCrouch = blend.x;
    this._chestRate = blend.v;
    const flinch = physics.flinch ?? _ZERO_FLINCH;

    // 1. Exact Kinematic Anti-Skating Phase Progression
    // Distance traversed per radian of gait cycle:
    // At calm long walk (6.31 m/s): ~0.78m / rad (~4.9m full 2-step cycle = ~2.45m per step!)
    // At sprint (45.65 m/s): ~2.35m / rad (~14.7m full 2-step bounding flight cycle)
    const gaitDistPerRad = lerp(0.78, 2.35, runRatio);

    // Ground Slide & Skid Pose weights (requires high-speed momentum — smoothly exits near walk speed)
    const activeSlideFactor = physics.activeSlideFactor ?? 0;
    const slideTimer = physics.slideTimer ?? 0;
    const rawGroundSpeed = Math.hypot(v.x, v.z);
    const minSlideMaintainSpd = Math.max(10.5, (tt.minSlideSpeed ?? 24.0) * 0.48);
    const isPowerSliding = Boolean(
      tt.enabled &&
      physics.grounded &&
      (physics.isSliding || (activeSlideFactor > 0.08 && slideTimer > 0)) &&
      rawGroundSpeed >= minSlideMaintainSpd
    );
    const powerSlideTarget = isPowerSliding ? clamp(Math.max(activeSlideFactor * 1.25, 0.55), 0.0, 1.0) : 0.0;
    const inBrakingActionPose = Boolean(
      _isGroundMotionPose(this.actionPoseType) &&
      this.actionPoseWeight > 0.12
    );
    // Smooth airborne Ground-Grip Brace blend when player holds C/Ctrl in mid-air
    const airBraceTarget = (!physics.grounded && physics.isAirBracing) ? 1.0 : 0.0;
    this._airBraceBlend += (airBraceTarget - this._airBraceBlend) * (1.0 - Math.exp((airBraceTarget > this._airBraceBlend ? -18.0 : -14.0) * h));
    if (this._airBraceBlend < 0.002 && airBraceTarget === 0) this._airBraceBlend = 0.0;
    const rawSkidRatio = physics.skidRatio ?? 0;
    const skidTarget = (tt.enabled && physics.grounded && !isPowerSliding && !inBrakingActionPose && rawSkidRatio > 0.08 && rawGroundSpeed >= 12.0)
      ? clamp(rawSkidRatio * tt.groundSkidIntensity, 0.0, 1.0)
      : 0.0;

    const pSlideRate = powerSlideTarget > this.powerSlideWeight
      ? 13.0
      : (physics.isSprinting ? 18.5 : 10.5);
    this.powerSlideWeight += (powerSlideTarget - this.powerSlideWeight) * (1.0 - Math.exp(-pSlideRate * h));
    if (this.powerSlideWeight < 0.002) this.powerSlideWeight = 0.0;

    // Plant the heel during the short high-traction phase, then let the
    // hips recover over a longer beat as the runner comes to a stop.
    const skidRate = skidTarget > this.skidBrakeWeight
      ? 20.0
      : (physics.isSprinting ? 18.5 : 9.0);
    this.skidBrakeWeight += (skidTarget - this.skidBrakeWeight) * (1.0 - Math.exp(-skidRate * h));
    if (this.skidBrakeWeight < 0.002) this.skidBrakeWeight = 0.0;

    this.slidePoseWeight = clamp(Math.max(this.powerSlideWeight, this.skidBrakeWeight * 0.90), 0.0, 1.0);

    // Lock activeSlideSide on slide entry so steering slightly left/right mid-slide NEVER flips legs instantaneously
    if (this.slidePoseWeight < 0.08) {
      this.activeSlideSide = (Math.abs(this.localLateralSpeed) > 2.5)
        ? (this.localLateralSpeed >= 0 ? 1 : -1)
        : (this.leadLegSwap === 0 ? 1 : -1);
    }

    // Track major locomotion & action state transitions to drive C1 per-bone inertialization
    // A foot plant should not restart a cut or a drag. Use separate entry
    // and exit thresholds so steering near the slide boundary stays stable.
    const isCurrentlySliding = this.slidePoseWeight > (this._prevSlidingForBlend ? 0.075 : 0.20);
    const actionEnded = Boolean(this._prevActionTypeForBlend && !this.actionPoseType);
    const getUpFinished = Boolean(this._wasGettingUp && !this.getUp.active);
    this._blendLegs = physics.grounded !== this._prevGroundedForBlend ||
      isCurrentlySliding !== this._prevSlidingForBlend ||
      this.leadLegSwap !== this._prevLeadLegForBlend;
    if (this._blendLegs || actionEnded || getUpFinished) {
      this._transitionBlendTimer = 0.22;
      if (getUpFinished) this.requestInertialize(0.22, 0.85);
      else if (actionEnded) this.requestInertialize();
      this._prevGroundedForBlend = physics.grounded;
      this._prevSlidingForBlend = isCurrentlySliding;
      this._prevLeadLegForBlend = this.leadLegSwap;
    } else if (this._transitionBlendTimer > 0) {
      this._transitionBlendTimer = Math.max(0, this._transitionBlendTimer - h);
    }
    this._prevActionTypeForBlend = this.actionPoseType;
    this._wasGettingUp = Boolean(this.getUp && this.getUp.active);

    if (physics.grounded) {
      if (groundSpeed > 0.1 && this.slidePoseWeight < 0.85) {
        // True anti-skating: phase rate matches instantaneous ground speed (attenuated while sliding)
        const phaseRate = (groundSpeed / gaitDistPerRad) * (1.0 - this.slidePoseWeight * 0.85);
        this.theta = (this.theta + phaseRate * dt) % (Math.PI * 2);
        // Bob phase is mathematically locked to twice the gait cycle
        this.bobPhase = this.theta * 2.0;

        // Footstep plant & fallback push-off trigger:
        // When World-Locked FootIK owns grounded footstrikes, skip duplicate phase footsteps here
        // (remote puppets and FootIK-disabled rigs still fire footsteps + push-off surge automatically!).
        if (this.slidePoseWeight < 0.35 && !this._footIkDrivesFootsteps) {
          const sinTh = Math.sin(this.theta);
          if (sinTh > 0.85 && this._stepIndex !== 1 && groundSpeed > 0.8) {
            this._stepIndex = 1;
            this.onFootstep?.(true, physics.isSprinting); // Left foot strike
            this.triggerPushOffSurge(clamp(groundSpeed / 12.0, 0.35, 1.15), Boolean(physics.isSprinting || runRatio > 0.35), -1);
          } else if (sinTh < -0.85 && this._stepIndex !== 2 && groundSpeed > 0.8) {
            this._stepIndex = 2;
            this.onFootstep?.(false, physics.isSprinting); // Right foot strike
            this.triggerPushOffSurge(clamp(groundSpeed / 12.0, 0.35, 1.15), Boolean(physics.isSprinting || runRatio > 0.35), 1);
          } else if (Math.abs(sinTh) < 0.40) {
            this._stepIndex = 0;
          }
        } else {
          this._stepIndex = 0;
        }
      }
    } else {
      this._stepIndex = 0;
    }

    // Footstep audio trigger for turn-in-place micro-steps (when FootIK doesn't own turn strikes)
    if (physics.isTurningInPlace && this.walkWeight < 0.25 && !this._footIkDrivesFootsteps) {
      const turnPhase = (physics.turnInPlaceTime ?? 0) * 16.0;
      const turnSin = Math.sin(turnPhase);
      if (turnSin > 0.85 && this._turnStepIndex !== 1) {
        this._turnStepIndex = 1;
        this.onFootstep?.(physics.turnInPlaceDir > 0, false);
      } else if (turnSin < -0.85 && this._turnStepIndex !== 2) {
        this._turnStepIndex = 2;
        this.onFootstep?.(physics.turnInPlaceDir <= 0, false);
      } else if (Math.abs(turnSin) < 0.3) {
        this._turnStepIndex = 0;
      }
    } else {
      this._turnStepIndex = 0;
    }

    // 2. Yaw Turn Rate Filter & Hierarchical Turn-Lead Kinetic Chain (Head -> Shoulders -> Hips)
    if (!this._hasPrevYaw) {
      this.prevYaw = physics.yaw;
      this._hasPrevYaw = true;
    }
    let deltaYaw = physics.yaw - this.prevYaw;
    deltaYaw = Math.atan2(Math.sin(deltaYaw), Math.cos(deltaYaw));
    this.prevYaw = physics.yaw;
    const rawYawRate = deltaYaw / Math.max(0.001, dt);
    this.filteredYawRate += (rawYawRate - this.filteredYawRate) * (1.0 - Math.exp(-14.0 * dt));

    const liveTurnLead = Number.isFinite(physics.turnLeadYaw) ? physics.turnLeadYaw : 0.0;
    const liveYawVel = Number.isFinite(physics.yawVel) ? physics.yawVel : this.filteredYawRate;
    // Fast response on turnLead so eyes/head react immediately while pelvis & legs carry rotational inertia
    this._smoothTurnLead += (liveTurnLead - this._smoothTurnLead) * (1.0 - Math.exp(-24.0 * h));
    if (Math.abs(this._smoothTurnLead) < 0.0004 && Math.abs(liveTurnLead) < 0.0004) this._smoothTurnLead = 0.0;
    this._smoothYawVel += (liveYawVel - this._smoothYawVel) * (1.0 - Math.exp(-16.0 * h));
    if (Math.abs(this._smoothYawVel) < 0.002 && Math.abs(liveYawVel) < 0.002) this._smoothYawVel = 0.0;

    const turnChainScale = (1.0 - this.slidePoseWeight) * (1.0 - this.tpAttackWeight * 0.80);
    const fpBodyTurnScale = isFP ? 0.22 : 1.0;
    // 1) Pelvis trails slightly behind active spin to coil waist torque (negative lag when turning +Y Left)
    const rawPelvisLag = clamp(-this._smoothTurnLead * 0.14 - this._smoothYawVel * 0.015, -0.22, 0.22) * turnChainScale * fpBodyTurnScale;
    this._turnPelvisLag = rawPelvisLag;
    // 2) Chest/shoulders twist INTO the turn ahead of hips (local spine compensates pelvis lag + adds forward lead)
    const spineWorldLead = clamp(this._smoothTurnLead * 0.30 + this._smoothYawVel * 0.010, -0.34, 0.34) * turnChainScale * fpBodyTurnScale;
    this._turnSpineLocal = clamp(spineWorldLead - rawPelvisLag, -0.52, 0.52);
    // 3) Head locks eyes onto the new heading FIRST (world head yaw leads ~72% toward target, zeroed in 1P)
    const headWorldLead = clamp(this._smoothTurnLead * 0.72, -1.04, 1.04) * turnChainScale * (isFP ? 0.0 : 1.0);
    this._turnHeadLocal = clamp(headWorldLead - spineWorldLead, -0.88, 0.88);

    // 4) Weighted walk/pivot inward banking roll (-Z leans Left +X when turning Left +yawVel)
    const rawTurnBank = -clamp(
      (this._smoothYawVel * 0.022) + (clamp(this._smoothTurnLead, -1.6, 1.6) * 0.045),
      -0.18,
      0.18
    ) * (1.0 - sprintCarveBlend * 0.65) * turnChainScale * (isFP ? 0.10 : 1.0);
    this._turnBankRoll += (rawTurnBank - this._turnBankRoll) * (1.0 - Math.exp(-13.0 * h));
    if (Math.abs(this._turnBankRoll) < 0.0005 && Math.abs(rawTurnBank) < 0.0005) this._turnBankRoll = 0.0;

    // 5) Grounded pivot weight drop (subtle knee/hip settle during sharp direction changes)
    const rawTurnDrop = clamp(
      (Math.abs(this._smoothYawVel) * 0.0042) + (Math.min(1.8, Math.abs(this._smoothTurnLead)) * 0.012),
      0.0,
      0.042
    ) * (1.0 - this.slidePoseWeight) * (1.0 - this.tpAttackWeight * 0.65) * (isFP ? 0.25 : 1.0);
    this._turnPelvisDrop += (rawTurnDrop - this._turnPelvisDrop) * (1.0 - Math.exp(-14.0 * h));
    if (this._turnPelvisDrop < 0.0004 && rawTurnDrop < 0.0004) this._turnPelvisDrop = 0.0;

    // 3. Acceleration & Braking Pitch Lean (MD Section 7.2)
    // Forward lean on acceleration, backward settle on braking
    const targetPitch = -(physics.normAccel ?? 0) * this.kinetics.accelPitchStrength;
    this.accelPitch += (targetPitch - this.accelPitch) * (1.0 - Math.exp(-10.0 * dt));

    // 4. Strafe & Turn Banking Roll (MD Section 7.3)
    const normRight = clamp(this.localLateralSpeed / (this.options.walkSpeed || 1), -1.0, 1.0);
    const strafeBank = normRight * this.kinetics.strafeBankStrength * speedNormClamped;
    const turnBank = -clamp(this.filteredYawRate * 0.12, -1.0, 1.0) * this.kinetics.turnBankStrength * speedNormClamped;
    const targetBankRoll = (strafeBank + turnBank);
    this.bankRoll += (targetBankRoll - this.bankRoll) * (1.0 - Math.exp(-12.0 * dt));

    // 5. Stride Nod & Stride Roll (MD Section 7.4) - Scaled by headBobbing setting
    const nodWave = (Math.cos(2.0 * this.bobPhase) - 1.0) * 0.5; // [-1, 0]
    const swayWave = Math.sin(this.bobPhase);                     // [-1, 1]
    const targetNod = nodWave * this.kinetics.strideNodStrength * w * bobFactor;
    const targetStrideRoll = swayWave * this.kinetics.strideRollStrength * w * bobFactor;
    this.strideNod += (targetNod - this.strideNod) * (1.0 - Math.exp(-16.0 * dt));
    this.strideRoll += (targetStrideRoll - this.strideRoll) * (1.0 - Math.exp(-16.0 * dt));

    // 6. Vertical Footstep Compression & Lateral Sway of Center of Mass (Pelvis) (MD Section 6.2 & 6.3) - Scaled by bobFactor
    const walkVert = this.walkForwardTuning.pelvisBob * SCALE;
    const sprintVert = 0.038 * SCALE;
    const vertAmp = lerp(walkVert, sprintVert, runRatio) * (0.2 + 0.8 * speedNormClamped) * bobFactor;
    const swayAmp = lerp(0.016, 0.026, this._sprintPosture) * SCALE * (0.2 + 0.8 * speedNormClamped) * bobFactor;
    // Parabolic bounding flight suspension: character visibly elevates between explosive sprint strides
    const flightLift = lerp(0.0, this.sprintTuning.flightLift * SCALE, runRatio) * Math.pow(Math.abs(Math.sin(this.theta)), 1.3) * w * fw;
    // Athletic running center of gravity drop (lowers hips so legs bend deeper into the sprint stride)
    const athleticRunDrop = -lerp(0.0, this.sprintTuning.athleticRunDrop * SCALE, runRatio) * w * fw;
    // Biomechanical startup coil & turnaround skid drop
    const startupCoil = -(physics.options?.startupCoilDrop ?? 0.10) * (physics.startupCoilRatio ?? 0) * SCALE;
    const skidDrop = -0.07 * (physics.skidRatio ?? 0) * SCALE;
    // Pre-jump countermovement spring compression:
    const isJumpCompressing = physics.isJumpCompressing ?? false;
    const jumpRatio = physics.jumpCompressRatio ?? 0.0;
    const jumpCompressFactor = isJumpCompressing ? Math.sin((1.0 - jumpRatio) * Math.PI) : 0.0;
    const jumpCompressDip = -this.jumpTuning.jumpCompressDrop * jumpCompressFactor * SCALE;

    const slidePelvisDrop = -(
      tt.groundSlideDrop * this.powerSlideWeight +
      0.16 * this.skidBrakeWeight * (1.0 - this.powerSlideWeight)
    ) * SCALE;
    const groundWeight = 1.0 - this.airTime;
    const gaitAtten = 1.0 - this.slidePoseWeight;
    const tpCombatDrop = -(this._tpPelvisDrop + 0.046 * this.guard.weight) * SCALE * (1.0 - this.slidePoseWeight * 0.85);
    const carveDip = -Math.abs(this._sprintCarveRoll) * 0.16 * SCALE * gaitAtten;
    const turnWeightDip = -this._turnPelvisDrop * SCALE * gaitAtten;
    // Height-proportional landing impact body compression (attenuated gently when sprinting/sliding through)
    const landAbsorb = this.landImpactPose * (1.0 - this.slidePoseWeight * 0.85) * (1.0 - runRatio * 0.45);
    const landPelvisDrop = -Math.min(0.45, landAbsorb * 0.38) * SCALE;
    // Step critically-damped Foot-Driven Push-Off Surge springs (Zero-GC)
    const surgeOmega = lerp(14.0, 17.5, runRatio);
    if (physics.grounded && this.slidePoseWeight < 0.5 && (this._strideSurgeZ !== 0 || this._strideSurgeVel !== 0)) {
      const rSz = _stepSpring(this._strideSurgeZ, this._strideSurgeVel, 0.0, surgeOmega, h);
      this._strideSurgeZ = clamp(rSz.x, -0.04 * SCALE, 0.11 * SCALE);
      this._strideSurgeVel = rSz.v;
      if (Math.abs(this._strideSurgeZ) < 0.0004 && Math.abs(this._strideSurgeVel) < 0.002) {
        this._strideSurgeZ = 0.0;
        this._strideSurgeVel = 0.0;
      }
    } else if (!physics.grounded || this.slidePoseWeight >= 0.5) {
      const decayS = Math.exp(-16.0 * h);
      this._strideSurgeZ *= decayS;
      this._strideSurgeVel *= decayS;
    }
    if (physics.grounded && this.slidePoseWeight < 0.5 && (this._strideSurgeLift !== 0 || this._strideSurgeLiftVel !== 0)) {
      const rSl = _stepSpring(this._strideSurgeLift, this._strideSurgeLiftVel, 0.0, surgeOmega, h);
      this._strideSurgeLift = clamp(rSl.x, -0.02 * SCALE, 0.08 * SCALE);
      this._strideSurgeLiftVel = rSl.v;
      if (Math.abs(this._strideSurgeLift) < 0.0004 && Math.abs(this._strideSurgeLiftVel) < 0.002) {
        this._strideSurgeLift = 0.0;
        this._strideSurgeLiftVel = 0.0;
      }
    } else if (!physics.grounded || this.slidePoseWeight >= 0.5) {
      const decayL = Math.exp(-16.0 * h);
      this._strideSurgeLift *= decayL;
      this._strideSurgeLiftVel *= decayL;
    }
    if (physics.grounded && this.slidePoseWeight < 0.5 && (this._strideDrivePitch !== 0 || this._strideDrivePitchVel !== 0)) {
      const rSp = _stepSpring(this._strideDrivePitch, this._strideDrivePitchVel, 0.0, surgeOmega, h);
      this._strideDrivePitch = clamp(rSp.x, -0.05, 0.09);
      this._strideDrivePitchVel = rSp.v;
      if (Math.abs(this._strideDrivePitch) < 0.0002 && Math.abs(this._strideDrivePitchVel) < 0.001) {
        this._strideDrivePitch = 0.0;
        this._strideDrivePitchVel = 0.0;
      }
    } else if (!physics.grounded || this.slidePoseWeight >= 0.5) {
      const decayP = Math.exp(-16.0 * h);
      this._strideDrivePitch *= decayP;
      this._strideDrivePitchVel *= decayP;
    }

    const postureBuckleDip = -(this.postureWobbleJolt * 0.085 + this.postureWobble * 0.032) * SCALE;
    const postureSwayX = this.postureWobbleRoll * 0.14 * SCALE;
    const pelvisDip = (((nodWave * vertAmp * w) + flightLift + this._strideSurgeLift + athleticRunDrop) * gaitAtten + startupCoil + skidDrop * (1.0 - this.skidBrakeWeight * 0.5) + jumpCompressDip + slidePelvisDrop + tpCombatDrop + carveDip + turnWeightDip + landPelvisDrop + postureBuckleDip) * groundWeight;
    const pelvisLateralSway = (swayWave * swayAmp * w * gaitAtten + postureSwayX) * groundWeight;

    // 7. Generate Ground Locomotion Pose (Walk, Run, Strafe, Backward)
    const P = this.groundPose;
    const idleWeight = Math.max(0, 1.0 - this.walkWeight);
    const gazeSpineYaw = clamp(this.smoothLookDeltaYaw * 0.35, -0.44, 0.44) * idleWeight;
    const gazeSpinePitch = -this.smoothLookPitch * 0.20 * idleWeight;
    const gazeHeadYaw = clamp(this.smoothLookDeltaYaw * 0.65, -1.13, 1.13) * idleWeight;
    const gazeHeadPitch = -this.smoothLookPitch * 0.65 * idleWeight;

    this._evalGroundPose(
      P, physics, runRatio, strideAmp, w, fw, sw, strafeDir, c,
      effectiveDirForward, retreat, jumpCompressFactor, landAbsorb, nodWave, swayWave, bobFactor,
      flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw
    );

    // 7.5. Ground-Aware Momentum Slide & Sudden-Stop / Reversal Skid Trajectory Pose
    // Aligns reclining body to actual terrain slope normal and uses grounded hip/knee geometry
    // (further refined per-foot with exact Rapier terrain raycasts inside FootIK.js!)
    let targetSlopePitch = 0.0;
    let targetSlopeRoll = 0.0;
    const gn = physics.groundNormal;
    if (physics.grounded && gn && gn.y > 0.35) {
      const slopeFwdDot = gn.x * sinYaw + gn.z * cosYaw;
      const slopeSideDot = gn.x * cosYaw - gn.z * sinYaw;
      targetSlopePitch = clamp(Math.atan2(slopeFwdDot, gn.y), -0.65, 0.65);
      targetSlopeRoll = clamp(-Math.atan2(slopeSideDot, gn.y), -0.55, 0.55);
    }
    const slopeAlignLerp = 1.0 - Math.exp(-10.0 * h);
    this._smoothSlopePitch += (targetSlopePitch - this._smoothSlopePitch) * slopeAlignLerp;
    this._smoothSlopeRoll += (targetSlopeRoll - this._smoothSlopeRoll) * slopeAlignLerp;

    if (this.slidePoseWeight > 0.005) {
      this._evalSlidePose(P, targetForward, targetLateral, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw);
    }

    // 3. Generate Airborne Pose (Separated Sprint Hurdle vs Walk Hop vs Standing Tuck)
    // Skip air-pose evaluation completely on firmly grounded frames (airTime === 0) for faster 60-144 FPS ticking.
    const Q = this.airPose;
    if (this.airTime > 0.0001 || !physics.grounded) {
      const jumpSpeed = (physics.options && physics.options.jumpSpeed) || (7.2 * SCALE);
      this._evalAirPose(Q, v, jumpSpeed, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw);
    }

    // 3.5. 3D Sudden-Motion Trajectory & Air-Slide Pose (Ascent Soar / Horizontal Air-Slide / Dive / Lateral Drift)
    // Properly calibrated for SCALE = 2.8683 so normal standing/walk jumps NEVER falsely trigger air-slide or dive!
    const airFwd = targetForward;
    const airLat = targetLateral;
    const airHoriz = Math.hypot(airFwd, airLat);

    const rawTrajPitch = Math.atan2(v.y, Math.max(4.0, airHoriz)); // + = climbing, 0 = flat glide, - = diving
    const rawTrajSlip = Math.atan2(airLat, Math.max(4.0, Math.abs(airFwd))); // + = Left (+X), - = Right (-X)
    const rawAirFwdSign = clamp(airFwd / Math.max(5.0, airHoriz), -1.0, 1.0);

    const trajSmooth = 1.0 - Math.exp(-10.0 * h);
    this._smoothTrajPitch += (rawTrajPitch - this._smoothTrajPitch) * trajSmooth;
    this._smoothTrajSlip += (rawTrajSlip - this._smoothTrajSlip) * trajSmooth;
    this._smoothAirFwdSign += (rawAirFwdSign - this._smoothAirFwdSign) * trajSmooth;

    let airSlideTarget = 0.0;
    if (tt.enabled && (!physics.grounded || this.airTime > 0.04)) {
      // Trigger ONLY on real high horizontal flight (sprint leap/launch/dash), active 3D dash, extreme climb (>26 m/s) or steep high-altitude dive (<-28 m/s)
      const horizRamp = clamp((airHoriz - tt.airSlideSpeedThreshold) / 14.0, 0.0, 1.0);
      const dashBoost = (physics.isDashing3D || (physics._dashActiveTime ?? 0) > 0) ? 1.0 : 0.0;
      const impBoost = clamp(this._impKickWeight * 1.15, 0.0, 1.0);
      const rocketClimbBoost = clamp((v.y - 26.0) / 14.0, 0.0, 1.0);
      const highDiveBoost = clamp((-v.y - 28.0) / 18.0, 0.0, 1.0);
      airSlideTarget = Math.max(horizRamp, dashBoost, impBoost, rocketClimbBoost, highDiveBoost);
    }
    const airSlideRate = airSlideTarget > this.airSlideWeight ? 11.5 : 6.5;
    this.airSlideWeight += (airSlideTarget - this.airSlideWeight) * (1.0 - Math.exp(-airSlideRate * h));
    if (this.airSlideWeight < 0.002) this.airSlideWeight = 0.0;

    if (this.airSlideWeight > 0.005) {
      this._evalAirSlidePose(Q, airLat, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw);
    } else {
      this.currentTrajPitch = 0.0;
      this.currentTrajBank = 0.0;
    }

    // 4. Motion-Blended Pose Evaluation & Anatomical Joint Clamping (Zero 1-Frame Snaps)
    const smoothAirBlend = this.airTime * this.airTime * (3.0 - 2.0 * this.airTime);
    this.unarmed.update(h, this, physics, groundSpeed, isFP);
    this.dynamics.update(this, physics, groundSpeed, h, isFP);
    // GetUp owns the entire rig through the palm push. Keep the previous
    // displayed sample intact until the next recovery sample is available.
    if (!this.getUp.active) this._blendAndApplyPose(P, Q, smoothAirBlend, h);
    this.dynamics.poseShoulders(this.unarmed);

    // 5. Update Root & Pelvis World Ground Clamping (with smooth vertical hip blending!)
    const skel = this.skeleton;
    const pos = physics.position;
    skel.root.position.set(pos.x, pos.y, pos.z);
    skel.root.rotation.y = yaw + this._sprintHeadingOffset;

    const pelvisBone = skel.getBone('pelvis');
    const PELVIS_REST_Y = 0.95 * SCALE;

    if (!this.getUp.active) {
      const crouchDrop = physics.crouchAmount * 0.35 * SCALE * (1.0 - this.powerSlideWeight * 0.90) * groundWeight;
      const actionDrop = (this._actionPelvisDrop || 0) * groundWeight;
      const bow = this.scytheStroke || this.yumiStroke;
      const bowWeight = bow?.weight && !isEvading(this.actionPoseType) ? groundWeight * (isFP ? 0.4 : 1) : 0;
      // FootIK reconstructs the grounded pelvis. Carry the same view and
      // evade mask through that pass so the knees can take the haft load.
      this.scytheWeight = this.scytheStroke ? bowWeight : 0;
      const targetPelvisY = PELVIS_REST_Y + pelvisDip - (bowWeight ? bow.drop * bowWeight : 0) - this.unarmed.drop - crouchDrop - actionDrop - this.dynamics.compress * 0.042 * SCALE;
      // Foot-driven visual forward push-off surge + 3P sword-attack weight-transfer lunge + hard-stop/pivot hip shift
      const fpSurgeScale = isFP ? 0.30 : 1.0;
      const combatShiftZ = (isFP ? 0.0 : (this._tpPelvisShiftZ * (1.0 - this.slidePoseWeight * 0.85)));
      const actionShiftZ = (isFP ? 0.0 : ((this._actionPelvisShiftZ || 0) * groundWeight));
      const actionShiftX = (isFP ? 0.0 : ((this._actionPelvisShiftX || 0) * groundWeight));
      const targetPelvisX = pelvisLateralSway + (bowWeight ? bow.shiftX * bowWeight : 0) + this.unarmed.shiftX + actionShiftX + (isFP ? 0 : this.dynamics.shift * 0.061 * SCALE);
      const targetPelvisZ = (bowWeight ? bow.shiftZ * bowWeight : 0) + this.unarmed.shiftZ + this.dynamics.flow.retreat + this.dynamics.transfer.reach + (this._strideSurgeZ * effectiveDirForward * fw * gaitAtten * groundWeight * fpSurgeScale) + combatShiftZ + actionShiftZ;

      if (!this._hasSmoothedPose) {
        this._smoothedPelvisPos.set(targetPelvisX, targetPelvisY, targetPelvisZ);
        this._pelvisPosVel.set(0, 0, 0);
        this._hasSmoothedPose = true;
      } else {
        const isFreshLandDrop = this.landImpactPose > 0.03 && this._landImpactVel > 0.5;
        const planting = (pose === 'hard_stop' || pose === 'pivot_whip') && this.actionPoseTimer < 0.16;
        const pelvisOmega = this.unarmed.move || this.scytheWeight ? 46 : isFreshLandDrop || planting ? 38.0 : (this._transitionBlendTimer > 0 ? 18.0 : 26.0);
        const rPx = _stepSpring(this._smoothedPelvisPos.x, this._pelvisPosVel.x, targetPelvisX, pelvisOmega, h);
        this._smoothedPelvisPos.x = rPx.x;
        this._pelvisPosVel.x = clamp(rPx.v, -25.0, 25.0);
        const rPy = _stepSpring(this._smoothedPelvisPos.y, this._pelvisPosVel.y, targetPelvisY, pelvisOmega, h);
        this._smoothedPelvisPos.y = rPy.x;
        this._pelvisPosVel.y = clamp(rPy.v, -35.0, 35.0);
        const rPz = _stepSpring(this._smoothedPelvisPos.z, this._pelvisPosVel.z, targetPelvisZ, this.unarmed.move ? 46 : 26.0, h);
        this._smoothedPelvisPos.z = clamp(rPz.x, -0.10 * SCALE, 0.18 * SCALE);
        this._pelvisPosVel.z = clamp(rPz.v, -24.0, 24.0);
      }

      pelvisBone.position.copy(this._smoothedPelvisPos);
      // Rotate the tucked body about the travel axis, outside the joint springs.
      // A complete revolution returns to identity before the counter window.
      if (this.actionPoseType === 'dodge_roll' && !isFP) {
        const turn = smoothstep(.025, .73, this.actionPoseTimer / ROLL_TIME);
        this._rollAxis.set(this.actionPosePitch, 0, this.actionPoseLateral).normalize();
        this._rollAngle = turn < 1 && this._rollAxis.lengthSq() > 0 ? _wrapAngle(turn * Math.PI * 2) : 0;
      } else if (this._rollAngle) {
        // A jump or hit can interrupt the turn. Release the remaining tilt
        // over several frames without delaying the actual takeoff.
        const release = Math.min(Math.abs(this._rollAngle), 22 * h);
        this._rollAngle = isFP ? 0 : this._rollAngle - Math.sign(this._rollAngle) * release;
      }
      if (this._rollAngle) {
        pelvisBone.quaternion.premultiply(_q1.setFromAxisAngle(this._rollAxis, this._rollAngle));
      }

      // Floor penetration safety (grounded only): skip expensive full-skeleton updateMatrixWorld(true) when fully airborne
      if (groundWeight > 0.002) {
        skel.updateMatrixWorld(true);
        const footLBone = skel.getBone('footL');
        const footRBone = skel.getBone('footR');
        const footLY = footLBone ? _v1.setFromMatrixPosition(footLBone.matrixWorld).y : skel.root.position.y + 0.1 * SCALE;
        const footRY = footRBone ? _v2.setFromMatrixPosition(footRBone.matrixWorld).y : skel.root.position.y + 0.1 * SCALE;
        let lowestY = Math.min(footLY, footRY);
        if (
          this.slidePoseWeight > 0.05 ||
          this.actionPoseType === 'hard_stop' ||
          this.actionPoseType === 'pivot_whip' ||
          this.actionPoseType === 'ground_grip' ||
          isEvading(this.actionPoseType) || this.actionPoseType === 'break_fall_roll'
        ) {
          const shinLBone = skel.getBone('shinL');
          const shinRBone = skel.getBone('shinR');
          if (shinLBone && shinRBone) {
            const kneeLY = _v3.setFromMatrixPosition(shinLBone.matrixWorld).y;
            const kneeRY = _v4.setFromMatrixPosition(shinRBone.matrixWorld).y;
            lowestY = Math.min(lowestY, kneeLY - 0.05 * SCALE, kneeRY - 0.05 * SCALE);
          }
        }
        if (this._rollAngle) {
          const headY = _v3.setFromMatrixPosition(skel.getBone('head').matrixWorld).y;
          lowestY = Math.min(lowestY, headY - 0.23 * SCALE);
          this.smoothPelvisSafetyLift = Math.max(this.smoothPelvisSafetyLift, skel.root.position.y - lowestY);
        }
        const lowestFootY = lowestY - skel.root.position.y;
        const targetSafetyLift = Math.max(0, 0.04 * SCALE - lowestFootY) * groundWeight;
        const liftBlend = 1.0 - Math.exp(-16.0 * h);
        this.smoothPelvisSafetyLift += (targetSafetyLift - this.smoothPelvisSafetyLift) * liftBlend;
        pelvisBone.position.y += this.smoothPelvisSafetyLift;
      } else {
        this.smoothPelvisSafetyLift *= Math.exp(-16.0 * h);
        if (this.smoothPelvisSafetyLift < 0.0005) this.smoothPelvisSafetyLift = 0.0;
        pelvisBone.position.y += this.smoothPelvisSafetyLift;
      }
      if (this.unarmed.weight > 0.01 && !isEvading(this.actionPoseType)) {
        settleUnarmedPose(this, physics, h);
      } else if (this.unarmed.blend.ready) {
        this.unarmed.blend.reset();
      }
    } else {
      this.unarmed.blend.reset();
      // 6. Update GetUp recovery: let GetUpController drive the rising pelvis trajectory directly
      // and keep live inertialization pose synced so standing-up completion melts seamlessly into idle/run!
      this.getUp.update(dt, Boolean(this._getUpUrgentInput));
      this._getUpUrgentInput = false;
      // Continue the actual stand-up velocity into FK, including an early
      // scramble. Ignore the initial rebase and bound Euler wrap crossings.
      const invH = this.getUp.progress > 0.6 && h > 0 ? 1 / Math.max(h, 0.004) : 0;
      if (pelvisBone) {
        this._pelvisPosVel.subVectors(pelvisBone.position, this._smoothedPelvisPos)
          .multiplyScalar(invH).clampLength(0, 1.8 * SCALE);
        this._smoothedPelvisPos.copy(pelvisBone.position);
      }
      const slots = this._boneSlots;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (!slot.bone) continue;
        const r = slot.bone.rotation;
        for (let k = 0; k < 3; k++) {
          const angle = k === 0 ? r.x : k === 1 ? r.y : r.z;
          slot.liveVel[k] = clamp(_wrapAngle(angle - slot.liveAngle[k]) * invH, -6, 6);
          slot.prevTarget[k] = slot.liveAngle[k] = angle;
          slot.offset[k] = slot.offsetVel[k] = 0;
        }
      }
      this._hasSmoothedPose = true;
    }
  }

  /**
   * Evaluates ground locomotion pose (walk, sprint, strafe, backward, landing absorption) into P.
   * Extracted from update() so V8 TurboFan compiles both update() and _evalGroundPose() cleanly.
   * @private
   */
  _evalGroundPose(
    P, physics, runRatio, strideAmp, w, fw, sw, strafeDir, c,
    effectiveDirForward, retreat, jumpCompressFactor, landAbsorb, nodWave, swayWave, bobFactor,
    flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw
  ) {
    const sinPhase = Math.sin(this.theta);
    const legAmp = 0.5 + runRatio;
    const isFP = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'FIRST_PERSON');
    // Phase-lock walking arms, pelvis yaw & chest counter-twist directly to FootIK's real world-locked feet
    // so arms NEVER drift in-phase with the same-side leg! (Smoothly blends back to theta for sprint/puppets)
    const footSyncW = clamp(this._footIkStrideBlend * (1.0 - runRatio) * fw * (1 - retreat), 0.0, 1.0);
    const walkDrivePhase = lerp(sinPhase, this._footIkStrideSplit, footSyncW);

    for (let si = 0; si < 2; si++) {
      const sInfo = _SIDES_GROUND[si];
      const side = sInfo.side;
      const phaseOffset = sInfo.phaseOffset;
      const sideSign = sInfo.sideSign;
      const th = this.theta + phaseOffset;
      const sinTh = Math.sin(th);
      // 2nd-harmonic asymmetric gait wave: stronger sustained rear push-off + crisper forward recovery whip
      const gaitSkew = lerp(0.14, 0.22, runRatio);
      const asymTh = (sinTh + gaitSkew * Math.sin(2.0 * th - 0.55)) / (1.0 + gaitSkew * 0.72);
      const baseSwing = strideAmp * asymTh * w;
      const isLead = (sideSign * strafeDir) > 0;
      // Foot-synced arm swing wave (+1 = ipsilateral leg forward -> arm swings back +X; -1 = arm swings forward -X)
      const armPhase = sideSign * walkDrivePhase;

      let fwdArmSwing = 0;
      let fwdArmAbduction = 0;
      let fwdElbowFlex = 0;

      {
        const effectiveArmRunRatio = this.previewSprintStance ? 1.0 : runRatio;
        // Composed 3P katana-hand carriage: right sword arm swings slightly calmer with clean thigh clearance
        const is3pSwordHand = (!isFP && side === 'R');
        const swordHandScale = is3pSwordHand ? lerp(0.66, 1.0, effectiveArmRunRatio) : 1.0;
        const swordHandPitchBias = is3pSwordHand ? (0.04 * (1.0 - effectiveArmRunRatio)) : 0.0;
        const swordHandAbdBias = is3pSwordHand ? (0.032 * (1.0 - effectiveArmRunRatio)) : 0.0;
        const swordHandElbowBias = is3pSwordHand ? (0.07 * (1.0 - effectiveArmRunRatio)) : 0.0;

        const walkArm = (this.walkForwardTuning.armSwing * armPhase * swordHandScale * w * effectiveDirForward) + swordHandPitchBias;
        const shinobiArm = this.sprintTuning.armPitch + 0.16 * sinTh * sideSign;
        const isOutsideArm = (this._sprintCarveRoll * sideSign) > 0;
        const carveArmFlare = Math.abs(this._sprintCarveRoll) * (isOutsideArm ? 0.55 : -0.18) * effectiveArmRunRatio;
        fwdArmSwing = lerp(walkArm, shinobiArm, effectiveArmRunRatio);
        fwdArmAbduction = sideSign * (lerp(this.walkForwardTuning.armAbduction + swordHandAbdBias, this.sprintTuning.armAbduction, effectiveArmRunRatio) + 0.025 * Math.abs(fwdArmSwing) + carveArmFlare);
        // Natural walk elbow cadence: bends gently on forward arm swing (armPhase < 0), relaxes straighter on backswing
        const walkForwardArmBend = Math.max(0, -armPhase) * 0.15 * w * (1.0 - effectiveArmRunRatio) * swordHandScale;
        fwdElbowFlex = lerp(this.walkForwardTuning.elbowFlex + swordHandElbowBias, this.sprintTuning.elbowFlex, effectiveArmRunRatio) + walkForwardArmBend + 0.15 * Math.max(0, sinTh) * effectiveArmRunRatio + Math.sin(this.time * 2.0 + (sideSign * 0.4)) * 0.03 * (1 - w);
      }

      fwdArmSwing = lerp(fwdArmSwing, this.walkBackwardTuning.armSwing * sinTh * w * effectiveDirForward, retreat);
      fwdArmAbduction = lerp(fwdArmAbduction, sideSign * 0.16, retreat);
      fwdElbowFlex = lerp(fwdElbowFlex, this.walkBackwardTuning.elbowFlex, retreat);

      const strafeArmPitch = isLead ? this.strafeTuning.leadArmPitch : this.strafeTuning.trailArmPitch;
      const strafeArmRoll = sideSign * (isLead ? this.strafeTuning.leadArmRoll : this.strafeTuning.trailArmRoll);
      const strafeArmYaw = isLead ? -0.18 * sideSign : 0.12 * sideSign;
      const strafeElbow = isLead
        ? (this.strafeTuning.leadElbowFlex + 0.20 * Math.sin(th * 2.0))
        : (this.strafeTuning.trailElbowFlex + 0.15 * Math.cos(th * 2.0));

      const jumpArmWindup = this.jumpTuning.jumpArmWindup * jumpCompressFactor;
      const heavyLandBrace = Math.max(0, landAbsorb - 0.35);
      const landArmPitch = (sideSign > 0)
        ? (-0.16 * landAbsorb - 0.65 * heavyLandBrace)
        : (0.12 * landAbsorb + 0.30 * heavyLandBrace);
      const landArmRoll = sideSign * (0.24 * landAbsorb + 0.32 * heavyLandBrace);
      const landElbowFlex = 0.28 * landAbsorb + 0.25 * heavyLandBrace;
      const armInertiaScale = (isFP ? 0.0 : 1.0) * (1.0 - runRatio * 0.65) * (1.0 - this.slidePoseWeight) * (1.0 - this.tpAttackWeight * 0.85);
      const turnArmYawLag = clamp(-this._smoothYawVel * 0.018, -0.20, 0.20) * armInertiaScale;
      const turnArmOutFlare = sideSign * clamp(Math.abs(this._smoothYawVel) * 0.012, 0.0, 0.14) * armInertiaScale;
      const armPitch = lerp(fwdArmSwing, strafeArmPitch, sw) + jumpArmWindup + landArmPitch;
      const armYaw = lerp(0, strafeArmYaw, sw) + turnArmYawLag;
      const armRoll = lerp(fwdArmAbduction, strafeArmRoll, sw) + landArmRoll + turnArmOutFlare;
      const elbowFlex = lerp(fwdElbowFlex, strafeElbow, sw) + 0.22 * jumpCompressFactor + landElbowFlex;

      const walkThighPitch = baseSwing * effectiveDirForward * fw;
      // Sprint thigh centered forward (+0.22 rad) with 0.94 rad sweep -> [-1.16 rad high knee drive, +0.72 rad push-off]
      // Stays cleanly inside human [-120°, +55°] hip limits with zero flat-clipping!
      const sprintThighPitch = (0.94 * asymTh + 0.22) * w * effectiveDirForward * fw;
      const thighPitch = lerp(walkThighPitch, sprintThighPitch, runRatio * (1 - retreat));
      const fwdThighLift = lerp(0.0, this.sprintTuning.fwdThighLift * 0.45, runRatio) * Math.max(0, sinTh) * w * fw;

      const strafeSwing = this.strafeTuning.strideWidth * sinTh * w * sw;
      const baseStanceRoll = (isLead ? this.strafeTuning.stanceRoll : -0.05) * sideSign * sw;
      const carveThighRoll = -this._sprintCarveRoll * 0.18;
      const thighRoll = (strafeDir * strafeSwing) + baseStanceRoll + carveThighRoll;

      let kneeFlex = 0;
      {
        // C1-smooth walk knee (zero jump across sinTh = 0)
        const swingPhase = Math.max(0, sinTh);
        const stanceLoad = Math.pow(Math.max(0, -Math.cos(th)), 1.6);
        const walkKnee = (
          (0.10 * w) +
          (swingPhase * this.walkForwardTuning.kneeFlex * w) +
          (Math.pow(Math.max(0, Math.cos(th - 0.35)), 1.5) * this.walkForwardTuning.heelTuck * 0.45 * w) +
          (stanceLoad * this.walkForwardTuning.stanceFlex * 0.42 * w)
        ) * fw;

        // C-infinity smooth sprinter knee (ZERO discontinuity across entire 2*PI cycle!):
        // - Recovery heel-tuck (th ≈ 0.15*PI): ~1.78 rad (102°) crisp heel fold behind glute
        // - Front knee drive (th = 0.5*PI):    ~1.48 rad (85°) athletic high knee
        // - Mid-stance strike (th = PI):       ~0.52 rad (30°) weight-bearing load
        // - Rear toe-off (th ≈ 1.45*PI):       ~0.26 rad (15°) powerful push-off extension
        const sprintKnee = clamp(
          0.92 + 0.72 * Math.cos(th - 0.35) + 0.34 * sinTh + 0.24 * Math.pow(Math.max(0, -Math.cos(th)), 2.0),
          0.20,
          2.15
        ) * w * fw;

        const strafeKneeLift = this.strafeTuning.kneeLift * swingPhase * sw;
        const backKnee = (0.055 + (sinTh > 0 ? this.walkBackwardTuning.kneeFlex :
          this.walkBackwardTuning.stanceFlex) * Math.abs(sinTh) * fw) * w;
        kneeFlex = lerp(lerp(walkKnee, sprintKnee, runRatio), backKnee, retreat) + strafeKneeLift;
      }
      const coilKnee = 0.32 * (physics.startupCoilRatio ?? 0);
      const skidKnee = 0.42 * (physics.skidRatio ?? 0);
      const jumpSquatKnee = this.jumpTuning.jumpKneeSquat * jumpCompressFactor;
      const landKneeCushion = Math.min(1.55, landAbsorb * 1.48) * (1.0 - runRatio * 0.50);
      kneeFlex += (2.0 * c) + (0.15 * sw) + coilKnee + skidKnee + jumpSquatKnee + landKneeCushion;

      const footRoll = -thighRoll * 0.85;

      let turnKneeFlex = 0;
      let turnThighPitch = 0;
      let turnThighRoll = 0;
      let turnFootRoll = 0;

      if (physics.isTurningInPlace && w < 0.25) {
        const turnLeadSide = physics.turnInPlaceDir > 0 ? 'R' : 'L';
        const isTurnLead = side === turnLeadSide;
        const turnPhase = (physics.turnInPlaceTime ?? 0) * 16.0;
        const turnSin = Math.sin(turnPhase + (isTurnLead ? 0 : Math.PI));

        if (turnSin > 0) {
          turnKneeFlex = 0.35 * turnSin;
          turnThighPitch = -0.10 * turnSin;
          turnThighRoll = sideSign * (isTurnLead ? 0.08 : -0.04) * turnSin;
          turnFootRoll = -turnThighRoll * 0.85;
        }
      }

      const landThighFold = Math.min(0.88, landAbsorb * 0.78) * (1.0 - runRatio * 0.50);
      // Anatomically accurate C-infinity ankle pitch (within [-20°, +45°] limits):
      // - Negative X = dorsiflexion (toes UP preparing for strike)
      // - Positive X = plantarflexion (toes pushing DOWN/BACK on rear toe-off!)
      let footPitch = 0;
      {
        const walkFoot = clamp(
          (thighPitch + c + landThighFold - (kneeFlex + turnKneeFlex)) * 0.75 + (-0.18 * sinTh * w * fw),
          -0.30,
          0.55
        );
        // Smooth sprint ankle:
        // Front drive (sinTh=+1): -0.26 rad (-15° dorsiflexed ready to strike)
        // Ground strike (cosTh=-1): +0.22 rad (+13° forefoot contact flat against ground)
        // Rear toe-off (sinTh=-1): +0.54 rad (+31° explosive plantarflexion push-off!)
        // Recovery tuck (cosTh=+1): +0.06 rad (+3° clean relaxed boot)
        const sprintFoot = clamp(
          (0.14 - 0.40 * sinTh - 0.08 * Math.cos(th)) * w * fw,
          -0.30,
          0.68
        );
        const backToe = this.walkBackwardTuning.toeReach * sinTh * w * fw;
        const backFoot = clamp((thighPitch + c + landThighFold - (kneeFlex + turnKneeFlex)) * 0.55 + backToe, -0.32, 0.68);
        footPitch = lerp(lerp(walkFoot, sprintFoot, runRatio), backFoot, retreat);
      }

      // Upgraded Ronin Stealth Crouch overlay: asymmetric low predator stance, staggered boots,
      // sleek rearward horizontal katana carry (keeps blade off turf), and poised low off-hand!
      const crouchNorm = clamp(c / 0.40, 0.0, 1.0) * (1.0 - this.slidePoseWeight);
      const armCrouch = clamp(this._chestCrouch / 0.40, 0, 1) * (1 - this.slidePoseWeight);
      const crouchIdle = crouchNorm * (1.0 - w * 0.72);
      let finalThighX = -(thighPitch + fwdThighLift + c + landThighFold) + turnThighPitch;
      let finalThighZ = thighRoll + turnThighRoll;
      let finalShinX = kneeFlex + turnKneeFlex;
      let finalFootX = footPitch;
      let finalArmX = armPitch;
      let finalArmY = armYaw;
      let finalArmZ = armRoll;
      let finalFarmX = -elbowFlex;

      if (crouchNorm > 0.001 || armCrouch > 0.001) {
        if (side === 'L') {
          // Front braced crouching leg (staggered forward when stationary, smooth low prowl when moving)
          finalThighX = lerp(finalThighX, -0.78, crouchIdle * 0.85) - 0.18 * crouchNorm * w;
          finalThighZ += 0.10 * crouchNorm;
          finalShinX = lerp(finalShinX, 1.14, crouchIdle * 0.82) + 0.16 * crouchNorm * w;
          finalFootX = lerp(finalFootX, -0.22, crouchIdle * 0.75);
          // Off-hand poised low & forward near front knee (stalking balance)
          finalArmX = lerp(finalArmX, -0.54, armCrouch * 0.78);
          finalArmY = lerp(finalArmY, 0.24, armCrouch * 0.72);
          finalArmZ = lerp(finalArmZ, 0.34, armCrouch * 0.78);
          finalFarmX = lerp(finalFarmX, -1.04, armCrouch * 0.80);
        } else {
          // Rear dropped samurai anchor leg (coiled ready to spring into sprint or slash!)
          finalThighX = lerp(finalThighX, 0.24, crouchIdle * 0.85) - 0.12 * crouchNorm * w;
          finalThighZ -= 0.14 * crouchNorm;
          finalShinX = lerp(finalShinX, 1.32, crouchIdle * 0.85) + 0.14 * crouchNorm * w;
          finalFootX = lerp(finalFootX, 0.34, crouchIdle * 0.75);
          // Katana arm swept sleekly back & slightly wide parallel to earth (classic Iaido stealth carry)
          finalArmX = lerp(finalArmX, 0.62, armCrouch * 0.82);
          finalArmY = lerp(finalArmY, -0.24, armCrouch * 0.78);
          finalArmZ = lerp(finalArmZ, -0.50, armCrouch * 0.82);
          finalFarmX = lerp(finalFarmX, -0.36, armCrouch * 0.80);
        }
      }

      this._setPoseAngle(P, sInfo.thigh, finalThighX, 0, finalThighZ);
      this._setPoseAngle(P, sInfo.shin, finalShinX);
      this._setPoseAngle(P, sInfo.foot, finalFootX, 0, footRoll + turnFootRoll);

      this._setPoseAngle(P, sInfo.uarm, finalArmX, finalArmY, finalArmZ);
      this._setPoseAngle(P, sInfo.farm, finalFarmX);
    }

    const chestDrop = clamp(this._chestCrouch / 0.40, 0, 1) * (1 - this.slidePoseWeight);
    const crouchStanceNorm = clamp(c / 0.40, 0.0, 1.0) * (1.0 - this.slidePoseWeight);
    const strafeCrouch = this.strafeTuning.crouchDrop * sw;
    const strafePelvisYaw = this.strafeTuning.pelvisYaw * strafeDir * sw;

    const drive = w * Math.max(0, effectiveDirForward) * fw;
    const pelvisRunTilt = lerp(this.walkForwardTuning.pelvisTilt, this.sprintTuning.pelvisRunTilt, runRatio) * drive;
    const nod = nodWave * 0.015 * w * bobFactor;
    const pelvisPitch = nod + (pelvisRunTilt + crouchStanceNorm * (0.18 - nod * 0.55)) * (1 - retreat);
    const leanForward = lerp(this.walkForwardTuning.spineLean, this.sprintTuning.spineLean, runRatio) * drive +
      this.walkBackwardTuning.spineLean * w * fw * retreat + strafeCrouch + chestDrop * 0.38;

    // Anatomically accurate pelvis rotation: in right-handed (+X Left, +Y Up, +Z Fwd),
    // NEGATIVE Y advances Left hip (+X) forward when Left leg steps forward (walkDrivePhase > 0)!
    const crouchPelvisYaw = -0.32 * crouchStanceNorm * (1.0 - w * 0.45);
    const gaitPelvisYaw = (-lerp(0.088, 0.150, runRatio) * legAmp * walkDrivePhase * w * effectiveDirForward * fw) + strafePelvisYaw + crouchPelvisYaw;
    const pelvisYaw = gaitPelvisYaw + this._turnPelvisLag;
    // Natural pelvic list: hip subtly elevates on planted support side while swing hip drops ~1.5°; spine counter-levels shoulders!
    const fkPelvisRoll = (lerp(0.024, 0.048, runRatio) * Math.cos(this.theta) * w * fw * bobFactor) + (swayWave * lerp(0.012, 0.024, runRatio) * w * bobFactor);
    const ikPelvisRoll = this._footIkStanceSide * 0.026 * w * fw * bobFactor;
    const pelvisRoll = lerp(fkPelvisRoll, ikPelvisRoll, footSyncW) + (this._sprintCarveRoll * 0.55) + (this._turnBankRoll * 0.35) + (0.06 * crouchStanceNorm);
    // Ribcage counter-rotates cleanly past neutral (-1.35x gaitPelvisYaw) so shoulders track counter-swinging arms,
    // while _turnSpineLocal twists chest proactively INTO turns ahead of the trailing pelvis!
    const spineTwist = -1.35 * gaitPelvisYaw - clamp(this._sprintHeadingOffset * 0.22, -0.26, 0.26) + (0.22 * crouchStanceNorm * (1.0 - w * 0.45));
    const spineCounterRoll = -lerp(0.0, ikPelvisRoll * 0.80, footSyncW);
    const breathing = Math.sin(this.time * (1.8 + crouchStanceNorm * 0.7)) * (0.012 + crouchStanceNorm * 0.010) * (1 - w);

    const startupHunch = (physics.options?.startupLean ?? 0.30) * (physics.startupCoilRatio ?? 0) * (1 + 0.35 * this._sprintPosture);
    const skidBrace = -0.16 * (physics.skidRatio ?? 0);
    const jumpSquatLean = 0.16 * jumpCompressFactor;
    const landPelvisLean = Math.min(0.22, landAbsorb * 0.14);
    const landSpineLean = Math.min(0.52, landAbsorb * 0.42);
    // Progressive sprinter-coil forward gather while holding charged dash on ground
    const launchChargeW = (this.player?.launchAbility?.isCharging && physics.grounded)
      ? clamp(this.player.launchAbility.chargeRatio || 0, 0.0, 1.0)
      : 0.0;
    const chargePelvisLean = 0.18 * launchChargeW;
    const chargeSpineLean = 0.32 * launchChargeW;
    const totalSpinePitch = leanForward + chargeSpineLean + this.accelPitch + this.strideNod + (this._strideDrivePitch * 0.65 * fw) + flinch.x + breathing + gazeSpinePitch + startupHunch + skidBrace + jumpSquatLean + landSpineLean;
    const totalSpineTwist = spineTwist + gazeSpineYaw + this._turnSpineLocal;
    const totalSpineRoll = this.bankRoll + spineCounterRoll + (this._sprintCarveRoll * 0.45) + (this._turnBankRoll * 0.65) + (this.strideRoll * (1.0 - footSyncW * 0.6)) + flinch.z;

    this._setPoseAngle(P, 'pelvis', pelvisPitch + chargePelvisLean + (this._strideDrivePitch * 0.45 * fw) + landPelvisLean, pelvisYaw, pelvisRoll);
    this._setPoseAngle(P, 'spine', totalSpinePitch, totalSpineTwist, totalSpineRoll);

    const carveHeadYaw = -clamp(this._sprintHeadingOffset * 0.48, -0.58, 0.58);
    // Counter-stabilize pelvis + spine so head remains effortlessly horizon-level (zero stiff chin-up over-correction!)
    const headCounterPelvis = (pelvisPitch + chargePelvisLean * 0.7) * lerp(0.95, 0.45, runRatio);
    const headCounterSpine = (leanForward + chargeSpineLean * 0.85 + landSpineLean * 0.65) * lerp(0.95, this.sprintTuning.headStabilize, runRatio);
    const headPitch = -(headCounterPelvis + headCounterSpine) - this.accelPitch * 0.45 + this.strideNod * 0.35 + flinch.x * 1.4 + gazeHeadPitch;
    const headYaw = -(gaitPelvisYaw + spineTwist) * 0.85 + carveHeadYaw + gazeHeadYaw + this._turnHeadLocal;
    const headRoll = -(pelvisRoll + totalSpineRoll + this._sprintCarveRoll * 0.40) * 0.72;
    this._setPoseAngle(P, 'head', headPitch, headYaw, headRoll);
  }

  /**
   * Evaluates ground power-slide & brake-skid pose and blends it smoothly into groundPose P.
   * Extracted from update() so V8 TurboFan compiles update() to unboxed zero-GC machine code.
   * @private
   */
  _evalSlidePose(P, targetForward, targetLateral, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw) {
    const tt = this.trajectoryTuning;
    const S = this.slidePose;
    const pWeight = this.powerSlideWeight;
    const sWeight = this.skidBrakeWeight;
    const denomW = Math.max(0.001, pWeight + sWeight * 0.90);
    const powerMix = clamp(pWeight / denomW, 0.0, 1.0);
    const slideSide = this.activeSlideSide;

    const groundSlip = Math.atan2(targetLateral, Math.max(2.5, Math.abs(targetForward)));
    const groundLatBank = -clamp(targetLateral / 20.0, -1.0, 1.0) * 0.24;
    const impSlidePitch = clamp(-this._impFwd * 0.12, -0.18, 0.18);
    const impSlideRoll = clamp(-this._impLat * 0.14, -0.22, 0.22);

    const slidePelvisPitch = lerp(-0.18, -tt.groundSlideLeanBack, powerMix) + (this._smoothSlopePitch * 0.78) + impSlidePitch;
    const slidePelvisYaw = (slideSide * lerp(0.38, tt.groundSlideYaw, powerMix)) + clamp(groundSlip * 0.28, -0.32, 0.32);
    const slidePelvisRoll = (slideSide * lerp(0.06, 0.14, powerMix)) + (this._smoothSlopeRoll * 0.60) + groundLatBank + impSlideRoll;
    this._setPoseAngle(S, 'pelvis', slidePelvisPitch, slidePelvisYaw, slidePelvisRoll);

    const slideSpinePitch = lerp(-0.12, 0.32, powerMix) - (this._smoothSlopePitch * 0.22) + flinch.x + gazeSpinePitch * 0.4;
    const slideSpineYaw = -slidePelvisYaw * 0.65 + gazeSpineYaw * 0.5;
    const slideSpineRoll = -slidePelvisRoll * 0.35 + flinch.z;
    this._setPoseAngle(S, 'spine', slideSpinePitch, slideSpineYaw, slideSpineRoll);

    this._setPoseAngle(
      S,
      'head',
      -(slidePelvisPitch + slideSpinePitch) * 0.74 + gazeHeadPitch,
      -slideSpineYaw * 0.55 + gazeHeadYaw,
      -(slidePelvisRoll + slideSpineRoll) * 0.68
    );

    for (let i = 0; i < 2; i++) {
      const item = _AIR_SIDES_STANDING[i];
      const sideSign = item.sideSign;
      const isLead = (sideSign === slideSide);

      if (isLead) {
        const lThighX = lerp(-0.56, -0.78, powerMix);
        const lThighZ = sideSign * lerp(0.14, 0.12, powerMix);
        const lShinX = lerp(0.46, 0.24, powerMix);
        const lFootX = lerp(-0.28, -0.26, powerMix);
        this._setPoseAngle(S, item.thigh, lThighX, 0, lThighZ);
        this._setPoseAngle(S, item.shin, lShinX);
        this._setPoseAngle(S, item.foot, lFootX, 0, -lThighZ * 0.6);

        this._setPoseAngle(S, item.uarm, lerp(-0.20, -0.36, powerMix), -sideSign * 0.18, sideSign * lerp(0.75, 0.52, powerMix));
        this._setPoseAngle(S, item.farm, lerp(-0.58, -0.82, powerMix));
      } else {
        const tThighX = lerp(0.34, 0.08, powerMix);
        const tThighZ = sideSign * lerp(0.20, 0.42, powerMix);
        const tShinX = lerp(0.78, 1.72, powerMix);
        const tFootX = lerp(-0.14, 0.32, powerMix);
        this._setPoseAngle(S, item.thigh, tThighX, 0, tThighZ);
        this._setPoseAngle(S, item.shin, tShinX);
        this._setPoseAngle(S, item.foot, tFootX, 0, -tThighZ * 0.4);

        this._setPoseAngle(S, item.uarm, lerp(0.42, 0.58, powerMix), sideSign * 0.15, sideSign * lerp(0.82, 0.72, powerMix));
        this._setPoseAngle(S, item.farm, lerp(-0.44, -0.24, powerMix));
      }
    }

    const slRaw = this.slidePoseWeight;
    const slW = slRaw * slRaw * (3.0 - 2.0 * slRaw);
    const defs = this.definitions;
    for (let di = 0, dLen = defs.length; di < dLen; di++) {
      const dName = defs[di].name;
      const dst = P[dName];
      const src = S[dName];
      dst[0] = lerp(dst[0], src[0], slW);
      dst[1] = lerp(dst[1], src[1], slW);
      dst[2] = lerp(dst[2], src[2], slW);
    }
  }

  /**
   * Evaluates separated airborne jump poses (sprint hurdle, walk hop, standing tuck).
   * @private
   */
  _evalAirPose(Q, v, jumpSpeed, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw) {
    const riseRatio = clamp(v.y / jumpSpeed, 0, 1);
    const fallRatio = clamp(-v.y / (jumpSpeed * 1.15), 0, 1);
    const takeoffMode = this._takeoffState;

    if (takeoffMode === 'sprint') {
      for (let i = 0; i < 2; i++) {
        const item = _AIR_SIDES_HURDLE[i];
        const sideSign = item.sideSign;
        const isLead = (this.leadLegSwap === item.swapMatch);
        const airThighPitch = isLead
          ? lerp(this.jumpTuning.sprintLeadThigh * (0.65 + 0.35 * riseRatio), 0.55, fallRatio * 0.45)
          : lerp(this.jumpTuning.sprintTrailThigh * (0.75 + 0.25 * riseRatio), -0.15, fallRatio * 0.45);
        const airKneeFlex = isLead
          ? lerp(this.jumpTuning.sprintLeadKnee * (0.70 + 0.30 * riseRatio), 0.72, fallRatio * 0.55)
          : lerp(this.jumpTuning.sprintTrailKnee * (1.0 - 0.35 * riseRatio), 0.55, fallRatio * 0.40);
        const airFootPitch = isLead ? lerp(0.20, -0.10, fallRatio) : lerp(-0.35, 0.05, fallRatio);

        this._setPoseAngle(Q, item.thigh, -airThighPitch, 0, sideSign * 0.08);
        this._setPoseAngle(Q, item.shin, airKneeFlex);
        this._setPoseAngle(Q, item.foot, airFootPitch);
        this._setPoseAngle(Q, item.uarm, lerp(this.jumpTuning.sprintArmPitch, 0.35, fallRatio * 0.4), 0, sideSign * this.jumpTuning.sprintArmRoll);
        this._setPoseAngle(Q, item.farm, lerp(-0.35, -0.55, fallRatio * 0.5));
      }
      this._setPoseAngle(Q, 'pelvis', lerp(0.15, 0.06, fallRatio), this._turnPelvisLag * 0.55, this._turnBankRoll * 0.35);
      this._setPoseAngle(Q, 'spine', lerp(this.jumpTuning.sprintSpineLean, 0.42, fallRatio * 0.4) + flinch.x + gazeSpinePitch * 0.5, gazeSpineYaw * 0.5 + this._turnSpineLocal * 0.55, flinch.z + this._turnBankRoll * 0.55);
      this._setPoseAngle(Q, 'head', -this.jumpTuning.sprintSpineLean * 0.75 + gazeHeadPitch, gazeHeadYaw * 0.5 + this._turnHeadLocal * 0.65, -this._turnBankRoll * 0.60);
    } else if (takeoffMode === 'walk') {
      for (let i = 0; i < 2; i++) {
        const item = _AIR_SIDES_HURDLE[i];
        const sideSign = item.sideSign;
        const isLead = (this.leadLegSwap === item.swapMatch);
        const airThighPitch = isLead
          ? lerp(this.jumpTuning.walkLeadThigh * (0.50 + 0.50 * riseRatio), 0.28, fallRatio * 0.5)
          : lerp(this.jumpTuning.walkTrailThigh * (0.50 + 0.50 * riseRatio), -0.10, fallRatio * 0.5);
        const airKneeFlex = Math.max(0.18, this.jumpTuning.walkKneeFlex * (0.60 + 0.40 * riseRatio) - (0.32 * fallRatio));
        const airFootPitch = isLead ? lerp(0.15, -0.06, fallRatio) : lerp(-0.18, 0.04, fallRatio);

        this._setPoseAngle(Q, item.thigh, -airThighPitch, 0, sideSign * 0.08);
        this._setPoseAngle(Q, item.shin, airKneeFlex);
        this._setPoseAngle(Q, item.foot, airFootPitch);
        this._setPoseAngle(Q, item.uarm, this.jumpTuning.walkArmRaise * riseRatio - 0.12 * fallRatio, 0, sideSign * lerp(0.35, 0.48, fallRatio));
        this._setPoseAngle(Q, item.farm, -0.45);
      }
      this._setPoseAngle(Q, 'pelvis', 0.05 * (1.0 - fallRatio * 0.5), this._turnPelvisLag * 0.60, this._turnBankRoll * 0.35);
      this._setPoseAngle(Q, 'spine', this.jumpTuning.walkSpineLean * (1.0 - fallRatio * 0.25) + flinch.x + gazeSpinePitch * 0.5, gazeSpineYaw * 0.5 + this._turnSpineLocal * 0.60, flinch.z + this._turnBankRoll * 0.55);
      this._setPoseAngle(Q, 'head', -0.05 + gazeHeadPitch, gazeHeadYaw * 0.5 + this._turnHeadLocal * 0.70, -this._turnBankRoll * 0.60);
    } else {
      // The arms lead takeoff. Fold the legs after the push, carry the
      // tuck over the apex, then reach for contact on the way down.
      const fold = takeoffMode === 'standing' && !this._wasGrounded
        ? (1 - 0.75 * smoothstep(0.20, 0.95, riseRatio)) * (1 - smoothstep(0.10, 0.78, fallRatio))
        : 0;
      const tuck = lerp(0.24, this.jumpTuning.standingDualKnee, fold);
      for (let i = 0; i < 2; i++) {
        const item = _AIR_SIDES_HURDLE[i];
        const sideSign = item.sideSign;
        const lead = this.leadLegSwap === item.swapMatch ? 1 : -1;
        this._setPoseAngle(Q, item.thigh, -0.12 - (0.68 + lead * 0.18) * fold, 0, sideSign * (0.07 + 0.09 * fold));
        this._setPoseAngle(Q, item.shin, tuck - lead * 0.09 * fold);
        this._setPoseAngle(Q, item.foot, 0.16 * riseRatio - 0.14 * fold - 0.06 * fallRatio);
        const swing = this.jumpTuning.standingArmHeave * riseRatio + (lead * 0.24 - 0.14) * fold;
        this._setPoseAngle(Q, item.uarm, swing, 0, sideSign * (0.28 + 0.35 * fold + 0.21 * fallRatio));
        this._setPoseAngle(Q, item.farm, -0.32 - 0.38 * fold);
      }
      const lean = this.jumpTuning.standingSpineLean * riseRatio + 0.12 * fold + 0.08 * fallRatio;
      this._setPoseAngle(Q, 'pelvis', 0.06 * fold, this._turnPelvisLag * 0.60, this._turnBankRoll * 0.35);
      this._setPoseAngle(Q, 'spine', lean + flinch.x + gazeSpinePitch * 0.5, gazeSpineYaw * 0.5 + this._turnSpineLocal * 0.60, flinch.z + this._turnBankRoll * 0.55);
      this._setPoseAngle(Q, 'head', gazeHeadPitch - lean * 0.7, gazeHeadYaw * 0.5 + this._turnHeadLocal * 0.70, -this._turnBankRoll * 0.60);
    }

    // Airborne Ground-Grip / Break-Fall Ready Brace (holding C / Ctrl in mid-air):
    // Coils knees tight, leans torso ready to absorb impact, reaches off-hand downward toward ground,
    // and sweeps katana clear behind the right shoulder!
    const ab = this._airBraceBlend;
    if (ab > 0.005) {
      const bW = ab * 0.90;
      const pArr = Q.pelvis; pArr[0] = lerp(pArr[0], 0.34, bW); pArr[1] = lerp(pArr[1], -0.26, bW);
      const sArr = Q.spine;  sArr[0] = lerp(sArr[0], 0.46, bW); sArr[1] = lerp(sArr[1], 0.22, bW);
      const hArr = Q.head;   hArr[0] = lerp(hArr[0], -0.42, bW);
      const tL = Q.thighL; tL[0] = lerp(tL[0], -1.04, bW); tL[2] = lerp(tL[2], 0.14, bW);
      const sL = Q.shinL;  sL[0] = lerp(sL[0], 1.44, bW);
      const fL = Q.footL;  fL[0] = lerp(fL[0], -0.18, bW);
      const tR = Q.thighR; tR[0] = lerp(tR[0], -0.46, bW); tR[2] = lerp(tR[2], -0.16, bW);
      const sR = Q.shinR;  sR[0] = lerp(sR[0], 1.32, bW);
      const fR = Q.footR;  fR[0] = lerp(fR[0], 0.30, bW);
      const uL = Q.uarmL; uL[0] = lerp(uL[0], -0.96, bW); uL[2] = lerp(uL[2], 0.28, bW);
      const faL = Q.farmL; faL[0] = lerp(faL[0], -0.34, bW);
      const uR = Q.uarmR; uR[0] = lerp(uR[0], 0.78, bW); uR[1] = lerp(uR[1], -0.28, bW); uR[2] = lerp(uR[2], -0.76, bW);
      const faR = Q.farmR; faR[0] = lerp(faR[0], -0.36, bW);
    }
  }

  /**
   * Evaluates 3D sudden-motion air-slide & trajectory pose and blends it smoothly into airPose Q.
   * @private
   */
  _evalAirSlidePose(Q, airLat, flinch, gazeSpinePitch, gazeSpineYaw, gazeHeadPitch, gazeHeadYaw) {
    const tt = this.trajectoryTuning;
    const A = this.airSlidePose;
    const pitchScale = tt.airTrajectoryPitch;
    const bankScale = tt.airLateralBank;
    const legScale = tt.airLeadLegExtension;
    const armScale = tt.airArmSweep;
    const kick = this._impKickWeight;

    const climbW = clamp(this._smoothTrajPitch / 1.08, 0.0, 1.0);
    const diveW = clamp(-this._smoothTrajPitch / 1.08, 0.0, 1.0);
    const glideW = clamp(1.0 - Math.max(climbW, diveW), 0.0, 1.0);
    const backW = clamp(-this._smoothAirFwdSign, 0.0, 1.0);
    const leadSign = (this.leadLegSwap === 0) ? 1 : -1;

    const baseGlidePitch = lerp(0.42, -0.38, backW);
    const climbPitch = lerp(0.12, -0.22, climbW);
    const divePitch = lerp(0.45, 0.78, diveW);
    let airPelvisPitch = (baseGlidePitch * glideW + climbPitch * climbW + divePitch * diveW) * pitchScale;
    airPelvisPitch += clamp(this._impFwd * 0.22 - this._impUp * 0.14, -0.32, 0.32);
    airPelvisPitch = clamp(airPelvisPitch, -0.60, 0.92);

    let airPelvisRoll = (-clamp(airLat / 26.0, -1.0, 1.0) * 0.52 - clamp(this._impLat * 0.18, -0.30, 0.30)) * bankScale;
    airPelvisRoll = clamp(airPelvisRoll, -0.70, 0.70);

    const airPelvisYaw = clamp(this._smoothTrajSlip * 0.38, -0.42, 0.42) * bankScale + (leadSign * 0.20 * glideW);

    this.currentTrajPitch = airPelvisPitch;
    this.currentTrajBank = airPelvisRoll;
    this._setPoseAngle(A, 'pelvis', airPelvisPitch, airPelvisYaw, airPelvisRoll);

    const airSpinePitch = clamp(
      (lerp(0.42, 0.20, backW) * glideW - 0.14 * climbW + 0.46 * diveW) * pitchScale + flinch.x + gazeSpinePitch * 0.4,
      -0.32,
      0.74
    );
    const airSpineYaw = -airPelvisYaw * 0.55 + gazeSpineYaw * 0.5;
    const airSpineRoll = clamp((-clamp(airLat / 28.0, -1.0, 1.0) * 0.24) * bankScale + flinch.z, -0.38, 0.38);
    this._setPoseAngle(A, 'spine', airSpinePitch, airSpineYaw, airSpineRoll);

    this._setPoseAngle(
      A,
      'head',
      -(airPelvisPitch + airSpinePitch) * 0.68 + gazeHeadPitch,
      -airSpineYaw * 0.50 + gazeHeadYaw,
      -(airPelvisRoll + airSpineRoll) * 0.65
    );

    const latDriftNorm = clamp(airLat / 26.0, -1.0, 1.0);
    for (let i = 0; i < 2; i++) {
      const item = _AIR_SIDES_HURDLE[i];
      const sideSign = item.sideSign;
      const isLead = (this.leadLegSwap === item.swapMatch);
      const driftLegFlare = sideSign * (0.10 + 0.14 * Math.abs(latDriftNorm) * bankScale);

      if (isLead) {
        const leadThigh = (
          lerp(-0.96, -0.82, backW) * glideW +
          (-1.26) * climbW +
          (-0.42) * diveW
        ) * legScale - 0.16 * kick;
        const leadShin = (
          lerp(1.12, 0.44, backW) * glideW +
          1.62 * climbW +
          1.42 * diveW
        ) * clamp(legScale, 0.5, 1.3);
        const leadFoot = lerp(0.24, -0.22, backW) * glideW + 0.42 * climbW + 0.48 * diveW;

        this._setPoseAngle(A, item.thigh, leadThigh, 0, driftLegFlare);
        this._setPoseAngle(A, item.shin, leadShin);
        this._setPoseAngle(A, item.foot, leadFoot);
      } else {
        const trailThigh = (
          lerp(0.46, -0.26, backW) * glideW +
          0.48 * climbW +
          0.30 * diveW
        ) * legScale + 0.22 * kick;
        const trailShin = lerp(
          lerp(0.56, 0.96, backW) * glideW + 0.40 * climbW + 1.05 * diveW,
          0.16,
          kick * 0.80
        );
        const trailFoot = 0.50;

        this._setPoseAngle(A, item.thigh, trailThigh, 0, driftLegFlare);
        this._setPoseAngle(A, item.shin, trailShin);
        this._setPoseAngle(A, item.foot, trailFoot);
      }

      const armPitchBase = (
        lerp(0.66, -0.40, backW) * glideW +
        (isLead ? -0.32 : 0.58) * climbW +
        0.72 * diveW
      ) * armScale;
      const armRollBase = sideSign * (
        lerp(0.80, 0.64, backW) * glideW +
        0.62 * climbW +
        0.86 * diveW +
        0.20 * kick
      ) * armScale;
      const armElbow = lerp(-0.32, -0.74, backW * glideW + climbW * (isLead ? 0.55 : 0.0));

      this._setPoseAngle(A, item.uarm, armPitchBase, 0, armRollBase);
      this._setPoseAngle(A, item.farm, armElbow);
    }

    const asRaw = this.airSlideWeight;
    const asW = asRaw * asRaw * (3.0 - 2.0 * asRaw);
    const defs = this.definitions;
    for (let di = 0, dLen = defs.length; di < dLen; di++) {
      const dName = defs[di].name;
      const dst = Q[dName];
      const src = A[dName];
      dst[0] = lerp(dst[0], src[0], asW);
      dst[1] = lerp(dst[1], src[1], asW);
      dst[2] = lerp(dst[2], src[2], asW);
    }
  }

  /**
   * Composes the full target pose (ground/air/slide + 3P combat + discrete action poses),
   * then applies Zero-GC Per-Bone C1 Inertialization so every bone continues seamlessly from
   * its current live angle and angular velocity with zero 1-frame snaps.
   * @private
   */
  _blendAndApplyPose(poseGround, poseAir, airBlend, h = 0.016) {
    const tt = this.trajectoryTuning;
    const stepH = Math.max(0.001, h);
    const invH = 1.0 / Math.max(0.004, stepH);
    const useInertialize = Boolean(tt.enabled && tt.enableInertialization !== false);
    const baseDur = clamp(tt.inertializeDuration ?? 0.16, 0.04, 0.45);
    const baseOmega = 3.8 / baseDur;
    const triggerAll = this._inertializePending;
    const pendingOmega = this._inertializeOmega;
    const grip = this.scytheStroke || this.yumiStroke;
    const bow = (grip?.weight || grip?.stance) && !isEvading(this.actionPoseType) ? grip : null;
    const isCutting = this.tpIsCutting || !!this.unarmed.move || !!bow?.weight;
    const hasCombatOverlay = Boolean((this.tpAttackActive && this.tpAttackWeight > 0.001) || this.isSlashing || this._aimWeight > 0 || this._bladeLoad > 0);
    const hasActionOverlay = Boolean(this.actionPoseWeight > 0.002 && this.actionPoseType);
    const hasPostureOverlay = Boolean(this.postureWobble > 0.005 || this.postureCalmBlend > 0.01);
    const isActionBurst = Boolean(hasActionOverlay && this.actionPoseTimer < 0.08);

    // Fallback 1st-order blend factor when inertialization is toggled off
    const baseBlendSpeed = tt.motionBlendSpeed || 15.0;
    const isTransitioning = this._transitionBlendTimer > 0.001 || (this.airTime > 0.02 && this.airTime < 0.98) || (this.slidePoseWeight > 0.02 && this.slidePoseWeight < 0.98);
    const poseRate = isTransitioning ? baseBlendSpeed : Math.max(baseBlendSpeed * 1.75, 26.0);
    const boneLerp = this._hasSmoothedPose ? (1.0 - Math.exp(-poseRate * stepH)) : 1.0;

    const motion = this.dynamics;
    const transfer = motion.transfer;
    const windup = transfer.bridge && this.tpAttackPhase === 1;
    const useDynamics = !hasActionOverlay && !this._tpSpinActive && (
      Math.abs(motion.sway) + Math.abs(motion.carry) > 0.0001 ||
      motion.hip || motion.chest || motion.arm || Math.abs(motion.shift) > 0.0001 ||
      motion.swing > 0.0001 || motion.followThrough > 0.0001 || motion.ready > 0);
    const slots = this._boneSlots;
    const blended = _scratchBlended;
    for (let di = 0, sLen = slots.length; di < sLen; di++) {
      const slot = slots[di];
      const bone = slot.bone;
      if (!bone) continue;

      const gAngles = slot.gAngles;
      const aAngles = slot.aAngles;
      blended[0] = lerp(gAngles[0], aAngles[0], airBlend);
      blended[1] = lerp(gAngles[1], aAngles[1], airBlend);
      blended[2] = lerp(gAngles[2], aAngles[2], airBlend);

      const connecting = windup && slot.windStart !== null;
      if (hasCombatOverlay) {
        this._applyCombatOverlay(slot.name, blended, connecting);
      }
      if (useDynamics) motion.apply(slot.name, blended);
      if (this.unarmed.weight) this.unarmed.apply(slot.name, blended);
      if (bow) bow.apply(slot.name, blended);
      if (motion.flow.active) motion.flow.apply(slot.name, blended);
      if (connecting) transfer.connect(slot, blended, this._tpWindupDur);
      if (transfer.active) transfer.apply(slot.name, blended, this.unarmed);
      if (hasActionOverlay) {
        this._applyActionPoseOverlay(slot.name, blended);
      }
      if (this.guard.weight > 0) this.guard.apply(slot.name, blended);
      if (hasPostureOverlay) {
        this._applyPostureBalanceOverlay(slot.name, blended);
      }
      // The impact travels over the finished stance, even through guard
      // and follow-through. The normal limits and smoothing still apply.
      if (motion.flow.wave.active) motion.flow.wave.apply(slot.name, blended);
      clampEulerAngles(blended, slot.def);

      const t0 = blended[0];
      const t1 = blended[1];
      const t2 = blended[2];
      const prevT = slot.prevTarget;
      const live = slot.liveAngle;
      const liveV = slot.liveVel;
      const off = slot.offset;
      const offV = slot.offsetVel;

      if (!this._hasSmoothedPose) {
        prevT[0] = t0; prevT[1] = t1; prevT[2] = t2;
        live[0] = t0; live[1] = t1; live[2] = t2;
        liveV[0] = 0; liveV[1] = 0; liveV[2] = 0;
        off[0] = 0; off[1] = 0; off[2] = 0;
        offV[0] = 0; offV[1] = 0; offV[2] = 0;
        slot.activeOmega = 0;
        bone.rotation.set(t0, t1, t2, 'XYZ');
        continue;
      }

      if (useInertialize) {
        const d0 = _wrapAngle(t0 - prevT[0]);
        const d1 = _wrapAngle(t1 - prevT[1]);
        const d2 = _wrapAngle(t2 - prevT[2]);
        const isSpinRoll = (this.actionPoseType === 'break_fall_roll' || this._tpSpinActive);
        const autoSnap = (!connecting && !isCutting && !isActionBurst && !isSpinRoll && (Math.abs(d0) > 0.34 || Math.abs(d1) > 0.34 || Math.abs(d2) > 0.34));

        const limbChanged = (slot.isLeg && (this._blendLegs || this._releaseLegs)) ||
          (slot.isRightArm && this._releaseArm);
        if (!connecting && (triggerAll || limbChanged || autoSnap)) {
          const o0 = _wrapAngle(live[0] - t0);
          const o1 = _wrapAngle(live[1] - t1);
          const o2 = _wrapAngle(live[2] - t2);
          off[0] = o0;
          off[1] = o1;
          off[2] = o2;

          const lv0 = clamp(liveV[0], -14.0, 14.0);
          const lv1 = clamp(liveV[1], -14.0, 14.0);
          const lv2 = clamp(liveV[2], -14.0, 14.0);
          const oppScale = isActionBurst ? 0.22 : 0.42;
          offV[0] = (lv0 * o0 > 0) ? (lv0 * oppScale) : (lv0 * 0.72);
          offV[1] = (lv1 * o1 > 0) ? (lv1 * oppScale) : (lv1 * 0.72);
          offV[2] = (lv2 * o2 > 0) ? (lv2 * oppScale) : (lv2 * 0.72);

          slot.activeOmega = pendingOmega > 0 ? pendingOmega : baseOmega;
        }

        const mag = Math.abs(off[0]) + Math.abs(off[1]) + Math.abs(off[2]) +
          Math.abs(offV[0]) + Math.abs(offV[1]) + Math.abs(offV[2]);
        if (mag > 0.0002) {
          let effOmega = (slot.activeOmega > 0 ? slot.activeOmega : baseOmega) * slot.stiffScale;
          if (isCutting && (slot.isArm || slot.isCore)) {
            effOmega *= 2.4;
          }

          let r = _stepSpring(off[0], offV[0], 0.0, effOmega, stepH);
          off[0] = r.x; offV[0] = r.v;
          r = _stepSpring(off[1], offV[1], 0.0, effOmega, stepH);
          off[1] = r.x; offV[1] = r.v;
          r = _stepSpring(off[2], offV[2], 0.0, effOmega, stepH);
          off[2] = r.x; offV[2] = r.v;

          if (
            Math.abs(off[0]) < 0.0002 && Math.abs(off[1]) < 0.0002 && Math.abs(off[2]) < 0.0002 &&
            Math.abs(offV[0]) < 0.002 && Math.abs(offV[1]) < 0.002 && Math.abs(offV[2]) < 0.002
          ) {
            off[0] = 0; off[1] = 0; off[2] = 0;
            offV[0] = 0; offV[1] = 0; offV[2] = 0;
            slot.activeOmega = 0;
          }

          blended[0] = t0 + off[0];
          blended[1] = t1 + off[1];
          blended[2] = t2 + off[2];
          clampEulerAngles(blended, slot.def);
        }

        liveV[0] = clamp(_wrapAngle(blended[0] - live[0]) * invH, -18.0, 18.0);
        liveV[1] = clamp(_wrapAngle(blended[1] - live[1]) * invH, -18.0, 18.0);
        liveV[2] = clamp(_wrapAngle(blended[2] - live[2]) * invH, -18.0, 18.0);
        live[0] = blended[0];
        live[1] = blended[1];
        live[2] = blended[2];
        prevT[0] = t0;
        prevT[1] = t1;
        prevT[2] = t2;
        bone.rotation.set(blended[0], blended[1], blended[2], 'XYZ');
      } else if (tt.enabled) {
        if (boneLerp >= 0.999) {
          live[0] = t0; live[1] = t1; live[2] = t2;
        } else {
          live[0] += _wrapAngle(t0 - live[0]) * boneLerp;
          live[1] += _wrapAngle(t1 - live[1]) * boneLerp;
          live[2] += _wrapAngle(t2 - live[2]) * boneLerp;
        }
        blended[0] = live[0];
        blended[1] = live[1];
        blended[2] = live[2];
        clampEulerAngles(blended, slot.def);
        live[0] = blended[0]; live[1] = blended[1]; live[2] = blended[2];
        prevT[0] = t0; prevT[1] = t1; prevT[2] = t2;
        off[0] = 0; off[1] = 0; off[2] = 0;
        offV[0] = 0; offV[1] = 0; offV[2] = 0;
        bone.rotation.set(blended[0], blended[1], blended[2], 'XYZ');
      } else {
        live[0] = t0; live[1] = t1; live[2] = t2;
        prevT[0] = t0; prevT[1] = t1; prevT[2] = t2;
        off[0] = 0; off[1] = 0; off[2] = 0;
        offV[0] = 0; offV[1] = 0; offV[2] = 0;
        bone.rotation.set(t0, t1, t2, 'XYZ');
      }
      if (motion.flow.hold) {
        const from = slot.atContact, w = motion.flow.jointHold(slot);
        bone.rotation.set(lerp(live[0], from[0], w), lerp(live[1], from[1], w), lerp(live[2], from[2], w), 'XYZ');
      }
    }

    this._inertializePending = false;
    this._releaseLegs = this._releaseArm = false;
    this._inertializeOmega = 0.0;
  }

  // Both rigs already have the blade endpoints. Work in body space so camera turns,
  // network interpolation and player translation cannot create false swings.
  updateSwordBalance(dt, base, tip, yaw, engaged, cutting) {
    if (!engaged || !base || !tip || this.tpAttackActive || this.getUp.active || this.actionPoseType === 'clash_recoil') {
      this.dynamics.hasBlade = false;
      this.dynamics.bladeSpeed = 0;
    }
    if (this.tpAttackActive || this.getUp.active || (this.actionPoseType === 'clash_recoil' && this.actionPoseWeight > 0.01)) {
      this._bladeLoad = this._bladeSide = this._bladeLift = 0;
      return;
    }
    let load = 0, side = 0, lift = 0;
    if (engaged && base && tip) {
      const x = tip.x - base.x, y = tip.y - base.y, z = tip.z - base.z;
      const length = Math.sqrt(x * x + y * y + z * z);
      if (length > 0.001 && Number.isFinite(length) && Number.isFinite(yaw)) {
        // A raised guard needs only a little tension. Commit on the stroke.
        load = cutting ? 1 : 0.23;
        const c = Math.cos(yaw), s = Math.sin(yaw);
        side = (x * c - z * s) / length;
        lift = y / length;
        this.dynamics.sampleBlade(dt, side, lift, (x * s + z * c) / length, cutting);
      }
    }
    if (!load && !this._bladeLoad) return;
    const rate = load > this._bladeLoad ? 28 : 13;
    const alpha = 1 - Math.exp(-rate * clamp(dt, 0, 0.05));
    this._bladeLoad += (load - this._bladeLoad) * alpha;
    this._bladeSide += (side * load - this._bladeSide) * alpha;
    this._bladeLift += (lift * load - this._bladeLift) * alpha;
    if (this._bladeLoad < 0.001) this._bladeLoad = this._bladeSide = this._bladeLift = 0;
  }

  /**
   * Layers 3P procedural combat, legacy slash, or manual freestyle aim onto a bone's target Euler array.
   * Extracted from _blendAndApplyPose so V8 TurboFan compiles the hot 22-bone inertialization loop cleanly.
   * @private
   */
  _applyCombatOverlay(boneName, blended, windup) {
    if (this.tpAttackActive && this.tpAttackWeight > 0.001) {
      // A connected windup interpolates the upper pose once in connect().
      const wTP = windup ? 1 : this.tpAttackWeight;
      const isSlidePop = Boolean(this._tpMove && this._tpMove.slideVaultPop);
      const slideAtten = isSlidePop ? 1.0 : (1.0 - this.slidePoseWeight * 0.85);
      const airAtten = 1.0 - this.airTime * 0.45;
      const coreScale = wTP * slideAtten * airAtten;
      const allowFullBodySpin = !this._tpIsFirstPersonStrike;

      if (boneName === 'pelvis') {
        blended[0] += this._tpEvalPelvis[0] * coreScale + (allowFullBodySpin ? this._tpFlipPitch * wTP : 0.0);
        blended[1] += this._tpEvalPelvis[1] * wTP * (isSlidePop ? 1.0 : (1.0 - this.slidePoseWeight * 0.35)) + (allowFullBodySpin ? this._tpSpinYaw * wTP : 0.0);
        blended[2] += this._tpEvalPelvis[2] * coreScale;
      } else if (boneName === 'spine') {
        blended[0] += this._tpEvalSpine[0] * wTP * (isSlidePop ? 1.0 : (1.0 - this.slidePoseWeight * 0.50));
        blended[1] += this._tpEvalSpine[1] * wTP;
        blended[2] += this._tpEvalSpine[2] * wTP;
      } else if (boneName === 'head') {
        blended[0] += this._tpEvalHead[0] * wTP;
        blended[1] += this._tpEvalHead[1] * wTP;
        blended[2] += this._tpEvalHead[2] * wTP;
      } else if (boneName === 'uarmR') {
        blended[0] = lerp(blended[0], this._tpEvalUarmR[0], wTP);
        blended[1] = lerp(blended[1], this._tpEvalUarmR[1], wTP);
        blended[2] = lerp(blended[2], this._tpEvalUarmR[2], wTP);
      } else if (boneName === 'farmR') {
        blended[0] = lerp(blended[0], this._tpEvalFarmR, wTP);
      } else if (boneName === 'uarmL') {
        const offHandW = wTP * 0.90;
        blended[0] = lerp(blended[0], this._tpEvalUarmL[0], offHandW);
        blended[1] = lerp(blended[1], this._tpEvalUarmL[1], offHandW);
        blended[2] = lerp(blended[2], this._tpEvalUarmL[2], offHandW);
      } else if (boneName === 'farmL') {
        blended[0] = lerp(blended[0], this._tpEvalFarmL, wTP * 0.90);
      } else if (this._tpHasLegPose) {
        // Full-body martial leg silhouettes:
        // - Airborne (air_1..3, air_rush): dynamic knee-tucks, corkscrew scissors & flip-plunge!
        // - Dynamic grounded spins & stance draws (turn_l/r, sprint_3, slide_2, stance_draw): full FK leg authority
        // - Standard ground (ground_1..4): active on remote puppets / FK rigs (local player FootIK pins lunge!)
        const isAirMove = (this._tpMove && this._tpMove.category === 'air');
        const isSculptedCombatLegs = Boolean(
          this._tpMove && (this._tpMove.spinYaw || this._tpMove.slideVaultPop || this._tpMove.category === 'stance')
        );
        const legW = isAirMove
          ? (wTP * Math.max(this.airTime, 0.55) * 0.92)
          : (isSculptedCombatLegs
            ? (wTP * 0.94)
            : (wTP * (1.0 - this.slidePoseWeight) * (1.0 - this.walkWeight * 0.72) * (1.0 - this._footIkStrideBlend * 0.85) * 0.88));
        if (legW > 0.01) {
          if (boneName === 'thighL') {
            blended[0] = lerp(blended[0], this._tpEvalLegL[0], legW);
            blended[2] = lerp(blended[2], this._tpEvalLegL[1], legW);
          } else if (boneName === 'shinL') {
            blended[0] = lerp(blended[0], this._tpEvalLegL[2], legW);
          } else if (boneName === 'footL') {
            blended[0] = lerp(blended[0], this._tpEvalLegL[3], legW);
          } else if (boneName === 'thighR') {
            blended[0] = lerp(blended[0], this._tpEvalLegR[0], legW);
            blended[2] = lerp(blended[2], this._tpEvalLegR[1], legW);
          } else if (boneName === 'shinR') {
            blended[0] = lerp(blended[0], this._tpEvalLegR[2], legW);
          } else if (boneName === 'footR') {
            blended[0] = lerp(blended[0], this._tpEvalLegR[3], legW);
          }
        }
      }
    } else if (this.isSlashing) {
      // Legacy / 1P-fallback upper-body slash gesture
      const u = clamp(this.slashTime / this.slashDuration, 0, 1);
      if (this.slashType === 'horizontal') {
        let weight = 0, pX = 0, yY = 0, rZ = 0, elbf = 0, spY = 0;
        if (u < 0.25) {
          const t = u / 0.25;
          weight = Math.sin(t * Math.PI * 0.5);
          pX = 0.40 * weight;
          yY = -0.65 * weight;
          rZ = -0.30 * weight;
          elbf = -1.45 * weight;
          spY = -0.28 * weight;
        } else if (u < 0.65) {
          const t = (u - 0.25) / 0.40;
          weight = 1.0;
          pX = lerp(0.40, -1.05, t);
          yY = lerp(-0.65, 0.85, t);
          rZ = lerp(-0.30, 0.40, t);
          elbf = lerp(-1.45, -0.22, t);
          spY = lerp(-0.28, 0.35, t);
        } else {
          const t = (u - 0.65) / 0.35;
          weight = 1.0 - t;
          pX = -1.05 * weight;
          yY = 0.85 * weight;
          rZ = 0.40 * weight;
          elbf = -0.22 * weight;
          spY = 0.35 * weight;
        }

        if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], pX, weight * 0.95);
          blended[1] = lerp(blended[1], yY, weight * 0.95);
          blended[2] = lerp(blended[2], rZ, weight * 0.95);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], elbf, weight * 0.95);
        } else if (boneName === 'spine') {
          blended[1] += spY * weight * 0.65;
        }
      } else if (this.slashType === 'thrust') {
        let weight = 0, pX = 0, yY = 0, elbf = 0;
        if (u < 0.25) {
          const t = u / 0.25;
          weight = Math.sin(t * Math.PI * 0.5);
          pX = 0.25 * weight;
          yY = -0.35 * weight;
          elbf = -1.40 * weight;
        } else if (u < 0.60) {
          const t = (u - 0.25) / 0.35;
          weight = 1.0;
          pX = lerp(0.25, -1.40, t);
          yY = lerp(-0.35, 0.05, t);
          elbf = lerp(-1.40, -0.10, t);
        } else {
          const t = (u - 0.60) / 0.40;
          weight = 1.0 - t;
          pX = -1.40 * weight;
          yY = 0.05 * weight;
          elbf = -0.10 * weight;
        }

        if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], pX, weight * 0.95);
          blended[1] = lerp(blended[1], yY, weight * 0.95);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], elbf, weight * 0.95);
        }
      }
    } else if (this._aimWeight > 0) {
      if (boneName === 'uarmR') {
        blended[0] = lerp(blended[0], -this.manualAimPitch * 0.8, 0.65 * this._aimWeight);
        blended[1] = lerp(blended[1], this.manualAimYaw * 0.6, 0.65 * this._aimWeight);
      } else if (boneName === 'farmR') {
        blended[0] = lerp(blended[0], -0.65, 0.5 * this._aimWeight);
      }
    }

    if (this._bladeLoad > 0 && !this.tpAttackActive) {
      // The sword hand is solved by IK afterwards. Open the free elbow away from
      // the cut, counter-rotate the hips and keep the gaze on the opponent.
      const support = (1 - 0.85 * this.slidePoseWeight) * (1 - 0.45 * this.airTime);
      const w = this._bladeLoad * support;
      const side = this._bladeSide * support;
      const lift = this._bladeLift * support;
      if (boneName === 'uarmL') {
        blended[0] = lerp(blended[0], 0.16, w) + 0.46 * side - 0.22 * lift;
        blended[1] = lerp(blended[1], 0.12, w) + 0.28 * side;
        blended[2] = lerp(blended[2], 1.04, w) - 0.22 * side - 0.12 * lift;
      } else if (boneName === 'farmL') {
        blended[0] = lerp(blended[0], -0.50, w) + 0.17 * side - 0.14 * lift;
      } else if (boneName === 'pelvis') {
        blended[1] -= 0.10 * side;
        blended[2] += 0.055 * side;
      } else if (boneName === 'spine') {
        blended[0] += 0.16 * w - 0.13 * lift;
        blended[1] += 0.12 * w + 0.36 * side;
        blended[2] -= 0.16 * side;
      } else if (boneName === 'head') {
        blended[0] -= 0.11 * w - 0.09 * lift;
        blended[1] -= 0.09 * w + 0.20 * side;
        blended[2] += 0.075 * side;
      }
    }
  }

  /**
   * Layers discrete coordinated action pose offsets onto a single bone's blended Euler array.
   * Kept out of the hot _blendAndApplyPose loop body so V8 TurboFan keeps the 22-bone loop lean & zero-GC.
   * @private
   */
  _applyActionPoseOverlay(boneName, blended) {
    const wA = clamp(this.actionPoseWeight, 0.0, 1.0);
    const uA = clamp(this.actionPoseTimer / Math.max(0.01, this.actionPoseDuration), 0.0, 1.0);
    const s = this.actionPoseSide; // +1 = Right-side emphasis, -1 = Left-side emphasis
    const armFree = 1.0 - clamp(this.tpAttackWeight, 0.0, 1.0);
    const type = this.actionPoseType;

    if (isEvading(type)) {
      const push = this._stepPush, plant = this._stepPlant, tuck = this._stepTuck;
      const lateral = this.actionPoseLateral, forward = this.actionPosePitch;
      // A lateral slip leads with one shoulder. A retreat opens the
      // chest, and the trailing foot catches under the hips on the plant.
      const slip = Math.abs(lateral);
      const retreat = Math.max(0, -forward) * (1 - tuck);
      const avoid = this._stepSlip;
      const lean = lateral * (0.39 * push + 0.08 - 0.26 * plant + .22 * avoid);
      const twist = s * ((0.29 + 0.14 * slip) * push - (0.25 + 0.08 * retreat) * plant + .1 * avoid);
      const left = boneName.endsWith('L');
      const lead = left === (s < 0);
      const side = left ? 1 : -1;
      const load = lead ? plant : push;
      const reach = lead ? push : plant;
      // Tuck both knees in flight, open the landing leg first.
      const fold = 0.67 + 0.79 * load + 0.18 * reach;
      if (boneName === 'pelvis') {
        blended[0] = lerp(blended[0], 0.11 + 0.14 * forward * push, wA);
        blended[1] = lerp(blended[1], twist, wA);
        blended[2] = lerp(blended[2], lean * 0.46, wA);
      } else if (boneName === 'spine') {
        blended[0] = lerp(blended[0], 0.22 + 0.19 * plant + 0.21 * forward * push + 0.38 * tuck - 0.09 * retreat * push + .18 * avoid, wA);
        blended[1] = lerp(blended[1], -twist * 1.56 - 0.24 * s * tuck, wA);
        blended[2] = lerp(blended[2], lean * 0.78 - s * tuck * 0.18, wA);
      } else if (boneName === 'head') {
        blended[0] = lerp(blended[0], -0.25 + tuck * 0.74, wA);
        blended[1] = lerp(blended[1], twist * 0.56 + 0.18 * lateral, wA);
        blended[2] = lerp(blended[2], -lean * 0.68, wA);
      } else if (boneName === 'thighL' || boneName === 'thighR') {
        const stride = (lead ? -1 : 1) * forward * (0.28 + reach * (.55 + .21 * retreat));
        blended[0] = lerp(blended[0], lerp(-fold * 0.64 + stride, lead ? -1.54 : -1.30, tuck), wA);
        blended[1] = lerp(blended[1], side * (0.13 + 0.32 * reach * slip) * (1 - tuck), wA);
        blended[2] = lerp(blended[2], side * (0.21 + slip * (0.16 + 0.39 * reach)) * (1 - 0.7 * tuck), wA);
      } else if (boneName === 'shinL' || boneName === 'shinR') {
        blended[0] = lerp(blended[0], lerp(fold, 2.08, tuck), wA);
      } else if (boneName === 'footL' || boneName === 'footR') {
        blended[0] = lerp(blended[0], -0.24 * load + 0.34 * reach + 0.16 * tuck, wA);
      } else if (boneName === 'uarmL' || boneName === 'uarmR') {
        const aw = armFree * wA;
        const swing = (lead ? -1 : 1) * (0.42 * push - 0.32 * plant) * (1 - tuck);
        blended[0] = lerp(blended[0], (left ? -0.64 + 0.48 * twist - 0.62 * tuck : 0.24 - twist) + swing, aw);
        blended[1] = lerp(blended[1], left ? -0.24 - 0.32 * tuck : 0.28, aw);
        blended[2] = lerp(blended[2], side * (left ? 0.72 + push * 0.40 - 0.76 * tuck : 0.43 + plant * 0.22), aw);
      } else if (boneName === 'farmL' || boneName === 'farmR') {
        blended[0] = lerp(blended[0], (left ? -0.52 - 0.82 * tuck : -0.88 - 0.20 * plant) - (lead ? .45 : .22) * avoid, armFree * wA);
      }
    } else if (type === 'airborne_kick') {
      // 2-Beat Anime Crystal Tile Kick / Air-Wall Ricochet / Sky-Step:
      // - Beat 1 (uA < 0.14, ~38ms): coiled boot-plant catch pressing against manifested crystal tile
      // - Beat 2 (uA >= 0.14): explosive straight-leg snap kick + high driving knee + 3D directional torso silhouette!
      const plantPhase = 1.0 - clamp(uA / 0.14, 0.0, 1.0);
      const kickSnap = Math.sin(clamp((uA - 0.10) / 0.22, 0.0, 1.0) * Math.PI * 0.5);
      const upCue = clamp(this.actionPosePitch, 0.0, 1.0);       // Sky-step climb upward
      const diveCue = clamp(-this.actionPosePitch, 0.0, 1.0);    // Meteor-dive plunge downward
      const latCue = this.actionPoseLateral;                     // Sideways air-wall ricochet (+Left / -Right)
      const wallBank = -latCue * 0.36;                           // Bank top of body INTO the ricochet launch vector!

      const isKickLeg = (s > 0) ? (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR')
        : (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL');
      const isLeadLeg = (s > 0) ? (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL')
        : (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR');

      if (boneName === 'pelvis') {
        const pitchBias = lerp(0.24, -0.14, upCue) + diveCue * 0.38;
        blended[0] += (pitchBias + plantPhase * 0.16) * wA;
        blended[1] += (-s * 0.24 + latCue * 0.20) * wA;
        blended[2] += (s * 0.16 + wallBank * 0.72) * wA;
      } else if (boneName === 'spine') {
        const spineBias = lerp(0.32, -0.16, upCue) + diveCue * 0.34;
        blended[0] += (spineBias + plantPhase * 0.18) * wA;
        blended[1] += (s * 0.28 - latCue * 0.18) * wA;
        blended[2] += (-s * 0.12 + wallBank * 0.65) * wA;
      } else if (boneName === 'head') {
        blended[0] += (lerp(-0.24, -0.36, upCue) + diveCue * 0.18) * wA;
        blended[2] -= wallBank * 0.65 * wA;
      } else if (isKickLeg) {
        if (boneName === 'thighL' || boneName === 'thighR') {
          const coiledThigh = -0.38;
          const extendedThigh = lerp(0.84, 0.56, upCue) + diveCue * 0.12;
          blended[0] = lerp(blended[0], lerp(coiledThigh, extendedThigh, kickSnap), wA * 0.94);
          // Push kicking leg laterally against the wall tile during sharp side-ricochets!
          blended[2] = lerp(blended[2], (-s * 0.16) + (-latCue * 0.28 * kickSnap), wA * 0.80);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(1.12, 0.06, kickSnap), wA * 0.94);
        } else {
          // Flexed boot on tile plant -> explosive plantarflexed snap-off toe point!
          blended[0] = lerp(blended[0], lerp(-0.18, 0.70, kickSnap), wA * 0.94);
        }
      } else if (isLeadLeg) {
        if (boneName === 'thighL' || boneName === 'thighR') {
          const leadDrive = lerp(-1.18, -1.36, upCue) + diveCue * 0.32;
          blended[0] = lerp(blended[0], lerp(-0.72, leadDrive, kickSnap), wA * 0.92);
          blended[2] = lerp(blended[2], s * 0.10 + latCue * 0.16, wA * 0.72);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(1.15, 1.54, kickSnap), wA * 0.92);
        } else {
          blended[0] = lerp(blended[0], 0.36, wA * 0.84);
        }
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.84;
        const armSweepX = lerp(0.76, -0.45, upCue) + diveCue * 0.35;
        if (boneName === 'uarmL') {
          blended[0] = lerp(blended[0], armSweepX - s * 0.22 * upCue, aw);
          blended[2] = lerp(blended[2], 0.64 + Math.abs(latCue) * 0.22, aw);
        } else if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], armSweepX + s * 0.22 * upCue, aw);
          blended[2] = lerp(blended[2], -0.64 - Math.abs(latCue) * 0.22, aw);
        } else if (boneName === 'farmL' || boneName === 'farmR') {
          blended[0] = lerp(blended[0], lerp(-0.46, -0.82, upCue), aw);
        }
      }
    } else if (type === 'wall_kick') {
      // Athletic wall-plant & rebound push-off: wall-side leg pushes laterally/back off wall, free knee drives up
      const pushExt = clamp(uA / 0.38, 0.0, 1.0);
      const isWallLeg = (s > 0) ? (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR')
        : (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL');
      const isDriveLeg = (s > 0) ? (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL')
        : (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR');

      if (boneName === 'pelvis') {
        blended[0] += 0.18 * wA;
        blended[1] += s * 0.36 * wA;
        blended[2] += -s * 0.28 * wA;
      } else if (boneName === 'spine') {
        blended[0] += 0.24 * wA;
        blended[1] += -s * 0.22 * wA;
        blended[2] += -s * 0.18 * wA;
      } else if (boneName === 'head') {
        blended[0] -= 0.16 * wA;
        blended[1] += -s * 0.14 * wA;
      } else if (isWallLeg) {
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], 0.48, wA * 0.90);
          blended[2] = lerp(blended[2], -s * 0.44, wA * 0.88);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(0.85, 0.18, pushExt), wA * 0.90);
        } else {
          blended[0] = lerp(blended[0], 0.55, wA * 0.85);
        }
      } else if (isDriveLeg) {
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], -1.12, wA * 0.90);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], 1.35, wA * 0.90);
        } else {
          blended[0] = lerp(blended[0], 0.25, wA * 0.80);
        }
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.80;
        const isWallArm = (s > 0) ? (boneName === 'uarmR' || boneName === 'farmR') : (boneName === 'uarmL' || boneName === 'farmL');
        if (boneName === 'uarmL' || boneName === 'uarmR') {
          if (isWallArm) {
            blended[0] = lerp(blended[0], 0.50, aw);
            blended[2] = lerp(blended[2], -s * 0.65, aw);
          } else {
            blended[0] = lerp(blended[0], -0.68, aw);
            blended[2] = lerp(blended[2], s * 0.32, aw);
          }
        } else if (boneName === 'farmL' || boneName === 'farmR') {
          blended[0] = lerp(blended[0], isWallArm ? -0.35 : -0.95, aw);
        }
      }
    } else if (type === 'launch_stance') {
      // Iconic Olympic track / shinobi starting-block pause stance right before explosive spring launch
      if (boneName === 'pelvis') {
        blended[0] = lerp(blended[0], 0.42, wA * 0.92);
        blended[1] = lerp(blended[1], -0.22, wA * 0.90);
        blended[2] = lerp(blended[2], -0.06, wA * 0.85);
      } else if (boneName === 'spine') {
        blended[0] = lerp(blended[0], 0.72, wA * 0.94);
        blended[1] = lerp(blended[1], 0.24, wA * 0.90);
        blended[2] = lerp(blended[2], 0.05, wA * 0.85);
      } else if (boneName === 'head') {
        // Eyes snapped cleanly up onto the horizon target!
        blended[0] = lerp(blended[0], -0.78, wA * 0.95);
        blended[1] = lerp(blended[1], -0.08, wA * 0.85);
      } else if (boneName === 'thighL') {
        blended[0] = lerp(blended[0], -1.32, wA * 0.95);
        blended[2] = lerp(blended[2], 0.10, wA * 0.85);
      } else if (boneName === 'shinL') {
        blended[0] = lerp(blended[0], 1.72, wA * 0.95);
      } else if (boneName === 'footL') {
        blended[0] = lerp(blended[0], -0.22, wA * 0.90);
      } else if (boneName === 'thighR') {
        blended[0] = lerp(blended[0], 0.26, wA * 0.95);
        blended[2] = lerp(blended[2], -0.10, wA * 0.85);
      } else if (boneName === 'shinR') {
        blended[0] = lerp(blended[0], 1.42, wA * 0.95);
      } else if (boneName === 'footR') {
        // Plantarflexed hard on rear toes braced against starting block!
        blended[0] = lerp(blended[0], 0.68, wA * 0.95);
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.92;
        if (boneName === 'uarmL') {
          blended[0] = lerp(blended[0], -0.82, aw);
          blended[2] = lerp(blended[2], 0.22, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -0.42, aw);
        } else if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], 0.74, aw);
          blended[2] = lerp(blended[2], -0.44, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], -1.25, aw);
        }
      }
    } else if (type === 'launch_leap') {
      // Explosive charged launch ballistic spear uncoil
      if (boneName === 'pelvis') {
        blended[0] += 0.34 * wA;
      } else if (boneName === 'spine') {
        blended[0] += 0.36 * wA;
      } else if (boneName === 'head') {
        blended[0] -= 0.28 * wA;
      } else if (boneName === 'thighL') {
        blended[0] = lerp(blended[0], -1.18, wA * 0.90);
      } else if (boneName === 'shinL') {
        blended[0] = lerp(blended[0], 1.30, wA * 0.90);
      } else if (boneName === 'footL') {
        blended[0] = lerp(blended[0], 0.28, wA * 0.80);
      } else if (boneName === 'thighR') {
        blended[0] = lerp(blended[0], 0.86, wA * 0.90);
      } else if (boneName === 'shinR') {
        blended[0] = lerp(blended[0], 0.16, wA * 0.90);
      } else if (boneName === 'footR') {
        blended[0] = lerp(blended[0], 0.65, wA * 0.88);
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.82;
        if (boneName === 'uarmL') {
          blended[0] = lerp(blended[0], 0.88, aw);
          blended[2] = lerp(blended[2], 0.48, aw);
        } else if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], 0.88, aw);
          blended[2] = lerp(blended[2], -0.48, aw);
        } else if (boneName === 'farmL' || boneName === 'farmR') {
          blended[0] = lerp(blended[0], -0.30, aw);
        }
      }
    } else if (type === 'teleport_blink') {
      // Compact shinobi re-materialization arrival brace
      if (boneName === 'pelvis') {
        blended[0] += 0.22 * wA;
        blended[1] -= 0.26 * wA;
      } else if (boneName === 'spine') {
        blended[0] += 0.38 * wA;
        blended[1] += 0.22 * wA;
      } else if (boneName === 'head') {
        blended[0] -= 0.30 * wA;
      } else if (boneName === 'thighL') {
        blended[0] = lerp(blended[0], -0.62, wA * 0.78);
      } else if (boneName === 'shinL') {
        blended[0] = lerp(blended[0], 0.92, wA * 0.78);
      } else if (boneName === 'thighR') {
        blended[0] = lerp(blended[0], 0.26, wA * 0.78);
      } else if (boneName === 'shinR') {
        blended[0] = lerp(blended[0], 0.72, wA * 0.78);
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.84;
        if (boneName === 'uarmR') {
          blended[0] = lerp(blended[0], -0.35, aw);
          blended[1] = lerp(blended[1], 0.35, aw);
          blended[2] = lerp(blended[2], -0.35, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], -1.15, aw);
        } else if (boneName === 'uarmL') {
          blended[0] = lerp(blended[0], 0.42, aw);
          blended[2] = lerp(blended[2], 0.42, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -0.60, aw);
        }
      }
    } else if (type === 'clash_recoil') {
      // Contact is immediate at the wrist. Propagate the impulse over the
      // first ~70 ms of the existing envelope without delaying player input.
      const shoulder = wA * smoothstep(0, 0.16, uA);
      const torso = wA * smoothstep(0.04, 0.25, uA);
      const brace = wA * smoothstep(0.10, 0.36, uA);
      if (boneName === 'pelvis') {
        blended[0] -= 0.14 * brace;
        blended[1] += s * 0.20 * brace;
      } else if (boneName === 'spine') {
        blended[0] -= (0.31 + this.actionPosePitch * 0.07) * torso;
        blended[1] += s * 0.38 * torso;
        blended[2] += s * 0.20 * torso;
      } else if (boneName === 'head') {
        blended[0] += 0.16 * torso;
        blended[1] -= s * 0.16 * torso;
      } else if (boneName === 'uarmR') {
        blended[0] = lerp(blended[0], -0.75, shoulder * 0.92);
        blended[1] = lerp(blended[1], -0.30 - 0.20 * s, shoulder * 0.92);
        blended[2] = lerp(blended[2], -0.82, shoulder * 0.92);
      } else if (boneName === 'farmR') {
        blended[0] = lerp(blended[0], -0.55, wA * smoothstep(0, 0.10, uA));
      } else if (boneName === 'uarmL') {
        blended[0] = lerp(blended[0], -0.45, torso * 0.80);
        blended[1] = lerp(blended[1], 0.35, torso * 0.80);
        blended[2] = lerp(blended[2], 0.68 + s * 0.18, torso * 0.80);
      } else if (boneName === 'farmL') {
        blended[0] = lerp(blended[0], -0.90, torso * 0.80);
      }
    } else if (type === 'hard_stop') {
      // Upgraded 3-Beat Akira/Sekiro Samurai Sprint Hard-Stop Heel-Dig Plant & Ronin Stance Settle:
      // - Beat 1 (uA: 0.00 -> 0.40): Bold 48° sideways pelvis carve, deep drop, razor-straight forward heel-dig leg
      //                              (toes pulled high -32°), deep near-kneel rear drag boot, off-hand reaching low
      //                              almost skimming the dirt for balance, katana swept wide & flat behind right hip!
      // - Beat 2 (uA: 0.32 -> 0.74): Momentum arrest forward whip-catch over braced front knee, kasa hat brim dips
      //                              dramatically then snaps up onto the horizon.
      // - Beat 3 (uA: 0.74 -> 1.00): Controlled poised Ronin rise smoothly settling into upright stance.
      const digT = clamp(uA / 0.56, 0.0, 1.0);
      const digPhase = digT > 0.0001 ? Math.sin(Math.pow(digT, 0.55) * Math.PI) : 0.48;
      const catchPhase = Math.sin(clamp((uA - 0.28) / 0.48, 0.0, 1.0) * Math.PI);
      const bodyW = wA * (1.0 - clamp(this.tpAttackWeight * 0.85, 0.0, 0.85));
      const legW = wA * 0.96;
      const isLeadLeg = (s > 0) ? (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR')
        : (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL');
      const isTrailLeg = (s > 0) ? (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL')
        : (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR');

      if (boneName === 'pelvis') {
        const targetPitch = -0.30 * digPhase + 0.18 * catchPhase;
        const targetYaw = s * (0.84 * digPhase + 0.18 * catchPhase);
        const targetRoll = -s * (0.22 * digPhase - 0.06 * catchPhase);
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.92);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.94);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.90);
      } else if (boneName === 'spine') {
        // Dramatic lean-back against braking G-force, counter-twisting chest into the carve, then forward snap-catch!
        const targetPitch = -0.28 * digPhase + 0.34 * catchPhase;
        const targetYaw = -s * (0.64 * digPhase + 0.14 * catchPhase);
        const targetRoll = s * (0.16 * digPhase - 0.08 * catchPhase);
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.92);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.94);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.90);
      } else if (boneName === 'head') {
        // Sharp sideways-peering gaze under tilted bamboo kasa hat brim!
        const targetPitch = 0.28 * digPhase - 0.32 * catchPhase;
        const targetYaw = -s * 0.20 * digPhase;
        const targetRoll = s * 0.14 * digPhase;
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.90);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.88);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.88);
      } else if (isLeadLeg) {
        // Lead braking boot stabbed far forward, nearly straight braced knee & deep toes-up heel dig!
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], lerp(-0.42, -0.96, digPhase) - 0.14 * catchPhase, legW);
          blended[2] = lerp(blended[2], -s * (0.18 * digPhase + 0.04), legW * 0.88);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(0.24, 0.28, digPhase) + 0.44 * catchPhase, legW);
        } else {
          // Dramatic heel-dig dorsiflexion (-32° toes high) slapping down flat onto sole during catch
          blended[0] = lerp(blended[0], -0.56 * digPhase + 0.08 * catchPhase, legW);
          blended[2] = lerp(blended[2], s * 0.16 * digPhase, legW * 0.84);
        }
      } else if (isTrailLeg) {
        // Rear anchor leg dropped deep near-kneeling sideways, carving across inner boot edge
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], 0.56 * digPhase + 0.20 * catchPhase, legW);
          blended[2] = lerp(blended[2], s * (0.36 * digPhase + 0.10 * catchPhase), legW * 0.90);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(0.62, 1.48, digPhase) + 0.22 * catchPhase, legW);
        } else {
          blended[0] = lerp(blended[0], 0.58 * digPhase + 0.16 * catchPhase, legW);
          blended[2] = lerp(blended[2], -s * 0.22 * digPhase, legW * 0.84);
        }
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.94;
        if (boneName === 'uarmR') {
          // Katana arm flares wide & low behind right hip — razor-flat anime trailing blade silhouette!
          blended[0] = lerp(blended[0], 0.82 * digPhase + 0.22 * catchPhase, aw);
          blended[1] = lerp(blended[1], -0.44 * digPhase, aw);
          blended[2] = lerp(blended[2], -0.94 * digPhase - 0.20 * catchPhase, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], lerp(-0.48, -0.22, digPhase) - 0.34 * catchPhase, aw);
        } else if (boneName === 'uarmL') {
          // Off-hand reaches low skimming the turf (Akira/shinobi stabilizer hand) then sweeps up on catch!
          blended[0] = lerp(blended[0], -0.88 * digPhase + 0.14 * catchPhase, aw);
          blended[1] = lerp(blended[1], 0.28 * digPhase, aw);
          blended[2] = lerp(blended[2], 0.56 * digPhase + 0.22 * catchPhase, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -0.36 * digPhase - 0.42 * catchPhase, aw);
        }
      }
    } else if (type === 'ground_grip') {
      // Iconic 3-Point Hero / Shinobi Ground-Grip Palm-Slam (Holdable while C/Ctrl pressed!):
      // - Off-hand palm slams straight down onto the turf anchoring impact
      // - Lead boot planted wide forward, rear knee dropped near earth
      // - Katana arm swept dramatically high & wide behind the back like a blade wing
      // - Bamboo kasa hat dips on slam then snaps up with piercing horizon lock!
      const slamEase = smoothstep(0.0, 0.18, uA);
      const gazeSnap = smoothstep(0.14, 0.36, uA);
      const bodyW = wA * (1.0 - clamp(this.tpAttackWeight * 0.85, 0.0, 0.85));
      const legW = wA * 0.96;

      if (boneName === 'pelvis') {
        blended[0] = lerp(blended[0], 0.28 * slamEase, bodyW * 0.92);
        blended[1] = lerp(blended[1], -0.42 * slamEase, bodyW * 0.92);
        blended[2] = lerp(blended[2], 0.10 * slamEase, bodyW * 0.88);
      } else if (boneName === 'spine') {
        blended[0] = lerp(blended[0], 0.64 * slamEase, bodyW * 0.94);
        blended[1] = lerp(blended[1], 0.36 * slamEase, bodyW * 0.92);
        blended[2] = lerp(blended[2], -0.08 * slamEase, bodyW * 0.88);
      } else if (boneName === 'head') {
        // Dips on palm-slam shockwave, then snaps up peering fiercely under bamboo kasa brim!
        const headPitch = lerp(0.18, -0.52, gazeSnap) * slamEase;
        blended[0] = lerp(blended[0], headPitch, bodyW * 0.94);
        blended[1] = lerp(blended[1], 0.08 * slamEase, bodyW * 0.88);
      } else if (boneName === 'thighL') {
        blended[0] = lerp(blended[0], -1.18 * slamEase, legW);
        blended[2] = lerp(blended[2], 0.20 * slamEase, legW * 0.88);
      } else if (boneName === 'shinL') {
        blended[0] = lerp(blended[0], 1.34 * slamEase, legW);
      } else if (boneName === 'footL') {
        blended[0] = lerp(blended[0], -0.20 * slamEase, legW);
      } else if (boneName === 'thighR') {
        blended[0] = lerp(blended[0], 0.44 * slamEase, legW);
        blended[2] = lerp(blended[2], -0.22 * slamEase, legW * 0.88);
      } else if (boneName === 'shinR') {
        blended[0] = lerp(blended[0], 1.62 * slamEase, legW);
      } else if (boneName === 'footR') {
        blended[0] = lerp(blended[0], 0.60 * slamEase, legW);
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.95;
        if (boneName === 'uarmL') {
          // Left arm slams straight down planting palm hard onto the earth!
          blended[0] = lerp(blended[0], -1.16 * slamEase, aw);
          blended[1] = lerp(blended[1], 0.16 * slamEase, aw);
          blended[2] = lerp(blended[2], 0.24 * slamEase, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -0.18 * slamEase, aw);
        } else if (boneName === 'uarmR') {
          // Right sword arm sweeps dramatically high & wide behind back holding katana flat!
          blended[0] = lerp(blended[0], 0.94 * slamEase, aw);
          blended[1] = lerp(blended[1], -0.38 * slamEase, aw);
          blended[2] = lerp(blended[2], -0.86 * slamEase, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], -0.22 * slamEase, aw);
        }
      }
    } else if (type === 'break_fall_roll') {
      // Full 360° Shinobi Break-Fall Forward Shoulder Roll (Ukemi):
      // - Smooth 0 -> 2*PI tucked forward shoulder tumble converting lethal vertical drop into forward momentum!
      // - Leading shoulder tucks diagonally across chest, head tucks safely inside roll, katana stays flat at flank,
      //   then cleanly uncoils back onto boots in the final 22% of the roll!
      const rollProgress = smoothstep(0.02, 0.80, uA);
      const tuckEnv = Math.sin(clamp(uA / 0.84, 0.0, 1.0) * Math.PI);
      const rollAngle = rollProgress * Math.PI * 2.0;
      const bodyW = wA * (1.0 - clamp(this.tpAttackWeight * 0.85, 0.0, 0.85));
      const legW = wA * 0.94;

      if (boneName === 'pelvis') {
        blended[0] = rollAngle;
        blended[1] = lerp(blended[1], s * 0.24 * tuckEnv, bodyW * 0.88);
        blended[2] = lerp(blended[2], -s * 0.26 * tuckEnv, bodyW * 0.88);
      } else if (boneName === 'spine') {
        blended[0] = lerp(blended[0], 0.72 * tuckEnv, bodyW * 0.94);
        blended[1] = lerp(blended[1], -s * 0.28 * tuckEnv, bodyW * 0.88);
        blended[2] = lerp(blended[2], s * 0.16 * tuckEnv, bodyW * 0.85);
      } else if (boneName === 'head') {
        // Chin tucked tightly toward shoulder during roll, snapping eyes back up on uncoil!
        blended[0] = lerp(blended[0], 0.56 * tuckEnv - 0.18 * (1.0 - tuckEnv), bodyW * 0.92);
        blended[1] = lerp(blended[1], -s * 0.26 * tuckEnv, bodyW * 0.86);
      } else if (boneName === 'thighL' || boneName === 'thighR') {
        const isLead = (boneName === 'thighL');
        blended[0] = lerp(blended[0], (isLead ? -1.36 : -1.08) * tuckEnv, legW);
        blended[2] = lerp(blended[2], (isLead ? 0.12 : -0.12) * tuckEnv, legW * 0.80);
      } else if (boneName === 'shinL' || boneName === 'shinR') {
        blended[0] = lerp(blended[0], 1.88 * tuckEnv, legW);
      } else if (boneName === 'footL' || boneName === 'footR') {
        blended[0] = lerp(blended[0], 0.36 * tuckEnv, legW * 0.85);
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.92;
        if (boneName === 'uarmL') {
          // Leading tuck arm arcs diagonally across chest guiding shoulder roll
          blended[0] = lerp(blended[0], -1.24 * tuckEnv, aw);
          blended[1] = lerp(blended[1], -0.45 * tuckEnv, aw);
          blended[2] = lerp(blended[2], 0.38 * tuckEnv, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -1.42 * tuckEnv, aw);
        } else if (boneName === 'uarmR') {
          // Katana arm tucks close & angled back so blade clears earth safely through 360° roll
          blended[0] = lerp(blended[0], 0.52 * tuckEnv, aw);
          blended[1] = lerp(blended[1], -0.30 * tuckEnv, aw);
          blended[2] = lerp(blended[2], -0.62 * tuckEnv, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], -0.96 * tuckEnv, aw);
        }
      }
    } else if (type === 'pivot_whip') {
      // 3-Beat 180° Pivot Whip-Turn & Explosive Burst-Out:
      // - Beat 1 (uA: 0.00 -> 0.42): Outside pivot boot jams into turf, pelvis banks deeply INTO the turn
      //                              while shoulders & kasa hat whip aggressively ahead of the coiled hips!
      // - Beat 2 (uA: 0.32 -> 0.82): Hips unload violently through the spin, pivot leg explodes into toe-off
      //                              extension while opposite drive knee rockets forward into the new sprint,
      //                              sweeping the katana low and trailing behind!
      // - Beat 3 (uA: 0.72 -> 1.00): Seamless transition straight into full bounding sprint stride.
      // Front-loaded coil snaps rapidly into the outside pivot boot before exploding out into reversed sprint
      const coilT = clamp(uA / 0.46, 0.0, 1.0);
      const coilPhase = coilT > 0.0001 ? Math.sin(Math.pow(coilT, 0.60) * Math.PI) : 0.45;
      const launchPhase = Math.sin(clamp((uA - 0.26) / 0.58, 0.0, 1.0) * Math.PI);
      const whipTrans = smoothstep(0.22, 0.56, uA);
      const bodyW = wA * (1.0 - clamp(this.tpAttackWeight * 0.85, 0.0, 0.85));
      const legW = wA * 0.94;
      const isPivotLeg = (s > 0) ? (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR')
        : (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL');
      const isDriveLeg = (s > 0) ? (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL')
        : (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR');

      if (boneName === 'pelvis') {
        // Coils back (-s * 0.62) storing angular torque -> whips explosively through (+s * 0.36)!
        const targetPitch = 0.24 * coilPhase + 0.38 * launchPhase;
        const targetYaw = s * lerp(-0.62, 0.36, whipTrans) * Math.max(coilPhase, launchPhase);
        const targetRoll = -s * (0.34 * coilPhase + 0.16 * launchPhase);
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.90);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.92);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.90);
      } else if (boneName === 'spine') {
        // Aggressive shoulder lead ahead of hips during coil (+s * 0.72), unwinding into low sprint drive!
        const targetPitch = 0.46 * coilPhase + 0.56 * launchPhase;
        const targetYaw = s * lerp(0.72, -0.28, whipTrans) * Math.max(coilPhase, launchPhase);
        const targetRoll = -s * (0.24 * coilPhase + 0.10 * launchPhase);
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.92);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.92);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.88);
      } else if (boneName === 'head') {
        // Head & bamboo kasa hat snap first onto the reversed heading with sharp low gaze
        const targetPitch = -0.34 * coilPhase - 0.38 * launchPhase;
        const targetYaw = s * (0.38 * coilPhase - 0.10 * launchPhase);
        const targetRoll = s * (0.26 * coilPhase + 0.10 * launchPhase);
        blended[0] = lerp(blended[0], targetPitch, bodyW * 0.90);
        blended[1] = lerp(blended[1], targetYaw, bodyW * 0.88);
        blended[2] = lerp(blended[2], targetRoll, bodyW * 0.86);
      } else if (isPivotLeg) {
        // Outside pivot boot: jams wide to catch momentum -> snaps straight into explosive toe-off drive!
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], lerp(-0.68, 0.70, whipTrans), legW);
          blended[2] = lerp(blended[2], -s * lerp(0.36, 0.08, whipTrans), legW * 0.90);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(0.86, 0.14, whipTrans), legW);
        } else {
          blended[0] = lerp(blended[0], lerp(-0.28, 0.62, whipTrans), legW);
          blended[2] = lerp(blended[2], s * 0.22 * coilPhase, legW * 0.80);
        }
      } else if (isDriveLeg) {
        // Inside drive leg: tucks tight under hips -> rockets forward with high shinobi sprint knee!
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], lerp(0.32, -1.16, whipTrans), legW);
          blended[2] = lerp(blended[2], s * lerp(0.22, 0.08, whipTrans), legW * 0.84);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(1.36, 1.24, whipTrans), legW);
        } else {
          blended[0] = lerp(blended[0], lerp(0.36, 0.24, whipTrans), legW * 0.85);
        }
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.92;
        if (boneName === 'uarmR') {
          // Katana tucks close during coil, then whips wide & trailing into the new sprint vector!
          blended[0] = lerp(blended[0], lerp(0.34, 0.84, whipTrans), aw);
          blended[1] = lerp(blended[1], lerp(-0.46, -0.18, whipTrans), aw);
          blended[2] = lerp(blended[2], lerp(-0.86, -0.68, whipTrans), aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], lerp(-0.98, -0.24, whipTrans), aw);
        } else if (boneName === 'uarmL') {
          // Off-hand pulls aggressively across chest to drive angular whip, then sweeps back on launch!
          blended[0] = lerp(blended[0], lerp(-0.92, 0.64, whipTrans), aw);
          blended[1] = lerp(blended[1], -s * 0.44 * coilPhase, aw);
          blended[2] = lerp(blended[2], lerp(0.48, 0.68, whipTrans), aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], lerp(-1.22, -0.36, whipTrans), aw);
        }
      }
    } else if (type === 'posture_stumble') {
      // 3-Beat Physical Stumble / Near-Trip Catch (Kuzushi — Posture Break!):
      // - Beat 1 (uA: 0.00 -> 0.44): Feet slip / knees buckle, torso lunges sharply forward & off-axis,
      //                              bamboo kasa hat tips down, free left arm windmills wide to catch balance!
      // - Beat 2 (uA: 0.34 -> 0.74): Heavy recovery catch-step slams lead boot forward absorbing momentum.
      // - Beat 3 (uA: 0.68 -> 1.00): Exhales & rises smoothly back into Ronin guard.
      const lurchT = clamp(uA / 0.46, 0.0, 1.0);
      const lurchEnv = lurchT > 0.0001 ? Math.sin(Math.pow(lurchT, 0.58) * Math.PI) : 0.40;
      const catchEnv = Math.sin(clamp((uA - 0.28) / 0.56, 0.0, 1.0) * Math.PI);
      const stepTrans = smoothstep(0.18, 0.52, uA);
      const bodyW = wA * 0.94;
      const legW = wA * 0.92;
      const isCatchLeg = (s > 0) ? (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR')
        : (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL');
      const isSlipLeg = (s > 0) ? (boneName === 'thighL' || boneName === 'shinL' || boneName === 'footL')
        : (boneName === 'thighR' || boneName === 'shinR' || boneName === 'footR');
      const fwdPitchDir = this.actionPosePitch < -0.25 ? -0.75 : 1.0;

      if (boneName === 'pelvis') {
        blended[0] = lerp(blended[0], (0.38 * lurchEnv + 0.16 * catchEnv) * fwdPitchDir, bodyW);
        blended[1] = lerp(blended[1], -s * 0.34 * lurchEnv + s * 0.14 * catchEnv, bodyW);
        blended[2] = lerp(blended[2], s * 0.32 * lurchEnv - s * 0.10 * catchEnv, bodyW);
      } else if (boneName === 'spine') {
        blended[0] = lerp(blended[0], (0.56 * lurchEnv + 0.22 * catchEnv) * fwdPitchDir, bodyW);
        blended[1] = lerp(blended[1], s * 0.30 * lurchEnv, bodyW);
        blended[2] = lerp(blended[2], s * 0.24 * lurchEnv - s * 0.08 * catchEnv, bodyW);
      } else if (boneName === 'head') {
        // Bamboo hat dips startled on trip, then whips eyes back onto horizon on recovery step
        blended[0] = lerp(blended[0], 0.28 * lurchEnv - 0.32 * catchEnv, bodyW);
        blended[1] = lerp(blended[1], -s * 0.18 * lurchEnv, bodyW);
        blended[2] = lerp(blended[2], -s * 0.26 * lurchEnv, bodyW);
      } else if (isCatchLeg) {
        // Rapid 2-beat stumbling catch stride: leg scrambles forward -> slams heavy boot down to arrest momentum!
        const scrambleWave = Math.sin(clamp(uA / 0.72, 0.0, 1.0) * Math.PI * 2.0);
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], lerp(-0.22, -1.04, stepTrans) - scrambleWave * 0.24, legW);
          blended[2] = lerp(blended[2], -s * 0.22 * lurchEnv, legW * 0.85);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(0.55, 1.28, stepTrans) + Math.max(0, scrambleWave) * 0.32, legW);
        } else {
          blended[0] = lerp(blended[0], lerp(0.18, -0.26, stepTrans), legW);
        }
      } else if (isSlipLeg) {
        // Snagged rear foot slips behind then scrambles forward on second beat to regain footing!
        const hopRecover = smoothstep(0.38, 0.78, uA);
        if (boneName === 'thighL' || boneName === 'thighR') {
          blended[0] = lerp(blended[0], lerp(0.68, -0.44, hopRecover), legW);
          blended[2] = lerp(blended[2], s * 0.18 * lurchEnv, legW * 0.85);
        } else if (boneName === 'shinL' || boneName === 'shinR') {
          blended[0] = lerp(blended[0], lerp(1.24, 0.82, hopRecover), legW);
        } else {
          blended[0] = lerp(blended[0], lerp(0.68, 0.08, hopRecover), legW);
        }
      } else if (armFree > 0.05) {
        const aw = wA * armFree * 0.94;
        if (boneName === 'uarmL') {
          // Classic instinctive counterbalance windmill arm fling out to the side!
          blended[0] = lerp(blended[0], -0.82 * lurchEnv - 0.24 * catchEnv, aw);
          blended[1] = lerp(blended[1], 0.28 * lurchEnv, aw);
          blended[2] = lerp(blended[2], 1.18 * lurchEnv + 0.42 * catchEnv, aw);
        } else if (boneName === 'farmL') {
          blended[0] = lerp(blended[0], -0.28 * lurchEnv - 0.48 * catchEnv, aw);
        } else if (boneName === 'uarmR') {
          // Katana arm drops low & sweeps wide to counterbalance safely
          blended[0] = lerp(blended[0], 0.48 * lurchEnv + 0.16 * catchEnv, aw);
          blended[1] = lerp(blended[1], -0.30 * lurchEnv, aw);
          blended[2] = lerp(blended[2], -0.92 * lurchEnv - 0.32 * catchEnv, aw);
        } else if (boneName === 'farmR') {
          blended[0] = lerp(blended[0], -0.34 * lurchEnv, aw);
        }
      }
    } else if (type === 'weapon_swap' && armFree > 0.05) {
      // Crisp right-arm drop release / draw equip gesture
      const aw = wA * armFree * 0.85;
      if (boneName === 'spine') {
        blended[0] += 0.08 * aw;
        blended[1] -= 0.18 * aw * s;
      } else if (boneName === 'uarmR') {
        blended[0] = lerp(blended[0], -0.55 * s, aw);
        blended[1] = lerp(blended[1], 0.32 * s, aw);
        blended[2] = lerp(blended[2], -0.38, aw);
      } else if (boneName === 'farmR') {
        blended[0] = lerp(blended[0], -0.95, aw);
      }
    }
  }

  /**
   * Zanshin Posture Prototype Overlay (Zero-GC):
   * Continuously layers unmistakable visual balance wobble, off-axis torso/hat teetering,
   * ragged breathing, counterbalance left-arm flare, and knee-buckle micro-slips when rattled,
   * plus subtle poised stillness when locked into Mushin.
   * Strictly gated off (0.00ms) when posture is calm or disabled.
   * @private
   */
  _applyPostureBalanceOverlay(boneName, blended) {
    const wob = this.postureWobble;
    const calm = this.postureCalmBlend;
    const isAttacking = this.tpAttackActive || this.isSlashing;
    const isRoll = (isEvading(this.actionPoseType) || this.actionPoseType === 'break_fall_roll' || this.actionPoseType === 'posture_stumble');
    if (isRoll) return;

    // 1. Directional Physical Off-Balance Lean (works BOTH on Ground AND in Mid-Air!)
    // - On Ground: leans over slipping boots on violent sprint track changes, flares balance arm, buckles knees on slip jolts.
    // - In Mid-Air: visibly banks & tilts into the exact (balanceX, balanceZ) direction you push WASD,
    //               then straightens smoothly when you stay still or counter-steer!
    if (wob > 0.005 || Math.abs(this.postureWobbleRoll) > 0.004 || Math.abs(this.postureWobblePitch) > 0.004) {
      const airW = clamp(this.airTime, 0.0, 1.0);
      const groundW = 1.0 - airW;
      const atten = isAttacking ? 0.30 : 1.0;
      const w = wob * atten;
      const roll = this.postureWobbleRoll * atten;
      const pitch = this.postureWobblePitch * atten;
      const jolt = this.postureWobbleJolt * atten * groundW;
      const strain = this.postureStrainNorm;
      const raggedBreath = Math.sin(this.time * (4.2 + strain * 4.0)) * 0.042 * w * groundW;

      if (boneName === 'pelvis') {
        blended[0] += pitch * lerp(0.52, 0.74, airW) + jolt * 0.10;
        blended[1] += roll * lerp(0.30, 0.22, airW);
        blended[2] += roll * lerp(0.64, 0.86, airW);
      } else if (boneName === 'spine') {
        blended[0] += pitch * lerp(0.84, 0.88, airW) + raggedBreath;
        blended[1] -= roll * 0.24;
        blended[2] += roll * lerp(0.96, 0.92, airW);
      } else if (boneName === 'head') {
        // Bamboo kasa hat tilts expressively along directional lean (counter-stabilizes slightly in air)
        blended[0] += -pitch * lerp(0.34, 0.44, airW) + raggedBreath * 0.60;
        blended[2] += -roll * lerp(0.54, 0.42, airW) + Math.sin(this.time * 7.2) * 0.035 * w * w * groundW;
      } else if (!isAttacking) {
        if (boneName === 'uarmL') {
          // Free left arm instinctively flares out wide for counterbalance (stronger when leaning right or off-balance!)
          const reachOut = clamp(w * 0.78 + jolt * 0.36 + Math.max(0, this.postureBalanceX) * 0.32 * airW, 0.0, 1.08);
          blended[0] += -0.32 * reachOut + Math.sin(this.time * 6.5) * 0.10 * w * groundW;
          blended[2] += 0.64 * reachOut + Math.abs(roll) * 0.52;
        } else if (boneName === 'farmL') {
          blended[0] += 0.24 * w;
        } else if (boneName === 'uarmR') {
          // Katana arm counter-shifts gently off-center when leaning hard
          blended[0] += 0.16 * w + pitch * 0.30;
          blended[2] += -0.24 * w - Math.abs(roll) * 0.34 - Math.max(0, -this.postureBalanceX) * 0.28 * airW;
        } else if (groundW > 0.15 && (boneName === 'thighL' || boneName === 'thighR')) {
          const legSign = (boneName === 'thighL') ? 1 : -1;
          blended[0] += -jolt * 0.22 * (legSign > 0 ? 1.0 : 0.45);
          blended[2] += legSign * (0.05 * w * groundW + jolt * 0.09);
        } else if (groundW > 0.15 && (boneName === 'shinL' || boneName === 'shinR')) {
          blended[0] += jolt * 0.34 + w * 0.07 * groundW;
        }
      }
    }

    // 2. Mushin Calm Poise (subtle centered Ronin stillness at <= 15% strain)
    if (calm > 0.01 && !isAttacking && wob < 0.08) {
      const c = calm * (1.0 - this.airTime * 0.7);
      if (boneName === 'spine') {
        blended[0] -= 0.022 * c; // slightly taller, unshakeable upright center
      } else if (boneName === 'uarmL') {
        blended[2] -= 0.04 * c;  // relaxed, composed shoulder settle
      }
    }
  }

  /**
   * Triggers a context-aware Full-Body Procedural Tap-Attack (1P & 3P).
   * Automatically selects Standing/Moving 4-Hit Combo, Sprint 2-Hit Gale Rush,
   * Ground Slide Sweep, or Airborne 3-Hit Aerial Combo / Diving Helm-Breaker.
   * When steerHint.active is true (unified Tap/Procedural mode), live mouse-sway,
   * strafe momentum, and look pitch dynamically steer move selection, cut plane,
   * torso torque, and organic blade variation in both 1P and 3P.
   * Supports input buffering during windup/cut and seamless pose-to-pose combo chaining.
   * Zero-GC: uses only pre-allocated state buffers.
   *
   * @param {Object} physics - CharacterPhysics instance
   * @param {number} [lookPitch=0] - Camera look pitch (rad)
   * @param {Function|null} [onCutStart=null] - Invoked when active cut phase begins
   * @param {Object|null} [steerHint=null] - Pre-allocated sway/strafe steering hint (Zero-GC)
   * @returns {boolean}
   */
  trigger3PAttack(physics, lookPitch = 0, onCutStart = null, steerHint = null) {
    this._tpLastPhysics = physics || this._tpLastPhysics;
    this.isSlashing = false; // Hand off cleanly from legacy 2-move fallback

    // Accept one deliberate link once the load is visible. The rest of
    // a burst cannot change its direction, cancel pressure or queue a third cut.
    if (this.tpAttackActive && (this.tpAttackPhase === 1 || this.tpAttackPhase === 2)) {
      if (this._tpBuffered || (this.tpAttackPhase === 1 &&
          this._tpTime < Math.min(this._tpWindupDur * 0.45, 0.14))) return false;
      this._tpBuffered = true;
      this._tpBufferedPitch = lookPitch || 0;
      this._tpBufferedCallback = onCutStart || this._tpCutCallback;
      if (steerHint && steerHint.active) {
        this._tpBufferedSteer.active = true;
        this._tpBufferedSteer.swayX = steerHint.swayX || 0.0;
        this._tpBufferedSteer.swayY = steerHint.swayY || 0.0;
        this._tpBufferedSteer.swayInfluence = steerHint.swayInfluence ?? 1.0;
        this._tpBufferedSteer.angleJitterDeg = steerHint.angleJitterDeg ?? 18.0;
        this._tpBufferedSteer.isFirstPerson = Boolean(steerHint.isFirstPerson);
      } else {
        this._tpBufferedSteer.active = false;
      }
      return true;
    }

    const phys = this._tpLastPhysics;
    const grounded = phys ? Boolean(phys.grounded) : true;
    const vx = phys?.velocity?.x ?? 0;
    const vy = phys?.velocity?.y ?? 0;
    const vz = phys?.velocity?.z ?? 0;
    const horizSpd = Math.hypot(vx, vz);
    const isSliding = Boolean(
      grounded &&
      (this.slidePoseWeight > 0.35 || (phys && phys.isSliding))
    );
    const isSprinting = Boolean(
      grounded &&
      !isSliding &&
      ((phys && phys.isSprinting && horizSpd >= 16.0) || horizSpd >= 20.0)
    );

    const chaining = Boolean(
      (this.tpAttackActive && (this.tpAttackPhase === 3 || this.tpAttackPhase === 4)) ||
      this._tpComboResetTimer > 0
    );

    // Optional live mouse-sway & strafe cut-steering (active in unified Tap/Procedural mode for 1P & 3P)
    const useSteer = Boolean(steerHint && steerHint.active);
    let horizBias = 0.0;
    let vertBias = 0.0;
    let infNorm = 0.0;
    if (useSteer) {
      const swayInf = clamp(steerHint.swayInfluence ?? 1.0, 0.0, 2.5);
      infNorm = clamp(swayInf / 1.4, 0.0, 1.35);
      const steerX = clamp(steerHint.swayX || 0.0, -1.0, 1.0); // +1 right, -1 left
      const steerY = clamp(steerHint.swayY || 0.0, -1.0, 1.0); // +1 up, -1 down
      // localLateralSpeed > 0 = moving LEFT (+X local), so negate for +1 = strafing RIGHT
      const strafeRight = clamp(-this.localLateralSpeed / 12.0, -1.0, 1.0);
      horizBias = clamp((steerX * 0.78 + strafeRight * 0.42) * infNorm, -1.0, 1.0);
      vertBias = clamp((steerY * 0.72 + clamp((lookPitch || 0) / 0.65, -1.0, 1.0) * 0.42) * infNorm, -1.0, 1.0);
    }

    // Context-aware moveset resolution (turning spin, stance-break Iaido draw, 3-hit sprint rush,
    // 2-hit slide uppercut->vault, high-speed air-rush blitz, 360° air corkscrew, flip-plunge meteor)
    const yawVel = phys && Number.isFinite(phys.yawVel) ? phys.yawVel : this._smoothYawVel;
    const turnLead = phys && Number.isFinite(phys.turnLeadYaw) ? phys.turnLeadYaw : this._smoothTurnLead;
    const isPivotWhipActive = (this.actionPoseType === 'pivot_whip' && this.actionPoseWeight > 0.25);
    const isHardStopActive = (this.actionPoseType === 'hard_stop' && this.actionPoseWeight > 0.25);
    const isMidActiveSwing = Boolean(this.tpAttackActive && this.tpAttackPhase <= 3);
    const isStanceBreak = Boolean(
      grounded && !isSliding && !isMidActiveSwing && (
        (phys && phys.isGroundGripping) ||
        isHardStopActive ||
        (phys && (phys.crouchAmount || 0) >= 0.25 && horizSpd < 16.0)
      )
    );
    const isTurningAttack = Boolean(
      grounded && !isSliding && !isMidActiveSwing && (
        Math.abs(yawVel) >= 3.2 ||
        isPivotWhipActive ||
        (Math.abs(turnLead) >= 0.78 && horizSpd >= 3.5)
      )
    );
    const isHighSpeedAirRush = Boolean(
      !grounded && !isMidActiveSwing && (
        horizSpd >= 24.0 ||
        (phys && phys.isDashing3D) ||
        this.actionPoseType === 'airborne_kick' ||
        this.actionPoseType === 'launch_leap'
      )
    );

    let move;
    if (steerHint?.returnSide && grounded && !isSliding && !isSprinting) {
      move = steerHint.returnSide > 0 ? _RETURNS.return_r : _RETURNS.return_l;
      this.tpComboStep = move.stepSide > 0 ? 1 : 2;
      this.tpSprintComboStep = this.tpAirComboStep = this.tpSlideComboStep = 0;
    } else if (!grounded) {
      if (lookPitch < -0.55 || vy < -16.0 || (useSteer && vertBias < -0.62)) {
        move = _TP_MOVES.air_3;
        this.tpAirComboStep = 0;
      } else if (isHighSpeedAirRush) {
        move = _TP_MOVES.air_rush;
        this.tpAirComboStep = 1; // Chains directly into air_2 360° corkscrew -> air_3 meteor plunge!
      } else if (useSteer && !chaining && (horizBias > 0.28 || vertBias > 0.36)) {
        move = _TP_MOVES.air_2;
        this.tpAirComboStep = 2; // Chains naturally into air_3 Helm-Breaker next
      } else {
        const idx = chaining ? (this.tpAirComboStep % _TP_AIR_CHAIN.length) : 0;
        move = _TP_AIR_CHAIN[idx];
        this.tpAirComboStep = (idx + 1) % _TP_AIR_CHAIN.length;
      }
      this.tpComboStep = 0;
      this.tpSprintComboStep = 0;
      this.tpSlideComboStep = 0;
    } else if (isSliding) {
      const idx = chaining ? (this.tpSlideComboStep % _TP_SLIDE_CHAIN.length) : 0;
      move = _TP_SLIDE_CHAIN[idx];
      this.tpSlideComboStep = (idx + 1) % _TP_SLIDE_CHAIN.length;
      this.tpComboStep = (idx === 0) ? 1 : 2; // Standing up after slide slash flows into combo!
      this.tpSprintComboStep = 0;
      this.tpAirComboStep = 0;
    } else if (isStanceBreak) {
      move = _TP_MOVES.stance_draw;
      // Cleanly cancel low stance / ground-grip so the Ronin explodes straight into the flash draw!
      if (phys && phys.isGroundGripping) {
        phys.isGroundGripping = false;
        phys._groundGripMinTimer = 0;
      }
      if (this.actionPoseType === 'hard_stop' || this.actionPoseType === 'ground_grip') {
        this.actionPoseType = '';
        this.actionPoseWeight = 0;
        this._actionPelvisDrop = 0;
      }
      this.tpComboStep = 1;
      this.tpSprintComboStep = 0;
      this.tpSlideComboStep = 0;
      this.tpAirComboStep = 0;
    } else if (isTurningAttack) {
      const spinSign = (Math.abs(yawVel) > 1.2)
        ? Math.sign(yawVel)
        : (Math.abs(turnLead) > 0.2 ? Math.sign(turnLead) : -(this.actionPoseSide || 1));
      move = (spinSign >= 0) ? _TP_MOVES.turn_l : _TP_MOVES.turn_r;
      if (isPivotWhipActive) {
        this.actionPoseType = '';
        this.actionPoseWeight = 0;
        this._actionPelvisDrop = 0;
      }
      this.tpComboStep = 2; // Chains cleanly into ground_3 -> ground_4 finisher!
      this.tpSprintComboStep = 0;
      this.tpSlideComboStep = 0;
      this.tpAirComboStep = 0;
    } else if (isSprinting) {
      if (useSteer && !chaining && horizBias > 0.28) {
        move = _TP_MOVES.sprint_2;
        this.tpSprintComboStep = 2; // Chains straight into sprint_3 360° Skid-Spin Finisher!
        this.tpComboStep = 2;
      } else {
        const idx = chaining ? (this.tpSprintComboStep % _TP_SPRINT_CHAIN.length) : 0;
        move = _TP_SPRINT_CHAIN[idx];
        this.tpSprintComboStep = (idx + 1) % _TP_SPRINT_CHAIN.length;
        this.tpComboStep = (idx === 0) ? 1 : ((idx === 1) ? 2 : 0);
      }
      this.tpSlideComboStep = 0;
      this.tpAirComboStep = 0;
    } else {
      if (useSteer && !chaining) {
        if (vertBias < -0.55) {
          // Strong downward flick/aim -> Kabutowari overhead cleave opener
          move = _TP_MOVES.ground_4;
          this.tpComboStep = 1;
        } else if (horizBias > 0.24 || vertBias > 0.34) {
          // Swiping/strafing right or flicking up -> Gyaku-Kesa Low-Left -> High-Right rising cross-cut
          move = _TP_MOVES.ground_2;
          this.tpComboStep = 2;
        } else if (horizBias < -0.56 && Math.abs(vertBias) < 0.28) {
          // Strong flat leftward swipe -> Nagi-Harai wide waist-level whirl sweep
          move = _TP_MOVES.ground_3;
          this.tpComboStep = 3;
        } else {
          move = _TP_MOVES.ground_1;
          this.tpComboStep = 1;
        }
      } else if (useSteer && chaining && vertBias < -0.72 && this._tpMove !== _TP_MOVES.ground_4) {
        // Deliberate steep downward flick mid-combo -> cancel directly into Kabutowari finisher
        move = _TP_MOVES.ground_4;
        this.tpComboStep = 0;
      } else {
        const idx = chaining ? (this.tpComboStep % _TP_GROUND_CHAIN.length) : 0;
        move = _TP_GROUND_CHAIN[idx];
        this.tpComboStep = (idx + 1) % _TP_GROUND_CHAIN.length;
      }
      this.tpSprintComboStep = 0;
      this.tpSlideComboStep = 0;
      this.tpAirComboStep = 0;
    }

    // A pause can outlast the combo window while the blade is still
    // across the body. Start the new phrase from that side.
    const flow = this.dynamics.flow;
    if (!chaining && move === _TP_MOVES.ground_1 && flow.exit && flow.side > 0 &&
        (!useSteer || (Math.abs(horizBias) < 0.24 && Math.abs(vertBias) < 0.28))) {
      move = _TP_MOVES.ground_2;
      this.tpComboStep = 2;
    }

    // Store continuous cut-plane modulation & 1P framing clearance scalars (Zero-GC)
    if (useSteer) {
      const steerY = clamp(steerHint.swayY || 0.0, -1.0, 1.0);
      this._tpSteerPitchBias = clamp((lookPitch || 0) * 0.42 + steerY * 0.24 * infNorm, -0.36, 0.36);
      this._tpSteerYawBias = clamp(horizBias * 0.16, -0.18, 0.18);
      // Keep return arcs repeatable on the remote rig. Live aim still steers the cut.
      const jRad = move.stepSide ? 0 : THREE.MathUtils.degToRad(clamp(steerHint.angleJitterDeg ?? 18.0, 0.0, 45.0)) * 0.22;
      const carry = clamp(horizBias + flow.tilt * 0.6, -1, 1);
      this._tpSteerArcJitter = jRad ? carry * jRad : 0;
      this._tpSteerWristJitter = jRad ? (vertBias - 0.5 * carry) * jRad * 0.48 : 0;
      this._tpIsFirstPersonStrike = Boolean(steerHint.isFirstPerson);
    } else {
      this._tpSteerPitchBias = 0.0;
      this._tpSteerYawBias = 0.0;
      this._tpSteerArcJitter = 0.0;
      this._tpSteerWristJitter = 0.0;
      this._tpIsFirstPersonStrike = false;
    }

    this._beginAttackPose(move, chaining, onCutStart || this._tpCutCallback);
    this._tpOpening = grounded && !chaining && !move.stepSide;
    this.tpAttackSeq = ((this.tpAttackSeq + 1) & 0xffff) || 1;
    if (phys && typeof phys.alignToAim === 'function') {
      phys.alignToAim(this._tpWindupDur + this._tpCutDur + 0.10);
    }
    return true;
  }

  // Presses are dispatched before the controller knows whether a jump,
  // crouch or slide succeeded. Choose once, after that first physics tick,
  // before any windup pose or network snapshot. Never restart a live attack.
  resolveOpening(physics, input, pitch) {
    const original = this._tpMove;
    let move = original;
    if (!physics.grounded && physics.velocity.y > 0) {
      const rush = Math.hypot(physics.velocity.x, physics.velocity.z) >= 24;
      move = pitch < -0.55 ? _TP_MOVES.air_3 : rush ? _TP_MOVES.air_rush : _TP_MOVES.air_1;
    } else if (physics.grounded && physics.isSliding) {
      move = _TP_MOVES.slide_1;
    } else if (physics.grounded && input.crouch && !physics.isSprinting) {
      move = _TP_MOVES.stance_draw;
    } else if (physics.grounded && physics.isSprinting && input.sprint && original.category === 'ground') {
      move = _TP_MOVES.sprint_1;
    }
    if (move === original) return;
    this.tpComboStep = move.category === 'air' ? 0 : 1;
    this.tpSprintComboStep = move.category === 'sprint' ? 1 : 0;
    this.tpSlideComboStep = move.category === 'slide' ? 1 : 0;
    this.tpAirComboStep = move.category === 'air' && !move.plungeHold ? 1 : 0;
    // Preserve the captured guard and wrist. Only the destination changed.
    if (!this._tpWristEntryWeight) this._tpEntryHandR[2] = move.handRWind[2];
    this._startStroke(move, false, this._tpCutCallback);
    physics.alignToAim?.(this._tpWindupDur + this._tpCutDur + 0.10);
  }

  /**
   * Plays an exact replicated 3P procedural attack move by ID on a multiplayer RemotePlayer puppet.
   * Captures the puppet's live joint pose for zero-snap combo chaining with exact wrist edge alignment.
   * Zero-GC: reuses existing pre-allocated entry/eval pose buffers.
   *
   * @param {string} moveId - One of _TP_MOVES keys ('ground_1'..'ground_4', 'sprint_1'..'sprint_2', 'slide_1', 'air_1'..'air_3')
   * @param {Object} [physics] - Remote puppet physics mirror
   * @returns {boolean}
   */
  playRemote3PAttack(moveId, physics = null) {
    const move = Object.hasOwn(_TP_MOVES, moveId) ? _TP_MOVES[moveId] :
      (Object.hasOwn(_RETURNS, moveId) ? _RETURNS[moveId] : null);
    if (!move) return false;
    this._tpLastPhysics = physics || this._tpLastPhysics;
    this.isSlashing = false;

    const chaining = this.tpAttackActive && this.tpAttackWeight > 0.05;
    this._tpSteerPitchBias = 0;
    this._beginAttackPose(move, chaining, null);
    return true;
  }

  // Tip the rising cut down with the shoulder and spine. Sample once
  // at the start of the stroke so a sidestep can still clear the blade.
  angleAirCut(height, vy, gravity, sample = null) {
    if (this._tpMove?.id !== 'air_1' || this._tpSteerPitchBias > 0.12) return;
    const elapsed = sample == null ? this._tpTime : sample < 2 ? Math.max(0, sample - 1) * this._tpWindupDur :
      this._tpWindupDur + (sample - 2) * this._tpCutDur;
    const t = Math.max(0, this._tpWindupDur + this._tpCutDur * 0.5 - elapsed);
    const drop = height + t * (vy - 0.5 * gravity * t);
    this._tpSteerPitchBias = Math.min(this._tpSteerPitchBias, -0.5 * smoothstep(0.5, 2.9, drop));
  }

  // Called by the remote puppet only. A held attack can dwell on its
  // active arc, so the transmitted fraction is a floor, never a rewind.
  syncRemoteStroke(sample) {
    if (this.tpAttackPhase > 2) return;
    if (sample >= 3) {
      if (this.tpAttackPhase === 1) this.cancel3PAttack();
      else this._finishCut(this._tpLastPhysics);
    } else if (sample >= 2) {
      if (this.tpAttackPhase === 1) {
        this.tpAttackPhase = 2;
        this._tpTime = 0;
      }
      this._tpTime = Math.max(this._tpTime, (sample - 2) * this._tpCutDur);
    } else if (this.tpAttackPhase === 1) {
      this._tpTime = Math.max(this._tpTime, (sample - 1) * this._tpWindupDur);
    }
  }

  _finishCut(physics) {
    this.tpAttackPhase = 3;
    this._tpTime = 0;
    this.tpIsCutting = this._tpSpinActive = this._tpPlungeHolding = false;
    this._tpSpinYaw = this._tpFlipPitch = this.pressWeight = 0;
    if (physics) physics.isPlungeAttacking = false;
  }

  // One entry pose and timeline for the controlling player and the remote rig.
  _beginAttackPose(move, chaining, onCutStart) {
    this._tpOpening = false;
    // Keep the current pose even if takeoff changes the opening move.
    const spUarmR = this._smoothedPose.uarmR;
    const spFarmR = this._smoothedPose.farmR;
    const spUarmL = this._smoothedPose.uarmL;
    const spFarmL = this._smoothedPose.farmL;

    if (this.tpAttackActive && this.tpAttackWeight > 0.05) {
      this._tpEntryWeight = this.tpAttackWeight;
      this._tpEntryUarmR[0] = this._tpEvalUarmR[0];
      this._tpEntryUarmR[1] = this._tpEvalUarmR[1];
      this._tpEntryUarmR[2] = this._tpEvalUarmR[2];
      this._tpEntryFarmR = this._tpEvalFarmR;
      this._tpEntryUarmL[0] = this._tpEvalUarmL[0];
      this._tpEntryUarmL[1] = this._tpEvalUarmL[1];
      this._tpEntryUarmL[2] = this._tpEvalUarmL[2];
      this._tpEntryFarmL = this._tpEvalFarmL;
      this._tpEntryHandR[0] = this._tpEvalHandR[0];
      this._tpEntryHandR[1] = this._tpEvalHandR[1];
      this._tpEntryHandR[2] = this._tpEvalHandR[2];
      this._tpEntryPelvis[0] = this._tpEvalPelvis[0];
      this._tpEntryPelvis[1] = this._tpEvalPelvis[1];
      this._tpEntryPelvis[2] = this._tpEvalPelvis[2];
      this._tpEntrySpine[0] = this._tpEvalSpine[0];
      this._tpEntrySpine[1] = this._tpEvalSpine[1];
      this._tpEntrySpine[2] = this._tpEvalSpine[2];
      if (this._tpHasLegPose) {
        for (let i = 0; i < 4; i++) {
          this._tpEntryLegL[i] = this._tpEvalLegL[i];
          this._tpEntryLegR[i] = this._tpEvalLegR[i];
        }
      } else {
        this._captureCurrentLegsToEntry();
      }
    } else {
      this._tpEntryWeight = 0.0;
      this._tpEntryUarmR[0] = spUarmR ? spUarmR[0] : 0;
      this._tpEntryUarmR[1] = spUarmR ? spUarmR[1] : 0;
      this._tpEntryUarmR[2] = spUarmR ? spUarmR[2] : 0;
      this._tpEntryFarmR = spFarmR ? spFarmR[0] : -0.2;
      this._tpEntryUarmL[0] = spUarmL ? spUarmL[0] : 0;
      this._tpEntryUarmL[1] = spUarmL ? spUarmL[1] : 0;
      this._tpEntryUarmL[2] = spUarmL ? spUarmL[2] : 0;
      this._tpEntryFarmL = spFarmL ? spFarmL[0] : -0.2;
      this._tpEntryHandR[0] = 0;
      this._tpEntryHandR[1] = 0;
      this._tpEntryHandR[2] = move.handRWind[2]; // Start aligned on initial draw so wrist doesn't over-spin from idle
      this._tpEntryPelvis[0] = 0;
      this._tpEntryPelvis[1] = 0;
      this._tpEntryPelvis[2] = 0;
      this._tpEntrySpine[0] = 0;
      this._tpEntrySpine[1] = 0;
      this._tpEntrySpine[2] = 0;
      this._captureCurrentLegsToEntry();
    }

    this._tpWristEntryWeight = this._tpEntryWeight;
    if (this.dynamics.flow.rest > 0 || this.dynamics.flow.hold || this.guard.weight > 0) {
      this._tpWristEntryWeight = this.tpWristWeight;
      this._tpEntryHandR[0] = this.tpWristEuler.x;
      this._tpEntryHandR[1] = this.tpWristEuler.y;
      this._tpEntryHandR[2] = this.tpWristEuler.z;
    }
    if (this.guard.weight > 0) {
      this._tpEntryWeight = this.guard.weight;
      this.guard.reset();
    }
    this._tpEntryDrop = this._tpPelvisDrop;
    this._tpEntryReach = this._tpPelvisShiftZ;
    this._startStroke(move, chaining, onCutStart);
  }

  _startStroke(move, chaining, onCutStart) {
    this.dynamics.transfer.begin(this, move);
    const ct = this.tpCombatTuning;
    const speedMult = clamp(ct.masterSpeed || 1.0, 0.5, 2.2);
    // A link borrows momentum. A heavy loaded swing must still be legible.
    const chainWindScale = chaining && this.tpAttackActive ? (move.isHeavy ? 0.94 : 0.86) : 1;
    this._tpMove = move;
    this._tpBufferedCallback = null;
    this.pressWeight = this._pressDelay = 0;
    this._tpWindupDur = move.stepSide ? move.windup :
      move.windup * Math.max(0.80, chainWindScale / speedMult);
    this._tpCutDur = move.cut / Math.min(1.35, speedMult);
    this._tpHoldDur = Math.max(0.08, move.hold / speedMult);
    this._tpRecoverDur = Math.max(0.08, move.recover / speedMult);
    this._tpComboResetTimer = Math.max(this._tpHoldDur + 0.15, (ct.comboWindowMs || 650) * 0.001);
    this._tpCutCallback = onCutStart;
    this._tpBuffered = false;
    this._tpTime = 0.0;
    this._tpSpinYaw = 0.0;
    this._tpFlipPitch = 0.0;
    this._tpSpinActive = Boolean(move.spinYaw || move.flipPitchWind);
    this._tpPlungeHolding = false;
    this._tpPlungeHoldTime = 0.0;
    this._tpPlungeImpacted = false;

    this.tpAttackActive = true;
    this.tpIsCutting = false;
    this.tpAttackPhase = 1;
    this.tpAttackProgress = 0.0;
    this.tpAttackPower = move.trailPower * clamp(ct.swingPower || 1.0, 0.6, 1.6);
    this.tpAttackIsHeavy = move.isHeavy;
    this.tpAttackMoveId = move.id;
  }

  /**
   * Captures current live leg bone angles into zero-GC 3P attack entry leg buffers.
   * @private
   */
  _captureCurrentLegsToEntry() {
    const tL = this._smoothedPose.thighL;
    const sL = this._smoothedPose.shinL;
    const fL = this._smoothedPose.footL;
    const tR = this._smoothedPose.thighR;
    const sR = this._smoothedPose.shinR;
    const fR = this._smoothedPose.footR;
    this._tpEntryLegL[0] = tL ? tL[0] : 0;
    this._tpEntryLegL[1] = tL ? tL[2] : 0;
    this._tpEntryLegL[2] = sL ? sL[0] : 0.15;
    this._tpEntryLegL[3] = fL ? fL[0] : 0;
    this._tpEntryLegR[0] = tR ? tR[0] : 0;
    this._tpEntryLegR[1] = tR ? tR[2] : 0;
    this._tpEntryLegR[2] = sR ? sR[0] : 0.15;
    this._tpEntryLegR[3] = fR ? fR[0] : 0;
  }

  /**
   * Immediately cancels any active 3P procedural attack (e.g. clash recoil, guard, weapon drop, 1P switch),
   * requesting C1 inertialization so limbs melt organically from their live mid-swing angles without snapping.
   */
  cancel3PAttack() {
    this._tpOpening = false;
    this._tpComboResetTimer = 0;
    this.pressWeight = this._pressDelay = 0;
    this.dynamics.flow.exit = null;
    this.dynamics.readyTime = 0;
    if (this.tpAttackActive && this.tpAttackWeight > 0.05) {
      this.requestInertialize(0.14, 1.05);
    }
    this.tpAttackActive = false;
    this.tpIsCutting = false;
    this.tpAttackPhase = 0;
    this.tpAttackProgress = 0.0;
    this.tpAttackWeight = 0.0;
    this.tpWristWeight = 0.0;
    this.tpWristEuler.set(0, 0, 0, 'YXZ');
    this._tpMove = null;
    this._tpBuffered = false;
    this._tpCutCallback = null;
    this._tpBufferedCallback = null;
    this._tpPelvisDrop = 0.0;
    this._tpPelvisShiftZ = 0.0;
    this._tpStanceLead = 0;
    this._tpStanceSpread = 0.0;
    this._tpHasLegPose = false;
    this._tpSteerPitchBias = 0.0;
    this._tpSteerYawBias = 0.0;
    this._tpSteerArcJitter = 0.0;
    this._tpSteerWristJitter = 0.0;
    this._tpIsFirstPersonStrike = false;
    this._tpSpinYaw = 0.0;
    this._tpFlipPitch = 0.0;
    this._tpSpinActive = false;
    this._tpPlungeHolding = false;
    this._tpPlungeHoldTime = 0.0;
    this._tpPlungeImpacted = false;
    if (this._tpLastPhysics) this._tpLastPhysics.isPlungeAttacking = false;
    this._tpBufferedSteer.active = false;
  }

  /**
   * Advances the 4-phase Third-Person Procedural Tap-Attack state machine (Zero-GC).
   * @private
   */
  _updateThirdPersonAttack(dt, physics) {
    const h = Math.min(0.05, Math.max(0.0001, dt));

    if (this._tpComboResetTimer > 0 && (!this.tpAttackActive || this.tpAttackPhase >= 3)) {
      this._tpComboResetTimer -= h;
      if (this._tpComboResetTimer <= 0) {
        this._tpComboResetTimer = 0;
        this.tpComboStep = 0;
        this.tpSprintComboStep = 0;
        this.tpSlideComboStep = 0;
        this.tpAirComboStep = 0;
      }
    }

    if (physics && physics.grounded) {
      this.tpAirComboStep = 0;
      if (!physics.isSliding && this.slidePoseWeight < 0.20) {
        this.tpSlideComboStep = 0;
      }
    }

    if (!this.tpAttackActive || !this._tpMove) {
      this.tpIsCutting = false;
      this.tpAttackPhase = 0;
      this.tpAttackWeight = 0.0;
      this.tpWristWeight *= Math.exp(-18.0 * h);
      if (this.tpWristWeight < 0.002) {
        this.tpWristWeight = 0.0;
        this.tpWristEuler.set(0, 0, 0, 'YXZ');
      }
      const decay = Math.exp(-16.0 * h);
      this._tpPelvisDrop *= decay;
      this._tpPelvisShiftZ *= decay;
      this._tpStanceSpread *= decay;
      if (Math.abs(this._tpPelvisDrop) < 0.0005) this._tpPelvisDrop = 0.0;
      if (Math.abs(this._tpPelvisShiftZ) < 0.0005) this._tpPelvisShiftZ = 0.0;
      if (this._tpStanceSpread < 0.005) {
        this._tpStanceSpread = 0.0;
        this._tpStanceLead = 0;
      }
      this._tpHasLegPose = false;
      return;
    }

    const ct = this.tpCombatTuning;
    const swayC = clamp(ct.swayCoupling ?? 1.0, 0.0, 1.6);
    const targetSwayRoll = clamp((-this.localLateralSpeed / 22.0) * 0.22 - clamp(this.filteredYawRate * 0.06, -0.18, 0.18), -0.32, 0.32) * swayC;
    const targetSwayYaw = clamp((this.localLateralSpeed / 24.0) * 0.16 + clamp(this.filteredYawRate * 0.08, -0.22, 0.22), -0.30, 0.30) * swayC;
    const swayBlend = 1.0 - Math.exp(-14.0 * h);
    this._tpSwayRoll += (targetSwayRoll - this._tpSwayRoll) * swayBlend;
    this._tpSwayYaw += (targetSwayYaw - this._tpSwayYaw) * swayBlend;

    this._tpTime += h;
    const move = this._tpMove;
    const powerScale = clamp(ct.swingPower || 1.0, 0.6, 1.6);

    // Phase 1: Anticipation Coil (weight gathers back; air_3 flips 360° forward into Meteor Plunge!)
    if (this.tpAttackPhase === 1) {
      const u = clamp(this._tpTime / this._tpWindupDur, 0, 1);
      // Take up the sword early in a long windup. Give the defender time
      // to read the raised edge, with zero slope at the actual release.
      const gather = this._tpWindupDur >= 0.18 ? 0.82 : 0.5;
      const ease = smoothstep(0, 1, u * (1.0 + gather * (1.0 - u)));
      this.tpAttackWeight = lerp(this._tpEntryWeight, 1.0, ease);
      this.tpWristWeight = lerp(this._tpWristEntryWeight, 1.0, ease);
      this.tpAttackProgress = u * 0.15;
      this.tpIsCutting = false;
      this._tpSpinYaw = 0.0;
      if (move.flipPitchWind) {
        this._tpFlipPitch = smoothstep(0.0, 1.0, u) * move.flipPitchWind;
        this._tpSpinActive = true;
      } else {
        this._tpFlipPitch = 0.0;
      }
      if (move.plungeHold && physics) {
        physics.isPlungeAttacking = true;
      }
      const plant = smoothstep(0, 0.66, u);
      const windDrop = (move.pelvisDropWind ?? (move.pelvisDrop * 0.45)) * powerScale;
      this._tpPelvisDrop = lerp(this._tpEntryDrop, windDrop, plant);
      const windZ = (move.pelvisZWind || 0) * SCALE;
      this._tpPelvisShiftZ = lerp(this._tpEntryReach, windZ, smoothstep(0.08, 0.84, u));
      this._tpStanceLead = move.stanceLead || 0;
      const targetSpread = (move.stanceSpread || 0) * (0.45 + 0.55 * ease);
      this._tpStanceSpread += (targetSpread - this._tpStanceSpread) * (1.0 - Math.exp(-16.0 * h));
      this._evalTpWindupPose(move, ease);

      if (u >= 1.0) {
        this.tpAttackPhase = 2;
        this._tpTime = 0.0;
        this._tpFlipPitch = 0.0;
        this._tpSpinActive = Boolean(move.spinYaw);
        this.tpIsCutting = true;
        this.tpAttackWeight = 1.0;
        this.tpWristWeight = 1.0;
        if (typeof this._tpCutCallback === 'function') {
          const meta = this._tpCutMeta;
          meta.id = move.id;
          meta.category = move.category;
          meta.isHeavy = move.isHeavy;
          meta.swooshSpeed = move.swooshSpeed * clamp(ct.masterSpeed || 1.0, 0.65, 1.65);
          meta.swooshPan = move.swooshPan;
          meta.lungeFwd = move.lungeFwd * clamp(ct.lungePower ?? 1.0, 0.0, 2.0);
          meta.stepSide = move.stepSide || 0;
          meta.sprintBurst = (move.sprintBurst || 0.0) * clamp(ct.lungePower ?? 1.0, 0.0, 2.0);
          meta.airLift = move.airLift;
          meta.trailPower = this.tpAttackPower;
          meta.comboStep = this.tpComboStep;
          meta.slideVaultPop = Boolean(move.slideVaultPop);
          meta.airRush = Boolean(move.airRush);
          meta.plungeHold = Boolean(move.plungeHold);
          meta.spinDir = move.spinDir || 0;
          meta.scrapeSparks = Boolean(move.scrapeSparks);
          meta.skidSpinDust = Boolean(move.skidSpinDust);
          this._tpCutCallback(meta);
        }
      }
      return;
    }

    // Phase 2: Explosive Crescent Whip Cut (+ Full 360° Spins & True Ground-Impact Falling Plunge-Hold!)
    if (this.tpAttackPhase === 2) {
      this._tpFlipPitch = 0.0;
      if (move.plungeHold && physics) {
        physics.isPlungeAttacking = true;
        if (!physics.grounded && this._tpTime >= this._tpCutDur * 0.46 && this._tpPlungeHoldTime < 1.15) {
          // Hold mid-plunge with blade locked overhead while rocketing down to impact terrain!
          this._tpTime = this._tpCutDur * 0.46;
          this._tpPlungeHolding = true;
          this._tpPlungeHoldTime += h;
          if (physics.velocity && physics.velocity.y > -28.0) {
            physics.velocity.y = Math.min(physics.velocity.y, -28.0);
          }
        } else if (physics.grounded && !this._tpPlungeImpacted) {
          // Touchdown! Detonate the crushing Helm-Breaker impact cut & shockwave!
          this._tpPlungeHolding = false;
          this._tpPlungeImpacted = true;
          this._tpTime = Math.max(this._tpTime, this._tpCutDur * 0.50);
          if (typeof this.onPlungeImpact === 'function') {
            this.onPlungeImpact(physics.position, this.tpAttackPower);
          }
        }
      }

      // Meet another blade in front of the sternum. Pay at most 120 ms
      // into the middle of a held stroke, even on a slow frame. Release
      // resumes from the current point with no rewind or second hit.
      const meet = this._tpCutDur * 0.32;
      if (this.pressing && !move.stepSide && !move.spinYaw && !this._tpBuffered &&
          (move.category === 'ground' || move.category === 'sprint') &&
          this._tpTime >= meet && this._tpTime - h < this._tpCutDur * 0.65) {
        const slow = Math.min(0.120 - this._pressDelay, Math.min(h, this._tpTime - meet) * 0.76);
        this._tpTime -= slow;
        this._pressDelay += slow;
      }
      const u = clamp(this._tpTime / this._tpCutDur, 0, 1);
      this.pressWeight = smoothstep(0, 0.052, this._pressDelay) * (1 - smoothstep(0.56, 0.88, u));
      if (move.spinYaw) {
        this._tpSpinYaw = _whipEase(clamp(u / 0.90, 0.0, 1.0)) * move.spinYaw;
        this._tpSpinActive = true;
      } else {
        this._tpSpinYaw = 0.0;
        this._tpSpinActive = false;
      }

      this.tpAttackWeight = 1.0;
      this.tpWristWeight = 1.0;
      this.tpAttackProgress = 0.15 + u * 0.70;
      this.tpIsCutting = (u <= 0.94);
      const wBody = _whipEase(clamp(u * 1.16, 0, 1));
      const windDrop = (move.pelvisDropWind ?? (move.pelvisDrop * 0.45)) * powerScale;
      const cutDrop = (move.pelvisDrop || 0) * powerScale;
      // Asymmetric drop/rise curve: ground_4/air_3 rocket DOWN; slide_2 & ground_2 surge UP!
      this._tpPelvisDrop = lerp(windDrop, cutDrop, wBody);
      this._tpPelvisShiftZ = lerp(move.pelvisZWind || 0, move.pelvisZEnd || 0, wBody) * SCALE * Math.min(1.25, powerScale);
      this._tpStanceLead = move.stanceLead || 0;
      this._tpStanceSpread = lerp(this._tpStanceSpread, move.stanceSpread || 0, 1.0 - Math.exp(-18.0 * h));
      this._evalTpCutPose(move, u);
      if (this.pressWeight) {
        const w = this.pressWeight;
        this._tpEvalUarmR[0] = lerp(this._tpEvalUarmR[0], -0.78, w);
        this._tpEvalUarmR[1] = lerp(this._tpEvalUarmR[1], 0.12, w);
        this._tpEvalUarmR[2] = lerp(this._tpEvalUarmR[2], -0.34, w);
        this._tpEvalFarmR = lerp(this._tpEvalFarmR, -0.79, w);
        this._tpEvalSpine[1] *= 1 - 0.83 * w;
        this._tpEvalPelvis[1] *= 1 - 0.83 * w;
      }

      if (u >= 1.0) {
        this._finishCut(physics);
        if (this._tpBuffered) {
          const bufPitch = this._tpBufferedPitch;
          const bufCb = this._tpBufferedCallback || this._tpCutCallback;
          const bufSteer = this._tpBufferedSteer.active ? this._tpBufferedSteer : null;
          this._tpBuffered = false;
          this.trigger3PAttack(physics, bufPitch, bufCb, bufSteer);
        }
      }
      return;
    }

    // Phase 3: Zanshin Follow-Through Inertia & Weight-Absorption Settle
    if (this.tpAttackPhase === 3) {
      if (this._tpBuffered) {
        const bufPitch = this._tpBufferedPitch;
        const bufCb = this._tpBufferedCallback || this._tpCutCallback;
        const bufSteer = this._tpBufferedSteer.active ? this._tpBufferedSteer : null;
        this._tpBuffered = false;
        this.trigger3PAttack(physics, bufPitch, bufCb, bufSteer);
        return;
      }
      const u = clamp(this._tpTime / this._tpHoldDur, 0, 1);
      this.tpAttackWeight = 1.0;
      this.tpWristWeight = 1.0;
      this.tpAttackProgress = 0.85 + u * 0.15;
      this.tpIsCutting = false;
      // Heavy finishers hold their deep crushing stance firmly before rising smoothly
      const holdDropRate = move.isHeavy ? 4.2 : 6.5;
      this._tpPelvisDrop *= Math.exp(-holdDropRate * h);
      this._tpPelvisShiftZ *= Math.exp(-3.8 * h);
      this._evalTpHoldPose(move, u);

      if (u >= 1.0) {
        this.tpAttackPhase = 4;
        this._tpTime = 0.0;
      }
      return;
    }

    // Phase 4: Graceful Recovery Back to Locomotion (Walk / Sprint / Slide / Air)
    if (this.tpAttackPhase === 4) {
      if (this._tpBuffered) {
        const bufPitch = this._tpBufferedPitch;
        const bufCb = this._tpBufferedCallback || this._tpCutCallback;
        const bufSteer = this._tpBufferedSteer.active ? this._tpBufferedSteer : null;
        this._tpBuffered = false;
        this.trigger3PAttack(physics, bufPitch, bufCb, bufSteer);
        return;
      }
      const u = clamp(this._tpTime / this._tpRecoverDur, 0, 1);
      const fade = 1.0 - (u * u * (3.0 - 2.0 * u));
      this.tpAttackWeight = fade;
      this.tpWristWeight = fade;
      this.tpIsCutting = false;
      this._tpPelvisDrop *= Math.exp(-12.0 * h);
      this._tpPelvisShiftZ *= Math.exp(-11.0 * h);
      this._tpStanceSpread *= Math.exp(-10.0 * h);
      this._evalTpHoldPose(move, 1.0);

      if (u >= 1.0) {
        this.tpAttackActive = false;
        this.tpAttackPhase = 0;
        this.tpAttackWeight = 0.0;
        this.tpWristWeight = 0.0;
        this.tpWristEuler.set(0, 0, 0, 'YXZ');
        this._tpMove = null;
        this._tpCutCallback = null;
        this._tpBufferedCallback = null;
        this._tpPelvisDrop = 0.0;
        this._tpPelvisShiftZ = 0.0;
        this._tpStanceLead = 0;
        this._tpStanceSpread = 0.0;
        this._tpHasLegPose = false;
        this._tpSteerPitchBias = 0.0;
        this._tpSteerYawBias = 0.0;
        this._tpSteerArcJitter = 0.0;
        this._tpSteerWristJitter = 0.0;
        this._tpIsFirstPersonStrike = false;
        this._tpSpinYaw = 0.0;
        this._tpFlipPitch = 0.0;
        this._tpSpinActive = false;
        this._tpPlungeHolding = false;
        this._tpPlungeHoldTime = 0.0;
        this._tpPlungeImpacted = false;
        if (physics) physics.isPlungeAttacking = false;
        this._tpBufferedSteer.active = false;
      }
    }
  }

  /** @private */
  _evalTpWindupPose(m, phase) {
    // Only the connected upper body needs the full windup target. The
    // wrist and the leg solver always follow the original attack clock.
    const t = this.dynamics.transfer.bridge ? 1 : phase;
    const ct = this.tpCombatTuning;
    const twistS = clamp(ct.torsoTwist ?? 1.0, 0.0, 1.6);
    const wristS = clamp(ct.wristWhip ?? 1.0, 0.0, 1.6);

    // Subtle pre-strike anticipation counter-coil right as windup finishes
    const coilExtra = Math.sin(t * Math.PI) * 0.04;

    for (let i = 0; i < 3; i++) {
      this._tpEvalPelvis[i] = lerp(this._tpEntryPelvis[i], m.pelvisWind[i] * twistS, t);
      this._tpEvalSpine[i]  = lerp(this._tpEntrySpine[i],  m.spineWind[i] * twistS, t);
      this._tpEvalUarmR[i]  = lerp(this._tpEntryUarmR[i],  m.uarmRWind[i], t);
      this._tpEvalUarmL[i]  = lerp(this._tpEntryUarmL[i],  m.uarmLWind[i], t);
    }
    this._tpEvalSpine[1] += Math.sign(m.spineWind[1] || 1) * coilExtra * twistS;
    this._tpEvalFarmR = lerp(this._tpEntryFarmR, m.farmRWind, t);
    this._tpEvalFarmL = lerp(this._tpEntryFarmL, m.farmLWind, t);

    // Apply live procedural cut-plane pitch & yaw steering during anticipation coil
    const steerPitch = this._tpSteerPitchBias;
    const steerYaw = this._tpSteerYawBias;
    if (steerPitch !== 0.0 || steerYaw !== 0.0) {
      this._tpEvalUarmR[0] -= steerPitch * 0.62 * t;
      this._tpEvalSpine[0] -= steerPitch * 0.24 * t;
      this._tpEvalSpine[1] -= steerYaw * 0.42 * t;
      this._tpEvalPelvis[1] -= steerYaw * 0.22 * t;
    }

    // Subtle 1P-only windup framing clearance so katana hilt & sleeve stay cleanly visible without clipping near-plane
    if (this._tpIsFirstPersonStrike) {
      if (this._tpEvalUarmR[0] < -2.45) {
        this._tpEvalUarmR[0] += 0.24 * t;
        this._tpEvalUarmR[2] -= 0.10 * t;
      } else if (this._tpEvalUarmR[0] > -0.60) {
        this._tpEvalUarmR[0] -= 0.14 * t;
        this._tpEvalFarmR += 0.14 * t;
      }
    }

    // Full-body martial legs (ground lunge / aerial knee tuck)
    if (m.legLWind && m.legRWind) {
      this._tpHasLegPose = true;
      for (let i = 0; i < 4; i++) {
        this._tpEvalLegL[i] = lerp(this._tpEntryLegL[i], m.legLWind[i], phase);
        this._tpEvalLegR[i] = lerp(this._tpEntryLegR[i], m.legRWind[i], phase);
      }
    } else {
      this._tpHasLegPose = false;
    }

    // Shortest-arc wrist interpolation (prevents 360° blade spin when chaining forehand -> backhand)
    const u = clamp(this._tpTime / this._tpWindupDur, 0, 1);
    const wrist = this.dynamics.transfer.bridge ? smoothstep(0.10, 1, u) : phase;
    const targetHz = m.handRWind[2];
    const startHz = this._tpEntryHandR[2];
    this._tpEvalHandR[0] = lerp(this._tpEntryHandR[0], m.handRWind[0], wrist) * wristS;
    this._tpEvalHandR[1] = lerp(this._tpEntryHandR[1], m.handRWind[1], wrist) * wristS;
    this._tpEvalHandR[2] = startHz + _wrapAngle(targetHz - startHz) * wrist;
    this.tpWristEuler.set(this._tpEvalHandR[0], this._tpEvalHandR[1], this._tpEvalHandR[2], 'YXZ');

    // Keep samurai gaze locked forward on target while torso coils
    const totalYaw = this._tpEvalPelvis[1] + this._tpEvalSpine[1];
    this._tpEvalHead[0] = -this._tpEvalSpine[0] * 0.48;
    this._tpEvalHead[1] = -totalYaw * 0.84;
    this._tpEvalHead[2] = -(this._tpEvalPelvis[2] + this._tpEvalSpine[2]) * 0.58;
  }

  /** @private */
  _evalTpCutPose(m, u) {
    const ct = this.tpCombatTuning;
    const pwr = clamp(ct.swingPower ?? 1.0, 0.6, 1.6);
    const twistS = clamp(ct.torsoTwist ?? 1.0, 0.0, 1.6);
    const wristS = clamp(ct.wristWhip ?? 1.0, 0.0, 1.6);
    const bowS = clamp(ct.arcCurvature ?? 1.0, 0.0, 1.5);

    // Proximal-to-distal martial whip chain: hips fire FIRST -> ribcage -> shoulder/elbow -> blade-tip wrist crack!
    const wPelvis = _whipEase(clamp(u * 1.18, 0, 1));
    const wSpine  = _whipEase(clamp((u - 0.025) / 0.92, 0, 1));
    const wArm    = _whipEase(clamp((u - 0.045) / 0.91, 0, 1));
    const wWrist  = _whipEase(clamp((u - 0.070) / 0.89, 0, 1));
    const arcSin  = Math.sin(wArm * Math.PI);

    for (let i = 0; i < 3; i++) {
      this._tpEvalPelvis[i] = _quadThruApex(m.pelvisWind[i], m.pelvisApex[i], m.pelvisEnd[i], wPelvis) * twistS;
      this._tpEvalSpine[i]  = _quadThruApex(m.spineWind[i],  m.spineApex[i],  m.spineEnd[i],  wSpine) * twistS;
      this._tpEvalUarmR[i]  = _quadThruApex(m.uarmRWind[i],  m.uarmRApex[i],  m.uarmREnd[i],  wArm);
      this._tpEvalUarmL[i]  = _quadThruApex(m.uarmLWind[i],  m.uarmLApex[i],  m.uarmLEnd[i],  wSpine);
    }

    // Add outward 3D spherical crescent arc bow, live movement sway & procedural cut-plane steering
    this._tpEvalUarmR[2] += m.arcBow[0] * arcSin * bowS * pwr;
    this._tpEvalUarmR[0] += m.arcBow[1] * arcSin * bowS * pwr + this._tpSteerArcJitter * arcSin;
    this._tpEvalSpine[1] += this._tpSwayYaw * 0.55;
    this._tpEvalSpine[2] += this._tpSwayRoll * 0.65;
    this._tpEvalPelvis[2] += this._tpSwayRoll * 0.35;

    const steerPitch = this._tpSteerPitchBias;
    const steerYaw = this._tpSteerYawBias;
    if (steerPitch !== 0.0 || steerYaw !== 0.0) {
      this._tpEvalUarmR[0] -= steerPitch * 0.78;
      this._tpEvalUarmR[1] -= steerYaw * 0.45;
      this._tpEvalSpine[0] -= steerPitch * 0.30;
      this._tpEvalSpine[1] -= steerYaw * 0.55;
      this._tpEvalPelvis[1] -= steerYaw * 0.30;
    }

    this._tpEvalFarmR = _quadThruApex(m.farmRWind, m.farmRApex, m.farmREnd, wArm);
    this._tpEvalFarmL = _quadThruApex(m.farmLWind, m.farmLApex, m.farmLEnd, wSpine);

    // Grounded cuts open the free arm through contact and fold back into the
    // authored finish. Opposing hip/rib roll leaves the blade path nearly unchanged.
    if ((m.category === 'ground' || m.category === 'sprint') && !m.spinYaw) {
      const reach = arcSin * (1 - this.slidePoseWeight) * (1 - this.airTime);
      const bank = Math.sign(m.spineEnd[1] - m.spineWind[1]) * reach * 0.075 * twistS;
      // Let the elbow trail the opening shoulder. Keep some bend at
      // extension so the off hand can catch the torso on the return.
      const elbowReach = Math.sin(Math.PI * _whipEase(clamp((u - 0.09) / 0.91, 0, 1)));
      this._tpEvalUarmL[2] += 0.36 * reach;
      this._tpEvalFarmL = lerp(this._tpEvalFarmL, -0.44, elbowReach * 0.72);
      this._tpEvalPelvis[2] += bank;
      this._tpEvalSpine[2] -= bank * 1.5;
    }

    if (this._tpIsFirstPersonStrike) {
      this._tpEvalUarmR[0] -= 0.08 * arcSin;
      this._tpEvalFarmR += 0.08 * arcSin;
    }

    // Full-body martial leg extension/lunge/scissor synchronized to hip whip
    if (m.legLWind && m.legLEnd && m.legRWind && m.legREnd) {
      this._tpHasLegPose = true;
      for (let i = 0; i < 4; i++) {
        this._tpEvalLegL[i] = lerp(m.legLWind[i], m.legLEnd[i], wPelvis);
        this._tpEvalLegR[i] = lerp(m.legRWind[i], m.legREnd[i], wPelvis);
      }
    } else {
      this._tpHasLegPose = false;
    }

    // Dynamic wrist radial extension & blade edge roll + razor apex whip flick
    const wristFlick = arcSin * 0.28 * pwr;
    this._tpEvalHandR[0] = (_quadThruApex(m.handRWind[0], m.handRApex[0], m.handREnd[0], wWrist) + wristFlick) * wristS;
    this._tpEvalHandR[1] = (_quadThruApex(m.handRWind[1], m.handRApex[1], m.handREnd[1], wWrist) + this._tpSwayYaw * 0.35) * wristS;
    this._tpEvalHandR[2] = _quadThruApex(m.handRWind[2], m.handRApex[2], m.handREnd[2], wWrist) + this._tpSteerWristJitter * arcSin;
    this.tpWristEuler.set(this._tpEvalHandR[0], this._tpEvalHandR[1], this._tpEvalHandR[2], 'YXZ');

    // Counter-rotate head so fighter keeps fierce eye-lock on target throughout torso torque
    const totalYaw = this._tpEvalPelvis[1] + this._tpEvalSpine[1];
    this._tpEvalHead[0] = -this._tpEvalSpine[0] * 0.52;
    this._tpEvalHead[1] = -totalYaw * 0.86;
    this._tpEvalHead[2] = -(this._tpEvalPelvis[2] + this._tpEvalSpine[2]) * 0.62;
  }

  /** @private */
  _evalTpHoldPose(m, u) {
    const ct = this.tpCombatTuning;
    const pwr = clamp(ct.swingPower ?? 1.0, 0.6, 1.6);
    const twistS = clamp(ct.torsoTwist ?? 1.0, 0.0, 1.6);
    const wristS = clamp(ct.wristWhip ?? 1.0, 0.0, 1.6);

    // 2-Stage Zanshin Follow-Through: momentum overshoot -> damped kinetic recoil settle -> poised breath
    const overshootWave = Math.sin(Math.min(1.0, u * 1.55) * Math.PI) * Math.exp(-u * 2.3) * pwr;
    const recoilSettle = -Math.sin(Math.min(1.0, u * 2.15) * Math.PI) * Math.exp(-u * 3.6) * 0.28 * pwr;
    const kineticWave = overshootWave + recoilSettle;
    const breath = Math.sin(this.time * 4.5) * 0.022;
    const heavySnap = m.isHeavy ? 1.25 : 1.0;

    for (let i = 0; i < 3; i++) {
      this._tpEvalPelvis[i] = (m.pelvisEnd[i] + m.overshoot[i] * kineticWave * 0.28 * heavySnap) * twistS;
      this._tpEvalSpine[i]  = (m.spineEnd[i] + m.overshoot[i] * kineticWave * 0.55 * heavySnap) * twistS;
      this._tpEvalUarmR[i]  = m.uarmREnd[i] + m.overshoot[i] * kineticWave;
      this._tpEvalUarmL[i]  = m.uarmLEnd[i] - m.overshoot[i] * kineticWave * 0.42;
    }
    this._tpEvalSpine[0] += breath + (m.isHeavy ? overshootWave * 0.06 : 0.0) - this._tpSteerPitchBias * 0.24;
    this._tpEvalSpine[1] += this._tpSwayYaw * 0.45 - this._tpSteerYawBias * 0.40;
    this._tpEvalSpine[2] += this._tpSwayRoll * 0.50;
    this._tpEvalUarmR[0] -= this._tpSteerPitchBias * 0.65;
    this._tpEvalUarmR[1] -= this._tpSteerYawBias * 0.35;

    // Elbow micro-extension follow-through & crisp draw back into poised guard
    this._tpEvalFarmR = m.farmREnd + overshootWave * 0.14 - recoilSettle * 0.10 + breath * 1.1;
    this._tpEvalFarmL = m.farmLEnd - overshootWave * 0.12;

    // The hips release first, then the chest and elbows follow.
    const hips = smoothstep(0.04, 0.86, u);
    const chest = smoothstep(0.18, 1.0, u);
    const elbow = smoothstep(0.28, 1.0, u);
    const release = m.isHeavy ? 0.72 : 1;
    this._tpEvalPelvis[1] *= 1 - 0.48 * hips * release;
    this._tpEvalPelvis[2] *= 1 - 0.55 * hips;
    this._tpEvalSpine[0] *= 1 - 0.36 * chest * release;
    this._tpEvalSpine[1] *= 1 - 0.32 * chest * release;
    this._tpEvalSpine[2] *= 1 - 0.48 * chest;
    this._tpEvalUarmL[0] = lerp(this._tpEvalUarmL[0], -0.32, 0.62 * chest);
    this._tpEvalUarmL[2] = lerp(this._tpEvalUarmL[2], 0.36, 0.72 * chest);
    this._tpEvalFarmL = lerp(this._tpEvalFarmL, -1.08, 0.78 * elbow);
    this._tpEvalFarmR = lerp(this._tpEvalFarmR, -0.86, 0.46 * elbow * release);

    if (m.legLEnd && m.legREnd) {
      this._tpHasLegPose = true;
      const tuck = m.category === 'air' ? 1 - 0.35 * smoothstep(0.18, 1, u) : 1;
      for (let i = 0; i < 4; i++) {
        this._tpEvalLegL[i] = m.legLEnd[i] * tuck;
        this._tpEvalLegR[i] = m.legREnd[i] * tuck;
      }
    } else {
      this._tpHasLegPose = false;
    }

    this._tpEvalHandR[0] = (m.handREnd[0] + m.overshoot[0] * kineticWave * 0.90) * wristS;
    this._tpEvalHandR[1] = (m.handREnd[1] + m.overshoot[1] * kineticWave * 0.90) * wristS;
    this._tpEvalHandR[2] = m.handREnd[2];
    this.tpWristEuler.set(this._tpEvalHandR[0], this._tpEvalHandR[1], this._tpEvalHandR[2], 'YXZ');

    const totalYaw = this._tpEvalPelvis[1] + this._tpEvalSpine[1];
    this._tpEvalHead[0] = -this._tpEvalSpine[0] * 0.50 + (m.isHeavy ? overshootWave * 0.05 : 0.0);
    this._tpEvalHead[1] = -totalYaw * 0.84;
    this._tpEvalHead[2] = -(this._tpEvalPelvis[2] + this._tpEvalSpine[2]) * 0.58;
  }

  /**
   * Triggers a procedural upper-body sword slash gesture (legacy / 1P & remote puppet compatibility).
   * @param {'horizontal'|'thrust'} [type='horizontal']
   * @param {number} [duration=0.28]
   */
  triggerSlash(type = 'horizontal', duration = 0.28) {
    this.slashType = type;
    this.slashTime = 0;
    this.slashDuration = Math.max(0.1, duration);
    this.isSlashing = true;
  }

  /**
   * Updates manual mouse-aim tracking for freestyle drag in 3rd person.
   * @param {number} pitch
   * @param {number} yaw
   * @param {boolean} active
   */
  setManualAim(pitch, yaw, active) {
    // Ease away from the last held orientation when the button is released.
    if (active) {
      this.manualAimPitch = pitch;
      this.manualAimYaw = yaw;
    }
    this.manualAimActive = active;
  }

  /**
   * Returns current dynamic kinetic angles (subtle banking roll) for camera harmonization.
   * Redundant pitch/nod removed: physical head bone faceAnchor is the sole source of gait motion.
   * @returns {{ pitch: number, roll: number, yaw: number }}
   */
  getKineticAngles() {
    this._kineticAnglesOut.pitch = 0;
    this._kineticAnglesOut.roll = this.bankRoll;
    this._kineticAnglesOut.yaw = 0;
    return this._kineticAnglesOut;
  }

  /**
   * Computes the exact net camera-frame head orientation residual (pitch nod, yaw follow-through,
   * and Z-roll tilt) produced by full-body combat across pelvis + spine + counter-rotated head.
   * Used by CameraSystem._updateFirstPerson() for aim-safe 1P combat head motion matching 3P.
   * Zero-GC: mutates and returns pre-allocated _combatHeadAnglesOut.
   *
   * @param {Object} [out]
   * @returns {{ pitch: number, yaw: number, roll: number, weight: number }}
   */
  getCombatHeadAngles(out = this._combatHeadAnglesOut) {
    const wTP = this.tpAttackActive ? clamp(this.tpAttackWeight, 0.0, 1.0) : 0.0;
    if (wTP <= 0.001) {
      out.pitch = 0.0;
      out.yaw = 0.0;
      out.roll = 0.0;
      out.weight = 0.0;
      return out;
    }

    const slideAtten = 1.0 - this.slidePoseWeight * 0.85;
    const airAtten = 1.0 - this.airTime * 0.45;
    const coreScale = wTP * slideAtten * airAtten;

    // Net body-local head angles (+Z forward, +X left, +Y up)
    const bodyPitch = this._tpEvalPelvis[0] * coreScale
      + this._tpEvalSpine[0] * wTP * (1.0 - this.slidePoseWeight * 0.50)
      + this._tpEvalHead[0] * wTP;
    const bodyYaw = this._tpEvalPelvis[1] * wTP * (1.0 - this.slidePoseWeight * 0.35)
      + this._tpEvalSpine[1] * wTP
      + this._tpEvalHead[1] * wTP;
    const bodyRoll = this._tpEvalPelvis[2] * coreScale
      + this._tpEvalSpine[2] * wTP
      + this._tpEvalHead[2] * wTP;

    // Convert body local (+Z fwd, +X left, +Y up) -> camera local (-Z fwd, +X right, +Y up)
    out.pitch = -bodyPitch;
    out.yaw = bodyYaw;
    out.roll = -bodyRoll;
    out.weight = wTP;
    return out;
  }

  /**
   * Clear animation callbacks and controller references.
   */
  dispose() {
    if (this._guiFolders && this._guiFolders.length > 0) {
      for (let i = 0; i < this._guiFolders.length; i++) {
        try { this._guiFolders[i]?.destroy?.(); } catch (_) {}
      }
      this._guiFolders.length = 0;
    }
    this._trajectoryControllers = [];
    this._tpCombatControllers = [];
    this._tpCutCallback = null;
    this._tpBufferedCallback = null;
    this._tpLastPhysics = null;
  }
}
