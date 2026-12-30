import { WeaponContact } from './WeaponContact.js';
import * as THREE from 'three';
import { IWeapon } from './IWeapon.js';
import { STRIKES, CHAINS, LOW_LINE, strikeFeel, LINK_GRACE, ACTIVE_MS, driveAllowance, strikeHeight, inReach, strikeDirection } from '../../../network/Strikes.js';

const PRESS_MS = 170;
const step = { stepSide: true };
const point = new THREE.Vector3();
const direction = new THREE.Vector3();

// The only queued input is the next press. A held pointer never auto-combos.
export class UnarmedWeapon extends IWeapon {
    constructor(player) {
        super('unarmed', 'Unarmed', player);
        this.contactProbe = new WeaponContact();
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
        if (this.buffer || (this.move && this.age < Math.max(this.move.contact * 0.70, this.move.link - 165))) return;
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
        const fx = globalThis.window?.combatJuice;
        const live = last?.next && (!globalThis.window?.networkManager ||
            now - this.startedAt <= last.duration + LINK_GRACE +
                driveAllowance(this.startedAt, fx?.driveAt, fx?.driveFeel));
        const lane = this.pendingKick ? CHAINS.kick : CHAINS.punch;
        const step = this.player.actionCoordinator?.dodge;
        const jump = phys.grounded && input.jump && !phys.jumpHeld;
        const sprint = !!(phys.isSprinting || input.sprint);
        const air = !phys.grounded || jump;
        const takeoff = air && (jump || last?.entry === 'stand' || last?.entry === 'move' || last?.entry === 'sprint');
        // Breaking into a run starts a new approach, even during the tail
        // of a standing combo. Keeping Shift down continues a running chain.
        const runStart = sprint && !air && (last?.entry === 'stand' || last?.entry === 'move');
        const link = live && !takeoff && !runStart && !this.dashGrace;
        if (link) {
            const low = this.pendingKick && input.crouch && last.entry === 'stand';
            this.move = (low ? LOW_LINE : lane[last.entry])[last.stage + 1];
        }
        else if (this.dashGrace) this.move = lane.dash[0];
        else if (air) {
            const running = sprint || phys.wasSprintJump;
            const lateJump = !phys.grounded && phys.velocity.y < 6;
            this.move = running && lateJump && !this.pendingKick ? STRIKES.fall_cross :
                running ? lane.sprintJump[0] : lane.jump[0];
        } else if (this.pendingKick && input.crouch && !sprint) this.move = STRIKES.sweep;
        else if (step?.active && !step.lock && !sprint) {
            // Strike off the foot that caught the step. Keep the old
            // opener's combat values, including its mixed-chain link.
            this.move = this.pendingKick ? STRIKES.pivot_heel : step.rolling ? STRIKES.roll_rise :
                step.side > 0 ? STRIKES.slip_hook : STRIKES.slip_backfist;
        } else if (sprint) this.move = lane.sprint[0];
        else this.move = lane[Math.hypot(input.x || 0, input.z || 0) > 0.15 ? 'move' : 'stand'][0];

        const approach = Math.max(0, phys.velocity.x * Math.sin(phys.yaw) + phys.velocity.z * Math.cos(phys.yaw));
        this.runSpeed = Math.min(phys.options?.sprintSpeed || 45.65, Math.max(26, approach));
        this.target = findOpponent(phys, this.move);
        this.landedAt = -Infinity;
        this.dashGrace = 0;
        this.player.posture?.recordAttackInput?.(false, !!link);
        this.isAttacking = true;
        this.obstructed = this.blocked = this.connected = this.stepped = false;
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
        const freshJump = phys.grounded && input.jump && !phys.jumpHeld;
        if (move === STRIKES.sweep && this.age < move.link) input.crouch = true;
        if (this.age >= move.link || freshJump) return;

        const flight = move.launch && move.entry === 'sprintJump';
        const plant = !flight && (move.kick || move.stage === 4);
        const release = THREE.MathUtils.smoothstep(this.age, move.contact + (plant ? 36 : 12), move.link);
        this.footwork *= THREE.MathUtils.lerp(plant ? 0 : 0.45, 1, release);
        if (!move.launch) {
            input.sprint = false;
            if (phys.grounded && input.z > 0) input.z *= THREE.MathUtils.lerp(0.68, 1, release);
        }
        if (!flight && this.age >= move.contact && move.launch && release < 0.5) input.sprint = false;

        // Only the initial step adds an impulse. The KCC shapes the stride
        // after normal steering, so holding forward cannot stack lunges.
        const room = this.clearance(phys);
        if (!this.stepped && this.age >= move.contact * 0.27) {
            this.stepped = true;
            if (!move.launch && move.step && phys.grounded && !(input.z < -0.15) && room > 0.1)
                phys.applyCombatLunge(move.step, 0, step, input);
        }
        if (room <= 0 && !flight) {
            const v = phys.velocity, x = Math.sin(phys.yaw), z = Math.cos(phys.yaw);
            const brake = Math.max(0, v.x * x + v.z * z);
            v.x -= brake * x;
            v.z -= brake * z;
            if (input.z > 0 && !input.sprint) input.z = 0;
        }
    }

    // Only the opponent chosen on this beat can limit travel. No homing
    // or changes to lateral velocity if they sidestep out of the lane.
    clearance(phys) {
        // Approach at striking distance, then travel through the kick
        // until body separation takes over. A sidestep frees the lane.
        const m = this.move;
        const follow = m.launch && m.entry === 'sprintJump' ?
            THREE.MathUtils.smoothstep(this.age - m.contact, -12, 84) : 0;
        return strikeClearance(phys, this.target, m, follow);
    }

    // Called once after gait acceleration and takeoff, before the terrain
    // sweep. Preserve the player's strafe, retreat and vertical velocity.
    stride(phys, input, dt) {
        const m = this.move;
        if (!m || this.age >= m.link || this.blocked || input.dodge || input.z < -0.15 ||
            phys.isSliding || phys.isDashing3D || phys.isGroundGripping) return;
        // A side kick jumps out, not straight up. Shape only a simultaneous
        // push-off. Never reset the height of a jump already in progress.
        if (m === STRIKES.flying_side && phys.wasGrounded && !phys.grounded && phys.wasSprintJump && phys.jumpHeld)
            phys.velocity.y *= 0.60;
        const v = phys.velocity, x = Math.sin(phys.yaw), z = Math.cos(phys.yaw);
        const speed = x * v.x + z * v.z;
        const t = this.age / m.contact;
        const recover = THREE.MathUtils.smoothstep(this.age, m.contact, m.link);
        const free = 1 - Math.min(1, Math.abs(input.x || 0));
        const room = this.clearance(phys);
        let pace = speed;
        if (m.launch) {
            // Gather under the body, cover ground, then catch the weight
            // past the striking foot. An aerial opener carries its run-up.
            const flying = m.entry === 'sprintJump';
            const go = THREE.MathUtils.smoothstep(t, 0.10, flying ? 0.46 : 0.65);
            const catchStep = THREE.MathUtils.smoothstep(t, 0.77, 1.23);
            const run = this.runSpeed * ((flying ? 0.84 : 0.53) + (flying ? 0.16 : 0.47) * go);
            if (flying) {
                // Leave airborne steering and drag to the controller. Only
                // restore lost approach speed while still pressing forward.
                const forward = Math.max(0, input.z || 0) * free;
                const recoil = 1 - THREE.MathUtils.smoothstep(this.age - this.landedAt, 0, 135);
                const cruise = run * (1 - 0.14 * recoil);
                pace += (cruise - speed) * (1 - Math.exp(-dt * 22)) * forward * (1 - recover);
            } else {
                pace += (run * (1 - 0.78 * catchStep) - speed) * free * (1 - recover);
            }
            // A short approach spends its distance across the windup.
            // Do not arrive early and hang in the air waiting for contact.
            if (room < Infinity && t < 1) {
                const remaining = (m.contact - this.age) * 0.001 + dt;
                const rate = (0.66 + 0.75 * go) / remaining;
                pace = Math.min(pace, room * rate);
            }
        } else if (phys.grounded && this.stepped && m.step) {
            const release = THREE.MathUtils.smoothstep(t, m.kick ? 0.62 : 0.76, 1.16);
            const push = THREE.MathUtils.smoothstep(t, 0.24, m.kick ? 0.50 : 0.63);
            pace = Math.max(speed, free * m.step * push * (1 - release));
        }
        if (room < Infinity) pace = Math.min(pace, room * Math.min(22, 1 / dt));
        v.x += x * (pace - speed);
        v.z += z * (pace - speed);
    }

    update() {
        const m = this.move;
        if (!m || this.connected || this.age < m.contact || this.age > m.contact + ACTIVE_MS) return;
        if (this.contactProbe.strike(this.player, m, this.target)) {
            this.connected = this.obstructed = true;
            this.contact(this.seq, true);
            this.contactProbe.feedback(this.player, false);
            return;
        }
        if (!practiceStrike(this.player, m)) return;
        this.connected = true;
        this.contact(this.seq, false);
        this.player.body.animator?.unarmed?.contact(this.seq, !!m.launch || m.damage >= 20);
    }

    contact(seq, blocked) {
        if (!blocked && seq === this.seq) this.landedAt = this.age;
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
        out.tpMove = this.obstructed ? '' : this.move?.id || '';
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
export function findOpponent(phys, move) {
    const w = globalThis.window;
    const peer = w?.networkManager?.remotePlayer;
    const mobs = w?.mobs;
    const sin = Math.sin(phys.yaw), cos = Math.cos(phys.yaw);
    const v = phys.velocity;
    const approach = v ? Math.max(0, v.x * sin + v.z * cos) : 0;
    let target = null, best = Math.max(7.5, move.reach + 1.05 + (move.launch ? Math.max(26, approach * 1.16) : approach) * move.contact / 1000);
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

export function strikeClearance(phys, target, move, follow = 0) {
    if (!target) return Infinity;
    const dx = target.x - phys.position.x, dz = target.z - phys.position.z;
    const along = dx * Math.sin(phys.yaw) + dz * Math.cos(phys.yaw);
    const across = dx * Math.cos(phys.yaw) - dz * Math.sin(phys.yaw);
    if (along <= 0 || Math.abs(across) > 1.9) return Infinity;
    const reach = move.reach + (move.launch ? 0.46 : 0.10);
    return Math.max(0, along - THREE.MathUtils.lerp(reach, 1.78, follow));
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
    target.onHit(point, phys.position, direction, m.damage, true, m.knockback || m.launch);
    const heavy = !!m.launch || m.damage >= 20;
    window.combatJuice?.trigger?.(heavy ? 'knee' : 'punch', 1, point, direction);
    const profile = strikeFeel(m, null, target.isDead);
    if (profile) window.combatJuice?.startDriveImpact?.(profile);
    window.audioManager?.playMeleeImpact?.({ isHeavy: heavy, position: point, strike: m.id });
    player.cameraSystem?.triggerImpactShake?.(m.jolt ?? (m.launch ? 0.46 : heavy ? 0.75 : 0.32), m.side, false, 0, direction);
    return true;
}
