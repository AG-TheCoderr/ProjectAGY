import * as THREE from 'three';
import { WeaponContact } from './WeaponContact.js';

const { clamp, smoothstep } = THREE.MathUtils;
const from = new THREE.Vector3(), to = new THREE.Vector3();
const stepMargin = .86;
const katanaReach = 4.5;
export const AIR_CUT_RANGE = katanaReach;
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));

function targetRange(id, move) {
    if (id === 'unarmed') return move.kick || move.entry === 'jump' || move.entry === 'sprintJump' ? 3.5 : 3;
    return id === 'scythe' ? 5 : katanaReach;
}

// The network fighter also appears in the mob list. Use its interpolated
// position only while it is still the current duel opponent.
export function fighterPosition(actor, peer) {
    if (!actor || actor.isDead || actor.health <= 0 || actor._disposed || actor._markedForEntityRemoval ||
        actor.isCulled || actor.mesh?.visible === false) return null;
    if (actor === peer) {
        if (actor.lastPacketTimestamp != null && performance.now() - actor.lastPacketTimestamp > 500) return null;
        return actor.worldPos;
    }
    return actor.isRemotePlayer ? null : actor.feetPosition || actor.mesh?.position;
}

export function meleeBlocked(probe, phys, target) {
    const p = phys.position;
    from.set(p.x, p.y + 3.5, p.z);
    to.set(target.x, target.y + 3.5, target.z);
    return probe.world(phys, from, to);
}

function airborne(phys, move, jumping) {
    return !phys.grounded || jumping || move.category === 'air' ||
        move.entry === 'jump' || move.entry === 'sprintJump' || move.form === 'dive';
}

// Running strikes need room to brake even outside targeting range. This
// distance is used for spacing and Yumi taps only, never for melee aim.
function approachRange(phys, move, sin, cos) {
    const v = phys.velocity;
    const speed = v ? Math.max(0, v.x * sin + v.z * cos) : 0;
    const approach = move.launch ? Math.max(26, speed * 1.16) : speed;
    return Math.max(7.5, move.reach + 1.05 + approach * move.contact / 1000);
}

// Select on a press or combo link. Only the spacing and bow callers
// omit the weapon. They need the live position along the movement lane.
export function findOpponent(phys, move, weapon = null, jumping = false) {
    const w = globalThis.window;
    const peer = w?.networkManager?.remotePlayer;
    const mobs = w?.mobs;
    const aim = phys.camYaw == null ? phys.yaw : phys.camYaw + Math.PI;
    const sin = Math.sin(aim), cos = Math.cos(aim);
    const range = weapon ? targetRange(weapon.id, move) : approachRange(phys, move, sin, cos);
    const air = airborne(phys, move, jumping);
    const height = weapon ? (air ? 4.6 : 1.7) : 5;
    let target = null, best = Infinity;
    for (let i = -1; i < (mobs?.length || 0); i++) {
        const actor = i < 0 ? peer : mobs[i];
        if (i >= 0 && (actor === peer || actor?.isRemotePlayer)) continue;
        const pos = fighterPosition(actor, peer);
        if (!pos || Math.abs(pos.y - phys.position.y) > height) continue;
        const dx = pos.x - phys.position.x, dz = pos.z - phys.position.z;
        const gap = Math.hypot(dx, dz);
        if (gap > range || gap < .45) continue;
        const dot = (dx * sin + dz * cos) / gap;
        if (dot <= .5) continue;
        // Prefer a fighter directly in the attack line in a crowded lane.
        const score = weapon ? gap + 2 * (1 - dot) : gap;
        if (score >= best) continue;
        if (weapon) {
            const close = gap <= (move.reach || katanaReach) + stepMargin;
            // An airborne limb can still angle down when the root is too
            // far away to pivot. The movement limit is checked in acquire.
            if (dot < Math.cos(close ? .98 : .58) ||
                meleeBlocked(weapon.assist.probe, phys, pos)) continue;
        }
        best = score;
        target = pos;
    }
    return target;
}

// One selection per attack sequence. Only the attacker's own position
// changes the bearing to this point during windup. A dodge, late packet
// or second opponent can never redirect an attack already in progress.
export class MeleeAssist {
    constructor(probe = new WeaponContact()) {
        this.probe = probe;
        this.point = new THREE.Vector3();
        this.seq = -1;
        this.clear();
    }

    clear() {
        this.active = this.committed = this.canStep = false;
        this.side = this.turn = this.boost = 0;
    }

    plant(seq) {
        return this.active && this.canStep && seq === this.seq ? this.point : null;
    }

    // Brake against the same point as the pivot. Preserve live spacing
    // for sprint drives, jumps and attacks without a planted step.
    clearance(phys, target, move, seq, follow = 0) {
        if (!target) return Infinity;
        const stop = this.plant(seq) || target;
        const dx = stop.x - phys.position.x, dz = stop.z - phys.position.z;
        const along = dx * Math.sin(phys.yaw) + dz * Math.cos(phys.yaw);
        const across = dx * Math.cos(phys.yaw) - dz * Math.sin(phys.yaw);
        if (along <= 0 || Math.abs(across) > 1.9) return Infinity;
        const reach = move.reach + (move.launch ? 0.46 : 0.10);
        return Math.max(0, along - THREE.MathUtils.lerp(reach, 1.78, follow));
    }

    acquire(phys, weapon, move, target, jumping) {
        this.clear();
        if (!target || move.form === 'orbit' || move.entry === 'dash' ||
            move.category === 'slide' || move.plungeHold || move.airRush) return;
        const p = phys.position;
        const dx = target.x - p.x, dz = target.z - p.z;
        const d = Math.hypot(dx, dz);
        const reach = move.reach || katanaReach;
        const close = d <= reach + stepMargin;
        const air = airborne(phys, move, jumping);
        const range = weapon.id === 'yumi' ? reach + 1.65 : targetRange(weapon.id, move);
        if ((air && !close) || d < .45 || d > range ||
            Math.abs(target.y - p.y) > (air ? 4.6 : 1.7)) return;
        const aim = phys.camYaw + Math.PI;
        const error = angle(Math.atan2(dx, dz) - aim);
        if (Math.abs(error) > (close ? .98 : .58)) return;
        // A selected point already passed the visibility test. Yumi taps
        // still supply a live position and need their own cover check.
        if (weapon.id === 'yumi' && meleeBlocked(this.probe, phys, target)) return;
        this.active = true;
        this.aim = aim;
        this.point.copy(target);
        this.close = close;
        this.air = air;
        this.reach = reach;
        // Keep enough separation to straighten a striking leg. A long
        // weapon can sweep across a closer line with its curved edge.
        this.spacing = weapon.id === 'unarmed' ? reach + .1 : reach * .84;
        const first = weapon.player.cameraSystem?.mode === 'FIRST_PERSON';
        this.direct = !first && weapon.id !== 'yumi';
        this.limit = first ? .18 : air ? .37 : close ? .96 : .32;
        this.pace = weapon.id === 'scythe' ? 6.6 : weapon.id === 'katana' ? 7.4 :
            weapon.id === 'yumi' ? 8.1 : move.kick ? 8.3 : 9.6;
        this.canStep = !air && !move.launch && move.category !== 'sprint' && !move.stepSide;
        this.sword = weapon.id === 'katana';
        this.boost = this.canStep ? smoothstep(d - reach, .25, 1.65) : 0;
        if (move.id === 'air_1' && !first) {
            const anim = weapon.player.body.animator;
            anim.angleAirCut(p.y - target.y, phys.velocity.y, phys.options.gravity);
        }
    }

    // Katana uses seconds and resets its timer on release. The three
    // other rigs publish elapsed pose milliseconds through contact.
    prepare(phys, weapon, input, jumping) {
        const sword = weapon.id === 'katana', bow = weapon.id === 'yumi';
        const anim = sword ? weapon.player.body.animator : null;
        const move = sword ? anim._tpMove : weapon.move;
        const seq = sword ? anim.tpAttackSeq : bow ? weapon.bashSeq : weapon.seq;
        if (input.dodge || phys.isSliding || phys.isGroundGripping || phys.isDashing3D ||
            weapon.blocked || weapon.obstructed || weapon.player.teleportAbility?.isTeleporting) {
            this.seq = seq;
            return this.clear();
        }
        if (seq !== this.seq) {
            this.seq = seq;
            const target = sword ? findOpponent(phys, move, weapon, jumping) : weapon.opponent || weapon.target;
            this.acquire(phys, weapon, move, target, jumping);
        }
        if (!this.active) return;
        const contact = sword ? anim._tpWindupDur * 1000 : move.contact;
        const age = sword ? anim._tpTime * 1000 + (anim.tpAttackPhase === 2 ? contact : 0)
            : bow ? weapon.bashAge : weapon.age;
        const phase = age / contact;
        const lateral = input.x || 0;
        const retreat = input.z < -.15;
        const release = sword ? anim._tpCutDur * 1000 * .79 : 80;
        if ((!this.air && (!phys.grounded || jumping)) ||
            Math.abs(angle(phys.camYaw + Math.PI - this.aim)) > .46 ||
            (!this.close && (retreat || Math.abs(lateral) > .25)) ||
            (this.side && this.side * lateral < -.15) ||
            age > contact + release) {
            return this.clear();
        }
        this.phase = phase;
        if (this.committed) return;
        if (Math.abs(lateral) <= .15 || retreat) this.side = 0;
        if (this.close && this.canStep && !retreat && !input.sprint && Math.abs(lateral) > .25 && phase <= .45)
            this.side = Math.sign(lateral);
        const dx = this.point.x - phys.position.x, dz = this.point.z - phys.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance < .4 || distance > this.reach + 2.5) return this.clear();
        const bearing = Math.atan2(dx, dz);
        // Lead the hips by the remaining fraction of the step so the
        // planted foot can catch the turn before the edge comes through.
        const seconds = Math.min(.12, Math.max(0, contact - age) * .001 + .04);
        const lead = this.side * Math.atan2(this.pace * seconds * .78, distance);
        const error = angle(bearing - this.aim);
        // Leave the final few degrees for the unarmed shoulder and hip
        // solver on a direct strike. A flank needs the entire pivot.
        const flex = move.kick ? .12 : .24;
        const torso = weapon.id === 'unarmed' && this.canStep && !this.side ? clamp(error, -flex, flex) : 0;
        const turn = (error - torso) * (this.close ? 1 : .86) + lead;
        this.turn = clamp(turn, -this.limit, this.limit);
        this.heading = this.aim + this.turn;
        this.committed = phase >= (sword ? .68 : .76);
    }

    // Redirect ordinary footwork before the capsule sweep. Never assign
    // position or vertical velocity. Leave jumps and sprint drives alone.
    stride(phys, input, dt) {
        if (!this.canStep || !phys.grounded || input.sprint || input.z < -.15 || this.phase > 1.05) return;
        const forward = input.z > .15;
        // Punches, scythe and bow taps already have a timed step.
        // Keep its release curve for a neutral press.
        if (!this.sword && !forward && !this.side) return;
        const v = phys.velocity;
        const dx = this.point.x - phys.position.x, dz = this.point.z - phys.position.z;
        const d = Math.hypot(dx, dz);
        if (d < .4) return;
        const x = dx / d, z = dz / d;
        const speed = x * v.x + z * v.z;
        const plant = 1 - smoothstep(this.phase, .67, 1.05);
        const room = d - (forward ? Math.max(1.86, this.reach * .58) : this.spacing);
        const lateral = -z * v.x + x * v.z;
        if (this.side && Math.abs(input.x) > .15) {
            const drive = this.pace * this.side * Math.min(1, Math.abs(input.x)) * (.48 + .52 * plant);
            const pace = THREE.MathUtils.lerp(lateral, drive, 1 - Math.exp(-dt * 37));
            const radial = clamp(room * 5, -1.8, 3.8) * plant;
            v.x = x * radial - z * pace;
            v.z = z * radial + x * pace;
        } else if (Math.abs(input.x || 0) <= .15) {
            const push = (forward ? 7.8 : 5.2) * smoothstep(this.phase, .06, .48) * plant;
            const pace = Math.min(Math.max(speed, push), Math.max(0, room) * Math.min(14, 1 / dt));
            // Turn forward intent along the approach. Projecting just
            // the brake onto that line would make W drift outwards.
            const coast = forward ? lateral * Math.exp(-dt * 42) : lateral;
            v.x = x * pace - z * coast;
            v.z = z * pace + x * coast;
        }
    }
}
