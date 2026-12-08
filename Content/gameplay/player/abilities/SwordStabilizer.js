const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
const lerp = (a, b, t) => a + (b - a) * t;
/**
 * SwordStabilizer.js — Physical Weight & Movement Stabilization Engine
 * ---------------------------------------------------------------------------
 * Replaces instant, weightless 1st-order mouse snapping with a 2nd-order
 * critically damped harmonic spring dynamics system.
 *
 * Core Features:
 *   1. Physical Blade Mass & Inertia:
 *      Simulates the weight of a katana in motion with genuine acceleration.
 *   2. Momentum & Follow-Through:
 *      Aggressive swings carry kinetic energy through their arc rather than abruptly freezing.
 *   3. Cutting-Edge Alignment Roll & Tip Lag:
 *      Banks the blade into horizontal cuts and lags the tip during vertical slashes.
 *   4. Dual-Stage Low-Pass Jitter Filter:
 *      Eliminates high-polling-rate mouse micro-stutter while preserving fast stroke response.
 *   5. Zero-GC Execution:
 *      Reuses pre-allocated velocity structs and returns a persistent output object.
 */

export const SWORD_WEIGHT_PRESETS = {
    'Nimble Katana': {
        smoothTime: 0.055,
        tipLagMultiplier: 0.065,
        edgeRollMultiplier: 0.095,
        inputFilterStrength: 0.15
    },
    'Balanced Stance': {
        smoothTime: 0.075,
        tipLagMultiplier: 0.085,
        edgeRollMultiplier: 0.125,
        inputFilterStrength: 0.20
    },
    'Heavy Nodachi': {
        smoothTime: 0.115,
        tipLagMultiplier: 0.130,
        edgeRollMultiplier: 0.180,
        inputFilterStrength: 0.28
    }
};

export class SwordStabilizer {
    /**
     * @param {Object} [config] Initial tuning configuration
     */
    constructor(config = {}) {
        this.enabled = config.enabled !== undefined ? config.enabled : true;

        // Dynamics parameters (Default: Balanced Stance)
        this.smoothTime = config.smoothTime !== undefined ? config.smoothTime : 0.068; // ~68ms response
        this.returnSmoothTime = config.returnSmoothTime !== undefined ? config.returnSmoothTime : 0.095;
        this.maxSpeed = config.maxSpeed !== undefined ? config.maxSpeed : 60.0; // rad/s safety limit
        this.tipLagMultiplier = config.tipLagMultiplier !== undefined ? config.tipLagMultiplier : 0.080;
        this.edgeRollMultiplier = config.edgeRollMultiplier !== undefined ? config.edgeRollMultiplier : 0.115;
        this.inputFilterStrength = config.inputFilterStrength !== undefined ? config.inputFilterStrength : 0.180;
        this.currentPreset = 'Balanced Stance';

        // Physical state (Zero-GC internal primitives)
        this.yaw = 0;
        this.pitch = 0;
        this.roll = 0;
        this._velYaw = { val: 0 };
        this._velPitch = { val: 0 };
        this._filteredTargetX = 0;
        this._filteredTargetY = 0;

        // Telemetry
        this.currentSpeed = 0;
        this.currentAcc = 0;
        this._prevSpeed = 0;

        // Pre-allocated persistent output object for zero heap allocations at 60-144 FPS
        this._output = {
            yaw: 0,
            pitch: 0,
            roll: 0,
            velYaw: 0,
            velPitch: 0,
            speed: 0,
            acceleration: 0
        };

        this._guiFolder = null;
    }

    /**
     * Instantly snap state to a new orientation without physics drag
     * (called when equipping, resetting, or exiting macro playback).
     */
    reset(yaw = 0, pitch = 0) {
        this.yaw = yaw;
        this.pitch = pitch;
        this.roll = 0;
        this._velYaw.val = 0;
        this._velPitch.val = 0;
        this._filteredTargetX = yaw;
        this._filteredTargetY = pitch;
        this.currentSpeed = 0;
        this.currentAcc = 0;
        this._prevSpeed = 0;

        this._output.yaw = yaw;
        this._output.pitch = pitch;
        this._output.roll = 0;
        this._output.velYaw = 0;
        this._output.velPitch = 0;
        this._output.speed = 0;
        this._output.acceleration = 0;
    }

    /**
     * Injects a physical recoil angular velocity impulse directly into the harmonic spring.
     * Used for weapon clashes, parry rebounds, and heavy block deflections.
     * @param {number} yawImpulse - Horizontal rebound angular velocity (rad/s)
     * @param {number} pitchImpulse - Vertical rebound angular velocity (rad/s)
     * @param {number} [rollImpulse=0] - Torsional blade roll kick (rad)
     */
    addRecoilImpulse(yawImpulse, pitchImpulse, rollImpulse = 0) {
        this._velYaw.val += Number(yawImpulse) || 0;
        this._velPitch.val += Number(pitchImpulse) || 0;
        this.roll += Number(rollImpulse) || 0;
    }

    /**
     * Apply a preset configuration.
     * @param {'Nimble Katana' | 'Balanced Stance' | 'Heavy Nodachi'} name
     */
    applyPreset(name) {
        const p = SWORD_WEIGHT_PRESETS[name];
        if (!p) return;
        this.currentPreset = name;
        this.smoothTime = p.smoothTime;
        this.tipLagMultiplier = p.tipLagMultiplier;
        this.edgeRollMultiplier = p.edgeRollMultiplier;
        this.inputFilterStrength = p.inputFilterStrength;
    }

    /**
     * Update stabilization physics for the current frame.
     * @param {number} targetYaw Target horizontal rotation (rad)
     * @param {number} targetPitch Target vertical rotation (rad)
     * @param {number} deltaTime Frame delta in seconds
     * @param {boolean} isHeld Whether sword is actively held/dragged by player
     * @returns {typeof this._output}
     */
    update(targetYaw, targetPitch, deltaTime, isHeld = true) {
        if (!this.enabled || deltaTime <= 0.0001) {
            this.yaw = targetYaw;
            this.pitch = targetPitch;
            this.roll = 0;
            this.currentSpeed = 0;
            this.currentAcc = 0;

            this._output.yaw = targetYaw;
            this._output.pitch = targetPitch;
            this._output.roll = 0;
            this._output.velYaw = 0;
            this._output.velPitch = 0;
            this._output.speed = 0;
            this._output.acceleration = 0;
            return this._output;
        }

        // Clamp extreme dt spikes (e.g. tab unfocus / GC pause) to avoid physics explosion
        const safeDt = Math.min(0.066, deltaTime);

        // 1. Stage 1: Dual-Stage Input Low-Pass Filter
        // Strips erratic mouse sensor polling spikes while preserving sharp intentional stroke deltas
        const filterAlpha = Math.min(1.0, (1.0 - this.inputFilterStrength) * (safeDt * 60.0));
        this._filteredTargetX += (targetYaw - this._filteredTargetX) * filterAlpha;
        this._filteredTargetY += (targetPitch - this._filteredTargetY) * filterAlpha;

        // 2. Stage 2: Adaptive Weight (Responsive at low speed, full heft at high speed)
        // Active hold vs passive return time
        const baseTime = isHeld ? this.smoothTime : this.returnSmoothTime;
        // Subtle agility scaling: low-speed aiming is 15% snappier for crisp guard targeting
        const speedNorm = Math.min(1.0, this.currentSpeed / 8.0);
        const effectiveSmoothTime = lerp(baseTime * 0.85, baseTime, speedNorm);

        // 2nd-Order Critically Damped Harmonic Spring Integration (SmoothDamp)
        this.yaw = this._smoothDamp(this.yaw, this._filteredTargetX, this._velYaw, effectiveSmoothTime, this.maxSpeed, safeDt);
        this.pitch = this._smoothDamp(this.pitch, this._filteredTargetY, this._velPitch, effectiveSmoothTime, this.maxSpeed, safeDt);

        // 3. Stage 3: Dynamic Aerodynamic Roll & Blade Tip Lag
        // - Horizontal swipe: banks the cutting edge into the swing arc (roll angle)
        // - Vertical swipe: lags the blade tip behind the wrist (pitch flex)
        this.roll = clamp(-this._velYaw.val * this.edgeRollMultiplier, -0.45, 0.45);
        const tipPitchLag = clamp(-this._velPitch.val * this.tipLagMultiplier, -0.30, 0.30);

        // 4. Telemetry Calculation
        const prevSpeed = this.currentSpeed;
        this.currentSpeed = Math.hypot(this._velYaw.val, this._velPitch.val);
        this.currentAcc = (this.currentSpeed - prevSpeed) / safeDt;

        // Fill pre-allocated output structure
        this._output.yaw = this.yaw;
        this._output.pitch = this.pitch + tipPitchLag;
        this._output.roll = this.roll;
        this._output.velYaw = this._velYaw.val;
        this._output.velPitch = this._velPitch.val;
        this._output.speed = this.currentSpeed;
        this._output.acceleration = this.currentAcc;

        return this._output;
    }

    /**
     * Mathematically stable 2nd-order critically damped spring integration.
     * Guarantees zero overshoot, asymptotic convergence, and absolute stability at any frame rate.
     */
    _smoothDamp(current, target, currentVelocity, smoothTime, maxSpeed, deltaTime) {
        smoothTime = Math.max(0.0001, smoothTime);
        const omega = 2.0 / smoothTime;
        const x = omega * deltaTime;
        const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);
        let change = current - target;
        const originalTo = target;

        const maxChange = maxSpeed * smoothTime;
        change = Math.max(-maxChange, Math.min(maxChange, change));
        target = current - change;

        const temp = (currentVelocity.val + omega * change) * deltaTime;
        currentVelocity.val = (currentVelocity.val - omega * temp) * exp;
        let output = target + (change + temp) * exp;

        // Prevent overshooting target when returning from displacement
        if (originalTo !== current && ((originalTo - current > 0.0) === (output > originalTo))) {
            output = originalTo;
            currentVelocity.val = (output - originalTo) / deltaTime;
        }
        return output;
    }

    /**
     * Attach debug controls to lil-gui.
     * @param {import('three/addons/libs/lil-gui.module.min.js').GUI} parentGui
     */
    setupGui(parentGui) {
        if (!parentGui) return;

        const folder = parentGui.addFolder('Sword Weight & Stabilization');
        folder.add(this, 'enabled').name('Enable Weight/Stab');
        
        folder.add(this, 'currentPreset', Object.keys(SWORD_WEIGHT_PRESETS)).name('Weight Preset').onChange(v => {
            this.applyPreset(v);
            if (this._guiControllers) {
                this._guiControllers.smoothTime.updateDisplay();
                this._guiControllers.tipLag.updateDisplay();
                this._guiControllers.edgeRoll.updateDisplay();
                this._guiControllers.filter.updateDisplay();
            }
        });

        this._guiControllers = {
            smoothTime: folder.add(this, 'smoothTime', 0.015, 0.20, 0.005).name('Blade Mass (s)'),
            tipLag: folder.add(this, 'tipLagMultiplier', 0.0, 0.25, 0.005).name('Tip Inertia Lag'),
            edgeRoll: folder.add(this, 'edgeRollMultiplier', 0.0, 0.35, 0.005).name('Cutting Edge Roll'),
            filter: folder.add(this, 'inputFilterStrength', 0.0, 0.60, 0.01).name('Jitter Filter')
        };

        const telemetry = { speed: '0.00 rad/s' };
        const speedMonitor = folder.add(telemetry, 'speed').name('Swing Speed').listen().disable();

        // Update telemetry display periodically only when folder is expanded
        this._telemetryInterval = setInterval(() => {
            if (this.enabled && this._guiFolder && !this._guiFolder._closed) {
                telemetry.speed = this.currentSpeed.toFixed(2) + ' rad/s';
            }
        }, 120);

        folder.close();
        this._guiFolder = folder;
        return folder;
    }

    dispose() {
        if (this._telemetryInterval) {
            clearInterval(this._telemetryInterval);
            this._telemetryInterval = null;
        }
        if (this._guiFolder) {
            try { this._guiFolder.destroy(); } catch (e) {}
            this._guiFolder = null;
        }
    }
}
