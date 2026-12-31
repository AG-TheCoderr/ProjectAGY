import { MathUtils } from 'three';
import { STRIKES } from '../../../network/Strikes.js';
import { RELEASE, TURN, CATCH } from '../../../network/ScytheFlight.js';

const { smoothstep } = MathUtils;
const { reap, reap_back: back, reap_slam: slam, reap_throw: cast, reap_dive: dive } = STRIKES;

// Milliseconds, haft yaw/elevation/roll, grip XYZ relative to shoulders,
// pelvis yaw, rib yaw, hinge, weight forward, knee compression, shoulder bank.
// +X is left. The pelvis reverses first, while the edge is still winding up.
const idle = [0, -1.17, .60, -.18, -.11, -.77, .81, .02, -.09, .05, 0, 0, 0];
const rest = move => [move.duration, ...idle.slice(1)];
const across = [0, 2.06, -.09, -.49, 1.09, -.91, .47, .87, .59, .31, .71, .43, -.26];
const high = [0, -2.12, .61, -3.58, -1.07, .15, .42, -.80, -.55, -.14, .57, .09, .25];
const cuts = {
    // The hips leave the back foot while the hook still points behind it.
    // Open the arms through the cut and carry the head past the far hip.
    reap: [
        idle,
        [85, -1.83, .67, -.48, -.70, -.34, .62, -.63, -.34, .03, -.62, .21, .15],
        [148, -2.58, .43, -.34, -1.12, -.46, .34, -.53, -.71, .15, -.92, .43, .24],
        [198, -2.09, .21, -.19, -.98, -.54, .91, .05, -.57, .22, .07, .36, .15],
        [reap.contact, -.48, -.04, -.09, -.12, -.47, 1.52, .57, .14, .29, .93, .25, -.08],
        [344, 1.09, -.29, -.13, .81, -.80, 1.15, .86, .50, .41, 1.06, .42, -.22],
        [400, 1.88, -.24, -.26, 1.15, -.96, .59, .96, .61, .39, .95, .48, -.31],
        [reap.link, ...across.slice(1)],
        [519, 1.39, .23, -.76, .77, -.69, .93, .36, .43, .19, .21, .26, -.19],
        [602, -.48, .92, -.46, -.11, -.43, 1.01, -.12, -.04, .04, -.21, .09, .06],
        rest(reap)
    ],
    // Turn the hook under at full extension. Drop over the lead knee,
    // then drive the diagonal return with the opposite hip and stand tall.
    reap_back: [
        across,
        [76, 2.48, .12, -1.76, 1.10, -.43, .44, .64, .72, .33, -.34, .45, -.27],
        [132, 2.13, -.31, -2.85, .99, -.86, .72, .22, .58, .43, -.50, .59, -.30],
        [183, 1.63, -.43, -3.04, .67, -1.01, 1.08, -.19, .41, .36, .05, .51, -.21],
        [back.contact, .45, .09, -3.20, .05, -.46, 1.53, -.52, -.12, .14, .94, .23, .04],
        [337, -1.23, .62, -3.52, -.87, .13, 1.01, -.84, -.42, -.11, 1.04, .06, .27],
        [back.link, ...high.slice(1)],
        [519, -1.86, .31, -2.94, -.86, -.27, .68, -.47, -.51, .08, .19, .24, .19],
        [605, -1.43, .70, -.84, -.36, -.56, .88, -.03, -.19, .13, -.17, .12, .07],
        rest(back)
    ],
    // Wrap up from the outside shoulder. The hands start down before the
    // head of the weapon does. Sink into the plant, rebound, then unwind.
    reap_slam: [
        high,
        [102, -2.26, 1.07, -2.54, -1.04, .43, .57, -.58, -.62, -.07, -.49, .34, .29],
        [228, -1.01, 2.12, -1.63, -.56, 1.03, .94, -.46, -.39, -.32, -.96, .04, .19],
        [291, -.33, 2.29, -1.52, -.21, 1.23, .91, -.06, -.43, -.30, -.52, .01, .13],
        [355, .09, 1.65, -1.54, -.34, .76, 1.39, .31, -.22, .04, .42, .14, .08],
        [slam.contact, .20, .23, -1.57, -.45, -.23, 1.39, .48, .14, .43, 1, .44, -.03],
        [494, .34, -.18, -1.55, -.50, -.46, 1.10, .53, .27, .64, 1.12, .69, -.12],
        [574, .29, .07, -1.53, -.53, -.55, 1.04, .45, .22, .49, .86, .51, -.10],
        [663, .14, -.09, -1.43, -.58, -.65, 1, .15, .07, .39, .47, .41, .01],
        [778, -.97, .42, -.53, -.36, -.75, .83, -.12, -.14, .15, -.20, .13, .13],
        rest(slam)
    ],
    // Lift outside the right shoulder. The hips and lead knee open first,
    // the hook hangs back, then the hands drive diagonally over the knee.
    reap_dive: [
        idle,
        [73, -1.88, .50, -.56, -.75, -.13, .71, -.28, -.48, .17, -.31, .12, .14],
        [149, -2.45, .90, -1.26, -1.25, .57, .50, -.39, -.85, -.06, -.62, .22, .30],
        [217, -1.14, 2.13, -1.42, -.76, 1.21, .78, -.22, -.81, -.35, -.81, .20, .27],
        [265, -.57, 2.28, -1.32, -.28, 1.19, .95, .04, -.53, -.23, -.26, .09, .08],
        [304, -.17, 1.38, -1.40, -.36, .57, 1.43, .43, -.21, .21, .59, .21, -.08],
        [dive.contact, .18, .13, -1.45, -.47, -.34, 1.40, .65, .14, .57, 1.05, .48, -.20],
        [405, .54, -.24, -1.31, -.39, -.65, 1.10, .77, .34, .77, 1.19, .77, -.33],
        [486, .89, -.22, -1.10, .22, -.89, 1.02, .69, .51, .62, .93, .67, -.29],
        [594, 1.27, .06, -.79, .72, -.80, .94, .38, .42, .37, .43, .38, -.13],
        [728, -.70, .58, -.48, -.14, -.46, .99, -.16, -.02, .09, -.14, .13, .09],
        rest(dive)
    ],
    // Pendulum into the right shoulder. Sit over the rear leg, turn the
    // hips ahead of the ribs, then drive up and over the planted left leg.
    reap_throw: [
        idle,
        [128, -.65, .03, -.36, -.24, -.94, 1.14, .24, .09, .17, .26, .17, -.08],
        [236, -1.64, -.23, -.25, -.86, -.76, .94, -.44, -.26, .32, -.51, .37, .13],
        [342, -2.54, .16, -.19, -1.13, -.12, .32, -.83, -.61, .14, -.96, .54, .29],
        [418, -2.78, .43, -.28, -.95, .31, .12, -.47, -.77, -.12, -.88, .57, .24],
        [490, -2.19, .38, -.16, -.94, .34, .61, .24, -.53, -.18, .17, .29, .12],
        [RELEASE, -.48, .14, -.10, -.36, .14, 1.54, .74, .24, .04, .97, .055, -.16],
        [RELEASE + 114, 1.47, -.18, -.47, .69, -.59, 1.04, .98, .57, .41, 1.04, .35, -.32],
        [RELEASE + 292, .42, .02, -.42, .29, -.77, .81, .46, .31, .27, .51, .26, -.18],
        [TURN, -.82, .45, -.24, -.16, -.62, .83, .02, -.19, .10, .07, .03, .03],
        [CATCH - 208, -1.15, .31, -.18, -.41, -.43, 1.04, -.31, -.25, .07, -.42, .20, .14],
        [CATCH, -.94, .04, -.12, -.36, -.56, 1.03, .22, -.08, .16, .65, .15, .04],
        [CATCH + 102, -1.93, -.14, -.46, -.83, -.96, .50, -.41, -.51, .34, -.63, .51, .27],
        [CATCH + 213, -1.62, .36, -.41, -.45, -.72, .61, -.21, -.29, .15, -.27, .21, .13],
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
        this.support = this.touchdown = 0;
        this.pushOff = this.checkStep = this.flightPose = this.extendLeg = 0;
        this.load = this.initialLoad = this.initialWeight = 0;
        this.extension = this.initialExtension = 1;
    }

    contact(blocked) {
        if (!this.move || this.move === cast) return;
        this.elapsed = 0;
        this.shock = blocked ? 1 : this.move === slam || this.move === dive ? .84 : this.move === back ? .41 : .55;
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
                this.lead = move === cast ? 1 : move.side;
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
        const airborne = move === cast ? smoothstep(age, RELEASE + 120, RELEASE + 475) * (1 - smoothstep(age, CATCH - 305, CATCH - 86)) : 0;
        this.weight = move ? (1 - airborne) * (1 - smoothstep(age, move.duration - 145, move.duration))
            : this.initialWeight * (1 - smoothstep(this.recovery, 0, .175));
        const load = v[10], knee = v[11] + .085 * this.kick;
        this.load = move ? MathUtils.lerp(this.initialLoad, this.lead * load, smoothstep(age, 0, 78)) : this.lead * load;
        // Carry the grip across a link. Moving both palms back to the
        // middle on frame zero would pop the butt through the fighter.
        const reach = move === dive ? smoothstep(age, 276, 355) : move === slam ? smoothstep(age, 616, 713)
            : move?.form === 'cut' ? smoothstep(age, move.contact - 12, move.contact + 35) : 1;
        this.extension = MathUtils.lerp(this.initialExtension, reach, smoothstep(move ? age : this.recovery * 1000, 0, 100));
        const phase = move ? age / move.contact : 0;
        const after = move ? age - move.contact : 0;
        this.support = phase > .54 && after < (move === dive ? 155 : 100) ? this.lead : 0;
        this.touchdown = this.support ? smoothstep(phase, .54, move === cast ? .76 : .97) : 0;
        this.brace = phys?.grounded === false ? 0 : (1 - this.gait) * (1 - .65 * (phys?.crouchAmount || 0));
        // Open the stride during the windup. The back foot only gathers
        // after the blade has gone through, leaving one planted support.
        this.pushOff = this.brace * smoothstep(phase, .07, .42) * (1 - smoothstep(after, 12, 158));
        this.checkStep = this.brace * smoothstep(after, 37, 145) * (1 - smoothstep(after, 218, 349));
        const air = move === dive && phys?.grounded === false ? smoothstep(age, 0, 97) * (1 - smoothstep(after, 45, 152)) : 0;
        this.flightPose = MathUtils.lerp(this.flightPose, air, 1 - Math.exp(-40 * dt));
        this.extendLeg = move === dive ? smoothstep(age, 221, 388) : 0;
        this.drop = knee * this.brace * (move === dive ? .78 : 1);
        this.shiftX = (.22 * this.load - .09 * v[12]) * this.brace;
        this.shiftZ = (.36 * load - .07 * this.kick) * this.brace;
        this.plant = this.brace * this.weight * (move ? MathUtils.lerp(this.initialWeight, 1, smoothstep(age, 0, 85)) : 1);
        this.pivot = this.brace * (v[7] - idle[7]) * .71;
        this.heelL = this.brace * Math.max(0, -this.load) * (1 + .42 * this.pushOff);
        this.heelR = this.brace * Math.max(0, this.load) * (1 + .42 * this.pushOff);
    }

    apply(name, e) {
        const v = this.values, step = this.brace * this.load;
        const turn = v[7], shift = this.brace * (.19 + .66 * v[11]);
        const bend = v[9] - .11 * this.kick;
        const twist = v[8] + .13 * this.lead * this.resistance;
        // Fold the trailing shin under the hips. Reach the other heel
        // ahead just before landing, then yield to the terrain stepper.
        if (this.flightPose > .001) {
            const a = this.flightPose, f = this.extendLeg;
            switch (name) {
                case 'thighR': e[0] += (-1.78 + .99 * f - e[0]) * a; e[2] -= .20 * a; break;
                case 'shinR': e[0] += (1.39 - 1.00 * f - e[0]) * a; break;
                case 'footR': e[0] += (.38 - .32 * f - e[0]) * a; break;
                case 'thighL': e[0] += (.12 + .15 * f - e[0]) * a; e[2] += .22 * a; break;
                case 'shinL': e[0] += (1.67 - 1.03 * f - e[0]) * a; break;
                case 'footL': e[0] += (.62 - .27 * f - e[0]) * a; break;
            }
        }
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
