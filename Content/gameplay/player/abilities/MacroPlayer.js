import * as THREE from 'three';

const EASE = {
    linear: x => x,
    in:     x => x * x,
    out:    x => 1 - (1 - x) * (1 - x),
    inout:  x => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2,
    snap:   x => 1 - Math.pow(1 - x, 4),
    hold:   () => 0
};

export class MacroPlayer {
    constructor() {
        this.macro = null;
        this._keys = [];
        this.duration = 0;
        this.time = 0;
        this.speedMultiplier = 1.0;
        this.recoveryDuration = 0.18;
        this.windupDuration = 0.04;

        this.isPlaying = false;
        this.isSwinging = false; // Active during the damage/swing window
        this.hitOpen = false;
        this.phase = 'idle'; // 'windup' | 'playing' | 'recovery' | 'idle'
        this.phaseTime = 0;

        // Callback hooks
        this.onHitOpen = null;
        this.onHitClose = null;
        this.onEnd = null;

        // Stance targets for recovery
        this.targetRestPos = new THREE.Vector3(0.5, -0.9, -0.8);
        this.targetReadyPos = new THREE.Vector3(0.62, -1.21, -1.0);
        this.targetRestQuat = new THREE.Quaternion(); // Identity
        this.isHeldSupplier = null; // Function returning whether sword is currently held

        // Pre-allocated vectors & quaternions (Zero GC)
        this._startPos = new THREE.Vector3();
        this._startQuat = new THREE.Quaternion();
        this._endPos = new THREE.Vector3();
        this._endQuat = new THREE.Quaternion();

        this._pa = new THREE.Vector3();
        this._pb = new THREE.Vector3();
        this._qa = new THREE.Quaternion();
        this._qb = new THREE.Quaternion();
        this._tempEuler = new THREE.Euler(0, 0, 0, 'YXZ');
        this._recoveryTargetPos = new THREE.Vector3();
        this._recoveryTargetQuat = new THREE.Quaternion();

        this._hitStart = 0;
        this._hitEnd = 0;
    }

    setRestStance(x, y, z) {
        this.targetRestPos.set(x, y, z);
    }

    setReadyStance(x, y, z) {
        this.targetReadyPos.set(x, y, z);
    }

    loadMacro(macroData) {
        if (!macroData || !Array.isArray(macroData.keys) || macroData.keys.length === 0) {
            console.warn('[MacroPlayer] Invalid macro data:', macroData);
            return null;
        }

        const sortedKeys = [...macroData.keys].sort((a, b) => a.t - b.t);
        const parsedKeys = sortedKeys.map(k => {
            const rx = THREE.MathUtils.degToRad(k.r[0] || 0);
            const ry = THREE.MathUtils.degToRad(k.r[1] || 0);
            const rz = THREE.MathUtils.degToRad(k.r[2] || 0);
            this._tempEuler.set(rx, ry, rz, 'YXZ');
            const q = new THREE.Quaternion().setFromEuler(this._tempEuler);

            return {
                t: Number(k.t) || 0,
                p: [Number(k.p[0]) || 0, Number(k.p[1]) || 0, Number(k.p[2]) || 0],
                q: q,
                fov: Number(k.fov) || 0,
                ease: (k.ease && EASE[k.ease]) ? k.ease : 'inout'
            };
        });

        const dur = Number(macroData.duration) || parsedKeys[parsedKeys.length - 1].t || 0.2;

        // Auto-correct hit window if out of bounds or default slider value
        let hStart = 0;
        let hEnd = dur;
        if (macroData.hit) {
            if (macroData.hit.start < dur) {
                hStart = Math.max(0, macroData.hit.start);
            } else {
                hStart = dur * 0.15;
            }

            if (macroData.hit.end <= dur && macroData.hit.end > hStart) {
                hEnd = macroData.hit.end;
            } else {
                hEnd = dur;
            }
        }

        return {
            raw: macroData,
            name: macroData.name || 'unnamed_macro',
            duration: dur,
            keys: parsedKeys,
            hit: macroData.hit || null,
            hitStart: hStart,
            hitEnd: hEnd,
            damage: (macroData.hit && macroData.hit.damage) ? macroData.hit.damage : 35
        };
    }

    play(macroInput, swordPivot) {
        if (!macroInput || typeof macroInput !== 'object') return false;
        let macro = macroInput;
        if (!Array.isArray(macro.keys) || (macro.keys.length > 0 && !macro.keys[0]?.q)) {
            macro = this.loadMacro(macroInput);
        }
        if (!macro || !Array.isArray(macro.keys) || macro.keys.length === 0) return false;
        if (this.isPlaying && (this.phase === 'windup' || (this.phase === 'playing' && this.time < this._hitEnd))) {
            this._bufferedMacro = macroInput;
            this._bufferedPivot = swordPivot;
            return true;
        }

        this.macro = macro;
        this._keys = macro.keys;
        this.duration = macro.duration;
        this._hitStart = macro.hitStart;
        this._hitEnd = macro.hitEnd;
        this._bufferedMacro = null;
        this._bufferedPivot = null;

        // Capture current pivot pose to enable smooth blending
        if (swordPivot) {
            this._startPos.copy(swordPivot.position);
            this._startQuat.copy(swordPivot.quaternion);
        } else {
            this._startPos.copy(this.targetRestPos);
            this._startQuat.identity();
        }

        const key0 = this._keys[0];
        this._pa.fromArray(key0.p);
        const distToKey0 = this._startPos.distanceTo(this._pa);

        // If we are already very close to key 0, skip windup
        if (distToKey0 < 0.08) {
            this.phase = 'playing';
            this.time = 0;
            this.phaseTime = 0;
            if (swordPivot) {
                swordPivot.position.copy(this._pa);
                swordPivot.quaternion.copy(key0.q);
            }
        } else {
            this.phase = 'windup';
            this.phaseTime = 0;
            this.time = 0;
        }

        this.isPlaying = true;
        this.isSwinging = false;
        this.hitOpen = false;

        return true;
    }

    stop(swordPivot) {
        this._bufferedMacro = null;
        this._bufferedPivot = null;
        if (!this.isPlaying) return;
        this.isPlaying = false;
        this.isSwinging = false;
        this._closeHit();
        this.phase = 'idle';

        if (this.onEnd) this.onEnd();
    }

    update(deltaTime, swordPivot) {
        if (!this.isPlaying || !swordPivot) return;

        const timeScale = 1.0;
        const effectiveDt = deltaTime * this.speedMultiplier * timeScale;

        // --- Phase 1: Windup (blend into key 0) ---
        if (this.phase === 'windup') {
            this.phaseTime += effectiveDt;
            const wDur = Math.max(0.001, this.windupDuration);
            const rawProgress = Math.min(1.0, this.phaseTime / wDur);
            const f = EASE.inout(rawProgress);

            const key0 = this._keys[0];
            this._pb.fromArray(key0.p);
            swordPivot.position.copy(this._startPos).lerp(this._pb, f);
            swordPivot.quaternion.copy(this._startQuat).slerp(key0.q, f);

            if (rawProgress >= 1.0) {
                this.phase = 'playing';
                this.time = 0;
                this.phaseTime = 0;
            }
            return;
        }

        // --- Phase 2: Playing Keyframes ---
        if (this.phase === 'playing') {
            this.time += effectiveDt;

            // Check damage hit window
            const inHitWindow = (this.time >= this._hitStart && this.time <= this._hitEnd);
            this.isSwinging = inHitWindow;

            if (inHitWindow && !this.hitOpen) {
                this.hitOpen = true;
                if (this.onHitOpen) this.onHitOpen(this.macro);
            } else if (!inHitWindow && this.hitOpen) {
                this._closeHit();
            }

            if (this.time >= this.duration) {
                // Keyframes finished — check if next strike was buffered
                this._closeHit();
                this.isSwinging = false;
                if (this._bufferedMacro) {
                    const nextM = this._bufferedMacro;
                    const nextP = this._bufferedPivot || swordPivot;
                    this._bufferedMacro = null;
                    this._bufferedPivot = null;
                    this.play(nextM, nextP);
                    return;
                }
                this.phase = 'recovery';
                this.phaseTime = 0;
                this._endPos.copy(swordPivot.position);
                this._endQuat.copy(swordPivot.quaternion);
                return;
            }

            // Interpolate keys
            this._applyKeyframes(this.time, swordPivot);
            return;
        }

        // --- Phase 3: Recovery (smooth blend to idle/ready stance) ---
        if (this.phase === 'recovery') {
            this.phaseTime += effectiveDt;
            this.isSwinging = false;
            const rDur = Math.max(0.001, this.recoveryDuration);
            const rawProgress = Math.min(1.0, this.phaseTime / rDur);
            const f = EASE.out(rawProgress);

            const isHeld = this.isHeldSupplier ? this.isHeldSupplier() : false;
            this._recoveryTargetPos.copy(isHeld ? this.targetReadyPos : this.targetRestPos);
            this._recoveryTargetQuat.copy(this.targetRestQuat); // Rest orientation is (0,0,0)

            swordPivot.position.copy(this._endPos).lerp(this._recoveryTargetPos, f);
            swordPivot.quaternion.copy(this._endQuat).slerp(this._recoveryTargetQuat, f);

            if (rawProgress >= 1.0) {
                this.phase = 'idle';
                this.isPlaying = false;
                if (this.onEnd) this.onEnd();
            }
        }
    }

    _applyKeyframes(t, swordPivot) {
        const K = this._keys;
        if (!K.length) return;

        let i = 0;
        while (i < K.length - 1 && K[i + 1].t <= t) i++;
        const A = K[i];
        const B = K[Math.min(i + 1, K.length - 1)];

        const span = Math.max(1e-6, B.t - A.t);
        const ratio = Math.min(1, Math.max(0, (t - A.t) / span));
        const easeFn = EASE[B.ease] || EASE.inout;
        const f = (B === A) ? 0 : easeFn(ratio);

        this._pa.fromArray(A.p);
        this._pb.fromArray(B.p);
        swordPivot.position.copy(this._pa).lerp(this._pb, f);

        this._qa.copy(A.q);
        this._qb.copy(B.q);
        swordPivot.quaternion.copy(this._qa).slerp(this._qb, f);
    }

    _closeHit() {
        if (!this.hitOpen) return;
        this.hitOpen = false;
        this.isSwinging = false;
        if (this.onHitClose) this.onHitClose();
    }
}
