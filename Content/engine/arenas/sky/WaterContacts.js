import { Vector3 } from 'three';
import { DEPTH } from './ShrineLayout.js';

// One history per fighter. All positions come from the displayed pose, including
// remote interpolation. Only the wet portion of a moving edge stamps the lake.
export class WaterContacts {
    constructor(burst) {
        this.burst = burst;
        this.last = new Vector3();
        this.tip = new Vector3();
        this.previous = new Vector3();
        this.reset();
    }

    reset() {
        this.tracking = false;
        this.down = false;
        this.ground = true;
        this.vy = 0;
        this.plant = null;
        this.lastStep = this.lastWake = this.lastCut = -1;
        this.edge = null;
    }

    step(time, pos, velocity, brake) {
        if (!pos || pos.y > DEPTH + .42) return false;
        if (time - this.lastStep < .068) return true;
        this.lastStep = time;
        const speed = Math.hypot(velocity.x, velocity.z);
        const power = brake ? .94 : Math.min(.96, .36 + speed * .015);
        const k = (brake ? 1 : -1) * Math.min(.18, 5 / Math.max(1, speed));
        this.burst(pos.x, pos.z, power, velocity.x * k, velocity.z * k);
        return true;
    }

    sample(time, feet, velocity, grounded, down, anim, sword, hook, reduced) {
        if (this.tracking && (time - this.time > .15 || this.last.distanceToSquared(feet) > 36)) this.reset();
        const wet = feet.y <= DEPTH + .25;
        const dx = feet.x - this.last.x, dz = feet.z - this.last.z;
        const speed = Math.hypot(velocity.x, velocity.z);
        const k = Math.min(.16, 4 / Math.max(1, speed));
        if (this.tracking && down && !this.down && wet) {
            this.burst(feet.x, feet.z, 1.92, velocity.x * k, velocity.z * k);
        } else if (this.tracking && wet && !this.ground && grounded && this.vy < -3) {
            this.burst(feet.x, feet.z, Math.min(2.1, .95 - this.vy * .033), velocity.x * k, velocity.z * k);
        } else if (!reduced && this.tracking) {
            const dodge = anim?.actionPoseType === 'sidestep' || anim?.actionPoseType === 'dodge_roll';
            if (!grounded && this.ground && this.last.y < DEPTH + .25 && velocity.y > 3) {
                this.burst(this.last.x, this.last.z, .82, -velocity.x * k, -velocity.z * k);
            } else if (wet && (grounded || down) && (dodge || down || speed > 12) &&
                time - this.lastWake >= (dodge || down ? .064 : .109) && dx * dx + dz * dz > .001) {
                const distance = Math.hypot(dx, dz);
                const x = dx / distance, z = dz / distance;
                const force = dodge || down ? .69 : .32;
                this.burst(feet.x - x * .52, feet.z - z * .52, force, -x * 4, -z * 4, x * .47, z * .47);
                this.lastWake = time;
            }
        }
        this.time = time;
        this.last.copy(feet);
        this.tracking = true;
        this.vy = velocity.y;
        this.ground = grounded;
        this.down = down;

        const hands = anim?.unarmed;
        const move = hands?.move;
        let node, seq;
        if (reduced || down) {
            this.edge = null;
            return;
        }
        // The planted leg pushes water sideways as weight transfers. Keep
        // the elevated kicking foot out of the step emitter.
        if (!move) this.plant = null;
        else if (wet && grounded && this.plant !== hands.seq && hands.poseAge >= move.contact * .58 &&
            hands.poseAge < move.contact + 64 && anim.skeleton) {
            this.plant = hands.seq;
            const bones = anim.skeleton.bones;
            const foot = move.side > 0 ? bones.footR : bones.footL;
            foot.getWorldPosition(this.tip);
            if (this.tip.y < DEPTH + .52 && time - this.lastStep > .092) {
                this.lastStep = time;
                this.burst(this.tip.x, this.tip.z, move.kick ? .6 : .41,
                    (this.tip.x - feet.x)*3, (this.tip.z - feet.z)*3);
            }
        }
        if (hook?.arc.count) {
            // The belly can skim the lake even when the hook is turned up.
            node = hook.edge[1].y < hook.edge[2].y ? hook.edge[1] : hook.edge[2];
            this.tip.copy(node);
            seq = hook.seq;
        } else if (sword) {
            node = sword;
            sword.getWorldPosition(this.tip);
            seq = anim?.tpAttackSeq;
        } else if (move?.kick && Math.abs(hands.poseAge - move.contact) < 118) {
            const bones = anim.skeleton.bones;
            node = move.side > 0 ? bones.footL : bones.footR;
            node.localToWorld(this.tip.set(0, -.06, .26));
            seq = hands.seq;
        } else {
            this.edge = null;
            return;
        }
        this.sweep(time, node, seq);
    }

    sweep(time, node, seq) {
        const a = this.previous, b = this.tip;
        const waterline = DEPTH + .18;
        if (node === this.edge && seq === this.seq && time - this.lastCut >= .038 &&
            Math.min(a.y, b.y) < waterline && a.distanceToSquared(b) < 25) {
            const entry = a.y <= waterline ? 0 : (a.y - waterline) / (a.y - b.y);
            const exit = b.y <= waterline ? 1 : (waterline - a.y) / (b.y - a.y);
            const dx = b.x - a.x, dz = b.z - a.z;
            const dist = Math.hypot(dx, dz);
            if (dist * (exit - entry) > .12 || (entry > 0 && a.y - b.y > .08)) {
                const mid = (entry + exit) * .5, half = (exit - entry) * .5;
                const force = Math.min(1.08, .56 + .24 * dist + .14 * Math.abs(a.y - b.y));
                const push = Math.min(6, 4.2 / Math.max(.01, dist));
                this.burst(a.x + dx * mid, a.z + dz * mid, force, dx * push, dz * push, dx * half, dz * half);
                this.lastCut = time;
            }
        }
        this.edge = node;
        this.seq = seq;
        a.copy(b);
    }
}
