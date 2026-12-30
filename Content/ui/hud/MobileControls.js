/**
 * MobileControls.js
 * Dual-thumb controls for phones and tablets.
 *
 * Features:
 * - Multi-touch isolated Left 360° Analog Thumbstick with Auto-Sprint forward lock zone.
 * - Multi-touch Right-Half Camera Look Pad (smooth yaw & pitch).
 * - Dual-mode strike button:
 *     • Tap: Katana cut, Yumi strike or unarmed strike
 *     • Hold + Swipe Thumb: 360° Freestyle Manual Katana Slash (pipes deltas to SlashAbility)
 * - Dedicated Action Arc: Jump / Charged Launch, AirBorne or Blink, Guard.
 * - Top Mobile Utility Bar: Pause Menu trigger (no ESC key needed) + Fullscreen/Landscape lock.
 * - Auto-detects touch devices OR respects Settings -> Gameplay -> MOBILE TOUCH CONTROLS ('auto' | 'on' | 'off').
 */

/**
 * Authoritative Phone / Pure-Tablet vs. Desktop / Touchscreen-Laptop Detector.
 * Prevents Windows/macOS/Linux touchscreen laptops & Precision Touchpads from falsely
 * activating mobile HUD, mobile fullscreen, or tap-to-enter prompts, while reliably
 * detecting phones, tablets, iPadOS desktop-UA, and browser mobile emulation.
 * @returns {boolean}
 */
export function detectMobileDevice() {
    if (typeof window === 'undefined') return false;

    const nav = (typeof navigator !== 'undefined') ? navigator : null;
    const ua = (nav && typeof nav.userAgent === 'string') ? nav.userAgent : '';
    const maxTouch = (nav && typeof nav.maxTouchPoints === 'number') ? nav.maxTouchPoints : 0;

    // 1. Authoritative Chromium User-Agent Client Hints (true ONLY on mobile devices)
    if (nav && nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean') {
        if (nav.userAgentData.mobile) return true;
    }

    // 2. Primary & aggregate input pointer/hover media queries
    // Touchscreen laptops/desktops report (pointer: fine)/(any-pointer: fine) and (hover: hover)/(any-hover: hover).
    // Phones & pure touch tablets report primary (pointer: coarse) and (hover: none) with no fine mouse/trackpad.
    const match = (q) => Boolean(window.matchMedia && window.matchMedia(q).matches);
    const primaryCoarse = match('(pointer: coarse)');
    const primaryFine = match('(pointer: fine)');
    const anyFine = match('(any-pointer: fine)');
    const canHover = match('(hover: hover)');
    const anyHover = match('(any-hover: hover)');
    const noHover = match('(hover: none)');

    // 3. Explicit Mobile / Tablet OS User-Agent detection
    const isMobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
    const isIPadDesktopUA = /Macintosh/i.test(ua) && maxTouch > 1 && primaryCoarse && !canHover;
    if (isMobileUA || isIPadDesktopUA) {
        return !primaryFine || primaryCoarse || noHover;
    }

    // 4. Desktop / Laptop OS guard (Windows, macOS, Linux, ChromeOS)
    // Prevents touchscreen laptops & Precision Touchpad drivers (including 2-in-1s with coarse-pointer quirks)
    // from falsely showing phone HUD when a trackpad or mouse exists.
    const isDesktopOS = /Windows NT|Macintosh|Linux x86_64|X11|CrOS/i.test(ua);
    if (isDesktopOS) {
        // Only enable on a detached touch-only tablet with zero fine/hover pointers (no mouse or trackpad)
        return Boolean(primaryCoarse && !primaryFine && !anyFine && noHover && !anyHover && maxTouch > 0);
    }

    // 5. Fallback for unknown UA: require primary coarse pointer without fine hover mouse
    return Boolean(primaryCoarse && !primaryFine && !anyFine && !canHover);
}

export class MobileControls {
    constructor(player) {
        this.player = player;
        this.mode = this._loadModeSetting(); // 'auto' | 'on' | 'off'
        this.isTouchDevice = this._detectTouchDevice();
        this.active = false;
        this.visible = false;

        // Left Joystick State
        this._joyTouchId = null;
        this._joyPointerActive = false;
        this._joyOriginX = 0;
        this._joyOriginY = 0;
        this._joyCurrentX = 0;
        this._joyCurrentY = 0;
        this._joyMaxRadius = 56;
        this.moveX = 0; // -1 (left) to +1 (right)
        this.moveY = 0; // -1 (back) to +1 (forward)
        this.autoSprintActive = false;
        this.manualSprintLock = false;

        // Right Camera Look State
        this._lookTouchId = null;
        this._lookPointerActive = false;
        this._lookLastX = 0;
        this._lookLastY = 0;

        // Slash Button Hold + Swipe Freestyle State
        this._slashTouchId = null;
        this._slashPointerActive = false;
        this._slashStartX = 0;
        this._slashStartY = 0;
        this._slashLastX = 0;
        this._slashLastY = 0;
        this._slashDownTime = 0;
        this._slashTotalDrag = 0;
        this._slashFreestyleActive = false;

        // Jump Button Hold State
        this._jumpTouchId = null;
        this._jumpPointerActive = false;
        this._lastAppliedVisible = null;
        this._lastBtnTapTime = 0;
        this._lastMobilityTapTime = 0;

        this.root = null;
        this._coarseMediaQuery = null;
        this._onDeviceProfileChange = () => {
            this.isTouchDevice = this._detectTouchDevice();
            this.refreshActivationState();
        };
        if (typeof window !== 'undefined') {
            window.addEventListener('resize', this._onDeviceProfileChange);
            if (window.matchMedia) {
                try {
                    const mq = window.matchMedia('(pointer: coarse)');
                    if (mq && typeof mq.addEventListener === 'function') {
                        this._coarseMediaQuery = mq;
                        mq.addEventListener('change', this._onDeviceProfileChange);
                    }
                } catch (_) {}
            }
        }
        this._injectStyles();
        this._buildDom();
        this._bindEvents();
        this.updateCameraModeLabel();
        this.updateMobilityLabel();
        this.refreshActivationState();

        window.mobileControls = this;
    }

    _shouldAcceptTap() {
        const now = performance.now();
        if (now - this._lastBtnTapTime < 150) return false;
        this._lastBtnTapTime = now;
        return true;
    }

    _detectTouchDevice() {
        return detectMobileDevice();
    }

    _loadModeSetting() {
        try {
            const raw = localStorage.getItem('agy_settings') || localStorage.getItem('agy_settings_v2');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.mobileControls) return parsed.mobileControls;
            }
        } catch (_) {}
        return 'auto';
    }

    setMode(mode = 'auto') {
        this.mode = mode;
        this.refreshActivationState();
    }

    shouldEnable() {
        if (this.mode === 'on') return true;
        if (this.mode === 'off') return false;
        return this.isTouchDevice;
    }

    refreshActivationState() {
        const enabled = this.shouldEnable();
        this.active = enabled;
        const inPlayingState = Boolean(window.inGame && window.gameState === 'PLAYING' && !window.networkManager?.blocksInput && !window.isFreeCam && !window.isStudioOpen);
        this.setVisible(enabled && inPlayingState);
        // Commit a stationary press once. A drag before the threshold
        // still belongs to freestyle, a short touch attacks on release.
        if (!this.bowMode && !this.unarmedMode && !this.scytheMode && this.visible && (this._slashTouchId != null || this._slashPointerActive) &&
            !this._slashFreestyleActive && !this.holdingSlash && !this._slashConsumed &&
            performance.now() - this._slashDownTime >= 135 &&
            (this.player.cameraSystem?.mode === 'THIRD_PERSON' || this.player.strikeInputMode === 'tap')) {
            this._slashConsumed = true;
            this.holdingSlash = !!this.player.slashAbility?.triggerThirdPersonAttack?.();
        }
    }

    setVisible(show) {
        const nextVisible = Boolean(show && this.active);
        this.visible = nextVisible;
        if (!this.root) return;
        if (this._lastAppliedVisible === nextVisible) return;
        this._lastAppliedVisible = nextVisible;
        this.root.style.display = nextVisible ? 'block' : 'none';
        if (document.body) {
            document.body.classList.toggle('mobile-hud-active', nextVisible);
        }
        if (!nextVisible) {
            this._resetAllTouches();
        } else {
            this.updateCameraModeLabel();
            this.updateMobilityLabel();
        }
    }

    _injectStyles() {
        if (document.getElementById('agy-mobile-controls-css')) return;
        const style = document.createElement('style');
        style.id = 'agy-mobile-controls-css';
        style.textContent = `
            #mobileControlsRoot {
                position: fixed;
                inset: 0;
                z-index: 120;
                pointer-events: none;
                user-select: none;
                -webkit-user-select: none;
                touch-action: none;
                font-family: 'Rajdhani', 'Share Tech Mono', sans-serif;
                display: none;
            }

            /* Left Thumb Zone */
            .mc-joystick-zone {
                position: absolute;
                left: 0;
                bottom: 0;
                width: 44%;
                height: 68%;
                pointer-events: auto;
                touch-action: none;
            }

            .mc-stick-base {
                position: absolute;
                left: max(22px, env(safe-area-inset-left, 18px));
                bottom: max(22px, env(safe-area-inset-bottom, 18px));
                width: 136px;
                height: 136px;
                border-radius: 50%;
                background: radial-gradient(circle, #140f0a40 30%, #140e09a6);
                border: 1px solid #ffe1a899;
                box-shadow: 0 0 0 2px #190f0b77;
                display: flex;
                align-items: center;
                justify-content: center;
                opacity: 0.72;
                transition: border-color .15s, opacity .15s;
                pointer-events: none;
            }
            .mc-stick-base.active { opacity: .97; border-color: #fff0c8; }
            .mc-stick-base.sprinting { border-color: #ffb768; }
            .mc-stick-base.sprinting::before { border-top: 3px solid #ffba58; }
            .mc-stick-base::before {
                content: "";
                position: absolute;
                inset: 15px;
                border-radius: 50%;
                border: 1px solid #ffdfac55;
            }

            /* Hide verbose sprint banner above joystick — player stretches stick further to sprint */
            .mc-sprint-arc {
                display: none !important;
            }

            .mc-stick-nub {
                width: 56px;
                height: 56px;
                border-radius: 50%;
                background: radial-gradient(circle at 36% 25%, #572824, #230f0b 76%);
                border: 1px solid #fbd293;
                box-shadow: 0 0 0 3px #150e0ad9, 0 3px 8px #170d0880;
                transform: translate3d(0px, 0px, 0px);
                pointer-events: none;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .mc-stick-base.sprinting .mc-stick-nub {
                background: #ab2919;
                border-color: #ffdf9a;
            }
            .mc-stick-nub::after {
                content: "";
                width: 14px;
                height: 14px;
                border: 1px solid #ffdf9a;
                background: #ef4026;
                box-shadow: inset 0 0 0 3px #210d07;
                transform: rotate(45deg);
            }

            /* Right-Half Camera Look Touch Surface */
            .mc-look-zone {
                position: absolute;
                right: 0;
                top: 0;
                width: 56%;
                height: 100%;
                pointer-events: auto;
                touch-action: none;
            }

            /* Perspective, fullscreen and pause */
            .mc-top-bar {
                position: absolute;
                top: max(8px, env(safe-area-inset-top, 6px));
                right: max(10px, env(safe-area-inset-right, 10px));
                display: flex;
                align-items: center;
                gap: 6px;
                pointer-events: auto;
                z-index: 5;
            }

            .mc-util-btn {
                height: 34px;
                min-width: 34px;
                padding: 0 8px;
                background: #180f0cca;
                border: 1px solid #ecc58999;
                border-radius: 2px;
                color: #fff0cd;
                font: 600 12px Rajdhani, sans-serif;
                letter-spacing: .06em;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 5px;
                cursor: pointer;
                touch-action: manipulation;
                transition: transform .1s;
            }
            .mc-util-btn:active { transform: scale(.94); background: #9c2215; }
            .mc-util-btn.mode-1p { color: #fff; background: #792016db; }
            .mc-util-btn.mode-3p { color: #ffd491; }
            .mc-util-btn svg, .mc-btn svg { pointer-events: none; }

            /* Right Combat Cluster (Ergonomic Larger Playable Action Arc) */
            .mc-combat-cluster {
                position: absolute;
                right: max(18px, env(safe-area-inset-right, 14px));
                bottom: max(18px, env(safe-area-inset-bottom, 14px));
                width: 238px;
                height: 190px;
                pointer-events: none;
                z-index: 4;
            }

            .mc-btn {
                position: absolute;
                border-radius: 50%;
                background: radial-gradient(circle, #120e0ac2 36%, #23160ec9);
                border: 1px solid #f5d29aa6;
                color: #fff4da;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                pointer-events: auto;
                touch-action: none;
                cursor: pointer;
                opacity: .9;
                box-shadow: 0 0 0 2px #1a0e0980;
                transition: transform .1s, border-color .12s, opacity .12s;
            }
            .mc-btn::after {
                content: '';
                position: absolute;
                inset: 3px;
                border-radius: 50%;
                border: 1px solid transparent;
                border-bottom-color: #f5cf8d88;
                transform: rotate(-32deg);
                pointer-events: none;
                transition: border-color .16s, transform .2s;
            }
            .mc-btn:is(:active,.pressed,.toggled) {
                opacity: 1;
                transform: scale(.93);
                border-color: #ffd48b;
                background: #8c2317de;
            }
            .mc-btn:is(:active,.pressed,.toggled)::after {
                border-color: #fdde9b;
                transform: rotate(36deg) scale(.98);
            }
            .mc-btn-label {
                font: 600 11px/1.1 Rajdhani, sans-serif;
                letter-spacing: .1em;
                margin-top: 3px;
                pointer-events: none;
            }

            /* Primary SLASH + FREESTYLE DRAG Pad */
            .mc-btn-slash {
                right: 2px;
                bottom: 4px;
                width: 96px;
                height: 96px;
                background: radial-gradient(circle, #a32519ed 18%, #63130ee3);
                border-color: #ffcb89;
            }
            .mc-btn-slash::after { border-top-color: #fff1c6; }
            .mc-btn-slash .mc-btn-label { font-size: 12px; }
            .mc-btn-slash.freestyle-dragging {
                opacity: 1;
                border-color: #ffda8a;
                transform: scale(1.04);
            }

            .mc-btn-dodge {
                right: 177px;
                bottom: 81px;
                width: 60px;
                height: 60px;
                touch-action: none;
            }
            .mc-btn-kick {
                right: 12px;
                bottom: 112px;
                width: 68px;
                height: 68px;
                border-color: #ffcb89;
            }
            .mc-btn-kick[hidden] { display: none; }
            .mc-btn-kick:not([hidden]) + .mc-btn-guard {
                right: 178px;
                bottom: 156px;
                width: 56px;
                height: 56px;
            }
            .mc-btn-guard {
                right: 12px;
                bottom: 114px;
                width: 64px;
                height: 64px;
                touch-action: none;
            }

            /* Action Arc Buttons around Primary Slash */
            .mc-btn-jump {
                right: 114px;
                bottom: 8px;
                width: 72px;
                height: 72px;
            }
            .mc-btn-teleport {
                right: 96px;
                bottom: 94px;
                width: 68px;
                height: 68px;
            }

            body.agy-mobile-perf .mc-stick-nub {
                will-change: transform;
            }
            body.pvp-duel-active .mc-util-text {
                display: none;
            }
            @media (max-width: 760px) {
                body.pvp-duel-active .mc-top-bar { top: calc(max(6px, var(--sat)) + 45px); }
                .mc-util-text { display: none; }
            }
            @media (max-width: 370px) {
                .mc-combat-cluster { transform: scale(.85); transform-origin: bottom right; right: 10px; }
                .mc-stick-base { width: 112px; height: 112px; left: 12px; }
            }
            @media (prefers-reduced-motion: reduce) {
                .mc-btn, .mc-btn::after, .mc-util-btn, .mc-stick-base { transition: none; }
            }
            @media (max-height: 440px) {
                .mc-combat-cluster {
                    transform: scale(0.92);
                    transform-origin: bottom right;
                    bottom: max(12px, env(safe-area-inset-bottom, 8px));
                    right: max(14px, env(safe-area-inset-right, 12px));
                }
                .mc-stick-base {
                    width: 124px;
                    height: 124px;
                    bottom: max(14px, env(safe-area-inset-bottom, 10px));
                    left: max(18px, env(safe-area-inset-left, 14px));
                }
                .mc-stick-nub {
                    width: 52px;
                    height: 52px;
                }
                .mc-top-bar {
                    top: max(5px, env(safe-area-inset-top, 4px));
                    right: max(8px, env(safe-area-inset-right, 8px));
                    gap: 4px;
                }
                .mc-util-btn {
                    height: 32px;
                    padding: 0 5px;
                }
                .mc-util-text {
                    display: none;
                }
            }

            @media (max-height: 350px) {
                .mc-combat-cluster {
                    transform: scale(0.84);
                    transform-origin: bottom right;
                }
                .mc-stick-base {
                    width: 112px;
                    height: 112px;
                }
                .mc-stick-nub {
                    width: 46px;
                    height: 46px;
                }
            }
        `;
        document.head.appendChild(style);
    }

    _buildDom() {
        const existing = document.getElementById('mobileControlsRoot');
        if (existing) existing.remove();

        const root = document.createElement('div');
        root.id = 'mobileControlsRoot';
        root.innerHTML = `
            <!-- Right-Half Multi-Touch Look Zone -->
            <div class="mc-look-zone" id="mcLookZone"></div>

            <!-- Left Thumb Virtual Analog Stick -->
            <div class="mc-joystick-zone" id="mcJoystickZone">
                <div class="mc-stick-base" id="mcStickBase">
                    <div class="mc-sprint-arc" id="mcSprintArc" aria-hidden="true"></div>
                    <div class="mc-stick-nub" id="mcStickNub"></div>
                </div>
            </div>

            <!-- Top Mobile Utility Bar -->
            <div class="mc-top-bar">
                <button type="button" class="mc-util-btn" id="mcBtnWeapon" aria-label="Switch weapon" title="Switch weapon">
                    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 6h15l-4-4M18 14H3l4 4"/></svg>
                </button>
                <button type="button" class="mc-util-btn" id="mcBtnCamMode" title="Toggle 1P / 3P Perspective"><span id="mcCamModeLabel">3P</span></button>
                <button type="button" class="mc-util-btn" id="mcBtnFullscreen" aria-label="Fullscreen" title="Fullscreen / Landscape"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" stroke-width="1.7" fill="none"><path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4"/></svg><span class="mc-util-text"> FULL</span></button>
                <button type="button" class="mc-util-btn" id="mcBtnPause" aria-label="Pause" title="Pause Game"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" stroke-width="3"><path d="M5 2v12m6-12v12"/></svg><span class="mc-util-text"> PAUSE</span></button>
            </div>

            <!-- Right-Hand Combat Action Arc -->
            <div class="mc-combat-cluster">
                <button type="button" class="mc-btn mc-btn-slash" id="mcBtnSlash" title="Tap: Combo Strike · Hold & Swipe: 360° Freestyle Slash">
                    <svg width="38" height="32" viewBox="0 0 40 34" aria-hidden="true" fill="currentColor">
                        <path d="M2 30Q30 24 38 1 26 19 1 26l8 1zM7 20Q24 16 32 5 21 14 5 18zM14 32Q28 29 35 17 26 27 12 31z"/>
                    </svg>
                    <span class="mc-btn-label" id="mcSlashLabel">SLASH</span>
                </button>

                <button type="button" class="mc-btn mc-btn-dodge" id="mcBtnDodge" title="Step away or double tap to roll">
                    <svg width="25" height="20" viewBox="0 0 32 22" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M2 7h11M4 12h6M1 17h7M13 4l7 7-7 7M20 2l9 9-9 9"/></svg>
                    <span class="mc-btn-label">DODGE</span>
                </button>
                <button type="button" class="mc-btn mc-btn-kick" id="mcBtnKick" title="Kick" hidden>
                    <svg width="29" height="22" viewBox="0 0 32 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.7"><path d="M4 3l10 1 1 9 8 2q6 0 6 6H7l-2-4 2-5zM6 9l8 1M7 13l8 1M8 18h20"/></svg>
                    <span class="mc-btn-label">KICK</span>
                </button>
                <button type="button" class="mc-btn mc-btn-guard" id="mcBtnGuard" title="Hold sword guard">
                    <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 2 3.5 5v6Q4 18 12 22q8-4 8.5-11V5zM12 6v12"/></svg>
                    <span class="mc-btn-label">GUARD</span>
                </button>
                <button type="button" class="mc-btn mc-btn-jump" id="mcBtnJump" title="Tap: Jump · Hold while Sprinting: Charged Dash Launch">
                    <svg width="23" height="23" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M2 13 12 2l10 11-10-6zM4 20l8-10 8 10-8-5z"/></svg>
                    <span class="mc-btn-label">JUMP</span>
                </button>

                <button type="button" class="mc-btn mc-btn-teleport" id="mcBtnTeleport" title="AirBorne Tile Kick / Blink Teleport">
                    <svg width="24" height="23" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"><path d="M4 9h9a3 3 0 1 0-3-3M1 13h18a3 3 0 1 0-3-3M6 17h7a2.5 2.5 0 1 1-2 4"/></svg>
                    <span class="mc-btn-label" id="mcMobilityLabel">AIR</span>
                </button>
            </div>
        `;
        document.body.appendChild(root);
        this.root = root;

        this.elJoyZone = root.querySelector('#mcJoystickZone');
        this.elStickBase = root.querySelector('#mcStickBase');
        this.elStickNub = root.querySelector('#mcStickNub');
        this.elSprintArc = root.querySelector('#mcSprintArc');
        this.elLookZone = root.querySelector('#mcLookZone');
        this.elBtnSlash = root.querySelector('#mcBtnSlash');
        this.elBtnDodge = root.querySelector('#mcBtnDodge');
        this.elBtnKick = root.querySelector('#mcBtnKick');
        this.elBtnGuard = root.querySelector('#mcBtnGuard');
        this.elSlashLabel = root.querySelector('#mcSlashLabel');
        this.elBtnJump = root.querySelector('#mcBtnJump');
        this.elBtnTeleport = root.querySelector('#mcBtnTeleport');
        this.elBtnSprint = null;
        this.elBtnDrop = null;
        this.elBtnWeapon = root.querySelector('#mcBtnWeapon');
        this.elBtnCamMode = root.querySelector('#mcBtnCamMode');
        this.elCamModeLabel = root.querySelector('#mcCamModeLabel');
        this.elBtnPause = root.querySelector('#mcBtnPause');
        this.elBtnFullscreen = root.querySelector('#mcBtnFullscreen');
    }

    tryAutoFullscreen() {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (!this.active) return;
        try {
            const raw = localStorage.getItem('agy_settings');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.autoFullscreen === false) return;
            }
        } catch (_) {}

        const isFs = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement;
        if (!isFs) {
            const docEl = document.documentElement;
            const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
            if (typeof req === 'function') {
                req.call(docEl).catch(() => {});
            }
        }
        if (screen.orientation && typeof screen.orientation.lock === 'function') {
            screen.orientation.lock('landscape').catch(() => {});
        }
    }

    _bindEvents() {
        // --- 1. LEFT JOYSTICK (Touch + Pointer fallback for PC testing) ---
        const startJoy = (clientX, clientY) => {
            this.tryAutoFullscreen();
            const rect = this.elStickBase.getBoundingClientRect();
            this._joyOriginX = rect.left + rect.width * 0.5;
            this._joyOriginY = rect.top + rect.height * 0.5;
            this._joyMaxRadius = rect.width > 0 ? Math.max(44, rect.width * 0.42) : 56;
            this.elStickBase.classList.add('active');
            moveJoy(clientX, clientY);
        };

        const moveJoy = (clientX, clientY) => {
            const dx = clientX - this._joyOriginX;
            const dy = clientY - this._joyOriginY;
            const dist = Math.hypot(dx, dy);
            const maxR = this._joyMaxRadius;
            const clampedDist = Math.min(dist, maxR);
            const angle = Math.atan2(dy, dx);
            const nx = clampedDist * Math.cos(angle);
            const ny = clampedDist * Math.sin(angle);

            // Normalized -1..1
            const normX = Math.abs(nx / maxR) < 0.12 ? 0 : (nx / maxR);
            const normY = Math.abs(ny / maxR) < 0.12 ? 0 : (-ny / maxR); // Up on screen = +1 forward
            this.moveX = normX;
            this.moveY = normY;

            // Sync WASD boolean keys for abilities (like directional Teleport)
            if (this.player && this.player.keys) {
                this.player.keys.w = normY > 0.25;
                this.player.keys.s = normY < -0.25;
                this.player.keys.d = normX > 0.25;
                this.player.keys.a = normX < -0.25;
            }

            // Stretch-push forward to sprint: full forward edge OR stretching further past the stick rim
            this.autoSprintActive = normY > 0.82 || (dist > maxR * 1.08 && normY > 0.62);

            // Subtle tactile rubber-band stretch past rim when stretch-pushing forward to sprint
            const visualDist = (this.autoSprintActive && dist > maxR)
                ? maxR + Math.min(12, (dist - maxR) * 0.30)
                : clampedDist;
            const vx = visualDist * Math.cos(angle);
            const vy = visualDist * Math.sin(angle);
            if (this.elStickNub) {
                this.elStickNub.style.transform = `translate3d(${vx.toFixed(1)}px, ${vy.toFixed(1)}px, 0)`;
            }

            this._syncSprintState();
        };

        const endJoy = () => {
            this._joyTouchId = null;
            this._joyPointerActive = false;
            this.moveX = 0;
            this.moveY = 0;
            this.autoSprintActive = false;
            if (this.elStickNub) {
                this.elStickNub.style.transform = 'translate3d(0px, 0px, 0px)';
            }
            if (this.elStickBase) {
                this.elStickBase.classList.remove('active');
            }
            if (this.player && this.player.keys) {
                this.player.keys.w = false;
                this.player.keys.s = false;
                this.player.keys.a = false;
                this.player.keys.d = false;
            }
            this._syncSprintState();
        };

        this.elJoyZone.addEventListener('touchstart', (e) => {
            e.preventDefault();
            if (this._joyTouchId !== null) return;
            const t = e.changedTouches[0];
            if (!t) return;
            this._joyTouchId = t.identifier;
            startJoy(t.clientX, t.clientY);
        }, { passive: false });

        this.elJoyZone.addEventListener('touchmove', (e) => {
            e.preventDefault();
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                if (t.identifier === this._joyTouchId) {
                    moveJoy(t.clientX, t.clientY);
                    break;
                }
            }
        }, { passive: false });

        const onJoyTouchEnd = (e) => {
            for (let i = 0; i < e.changedTouches.length; i++) {
                if (e.changedTouches[i].identifier === this._joyTouchId) {
                    endJoy();
                    break;
                }
            }
        };
        this.elJoyZone.addEventListener('touchend', onJoyTouchEnd);
        this.elJoyZone.addEventListener('touchcancel', onJoyTouchEnd);

        // Mouse drag support on Left Joystick (for testing in ALWAYS ON mode on PC)
        this.elJoyZone.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            this._joyPointerActive = true;
            startJoy(e.clientX, e.clientY);
        });

        // --- 2. RIGHT CAMERA LOOK ZONE ---
        this.elLookZone.addEventListener('touchstart', (e) => {
            this.tryAutoFullscreen();
            e.preventDefault();
            if (this._lookTouchId !== null) return;
            const t = e.changedTouches[0];
            if (!t) return;
            this._lookTouchId = t.identifier;
            this._lookLastX = t.clientX;
            this._lookLastY = t.clientY;
        }, { passive: false });

        this.elLookZone.addEventListener('touchmove', (e) => {
            e.preventDefault();
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                if (t.identifier === this._lookTouchId) {
                    const rawDx = (t.clientX - this._lookLastX);
                    const rawDy = (t.clientY - this._lookLastY);
                    this._lookLastX = t.clientX;
                    this._lookLastY = t.clientY;

                    // Micro-jitter noise filtering for resting fingers
                    const dist = Math.hypot(rawDx, rawDy);
                    if (dist < 0.25) break;

                    // Smooth velocity-adaptive acceleration:
                    // Precision aiming for slow finger tracking (dist < 4px -> accel ~ 1.0)
                    // High responsiveness for fast flicks (dist >= 16px -> accel up to 1.85)
                    const accel = Math.min(1.85, 1.0 + Math.max(0, dist - 3.5) * 0.045);
                    const baseSens = 3.6;

                    // Asymmetric yaw / pitch: 1.0 horizontal for 180° sweeps, 0.74 vertical for horizon stability
                    const dx = rawDx * baseSens * accel;
                    const dy = rawDy * baseSens * accel * 0.74;

                    if (this.player && typeof this.player.applyMobileLook === 'function') {
                        this.player.applyMobileLook(dx, dy, false);
                    }
                    break;
                }
            }
        }, { passive: false });

        const onLookTouchEnd = (e) => {
            for (let i = 0; i < e.changedTouches.length; i++) {
                if (e.changedTouches[i].identifier === this._lookTouchId) {
                    this._lookTouchId = null;
                    break;
                }
            }
        };
        this.elLookZone.addEventListener('touchend', onLookTouchEnd);
        this.elLookZone.addEventListener('touchcancel', onLookTouchEnd);

        this.elLookZone.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            this._lookPointerActive = true;
            this._lookLastX = e.clientX;
            this._lookLastY = e.clientY;
        });

        this.elBtnDodge.addEventListener('pointerdown', e => {
            e.stopPropagation();
            e.preventDefault();
            if (this.visible && !this.player?.input?.isDuelOverlayOpen && !this.player?.input?.isWeaponWheelOpen) {
                this.player?.actionCoordinator?.queueAction('dodge');
            }
        });

        const kick = this.elBtnKick;
        kick.addEventListener('pointerdown', e => {
            e.preventDefault();
            e.stopPropagation();
            if (!this.visible || !this.unarmedMode || this._kickPointer != null ||
                this.player.input?.isDuelOverlayOpen || this.player.input?.isWeaponWheelOpen) return;
            this._kickPointer = e.pointerId;
            kick.setPointerCapture(e.pointerId);
            kick.classList.add('pressed');
            this.player.weapons.unarmed.onKickStart();
        });
        const releaseKick = e => {
            if (this._kickPointer !== e.pointerId) return;
            this._kickPointer = null;
            kick.classList.remove('pressed');
        };
        kick.addEventListener('pointerup', releaseKick);
        kick.addEventListener('pointercancel', releaseKick);
        kick.addEventListener('lostpointercapture', releaseKick);

        // Hold only the pointer that raised the guard. Other fingers can still attack or move.
        const guard = this.elBtnGuard;
        guard.addEventListener('pointerdown', e => {
            e.preventDefault();
            e.stopPropagation();
            if (this._guardPointer != null) return;
            this._guardPointer = e.pointerId;
            guard.setPointerCapture(e.pointerId);
            guard.classList.add('pressed');
            if (this.bowMode) this.player.weapons.bow.cancel();
            else (this.player?.weapons?.activeWeapon || this.player?.slashAbility)?.onGuardStart?.();
        });
        const releaseGuard = e => {
            if (this._guardPointer !== e.pointerId) return;
            this._guardPointer = null;
            guard.classList.remove('pressed');
            (this.player?.weapons?.activeWeapon || this.player?.slashAbility)?.onGuardEnd?.();
        };
        guard.addEventListener('pointerup', releaseGuard);
        guard.addEventListener('pointercancel', releaseGuard);
        guard.addEventListener('lostpointercapture', releaseGuard);

        // Tap combo or hold and swipe for a freestyle slash.
        const beginSlashTouch = (clientX, clientY) => {
            this.tryAutoFullscreen();
            this._slashConsumed = this.holdingSlash = false;
            this._slashStartX = clientX;
            this._slashStartY = clientY;
            this._slashLastX = clientX;
            this._slashLastY = clientY;
            this._slashDownTime = performance.now();
            this._slashTotalDrag = 0;
            this._slashFreestyleActive = false;
            this.elBtnSlash.classList.add('pressed');

            if (this.scytheMode || this.bowMode || this.unarmedMode) {
                this.player.weapons.startAttack();
                return;
            }
            // If unarmed, attempt to equip sword immediately
            if (this.player && this.player.slashAbility && !this.player.slashAbility.sword) {
                this._slashConsumed = true;
                this._tryEquipOrDropWeapon();
                return;
            }
        };

        const moveSlashTouch = (clientX, clientY) => {
            if (this._slashConsumed) return;
            const dx = (clientX - this._slashLastX) * 3.2;
            const dy = (clientY - this._slashLastY) * 3.2;
            this._slashLastX = clientX;
            this._slashLastY = clientY;
            if (this.scytheMode || this.bowMode || this.unarmedMode) {
                this.player.applyMobileLook(dx * 0.58, dy * 0.58);
                return;
            }
            this._slashTotalDrag += Math.hypot(dx, dy);

            if (this._slashTotalDrag > 10 && this.player && this.player.slashAbility && this.player.slashAbility.sword) {
                const ac = this.player.actionCoordinator || this.player.body?.actionCoordinator;
                if (ac && !ac.canPerform('attack')) return;
                if (!this._slashFreestyleActive) {
                    this._slashFreestyleActive = true;
                    this.elBtnSlash.classList.add('freestyle-dragging');
                    if (this.elSlashLabel) this.elSlashLabel.textContent = 'DRAG 360°';
                    if (this.player.slashAbility.macroPlayer && this.player.slashAbility.macroPlayer.isPlaying) {
                        this.player.slashAbility.macroPlayer.stop(this.player.slashAbility.swordPivot);
                    }
                    this.player.slashAbility.swordHeld = true;
                }
                if (typeof this.player.applyMobileLook === 'function') {
                    this.player.applyMobileLook(dx, dy, true);
                }
            }
        };

        const endSlashTouch = (cancelled = false) => {
            this.holdingSlash = false;
            this.elBtnSlash.classList.remove('pressed', 'freestyle-dragging');
            if (this.scytheMode || this.bowMode || this.unarmedMode) {
                if (cancelled) this.player.weapons.activeWeapon.cancel();
                else this.player.weapons.endAttack();
                this._slashTouchId = null;
                this._slashPointerActive = false;
                return;
            }
            if (this.elSlashLabel) this.elSlashLabel.textContent = this.scytheMode ? 'REAP' : this.unarmedMode ? 'PUNCH' : this.bowMode ? 'DRAW' : 'SLASH';

            if (this._slashFreestyleActive) {
                if (this.player && this.player.slashAbility) {
                    this.player.slashAbility.swordHeld = false;
                }
            } else if (!this._slashConsumed && !cancelled) {
                // Quick tap -> Execute 3P Procedural Tap Attack in 3P (or 1P Combo Macro in 1P)
                if (this.player && this.player.slashAbility && this.player.slashAbility.sword) {
                    const ac = this.player.body?.actionCoordinator;
                    if (ac && typeof ac.canPerform === 'function' && !ac.canPerform('attack')) {
                        if (this.player.slashAbility.returnWindow > 0 && !ac.isHardLocked() &&
                            (this.player.cameraSystem?.mode === 'THIRD_PERSON' || this.player.strikeInputMode === 'tap')) {
                            ac.queueAction('attack_3p');
                        }
                        this._slashFreestyleActive = false;
                        this._slashTouchId = null;
                        this._slashPointerActive = false;
                        return;
                    }
                    this.player.slashAbility.swordHeld = false;
                    const is3P = Boolean(this.player.cameraSystem && this.player.cameraSystem.mode === 'THIRD_PERSON');
                    const isTapMode = (this.player.strikeInputMode === 'tap');
                    if ((is3P || isTapMode) && typeof this.player.slashAbility.triggerThirdPersonAttack === 'function') {
                        this.player.slashAbility.triggerThirdPersonAttack();
                    } else {
                        this.player.slashAbility.triggerMacroCombo();
                    }
                }
            }

            this._slashFreestyleActive = false;
            this._slashTouchId = null;
            this._slashPointerActive = false;
        };

        this.elBtnSlash.addEventListener('touchstart', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this._slashTouchId !== null) return;
            const t = e.changedTouches[0];
            if (!t) return;
            this._slashTouchId = t.identifier;
            beginSlashTouch(t.clientX, t.clientY);
        }, { passive: false });

        this.elBtnSlash.addEventListener('touchmove', (e) => {
            e.preventDefault();
            e.stopPropagation();
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                if (t.identifier === this._slashTouchId) {
                    moveSlashTouch(t.clientX, t.clientY);
                    break;
                }
            }
        }, { passive: false });

        const onSlashTouchEnd = (e) => {
            e.preventDefault();
            e.stopPropagation();
            for (let i = 0; i < e.changedTouches.length; i++) {
                if (e.changedTouches[i].identifier === this._slashTouchId) {
                    endSlashTouch(e.type === 'touchcancel');
                    break;
                }
            }
        };
        this.elBtnSlash.addEventListener('touchend', onSlashTouchEnd);
        this.elBtnSlash.addEventListener('touchcancel', onSlashTouchEnd);

        this.elBtnSlash.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            this._slashPointerActive = true;
            beginSlashTouch(e.clientX, e.clientY);
        });

        // Global mousemove / mouseup for PC testing of Joystick, LookPad, and Slash Drag
        this._onWindowMouseMove = (e) => {
            if (this._joyPointerActive) moveJoy(e.clientX, e.clientY);
            if (this._lookPointerActive) {
                const rawDx = (e.clientX - this._lookLastX);
                const rawDy = (e.clientY - this._lookLastY);
                this._lookLastX = e.clientX;
                this._lookLastY = e.clientY;
                const dist = Math.hypot(rawDx, rawDy);
                if (dist >= 0.25) {
                    const accel = Math.min(1.85, 1.0 + Math.max(0, dist - 3.5) * 0.045);
                    const baseSens = 3.6;
                    const dx = rawDx * baseSens * accel;
                    const dy = rawDy * baseSens * accel * 0.74;
                    if (this.player && typeof this.player.applyMobileLook === 'function') {
                        this.player.applyMobileLook(dx, dy, false);
                    }
                }
            }
            if (this._slashPointerActive) moveSlashTouch(e.clientX, e.clientY);
        };
        this._onWindowMouseUp = () => {
            if (this._joyPointerActive) endJoy();
            if (this._lookPointerActive) this._lookPointerActive = false;
            if (this._slashPointerActive) endSlashTouch();
            if (this._jumpPointerActive) {
                this._jumpPointerActive = false;
                if (this.elBtnJump) this.elBtnJump.classList.remove('pressed');
                if (this.player && typeof this.player.triggerMobileJumpUp === 'function') {
                    this.player.triggerMobileJumpUp();
                }
            }
        };
        window.addEventListener('mousemove', this._onWindowMouseMove);
        window.addEventListener('mouseup', this._onWindowMouseUp);

        // --- 4. JUMP / CHARGED LAUNCH BUTTON ---
        const onJumpDown = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            if (e && e.changedTouches) {
                if (this._jumpTouchId !== null) return;
                const t = e.changedTouches[0];
                if (!t) return;
                this._jumpTouchId = t.identifier;
            } else {
                this._jumpPointerActive = true;
            }
            this.tryAutoFullscreen();
            this.elBtnJump.classList.add('pressed');
            if (this.player && typeof this.player.triggerMobileJumpDown === 'function') {
                this.player.triggerMobileJumpDown();
            }
        };
        const onJumpUp = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            if (e && e.changedTouches) {
                let matched = false;
                for (let i = 0; i < e.changedTouches.length; i++) {
                    if (e.changedTouches[i].identifier === this._jumpTouchId) {
                        matched = true;
                        break;
                    }
                }
                if (!matched) return;
                this._jumpTouchId = null;
            } else {
                if (!this._jumpPointerActive) return;
                this._jumpPointerActive = false;
            }
            this.elBtnJump.classList.remove('pressed');
            if (this.player && typeof this.player.triggerMobileJumpUp === 'function') {
                this.player.triggerMobileJumpUp();
            }
        };
        this.elBtnJump.addEventListener('touchstart', onJumpDown, { passive: false });
        this.elBtnJump.addEventListener('touchend', onJumpUp, { passive: false });
        this.elBtnJump.addEventListener('touchcancel', onJumpUp, { passive: false });
        this.elBtnJump.addEventListener('mousedown', onJumpDown);
        this.elBtnJump.addEventListener('mouseup', onJumpUp);

        // --- 5. MOBILITY (AIRBORNE SKY-STEP / TELEPORT BLINK) BUTTON ---
        const onTeleport = (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            this.tryAutoFullscreen();
            // Fast 55ms tap gate so mobile players can rapid-chain AirBorne sky-step tiles!
            const now = performance.now();
            if (now - this._lastMobilityTapTime < 55) return;
            this._lastMobilityTapTime = now;
            if (this.player) {
                const ac = this.player.body?.actionCoordinator;
                if (ac && typeof ac.canPerform === 'function' && !ac.canPerform('mobility')) return;
                const mobSkill = this.player.activeMobilitySkill || this.player.teleportAbility;
                if (mobSkill) {
                    mobSkill.execute();
                    this.updateMobilityLabel(mobSkill.id);
                }
            }
        };
        this.elBtnTeleport.addEventListener('touchstart', onTeleport, { passive: false });
        this.elBtnTeleport.addEventListener('click', onTeleport);

        // --- 6. PAUSE, FULLSCREEN & PERSPECTIVE UTILITY BUTTONS ---
        const onCamModeToggle = (e) => {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            this.toggleCameraPerspective();
        };
        if (this.elBtnCamMode) {
            this.elBtnCamMode.addEventListener('touchstart', onCamModeToggle, { passive: false });
            this.elBtnCamMode.addEventListener('click', onCamModeToggle);
        }

        this.elBtnWeapon?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this._slashTouchId != null || this._slashPointerActive || this._guardPointer != null || this._kickPointer != null) return;
            this.player?.setCombatMode?.(this.bowMode ? 'UNARMED' : this.unarmedMode ? 'SCYTHE' : this.scytheMode ? 'SWORD' : 'BOW');
        });
        this.elBtnPause.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const pm = document.getElementById('pauseMenu');
            if (pm && window.inGame) {
                pm.style.display = 'flex';
                window.gameState = 'MENU';
                if (window.playerHud && typeof window.playerHud.setVisible === 'function') {
                    window.playerHud.setVisible(false);
                }
                this.setVisible(false);
            }
        });

        this.elBtnFullscreen.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            try {
                if (!document.fullscreenElement) {
                    await document.documentElement.requestFullscreen();
                    if (screen.orientation && typeof screen.orientation.lock === 'function') {
                        await screen.orientation.lock('landscape').catch(() => {});
                    }
                } else {
                    await document.exitFullscreen();
                }
            } catch (_) {}
        });
    }

    toggleCameraPerspective() {
        if (!this._shouldAcceptTap()) return;
        this.tryAutoFullscreen();
        if (this.player && this.player.input && typeof this.player.input._handleToggleCamera === 'function') {
            this.player.input._handleToggleCamera();
        } else if (this.player && this.player.cameraSystem && typeof this.player.cameraSystem.toggleMode === 'function') {
            const newMode = this.player.cameraSystem.toggleMode();
            if (window.playerHud && typeof window.playerHud.setPerspective === 'function') {
                window.playerHud.setPerspective(newMode);
            }
            if (window.playerHud && typeof window.playerHud.showToast === 'function') {
                window.playerHud.showToast(`CAMERA: ${newMode === 'THIRD_PERSON' ? '3RD PERSON' : '1ST PERSON'}`);
            }
            this.updateCameraModeLabel(newMode);
        }
    }

    updateCameraModeLabel(mode = null) {
        if (!this.elCamModeLabel || !this.elBtnCamMode) return;
        const currentMode = mode || (this.player?.cameraSystem?.mode) || 'THIRD_PERSON';
        const is1P = currentMode === 'FIRST_PERSON';
        this.elCamModeLabel.textContent = is1P ? '1P' : '3P';
        this.elBtnCamMode.classList.toggle('mode-1p', is1P);
        this.elBtnCamMode.classList.toggle('mode-3p', !is1P);
        this.elBtnCamMode.setAttribute('title', is1P ? 'Switch to 3rd Person (3P)' : 'Switch to 1st Person (1P)');
    }

    updateMobilityLabel(skillId = null) {
        if (!this.root) return;
        const lbl = this.root.querySelector('#mcMobilityLabel');
        if (!lbl) return;
        const activeId = skillId || this.player?.activeMobilitySkill?.id || this.player?.skills?.activeMobilityId || 'airborne';
        lbl.textContent = (activeId === 'teleport') ? 'BLINK' : 'AIR';
    }

    _tryEquipOrDropWeapon() {
        if (!this.player) return;
        if (this.player.weapons) {
            this.player.weapons.setCombatMode('SWORD');
            return;
        }
        const slash = this.player.slashAbility;
        if (slash && !slash.sword && slash.droppedSword) {
            slash.equip(slash.droppedSword);
        }
    }

    _syncSprintState() {
        const wantSprint = Boolean((this.autoSprintActive || this.manualSprintLock) && !this.player?.isStaminaExhausted);
        if (this.player && this.player.sprintAbility) {
            this.player.sprintAbility.isSprinting = wantSprint;
        }
        if (this.elStickBase) {
            this.elStickBase.classList.toggle('sprinting', wantSprint);
        }
        if (this.elBtnSprint) {
            this.elBtnSprint.classList.toggle('toggled', this.manualSprintLock);
        }
    }

    setBowMode(active, unarmed = false, scythe = false) {
        this.scytheMode = scythe;
        this.unarmedMode = unarmed;
        this.bowMode = active;
        if (!this.elBtnSlash) return;
        this.elBtnKick.hidden = !unarmed;
        this.elSlashLabel.textContent = scythe ? 'REAP' : unarmed ? 'PUNCH' : active ? 'DRAW' : 'SLASH';
        this.elBtnSlash.title = scythe ? 'Two cuts and a slam' : unarmed ? 'Punch' : active ? 'Tap to strike, tap again to sweep. Hold and drag to aim' : 'Tap to strike, swipe to slash';
        const label = this.elBtnGuard.querySelector('.mc-btn-label');
        if (label) label.textContent = scythe ? 'THROW' : active ? 'CANCEL' : 'GUARD';
        const guardIcon = this.elBtnGuard.querySelector('svg');
        if (guardIcon) {
            this.guardIcon ??= guardIcon.innerHTML;
            guardIcon.innerHTML = scythe
                ? '<path d="M3 8q6-7 14-3c7 4 4 13-4 13H5m5-5-5 5 5 4M6 10l8-2-4 5z"/>'
                : this.guardIcon;
        }
        const icon = this.elBtnSlash.querySelector('svg');
        if (icon) {
            this.slashIcon ??= icon.innerHTML;
            icon.innerHTML = scythe
                ? '<path d="M3 32 24 5M17 5Q35 4 34 29 28 12 17 10Z" fill="none" stroke="currentColor" stroke-width="2"/>'
                : unarmed
                ? '<path d="M10 30l-1-8-3-7V7l5-2 5-2 6-1 5 2 5 3v10l-5 7-1 6ZM11 5v9l5 1V3m0 12 6 1V2m0 14 5-2V4m5 10-10 2-4 6M9 23l18 4m-17 0 17-4" fill="none" stroke="currentColor" stroke-width="1.7"/>'
                : active
                ? '<path d="M5 2Q49 17 5 32V2M1 17H37l-6-5m6 5-6 5" stroke="currentColor" fill="none" stroke-width="2"/>'
                : this.slashIcon;
        }
        this.elBtnGuard.title = scythe ? 'Throw returning scythe' : unarmed ? 'Hold guard' : active ? 'Cancel draw' : 'Hold sword guard';
    }

    _resetAllTouches() {
        if (this.scytheMode || this.bowMode || this.unarmedMode) this.player?.weapons?.activeWeapon?.cancel();
        this._slashConsumed = this.holdingSlash = false;
        this._joyTouchId = null;
        this._joyPointerActive = false;
        this._lookTouchId = null;
        this._lookPointerActive = false;
        this._slashTouchId = null;
        this._slashPointerActive = false;
        this._slashFreestyleActive = false;
        this._jumpTouchId = null;
        this._jumpPointerActive = false;
        this.moveX = 0;
        this.moveY = 0;
        this.autoSprintActive = false;
        this.manualSprintLock = false;
        if (this.elStickNub) this.elStickNub.style.transform = 'translate3d(0px, 0px, 0px)';
        if (this.elStickBase) this.elStickBase.classList.remove('active', 'sprinting');
        this._kickPointer = null;
        this.elBtnKick?.classList.remove('pressed');
        if (this._guardPointer != null) {
            this._guardPointer = null;
            this.elBtnGuard?.classList.remove('pressed');
            (this.player?.weapons?.activeWeapon || this.player?.slashAbility)?.onGuardEnd?.();
        }
        if (this.elBtnSlash) this.elBtnSlash.classList.remove('pressed', 'freestyle-dragging');
        if (this.elSlashLabel) this.elSlashLabel.textContent = this.scytheMode ? 'REAP' : this.unarmedMode ? 'PUNCH' : this.bowMode ? 'DRAW' : 'SLASH';
        if (this.elBtnJump) this.elBtnJump.classList.remove('pressed');
        if (this.player) {
            if (this.player.keys) {
                this.player.keys.w = false;
                this.player.keys.a = false;
                this.player.keys.s = false;
                this.player.keys.d = false;
            }
            if (this.player.sprintAbility) {
                this.player.sprintAbility.isSprinting = false;
            }
            if (this.player.slashAbility) {
                this.player.slashAbility.swordHeld = false;
            }
            if (this.player.input && typeof this.player.input._resetInputs === 'function') {
                this.player.input._resetInputs();
            }
        }
    }

    dispose() {
        this._resetAllTouches();
        if (document.body) {
            document.body.classList.remove('mobile-hud-active');
        }
        if (this._onWindowMouseMove) window.removeEventListener('mousemove', this._onWindowMouseMove);
        if (this._onWindowMouseUp) window.removeEventListener('mouseup', this._onWindowMouseUp);
        if (this._onDeviceProfileChange && typeof window !== 'undefined') {
            window.removeEventListener('resize', this._onDeviceProfileChange);
            if (this._coarseMediaQuery && typeof this._coarseMediaQuery.removeEventListener === 'function') {
                this._coarseMediaQuery.removeEventListener('change', this._onDeviceProfileChange);
            }
            this._coarseMediaQuery = null;
        }
        if (this.root && this.root.parentNode) {
            this.root.parentNode.removeChild(this.root);
        }
        this.root = null;
        if (window.mobileControls === this) {
            window.mobileControls = null;
        }
    }
}
