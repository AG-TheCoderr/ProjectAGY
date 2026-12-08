/**
 * NetworkProtocol.js
 *
 * Authoritative snapshot contract and ability event schemas for Project A.G.Y.
 * Establishes the exact message shape shared between:
 * - Local Player & AbilityManager (data emitter)
 * - NetworkManager & server.js (transport & authority)
 * - RemotePlayer (puppet interpolation & consumer)
 */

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
        actionIntensity: 1
    },
    combat: {
        swordPos: { x: 0, y: 0, z: 0 },
        swordQuat: [0, 0, 0, 1],
        bladeBase: { x: 0, y: 0, z: 0 },
        bladeTip: { x: 0, y: 0, z: 0 },
        isSwinging: false,
        swordHeld: false,
        isGuarding: false,
        ikWeight: 0,
        hasSword: true,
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
            actionIntensity: 1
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
    if (slash && slash.sword) {
        // Sword world position
        const sp = slash.sword.position;
        targetObj.combat.swordPos.x = Math.round(sp.x * 100) / 100;
        targetObj.combat.swordPos.y = Math.round(sp.y * 100) / 100;
        targetObj.combat.swordPos.z = Math.round(sp.z * 100) / 100;
        targetObj.combat.isSwinging = !!(slash._strokeActive || slash._procIsCutting || (anim && anim.tpIsCutting) || (slash.macroPlayer && slash.macroPlayer.isSwinging));
        targetObj.combat.swordHeld = !!(slash.swordHeld || slash.isSwordHeld);
        targetObj.combat.isGuarding = !!(player.isGuarding || slash.isGuarding);
        targetObj.combat.ikWeight = armIk ? Math.round((armIk.effectiveIkWeight || 0) * 1000) / 1000 : 0;
        targetObj.combat.hasSword = true;
        targetObj.combat.tpMove = (anim && anim.tpAttackActive) ? (anim.tpAttackMoveId || '') : '';
        targetObj.combat.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
        targetObj.combat.tpPhase = anim ? (anim.tpAttackPhase || 0) : 0;
    } else {
        targetObj.combat.isSwinging = false;
        targetObj.combat.swordHeld = false;
        targetObj.combat.isGuarding = !!player.isGuarding;
        targetObj.combat.ikWeight = 0;
        targetObj.combat.hasSword = false;
        targetObj.combat.tpMove = '';
        targetObj.combat.tpSeq = anim ? (anim.tpAttackSeq || 0) : 0;
        targetObj.combat.tpPhase = 0;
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
