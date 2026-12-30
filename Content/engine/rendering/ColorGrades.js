// The menu and the live editor share these recipes. No Three.js or image
// downloads are needed to load a preference before entering an arena.
export const CONTROLS = {
    exposure: ['Exposure', -1, 1, 0],
    contrast: ['Contrast', 0, 2, 1],
    shadows: ['Shadows', -1, 1, 0],
    highlights: ['Highlights', -1, 1, 0],
    blacks: ['Blacks', -1, 1, 0],
    whites: ['Whites', -1, 1, 0],
    temperature: ['Temperature', -1, 1, 0],
    saturation: ['Saturation', 0, 2, 1],
    split: ['Split tone', -1, 1, 0],
    tintR: ['Red', 0, 2, 1], tintG: ['Green', 0, 2, 1], tintB: ['Blue', 0, 2, 1],
    liftR: ['Red', -0.5, 0.5, 0], liftG: ['Green', -0.5, 0.5, 0], liftB: ['Blue', -0.5, 0.5, 0],
    gainR: ['Red', 0, 2, 1], gainG: ['Green', 0, 2, 1], gainB: ['Blue', 0, 2, 1],
    vignetting: ['Vignette', 0, 3, 0],
    letterbox: ['Letterbox', 0, 0.4, 0]
};

export const NEUTRAL = Object.freeze(Object.fromEntries(
    Object.entries(CONTROLS).map(([key, spec]) => [key, spec[3]])
));

// Keep the sky, sunlit water and a backlit fighter separable. Framing is
// always opt-in so a change of palette never crops the field of play.
export const LOOKS = {
    Standard:  { exposure: -0.42, contrast: 1.24, shadows: -0.32, highlights: -0.09, saturation: 1.08, split: 0.12 },
    Cinematic: { exposure: -0.54, contrast: 1.24, shadows: 0.10, highlights: -0.12, saturation: 0.81, split: 0.82, vignetting: 0.88 },
    Ember:     { exposure: -0.36, contrast: 1.16, temperature: 0.64, saturation: 1.08, split: 0.28, tintG: 0.93, vignetting: 0.55 },
    Jade:      { exposure: -0.48, contrast: 1.12, temperature: -0.46, highlights: -0.12, tintR: 0.76, tintG: 1.15, saturation: 0.87, split: 0.39 },
    Sumi:      { exposure: -0.24, contrast: 1.38, shadows: 0.12, whites: 0.08, saturation: 0, vignetting: 1.08 },
    Neutral:   {}
};
for (const grade of Object.values(LOOKS)) Object.freeze(grade);
Object.freeze(LOOKS);
export const LOOK_NAMES = Object.freeze(Object.keys(LOOKS));

// Explicit preset picks use the factory recipe. Loading a session or
// restoring an undo snapshot still uses the user's saved working copy.
export function factoryLook(name, edits) {
    const lutEdits = { ...edits };
    delete lutEdits[name];
    return { lutPreset: name, lutEdits, lutIntensity: 100 };
}
export const gradeKeys = Object.keys(CONTROLS);
export const frameKey = key => key === 'letterbox' || key === 'vignetting';

export function cleanParams(input) {
    const result = {};
    for (const key of gradeKeys) {
        const n = input?.[key];
        if (!Number.isFinite(n)) continue;
        const [, min, max] = CONTROLS[key];
        result[key] = Math.max(min, Math.min(max, n));
    }
    return result;
}

export function cleanEdits(input) {
    const edits = {};
    for (const name of LOOK_NAMES) {
        if (input?.[name]) edits[name] = cleanParams(input[name]);
    }
    return edits;
}



export function isIdentity(params) {
    return gradeKeys.every(k => frameKey(k) || params[k] === NEUTRAL[k]);
}

function smooth(x) {
    x = Math.max(0, Math.min(1, x));
    return x * x * (3 - 2 * x);
}

// Preserve chroma on the way into the shoulder instead of clipping each
// channel independently. The renderer restores HDR headroom after lookup.
function shoulder(peak, original) {
    if (peak <= 0.8) return 1;
    return Math.min(1, Math.max(original, 1 - 0.04 / (peak - 0.6)) / peak);
}

// Red is the fastest axis in .cube files and Data3DTexture. Imported tables
// are the input of the correction, so moving a slider never erases a look.
export function bakeGrade(p, size, out, source = null) {
    const exposure = 2 ** p.exposure;
    const red = 1 + 0.34 * p.temperature;
    const blue = 1 - 0.38 * p.temperature;
    const pivot = 0.28;
    const step = 1 / (size - 1);
    const identity = isIdentity(p);
    let i = 0;
    for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        let r = source ? source[i] : x * step;
        let g = source ? source[i + 1] : y * step;
        let b = source ? source[i + 2] : z * step;
        if (!identity) {
            // Scene-linear Rec.709. Adjust luminance around grey with a
            // continuous toe. A linear offset here used to clip the robe.
            const original = Math.max(r, g, b);
            const luma = Math.max(0, (0.2126 * r + 0.7152 * g + 0.0722 * b) * exposure);
            const level = pivot * Math.pow(luma / pivot, p.contrast);
            const dark = 1 - smooth(luma / 0.42);
            const light = smooth((luma - 0.2) / 0.6);
            const gain = (1 + p.shadows * dark * 0.65) * (1 + p.highlights * light * 0.44)
                * (1 + p.whites * smooth((luma - 0.48) / 0.52) * 0.34);
            const scale = luma > 0 ? exposure * level / luma : 0;
            const floor = p.blacks * 0.032 * dark;
            const sat = p.saturation;
            // Split cool shade from warm light, crossing at mid grey.
            const split = p.split * (2 * smooth(luma / 0.61) - 1);
            const base = level * (1 - sat);
            r = ((base + r * scale * sat) * gain * red * (1 + 0.34 * split) + floor);
            g = ((base + g * scale * sat) * gain * (1 - 0.05 * split) + floor);
            b = ((base + b * scale * sat) * gain * blue * (1 - 0.38 * split) + floor);
            r = (r + p.liftR * (1 - r)) * p.tintR * (1 + light * (p.gainR - 1));
            g = (g + p.liftG * (1 - g)) * p.tintG * (1 + light * (p.gainG - 1));
            b = (b + p.liftB * (1 - b)) * p.tintB * (1 + light * (p.gainB - 1));
            const k = shoulder(Math.max(r, g, b), original);
            r *= k; g *= k; b *= k;
        }
        out[i++] = Math.min(1, Math.max(0, r));
        out[i++] = Math.min(1, Math.max(0, g));
        out[i++] = Math.min(1, Math.max(0, b));
    }
    return out;
}
