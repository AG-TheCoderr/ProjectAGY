/**
 * SwordTrailController.js
 * -----------------------------------------------------------------------------
 * High-level lifecycle for the procedural sword trail. Owns:
 *
 *   - the resolved configuration (live object)
 *   - blade socket resolution (explicit Object3D → node names → intelligent
 *     geometry-based fallback, with ownership tracking so derived sockets are
 *     never duplicated)
 *   - the sampler (motion -> samples)
 *   - the material pair (primary + ghost, shared by all ribbons)
 *   - the trail pool (fading history across combos) with capacity-preserving
 *     rebuilds so runtime quality switches NEVER restart the slash
 *   - attack lifecycle events, breaks, teleport protection hooks
 *   - the tuning API + expanded telemetry (reused objects, zero per-frame GC)
 *
 * LIFETIME MODEL (single source of truth — mirrored in the vertex shader and
 * in SwordTrailGeometry.buildVertices):
 *
 *   ns(sample)              = max(normalizedSpeed, normalizedOmega)
 *   effectiveLifetime(s)    = lifetime * (1 + lifetimeSpeedGain * ns(s))
 *   GPU fade                = 0 at age == effectiveLifetime(s)
 *   CPU prune (visible rng) = age > effectiveLifetime(s) + 0.03
 *   pool retirement         = now - lastSampleTime
 *                             > lifetime * (1 + lifetimeSpeedGain) + 0.05
 *
 * The CPU only prunes/retires AFTER the GPU has fully faded a sample, and the
 * shader never fades a sample before its configured lifetime.
 *
 * INTEGRATION (see INTEGRATION.md):
 *   const trail = new SwordTrailController({ ...overrides });
 *   await trail.init({ scene, sword, camera });
 *   trail.beginAttack({ power, seed });          // on attack start
 *   trail.update(dt, time, attackState);         // every frame, AFTER posing
 *   trail.endAttack();                           // on attack end
 *   trail.breakTrail();                          // combo/teleport/interrupt
 *   trail.dispose();
 *
 * Part of: player/ability/swordTrail/
 * -----------------------------------------------------------------------------
 */

import * as THREE from 'three';
import { resolveConfig, DEFAULT_CONFIG, QUALITY_PRESETS, QUALITY_LEVELS } from './SwordTrailConfig.js';
import { SwordTrailMaterial } from './SwordTrailMaterial.js';
import { SwordTrailSampler } from './SwordTrailSampler.js';
import { SwordTrailPool } from './SwordTrailPool.js';
import { clamp } from './SwordTrailMath.js';

/** Attack-state description consumed by update(). */
export const ATTACK_PHASE = {
    IDLE: 'idle',
    WINDUP: 'windup',
    ACTIVE: 'active',
    RECOVERY: 'recovery',
};

export class SwordTrailController {
    /**
     * @param {object} [overrides] partial SwordTrailConfig (quality, colors, ...)
     */
    constructor(overrides = {}) {
        this.config = resolveConfig(overrides);
        this.overrides = { ...overrides };

        this.scene = null;
        this.camera = null;
        this.sword = null;

        this.material = null;       // SwordTrailMaterial (primary + ghost)
        this.sampler = new SwordTrailSampler(this.config);
        this.pool = null;

        this.currentTrail = null;
        this.attack = {
            active: false,
            phase: ATTACK_PHASE.IDLE,
            progress: 0,
            power: 1,
            seed: 0,
        };
        this._seedCounter = 1;
        this._lastTime = 0;
        this._peakFired = false;
        this._wakeRemainder = 0;
        this._wakeCount = 0;
        this._emittedCount = 0;

        // derived-socket ownership (#12): only sockets WE created are tracked
        // here and removed/replaced on re-resolution — never leaked.
        this._derivedRoot = null;
        this._derivedTip = null;
        this.socketSource = 'none'; // 'explicit' | 'named' | 'derived'

        // Tuning API callbacks.
        this.onTrailPeak = null;

        // Preallocated sampler context — mutated in place every frame (zero GC).
        this._ctx = {
            time: 0, dt: 0,
            attack: { active: false, progress: 0, power: 1, seed: 0 },
            trail: null,
        };

        // Preallocated pool statistics — mutated in place (#1: never allocate
        // per frame).
        this._poolStats = { samples: 0, visible: 0, triangles: 0 };

        // Preallocated telemetry snapshot (mutated in place, #20).
        this.stats = {
            cpuMs: 0, cpuMsAvg: 0,
            cpuSamplerMs: 0, cpuGeometryMs: 0,
            samples: 0, visibleSamples: 0,
            triangles: 0, activeTrails: 0, emittedTrails: 0,
            ringOccupancy: 0,
            emitting: false,
            speed: 0, normalizedSpeed: 0,
            angularSpeed: 0, axialSpeed: 0, curvature: 0,
            quality: this.config.quality, enabled: this.config.enabled,
            lastBreak: null, socketSource: 'none',
        };

        this._enabled = this.config.enabled;
        this._disposed = false;
        this.params = this.config; // Backward-compatibility shim for legacy callers

        this.sampler.onDiscontinuity = () => {
            // Teleport / hitch / NaN: cut the current ribbon; the next attack
            // gets a fresh one. Never connect unrelated positions.
            this._endCurrentTrail(true);
        };
    }

    /**
     * Backward-compatibility stub: ribbons are attached to the scene during init().
     */
    ensureInScene() {
        return true;
    }

    // -------------------------------------------------------------------------
    // init / teardown
    // -------------------------------------------------------------------------

    /**
     * Initialize GPU resources and resolve the blade sockets.
     * @param {object} opts
     * @param {THREE.Scene} opts.scene
     * @param {THREE.Object3D} [opts.sword]  sword root (Sword.glb scene or equivalent)
     * @param {THREE.Camera} [opts.camera]   for view-facing energy (optional)
     * @param {THREE.Object3D} [opts.bladeRoot] explicit socket override
     * @param {THREE.Object3D} [opts.bladeTip]  explicit socket override
     * @param {object} [opts.motion] Shared arena particle emitters
     * @param {string} [opts.vertSource] GLSL source override (bundlers)
     * @param {string} [opts.fragSource] GLSL source override (bundlers)
     */
    async init(opts = {}) {
        this.scene = opts.scene;
        this.motion = opts.motion || null;
        this.camera = opts.camera || null;
        this.sword = opts.sword || null;

        let sources = { vert: opts.vertSource, frag: opts.fragSource };
        if (!sources.vert || !sources.frag) {
            try {
                const fetched = await SwordTrailMaterial.loadShaders();
                sources.vert = sources.vert || fetched.vert;
                sources.frag = sources.frag || fetched.frag;
            } catch (err) {
                // Graceful failure: the game must never crash because a shader
                // file is missing — the trail simply disables itself.
                console.warn('[SwordTrail] shader load failed, trail disabled:', err?.message || err);
                this._enabled = false;
                this.config.enabled = false;
                return this;
            }
        }

        if (this._disposed) return this;

        this.material = new SwordTrailMaterial({
            config: this.config,
            vertSource: sources.vert,
            fragSource: sources.frag,
        });
        this.material.setTier(this.config.tierIndex);

        this._buildPool();

        this.setBladeNodes(opts.bladeRoot || null, opts.bladeTip || null);
        return this;
    }

    _buildPool() {
        if (this.pool) this.pool.dispose();
        const ghostOn = this.config.secondaryTrail !== 'off';
        this.pool = new SwordTrailPool({
            size: this.config.maxActiveTrails,
            maxSamples: this.config.maxSamples,
            scene: this.scene,
            primaryMaterial: this.material.primary,
            ghostMaterial: ghostOn ? this.material.ghost : null,
        });
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this.motion = null;
        this._endCurrentTrail(true);
        if (this.pool) { this.pool.dispose(); this.pool = null; }
        if (this.material) { this.material.dispose(); this.material = null; }
        this._clearDerivedSockets();
        this.sampler.attach(null, null);
    }

    // -------------------------------------------------------------------------
    // blade socket resolution (#11: explicit → names → intelligent fallback)
    // -------------------------------------------------------------------------

    /**
     * Resolve blade sockets. Resolution order:
     *   1. explicit Object3D references (best — from your GLB rig)
     *   2. configured node names (config.bladeRootNode / bladeTipNode) searched
     *      recursively inside `this.sword`
     *   3. intelligent geometry-based fallback: per-mesh analysis finds the
     *      blade (longest mesh), the grip end (cluster of small meshes), and
     *      places sockets at the blade base / tip — orientation-aware, so a
     *      model built tip-down is detected correctly
     *
     * @param {THREE.Object3D|null} rootObj
     * @param {THREE.Object3D|null} tipObj
     */
    setBladeNodes(rootObj = null, tipObj = null) {
        let root = rootObj || null;
        let tip = tipObj || null;
        this.socketSource = 'explicit';

        if (!root || !tip) {
            const found = this._findSocketsByName();
            root = root || found.root;
            tip = tip || found.tip;
            if (root && tip) this.socketSource = 'named';
        }
        if ((!root || !tip) && this.sword) {
            const derived = this._deriveSocketsFromGeometry(this.sword);
            root = root || derived.root;
            tip = tip || derived.tip;
            if (derived.created) {
                this.socketSource = 'derived';
                console.info(
                    `[SwordTrail] blade sockets derived from sword geometry ` +
                    `(blade length ≈ ${derived.length.toFixed(3)}m, grip at ${derived.gripEnd}). ` +
                    `Add "${this.config.bladeRootNode}"/"${this.config.bladeTipNode}" nodes ` +
                    `to Sword.glb for exact calibration.`
                );
            }
        }

        this.bladeRoot = root || null;
        this.bladeTip = tip || null;
        this.sampler.attach(this.bladeRoot, this.bladeTip);
        return !!(root && tip);
    }

    _findSocketsByName() {
        const out = { root: null, tip: null };
        const sword = this.sword;
        if (!sword) return out;
        const rootName = (this.config.bladeRootNode || '').toLowerCase();
        const tipName = (this.config.bladeTipNode || '').toLowerCase();
        if (!rootName && !tipName) return out;
        sword.traverse((node) => {
            const n = (node.name || '').toLowerCase();
            if (rootName && n === rootName && !out.root) out.root = node;
            if (tipName && n === tipName && !out.tip) out.tip = node;
        });
        return out;
    }

    /** Remove sockets we created (#12: never leak or duplicate derived nodes). */
    _clearDerivedSockets() {
        if (this._derivedRoot && this._derivedRoot.parent) {
            this._derivedRoot.parent.remove(this._derivedRoot);
        }
        if (this._derivedTip && this._derivedTip.parent) {
            this._derivedTip.parent.remove(this._derivedTip);
        }
        this._derivedRoot = null;
        this._derivedTip = null;
    }

    /**
     * Intelligent geometry-based socket derivation (#11).
     *
     * Instead of blindly using the whole model's longest axis, this analyzes
     * each mesh's local AABB:
     *   - the BLADE is the mesh with the largest extent along the dominant axis
     *   - the GRIP end is where small meshes (handle, guard, pommel) cluster
     *   - the blade base socket sits just inside the blade's guard end; the
     *     tip socket at the blade's far end
     * Orientation-aware: if the handle cluster is on the +axis side, the tip
     * is derived on the -axis side (and vice versa).
     */
    _deriveSocketsFromGeometry(sword) {
        this._clearDerivedSockets();

        // ---- collect per-mesh local AABBs (init-time: allocations allowed) ----
        sword.updateWorldMatrix(false, true);
        const v = new THREE.Vector3();
        const meshes = [];
        const overall = new THREE.Box3();
        sword.traverse((node) => {
            if (!node.isMesh || !node.geometry) return;
            const gb = node.geometry.boundingBox || (node.geometry.computeBoundingBox(), node.geometry.boundingBox);
            if (!gb || (gb.isEmpty && gb.isEmpty())) return;
            const local = new THREE.Box3();
            for (let i = 0; i < 8; i++) {
                v.set(
                    i & 1 ? gb.max.x : gb.min.x,
                    i & 2 ? gb.max.y : gb.min.y,
                    i & 4 ? gb.max.z : gb.min.z
                );
                node.localToWorld(v);
                sword.worldToLocal(v);
                local.expandByPoint(v);
            }
            meshes.push(local);
            overall.union(local);
        });
        if (meshes.length === 0 || overall.isEmpty()) {
            return { root: null, tip: null, created: false, length: 0, gripEnd: '?' };
        }

        // ---- dominant axis --------------------------------------------------------
        const size = new THREE.Vector3();
        overall.getSize(size);
        const axis = size.x >= size.y && size.x >= size.z ? 'x'
            : (size.y >= size.z ? 'y' : 'z');
        const totalLen = size[axis];
        const minA = overall.min[axis], maxA = overall.max[axis];

        // ---- blade = largest mesh extent along the axis -----------------------------
        let blade = null, bladeExtent = -1;
        for (const m of meshes) {
            const ext = m.max[axis] - m.min[axis];
            if (ext > bladeExtent) { bladeExtent = ext; blade = m; }
        }

        // ---- grip end = where SMALL meshes cluster (handle/guard/pommel) -------------
        // A mesh is "small hardware" if its axis extent is under 30% of the sword.
        let clusterMin = 0, clusterMax = 0;
        for (const m of meshes) {
            const ext = m.max[axis] - m.min[axis];
            if (ext > totalLen * 0.3) continue;
            if (m.max[axis] <= minA + totalLen * 0.35) clusterMin++;
            if (m.min[axis] >= maxA - totalLen * 0.35) clusterMax++;
        }
        // Grip at the min end unless the small-mesh cluster says otherwise.
        // Ties (single-mesh swords, no hardware) keep the +axis-is-tip convention.
        const gripAtMax = clusterMax > clusterMin;
        const gripEnd = gripAtMax ? '+' + axis : '-' + axis;

        // ---- socket placement -----------------------------------------------------------
        const center = new THREE.Vector3();
        overall.getCenter(center);
        const rootPos = center.clone();
        const tipPos = center.clone();
        let length = 0;
        if (gripAtMax) {
            // handle on the +axis side -> blade extends toward -axis
            tipPos[axis] = blade.min[axis];
            rootPos[axis] = blade.max[axis] - bladeExtent * 0.06;
            length = blade.max[axis] - blade.min[axis];
        } else {
            tipPos[axis] = blade.max[axis];
            rootPos[axis] = blade.min[axis] + bladeExtent * 0.06;
            length = blade.max[axis] - blade.min[axis];
        }

        const root = new THREE.Object3D();
        root.name = this.config.bladeRootNode || 'BladeRoot';
        root.position.copy(rootPos);
        const tip = new THREE.Object3D();
        tip.name = this.config.bladeTipNode || 'BladeTip';
        tip.position.copy(tipPos);
        sword.add(root);
        sword.add(tip);

        this._derivedRoot = root;   // ownership tracked — replaced, never leaked
        this._derivedTip = tip;
        return { root, tip, created: true, length, gripEnd };
    }

    /** Swap the sword object (GLB reload) and re-resolve sockets. */
    setSword(sword) {
        this.sword = sword || null;
        this._clearDerivedSockets();
        this.bladeRoot = null;
        this.bladeTip = null;
        return this.setBladeNodes(null, null);
    }

    // -------------------------------------------------------------------------
    // attack lifecycle (called by Slash.js)
    // -------------------------------------------------------------------------

    /**
     * A new attack begins. Acquires a fresh ribbon from the pool — any trail
     * still fading from a previous attack keeps fading independently, so
     * combos never produce a connecting line (built-in discontinuity).
     * @param {object} [info]
     * @param {number} [info.power]   0..1 attack power
     * @param {number} [info.seed]    deterministic per-attack seed
     */
    beginAttack(info = {}) {
        if (this._disposed || !this.pool || globalThis.window?.combatJuice?.reduced) return;
        const seed = Number.isFinite(info.seed)
            ? info.seed
            : (this._seedCounter++ * 2654435761 % 4294967296) / 4294967296 * 1000;
        const power = Number.isFinite(info.power) ? clamp(info.power, 0, 1) : 1;

        this._endCurrentTrail(true); // combo transition = guaranteed break
        this.currentTrail = this.pool.acquire(seed, this._lastTime);
        this.currentTrail.power = power;
        this.currentTrail.setGhostVisible(
            SwordTrailMaterial.ghostEnabledFor(this.config, power));
        this.sampler.reset(this._lastTime);
        this._emittedCount++;

        this.attack.active = true;
        this.attack.phase = ATTACK_PHASE.WINDUP;
        this.attack.progress = 0;
        this.attack.power = power;
        this.attack.seed = seed;
        this._peakFired = false;
        this._wakeRemainder = 0;
        this._wakeCount = 0;
    }

    /**
     * The attack finished. Emission stops; the ribbon freezes and fades on the
     * GPU while the pool keeps it visible.
     */
    endAttack() {
        this.attack.active = false;
        this.attack.phase = ATTACK_PHASE.IDLE;
        this._endCurrentTrail(false);
    }

    /**
     * Hard break: combo transition, teleport, sheathing, animation interrupt.
     * The current ribbon stops emitting immediately (it fades where it is);
     * the next beginAttack() starts a fresh ribbon.
     */
    breakTrail() {
        this._endCurrentTrail(true);
        this.attack.active = false;
    }

    /** Instantly clear every ribbon (respawn / reset). */
    clear() {
        this.breakTrail();
        if (this.pool) this.pool.clearAll();
    }

    /**
     * Full reset: re-resolve sockets from the configured sword and restart
     * the sampler. Derived sockets are replaced (never duplicated — #12).
     */
    reset() {
        this.clear();
        this.setSword(this.sword);
        this.sampler.reset(this._lastTime);
    }

    _endCurrentTrail(broken) {
        if (this.currentTrail) {
            this.currentTrail.endEmission(broken);
            this.currentTrail = null;
        }
        this.attack.active = false;
    }

    // -------------------------------------------------------------------------
    // per-frame update (AFTER sword animation has been applied)
    // -------------------------------------------------------------------------

    /**
     * @param {number} dt   elapsed seconds (game clock)
     * @param {number} time absolute trail-clock seconds
     * @param {object} [attackState] {active, phase, progress, power}
     */
    update(dt, time, attackState = null) {
        const t0 = performance.now();
        this._lastTime = time;
        if (this._disposed || !this.pool) return;

        if (globalThis.window?.combatJuice?.reduced) {
            if (this.pool.activeCount || this.attack.active) this.clear();
            return;
        }
        const cfg = this.config;
        const attack = this.attack;

        if (attackState) {
            // External state wins (Slash.js is the source of truth for combat).
            if (typeof attackState.active === 'boolean' && attackState.active !== attack.active) {
                if (attackState.active) {
                    this.beginAttack({ power: attackState.power, seed: attackState.seed });
                } else {
                    this.endAttack();
                }
            }
            if (typeof attackState.progress === 'number') {
                attack.progress = clamp(attackState.progress, 0, 1);
            }
            if (typeof attackState.power === 'number') {
                attack.power = clamp(attackState.power, 0, 1);
            }
            if (typeof attackState.phase === 'string') {
                attack.phase = attackState.phase;
            }
        }

        if (!this._enabled) {
            // Disabled: let existing ribbons finish fading gracefully.
            this.material?.setTime(time);
            this._advancePool(time);
            this._writeStats(t0, 0, 0);
            return;
        }

        // --- sampler (preallocated ctx, zero per-frame allocation) ----------------
        const trail = this.currentTrail && this.currentTrail.emitting
            ? this.currentTrail : null;
        const ctx = this._ctx;
        ctx.time = time;
        ctx.dt = dt;
        ctx.attack.active = attack.active;
        ctx.attack.progress = attack.progress;
        ctx.attack.power = attack.power;
        ctx.attack.seed = attack.seed;
        ctx.trail = trail;
        const tSampler0 = performance.now();
        const res = this.sampler.update(ctx);
        const tSampler1 = performance.now();

        if (res.broken) {
            // Teleport / NaN / hitch — sampler already ended emission via the
            // discontinuity hook; make sure bookkeeping agrees.
            this.currentTrail = null;
            this.attack.active = false;
        } else if (cfg.emissionMode === 'motion' && !this.currentTrail
            && (this.sampler.telemetry.gateSpeed || this.sampler.telemetry.gateAngular)) {
            // Motion-only mode: (re)open an emission session when the blade
            // moves again after a break (#14 recovery).
            this.currentTrail = this.pool.acquire(0, time);
            this.currentTrail.power = 1;
            this.currentTrail.setGhostVisible(
                SwordTrailMaterial.ghostEnabledFor(this.config, 1));
            this.sampler.reset(time);
        }

        // --- live head pair -> geometry (ribbon stays attached between commits)
        if (this.currentTrail && this.sampler.telemetry.liveActive) {
            this.currentTrail.setLive(this.sampler._live);
        }

        // The same validated socket motion drives local and remote cuts.
        // Distance, rather than frames held, controls how many flecks appear.
        if (this.motion && attack.active && attack.phase === ATTACK_PHASE.ACTIVE &&
            res.distance > 8 * dt && !res.broken) {
            const low = this.motion.low || cfg.quality === 'low';
            this._wakeRemainder += res.distance * (low ? 1.4 : 2.8);
            const n = Math.min(Math.floor(this._wakeRemainder), (low ? 9 : 18) - this._wakeCount);
            if (n > 0) {
                this.motion.sweep(res, n);
                this._wakeCount += n;
                this._wakeRemainder -= n;
            }
        }

        // --- optional peak event (near maximum energy) ---------------------------
        const ns = this.sampler.telemetry.normalizedSpeed;
        if (!this._peakFired && attack.active && ns >= 0.85) {
            this._peakFired = true;
            if (this.onTrailPeak) {
                this.onTrailPeak({
                    speed: this.sampler.telemetry.smoothedSpeed,
                    power: attack.power,
                    time,
                });
            }
        }

        // --- pool advance (timed for telemetry) ------------------------------------
        const tGeom0 = performance.now();
        this._advancePool(time);
        const tGeom1 = performance.now();

        // --- material clock (drives GPU-side fading with zero CPU per trail) ------
        if (this.material) this.material.setTime(time);

        // --- debug instrumentation (#19: zero cost when disabled) -------------------

        this._writeStats(t0, tSampler1 - tSampler0, tGeom1 - tGeom0);
    }

    _advancePool(time) {
        const cfg = this.config;
        const p = this._poolStats;      // preallocated — mutated in place (#1)
        p.samples = 0; p.visible = 0; p.triangles = 0;
        const trails = this.pool.trails;
        for (let i = 0; i < trails.length; i++) {
            const t = trails[i];
            if (t.emitting || t.dirty) {
                t.buildVertices(time, cfg.lifetime, cfg.lifetimeSpeedGain);
            }
            if (t.state !== 'dead') {
                p.samples += t.count;
                p.visible += t.visiblePairs || 0;
                p.triangles += t.triangleCount;
            }
        }
        // Retirement uses the WORST-CASE effective lifetime so the CPU never
        // retires a ribbon the GPU can still show (#10).
        const maxEffLife = cfg.lifetime * (1 + cfg.lifetimeSpeedGain);
        this.pool.sweep(time, maxEffLife);
    }

    _writeStats(t0, samplerMs, geomMs) {
        const tel = this.sampler.telemetry;
        const p = this._poolStats;
        const s = this.stats; // reused object — mutated in place
        const cpuMs = performance.now() - t0;
        s.cpuMs = cpuMs;
        s.cpuMsAvg = s.cpuMsAvg * 0.92 + cpuMs * 0.08;
        s.cpuSamplerMs = samplerMs;
        s.cpuGeometryMs = geomMs;
        s.samples = p.samples;
        s.visibleSamples = p.visible;
        s.triangles = p.triangles;
        s.activeTrails = this.pool ? this.pool.activeCount : 0;
        s.emittedTrails = this._emittedCount;
        s.ringOccupancy = this.currentTrail
            ? this.currentTrail.count / this.currentTrail.maxSamples : 0;
        s.emitting = tel.emitting;
        s.speed = tel.smoothedSpeed;
        s.normalizedSpeed = tel.normalizedSpeed;
        s.angularSpeed = tel.angularSpeed;
        s.axialSpeed = tel.axialSpeed;
        s.curvature = tel.curvature;
        s.quality = this.config.quality;
        s.enabled = this._enabled;
        s.lastBreak = tel.lastBreak;
        s.socketSource = this.socketSource;
    }

    // -------------------------------------------------------------------------
    // developer tuning API
    // -------------------------------------------------------------------------

    setEnabled(v) {
        this._enabled = !!v;
        this.config.enabled = this._enabled;
        if (!this._enabled) {
            this._endCurrentTrail(true);
        } else if (this.pool) {
            for (const t of this.pool.trails) {
                const visible = t.state !== 'dead';
                t.mesh.visible = visible;
                if (t.ghostMesh) t.ghostMesh.visible = visible && t.ghostWanted;
            }
        }
    }

    /**
     * Change quality tier at runtime — WITHOUT restarting the slash (#3).
     * Shader defines update on the shared materials; if the ring capacity or
     * ghost-layer availability changed, the pool is rebuilt and every live
     * ribbon's history is ADOPTED into the new structures (same seed, same
     * arc-length u, same frame orientation, same attack state).
     */
    setQuality(q) {
        if (!QUALITY_LEVELS.includes(q) || q === this.config.quality) return;
        const prevCfg = this.config;
        this.overrides.quality = q;
        this.config = resolveConfig(this.overrides);
        if (this.sampler) this.sampler.config = this.config;
        if (this.material) {
            this.material.applyConfig(this.config);
            this.material.setTier(this.config.tierIndex);
        }

        const capacityChanged = this.pool && (
            this.config.maxSamples !== prevCfg.maxSamples
            || this.config.maxActiveTrails !== prevCfg.maxActiveTrails
            || (this.config.secondaryTrail !== 'off') !== (prevCfg.secondaryTrail !== 'off')
        );
        if (this.material && capacityChanged) {
            this._rebuildPoolPreservingState();
        }
    }

    /**
     * Rebuild pool geometry capacity while transferring every live ribbon's
     * state into the new pool (#3). Attack lifecycle, seed, power, progress
     * and sampler history are untouched — the ribbon never restarts.
     *
     * The CURRENT emitter is adopted FIRST and UNCONDITIONALLY — including
     * when it has zero committed samples (attack just began, or the emission
     * gates have not opened yet). Without this, currentTrail would keep
     * pointing into the disposed pool: dispose() removes the mesh from the
     * scene, so the ribbon could never render again for the rest of the
     * attack — an "active zero-sample trail". adoptFrom() preserves the
     * logical emitting state (seed, power, ghost flag, live-head record);
     * its sample-transfer loop is a no-op at count === 0, so the next valid
     * motion sample simply continues into a live ribbon. No new acquisition,
     * no restart, no discontinuity.
     */
    _rebuildPoolPreservingState() {
        const oldPool = this.pool;
        const ghostOn = this.config.secondaryTrail !== 'off';
        this.pool = new SwordTrailPool({
            size: this.config.maxActiveTrails,
            maxSamples: this.config.maxSamples,
            scene: this.scene,
            primaryMaterial: this.material.primary,
            ghostMaterial: ghostOn ? this.material.ghost : null,
        });

        // Adoption priority:
        //   1) the current emitter — even with zero committed samples
        //   2) fading ribbons that still have visible history
        // The current emitter goes FIRST so it can never be the ribbon a
        // (hypothetically) smaller pool drops.
        const ordered = [];
        for (const old of oldPool.trails) {
            if (old === this.currentTrail) continue; // adopted first, below
            if (old.state === 'dead' || old.count === 0) continue; // nothing visible to transfer
            ordered.push(old);
        }
        if (this.currentTrail) ordered.unshift(this.currentTrail);

        let adoptIdx = 0;
        for (const old of ordered) {
            const fresh = this.pool.trails[adoptIdx++];
            if (!fresh) break; // smaller pool: drop OLDEST fading ribbons —
                               // the current emitter is first, so it never drops
            fresh.adoptFrom(old);
            if (old === this.currentTrail) this.currentTrail = fresh;
        }
        oldPool.dispose();
    }

    /** Global width scale (multiplier on the width envelope). */
    setWidth(multiplier) { this.applyConfig({ widthMultiplier: multiplier }); }

    setLifetime(seconds) { this.applyConfig({ lifetime: seconds }); }

    /** Speed thresholds: [start, full] in m/s (tip) — rotation ramps are separate. */
    setSpeedThreshold(minSpeed, fullSpeed) {
        this.applyConfig({ minSpeed, fullSpeed: fullSpeed ?? minSpeed * 8 });
    }

    setColors({ core, body, glow } = {}) {
        const patch = {};
        if (core) patch.coreColor = core;
        if (body) patch.bodyColor = body;
        if (glow) patch.glowColor = glow;
        this.applyConfig(patch);
    }

    setNoiseStrength(v) { this.applyConfig({ noiseStrength: v }); }
    setIntensity(v) { this.applyConfig({ intensity: v }); }

    /** Re-resolve blade sockets (e.g. after the GLB (re)loaded). */
    setBladeSockets(rootObj, tipObj) { return this.setBladeNodes(rootObj, tipObj); }

    /** Apply a partial config patch live (validated + pushed to uniforms). */
    applyConfig(patch) {
        // Patches are sticky: explicitly set keys survive later quality
        // switches unless overridden again.
        Object.assign(this.overrides, patch);
        this.config = resolveConfig(this.overrides);
        if (this.sampler) this.sampler.config = this.config;
        if (this.material) this.material.applyConfig(this.config);
    }

}

export { DEFAULT_CONFIG, QUALITY_PRESETS };
