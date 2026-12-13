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
            loadingMessage: 'WEBGL UNAVAILABLE — GRAPHICS CONTEXT NOT SUPPORTED. RETURNING TO MENU...',
            toastMessage: 'WebGL is unavailable in this browser/environment. Enable hardware acceleration to enter Training Ground.'
        };
    }

    if (code === 'PHYSICS_INIT_ERROR' || /rapier|wasm|webassembly/i.test(lower)) {
        return {
            code: 'PHYSICS_INIT_ERROR',
            loadingMessage: 'PHYSICS ENGINE FAILED TO INITIALIZE. RETURNING TO MENU...',
            toastMessage: 'Physics engine failed to initialize.'
        };
    }

    return {
        code: 'ASSET_LOAD_ERROR',
        loadingMessage: 'ERROR LOADING ASSETS. RETURNING TO MENU...',
        toastMessage: 'Error loading Training Ground assets.'
    };
}
