import { bladeGap, STEP_HEIGHT } from '../../../network/CombatValidator.js';

// The boot pushes against the ground, then the other foot brakes.
// Distances are in rig units (a standing fighter is about five units tall).
export const STEP_TIME = 0.365;
export const ROLL_TIME = 0.535;
const PUSH = 0.210, ROLL_PUSH = 0.360;
const CHAIN_START = 0.145;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
export function isEvading(type) {
    return type === 'sidestep' || type === 'dodge_roll';
}

// Integrated speed, so the same step lands at the same point at 20 and 144 Hz.
// Start moving on the first tick, reach peak speed early and ease onto the boot.
function travel(u) {
    const t = Math.min(1, u);
    // Cubic with unit area under the velocity curve and zero exit speed.
    return t * (0.64 + t * (1.72 - 1.36 * t));
}

export class DuelStep {
    constructor() {
        this.age = this.cooldown = this.counter = 0;
        this.start = { x: 0, y: 0, z: 0 };
        this.perfect = false;
        this.side = 1;
        this.right = this.forward = this.dx = this.dz = 0;
        this.carryX = this.carryZ = this.distance = 0;
        this.rolling = this.active = this.pending = this.extend = false;
        this.vx = this.vz = this.lock = 0;
    }

    request() {
        if (this.active) {
            if (!this.rolling && this.age >= 0.052 && this.age <= PUSH) this.extend = true;
        } else if (this.cooldown <= 0) this.pending = true;
    }

    cancel(p, reset = false) {
        this.pending = this.active = this.extend = this.rolling = false;
        this.counter = this.lock = 0;
        this.perfect = false;
        if (reset) this.age = this.cooldown = 0;
        const a = p?.body?.animator;
        if (reset && a) a._rollAngle = 0;
        if (isEvading(a?.actionPoseType)) {
            a._clearActionPose();
            a.requestInertialize(0.11);
        }
    }

    begin(p, input, yaw, roll) {
        const body = p.body, phys = body.physics, a = body.animator;
        const instability = p.posture?.enabled ? p.posture.instability || 0 : 0;
        if (!roll) {
            this.perfect = false;
            this.counter = 0;
            this.start.x = phys.position.x;
            this.start.y = phys.position.y;
            this.start.z = phys.position.z;
            const mag = Math.hypot(input.x, input.z);
            this.right = mag > 0.16 ? input.x / mag : 0;
            this.forward = mag > 0.16 ? input.z / mag : -1;
            const c = Math.cos(yaw), s = Math.sin(yaw);
            this.dx = this.right * c - this.forward * s;
            this.dz = -this.right * s - this.forward * c;
            const v = phys.velocity;
            const keep = Math.min(0.68, 13 / Math.max(1, Math.hypot(v.x, v.z)));
            this.carryX = v.x * keep;
            this.carryZ = v.z * keep;
            if (a.tpAttackActive) body.cancel3PAttack();
            if (p.weapons?.bow?.isEquipped) p.weapons.bow.cancel();
            if (p.weapons?.scythe?.isEquipped && !p.weapons.scythe.airborneBlade) p.weapons.scythe.cancel();
            const fists = p.weapons?.unarmed;
            if (fists?.isEquipped) {
                const guard = fists.guardHeld;
                fists.cancel();
                fists.guardHeld = guard;
            }
            p.actionCoordinator.clearQueuedAttack();
        } else {
            this.carryX = phys.velocity.x * 0.75;
            this.carryZ = phys.velocity.z * 0.75;
        }
        this.age = 0;
        this.active = true;
        this.rolling = roll;
        this.extend = false;
        this.lock = roll ? 0.400 : 0.195;
        this.cooldown = (roll ? 0.82 : 0.49) + instability * 0.16;
        const along = this.carryX * this.dx + this.carryZ * this.dz;
        const drive = clamp(1 - 0.22 * instability + along * 0.008, 0.72, 1.07);
        this.distance = (roll ? 5.5 : 3.65 + 0.35 * this.forward) * drive;
        const side = Math.abs(this.right) > 0.18 ? this.right : (a._footIkStanceSide || 1);
        this.side = side < 0 ? -1 : 1;
        a.triggerActionPose(roll ? 'dodge_roll' : 'sidestep', drive, side, this.forward, this.right);
        phys.alignToAim(roll ? ROLL_TIME : STEP_TIME);
        p.posture?.pushBalance?.(this.right * 0.16, this.forward * 0.135, 'DODGE');
    }

    // Local timing reward only. The opponent must cut through the old
    // position while the new one is actually clear. No HP or hit override.
    checkPass(p) {
        if (!this.active || this.rolling || this.perfect || this.age < 0.060 || this.age > 0.235) return;
        const other = (p.networkManager || globalThis.window?.networkManager)?.remotePlayer;
        if (!other?.hasSword || other.isDead || !other.bladeBase || !other.bladeTip ||
            !(other.animator?.tpIsCutting || other.isSwinging)) return;
        const pos = p.body.physics.position;
        if (Math.hypot(pos.x - this.start.x, pos.z - this.start.z) < 1.22 ||
            bladeGap(other.bladeBase, other.bladeTip, this.start) > 1.10 ||
            bladeGap(other.bladeBase, other.bladeTip, pos, STEP_HEIGHT) < 1.56) return;
        this.perfect = true;
        this.lock = Math.min(this.lock, 0.045);
        this.counter = 0.39;
        p.cameraSystem?.onBladePass?.(this.side);
    }

    prepare(p, input, yaw, dt) {
        input.dodge = null;
        const h = clamp(dt, 0, 0.05);
        this.cooldown = Math.max(0, this.cooldown - h);
        this.counter = Math.max(0, this.counter - h);
        const requested = this.pending;
        this.pending = false;
        if (!requested && !this.active) return;
        const body = p.body, phys = body.physics, a = body.animator;
        const sword = p.slashAbility;
        if ((input.jump && !phys.jumpHeld) || !phys.grounded || phys.isSliding || phys.isGroundGripping || phys.isDashing3D ||
            p.isDead || p.externalControl || p.input?.isDuelOverlayOpen || p.input?.isWeaponWheelOpen ||
            p.actionCoordinator.isHardLocked() || p.teleportAbility?.isTeleporting ||
            p.launchAbility?.isCharging || p.launchAbility?.isSpringPausing || p.posture?.stumbleLockTimer > 0 ||
            sword?.bind?.id || sword?._clashRecoilTimer > 0.04 ||
            (this.active && !isEvading(a.actionPoseType))) {
            this.cancel(p);
            return;
        }
        if (requested) {
            const fists = p.weapons?.unarmed;
            const committed = fists?.isAttacking && (!fists.move || fists.blocked || fists.age < fists.move.link);
            const bow = p.weapons?.bow;
            const scythe = p.weapons?.scythe;
            if (scythe?.move && !scythe.airborneBlade && (scythe.blocked || scythe.age < scythe.move.link)) return;
            const bowBusy = bow?.move && (bow.blocked || bow.bashAge < bow.move.link);
            if (this.cooldown > 0 || (a.tpAttackActive && a.tpAttackPhase <= 2) ||
                sword?.swordHeld || sword?._strokeActive || sword?._procActive || sword?.macroPlayer?.isPlaying ||
                committed || fists?.lock > 0 ||
                bowBusy || a.landImpactPose > 0.72) return;
            this.begin(p, input, yaw, false);
        }
        const attacking = p.weapons?.activeWeapon?.isAttacking && !p.weapons?.scythe?.airborneBlade;
        if (this.extend && this.age >= CHAIN_START) {
            this.extend = false;
            // Don't tumble in place into a wall or cancel a fresh counter.
            if (!a.tpAttackActive && !attacking &&
                Math.hypot(phys.position.x - this.start.x, phys.position.z - this.start.z) >= 0.48) {
                this.counter = 0;
                this.begin(p, input, yaw, true);
            }
        }
        const t = this.age;
        this.age += h;
        this.lock = Math.max(0, this.lock - h);
        const duration = this.rolling ? ROLL_TIME : STEP_TIME;
        if (this.age >= duration || (this.lock <= 0 && (a.tpAttackActive || attacking))) {
            this.active = this.extend = this.rolling = false;
            if (this.age < duration && isEvading(a.actionPoseType)) {
                a._clearActionPose();
                a.requestInertialize(0.095);
            }
        }
        const end = this.rolling ? ROLL_PUSH : PUSH;
        if (t >= end || !this.active || h <= 0) return;
        const speed = (travel(this.age / end) - travel(t / end)) * this.distance / h;
        const carry = Math.max(0, 1 - (t + 0.5 * h) / 0.119);
        this.vx = this.dx * speed + this.carryX * carry;
        this.vz = this.dz * speed + this.carryZ * carry;
        input.dodge = this;
        input.sprint = input.crouch = false;
    }
}
