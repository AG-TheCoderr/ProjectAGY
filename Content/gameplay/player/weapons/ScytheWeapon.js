import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { WeaponContact } from './WeaponContact.js';
import { ScytheRig } from './ScytheRig.js';
import { MeleeAssist, findOpponent } from './MeleeAssist.js';
import { practiceStrike } from './UnarmedWeapon.js';
import { ACTIVE_MS, LINK_GRACE, REAP_FAST, REAP_SLOW, DIVE_GATHER, STRIKES, strikeFeel } from '../../../network/Strikes.js';
import { ScytheFlight, RELEASE, TURN, CATCH } from '../../../network/ScytheFlight.js';

const cast = STRIKES.reap_throw, dive = STRIKES.reap_dive;
const TAP_GAP = 46, PULSE = 180;
const RAISE_MS = 66, APEX_LEAD_MS = 76, MAX_WINDUP_EXTENSION = 326;
const from = new THREE.Vector3(), to = new THREE.Vector3(), point = new THREE.Vector3();
const direction = new THREE.Vector3();

export class ScytheWeapon extends IWeapon {
    constructor(player) {
        super('scythe', 'Scythe', player);
        this.rig = null;
        this.seq = 0;
        this.flight = new ScytheFlight();
        this.probe = new WeaponContact();
        this.assist = new MeleeAssist(this.probe);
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
        this.assist.clear();
        this.move = this.last = this.opponent = null;
        this.age = this.grace = 0;
        this.rate = 1;
        this.pulse = this.gather = 0;
        this.sincePress = 0;
        this.checkTakeoff = false;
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
        const m = this.move;
        if (m) {
            if (this.blocked) return;
            if (m === cast || m === dive) {
                if (this.age >= m.link - 165 && (m === cast || this.player.body.physics.grounded)) this.queued = true;
                return;
            }
            if (this.sincePress < TAP_GAP) return;
            this.sincePress = 0;
            this.pulse = PULSE;
            // A second tap can drive the windup. Further taps sustain
            // its speed without banking an entire combo. Only restart
            // after the hammer if pressed during its recovery.
            if (m.next || this.age >= m.link - 210) this.queued = true;
            return;
        }
        const next = this.grace > 0 && this.last?.next ? STRIKES[this.last.next] : STRIKES.reap;
        this.begin(this.player.body.physics.grounded === false ? dive : next);
        this.checkTakeoff = this.move !== dive;
    }

    // Secondary uses the remappable guard input and the same touch slot.
    onGuardStart() {
        if (this.available() && !this.move) this.begin(cast);
    }

    begin(move, linked = false) {
        const carry = linked && this.move !== cast && this.move !== dive && move !== dive;
        if (!carry) this.cancel();
        else {
            this.age = 0;
            this.connected = this.queued = false;
        }
        if (!carry && move !== cast && move !== dive) this.rate = REAP_SLOW;
        this.move = move;
        this.isAttacking = true;
        this.seq = this.player.weapons?.nextStrikeSequence?.() ?? this.seq + 1;
        this.sampled = false;
        this.slammed = false;
        const opponent = move !== cast && findOpponent(this.player.body.physics, move, this);
        this.opponent = opponent ? this.assist.point.copy(opponent) : null;
    }

    advanceClock(ms, phys) {
        if (this.move === cast) {
            this.age += ms;
            return;
        }
        if (this.move === dive) {
            // Read the actual takeoff after physics, including sprint and
            // uphill jumps. Stretch only the coil. The cut, gravity and
            // recovery always run at normal speed, even on a late press.
            if (this.age < RAISE_MS && this.age + ms >= RAISE_MS && phys.options?.gravity > 0) {
                const apex = 1000 * phys.velocity.y / phys.options.gravity + this.age;
                const extension = THREE.MathUtils.clamp(apex - APEX_LEAD_MS, 0, MAX_WINDUP_EXTENSION);
                this.gather = extension / (1 - DIVE_GATHER);
            }
            const slow = Math.min(ms, this.gather, Math.max(0, this.age + ms - RAISE_MS));
            this.gather -= slow;
            this.age += ms - (1 - DIVE_GATHER) * slow;
            this.rate = this.gather > 0 ? DIVE_GATHER : 1;
            return;
        }
        this.sincePress += ms;
        // Integrate an exponential speed change, splitting the frame
        // at pulse expiry. A press cannot jump over an earlier pose.
        const boost = this.queued ? ms : Math.min(ms, this.pulse);
        this.pulse = Math.max(0, this.pulse - ms);
        if (boost > 0) this.ramp(boost, REAP_FAST, 34);
        if (ms > boost) this.ramp(ms - boost, REAP_SLOW, 64);
    }

    ramp(ms, target, tau) {
        const change = (target - this.rate) * (1 - Math.exp(-ms / tau));
        this.age += target * ms - change * tau;
        this.rate += change;
    }

    contact(seq, blocked) {
        // A guard confirmation may arrive after the next windup. Only
        // discard a prediction descended from that particular stroke.
        const beat = this.move || this.last;
        if (blocked && beat && seq >= this.seq - beat.stage && seq <= this.seq &&
            (!this.move || seq < this.seq)) {
            this.cancel();
            return;
        }
        if (seq !== this.seq || !this.move) return;
        if (this.move !== cast) this.connected = true;
        this.rig?.contact(seq, blocked);
        if (blocked) {
            this.queued = false;
            this.pulse = 0;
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
        // Jump and attack can arrive between the same two physics ticks.
        // Only change an unpublished press, never a swing already in play.
        if (this.checkTakeoff && input.jump && !phys.jumpHeld && phys.grounded) {
            this.move = dive;
            this.rate = 1;
        }
        this.checkTakeoff = false;
        const m = this.move;
        if (m) {
            const prev = this.age;
            this.advanceClock(ms, phys);
            if (phys.isDashing3D || phys.isSliding || p.teleportAbility?.isTeleporting || p.launchAbility?.isCharging) {
                this.cancel();
            } else if (this.queued && this.age >= (phys.grounded ? m.link : m.duration) && this.available()) {
                // Dive is a new opener. Going airborne mid-combo still
                // owes the recovery of the previous grounded stroke.
                const next = m.next ? STRIKES[m.next] : STRIKES.reap;
                this.begin(phys.grounded ? next : dive, true);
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
                    p.cameraSystem?.triggerSwingPunch?.(m === cast ? .74 : .32 + m.jolt, m === STRIKES.reap_slam || m === dive);
            }
        }
        this.rig?.stage(this.obstructed ? null : this.move, this.age, this.seq, dt, phys);
    }

    // Drive off the rear foot, then let the existing capsule sweep constrain
    // the plant. A jump preserves run-up speed and manual steering.
    stride(phys, input, dt) {
        const m = this.move;
        if (!m?.step || this.blocked || (!phys.grounded && m !== dive) || input.dodge || input.z < -.1 ||
            phys.isSliding || phys.isGroundGripping || phys.isDashing3D || dt <= 0) return;
        const t = this.age / m.contact;
        if (t > 1.12) return;
        const hammer = m === STRIKES.reap_slam || m === cast, reverse = m === STRIKES.reap_back;
        const plant = THREE.MathUtils.smoothstep(t, hammer ? .49 : reverse ? .12 : .22, hammer ? .82 : .62);
        // Scale the push with the pose clock so a faster swing still
        // travels through the same plant. Use the capsule for all travel.
        const push = (m.step + 4 * this.assist.boost) * this.rate * plant * (1 - THREE.MathUtils.smoothstep(t, .83, 1.12)) *
            (1 - .74 * Math.abs(input.x || 0));
        const x = Math.sin(phys.yaw), z = Math.cos(phys.yaw), v = phys.velocity;
        const speed = v.x * x + v.z * z;
        const room = this.assist.clearance(phys, this.opponent, m, this.seq, plant * (hammer ? .43 : reverse ? .25 : .34));
        let pace = Math.min(Math.max(speed, push), room * Math.min(18, 1 / dt));
        if (m === dive) {
            if (!phys.grounded && (Math.abs(input.x) > .25 || speed < -.1)) return;
            pace = Math.max(speed, pace);
        }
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
            if (!this.slammed && (m === STRIKES.reap_slam || m === dive) && t >= m.contact + 52 && phys.grounded) {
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
        window.gameEngine?.combatEffects?.impact(point, direction, false, false, target.isDead, 'scythe');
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
        // The inactive sword IK channel is throw range during flight,
        // or normalized playback speed for the remote melee rig.
        out.ikWeight = this.move === cast ? this.flight.range : this.move ? Math.round(1000 * this.rate / REAP_FAST) / 1000 : 0;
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
