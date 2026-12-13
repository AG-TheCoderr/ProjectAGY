/**
 * SprintSkill.js
 * 
 * Athletic Sprint character mobility skill for Project A.G.Y.
 * Implements ISkill contract.
 * Manages sprint state, forward motion validation, and stamina drain coordination.
 */

import { ISkill } from './ISkill.js';

export class SprintSkill extends ISkill {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        super('sprint', 'Athletic Sprint', player);
        this.isSprinting = false;
        this.isActuallySprinting = false;
        this.staminaDrainRate = 20; // Stamina per second (smooth 5.0s full sprint, continuous non-burst drain)
        this.params = {
            sprintFovBoost: 13,
            fovLerpSpeed: 0.15
        };
        this.currentSprintFovOffset = 0;
    }

    dispose() {
        this.isSprinting = false;
        this.isActuallySprinting = false;
        super.dispose();
    }

    /**
     * Updates sprint active status based on player input, momentum, and stamina.
     * @param {boolean} isMoving
     * @param {number} [delta=0.016]
     */
    update(isMoving, delta = 0.016) {
        if (this.player && this.player.input) {
            this.isSprinting = this.player.input.isSprinting;
        }

        if (this.player && this.player.isStaminaExhausted) {
            this.isSprinting = false;
        }

        this.isActuallySprinting = !!(this.isSprinting && isMoving && !(this.player && this.player.isStaminaExhausted));
    }

    /**
     * Skill is active when character is actually sprinting with forward momentum.
     * @returns {boolean}
     */
    get isActive() {
        return !!this.isActuallySprinting;
    }

    set isActive(val) {
        this.isActuallySprinting = !!val;
    }

    /**
     * Emits zero-GC skill state for networking and telemetry.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillState(targetObj = {}) {
        targetObj.id = this.id;
        targetObj.isActive = this.isActive;
        targetObj.cooldown = 0;
        targetObj.charges = 1;
        return targetObj;
    }
}
