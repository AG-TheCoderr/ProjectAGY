/**
 * WeaponManager.js
 * 
 * Central manager for character physical armaments in Project A.G.Y.
 * Manages weapon inventory, equipped weapon slot, combat mode switching
 * (SWORD vs UNARMED/GRAB), zero-GC update loops, and routes attack inputs.
 */

import { SwordWeapon } from './SwordWeapon.js';

export class WeaponManager {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        this.player = player;
        this.weapons = new Map();
        this.activeWeapon = null;
        this.combatMode = 'SWORD'; // 'SWORD' | 'UNARMED'
        this._scratchMouseMove = { movementX: 0, movementY: 0 };

        // Register default starting weapon (Katana / SwordWeapon)
        const katana = new SwordWeapon(this.player);
        this.registerWeapon(katana);
        this.equipWeapon('katana');
    }

    /**
     * Registers a weapon in the player's weapon registry.
     * @param {IWeapon} weapon
     */
    registerWeapon(weapon) {
        if (!weapon || !weapon.id) return;
        this.weapons.set(weapon.id, weapon);
    }

    /**
     * Retrieves a registered weapon by ID.
     * @param {string} id
     * @returns {IWeapon|null}
     */
    getWeapon(id) {
        return this.weapons.get(id) || null;
    }

    /**
     * Equips a weapon by ID into the active combat slot.
     * @param {string} id
     */
    equipWeapon(id) {
        const weapon = this.weapons.get(id);
        if (!weapon) return;
        if (this.activeWeapon && this.activeWeapon !== weapon) {
            this.activeWeapon.unequip();
        }
        this.activeWeapon = weapon;
        this.activeWeapon.isEquipped = true;
    }

    /**
     * Switches combat mode between SWORD and UNARMED / GRAB.
     * @param {'SWORD'|'UNARMED'|'GRAB'} mode
     */
    setCombatMode(mode) {
        const standardMode = (mode === 'GRAB') ? 'UNARMED' : mode;
        if (this.combatMode === standardMode && this.player && this.player.input && this.player.input.wheelSword) return;
        this.combatMode = standardMode;

        // Re-equip dropped sword if switching back to SWORD mode
        if (this.combatMode === 'SWORD' && this.activeWeapon && !this.activeWeapon.sword && this.activeWeapon.droppedSword) {
            this.activeWeapon.equip(this.activeWeapon.droppedSword);
        }

        // Hide/Show active sword mesh
        if (this.activeWeapon && this.activeWeapon.sword) {
            this.activeWeapon.sword.traverse((child) => {
                if (child.isMesh) child.visible = (this.combatMode === 'SWORD');
            });
        }

        // Synchronize weapon wheel UI display
        if (this.player && this.player.input) {
            this.player.input.updateWeaponWheelDisplay(this.combatMode);
        }

        // Notify HUD
        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setWeaponMode === 'function') {
            window.playerHud.setWeaponMode(this.combatMode === 'SWORD' ? 'KATANA' : 'GRAB');
        }

        // Audio feedback chime / sheathe
        if (typeof window !== 'undefined' && window.audioManager) {
            if (this.combatMode === 'SWORD' && typeof window.audioManager.playKatanaChime === 'function') {
                window.audioManager.playKatanaChime(0.4);
            } else if (this.combatMode === 'UNARMED' && typeof window.audioManager.playSwordSheathe === 'function') {
                window.audioManager.playSwordSheathe({ drop: false });
            }
        }
    }

    /**
     * Routes attack button down event into active weapon.
     * @param {Object} [inputContext]
     */
    startAttack(inputContext = null) {
        if (this.activeWeapon && this.combatMode === 'SWORD') {
            this.activeWeapon.onAttackStart(inputContext);
        }
    }

    /**
     * Routes attack button release event into active weapon.
     */
    endAttack() {
        if (this.activeWeapon) {
            this.activeWeapon.onAttackEnd();
        }
    }

    /**
     * Routes mouse movement deltas into active weapon for freestyle cutting.
     * @param {{movementX: number, movementY: number}} event
     * @param {Function} [origMouseMove]
     */
    handleMouseMove(event, origMouseMove) {
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        if (!is3P && this.activeWeapon && this.activeWeapon.swordHeld && this.combatMode === 'SWORD') {
            this.activeWeapon.onMouseMove(event, origMouseMove);
        } else {
            if (!is3P && this.player?.strikeInputMode === 'procedural' && this.activeWeapon && this.combatMode === 'SWORD' && typeof this.activeWeapon.handleProceduralLookSway === 'function') {
                this.activeWeapon.handleProceduralLookSway(event);
            }
            if (typeof origMouseMove === 'function') {
                const aimSens = (this.player && this.player.aimSensitivity !== undefined) ? this.player.aimSensitivity : 1.0;
                if (aimSens === 1.0) {
                    origMouseMove(event);
                } else {
                    this._scratchMouseMove.movementX = (event.movementX || 0) * aimSens;
                    this._scratchMouseMove.movementY = (event.movementY || 0) * aimSens;
                    origMouseMove(this._scratchMouseMove);
                }
            }
        }
    }

    /**
     * Zero-GC 60 FPS update tick for active weapon.
     * @param {number} deltaTime
     */
    update(deltaTime) {
        if (this.activeWeapon) {
            this.activeWeapon.update(deltaTime);
        }
    }

    /**
     * Emits zero-GC snapshot of active weapon state for networking.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getCombatState(targetObj = {}) {
        if (this.activeWeapon) {
            return this.activeWeapon.getCombatState(targetObj);
        }
        return targetObj;
    }

    /**
     * Disposes all registered weapons and clears references.
     */
    dispose() {
        for (const weapon of this.weapons.values()) {
            weapon.dispose();
        }
        this.weapons.clear();
        this.activeWeapon = null;
        this.player = null;
    }
}
