import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { STRIKES, CHAINS, LINK_GRACE, ACTIVE_MS, strikeHeight, inReach, strikeDirection } from '../../../network/Strikes.js';

const PRESS_MS = 170;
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
        this.age = this.buffer = this.grace = this.dashGrace = 0;
        this.pendingKick = false;
        this.footwork = 0;
        this.target = null;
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
            !phys.isSliding && !phys.isGroundGripping &&
            !p.launchAbility?.isCharging && !p.launchAbility?.isSpringPausing &&
            !p.actionCoordinator?.isHardLocked();
    }

    onAttackStart() {
        this.queue(false);
    }

    onKickStart() {
        this.queue(true);
    }

    get freshPress() {
        return this.isEquipped && !this.move && this.buffer === PRESS_MS;
    }

    queue(kick) {
        if (!this.canFight() || this.guardHeld || this.lock > 0 || (this.move && this.blocked)) return;
        // Ignore presses before the weight has transferred. A fresh tap
        // later in the stroke can take the one remaining slot.
        if (this.buffer || (this.move && this.age < this.move.link - 165)) return;
        this.pendingKick = kick;
        const p = this.player;
        this.buffer = p.teleportAbility?.isTeleporting || p.body.physics.isDashing3D ? 420 : PRESS_MS;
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
        const lane = this.pendingKick ? CHAINS.kick : CHAINS.punch;
        const jump = phys.grounded && input.jump && !phys.jumpHeld;
        const sprint = !!(phys.isSprinting || input.sprint);
        const air = !phys.grounded || jump;
        const takeoff = air && (jump || last?.entry === 'stand' || last?.entry === 'move' || last?.entry === 'sprint');
        const link = live && !takeoff && !this.dashGrace;
        if (link) this.move = lane[last.entry][last.stage + 1];
        else if (this.dashGrace) this.move = lane.dash[0];
        else if (air) {
            const running = sprint || phys.wasSprintJump;
            const lateJump = !phys.grounded && phys.velocity.y < 6;
            this.move = running && lateJump && !this.pendingKick ? STRIKES.fall_cross :
                running ? lane.sprintJump[0] : lane.jump[0];
        } else if (this.pendingKick && input.crouch && !sprint) this.move = STRIKES.sweep;
        else if (sprint) this.move = lane.sprint[0];
        else this.move = lane[Math.hypot(input.x || 0, input.z || 0) > 0.15 ? 'move' : 'stand'][0];

        this.target = findOpponent(phys, this.move);
        this.dashGrace = 0;
        this.player.posture?.recordAttackInput?.(false, !!link);
        this.isAttacking = true;
        this.blocked = this.connected = this.stepped = false;
        this.buffer = this.grace = this.age = 0;
        this.seq = this.player.weapons?.nextStrikeSequence?.() ?? this.seq + 1;
        if (!link) this.chainStart = this.seq;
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
        // The launch owns the impulse. A fresh press can take over during
        // the float or after the blink, never during its locked travel.
        const traveling = p.teleportAbility?.isTeleporting || phys._dashContactTimer > 0 || phys._dashActiveTime > 0;
        if ((traveling || phys.isDashing3D) && this.move?.entry !== 'dash') this.dashGrace = 180;
        else this.dashGrace = Math.max(0, this.dashGrace - ms);
        this.grace = Math.max(0, this.grace - ms);
        if (this.move && this.age >= this.move.duration) {
            this.target = null;
            this.previous = this.blocked ? null : this.move;
            this.grace = this.previous ? LINK_GRACE : 0;
            this.move = null;
            this.isAttacking = false;
        }
        this.cover = this.guardHeld && !traveling && !phys.isDashing3D && phys.grounded && (!input.jump || phys.jumpHeld) &&
            (!this.lock || this.blocked) &&
            (!this.move || this.age >= this.move.link - 35) &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('guard'));
        if (this.cover) {
            this.move = this.target = null;
            this.isAttacking = false;
            this.grace = 0;
            input.sprint = false;
            phys.alignToAim(0.15);
        }
        if (this.buffer > 0 && !traveling && !this.guardHeld && !this.lock && (!this.move || this.age >= this.move.link) &&
            (!p.actionCoordinator || p.actionCoordinator.canPerform('attack'))) this.begin(phys, input);
        this.buffer = Math.max(0, this.buffer - ms);
        this.footwork = traveling || phys.isDashing3D || this.cover || this.lock ? 0 : 1;
        const move = this.move;
        if (!move) return;

        this.age += ms;
        let advance = move.step;
        if (move === STRIKES.sweep && this.age < move.link) input.crouch = true;
        if (this.age < move.link && !(phys.grounded && input.jump && !phys.jumpHeld)) {
            // Let the takeoff/first sprint snapshot carry its movement
            // state before transferring momentum into the striking foot.
            if ((move.entry !== 'sprint' && move.entry !== 'sprintJump') || move.stage || this.age >= 80) input.sprint = false;
            // Plant through contact, then release the front foot into
            // the next step. A committed kick stays loaded a little longer.
            const plant = move.kick || move.stage === 4;
            const release = THREE.MathUtils.smoothstep(this.age, move.contact + (plant ? 36 : 12), move.link);
            this.footwork *= THREE.MathUtils.lerp(plant ? 0 : 0.45, 1, release);
            if (phys.grounded && input.z > 0) input.z *= THREE.MathUtils.lerp(0.42, 1, release);
            const target = this.target;
            const v = phys.velocity;
            if (target && !phys.isDashing3D) {
                const dx = target.x - phys.position.x, dz = target.z - phys.position.z;
                const gap = Math.hypot(dx, dz);
                if (gap > 0.01 && gap < 6.5 && dx * Math.sin(phys.yaw) + dz * Math.cos(phys.yaw) > 0.32 * gap) {
                    // Absorb only closing speed. Never drag a miss toward
                    // the target or change height, strafe or retreat speed.
                    const room = Math.max(0, gap - (move.reach + 0.42));
                    const closing = (v.x * dx + v.z * dz) / gap;
                    const brake = Math.max(0, closing - room * 11) / gap * (phys.grounded ? 1 : 1 - Math.exp(-dt * 14));
                    v.x -= dx * brake;
                    v.z -= dz * brake;
                    advance = Math.min(advance, Math.max(0, room * 15 - Math.max(0, closing)));
                    if (room < 0.10 && input.z > 0) input.z = 0;
                }
            }
        }
        if (!this.stepped && this.age >= move.contact * 0.27) {
            this.stepped = true;
            if (advance && phys.grounded && !(input.jump && !phys.jumpHeld) && !(input.z < -0.15)) phys.applyCombatLunge(advance, 0, step, input);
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
            this.footwork = 0;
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

// Pick one opponent in front per beat. A dodge cannot redirect a swing to
// a different fighter. Collision still tests the actual contact volume.
function findOpponent(phys, move) {
    const w = globalThis.window;
    const peer = w?.networkManager?.remotePlayer;
    const mobs = w?.mobs;
    const sin = Math.sin(phys.yaw), cos = Math.cos(phys.yaw);
    const v = phys.velocity;
    const approach = v ? Math.max(0, v.x * sin + v.z * cos) : 0;
    let target = null, best = Math.max(7.5, move.reach + 1.05 + approach * move.contact / 1000);
    for (let i = -1; i < (mobs?.length || 0); i++) {
        const actor = i < 0 ? peer : mobs[i];
        if (!actor || actor.isDead || (i >= 0 && actor.isRemotePlayer)) continue;
        const pos = i < 0 ? actor.worldPos : actor.mesh?.position;
        if (!pos || Math.abs(pos.y - phys.position.y) > 5) continue;
        const dx = pos.x - phys.position.x, dz = pos.z - phys.position.z;
        const gap = Math.hypot(dx, dz);
        if (gap < best && dx * sin + dz * cos > gap * 0.5) {
            best = gap;
            target = pos;
        }
    }
    return target;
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
    point.y = phys.position.y + strikeHeight(m, phys.position.y, target.mesh.position.y);
    point.z -= Math.cos(phys.yaw) * target.hitboxRadius;
    target.onHit(point, phys.position, direction, m.damage, true);
    const heavy = m.damage >= 20;
    window.combatJuice?.trigger?.(heavy ? 'knee' : 'punch', 1, point, direction);
    window.audioManager?.playMeleeImpact?.({ isHeavy: heavy, position: point, strike: m.id });
    player.cameraSystem?.triggerImpactShake?.(heavy ? 0.75 : 0.32, m.side, false, 0, direction);
    return true;
}
