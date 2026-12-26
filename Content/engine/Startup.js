import { STARTUP_FILES } from './StartupFiles.js';

let verified = null;

// Use the browser's Subresource Integrity implementation before exposing bytes
// to an asset loader. Retain only the three required blobs (~3 MB) across games.
export function verifyStartupFiles(report = () => {}, signal, retry = false) {
    if (verified) return verified;
    if (!('integrity' in Request.prototype)) throw Error('File verification unavailable');
    const entries = Object.entries(STARTUP_FILES);
    let done = 0;
    report(done, entries.length);
    verified = Promise.all(entries.map(async ([key, file]) => {
        const response = await fetch(new URL('../' + file.path, import.meta.url), {
            integrity: file.integrity, mode: 'same-origin', cache: retry ? 'reload' : 'no-cache', signal
        });
        if (!response.ok) throw Error(file.path + ' (' + response.status + ')');
        const blob = await response.blob();
        report(++done, entries.length);
        return [key, blob];
    })).then(Object.fromEntries).catch(error => {
        verified = null;
        throw error;
    });
    return verified;
}

// The exact bytes checked at the curtain are consumed by Three. Release each
// temporary URL after decoding, including failed and cancelled loads.
export async function loadVerified(loader, key) {
    const blobs = await verifyStartupFiles();
    const url = URL.createObjectURL(blobs[key]);
    try {
        return await loader.loadAsync(url);
    } finally {
        URL.revokeObjectURL(url);
    }
}

const stages = {
    graphics: 'Graphics',
    physics: 'Physics',
    systems: 'Controls',
    terrain: 'Terrain',
    sword: 'Sword',
    ground: 'Ground texture',
    sky: 'Sky',
    lighting: 'Color grading',
    combat: 'Combat',
    character: 'Character',
    environment: 'Environment',
    geometry: 'Terrain geometry',
    foliage: 'Foliage',
    collisions: 'Ground collision',
    arena: 'Arena',
    shaders: 'Shaders',
    frame: 'First frame'
};
const names = Object.keys(stages);

// Percent of completed tasks. Parallel decodes can settle in any order.
// The earliest unfinished task is always in progress when its label is shown.
export class StartupProgress {
    constructor(report) {
        this.report = report;
        this.pending = new Set(names);
        this.percent = 0;
        this.report(0, stages.graphics);
    }
    complete(key) {
        if (!this.pending.delete(key)) return;
        this.percent = Math.floor(100 * (names.length - this.pending.size) / names.length);
        this.report(this.percent, stages[this.pending.values().next().value] || 'Ready');
    }
    async track(key, task) {
        const value = await task;
        this.complete(key);
        return value;
    }
}
