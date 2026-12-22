import {
    DEFAULT_SETTINGS,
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
import { detectMobileDevice } from '../hud/MobileControls.js';
import {
    RELEASE_CONFIG,
    shouldUseMobilePerfProfile,
    getConfiguredServerWsUrl,
    getHealthCheckHttpUrl,
    isLocalDevHost
} from '../../engine/config/ReleaseConfig.js';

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

function sanitizeAvatarSrc(raw, fallback = '') {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    const trimmed = raw.trim();
    if (/^data:image\/(webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^data:image\/svg\+xml[;,]/i.test(trimmed)) {
        if (/<script|javascript:|foreignObject|\bon[a-z]+\s*=/i.test(trimmed)) return fallback;
        return trimmed.replace(/["`]/g, '%22');
    }
    return fallback;
}

const _savedCustom = loadSavedCustomization();

export const state = {
    time: 18 * 60 + 42,
    xp: 0,
    stats: { duels: 0, wins: 0, flawless: 0, streak: 0, bestStreak: 0 },
    challenge: { goal: 3, done: 0 },
    settings: loadSavedSettings(),
    binds: loadSavedBinds(),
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
    CALLSIGN_POOL,
    EMBLEM_PRESETS,
    getRankLabel,
    playerProfile,
    savePlayerProfile,
    syncFooterProfileBadge,
    stopProfileWebcam,
    setNewProfileSourceImage,
    refreshOnlineDuelistsPane,
    renderProfileModal,
    configureProfileStudioCallbacks
} from './ProfileStudio.js';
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
    controls: 'CONTROLS',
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

/* ================= LOADING SCREEN OVERLAY ================= */
export function showGameLoadingScreen() {
    if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
        window.playerHud.setVisible(false);
    }
    const glo = document.getElementById('gameLoadingOverlay');
    if (glo) {
        glo.style.display = 'flex';
        void glo.offsetWidth;
        glo.classList.add('active');
        glo.setAttribute('aria-hidden', 'false');
    }
    updateGameLoadingProgress(0, 'INITIALIZING SIMULATION...');
}

export function updateGameLoadingProgress(pct, statusText) {
    const fill = document.getElementById('gloBarFill');
    const txt = document.getElementById('gloStatus');
    const pctEl = document.getElementById('gloPct');
    if (fill) fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
    if (txt && statusText) txt.textContent = statusText;
    if (pctEl) pctEl.textContent = Math.round(pct) + '%';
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
    // Corner decorations
    document.querySelectorAll('.corners').forEach(el => {
        ['tl', 'tr', 'bl', 'br'].forEach(p => {
            const b = document.createElement('b');
            b.className = 'c ' + p;
            el.appendChild(b);
        });
    });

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
}

export function activateCurrent() {
    const items = getMenuItems();
    if (!items[curSel]) return;
    const modal = items[curSel].dataset.modal;
    if (modal === 'training') enterGround();
    else openModal(modal);
}

/* ================= MODALS & TEMPLATES ================= */
export function openModal(key) {
    if (key === 'training') {
        enterGround();
        return;
    }
    // Clean up any previously open modal before switching directly (e.g. Profile -> Settings or Duel -> Profile)
    if (modalOpen && activeModalKey) {
        stopProfileWebcam();
        disposeSkillTreeModal($('#modalBody'));
        if (rebinding) cancelBind();
        if (activeModalKey === 'settings' && key !== 'settings' && window.modalInitialSettings) {
            state.settings = JSON.parse(JSON.stringify(window.modalInitialSettings));
            applyVideoSettings(state.settings);
            applyGameplaySettings(state.settings);
            applyAudioSettings(state.settings);
        }
        if (activeModalKey === 'duel' && key !== 'duel') {
            _duelConnectGen++;
            if (_matchFoundTimeout) {
                clearTimeout(_matchFoundTimeout);
                _matchFoundTimeout = null;
            }
            if (_isSearchingMatch) {
                _isSearchingMatch = false;
                if (_searchTimer) {
                    clearInterval(_searchTimer);
                    _searchTimer = null;
                }
                if (_presenceWs && _presenceWs.readyState === 1) {
                    try { _presenceWs.send(JSON.stringify({ type: 'matchmaking_cancel' })); } catch (_) {}
                }
                if (_presenceChannel) {
                    try { _presenceChannel.postMessage({ type: 'p2p_queue_cancel', id: playerProfile.id }); } catch (_) {}
                }
            }
            if (_activeLobbyRoom && !_launchingFromLobbyRoom) {
                leaveLobbyRoom(false);
            }
            _activeHostRoomCode = null;
        }
    }
    activeModalKey = key;
    const modalRoot = $('#modalRoot');
    const modalTitle = $('#modalTitle');
    const modalBody = $('#modalBody');
    const modalBox = $('#modalBox');

    if (modalBox) {
        modalBox.classList.remove('narrow', 'profile-xl', 'profile-compact', 'duel-hub', 'skill-tree-xl');
    }
    if (modalRoot) {
        modalRoot.style.display = '';
        modalRoot.style.visibility = '';
        modalRoot.style.opacity = '';
    }
    if (modalTitle) modalTitle.textContent = (key === 'duel' && _activeLobbyRoom) ? 'DUEL ROOM' : (TITLES[key] || key);

    if (key === 'duel') {
        if (modalBox) modalBox.classList.add('duel-hub');
        if (modalBody) modalBody.innerHTML = '<div id="duelBox"></div>';
    } else if (key === 'controls') {
        if (modalBody) modalBody.innerHTML = tplControls();
    } else if (key === 'stats') {
        if (modalBody) modalBody.innerHTML = tplStats();
    } else if (key === 'settings') {
        window.modalInitialSettings = JSON.parse(JSON.stringify(state.settings));
        if (modalBody) modalBody.innerHTML = tplSettings();
    } else if (key === 'quit') {
        if (modalBox) modalBox.classList.add('narrow');
        if (modalBody) modalBody.innerHTML = tplQuit();
    } else if (key === 'skilltree' || key === 'practice') {
        activeModalKey = 'skilltree';
        if (modalBox) modalBox.classList.add('skill-tree-xl');
        if (modalBody) {
            renderSkillTreeModal(modalBody, {
                getKeybind: () => (state.binds && state.binds.Teleport) || 'E',
                onSyncLoadout: (skillId) => syncLoadoutWithMobilityId(skillId),
                onPlayClick: (kind) => {
                    if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                        window.audioManager.playUiClick(kind || 'click');
                    }
                },
                onSelectSkill: (res) => {
                    if (res && res.changed && res.node) {
                        toast(`Skill Tree [E] — ${res.node.name} equipped`, res.activeMobilitySkill === 'airborne' ? 'gold' : undefined);
                    }
                }
            });
        }
    } else if (key === 'customize') {
        if (modalBody) modalBody.innerHTML = tplCustomize();
    } else if (key === 'profile') {
        renderProfileModal('profile');
    }

    if (modalRoot) {
        modalRoot.classList.add('open');
        modalRoot.setAttribute('aria-hidden', 'false');
    }
    modalOpen = true;
    if (key === 'duel') {
        if (_activeLobbyRoom) {
            renderDuelLobbyRoomUI(_activeLobbyRoom);
        } else {
            runDuel();
        }
    }
}

export function closeModal(saveOnClose = false) {
    stopProfileWebcam();
    disposeSkillTreeModal($('#modalBody'));
    const modalBox = $('#modalBox');
    if (modalBox) modalBox.classList.remove('profile-xl', 'profile-compact', 'duel-hub', 'skill-tree-xl');
    const wasInGameSettings = (activeModalKey === 'settings' && window.inGame);
    if (activeModalKey === 'duel') {
        _duelConnectGen++;
        if (_matchFoundTimeout) {
            clearTimeout(_matchFoundTimeout);
            _matchFoundTimeout = null;
        }
        if (_isSearchingMatch) {
            _isSearchingMatch = false;
            if (_searchTimer) {
                clearInterval(_searchTimer);
                _searchTimer = null;
            }
            if (_presenceWs && _presenceWs.readyState === 1) {
                try { _presenceWs.send(JSON.stringify({ type: 'matchmaking_cancel' })); } catch (_) {}
            }
            if (_presenceChannel) {
                try { _presenceChannel.postMessage({ type: 'p2p_queue_cancel', id: playerProfile.id }); } catch (_) {}
            }
        }
        if (_activeLobbyRoom && !_launchingFromLobbyRoom) {
            leaveLobbyRoom(false);
        }
        _activeHostRoomCode = null;
    }
    if (activeModalKey === 'settings') {
        if (saveOnClose) {
            saveSettings(state.settings);
        } else if (window.modalInitialSettings) {
            state.settings = JSON.parse(JSON.stringify(window.modalInitialSettings));
            applyVideoSettings(state.settings);
            applyGameplaySettings(state.settings);
            applyAudioSettings(state.settings);
        }
    }
    activeModalKey = null;
    if (rebinding) cancelBind();

    const modalRoot = $('#modalRoot');
    if (modalRoot) {
        modalRoot.classList.remove('open');
        modalRoot.setAttribute('aria-hidden', 'true');
    }
    modalOpen = false;
    rebinding = null;
    if (wasInGameSettings) {
        const pm = document.getElementById('pauseMenu');
        if (pm && window.inGame) pm.style.display = 'flex';
    }
    if (_pendingOutgoingChallenge && !window.inGame) {
        renderOutgoingChallengeBanner();
    }
}

window.openModal = openModal;
window.closeModal = closeModal;
window.setOnlineSidebarVisible = setOnlineSidebarVisible;

function tplControls() {
    return `<p class="modal-note">Click any binding, then press a key or mouse button to remap. Backspace/Delete unbinds. ESC cancels.</p>
    <div class="bind-grid">${Object.entries(state.binds).map(([a, k]) => {
        const safeAct = escapeHtml(a);
        const safeKey = escapeHtml(k || 'NONE');
        return `<div class="bind-row"><span>${safeAct}</span><button class="bind" data-bind="${safeAct}">${safeKey}</button></div>`;
    }).join('')}
    </div>
    <div class="modal-actions"><button class="btn ghost" data-action="reset-binds">RESET DEFAULTS</button></div>`;
}

function tplStats() {
    const ps = (playerProfile && playerProfile.stats) ? playerProfile.stats : state.stats;
    const duels = ps.duels || 0;
    const wins = ps.wins || 0;
    const streak = ps.streak || 0;
    const bestStreak = ps.bestStreak || 0;
    const flawless = ps.flawless || 0;
    const wr = duels ? Math.round((wins / duels) * 100) : 0;
    return `<div class="stat-grid">
        <div class="stat"><b>${duels}</b><span>DUELS PLAYED</span></div>
        <div class="stat"><b>${wins}</b><span>VICTORIES</span></div>
        <div class="stat"><b>${wr}%</b><span>WIN RATE</span></div>
        <div class="stat"><b>${streak}</b><span>CURRENT STREAK</span></div>
        <div class="stat"><b>${bestStreak}</b><span>BEST STREAK</span></div>
        <div class="stat"><b>${flawless}</b><span>FLAWLESS WINS</span></div>
    </div>
    <p class="modal-note" style="margin:18px 0 0">TIME IN FIELD — <span class="mono" style="color:#fff">${fmtSession()}</span> this session. Combat record saved to operator profile.</p>`;
}

function slider(label, key, min = 0, max = 100, unit = '', step = null) {
    const v = state.settings[key] !== undefined ? state.settings[key] : min;
    const pct = Math.max(0, Math.min(100, Math.round(((v - min) / (max - min)) * 100)));
    const stepAttr = step != null ? `step="${step}"` : '';
    const displayVal = (step != null && String(step).includes('.')) ? Number(v).toFixed(2) : v;
    return `<div class="ctl"><span class="ctl-l">${label}</span><div class="ctl-r">
        <input type="range" min="${min}" max="${max}" ${stepAttr} value="${v}" data-set="${key}" data-unit="${unit}" style="--v:${pct}%">
        <output>${displayVal}${unit}</output></div></div>`;
}

function toggle(label, key) {
    const v = !!state.settings[key];
    return `<div class="ctl"><span class="ctl-l">${label}</span>
        <label class="switch"><input type="checkbox" data-set="${key}" ${v ? 'checked' : ''}><span class="sw"></span></label></div>`;
}

function tplSettings(activeTab = 'audio') {
    return `<div class="tabs">
        <button class="tab ${activeTab === 'audio' ? 'active' : ''}" data-tab="audio">AUDIO</button>
        <button class="tab ${activeTab === 'video' ? 'active' : ''}" data-tab="video">VIDEO</button>
        <button class="tab ${activeTab === 'game' ? 'active' : ''}" data-tab="game">GAMEPLAY</button>
    </div>
    <div class="pane ${activeTab === 'audio' ? '' : 'hidden'}" data-pane="audio">
        ${slider('MASTER VOLUME', 'master')}
        ${slider('MUSIC / AMBIENCE', 'music')}
        ${slider('SFX', 'sfx')}
        <div class="ctl"><span class="ctl-l">SWORD SWING SOUND</span>
            <select data-set="swordSwingSound">
                <option value="original" ${(state.settings.swordSwingSound || 'original') === 'original' ? 'selected' : ''}>ORIGINAL (AERODYNAMIC SWOOSH)</option>
                <option value="tonal" ${state.settings.swordSwingSound === 'tonal' ? 'selected' : ''}>TONAL (SINGING STEEL KATANA)</option>
                <option value="crisp" ${state.settings.swordSwingSound === 'crisp' ? 'selected' : ''}>CRISP (HIGH-PITCH ANIME SLICE)</option>
            </select>
        </div>
    </div>
    <div class="pane ${activeTab === 'video' ? '' : 'hidden'}" data-pane="video">
        <div class="ctl"><span class="ctl-l">QUALITY PRESET</span>
            <select data-set="quality">${['LOW', 'MEDIUM', 'HIGH', 'ULTRA'].map(q => `<option value="${q}" ${state.settings.quality === q ? 'selected' : ''}>${q}</option>`).join('')}</select>
        </div>
        <div class="ctl"><span class="ctl-l">SCREEN RESOLUTION</span>
            <select data-set="resolution">
                ${[
                    { val: 'NATIVE', label: 'NATIVE (DISPLAY AUTO)' },
                    { val: '1920x1080', label: '1920 × 1080 (1080p)' },
                    { val: '1600x900', label: '1600 × 900 (900p)' },
                    { val: '1280x720', label: '1280 × 720 (720p)' },
                    { val: '960x540', label: '960 × 540 (540p)' }
                ].map(r => `<option value="${r.val}" ${state.settings.resolution === r.val ? 'selected' : ''}>${r.label}</option>`).join('')}
            </select>
        </div>
        <div class="ctl"><span class="ctl-l">ANISOTROPIC FILTERING</span>
            <select data-set="anisotropy">
                ${[
                    { val: 1, label: 'OFF (1x)' },
                    { val: 2, label: '2x' },
                    { val: 4, label: '4x' },
                    { val: 8, label: '8x (RECOMMENDED)' },
                    { val: 16, label: '16x (MAX SHARPNESS)' }
                ].map(a => `<option value="${a.val}" ${Number(state.settings.anisotropy ?? 2) === a.val ? 'selected' : ''}>${a.label}</option>`).join('')}
            </select>
        </div>
        <div class="ctl"><span class="ctl-l">ANTI-ALIASING</span>
            <select data-set="antiAliasing">
                ${[
                    { val: 'OFF', label: 'OFF (MAX FPS)' },
                    { val: 'FXAA', label: 'FXAA (FAST POST-FX)' },
                    { val: 'MSAA_2X', label: 'MSAA 2x (RECOMMENDED)' },
                    { val: 'MSAA_4X', label: 'MSAA 4x (HIGHEST QUALITY)' }
                ].map(a => `<option value="${a.val}" ${(state.settings.antiAliasing || 'FXAA') === a.val ? 'selected' : ''}>${a.label}</option>`).join('')}
            </select>
        </div>
        <div class="ctl"><span class="ctl-l">SHADOWS + HIGHLIGHTS</span>
            <select data-set="shadowQuality">
                ${[
                    { val: 'OFF', label: 'OFF (MAX FPS)' },
                    { val: 'LOW', label: 'LOW (512px)' },
                    { val: 'MEDIUM', label: 'MEDIUM (1024px)' },
                    { val: 'HIGH', label: 'HIGH (2048px · RECOMMENDED)' },
                    { val: 'ULTRA', label: 'ULTRA (4096px · SHARPEST)' }
                ].map(s => `<option value="${s.val}" ${(state.settings.shadowQuality || 'OFF') === s.val ? 'selected' : ''}>${s.label}</option>`).join('')}
            </select>
        </div>
        ${slider('FIELD OF VIEW (FOV)', 'fov', 60, 120, '°')}
        ${slider('ANAMORPHIC DESQUEEZE', 'anamorphic', 0.80, 2.00, 'x', 0.01)}
        ${slider('BRIGHTNESS', 'brightness', 50, 150, '%')}
        <div class="adv-card" id="advVideoCard">
            <div class="adv-header" data-action="toggle-adv-video">
                <div class="adv-header-left">
                    <span class="adv-title">ADVANCED SETTINGS</span>
                    <span class="adv-badge">POST-FX</span>
                </div>
                <span class="adv-arrow">▶</span>
            </div>
            <div class="adv-content">
                <div class="adv-subgroup">
                    <div class="adv-subtitle">BLOOM EFFECT</div>
                    ${toggle('ENABLE BLOOM', 'bloomEnabled')}
                    ${slider('BLOOM INTENSITY', 'bloomStrength', 0, 100, '%')}
                </div>
                <div class="adv-subgroup" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line-soft)">
                    <div class="adv-subtitle">MOTION BLUR</div>
                    ${toggle('ENABLE MOTION BLUR', 'motionBlurEnabled')}
                    ${slider('BLUR INTENSITY', 'motionBlurStrength', 0, 100, '%')}
                </div>
                <div class="adv-subgroup" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--line-soft)">
                    <div class="adv-subtitle">SPRINT SPEED LINES</div>
                    ${toggle('ENABLE SPRINT SPEED LINES & BLUR', 'sprintSpeedLines')}
                </div>
            </div>
        </div>
        <div class="adv-card" id="lutStudioCard">
            <div class="adv-header" data-action="toggle-lut-card">
                <div class="adv-header-left">
                    <span class="adv-title">LUT COLOR GRADING STUDIO</span>
                    <span class="adv-badge" style="color:var(--gold);border-color:var(--gold)">3D LUT</span>
                </div>
                <span class="adv-arrow">▶</span>
            </div>
            <div class="adv-content">
                <div class="ctl"><span class="ctl-l">COLOR PROFILE PRESET</span>
                    <select data-set="lutPreset">
                        ${[
                            { val: 'Standard', label: 'STANDARD (WARM CINEMATIC BALANCED)' },
                            { val: 'Cinematic', label: 'CINEMATIC (DEEP CONTRAST & SHADOWS)' },
                            { val: 'Neutral', label: 'NEUTRAL (RAW / IDENTITY - NO GRADING)' }
                        ].map(p => `<option value="${p.val}" ${(state.settings.lutPreset || 'Standard') === p.val ? 'selected' : ''}>${p.label}</option>`).join('')}
                    </select>
                </div>
                ${slider('LUT BLEND INTENSITY', 'lutIntensity', 0, 100, '%')}
                <div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--line-soft)">
                    <button class="btn ghost small" data-action="open-lut-studio" style="width:100%;letter-spacing:.14em;display:flex;align-items:center;justify-content:center;gap:8px;padding:8px 12px;">
                        <svg viewBox="0 0 24 24" style="width:14px;height:14px;fill:currentColor;"><path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>
                        LAUNCH LIVE 3D LUT STUDIO (F9)
                    </button>
                    <p style="font-size:10.5px;color:var(--dim);margin:6px 0 0;text-align:center;letter-spacing:.05em;">Interactive tone curves, whites/shadows zones, .cube import & export</p>
                </div>
            </div>
        </div>
    </div>
    <div class="pane ${activeTab === 'game' ? '' : 'hidden'}" data-pane="game">
        <div class="adv-card open" style="margin-bottom:12px;">
            <div class="adv-header" style="cursor:default;">
                <div class="adv-header-left">
                    <span class="adv-title">SWORD & COMBAT MECHANICS</span>
                </div>
            </div>
            <div class="adv-content" style="display:block;">
                <div class="ctl"><span class="ctl-l">STRIKE INPUT</span>
                    <select data-set="strikeInput">
                        <option value="freestyle" ${state.settings.strikeInput === 'freestyle' ? 'selected' : ''}>FREESTYLE (HOLD TO DRAG & SLASH)</option>
                        <option value="tap" ${(state.settings.strikeInput || 'tap') === 'tap' ? 'selected' : ''}>TAP (PROCEDURAL FULL-BODY COMBAT)</option>
                    </select>
                </div>
                ${slider('SWORD SWAY SENSITIVITY', 'swordSensitivity', 10, 200, '%')}
                <p style="font-size:10.5px;color:var(--dim);margin:6px 0 0;letter-spacing:.05em;">Freestyle holds LMB for 360° blade drag in 1P; Tap fires sway-steered full-body katana combos in both 1P and 3P (Press P in-game to tune)</p>
            </div>
        </div>
        <div class="adv-card open" style="margin-bottom:12px;">
            <div class="adv-header" style="cursor:default;">
                <div class="adv-header-left">
                    <span class="adv-title">CAMERA & AIM CONTROLS</span>
                </div>
            </div>
            <div class="adv-content" style="display:block;">
                ${slider('LOOK SENSITIVITY', 'lookSensitivity', 10, 200, '%')}
            </div>
        </div>
        <div class="adv-card open" style="margin-bottom:12px;">
            <div class="adv-header" style="cursor:default;">
                <div class="adv-header-left">
                    <span class="adv-title">MOVEMENT DYNAMICS</span>
                </div>
            </div>
            <div class="adv-content" style="display:block;">
                ${slider('BOBBING INTENSITY (HEAD & WEAPON)', 'headBobbing', 0, 100, '%')}
                <p style="font-size:10.5px;color:var(--dim);margin:6px 0 0;letter-spacing:.05em;">Controls camera and weapon movement motion (0% = no bobbing, 100% = max intensity)</p>
            </div>
        </div>
        <div class="adv-card open">
            <div class="adv-header" style="cursor:default;">
                <div class="adv-header-left">
                    <span class="adv-title">MOBILE &amp; TOUCH HUD</span>
                    <span class="adv-badge" style="color:#ffd23f;border-color:#ffd23f">DUAL-THUMB</span>
                </div>
            </div>
            <div class="adv-content" style="display:block;">
                <div class="ctl"><span class="ctl-l">MOBILE TOUCH CONTROLS</span>
                    <select data-set="mobileControls">
                        <option value="auto" ${(state.settings.mobileControls || 'auto') === 'auto' ? 'selected' : ''}>AUTO (DETECT MOBILE / TABLET)</option>
                        <option value="on" ${state.settings.mobileControls === 'on' ? 'selected' : ''}>ALWAYS ON (MOBILE + PC PREVIEW)</option>
                        <option value="off" ${state.settings.mobileControls === 'off' ? 'selected' : ''}>OFF (MOUSE &amp; KEYBOARD ONLY)</option>
                    </select>
                </div>
                <div class="ctl" style="margin-top:6px;"><span class="ctl-l">MOBILE AUTO FULLSCREEN</span>
                    <div class="ctl-r">
                        <label class="switch">
                            <input type="checkbox" data-set="autoFullscreen" ${state.settings.autoFullscreen !== false ? 'checked' : ''}>
                            <span class="sw"></span>
                        </label>
                    </div>
                </div>
                <p style="font-size:10.5px;color:var(--dim);margin:6px 0 0;letter-spacing:.05em;">Auto-enters full screen and landscape mode on mobile tap; includes virtual analog stick &amp; touch look pad</p>
            </div>
        </div>
    </div>
    <div class="modal-actions between">
        <button class="btn ghost" data-action="reset-settings">RESET DEFAULTS</button>
        <div style="display:flex;gap:10px;">
            <button class="btn ghost" data-action="revert-settings">REVERT</button>
            <button class="btn" data-action="apply-settings">APPLY</button>
        </div>
    </div>`;
}

function tplQuit() {
    return `<p class="dim" style="letter-spacing:.05em;font-size:14.5px">Leaving now ends this session. Duel results already earned still count toward today's challenge.</p>
    <div class="modal-actions center">
        <button class="btn ghost" data-action="close-modal">STAY</button>
        <button class="btn" data-action="confirm-quit">QUIT</button>
    </div>`;
}

function getKatanaSvg() {
    return `<svg viewBox="0 0 240 44"><defs><linearGradient id="bl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${ACCENTS[state.accent]}" stop-opacity=".18"/><stop offset="1" stop-color="${ACCENTS[state.accent]}"/></linearGradient></defs>
    <path d="M10 33 190 15q26-3 42-11-14 13-40 18L16 38q-5 1-6-5z" fill="url(#bl)"/>
    <rect x="0" y="33" width="27" height="8" rx="2" fill="#14151a" stroke="rgba(255,255,255,.3)"/>
    <path d="M5 35h17M5 38h17" stroke="rgba(255,255,255,.25)"/></svg>`;
}

function tplCustomize() {
    return `<div class="tabs">
        <button class="tab active" data-tab="blade">BLADE</button>
        <button class="tab" data-tab="abil">ABILITIES</button>
    </div>
    <div class="pane" data-pane="blade">
        <div class="blade-prev">${getKatanaSvg()}</div>
        <div class="ctl"><span class="ctl-l">BLADE TINT</span>
            <div class="swatches">${Object.entries(ACCENTS).map(([n, c]) =>
                `<button class="swatch ${state.accent === n ? 'active' : ''}" data-swatch="${n}" style="--c:${c}" title="${n}" aria-label="${n}"></button>`).join('')}
            </div>
        </div>
        <p class="modal-note" style="margin-top:14px">Tint applies to the blade glow and all interface accents.</p>
    </div>
    <div class="pane hidden" data-pane="abil" id="abilPane">${abilitiesHtml()}</div>`;
}

function abilitiesHtml() {
    return ABILITIES.map(a => {
        const eq = state.loadout.includes(a.n);
        const safeName = escapeHtml(a.n);
        const safeTag = escapeHtml(a.t);
        const safeDesc = escapeHtml(a.d);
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
let _presenceReadyQueue = [];
let _presenceChannel = null;
let _serverStatus = 'idle'; // 'idle' | 'waking' | 'online' | 'p2p'
let _prewarmStarted = false;
const _onlinePeers = new Map(); // id -> { id, name, tag, title, accent, avatar, roomCode, status, lastSeen }

function getPresenceWsUrl() {
    const configured = getConfiguredServerWsUrl();
    if (configured) return configured;
    const isStaticHost = typeof window !== 'undefined' && /github\.io|netlify\.app|vercel\.app|pages\.dev/i.test(window.location.hostname);
    if (isStaticHost) return '';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.hostname || 'localhost';
    const port = window.location.port || '';
    if (window.location.protocol === 'https:' && !port) {
        return `${proto}//${host}`;
    }
    if (port && port !== '5500' && port !== '3000' && port !== '5173') {
        return `${proto}//${host}:${port}`;
    }
    return `${proto}//${host}:8080`;
}

function updateServerStatusBadge() {
    const el = document.getElementById('mpServerStatusBadge');
    if (!el) return;
    el.classList.remove('online', 'waking', 'p2p');
    if (_serverStatus === 'online') {
        el.textContent = '● SERVER ONLINE';
        el.classList.add('online');
        el.style.color = '';
    } else if (_serverStatus === 'waking') {
        el.textContent = '◌ WAKING SERVER · P2P READY';
        el.classList.add('waking');
        el.style.color = '';
    } else {
        el.textContent = '● P2P DIRECT READY';
        el.classList.add('p2p');
        el.style.color = '';
    }
}

function prewarmRenderServer() {
    if (_prewarmStarted || typeof fetch !== 'function') return;
    const wsUrl = getConfiguredServerWsUrl();
    const healthUrl = getHealthCheckHttpUrl(wsUrl);
    if (!healthUrl) {
        _serverStatus = getPresenceWsUrl() ? 'idle' : 'p2p';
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
                _serverStatus = 'p2p';
                updateServerStatusBadge();
            }
        })
        .catch(() => {
            _serverStatus = 'p2p';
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
    if (_presenceChannel) {
        try { _presenceChannel.postMessage(payload); } catch (_) {}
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
    if (_presenceChannel) {
        try { _presenceChannel.postMessage(payload); } catch (_) {}
    }
}

if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => announceOffline());
    window.addEventListener('pagehide', () => announceOffline());
}

function initPresenceClient() {
    // 1. Cross-Tab / Local BroadcastChannel Presence (works even when server.js is stopped!)
    if (typeof BroadcastChannel !== 'undefined' && !_presenceChannel) {
        try {
            _presenceChannel = new BroadcastChannel('agy_lobby_presence');
            _presenceChannel.onmessage = (ev) => {
                const msg = ev.data;
                if (!msg || !msg.type) return;
                if (msg.type === 'presence_announce' && msg.id && msg.id !== playerProfile.id) {
                    _onlinePeers.set(msg.id, { ...msg, source: 'broadcast', lastSeen: Date.now() });
                    refreshOnlineDuelistsPane();
                    refreshDuelHubRoster();
                    refreshOnlineSidebar();
                } else if (msg.type === 'presence_offline' && msg.id) {
                    const gonePeer = _onlinePeers.get(msg.id);
                    _onlinePeers.delete(msg.id);
                    if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.targetId === msg.id) {
                        onOutgoingChallengeDeclined({
                            challengeId: _pendingOutgoingChallenge.challengeId,
                            targetName: gonePeer?.name || _pendingOutgoingChallenge.targetName,
                            reason: 'offline'
                        });
                    }
                    if (_pendingIncomingChallenge && _pendingIncomingChallenge.fromId === msg.id) {
                        onIncomingChallengeCancelled({
                            challengeId: _pendingIncomingChallenge.challengeId,
                            fromName: gonePeer?.name || _pendingIncomingChallenge.fromName,
                            reason: 'cancelled'
                        });
                    }
                    if (_activeLobbyRoom && _activeLobbyRoom.mode === 'p2p' &&
                        Array.isArray(_activeLobbyRoom.players) &&
                        _activeLobbyRoom.players.some(p => p.id === msg.id)) {
                        onP2PRoomOpponentLeft({
                            playerId: msg.id,
                            playerName: gonePeer?.name || 'Opponent'
                        });
                    }
                    refreshOnlineDuelistsPane();
                    refreshDuelHubRoster();
                    refreshOnlineSidebar();
                } else if (msg.type === 'presence_ping') {
                    announcePresence();
                } else if (msg.type === 'duel_challenge' && msg.targetId === playerProfile.id) {
                    showIncomingChallengeBanner(msg, 'broadcast');
                } else if (msg.type === 'duel_challenge_cancel' && msg.targetId === playerProfile.id) {
                    onIncomingChallengeCancelled(msg);
                } else if (msg.type === 'duel_challenge_decline' && msg.targetId === playerProfile.id) {
                    onOutgoingChallengeDeclined(msg);
                } else if (msg.type === 'duel_challenge_accept' && msg.targetId === playerProfile.id) {
                    onP2PChallengeAcceptedByTarget(msg);
                } else if (msg.type === 'p2p_lobby_room_state' && msg.targetId === playerProfile.id) {
                    onLobbyRoomState({ ...msg.roomState, mode: 'p2p', p2pHost: false });
                } else if (msg.type === 'p2p_room_ready_toggle' && _activeLobbyRoom && _activeLobbyRoom.mode === 'p2p' && _activeLobbyRoom.p2pHost && msg.roomCode === _activeLobbyRoom.roomCode) {
                    onP2PHostReadyToggle(msg.playerId, Boolean(msg.ready), msg.playerName);
                } else if (msg.type === 'p2p_room_leave' && _activeLobbyRoom && _activeLobbyRoom.mode === 'p2p' && msg.roomCode === _activeLobbyRoom.roomCode) {
                    onP2PRoomOpponentLeft(msg);
                } else if (msg.type === 'p2p_room_launch_match' && msg.targetId === playerProfile.id) {
                    onRoomLaunchMatch(msg);
                } else if (msg.type === 'p2p_queue_request' && msg.id !== playerProfile.id && _isSearchingMatch) {
                    onP2PQueuePairing(msg);
                } else if (msg.type === 'p2p_queue_matched' && msg.targetId === playerProfile.id && _isSearchingMatch) {
                    onMatchmakingMatched(msg);
                }
            };
            _presenceChannel.postMessage({ type: 'presence_ping' });
        } catch (_) {}
    }

    // 2. WebSocket Presence to server.js (pre-warms Render backend when configured)
    prewarmRenderServer();
    ensurePresenceWs();
    announcePresence();
}

function ensurePresenceWs(onReady) {
    if (_presenceWs && _presenceWs.readyState === 1) {
        _serverStatus = 'online';
        updateServerStatusBadge();
        if (onReady) onReady(_presenceWs);
        return;
    }
    const wsUrl = getPresenceWsUrl();
    if (!wsUrl) {
        _serverStatus = 'p2p';
        updateServerStatusBadge();
        if (onReady) onReady(null);
        return;
    }
    if (onReady) _presenceReadyQueue.push(onReady);
    if (_connectingPresenceWs && _connectingPresenceWs.readyState === 0) {
        return;
    }
    const flushQueue = (sock) => {
        const q = _presenceReadyQueue.splice(0, _presenceReadyQueue.length);
        for (let i = 0; i < q.length; i++) {
            try { q[i](sock); } catch (_) {}
        }
    };
    try {
        const ws = new WebSocket(wsUrl);
        _connectingPresenceWs = ws;
        const connectTimeout = setTimeout(() => {
            if (_connectingPresenceWs === ws && ws.readyState !== 1) {
                _connectingPresenceWs = null;
                try { ws.close(); } catch (_) {}
                if (_serverStatus !== 'online') {
                    _serverStatus = getConfiguredServerWsUrl() ? 'waking' : 'p2p';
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
            _serverStatus = 'online';
            updateServerStatusBadge();
            announcePresence();
            flushQueue(ws);
        };
        ws.onmessage = (ev) => {
            if (_presenceWs !== ws) return;
            try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'online_roster' && Array.isArray(msg.players)) {
                    const serverIds = new Set();
                    for (const p of msg.players) {
                        const peerOpId = p.operatorId || p.id;
                        if (p.id && peerOpId !== playerProfile.id) {
                            serverIds.add(p.id);
                            _onlinePeers.set(p.id, { ...p, source: 'ws', lastSeen: Date.now() });
                        }
                    }
                    // Authoritative purge: immediately remove any WS peers no longer present in server roster
                    for (const [id, peer] of _onlinePeers.entries()) {
                        if (peer.source === 'ws' && !serverIds.has(id)) {
                            _onlinePeers.delete(id);
                        }
                    }
                    refreshOnlineDuelistsPane();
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
                    clearOutgoingChallengeState();
                    hideIncomingChallengeBanner();
                    toast(msg.message || 'Challenge could not be completed', 'gold');
                } else if (msg.type === 'lobby_room_state') {
                    onLobbyRoomState({ ...msg, mode: 'ws', p2pHost: false });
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
                } else if (msg.type === 'matchmaking_matched') {
                    if (_isSearchingMatch && modalOpen && activeModalKey === 'duel') {
                        onMatchmakingMatched(msg);
                    }
                } else if (msg.type === 'matchmaking_cancelled') {
                    onMatchmakingCancelled();
                } else if (msg.type === 'opponent_joined' && _activeHostRoomCode) {
                    onMatchmakingMatched({
                        roomCode: _activeHostRoomCode,
                        yourSlot: 0,
                        opponentSlot: 1,
                        sameNetwork: Boolean(msg.sameNetwork),
                        isPrivateRoom: true,
                        opponent: {
                            id: msg.opponentId,
                            name: msg.name,
                            tag: msg.tag,
                            title: msg.title,
                            accent: msg.accent,
                            avatar: msg.avatar
                        }
                    });
                } else if (msg.type === 'room_joined' && msg.opponentId) {
                    onMatchmakingMatched({
                        roomCode: msg.roomCode,
                        yourSlot: msg.slot ?? 1,
                        opponentSlot: msg.opponentSlot ?? 0,
                        sameNetwork: Boolean(msg.sameNetwork),
                        isPrivateRoom: true,
                        opponent: {
                            id: msg.opponentId,
                            name: msg.opponentName,
                            tag: msg.opponentTag,
                            title: msg.opponentTitle,
                            accent: msg.opponentAccent,
                            avatar: msg.opponentAvatar
                        }
                    });
                }
            } catch (_) {}
        };
        ws.onerror = () => {
            clearTimeout(connectTimeout);
            if (_connectingPresenceWs === ws) {
                _connectingPresenceWs = null;
                if (_serverStatus !== 'online') {
                    _serverStatus = getConfiguredServerWsUrl() ? 'waking' : 'p2p';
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
                if (_serverStatus === 'online') {
                    _serverStatus = 'p2p';
                    updateServerStatusBadge();
                }
                for (const [id, peer] of _onlinePeers.entries()) {
                    if (peer.source === 'ws') _onlinePeers.delete(id);
                }
                if (_activeLobbyRoom && _activeLobbyRoom.mode === 'ws') {
                    _activeLobbyRoom = null;
                    if (activeModalKey === 'duel') runDuel();
                    toast('Disconnected from duel room server', 'gold');
                }
                refreshOnlineDuelistsPane();
                refreshDuelHubRoster();
                refreshOnlineSidebar();
            }
            if (wasConnecting) flushQueue(null);
        };
    } catch (_) {
        _connectingPresenceWs = null;
        _serverStatus = 'p2p';
        updateServerStatusBadge();
        flushQueue(null);
    }
}

/* ================= CHALLENGE INVITE & PRE-MATCH DUEL ROOM STATE ================= */
let _pendingOutgoingChallenge = null; // { challengeId, targetId, targetName, targetTag, targetTitle, targetAvatar, roomCode, expiresAt, timeout, source }
let _pendingIncomingChallenge = null; // { challengeId, fromId, fromName, fromTag, fromTitle, fromAccent, fromAvatar, roomCode, source }
let _incomingChallengeTimeout = null;
let _activeLobbyRoom = null; // { roomCode, yourId, yourSlot, sameNetwork, players, countdownActive, countdownRemaining, countdownTotal, countdownCancelledBy, mode, p2pHost }
let _p2pLobbyCountdownInterval = null;
let _launchingFromLobbyRoom = false;
let _lastCountdownTickSound = null;
let _duelConnectGen = 0;

function getSelectedTransport() {
    const activeBtn = document.querySelector('.dh-tp-btn.active');
    if (activeBtn && activeBtn.dataset.transport) return activeBtn.dataset.transport;
    const sel = document.getElementById('mpTransportSelect');
    if (sel && sel.value) return sel.value;
    return localStorage.getItem('agy_mp_transport') || 'auto';
}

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
    const targetName = escapeHtml(ch.targetName || 'OPPONENT');
    const targetTitle = escapeHtml(ch.targetTitle || 'CHALLENGER');
    const targetPic = sanitizeAvatarSrc(ch.targetAvatar, getDefaultAvatarSvg('#ffd23f'));
    const code = escapeHtml(ch.roomCode || '');

    banner.innerHTML = `
        <div class="cb-top">
            <img class="cb-avatar" src="${targetPic}" alt="${targetName}">
            <div class="cb-info">
                <div class="cb-kicker">⏳ CHALLENGE SENT · AWAITING ACCEPT</div>
                <div class="cb-name">${targetName} <span class="dim" style="font-size:11px">«${targetTitle}»</span></div>
                <div class="cb-sub">ROOM LOBBY <b style="color:#ffd23f">[${code}]</b> OPENS ONCE ACCEPTED</div>
            </div>
        </div>
        <div class="cb-progress"><i></i></div>
        <div class="cb-actions">
            <button class="btn ghost small" id="btnCancelOutgoingBanner">✕ CANCEL INVITE</button>
        </div>
    `;
    banner.classList.add('show');

    const btnCancel = document.getElementById('btnCancelOutgoingBanner');
    if (btnCancel) {
        btnCancel.onclick = () => cancelOutgoingChallenge();
    }
}

function refreshDuelHubPendingStrip() {
    const wrap = document.getElementById('duelHubPendingWrap');
    if (!wrap) return;
    if (!_pendingOutgoingChallenge) {
        wrap.innerHTML = '';
        wrap.style.display = 'none';
        return;
    }
    const ch = _pendingOutgoingChallenge;
    const targetName = escapeHtml(ch.targetName || 'OPPONENT');
    const code = escapeHtml(ch.roomCode || '');
    wrap.style.display = 'block';
    wrap.innerHTML = `
        <div class="dh-pending-bar">
            <div class="dh-pending-left">
                <div class="dh-pending-spin"></div>
                <div>
                    <div class="dh-pending-title">CHALLENGE INVITE SENT · WAITING FOR ACCEPTANCE</div>
                    <div class="dh-pending-sub">Invited <b style="color:#fff">${targetName}</b> — Duel Room <b style="color:#ffd23f">[${code}]</b> will open automatically when they accept.</div>
                </div>
            </div>
            <button class="btn ghost small" id="btnCancelHubChallenge">✕ CANCEL INVITE</button>
        </div>
    `;
    const btnCancel = document.getElementById('btnCancelHubChallenge');
    if (btnCancel) btnCancel.onclick = () => cancelOutgoingChallenge();
}

function cancelOutgoingChallenge(silent = false) {
    if (!_pendingOutgoingChallenge) return;
    const ch = _pendingOutgoingChallenge;
    if (_presenceWs && _presenceWs.readyState === 1) {
        try {
            _presenceWs.send(JSON.stringify({
                type: 'duel_challenge_cancel',
                challengeId: ch.challengeId
            }));
        } catch (_) {}
    }
    if (_presenceChannel) {
        try {
            _presenceChannel.postMessage({
                type: 'duel_challenge_cancel',
                challengeId: ch.challengeId,
                targetId: ch.targetId,
                fromId: playerProfile.id,
                fromName: playerProfile.callsign,
                roomCode: ch.roomCode
            });
        } catch (_) {}
    }
    clearOutgoingChallengeState();
    if (!silent) toast(`Cancelled challenge to ${ch.targetName || 'opponent'}`, 'dim');
}

function onOutgoingChallengeConfirmed(msg) {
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
    if (!_pendingOutgoingChallenge) return;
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
    if (!banner) return;
    const rawCode = String(msg.roomCode || 'DUEL').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'DUEL';
    const code = escapeHtml(rawCode);
    const fromName = escapeHtml(msg.fromName || 'CHALLENGER');
    const fromTitle = escapeHtml(msg.fromTitle || 'ASHEN BLADE');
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
            <img class="cb-avatar" src="${fromPic}" alt="${fromName}">
            <div class="cb-info">
                <div class="cb-kicker">⚔️ INCOMING 1v1 DUEL INVITE</div>
                <div class="cb-name">${fromName} <span class="dim" style="font-size:11px">«${fromTitle}»</span></div>
                <div class="cb-sub">ACCEPT TO ENTER DUEL ROOM <b style="color:#ffd23f">[${code}]</b></div>
            </div>
        </div>
        <div class="cb-progress"><i></i></div>
        <div class="cb-actions">
            <button class="btn ghost small" id="btnDeclineChallenge">DECLINE</button>
            <button class="btn small" id="btnAcceptChallenge">ACCEPT · ENTER ROOM ⚔️</button>
        </div>
    `;
    banner.classList.add('show');

    const btnDecline = document.getElementById('btnDeclineChallenge');
    const btnAccept = document.getElementById('btnAcceptChallenge');
    if (btnDecline) {
        btnDecline.onclick = () => {
            const cur = _pendingIncomingChallenge;
            hideIncomingChallengeBanner();
            if (!cur) return;
            if (cur.source === 'ws' && _presenceWs && _presenceWs.readyState === 1) {
                try {
                    _presenceWs.send(JSON.stringify({
                        type: 'duel_challenge_decline',
                        challengeId: cur.challengeId
                    }));
                } catch (_) {}
            } else if (_presenceChannel) {
                try {
                    _presenceChannel.postMessage({
                        type: 'duel_challenge_decline',
                        challengeId: cur.challengeId,
                        targetId: cur.fromId,
                        targetName: playerProfile.callsign,
                        roomCode: cur.roomCode
                    });
                } catch (_) {}
            }
            toast(`Declined challenge from ${cur.fromName}`, 'dim');
        };
    }
    if (btnAccept) {
        btnAccept.onclick = () => {
            const cur = _pendingIncomingChallenge;
            hideIncomingChallengeBanner();
            if (!cur) return;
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
                } catch (_) {}
            } else if (_presenceChannel) {
                try {
                    _presenceChannel.postMessage({
                        type: 'duel_challenge_accept',
                        challengeId: cur.challengeId,
                        targetId: cur.fromId,
                        roomCode: cur.roomCode,
                        accepter: {
                            id: playerProfile.id,
                            name: playerProfile.callsign,
                            tag: playerProfile.tag,
                            title: playerProfile.title,
                            accent: playerProfile.accent,
                            avatar: playerProfile.avatarDataUrl
                        }
                    });
                } catch (_) {}
            }
            toast(`Accepted! Entering Duel Room [${cur.roomCode}]...`, 'gold');
        };
    }
}

function sendDirectChallenge(targetPeer) {
    if (!targetPeer || !targetPeer.id) return;
    if (_activeLobbyRoom) {
        toast('Leave your current Duel Room first', 'gold');
        return;
    }

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    const localChallengeId = `p2p_chg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const useWs = Boolean(_presenceWs && _presenceWs.readyState === 1 && targetPeer.source !== 'broadcast');

    if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.timeout) {
        clearTimeout(_pendingOutgoingChallenge.timeout);
    }

    const timeout = setTimeout(() => {
        if (_pendingOutgoingChallenge && _pendingOutgoingChallenge.targetId === targetPeer.id) {
            onOutgoingChallengeExpired({ targetName: targetPeer.name });
        }
    }, 31000);

    _pendingOutgoingChallenge = {
        challengeId: localChallengeId,
        targetId: targetPeer.id,
        targetName: targetPeer.name || 'CHALLENGER',
        targetTag: targetPeer.tag || '0001',
        targetTitle: targetPeer.title || 'ASHEN BLADE',
        targetAvatar: targetPeer.avatar || '',
        roomCode: code,
        expiresAt: Date.now() + 30000,
        timeout,
        source: useWs ? 'ws' : 'broadcast'
    };

    if (useWs) {
        try {
            _presenceWs.send(JSON.stringify({
                type: 'duel_challenge',
                targetId: targetPeer.id,
                operatorId: playerProfile.id,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl,
                roomCode: code
            }));
        } catch (_) {}
    } else if (_presenceChannel) {
        try {
            _presenceChannel.postMessage({
                type: 'duel_challenge',
                challengeId: localChallengeId,
                targetId: targetPeer.id,
                fromId: playerProfile.id,
                fromName: playerProfile.callsign,
                fromTag: playerProfile.tag,
                fromTitle: playerProfile.title,
                fromAccent: playerProfile.accent,
                fromAvatar: playerProfile.avatarDataUrl,
                roomCode: code
            });
        } catch (_) {}
    }

    // Sender remains in the menu — Duel Room opens ONLY when the target accepts!
    refreshDuelHubPendingStrip();
    renderOutgoingChallengeBanner();
    refreshDuelHubRoster();
    refreshOnlineSidebar();
    toast(`Challenge sent to ${targetPeer.name || 'opponent'} — waiting for accept...`, 'gold');
}

/* ================= PRE-MATCH DUEL ROOM MENU & 5s READY COUNTDOWN ================= */
function clearP2PLobbyCountdown() {
    if (_p2pLobbyCountdownInterval) {
        clearInterval(_p2pLobbyCountdownInterval);
        _p2pLobbyCountdownInterval = null;
    }
}

function broadcastP2PLobbyState(room, event = 'ready_updated') {
    if (!room || room.mode !== 'p2p' || !room.p2pHost) return;
    const guest = room.players.find(p => p.id !== playerProfile.id);
    if (guest && _presenceChannel) {
        const guestView = {
            ...room,
            event,
            yourId: guest.id,
            yourSlot: guest.slot,
            players: room.players.map(p => ({ ...p, isYou: p.id === guest.id }))
        };
        try {
            _presenceChannel.postMessage({
                type: 'p2p_lobby_room_state',
                targetId: guest.id,
                roomState: guestView
            });
        } catch (_) {}
    }
    const hostView = {
        ...room,
        event,
        yourId: playerProfile.id,
        yourSlot: 0,
        players: room.players.map(p => ({ ...p, isYou: p.id === playerProfile.id }))
    };
    onLobbyRoomState(hostView);
}

function onP2PChallengeAcceptedByTarget(msg) {
    if (!_pendingOutgoingChallenge) return;
    if (msg.challengeId && _pendingOutgoingChallenge.challengeId && msg.challengeId !== _pendingOutgoingChallenge.challengeId) {
        return;
    }
    const roomCode = msg.roomCode || _pendingOutgoingChallenge.roomCode;
    const acc = msg.accepter || {};
    clearOutgoingChallengeState();
    clearP2PLobbyCountdown();

    const p2pRoom = {
        roomCode,
        yourId: playerProfile.id,
        yourSlot: 0,
        sameNetwork: true,
        mode: 'p2p',
        p2pHost: true,
        countdownActive: false,
        countdownRemaining: 0,
        countdownTotal: 5,
        countdownCancelledBy: null,
        players: [
            {
                id: playerProfile.id,
                slot: 0,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl,
                ready: false,
                isYou: true
            },
            {
                id: acc.id || 'guest',
                slot: 1,
                name: acc.name || 'CHALLENGER',
                tag: acc.tag || '0002',
                title: acc.title || 'ASHEN BLADE',
                accent: acc.accent || 'Crimson',
                avatar: acc.avatar || '',
                ready: false,
                isYou: false
            }
        ]
    };
    broadcastP2PLobbyState(p2pRoom, 'room_opened');
}

function onP2PHostReadyToggle(playerId, nextReady, playerName = 'PLAYER') {
    const room = _activeLobbyRoom;
    if (!room || room.mode !== 'p2p' || !room.p2pHost) return;
    const target = room.players.find(p => p.id === playerId);
    if (!target) return;
    target.ready = Boolean(nextReady);

    const bothReady = room.players.length === 2 && room.players.every(p => p.ready);
    if (bothReady) {
        if (!room.countdownActive) {
            clearP2PLobbyCountdown();
            room.countdownActive = true;
            room.countdownRemaining = 5;
            room.countdownCancelledBy = null;
            broadcastP2PLobbyState(room, 'countdown_started');

            _p2pLobbyCountdownInterval = setInterval(() => {
                if (!_activeLobbyRoom || _activeLobbyRoom.roomCode !== room.roomCode) {
                    clearP2PLobbyCountdown();
                    return;
                }
                const stillBoth = room.players.length === 2 && room.players.every(p => p.ready);
                if (!stillBoth) {
                    clearP2PLobbyCountdown();
                    room.countdownActive = false;
                    room.countdownRemaining = 0;
                    room.countdownCancelledBy = playerName || 'PLAYER';
                    broadcastP2PLobbyState(room, 'countdown_cancelled');
                    return;
                }
                room.countdownRemaining -= 1;
                if (room.countdownRemaining > 0) {
                    broadcastP2PLobbyState(room, 'countdown_tick');
                } else {
                    clearP2PLobbyCountdown();
                    room.countdownActive = false;
                    room.countdownRemaining = 0;
                    const hostP = room.players[0];
                    const guestP = room.players[1];
                    if (_presenceChannel && guestP) {
                        try {
                            _presenceChannel.postMessage({
                                type: 'p2p_room_launch_match',
                                targetId: guestP.id,
                                roomCode: room.roomCode,
                                yourSlot: 1,
                                opponentSlot: 0,
                                sameNetwork: true,
                                opponent: {
                                    id: hostP.id,
                                    name: hostP.name,
                                    tag: hostP.tag,
                                    title: hostP.title,
                                    accent: hostP.accent,
                                    avatar: hostP.avatar
                                }
                            });
                        } catch (_) {}
                    }
                    onRoomLaunchMatch({
                        roomCode: room.roomCode,
                        yourSlot: 0,
                        opponentSlot: 1,
                        sameNetwork: true,
                        opponent: guestP
                    });
                }
            }, 1000);
        }
    } else {
        const wasActive = Boolean(room.countdownActive);
        clearP2PLobbyCountdown();
        room.countdownActive = false;
        room.countdownRemaining = 0;
        room.countdownCancelledBy = wasActive ? (playerName || target.name || 'PLAYER') : null;
        broadcastP2PLobbyState(room, wasActive ? 'countdown_cancelled' : 'ready_updated');
    }
}

function onP2PRoomOpponentLeft(msg) {
    if (!_activeLobbyRoom) return;
    clearP2PLobbyCountdown();
    const leftName = msg.playerName || 'Opponent';
    _activeLobbyRoom.players = _activeLobbyRoom.players.filter(p => p.id !== msg.playerId);
    _activeLobbyRoom.players.forEach(p => { p.ready = false; });
    _activeLobbyRoom.countdownActive = false;
    _activeLobbyRoom.countdownRemaining = 0;
    _activeLobbyRoom.countdownCancelledBy = leftName;
    toast(`${leftName} left the duel room`, 'gold');
    renderDuelLobbyRoomUI(_activeLobbyRoom);
}

function toggleLobbyRoomReady() {
    if (!_activeLobbyRoom) return;
    const players = Array.isArray(_activeLobbyRoom.players) ? _activeLobbyRoom.players : [];
    if (players.length < 2) {
        toast('Waiting for opponent to join the room first', 'gold');
        return;
    }
    const me = players.find(p => p.isYou) || players[0];
    if (!me) return;
    const nextReady = !Boolean(me.ready);

    try {
        if (window.audioManager && typeof window.audioManager.playUiClick === 'function') {
            window.audioManager.playUiClick(nextReady ? 'toggleOn' : 'toggleOff');
        }
    } catch (_) {}

    if (_activeLobbyRoom.mode === 'p2p') {
        if (_activeLobbyRoom.p2pHost) {
            onP2PHostReadyToggle(playerProfile.id, nextReady, playerProfile.callsign);
        } else if (_presenceChannel) {
            try {
                _presenceChannel.postMessage({
                    type: 'p2p_room_ready_toggle',
                    roomCode: _activeLobbyRoom.roomCode,
                    playerId: playerProfile.id,
                    playerName: playerProfile.callsign,
                    ready: nextReady
                });
            } catch (_) {}
        }
        return;
    }

    if (_presenceWs && _presenceWs.readyState === 1) {
        try {
            _presenceWs.send(JSON.stringify({
                type: 'room_ready_toggle',
                ready: nextReady
            }));
        } catch (_) {}
    }
}

function leaveLobbyRoom(returnToHub = true) {
    clearP2PLobbyCountdown();
    const cur = _activeLobbyRoom;
    _activeLobbyRoom = null;
    _activeHostRoomCode = null;
    _lastCountdownTickSound = null;

    if (cur) {
        if (cur.mode === 'p2p' && _presenceChannel) {
            try {
                _presenceChannel.postMessage({
                    type: 'p2p_room_leave',
                    roomCode: cur.roomCode,
                    playerId: playerProfile.id,
                    playerName: playerProfile.callsign
                });
            } catch (_) {}
        } else if (_presenceWs && _presenceWs.readyState === 1) {
            try {
                _presenceWs.send(JSON.stringify({ type: 'room_leave' }));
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
    if (!roomState || !roomState.roomCode) return;
    const prevWasRoom = Boolean(_activeLobbyRoom && _activeLobbyRoom.roomCode === roomState.roomCode);
    const prevCountdown = _activeLobbyRoom ? Boolean(_activeLobbyRoom.countdownActive) : false;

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
            toast(`Countdown terminated — ${roomState.countdownCancelledBy} is not ready`, 'gold');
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
    if (!_activeLobbyRoom || (msg.roomCode && _activeLobbyRoom.roomCode !== msg.roomCode)) return;
    clearP2PLobbyCountdown();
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

    const savedTransport = localStorage.getItem('agy_mp_transport') || 'auto';
    const preferSameWifiP2P = Boolean(
        msg.sameNetwork &&
        !isLocalDevHost() &&
        savedTransport === 'auto'
    );

    _launchingFromLobbyRoom = true;
    try {
        enterGround({
            enabled: true,
            mode: 'join',
            p2pRole: msg.yourSlot === 0 ? 'host' : 'join',
            preferSameWifiP2P,
            roomCode: msg.roomCode,
            slot: msg.yourSlot,
            operatorId: playerProfile.id,
            transport: savedTransport,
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

function renderDuelLobbyRoomUI(roomState) {
    ensureMatchmakingKeyframes();
    const box = document.getElementById('duelBox');
    if (!box || !roomState) return;

    const players = Array.isArray(roomState.players) ? roomState.players : [];
    const me = players.find(p => p.isYou) || players[0] || {
        id: playerProfile.id,
        slot: roomState.yourSlot ?? 0,
        name: playerProfile.callsign,
        tag: playerProfile.tag,
        title: playerProfile.title,
        accent: playerProfile.accent,
        avatar: playerProfile.avatarDataUrl,
        ready: false,
        isYou: true
    };
    const opp = players.find(p => !p.isYou) || null;
    const hasTwoPlayers = Boolean(opp);
    const readyCount = (me.ready ? 1 : 0) + (opp && opp.ready ? 1 : 0);
    const countdownActive = Boolean(roomState.countdownActive && hasTwoPlayers && roomState.countdownRemaining > 0);
    const countdownTotal = Math.max(1, Number(roomState.countdownTotal) || 5);
    const countdownRem = Math.max(0, Number(roomState.countdownRemaining) || 0);

    const safeCode = escapeHtml(roomState.roomCode || 'DUEL');
    const myPic = sanitizeAvatarSrc(me.avatar || playerProfile.avatarDataUrl, getDefaultAvatarSvg('#2bd9ff'));
    const myName = escapeHtml(me.name || playerProfile.callsign || 'RONIN');
    const myTag = escapeHtml(me.tag || playerProfile.tag || '0001');
    const myTitle = escapeHtml(me.title || playerProfile.title || 'ASHEN BLADE');

    const oppPic = opp ? sanitizeAvatarSrc(opp.avatar, getDefaultAvatarSvg('#ff4b4b')) : '';
    const oppName = opp ? escapeHtml(opp.name || 'CHALLENGER') : '';
    const oppTag = opp ? escapeHtml(opp.tag || '0002') : '';
    const oppTitle = opp ? escapeHtml(opp.title || 'ASHEN BLADE') : '';

    const netLabel = roomState.mode === 'p2p'
        ? 'LOCAL P2P LINK'
        : (roomState.sameNetwork ? 'SAME WI-FI · LOW LATENCY' : 'DEDICATED SERVER');
    const netCls = (roomState.sameNetwork || roomState.mode === 'p2p') ? 'dr-net-chip lan' : 'dr-net-chip';

    const ringRadius = 50;
    const ringCirc = 2 * Math.PI * ringRadius;
    const ringProgress = countdownActive ? (countdownRem / countdownTotal) : 0;
    const ringOffset = (ringCirc * (1 - ringProgress)).toFixed(2);
    const barPct = countdownActive ? Math.round((countdownRem / countdownTotal) * 100) : 0;

    // Fast in-place patch for 1-second countdown ticks so #btnToggleLobbyReady stays mounted & never swallows clicks
    if (roomState.event === 'countdown_tick' && countdownActive) {
        const existingWrap = box.querySelector('.dr-wrap');
        const digitEl = document.getElementById('drCountdownDigit');
        const ringFillEl = box.querySelector('.dr-ring-fill');
        const lblEl = box.querySelector('.dr-countdown-lbl');
        const barFillEl = box.querySelector('.dr-countdown-bar i');
        if (existingWrap && existingWrap.dataset.roomCode === (roomState.roomCode || '') && digitEl && ringFillEl && lblEl && barFillEl) {
            digitEl.textContent = String(countdownRem);
            ringFillEl.setAttribute('stroke-dashoffset', ringOffset);
            lblEl.textContent = `MATCH STARTS IN ${countdownRem}s`;
            barFillEl.style.width = `${barPct}%`;
            return;
        }
    }

    let centerHtml = '';
    if (!hasTwoPlayers) {
        centerHtml = `
            <div style="width:42px;height:42px;border:2px dashed #ffd23f;border-radius:50%;animation:radarSpin 4s linear infinite"></div>
            <div class="dr-ready-meter">1 / 2 IN ROOM</div>
            <div class="mono dim" style="font-size:10px;letter-spacing:.14em;line-height:1.45">SHARE ROOM CODE <b style="color:#ffd23f">${safeCode}</b><br>WAITING FOR OPPONENT...</div>
        `;
    } else if (countdownActive) {
        centerHtml = `
            <div class="dr-countdown-ring">
                <svg viewBox="0 0 120 120">
                    <circle class="dr-ring-track" cx="60" cy="60" r="${ringRadius}"></circle>
                    <circle class="dr-ring-fill" cx="60" cy="60" r="${ringRadius}"
                        stroke-dasharray="${ringCirc.toFixed(2)}"
                        stroke-dashoffset="${ringOffset}"></circle>
                </svg>
                <div class="dr-countdown-num" id="drCountdownDigit">${countdownRem}</div>
            </div>
            <div class="dr-countdown-lbl">MATCH STARTS IN ${countdownRem}s</div>
            <div class="dr-countdown-bar"><i style="width:${barPct}%"></i></div>
        `;
    } else {
        const cancelNotice = roomState.countdownCancelledBy
            ? `<div class="dr-cancel-alert">⚠ COUNTDOWN STOPPED<br>${escapeHtml(roomState.countdownCancelledBy)} NOT READY</div>`
            : `<div class="mono dim" style="font-size:10px;letter-spacing:.14em;line-height:1.4">BOTH PLAYERS MUST<br>SIGNAL READY</div>`;
        centerHtml = `
            <div class="dr-vs-badge">VS</div>
            <div class="dr-ready-meter">${readyCount} / 2 READY</div>
            ${cancelNotice}
        `;
    }

    const oppSlotHtml = opp ? `
        <div class="dr-slot slot-opp ${opp.ready ? 'is-ready' : ''}" id="drOppSlot">
            <span class="dr-slot-role">OPPONENT · SLOT ${(opp.slot ?? 1) + 1}</span>
            <div class="dr-avatar-frame">
                <img src="${oppPic}" alt="${oppName}">
                <span class="dr-signal-led" title="${opp.ready ? 'Ready' : 'Not Ready'}"></span>
            </div>
            <div class="dr-slot-info">
                <div class="dr-player-name">${oppName}<span class="dr-player-tag">#${oppTag}</span></div>
                <div class="dr-player-title">« ${oppTitle} »</div>
                <div class="dr-ready-pill ${opp.ready ? 'ready' : ''}">
                    <i></i>${opp.ready ? 'READY ✓' : 'NOT READY'}
                </div>
            </div>
        </div>
    ` : `
        <div class="dr-slot is-empty" id="drOppSlot">
            <div style="width:44px;height:44px;border-radius:10px;border:1.5px dashed rgba(255,210,63,.45);display:grid;place-items:center;color:#ffd23f;font-size:18px">⚔</div>
            <div class="mono" style="font-size:11.5px;color:#ffd23f;letter-spacing:.18em;font-weight:700">OPEN DUELIST SLOT</div>
            <div class="mono dim" style="font-size:10px;letter-spacing:.12em">WAITING FOR CHALLENGER...</div>
        </div>
    `;

    const readyBtnText = me.ready ? 'I AM NOT READY' : 'I AM READY';
    const readyHintText = !hasTwoPlayers
        ? 'Ready button unlocks as soon as your opponent enters the room.'
        : (countdownActive
            ? 'Countdown live! Click I AM NOT READY to cancel launch immediately.'
            : (me.ready
                ? 'Your green signal is active — waiting for opponent to confirm ready.'
                : 'Press I AM READY to turn your signal green and start the 5-second countdown.'));

    box.innerHTML = `
        <div class="dr-wrap ${countdownActive ? 'countdown-live' : ''}" data-room-code="${safeCode}">
            <div class="dr-topbar">
                <div class="dr-top-left">
                    <span class="dr-room-tag">⚔️ DUEL ROOM</span>
                    <button class="dr-code-chip" id="btnCopyLobbyCode" title="Click to copy Room Code">CODE: ${safeCode} 📋</button>
                    <span class="${netCls}">${netLabel}</span>
                </div>
                <button class="btn ghost small" id="btnLeaveDuelRoom">✕ LEAVE ROOM</button>
            </div>

            <div class="dr-stage">
                <div class="dr-slot slot-you ${me.ready ? 'is-ready' : ''}" id="drSelfSlot">
                    <span class="dr-slot-role">YOU · SLOT ${(me.slot ?? 0) + 1}</span>
                    <div class="dr-avatar-frame">
                        <img src="${myPic}" alt="${myName}">
                        <span class="dr-signal-led" title="${me.ready ? 'Ready' : 'Not Ready'}"></span>
                    </div>
                    <div class="dr-slot-info">
                        <div class="dr-player-name">${myName}<span class="dr-player-tag">#${myTag}</span></div>
                        <div class="dr-player-title">« ${myTitle} »</div>
                        <div class="dr-ready-pill ${me.ready ? 'ready' : ''}">
                            <i></i>${me.ready ? 'READY ✓' : 'NOT READY'}
                        </div>
                    </div>
                </div>

                <div class="dr-center">${centerHtml}</div>

                ${oppSlotHtml}
            </div>

            <div class="dr-footer">
                <button class="dr-ready-btn ${me.ready ? 'is-ready' : ''}" id="btnToggleLobbyReady" ${hasTwoPlayers ? '' : 'disabled'}>
                    <span class="dr-ready-dot"></span>
                    <span>${readyBtnText}</span>
                </button>
                <div class="dr-ready-hint">${readyHintText}</div>
            </div>
        </div>
    `;

    const copyBtn = document.getElementById('btnCopyLobbyCode');
    if (copyBtn) {
        copyBtn.onclick = () => {
            if (navigator.clipboard) {
                navigator.clipboard.writeText(roomState.roomCode).catch(() => {});
                copyBtn.textContent = `COPIED ${roomState.roomCode} ✓`;
                setTimeout(() => {
                    if (copyBtn) copyBtn.textContent = `CODE: ${roomState.roomCode} 📋`;
                }, 1500);
            }
        };
    }

    const leaveBtn = document.getElementById('btnLeaveDuelRoom');
    if (leaveBtn) {
        leaveBtn.onclick = () => leaveLobbyRoom(true);
    }

    const readyBtn = document.getElementById('btnToggleLobbyReady');
    if (readyBtn) {
        readyBtn.onclick = () => toggleLobbyRoomReady();
    }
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
        peerStatusCount.textContent = activePeers.length === 1 ? '1 OPPONENT READY' : `${activePeers.length} DETECTED`;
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
            isPending ? 'CANCEL ✕'
                : (isHosting ? `JOIN ${safeRoom} ⚔️`
                    : (isBusy ? (peer.status || 'BUSY') : 'CHALLENGE ⚔️'))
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


configureProfileStudioCallbacks({
    toast: (msg, tone) => toast(msg, tone),
    openModal: (key) => openModal(key),
    closeModal: () => closeModal(),
    enterGround: (cfg) => enterGround(cfg),
    joinPrivateRoom: (roomCode) => {
        if (!modalOpen || activeModalKey !== 'duel') openModal('duel');
        joinPrivateRoom(roomCode);
    },
    announcePresence: () => announcePresence(),
    getOnlinePeers: () => _onlinePeers,
    sendDirectChallenge: (peer) => sendDirectChallenge(peer)
});

// Clipboard Paste Support (Ctrl+V) while Profile Modal is open
document.addEventListener('paste', (e) => {
    if (!modalOpen || activeModalKey !== 'profile') return;
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
            const file = items[i].getAsFile();
            if (!file) continue;
            const reader = new FileReader();
            reader.onload = (ev) => {
                stopProfileWebcam();
                setNewProfileSourceImage(ev.target.result, 'Clipboard photo pasted & applied!');
            };
            reader.readAsDataURL(file);
            break;
        }
    }
});

/* ================= 1v1 MULTIPLAYER MATCHMAKING QUEUE & LOBBY ================= */
let _isSearchingMatch = false;
let _searchTimer = null;
let _searchStartTime = 0;
let _matchFoundTimeout = null;
let _activeHostRoomCode = null;

function ensureMatchmakingKeyframes() {
    if (!document.getElementById('matchmaking-anim-styles')) {
        const s = document.createElement('style');
        s.id = 'matchmaking-anim-styles';
        s.textContent = `
            @keyframes radarSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
            @keyframes radarPulse { 0% { transform: scale(0.96); opacity: 0.6; } 50% { transform: scale(1.05); opacity: 1; } 100% { transform: scale(0.96); opacity: 0.6; } }
            @keyframes scanLine { 0% { top: 0; opacity: 0.2; } 50% { opacity: 0.9; } 100% { top: 100%; opacity: 0.2; } }
            @keyframes countdownFill { from { width: 0%; } to { width: 100%; } }
            @keyframes vsPulse { 0% { transform: scale(0.9); } 50% { transform: scale(1.15); } 100% { transform: scale(0.9); } }
        `;
        document.head.appendChild(s);
    }
}

function startMatchmakingSearch() {
    ensureMatchmakingKeyframes();
    const nameEl = document.getElementById('mpCallsignInput');
    if (nameEl && nameEl.value.trim()) {
        playerProfile.callsign = nameEl.value.trim().toUpperCase();
        savePlayerProfile();
    }
    const transport = getSelectedTransport();
    localStorage.setItem('agy_mp_transport', transport);

    _isSearchingMatch = true;
    _searchStartTime = Date.now();
    _activeHostRoomCode = null;

    renderMatchmakingQueueUI(1);

    if (_searchTimer) clearInterval(_searchTimer);
    _searchTimer = setInterval(updateMatchmakingTimerUI, 1000);

    const queuePayload = {
        type: 'matchmaking_queue',
        id: playerProfile.id,
        operatorId: playerProfile.id,
        name: playerProfile.callsign,
        tag: playerProfile.tag,
        title: playerProfile.title,
        accent: playerProfile.accent,
        avatar: playerProfile.avatarDataUrl
    };

    const gen = ++_duelConnectGen;
    ensurePresenceWs((ws) => {
        if (gen !== _duelConnectGen || !_isSearchingMatch || !modalOpen || activeModalKey !== 'duel') return;
        if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify(queuePayload));
        }
    });

    if (_presenceChannel) {
        _presenceChannel.postMessage({ type: 'p2p_queue_request', ...queuePayload });
    }
}

function cancelMatchmakingSearch() {
    _duelConnectGen++;
    _isSearchingMatch = false;
    _activeHostRoomCode = null;
    if (_searchTimer) {
        clearInterval(_searchTimer);
        _searchTimer = null;
    }
    if (_matchFoundTimeout) {
        clearTimeout(_matchFoundTimeout);
        _matchFoundTimeout = null;
    }

    if (_presenceWs && _presenceWs.readyState === 1) {
        try { _presenceWs.send(JSON.stringify({ type: 'matchmaking_cancel' })); } catch (_) {}
    }
    if (_presenceChannel) {
        try { _presenceChannel.postMessage({ type: 'p2p_queue_cancel', id: playerProfile.id }); } catch (_) {}
    }

    runDuel();
    toast('Matchmaking cancelled', 'dim');
}

function renderMatchmakingQueueUI(initialQueueCount = 1) {
    const box = document.getElementById('duelBox');
    if (!box) return;
    const safeAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, getDefaultAvatarSvg('#2bd9ff'));
    const safeCallsign = escapeHtml(playerProfile.callsign || 'RONIN');
    const safeTag = escapeHtml(playerProfile.tag || '0001');

    box.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:16px;background:rgba(255,255,255,0.02);border:1px solid var(--line);padding:20px;border-radius:10px;text-align:center;position:relative;overflow:hidden">
            <div style="position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg, transparent, var(--accent), transparent);animation:scanLine 2.4s ease-in-out infinite"></div>

            <div style="display:flex;flex-direction:column;align-items:center;gap:10px;margin-top:6px">
                <div style="position:relative;width:86px;height:86px;display:flex;align-items:center;justify-content:center">
                    <div style="position:absolute;inset:0;border:1.5px solid rgba(255,47,47,0.3);border-radius:50%;animation:radarPulse 2s ease-in-out infinite"></div>
                    <div style="position:absolute;inset:12px;border:1.5px dashed rgba(255,47,47,0.5);border-radius:50%;animation:radarSpin 6s linear infinite"></div>
                    <img src="${safeAvatar}" style="width:48px;height:48px;border-radius:50%;object-fit:cover;border:2px solid var(--accent);box-shadow:0 0 16px var(--glow)">
                </div>

                <div>
                    <div class="mono" style="font-size:11px;color:var(--accent);letter-spacing:.26em;font-weight:700">⚡ MULTIPLAYER QUEUE ACTIVE</div>
                    <h3 style="margin:4px 0 0;font-size:20px;font-weight:800;letter-spacing:.14em;color:#fff">FINDING CHALLENGER...</h3>
                    <p id="queueStatusText" class="mono dim" style="font-size:11.5px;margin:4px 0 0">SEARCHING SERVER FOR AVAILABLE DUELISTS...</p>
                </div>
            </div>

            <div style="display:flex;align-items:center;justify-content:space-around;background:rgba(0,0,0,0.35);border:1px solid var(--line-soft);padding:10px 16px;border-radius:6px">
                <div>
                    <div class="mono dim" style="font-size:10px;letter-spacing:.15em">ELAPSED TIME</div>
                    <div id="queueElapsedTimer" class="mono" style="font-size:16px;font-weight:800;color:#ffd23f;letter-spacing:.12em;margin-top:2px">00:00</div>
                </div>
                <div style="width:1px;height:24px;background:var(--line)"></div>
                <div>
                    <div class="mono dim" style="font-size:10px;letter-spacing:.15em">YOUR OPERATOR</div>
                    <div class="mono" style="font-size:13px;font-weight:700;color:#fff;letter-spacing:.12em;margin-top:2px">${safeCallsign} <span class="dim" style="font-size:10px">#${safeTag}</span></div>
                </div>
                <div style="width:1px;height:24px;background:var(--line)"></div>
                <div>
                    <div class="mono dim" style="font-size:10px;letter-spacing:.15em">PLAYERS IN QUEUE</div>
                    <div id="queueCountVal" class="mono" style="font-size:16px;font-weight:800;color:var(--accent);letter-spacing:.12em;margin-top:2px">${initialQueueCount}</div>
                </div>
            </div>

            <div style="display:flex;justify-content:center;margin-top:2px">
                <button class="btn ghost" id="btnCancelMatchQueue" style="width:200px;letter-spacing:.18em">✕ CANCEL SEARCH</button>
            </div>
        </div>
    `;

    const btnCancel = document.getElementById('btnCancelMatchQueue');
    if (btnCancel) btnCancel.onclick = cancelMatchmakingSearch;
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
    if (statusEl) statusEl.textContent = 'IN QUEUE · WAITING FOR NEXT CHALLENGER TO QUEUE...';
}

function onMatchmakingCancelled() {
    _isSearchingMatch = false;
}

function onMatchmakingMatched(msg) {
    if (_searchTimer) {
        clearInterval(_searchTimer);
        _searchTimer = null;
    }
    _isSearchingMatch = false;
    _activeHostRoomCode = null;

    try {
        if (window.audioManager && typeof window.audioManager.playKatanaChime === 'function') {
            window.audioManager.playKatanaChime(0.7);
        }
    } catch (_) {}

    const savedTransport = localStorage.getItem('agy_mp_transport') || 'auto';
    const preferSameWifiP2P = Boolean(
        msg.sameNetwork &&
        !isLocalDevHost() &&
        savedTransport === 'auto'
    );

    renderMatchFoundFaceOffUI({ ...msg, preferSameWifiP2P });

    if (_matchFoundTimeout) clearTimeout(_matchFoundTimeout);
    _matchFoundTimeout = setTimeout(() => {
        _matchFoundTimeout = null;
        enterGround({
            enabled: true,
            mode: 'join',
            p2pRole: msg.yourSlot === 0 ? 'host' : 'join',
            preferSameWifiP2P,
            roomCode: msg.roomCode,
            slot: msg.yourSlot,
            operatorId: playerProfile.id,
            transport: savedTransport,
            playerName: playerProfile.callsign,
            playerTag: playerProfile.tag,
            playerTitle: playerProfile.title,
            playerAccent: playerProfile.accent,
            playerAvatar: playerProfile.avatarDataUrl,
            opponentProfile: msg.opponent
        });
    }, 1800);
}

function renderMatchFoundFaceOffUI(msg) {
    const box = document.getElementById('duelBox');
    if (!box) return;

    const opp = msg.opponent || {
        name: 'CHALLENGER',
        tag: '0002',
        title: 'ASHEN BLADE',
        accent: 'Crimson',
        avatar: ''
    };

    const myPic = sanitizeAvatarSrc(playerProfile.avatarDataUrl, getDefaultAvatarSvg('#2bd9ff'));
    const oppPic = sanitizeAvatarSrc(opp.avatar, getDefaultAvatarSvg(opp.accent === 'Gold' ? '#ffd23f' : '#ff3838'));
    const safeRoomCode = escapeHtml(msg.roomCode);
    const safeMyName = escapeHtml(playerProfile.callsign);
    const safeMyTitle = escapeHtml(playerProfile.title);
    const safeOppName = escapeHtml(opp.name);
    const safeOppTitle = escapeHtml(opp.title || 'CHALLENGER');

    box.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:16px;background:rgba(255,210,63,0.05);border:1.5px solid #ffd23f;box-shadow:0 0 30px rgba(255,210,63,0.25);padding:20px;border-radius:10px;text-align:center;position:relative;overflow:hidden">
            <div>
                <div class="mono" style="font-size:11.5px;color:#ffd23f;letter-spacing:.3em;font-weight:800">⚡ MATCH FOUND! 1v1 DUEL PAIRED ⚡</div>
                <div class="mono dim" style="font-size:11px;margin-top:2px">ARENA ROOM: <b style="color:#fff">${safeRoomCode}</b>${msg.preferSameWifiP2P ? ' · <span style="color:#2bee79">SAME WI-FI DIRECT P2P</span>' : ''}</div>
            </div>

            <div style="display:flex;align-items:center;justify-content:center;gap:16px;margin:8px 0">
                <div style="flex:1;max-width:180px;background:rgba(43,217,255,0.08);border:1px solid #2bd9ff;padding:12px;border-radius:8px;display:flex;flex-direction:column;align-items:center;gap:8px">
                    <img src="${myPic}" style="width:54px;height:54px;border-radius:8px;object-fit:cover;border:2px solid #2bd9ff">
                    <div>
                        <div class="mono" style="font-size:13px;font-weight:800;color:#2bd9ff;letter-spacing:.12em">${safeMyName}</div>
                        <div class="mono dim" style="font-size:9.5px;margin-top:1px">«${safeMyTitle}»</div>
                    </div>
                </div>

                <div style="display:flex;flex-direction:column;align-items:center;gap:4px">
                    <div class="mono" style="font-size:22px;font-weight:900;color:#ffd23f;letter-spacing:.15em;text-shadow:0 0 12px rgba(255,210,63,0.8);animation:vsPulse 1s ease-in-out infinite">VS</div>
                    <div class="mono dim" style="font-size:9px;letter-spacing:.2em">1v1</div>
                </div>

                <div style="flex:1;max-width:180px;background:rgba(255,56,56,0.08);border:1px solid #ff3838;padding:12px;border-radius:8px;display:flex;flex-direction:column;align-items:center;gap:8px">
                    <img src="${oppPic}" style="width:54px;height:54px;border-radius:8px;object-fit:cover;border:2px solid #ff3838">
                    <div>
                        <div class="mono" style="font-size:13px;font-weight:800;color:#ff3838;letter-spacing:.12em">${safeOppName}</div>
                        <div class="mono dim" style="font-size:9.5px;margin-top:1px">«${safeOppTitle}»</div>
                    </div>
                </div>
            </div>

            <div style="display:flex;flex-direction:column;align-items:center;gap:6px">
                <div class="mono" style="font-size:11px;color:#fff;letter-spacing:.2em;font-weight:700">ENTERING ARENA...</div>
                <div style="width:100%;max-width:280px;height:6px;background:rgba(255,255,255,0.1);border-radius:3px;overflow:hidden">
                    <div style="width:0%;height:100%;background:linear-gradient(90deg, #2bd9ff, #ffd23f);animation:countdownFill 1.8s linear forwards"></div>
                </div>
            </div>
        </div>
    `;
}

function onP2PQueuePairing(msg) {
    if (!_isSearchingMatch) return;
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));

    if (_presenceChannel) {
        _presenceChannel.postMessage({
            type: 'p2p_queue_matched',
            targetId: msg.id,
            roomCode: code,
            yourSlot: 1,
            opponentSlot: 0,
            opponent: {
                id: playerProfile.id,
                name: playerProfile.callsign,
                tag: playerProfile.tag,
                title: playerProfile.title,
                accent: playerProfile.accent,
                avatar: playerProfile.avatarDataUrl
            }
        });
    }

    onMatchmakingMatched({
        roomCode: code,
        yourSlot: 0,
        opponentSlot: 1,
        opponent: {
            id: msg.id,
            name: msg.name,
            tag: msg.tag,
            title: msg.title,
            accent: msg.accent,
            avatar: msg.avatar
        }
    });
}

function hostPrivateRoom() {
    ensureMatchmakingKeyframes();
    const nameEl = document.getElementById('mpCallsignInput');
    if (nameEl && nameEl.value.trim()) {
        playerProfile.callsign = nameEl.value.trim().toUpperCase();
        savePlayerProfile();
    }
    const transport = getSelectedTransport();
    localStorage.setItem('agy_mp_transport', transport);

    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    _activeHostRoomCode = code;

    const launchServerlessP2PHost = () => {
        _activeHostRoomCode = null;
        closeModal();
        enterGround({
            enabled: true,
            mode: 'host',
            p2pRole: 'host',
            roomCode: code,
            operatorId: playerProfile.id,
            transport: 'p2p',
            playerName: playerProfile.callsign,
            playerTag: playerProfile.tag,
            playerTitle: playerProfile.title,
            playerAccent: playerProfile.accent,
            playerAvatar: playerProfile.avatarDataUrl
        });
    };

    if (transport === 'p2p') {
        launchServerlessP2PHost();
        return;
    }

    const box = document.getElementById('duelBox');
    if (box) {
        box.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;gap:12px;padding:34px;text-align:center">
                <div style="width:38px;height:38px;border:2px dashed #ffd23f;border-radius:50%;animation:radarSpin 3s linear infinite"></div>
                <div class="mono" style="color:#ffd23f;font-size:13px;letter-spacing:.2em;font-weight:700">OPENING PRIVATE DUEL ROOM [${escapeHtml(code)}]...</div>
            </div>
        `;
    }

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
        } else if (transport !== 'ws') {
            // Automatic PeerJS P2P fallback on GitHub Pages / when Render server is offline or waking
            launchServerlessP2PHost();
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
    if (!roomCode) {
        toast('Enter a 4-character Room Code first', 'gold');
        if (codeEl) codeEl.focus();
        return;
    }

    const nameEl = document.getElementById('mpCallsignInput');
    if (nameEl && nameEl.value.trim()) {
        playerProfile.callsign = nameEl.value.trim().toUpperCase();
        savePlayerProfile();
    }
    const transport = getSelectedTransport();
    localStorage.setItem('agy_mp_transport', transport);

    const safeJoinCode = escapeHtml(roomCode);
    const box = document.getElementById('duelBox');
    if (box) {
        box.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;gap:12px;padding:34px;text-align:center">
                <div style="width:38px;height:38px;border:2px dashed #2bd9ff;border-radius:50%;animation:radarSpin 3s linear infinite"></div>
                <div class="mono" style="color:#2bd9ff;font-size:13px;letter-spacing:.2em;font-weight:700">ENTERING DUEL ROOM [${safeJoinCode}]...</div>
            </div>
        `;
    }

    if (transport === 'p2p') {
        enterGround({
            enabled: true,
            mode: 'join',
            p2pRole: 'join',
            roomCode,
            operatorId: playerProfile.id,
            transport: 'p2p',
            playerName: playerProfile.callsign,
            playerTag: playerProfile.tag,
            playerTitle: playerProfile.title,
            playerAccent: playerProfile.accent,
            playerAvatar: playerProfile.avatarDataUrl
        });
        return;
    }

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
            enterGround({
                enabled: true,
                mode: 'join',
                roomCode,
                operatorId: playerProfile.id,
                transport,
                playerName: playerProfile.callsign,
                playerTag: playerProfile.tag,
                playerTitle: playerProfile.title,
                playerAccent: playerProfile.accent,
                playerAvatar: playerProfile.avatarDataUrl
            });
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
        countEl.textContent = peers.length === 1 ? '1 ONLINE' : `${peers.length} ONLINE`;
    }

    if (peers.length === 0) {
        listEl.innerHTML = `
            <div class="dh-roster-empty">
                <div class="dh-empty-ring">⚔</div>
                <div class="mono" style="font-size:11px;color:#d6d2c9;letter-spacing:.16em">NO CHALLENGERS ONLINE YET</div>
                <div style="font-size:11.5px;color:var(--dim);max-width:240px;line-height:1.4">Create a Private Room code to invite a friend, or queue for 1v1 Quick Match.</div>
            </div>
        `;
        return;
    }

    listEl.innerHTML = peers.map(peer => {
        const safeRoom = peer.roomCode ? String(peer.roomCode).replace(/[^A-Z0-9]/gi, '').slice(0, 6) : '';
        const isHosting = !!safeRoom;
        const isBusy = !isHosting && (peer.status === 'IN DUEL' || peer.status === 'IN ROOM');
        const isPending = Boolean(_pendingOutgoingChallenge && _pendingOutgoingChallenge.targetId === peer.id);
        const safeId = escapeHtml(peer.id);
        const safeName = escapeHtml(peer.name || 'OPERATOR');
        const safeTag = escapeHtml(peer.tag || '0001');
        const safeTitle = escapeHtml(peer.title || 'ASHEN BLADE');
        const safeAvatar = sanitizeAvatarSrc(peer.avatar, getDefaultAvatarSvg('#2bd9ff'));

        const stClass = isHosting ? 'host' : (isBusy ? 'busy' : 'lobby');
        const stLabel = escapeHtml(isHosting ? `ROOM [${safeRoom}]` : (peer.status || 'IN LOBBY'));

        let btnCls = 'dh-peer-btn';
        let btnAction = 'challenge';
        let btnText = 'CHALLENGE ⚔️';
        if (isPending) {
            btnCls = 'dh-peer-btn cancel';
            btnAction = 'cancel';
            btnText = 'WAITING · ✕';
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
                        <div class="dh-peer-name">${safeName} <span class="dim" style="font-size:10px">#${safeTag}</span></div>
                        <div class="dh-peer-meta">
                            <span class="dh-peer-st ${stClass}">${stLabel}</span>
                            <span class="dh-peer-title">«${safeTitle}»</span>
                        </div>
                    </div>
                </div>
                <button class="${btnCls}" data-dh-action="${btnAction}" data-peer-id="${safeId}" data-room-code="${escapeHtml(safeRoom)}" ${isBusy ? 'disabled' : ''}>${btnText}</button>
            </div>
        `;
    }).join('');

    listEl.querySelectorAll('[data-dh-action]').forEach(btn => {
        btn.addEventListener('click', () => {
            const action = btn.dataset.dhAction;
            if (action === 'busy') return;
            if (action === 'cancel') {
                cancelOutgoingChallenge();
                return;
            }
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
    ensureMatchmakingKeyframes();
    const modalBox = $('#modalBox');
    if (modalBox) {
        modalBox.classList.remove('narrow');
        modalBox.classList.add('duel-hub');
    }
    const modalTitle = $('#modalTitle');
    if (modalTitle) modalTitle.textContent = TITLES.duel || 'ENTER DUEL';

    const box = document.getElementById('duelBox');
    if (!box) return;

    const savedTransport = localStorage.getItem('agy_mp_transport') || 'auto';
    const safeDuelAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, getDefaultAvatarSvg('#2bd9ff'));
    const safeDuelCallsign = escapeHtml(playerProfile.callsign || 'RONIN');
    const safeDuelTag = escapeHtml(playerProfile.tag || '0001');
    const safeDuelTitle = escapeHtml(playerProfile.title || 'ASHEN BLADE');
    const rankLabel = escapeHtml(getRankLabel(playerProfile.elo || 1200));
    const wins = (playerProfile.stats && playerProfile.stats.wins) || 0;
    const duels = (playerProfile.stats && playerProfile.stats.duels) || 0;

    box.innerHTML = `
        <div class="dh-wrap">
            <!-- OPERATOR COMMAND BAR -->
            <div class="dh-operator-bar">
                <div class="dh-op-left">
                    <div class="dh-op-avatar-wrap">
                        <img id="duelLobbyAvatar" class="dh-op-avatar" src="${safeDuelAvatar}" alt="${safeDuelCallsign}">
                        <span class="dh-op-dot" title="Online"></span>
                    </div>
                    <div class="dh-op-meta">
                        <div class="dh-op-name-row">
                            <input id="mpCallsignInput" class="dh-op-input" type="text" maxlength="16" value="${safeDuelCallsign}" aria-label="Callsign">
                            <span class="dh-op-tag">#${safeDuelTag}</span>
                            <button class="btn ghost small" id="btnDuelRerollName" title="Reroll Callsign" style="padding:4px 8px">🎲</button>
                        </div>
                        <div class="dh-op-sub-row">
                            <span class="dh-op-title">« ${safeDuelTitle} »</span>
                            <span class="dh-op-rank">${rankLabel} · ${wins}W/${duels}D</span>
                        </div>
                    </div>
                </div>
                <div class="dh-op-right">
                    <div class="dh-op-right-top">
                        <span id="mpServerStatusBadge" class="dh-link-pill">● CHECKING LINK...</span>
                        <button class="btn ghost small" id="btnEditFullProfile">PROFILE</button>
                    </div>
                    <div class="dh-transport-row">
                        <span class="dh-tp-lbl">LINK</span>
                        <div class="dh-transport-pills" role="group" aria-label="Network Transport">
                            <button class="dh-tp-btn ${savedTransport === 'auto' ? 'active' : ''}" data-transport="auto" title="Server + Same Wi-Fi P2P">AUTO</button>
                            <button class="dh-tp-btn ${savedTransport === 'p2p' ? 'active' : ''}" data-transport="p2p" title="Direct P2P Only">P2P</button>
                            <button class="dh-tp-btn ${savedTransport === 'ws' ? 'active' : ''}" data-transport="ws" title="Dedicated Server Only">SERVER</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- PENDING OUTGOING CHALLENGE BAR (Shown only while waiting for opponent to accept) -->
            <div id="duelHubPendingWrap" style="display:none"></div>

            <!-- MAIN 2-COLUMN PVP HUB GRID -->
            <div class="dh-grid">
                <div class="dh-modes-col">
                    <!-- HERO QUICK MATCH -->
                    <div class="dh-hero-card">
                        <div class="dh-hero-top">
                            <div>
                                <div class="dh-kicker">⚡ RANKED 1v1 ARENA</div>
                                <div class="dh-hero-title">QUICK MATCH</div>
                                <p class="dh-hero-desc">Auto-pair with the next available challenger on the server or same Wi-Fi network.</p>
                            </div>
                            <div class="dh-hero-emblem" aria-hidden="true">
                                <svg viewBox="0 0 24 24"><path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="M13 19l6-6"/><path d="M16 16l4 4"/><path d="M14.5 6.5 18 3h3v3l-3.5 3.5"/><path d="M5 14l4 4"/><path d="M7 17l-3 3"/></svg>
                            </div>
                        </div>
                        <button class="btn dh-hero-cta" id="btnMpQuickMatch">⚡ FIND 1v1 DUEL</button>
                    </div>

                    <!-- PRIVATE DUEL ROOM (HOST & JOIN) -->
                    <div class="dh-private-card">
                        <div class="dh-priv-head">
                            <span class="dh-priv-title">PRIVATE DUEL ROOM</span>
                            <span class="dh-priv-badge">READY CHECK · 5s LAUNCH</span>
                        </div>
                        <div class="dh-priv-split">
                            <div class="dh-priv-pane host">
                                <div>
                                    <div class="dh-priv-pane-lbl">🛡️ HOST ROOM</div>
                                    <p>Open a 4-character room lobby and ready up once your friend joins.</p>
                                </div>
                                <button class="btn ghost small" id="btnMpHostRoom" style="width:100%">CREATE ROOM</button>
                            </div>
                            <div class="dh-priv-pane">
                                <div>
                                    <div class="dh-priv-pane-lbl">🔑 JOIN CODE</div>
                                    <p>Enter a friend's room code to enter their Duel Room lobby.</p>
                                </div>
                                <div class="dh-code-row">
                                    <input id="mpRoomCodeInput" class="dh-code-input" type="text" maxlength="6" placeholder="K7X9" aria-label="Room Code">
                                    <button class="btn small" id="btnMpJoinRoom">JOIN</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- LIVE ONLINE CHALLENGERS PANEL -->
                <div class="dh-roster-panel">
                    <div class="dh-roster-head">
                        <div class="dh-roster-title">
                            <span class="dh-pulse-dot"></span>
                            <span>ONLINE CHALLENGERS</span>
                        </div>
                        <span class="dh-roster-count" id="duelHubOnlineCount">0 ONLINE</span>
                    </div>
                    <div class="dh-roster-list" id="duelHubRosterList"></div>
                </div>
            </div>
        </div>
    `;

    const callInput = document.getElementById('mpCallsignInput');
    if (callInput) {
        callInput.addEventListener('change', () => {
            const clean = callInput.value.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
            if (clean) {
                playerProfile.callsign = clean;
                callInput.value = clean;
                savePlayerProfile();
            }
        });
    }

    const btnReroll = document.getElementById('btnDuelRerollName');
    if (btnReroll) {
        btnReroll.addEventListener('click', () => {
            const nextName = CALLSIGN_POOL[Math.floor(Math.random() * CALLSIGN_POOL.length)];
            playerProfile.callsign = nextName;
            const inp = document.getElementById('mpCallsignInput');
            if (inp) inp.value = nextName;
            savePlayerProfile();
        });
    }

    const btnEditProf = document.getElementById('btnEditFullProfile');
    if (btnEditProf) {
        btnEditProf.addEventListener('click', () => openModal('profile'));
    }

    box.querySelectorAll('.dh-tp-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const val = btn.dataset.transport || 'auto';
            localStorage.setItem('agy_mp_transport', val);
            box.querySelectorAll('.dh-tp-btn').forEach(b => b.classList.toggle('active', b === btn));
        });
    });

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
    if (_serverStatus === 'idle' || _serverStatus === 'p2p') {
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

export function enterGround(multiplayerConfig = null) {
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
        const spotlight = document.getElementById('spotlight');
        if (spotlight) spotlight.style.display = 'none';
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
    const spotlight = document.getElementById('spotlight');
    if (spotlight) spotlight.style.display = 'none';
    const qs = document.getElementById('quitScreen');
    if (qs) { qs.style.display = 'none'; qs.classList.remove('show'); }
    const pm = document.getElementById('pauseMenu');
    if (pm) pm.style.display = 'none';

    showGameLoadingScreen();
    if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
        window.playerHud.setVisible(false);
    }

    try {
        Promise.resolve(document.body.requestPointerLock()).catch(() => {});
    } catch (e) {}
    if (window.audioManager) window.audioManager.unlock();

    window.inGame = true;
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
    if (bladePrev) bladePrev.innerHTML = getKatanaSvg();
    saveCustomization();
    savePlayerProfile();
    applyCustomizationToActivePlayer();
    toast('Blade tint — ' + name);
}

function toggleEquip(name) {
    const i = state.loadout.indexOf(name);
    if (i >= 0) {
        if (name === 'AirBorne Dash' || name === 'Phase Step') {
            toast('Select the alternate mobility skill (or use Skill Tree) to switch [E]', 'gold');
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

function applyBind(v) {
    if (!rebinding) return;
    if (!v || typeof v !== 'string' || !v.trim()) {
        cancelBind();
        return;
    }
    v = v.trim();
    const action = rebinding.action;
    const oldVal = state.binds[action];
    const modalBody = $('#modalBody');

    if (v.toUpperCase() === 'NONE') {
        state.binds[action] = 'NONE';
        saveBinds(state.binds);
        toast(`${action} unbound`);
        if (modalBody) modalBody.innerHTML = tplControls();
        rebinding = null;
        return;
    }

    if (oldVal && oldVal.toUpperCase() === v.toUpperCase()) {
        toast(`${action} already bound to ${v}`);
        if (modalBody) modalBody.innerHTML = tplControls();
        rebinding = null;
        return;
    }

    const conflicts = Object.entries(state.binds).filter(([a, k]) => a !== action && k && k !== 'NONE' && k.toUpperCase() === v.toUpperCase());
    conflicts.forEach(([conflictAction]) => {
        state.binds[conflictAction] = 'NONE';
    });
    if (conflicts.length > 0) {
        const names = conflicts.map(([a]) => a).join(', ');
        toast(`${action} bound to ${v} (${names} now unbound)`);
    } else {
        toast(`${action} bound to ${v}`);
    }

    state.binds[action] = v;
    saveBinds(state.binds);
    if (modalBody) modalBody.innerHTML = tplControls();
    rebinding = null;
}

function cancelBind() {
    if (!rebinding) return;
    rebinding.btn.textContent = state.binds[rebinding.action] || 'NONE';
    rebinding.btn.classList.remove('listening');
    rebinding = null;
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


    // Mouse Spotlight Tracking
    document.addEventListener('mousemove', e => {
        if (document.pointerLockElement || window.inGame) return;
        document.body.style.setProperty('--mouse-x', e.clientX + 'px');
        document.body.style.setProperty('--mouse-y', e.clientY + 'px');
    });

    // Initial settings dispatch
    applyVideoSettings(state.settings);
    applyGameplaySettings(state.settings);
    applyAudioSettings(state.settings);

    // Initial menu selection
    select(0);

    // Mousedown for keybinding remapping
    document.addEventListener('mousedown', e => {
        if (!rebinding) return;
        if (e.target.closest('.mclose') || e.target.closest('.mback') || e.target.closest('.modal-bg') || e.target.closest('[data-action="reset-binds"]') || (e.target.closest('button') && !e.target.closest('.bind.listening'))) {
            cancelBind();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        const mouseBtnNames = { 0: 'LMB', 1: 'MMB', 2: 'RMB', 3: 'M4', 4: 'M5' };
        applyBind(mouseBtnNames[e.button] || ('MOUSE' + (e.button + 1)));
    }, true);

    document.addEventListener('contextmenu', e => {
        if (rebinding || window.inGame || document.pointerLockElement) e.preventDefault();
    });

    // Keyboard navigation
    document.addEventListener('keydown', e => {
        if (document.getElementById('entryCurtain')) return;
        if (rebinding) {
            e.preventDefault();
            if (e.key === 'Escape') cancelBind();
            else if (e.key === 'Backspace' || e.key === 'Delete') applyBind('NONE');
            else applyBind(normKey(e));
            return;
        }
        if (modalOpen) {
            if (e.key === 'Escape') {
                e.preventDefault();
                closeModal();
            }
            return;
        }
        if (window.inGame) return;
        const qs = $('#quitScreen');
        if (qs && qs.classList.contains('show')) return;
        switch (e.key) {
            case 'ArrowDown': e.preventDefault(); moveSel(1); break;
            case 'ArrowUp': e.preventDefault(); moveSel(-1); break;
            case 'Enter': e.preventDefault(); activateCurrent(); break;
            case 'Escape':
                e.preventDefault();
                if (isOnlineSidebarOpen()) closeOnlineSidebar();
                else openModal('quit');
                break;
            default: if (/^[1-5]$/.test(e.key)) select(+e.key - 1);
        }
    });

    // Delegated click actions
    document.addEventListener('click', e => {
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
            if (e.target.closest('.menu-item, [data-modal], [data-action], button, .tab')) {
                window.audioManager.playUiClick('click');
            }
        }

        const mi = e.target.closest('.menu-item');
        if (mi) select(+mi.dataset.i);

        const mb = e.target.closest('[data-modal]');
        if (mb) {
            const modal = mb.dataset.modal;
            if (modal === 'training') enterGround();
            else openModal(modal);
            return;
        }

        const act = e.target.closest('[data-action]');
        const modalBody = $('#modalBody');
        const modalRoot = $('#modalRoot');

        if (act) {
            const a = act.dataset.action;
            if (a === 'close-modal') closeModal();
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
                const pm = $('#pauseMenu');
                if (pm) pm.style.display = 'none';
                if (document.pointerLockElement) {
                    try { document.exitPointerLock(); } catch (err) {}
                }

                showGameLoadingScreen();
                updateGameLoadingProgress(100, 'RETURNING TO FIELD HUB...');

                if (window._quitGameTimeout) {
                    clearTimeout(window._quitGameTimeout);
                    window._quitGameTimeout = null;
                }

                window._quitGameTimeout = setTimeout(() => {
                    window._quitGameTimeout = null;
                    if (window.terminateGame) window.terminateGame();
                    const ui = $('.ui');
                    if (ui) ui.style.display = 'flex';
                    const bg = $('#bg');
                    if (bg) bg.style.display = 'block';
                    const spotlight = document.getElementById('spotlight');
                    if (spotlight) spotlight.style.display = 'block';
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
                    hideGameLoadingScreen();
                    toast('Returned to main menu');
                }, 80);
            }
            else if (a === 'enter-ground') enterGround();
            else if (a === 'apply-settings') {
                saveSettings(state.settings);
                window.modalInitialSettings = JSON.parse(JSON.stringify(state.settings));
                applyVideoSettings(state.settings);
                applyGameplaySettings(state.settings);
                applyAudioSettings(state.settings);
                toast('Settings applied & saved to storage');
            }
            else if (a === 'revert-settings') {
                const activeTab = modalBody ? (modalBody.querySelector('.tab.active')?.dataset.tab || 'audio') : 'audio';
                const wasAdvOpen = document.getElementById('advVideoCard')?.classList.contains('open');
                const wasLutOpen = document.getElementById('lutStudioCard')?.classList.contains('open');
                if (window.modalInitialSettings) {
                    state.settings = JSON.parse(JSON.stringify(window.modalInitialSettings));
                } else {
                    state.settings = loadSavedSettings();
                }
                saveSettings(state.settings);
                applyVideoSettings(state.settings);
                applyGameplaySettings(state.settings);
                applyAudioSettings(state.settings);
                if (modalBody) modalBody.innerHTML = tplSettings(activeTab);
                if (wasAdvOpen) document.getElementById('advVideoCard')?.classList.add('open');
                if (wasLutOpen) document.getElementById('lutStudioCard')?.classList.add('open');
                toast('Reverted to saved settings');
            }
            else if (a === 'reset-settings') {
                const activeTab = modalBody ? (modalBody.querySelector('.tab.active')?.dataset.tab || 'audio') : 'audio';
                const wasAdvOpen = document.getElementById('advVideoCard')?.classList.contains('open');
                const wasLutOpen = document.getElementById('lutStudioCard')?.classList.contains('open');
                state.settings = { ...DEFAULT_SETTINGS };
                applyVideoSettings(state.settings);
                applyGameplaySettings(state.settings);
                applyAudioSettings(state.settings);
                if (modalBody) modalBody.innerHTML = tplSettings(activeTab);
                if (wasAdvOpen) document.getElementById('advVideoCard')?.classList.add('open');
                if (wasLutOpen) document.getElementById('lutStudioCard')?.classList.add('open');
                toast('Reset to defaults (click APPLY to save)');
            }
            else if (a === 'toggle-adv-video') {
                const card = document.getElementById('advVideoCard');
                if (card) card.classList.toggle('open');
            }
            else if (a === 'toggle-lut-card') {
                const card = document.getElementById('lutStudioCard');
                if (card) card.classList.toggle('open');
            }
            else if (a === 'open-lut-studio') {
                if (window.lutEditor) {
                    closeModal();
                    const pm = $('#pauseMenu');
                    if (pm) pm.style.display = 'none';
                    if (!window.lutEditor.visible) window.lutEditor.toggle();
                    toast('LUT Studio opened (F9 to toggle)');
                } else {
                    toast('LUT Studio runs live in-game — enter ground or press F9', 'gold');
                }
            }
            else if (a === 'reset-binds') {
                state.binds = { ...DEFAULT_BINDS };
                saveBinds(state.binds);
                try { localStorage.removeItem('agy_keybinds'); } catch (err) {}
                if (modalBody) modalBody.innerHTML = tplControls();
                toast('Bindings reset to defaults');
            }
            return;
        }

        // Tab selection
        const tab = e.target.closest('.tab');
        if (tab && tab.dataset.tab && modalBody) {
            tab.parentElement.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            modalBody.querySelectorAll('.pane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== tab.dataset.tab));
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
            if (rebinding) cancelBind();
            rebinding = { action: bind.dataset.bind, btn: bind };
            bind.classList.add('listening');
            bind.textContent = 'PRESS KEY';
            return;
        }

        const b = e.target.closest('button');
        if (b) b.blur();
    });

    // Real-time slider feedback
    const modalBodyEl = $('#modalBody');
    if (modalBodyEl) {
        modalBodyEl.addEventListener('input', e => {
            const t = e.target;
            if (!t.matches('input[type=range]') || !t.dataset.set) return;
            const min = +t.min || 0;
            const max = +t.max || 100;
            const val = +t.value;
            state.settings[t.dataset.set] = val;
            const pct = Math.max(0, Math.min(100, Math.round(((val - min) / (max - min)) * 100)));
            t.style.setProperty('--v', pct + '%');
            const unit = t.dataset.unit || '';
            const o = t.closest('.ctl-r')?.querySelector('output');
            const isDecimal = t.step && t.step.includes('.');
            const displayVal = isDecimal ? val.toFixed(2) : val;
            if (o) o.textContent = displayVal + unit;

            // Live visual feedback
            if (['brightness', 'bloomStrength', 'motionBlurStrength', 'motionBlurDamp', 'fov', 'anamorphic', 'lutIntensity'].includes(t.dataset.set)) {
                applyVideoSettings(state.settings);
            }
            if (['lookSensitivity', 'swordSensitivity', 'headBobbing'].includes(t.dataset.set)) {
                applyGameplaySettings(state.settings);
            }
            if (['master', 'music', 'sfx'].includes(t.dataset.set)) {
                applyAudioSettings(state.settings);
            }

            // Real-time audio pitch-scaled slider tick
            if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                const normVal = Math.max(0, Math.min(1, (val - min) / (max - min)));
                window.audioManager.playUiClick('slider', normVal);
            }
        });

        modalBodyEl.addEventListener('change', e => {
            const t = e.target;
            if (!t.dataset.set) return;
            if (t.matches('input[type=checkbox]')) {
                state.settings[t.dataset.set] = t.checked;
                if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                    window.audioManager.playUiClick(t.checked ? 'toggleOn' : 'toggleOff');
                }
                if (['bloomEnabled', 'motionBlurEnabled', 'sprintSpeedLines'].includes(t.dataset.set)) {
                    applyVideoSettings(state.settings);
                }
                if (t.dataset.set === 'autoFullscreen') {
                    applyGameplaySettings(state.settings);
                }
            } else if (t.matches('select')) {
                const key = t.dataset.set;
                state.settings[key] = (key === 'anisotropy') ? Number(t.value) : t.value;
                if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiClick === 'function') {
                    window.audioManager.playUiClick('click');
                }
                if (key === 'quality') {
                    const presetAf = { LOW: 1, MEDIUM: 4, HIGH: 8, ULTRA: 16 }[t.value];
                    if (presetAf !== undefined) {
                        state.settings.anisotropy = presetAf;
                        const afSel = modalBodyEl.querySelector('select[data-set="anisotropy"]');
                        if (afSel) afSel.value = String(presetAf);
                    }
                    const presetAa = { LOW: 'OFF', MEDIUM: 'FXAA', HIGH: 'MSAA_2X', ULTRA: 'MSAA_4X' }[t.value];
                    if (presetAa !== undefined) {
                        state.settings.antiAliasing = presetAa;
                        const aaSel = modalBodyEl.querySelector('select[data-set="antiAliasing"]');
                        if (aaSel) aaSel.value = presetAa;
                    }
                    const presetSh = { LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH', ULTRA: 'ULTRA' }[t.value];
                    if (presetSh !== undefined && state.settings.shadowQuality !== 'OFF') {
                        state.settings.shadowQuality = presetSh;
                        const shSel = modalBodyEl.querySelector('select[data-set="shadowQuality"]');
                        if (shSel) shSel.value = presetSh;
                    }
                }
                if (['quality', 'resolution', 'anisotropy', 'antiAliasing', 'shadowQuality', 'lutPreset'].includes(key)) {
                    applyVideoSettings(state.settings);
                }
                if (t.dataset.set === 'strikeInput' || t.dataset.set === 'mobileControls') {
                    applyGameplaySettings(state.settings);
                }
                if (t.dataset.set === 'swordSwingSound') {
                    applyAudioSettings(state.settings);
                    if (window.audioManager && typeof window.audioManager.playSwordSwoosh === 'function') {
                        window.audioManager.playSwordSwoosh(1.6);
                    }
                }
            }
        });
    }

    // Interactive element hover tick feedback
    document.addEventListener('mouseover', e => {
        if (typeof window !== 'undefined' && window.audioManager && typeof window.audioManager.playUiHover === 'function') {
            if (e.target.closest('.menu-item, [data-modal], [data-action], button, .tab')) {
                window.audioManager.playUiHover();
            }
        }
    });
}

// Auto-boot menu on document ready
function _bootMenuApp() {
    try {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.has('dev') || urlParams.has('fast')) {
            window.hasEnteredWebsite = true;
        }
    } catch (_) {}
    initMenu();
    _checkDevFastBoot();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _bootMenuApp);
} else {
    _bootMenuApp();
}

function _setupEntryCurtain() {
    const curtain = document.getElementById('entryCurtain');
    if (!curtain) return;

    if (window.hasEnteredWebsite) {
        try { curtain.remove(); } catch (_) {}
        return;
    }

    const isTouch = detectMobileDevice();
    const hint = document.getElementById('entryCurtainHint');
    if (hint && isTouch) {
        hint.textContent = '[ TAP TO ENTER ]';
    }

    let hasStarted = false;
    let interactionPending = false;
    let hintTimer = null;

    // Calculate configured audio volume
    const masterVal = (state.settings && (state.settings.master !== undefined ? state.settings.master : state.settings.masterVolume)) ?? 80;
    const sfxVal = (state.settings && (state.settings.sfx !== undefined ? state.settings.sfx : state.settings.sfxVolume)) ?? 80;
    const finalVolume = Math.max(0, Math.min(1, (masterVal / 100) * (sfxVal / 100)));

    let enterAudio = null;
    try {
        enterAudio = new Audio('./assets/audio/EnterWebsite.wav');
        enterAudio.volume = finalVolume;
    } catch (e) {
        console.warn('[EnterAudio] Audio object creation error:', e);
    }

    const onAudioPlaybackStarted = () => {
        if (hasStarted) return;
        hasStarted = true;
        window.hasEnteredWebsite = true;

        if (hintTimer) {
            clearTimeout(hintTimer);
            hintTimer = null;
        }

        window.removeEventListener('pointerdown', onUserInteraction, true);
        window.removeEventListener('touchstart', onUserInteraction, true);
        window.removeEventListener('keydown', onUserInteraction, true);

        const hint = document.getElementById('entryCurtainHint');
        if (hint) {
            hint.style.opacity = '0';
        }

        if (window.audioManager && typeof window.audioManager.unlock === 'function') {
            window.audioManager.unlock();
        }

        // Hold pitch black for 1.3 seconds, then slowly unfade over 2.0s
        setTimeout(() => {
            curtain.style.pointerEvents = 'none';
            curtain.style.opacity = '0';
            setTimeout(() => {
                try { curtain.remove(); } catch (_) {}
            }, 2100);
        }, 1300);
    };

    const onUserInteraction = () => {
        if (hasStarted || interactionPending) return;
        interactionPending = true;

        // Auto Fullscreen & Landscape on mobile upon water drop click gesture
        requestMobileFullscreen();

        if (enterAudio) {
            enterAudio.volume = finalVolume;
            const p = enterAudio.play();
            if (p !== undefined) {
                p.then(() => {
                    onAudioPlaybackStarted();
                }).catch(err => {
                    console.warn('[EnterAudio] Click playback error:', err);
                    onAudioPlaybackStarted();
                });
            } else {
                onAudioPlaybackStarted();
            }
        } else {
            onAudioPlaybackStarted();
        }
    };

    // Listen for click/touch/key immediately so first gesture starts sound & fullscreen instantly
    window.addEventListener('pointerdown', onUserInteraction, true);
    window.addEventListener('touchstart', onUserInteraction, { capture: true, passive: true });
    window.addEventListener('keydown', onUserInteraction, true);

    const hintDelay = isTouch ? 600 : 1500;

    // Attempt unmuted automated playback on initial page load
    if (enterAudio) {
        const autoPromise = enterAudio.play();
        if (autoPromise !== undefined) {
            autoPromise.then(() => {
                console.log('[EnterAudio] Autoplay succeeded on page load');
                onAudioPlaybackStarted();
            }).catch(err => {
                console.log('[EnterAudio] Autoplay prevented by browser policy. Awaiting user interaction.');
                hintTimer = setTimeout(() => {
                    if (!hasStarted) {
                        const hint = document.getElementById('entryCurtainHint');
                        if (hint) hint.style.opacity = '0.5';
                    }
                }, hintDelay);
            });
        }
    }
}

function _checkDevFastBoot() {
    try {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.has('dev') || urlParams.has('fast')) {
            console.log('[MenuController] Dev fast-boot detected (?dev/?fast), bypassing menu...');
            window.hasEnteredWebsite = true;
            const curtain = document.getElementById('entryCurtain');
            if (curtain) {
                try { curtain.remove(); } catch (_) {}
            }
            setTimeout(() => {
                enterGround();
            }, 100);
        }
    } catch (_) {}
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
