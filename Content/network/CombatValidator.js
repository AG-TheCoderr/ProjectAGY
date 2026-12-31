import { segmentToSegmentDistance } from './Contact.js';
export { segmentToSegmentDistance };
import { observeDefense, resetDefense, resolveImpact, swordDamage } from './Impact.js';
import { capsuleFraction } from './Archery.js';
import { RELEASE, CATCH } from './ScytheFlight.js';
import { StrikeReferee } from './StrikeReferee.js';
import { ArrowReferee } from './ArrowReferee.js';
import { BladePressure } from './BladePressure.js';
/**
 * CombatValidator.js
 *
 * Combat & Movement Sanity Validator for Project A.G.Y / Aethoria.
 * - Server / Host: Authoritative hit, damage, clash, and anti-cheat arbitration (`server.js`).
 * - Client: Local Sanity & Prediction Filter only (`NetworkManager.js`), preventing local packet anomalies
 *   and prediction glitches before messages are sent to the network authority.
 *
 * Protections enforced:
 * 1. Continuous Velocity Clamping (`updatePlayerState`):
 *    Tracks each player's last validated 3D position + timestamp and clamps any position jump
 *    that exceeds physical sprint/slide/launch velocity (`MAX_HORIZONTAL_SPEED_MPS = 56 m/s`,
 *    `MAX_VERTICAL_SPEED_MPS = 66 m/s`), preventing 1-frame "snap-in, hit, snap-back" spoofing.
 * 2. Authorized Teleport / Sword-Warp Budget (`validateTeleport`):
 *    Allows burst displacement up to `MAX_TELEPORT_DIST = 30m` using a 3-charge token bucket
 *    (`TELEPORT_MAX_CHARGES = 3`, `TELEPORT_RECHARGE_SEC = 2.0s`, `MIN_TELEPORT_CHAIN_MS = 250ms`).
 * 3. Blade-to-Body Tether Clamping:
 *    Clamps `bladeBase` and `bladeTip` within `MAX_BLADE_TETHER_RADIUS = 3.8m` of the player's
 *    validated body position so an attacker cannot detach their sword tip across the map.
 * 4. Hit Reach, Rate Limit, Damage Clamping & Ping-Adaptive Mutual Sword Clash Arbitration (`validateHit`):
 *    - Rejects hits where validated `bladeTip` & `validPos` are beyond `MAX_HIT_REACH = 7.2m` of target.
 *    - Enforces `MIN_HIT_INTERVAL_MS = 450ms` per attacker.
 *    - Uses the move, target state and contact point to set damage up to 35 HP.
 *    - Requires blade contact for a clash or a refund in the mutual swing window.
 */

export const COMBAT_CONSTANTS = {
    MAX_HP: 100,
    MIN_DAMAGE: 5,
    MAX_SINGLE_HIT_DAMAGE: 35,
    DEFAULT_DAMAGE: 25,
    MIN_HIT_INTERVAL_MS: 450,
    CLASH_RECOVERY_MS: 320,         // A deflection has its own timeline. Damage still uses the full interval.
    MUTUAL_CLASH_WINDOW_MS: 80,     // Base mutual clash window (scales smoothly with RTT up to +65ms)
    MAX_LAG_COMP_REWIND_MS: 140,    // Hard ceiling on lag-compensated rewind window (prevents abuse)
    HISTORY_BUFFER_SIZE: 20,        // Zero-GC 20-slot snapshot ring buffer (~333ms at 60Hz)
    MAX_HIT_REACH: 7.2,             // Max distance from validated bladeTip/pos to target capsule center
    MAX_BLADE_TETHER_RADIUS: 3.8,   // Max distance bladeTip can ever be from attacker's validated body pos
    BLADE_CLASH_PROXIMITY: 0.46,    // Segment-to-segment distance for active frontal sword parry/clash
    MAX_HORIZONTAL_SPEED_MPS: 56.0, // Covers max sprint (45.65) + sprint-jump boost (52.5) + momentum slide
    MAX_VERTICAL_SPEED_MPS: 66.0,   // Covers LaunchAbility vertical jump + high-G gravity fall (~63 m/s^2)
    MAX_AIRBORNE_DASH_SPEED_MPS: 120.0, // Covers authorized AirBorne redirected momentum bursts (capped ~56 m/s + margin)
    AIRBORNE_MAX_CHARGES: 2,        // Tactical 2-charge momentum vector redirect pool (ground-only refill)
    AIRBORNE_GROUND_RECHARGE_SEC: 0.42, // Slightly faster than client 0.48s so clock jitter never false-rejects
    AIRBORNE_AIR_RECHARGE_SEC: 0.0,     // Ground-only recharge: 0 disables airborne refill (blocks infinite flying)
    JITTER_ALLOWANCE_M: 0.90,       // Refilling jitter token-bucket cap (prevents high-rate packet spam)
    BATCH_GAP_SEC: 0.024,          // Longer than a regular 60 Hz tick
    BATCH_WINDOW_MS: 10,           // Share unspent travel within one delivery
    BATCH_CAP_SEC: 0.10,           // At most 100 ms of ordinary movement
    JITTER_REFILL_MPS: 12.0,        // Token-bucket refill rate (m/s)
    MAX_TELEPORT_DIST: 30.0,        // Max distance for TeleportAbility / sword warp
    TELEPORT_MAX_CHARGES: 3,        // Matches TeleportAbility 3-charge bank
    TELEPORT_RECHARGE_SEC: 2.0,     // Slightly faster than client 2.2s recharge to tolerate clock jitter
    MIN_TELEPORT_CHAIN_MS: 250,     // Minimum interval between consecutive chained teleports
    MIN_TELEPORT_COOLDOWN_MS: 250   // Backwards-compatible alias for chain interval
};

function safeFinite(v, fallback = 0) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function clampCoord(v, min, max, fallback = 0) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return fallback;
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return n < min ? min : (n > max ? max : n);
}

function sanitizeUnitVec3(v, fx = 0, fy = 0, fz = 1) {
    if (!v || typeof v !== 'object') return { x: fx, y: fy, z: fz };
    const x = safeFinite(v.x, fx);
    const y = safeFinite(v.y, fy);
    const z = safeFinite(v.z, fz);
    const len = Math.hypot(x, y, z);
    if (!Number.isFinite(len) || len < 1e-6) return { x: fx, y: fy, z: fz };
    return {
        x: Math.round((x / len) * 1000) * 0.001,
        y: Math.round((y / len) * 1000) * 0.001,
        z: Math.round((z / len) * 1000) * 0.001
    };
}

function dist3D(a, b) {
    const dx = safeFinite(a.x, 0) - safeFinite(b.x, 0);
    const dy = safeFinite(a.y, 0) - safeFinite(b.y, 0);
    const dz = safeFinite(a.z, 0) - safeFinite(b.z, 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function distXZ(a, b) {
    const dx = safeFinite(a.x, 0) - safeFinite(b.x, 0);
    const dz = safeFinite(a.z, 0) - safeFinite(b.z, 0);
    return Math.sqrt(dx * dx + dz * dz);
}

const _scratchTargetPos = { x: 0, y: 0, z: 0 };
const _scratchTorsoCenter = { x: 0, y: 0, z: 0 };
const _scratchRewindTarget = {
    pos: { x: 0, y: 0, z: 0 },
    bladeBase: { x: 0, y: 0, z: 0 },
    bladeTip: { x: 0, y: 0, z: 0 },
    yaw: 0,
    isSwinging: false,
    isGuarding: false
};

const low = { x: 0, y: 0, z: 0 }, high = { x: 0, y: 0, z: 0 };
const sweepBase = { x: 0, y: 0, z: 0 }, sweepTip = { x: 0, y: 0, z: 0 };
const BODY_RADIUS = 1.05;
export const CUT_RADIUS = 1.32;
export function edgeTolerance(pressing) {
    // Held blades close the remaining gap as the bind aligns both wrists.
    return pressing ? 0.90 : COMBAT_CONSTANTS.BLADE_CLASH_PROXIMITY;
}
export const STEP_CONTACT_RADIUS = BODY_RADIUS + 0.18;
export const STEP_HEIGHT = 4.32;
export const ROLL_HEIGHT = 3.38;
export const ROLL_DISTANCE = 7.35;
const ROLL_TRAVEL_LIMIT = ROLL_DISTANCE * 1.07 + .55;
export const STEP_WINDOW_MS = 245;
export const ROLL_WINDOW_MS = 400;

export function evasionHeight(roll, travel) {
    // A full roll gets up to 7% extra drive from the step.
    // Leave half a unit for the sampling boundary and the release stride.
    if (!Number.isFinite(travel) || travel < 0.48 || travel > (roll ? ROLL_TRAVEL_LIMIT : 5.6)) return 0;
    return roll ? ROLL_HEIGHT : STEP_HEIGHT;
}

// Same vertical segment for client near-miss feedback and authoritative
// contact. All arguments are in world units, with the origin at the boots.
export function bladeGap(base, tip, feet, height = 5) {
    low.x = high.x = feet.x;
    low.z = high.z = feet.z;
    low.y = feet.y + BODY_RADIUS;
    high.y = feet.y + height - BODY_RADIUS;
    return segmentToSegmentDistance(base, tip, low, high);
}

// Resolve the earliest body contact on the actual edge, including four
// intermediate samples of the same swing. Never sweep across a blink.
function cutPoint(a, feet, height, now, since, radius) {
    const h = a.history;
    const prev = h[(a.historyHead + h.length - 2) % h.length];
    const sweep = a.historyCount >= 2 && prev.bladeReady && prev.isSwinging && now - prev.t <= 85 &&
        prev.t >= since && prev.t > a.lastTeleportTime && prev.t > a.lastClashTime;
    for (let i = sweep ? 1 : 4; i <= 4; ++i) {
        const u = 1 - i * 0.25;
        sweepBase.x = a.bladeBase.x + u * (prev.bx - a.bladeBase.x);
        sweepBase.y = a.bladeBase.y + u * (prev.by - a.bladeBase.y);
        sweepBase.z = a.bladeBase.z + u * (prev.bz - a.bladeBase.z);
        sweepTip.x = a.bladeTip.x + u * (prev.tx - a.bladeTip.x);
        sweepTip.y = a.bladeTip.y + u * (prev.ty - a.bladeTip.y);
        sweepTip.z = a.bladeTip.z + u * (prev.tz - a.bladeTip.z);
        const f = capsuleFraction(sweepBase, sweepTip, feet, height, radius);
        if (f !== Infinity) return {
            x: sweepBase.x + f * (sweepTip.x - sweepBase.x),
            y: sweepBase.y + f * (sweepTip.y - sweepBase.y),
            z: sweepBase.z + f * (sweepTip.z - sweepBase.z)
        };
    }
    return null;
}

function observeStep(p, state, now, x, z) {
    const loc = state.locomotion;
    const roll = loc?.actionType === 'dodge_roll';
    const seq = loc?.actionSeq;
    // The thrower can step once the blade has actually left the hand.
    // Keep the usual travel, cooldown and sequence checks for that step.
    const freeHand = p.scythe && p.strike?.form === 'orbit' && p.orbit.live &&
        now - p.strikeStart >= RELEASE && p.strikeAge < CATCH && state.tpMove === p.strike.id;
    const legal = (roll || loc?.actionType === 'sidestep') && loc.grounded === true &&
        !loc.isSliding && !loc.isDashing3D && !state.isGuarding && !state.isSwinging &&
        !state.swordHeld && !state.bowHeld && p.hp > 0 && (freeHand || (!state.tpMove && !p.strike));
    if (!legal) {
        p.stepUntil = 0;
        return;
    }
    if (!Number.isInteger(seq) || seq < 1 || seq > 65535 || seq === p.stepSeq) return;
    // Reject stale sequences (allow the unsigned 16-bit wrap) and consume
    // a too-early request, so repeated packets cannot extend a step.
    if (p.stepSeq && ((seq - p.stepSeq) & 65535) > 32767) return;
    p.stepSeq = seq;
    if (roll ? p.stepRoll || now >= p.stepUntil || now - p.stepAt < 95 : now < p.nextStep) return;
    p.stepAt = now;
    p.stepUntil = now + (roll ? ROLL_WINDOW_MS : STEP_WINDOW_MS);
    p.nextStep = now + (roll ? 780 : 450);
    p.stepRoll = roll;
    p.stepX = x;
    p.stepZ = z;
}

function createHistoryRing(size) {
    const ring = new Array(size);
    for (let i = 0; i < size; i++) {
        ring[i] = {
            t: 0,
            x: 0, y: 0, z: 0,
            yaw: 0,
            bx: 0, by: 0, bz: 0,
            tx: 0, ty: 0, tz: 0,
            isSwinging: false,
            isGuarding: false,
            pressure: 0
        };
    }
    return ring;
}

function clampPointToSphere(point, center, maxRadius, out = null) {
    const target = out || { x: 0, y: 0, z: 0 };
    const cx = safeFinite(center.x, 0);
    const cy = safeFinite(center.y, 0);
    const cz = safeFinite(center.z, 0);
    const px = safeFinite(point && point.x, cx);
    const py = safeFinite(point && point.y, cy);
    const pz = safeFinite(point && point.z, cz);
    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (!Number.isFinite(dSq) || dSq < 1e-8) {
        target.x = cx;
        target.y = cy;
        target.z = cz;
        return target;
    }
    if (dSq <= maxRadius * maxRadius) {
        target.x = px;
        target.y = py;
        target.z = pz;
        return target;
    }
    const scale = maxRadius / Math.sqrt(dSq);
    target.x = cx + dx * scale;
    target.y = cy + dy * scale;
    target.z = cz + dz * scale;
    return target;
}

/**
 * Zero-GC 2D XZ frontal cone check (~130 deg total arc at minDot = 0.42).
 * Uses engine body yaw convention: fwdX = Math.sin(yaw), fwdZ = Math.cos(yaw).
 */
export function isFacingTargetXZ(observerPos, observerYaw, otherPos, minDot = 0.42) {
    if (!observerPos || !otherPos || typeof observerYaw !== 'number' || !Number.isFinite(observerYaw)) {
        return true;
    }
    const dx = otherPos.x - observerPos.x;
    const dz = otherPos.z - observerPos.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < 1e-4) return true;

    const fwdX = Math.sin(observerYaw);
    const fwdZ = Math.cos(observerYaw);
    const dot = fwdX * dx + fwdZ * dz;
    if (dot <= 0) return false;

    return (dot * dot) >= (minDot * minDot * distSq);
}

const HEAVY_MOVES = new Set([
    'ground_4', 'sprint_2', 'sprint_3', 'slide_1', 'slide_2',
    'turn_l', 'turn_r', 'stance_draw', 'air_3', 'air_rush'
]);

export class CombatValidator {
    // A stationary flag, blocked step or stalled peer earns no evasion.
    stepHeight(p, now) {
        if (now >= p.stepUntil || now < p.stepAt || now - p.lastStateTime > 110 ||
            p.lastTeleportTime >= p.stepAt || this.bind.active || p.historyCount < 2) return 0;
        const travel = Math.hypot(p.validPos.x - p.stepX, p.validPos.z - p.stepZ);
        return evasionHeight(p.stepRoll, travel);
    }

    constructor() {
        this.players = new Map();
        this.bind = new BladePressure();
        this.arrows = new ArrowReferee(this);
        this.strikes = new StrikeReferee(this);
        this.pendingHit = null; // Last reversible damage event for mutual clash arbitration
        this.roundActive = true;
        this.scores = { 0: 0, 1: 0 };
    }

    /**
     * Registers or resets a player in the validator.
     */
    initPlayer(id, slot = 0, spawnPos = null) {
        const defaultZ = slot === 0 ? 14 : -14;
        const pos = {
            x: (spawnPos && typeof spawnPos.x === 'number' && Number.isFinite(spawnPos.x)) ? spawnPos.x : 0,
            y: (spawnPos && typeof spawnPos.y === 'number' && Number.isFinite(spawnPos.y)) ? spawnPos.y : 6,
            z: (spawnPos && typeof spawnPos.z === 'number' && Number.isFinite(spawnPos.z)) ? spawnPos.z : defaultZ
        };

        const state = {
            id,
            slot,
            hp: COMBAT_CONSTANTS.MAX_HP,
            maxHp: COMBAT_CONSTANTS.MAX_HP,
            validPos: { ...pos },
            swordPos: { ...pos },
            bladeBase: { x: pos.x, y: pos.y + 1.0, z: pos.z },
            bladeTip: { x: pos.x, y: pos.y + 2.5, z: pos.z },
            yaw: slot === 0 ? Math.PI : 0,
            isSwinging: false,
            swordHeld: false,
            hasSword: true,
            isGuarding: false,
            lastStateTime: Date.now(),
            pressure: 0, advanceTime: -Infinity,
            stepAt: -Infinity, stepUntil: 0, nextStep: 0, stepSeq: 0, stepRoll: false, stepX: pos.x, stepZ: pos.z,
            lastHitTime: 0,
            lastClashTime: -Infinity,
            lastSwingTime: -Infinity,
            heavySwing: false,
            lastTeleportTime: 0,
            teleportCharges: COMBAT_CONSTANTS.TELEPORT_MAX_CHARGES,
            teleportRechargeProgress: 0,
            lastTeleportRechargeMs: Date.now(),
            dashBoostUntil: 0,
            dashCharges: COMBAT_CONSTANTS.AIRBORNE_MAX_CHARGES,
            dashRechargeProgress: 0,
            lastDashRechargeMs: Date.now(),
            isGrounded: true,
            jitterBudget: COMBAT_CONSTANTS.JITTER_ALLOWANCE_M,
            batchUntil: 0, unusedXZ: 0, unusedY: 0,
            hasSyncedInitialHeight: !!spawnPos,
            speedViolations: 0,
            history: createHistoryRing(COMBAT_CONSTANTS.HISTORY_BUFFER_SIZE),
            historyHead: 0,
            historyCount: 0
        };
        this.strikes.reset(state);
        resetDefense(state);
        this.players.set(id, state);
        return state;
    }

    removePlayer(id) {
        if (this.players.has(id)) {
            this.bind.reset();
            this.arrows.flights.length = 0;
        }
        this.players.delete(id);
    }

    resetRound() {
        this.arrows.flights.length = 0;
        this.bind.reset();
        this.roundActive = true;
        this.pendingHit = null;
        const now = Date.now();
        for (const p of this.players.values()) {
            const defaultZ = p.slot === 0 ? 14 : -14;
            p.hp = COMBAT_CONSTANTS.MAX_HP;
            p.validPos = { x: 0, y: 6, z: defaultZ };
            p.bladeBase = { x: 0, y: 7, z: defaultZ };
            p.bladeTip = { x: 0, y: 8.5, z: defaultZ };
            p.yaw = p.slot === 0 ? Math.PI : 0;
            p.isSwinging = false;
            p.swordHeld = false;
            p.isGuarding = false;
            p.hasSword = true;
            p.hasBow = false;
            this.strikes.reset(p);
            resetDefense(p);
            p.drawStart = null;
            p.nextDraw = p.nextParry = p.parryStarted = p.parryUntil = p.lastArrowSeq = 0;
            p.isGrounded = true;
            p.pressure = 0;
            p.advanceTime = p.stepAt = -Infinity;
            p.stepRoll = false;
            p.stepUntil = p.nextStep = p.stepSeq = 0;
            p.lastStateTime = now;
            p.lastHitTime = 0;
            p.lastClashTime = -Infinity;
            p.lastSwingTime = -Infinity;
            p.heavySwing = false;
            p.lastTeleportTime = 0;
            p.teleportCharges = COMBAT_CONSTANTS.TELEPORT_MAX_CHARGES;
            p.teleportRechargeProgress = 0;
            p.lastTeleportRechargeMs = now;
            p.dashBoostUntil = 0;
            p.dashCharges = COMBAT_CONSTANTS.AIRBORNE_MAX_CHARGES;
            p.dashRechargeProgress = 0;
            p.lastDashRechargeMs = now;
            p.jitterBudget = COMBAT_CONSTANTS.JITTER_ALLOWANCE_M;
            p.batchUntil = p.unusedXZ = p.unusedY = 0;
            p.hasSyncedInitialHeight = false;
            p.historyHead = 0;
            p.historyCount = 0;
        }
    }

    /**
     * Advances ground-only AirBorne vector-redirect charge recovery (Zero-GC).
     * @private
     */
    _advanceDashCharges(p, nowMs) {
        const lastMs = p.lastDashRechargeMs || nowMs;
        const elapsedSec = Math.max(0, Math.min(10.0, (nowMs - lastMs) / 1000));
        p.lastDashRechargeMs = nowMs;
        const maxPool = COMBAT_CONSTANTS.AIRBORNE_MAX_CHARGES;
        if ((p.dashCharges ?? 0) >= maxPool) {
            p.dashRechargeProgress = 0;
            return;
        }
        const rateSec = p.isGrounded
            ? COMBAT_CONSTANTS.AIRBORNE_GROUND_RECHARGE_SEC
            : COMBAT_CONSTANTS.AIRBORNE_AIR_RECHARGE_SEC;
        if (!rateSec || rateSec <= 0) {
            return;
        }
        p.dashRechargeProgress = (p.dashRechargeProgress || 0) + (elapsedSec / rateSec);
        while (p.dashRechargeProgress >= 1.0 && p.dashCharges < maxPool) {
            p.dashCharges++;
            p.dashRechargeProgress -= 1.0;
        }
        if (p.dashCharges >= maxPool) {
            p.dashRechargeProgress = 0;
        }
    }

    /**
     * Records a validated player snapshot into the zero-GC lag-compensation ring buffer.
     * @private
     */
    _recordHistory(p, nowMs) {
        if (!p.history) {
            p.history = createHistoryRing(COMBAT_CONSTANTS.HISTORY_BUFFER_SIZE);
            p.historyHead = 0;
            p.historyCount = 0;
        }
        const slot = p.history[p.historyHead];
        slot.t = nowMs;
        slot.x = p.validPos.x;
        slot.y = p.validPos.y;
        slot.z = p.validPos.z;
        slot.yaw = p.yaw;
        slot.bx = p.bladeBase.x;
        slot.by = p.bladeBase.y;
        slot.bz = p.bladeBase.z;
        slot.tx = p.bladeTip.x;
        slot.ty = p.bladeTip.y;
        slot.tz = p.bladeTip.z;
        slot.bladeReady = p.bladeReady;
        slot.isSwinging = p.isSwinging;
        slot.isGuarding = p.isGuarding;
        slot.pressure = p.pressure;
        p.historyHead = (p.historyHead + 1) % p.history.length;
        if (p.historyCount < p.history.length) p.historyCount++;
    }

    /**
     * Interpolates a player's validated 3D position and blade segment at `queryMs` from the ring buffer (Zero-GC).
     * @returns {boolean} Whether a valid historical sample was resolved into `out`
     */
    samplePlayerAtTime(p, queryMs, out = _scratchRewindTarget) {
        if (!p || !p.history || p.historyCount === 0) {
            if (!p) return false;
            out.pos.x = p.validPos.x; out.pos.y = p.validPos.y; out.pos.z = p.validPos.z;
            out.bladeBase.x = p.bladeBase.x; out.bladeBase.y = p.bladeBase.y; out.bladeBase.z = p.bladeBase.z;
            out.bladeTip.x = p.bladeTip.x; out.bladeTip.y = p.bladeTip.y; out.bladeTip.z = p.bladeTip.z;
            out.yaw = p.yaw;
            out.bladeReady = p.bladeReady;
            out.isSwinging = p.isSwinging;
            out.isGuarding = p.isGuarding;
            return true;
        }

        const len = p.history.length;
        const count = p.historyCount;
        // Walk backwards from most recent sample to find bracketing pair [older, newer] around queryMs
        let newer = p.history[(p.historyHead - 1 + len) % len];
        if (queryMs >= newer.t || count === 1) {
            out.pos.x = newer.x; out.pos.y = newer.y; out.pos.z = newer.z;
            out.bladeBase.x = newer.bx; out.bladeBase.y = newer.by; out.bladeBase.z = newer.bz;
            out.bladeTip.x = newer.tx; out.bladeTip.y = newer.ty; out.bladeTip.z = newer.tz;
            out.yaw = newer.yaw;
            out.bladeReady = newer.bladeReady;
            out.isSwinging = newer.isSwinging;
            out.isGuarding = newer.isGuarding;
            return true;
        }

        for (let step = 2; step <= count; step++) {
            const older = p.history[(p.historyHead - step + len) % len];
            if (older.t <= queryMs) {
                const span = Math.max(1, newer.t - older.t);
                const alpha = Math.max(0, Math.min(1, (queryMs - older.t) / span));
                out.pos.x = older.x + (newer.x - older.x) * alpha;
                out.pos.y = older.y + (newer.y - older.y) * alpha;
                out.pos.z = older.z + (newer.z - older.z) * alpha;
                out.bladeBase.x = older.bx + (newer.bx - older.bx) * alpha;
                out.bladeBase.y = older.by + (newer.by - older.by) * alpha;
                out.bladeBase.z = older.bz + (newer.bz - older.bz) * alpha;
                out.bladeTip.x = older.tx + (newer.tx - older.tx) * alpha;
                out.bladeTip.y = older.ty + (newer.ty - older.ty) * alpha;
                out.bladeTip.z = older.tz + (newer.tz - older.tz) * alpha;
                const rawDyaw = newer.yaw - older.yaw;
                const dyaw = Math.atan2(Math.sin(rawDyaw), Math.cos(rawDyaw));
                out.yaw = older.yaw + dyaw * alpha;
                out.bladeReady = older.bladeReady && newer.bladeReady;
                out.isSwinging = older.isSwinging || newer.isSwinging;
                out.isGuarding = older.isGuarding || newer.isGuarding;
                return true;
            }
            newer = older;
        }

        // Clamp to oldest recorded sample if queryMs precedes entire buffer
        out.pos.x = newer.x; out.pos.y = newer.y; out.pos.z = newer.z;
        out.bladeBase.x = newer.bx; out.bladeBase.y = newer.by; out.bladeBase.z = newer.bz;
        out.bladeTip.x = newer.tx; out.bladeTip.y = newer.ty; out.bladeTip.z = newer.tz;
        out.yaw = newer.yaw;
        out.bladeReady = newer.bladeReady;
        out.isSwinging = newer.isSwinging;
        out.isGuarding = newer.isGuarding;
        return true;
    }

    /**
     * Validates and clamps a player's incoming 30Hz state packet.
     * Prevents position spoofing ("snap in, hit, snap back") and blade-tip detachment.
     */
    updatePlayerState(id, rawState, nowMs = Date.now()) {
        let p = this.players.get(id);
        if (!p) {
            p = this.initPlayer(id, rawState.slot || 0, rawState.pos);
        }

        const prevX = p.validPos.x, prevZ = p.validPos.z;
        const previousY = p.validPos.y;
        // Keep the original spawn allowance on the first sample only.
        const dtSec = Math.max(p.historyCount ? 0 : 0.004, Math.min(0.5, (nowMs - p.lastStateTime) / 1000));
        p.lastStateTime = nowMs;

        if (rawState.pos && typeof rawState.pos.x === 'number' &&
            Number.isFinite(rawState.pos.x) &&
            Number.isFinite(rawState.pos.y) &&
            Number.isFinite(rawState.pos.z)) {
            _scratchTargetPos.x = clampCoord(rawState.pos.x, -500, 500, p.validPos.x);
            _scratchTargetPos.y = clampCoord(rawState.pos.y, -50, 300, p.validPos.y);
            _scratchTargetPos.z = clampCoord(rawState.pos.z, -500, 500, p.validPos.z);
            const targetPos = _scratchTargetPos;

            const horizDist = distXZ(targetPos, p.validPos);
            const vertDist = Math.abs(targetPos.y - p.validPos.y);

            const isDashActive = nowMs <= (p.dashBoostUntil || 0);
            const maxHorizSpeed = isDashActive ? COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS : COMBAT_CONSTANTS.MAX_HORIZONTAL_SPEED_MPS;
            const maxVertSpeed = isDashActive ? COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS : COMBAT_CONSTANTS.MAX_VERTICAL_SPEED_MPS;

            // Only wall time earns motion. Coalesced packets share one jitter budget.
            p.jitterBudget = Math.min(
                COMBAT_CONSTANTS.JITTER_ALLOWANCE_M,
                (typeof p.jitterBudget === 'number' ? p.jitterBudget : COMBAT_CONSTANTS.JITTER_ALLOWANCE_M) + COMBAT_CONSTANTS.JITTER_REFILL_MPS * dtSec
            );

            // A single ordered delivery may contain several movement samples.
            // Only spend the distance left over from this same server interval.
            // No sender timestamp, idle banking, per-packet refill or rollover.
            const continuing = nowMs < p.batchUntil && !isDashActive;
            const batch = continuing || (p.historyCount > 0 && dtSec >= COMBAT_CONSTANTS.BATCH_GAP_SEC && !isDashActive);
            if (!continuing) p.batchUntil = batch ? nowMs + COMBAT_CONSTANTS.BATCH_WINDOW_MS : 0;
            const baseAllowedXZ = maxHorizSpeed * dtSec + (continuing ? p.unusedXZ : 0);
            const maxAllowedXZ = baseAllowedXZ + p.jitterBudget;
            const jitter = p.jitterBudget;
            const baseAllowedY = maxVertSpeed * dtSec + (continuing ? p.unusedY : 0);
            const maxAllowedY = baseAllowedY + jitter * 1.5;

            p.unusedXZ = batch && (continuing || horizDist > 0.001)
                ? Math.min(COMBAT_CONSTANTS.BATCH_CAP_SEC * maxHorizSpeed, Math.max(0, baseAllowedXZ - horizDist)) : 0;
            p.unusedY = batch && p.hasSyncedInitialHeight && (continuing || vertDist > 0.001)
                ? Math.min(COMBAT_CONSTANTS.BATCH_CAP_SEC * maxVertSpeed, Math.max(0, baseAllowedY - vertDist)) : 0;

            // Clamp horizontal movement if it exceeds maximum physical speed
            if (horizDist > maxAllowedXZ && horizDist > 1e-5) {
                const ratio = maxAllowedXZ / horizDist;
                p.validPos.x += (targetPos.x - p.validPos.x) * ratio;
                p.validPos.z += (targetPos.z - p.validPos.z) * ratio;
                p.jitterBudget = 0;
                p.speedViolations++;
            } else {
                if (horizDist > baseAllowedXZ) {
                    p.jitterBudget = Math.max(0, p.jitterBudget - (horizDist - baseAllowedXZ));
                }
                p.validPos.x = targetPos.x;
                p.validPos.z = targetPos.z;
            }

            // On first state packet after spawn/round-reset, sync raycasted terrain height immediately
            if (!p.hasSyncedInitialHeight) {
                p.validPos.y = Math.max(-20, Math.min(120, targetPos.y));
                p.hasSyncedInitialHeight = true;
            } else {
                // A delayed diagonal jump spends the larger of the two
                // overruns once. Vertical-only movement also consumes credit.
                if (vertDist > baseAllowedY) {
                    p.jitterBudget = Math.min(p.jitterBudget, Math.max(0, jitter - (vertDist - baseAllowedY) / 1.5));
                }
                if (vertDist > maxAllowedY) {
                    p.validPos.y += Math.sign(targetPos.y - p.validPos.y) * maxAllowedY;
                } else {
                    p.validPos.y = targetPos.y;
                }
            }
        }

        // Clamp bladeBase and bladeTip within MAX_BLADE_TETHER_RADIUS of validated torso center (Zero-GC)
        _scratchTorsoCenter.x = p.validPos.x;
        _scratchTorsoCenter.y = p.validPos.y + 3.8;
        _scratchTorsoCenter.z = p.validPos.z;
        if (rawState.bladeBase && typeof rawState.bladeBase.x === 'number') {
            clampPointToSphere(rawState.bladeBase, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS, p.bladeBase);
        } else {
            p.bladeBase.x = p.validPos.x;
            p.bladeBase.y = p.validPos.y + 3.2;
            p.bladeBase.z = p.validPos.z;
        }

        if (rawState.bladeTip && typeof rawState.bladeTip.x === 'number') {
            clampPointToSphere(rawState.bladeTip, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS, p.bladeTip);
        } else {
            p.bladeTip.x = p.validPos.x;
            p.bladeTip.y = p.validPos.y + 4.4;
            p.bladeTip.z = p.validPos.z;
        }

        this.arrows.observe(p, rawState, nowMs);
        p.hasSword = !p.hasBow && rawState.hasSword !== false;
        // The centre-line defaults keep old packets renderable, but they are
        // never a weapon. Degenerate segments cannot cut or intercept.
        p.bladeReady = p.hasSword && !!rawState.bladeBase && !!rawState.bladeTip &&
            dist3D(p.bladeBase, p.bladeTip) > 0.4;
        p.isSwinging = p.hasSword && !!rawState.isSwinging;
        p.swordHeld = p.hasSword && !!rawState.swordHeld;
        p.isGuarding = p.hasSword && nowMs >= p.openUntil && !!rawState.isGuarding;
        if (rawState.locomotion && typeof rawState.locomotion.grounded === 'boolean') {
            p.isGrounded = rawState.locomotion.grounded;
        }
        if (typeof rawState.yaw === 'number' && Number.isFinite(rawState.yaw)) {
            p.yaw = Math.atan2(Math.sin(rawState.yaw), Math.cos(rawState.yaw));
        }
        const loc = rawState.locomotion;
        p.pressure = p.hasSword && p.isGrounded && !p.swordHeld &&
            !loc?.isSliding && !loc?.isDashing3D && Number.isInteger(rawState.pressure)
            ? rawState.pressure & 63 : 0;
        if (dtSec > 0 && loc?.isSprinting && p.isGrounded && (p.validPos.x - prevX) * Math.sin(p.yaw) +
            (p.validPos.z - prevZ) * Math.cos(p.yaw) > 6 * dtSec) {
            p.advanceTime = nowMs;
        }
        if (p.isSwinging && rawState.hasSword !== false) {
            const falling = !p.isGrounded && dtSec > 0 && previousY - p.validPos.y > 8 * dtSec;
            p.heavySwing = HEAVY_MOVES.has(rawState.tpMove) || falling;
            p.lastSwingTime = nowMs;
        }

        // Advance smart ground/air AirBorne tile charge recovery and record lag-compensation snapshot
        this._advanceDashCharges(p, nowMs);
        this.strikes.observe(p, rawState, nowMs);
        observeStep(p, rawState, nowMs, prevX, prevZ);
        observeDefense(p, rawState, nowMs, p.validPos.x - prevX, p.validPos.z - prevZ, dtSec);
        this._recordHistory(p, nowMs);

        return p;
    }

    /**
     * Authorizes a Teleport / Sword-Warp blink if charge pool, chain interval, and distance are within physical bounds.
     */
    validateTeleport(id, toPos, nowMs = Date.now()) {
        if (this.bind.active) return { valid: false, reason: 'blades_locked' };
        const p = this.players.get(id);
        if (!p || !toPos || typeof toPos !== 'object') return { valid: false, reason: 'unknown_player' };
        const tx = safeFinite(toPos.x, NaN);
        const ty = safeFinite(toPos.y, NaN);
        const tz = safeFinite(toPos.z, NaN);
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) {
            return { valid: false, reason: 'invalid_coords', validPos: p.validPos };
        }

        // Advance 3-charge teleport token bucket matching TeleportAbility
        const maxCharges = COMBAT_CONSTANTS.TELEPORT_MAX_CHARGES;
        if (typeof p.teleportCharges !== 'number') {
            p.teleportCharges = maxCharges;
            p.teleportRechargeProgress = 0;
            p.lastTeleportRechargeMs = nowMs;
        }
        const elapsedSec = Math.max(0, Math.min(30.0, (nowMs - (p.lastTeleportRechargeMs || nowMs)) / 1000));
        p.lastTeleportRechargeMs = nowMs;
        if (p.teleportCharges < maxCharges) {
            p.teleportRechargeProgress = (p.teleportRechargeProgress || 0) + (elapsedSec / COMBAT_CONSTANTS.TELEPORT_RECHARGE_SEC);
            while (p.teleportRechargeProgress >= 1.0 && p.teleportCharges < maxCharges) {
                p.teleportCharges++;
                p.teleportRechargeProgress -= 1.0;
            }
            if (p.teleportCharges >= maxCharges) p.teleportRechargeProgress = 0;
        }

        if (nowMs - p.lastTeleportTime < COMBAT_CONSTANTS.MIN_TELEPORT_CHAIN_MS || p.teleportCharges <= 0) {
            return { valid: false, reason: 'teleport_cooldown', validPos: p.validPos };
        }

        const boundedToPos = {
            x: clampCoord(tx, -500, 500, p.validPos.x),
            y: clampCoord(ty, -50, 300, p.validPos.y),
            z: clampCoord(tz, -500, 500, p.validPos.z)
        };
        const clampedDest = clampPointToSphere(boundedToPos, p.validPos, COMBAT_CONSTANTS.MAX_TELEPORT_DIST);
        p.validPos = clampedDest;
        p.stepUntil = 0;
        p.hasSyncedInitialHeight = true;
        _scratchTorsoCenter.x = p.validPos.x;
        _scratchTorsoCenter.y = p.validPos.y + 3.8;
        _scratchTorsoCenter.z = p.validPos.z;
        p.bladeBase = clampPointToSphere(p.bladeBase, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS);
        p.bladeTip = clampPointToSphere(p.bladeTip, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS);
        p.teleportCharges--;
        p.lastTeleportTime = nowMs;
        p.quietAt = Infinity;
        p.braced = false;
        p.lastStateTime = nowMs;
        p.batchUntil = p.unusedXZ = p.unusedY = 0;
        this._recordHistory(p, nowMs);

        return { valid: true, validPos: { ...p.validPos } };
    }

    /**
     * Authorizes an AirBorne 3D Platform Dash burst and sanitizes opponent platform visual data.
     */
    validateAirborneDash(id, payload = {}, nowMs = Date.now()) {
        if (this.bind.active) return { valid: false, reason: 'blades_locked' };
        const p = this.players.get(id);
        if (!p) return { valid: false, reason: 'unknown_player' };

        // Sync ground-only 2-charge recovery before validating cast
        this._advanceDashCharges(p, nowMs);
        if ((p.dashCharges ?? 0) <= 0) {
            return { valid: false, reason: 'dash_exhausted' };
        }

        p.dashCharges--;
        p.isGrounded = false;
        p.dashBoostUntil = nowMs + 580; // Covers 32ms boot-plant + 65ms sustain + 140ms float + ricochet tail

        const rawPos = payload.platePos || p.validPos;
        const clampedPlate = clampPointToSphere(rawPos, p.validPos, 5.5);
        const safeDir = sanitizeUnitVec3(payload.dashDir, 0, 0, -1);
        const chainCount = Math.max(1, Math.min(6, Math.round(safeFinite(payload.chainCount, 1))));

        return {
            valid: true,
            platePos: clampedPlate,
            dashDir: safeDir,
            duration: Math.max(0.15, Math.min(3.0, safeFinite(payload.duration, 1.35))),
            scale: Math.max(0.25, Math.min(3.5, safeFinite(payload.scale, 1.35))),
            color: /^#[0-9a-fA-F]{6}$/.test(String(payload.color || '')) ? String(payload.color) : '#e1bf00',
            chainCount
        };
    }

    // A peer renders the other blade a few snapshots behind. Keep the
    // claimant's latest edge fixed and test only the defender's validated
    // active samples within the same rewind budget used for damage.
    _recentEdgeContact(a, b, now, point) {
        if (!a.bladeReady || now - a.lastStateTime > 300) return false;
        const history = b.history;
        const sample = _scratchRewindTarget;
        for (let i = 1; i <= b.historyCount; i++) {
            const s = history[(b.historyHead + history.length - i) % history.length];
            if (now - s.t > COMBAT_CONSTANTS.MAX_LAG_COMP_REWIND_MS) break;
            if (s.t <= b.lastTeleportTime) break;
            if (!s.bladeReady || !(s.isGuarding || s.isSwinging)) continue;
            sample.bladeBase.x = s.bx; sample.bladeBase.y = s.by; sample.bladeBase.z = s.bz;
            sample.bladeTip.x = s.tx; sample.bladeTip.y = s.ty; sample.bladeTip.z = s.tz;
            if (segmentToSegmentDistance(a.bladeBase, a.bladeTip, sample.bladeBase, sample.bladeTip)
                <= edgeTolerance(a.pressure || b.pressure)) {
                segmentToSegmentDistance(a.bladeBase, a.bladeTip, sample.bladeBase, sample.bladeTip, point);
                return true;
            }
        }
        return false;
    }

    /**
     * Validates an explicit sword clash / parry claim (`clash_claim`).
     * Ensures both players are alive, within valid blade reach, and respects cooldown.
     */
    validateClash(playerAId, playerBId, nowMs = Date.now()) {
        if (this.bind.active) return { valid: false, reason: 'blades_locked' };
        if (!this.roundActive) return { valid: false, reason: 'round_inactive' };
        const a = this.players.get(playerAId);
        const b = this.players.get(playerBId);
        if (!a || !b || !a.hasSword || !b.hasSword || a.hasBow || b.hasBow || a.hp <= 0 || b.hp <= 0) {
            return { valid: false, reason: 'invalid_combatants' };
        }
        if (nowMs - Math.max(a.lastClashTime, b.lastClashTime) < COMBAT_CONSTANTS.CLASH_RECOVERY_MS ||
            nowMs - a.lastHitTime < COMBAT_CONSTANTS.MIN_HIT_INTERVAL_MS) {
            return { valid: false, reason: 'rate_limited' };
        }
        const bodyDist = dist3D(a.validPos, b.validPos);
        if (bodyDist > COMBAT_CONSTANTS.MAX_HIT_REACH) {
            return { valid: false, reason: 'out_of_reach', distance: Number(bodyDist.toFixed(2)) };
        }
        if (!isFacingTargetXZ(a.validPos, a.yaw, b.validPos) || !isFacingTargetXZ(b.validPos, b.yaw, a.validPos)) {
            return { valid: false, reason: 'not_facing' };
        }
        const clashPos = { x: 0, y: 0, z: 0 };
        const gap = segmentToSegmentDistance(a.bladeBase, a.bladeTip, b.bladeBase, b.bladeTip, clashPos);
        const touching = (a.bladeReady && b.bladeReady && nowMs - Math.min(a.lastStateTime, b.lastStateTime) <= 300 &&
            gap <= edgeTolerance(a.pressure || b.pressure)) ||
            this._recentEdgeContact(a, b, nowMs, clashPos) || this._recentEdgeContact(b, a, nowMs, clashPos);
        const pending = this.pendingHit;
        const refund = pending && pending.targetId === playerAId && pending.attackerId === playerBId &&
            nowMs - pending.timestamp <= COMBAT_CONSTANTS.MUTUAL_CLASH_WINDOW_MS + 40;
        if (refund && !touching) return { valid: false, reason: 'miss' };
        if (refund) {
            // Reverse both the HP change and its damage timer. The previous
            // genuine hit, if any, still enforces the full damage interval.
            a.hp = Math.min(COMBAT_CONSTANTS.MAX_HP, a.hp + pending.appliedDamage);
            b.lastHitTime = pending.previousHitTime;
            Object.assign(a, pending.prior);
        } else {
            // A fast cut can already have ended on the other client by the
            // time a parry arrives. Only accept a recent, active exchange.
            const grace = COMBAT_CONSTANTS.MAX_LAG_COMP_REWIND_MS;
            const aCut = a.isSwinging || nowMs - a.lastSwingTime <= grace;
            const bCut = b.isSwinging || nowMs - b.lastSwingTime <= grace;
            if (!(aCut && (bCut || b.isGuarding)) && !(bCut && a.isGuarding)) {
                return { valid: false, reason: 'inactive_blades' };
            }
            if (!touching) return { valid: false, reason: 'miss' };
        }
        a.lastClashTime = b.lastClashTime = nowMs;
        this.pendingHit = null;
        return {
            valid: true,
            clashPos,
            pressure: this.bind.begin(a, b, nowMs, touching),
            attackerId: playerAId,
            attackerHp: a.hp,
            targetId: playerBId,
            targetHp: b.hp
        };
    }

    /**
     * Validates a hit claim (`attackerId` -> `targetId`).
     * Enforces rate-limiting, validated spatial reach, blade-to-blade parry/clash check,
     * 120ms mutual strike clash window, and strict damage clamping.
     */
    validateHit(attackerId, targetId, rawHit = {}, nowMs = Date.now()) {
        if (this.bind.active) return { valid: false, reason: 'blades_locked' };
        if (!this.roundActive) {
            return { valid: false, reason: 'round_inactive' };
        }
        if (attackerId === targetId) {
            return { valid: false, reason: 'self_hit' };
        }

        const attacker = this.players.get(attackerId);
        const target = this.players.get(targetId);
        if (!attacker || !target) {
            return { valid: false, reason: 'missing_combatant' };
        }

        if (attacker.hasBow || nowMs < attacker.nextDraw) return { valid: false, reason: 'bow_equipped' };
        if (!attacker.hasSword || nowMs < attacker.strikeRecovery) return { valid: false, reason: 'unarmed' };
        if (attacker.hp <= 0 || target.hp <= 0) {
            return { valid: false, reason: 'combatant_dead' };
        }

        // 1. Rate-limit check (minimum 450ms between hits per attacker)
        if (nowMs - attacker.lastClashTime < COMBAT_CONSTANTS.CLASH_RECOVERY_MS ||
            nowMs - attacker.lastHitTime < COMBAT_CONSTANTS.MIN_HIT_INTERVAL_MS) {
            return { valid: false, reason: 'rate_limited' };
        }

        // 2. Lag-Compensated Spatial Reach Check (bounded rewind <= 140ms so 60 m/s aerial duels never ghost-hit!)
        const requestedRewindMs = Math.max(0, Math.min(COMBAT_CONSTANTS.MAX_LAG_COMP_REWIND_MS, safeFinite(rawHit.rewindMs, 0)));
        const stepHeight = this.stepHeight(target, nowMs);
        const hasRewind = nowMs - target.lastTeleportTime > requestedRewindMs && !stepHeight && requestedRewindMs > 2 && target.historyCount > 0;
        if (hasRewind) {
            this.samplePlayerAtTime(target, nowMs - requestedRewindMs, _scratchRewindTarget);
        }

        const tipToCurDist = dist3D(attacker.bladeTip, target.validPos);
        const bodyToCurDist = dist3D(attacker.validPos, target.validPos);
        let effectiveDist = Math.min(tipToCurDist, bodyToCurDist);
        let usedRewoundTarget = false;

        if (hasRewind) {
            const tipToRewDist = dist3D(attacker.bladeTip, _scratchRewindTarget.pos);
            const bodyToRewDist = dist3D(attacker.validPos, _scratchRewindTarget.pos);
            const rewoundDist = Math.min(tipToRewDist, bodyToRewDist);
            if (rewoundDist < effectiveDist) {
                effectiveDist = rewoundDist;
                usedRewoundTarget = true;
            }
        }

        if (!Number.isFinite(effectiveDist) || effectiveDist > COMBAT_CONSTANTS.MAX_HIT_REACH) {
            return {
                valid: false,
                reason: 'out_of_reach',
                distance: Number.isFinite(effectiveDist) ? Number(effectiveDist.toFixed(2)) : 999
            };
        }

        if (!attacker.bladeReady || !attacker.isSwinging || nowMs - attacker.lastStateTime > 300) return { valid: false, reason: 'inactive_blade' };
        // 3. Ping-Adaptive Frontal Facing, Active Blade Parry, or Mutual Strike Clash Window
        const adaptiveClashWindow = COMBAT_CONSTANTS.MUTUAL_CLASH_WINDOW_MS + Math.min(65, Math.round(requestedRewindMs * 0.65));
        const targetRecentlySwung = (nowMs - target.lastSwingTime) <= adaptiveClashWindow;
        const targetBladeReady = target.isSwinging || target.isGuarding || targetRecentlySwung || (hasRewind && (_scratchRewindTarget.isSwinging || _scratchRewindTarget.isGuarding));

        const curBladeDist = !target.bladeReady || nowMs - target.lastStateTime > 300 ? Infinity : segmentToSegmentDistance(
            attacker.bladeBase,
            attacker.bladeTip,
            target.bladeBase,
            target.bladeTip
        );
        const rewBladeDist = hasRewind && _scratchRewindTarget.bladeReady && nowMs - target.lastStateTime <= 300
            ? segmentToSegmentDistance(
                attacker.bladeBase,
                attacker.bladeTip,
                _scratchRewindTarget.bladeBase,
                _scratchRewindTarget.bladeTip
            )
            : Infinity;
        const minBladeDist = Math.min(curBladeDist, rewBladeDist);

        const targetCheckPos = usedRewoundTarget ? _scratchRewindTarget.pos : target.validPos;
        const targetCheckYaw = usedRewoundTarget ? _scratchRewindTarget.yaw : target.yaw;
        const isBladeParry = target.hasSword && !target.hasBow &&
            isFacingTargetXZ(targetCheckPos, targetCheckYaw, attacker.validPos) &&
            minBladeDist <= (targetBladeReady ? edgeTolerance(attacker.pressure || target.pressure) : 0.15);

        const isMutualCounterPending = Boolean(
            this.pendingHit &&
            this.pendingHit.attackerId === targetId &&
            this.pendingHit.targetId === attackerId &&
            (nowMs - this.pendingHit.timestamp) <= adaptiveClashWindow
        );
        const hasRecentCounterHit = target.hasSword && !isBladeParry && minBladeDist <= COMBAT_CONSTANTS.BLADE_CLASH_PROXIMITY &&
            isMutualCounterPending &&
            isFacingTargetXZ(targetCheckPos, targetCheckYaw, attacker.validPos) &&
            isFacingTargetXZ(attacker.validPos, attacker.yaw, targetCheckPos);

        if (isBladeParry || hasRecentCounterHit) {
            // Refund damage from any pending mutual strike within the clash window (even when blades overlap!)
            if (isMutualCounterPending) {
                attacker.hp = Math.min(COMBAT_CONSTANTS.MAX_HP, attacker.hp + this.pendingHit.appliedDamage);
                target.lastHitTime = this.pendingHit.previousHitTime;
                Object.assign(attacker, this.pendingHit.prior);
            }
            this.pendingHit = null;
            attacker.lastClashTime = target.lastClashTime = nowMs;

            const defender = rewBladeDist < curBladeDist ? _scratchRewindTarget : target;
            const clashPos = { x: 0, y: 0, z: 0 };
            segmentToSegmentDistance(attacker.bladeBase, attacker.bladeTip,
                defender.bladeBase, defender.bladeTip, clashPos);

            return {
                valid: true,
                outcome: 'clash',
                pressure: this.bind.begin(attacker, target, nowMs, isBladeParry &&
                    isFacingTargetXZ(attacker.validPos, attacker.yaw, targetCheckPos)),
                clashPos,
                attackerId,
                targetId,
                attackerHp: attacker.hp,
                targetHp: target.hp
            };
        }

        const height = stepHeight || 5 - Math.min(1, (target.crouch || 0) / 0.4) * 1.45;
        const radius = stepHeight ? STEP_CONTACT_RADIUS : CUT_RADIUS;
        const since = stepHeight ? target.stepAt : target.lastTeleportTime;
        let feet = target.validPos;
        let hitPos = cutPoint(attacker, feet, height, nowMs, since, radius);
        if (!hitPos && hasRewind) {
            feet = _scratchRewindTarget.pos;
            hitPos = cutPoint(attacker, feet, height, nowMs, since, radius);
        }
        if (!hitPos) return { valid: false, reason: stepHeight ? 'evaded' : 'miss' };
        const dx = feet.x - attacker.validPos.x, dz = feet.z - attacker.validPos.z;
        const len = Math.hypot(dx, dz);
        const safeDir = { x: len > 0.01 ? dx / len : Math.sin(attacker.yaw), y: 0.15,
            z: len > 0.01 ? dz / len : Math.cos(attacker.yaw) };
        const base = swordDamage(attacker.cut);
        const prior = { strain: target.strain, openUntil: target.openUntil, lastGuardHit: target.lastGuardHit,
            quietAt: target.quietAt, braced: target.braced, isGuarding: target.isGuarding, cover: target.cover };
        const impact = resolveImpact(target, nowMs, hitPos, feet, height, safeDir, base, base >= 30);
        const clampedDamage = impact.damage;

        const previousHitTime = attacker.lastHitTime;
        attacker.lastHitTime = nowMs;
        target.hp = Math.max(0, target.hp - clampedDamage);
        if (!impact.blocked) {
            target.stepUntil = 0;
            this.strikes.interrupt(target, nowMs);
        }

        this.pendingHit = {
            attackerId,
            targetId,
            appliedDamage: clampedDamage, prior,
            previousHitTime,
            timestamp: nowMs
        };

        const isKO = target.hp <= 0;
        if (isKO) {
            this.roundActive = false;
            const winnerSlot = attacker.slot || 0;
            this.scores[winnerSlot] = (this.scores[winnerSlot] || 0) + 1;
        }

        const safeSlashDir = sanitizeUnitVec3(rawHit.slashDir || rawHit.dir, safeDir.x, safeDir.y, safeDir.z);

        return {
            valid: true,
            outcome: 'hit',
            attackerId,
            targetId,
            damage: clampedDamage,
            targetHp: target.hp,
            attackerHp: attacker.hp,
            hitPos,
            dir: safeDir,
            slashDir: safeSlashDir,
            impact, blocked: impact.blocked,
            isHeavy: !impact.defended && (base >= 30 || impact.critical || impact.broken),
            isKO,
            scores: { ...this.scores }
        };
    }
}
