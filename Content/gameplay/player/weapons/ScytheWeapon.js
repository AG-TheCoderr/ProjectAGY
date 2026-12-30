import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { WeaponContact } from './WeaponContact.js';
import { ScytheRig } from './ScytheRig.js';
import { findOpponent, strikeClearance, practiceStrike } from './UnarmedWeapon.js';
import { ACTIVE_MS, LINK_GRACE, STRIKES, strikeFeel } from '../../../network/Strikes.js';
import { ScytheFlight, RELEASE, TURN, CATCH } from '../../../network/ScytheFlight.js';

const cast = STRIKES.reap_throw;
const from = new THREE.Vector3(), to = new THREE.Vector3(), point = new THREE.Vector3();
const direction = new THREE.Vector3();

export class ScytheWeapon extends IWeapon {
    constructor(player) {
        super('scythe', 'Scythe', player);
        this.rig = null;
        this.seq = 0;
        this.flight = new ScytheFlight();
        this.probe = new WeaponContact();
        this.previousEdge = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        this.reset();
    }

    equip() {
        this.isEquipped = true;
        const p = this.player;
        if (p.body?.skeleton) {
            this.rig ??= new ScytheRig(p.scene, p.body.skeleton, this.flight);
            if (p.body.animator) p.body.animator.scytheStroke = this.rig.stroke;
        }
    }

    unequip() {
        this.isEquipped = false;
        if (this.player?.body?.animator) this.player.body.animator.scytheStroke = null;
        this.reset();
    }

    reset() {
        this.lock = 0;
        this.cancel();
        this.rig?.hide();
    }

    cancel() {
        this.move = this.last = this.opponent = null;
        this.age = this.grace = 0;
        this.queued = this.blocked = this.obstructed = this.connected = this.isAttacking = false;
        this.flight.reset();
    }

    interrupt(ms) {
        if (!this.isEquipped) return;
        // A released blade can still be caught, but an interrupted cast
        // cannot deal damage or queue an attack during hit recovery.
        if (this.flight.live) {
            this.flight.hits = 3;
            this.queued = false;
        } else this.cancel();
        this.lock = Math.max(this.lock, ms);
    }

    get airborneBlade() {
        return this.flight.live && !this.obstructed && this.age < CATCH;
    }

    available() {
        const p = this.player, phys = p.body?.physics;
        return this.isEquipped && !this.lock && phys && !p.isDead && !p.externalControl &&
            !p.input?.isDuelOverlayOpen && !p.input?.isWeaponWheelOpen && !p.launchAbility?.isCharging &&
            !phys.isSliding && !phys.isDashing3D && !phys.isGroundGripping &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('attack'));
    }

    onAttackStart() {
        if (!this.available()) return;
        if (this.move) {
            if (!this.blocked && this.age >= this.move.link - 165) this.queued = true;
            return;
        }
        this.begin(this.grace > 0 && this.last?.next ? STRIKES[this.last.next] : STRIKES.reap);
    }

    // Secondary uses the remappable guard input and the same touch slot.
    onGuardStart() {
        if (this.available() && !this.move) this.begin(cast);
    }

    begin(move) {
        this.cancel();
        this.move = move;
        this.isAttacking = true;
        this.seq = this.player.weapons?.nextStrikeSequence?.() ?? this.seq + 1;
        this.sampled = false;
        this.slammed = false;
        if (move !== cast) this.opponent = findOpponent(this.player.body.physics, move);
    }

    contact(seq, blocked) {
        if (seq !== this.seq || !this.move) return;
        if (this.move !== cast) this.connected = true;
        this.rig?.contact(seq, blocked);
        if (blocked) {
            this.queued = false;
            this.blocked = true;
            this.flight.hits = 3;
        }
    }

    prepare(dt, input, pitch = 0) {
        if (!this.isEquipped) return;
        const p = this.player, phys = p.body.physics, ms = dt * 1000;
        this.pitch = pitch;
        this.lock = Math.max(0, this.lock - ms);
        this.grace = Math.max(0, this.grace - ms);
        if (p.isDead || p.externalControl || p.actionCoordinator?.isHardLocked?.()) {
            this.cancel();
            this.rig?.hide();
            return;
        }
        const m = this.move;
        if (m) {
            const prev = this.age;
            this.age += ms;
            if (phys.isDashing3D || phys.isSliding || p.teleportAbility?.isTeleporting || p.launchAbility?.isCharging) {
                this.cancel();
            } else if (this.queued && this.age >= m.link && this.available()) {
                this.begin(m.next ? STRIKES[m.next] : STRIKES.reap);
            } else if (this.age >= m.duration) {
                const link = m.next && !this.blocked;
                this.cancel();
                if (link) {
                    this.last = m;
                    this.grace = LINK_GRACE;
                }
            } else if (this.age <= m.contact + 42) {
                phys.alignToAim?.(.14);
                if (phys.grounded && !input.jump && this.age > m.contact * .48) input.sprint = false;
                // Travel with the hands once. The much stronger contact
                // impulse comes only from practice or a confirmed duel hit.
                const drive = m.contact - (m === STRIKES.reap_back ? 52 : 74);
                if (prev < drive && this.age >= drive && !this.blocked && !globalThis.window?.combatJuice?.reduced)
                    p.cameraSystem?.triggerSwingPunch?.(m === cast ? .74 : .32 + m.jolt, m === STRIKES.reap_slam);
            }
        }
        this.rig?.stage(this.obstructed ? null : this.move, this.age, this.seq, dt, phys);
    }

    // Short rear-foot push before contact. Let the existing capsule sweep
    // constrain the plant. Never brake a jump or drag a retreating fighter.
    stride(phys, input, dt) {
        const m = this.move;
        if (!m?.step || this.blocked || !phys.grounded || input.dodge || input.z < -.1 ||
            phys.isSliding || phys.isGroundGripping || phys.isDashing3D || dt <= 0) return;
        const t = this.age / m.contact;
        if (t > 1.12) return;
        const hammer = m === STRIKES.reap_slam, reverse = m === STRIKES.reap_back;
        const plant = THREE.MathUtils.smoothstep(t, hammer ? .55 : reverse ? .18 : .32, hammer ? .85 : .69);
        const push = m.step * plant * (1 - THREE.MathUtils.smoothstep(t, .83, 1.12)) *
            (1 - .74 * Math.abs(input.x || 0));
        const x = Math.sin(phys.yaw), z = Math.cos(phys.yaw), v = phys.velocity;
        const speed = v.x * x + v.z * z;
        const room = strikeClearance(phys, this.opponent, m, plant * (hammer ? .30 : reverse ? .14 : .19));
        const pace = Math.min(Math.max(speed, push), room * Math.min(18, 1 / dt));
        v.x += (pace - speed) * x;
        v.z += (pace - speed) * z;
    }

    launch(phys) {
        const f = this.flight;
        f.launch(phys.position, phys.yaw, this.pitch);
        from.copy(phys.position);
        from.y += cast.height;
        // Scan the outgoing curve once. A nearby wall shortens the orbit.
        // The live sweep below still catches dynamic objects and the return.
        for (let i = 0; i <= 8; i++) {
            f.sample(to, RELEASE + (TURN - RELEASE) * i / 8, phys.position, phys.yaw);
            if (this.probe.world(phys, from, to)) {
                f.range = Math.min(1, Math.max(0, (this.probe.point.distanceTo(f.start) - 1.15) / (cast.reach - 1.25)));
                if (i === 0 || f.range < .09) this.stop();
                break;
            }
            from.copy(to);
        }
    }

    stop(steel = true) {
        this.connected = this.obstructed = true;
        this.contact(this.seq, true);
        if (this.move === cast) this.flight.live = false;
        this.probe.feedback(this.player, steel);
    }

    update(dt) {
        const p = this.player, phys = p.body?.physics;
        if (!phys || !this.isEquipped || p.isDead || p.externalControl || p.actionCoordinator?.isHardLocked?.()) {
            this.rig?.hide();
            return;
        }
        const m = this.move, f = this.flight, t = this.age;
        if (m === cast && !this.obstructed && !f.live && t >= RELEASE) this.launch(phys);
        this.rig?.update(dt, phys, p.cameraSystem?.mode === 'FIRST_PERSON');
        if (!m || this.obstructed) return;
        if (m === cast) {
            if (!f.advance(t, phys.position, phys.yaw)) return;
            if (this.probe.world(phys, f.from, f.to)) return this.stop();
            this.practiceThrow();
            return;
        }

        // Check the animated edge before publishing contact. A missed
        // hammer stroke can strike the ground during its follow-through.
        const edge = this.rig?.edge;
        if (edge && t >= m.contact * .68 && t < m.contact + 128) {
            if (!this.connected) {
                const surface = this.probe.blade(p.body, edge, this.sampled ? this.previousEdge : null);
                if (surface) return this.stop(surface === 'world');
            }
            for (let i = 0; i < edge.length; i++) this.previousEdge[i].copy(edge[i]);
            this.sampled = true;
            if (!this.slammed && m === STRIKES.reap_slam && t >= m.contact + 52 && phys.grounded) {
                this.slammed = true;
                from.copy(edge[2]);
                from.y += .36;
                to.copy(edge[2]);
                to.y -= .64;
                if (this.probe.world(phys, from, to))
                    p.body.kickUpDust?.(this.probe.point, Math.sin(phys.yaw), Math.cos(phys.yaw), .85, .48);
            }
        }
        if (this.connected || t < m.contact || t > m.contact + ACTIVE_MS) return;
        if (this.probe.strike(p, m, this.opponent)) return this.stop();
        if (practiceStrike(p, m)) {
            p.posture?.recordHitLanded?.();
            this.contact(this.seq, false);
        }
    }

    practiceThrow() {
        const mobs = globalThis.window?.mobs, f = this.flight;
        if (!mobs?.length || (f.hits & f.leg)) return;
        let best = Infinity, target = null;
        for (let i = 0; i < mobs.length; i++) {
            const mob = mobs[i];
            if (!mob.mesh || mob.isRemotePlayer || mob.isDead ||
                !f.touches(mob.mesh.position, mob.hitboxHeight, mob.hitboxRadius, f.center)) continue;
            const dist = mob.mesh.position.distanceToSquared(f.from);
            if (dist < best) {
                point.copy(f.center);
                target = mob;
                best = dist;
            }
        }
        if (!target) return;
        f.mark(false);
        direction.subVectors(f.to, f.from).normalize();
        from.copy(f.from);
        target.onHit(point, from, direction, cast.damage, true);
        this.player.posture?.recordHitLanded?.();
        window.combatJuice?.trigger?.('pvp_light', .68, point, direction);
        window.combatJuice?.startDriveImpact?.(strikeFeel(cast, null, target.isDead));
        this.player.cameraSystem?.triggerImpactShake?.(cast.jolt, cast.side, false, 0, direction);
        window.audioManager?.playMeleeImpact?.({ position: point, strike: cast.id, isHeavy: false });
    }

    getCombatState(out = {}) {
        out.scythe = true;
        out.hasSword = out.hasBow = out.bowHeld = out.unarmed = false;
        out.swordHeld = out.isGuarding = out.isSwinging = false;
        out.pressure = 0;
        out.ikWeight = this.move === cast ? this.flight.range : 0;
        out.tpMove = this.obstructed ? '' : this.move?.id || '';
        out.tpSeq = this.seq;
        out.tpPhase = this.move ? Math.min(this.move.duration, Math.round(this.age)) : 0;
        return out;
    }

    dispose() {
        this.unequip();
        this.rig?.dispose();
        this.rig = this.player = null;
    }
}
