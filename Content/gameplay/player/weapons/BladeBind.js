import * as THREE from 'three';
import { PRESS, DRIVE, TURN, YIELD, UNSTEADY, LEFT } from '../../../network/BladePressure.js';

const base = new THREE.Vector3(), axis = new THREE.Vector3(), goal = new THREE.Vector3();
const correction = new THREE.Quaternion();

// One local constraint drives both rendered hands. The two weapons remain
// socketed throughout. The host only needs the players' intents.
export class BladeBind {
    constructor(weapon) {
        this.weapon = weapon;
        this.id = 0;
        this.remote = null;
        this.point = new THREE.Vector3();
        this.held = this.intent = this.pending = 0;
    }

    reset() {
        if (this.id) {
            this.remote.bind = null;
            this.remote.animator.guard.bound = false;
            this.weapon.player.body.animator.guard.bound = false;
        }
        this.remote = null;
        this.held = this.intent = this.id = this.pending = 0;
    }

    start(id, remote, position) {
        const weapon = this.weapon, player = weapon.player;
        if (this.id || !remote?.animator || !player.body || !weapon.sword || player.isDead) return;
        const body = player.body;
        player.actionCoordinator?.clearQueue();
        body.cancel3PAttack();
        remote.animator.cancel3PAttack();
        weapon.guardHeld = weapon.isGuarding = weapon.swordHeld = weapon._strokeActive = false;
        weapon._tpTrailStarted = false;
        weapon.trail?.breakTrail?.();
        weapon.returnWindow = weapon._clashRecoilTimer = 0;
        remote.isSwinging = remote.swordHeld = false;
        remote._clashRecoilTimer = 0;
        remote.bind = this;
        this.remote = remote;
        this.id = id;
        this.time = this.pending = 0;
        this.point.copy(position);
        this.lean = this.turn = 0;
        body.animator.guard.reset();
        remote.animator.guard.reset();
        body.animator.guard.bound = remote.animator.guard.bound = true;
        this.brake(body.physics);
        player.cameraSystem?.triggerImpactShake?.(0.54, 1, false);
        const env = globalThis.window;
        env?.audioManager?.playSwordClash?.(0.86, this.point);
        env?.combatJuice?.trigger?.('pvp_clash', 0.53, this.point);
        env?.particleIntegration?.fire?.('swordSpark', { verb: 'clash', position: this.point, power: 0.76 });
    }

    brake(physics) {
        physics.velocity.x = physics.velocity.z = 0;
    }

    // A predicted binding contact may arrive a few frames before the host
    // reply. Catch the lunge so the two bodies don't run through each other.
    anticipate() {
        if (this.id) return;
        this.pending = 0.15;
        this.brake(this.weapon.player.body.physics);
    }

    update(dt, input) {
        const weapon = this.weapon, player = weapon.player;
        const physics = player.body.physics, a = player.body.animator;
        const down = player.input?.isAttackDown || player.mobileControls?.holdingSlash;
        const canHold = (!player.combatMode || player.combatMode === 'SWORD') && weapon.sword && !weapon.swordHeld && !weapon.isGuarding &&
            !player.isDead && physics.grounded && !physics.isSliding && !physics.isDashing3D &&
            (player.cameraSystem?.mode === 'THIRD_PERSON' || player.strikeInputMode === 'tap');
        this.held = down && canHold && ((a.tpAttackActive && !a._tpBuffered) || this.id) ? this.held + dt : 0;
        this.intent = this.held >= 0.085 && (this.id || a.tpAttackPhase <= 3) ? PRESS : 0;
        a.pressing = !!this.intent && !this.id;
        if (this.intent) {
            if (input.z < -0.35) this.intent |= YIELD;
            else if (Math.abs(input.x) > 0.45) this.intent |= TURN | (input.x < 0 ? LEFT : 0);
            else if (input.z > 0.35) this.intent |= DRIVE;
            if (player.posture?.instability > 0.58) this.intent |= UNSTEADY;
        }
        if (this.pending > 0) {
            this.pending = Math.max(0, this.pending - dt);
            if (physics.grounded) input.x = input.z = 0;
        }
        if (!this.id) return;
        this.time += dt;
        if (this.time > 3.1 || player.isDead || this.remote.isDead || !weapon.sword) {
            this.reset();
            return;
        }
        player.actionCoordinator?.clearQueue();
        const opponent = this.remote, pos = physics.position, other = opponent.worldPos;
        const dx = other.x - pos.x, dz = other.z - pos.z;
        const length = Math.max(0.001, Math.hypot(dx, dz));
        const theirs = opponent.pressure;
        const drive = ((this.intent & DRIVE) - (theirs & DRIVE)) / DRIVE;
        const ownSide = this.intent & TURN ? (this.intent & LEFT ? 1 : -1) : 0;
        const theirSide = theirs & TURN ? (theirs & LEFT ? 1 : -1) : 0;
        const turn = Math.sign(ownSide - theirSide);
        const blend = 1 - Math.exp(-12 * dt);
        this.lean += (drive - this.lean) * blend;
        this.turn += (turn - this.turn) * blend;
        const strain = 0.032 * Math.sin(this.time * 17) + 0.022 * Math.sin(this.time * 27);
        this.point.lerpVectors(pos, other, 0.5);
        this.point.x += (0.24 * dx * this.lean + 0.32 * dz * this.turn) / length;
        this.point.z += (0.24 * dz * this.lean - 0.32 * dx * this.turn) / length;
        this.point.y += 4.18 + strain - 0.17 * Math.abs(this.turn);
        // At close range, fold the elbow and keep the hands on their
        // own sides of the crossing instead of passing through each other.
        const close = Math.min(1, Math.max(0, (4.8 - length) / 1.4));
        a.guard.close = opponent.animator.guard.close = close;
        a.guard.effort = this.lean + strain;
        opponent.animator.guard.effort = -this.lean + strain;
        input.x = input.z = 0;
        input.sprint = input.crouch = input.jump = false;
    }

    align(hand, root, tip) {
        const u = Math.min(1, this.time / 0.104);
        alignEdge(hand, root, tip, this.point, u * u * (3 - 2 * u));
    }
}

// A committed cut presents the edge on the fighter's own forward axis.
// It never homes in on an opponent or adds reach.
const forward = new THREE.Vector3();
export function presentBlade(hand, root, tip, pos, yaw, weight) {
    forward.set(pos.x + Math.sin(yaw) * 2.38, pos.y + 3.78, pos.z + Math.cos(yaw) * 2.38);
    alignEdge(hand, root, tip, forward, weight);
}

// Solve the intersection of the physical edge with a sphere about the
// grip, then aim that point at the shared contact in hand space.
function alignEdge(hand, root, tip, target, weight) {
    if (!hand || !root || !tip) return;
    root.getWorldPosition(base);
    tip.getWorldPosition(axis);
    hand.worldToLocal(base);
    hand.worldToLocal(axis);
    axis.sub(base);
    const length = axis.length();
    if (length < 0.001) return;
    axis.multiplyScalar(1 / length);
    hand.worldToLocal(goal.copy(target));
    const projection = base.dot(axis);
    const radius = Math.sqrt(Math.max(0, goal.lengthSq() - base.lengthSq() + projection * projection));
    base.addScaledVector(axis, Math.max(0, Math.min(length, radius - projection)));
    if (base.lengthSq() < 0.001 || goal.lengthSq() < 0.001) return;
    correction.setFromUnitVectors(base.normalize(), goal.normalize());
    if (weight < 1) correction.slerp(IDENTITY, 1 - weight);
    hand.quaternion.multiply(correction);
    hand.updateMatrixWorld(true);
}

const IDENTITY = new THREE.Quaternion();
