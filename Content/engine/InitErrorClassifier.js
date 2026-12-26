/**
 * InitErrorClassifier.js
 * Classifies GameEngine startup errors so unavailable WebGL/GPU contexts
 * are reported accurately and never misreported as asset download failures.
 */

/**
 * @param {unknown} error
 * @returns {{ code: string, loadingMessage: string, toastMessage: string }}
 */
export function classifyInitError(error) {
    const code = (error && typeof error === 'object' && typeof error.code === 'string') ? error.code : '';
    const msg = String((error && typeof error === 'object' && error.message) ? error.message : (error || ''));
    const lower = msg.toLowerCase();

    if (
        code === 'WEBGL_UNAVAILABLE' ||
        /webgl|creating webgl context|rendering context|getcontext\(['"]?webgl|gpu.*unavailable|context.*lost/i.test(lower)
    ) {
        return {
            code: 'WEBGL_UNAVAILABLE',
            loadingMessage: 'WebGL unavailable',
            toastMessage: 'Enable hardware acceleration and try again.'
        };
    }

    if (code === 'PHYSICS_INIT_ERROR' || /rapier|wasm|webassembly/i.test(lower)) {
        return {
            code: 'PHYSICS_INIT_ERROR',
            loadingMessage: 'Physics failed to start',
            toastMessage: 'Couldn’t start physics.'
        };
    }

    return {
        code: 'ASSET_LOAD_ERROR',
        loadingMessage: 'Error loading assets',
        toastMessage: 'Couldn’t load the game. Try again.'
    };
}
