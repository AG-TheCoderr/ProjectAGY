/**
 * AirBorneSkill.js
 * 
 * Anime-style Psychic Platform Dash character mobility skill for Project A.G.Y.
 * Inherits and wraps AirBorneAbility under the standard ISkill contract.
 * Manages 3-charge pool, progressive recharge, 3D directional velocity injection,
 * and spawns angled psychic footholds on the opposite side of each dash.
 */

import { ISkill } from '../ISkill.js';
import { AirBorneAbility } from './AirBorneAbility.js';

export class AirBorneSkill extends AirBorneAbility {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        super(player);
        this.id = 'airborne';
        this.name = 'Airborne Platform Dash';
    }

    /**
     * Skill is active while dash surge is propagating.
     * @returns {boolean}
     */
    get isActive() {
        return !!this.isDashing;
    }

    /**
     * Activates psychic platform dash if charges are available.
     * @param {Object} [context]
     * @returns {boolean}
     */
    activate(context = null) {
        if (!this.canActivate()) return false;
        return this.execute();
    }

    /**
     * Checks if at least 1 charge is available and not in rapid-chain lockout.
     * @returns {boolean}
     */
    canActivate() {
        return this.charges > 0 && this._chainTimer <= 0;
    }

    /**
     * Emits zero-GC skill state for networking and telemetry.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillState(targetObj = {}) {
        targetObj.id = this.id;
        targetObj.isActive = this.isActive;
        targetObj.cooldown = this.charges < this.maxCharges
            ? Math.max(0, (1.0 - this.rechargeTimer) * this.rechargeCooldown)
            : 0;
        targetObj.charges = this.charges;
        targetObj.chainCount = this.chainCount || 0;
        return targetObj;
    }
}
