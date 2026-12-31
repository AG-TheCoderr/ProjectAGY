// One pair of instanced emitters for the arena. The particle system owns
// their pools, frustum checks, update clock and teardown.
export class MotionParticles {
    constructor(system, mobile = false) {
        this.mobile = mobile;
        this.low = mobile;
        this.edge = system.createEmitter({
            name: 'bladeWake', maxParticles: mobile ? 32 : 64,
            shape: { type: 'cone', radius: 0.055, angle: 28 },
            loop: false, emissionRate: 0, duration: 0.30,
            lifetime: [0.13, 0.29], size: [0.035, 0.082], speed: [2.7, 8.4],
            gravity: -3.4, drag: 4.2, collision: false,
            alpha: 0.85, alphaOverLife: [0.85, 1, 0.46, 0],
            sizeOverLife: [1, 0.90, 0.65, 0.1],
            colorOverLife: ['#fff7da', '#d9faff', '#a2d6f2', '#87a6c5'],
            material: { name: 'bladeWake', texture: 'spark', blendMode: 'add', depthTest: true },
            orientation: 'stretch', stretchScale: 0.24, maxStretch: 4, renderLayer: 10
        });
        this.chaff = system.createEmitter({
            name: 'footChaff', maxParticles: mobile ? 20 : 40,
            shape: { type: 'cone', radius: 0.19, angle: 30 },
            loop: false, emissionRate: 0, duration: 0.5,
            lifetime: [0.22, 0.47], size: [0.052, 0.12], speed: [2.4, 5.8],
            rotation: [0, 6.28], rotationSpeed: [-8, 8],
            gravity: -12, drag: 1.7, collision: false,
            alpha: 0.90, alphaOverLife: [0.8, 1, 0.9, 0],
            sizeOverLife: [0.75, 1, 0.87, 0.28],
            colorOverLife: ['#eedb9c', '#b4995b', '#837143', '#654b25'],
            material: { name: 'footChaff', texture: 'streak', blendMode: 'normal', depthTest: true },
            orientation: 'billboard', renderLayer: 9
        });
    }

    // Sample along the swept segment, so a long frame does not leave a
    // cluster at the final tip. The sampler already rejected teleports.
    sweep(sample, count) {
        const emitter = this.edge;
        if (emitter.destroyed) return;
        const tip = sample.tip, dir = sample.direction;
        emitter.setDirection(dir.x, dir.y, dir.z).play();
        for (let i = 0; i < count; i++) {
            const back = sample.distance * (i + 0.5) / count;
            emitter.setPosition(tip.x - dir.x * back, tip.y - dir.y * back, tip.z - dir.z * back);
            emitter.emit(1);
        }
    }

    impact(pos, dir, physics) {
        if (!physics?.grounded || this.chaff.destroyed) return;
        const feet = physics.position;
        if (feet.distanceToSquared(pos) > 81) return;
        const normal = physics.groundNormal;
        const rise = normal?.y > .6 ? ((feet.x-pos.x)*normal.x + (feet.z-pos.z)*normal.z)/normal.y : 0;
        const y = feet.y + rise;
        if (pos.y < y || pos.y > y + 5.4) return;
        this.chaff.setPosition(pos.x, y + .13, pos.z);
        this.chaff.setDirection(dir.x, 1.2, dir.z);
        this.chaff.play().emit(this.low ? 4 : 10);
    }

    step(foot, velocity, groundY) {
        const speed = Math.hypot(velocity.x, velocity.z);
        if (speed < 4 || this.chaff.destroyed) return;
        const count = speed >= 14 ? 5 : 3;
        this.chaff.setPosition(foot.x, groundY + 0.12, foot.z);
        this.chaff.setDirection(-velocity.x / speed, 1.35, -velocity.z / speed);
        this.chaff.play().emit(this.low ? count - 2 : count);
    }
}
