/**
 * ProfileStudio.js
 * Modular Operator Profile Dossier, Non-Destructive 128x128 Photo Cropper Studio,
 * and Cyber-Samurai SVG Emblem / Title Library.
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

export const EMBLEM_PRESETS = [
    {
        id: 'oni',
        label: 'Crimson Oni',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%23090a0e'/><path d='M26 20 L46 44 L24 54 Z' fill='%23ff2828'/><path d='M102 20 L82 44 L104 54 Z' fill='%23ff2828'/><path d='M30 44 L64 32 L98 44 L92 92 L64 112 L36 92 Z' fill='%2311080a' stroke='%23ff2828' stroke-width='5.5' stroke-linejoin='round'/><polygon points='40,60 58,68 42,74' fill='%23ffbe26'/><polygon points='88,60 70,68 86,74' fill='%23ffbe26'/><polyline points='44,90 54,82 64,90 74,82 84,90' fill='none' stroke='%23ffffff' stroke-width='4.5' stroke-linecap='round' stroke-linejoin='round'/></svg>`
    },
    {
        id: 'kasa',
        label: 'Ronin Kasa',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%23090c12'/><polygon points='16,60 64,26 112,60' fill='%230d1824' stroke='%232bd9ff' stroke-width='4.5' stroke-linejoin='round'/><ellipse cx='64' cy='60' rx='46' ry='10' fill='%230a121c' stroke='%232bd9ff' stroke-width='3.5'/><path d='M44 68 L84 68 L76 98 C70 104 58 104 52 98 Z' fill='none' stroke='%23dff8ff' stroke-width='3.5'/><line x1='48' y1='82' x2='80' y2='82' stroke='%232bd9ff' stroke-width='3.5'/></svg>`
    },
    {
        id: 'kitsune',
        label: 'Void Kitsune',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%230b0912'/><polygon points='28,18 54,44 32,62' fill='%231a112e' stroke='%239b5cff' stroke-width='4' stroke-linejoin='round'/><polygon points='100,18 74,44 96,62' fill='%231a112e' stroke='%239b5cff' stroke-width='4' stroke-linejoin='round'/><polygon points='32,52 64,38 96,52 64,110' fill='%23130d22' stroke='%239b5cff' stroke-width='4.5' stroke-linejoin='round'/><polygon points='44,64 57,70 46,74' fill='%232bd9ff'/><polygon points='84,64 71,70 82,74' fill='%232bd9ff'/><polygon points='58,96 64,106 70,96' fill='%239b5cff'/></svg>`
    },
    {
        id: 'lotus',
        label: 'Golden Shuriken',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%230c0a08'/><circle cx='64' cy='64' r='40' fill='%231c1408' stroke='%23ffb82e' stroke-width='4.5'/><path d='M64 20 L75 53 L108 64 L75 75 L64 108 L53 75 L20 64 L53 53 Z' fill='%23ffc43b' stroke='%23ffe699' stroke-width='2.5' stroke-linejoin='round'/><circle cx='64' cy='64' r='8' fill='%23140e05' stroke='%23ffc43b' stroke-width='3'/></svg>`
    },
    {
        id: 'raijin',
        label: 'Storm Volt',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%23080d14'/><polygon points='72,16 34,68 62,68 50,112 94,58 66,58' fill='%235ee3ff' stroke='%23ffffff' stroke-width='3' stroke-linejoin='round'/></svg>`
    },
    {
        id: 'samurai',
        label: 'Vanguard Shield',
        svg: `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'><rect width='128' height='128' rx='16' fill='%230b090b'/><path d='M30 30 L98 30 L94 78 L64 110 L34 78 Z' fill='%23140c0e' stroke='%23ff2828' stroke-width='5' stroke-linejoin='round'/><rect x='36' y='50' width='56' height='13' rx='3' fill='%23ff2828'/></svg>`
    }
];

export const BANNER_SUNSET_SVG = `data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 520' preserveAspectRatio='xMidYMid slice'><defs><linearGradient id='sky' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='%23120914'/><stop offset='0.3' stop-color='%233d1318'/><stop offset='0.58' stop-color='%23a6361c'/><stop offset='0.75' stop-color='%23ff8c3b'/><stop offset='1' stop-color='%23141018'/></linearGradient><radialGradient id='sun' cx='0.28' cy='0.56' r='0.35'><stop offset='0' stop-color='%23fff6d6'/><stop offset='0.35' stop-color='%23ff9e42' stop-opacity='0.85'/><stop offset='1' stop-color='%23ff3b1f' stop-opacity='0'/></radialGradient><linearGradient id='lake' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='%232c2430'/><stop offset='0.4' stop-color='%23161822'/><stop offset='1' stop-color='%2307080c'/></linearGradient></defs><rect width='240' height='520' fill='url(%23sky)'/><circle cx='68' cy='288' r='78' fill='url(%23sun)'/><circle cx='68' cy='288' r='16' fill='%23fff7dc'/><path d='M0 315 L45 270 L95 295 L155 245 L240 285 L240 345 L0 345 Z' fill='%23261319' opacity='0.85'/><path d='M138 285 L138 205 L146 185 L154 205 L154 160 L162 130 L170 160 L170 112 L177 82 L184 112 L184 148 L194 125 L202 148 L202 190 L214 172 L222 195 L222 290 Z' fill='%23140b10'/><rect x='174' y='135' width='4' height='12' fill='%23ff9d47' opacity='0.9'/><rect x='160' y='185' width='3' height='10' fill='%23ff7b38' opacity='0.8'/><path d='M0 336 L240 336 L240 520 L0 520 Z' fill='url(%23lake)'/><ellipse cx='72' cy='352' rx='38' ry='3' fill='%23ffae52' opacity='0.55'/><ellipse cx='72' cy='366' rx='28' ry='2.5' fill='%23ff823a' opacity='0.45'/><ellipse cx='72' cy='382' rx='18' ry='2' fill='%23ff5e2b' opacity='0.35'/><path d='M0 325 L78 308 L135 332 L0 342 Z' fill='%23110c12'/><path d='M95 405 L165 375 L240 390 L240 520 L0 520 L0 435 Z' fill='%230c0b10'/><path d='M12 8 L36 8 M12 8 L12 32' stroke='%23ff2e2e' stroke-width='2.5' fill='none'/><path d='M228 8 L204 8 M228 8 L228 32' stroke='%23ff2e2e' stroke-width='2.5' fill='none'/><path d='M12 512 L36 512 M12 512 L12 488' stroke='%23ff2e2e' stroke-width='2.5' fill='none'/><path d='M228 512 L204 512 M228 512 L228 488' stroke='%23ff2e2e' stroke-width='2.5' fill='none'/></svg>`;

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
    const rndName = 'ZERO';
    const rndTag = '5494';
    const savedLegacyName = localStorage.getItem('agy_mp_name');
    return {
        id: 'op_' + Math.random().toString(36).substring(2, 10),
        callsign: (savedLegacyName && savedLegacyName !== 'RONIN') ? savedLegacyName : rndName,
        tag: rndTag,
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

window.getPlayerProfile = () => playerProfile;

/* ================= CROPPER & WEBCAM STUDIO STATE ================= */
let _cropImg = null;
let _cropState = { zoom: 1.0, panX: 0, panY: 0, dragging: false, startX: 0, startY: 0 };
let _webcamStream = null;
let _webcamReqGen = 0;
let _profileCompactMode = false;
let _photoStudioOpen = false;
let _activeProfileNav = 'profile';

export function stopProfileWebcam() {
    _webcamReqGen++;
    if (_webcamStream) {
        try {
            _webcamStream.getTracks().forEach(t => t.stop());
        } catch (_) {}
        _webcamStream = null;
    }
    const videoEl = typeof document !== 'undefined' ? document.getElementById('profileWebcamVideo') : null;
    if (videoEl) {
        try { videoEl.srcObject = null; } catch (_) {}
        videoEl.style.display = 'none';
    }
    const webcamBtn = typeof document !== 'undefined' ? document.getElementById('btnWebcamToggle') : null;
    if (webcamBtn) webcamBtn.textContent = '📷 WEBCAM SELFIE';
}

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

    const dx = (128 - dw) * 0.5 + _cropState.panX;
    const dy = (128 - dh) * 0.5 + _cropState.panY;

    ctx.drawImage(_cropImg, dx, dy, dw, dh);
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
    if (dataUrl) {
        playerProfile.avatarDataUrl = dataUrl;
        if (playerProfile.sourceAvatarDataUrl && !playerProfile.sourceAvatarDataUrl.startsWith('data:image/svg+xml')) {
            playerProfile.customPhotoDataUrl = dataUrl;
            playerProfile.customPhotoSourceDataUrl = playerProfile.sourceAvatarDataUrl;
            playerProfile.emblemId = 'custom';
        }
        playerProfile.cropZoom = _cropState.zoom;
        playerProfile.cropPanX = _cropState.panX;
        playerProfile.cropPanY = _cropState.panY;
        const heroAvatar = document.getElementById('p3MainAvatarImg');
        if (heroAvatar) heroAvatar.src = dataUrl;
        savePlayerProfile();
    }
}

export function setNewProfileSourceImage(rawSrc, notifyMsg = 'Photo loaded — drag or zoom to frame', emblemId = null) {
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
                const maxDim = 256;
                const ratio = Math.min(1, maxDim / Math.max(iw, ih));
                const mw = Math.max(128, Math.round(iw * ratio));
                const mh = Math.max(128, Math.round(ih * ratio));
                const off = document.createElement('canvas');
                off.width = mw;
                off.height = mh;
                const octx = off.getContext('2d');
                octx.drawImage(img, 0, 0, mw, mh);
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
                const heroAvatar = document.getElementById('p3MainAvatarImg');
                if (heroAvatar) heroAvatar.src = rawSrc;
                savePlayerProfile();
            }
            document.querySelectorAll('.p3-emblem-tile').forEach(tile => {
                tile.classList.toggle('active', tile.dataset.emblemId === playerProfile.emblemId);
            });
            if (notifyMsg && _callbacks.toast) _callbacks.toast(notifyMsg);
        };
        masterImg.src = masterSrc;
    };
    img.src = rawSrc;
}

function restoreCropperFromProfile() {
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

export function refreshOnlineDuelistsPane() {
    const container = document.getElementById('onlineDuelistsList');
    if (!container) return;

    const onlinePeers = _callbacks.getOnlinePeers ? _callbacks.getOnlinePeers() : new Map();
    const peers = Array.from(onlinePeers.values());
    const safeMyAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, EMBLEM_PRESETS[0].svg);
    const safeMyCallsign = escapeHtml(playerProfile.callsign || 'RONIN');
    const safeMyTag = escapeHtml(playerProfile.tag || '0001');
    const safeMyTitle = escapeHtml(playerProfile.title || 'ASHEN BLADE');
    const myCard = `
        <div class="duelist-row" style="border-color:rgba(43,238,121,0.35);background:rgba(43,238,121,0.05)">
            <div class="duelist-left">
                <img class="duelist-pic" src="${safeMyAvatar}" style="border-color:#2bee79">
                <div>
                    <div style="font-weight:700;font-size:14px;color:#fff">${safeMyCallsign} <span class="mono dim" style="font-size:11px">#${safeMyTag}</span> <span class="mono" style="font-size:10px;color:#2bee79;margin-left:6px">● YOU</span></div>
                    <div class="mono" style="font-size:10.5px;color:var(--accent)">« ${safeMyTitle} » · ${Number(playerProfile.elo) || 1000} ELO</div>
                </div>
            </div>
            <span class="mono" style="font-size:10.5px;color:#2bee79;letter-spacing:.15em">ONLINE // READY</span>
        </div>
    `;

    const peerRows = peers.map(p => {
        const pic = sanitizeAvatarSrc(p.avatar, EMBLEM_PRESETS[0].svg);
        const safeName = escapeHtml(p.name || 'CHALLENGER');
        const safeTag = escapeHtml(p.tag || '0001');
        const safeTitle = escapeHtml(p.title || 'ASHEN BLADE');
        const safeStatus = escapeHtml(p.status || 'IN LOBBY');
        const safeId = escapeHtml(p.id || '');
        const isHosting = Boolean(p.roomCode || (p.status && p.status.includes('HOSTING')));
        const isBusy = !isHosting && (p.status === 'IN DUEL' || p.status === 'IN ROOM');
        const btnLabel = isHosting ? 'JOIN DUEL →' : (isBusy ? safeStatus : 'CHALLENGE ⚔️');
        return `
            <div class="duelist-row">
                <div class="duelist-left">
                    <img class="duelist-pic" src="${pic}">
                    <div>
                        <div style="font-weight:700;font-size:14px;color:#fff">${safeName} <span class="mono dim" style="font-size:11px">#${safeTag}</span></div>
                        <div class="mono dim" style="font-size:10.5px">« ${safeTitle} » · <span style="color:#2bd9ff">${safeStatus}</span></div>
                    </div>
                </div>
                <button class="btn small" data-challenge-id="${safeId}" ${isBusy ? 'disabled' : ''}>${btnLabel}</button>
            </div>
        `;
    }).join('');

    const emptyNote = peers.length === 0
        ? `<p class="modal-note" style="margin-top:10px">Open another browser tab/window or connect to the WebSocket server (:8080) to see live challengers appear here automatically.</p>`
        : '';

    container.innerHTML = myCard + peerRows + emptyNote;

    container.querySelectorAll('[data-challenge-id]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.disabled) return;
            const p = onlinePeers.get(btn.dataset.challengeId);
            if (!p) return;
            if (p.roomCode) {
                if (typeof _callbacks.joinPrivateRoom === 'function') {
                    _callbacks.joinPrivateRoom(p.roomCode);
                } else {
                    if (_callbacks.closeModal) _callbacks.closeModal();
                    if (_callbacks.enterGround) {
                        _callbacks.enterGround({
                            enabled: true,
                            mode: 'join',
                            roomCode: p.roomCode,
                            transport: localStorage.getItem('agy_mp_transport') || 'auto',
                            playerName: playerProfile.callsign,
                            playerTag: playerProfile.tag,
                            playerTitle: playerProfile.title,
                            playerAccent: playerProfile.accent,
                            playerAvatar: playerProfile.avatarDataUrl
                        });
                    }
                }
            } else if (_callbacks.sendDirectChallenge) {
                _callbacks.sendDirectChallenge(p);
            }
        });
    });
}

export function renderProfileModal(activeNav = _activeProfileNav || 'profile') {
    _activeProfileNav = activeNav;
    const modalBody = document.getElementById('modalBody');
    const modalBox = document.getElementById('modalBox');
    if (!modalBody) return;

    if (modalBox) {
        modalBox.classList.remove('narrow');
        modalBox.classList.toggle('profile-xl', !_profileCompactMode);
        modalBox.classList.toggle('profile-compact', _profileCompactMode);
    }

    const s = playerProfile.stats;
    const wr = s.duels ? Math.round((s.wins / s.duels) * 100) : 0;
    const { lvl, curXp, maxXp, pct } = getProfileLevelAndXp(playerProfile.xp);
    const onlinePeers = _callbacks.getOnlinePeers ? _callbacks.getOnlinePeers() : new Map();
    const onlineCount = onlinePeers.size + 1;
    const savedZoom = Math.max(1.0, Math.min(3.0, parseFloat(playerProfile.cropZoom) || 1.0));
    const savedZoomPct = Math.max(0, Math.min(100, Math.round(((savedZoom - 1.0) / 2.0) * 100)));
    const showPhotoDrawer = _photoStudioOpen || activeNav === 'customize';

    const emblemList = EMBLEM_PRESETS.map(em => ({ ...em, isCustom: false }));
    const safeCustomPhoto = sanitizeAvatarSrc(playerProfile.customPhotoDataUrl, '');
    if (safeCustomPhoto) {
        emblemList[0] = {
            id: 'custom',
            label: 'Custom Photo',
            svg: safeCustomPhoto,
            isCustom: true
        };
    }
    const activeEmblemId = playerProfile.emblemId || (safeCustomPhoto ? 'custom' : 'oni');

    const safeProfileAvatar = sanitizeAvatarSrc(playerProfile.avatarDataUrl, EMBLEM_PRESETS[0].svg);
    const safeProfileCallsign = escapeHtml(playerProfile.callsign || 'RONIN');
    const safeProfileTag = escapeHtml(playerProfile.tag || '0001');
    const safeProfileTitle = escapeHtml(playerProfile.title || 'ASHEN BLADE');

    if (_profileCompactMode) {
        modalBody.innerHTML = `
            <div style="display:flex;flex-direction:column;gap:14px">
                <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,.08);padding-bottom:8px">
                    <span class="mono dim" style="font-size:10.5px;letter-spacing:.2em">COMPACT VERSION // QUICK DOSSIER</span>
                    <button type="button" class="btn ghost small" id="btnToggleCompactProfile" style="padding:4px 10px;font-size:10px">◱ EXPAND FULL VIEW</button>
                </div>

                <div class="p3-hero-row">
                    <div class="p3-avatar-box" style="width:84px;height:84px">
                        <div class="p3-avatar-octagon">
                            <img id="p3MainAvatarImg" src="${safeProfileAvatar}" alt="Avatar">
                        </div>
                        <button type="button" class="p3-pencil-btn ${showPhotoDrawer ? 'active' : ''}" id="btnTogglePhotoStudio" title="Upload or Crop Custom Photo">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                        </button>
                    </div>
                    <div class="p3-hero-info">
                        <div class="p3-hero-name" id="p3HeroCallsign">${safeProfileCallsign}</div>
                        <div class="p3-hero-meta">
                            <button type="button" class="p3-tag-copy" id="btnCopyProfileTag" title="Copy Callsign#Tag">
                                <span id="p3HeroTag">#${safeProfileTag}</span>
                                <span class="profile-d-badge">D</span>
                            </button>
                            <span class="p3-lvl-text">LV. ${lvl}</span>
                        </div>
                        <div class="p3-xp-row">
                            <div class="p3-xp-bar"><div class="p3-xp-fill" style="width:${pct}%"></div></div>
                            <span class="p3-xp-num">${curXp.toLocaleString()} / ${maxXp.toLocaleString()} XP</span>
                        </div>
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:8px;margin-top:4px">
                    <button type="button" class="p3-nav-btn" data-compact-jump="profile" style="justify-content:center;height:38px;font-size:11.5px">
                        <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2.2c-4.2 0-7.8 2.1-7.8 4.8v1.5h15.6V19c0-2.7-3.6-4.8-7.8-4.8z"/></svg>
                        <span>PROFILE</span>
                    </button>
                    <button type="button" class="p3-nav-btn" data-compact-jump="stats" style="justify-content:center;height:38px;font-size:11.5px">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>
                        <span>STATS</span>
                    </button>
                    <button type="button" class="p3-nav-btn" data-compact-jump="settings" style="justify-content:center;height:38px;font-size:11.5px">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                        <span>SETTINGS</span>
                    </button>
                </div>
            </div>
        `;
        bindProfileStudioEvents();
        return;
    }

    const photoDrawerHtml = `
        <div class="p3-crop-drawer ${showPhotoDrawer ? '' : 'hidden'}" id="p3PhotoStudioDrawer">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
                <span class="mono" style="font-size:10.5px;color:var(--accent);letter-spacing:.18em;font-weight:700">CUSTOM PHOTO &amp; CROPPER STUDIO (128×128)</span>
                <button type="button" class="btn ghost small" id="btnClosePhotoDrawer" style="padding:3px 9px;font-size:10px">DONE ✓</button>
            </div>
            <div class="prof-hero">
                <div class="crop-stage-wrap">
                    <div class="crop-canvas-box" id="cropBoxArea" title="Drag to pan · Scroll wheel to zoom · Double-click to reset">
                        <canvas id="profileCropCanvas" width="128" height="128"></canvas>
                        <video id="profileWebcamVideo" autoplay playsinline muted style="display:none;position:absolute;inset:0;width:100%;height:100%;object-fit:cover"></video>
                    </div>
                    <div style="display:flex;align-items:center;justify-content:space-between;width:128px">
                        <span class="crop-hint" id="profileZoomVal" style="color:var(--accent);font-weight:700">${savedZoom.toFixed(2)}×</span>
                        <button type="button" id="btnResetCropZoom" class="mono" style="background:none;border:none;color:var(--dim);font-size:9.5px;letter-spacing:.12em;cursor:pointer;padding:0;text-decoration:underline" title="Reset Zoom &amp; Center">RESET</button>
                    </div>
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;width:128px">
                        <span class="mono dim" style="font-size:10px">ZOOM</span>
                        <input id="profileZoomRange" type="range" min="1.0" max="3.0" step="0.02" value="${savedZoom}" style="--v:${savedZoomPct}%">
                    </div>
                </div>
                <div style="display:flex;flex-direction:column;gap:10px;min-width:0">
                    <div style="display:flex;flex-wrap:wrap;gap:8px">
                        <label class="btn small" style="cursor:pointer;display:inline-flex;align-items:center;gap:6px">
                            📁 UPLOAD PHOTO
                            <input id="profileFileInput" type="file" accept="image/*" style="display:none">
                        </label>
                        <button type="button" class="btn ghost small" id="btnWebcamToggle">📷 WEBCAM SELFIE</button>
                    </div>
                    <p class="modal-note" style="margin:0;font-size:11.5px;line-height:1.55">
                        Upload any photo (<span class="mono" style="color:#fff">JPG / PNG / WEBP</span>), drag &amp; drop onto the box, or press <kbd>CTRL+V</kbd> to paste. Use the Zoom slider or mouse wheel to frame your face cleanly!
                    </p>
                </div>
            </div>
        </div>
    `;

    const centerContentHtml = (activeNav === 'stats') ? `
        <div class="p3-divider"></div>
        <div style="display:flex;align-items:center;justify-content:space-between;background:rgba(255,255,255,0.03);border:1px solid var(--line-soft);padding:10px 14px;border-radius:6px;margin-bottom:10px">
            <div>
                <div class="mono" style="font-size:10px;color:var(--gold);letter-spacing:.2em">RANK TIER // ${getRankLabel(playerProfile.elo)}</div>
                <div style="font-size:16px;font-weight:800;letter-spacing:.12em;color:#fff;margin-top:2px">LEVEL ${String(lvl).padStart(2, '0')} · <span style="color:var(--accent)">${Number(playerProfile.elo) || 1200} ELO</span></div>
            </div>
            <span class="mono" style="font-size:11px;color:#2bee79;letter-spacing:.14em">${onlineCount} ONLINE</span>
        </div>
        <div class="stat-grid" style="gap:8px">
            <div class="stat" style="padding:10px 12px"><b>${s.duels || 0}</b><span>TOTAL DUELS</span></div>
            <div class="stat" style="padding:10px 12px"><b>${wr}%</b><span>WIN RATE</span></div>
            <div class="stat" style="padding:10px 12px"><b>${s.clashes || 0}</b><span>SWORD CLASHES</span></div>
            <div class="stat" style="padding:10px 12px"><b>${s.kos || 0}</b><span>KNOCKOUTS</span></div>
            <div class="stat" style="padding:10px 12px"><b>${s.flawless || 0}</b><span>FLAWLESS ROUNDS</span></div>
            <div class="stat" style="padding:10px 12px"><b>${s.bestStreak || 0}</b><span>BEST WIN STREAK</span></div>
        </div>
        <div style="margin-top:12px">
            <div class="p3-sec-label"><span>LIVE ONLINE DUELISTS (${onlineCount})</span></div>
            <div id="onlineDuelistsList"></div>
        </div>
    ` : `
        ${photoDrawerHtml}

        <div class="p3-divider"></div>

        <!-- CALLSIGN ROW -->
        <div>
            <div class="p3-sec-label"><span>CALLSIGN</span></div>
            <div class="p3-callsign-row">
                <div class="p3-input-group">
                    <input id="profCallsignInput" type="text" maxlength="16" value="${safeProfileCallsign}" aria-label="Callsign">
                    <button type="button" class="p3-dice-inline" id="btnInlineDice" title="Randomize Callsign">
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>
                    </button>
                </div>
                <span class="mono dim" id="profTagDisplay" style="font-size:13.5px;letter-spacing:.1em;padding:0 6px">#${safeProfileTag}</span>
                <button type="button" class="p3-reroll-btn" id="btnRerollCallsign" title="Roll New Callsign &amp; Tag">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/></svg>
                    <span>REROLL</span>
                </button>
            </div>
        </div>

        <div class="p3-divider"></div>

        <!-- EMBLEM CAROUSEL ROW -->
        <div>
            <div class="p3-sec-label">
                <span>EMBLEM</span>
                <button type="button" class="mono" id="btnQuickOpenUpload" style="background:none;border:none;color:var(--accent);font-size:10px;letter-spacing:.14em;cursor:pointer;padding:0">+ UPLOAD CUSTOM PHOTO</button>
            </div>
            <div class="p3-emblem-carousel">
                <button type="button" class="p3-carr-arrow" id="btnEmblemPrev" aria-label="Previous Emblem">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="15 18 9 12 15 6"/></svg>
                </button>
                <div class="p3-emblem-slots">
                    ${emblemList.map(em => `
                        <button type="button" class="p3-emblem-tile ${em.isCustom ? 'is-photo' : ''} ${activeEmblemId === em.id ? 'active' : ''}" data-emblem-id="${em.id}" title="${em.label}">
                            <img src="${em.svg}" alt="${em.label}">
                        </button>
                    `).join('')}
                </div>
                <button type="button" class="p3-carr-arrow" id="btnEmblemNext" aria-label="Next Emblem">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
                </button>
            </div>
        </div>

        <div class="p3-divider"></div>

        <!-- TITLE 4x2 ICON GRID -->
        <div>
            <div class="p3-sec-label"><span>TITLE</span></div>
            <div class="p3-title-grid">
                ${COMBAT_TITLES.map(t => `
                    <button type="button" class="p3-title-card ${playerProfile.title === t ? 'active' : ''}" data-prof-title="${t}" title="${t}">
                        ${TITLE_ICONS[t] || ''}
                        <span>${t}</span>
                    </button>
                `).join('')}
            </div>
        </div>
    `;

    modalBody.innerHTML = `
        <div class="p3-shell">
            <nav class="p3-sidebar" aria-label="Profile Navigation">
                <button type="button" class="p3-nav-btn ${activeNav === 'profile' ? 'active' : ''}" data-p3-nav="profile">
                    <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2.2c-4.2 0-7.8 2.1-7.8 4.8v1.5h15.6V19c0-2.7-3.6-4.8-7.8-4.8z"/></svg>
                    <span>PROFILE</span>
                </button>
                <button type="button" class="p3-nav-btn ${activeNav === 'customize' ? 'active' : ''}" data-p3-nav="customize">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 4l3 4h8l3-4v9c0 5-7 8-7 8s-7-3-7-8V4z"/><path d="M9 12h1.5M13.5 12H15"/></svg>
                    <span>CUSTOMIZE</span>
                </button>
                <button type="button" class="p3-nav-btn ${activeNav === 'stats' ? 'active' : ''}" data-p3-nav="stats">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M18 20V10M12 20V4M6 20v-6"/></svg>
                    <span>STATS</span>
                </button>
                <button type="button" class="p3-nav-btn" data-p3-nav="settings">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                    <span>SETTINGS</span>
                </button>
            </nav>

            <div class="p3-center">
                <div>
                    <div class="p3-hero-row">
                        <div class="p3-avatar-box">
                            <div class="p3-avatar-octagon">
                                <img id="p3MainAvatarImg" src="${safeProfileAvatar}" alt="Operator Avatar">
                            </div>
                            <button type="button" class="p3-pencil-btn ${showPhotoDrawer ? 'active' : ''}" id="btnTogglePhotoStudio" title="Edit / Upload Custom Photo">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                            </button>
                        </div>
                        <div class="p3-hero-info">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                                <div class="p3-hero-name" id="p3HeroCallsign">${safeProfileCallsign}</div>
                                <button type="button" class="btn ghost small" id="btnToggleCompactProfile" style="padding:4px 9px;font-size:9.5px;letter-spacing:.14em" title="Switch to Compact View">◱ COMPACT</button>
                            </div>
                            <div class="p3-hero-meta">
                                <button type="button" class="p3-tag-copy" id="btnCopyProfileTag" title="Click to copy Callsign#Tag">
                                    <span id="p3HeroTag">#${safeProfileTag}</span>
                                    <span class="profile-d-badge">D</span>
                                </button>
                                <span class="p3-lvl-text">LV. ${lvl}</span>
                            </div>
                            <div class="p3-xp-row">
                                <div class="p3-xp-bar"><div class="p3-xp-fill" style="width:${pct}%"></div></div>
                                <span class="p3-xp-num">${curXp.toLocaleString()} / ${maxXp.toLocaleString()} XP</span>
                            </div>
                        </div>
                    </div>

                    ${centerContentHtml}
                </div>
            </div>

            <aside class="p3-banner" aria-label="Profile Showcase Banner">
                <img class="p3-banner-art" src="${BANNER_SUNSET_SVG}" alt="Sunset Citadel">
                <div class="p3-banner-hud">
                    <div class="mono" style="font-size:9.5px;color:var(--accent);letter-spacing:.2em">${getRankLabel(playerProfile.elo)}</div>
                    <div style="font-family:'Orbitron',sans-serif;font-size:12px;font-weight:700;color:#fff;letter-spacing:.12em;margin-top:2px">« ${safeProfileTitle} »</div>
                </div>
            </aside>
        </div>
    `;

    if (activeNav === 'stats') {
        refreshOnlineDuelistsPane();
    }
    bindProfileStudioEvents();
    restoreCropperFromProfile();
}

export function bindProfileStudioEvents() {
    const modalBody = document.getElementById('modalBody');
    if (!modalBody) return;

    const btnToggleCompact = document.getElementById('btnToggleCompactProfile');
    if (btnToggleCompact) {
        btnToggleCompact.addEventListener('click', () => {
            stopProfileWebcam();
            _profileCompactMode = !_profileCompactMode;
            renderProfileModal(_activeProfileNav);
        });
    }

    modalBody.querySelectorAll('[data-compact-jump]').forEach(btn => {
        btn.addEventListener('click', () => {
            const target = btn.dataset.compactJump;
            if (target === 'settings') {
                if (_callbacks.openModal) _callbacks.openModal('settings');
                return;
            }
            _profileCompactMode = false;
            renderProfileModal(target);
        });
    });

    modalBody.querySelectorAll('[data-p3-nav]').forEach(btn => {
        btn.addEventListener('click', () => {
            const nav = btn.dataset.p3Nav;
            stopProfileWebcam();
            if (nav === 'settings') {
                if (_callbacks.openModal) _callbacks.openModal('settings');
                return;
            }
            if (nav === 'customize') {
                _photoStudioOpen = true;
            }
            renderProfileModal(nav);
        });
    });

    const toggleStudio = () => {
        if (_profileCompactMode) {
            _profileCompactMode = false;
            _photoStudioOpen = true;
            renderProfileModal('profile');
            return;
        }
        _photoStudioOpen = !_photoStudioOpen;
        const drawer = document.getElementById('p3PhotoStudioDrawer');
        const pencil = document.getElementById('btnTogglePhotoStudio');
        if (drawer) drawer.classList.toggle('hidden', !_photoStudioOpen);
        if (pencil) pencil.classList.toggle('active', _photoStudioOpen);
        if (_photoStudioOpen) {
            restoreCropperFromProfile();
        } else {
            stopProfileWebcam();
        }
    };
    const btnPencil = document.getElementById('btnTogglePhotoStudio');
    if (btnPencil) btnPencil.addEventListener('click', toggleStudio);

    const btnQuickUp = document.getElementById('btnQuickOpenUpload');
    if (btnQuickUp) {
        btnQuickUp.addEventListener('click', () => {
            _photoStudioOpen = true;
            const drawer = document.getElementById('p3PhotoStudioDrawer');
            const pencil = document.getElementById('btnTogglePhotoStudio');
            if (drawer) drawer.classList.remove('hidden');
            if (pencil) pencil.classList.add('active');
            restoreCropperFromProfile();
            const fi = document.getElementById('profileFileInput');
            if (fi) fi.click();
        });
    }

    const btnCloseDrawer = document.getElementById('btnClosePhotoDrawer');
    if (btnCloseDrawer) {
        btnCloseDrawer.addEventListener('click', () => {
            _photoStudioOpen = false;
            stopProfileWebcam();
            const drawer = document.getElementById('p3PhotoStudioDrawer');
            const pencil = document.getElementById('btnTogglePhotoStudio');
            if (drawer) drawer.classList.add('hidden');
            if (pencil) pencil.classList.remove('active');
        });
    }

    const btnCopyTag = document.getElementById('btnCopyProfileTag');
    if (btnCopyTag) {
        btnCopyTag.addEventListener('click', () => {
            const fullId = `${playerProfile.callsign}#${playerProfile.tag}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(fullId).catch(() => {});
            }
            if (_callbacks.toast) _callbacks.toast(`Copied Operator ID: ${fullId}`);
        });
    }

    const fileInput = document.getElementById('profileFileInput');
    if (fileInput) {
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                stopProfileWebcam();
                setNewProfileSourceImage(ev.target.result, 'Custom photo applied & synced!');
            };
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
            if (_callbacks.toast) _callbacks.toast('Photo zoom & framing reset to 1.00×');
        });
    }

    const cropBox = document.getElementById('cropBoxArea');
    if (cropBox) {
        cropBox.addEventListener('dragover', (e) => { e.preventDefault(); });
        cropBox.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (!file || !file.type.startsWith('image/')) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                stopProfileWebcam();
                setNewProfileSourceImage(ev.target.result, 'Dropped photo applied!');
            };
            reader.readAsDataURL(file);
        });

        cropBox.addEventListener('dblclick', () => {
            if (_webcamStream) return;
            resetZoomAndPan();
        });

        cropBox.addEventListener('wheel', (e) => {
            if (_webcamStream) return;
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.08 : -0.08;
            _cropState.zoom = Math.max(1.0, Math.min(3.0, Math.round(((_cropState.zoom || 1.0) + delta) * 100) / 100));
            syncZoomUiControls();
            drawCropCanvas();
            commitCroppedAvatar();
        }, { passive: false });

        cropBox.addEventListener('pointerdown', (e) => {
            if (_webcamStream) return;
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

    const webcamBtn = document.getElementById('btnWebcamToggle');
    const videoEl = document.getElementById('profileWebcamVideo');
    if (webcamBtn && videoEl) {
        webcamBtn.addEventListener('click', async () => {
            if (_webcamStream) {
                if (videoEl.videoWidth) {
                    const vw = videoEl.videoWidth;
                    const vh = videoEl.videoHeight;
                    const s = Math.min(vw, vh);
                    const off = document.createElement('canvas');
                    off.width = 256;
                    off.height = 256;
                    const octx = off.getContext('2d');
                    octx.drawImage(videoEl, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, 256, 256);
                    const snapUrl = off.toDataURL('image/webp', 0.86);
                    setNewProfileSourceImage(snapUrl, 'Webcam photo captured!');
                }
                videoEl.style.display = 'none';
                stopProfileWebcam();
                webcamBtn.textContent = '📷 WEBCAM SELFIE';
                return;
            }
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                if (_callbacks.toast) _callbacks.toast('Webcam not available on this browser', 'gold');
                return;
            }
            const reqGen = ++_webcamReqGen;
            try {
                const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 256, height: 256 }, audio: false });
                if (reqGen !== _webcamReqGen || !videoEl.isConnected) {
                    try { stream.getTracks().forEach(t => t.stop()); } catch (_) {}
                    return;
                }
                _webcamStream = stream;
                videoEl.srcObject = _webcamStream;
                videoEl.style.display = 'block';
                webcamBtn.textContent = '📸 SNAP PHOTO NOW';
            } catch (_) {
                if (reqGen === _webcamReqGen && _callbacks.toast) _callbacks.toast('Camera permission denied or unavailable', 'gold');
            }
        });
    }

    const selectEmblemById = (emId) => {
        if (emId === 'custom' && playerProfile.customPhotoDataUrl) {
            stopProfileWebcam();
            playerProfile.emblemId = 'custom';
            playerProfile.avatarDataUrl = playerProfile.customPhotoDataUrl;
            playerProfile.sourceAvatarDataUrl = playerProfile.customPhotoSourceDataUrl || playerProfile.customPhotoDataUrl;
            const heroAvatar = document.getElementById('p3MainAvatarImg');
            if (heroAvatar) heroAvatar.src = playerProfile.avatarDataUrl;
            restoreCropperFromProfile();
            savePlayerProfile();
            modalBody.querySelectorAll('.p3-emblem-tile').forEach(b => b.classList.toggle('active', b.dataset.emblemId === 'custom'));
            if (_callbacks.toast) _callbacks.toast('Equipped Custom Photo');
            return;
        }
        const found = EMBLEM_PRESETS.find(em => em.id === emId);
        if (found) {
            stopProfileWebcam();
            if (videoEl) videoEl.style.display = 'none';
            setNewProfileSourceImage(found.svg, `Emblem "${found.label}" equipped`, found.id);
        }
    };

    modalBody.querySelectorAll('[data-emblem-id]').forEach(btn => {
        btn.addEventListener('click', () => selectEmblemById(btn.dataset.emblemId));
    });

    const cycleEmblem = (dir) => {
        const tiles = [...modalBody.querySelectorAll('.p3-emblem-tile')];
        if (!tiles.length) return;
        const curIdx = Math.max(0, tiles.findIndex(t => t.classList.contains('active')));
        const nextIdx = (curIdx + dir + tiles.length) % tiles.length;
        selectEmblemById(tiles[nextIdx].dataset.emblemId);
    };
    const btnPrevEm = document.getElementById('btnEmblemPrev');
    const btnNextEm = document.getElementById('btnEmblemNext');
    if (btnPrevEm) btnPrevEm.addEventListener('click', () => cycleEmblem(-1));
    if (btnNextEm) btnNextEm.addEventListener('click', () => cycleEmblem(1));

    const callInput = document.getElementById('profCallsignInput');
    const heroCall = document.getElementById('p3HeroCallsign');
    const heroTag = document.getElementById('p3HeroTag');
    const tagDisp = document.getElementById('profTagDisplay');

    if (callInput) {
        callInput.addEventListener('input', (e) => {
            const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
            playerProfile.callsign = clean || 'ZERO';
            if (heroCall) heroCall.textContent = playerProfile.callsign;
            savePlayerProfile();
        });
    }

    const doReroll = () => {
        const nextName = CALLSIGN_POOL[Math.floor(Math.random() * CALLSIGN_POOL.length)];
        const nextTag = String(Math.floor(1000 + Math.random() * 9000));
        playerProfile.callsign = nextName;
        playerProfile.tag = nextTag;
        if (callInput) callInput.value = nextName;
        if (heroCall) heroCall.textContent = nextName;
        if (heroTag) heroTag.textContent = '#' + nextTag;
        if (tagDisp) tagDisp.textContent = '#' + nextTag;
        savePlayerProfile();
        if (_callbacks.toast) _callbacks.toast(`New Callsign Rolled: ${nextName}#${nextTag}`);
    };
    const rerollBtn = document.getElementById('btnRerollCallsign');
    const inlineDice = document.getElementById('btnInlineDice');
    if (rerollBtn) rerollBtn.addEventListener('click', doReroll);
    if (inlineDice) inlineDice.addEventListener('click', doReroll);

    modalBody.querySelectorAll('[data-prof-title]').forEach(btn => {
        btn.addEventListener('click', () => {
            playerProfile.title = btn.dataset.profTitle;
            savePlayerProfile();
            modalBody.querySelectorAll('[data-prof-title]').forEach(b => b.classList.toggle('active', b === btn));
            const bannerTitle = modalBody.querySelector('.p3-banner-hud div:last-child');
            if (bannerTitle) bannerTitle.textContent = `« ${playerProfile.title} »`;
            if (_callbacks.toast) _callbacks.toast(`Title Equipped: « ${playerProfile.title} »`);
        });
    });
}
