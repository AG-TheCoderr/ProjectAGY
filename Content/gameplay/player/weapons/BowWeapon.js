import { WeaponContact } from './WeaponContact.js';
import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { YumiRig } from './YumiRig.js';
import { ArrowPool } from './ArrowPool.js';
import { HOLD_MS, RECOVERY_MS, drawPower, sightDirection } from '../../../network/Archery.js';
import { MeleeAssist, findOpponent } from './MeleeAssist.js';
import { practiceStrike } from './UnarmedWeapon.js';
import { STRIKES, ACTIVE_MS } from '../../../network/Strikes.js';

const bash = STRIKES.bow_bash, sweep = STRIKES.bow_sweep;
const RESTART_MS = 95;
const TAP_EXPIRY = HOLD_MS + 150;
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
        this.contactProbe = new WeaponContact();
        this.assist = new MeleeAssist(this.contactProbe);
        this.direction = new THREE.Vector3(0, 0, -1);
        this.rig = this.arrows = null;
        this.pressed = this.drawing = this.airDraw = this.quickShot = false;
        this.elapsed = 0;
        this.seq = this.readyAt = this.power = this.focus = this.bashSeq = 0;
        this.bashAge = -1;
        this.move = null;
        this.openerSeq = 0;
        this.advanceLimit = Infinity;
        this.entry = bash;
        this.nextPress = this.nextRelease = -1;
        this.linkFrom = this.opponent = null;
        this.blocked = false;
    }

    equip() {
        this.isEquipped = true;
        const p = this.player;
        if (p.body?.skeleton) {
            this.rig ??= new YumiRig(p.scene, p.body.skeleton);
            if (p.body.animator) p.body.animator.yumiStroke = this.rig.stroke;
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
        if (this.pressed || this.nextPress >= 0) return;
        const step = this.player.actionCoordinator?.dodge;
        if (this.isEquipped && !this.move && step?.active && step.lock > 0 && step.lock <= 0.115 && now >= this.readyAt) {
            // One fresh press in the last part of a dodge. A draw cancelled
            // by the dodge cannot restart from the old held button.
            this.nextPress = now;
            return;
        }
        if (!this.canDraw()) return;
        if (this.move) {
            // Reserve one follow-up. A late tap during the sweep's
            // recovery can start a fresh pair once the hands are free.
            if (!this.blocked && (this.move.next || this.bashAge >= sweep.contact)) {
                this.nextPress = now;
                this.nextRelease = -1;
            }
            return;
        }
        if (now >= this.readyAt) this._press(now, now);
    }

    // Use the physical press to distinguish tap and hold, but start
    // the attack and draw clocks only when the hands become free.
    _consumePress(tap, now) {
        const down = this.nextPress, up = this.nextRelease;
        this.nextPress = this.nextRelease = -1;
        if (up >= 0 && up - down < HOLD_MS) return this._strike(tap, now);
        this._press(now, down);
        this.quickShot = up >= 0;
    }

    _opener() {
        // Capture the approach on press. A quick release often lands
        // after the recovery pose has already blended into locomotion.
        const step = this.player.actionCoordinator?.dodge;
        const side = this.player._bodyInput?.x || 0;
        return step?.active || Math.abs(side) > 0.45 ? STRIKES.bow_hook :
            this.player.body.physics.isSprinting ? STRIKES.bow_drive : bash;
    }

    _press(now, down) {
        this.entry = this._opener();
        this.linkFrom = this.move;
        this.bashAge = -1;
        this.move = this.opponent = null;
        this.downAt = down;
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
        if (this.nextPress >= 0) {
            if (this.move === sweep && this.bashAge < sweep.duration - RESTART_MS) this.nextPress = -1;
            else if (this.nextRelease < 0) this.nextRelease = now;
            return;
        }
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
            if (now - this.downAt >= HOLD_MS) {
                // Physical hold began during recovery. Finish the minimum
                // nock time on both peers without granting free draw power.
                this.quickShot = true;
                return;
            }
            return this._strike(this.linkFrom?.next ? sweep : this.entry, now);
        }
        // Include the last look event even between render frames.
        if (!this.rig || !this.arrows) return this.cancel();
        this.arrows.pick(target, p.camera);
        this._loose(now, drawPower(elapsed));
    }

    _strike(move, now) {
        this.move = move;
        this.opponent = findOpponent(this.player.body.physics, move);
        this.linkFrom = null;
        this.pressed = this.drawing = this.quickShot = this.airDraw = false;
        this.isAttacking = true;
        this.bashSeq = this.player.weapons?.nextStrikeSequence?.() ?? this.bashSeq + 1;
        if (move.next) this.openerSeq = this.bashSeq;
        this.bashAge = 0;
        this.obstructed = this.connected = this.blocked = false;
        this.readyAt = now + move.duration;
        this.player.posture?.recordAttackInput?.(move === sweep, false);
        this.player.body.physics.alignToAim(move.duration / 1000);
        globalThis.window?.networkManager?.publishBowPose?.();
    }

    contact(seq, blocked) {
        if (blocked) {
            // A late guard must still stop the predicted follow-up.
            if (seq === this.openerSeq && (this.move === sweep || this.linkFrom)) return this.cancel();
            if (seq === this.bashSeq) this.nextPress = this.nextRelease = -1;
        }
        if (seq !== this.bashSeq || !this.move) return;
        this.connected = true;
        this.blocked = blocked;
        this.rig?.contact(seq, blocked);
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
                p.cameraSystem?.onBowRelease?.(power);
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
        this.bashAge = this.nextPress = this.nextRelease = -1;
        this.opponent = this.move = this.linkFrom = null;
        this.openerSeq = 0;
        this.blocked = false;
        if (this.rig) {
            this.rig.arrow.visible = false;
            this.rig.arc.hide();
        }
        if (this.isEquipped) globalThis.window?.playerHud?.setBowSight?.(true, -1);
    }

    reset(keepPins = false) {
        this.cancel();
        this.focus = this.readyAt = 0;
        this.arrows?.clear(keepPins);
        this.rig?.hide();
    }

    // Use the regular capsule sweep for the short step into a strike.
    prepare(dt, input, now = performance.now()) {
        const p = this.player,
            phys = p.body.physics;
        input.bowAim = 0;
        if (!this.move && this.nextPress >= 0) {
            const step = p.actionCoordinator?.dodge;
            if (!step?.active || step.extend || input.jump || !phys.grounded || now - this.nextPress > TAP_EXPIRY)
                return this.cancel();
            if (step.lock <= 0) {
                if (!this.canDraw()) return this.cancel();
                this._consumePress(STRIKES.bow_hook, now);
            }
        }
        const move = this.move;
        if (move) {
            if (!this.canDraw() || input.jump || !phys.grounded || phys.isGroundGripping) return this.cancel();
            this.bashAge += dt * 1000;
            if (this.nextPress >= 0 && this.bashAge >= move.link) {
                if (now > this.readyAt + TAP_EXPIRY) return this.cancel();
                this._consumePress(move.next ? sweep : this._opener(), now);
            } else if (this.bashAge >= move.duration) {
                this.opponent = this.move = null;
                this.bashAge = -1;
                this.isAttacking = false;
            } else if (move !== STRIKES.bow_drive && this.bashAge < move.contact + ACTIVE_MS) input.sprint = false;
        }
        // The ground solver averages incoming and outgoing velocity.
        // Bound both ends of this step so a low refresh rate cannot
        // carry a sprint through the target before the return swing.
        this.advanceLimit = Infinity;
        const active = this.move;
        if (active && this.opponent && this.bashAge < active.link && !input.dodge && (input.z ?? 0) >= -0.15) {
            const t = this.bashAge / active.contact;
            const follow = THREE.MathUtils.smoothstep(this.bashAge - active.contact, 0, 96);
            const room = this.assist.clearance(phys, this.opponent, active, this.bashSeq, follow);
            if (room < Infinity) {
                const seconds = Math.max(0, active.contact - this.bashAge) * 0.001 + dt;
                const rate = (0.83 + 0.66 * THREE.MathUtils.smoothstep(t, 0.1, 0.80)) / seconds;
                this.advanceLimit = room * Math.min(32, 1 / dt, rate);
                const v = phys.velocity, x = Math.sin(phys.yaw), z = Math.cos(phys.yaw);
                const excess = Math.max(0, v.x * x + v.z * z - this.advanceLimit);
                v.x -= x * excess;
                v.z -= z * excess;
            }
        }
        this.rig?.stage(this.move, this.bashAge, this.bashSeq, dt, phys);
        if (this.pressed) {
            this.elapsed = now - this.started;
            // A tab stall or interrupted jump must not fire a forgotten tap.
            if (!this.canDraw() || (this.quickShot && this.elapsed > TAP_EXPIRY)) this.cancel();
            else if (!phys.grounded || (input.jump && !phys.jumpHeld)) this.airDraw = true;
        }
        // A queued hold can raise immediately. Power only accrues from
        // the legal start of the nock, the same clock the referee sees.
        const draw = this.drawing = this.pressed && (this.airDraw || this.quickShot || now - this.downAt >= HOLD_MS);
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
    }

    // Called before the character capsule sweep. Reach full speed off
    // the rear foot, then plant. A player backing away always keeps control.
    stride(phys, input) {
        const m = this.move;
        if (!m || !phys.grounded || this.blocked || input.dodge || input.z < -0.15 ||
            phys.isSliding || phys.isDashing3D || phys.isGroundGripping || this.bashAge >= m.link) return;
        const v = phys.velocity, x = Math.sin(phys.yaw), z = Math.cos(phys.yaw);
        const t = this.bashAge / m.contact;
        const step = THREE.MathUtils.smoothstep(t, 0.07, 0.50) * (1 - THREE.MathUtils.smoothstep(t, 0.75, 1.12));
        const speed = v.x * x + v.z * z;
        const push = m.step * step * (1 - Math.min(1, Math.abs(input.x || 0)));
        const pace = Math.min(Math.max(speed, push), this.advanceLimit);
        v.x += x * (pace - speed);
        v.z += z * (pace - speed);
    }

    update() {
        // The visible bow is solved after the camera. Checking the old
        // stave here would let the previous frame block this frame's tap.
        if (!this.rig) this._checkContact();
    }

    _checkContact() {
        const m = this.move;
        if (!m || this.connected || this.bashAge < m.contact || this.bashAge > m.contact + ACTIVE_MS) return;
        if (this.contactProbe.strike(this.player, m, this.opponent, this.rig?.bow)) {
            this.connected = this.obstructed = true;
            this.contact(this.bashSeq, true);
            this.contactProbe.feedback(this.player, false);
            return;
        }
        if (!practiceStrike(this.player, m)) return;
        this.connected = true;
        this.player.posture?.recordHitLanded?.();
        this.contact(this.bashSeq, false);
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
        if (this.move) this._checkContact();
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
            this.drawing && (blocked || !this.arrows.clearRest(this.rig.origin)),
            !this.pressed && !globalThis.window?.combatJuice?.reduced ? this.rig.releasePulse : 0
        );
    }

    getCombatState(out = {}) {
        out.hasSword = out.isSwinging = out.swordHeld = out.isGuarding = false;
        out.unarmed = false;
        out.hasBow = true;
        out.tpMove = this.obstructed ? '' : this.move?.id || '';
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

    resolve(msg, localId, skeleton) {
        if (msg.impact && skeleton && this.player?.scene) this.arrows ??= new ArrowPool(this.player);
        this.arrows?.resolve(msg, localId, skeleton);
    }

    dispose() {
        this.unequip();
        this.rig?.dispose();
        this.arrows?.dispose();
        this.player = this.rig = this.arrows = null;
    }
}
