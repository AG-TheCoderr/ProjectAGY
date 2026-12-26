import * as THREE from 'three';

// Detail is optional. Keep the base asset's failure semantics and let both
// decodes finish before startup can release their textures on a cancellation.
export async function withSurface(assetPromise, name) {
    if (!name) return { asset: await assetPromise, detail: null };
    const url = new URL('../../assets/textures/' + name + '.png', import.meta.url);
    const [base, surface] = await Promise.allSettled([
        assetPromise, new THREE.TextureLoader().loadAsync(url.href)
    ]);
    const detail = surface.value ?? null;
    if (base.status === 'rejected') {
        detail?.dispose();
        throw base.reason;
    }
    if (detail) {
        detail.name = name;
        detail.flipY = false;
        detail.colorSpace = THREE.NoColorSpace;
    }
    return { asset: base.value, detail };
}

// scripts/bake-surfaces.cjs stores tangent slopes, roughness and ambient visibility.
// Use Three's normal slot so the UV transform, mip chain and texture lifetime
// stay with the material. Replace the stock XYZ read instead of sampling twice.
export function patchSurface(shader) {
    shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `
            vec4 agySurface = texture2D(normalMap, vNormalMapUv);
            float roughnessFactor = agySurface.b;
            #ifdef AGY_GROUND
                // Darken damp earth, keeping brighter dry grains.
                diffuseColor.rgb *= .61 + .46 * roughnessFactor;
            #endif`)
        .replace('#include <normal_fragment_maps>', `
            vec2 slope = agySurface.rg * 2. - 1.;
            normal = normalize(tbn * vec3(slope * normalScale, 1.));`)
        .replace('#include <aomap_fragment>', `
            reflectedLight.indirectDiffuse *= agySurface.a;
            reflectedLight.indirectSpecular *= mix(1., agySurface.a, .65);`);
}

export function applySoil(material, detail) {
    material.defines = { ...material.defines, AGY_GROUND: 1 };
    material.metalness = 0;
    material.roughness = .82;
    if (!detail) return;
    detail.wrapS = material.map.wrapS;
    detail.wrapT = material.map.wrapT;
    detail.repeat.copy(material.map.repeat);
    material.normalMap = detail;
    material.onBeforeCompile = patchSurface;
}

// Sword.glb shares its material instances with the multiplayer template.
// Preserve the emissive edge and all transforms, including the wrist socket.
export function finishSword(root) {
    root.traverse(({ isMesh, material }) => {
        if (!isMesh || !material?.isMeshStandardMaterial) return;
        switch (material.name) {
            case 'Material.005': // braided grip
                material.color.setRGB(.060, .063, .078);
                material.metalness = .08;
                material.roughness = .84;
                break;
            case 'Material.004': // browned guard
                material.color.setRGB(.24, .174, .119);
                material.metalness = .58;
                material.roughness = .30;
                break;
            case 'Material': // polished steel
                material.color.setRGB(.135, .196, .385);
                material.metalness = .78;
                material.roughness = .26;
                break;
        }
    });
}
