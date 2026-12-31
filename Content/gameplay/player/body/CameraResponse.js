import * as THREE from 'three';
import { Follow, HALF_RIG_HEIGHT } from './CameraMotion.js';
import { STEP_TIME, ROLL_TIME } from './DuelStep.js';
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
        this.reset();
    }

    reset() {
        this.carve.reset();
        this.drive.reset();
        this.windup.reset();
        this.stepWidth.reset();
        this.delay = .040;
        this.windowShare = 0;
        this.initialized = false;
        this.fastX = this.fastZ = this.slowX = this.slowZ = 0;
        this.leadX = this.leadZ = this.brake = this.bank = 0;
        this.pan = this.lift = this.retreat = 0;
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

    // The free window and spring share a single delay budget. When the
    // player raises a weapon we narrow the window and follow the feet.
    pace(speed, sprint, duel, fighting, heavy, aiming, reduced, dt) {
        const running = Math.max(sprint, smoothstep(speed, 11, 36));
        const travel = THREE.MathUtils.lerp(.040, .075, smoothstep(speed, .3, 5.5));
        const chase = THREE.MathUtils.lerp(travel, .130, running);
        const stroke = fighting ? (heavy ? .100 : .075) : chase;
        const close = THREE.MathUtils.lerp(stroke, .045, duel);
        const delay = THREE.MathUtils.lerp(reduced ? .045 : close, .015, aiming);
        const rate = delay < this.delay ? 16 + 24 * aiming : 9;
        this.delay += (delay - this.delay) * (1 - Math.exp(-rate * dt));
        const drift = reduced || fighting ? 0 : (.10 + .10 * running) * (1 - duel) * (1 - aiming);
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
        let across = 0, through = 0, windup = 0;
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
        } else if (a?.tpAttackActive) {
            const t = a.tpAttackProgress || 0;
            // The katana reserves the first 15% of the pose for windup.
            windup = (a.tpAttackIsHeavy ? .94 : .62) * smoothstep(t, 0, .105) * (1 - smoothstep(t, .12, .39));
            const cut = smoothstep(t, 0.18, 0.68) * (1 - smoothstep(t, 0.73, 1));
            through = cut * (a.tpAttackIsHeavy ? 1.12 : 0.72);
            if (!a._tpSpinActive) across = (a._tpMove?.pelvisEnd?.[1] || 0) * facing * (through - .62 * windup) * 1.9;
        }
        // A connected strike gives way to recoil instead of pushing twice.
        const give = strength * this.rate;
        this.windup.step(windup * give, 26, dt);
        if (!windup && Math.abs(this.windup.rate) + Math.abs(this.windup.value) < .0001) this.windup.reset();
        this.carve.step(across * give, 23, dt);
        this.drive.step(through * give, 28, dt);
        this.bank = -0.012 * this.carve.value - 0.010 * turn * strength;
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
