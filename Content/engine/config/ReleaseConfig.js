/**
 * ReleaseConfig.js
 * Central release & multiplayer endpoint configuration for Project A.G.Y.
 *
 * In the private development workspace (`NEwwwwwwwwww`), dev panels stay enabled.
 * During public publishing to `ProjectAGY`, the sync pipeline stamps `isPublicRelease: true`
 * and disables developer tuning panels (`P`, `O`, `F2`) while keeping the in-game F9 LUT Studio.
 */
export const RELEASE_CONFIG = Object.freeze({
    isPublicRelease: false,
    enableDevGui: false,              // Main lil-gui (P) & Audio Customizer (O)
    enablePhysicsDebug: false,        // Physics Telemetry HUD (F2)
    enableLutStudio: true,           // In-game Live 3D LUT Studio (F9) — kept as a game feature
    enableMobileOptimizations: true, // Public-only mobile GPU/TBDR & HUD optimization profile (stamped true in ProjectAGY)
    // Production Render WebSocket URL (e.g. 'wss://projectagy-server.onrender.com').
    // Automatically stamped by scripts/publish-public.mjs from scripts/public-release.config.json.
    renderServerUrl: "wss://projectagy-server.onrender.com"
});

export function shouldUseMobilePerfProfile(isMobileDevice) {
    return Boolean(RELEASE_CONFIG.enableMobileOptimizations && isMobileDevice);
}

export function isValidWsUrl(url) {
    try {
        const u = new URL(url);
        return (u.protocol === 'ws:' || u.protocol === 'wss:') && Boolean(u.hostname);
    } catch (_) {
        return false;
    }
}

/**
 * Resolves a validated WebSocket URL (`ws://` or `wss://`) for the multiplayer backend.
 * Priority: explicit override -> window.AGY_SERVER_URL -> localStorage -> RELEASE_CONFIG.renderServerUrl.
 */
export function getConfiguredServerWsUrl(explicitUrl = '') {
    const candidates = [explicitUrl];
    if (typeof window !== 'undefined') {
        if (typeof window.AGY_SERVER_URL === 'string') candidates.push(window.AGY_SERVER_URL);
        try {
            const saved = localStorage.getItem('agy_mp_server_url');
            if (saved) candidates.push(saved);
        } catch (_) {}
    }
    candidates.push(RELEASE_CONFIG.renderServerUrl);

    for (const raw of candidates) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim().replace(/\/+$/, '');
        if (!trimmed) continue;
        const normalized = /^https?:\/\//i.test(trimmed)
            ? trimmed.replace(/^http/i, 'ws')
            : trimmed;
        if (isValidWsUrl(normalized)) return normalized;
    }
    return '';
}

export function getHealthCheckHttpUrl(wsUrl) {
    if (!wsUrl || typeof wsUrl !== 'string') return '';
    try {
        const u = new URL(wsUrl);
        if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return '';
        const httpProto = u.protocol === 'wss:' ? 'https:' : 'http:';
        return `${httpProto}//${u.host}/health`;
    } catch (_) {
        return '';
    }
}

export function isLocalDevHost() {
    if (typeof window === 'undefined' || !window.location) return true;
    const h = (window.location.hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' ||
        /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}
