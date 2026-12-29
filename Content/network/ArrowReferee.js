import {
    HOLD_MS,
    RECOVERY_MS,
    GRAVITY,
    arrowDamage,
    arrowSpeed,
    capsuleFraction,
    drawPower,
    flightPoint,
    validArrow
} from './Archery.js';

const start = { x: 0, y: 0, z: 0 };
const end = { x: 0, y: 0, z: 0 };
const feet = { x: 0, y: 0, z: 0 };
const STEP = 1 / 60;

// The referee owns flight, damage and parry timing. The shooter can shorten a
// flight at a scenery collision but cannot submit a target, a hit or damage.
export class ArrowReferee {
    constructor(match) {
        this.match = match;
        this.flights = [];
    }

    observe(p, state, now) {
        p.hasBow = !!state.hasBow;
        if (p.follow === 'bow_sweep' && p.drawStart != null && now - p.drawStart > HOLD_MS + 55) p.follow = null;
        if (p.hasBow && state.bowHeld && this.match.roundActive && !this.match.bind.active) {
            if (p.drawStart == null) p.drawStart = Math.max(now, p.nextDraw ?? 0);
        } else {
            p.drawStart = null;
        }
        const guard = !p.hasBow && state.hasSword !== false && !!state.isGuarding;
        if (guard && !p.isGuarding && now >= (p.nextParry ?? 0)) {
            p.parryStarted = now;
            p.parryUntil = now + 185;
            p.nextParry = now + 430;
        }
        p.crouch = Math.max(0, Math.min(1, Number(state.locomotion?.crouch) || 0));
    }

    fire(id, targetId, shot, now = Date.now()) {
        const match = this.match,
            a = match.players.get(id),
            t = match.players.get(targetId);
        if (
            !match.roundActive ||
            match.bind.active ||
            !a ||
            !t ||
            a === t ||
            !a.hasBow || now < a.strikeRecovery ||
            a.hp <= 0 ||
            t.hp <= 0 ||
            a.drawStart == null ||
            !validArrow(shot) ||
            now - a.lastStateTime > 500 ||
            now - a.lastClashTime < 320 ||
            now - a.lastHitTime < 320 ||
            now - a.drawStart < HOLD_MS - 55 ||
            shot.seq <= (a.lastArrowSeq ?? 0)
        )
            return null;
        const p = shot.origin,
            d = shot.dir;
        const dx = p.x - a.validPos.x,
            dy = p.y - a.validPos.y,
            dz = p.z - a.validPos.z;
        if (Math.hypot(dx, dz) > 2.8 || dy < 0.6 || dy > 6.3) return null;
        const power = Math.min(shot.power, drawPower(now - a.drawStart + 55));
        const packet = {
            type: 'arrow_fired',
            attackerId: id,
            seq: shot.seq,
            power,
            duration: shot.duration,
            origin: { x: p.x, y: p.y, z: p.z },
            dir: { x: d.x, y: d.y, z: d.z }
        };
        a.lastArrowSeq = shot.seq;
        a.follow = null;
        a.drawStart = null;
        a.nextDraw = now + RECOVERY_MS;
        this.flights.push({ packet, a, t, time: now, age: 0, prev: { ...t.validPos } });
        return packet;
    }

    // Sweep relative to the defender's movement between validated samples.
    // Never sweep an opponent across the entire path of a teleport.
    advance(target, now = target.lastStateTime) {
        const flights = this.flights;
        for (let i = flights.length - 1; i >= 0; i--) {
            const f = flights[i];
            if (!this.match.roundActive || f.t.hp <= 0 || f.a.hp <= 0 || now - f.time > 2700) {
                flights.splice(i, 1);
                continue;
            }
            if (f.t !== target) continue;
            const pkt = f.packet,
                p = target.validPos,
                prev = f.prev;
            const elapsed = (now - f.time) / 1000;
            const until = Math.min(elapsed, pkt.duration);
            if (until <= f.age) continue;
            const from = f.age;
            const snap = target.lastTeleportTime > f.time + from * 1000;
            const vx = snap ? 0 : (p.x - prev.x) / (elapsed - from);
            const vy = snap ? 0 : (p.y - prev.y) / (elapsed - from);
            const vz = snap ? 0 : (p.z - prev.z) / (elapsed - from);
            const speed = arrowSpeed(pkt.power);
            const stepHeight = this.match.stepHeight(target, now);
            while (f.age < until) {
                const next = Math.min(until, f.age + STEP);
                flightPoint(start, pkt.origin, pkt.dir, speed, f.age);
                flightPoint(end, pkt.origin, pkt.dir, speed, next);
                feet.x = p.x - vx * (elapsed - f.age);
                feet.y = p.y - vy * (elapsed - f.age);
                feet.z = p.z - vz * (elapsed - f.age);
                end.x -= vx * (next - f.age);
                end.y -= vy * (next - f.age);
                end.z -= vz * (next - f.age);
                const height = stepHeight && f.time + f.age * 1000 >= target.stepAt ? stepHeight : 5 - target.crouch * 1.45;
                const fraction = capsuleFraction(start, end, feet, height);
                if (fraction !== Infinity) {
                    flights.splice(i, 1);
                    return this.contact(f, f.age + fraction * (next - f.age));
                }
                f.age = next;
            }
            prev.x = p.x;
            prev.y = p.y;
            prev.z = p.z;
            if (until >= pkt.duration) flights.splice(i, 1);
        }
        return null;
    }

    contact(f, age) {
        const { packet, a, t } = f;
        const { origin, dir, power, seq } = packet;
        const speed = arrowSpeed(power);
        const hitPos = flightPoint({}, origin, dir, speed, age);
        const at = f.time + age * 1000;
        const facing = -(Math.sin(t.yaw) * dir.x + Math.cos(t.yaw) * dir.z);
        // Allow one snapshot of jitter on guard onset, never a retroactive
        // block after a tab stalled for a significant part of the flight.
        const guard = t.isGuarding && at >= t.parryStarted - 32 && at <= t.parryUntil;
        if (!t.hasBow && facing > 0.36 && (t.isSwinging || guard)) {
            return { type: 'arrow_parry', attackerId: a.id, targetId: t.id, hitPos, dir, seq };
        }
        const damage = arrowDamage(power);
        t.hp = Math.max(0, t.hp - damage);
        t.stepUntil = 0;
        this.match.strikes.interrupt(t, f.time + age * 1000);
        const isKO = t.hp === 0;
        if (isKO) {
            this.match.roundActive = false;
            this.match.scores[a.slot]++;
        }
        const y = dir.y - (GRAVITY * age) / speed;
        const len = Math.hypot(dir.x, y, dir.z) || 1;
        return {
            type: 'authoritative_hit',
            weapon: 'bow',
            seq,
            attackerId: a.id,
            targetId: t.id,
            hitPos,
            dir: { x: dir.x / len, y: y / len, z: dir.z / len },
            targetHp: t.hp,
            isHeavy: power >= 0.82,
            damage,
            isKO,
            scores: { ...this.match.scores }
        };
    }
}
