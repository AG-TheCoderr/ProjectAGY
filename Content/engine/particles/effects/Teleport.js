/**
 * Teleport.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * Two-sided warp effect: everything collapses INTO the departure point, then
 * everything bursts OUT OF the arrival point a beat later.
 *
 * Departure (t = 0)          Arrival (t = `delay`)
 *   • imploding motes          • expanding ring
 *   • collapsing ring          • rising column
 *   • vertical column          • flash
 *   • flash                    • kicked-up dust
 *
 * Usage:
 * ```js
 * const warp = new Teleport(system);
 * warp.fire(player.position, destination, { color: '#7cc7ff', delay: 0.22 });
 * ```
 *
 * @module particle/effects/Teleport
 */

import { EffectBase } from './EffectBase.js';
import { TAU } from '../ParticleMath.js';

export class Teleport extends EffectBase {
    static effectName = 'teleport';
    static defaultOptions = {
        autoPlay: false,
        autoDestroy: true,
        delay: 0.22,
        radius: 1.2,
        color: null,
        dust: true,
    };

    _build(options) {
        const delay = options.delay ?? 0.22;
        const radius = options.radius ?? 1.2;

        /* ------------------------- departure ------------------------- */

        this.inMotes = this.addEmitter('teleport', {
            name: 'teleport_in_motes',
            shape: { type: 'ring', radius: radius * 0.75, radius2: radius * 1.15 },
            forceFields: [{ type: 'attract', follow: true, radius: radius * 2.2, strength: 30, falloff: 1.35 }],
        }, 'teleport_in_motes');
        this.inMotes.clearBursts();

        this.inRing = this.addEmitter({
            name: 'teleport_in_ring',
            shape: { type: 'ring', radius: radius * 1.5, radius2: radius * 1.8, arc: 360 },
            emissionRate: 0,
            duration: 0.55,
            loop: false,
            maxParticles: 128,
            lifetime: [0.22, 0.4],
            speed: [radius * 2.2, radius * 3.4],
            size: [0.05, 0.12],
            rotation: [0, TAU],
            alpha: 0.95,
            drag: 3.4,
            gravity: 0,
            // Negative radial push = the ring contracts toward the centre.
            forceFields: [{ type: 'attract', follow: true, radius: radius * 3, strength: 34, falloff: 1.1 }],
            sizeOverLife: [1.1, 1, 0.6, 0],
            alphaOverLife: [0, 1, 0.65, 0],
            colorOverLife: ['#ffffff', '#bfe4ff', '#6a7dff', '#241a63'],
            randomize: { position: 0.05, velocity: 0.4, scale: 0.45 },
            material: { name: 'teleport_in_ring', texture: 'glow', blendMode: 'add' },
            orientation: 'horizontal',
            renderLayer: 12,
        }, 'teleport_in_ring');
        this.inRing.clearBursts();

        this.inColumn = this.addEmitter({
            name: 'teleport_in_column',
            shape: { type: 'circle', radius: radius * 0.42, arc: 360 },
            emissionRate: 0,
            duration: 0.5,
            loop: false,
            maxParticles: 128,
            lifetime: [0.18, 0.36],
            speed: [3.5, 7],
            size: [0.05, 0.14],
            alpha: 0.9,
            drag: 1.6,
            gravity: 0,
            direction: { x: 0, y: -1, z: 0 },   // falls INWARD from above
            sizeOverLife: [0.6, 1.1, 0.8, 0],
            alphaOverLife: [0, 0.9, 0.5, 0],
            colorOverLife: ['#ffffff', '#cfe9ff', '#7d8cff'],
            randomize: { position: 0.04, velocity: 0.6, scale: 0.5 },
            material: { name: 'teleport_in_column', texture: 'streak', blendMode: 'add' },
            orientation: 'stretch',
            stretchScale: 0.12,
            maxStretch: 6,
            renderLayer: 12,
        }, 'teleport_in_column');
        this.inColumn.clearBursts();

        this.inFlash = this.addEmitter('flash', {
            name: 'teleport_in_flash',
            lifetime: [0.07, 0.18],
            size: [0.5, 1.1],
            duration: 0.32,
        }, 'teleport_in_flash');
        this.inFlash.clearBursts();

        /* -------------------------- arrival -------------------------- */

        this.outRing = this.addEmitter('shockwave', {
            name: 'teleport_out_ring',
            delay,
            duration: 0.95,
            shape: { type: 'ring', radius: radius * 0.15, radius2: radius * 0.3 },
            speed: [radius * 6, radius * 9],
            lifetime: [0.3, 0.5],
            size: [0.18, 0.38],
            colorOverLife: ['#ffffff', '#dff0ff', '#8fb6ff', '#4a5fd0'],
        }, 'teleport_out_ring');
        this.outRing.clearBursts();

        this.outMotes = this.addEmitter('teleport', {
            name: 'teleport_out_motes',
            delay,
            duration: 1.2,
            shape: { type: 'sphere', radius: radius * 0.25, alignToDirection: true },
            speed: [1.6, 3.4],
            lifetime: [0.36, 0.7],
            gravity: 0.4,
            drag: 1.5,
            forceFields: [{ type: 'repel', follow: true, radius: radius * 2.4, strength: 9, falloff: 1.6 }],
            turbulence: { strength: 2.2, scale: 1.1, speed: 1.8 },
        }, 'teleport_out_motes');
        this.outMotes.clearBursts();

        this.outColumn = this.addEmitter({
            name: 'teleport_out_column',
            delay,
            shape: { type: 'circle', radius: radius * 0.34, arc: 360 },
            emissionRate: 0,
            duration: 0.62,
            loop: false,
            maxParticles: 160,
            lifetime: [0.24, 0.5],
            speed: [4.5, 9.5],
            size: [0.06, 0.16],
            alpha: 0.9,
            drag: 2.0,
            gravity: -1.2,
            direction: { x: 0, y: 1, z: 0 },
            sizeOverLife: [0.4, 1.1, 0.9, 0],
            alphaOverLife: [0, 0.95, 0.55, 0],
            colorOverLife: ['#ffffff', '#d8ecff', '#8fa2ff', '#3b2fa8'],
            randomize: { position: 0.05, velocity: 0.9, scale: 0.5 },
            material: { name: 'teleport_out_column', texture: 'streak', blendMode: 'add' },
            orientation: 'stretch',
            stretchScale: 0.11,
            maxStretch: 7,
            renderLayer: 12,
        }, 'teleport_out_column');
        this.outColumn.clearBursts();

        this.outFlash = this.addEmitter('flash', {
            name: 'teleport_out_flash',
            delay,
            lifetime: [0.08, 0.2],
            size: [0.7, 1.5],
            duration: 0.4,
        }, 'teleport_out_flash');
        this.outFlash.clearBursts();

        if (options.dust !== false) {
            this.outDust = this.addEmitter('dust', {
                name: 'teleport_out_dust',
                delay: delay + 0.04,
                duration: 2.6,
                shape: { type: 'ring', radius: radius * 0.5, radius2: radius * 1.1 },
                lifetime: [0.9, 2.0],
                speed: [0.6, 2.0],
                size: [0.22, 0.55],
                gravity: 0.5,
                colorOverLife: ['#cfd6e4', '#a6adbd', '#6f7686'],
            }, 'teleport_out_dust');
            this.outDust.clearBursts();
        }

        this._departure = [this.inMotes, this.inRing, this.inColumn, this.inFlash];
        this._arrival = [this.outRing, this.outMotes, this.outColumn, this.outFlash];
        if (this.outDust) this._arrival.push(this.outDust);

        if (options.color) this.setTint(options.color);
    }

    /**
     * Warp from one point to another.
     * @param {{x,y,z}} from departure position
     * @param {{x,y,z}} [to] arrival position; defaults to `from` (in-place warp)
     * @param {object} [opts] `{delay, radius, color, intensity, count}`
     */
    fire(from, to, opts = {}) {
        if (this.disposed) return this;
        const dest = to || from;
        const delay = opts.delay ?? this.options.delay ?? 0.22;
        const intensity = opts.intensity ?? 1;
        const count = Math.round(52 * intensity);

        if (opts.color) this.setTint(opts.color);
        if (opts.radius) this.setScale(opts.radius / (this.options.radius ?? 1.2));
        this.setIntensity(intensity, opts.radius ? opts.radius / (this.options.radius ?? 1.2) : 1);

        // Departure emitters sit at `from`; arrival emitters at `to`.
        this.inMotes.position(from);
        this.inRing.position(from);
        this.inColumn.position({ x: from.x, y: from.y + 1.4, z: from.z });
        this.inFlash.position(from);

        this.outRing.position({ x: dest.x, y: dest.y + 0.04, z: dest.z });
        this.outMotes.position(dest);
        this.outColumn.position(dest);
        this.outFlash.position(dest);
        if (this.outDust) this.outDust.position({ x: dest.x, y: dest.y + 0.05, z: dest.z });

        // Everything starts on the same clock. Departure fires at t = 0 with
        // `emit()`; arrival is SCHEDULED with a burst at t = `delay` so the two
        // halves stay in sync even if the frame rate hitches.
        for (const e of this.emitters) {
            e.delay(0);
            e.clearBursts();
            e.reset();
            e.onFinish = () => this._onEmitterFinished();
            e.play();
        }

        this.inMotes.emit(count);
        this.inRing.emit(Math.round(40 * intensity));
        this.inColumn.emit(Math.round(34 * intensity));
        this.inFlash.emit(Math.max(3, Math.round(7 * intensity)));

        this.outRing.addBurst(delay, Math.round(44 * intensity));
        this.outMotes.addBurst(delay, Math.round(count * 0.8));
        this.outColumn.addBurst(delay, Math.round(40 * intensity));
        this.outFlash.addBurst(delay, Math.max(4, Math.round(9 * intensity)));
        if (this.outDust) this.outDust.addBurst(delay + 0.04, Math.round(18 * intensity));

        // Durations must cover the delayed bursts plus the longest lifetime.
        for (const e of this._arrival) {
            if (e.duration.value < delay + 1.1) e.duration(delay + 1.1);
        }

        this._finished = false;
        this._pending = this.emitters.length;

        if (this.onTrigger) this.onTrigger(this);
        return this;
    }

    /** In-place warp (arrival == departure). */
    warp(position, opts) { return this.fire(position, position, opts); }

    /** Aliases that read better at specific call sites. */
    blink(position, opts) { return this.fire(position, position, opts); }
    dash(from, to, opts) { return this.fire(from, to, opts); }
}

export default Teleport;
