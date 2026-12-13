/**
 * SkillManager.js
 * 
 * Central manager for character skills and abilities in Project A.G.Y.
 * Coordinates skill lifecycles (Sprint, Teleport, Launch), handles cooldowns,
 * stamina consumption gating, charges, zero-GC update loops, and network snapshots.
 */

import { SprintSkill } from './SprintSkill.js';
import { TeleportSkill } from './TeleportSkill.js';
import { LaunchSkill } from './LaunchSkill.js';
import { AirBorneSkill } from './AirBorne/AirBorneSkill.js';

function loadSavedMobilitySkillId() {
    try {
        const storage = (typeof window !== 'undefined' && window.localStorage) ? window.localStorage : null;
        if (!storage) return 'airborne';
        const rawTree = storage.getItem('agy_skill_tree_v1');
        if (rawTree) {
            const parsed = JSON.parse(rawTree);
            if (parsed && (parsed.activeMobilitySkill === 'airborne' || parsed.activeMobilitySkill === 'teleport')) {
                return parsed.activeMobilitySkill;
            }
        }
        const rawCustom = storage.getItem('agy_customization');
        if (rawCustom) {
            const parsed = JSON.parse(rawCustom);
            if (parsed && Array.isArray(parsed.loadout) && parsed.loadout.includes('Phase Step') && !parsed.loadout.includes('AirBorne Dash')) {
                return 'teleport';
            }
        }
    } catch (_) {}
    return 'airborne';
}

export class SkillManager {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        this.player = player;
        this.skills = new Map();
        this.activeMobilitySkillId = loadSavedMobilitySkillId(); // Synced with Skill Tree ('airborne' | 'teleport')

        // Register core character mobility skills
        this.registerSkill(new SprintSkill(this.player));
        this.registerSkill(new TeleportSkill(this.player));
        this.registerSkill(new LaunchSkill(this.player));
        const airborneSkill = new AirBorneSkill(this.player);
        airborneSkill.activeMobilityChoice = this.activeMobilitySkillId;
        this.registerSkill(airborneSkill);
    }

    /**
     * Registers a skill in the manager.
     * @param {ISkill} skill
     */
    registerSkill(skill) {
        if (!skill || !skill.id) return;
        this.skills.set(skill.id, skill);
    }

    /**
     * Retrieves a registered skill by ID.
     * @param {string} id
     * @returns {ISkill|null}
     */
    getSkill(id) {
        return this.skills.get(id) || null;
    }

    /**
     * Sets which mobility skill responds to the E key ('airborne' or 'teleport').
     * @param {string} id
     */
    setActiveMobilitySkill(id) {
        if (this.skills.has(id)) {
            this.activeMobilitySkillId = id;
            const air = this.skills.get('airborne');
            if (air) {
                air.activeMobilityChoice = id;
                if (air._mobilityChoiceCtrl && typeof air._mobilityChoiceCtrl.updateDisplay === 'function') {
                    air._mobilityChoiceCtrl.updateDisplay();
                }
            }
            const active = this.skills.get(id);
            if (active && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
                window.playerHud.setTeleportCharges(active.charges, active.maxCharges);
            }
        }
    }

    /**
     * Gets the currently active mobility skill.
     * @returns {ISkill}
     */
    getActiveMobilitySkill() {
        return this.skills.get(this.activeMobilitySkillId) || this.skills.get('airborne') || this.skills.get('teleport');
    }

    /**
     * Activates a skill by ID.
     * @param {string} id
     * @param {Object} [context]
     * @returns {boolean} Whether activation succeeded
     */
    activateSkill(id, context = null) {
        const skill = this.skills.get(id);
        if (!skill) return false;
        return skill.activate(context);
    }

    /**
     * Advances all registered skills, updates stamina mechanics, and ticks cooldowns.
     * @param {number} deltaTime
     * @param {boolean} [isMoving=false]
     * @param {number} [moveForward=0]
     */
    update(deltaTime, isMoving = false, moveForward = 0) {
        const sprint = this.skills.get('sprint');
        if (sprint) {
            sprint.update(isMoving, deltaTime);
            // Continuous (non-burst) sprint stamina drain only while actively sprinting
            const sprintActive = sprint.isActuallySprinting || Boolean(this.player && this.player._bodyInput && this.player._bodyInput.sprint && isMoving && !this.player.isStaminaExhausted);
            if (sprintActive && this.player && typeof this.player.consumeStamina === 'function') {
                this.player.consumeStamina(sprint.staminaDrainRate * deltaTime, false);
            }
        }

        const teleport = this.skills.get('teleport');
        if (teleport) {
            teleport.update(deltaTime);
        }

        const launch = this.skills.get('launch');
        if (launch) {
            launch.update(deltaTime);
        }

        const airborne = this.skills.get('airborne');
        if (airborne) {
            airborne.update(deltaTime);
        }
    }

    /**
     * Emits zero-GC snapshot of active skills for networking and telemetry.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getSkillSnapshot(targetObj = {}) {
        let activeId = null;
        let phase = 'idle';

        const airborne = this.skills.get('airborne');
        const teleport = this.skills.get('teleport');
        if (airborne && airborne.isActive) {
            activeId = 'airborne';
            phase = 'active';
        } else if (teleport && teleport.isTeleporting) {
            activeId = 'teleport';
            phase = 'active';
        } else {
            const launch = this.skills.get('launch');
            if (launch && (launch.isCharging || launch.isSpringPausing)) {
                activeId = 'launch';
                phase = 'windup';
            } else if (launch && launch.isLaunched) {
                activeId = 'launch';
                phase = 'active';
            } else {
                const sprint = this.skills.get('sprint');
                if (sprint && sprint.isActuallySprinting) {
                    activeId = 'sprint';
                    phase = 'active';
                }
            }
        }

        targetObj.activeId = activeId;
        targetObj.phase = phase;
        return targetObj;
    }

    /**
     * Disposes all registered skills and clears references.
     */
    dispose() {
        for (const skill of this.skills.values()) {
            skill.dispose();
        }
        this.skills.clear();
        this.player = null;
    }
}
