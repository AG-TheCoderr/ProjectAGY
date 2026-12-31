import { ActionTrail } from '../gameplay/player/body/animation/CombatFlow.js';
import { isEvading } from '../gameplay/player/body/DuelStep.js';
import { CollisionGroups } from '../gameplay/player/body/physics/CollisionGroups.js';
import { getStrike } from './Strikes.js';
import { ScytheRig } from '../gameplay/player/weapons/ScytheRig.js';
import { AIR_CUT_RANGE } from '../gameplay/player/weapons/MeleeAssist.js';
import { YumiRig } from '../gameplay/player/weapons/YumiRig.js';
import { presentBlade } from '../gameplay/player/weapons/BladeBind.js';
import { applySwordGrip, PALM_PITCH } from '../gameplay/player/weapons/SwordGrip.js';
import { SWORD_EDGE, orientEdge } from '../gameplay/player/weapons/SwordEdge.js';
import { ClashResponse, applyArmRecoil } from '../gameplay/player/body/animation/ClashResponse.js';
import * as THREE from 'three';
import { SwordTrailController } from '../gameplay/player/abilities/swordTrail/SwordTrailController.js';
import { COMBAT_CONSTANTS, edgeTolerance, segmentToSegmentDistance, isFacingTargetXZ, evasionHeight, STEP_WINDOW_MS, ROLL_WINDOW_MS } from './CombatValidator.js';
import { HumanoidSkeleton } from '../gameplay/player/body/skeleton/Skeleton.js';
import { ProceduralAnimator } from '../gameplay/player/body/animation/ProceduralAnimator.js';
import { TwoBoneIKSolver } from '../gameplay/player/body/ik/TwoBoneIK.js';
import { SCALE } from '../gameplay/player/body/skeleton/HumanoidDefinition.js';
import { AirBornePlatformManager } from '../gameplay/player/skills/AirBorne/AirBornePlatform.js';

const _yAxis = new THREE.Vector3(0, 1, 0);
const _tempSenderPos = new THREE.Vector3();
const _landingRay = { origin: new THREE.Vector3(), dir: new THREE.Vector3(0, -1, 0) };
const _invYawQuat = new THREE.Quaternion();
const _puppetYawQuat = new THREE.Quaternion();
const _desiredSwordPos = new THREE.Vector3();
const _desiredSwordQuat = new THREE.Quaternion();
const _handTargetPos = new THREE.Vector3();
const _handTargetQuat = new THREE.Quaternion();
const _rotatedGripOffset = new THREE.Vector3();
const _shoulderWorldPos = new THREE.Vector3();
const _spineWorldQuat = new THREE.Quaternion();
const _invSpineQuat = new THREE.Quaternion();
const _elbowPoleVec = new THREE.Vector3();
const _fkUarmQuat = new THREE.Quaternion();
const _fkFarmQuat = new THREE.Quaternion();
const _fkHandQuat = new THREE.Quaternion();
const _ikUpperQuat = new THREE.Quaternion();
const _ikLowerQuat = new THREE.Quaternion();
const _ikHandQuat = new THREE.Quaternion();
const _invUarmQuat = new THREE.Quaternion();
const _invFarmQuat = new THREE.Quaternion();
const _tpWristQuat = new THREE.Quaternion();
const _ikResult = {
    kneePosition: new THREE.Vector3(),
    upperWorldQuaternion: new THREE.Quaternion(),
    lowerWorldQuaternion: new THREE.Quaternion(),
    kneeAngle: 0
};

function relax(bone, rate, x, y, z) {
    const r = bone.rotation;
    r.set(r.x + (x - r.x) * rate, r.y + (y - r.y) * rate, r.z + (z - r.z) * rate);
}

// One small depth-tested glint on the moving blade. No point light, bloom
// pass, or HUD overlay. Allocate its mask only when the opponent spawns.
function createWindupGlint() {
    const size = 64;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        const x = Math.abs((i % size + 0.5) / size * 2 - 1);
        const y = Math.abs((Math.floor(i / size) + 0.5) / size * 2 - 1);
        const r = Math.hypot(x, y);
        const rays = Math.exp(-y * 24) + Math.exp(-x * 32 - y * 1.45);
        const strength = (rays + 1.8 * Math.exp(-r * 8)) * Math.max(0, 1 - r);
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 255;
        data[i * 4 + 3] = Math.min(255, strength * 255);
    }
    const map = new THREE.DataTexture(data, size, size);
    map.magFilter = map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const glint = new THREE.Sprite(new THREE.SpriteMaterial({
        map, transparent: true, depthWrite: false, toneMapped: false, rotation: 0.33
    }));
    glint.visible = false;
    return glint;
}

// Limit the Hermite tangents to the interval travelled on each axis.
// A reversal or stop must never draw a loop past the next sample.
function tangent(v, span, delta) {
    if (v * delta <= 0) return 0;
    return Math.sign(v) * Math.min(Math.abs(v) * span, 2 * Math.abs(delta));
}

/**
 * RemotePlayer
 *
 * Represents a networked opponent in 3D space using the modern Project A.G.Y 3D Humanoid Puppet Rig:
 * - 22-Bone `HumanoidSkeleton` with crimson challenger shading and dynamic visual meshes
 * - `ProceduralAnimator` running zero-GC forward kinematics gait, lean, stride, and airborne takeoff
 * - 6-DOF cloned `Sword.glb` mesh driven by interpolated world-space position & quaternion
 * - Dedicated `SwordTrailController` GPU plasma ribbon trail + sparks
 * - 100% compatible with `SlashAbility` entity sweeps and `FloatingHealthBars`
 */
export class RemotePlayer {
    constructor(id, scene, swordTemplate, networkManager, options = {}) {
        this.id = id;
        this.scene = scene;
        this.networkManager = networkManager;
        this.isRemotePlayer = true;
        this.displayName = options.name || 'CHALLENGER';
        this.alwaysShowHealthBar = true;

        // Combat & Entity Properties (compatible with SlashAbility & FloatingHealthBars)
        this.scaleOffset = 1.568;
        this.hitboxRadius = 1.568;
        this.hitboxHeight = 4.5;
        this.collisionRadius = 1.568;
        this.health = 100;
        this.maxHealth = 100;
        this.isDead = false;
        this.hitCooldown = 0;
        this.pushCooldown = 0;
        this._hitFlashTimer = 0;

        // World Position & Interpolation Targets
        const startPos = options.spawnPos || { x: 0, y: 0, z: -14 };
        this.worldPos = new THREE.Vector3(startPos.x, startPos.y, startPos.z);
        this.inCamera = true;
        this.inSun = false;
        this.renderBounds = new THREE.Sphere();
        this.targetPos = new THREE.Vector3(startPos.x, startPos.y, startPos.z);
        this.velocity = new THREE.Vector3();
        this.targetYaw = options.spawnYaw || 0;
        this.currentYaw = this.targetYaw;
        this.targetCamYaw = this.targetYaw;
        this.targetPitch = 0;
        this.currentPitch = 0;
        this.fallen = null;
        this.scytheRig = null;
        this.scythe = false;
        this.bowRig = null;
        this.bowMove = null;
        this.bashAge = -1;
        this.bashSeq = 0;
        this.bowDirection = new THREE.Vector3(0, 0, -1);
        this.bowTarget = new THREE.Vector3(0, 0, -1);

        // Locomotion & State Tracking
        this.isGrounded = true;
        this.isSprinting = false;
        this.isSliding = false;
        this.targetSlideFactor = 0.0;
        this.currentSlideFactor = 0.0;
        this.targetSkidRatio = 0.0;
        this.currentSkidRatio = 0.0;
        this.targetCrouch = 0.0;
        this.currentCrouch = 0.0;
        this.isDashing3D = false;
        this._wasDashing3D = false;
        this._prevNetVel = new THREE.Vector3();
        this._hasPrevNetVel = false;
        this.targetGroundNormal = new THREE.Vector3(0, 1, 0);
        this.isGuarding = false;
        this._lastTpSeq = 0;
        this._remoteTpMove = '';
        this._remoteTpPhase = 0;
        this._lastActionSeq = 0;
        this._stepX = this._stepZ = 0;
        this._remoteAirKickSide = 1;

        // 1. Procedural 3D Humanoid Puppet Rig (Crimson Challenger)
        this.skeleton = new HumanoidSkeleton({
            color: options.color || 0xff3838, // Crimson Challenger
            castShadow: true,
            createVisualMeshes: true
        });
        this.mesh = this.skeleton.root;
        const puppetScale = typeof options.scale === 'number' ? options.scale : 1.0;
        this.mesh.scale.set(puppetScale, puppetScale, puppetScale);
        this.mesh.position.copy(this.worldPos);
        this.mesh.rotation.y = this.currentYaw;
        this.scene.add(this.mesh);
        this.windupGlint = createWindupGlint();
        this.scene.add(this.windupGlint);

        // Pre-allocated puppet physics state for ProceduralAnimator (Zero-GC)
        this._puppetPhysics = {
            position: this.worldPos,
            velocity: new THREE.Vector3(),
            yaw: this.currentYaw,
            yawVel: 0,
            turnLeadYaw: 0,
            grounded: true,
            isSprinting: false,
            isSliding: false,
            activeSlideFactor: 0,
            slideTimer: 0,
            skidRatio: 0,
            isDashing3D: false,
            speedNorm: 0,
            normAccel: 0,
            lookDeltaYaw: 0,
            crouchAmount: 0,
            groundNormal: new THREE.Vector3(0, 1, 0),
            suddenImpulse: new THREE.Vector3(),
            suddenImpulseAge: 10.0
        };
        this._prevPuppetSpeed = 0.0;
        this.targetYawVel = 0.0;
        this.targetTurnLeadYaw = 0.0;

        // Keep the recent path even when a stalled socket drains in one frame.
        this._snapRing = new Array(24);
        for (let si = 0; si < this._snapRing.length; si++) {
            this._snapRing[si] = { t: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0 };
        }
        this._snapHead = 0;
        this._resetMotion();
        this._sampleVelocity = new THREE.Vector3();
        this._oldTeleportPos = new THREE.Vector3();
        this._stepPosition = new THREE.Vector3();
        this._stepFoot = null;
        this._remoteFxPos = { x: 0, y: 0, z: 0 };
        this._remoteFxPos2 = { x: 0, y: 0, z: 0 };
        this._remoteFxDir = { x: 0, y: 0, z: 1 };
        this._cutDust = { position: this._remoteFxPos, direction: this._remoteFxDir, power: 0 };

        // 2. Procedural Gait & Locomotion Animator
        this.actionTrail = new ActionTrail(scene);
        this.animator = new ProceduralAnimator(this.skeleton, {
            player: this,
            walkSpeed: 2.2 * SCALE,
            sprintSpeed: 45.6456,
            onFootstep: left => {
                this._stepFoot = left ? this.skeleton.bones.footL : this.skeleton.bones.footR;
            }
        });

        // 3. Socketed Cloned Katana (`Sword.glb`) attached directly to handR + 6-DOF Arm IK
        this.swordPos = new THREE.Vector3();
        this.targetSwordPos = new THREE.Vector3();
        this.swordQuat = new THREE.Quaternion();
        this.targetSwordQuat = new THREE.Quaternion();
        this.localSwordPos = new THREE.Vector3();
        this.targetLocalSwordPos = new THREE.Vector3();
        this.localSwordQuat = new THREE.Quaternion();
        this.targetLocalSwordQuat = new THREE.Quaternion();
        this.hasSwordPose = false;
        this._swordPoseInitialized = false;
        this.hasSword = true;
        this.targetIkWeight = 0.0;
        this.currentIkWeight = 0.0;

        this._armIkSolver = new TwoBoneIKSolver(0.30 * SCALE, 0.24 * SCALE, { bendBackward: true });
        this._gripLocalPos = new THREE.Vector3();
        this._gripLocalQuat = new THREE.Quaternion();
        this._gripLocalQuatInv = new THREE.Quaternion();

        this.bladeBase = new THREE.Vector3(startPos.x, startPos.y + 1.2, startPos.z);
        this.targetBladeBase = this.bladeBase.clone();
        this.bladeTip = new THREE.Vector3(startPos.x, startPos.y + 2.5, startPos.z);
        this.targetBladeTip = this.bladeTip.clone();

        // Marker nodes parented to sword for blade-accurate collision & GPU trail
        this.bladeRootNode = new THREE.Object3D();
        this.bladeRootNode.name = 'RemoteBladeRootNode';

        this.bladeTipNode = new THREE.Object3D();
        this.bladeTipNode.name = 'RemoteBladeTipNode';

        this.isSwinging = false;
        this.swordHeld = false;
        this._wasSwinging = false;
        this.sword = null;

        if (swordTemplate) {
            this.equipSwordTemplate(swordTemplate);
        } else {
            // Fallback glowing katana blade if template isn't loaded yet
            const { startY, endY, rotZ } = SWORD_EDGE;
            const fallbackGeo = new THREE.BoxGeometry(0.14, endY - startY, 0.06);
            fallbackGeo.translate(0, (startY + endY) * 0.5, 0);
            fallbackGeo.rotateZ(rotZ * Math.PI / 180);
            fallbackGeo.userData._isFallbackOwned = true;
            const fallbackMat = new THREE.MeshStandardMaterial({
                color: 0xffffff,
                emissive: 0xff6a00,
                emissiveIntensity: 0.8,
                metalness: 0.8,
                roughness: 0.2
            });
            const fallbackSword = new THREE.Mesh(fallbackGeo, fallbackMat);
            fallbackSword.castShadow = true;
            this._attachSwordToHand(fallbackSword);
        }

        // Dedicated GPU Plasma Sword Trail (`SwordTrailController`)
        this.trail = new SwordTrailController({
            quality: 'medium',
            coreColor: '#fff0d1',
            bodyColor: '#c96347',
            glowColor: '#ffaa2b',
            widthMultiplier: .81,
            lifetime: 0.11,
            intensity: 0.6
        });
        this.trail.ensureInScene();
        const cam = (typeof window !== 'undefined' && window.gameEngine && window.gameEngine.camera) ? window.gameEngine.camera : null;
        this.trail.init({
            motion: globalThis.window?.particleIntegration?.motion,
            scene: this.scene,
            sword: this.sword,
            camera: cam,
            bladeRoot: this.bladeRootNode,
            bladeTip: this.bladeTipNode
        }).then(() => {
            if (this._disposed && this.trail) {
                this.trail.dispose();
                this.trail = null;
            }
        }).catch(e => console.warn('[RemotePlayer] trail init warning:', e));

        this._trailState = { active: false, phase: 'idle', progress: 0.5, power: 1.0, seed: 1 };

        // Preallocated vectors for zero-GC updates & low-latency dead-reckoning
        this._tempDir = new THREE.Vector3();
        this._clashPoint = new THREE.Vector3();
        this._localBase = new THREE.Vector3();
        this._localTip = new THREE.Vector3();
        this._predictedTarget = new THREE.Vector3().copy(this.targetPos);
        this.lastPacketTimestamp = performance.now();
        this._clashRecoilTimer = 0.0;
        this._clashConfirmed = false;
        this._clashResponse = new ClashResponse();
        this._airbornePlates = null;
        this._tempPlatePos = new THREE.Vector3();
        this._tempPlateDir = new THREE.Vector3();
    }

    _attachSwordToHand(swordMesh) {
        if (this.sword && this.sword !== swordMesh) {
            if (this.sword.parent) this.sword.parent.remove(this.sword);
            this.sword.traverse((child) => {
                if (child.isMesh) {
                    if (child.geometry && child.geometry.userData && child.geometry.userData._isFallbackOwned) {
                        child.geometry.dispose();
                    }
                    if (child.material) {
                        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
                        else child.material.dispose();
                    }
                }
            });
        }
        this.sword = swordMesh;
        const handR = this.skeleton && this.skeleton.bones && this.skeleton.bones.handR;
        if (handR) {
            handR.add(this.sword);
        } else if (this.mesh) {
            this.mesh.add(this.sword);
        } else {
            this.scene.add(this.sword);
        }

        applySwordGrip(this.sword);
        this._gripLocalPos.copy(this.sword.position);
        this._gripLocalQuat.copy(this.sword.quaternion);
        this._gripLocalQuatInv.copy(this._gripLocalQuat).invert();

        // The loading proxy and glTF now share one local blade axis.
        const edge = globalThis.window?.edgeParams || SWORD_EDGE;
        const angles = new THREE.Euler();
        orientEdge(angles, edge);
        this.bladeRootNode.position.set(edge.offsetX, edge.startY, edge.offsetZ).applyEuler(angles);
        this.bladeTipNode.position.set(edge.offsetX, edge.endY, edge.offsetZ).applyEuler(angles);
        // Attach blade marker nodes directly to the sword
        this.sword.add(this.bladeRootNode);
        this.sword.add(this.bladeTipNode);

        if (this.trail) {
            this.trail.setBladeNodes(this.bladeRootNode, this.bladeTipNode);
        }
    }

    get dodgeHeight() {
        const pose = this.animator?.actionPoseType;
        if (!isEvading(pose) || !this.isGrounded) return 0;
        const roll = pose === 'dodge_roll';
        if (this.animator.actionPoseTimer * 1000 >= (roll ? ROLL_WINDOW_MS : STEP_WINDOW_MS)) return 0;
        return evasionHeight(roll, Math.hypot(this.worldPos.x - this._stepX, this.worldPos.z - this._stepZ));
    }

    equipSwordTemplate(swordTemplate) {
        const cloned = swordTemplate.clone(true);
        cloned.traverse((child) => {
            if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
                if (child.material) {
                    child.material = Array.isArray(child.material)
                        ? child.material.map(m => m.clone())
                        : child.material.clone();
                }
            }
        });
        if (typeof window !== 'undefined' && window.visualManager && typeof window.visualManager.applyAnisotropyToObject === 'function') {
            window.visualManager.applyAnisotropyToObject(cloned);
        }
        this._attachSwordToHand(cloned);
    }

    _resetMotion() {
        this._snapCount = 0;
        this._lastSnapArrivalMs = this._lastRenderSampleMs = 0;
        this._clockOffset = this._lastPlaybackMs = 0;
        this._timed = false;
        this._periodMs = 1000 / 60;
        this._jitterMs = 4;
        this._interpDelayMs = 30;
    }

    // Map the sender's monotonic sample clock to local time. The fastest
    // recent transit is our baseline, so a steady 300 ms RTT does not add
    // another 300 ms to playback. Only variation needs a deeper buffer.
    _sampleTime(arrival, stamp) {
        const timed = Number.isSafeInteger(stamp) && stamp >= 0;
        const time = timed ? stamp : arrival;
        const prev = this._snapRing[(this._snapHead + this._snapRing.length - 1) % this._snapRing.length];
        const gap = arrival - this._lastSnapArrivalMs;
        const period = time - prev.t;
        const transit = arrival - time;
        if (!this._snapCount || timed !== this._timed || gap > 500 || period > 500 ||
            period < 0 || Math.abs(transit - this._clockOffset) > 500) {
            this._resetMotion();
            this._clockOffset = this._minTransit = transit;
            this._windowStart = arrival;
            this._timed = timed;
        } else {
            // Ignore immediate extra combat poses and missing ticks when
            // estimating cadence. Tighten quickly, drain the buffer slowly.
            if (period >= 7 && period < 60) this._periodMs += (period - this._periodMs) * 0.10;
            // Relearn the fastest transit when the route gets slower.
            // Otherwise a ping increase can force permanent extrapolation.
            this._minTransit = Math.min(this._minTransit, transit);
            this._clockOffset = Math.min(this._clockOffset, transit);
            if (arrival - this._windowStart >= 500) {
                this._clockOffset = this._minTransit;
                this._minTransit = transit;
                this._windowStart = arrival;
            }
            const late = timed ? transit - this._clockOffset : Math.abs(gap - this._periodMs);
            const variation = Math.min(110, Math.max(late, Math.abs(gap - period) * 0.6));
            this._jitterMs += (variation - this._jitterMs) * (variation > this._jitterMs ? 0.24 : 0.045);
            this._interpDelayMs = Math.min(110, Math.max(22, 5 + this._periodMs * 1.12 + this._jitterMs * 1.18));
        }
        this._lastSnapArrivalMs = this.lastPacketTimestamp = arrival;
        return time;
    }

    applyNetworkState(state, stamp) {
        if (!state) return;
        const sampleTime = this._sampleTime(performance.now(), stamp);

        if (state.pos) {
            this.targetPos.set(
                Number(state.pos.x) || 0,
                Number(state.pos.y) || 0,
                Number(state.pos.z) || 0
            );
        }
        if (state.vel) {
            this.velocity.set(
                Number(state.vel.x) || 0,
                Number(state.vel.y) || 0,
                Number(state.vel.z) || 0
            );
        }
        if (typeof state.yaw === 'number' && Number.isFinite(state.yaw)) {
            this.targetYaw = Math.atan2(Math.sin(state.yaw), Math.cos(state.yaw));
        }
        if (typeof state.pitch === 'number' && Number.isFinite(state.pitch)) {
            this.targetPitch = Math.max(-1.55, Math.min(1.55, state.pitch));
        }
        if (typeof state.camYaw === 'number' && Number.isFinite(state.camYaw)) {
            this.targetCamYaw = Math.atan2(Math.sin(state.camYaw), Math.cos(state.camYaw));
        }
        if (typeof state.yawVel === 'number' && Number.isFinite(state.yawVel)) {
            this.targetYawVel = state.yawVel;
        }
        if (typeof state.turnLeadYaw === 'number' && Number.isFinite(state.turnLeadYaw)) {
            this.targetTurnLeadYaw = state.turnLeadYaw;
        }

        // Velocity is a visual hint, never permission to travel.
        this.velocity.clampLength(0, COMBAT_CONSTANTS.MAX_AIRBORNE_DASH_SPEED_MPS);
        const snap = this._snapRing[this._snapHead];
        snap.t = sampleTime;
        snap.x = this.targetPos.x;
        snap.y = this.targetPos.y;
        snap.z = this.targetPos.z;
        snap.vx = this.velocity.x;
        snap.vy = this.velocity.y;
        snap.vz = this.velocity.z;
        snap.yaw = this.targetYaw;
        snap.pitch = this.targetPitch;
        this._snapHead = (this._snapHead + 1) % this._snapRing.length;
        if (this._snapCount < this._snapRing.length) this._snapCount++;

        // Locomotion state flags (grounded, sprint, slide, skid, crouch, 3D air-dash, slope normal)
        if (state.locomotion) {
            const loc = state.locomotion;
            if (typeof loc.grounded === 'boolean') {
                this.isGrounded = loc.grounded;
            } else {
                const stName = loc.state || 'GROUNDED';
                this.isGrounded = (
                    stName !== 'AIRBORNE' &&
                    stName !== 'AIRBORNE_ASCENT' &&
                    stName !== 'AIRBORNE_FALL'
                );
            }
            this.isSprinting = !!loc.isSprinting;
            this.isSliding = !!loc.isSliding;
            this.targetSlideFactor = (typeof loc.slideFactor === 'number')
                ? Math.max(0, Math.min(1, loc.slideFactor))
                : (this.isSliding ? 0.72 : 0.0);
            this.targetSkidRatio = (typeof loc.skidRatio === 'number')
                ? Math.max(0, Math.min(1, loc.skidRatio))
                : 0.0;
            this.targetCrouch = (typeof loc.crouch === 'number')
                ? Math.max(0, Math.min(1, loc.crouch))
                : 0.0;
            const prevDash = this.isDashing3D;
            this.isDashing3D = !!loc.isDashing3D;
            if (Array.isArray(loc.groundNormal) && loc.groundNormal.length >= 3) {
                this.targetGroundNormal.set(
                    Number(loc.groundNormal[0]) || 0,
                    Number(loc.groundNormal[1]) || 1,
                    Number(loc.groundNormal[2]) || 0
                );
                if (this.targetGroundNormal.lengthSq() > 0.001) {
                    this.targetGroundNormal.normalize();
                } else {
                    this.targetGroundNormal.set(0, 1, 0);
                }
            }
            // Synthesize sudden-motion impulse kick when opponent initiates a 3D air-dash or huge velocity burst
            if (this._hasPrevNetVel) {
                const dvx = this.velocity.x - this._prevNetVel.x;
                const dvy = this.velocity.y - this._prevNetVel.y;
                const dvz = this.velocity.z - this._prevNetVel.z;
                const dvSq = dvx * dvx + dvy * dvy + dvz * dvz;
                if ((this.isDashing3D && !prevDash) || (!this.isGrounded && dvSq > 324.0 && dvSq < 25000.0)) {
                    this._puppetPhysics.suddenImpulse.set(dvx, dvy, dvz);
                    this._puppetPhysics.suddenImpulseAge = 0.0;
                }
            }
            this._prevNetVel.copy(this.velocity);
            this._hasPrevNetVel = true;

            // Replicate coordinated discrete action poses (wall_kick, airborne_kick, launch_stance, launch_leap, teleport_blink, clash_recoil, weapon_swap)
            const actionSeq = typeof loc.actionSeq === 'number' ? loc.actionSeq : 0;
            const actionType = typeof loc.actionType === 'string' ? loc.actionType : '';
            if (!actionType && actionSeq === this._lastActionSeq && isEvading(this.animator?.actionPoseType)) {
                this.animator._clearActionPose();
                this.animator.requestInertialize(0.095);
            }
            const fresh = actionSeq !== this._lastActionSeq &&
                (!this._lastActionSeq || ((actionSeq - this._lastActionSeq) & 65535) < 32768);
            if (actionSeq > 0 && fresh && actionType && typeof this.animator?.triggerActionPose === 'function') {
                this._lastActionSeq = actionSeq;
                if (isEvading(actionType)) {
                    this._stepX = this.worldPos.x;
                    this._stepZ = this.worldPos.z;
                }
                const actionIntensity = typeof loc.actionIntensity === 'number' ? loc.actionIntensity : 1.0;
                const actionSide = typeof loc.actionSide === 'number' ? loc.actionSide : 1;
                const actionPitch = typeof loc.actionPitch === 'number' ? loc.actionPitch : 0.0;
                const actionLateral = typeof loc.actionLateral === 'number' ? loc.actionLateral : 0.0;
                if (actionType === 'clash_recoil') {
                    // Reconcile a predicted parry with the owner's pose. Never
                    // restart the envelope when the matching snapshot arrives.
                    const response = this._clashResponse;
                    response.side = actionSide < 0 ? -1 : 1;
                    response.intensity = THREE.MathUtils.clamp(actionIntensity, 0.35, 1.6);
                    response.pitch = THREE.MathUtils.clamp(actionPitch, -1, 1);
                    if (this.animator.actionPoseType === actionType) {
                        this.animator.actionPoseSide = response.side;
                        this.animator.actionPoseIntensity = response.intensity;
                        this.animator.actionPosePitch = response.pitch;
                    } else if (!this._clashConfirmed || this.hitCooldown <= 0) {
                        this._startClashPose();
                    }
                } else {
                    this.animator.triggerActionPose(actionType, actionIntensity, actionSide, actionPitch, actionLateral);
                }

                // Mirror opponent Charged Leap / Hard-Stop / 180° Pivot Whip / Ground-Grip / Break-Fall Roll burst VFX & spatial audio!
                if (
                    (actionType === 'launch_leap' || actionType === 'hard_stop' || actionType === 'pivot_whip' || actionType === 'ground_grip' || actionType === 'break_fall_roll') &&
                    typeof window !== 'undefined'
                ) {
                    const fxSys = window.particleIntegration || window.particleSystem;
                    if (fxSys && !fxSys.disposed && typeof fxSys.fire === 'function') {
                        const vMag = this.velocity.length() || 1.0;
                        this._remoteFxPos.x = this.worldPos.x;
                        this._remoteFxPos.y = this.worldPos.y + (actionType === 'launch_leap' ? 0.5 : 0.12);
                        this._remoteFxPos.z = this.worldPos.z;
                        this._remoteFxDir.x = (actionType === 'ground_grip') ? 0 : (this.velocity.x / vMag);
                        this._remoteFxDir.y = (actionType === 'launch_leap') ? (this.velocity.y / vMag) : ((actionType === 'ground_grip') ? 1.0 : 0.52);
                        this._remoteFxDir.z = (actionType === 'ground_grip') ? 0 : (this.velocity.z / vMag);
                        try {
                            fxSys.fire('dashJump', {
                                position: this._remoteFxPos,
                                direction: this._remoteFxDir,
                                power: Math.min(1.5, actionIntensity * (actionType === 'launch_leap' ? 1.0 : (actionType === 'ground_grip' ? 0.92 : 0.78)))
                            });
                        } catch (_) {}
                    }
                    if (actionType === 'launch_leap' && window.audioManager && typeof window.audioManager.playLaunchLeap === 'function') {
                        window.audioManager.playLaunchLeap(0.70);
                    }
                }
            }
        } else {
            this.isSprinting = this.velocity.lengthSq() > 256;
            this.isSliding = false;
            this.targetSlideFactor = 0.0;
            this.targetSkidRatio = 0.0;
            this.targetCrouch = 0.0;
            this.isDashing3D = false;
        }

        // Combat state
        const combat = state.combat || state;
        const hasIncomingPos = Boolean(combat.swordPos);
        const hasIncomingQuat = Boolean(combat.swordQuat && Array.isArray(combat.swordQuat));
        if (hasIncomingPos) {
            this.targetSwordPos.set(
                Number(combat.swordPos.x) || 0,
                Number(combat.swordPos.y) || 0,
                Number(combat.swordPos.z) || 0
            );
        }
        if (hasIncomingQuat) {
            const qx = Number(combat.swordQuat[0]);
            const qy = Number(combat.swordQuat[1]);
            const qz = Number(combat.swordQuat[2]);
            const qw = Number(combat.swordQuat[3]);
            this.targetSwordQuat.set(
                Number.isFinite(qx) ? qx : 0,
                Number.isFinite(qy) ? qy : 0,
                Number.isFinite(qz) ? qz : 0,
                Number.isFinite(qw) ? qw : 1
            );
            if (this.targetSwordQuat.lengthSq() < 1e-8) {
                this.targetSwordQuat.identity();
            } else {
                this.targetSwordQuat.normalize();
            }
        }
        if (!combat.scythe && !combat.hasBow && !combat.unarmed && hasIncomingPos && hasIncomingQuat) {
            if (state.pos) {
                _tempSenderPos.set(
                    Number(state.pos.x) || 0,
                    Number(state.pos.y) || 0,
                    Number(state.pos.z) || 0
                );
            } else {
                _tempSenderPos.copy(this.targetPos);
            }
            const senderYaw = (typeof state.yaw === 'number') ? state.yaw : this.targetYaw;
            _invYawQuat.setFromAxisAngle(_yAxis, -senderYaw);

            this.targetLocalSwordPos.copy(this.targetSwordPos).sub(_tempSenderPos).applyQuaternion(_invYawQuat);
            // Tether clamp around body torso center (0, 3.8, 0) in local space so corrupted packets cannot detach arm
            const relX = this.targetLocalSwordPos.x;
            const relY = this.targetLocalSwordPos.y - 3.8;
            const relZ = this.targetLocalSwordPos.z;
            const tetherSq = relX * relX + relY * relY + relZ * relZ;
            if (tetherSq > 20.25) { // 4.5m max radius
                const scaleBack = 4.5 / Math.sqrt(tetherSq);
                this.targetLocalSwordPos.set(relX * scaleBack, 3.8 + relY * scaleBack, relZ * scaleBack);
            }

            this.targetLocalSwordQuat.multiplyQuaternions(_invYawQuat, this.targetSwordQuat).normalize();
            this.hasSwordPose = true;

            if (!this._swordPoseInitialized) {
                this.localSwordPos.copy(this.targetLocalSwordPos);
                this.localSwordQuat.copy(this.targetLocalSwordQuat);
                this._swordPoseInitialized = true;
            }
        }
        if (combat.bladeBase) {
            this.targetBladeBase.set(
                Number(combat.bladeBase.x) || 0,
                Number(combat.bladeBase.y) || 0,
                Number(combat.bladeBase.z) || 0
            );
        }
        if (combat.bladeTip) {
            this.targetBladeTip.set(
                Number(combat.bladeTip.x) || 0,
                Number(combat.bladeTip.y) || 0,
                Number(combat.bladeTip.z) || 0
            );
        }

        const prevSwinging = this.isSwinging;
        this.pressure = (state.pressure ?? combat.pressure) & 63;
        this.isSwinging = !this.bind && !!combat.isSwinging;
        this.swordHeld = !this.bind && !!combat.swordHeld;
        this.isGuarding = !this.bind && !!combat.isGuarding;

        const rawHasSword = (state.hasSword !== undefined)
            ? state.hasSword
            : (combat.hasSword !== undefined ? combat.hasSword : true);
        this.hasBow = !!combat.hasBow;
        this.scythe = !this.hasBow && !rawHasSword && !combat.unarmed && !!combat.scythe;
        this.hasSword = !this.hasBow && !!rawHasSword;
        if (this.scythe) {
            this.scytheRig ??= new ScytheRig(this.scene, this.skeleton);
            this.animator.scytheStroke = this.scytheRig.stroke;
            this.scytheRig.sync(combat, this.targetPos, this.targetYaw, this.targetPitch);
        } else if (this.scytheRig && this.animator.scytheStroke) {
            this.animator.scytheStroke = null;
            this.scytheRig.hide();
        }
        if (this.hasBow) {
            this.isSwinging = this.swordHeld = this.isGuarding = false;
            this.bowRig ??= new YumiRig(this.scene, this.skeleton);
            this.animator.yumiStroke = this.bowRig.stroke;
            this.bowPressed = !!combat.bowHeld;
            // A jumping archer raises the stave before the string has power.
            this.bowHeld = this.bowPressed && (!this.isGrounded || combat.ikWeight > 0);
            const weight = THREE.MathUtils.clamp(Number(combat.ikWeight) || 0, 0, 1);
            this.bowPower = this.bowHeld ? weight : 0;
            const dir = combat.swordPos;
            if (dir && Math.abs(Math.hypot(dir.x, dir.y, dir.z) - 1) < 0.01) {
                this.bowTarget.copy(dir).normalize();
                if (!this.bowRig.bow.visible || this.bowTarget.dot(this.bowDirection) < -0.98) {
                    this.bowDirection.copy(this.bowTarget);
                }
            }
        } else this.bowRig?.hide();

        const rawIk = (typeof state.ikWeight === 'number')
            ? state.ikWeight
            : (typeof combat.ikWeight === 'number' ? combat.ikWeight : null);

        if (!this.hasSword || !this.hasSwordPose) {
            this.targetIkWeight = 0.0;
        } else if (rawIk !== null) {
            const clampedIk = Math.max(0.0, Math.min(1.0, rawIk));
            this.targetIkWeight = this.swordHeld ? Math.max(clampedIk, 1.0) : clampedIk;
        } else {
            this.targetIkWeight = (this.swordHeld || this.isSwinging) ? 1.0 : 0.0;
        }

        const tpMove = (typeof combat.tpMove === 'string' && combat.tpMove)
            ? combat.tpMove
            : (typeof state.tpMove === 'string' ? state.tpMove : '');
        const tpSeq = (typeof combat.tpSeq === 'number')
            ? combat.tpSeq
            : (typeof state.tpSeq === 'number' ? state.tpSeq : 0);
        const tpPhase = (typeof combat.tpPhase === 'number')
            ? combat.tpPhase
            : (typeof state.tpPhase === 'number' ? state.tpPhase : 0);
        this._remoteTpMove = tpMove;
        this._remoteTpPhase = tpPhase;
        const bowMove = this.hasBow && getStrike(tpMove);
        if (bowMove?.entry === 'yumi' && !combat.bowHeld && Number.isFinite(tpPhase)) {
            if (tpSeq !== this.bashSeq) this.bashAge = 0;
            this.bowMove = bowMove;
            this.bashSeq = tpSeq;
            this.bashAge = Math.max(this.bashAge, Math.min(tpPhase, bowMove.duration));
        } else {
            this.bowMove = null;
            this.bashAge = -1;
        }
        this.unarmed = !this.hasSword && !this.hasBow && !!combat.unarmed;
        this.animator.unarmed.sync(this.unarmed, !!combat.isGuarding, tpMove, tpSeq, tpPhase);
        if (this.scythe || this.unarmed) {
            this.isSwinging = this.isGuarding = this.swordHeld = false;
            this.pressure = 0;
            if (this.animator.tpAttackActive) this.animator.cancel3PAttack();
        }

        // Defer a fresh sequence during recoil. A later active snapshot
        // can still start it, while a cancelled move has no tpMove.
        if (this.bind) this._lastTpSeq = tpSeq;
        else if (this.hasSword && this.animator && !this.swordHeld && this._clashRecoilTimer <= 0) {
            const fresh = tpSeq !== this._lastTpSeq &&
                (!this._lastTpSeq || ((tpSeq - this._lastTpSeq) & 65535) < 32768);
            if (tpSeq > 0 && fresh && tpMove && typeof this.animator.playRemote3PAttack === 'function') {
                // Replicate exact context-aware full-body combo move immediately (both 3P and unified 1P Tap strikes,
                // even on frame-0 while 1P SwordArmIK weight is still ramping down from 1.0 -> 0.0)
                this._lastTpSeq = tpSeq;
                if (tpPhase < 3) {
                    this.animator.playRemote3PAttack(tpMove, this._puppetPhysics);
                    // Estimate the same arc from the first received pose.
                    // Never steer a remote player's heading or movement.
                    if (tpMove === 'air_1' && this.targetPitch < .29) {
                        const local = this.networkManager?.engine?.player?.body?.physics;
                        if (local?.position && local.options?.gravity) {
                            const dx = local.position.x - this.targetPos.x, dz = local.position.z - this.targetPos.z;
                            const distance = Math.hypot(dx, dz);
                            if (distance <= AIR_CUT_RANGE && dx * Math.sin(this.targetYaw) + dz * Math.cos(this.targetYaw) > .5 * distance)
                                this.animator.angleAirCut(this.targetPos.y - local.position.y, this.velocity.y, local.options.gravity, tpPhase);
                        }
                    }
                } else this.animator.cancel3PAttack();
            } else if (tpPhase === 0 && this.animator.tpAttackActive && this.animator.tpAttackPhase <= 2 && tpSeq === this._lastTpSeq && !this.isSwinging) {
                // Opponent cancelled attack early (guard / clash / freestyle switch)
                if (typeof this.animator.cancel3PAttack === 'function') {
                    this.animator.cancel3PAttack();
                }
            } else if (this.targetIkWeight < 0.5 && this.isSwinging && !prevSwinging && !this.animator.tpAttackActive && typeof this.animator.triggerSlash === 'function') {
                // Backwards-compatible fallback when older client sends only isSwinging without tpMove/tpSeq
                this.animator.triggerSlash();
                if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
                    window.audioManager.playSwordSwoosh(1.2, 0.0);
                }
            } else if (this.targetIkWeight >= 0.5 && this.isSwinging && !prevSwinging && !this.animator.tpAttackActive) {
                if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
                    window.audioManager.playSwordSwoosh(1.2, 0.0);
                }
            }
        } else if (this.isSwinging && !prevSwinging) {
            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
                window.audioManager.playSwordSwoosh(1.2, 0.0);
            }
        }

        // Only advance a matching stroke. Do not play the gather, swoosh
        // or sparks again when a delayed snapshot crosses a phase boundary.
        const anim = this.animator;
        if (this.hasSword && anim?.tpAttackActive && tpSeq === this._lastTpSeq &&
            tpMove === anim.tpAttackMoveId && tpPhase >= 1 && Number.isFinite(tpPhase)) {
            anim.syncRemoteStroke(tpPhase);
        }

        if (typeof state.hp === 'number' && !this.isDead) {
            this.health = Math.max(0, Math.min(this.maxHealth, state.hp));
        }
    }

    _cutEffects(move) {
        const env = globalThis.window;
        if (!move || !env) return;
        env.audioManager?.playSwordSwoosh?.(move.isHeavy ? 1.85 : 1.35, 0);
        const fx = env.particleIntegration || env.particleSystem;
        if (!fx?.fire || fx.disposed || (!move.scrapeSparks && !move.skidSpinDust && !move.airRush)) return;
        const pos = this._remoteFxPos, dir = this._remoteFxDir;
        pos.x = this.worldPos.x;
        pos.y = this.worldPos.y + 0.14;
        pos.z = this.worldPos.z;
        dir.x = 0;
        dir.y = 0.72;
        dir.z = 0;
        if (move.scrapeSparks && env.physicalSparks?.grindBurst) {
            env.physicalSparks.grindBurst(pos, dir, 0.72, this.worldPos.y);
        } else {
            this._cutDust.power = move.id === 'sprint_3' ? 1.25 : 0.90;
            fx.fire(move.scrapeSparks ? 'swordSpark' : 'dashJump', this._cutDust);
        }
    }

    _playMotion(now) {
        const pos = this._predictedTarget;
        const vel = this._sampleVelocity;
        if (!this._snapCount) {
            pos.copy(this.targetPos);
            vel.copy(this.velocity);
            this._sampleYaw = this.targetYaw;
            this._samplePitch = this.targetPitch;
            return;
        }
        const ring = this._snapRing, size = ring.length;
        let b = ring[(this._snapHead - 1 + size) % size];
        const target = now - this._clockOffset - this._interpDelayMs;
        let t = target;
        if (this._lastPlaybackMs) {
            // Slew playback speed instead of jumping backwards when
            // target delay changes. Never chase time past a frozen pose.
            const dt = Math.max(0, now - this._lastPlaybackMs);
            const last = this._lastRenderSampleMs;
            t = THREE.MathUtils.clamp(target, last + dt * 0.78, last + dt * 1.14);
        }
        this._lastPlaybackMs = now;
        this._lastRenderSampleMs = t = Math.min(t, b.t + 125);
        if (t < b.t) {
            for (let i = 2; i <= this._snapCount; ++i) {
                const a = ring[(this._snapHead - i + size) % size];
                if (a.t <= t && a.t < b.t) {
                    const span = Math.min(70, b.t - a.t) * 0.001;
                    const u = (t - a.t) / (b.t - a.t);
                    const mix = u * u * (3 - 2 * u);
                    const left = u * (1 - u) * (1 - u);
                    const right = u * u * (u - 1);
                    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                    pos.set(
                        a.x + mix * dx + left * tangent(a.vx, span, dx) + right * tangent(b.vx, span, dx),
                        a.y + mix * dy + left * tangent(a.vy, span, dy) + right * tangent(b.vy, span, dy),
                        a.z + mix * dz + left * tangent(a.vz, span, dz) + right * tangent(b.vz, span, dz)
                    );
                    vel.set(a.vx + u * (b.vx - a.vx), a.vy + u * (b.vy - a.vy), a.vz + u * (b.vz - a.vz));
                    const turn = b.yaw - a.yaw;
                    this._sampleYaw = a.yaw + u * Math.atan2(Math.sin(turn), Math.cos(turn));
                    this._samplePitch = a.pitch + u * (b.pitch - a.pitch);
                    return;
                }
                b = a;
            }
        }
        // Coast through one short gap. Integrate the deceleration to
        // rest so the body and its gait settle together without rewinding.
        const late = Math.max(0, t - b.t);
        const brake = Math.max(0, late - 35) / 90;
        const seconds = (late - 45 * brake * brake) * 0.001;
        vel.set(b.vx, b.vy, b.vz);
        pos.set(b.x, b.y, b.z).addScaledVector(vel, seconds);
        vel.multiplyScalar(1 - brake);
        this._sampleYaw = b.yaw;
        this._samplePitch = b.pitch;
    }

    /**
     * Frame-rate-independent interpolation & GPU trail update (called every frame in GameEngine.animate)
     */
    update(playerOrDt, maybeDt) {
        const dt = typeof maybeDt === 'number' ? maybeDt : (typeof playerOrDt === 'number' ? playerOrDt : 0.016);
        if (this.hitCooldown > 0) this.hitCooldown = Math.max(0, this.hitCooldown - dt);
        if (this.pushCooldown > 0) this.pushCooldown = Math.max(0, this.pushCooldown - dt);

        if (this._hitFlashTimer > 0) {
            this._hitFlashTimer = Math.max(0, this._hitFlashTimer - dt);
            this._lightContact(this._hitFlashTimer / 0.105);
        }

        if (this.isDead) {
            this.actionTrail.hide();
            if (this.fallen) this._fall(dt);
            if (this._airbornePlates) this._airbornePlates.update(dt);
            if (this.trail) {
                this._trailState.active = false;
                this._trailState.phase = 'idle';
                this.trail.update(dt, performance.now() * 0.001, this._trailState);
            }
            return;
        }

        const now = performance.now();
        this._playMotion(now);
        const bodyAlpha = 1 - Math.exp(-50 * dt);
        const swordAlpha = 1 - Math.exp(-42 * dt);
        const desiredYaw = this._sampleYaw;
        const desiredPitch = this._samplePitch;

        // A large correction can be a buffered sprint. Only applyTeleport
        // and spawn/reset own instantaneous position changes.
        const distance = this.worldPos.distanceTo(this._predictedTarget);
        const maxRate = this.isDashing3D ? 132 : 72;
        const rate = Math.min(maxRate, 12 + this._sampleVelocity.length() + 9 * distance);
        const travel = Math.min(0.05, dt) * rate;
        this.worldPos.lerp(this._predictedTarget,
            distance * bodyAlpha > travel ? travel / distance : bodyAlpha);
        this.mesh.position.copy(this.worldPos);

        // Smooth shortest-angle yaw interpolation (O(1), immune to non-finite/large yaw)
        const rawYawDiff = desiredYaw - this.currentYaw;
        const yawDiff = Math.atan2(Math.sin(rawYawDiff), Math.cos(rawYawDiff));
        this.currentYaw = Math.atan2(Math.sin(this.currentYaw + yawDiff * bodyAlpha), Math.cos(this.currentYaw + yawDiff * bodyAlpha));
        this.mesh.rotation.y = this.currentYaw;

        // Smooth vertical look pitch
        this.currentPitch += (desiredPitch - this.currentPitch) * bodyAlpha;

        // Step Procedural Gait, Slide, Jump, Air-Slide, Sprint-Carve & 3P Combat Animator (Zero-GC)
        if (this.animator) {
            const pp = this._puppetPhysics;
            const stateAlpha = 1.0 - Math.exp(-18.0 * dt);
            this.currentSlideFactor += (this.targetSlideFactor - this.currentSlideFactor) * stateAlpha;
            this.currentSkidRatio += (this.targetSkidRatio - this.currentSkidRatio) * stateAlpha;
            this.currentCrouch += (this.targetCrouch - this.currentCrouch) * stateAlpha;
            if (this.currentSlideFactor < 0.002 && this.targetSlideFactor === 0) this.currentSlideFactor = 0;
            if (this.currentSkidRatio < 0.002 && this.targetSkidRatio === 0) this.currentSkidRatio = 0;
            if (this.currentCrouch < 0.002 && this.targetCrouch === 0) this.currentCrouch = 0;

            // Legacy updates carry no time for the gait. Keep the latest
            // direction paired with sprint and slide flags on that path.
            pp.velocity.copy(this._timed ? this._sampleVelocity : this.velocity);
            pp.yaw = this.currentYaw;
            pp.yawVel += (this.targetYawVel - pp.yawVel) * stateAlpha;
            pp.turnLeadYaw += (this.targetTurnLeadYaw - pp.turnLeadYaw) * stateAlpha;
            pp.grounded = this.isGrounded;
            pp.isSprinting = this.isSprinting;
            pp.isSliding = this.isSliding;
            pp.activeSlideFactor = this.isSliding ? this.currentSlideFactor : 0.0;
            pp.slideTimer = this.isSliding ? 0.5 : 0.0;
            pp.skidRatio = this.currentSkidRatio;
            pp.crouchAmount = this.currentCrouch;
            pp.isDashing3D = this.isDashing3D;
            pp.groundNormal.lerp(this.targetGroundNormal, stateAlpha);
            if (pp.groundNormal.lengthSq() > 0.001) pp.groundNormal.normalize();
            else pp.groundNormal.set(0, 1, 0);

            const impDecay = Math.exp(-8.5 * dt);
            pp.suddenImpulse.multiplyScalar(impDecay);
            if (pp.suddenImpulse.lengthSq() < 1e-4) pp.suddenImpulse.set(0, 0, 0);
            pp.suddenImpulseAge = Math.min(10.0, pp.suddenImpulseAge + dt);

            const horizSpeed = Math.hypot(pp.velocity.x, pp.velocity.z);
            const deltaV = horizSpeed - this._prevPuppetSpeed;
            this._prevPuppetSpeed = horizSpeed;
            const refWalk = (this.animator && this.animator.options && this.animator.options.walkSpeed) || (2.2 * SCALE);
            pp.normAccel = THREE.MathUtils.clamp(deltaV / Math.max(0.001, dt * refWalk * 40.0), -1.0, 1.0);
            pp.speedNorm = Math.min(2.5, horizSpeed / refWalk);

            if (typeof this.targetCamYaw === 'number') {
                let lookDiff = this.targetCamYaw - (this.currentYaw - Math.PI);
                lookDiff = Math.atan2(Math.sin(lookDiff), Math.cos(lookDiff));
                pp.lookDeltaYaw = lookDiff;
            } else {
                pp.lookDeltaYaw = 0;
            }

            const engaged = this.hasSword && !this.isGuarding && this._clashRecoilTimer <= 0 &&
                (this.swordHeld || (this.isSwinging && this.targetIkWeight > 0));
            this.animator.pressing = !!this.pressure && !this.bind;
            this.animator.guard.held = this.hasSword && this.isGuarding && !this.isSwinging;
            const local = this.networkManager?.engine?.player || globalThis.window?.gameEngine?.player;
            this.animator.dynamics.opponent = this.hasSword && !local?.isDead ? local?.body?.physics?.position : null;
            this.animator.updateSwordBalance(dt, this.targetBladeBase, this.targetBladeTip,
                this.targetYaw, engaged, this.isSwinging);
            if (this.scythe) {
                const rig = this.scytheRig;
                rig.stage(rig.move, rig.age, rig.seq, dt, pp);
            }
            if (this.hasBow) this.bowRig?.stage(this.bowMove, this.bashAge, this.bashSeq, dt, pp);
            const cutting = this.animator.tpIsCutting;
            this.animator.update(dt, pp, this.currentPitch);
            if (!cutting && this.animator.tpIsCutting && this.hasSword && !this.bind) {
                this._cutEffects(this.animator._tpMove);
            }
        }

        // 2. Smooth 6-DOF Body-Relative Sword Pose & IK Weight Interpolation
        if (this.hasSwordPose) {
            this.localSwordPos.lerp(this.targetLocalSwordPos, swordAlpha);
            this.localSwordQuat.slerp(this.targetLocalSwordQuat, swordAlpha);
        }
        const ikAlpha = 1.0 - Math.exp(-22.0 * dt);
        this.currentIkWeight += (this.targetIkWeight - this.currentIkWeight) * ikAlpha;
        if (Math.abs(this.currentIkWeight - this.targetIkWeight) < 0.002) {
            this.currentIkWeight = this.targetIkWeight;
        }

        const tpAttackFkFactor = (this.animator && this.animator.tpAttackActive && !this.swordHeld)
            ? (1.0 - Math.max(0.0, Math.min(1.0, this.animator.tpAttackWeight || 0.0)))
            : 1.0;

        const effectiveIkWeight = (this.hasSword && this.hasSwordPose)
            ? this.currentIkWeight * (1.0 - this.animator.guard.weight) * tpAttackFkFactor
            : 0.0;

        if (this.sword) {
            this.sword.visible = Boolean(this.hasSword && !this.isDead);
            const palm = this.skeleton.palmR;
            const pitch = this.hasSword ? PALM_PITCH : 0;
            if (palm && palm.rotation.x !== pitch) palm.rotation.x = pitch;
            this.sword.position.copy(this._gripLocalPos);
            this.sword.quaternion.copy(this._gripLocalQuat);
        }

        // 3. Reconstruct 1P / Freestyle Right Arm & Katana Pose via Analytical Two-Bone IK
        const skel = this.skeleton;
        const uarmR = skel ? skel.getBone('uarmR') : null;
        const farmR = skel ? skel.getBone('farmR') : null;
        const handR = skel ? skel.getBone('handR') : null;
        const spine = skel ? skel.getBone('spine') : null;

        let meshWorldUpdated = false;
        if (effectiveIkWeight > 0.001 && uarmR && farmR && handR && this.mesh) {
            this._applyRemoteArmIK(effectiveIkWeight, uarmR, farmR, handR, spine);
            meshWorldUpdated = true;
        } else if (handR) {
            handR.quaternion.identity();
            // Mirror 3P Procedural Tap-Attack wrist blade-edge alignment & whip on remote puppet
            if (this.animator && this.animator.tpWristWeight > 0.001 && this.animator.tpWristEuler) {
                _tpWristQuat.setFromEuler(this.animator.tpWristEuler);
                if (this.animator.tpWristWeight >= 0.999) {
                    handR.quaternion.copy(_tpWristQuat);
                } else {
                    handR.quaternion.slerp(_tpWristQuat, this.animator.tpWristWeight);
                }
            }
        }

        // 5. Reciprocal Weapon Clash Recoil Decay & Dynamic Arm Bone Recoil
        if (this._clashRecoilTimer > 0) {
            this._clashRecoilTimer = Math.max(0, this._clashRecoilTimer - dt);
            if (uarmR && farmR && handR) {
                applyArmRecoil(uarmR, farmR, handR, 1 - this._clashRecoilTimer / 0.22,
                    this._clashResponse.intensity, this._clashResponse.side);
            }
        }

        if (this.bind) this.bind.align(handR, this.bladeRootNode, this.bladeTipNode);
        else if (this.animator?.pressWeight) presentBlade(handR, this.bladeRootNode, this.bladeTipNode,
            this.worldPos, this.currentYaw, this.animator.pressWeight);
        if (this.scythe && !this.isDead) {
            const rig = this.scytheRig;
            if (this.animator.scytheWeight) rig.plantRemoteFeet(this._puppetPhysics);
            rig.update(dt, this._puppetPhysics, false);
            if (rig.move) rig.age = Math.min(rig.move.duration, rig.age + dt * 1000 * rig.rate);
        }
        if (this.hasBow && !this.isDead) {
            this.bowDirection.lerp(this.bowTarget, 1 - Math.exp(-34 * dt)).normalize();
            this.bowRig.update(dt, this.currentYaw, this.bowDirection, null, this.bowHeld,
                this.bowPower, false, this.bashAge, this.bashSeq, this.bowPressed, this._puppetPhysics);
            if (this.bowMove) this.bashAge = Math.min(this.bowMove.duration, this.bashAge + dt * 1000);
        }
        // 6. Read endpoints after recoil. Leave the sword seated in the grip.
        if (this.sword) {
            if (meshWorldUpdated && uarmR) {
                // Only right arm + socketed sword changed after _applyRemoteArmIK's full traversal
                uarmR.updateMatrixWorld(true);
            } else if (this.mesh) {
                this.mesh.updateMatrixWorld(true);
            }
            this.sword.getWorldPosition(this.swordPos);
            this.sword.getWorldQuaternion(this.swordQuat);

            if (this.bladeRootNode) {
                this.bladeRootNode.getWorldPosition(this.bladeBase);
            }
            if (this.bladeTipNode) {
                this.bladeTipNode.getWorldPosition(this.bladeTip);
            }
        }

        // Only rendering may sleep. Interpolation, blade sockets, hit tests and
        // cooldowns above remain authoritative even when the opponent is behind us.
        const bounds = this.renderBounds;
        const scale = this.mesh.scale.x;
        bounds.center.copy(this.worldPos);
        bounds.center.y += 0.85 * SCALE * scale;
        bounds.radius = 1.85 * SCALE * scale;
        if (this.hasSword) {
            bounds.radius = Math.max(bounds.radius, bounds.center.distanceTo(this.bladeTip) + 1.5 * scale);
        }
        const frustum = this.networkManager?.engine?.frustumCuller?.frustum;
        const visible = !frustum || frustum.intersectsSphere(bounds);
        if (!visible && this.inCamera) {
            this.trail?.breakTrail?.();
            this.trail?.clear?.();
        }
        this.inCamera = visible;
        if (visible) this.actionTrail.body(this.animator, false);
        else {
            this.actionTrail.hide();
            this.bowRig?.arc.hide();
        }
        const glint = this.windupGlint;
        const a = this.animator;
        glint.visible = !!(visible && this.hasSword && this.sword && !this.bind && !this.swordHeld &&
            a?.tpAttackPhase === 1 && a._tpWindupDur >= 0.117 && this._clashRecoilTimer <= 0);
        if (glint.visible) {
            const u = Math.min(1, a._tpTime / a._tpWindupDur);
            // Brightest just before commitment. The first movement is the tell.
            const pulse = THREE.MathUtils.smoothstep(u, 0.06, 0.72) * (1 - THREE.MathUtils.smoothstep(u, 0.72, 1));
            glint.position.lerpVectors(this.bladeBase, this.bladeTip, 0.58 + 0.36 * u);
            // Bring the highlight just off the metal, retaining scene depth.
            const eye = (this.networkManager?.engine || globalThis.window?.gameEngine)?.camera?.position;
            const distance = eye ? glint.position.distanceTo(eye) : 12;
            if (eye) glint.position.lerp(eye, Math.min(0.02, 0.085 / Math.max(0.1, distance)));
            const size = (0.85 + 1.18 * pulse) * (a.tpAttackIsHeavy ? 1.14 : 1);
            glint.scale.setScalar(Math.min(0.19 * distance, size));
            glint.material.color.setHex(a.tpAttackIsHeavy ? 0xffaf57 : 0xa4eaff).multiplyScalar(2.25);
            glint.material.opacity = 0.16 + 0.78 * pulse;
        }
        this.mesh.visible = visible; // The sun pass can retain off-camera casters below.

        const cloth = this.skeleton?.ronin?.cloth;
        if (cloth) {
            const eye = this.networkManager?.engine?.camera?.position;
            const distant = eye && eye.distanceToSquared(this.worldPos) > 42 * 42;
            cloth.update(dt, this._puppetPhysics, !visible || distant, this.animator.unarmed.weight);
        }

        // Footstep events precede the pose solve. Read this tick's boot after
        // it and project onto the ground plane from the replicated normal.
        if (this._stepFoot) {
            const motion = globalThis.window?.particleIntegration?.motion;
            if (visible && this.isGrounded && !this.isSliding) {
                const foot = this._stepFoot.getWorldPosition(this._stepPosition);
                const n = this._puppetPhysics.groundNormal, p = this.worldPos;
                const rise = n.y > 0.5 ? ((p.x - foot.x) * n.x + (p.z - foot.z) * n.z) / n.y : 0;
                if (!this.networkManager?.engine?.arena?.step(foot, this.velocity, true)) motion?.step(foot, this.velocity, p.y + rise);
            }
            this._stepFoot = null;
        }

        // Update Remote Player's Plasma Sword Trail (synced to both 1P freestyle & 3P procedural cuts)
        const remoteTpCutting = Boolean(this.animator && this.animator.tpIsCutting);
        const activeSwing = Boolean(this.isSwinging || remoteTpCutting);
        this._wasSwinging = activeSwing;
        if (this.trail && this.inCamera) {
            const nowSec = performance.now() * 0.001;
            const isAttacking = Boolean(this.hasSword && (activeSwing || this.swordHeld));

            this._trailState.active = isAttacking;
            this._trailState.phase = activeSwing ? 'active' : (this.swordHeld ? 'windup' : 'idle');
            this._trailState.progress = remoteTpCutting ? (this.animator.tpAttackProgress || 0.5) : 0.5;
            this._trailState.power = remoteTpCutting ? (this.animator.tpAttackPower || 1.2) : (this.isSwinging ? 1.0 : 0.65);

            this.trail.update(dt, nowSec, this._trailState);
        }
        if (this._airbornePlates) {
            this._airbornePlates.update(dt);
        }
    }

    // Called after the sun follows the player. A shadow can enter the camera
    // while its owner is just outside it. Three still clips individual meshes.
    updateShadowVisibility(frustum) {
        const wasInSun = this.inSun;
        this.inSun = (!this.isDead || !!this.fallen) && frustum.intersectsSphere(this.renderBounds);
        this.mesh.visible = !!this.fallen || (!this.isDead && (this.inCamera || this.inSun));
        return wasInSun !== this.inSun;
    }

    /**
     * Reconstructs remote 1P/freestyle right arm & katana orientation via analytical Two-Bone IK (Zero-GC).
     * Extracted from update() so V8 TurboFan compiles both hot methods to unboxed machine code.
     * @private
     */
    _applyRemoteArmIK(effectiveIkWeight, uarmR, farmR, handR, spine) {
        _fkUarmQuat.copy(uarmR.quaternion);
        _fkFarmQuat.copy(farmR.quaternion);
        _fkHandQuat.identity();
        // Layer active full-body combat wrist alignment during IK <-> FK handoff frames so blade slerps cleanly
        if (this.animator && this.animator.tpWristWeight > 0.001 && this.animator.tpWristEuler) {
            _tpWristQuat.setFromEuler(this.animator.tpWristEuler);
            if (this.animator.tpWristWeight >= 0.999) {
                _fkHandQuat.copy(_tpWristQuat);
            } else {
                _fkHandQuat.slerp(_tpWristQuat, this.animator.tpWristWeight);
            }
        }

        _puppetYawQuat.setFromAxisAngle(_yAxis, this.currentYaw);
        _desiredSwordPos.copy(this.localSwordPos).applyQuaternion(_puppetYawQuat).add(this.worldPos);
        _desiredSwordQuat.multiplyQuaternions(_puppetYawQuat, this.localSwordQuat).normalize();

        _handTargetQuat.multiplyQuaternions(_desiredSwordQuat, this._gripLocalQuatInv).normalize();
        _rotatedGripOffset.copy(this._gripLocalPos).applyQuaternion(_handTargetQuat);
        _handTargetPos.subVectors(_desiredSwordPos, _rotatedGripOffset);

        this.mesh.updateMatrixWorld(true);
        uarmR.getWorldPosition(_shoulderWorldPos);
        if (spine) {
            spine.getWorldQuaternion(_spineWorldQuat);
        } else {
            _spineWorldQuat.copy(_puppetYawQuat);
        }

        _elbowPoleVec.set(-0.40, -0.25, -0.70).applyQuaternion(_spineWorldQuat).normalize();
        this._armIkSolver.solve(_shoulderWorldPos, _handTargetPos, _elbowPoleVec, _ikResult);

        _invSpineQuat.copy(_spineWorldQuat).invert();
        _ikUpperQuat.multiplyQuaternions(_invSpineQuat, _ikResult.upperWorldQuaternion);

        _invUarmQuat.copy(_ikResult.upperWorldQuaternion).invert();
        _ikLowerQuat.multiplyQuaternions(_invUarmQuat, _ikResult.lowerWorldQuaternion);

        _invFarmQuat.copy(_ikResult.lowerWorldQuaternion).invert();
        _ikHandQuat.multiplyQuaternions(_invFarmQuat, _handTargetQuat);

        if (_fkUarmQuat.dot(_ikUpperQuat) < 0) _ikUpperQuat.set(-_ikUpperQuat.x, -_ikUpperQuat.y, -_ikUpperQuat.z, -_ikUpperQuat.w);
        if (_fkFarmQuat.dot(_ikLowerQuat) < 0) _ikLowerQuat.set(-_ikLowerQuat.x, -_ikLowerQuat.y, -_ikLowerQuat.z, -_ikLowerQuat.w);
        if (_fkHandQuat.dot(_ikHandQuat) < 0) _ikHandQuat.set(-_ikHandQuat.x, -_ikHandQuat.y, -_ikHandQuat.z, -_ikHandQuat.w);

        if (effectiveIkWeight >= 0.999) {
            uarmR.quaternion.copy(_ikUpperQuat);
            farmR.quaternion.copy(_ikLowerQuat);
            handR.quaternion.copy(_ikHandQuat);
        } else {
            uarmR.quaternion.copy(_fkUarmQuat).slerp(_ikUpperQuat, effectiveIkWeight);
            farmR.quaternion.copy(_fkFarmQuat).slerp(_ikLowerQuat, effectiveIkWeight);
            handR.quaternion.copy(_fkHandQuat).slerp(_ikHandQuat, effectiveIkWeight);
        }
    }

    /**
     * Called automatically by local `SlashAbility` when the local player's sword hits this RemotePlayer.
     */
    onHit(hitPos, attackerOrigin, bladeVelocity) {
        if (this.isDead) return;

        // 1. Check for frontal Blade-on-Blade Sword Clash (Parry) first!
        const localPlayer = typeof window !== 'undefined' && window.gameEngine && window.gameEngine.player;
        const localSlash = localPlayer && localPlayer.slashAbility;
        const localPhys = localPlayer && localPlayer.body && localPlayer.body.physics;
        const attackerFacingOk = !localPhys || isFacingTargetXZ(localPhys.position, localPhys.yaw, this.worldPos);
        if (
            (this.isSwinging || this.isGuarding) &&
            attackerOrigin &&
            isFacingTargetXZ(this.worldPos, this.currentYaw, attackerOrigin) &&
            attackerFacingOk &&
            localSlash &&
            localSlash._nodeWorldPositions &&
            localSlash._nodeWorldPositions.length >= 2
        ) {
            const nwp = localSlash._nodeWorldPositions;
            const localBase = nwp[0];
            const localTip = nwp[nwp.length - 1];
            const clashPoint = this._clashPoint;
            const segDist = segmentToSegmentDistance(localBase, localTip, this.bladeBase, this.bladeTip, clashPoint);

            if (segDist <= edgeTolerance(this.pressure || localSlash.bind?.intent)) {
                if (this.networkManager) {
                    const pressure = this.pressure || localSlash?.bind?.intent;
                    this.networkManager.sendClash(clashPoint);
                    if (pressure && this.networkManager.isConnected) {
                        if (!localSlash?._clashRecoilTimer) localSlash?.bind?.anticipate();
                        return 'clash';
                    }
                }
                if (localPlayer && typeof localPlayer.applySwordClash === 'function') {
                    localPlayer.applySwordClash(clashPoint, this.worldPos);
                } else if (localSlash && typeof localSlash.triggerClashRecoil === 'function') {
                    localSlash.triggerClashRecoil(clashPoint);
                }
                this.triggerClash(clashPoint);
                return 'clash';
            }
        }

        // Send a candidate contact. A braced fighter or late intercept can
        // change the reaction, so wait for the result before flashing a hit.
        if (attackerOrigin) {
            this._tempDir.subVectors(this.worldPos, attackerOrigin);
            if (this._tempDir.lengthSq() > 1e-6) this._tempDir.normalize();
            else this._tempDir.set(0, 0, 1);
        } else {
            this._tempDir.set(0, 0, 1);
        }

        const localAnim = localPlayer && localPlayer.body && localPlayer.body.animator;
        const isFallingHeavy = Boolean(localPhys && !localPhys.grounded && localPhys.velocity && localPhys.velocity.y < -8.0);
        const isHeavy = Boolean(
            isFallingHeavy ||
            (localAnim && localAnim.tpIsCutting && localAnim.tpAttackIsHeavy) ||
            (localPlayer && localPlayer.comboCount >= 2)
        );
        const hitDamage = isHeavy ? 32 : 25;
        let slashDir = { x: this._tempDir.x, y: 0.25, z: this._tempDir.z };
        if (bladeVelocity && (bladeVelocity.x * bladeVelocity.x + bladeVelocity.y * bladeVelocity.y + bladeVelocity.z * bladeVelocity.z) > 1e-5) {
            slashDir = { x: bladeVelocity.x, y: bladeVelocity.y, z: bladeVelocity.z };
        }

        const safeHitPos = hitPos || this.worldPos;
        if (this.networkManager) {
            this.networkManager.sendHit(this.id, hitDamage, {
                x: safeHitPos.x,
                y: safeHitPos.y,
                z: safeHitPos.z
            }, {
                x: this._tempDir.x,
                y: 0.25,
                z: this._tempDir.z
            }, { isHeavy, slashDir });
        }
    }

    onPush(pushDir, strength) {
        if (this.isDead) return;
        this.worldPos.addScaledVector(pushDir, strength * 0.35);
    }

    applyTeleport(pos) {
        if (!pos) return;
        this.skeleton?.ronin?.cloth?.reset();
        this._oldTeleportPos.copy(this.worldPos);
        this.worldPos.set(Number(pos.x) || 0, Number(pos.y) || 0, Number(pos.z) || 0);
        this.targetPos.copy(this.worldPos);
        this._resetMotion();
        this.velocity.set(0, 0, 0);
        this._hasPrevNetVel = false;
        this.actionTrail.hide();
        this.bowRig?.arc.hide();
        if (this.mesh) this.mesh.position.copy(this.worldPos);
        if (this.trail && typeof this.trail.breakTrail === 'function') {
            this.trail.breakTrail();
        }
        if (this.animator && typeof this.animator.triggerActionPose === 'function') {
            this.animator.triggerActionPose('teleport_blink', 1.0, 1);
        }
        // Mirror opponent spatial blink trail VFX & audio!
        if (typeof window !== 'undefined') {
            const fxSys = window.particleIntegration || window.particleSystem;
            if (fxSys && !fxSys.disposed && typeof fxSys.fire === 'function') {
                this._remoteFxPos.x = this._oldTeleportPos.x;
                this._remoteFxPos.y = this._oldTeleportPos.y + 2.2;
                this._remoteFxPos.z = this._oldTeleportPos.z;
                this._remoteFxPos2.x = this.worldPos.x;
                this._remoteFxPos2.y = this.worldPos.y + 2.2;
                this._remoteFxPos2.z = this.worldPos.z;
                try {
                    fxSys.fire('teleport', {
                        from: this._remoteFxPos,
                        to: this._remoteFxPos2
                    });
                } catch (_) {}
            }
            if (window.audioManager && typeof window.audioManager.playTeleport === 'function') {
                window.audioManager.playTeleport();
            }
        }
    }

    spawnAirbornePlate(platePos, dashDir, duration = 1.35, scale = 1.35, color = '#e1bf00', chainCount = 1) {
        if (!this.scene || !platePos || !dashDir) return;
        if (!this._airbornePlates) {
            this._airbornePlates = new AirBornePlatformManager(12);
        }
        const chain = Math.max(1, Math.min(6, Math.round(Number(chainCount) || 1)));
        this._tempPlatePos.set(Number(platePos.x) || 0, Number(platePos.y) || 0, Number(platePos.z) || 0);
        this._tempPlateDir.set(Number(dashDir.x) || 0, Number(dashDir.y) || 0, Number(dashDir.z) || -1).normalize();
        this._airbornePlates.spawn(this.scene, this._tempPlatePos, this._tempPlateDir, duration, scale, color, chain);
        if (this.animator && typeof this.animator.triggerActionPose === 'function') {
            this._remoteAirKickSide = this._remoteAirKickSide === 1 ? -1 : 1;
            const sinY = Math.sin(this.currentYaw || 0);
            const cosY = Math.cos(this.currentYaw || 0);
            const lat = THREE.MathUtils.clamp(this._tempPlateDir.x * cosY - this._tempPlateDir.z * sinY, -1.0, 1.0);
            this.animator.triggerActionPose('airborne_kick', 1.0 + chain * 0.08, this._remoteAirKickSide, this._tempPlateDir.y, lat);
        }
        if (typeof window !== 'undefined') {
            if (window.audioManager && typeof window.audioManager.playAirborneKick === 'function') {
                window.audioManager.playAirborneKick(chain, 0.85, this._tempPlatePos);
            }
            const fxSys = window.particleIntegration || window.particleSystem;
            if (fxSys && !fxSys.disposed && typeof fxSys.fire === 'function') {
                this._remoteFxPos.x = this._tempPlatePos.x;
                this._remoteFxPos.y = this._tempPlatePos.y;
                this._remoteFxPos.z = this._tempPlatePos.z;
                this._remoteFxDir.x = -this._tempPlateDir.x;
                this._remoteFxDir.y = -this._tempPlateDir.y;
                this._remoteFxDir.z = -this._tempPlateDir.z;
                try {
                    fxSys.fire('swordSpark', {
                        position: this._remoteFxPos,
                        direction: this._remoteFxDir,
                        power: 0.55 + (chain - 1) * 0.12
                    });
                } catch (_) {}
            }
        }
    }

    triggerClash(clashPos) {
        // A late confirmation must not interrupt a return already in windup.
        if (this.isDead || (this._clashConfirmed && this.hitCooldown > 0)) return;
        if (this._clashRecoilTimer <= 0 && this.animator.actionPoseType !== 'clash_recoil') {
            this._clashResponse.resolve(this.worldPos, this.currentYaw, clashPos, this.animator);
            this._startClashPose();
        }
        // Only a combat event can grant hit cooldown, never a pose snapshot.
        if (this._clashConfirmed) return;
        this._clashConfirmed = true;
        this.hitCooldown = Math.max(this.hitCooldown, COMBAT_CONSTANTS.CLASH_RECOVERY_MS / 1000);
        const hasLocalPlayer = Boolean(typeof window !== 'undefined' && window.gameEngine && window.gameEngine.player);
        if (!hasLocalPlayer && typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playSwordClash === 'function') {
            window.audioManager.playSwordClash(1.0, clashPos || this.worldPos);
        }
    }

    _startClashPose() {
        // The owner's impulse arrives through the position/velocity stream.
        // A second local push here corrupts blade positions and snaps back
        // when the next Hermite sample arrives.
        this._clashRecoilTimer = 0.22;
        this._clashConfirmed = false;
        this.animator.cancel3PAttack();
        const response = this._clashResponse;
        this.animator.triggerActionPose('clash_recoil', response.intensity, response.side, response.pitch);

        // Break blade trail
        if (this.trail && typeof this.trail.breakTrail === 'function') {
            this.trail.breakTrail();
        }
    }

    triggerHitFlash() {
        if (globalThis.window?.combatJuice?.reduced) return;
        this._hitFlashTimer = 0.105;
        this._lightContact(1);
    }

    // Keep the weave and silhouette legible on a hit. Ease the warm
    // reflection out over the first part of the physical reaction.
    _lightContact(weight) {
        const meshes = this.skeleton?.visualMeshes;
        if (!meshes) return;
        const strength = 0.095 * weight * weight;
        for (const key in meshes) {
            const material = meshes[key]?.material;
            if (!material?.emissive) continue;
            material.emissive.setHex(weight ? 0xffb477 : 0);
            material.emissiveIntensity = strength;
        }
    }

    // A remote KO has no Rapier bodies. Carry the last live pose away
    // from the blow, then let the shoulders and legs settle on the ground.
    triggerKnockdown(dir) {
        if (this.isDead) return;
        this.isDead = true;
        this.windupGlint.visible = false;
        this.health = 0;
        this.scytheRig?.hide();
        this.bowRig?.hide();
        if (this.sword) this.sword.visible = false;
        const axis = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
        if (axis.lengthSq() < 0.01) axis.set(-Math.cos(this.currentYaw), 0, Math.sin(this.currentYaw));
        // Sample the landing surface once, including for mid-air knockouts.
        const world = this.networkManager?.engine?.rapierWorld;
        const origin = _landingRay.origin.copy(this.worldPos);
        const reach = 3.9 + this.skeleton.bones.pelvis.position.y;
        origin.x -= axis.z * reach;
        origin.z += axis.x * reach;
        origin.y += 2;
        const hit = world?.castRay(_landingRay, 120, true, 0, CollisionGroups.GROUND_QUERY);
        const toi = hit?.timeOfImpact ?? hit?.toi;
        const fall = Number.isFinite(toi) ? toi - 2 : 0;
        const landing = new THREE.Quaternion().setFromAxisAngle(_yAxis, Math.atan2(axis.z, -axis.x));
        this.fallen = { age: 0, axis, facing: this.mesh.quaternion.clone(), landing, fall,
            height: this.skeleton.bones.pelvis.position.y,
            sound: { position: this._stepPosition, water: false },
            duration: Math.max(0.61, 0.22 + Math.sqrt(Math.max(0, fall) * 2 / 63)) };
        this.mesh.visible = true;
    }

    _fall(dt) {
        const f = this.fallen;
        if (f.age >= f.duration + 0.44) return;
        const airborne = f.age < f.duration;
        const t = f.age = Math.min(f.duration + 0.44, f.age + dt);
        const air = Math.min(1, t / f.duration);
        const landed = Math.max(0, t - f.duration);
        const slide = 1 - (1 - Math.min(1, t / (f.duration + 0.28))) ** 2;
        const settle = Math.sin(landed * 22) * Math.exp(-landed * 9);
        const twist = THREE.MathUtils.smoothstep(air, 0.06, 0.92);
        const angle = 1.53 * twist - settle * 0.17;
        _puppetYawQuat.copy(f.facing).slerp(f.landing, twist);
        this.mesh.quaternion.setFromAxisAngle(f.axis, angle).multiply(_puppetYawQuat);

        // Follow a ballistic arc at the hips. Subtract the rotating
        // leg radius so the launch doesn't pivot on the soles.
        const distance = (3.9 + f.height) * slide - Math.sin(angle) * f.height;
        const lift = (0.4 - f.fall - f.height * (1 - Math.cos(1.53))) * air * air + 5.5 * air * (1 - air);
        this.mesh.position.copy(this.worldPos);
        this.mesh.position.x -= f.axis.z * distance;
        this.mesh.position.z += f.axis.x * distance;
        this.mesh.position.y += lift + (1 - Math.cos(angle)) * f.height + 0.53 * settle;

        const b = this.skeleton.bones;
        const recoil = 1 - THREE.MathUtils.smoothstep(air, 0.16, 0.77);
        const tuck = Math.sin(Math.PI * air);
        const lag = 1 - THREE.MathUtils.smoothstep(t - f.duration, -0.24, 0.12);
        const torso = 1 - Math.exp(-dt * 24), limbs = 1 - Math.exp(-dt * 13);
        // Ribcage folds on contact, shoulders open in flight. The trailing
        // knee and hands keep falling after the back touches down.
        relax(b.pelvis, torso, 0, 0.30 * tuck, -0.19 * tuck);
        relax(b.spine, torso, 0.04 + 0.57 * recoil - 0.22 * tuck + 0.17 * settle, -0.48 * tuck, 0.13 * recoil);
        relax(b.head, torso, -0.32 * tuck + 0.25 * settle, 0.42, -0.16 * recoil);
        relax(b.thighL, limbs, -0.36 - 1.05 * tuck, 0.13, 0.23);
        relax(b.thighR, limbs, -0.12 + 0.31 * tuck - 0.47 * lag, -0.08, -0.14);
        relax(b.shinL, limbs, 0.68 + 1.03 * tuck, 0, 0);
        relax(b.shinR, limbs, 0.19 + 0.73 * recoil, 0, 0);
        relax(b.uarmL, limbs, -0.11 - 0.52 * lag, 0.18, 1.25 + 0.81 * tuck);
        relax(b.uarmR, limbs, -0.12 - 0.83 * recoil, -0.13, -0.75 - 0.56 * tuck);
        relax(b.farmL, limbs, -0.16 - 0.92 * recoil, 0, 0);
        relax(b.farmR, limbs, -0.37 - 1.04 * lag, 0, 0);
        const pp = this._puppetPhysics;
        pp.grounded = air === 1;
        pp.velocity.set(-f.axis.z, 0, f.axis.x).multiplyScalar(15 * (1 - slide));
        if (airborne && pp.grounded) {
            const landing = b.pelvis.getWorldPosition(this._stepPosition);
            landing.y = this.worldPos.y - f.fall;
            f.sound.water = this.networkManager?.engine?.arena?.step?.(landing, pp.velocity, true, true);
            globalThis.window?.audioManager?.playLanding?.(0.86, f.sound);
        }
        this.skeleton.ronin?.cloth?.update(dt, pp, !this.inCamera, this.animator.unarmed.weight);
    }

    triggerDeathSlice(hitPos, sliceNormal) {
        if (this.isDead) return;
        this.isDead = true;
        this.health = 0;

        if (typeof window !== 'undefined' && window.slashSplitEffect && this.mesh) {
            if (hitPos) {
                this._localBase.set(hitPos.x, hitPos.y, hitPos.z);
            } else {
                this._localBase.copy(this.worldPos);
            }
            if (sliceNormal) {
                this._localTip.set(sliceNormal.x, sliceNormal.y, sliceNormal.z).normalize();
            } else {
                this._localTip.set(0, 1, 0.3).normalize();
            }
            window.slashSplitEffect.trigger(this.mesh, this._localBase, this._localTip);
        }

        if (this.mesh) this.mesh.visible = false;
        this.scytheRig?.hide();
        this.bowRig?.hide();
        if (this.sword) this.sword.visible = false;
    }

    respawn(spawnPos, spawnYaw = 0) {
        this.windupGlint.visible = false;
        this.animator._rollAngle = 0;
        this.fallen = null;
        this.actionTrail.hide();
        this.animator.unarmed.reset();
        this.isDead = false;
        this.health = this.maxHealth;
        this.hitCooldown = 0;
        this.pushCooldown = 0;
        this._clashRecoilTimer = 0;
        this._clashConfirmed = false;
        this.skeleton?.ronin?.cloth?.reset();
        this.animator.dynamics.reset();
        this.animator.guard.reset();
        if (this.animator.actionPoseType === 'clash_recoil') this.animator._clearActionPose();
        this._hitFlashTimer = 0;
        this.velocity.set(0, 0, 0);
        this._prevNetVel.set(0, 0, 0);
        this._prevPuppetSpeed = 0;
        if (this._puppetPhysics) {
            this._puppetPhysics.velocity.set(0, 0, 0);
            this._puppetPhysics.suddenImpulse.set(0, 0, 0);
            this._puppetPhysics.suddenImpulseAge = 10.0;
        }
        this._lightContact(0);
        if (this.trail && typeof this.trail.clear === 'function') {
            this.trail.clear();
        }
        this._swordPoseInitialized = false;
        this.hasSwordPose = false;
        this.hasSword = true;
        this.targetIkWeight = 0.0;
        this.currentIkWeight = 0.0;
        this.isSwinging = false;
        this._wasSwinging = false;
        this.swordHeld = false;
        this.isGuarding = false;
        this.isSliding = false;
        this.targetSlideFactor = 0.0;
        this.currentSlideFactor = 0.0;
        this.targetSkidRatio = 0.0;
        this.currentSkidRatio = 0.0;
        this.targetCrouch = 0.0;
        this.currentCrouch = 0.0;
        this.isDashing3D = false;
        this._wasDashing3D = false;
        this._hasPrevNetVel = false;
        this.targetGroundNormal.set(0, 1, 0);
        this.targetPitch = 0;
        this.currentPitch = 0;
        this._lastTpSeq = 0;
        this._remoteTpMove = '';
        this._remoteTpPhase = 0;
        this._lastActionSeq = 0;
        this._resetMotion();
        this.targetYawVel = 0.0;
        this.targetTurnLeadYaw = 0.0;
        if (this.animator) {
            if (typeof this.animator.cancel3PAttack === 'function') {
                this.animator.cancel3PAttack();
            }
            this.animator.actionPoseType = '';
            this.animator.actionPoseWeight = 0.0;
        }
        if (spawnPos) {
            this.worldPos.set(spawnPos.x, spawnPos.y, spawnPos.z);
            this.targetPos.copy(this.worldPos);
        }
        this.targetYaw = spawnYaw;
        this.bind?.reset();
        this.pressure = 0;
        this.currentYaw = spawnYaw;
        this.targetCamYaw = spawnYaw;
        this._puppetPhysics.yaw = spawnYaw;
        this._puppetPhysics.yawVel = 0;
        this._puppetPhysics.turnLeadYaw = 0;
        this._puppetPhysics.lookDeltaYaw = 0;
        if (this.mesh) {
            this.mesh.position.copy(this.worldPos);
            this.mesh.rotation.set(0, this.currentYaw, 0);
            this.mesh.visible = true;
        }
        this.scytheRig?.hide();
        this.bowRig?.hide();
        this.bowHeld = this.bowPressed = false;
        this.bowPower = this.bashSeq = 0;
        this.bowMove = null;
        this.bashAge = -1;
        if (this.sword) this.sword.visible = !this.scythe && !this.hasBow && !this.unarmed;
    }

    dispose() {
        this.windupGlint.removeFromParent();
        this.windupGlint.material.map.dispose();
        this.windupGlint.material.dispose();
        if (this._disposed) return;
        this._disposed = true;

        this.actionTrail.dispose();
        this.scytheRig?.dispose();
        this.scytheRig = null;
        this.bowRig?.dispose();
        this.bowRig = null;

        // Detach & dispose socketed sword and markers BEFORE skeleton.dispose() so shared Sword.glb geometry is never touched
        if (this.bladeRootNode) {
            this.bladeRootNode.removeFromParent();
            this.bladeRootNode = null;
        }
        if (this.bladeTipNode) {
            this.bladeTipNode.removeFromParent();
            this.bladeTipNode = null;
        }
        if (this.sword) {
            this.sword.removeFromParent();
            this.sword.traverse((child) => {
                if (child.isMesh) {
                    if (child.geometry && child.geometry.userData && child.geometry.userData._isFallbackOwned) {
                        child.geometry.dispose();
                    }
                    if (child.material) {
                        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
                        else child.material.dispose();
                    }
                }
            });
            this.sword = null;
        }
        if (this.skeleton) {
            this.skeleton.dispose();
            this.skeleton = null;
            this.mesh = null;
        }
        if (this.animator) {
            this.animator = null;
        }
        if (this.trail && typeof this.trail.dispose === 'function') {
            this.trail.dispose();
            this.trail = null;
        }
        if (this._airbornePlates) {
            this._airbornePlates.dispose();
            this._airbornePlates = null;
        }
    }
}
