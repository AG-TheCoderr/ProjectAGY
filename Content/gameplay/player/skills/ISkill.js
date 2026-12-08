/**
 * ISkill.js
 * 
 * Abstract base class and standard lifecycle contract for character skills in Project A.G.Y.
 * Skills represent innate player mobility, combat, or utility techniques (Sprint, Teleport, Launch)
 * with dedicated cooldowns, charges, stamina costs, and network replication states.
 */

export class ISkill {
    /**
     * @param {string} id - Unique skill identifier (e.g. 'sprint', 'teleport', 'launch')
     * @param {string} name - Human-readable skill name
     * @param {Object} player - Local Player instance
     * @param {Object} [options]
     */
    constructor(id, name, player, options = {}) {
        this.id = id;
        this.name = name;
        this.player = player;
        this.cooldown = options.cooldown || 0;
        this.cooldownTimer = 0;
        this.staminaCost = options.staminaCost || 0;
        this.charges = options.charges ?? 1;
        this.maxCharges = options.maxCharges ?? 1;
        this.isActive = false;
    }

    /**
     * Checks whether the skill can be currently activated.
     * @returns {boolean}
     */
    canActivate() {
        if (this.cooldownTimer > 0) return false;
        if (this.charges <= 0) return false;
        if (this.staminaCost > 0 && this.player && this.player.stamina < this.staminaCost) return false;
        return true;
    }

    /**
     * Activates the skill.
     * @param {Object} [context]
     * @returns {boolean} Whether activation succeeded
     */
    activate(context = null) {
        if (!this.canActivate()) return false;
        this.isActive = true;
        if (this.staminaCost > 0 && this.player) {
            this.player.consumeStamina(this.staminaCost);
        }
        return true;
    }

    /**
     * Deactivates or cancels the skill.
     */
    deactivate() {
        this.isActive = false;
    }

    /**
     * Advances per-frame cooldowns, charges, and ongoing skill mechanics.
     * @param {number} deltaTime
     */
    update(deltaTime) {
        if (this.cooldownTimer > 0) {
            this.cooldownTimer = Math.max(0, this.cooldownTimer - deltaTime);
        }
    }

    /**
     * Emits zero-GC snapshot of skill status for HUD and networking.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillState(targetObj = {}) {
        targetObj.id = this.id;
        targetObj.isActive = this.isActive;
        targetObj.cooldown = this.cooldownTimer;
        targetObj.charges = this.charges;
        return targetObj;
    }

    /**
     * Cleans up resources, timers, and references.
     */
    dispose() {
        this.player = null;
    }
}
