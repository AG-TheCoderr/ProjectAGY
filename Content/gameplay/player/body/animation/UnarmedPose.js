import { STRIKES, getStrike } from '../../../../network/Strikes.js';

function smooth(t) {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
}

function blend(v, weight, x, y, z) {
    v[0] += (x - v[0]) * weight;
    v[1] += (y - v[1]) * weight;
    v[2] += (z - v[2]) * weight;
}

// The referee supplies the beat. Windup, transfer, extension and recovery
// overlap, and each joint keeps moving across a link or an interruption.
export class UnarmedPose {
    constructor() {
        this.reset();
    }

    reset() {
        this.enabled = this.cover = this.fp = false;
        this.move = null;
        this.age = this.poseAge = this.seq = this.clock = 0;
        this.impactAge = Infinity;
        this.impact = this.bounce = this.tension = 0;
        this.contactAge = this.catchMS = 0;
        this.swingSeq = -1;
        this.weight = this.guard = this.plant = this.coil = this.hips = this.shoulders = 0;
        this.left = this.right = this.hook = this.drive = this.knee = this.sweep = this.sweepLeg = this.leg = 0;
        this.shiftX = this.shiftZ = this.drop = this.breathe = this.follow = 0;
        this.rock = this.slip = this.reach = this.heel = this.recover = this.arc = this.air = 0;
    }

    // Extrapolate between snapshots without restarting a strike or
    // running backwards on a late sample.
    sync(active, cover, id, seq, age) {
        this.enabled = active;
        this.cover = active && cover;
        const move = active && getStrike(id);
        if (!move || !Number.isFinite(age)) {
            this.move = null;
            return;
        }
        if (this.seq !== seq) {
            this.seq = seq;
            this.age = 0;
            this.impactAge = Infinity;
        }
        this.move = move;
        this.age = Math.max(this.age, Math.min(move.duration, age));
    }

    contact(seq, heavy, blocked = false) {
        if (this.seq !== seq || !this.move || this.age >= this.move.link) return;
        this.swingSeq = seq;
        if (globalThis.window?.combatJuice?.reduced) return;
        if (Number.isFinite(this.impactAge)) return;
        this.impactAge = 0;
        this.contactAge = Math.max(this.move.contact, this.age);
        this.catchMS = blocked ? 0 : heavy ? 48 : 26;
        this.impact = blocked ? 1 : heavy ? 0.7 : 0.48;
    }

    update(dt, animator, phys, speed, fp) {
        const local = animator.player?.weapons?.unarmed;
        if (local) {
            this.enabled = local.isEquipped;
            this.cover = local.cover;
            this.move = local.move;
            if (local.seq !== this.seq) this.impactAge = Infinity;
            this.seq = local.seq;
            this.age = local.age;
        }
        if (!this.enabled && !this.weight) return;
        // Remote extrapolation at the end of this function advances the
        // network clock. Keep the rendered sample for the torso and hands.
        this.poseAge = this.age;
        const m = this.move;
        const blocked = phys.isSliding || phys.isDashing3D || animator.getUp.active;
        const stance = this.enabled && !blocked ? (m || this.cover ? 1 : 1 - 0.86 * smooth((speed - 3) / 15)) : 0;
        const rate = 1 - Math.exp(-dt * 22);
        this.weight += (stance - this.weight) * rate;
        if (!stance && this.weight < 0.002) return this.reset();
        this.guard += ((this.cover ? 1 : 0) - this.guard) * rate;
        this.fp = fp;
        const grounded = phys.grounded && !blocked;
        const feet = grounded ? 1 - smooth((speed - 1) / 7) : 0;
        this.plant += ((grounded ? feet * this.weight : 0) - this.plant) * rate;
        const t = m ? this.age / m.contact : 0;
        // Keep the referee clock moving. Only the striking limb meets
        // resistance, and the authored recovery catches up before the link.
        let limbAge = this.age;
        if (m && this.catchMS && Number.isFinite(this.impactAge) && !globalThis.window?.combatJuice?.reduced) {
            const elapsed = this.impactAge * 1000;
            const lift = smooth((elapsed - this.catchMS) / 76);
            const room = Math.max(0, this.age - this.contactAge);
            limbAge -= Math.min(room, this.catchMS) * (1 - lift);
        }
        const end = m ? Math.max(0, this.age - m.contact) / (m.duration - m.contact) : 0;
        const limbEnd = m ? Math.max(0, limbAge - m.contact) / (m.duration - m.contact) : 0;
        const side = m?.side || 0;
        const jab = m === STRIKES.jab, drive = m === STRIKES.drive;
        const heavy = m === STRIKES.knee || m === STRIKES.flying_knee;
        const low = m === STRIKES.sweep, hook = m === STRIKES.hook;

        // Play the sleeve on extension, including on a miss. A late
        // snapshot must never put a windup sound after the impact.
        if (m && !blocked && t >= 0.40 && this.swingSeq !== this.seq) {
            this.swingSeq = this.seq;
            const remaining = m.contact - this.age;
            if (remaining >= 24) {
                const b = animator.skeleton.bones;
                const limb = heavy || low ? b.shinR : side > 0 ? b.farmL : b.farmR;
                globalThis.window?.audioManager?.playUnarmedSwing?.(m.id, limb, remaining);
            }
        }

        // A guarded fist rebounds sooner. Don't freeze the whole pose or
        // pull a late confirmation back out to full extension.
        this.impactAge += dt;
        const rebound = this.impact * smooth(this.impactAge / 0.065) * (1 - smooth((this.impactAge - 0.065) / 0.14));
        this.bounce += (rebound - this.bounce) * (1 - Math.exp(-dt * 48));
        // Keep the hand lined up behind the turning torso. A knee and
        // sweep need time on the supporting boot before the leg opens.
        const loadEnd = jab ? 0.26 : hook || low ? 0.47 : heavy ? 0.42 : 0.37;
        const wind = smooth(t / loadEnd) * (1 - smooth((t - loadEnd) / 0.42));
        const hip = smooth((t - 0.10) / 0.60) * (1 - smooth((end - 0.07) / 0.78));
        const chest = smooth((t - (jab ? 0.17 : 0.27)) / 0.61) * (1 - smooth((end - 0.15) / 0.83));
        const open = hook || low ? 0.36 : jab ? 0.37 : 0.46;
        const snap = smooth((t - open) / (0.94 - open));
        const retract = smooth((limbEnd - (jab ? 0.055 : 0.13)) / (jab ? 0.59 : 0.68));
        const hit = snap * (1 - retract) * (1 - 0.31 * this.bounce);
        const power = hook ? 1.38 : low ? 1.16 : heavy ? 0.72 : jab ? 0.61 : 1.13;
        const fast = 1 - Math.exp(-dt * 78);
        const trunk = 1 - Math.exp(-dt * 38);
        const returnRate = 1 - Math.exp(-dt * 18);
        this.coil += (side * wind * power - this.coil) * trunk;
        this.hips += (-side * power * hip - this.hips) * trunk;
        this.shoulders += (-side * power * chest - this.shoulders) * trunk;
        this.follow += (chest - this.follow) * trunk;
        this.reach += ((hip * (heavy ? 0.76 : low ? 0.28 : 1) - wind * 0.46) - this.reach) * trunk;
        this.left += ((side > 0 ? hit : 0) - this.left) * (side > 0 ? fast : returnRate);
        this.right += ((side < 0 && !heavy && !low ? hit : 0) - this.right) * (side < 0 ? fast : returnRate);
        this.hook += ((hook ? hit : 0) - this.hook) * (hook ? fast : returnRate);
        this.drive += ((drive ? chest : 0) - this.drive) * trunk;
        this.knee += ((heavy ? hit : 0) - this.knee) * fast;
        this.sweep += ((low ? hit : 0) - this.sweep) * fast;
        this.air += ((m === STRIKES.flying_knee ? chest : 0) - this.air) * trunk;
        const release = smooth((t - 0.03) / 0.52) * (1 - smooth((end - 0.36) / 0.54));
        this.leg += ((heavy || low ? release : 0) - this.leg) * fast;
        this.sweepLeg += ((low ? release : 0) - this.sweepLeg) * fast;
        // A round strike cuts across the centre line. Lead the closing
        // phase slightly so the wrist or ankle crosses at contact.
        const sweepAcross = 1 - 2 * smooth(((m ? limbAge / m.contact : 0) - 0.58) / 0.77);
        this.arc += ((hook || low ? sweepAcross * hit : 0) - this.arc) * fast;
        const unwind = side * power * smooth(end / 0.55) * (1 - smooth((end - 0.55) / 0.45));
        this.recover += (unwind - this.recover) * returnRate;
        this.tension = Math.max(chest, this.tension * Math.exp(-dt * 2.9));

        // Alternate pressure between the feet. The hands and head lag
        // behind that transfer, with less movement in cover and first person.
        const reduced = globalThis.window?.combatJuice?.reduced;
        this.clock += dt * (4.6 + this.tension * 1.65);
        const beat = this.clock + (local ? 0 : 2.1);
        const quiet = (reduced ? 0.16 : fp ? 0.24 : 1) * (1 - 0.58 * this.guard) *
            (1 - 0.82 * this.follow) * this.plant;
        this.rock = quiet * (0.68 * Math.sin(beat) + 0.32 * Math.sin(beat * 0.46));
        this.slip = quiet * Math.sin(beat * 0.51 - 0.58);
        this.breathe = quiet * Math.sin(beat - 0.84);
        this.heel = this.plant * (1 - this.leg) * Math.max(0, 0.58 * this.hips + 0.22 * this.follow);

        const w = this.weight * (fp ? 0.32 : 1);
        this.shiftX = (0.40 * this.leg + 0.13 * this.rock - 0.12 * this.hips - 0.13 * this.coil) * w;
        this.shiftZ = (0.36 * this.reach + 0.11 * this.drive + 0.29 * this.knee + 0.12 * this.rock -
            0.11 * this.bounce - 0.09 * Math.abs(this.recover)) * w;
        const compression = 0.24 + 0.065 * this.rock + 0.07 * this.tension + 0.12 * this.guard;
        this.drop = grounded ? Math.max(0, compression * this.plant +
            (0.22 * Math.abs(this.coil) + 0.12 * this.right - 0.35 * this.knee + 0.17 * this.sweep) * w) : 0;
        if (!local && m) {
            this.age += dt * 1000;
            if (this.age > m.duration) this.move = null;
        }
    }

    apply(name, v) {
        const w = this.weight, guard = this.guard;
        const l = this.left, r = this.right, k = this.knee, low = this.sweep;
        const load = this.coil, hook = this.hook, roll = this.recover;
        const view = this.fp ? 0.55 : 1;
        switch (name) {
            case 'pelvis':
                v[1] += (-0.18 + 0.41 * this.hips + 0.26 * load + 0.12 * roll - 0.055 * this.rock) * w * view;
                v[2] += (0.08 * this.hips - 0.12 * k + 0.04 * this.rock) * w;
                break;
            case 'spine':
                v[0] += (0.17 + 0.047 * this.breathe + 0.19 * r + 0.12 * this.drive + 0.095 * l +
                    0.17 * Math.abs(load) - 0.23 * k - 0.44 * low + 0.10 * guard - 0.09 * this.bounce) * w * view;
                v[1] += (-0.14 + 0.51 * this.shoulders + 0.33 * load + 0.09 * roll - 0.06 * this.breathe) * w * view;
                v[2] += (0.17 * this.shoulders - 0.27 * this.leg + 0.21 * load + 0.105 * this.slip + 0.09 * roll) * w * view;
                break;
            case 'head':
                v[0] += (0.025 + guard * 0.10 - 0.21 * r - 0.11 * l + 0.24 * k - 0.08 * Math.abs(load)) * w * view;
                v[1] += (0.28 - 0.64 * this.shoulders - 0.47 * load - 0.13 * roll + 0.055 * this.rock) * w * view;
                v[2] -= (0.105 * this.shoulders + 0.08 * this.slip + 0.10 * load) * w * view;
                break;
            case 'uarmL':
            case 'uarmR': {
                const left = name === 'uarmL', s = left ? 1 : -1;
                const reach = left ? l : r, pull = left ? r : l;
                const arc = left ? hook : 0;
                const counter = left ? low - 0.31 * k : k + low * 0.44;
                const high = (left ? 0.91 : 0.74) + 0.40 * guard + s * 0.14 * this.breathe +
                    0.11 * this.tension + (this.fp ? (left ? 0.15 : 0.28) * (1 - reach) : 0);
                blend(v, w,
                    -high - reach * 0.82 + 0.38 * pull + 1.48 * counter + 0.51 * s * load +
                        0.15 * s * roll + 0.26 * this.bounce * reach,
                    s * (-0.34 - 0.12 * guard - 0.32 * arc + 0.25 * reach + 0.08 * this.slip),
                    s * (0.21 - 0.31 * guard + 0.22 * reach + 0.62 * arc + 0.30 * pull +
                        0.79 * counter + 0.13 * Math.abs(load) + (this.fp ? 0.16 - 0.45 * reach : 0)));
                break;
            }
            case 'farmL':
            case 'farmR': {
                const left = name === 'farmL', reach = left ? l : r;
                const bend = (this.fp ? 1.66 : left ? 1.86 : 2.23) + 0.13 * this.rock -
                    (left ? low + 0.43 * k : k + low * 0.5) * 1.38;
                v[0] += (-bend + (bend - 0.15) * reach - (left ? hook * 1.11 : 0) - v[0]) * w;
                break;
            }
            case 'thighR':
                v[0] -= this.plant * 0.23;
                v[2] -= this.plant * 0.14;
                blend(v, this.leg * w, -0.92 - 1.15 * k - 0.42 * low, -0.26, -0.42 + 0.23 * low);
                break;
            case 'shinR':
                v[0] += this.plant * 0.74;
                v[0] += (1.42 + 0.88 * k - 1.18 * low - v[0]) * this.leg * w;
                break;
            case 'footR':
                v[0] += (0.31 + 0.28 * k - v[0]) * this.leg * w;
                break;
            case 'thighL':
                v[0] -= 0.69 * this.plant;
                v[2] += 0.16 * this.plant;
                v[0] += 0.47 * this.air;
                break;
            case 'shinL':
                v[0] += 0.83 * this.plant + 1.01 * this.air;
                break;
        }
    }
}
