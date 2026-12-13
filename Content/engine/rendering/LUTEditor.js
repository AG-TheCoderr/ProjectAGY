import { buildLUTTexture, parseCubeLUT, createIdentityLUT } from './LUTPass.js?v=2';

/**
 * In-game LUT creator/importer & live grading studio.
 *
 * Sliders bake a grade into a 32^3 LUT on the CPU (once, on change),
 * then upload it as a 3D texture. The GPU cost stays flat no matter how
 * many grading operations you stack — it's always one texture sample.
 *
 * Features:
 *   - 3-Tier Accordion Dropdown UI (Basic, Advanced, Accessory)
 *   - Rec.709 Luminance-preserving photographic tone curves (Whites, Highlights, Shadows, Blacks)
 *   - Live Letterbox & Vignette controls wired to the cinematic post-processing pipeline
 *   - Real-time debounced baking to 32^3 volume
 *   - .cube Import & Export
 */
export class LUTEditor {
    constructor(lutPass, visualManager = null, size = 32) {
        this.pass = lutPass;
        this.visualManager = visualManager;
        this.size = size;
        this._loadToken = 0;
        this._bakeTimer = null;
        this._bakeData = null;
        this.currentTexture = (lutPass && lutPass.uniforms && lutPass.uniforms.lut) ? lutPass.uniforms.lut.value : null;
        this.lastData = null;

        this.params = {
            // Tier 1: Basic
            exposure:    0.0,  // -1 .. 1 (Brightness)
            contrast:    1.0,  //  0 .. 2
            saturation:  1.0,  //  0 .. 2
            temperature: 0.0,  // -1 (cool) .. 1 (warm)

            // Tier 2: Advanced (Tone Zones & Color Grading)
            whites:      0.0,  // -1 .. 1 (Specular peak headroom & white point)
            highlights:  0.0,  // -1 .. 1 (Bright areas & skies recovery/boost)
            shadows:     0.0,  // -1 .. 1 (Dark detail recovery)
            blacks:      0.0,  // -1 .. 1 (Deep shadow floor)

            tintR: 1.0,
            tintG: 1.0,
            tintB: 1.0,
            liftR: 0.0, liftG: 0.0, liftB: 0.0,   // shadows color (-0.5 .. 0.5)
            gainR: 1.0, gainG: 1.0, gainB: 1.0,   // highlights color (0 .. 2)

            // Tier 3: Accessory (Cinematic Overlays)
            letterbox:   0.0,  // 0 .. 0.4
            vignetting:  0.0,  // 0 .. 3.0

            intensity:   1.0
        };

        this.el = null;
        this.statusEl = null;
        this.visible = false;
    }

    /** Applies the grade chain to one RGB triplet. */
    _grade(r, g, b) {
        const p = this.params;

        // 1. Exposure (Brightness)
        const exp = Math.pow(2.0, p.exposure);
        r *= exp; g *= exp; b *= exp;

        // 2. Photographic Tone Curves: Whites, Highlights, Shadows
        // Evaluated on Rec.709 Luminance in Perceptual Brightness Space (sqrt)
        // to preserve chromaticity and prevent per-channel color distortion.
        if (p.shadows !== 0 || p.highlights !== 0 || p.whites !== 0) {
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            if (lum > 1e-5) {
                let y = Math.sqrt(lum); // Perceptual brightness in [0, 1]

                // 2a. SHADOWS: Recovers or deepens dark midtones on [0.05 .. 0.70]
                if (p.shadows !== 0) {
                    const wShadow = Math.sin(Math.PI * Math.min(1.0, y / 0.70));
                    if (p.shadows > 0) {
                        y += p.shadows * 0.40 * wShadow * (1.0 - y);
                    } else {
                        y += p.shadows * 0.40 * wShadow * y;
                    }
                }

                // 2b. HIGHLIGHTS: Tames or boosts bright areas on [0.25 .. 1.0], peaking at ~0.70
                // Pulling down (-1) reduces bright skies & glare by up to 60%!
                // Preserves pure specular whites unless Whites slider is pulled down.
                if (p.highlights !== 0) {
                    const t = Math.max(0, Math.min(1.0, (y - 0.25) / 0.75));
                    const wHighlight = Math.sin(Math.PI * t);
                    if (p.highlights < 0) {
                        y += p.highlights * 0.45 * wHighlight * y;
                    } else {
                        y += p.highlights * 0.35 * wHighlight * (1.0 - y * 0.3);
                    }
                }

                // 2c. WHITES: Sets the peak specular ceiling & white clipping threshold on [0.45 .. 1.0]
                // Pulling down (-1) lowers pure white to 0.55 (matte film look).
                // Boosting (+1) aggressively stretches near-whites into pure radiant white.
                if (p.whites !== 0) {
                    const smoothstep = (min, max, val) => {
                        const x = Math.max(0, Math.min(1, (val - min) / (max - min)));
                        return x * x * (3 - 2 * x);
                    };
                    const wWhite = smoothstep(0.45, 1.0, y);
                    if (p.whites > 0) {
                        y = 1.0 - (1.0 - y) * Math.pow(1.0 - p.whites * 0.75, wWhite);
                    } else {
                        y += p.whites * 0.45 * wWhite;
                    }
                }

                y = Math.max(0, Math.min(1, y));
                const newLum = y * y;
                const scale = newLum / lum;
                r *= scale; g *= scale; b *= scale;
            }
        }

        // 3. BLACKS: Sets the absolute black floor & shadow toe on [0.0 .. 0.35]
        // Boosting (+1) elevates pure black to 0.18 (matte film / faded shadows).
        // Lowering (-1) aggressively crushes dark shadows to pitch black.
        if (p.blacks !== 0) {
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            const y = Math.sqrt(Math.max(0, lum));
            const t = Math.max(0, Math.min(1.0, 1.0 - y / 0.35));
            const w = t * t * (3 - 2 * t); // Smooth weight centered at black

            if (p.blacks > 0) {
                const lift = p.blacks * 0.18 * w;
                r += lift; g += lift; b += lift;
            } else {
                const crush = (-p.blacks) * 0.15 * w;
                r = Math.max(0, r - crush);
                g = Math.max(0, g - crush);
                b = Math.max(0, b - crush);
            }
        }

        // 3. Lift (shadows) / Gain (highlights)
        r = (r + p.liftR * (1.0 - r)) * p.gainR;
        g = (g + p.liftG * (1.0 - g)) * p.gainG;
        b = (b + p.liftB * (1.0 - b)) * p.gainB;

        // 4. Contrast around 0.5 pivot
        r = (r - 0.5) * p.contrast + 0.5;
        g = (g - 0.5) * p.contrast + 0.5;
        b = (b - 0.5) * p.contrast + 0.5;

        // 5. Temperature (warm pushes R up / B down)
        r += p.temperature * 0.08;
        b -= p.temperature * 0.08;

        // 6. Saturation (Rec.709 luminance)
        const lum = r * 0.2126 + g * 0.7152 + b * 0.0722;
        r = lum + (r - lum) * p.saturation;
        g = lum + (g - lum) * p.saturation;
        b = lum + (b - lum) * p.saturation;

        // 7. Tint multiply
        r *= p.tintR; g *= p.tintG; b *= p.tintB;

        return [
            r < 0 ? 0 : (r > 1 ? 1 : r),
            g < 0 ? 0 : (g > 1 ? 1 : g),
            b < 0 ? 0 : (b > 1 ? 1 : b)
        ];
    }

    /** Updates live letterbox and vignetting uniforms on the combined cinematic pass. */
    _updateAccessories() {
        const vm = this.visualManager || window.visualManager;
        const combinedPass = vm ? vm.combinedPass : null;
        if (!combinedPass) return;

        const lb = this.params.letterbox !== undefined ? this.params.letterbox : 0.0;
        const vig = this.params.vignetting !== undefined ? this.params.vignetting : 0.0;
        const active = (lb > 0.001 || vig > 0.001);

        combinedPass.uniforms.letterboxSize.value = lb;
        combinedPass.uniforms.vignetteDarkness.value = vig;

        if (vm.unifiedPostPass && typeof vm.unifiedPostPass.setCinematicEnabled === 'function') {
            vm.unifiedPostPass.setCinematicEnabled(active);
        } else {
            combinedPass.uniforms.cinematicEnabled.value = active;
            const filtreActive = vm.params && (
                vm.params.filtreBrightness !== 1.0 ||
                vm.params.filtreContrast !== 1.0 ||
                vm.params.filtreSaturation !== 1.0
            );
            combinedPass.enabled = active || !!filtreActive;
        }

        if (vm.params) {
            vm.params.letterboxSize = lb;
            vm.params.vignetteDarkness = vig;
            vm.params.cinematicEnabled = active;
            if (vm.cinematicFolder) {
                vm.cinematicFolder.controllers.forEach(c => c.updateDisplay());
            }
        }
    }

    /** Rebuilds the LUT from current params and uploads it. */
    bake() {
        const size = this.size;
        const len = size * size * size * 3;
        if (!this._bakeData || this._bakeData.length !== len) {
            this._bakeData = new Float32Array(len);
        }
        const data = this._bakeData;
        let i = 0;

        for (let bi = 0; bi < size; bi++) {
            for (let gi = 0; gi < size; gi++) {
                for (let ri = 0; ri < size; ri++) {
                    const [r, g, b] = this._grade(
                        ri / (size - 1),
                        gi / (size - 1),
                        bi / (size - 1)
                    );
                    data[i++] = r; data[i++] = g; data[i++] = b;
                }
            }
        }

        this._upload(data, size);
        this.lastData = data;
    }

    _upload(data, size) {
        if (this.currentTexture) this.currentTexture.dispose();
        this.currentTexture = buildLUTTexture(data, size);
        this.pass.uniforms.lut.value = this.currentTexture;
        this.pass.uniforms.lutSize.value = size;
        this.pass.uniforms.intensity.value = this.params.intensity;
        const isActive = this.params.intensity > 0.001;
        this.pass.uniforms.enabled.value = isActive;
        this.pass.enabled = isActive;
    }

    /** Synchronizes all DOM slider inputs and numeric labels with this.params. */
    _syncUI() {
        if (!this.el) return;
        this.el.querySelectorAll('input[type=range]').forEach(inp => {
            const k = inp.dataset.key;
            if (k in this.params) {
                inp.value = this.params[k];
                const valSpan = this.el.querySelector(`[data-val="${k}"]`);
                if (valSpan) valSpan.textContent = Number(this.params[k]).toFixed(2);
            }
        });
    }

    /** Loads an external .cube file (from a file input) and restores slider values if present. */
    async importCube(file) {
        const token = ++this._loadToken;
        try {
            const text = await file.text();
            if (token !== this._loadToken) return;
            const { data, size, params } = parseCubeLUT(text);
            if (token !== this._loadToken) return;
            this.size = size;
            this._upload(data, size);
            this.lastData = data;

            if (params && typeof params === 'object') {
                const keepIntensity = this.params.intensity;
                Object.assign(this.params, params);
                if (keepIntensity !== undefined) {
                    this.params.intensity = keepIntensity;
                    if (this.pass?.uniforms?.['intensity']) {
                        this.pass.uniforms['intensity'].value = keepIntensity;
                    }
                }
                this._syncUI();
                this._updateAccessories();
                if (this.statusEl) {
                    this.statusEl.textContent = `Loaded: ${file.name} (${size}³ + all sliders restored)`;
                    this.statusEl.style.color = '#38ef7d';
                }
            } else {
                if (this.statusEl) {
                    this.statusEl.textContent = `Loaded raw .cube: ${file.name} (${size}³)`;
                    this.statusEl.style.color = '#ffb74d';
                }
            }
        } catch (err) {
            if (token !== this._loadToken) return;
            console.error('Failed to load .cube LUT:', err);
            if (this.statusEl) {
                this.statusEl.textContent = 'Error: ' + err.message;
                this.statusEl.style.color = '#ff4d4d';
            }
        }
    }

    /** Loads a bundled preset from URL. */
    async loadPreset(url, name) {
        const token = ++this._loadToken;
        try {
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const text = await resp.text();
            if (token !== this._loadToken) return;
            const { data, size, params } = parseCubeLUT(text);
            if (token !== this._loadToken) return;
            this.size = size;
            this._upload(data, size);
            this.lastData = data;

            if (params && typeof params === 'object') {
                const keepIntensity = this.params.intensity;
                Object.assign(this.params, params);
                if (keepIntensity !== undefined) {
                    this.params.intensity = keepIntensity;
                    if (this.pass?.uniforms?.['intensity']) {
                        this.pass.uniforms['intensity'].value = keepIntensity;
                    }
                }
                this._syncUI();
                this._updateAccessories();
            }

            if (this.statusEl) {
                this.statusEl.textContent = `Preset active: ${name} (${size}³)`;
                this.statusEl.style.color = '#38ef7d';
            }
        } catch (err) {
            if (token !== this._loadToken) return;
            console.error('Failed to load preset:', err);
            if (this.statusEl) {
                this.statusEl.textContent = 'Preset error: ' + err.message;
                this.statusEl.style.color = '#ff4d4d';
            }
        }
    }

    /** Exports the current LUT as a .cube file download with embedded slider parameters. */
    exportCube(filename = 'grade.cube') {
        if (!this.lastData) this.bake();
        const size = this.size;
        const metaJson = JSON.stringify(this.params);
        let out = `TITLE "In-Game Grade"\n# AGY_PARAMS ${metaJson}\nLUT_3D_SIZE ${size}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n\n`;
        for (let i = 0; i < size * size * size; i++) {
            out += `${this.lastData[i * 3].toFixed(6)} ${this.lastData[i * 3 + 1].toFixed(6)} ${this.lastData[i * 3 + 2].toFixed(6)}\n`;
        }
        const blob = new Blob([out], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        if (this.statusEl) {
            this.statusEl.textContent = `Exported: ${filename} (with slider parameters)`;
            this.statusEl.style.color = '#38ef7d';
        }
    }

    reset() {
        this._loadToken++;
        const keepIntensity = this.params.intensity !== undefined ? this.params.intensity : 1.0;
        this.size = 32;
        Object.assign(this.params, {
            exposure: 0, contrast: 1, saturation: 1, temperature: 0,
            whites: 0, highlights: 0, shadows: 0, blacks: 0,
            tintR: 1, tintG: 1, tintB: 1,
            liftR: 0, liftG: 0, liftB: 0,
            gainR: 1, gainG: 1, gainB: 1,
            letterbox: 0, vignetting: 0,
            intensity: keepIntensity
        });
        const id = createIdentityLUT(this.size);
        this._upload(id.data, id.size);
        this.lastData = id.data;
        this._updateAccessories();
        this._syncUI();

        if (this.statusEl) {
            this.statusEl.textContent = 'LUT & Accessories reset to defaults';
            this.statusEl.style.color = '#dfe6f0';
        }
    }

    // ---- UI ----

    mount(parent = document.body) {
        if (this.el) return this;

        const el = document.createElement('div');
        el.id = 'lut-editor';
        el.style.cssText = `
            position:fixed; top:12px; right:12px; width:284px;
            background:rgba(10,12,16,0.96); color:#dfe6f0;
            font:12px/1.5 'Share Tech Mono', monospace;
            padding:12px; border:1px solid #2a3340; border-radius:8px;
            box-shadow: 0 10px 40px rgba(0,0,0,0.75);
            z-index:9999; display:none; max-height:90vh; overflow-y:auto;
        `;

        // Prevent game controls / abilities from triggering when interacting with the editor
        ['mousedown', 'pointerdown', 'mouseup', 'click'].forEach(evt => {
            el.addEventListener(evt, e => e.stopPropagation());
        });
        ['keydown', 'keyup'].forEach(evt => {
            el.addEventListener(evt, e => {
                if (e.key === 'F9' || e.code === 'F9') return; // Allow F9 to toggle editor
                e.stopPropagation();
            });
        });

        // 3-Tier Definition per user wireframe & spec
        const tiers = [
            {
                id: 'tier1',
                title: 'Basic',
                badge: 'Tier 1',
                defaultOpen: true,
                sliders: [
                    ['exposure',    'Brightness',  -1,   1,   0.01],
                    ['contrast',    'Contrast',     0,   2,   0.01],
                    ['saturation',  'Saturation',   0,   2,   0.01],
                    ['temperature', 'Temperature', -1,   1,   0.01]
                ]
            },
            {
                id: 'tier2',
                title: 'Advanced',
                badge: 'Tier 2',
                defaultOpen: true,
                sliders: [
                    ['whites',      'Whites',      -1,   1,   0.01],
                    ['highlights',  'Highlights',  -1,   1,   0.01],
                    ['shadows',     'Shadows',     -1,   1,   0.01],
                    ['blacks',      'Blacks',      -1,   1,   0.01],
                    ['tintR',       'Tint R',       0,   2,   0.01],
                    ['tintG',       'Tint G',       0,   2,   0.01],
                    ['tintB',       'Tint B',       0,   2,   0.01],
                    ['gainR',       'Gain R',       0,   2,   0.01],
                    ['gainG',       'Gain G',       0,   2,   0.01],
                    ['gainB',       'Gain B',       0,   2,   0.01],
                    ['liftR',       'Lift R',      -0.5, 0.5, 0.01],
                    ['liftG',       'Lift G',      -0.5, 0.5, 0.01],
                    ['liftB',       'Lift B',      -0.5, 0.5, 0.01],
                    ['intensity',   'Intensity',    0,   1,   0.01]
                ]
            },
            {
                id: 'tier3',
                title: 'Accessory',
                badge: 'Tier 3',
                defaultOpen: true,
                sliders: [
                    ['letterbox',   'Letterbox (Bars)',     0,   0.4, 0.01],
                    ['vignetting',  'Vignette (Falloff)',   0,   3.0, 0.05]
                ]
            }
        ];

        el.innerHTML = `
            <div id="lut-header" style="font-weight:bold;margin-bottom:8px;letter-spacing:1px;display:flex;justify-content:space-between;align-items:center;user-select:none;cursor:grab;padding-bottom:6px;border-bottom:1px solid #1f2733;">
                <span style="display:flex;align-items:center;gap:6px;">
                    <span style="display:inline-block;width:7px;height:7px;background:#38ef7d;border-radius:50%;"></span>
                    LUT STUDIO
                </span>
                <div style="display:flex;gap:6px;align-items:center;">
                    <button data-act="bypass" style="font-size:10px;padding:2px 7px;background:#14221a;color:#38ef7d;border:1px solid #38ef7d;border-radius:3px;cursor:pointer;">ACTIVE</button>
                    <button data-act="close" style="color:#8892b0;font-size:14px;cursor:pointer;background:none;border:none;padding:0 4px;">✕</button>
                </div>
            </div>
            <div id="lut-tiers-container"></div>
            <div id="lut-status" style="font-size:11px;color:#8892b0;margin:6px 0;min-height:14px;word-break:break-all;"></div>
        `;

        // Draggable window via header
        const header = el.querySelector('#lut-header');
        let isDragging = false, startX, startY, origX, origY;
        header.addEventListener('pointerdown', (e) => {
            if (e.target.tagName === 'BUTTON') return;
            isDragging = true;
            header.style.cursor = 'grabbing';
            startX = e.clientX;
            startY = e.clientY;
            const rect = el.getBoundingClientRect();
            origX = rect.left;
            origY = rect.top;
            header.setPointerCapture(e.pointerId);
        });
        header.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            el.style.left = `${origX + (e.clientX - startX)}px`;
            el.style.top = `${origY + (e.clientY - startY)}px`;
            el.style.right = 'auto';
        });
        const stopDrag = () => {
            isDragging = false;
            header.style.cursor = 'grab';
        };
        header.addEventListener('pointerup', stopDrag);
        header.addEventListener('pointercancel', stopDrag);

        // Header actions
        el.querySelector('[data-act="close"]').onclick = () => this.toggle();
        const bypassBtn = el.querySelector('[data-act="bypass"]');
        bypassBtn.onclick = () => {
            this.pass.enabled = !this.pass.enabled;
            const vm = this.visualManager || window.visualManager;
            if (vm) {
                const lb = this.params.letterbox || 0;
                const vig = this.params.vignetting || 0;
                if (lb > 0.001 || vig > 0.001) {
                    if (vm.unifiedPostPass && typeof vm.unifiedPostPass.setCinematicEnabled === 'function') {
                        vm.unifiedPostPass.setCinematicEnabled(this.pass.enabled);
                    } else if (vm.combinedPass) {
                        vm.combinedPass.enabled = this.pass.enabled;
                    }
                }
            }
            if (this.pass.enabled) {
                bypassBtn.textContent = 'ACTIVE';
                bypassBtn.style.color = '#38ef7d';
                bypassBtn.style.borderColor = '#38ef7d';
                bypassBtn.style.background = '#14221a';
            } else {
                bypassBtn.textContent = 'BYPASS';
                bypassBtn.style.color = '#ff9800';
                bypassBtn.style.borderColor = '#ff9800';
                bypassBtn.style.background = '#281c0e';
            }
        };

        this.statusEl = el.querySelector('#lut-status');
        const tiersContainer = el.querySelector('#lut-tiers-container');

        // Debounce baking for color parameters
        const scheduleBake = () => {
            if (this._bakeTimer) clearTimeout(this._bakeTimer);
            this._bakeTimer = setTimeout(() => {
                this._bakeTimer = null;
                this.bake();
            }, 40);
        };

        // Build Accordion Tiers
        for (const tier of tiers) {
            const tierSection = document.createElement('div');
            tierSection.style.cssText = 'margin-bottom:8px; border:1px solid #1f2733; border-radius:5px; overflow:hidden; background:#0e1218;';

            // Tier Header
            const tierHeader = document.createElement('div');
            tierHeader.style.cssText = `
                display:flex; justify-content:space-between; align-items:center;
                padding:6px 8px; background:#141a24; cursor:pointer; user-select:none;
                border-bottom:1px solid ${tier.defaultOpen ? '#1f2733' : 'transparent'};
                transition: background 0.15s ease;
            `;
            tierHeader.innerHTML = `
                <span style="display:flex; align-items:center; gap:6px; font-weight:bold; font-size:11px; color:#eceae3;">
                    <span class="tier-arrow" style="display:inline-block; font-size:9px; color:#8892b0; transform:${tier.defaultOpen ? 'rotate(0deg)' : 'rotate(-90deg)'}; transition:transform 0.2s ease;">▼</span>
                    <span>${tier.title}</span>
                </span>
                <span style="font-size:9px; padding:1px 5px; border-radius:3px; background:#1e2634; color:#78889b;">${tier.badge}</span>
            `;

            // Tier Content
            const tierContent = document.createElement('div');
            tierContent.style.cssText = `
                padding:8px 8px 4px 8px;
                display:${tier.defaultOpen ? 'block' : 'none'};
            `;

            // Toggle Accordion on click
            tierHeader.onclick = () => {
                const isOpen = tierContent.style.display !== 'none';
                tierContent.style.display = isOpen ? 'none' : 'block';
                const arrow = tierHeader.querySelector('.tier-arrow');
                if (arrow) arrow.style.transform = isOpen ? 'rotate(-90deg)' : 'rotate(0deg)';
                tierHeader.style.borderBottomColor = isOpen ? 'transparent' : '#1f2733';
            };

            // Build Sliders within Tier
            for (const [key, label, min, max, step] of tier.sliders) {
                const row = document.createElement('div');
                row.style.cssText = 'margin-bottom:5px;';
                row.innerHTML = `
                    <label style="display:flex;justify-content:space-between;font-size:11px;color:#b0bac8;">
                        <span>${label}</span><span data-val="${key}" style="color:#38ef7d;">${this.params[key].toFixed(2)}</span>
                    </label>
                    <input type="range" min="${min}" max="${max}" step="${step}"
                           value="${this.params[key]}" data-key="${key}"
                           style="width:100%;cursor:pointer;accent-color:#ff2f2f;">
                `;
                row.querySelector('input').addEventListener('input', (e) => {
                    const v = parseFloat(e.target.value);
                    this.params[key] = v;
                    el.querySelector(`[data-val="${key}"]`).textContent = v.toFixed(2);

                    if (key === 'letterbox' || key === 'vignetting') {
                        this._updateAccessories();
                    } else if (key === 'intensity') {
                        this.pass.uniforms.intensity.value = v;
                        this.pass.enabled = (v > 0.001);
                        if (window.state && window.state.settings) {
                            window.state.settings.lutIntensity = Math.round(v * 100);
                            const slider = document.querySelector('input[data-set="lutIntensity"]');
                            if (slider) {
                                slider.value = Math.round(v * 100);
                                slider.style.setProperty('--v', Math.round(v * 100) + '%');
                                const out = slider.closest('.ctl-r')?.querySelector('output') || slider.closest('.ctl')?.querySelector('output');
                                if (out) out.textContent = Math.round(v * 100) + '%';
                            }
                            if (typeof window.saveSettings === 'function') {
                                window.saveSettings(window.state.settings);
                            }
                        }
                    } else {
                        scheduleBake();
                    }
                });
                tierContent.appendChild(row);
            }

            tierSection.appendChild(tierHeader);
            tierSection.appendChild(tierContent);
            tiersContainer.appendChild(tierSection);
        }

        // Footer buttons
        const btns = document.createElement('div');
        btns.style.cssText = 'margin-top:8px;';
        btns.innerHTML = `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;width:100%;">
                <button data-act="preset-standard" style="padding:6px 4px;cursor:pointer;background:#14221a;color:#38ef7d;border:1px solid #38ef7d;border-radius:4px;font-family:inherit;font-size:11px;font-weight:bold;letter-spacing:0.5px;">Standard</button>
                <button data-act="preset-cinematic" style="padding:6px 4px;cursor:pointer;background:#281822;color:#ff6bc9;border:1px solid #ff4081;border-radius:4px;font-family:inherit;font-size:11px;font-weight:bold;letter-spacing:0.5px;">Cinematic</button>
            </div>
            <div style="display:flex;gap:6px;width:100%;margin-top:6px;">
                <button data-act="export" style="flex:1;padding:5px 4px;cursor:pointer;background:#1e2530;color:#fff;border:1px solid #3a4555;border-radius:4px;font-family:inherit;font-size:11px;">Export .cube</button>
                <button data-act="reset" style="flex:1;padding:5px 4px;cursor:pointer;background:#1e2530;color:#fff;border:1px solid #3a4555;border-radius:4px;font-family:inherit;font-size:11px;">Reset</button>
            </div>
            <label style="width:100%;margin-top:6px;padding:6px 4px;text-align:center;border:1px dashed #3a4450;border-radius:4px;background:#141922;cursor:pointer;font-size:11px;display:block;">
                Import .cube File<input type="file" accept=".cube" style="display:none;">
            </label>
        `;
        btns.querySelector('[data-act="preset-standard"]').onclick = () => {
            this.loadPreset('./assets/lut/Standard.cube', 'Standard');
            if (window.state && window.state.settings) {
                window.state.settings.lutPreset = 'Standard';
                const sel = document.querySelector('select[data-set="lutPreset"]');
                if (sel) sel.value = 'Standard';
                if (typeof window.saveSettings === 'function') window.saveSettings(window.state.settings);
            }
        };
        btns.querySelector('[data-act="preset-cinematic"]').onclick = () => {
            this.loadPreset('./assets/lut/Cinematic.cube', 'Cinematic');
            if (window.state && window.state.settings) {
                window.state.settings.lutPreset = 'Cinematic';
                const sel = document.querySelector('select[data-set="lutPreset"]');
                if (sel) sel.value = 'Cinematic';
                if (typeof window.saveSettings === 'function') window.saveSettings(window.state.settings);
            }
        };
        btns.querySelector('[data-act="export"]').onclick = () => this.exportCube();
        btns.querySelector('[data-act="reset"]').onclick = () => {
            this.reset();
            if (window.state && window.state.settings) {
                window.state.settings.lutPreset = 'Neutral';
                const sel = document.querySelector('select[data-set="lutPreset"]');
                if (sel) sel.value = 'Neutral';
                if (typeof window.saveSettings === 'function') window.saveSettings(window.state.settings);
            }
        };
        btns.querySelector('input[type=file]').onchange = (e) => {
            if (e.target.files && e.target.files[0]) {
                this.importCube(e.target.files[0]);
            }
        };
        el.appendChild(btns);

        parent.appendChild(el);
        this.el = el;
        return this;
    }

    toggle() {
        this.visible = !this.visible;
        window.isStudioOpen = this.visible;
        if (this.el) {
            this.el.style.display = this.visible ? 'block' : 'none';
        }
        // If opening the LUT editor during gameplay, exit pointer lock so the cursor can move
        if (this.visible && document.pointerLockElement) {
            document.exitPointerLock();
        }
    }

    dispose() {
        if (this._bakeTimer) {
            clearTimeout(this._bakeTimer);
            this._bakeTimer = null;
        }
        this._loadToken++;
        this._bakeData = null;
        this.lastData = null;
        if (this.currentTexture) {
            this.currentTexture.dispose();
            this.currentTexture = null;
        }
        if (this.el) {
            this.el.remove();
            this.el = null;
        }
        window.isStudioOpen = false;
    }
}
