import { paintRange, rangeStage } from './MenuRange.js';
import { CONTROLS, NEUTRAL, LOOK_NAMES } from '../../engine/rendering/ColorGrades.js';

export function gradePicker() {
    return `<div class="grade-looks" role="group" aria-label="Color profile">
        ${LOOK_NAMES.map((name, i) => `<button type="button" data-look="${name}" aria-pressed="false"
            style="--x:${(i % 3) * 50}%;--y:${i < 3 ? 0 : 100}%"><span>${name}</span></button>`).join('')}
    </div>`;
}

export function paintLooks(root, active, edits, intensity = 100) {
    for (const button of root.querySelectorAll('[data-look]')) {
        const name = button.dataset.look;
        const edited = !!edits?.[name] || (name === active && intensity !== 100);
        button.title = edited ? 'Restore ' + name : name;
        button.setAttribute('aria-pressed', String(name === active));
        button.classList.toggle('edited', edited);
        button.setAttribute('aria-label', name + (edited ? ', edited. Select to restore' : ''));
    }
}


const tabs = ['Looks', 'Light', 'Color', 'Frame'];
const paths = {
    undo: 'M9 4 3 10l6 6M3 10h12a6 6 0 0 1 0 12',
    redo: 'M15 4l6 6-6 6m6-6H9a6 6 0 0 0 0 12',
    close: 'M5 5l14 14M19 5 5 19',
    preview: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
    split: 'M12 2v20M8 5H3v14h5M16 5h5v14h-5',
    import: 'M12 2v14m-6-6 6 6 6-6M3 17v4h18v-4',
    export: 'M12 16V2m-6 6 6-6 6 6M3 17v4h18v-4'
};
function icon(key) {
    return `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
}

function row(key, group = '') {
    const mix = key === 'intensity';
    const [label, min, max] = mix ? ['Intensity', 0, 100] : CONTROLS[key];
    const title = group ? group + ' ' + label : label;
    const slider = `<input type="range" data-key="${key}" aria-label="${title}" min="${min}" max="${max}"
        step="${mix ? 1 : 0.01}" data-unit="${mix ? '%' : ''}">`;
    return `<div class="grade-row" data-channel="${group ? label : ''}">
        <span>${label}</span>${rangeStage(slider)}
        <button data-default="${key}" aria-label="Reset ${title}" title="Reset ${title}"></button>
    </div>`;
}

function channelGroup(name, key) {
    return `<h3>${name}</h3>` + ['R','G','B'].map(c => row(key + c, name)).join('');
}

function layout() {
    const panes = [
        gradePicker() + '<button class="grade-imported" data-look="Imported" hidden></button>',
        ['exposure','contrast','highlights','shadows','whites','blacks'].map(k => row(k)).join(''),
        row('temperature') + row('saturation') + row('split') + channelGroup('Tint', 'tint')
            + channelGroup('Lift', 'lift') + channelGroup('Gain', 'gain'),
        row('vignetting') + row('letterbox') + `<div class="grade-aspects">
            <button data-aspect="0">Full</button><button data-aspect="1.85">1.85 ∶ 1</button>
            <button data-aspect="2.39">2.39 ∶ 1</button></div>`
    ];
    return `<section class="grade-panel">
        <header><h2 id="gradeTitle">LUT Studio</h2>
            <button data-lut="undo" aria-label="Undo" title="Undo (Ctrl Z)">${icon('undo')}</button>
            <button data-lut="redo" aria-label="Redo" title="Redo (Ctrl Shift Z)">${icon('redo')}</button>
            <button data-lut="preview" aria-label="Hide tools" title="Hide tools">${icon('preview')}</button>
            <button data-lut="close" aria-label="Close LUT Studio" title="Close (F9)">${icon('close')}</button>
        </header>
        <div class="grade-now"><strong></strong><button data-lut="compare" aria-pressed="false">${icon('split')} Compare</button></div>
        <nav role="tablist" aria-label="Grading tools">${tabs.map(t =>
            `<button role="tab" id="gradeTab${t}" aria-controls="grade${t}" data-section="${t}">${t}</button>`).join('')}</nav>
        <div class="grade-body">${panes.map((content, i) =>
            `<section role="tabpanel" id="grade${tabs[i]}" aria-labelledby="gradeTab${tabs[i]}">${content}</section>`).join('')}</div>
        ${row('intensity')}
        <div class="grade-note" role="status"></div>
        <footer><button data-lut="import" title="Import .cube">${icon('import')} Import</button>
            <input hidden type="file" accept=".cube">
            <button data-lut="export" title="Export .cube">${icon('export')} Export</button>
            <button data-lut="reset">Reset look</button>
        </footer>
    </section>
    <button class="grade-restore" data-lut="preview" hidden>Show tools</button>
    <div class="grade-compare" hidden>
        <input type="range" min="0" max="100" value="50" aria-label="Compare original and grade">
        <div class="grade-divider"><span>Original</span><i></i></div>
    </div>`;
}

export class LUTStudio {
    constructor(editor, parent) {
        this.editor = editor;
        const el = this.el = document.createElement('dialog');
        el.id = 'lut-editor';
        el.setAttribute('aria-labelledby', 'gradeTitle');
        el.innerHTML = layout();
        parent.append(el);
        this.panel = el.querySelector('.grade-panel');
        this.restore = el.querySelector('.grade-restore');
        this.split = el.querySelector('.grade-compare');
        this.importer = el.querySelector('[type=file]');
        this.sliders = el.querySelectorAll('[data-key]');
        this.onSize = () => {
            this.updateSplit();
            const ratio = window.innerWidth / window.innerHeight;
            for (const b of el.querySelectorAll('[data-aspect]')) {
                const target = Number(b.dataset.aspect);
                b.disabled = !!target && (target <= ratio || ratio < 0.2 * target);
            }
        };
        this.onHide = () => editor.finish();
        el.addEventListener('cancel', e => {
            e.preventDefault();
            editor.toggle();
        });
        for (const type of ['pointerdown','mousedown','mouseup','keyup','wheel']) {
            el.addEventListener(type, e => e.stopPropagation());
        }
        el.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'F9') {
                e.preventDefault();
                if (!e.repeat) editor.toggle();
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                editor.history(e.shiftKey);
            } else if (e.target.dataset.section && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                e.preventDefault();
                const i = tabs.indexOf(e.target.dataset.section);
                this.section(tabs[(i + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length], true);
            }
        });
        el.addEventListener('input', e => {
            const key = e.target.dataset.key;
            if (!key) return this.updateSplit();
            editor.edit(key, e.target.valueAsNumber / (key === 'intensity' ? 100 : 1));
            paintRange(e.target, true);
        });
        el.addEventListener('change', e => {
            if (e.target === this.importer && this.importer.files.length) {
                editor.importCube(this.importer.files[0]);
                this.importer.value = '';
            } else editor.finish();
        });
        el.addEventListener('click', e => this.click(e));
        this.section('Looks');
    }

    section(name, focus = false) {
        for (const button of this.el.querySelectorAll('[data-section]')) {
            const active = button.dataset.section === name;
            button.tabIndex = active ? 0 : -1;
            button.setAttribute('aria-selected', String(active));
            this.el.querySelector('#grade' + button.dataset.section).hidden = !active;
            if (active && focus) button.focus();
        }
        this.el.querySelector('.grade-body').scrollTop = 0;
    }

    click(event) {
        event.stopPropagation();
        const button = event.target.closest('button');
        if (!button) return;
        const { look, section, lut, aspect, default: key } = button.dataset;
        const editor = this.editor;
        this.message('');
        if (look) {
            const restore = button.classList.contains('edited');
            editor.choose(look);
            if (restore && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                button.animate?.([{ opacity: 0.65 }, { opacity: 1 }], { duration: 175, easing: 'ease-out' });
            }
        }
        else if (section) this.section(section);
        else if (key || aspect) {
            const bars = +aspect ? Math.max(0, 0.5 - innerWidth / innerHeight / (+aspect * 2)) : 0;
            const value = key === 'intensity' ? 1 : (editor.base[key] ?? NEUTRAL[key]);
            editor.edit(key || 'letterbox', key ? value : Math.round(bars * 100) / 100);
            editor.finish();
        } else if (lut === 'compare') {
            this.split.hidden = !this.split.hidden;
            button.setAttribute('aria-pressed', String(!this.split.hidden));
            this.updateSplit();
        } else if (lut === 'undo' || lut === 'redo') editor.history(lut === 'redo');
        else if (lut === 'reset') editor.reset();
        else if (lut === 'import') this.importer.click();
        else if (lut === 'export') editor.exportCube();
        else if (lut === 'preview') {
            this.panel.hidden = !this.panel.hidden;
            this.restore.hidden = !this.panel.hidden;
            (this.panel.hidden ? this.restore : this.panel.querySelector('[data-lut=preview]')).focus();
            this.updateSplit();
        } else if (lut === 'close') editor.toggle();
    }

    updateSplit() {
        if (this.split.hidden) return this.editor.compare(0);
        const slider = this.split.querySelector('input');
        const percent = slider.valueAsNumber;
        this.split.style.setProperty('--cut', percent + '%');
        this.editor.compare(percent * this.split.clientWidth / (100 * window.innerWidth));
    }

    message(text, error = false) {
        const note = this.el.querySelector('.grade-note');
        note.textContent = text;
        note.classList.toggle('error', error);
    }

    sync() {
        const ed = this.editor;
        paintLooks(this.el, ed.name, ed.edits, Math.round(ed.params.intensity * 100));
        this.el.querySelector('.grade-now strong').textContent = ed.name;
        const file = this.el.querySelector('.grade-imported');
        file.hidden = !ed.imported;
        file.textContent = ed.imported ? ed.imported.name + ' · session only' : '';
        this.el.querySelector('[data-lut=undo]').disabled = !ed._undo.length;
        this.el.querySelector('[data-lut=redo]').disabled = !ed._redo.length;
        for (const input of this.sliders) {
            const key = input.dataset.key;
            input.value = key === 'intensity' ? Math.round(100 * ed.params.intensity) : ed.params[key];
            paintRange(input);
        }
    }

    open() {
        this.pause = document.getElementById('pauseMenu');
        this.fromPause = this.pause?.style.display === 'flex';
        if (this.fromPause) this.pause.style.display = 'none';
        this.wasLocked = !!document.pointerLockElement;
        if (this.wasLocked) document.exitPointerLock();
        this.showHud = window.playerHud?.isVisible;
        if (this.showHud) window.playerHud.setVisible(false);
        window.player?.input?._resetInputs?.();
        this.message('');
        this.sync();
        this.panel.hidden = false;
        this.restore.hidden = true;
        this.el.showModal();
        this.onSize();
        window.addEventListener('resize', this.onSize);
        window.addEventListener('pagehide', this.onHide);
    }

    close() {
        this.disposeListeners();
        this.el.close();
        if (this.fromPause) {
            this.pause.style.display = 'flex';
            this.pause.querySelector('[data-action=pause-settings]')?.focus();
        } else if (window.inGame && window.gameState === 'PLAYING') {
            if (this.showHud) window.playerHud?.setVisible(true);
            if (this.wasLocked) window.player?.lock?.();
        }
    }

    disposeListeners() {
        this.editor.compare(0);
        window.removeEventListener('resize', this.onSize);
        window.removeEventListener('pagehide', this.onHide);
    }

    dispose() {
        this.disposeListeners();
        this.el.remove();
    }
}
