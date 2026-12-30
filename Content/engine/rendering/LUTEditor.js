import { buildLUTTexture, parseCubeLUT, MAX_CUBE_BYTES } from './LUTPass.js';
import { factoryLook, bakeGrade, isIdentity, LOOKS, LOOK_NAMES, NEUTRAL, gradeKeys, frameKey, cleanParams, cleanEdits } from './ColorGrades.js';
import { LUTStudio } from '../../ui/menu/LUTStudio.js';

const clamp = n => Math.min(1, Math.max(0, n));
const SIZE = 32;

export class LUTEditor {
    constructor(pass, visualManager = null) {
        this.pass = pass;
        this.visualManager = visualManager;
        this.preservesBlack = true;
        this.currentTexture = pass.uniforms.lut.value;
        this.params = { ...NEUTRAL, intensity: 1 };
        this.name = 'Neutral';
        this.edits = {};
        this.size = SIZE;
        this.lastData = null;
        this.needsPreview = false;
        this.imported = null;
        this.visible = false;
        this._token = 0;
        this._timer = null;
        this._dirty = false;
        this._undo = [];
        this._redo = [];
    }

    // Video settings are authoritative outside the studio. Intensity alone
    // never repacks a volume, resets a look or starts an asset request.
    applySettings(settings) {
        if (Number.isFinite(settings.lutIntensity)) this.params.intensity = clamp(settings.lutIntensity / 100);
        if (settings.lutPreset !== undefined || settings.lutEdits !== undefined) {
            if (settings.lutEdits !== undefined) this.edits = cleanEdits(settings.lutEdits);
            const name = settings.lutPreset ?? this.name;
            this._select(LOOK_NAMES.includes(name) ? name : 'Standard');
            this._undo.length = this._redo.length = 0;
        } else this._applyMix();
        this._syncUI();
    }

    get base() {
        return this.name === 'Imported' ? this.imported.defaults : LOOKS[this.name];
    }

    _select(name) {
        this._token++;
        this._stopBake();
        this._dirty = false;
        this.name = name;
        const imported = name === 'Imported' ? this.imported : null;
        this.size = imported?.size ?? SIZE;
        Object.assign(this.params, NEUTRAL, this.base, this.edits[name]);
        this.bake();
    }

    _applyMix() {
        const amount = this.params.intensity;
        this.needsPreview = true;
        const active = amount > 0 && this.lastData !== null;
        this.pass.uniforms.intensity.value = amount;
        this.pass.uniforms.enabled.value = active;
        this.pass.enabled = active;
        const vm = this.visualManager;
        if (!vm?.combinedPass) return;
        const bars = this.params.letterbox * amount;
        const vignette = this.params.vignetting * amount;
        const enabled = bars > 0.001 || vignette > 0.001;
        const uniforms = vm.combinedPass.uniforms;
        uniforms.letterboxSize.value = bars;
        uniforms.vignetteDarkness.value = vignette;
        if (vm.unifiedPostPass) vm.unifiedPostPass.setCinematicEnabled(enabled);
        else uniforms.cinematicEnabled.value = enabled;
        if (vm.params) {
            vm.params.letterboxSize = bars;
            vm.params.vignetteDarkness = vignette;
            vm.params.cinematicEnabled = enabled;
        }
    }

    compare(position) {
        this.needsPreview = true;
        if (this.pass.uniforms.split) this.pass.uniforms.split.value = clamp(position);
    }

    bake() {
        this._stopBake();
        const source = this.name === 'Imported' ? this.imported.data : null;
        const count = this.size ** 3 * 3;
        if (source || !isIdentity(this.params)) {
            if (this.lastData?.length !== count) this.lastData = new Float32Array(count);
            bakeGrade(this.params, this.size, this.lastData, source);
            const previous = this.currentTexture;
            this.currentTexture = buildLUTTexture(this.lastData, this.size, previous);
            this.pass.uniforms.lut.value = this.currentTexture;
            this.pass.uniforms.lutSize.value = this.size;
            if (previous && previous !== this.currentTexture) previous.dispose();
        } else {
            // Neutral bypasses the lookup. Only materialize its table for export.
            this.lastData = null;
        }
        this._applyMix();
    }

    _stopBake() {
        if (this._timer !== null) clearTimeout(this._timer);
        this._timer = null;
    }

    _remember(stack) {
        if (stack.length >= 24) stack.shift();
        stack.push({ name: this.name, edits: this.edits, intensity: this.params.intensity });
    }

    _begin() {
        if (this._dirty) return;
        this._remember(this._undo);
        this._redo.length = 0;
        this._dirty = true;
        this._token++;
    }

    history(redo) {
        this.finish();
        const target = (redo ? this._redo : this._undo).pop();
        if (!target) return;
        this._remember(redo ? this._undo : this._redo);
        this.edits = target.edits;
        this.params.intensity = target.intensity;
        this._select(target.name);
        this._commit();
    }

    choose(name) {
        if (!LOOK_NAMES.includes(name) && !(name === 'Imported' && this.imported)) return;
        this.finish();
        if (name === this.name && !this.edits[name] && this.params.intensity === 1) {
            this._token++; // Also cancel any delayed file import.
            return;
        }
        this._begin();
        if (name !== 'Imported') {
            const fresh = factoryLook(name, this.edits);
            this.edits = fresh.lutEdits;
            this.params.intensity = fresh.lutIntensity / 100;
        }
        this._select(name);
        this._commit();
    }

    edit(key, n) {
        if (!Number.isFinite(n) || this.params[key] === n) return;
        const intensity = key === 'intensity';
        if (!intensity && !gradeKeys.includes(key)) return;
        this._begin();
        this.params[key] = intensity ? clamp(n) : cleanParams({ [key]: n })[key];
        if (intensity || frameKey(key)) this._applyMix();
        else if (this._timer === null) {
            // Coalesce high-frequency pointer events, but keep showing changes
            // during a long drag. The final value is flushed synchronously.
            this._timer = setTimeout(() => this.bake(), 32);
        }
    }

    finish() {
        if (!this._dirty) return;
        if (this._timer !== null) this.bake();
        const changes = {};
        for (const k of gradeKeys) {
            if (this.params[k] !== (this.base[k] ?? NEUTRAL[k])) changes[k] = this.params[k];
        }
        this.edits = { ...this.edits, [this.name]: changes };
        if (!Object.keys(changes).length) delete this.edits[this.name];
        this._dirty = false;
        this._commit();
    }

    reset() {
        this.finish();
        this._begin();
        this.edits = { ...this.edits };
        delete this.edits[this.name];
        this.params.intensity = 1;
        this._select(this.name);
        this._commit();
    }

    _commit() {
        this._syncUI();
        const settings = globalThis.window?.state?.settings;
        if (!settings) return;
        settings.lutEdits = { ...this.edits };
        delete settings.lutEdits.Imported;
        if (this.name !== 'Imported') settings.lutPreset = this.name;
        settings.lutIntensity = Math.round(this.params.intensity * 100);
        const saved = window.saveSettings?.(settings);
        if (saved === false) this.ui?.message('Storage unavailable · session only');
    }


    async importCube(file) {
        this.finish();
        const token = ++this._token;
        try {
            if (file.size > MAX_CUBE_BYTES) throw new Error('File exceeds 16 MB');
            const text = await file.text();
            if (token !== this._token) return false;
            const { data, size, params } = parseCubeLUT(text);
            const controls = cleanParams(params);
            // New native recipes are reversible. External and older cubes
            // already contain their color transform, so layer edits on top.
            const recipe = params?.recipe === 2;
            this.imported = {
                name: file.name, size, data: recipe ? null : data,
                defaults: recipe ? controls : {
                    letterbox: controls.letterbox ?? 0, vignetting: controls.vignetting ?? 0
                }
            };
            this._undo.length = this._redo.length = 0;
            this.edits = { ...this.edits };
            delete this.edits.Imported;
            this._select('Imported');
            this.ui?.section('Looks');
            this._syncUI();
            this.ui?.message('Imported · session only');
            return true;
        } catch (error) {
            if (token === this._token) this.ui?.message(error.message, true);
            return false;
        }
    }

    cubeText() {
        this.finish();
        const size = this.size;
        const data = this.lastData ?? bakeGrade(NEUTRAL, size, new Float32Array(size ** 3 * 3));
        const params = { ...this.params };
        if (this.name !== 'Imported' || !this.imported.data) params.recipe = 2;
        let text = 'TITLE "A.G.Y. ' + this.name + '"\n# AGY_PARAMS ' + JSON.stringify(params)
            + '\nLUT_3D_SIZE ' + size + '\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n';
        for (let i = 0; i < data.length; i += 3) {
            text += data[i].toFixed(6) + ' ' + data[i + 1].toFixed(6) + ' ' + data[i + 2].toFixed(6) + '\n';
        }
        return text;
    }

    exportCube() {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([this.cubeText()], { type: 'text/plain' }));
        link.download = 'AGY-' + this.name + '.cube';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    mount(parent = document.body) {
        this.parent = parent;
        return this;
    }

    _syncUI() {
        this.ui?.sync();
    }

    toggle() {
        if (!this.ui) this.ui = new LUTStudio(this, this.parent);
        this.visible = !this.visible;
        window.isStudioOpen = this.visible;
        if (this.visible) this.ui.open();
        else {
            this._token++;
            this.finish();
            this.ui.close();
        }
    }

    dispose() {
        this.finish();
        this._token++;
        this._stopBake();
        this.ui?.dispose();
        this.ui = this.lastData = this.imported = null;
        this.visible = false;
        this._undo.length = this._redo.length = 0;
        // The post pass owns the bound texture and disposes it on teardown.
        this.currentTexture = null;
        if (globalThis.window) window.isStudioOpen = false;
    }
}
