/**
 * SwordWeapon.js
 * 
 * Concrete Katana physical weapon implementation for Project A.G.Y.
 * Encapsulates the 3D Katana mesh, bone socket mounts (combatMount, gripAnchor),
 * stance poses, blade edge collision nodes, trail ribbons, and attack movesets
 * (freestyle 360° mouse-drag slicing and scripted macro combos).
 */

import { IWeapon } from './IWeapon.js';
import { SlashAbility } from '../abilities/Slash.js';
import { eventBus } from '../../../engine/events/GameEventBus.js';
import { GameEvents } from '../../../engine/events/GameEvents.js';

export class SwordWeapon extends SlashAbility {
    /**
     * @param {Object} player - Local Player instance
     */
    constructor(player) {
        super(player);
        this.id = 'katana';
        this.name = 'Cyber Katana';
        this.isEquipped = true;
        this.isAttacking = false;
    }

    /**
     * Initiates weapon attack (freestyle hold or scripted tap combo).
     * @param {Object} [inputContext]
     */
    onAttackStart(inputContext = null) {
        if (!this.sword) return;
        this.isAttacking = true;
        eventBus.emit(GameEvents.WEAPON_ATTACK_START);

        const is3P = (inputContext && inputContext.is3P !== undefined)
            ? inputContext.is3P
            : Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');

        const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';
        if (is3P) {
            this.swordHeld = false;
            this.triggerThirdPersonAttack();
        } else if (strikeMode === 'tap') {
            this.swordHeld = false;
            this.triggerMacroCombo();
        } else if (strikeMode === 'procedural') {
            if (this.macroPlayer && this.macroPlayer.isPlaying) {
                this.macroPlayer.stop(this.swordPivot);
            }
            this.swordHeld = false;
            this.triggerProceduralSlash();
        } else {
            if (this.macroPlayer && this.macroPlayer.isPlaying) {
                this.macroPlayer.stop(this.swordPivot);
            }
            this.swordHeld = true;
        }
    }

    /**
     * Releases weapon attack state on mouse/key up.
     */
    onAttackEnd() {
        this.isAttacking = false;
        this.swordHeld = false;
        eventBus.emit(GameEvents.WEAPON_ATTACK_END);
    }

    /**
     * Routes dynamic mouse movements for freestyle angular slicing.
     * @param {{movementX: number, movementY: number}} event
     * @param {Function} [origMouseMove]
     */
    onMouseMove(event, origMouseMove) {
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        if (is3P) {
            if (typeof origMouseMove === 'function') origMouseMove(event);
            return;
        }
        this.handleMouseMovement(event, origMouseMove);
    }

    /**
     * Raises katana into defensive guard stance across chest/torso.
     */
    onGuardStart() {
        this.isGuarding = true;
        if (typeof this._cancelProceduralSlash === 'function') {
            this._cancelProceduralSlash();
        }
        this._tpTrailStarted = false;
        this.player?.body?.cancel3PAttack?.();
    }

    /**
     * Lowers defensive guard stance.
     */
    onGuardEnd() {
        this.isGuarding = false;
    }

    /**
     * Emits zero-GC snapshot of weapon transform and swing status for networking.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getCombatState(targetObj = {}) {
        if (!this.sword) return targetObj;
        const sp = this.sword.position;
        if (!targetObj.swordPos) targetObj.swordPos = { x: 0, y: 0, z: 0 };
        targetObj.swordPos.x = Math.round(sp.x * 100) / 100;
        targetObj.swordPos.y = Math.round(sp.y * 100) / 100;
        targetObj.swordPos.z = Math.round(sp.z * 100) / 100;
        targetObj.swordHeld = !!this.swordHeld;
        targetObj.isSwinging = !!(
            this._strokeActive ||
            this._procIsCutting ||
            (this.player?.body?.animator?.tpIsCutting) ||
            (this.macroPlayer && this.macroPlayer.isPlaying)
        );
        targetObj.isGuarding = !!this.isGuarding;
        return targetObj;
    }
}
