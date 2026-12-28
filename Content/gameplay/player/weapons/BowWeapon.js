import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { YumiRig } from './YumiRig.js';
import { ArrowPool } from './ArrowPool.js';
import { HOLD_MS, RECOVERY_MS, drawPower, sightDirection } from '../../../network/Archery.js';
import { practiceStrike } from './UnarmedWeapon.js';
import { STRIKES, ACTIVE_MS } from '../../../network/Strikes.js';

const bash = STRIKES.bow_bash;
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
        this.pressed = this.drawing = false;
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
        if (this.pressed || this.bashAge >= 0 || now < this.readyAt || !this.canDraw()) return;
        this.pressed = this.isAttacking = true;
        this.started = now;
        this.power = 0;
        this.player.body.physics.alignToAim(0.25);
        globalThis.window?.networkManager?.publishBowPose?.();
    }

    // Fade out mouse acceleration as the lens narrows. At full draw the
    // same hand travel always gives the same turn, even for a quick flick.
    lookSensitivity(normal = 1) {
        return normal + (0.75 - normal) * this.focus;
    }

    onAttackEnd(now = performance.now()) {
        if (!this.pressed) return;
        if (!this.canDraw()) return this.cancel();
        const elapsed = now - this.started;
        const p = this.player,
            phys = p.body.physics;
        if (elapsed < HOLD_MS) {
            if (phys.grounded && !phys.isGroundGripping) {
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
        } else if (this.rig && this.arrows) {
            const power = drawPower(elapsed);
            // Include the last input event, even if it arrived between render frames.
            this.arrows.pick(target, p.camera);
            const origin = this.rig.origin;
            if (!this.rig.bow.visible || origin.distanceToSquared(phys.position) > 42) {
                origin.copy(phys.position);
                origin.y += 4 - phys.crouchAmount;
            }
            if (ahead(p.camera, origin)) {
                sightDirection(this.direction, origin, target, power);
                const lead = this.rig.arrow.visible ? this.rig.arrow.position.distanceTo(origin) : 0;
                if (this.arrows.release(origin, this.direction, power, this.seq + 1, lead)) {
                    this.seq++;
                    this.rig.release(power);
                    p.cameraSystem?.triggerImpactShake?.(0.21 + 0.32 * power, -1, false, 0.36);
                    this.readyAt = now + RECOVERY_MS;
                    phys.alignToAim(0.3);
                }
            }
        }
        this.pressed = this.drawing = this.isAttacking = false;
        this.power = 0;
    }

    cancel() {
        this.pressed = this.drawing = this.isAttacking = false;
        this.power = 0;
        this.bashAge = -1;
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
        if (this.pressed && !this.canDraw()) this.cancel();
        const draw = this.pressed && now - this.started >= HOLD_MS;
        this.drawing = draw;
        this.focus += ((draw ? 1 : 0) - this.focus) * (1 - Math.exp(-dt * (draw ? 13 : 9)));
        if (this.focus < 0.0001) this.focus = 0;
        if (!this.isEquipped) return;
        if (this.pressed) {
            this.power = drawPower(now - this.started);
            input.sprint = false;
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
            this.pressed
        );
        if (this.drawing || this.rig.recoil === 0) this.direction.copy(this.rig.direction);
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
