/**
 * SwordTrailSampler.js
 * -----------------------------------------------------------------------------
 * Turns physical blade motion into trail samples. Runs AFTER the sword's
 * animation transforms have been applied (see INTEGRATION.md — update order).
 *
 * MOTION MODEL (v2 — full blade orientation):
 *   Every frame the sampler derives, in WORLD space:
 *     - blade root/tip positions                       (translation channels)
 *     - an orthonormal blade frame {forward, lateral, up} extracted from the
 *       root socket's world matrix                     (full rotation channel)
 *     - tip/root displacement since the last frame
 *     - full-orientation angular displacement (max axis angle across the
 *       frame), which sees yaw, pitch, roll AND axial blade rotation
 *     - a stabilized ribbon normal with a physical fallback chain:
 *         1. sweep plane      = cross(bladeAxis, motionDirection)
 *         2. blade orientation basis (lateral/up closest to previous normal)
 *         3. previous valid frame
 *         4. deterministic orthogonal vector
 *       with sign continuity so the ribbon can never flip 180°.
 *
 * ADAPTIVE SAMPLING uses a multi-channel error metric — a sample commits when
 * ANY of: tip displacement, root displacement, or orientation-frame angle
 * since the last committed sample crosses its threshold. Stationary swords
 * sample nothing; a twisting sword samples even when the tip stands still.
 *
 * SUBDIVISION interpolates positions linearly but blade ORIENTATION with
 * quaternion slerp over the (forward, normal) sample frame — shortest-arc,
 * orthonormal at every step, so aggressive sweeps reconstruct faithfully.
 *
 * ZERO per-frame allocations: every vector/quat/matrix/record is preallocated.
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import * as THREE from 'three';
import {
    clamp, saturate, smoothstep, damp, degToRad, angleBetween,
    normalizeInto, isFinite3, anyOrthogonal,
} from './SwordTrailMath.js';
import { makeSampleRecord } from './SwordTrailGeometry.js';

/** Motion must be at least this far off the blade axis (|cross|, ~7°) before
 *  the motion-derived sweep plane is trusted; below it we use the blade's own
 *  orientation basis (thrusts / blade-aligned movement). */
const CROSS_MIN = 0.12;

/** Per-column |dot(col, fwd)| scratch for _extractBasis (preallocated). */
const _dotScratch = [0, 0, 0];

/** Shared read-only attack descriptor used when no attack state is provided. */
const IDLE_ATTACK = Object.freeze({ active: false, progress: 0.5, power: 1, seed: 0 });

export class SwordTrailSampler {
    /** @param {object} config resolved SwordTrailConfig (live reference) */
    constructor(config) {
        this.config = config;

        // Blade sockets (Object3D references on the sword hierarchy).
        this.rootObj = null;
        this.tipObj = null;

        // ---- preallocated scratch (NO allocation after construction) --------
        this._rootNow = new THREE.Vector3();
        this._tipNow = new THREE.Vector3();
        this._rootPrev = new THREE.Vector3();
        this._tipPrev = new THREE.Vector3();

        // blade frame (plain structs, mutated in place)
        this._fwd = { x: 0, y: 1, z: 0, valid: false };
        this._lat = { x: 1, y: 0, z: 0, valid: false };
        this._up = { x: 0, y: 0, z: 1, valid: false };
        this._prevFwd = { x: 0, y: 1, z: 0, valid: false };
        this._prevLat = { x: 1, y: 0, z: 0, valid: false };
        this._prevUp = { x: 0, y: 0, z: 1, valid: false };

        // motion / ribbon normal state
        this._motion = { x: 0, y: 0, z: 1, valid: false };
        this._prevMotion = { x: 0, y: 0, z: 1, valid: false };
        this._normal = { x: 0, y: 0, z: 1, valid: false };
        this._prevNormal = { x: 0, y: 0, z: 1, valid: false };
        this._normOut = { x: 0, y: 0, z: 1, length: 1 };

        // quaternion scratch for rotational (slerp) subdivision
        this._qA = new THREE.Quaternion();
        this._qB = new THREE.Quaternion();
        this._qT = new THREE.Quaternion();

        // socket world-rotation quaternions — the EXACT physical rotation
        // metric (immune to basis-axis selection). Scale-insensitive: columns
        // are normalized before the matrix->quat conversion.
        this._qSocket = new THREE.Quaternion();
        this._qPrev = new THREE.Quaternion();
        this._qPrevInv = new THREE.Quaternion();
        this._qDelta = new THREE.Quaternion();
        this._hasQuatPrev = false;
        this._mBasis = new THREE.Matrix4();
        this._vSide = new THREE.Vector3();
        this._vFwd = new THREE.Vector3();
        this._vNormal = new THREE.Vector3();
        this._vLocalSide = new THREE.Vector3(1, 0, 0);
        this._vLocalFwd = new THREE.Vector3(0, 1, 0);
        this._vLocalNormal = new THREE.Vector3(0, 0, 1);

        // flat reusable records
        this._rec = makeSampleRecord();     // committed sample out
        this._live = makeSampleRecord();    // live head pair out
        this._last = makeSampleRecord();    // last committed sample (cache)
        this._anchor = makeSampleRecord();  // attack-start virtual sample

        // frame history
        this._hasPrev = false;
        this._hasLast = false;
        this._liveIntensity = 0;
        this._smoothedSpeed = 0;
        this._smoothedOmega = 0;

        // telemetry (read by debug view / tests / controller)
        this.telemetry = {
            speed: 0, smoothedSpeed: 0, normalizedSpeed: 0,
            angularSpeed: 0,        // full-orientation angular speed (rad/s)
            axialSpeed: 0,          // roll-around-blade-axis component (rad/s)
            curvature: 0,
            emitting: false, gateActive: false, gateSpeed: false, gateAngular: false,
            samplesThisFrame: 0, liveActive: false,
            missingSockets: false, bladeLength: 0,
            lastBreak: null, // { reason, time } — rare-event allocation only
        };

        this.onDiscontinuity = null; // callback(reason) — controller wires this

        // Reusable update result — NEVER allocate per frame.
        this.result = {
            broken: false, committed: 0, distance: 0,
            tip: this._tipNow, direction: this._motion
        };
        // Reusable interpolation options — mutated in place per committed sample.
        this._lerpOpts = {
            t: 0, time: 0, birth: 0, speed: 0, ns: 0, omega: 0, radius: 0,
            intensity: 0, curvature: 0, progress: 0, power: 0, seed: 0, u: 0,
        };
    }

    /**
     * Attach blade sockets.
     * @param {THREE.Object3D} rootObj  blade root (guard / base of the edge)
     * @param {THREE.Object3D} tipObj   blade tip
     */
    attach(rootObj, tipObj) {
        this.rootObj = rootObj || null;
        this.tipObj = tipObj || null;
        this._invalidateHistory();
    }

    /** Wipe all motion/orientation history (breaks, socket swaps). */
    _invalidateHistory() {
        this._hasPrev = false;
        this._hasQuatPrev = false;
        this._hasLast = false;
        this._liveIntensity = 0;
        this._smoothedSpeed = 0;
        this._smoothedOmega = 0;
        this._prevFwd.valid = false;
        this._prevLat.valid = false;
        this._prevUp.valid = false;
        this._prevMotion.valid = false;
        this._prevNormal.valid = false;
        // NOTE: telemetry.lastBreak is a rare-event log — it deliberately
        // survives invalidation (cleared only at sampler.reset()).
    }

    /** Reset frame history at attack start. `anchor` seeds the first segment. */
    reset(time) {
        this._hasLast = false;
        this._liveIntensity = 0;
        this._smoothedSpeed = 0;
        this._smoothedOmega = 0;
        this.telemetry.lastBreak = null;

        if (this.rootObj && this.tipObj) {
            this.rootObj.getWorldPosition(this._rootNow);
            this.tipObj.getWorldPosition(this._tipNow);
            const a = this._anchor;
            a.rootX = this._rootNow.x; a.rootY = this._rootNow.y; a.rootZ = this._rootNow.z;
            a.tipX = this._tipNow.x; a.tipY = this._tipNow.y; a.tipZ = this._tipNow.z;
            const bx = a.tipX - a.rootX, by = a.tipY - a.rootY, bz = a.tipZ - a.rootZ;
            normalizeInto(bx, by, bz, this._normOut);
            if (this._normOut.length > 0) {
                a.bdx = this._normOut.x; a.bdy = this._normOut.y; a.bdz = this._normOut.z;
            } else {
                a.bdx = 0; a.bdy = 1; a.bdz = 0;
            }
            a.time = time; a.speed = 0; a.normalizedSpeed = 0; a.intensity = 0;
            a.curvature = 0; a.progress = 0; a.u = 0; a.power = 1; a.seed = 0;
            a.nx = 0; a.ny = 0; a.nz = 1;
            a.mdx = 0; a.mdy = 0; a.mdz = 1;
            a.omega = 0;
            this._seedPrev();
            // anchor normal: derive from the anchor basis so the first sample
            // has a physical frame instead of an arbitrary one
            this._extractBasis();
            a.nx = this._lat.x; a.ny = this._lat.y; a.nz = this._lat.z;
            this._prevNormal.x = a.nx; this._prevNormal.y = a.ny; this._prevNormal.z = a.nz;
            this._prevNormal.valid = true;
        } else {
            this._hasPrev = false;
        }
        this._prevMotion.valid = false;
    }

    // -------------------------------------------------------------------------
    // hot path
    // -------------------------------------------------------------------------

    /**
     * Sample one frame of blade motion and emit into `trail`.
     * ctx is a REUSED object owned by the controller (zero allocations).
     * @returns {object} Reused sample with commit count and valid swept tip segment
     */
    update({ time, dt, attack, trail }) {
        const cfg = this.config;
        const tel = this.telemetry;
        const result = this.result;
        result.broken = false;
        result.committed = 0;
        result.distance = 0;
        tel.samplesThisFrame = 0;
        attack = attack || IDLE_ATTACK;

        // ---- availability checks (missing sword / GLB not loaded yet) --------
        if (!this.rootObj || !this.tipObj || !this.rootObj.parent || !this.tipObj.parent) {
            tel.missingSockets = true;
            tel.emitting = false;
            return result;
        }
        tel.missingSockets = false;

        this.rootObj.getWorldPosition(this._rootNow);
        this.tipObj.getWorldPosition(this._tipNow);
        const rN = this._rootNow, tN = this._tipNow;

        // ---- NaN / Infinity protection ----------------------------------------
        if (!isFinite3(rN.x, rN.y, rN.z) || !isFinite3(tN.x, tN.y, tN.z)) {
            this._breakAndReseed('non-finite sword transform');
            result.broken = true;
            return result;
        }

        if (!this._hasPrev) {
            this._seedPrev();
            return result;
        }

        if (!(dt > 0)) return result;

        // ---- discontinuity guards ---------------------------------------------
        if (dt > cfg.discontinuityDt) {
            // Extreme hitch (loading, tab background): don't fake motion across it.
            this._breakAndReseed('dt hitch');
            result.broken = true;
            return result;
        }
        const dtc = Math.min(dt, cfg.dtClamp);

        // ---- blade frame (full orientation: forward + lateral + up) ------------
        const bx = tN.x - rN.x, by = tN.y - rN.y, bz = tN.z - rN.z;
        normalizeInto(bx, by, bz, this._normOut);
        if (this._normOut.length === 0) {
            this._breakAndReseed('zero-length blade'); // §42
            result.broken = true;
            return result;
        }
        const F = this._fwd;
        F.x = this._normOut.x; F.y = this._normOut.y; F.z = this._normOut.z; F.valid = true;
        tel.bladeLength = this._normOut.length;
        this._extractBasis(); // fills _lat/_up from the socket's world matrix

        // Physical rotation metric: socket world quaternion (normalized cols).
        if (this._quatFromSocket(this._qSocket)) {
            if (!this._hasQuatPrev) {
                this._qPrev.copy(this._qSocket);
                this._qPrevInv.copy(this._qSocket).invert();
                this._hasQuatPrev = true;
            }
        } else {
            this._hasQuatPrev = false;
        }

        // ---- motion between frames -----------------------------------------------
        const mx = tN.x - this._tipPrev.x;
        const my = tN.y - this._tipPrev.y;
        const mz = tN.z - this._tipPrev.z;
        const motionDist = Math.sqrt(mx * mx + my * my + mz * mz);
        const rx = rN.x - this._rootPrev.x;
        const ry = rN.y - this._rootPrev.y;
        const rz = rN.z - this._rootPrev.z;
        const rootDist = Math.sqrt(rx * rx + ry * ry + rz * rz);

        // Teleport / respawn / world-streaming reposition protection.
        const jumpDist = motionDist > rootDist ? motionDist : rootDist;
        if (jumpDist > cfg.teleportThreshold) {
            this._breakAndReseed('teleport');
            result.broken = true;
            return result;
        }

        // ---- speeds (translation + full-orientation rotation) --------------------
        const speed = motionDist / dtc;
        this._smoothedSpeed = damp(this._smoothedSpeed, speed, cfg.speedSmoothing, dtc);
        tel.speed = speed;
        tel.smoothedSpeed = this._smoothedSpeed;

        // Full-orientation angular displacement from the SOCKET's world
        // rotation quaternion delta — exact for yaw/pitch/roll AND axial
        // blade spin, and immune to basis-axis selection (#4). Axial speed
        // comes from the swing-twist decomposition around the blade axis.
        let omega = 0, axialAngle = 0;
        if (this._hasQuatPrev) {
            const qD = this._qDelta.copy(this._qSocket).multiply(this._qPrevInv);
            // total rotation angle
            const qw = clamp(qD.w, -1, 1);
            const frameAngle = 2 * Math.acos(Math.abs(qw));
            omega = frameAngle / dtc;
            // twist component around the CURRENT blade axis
            const d = qD.x * F.x + qD.y * F.y + qD.z * F.z;
            const tl = Math.sqrt(d * d + qw * qw);
            if (tl > 1e-9) {
                axialAngle = 2 * Math.acos(clamp(Math.abs(qw) / tl, 0, 1));
                if (d < 0) axialAngle = -axialAngle;
            }
        }
        this._smoothedOmega = damp(this._smoothedOmega, omega, cfg.speedSmoothing, dtc);
        tel.angularSpeed = this._smoothedOmega;
        tel.axialSpeed = axialAngle / dtc;

        const M = this._motion;
        if (motionDist > 1e-5) {
            normalizeInto(mx, my, mz, this._normOut);
            M.x = this._normOut.x; M.y = this._normOut.y; M.z = this._normOut.z; M.valid = true;
        } else if (this._prevMotion.valid) {
            M.x = this._prevMotion.x; M.y = this._prevMotion.y; M.z = this._prevMotion.z; M.valid = true;
        } else {
            M.x = F.x; M.y = F.y; M.z = F.z; M.valid = true; // degenerate: fall back to blade axis
        }

        // ---- stabilized ribbon normal (fallback chain, see class docs) -----------
        this._computeNormal();

        // ---- normalized energy -----------------------------------------------------
        const nsSpeed = smoothstep(cfg.minSpeed, cfg.fullSpeed, this._smoothedSpeed);
        const nsOmega = smoothstep(cfg.minAngularSpeed, cfg.fullAngularSpeed, this._smoothedOmega);
        const ns = nsSpeed > nsOmega ? nsSpeed : nsOmega;
        tel.normalizedSpeed = ns;

        const progress = Number.isFinite(attack.progress) ? clamp(attack.progress, 0, 1) : 0.5;
        const power = Number.isFinite(attack.power) ? clamp(attack.power, 0, 1) : 1;
        const env = smoothstep(cfg.attackEnvRise, cfg.attackEnvPeak, progress)
            * (1 - smoothstep(cfg.attackEnvFall, 1, progress));

        // ---- motion-based emission selection -----------------------------------------
        const stateActive = attack.active || cfg.emissionMode === 'motion';
        const gateSpeed = this._smoothedSpeed > cfg.minSpeed * cfg.emissionSpeedFactor;
        const gateAngular = this._smoothedOmega > cfg.emissionAngularSpeed;
        const gate = gateSpeed || gateAngular;
        const emitting = stateActive && gate && !!trail && trail.emitting;
        tel.gateActive = stateActive;
        tel.gateSpeed = gateSpeed;
        tel.gateAngular = gateAngular;
        tel.emitting = emitting;
        if (emitting) result.distance = motionDist;

        // Live intensity decays smoothly when gates close so the ribbon head
        // detaches gracefully instead of popping.
        const target = emitting ? ns * env : 0;
        this._liveIntensity = damp(this._liveIntensity, target, 20, dtc);

        // curvature vs the last committed blade direction (or the attack anchor)
        const L = this._hasLast ? this._last : this._anchor;
        const curvAng = angleBetween(L.bdx, L.bdy, L.bdz, F.x, F.y, F.z);
        const curvature = Math.min(curvAng / cfg.curvatureRef, 1.5);
        tel.curvature = curvature;

        if (emitting) {
            // ---- adaptive commit + subdivision ------------------------------------
            // Multi-channel error metric since the last committed sample:
            // tip travel, root travel (whole-blade translation), and the
            // orientation-frame angle (sweep + roll).
            const gapTip = Math.sqrt(
                (tN.x - L.tipX) ** 2 + (tN.y - L.tipY) ** 2 + (tN.z - L.tipZ) ** 2
            );
            const gapRoot = Math.sqrt(
                (rN.x - L.rootX) ** 2 + (rN.y - L.rootY) ** 2 + (rN.z - L.rootZ) ** 2
            );
            const gapAngBlade = angleBetween(L.bdx, L.bdy, L.bdz, F.x, F.y, F.z);
            // vs the anchor too: a purely AXIAL spin starts with zero tip/root/
            // blade-dir displacement — the rotating ribbon normal is the only
            // commit signal (the anchor normal is physical: extracted basis).
            const gapAngNormal = angleBetween(L.nx, L.ny, L.nz, this._normal.x, this._normal.y, this._normal.z);
            const gapAng = gapAngBlade > gapAngNormal ? gapAngBlade : gapAngNormal;

            const wantDistance = gapTip >= cfg.minSampleDistance || gapRoot >= cfg.minSampleDistance;
            const wantAngle = gapAng >= degToRad(cfg.angularSampleThreshold);
            if (wantDistance || wantAngle) {
                const newU = L.u + gapTip;
                const intensityNow = saturate(ns * env);
                const maxDist = gapTip > gapRoot ? gapTip : gapRoot;

                let n = 1;
                const needDist = maxDist / cfg.maxSegmentDistance;
                const needAng = gapAng / degToRad(cfg.maxSegmentAngle);
                const need = needDist > needAng ? needDist : needAng;
                if (need > 1) {
                    n = Math.ceil(need);
                    n = Math.max(2, Math.min(cfg.subdivisionMax, n));
                }

                const o = this._lerpOpts;   // preallocated — zero GC
                if (n > 1) {
                    o.radius = Math.hypot(L.tipX - L.rootX, L.tipY - L.rootY, L.tipZ - L.rootZ);
                }
                for (let k = 1; k <= n; k++) {
                    const t = k / n;
                    o.t = t;
                    o.time = time;
                    o.birth = L.time + (time - L.time) * t;
                    o.speed = this._smoothedSpeed;
                    o.omega = this._smoothedOmega;
                    o.ns = ns;
                    o.intensity = intensityNow;
                    o.curvature = curvature;
                    o.progress = progress;
                    o.power = power;
                    o.seed = attack.seed ?? 0;
                    o.u = L.u + (newU - L.u) * t;
                    this._lerpRecords(L, o);
                    trail.addSample(this._rec);
                    result.committed++;
                }
                // cache the just-committed final sample as `last`
                this._copyRecToLast();
                this._hasLast = true;
                tel.samplesThisFrame = result.committed;
            }

            // ---- live head pair ------------------------------------------------------
            this._writeLive(time, progress, power, attack.seed ?? 0, ns, curvature);
            tel.liveActive = true;
        } else if (trail && trail.emitting && this._liveIntensity > 0.004 && stateActive) {
            // Gates closed mid-attack (sword momentarily slow): keep the head
            // attached while it fades out.
            this._writeLive(time, progress, power, attack.seed ?? 0, ns, curvature);
            tel.liveActive = true;
        } else {
            tel.liveActive = false;
        }

        // ---- carry frame state to the next update --------------------------------------
        if (this._hasQuatPrev) {
            this._qPrev.copy(this._qSocket);
            this._qPrevInv.copy(this._qSocket).invert();
        }
        this._carryFrameState();
        return result;
    }

    // -------------------------------------------------------------------------
    // blade frame extraction
    // -------------------------------------------------------------------------

    /**
     * Extract the socket's world ROTATION as a quaternion, with matrix columns
     * normalized first so uniform/non-uniform scale never skews the result.
     * @returns {boolean} false if the matrix is degenerate (zero column)
     */
    _quatFromSocket(outQ) {
        const e = this.rootObj.matrixWorld.elements;
        const l0 = Math.sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2]);
        const l1 = Math.sqrt(e[4] * e[4] + e[5] * e[5] + e[6] * e[6]);
        const l2 = Math.sqrt(e[8] * e[8] + e[9] * e[9] + e[10] * e[10]);
        if (l0 < 1e-9 || l1 < 1e-9 || l2 < 1e-9) return false;
        // Matrix4.set is ROW-major: normalized columns become rows' components.
        this._mBasis.set(
            e[0] / l0, e[4] / l1, e[8] / l2, 0,
            e[1] / l0, e[5] / l1, e[9] / l2, 0,
            e[2] / l0, e[6] / l1, e[10] / l2, 0,
            0, 0, 0, 1
        );
        outQ.setFromRotationMatrix(this._mBasis);
        return true;
    }

    /**
     * Extract the blade's lateral/up axes from the root socket's world matrix.
     * `_fwd` must already be set. Matrix columns are candidate axes; the
     * column least aligned with the blade axis becomes `lat` (Gram-Schmidt),
     * `up = cross(fwd, lat)`. Scale is irrelevant (columns are normalized).
     */
    _extractBasis() {
        const F = this._fwd;
        const e = this.rootObj.matrixWorld.elements;
        // Candidate axes = normalized matrix columns. Selection is
        // CONTINUITY-FIRST: follow the column closest to the previous lat
        // (stable under rotation, follows axial roll) as long as it stays
        // resolvable against the blade axis; otherwise take the geometric
        // least-aligned column.
        let geoPick = -1, geoDot = 2;          // least aligned with fwd
        let contPick = -1, contDot = -2;       // most aligned with prevLat
        const dots = _dotScratch;              // |dot(col, fwd)| per column
        for (let c = 0; c < 3; c++) {
            const ax = e[c * 4], ay = e[c * 4 + 1], az = e[c * 4 + 2];
            const len = Math.sqrt(ax * ax + ay * ay + az * az);
            if (len < 1e-9) { dots[c] = 2; continue; }
            const d = Math.abs((ax * F.x + ay * F.y + az * F.z) / len);
            dots[c] = d;
            if (d < geoDot) { geoDot = d; geoPick = c; }
            if (this._prevLat.valid) {
                const dc = (ax * this._prevLat.x + ay * this._prevLat.y + az * this._prevLat.z) / len;
                if (Math.abs(dc) > contDot) { contDot = Math.abs(dc); contPick = c; }
            }
        }
        // Follow the continuity column while Gram-Schmidt stays well
        // conditioned (|dot with fwd| < 0.985 => lat length >= ~0.17).
        let pick = (contPick >= 0 && dots[contPick] < 0.985) ? contPick : geoPick;

        const L = this._lat, U = this._up;
        let ok = false;
        if (pick >= 0 && dots[pick] < 0.999) {
            const rawX = e[pick * 4], rawY = e[pick * 4 + 1], rawZ = e[pick * 4 + 2];
            const invLen = 1.0 / (Math.sqrt(rawX * rawX + rawY * rawY + rawZ * rawZ) || 1.0);
            const ax = rawX * invLen, ay = rawY * invLen, az = rawZ * invLen;
            const d = ax * F.x + ay * F.y + az * F.z;
            // lat = normalize(unitAxis - fwd * dot)
            normalizeInto(ax - F.x * d, ay - F.y * d, az - F.z * d, this._normOut, 1e-4);
            if (this._normOut.length > 0) {
                L.x = this._normOut.x; L.y = this._normOut.y; L.z = this._normOut.z;
                ok = true;
            }
        }
        if (!ok) {
            if (this._prevLat.valid) {
                L.x = this._prevLat.x; L.y = this._prevLat.y; L.z = this._prevLat.z;
            } else {
                anyOrthogonal(F.x, F.y, F.z, L);
            }
        } else if (this._prevLat.valid) {
            // sign continuity of the basis itself (no 180° lat flips)
            const d = L.x * this._prevLat.x + L.y * this._prevLat.y + L.z * this._prevLat.z;
            if (d < 0) { L.x = -L.x; L.y = -L.y; L.z = -L.z; }
        }
        L.valid = true;
        // up = cross(fwd, lat) — unit by construction (orthonormal pair)
        U.x = F.y * L.z - F.z * L.y;
        U.y = F.z * L.x - F.x * L.z;
        U.z = F.x * L.y - F.y * L.x;
        U.valid = true;
    }

    /**
     * Stabilized ribbon normal with the physical fallback chain (#5).
     * Writes this._normal; uses this._fwd/_motion/_lat/_up/_prevNormal.
     */
    _computeNormal() {
        const F = this._fwd, M = this._motion, N = this._normal, P = this._prevNormal;
        let have = false;
        if (M.valid) {
            const cx = F.y * M.z - F.z * M.y;
            const cy = F.z * M.x - F.x * M.z;
            const cz = F.x * M.y - F.y * M.x;
            normalizeInto(cx, cy, cz, this._normOut);
            if (this._normOut.length >= CROSS_MIN) {
                // 1) sweep plane: cross(bladeAxis, motionDirection)
                N.x = this._normOut.x; N.y = this._normOut.y; N.z = this._normOut.z;
                have = true;
            }
        }
        if (!have && P.valid && this._hasQuatPrev) {
            // 2) carry the previous normal through the blade's PHYSICAL
            //    rotation this frame: an axially spinning sword rotates its
            //    sweep plane with it, a thrust keeps it (qDelta ~ identity).
            //    Smooth by construction — no discrete axis switching.
            this._vNormal.set(P.x, P.y, P.z).applyQuaternion(this._qDelta);
            N.x = this._vNormal.x; N.y = this._vNormal.y; N.z = this._vNormal.z;
            have = true;
        }
        if (!have && this._lat.valid) {
            // 2b) blade orientation basis — axis closest to the previous normal
            if (P.valid) {
                const dLat = Math.abs(this._lat.x * P.x + this._lat.y * P.y + this._lat.z * P.z);
                const dUp = Math.abs(this._up.x * P.x + this._up.y * P.y + this._up.z * P.z);
                if (dUp > dLat) {
                    N.x = this._up.x; N.y = this._up.y; N.z = this._up.z;
                } else {
                    N.x = this._lat.x; N.y = this._lat.y; N.z = this._lat.z;
                }
            } else {
                N.x = this._lat.x; N.y = this._lat.y; N.z = this._lat.z;
            }
            have = true;
        }
        if (!have && P.valid) {
            // 3) previous valid frame (thrusts with no orientation basis)
            N.x = P.x; N.y = P.y; N.z = P.z;
            have = true;
        }
        if (!have) {
            // 4) deterministic orthogonal
            anyOrthogonal(F.x, F.y, F.z, N);
        }
        // sign continuity — reject 180° flips
        if (P.valid) {
            const d = N.x * P.x + N.y * P.y + N.z * P.z;
            if (d < 0) { N.x = -N.x; N.y = -N.y; N.z = -N.z; }
        }
        N.valid = true;
    }

    // -------------------------------------------------------------------------
    // frame state carry / reseeding
    // -------------------------------------------------------------------------

    _carryFrameState() {
        const rN = this._rootNow, tN = this._tipNow;
        this._rootPrev.copy(rN);
        this._tipPrev.copy(tN);
        this._prevFwd.x = this._fwd.x; this._prevFwd.y = this._fwd.y; this._prevFwd.z = this._fwd.z;
        this._prevFwd.valid = true;
        this._prevLat.x = this._lat.x; this._prevLat.y = this._lat.y; this._prevLat.z = this._lat.z;
        this._prevLat.valid = true;
        this._prevUp.x = this._up.x; this._prevUp.y = this._up.y; this._prevUp.z = this._up.z;
        this._prevUp.valid = true;
        this._prevMotion.x = this._motion.x; this._prevMotion.y = this._motion.y; this._prevMotion.z = this._motion.z;
        this._prevMotion.valid = true;
        this._prevNormal.x = this._normal.x; this._prevNormal.y = this._normal.y; this._prevNormal.z = this._normal.z;
        this._prevNormal.valid = true;
    }

    /** Reseed frame history from the CURRENT pose; wipes stale orientation. */
    _seedPrev() {
        this._rootPrev.copy(this._rootNow);
        this._tipPrev.copy(this._tipNow);
        this._hasPrev = true;
        const bx = this._tipNow.x - this._rootNow.x;
        const by = this._tipNow.y - this._rootNow.y;
        const bz = this._tipNow.z - this._rootNow.z;
        normalizeInto(bx, by, bz, this._normOut);
        if (this._normOut.length > 0) {
            this._fwd.x = this._normOut.x; this._fwd.y = this._normOut.y; this._fwd.z = this._normOut.z;
            this._fwd.valid = true;
            this._extractBasis();
            // carry the freshly extracted basis into the prev slots
            this._prevFwd.x = this._fwd.x; this._prevFwd.y = this._fwd.y; this._prevFwd.z = this._fwd.z;
            this._prevFwd.valid = true;
            this._prevLat.x = this._lat.x; this._prevLat.y = this._lat.y; this._prevLat.z = this._lat.z;
            this._prevLat.valid = true;
            this._prevUp.x = this._up.x; this._prevUp.y = this._up.y; this._prevUp.z = this._up.z;
            this._prevUp.valid = true;
        }
        // Do NOT keep a stale normal across a reseed.
        this._prevNormal.valid = false;
        this._prevMotion.valid = false;
    }

    /** Discontinuity: report, wipe history (no stale orientation), reseed. */
    _breakAndReseed(reason) {
        // Debug-only allocation: break events are rare (teleports/hitches).
        this.telemetry.lastBreak = { reason, time: performance.now() };
        this._invalidateHistory();
        if (this.rootObj && this.tipObj && this.rootObj.parent) {
            this.rootObj.getWorldPosition(this._rootNow);
            this.tipObj.getWorldPosition(this._tipNow);
            if (isFinite3(this._rootNow.x, this._rootNow.y, this._rootNow.z)
                && isFinite3(this._tipNow.x, this._tipNow.y, this._tipNow.z)) {
                this._seedPrev();
            }
        }
        if (this.onDiscontinuity) this.onDiscontinuity(reason);
    }

    // -------------------------------------------------------------------------
    // sample construction
    // -------------------------------------------------------------------------

    /** Build a quaternion mapping local (X=side, Y=fwd, Z=normal) to world. */
    _frameQuat(fx, fy, fz, nx, ny, nz, outQ) {
        // side = cross(fwd, normal) — completes the orthonormal frame
        const sx = fy * nz - fz * ny;
        const sy = fz * nx - fx * nz;
        const sz = fx * ny - fy * nx;
        // Matrix4.set is ROW-major: columns become side/fwd/normal.
        this._mBasis.set(
            sx, fx, nx, 0,
            sy, fy, ny, 0,
            sz, fz, nz, 0,
            0, 0, 0, 1
        );
        outQ.setFromRotationMatrix(this._mBasis);
        return outQ;
    }

    /**
     * Build an interpolated committed sample between the last committed sample
     * (L) and the current blade state, at fraction o.t.
     * Interpolate the hand position, then rotate the edge around it. A
     * straight tip chord would visibly shorten the blade on fast turns.
     */
    _lerpRecords(L, o) {
        const r = this._rec;
        const t = o.t;
        r.rootX = L.rootX + (this._rootNow.x - L.rootX) * t;
        r.rootY = L.rootY + (this._rootNow.y - L.rootY) * t;
        r.rootZ = L.rootZ + (this._rootNow.z - L.rootZ) * t;

        // ---- rotational orientation interpolation (shortest arc) ----------------
        this._frameQuat(L.bdx, L.bdy, L.bdz, L.nx, L.ny, L.nz, this._qA);
        this._frameQuat(this._fwd.x, this._fwd.y, this._fwd.z,
            this._normal.x, this._normal.y, this._normal.z, this._qB);
        this._qT.slerpQuaternions(this._qA, this._qB, t);
        this._vFwd.copy(this._vLocalFwd).applyQuaternion(this._qT);
        this._vNormal.copy(this._vLocalNormal).applyQuaternion(this._qT);
        r.bdx = this._vFwd.x; r.bdy = this._vFwd.y; r.bdz = this._vFwd.z;
        r.nx = this._vNormal.x; r.ny = this._vNormal.y; r.nz = this._vNormal.z;

        if (t < 1) {
            const radius = o.radius + (this.telemetry.bladeLength - o.radius) * t;
            r.tipX = r.rootX + r.bdx * radius;
            r.tipY = r.rootY + r.bdy * radius;
            r.tipZ = r.rootZ + r.bdz * radius;
        } else {
            r.tipX = this._tipNow.x;
            r.tipY = this._tipNow.y;
            r.tipZ = this._tipNow.z;
        }

        // motion direction: lerp + renormalize
        const M = this._motion;
        const mdx = L.mdx + (M.x - L.mdx) * t;
        const mdy = L.mdy + (M.y - L.mdy) * t;
        const mdz = L.mdz + (M.z - L.mdz) * t;
        normalizeInto(mdx, mdy, mdz, this._normOut);
        r.mdx = this._normOut.length > 0 ? this._normOut.x : L.mdx;
        r.mdy = this._normOut.length > 0 ? this._normOut.y : L.mdy;
        r.mdz = this._normOut.length > 0 ? this._normOut.z : L.mdz;

        r.time = o.birth;
        r.speed = L.speed + (o.speed - L.speed) * t;
        r.normalizedSpeed = L.normalizedSpeed + (o.ns - L.normalizedSpeed) * t;
        r.omega = L.omega + (o.omega - L.omega) * t;
        r.intensity = L.intensity + (o.intensity - L.intensity) * t;
        r.curvature = L.curvature + (o.curvature - L.curvature) * t;
        r.progress = L.progress + (o.progress - L.progress) * t;
        r.u = o.u;
        r.power = o.power;
        r.seed = o.seed;
        r.valid = true;
    }

    /** Copy the last emitted `_rec` into the `_last` cache. */
    _copyRecToLast() {
        const r = this._rec, l = this._last;
        l.rootX = r.rootX; l.rootY = r.rootY; l.rootZ = r.rootZ;
        l.tipX = r.tipX; l.tipY = r.tipY; l.tipZ = r.tipZ;
        l.nx = r.nx; l.ny = r.ny; l.nz = r.nz;
        l.bdx = r.bdx; l.bdy = r.bdy; l.bdz = r.bdz;
        l.mdx = r.mdx; l.mdy = r.mdy; l.mdz = r.mdz;
        l.time = r.time; l.speed = r.speed; l.normalizedSpeed = r.normalizedSpeed;
        l.omega = r.omega;
        l.intensity = r.intensity; l.curvature = r.curvature;
        l.progress = r.progress; l.u = r.u; l.power = r.power; l.seed = r.seed;
    }

    /** Fill the live head pair record from current state (same frame pipeline
     *  as committed samples — #8: no seam between live head and commits). */
    _writeLive(time, progress, power, seed, ns, curvature) {
        const l = this._live;
        const rN = this._rootNow, tN = this._tipNow;
        const L = this._hasLast ? this._last : this._anchor;
        const dx = tN.x - L.tipX, dy = tN.y - L.tipY, dz = tN.z - L.tipZ;
        l.rootX = rN.x; l.rootY = rN.y; l.rootZ = rN.z;
        l.tipX = tN.x; l.tipY = tN.y; l.tipZ = tN.z;
        l.nx = this._normal.x; l.ny = this._normal.y; l.nz = this._normal.z;
        l.bdx = this._fwd.x; l.bdy = this._fwd.y; l.bdz = this._fwd.z;
        l.mdx = this._motion.x; l.mdy = this._motion.y; l.mdz = this._motion.z;
        l.time = time;
        l.speed = this._smoothedSpeed;
        l.normalizedSpeed = ns;
        l.omega = this._smoothedOmega;
        l.intensity = saturate(this._liveIntensity);
        l.curvature = curvature;
        l.progress = progress;
        l.u = L.u + Math.sqrt(dx * dx + dy * dy + dz * dz);
        l.power = power;
        l.seed = seed;
        l.valid = true;
    }
}
