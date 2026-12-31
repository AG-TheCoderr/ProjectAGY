import { Vector4 } from 'three';

const delta = new Vector4();

// Track the orientation which actually reached the character. The normal
// animator stores Euler angles before the wrist and ankle targets are solved.
// Crossing a combo boundary must carry the solved rotation and velocity too.
class Joint {
    constructor() {
        this.rotation = new Vector4();
        this.velocity = new Vector4(0, 0, 0, 0);
    }

    follow(bone, dt, omega) {
        const q = bone.quaternion;
        const x = this.rotation, v = this.velocity;
        if (!omega) {
            x.copy(q);
            v.set(0, 0, 0, 0);
            return;
        }
        // Pick the nearest quaternion hemisphere before taking the error.
        // Exact critically damped spring for a fixed target over this step.
        const e = Math.exp(-omega * dt);
        delta.copy(q);
        if (delta.dot(x) < 0) delta.negate();
        delta.sub(x);
        x.addScaledVector(delta, 1 - (1 + omega * dt) * e).addScaledVector(v, dt * e).normalize();
        v.multiplyScalar((1 - omega * dt) * e).addScaledVector(delta, omega * omega * dt * e);
        v.addScaledVector(x, -v.dot(x));
        q.set(x.x, x.y, x.z, x.w);
    }
}

export class UnarmedBlend {
    constructor() {
        this.pelvis = new Joint();
        this.spine = new Joint();
        this.head = new Joint();
        this.uarmL = new Joint();
        this.uarmR = new Joint();
        this.farmL = new Joint();
        this.farmR = new Joint();
        this.thighL = new Joint();
        this.thighR = new Joint();
        this.shinL = new Joint();
        this.shinR = new Joint();
        this.reset();
    }

    reset() {
        this.ready = false;
        this.previous = null;
        this.opener = false;
        this.drive = 0;
    }

    // Hips lead, then ribs, then the guard. Close the lag on the striking
    // side by contact. The opposite side keeps its slower counterbalance.
    torso(b, pose, dt) {
        const m = pose.move;
        const phase = m ? pose.poseAge / m.contact : 0;
        const inTime = Math.min(1, Math.max(0, (phase - 0.32) / 0.62));
        const outTime = m ? Math.max(0, 1 - (pose.poseAge - m.contact) / 118) : 0;
        const drive = inTime * inTime * Math.min(1, outTime) * (1 - pose.correction);
        this.drive = drive;
        // On an opener show the pressure from the planted boot early.
        // Within a chain the outgoing turn already supplies the preload.
        if (m !== this.previous) {
            this.opener = !!m && !this.previous;
            this.previous = m;
        }
        const load = this.opener ? Math.max(0, 1 - phase * phase * 2) : 0;
        const rate = this.ready ? 1 + 1.42 * load : 0;
        this.pelvis.follow(b.pelvis, dt, rate * (78 + 88 * drive));
        this.spine.follow(b.spine, dt, rate * (63 + 88 * drive));
        this.head.follow(b.head, dt, rate * (54 + 56 * drive));
    }

    limbs(b, pose, dt) {
        const m = pose.move;
        const rate = this.ready ? 1 : 0;
        const left = m?.side > 0 ? this.drive : 0;
        const right = m?.side < 0 ? this.drive : 0;
        const strike = m?.kick ? 24 : m?.form === 'backfist' ? 30 : 89;
        const armL = rate * (62 + strike * left);
        const armR = rate * (62 + strike * right);
        this.uarmL.follow(b.uarmL, dt, armL);
        this.uarmR.follow(b.uarmR, dt, armR);
        this.farmL.follow(b.farmL, dt, armL);
        this.farmR.follow(b.farmR, dt, armR);
        // A high kick first seen at contact needs room to clear the floor
        // even when the packet has already skipped the entire chamber.
        const snap = m?.form === 'snap';
        // A linked snap can start while the support hip is still
        // pivoting out of a flank. Soften only the chamber, then catch
        // up on the same extension clock as a straight approach.
        const gather = snap && m.stage ? Math.min(1, Math.abs(pose.aim) * 3) * (1 - this.drive) : 0;
        const legRate = pose.correction ? 42 : snap && m.stage ? 57 - 12 * gather : 72;
        const extend = m?.kick && !pose.correction ? (snap ? 83 : 115) : 0;
        const legL = rate * (legRate + extend * left);
        const legR = rate * (legRate + extend * right);
        // The support foot can still be catching a turn when the next
        // round kick lifts. Ease the striking knee into its chamber and
        // recover full extension speed at contact.
        const chamber = m?.form === 'round' && m.stage && !pose.correction ? .84 + .16 * this.drive : 1;
        const kneeL = m?.side > 0 ? legL * chamber : legL;
        const kneeR = m?.side < 0 ? legR * chamber : legR;
        this.thighL.follow(b.thighL, dt, kneeL);
        this.thighR.follow(b.thighR, dt, kneeR);
        this.shinL.follow(b.shinL, dt, kneeL);
        this.shinR.follow(b.shinR, dt, kneeR);
        this.ready = true;
    }
}
