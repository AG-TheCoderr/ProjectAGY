import { healthStroke, paintHealth } from './Vitality.js';
import { eventBus } from '../../engine/events/GameEventBus.js';
import { GameEvents } from '../../engine/events/GameEvents.js';

export class PlayerHud {
    constructor(parentContainer = document.body) {
        this.parent = parentContainer;
        this._healthFraction = -1;
        this.teleCharges = -1;
        this.maxTeleCharges = 3;
        this._toastTimeout = null;
        this._hideToast = () => this.toastEl.classList.remove('visible');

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
        this.root = document.createElement('div');
        this.root.id = 'sketchHudRoot';
        this.root.style.display = 'none';
        this.root.innerHTML = `
            <div id="mobilityCharges" role="meter" aria-label="Mobility charges" aria-valuemin="0">
                ${[1, 2, 3, 4, 5, 6].map(n => `<span id="hpip${n}" aria-hidden="true"></span>`).join('')}
            </div>
            ${healthStroke('nodeHbar', 'Health')}`;
        this.parent.appendChild(this.root);
        this.meter = this.root.querySelector('#nodeHbar');
        this.mobility = this.root.querySelector('#mobilityCharges');
        this.pips = Array.from(this.mobility.children);
        this.setTeleportCharges(3, 3);

        this.toastEl = document.createElement('div');
        this.toastEl.id = 'agyHudToast';
        this.toastEl.setAttribute('role', 'status');
        this.parent.appendChild(this.toastEl);
    }

    setHealth(current, max = 100) {
        this._healthFraction = paintHealth(this.meter, current, max, this._healthFraction);
    }

    // Both AirBorne and Blink use the active skill's capacity. A swap changes
    // the number of sockets, a normal spend or recovery only changes their fill.
    setTeleportCharges(charges, maxCharges = null) {
        const cap = maxCharges >= 1 ? Math.min(6, Math.round(maxCharges)) : this.maxTeleCharges;
        const next = Math.max(0, Math.min(cap, Math.floor(charges)));
        if (next === this.teleCharges && cap === this.maxTeleCharges) return;
        this.teleCharges = next;
        this.maxTeleCharges = cap;
        this.mobility.setAttribute('aria-valuemax', cap);
        this.mobility.setAttribute('aria-valuenow', next);
        for (let i = 0; i < this.pips.length; i++) {
            const pip = this.pips[i];
            if (pip.hidden !== (i >= cap)) pip.hidden = i >= cap;
            pip.classList.toggle('active', i < next);
        }
    }

    showToast(msg) {
        if (!msg || !this.toastEl) return;
        this.toastEl.textContent = String(msg);
        this.toastEl.classList.add('visible');
        clearTimeout(this._toastTimeout);
        this._toastTimeout = setTimeout(this._hideToast, 1700);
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
        clearTimeout(this._toastTimeout);
        this.setVisible(false);
        this.root?.remove();
        this.toastEl?.remove();
        this.root = this.meter = this.mobility = this.toastEl = null;
        this.pips = this.crosshairUI = null;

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
            bus.on(GameEvents.SKILL_TELEPORT, (_pos, _dir, charges) => {
                if (typeof charges === 'number') this.setTeleportCharges(charges);
            }),
            bus.on(GameEvents.UI_TOAST, (msg) => {
                this.showToast(msg);
            })
        ];
    }
}
