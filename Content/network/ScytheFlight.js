import { segmentToSegmentDistance } from './Contact.js';
import { STRIKES, CAST_RELEASE as RELEASE, CAST_TURN as TURN, CAST_CATCH as CATCH } from './Strikes.js';

// Shared by the local rig, practice targets, remote rig and both referees.
// Milliseconds from the initiating press, independent of rendering rate.
const cast = STRIKES.reap_throw;
export { RELEASE, TURN, CATCH };
const CATCH_HEIGHT = 3.42;
// Keep a single contact when the blade lingers at the far turn.
const PASS_GAP = (CATCH - RELEASE) * .29;
const axis = { x: 0, y: 0, z: 0 }, cap = { x: 0, y: 0, z: 0 };
const point = () => ({ x: 0, y: 0, z: 0 });

export class ScytheFlight {
    constructor() {
        this.from = point();
        this.to = point();
        this.start = point();
        this.center = point();
        this.reset();
    }

    reset() {
        this.live = false;
        this.hits = 0;
        this.range = 1;
        this.lastHit = -Infinity;
        this.age = RELEASE;
    }

    launch(feet, yaw, pitch, range = 1) {
        this.reset();
        this.live = true;
        this.yaw = yaw;
        this.sin = Math.sin(yaw);
        this.cos = Math.cos(yaw);
        const angle = Number.isFinite(pitch) ? Math.max(-0.48, Math.min(0.6, pitch)) : 0;
        this.rise = Math.sin(angle);
        this.run = Math.cos(angle);
        this.range = Number.isFinite(range) ? Math.min(1, Math.max(0, range)) : 1;
        this.start.x = feet.x + this.sin * 1.25 - this.cos * 0.32;
        this.start.y = feet.y + cast.height;
        this.start.z = feet.z + this.cos * 1.25 + this.sin * 0.32;
        Object.assign(this.to, this.start);
    }

    // Elliptical path. Ease around the far tip, then bend the inside arc
    // into the current hand. Camera turns never steer a released blade.
    sample(out, age, feet, yaw) {
        const back = age > TURN;
        const t = back ? Math.min(1, (age - TURN) / (CATCH - TURN))
            : Math.max(0, (age - RELEASE) / (TURN - RELEASE));
        const u = back ? Math.cos(t * Math.PI * .5) : Math.sin(t * Math.PI * .5);
        const distance = (cast.reach - 1.25) * this.range * u;
        const curve = Math.sin(Math.PI * t) * this.range;
        const across = (back ? -1.16 : 1.04) * curve;
        out.x = this.start.x + this.sin * distance * this.run + this.cos * across;
        // Launch at shoulder height, float over the crest, then drop
        // into a waist-high catch. Vertical velocity is smooth at TURN.
        out.y = this.start.y + distance * this.rise + .48 * Math.sin(Math.PI * u) * this.range;
        out.z = this.start.z + this.cos * distance * this.run - this.sin * across;
        if (back) {
            const follow = t * t * (3 - 2 * t);
            out.x += (feet.x + Math.sin(yaw) * 1.12 - Math.cos(yaw) * .50 - this.start.x) * follow;
            out.y += (feet.y + CATCH_HEIGHT - this.start.y) * follow;
            out.z += (feet.z + Math.cos(yaw) * 1.12 + Math.sin(yaw) * .50 - this.start.z) * follow;
        }
        return out;
    }

    advance(age, feet, yaw) {
        if (!this.live || age <= this.age || this.age >= CATCH) return false;
        const previous = this.age;
        this.age = Math.min(age, CATCH);
        Object.assign(this.from, this.to);
        this.sample(this.to, this.age, feet, yaw);
        this.leg = previous < TURN ? 1 : 2;
        // Never connect two distant samples through a blink or a stalled tab.
        const a = this.from, b = this.to;
        const gap = this.age - previous;
        return gap <= 140 && Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) <= gap * .115 + 1.5;
    }

    touches(pos, height, radius, hit) {
        if ((this.hits & this.leg) || this.age - this.lastHit < PASS_GAP) return false;
        axis.x = cap.x = pos.x;
        axis.z = cap.z = pos.z;
        axis.y = pos.y + .35;
        cap.y = pos.y + Math.max(.35, height - .28);
        return segmentToSegmentDistance(this.from, this.to, axis, cap, hit) <= radius + .82;
    }

    mark(blocked) {
        this.hits |= blocked ? 3 : this.leg;
        this.lastHit = this.age;
    }
}
