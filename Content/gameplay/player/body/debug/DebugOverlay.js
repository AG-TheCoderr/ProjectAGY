import * as THREE from 'three';
import { SCALE } from '../skeleton/HumanoidDefinition.js';
import { RELEASE_CONFIG } from '../../../../engine/config/ReleaseConfig.js';

/**
 * Project A.G.Y — DebugOverlay.js
 * 
 * Comprehensive On-Screen Physics Telemetry & 3D Visualizer.
 * Toggled via [F2].
 * 
 * Provides:
 * - Real-time locomotion state & kinematic telemetry HUD
 * - 3D terrain normal vector arrow
 * - 3D anticipatory slope probe visualization
 * - Capsule collider wireframe indicator
 * - Zero rendering/CPU overhead when toggled off
 */

export class DebugOverlay {
  /**
   * @param {THREE.Scene} scene
   * @param {PlayerBody} playerBody
   */
  constructor(scene, playerBody) {
    this.scene = scene;
    this.body = playerBody;

    this.enabled = false;
    this._fps = 60;
    this._frameCount = 0;
    this._fpsTimer = 0;

    // Disabled completely in public showcase builds
    if (!RELEASE_CONFIG.enablePhysicsDebug) {
      return;
    }

    // 1. Build DOM HUD
    if (typeof document !== 'undefined') {
      this._createDomHud();
    }

    // 2. Build 3D Visual Helpers
    this._createVisualHelpers();

    // 3. Register F2 Toggle Listener
    if (typeof window !== 'undefined') {
      this._onKeyDown = (e) => {
        if (e.code === 'F2') {
          const binds = window.keybinds || {};
          const isMapped = Object.values(binds).some(b => typeof b === 'string' && b.toUpperCase() === 'F2');
          if (isMapped) return;
          e.preventDefault();
          this.toggle();
        }
      };
      window.addEventListener('keydown', this._onKeyDown);
    }

    // Initial sync
    this._updateVisibility();
  }

  /**
   * Toggles debug overlay on or off.
   * @param {boolean} [forcedState]
   */
  toggle(forcedState) {
    if (!RELEASE_CONFIG.enablePhysicsDebug) return;
    this.enabled = (forcedState !== undefined) ? forcedState : !this.enabled;
    this._updateVisibility();
    console.log(`[DebugOverlay] F2 Debug Overlay: ${this.enabled ? 'ACTIVE' : 'OFF'}`);
  }

  /**
   * Updates visibility of DOM and 3D visual helpers.
   * @private
   */
  _updateVisibility() {
    if (this.hudEl) {
      this.hudEl.style.display = this.enabled ? 'block' : 'none';
    }
    if (this.helpersGroup) {
      this.helpersGroup.visible = this.enabled;
    }
  }

  /**
   * Creates clean on-screen telemetry HUD container.
   * @private
   */
  _createDomHud() {
    let el = document.getElementById('agy-physics-debug-overlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'agy-physics-debug-overlay';
      el.style.cssText = `
        position: fixed;
        top: 12px;
        left: 12px;
        z-index: 99999;
        background: rgba(6, 8, 12, 0.82);
        border: 1px solid rgba(255, 47, 47, 0.6);
        border-left: 3px solid #ff2f2f;
        box-shadow: 0 4px 18px rgba(0,0,0,0.6);
        color: #e6e6e6;
        font-family: 'Share Tech Mono', monospace, monospace;
        font-size: 11px;
        line-height: 1.45;
        padding: 8px 12px;
        pointer-events: none;
        user-select: none;
        display: none;
        min-width: 280px;
        border-radius: 2px;
      `;
      document.body.appendChild(el);
    }
    this.hudEl = el;
  }

  /**
   * Creates 3D arrow and wireframe helpers in scene.
   * @private
   */
  _createVisualHelpers() {
    this.helpersGroup = new THREE.Group();
    this.helpersGroup.name = 'AGY_DebugPhysicsHelpers';

    // Normal arrow (Yellow)
    this.normalArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
      1.2 * SCALE,
      0xf2c14e,
      0.25 * SCALE,
      0.15 * SCALE
    );
    this.helpersGroup.add(this.normalArrow);

    // Forward velocity / lead arrow (Cyan)
    this.leadArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, 0),
      0.8 * SCALE,
      0x00ffff,
      0.20 * SCALE,
      0.12 * SCALE
    );
    this.helpersGroup.add(this.leadArrow);

    // Capsule base ring indicator (Red)
    const ringGeo = new THREE.RingGeometry(0.28 * SCALE, 0.32 * SCALE, 16);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff2f2f, side: THREE.DoubleSide });
    this.baseRing = new THREE.Mesh(ringGeo, ringMat);
    this.helpersGroup.add(this.baseRing);

    this.scene.add(this.helpersGroup);
  }

  /**
   * Per-frame update called from GameEngine/PlayerBody.
   * @param {number} dt
   */
  update(dt) {
    if (!this.enabled) return;

    // Track FPS
    this._frameCount++;
    this._fpsTimer += dt;
    if (this._fpsTimer >= 0.5) {
      this._fps = Math.round(this._frameCount / this._fpsTimer);
      this._frameCount = 0;
      this._fpsTimer = 0;
    }

    const physics = this.body?.physics;
    if (!physics) return;

    const sensor = physics.groundSensor;
    const sm = physics.stateMachine;
    const pos = physics.position;
    const vel = physics.velocity;
    const spd = Math.hypot(vel.x, vel.z);

    // 1. Update 3D Visual Helpers
    if (this.helpersGroup && this.helpersGroup.visible) {
      this.baseRing.position.set(pos.x, pos.y + 0.02, pos.z);

      if (sensor) {
        this.normalArrow.position.set(pos.x, pos.y + 0.05, pos.z);
        this.normalArrow.setDirection(sensor.normal);

        this.leadArrow.position.set(pos.x, pos.y + 0.1, pos.z);
        if (spd > 0.1) {
          if (!this._vDirScratch) this._vDirScratch = new THREE.Vector3();
          this._vDirScratch.set(vel.x / spd, 0, vel.z / spd);
          this.leadArrow.setDirection(this._vDirScratch);
          this.leadArrow.visible = true;
        } else {
          this.leadArrow.visible = false;
        }
      }
    }

    // 2. Format Live HUD Text
    const stateStr = sm?.state ?? (physics.grounded ? 'GROUNDED' : 'AIRBORNE');
    const stateColor = (stateStr === 'GROUNDED') ? '#52f689' :
                       (stateStr.startsWith('AIRBORNE')) ? '#f9ca24' :
                       (stateStr === 'PRE_JUMP_SQUAT') ? '#e056fd' : '#ff4757';

    const normStr = sensor ? `${sensor.normal.x.toFixed(2)}, ${sensor.normal.y.toFixed(2)}, ${sensor.normal.z.toFixed(2)}` : '0, 1, 0';
    const angleStr = sensor ? `${sensor.slopeAngle.toFixed(1)}°` : '0°';
    const isWalkable = sensor ? (sensor.isWalkable ? 'YES' : 'TOO STEEP') : 'YES';
    const aheadProbe = sensor?.aheadSlopeDetected ? '<span style="color:#00ffff">ACTIVE</span>' : '<span style="color:#666">IDLE</span>';

    const footIK = this.body?.footIK;
    const footL = footIK?.feet?.L;
    const footR = footIK?.feet?.R;
    const pelvisOff = footIK?.pelvisOffset?.toFixed(3) ?? '0.000';

    if (!this.hudEl) return;
    this.hudEl.innerHTML = `
      <div style="display:flex; justify-content:space-between; margin-bottom:4px; border-bottom:1px solid #333; padding-bottom:3px;">
        <span style="font-weight:700; color:#ff2f2f;">A.G.Y PHYSICS TELEMETRY [F2]</span>
        <span style="color:#aaa;">FPS: <b style="color:#52f689;">${this._fps}</b></span>
      </div>
      <div>STATE: <b style="color:${stateColor};">${stateStr}</b> | Grounded: <b>${physics.grounded}</b></div>
      <div>POS:   <b>${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)}</b></div>
      <div>VEL:   <b>${vel.x.toFixed(1)}, ${vel.y.toFixed(1)}, ${vel.z.toFixed(1)}</b> | SPD: <b style="color:#ffbe76;">${spd.toFixed(1)} m/s</b></div>
      <div>SLOPE: <b>${angleStr}</b> (N: ${normStr}) | Walk: <b>${isWalkable}</b></div>
      <div>PROBE: Ahead Crest: ${aheadProbe} | DistToGnd: <b>${sensor?.distanceToGround.toFixed(3) ?? '0'}m</b></div>
      <div style="margin-top:3px; padding-top:3px; border-top:1px dashed #333; color:#ccc;">
        FOOT IK: L: <b>${footL?.groundY.toFixed(2) ?? '-'}</b> (hit: ${footL?.hasGroundHit ? '✓':'✗'}), R: <b>${footR?.groundY.toFixed(2) ?? '-'}</b> (hit: ${footR?.hasGroundHit ? '✓':'✗'}) | Pelvis: <b>${pelvisOff}m</b>
      </div>
    `;
  }

  /**
   * Cleanup event listeners and DOM elements.
   */
  dispose() {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', this._onKeyDown);
    }
    if (this.hudEl && this.hudEl.parentNode) {
      this.hudEl.parentNode.removeChild(this.hudEl);
      this.hudEl = null;
    }
    if (this.helpersGroup) {
      this.helpersGroup.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
          else child.material.dispose();
        }
      });
      if (this.helpersGroup.parent) {
        this.helpersGroup.parent.remove(this.helpersGroup);
      }
      this.helpersGroup = null;
    }
  }
}
