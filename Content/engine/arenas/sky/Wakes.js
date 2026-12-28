import * as T from 'three';

// A wake occupies only its own expanding quad in this world-space atlas.
// Additive RGB stores signed slope as (R-B, G-B). Alpha carries aerated water.
// This also works on devices without floating point render targets.
export function createWakes(U) {
    const capacity = 24;
    const atlas = new T.WebGLRenderTarget(4, 4, { depthBuffer: false, stencilBuffer: false });
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    const scene = new T.Scene();
    const plane = new T.PlaneGeometry(2, 2);
    const g = new T.InstancedBufferGeometry();
    g.index = plane.index;
    g.setAttribute('position', plane.attributes.position);
    const stamps = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(
        T.DynamicDrawUsage
    );
    const motion = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(
        T.DynamicDrawUsage
    );
    g.setAttribute('stamp', stamps);
    g.setAttribute('force', motion);
    // Move the existing atlas with live splashes instead of tripling its
    // pixel budget. xy is the centre, zw is inverse world coverage.
    const frame = new T.Vector4(0, 0, 1 / 160, 1 / 160);
    U.wakeFrame = { value: frame };
    const mesh = new T.Mesh(
        g,
        new T.ShaderMaterial({
            uniforms: { clock: U.clock, wakeFrame: U.wakeFrame },
            transparent: true,
            depthTest: false,
            depthWrite: false,
            blending: T.CustomBlending,
            blendSrc: T.OneFactor,
            blendDst: T.OneFactor,
            vertexShader: `
        attribute vec4 stamp, force;
        uniform float clock;
        uniform vec4 wakeFrame;
        varying vec2 offset, travel;
        varying float age, energy, front, width, life;
        void main(){
            age = clock - stamp.z;
            energy = stamp.w;
            life = force.w;
            width = force.z;
            travel = force.xy;
            front = .28 + age * (4.5 + 2.4 * energy);
            offset = position.xy * (front + 2.0 * width);
            vec2 center = stamp.xy + travel * age * .41;
            gl_Position = vec4((center + offset - wakeFrame.xy) * wakeFrame.zw * 2., 0., 1.);
        }`,
            fragmentShader: `
        varying vec2 offset, travel;
        varying float age, energy, front, width, life;
        void main(){
            float d = length(offset);
            vec2 n = offset / max(.001,d);
            float q = (d-front)/width;
            float tail = smoothstep(-1.85,-.35,q) * (1. - smoothstep(0.,.64,q));
            float f = energy * pow(max(0.,1.-age/life),1.48);
            float profile = 1. + clamp(dot(n,travel) * .17,-.55,.55);
            float slope = sin(6.4*q+.6) * tail * f * profile;
            float spray = (max(0.,1.-abs(q+.12)*3.5)*.44 + max(0.,1.-d)*max(0.,1.-age*3.))*f;
            vec2 s = n * slope * .45;
            float base = max(0.,-min(s.x,s.y));
            gl_FragColor = vec4(s+base,base,spray);
        }`
        })
    );
    mesh.frustumCulled = false;
    scene.add(mesh);
    const clear = new T.Color();
    let count = 0,
        limit = capacity;
    U.wakeMap = { value: atlas.texture };
    U.rippling = { value: false };
    function remove(i) {
        count--;
        if (i === count) return;
        stamps.copyAt(i, stamps, count);
        motion.copyAt(i, motion, count);
    }
    return {
        quality(level) {
            const size = level === 0 ? 384 : level === 1 ? 640 : 896;
            limit = level === 0 ? 12 : capacity;
            if (count > limit) count = limit;
            atlas.setSize(size, size);
        },
        drop(x, z, strength, dx = 0, dz = 0) {
            if (count === limit) {
                let oldest = 0;
                for (let i = 1; i < count; i++) if (stamps.getZ(i) < stamps.getZ(oldest)) oldest = i;
                remove(oldest);
            }
            const power = Math.min(2.2, strength);
            stamps.setXYZW(count, x, z, U.clock.value, power);
            motion.setXYZW(count, dx, dz, 0.82 + 0.44 * power, 0.71 + 0.33 * power);
            count++;
        },
        prepare(renderer) {
            for (let i = count - 1; i >= 0; i--) {
                if (U.clock.value - stamps.getZ(i) >= motion.getW(i)) remove(i);
            }
            U.rippling.value = count > 0;
            if (!count) return;
            let left = Infinity, right = -Infinity, near = Infinity, far = -Infinity;
            for (let i = 0; i < count; i++) {
                const x = stamps.getX(i), z = stamps.getY(i);
                left = Math.min(left, x);
                right = Math.max(right, x);
                near = Math.min(near, z);
                far = Math.max(far, z);
            }
            // Leave 24 units on either side for the largest travelling ring.
            // Snap to texels to keep the waves still as the bounds change.
            const w = Math.max(160, right - left + 48);
            const h = Math.max(160, far - near + 48);
            const sx = w / atlas.width, sz = h / atlas.height;
            frame.set(Math.round((left + right) / (2 * sx)) * sx,
                Math.round((near + far) / (2 * sz)) * sz, 1 / w, 1 / h);
            g.instanceCount = count;
            stamps.needsUpdate = motion.needsUpdate = true;
            const previous = renderer.getRenderTarget();
            const alpha = renderer.getClearAlpha();
            renderer.getClearColor(clear);
            const auto = renderer.autoClear;
            try {
                renderer.setRenderTarget(atlas);
                renderer.autoClear = false;
                renderer.setClearColor(0, 0);
                renderer.clear(true, false, false);
                renderer.render(scene, camera);
            } finally {
                renderer.setRenderTarget(previous);
                renderer.setClearColor(clear, alpha);
                renderer.autoClear = auto;
            }
        },
        reset() {
            count = 0;
            U.rippling.value = false;
        },
        dispose() {
            atlas.dispose();
            g.dispose();
            mesh.material.dispose();
        }
    };
}
