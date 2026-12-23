/**
 * ParticlePass.js — Content/visual/ParticlePass.js
 * ---------------------------------------------------------------------------
 * Zero-allocation Three.js EffectComposer pass for WebGL2 particles.
 *
 * Runs immediately after RenderPass to:
 *   1. Draw particle quads directly onto the 3D scene buffer before bloom & LUT.
 *   2. Leverage hardware depth testing against terrain and scene geometry.
 *   3. Feed emissive sparks & flashes into UnrealBloomPass for cinematic glow.
 *   4. Zero allocations per frame (reusable matrix and camera adapter).
 */

import * as THREE from 'three';
import { Pass } from 'three/addons/postprocessing/Pass.js';

export class ParticlePass extends Pass {
    constructor(particleIntegration = null, camera = null) {
        super();
        this.particleIntegration = particleIntegration;
        this.camera = camera;
        this.needsSwap = false; // Draw directly into active scene readBuffer
        this.enabled = true;

        // Zero-allocation camera adapter contract
        this._viewProjMatrix = new THREE.Matrix4();
        this._tmpCol = new THREE.Vector3();

        this._camAdapter = {
            viewProjection: this._viewProjMatrix.elements,
            frustum: new THREE.Frustum(),
            position: { x: 0, y: 0, z: 0 },
            right: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 1, z: 0 },
            forward: { x: 0, y: 0, z: -1 },
            near: 0.1,
            far: 1000,
        };
    }

    setCamera(camera) {
        this.camera = camera;
    }

    setIntegration(integration) {
        this.particleIntegration = integration;
    }

    render(renderer, writeBuffer, readBuffer /*, deltaTime, maskActive */) {
        const integration = this.particleIntegration || window.particleIntegration;
        if (!this.enabled || !integration || integration.disposed) return;
        // Zero-cost early out: if no live particles are in flight, skip framebuffer bind and WebGL state toggles
        if (integration.system && integration.system.pool && integration.system.pool.liveCount === 0) return;

        const cam = this.camera;
        if (!cam) return;

        // Target the active readBuffer that already holds the rendered 3D scene + depth
        renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);

        // Update camera adapter contract with zero per-frame heap allocations (direct reuse of camera's inverse)
        this._viewProjMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

        this._camAdapter.frustum.setFromProjectionMatrix(this._viewProjMatrix);
        this._camAdapter.position.x = cam.position.x;
        this._camAdapter.position.y = cam.position.y;
        this._camAdapter.position.z = cam.position.z;

        this._tmpCol.setFromMatrixColumn(cam.matrixWorld, 0);
        this._camAdapter.right.x = this._tmpCol.x;
        this._camAdapter.right.y = this._tmpCol.y;
        this._camAdapter.right.z = this._tmpCol.z;

        this._tmpCol.setFromMatrixColumn(cam.matrixWorld, 1);
        this._camAdapter.up.x = this._tmpCol.x;
        this._camAdapter.up.y = this._tmpCol.y;
        this._camAdapter.up.z = this._tmpCol.z;

        this._tmpCol.setFromMatrixColumn(cam.matrixWorld, 2).negate();
        this._camAdapter.forward.x = this._tmpCol.x;
        this._camAdapter.forward.y = this._tmpCol.y;
        this._camAdapter.forward.z = this._tmpCol.z;

        this._camAdapter.near = cam.near || 0.1;
        this._camAdapter.far = cam.far || 1000;

        // Render particles through the WebGL2 adapter (with restoreState: false to avoid 17 synchronous gl.getParameter stalls/frame)
        integration.render(this._camAdapter);

        // Zero-IPC WebGL state sync: WebGLParticleRenderer unbinds VAO/VBO/IBO and restores depthMask(true) in endFrame().
        // Reset Three.js's pure-JS state shadow cache so subsequent EffectComposer passes cleanly re-sync only the states they touch,
        // without issuing a single synchronous gl.getParameter() GPU pipeline stall.
        if (renderer.state) {
            if (typeof renderer.state.unbindVertexArray === 'function') {
                renderer.state.unbindVertexArray();
            }
            if (typeof renderer.state.reset === 'function') {
                renderer.state.reset();
            } else if (renderer.state.buffers && renderer.state.buffers.depth) {
                renderer.state.buffers.depth.setMask(true);
            }
        }
    }

    dispose() {
        this.particleIntegration = null;
        this.camera = null;
    }
}
