import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { STRIKES, LINK_GRACE, ACTIVE_MS, inReach, strikeDirection } from '../../../network/Strikes.js';

const step = { stepSide: true };
const point = new THREE.Vector3();
const direction = new THREE.Vector3();

// The only queued input is the next press. A held pointer never auto-combos.
export class UnarmedWeapon extends IWeapon {
    constructor(player) {
        super('unarmed', 'Unarmed', player);
        this.seq = 0;
        this.reset();
    }

    equip() {
        this.isEquipped = true;
    }

    unequip() {
        this.isEquipped = false;
        this.reset();
    }

    reset() {
        this.lock = 0;
        this.cancel();
    }

    cancel() {
        this.move = this.previous = null;
        this.chainStart = this.startedAt = 0;
        this.age = this.buffer = this.grace = 0;
        this.isAttacking = this.guardHeld = this.cover = this.blocked = false;
    }

    interrupt(ms) {
        if (!this.isEquipped) return;
        this.cancel();
        this.lock = Math.max(this.lock, ms);
    }

    canFight() {
        const p = this.player, phys = p.body?.physics;
        return this.isEquipped && phys && !p.isDead && !p.externalControl &&
            !p.input?.isDuelOverlayOpen && !p.input?.isWeaponWheelOpen &&
            !phys.isSliding && !phys.isDashing3D && !phys.isGroundGripping &&
            !p.launchAbility?.isCharging && !p.launchAbility?.isSpringPausing &&
            !p.actionCoordinator?.isHardLocked();
    }

    onAttackStart() {
        if (!this.canFight() || this.guardHeld || this.lock > 0 || (this.move && this.blocked)) return;
        // Ignore presses before the weight has transferred. A fresh tap
        // later in the stroke can take the one remaining slot.
        if (this.move && this.age < this.move.link - 165) return;
        this.buffer = 170;
    }

    onGuardStart() {
        if (!this.canFight()) return;
        this.guardHeld = true;
        this.buffer = this.grace = 0;
    }

    onGuardEnd() {
        this.guardHeld = this.cover = false;
    }

    begin(phys, input) {
        const last = this.move || (this.grace > 0 && this.previous);
        const now = performance.now();
        // A tab can stop rendering while the duel clock continues. Never
        // send a follow-up from a combo the referee has already closed.
        const live = last?.next && (!globalThis.window?.networkManager ||
            now - this.startedAt <= last.duration + LINK_GRACE);
        const next = live && STRIKES[last.next];
        if (!phys.grounded || (input.jump && !phys.jumpHeld)) this.move = STRIKES.flying_knee;
        else if (input.crouch && !phys.isSprinting) this.move = STRIKES.sweep;
        else if (next) this.move = next;
        else this.move = phys.isSprinting ? STRIKES.drive : STRIKES.jab;

        this.player.posture?.recordAttackInput?.(false, this.move === next);
        this.isAttacking = true;
        this.blocked = this.connected = this.stepped = false;
        this.buffer = this.grace = this.age = 0;
        this.seq = this.player.weapons?.nextStrikeSequence?.() ?? this.seq + 1;
        if (this.move !== next) this.chainStart = this.seq;
        this.startedAt = now;
        phys.alignToAim(this.move.link / 1000 + 0.1);
    }

    // Resolve presses before physics. The existing KCC owns the actual
    // displacement, including ledges, slopes, walls and jump priority.
    prepare(dt, input) {
        if (!this.isEquipped) return;
        const ms = dt * 1000, p = this.player, phys = p.body.physics;
        this.lock = Math.max(0, this.lock - ms);
        if (!this.canFight()) return this.cancel();
        this.grace = Math.max(0, this.grace - ms);
        if (this.move && this.age >= this.move.duration) {
            this.previous = this.blocked ? null : this.move;
            this.grace = this.previous ? LINK_GRACE : 0;
            this.move = null;
            this.isAttacking = false;
        }
        this.cover = this.guardHeld && phys.grounded && (!input.jump || phys.jumpHeld) &&
            (!this.lock || this.blocked) &&
            (!this.move || this.age >= this.move.link - 35) &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('guard'));
        if (this.cover) {
            this.move = null;
            this.isAttacking = false;
            this.grace = 0;
            input.sprint = false;
            phys.alignToAim(0.15);
        }
        if (this.buffer > 0 && !this.guardHeld && !this.lock && (!this.move || this.age >= this.move.link) &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('attack'))) this.begin(phys, input);
        this.buffer = Math.max(0, this.buffer - ms);
        const move = this.move;
        if (!move) return;

        this.age += ms;
        let advance = move.step;
        if (move === STRIKES.sweep && this.age < move.link) input.crouch = true;
        if (this.age < move.link && !input.jump) {
            input.sprint = false;
            // Check a sprint at the plant, leaving lateral steering live.
            if (phys.grounded && input.z > 0) input.z *= 0.42;
            const foe = globalThis.window?.networkManager?.remotePlayer;
            const v = phys.velocity;
            if (phys.grounded && foe && !foe.isDead) {
                const dx = foe.worldPos.x - phys.position.x, dz = foe.worldPos.z - phys.position.z;
                const gap = Math.hypot(dx, dz);
                if (gap > 0.01 && gap < 6.5 && dx * Math.sin(phys.yaw) + dz * Math.cos(phys.yaw) > 0.32 * gap) {
                    // Leave enough room for extension, then step inside
                    // for the knee. Check the new impulse as well as the
                    // existing velocity, without pulling the player back.
                    const room = Math.max(0, gap - (move === STRIKES.knee ? 2.20 : move === STRIKES.hook ? 2.65 : 2.94));
                    const closing = (v.x * dx + v.z * dz) / gap;
                    const brake = Math.max(0, closing - room * 11) / gap;
                    v.x -= dx * brake;
                    v.z -= dz * brake;
                    advance = Math.min(advance, Math.max(0, room * 15 - Math.max(0, closing)));
                    if (room < 0.10) input.z = Math.min(input.z, 0);
                }
            }
        }
        if (!this.stepped && this.age >= move.contact * 0.27) {
            this.stepped = true;
            if (advance && phys.grounded && !input.jump) phys.applyCombatLunge(advance, 0, step, input);
        }
    }

    update() {
        const m = this.move;
        if (!m || this.connected || this.age < m.contact || this.age > m.contact + ACTIVE_MS) return;
        if (!practiceStrike(this.player, m)) return;
        this.connected = true;
        this.contact(this.seq, false);
        this.player.body.animator?.unarmed?.contact(this.seq, m.damage >= 20);
    }

    contact(seq, blocked) {
        if (!blocked) this.player.posture?.recordHitLanded?.();
        if (!blocked || !this.chainStart || seq < this.chainStart || seq > this.seq) return;
        // The block can arrive after the next windup has begun. Drop
        // that prediction without interrupting a separate, newer chain.
        if (seq < this.seq) {
            this.cancel();
            return;
        }
        this.grace = 0;
        if (this.move) {
            this.blocked = true;
            this.buffer = 0;
            this.lock = Math.max(0, this.move.duration - this.age);
            this.previous = null;
        }
    }

    getCombatState(out) {
        out.unarmed = true;
        out.hasBow = out.bowHeld = out.hasSword = out.isSwinging = out.swordHeld = false;
        out.pressure = out.ikWeight = 0;
        out.isGuarding = this.cover;
        out.tpMove = this.move?.id || '';
        out.tpSeq = this.seq;
        out.tpPhase = this.move ? Math.min(this.move.duration, Math.round(this.age)) : 0;
        return out;
    }

    dispose() {
        this.unequip();
        this.player = null;
    }
}

// Both fists and the bow grip use the referee's volume. Never pass
// a duel opponent to the practice mob's sword hit-claim handler.
export function practiceStrike(player, m) {
    const mobs = globalThis.window?.mobs, phys = player.body.physics;
    let target = null, best = Infinity;
    for (let i = 0; i < mobs?.length; i++) {
        const mob = mobs[i];
        if (!mob.mesh || mob.isDead || mob.isRemotePlayer) continue;
        const pos = mob.mesh.position;
        if (!inReach(m, phys.position, phys.yaw, pos, mob.hitboxHeight, mob.hitboxRadius)) continue;
        const dist = phys.position.distanceToSquared(pos);
        if (dist < best) { best = dist; target = mob; }
    }
    if (!target) return false;
    strikeDirection(direction, m, phys.yaw);
    point.copy(target.mesh.position);
    point.x -= Math.sin(phys.yaw) * target.hitboxRadius;
    point.y = phys.position.y + m.height;
    point.z -= Math.cos(phys.yaw) * target.hitboxRadius;
    target.onHit(point, phys.position, direction, m.damage, true);
    const heavy = m.damage >= 20;
    window.combatJuice?.trigger?.(heavy ? 'knee' : 'punch', 1, point, direction);
    window.audioManager?.playMeleeImpact?.({ isHeavy: heavy, position: point, strike: m.id });
    player.cameraSystem?.triggerImpactShake?.(heavy ? 0.75 : 0.32, m.side, false, 0, direction);
    return true;
}
