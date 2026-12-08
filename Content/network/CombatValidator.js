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
 *    that exceeds physical sprint/slide/launch velocity (`MAX_HORIZONTAL_SPEED_MPS = 32 m/s`,
 *    `MAX_VERTICAL_SPEED_MPS = 38 m/s`), preventing 1-frame "snap-in, hit, snap-back" spoofing.
 * 2. Authorized Teleport / Sword-Warp Budget (`validateTeleport`):
 *    Allows burst displacement up to `MAX_TELEPORT_DIST = 30m` only when `nowMs - lastTeleportMs >= 1600ms`.
 * 3. Blade-to-Body Tether Clamping:
 *    Clamps `bladeBase` and `bladeTip` within `MAX_BLADE_TETHER_RADIUS = 3.8m` of the player's
 *    validated body position so an attacker cannot detach their sword tip across the map.
 * 4. Hit Reach, Rate Limit, Damage Clamping & 120ms Mutual Sword Clash Arbitration (`validateHit`):
 *    - Rejects hits where validated `bladeTip` & `validPos` are beyond `MAX_HIT_REACH = 7.2m` of target.
 *    - Enforces `MIN_HIT_INTERVAL_MS = 450ms` per attacker.
 *    - Clamps damage strictly to `[5, 35]` HP (`MAX_SINGLE_HIT_DAMAGE = 35`).
 *    - Upgrades strikes within a `120ms` mutual swing window (or active blade-on-blade guard proximity)
 *      into an authoritative `clash` (0 HP damage, symmetric knockback & sparks).
 */

export const COMBAT_CONSTANTS = {
    MAX_HP: 100,
    MIN_DAMAGE: 5,
    MAX_SINGLE_HIT_DAMAGE: 35,
    DEFAULT_DAMAGE: 25,
    MIN_HIT_INTERVAL_MS: 450,
    MUTUAL_CLASH_WINDOW_MS: 75,
    MAX_HIT_REACH: 7.2,             // Max distance from validated bladeTip/pos to target capsule center
    MAX_BLADE_TETHER_RADIUS: 3.8,   // Max distance bladeTip can ever be from attacker's validated body pos
    BLADE_CLASH_PROXIMITY: 0.85,    // Segment-to-segment distance for active frontal sword parry/clash
    MAX_HORIZONTAL_SPEED_MPS: 56.0, // Covers max sprint (45.65) + sprint-jump boost (52.5) + momentum slide
    MAX_VERTICAL_SPEED_MPS: 66.0,   // Covers LaunchAbility vertical jump + high-G gravity fall (~63 m/s^2)
    MAX_AIRBORNE_DASH_SPEED_MPS: 175.0, // Covers authorized AirBorne 3D platform dash burst window
    JITTER_ALLOWANCE_M: 0.90,       // Refilling jitter token-bucket cap (prevents high-rate packet spam)
    JITTER_REFILL_MPS: 12.0,        // Token-bucket refill rate (m/s)
    MAX_TELEPORT_DIST: 30.0,        // Max distance for TeleportAbility / sword warp
    MIN_TELEPORT_COOLDOWN_MS: 1600  // Minimum cooldown between authorized teleports
};

function dist3D(a, b) {
    const dx = (a.x || 0) - (b.x || 0);
    const dy = (a.y || 0) - (b.y || 0);
    const dz = (a.z || 0) - (b.z || 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function distXZ(a, b) {
    const dx = (a.x || 0) - (b.x || 0);
    const dz = (a.z || 0) - (b.z || 0);
    return Math.sqrt(dx * dx + dz * dz);
}

const _scratchTargetPos = { x: 0, y: 0, z: 0 };
const _scratchTorsoCenter = { x: 0, y: 0, z: 0 };

function clampPointToSphere(point, center, maxRadius, out = null) {
    const dx = (point.x || 0) - center.x;
    const dy = (point.y || 0) - center.y;
    const dz = (point.z || 0) - center.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    const target = out || { x: 0, y: 0, z: 0 };
    if (dSq <= maxRadius * maxRadius || dSq < 1e-8) {
        target.x = point.x || 0;
        target.y = point.y || 0;
        target.z = point.z || 0;
        return target;
    }
    const scale = maxRadius / Math.sqrt(dSq);
    target.x = center.x + dx * scale;
    target.y = center.y + dy * scale;
    target.z = center.z + dz * scale;
    return target;
}

/**
 * Closest distance between two 3D line segments (A0->A1 and B0->B1)
 * Used for authoritative blade-vs-blade clash/parry detection.
 */
export function segmentToSegmentDistance(p1, q1, p2, q2) {
    const ux = q1.x - p1.x;
    const uy = q1.y - p1.y;
    const uz = q1.z - p1.z;
    const vx = q2.x - p2.x;
    const vy = q2.y - p2.y;
    const vz = q2.z - p2.z;
    const wx = p1.x - p2.x;
    const wy = p1.y - p2.y;
    const wz = p1.z - p2.z;

    const a = ux * ux + uy * uy + uz * uz;
    const b = ux * vx + uy * vy + uz * vz;
    const c = vx * vx + vy * vy + vz * vz;
    const d = ux * wx + uy * wy + uz * wz;
    const e = vx * wx + vy * wy + vz * wz;
    const D = a * c - b * b;

    let sN, sD = D;
    let tN, tD = D;

    if (D < 1e-6) {
        sN = 0.0;
        sD = 1.0;
        tN = e;
        tD = c;
    } else {
        sN = (b * e - c * d);
        tN = (a * e - b * d);
        if (sN < 0.0) {
            sN = 0.0;
            tN = e;
            tD = c;
        } else if (sN > sD) {
            sN = sD;
            tN = e + b;
            tD = c;
        }
    }

    if (tN < 0.0) {
        tN = 0.0;
        if (-d < 0.0) sN = 0.0;
        else if (-d > a) sN = sD;
        else {
            sN = -d;
            sD = a;
        }
    } else if (tN > tD) {
        tN = tD;
        if ((-d + b) < 0.0) sN = 0;
        else if ((-d + b) > a) sN = sD;
        else {
            sN = (-d + b);
            sD = a;
        }
    }

    const sc = (Math.abs(sN) < 1e-6 ? 0.0 : sN / sD);
    const tc = (Math.abs(tN) < 1e-6 ? 0.0 : tN / tD);

    const dpx = wx + (sc * ux) - (tc * vx);
    const dpy = wy + (sc * uy) - (tc * vy);
    const dpz = wz + (sc * uz) - (tc * vz);

    return Math.sqrt(dpx * dpx + dpy * dpy + dpz * dpz);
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

export class CombatValidator {
    constructor() {
        this.players = new Map();
        this.pendingHit = null; // Holds { attackerId, targetId, damage, hitPos, dir, timestamp } for 120ms clash arbitration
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
            isGuarding: false,
            lastStateTime: Date.now(),
            lastHitTime: 0,
            lastSwingTime: 0,
            lastTeleportTime: 0,
            dashBoostUntil: 0,
            dashCharges: 3,
            lastDashRechargeMs: Date.now(),
            jitterBudget: COMBAT_CONSTANTS.JITTER_ALLOWANCE_M,
            hasSyncedInitialHeight: !!spawnPos,
            speedViolations: 0
        };
        this.players.set(id, state);
        return state;
    }

    removePlayer(id) {
        this.players.delete(id);
    }

    resetRound() {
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
            p.lastStateTime = now;
            p.lastHitTime = 0;
            p.dashBoostUntil = 0;
            p.dashCharges = 3;
            p.lastDashRechargeMs = now;
            p.jitterBudget = COMBAT_CONSTANTS.JITTER_ALLOWANCE_M;
            p.hasSyncedInitialHeight = false;
        }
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

        const dtSec = Math.max(0.004, Math.min(0.5, (nowMs - p.lastStateTime) / 1000));
        p.lastStateTime = nowMs;

        if (rawState.pos && typeof rawState.pos.x === 'number') {
            _scratchTargetPos.x = Number(rawState.pos.x) || 0;
            _scratchTargetPos.y = Number(rawState.pos.y) || 0;
            _scratchTargetPos.z = Number(rawState.pos.z) || 0;
            const targetPos = _scratchTargetPos;

            const horizDist = distXZ(targetPos, p.validPos);
            const vertDist = Math.abs(targetPos.y - p.validPos.y);

            const isDashActive = nowMs <= (p.dashBoostUntil || 0);
            const maxHorizSpeed = isDashActive ? COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS : COMBAT_CONSTANTS.MAX_HORIZONTAL_SPEED_MPS;
            const maxVertSpeed = isDashActive ? COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS : COMBAT_CONSTANTS.MAX_VERTICAL_SPEED_MPS;

            // Refill jitter token bucket proportionally to elapsed time (blocks 4ms packet-spam bypass)
            p.jitterBudget = Math.min(
                COMBAT_CONSTANTS.JITTER_ALLOWANCE_M,
                (typeof p.jitterBudget === 'number' ? p.jitterBudget : COMBAT_CONSTANTS.JITTER_ALLOWANCE_M) + COMBAT_CONSTANTS.JITTER_REFILL_MPS * dtSec
            );

            const baseAllowedXZ = maxHorizSpeed * dtSec;
            const maxAllowedXZ = baseAllowedXZ + p.jitterBudget;
            const maxAllowedY = maxVertSpeed * dtSec + p.jitterBudget * 1.5;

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
            } else if (vertDist > maxAllowedY) {
                // Clamp vertical movement if it exceeds maximum jump/fall speed
                const sign = targetPos.y > p.validPos.y ? 1 : -1;
                p.validPos.y += sign * maxAllowedY;
            } else {
                p.validPos.y = targetPos.y;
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

        p.isSwinging = !!rawState.isSwinging;
        p.swordHeld = !!rawState.swordHeld;
        p.isGuarding = !!rawState.isGuarding;
        if (typeof rawState.yaw === 'number' && Number.isFinite(rawState.yaw)) {
            p.yaw = rawState.yaw;
        }
        if (p.isSwinging) {
            p.lastSwingTime = nowMs;
        }

        return p;
    }

    /**
     * Authorizes a Teleport / Sword-Warp blink if cooldown and distance are within physical bounds.
     */
    validateTeleport(id, toPos, nowMs = Date.now()) {
        const p = this.players.get(id);
        if (!p || !toPos) return { valid: false, reason: 'unknown_player' };

        if (nowMs - p.lastTeleportTime < COMBAT_CONSTANTS.MIN_TELEPORT_COOLDOWN_MS) {
            return { valid: false, reason: 'teleport_cooldown', validPos: p.validPos };
        }

        const clampedDest = clampPointToSphere(toPos, p.validPos, COMBAT_CONSTANTS.MAX_TELEPORT_DIST);
        p.validPos = clampedDest;
        _scratchTorsoCenter.x = p.validPos.x;
        _scratchTorsoCenter.y = p.validPos.y + 3.8;
        _scratchTorsoCenter.z = p.validPos.z;
        p.bladeBase = clampPointToSphere(p.bladeBase, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS);
        p.bladeTip = clampPointToSphere(p.bladeTip, _scratchTorsoCenter, COMBAT_CONSTANTS.MAX_BLADE_TETHER_RADIUS);
        p.lastTeleportTime = nowMs;
        p.lastStateTime = nowMs;

        return { valid: true, validPos: { ...p.validPos } };
    }

    /**
     * Authorizes an AirBorne 3D Platform Dash burst and sanitizes opponent platform visual data.
     */
    validateAirborneDash(id, payload = {}, nowMs = Date.now()) {
        const p = this.players.get(id);
        if (!p) return { valid: false, reason: 'unknown_player' };

        // Progressive 1.6s charge recovery up to 6 charges (supports tuned GUI configs while preventing infinite spam)
        const elapsed = Math.max(0, nowMs - (p.lastDashRechargeMs || nowMs));
        if (elapsed >= 1500) {
            const recovered = Math.floor(elapsed / 1500);
            p.dashCharges = Math.min(6, (p.dashCharges ?? 3) + recovered);
            p.lastDashRechargeMs = nowMs - (elapsed % 1500);
        }
        if ((p.dashCharges ?? 3) <= 0) {
            return { valid: false, reason: 'dash_exhausted' };
        }

        p.dashCharges--;
        p.dashBoostUntil = nowMs + 480;

        const rawPos = payload.platePos || p.validPos;
        const clampedPlate = clampPointToSphere(rawPos, p.validPos, 4.0);
        const rawDir = payload.dashDir || { x: 0, y: 0, z: -1 };
        const dirLen = Math.hypot(Number(rawDir.x) || 0, Number(rawDir.y) || 0, Number(rawDir.z) || 0) || 1;

        return {
            valid: true,
            platePos: clampedPlate,
            dashDir: {
                x: (Number(rawDir.x) || 0) / dirLen,
                y: (Number(rawDir.y) || 0) / dirLen,
                z: (Number(rawDir.z) || 0) / dirLen
            },
            duration: Math.max(0.1, Math.min(3.0, Number(payload.duration) || 1.1)),
            scale: Math.max(0.2, Math.min(3.5, Number(payload.scale) || 1.55)),
            color: /^#[0-9a-fA-F]{6}$/.test(String(payload.color || '')) ? String(payload.color) : '#e1bf00'
        };
    }

    /**
     * Validates an explicit sword clash / parry claim (`clash_claim`).
     * Ensures both players are alive, within valid blade reach, and respects cooldown.
     */
    validateClash(playerAId, playerBId, nowMs = Date.now()) {
        if (!this.roundActive) return { valid: false, reason: 'round_inactive' };
        const a = this.players.get(playerAId);
        const b = this.players.get(playerBId);
        if (!a || !b || a.hp <= 0 || b.hp <= 0) {
            return { valid: false, reason: 'invalid_combatants' };
        }
        if (nowMs - a.lastHitTime < COMBAT_CONSTANTS.MIN_HIT_INTERVAL_MS) {
            return { valid: false, reason: 'rate_limited' };
        }
        const bodyDist = dist3D(a.validPos, b.validPos);
        if (bodyDist > COMBAT_CONSTANTS.MAX_HIT_REACH) {
            return { valid: false, reason: 'out_of_reach', distance: Number(bodyDist.toFixed(2)) };
        }
        if (!isFacingTargetXZ(a.validPos, a.yaw, b.validPos) || !isFacingTargetXZ(b.validPos, b.yaw, a.validPos)) {
            return { valid: false, reason: 'not_facing' };
        }
        a.lastHitTime = nowMs;
        b.lastHitTime = nowMs;
        this.pendingHit = null;
        return {
            valid: true,
            clashPos: {
                x: (a.bladeTip.x + b.bladeTip.x) * 0.5,
                y: (a.bladeTip.y + b.bladeTip.y) * 0.5,
                z: (a.bladeTip.z + b.bladeTip.z) * 0.5
            }
        };
    }

    /**
     * Validates a hit claim (`attackerId` -> `targetId`).
     * Enforces rate-limiting, validated spatial reach, blade-to-blade parry/clash check,
     * 120ms mutual strike clash window, and strict damage clamping.
     */
    validateHit(attackerId, targetId, rawHit = {}, nowMs = Date.now()) {
        if (!this.roundActive) {
            return { valid: false, reason: 'round_inactive' };
        }

        const attacker = this.players.get(attackerId);
        const target = this.players.get(targetId);
        if (!attacker || !target) {
            return { valid: false, reason: 'missing_combatant' };
        }

        if (attacker.hp <= 0 || target.hp <= 0) {
            return { valid: false, reason: 'combatant_dead' };
        }

        // 1. Rate-limit check (minimum 450ms between hits per attacker)
        if (nowMs - attacker.lastHitTime < COMBAT_CONSTANTS.MIN_HIT_INTERVAL_MS) {
            return { valid: false, reason: 'rate_limited' };
        }

        // 2. Validated Spatial Reach Check (using velocity-clamped validPos & tethered bladeTip)
        const tipToTargetDist = dist3D(attacker.bladeTip, target.validPos);
        const bodyToTargetDist = dist3D(attacker.validPos, target.validPos);
        const effectiveDist = Math.min(tipToTargetDist, bodyToTargetDist);

        if (effectiveDist > COMBAT_CONSTANTS.MAX_HIT_REACH) {
            return {
                valid: false,
                reason: 'out_of_reach',
                distance: Number(effectiveDist.toFixed(2))
            };
        }

        // 3. Check Frontal Facing, Active Blade Parry, or 75ms Mutual Strike Window
        const targetRecentlySwung = (nowMs - target.lastSwingTime) <= COMBAT_CONSTANTS.MUTUAL_CLASH_WINDOW_MS;
        const targetBladeReady = target.isSwinging || target.isGuarding || targetRecentlySwung;
        const isBladeParry = targetBladeReady &&
            isFacingTargetXZ(target.validPos, target.yaw, attacker.validPos) &&
            segmentToSegmentDistance(
                attacker.bladeBase,
                attacker.bladeTip,
                target.bladeBase,
                target.bladeTip
            ) <= COMBAT_CONSTANTS.BLADE_CLASH_PROXIMITY;

        const hasRecentCounterHit = !isBladeParry &&
            this.pendingHit &&
            this.pendingHit.attackerId === targetId &&
            this.pendingHit.targetId === attackerId &&
            (nowMs - this.pendingHit.timestamp) <= COMBAT_CONSTANTS.MUTUAL_CLASH_WINDOW_MS &&
            isFacingTargetXZ(target.validPos, target.yaw, attacker.validPos) &&
            isFacingTargetXZ(attacker.validPos, attacker.yaw, target.validPos);

        if (isBladeParry || hasRecentCounterHit) {
            // If there was a counter-hit within 120ms, refund any damage from that counter-hit
            if (hasRecentCounterHit && this.pendingHit.appliedDamage) {
                attacker.hp = Math.min(COMBAT_CONSTANTS.MAX_HP, attacker.hp + this.pendingHit.appliedDamage);
            }
            this.pendingHit = null;
            attacker.lastHitTime = nowMs;
            target.lastHitTime = nowMs;

            const clashPos = {
                x: (attacker.bladeTip.x + target.bladeTip.x) * 0.5,
                y: (attacker.bladeTip.y + target.bladeTip.y) * 0.5,
                z: (attacker.bladeTip.z + target.bladeTip.z) * 0.5
            };

            return {
                valid: true,
                outcome: 'clash',
                clashPos,
                attackerHp: attacker.hp,
                targetHp: target.hp
            };
        }

        // 4. Clamp Damage strictly to [MIN_DAMAGE, MAX_SINGLE_HIT_DAMAGE]
        const rawDamageNum = Number(rawHit.damage);
        const clampedDamage = Math.min(
            COMBAT_CONSTANTS.MAX_SINGLE_HIT_DAMAGE,
            Math.max(
                COMBAT_CONSTANTS.MIN_DAMAGE,
                Number.isFinite(rawDamageNum) ? Math.round(rawDamageNum) : COMBAT_CONSTANTS.DEFAULT_DAMAGE
            )
        );

        attacker.lastHitTime = nowMs;
        target.hp = Math.max(0, target.hp - clampedDamage);

        this.pendingHit = {
            attackerId,
            targetId,
            appliedDamage: clampedDamage,
            timestamp: nowMs
        };

        const isKO = target.hp <= 0;
        if (isKO) {
            this.roundActive = false;
            const winnerSlot = attacker.slot || 0;
            this.scores[winnerSlot] = (this.scores[winnerSlot] || 0) + 1;
        }

        const hitPos = rawHit.hitPos
            ? clampPointToSphere(rawHit.hitPos, target.validPos, 2.5)
            : { ...target.validPos, y: target.validPos.y + 1.5 };

        return {
            valid: true,
            outcome: 'hit',
            attackerId,
            targetId,
            damage: clampedDamage,
            targetHp: target.hp,
            attackerHp: attacker.hp,
            hitPos,
            dir: rawHit.dir || { x: 0, y: 0, z: 1 },
            slashDir: rawHit.slashDir || rawHit.dir || { x: 0, y: 0, z: 1 },
            isHeavy: Boolean(rawHit.isHeavy || clampedDamage >= 30),
            isKO,
            scores: { ...this.scores }
        };
    }
}
