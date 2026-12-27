// Bits 8–13 in the existing compact flags word. Clients describe intent.
// The validator owns contact, elapsed time, advantage and release.
export const PRESS = 1, DRIVE = 2, TURN = 4, YIELD = 8, UNSTEADY = 16, LEFT = 32;

function leverage(p, other) {
    const intent = p.pressure;
    // A sidestep redirects committed forward pressure, but loses to a
    // planted stance. Diagonal input cannot stack both advantages.
    if (intent & TURN) return (other.pressure & (TURN | DRIVE)) === DRIVE ? 1.60 : -0.45;
    return intent & DRIVE ? 0.88 : 0;
}

function advancing(p, now) {
    return (p.pressure & DRIVE) && !(p.pressure & (TURN | YIELD | UNSTEADY)) &&
        now - p.advanceTime < 160;
}

export class BladePressure {
    constructor() {
        this.sequence = 0;
        this.reset();
    }

    reset() {
        this.a = this.b = null;
        this.active = false;
    }

    // Only called on a validated frontal clash. A simultaneous hit refund
    // alone does not constitute blade contact.
    begin(a, b, now, touching) {
        if (this.active || !touching || !a.isGrounded || !b.isGrounded ||
            now - Math.min(a.lastStateTime, b.lastStateTime) > 240 ||
            Math.abs(a.validPos.y - b.validPos.y) > 1.4) return;
        const left = (a.pressure & (PRESS | YIELD)) === PRESS && now - a.lastSwingTime <= 140;
        const right = (b.pressure & (PRESS | YIELD)) === PRESS && now - b.lastSwingTime <= 140;
        if (!left || !right) {
            if (left && (b.isGuarding || b.isSwinging) && advancing(a, now)) return { pusherId: a.id };
            if (right && (a.isGuarding || a.isSwinging) && advancing(b, now)) return { pusherId: b.id };
            return;
        }
        this.a = a;
        this.b = b;
        this.active = true;
        this.start = this.last = now;
        this.score = (advancing(a, now) ? 0.20 : 0) - (advancing(b, now) ? 0.20 : 0);
        return { id: ++this.sequence };
    }

    advance(now) {
        if (!this.active) return null;
        const a = this.a, b = this.b;
        const delta = Math.max(0, Math.min(100, now - this.last)) * 0.001;
        this.last = Math.max(this.last, now);
        const elapsed = now - this.start;
        const stale = now - Math.min(a.lastStateTime, b.lastStateTime) > 440;
        const separated = !a.isGrounded || !b.isGrounded ||
            Math.abs(a.validPos.y - b.validPos.y) > 1.6 ||
            Math.hypot(a.validPos.x - b.validPos.x, a.validPos.z - b.validPos.z) > 7.2;
        const aOut = (a.pressure & (PRESS | YIELD)) !== PRESS;
        const bOut = (b.pressure & (PRESS | YIELD)) !== PRESS;
        let winnerId = null;
        if (!stale && !separated) {
            if (aOut || bOut) {
                if (aOut !== bOut) winnerId = aOut ? b.id : a.id;
            } else {
                const balance = ((b.pressure & UNSTEADY) - (a.pressure & UNSTEADY)) / UNSTEADY;
                this.score += (leverage(a, b) - leverage(b, a) + 0.36 * balance) * delta;
                if (elapsed < 2150 && Math.abs(this.score) < 0.72) return null;
                if (Math.abs(this.score) >= 0.16) winnerId = this.score > 0 ? a.id : b.id;
            }
        }
        a.lastClashTime = b.lastClashTime = now;
        a.lastSwingTime = b.lastSwingTime = -Infinity;
        this.reset();
        return { type: 'blade_release', id: this.sequence, winnerId };
    }
}
