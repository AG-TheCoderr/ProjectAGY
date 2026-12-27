/**
 * WeaponManager.js
 * 
 * Central manager for character physical armaments in Project A.G.Y.
 * Manages weapon inventory, equipped weapon slot, combat mode switching
 * (SWORD, BOW and UNARMED/GRAB), zero-GC update loops, and routes attack inputs.
 */

import { PALM_PITCH } from './SwordGrip.js';
import { BowWeapon } from './BowWeapon.js';
import { SwordWeapon } from './SwordWeapon.js';

export class WeaponManager {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        this.player = player;
        this.weapons = new Map();
        this.activeWeapon = null;
        this.combatMode = 'SWORD'; // 'SWORD' | 'BOW' | 'UNARMED'
        this._scratchMouseMove = { movementX: 0, movementY: 0 };

        // Register default starting weapon (Katana / SwordWeapon)
        const katana = new SwordWeapon(this.player);
        this.registerWeapon(katana);
        this.bow = new BowWeapon(player);
        this.registerWeapon(this.bow);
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
        if (id === 'yumi' || id === 'katana') {
            this.setCombatMode(id === 'yumi' ? 'BOW' : 'SWORD');
        }
    }

    /** Switch without dropping the katana or invalidating its socket. */
    setCombatMode(mode) {
        const next = mode === 'GRAB' ? 'UNARMED' : mode;
        const p = this.player;
        const katana = this.getWeapon('katana');
        if (this.activeWeapon && this.combatMode === next) return;
        if (this.activeWeapon && (next === 'BOW' || this.combatMode === 'BOW')) {
            if ((p.actionCoordinator && !p.actionCoordinator.canPerform('weapon_swap')) ||
                p.input?.isAttackDown || katana.swordHeld || katana._strokeActive ||
                katana.macroPlayer?.isPlaying || katana._procActive ||
                this.bow.pressed || this.bow.retreat > 0 || this.bow.readyAt > performance.now()) return;
            p.actionCoordinator?.clearQueuedAttack?.();
            katana.resetExchange();
            if (p.body?.animator?.tpAttackActive) p.body.cancel3PAttack();
            katana.trail?.breakTrail?.();
            if (next === 'BOW') this.bow.equip();
            else this.bow.unequip();
            if (p.body?.swordArmIK) p.body.swordArmIK.isSpringInitialized = false;
            const palm = p.body?.skeleton?.palmR;
            if (palm) palm.rotation.x = next === 'SWORD' && katana.sword ? PALM_PITCH : 0;
        }
        this.combatMode = next;
        this.activeWeapon = next === 'BOW' ? this.bow : katana;
        katana.isEquipped = next === 'SWORD';
        if (next === 'SWORD' && !katana.sword && katana.droppedSword) {
            katana.equip(katana.droppedSword);
        }
        if (katana.sword) {
            katana.sword.visible = next === 'SWORD';
            katana.sword.traverse(child => {
                if (child.isMesh) child.visible = next === 'SWORD';
            });
        }
        p.mobileControls?.setBowMode?.(next === 'BOW');

        // Synchronize weapon wheel UI display
        if (this.player && this.player.input) {
            this.player.input.updateWeaponWheelDisplay?.(this.combatMode);
        }

        // Notify HUD
        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setWeaponMode === 'function') {
            window.playerHud.setWeaponMode(this.combatMode === 'SWORD' ? 'KATANA' : this.combatMode === 'BOW' ? 'YUMI' : 'GRAB');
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
        if (this.combatMode === 'BOW') return this.bow.onAttackStart();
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
        if (this.bow.moveAim(event.movementX, event.movementY)) return;
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        if (!is3P && this.activeWeapon && this.activeWeapon.swordHeld && this.combatMode === 'SWORD') {
            this.activeWeapon.onMouseMove(event, origMouseMove);
        } else {
            if (this.player?.strikeInputMode === 'tap' && this.activeWeapon && this.combatMode === 'SWORD' && typeof this.activeWeapon.handleProceduralLookSway === 'function') {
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
        if (this.activeWeapon && this.activeWeapon !== this.bow) {
            this.activeWeapon.update(deltaTime);
        }
    }

    /**
     * Emits zero-GC snapshot of active weapon state for networking.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getCombatState(targetObj = {}) {
        targetObj.hasBow = targetObj.bowHeld = false;
        targetObj.hasSword = !!this.activeWeapon?.sword;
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
        this.bow = null;
        this.activeWeapon = null;
        this.player = null;
    }
}
