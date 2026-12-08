/**
 * TeleportSkill.js
 * 
 * Spatial Blink character mobility skill for Project A.G.Y.
 * Inherits and wraps TeleportAbility under the standard ISkill contract.
 * Manages 3-charge pool, recharge cooldowns, warp trajectory, and ghost particles.
 */

import { ISkill } from './ISkill.js';
import { TeleportAbility } from '../abilities/Teleport.js';

export class TeleportSkill extends TeleportAbility {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        super(player);
        this.id = 'teleport';
        this.name = 'Spatial Blink';
    }

    /**
     * Skill is active while teleport warp effect is running.
     * @returns {boolean}
     */
    get isActive() {
        return !!this.isTeleporting;
    }

    /**
     * Activates teleport blink if charges are available.
     * @param {Object} [context]
     * @returns {boolean}
     */
    activate(context = null) {
        if (!this.canActivate()) return false;
        return this.execute();
    }

    /**
     * Checks if at least 1 charge is available and not currently teleporting.
     * @returns {boolean}
     */
    canActivate() {
        return this.charges > 0 && !this.isTeleporting;
    }

    /**
     * Emits zero-GC skill state for networking and HUD.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillState(targetObj = {}) {
        targetObj.id = this.id;
        targetObj.isActive = this.isActive;
        targetObj.cooldown = this.rechargeTimer;
        targetObj.charges = this.charges;
        return targetObj;
    }
}
