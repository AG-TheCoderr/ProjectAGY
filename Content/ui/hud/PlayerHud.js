/**
 * PROJECT A.G.Y — Player HUD Controller
 * Standalone Bottom-Left Cluster (Stamina, Teleport Pips, Katana/Grab Stance, Vitality Bar)
 */

import { eventBus } from '../../engine/events/GameEventBus.js';
import { GameEvents } from '../../engine/events/GameEvents.js';

export class PlayerHud {
    constructor(parentContainer = document.body) {
        this.parent = parentContainer;
        this.maxHealth = 100;
        this.currentHealth = 100;
        this.currentStamina = 100;
        this.teleCharges = 3;
        this.mode = 'KATANA';

        // Pending timeout IDs — stored so we can cancel before re-queuing
        // and clear them all in dispose() to prevent memory leaks or crashes.
        this._ghostTimeout = null;
        this._flashTimeout = null;
        this._stamBurstTimeout = null;
        this._stamGhostTimeout = null;
        this._stamDeniedTimeout = null;
        this._stamRefundTimeout = null;
        this._teleIconTimeout = null;
        this._damageFlashTimeout = null;
        this._toastTimeout = null;
        this._eventUnsubs = null;
        this._pendingStamGhostPct = 100;
        this._lastStamState = 'normal';
        this._lastStamInt = 100;
        this._lastStamDraining = false;
        this._lastStamRegen = false;
        this._lastTeleRendered = -1;
        this._lastTeleCapRendered = -1;

        // Pre-bound zero-GC timer callbacks (eliminates per-frame closure allocations while sprinting)
        this._onStamBurstDone = () => {
            this._stamBurstTimeout = null;
            if (this.nodeVbar) this.nodeVbar.classList.remove('burst');
        };
        this._onStamGhostDone = () => {
            this._stamGhostTimeout = null;
            if (this.stamGhost) this.stamGhost.style.height = `${this._pendingStamGhostPct}%`;
        };
        this._onStamDeniedDone = () => {
            this._stamDeniedTimeout = null;
            if (this.nodeVbar) this.nodeVbar.classList.remove('denied');
        };
        this._onStamRefundDone = () => {
            this._stamRefundTimeout = null;
            if (this.nodeVbar) this.nodeVbar.classList.remove('refund');
        };
        this._onTeleIconDone = () => {
            this._teleIconTimeout = null;
            if (this.teleIcon) this.teleIcon.classList.remove('used');
        };

        // Crosshair dynamic styling & parameters (matching original tuner)
        this.crosshairParams = {
            size: 5,
            color: '#ffffff',
            opacity: 1.0,
            isCircle: true,
            smartContrast: true,
            hideIn1P: true
        };
        this.crosshairUI = (typeof document !== 'undefined') ? document.getElementById('crosshair') : null;
        this.perspectiveMode = 'THIRD_PERSON';
        this.applyCrosshairStyles();

        this._buildDom();
        this.initEventSubscriptions();
    }

    _buildDom() {
        // 1. Damage Flash Vignette
        this.damageFlash = document.createElement('div');
        this.damageFlash.id = 'damageFlash';
        this.parent.appendChild(this.damageFlash);

        // 2. HUD Root
        this.root = document.createElement('div');
        this.root.id = 'sketchHudRoot';
        // Initially hidden until gameplay starts (pointer lock engaged)
        this.root.style.display = 'none';

        this.root.innerHTML = `
            <!-- 1. TALL VERTICAL BAR (LEFT): STAMINA GAUGE -->
            <div class="hud-vertical-bar" id="nodeVbar">
                <div class="v-track">
                    <div class="v-ticks" aria-hidden="true">
                        <span class="v-tick" style="bottom:25%"></span>
                        <span class="v-tick v-tick-mid" style="bottom:50%"></span>
                        <span class="v-tick" style="bottom:75%"></span>
                    </div>
                    <div class="v-threshold" id="stamThreshold" style="bottom:30%" aria-hidden="true"></div>
                    <div class="v-ghost" id="stamGhost"></div>
                    <div class="v-fill" id="stamFill">
                        <div class="v-tip" aria-hidden="true"></div>
                    </div>
                </div>
                <div class="v-readout" id="stamReadout">
                    <span class="v-num" id="stamVal">100</span>
                    <span class="v-lbl" id="stamLbl">STM</span>
                </div>
            </div>

            <!-- 2. TOP HEXAGON: TELEPORT DASH PIPS -->
            <div class="hud-hex-top" id="nodeHex1">
                <div class="hex-shape">
                    <!-- Crisp Vector SVG Border -->
                    <svg class="hex-svg-border" viewBox="0 0 100 100">
                        <polygon points="50,1.5 98.5,25.5 98.5,74.5 50,98.5 1.5,74.5 1.5,25.5" />
                    </svg>
                    <span class="hex-key-hint">E</span>
                    <svg class="tele-icon" id="teleIcon" viewBox="0 0 44 44" fill="none">
                        <polygon class="tele-trail-2" points="8,16 16,22 8,28 11,22" />
                        <polygon class="tele-trail-1" points="16,13 26,22 16,31 19,22" />
                        <polygon class="tele-lead" points="25,10 38,22 25,34 28.5,22" />
                        <line class="tele-streak" x1="3" y1="22" x2="16" y2="22" stroke-width="1.8" stroke-dasharray="2 2" stroke-linecap="round" />
                    </svg>
                    <div class="hex-pips" id="hexPipsContainer">
                        <span class="h-pip active" id="hpip1"></span>
                        <span class="h-pip active" id="hpip2"></span>
                        <span class="h-pip active" id="hpip3"></span>
                        <span class="h-pip" id="hpip4" style="display:none"></span>
                        <span class="h-pip" id="hpip5" style="display:none"></span>
                        <span class="h-pip" id="hpip6" style="display:none"></span>
                    </div>
                </div>
            </div>

            <!-- 3. MID-RIGHT HEXAGON: WEAPON STANCE / TELEKINESIS GRAB -->
            <div class="hud-hex-mid" id="nodeHex2">
                <div class="hex-mid-shape" id="hexMid">
                    <!-- Crisp Vector SVG Border -->
                    <svg class="hex-svg-border" viewBox="0 0 100 100">
                        <polygon points="50,1.5 98.5,25.5 98.5,74.5 50,98.5 1.5,74.5 1.5,25.5" />
                    </svg>
                    <span class="hex-key-hint">X</span>
                    <svg class="blade-icon" id="bladeSvg" viewBox="0 0 100 24">
                        <path class="blade-path" id="bladePath" d="M5 18 L75 8 Q88 6 96 2 Q84 10 70 14 L10 20 Z"/>
                        <rect x="0" y="17" width="14" height="4" rx="1.5" fill="#ffffff" opacity="0.85"/>
                    </svg>
                    <span class="hex-sub" id="modeName">KATANA</span>
                </div>
            </div>

            <!-- 4. BOTTOM HORIZONTAL BAR: VITALITY WITH GHOST TRAIL -->
            <div class="hud-horizontal-bar" id="nodeHbar">
                <div class="hp-info-row">
                    <span class="hp-title">VITALITY</span>
                    <div class="hp-readout">
                        <span class="bold" id="hpVal">100</span>
                        <span class="dim" id="hpMaxVal">/ 100</span>
                    </div>
                </div>
                <div class="hp-track">
                    <div class="hp-ghost" id="hpGhost"></div>
                    <div class="hp-fill" id="hpFill"></div>
                </div>
            </div>
        `;
        this.parent.appendChild(this.root);

        // Cache element references
        this.hpVal = this.root.querySelector('#hpVal');
        this.hpMaxVal = this.root.querySelector('#hpMaxVal');
        this.hpFill = this.root.querySelector('#hpFill');
        this.hpGhost = this.root.querySelector('#hpGhost');
        this.nodeVbar = this.root.querySelector('#nodeVbar');
        this.stamFill = this.root.querySelector('#stamFill');
        this.stamGhost = this.root.querySelector('#stamGhost');
        this.stamThreshold = this.root.querySelector('#stamThreshold');
        this.stamVal = this.root.querySelector('#stamVal');
        this.stamLbl = this.root.querySelector('#stamLbl');
        this.hexMid = this.root.querySelector('#hexMid');
        this.modeName = this.root.querySelector('#modeName');
        this.teleIcon = this.root.querySelector('#teleIcon');
        this.pips = [
            this.root.querySelector('#hpip1'),
            this.root.querySelector('#hpip2'),
            this.root.querySelector('#hpip3'),
            this.root.querySelector('#hpip4'),
            this.root.querySelector('#hpip5'),
            this.root.querySelector('#hpip6')
        ];
        this.maxTeleCharges = 3;

        // 3. In-game Floating Toast Banner
        this.toastEl = document.createElement('div');
        this.toastEl.id = 'agyHudToast';
        this.toastEl.style.cssText = `
            position: fixed;
            bottom: 112px;
            left: 50%;
            transform: translateX(-50%) translateY(8px);
            z-index: 950;
            padding: 7px 16px;
            background: rgba(8, 10, 14, 0.88);
            border: 1px solid rgba(255, 255, 255, 0.18);
            border-left: 3px solid var(--accent, #ff2f2f);
            border-radius: 4px;
            color: #f4f1ea;
            font-family: 'Share Tech Mono', monospace;
            font-size: 11.5px;
            font-weight: 700;
            letter-spacing: 0.18em;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.18s ease, transform 0.18s ease;
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.6);
        `;
        this.parent.appendChild(this.toastEl);
    }

    /**
     * Update player health gauge
     * @param {number} current - current health value
     * @param {number} max - max health value (default 100)
     */
    setHealth(current, max = 100) {
        this.maxHealth = Math.max(1, max);
        const prevHealth = this.currentHealth;
        this.currentHealth = Math.max(0, Math.min(this.maxHealth, current));

        if (this.hpVal) this.hpVal.textContent = Math.round(this.currentHealth);
        if (this.hpMaxVal) this.hpMaxVal.textContent = `/ ${Math.round(this.maxHealth)}`;

        const pct = (this.currentHealth / this.maxHealth) * 100;
        if (this.hpFill) {
            this.hpFill.style.width = `${pct}%`;

            // Flash effect if damage was sustained
            if (this.currentHealth < prevHealth) {
                this.hpFill.classList.add('flash');
                clearTimeout(this._flashTimeout);
                this._flashTimeout = setTimeout(() => {
                    if (this.hpFill) this.hpFill.classList.remove('flash');
                }, 120);
                this.triggerDamageFlash();
            }
        }

        // Trailing ghost bar catch-up
        if (this.hpGhost) {
            clearTimeout(this._ghostTimeout);
            this._ghostTimeout = setTimeout(() => {
                if (this.hpGhost) this.hpGhost.style.width = `${pct}%`;
            }, 280);
        }
    }

    /**
     * Update stamina vertical gauge with ghost catch-up, discrete burst pop,
     * continuous drain shimmer, recovery threshold line (30%), and fatigue color states.
     * @param {number} pct - stamina percentage (0 - 100)
     * @param {boolean} [isBurst=false] - true only for discrete chunk drops (jump/leap/slash/wall-kick)
     * @param {boolean} [isExhausted=false] - whether player is locked in exhaustion recovery until 30%
     * @param {boolean} [isDraining=false] - whether continuous exertion (sprint / leap charge) is active
     */
    setStamina(pct, isBurst = false, isExhausted = false, isDraining = false) {
        const clamped = Math.max(0, Math.min(100, pct));
        const prevStamina = this.currentStamina;
        const prevExhausted = this._isExhausted || false;
        const prevDraining = this._lastStamDraining;
        this._isExhausted = isExhausted;
        const isBoundaryHit = (clamped === 0 || clamped === 100) && clamped !== prevStamina;
        if (
            !isBurst &&
            !isBoundaryHit &&
            prevExhausted === isExhausted &&
            prevDraining === isDraining &&
            Math.abs(prevStamina - clamped) < 0.25
        ) {
            return;
        }
        this.currentStamina = clamped;

        if (this.stamFill) {
            this.stamFill.style.height = `${clamped}%`;
        }

        // Dirty-checked integer readout (avoids redundant DOM text writes)
        const rounded = Math.round(clamped);
        if (this.stamVal && rounded !== this._lastStamInt) {
            this._lastStamInt = rounded;
            this.stamVal.textContent = String(rounded);
        }

        // Kinetic Burst Kick ONLY on discrete chunk spends (never stuck during smooth 60Hz sprint!)
        if (isBurst && prevStamina - clamped > 0.5) {
            if (this.nodeVbar) {
                this.nodeVbar.classList.add('burst');
                if (this._stamBurstTimeout) clearTimeout(this._stamBurstTimeout);
                this._stamBurstTimeout = setTimeout(this._onStamBurstDone, 140);
            }
        }

        // Trailing Ghost Bar: lags behind discrete chunk drops, tracks smoothly on continuous drain/regen
        if (this.stamGhost) {
            if (clamped < prevStamina && (isBurst || (prevStamina - clamped > 4.5))) {
                this._pendingStamGhostPct = clamped;
                if (this._stamGhostTimeout) clearTimeout(this._stamGhostTimeout);
                this._stamGhostTimeout = setTimeout(this._onStamGhostDone, 220);
            } else if (!this._stamGhostTimeout || clamped >= prevStamina) {
                if (clamped >= prevStamina && this._stamGhostTimeout) {
                    clearTimeout(this._stamGhostTimeout);
                    this._stamGhostTimeout = null;
                }
                this.stamGhost.style.height = `${clamped}%`;
            } else {
                this._pendingStamGhostPct = clamped;
            }
        }

        // Continuous Draining & Regenerating Micro-Feedback States (dirty-checked)
        if (this.nodeVbar) {
            const isRegen = !isDraining && clamped > prevStamina + 0.05 && clamped < 99.8;
            if (isDraining !== this._lastStamDraining) {
                this._lastStamDraining = isDraining;
                this.nodeVbar.classList.toggle('draining', isDraining);
            }
            if (isRegen !== this._lastStamRegen) {
                this._lastStamRegen = isRegen;
                this.nodeVbar.classList.toggle('regenerating', isRegen);
            }

            // Fatigue Color State Tracking (dirty-checked so classList is only mutated on state band transition)
            const nextState = (isExhausted || clamped <= 0.5)
                ? 'exhausted'
                : (clamped < 18 ? 'critical' : (clamped < 38 ? 'warning' : 'normal'));
            if (nextState !== this._lastStamState) {
                this._lastStamState = nextState;
                this.nodeVbar.classList.toggle('exhausted', nextState === 'exhausted');
                this.nodeVbar.classList.toggle('critical', nextState === 'critical');
                this.nodeVbar.classList.toggle('warning', nextState === 'warning');
                if (this.stamLbl) {
                    this.stamLbl.textContent = nextState === 'exhausted' ? 'EXH' : 'STM';
                }
            }
        }
    }

    /**
     * Triggers snappy horizontal shake + crimson flash when an action is denied due to exhaustion/low stamina.
     */
    triggerStaminaDenied() {
        if (!this.nodeVbar) return;
        this.nodeVbar.classList.remove('denied');
        void this.nodeVbar.offsetWidth;
        this.nodeVbar.classList.add('denied');
        if (this._stamDeniedTimeout) clearTimeout(this._stamDeniedTimeout);
        this._stamDeniedTimeout = setTimeout(this._onStamDeniedDone, 240);
    }

    /**
     * Triggers crisp emerald-gold surge flash when a high-skill Sword Clash refunds stamina.
     */
    triggerStaminaRefund() {
        if (!this.nodeVbar) return;
        this.nodeVbar.classList.remove('refund');
        void this.nodeVbar.offsetWidth;
        this.nodeVbar.classList.add('refund');
        if (this._stamRefundTimeout) clearTimeout(this._stamRefundTimeout);
        this._stamRefundTimeout = setTimeout(this._onStamRefundDone, 340);
    }

    /**
     * Update mobility / teleport dash pip count (supports 1..6 dynamic pips)
     * @param {number} charges - number of active charges
     * @param {number} [maxCharges] - optional maximum charges (1 - 6)
     */
    setTeleportCharges(charges, maxCharges = null) {
        if (typeof maxCharges === 'number' && maxCharges >= 1) {
            this.maxTeleCharges = Math.max(1, Math.min(6, Math.round(maxCharges)));
        }
        const cap = this.maxTeleCharges || 3;
        const prevCharges = this.teleCharges;
        const nextCharges = Math.max(0, Math.min(cap, charges));
        if (nextCharges === this._lastTeleRendered && cap === this._lastTeleCapRendered) return;
        this.teleCharges = nextCharges;
        this._lastTeleRendered = nextCharges;
        this._lastTeleCapRendered = cap;
        for (let index = 0; index < this.pips.length; index++) {
            const pip = this.pips[index];
            if (!pip) continue;
            if (index >= cap) {
                pip.style.display = 'none';
                pip.classList.remove('active');
                continue;
            }
            pip.style.display = '';
            pip.classList.toggle('active', index < this.teleCharges);
        }

        if (this.teleIcon) {
            if (this.teleCharges < prevCharges) {
                this.teleIcon.classList.add('used');
                if (this._teleIconTimeout) clearTimeout(this._teleIconTimeout);
                this._teleIconTimeout = setTimeout(this._onTeleIconDone, 140);
            }
            this.teleIcon.classList.toggle('depleted', this.teleCharges === 0);
        }
    }

    /**
     * Displays a sleek non-intrusive HUD notification toast during active gameplay.
     * @param {string} msg
     */
    showToast(msg) {
        if (!msg) return;
        if (this.toastEl) {
            this.toastEl.textContent = String(msg);
            this.toastEl.style.opacity = '1';
            this.toastEl.style.transform = 'translateX(-50%) translateY(0)';
            clearTimeout(this._toastTimeout);
            this._toastTimeout = setTimeout(() => {
                if (this.toastEl) {
                    this.toastEl.style.opacity = '0';
                    this.toastEl.style.transform = 'translateX(-50%) translateY(8px)';
                }
            }, 1700);
        } else if (typeof window !== 'undefined' && typeof window.toast === 'function') {
            window.toast(String(msg));
        }
    }

    /**
     * Toggle or set stance mode
     * @param {string} mode - 'KATANA' | 'GRAB'
     */
    setWeaponMode(mode) {
        this.mode = (mode || 'KATANA').toUpperCase();
        if (this.mode === 'GRAB') {
            if (this.hexMid) this.hexMid.classList.add('grab-active');
            if (this.modeName) {
                this.modeName.textContent = 'GRAB';
                this.modeName.style.color = 'var(--cyan)';
            }
        } else {
            if (this.hexMid) this.hexMid.classList.remove('grab-active');
            if (this.modeName) {
                this.modeName.textContent = 'KATANA';
                this.modeName.style.color = '#fff';
            }
        }
    }

    /**
     * Trigger screen damage vignette
     */
    triggerDamageFlash() {
        if (!this.damageFlash) return;
        this.damageFlash.classList.add('hit');
        clearTimeout(this._damageFlashTimeout);
        this._damageFlashTimeout = setTimeout(() => {
            if (this.damageFlash) this.damageFlash.classList.remove('hit');
        }, 180);
    }

    /**
     * Updates visibility of crosshair based on HUD state and perspective mode.
     * In 1st person, crosshair is hidden when hideIn1P is true.
     * @private
     */
    _updateCrosshairDisplay() {
        if (!this.crosshairUI && typeof document !== 'undefined') {
            this.crosshairUI = document.getElementById('crosshair');
        }
        if (!this.crosshairUI) return;
        const is1P = (this.perspectiveMode === 'FIRST_PERSON');
        const shouldShow = Boolean(this.isVisible && (!this.crosshairParams.hideIn1P || !is1P));
        this.crosshairUI.style.display = shouldShow ? 'block' : 'none';
    }

    /**
     * Updates perspective mode ('THIRD_PERSON' | 'FIRST_PERSON') and refreshes crosshair display.
     * @param {'THIRD_PERSON'|'FIRST_PERSON'} mode
     */
    setPerspective(mode) {
        this.perspectiveMode = mode || 'THIRD_PERSON';
        this._updateCrosshairDisplay();
    }

    /**
     * Applies dynamic styling to center crosshair dot.
     */
    applyCrosshairStyles() {
        if (!this.crosshairUI && typeof document !== 'undefined') {
            this.crosshairUI = document.getElementById('crosshair');
        }
        if (!this.crosshairUI) return;
        const p = this.crosshairParams;
        this.crosshairUI.style.width = `${p.size}px`;
        this.crosshairUI.style.height = `${p.size}px`;
        this.crosshairUI.style.backgroundColor = p.color;
        this.crosshairUI.style.opacity = p.opacity;
        this.crosshairUI.style.borderRadius = p.isCircle ? '50%' : '0%';
        this.crosshairUI.style.mixBlendMode = p.smartContrast ? 'difference' : 'normal';
        this.crosshairUI.style.boxShadow = '0 0 3px rgba(255, 255, 255, 0.8), 0 0 1px #000';
        this._updateCrosshairDisplay();
    }

    /**
     * Mounts Crosshair & UI folder into lil-gui panel ("the same way" as original tuner).
     * @param {import('lil-gui').GUI} parentGui
     */
    setupGui(parentGui) {
        if (!parentGui) return;
        const uiFolder = parentGui.addFolder('Crosshair & UI');
        uiFolder.add(this.crosshairParams, 'size', 2, 40, 1).name('Base Size').onChange(() => this.applyCrosshairStyles());
        uiFolder.addColor(this.crosshairParams, 'color').name('Base Color').onChange(() => this.applyCrosshairStyles());
        uiFolder.add(this.crosshairParams, 'opacity', 0.1, 1.0, 0.05).name('Opacity').onChange(() => this.applyCrosshairStyles());
        uiFolder.add(this.crosshairParams, 'isCircle').name('Circular Shape').onChange(() => this.applyCrosshairStyles());
        uiFolder.add(this.crosshairParams, 'smartContrast').name('Smart Contrast').onChange(() => this.applyCrosshairStyles());
        uiFolder.add(this.crosshairParams, 'hideIn1P').name('Hide in 1P').onChange(() => this._updateCrosshairDisplay());
        uiFolder.close();
    }

    /**
     * Show / hide HUD
     * @param {boolean} visible
     */
    setVisible(visible) {
        const nextVisible = Boolean(visible);
        if (this.isVisible === nextVisible) return;
        this.isVisible = nextVisible;
        if (this.root) {
            this.root.style.display = nextVisible ? 'grid' : 'none';
        }
        this._updateCrosshairDisplay();
    }

    /**
     * Clean up HUD elements
     */
    dispose() {
        clearTimeout(this._ghostTimeout);
        clearTimeout(this._flashTimeout);
        clearTimeout(this._teleIconTimeout);
        clearTimeout(this._damageFlashTimeout);
        clearTimeout(this._stamGhostTimeout);
        clearTimeout(this._stamBurstTimeout);
        clearTimeout(this._stamDeniedTimeout);
        clearTimeout(this._stamRefundTimeout);
        clearTimeout(this._toastTimeout);
        this._ghostTimeout = null;
        this._flashTimeout = null;
        this._teleIconTimeout = null;
        this._damageFlashTimeout = null;
        this._stamGhostTimeout = null;
        this._stamBurstTimeout = null;
        this._stamDeniedTimeout = null;
        this._stamRefundTimeout = null;
        this._toastTimeout = null;

        if (this.root && this.root.parentNode) {
            this.root.parentNode.removeChild(this.root);
        }
        if (this.damageFlash && this.damageFlash.parentNode) {
            this.damageFlash.parentNode.removeChild(this.damageFlash);
        }
        if (this.toastEl && this.toastEl.parentNode) {
            this.toastEl.parentNode.removeChild(this.toastEl);
        }
        this.root = null;
        this.damageFlash = null;
        this.toastEl = null;
        this.hpVal = null;
        this.hpMaxVal = null;
        this.hpFill = null;
        this.hpGhost = null;
        this.nodeVbar = null;
        this.stamFill = null;
        this.stamGhost = null;
        this.stamThreshold = null;
        this.stamVal = null;
        this.stamLbl = null;
        this.hexMid = null;
        this.modeName = null;
        this.teleIcon = null;
        this.pips = [];
        this.crosshairUI = null;

        if (this._eventUnsubs) {
            for (let i = 0; i < this._eventUnsubs.length; i++) {
                this._eventUnsubs[i]();
            }
            this._eventUnsubs = null;
        }
    }

    /**
     * Initializes subscriptions to GameEventBus events.
     * @param {GameEventBus} [bus=eventBus]
     */
    initEventSubscriptions(bus = eventBus) {
        if (!bus) return;
        this._eventUnsubs = [
            bus.on(GameEvents.PLAYER_DAMAGE, (health, maxHealth) => {
                this.setHealth(health, maxHealth);
            }),
            bus.on(GameEvents.PLAYER_HEAL, (health, maxHealth) => {
                this.setHealth(health, maxHealth);
            }),
            bus.on(GameEvents.STAMINA_CHANGE, (stamina, isBurst, isExhausted, isDraining) => {
                this.setStamina(stamina, isBurst, isExhausted, isDraining);
            }),
            bus.on(GameEvents.STAMINA_DENIED, () => {
                this.triggerStaminaDenied();
            }),
            bus.on(GameEvents.STAMINA_REFUND, () => {
                this.triggerStaminaRefund();
            }),
            bus.on(GameEvents.SKILL_TELEPORT, (_pos, _dir, charges) => {
                if (typeof charges === 'number') this.setTeleportCharges(charges);
            }),
            bus.on(GameEvents.UI_WEAPON_MODE, (mode) => {
                this.setWeaponMode(mode);
            }),
            bus.on(GameEvents.UI_TOAST, (msg) => {
                this.showToast(msg);
            })
        ];
    }
}
