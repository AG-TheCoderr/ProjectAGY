import { EMBLEM_PRESETS } from './Emblems.js';
export { EMBLEM_PRESETS };

/**
 * ProfileStudio.js
 * Clean, minimalist 2-tab Operator Profile dossier (IDENTITY / STATS),
 * inline 128x128 photo cropper, and emblem/title selector.
 */

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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

let _callbacks = {
    toast: () => {},
    openModal: () => {},
    closeModal: () => {},
    enterGround: () => {},
    joinPrivateRoom: null,
    announcePresence: () => {},
    getOnlinePeers: () => new Map(),
    sendDirectChallenge: () => {}
};

export function configureProfileStudioCallbacks(cbs = {}) {
    _callbacks = { ..._callbacks, ...cbs };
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
    const savedLegacyName = localStorage.getItem('agy_mp_name');
    return {
        id: 'op_' + Math.random().toString(36).substring(2, 10),
        callsign: (savedLegacyName && savedLegacyName !== 'RONIN') ? savedLegacyName : 'ZERO',
        tag: '5494',
        title: 'UNBROKEN',
        accent: 'crimson',
        emblemId: 'oni',
        avatarDataUrl: EMBLEM_PRESETS[0].svg,
        sourceAvatarDataUrl: EMBLEM_PRESETS[0].svg,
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
            if (!merged.sourceAvatarDataUrl) {
                merged.sourceAvatarDataUrl = merged.avatarDataUrl || EMBLEM_PRESETS[0].svg;
            }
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
    try {
        localStorage.setItem('agy_profile_v1', JSON.stringify(playerProfile));
        localStorage.setItem('agy_mp_name', playerProfile.callsign);
    } catch (_) {}
    syncFooterProfileBadge();
    if (_callbacks.announcePresence) _callbacks.announcePresence();
}

if (typeof window !== 'undefined') {
    window.getPlayerProfile = () => playerProfile;
}

/* ================= CROPPER STATE ================= */
let _cropImg = null;
const _cropState = { zoom: 1.0, panX: 0, panY: 0, dragging: false, startX: 0, startY: 0 };
let _photoStudioOpen = false;
let _activeTab = 'identity';

// Kept as safe no-op exports for backward compatibility with MenuController callers.
export function stopProfileWebcam() {}
export function refreshOnlineDuelistsPane() {}

function syncZoomUiControls() {
    const zoomRange = document.getElementById('profileZoomRange');
    const zoomVal = document.getElementById('profileZoomVal');
    const z = Math.max(1.0, Math.min(3.0, _cropState.zoom || 1.0));
    const pct = Math.max(0, Math.min(100, Math.round(((z - 1.0) / 2.0) * 100)));
    if (zoomRange) {
        zoomRange.value = String(z);
        zoomRange.style.setProperty('--v', pct + '%');
    }
    if (zoomVal) {
        zoomVal.textContent = z.toFixed(2) + '×';
    }
}

function drawCropCanvas() {
    const canvas = document.getElementById('profileCropCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = '#090a0f';
    ctx.fillRect(0, 0, 128, 128);

    if (!_cropImg) return;
    const iw = _cropImg.naturalWidth || _cropImg.width || 128;
    const ih = _cropImg.naturalHeight || _cropImg.height || 128;
    const z = Math.max(1.0, Math.min(3.0, _cropState.zoom || 1.0));
    _cropState.zoom = z;

    const baseScale = Math.max(128 / iw, 128 / ih);
    const scale = baseScale * z;
    const dw = iw * scale;
    const dh = ih * scale;

    const maxPanX = Math.max(0, (dw - 128) * 0.5);
    const maxPanY = Math.max(0, (dh - 128) * 0.5);
    _cropState.panX = Math.max(-maxPanX, Math.min(maxPanX, _cropState.panX || 0));
    _cropState.panY = Math.max(-maxPanY, Math.min(maxPanY, _cropState.panY || 0));

    ctx.drawImage(_cropImg, (128 - dw) * 0.5 + _cropState.panX, (128 - dh) * 0.5 + _cropState.panY, dw, dh);
}

function commitCroppedAvatar() {
    const canvas = document.getElementById('profileCropCanvas');
    if (!canvas) return;
    let dataUrl = '';
    try {
        dataUrl = canvas.toDataURL('image/webp', 0.84);
        if (!dataUrl || !dataUrl.startsWith('data:image/webp') || dataUrl.length > 12000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        }
    } catch (_) {
        try { dataUrl = canvas.toDataURL('image/jpeg', 0.82); } catch (e) {}
    }
    if (!dataUrl) return;

    playerProfile.avatarDataUrl = dataUrl;
    if (playerProfile.sourceAvatarDataUrl && !playerProfile.sourceAvatarDataUrl.startsWith('data:image/svg+xml')) {
        playerProfile.customPhotoDataUrl = dataUrl;
        playerProfile.customPhotoSourceDataUrl = playerProfile.sourceAvatarDataUrl;
        playerProfile.emblemId = 'custom';
    }
    playerProfile.cropZoom = _cropState.zoom;
    playerProfile.cropPanX = _cropState.panX;
    playerProfile.cropPanY = _cropState.panY;
    const heroAvatar = document.getElementById('profAvatarImg');
    if (heroAvatar) heroAvatar.src = dataUrl;
    savePlayerProfile();
}

export function setNewProfileSourceImage(rawSrc, notifyMsg = 'Photo updated', emblemId = null) {
    if (!rawSrc) return;
    const isSvgPreset = rawSrc.startsWith('data:image/svg+xml');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
        let masterSrc = rawSrc;
        if (!isSvgPreset) {
            try {
                const iw = img.naturalWidth || img.width || 256;
                const ih = img.naturalHeight || img.height || 256;
                const ratio = Math.min(1, 256 / Math.max(iw, ih));
                const off = document.createElement('canvas');
                off.width = Math.max(128, Math.round(iw * ratio));
                off.height = Math.max(128, Math.round(ih * ratio));
                off.getContext('2d').drawImage(img, 0, 0, off.width, off.height);
                let encoded = off.toDataURL('image/webp', 0.86);
                if (!encoded || !encoded.startsWith('data:image/webp')) {
                    encoded = off.toDataURL('image/jpeg', 0.85);
                }
                if (encoded) masterSrc = encoded;
            } catch (_) {}
        }

        const masterImg = new Image();
        masterImg.crossOrigin = 'anonymous';
        masterImg.onload = () => {
            _cropImg = masterImg;
            _cropState.zoom = 1.0;
            _cropState.panX = 0;
            _cropState.panY = 0;
            playerProfile.sourceAvatarDataUrl = masterSrc;
            playerProfile.cropZoom = 1.0;
            playerProfile.cropPanX = 0;
            playerProfile.cropPanY = 0;
            if (emblemId) {
                playerProfile.emblemId = emblemId;
                playerProfile.avatarDataUrl = rawSrc;
            } else {
                playerProfile.emblemId = 'custom';
                playerProfile.customPhotoSourceDataUrl = masterSrc;
            }
            syncZoomUiControls();
            drawCropCanvas();
            if (!emblemId) {
                commitCroppedAvatar();
            } else {
                const heroAvatar = document.getElementById('profAvatarImg');
                if (heroAvatar) heroAvatar.src = rawSrc;
                savePlayerProfile();
            }
            document.querySelectorAll('.prof-emblem').forEach(tile => {
                tile.classList.toggle('active', tile.dataset.emblemId === playerProfile.emblemId);
            });
            if (notifyMsg && _callbacks.toast) _callbacks.toast(notifyMsg);
        };
        masterImg.src = masterSrc;
    };
    img.src = rawSrc;
}

function restoreCropperFromProfile() {
    const canvas = document.getElementById('profileCropCanvas');
    if (!canvas) return;
    const src = playerProfile.sourceAvatarDataUrl || playerProfile.avatarDataUrl || EMBLEM_PRESETS[0].svg;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
        _cropImg = img;
        _cropState.zoom = Math.max(1.0, Math.min(3.0, parseFloat(playerProfile.cropZoom) || 1.0));
        _cropState.panX = parseFloat(playerProfile.cropPanX) || 0;
        _cropState.panY = parseFloat(playerProfile.cropPanY) || 0;
        syncZoomUiControls();
        drawCropCanvas();
    };
    img.src = src;
}

function renderMatchHistoryHtml() {
    const history = Array.isArray(playerProfile.matchHistory) ? playerProfile.matchHistory.slice(0, 6) : [];
    if (history.length === 0) {
        return `<div class="prof-empty">No duels recorded yet.</div>`;
    }
    return history.map(m => {
        const won = Boolean(m && m.won);
        const oppAvatar = sanitizeAvatarSrc(m?.oppAvatar, EMBLEM_PRESETS[1].svg);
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

export function renderProfileModal(activeNav = _activeTab || 'identity') {
    const tab = (activeNav === 'stats') ? 'stats' : 'identity';
    _activeTab = tab;

    const modalBody = document.getElementById('modalBody');
    const modalBox = document.getElementById('modalBox');
    if (!modalBody) return;

    if (modalBox) {
        modalBox.classList.remove('narrow', 'profile-xl', 'profile-compact');
        modalBox.classList.add('profile-clean');
    }

    const s = playerProfile.stats || {};
    const wr = s.duels ? Math.round((s.wins / s.duels) * 100) : 0;
    const { lvl, curXp, maxXp, pct } = getProfileLevelAndXp(playerProfile.xp);
    const rankLabel = getRankLabel(playerProfile.elo);
    const eloVal = Number(playerProfile.elo) || 1200;
    const savedZoom = Math.max(1.0, Math.min(3.0, parseFloat(playerProfile.cropZoom) || 1.0));
    const savedZoomPct = Math.max(0, Math.min(100, Math.round(((savedZoom - 1.0) / 2.0) * 100)));

    const emblemList = EMBLEM_PRESETS.map(em => ({ ...em, isCustom: false }));
    const safeCustomPhoto = sanitizeAvatarSrc(playerProfile.customPhotoDataUrl, '');
    if (safeCustomPhoto) {
        emblemList[0] = { id: 'custom', label: 'Custom Photo', svg: safeCustomPhoto, isCustom: true };
    }
    const activeEmblemId = playerProfile.emblemId || (safeCustomPhoto ? 'custom' : 'oni');

    const safeAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, EMBLEM_PRESETS[0].svg);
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
            <div class="prof-label"><span>RECENT MATCHES</span></div>
            <div class="prof-history">${renderMatchHistoryHtml()}</div>
        </div>
    ` : `
        <div class="prof-crop-drawer ${_photoStudioOpen ? '' : 'hidden'}" id="profPhotoDrawer">
            <div class="prof-crop-box" id="cropBoxArea" title="Drag to pan · Scroll to zoom · Double-click to reset">
                <canvas id="profileCropCanvas" width="128" height="128"></canvas>
            </div>
            <div class="prof-crop-controls">
                <div class="prof-crop-btns">
                    <label class="btn small prof-upload-lbl">
                        UPLOAD IMAGE
                        <input id="profileFileInput" type="file" accept="image/*" hidden>
                    </label>
                    <button type="button" class="btn ghost small" id="btnResetCropZoom">RESET</button>
                    <button type="button" class="btn ghost small" id="btnClosePhotoDrawer">DONE</button>
                </div>
                <div class="prof-zoom-row">
                    <span>ZOOM</span>
                    <input id="profileZoomRange" type="range" min="1.0" max="3.0" step="0.02" value="${savedZoom}" style="--v:${savedZoomPct}%">
                    <span id="profileZoomVal">${savedZoom.toFixed(2)}×</span>
                </div>
                <div class="prof-crop-note">Drag to pan · Drop or paste image · Scroll to zoom</div>
            </div>
        </div>

        <div class="prof-section">
            <div class="prof-label"><span>CALLSIGN</span></div>
            <div class="prof-callsign-row">
                <input id="profCallsignInput" type="text" maxlength="16" value="${safeCallsign}" aria-label="Callsign">
                <button type="button" class="prof-reroll-btn" id="btnRerollCallsign" title="Roll new callsign and tag">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/></svg>
                    <span>REROLL</span>
                </button>
            </div>
        </div>

        <div class="prof-section">
            <div class="prof-label">
                <span>EMBLEM</span>
                <button type="button" class="prof-link-btn" id="btnQuickOpenUpload">+ UPLOAD PHOTO</button>
            </div>
            <div class="prof-emblem-row">
                ${emblemList.map(em => `
                    <button type="button" class="prof-emblem ${em.isCustom ? 'is-photo' : ''} ${activeEmblemId === em.id ? 'active' : ''}" data-emblem-id="${em.id}" title="${escapeHtml(em.label)}">
                        <img src="${em.svg}" alt="${escapeHtml(em.label)}">
                    </button>
                `).join('')}
            </div>
        </div>

        <div class="prof-section">
            <div class="prof-label"><span>TITLE</span></div>
            <div class="prof-title-grid">
                ${COMBAT_TITLES.map(t => `
                    <button type="button" class="prof-title-btn ${playerProfile.title === t ? 'active' : ''}" data-prof-title="${t}">
                        ${TITLE_ICONS[t] || ''}
                        <span>${t}</span>
                    </button>
                `).join('')}
            </div>
        </div>
    `;

    modalBody.innerHTML = `
        <div class="prof-shell">
            <header class="prof-header">
                <div class="prof-avatar-wrap">
                    <div class="prof-avatar-oct">
                        <img id="profAvatarImg" src="${safeAvatar}" alt="Avatar">
                    </div>
                    <button type="button" class="prof-edit-btn ${_photoStudioOpen ? 'active' : ''}" id="btnTogglePhotoStudio" title="Upload or crop photo">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                    </button>
                </div>
                <div class="prof-id-meta">
                    <div class="prof-name-line">
                        <span class="prof-name" id="profHeroCallsign">${safeCallsign}</span>
                        <button type="button" class="prof-tag-btn" id="btnCopyProfileTag" title="Copy Callsign#Tag">
                            <span id="profHeroTag">#${safeTag}</span>
                        </button>
                    </div>
                    <div class="prof-rank-line">
                        <span class="prof-title-pill" id="profHeroTitle">« ${safeTitle} »</span>
                        <span class="prof-rank-chip">${rankLabel} · ${eloVal} ELO</span>
                    </div>
                    <div class="prof-xp-line">
                        <span class="prof-lvl">LV. ${lvl}</span>
                        <div class="prof-xp-bar"><div class="prof-xp-fill" style="width:${pct}%"></div></div>
                        <span class="prof-xp-num">${curXp.toLocaleString()} / ${maxXp.toLocaleString()} XP</span>
                    </div>
                </div>
            </header>

            <div class="prof-tabs" role="tablist" aria-label="Profile Sections">
                <button type="button" role="tab" aria-selected="${tab === 'identity'}" class="prof-tab ${tab === 'identity' ? 'active' : ''}" data-prof-tab="identity">IDENTITY</button>
                <button type="button" role="tab" aria-selected="${tab === 'stats'}" class="prof-tab ${tab === 'stats' ? 'active' : ''}" data-prof-tab="stats">STATS</button>
            </div>

            <div class="prof-content">${tabContent}</div>
        </div>
    `;

    bindProfileStudioEvents();
    if (tab === 'identity' && _photoStudioOpen) {
        restoreCropperFromProfile();
    }
}

export function bindProfileStudioEvents() {
    const modalBody = document.getElementById('modalBody');
    if (!modalBody) return;

    modalBody.querySelectorAll('[data-prof-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            renderProfileModal(btn.dataset.profTab);
        });
    });

    const setDrawerOpen = (open) => {
        _photoStudioOpen = Boolean(open);
        if (_activeTab !== 'identity') {
            renderProfileModal('identity');
            return;
        }
        const drawer = document.getElementById('profPhotoDrawer');
        const pencil = document.getElementById('btnTogglePhotoStudio');
        if (drawer) drawer.classList.toggle('hidden', !_photoStudioOpen);
        if (pencil) pencil.classList.toggle('active', _photoStudioOpen);
        if (_photoStudioOpen) restoreCropperFromProfile();
    };

    const btnPencil = document.getElementById('btnTogglePhotoStudio');
    if (btnPencil) btnPencil.addEventListener('click', () => setDrawerOpen(!_photoStudioOpen));

    const btnQuickUp = document.getElementById('btnQuickOpenUpload');
    if (btnQuickUp) {
        btnQuickUp.addEventListener('click', () => {
            setDrawerOpen(true);
            const fi = document.getElementById('profileFileInput');
            if (fi) fi.click();
        });
    }

    const btnCloseDrawer = document.getElementById('btnClosePhotoDrawer');
    if (btnCloseDrawer) btnCloseDrawer.addEventListener('click', () => setDrawerOpen(false));

    const btnCopyTag = document.getElementById('btnCopyProfileTag');
    if (btnCopyTag) {
        btnCopyTag.addEventListener('click', () => {
            const fullId = `${playerProfile.callsign}#${playerProfile.tag}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(fullId).catch(() => {});
            }
            if (_callbacks.toast) _callbacks.toast(`Copied ${fullId}`);
        });
    }

    const fileInput = document.getElementById('profileFileInput');
    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (ev) => setNewProfileSourceImage(ev.target.result, 'Custom photo applied');
            reader.readAsDataURL(file);
        });
    }

    const resetZoomAndPan = () => {
        _cropState.zoom = 1.0;
        _cropState.panX = 0;
        _cropState.panY = 0;
        syncZoomUiControls();
        drawCropCanvas();
        commitCroppedAvatar();
    };

    const resetBtn = document.getElementById('btnResetCropZoom');
    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            resetZoomAndPan();
            if (_callbacks.toast) _callbacks.toast('Framing reset');
        });
    }

    const cropBox = document.getElementById('cropBoxArea');
    if (cropBox) {
        cropBox.addEventListener('dragover', (e) => e.preventDefault());
        cropBox.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (!file || !file.type.startsWith('image/')) return;
            const reader = new FileReader();
            reader.onload = (ev) => setNewProfileSourceImage(ev.target.result, 'Photo loaded');
            reader.readAsDataURL(file);
        });
        cropBox.addEventListener('dblclick', resetZoomAndPan);
        cropBox.addEventListener('wheel', (e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.08 : -0.08;
            _cropState.zoom = Math.max(1.0, Math.min(3.0, Math.round(((_cropState.zoom || 1.0) + delta) * 100) / 100));
            syncZoomUiControls();
            drawCropCanvas();
            commitCroppedAvatar();
        }, { passive: false });
        cropBox.addEventListener('pointerdown', (e) => {
            _cropState.dragging = true;
            _cropState.startX = e.clientX - _cropState.panX;
            _cropState.startY = e.clientY - _cropState.panY;
            try { cropBox.setPointerCapture(e.pointerId); } catch (_) {}
        });
        cropBox.addEventListener('pointermove', (e) => {
            if (!_cropState.dragging) return;
            _cropState.panX = e.clientX - _cropState.startX;
            _cropState.panY = e.clientY - _cropState.startY;
            drawCropCanvas();
        });
        const finishPan = () => {
            if (_cropState.dragging) {
                _cropState.dragging = false;
                commitCroppedAvatar();
            }
        };
        cropBox.addEventListener('pointerup', finishPan);
        cropBox.addEventListener('pointercancel', finishPan);
    }

    const zoomRange = document.getElementById('profileZoomRange');
    if (zoomRange) {
        zoomRange.addEventListener('input', (e) => {
            e.stopPropagation();
            _cropState.zoom = Math.max(1.0, Math.min(3.0, parseFloat(e.target.value) || 1.0));
            syncZoomUiControls();
            drawCropCanvas();
            commitCroppedAvatar();
        });
    }

    modalBody.querySelectorAll('[data-emblem-id]').forEach(btn => {
        btn.addEventListener('click', () => {
            const emId = btn.dataset.emblemId;
            if (emId === 'custom' && playerProfile.customPhotoDataUrl) {
                playerProfile.emblemId = 'custom';
                playerProfile.avatarDataUrl = playerProfile.customPhotoDataUrl;
                playerProfile.sourceAvatarDataUrl = playerProfile.customPhotoSourceDataUrl || playerProfile.customPhotoDataUrl;
                const heroAvatar = document.getElementById('profAvatarImg');
                if (heroAvatar) heroAvatar.src = playerProfile.avatarDataUrl;
                if (_photoStudioOpen) restoreCropperFromProfile();
                savePlayerProfile();
                modalBody.querySelectorAll('.prof-emblem').forEach(b => b.classList.toggle('active', b.dataset.emblemId === 'custom'));
                if (_callbacks.toast) _callbacks.toast('Equipped Custom Photo');
                return;
            }
            const found = EMBLEM_PRESETS.find(em => em.id === emId);
            if (found) {
                setNewProfileSourceImage(found.svg, `Emblem: ${found.label}`, found.id);
            }
        });
    });

    const callInput = document.getElementById('profCallsignInput');
    const heroCall = document.getElementById('profHeroCallsign');
    const heroTag = document.getElementById('profHeroTag');

    if (callInput) {
        callInput.addEventListener('input', (e) => {
            const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
            playerProfile.callsign = clean || 'ZERO';
            if (heroCall) heroCall.textContent = playerProfile.callsign;
            savePlayerProfile();
        });
    }

    const rerollBtn = document.getElementById('btnRerollCallsign');
    if (rerollBtn) {
        rerollBtn.addEventListener('click', () => {
            const nextName = CALLSIGN_POOL[Math.floor(Math.random() * CALLSIGN_POOL.length)];
            const nextTag = String(Math.floor(1000 + Math.random() * 9000));
            playerProfile.callsign = nextName;
            playerProfile.tag = nextTag;
            if (callInput) callInput.value = nextName;
            if (heroCall) heroCall.textContent = nextName;
            if (heroTag) heroTag.textContent = '#' + nextTag;
            savePlayerProfile();
            if (_callbacks.toast) _callbacks.toast(`${nextName}#${nextTag}`);
        });
    }

    modalBody.querySelectorAll('[data-prof-title]').forEach(btn => {
        btn.addEventListener('click', () => {
            playerProfile.title = btn.dataset.profTitle;
            savePlayerProfile();
            modalBody.querySelectorAll('[data-prof-title]').forEach(b => b.classList.toggle('active', b === btn));
            const heroTitle = document.getElementById('profHeroTitle');
            if (heroTitle) heroTitle.textContent = `« ${playerProfile.title} »`;
            if (_callbacks.toast) _callbacks.toast(`Title: « ${playerProfile.title} »`);
        });
    });
}
