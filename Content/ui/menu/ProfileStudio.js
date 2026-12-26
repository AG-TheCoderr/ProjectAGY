import { EMBLEM_PRESETS, safePortrait } from './Emblems.js';
import { bindNameEditor } from './ProfileName.js';
import { bindPortrait, portraitEditor } from './PortraitEditor.js';
import { canonicalName, isGuestName } from '../../network/PlayerNames.js';
export { EMBLEM_PRESETS };

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const CALLSIGN_POOL = [
    'KAZE', 'RAIJIN', 'AKIRA', 'VEX', 'KESTREL', 'SHINOBI', 'SORA', 'ZERO',
    'KAITO', 'VALKYRIE', 'REN', 'HAYATE', 'ONIMARU', 'KURO', 'ASHURA', 'RYU',
    'KAGERO', 'JIN', 'ZANGETSU', 'KIRIN', 'YASUO', 'MIYAMOTO', 'SHOGUN', 'NOVA'
];

export const COMBAT_TITLES = [
    'ASHEN BLADE', 'VOID WALKER', 'STORM CALLER', 'CRIMSON FANG',
    'UNBROKEN', 'PHANTOM EDGE', 'GRAND DUELIST', 'RONIN'
];

export const TITLE_ICONS = {
    'ASHEN BLADE': `<svg viewBox="0 0 24 24" fill="none" stroke="#e0ddd5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="M13 19l6-6"/><path d="M16 16l4 4"/><path d="M9.5 17.5 21 6V3h-3L6.5 14.5"/><path d="M11 19 5 13"/><path d="M8 16l-4 4"/></svg>`,
    'VOID WALKER': `<svg viewBox="0 0 24 24" fill="none" stroke="#a56bff" stroke-width="2"><path d="M12 2 16 8l6 2-5 5 1 7-6-3.5L6 22l1-7-5-5 6-2z"/><circle cx="12" cy="12" r="2.5" fill="#a56bff"/></svg>`,
    'STORM CALLER': `<svg viewBox="0 0 24 24" fill="#ece9e2" stroke="#ece9e2" stroke-width="1.2"><polygon points="13 2 4 14 12 14 11 22 20 10 12 10 13 2"/></svg>`,
    'CRIMSON FANG': `<svg viewBox="0 0 24 24" fill="none" stroke="#ff3838" stroke-width="2.3" stroke-linecap="round"><path d="M6 4c3 5 6 10 12 15"/><path d="M4 9c3 4 6 8 11 12"/><path d="M10 3c3 4 6 8 10 12"/></svg>`,
    'UNBROKEN': `<svg viewBox="0 0 24 24" fill="none" stroke="#ff3838" stroke-width="2"><polygon points="12 2 22 12 12 22 2 12"/><polygon points="12 7 17 12 12 17 7 12" fill="#ff3838"/></svg>`,
    'PHANTOM EDGE': `<svg viewBox="0 0 24 24" fill="none" stroke="#ece9e2" stroke-width="1.9"><path d="M5 4l3 4h8l3-4v9c0 5-7 8-7 8s-7-3-7-8V4z"/><path d="M9 12h1.5M13.5 12H15"/></svg>`,
    'GRAND DUELIST': `<svg viewBox="0 0 24 24" fill="none" stroke="#ece9e2" stroke-width="1.9"><path d="M6 4h12v5a6 6 0 0 1-12 0V4z"/><path d="M6 6H3v2a3 3 0 0 0 3 3M18 6h3v2a3 3 0 0 1-3 3"/><path d="M12 15v5M8 20h8"/></svg>`,
    'RONIN': `<svg viewBox="0 0 24 24" fill="none" stroke="#ece9e2" stroke-width="2" stroke-linecap="round"><path d="M3 6c5 1.5 13 1.5 18 0"/><path d="M5 10h14"/><path d="M7 6v15M17 6v15"/></svg>`
};

let _callbacks = {};
export function configureProfileStudioCallbacks(cbs) {
    _callbacks = cbs;
}

export function getProfileLevelAndXp(xpRaw) {
    const xp = Math.max(0, Number.isFinite(xpRaw) ? xpRaw : 0);
    const tierSpan = 1000;
    const baseLvl = Math.floor(xp / tierSpan);
    const curTierXp = xp % tierSpan;
    const pct = Math.max(0, Math.min(100, Math.round((curTierXp / tierSpan) * 100)));
    return { lvl: baseLvl, curXp: curTierXp, maxXp: tierSpan, pct };
}

export function getRankLabel(elo = 1200) {
    if (elo >= 1650) return 'SHOGUN I';
    if (elo >= 1500) return 'GRANDMASTER';
    if (elo >= 1380) return 'CRIMSON VANGUARD';
    if (elo >= 1260) return 'ASHEN II';
    return 'RONIN I';
}

function createDefaultProfile() {
    let savedLegacyName;
    try { savedLegacyName = localStorage.getItem('agy_mp_name'); } catch {}
    const suffix = Math.random().toString(16).slice(2, 8).padEnd(6, '0').toUpperCase();
    return {
        id: 'op_' + Math.random().toString(36).substring(2, 10),
        callsign: 'GUEST-' + suffix,
        suggestedName: canonicalName(savedLegacyName),
        hasName: false,
        tag: String(1000 + Math.floor(Math.random() * 9000)),
        title: 'UNBROKEN',
        accent: 'crimson',
        emblemId: 'kasa',
        avatarDataUrl: EMBLEM_PRESETS[0].svg,
        customPhotoDataUrl: '',
        customPhotoSourceDataUrl: '',
        cropZoom: 1.0,
        cropPanX: 0,
        cropPanY: 0,
        elo: 1200,
        xp: 0,
        stats: {
            duels: 0,
            wins: 0,
            clashes: 0,
            kos: 0,
            flawless: 0,
            streak: 0,
            bestStreak: 0
        },
        matchHistory: []
    };
}

function loadPlayerProfile() {
    try {
        const raw = localStorage.getItem('agy_profile_v1');
        if (raw) {
            const parsed = JSON.parse(raw);
            const def = createDefaultProfile();
            const merged = {
                ...def,
                ...parsed,
                stats: { ...def.stats, ...(parsed.stats || {}) },
                matchHistory: Array.isArray(parsed.matchHistory) ? parsed.matchHistory.slice(0, 8) : []
            };
            // Old local callsigns are suggestions. Only a server acknowledgement grants ownership.
            if (!parsed.hasName && canonicalName(parsed.callsign) && parsed.callsign !== 'ZERO') {
                merged.suggestedName = canonicalName(parsed.callsign);
            }
            if (!parsed.hasName && !isGuestName(parsed.callsign)) merged.callsign = def.callsign;
            if (parsed.hasName) merged.callsign = canonicalName(parsed.callsign) || def.callsign;
            const preset = EMBLEM_PRESETS.find(em => em.id === merged.emblemId) || EMBLEM_PRESETS[0];
            merged.customPhotoDataUrl = safePortrait(merged.customPhotoDataUrl);
            if (merged.emblemId === 'custom' && merged.customPhotoDataUrl) {
                merged.avatarDataUrl = merged.customPhotoDataUrl;
            } else {
                merged.emblemId = preset.id;
                merged.avatarDataUrl = preset.svg;
            }
            delete merged.sourceAvatarDataUrl;
            if (!Number.isFinite(merged.xp) || (merged.xp === 2350 && (!merged.stats || (merged.stats.duels === 0 && merged.stats.clashes === 0)))) {
                merged.xp = 0;
            }
            merged.cropZoom = Math.max(1.0, Math.min(3.0, parseFloat(merged.cropZoom) || 1.0));
            merged.cropPanX = parseFloat(merged.cropPanX) || 0;
            merged.cropPanY = parseFloat(merged.cropPanY) || 0;
            try { localStorage.setItem('agy_profile_v1', JSON.stringify(merged)); } catch (_) {}
            return merged;
        }
    } catch (_) {}
    const fresh = createDefaultProfile();
    try { localStorage.setItem('agy_profile_v1', JSON.stringify(fresh)); } catch (_) {}
    return fresh;
}

export const playerProfile = loadPlayerProfile();

export function syncFooterProfileBadge() {
    const callEl = document.getElementById('footerCallsign');
    const tagEl = document.getElementById('footerTag');
    const titleEl = document.getElementById('footerTitle');
    const lvlEl = document.getElementById('footerLevel');
    const xpBarEl = document.getElementById('footerXpBar');
    const imgEl = document.getElementById('footerProfileImg');
    const { lvl, pct } = getProfileLevelAndXp(playerProfile.xp);

    if (callEl) callEl.textContent = playerProfile.callsign || 'ZERO';
    if (tagEl) tagEl.textContent = '#' + (playerProfile.tag || '5494');
    if (titleEl) titleEl.textContent = `« ${playerProfile.title || 'UNBROKEN'} »`;
    if (lvlEl) lvlEl.textContent = `LV. ${lvl}`;
    if (xpBarEl) xpBarEl.style.width = `${pct}%`;
    if (imgEl && playerProfile.avatarDataUrl) {
        imgEl.src = playerProfile.avatarDataUrl;
    }
}

export function savePlayerProfile() {
    let persisted = true;
    try {
        localStorage.setItem('agy_profile_v1', JSON.stringify(playerProfile));
        localStorage.setItem('agy_mp_name', playerProfile.callsign);
    } catch { persisted = false; }
    syncFooterProfileBadge();
    _callbacks.announcePresence?.();
    if (!persisted) _callbacks.toast?.('Storage full. Changes last this session.');
}

export function acceptPlayerName(name, registered) {
    if (name === playerProfile.callsign && registered === playerProfile.hasName) return;
    if (!registered && playerProfile.hasName) playerProfile.suggestedName = playerProfile.callsign;
    if (registered) playerProfile.suggestedName = '';
    playerProfile.callsign = name;
    playerProfile.hasName = registered;
    for (const id of ['profHeroCallsign', 'duelCallsign', 'sidebarSelfName']) {
        const node = document.getElementById(id);
        if (node) node.textContent = name;
    }
    savePlayerProfile();
}

if (typeof window !== 'undefined') window.getPlayerProfile = () => playerProfile;

let editor;
export function disposeProfile() {
    editor?.abort();
    editor = null;
}

function renderMatchHistoryHtml() {
    const history = Array.isArray(playerProfile.matchHistory) ? playerProfile.matchHistory.slice(0, 6) : [];
    if (history.length === 0) {
        return `<div class="prof-empty">No duels recorded yet.</div>`;
    }
    return history.map(m => {
        const won = Boolean(m && m.won);
        const oppAvatar = safePortrait(m?.oppAvatar, EMBLEM_PRESETS[1].svg);
        const oppName = escapeHtml(m?.oppName || 'CHALLENGER');
        const oppTag = escapeHtml(m?.oppTag || '0001');
        const score = escapeHtml(m?.score || (won ? '1 - 0' : '0 - 1'));
        const time = escapeHtml(m?.time || '');
        return `
            <div class="prof-match ${won ? 'win' : 'loss'}">
                <span class="prof-match-badge">${won ? 'WIN' : 'LOSS'}</span>
                <img class="prof-match-pic" src="${oppAvatar}" alt="">
                <div class="prof-match-opp">
                    <b>${oppName}</b>
                    <span>#${oppTag}</span>
                </div>
                <span class="prof-match-score">${score}</span>
                <span class="prof-match-time">${time}</span>
            </div>
        `;
    }).join('');
}

export function renderProfileModal(tab = 'identity') {
    disposeProfile();
    editor = new AbortController();
    const modalBody = document.getElementById('modalBody');
    document.getElementById('modalBox').classList.add('profile-clean');
    const s = playerProfile.stats || {};
    const wr = s.duels ? Math.round((s.wins / s.duels) * 100) : 0;
    const { lvl, curXp, maxXp, pct } = getProfileLevelAndXp(playerProfile.xp);
    const rankLabel = getRankLabel(playerProfile.elo);
    const eloVal = Number(playerProfile.elo) || 1200;
    const safeAvatar = safePortrait(playerProfile.avatarDataUrl, EMBLEM_PRESETS[0].svg);
    const safeCallsign = escapeHtml(playerProfile.callsign || 'ZERO');
    const safeTag = escapeHtml(playerProfile.tag || '5494');
    const safeTitle = escapeHtml(playerProfile.title || 'UNBROKEN');

    const tabContent = (tab === 'stats') ? `
        <div class="prof-stats-grid">
            <div class="prof-stat"><b>${s.duels || 0}</b><span>DUELS</span></div>
            <div class="prof-stat"><b>${wr}%</b><span>WIN RATE</span></div>
            <div class="prof-stat"><b>${s.clashes || 0}</b><span>CLASHES</span></div>
            <div class="prof-stat"><b>${s.kos || 0}</b><span>KOs</span></div>
            <div class="prof-stat"><b>${s.flawless || 0}</b><span>FLAWLESS</span></div>
            <div class="prof-stat"><b>${s.bestStreak || 0}</b><span>BEST STREAK</span></div>
        </div>
        <div class="prof-section">
            <div class="prof-label"><span>Recent matches</span></div>
            <div class="prof-history">${renderMatchHistoryHtml()}</div>
        </div>
    ` : `
        <div id="portraitError" role="alert"></div>
        ${portraitEditor()}
        <div class="profile-fields">
            <form id="playerNameForm" autocomplete="off">
                <label class="prof-label" for="profCallsignInput">Player name</label>
                <div class="name-row">
                    <div class="name-line">
                        <input id="profCallsignInput" placeholder="Choose a name" aria-describedby="nameHint nameOwnership"
                            type="text" maxlength="16" spellcheck="false" autocapitalize="off" autocorrect="off" enterkeyhint="done">
                        <button type="button" aria-label="Suggest a name" title="Suggest a name">
                            <svg viewBox="0 0 24 24" width="21" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                                <path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 3-2 4-3m4-6c1-2 2-3 4-3h3m-4 4 4-4-4-4"/>
                            </svg>
                        </button>
                    </div>
                    <button type="submit" class="profile-primary" disabled>Claim name</button>
                </div>
                <div class="name-status">
                    <output id="nameHint" for="profCallsignInput"></output>
                    <span id="nameOwnership">Keep site data to retain your name.</span>
                </div>
            </form>
            <section class="prof-section">
                <div class="prof-label"><span>Portrait</span>
                    <div>
                        <button id="btnReframe" hidden>Reframe</button>
                        <button id="btnQuickOpenUpload">Upload photo</button>
                    </div>
                </div>
                <div class="prof-emblem-row">
                    ${EMBLEM_PRESETS.map(em => `<button class="prof-emblem" data-emblem-id="${em.id}"
                        aria-label="${em.label}" title="${em.label}"><img src="${em.svg}" alt=""></button>`).join('')}
                    <button class="prof-emblem" data-emblem-id="custom" aria-label="My photo" hidden><img alt=""></button>
                </div>
            </section>
            <section class="prof-section">
                <div class="prof-label">Title</div>
                <div class="prof-title-grid">
                    ${COMBAT_TITLES.map(t => `<button class="prof-title-btn" data-prof-title="${t}"
                        aria-pressed="${t === playerProfile.title}">${TITLE_ICONS[t]}<span>${t}</span></button>`).join('')}
                </div>
            </section>
        </div>`;

    modalBody.innerHTML = `<div class="prof-shell">
        <header class="prof-header">
            <button class="prof-avatar" id="btnTogglePhotoStudio" aria-label="Edit portrait" title="Edit portrait">
                <img id="profAvatarImg" src="${safeAvatar}" alt="">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
                    <path d="M2 7h5l2-3h6l2 3h5v13H2z"/><circle cx="12" cy="13" r="4"/>
                </svg>
            </button>
            <div class="prof-meta">
                <div class="prof-name-line">
                    <span id="profHeroCallsign">${safeCallsign}</span>
                    <button id="btnCopyProfileTag" title="Copy player tag">#${safeTag}</button>
                </div>
                <div class="prof-rank-line">
                    <span id="profHeroTitle">${safeTitle}</span>
                    <span>${rankLabel} · ${eloVal} Elo</span>
                </div>
                <div class="prof-xp-line">
                    <span>Lv. ${lvl}</span>
                    <span class="prof-xp-bar"><span style="width:${pct}%"></span></span>
                    <span>${curXp.toLocaleString()} / ${maxXp.toLocaleString()} XP</span>
                </div>
            </div>
        </header>
        <div class="tabs prof-tabs" aria-label="Profile sections">
            <button class="tab" aria-pressed="${tab !== 'stats'}" data-prof-tab="identity">Identity</button>
            <button class="tab" aria-pressed="${tab === 'stats'}" data-prof-tab="stats">Combat record</button>
        </div>
        <div class="prof-content">${tabContent}</div>
    </div>`;
    bindProfileStudioEvents(modalBody, editor.signal);
}

function bindProfileStudioEvents(root, signal) {
    for (const button of root.querySelectorAll('[data-prof-tab]')) {
        button.addEventListener('click', () => {
            if (button.getAttribute('aria-pressed') === 'true') return;
            renderProfileModal(button.dataset.profTab);
            root.querySelector('.prof-tabs [aria-pressed=true]').focus({ preventScroll: true });
        });
    }
    root.querySelector('#btnCopyProfileTag').onclick = async () => {
        const tag = `${playerProfile.callsign}#${playerProfile.tag}`;
        try {
            await navigator.clipboard.writeText(tag);
            _callbacks.toast?.('Player tag copied');
        } catch { _callbacks.toast?.(tag); }
    };

    const form = root.querySelector('#playerNameForm');
    if (!form) {
        root.querySelector('#btnTogglePhotoStudio').onclick = () => {
            renderProfileModal();
            root.querySelector('#btnTogglePhotoStudio').click();
        };
        return;
    }
    bindNameEditor(form, playerProfile, CALLSIGN_POOL, signal);

    const tiles = root.querySelectorAll('[data-emblem-id]');
    function paintPortrait() {
        const custom = root.querySelector('[data-emblem-id="custom"]');
        const photo = safePortrait(playerProfile.customPhotoDataUrl);
        root.querySelector('#btnReframe').hidden = custom.hidden = !photo;
        if (photo) custom.querySelector('img').src = photo;
        else custom.querySelector('img').removeAttribute('src');
        for (const tile of tiles) tile.setAttribute('aria-pressed', String(tile.dataset.emblemId === playerProfile.emblemId));
        root.querySelector('#profAvatarImg').src = playerProfile.avatarDataUrl;
    }
    function selectPortrait(id) {
        const src = id === 'custom' ? playerProfile.customPhotoDataUrl : EMBLEM_PRESETS.find(mark => mark.id === id)?.svg;
        if (!src) return;
        playerProfile.emblemId = id;
        playerProfile.avatarDataUrl = src;
        paintPortrait();
        savePlayerProfile();
    }
    paintPortrait();
    for (const tile of tiles) tile.onclick = () => selectPortrait(tile.dataset.emblemId);
    bindPortrait(root.querySelector('.prof-shell'), playerProfile, data => {
        Object.assign(playerProfile, data);
        if (data.customPhotoDataUrl) selectPortrait('custom');
        else selectPortrait(playerProfile.emblemId === 'custom' ? 'kasa' : playerProfile.emblemId);
    }, signal);

    const titles = root.querySelectorAll('[data-prof-title]');
    for (const button of titles) {
        button.onclick = () => {
            playerProfile.title = button.dataset.profTitle;
            for (const item of titles) item.setAttribute('aria-pressed', String(button === item));
            root.querySelector('#profHeroTitle').textContent = playerProfile.title;
            savePlayerProfile();
        };
    }
}
