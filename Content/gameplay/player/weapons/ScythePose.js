import { MathUtils } from 'three';
import { STRIKES } from '../../../network/Strikes.js';
import { RELEASE, TURN, CATCH } from '../../../network/ScytheFlight.js';

const { smoothstep } = MathUtils;
const { reap, reap_back: back, reap_slam: slam, reap_throw: cast } = STRIKES;

// Milliseconds, haft yaw/elevation/roll, grip XYZ relative to shoulders,
// pelvis yaw, rib yaw, hinge, weight forward, knee compression, shoulder bank.
// +X is left. The pelvis reverses first, while the edge is still winding up.
const idle = [0, -1.17, .60, -.18, -.11, -.77, .81, .02, -.09, .05, 0, 0, 0];
const rest = move => [move.duration, ...idle.slice(1)];
const across = [0, 1.49, -.14, -.50, .68, -.94, .62, .60, .47, .32, .64, .39, -.21];
const high = [0, -1.57, .65, -3.53, -.71, .09, .69, -.57, -.46, -.07, .49, .14, .19];
const cuts = {
    // Sit over the rear hip, step through and drag a long, descending crescent.
    reap: [
        idle,
        [94, -1.66, .58, -.43, -.48, -.54, .68, -.50, -.25, .09, -.62, .23, .12],
        [158, -2.17, .34, -.45, -.76, -.55, .56, -.38, -.56, .18, -.75, .39, .21],
        [214, -1.76, .18, -.20, -.55, -.62, 1.01, .14, -.36, .25, .22, .33, .08],
        [reap.contact, -.47, -.03, -.08, -.06, -.56, 1.32, .49, .13, .31, .89, .28, -.07],
        [348, 1.16, -.31, -.19, .63, -.87, .86, .71, .49, .38, 1, .44, -.24],
        [reap.link, ...across.slice(1)],
        [536, .95, .21, -.63, .49, -.72, .76, .19, .31, .15, .13, .20, -.13],
        [612, -.63, .75, -.29, -.05, -.67, .89, -.08, -.03, .08, -.12, .06, .02],
        rest(reap)
    ],
    // Roll the edge under at the far hip, then drive up through the ribs.
    reap_back: [
        across,
        [62, 1.86, .05, -2.14, .70, -.66, .62, .37, .57, .39, -.32, .49, -.24],
        [114, 1.68, -.34, -2.89, .53, -.91, .76, -.09, .36, .32, -.12, .52, -.19],
        [back.contact, .43, .10, -3.18, .03, -.47, 1.32, -.43, -.04, .13, .91, .26, .05],
        [268, -1.01, .58, -3.55, -.56, .02, 1.18, -.64, -.29, -.06, 1, .09, .24],
        [back.link, ...high.slice(1)],
        [444, -1.72, .36, -3.04, -.60, -.28, .71, -.34, -.39, .07, .26, .18, .14],
        [523, -1.51, .64, -1.16, -.36, -.56, .88, -.04, -.17, .12, -.14, .11, .05],
        rest(back)
    ],
    // Lift on the rear toes. The hands start down before the head of the
    // weapon does. The knees catch the load, then the haft rebounds.
    reap_slam: [
        high,
        [113, -1.53, 1.20, -2.38, -.77, .35, .74, -.34, -.49, -.11, -.42, .26, .22],
        [231, -.73, 2.03, -1.60, -.41, .94, .94, -.28, -.31, -.29, -.90, .04, .14],
        [302, -.18, 2.12, -1.55, -.20, 1.07, .98, -.03, -.34, -.25, -.48, .03, .08],
        [363, .12, 1.53, -1.56, -.35, .62, 1.30, .27, -.16, .07, .39, .18, .04],
        [slam.contact, .20, .23, -1.57, -.45, -.23, 1.30, .42, .12, .40, .99, .42, -.02],
        [494, .33, -.18, -1.55, -.50, -.46, 1.10, .46, .23, .59, 1.10, .61, -.09],
        [574, .26, .02, -1.53, -.53, -.55, 1.04, .37, .18, .48, .85, .48, -.08],
        [663, .14, -.09, -1.43, -.58, -.65, 1, .15, .07, .39, .47, .41, .01],
        [778, -.97, .42, -.53, -.36, -.75, .83, -.12, -.14, .15, -.20, .13, .13],
        rest(slam)
    ],
    // Sidearm sling, counterbalance with the free hand, then reach for
    // the return and let its momentum pull the shoulder into a second dip.
    reap_throw: [
        idle,
        [96, -1.68, .94, -.59, -.54, -.13, .73, -.52, -.27, -.08, -.53, .19, .12],
        [164, -2.48, .49, -.39, -.89, -.04, .45, -.53, -.58, .02, -.79, .33, .25],
        [225, -1.94, .16, -.11, -.78, -.30, .89, .11, -.39, .18, .16, .31, .14],
        [RELEASE, -.24, .04, -.18, -.27, -.48, 1.26, .57, .26, .32, 1, .32, -.12],
        [RELEASE + 112, 1.25, -.30, -.51, .56, -.89, .82, .83, .50, .36, .85, .38, -.28],
        [TURN, -.82, .45, -.24, -.16, -.62, .83, .02, -.19, .10, .07, .03, .03],
        [CATCH - 165, -1.10, .28, -.18, -.34, -.46, 1.01, -.26, -.23, .08, -.41, .17, .11],
        [CATCH, -.94, .04, -.12, -.36, -.56, 1.03, .18, -.08, .17, .61, .16, .04],
        [CATCH + 82, -1.77, -.13, -.48, -.73, -.89, .57, -.39, -.45, .30, -.57, .46, .24],
        [CATCH + 162, -1.54, .36, -.41, -.41, -.72, .61, -.19, -.28, .14, -.26, .22, .13],
        rest(cast)
    ]
};

// Shape-preserving Hermite tangents keep velocity through contact and
// come to rest at reversals. Compute once, never during a render tick.
for (const keys of Object.values(cuts)) {
    for (let i = 0; i < keys.length; ++i) {
        const key = keys[i], before = keys[i-1], after = keys[i+1];
        key.slope = new Float32Array(key.length);
        if (!before || !after) continue;
        for (let k = 1; k < key.length; ++k) {
            const a = (key[k] - before[k]) / (key[0] - before[0]);
            const b = (after[k] - key[k]) / (after[0] - key[0]);
            if (a * b > 0) key.slope[k] = 2 * a * b / (a + b);
        }
    }
}

export class ScythePose {
    constructor() {
        this.values = new Float32Array(idle);
        this.link = new Float32Array(idle);
        this.reset();
    }

    reset() {
        this.values.set(idle);
        this.link.set(idle);
        this.move = null;
        this.seq = this.stance = this.weight = this.drop = this.shiftX = this.shiftZ = 0;
        this.gait = this.resistance = this.recovery = this.shock = this.kick = 0;
        this.brace = this.plant = this.pivot = this.heelL = this.heelR = 0;
        this.elapsed = Infinity;
        this.lead = -1;
        this.support = 0;
        this.load = this.initialLoad = this.initialWeight = 0;
        this.extension = this.initialExtension = 1;
    }

    contact(blocked) {
        if (!this.move || this.move === cast) return;
        this.elapsed = 0;
        this.shock = blocked ? 1 : this.move === slam ? .84 : this.move === back ? .41 : .55;
    }

    sample(move, age, seq, dt, phys) {
        const v = this.values;
        if (move !== this.move || seq !== this.seq) {
            this.link.set(v);
            this.initialLoad = this.load;
            this.initialWeight = this.weight;
            this.initialExtension = this.extension;
            this.recovery = 0;
            if (move) {
                this.elapsed = Infinity;
                this.lead = move.side;
            }
            this.blendMs = move === back ? (this.link[1] > .75 ? 48 : 126) : 94;
            this.move = move;
            this.seq = seq;
        }
        this.recovery += dt;
        // Resistance travels from the hands to the supporting leg. Keep
        // this local to the pose so a late confirmation never rewinds play.
        this.elapsed += dt * 1000;
        this.resistance = this.shock * smoothstep(this.elapsed, 0, 33) * (1 - smoothstep(this.elapsed, 34, 136));
        this.kick = this.shock * smoothstep(this.elapsed, 16, 72) * (1 - smoothstep(this.elapsed, 73, 195));
        const keys = move && cuts[move.id];
        if (keys) {
            let i = 1;
            while (i < keys.length - 1 && age > keys[i][0]) ++i;
            const a = keys[i-1], b = keys[i], h = b[0] - a[0];
            const t = MathUtils.clamp((age - a[0]) / h, 0, 1);
            const blend = smoothstep(age, 0, this.blendMs);
            const s = t * t * (3 - 2 * t);
            for (let k = 1; k < v.length; ++k) {
                const target = a[k] + (b[k] - a[k]) * s +
                    h * t * (1 - t) * ((1 - t) * a.slope[k] - t * b.slope[k]);
                v[k] = this.link[k] + (target - this.link[k]) * blend;
            }
        } else {
            const f = smoothstep(this.recovery, 0, .175);
            for (let k = 1; k < v.length; ++k) v[k] = this.link[k] + (idle[k] - this.link[k]) * f;
        }
        const speed = phys?.velocity;
        this.gait = speed ? smoothstep(speed.x ** 2 + speed.z ** 2, 36, 289) : 0;
        this.stance = 1;
        const airborne = move === cast ? smoothstep(age, RELEASE + 90, TURN) * (1 - smoothstep(age, CATCH - 245, CATCH - 62)) : 0;
        this.weight = move ? (1 - airborne) * (1 - smoothstep(age, move.duration - 145, move.duration))
            : this.initialWeight * (1 - smoothstep(this.recovery, 0, .175));
        const load = v[10], knee = v[11] + .085 * this.kick;
        this.load = move ? MathUtils.lerp(this.initialLoad, this.lead * load, smoothstep(age, 0, 78)) : this.lead * load;
        // Carry the grip across a link. Moving both palms back to the
        // middle on frame zero would pop the butt through the fighter.
        const reach = move === slam ? smoothstep(age, 616, 713)
            : move?.form === 'cut' ? smoothstep(age, move.contact - 12, move.contact + 35) : 1;
        this.extension = MathUtils.lerp(this.initialExtension, reach, smoothstep(move ? age : this.recovery * 1000, 0, 100));
        this.support = move && age > move.contact * .65 && age < move.contact + 100 ? this.lead : 0;
        this.brace = phys?.grounded === false ? 0 : (1 - this.gait) * (1 - .65 * (phys?.crouchAmount || 0));
        this.drop = knee * this.brace;
        this.shiftX = (.22 * this.load - .09 * v[12]) * this.brace;
        this.shiftZ = (.36 * load - .07 * this.kick) * this.brace;
        this.plant = this.brace * this.weight * (move ? MathUtils.lerp(this.initialWeight, 1, smoothstep(age, 0, 85)) : 1);
        this.pivot = this.brace * (v[7] - idle[7]) * .71;
        this.heelL = this.brace * Math.max(0, -this.load);
        this.heelR = this.brace * Math.max(0, this.load);
    }

    apply(name, e) {
        const v = this.values, step = this.brace * this.load;
        const turn = v[7], shift = this.brace * (.19 + .66 * v[11]);
        const bend = v[9] - .11 * this.kick;
        const twist = v[8] + .13 * this.lead * this.resistance;
        switch (name) {
            case 'pelvis': e[0] += .14 * bend; e[1] += turn; e[2] -= .14 * turn; break;
            case 'spine': e[0] += bend; e[1] += twist; e[2] += v[12]; break;
            case 'head': e[0] -= .81 * bend; e[1] -= .78 * (turn + twist); e[2] -= .66 * v[12]; break;
            case 'thighL': e[0] -= shift + .33 * step; e[1] -= .55 * turn; e[2] += .35 * shift; break;
            case 'thighR': e[0] -= shift - .33 * step; e[1] -= .55 * turn; e[2] -= .35 * shift; break;
            case 'shinL': e[0] += 1.56 * shift + .21 * step; break;
            case 'shinR': e[0] += 1.56 * shift - .21 * step; break;
            case 'footL': e[0] += .35 * this.heelL - .56 * shift; e[1] -= .28 * turn; break;
            case 'footR': e[0] += .35 * this.heelR - .56 * shift; e[1] -= .28 * turn; break;
        }
    }
}
