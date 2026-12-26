// One vertex calculation for terrain and foliage. Use the same world position
// as wind so culling, LOD swaps and camera motion cannot move the patches.
const grass = /* glsl */ `
    vec2 field = abs(fract(vec2(dot(land.xz, vec2(.021, .035)),
                                dot(land.xz, vec2(-.076, .029)))) * 2. - 1.);
    vMeadow.x = smoothstep(.18, .85, dot(field, vec2(.63, .37)));
`;

// Flower heads and stems share one draw. The authored petals face upwards
// in the clump's local frame, independent of the hill or the camera.
const flower = /* glsl */ `
    vMeadow.x = smoothstep(.28, .72, normal.y);
`;

export function patchMeadow(shader, species, time, mobile = false) {
    const isGrass = species === 'Grass';
    const isFlower = species === 'Flower';
    const world = isGrass || isFlower ? 'instWorldPos.xyz' : '(modelMatrix * vec4(transformed, 1.)).xyz';
    // On mobile use a single height gradient. Neither path adds a noise
    // sampler, another animation clock or any extra scene submissions.
    const valley = mobile ? `
        float depthWeight = clamp(.65 - .036 * land.y, .28, 1.);
    ` : `
        float depthWeight = 1. - .72 * smoothstep(-12., 14., land.y + 8. * bank);
    `;
    shader.uniforms.uMistTime = time;
    shader.vertexShader = 'uniform float uMistTime;\nvarying vec2 vMeadow;\n' + shader.vertexShader
        .replace('#include <fog_vertex>', `
            #include <fog_vertex>
            vec3 land = ${world};
            vMeadow = vec2(0.);
            ${isGrass ? grass : isFlower ? flower : ''}
            #ifdef USE_FOG
                // A slowly moving bank collects in the hollows. Keep the
                // foreground clear, then fade back to the scene's horizon.
                float bank = abs(fract(dot(land.xz, vec2(.014, -.021)) + uMistTime * .009) * 2. - 1.);
                ${valley}
                vMeadow.y = smoothstep(14., 56., vFogDepth) * depthWeight * (.22 + .18 * bank);
            #endif`);

    shader.fragmentShader = 'varying vec2 vMeadow;\n' + shader.fragmentShader
        .replace('#include <fog_fragment>', `
            #include <fog_fragment>
            #ifdef USE_FOG
                float haze = vMeadow.y * min(1., 6. * fogFactor) * (1. - fogFactor);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * vec3(.72, .86, 1.) + vec3(0., .16, .35), haze);
            #endif`);

    if (mobile && (isGrass || isFlower)) {
        // Sky.png has very similar upper and lower hemisphere averages.
        // Approximate both with the linear average and 4% dielectric reflection.
        // The sun and shadow visibility still shade each blade normally.
        shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_maps>', `
            #if defined(USE_ENVMAP) && defined(RE_IndirectDiffuse)
                vec3 meadowSky = vec3(.77, .50, .25);
                irradiance += PI * meadowSky;
                reflectedLight.indirectSpecular += .04 * meadowSky;
            #endif`);
    }

    if (isGrass) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
            #include <color_fragment>
            diffuseColor.rgb = mix(uGrassRootColor, uGrassTipColor, vHeightFactor);
            diffuseColor.rgb *= mix(vec3(.45, .71, 1.18), vec3(1.14, 1.06, .84), vMeadow.x);`);
    } else if (isFlower) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
            #include <color_fragment>
            diffuseColor.rgb *= mix(vec3(.085, .11, .017), vec3(.84, .77, .56), vMeadow.x);
            totalEmissiveRadiance *= .32 * vMeadow.x;`);
    }
}
