import * as THREE from 'three';

// ---------------------------------------------------------------------------
// WindBlade — pooled high-energy sonic crescent projectile fired by the Golem.
//  * Multi-layered geometry: Blinding white-cyan razor cutting edge + aerodynamic wind wake
//  * High-frequency sonic micro-vibration in flight
//  * Shared geometries + materials created ONCE (zero GC pressure, 60 FPS clean)
//  * Swept hit test prevents tunneling through player
// ---------------------------------------------------------------------------

const ALIVE = 0, HIT = 1, EXPIRED = 2;

// Player hit volume, measured from the camera (eye) position
const PLAYER_RADIUS = 0.4;
const PLAYER_ABOVE_EYE = 0.15;   // head top
const PLAYER_BELOW_EYE = 1.1;    // torso — legs are intentionally NOT covered, so jumping the blade works
const CHEST_DROP = 0.6;          // blade aims this far below the eye

const MAX_ACTIVE = 12;

const GHOST_OPACITY = [0.90, 0.55, 0.30, 0.14];
const GHOST_SPACINGS = [0, 0.30, 0.60, 0.90];
const GHOST_SCALES = [1.0, 0.88, 0.74, 0.58];

const _prev = new THREE.Vector3();
const _look = new THREE.Vector3();

let _geo = null;
let _coreGeo = null;
let _mats = null;
let _coreMat = null;

const _all = [];
const _free = [];
const _activeList = [];

function _removeFromActive(b) {
    const idx = _activeList.indexOf(b);
    if (idx !== -1) {
        const last = _activeList.length - 1;
        _activeList[idx] = _activeList[last];
        _activeList.pop();
    }
}

function buildShared() {
    if (_geo) return;

    // 1. Aerodynamic main crescent body (XZ plane, forward on +Z)
    const off = 0.5;
    const yTip = Math.sqrt(1 - (off / 2) * (off / 2));
    const aA = Math.atan2(yTip, -off / 2);
    const aB = Math.atan2(yTip, off / 2);
    const shape = new THREE.Shape();
    shape.absarc(0, 0, 1, -aA, aA, false);
    shape.absarc(-off, 0, 1, aB, -aB, true);
    _geo = new THREE.ShapeGeometry(shape, 24);
    _geo.rotateZ(Math.PI / 2);
    _geo.rotateX(Math.PI / 2);

    // 2. High-energy razor cutting edge: slim crescent hugging outer perimeter
    const thinOff = 0.14;
    const yTipCore = Math.sqrt(1 - (thinOff / 2) * (thinOff / 2));
    const aACore = Math.atan2(yTipCore, -thinOff / 2);
    const aBCore = Math.atan2(yTipCore, thinOff / 2);
    const coreShape = new THREE.Shape();
    coreShape.absarc(0, 0, 1, -aACore, aACore, false);
    coreShape.absarc(-thinOff, 0, 1, aBCore, -aBCore, true);
    _coreGeo = new THREE.ShapeGeometry(coreShape, 24);
    _coreGeo.rotateZ(Math.PI / 2);
    _coreGeo.rotateX(Math.PI / 2);

    // Blinding white-cyan razor edge material (high bloom pickup)
    _coreMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xf0ffff).multiplyScalar(4.2),
        transparent: true,
        opacity: 1.0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
    });

    // 3. Multi-hued wind wake materials: Cyan -> Violet -> Deep Purple
    const COLORS = [0x7fe8ff, 0x8ea2ff, 0x9b7fe8, 0x6e52c8];
    const INTENSITIES = [2.6, 2.0, 1.5, 1.1];
    _mats = GHOST_OPACITY.map((o, i) => {
        const c = new THREE.Color(COLORS[i] ?? 0x9b7fe8).multiplyScalar(INTENSITIES[i] ?? 1.5);
        return new THREE.MeshBasicMaterial({
            color: c,
            transparent: true,
            opacity: o,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            toneMapped: false,
        });
    });
}

export class WindBlade {
    static get ALIVE() { return ALIVE; }
    static get HIT() { return HIT; }
    static get EXPIRED() { return EXPIRED; }

    static get activeBlades() {
        return _activeList;
    }

    // Optional world check: (fromVec3, toVec3) => true if terrain blocks the segment.
    // Hook your Three-Mesh-BVH raycast here: WindBlade.worldBlocked = (a, b) => ...
    static worldBlocked = null;

    constructor() {
        buildShared();
        this.group = new THREE.Group();

        // 1. Razor cutting edge at the front
        this.coreMesh = new THREE.Mesh(_coreGeo, _coreMat);
        this.coreMesh.position.z = 0.02;
        this.group.add(this.coreMesh);

        // 2. Aerodynamic slipstream trailing meshes
        this.ghostMeshes = [];
        for (let i = 0; i < GHOST_OPACITY.length; i++) {
            const m = new THREE.Mesh(_geo, _mats[i]);
            m.position.z = -GHOST_SPACINGS[i];
            m.scale.setScalar(GHOST_SCALES[i]);
            m.matrixAutoUpdate = true;
            this.group.add(m);
            this.ghostMeshes.push(m);
        }

        this.group.visible = false;
        this.pos = this.group.position;
        this.dir = new THREE.Vector3();
        this.active = false;
        this.speed = 100;
        this.acceleration = -30;
        this.damage = 12;
        this.range = 40;
        this.travelled = 0;
        this.targetY = 0;
        this.descendRate = 6;
        this.halfWidth = 1.2;
        this.halfHeight = 0.4;
        this.size = 1.5;
        this.lifetime = 0;
        this._pooled = false;
        this._whizHandle = null;
    }

    /**
     * @param {THREE.Scene} scene
     * @param {THREE.Vector3} origin   spawn point (world)
     * @param {THREE.Vector3} dirXZ    horizontal travel direction (normalised, y ignored)
     * @param {number} targetY         altitude the blade settles to (player chest at cast time)
     */
    static spawn(scene, origin, dirXZ, targetY, opts = {}) {
        buildShared();
        let b = _free.pop();
        if (!b) {
            if (_all.length >= MAX_ACTIVE) return null;
            b = new WindBlade();
            _all.push(b);
        }
        if (b.group.parent !== scene) scene.add(b.group);

        const mobParams = typeof window !== 'undefined' ? window.mobParams : null;
        b.speed = opts.speed ?? (mobParams ? mobParams.windBladeSpeed : 100);
        b.acceleration = opts.acceleration ?? (mobParams ? mobParams.windBladeAcceleration : -30);
        b.damage = opts.damage ?? 12;
        b.range = opts.range ?? 40;
        b.size = opts.size ?? 1.5;
        b.halfWidth = opts.halfWidth ?? 1.2;
        b.targetY = targetY;
        b.travelled = 0;
        b.lifetime = 0;
        b.active = true;
        b._pooled = false;
        if (_activeList.indexOf(b) === -1) _activeList.push(b);

        b.dir.set(dirXZ.x, 0, dirXZ.z);
        if (b.dir.lengthSq() < 1e-6) b.dir.set(0, 0, 1);
        b.dir.normalize();

        b.pos.copy(origin);
        b.group.scale.setScalar(b.size);
        b.group.rotation.set(0, 0, 0);
        _look.copy(origin).add(b.dir);
        b.group.lookAt(_look);
        b.group.rotateZ((Math.random() - 0.5) * 0.4); // slight roll so no two look identical
        b.group.visible = true;

        return b;
    }

    update(dt, player) {
        if (!this.active) return EXPIRED;

        // Apply dynamic acceleration to flight speed
        if (this.acceleration !== 0) {
            this.speed = Math.max(0, this.speed + this.acceleration * dt);
        }

        this.lifetime += dt;
        // Safety timeout so zero-speed or decelerated blades clean up
        if (this.lifetime > 8.0) return EXPIRED;

        _prev.copy(this.pos);
        const step = this.speed * dt;
        this.pos.x += this.dir.x * step;
        this.pos.z += this.dir.z * step;
        const maxDy = this.descendRate * dt;
        this.pos.y += Math.max(-maxDy, Math.min(maxDy, this.targetY - this.pos.y));
        this.travelled += step;

        // Sonic micro-vibration: subtle high-frequency lateral flutter
        const flutter = 1.0 + Math.sin(this.travelled * 28) * 0.035;

        // shrink out over the last 15% of range
        const tail = 1 - this.travelled / this.range;
        const tailScale = tail < 0.15 ? Math.max(0.01, tail / 0.15) : 1;
        this.group.scale.set(this.size * tailScale * flutter, this.size * tailScale, this.size * tailScale);

        if (this.travelled >= this.range) return EXPIRED;
        if (WindBlade.worldBlocked && WindBlade.worldBlocked(_prev, this.pos)) return EXPIRED;

        // Swept test: closest point on this frame's XZ segment to the player's 3D body (with camera fallback)
        const hasBody = Boolean(player && player.body && player.body.physics && player.body.physics.position);
        const bodyPos = hasBody ? player.body.physics.position : player.camera.position;
        const eyeY = hasBody ? (bodyPos.y + (player.eyeLevelOffset || 4.704)) : bodyPos.y;
        const playerRadius = hasBody ? (0.45 * (player.scaleOffset || 1.568)) : PLAYER_RADIUS;
        const belowEye = hasBody ? ((player.eyeLevelOffset || 4.704) - 1.15) : PLAYER_BELOW_EYE;
        const aboveEye = hasBody ? 0.35 : PLAYER_ABOVE_EYE;

        const sx = this.pos.x - _prev.x, sz = this.pos.z - _prev.z;
        const len2 = sx * sx + sz * sz;
        let t = len2 > 1e-8 ? ((bodyPos.x - _prev.x) * sx + (bodyPos.z - _prev.z) * sz) / len2 : 1;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = _prev.x + sx * t, cz = _prev.z + sz * t;
        const cy = _prev.y + (this.pos.y - _prev.y) * t;
        const dx = bodyPos.x - cx, dz = bodyPos.z - cz;
        const r = this.halfWidth + playerRadius;
        if (dx * dx + dz * dz < r * r &&
            cy + this.halfHeight > eyeY - belowEye &&
            cy - this.halfHeight < eyeY + aboveEye) {
            return HIT;
        }
        return ALIVE;
    }

    /**
     * Mid-air sword deflection: silences whiz SFX and deactivates immediately without
     * returning to the free pool while the owning mob still holds a reference in `_blades`.
     * The owning mob's `_tickAttackFx` calls `release()` and swap-removes on the next tick.
     */
    deflect() {
        if (this._whizHandle) {
            try { this._whizHandle.stop(); } catch (_) {}
            this._whizHandle = null;
        }
        if (!this.active) return;
        this.active = false;
        this.group.visible = false;
        _removeFromActive(this);
    }

    release() {
        if (this._whizHandle) {
            try { this._whizHandle.stop(); } catch (_) {}
            this._whizHandle = null;
        }
        this.active = false;
        this.speed = 100;
        this.acceleration = -30;
        this.lifetime = 0;
        this.group.visible = false;
        _removeFromActive(this);
        if (!this._pooled) {
            this._pooled = true;
            _free.push(this);
        }
    }

    static updateRings(dt) {
        // No-op kept for backwards compatibility
    }

    // Call on level unload — frees all shared GPU resources
    static disposeAll() {
        for (const b of _all) {
            if (b._whizHandle) {
                try { b._whizHandle.stop(); } catch (_) {}
                b._whizHandle = null;
            }
            b.active = false;
            b._pooled = false;
            if (b.group.parent) b.group.parent.remove(b.group);
        }
        _all.length = 0;
        _free.length = 0;
        _activeList.length = 0;
        if (_geo) { _geo.dispose(); _geo = null; }
        if (_coreGeo) { _coreGeo.dispose(); _coreGeo = null; }
        if (_mats) { _mats.forEach(m => m.dispose()); _mats = null; }
        if (_coreMat) { _coreMat.dispose(); _coreMat = null; }
    }
}

if (typeof window !== 'undefined') {
    window.WindBlade = WindBlade;
}
