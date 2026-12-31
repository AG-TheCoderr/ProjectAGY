/**
 * SwordWeapon.js
 * 
 * Concrete Katana physical weapon implementation for Project A.G.Y.
 * Encapsulates the 3D Katana mesh, bone socket mounts (combatMount, gripAnchor),
 * stance poses, blade edge collision nodes, trail ribbons, and attack movesets
 * (freestyle 360° mouse-drag slicing and scripted macro combos).
 */

import { MeleeAssist } from './MeleeAssist.js';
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
        this.assist = new MeleeAssist();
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
        this.isGuarding = false;
        eventBus.emit(GameEvents.WEAPON_ATTACK_START);

        const is3P = (inputContext && inputContext.is3P !== undefined)
            ? inputContext.is3P
            : Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');

        const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';
        if (is3P || strikeMode === 'tap') {
            if (this.macroPlayer && this.macroPlayer.isPlaying) {
                this.macroPlayer.stop(this.swordPivot);
            }
            this.swordHeld = false;
            this.triggerThirdPersonAttack();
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
        const p = this.player;
        if (!this.sword || this.guardHeld) return;
        if (p.actionCoordinator && !p.actionCoordinator.canPerform('guard')) {
            // Keep the physical button intent. updateGuard still checks the
            // action lock each tick and release always clears the request.
            if (p.actionCoordinator.dodge?.active) this.guardHeld = true;
            return;
        }
        this.guardHeld = true;
        this._cancelProceduralSlash();
        // A deliberate new guard can interrupt a cut. Carry its recovery
        // across release so tapping guard cannot restart an attack instantly.
        const anim = p.body?.animator;
        if (anim?.tpAttackActive && anim.tpAttackPhase <= 2) {
            this.guardRecovery = 0.13;
            p.body.cancel3PAttack();
            this._tpTrailStarted = false;
            this.trail?.breakTrail?.();
        }
        this.updateGuard();
    }

    /**
     * Lowers defensive guard stance.
     */
    onGuardEnd() {
        this.guardHeld = false;
        this.isGuarding = false;
    }

    updateGuard() {
        const p = this.player;
        const anim = p.body?.animator;
        const phys = p.body?.physics;
        const canRaise = this.guardHeld && this.sword && (!p.combatMode || p.combatMode === 'SWORD') &&
            !p.isStaminaExhausted && !this.swordHeld && !this._procActive && !this.macroPlayer?.isPlaying &&
            !p.launchAbility?.isCharging && !p.launchAbility?.isSpringPausing &&
            !phys?.isSliding && !phys?.isSprinting && !phys?.isGroundGripping &&
            (!anim?.tpAttackActive || (anim.tpAttackPhase >= 3 && !anim._tpBuffered)) &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('guard'));
        this.isGuarding = !!canRaise;
        if (!canRaise) return;
        if (anim?.tpAttackActive) {
            p.body.cancel3PAttack();
            this._tpTrailStarted = false;
            this.trail?.endAttack?.();
        }
        phys?.alignToAim?.(0.12);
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
