import * as THREE from 'three';
import { SCALE } from './skeleton/HumanoidDefinition.js';

export const HALF_RIG_HEIGHT = 0.95 * SCALE; // Boots to hat, including the airborne pose.

const headUp = new THREE.Vector3();
const eyeStart = new THREE.Vector3();
const look = new THREE.Euler(0, 0, 0, 'YXZ');
const aim = new THREE.Quaternion();
const { clamp, smoothstep, smootherstep, lerp } = THREE.MathUtils;

// A scalar critically damped follow. The current value and velocity survive
// target changes, including reversals that arrive halfway through a step.
export class Follow {
    constructor() { this.reset(); }
    reset(value = 0) { this.value = value; this.rate = 0; }
    step(target, frequency, dt) {
        const error = this.value - target;
        const slope = this.rate + frequency * error;
        const decay = Math.exp(-frequency * dt);
        this.value = target + (error + slope * dt) * decay;
        this.rate = (this.rate - frequency * slope * dt) * decay;
    }
}

// Integrate a critically damped spring along the segment the runner
// covered this frame. A fixed end target would give a 30 Hz camera a
// half-frame head start over a 144 Hz camera. For constant travel the
// exact particular solution trails by two time constants.
function trackAxis(position, velocity, last, target, axis, omega, dt) {
    const speed = (target[axis] - last[axis]) / dt;
    const lag = 2 * speed / omega;
    const error = position[axis] - last[axis] + lag;
    const relative = velocity[axis] - speed;
    const slope = relative + omega * error;
    const decay = Math.exp(-omega * dt);
    position[axis] = target[axis] - lag + (error + slope * dt) * decay;
    velocity[axis] = speed + (relative - omega * slope * dt) * decay;
}

export function trackRunner(position, velocity, last, target, horizontal, vertical, dt) {
    if (dt > 1e-6) {
        trackAxis(position, velocity, last, target, 'x', horizontal, dt);
        trackAxis(position, velocity, last, target, 'y', vertical, dt);
        trackAxis(position, velocity, last, target, 'z', horizontal, dt);
    }
}

// Peak off the shoulder, closer to the face than to the chase camera.
function shoulderArc(x) {
    return 6.75 * x * (1 - x) * (1 - x);
}

export class CameraMotion {
    constructor() {
        this.stepLift = new Follow();
        this.focus = new Follow();
        this.fold = new Follow();
        this.bank = new Follow();
        this.nod = new Follow();
        this.origin = new THREE.Vector3();
        this.startOffset = new THREE.Vector3();
        this.startRotation = new THREE.Quaternion();
        this.distance = this.arm = this.sword = 1;
        this.reset();
    }

    reset() {
        this.stepLift.reset();
        this.supported = false;
        this.focus.reset();
        this.fold.reset();
        this.bank.reset();
        this.nod.reset();
        this.falling = this.down = this.rebased = this.initialized = false;
        this.yaw = this.pitch = 0;
    }

    // The standing origin is at the boots. During a tumble it travels with
    // the pelvis. Convert the old offsets once when the boots take over again.
    update(body, height, dt) {
        const phys = body.physics;
        const rise = body.animator?.getUp;
        const falling = !!body.ragdollSystem?.active;
        this.rebased = this.falling && !falling && !!rise?.active;
        this.falling = falling;
        this.down = falling || !!rise?.active;

        // Isolate a stair riser from normal motion along the support plane.
        // Only smooth the height error, never the jump or travel up a ramp.
        const supported = !!phys.grounded && !this.down;
        if (supported && this.supported) {
            const pos = phys.position, n = phys.groundNormal;
            const dy = pos.y - this.origin.y;
            const alongSlope = n && n.y > 0.45
                ? -((pos.x - this.origin.x) * n.x + (pos.z - this.origin.z) * n.z) / n.y : 0;
            const step = dy - alongSlope;
            if (Math.abs(step) > 0.015 && Math.abs(step) < 0.40 * SCALE) {
                this.stepLift.value = clamp(this.stepLift.value - step, -0.20 * SCALE, 0.20 * SCALE);
            }
        }
        this.supported = supported;
        if (this.stepLift.value || this.stepLift.rate) {
            this.stepLift.step(0, 34, dt);
            if (Math.abs(this.stepLift.rate) + Math.abs(this.stepLift.value) < 0.0001) this.stepLift.reset();
        }
        let target = -SCALE * (0.43 * (phys.crouchAmount || 0) + 0.13 * (phys.activeSlideFactor || 0));
        let fold = clamp(-target * 0.62, 0, 0.6);
        if (falling) {
            fold = 0.96;
            target = HALF_RIG_HEIGHT + 0.34 - height;
        } else if (rise?.active) {
            fold = lerp(0.96, fold, smoothstep(rise.progress, 0.35, 0.88));
            const hip = body.skeleton?.bones?.pelvis?.position.y ?? height;
            target = lerp(hip + 0.34 - height, target, smoothstep(rise.progress, 0.45, 0.85));
        }
        if (this.rebased) {
            const verticalShift = this.origin.y - phys.position.y;
            this.focus.value += verticalShift;
            aim.setFromEuler(look.set(this.pitch, this.yaw, 0, 'YXZ')).invert();
            eyeStart.subVectors(this.origin, phys.position).applyQuaternion(aim);
            this.startOffset.add(eyeStart);
        }
        if (this.initialized) {
            this.focus.step(target, this.down ? 21 : 17, dt);
            this.fold.step(fold, 17, dt);
        } else {
            this.focus.reset(target);
            this.fold.reset(fold);
        }
    }

    // Project head up onto the view axes. An upside-down ragdoll has no
    // Euler discontinuity here. The mouse still owns the viewing direction.
    fallView(head, yaw, progress, comfort, dt) {
        const weight = comfort * (1 - smoothstep(progress, 0.30, 0.72));
        const cos = Math.cos(yaw), sin = Math.sin(yaw);
        headUp.set(0, 1, 0).applyQuaternion(head);
        this.bank.step(-0.155 * weight * (headUp.x * cos - headUp.z * sin), 12, dt);
        this.nod.step(0.080 * weight * (headUp.x * sin + headUp.z * cos), 13, dt);
    }

    // Record the rendered camera in aim space. On a reversal this is the
    // actual view between perspectives, including the current shoulder lag.
    begin(camera, thirdPerson, reversing) {
        aim.setFromEuler(look.set(this.pitch, this.yaw, 0, 'YXZ')).invert();
        this.startOffset.subVectors(camera.position, this.origin).applyQuaternion(aim);
        this.startRotation.multiplyQuaternions(aim, camera.quaternion);
        if (!reversing) this.distance = this.arm = this.sword = thirdPerson ? 1 : 0;
        this.fromDistance = this.distance;
        this.fromArm = this.arm;
        this.fromSword = this.sword;
    }

    transition(t, toThird, yaw, pitch, origin, face, ideal, rotation, shoulder) {
        const target = toThird ? 1 : 0;
        const travel = smootherstep(t, 0.12, 1);
        this.distance = lerp(this.fromDistance, target, travel);
        this.arm = lerp(this.fromArm, target, smoothstep(t, 0, 0.35));
        this.sword = lerp(this.fromSword, target, smoothstep(t, 0, 1));
        aim.setFromEuler(look.set(pitch, yaw, 0, 'YXZ'));
        if (this.initialized) {
            eyeStart.copy(this.startOffset).applyQuaternion(aim).add(origin);
            ideal.lerpVectors(eyeStart, toThird ? ideal : face, travel);
            // Pass over the trailing scarf on the shoulder side of the hat.
            // Subtract the arc already included in the starting position.
            const arc = shoulderArc(this.distance) - (1 - travel) * shoulderArc(this.fromDistance);
            const side = Math.sign(shoulder || 1) * arc * 1.30;
            ideal.x += side * Math.cos(yaw);
            ideal.z -= side * Math.sin(yaw);
            ideal.y += arc * 0.54;
            rotation.multiplyQuaternions(aim, this.startRotation).slerp(aim, travel);
        } else {
            ideal.lerpVectors(face, ideal, clamp(this.distance, 0, 1));
            rotation.copy(aim);
        }
    }
}
