import * as THREE from 'three';
import { arrowDamage as drawDamage } from '../../network/Archery.js';
import { Disposer, Disposable } from '../../engine/memory/Disposer.js';
import { createGolem } from './GolemVisual.js';
import { WindBlade } from './effects/WindBlade.js';

// Module-scoped scratch vectors to eliminate garbage collection across all mobs
const _vToPlayer = new THREE.Vector3();
const _vPerp = new THREE.Vector3();
const _vSep = new THREE.Vector3();
const _vSteer = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _vAway = new THREE.Vector3();
const _vTangent = new THREE.Vector3();
const _vFace = new THREE.Vector3();
const _vShove = new THREE.Vector3();
const _vKnockback = new THREE.Vector3();
const _vOrigin = new THREE.Vector3();
const _vAim = new THREE.Vector3();
const _vHold = new THREE.Vector3();
const _vPlayerPos = new THREE.Vector3();
const _vCarryLerp = new THREE.Vector3();
const _vZero = new THREE.Vector3(0, 0, 0);

function getPlayerTargetPos(p, out = _vPlayerPos) {
    if (p && p.body && p.body.physics && p.body.physics.position) {
        const bp = p.body.physics.position;
        return out.set(bp.x, bp.y + (p.eyeLevelOffset || 4.704), bp.z);
    }
    return out.copy(p.camera.position);
}

function getPlayerFeetY(p) {
    if (p && p.body && p.body.physics && p.body.physics.position) {
        return p.body.physics.position.y;
    }
    return p.camera.position.y - (p.eyeLevelOffset || 1.7);
}

// How much of the true intercept lead the wind blade uses (1 = perfect aim, lower = dodgeable by changing direction)
const WIND_LEAD = 0.6;

// AI states
const STATE = {
    IDLE: 'idle',
    CHASE: 'chase',
    STRAFE: 'strafe',
    ATTACK: 'attack',
    DODGE: 'dodge',
    RETREAT: 'retreat',
    STAGGER: 'stagger',
    FLEE: 'flee',
    CAST: 'cast',   // wind blade throw
    GRAB: 'grab',   // grab -> carry up -> drop
    DEAD: 'dead'
};

function playerGrounded(p) {
    if (p && p.body && p.body.physics) return !!p.body.physics.grounded;
    if (typeof p.onGround === 'boolean') return p.onGround;
    if (typeof p.isGrounded === 'boolean') return p.isGrounded;
    if (typeof p.canJump === 'boolean') return p.canJump;
    return !!p.velocity && Math.abs(p.velocity.y) < 0.005;
}

export class BasicMob {
    constructor(scene, physicsObjects, spawnPos, opts = {}) {
        Disposable.track(this);
        this.scene = scene;
        this.physicsObjects = physicsObjects;
        this._disposed = false;

        // Visual Mesh (Golem)
        this.golem = createGolem();
        this.mesh = this.golem.object3D;
        this.mesh.position.copy(spawnPos);

        // Physics Properties
        this.mesh.velocity = new THREE.Vector3();
        this.mesh.angularVelocity = new THREE.Vector3();
        this.mesh.physicsOffsetY = this.golem.height() * 0.5;

        this.scene.add(this.mesh);
        this.physicsObjects.push(this.mesh);

        // Game Properties
        this.isHit = false;
        this._staggerTimer = 0;
        this.delta = 0.016;
        this.timeScale = 1.0;
        this.health = 100;
        this.maxHealth = 100;
        this.speed = 0.075;
        this.isDead = false;
        this.isCulled = false;

        this.collisionRadius = 1.2;
        this.hitboxRadius = 1.2;
        this.hitboxHeight = this.golem.height();

        // ---- Brain ----
        this.state = STATE.IDLE;
        this._stateTimer = 0;
        this.attackRange = opts.attackRange ?? 3.2;
        this.strafeRange = opts.strafeRange ?? 5.5;
        this.aggroRange = opts.aggroRange ?? 22;
        this.attackCooldown = opts.attackCooldown ?? 1100;
        this.attackDamage = opts.attackDamage ?? 10;
        this.fleeHealthPct = opts.fleeHealthPct ?? 0.2;
        this.strafeDir = Math.random() < 0.5 ? 1 : -1;
        this._lastAttackTime = -Infinity;
        this._attackLanded = false;
        // Windup is randomized per-swing (see _rollWindup) so players can't learn one fixed timing
        this.attackWindup = opts.attackWindup ?? 350;
        this._currentWindup = this.attackWindup;
        this._reactionDelay = 100 + Math.random() * 250;
        this._lastPlayerPos = null;
        this._playerVel = new THREE.Vector3();
        this.onAttack = opts.onAttack || null;

        // --- Survival behaviors (the actual "hard to kill" logic) ---
        this._dodgeCooldownUntil = 0;
        this._dodgeUntil = 0;
        this._dodgeDir = new THREE.Vector3();
        this._retreatUntil = 0;
        this._lastHitTakenAt = -Infinity;
        this._lastPlayerDistForLunge = null;
        this._closingSpeedThreshold = opts.closingSpeedThreshold ?? 2.7; // reads as "incoming swing"
        this._player = null;
        this.worldPos = new THREE.Vector3();
        // Melee bearings and height checks use the same ground reference
        // as a PvP fighter. The floating mesh keeps its physics offset.
        this.feetPosition = this.mesh.position.clone();
        this.feetPosition.y -= this.mesh.physicsOffsetY;
        this._deathTimer = null;

        // ---- Special attack: wind blade (ranged) ----
        this.windBladeMinRange = opts.windBladeMinRange ?? this.strafeRange + 1;
        this.windBladeMaxRange = opts.windBladeMaxRange ?? 18;
        this.windBladeCooldown = opts.windBladeCooldown ?? 4200;
        this.windBladeChance = opts.windBladeChance ?? 0.6;
        this.windBladeDamage = opts.windBladeDamage ?? 12;
        this.windBladeSpeed = opts.windBladeSpeed ?? (window.mobParams ? window.mobParams.windBladeSpeed : 100);
        this.windBladeAcceleration = opts.windBladeAcceleration ?? (window.mobParams ? window.mobParams.windBladeAcceleration : -30);
        this._windReadyAt = performance.now() + 1500; // no cast right on spawn
        this._castTracking = false;
        this._blades = [];

        // ---- Special attack: grab -> lift -> drop ----
        this.grabRange = opts.grabRange ?? 4.6;             // distance at which it may START a grab
        this.grabLatchRange = opts.grabLatchRange ?? 3.8;   // player must still be within this when the reach ends
        this.grabCooldown = opts.grabCooldown ?? 9000;
        this.grabChance = opts.grabChance ?? 0.3;           // per decision tick while in range + off cooldown
        this.grabLiftHeight = opts.grabLiftHeight ?? 7;
        this.grabGripDamage = opts.grabGripDamage ?? 6;
        this.grabDropDamage = opts.grabDropDamage ?? 24;    // full fall damage (scaled by actual fall height)
        this.grabHoldForward = 1.4;                         // player is held this far in front of the golem
        this.grabHoldY = this.golem.height() * 0.4;         // ...and this far above its lift offset
        this.onGrabImpact = opts.onGrabImpact || null;      // (pos) => shake/dust when the golem slams down
        this._grabReadyAt = performance.now() + 3000;
        this._grabPhase = 0;                                // 0 none, 1 reach, 2 carrying, 3 released / whiffed
        this._grabBlend = 0;
        this._grabStart = new THREE.Vector3();
        this._carriedPlayer = null;
        this._dropPlayer = null;                            // watching a released player for landing damage
        this._dropT = 0;
        this._dropFromY = 0;

        // Register entity for Slash.js hit detection (deduplicated)
        if (!window.entities) window.entities = [];
        if (window.entities.indexOf(this) === -1) {
            window.entities.push(this);
        }
    }

    setCulled(isCulled) {
        this.isCulled = isCulled;
        if (this.mesh) this.mesh.visible = !isCulled;
    }

    // --- helpers ---------------------------------------------------------

    _facePoint(point) {
        const dx = point.x - this.mesh.position.x;
        const dz = point.z - this.mesh.position.z;
        this.mesh.rotation.y = Math.atan2(dx, dz);
    }

    _trackPlayerVelocity(playerPos, delta) {
        if (this._lastPlayerPos && delta > 0) {
            this._playerVel.subVectors(playerPos, this._lastPlayerPos).divideScalar(delta);
        }
        if (!this._lastPlayerPos) this._lastPlayerPos = playerPos.clone();
        else this._lastPlayerPos.copy(playerPos);
    }

    _predictedTarget(playerPos) {
        const leadTime = 220;
        return _vTarget.set(
            playerPos.x + this._playerVel.x * (leadTime / 1000),
            playerPos.y,
            playerPos.z + this._playerVel.z * (leadTime / 1000)
        );
    }

    _separation() {
        _vSep.set(0, 0, 0);
        if (!window.entities) return _vSep;
        for (const other of window.entities) {
            if (other === this || !other.mesh || other.isDead || other._markedForEntityRemoval) continue;
            const dx = this.mesh.position.x - other.mesh.position.x;
            const dz = this.mesh.position.z - other.mesh.position.z;
            const distSq = dx * dx + dz * dz;
            const minDist = this.collisionRadius + (other.collisionRadius || 1.5);
            if (distSq > 0 && distSq < minDist * minDist) {
                const dist = Math.sqrt(distSq);
                _vSep.x += (dx / dist) * (1 - dist / minDist);
                _vSep.z += (dz / dist) * (1 - dist / minDist);
            }
        }
        return _vSep;
    }

    _applySteer(dir, accel) {
        const sep = this._separation();
        _vSteer.copy(dir);
        _vSteer.x += sep.x * 0.6;
        _vSteer.z += sep.z * 0.6;
        if (_vSteer.lengthSq() > 0.0001) _vSteer.normalize();
        this.mesh.velocity.x += _vSteer.x * (accel * this.timeScale);
        this.mesh.velocity.z += _vSteer.z * (accel * this.timeScale);
    }

    // Detects an "incoming attack" without needing engine hooks: if the player is closing
    // distance fast while already near attack range, that reads as a lunge/swing starting.
    // If your player object exposes a real flag (player.isAttacking), that's used instead.
    _sensesIncomingAttack(distToPlayer) {
        const slash = this._player?.slashAbility;
        const anim = this._player?.body?.animator;
        if (slash && (slash._strokeActive || slash._procIsCutting || slash.swordHeld || (anim && anim.tpIsCutting))) {
            return distToPlayer < this.attackRange * 1.6;
        }

        if (this._lastPlayerDistForLunge == null) {
            this._lastPlayerDistForLunge = distToPlayer;
            return false;
        }
        const safeDelta = Math.max(1e-4, this.delta || 0.016);
        const closingSpeed = (this._lastPlayerDistForLunge - distToPlayer) / safeDelta;
        this._lastPlayerDistForLunge = distToPlayer;
        return distToPlayer < this.attackRange * 1.6 && closingSpeed > this._closingSpeedThreshold;
    }

    // Random per-swing windup so timing can't be learned/blocked on reflex alone
    _rollWindup() {
        return this.attackWindup * (0.75 + Math.random() * 0.5);
    }

    _startDodge(dir, duration = 260) {
        this._dodgeDir.copy(dir).setY(0);
        if (this._dodgeDir.lengthSq() > 0.0001) this._dodgeDir.normalize();
        this.state = STATE.DODGE;
        this._dodgeUntil = performance.now() + duration;
        this._dodgeCooldownUntil = performance.now() + 500 + Math.random() * 400;
    }

    // --- main brain --------------------------------------------------------

    update(player, delta = 0.016) {
        if (this.mesh) {
            this.worldPos.copy(this.mesh.position);
            this.feetPosition.copy(this.worldPos);
            this.feetPosition.y -= this.mesh.physicsOffsetY;
        }
        this.timeScale = delta * 60;
        this.delta = delta;
        const dtMs = delta * 1000;
        // Blades in flight + landing-damage watch must keep ticking while dead / culled
        if (player && player.camera && (this._blades.length || this._dropPlayer)) this._tickAttackFx(player, delta);
        if (this.isDead) {
            if (this.golem) this.golem.update(delta);
            return;
        }

        if (!player || !player.camera) return;

        this._player = player;

        // Never freeze mid-cast/grab because the frustum culler hid us — a carried player would hang in the air
        if (this.isCulled && this.state !== STATE.GRAB && this.state !== STATE.CAST) {
            this._stateTimer -= dtMs;
            if (this._staggerTimer > 0) this._staggerTimer -= delta;
            return;
        }

        if (this.golem) {
            this.golem.update(delta);
            this.golem.setMoving(this.state === STATE.CHASE);
        }

        const playerPos = getPlayerTargetPos(player, _vPlayerPos);
        this._trackPlayerVelocity(playerPos, delta);

        const toPlayer = _vToPlayer.subVectors(playerPos, this.mesh.position).setY(0);
        const distToPlayer = toPlayer.length();

        this._stateTimer -= dtMs;
        const now = performance.now();

        // Tick down stagger timer with delta
        if (this._staggerTimer > 0) {
            this._staggerTimer -= delta;
            if (this._staggerTimer <= 0) {
                this._staggerTimer = 0;
                this.isHit = false;
            }
        }

        // Global interrupt: got hit -> immediate stagger
        if (this._staggerTimer > 0 && this.state !== STATE.STAGGER) {
            this.state = STATE.STAGGER;
        }

        // Highest-priority reflex: dodge an incoming swing, off cooldown
        const committed = this.state === STATE.CAST || this.state === STATE.GRAB; // no reflex-dodging out of a special
        if (this.state !== STATE.STAGGER && this.state !== STATE.DODGE && !committed &&
            now > this._dodgeCooldownUntil && distToPlayer < this.strafeRange &&
            this._sensesIncomingAttack(distToPlayer)) {
            _vPerp.set(-toPlayer.z, 0, toPlayer.x).multiplyScalar(this.strafeDir);
            this._startDodge(_vPerp);
        }

        if (this.state !== STATE.STAGGER && this.state !== STATE.DODGE && !committed && this._stateTimer <= 0) {
            this._chooseState(distToPlayer);
            this._stateTimer = 250 + Math.random() * 300;
        }

        switch (this.state) {
            case STATE.CHASE:
                this._doChase(playerPos);
                break;
            case STATE.STRAFE:
                this._doStrafe(playerPos);
                break;
            case STATE.ATTACK:
                this._doAttack(player, playerPos, distToPlayer);
                break;
            case STATE.DODGE:
                this._doDodge();
                break;
            case STATE.RETREAT:
                this._doRetreat(playerPos);
                break;
            case STATE.FLEE:
                this._doFlee(playerPos);
                break;
            case STATE.CAST:
                this._doCast(playerPos);
                break;
            case STATE.GRAB:
                this._doGrab(playerPos, distToPlayer);
                break;
            case STATE.STAGGER:
                // When stagger clears, immediately bail with evasive dodge
                if (this._staggerTimer <= 0) {
                    _vAway.subVectors(this.mesh.position, playerPos).setY(0);
                    if (_vAway.lengthSq() > 0.001) {
                        this._startDodge(_vAway, 200);
                    } else {
                        this.state = STATE.STRAFE;
                    }
                }
                break;
            case STATE.IDLE:
            default:
                if (distToPlayer <= this.aggroRange) this.state = STATE.CHASE;
                break;
        }
    }

    _chooseState(distToPlayer) {
        if (distToPlayer > this.aggroRange) {
            this.state = STATE.IDLE;
            return;
        }
        if (this.health / this.maxHealth <= this.fleeHealthPct && Math.random() < 0.5) {
            this.state = STATE.FLEE;
            return;
        }
        const now = performance.now();
        // Grab: close range, off cooldown, player alive, and nobody else is already carrying the player
        if (distToPlayer <= this.grabRange && now > this._grabReadyAt &&
            !(this._player && (this._player.externalControl || this._player.isDead)) && Math.random() < this.grabChance) {
            if (this._beginGrab()) return;
        }
        if (distToPlayer <= this.attackRange) {
            const canAttack = performance.now() - this._lastAttackTime > this.attackCooldown;
            // Feint: sometimes bail from melee range instead of attacking, baiting a whiff
            if (canAttack && Math.random() < 0.22) {
                this.state = STATE.RETREAT;
                this._retreatUntil = performance.now() + 280;
            } else {
                this.state = canAttack ? STATE.ATTACK : STATE.STRAFE;
            }
        } else if (distToPlayer <= this.strafeRange) {
            this.state = Math.random() < 0.35 ? STATE.CHASE : STATE.STRAFE;
        } else {
            // Mid/long range: throw a wind blade instead of just walking up
            if (now > this._windReadyAt && distToPlayer >= this.windBladeMinRange &&
                distToPlayer <= this.windBladeMaxRange && Math.random() < this.windBladeChance) {
                if (this._beginCast()) return;
            }
            this.state = STATE.CHASE;
        }
    }

    _doChase(playerPos) {
        const target = this._predictedTarget(playerPos);
        _vAway.subVectors(target, this.mesh.position).setY(0);
        if (_vAway.lengthSq() > 0.0001) {
            this._applySteer(_vAway, this.speed);
            this._facePoint(target);
        }
    }

    _doStrafe(playerPos) {
        _vToPlayer.subVectors(playerPos, this.mesh.position).setY(0).normalize();
        _vTangent.set(-_vToPlayer.z, 0, _vToPlayer.x).multiplyScalar(this.strafeDir);
        _vAway.set(0, 0, 0).addScaledVector(_vTangent, 0.85).addScaledVector(_vToPlayer, 0.25);

        this._applySteer(_vAway, this.speed * 0.9);
        this._facePoint(playerPos);

        if (Math.random() < 0.01 * this.timeScale) this.strafeDir *= -1;
    }

    _doDodge() {
        this._applySteer(this._dodgeDir, this.speed * 2.4);
        if (performance.now() > this._dodgeUntil) {
            this.state = STATE.STRAFE;
            this._stateTimer = 0;
        }
    }

    _doRetreat(playerPos) {
        _vAway.subVectors(this.mesh.position, playerPos).setY(0);
        this._applySteer(_vAway, this.speed * 1.1);
        this._facePoint(playerPos); // keep eyes on target while backing off
        if (performance.now() > this._retreatUntil) {
            this.state = STATE.STRAFE;
            this._stateTimer = 0;
        }
    }

    _doAttack(player, playerPos, distToPlayer) {
        this._facePoint(playerPos);

        const now = performance.now();

        if (this._lastAttackTime === -Infinity || now - this._lastAttackTime > this.attackCooldown) {
            this._lastAttackTime = now;
            this._attackLanded = false;
            this._currentWindup = this._rollWindup();
        }

        const sinceSwingStart = now - this._lastAttackTime;

        if (!this._attackLanded && sinceSwingStart >= this._currentWindup) {
            this._attackLanded = true;
            if (distToPlayer <= this.attackRange * 1.15) {
                this._damagePlayer(player, this.attackDamage, 'melee');
            }
            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playGolemStomp === 'function') {
                window.audioManager.playGolemStomp(this.mesh.position, 1.0);
            }
            // Immediately disengage after swinging — hit-and-run instead of standing still to be punished
            this.state = STATE.RETREAT;
            this._retreatUntil = now + 300 + Math.random() * 200;
        }

        if (sinceSwingStart >= this.attackCooldown) {
            this.state = distToPlayer <= this.attackRange ? STATE.STRAFE : STATE.CHASE;
        }
    }

    _doFlee(playerPos) {
        _vAway.subVectors(this.mesh.position, playerPos).setY(0);
        this._applySteer(_vAway, this.speed * 1.3);
        _vFace.set(
            this.mesh.position.x - _vAway.x, this.mesh.position.y, this.mesh.position.z - _vAway.z
        );
        this._facePoint(_vFace);
    }

    // --- special attacks -----------------------------------------------------

    _damagePlayer(player, dmg, kind) {
        if (kind === 'melee' && player.weapons?.unarmed?.cover) {
            const phys = player.body.physics;
            const dx = this.mesh.position.x - phys.position.x, dz = this.mesh.position.z - phys.position.z;
            if (dx * Math.sin(phys.yaw) + dz * Math.cos(phys.yaw) > 0.38 * Math.hypot(dx, dz)) {
                player.cameraSystem?.triggerImpactShake?.(0.2, 1, false);
                window.audioManager?.playMeleeImpact?.({ strike: 'guard', blocked: true, position: phys.position });
                return;
            }
        }
        if (this.onAttack) this.onAttack(player, dmg, kind);
        else if (typeof player.takeDamage === 'function') player.takeDamage(dmg, kind);
    }

    // ---- wind blade ----

    _beginCast() {
        if (!this.golem.attackThrow(() => this._fireWindBlade())) return false;
        this.state = STATE.CAST;
        this._castTracking = true; // aim tracks the player during windup, locks at release
        this._windReadyAt = performance.now() + this.windBladeCooldown * (1 + Math.random() * 0.4);
        return true;
    }

    _doCast(playerPos) {
        this.mesh.velocity.x *= 0.8; // plant feet while casting
        this.mesh.velocity.z *= 0.8;
        if (this._castTracking) this._facePoint(playerPos);
        if (!this.golem.isBusy()) {
            this.state = STATE.STRAFE;
            this._stateTimer = 0;
        }
    }

    // Fired by the throw animation's release frame
    _fireWindBlade() {
        this._castTracking = false;
        const p = this._player;
        if (!p || this.isDead) return;
        const pp = getPlayerTargetPos(p, _vPlayerPos);
        const ry = this.mesh.rotation.y;

        _vOrigin.set(
            this.mesh.position.x + Math.sin(ry) * 1.3,
            this.mesh.position.y + this.golem.height() * 0.8,
            this.mesh.position.z + Math.cos(ry) * 1.3
        );
        const flat = Math.hypot(pp.x - _vOrigin.x, pp.z - _vOrigin.z);
        const lead = (flat / Math.max(1.0, this.windBladeSpeed || 100)) * WIND_LEAD;
        _vAim.set(pp.x + this._playerVel.x * lead - _vOrigin.x, 0, pp.z + this._playerVel.z * lead - _vOrigin.z);

        const blade = WindBlade.spawn(this.scene, _vOrigin, _vAim, pp.y - 0.6, {
            speed: this.windBladeSpeed,
            acceleration: this.windBladeAcceleration,
            damage: this.windBladeDamage,
            range: this.windBladeMaxRange + 14, // flies past the target so a missed blade doesn't vanish in their face
        });
        if (blade) {
            this._blades.push(blade);
            if (typeof window !== 'undefined' && window.audioManager) {
                if (typeof window.audioManager.playWindBladeLaunch === 'function') {
                    window.audioManager.playWindBladeLaunch(_vOrigin);
                }
                if (typeof window.audioManager.startWindBladeWhiz === 'function') {
                    blade._whizHandle = window.audioManager.startWindBladeWhiz(blade.group);
                }
            }
        }
    }

    // Blades + landing watch. Runs every frame regardless of golem state.
    _tickAttackFx(player, delta) {
        for (let i = this._blades.length - 1; i >= 0; i--) {
            const b = this._blades[i];
            const r = b.update(delta, player);
            if (r === WindBlade.HIT) this._damagePlayer(player, b.damage, 'windBlade');
            if (r !== WindBlade.ALIVE) {
                if (b._whizHandle) {
                    b._whizHandle.stop();
                    b._whizHandle = null;
                }
                b.release();
                const last = this._blades.length - 1;
                this._blades[i] = this._blades[last]; // swap-remove, no splice garbage
                this._blades.pop();
            }
        }

        if (this._dropPlayer) {
            this._dropT += delta;
            const p = this._dropPlayer;
            // wait a beat so we don't read "grounded" on the first frame of the fall
            if ((this._dropT > 0.15 && playerGrounded(p)) || this._dropT > 3) {
                const fall = this._dropFromY - getPlayerFeetY(p);
                if (fall > 1.5) {
                    this._damagePlayer(p, Math.round(this.grabDropDamage * Math.min(1, fall / this.grabLiftHeight)), 'grabDrop');
                }
                this._dropPlayer = null;
            }
        }
    }

    // ---- grab -> lift -> drop ----

    _beginGrab() {
        const ok = this.golem.attackGrab(
            () => this._onGrabPeak(),
            () => this._onGrabImpact(),
            () => this._onGrabLatch(),
            this.grabLiftHeight
        );
        if (!ok) return false;
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playGolemGrab === 'function') {
            window.audioManager.playGolemGrab(this.mesh.position, 'lunge');
        }
        this.state = STATE.GRAB;
        this._grabPhase = 1;
        this._grabReadyAt = performance.now() + this.grabCooldown;
        return true;
    }

    _doGrab(playerPos, dist) {
        if (this._grabPhase === 1) {
            // reach: keep facing + short lunge so a player standing at the edge of grabRange still gets caught
            this._facePoint(playerPos);
            if (dist > this.grabLatchRange * 0.6) {
                _vAway.subVectors(playerPos, this.mesh.position).setY(0);
                this._applySteer(_vAway, this.speed * 1.8);
            }
        } else {
            this.mesh.velocity.x = 0;
            this.mesh.velocity.z = 0;
            if (this._grabPhase === 2 && this._carriedPlayer) this._carryPlayer();
        }
        if (!this.golem.isBusy()) this._endGrab();
    }

    // Reach finished. In range -> latch on. Out of range (teleported / dashed / backed off) -> whiff:
    // the golem still plays out the lift + slam, which is the player's punish window.
    _onGrabLatch() {
        const p = this._player;
        if (!p || p.isDead || this.isDead) return;
        const pp = getPlayerTargetPos(p, _vPlayerPos);
        const d = Math.hypot(pp.x - this.mesh.position.x, pp.z - this.mesh.position.z);
        if (d > this.grabLatchRange || p.externalControl || p.isDead) {
            this._grabPhase = 3;
            return;
        }
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playGolemGrab === 'function') {
            window.audioManager.playGolemGrab(this.mesh.position, 'latch');
        }
        this._grabPhase = 2;
        this._grabBlend = 0;
        if (p.body && p.body.physics) {
            this._grabStart.copy(p.body.physics.position);
        } else {
            this._grabStart.copy(p.camera.position);
        }
        this._carriedPlayer = p;
        p.externalControl = true; // PlayerBody skips gravity/KCC while this is true
        if (p.velocity) p.velocity.set(0, 0, 0);
        if (p.body && p.body.physics) p.body.physics.velocity.set(0, 0, 0);
        this._damagePlayer(p, this.grabGripDamage, 'grabGrip');
    }

    _carryPlayer() {
        const p = this._carriedPlayer;
        if (!p || p.isDead) {
            this._releasePlayer();
            return;
        }
        const ry = this.mesh.rotation.y;
        const hasBody = Boolean(p.body && p.body.physics);
        const holdYOffset = hasBody ? Math.max(0.5, this.grabHoldY - (p.eyeLevelOffset || 4.704) * 0.5) : this.grabHoldY;
        _vHold.set(
            this.mesh.position.x + Math.sin(ry) * this.grabHoldForward,
            this.mesh.position.y + this.golem.liftY() + holdYOffset,
            this.mesh.position.z + Math.cos(ry) * this.grabHoldForward
        );
        // ease the player in over 150ms instead of teleporting them onto the hold point
        this._grabBlend = Math.min(1, this._grabBlend + this.delta / 0.15);
        _vCarryLerp.lerpVectors(this._grabStart, _vHold, this._grabBlend);
        if (hasBody && typeof p.body.physics.setExternalPosition === 'function') {
            p.body.physics.setExternalPosition(_vCarryLerp.x, _vCarryLerp.y, _vCarryLerp.z);
            if (p.body.skeleton && p.body.skeleton.root) {
                p.body.skeleton.root.position.copy(_vCarryLerp);
            }
            if (p.capsule) {
                p.capsule.position.set(_vCarryLerp.x, _vCarryLerp.y + (p.capsuleOffset || 1.568), _vCarryLerp.z);
            }
        } else {
            p.camera.position.copy(_vCarryLerp);
        }
        if (p.velocity) p.velocity.set(0, 0, 0);
    }

    // Peak of the lift: let go. Player free-falls from grabLiftHeight.
    _onGrabPeak() {
        if (this._carriedPlayer) this._releasePlayer();
        this._grabPhase = 3;
    }

    _onGrabImpact() {
        if (this.onGrabImpact) this.onGrabImpact(this.mesh.position);
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playGolemGrab === 'function') {
            window.audioManager.playGolemGrab(this.mesh.position, 'slam');
        }
    }

    _releasePlayer() {
        const p = this._carriedPlayer;
        if (!p) return;
        p.externalControl = false;
        if (p.velocity) p.velocity.set(0, 0, 0);
        if (p.body && p.body.physics) {
            p.body.physics.velocity.set(0, 0, 0);
            p.body.physics.grounded = false;
        }
        this._carriedPlayer = null;
        this._dropPlayer = p; // start watching for the landing
        this._dropT = 0;
        this._dropFromY = getPlayerFeetY(p);
    }

    _endGrab() {
        if (this._carriedPlayer) this._releasePlayer();
        this._grabPhase = 0;
        this.state = STATE.RETREAT;
        this._retreatUntil = performance.now() + 450;
    }

    // A hit breaks any special: cancels the animation and drops the player (they still take reduced fall damage)
    _interruptSpecial() {
        if (this.state !== STATE.CAST && this.state !== STATE.GRAB) return;
        if (this.golem.cancelAction) this.golem.cancelAction();
        this._castTracking = false;
        if (this._carriedPlayer) this._releasePlayer();
        this._grabPhase = 0;
    }

    // --- combat / lifecycle -------------------------------------------------

    onHit(hitPos, attackerPos, bladeVelocity = null, directDamage = 0, unarmed = false, launch = null) {
        if (this.isDead) return;
        this._interruptSpecial();

        this.health -= directDamage || 34;
        if (this.golem && this.golem.flashDamage) this.golem.flashDamage();
        if (!directDamage && window.slashSplitEffect) {
            window.slashSplitEffect.trigger(this, hitPos, bladeVelocity || _vZero);
        }
        this._lastHitTakenAt = performance.now();

        // 1. Zero out existing horizontal momentum so the mob doesn't slide through the player
        this.mesh.velocity.x = 0;
        this.mesh.velocity.z = 0;

        _vKnockback.set(0, 0, 1);
        let impactForce = 0.35;
        let liftForce = 0.16;

        if (bladeVelocity && bladeVelocity.lengthSq() > 0.001) {
            // Directional knockback based on the swing's momentum
            const dt = (this.delta > 0 ? this.delta : 0.016) * 60;
            // Arrow direction is normalized. Its impulse comes from string
            // tension and must not depend on the training frame rate.
            const swingSpeed = unarmed ? 0.06 : directDamage
                ? (directDamage - drawDamage(0)) / (drawDamage(1) - drawDamage(0))
                : bladeVelocity.length() / dt;
            
            // Normalize direction but ignore Y to prevent slamming mobs into the floor
            _vKnockback.copy(bladeVelocity).setY(0);
            if (_vKnockback.lengthSq() > 0.0001) {
                _vKnockback.normalize();
            } else if (attackerPos) {
                _vKnockback.subVectors(this.mesh.position, attackerPos).setY(0);
                if (_vKnockback.lengthSq() > 0.0001) _vKnockback.normalize();
                else _vKnockback.set(0, 0, 1);
            } else {
                _vKnockback.set(0, 0, 1);
            }
            
            // Tangible knockback scaling
            impactForce = unarmed ? (directDamage >= 20 ? 0.43 : 0.09) : Math.min(0.28 + swingSpeed * 0.3, 0.55);
            liftForce = unarmed && directDamage < 20 ? 0.015 : Math.min(0.12 + swingSpeed * 0.15, 0.22);
        } else if (attackerPos) {
            // Fallback: Just push them away from the attacker/player
            _vKnockback.subVectors(this.mesh.position, attackerPos).setY(0);
            if (_vKnockback.lengthSq() > 0.0001) {
                _vKnockback.normalize();
            } else {
                _vKnockback.set(0, 0, 1);
            }
        }

        if (unarmed && launch) {
            // Mob velocities use units per 60 Hz step instead of per second.
            _vKnockback.subVectors(this.mesh.position, attackerPos).setY(0).normalize();
            impactForce = launch.push / 60;
            liftForce = launch.lift / 60;
        }
        this.mesh.velocity.addScaledVector(_vKnockback, impactForce);
        this.mesh.velocity.y = liftForce;

        if (this.health <= 0) {
            this.die();
        } else {
            this.isHit = true;
            this.state = STATE.STAGGER;
            this._staggerTimer = 0.45; // 450ms crisp stun, perfectly aligned with 500ms hitCooldown
        }
    }

    onPush(pushDir, force = 0.15) {
        if (this.isDead) return;
        _vShove.copy(pushDir).setY(0);
        if (_vShove.lengthSq() > 0.0001) {
            _vShove.normalize().multiplyScalar(force);
            this.mesh.velocity.add(_vShove);
        }
    }

    die() {
        this._interruptSpecial(); // must run while state is still CAST/GRAB
        this.isDead = true;
        this.state = STATE.DEAD;
        if (this.mesh && this.mesh.velocity) {
            this.mesh.velocity.set(0, 0, 0);
        }
        if (this.mesh && this.mesh.angularVelocity) {
            this.mesh.angularVelocity.set(0, 0, 0);
        }

        // Mark for deferred removal from window.entities instead of splicing immediately.
        // Direct splice here is unsafe: if main.js (or any caller) is currently iterating
        // over window.entities when die() is called (e.g. via a damage callback inside
        // the iteration), the splice shifts indices and silently skips the next entity.
        // The main game loop must call:
        //   window.entities = window.entities.filter(e => !e._markedForEntityRemoval);
        // at the END of each frame to safely compact the array.
        if (window.entities) {
            this._markedForEntityRemoval = true;
            window.entitiesDirty = true;
        }

        // Note: We DO NOT splice from window.mobs here, otherwise `main.js` stops
        // ticking this entity's `update()` loop, meaning `this.golem.update()` 
        // will never complete its shatter animation! Disposer will clean registries later.

        // Trigger the shatter animation and audio
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playGolemShatter === 'function') {
            window.audioManager.playGolemShatter(this.mesh.position, 1.0);
        }
        if (this.golem && this.golem.die) {
            this.golem.die(() => {
                Disposer.eliminateEntity(this);
            });
        } else {
            // Fallback if no golem
            this._deathTimer = setTimeout(() => {
                Disposer.eliminateEntity(this);
            }, 3000);
        }
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        if (this._carriedPlayer) { this._carriedPlayer.externalControl = false; this._carriedPlayer = null; }
        this._dropPlayer = null;
        for (const b of this._blades) {
            if (b._whizHandle) {
                b._whizHandle.stop();
                b._whizHandle = null;
            }
            b.release();
        }
        this._blades.length = 0;
        if (this._deathTimer) {
            clearTimeout(this._deathTimer);
            this._deathTimer = null;
        }
        if (this.golem && this.golem.dispose) {
            this.golem.dispose();
        }
    }
}

export { BasicMob as BasicMobV2 };
