import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { YumiRig } from './YumiRig.js';
import { ArrowPool } from './ArrowPool.js';
import { HOLD_MS, RECOVERY_MS, drawPower, sightDirection } from '../../../network/Archery.js';
import { practiceStrike } from './UnarmedWeapon.js';
import { STRIKES, ACTIVE_MS } from '../../../network/Strikes.js';

const bash = STRIKES.bow_bash;
const TAP_EXPIRY = HOLD_MS + 150;
const step = { stepSide: true };
const target = new THREE.Vector3(),
    axis = new THREE.Vector3();
// The camera can hit scenery behind the bow in third person. Never
// swivel the hands backwards to chase that intersection.
function ahead(camera, origin) {
    axis.subVectors(target, camera.position).normalize();
    return axis.dot(target) - axis.dot(origin) > 0.05;
}

export class BowWeapon extends IWeapon {
    constructor(player) {
        super('yumi', 'Yumi', player);
        this.direction = new THREE.Vector3(0, 0, -1);
        this.rig = this.arrows = null;
        this.pressed = this.drawing = this.airDraw = this.quickShot = false;
        this.elapsed = 0;
        this.seq = this.readyAt = this.power = this.focus = this.bashSeq = 0;
        this.bashAge = -1;
    }

    equip() {
        this.isEquipped = true;
        const p = this.player;
        if (p.body?.skeleton) {
            this.rig ??= new YumiRig(p.scene, p.body.skeleton);
            this.arrows ??= new ArrowPool(p);
        }
        globalThis.window?.playerHud?.setBowSight?.(true, -1);
    }

    unequip() {
        this.isEquipped = false;
        this.cancel();
        this.rig?.hide();
        globalThis.window?.playerHud?.setBowSight?.(false, -1);
    }

    canDraw() {
        const p = this.player;
        return (
            this.isEquipped &&
            !p.isDead &&
            !p.externalControl &&
            !p.input?.isDuelOverlayOpen &&
            !p.input?.isWeaponWheelOpen &&
            !p.launchAbility?.isCharging &&
            !p.body?.physics?.isDashing3D &&
            !p.body?.physics?.isSliding &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('attack'))
        );
    }

    onAttackStart(now = performance.now()) {
        if (this.quickShot && now - this.started > TAP_EXPIRY) this.cancel();
        if (this.pressed || this.bashAge >= 0 || now < this.readyAt || !this.canDraw()) return;
        this.pressed = this.isAttacking = true;
        this.started = now;
        this.elapsed = this.power = 0;
        this.airDraw = !this.player.body.physics.grounded;
        this.quickShot = false;
        this.player.body.physics.alignToAim(0.25);
        if (this.airDraw) this.player.camera?.getWorldDirection(this.direction);
        globalThis.window?.networkManager?.publishBowPose?.();
    }

    // Fade out mouse acceleration as the lens narrows. At full draw the
    // same hand travel always gives the same turn, even for a quick flick.
    lookSensitivity(normal = 1) {
        const aim = 0.75 + 0.15 * (this.rig?.flight || 0);
        return normal + (aim - normal) * this.focus;
    }

    onAttackEnd(now = performance.now()) {
        if (!this.pressed || this.quickShot) return;
        if (!this.canDraw()) return this.cancel();
        const elapsed = now - this.started;
        const p = this.player, phys = p.body.physics;
        if (elapsed < HOLD_MS) {
            // A press and release can both arrive between the jump input
            // and its physics tick. Keep one light arrow, never a melee hit.
            if (this.airDraw || !phys.grounded || p.input?.jumpTriggered || (p.input?.keys?.space && !phys.jumpHeld)) {
                this.airDraw = this.quickShot = true;
                return;
            }
            if (phys.isGroundGripping) return this.cancel();
            this.pressed = this.drawing = false;
            this.bashSeq = p.weapons?.nextStrikeSequence?.() ?? this.bashSeq + 1;
            this.bashAge = 0;
            this.connected = this.stepped = false;
            this.readyAt = now + bash.duration;
            p.posture?.recordAttackInput?.(false, false);
            phys.alignToAim(bash.duration / 1000);
            globalThis.window?.networkManager?.publishBowPose?.();
            return;
        }
        // Include the last look event even between render frames.
        if (!this.rig || !this.arrows) return this.cancel();
        this.arrows.pick(target, p.camera);
        this._loose(now, drawPower(elapsed));
    }

    _loose(now, power) {
        const p = this.player, phys = p.body.physics;
        const origin = this.rig.origin;
        if (!this.rig.bow.visible || origin.distanceToSquared(phys.position) > 42) {
            origin.copy(phys.position);
            origin.y += 4 - phys.crouchAmount;
        }
        if (ahead(p.camera, origin)) {
            sightDirection(this.direction, origin, target, power);
            const lead = this.rig.arrow.visible ? this.rig.arrow.position.distanceTo(origin) : 0;
            // Keep the draw flag set until the final pose and shot are sent.
            this.power = power;
            if (this.arrows.release(origin, this.direction, power, this.seq + 1, lead)) {
                this.seq++;
                this.rig.release(power);
                p.cameraSystem?.triggerImpactShake?.(0.21 + 0.32 * power, -1, false, 0.36);
                this.readyAt = now + RECOVERY_MS;
                phys.alignToAim(0.3);
            }
        }
        this.cancel();
    }

    cancel() {
        this.pressed = this.drawing = this.isAttacking = this.airDraw = this.quickShot = false;
        this.elapsed = this.power = 0;
        this.bashAge = -1;
        if (this.rig) this.rig.arrow.visible = false;
        if (this.isEquipped) globalThis.window?.playerHud?.setBowSight?.(true, -1);
    }

    reset() {
        this.cancel();
        this.focus = this.readyAt = 0;
        this.arrows?.clear();
        this.rig?.hide();
    }

    // Use the regular capsule sweep for the short step into a strike.
    prepare(dt, input, now = performance.now()) {
        const p = this.player,
            phys = p.body.physics;
        input.bowAim = 0;
        if (this.pressed) {
            this.elapsed = now - this.started;
            // A tab stall or interrupted jump must not fire a forgotten tap.
            if (!this.canDraw() || (this.quickShot && this.elapsed > TAP_EXPIRY)) this.cancel();
            else if (!phys.grounded || (input.jump && !phys.jumpHeld)) this.airDraw = true;
        }
        const draw = this.drawing = this.pressed && (this.airDraw || this.elapsed >= HOLD_MS);
        const rate = draw ? (this.airDraw ? 23 : 13) : 9;
        this.focus += ((draw ? 1 : 0) - this.focus) * (1 - Math.exp(-dt * rate));
        if (this.focus < 0.0001) this.focus = 0;
        if (!this.isEquipped) return;
        if (this.pressed) {
            this.power = this.quickShot ? 0 : drawPower(this.elapsed);
            input.bowAim = this.focus;
            // Keep the run-up through takeoff. A planted full draw still
            // slows the archer, without braking an existing jump.
            if (draw && phys.grounded && (!input.jump || phys.jumpHeld)) input.sprint = false;
            phys.alignToAim(0.22);
        }
        if (this.bashAge < 0) return;
        if (!this.canDraw() || input.jump || !phys.grounded) return this.cancel();
        this.bashAge += dt * 1000;
        if (this.bashAge >= bash.duration) {
            this.bashAge = -1;
            this.isAttacking = false;
            return;
        }
        if (this.bashAge < bash.contact + ACTIVE_MS) input.sprint = false;
        if (!this.stepped && this.bashAge >= 42) {
            this.stepped = true;
            phys.applyCombatLunge?.(bash.step, 0, step, input);
        }
    }

    update() {
        if (this.connected || this.bashAge < bash.contact || this.bashAge > bash.contact + ACTIVE_MS) return;
        if (!practiceStrike(this.player, bash)) return;
        this.connected = true;
        this.player.posture?.recordHitLanded?.();
        this.rig?.contact(this.bashSeq, false);
    }

    // Use the camera's final projection after FOV, transition and wall avoidance.
    afterCamera(dt) {
        this.arrows?.update(dt);
        if (!this.isEquipped || !this.rig) return;
        const p = this.player;
        if (p.actionCoordinator?.isHardLocked()) {
            if (this.pressed) this.cancel();
            this.rig.hide();
            return;
        }
        const phys = p.body.physics;
        let blocked = false;
        if (this.drawing) {
            this.arrows.pick(target, p.camera);
            blocked = !ahead(p.camera, this.rig.origin);
        } else {
            axis.copy(this.direction);
        }
        this.rig.update(
            dt,
            phys.yaw,
            axis,
            this.drawing && !blocked ? target : null,
            this.drawing,
            this.power,
            p.cameraSystem?.mode === 'FIRST_PERSON',
            this.bashAge,
            this.bashSeq,
            this.pressed,
            phys
        );
        if (this.drawing || this.rig.recoil === 0) this.direction.copy(this.rig.direction);
        if (this.quickShot && this.elapsed >= HOLD_MS) {
            if (!this.canDraw()) return this.cancel();
            // Use this frame's moving hand and centre ray. A slow frame
            // never upgrades the tap to a stronger shot.
            return this._loose(this.started + this.elapsed, 0);
        }
        globalThis.window?.playerHud?.setBowSight?.(
            true,
            this.drawing ? this.power : -1,
            this.drawing && (blocked || !this.arrows.clearRest(this.rig.origin))
        );
    }

    getCombatState(out = {}) {
        out.hasSword = out.isSwinging = out.swordHeld = out.isGuarding = false;
        out.unarmed = false;
        out.hasBow = true;
        out.tpMove = this.bashAge >= 0 ? bash.id : '';
        out.tpSeq = this.bashSeq;
        out.tpPhase = this.bashAge >= 0 ? Math.round(this.bashAge) : 0;
        out.bowHeld = this.pressed;
        out.ikWeight = this.pressed ? this.power : 0;
        out.pressure = 0;
        return out;
    }

    receive(shot) {
        this.arrows ??= new ArrowPool(this.player);
        this.arrows.launch(shot, true);
    }

    resolve(msg, localId) {
        this.arrows?.resolve(msg, localId);
    }

    dispose() {
        this.unequip();
        this.rig?.dispose();
        this.arrows?.dispose();
        this.player = this.rig = this.arrows = null;
    }
}
