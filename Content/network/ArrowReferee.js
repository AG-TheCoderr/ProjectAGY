import { segmentToSegmentDistance } from './Contact.js';
import { resolveImpact } from './Impact.js';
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
const edgeStart = { x: 0, y: 0, z: 0 }, edgeEnd = { x: 0, y: 0, z: 0 };
const touch = { x: 0, y: 0, z: 0 };

// Shift the relative flight segment into the most recent validated blade's
// frame. Stop at the surface of the body, so a sword behind it can't parry.
function interception(t, packet, at, fraction) {
    if (!t.bladeReady || Math.abs(t.lastStateTime - at) > 140) return false;
    const p = t.validPos;
    const u = Math.min(1, fraction);
    edgeStart.x = start.x + p.x - feet.x;
    edgeStart.y = start.y + p.y - feet.y;
    edgeStart.z = start.z + p.z - feet.z;
    edgeEnd.x = edgeStart.x + u * (end.x - start.x);
    edgeEnd.y = edgeStart.y + u * (end.y - start.y);
    edgeEnd.z = edgeStart.z + u * (end.z - start.z);
    const { dir } = packet;
    const front = Math.sin(t.yaw) * dir.x + Math.cos(t.yaw) * dir.z < -0.36;
    const guard = t.isGuarding && at >= t.parryStarted - 32 && at <= t.parryUntil;
    const tolerance = front && (t.isSwinging || guard) ? 0.26 : 0.095;
    return segmentToSegmentDistance(edgeStart, edgeEnd, t.bladeBase, t.bladeTip, touch) <= tolerance;
}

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
        if (guard && now >= p.openUntil && !p.isGuarding && now >= (p.nextParry ?? 0)) {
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
                const height = stepHeight && f.time + f.age * 1000 >= target.stepAt ? stepHeight : 5 - Math.min(1, target.crouch / 0.4) * 1.45;
                const fraction = capsuleFraction(start, end, feet, height);
                if (interception(target, pkt, f.time + next * 1000, fraction)) {
                    flights.splice(i, 1);
                    const hitPos = { x: touch.x + feet.x - p.x, y: touch.y + feet.y - p.y, z: touch.z + feet.z - p.z };
                    return { type: 'arrow_parry', attackerId: f.a.id, targetId: target.id, hitPos, dir: pkt.dir, seq: pkt.seq };
                }
                if (fraction !== Infinity) {
                    flights.splice(i, 1);
                    const remainder = (1 - fraction) * (next - f.age);
                    feet.x += vx * fraction * (next - f.age);
                    feet.y += vy * fraction * (next - f.age);
                    feet.z += vz * fraction * (next - f.age);
                    return this.contact(f, next - remainder, feet, height);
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

    contact(f, age, target = f.t.validPos, height = 5) {
        const { packet, a, t } = f;
        const { origin, dir, power, seq } = packet;
        const speed = arrowSpeed(power);
        const hitPos = flightPoint({}, origin, dir, speed, age);
        const at = f.time + age * 1000;
        const y = dir.y - (GRAVITY * age) / speed;
        const len = Math.hypot(dir.x, y, dir.z) || 1;
        const direction = { x: dir.x / len, y: y / len, z: dir.z / len };
        const impact = resolveImpact(t, at, hitPos, target, height, direction, arrowDamage(power), power >= 0.82, null, true);
        const damage = impact.damage;
        t.hp = Math.max(0, t.hp - damage);
        t.stepUntil = 0;
        this.match.strikes.interrupt(t, f.time + age * 1000);
        const isKO = t.hp === 0;
        if (isKO) {
            this.match.roundActive = false;
            this.match.scores[a.slot]++;
        }
        return {
            type: 'authoritative_hit',
            weapon: 'bow',
            seq,
            attackerId: a.id,
            targetId: t.id,
            hitPos,
            dir: direction, impact,
            targetHp: t.hp,
            isHeavy: !impact.defended && (power >= 0.82 || impact.critical || impact.broken),
            damage,
            isKO,
            scores: { ...this.match.scores }
        };
    }
}
