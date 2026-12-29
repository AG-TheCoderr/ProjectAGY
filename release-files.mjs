// Shared by the production file server and the public release staging step.
// Paths are relative to Content, with forward slashes on all platforms.
export function isGameAsset(name) {
    if (!name || /[\\:\0]|(?:^|\/)(?:\.|\/|$|tests\/|node_modules\/)/i.test(name)) return false;
    return name === 'index.html' || name === 'main.js' || name === 'assets/fonts/Cinzel-OFL.txt' ||
        /^(?:engine|gameplay|network|ui)\/.+\.js$/.test(name) ||
        /^gameplay\/.+\.glsl$/.test(name) ||
        /^gameplay\/player\/abilities\/macros\/[\w-]+\.json$/.test(name) ||
        /^ui\/.+\.(?:css|svg)$/.test(name) ||
        /^assets\/.+\.(?:cube|glb|jpg|png|wav|webp|woff2)$/.test(name) ||
        /^vendor\/(?:three|three-mesh-bvh)\/(?:.+\.js|LICENSE)$/.test(name) ||
        name === 'vendor/rapier.es.js' || name === 'vendor/rapier_wasm3d_bg.wasm';
}
