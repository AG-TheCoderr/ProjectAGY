import { rememberGuestSeat, requestProtocols } from '../../network/PlayerNames.js';
import { AudioManager } from '../../engine/audio/AudioManager.js';
import { factoryLook } from '../../engine/rendering/ColorGrades.js';
import { gradePicker, paintLooks } from './LUTStudio.js';
import { arenaPicker, bindArenaPicker, trainingPicker } from './ArenaPicker.js';
import { validArena, agreedArena } from '../../network/Arenas.js';
import {
    getEffectiveDefaults,
    DEFAULT_BINDS,
    loadSavedSettings,
    saveSettings,
    loadSavedBinds,
    saveBinds,
    applyVideoSettings,
    applyGameplaySettings,
    applyAudioSettings,
    checkBind
} from '../../engine/config/SettingsManager.js';
import { safePortrait as sanitizeAvatarSrc } from './Emblems.js';
import { connectProfile, handleNameResponse } from './ProfileName.js';
import { paintRange, rangeStage } from './MenuRange.js';
import { detectMobileDevice } from '../hud/MobileControls.js?v=2026123102';
import {
    RELEASE_CONFIG,
    shouldUseMobilePerfProfile,
    getConfiguredServerWsUrl,
    getHealthCheckHttpUrl,
} from '../../engine/config/ReleaseConfig.js?v=2026123102';

if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.toggle('agy-mobile-perf', shouldUseMobilePerfProfile(detectMobileDevice()));
}

/**
 * MenuController - Orchestrates the 2D Field Hub user interface,
 * modal dialogs, settings UI, keybinding configuration, and simulation transitions.
 */

// Prevent Browser GUI Zoom
document.addEventListener('wheel', function(e) {
    if (e.ctrlKey) {
        e.preventDefault();
    }
}, { passive: false });

document.addEventListener('keydown', function(e) {
    if (e.ctrlKey && (
        e.key === '=' || 
        e.key === '-' || 
        e.key === '0' || 
        e.key === '+' || 
        e.code === 'NumpadAdd' || 
        e.code === 'NumpadSubtract'
    )) {
        e.preventDefault();
    }
});

/* ================= STATE ================= */
function loadSavedCustomization() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('agy_customization') : null;
        if (raw) {
            const parsed = JSON.parse(raw);
            return {
                weapon: startingWeapon(parsed.weapon),
                accent: typeof parsed.accent === 'string' ? parsed.accent : 'Crimson',
                loadout: Array.isArray(parsed.loadout) && parsed.loadout.length > 0 ? parsed.loadout.slice(0, 3) : ['Crimson Arc', 'AirBorne Dash']
            };
        }
    } catch (_) {}
    return { accent: 'Crimson', loadout: ['Crimson Arc', 'AirBorne Dash'] };
}

function saveCustomization() {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('agy_customization', JSON.stringify({
                weapon: state.weapon,
                accent: state.accent,
                loadout: state.loadout
            }));
        }
    } catch (_) {}
}

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getDefaultAvatarSvg(color = '#ff3838') {
    const enc = encodeURIComponent(color);
    return `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='%23101218'/><path d='M32 10 L50 32 L32 54 L14 32 Z' fill='none' stroke='${enc}' stroke-width='3'/><circle cx='32' cy='32' r='7' fill='${enc}'/></svg>`;
}

const _savedCustom = loadSavedCustomization();

export const state = {
    time: 18 * 60 + 42,
    xp: 0,
    stats: { duels: 0, wins: 0, flawless: 0, streak: 0, bestStreak: 0 },
    challenge: { goal: 3, done: 0 },
    settings: loadSavedSettings(),
    binds: loadSavedBinds(),
    weapon: _savedCustom.weapon || 'SWORD',
    loadout: _savedCustom.loadout,
    accent: _savedCustom.accent
};

window.state = state;
window.savedSettings = { ...state.settings };
window.keybinds = state.binds;
window.checkBind = checkBind;
window.saveSettings = (s) => saveSettings(s || state.settings);
if (!window.gameState) window.gameState = 'MENU';

import {
    EMBLEM_PRESETS,
    playerProfile,
    savePlayerProfile,
    syncFooterProfileBadge,
    disposeProfile,
    acceptPlayerName,
    renderProfileModal,
    configureProfileStudioCallbacks
} from './ProfileStudio.js?v=2026123102';
import {
    skillTreeState,
    getActiveMobilitySkillId,
    selectMobilitySkill,
    syncSkillTreeSelection,
    applySkillTreeToActivePlayer,
    renderSkillTreeModal,
    disposeSkillTreeModal,
    updateMainMenuSkillBadge
} from './SkillTree.js';

export { playerProfile, savePlayerProfile, syncFooterProfileBadge, skillTreeState, selectMobilitySkill };
window.skillTreeState = skillTreeState;
window.syncSkillTreeSelection = (id) => {
    const normalized = syncSkillTreeSelection(id);
    syncLoadoutWithMobilityId(normalized);
    return normalized;
};

const ACCENTS = { Crimson: '#ff2f2f', Ember: '#ff8a2b', Violet: '#a56bff', Cyan: '#2bd9ff', Gold: '#ffd23f' };
const ACCENT_TRAIL_PALETTES = {
    Crimson: { core: '#160000', body: '#ff2f2f', glow: '#ff8a2b' },
    Ember:   { core: '#1a0800', body: '#ff8a2b', glow: '#ffd23f' },
    Violet:  { core: '#100022', body: '#a56bff', glow: '#ff6bc9' },
    Cyan:    { core: '#001622', body: '#2bd9ff', glow: '#90f5ff' },
    Gold:    { core: '#1a1200', body: '#ffd23f', glow: '#fff275' }
};

function syncLoadoutWithMobilityId(skillId) {
    const targetName = skillId === 'teleport' ? 'Phase Step' : 'AirBorne Dash';
    const otherName = skillId === 'teleport' ? 'AirBorne Dash' : 'Phase Step';
    const otherIdx = state.loadout.indexOf(otherName);
    if (otherIdx >= 0) state.loadout.splice(otherIdx, 1);
    if (!state.loadout.includes(targetName)) {
        if (state.loadout.length >= 3) {
            state.loadout.pop();
        }
        state.loadout.push(targetName);
    }
    saveCustomization();
}

export function applyCustomizationToActivePlayer() {
    const pal = ACCENT_TRAIL_PALETTES[state.accent] || ACCENT_TRAIL_PALETTES.Crimson;
    if (typeof window !== 'undefined' && window.player) {
        const trail = window.player.slashAbility && window.player.slashAbility.trail;
        if (trail && typeof trail.setColors === 'function') {
            trail.setColors(pal.core, pal.body, pal.glow);
        } else if (trail && trail.material && trail.material.uniforms) {
            const u = trail.material.uniforms;
            if (u.uCoreColor && u.uCoreColor.value && u.uCoreColor.value.set) u.uCoreColor.value.set(pal.core);
            if (u.uBodyColor && u.uBodyColor.value && u.uBodyColor.value.set) u.uBodyColor.value.set(pal.body);
            if (u.uGlowColor && u.uGlowColor.value && u.uGlowColor.value.set) u.uGlowColor.value.set(pal.glow);
        }
        applySkillTreeToActivePlayer(window.player);
    }
}
window.applyCustomizationToActivePlayer = applyCustomizationToActivePlayer;

// Sync persisted stats from playerProfile on module boot
if (playerProfile && playerProfile.stats) {
    state.stats.duels = playerProfile.stats.duels || 0;
    state.stats.wins = playerProfile.stats.wins || 0;
    state.stats.flawless = playerProfile.stats.flawless || 0;
    state.stats.streak = playerProfile.stats.streak || 0;
    state.stats.bestStreak = playerProfile.stats.bestStreak || 0;
    state.xp = playerProfile.xp || 0;
}

window.recordDuelClash = () => {
    playerProfile.stats.clashes = (playerProfile.stats.clashes || 0) + 1;
    playerProfile.xp = (playerProfile.xp || 0) + 25;
    savePlayerProfile();
};

window.recordDuelResult = (res = {}) => {
    const s = playerProfile.stats;
    s.duels = (s.duels || 0) + 1;
    if (res.won) {
        s.wins = (s.wins || 0) + 1;
        s.kos = (s.kos || 0) + 1;
        s.streak = (s.streak || 0) + 1;
        if (s.streak > (s.bestStreak || 0)) s.bestStreak = s.streak;
        if (res.flawless) s.flawless = (s.flawless || 0) + 1;
        playerProfile.elo = Math.max(800, (playerProfile.elo || 1200) + 24);
        playerProfile.xp = (playerProfile.xp || 0) + 150;
    } else {
        s.streak = 0;
        playerProfile.elo = Math.max(800, (playerProfile.elo || 1200) - 14);
        playerProfile.xp = (playerProfile.xp || 0) + 60;
    }
    state.stats.duels = s.duels;
    state.stats.wins = s.wins;
    state.stats.flawless = s.flawless;
    state.stats.streak = s.streak;
    state.stats.bestStreak = s.bestStreak;

    playerProfile.matchHistory.unshift({
        won: !!res.won,
        score: `${res.myScore ?? (res.won ? 1 : 0)} - ${res.oppScore ?? (res.won ? 0 : 1)}`,
        oppName: res.opponentName || 'CHALLENGER',
        oppTag: res.opponentTag || '0001',
        oppTitle: res.opponentTitle || 'ASHEN BLADE',
        oppAvatar: res.opponentAvatar || EMBLEM_PRESETS[1].svg,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
    if (playerProfile.matchHistory.length > 6) {
        playerProfile.matchHistory.length = 6;
    }
    savePlayerProfile();
};

const ABILITIES = [
    { n: 'AirBorne Dash', t: 'MOBILITY', d: '2-charge momentum vector redirect with ground refill [E]' },
    { n: 'Phase Step', t: 'MOBILITY', d: '3-charge spatial blink through incoming attacks [E]' },
    { n: 'Crimson Arc', t: 'OFFENSE', d: 'Wide arcing slash that pierces guard' },
    { n: 'Iron Tempest', t: 'OFFENSE', d: 'Spinning combo finisher' },
    { n: 'Petal Veil', t: 'DEFENSE', d: 'Petal storm softens incoming hits' },
    { n: 'Stormbreaker', t: 'OFFENSE', d: 'Charged thrust with lightning release' }
];

const TITLES = {
    stats: 'COMBAT STATS',
    settings: 'SETTINGS',
    quit: 'ABANDON FIELD?',
    duel: 'ENTER DUEL',
    skilltree: 'SKILL TREE',
    practice: 'SKILL TREE',
    training: 'TRAINING GROUND',
    customize: 'CUSTOMIZE',
    profile: 'PLAYER PROFILE'
};

const KEYMAP = {
    Shift: 'SHIFT', Control: 'CTRL', Alt: 'ALT', ' ': 'SPACE', Space: 'SPACE', Spacebar: 'SPACE',
    ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT',
    Enter: 'ENTER', Tab: 'TAB', CapsLock: 'CAPS', Escape: 'ESC',
    Backspace: 'BACKSPACE', Delete: 'DELETE'
};

const sessionStart = Date.now();
const $ = s => document.querySelector(s);
const root = document.documentElement;

let curSel = 0;
let modalOpen = false;
let rebinding = null;
let activeModalKey = null;
let returnFocus = null;
let profileFromDuel = false;
let lastSettingsTab = 'game';

/* ================= LOADING SCREEN OVERLAY ================= */
export function showGameLoadingScreen() {
    if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
        window.playerHud.setVisible(false);
    }
    const glo = document.getElementById('gameLoadingOverlay');
    if (glo) {
        glo.style.display = 'flex';
        glo.classList.add('active');
        glo.setAttribute('aria-hidden', 'false');
    }
    const leave = document.getElementById('leaveLoadingDuel');
    if (leave) leave.hidden = true;
    updateGameLoadingProgress(0, 'Graphics');
}

// Keep the engine's task names and counts independent of display copy.
const loadingLabels = {
    Graphics: 'Initializing graphics', Physics: 'Starting simulation', Controls: 'Setting up controls',
    Terrain: 'Loading terrain', Sword: 'Loading sword', 'Ground texture': 'Loading textures',
    Sky: 'Loading sky', 'Color grading': 'Preparing lighting', Combat: 'Preparing combat',
    Character: 'Preparing fighter', Environment: 'Building environment', 'Terrain geometry': 'Building terrain',
    Foliage: 'Placing foliage', 'Ground collision': 'Preparing collisions', Arena: 'Preparing arena',
    Shaders: 'Preparing shaders', 'First frame': 'Rendering scene'
};

export function updateGameLoadingProgress(pct, statusText) {
    const fill = document.getElementById('gloBarFill');
    const txt = document.getElementById('gloStatus');
    const pctEl = document.getElementById('gloPct');
    const track = document.getElementById('gloTrack');
    const known = Number.isFinite(pct);
    const value = known ? Math.min(100, Math.max(0, Math.floor(pct))) : 0;
    if (track) {
        track.hidden = !known;
        if (known) track.setAttribute('aria-valuenow', String(value));
        else track.removeAttribute('aria-valuenow');
    }
    if (fill) fill.style.width = value + '%';
    if (txt && statusText) {
        txt.textContent = statusText === 'Ready'
            ? (window.multiplayerConfig?.enabled ? 'Entering duel' : 'Entering training')
            : loadingLabels[statusText] || statusText;
    }
    if (pctEl) pctEl.textContent = known ? value + '%' : '';
}

export function hideGameLoadingScreen() {
    const glo = document.getElementById('gameLoadingOverlay');
    if (glo) {
        glo.classList.remove('active');
        glo.setAttribute('aria-hidden', 'true');
        setTimeout(() => {
            if (!glo.classList.contains('active')) {
                glo.style.display = 'none';
            }
        }, 380);
    }
    if (window.inGame && window.gameState === 'PLAYING') {
        if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
            window.playerHud.setVisible(true);
        }
        if (window.mobileControls && typeof window.mobileControls.refreshActivationState === 'function') {
            window.mobileControls.refreshActivationState();
        }
    }
}

window.showGameLoadingScreen = showGameLoadingScreen;
window.updateGameLoadingProgress = updateGameLoadingProgress;
window.hideGameLoadingScreen = hideGameLoadingScreen;

/* ================= HELPERS & VISUAL DECORATIONS ================= */
function hexToRgba(h, a) {
    const v = h.replace('#', '');
    const n = parseInt(v, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function toast(msg, tone) {
    const t = document.createElement('div');
    t.className = 'toast' + (tone === 'gold' ? ' gold' : '');
    t.appendChild(document.createElement('i'));
    t.appendChild(document.createTextNode(String(msg ?? '')));
    const toasts = $('#toasts');
    if (toasts) toasts.appendChild(t);
    requestAnimationFrame(() => t.classList.add('in'));
    setTimeout(() => {
        t.classList.remove('in');
        setTimeout(() => t.remove(), 320);
    }, 2900);
}
window.toast = toast;

function fmtSession() {
    const s = Math.floor((Date.now() - sessionStart) / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function initVisualDecorations() {
    // Fireflies
    const w = $('#fireflies');
    if (w) {
        for (let i = 0; i < 26; i++) {
            const f = document.createElement('span');
            f.className = 'ff';
            f.style.left = (8 + Math.random() * 84) + '%';
            f.style.top = (45 + Math.random() * 52) + '%';
            f.style.setProperty('--d', (7 + Math.random() * 8) + 's');
            f.style.setProperty('--dl', (Math.random() * 8) + 's');
            f.style.setProperty('--dx', (Math.random() * 120 - 60) + 'px');
            f.style.setProperty('--dy', (-40 - Math.random() * 90) + 'px');
            const s = 2 + Math.random() * 3;
            f.style.width = s + 'px';
            f.style.height = s + 'px';
            w.appendChild(f);
        }
    }
}

/* ================= MENU NAVIGATION ================= */
function getMenuItems() {
    return [...document.querySelectorAll('.menu-item')];
}

export function select(i) {
    const items = getMenuItems();
    if (!items.length) return;
    curSel = (i + items.length) % items.length;
    items.forEach((m, idx) => m.classList.toggle('active', idx === curSel));
}

export function moveSel(d) {
    select(curSel + d);
    getMenuItems()[curSel]?.focus();
}

export function activateCurrent() {
    const items = getMenuItems();
    if (!items[curSel]) return;
    const modal = items[curSel].dataset.modal;
    openModal(modal);
}

/* ================= MODALS & TEMPLATES ================= */
function leaveModal(next) {
    if (rebinding) cancelBind();
    if (activeModalKey === 'settings') {
        flushSettings();
        undoSetting = null;
    }
    disposeProfile();
    disposeSkillTreeModal($('#modalBody'));
    if (activeModalKey === 'duel' && next !== 'duel') {
        _duelConnectGen++;
        if (_isSearchingMatch) {
            _isSearchingMatch = false;
            if (_searchTimer) {
                clearInterval(_searchTimer);
                _searchTimer = null;
            }
            if (_presenceWs && _presenceWs.readyState === 1) {
                try { _presenceWs.send(JSON.stringify({ type: 'matchmaking_cancel' })); } catch (_) {}
            }
        }
        if (_activeLobbyRoom && !_launchingFromLobbyRoom) {
            leaveLobbyRoom(false);
        }
        _activeHostRoomCode = null;
    }
}

export function openModal(key) {
    // Controls stays a direct shortcut to the same editor available from pause.
    const tab = key === 'controls' ? 'keys' : lastSettingsTab;
    if (key === 'controls') key = 'settings';
    const switching = modalOpen;
    profileFromDuel = key === 'profile' && activeModalKey === 'duel';
    if (switching) leaveModal(key);
    else returnFocus = document.activeElement;
    activeModalKey = key;
    const modalRoot = $('#modalRoot');
    const modalTitle = $('#modalTitle');
    const modalBody = $('#modalBody');
    const modalBox = $('#modalBox');

    if (modalBox) {
        modalBox.classList.remove('narrow', 'profile-xl', 'profile-compact', 'profile-clean', 'duel-hub', 'skill-tree-xl', 'settings-box', 'training-box');
    }
    if (modalRoot) {
        modalRoot.style.display = '';
        modalRoot.style.visibility = '';
        modalRoot.style.opacity = '';
    }
    if (modalBody) modalBody.scrollTop = 0;
    if (modalTitle) modalTitle.textContent = (key === 'duel' && _activeLobbyRoom) ? 'DUEL ROOM' : (TITLES[key] || key);

    if (key === 'duel') {
        if (modalBox) modalBox.classList.add('duel-hub');
        if (modalBody) modalBody.innerHTML = '<div id="duelBox"></div>';
    } else if (key === 'training') {
        modalBox.classList.add('training-box');
        trainingPicker(modalBody, enterGround);
    } else if (key === 'stats') {
        if (modalBody) modalBody.innerHTML = tplStats();
    } else if (key === 'settings') {
        modalBox.classList.add('settings-box');
        modalBody.innerHTML = tplSettings(tab);
        syncSettingsDisplay();
        selectSettingsTab(tab);
    } else if (key === 'quit') {
        if (modalBox) modalBox.classList.add('narrow');
        if (modalBody) modalBody.innerHTML = tplQuit();
    } else if (key === 'skilltree' || key === 'practice') {
        activeModalKey = 'skilltree';
        if (modalBox) modalBox.classList.add('skill-tree-xl');
        if (modalBody) {
            renderSkillTreeModal(modalBody, {
                getKeybind: () => state.binds.Teleport === 'NONE' ? 'Unbound' : state.binds.Teleport,
                onSyncLoadout: (skillId) => syncLoadoutWithMobilityId(skillId),
                onPlayClick: (kind) => {
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                        window.audioManager.playUiClick(kind || 'click');
                    }
                },
                onSelectSkill: (res) => {
                    if (res && res.changed && res.node) {
                        toast(`${res.node.name} equipped`, res.activeMobilitySkill === 'airborne' ? 'gold' : undefined);
                    }
                }
            });
        }
    } else if (key === 'customize') {
        if (modalBody) modalBody.innerHTML = tplCustomize();
    } else if (key === 'profile') {
        renderProfileModal();
        if (!_presenceWs) ensurePresenceWs();
    }

    if (modalRoot) {
        modalRoot.inert = false;
        modalRoot.classList.add('open');
        modalRoot.setAttribute('aria-hidden', 'false');
        const menu = $('.ui');
        if (menu) menu.inert = true;
    }
    modalOpen = true;
    if (key === 'duel') {
        if (_activeLobbyRoom) {
            renderDuelLobbyRoomUI(_activeLobbyRoom);
        } else {
            runDuel();
        }
    }
    (modalBody.querySelector('[role="tab"][aria-selected="true"], .training-box [data-arena][aria-pressed="true"]') || modalBox)?.focus({ preventScroll: true });
    if (switching && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        modalBody.animate?.([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
            { duration: 160, easing: 'ease-out' });
    }
}

// A user dismissal returns to the place the player was editing. A game
// launch goes directly through closeModal and must never reopen the lobby.
function dismissModal() {
    if (activeModalKey === 'profile' && profileFromDuel) {
        openModal('duel');
        $('#btnEditFullProfile')?.focus({ preventScroll: true });
        return;
    }
    closeModal();
}

export function closeModal() {
    if (!modalOpen) return;
    const fromPause = activeModalKey === 'settings' && window.inGame;
    leaveModal(null);
    activeModalKey = null;
    modalOpen = false;
    // Leave the outgoing panel's layout intact through its exit transition.
    // The next open replaces it synchronously, even on a rapid reopen.
    const modalRoot = $('#modalRoot');
    modalRoot.classList.remove('open');
    modalRoot.inert = true;
    const menu = $('.ui');
    if (menu) menu.inert = false;
    if (fromPause) {
        const pm = $('#pauseMenu');
        if (pm) pm.style.display = 'flex';
    }
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
    modalRoot.setAttribute('aria-hidden', 'true');
    if (_pendingOutgoingChallenge && !window.inGame) {
        renderOutgoingChallengeBanner();
    }
}

window.openModal = openModal;
window.closeModal = closeModal;
window.setOnlineSidebarVisible = setOnlineSidebarVisible;

function tplStats() {
    const ps = (playerProfile && playerProfile.stats) ? playerProfile.stats : state.stats;
    const duels = ps.duels || 0;
    const wins = ps.wins || 0;
    const streak = ps.streak || 0;
    const bestStreak = ps.bestStreak || 0;
    const flawless = ps.flawless || 0;
    const wr = duels ? Math.round((wins / duels) * 100) : 0;
    return `<div class="stat-grid">
        <div class="stat"><b>${duels}</b><span>Duels played</span></div>
        <div class="stat"><b>${wins}</b><span>Victories</span></div>
        <div class="stat"><b>${wr}%</b><span>Win rate</span></div>
        <div class="stat"><b>${streak}</b><span>Current streak</span></div>
        <div class="stat"><b>${bestStreak}</b><span>Best streak</span></div>
        <div class="stat"><b>${flawless}</b><span>Flawless wins</span></div>
    </div>
    <p class="modal-note">Time in field &nbsp; <span class="mono">${fmtSession()}</span></p>`;
}

const settingTabs = {
    game: ['Gameplay', 'M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6m-3 3 5 5M14.5 6.5 18 3h3v3l-3.5 3.5M5 14l5 5m-3-3-4 4'],
    keys: ['Key bindings', 'M2 5h20v14H2zM5 9h1m3 0h1m3 0h1m3 0h1M5 12h1m3 0h1m3 0h1m3 0h1M8 15h8'],
    video: ['Video', 'M2 4h20v13H2zM8 21h8m-4-4v4'],
    audio: ['Audio', 'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14']
};

function slider(label, key, min = 0, max = 100, unit = '%', step = 1) {
    return `<div class="ctl"><label for="setting-${key}">${label}</label>
        <div class="ctl-r">
            ${rangeStage(`<input id="setting-${key}" type="range" min="${min}" max="${max}"
                step="${step}" data-set="${key}" data-unit="${unit}">`)}
            <output for="setting-${key}"></output>
        </div></div>`;
}

function toggle(label, key) {
    return `<label class="ctl"><span>${label}</span>
        <input type="checkbox" role="switch" data-set="${key}"></label>`;
}

function options(entries) {
    return Object.entries(entries).map(([value, text]) => `<option value="${value}">${text}</option>`).join('');
}

function bindButton(action) {
    return `<button type="button" class="bind" data-bind="${action}"></button>`;
}

function bindRow(action, label = action) {
    return `<div class="bind-row"><span>${label}</span>${bindButton(action)}</div>`;
}

function tplControls() {
    const mobility = getActiveMobilitySkillId() === 'airborne' ? 'Airborne redirect' : 'Phase step';
    return `<div class="bind-grid">
        <section>
            <h3>Movement</h3>
            ${bindRow('Forward')}${bindRow('Back')}${bindRow('Left')}${bindRow('Right')}
            ${bindRow('Sprint')}${bindRow('Dodge', 'Dodge / double tap to roll')}${bindRow('Jump / Launch', 'Jump / launch')}
            <div class="bind-row"><span>Crouch / slide</span>${bindButton('Crouch / Slide')}${bindButton('Crouch (alternate)')}</div>
        </section>
        <section>
            <h3>Combat</h3>
            ${bindRow('Slash / Attack', 'Attack / punch')}${bindRow('Sword Guard', 'Sword guard / kick')}
            ${bindRow('Unarmed Guard', 'Unarmed guard')}
            ${bindRow('Teleport', mobility)}${bindRow('Drop Weapon', 'Drop weapon')}${bindRow('Weapon Wheel', 'Weapon wheel')}
            <h3>Camera</h3>
            ${bindRow('Toggle Camera', 'Switch view')}${bindRow('Free Cursor (Hold)', 'Free cursor (hold)')}
        </section>
    </div>`;
}

function tplSettings(activeTab) {
    const tabs = Object.entries(settingTabs).map(([key, [name, path]]) => {
        const selected = key === activeTab;
        return `<button class="tab" role="tab" data-tab="${key}" id="tab-${key}" aria-controls="pane-${key}"
            aria-selected="${selected}" tabindex="${selected ? 0 : -1}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>${name}</button>`;
    }).join('');
    const panel = (key, body) => `<section id="pane-${key}" class="pane" data-pane="${key}"
        role="tabpanel" aria-labelledby="tab-${key}" ${activeTab === key ? '' : 'hidden'}>${body}</section>`;
    return `<div class="settings-nav" role="tablist" aria-label="Settings">${tabs}</div>
    <div class="settings-main">
    ${panel('game', `
        <h3>Combat</h3>
        <label class="ctl">Attack style<select data-set="strikeInput">
            <option value="tap">Tap to attack</option><option value="freestyle">Hold and drag</option>
        </select></label>
        ${slider('Sword sensitivity', 'swordSensitivity', 10, 200)}
        <h3>Camera</h3>
        ${slider('Look sensitivity', 'lookSensitivity', 10, 200)}
        ${slider('Head bob', 'headBobbing')}
        <h3>Touch</h3>
        <label class="ctl">Touch controls<select data-set="mobileControls">
            <option value="auto">Auto</option><option value="on">On</option><option value="off">Off</option>
        </select></label>
        ${toggle('Mobile auto fullscreen', 'autoFullscreen')}`)}
    ${panel('keys', tplControls())}
    ${panel('video', `
        <h3>Graphics</h3>
        <label class="ctl">Quality<select data-set="quality">
            ${options({ LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', ULTRA: 'Ultra' })}
        </select></label>
        <label class="ctl">Shadows + highlights<select data-set="shadowQuality" aria-label="SHADOWS + HIGHLIGHTS">
            ${options({ OFF: 'Off', LOW: 'Low · 512', MEDIUM: 'Medium · 1024', HIGH: 'High · 2048', ULTRA: 'Ultra · 4096' })}
        </select></label>
        <label class="ctl">Anisotropic filtering<select data-set="anisotropy">
            ${options({ 1: 'Off', 2: '2×', 4: '4×', 8: '8×', 16: '16×' })}
        </select></label>
        <label class="ctl">Anti-aliasing<select data-set="antiAliasing">
            ${options({ OFF: 'Off', FXAA: 'FXAA', MSAA_2X: 'MSAA 2×', MSAA_4X: 'MSAA 4×' })}
        </select></label>
        <h3>Display</h3>
        <label class="ctl">Resolution<select data-set="resolution">
            ${options({ NATIVE: shouldUseMobilePerfProfile(detectMobileDevice()) ? 'Auto (quality preset)' : 'Native', '1920x1080': '1920 × 1080', '1600x900': '1600 × 900', '1280x720': '1280 × 720', '960x540': '960 × 540' })}
        </select></label>
        ${slider('Brightness', 'brightness', 50, 150)}
        ${slider('Field of view', 'fov', 60, 120, '°')}
        ${slider('Anamorphic (1P)', 'anamorphic', 0.8, 2, '×', 0.01)}
        <h3>Effects</h3>
        ${toggle('Bloom', 'bloomEnabled')}
        ${slider('Bloom intensity', 'bloomStrength')}
        ${toggle('Motion blur', 'motionBlurEnabled')}
        ${slider('Blur intensity', 'motionBlurStrength')}
        ${toggle('Sprint speed lines', 'sprintSpeedLines')}
        <h3>Color grading</h3>
        <input type="hidden" data-set="lutPreset">
        ${gradePicker()}
        <div class="grade-file" hidden></div>
        ${slider('Intensity', 'lutIntensity')}
        ${window.lutEditor && RELEASE_CONFIG.enableLutStudio ? '<button class="lut-open" data-action="open-lut-studio">LUT Studio <kbd>F9</kbd></button>' : ''}`)}
    ${panel('audio', `
        <h3>Volume</h3>
        ${slider('Master', 'master')}
        ${slider('Ambience', 'music')}
        ${slider('Sound effects', 'sfx')}
        <h3>Combat</h3>
        <label class="ctl">Sword swing<select data-set="swordSwingSound">
            ${options({ original: 'Original', tonal: 'Singing steel', crisp: 'Crisp' })}
        </select></label>`)}
    <div class="settings-foot">
        <span id="settingsStatus" role="status"></span>
        <button data-action="undo-setting" hidden>Undo</button>
        <button data-action="reset-settings">Reset</button>
    </div>
    </div>`;
}

function tplQuit() {
    return `<p class="dim">End this session? Your duel results will be kept.</p>
    <div class="modal-actions center">
        <button class="btn ghost" data-action="close-modal">STAY</button>
        <button class="btn" data-action="confirm-quit">QUIT</button>
    </div>`;
}

function getKatanaSvg() {
    return `<svg viewBox="0 0 600 126" aria-hidden="true">
        <defs>
            <linearGradient id="steel" x2="0" y2="1">
                <stop stop-color="#eddfc3"/><stop offset=".26" stop-color="#414045"/>
                <stop offset=".6" stop-color="#aa9c85"/><stop offset="1" stop-color="#423633"/>
            </linearGradient>
            <pattern id="wrap" width="14" height="14" patternUnits="userSpaceOnUse">
                <path fill="#181715" d="M0 0h14v14H0z"/><path fill="#d4ad6a" d="M2 7 7 3 12 7 7 11Z"/>
                <path stroke="#756858" d="M0 0 14 14M0 14 14 0" stroke-width=".8"/>
            </pattern>
        </defs>
        <g transform="rotate(-7 150 90)">
            <path fill="url(#steel)" d="M127 83Q463 97 594 61Q578 80 535 86Q445 104 127 99Z"/>
            <path fill="var(--accent)" d="M128 93Q463 108 561 78L594 61Q579 83 535 89Q440 106 127 100Z"/>
            <path d="M128 99Q471 108 550 85Q577 79 594 61" stroke="#ffeccc" stroke-width="1.4" fill="none"/>
            <path fill="url(#wrap)" stroke="#85693e" d="M9 83h116v16H9Q2 92 9 83Z"/>
            <path fill="#d2a258" d="M8 82h6v18H8q-6-10 0-18Zm106 0h8v18h-8Zm14 0h16v18h-16Z"/>
            <path fill="#2a221c" stroke="#e4b765" stroke-width="1.8" d="M119 71q5-10 9 0v40q-5 10-9 0Z"/>
            <path stroke="#836338" stroke-width="2" d="M133 84v15M140 84v15"/>
        </g>
    </svg>`;
}

function getYumiSvg() {
    return `<svg viewBox="0 0 600 126" aria-hidden="true">
        <defs>
            <path id="stave" d="M25 94C58 103 83 73 136 53S199 44 251 38S343 13 435 39S520 94 576 88"/>
            <linearGradient id="bamboo" x2="0" y2="1"><stop stop-color="#50413b"/><stop offset=".55" stop-color="#100f14"/><stop offset="1" stop-color="#41251c"/></linearGradient>
        </defs>
        <path d="M25 94L576 88" stroke="#b9aa90" stroke-width="1.3"/>
        <g fill="none">
            <use href="#stave" stroke="#cd9d58" stroke-width="9"/>
            <use href="#stave" stroke="url(#bamboo)" stroke-width="7"/>
            <use href="#stave" stroke="#c8a361" stroke-width="1" transform="translate(0,2)"/>
            <use href="#stave" stroke="#9d3423" stroke-width="10" stroke-dasharray="0 22 29 446 29 90"/>
            <use href="#stave" stroke="#d8ad6d" stroke-width="11" stroke-dasharray="0 19 4 28 4 438 4 28 4 90"/>
            <path d="M203 43L266 35" stroke="#c28f49" stroke-width="14"/>
            <path d="M207 42.5L262 35.5" stroke="#171317" stroke-width="14"/>
            <path d="M209 42L262 35" stroke="#6b5341" stroke-width="13" stroke-dasharray="1 5"/>
            <path d="M224 92L249 92" stroke="#a43e26" stroke-width="3"/>
        </g>
    </svg>`;
}

function startingWeapon(mode) {
    return mode === 'SCYTHE' || mode === 'BOW' || mode === 'UNARMED' ? mode : 'SWORD';
}

function weaponPreview() {
    if (state.weapon === 'BOW') return getYumiSvg();
    if (state.weapon === 'SCYTHE') return `<svg viewBox="0 0 490 127" aria-hidden="true" stroke-linejoin="round">
        <g transform="rotate(-9 240 65)">
            <path fill="#18191c" stroke="#987248" d="M47 51h331l8 4-8 4H47l-15-4z"/>
            <path fill="#2e2222" stroke="#b08b59" d="M101 50h65v10h-65zm108 0h46v10h-46z"/>
            <path fill="none" stroke="#ddb774" d="M54 50v10m5-10v10m48-10 9 10 10-10 10 10 10-10 10 10m58-10 9 10 10-10 10 10M340 49v12m8-12v12"/>
            <path fill="#29343a" stroke="#ae8e58" d="M357 36l22 8q14 75-135 89 91-20 108-67z"/>
            <path fill="#d3e1e0" d="M357 59q-5 47-113 74 88-24 108-67z"/>
            <path fill="none" stroke="#b99657" d="M371 68q-7 30-53 46"/>
            <path fill="#7b3026" stroke="#e3be77" d="M351 55l14-12 13 12-13 12z"/>
            <circle cx="365" cy="55" r="4" fill="#cca767"/>
        </g></svg>`;
    if (state.weapon !== 'UNARMED') return getKatanaSvg();
    // Paired hand wraps, with the same gold edging as the katana mount.
    return `<svg viewBox="0 0 490 127" aria-hidden="true" fill="none" stroke-linejoin="round">
        <defs><g id="wrap" stroke-width="1.6" stroke="#ab8450">
            <path fill="#1c1917" d="m-12 103 38-35-6-14 2-27 6-9h12l7-8 14-2 6 4 13 1 7 6 10 5 1 13-7 18-5 19-24 17-18 29z"/>
            <path d="m40 18-2 27-6 2-11-4m44-30-6 33-9 5-12-6m49-26-10 26-8 5-10-4m19-3 11 5m-46 3 9 10 13 2"/>
            <path fill="#302821" d="m91 47-25 5-12 11 3 6 16-5-11 10 23-4 9-20z"/>
            <path fill="#423426" d="M25 66 64 90l-6 9-39-27zM17 74l39 27-5 8L9 82zM6 84l43 27-6 9-54-17z"/>
            <path stroke="#e6c790" d="M-2 93 61 91M13 81l48 6M22 27l15-1m6-5 19-3m6 2 13 5"/>
        </g></defs>
        <path stroke="var(--brass)" opacity=".46" d="M14 67h122m218 0h122M239 67l6-6 6 6-6 6z"/>
        <use href="#wrap" transform="translate(107 2) rotate(12 60 50)"/>
        <use href="#wrap" transform="translate(383 2) scale(-1 1) rotate(12 60 50)"/>
    </svg>`;
}

function tplWeapon() {
    const bow = state.weapon === 'BOW';
    return `<div class="weapon-pick" role="group" aria-label="Starting weapon">
        <button data-weapon="SWORD" aria-pressed="${state.weapon === 'SWORD'}">Katana</button>
        <button data-weapon="UNARMED" aria-pressed="${state.weapon === 'UNARMED'}">Unarmed</button>
        <button data-weapon="BOW" aria-pressed="${bow}">Yumi</button>
        <button data-weapon="SCYTHE" aria-pressed="${state.weapon === 'SCYTHE'}">Scythe</button>
    </div>
    <div class="blade-prev">${weaponPreview()}</div>
    ${state.weapon === 'UNARMED' ? '<p class="modal-note">Chain five punches or kicks. Crouch and kick to sweep.</p>' : ''}
    ${state.weapon === 'SCYTHE' ? '<p class="modal-note">Chain two cuts into a slam. Throw with the guard button. The blade hits again on its way back.</p>' : ''}
    ${bow ? '<p class="modal-note">Tap to strike. Tap again to sweep. Air tap for a quick shot. Hold to draw, release to shoot.</p>' : ''}
    <div class="ctl"><span class="ctl-l">${state.weapon === 'SWORD' ? 'Blade tint' : 'Menu accent'}</span>
        <div class="swatches">${Object.entries(ACCENTS).map(([n, c]) =>
            `<button class="swatch ${state.accent === n ? 'active' : ''}" data-swatch="${n}" style="--c:${c}" title="${n}" aria-label="${n}"></button>`).join('')}
        </div>
    </div>`;
}

function tplCustomize() {
    return `<div class="tabs">
        <button class="tab active" data-tab="blade">Weapon</button>
        <button class="tab" data-tab="abil">Abilities</button>
    </div>
    <div class="pane" data-pane="blade">${tplWeapon()}</div>
    <div class="pane hidden" data-pane="abil" id="abilPane">${abilitiesHtml()}</div>`;
}

function abilitiesHtml() {
    return ABILITIES.map(a => {
        const eq = state.loadout.includes(a.n);
        const safeName = escapeHtml(a.n);
        const safeTag = escapeHtml(a.t);
        const safeDesc = escapeHtml(a.d.replace('[E]', state.binds.Teleport === 'NONE' ? '' : `[${state.binds.Teleport}]`));
        return `<div class="abil"><div class="a-info">
            <span class="tag ${safeTag}">${safeTag}</span>
            <div class="a-name">${safeName}</div><div class="a-desc">${safeDesc}</div></div>
            <button class="btn ghost small ${eq ? 'equipped' : ''}" data-equip="${safeName}">${eq ? 'EQUIPPED ✓' : 'EQUIP'}</button>
        </div>`;
    }).join('') +
    `<div class="lo-row"><span class="mono small" style="color:var(--dim);letter-spacing:.2em">LOADOUT</span>
        ${state.loadout.map(n => `<span class="chip">${escapeHtml(n)}</span>`).join('')}
        <span class="lo-count">${state.loadout.length} / 3 SLOTS</span></div>`;
}

function renderAbilities() {
    const p = document.getElementById('abilPane');
    if (p) p.innerHTML = abilitiesHtml();
}

/* ================= ONLINE PRESENCE & DIRECT CHALLENGE CLIENT ================= */
let _presenceWs = null;
let _connectingPresenceWs = null;
let _requestingSession = false;
let _presenceReadyQueue = [];
let _serverStatus = 'idle'; // 'idle' | 'waking' | 'online' | 'offline'
let _prewarmStarted = false;
const _onlinePeers = new Map(); // id -> { id, name, tag, title, accent, avatar, roomCode, status, lastSeen }

function getPresenceWsUrl() {
    return getConfiguredServerWsUrl();
}

function updateServerStatusBadge() {
    const el = document.getElementById('mpServerStatusBadge');
    if (!el) return;
    el.classList.remove('online', 'waking', 'offline');
    if (_serverStatus === 'online') {
        el.textContent = '● SERVER ONLINE';
        el.classList.add('online');
        el.style.color = '';
    } else if (_serverStatus === 'waking') {
        el.textContent = 'Connecting…';
        el.classList.add('waking');
        el.style.color = '';
    } else {
        el.textContent = '● SERVER OFFLINE';
        el.classList.add('offline');
        el.style.color = '';
    }
}

function prewarmRenderServer() {
    if (_prewarmStarted || typeof fetch !== 'function') return;
    const wsUrl = getConfiguredServerWsUrl();
    const healthUrl = getHealthCheckHttpUrl(wsUrl);
    if (!healthUrl) {
        _serverStatus = getPresenceWsUrl() ? 'idle' : 'offline';
        return;
    }
    _prewarmStarted = true;
    _serverStatus = 'waking';
    updateServerStatusBadge();

    fetch(healthUrl, { method: 'GET', mode: 'cors', cache: 'no-store' })
        .then((res) => {
            if (res && res.ok) {
                if (!_presenceWs || _presenceWs.readyState !== 1) {
                    ensurePresenceWs();
                } else {
                    _serverStatus = 'online';
                    updateServerStatusBadge();
                }
            } else {
                _serverStatus = 'offline';
                updateServerStatusBadge();
            }
        })
        .catch(() => {
            _serverStatus = 'offline';
            updateServerStatusBadge();
        });
}

export function announcePresence(customStatus = null) {
    const payload = {
        type: 'presence_announce',
        id: playerProfile.id,
        operatorId: playerProfile.id,
        name: playerProfile.callsign,
        tag: playerProfile.tag,
        title: playerProfile.title,
        accent: playerProfile.accent,
        avatar: playerProfile.avatarDataUrl,
        status: customStatus || (window.inGame ? 'IN DUEL' : 'IN LOBBY'),
        ts: Date.now()
    };

    if (_presenceWs && _presenceWs.readyState === 1) {
        try { _presenceWs.send(JSON.stringify(payload)); } catch (_) {}
    }
    refreshOnlineSidebar();
}

export function announceOffline() {
    const payload = {
        type: 'presence_offline',
        id: playerProfile.id
    };
    if (_presenceWs && _presenceWs.readyState === 1) {
        try { _presenceWs.send(JSON.stringify(payload)); } catch (_) {}
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => announceOffline());
    window.addEventListener('pagehide', () => announceOffline());
}

function initPresenceClient() {
    prewarmRenderServer();
    ensurePresenceWs();
    announcePresence();
}

async function ensurePresenceWs(onReady) {
    if (_presenceWs && _presenceWs.readyState === 1) {
        _serverStatus = 'online';
        updateServerStatusBadge();
        if (onReady) onReady(_presenceWs);
        return;
    }
    const wsUrl = getPresenceWsUrl();
    if (!wsUrl) {
        _serverStatus = 'offline';
        updateServerStatusBadge();
        if (onReady) onReady(null);
        return;
    }
    if (onReady) _presenceReadyQueue.push(onReady);
    if (_requestingSession || _connectingPresenceWs?.readyState === 0) {
        return;
    }
    const flushQueue = (sock) => {
        const q = _presenceReadyQueue.splice(0, _presenceReadyQueue.length);
        for (let i = 0; i < q.length; i++) {
            try { q[i](sock); } catch (_) {}
        }
    };
    try {
        _requestingSession = true;
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), 60000);
        let protocols;
        try {
            protocols = await requestProtocols(wsUrl, controller.signal);
        } finally {
            clearTimeout(deadline);
            _requestingSession = false;
        }
        const ws = new WebSocket(wsUrl, protocols);
        _connectingPresenceWs = ws;
        const connectTimeout = setTimeout(() => {
            if (_connectingPresenceWs === ws && ws.readyState !== 1) {
                _connectingPresenceWs = null;
                try { ws.close(); } catch (_) {}
                if (_serverStatus !== 'online') {
                    _serverStatus = getConfiguredServerWsUrl() ? 'waking' : 'offline';
                    updateServerStatusBadge();
                }
                flushQueue(null);
            }
        }, 4500);
        ws.onopen = () => {
            clearTimeout(connectTimeout);
            if (_connectingPresenceWs !== ws) {
                try { ws.close(); } catch (_) {}
                return;
            }
            _connectingPresenceWs = null;
            if (_presenceWs && _presenceWs !== ws && _presenceWs.readyState <= 1) {
                try { _presenceWs.close(); } catch (_) {}
            }
            _presenceWs = ws;
            connectProfile(ws, acceptPlayerName);
            _serverStatus = 'online';
            updateServerStatusBadge();
            announcePresence();
            flushQueue(ws);
        };
        ws.onmessage = (ev) => {
            if (_presenceWs !== ws) return;
            try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'profile_result') {
                    handleNameResponse(msg);
                    return;
                }
                if (msg.type === 'online_roster' && Array.isArray(msg.players)) {
                    const serverIds = new Set();
                    for (const p of msg.players) {
                        if (p.id && !p.isSelf && p.operatorId !== playerProfile.id) {
                            serverIds.add(p.id);
                            _onlinePeers.set(p.id, { ...p, source: 'ws', lastSeen: Date.now() });
                        }
                    }
                    // Server socket IDs replace local tab IDs when presence reconnects.
                    for (const id of _onlinePeers.keys()) {
                        if (!serverIds.has(id)) {
                            _onlinePeers.delete(id);
                        }
                    }
                    refreshDuelHubRoster();
                    refreshOnlineSidebar();
                } else if (msg.type === 'duel_challenge') {
                    showIncomingChallengeBanner(msg, 'ws');
                } else if (msg.type === 'duel_challenge_sent') {
                    onOutgoingChallengeConfirmed(msg);
                } else if (msg.type === 'duel_challenge_declined') {
                    onOutgoingChallengeDeclined(msg);
                } else if (msg.type === 'duel_challenge_expired') {
                    onOutgoingChallengeExpired(msg);
                } else if (msg.type === 'duel_challenge_cancelled') {
                    onIncomingChallengeCancelled(msg);
                } else if (msg.type === 'duel_challenge_error') {
                    if (msg.challengeId) {
                        if (_pendingIncomingChallenge?.challengeId !== msg.challengeId) return;
                        hideIncomingChallengeBanner();
                    } else {
                        if (msg.requestId && _pendingOutgoingChallenge?.requestId !== msg.requestId) return;
                        clearOutgoingChallengeState();
                    }
                    toast(msg.message || 'Invite unavailable', 'gold');
                } else if (msg.type === 'server_busy') {
                    if (_pendingIncomingChallenge?.accepting) hideIncomingChallengeBanner();
                    clearOutgoingChallengeState();
                    if (_isSearchingMatch) cancelMatchmakingSearch();
                    else if (activeModalKey === 'duel' && !_activeLobbyRoom) runDuel();
                    toast('Server busy. Try again shortly.', 'gold');
                } else if (msg.type === 'lobby_room_state') {
                    onLobbyRoomState({ ...msg, mode: 'ws' });
                } else if (msg.type === 'room_launch_match') {
                    onRoomLaunchMatch(msg);
                } else if (msg.type === 'room_not_found') {
                    toast(`Room [${msg.roomCode || ''}] not found`, 'gold');
                    if (activeModalKey === 'duel' && !_activeLobbyRoom) runDuel();
                } else if (msg.type === 'room_full') {
                    toast(`Room [${msg.roomCode || ''}] is already full`, 'gold');
                    if (activeModalKey === 'duel' && !_activeLobbyRoom) runDuel();
                } else if (msg.type === 'opponent_left' && msg.wasPreMatchLobby) {
                    toast(`${msg.opponentName || 'Opponent'} left the duel room`, 'gold');
                } else if (msg.type === 'matchmaking_waiting') {
                    onMatchmakingWaiting(msg);
                } else if (msg.type === 'arena_mismatch') {
                    runDuel();
                    toast('Match already started', 'gold');
                }
            } catch (_) {}
        };
        ws.onerror = () => {
            clearTimeout(connectTimeout);
            if (_connectingPresenceWs === ws) {
                _connectingPresenceWs = null;
                if (_serverStatus !== 'online') {
                    _serverStatus = getConfiguredServerWsUrl() ? 'waking' : 'offline';
                    updateServerStatusBadge();
                }
                flushQueue(null);
            }
        };
        ws.onclose = () => {
            clearTimeout(connectTimeout);
            const wasConnecting = (_connectingPresenceWs === ws);
            const wasActive = (_presenceWs === ws);
            if (wasConnecting) _connectingPresenceWs = null;
            if (!wasActive && !wasConnecting) return;
            if (wasActive) {
                _presenceWs = null;
                connectProfile(null);
                if (_serverStatus === 'online') {
                    _serverStatus = 'offline';
                    updateServerStatusBadge();
                }
                for (const [id, peer] of _onlinePeers.entries()) {
                    if (peer.source === 'ws') _onlinePeers.delete(id);
                }
                if (_pendingIncomingChallenge?.source === 'ws') hideIncomingChallengeBanner();
                if (_pendingOutgoingChallenge?.source === 'ws') clearOutgoingChallengeState();
                if (_isSearchingMatch) {
                    cancelMatchmakingSearch();
                    toast('Connection lost', 'gold');
                }
                if (_activeLobbyRoom && _activeLobbyRoom.mode === 'ws') {
                    clearPendingReady();
                    _activeLobbyRoom = null;
                    if (activeModalKey === 'duel') runDuel();
                    toast('Disconnected from duel room server', 'gold');
                }
                refreshDuelHubRoster();
                refreshOnlineSidebar();
            }
            if (wasConnecting) flushQueue(null);
        };
    } catch (_) {
        _connectingPresenceWs = null;
        _serverStatus = 'offline';
        updateServerStatusBadge();
        flushQueue(null);
    }
}

/* ================= CHALLENGE INVITE & PRE-MATCH DUEL ROOM STATE ================= */
let _pendingOutgoingChallenge = null; // { challengeId, targetId, targetName, targetTag, targetTitle, targetAvatar, roomCode, expiresAt, timeout, source }
let _pendingIncomingChallenge = null; // { challengeId, fromId, fromName, fromTag, fromTitle, fromAccent, fromAvatar, roomCode, source }
let _incomingChallengeTimeout = null;
let _activeLobbyRoom = null; // { roomCode, yourId, yourSlot, players, countdownActive, countdownRemaining, countdownTotal, countdownCancelledBy, mode }
let _launchingFromLobbyRoom = false;
let _pendingReady = null;
let _readyTimeout = null;

function clearPendingReady() {
    clearTimeout(_readyTimeout);
    _readyTimeout = null;
    _pendingReady = null;
}
let _lastCountdownTickSound = null;
let _duelConnectGen = 0;

function hideIncomingChallengeBanner() {
    if (_incomingChallengeTimeout) {
        clearTimeout(_incomingChallengeTimeout);
        _incomingChallengeTimeout = null;
    }
    _pendingIncomingChallenge = null;
    const banner = document.getElementById('challengeBanner');
    if (banner) banner.classList.remove('show');
}

function hideOutgoingChallengeBanner() {
    const banner = document.getElementById('outgoingChallengeBanner');
    if (banner) banner.classList.remove('show');
}

function clearOutgoingChallengeState() {
    if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.timeout) {
        clearTimeout(_pendingOutgoingChallenge.timeout);
    }
    _pendingOutgoingChallenge = null;
    hideOutgoingChallengeBanner();
    refreshDuelHubPendingStrip();
    refreshDuelHubRoster();
    refreshOnlineSidebar();
}

function renderOutgoingChallengeBanner() {
    const banner = document.getElementById('outgoingChallengeBanner');
    if (!banner) return;
    if (!_pendingOutgoingChallenge) {
        banner.classList.remove('show');
        return;
    }
    // If ENTER DUEL modal is open on the hub (not inside a room), show inline pending bar instead of duplicating floating banner
    if (modalOpen && activeModalKey === 'duel' && !_activeLobbyRoom && document.getElementById('duelHubPendingWrap')) {
        banner.classList.remove('show');
        refreshDuelHubPendingStrip();
        return;
    }

    const ch = _pendingOutgoingChallenge;
    const pic = sanitizeAvatarSrc(ch.targetAvatar, getDefaultAvatarSvg('#dbb375'));
    banner.innerHTML = `
        <div class="cb-top">
            <img class="cb-avatar" src="${pic}" alt="">
            <div class="cb-info"><div class="duel-kicker">${ch.sending ? 'Sending invite' : 'Awaiting reply'}</div>
                <div class="cb-name">${escapeHtml(ch.targetName)}</div>
            </div>
            <button id="btnCancelOutgoingBanner">Cancel</button>
        </div>`;
    banner.classList.add('show');
    document.getElementById('btnCancelOutgoingBanner').onclick = () => cancelOutgoingChallenge();
}

function refreshDuelHubPendingStrip() {
    const wrap = document.getElementById('duelHubPendingWrap');
    if (!wrap) return;
    const ch = _pendingOutgoingChallenge;
    wrap.hidden = !ch;
    wrap.innerHTML = ch ? `<span>${ch.sending ? 'Inviting' : 'Waiting for'} ${escapeHtml(ch.targetName)}</span>
        <button id="btnCancelHubChallenge">Cancel invite</button>` : '';
    if (ch) document.getElementById('btnCancelHubChallenge').onclick = () => cancelOutgoingChallenge();
}

function cancelOutgoingChallenge(silent = false) {
    if (!_pendingOutgoingChallenge) return;
    const ch = _pendingOutgoingChallenge;
    if (_presenceWs && _presenceWs.readyState === 1) {
        try {
            _presenceWs.send(JSON.stringify({
                type: 'duel_challenge_cancel',
                challengeId: ch.sending ? undefined : ch.challengeId,
                requestId: ch.requestId
            }));
        } catch (_) {}
    }
    clearOutgoingChallengeState();
    if (!silent) toast(`Cancelled challenge to ${ch.targetName || 'opponent'}`, 'dim');
}

function onOutgoingChallengeConfirmed(msg) {
    const pending = _pendingOutgoingChallenge;
    if (!pending?.sending || pending.targetId !== msg.targetId ||
        (msg.requestId && pending.requestId !== msg.requestId)) return;
    if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.timeout) {
        clearTimeout(_pendingOutgoingChallenge.timeout);
    }
    const expiresInMs = Number(msg.expiresInMs) || 30000;
    const timeout = setTimeout(() => {
        if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.challengeId === msg.challengeId) {
            onOutgoingChallengeExpired({ targetName: msg.targetName });
        }
    }, expiresInMs + 1500);
    _pendingOutgoingChallenge = {
        challengeId: msg.challengeId,
        targetId: msg.targetId,
        targetName: msg.targetName || 'OPPONENT',
        targetTag: msg.targetTag || '0001',
        targetTitle: msg.targetTitle || 'ASHEN BLADE',
        targetAvatar: msg.targetAvatar || '',
        roomCode: msg.roomCode || '',
        expiresAt: Date.now() + expiresInMs,
        timeout,
        source: 'ws'
    };
    refreshDuelHubPendingStrip();
    renderOutgoingChallengeBanner();
    refreshDuelHubRoster();
    refreshOnlineSidebar();
}

function onOutgoingChallengeDeclined(msg) {
    if (!_pendingOutgoingChallenge) return;
    if (msg.challengeId && _pendingOutgoingChallenge.challengeId && msg.challengeId !== _pendingOutgoingChallenge.challengeId) {
        return;
    }
    const name = msg.targetName || _pendingOutgoingChallenge.targetName || 'Opponent';
    const reason = msg.reason || 'declined';
    clearOutgoingChallengeState();
    if (reason === 'offline') {
        toast(`${name} went offline`, 'gold');
    } else if (reason === 'busy') {
        toast(`${name} entered another duel`, 'gold');
    } else {
        toast(`${name} declined your duel challenge`, 'gold');
    }
}

function onOutgoingChallengeExpired(msg) {
    if (!_pendingOutgoingChallenge || (msg?.challengeId && msg.challengeId !== _pendingOutgoingChallenge.challengeId)) return;
    const name = (msg && msg.targetName) || _pendingOutgoingChallenge.targetName || 'Opponent';
    clearOutgoingChallengeState();
    toast(`Challenge invite to ${name} expired`, 'dim');
}

function onIncomingChallengeCancelled(msg) {
    if (_pendingIncomingChallenge && (!msg.challengeId || _pendingIncomingChallenge.challengeId === msg.challengeId)) {
        const fromName = msg.fromName || _pendingIncomingChallenge.fromName || 'Challenger';
        hideIncomingChallengeBanner();
        if (msg.reason === 'expired') {
            toast(`Challenge from ${fromName} expired`, 'dim');
        } else if (msg.reason === 'cancelled') {
            toast(`${fromName} cancelled the challenge`, 'dim');
        }
    }
    if (_pendingOutgoingChallenge && msg.challengeId && _pendingOutgoingChallenge.challengeId === msg.challengeId && msg.reason === 'cancelled') {
        clearOutgoingChallengeState();
    }
}

function showIncomingChallengeBanner(msg, source = 'ws') {
    const banner = document.getElementById('challengeBanner');
    if (!banner || _activeHostRoomCode || window.inGame || _activeLobbyRoom || _pendingIncomingChallenge?.accepting) return;
    if (msg.challengeId && _pendingIncomingChallenge?.challengeId === msg.challengeId) return;
    const rawCode = String(msg.roomCode || 'DUEL').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'DUEL';
    const fromName = escapeHtml(msg.fromName || 'CHALLENGER');
    const fromTag = escapeHtml(msg.fromTag || '0001');
    const fromPic = sanitizeAvatarSrc(msg.fromAvatar, EMBLEM_PRESETS[0].svg);

    if (_incomingChallengeTimeout) {
        clearTimeout(_incomingChallengeTimeout);
        _incomingChallengeTimeout = null;
    }
    const chId = msg.challengeId || '';
    _pendingIncomingChallenge = {
        challengeId: chId,
        fromId: msg.fromId || '',
        fromName: msg.fromName || 'CHALLENGER',
        fromTag: msg.fromTag || '0001',
        fromTitle: msg.fromTitle || 'ASHEN BLADE',
        fromAccent: msg.fromAccent || 'Crimson',
        fromAvatar: msg.fromAvatar || '',
        roomCode: rawCode,
        source
    };
    _incomingChallengeTimeout = setTimeout(() => {
        _incomingChallengeTimeout = null;
        if (_pendingIncomingChallenge && _pendingIncomingChallenge.challengeId === chId) {
            const expiredName = _pendingIncomingChallenge.fromName || 'Challenger';
            hideIncomingChallengeBanner();
            toast(`Challenge from ${expiredName} expired`, 'dim');
        }
    }, 31000);

    try {
        if (window.audioManager && typeof window.audioManager.playUiClick === 'function') {
            window.audioManager.playUiClick('toggleOn');
        }
    } catch (_) {}

    banner.innerHTML = `
        <div class="cb-top">
            <img class="cb-avatar" src="${fromPic}" alt="">
            <div class="cb-info">
                <div class="duel-kicker">Duel invitation</div>
                <div class="cb-name">${fromName} <small>#${fromTag}</small></div>
            </div>
        </div>
        <div class="cb-actions">
            <button id="btnDeclineChallenge">Decline</button>
            <button id="btnAcceptChallenge" class="duel-action">Accept</button>
        </div>`;
    banner.classList.add('show');

    const btnDecline = document.getElementById('btnDeclineChallenge');
    const btnAccept = document.getElementById('btnAcceptChallenge');
    if (btnDecline) {
        btnDecline.onclick = () => {
            const cur = _pendingIncomingChallenge;
            if (!cur || cur.accepting || cur.challengeId !== chId) return;
            hideIncomingChallengeBanner();
            if (cur.source === 'ws' && _presenceWs && _presenceWs.readyState === 1) {
                try {
                    _presenceWs.send(JSON.stringify({
                        type: 'duel_challenge_decline',
                        challengeId: cur.challengeId
                    }));
                } catch (_) {}
            }
            toast(`Declined challenge from ${cur.fromName}`, 'dim');
        };
    }
    if (btnAccept) {
        btnAccept.onclick = () => {
            const cur = _pendingIncomingChallenge;
            if (!cur || cur.accepting || cur.challengeId !== chId) return;
            cur.accepting = true;
            btnAccept.disabled = btnDecline.disabled = true;
            btnAccept.textContent = 'Joining…';
            if (_isSearchingMatch) cancelMatchmakingSearch();
            if (_pendingOutgoingChallenge) cancelOutgoingChallenge(true);

            if (cur.source === 'ws' && _presenceWs && _presenceWs.readyState === 1) {
                try {
                    _presenceWs.send(JSON.stringify({
                        type: 'duel_challenge_accept',
                        challengeId: cur.challengeId,
                        operatorId: playerProfile.id,
                        name: playerProfile.callsign,
                        tag: playerProfile.tag,
                        title: playerProfile.title,
                        accent: playerProfile.accent,
                        avatar: playerProfile.avatarDataUrl
                    }));
                    return;
                } catch (_) {}
            }
            hideIncomingChallengeBanner();
            toast('Invite unavailable', 'gold');
        };
    }
}

function sendDirectChallenge(targetPeer) {
    if (!targetPeer?.id || _activeHostRoomCode || _pendingIncomingChallenge?.accepting || window.inGame || _isSearchingMatch) return;
    if (_pendingOutgoingChallenge?.targetId === targetPeer.id) return;
    if (_pendingOutgoingChallenge) cancelOutgoingChallenge(true);
    if (_activeLobbyRoom) {
        toast('Leave your current Duel Room first', 'gold');
        return;
    }

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars.charAt(crypto.getRandomValues(new Uint8Array(1))[0] % chars.length);
    const localChallengeId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const useWs = _presenceWs?.readyState === 1;
    if (!useWs) return toast('Server unavailable. Try again shortly.', 'gold');

    const timeout = setTimeout(() => {
        if (_pendingOutgoingChallenge?.challengeId === localChallengeId) {
            onOutgoingChallengeExpired({ targetName: targetPeer.name });
        }
    }, 31000);

    _pendingOutgoingChallenge = {
        challengeId: localChallengeId,
        requestId: localChallengeId,
        sending: useWs,
        targetId: targetPeer.id,
        targetName: targetPeer.name || 'CHALLENGER',
        targetTag: targetPeer.tag || '0001',
        targetTitle: targetPeer.title || 'ASHEN BLADE',
        targetAvatar: targetPeer.avatar || '',
        roomCode: code,
        expiresAt: Date.now() + 30000,
        timeout,
        source: 'ws'
    };

    try {
        if (useWs) {
            _presenceWs.send(JSON.stringify({
                type: 'duel_challenge',
                requestId: localChallengeId,
                targetId: targetPeer.id,
                operatorId: playerProfile.id,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl,
                roomCode: code
            }));
        }
    } catch (_) {
        cancelOutgoingChallenge(false);
        toast('Server unavailable', 'gold');
        return;
    }

    // Sender remains in the menu — Duel Room opens ONLY when the target accepts!
    refreshDuelHubPendingStrip();
    renderOutgoingChallengeBanner();
    refreshDuelHubRoster();
    refreshOnlineSidebar();
}

/* ================= PRE-MATCH DUEL ROOM MENU & 5s READY COUNTDOWN ================= */
function toggleLobbyRoomReady(choice = null) {
    const room = _activeLobbyRoom;
    if (!room || _pendingReady) return;
    const me = room.players.find(p => p.isYou);
    const opp = room.players.find(p => !p.isYou);
    if (!me || (choice !== null && choice === me.arenaId)) return;
    const arenaId = choice ?? me.arenaId;
    const nextReady = choice === null && !me.ready;
    if (!validArena(arenaId) || (nextReady && !agreedArena(arenaId, opp?.arenaId))) return;
    const vote = { arenaId, ready: nextReady };
    _pendingReady = vote;
    const button = document.getElementById('btnToggleLobbyReady');
    if (button) {
        button.disabled = true;
        button.textContent = 'Updating…';
    }
    _readyTimeout = setTimeout(() => {
        clearPendingReady();
        if (_activeLobbyRoom) renderDuelLobbyRoomUI(_activeLobbyRoom);
    }, 6000);

    try {
        if (window.audioManager && typeof window.audioManager.playUiClick === 'function') {
            window.audioManager.playUiClick(nextReady ? 'toggleOn' : 'toggleOff');
        }
    } catch (_) {}

    if (_presenceWs?.readyState === 1) {
        _presenceWs.send(JSON.stringify({
            type: 'room_ready_toggle', roomCode: room.roomCode, ...vote
        }));
    }
}

function leaveLobbyRoom(returnToHub = true) {
    clearPendingReady();
    const cur = _activeLobbyRoom;
    _activeLobbyRoom = null;
    _activeHostRoomCode = null;
    _lastCountdownTickSound = null;

    if (cur) {
        if (_presenceWs && _presenceWs.readyState === 1) {
            try {
                _presenceWs.send(JSON.stringify({ type: 'room_leave', roomCode: cur.roomCode }));
            } catch (_) {}
        }
    }

    if (returnToHub) {
        const modalTitle = $('#modalTitle');
        if (modalTitle) modalTitle.textContent = TITLES.duel || 'ENTER DUEL';
        runDuel();
    }
}

function onLobbyRoomState(roomState) {
    if (!roomState?.roomCode || window.inGame) return;
    // Ignore late ticks and ready acknowledgements after closing a room.
    if (_activeLobbyRoom && _activeLobbyRoom.roomCode !== roomState.roomCode) return;
    if (!_activeLobbyRoom) {
        if (roomState.searchId !== undefined && (!_isSearchingMatch || roomState.searchId !== _duelConnectGen)) {
            if (roomState.mode === 'ws') _presenceWs?.send(JSON.stringify({ type: 'room_leave', roomCode: roomState.roomCode }));
            return;
        }
        const invite = roomState.event === 'room_opened';
        const expectedInvite = !roomState.challengeId ||
            roomState.challengeId === _pendingOutgoingChallenge?.challengeId ||
            roomState.challengeId === _pendingIncomingChallenge?.challengeId;
        if (invite ? !expectedInvite : (roomState.event !== 'player_joined' || activeModalKey !== 'duel' || !_activeHostRoomCode)) {
            if (roomState.mode === 'ws' && (invite || roomState.event === 'player_joined')) {
                _presenceWs?.send(JSON.stringify({ type: 'room_leave', roomCode: roomState.roomCode }));
            }
            return;
        }
        clearPendingReady();
    }
    const me = roomState.players?.find(p => p.isYou);
    if (!me) return;
    const other = roomState.players.find(p => !p.isYou);
    if (_pendingReady && (!other || (_pendingReady.ready && other.arenaId !== _pendingReady.arenaId) ||
        (me.arenaId === _pendingReady.arenaId && me.ready === _pendingReady.ready))) clearPendingReady();
    const prevWasRoom = Boolean(_activeLobbyRoom && _activeLobbyRoom.roomCode === roomState.roomCode);
    const prevCountdown = _activeLobbyRoom ? Boolean(_activeLobbyRoom.countdownActive) : false;
    if (prevWasRoom && roomState.event === 'countdown_tick') {
        _activeLobbyRoom = roomState;
        renderDuelLobbyRoomUI(roomState);
        if (_lastCountdownTickSound !== roomState.countdownRemaining) window.audioManager?.playUiClick?.('click');
        _lastCountdownTickSound = roomState.countdownRemaining;
        return;
    }
    clearOutgoingChallengeState();
    hideIncomingChallengeBanner();
    closeOnlineSidebar();
    if (_searchTimer) {
        clearInterval(_searchTimer);
        _searchTimer = null;
    }
    _isSearchingMatch = false;
    _activeHostRoomCode = null;
    _activeLobbyRoom = roomState;

    if (!prevWasRoom || roomState.event === 'room_opened') {
        _lastCountdownTickSound = null;
        try {
            if (window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
                window.audioManager.playKatanaChime(0.45);
            }
        } catch (_) {}
    }

    if (roomState.countdownActive && roomState.countdownRemaining > 0) {
        if (_lastCountdownTickSound !== roomState.countdownRemaining) {
            _lastCountdownTickSound = roomState.countdownRemaining;
            try {
                if (window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                    window.audioManager.playUiClick('click');
                }
            } catch (_) {}
        }
    } else {
        _lastCountdownTickSound = null;
        if (prevCountdown && roomState.countdownCancelledBy) {
            try {
                if (window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                    window.audioManager.playUiClick('toggleOff');
                }
            } catch (_) {}
            // The room displays both current ready states.
        }
    }

    if (!modalOpen || activeModalKey !== 'duel') {
        openModal('duel');
        return;
    }
    const modalTitle = $('#modalTitle');
    if (modalTitle) modalTitle.textContent = 'DUEL ROOM';
    const modalBox = $('#modalBox');
    if (modalBox) {
        modalBox.classList.remove('narrow');
        modalBox.classList.add('duel-hub');
    }
    renderDuelLobbyRoomUI(roomState);
}

function onRoomLaunchMatch(msg) {
    if (!msg || window.inGame) return;
    if (!_activeLobbyRoom || _activeLobbyRoom.roomCode !== msg.roomCode) return;
    if (!validArena(msg.arenaId) || _activeLobbyRoom.players.length !== 2 ||
        !_activeLobbyRoom.players.every(p => p.ready && p.arenaId === msg.arenaId)) return;
    clearPendingReady();
    _activeLobbyRoom = null;
    _activeHostRoomCode = null;
    _lastCountdownTickSound = null;
    clearOutgoingChallengeState();
    hideIncomingChallengeBanner();

    try {
        if (window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
            window.audioManager.playKatanaChime(0.75);
        }
    } catch (_) {}


    if (msg.type === 'room_launch_match') rememberGuestSeat(_presenceWs, msg);
    _launchingFromLobbyRoom = true;
    try {
        enterGround({
            enabled: true,
            mode: 'join',
            arenaId: msg.arenaId,
            roomCode: msg.roomCode,
            slot: msg.yourSlot,
            operatorId: playerProfile.id,
            transport: 'ws',
            playerName: playerProfile.callsign,
            playerTag: playerProfile.tag,
            playerTitle: playerProfile.title,
            playerAccent: playerProfile.accent,
            playerAvatar: playerProfile.avatarDataUrl,
            opponentProfile: msg.opponent
        });
    } finally {
        _launchingFromLobbyRoom = false;
    }
}

function duelistSlot(player, self, showReady) {
    const name = escapeHtml(player?.name || (self ? playerProfile.callsign : 'Waiting…'));
    const picture = player && sanitizeAvatarSrc(player.avatar, getDefaultAvatarSvg(self ? '#e5b476' : '#da4640'));
    const ready = showReady && player?.ready;
    return `<div class="dr-slot ${ready ? 'is-ready' : ''}" id="${self ? 'drSelfSlot' : 'drOpponentSlot'}">
        <div class="duel-kicker">${self ? 'You' : 'Opponent'}</div>
        ${picture ? `<img class="dr-avatar" src="${picture}" alt="">` : '<div class="dr-avatar vacant"></div>'}
        <div class="dr-name">${name}</div>
        ${player && showReady ? `<span class="dr-status">${ready ? 'Ready' : 'Not ready'}</span>` : ''}
    </div>`;
}

function renderDuelLobbyRoomUI(roomState) {
    const box = document.getElementById('duelBox');
    if (!box || !roomState) return;
    const me = roomState.players.find(p => p.isYou);
    const opp = roomState.players.find(p => !p.isYou);
    if (!me) return;
    const counting = opp && roomState.countdownActive && roomState.countdownRemaining > 0;
    const time = String(Math.max(0, Math.min(5, Number(roomState.countdownRemaining) || 0)));
    const digit = box.querySelector('#drCountdownDigit');
    if (roomState.event === 'countdown_tick' && counting && digit) {
        digit.textContent = time;
        return;
    }

    const pending = _pendingReady !== null;
    const agreed = agreedArena(me.arenaId, opp?.arenaId);
    const code = escapeHtml(roomState.roomCode);
    const label = pending ? 'Updating…' : me.ready ? 'I AM NOT READY' : 'I AM READY';
    const status = !opp ? 'Waiting for opponent' : counting ? 'Duel begins in' : 'Best of three';
    const focusId = box.contains(document.activeElement) && document.activeElement.id;
    box.innerHTML = `
        <div class="dr-wrap">
            <div class="dr-top">
                <button id="btnCopyLobbyCode" title="Copy room code">Room <b>${code}</b></button>
                <button id="btnLeaveDuelRoom">Leave room</button>
            </div>
            <div class="dr-stage">
                ${duelistSlot(me, true, true)}
                <div class="dr-center">
                    <span class="duel-kicker">${status}</span>
                    ${counting ? `<strong id="drCountdownDigit" aria-live="polite">${time}</strong>` : '<strong>VS</strong>'}
                </div>
                ${duelistSlot(opp, false, true)}
            </div>
            ${arenaPicker(me.arenaId, opp?.arenaId, true)}
            <button class="duel-action" id="btnToggleLobbyReady" ${opp && (agreed || me.ready) && !pending ? '' : 'disabled'}>${label}</button>
        </div>`;
    const copy = document.getElementById('btnCopyLobbyCode');
    copy.onclick = async () => {
        try {
            await navigator.clipboard.writeText(roomState.roomCode);
            copy.textContent = 'Copied';
            setTimeout(() => { copy.innerHTML = `Room <b>${code}</b>`; }, 1500);
        } catch {
            toast(`Room code · ${roomState.roomCode}`, 'gold');
        }
    };
    document.getElementById('btnLeaveDuelRoom').onclick = () => leaveLobbyRoom(true);
    bindArenaPicker(box, toggleLobbyRoomReady);
    document.getElementById('btnToggleLobbyReady').onclick = () => toggleLobbyRoomReady();
    if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
}

/* ================= CYBERNETIC PLAYERS ONLINE SIDEBAR CONTROLLER ================= */
let _isOnlineSidebarOpen = false;

export function isOnlineSidebarOpen() {
    return _isOnlineSidebarOpen;
}

function _isMainMenuActive() {
    if (typeof window === 'undefined') return true;
    return !(window.inGame || window.isGameInitializing || window.gameState === 'PLAYING');
}

export function setOnlineSidebarVisible(visible) {
    const sidebar = document.getElementById('playerOnlineSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (!visible) {
        closeOnlineSidebar();
    }
    if (sidebar) {
        sidebar.style.display = visible ? '' : 'none';
    }
    if (backdrop) {
        backdrop.style.display = visible ? '' : 'none';
    }
}

export function openOnlineSidebar() {
    if (!_isMainMenuActive()) return;
    if (_isOnlineSidebarOpen) return;
    _isOnlineSidebarOpen = true;

    const sidebar = document.getElementById('playerOnlineSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (sidebar) {
        sidebar.classList.add('open');
        sidebar.setAttribute('aria-hidden', 'false');
    }
    if (backdrop) {
        backdrop.classList.add('open');
        backdrop.setAttribute('aria-hidden', 'false');
    }

    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
        window.audioManager.playUiClick('click');
    }

    refreshOnlineSidebar();
}

export function closeOnlineSidebar() {
    if (!_isOnlineSidebarOpen) return;
    _isOnlineSidebarOpen = false;

    const sidebar = document.getElementById('playerOnlineSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (sidebar) {
        sidebar.classList.remove('open');
        sidebar.setAttribute('aria-hidden', 'true');
    }
    if (backdrop) {
        backdrop.classList.remove('open');
        backdrop.setAttribute('aria-hidden', 'true');
    }

    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
        window.audioManager.playUiClick('click');
    }
}

export function toggleOnlineSidebar() {
    if (_isOnlineSidebarOpen) {
        closeOnlineSidebar();
    } else {
        openOnlineSidebar();
    }
}

let _lastRosterSignature = '';
let _lastPeerCount = -1;

export function refreshOnlineSidebar() {
    // 1. Update Self Operator Card
    const selfAvatarEl = document.getElementById('sidebarSelfAvatar');
    const selfNameEl = document.getElementById('sidebarSelfName');
    const selfTagEl = document.getElementById('sidebarSelfTag');
    const selfTitleEl = document.getElementById('sidebarSelfTitle');

    if (selfAvatarEl && playerProfile.avatarDataUrl) {
        selfAvatarEl.src = playerProfile.avatarDataUrl;
    }
    if (selfNameEl) selfNameEl.textContent = playerProfile.callsign || 'ZERO';
    if (selfTagEl) selfTagEl.textContent = '#' + (playerProfile.tag || '0000');
    if (selfTitleEl) selfTitleEl.textContent = `« ${playerProfile.title || 'ASHEN BLADE'} »`;

    // 2. Filter active peers (seen within last 12 seconds - 2x 5s heartbeat interval)
    const now = Date.now();
    const activePeers = [];
    for (const [id, peer] of _onlinePeers.entries()) {
        if (!peer || (peer.operatorId || id) === playerProfile.id) continue;
        if (peer.lastSeen && (now - peer.lastSeen > 12000)) {
            _onlinePeers.delete(id);
            continue;
        }
        activePeers.push(peer);
    }

    const totalOnline = 1 + activePeers.length; // Self + peers

    // 3. Update count badges & trigger subtle ping if count changed (player came online / left)
    const badgeEl = document.getElementById('sidebarOnlineBadge');
    if (badgeEl) {
        if (_lastPeerCount !== -1 && _lastPeerCount !== totalOnline) {
            badgeEl.classList.remove('ping');
            void badgeEl.offsetWidth; // Force CSS reflow to re-trigger animation
            badgeEl.classList.add('ping');
            setTimeout(() => { if (badgeEl) badgeEl.classList.remove('ping'); }, 750);
        }
        badgeEl.textContent = String(totalOnline);
    }
    _lastPeerCount = totalOnline;

    const countEl = document.getElementById('sidebarOnlineCount');
    if (countEl) countEl.textContent = String(totalOnline);

    const peerStatusCount = document.getElementById('sidebarPeerStatusCount');
    if (peerStatusCount) {
        peerStatusCount.textContent = String(activePeers.length);
    }

    // 4. Render Roster List (differencing to ensure zero layout thrashing or scroll jumps if unchanged)
    const rosterList = document.getElementById('sidebarRosterList');
    if (!rosterList) return;

    const pendingTargetId = _pendingOutgoingChallenge ? _pendingOutgoingChallenge.targetId : '';
    const currentSignature = activePeers.map(p => {
        const av = typeof p.avatar === 'string' ? `${p.avatar.length}:${p.avatar.slice(-12)}` : '';
        return `${p.id}:${p.name || ''}:${p.tag || ''}:${p.title || ''}:${av}:${p.status || ''}:${p.roomCode || ''}:${p.id === pendingTargetId ? 'P' : ''}`;
    }).join('|');
    if (_lastRosterSignature === currentSignature && rosterList.children.length > 0) {
        return;
    }
    _lastRosterSignature = currentSignature;

    if (activePeers.length === 0) {
        rosterList.innerHTML = `<div class="cs-empty-simple">No other players online</div>`;
        return;
    }

    const defaultAvatarSvg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='%23101218'/><path d='M32 10 L50 32 L32 54 L14 32 Z' fill='none' stroke='%23ff2f2f' stroke-width='3'/><circle cx='32' cy='32' r='7' fill='%23ff2f2f'/></svg>";

    rosterList.innerHTML = activePeers.map(peer => {
        const safeRoom = peer.roomCode ? String(peer.roomCode).replace(/[^A-Z0-9]/gi, '').slice(0, 6) : '';
        const isHosting = !!safeRoom;
        const isBusy = !isHosting && (peer.status === 'IN DUEL' || peer.status === 'IN ROOM');
        const isPending = Boolean(_pendingOutgoingChallenge && _pendingOutgoingChallenge.targetId === peer.id);
        const statusClass = isHosting ? 'cs-status-host' : (isBusy ? 'cs-status-duel' : 'cs-status-lobby');
        const statusLabel = escapeHtml(isHosting ? `HOSTING [${safeRoom}]` : (peer.status || 'IN LOBBY'));
        const actionLabel = escapeHtml(
            isPending ? 'Cancel invite'
                : (isHosting ? `Join ${safeRoom}`
                    : (isBusy ? (peer.status || 'BUSY') : 'Invite'))
        );
        const actionType = isPending ? 'cancel-challenge' : (isHosting ? 'join-room' : (isBusy ? 'busy' : 'direct-challenge'));
        const safeId = escapeHtml(peer.id);
        const safeName = escapeHtml(peer.name || 'OPERATOR');
        const safeTitle = escapeHtml(peer.title || 'CHALLENGER');
        const safeTag = escapeHtml(peer.tag || '0000');
        const safeAvatar = sanitizeAvatarSrc(peer.avatar, defaultAvatarSvg);

        return `
            <div class="cs-peer-card" data-peer-id="${safeId}">
                <img class="cs-peer-avatar" src="${safeAvatar}" alt="${safeName}">
                <div class="cs-peer-info">
                    <div class="cs-peer-name-row">
                        <span class="cs-peer-name">${safeName}</span>
                        <span class="cs-peer-status ${statusClass}">${statusLabel}</span>
                    </div>
                    <div class="cs-peer-sub">«${safeTitle}» #${safeTag}</div>
                </div>
                <button class="cs-peer-action-btn" data-action="${actionType}" data-peer-id="${safeId}" data-room-code="${escapeHtml(safeRoom)}" ${isBusy ? 'disabled' : ''}>
                    ${actionLabel}
                </button>
            </div>
        `;
    }).join('');

    // Wire action buttons on peer cards
    rosterList.querySelectorAll('.cs-peer-action-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            if (action === 'busy') return;
            if (action === 'cancel-challenge') {
                cancelOutgoingChallenge();
                return;
            }
            const peerId = btn.dataset.peerId;
            const peer = _onlinePeers.get(peerId);
            if (!peer) return;

            closeOnlineSidebar();

            if (action === 'join-room' && btn.dataset.roomCode) {
                if (!modalOpen || activeModalKey !== 'duel') openModal('duel');
                joinPrivateRoom(btn.dataset.roomCode);
            } else {
                sendDirectChallenge(peer);
            }
        });
    });
}

export function getOnlinePeers() {
    return _onlinePeers;
}

// Expose on window for runtime / test access
if (typeof window !== 'undefined') {
    window.openOnlineSidebar = openOnlineSidebar;
    window.closeOnlineSidebar = closeOnlineSidebar;
    window.toggleOnlineSidebar = toggleOnlineSidebar;
    window.refreshOnlineSidebar = refreshOnlineSidebar;
    window.isOnlineSidebarOpen = isOnlineSidebarOpen;
    window.getOnlinePeers = getOnlinePeers;
}


configureProfileStudioCallbacks({ toast, announcePresence });

/* ================= 1v1 MULTIPLAYER MATCHMAKING QUEUE & LOBBY ================= */
let _isSearchingMatch = false;
let _searchTimer = null;
let _searchStartTime = 0;
let _activeHostRoomCode = null;


function beginDuelSearch() {
    if (_pendingIncomingChallenge?.accepting || _isSearchingMatch || _activeLobbyRoom) return false;
    if (_pendingOutgoingChallenge) cancelOutgoingChallenge(true);
    return true;
}

function startMatchmakingSearch() {
    if (!beginDuelSearch()) return;

    _isSearchingMatch = true;
    _searchStartTime = Date.now();
    _activeHostRoomCode = null;

    renderMatchmakingQueueUI(1);

    if (_searchTimer) clearInterval(_searchTimer);
    _searchTimer = setInterval(updateMatchmakingTimerUI, 1000);

    const gen = ++_duelConnectGen;
    const queuePayload = {
        searchId: gen,
        type: 'matchmaking_queue',
        id: playerProfile.id,
        operatorId: playerProfile.id,
        name: playerProfile.callsign,
        tag: playerProfile.tag,
        title: playerProfile.title,
        accent: playerProfile.accent,
        avatar: playerProfile.avatarDataUrl
    };

    ensurePresenceWs(ws => {
        if (gen !== _duelConnectGen || !_isSearchingMatch || !modalOpen || activeModalKey !== 'duel') return;
        if (ws?.readyState === 1) {
            ws.send(JSON.stringify(queuePayload));
        } else {
            cancelMatchmakingSearch();
            toast('Server unavailable. Try again shortly.', 'gold');
        }
    });

}

function cancelMatchmakingSearch() {
    _duelConnectGen++;
    _isSearchingMatch = false;
    _activeHostRoomCode = null;
    if (_searchTimer) {
        clearInterval(_searchTimer);
        _searchTimer = null;
    }

    if (_presenceWs && _presenceWs.readyState === 1) {
        try { _presenceWs.send(JSON.stringify({ type: 'matchmaking_cancel' })); } catch (_) {}
    }

    runDuel();
}

function renderMatchmakingQueueUI(initialQueueCount = 1) {
    const box = document.getElementById('duelBox');
    if (!box) return;
    box.innerHTML = `<div class="dh-search">
        <svg class="crest" aria-hidden="true"><use href="#ronin-crest"/></svg>
        <h3 id="queueStatusText" role="status">Connecting…</h3>
        <span class="duel-kicker"><span id="queueElapsedTimer">00:00</span> · <span id="queueCountVal">${initialQueueCount}</span> in queue</span>
        <button id="btnCancelMatchQueue">Cancel search</button>
    </div>`;
    document.getElementById('btnCancelMatchQueue').onclick = cancelMatchmakingSearch;
}

function updateMatchmakingTimerUI() {
    const el = document.getElementById('queueElapsedTimer');
    if (!el || !_searchStartTime) return;
    const diffSec = Math.floor((Date.now() - _searchStartTime) / 1000);
    const mm = String(Math.floor(diffSec / 60)).padStart(2, '0');
    const ss = String(diffSec % 60).padStart(2, '0');
    el.textContent = `${mm}:${ss}`;
}

function onMatchmakingWaiting(msg) {
    const countEl = document.getElementById('queueCountVal');
    if (countEl && msg.queueCount) countEl.textContent = msg.queueCount;
    const statusEl = document.getElementById('queueStatusText');
    if (statusEl) statusEl.textContent = 'Finding opponent';
}

function hostPrivateRoom() {
    if (!beginDuelSearch()) return;

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars.charAt(crypto.getRandomValues(new Uint8Array(1))[0] % chars.length);
    _activeHostRoomCode = code;

    const box = document.getElementById('duelBox');
    if (box) box.innerHTML = '<h3 class="dh-search" role="status">Opening room…</h3>';

    const gen = ++_duelConnectGen;
    ensurePresenceWs((ws) => {
        if (gen !== _duelConnectGen || !modalOpen || activeModalKey !== 'duel') return;
        if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify({
                type: 'create_room',
                roomCode: code,
                lobbyMode: true,
                operatorId: playerProfile.id,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl
            }));
        } else {
            _activeHostRoomCode = null;
            runDuel();
            toast('Dedicated WebSocket server is currently unreachable', 'gold');
        }
    });
}

function joinPrivateRoom(overrideCode = null) {
    const codeEl = document.getElementById('mpRoomCodeInput');
    const rawInput = (typeof overrideCode === 'string' && overrideCode.trim())
        ? overrideCode
        : ((codeEl && codeEl.value) || '');
    const roomCode = rawInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (roomCode.length < 4) {
        toast('Enter a room code', 'gold');
        if (codeEl) codeEl.focus();
        return;
    }

    if (!beginDuelSearch()) return;
    _activeHostRoomCode = roomCode;
    const box = document.getElementById('duelBox');
    if (box) box.innerHTML = `<h3 class="dh-search" role="status">Joining ${escapeHtml(roomCode)}…</h3>`;

    const gen = ++_duelConnectGen;
    ensurePresenceWs((ws) => {
        if (gen !== _duelConnectGen || !modalOpen || activeModalKey !== 'duel') return;
        if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify({
                type: 'join_room',
                roomCode,
                lobbyMode: true,
                operatorId: playerProfile.id,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl
            }));
        } else {
            runDuel();
            toast('Server unavailable. Try again shortly.', 'gold');
        }
    });
}

function refreshDuelHubRoster() {
    const listEl = document.getElementById('duelHubRosterList');
    const countEl = document.getElementById('duelHubOnlineCount');
    if (!listEl) return;

    const now = Date.now();
    const peers = [];
    for (const [id, peer] of _onlinePeers.entries()) {
        if (!peer || (peer.operatorId || id) === playerProfile.id) continue;
        if (peer.lastSeen && (now - peer.lastSeen > 12000)) {
            _onlinePeers.delete(id);
            continue;
        }
        peers.push(peer);
    }

    if (countEl) {
        countEl.textContent = String(peers.length);
    }

    if (peers.length === 0) {
        listEl.innerHTML = '<div class="dh-roster-empty">No other players online</div>';
        return;
    }

    // Keep keyboard focus and pointer presses intact on presence heartbeats.
    const signature = JSON.stringify([_pendingOutgoingChallenge?.targetId, peers.map(p =>
        [p.id, p.name, p.tag, p.status, p.roomCode, p.avatar])]);
    if (listEl._roster === signature && listEl.firstElementChild?.classList.contains('dh-peer-row')) return;
    listEl._roster = signature;
    listEl.innerHTML = peers.map(peer => {
        const safeRoom = peer.roomCode ? String(peer.roomCode).replace(/[^A-Z0-9]/gi, '').slice(0, 6) : '';
        const isHosting = !!safeRoom;
        const isBusy = !isHosting && (peer.status === 'IN DUEL' || peer.status === 'IN ROOM');
        const isPending = Boolean(_pendingOutgoingChallenge && _pendingOutgoingChallenge.targetId === peer.id);
        const safeId = escapeHtml(peer.id);
        const safeName = escapeHtml(peer.name || 'OPERATOR');
        const safeTag = escapeHtml(peer.tag || '0001');
        const safeAvatar = sanitizeAvatarSrc(peer.avatar, getDefaultAvatarSvg('#d7ae72'));

        const stClass = isHosting ? 'host' : (isBusy ? 'busy' : 'lobby');
        const stLabel = escapeHtml(isHosting ? `ROOM [${safeRoom}]` : (peer.status || 'IN LOBBY'));

        let btnCls = 'dh-peer-btn';
        let btnAction = 'challenge';
        let btnText = 'Invite';
        if (isPending) {
            btnCls = 'dh-peer-btn';
            btnAction = 'busy';
            btnText = 'Invited';
        } else if (isHosting) {
            btnCls = 'dh-peer-btn join';
            btnAction = 'join';
            btnText = `JOIN ${safeRoom}`;
        } else if (isBusy) {
            btnCls = 'dh-peer-btn busy';
            btnAction = 'busy';
            btnText = peer.status === 'IN ROOM' ? 'IN ROOM' : 'IN DUEL';
        }

        return `
            <div class="dh-peer-row ${isPending ? 'is-pending' : ''}">
                <div class="dh-peer-left">
                    <img class="dh-peer-av" src="${safeAvatar}" alt="${safeName}">
                    <div class="dh-peer-info">
                        <div class="dh-peer-name">${safeName} <small>#${safeTag}</small></div>
                        <div class="dh-peer-meta">
                            <span class="dh-peer-st ${stClass}">${stLabel}</span>
                        </div>
                    </div>
                </div>
                <button class="${btnCls}" data-dh-action="${btnAction}" data-peer-id="${safeId}" data-room-code="${escapeHtml(safeRoom)}" ${isBusy || isPending ? 'disabled' : ''}>${btnText}</button>
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('[data-dh-action]').forEach(btn => {
        btn.addEventListener('click', () => {
            const action = btn.dataset.dhAction;
            if (action === 'busy') return;
            if (action === 'join' && btn.dataset.roomCode) {
                joinPrivateRoom(btn.dataset.roomCode);
                return;
            }
            const peer = _onlinePeers.get(btn.dataset.peerId);
            if (peer) sendDirectChallenge(peer);
        });
    });
}

function runDuel() {
    _activeHostRoomCode = null;
    const modalBox = $('#modalBox');
    if (modalBox) {
        modalBox.classList.remove('narrow');
        modalBox.classList.add('duel-hub');
    }
    const modalTitle = $('#modalTitle');
    if (modalTitle) modalTitle.textContent = TITLES.duel || 'ENTER DUEL';

    const box = document.getElementById('duelBox');
    if (!box) return;

    const safeDuelAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, getDefaultAvatarSvg('#2bd9ff'));
    const safeDuelCallsign = escapeHtml(playerProfile.callsign || 'RONIN');
    const safeDuelTag = escapeHtml(playerProfile.tag || '0001');
    box.innerHTML = `
        <div class="dh-operator-bar">
            <img id="duelLobbyAvatar" class="dh-op-avatar" src="${safeDuelAvatar}" alt="">
            <div class="dh-op-name-row">
                <strong id="duelCallsign">${safeDuelCallsign}</strong>
                <small>#${safeDuelTag}</small>
            </div>
            <button id="btnEditFullProfile" data-modal="profile">Edit profile</button>
            <span id="mpServerStatusBadge" class="dh-link-pill">Connecting…</span>
        </div>
        <div id="duelHubPendingWrap" role="status" hidden></div>
        <div class="dh-grid">
            <div class="dh-modes-col">
                <div class="dh-hero">
                    <svg class="crest" aria-hidden="true"><use href="#ronin-crest"/></svg>
                    <span class="duel-kicker">1v1 · Best of three</span>
                    <h3>Quick match</h3>
                    <button class="duel-action" id="btnMpQuickMatch">Find opponent</button>
                </div>
                <h3>Private room</h3>
                <div class="dh-code-row">
                    <button id="btnMpHostRoom">Create room</button>
                    <input id="mpRoomCodeInput" maxlength="6" placeholder="Code" aria-label="Room code" autocomplete="off">
                    <button id="btnMpJoinRoom">Join</button>
                </div>
            </div>
            <div class="dh-roster-panel">
                <h3>Players online <small id="duelHubOnlineCount">0</small></h3>
                <div id="duelHubRosterList"></div>
            </div>
        </div>`;

    const codeInp = document.getElementById('mpRoomCodeInput');
    if (codeInp) {
        codeInp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                joinPrivateRoom();
            }
        });
    }

    const btnQuick = document.getElementById('btnMpQuickMatch');
    const btnHost = document.getElementById('btnMpHostRoom');
    const btnJoin = document.getElementById('btnMpJoinRoom');
    if (btnQuick) btnQuick.addEventListener('click', startMatchmakingSearch);
    if (btnHost) btnHost.addEventListener('click', hostPrivateRoom);
    if (btnJoin) btnJoin.addEventListener('click', () => joinPrivateRoom());

    refreshDuelHubPendingStrip();
    renderOutgoingChallengeBanner();
    refreshDuelHubRoster();
    updateServerStatusBadge();
    if (_serverStatus === 'idle' || _serverStatus === 'offline') {
        ensurePresenceWs();
    }
}

/* ================= ACTIONS ================= */
export function requestMobileFullscreen() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (!detectMobileDevice()) return;

    try {
        const raw = localStorage.getItem('agy_settings');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.autoFullscreen === false) return;
        }
    } catch (_) {}

    const isFs = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement;
    if (!isFs) {
        const docEl = document.documentElement;
        const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
        if (typeof req === 'function') {
            req.call(docEl).catch(() => {});
        }
    }
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
        screen.orientation.lock('landscape').catch(() => {});
    }
}

export function enterGround(multiplayerConfig = null, arenaId = 'meadow') {
    if (_pendingOutgoingChallenge) cancelOutgoingChallenge(true);
    hideIncomingChallengeBanner();
    setOnlineSidebarVisible(false);
    requestMobileFullscreen();
    if (window._quitGameTimeout) {
        clearTimeout(window._quitGameTimeout);
        window._quitGameTimeout = null;
    }
    if (window.isGameInitializing) {
        console.warn('Simulation initialization already running, ignoring duplicate trigger.');
        return;
    }

    // If simulation is already initialized and active, seamlessly resume rather than rebuilding
    if (window.inGame && window.gameEngine && window.gameEngine.state === 'RUNNING') {
        closeModal();
        const dash = document.querySelector('.ui');
        if (dash) dash.style.display = 'none';
        const bg = document.getElementById('bg');
        if (bg) bg.style.display = 'none';
        const pm = document.getElementById('pauseMenu');
        if (pm) pm.style.display = 'none';
        window.gameState = 'PLAYING';
        if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
            window.playerHud.setVisible(true);
        }
        if (window.player && typeof window.player.lock === 'function') {
            window.player.lock();
        } else {
            try { Promise.resolve(document.body.requestPointerLock()).catch(() => {}); } catch (_) {}
        }
        if (window.audioManager) window.audioManager.unlock();
        if (multiplayerConfig && multiplayerConfig.enabled) {
            window.multiplayerConfig = multiplayerConfig;
            if (window.gameEngine && typeof window.gameEngine.connectMultiplayer === 'function') {
                window.gameEngine.connectMultiplayer(multiplayerConfig);
            }
        }
        return;
    }

    const choice = multiplayerConfig?.arenaId ?? arenaId;
    window.arenaId = validArena(choice) ? choice : 'meadow';
    window.multiplayerConfig = (multiplayerConfig && multiplayerConfig.enabled)
        ? multiplayerConfig
        : { enabled: false };
    closeModal();

    const modalRoot = $('#modalRoot');
    const modalBody = $('#modalBody');
    if (modalRoot) {
        modalRoot.classList.remove('open');
        modalRoot.setAttribute('aria-hidden', 'true');
        modalRoot.style.display = 'none';
        modalRoot.style.visibility = 'hidden';
        modalRoot.style.opacity = '0';
    }
    if (modalBody) modalBody.innerHTML = '';
    modalOpen = false;
    rebinding = null;

    const toasts = document.getElementById('toasts');
    if (toasts) toasts.innerHTML = '';

    if (window.ambientIntervals && window.ambientIntervals.length) {
        window.ambientIntervals.forEach(clearInterval);
        window.ambientIntervals = [];
    }

    window.gameState = 'PLAYING';
    document.body.style.background = 'transparent';

    const dash = document.querySelector('.ui');
    if (dash) dash.style.display = 'none';
    const bg = document.getElementById('bg');
    if (bg) bg.style.display = 'none';
    const qs = document.getElementById('quitScreen');
    if (qs) { qs.style.display = 'none'; qs.classList.remove('show'); }
    const pm = document.getElementById('pauseMenu');
    if (pm) pm.style.display = 'none';

    showGameLoadingScreen();
    if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
        window.playerHud.setVisible(false);
    }

    // Pointer lock prevents touch buttons from capturing their own pointers.
    const mode = state.settings.mobileControls;
    const touchControls = mode === 'on' || (mode !== 'off' && detectMobileDevice());
    if (!touchControls) {
        try {
            Promise.resolve(document.body.requestPointerLock()).catch(() => {});
        } catch (_) {}
    }
    if (window.audioManager) window.audioManager.unlock();

    window.inGame = true;
    announcePresence();
    if (window.initGame) window.initGame();
}
window.enterGround = enterGround;

function setAccent(name) {
    const c = ACCENTS[name];
    if (!c) return;
    state.accent = name;
    playerProfile.accent = name;
    root.style.setProperty('--accent', c);
    root.style.setProperty('--glow', hexToRgba(c, .5));
    root.style.setProperty('--accent-dim', hexToRgba(c, .14));
    document.querySelectorAll('.swatch').forEach(s => s.classList.toggle('active', s.dataset.swatch === name));
    const bladePrev = document.querySelector('.blade-prev');
    if (bladePrev) bladePrev.innerHTML = weaponPreview();
    saveCustomization();
    savePlayerProfile();
    applyCustomizationToActivePlayer();
    toast('Blade tint — ' + name);
}

function toggleEquip(name) {
    const i = state.loadout.indexOf(name);
    if (i >= 0) {
        if (name === 'AirBorne Dash' || name === 'Phase Step') {
            toast('Select the other mobility skill to switch', 'gold');
            return;
        }
        if (state.loadout.length <= 1) {
            toast('Loadout needs at least one ability', 'gold');
            return;
        }
        state.loadout.splice(i, 1);
    } else {
        // Mutual exclusion between primary mobility [E] skills
        if (name === 'AirBorne Dash') {
            const pIdx = state.loadout.indexOf('Phase Step');
            if (pIdx >= 0) state.loadout.splice(pIdx, 1);
        } else if (name === 'Phase Step') {
            const aIdx = state.loadout.indexOf('AirBorne Dash');
            if (aIdx >= 0) state.loadout.splice(aIdx, 1);
        }
        if (state.loadout.length >= 3) {
            toast('Loadout full — unequip an ability first', 'gold');
            return;
        }
        state.loadout.push(name);
    }
    if (name === 'AirBorne Dash' && state.loadout.includes('AirBorne Dash')) {
        syncSkillTreeSelection('airborne');
    } else if (name === 'Phase Step' && state.loadout.includes('Phase Step')) {
        syncSkillTreeSelection('teleport');
    }
    saveCustomization();
    applyCustomizationToActivePlayer();
    renderAbilities();
}

/* ================= KEYBOARD & INPUT SYSTEM ================= */
function normKey(e) {
    if (!e) return '';
    if (e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar') return 'SPACE';
    if (e.code && e.code.startsWith('Shift')) return 'SHIFT';
    if (e.code && e.code.startsWith('Control')) return 'CTRL';
    if (e.code && e.code.startsWith('Alt')) return 'ALT';
    if (KEYMAP[e.key]) return KEYMAP[e.key];
    if (e.key && e.key.length === 1) return e.key.toUpperCase();
    return (e.key || e.code || '').toUpperCase();
}

// Only storage writes are deferred during a drag. Gameplay always sees the
// current value, and changing tabs or leaving the page flushes the last edit.
let settingsTimer = null;
let undoSetting = null;
let capturedClick = null;

function settingsStatus(text) {
    const label = $('#settingsStatus');
    if (label && label.textContent !== text) label.textContent = text;
    const undo = $('[data-action="undo-setting"]');
    if (undo) undo.hidden = !undoSetting || !!rebinding;
}

function flushSettings(force = false) {
    if (settingsTimer === null && !force) return;
    clearTimeout(settingsTimer);
    settingsTimer = null;
    settingsStatus(saveSettings(state.settings) ? 'Saved' : 'Session only');
}

function paintKey(btn) {
    const action = btn.dataset.bind;
    const key = state.binds[action] || 'NONE';
    const label = key === 'NONE' ? 'Unbound' : key;
    btn.textContent = label;
    btn.title = label;
    btn.classList.toggle('empty', key === 'NONE');
    btn.setAttribute('aria-label', `${action}, ${label}`);
}

function syncSettingsDisplay() {
    const imported = window.lutEditor?.name === 'Imported';
    paintLooks(document.querySelector('.settings-main'), imported ? 'Imported' : state.settings.lutPreset, state.settings.lutEdits, state.settings.lutIntensity);
    const profile = document.querySelector('.settings-main .grade-file');
    profile.hidden = !imported;
    if (imported) profile.textContent = window.lutEditor.imported.name + ' · session only';
    for (const el of document.querySelectorAll('.settings-main [data-set]')) {
        const value = state.settings[el.dataset.set];
        if (el.type === 'checkbox') el.checked = value;
        else el.value = value;
        if (el.type === 'range') paintRange(el);
    }
    for (const btn of document.querySelectorAll('.settings-main [data-bind]')) paintKey(btn);
}

function selectSettingsTab(name) {
    cancelBind();
    flushSettings();
    const keys = Object.keys(settingTabs);
    const direction = keys.indexOf(name) < keys.indexOf(lastSettingsTab) ? '-1' : '1';
    $('.settings-main').style.setProperty('--direction', direction);
    lastSettingsTab = name;
    undoSetting = null;
    for (const tab of document.querySelectorAll('.settings-nav .tab')) {
        const active = tab.dataset.tab === name;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
    const reset = $('[data-action="reset-settings"]');
    reset.textContent = name === 'keys' ? 'Reset keys' : 'Reset ' + settingTabs[name][0].toLowerCase();
    settingsStatus(name === 'keys' ? 'Select a key to change it' : '');
}

function applySettingsPatch(patch) {
    Object.assign(state.settings, patch);
    if (lastSettingsTab === 'video') applyVideoSettings(patch);
    else if (lastSettingsTab === 'audio') applyAudioSettings(patch);
    else applyGameplaySettings(patch);
}

function onSettingInput(event) {
    const el = event.target;
    const key = el.dataset.set;
    if (activeModalKey !== 'settings' || !key) return;
    const slider = el.type === 'range';
    if (!slider && event.type !== 'change') return;
    const value = el.type === 'checkbox' ? el.checked
        : slider || key === 'anisotropy' ? Number(el.value) : el.value;
    if (value === state.settings[key] && key !== 'lutPreset') {
        if (event.type === 'change') flushSettings();
        return;
    }

    undoSetting = null;
    const patch = key === 'lutPreset' ? factoryLook(value, state.settings.lutEdits) : { [key]: value };
    if (key === 'quality') {
        // Presets update related controls together. Keep an explicit shadows-off
        // choice and the user's effects when setQuality rebuilds its passes.
        patch.anisotropy = { LOW: 1, MEDIUM: 4, HIGH: 8, ULTRA: 16 }[value];
        patch.antiAliasing = { LOW: 'OFF', MEDIUM: 'FXAA', HIGH: 'MSAA_2X', ULTRA: 'MSAA_4X' }[value];
        patch.shadowQuality = state.settings.shadowQuality === 'OFF' ? 'OFF' : value;
        patch.bloomEnabled = state.settings.bloomEnabled;
        patch.motionBlurEnabled = state.settings.motionBlurEnabled;
    }
    applySettingsPatch(patch);
    if (key === 'quality' || key === 'lutPreset') syncSettingsDisplay();
    if (key === 'lutIntensity') paintLooks(document.querySelector('.settings-main'),
        state.settings.lutPreset, state.settings.lutEdits, value);
    if (slider) {
        paintRange(el, true);
        window.audioManager?.playUiClick?.('slider', (value - +el.min) / (+el.max - +el.min));
        if (event.type === 'input') {
            settingsStatus('');
            clearTimeout(settingsTimer);
            settingsTimer = setTimeout(flushSettings, 120);
            return;
        }
    } else {
        const sound = el.type === 'checkbox' ? (value ? 'toggleOn' : 'toggleOff') : 'click';
        window.audioManager?.playUiClick?.(sound);
        if (key === 'swordSwingSound') window.audioManager?.playSwordSwoosh?.(1.6);
    }
    flushSettings(true);
}

function saveKeys(message) {
    const saved = saveBinds(state.binds);
    updateMainMenuSkillBadge();
    for (const btn of document.querySelectorAll('.settings-main [data-bind]')) paintKey(btn);
    settingsStatus(saved ? message : 'Session only');
}

function resetSettingsTab(undo) {
    cancelBind();
    if (undo && !undoSetting) return;
    const previous = undoSetting;
    undoSetting = null;
    if (lastSettingsTab === 'keys') {
        if (!undo) undoSetting = { ...state.binds };
        Object.assign(state.binds, undo ? previous : DEFAULT_BINDS);
        saveKeys(undo ? 'Restored' : 'Keys reset');
    } else {
        const defaults = getEffectiveDefaults();
        const patch = {};
        if (!undo) undoSetting = {};
        for (const el of document.querySelectorAll('.settings-main .pane:not([hidden]) [data-set]')) {
            const key = el.dataset.set;
            if (!undo) undoSetting[key] = state.settings[key];
            patch[key] = undo ? previous[key] : defaults[key];
        }
        if (lastSettingsTab === 'video') {
            if (!undo) undoSetting.lutEdits = state.settings.lutEdits;
            patch.lutEdits = undo ? previous.lutEdits : {};
        }
        applySettingsPatch(patch);
        syncSettingsDisplay();
        flushSettings(true);
    }
}

function applyBind(value) {
    if (!rebinding) return;
    const { action } = rebinding;
    const old = state.binds[action];
    cancelBind();
    if (!value || value === old.toUpperCase()) return;
    const conflict = value !== 'NONE' && Object.keys(state.binds).find(name => state.binds[name].toUpperCase() === value);
    undoSetting = { ...state.binds };
    // Swap instead of silently disabling the other action.
    if (conflict) state.binds[conflict] = old;
    state.binds[action] = value;
    saveKeys(conflict ? `${conflict} ${old === 'NONE' ? 'unbound' : '→ ' + old}` : 'Saved');
}

function cancelBind() {
    if (!rebinding) return;
    const { btn } = rebinding;
    rebinding = null;
    btn.classList.remove('listening');
    paintKey(btn);
    settingsStatus('Select a key to change it');
}

/* ================= EVENT LISTENERS SETUP ================= */
export function initMenu() {
    // Re-apply saved blade/UI accent color on reload
    if (state.accent && ACCENTS[state.accent]) {
        const c = ACCENTS[state.accent];
        root.style.setProperty('--accent', c);
        root.style.setProperty('--glow', hexToRgba(c, .5));
        root.style.setProperty('--accent-dim', hexToRgba(c, .14));
    }
    syncLoadoutWithMobilityId(getActiveMobilitySkillId());
    updateMainMenuSkillBadge();
    _setupEntryCurtain();
    initVisualDecorations();
    syncFooterProfileBadge();
    initPresenceClient();

    // Cybernetic Online Players Sidebar & Slider Drag Handle Listeners
    const btnCloseSidebar = document.getElementById('btnCloseSidebar');
    if (btnCloseSidebar) {
        btnCloseSidebar.addEventListener('click', () => closeOnlineSidebar());
    }

    const sidebarBackdrop = document.getElementById('sidebarBackdrop');
    if (sidebarBackdrop) {
        sidebarBackdrop.addEventListener('click', () => closeOnlineSidebar());
    }

    const sidebarBtnEditProfile = document.getElementById('sidebarBtnEditProfile');
    if (sidebarBtnEditProfile) {
        sidebarBtnEditProfile.addEventListener('click', () => {
            closeOnlineSidebar();
            openModal('profile');
        });
    }

    _initSidebarSliderDragging();

    // Persistent 5s roster refresh & live heartbeat sync (kept outside ambientIntervals so enterGround never kills presence)
    if (!window._presenceHeartbeatInterval) {
        window._presenceHeartbeatInterval = setInterval(() => {
            announcePresence();
            if (_isMainMenuActive()) {
                refreshOnlineSidebar();
            }
        }, 5000);
        if (typeof window._presenceHeartbeatInterval.unref === 'function') {
            window._presenceHeartbeatInterval.unref();
        }
    }
    refreshOnlineSidebar();


    // Initial settings dispatch
    applyVideoSettings(state.settings);
    applyGameplaySettings(state.settings);
    applyAudioSettings(state.settings);

    // Keep the painted selection in sync with pointer and keyboard focus.
    select(0);
    for (const item of getMenuItems()) {
        item.addEventListener('focus', () => select(+item.dataset.i));
        item.addEventListener('pointerenter', e => {
            if (e.pointerType !== 'mouse' || +item.dataset.i === curSel) return;
            // Leave Enter on the painted row when switching from arrow keys to mouse.
            if (document.activeElement?.matches('.menu-item')) document.activeElement.blur();
            select(+item.dataset.i);
        });
    }

    // Mousedown for keybinding remapping
    document.addEventListener('mousedown', e => {
        capturedClick = null;
        if (!rebinding) return;
        const button = e.target.closest('button');
        if (e.target.closest('.mback') || (button && button !== rebinding.btn)) {
            cancelBind();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        // A left click on the listening key must not arm it again on mouseup.
        if (e.button === 0) capturedClick = rebinding.btn;
        const mouseBtnNames = ['LMB', 'MMB', 'RMB', 'M4', 'M5'];
        applyBind(mouseBtnNames[e.button] || ('MOUSE' + (e.button + 1)));
    }, true);

    document.addEventListener('contextmenu', e => {
        if (e.target.closest?.('#pane-keys') || window.inGame || document.pointerLockElement) e.preventDefault();
    });
    document.addEventListener('keyup', e => {
        if (modalOpen) e.stopPropagation();
    });

    // Keyboard navigation
    document.addEventListener('keydown', e => {
        if (document.getElementById('entryCurtain') || (e.repeat && e.key === 'Enter')) return;
        if (modalOpen) e.stopPropagation();
        if (rebinding) {
            e.preventDefault();
            if (e.repeat || e.isComposing || e.key === 'Dead' || e.key === 'Unidentified') return;
            if (e.key === 'Escape') cancelBind();
            else if (e.key === 'Backspace' || e.key === 'Delete') applyBind('NONE');
            else applyBind(normKey(e));
            return;
        }
        if (modalOpen) {
            if (e.key === 'Escape') {
                e.preventDefault();
                if (e.repeat) return;
                if (activeModalKey === 'profile' && $('#profPhotoDrawer:not([hidden])')) $('#btnCancelPortrait').click();
                else dismissModal();
            } else if (e.key === 'Tab') {
                const items = [...document.querySelectorAll('#modalBox :is(button, input, select, a[href], [tabindex]):not(:disabled, [tabindex="-1"]), #challengeBanner.show button:enabled')]
                    .filter(el => el.getClientRects().length);
                const index = items.indexOf(document.activeElement);
                if (items.length && (index < 0 || (e.shiftKey ? index === 0 : index === items.length - 1))) {
                    e.preventDefault();
                    items[e.shiftKey ? items.length - 1 : 0].focus();
                }
            } else if (e.target.closest?.('.settings-nav')) {
                const tabs = [...document.querySelectorAll('.settings-nav .tab')];
                const index = tabs.indexOf(e.target);
                let next;
                if (['ArrowDown', 'ArrowRight'].includes(e.key)) next = (index + 1) % tabs.length;
                else if (['ArrowUp', 'ArrowLeft'].includes(e.key)) next = (index + tabs.length - 1) % tabs.length;
                else if (e.key === 'Home') next = 0;
                else if (e.key === 'End') next = tabs.length - 1;
                if (next !== undefined) {
                    e.preventDefault();
                    tabs[next].focus();
                    selectSettingsTab(tabs[next].dataset.tab);
                }
            }
            return;
        }
        if (window.inGame) {
            const pause = $('#pauseMenu');
            if (pause?.style.display === 'flex') {
                e.stopPropagation();
                const actions = [...pause.querySelectorAll('button')];
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    const current = actions.indexOf(document.activeElement);
                    const step = e.key === 'ArrowUp' ? -1 : 1;
                    const first = step > 0 ? 0 : actions.length - 1;
                    actions[current < 0 ? first : (current + step + actions.length) % actions.length]?.focus();
                } else if (e.key === 'Escape' && !e.repeat) {
                    e.preventDefault();
                    actions[0]?.click();
                }
            }
            return;
        }
        const qs = $('#quitScreen');
        if (qs && qs.classList.contains('show')) return;
        switch (e.key) {
            case 'ArrowDown': e.preventDefault(); moveSel(1); break;
            case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
            case 'Enter':
                // Let native buttons (settings, profile, etc.) handle their own Enter.
                if (e.target.closest?.('button, input, select, textarea, a[href]')) return;
                e.preventDefault();
                activateCurrent();
                break;
            case 'Escape':
                e.preventDefault();
                if (e.repeat) return;
                if (isOnlineSidebarOpen()) closeOnlineSidebar();
                else openModal('quit');
                break;
            default:
                if (/^[1-4]$/.test(e.key)) getMenuItems()[+e.key - 1]?.focus();
        }
    });

    // Delegated click actions
    document.addEventListener('click', e => {
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
            if (e.target.closest('.menu-item, [data-modal], [data-action], button, .tab')) {
                window.audioManager.playUiClick('click');
            }
        }

        const look = e.target.closest('.settings-main [data-look]');
        if (look) {
            const field = document.querySelector('.settings-main [data-set="lutPreset"]');
            field.value = look.dataset.look;
            field.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }
        const mi = e.target.closest('.menu-item');
        if (mi) select(+mi.dataset.i);

        const mb = e.target.closest('[data-modal]');
        if (mb) {
            const modal = mb.dataset.modal;
            openModal(modal);
            return;
        }

        const act = e.target.closest('[data-action]');
        const modalBody = $('#modalBody');
        const modalRoot = $('#modalRoot');

        if (act) {
            const a = act.dataset.action;
            if (a === 'close-modal') dismissModal();
            else if (a === 'quit') openModal('quit');
            else if (a === 'enter') activateCurrent();
            else if (a === 'confirm-quit') closeModal();
            else if (a === 'resume-game') {
                requestMobileFullscreen();
                const pm = $('#pauseMenu');
                if (pm) pm.style.display = 'none';
                window.gameState = 'PLAYING';
                if (window.playerHud && typeof window.playerHud.setVisible === 'function') window.playerHud.setVisible(true);
                if (window.mobileControls && typeof window.mobileControls.shouldEnable === 'function' && window.mobileControls.shouldEnable()) {
                    window.mobileControls.refreshActivationState();
                } else if (window.player && typeof window.player.lock === 'function') {
                    window.player.lock();
                } else {
                    try { Promise.resolve(document.body.requestPointerLock()).catch(() => {}); } catch (_) {}
                }
                if (window.audioManager) window.audioManager.unlock();
            }
            else if (a === 'pause-settings') {
                const pm = $('#pauseMenu');
                if (pm) pm.style.display = 'none';
                if (window.playerHud && typeof window.playerHud.setVisible === 'function') window.playerHud.setVisible(false);
                openModal('settings');
            }
            else if (a === 'quit-game') {
                if (window._quitGameTimeout) return;
                const pm = $('#pauseMenu');
                if (pm) pm.style.display = 'none';
                if (document.pointerLockElement) {
                    try { document.exitPointerLock(); } catch (err) {}
                }

                showGameLoadingScreen();
                updateGameLoadingProgress(null, 'Returning to menu');

                window._quitGameTimeout = setTimeout(() => {
                    window._quitGameTimeout = null;
                    if (window.terminateGame) window.terminateGame();
                    const ui = $('.ui');
                    if (ui) ui.style.display = 'flex';
                    const bg = $('#bg');
                    if (bg) bg.style.display = 'block';
                    if (modalRoot) {
                        modalRoot.style.display = '';
                        modalRoot.style.visibility = '';
                        modalRoot.style.opacity = '';
                        modalRoot.classList.remove('open');
                    }
                    window.gameState = 'MENU';
                    window.inGame = false;
                    window.isGameInitializing = false;
                    setOnlineSidebarVisible(true);
                    announcePresence();
                    hideGameLoadingScreen();
                    refreshOnlineSidebar();
                }, 80);
            }
            else if (a === 'enter-ground') openModal('training');
            else if (a === 'reset-settings' || a === 'undo-setting') {
                resetSettingsTab(a === 'undo-setting');
            }
            else if (a === 'open-lut-studio' && window.lutEditor && RELEASE_CONFIG.enableLutStudio) {
                closeModal();
                if (!window.lutEditor.visible) window.lutEditor.toggle();
            }
            return;
        }

        // Tab selection
        const tab = e.target.closest('.tab');
        if (tab && tab.dataset.tab && modalBody) {
            if (tab.closest('.settings-nav')) {
                tab.focus({ preventScroll: true });
                selectSettingsTab(tab.dataset.tab);
                return;
            }
            tab.parentElement.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            modalBody.querySelectorAll('.pane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== tab.dataset.tab));
            return;
        }

        const weapon = e.target.closest('[data-weapon]');
        if (weapon) {
            state.weapon = startingWeapon(weapon.dataset.weapon);
            saveCustomization();
            const pane = weapon.closest('[data-pane="blade"]');
            pane.innerHTML = tplWeapon();
            pane.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
            return;
        }
        // Color swatches
        const sw = e.target.closest('[data-swatch]');
        if (sw) { setAccent(sw.dataset.swatch); return; }

        // Equip loadout
        const eq = e.target.closest('[data-equip]');
        if (eq) { toggleEquip(eq.dataset.equip); return; }

        // Remap keybind
        const bind = e.target.closest('[data-bind]');
        if (bind) {
            if (e.detail > 0 && capturedClick === bind) {
                capturedClick = null;
                return;
            }
            if (rebinding) cancelBind();
            rebinding = { action: bind.dataset.bind, btn: bind };
            bind.classList.add('listening');
            bind.textContent = '…';
            bind.setAttribute('aria-label', 'Press a key or mouse button');
            settingsStatus('Press a key or mouse button · Esc cancels · Del clears');
            return;
        }

        const b = e.target.closest('button');
        if (b && !b.hasAttribute('data-arena')) b.blur();
    });

    const modalBodyEl = $('#modalBody');
    modalBodyEl?.addEventListener('input', onSettingInput);
    modalBodyEl?.addEventListener('change', onSettingInput);
    window.addEventListener('pagehide', () => flushSettings());
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            flushSettings();
            cancelBind();
        }
    });

    // Interactive element hover tick feedback
    document.addEventListener('mouseover', e => {
        if (e.target.closest('#entryCurtain')) return;
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiHover === 'function') {
            if (e.target.closest('.menu-item, [data-modal], [data-action], button, .tab')) {
                window.audioManager.playUiHover();
            }
        }
    });
}

// Both the engine and the checked game files must be ready before input.
export function bootMenuApp() {
    initMenu();
}

function _setupEntryCurtain() {
    const curtain = document.getElementById('entryCurtain');
    if (!curtain) return;
    if (window.hasEnteredWebsite) {
        curtain.remove();
        return;
    }
    const action = document.getElementById('entryAction');
    const hint = document.getElementById('entryCurtainHint');
    const sound = document.getElementById('entryDrop');
    hint.textContent = 'Tap to enter';
    curtain.classList.add('ready');
    action.disabled = false;
    action.onclick = event => {
        event.stopPropagation();
        if (window.hasEnteredWebsite) return;
        window.hasEnteredWebsite = true;
        curtain.classList.add('entering');
        action.setAttribute('aria-disabled', 'true');
        // Keep the dialog modal through the fade. Repeated taps and held
        // Enter must never select a menu item behind the black screen.
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        setTimeout(() => curtain.remove(), reduced ? 270 : 1890);
        requestMobileFullscreen();
        const settings = state.settings;
        const master = settings?.master ?? settings?.masterVolume ?? 80;
        const sfx = settings?.sfx ?? settings?.sfxVolume ?? 80;
        // Start both on the trusted gesture. The visual reveal has its own
        // clock so a muted, missing or blocked clip cannot trap the player.
        try {
            sound.volume = Math.max(0, Math.min(1, master * sfx / 10000));
            sound.play()?.catch(() => {});
        } catch (_) {}
        try {
            const audio = window.audioManager ??= new AudioManager();
            audio.unlock();
            applyAudioSettings(settings);
            setTimeout(() => {
                if (!window.inGame && window.audioManager === audio) audio.startAmbientBreeze();
            }, reduced ? 240 : 900);
        } catch (_) {}
    };
    action.focus({ preventScroll: true });
}

function _initSidebarSliderDragging() {
    const pullTab = document.getElementById('sidebarToggleBtn');
    const sidebar = document.getElementById('playerOnlineSidebar');
    const backdrop = document.getElementById('sidebarBackdrop');
    if (!pullTab || !sidebar) return;

    let isPointerDown = false;
    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastTime = 0;
    let velocityX = 0;
    let dragDistance = 0;
    let initialTranslateX = 0;
    let sidebarWidth = 360;

    function getWidth() {
        return sidebar.offsetWidth || Math.min(390, (typeof window !== 'undefined' ? window.innerWidth : 1000) * 0.88);
    }

    pullTab.addEventListener('pointerdown', (e) => {
        if (!_isMainMenuActive()) return;
        isPointerDown = true;
        isDragging = false;
        startX = e.clientX;
        startY = e.clientY;
        lastX = e.clientX;
        lastTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        velocityX = 0;
        dragDistance = 0;
        sidebarWidth = getWidth();
        initialTranslateX = isOnlineSidebarOpen() ? 0 : sidebarWidth;

        try {
            if (pullTab.setPointerCapture) pullTab.setPointerCapture(e.pointerId);
        } catch (_) {}
    });

    pullTab.addEventListener('pointermove', (e) => {
        if (!isPointerDown) return;

        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const dt = Math.max(1, now - lastTime);
        velocityX = (e.clientX - lastX) / dt;
        lastX = e.clientX;
        lastTime = now;

        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        dragDistance = Math.hypot(dx, dy);

        if (!isDragging && dragDistance > 6) {
            isDragging = true;
            pullTab.classList.add('dragging');
            sidebar.style.transition = 'none';
            if (backdrop) backdrop.style.transition = 'none';
        }

        if (isDragging) {
            let currentTranslateX = initialTranslateX + dx;
            currentTranslateX = Math.max(0, Math.min(sidebarWidth, currentTranslateX));
            sidebar.style.transform = 'translateX(' + currentTranslateX + 'px)';

            const progress = 1 - (currentTranslateX / (sidebarWidth || 1));
            if (backdrop) {
                backdrop.style.opacity = String(progress);
                backdrop.style.pointerEvents = progress > 0.05 ? 'auto' : 'none';
            }
        }
    });

    function finishDrag(e) {
        if (!isPointerDown) return;
        isPointerDown = false;

        try {
            if (pullTab.releasePointerCapture && pullTab.hasPointerCapture && pullTab.hasPointerCapture(e.pointerId)) {
                pullTab.releasePointerCapture(e.pointerId);
            }
        } catch (_) {}

        pullTab.classList.remove('dragging');
        sidebar.style.transition = '';
        sidebar.style.transform = '';
        if (backdrop) {
            backdrop.style.transition = '';
            backdrop.style.opacity = '';
            backdrop.style.pointerEvents = '';
        }

        if (!isDragging) {
            return;
        }

        isDragging = false;
        const finalDx = e.clientX - startX;
        const wasOpen = initialTranslateX === 0;

        if (wasOpen) {
            // Dragged to the right to close
            if (finalDx > sidebarWidth * 0.25 || velocityX > 0.3) {
                closeOnlineSidebar();
            } else {
                openOnlineSidebar();
            }
        } else {
            // Dragged to the left to open
            if (finalDx < -sidebarWidth * 0.25 || velocityX < -0.3) {
                openOnlineSidebar();
            } else {
                closeOnlineSidebar();
            }
        }
    }

    pullTab.addEventListener('pointerup', finishDrag);
    pullTab.addEventListener('pointercancel', finishDrag);

    pullTab.addEventListener('click', (e) => {
        if (dragDistance > 6) {
            e.preventDefault();
            e.stopPropagation();
            dragDistance = 0;
            return;
        }
        toggleOnlineSidebar();
    });

    // Touch swipe on open sidebar body to dismiss
    let bodyTouchStartX = 0;
    let bodyTouchStartY = 0;
    sidebar.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches[0]) {
            bodyTouchStartX = e.touches[0].clientX;
            bodyTouchStartY = e.touches[0].clientY;
        }
    }, { passive: true });

    sidebar.addEventListener('touchend', (e) => {
        if (e.changedTouches && e.changedTouches[0]) {
            const dx = e.changedTouches[0].clientX - bodyTouchStartX;
            const dy = e.changedTouches[0].clientY - bodyTouchStartY;
            if (dx > 45 && Math.abs(dy) < 70) {
                closeOnlineSidebar();
            }
        }
    }, { passive: true });
}
