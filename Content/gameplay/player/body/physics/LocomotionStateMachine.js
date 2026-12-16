/**
 * Project A.G.Y — LocomotionStateMachine.js
 * 
 * Formal, deterministic Locomotion State Machine for player physics.
 * Eliminates 30-60 Hz micro-flickering, phantom landings, and gait resets
 * by guarding all locomotion state transitions behind explicit rules and hysteresis timers.
 */

export const LocomotionState = Object.freeze({
  GROUNDED: 'GROUNDED',
  PRE_JUMP_SQUAT: 'PRE_JUMP_SQUAT',
  AIRBORNE_ASCENT: 'AIRBORNE_ASCENT',
  AIRBORNE_FALL: 'AIRBORNE_FALL',
  LANDING_RECOVERY: 'LANDING_RECOVERY',
  RAGDOLL: 'RAGDOLL'
});

export class LocomotionStateMachine {
  /**
   * @param {Object} [options]
   */
  constructor(options = {}) {
    this.options = {
      airborneHysteresis: 0.080,          // Duration (s) to absorb single-frame micro-seam jitter
      landingRecoveryDuration: 0.035,     // Duration (s) of landing impact cushion
      fallSpeedThreshold: -3.0,           // Vertical velocity below which falling is declared
      ...options
    };

    this.currentState = LocomotionState.GROUNDED;
    this.previousState = LocomotionState.GROUNDED;
    this.stateTime = 0.0;
    this.airborneHysteresisTimer = 0.0;

    // Callbacks
    this.onStateChange = options.onStateChange ?? null;
  }

  get state() {
    return this.currentState;
  }

  get isGrounded() {
    return this.currentState === LocomotionState.GROUNDED ||
           this.currentState === LocomotionState.PRE_JUMP_SQUAT ||
           this.currentState === LocomotionState.LANDING_RECOVERY;
  }

  get isAirborne() {
    return this.currentState === LocomotionState.AIRBORNE_ASCENT ||
           this.currentState === LocomotionState.AIRBORNE_FALL;
  }

  get isJumping() {
    return this.currentState === LocomotionState.PRE_JUMP_SQUAT ||
           this.currentState === LocomotionState.AIRBORNE_ASCENT;
  }

  /**
   * Deterministic state reset (used on teleports, respawns, and ragdoll exits so stale
   * LANDING_RECOVERY hysteresis never leaks into mid-air frames).
   * @param {string} [initialState=LocomotionState.GROUNDED]
   */
  reset(initialState = LocomotionState.GROUNDED) {
    this.currentState = initialState;
    this.previousState = initialState;
    this.stateTime = 0.0;
    this.airborneHysteresisTimer = 0.0;
  }

  /**
   * Internal transition handler.
   * @private
   */
  _transition(nextState) {
    if (this.currentState === nextState) return;

    this.previousState = this.currentState;
    this.currentState = nextState;
    this.stateTime = 0.0;

    this.onStateChange?.(nextState, this.previousState);
  }

  /**
   * Evaluates state machine conditions and transitions each physics tick.
   * 
   * @param {number} dt - Timestep in seconds
   * @param {Object|boolean} ctxOrKccGrounded - Frame physics context object OR boolean kccGrounded
   * @param {number} [argVy=0] - Vertical velocity vy if passing positional args
   * @param {boolean} [argIsJumpCompressing=false] - Pre-jump squat state if positional
   * @param {boolean} [argIsRagdollActive=false] - Ragdoll state if positional
   * @returns {string} Current LocomotionState
   */
  update(dt, ctxOrKccGrounded, argVy = 0, argIsJumpCompressing = false, argIsRagdollActive = false) {
    this.stateTime += dt;

    let kccGrounded, vy, isJumpCompressing, isRagdollActive;
    if (typeof ctxOrKccGrounded === 'object' && ctxOrKccGrounded !== null) {
      kccGrounded = ctxOrKccGrounded.kccGrounded;
      vy = ctxOrKccGrounded.vy;
      isJumpCompressing = ctxOrKccGrounded.isJumpCompressing;
      isRagdollActive = ctxOrKccGrounded.isRagdollActive;
    } else {
      kccGrounded = !!ctxOrKccGrounded;
      vy = argVy;
      isJumpCompressing = argIsJumpCompressing;
      isRagdollActive = argIsRagdollActive;
    }

    // 1. Ragdoll override has absolute priority
    if (isRagdollActive) {
      if (this.currentState !== LocomotionState.RAGDOLL) {
        this._transition(LocomotionState.RAGDOLL);
      }
      return this.currentState;
    } else if (this.currentState === LocomotionState.RAGDOLL) {
      // Exiting ragdoll
      this._transition(kccGrounded ? LocomotionState.GROUNDED : LocomotionState.AIRBORNE_FALL);
      return this.currentState;
    }

    // 2. State-specific transition logic
    switch (this.currentState) {
      case LocomotionState.GROUNDED:
        if (isJumpCompressing) {
          this._transition(LocomotionState.PRE_JUMP_SQUAT);
        } else if (vy > 0.5) {
          // Explosive sprint jump takeoff or external upward impulse
          this._transition(LocomotionState.AIRBORNE_ASCENT);
          this.airborneHysteresisTimer = 0.0;
        } else if (!kccGrounded) {
          // Ground contact lost: tick hysteresis timer
          this.airborneHysteresisTimer += dt;
          if (this.airborneHysteresisTimer > this.options.airborneHysteresis || vy < this.options.fallSpeedThreshold) {
            this._transition(LocomotionState.AIRBORNE_FALL);
            this.airborneHysteresisTimer = 0.0;
          }
        } else {
          // Firm ground contact: reset hysteresis
          this.airborneHysteresisTimer = 0.0;
        }
        break;

      case LocomotionState.PRE_JUMP_SQUAT:
        if (!isJumpCompressing) {
          if (vy > 0) {
            this._transition(LocomotionState.AIRBORNE_ASCENT);
          } else {
            this._transition(LocomotionState.GROUNDED);
          }
        }
        break;

      case LocomotionState.AIRBORNE_ASCENT:
        if (vy <= 0) {
          // Reached parabolic apex, beginning descent
          this._transition(LocomotionState.AIRBORNE_FALL);
        } else if (kccGrounded && this.stateTime > 0.05) {
          // Landed prematurely (e.g. hit an overhang or tall platform)
          this._transition(LocomotionState.LANDING_RECOVERY);
        }
        break;

      case LocomotionState.AIRBORNE_FALL:
        if (kccGrounded) {
          // Touchdown on terrain
          this._transition(LocomotionState.LANDING_RECOVERY);
        }
        break;

      case LocomotionState.LANDING_RECOVERY:
        if (vy > 0.5) {
          this._transition(LocomotionState.AIRBORNE_ASCENT);
          this.airborneHysteresisTimer = 0.0;
        } else if (this.stateTime >= this.options.landingRecoveryDuration) {
          this._transition(LocomotionState.GROUNDED);
        }
        break;
    }

    return this.currentState;
  }
}
