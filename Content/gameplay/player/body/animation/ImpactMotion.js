// A finite impulse passes out from the struck joint. Evaluate on the same
// pose clock as CombatFlow, including hit-stop. Two slots let the previous
// recovery continue under a fast follow-up without growing a queue.
const LIFE = 0.74;
const ramp = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
function pulse(t, attack, duration) {
    if (t <= 0 || t >= duration) return 0;
    return ramp(t / attack) * (1 - ramp((t - attack) / (duration - attack)));
}

class Reaction {
    constructor() { this.age = LIFE; }

    start(hit, dir, yaw) {
        this.age = 0;
        const sin = Math.sin(yaw), cos = Math.cos(yaw);
        this.back = -dir.x * sin - dir.z * cos;
        this.lateral = dir.x * cos - dir.z * sin;
        this.side = hit.side;
        this.leg = hit.zone === 'shin' || hit.zone === 'thigh';
        this.hip = hit.zone === 'hip';
        this.arm = hit.zone === 'arm' || hit.zone === 'shoulder' || hit.blocked;
        this.head = hit.zone === 'head';
        this.fold = hit.zone === 'ribs' || this.hip;
        this.throw = hit.thrown;
        this.power = hit.blocked ? 0.24 : hit.defended ? 0.38 : hit.broken ? 1.18 :
            hit.critical ? 1.12 : Math.min(1, 0.5 + hit.damage * 0.018);
        this.turn = this.lateral * 0.64 + this.back * hit.lateral;
        this.near = this.ribs = this.jaw = this.pelvis = this.far = this.brace = this.flight = 0;
    }

    advance(dt, scale, grounded) {
        const t = this.age = Math.min(LIFE, this.age + dt);
        const force = this.power * scale;
        const chestAt = this.leg ? 0.091 : this.arm ? 0.041 : this.head ? 0.036 : this.hip ? 0.048 : 0;
        const hipAt = this.hip ? 0 : this.leg ? 0.045 : chestAt + 0.042;
        const reach = this.throw ? 0.52 : 0.34;
        this.near = force * pulse(t, 0.039, 0.26);
        this.ribs = force * (pulse(t - chestAt, 0.065, reach) - 0.21 * pulse(t - 0.32, 0.1, 0.37));
        this.jaw = force * pulse(t - (this.head ? 0 : chestAt + 0.046), 0.054, 0.37);
        this.pelvis = force * pulse(t - hipAt, 0.078, reach);
        this.far = force * pulse(t - chestAt - 0.057, 0.084, 0.48);
        this.brace = force * pulse(t - hipAt - 0.036, 0.085, 0.49);
        this.flight = this.throw ? force * pulse(t - 0.047, 0.12, 0.55) * (grounded ? 0.45 : 1) : 0;
    }

    apply(name, v) {
        const side = name.endsWith('L') ? 1 : -1;
        const struck = side === this.side;
        const back = this.back, twist = this.turn;
        switch (name) {
            case 'uarmL': case 'uarmR': {
                const local = this.arm && struck ? this.near : this.far;
                v[0] += back * (this.arm && struck ? 0.72 : 0.28) * local - 0.35 * this.flight;
                v[2] += side * (0.44 * local + 0.63 * this.flight);
                v[1] += 0.28 * twist * local;
                break;
            }
            case 'farmL': case 'farmR':
                v[0] += 0.45 * (this.arm && struck ? this.near : this.far) - 0.22 * this.flight;
                break;
            case 'head':
                v[0] += (this.fold ? 0.27 : this.head ? -0.53 : -0.19) * back * this.jaw;
                v[1] += (0.44 * twist + (this.head ? 0.28 * this.side : 0)) * this.jaw;
                v[2] -= 0.27 * this.lateral * this.jaw;
                break;
            case 'spine':
                v[0] += back * ((this.fold ? 0.47 : -0.27) * this.ribs - 0.26 * this.flight);
                v[1] += 0.55 * twist * this.ribs;
                v[2] -= (this.lateral * 0.34 + this.side * (this.arm ? 0.18 : 0.06)) * this.ribs;
                break;
            case 'pelvis':
                v[0] -= 0.14 * back * this.pelvis;
                v[1] += 0.24 * twist * this.pelvis;
                v[2] += (this.leg ? 0.21 * this.side : -0.14 * this.lateral) * this.pelvis;
                break;
            case 'thighL': case 'thighR':
                v[0] += this.leg && struck ? 0.49 * back * this.near : -0.16 * this.brace;
                v[0] -= (struck ? 0.76 : 0.31) * this.flight;
                v[2] += side * 0.13 * this.brace;
                break;
            case 'shinL': case 'shinR':
                v[0] += (this.leg && struck ? 0.72 * this.near : 0.34 * this.brace) +
                    (struck ? 0.46 : 0.91) * this.flight;
                break;
        }
    }
}

export class ImpactMotion {
    constructor() {
        this.a = new Reaction();
        this.b = new Reaction();
        this.reset();
    }
    reset() {
        this.a.age = this.b.age = LIFE;
        this.active = false;
    }
    start(hit, dir, yaw = 0) {
        const old = this.b;
        this.b = this.a;
        this.a = old;
        this.a.start(hit, dir, yaw);
        this.active = true;
    }
    update(dt, firstPerson, grounded) {
        const scale = (firstPerson ? 0.52 : 1) * (globalThis.window?.combatJuice?.reduced ? 0.62 : 1);
        if (this.a.age < LIFE) this.a.advance(dt, scale, grounded);
        if (this.b.age < LIFE) this.b.advance(dt, scale * 0.58, grounded);
        this.active = this.a.age < LIFE || this.b.age < LIFE;
    }
    apply(name, v) {
        if (this.b.age < LIFE) this.b.apply(name, v);
        if (this.a.age < LIFE) this.a.apply(name, v);
    }
}
