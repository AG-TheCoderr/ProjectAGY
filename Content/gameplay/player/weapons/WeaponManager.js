/**
 * WeaponManager.js
 * 
 * Central manager for character physical armaments in Project A.G.Y.
 * Manages weapon inventory, equipped weapon slot, combat mode switching
 * (SWORD, BOW, SCYTHE and UNARMED/GRAB), zero-GC update loops, and routes attack inputs.
 */

import { PALM_PITCH } from './SwordGrip.js';
import { ScytheWeapon } from './ScytheWeapon.js';
import { BowWeapon } from './BowWeapon.js';
import { UnarmedWeapon } from './UnarmedWeapon.js';
import { SwordWeapon } from './SwordWeapon.js';

export class WeaponManager {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        this.player = player;
        this.weapons = new Map();
        this.activeWeapon = null;
        this.strikeSeq = 0;
        this.combatMode = 'SWORD'; // 'SWORD' | 'BOW' | 'SCYTHE' | 'UNARMED'
        this._scratchMouseMove = { movementX: 0, movementY: 0 };

        // Register default starting weapon (Katana / SwordWeapon)
        const katana = new SwordWeapon(this.player);
        this.registerWeapon(katana);
        this.bow = new BowWeapon(player);
        this.registerWeapon(this.bow);
        this.scythe = new ScytheWeapon(player);
        this.registerWeapon(this.scythe);
        this.unarmed = new UnarmedWeapon(player);
        this.registerWeapon(this.unarmed);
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
        if (id === 'unarmed') this.setCombatMode('UNARMED');
        else if (id === 'scythe') this.setCombatMode('SCYTHE');
        else if (id === 'yumi' || id === 'katana') {
            this.setCombatMode(id === 'yumi' ? 'BOW' : 'SWORD');
        }
    }

    /** Switch without dropping the katana or invalidating its socket. */
    setCombatMode(mode) {
        const dropped = mode === 'GRAB';
        const next = dropped ? 'UNARMED' : mode;
        if (next !== 'SWORD' && next !== 'BOW' && next !== 'SCYTHE' && next !== 'UNARMED') return;
        const p = this.player;
        const katana = this.getWeapon('katana');
        if (this.activeWeapon && this.combatMode === next) return;
        if (this.activeWeapon) {
            if (!dropped && ((p.actionCoordinator && !p.actionCoordinator.canPerform('weapon_swap')) ||
                p.input?.isAttackDown || katana.swordHeld || katana._strokeActive ||
                katana.macroPlayer?.isPlaying || katana._procActive ||
                this.scythe.isAttacking || this.scythe.lock > 0 ||
                this.bow.isAttacking || this.bow.readyAt > performance.now() ||
                this.unarmed.isAttacking || this.unarmed.lock > 0)) return;
            p.actionCoordinator?.clearQueuedAttack?.();
            katana.resetExchange();
            if (p.body?.animator?.tpAttackActive) p.body.cancel3PAttack();
            // Once unequipped the sword gets no updates. Retire its whole
            // pool now, including any earlier cut still fading in the scene.
            katana.trail?.clear?.();
            if (this.activeWeapon !== katana) this.activeWeapon.unequip();
            if (next === 'BOW') this.bow.equip();
            if (next === 'SCYTHE') this.scythe.equip();
            if (next === 'UNARMED') this.unarmed.equip();
            if (p.body?.swordArmIK) p.body.swordArmIK.isSpringInitialized = false;
            const palm = p.body?.skeleton?.palmR;
            if (palm) palm.rotation.x = next === 'SWORD' && katana.sword ? PALM_PITCH : 0;
        }
        this.combatMode = next;
        this.activeWeapon = next === 'SCYTHE' ? this.scythe : next === 'BOW' ? this.bow : next === 'UNARMED' ? this.unarmed : katana;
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
        p.mobileControls?.setBowMode?.(next === 'BOW', next === 'UNARMED', next === 'SCYTHE');

        // Synchronize weapon wheel UI display
        if (this.player && this.player.input) {
            this.player.input.updateWeaponWheelDisplay?.(this.combatMode);
        }

        // Notify HUD
        if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setWeaponMode === 'function') {
            window.playerHud.setWeaponMode(this.combatMode === 'SWORD' ? 'KATANA' : this.combatMode === 'BOW' ? 'YUMI' : this.combatMode);
        }

        // Audio feedback chime / sheathe
        if (typeof window !== 'undefined' && window.audioManager) {
            if (this.combatMode === 'SWORD' && typeof window.audioManager.playKatanaChime === 'function') {
                window.audioManager.playKatanaChime(0.4);
            } else if (!dropped && this.combatMode === 'UNARMED' && typeof window.audioManager.playSwordSheathe === 'function') {
                window.audioManager.playSwordSheathe({ drop: false });
            }
        }
    }

    // The referee tracks one melee sequence across weapon swaps.
    nextStrikeSequence() {
        return ++this.strikeSeq;
    }

    /**
     * Routes attack button down event into active weapon.
     * @param {Object} [inputContext]
     */
    startAttack(inputContext = null) {
        if (this.combatMode === 'BOW') return this.bow.onAttackStart();
        this.activeWeapon?.onAttackStart(inputContext);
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
            if (this.player?.strikeInputMode === 'tap' && this.activeWeapon && this.combatMode === 'SWORD' && typeof this.activeWeapon.handleProceduralLookSway === 'function') {
                this.activeWeapon.handleProceduralLookSway(event);
            }
            if (typeof origMouseMove === 'function') {
                const aimSens = (this.player?.aimSensitivity ?? 1) * this.bow.lookSensitivity();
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
        targetObj.scythe = targetObj.unarmed = targetObj.hasBow = targetObj.bowHeld = false;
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
        this.bow = this.unarmed = this.scythe = null;
        this.activeWeapon = null;
        this.player = null;
    }
}
