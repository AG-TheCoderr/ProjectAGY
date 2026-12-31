import { segmentToSegmentDistance } from './Contact.js';
import { ScytheFlight, RELEASE, CATCH } from './ScytheFlight.js';
import { resolveImpact } from './Impact.js';
import {
    STRIKES, ACTIVE_MS, LINK_GRACE, isReap, REAP_FAST, REAP_SLOW, strikeFeel,
    driveAllowance, getStrike, heelPull, roundKick, strikeHeight, inReach, strikeDirection
} from './Strikes.js';

const SWAP_GRACE_MS = 50;
const limb = { x: 0, y: 0, z: 0 };
const rewind = { pos: {}, bladeBase: {}, bladeTip: {} };

// The dedicated server resolves strikes from accepted movement samples.
// No client hit claims, damage, contact points or target identifiers.
export class StrikeReferee {
    constructor(match) {
        this.match = match;
    }

    reset(p) {
        p.unarmed = p.cover = p.scythe = false;
        p.orbit ??= new ScytheFlight();
        p.orbit.reset();
        p.strike = p.follow = null;
        p.sprintAt = p.driveAt = -Infinity;
        p.driveFeel = null;
        p.strikeSeq = p.strikeStart = p.strikeAge = 0;
        p.nextStrike = p.coverAt = p.followUntil = p.strikeRecovery = 0;
    }

    interrupt(p, now, delay = 105) {
        p.strike = p.follow = null;
        p.nextStrike = now + delay;
        p.coverAt = now + delay;
        p.cover = false;
    }

    observe(p, state, now) {
        const loc = state.locomotion;
        p.unarmed = state.unarmed === true && state.hasSword === false && !p.hasBow;
        p.scythe = state.scythe === true && state.hasSword === false && !p.hasBow && !p.unarmed;
        p.cover = false;
        if (loc?.isSprinting) p.sprintAt = now;
        const move = getStrike(state.tpMove);
        // A short second press can send an intermediate draw pose.
        // Preserve the link only while that grounded press is pending.
        const linkingBow = !move && state.bowHeld && p.follow === 'bow_sweep' && now <= p.followUntil;
        const bow = move?.entry === 'yumi' || linkingBow;
        const linkingReap = !move && p.scythe && getStrike(p.follow)?.entry === 'scythe' && now <= p.followUntil;
        const reap = move?.entry === 'scythe' || linkingReap;
        const validWeapon = reap ? p.scythe : bow
            ? p.hasBow && !state.hasSword && !state.unarmed && p.isGrounded && (linkingBow || !state.bowHeld)
            : p.unarmed;
        if (!validWeapon || (state.scythe && !p.scythe) || !this.match.roundActive || this.match.bind.active || p.hp <= 0 ||
            loc?.isSliding || (loc?.isDashing3D && move?.entry !== 'dash') || (p.strike && p.lastTeleportTime > p.strikeStart)) {
            p.strike = p.follow = null;
            return;
        }
        if (!move) {
            p.strike = null;
            p.cover = p.unarmed && !!state.isGuarding && p.isGrounded && now >= p.coverAt && now >= p.openUntil;
            if (p.cover) p.follow = null;
            return;
        }
        const seq = state.tpSeq, age = state.tpPhase;
        if (!Number.isSafeInteger(seq) || seq < 1 || seq > 0x7fffffff ||
            !Number.isFinite(age) || age < 0 || age > move.duration || seq < p.strikeSeq) {
            p.strike = null;
            return;
        }
        if (seq > p.strikeSeq) {
            // Consume the press even on rejection. Repeating a premature
            // packet after its cooldown cannot earn a delayed attack.
            p.strikeSeq = seq;
            p.strike = null;
            const returning = move === STRIKES.bow_sweep;
            const early = now + 32;
            if (early < p.nextStrike || (returning ? early : now) < p.nextDraw || now - p.lastHitTime < 320 ||
                now - p.lastClashTime < 320 || age > move.contact + ACTIVE_MS) return;
            // A draw may begin during the recovery, but it can't fund a
            // late sweep. A fresh opener must serve the full recovery.
            if (returning && p.follow !== move.id) return;
            if (bow && !returning && p.strikeRecovery && early < p.strikeRecovery + SWAP_GRACE_MS) return;
            // Both buttons can take the next beat, but never skip a beat,
            // switch footwork to claim a finisher or invent a dash.
            if (move.stage > 0) {
                const next = getStrike(p.follow);
                if (!next || next.entry !== move.entry || next.stage !== move.stage || now > p.followUntil + driveAllowance(p.strikeStart, p.driveAt, p.driveFeel)) return;
            } else if (reap) {
                // Takeoff must be present in accepted movement. Landing
                // during the swing is legal and cannot start another hit.
                if (early < p.strikeRecovery || (move === STRIKES.reap_dive && p.isGrounded)) return;
            } else if (move.entry === 'dash') {
                const dash = p.dashBoostUntil > 0 && now <= p.dashBoostUntil + 100;
                const blink = p.lastTeleportTime > 0 && now - p.lastTeleportTime <= 620;
                if (!dash && !blink) return;
            } else {
                const jump = move.entry === 'jump' || move.entry === 'sprintJump';
                if (jump === p.isGrounded) return;
                if ((move.entry === 'sprint' || move.entry === 'sprintJump') &&
                    now - p.sprintAt > (jump ? 900 : 320) && now - p.advanceTime > 320) return;
            }

            p.strike = move;
            if (reap) p.orbit.reset();
            const fast = isReap(move) ? REAP_FAST : 1;
            const slow = isReap(move) ? REAP_SLOW : 1;
            p.strikeStart = Math.max(p.nextStrike, now - Math.min(age / fast, 55));
            p.strikeAge = 0;
            p.nextStrike = p.strikeStart + move.link / fast;
            p.coverAt = p.nextStrike - 35;
            p.strikeRecovery = p.strikeStart + move.duration / fast - SWAP_GRACE_MS;
            if (bow) p.nextDraw = p.nextStrike;
            p.follow = move.next;
            p.followUntil = p.strikeStart + move.duration / slow + LINK_GRACE + 90;
        }
        if (p.strike !== move) {
            p.strike = null;
            return;
        }
        p.strikeAge = Math.max(p.strikeAge, age);
        if (move === STRIKES.reap_throw && !p.orbit.live && age >= RELEASE &&
            now - p.strikeStart >= RELEASE - 32 && age <= RELEASE + 140) {
            // No client projectile position, hit point or damage is trusted.
            p.orbit.launch(p.validPos, p.yaw, state.pitch, state.ikWeight);
        }
    }

    advance(a) {
        const move = a.strike;
        if (!move || !this.match.roundActive || this.match.bind.active) return null;
        const now = a.lastStateTime;
        const age = now - a.strikeStart;
        if (move === STRIKES.reap_throw) return this._flight(a, now, age);
        // Accept one late contact sample under jitter, but never leave a
        // fist live while the sender holds back the recovery pose.
        if (age > move.contact * 2 + ACTIVE_MS + driveAllowance(a.strikeStart, a.driveAt, a.driveFeel) || a.strikeAge > move.contact + ACTIVE_MS + 40) {
            a.strike = null;
            return null;
        }
        const earliest = isReap(move) ? move.contact / REAP_FAST : move.contact;
        if (age < earliest - 12 || a.strikeAge < move.contact) return null;
        let t;
        for (const other of this.match.players.values()) {
            if (other !== a) { t = other; break; }
        }
        if (!t || t.hp <= 0 || !t.historyCount || now - t.lastStateTime > 350) return null;

        // Crouch and attack can start on the same tick. The movement
        // spring reaches its full 0.4 depth during the kick's windup.
        if (move === STRIKES.sweep && (a.crouch < 0.2 || !a.isGrounded)) return null;
        const stepping = this.match.stepHeight(t, now);
        const height = stepping || 5 - Math.min(1, t.crouch / 0.4) * 1.45;
        let target = t.validPos;
        if (!inReach(move, a.validPos, a.yaw, target, height, 1.05)) {
            // The rendered opponent trails the last network pose. Allow a
            // bounded sample, without pulling someone back through a blink.
            if (stepping || now - t.lastTeleportTime < 65 || t.historyCount < 2) return null;
            this.match.samplePlayerAtTime(t, now - 65, rewind);
            target = rewind.pos;
            if (!inReach(move, a.validPos, a.yaw, target, height, 1.05)) return null;
        }

        a.strike = null;
        const dx = target.x - a.validPos.x, dz = target.z - a.validPos.z;
        const len = Math.hypot(dx, dz);
        const x = len > 0.01 ? dx / len : Math.sin(a.yaw);
        const z = len > 0.01 ? dz / len : Math.cos(a.yaw);
        // A hooking heel sweeps in from the opposite side to a roundhouse.
        // Test the actual side for both weapon catches and body reactions.
        const wide = move.form === 'hook' || (move.kick && roundKick(move.form));
        const cross = move.side * (heelPull(move.form) ? -0.63 : wide ? 0.63 : move.kick ? 0.24 : 0.405);
        const hitPos = { x: target.x - x * 0.55 + z * cross,
            y: a.validPos.y + strikeHeight(move, a.validPos.y, target.y),
            z: target.z - z * 0.55 - x * cross };
        const dir = { x, y: 0, z };
        const heavy = !!move.launch || move.damage >= 20;
        // A blade across the path of the hand, foot or bow can catch it
        // during a counter. A swing out to the side leaves the body open.
        const pose = target === t.validPos ? t : rewind;
        let caught = false;
        if (pose.bladeReady && now - t.lastStateTime <= 140 && (pose.isSwinging || pose.isGuarding)) {
            limb.x = a.validPos.x + Math.cos(a.yaw) * move.side * 0.29;
            limb.y = a.validPos.y + (move.kick ? 2.3 : 3.68);
            limb.z = a.validPos.z - Math.sin(a.yaw) * move.side * 0.29;
            caught = segmentToSegmentDistance(limb, hitPos, pose.bladeBase, pose.bladeTip) < (move.kick ? 0.24 : 0.19);
        }
        return this._contact(a, t, move, now, hitPos, target, height, dir, heavy, caught);
    }

    _flight(a, now, elapsed) {
        const f = a.orbit;
        if (!f.live) return null;
        // Pacing is bounded by both clocks. Dropping poses cannot hold
        // the blade over a player, or make the return happen early.
        if (elapsed > CATCH + 240 + driveAllowance(a.strikeStart, a.driveAt, a.driveFeel) ||
            a.strikeAge > elapsed + 95 || a.strikeAge > CATCH + 100 || f.range < .09) {
            a.strike = null;
            return null;
        }
        if (!f.advance(a.strikeAge, a.validPos, a.yaw)) return null;
        for (const t of this.match.players.values()) {
            if (t === a || t.hp <= 0 || !t.historyCount || now - t.lastStateTime > 350) continue;
            const height = this.match.stepHeight(t, now) || 5 - Math.min(1, t.crouch / .4) * 1.45;
            if (!f.touches(t.validPos, height, 1.05, f.center)) continue;
            const caught = t.bladeReady && (t.isSwinging || t.isGuarding) && now - t.lastStateTime <= 140 &&
                segmentToSegmentDistance(f.from, f.to, t.bladeBase, t.bladeTip) < .65;
            let x = f.to.x - f.from.x, z = f.to.z - f.from.z;
            const d = Math.hypot(x, z);
            if (d < .001) return null;
            const dir = { x: x / d, y: 0, z: z / d };
            return this._contact(a, t, STRIKES.reap_throw, now, { ...f.center }, t.validPos,
                height, dir, false, caught);
        }
        return null;
    }

    _contact(a, t, move, now, hitPos, target, height, dir, heavy, caught) {
        const impact = resolveImpact(t, now, hitPos, target, height, dir, move.damage, heavy, move, false, caught);
        const thrown = move === STRIKES.reap_throw;
        if (thrown) a.orbit.mark(impact.blocked);
        const { blocked, damage } = impact;
        const isHeavy = !impact.defended && (heavy || impact.critical || impact.broken);
        dir.y = isHeavy ? 0.55 : 0;
        if (isReap(move) || move === STRIKES.reap_dive) {
            // A delayed contact still owes the remaining follow-through.
            const rate = isReap(move) ? REAP_FAST : 1;
            const remaining = (move.duration - a.strikeAge) / rate;
            a.strikeRecovery = Math.max(a.strikeRecovery, now + remaining - SWAP_GRACE_MS);
            const link = blocked ? move.duration : move.link;
            a.nextStrike = Math.max(a.nextStrike, now + (link - a.strikeAge) / rate);
        }
        if (blocked) {
            a.follow = null;
            if (!isReap(move)) a.nextStrike = Math.max(a.nextStrike, a.strikeStart + move.duration);
            if (move.entry === 'yumi') a.nextDraw = a.nextStrike;
        } else {
            t.stepUntil = 0;
            this.interrupt(t, now, isHeavy ? 185 : 88);
            t.hp = Math.max(0, t.hp - damage);
        }
        const isKO = t.hp === 0;
        const profile = strikeFeel(move, impact, isKO);
        if (profile && (now - a.driveAt >= 120 || profile.hold > a.driveFeel?.hold)) {
            a.driveAt = t.driveAt = now;
            a.driveFeel = t.driveFeel = profile;
        }
        if (isKO) {
            this.match.roundActive = false;
            this.match.scores[a.slot]++;
        }
        return {
            type: 'authoritative_hit', weapon: move.entry === 'scythe' ? 'scythe' : move.entry === 'yumi' ? 'bow_bash' : 'unarmed', move: move.id, seq: a.strikeSeq,
            attackerId: a.id, targetId: t.id, blocked, damage, targetHp: t.hp, isKO, isHeavy,
            hitPos, dir, impact,
            slashDir: thrown ? { x: dir.x, y: 0, z: dir.z } : strikeDirection({}, move, a.yaw),
            scores: { ...this.match.scores }
        };
    }
}
