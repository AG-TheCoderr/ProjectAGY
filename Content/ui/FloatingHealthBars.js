import * as THREE from 'three';

export class FloatingHealthBars {
    constructor(uiContainer) {
        this.container = uiContainer;
        this.bars = new Map(); // map entity -> { wrapper, fill }
        this._tempVec = new THREE.Vector3();
        this._liveSet = new Set(); // Reusable Set to prevent per-frame GC allocations
        this._staleEntities = [];  // Reusable array for zero-GC Map cleanup
        this._collectStale = (bar, entity) => {
            if (entity.isDead || !this._liveSet.has(entity)) {
                bar.wrapper.remove();
                this._staleEntities.push(entity);
            }
        };
        // Cache viewport dimensions via resize listener so 60 FPS updates never trigger synchronous layout reads
        this._viewportW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
        this._viewportH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 720;
        this._onResize = () => {
            this._viewportW = window.innerWidth || this._viewportW;
            this._viewportH = window.innerHeight || this._viewportH;
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', this._onResize, { passive: true });
        }
    }

    update(camera, entities) {
        if (!entities) return;
        const entLen = entities.length;
        if (entLen === 0 && this.bars.size === 0) return;

        const width = this._viewportW;
        const height = this._viewportH;

        // Populate reusable Set for O(1) membership check (zero heap allocations)
        const liveSet = this._liveSet;
        liveSet.clear();
        for (let i = 0; i < entLen; i++) {
            liveSet.add(entities[i]);
        }

        // Cleanup dead or missing entities (zero-GC: avoids MapIterator + [k, v] tuple allocation)
        if (this.bars.size > 0) {
            this._staleEntities.length = 0;
            this.bars.forEach(this._collectStale);
            for (let i = 0; i < this._staleEntities.length; i++) {
                this.bars.delete(this._staleEntities[i]);
            }
        }

        // Update active entities (indexed loop: zero ArrayIterator allocation)
        for (let i = 0; i < entLen; i++) {
            const entity = entities[i];
            // Ignore dead, non-mob entities, invalid maxHealth, or not-yet-ready meshes
            if (!entity || entity.isDead) continue;
            if (entity.health === undefined || !(entity.maxHealth > 0)) continue;
            if (!entity.mesh) continue;

            let bar = this.bars.get(entity);
            if (!bar) {
                bar = this._createBarElement(entity.displayName);
                this.container.appendChild(bar.wrapper);
                this.bars.set(entity, bar);
            }

            if (entity.displayName && bar.nameLabel && bar._lastName !== entity.displayName) {
                bar._lastName = entity.displayName;
                bar.nameLabel.textContent = entity.displayName;
            }

            // Only show health bar if they have taken damage (unless alwaysShowHealthBar is set for PvP opponents)
            if (!entity.alwaysShowHealthBar && entity.health >= entity.maxHealth) {
                if (bar._visible) {
                    bar._visible = false;
                    bar.wrapper.style.opacity = '0';
                    bar.wrapper.style.visibility = 'hidden';
                }
                continue;
            }

            // Project 3D to 2D
            entity.mesh.getWorldPosition(this._tempVec);
            
            // Distance calculation for culling and scaling
            const distance = camera.position.distanceTo(this._tempVec);
            const maxCullDist = entity.alwaysShowHealthBar ? 75 : 40;
            if (distance > maxCullDist) { // Fade/cull out completely if far away
                if (bar._visible) {
                    bar._visible = false;
                    bar.wrapper.style.opacity = '0';
                    bar.wrapper.style.visibility = 'hidden';
                }
                continue;
            }

            this._tempVec.y += 3.5; // vertical offset above head
            this._tempVec.project(camera);

            // Behind camera — hide and skip
            if (this._tempVec.z > 1.0) {
                if (bar._visible) {
                    bar._visible = false;
                    bar.wrapper.style.opacity = '0';
                    bar.wrapper.style.visibility = 'hidden';
                }
                continue;
            }

            const x = (this._tempVec.x * 0.5 + 0.5) * width;
            const y = (-(this._tempVec.y * 0.5) + 0.5) * height;
            
            // Dynamic scale: 100% scale at 12 meters, shrinking down to 25% at far distances
            let scale = 12 / distance;
            scale = Math.max(0.25, Math.min(1.0, scale));

            if (!bar._visible) {
                bar._visible = true;
                bar.wrapper.style.opacity = '1';
                bar.wrapper.style.visibility = 'visible';
            }
            // Translate to pixel, center, then scale (order matters)
            const rx = Math.round(x);
            const ry = Math.round(y);
            const rScale = Math.round(scale * 100) * 0.01;
            if (bar._lastX === undefined || Math.abs(bar._lastX - rx) >= 1 || Math.abs(bar._lastY - ry) >= 1 || Math.abs((bar._lastScale || 0) - rScale) > 0.01) {
                bar._lastX = rx;
                bar._lastY = ry;
                bar._lastScale = rScale;
                bar.wrapper.style.transform = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -50%) scale(${rScale})`;
            }

            const scaleX = Math.round(Math.max(0, Math.min(1.0, entity.health / Math.max(1e-4, entity.maxHealth))) * 1000) * 0.001;
            if (bar._lastScaleX !== scaleX) {
                bar._lastScaleX = scaleX;
                bar.fill.style.transform = `scaleX(${scaleX})`;
            }
        }
    }

    _createBarElement(displayName = null) {
        const wrapper = document.createElement('div');
        wrapper.style.cssText = `
            position: absolute;
            width: 86px;
            height: 8px;
            background: rgba(0, 0, 0, 0.75);
            border: 2px solid #222;
            border-radius: 4px;
            top: 0; left: 0;
            transform-origin: center center;
            will-change: transform, opacity;
            backface-visibility: hidden;
            -webkit-backface-visibility: hidden;
            pointer-events: none;
            opacity: 0;
            visibility: hidden;
        `;

        let nameLabel = null;
        if (displayName) {
            nameLabel = document.createElement('div');
            nameLabel.textContent = displayName;
            nameLabel.style.cssText = `
                position: absolute;
                bottom: 12px;
                left: 50%;
                transform: translateX(-50%);
                font-family: 'Share Tech Mono', monospace;
                font-size: 10px;
                font-weight: 800;
                letter-spacing: 0.16em;
                color: #ffd23f;
                text-shadow: 0 1px 4px rgba(0,0,0,0.95);
                white-space: nowrap;
            `;
            wrapper.appendChild(nameLabel);
        }

        const fill = document.createElement('div');
        fill.style.cssText = `
            width: 100%;
            height: 100%;
            background: #ff3333;
            border-radius: 2px;
            transform-origin: left center;
            transform: scaleX(1);
            will-change: transform;
        `;

        wrapper.appendChild(fill);
        return { wrapper, fill, nameLabel, _lastName: displayName, _lastScaleX: 1, _visible: false, _lastX: null, _lastY: null, _lastScale: null };
    }

    dispose() {
        if (typeof window !== 'undefined' && this._onResize && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', this._onResize);
            this._onResize = null;
        }
        for (const bar of this.bars.values()) {
            bar.wrapper.remove();
        }
        this.bars.clear();
    }
}
