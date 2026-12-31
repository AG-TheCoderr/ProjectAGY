import * as THREE from 'three';
import { Follow, HALF_RIG_HEIGHT } from './CameraMotion.js';
import { STEP_TIME, ROLL_TIME } from './DuelStep.js';
import { fighterPosition, meleeBlocked } from '../weapons/MeleeAssist.js';
import { WeaponContact } from '../weapons/WeaponContact.js';
import { CAST_CATCH } from '../../../network/Strikes.js';

const { clamp, smoothstep } = THREE.MathUtils;
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const forward = new THREE.Vector3();
const relative = new THREE.Vector3();

// Preserve small gestures exactly. When several events coincide, ease
// their combined displacement towards the limit without a hard stop.
export function softLimit(x, limit) {
    const edge = limit * 0.65;
    if (Math.abs(x) <= edge) return x;
    const span = limit - edge;
    return Math.sign(x) * (edge + span * Math.tanh((Math.abs(x) - edge) / span));
}

// The integral of a brief slow interval followed by a smoothstep back
// to full speed. Sampling the difference keeps the same duration at 30
// and 144 Hz, including frames that span the end of either interval.
function elapsed(t, hold, release, depth) {
    const u = clamp((t - hold) / release, 0, 1);
    return t - depth * (Math.min(t, hold) + release * u * (1 - u * u * (1 - 0.5 * u)));
}

// Per-camera state. These offsets feed the existing chase arm *before*
// collision. They never write to the mouse, player or opponent.
export class CameraResponse {
    constructor() {
        this.carve = new Follow();
        this.drive = new Follow();
        this.windup = new Follow();
        this.stepWidth = new Follow();
        this.travel = new Follow();
        this.elevation = new Follow();
        this.sweep = new Follow();
        this.clearance = new Follow();
        this.inside = new Follow();
        // A visibility check must never overwrite the weapon's last contact.
        this.cover = new WeaponContact();
        this.reset();
    }

    resetFraming() {
        this.stepWidth.reset();
        this.pan = this.lift = this.retreat = 0;
        this.bot = null;
        this.botCheck = this.botHold = 0;
        this.side = this.shoulder = 0;
        this.stepping = this.keepSide = false;
    }

    reset() {
        this.resetFraming();
        this.carve.reset();
        this.drive.reset();
        this.windup.reset();
        this.travel.reset();
        this.elevation.reset();
        this.sweep.reset();
        this.clearance.reset();
        this.inside.reset();
        this.takeoff = null;
        this.manualHold = 0;
        this.slide = this.lean = 0;
        this.delay = .040;
        this.windowShare = 0;
        this.initialized = false;
        this.fastX = this.fastZ = this.slowX = this.slowZ = 0;
        this.leadX = this.leadZ = this.brake = this.bank = 0;
        this.shotAge = Infinity;
        this.shotPower = this.actionFov = this.actionRoll = 0;
        this.age = Infinity;
        this.hold = this.release = this.depth = 0;
        this.realDt = this.impactDt = 0;
        this.rate = 1;
    }

    // Triggered only after the arrow has cleared the rest. Keep this on
    // the presentation clock so a nearby hit cannot stretch the kick.
    loose(power) {
        this.shotPower = clamp(power, 0, 1);
        this.shotAge = 0;
    }

    // Sample the pose rather than accumulating impulses on every press.
    // Positive angles open the lens. Roll is always about the sight line.
    frameAction(animator, bow, step, strength) {
        let lens = 0, roll = 0;
        if (!strength || step?.active) this.shotAge = Infinity;
        if (this.shotAge < 0.28) {
            const t = this.shotAge += this.realDt;
            const snap = smoothstep(t, 0, 0.034) * (1 - smoothstep(t, 0.047, 0.175));
            const settle = smoothstep(t, 0.10, 0.17) * (1 - smoothstep(t, 0.17, 0.28));
            lens = (2.8 + 6.3 * this.shotPower) * (snap - 0.13 * settle);
            roll = (0.012 + 0.024 * this.shotPower) * (snap - 0.44 * settle);
        }
        if (step?.active) {
            const u = (step.age || 0) / (step.rolling ? ROLL_TIME : STEP_TIME);
            const push = smoothstep(u, 0, 0.14) * (1 - smoothstep(u, 0.23, 0.61));
            const brake = smoothstep(u, 0.41, 0.61) * (1 - smoothstep(u, 0.61, 1));
            lens = (step.rolling ? 4.2 : 5.1) * push - 0.96 * brake;
            roll = -(step.right || 0) * (0.051 * push - 0.023 * brake);
        } else {
            const hands = animator?.unarmed;
            const m = bow?.move || hands?.move;
            if (m) {
                const t = (bow?.move ? bow.bashAge : hands.poseAge) / m.contact;
                const coil = smoothstep(t, 0, 0.44) * (1 - smoothstep(t, 0.44, 0.83));
                const fire = smoothstep(t, 0.48, 0.95) * (1 - smoothstep(t, 1, 1.56));
                const wide = m.form === 'hook' || m.form === 'round' || m.form === 'cut';
                const weight = m.launch ? 1.18 : m.kick || wide ? 0.95 : m.turn < 0.8 ? 0.52 : 0.78;
                lens = weight * (1.45 * coil - 2.65 * fire);
                roll = m.side * weight * (0.021 * coil - (wide ? 0.046 : 0.025) * fire);
            }
        }
        this.actionFov = lens * strength;
        this.actionRoll = roll * strength;
    }

    contact(power, ko) {
        // Several callbacks may describe the same contact. A weaker tap
        // cannot replace its direction or prolong a heavy impact.
        const depth = ko ? 0.94 : clamp(power * 0.74, 0, 0.86);
        if (this.age < 0.068 && this.depth >= depth) return false;
        this.depth = depth;
        this.age = 0;
        this.hold = ko ? 0.055 : 0.012 + 0.032 * depth;
        this.release = ko ? 0.205 : 0.076 + 0.095 * depth;
        return true;
    }

    advance(dt, reduced) {
        this.realDt = this.impactDt = dt;
        this.rate = 1;
        if (reduced) this.age = Infinity;
        if (!Number.isFinite(this.age) || dt <= 0) return;
        const start = elapsed(this.age, this.hold, this.release, this.depth);
        this.age += dt;
        this.impactDt = elapsed(this.age, this.hold, this.release, this.depth) - start;
        this.rate = clamp(this.impactDt / dt, 0, 1);
        if (this.age >= this.hold + this.release) this.age = Infinity;
    }

    // Leave a quiet guard at the short tracking delay. The faster the
    // fighter travels, the more of the chase survives in a close exchange.
    pace(speed, sprint, duel, fighting, heavy, aiming, reduced, dt) {
        const running = Math.max(sprint, smoothstep(speed, 11, 36));
        const travel = THREE.MathUtils.lerp(.040, .075, smoothstep(speed, .3, 5.5));
        const chase = THREE.MathUtils.lerp(travel, .130, running);
        const stroke = fighting ? (heavy ? .100 : .075) : chase;
        const moving = smoothstep(speed, 3, 18);
        const close = THREE.MathUtils.lerp(stroke, .045 + .055 * moving, duel);
        const delay = THREE.MathUtils.lerp(reduced ? .045 : close, .015, aiming);
        const rate = delay < this.delay ? 16 + 24 * aiming : 9;
        this.delay += (delay - this.delay) * (1 - Math.exp(-rate * dt));
        const drift = reduced ? 0 : (.10 + .10 * running) * (fighting ? moving : 1) *
            (1 - duel * (1 - .65 * moving)) * (1 - aiming);
        this.windowShare += (drift - this.windowShare) * (1 - Math.exp(-rate * dt));
    }

    // Compare two short histories of *world* travel. A mouse flick alone
    // cannot manufacture acceleration or an opposite-direction brake.
    follow(body, step, yaw, sinYaw, cosYaw, strength, dt, scythe) {
        const v = body.physics.velocity;
        const x = v?.x || 0, z = v?.z || 0;
        if (!this.initialized || !strength) {
            this.fastX = this.slowX = x;
            this.fastZ = this.slowZ = z;
            this.initialized = true;
        }
        const fast = 1 - Math.exp(-32 * dt);
        const slow = 1 - Math.exp(-7.5 * dt);
        this.fastX += (x - this.fastX) * fast;
        this.fastZ += (z - this.fastZ) * fast;
        this.slowX += (x - this.slowX) * slow;
        this.slowZ += (z - this.slowZ) * slow;
        const dx = this.fastX - this.slowX, dz = this.fastZ - this.slowZ;
        const brake = smoothstep(-dx * this.slowX - dz * this.slowZ, 8, 135);
        this.brake += (brake * strength - this.brake) * fast;
        const lead = strength * 0.58 / Math.max(13, Math.hypot(dx, dz));
        // The chase arm already pulls back on a dash. Taper only the
        // forward cue at speed, preserving lateral motion and braking.
        const along = Math.min(0, dx * sinYaw + dz * cosYaw)
            * 0.85 * smoothstep(-x * sinYaw - z * cosYaw, 10, 26);
        this.leadX = (dx - sinYaw * along) * lead;
        this.leadZ = (dz - cosYaw * along) * lead;
        const turn = clamp((dx * cosYaw - dz * sinYaw) / 16, -1, 1);

        // Travel across the screen, independent of which shoulder the
        // player is looking over. Let the previous stroke finish on a link.
        const a = body.animator, fists = a?.unarmed;
        let across = 0, through = 0, windup = 0, arc = 0, clearance = 0, inside = 0;
        const facing = Math.cos((body.physics.yaw ?? Math.PI) - yaw);
        if (step?.active) {
            const u = (step.age || 0) / (step.rolling ? ROLL_TIME : STEP_TIME);
            const push = 1 - smoothstep(u, 0.26, 0.84);
            across = ((step.dx || 0) * cosYaw - (step.dz || 0) * sinYaw) * push;
            through = -0.6 * push;
        } else if (scythe?.move && !scythe.obstructed) {
            // Age is the weapon's pose clock. It speeds up with linked
            // taps and stretches through the rise of a jumping cut.
            const m = scythe.move;
            const t = (scythe.age || 0) / m.contact;
            const vertical = m.form === 'hammer' || m.form === 'dive';
            const cast = m.form === 'orbit';
            const power = vertical ? 1.25 : cast ? 1.03 : .90;
            const brace = 1 - .72 * (a?.scytheStroke?.resistance || 0);
            windup = power * smoothstep(t, 0, .48) * (1 - smoothstep(t, .52, .94));
            const sweep = smoothstep(t, .52, .96) * (1 - smoothstep(t, 1.05, 1.76));
            through = power * sweep * brace;
            // Let go during flight. Gather the shoulder just before the
            // returning grip arrives, without following the projectile.
            if (cast) {
                const remaining = CAST_CATCH - (scythe.age || 0);
                windup += .58 * smoothstep(remaining, -50, 95) * (1 - smoothstep(remaining, 95, 325));
                through += .42 * smoothstep(remaining, -210, -60) * (1 - smoothstep(remaining, -60, 55));
            }
            across = m.side * facing * (through - .72 * windup) * (vertical ? .32 : 1.15);
            arc = across * (vertical ? .38 : 1);
            // Anticipate the high tip before the shaft passes the head.
            // A smooth pull on the pose clock avoids chasing individual bones.
            if (vertical) clearance = (m.form === 'dive' ? 2.1 : 1.55) * (1 - smoothstep(t, .82, 1.25));
        } else if (a?.yumiStroke?.weight) {
            const stroke = a.yumiStroke;
            windup = .46 * stroke.wind;
            through = 0.98 * stroke.drive - 0.41 * stroke.wind;
            across = facing * (stroke.drive - 1.62 * stroke.turn - 0.34 * stroke.wind);
        } else if (fists?.move) {
            const m = fists.move;
            const t = (fists.poseAge || 0) / m.contact;
            const limb = m.side > 0 ? fists.lead : fists.rear;
            const extend = m.kick ? limb?.boot : limb?.hand;
            // Lead slightly with the torso, then follow the actual
            // hand or boot through extension, a checked hit and return.
            const torso = smoothstep(t, 0.28, 1) * (1 - smoothstep(t, 1, 1.94));
            const reach = THREE.MathUtils.lerp(torso, extend ?? torso, 0.65);
            windup = (m.launch ? .65 : m.kick ? .47 : .31) * smoothstep(t, 0, .33) * (1 - smoothstep(t, .33, .82));
            through = reach * (m.form === 'straight' && m.turn < 0.80 ? 0.48 : 0.85);
            across = m.side * facing * (through - .5 * windup) * (m.form === 'hook' ? 1.28 : 0.68);
            // Keep a straight punch on axis. Give the chamber of a kick
            // and the turning shoulder of a hook room to finish their arc.
            arc = across * (m.kick ? 1.15 : m.form === 'hook' ? .55 : 0);
            inside = (m.kick ? 1 : .72) * (1 - smoothstep(t, 1.18, 1.95));
            if (m.kick) clearance = .65 * inside;
            else through *= 1.25;
        } else if (a?.tpAttackActive) {
            const t = a.tpAttackProgress || 0;
            // The katana reserves the first 15% of the pose for windup.
            windup = (a.tpAttackIsHeavy ? .94 : .62) * smoothstep(t, 0, .105) * (1 - smoothstep(t, .12, .39));
            const cut = smoothstep(t, 0.18, 0.68) * (1 - smoothstep(t, 0.73, 1));
            through = cut * (a.tpAttackIsHeavy ? 1.12 : 0.72);
            if (!a._tpSpinActive) across = (a._tpMove?.pelvisEnd?.[1] || 0) * facing * (through - .62 * windup) * 1.9;
            arc = across * (a.tpAttackIsHeavy ? .78 : .46);
        }
        // A connected strike gives way to recoil instead of pushing twice.
        const give = strength * this.rate;
        this.windup.step(windup * give, 26, dt);
        if (!windup && Math.abs(this.windup.rate) + Math.abs(this.windup.value) < .0001) this.windup.reset();
        this.carve.step(across * give, 23, dt);
        this.drive.step(through * give, 28, dt);
        this.sweep.step(arc * give, 15, dt);
        this.clearance.step(clearance * strength, 17, dt);
        this.inside.step(inside * strength, inside ? 19 : 9, dt);
        this.bank = -0.012 * this.carve.value - 0.010 * turn * strength;
    }

    // Integrate actual cross-screen travel into a spring. Half a sample on
    // either side of the step keeps the peak close across display rates.
    // A dodge into a wall has no lateral travel. Turning in place has none either.
    track(phys, motion, step, opponent, duel, sinYaw, cosYaw, strength, dt) {
        const pos = phys.position, last = motion.origin;
        const dx = pos.x - last.x, dz = pos.z - last.z;
        if (!strength || !motion.initialized || dx * dx + dz * dz > 36 || Math.abs(pos.y - last.y) > 6 || motion.rebased) {
            this.travel.reset();
            this.elevation.reset();
            this.takeoff = null;
            this.slide = this.lean = 0;
            return;
        }
        const across = dx * cosYaw - dz * sinYaw;
        const speed = Math.abs(across) / Math.max(.001, dt);
        const burst = step?.active || phys.isDashing3D;
        const gain = burst ? 1 : .20 + .36 * smoothstep(speed, 6, 24);
        // Preserve the gap between silhouettes when dodging across an
        // incoming cut. The reverse step is still free to open that gap.
        const push = this.keepSide && across * this.side > 0 ? 0 : .5 * gain * across * strength;
        const reverse = across * this.travel.value < 0;
        this.travel.value += push;
        this.travel.step(0, reverse ? 17 : burst ? 8.5 : 11, dt);
        this.travel.value = clamp(this.travel.value + push, -6, 6);
        this.slide = softLimit(this.travel.value, 3.5);
        this.lean = Math.tanh(this.slide * .76);

        // Use ground-relative rise, so a stair, a slope or a high platform
        // doesn't look like a jump. Rotate the arm and the lens together.
        if (phys.grounded !== false) this.takeoff = pos.y;
        else if (this.takeoff == null) this.takeoff = last.y;
        const rise = pos.y - this.takeoff;
        const fall = smoothstep(-rise, 1.2, 7);
        const air = smoothstep(rise, .45, 4.6);
        const drop = smoothstep(-(phys.velocity?.y || 0), -3, 11);
        const solo = -air * (.13 + .10 * drop) - .19 * fall;
        const gap = opponent ? opponent.y - pos.y : 0;
        const pitch = clamp(gap * .067, -.39, .27);
        this.elevation.step((solo + (pitch - solo) * duel * smoothstep(Math.abs(gap), .5, 3)) *
            strength, air || fall || Math.abs(gap) > 1 ? 14 : 10, dt);
    }

    // Training uses the same live feet and cover checks as melee. Only
    // consider a bot in an exchange, and hold the subject through recovery.
    trainingSubject(phys, sinYaw, cosYaw, fighting, dt) {
        const mobs = globalThis.window?.mobs;
        const newAttack = fighting && !this.botHold;
        this.botHold = fighting ? .32 : Math.max(0, this.botHold - dt);
        this.botCheck -= dt;
        if (!mobs?.length) {
            this.bot = null;
            return null;
        }
        if (this.botCheck <= 0 || newAttack) {
            this.botCheck = .12;
            let next = null, best = Infinity;
            const p = phys.position;
            for (let i = 0; i < mobs.length; i++) {
                const actor = mobs[i];
                if (!this.botHold && actor?.state !== 'attack' && actor?.state !== 'grab') continue;
                const pos = fighterPosition(actor, null);
                if (!pos || Math.abs(pos.y - p.y) > 7) continue;
                const x = pos.x - p.x, z = pos.z - p.z;
                const distance = Math.hypot(x, z);
                if (distance > 9 || distance < .35) continue;
                const facing = -(x * sinYaw + z * cosYaw) / distance;
                if (facing < .38) continue;
                const score = distance - 2 * facing - (actor === this.bot ? 2 : 0);
                if (score < best) { next = actor; best = score; }
            }
            if (next && meleeBlocked(this.cover, phys, fighterPosition(next, null))) next = null;
            this.bot = next;
        }
        if (!fighterPosition(this.bot, null)) this.bot = null;
        return this.bot;
    }

    // Keep the local silhouette in a soft horizontal margin, including a
    // banked hat and boots. Portrait screens reach this margin much earlier.
    fitTravel(camera, eye, feet, fold, weight) {
        right.set(1, 0, 0).applyQuaternion(camera.quaternion);
        forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
        relative.subVectors(feet, eye);
        const half = HALF_RIG_HEIGHT - fold;
        relative.y += half;
        const width = (relative.dot(forward) - half * Math.abs(forward.y)) / camera.projectionMatrix.elements[0];
        const room = Math.max(.15, .84 * width - .62 - half * Math.abs(right.y));
        const across = relative.dot(right);
        eye.addScaledVector(right, (across - softLimit(across, room)) * weight);
        eye.y = Math.max(eye.y, feet.y + .4);
    }

    // Intersect each fighter's allowable screen margins in view space.
    // Shift the shot only as far as needed, then back away if the intervals
    // cannot overlap. This also works on narrow phones and at low FOV.
    fitPair(camera, eye, feet, opponent, weight, fold, dt) {
        if (weight < 0.001 && !this.retreat && !this.pan && !this.lift) return;
        right.set(1, 0, 0).applyQuaternion(camera.quaternion);
        up.set(0, 1, 0).applyQuaternion(camera.quaternion);
        forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
        let pan = 0, lift = 0, back = 0;
        if (weight > 0.001 && opponent) {
            const sx = 0.84 / camera.projectionMatrix.elements[0];
            const sy = 0.89 / camera.projectionMatrix.elements[5];
            let left = -Infinity, bottom = -Infinity, top = Infinity, farRight = Infinity;
            for (let i = 0; i < 2; i++) {
                const halfHeight = i ? HALF_RIG_HEIGHT : HALF_RIG_HEIGHT - fold;
                relative.subVectors(i ? opponent : feet, eye);
                relative.y += halfHeight;
                const x = relative.dot(right), y = relative.dot(up), z = relative.dot(forward);
                left = Math.max(left, x - z * sx + halfHeight * Math.abs(right.y - forward.y * sx) + 0.58);
                farRight = Math.min(farRight, x + z * sx - halfHeight * Math.abs(right.y + forward.y * sx) - 0.58);
                bottom = Math.max(bottom, y - z * sy + halfHeight * Math.abs(up.y - forward.y * sy));
                top = Math.min(top, y + z * sy - halfHeight * Math.abs(up.y + forward.y * sy));
            }
            pan = clamp(left > farRight ? (left + farRight) * 0.5 : clamp(0, left, farRight), -1.65, 1.65);
            lift = clamp(bottom > top ? (bottom + top) * 0.5 : clamp(0, bottom, top), -1.1, 1.1);
            back = clamp(Math.max((left - pan) / sx, (pan - farRight) / sx,
                (bottom - lift) / sy, (lift - top) / sy), 0, 5.5);
        }
        const blend = 1 - Math.exp(-(weight > 0.1 ? 19 : 9) * dt);
        this.pan += (pan * weight - this.pan) * blend;
        this.lift += (lift * weight - this.lift) * blend;
        this.retreat += (back * weight - this.retreat) * (1 - Math.exp(-(back * weight > this.retreat ? 24 : 6) * dt));
        if (weight < 0.001 && Math.abs(this.pan) + Math.abs(this.lift) + this.retreat < 0.0001) {
            this.pan = this.lift = this.retreat = 0;
        }
        eye.addScaledVector(right, this.pan).addScaledVector(up, this.lift).addScaledVector(forward, -this.retreat);
        eye.y = Math.max(eye.y, feet.y + 0.4);
    }
}
