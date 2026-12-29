import { STRIKES, ACTIVE_MS, LINK_GRACE, DRIVE_MS, driveAllowance, getStrike, strikeHeight, inReach, strikeDirection } from './Strikes.js';

const SWAP_GRACE_MS = 50;
const rewind = { pos: {}, bladeBase: {}, bladeTip: {} };

// The dedicated server resolves strikes from accepted movement samples.
// No client hit claims, damage, contact points or target identifiers.
export class StrikeReferee {
    constructor(match) {
        this.match = match;
    }

    reset(p) {
        p.unarmed = p.cover = false;
        p.strike = p.follow = null;
        p.sprintAt = p.driveAt = -Infinity;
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
        p.cover = false;
        if (loc?.isSprinting) p.sprintAt = now;
        const move = getStrike(state.tpMove);
        // A short second press can send an intermediate draw pose.
        // Preserve the link only while that grounded press is pending.
        const linkingBow = !move && state.bowHeld && p.follow === 'bow_sweep' && now <= p.followUntil;
        const bow = move?.entry === 'yumi' || linkingBow;
        const validWeapon = bow
            ? p.hasBow && !state.hasSword && !state.unarmed && p.isGrounded && (linkingBow || !state.bowHeld)
            : p.unarmed;
        if (!validWeapon || !this.match.roundActive || this.match.bind.active || p.hp <= 0 ||
            loc?.isSliding || (loc?.isDashing3D && move?.entry !== 'dash') || (p.strike && p.lastTeleportTime > p.strikeStart)) {
            p.strike = p.follow = null;
            return;
        }
        if (!move) {
            p.strike = null;
            p.cover = p.unarmed && !!state.isGuarding && p.isGrounded && now >= p.coverAt;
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
                if (!next || next.entry !== move.entry || next.stage !== move.stage || now > p.followUntil + driveAllowance(p.strikeStart, p.driveAt)) return;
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
            p.strikeStart = Math.max(p.nextStrike, now - Math.min(age, 55));
            p.strikeAge = 0;
            p.nextStrike = p.strikeStart + move.link;
            p.coverAt = p.strikeStart + move.link - 35;
            p.strikeRecovery = p.strikeStart + move.duration - SWAP_GRACE_MS;
            if (bow) p.nextDraw = p.nextStrike;
            p.follow = move.next;
            p.followUntil = p.strikeStart + move.duration + LINK_GRACE + 90;
        }
        if (p.strike !== move) {
            p.strike = null;
            return;
        }
        p.strikeAge = Math.max(p.strikeAge, age);
    }

    advance(a) {
        const move = a.strike;
        if (!move || !this.match.roundActive || this.match.bind.active) return null;
        const now = a.lastStateTime;
        const age = now - a.strikeStart;
        // Accept one late contact sample under jitter, but never leave a
        // fist live while the sender holds back the recovery pose.
        if (age > move.contact * 2 + ACTIVE_MS + driveAllowance(a.strikeStart, a.driveAt) || a.strikeAge > move.contact + ACTIVE_MS + 40) {
            a.strike = null;
            return null;
        }
        if (age < move.contact - 12 || a.strikeAge < move.contact) return null;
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
        const frontal = x * Math.sin(t.yaw) + z * Math.cos(t.yaw) < -0.38;
        const blocked = frontal && (t.isGuarding || (t.cover && (move !== STRIKES.sweep || t.crouch >= 0.2)));
        const isHeavy = !!move.launch || move.damage >= 20;
        const damage = blocked ? 0 : move.damage;
        if (blocked) {
            a.follow = null;
            a.nextStrike = Math.max(a.nextStrike, a.strikeStart + move.duration);
            if (move.entry === 'yumi') a.nextDraw = a.nextStrike;
        } else {
            if (move.launch && now - a.driveAt >= DRIVE_MS) a.driveAt = t.driveAt = now;
            t.stepUntil = 0;
            this.interrupt(t, now, isHeavy ? 185 : 88);
            t.hp = Math.max(0, t.hp - damage);
        }
        const isKO = t.hp === 0;
        if (isKO) {
            this.match.roundActive = false;
            this.match.scores[a.slot]++;
        }
        return {
            type: 'authoritative_hit', weapon: move.entry === 'yumi' ? 'bow_bash' : 'unarmed', move: move.id, seq: a.strikeSeq,
            attackerId: a.id, targetId: t.id, blocked, damage, targetHp: t.hp, isKO, isHeavy,
            hitPos: { x: target.x - x * 0.6, y: a.validPos.y + strikeHeight(move, a.validPos.y, target.y), z: target.z - z * 0.6 },
            dir: { x, y: isHeavy ? 0.55 : 0, z },
            slashDir: strikeDirection({}, move, a.yaw),
            scores: { ...this.match.scores }
        };
    }
}
