/**
 * SettingsManager - Central configuration, persistence, and hardware dispatch
 * for video, audio, gameplay preferences, and input keybindings.
 */

import { RELEASE_CONFIG } from './ReleaseConfig.js';
import { detectMobileDevice } from '../../ui/hud/MobileControls.js';

export const MOBILE_PUBLIC_DEFAULTS = Object.freeze({
    quality: 'MEDIUM',
    anisotropy: 2,
    antiAliasing: 'FXAA',
    shadowQuality: 'OFF',
    bloomEnabled: false,
    motionBlurEnabled: false
});

export function getEffectiveDefaults() {
    if (RELEASE_CONFIG.enableMobileOptimizations && detectMobileDevice()) {
        return { ...DEFAULT_SETTINGS, ...MOBILE_PUBLIC_DEFAULTS };
    }
    return DEFAULT_SETTINGS;
}

export const DEFAULT_SETTINGS = {
    master: 78,
    music: 64,
    sfx: 82,
    swordSwingSound: 'original',
    quality: 'MEDIUM',
    resolution: 'NATIVE',
    anisotropy: 2,
    antiAliasing: 'FXAA',
    shadowQuality: 'OFF',
    brightness: 100,
    fov: 105,
    anamorphic: 1.26,
    bloomEnabled: true,
    bloomStrength: 30,
    motionBlurEnabled: true,
    motionBlurStrength: 50,
    sprintSpeedLines: true,
    lutPreset: 'Standard',
    lutIntensity: 100,
    lookSensitivity: 100,
    swordSensitivity: 100,
    headBobbing: 30,
    strikeInput: 'tap',
    mobileControls: 'auto',
    autoFullscreen: true,
    tgBots: true,
    tgStam: true,
    tgSlow: false
};

export const DEFAULT_BINDS = {
    'Forward': 'W',
    'Left': 'A',
    'Back': 'S',
    'Right': 'D',
    'Jump / Launch': 'SPACE',
    'Sprint': 'SHIFT',
    'Crouch / Slide': 'C',
    'Crouch (alternate)': 'CTRL',
    'Dodge': 'Q',
    'Teleport': 'E',
    'Slash / Attack': 'LMB',
    'Sword Guard': 'RMB',
    'Drop Weapon': 'X',
    'Weapon Wheel': 'TAB',
    'Toggle Camera': 'V',
    'Free Cursor (Hold)': 'ALT'
};

const clamp = (v, min, max, def) => {
    const n = parseFloat(v);
    return (!isNaN(n) && isFinite(n)) ? Math.min(max, Math.max(min, n)) : def;
};

const whitelist = (v, allowed, def) => (allowed.includes(v) ? v : def);

const parseAnisotropy = (v, def) => {
    const n = Number(v);
    return [1, 2, 4, 8, 16].includes(n) ? n : def;
};

export function loadSavedSettings() {
    const baseDefaults = getEffectiveDefaults();
    const isMobilePublic = Boolean(RELEASE_CONFIG.enableMobileOptimizations && detectMobileDevice());
    try {
        const saved = localStorage.getItem('agy_settings');
        let parsed = saved ? JSON.parse(saved) : {};
        const directBob = localStorage.getItem('agy_headBobbing') || localStorage.getItem('headBobbing');
        if (directBob !== null && !isNaN(+directBob)) {
            parsed.headBobbing = +directBob;
        }
        if (parsed.motionBlurDamp !== undefined && parsed.motionBlurStrength === undefined) {
            parsed.motionBlurStrength = parsed.motionBlurDamp;
            delete parsed.motionBlurDamp;
        }
        if (parsed.strikeInput === 'procedural') {
            parsed.strikeInput = 'tap';
        }
        delete parsed.difficulty;
        delete parsed.shake;
        delete parsed.dmgNumbers;

        // One-time migration on public mobile builds: upgrade returning phones stuck on old desktop HIGH defaults
        // to the smooth Mobile 60 FPS baseline while preserving any future manual adjustments.
        if (isMobilePublic && localStorage.getItem('agy_mobile_perf_v1') !== '1') {
            const looksLikeOldDesktopDefault = !saved || (
                (parsed.quality === undefined || parsed.quality === 'HIGH') &&
                (parsed.antiAliasing === undefined || parsed.antiAliasing === 'MSAA_2X') &&
                (parsed.shadowQuality === undefined || parsed.shadowQuality === 'HIGH')
            );
            if (looksLikeOldDesktopDefault) {
                parsed = { ...parsed, ...MOBILE_PUBLIC_DEFAULTS };
            }
            try { localStorage.setItem('agy_mobile_perf_v1', '1'); } catch (_) {}
        }

        return {
            master: clamp(parsed.master, 0, 100, baseDefaults.master),
            music: clamp(parsed.music, 0, 100, baseDefaults.music),
            sfx: clamp(parsed.sfx, 0, 100, baseDefaults.sfx),
            swordSwingSound: whitelist(parsed.swordSwingSound, ['original', 'tonal', 'crisp'], baseDefaults.swordSwingSound),
            quality: whitelist(parsed.quality, ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'], baseDefaults.quality),
            resolution: whitelist(parsed.resolution, ['NATIVE', '1920x1080', '1600x900', '1280x720', '960x540'], baseDefaults.resolution),
            anisotropy: parseAnisotropy(parsed.anisotropy, baseDefaults.anisotropy),
            antiAliasing: whitelist(parsed.antiAliasing, ['OFF', 'FXAA', 'MSAA_2X', 'MSAA_4X'], baseDefaults.antiAliasing),
            shadowQuality: whitelist(parsed.shadowQuality, ['OFF', 'LOW', 'MEDIUM', 'HIGH', 'ULTRA'], baseDefaults.shadowQuality),
            brightness: clamp(parsed.brightness, 50, 150, baseDefaults.brightness),
            fov: clamp(parsed.fov, 60, 120, baseDefaults.fov),
            anamorphic: clamp(parsed.anamorphic, 0.80, 2.00, baseDefaults.anamorphic),
            bloomEnabled: parsed.bloomEnabled !== undefined ? !!parsed.bloomEnabled : baseDefaults.bloomEnabled,
            bloomStrength: clamp(parsed.bloomStrength, 0, 100, baseDefaults.bloomStrength),
            motionBlurEnabled: parsed.motionBlurEnabled !== undefined ? !!parsed.motionBlurEnabled : baseDefaults.motionBlurEnabled,
            motionBlurStrength: clamp(parsed.motionBlurStrength !== undefined ? parsed.motionBlurStrength : parsed.motionBlurDamp, 0, 100, baseDefaults.motionBlurStrength),
            sprintSpeedLines: parsed.sprintSpeedLines !== undefined ? !!parsed.sprintSpeedLines : baseDefaults.sprintSpeedLines,
            lutPreset: whitelist(parsed.lutPreset, ['Standard', 'Cinematic', 'Neutral'], baseDefaults.lutPreset),
            lutIntensity: clamp(parsed.lutIntensity, 0, 100, baseDefaults.lutIntensity),
            lookSensitivity: clamp(parsed.lookSensitivity, 10, 200, baseDefaults.lookSensitivity),
            swordSensitivity: clamp(parsed.swordSensitivity, 10, 200, baseDefaults.swordSensitivity),
            headBobbing: clamp(parsed.headBobbing, 0, 100, baseDefaults.headBobbing),
            strikeInput: whitelist(parsed.strikeInput, ['freestyle', 'tap'], baseDefaults.strikeInput),
            mobileControls: whitelist(parsed.mobileControls, ['auto', 'on', 'off'], baseDefaults.mobileControls),
            autoFullscreen: parsed.autoFullscreen !== undefined ? !!parsed.autoFullscreen : baseDefaults.autoFullscreen,
            tgBots: parsed.tgBots !== undefined ? !!parsed.tgBots : baseDefaults.tgBots,
            tgStam: parsed.tgStam !== undefined ? !!parsed.tgStam : baseDefaults.tgStam,
            tgSlow: parsed.tgSlow !== undefined ? !!parsed.tgSlow : baseDefaults.tgSlow
        };
    } catch (e) {
        console.warn('[SettingsManager] Failed to load settings from storage, using defaults:', e);
    }
    return { ...baseDefaults };
}

export function saveSettings(settings) {
    if (!settings) return false;
    window.savedSettings = { ...settings };
    try {
        localStorage.setItem('agy_settings', JSON.stringify(settings));
        if (settings.headBobbing !== undefined) {
            localStorage.setItem('agy_headBobbing', String(settings.headBobbing));
            localStorage.setItem('headBobbing', String(settings.headBobbing));
        }
    } catch (e) {
        console.warn('[SettingsManager] Failed to write settings to storage:', e);
        return false;
    }
    return true;
}

export function loadSavedBinds() {
    const result = {};
    const used = new Set();
    const actions = Object.keys(DEFAULT_BINDS);

    try {
        const saved = localStorage.getItem('agy_keybinds');
        const parsed = saved ? JSON.parse(saved) : null;

        if (parsed && typeof parsed === 'object') {
            for (const action of actions) {
                if (parsed[action] === 'NONE' || parsed[action] === '' || parsed[action] === '-') {
                    result[action] = 'NONE';
                } else if (typeof parsed[action] === 'string' && parsed[action].trim()) {
                    const val = parsed[action].trim().toUpperCase();
                    if (!used.has(val)) {
                        result[action] = parsed[action].trim();
                        used.add(val);
                    } else {
                        result[action] = 'NONE';
                    }
                }
            }
        }

        for (const action of actions) {
            if (!result[action]) {
                const defVal = DEFAULT_BINDS[action].trim().toUpperCase();
                if (!used.has(defVal)) {
                    result[action] = DEFAULT_BINDS[action];
                    used.add(defVal);
                } else {
                    result[action] = 'NONE';
                }
            }
        }
    } catch (e) {
        return { ...DEFAULT_BINDS };
    }
    return result;
}

export function saveBinds(binds) {
    if (!binds) return false;
    window.keybinds = { ...binds };
    try {
        localStorage.setItem('agy_keybinds', JSON.stringify(binds));
    } catch (e) {
        console.warn('[SettingsManager] Failed to write binds to storage:', e);
        return false;
    }
    return true;
}

export function applyVideoSettings(settings) {
    if (!settings) return;
    // Menu edits can send a single setting. Leave all other passes alone.
    if (settings.brightness !== undefined) {
        const factor = settings.brightness / 100;
        document.documentElement.style.setProperty('--bg-brightness', String(factor));
        const bg = document.getElementById('bg');
        if (bg) {
            bg.style.removeProperty('filter');
            bg.style.setProperty('--bg-brightness', String(factor));
        }
        window.visualManager?.setBrightness?.(factor);
    }

    if (window.visualManager) {
        if (settings.quality && window.visualManager.setQuality) window.visualManager.setQuality(settings.quality, settings);
        if (settings.anisotropy !== undefined && window.visualManager.setAnisotropy) {
            window.visualManager.setAnisotropy(settings.anisotropy);
        }
        if (settings.antiAliasing !== undefined && window.visualManager.setAntiAliasing) {
            window.visualManager.setAntiAliasing(settings.antiAliasing);
        }
        if (settings.shadowQuality !== undefined && window.visualManager.setShadowQuality) {
            window.visualManager.setShadowQuality(settings.shadowQuality);
        }
        if (window.visualManager.setBloom && (settings.bloomEnabled !== undefined || settings.bloomStrength !== undefined)) {
            window.visualManager.setBloom(settings.bloomEnabled, settings.bloomStrength);
        }
        const mbStrength = settings.motionBlurStrength !== undefined ? settings.motionBlurStrength : settings.motionBlurDamp;
        if (window.visualManager.setMotionBlur && (settings.motionBlurEnabled !== undefined || mbStrength !== undefined)) {
            window.visualManager.setMotionBlur(settings.motionBlurEnabled, mbStrength);
        }
        if (settings.sprintSpeedLines !== undefined && window.visualManager.setSpeedLinesEnabled) {
            window.visualManager.setSpeedLinesEnabled(settings.sprintSpeedLines);
        }
        if (settings.fov !== undefined && window.visualManager.setFov) {
            window.visualManager.setFov(settings.fov);
        }
        if (settings.anamorphic !== undefined && window.visualManager.setAnamorphic) {
            window.visualManager.setAnamorphic(settings.anamorphic);
        }
        if (settings.lutIntensity !== undefined) {
            const factor = settings.lutIntensity / 100;
            if (window.visualManager && window.visualManager.lutPass && window.visualManager.lutPass.uniforms && window.visualManager.lutPass.uniforms['intensity']) {
                window.visualManager.lutPass.uniforms['intensity'].value = factor;
                window.visualManager.lutPass.enabled = (factor > 0.001);
            }
            if (window.lutEditor && window.lutEditor.params) {
                window.lutEditor.params.intensity = factor;
                if (window.lutEditor._syncUI) {
                    window.lutEditor._syncUI();
                }
            }
        }
        if (settings.lutPreset && window.lutEditor) {
            if (settings.lutPreset === 'Standard') {
                window.lutEditor.loadPreset('./assets/lut/Standard.cube', 'Standard');
            } else if (settings.lutPreset === 'Cinematic') {
                window.lutEditor.loadPreset('./assets/lut/Cinematic.cube', 'Cinematic');
            } else if (settings.lutPreset === 'Neutral') {
                window.lutEditor.reset();
            }
        }
    }
    if (window.inGame && typeof window.setScreenResolution === 'function' && settings.resolution) {
        window.setScreenResolution(settings.resolution);
    }
}

export function applyGameplaySettings(settings) {
    if (!settings) return;
    if (window.player) {
        if (settings.lookSensitivity !== undefined) {
            window.player.aimSensitivity = settings.lookSensitivity / 100;
        }
        if (settings.headBobbing !== undefined) {
            const bobFactor = settings.headBobbing / 100;
            window.player.headBobbing = bobFactor;
            window.player.headBobStrength = bobFactor;
            if (window.player.body && window.player.body.animator) {
                window.player.body.animator.headBobbing = bobFactor;
            }
        }
        if (settings.strikeInput !== undefined) {
            window.player.strikeInputMode = (settings.strikeInput === 'procedural') ? 'tap' : settings.strikeInput;
        }
        if (window.player.slashAbility) {
            if (settings.swordSensitivity !== undefined) {
                window.player.slashAbility.swordSensitivityMultiplier = settings.swordSensitivity / 100;
            }
        }
        if (window.player.mobileControls && settings.mobileControls !== undefined) {
            window.player.mobileControls.setMode(settings.mobileControls);
        }
    }
    if (window.mobileControls && window.mobileControls !== window.player?.mobileControls && settings.mobileControls !== undefined) {
        window.mobileControls.setMode(settings.mobileControls);
    }
}

export function applyAudioSettings(settings) {
    if (!settings || !window.audioManager) return;
    if (settings.master !== undefined) {
        window.audioManager.setMasterVolume(settings.master);
    }
    if (settings.music !== undefined) {
        window.audioManager.setAmbientVolume(settings.music);
    }
    if (settings.sfx !== undefined) {
        window.audioManager.setSfxVolume(settings.sfx);
    }
    if (settings.swordSwingSound !== undefined && typeof window.audioManager.setSwordSwingProfile === 'function') {
        window.audioManager.setSwordSwingProfile(settings.swordSwingSound);
    }
    if (settings.audioEnvironment !== undefined && typeof window.audioManager.setEnvironment === 'function') {
        window.audioManager.setEnvironment(settings.audioEnvironment);
    }
}

export function checkBind(action, event, binds = null) {
    if (!event) return false;
    const activeBinds = binds || (typeof window !== 'undefined' ? window.keybinds : null) || DEFAULT_BINDS;
    const bound = activeBinds[action];
    if (!bound || bound === 'NONE' || bound === '' || bound === '-') return false;

    const bUpper = bound.trim().toUpperCase();

    // Mouse / Pointer Event check
    if ((event.type && (event.type.startsWith('mouse') || event.type.startsWith('pointer'))) || (event.button !== undefined && !event.key)) {
        const mouseMap = { 0: 'LMB', 1: 'MMB', 2: 'RMB', 3: 'M4', 4: 'M5' };
        const btnName = mouseMap[event.button] || ('MOUSE' + (event.button + 1));
        if (btnName === bUpper) return true;
        if ((bUpper === 'MOUSE1' || bUpper === 'M1' || bUpper === 'LMB') && event.button === 0) return true;
        if ((bUpper === 'MOUSE2' || bUpper === 'M2' || bUpper === 'RMB') && event.button === 2) return true;
        if ((bUpper === 'MOUSE3' || bUpper === 'M3' || bUpper === 'MMB') && event.button === 1) return true;
        if ((bUpper === 'MOUSE4' || bUpper === 'M4') && event.button === 3) return true;
        if ((bUpper === 'MOUSE5' || bUpper === 'M5') && event.button === 4) return true;
        return false;
    }

    // Keyboard Event check
    if ((event.type && event.type.startsWith('key')) || event.key !== undefined || event.code !== undefined) {
        if (bUpper === 'LMB' || bUpper === 'MMB' || bUpper === 'RMB' || bUpper === 'M1' || bUpper === 'M2' || bUpper === 'M3' || bUpper === 'M4' || bUpper === 'M5' || bUpper.startsWith('MOUSE')) {
            return false;
        }

        const key = event.key ? event.key.toUpperCase() : '';
        const code = event.code ? event.code.toUpperCase() : '';

        if (bUpper === 'SPACE') return key === ' ' || key === 'SPACE' || code === 'SPACE';
        if (bUpper === 'SHIFT') return key === 'SHIFT' || code === 'SHIFTLEFT' || code === 'SHIFTRIGHT';
        if (bUpper === 'CTRL') return key === 'CONTROL' || code === 'CONTROLLEFT' || code === 'CONTROLRIGHT';
        if (bUpper === 'ALT') return key === 'ALT' || code === 'ALTLEFT' || code === 'ALTRIGHT';
        if (bUpper === 'TAB') return key === 'TAB' || code === 'TAB';
        if (bUpper === 'CAPS') return key === 'CAPSLOCK' || code === 'CAPSLOCK';
        if (bUpper === 'ENTER') return key === 'ENTER' || code === 'ENTER' || code === 'NUMPADENTER';
        if (bUpper === 'UP') return key === 'ARROWUP' || code === 'ARROWUP';
        if (bUpper === 'DOWN') return key === 'ARROWDOWN' || code === 'ARROWDOWN';
        if (bUpper === 'LEFT') return key === 'ARROWLEFT' || code === 'ARROWLEFT';
        if (bUpper === 'RIGHT') return key === 'ARROWRIGHT' || code === 'ARROWRIGHT';

        if (key === bUpper) return true;
        if (code === ('KEY' + bUpper)) return true;
        if (code === ('DIGIT' + bUpper)) return true;
        if (code === bUpper) return true;

        return false;
    }

    return false;
}

// Global exposure for seamless backward compatibility with existing abilities and UI
if (typeof window !== 'undefined') {
    window.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
    window.DEFAULT_BINDS = DEFAULT_BINDS;
    window.loadSavedSettings = loadSavedSettings;
    window.saveSettings = saveSettings;
    window.loadSavedBinds = loadSavedBinds;
    window.saveBinds = saveBinds;
    window.applyVideoSettings = applyVideoSettings;
    window.applyGameplaySettings = applyGameplaySettings;
    window.applyAudioSettings = applyAudioSettings;
    window.checkBind = checkBind;
}
