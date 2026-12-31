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
    // A cut runs from center - span to center + span. Feet and impacts use zero span.
    const span = new T.InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(T.DynamicDrawUsage);
    g.setAttribute('span', span);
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
        attribute vec2 span;
        uniform float clock;
        uniform vec4 wakeFrame;
        varying vec2 offset, travel, axis;
        varying float reach;
        varying float age, energy, front, width, life;
        void main(){
            age = clock - stamp.z;
            energy = stamp.w;
            life = force.w;
            width = force.z;
            travel = force.xy;
            reach = length(span);
            axis = span / max(.001,reach);
            front = .24 + age * (4.5 + 2.4 * energy);
            offset = position.xy * (abs(span) + front + 1.1 * width);
            vec2 center = stamp.xy + travel * age * .41;
            gl_Position = vec4((center + offset - wakeFrame.xy) * wakeFrame.zw * 2., 0., 1.);
        }`,
            fragmentShader: `
        varying vec2 offset, travel, axis;
        varying float reach;
        varying float age, energy, front, width, life;
        void main(){
            vec2 radial = offset - axis * clamp(dot(offset,axis),-reach,reach);
            float d = length(radial);
            vec2 n = radial / max(.001,d);
            float q = (d-front)/width;
            float tail = smoothstep(-1.85,-.35,q) * (1. - smoothstep(0.,.64,q));
            float f = energy * pow(max(0.,1.-age/life),1.48);
            float profile = 1. + clamp(dot(n,travel) * .17,-.68,.54);
            float slope = sin(6.4*q+.6) * tail * f * profile;
            float crest = max(0.,1.-abs(q+.07)*3.4);
            float froth = max(0.,1.-d/width)*max(0.,1.-age*3.);
            float spray = (crest*.46 + froth*.19)*f*profile;
            vec2 s = n * clamp(slope * .52,-.72,.72);
            // Common-mode RGB depresses the bed of a fresh trough without
            // changing R-B or G-B. The displaced lip is carried in alpha.
            float base = max(0.,-min(s.x,s.y)) + .55*froth*min(energy,1.);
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
        span.copyAt(i, span, count);
    }
    return {
        quality(level) {
            const size = level === 0 ? 384 : level === 1 ? 640 : 896;
            limit = level === 0 ? 12 : capacity;
            if (count > limit) count = limit;
            atlas.setSize(size, size);
        },
        drop(x, z, strength, dx = 0, dz = 0, sx = 0, sz = 0) {
            if (!Number.isFinite(x + z + strength + dx + dz + sx + sz) || strength <= 0) return;
            const power = Math.min(2.2, strength);
            const cut = !!(sx || sz);
            if (count === limit) {
                // Short wakes should never erase a fresh heavy landing.
                let weakest = 0, min = Infinity;
                for (let i = 0; i < count; i++) {
                    const left = 1 - (U.clock.value - stamps.getZ(i)) / motion.getW(i);
                    const weight = stamps.getW(i) * left;
                    if (weight < min) { min = weight; weakest = i; }
                }
                if (min > power) return;
                remove(weakest);
            }
            stamps.setXYZW(count, x, z, U.clock.value, power);
            motion.setXYZW(count, dx, dz, cut ? .9 : .82 + .44 * power, cut ? .59 : .71 + .33 * power);
            span.setXY(count, sx, sz);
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
            stamps.needsUpdate = motion.needsUpdate = span.needsUpdate = true;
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
