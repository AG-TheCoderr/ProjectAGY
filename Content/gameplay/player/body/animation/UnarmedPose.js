import { UnarmedBlend } from './UnarmedBlend.js';
import { STRIKES, getStrike, strikeHeight, heelPull, roundKick } from '../../../../network/Strikes.js';

function smooth(t) {
    t = Math.max(0, Math.min(1, t));
    return t * t * (3 - 2 * t);
}

// Normalised load and launch times, velocity at contact, and how far
// the striking side can follow through in character space. Shared by
// both rigs. All durations and hit windows still come from Strikes.
const jabBeat   = { load: 0.34, open: 0.35, slope: 1.67, carry: 0.27 };
const crossBeat = { load: 0.42, open: 0.38, slope: 1.48, carry: 0.42 };
const arcBeat   = { load: 0.46, open: 0.30, slope: 1.24, carry: 0.20 };
const dropBeat  = { load: 0.42, open: 0.38, slope: 1.48, carry: 0.42 };
const chargeBeat = { load: 0.39, open: 0.43, slope: 1.30, carry: 0.55 };
const vaultBeat  = { load: 0.51, open: 0.59, slope: 1.19, carry: 0.49 };
const heelBeat   = { load: 0.40, open: 0.44, slope: 1.34, carry: 0.36 };
const kneeBeat  = { load: 0.42, open: 0.35, slope: 1.58, carry: 0.46 };
const kickBeat  = { load: 0.42, open: 0.28, slope: 1.56, carry: 0.27 };

function blend(v, weight, x, y, z) {
    v[0] += (x - v[0]) * weight;
    v[1] += (y - v[1]) * weight;
    v[2] += (z - v[2]) * weight;
}

// Each side retains its outgoing path during the next windup. A linked
// strike can start from the other foot before this one reaches the ground.
class Limb {
    constructor() { this.reset(); }

    reset() {
        this.move = null;
        this.hand = this.boot = this.lift = this.tuck = this.arc = this.rise = 0;
        this.aim = this.shorten = this.dive = 0;
        this.releaseTime = this.startHand = this.startBoot = this.startLift = 0;
        this.active = false;
    }

    // Re-engage ground IK only once the knee has folded far enough.
    // Across a high kick the shortest path back to a pinned foot can
    // otherwise flip between the two sides of a half turn.
    get pin() {
        const free = Math.min(1, Math.max(this.lift, this.tuck) / 0.86);
        return (1 - free) * (1 - free * free);
    }

    update(m, snap, chamber, crossing, rise, air, pose, fast, settle, dt) {
        this.tuck += (air - this.tuck) * (air > this.tuck || !air ? fast : settle);
        if (m) {
            this.active = true;
            this.move = m;
            this.hand += ((m.kick ? 0 : snap) - this.hand) * fast;
            this.boot += ((m.kick ? snap : 0) - this.boot) * fast;
            this.lift += ((m.kick ? chamber : 0) - this.lift) * fast;
            this.arc = crossing;
            this.rise = rise;
            this.aim = pose.aim;
            this.shorten = pose.shorten - pose.travel;
            this.dive = pose.dive;
        } else if (this.move) {
            // Keep a released limb on its own path while the other side
            // winds up. On a cancel fold the shin first, then lower the knee.
            if (this.active) {
                this.active = false;
                this.releaseTime = 0;
                this.startHand = this.hand;
                this.startBoot = this.boot;
                this.startLift = this.lift;
            }
            this.releaseTime += dt;
            const t = this.releaseTime;
            this.hand = this.startHand * (1 - smooth(t / 0.148));
            this.boot = this.startBoot * (1 - smooth(t / 0.146));
            this.lift = this.startLift * (1 - smooth((t - 0.035) / 0.18));
            if (!this.lift && !this.hand && !this.boot) this.move = null;
        }
    }
}

// The referee supplies the beat. Windup, transfer, extension and recovery
// overlap, and each joint keeps moving across a link or an interruption.
export class UnarmedPose {
    constructor() {
        this.blend = new UnarmedBlend();
        this.lead = new Limb();
        this.rear = new Limb();
        this.reset();
    }

    reset() {
        this.enabled = this.cover = this.fp = false;
        this.move = null;
        this.age = this.poseAge = this.seq = this.clock = 0;
        this.impactAge = Infinity;
        this.impact = this.bounce = this.tension = 0;
        this.contactAge = this.catchMS = this.correction = 0;
        this.swingSeq = -1;
        this.weight = this.guard = this.plant = this.coil = this.hips = this.shoulders = 0;
        this.left = this.right = this.hook = this.drive = this.knee = this.sweep = this.leg = 0;
        this.blend.reset();
        this.lead.reset();
        this.rear.reset();
        this.aimSeq = -1;
        this.aim = this.shorten = this.dive = this.travel = this.bank = 0;
        this.support = this.pivot = this.recline = this.lift = this.plunge = this.surge = 0;
        this.straight = this.linePitch = this.pump = this.riposte = 0;
        this.loadStep = this.pushOff = this.checkStep = this.weave = 0;
        this.pullL = this.pullR = this.spin = this.vault = 0;
        this.drawBack = this.rush = this.leap = this.fly = this.turnOver = 0;
        this.shiftX = this.shiftZ = this.drop = this.breathe = this.follow = 0;
        this.counterL = this.counterR = 0;
        this.rock = this.slip = this.reach = this.heel = this.recover = this.air = 0;
    }

    // Extrapolate between snapshots without restarting a strike or
    // running backwards on a late sample.
    sync(active, cover, id, seq, age) {
        this.enabled = active;
        this.cover = active && cover;
        const move = active && getStrike(id);
        if (!move || !Number.isFinite(age)) {
            this.move = null;
            this.correction = 0;
            return;
        }
        if (this.seq !== seq) {
            this.seq = seq;
            this.age = this.correction = 0;
            this.impactAge = Infinity;
        }
        // If a snapshot skips a substantial part of the windup, soften
        // the jump in the visible pose only. Do not replay the missing
        // frames, move the hit window or slow an on-time follow-up.
        const next = Math.min(move.duration, age);
        if (next - this.age > 64) this.correction = 1;
        this.move = move;
        this.age = Math.max(this.age, next);
    }

    contact(seq, heavy, blocked = false) {
        if (this.seq !== seq || !this.move || this.age >= this.move.link) return;
        this.swingSeq = seq;
        if (globalThis.window?.combatJuice?.reduced) return;
        if (Number.isFinite(this.impactAge)) return;
        this.impactAge = 0;
        this.contactAge = Math.max(this.move.contact, this.age);
        // The shared clock already holds the pose on a confirmed strike.
        this.catchMS = blocked || globalThis.window?.combatJuice?.startDriveImpact ? 0 : heavy ? 36 : 18;
        this.impact = blocked ? 1 : heavy ? 0.7 : 0.48;
    }

    // Only the windup may adjust the line. Stop tracking before extension
    // so a sidestep remains a real escape. Never change root yaw or range.
    measure(m, animator, phys, local, t, dt) {
        if (this.aimSeq !== this.seq) {
            this.aimSeq = this.seq;
            this.aim = this.shorten = this.dive = 0;
        }
        const actor = animator.player;
        const origin = actor?.worldPos || phys.position;
        const target = local ? local.assist?.plant(this.seq) || local.target :
            actor?.networkManager?.engine?.player?.body?.physics?.position;
        if (!target || !origin) return;
        const rate = 1 - Math.exp(-dt * 35);
        if (t < 0.72) {
            const dx = target.x - origin.x, dz = target.z - origin.z;
            const gap = Math.hypot(dx, dz);
            const sin = Math.sin(phys.yaw), cos = Math.cos(phys.yaw);
            if (gap < 6.5 && dx * sin + dz * cos > 0.50 * gap) {
                const x = Math.max(-0.66, Math.min(0.66, (dx * cos - dz * sin) * 0.72));
                // The running step already consumes the distance to the
                // target. Fold the elbow only if they step inside the line.
                const close = Math.min(0.74, Math.max(0, m.reach + (m.launch ? -0.10 : 0.52) - gap));
                this.aim += (x - this.aim) * rate;
                this.shorten += (close - this.shorten) * rate;
            }
        }
        // Carry the descending hand with the jump, even after the line locks.
        this.dive += (m.height - strikeHeight(m, origin.y, target.y) - this.dive) * (1 - Math.exp(-dt * 64));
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
        const blocked = phys.isSliding || (phys.isDashing3D && m?.entry !== 'dash') || animator.getUp.active;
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
        const form = m?.form;
        const entry = m?.entry;
        const jab = form === 'straight' && m.turn < 0.80;
        const kick = !!m?.kick, knee = form === 'knee', low = m === STRIKES.sweep;
        const hook = form === 'hook' || form === 'backfist' || form === 'shovel';
        const round = roundKick(form);
        const vault = form === 'tornado' || form === 'butterfly';
        const spin = form === 'spin_heel' || vault;
        const rise = form === 'uppercut' || form === 'shovel';
        const over = form === 'overhand' || form === 'hammer' || form === 'heel';
        const run = entry === 'sprint' || entry === 'sprintJump';
        const dash = entry === 'dash';
        const drive = run || dash;
        if (m) this.measure(m, animator, phys, local, t, dt);

        // Play the sleeve on extension, including on a miss. A late
        // snapshot must never put a windup sound after the impact.
        if (m && !blocked && t >= 0.40 && this.swingSeq !== this.seq) {
            this.swingSeq = this.seq;
            const remaining = m.contact - this.age;
            if (remaining >= 24) {
                const b = animator.skeleton.bones;
                const limb = kick ? (side > 0 ? b.shinL : b.shinR) : side > 0 ? b.farmL : b.farmR;
                globalThis.window?.audioManager?.playUnarmedSwing?.(m.id, limb, remaining);
            }
        }

        // A guarded fist rebounds sooner. Don't freeze the whole pose or
        // pull a late confirmation back out to full extension.
        this.impactAge += dt;
        const rebound = this.impact * smooth(this.impactAge / 0.065) * (1 - smooth((this.impactAge - 0.065) / 0.14));
        this.bounce += (rebound - this.bounce) * (1 - Math.exp(-dt * 48));
        // Load over the supporting foot, drive the hip first, then let the
        // chest and striking limb catch up. Only the pose clock is shaped.
        const finish = m?.stage === 4;
        const airborne = (entry === 'jump' || entry === 'sprintJump') && m.stage === 0;
        const arc = hook || round;
        const charging = !!m?.launch;
        const longJump = m === STRIKES.leap_cross;
        const flyingSide = m === STRIKES.flying_side;
        const tempo = charging ? (kick ? heelBeat : longJump ? vaultBeat : chargeBeat) : jab ? jabBeat : arc ? arcBeat : knee ? kneeBeat :
            kick ? kickBeat : over ? dropBeat : crossBeat;
        const delay = (finish ? 0.055 : 0) + (airborne ? 0.045 : dash ? -0.055 : run ? -0.027 : 0);
        const loadEnd = tempo.load + delay;
        const wind = smooth(t / loadEnd) * (1 - smooth((t - loadEnd) / 0.44));
        const hip = smooth((t - (longJump ? 0.34 : 0.10) - delay) / (longJump ? 0.44 : 0.61)) * (1 - smooth((end - 0.07) / 0.78));
        const chest = smooth((t - (longJump ? 0.48 : jab ? 0.20 : 0.29) - delay) / (longJump ? 0.45 : 0.67)) * (1 - smooth((end - 0.15) / 0.83));

        // A cubic Hermite curve starts at rest and reaches contact
        // with speed left for the joint springs to absorb.
        const open = tempo.open + delay;
        const x = Math.max(0, Math.min(1, (t - open) / (1 - open)));
        const slope = tempo.slope + (finish ? 0.17 : drive ? 0.09 : 0);
        // Drive a straight through the contact frame. On round kicks,
        // extend the shin early enough to sweep across the target.
        let snap;
        if (knee) snap = smooth((t - 0.33) / 0.60);
        else if (spin) snap = smooth((t - 0.54) / 0.41);
        else if (kick && form !== 'snap') snap = smooth((t - 0.37) / 0.55);
        else snap = x * x * (3 - 2 * x + slope * (x - 1));

        // Get a jab back to guard quickly. Carry a heavier swing through
        // the target and fold the ankle before the supporting leg unloads.
        const after = m ? limbAge - m.contact : 0;
        const returnMS = m ? m.link - m.contact : 0;
        const retract = kick ? smooth((after - (knee ? 18 : finish ? 48 : 39)) / (returnMS * (round ? 0.73 : 0.68))) :
            smooth((limbEnd - (jab ? 0.035 : finish ? 0.16 : 0.10)) / (jab ? 0.51 : arc ? 0.69 : 0.63));
        const hit = snap * (1 - retract) * (1 - 0.31 * this.bounce);
        const power = m?.turn || 0;
        const fast = 1 - Math.exp(-dt * (96 - 83 * this.correction));
        const trunk = 1 - Math.exp(-dt * (38 - 22 * this.correction));
        this.correction = Math.max(0, this.correction - dt / 0.095);
        const returnRate = 1 - Math.exp(-dt * 18);
        const delivery = drive ? (m.stage === 0 ? 1 : 0.46) : 0;
        const limbT = m ? limbAge / m.contact : 0;
        // Carry a little weight through the target on a miss. At impact
        // the offset crosses zero. A confirmed hit checks the same motion
        // with limbAge, without moving the controller or changing reach.
        const carry = (smooth((limbT - 0.86) / 0.28) - 0.5) * hit;
        this.travel = tempo.carry * carry * (1 - this.correction);
        // A backfist coils across the body before whipping outward.
        // For descending strikes the high point leads the wrist or heel.
        const reverse = heelPull(form);
        const sweepAcross = reverse ? 1 - 2 * smooth((limbT - 0.59) / 0.82) :
            form === 'backfist' ? 1 - 2 * smooth((limbT - 0.64) / 0.72) :
            1 - 2 * smooth((limbT - 0.58) / 0.77);
        const vertical = over ? 1 - 2 * smooth((limbT - 0.83) / 0.40) :
            form === 'hook' ? 1 - 2 * smooth((limbT - 0.77) / 0.43) :
            1 - 2 * smooth((limbT - 0.65) / 0.77);
        const crossing = (form === 'backfist' || reverse ? -1 : 1) * side * sweepAcross;
        // Recover the kicking leg by the link. The other foot needs
        // somewhere to take the weight before it leaves the floor.
        const landing = kick ? smooth((after - 24) / (returnMS + 12)) : smooth((end - 0.31) / 0.56);
        const release = smooth((t - 0.03) / 0.52) * (1 - landing);
        // Rotate the rendered body only. Keep aim, collision yaw and the
        // first-person view steady. Follow angular error on the short arc
        // so a stale pose or an interruption cannot unwind a whole turn.
        const turnPhase = spin && !fp && !blocked ? smooth((t - 0.06) / 0.93) : 0;
        const angle = side * (vault ? 1 : -1) * Math.PI * 2 * turnPhase;
        if (this.spin || (turnPhase > 0 && turnPhase < 1)) {
            const delta = angle - this.spin;
            const error = Math.atan2(Math.sin(delta), Math.cos(delta));
            const limit = dt * (this.correction ? 23 : 48);
            this.spin += Math.max(-limit, Math.min(limit, error));
            if (fp || ((turnPhase === 0 || turnPhase === 1) && Math.abs(error) <= limit)) this.spin = 0;
        }
        const hop = vault && grounded ? smooth((t - 0.14) / 0.34) * (1 - smooth((t - 0.79) / 0.61)) : 0;
        this.vault += (hop - this.vault) * trunk;
        const tuck = !grounded && m ? release * (entry === 'sprintJump' ? 1.10 : 0.91) : hop;
        // The planted side accepts the weight before the upper body fires.
        // A hook slips outside the guard, a rising punch sinks first, and
        // the returning step catches the hips on the other side of the beat.
        const plant = grounded && !blocked && !low;
        const sink = plant ? wind * (rise ? 1.15 : charging ? 1 : kick ? 0.58 : hook ? 0.86 : jab ? 0.42 : 0.68) : 0;
        const push = smooth((t - 0.26) / 0.52) * (1 - smooth((end - 0.04) / 0.48));
        const check = smooth(end / 0.31) * (1 - smooth((end - 0.31) / 0.58));
        const counter = m === STRIKES.slip_hook || m === STRIKES.slip_backfist || m === STRIKES.roll_rise;
        const snapBack = m && !kick ? side * (jab ? 0.65 : hook ? 1.25 : 1) *
            (smooth((t - 0.54) / 0.42) * (1 - smooth(end / 0.41)) - 0.46 * check) : 0;
        this.pump += (snapBack - this.pump) * trunk;
        const outside = m === STRIKES.slip_backfist ? -1 : 1;
        this.riposte += ((counter ? outside * (wind - 0.54 * push) : 0) - this.riposte) * trunk;
        this.loadStep += (sink - this.loadStep) * trunk;
        this.pushOff += ((plant && !kick ? push : 0) - this.pushOff) * trunk;
        this.checkStep += ((plant ? check : 0) - this.checkStep) * returnRate;
        this.weave += (side * (hook || rise ? 1 : kick ? 0.32 : 0.54) *
            (wind - 0.56 * push + 0.25 * check) - this.weave) * trunk;
        // Draw the striking elbow behind its own ribs, bringing the
        // opposite glove up. Unload the shoulder before the fist extends.
        const draw = m && !kick ? wind * (jab ? 0.53 : rise ? 1.14 : hook ? 0.87 : 1) * (fp ? 0.58 : 1) : 0;
        this.pullL += ((side > 0 ? draw : 0) - this.pullL) * fast;
        this.pullR += ((side < 0 ? draw : 0) - this.pullR) * fast;
        this.drawBack = this.pullR - this.pullL;
        this.rush += ((m === STRIKES.drive ? push : 0) - this.rush) * trunk;
        this.leap += ((charging && !kick && !grounded ? tuck : 0) - this.leap) * trunk;
        this.fly += ((flyingSide && !grounded ? release : 0) - this.fly) * trunk;
        this.turnOver += ((kick && (round || form === 'side') ? -side * push : 0) - this.turnOver) * trunk;
        // Jumping punches lead with the opposite knee. A kick folds the
        // trailing leg away from the extending shin, then lands on it.
        const trail = -side;
        this.lead.update(side > 0 ? m : null, hit, release, crossing, vertical, trail > 0 ? tuck : 0, this, fast, returnRate, dt);
        this.rear.update(side < 0 ? m : null, hit, release, crossing, vertical, trail < 0 ? tuck : 0, this, fast, returnRate, dt);
        this.left = this.lead.hand;
        this.right = this.rear.hand;
        this.leg = Math.max(this.lead.lift, this.rear.lift);
        // Shift pressure towards the standing foot before the kicking
        // foot clears the ground. Settle over it briefly on the way back.
        const brace = kick && grounded ? smooth(t / 0.32) * (1 - landing) : 0;
        const balance = this.rear.lift - this.lead.lift;
        this.support += (balance * (1 - brace) - side * brace - this.support) * trunk;
        this.pivot += ((kick && !knee ? -side * hip * (round || form === 'side' ? 1.09 : 0.32) : 0) - this.pivot) * trunk;
        this.coil += (side * wind * power - this.coil) * trunk;
        this.hips += ((-side * power + this.aim * 0.29) * hip - this.hips) * trunk;
        // Retract the shoulder over the supporting hip as the kicking
        // hip opens. On punches let the ribcage overtake the pelvis.
        const turn = -side * power * (kick && !knee ? -0.43 : 1);
        this.shoulders += ((turn + this.aim * 0.52) * chest - this.shoulders) * trunk;
        this.follow += (chest - this.follow) * trunk;
        this.reach += ((hip * (knee ? 0.76 : low ? 0.28 : kick ? 0.69 : 1) -
            wind * 0.46 - this.shorten * 0.56 * chest) - this.reach) * trunk;
        // On a straight, leave a nearly full arm between the shoulder
        // and contact. Translating the entire torso to the wrist target
        // makes even a long jab turn into a bent-elbow uppercut.
        this.straight += ((form === 'straight' ? hip : 0) - this.straight) * trunk;
        const linePitch = (side > 0 ? 0.13 : 0.20) + 0.10 * delivery + (entry === 'move' ? 0.12 : 0);
        this.linePitch += ((form === 'straight' ? chest * linePitch : 0) - this.linePitch) * trunk;
        this.hook += ((hook ? hit : 0) - this.hook) * (hook ? fast : returnRate);
        this.drive += ((delivery * chest) - this.drive) * trunk;
        this.knee += ((knee ? hit : 0) - this.knee) * fast;
        this.sweep += ((low ? hit : 0) - this.sweep) * fast;
        this.air += (tuck - this.air) * returnRate;
        // Let the empty arm follow the turn instead of mirroring the
        // striking leg frame for frame. Bring it back to guard more slowly.
        const counterL = 0.92 * this.lead.boot - 0.22 * this.rear.boot + 0.25 * this.lead.lift;
        const counterR = 0.92 * this.rear.boot - 0.22 * this.lead.boot + 0.25 * this.rear.lift;
        this.counterL += (counterL - this.counterL) * (counterL > this.counterL ? trunk : returnRate);
        this.counterR += (counterR - this.counterR) * (counterR > this.counterR ? trunk : returnRate);
        this.recline += ((kick && !knee ? chest * (form === 'side' || round ? 0.51 : 0.34) : 0) - this.recline) * trunk;
        this.lift += ((rise ? hip - 1.4 * wind : 0) - this.lift) * trunk;
        this.plunge += (((over ? 0.32 * chest - 0.22 * wind : 0) + this.dive * chest * 0.24) - this.plunge) * trunk;
        const lateral = Math.max(-1, Math.min(1, (animator.localLateralSpeed || 0) / 8));
        const forward = Math.max(-1, Math.min(1, (animator.localForwardSpeed || 0) / 10));
        this.bank += ((lateral * (entry === 'move' ? 0.35 : 0.19) * (hip + wind) +
            side * ((dash ? 0.26 : 0.10) * wind + (form === 'butterfly' ? this.vault * 0.93 : 0))) - this.bank) * trunk;
        this.surge += ((delivery * (dash ? 0.21 : 0.12) + 0.13 * forward) * (wind + hip) - this.surge) * trunk;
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
        this.heel = this.plant * (1 - this.leg) * Math.min(1, Math.max(0,
            0.58 * this.hips + 0.22 * this.follow + 0.26 * this.pushOff));

        const w = this.weight * (fp ? 0.32 : 1);
        // On a cross, let the rear hip turn over the lead foot. Pulling
        // the pelvis back with the shoulder would cancel the weight shift.
        this.shiftX = (0.17 * this.riposte + 0.20 * this.weave + 0.44 * this.support + 0.15 * this.bank + 0.13 * this.rock +
            0.18 * this.straight - 0.12 * this.hips * (1 - this.straight) - 0.13 * this.coil) * w;
        this.shiftZ = (0.09 * this.pushOff + 0.08 * this.rush - 0.15 * this.loadStep - 0.10 * (this.pullL + this.pullR) -
            0.12 * this.checkStep + 0.36 * this.reach - 0.25 * this.straight + 0.75 * this.travel +
            (this.surge + 0.11 * this.drive) * (1 - 0.76 * this.straight) + 0.29 * this.knee + 0.12 * this.rock -
            0.11 * this.bounce - 0.09 * Math.abs(this.recover)) * w;
        const compression = 0.24 + 0.065 * this.rock + 0.07 * this.tension + 0.12 * this.guard;
        this.drop = grounded ? Math.max(0, compression * this.plant +
            (0.24 * this.loadStep + 0.14 * this.checkStep - 0.09 * this.pushOff +
             0.22 * Math.abs(this.coil) + 0.12 * this.right * (1 - this.straight) - 0.35 * this.knee +
             0.17 * this.sweep - 0.15 * this.lift + 0.42 * this.surge) * w) - 0.65 * this.vault * w : 0;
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
                v[1] += (-0.18 + 0.34 * this.turnOver + 0.41 * this.hips - 0.055 * this.pump * (1 - this.straight) + 0.26 * load + 0.12 * roll - 0.055 * this.rock) * w * view;
                v[2] += (0.08 * this.hips - 0.15 * this.support + 0.12 * this.bank + 0.04 * this.rock) * w;
                break;
            case 'spine':
                // Uncoil the running lean as the fist opens. Stacking it
                // with the cross would put the shoulder on the wrist.
                if (this.rush > 0) v[0] -= this.rush * w * view *
                    (Math.max(0, v[0]) + 0.32 * smooth((this.surge - 0.12) / 0.13));
                v[0] += (0.20 * this.loadStep + 0.11 * this.checkStep - 0.32 * this.fly +
                    0.17 + 0.047 * this.breathe + 0.19 * r + 0.12 * this.drive + 0.095 * l +
                    0.17 * Math.abs(load) - 0.23 * k - this.recline + this.plunge - 0.16 * this.lift +
                    this.surge * 0.49 - this.linePitch + 0.10 * guard - 0.09 * this.bounce) * w * view;
                v[1] += (-0.14 - 0.30 * this.drawBack + 0.51 * this.shoulders - 0.075 * this.pump * (1 - this.straight) + 0.33 * load + 0.09 * roll - 0.06 * this.breathe) * w * view;
                v[2] += (-0.21 * this.riposte - 0.28 * this.weave - 0.25 * this.turnOver + 0.17 * this.shoulders - 0.39 * this.support - 0.48 * this.bank + 0.21 * load + 0.105 * this.slip + 0.09 * roll) * w * view;
                break;
            case 'head':
                v[0] += (0.025 + guard * 0.10 + 0.66 * this.linePitch - 0.21 * r - 0.11 * l + 0.24 * k + 0.60 * (this.recline - this.plunge) - 0.08 * Math.abs(load)) * w * view;
                v[1] += (0.28 - 0.64 * this.shoulders - 0.47 * load - 0.13 * roll + 0.055 * this.rock) * w * view;
                v[2] -= (-0.19 * this.weave - 0.16 * this.turnOver + 0.105 * this.shoulders - 0.26 * this.support - 0.32 * this.bank + 0.08 * this.slip + 0.10 * load) * w * view;
                break;
            case 'uarmL':
            case 'uarmR': {
                const left = name === 'uarmL', s = left ? 1 : -1;
                const reach = left ? l : r, pull = left ? r : l;
                const arc = hook * reach;
                const free = left ? this.rear : this.lead;
                const loaded = left ? this.pullL : this.pullR;
                const cover = left ? this.pullR : this.pullL;
                const counter = (left ? this.counterL : this.counterR) + 0.27 * this.air;
                const high = (left ? 0.91 : 0.74) + 0.40 * guard + s * 0.14 * this.breathe +
                    0.11 * this.tension + (this.fp ? (left ? 0.15 : 0.28) * (1 - reach) : 0);
                blend(v, w,
                    0.97 * loaded - 0.39 * cover + (left ? 0.50 * this.rush - 0.63 * this.fly : -0.68 * this.leap) - high - reach * 0.82 + 0.38 * pull + 1.48 * counter + 0.51 * s * load +
                        0.15 * s * roll + 0.26 * this.bounce * reach + 0.19 * Math.max(0, -s * this.pump),
                    s * (-0.34 - 0.12 * guard - 0.32 * arc + 0.25 * reach + 0.08 * this.slip),
                    s * (0.21 + 0.33 * loaded - 0.31 * guard + 0.22 * reach + 0.62 * arc + 0.30 * pull + 0.38 * free.lift +
                        0.79 * counter + 0.13 * Math.abs(load) + 0.14 * Math.max(0, -s * this.pump) + (this.fp ? 0.16 - 0.45 * reach : 0)));
                break;
            }
            case 'farmL':
            case 'farmR': {
                const left = name === 'farmL', reach = left ? l : r;
                const extend = reach * (0.32 + 0.68 * reach);
                const bend = (left ? 0.27 * this.pullL - 0.27 * this.pullR + 0.46 * this.fly :
                    0.21 * this.pullR - 0.22 * this.pullL) +
                    (this.fp ? 1.66 : left ? 1.86 : 2.23) + 0.13 * this.rock -
                    (left ? this.counterL : this.counterR) * 1.16 - 0.42 * this.air;
                v[0] += (-bend + (bend - 0.15) * extend - (reach * hook * 1.11) - v[0]) * w;
                break;
            }
            case 'thighL':
            case 'thighR': {
                const left = name === 'thighL', s = left ? 1 : -1;
                const leg = left ? this.lead : this.rear;
                v[0] -= this.plant * (left ? 0.69 : 0.23);
                v[2] += s * this.plant * 0.15;
                blend(v, leg.tuck * w * 0.78, 0.42 - 1.38 * (left ? r : l), 0.12 * s, 0.24 * s);
                // Scissor the legs in flight. The free knee tucks high for
                // a punch and folds underneath the hip during a side kick.
                if (left) {
                    blend(v, this.fly * w, -0.86, 0.44, 0.66);
                    blend(v, this.leap * w, -1.54 + 0.80 * r, 0.16, 0.38);
                } else {
                    blend(v, this.leap * w, 0.54 - 0.90 * r, -0.22, -0.32);
                }
                const knee = leg.move?.form === 'knee' ? leg.boot : 0;
                blend(v, leg.lift * w, -0.92 - (1.19 - 0.90 * leg.dive) * knee - 0.42 * low,
                    0.26 * s + leg.aim * 0.40 * knee, s * (0.42 - 0.23 * low));
                break;
            }
            case 'shinL':
            case 'shinR': {
                const left = name === 'shinL';
                const leg = left ? this.lead : this.rear;
                v[0] += this.plant * (left ? 0.83 : 0.74);
                v[0] += (1.36 - v[0]) * leg.tuck * w;
                if (left) v[0] += (2.02 - v[0]) * this.fly * w;
                v[0] += ((left ? 1.78 : 1.14) - v[0]) * this.leap * w;
                v[0] += (1.42 + 0.88 * k - 1.18 * low - v[0]) * leg.lift * w;
                break;
            }
            case 'footL':
            case 'footR': {
                const leg = name === 'footL' ? this.lead : this.rear;
                const form = leg.move?.form;
                const push = form === 'push' || form === 'side' || form === 'spin_heel' || form === 'hook_kick';
                v[0] += ((push ? -0.28 : 0.48) + 0.28 * k - v[0]) * leg.lift * w;
                break;
            }
        }
    }
}
