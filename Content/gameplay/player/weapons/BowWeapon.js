import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { YumiRig } from './YumiRig.js';
import { ArrowPool } from './ArrowPool.js';
import { HOLD_MS, MAX_AIM_X, MAX_AIM_Y, RECOVERY_MS, drawPower } from '../../../network/Archery.js';

const BACKSTEP = 0.29;
const look = new THREE.Euler(0, 0, 0, 'YXZ');
const target = new THREE.Vector3(),
    axis = new THREE.Vector3();
// The camera can hit scenery behind the bow in third person. Never
// swivel the hands backwards to chase that intersection.
function ahead(camera, origin) {
    axis.subVectors(target, camera.position).normalize();
    return axis.dot(target) - axis.dot(origin) > 0.05;
}

const edge = (n, limit) => Math.sign(n) * THREE.MathUtils.smoothstep(Math.abs(n), limit * 0.84, limit);

export class BowWeapon extends IWeapon {
    constructor(player) {
        super('yumi', 'Yumi', player);
        this.direction = new THREE.Vector3(0, 0, -1);
        this.rig = this.arrows = null;
        this.pressed = this.drawing = false;
        this.seq = this.readyAt = this.power = this.focus = this.retreat = 0;
        this.x = this.y = this.dodge = this.panX = this.panY = 0;
    }

    equip() {
        this.isEquipped = true;
        const p = this.player;
        if (p.body?.skeleton) {
            this.rig ??= new YumiRig(p.scene, p.body.skeleton);
            this.arrows ??= new ArrowPool(p);
        }
        globalThis.window?.playerHud?.setBowSight?.(true, 0, 0, -1);
    }

    unequip() {
        this.isEquipped = false;
        this.cancel();
        this.rig?.hide();
        globalThis.window?.playerHud?.setBowSight?.(false, 0, 0, -1);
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
        if (this.pressed || this.retreat > 0 || now < this.readyAt || !this.canDraw()) return;
        this.pressed = this.isAttacking = true;
        this.started = now;
        this.power = this.x = this.y = this.panX = this.panY = 0;
        this.player.body.physics.alignToAim(0.25);
        globalThis.window?.networkManager?.publishBowPose?.();
    }

    moveAim(dx, dy) {
        if (!this.pressed) return false;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return true;
        const sensitivity = this.player.aimSensitivity ?? 1;
        this.x = THREE.MathUtils.clamp(this.x + (dx * sensitivity * 2) / window.innerWidth, -MAX_AIM_X, MAX_AIM_X);
        this.y = THREE.MathUtils.clamp(this.y - (dy * sensitivity * 2) / window.innerHeight, -MAX_AIM_Y, MAX_AIM_Y);
        return true;
    }

    onAttackEnd(now = performance.now()) {
        if (!this.pressed) return;
        if (!this.canDraw()) return this.cancel();
        const elapsed = now - this.started;
        const p = this.player,
            phys = p.body.physics;
        if (elapsed < HOLD_MS) {
            this.x = this.y = 0;
            if (phys.grounded && !phys.isGroundGripping) {
                look.setFromQuaternion(p._baseLookQuat, 'YXZ');
                this.retreat = BACKSTEP;
                this.backX = Math.sin(look.y);
                this.backZ = Math.cos(look.y);
                this.readyAt = now + 510;
                phys.alignToAim(0.44);
            }
        } else if (this.rig && this.arrows) {
            const power = drawPower(elapsed);
            // Include the last input event, even if it arrived between render frames.
            this.arrows.pick(target, p.camera, this.x, this.y);
            const origin = this.rig.origin;
            if (!this.rig.bow.visible || origin.distanceToSquared(phys.position) > 42) {
                origin.copy(phys.position);
                origin.y += 4 - phys.crouchAmount;
            }
            if (ahead(p.camera, origin)) {
                this.direction.subVectors(target, origin).normalize();
                if (this.arrows.release(origin, this.direction, power, this.seq + 1)) {
                    this.seq++;
                    this.rig.release(power);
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
        this.power = this.retreat = this.dodge = this.x = this.y = 0;
        this.panX = this.panY = 0;
        if (this.isEquipped) globalThis.window?.playerHud?.setBowSight?.(true, 0, 0, -1);
    }

    reset() {
        this.cancel();
        this.focus = this.readyAt = 0;
        this.arrows?.clear();
        this.rig?.hide();
    }

    // Called before KCC so a dodge is swept against the world like any stride.
    prepare(dt, input, now = performance.now()) {
        input.backstep = 0;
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
            // Only the outer band steers the baseline camera. Never feed visual shake back into aim.
            const a = 1 - Math.exp(-12 * dt);
            this.panX += (edge(this.x, MAX_AIM_X) - this.panX) * a;
            this.panY += (edge(this.y, MAX_AIM_Y) - this.panY) * a;
            if (draw && (Math.abs(this.panX) > 0.001 || Math.abs(this.panY) > 0.001)) {
                look.setFromQuaternion(p._baseLookQuat, 'YXZ');
                look.y -= dt * this.panX * 1.8;
                look.x = THREE.MathUtils.clamp(look.x + dt * this.panY * 1.22, -1.48, 1.48);
                p._baseLookQuat.setFromEuler(look);
            }
        } else {
            this.x *= Math.exp(-dt * 18);
            this.y *= Math.exp(-dt * 18);
            if (Math.abs(this.x) + Math.abs(this.y) < 0.0005) this.x = this.y = 0;
        }
        this.dodge = 0;
        if (this.retreat <= 0) return;
        if (input.jump || !phys.grounded || phys.isDashing3D || p.actionCoordinator?.isHardLocked()) {
            this.retreat = 0;
            return;
        }
        const before = this.retreat;
        this.retreat = Math.max(0, before - dt);
        this.dodge = Math.sin((Math.PI * this.retreat) / BACKSTEP);
        // Integrate the speed envelope over this frame, including a partial
        // final frame. A long frame must not lengthen the grounded step.
        const rate = Math.PI / BACKSTEP;
        input.backstep = dt > 0 ? (Math.cos(rate * this.retreat) - Math.cos(rate * before)) / (rate * dt) : 0;
        input.backX = this.backX;
        input.backZ = this.backZ;
        input.x = input.z = 0;
        input.sprint = false;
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
            this.arrows.pick(target, p.camera, this.x, this.y);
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
            this.dodge
        );
        if (this.drawing || this.rig.recoil === 0) this.direction.copy(this.rig.direction);
        globalThis.window?.playerHud?.setBowSight?.(
            true,
            this.x,
            this.y,
            this.drawing ? this.power : -1,
            this.drawing && (blocked || !this.arrows.clearRest(this.rig.origin))
        );
    }

    getCombatState(out = {}) {
        out.hasSword = out.isSwinging = out.swordHeld = out.isGuarding = false;
        out.hasBow = true;
        out.bowHeld = this.pressed;
        out.ikWeight = this.pressed ? this.power : this.dodge;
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
