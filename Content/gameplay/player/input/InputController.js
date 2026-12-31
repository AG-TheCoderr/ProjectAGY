import * as THREE from 'three';
import { checkBind as checkBindFn } from '../../../engine/config/SettingsManager.js';

let PointerLockControls = class DummyPointerLockControls {
    constructor(camera, domElement) {
        this.camera = camera;
        this.domElement = domElement;
        this.isLocked = false;
        this._obj = new THREE.Object3D();
        this._onMouseMove = () => {};
    }
    getObject() { return this._obj; }
    lock() { this.isLocked = true; }
    unlock() { this.isLocked = false; }
    connect() {}
    disconnect() {}
    dispose() {}
    addEventListener() {}
    removeEventListener() {}
};

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
        const mod = await import('three/addons/controls/PointerLockControls.js');
        PointerLockControls = mod.PointerLockControls;
    } catch (_) {}
}

/**
 * Project A.G.Y — InputController.js
 * 
 * Centralized, zero-allocation input management subsystem:
 * - Owns PointerLockControls, DOM event listeners, and weapon wheel overlay.
 * - Collects and unifies Keyboard, Mouse, and Mobile Touch inputs.
 * - Provides pre-allocated zero-GC movement state queries for 60-144 FPS loops.
 * - Handles camera look yaw/pitch isolation (preventing roll corruption).
 * - Full lifecycle management with clean dispose semantics.
 */

function checkBind(action, event) {
    if (typeof window !== 'undefined' && typeof window.checkBind === 'function') {
        return window.checkBind(action, event);
    }
    return checkBindFn(action, event);
}

export class InputController {
    /**
     * @param {Object} player - Reference to parent Player coordinator
     * @param {THREE.Camera} camera - Player camera
     * @param {HTMLElement} [domElement=document.body] - Target DOM element for PointerLock
     */
    constructor(player, camera, domElement = null) {
        this.player = player;
        this.camera = camera;
        this.domElement = domElement || (typeof document !== 'undefined' ? document.body : null);
        this.scene = player ? player.scene : null;

        // Digital input keys state
        this.keys = {
            w: false,
            a: false,
            s: false,
            d: false,
            space: false,
            sprint: false,
            crouch: false
        };

        // Action trigger flags
        this._crouchHeld = 0;
        this.jumpTriggered = false;
        this.isAttackDown = false;
        this.isLmbDown = false;
        this._ignoreNextMouse = false;

        // Free Cursor (Alt key hold) state
        this.isAltHeld = false;
        this._tempUnlockFromAlt = false;

        // Space key dual-mode timing (<300ms tap = jump, >=300ms hold = dash charge)
        this._spacePressTimestamp = 0;
        this._spacePendingCharge = false;
        this._spaceChargingActive = false;

        // Weapon wheel state & DOM
        this.isWeaponWheelOpen = false;
        this.wheelDeltaY = this.wheelDeltaX = 0;
        this.wheelUI = null;
        this.wheelSword = null;

        // Pure look orientation (Euler / Quaternion without roll contamination)
        this._baseLookQuat = new THREE.Quaternion();
        if (this.camera) {
            this._baseLookQuat.copy(this.camera.quaternion);
        }

        // Progressive Dual-Layer Mouse Sensitivity (Continuous velocity curve)
        // Micro/precision movements: 1.25x base sensitivity
        // Large/flick turns: 0.75x in 1P (fine katana control), 1.0x in 3P (crisp fast 180° flicks)
        this.innerSensitivity = 1.25;
        this.wideSensitivity = 0.75;
        this.thirdPersonWideSensitivity = 1.0;
        this.sensitivityThreshold = 12.0;
        this._mouseEventScratch = { movementX: 0, movementY: 0 };

        // Scratch movement object (Zero-GC in 60-144 FPS loops)
        this._movement = {
            forward: 0,
            right: 0,
            jump: false,
            sprint: false,
            crouch: false
        };

        this.controls = null;
        this._hasEverBeenLocked = false;
        this._onLock = null;
        this._onUnlock = null;

        const hasDOM = typeof window !== 'undefined' && typeof document !== 'undefined';
        if (hasDOM) {
            this._setupWeaponWheel();
            this._setupControls();
            this._setupListeners();
        }
    }

    /**
     * Evaluates progressive dual-layer mouse sensitivity multiplier.
     * Small/precision movements scale up to 1.25x base sensitivity, transitioning
     * continuously to 0.75x for large flick turns via a Gaussian curve.
     * Zero-GC scalar calculation.
     * @param {number} dx 
     * @param {number} dy 
     * @returns {number}
     */
    getSensitivityMultiplier(dx, dy, wideOverride = null) {
        const velocity = Math.hypot(dx, dy);
        const threshold = this.sensitivityThreshold || 12.0;
        const x = threshold > 0 ? (velocity / threshold) : 0;
        const weight = Math.exp(-(x * x));
        const wide = (typeof wideOverride === 'number') ? wideOverride : this.wideSensitivity;
        return wide + (this.innerSensitivity - wide) * weight;
    }

    /**
     * True if user input is actively accepted (pointer locked or active in-game).
     * @type {boolean}
     */
    get isDuelOverlayOpen() {
        return typeof window !== 'undefined' && !!window.networkManager?.blocksInput;
    }

    get isControlActive() {
        if (this.isDuelOverlayOpen) return false;
        if (!this.controls) return false;
        const playingUiFree = Boolean(
            typeof window !== 'undefined' &&
            window.inGame &&
            window.gameState === 'PLAYING' &&
            !window.isFreeCam &&
            !window.isStudioOpen
        );
        return Boolean(
            this.controls.isLocked ||
            (this.isAltHeld && playingUiFree) ||
            playingUiFree
        );
    }

    /**
     * Returns true if sprint intent is actively held via keyboard, mouse bind, or mobile auto-sprint.
     * @type {boolean}
     */
    get isSprinting() {
        const mc = this.player ? this.player.mobileControls : null;
        const mobileSprint = Boolean(mc && (mc.autoSprintActive || mc.manualSprintLock));
        const keyOrMouseSprint = this.keys.sprint;
        return (keyOrMouseSprint || mobileSprint) && (!this.player || !this.player.isStaminaExhausted);
    }

    // Dodge needs the direction at press time, even if the player releases
    // the key before the next tick. Sampling axes must not consume a jump.
    sampleMoveAxes(out) {
        const mc = this.player?.mobileControls;
        const joyFwd = mc?.visible ? mc.moveY : 0;
        const joyRight = mc?.visible ? mc.moveX : 0;
        const keyFwd = (this.keys.w ? 1 : 0) - (this.keys.s ? 1 : 0);
        const keyRight = (this.keys.d ? 1 : 0) - (this.keys.a ? 1 : 0);
        out.forward = Math.abs(joyFwd) > Math.abs(keyFwd) ? joyFwd : keyFwd;
        out.right = Math.abs(joyRight) > Math.abs(keyRight) ? joyRight : keyRight;
    }

    /**
     * Pre-allocated 60 FPS input aggregator.
     * Evaluates digital WASD and analog mobile stick inputs into an analytical movement structure.
     * @param {Object} [out] Optional scratch object to populate (defaults to internal pre-allocated instance)
     * @returns {Object} { forward, right, jump, sprint, crouch }
     */
    getMovement(out = null) {
        const res = out || this._movement;

        if (!this.isControlActive || (this.player && this.player.externalControl)) {
            res.forward = 0;
            res.right = 0;
            res.jump = false;
            res.sprint = false;
            res.crouch = false;
            this.jumpTriggered = false;
            this.keys.space = false;
            return res;
        }

        this.sampleMoveAxes(res);
        const moveForward = res.forward;
        const moveRight = res.right;

        // Dual-mode jump / dash charge evaluation (>=300ms hold threshold)
        const ac = this.player ? this.player.actionCoordinator : null;
        if (this._spacePendingCharge && this.keys.space) {
            const physCheck = this.player?.body?.physics;
            const groundedNow = physCheck ? Boolean(physCheck.grounded) : (this.player?.canJump !== false);
            const staminaOk = !this.player || (!this.player.isStaminaExhausted && this.player.stamina > 0);
            if (this.player?.weapons?.bow?.pressed || this.player?.weapons?.unarmed?.buffer || (ac && !ac.canPerform('launch')) ||
                !groundedNow || !this.isSprinting || !staminaOk) {
                this._spacePendingCharge = false;
                this._spaceChargingActive = false;
            } else {
                const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
                if (now - this._spacePressTimestamp >= 300) {
                    this._spacePendingCharge = false;
                    this._spaceChargingActive = true;
                    if (this.player && this.player.launchAbility) {
                        this.player.launchAbility.startCharging();
                    }
                }
            }
        }

        const isHoldingForCharge = this._spacePendingCharge || this._spaceChargingActive;
        const canJumpNow = !ac || ac.canPerform('jump');
        const jump = canJumpNow && (this.jumpTriggered || (this.keys.space && !isHoldingForCharge));
        this.jumpTriggered = false;

        const is3PMode = this.player?.cameraSystem?.mode === 'THIRD_PERSON';
        const is3PFreeHeading = Boolean(
            is3PMode &&
            this.player?.body?.physics?.freeHeadingMode
        );
        const hasSprintDir = is3PFreeHeading
            ? (moveForward * moveForward + moveRight * moveRight) > 0.0225
            : (is3PMode
                ? (moveForward > 0.15 || (moveForward >= -0.1 && Math.abs(moveRight) > 0.15))
                : moveForward > 0.15);

        const sprint = Boolean(
            (this.isSprinting || (this.player && this.player.sprintAbility && this.player.sprintAbility.isSprinting)) &&
            this.player &&
            this.player.stamina > 0 &&
            !this.player.isStaminaExhausted &&
            hasSprintDir
        );

        res.jump = jump;
        res.sprint = sprint;
        res.crouch = Boolean(this.keys.crouch);

        return res;
    }

    /**
     * Requests PointerLock capture on the canvas / DOM element.
     */
    lock() {
        if (this.player && this.player.mobileControls && typeof this.player.mobileControls.shouldEnable === 'function' && this.player.mobileControls.shouldEnable()) {
            this.player.mobileControls.refreshActivationState();
            if (typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setVisible === 'function') {
                window.playerHud.setVisible(true);
            }
            return;
        }
        if (this.controls && !this.controls.isLocked) {
            this.controls.lock();
        }
    }

    /**
     * Releases PointerLock capture.
     */
    unlock() {
        if (this.controls && this.controls.isLocked) {
            this.controls.unlock();
        }
    }

    /**
     * Applies synthetic look deltas (e.g. from mobile look pad or gamepad).
     */
    applyMobileLook(dx, dy, isSwordSlash = false) {
        if (!this.isControlActive || !this.controls || window.isFreeCam || window.isStudioOpen) return;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
        const wasLocked = this.controls.isLocked;
        this.controls.isLocked = true;
        try {
            if (this._baseLookQuat && this.camera) {
                this.camera.quaternion.copy(this._baseLookQuat);
            }
            const slash = this.player ? this.player.slashAbility : null;
            if (isSwordSlash && slash && slash.sword && this.player.combatMode === 'SWORD') {
                if (!this._mouseEventScratch) this._mouseEventScratch = { movementX: 0, movementY: 0 };
                this._mouseEventScratch.movementX = dx;
                this._mouseEventScratch.movementY = dy;
                slash.handleMouseMovement(this._mouseEventScratch, this._origMouseMove);
            } else {
                const aimSens = (this.player && this.player.aimSensitivity !== undefined) ? this.player.aimSensitivity : 1.0;
                if (!this._mouseEventScratch) this._mouseEventScratch = { movementX: 0, movementY: 0 };
                const scale = aimSens * (this.player?.weapons?.bow?.lookSensitivity() ?? 1);
                this._mouseEventScratch.movementX = dx * scale;
                this._mouseEventScratch.movementY = dy * scale;
                if (typeof this._origMouseMove === 'function') {
                    this._origMouseMove.call(this.controls, this._mouseEventScratch);
                }
            }
            if (this._baseLookQuat && this.camera) {
                this._baseLookQuat.copy(this.camera.quaternion);
            }
        } finally {
            this.controls.isLocked = wasLocked;
        }
    }

    /**
     * Ingests mobile jump button touch down.
     */
    triggerMobileJumpDown() {
        if (!this.isControlActive || (typeof window !== 'undefined' && (window.isFreeCam || window.isStudioOpen))) return;
        this.keys.space = true;
        const isGrounded = Boolean(
            !this.player ||
            !this.player.body ||
            !this.player.body.physics ||
            this.player.body.physics.grounded
        );
        const isSprinting = Boolean(
            this.player &&
            this.player.sprintAbility &&
            this.player.sprintAbility.isSprinting &&
            this.player.stamina > 10 &&
            !this.player.isStaminaExhausted &&
            (this.keys.w || this.keys.a || this.keys.s || this.keys.d || (this.player.mobileControls && this.player.mobileControls.moveY > 0.15))
        );
        if (isSprinting && isGrounded && !this.player?.weapons?.bow?.pressed && !this.player?.weapons?.unarmed?.buffer) {
            this._spacePressTimestamp = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            this._spacePendingCharge = true;
            this._spaceChargingActive = false;
        } else {
            this._spacePendingCharge = false;
            this._spaceChargingActive = false;
            this.jumpTriggered = true;
        }
    }

    /**
     * Ingests mobile jump button touch up.
     */
    triggerMobileJumpUp() {
        this.keys.space = false;
        if (this._spacePendingCharge) {
            this._spacePendingCharge = false;
            this.jumpTriggered = true;
        } else if (this._spaceChargingActive) {
            this._spaceChargingActive = false;
            const ac = this.player ? this.player.actionCoordinator : null;
            const launch = this.player ? this.player.launchAbility : null;
            if (launch && launch.isCharging) {
                if (ac) {
                    ac.queueAction('launch_release');
                } else {
                    launch.executeLaunch();
                }
            }
        } else {
            const launch = this.player ? this.player.launchAbility : null;
            if (launch && launch.isCharging) {
                launch.cancelCharging();
            }
        }
    }

    /**
     * Updates weapon wheel display scale and style on combat mode change.
     */
    updateWeaponWheelDisplay(mode) {
        if (!this.wheelSword) return;
        this.wheelSword.classList.toggle('chosen', mode === 'SWORD');
        this.wheelHands.classList.toggle('chosen', mode === 'UNARMED');
        this.wheelScythe?.classList.toggle('chosen', mode === 'SCYTHE');
        this.wheelHint.textContent = mode === 'SCYTHE' ? `${window.keybinds?.['Slash / Attack'] || 'LMB'} Reap × 3  ·  ${window.keybinds?.['Sword Guard'] || 'RMB'} Throw`
            : mode === 'UNARMED' ? `${window.keybinds?.['Slash / Attack'] || 'LMB'} Punch  ·  ${window.keybinds?.['Sword Guard'] || 'RMB'} Kick  ·  ${window.keybinds?.['Unarmed Guard'] || 'R'} Guard`
            : mode === 'BOW' ? 'Tap to strike  ·  Tap again to sweep  ·  Hold to draw  ·  Air tap to shoot' : 'Tap to cut  ·  Hold to bind';
        this.wheelBow.classList.toggle('chosen', mode === 'BOW');
    }

    _setupWeaponWheel() {
        this.wheelUI = document.createElement('div');
        this.wheelUI.className = 'weapon-wheel';
        this.wheelUI.innerHTML = `<div class="weapon-option chosen">
            <svg viewBox="0 0 96 64"><path d="M28 42Q69 18 83 5Q81 13 74 18L31 46ZM25 36l11 16M26 44 9 55l4 4 17-11"/></svg>
            <strong>Katana</strong><span>←</span></div>
            <div class="weapon-option">
            <svg viewBox="0 0 96 64"><path d="M29 55l-3-19-4-7 1-13q3-6 10-2 4-11 12-6 7-7 13 0 10-1 11 8l1 13-7 14-2 12ZM33 14l-1 13q4 6 10 1l2-18m-2 18q4 6 10 2l3-22m-2 18 13-2q7 5-2 9l-11 3-5 7M28 44l34 6m-34 0 32-6"/></svg>
            <strong>Unarmed</strong><span>↑</span></div>
            <div class="weapon-option">
            <svg viewBox="0 0 96 64"><path d="M21 5Q38 4 50 16Q72 32 50 48Q38 60 21 59M21 5v54M10 32h69l-9-5m9 5-9 5M12 28l7 4-7 4"/></svg>
            <strong>Yumi</strong><span>→</span></div>
            <div class="weapon-option">
            <svg viewBox="0 0 96 64"><path d="M18 57 59 9l4 3-41 48ZM48 8Q84 6 82 55 74 24 53 19l-8-3zM57 15q14 4 21 20M33 40l5 4m-2-8 5 4m-2-8 5 4"/></svg>
            <strong>Scythe</strong><span>↓</span></div>
            <small></small>`;
        this.wheelSword = this.wheelUI.children[0];
        this.wheelHands = this.wheelUI.children[1];
        this.wheelBow = this.wheelUI.children[2];
        this.wheelScythe = this.wheelUI.children[3];
        this.wheelHint = this.wheelUI.children[4];
        this.updateWeaponWheelDisplay(this.player?.combatMode || 'SWORD');
        document.body.appendChild(this.wheelUI);
    }

    _setupControls() {
        this.controls = new PointerLockControls(this.camera, this.domElement);
        if (typeof document !== 'undefined' && document.pointerLockElement && document.pointerLockElement === this.domElement) {
            this.controls.isLocked = true;
        }

        this._hasEverBeenLocked = Boolean(typeof document !== 'undefined' && document.pointerLockElement && document.pointerLockElement === this.domElement);

        if (this.scene) {
            this.scene.add(this.controls.getObject());
        }

        this._onLock = () => {
            this._hasEverBeenLocked = true;
            this._ignoreNextMouse = true;
            if (typeof document !== 'undefined') {
                const dash = document.querySelector('.ui');
                const bg = document.getElementById('bg');
                if (dash) dash.style.display = 'none';
                if (bg) bg.style.display = 'none';
                const glo = document.getElementById('gameLoadingOverlay');
                const isLoading = glo?.classList?.contains('active');
                if (!isLoading && window.inGame && window.gameState === 'PLAYING') {
                    if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
                        window.playerHud.setVisible(true);
                    }
                }
            }
        };
        this.controls.addEventListener('lock', this._onLock);

        this._onUnlock = () => {
            if (this.isDuelOverlayOpen || window._quitGameTimeout) return;
            if (window.isStudioOpen || window.isFreeCam || window.isTuningGuiOpen) return;
            // Prevent premature auto-pause if the player has not yet locked into active gameplay
            if (!this._hasEverBeenLocked) return;

            // If unlocked temporarily because player is holding Alt to free cursor, DO NOT pause!
            if (this.isAltHeld || this._tempUnlockFromAlt) return;

            if (typeof document !== 'undefined') {
                const glo = document.getElementById('gameLoadingOverlay');
                const isLoading = glo?.classList?.contains('active');
                // The overlay stays mounted while fading out after the first frame.
                if (isLoading || !window.terrainLoaded || window.isGameInitializing) return;

                const pauseMenu = document.getElementById('pauseMenu');
                if (pauseMenu && window.inGame) pauseMenu.style.display = 'flex';
            }
            window.gameState = 'MENU';
            if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
                window.playerHud.setVisible(false);
            }

            this._resetInputs();
        };
        this.controls.addEventListener('unlock', this._onUnlock);

        // Intercept controls mouse move for aim sensitivity, weapon wheel, and freestyle sword slashing
        this.controls.disconnect();
        const origMouseMove = this.controls._onMouseMove;
        this._origMouseMove = origMouseMove;

        this.controls._onMouseMove = (event) => {
            if (this.controls.isLocked === false || this.isAltHeld) return;

            if (this._ignoreNextMouse) {
                this._ignoreNextMouse = false;
                return;
            }

            if (this.isWeaponWheelOpen) {
                this.wheelDeltaX = THREE.MathUtils.clamp(this.wheelDeltaX + event.movementX, -54, 54);
                this.wheelDeltaY = THREE.MathUtils.clamp(this.wheelDeltaY + event.movementY, -54, 54);
                if (Math.abs(this.wheelDeltaY) > 36 && Math.abs(this.wheelDeltaY) >= Math.abs(this.wheelDeltaX)) {
                    this.player?.setCombatMode(this.wheelDeltaY < 0 ? 'UNARMED' : 'SCYTHE');
                    this.wheelDeltaY = this.wheelDeltaX = 0;
                } else if (Math.abs(this.wheelDeltaX) > 36) {
                    this.player?.setCombatMode(this.wheelDeltaX < 0 ? 'SWORD' : 'BOW');
                    this.wheelDeltaY = this.wheelDeltaX = 0;
                }
                return; // Block camera look while weapon wheel is open
            }

            const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
            const slash = this.player?.combatMode === 'SWORD' ? this.player.slashAbility : null;
            const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';
            if (!is3P && strikeMode === 'freestyle' && (this.isAttackDown || this.isLmbDown) &&
                slash?.sword && (!this.player.actionCoordinator || this.player.actionCoordinator.canPerform('attack'))) {
                if (!slash.swordHeld) {
                    if (slash.macroPlayer && slash.macroPlayer.isPlaying) {
                        slash.macroPlayer.stop(slash.swordPivot);
                    }
                    slash.swordHeld = true;
                }
            }

            // Restore pure baseline look quaternion so PointerLockControls operates without roll interference
            if (this._baseLookQuat && this.camera) {
                this.camera.quaternion.copy(this._baseLookQuat);
            }

            if (!is3P && slash && slash.swordHeld && slash.sword && (!this.player || this.player.combatMode === 'SWORD')) {
                slash.handleMouseMovement(event, origMouseMove);
            } else {
                if (strikeMode === 'tap' && slash && slash.sword && (!this.player || this.player.combatMode === 'SWORD') && typeof slash.handleProceduralLookSway === 'function') {
                    slash.handleProceduralLookSway(event);
                }
                const rawDx = (event.movementX || event.mozMovementX || event.webkitMovementX || 0);
                const rawDy = (event.movementY || event.mozMovementY || event.webkitMovementY || 0);
                const aimSens = (this.player && this.player.aimSensitivity !== undefined) ? this.player.aimSensitivity : 1.0;
                const multiplier = this.getSensitivityMultiplier(rawDx, rawDy, is3P ? this.thirdPersonWideSensitivity : null);
                const effectiveSens = aimSens * (this.player?.weapons?.bow?.lookSensitivity(multiplier) ?? multiplier);

                if (!this._mouseEventScratch) this._mouseEventScratch = { movementX: 0, movementY: 0 };
                this._mouseEventScratch.movementX = rawDx * effectiveSens;
                this._mouseEventScratch.movementY = rawDy * effectiveSens;
                const lookFn = this._origMouseMove || origMouseMove;
                lookFn.call(this.controls, this._mouseEventScratch);
            }

            // Record pure updated yaw & pitch
            if (this._baseLookQuat && this.camera) {
                this._baseLookQuat.copy(this.camera.quaternion);
            }
        };
        this.controls.connect();
    }

    _handleSecondary(e, down) {
        const p = this.player;
        if (p?.combatMode === 'UNARMED') {
            if (checkBind('Sword Guard', e)) {
                if (down) p.weapons.unarmed.onKickStart();
            } else if (checkBind('Unarmed Guard', e)) {
                if (down) p.weapons.unarmed.onGuardStart();
                else p.weapons.unarmed.onGuardEnd();
            } else return;
        } else {
            if (!checkBind('Sword Guard', e)) return;
            const weapon = p?.weapons?.activeWeapon || p?.slashAbility;
            if (!down) weapon?.onGuardEnd?.();
            else if (p?.combatMode === 'BOW') p.weapons.bow.cancel();
            else weapon?.onGuardStart?.();
        }
        e.preventDefault?.();
    }

    _startAttackInput() {
        if (this.isAttackDown && this.player?.combatMode !== 'SWORD') return;
        this.isAttackDown = true;
        this.isLmbDown = true;
        if (this.player?.combatMode === 'BOW' || this.player?.combatMode === 'UNARMED' || this.player?.combatMode === 'SCYTHE') {
            this.player.weapons.startAttack();
            return;
        }
        const is3P = Boolean(this.player?.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
        const strikeMode = (this.player && this.player.strikeInputMode) || 'freestyle';
        const ac = this.player ? this.player.actionCoordinator : null;

        // Frame-sync 3P attacks and unified 1P Tap full-body attacks through ActionCoordinator
        // so attacks never fire out-of-band during ragdoll/getUp/clash recoil
        if ((is3P || strikeMode === 'tap') && ac) {
            if (!ac.isHardLocked()) {
                ac.queueAction('attack_3p');
            }
            return;
        }

        // First-Person (1P) Freestyle preserves direct instant hold-LMB drag mechanics (gated via ActionCoordinator)
        if (ac && !ac.canPerform('attack')) return;

        if (this.player && this.player.weapons) {
            this.player.weapons.startAttack({ is3P });
        } else {
            const slash = this.player ? this.player.slashAbility : null;
            if (!slash || !slash.sword) return;
            if (is3P || strikeMode === 'tap') {
                slash.swordHeld = false;
                if (typeof slash.triggerThirdPersonAttack === 'function') {
                    slash.triggerThirdPersonAttack();
                } else {
                    slash.triggerMacroCombo();
                }
            } else {
                if (slash.macroPlayer && slash.macroPlayer.isPlaying) {
                    slash.macroPlayer.stop(slash.swordPivot);
                }
                slash.swordHeld = true;
            }
        }
    }

    _endAttackInput() {
        this.isAttackDown = false;
        this.isLmbDown = false;
        if (this.player && this.player.weapons) {
            this.player.weapons.endAttack();
        } else {
            const slash = this.player ? this.player.slashAbility : null;
            if (slash) {
                slash.swordHeld = false;
            }
        }
    }

    _resetInputs() {
        this.player?.weapons?.bow?.cancel();
        this.player?.weapons?.unarmed?.cancel();
        this.player?.weapons?.scythe?.cancel();
        this.keys.w = false;
        this.keys.a = false;
        this.keys.s = false;
        this.keys.d = false;
        this.keys.space = false;
        this.keys.sprint = false;
        this.keys.crouch = false;
        this._crouchHeld = 0;
        this.isAttackDown = false;
        this.isLmbDown = false;
        this.jumpTriggered = false;
        this._spacePendingCharge = false;
        this._spaceChargingActive = false;
        this._spacePressTimestamp = 0;

        if (this.player) {
            if (this.player.actionCoordinator) this.player.actionCoordinator.clearQueue();
            this.player.slashAbility?.resetExchange?.();
            if (this.player.slashAbility) this.player.slashAbility.swordHeld = false;
            if (this.player.sprintAbility) this.player.sprintAbility.isSprinting = false;
            if (this.player.launchAbility && typeof this.player.launchAbility.cancelCharging === 'function') {
                this.player.launchAbility.cancelCharging();
            }
        }

        if (this.isWeaponWheelOpen) {
            this.isWeaponWheelOpen = false;
            if (this.wheelUI) this.wheelUI.style.display = 'none';
        }
    }

    _handleJumpPress() {
        this.keys.space = true;
        const isGrounded = Boolean(
            !this.player ||
            !this.player.body ||
            !this.player.body.physics ||
            this.player.body.physics.grounded
        );
        const isSprinting = Boolean(
            this.player &&
            this.player.sprintAbility &&
            this.player.sprintAbility.isSprinting &&
            this.player.stamina > 10 &&
            !this.player.isStaminaExhausted &&
            (this.keys.w || this.keys.a || this.keys.s || this.keys.d)
        );
        if (isSprinting && isGrounded && !this.player?.weapons?.bow?.pressed && !this.player?.weapons?.unarmed?.buffer) {
            this._spacePressTimestamp = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            this._spacePendingCharge = true;
            this._spaceChargingActive = false;
        } else {
            this._spacePendingCharge = false;
            this._spaceChargingActive = false;
            this.jumpTriggered = true;
        }
    }

    _handleJumpRelease() {
        this.keys.space = false;
        if (this._spacePendingCharge) {
            // Tap (< 300ms) during sprint -> Immediate athletic sprint jump takeoff!
            this._spacePendingCharge = false;
            this.jumpTriggered = true;
        } else if (this._spaceChargingActive) {
            // Hold (>= 300ms) -> Queue charged kinetic dash leap for next simulation tick!
            this._spaceChargingActive = false;
            const ac = this.player ? this.player.actionCoordinator : null;
            const launch = this.player ? this.player.launchAbility : null;
            if (launch && launch.isCharging) {
                if (ac) {
                    ac.queueAction('launch_release');
                } else {
                    launch.executeLaunch();
                }
            }
        } else {
            const launch = this.player ? this.player.launchAbility : null;
            if (launch && launch.isCharging) {
                launch.cancelCharging();
            }
        }
    }

    _handleToggleCamera() {
        if (this.player && this.player.cameraSystem) {
            const newMode = this.player.cameraSystem.toggleMode();
            if (newMode === 'THIRD_PERSON') {
                const slash = this.player.slashAbility;
                if (slash) {
                    slash.swordHeld = false;
                    if (slash.handTarget) slash.handTarget.set(0, 0);
                }
            } else if (newMode === 'FIRST_PERSON') {
                // Cleanly end any in-flight 3P procedural combo when entering 1P view
                if (this.player.body && typeof this.player.body.cancel3PAttack === 'function') {
                    this.player.body.cancel3PAttack();
                }
                if (this.player.actionCoordinator) {
                    this.player.actionCoordinator._qAttack3P = 0;
                }
            }
            if (window.playerHud && typeof window.playerHud.setPerspective === 'function') {
                window.playerHud.setPerspective(newMode);
            }
            if (window.playerHud && typeof window.playerHud.showToast === 'function') {
                window.playerHud.showToast(`CAMERA: ${newMode === 'THIRD_PERSON' ? '3RD PERSON' : '1ST PERSON'}`);
            }
            const mc = (this.player && this.player.mobileControls) || (typeof window !== 'undefined' ? window.mobileControls : null);
            if (mc && typeof mc.updateCameraModeLabel === 'function') {
                mc.updateCameraModeLabel(newMode);
            }
        }
    }

    // Keep crouch down until both bindings have been released.
    _setCrouch(e, pressed) {
        const mask = checkBind('Crouch / Slide', e) ? 1 : checkBind('Crouch (alternate)', e) ? 2 : 0;
        if (!mask || (pressed && (e.repeat || !this.isControlActive || window.isFreeCam))) return;
        this._crouchHeld = pressed ? this._crouchHeld | mask : this._crouchHeld & ~mask;
        this.keys.crouch = this._crouchHeld !== 0;
    }

    _setFreeCursor(e, held) {
        e.preventDefault();
        if (held === this.isAltHeld) return;
        this.isAltHeld = held;
        if (held) {
            this.player?.weapons?.bow?.cancel();
            if (this.controls?.isLocked) {
                this._tempUnlockFromAlt = true;
                this.unlock();
            }
            return;
        }
        this._tempUnlockFromAlt = false;
        const pause = typeof document !== 'undefined' && document.getElementById('pauseMenu');
        const modal = typeof document !== 'undefined' && document.getElementById('modalRoot');
        if (pause?.style?.display === 'flex' || modal?.classList?.contains('open')) return;
        if (!this.isDuelOverlayOpen && window.inGame && window.gameState === 'PLAYING' &&
            !window.isFreeCam && !window.isStudioOpen && !window.isTuningGuiOpen) {
            this.lock();
        }
    }

    _setupListeners() {
        this._onKeyDown = (e) => {
            if (this.isDuelOverlayOpen) return;
            const tag = e.target && e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) {
                return;
            }
            if (checkBind('Weapon Wheel', e)) {
                e.preventDefault();
                if (!this.isControlActive) return;
                if (!this.isWeaponWheelOpen) {
                    this.player?.weapons?.bow?.cancel();
                    this.isWeaponWheelOpen = true;
                    if (this.wheelUI) this.wheelUI.style.display = 'flex';
                    this.wheelDeltaY = this.wheelDeltaX = 0;
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playWeaponWheel === 'function') {
                        window.audioManager.playWeaponWheel(true);
                    }
                }
                return;
            }

            // Movement keys
            if (checkBind('Forward', e)) this.keys.w = true;
            if (checkBind('Left', e)) this.keys.a = true;
            if (checkBind('Back', e)) this.keys.s = true;
            if (checkBind('Right', e)) this.keys.d = true;
            this._setCrouch(e, true);

            // Sprint key
            const isSprintKey = checkBind('Sprint', e);
            if (isSprintKey && this.isControlActive && !window.isFreeCam) {
                if (!this.player || !this.player.isStaminaExhausted) {
                    // Fresh Sprint press cleanly exits crouch/slide even if user finger-rolled from C/Ctrl -> Shift
                    if (!e.repeat && this.keys.crouch) {
                        this._crouchHeld = 0;
                        this.keys.crouch = false;
                    }
                    this.keys.sprint = true;
                    if (this.player && this.player.sprintAbility) {
                        this.player.sprintAbility.isSprinting = true;
                    }
                } else if (!e.repeat && typeof this.player.notifyStaminaDenied === 'function') {
                    this.player.notifyStaminaDenied();
                }
            }

            const canAct = this.isControlActive && !this.isWeaponWheelOpen && !window.isFreeCam && !window.isStudioOpen;

            if (canAct && !e.repeat && checkBind('Dodge', e)) {
                e.preventDefault();
                this.player?.actionCoordinator?.queueAction('dodge');
            }

            // Jump / Launch key
            const isJumpKey = checkBind('Jump / Launch', e);
            if (isJumpKey && canAct) {
                if (!e.repeat) {
                    this._handleJumpPress();
                }
            }

            // Mobility Skill (Teleport or Airborne Platform Dash) — frame-synced via ActionCoordinator
            if (checkBind('Teleport', e) && canAct) {
                if (!e.repeat && this.player) {
                    if (this.player.actionCoordinator) {
                        this.player.actionCoordinator.queueAction('mobility');
                    } else {
                        const mobSkill = this.player.activeMobilitySkill || this.player.teleportAbility;
                        if (mobSkill) mobSkill.execute();
                    }
                }
            }

            // Drop Weapon / Pick Up Weapon (Key X) — frame-synced via ActionCoordinator
            if (checkBind('Drop Weapon', e) && canAct) {
                if (!e.repeat && this.player) {
                    if (this.player.actionCoordinator) {
                        this.player.actionCoordinator.queueAction('weapon_toggle');
                    } else {
                        const slash = this.player.slashAbility;
                        if (slash) {
                            if (slash.sword) {
                                slash.drop();
                            } else if (slash.droppedSword) {
                                slash.equip(slash.droppedSword);
                                if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
                                    window.audioManager.playKatanaChime(0.5);
                                }
                            }
                        }
                    }
                }
            }

            // Toggle Camera Mode (Key V)
            if (checkBind('Toggle Camera', e) && canAct) {
                if (!e.repeat) {
                    this._handleToggleCamera();
                }
                return;
            }

            if (checkBind('Free Cursor (Hold)', e)) return this._setFreeCursor(e, true);

            if (canAct && !e.repeat) this._handleSecondary(e, true);

            // Slash / Attack keybind
            if (checkBind('Slash / Attack', e) && canAct) {
                if (e.repeat) return;
                const slash = this.player ? this.player.slashAbility : null;
                if (this.player?.combatMode !== 'SWORD' || slash?.sword) {
                    this._startAttackInput();
                }
            }
        };
        window.addEventListener('keydown', this._onKeyDown);

        this._onKeyUp = (e) => {
            if (this.isDuelOverlayOpen) return;
            this._handleSecondary(e, false);
            if (checkBind('Weapon Wheel', e)) {
                e.preventDefault();
                if (this.isWeaponWheelOpen) {
                    this.isWeaponWheelOpen = false;
                    if (this.wheelUI) this.wheelUI.style.display = 'none';
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playWeaponWheel === 'function') {
                        window.audioManager.playWeaponWheel(false);
                    }
                }
                return;
            }

            if (checkBind('Forward', e)) this.keys.w = false;
            if (checkBind('Left', e)) this.keys.a = false;
            if (checkBind('Back', e)) this.keys.s = false;
            if (checkBind('Right', e)) this.keys.d = false;
            this._setCrouch(e, false);

            const isSprintKey = checkBind('Sprint', e);
            if (isSprintKey) {
                this.keys.sprint = false;
                if (this.player && this.player.sprintAbility) {
                    this.player.sprintAbility.isSprinting = false;
                }
            }

            const isJumpKey = checkBind('Jump / Launch', e);
            if (isJumpKey) {
                this._handleJumpRelease();
            }

            if (checkBind('Free Cursor (Hold)', e)) return this._setFreeCursor(e, false);

            if (checkBind('Slash / Attack', e)) {
                this._endAttackInput();
            }
        };
        window.addEventListener('keyup', this._onKeyUp);

        this._onMouseDown = (e) => {
            if (this.isDuelOverlayOpen) return;
            if (e.button === 3 || e.button === 4) e.preventDefault();
            if (this.isAltHeld) {
                // While holding Alt, cursor is free: don't relock and don't attack
                return;
            }
            if (!this.controls.isLocked) {
                const isUI = e.target && (
                    e.target.closest('#pauseMenu') ||
                    e.target.closest('#duelHudBar, #gameLoadingOverlay') ||
                    e.target.closest('#modalRoot') ||
                    e.target.closest('#quitScreen') ||
                    e.target.closest('.ui')
                );
                if (!isUI && window.inGame && window.gameState === 'PLAYING' && !window.isFreeCam && !window.isStudioOpen && !window.isTuningGuiOpen) {
                    this.lock();
                }
                return;
            }
            if (this.isWeaponWheelOpen) return;

            if (checkBind('Dodge', e) && !window.isFreeCam && !window.isStudioOpen) {
                e.preventDefault();
                this.player?.actionCoordinator?.queueAction('dodge');
                return;
            }
            if (!window.isFreeCam && !window.isStudioOpen) this._handleSecondary(e, true);
            if (checkBind('Free Cursor (Hold)', e)) return this._setFreeCursor(e, true);
            // Mouse button remapping
            if (checkBind('Forward', e)) this.keys.w = true;
            if (checkBind('Left', e)) this.keys.a = true;
            if (checkBind('Back', e)) this.keys.s = true;
            if (checkBind('Right', e)) this.keys.d = true;
            this._setCrouch(e, true);

            const isSprintBtn = checkBind('Sprint', e);
            if (isSprintBtn) {
                if (!this.player || !this.player.isStaminaExhausted) {
                    if (this.keys.crouch) {
                        this._crouchHeld = 0;
                        this.keys.crouch = false;
                    }
                    this.keys.sprint = true;
                    if (this.player && this.player.sprintAbility) {
                        this.player.sprintAbility.isSprinting = true;
                    }
                }
            }

            if (checkBind('Jump / Launch', e)) {
                this._handleJumpPress();
            }

            if (checkBind('Teleport', e) && this.player) {
                if (this.player.actionCoordinator) {
                    this.player.actionCoordinator.queueAction('mobility');
                } else {
                    const mobSkill = this.player.activeMobilitySkill || this.player.teleportAbility;
                    if (mobSkill) mobSkill.execute();
                }
            }

            if (checkBind('Drop Weapon', e) && this.player) {
                if (this.player.actionCoordinator) {
                    this.player.actionCoordinator.queueAction('weapon_toggle');
                } else {
                    const slash = this.player.slashAbility;
                    if (slash) {
                        if (slash.sword) {
                            slash.drop();
                        } else if (slash.droppedSword) {
                            slash.equip(slash.droppedSword);
                            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
                                window.audioManager.playKatanaChime(0.5);
                            }
                        }
                    }
                }
            }

            if (checkBind('Toggle Camera', e)) {
                this._handleToggleCamera();
            }

            if (checkBind('Weapon Wheel', e)) {
                if (!this.isWeaponWheelOpen) {
                    this.player?.weapons?.bow?.cancel();
                    this.isWeaponWheelOpen = true;
                    if (this.wheelUI) this.wheelUI.style.display = 'flex';
                    this.wheelDeltaY = this.wheelDeltaX = 0;
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playWeaponWheel === 'function') {
                        window.audioManager.playWeaponWheel(true);
                    }
                }
            }

            const isAttackBtn = checkBind('Slash / Attack', e);
            const slash = this.player ? this.player.slashAbility : null;

            if (isAttackBtn && slash) {
                if (this.player.combatMode !== 'SWORD' || slash.sword) {
                    this._startAttackInput();
                } else if (slash.droppedSword) {
                    if (this.player && this.player.actionCoordinator) {
                        this.player.actionCoordinator.queueAction('weapon_pickup');
                    } else {
                        const pPos = (this.player.body && this.player.body.physics) ? this.player.body.physics.position : this.camera.position;
                        if (pPos.distanceTo(slash.droppedSword.position) <= 4.0) {
                            slash.equip(slash.droppedSword);
                            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
                                window.audioManager.playKatanaChime(0.5);
                            }
                        }
                    }
                }
            }
        };
        window.addEventListener('mousedown', this._onMouseDown);

        this._onMouseUp = (e) => {
            if (this.isDuelOverlayOpen) return;
            if (this.isAltHeld && checkBind('Free Cursor (Hold)', e)) return this._setFreeCursor(e, false);
            this._handleSecondary(e, false);
            // Always release mouse-bound actions even while Alt is held so inputs never get stuck
            if (checkBind('Forward', e)) this.keys.w = false;
            if (checkBind('Left', e)) this.keys.a = false;
            if (checkBind('Back', e)) this.keys.s = false;
            if (checkBind('Right', e)) this.keys.d = false;
            this._setCrouch(e, false);

            if (checkBind('Sprint', e)) {
                this.keys.sprint = false;
                if (this.player && this.player.sprintAbility) {
                    this.player.sprintAbility.isSprinting = false;
                }
            }

            if (checkBind('Jump / Launch', e)) {
                this._handleJumpRelease();
            }

            if (checkBind('Weapon Wheel', e)) {
                if (this.isWeaponWheelOpen) {
                    this.isWeaponWheelOpen = false;
                    if (this.wheelUI) this.wheelUI.style.display = 'none';
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playWeaponWheel === 'function') {
                        window.audioManager.playWeaponWheel(false);
                    }
                }
            }

            const isAttackBtn = checkBind('Slash / Attack', e);
            if (isAttackBtn) {
                this._endAttackInput();
            }
        };
        window.addEventListener('mouseup', this._onMouseUp);

        this._onBlur = () => {
            this.isAltHeld = false;
            this._tempUnlockFromAlt = false;
            this._resetInputs();
        };
        window.addEventListener('blur', this._onBlur);
    }

    /**
     * Unbinds all DOM event listeners, disconnects PointerLockControls, and disposes UI elements.
     */
    dispose() {
        if (typeof window !== 'undefined') {
            if (this._onKeyDown) window.removeEventListener('keydown', this._onKeyDown);
            if (this._onKeyUp) window.removeEventListener('keyup', this._onKeyUp);
            if (this._onMouseDown) window.removeEventListener('mousedown', this._onMouseDown);
            if (this._onMouseUp) window.removeEventListener('mouseup', this._onMouseUp);
            if (this._onBlur) window.removeEventListener('blur', this._onBlur);
        }

        if (this.controls) {
            if (this._onLock) this.controls.removeEventListener('lock', this._onLock);
            if (this._onUnlock) this.controls.removeEventListener('unlock', this._onUnlock);
            this.controls.disconnect();
            try { this.controls.dispose(); } catch (_) {}
            if (this.controls.getObject && this.controls.getObject()) {
                const ctrlObj = this.controls.getObject();
                if (ctrlObj.parent) ctrlObj.parent.remove(ctrlObj);
            }
            this.controls = null;
        }

        if (this.wheelUI) {
            if (this.wheelUI.parentNode) this.wheelUI.parentNode.removeChild(this.wheelUI);
            else this.wheelUI.remove();
            this.wheelUI = null;
            this.wheelSword = this.wheelBow = this.wheelScythe = this.wheelHands = this.wheelHint = null;
        }

        this._baseLookQuat = null;
        this._mouseEventScratch = null;
        this._hasEverBeenLocked = false;
        this.isAltHeld = false;
        this._tempUnlockFromAlt = false;
        this._spacePendingCharge = false;
        this._spaceChargingActive = false;
        this._spacePressTimestamp = 0;
        this.player = null;
        this.camera = null;
    }
}
