/**
 * LaunchSkill.js
 * 
 * Charged Dash Leap mobility skill for Project A.G.Y.
 * Inherits and wraps LaunchAbility under the standard ISkill contract.
 * Manages sprint jump kinetic charging, rocket leap propulsion, and landing slides.
 */

import { ISkill } from './ISkill.js';
import { LaunchAbility } from '../abilities/Launch.js';

export class LaunchSkill extends LaunchAbility {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        super(player);
        this.id = 'launch';
        this.name = 'Charged Dash Leap';
    }

    /**
     * Skill is active while charging or airborne from launch leap.
     * @returns {boolean}
     */
    get isActive() {
        return !!(this.isCharging || this.isSpringPausing || this.isLaunched);
    }

    /**
     * Activates or triggers the launch sequence.
     * @param {Object} [context]
     * @returns {boolean}
     */
    activate(context = null) {
        if (this.isCharging) {
            this.executeLaunch();
            return true;
        }
        return false;
    }

    /**
     * Emits zero-GC skill state for networking and HUD.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillState(targetObj = {}) {
        targetObj.id = this.id;
        targetObj.isActive = this.isActive;
        targetObj.isCharging = !!this.isCharging;
        targetObj.chargeTime = this.chargeTime;
        return targetObj;
    }
}
