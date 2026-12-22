/**
 * PostureSystem.js — Project A.G.Y. (Prototype: 2D Rolling Balance Ball & Escalating Slip Risk)
 *
 * Self-contained, Zero-GC, easily toggleable/removable prototype simulating physical
 * Center-of-Gravity balance as a **smooth 2nd-order rolling ball inside a shallow bowl**:
 *
 *      b'' = F_inertia + F_turn + F_air - k_bowl * b - c_damp * b'
 *
 *  - ZERO sword-attack, combo, or slow-walk disbalancing.
 *  - SMOOTH ~3-SECOND STABILIZATION: When a turn, sprint track reversal, or mid-air lean
 *    rolls the balance ball outward, it does NOT snap straight back — it rolls organically
 *    with momentum and smoothly glides back to center over ~3 seconds.
 *  - HIGH-SENSITIVITY TURNS & TRACK CHANGES:
 *      * Sharp sprint turns (mouse carving or A/D steering at speed) apply real centrifugal
 *        force throwing the ball outward of the turn!
 *      * Sudden sprint track reversals (W->S, A->D, 90°–180° snaps) kick velocity along your
 *        pre-brake inertia vector, visibly leaning the 3D Ronin and raising escalating slip risk.
 *      * Voluntary Slide, Hard-Stop, Ground-Grip (C/Ctrl), and Break-Fall Ukemi dampen the
 *        ball's momentum and smoothly pull it home.
 *  - MID-AIR DIRECTIONAL BALANCE & COUNTER-BALANCING:
 *      * Steering across the flight path leans the body in proportion to stick travel.
 *        Continuing along the jump trajectory stays balanced. Counter-steering
 *        arrests an outward lean and draws the ball toward the center.
 *  - ESCALATING SLIP/TRIP CHANCE (2-Stage, Never Sudden Scripted Wall):
 *      * Stage 1: directional near-trip stumble catch (`posture_stumble`).
 *      * Stage 2: critical instability + sprint speed -> physical Rapier Ragdoll trip.
 *
 * Toggle off cleanly at any time via `POSTURE_CONFIG.enabled = false` or the live lil-gui switch.
 */

import * as THREE from 'three';

export const POSTURE_CONFIG = {
    enabled: true,                  // Master prototype switch (false = 100% dormant zero-overhead)
    maxStrain: 100,

    // Equilibrium & Risk Thresholds (ball radius r in 0..1 -> strain 0..100)
    mushinThreshold: 0.14,          // <= 14% near center held calmly locks MUSHIN
    mushinHoldSec: 1.15,
    leaningThreshold: 0.36,         // Visible off-balance lean warning begins
    slipStartThreshold: 0.54,       // Ground shock slip-chance begins above 54% ball radius
    landSlipStartThreshold: 0.44,   // Tilted aerial landing slip-chance begins above 44%
    criticalThreshold: 0.78,        // High fall risk / red outer-rim critical zone

    // Shallow-Bowl 2nd-Order Rolling Ball Physics (~3.0s smooth stabilization!)
    // Natural freq omega = sqrt(2.40) ≈ 1.55 rad/s, zeta ≈ 0.88 -> smooth ~3.0s settle with zero jitter!
    bowlStiffnessGround: 2.40,      // Restoring gravity toward center on ground
    bowlDampingGround: 2.74,        // Smooth viscous rolling damping on ground
    bowlStiffnessCalm: 2.95,        // Slightly firmer centering when standing still
    bowlDampingCalm: 3.15,
    bowlStiffnessCrouch: 7.20,      // Holding C/Ctrl lowers center of gravity -> strong firm stabilization!
    bowlDampingCrouch: 5.20,
    bowlStiffnessSlide: 4.80,       // Voluntary slide actively absorbs inertia back toward center
    bowlDampingSlide: 4.20,
    bowlStiffnessAir: 1.85,         // Gentle mid-air re-centering when staying still (~3.2s settle)
    bowlDampingAir: 2.38,

    // Crouch / Low-CG Balance Protection (C / Ctrl)
    crouchFallPrevention: 0.85,     // 85% reduction in balance-fall chance (tunable 80-90%) while holding C/Ctrl!
    crouchPushDamp: 0.45,           // 55% resistance to incoming balance shoves while crouched/braced

    // Increased Sensitivity: Sprint Centrifugal Turns + Track Reversals
    sprintMinSpeed: 9.0,            // Responsive threshold (above walk ~6.3, kicks in early during sprint!)
    turnCentrifugalGain: 1.95,      // Lean from actual trajectory curvature
    trackCutAlignStart: 0.55,       // alignDot <= 0.55 (~56°+ sharp cut) pushes the ball
    trackCutForce: 6.8,             // Continuous inertia push force while fighting momentum
    trackCutVelKick: 2.55,          // Smooth velocity impulse injected into ball on sudden track snap
    trackShockCooldownSec: 0.28,    // Min interval between slip-chance rolls on ground shocks

    // Mid-air directional lean and counter-balancing
    airInputAccel: 7.2,             // Full stick across the flight path
    airCounterAccel: 14.5,          // Pushing COUNTER direction brakes & rolls marble back fast!
    airCounterCenterDamp: 5.2,      // Extra pocket damping near 0 while counter-steering (clean anti-overshoot)
    airBraceStiffness: 5.5,         // Holding Ground-Grip (C/Ctrl) in air steadies landing ball
    airBraceDamping: 4.6,

    // Skillful Balance Resets (smooth centering pulls / damping)
    zanshinCalmHoldSec: 0.85,       // Calm breath after being off-balance helps settle the ball
    zanshinCenterPull: 0.30,
    hitLandedPull: 0.14,
    harmonicMovePull: 0.08,
    hardStopPull: 0.32,
    groundGripPull: 0.56,
    ukemiPerfectPull: 0.85,
    ukemiStandardPull: 0.50,

    // Combat Clashes & Impacts (normalized velocity/position shove)
    clashBasePush: 0.20,
    hitLightPush: 0.26,
    hitHeavyPush: 0.44,
    hardLandPushMax: 0.28,

    // Escalating Slip / Trip Probabilities (organic chance, NEVER sudden scripted wall!)
    slipChanceMin: 0.16,
    slipChanceMid: 0.44,
    slipChanceMax: 0.78,
    stumbleLockSec: 0.55,
    stumblePoseSec: 0.86,
    tripRagdollSpeed: 13.0,
    postSlipPullTo: 0.28,
    slipGraceSec: 1.10
};

const _scratchTripImpulse = new THREE.Vector3();
const _scratchCarryVel = new THREE.Vector3();
const _scratchTripOpts = { isTrip: true, carryVelocity: _scratchCarryVel, sideSign: 1 };
const _scratchClashResult = {
    outcome: 'even',
    pushMult: 1.0,
    strainDelta: 16.0,
    sparkPowerMult: 1.0,
    brokePosture: false
};
const _scratchSpring = { x: 0, v: 0 };

function _clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function _wrapAngle(a) {
    let r = a;
    while (r > Math.PI) r -= Math.PI * 2;
    while (r < -Math.PI) r += Math.PI * 2;
    return r;
}

function _stepCriticalSpring(x, v, target, omega, dt) {
    const dx = x - target;
    const e = Math.exp(-omega * dt);
    const c1 = dx;
    const c2 = v + omega * dx;
    _scratchSpring.x = target + (c1 + c2 * dt) * e;
    _scratchSpring.v = (c2 - omega * (c1 + c2 * dt)) * e;
    return _scratchSpring;
}

export class PostureSystem {
    /**
     * @param {Object} player - Parent Player coordinator
     */
    constructor(player) {
        this.player = player;
        this.enabled = Boolean(POSTURE_CONFIG.enabled);

        // 2D Rolling Balance Ball inside unit bowl (r <= 1.0):
        // balanceX: -1 Left, +1 Right | balanceZ: +1 Forward, -1 Backward
        this.balanceX = 0.0;
        this.balanceZ = 0.0;
        this.balanceVelX = 0.0;
        this.balanceVelZ = 0.0;
        this.instability = 0.0;     // 0..1 = min(1, hypot(balanceX, balanceZ))
        this.strain = 0.0;          // 0..100 compatibility readout (= instability * 100)
        this.maxStrain = POSTURE_CONFIG.maxStrain;
        this.slipRisk = 0.0;        // 0..1 escalating slip probability

        this.state = 'composed';    // 'mushin' | 'composed' | 'rattled' | 'brink' | 'broken'
        this.isMushin = false;
        this.isCrouchBraced = false;
        this.isStumbling = false;
        this.stumbleTimer = 0.0;
        this.stumbleLockTimer = 0.0;
        this.stumbleSide = 1;
        this._breakGraceTimer = 0.0;
        this._breakBannerTimer = 0.0;

        // Motion & turning history (Zero-GC scalars)
        this._trackShockCooldown = 0.0;
        this._turnShockCooldown = 0.0;
        this._wasCuttingTrack = false;
        this._prevHorizVelX = 0.0;
        this._prevHorizVelZ = 0.0;
        this._carryVelX = 0.0;
        this._carryVelZ = 0.0;
        this._stumbleCarryX = 0.0;
        this._stumbleCarryZ = 0.0;
        this._stumbleCarryTimer = 0.0;
        this._prevVelHeading = 0.0;
        this._hasPrevVelHeading = false;
        this._smoothTurnRate = 0.0;
        this._mushinCalmTimer = 0.0;
        this._zanshinCalmTimer = 0.0;
        this._zanshinReady = false;
        this._lastPushDirX = 1;

        // Zero-GC deterministic xorshift32 PRNG for organic slip/trip probability rolls
        this._rngState = 0x6d2b79f5;
        this._testRollOverride = null; // Optional [0..1] override for deterministic unit tests

        // Smooth 3D body directional lean & wobble springs (fed into ProceduralAnimator)
        this.wobbleLevel = 0.0;
        this.wobbleRoll = 0.0;
        this.wobblePitch = 0.0;
        this.wobbleJolt = 0.0;
        this.calmBlend = 0.0;
        this._wobbleRollVel = 0.0;
        this._wobblePitchVel = 0.0;
        this._wobblePhase = 0.0;

        this._guiFolder = null;

        this._setupGui();
    }

    // Feed an early, progressive warning back into sprint steering. A clean
    // run, a brace or a disabled prototype always has full control.
    get steeringLoad() {
        if (!this.enabled || !POSTURE_CONFIG.enabled || this.isCrouchBraced) return 0;
        const start = POSTURE_CONFIG.leaningThreshold;
        const t = _clamp((this.instability - start) / (1 - start), 0, 1);
        return t * t * (3 - 2 * t);
    }

    /** @private */
    _rnd() {
        if (typeof this._testRollOverride === 'number') {
            return this._testRollOverride;
        }
        let x = this._rngState;
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        this._rngState = x;
        return (x >>> 0) * 2.3283064365386963e-10;
    }

    /** @private */
    _setupGui() {
        const gui = this.player?.gui;
        if (!gui || typeof gui.addFolder !== 'function') return;
        try {
            const folder = gui.addFolder('Posture / Balance Ball (Prototype)');
            folder.add(this, 'enabled').name('Enable Balance Ball').onChange((val) => {
                POSTURE_CONFIG.enabled = Boolean(val);
                if (!val) {
                    this.reset(true);
                    this._syncAnimator(0, 0, 0, 0, 0, 0, 0, 0);
                }
            });
            folder.add(POSTURE_CONFIG, 'turnCentrifugalGain', 0.4, 4.5, 0.05).name('Turn Sensitivity');
            folder.add(POSTURE_CONFIG, 'trackCutVelKick', 0.8, 5.0, 0.1).name('Reversal Kick');
            folder.add(POSTURE_CONFIG, 'airInputAccel', 2.0, 11.0, 0.2).name('Air Lean Sensitivity');
            folder.add(POSTURE_CONFIG, 'airCounterAccel', 5.0, 20.0, 0.5).name('Air Counter-Steer');
            folder.add(POSTURE_CONFIG, 'bowlStiffnessGround', 0.8, 6.0, 0.1).name('Bowl Centering');
            folder.add(POSTURE_CONFIG, 'crouchFallPrevention', 0.50, 0.95, 0.01).name('Crouch Fall Save');
            folder.add(POSTURE_CONFIG, 'slipChanceMax', 0.2, 1.0, 0.05).name('Max Slip Chance');
            folder.close();
            this._guiFolder = folder;
        } catch (_) {}
    }

    /**
     * Resets 2D rolling ball position, velocity, slip timers, and stumble state cleanly.
     * @param {boolean} [silent=false]
     */
    reset(silent = false) {
        this.balanceX = 0.0;
        this.balanceZ = 0.0;
        this.balanceVelX = 0.0;
        this.balanceVelZ = 0.0;
        this.instability = 0.0;
        this.strain = 0.0;
        this.slipRisk = 0.0;
        this.state = 'composed';
        this.isMushin = false;
        this.isCrouchBraced = false;
        this.isStumbling = false;
        this.stumbleTimer = 0.0;
        this.stumbleLockTimer = 0.0;
        this._breakGraceTimer = 0.0;
        this._breakBannerTimer = 0.0;
        this._trackShockCooldown = 0.0;
        this._turnShockCooldown = 0.0;
        this._wasCuttingTrack = false;
        this._prevHorizVelX = 0.0;
        this._prevHorizVelZ = 0.0;
        this._carryVelX = 0.0;
        this._carryVelZ = 0.0;
        this._stumbleCarryX = 0.0;
        this._stumbleCarryZ = 0.0;
        this._stumbleCarryTimer = 0.0;
        this._prevVelHeading = 0.0;
        this._hasPrevVelHeading = false;
        this._smoothTurnRate = 0.0;
        this._mushinCalmTimer = 0.0;
        this._zanshinCalmTimer = 0.0;
        this._zanshinReady = false;
        this.wobbleLevel = 0.0;
        this.wobbleRoll = 0.0;
        this.wobblePitch = 0.0;
        this.wobbleJolt = 0.0;
        this.calmBlend = 0.0;
        this._wobbleRollVel = 0.0;
        this._wobblePitchVel = 0.0;
        this._syncAnimator(0, 0, 0, 0, 0, 0, 0, 0);
    }

    /**
     * Enforces smooth unit-bowl rim constraint and refreshes instability/strain/slipRisk.
     * @private
     */
    _refreshMetrics(isAirborne = false) {
        const mag = Math.hypot(this.balanceX, this.balanceZ);
        if (mag > 1.0) {
            const nx = this.balanceX / mag;
            const nz = this.balanceZ / mag;
            this.balanceX = nx;
            this.balanceZ = nz;
            // Absorb outward rim velocity cleanly while allowing smooth tangential rolling along rim
            const radialVel = this.balanceVelX * nx + this.balanceVelZ * nz;
            if (radialVel > 0.0) {
                this.balanceVelX -= nx * radialVel * 1.15;
                this.balanceVelZ -= nz * radialVel * 1.15;
            }
            this.instability = 1.0;
        } else {
            this.instability = mag;
        }
        this.strain = this.instability * this.maxStrain;
        const startT = isAirborne ? POSTURE_CONFIG.landSlipStartThreshold : POSTURE_CONFIG.slipStartThreshold;
        const rawRisk = this._computeSlipProbability(this.instability, startT);
        const crouchKeep = this.isCrouchBraced ? (1.0 - _clamp(POSTURE_CONFIG.crouchFallPrevention, 0.0, 0.98)) : 1.0;
        this.slipRisk = rawRisk * crouchKeep;
        if (this.instability >= 0.28) {
            this._zanshinReady = true;
        }
        if (this.isMushin && this.instability > POSTURE_CONFIG.mushinThreshold) {
            this.isMushin = false;
        }
    }

    /** @private */
    _computeSlipProbability(instab, startT) {
        if (instab < startT) return 0.0;
        const crit = POSTURE_CONFIG.criticalThreshold;
        if (instab <= crit) {
            const u = _clamp((instab - startT) / Math.max(0.05, crit - startT), 0.0, 1.0);
            return POSTURE_CONFIG.slipChanceMin + (POSTURE_CONFIG.slipChanceMid - POSTURE_CONFIG.slipChanceMin) * u;
        }
        const u = _clamp((instab - crit) / Math.max(0.05, 1.0 - crit), 0.0, 1.0);
        return POSTURE_CONFIG.slipChanceMid + (POSTURE_CONFIG.slipChanceMax - POSTURE_CONFIG.slipChanceMid) * u;
    }

    /**
     * Injects a smooth directional balance impulse into the rolling ball (both gentle initial nudge
     * and rolling velocity so the marble visibly glides outward!) and optionally rolls slip risk.
     *
     * @param {number} dx - Local Right (+) / Left (-) push
     * @param {number} dz - Local Forward (+) / Backward (-) push
     * @param {string} [tag='']
     * @param {boolean} [allowSlipRoll=false]
     * @param {boolean} [forceRagdollIfSlip=false]
     * @returns {boolean} True if a stumble or ragdoll trip occurred
     */
    pushBalance(dx, dz, tag = '', allowSlipRoll = false, forceRagdollIfSlip = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return false;
        if (this.player?.isDead) return false;
        const body = this.player?.body;
        if (body?.ragdollSystem?.active || body?.animator?.getUp?.active) return false;

        let scale = 1.0;
        if (this._breakGraceTimer > 0 && !forceRagdollIfSlip) {
            scale = 0.30;
        }
        if (this.isCrouchBraced && !forceRagdollIfSlip) {
            scale *= POSTURE_CONFIG.crouchPushDamp;
        }

        const sdx = (Number(dx) || 0) * scale;
        const sdz = (Number(dz) || 0) * scale;

        // Smooth rolling ball impulse: part immediate shift + strong rolling velocity for organic glide!
        this.balanceX += sdx * 0.42;
        this.balanceZ += sdz * 0.42;
        this.balanceVelX = _clamp(this.balanceVelX + sdx * 3.1, -6.5, 6.5);
        this.balanceVelZ = _clamp(this.balanceVelZ + sdz * 3.1, -6.5, 6.5);

        const isAir = Boolean(body?.physics && !body.physics.grounded);
        this._refreshMetrics(isAir);

        this._mushinCalmTimer = 0.0;
        this._zanshinCalmTimer = 0.0;

        // Kick directional 3D wobble spring
        const pushMag = Math.hypot(sdx, sdz);
        if (pushMag > 0.02) {
            this._wobbleRollVel += _clamp(sdx * 4.8, -5.5, 5.5);
            this._wobblePitchVel += _clamp(sdz * 4.2, -4.5, 4.5);
            this.wobbleJolt = _clamp(Math.max(this.wobbleJolt, pushMag * (0.50 + this.instability * 0.85)), 0.0, 1.0);
        }

        let slipped = false;
        if (allowSlipRoll && this._breakGraceTimer <= 0) {
            const startT = isAir ? POSTURE_CONFIG.landSlipStartThreshold : POSTURE_CONFIG.slipStartThreshold;
            // Include projected short-horizon roll so fast outward kicks at rim count accurately
            const projInstab = Math.min(1.0, Math.hypot(
                this.balanceX + this.balanceVelX * 0.12,
                this.balanceZ + this.balanceVelZ * 0.12
            ));
            const evalInstab = Math.max(this.instability, projInstab);
            let chance = this._computeSlipProbability(evalInstab, startT);
            if (this.isCrouchBraced && !forceRagdollIfSlip) {
                chance *= (1.0 - _clamp(POSTURE_CONFIG.crouchFallPrevention, 0.0, 0.98));
            }
            if (chance > 0.0 && this._rnd() < chance) {
                slipped = this._executeSlipOrTrip(tag || 'SLIP', forceRagdollIfSlip);
            }
        }

        this._updateStateLabel();
        return slipped;
    }

    /**
     * Smoothly dampens ball velocity & pulls the rolling marble back toward dead center (0, 0).
     * @param {number} pullAmount - Magnitude reduction in [0..1]
     * @param {string} [tag='']
     */
    pullTowardCenter(pullAmount, tag = '') {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        if (!pullAmount || pullAmount <= 0) return;
        const prev = this.instability;
        if (prev > 0.0001) {
            const nextMag = Math.max(0.0, prev - pullAmount);
            const ratio = nextMag / prev;
            this.balanceX *= ratio;
            this.balanceZ *= ratio;
        }
        const dampVel = Math.max(0.15, 1.0 - pullAmount * 1.15);
        this.balanceVelX *= dampVel;
        this.balanceVelZ *= dampVel;
        const isAir = Boolean(this.player?.body?.physics && !this.player.body.physics.grounded);
        this._refreshMetrics(isAir);
        this._wobbleRollVel *= 0.45;
        this._wobblePitchVel *= 0.45;
        this.wobbleJolt *= 0.35;
        if (this.instability < 0.16) {
            this._zanshinReady = false;
        }
        this._updateStateLabel();
    }

    /** Compatibility alias: adds scalar strain (0..100 scale). */
    addStrain(amount, tag = '', sideSign = 0, forceRagdollOnBreak = false) {
        const mag = _clamp((Number(amount) || 0) / this.maxStrain, 0, 1);
        if (mag <= 0) return false;
        const dirX = sideSign !== 0 ? (sideSign > 0 ? 1 : -1) : ((this._lastPushDirX = -this._lastPushDirX));
        return this.pushBalance(dirX * mag * 0.78, mag * 0.62, tag, true, forceRagdollOnBreak);
    }

    /** Compatibility alias: recovers scalar strain (0..100 scale). */
    recoverStrain(amount, tag = '') {
        this.pullTowardCenter((Number(amount) || 0) / this.maxStrain, tag);
    }

    /** Sword attacks NEVER disbalance the Ronin! Clean rhythm clicks gently center the marble. */
    recordAttackInput(_isMidSwingBusy = false, isRhythmWindow = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        if (isRhythmWindow && this.instability > 0.06) {
            this.pullTowardCenter(0.06, this.instability >= 0.25 ? 'CENTERED' : '');
        }
    }

    /** Sword swings cost ZERO balance! Harmonic kinetic cuts gently help stabilize momentum. */
    recordSwing(moveMeta = null) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        if (moveMeta && this.instability > 0.08) {
            const id = moveMeta.id || '';
            const isHarmonic = (
                id === 'stance_draw' || id === 'turn_l' || id === 'turn_r' ||
                id === 'slide_1' || id === 'slide_2'
            );
            if (isHarmonic) {
                this.pullTowardCenter(POSTURE_CONFIG.harmonicMovePull, '');
            }
        }
    }

    /** Connecting a blade strike restores offensive balance. */
    recordHitLanded() {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        this.pullTowardCenter(POSTURE_CONFIG.hitLandedPull, this.instability >= 0.22 ? 'POISE' : '');
    }

    /** Normal jumps cost ZERO balance. */
    recordJump() {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        this._mushinCalmTimer = 0.0;
    }

    /**
     * Ground touchdown check:
     * - Braced landings (Ground-Grip / Ukemi) = 0% trip risk & strong re-centering!
     * - Centered landings (< 44% tilted) = 0% trip risk!
     * - Tilted aerial landings (>= 44%) roll an escalating slip/stumble/trip chance
     *   in the exact direction the balance ball leaned in mid-air!
     */
    recordLanding(impactNorm = 0, wasBraced = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return false;
        if (wasBraced) {
            this.pullTowardCenter(POSTURE_CONFIG.groundGripPull, '');
            return false;
        }

        if (impactNorm >= 0.55) {
            const frac = _clamp((impactNorm - 0.55) / 0.85, 0.0, 1.0);
            const extra = frac * POSTURE_CONFIG.hardLandPushMax;
            if (this.instability > 0.08) {
                this.balanceVelX += (this.balanceX / this.instability) * extra * 2.2;
                this.balanceVelZ += (this.balanceZ / this.instability) * extra * 2.2;
                this.balanceX += (this.balanceX / this.instability) * extra * 0.5;
                this.balanceZ += (this.balanceZ / this.instability) * extra * 0.5;
            } else {
                this.balanceZ += extra * 0.5;
                this.balanceVelZ += extra * 2.2;
            }
            this._refreshMetrics(false);
        }

        if (this.instability < POSTURE_CONFIG.landSlipStartThreshold) {
            return false;
        }

        const baseChance = this._computeSlipProbability(this.instability, POSTURE_CONFIG.landSlipStartThreshold);
        const dropBonus = impactNorm >= 0.50 ? _clamp((impactNorm - 0.50) * 0.22, 0.0, 0.18) : 0.0;
        const crouchHeld = Boolean(this.isCrouchBraced || this.player?.input?.keys?.crouch);
        const crouchKeep = crouchHeld ? (1.0 - _clamp(POSTURE_CONFIG.crouchFallPrevention, 0.0, 0.98)) : 1.0;
        const totalChance = _clamp((baseChance + dropBonus) * crouchKeep, 0.0, 0.88);

        if (this._breakGraceTimer <= 0 && this._rnd() < totalChance) {
            const hardOverTilt = (!crouchHeld && this.instability >= POSTURE_CONFIG.criticalThreshold && impactNorm >= 0.45);
            return this._executeSlipOrTrip('TILTED LANDING', hardOverTilt);
        }

        if (crouchHeld && this.instability >= POSTURE_CONFIG.landSlipStartThreshold) {
            this.pullTowardCenter(0.28, 'CROUCH BRACE');
        }

        this.wobbleJolt = Math.max(this.wobbleJolt, 0.68);
        this._wobbleRollVel += this.balanceX * 3.8;
        this._wobblePitchVel += this.balanceZ * 3.4;
        return false;
    }

    /** Controlled Sprint Hard-Stop heel skid anchors footing cleanly. */
    recordHardStop() {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        this.pullTowardCenter(POSTURE_CONFIG.hardStopPull, this.instability >= 0.18 ? 'GROUNDED' : '');
    }

    /** Ground-Grip (C/Ctrl) anchors you firmly into earth. */
    recordGroundGrip(isPerfect = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        const pull = isPerfect ? (POSTURE_CONFIG.groundGripPull + 0.18) : POSTURE_CONFIG.groundGripPull;
        this.pullTowardCenter(pull, this.instability >= 0.15 ? 'GROUND-GRIP' : '');
    }

    /** Break-Fall Ukemi converts a trip/fall into centered Ronin recovery. */
    recordBreakFall(isPerfect = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return;
        this._breakGraceTimer = Math.max(this._breakGraceTimer, 1.0);
        const pull = isPerfect ? POSTURE_CONFIG.ukemiPerfectPull : POSTURE_CONFIG.ukemiStandardPull;
        this.pullTowardCenter(pull, isPerfect ? 'UKEMI RESET' : 'UKEMI');
    }

    /** Authoritative damage shoves balance ball along impact vector and rolls slip risk. */
    recordDamageTaken(damage = 25, isHeavy = false, sideSign = 1) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) return false;
        const base = (isHeavy || damage >= 35) ? POSTURE_CONFIG.hitHeavyPush : POSTURE_CONFIG.hitLightPush;
        const scaled = base * _clamp((Number(damage) || 25) / 25.0, 0.75, 1.50);
        const s = sideSign >= 0 ? 1 : -1;
        return this.pushBalance(s * scaled * 0.65, -scaled * 0.76, 'IMPACT', true, Boolean(isHeavy || damage >= 35));
    }

    /**
     * Asymmetric Sword Clash Resolution:
     * Calm Grounded (Mushin) dominates; Rattled / Airborne suffers heavier recoil & slip risk.
     */
    resolveClash(wasAirborne = false, isKineticHeavy = false) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) {
            _scratchClashResult.outcome = 'even';
            _scratchClashResult.pushMult = 1.0;
            _scratchClashResult.strainDelta = 0.0;
            _scratchClashResult.sparkPowerMult = 1.0;
            _scratchClashResult.brokePosture = false;
            return _scratchClashResult;
        }

        let poise = 0.0;
        if (this.isMushin) poise += 0.34;
        else if (this.instability >= POSTURE_CONFIG.criticalThreshold) poise -= 0.45;
        else if (this.instability >= POSTURE_CONFIG.leaningThreshold) poise -= 0.24;

        poise += wasAirborne ? -0.22 : 0.16;
        if (isKineticHeavy) poise += 0.16;

        let outcome = 'even';
        let pushMult = 1.0;
        let pushAmt = POSTURE_CONFIG.clashBasePush;
        let sparkPowerMult = 1.0;

        if (poise >= 0.28) {
            outcome = 'dominant';
            pushMult = 0.62;
            pushAmt = 0.11;
            sparkPowerMult = 1.28;
        } else if (poise <= -0.22) {
            outcome = 'overpowered';
            pushMult = 1.40;
            pushAmt = 0.34;
            sparkPowerMult = 1.15;
        }

        const dirX = (this._lastPushDirX = -this._lastPushDirX);
        const slipped = this.pushBalance(
            dirX * pushAmt * 0.42,
            -pushAmt * 0.90,
            outcome === 'dominant' ? 'MUSHIN CLASH' : (outcome === 'overpowered' ? 'OVERPOWERED' : ''),
            true,
            this.instability >= POSTURE_CONFIG.criticalThreshold
        );
        if (slipped) {
            outcome = 'shattered';
            pushMult = 1.50;
            sparkPowerMult = 1.40;
        }

        _scratchClashResult.outcome = outcome;
        _scratchClashResult.pushMult = pushMult;
        _scratchClashResult.strainDelta = pushAmt * 100.0;
        _scratchClashResult.sparkPowerMult = sparkPowerMult;
        _scratchClashResult.brokePosture = slipped;
        return _scratchClashResult;
    }

    /**
     * Executes 2-stage organic slip escalation in the EXACT direction of the balance ball:
     * - Stage 1: expressive `posture_stumble` catch!
     * - Stage 2 (critical outer rim at sprint speed, repeat slip, or heavy clash): Rapier Ragdoll trip!
     * @private
     */
    _executeSlipOrTrip(reasonTag, forceRagdoll = false) {
        const body = this.player?.body;
        const phys = body?.physics;
        const camSys = this.player?.cameraSystem;

        const bx = this.balanceX;
        const bz = this.balanceZ;
        const mag = Math.hypot(bx, bz) || 1.0;
        const leanRight = bx / mag;
        const leanFwd = bz / mag;
        const dirSide = bx >= 0 ? 1 : -1;

        const vx = phys?.velocity?.x || 0;
        const vy = phys?.velocity?.y || 0;
        const vz = phys?.velocity?.z || 0;
        const curHorizSpeed = Math.hypot(vx, vz);
        const carryHorizSpeed = Math.hypot(this._carryVelX, this._carryVelZ);
        // Preserve full pre-brake sprint momentum so tripping NEVER freezes in place!
        const useCarry = carryHorizSpeed > curHorizSpeed * 1.05;
        const momX = useCarry ? this._carryVelX : vx;
        const momZ = useCarry ? this._carryVelZ : vz;
        const horizSpeed = Math.max(curHorizSpeed, carryHorizSpeed);
        const isCritical = this.instability >= POSTURE_CONFIG.criticalThreshold;

        const shouldRagdollTrip = Boolean(
            forceRagdoll ||
            (!this.isCrouchBraced && (
                this.isStumbling ||
                (isCritical && horizSpeed >= POSTURE_CONFIG.tripRagdollSpeed)
            ))
        );

        this.stumbleSide = dirSide;
        this.state = 'broken';
        this.isMushin = false;
        this._breakGraceTimer = POSTURE_CONFIG.slipGraceSec;
        this._breakBannerTimer = 0.85;

        if (body && typeof body.cancel3PAttack === 'function') {
            body.cancel3PAttack();
        }

        const yaw = phys ? (phys.yaw || 0) : 0;
        const sinY = Math.sin(yaw);
        const cosY = Math.cos(yaw);
        const worldLeanX = sinY * leanFwd - cosY * leanRight;
        const worldLeanZ = cosY * leanFwd + sinY * leanRight;

        if (shouldRagdollTrip && body && typeof body.ragdoll === 'function') {
            // Carry true player sprint/travel momentum forward into caught-boot Ragdoll trip (ZERO artificial upward pop!)
            const carryScale = horizSpeed > 2.5 ? 0.96 : 0.0;
            const leanCarry = horizSpeed > 2.5 ? 4.5 : 8.5;
            _scratchCarryVel.set(
                momX * carryScale + worldLeanX * leanCarry,
                phys && !phys.grounded ? Math.min(2.0, vy * 0.75) : 0.0,
                momZ * carryScale + worldLeanZ * leanCarry
            );
            // Gentle upper-body directional lean bias (feet stay snagged behind in Ragdoll.js!)
            _scratchTripImpulse.set(worldLeanX * 3.8, -0.6, worldLeanZ * 3.8);
            _scratchTripOpts.isTrip = true;
            _scratchTripOpts.carryVelocity = _scratchCarryVel;
            _scratchTripOpts.sideSign = dirSide;
            body.ragdoll(_scratchTripImpulse, _scratchTripOpts);
            this.isStumbling = false;
            this.stumbleTimer = 0.0;
            this.stumbleLockTimer = 0.0;
            this._stumbleCarryTimer = 0.0;
        } else {
            // Stage 1: Natural Momentum Stumble — Ronin stumbles forward WITH their travel momentum (never glued in place!)
            this.isStumbling = true;
            this.stumbleTimer = POSTURE_CONFIG.stumblePoseSec;
            this.stumbleLockTimer = POSTURE_CONFIG.stumbleLockSec;

            if (body && typeof body.playActionPose === 'function') {
                body.playActionPose('posture_stumble', 1.12, dirSide, leanFwd, leanRight);
            }
            // Carry travel momentum + directional lean stumble glide over 0.52s so boots visibly scramble across grass!
            const stumbleSpd = Math.min(26.0, Math.max(10.5, horizSpeed * 0.72));
            let sDirX = worldLeanX;
            let sDirZ = worldLeanZ;
            if (horizSpeed > 3.5) {
                sDirX = (momX / horizSpeed) * 0.75 + worldLeanX * 0.25;
                sDirZ = (momZ / horizSpeed) * 0.75 + worldLeanZ * 0.25;
                const sLen = Math.hypot(sDirX, sDirZ) || 1.0;
                sDirX /= sLen;
                sDirZ /= sLen;
            }
            this._stumbleCarryX = sDirX * stumbleSpd;
            this._stumbleCarryZ = sDirZ * stumbleSpd;
            this._stumbleCarryTimer = 0.52;
            if (phys && phys.velocity) {
                phys.velocity.x = this._stumbleCarryX;
                phys.velocity.z = this._stumbleCarryZ;
            }
        }

        // Smoothly bleed ball energy post-slip so player recovers naturally
        if (this.instability > POSTURE_CONFIG.postSlipPullTo) {
            const scale = POSTURE_CONFIG.postSlipPullTo / this.instability;
            this.balanceX *= scale;
            this.balanceZ *= scale;
        }
        this.balanceVelX *= 0.25;
        this.balanceVelZ *= 0.25;
        this._refreshMetrics(false);

        if (camSys && typeof camSys.triggerPostureTripFeel === 'function') {
            camSys.triggerPostureTripFeel(shouldRagdollTrip ? 1.22 : 0.88, dirSide, shouldRagdollTrip);
        }

        if (typeof window !== 'undefined' && phys && window.physicalSparks && shouldRagdollTrip && forceRagdoll) {
            const p = phys.position;
            _scratchTripImpulse.set(worldLeanX * 0.5, 0.78, worldLeanZ * 0.5).normalize();
            window.physicalSparks.grindBurst(
                { x: p.x, y: p.y + 2.4, z: p.z },
                _scratchTripImpulse,
                1.1,
                p.y
            );
        }

        this._updateStateLabel();
        return true;
    }

    /**
     * Per-frame Zero-GC 2nd-Order Rolling Balance Ball Physics:
     * - Ball rolls smoothly with inertia (never snaps instantly back to center!).
     * - Smooth ~3.0-second stabilization back to center after turns or track changes.
     * - Sensitive to BOTH sprint turns (centrifugal force) AND sudden sprint track reversals,
     *   plus responsive mid-air WASD lean & counter-balancing.
     */
    update(dt, input, phys, camYaw, anim) {
        if (!this.enabled || !POSTURE_CONFIG.enabled) {
            if (anim && (anim.postureWobble > 0 || anim.postureCalmBlend > 0 || anim.postureBalanceX !== 0 || anim.postureBalanceZ !== 0)) {
                this._syncAnimator(0, 0, 0, 0, 0, 0, 0, 0);
            }
            return;
        }

        if (!(dt > 0)) return;
        const h = Math.min(dt, 0.05);
        if (this._breakGraceTimer > 0) this._breakGraceTimer = Math.max(0.0, this._breakGraceTimer - h);
        if (this._breakBannerTimer > 0) this._breakBannerTimer = Math.max(0.0, this._breakBannerTimer - h);
        if (this._trackShockCooldown > 0) this._trackShockCooldown = Math.max(0.0, this._trackShockCooldown - h);
        if (this._turnShockCooldown > 0) this._turnShockCooldown = Math.max(0.0, this._turnShockCooldown - h);
        if (this.stumbleTimer > 0) {
            this.stumbleTimer = Math.max(0.0, this.stumbleTimer - h);
            if (this.stumbleTimer <= 0) this.isStumbling = false;
        }
        if (this.stumbleLockTimer > 0) {
            this.stumbleLockTimer = Math.max(0.0, this.stumbleLockTimer - h);
        }

        // Maintain smooth pre-brake momentum memory (~0.18s peak carry) so sudden-reversal trips inherit true sprint speed!
        if (phys && phys.velocity) {
            const cvx = phys.velocity.x || 0;
            const cvz = phys.velocity.z || 0;
            const cSpd = Math.hypot(cvx, cvz);
            const mSpd = Math.hypot(this._carryVelX, this._carryVelZ);
            if (cSpd >= mSpd * 0.92) {
                this._carryVelX = cvx;
                this._carryVelZ = cvz;
            } else {
                const carryDecay = Math.exp(-5.5 * h);
                this._carryVelX *= carryDecay;
                this._carryVelZ *= carryDecay;
            }
        }

        // Sustain natural forward momentum glide during Stage-1 Stumble so character scrambles forward instead of freezing!
        if (this._stumbleCarryTimer > 0 && phys && phys.grounded && !this.player?.body?.ragdollSystem?.active) {
            this._stumbleCarryTimer = Math.max(0.0, this._stumbleCarryTimer - h);
            const glideDamp = Math.exp(-3.6 * h);
            this._stumbleCarryX *= glideDamp;
            this._stumbleCarryZ *= glideDamp;
            const carryRatio = this._stumbleCarryTimer / 0.52;
            const follow = 1 - Math.pow(1 - carryRatio * 0.72, 60 * h);
            phys.velocity.x += (this._stumbleCarryX - phys.velocity.x) * follow;
            phys.velocity.z += (this._stumbleCarryZ - phys.velocity.z) * follow;
        } else {
            this._stumbleCarryTimer = 0.0;
        }

        const isRagdollOrGetup = Boolean(this.player?.body?.ragdollSystem?.active || anim?.getUp?.active);
        const grounded = phys ? Boolean(phys.grounded) : true;
        const speedNorm = phys ? (phys.speedNorm || 0) : 0;
        const isSprinting = Boolean(phys && phys.isSprinting);
        const isVoluntarySliding = Boolean(phys && phys.isVoluntarySlide);
        const isSliding = Boolean(phys && phys.isSliding);
        const isCrouching = Boolean(input?.crouch || (phys && (phys.crouchRatio > 0.25 || phys.isGroundGripping)));
        const isAirBracing = Boolean(!grounded && (input?.crouch || phys?.isGroundGripping));
        this.isCrouchBraced = Boolean(!isRagdollOrGetup && (isCrouching || isAirBracing || isVoluntarySliding));
        const bodyYaw = phys ? (phys.yaw || 0) : ((typeof camYaw === 'number' ? camYaw : 0) + Math.PI);
        const sinBody = Math.sin(bodyYaw);
        const cosBody = Math.cos(bodyYaw);

        // World wish direction from input + camYaw (exact CharacterPhysics.js basis)
        const inX = input ? (input.x || 0) : 0;
        const inZ = input ? (input.z || 0) : 0;
        const inMag = Math.hypot(inX, inZ);
        const stick = Math.min(1, inMag);
        let wishWorldX = 0.0;
        let wishWorldZ = 0.0;
        let localInRight = 0.0;
        let localInFwd = 0.0;
        if (inMag > 0.10) {
            const cYaw = (typeof camYaw === 'number') ? camYaw : (bodyYaw - Math.PI);
            const sinC = Math.sin(cYaw);
            const cosC = Math.cos(cYaw);
            wishWorldX = (inX * cosC - inZ * sinC) / inMag;
            wishWorldZ = (-inX * sinC - inZ * cosC) / inMag;
            localInFwd = wishWorldX * sinBody + wishWorldZ * cosBody;
            localInRight = -wishWorldX * cosBody + wishWorldZ * sinBody;
        }

        let forceX = 0.0;
        let forceZ = 0.0;
        let bowlK = POSTURE_CONFIG.bowlStiffnessGround;
        let bowlC = POSTURE_CONFIG.bowlDampingGround;
        let isDisturbed = false;

        if (!isRagdollOrGetup) {
            if (!grounded) {
                // =================================================================
                // Discard the last ground track so a launch or landing cannot
                // replay a cut made several seconds earlier.
                this._prevHorizVelX = 0;
                this._prevHorizVelZ = 0;
                this._wasCuttingTrack = false;
                this._hasPrevVelHeading = false;
                this._smoothTurnRate = 0.0;
                this._mushinCalmTimer = 0.0;
                this._zanshinCalmTimer = 0.0;

                if (isAirBracing) {
                    bowlK = POSTURE_CONFIG.airBraceStiffness;
                    bowlC = POSTURE_CONFIG.airBraceDamping;
                } else {
                    bowlK = POSTURE_CONFIG.bowlStiffnessAir;
                    bowlC = POSTURE_CONFIG.bowlDampingAir;

                    if (inMag > 0.10) {
                        const vx = phys.velocity.x;
                        const vz = phys.velocity.z;
                        const speed = Math.hypot(vx, vz);
                        // At rest the stick controls a free aerial lean. Once
                        // moving, only steering away from travel loads the body.
                        const aligned = _clamp((vx * wishWorldX + vz * wishWorldZ) / Math.max(speed, 3), 0, 1);
                        const demand = stick * (1 - aligned);
                        const counterX = this.balanceX * localInRight < -0.02 || this.balanceVelX * localInRight < -0.05;
                        const counterZ = this.balanceZ * localInFwd < -0.02 || this.balanceVelZ * localInFwd < -0.05;
                        const push = POSTURE_CONFIG.airInputAccel * demand;
                        const counter = POSTURE_CONFIG.airCounterAccel * stick;
                        isDisturbed = demand > 0.01 || counterX || counterZ;
                        forceX = localInRight * (counterX ? counter : push);
                        forceZ = localInFwd * (counterZ ? counter : push);
                        if (counterX && Math.abs(this.balanceX) < 0.24) {
                            forceX -= this.balanceVelX * POSTURE_CONFIG.airCounterCenterDamp;
                        }
                        if (counterZ && Math.abs(this.balanceZ) < 0.24) {
                            forceZ -= this.balanceVelZ * POSTURE_CONFIG.airCounterCenterDamp;
                        }
                    }
                }
            } else {
                // =================================================================
                // GROUNDED SPRINT CENTRIFUGAL TURNS + VIOLENT TRACK REVERSALS
                // - High sensitivity on sprint turns (mouse carve OR A/D steer)
                //   AND sudden opposite sprint track changes!
                // - Smooth ~3.0-second bowl stabilization when straightening out!
                // - Zero penalty on sword swings, slow walking, or straight running!
                // =================================================================
                const curVx = phys?.velocity?.x || 0;
                const curVz = phys?.velocity?.z || 0;
                const curSpeed = Math.hypot(curVx, curVz);
                const prevSpeed = Math.hypot(this._prevHorizVelX, this._prevHorizVelZ);
                const refVx = prevSpeed > curSpeed ? this._prevHorizVelX : curVx;
                const refVz = prevSpeed > curSpeed ? this._prevHorizVelZ : curVz;
                const horizSpeed = Math.max(curSpeed, prevSpeed);
                const gnY = phys?.groundNormal?.y ?? 1.0;
                const slopeMult = 1.0 + Math.max(0.0, 1.0 - gnY) * 2.5;

                // A. Real Centrifugal Turn Force (curving/turning fast while sprinting!)
                if (curSpeed >= POSTURE_CONFIG.sprintMinSpeed && !isVoluntarySliding && !isCrouching) {
                    const velHeading = Math.atan2(curVx, curVz);
                    if (this._hasPrevVelHeading) {
                        // Torso yaw can lead the feet during a pivot or aim change.
                        // Only a real bend in the path produces lateral acceleration.
                        const turnRate = _clamp(_wrapAngle(velHeading - this._prevVelHeading) / h, -9, 9);
                        this._smoothTurnRate += (turnRate - this._smoothTurnRate) * (1 - Math.exp(-14 * h));
                    }
                    this._prevVelHeading = velHeading;
                    this._hasPrevVelHeading = true;

                    // Turning Left (+rate) throws inertia Right (+X); turning Right (-rate) throws inertia Left (-X)!
                    if (Math.abs(this._smoothTurnRate) > 0.25) {
                        const turnSpeedFactor = _clamp((curSpeed - 8.0) / 22.0, 0.30, 1.65);
                        // A sudden cut already loaded the planted foot. Ease the
                        // continuous turn force back in as that foot releases.
                        const carve = 1 - 0.72 * Math.min(1, this._trackShockCooldown / 0.12);
                        const rate = this._smoothTurnRate;
                        const gain = POSTURE_CONFIG.turnCentrifugalGain * _clamp(Math.abs(rate) / 2.4, 0.50, 1);
                        const centForce = rate * gain * turnSpeedFactor * slopeMult * carve;
                        forceX += _clamp(centForce, -11.5, 11.5);
                        isDisturbed = true;

                        // If carving super hard while ball is already way out near rim -> roll escalating slip chance!
                        if (Math.abs(this._smoothTurnRate) > 2.2 && this.instability >= POSTURE_CONFIG.slipStartThreshold &&
                            this._turnShockCooldown <= 0 && this._trackShockCooldown <= 0 && this.balanceX * centForce > 0) {
                            this._turnShockCooldown = 0.42;
                            const chance = this._computeSlipProbability(this.instability, POSTURE_CONFIG.slipStartThreshold);
                            if (this._breakGraceTimer <= 0 && this._rnd() < chance * 0.72) {
                                this._executeSlipOrTrip('HARD TURN', false);
                            }
                        }
                    }
                } else {
                    this._hasPrevVelHeading = false;
                    this._smoothTurnRate *= Math.exp(-12.0 * h);
                }

                // B. Sudden Sprint Track Reversal (W->S, A->D, sharp 60°–180° cuts!)
                let isSharpTrackCut = false;
                if (horizSpeed >= POSTURE_CONFIG.sprintMinSpeed && inMag > 0.15 && !isVoluntarySliding && !isCrouching) {
                    const velDirX = refVx / horizSpeed;
                    const velDirZ = refVz / horizSpeed;
                    const alignDot = velDirX * wishWorldX + velDirZ * wishWorldZ;

                    if (alignDot <= POSTURE_CONFIG.trackCutAlignStart) {
                        isSharpTrackCut = true;
                        isDisturbed = true;

                        let slipWX = velDirX - wishWorldX;
                        let slipWZ = velDirZ - wishWorldZ;
                        const slipLen = Math.hypot(slipWX, slipWZ) || 1.0;
                        slipWX /= slipLen;
                        slipWZ /= slipLen;

                        const slipLocalFwd = slipWX * sinBody + slipWZ * cosBody;
                        const slipLocalRight = -slipWX * cosBody + slipWZ * sinBody;

                        const speedFactor = _clamp((horizSpeed - 8.5) / 26.0, 0.30, 1.45);
                        const sharpness = _clamp((POSTURE_CONFIG.trackCutAlignStart - alignDot) / (1.0 + POSTURE_CONFIG.trackCutAlignStart), 0.0, 1.0);

                        const isFreshSnap = !this._wasCuttingTrack && this._trackShockCooldown <= 0;
                        if (isFreshSnap) {
                            this._trackShockCooldown = POSTURE_CONFIG.trackShockCooldownSec;
                            const kickMag = POSTURE_CONFIG.trackCutVelKick * speedFactor * (0.45 + sharpness * 0.85) * slopeMult * stick;
                            // Let the first plant communicate weight through the body.
                            // A second cut into an existing lean can lose footing.
                            const outward = this.balanceX * slipLocalRight + this.balanceZ * slipLocalFwd;
                            const atRisk = this.instability >= POSTURE_CONFIG.slipStartThreshold && outward > 0;
                            const cueTag = alignDot < -0.35 ? 'TRACK REVERSAL' : 'SHARP CUT';
                            // Smooth velocity kick rolls the balance ball cleanly toward the rim!
                            this.pushBalance(
                                slipLocalRight * kickMag * 0.145,
                                slipLocalFwd * kickMag * 0.145,
                                cueTag,
                                atRisk,
                                false
                            );
                        } else if (this._trackShockCooldown <= POSTURE_CONFIG.trackShockCooldownSec - 0.075) {
                            const fMag = POSTURE_CONFIG.trackCutForce * speedFactor * sharpness * slopeMult * stick;
                            forceX += slipLocalRight * fMag;
                            forceZ += slipLocalFwd * fMag;
                        }
                    }
                }
                this._wasCuttingTrack = isSharpTrackCut;
                this._prevHorizVelX = curVx;
                this._prevHorizVelZ = curVz;

                // Select smooth bowl stabilization stiffness/damping (~3.0s settle!)
                const hpRatio = this.player
                    ? _clamp((this.player.health ?? 100) / Math.max(1, this.player.maxHealth ?? 100), 0.20, 1.0)
                    : 1.0;
                const hpScale = 0.60 + 0.40 * hpRatio;

                if (isCrouching) {
                    bowlK = POSTURE_CONFIG.bowlStiffnessCrouch;
                    bowlC = POSTURE_CONFIG.bowlDampingCrouch;
                } else if (isVoluntarySliding) {
                    bowlK = POSTURE_CONFIG.bowlStiffnessSlide;
                    bowlC = POSTURE_CONFIG.bowlDampingSlide;
                } else if (!isDisturbed && !isSprinting && !isSliding && speedNorm < 0.35) {
                    bowlK = POSTURE_CONFIG.bowlStiffnessCalm * hpScale;
                    bowlC = POSTURE_CONFIG.bowlDampingCalm;
                } else {
                    bowlK = POSTURE_CONFIG.bowlStiffnessGround * hpScale;
                    bowlC = POSTURE_CONFIG.bowlDampingGround;
                }

                // Zanshin Calm Exhale: pausing calmly for ~0.85s after getting rattled gently centers ball
                const isCalmGrounded = !isDisturbed && !this.isStumbling && this.instability < 0.85;
                if (this._zanshinReady && isCalmGrounded && !isSprinting && speedNorm < 0.35) {
                    this._zanshinCalmTimer += h;
                    if (this._zanshinCalmTimer >= POSTURE_CONFIG.zanshinCalmHoldSec) {
                        this._zanshinCalmTimer = 0.0;
                        this._zanshinReady = false;
                        this.pullTowardCenter(POSTURE_CONFIG.zanshinCenterPull, 'ZANSHIN');
                    }
                } else {
                    this._zanshinCalmTimer = 0.0;
                }

                // Mushin Mastery Lock-In: sustained centered balance <= 14%
                if (isCalmGrounded && this.instability <= POSTURE_CONFIG.mushinThreshold) {
                    this._mushinCalmTimer = Math.min(2.0, this._mushinCalmTimer + h);
                    if (!this.isMushin && this._mushinCalmTimer >= POSTURE_CONFIG.mushinHoldSec) {
                        this.isMushin = true;
                    }
                } else {
                    this._mushinCalmTimer = Math.max(0.0, this._mushinCalmTimer - h * 2.5);
                    if (this.isMushin && this.instability > POSTURE_CONFIG.mushinThreshold) {
                        this.isMushin = false;
                    }
                }
            }

            // =================================================================
            // Limit the integration step so a foot plant produces the same
            // warning at 30 and 144 Hz. Impulses and slip rolls stay per event.
            const steps = Math.ceil(h * 120);
            const step = h / steps;
            for (let i = 0; i < steps; i++) {
                const ax = forceX - bowlK * this.balanceX - bowlC * this.balanceVelX;
                const az = forceZ - bowlK * this.balanceZ - bowlC * this.balanceVelZ;
                this.balanceVelX = _clamp(this.balanceVelX + ax * step, -6.5, 6.5);
                this.balanceVelZ = _clamp(this.balanceVelZ + az * step, -6.5, 6.5);
                this.balanceX += this.balanceVelX * step;
                this.balanceZ += this.balanceVelZ * step;
            }

            // Quietly snap microscopic floating-point dust to exact 0 when fully settled
            if (!isDisturbed &&
                Math.abs(this.balanceX) < 0.002 && Math.abs(this.balanceZ) < 0.002 &&
                Math.abs(this.balanceVelX) < 0.004 && Math.abs(this.balanceVelZ) < 0.004
            ) {
                this.balanceX = 0.0;
                this.balanceZ = 0.0;
                this.balanceVelX = 0.0;
                this.balanceVelZ = 0.0;
            }
        }

        this._refreshMetrics(!grounded);

        // =====================================================================
        // 3D RONIN DIRECTIONAL LEAN & BALANCE WOBBLE SPRINGS (follows rolling ball!)
        // =====================================================================
        const inst = this.instability;
        const rawVis = grounded
            ? _clamp((inst - 0.10) / 0.85, 0.0, 1.0)
            : _clamp((inst - 0.04) / 0.90, 0.0, 1.0);
        const targetWobble = isRagdollOrGetup ? 0.0 : rawVis;
        this.wobbleLevel += (targetWobble - this.wobbleLevel) * (1.0 - Math.exp(-9.5 * h));
        if (this.wobbleLevel < 0.002) this.wobbleLevel = 0.0;

        this.wobbleJolt *= Math.exp(-5.8 * h);
        if (this.wobbleJolt < 0.002) this.wobbleJolt = 0.0;

        const wobbleFreq = 2.8 + inst * 3.6;
        this._wobblePhase = (this._wobblePhase + h * wobbleFreq) % (Math.PI * 200);
        const groundTeeter = grounded
            ? _clamp((inst - 0.35) / 0.65, 0.0, 1.0) * (Math.sin(this._wobblePhase) * 0.08 + Math.sin(this._wobblePhase * 1.71 + 0.8) * 0.045)
            : 0.0;

        const maxRoll = grounded ? 0.32 : 0.40;
        const maxPitch = grounded ? 0.28 : 0.34;
        const targetRoll = isRagdollOrGetup ? 0.0 : (this.balanceX * maxRoll + groundTeeter);
        const targetPitch = isRagdollOrGetup ? 0.0 : (this.balanceZ * maxPitch + this.wobbleJolt * 0.10);

        const springOmega = grounded ? 9.5 : 11.5;
        let rS = _stepCriticalSpring(this.wobbleRoll, this._wobbleRollVel, targetRoll, springOmega, h);
        this.wobbleRoll = _clamp(rS.x, -0.50, 0.50);
        this._wobbleRollVel = _clamp(rS.v, -8.5, 8.5);

        rS = _stepCriticalSpring(this.wobblePitch, this._wobblePitchVel, targetPitch, springOmega, h);
        this.wobblePitch = _clamp(rS.x, -0.38, 0.48);
        this._wobblePitchVel = _clamp(rS.v, -8.5, 8.5);

        const targetCalm = this.isMushin ? 1.0 : 0.0;
        this.calmBlend += (targetCalm - this.calmBlend) * (1.0 - Math.exp(-4.5 * h));
        if (this.calmBlend < 0.002) this.calmBlend = 0.0;

        this._updateStateLabel();
        this._syncAnimator(
            inst, this.wobbleLevel, this.wobbleRoll, this.wobblePitch,
            this.wobbleJolt, this.calmBlend, this.balanceX, this.balanceZ
        );
    }

    /** @private */
    _updateStateLabel() {
        if (this.isStumbling || this._breakBannerTimer > 0) {
            this.state = 'broken';
        } else if (this.isCrouchBraced) {
            this.state = 'braced';
        } else if (this.instability >= POSTURE_CONFIG.criticalThreshold) {
            this.state = 'brink';
        } else if (this.instability >= POSTURE_CONFIG.leaningThreshold) {
            this.state = 'rattled';
        } else if (this.isMushin) {
            this.state = 'mushin';
        } else {
            this.state = 'composed';
        }
    }

    /** @private */
    _syncAnimator(instability, wobble, roll, pitch, jolt, calmBlend, bx, bz) {
        const anim = this.player?.body?.animator;
        if (!anim) return;
        anim.postureStrainNorm = instability;
        anim.postureWobble = wobble;
        anim.postureWobbleRoll = roll;
        anim.postureWobblePitch = pitch;
        anim.postureWobbleJolt = jolt;
        anim.postureCalmBlend = calmBlend;
        anim.postureBalanceX = bx;
        anim.postureBalanceZ = bz;
    }

    dispose() {
        if (this._guiFolder) {
            try { this._guiFolder.destroy(); } catch (_) {}
            this._guiFolder = null;
        }
        this.reset(true);
        this.player = null;
    }
}

export default PostureSystem;
