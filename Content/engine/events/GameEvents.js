/**
 * GameEvents.js
 * 
 * Canonical Game Event Type Constants for Project A.G.Y.
 * Authoritative taxonomy decoupling producers (Physics, Player, Combat, AI)
 * from consumers (AudioManager, PlayerHud, CombatJuice, ParticleIntegration).
 */

export const GameEvents = Object.freeze({
    // Locomotion & Character Kinematics
    PLAYER_FOOTSTEP: 'player:footstep',
    PLAYER_JUMP: 'player:jump',
    PLAYER_LAND: 'player:land',
    PLAYER_SLIDE: 'player:slide',
    PLAYER_DRAG: 'player:drag',

    // Health, Stamina & Player State
    PLAYER_DAMAGE: 'player:damage',
    PLAYER_HEAL: 'player:heal',
    STAMINA_CHANGE: 'player:stamina',
    STAMINA_EXHAUSTED: 'player:stamina_exhausted',
    STAMINA_DENIED: 'player:stamina_denied',
    STAMINA_REFUND: 'player:stamina_refund',

    // Weapons & Melee Combat
    WEAPON_ATTACK_START: 'weapon:attack_start',
    WEAPON_ATTACK_END: 'weapon:attack_end',
    SWORD_SWING: 'sword:swing',
    SWORD_HIT: 'sword:hit',
    SWORD_CLASH: 'sword:clash',
    SWORD_SHEATHE: 'sword:sheathe',

    // Character Skills & Mobility
    SKILL_TELEPORT: 'skill:teleport',
    SKILL_LAUNCH_CHARGE: 'skill:launch_charge',
    SKILL_LAUNCH_LEAP: 'skill:launch_leap',
    SKILL_SPRINT: 'skill:sprint',

    // Screen Juice, Camera & Environment
    COMBAT_HITSTOP: 'juice:hitstop',
    FOV_PUNCH: 'juice:fov_punch',
    SHOCKWAVE: 'juice:shockwave',
    BOUNDARY_PULSE: 'environment:boundary_pulse',

    // UI & Telemetry
    UI_TOAST: 'ui:toast',
    UI_WEAPON_MODE: 'ui:weapon_mode'
});
