export const RELEASE_CONFIG = Object.freeze({
    isPublicRelease: true,
    enableDevGui: false,
    enablePhysicsDebug: false,
    enableLutStudio: true,
    enableMobileOptimizations: true,
    renderServerUrl: "wss://projectagy-server.onrender.com"
});

export function shouldUseMobilePerfProfile(isMobileDevice) {
    return Boolean(RELEASE_CONFIG.enableMobileOptimizations && isMobileDevice);
}

// The public game always uses the dedicated server. Local runs stay on loopback.
export function getConfiguredServerWsUrl() {
    if (typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location?.hostname)) {
        const { protocol, host } = window.location;
        return (protocol === 'https:' ? 'wss://' : 'ws://') + host;
    }
    return RELEASE_CONFIG.renderServerUrl;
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
