import * as THREE from 'three';
import { patchSurface } from '../../../../engine/rendering/SurfaceDetail.js';
import { RoninStrips } from './RoninStrips.js';
import { SCALE } from './HumanoidDefinition.js';

// Packed, painted UNORM8 masks. Deform the skinned positions in rig space,
// including in the sun's depth pass. The belt, collar and limbs stay pinned.
const declarations = /* glsl */ `
attribute vec4 _drape;
uniform vec4 uCloth; // lateral drag, forward drag, twist, lift
uniform vec3 uWaist;
uniform float uRipple;
`;
const deform = /* glsl */ `
    vec2 drift = uCloth.xy;
    float twist = uCloth.z;
    float lift = uCloth.w;
    float activity = min(1., length(uCloth));
    if (_drape.y > 0.) {
        float hem = _drape.x;
        float back = 1. - smoothstep(-.5, .26, position.z);
        // Decouple the rear pleats from the advancing knee. Preserve the
        // shape of the front overlap as the runner lifts their thigh.
        vec3 rest = position + uWaist - vec3(0., ${(0.95 * SCALE).toFixed(6)}, 0.);
        transformed = mix(transformed, rest, hem * (.09 + .45 * back));
        float wave = sin(3.2 * position.z + 2.1 * position.x + _drape.y * 5.6 - uRipple);
        float flutter = .035 * activity + .045 * abs(drift.y) + .05 * abs(twist);
        vec2 curl = vec2(-position.z, position.x) * (.51 * twist);
        transformed.xz += hem * (curl + (.24 + .32 * back) * drift
                            + vec2(flutter * wave, activity * (-.026 + .04 * wave)));
        transformed.y += hem * (.32 * lift + .15 * abs(twist) + flutter * wave);
        transformed.y = max(.038, transformed.y);
    }
    if (_drape.w > 0.) {
        float tip = _drape.w;
        transformed += tip * tip * vec3(.11 * activity * sin(uRipple - tip * 4.) + .23 * drift.x - .27 * twist,
            .13 * lift + .08 * abs(twist), .065 * activity + .14 * abs(drift.y));
    }
`;

export class RoninCloth {
    constructor(mesh, rig) {
        this.rig = rig;
        this.fabric = new RoninStrips(mesh.geometry, rig);
        this.position = new THREE.Vector3();
        this.flow = new THREE.Vector4(0, 0, 0, 0);
        this.speed = new THREE.Vector4(0, 0, 0, 0);
        this.target = new THREE.Vector4(0, 0, 0, 0);
        this.phase = { value: 0 };
        this.reset();

        // The LUT clips the dark fabric even with bloom in a backlit scene.
        // Restore only the lost range, with room for scattered light.
        const blackPoint = { value: 0 };
        this.eyeClearance = { value: 0 };
        this.unarmed = 0;
        mesh.onBeforeRender = () => {
            const visuals = globalThis.window?.visualManager;
            const grade = globalThis.window?.lutEditor?.params;
            blackPoint.value = 0;
            if (!visuals?.lutPass?.enabled || !(grade?.contrast > 1)) return;
            const cutoff = (grade.contrast - 1) / (2 * grade.contrast * Math.pow(2, grade.exposure));
            const liftedByBloom = visuals.bloomPass?.enabled;
            const lift = mesh.material.normalMap ? (liftedByBloom ? .51 : .9) : (liftedByBloom ? 0 : 1);
            // At arm's length two dark silhouettes overlap. Bring the
            // weave up to the grade's toe while preserving the black dye.
            const detail = lift + (1.12 - lift) * this.unarmed;
            blackPoint.value = Math.min(0.10, cutoff) * visuals.lutPass.uniforms.intensity.value * detail;
        };

        const wind = shader => {
            shader.uniforms.uCloth = { value: this.flow };
            shader.uniforms.uWaist = { value: rig.bones.pelvis.position };
            shader.uniforms.uRipple = this.phase;
            shader.vertexShader = declarations + shader.vertexShader.replace(
                '#include <skinning_vertex>', '#include <skinning_vertex>\n' + deform);
        };
        mesh.customDepthMaterial = new THREE.MeshDepthMaterial({
            depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide
        });
        mesh.customDepthMaterial.onBeforeCompile = wind;
        mesh.material.onBeforeCompile = shader => {
            wind(shader);
            // The hat, silk trim and wool occupy separate parts of the atlas.
            shader.uniforms.uClothBlackPoint = blackPoint;
            // Clip only the wearer's cloth at the lens. Leave other players,
            // the weapon, the depth pass and the world's near plane alone.
            shader.uniforms.uEyeClearance = this.eyeClearance;
            shader.fragmentShader = 'uniform float uEyeClearance;\n' + shader.fragmentShader
                .replace('#include <clipping_planes_fragment>', `
                    #include <clipping_planes_fragment>
                    if (vViewPosition.z < uEyeClearance) discard;`);
            if (mesh.material.normalMap) {
                patchSurface(shader);
            } else {
                shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
                    float roughnessFactor = vMapUv.y < .33 ? .71 : vMapUv.y > .74 && vMapUv.x < .62 ? .68 : .90;`);
            }
            shader.fragmentShader = 'uniform float uClothBlackPoint;\n' + shader.fragmentShader
                .replace('#include <opaque_fragment>', `
                    float clothRim = 1. - abs(dot(normal, normalize(vViewPosition)));
                    // A small sky reflection keeps the dark folds readable
                    // in backlight, including the low tier with bloom off.
                    float clothSky = .58 + .42 * normal.y;
                    #ifdef USE_NORMALMAP
                        clothSky *= agySurface.a;
                    #endif
                    outgoingLight += clothSky * (diffuseColor.rgb * .85 + vec3(.011, .019, .035))
                        + vec3(.043, .065, .09) * clothRim * clothRim * clothRim;
                    outgoingLight += uClothBlackPoint * max(vec3(0.), 1. - 2. * outgoingLight);
                    #include <opaque_fragment>`);
        };
    }

    reset() {
        this.fabric.reset();
        this.flow.set(0, 0, 0, 0);
        this.speed.set(0, 0, 0, 0);
        this.previousYaw = null;
    }

    update(dt, physics, reduced = false, guardWeight = 0) {
        // The back wrist comes closer to the eye in a boxing stance.
        // Relax only the local skin cutoff, keeping the world near plane.
        this.unarmed = guardWeight;
        if (this.eyeClearance.value > 0) this.eyeClearance.value = (0.20 - 0.11 * guardWeight) * SCALE;
        const h = Math.min(dt, .05);
        if (!(h > 0)) return;
        const { root, bones } = this.rig;
        if (this.position.distanceToSquared(root.position) > 36) this.reset();
        this.position.copy(root.position);
        this.fabric.update(h, physics, reduced);

        const heading = root.rotation.y;
        const yaw = heading + bones.pelvis.rotation.y + .65 * bones.spine.rotation.y;
        const delta = yaw - (this.previousYaw ?? yaw);
        this.previousYaw = yaw;
        const turn = Math.atan2(Math.sin(delta), Math.cos(delta)) / h;
        const v = physics.velocity;
        const c = Math.cos(heading), s = Math.sin(heading);
        const speed = Math.hypot(v.x, v.z);
        const drag = 1 / (10 + .82 * speed);
        const lift = speed * drag * .85 - (physics.grounded ? 0 : THREE.MathUtils.clamp(v.y / 28, -.85, .45));
        this.target.set((v.z * s - v.x * c) * drag, -(v.x * s + v.z * c) * drag,
            THREE.MathUtils.clamp(turn * .125, -1, 1), Math.min(1.28, lift));

        // Exact damped oscillator. All channels share the transition matrix,
        // giving a short overshoot on braking and a longer trailing ripple.
        const decay = Math.exp(-8 * h);
        const sin = Math.sin(12 * h) / 12, cos = Math.cos(12 * h);
        const xx = decay * (cos + 8 * sin), xv = decay * sin;
        const vx = -208 * xv, vv = decay * (cos - 8 * sin);
        for (let i = 0; i < 4; i++) {
            const target = this.target.getComponent(i);
            const x = this.flow.getComponent(i) - target;
            const velocity = this.speed.getComponent(i);
            this.flow.setComponent(i, target + xx * x + xv * velocity);
            this.speed.setComponent(i, vx * x + vv * velocity);
        }
        this.phase.value = (this.phase.value + h * (3.2 + 5 * speed * drag + 3 * Math.abs(this.flow.z))) % (2 * Math.PI);
    }
}
