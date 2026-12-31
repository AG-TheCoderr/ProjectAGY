import { bladeGap, STEP_HEIGHT, ROLL_DISTANCE } from '../../../network/CombatValidator.js';

// The boot pushes against the ground, then the other foot brakes.
// Distances are in rig units (a standing fighter is about five units tall).
export const STEP_TIME = 0.365;
export const ROLL_TIME = 0.535;
const PUSH = 0.210, ROLL_PUSH = 0.360;
const CHAIN_START = 0.145, CHAIN_END = 0.225;
const BACK_STEP = 4.5;
const SIDE_EXIT = .68, BACK_EXIT = Math.sqrt(1 - SIDE_EXIT * SIDE_EXIT);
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

// The roll inherits the exact incoming velocity. Its contribution to
// displacement returns to zero at the catch, so chaining at a faster
// point of the step cannot grant a second burst of travel.
function handoff(t) {
    return t * (1 - t) * (1 - t);
}

export class DuelStep {
    constructor() {
        this.age = this.cooldown = this.counter = 0;
        this.start = { x: 0, y: 0, z: 0 };
        this.intent = { right: 0, forward: 0 };
        this.buffer = this.bend = 0;
        this.sampled = false;
        this.perfect = false;
        this.side = 1;
        this.right = this.forward = this.dx = this.dz = 0;
        this.carryX = this.carryZ = this.distance = 0;
        this.rolling = this.active = this.pending = this.extend = false;
        this.vx = this.vz = this.lock = 0;
    }

    request(controller, buffer = .14) {
        if (this.active && (this.rolling || this.age <= CHAIN_END)) {
            // An early second tap commits at push-off, never on the spot.
            if (!this.rolling) this.extend = true;
            return;
        }
        if (this.pending) {
            this.extend = true;
            return;
        }
        buffer = Math.min(.14, buffer);
        if (this.cooldown > buffer) return;
        // The last few milliseconds of a step's recovery can overlap
        // this buffer. The pose can finish without owning the next tap.
        this.active = false;
        this.pending = true;
        this.buffer = buffer;
        controller?.sampleMoveAxes?.(this.intent);
    }

    clearRequest() {
        this.sampled = this.pending = this.extend = false;
        this.intent.right = this.intent.forward = this.buffer = 0;
    }

    cancel(p, reset = false) {
        this.clearRequest();
        this.active = this.rolling = false;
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

    // Sample only what the opponent has shown at push-off. Once the feet
    // leave, a changed aim or a new strike cannot steer the fighter again.
    readRetreat(p, cos, sin) {
        const other = (p.networkManager || globalThis.window?.networkManager)?.remotePlayer;
        if (!other?.worldPos || other.isDead || other.bind || other.isGuarding ||
            (other.lastPacketTimestamp != null && performance.now() - other.lastPacketTimestamp > 300)) return;
        const phys = p.body.physics, pos = phys.position;
        const x = pos.x - other.worldPos.x, z = pos.z - other.worldPos.z;
        const gap = Math.hypot(x, z);
        // Only assist threats in front of the player. A retreat must never
        // become an involuntary turn toward a fighter behind the camera.
        if (gap < .1 || Math.abs(pos.y - other.worldPos.y) > 5 || sin * x + cos * z < .45 * gap) return;
        const a = other.animator, fists = a?.unarmed;
        const scythe = other.scytheRig;
        const move = other.bowMove || (other.scythe && scythe?.move) || fists?.move;
        const bow = other.hasBow && other.bowHeld && other.bowDirection;
        const sword = other.hasSword && (other.isSwinging || a?.tpIsCutting ||
            (a?.tpAttackActive && a.tpAttackPhase === 1));
        if (!sword && !move && !bow) return;
        let lead = .08;
        if (move) {
            const age = other.bowMove ? other.bashAge : other.scythe ? scythe.age : fists.poseAge;
            const toHit = move.contact - age;
            if (!Number.isFinite(toHit) || toHit < -70 || toHit > 450) return;
            lead = clamp(toHit / 1000, 0, .105);
        }
        let ax = bow ? bow.x : Math.sin(other.currentYaw);
        let az = bow ? bow.z : Math.cos(other.currentYaw);
        const length = Math.hypot(ax, az);
        if (!(length > .2)) return;
        ax /= length;
        az /= length;
        const ahead = x * ax + z * az;
        if (ahead <= 0) return;
        if (bow) {
            const height = other.worldPos.y + 4 + (bow.y || 0) * ahead / length - pos.y;
            if (height < -1 || height > 6) return;
        }
        const v = other.velocity;
        const advance = clamp(((v?.x || 0) * ax + (v?.z || 0) * az) * lead, 0, 2.6);
        const reach = bow ? 28 : move ? move.reach + 2.1 : 8;
        if (gap > reach + advance) return;
        const crossing = clamp(((v?.x || 0) * az - (v?.z || 0) * ax) * lead, -.8, .8);
        const offset = x * az - z * ax - crossing;
        if (Math.abs(offset) > (bow ? 1.6 : 2.25)) return;
        const drift = phys.velocity.x * az - phys.velocity.z * ax;
        // Continue toward the nearer edge of the attack. On centre,
        // carry an existing sidestep or push from the planted boot.
        const bias = Math.abs(offset) > .18 ? offset : Math.abs(drift) > 1.2 ? drift :
            (p.body.animator._footIkStanceSide || 1);
        let side = bias < 0 ? -1 : 1;
        for (let i = 0; i < 2; i++, side = -side) {
            const dx = ax * BACK_EXIT + az * SIDE_EXIT * side;
            const dz = az * BACK_EXIT - ax * SIDE_EXIT * side;
            const back = dx * sin + dz * cos;
            if (back < .38 || (i && Math.abs(offset) > .65)) continue;
            const bend = .54 * side;
            if (phys.groundSensor && !phys.groundSensor.hasRetreatLane(phys, dx, dz, BACK_STEP, bend)) continue;
            this.dx = dx;
            this.dz = dz;
            this.right = dx * cos - dz * sin;
            this.forward = -back;
            this.bend = bend;
            return;
        }
    }

    begin(p, yaw, roll) {
        const body = p.body, phys = body.physics, a = body.animator;
        const instability = p.posture?.enabled ? p.posture.instability || 0 : 0;
        if (!roll) {
            this.perfect = false;
            this.counter = 0;
            this.start.x = phys.position.x;
            this.start.y = phys.position.y;
            this.start.z = phys.position.z;
            globalThis.window?.gameEngine?.combatEffects?.startStep();
            const mag = Math.hypot(this.intent.right, this.intent.forward);
            this.right = mag > 0.16 ? this.intent.right / mag : 0;
            this.forward = mag > 0.16 ? this.intent.forward / mag : -1;
            const c = Math.cos(yaw), s = Math.sin(yaw);
            this.dx = this.right * c - this.forward * s;
            this.dz = -this.right * s - this.forward * c;
            this.bend = 0;
            if (this.forward < 0 && Math.abs(this.right) < .12) this.readRetreat(p, c, s);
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
            this.carryX = phys.velocity.x;
            this.carryZ = phys.velocity.z;
            this.bend = 0;
        }
        this.age = 0;
        this.active = true;
        this.rolling = roll;
        const chain = this.extend && !roll;
        this.clearRequest();
        this.extend = chain;
        this.lock = roll ? 0.400 : 0.195;
        this.cooldown = (roll ? 0.82 : 0.49) + instability * 0.16;
        const along = this.carryX * this.dx + this.carryZ * this.dz;
        const drive = clamp(1 - 0.22 * instability + along * 0.008, 0.72, 1.07);
        const step = this.bend ? BACK_STEP : 3.65 + this.forward * (this.forward < 0 ? -.85 : .35);
        this.distance = (roll ? ROLL_DISTANCE : step) * drive;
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
        globalThis.window?.gameEngine?.combatEffects?.perfectStep();
        p.cameraSystem?.onBladePass?.(this.side);
    }

    prepare(p, input, yaw, dt) {
        input.dodge = null;
        const h = clamp(dt, 0, 0.05);
        this.cooldown = Math.max(0, this.cooldown - h);
        this.counter = Math.max(0, this.counter - h);
        if (!this.pending && !this.active) return;
        const body = p.body, phys = body.physics, a = body.animator;
        const sword = p.slashAbility;
        if ((input.jump && !phys.jumpHeld) || phys.isGroundGripping || phys.isDashing3D ||
            p.isDead || p.externalControl || p.input?.isDuelOverlayOpen || p.input?.isWeaponWheelOpen ||
            p.actionCoordinator.isHardLocked() || p.teleportAbility?.isTeleporting ||
            p.launchAbility?.isCharging || p.launchAbility?.isSpringPausing || sword?.bind?.id ||
            (!phys.grounded && (this.active || phys.velocity.y > 0)) ||
            (this.active && (phys.isSliding || p.posture?.stumbleLockTimer > 0 ||
                sword?._clashRecoilTimer > .04 || !isEvading(a.actionPoseType)))) {
            this.cancel(p);
            return;
        }
        if (this.pending) {
            // Prefer the axes at press time. Also accept a direction that
            // arrived in the same tick as Q, before physics sampled it.
            if (!this.sampled) {
                if (Math.hypot(this.intent.right, this.intent.forward) <= .16) {
                    this.intent.right = input.x;
                    this.intent.forward = input.z;
                }
                this.sampled = true;
            }
            const fists = p.weapons?.unarmed;
            const committed = fists?.isAttacking && (!fists.move || fists.blocked || fists.age < fists.move.link);
            const bow = p.weapons?.bow;
            const scythe = p.weapons?.scythe;
            const scytheBusy = scythe?.move && !scythe.airborneBlade && (scythe.blocked || scythe.age < scythe.move.link);
            const bowBusy = bow?.move && (bow.blocked || bow.bashAge < bow.move.link);
            if (!phys.grounded || phys.isSliding || p.posture?.stumbleLockTimer > 0 || sword?._clashRecoilTimer > .04 ||
                this.cooldown > 0 || p.actionCoordinator._handoffTime > 0 || (a.tpAttackActive && a.tpAttackPhase <= 2) ||
                sword?.swordHeld || sword?._strokeActive || sword?._procActive || sword?.macroPlayer?.isPlaying ||
                committed || fists?.lock > 0 || scytheBusy || bowBusy || a.landImpactPose > 0.72) {
                this.buffer -= h;
                if (this.buffer <= 0) this.clearRequest();
                return;
            }
            this.begin(p, yaw, false);
        }
        const attacking = p.weapons?.activeWeapon?.isAttacking && !p.weapons?.scythe?.airborneBlade;
        if (this.extend && this.age >= CHAIN_START) {
            this.extend = false;
            // Don't tumble in place into a wall or cancel a fresh counter.
            if (!a.tpAttackActive && !attacking &&
                Math.hypot(phys.position.x - this.start.x, phys.position.z - this.start.z) >= 0.48) {
                this.counter = 0;
                this.begin(p, yaw, true);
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
        const u0 = t / end, u1 = Math.min(1, this.age / end);
        const start = this.rolling ? u0 * u0 * (3 - 2 * u0) : travel(u0);
        const finish = this.rolling ? u1 * u1 * (3 - 2 * u1) : travel(u1);
        const speed = (finish - start) * this.distance / h;
        const carry = this.rolling ? (handoff(u1) - handoff(u0)) * end / h :
            Math.max(0, 1 - (t + 0.5 * h) / 0.119);
        // Offset perpendicular to the retreat by 4*bend*s*(1-s).
        // The maximum slip happens early, then the rear foot catches up.
        const slip = 4 * this.bend * (finish - start) * (1 - finish - start) / h;
        this.vx = this.dx * speed + this.dz * slip + this.carryX * carry;
        this.vz = this.dz * speed - this.dx * slip + this.carryZ * carry;
        input.dodge = this;
        input.sprint = input.crouch = false;
    }
}
