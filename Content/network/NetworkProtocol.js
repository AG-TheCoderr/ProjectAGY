/**
 * NetworkProtocol.js
 *
 * Authoritative snapshot contract and ability event schemas for Project A.G.Y.
 * Establishes the exact message shape shared between:
 * - Local Player & AbilityManager (data emitter)
 * - NetworkManager & server.js (transport & authority)
 * - RemotePlayer (puppet interpolation & consumer)
 */

import { STRIKE_IDS } from './Strikes.js';

// Keep the integer phase and include progress through the two fast phases.
// A late first snapshot can land on the moving blade without replaying a cut.
// Unarmed strikes and bow bashes still carry their elapsed milliseconds.
export function swordPhase(anim) {
    const phase = anim?.tpAttackPhase || 0;
    const duration = phase === 1 ? anim._tpWindupDur : phase === 2 ? anim._tpCutDur : 0;
    if (!duration) return phase;
    const fraction = Math.round(100 * (anim._tpTime || 0) / duration);
    return (phase * 100 + Math.max(0, Math.min(99, fraction))) / 100;
}

export const LOCOMOTION_STATE_CODES = {
    GROUNDED: 0,
    AIRBORNE: 1,
    LANDING: 2,
    SLIDING: 3
};

export const ABILITY_ID_CODES = {
    NONE: 0,
    SLASH: 1,
    SPRINT: 2,
    TELEPORT: 3,
    LAUNCH: 4
};

export const ABILITY_PHASE_CODES = {
    IDLE: 0,
    WINDUP: 1,
    ACTIVE: 2,
    RECOVERY: 3
};

export const TP_MOVE_LIST = Object.freeze([
    '', 'ground_1', 'ground_2', 'ground_3', 'ground_4',
    'sprint_1', 'sprint_2', 'slide_1', 'air_1', 'air_2', 'air_3',
    'sprint_3', 'slide_2', 'turn_l', 'turn_r', 'stance_draw', 'air_rush',
    'return_l', 'return_r', ...STRIKE_IDS
]);
export const TP_MOVE_TO_CODE = Object.freeze(
    TP_MOVE_LIST.reduce((acc, name, idx) => { acc[name] = idx; return acc; }, {})
);

export const ACTION_POSE_LIST = Object.freeze([
    '', 'airborne_kick', 'wall_kick', 'launch_stance',
    'launch_leap', 'teleport_blink', 'clash_recoil', 'weapon_swap',
    'hard_stop', 'pivot_whip', 'ground_grip', 'break_fall_roll',
    'posture_stumble', 'sidestep', 'dodge_roll'
]);
export const ACTION_POSE_TO_CODE = Object.freeze(
    ACTION_POSE_LIST.reduce((acc, name, idx) => { acc[name] = idx; return acc; }, {})
);

export const COMPACT_STATE_LEN = 43;

/**
 * Allocates a reusable unpacked state object matching NetworkManager / RemotePlayer / CombatValidator shape.
 */
export function createReusableStateObject() {
    return {
        slot: 0,
        pos: { x: 0, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 0 },
        yaw: 0,
        pitch: 0,
        camYaw: 0,
        yawVel: 0,
        turnLeadYaw: 0,
        swordPos: { x: 0, y: 0, z: 0 },
        swordQuat: [0, 0, 0, 1],
        bladeBase: { x: 0, y: 0, z: 0 },
        bladeTip: { x: 0, y: 0, z: 0 },
        isSwinging: false,
        swordHeld: false,
        isGuarding: false,
        pressure: 0,
        ikWeight: 0,
        hasSword: true,
        scythe: false,
        hasBow: false,
        unarmed: false,
        bowHeld: false,
        tpMove: '',
        tpSeq: 0,
        tpPhase: 0,
        locomotion: {
            state: 'GROUNDED',
            grounded: true,
            isSprinting: false,
            isSliding: false,
            slideFactor: 0,
            skidRatio: 0,
            crouch: 0,
            isDashing3D: false,
            groundNormal: [0, 1, 0],
            actionType: '',
            actionSeq: 0,
            actionSide: 1,
            actionIntensity: 1,
            actionPitch: 0,
            actionLateral: 0
        },
        hp: 100
    };
}

/**
 * Packs a full state object into a compact 43-number array (Zero-GC; ~4x smaller than verbose JSON!).
 * @param {Object} st - Source state object
 * @param {number[]} [out] - Reusable output array of length >= 43
 * @returns {number[]}
 */
export function packCompactState(st, out = new Array(COMPACT_STATE_LEN)) {
    const loc = st.locomotion;
    const gn = loc && loc.groundNormal;
    const flags =
        ((loc ? loc.grounded : true) ? 1 : 0) |
        ((loc && loc.isSprinting) ? 2 : 0) |
        ((loc && loc.isSliding) ? 4 : 0) |
        ((loc && loc.isDashing3D) ? 8 : 0) |
        (st.isSwinging ? 16 : 0) |
        (st.swordHeld ? 32 : 0) |
        (st.isGuarding ? 64 : 0) |
        (st.hasSword !== false ? 128 : 0) |
        ((st.pressure & 63) << 8) |
        (st.hasBow ? 16384 : 0) |
        (st.hasBow && st.bowHeld ? 32768 : 0) |
        (st.unarmed && st.hasSword === false && !st.hasBow ? 65536 : 0) |
        (st.scythe && st.hasSword === false && !st.hasBow && !st.unarmed ? 131072 : 0);

    out[0] = st.slot || 0;
    out[1] = st.pos ? st.pos.x : 0;
    out[2] = st.pos ? st.pos.y : 0;
    out[3] = st.pos ? st.pos.z : 0;
    out[4] = st.vel ? st.vel.x : 0;
    out[5] = st.vel ? st.vel.y : 0;
    out[6] = st.vel ? st.vel.z : 0;
    out[7] = st.yaw || 0;
    out[8] = st.pitch || 0;
    out[9] = st.camYaw || 0;
    out[10] = st.yawVel || 0;
    out[11] = st.turnLeadYaw || 0;
    out[12] = st.swordPos ? st.swordPos.x : 0;
    out[13] = st.swordPos ? st.swordPos.y : 0;
    out[14] = st.swordPos ? st.swordPos.z : 0;
    out[15] = st.swordQuat ? st.swordQuat[0] : 0;
    out[16] = st.swordQuat ? st.swordQuat[1] : 0;
    out[17] = st.swordQuat ? st.swordQuat[2] : 0;
    out[18] = st.swordQuat ? st.swordQuat[3] : 1;
    out[19] = st.bladeBase ? st.bladeBase.x : 0;
    out[20] = st.bladeBase ? st.bladeBase.y : 0;
    out[21] = st.bladeBase ? st.bladeBase.z : 0;
    out[22] = st.bladeTip ? st.bladeTip.x : 0;
    out[23] = st.bladeTip ? st.bladeTip.y : 0;
    out[24] = st.bladeTip ? st.bladeTip.z : 0;
    out[25] = flags;
    out[26] = loc ? (loc.slideFactor || 0) : 0;
    out[27] = loc ? (loc.skidRatio || 0) : 0;
    out[28] = loc ? (loc.crouch || 0) : 0;
    out[29] = st.ikWeight || 0;
    out[30] = gn ? (gn[0] || 0) : 0;
    out[31] = gn ? (gn[1] !== undefined ? gn[1] : 1) : 1;
    out[32] = gn ? (gn[2] || 0) : 0;
    out[33] = st.hp ?? 100;
    out[34] = TP_MOVE_TO_CODE[st.tpMove || ''] || 0;
    out[35] = st.tpSeq || 0;
    out[36] = st.tpPhase || 0;
    out[37] = ACTION_POSE_TO_CODE[(loc && loc.actionType) || ''] || 0;
    out[38] = loc ? (loc.actionSeq || 0) : 0;
    out[39] = loc ? (loc.actionSide || 1) : 1;
    out[40] = loc ? (loc.actionIntensity ?? 1) : 1;
    out[41] = loc ? (loc.actionPitch || 0) : 0;
    out[42] = loc ? (loc.actionLateral || 0) : 0;
    return out;
}

function safeFiniteNum(v, fallback = 0) {
    return Number.isFinite(v) ? v : fallback;
}

/**
 * Unpacks a compact 43-number array into a reusable state object (Zero-GC!).
 * All values are finite-checked to prevent NaN/Infinity wire poisoning.
 * @param {number[]} d - Compact wire array
 * @param {Object} [out] - Reusable destination state object from createReusableStateObject()
 * @returns {Object}
 */
export function unpackCompactState(d, out = createReusableStateObject()) {
    if (!Array.isArray(d) || d.length < 34) return out;
    const flags = safeFiniteNum(d[25], 0) | 0;
    const grounded = (flags & 1) !== 0;
    const isSliding = (flags & 4) !== 0;

    out.slot = safeFiniteNum(d[0], 0) | 0;
    out.pos.x = safeFiniteNum(d[1], 0);
    out.pos.y = safeFiniteNum(d[2], 0);
    out.pos.z = safeFiniteNum(d[3], 0);
    out.vel.x = safeFiniteNum(d[4], 0);
    out.vel.y = safeFiniteNum(d[5], 0);
    out.vel.z = safeFiniteNum(d[6], 0);
    out.yaw = safeFiniteNum(d[7], 0);
    out.pitch = safeFiniteNum(d[8], 0);
    out.camYaw = safeFiniteNum(d[9], 0);
    out.yawVel = safeFiniteNum(d[10], 0);
    out.turnLeadYaw = safeFiniteNum(d[11], 0);
    out.swordPos.x = safeFiniteNum(d[12], 0);
    out.swordPos.y = safeFiniteNum(d[13], 0);
    out.swordPos.z = safeFiniteNum(d[14], 0);
    out.swordQuat[0] = safeFiniteNum(d[15], 0);
    out.swordQuat[1] = safeFiniteNum(d[16], 0);
    out.swordQuat[2] = safeFiniteNum(d[17], 0);
    out.swordQuat[3] = d[18] !== undefined ? safeFiniteNum(d[18], 1) : 1;
    out.bladeBase.x = safeFiniteNum(d[19], 0);
    out.bladeBase.y = safeFiniteNum(d[20], 0);
    out.bladeBase.z = safeFiniteNum(d[21], 0);
    out.bladeTip.x = safeFiniteNum(d[22], 0);
    out.bladeTip.y = safeFiniteNum(d[23], 0);
    out.bladeTip.z = safeFiniteNum(d[24], 0);

    out.isSwinging = (flags & 16) !== 0;
    out.swordHeld = (flags & 32) !== 0;
    out.isGuarding = (flags & 64) !== 0;
    out.hasSword = (flags & 128) !== 0;
    out.pressure = (flags >>> 8) & 63;
    out.hasBow = (flags & 16384) !== 0;
    out.unarmed = !out.hasSword && !out.hasBow && (flags & 65536) !== 0;
    out.scythe = !out.hasSword && !out.hasBow && !out.unarmed && (flags & 131072) !== 0;
    out.bowHeld = out.hasBow && (flags & 32768) !== 0;
    out.ikWeight = safeFiniteNum(d[29], 0);
    out.hp = d[33] !== undefined ? safeFiniteNum(d[33], 100) : 100;

    out.tpMove = TP_MOVE_LIST[safeFiniteNum(d[34], 0) | 0] || '';
    out.tpSeq = safeFiniteNum(d[35], 0) | 0;
    out.tpPhase = safeFiniteNum(d[36], 0);

    const loc = out.locomotion;
    loc.grounded = grounded;
    loc.isSprinting = (flags & 2) !== 0;
    loc.isSliding = isSliding;
    loc.isDashing3D = (flags & 8) !== 0;
    loc.state = isSliding ? 'SLIDING' : (grounded ? 'GROUNDED' : 'AIRBORNE');
    loc.slideFactor = safeFiniteNum(d[26], 0);
    loc.skidRatio = safeFiniteNum(d[27], 0);
    loc.crouch = safeFiniteNum(d[28], 0);
    loc.groundNormal[0] = safeFiniteNum(d[30], 0);
    loc.groundNormal[1] = d[31] !== undefined ? safeFiniteNum(d[31], 1) : 1;
    loc.groundNormal[2] = safeFiniteNum(d[32], 0);
    loc.actionType = ACTION_POSE_LIST[safeFiniteNum(d[37], 0) | 0] || '';
    loc.actionSeq = safeFiniteNum(d[38], 0) | 0;
    loc.actionSide = safeFiniteNum(d[39], 1);
    loc.actionIntensity = d[40] !== undefined ? safeFiniteNum(d[40], 1) : 1;
    loc.actionPitch = safeFiniteNum(d[41], 0);
    loc.actionLateral = safeFiniteNum(d[42], 0);
    return out;
}

/**
 * Standard Network Snapshot Payload Schema
 */
export const NETWORK_SNAPSHOT_SCHEMA = {
    seq: 0,
    time: 0,
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    locomotion: {
        state: 'GROUNDED', // 'GROUNDED' | 'AIRBORNE' | 'LANDING' | 'SLIDING'
        grounded: true,
        isSprinting: false,
        isSliding: false,
        slideFactor: 0,
        skidRatio: 0,
        crouch: 0,
        isDashing3D: false,
        groundNormal: [0, 1, 0],
        actionType: '',
        actionSeq: 0,
        actionSide: 1,
        actionIntensity: 1,
        actionPitch: 0,
        actionLateral: 0
    },
    combat: {
        swordPos: { x: 0, y: 0, z: 0 },
        swordQuat: [0, 0, 0, 1],
        bladeBase: { x: 0, y: 0, z: 0 },
        bladeTip: { x: 0, y: 0, z: 0 },
        isSwinging: false,
        swordHeld: false,
        isGuarding: false,
        pressure: 0,
        ikWeight: 0,
        hasSword: true,
        scythe: false,
        hasBow: false,
        unarmed: false,
        bowHeld: false,
        tpMove: '',
        tpSeq: 0,
        tpPhase: 0
    },
    ability: {
        activeId: null, // 'slash' | 'sprint' | 'teleport' | 'launch' | null
        phase: 'idle',  // 'idle' | 'windup' | 'active' | 'recovery'
        event: null     // e.g. 'blink', 'dash_leap', 'slash_hit', 'parry'
    },
    hp: 100
};

/**
 * Packs local character and ability state into a zero-GC snapshot object.
 * @param {Object} player - Local Player instance
 * @param {Object} targetObj - Target snapshot object to write into
 * @returns {Object} targetObj
 */
export function packPlayerSnapshot(player, targetObj = {}) {
    if (!player || !player.body || !player.body.physics) return targetObj;

    const phys = player.body.physics;
    const pos = phys.position;
    const vel = phys.velocity;

    if (!targetObj.pos) targetObj.pos = { x: 0, y: 0, z: 0 };
    targetObj.pos.x = Math.round(pos.x * 100) / 100;
    targetObj.pos.y = Math.round(pos.y * 100) / 100;
    targetObj.pos.z = Math.round(pos.z * 100) / 100;

    if (!targetObj.vel) targetObj.vel = { x: 0, y: 0, z: 0 };
    targetObj.vel.x = Math.round(vel.x * 10) / 10;
    targetObj.vel.y = Math.round(vel.y * 10) / 10;
    targetObj.vel.z = Math.round(vel.z * 10) / 10;

    targetObj.yaw = Math.round(phys.yaw * 1000) / 1000;
    targetObj.pitch = Math.round((player._tempEuler ? player._tempEuler.x : 0) * 1000) / 1000;

    if (!targetObj.locomotion) {
        targetObj.locomotion = {
            state: 'GROUNDED',
            grounded: true,
            isSprinting: false,
            isSliding: false,
            slideFactor: 0,
            skidRatio: 0,
            crouch: 0,
            isDashing3D: false,
            groundNormal: [0, 1, 0],
            actionType: '',
            actionSeq: 0,
            actionSide: 1,
            actionIntensity: 1,
            actionPitch: 0,
            actionLateral: 0
        };
    }
    const loc = targetObj.locomotion;
    const animLoc = player.body && player.body.animator;
    loc.state = (player.body.stateMachine && player.body.stateMachine.state) || (phys.grounded ? 'GROUNDED' : 'AIRBORNE');
    loc.grounded = !!phys.grounded;
    loc.isSprinting = !!phys.isSprinting;
    loc.isSliding = !!phys.isSliding;
    loc.slideFactor = Math.round((phys.activeSlideFactor || 0) * 100) / 100;
    loc.skidRatio = Math.round((phys.skidRatio || 0) * 100) / 100;
    loc.crouch = Math.round((phys.crouchAmount || 0) * 100) / 100;
    loc.isDashing3D = !!(phys.isDashing3D || (phys._dashActiveTime > 0));
    loc.actionType = (animLoc && animLoc.actionPoseType) ? animLoc.actionPoseType : '';
    loc.actionSeq = animLoc ? (animLoc.actionPoseSeq || 0) : 0;
    loc.actionSide = animLoc ? (animLoc.actionPoseSide || 1) : 1;
    loc.actionIntensity = animLoc ? (Math.round((animLoc.actionPoseIntensity || 1) * 100) / 100) : 1;
    loc.actionPitch = animLoc?.actionPosePitch || 0;
    loc.actionLateral = animLoc?.actionPoseLateral || 0;
    if (!loc.groundNormal) loc.groundNormal = [0, 1, 0];
    const gn = phys.groundNormal;
    if (gn) {
        loc.groundNormal[0] = Math.round((gn.x || 0) * 100) / 100;
        loc.groundNormal[1] = Math.round((gn.y !== undefined ? gn.y : 1) * 100) / 100;
        loc.groundNormal[2] = Math.round((gn.z || 0) * 100) / 100;
    } else {
        loc.groundNormal[0] = 0;
        loc.groundNormal[1] = 1;
        loc.groundNormal[2] = 0;
    }

    if (!targetObj.combat) {
        targetObj.combat = {
            swordPos: { x: 0, y: 0, z: 0 },
            swordQuat: [0, 0, 0, 1],
            bladeBase: { x: 0, y: 0, z: 0 },
            bladeTip: { x: 0, y: 0, z: 0 },
            isSwinging: false,
            swordHeld: false,
            isGuarding: false,
            pressure: 0,
            ikWeight: 0,
            hasSword: true,
            tpMove: '',
            tpSeq: 0,
            tpPhase: 0
        };
    }
    const slash = player.slashAbility;
    const armIk = player.body && player.body.swordArmIK;
    const anim = player.body && player.body.animator;
    const bow = player.combatMode === 'BOW' && player.weapons?.bow;
    const fists = player.combatMode === 'UNARMED' && player.weapons?.unarmed;
    const scythe = player.combatMode === 'SCYTHE' && player.weapons?.scythe;
    targetObj.combat.scythe = !!scythe;
    targetObj.combat.unarmed = !!fists;
    targetObj.combat.hasBow = !!bow;
    targetObj.combat.bowHeld = !!bow?.pressed;
    if (!bow && !fists && !scythe && slash && slash.sword) {
        // Sword world position
        const sp = slash.sword.position;
        targetObj.combat.swordPos.x = Math.round(sp.x * 100) / 100;
        targetObj.combat.swordPos.y = Math.round(sp.y * 100) / 100;
        targetObj.combat.swordPos.z = Math.round(sp.z * 100) / 100;
        targetObj.combat.isSwinging = !!(slash._strokeActive || slash._procIsCutting || (anim && anim.tpIsCutting) || (slash.macroPlayer && slash.macroPlayer.isSwinging));
        targetObj.combat.swordHeld = !!(slash.swordHeld || slash.isSwordHeld);
        targetObj.combat.isGuarding = !!(player.isGuarding || slash.isGuarding);
        targetObj.combat.pressure = slash.bind?.intent || 0;
        targetObj.combat.ikWeight = armIk ? Math.round((armIk.effectiveIkWeight || 0) * 1000) / 1000 : 0;
        targetObj.combat.hasSword = true;
        targetObj.combat.tpMove = (anim && anim.tpAttackActive) ? (anim.tpAttackMoveId || '') : '';
        targetObj.combat.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
        targetObj.combat.tpPhase = swordPhase(anim);
    } else {
        targetObj.combat.isSwinging = false;
        targetObj.combat.swordHeld = false;
        targetObj.combat.isGuarding = !!player.isGuarding;
        targetObj.combat.pressure = 0;
        targetObj.combat.ikWeight = 0;
        if (bow) {
            targetObj.combat.swordPos.x = bow.direction.x;
            targetObj.combat.swordPos.y = bow.direction.y;
            targetObj.combat.swordPos.z = bow.direction.z;
        }
        targetObj.combat.hasSword = false;
        targetObj.combat.tpMove = '';
        targetObj.combat.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
        targetObj.combat.tpPhase = 0;
        if (scythe) scythe.getCombatState(targetObj.combat);
        if (fists) fists.getCombatState(targetObj.combat);
        if (bow) bow.getCombatState(targetObj.combat);
    }

    if (!targetObj.ability) targetObj.ability = { activeId: null, phase: 'idle', event: null };
    // AbilityManager hook (ready for Stage 2)
    if (player.abilityManager) {
        targetObj.ability.activeId = player.abilityManager.activeAbilityId;
        targetObj.ability.phase = player.abilityManager.activePhase;
        targetObj.ability.event = player.abilityManager.consumeLastEvent();
    } else {
        if (player.teleportAbility && player.teleportAbility.isTeleporting) {
            targetObj.ability.activeId = 'teleport';
            targetObj.ability.phase = 'active';
        } else if (player.launchAbility && player.launchAbility.isLaunched) {
            targetObj.ability.activeId = 'launch';
            targetObj.ability.phase = 'active';
        } else if (slash && (slash.isSlashing || (slash.macroPlayer && slash.macroPlayer.isPlaying))) {
            targetObj.ability.activeId = 'slash';
            targetObj.ability.phase = (slash.macroPlayer && slash.macroPlayer.phase) || 'active';
        } else {
            targetObj.ability.activeId = null;
            targetObj.ability.phase = 'idle';
        }
        targetObj.ability.event = null;
    }

    targetObj.hp = player.health;
    return targetObj;
}
