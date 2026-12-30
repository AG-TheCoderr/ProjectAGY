import * as THREE from 'three';

// One draw. +Y follows the haft, +X the hook. Keep the rear cap short
// enough to clear the ribs as both gloves slide down the binding.
export const BUTT = -1.66;
export function bladePoint(out, t) {
    out.x = 2.48 * t;
    out.y = 2.94 + .60 * t - 2.0 * t * t;
    out.z = 0;
    return out;
}

export function createScythe() {
    const vertices = [], colors = [];
    const lacquer = 0x262731, steel = 0x50616a, brass = 0xd69a4a;
    const silk = 0x66231e, edge = 0xeffafa, iron = 0x303941;
    const color = new THREE.Color();
    function tri(a, b, c, tint) {
        vertices.push(...a, ...b, ...c);
        color.setHex(tint);
        for (let i = 0; i < 3; ++i) colors.push(color.r, color.g, color.b);
    }
    function quad(a, b, c, d, tint) {
        tri(a, b, c, tint);
        tri(a, c, d, tint);
    }
    function band(y, end, r, top, tint, slant = 0) {
        const ring = (i, h, radius) => {
            const a = i * Math.PI / 5;
            return [Math.sin(a) * radius, h + slant * Math.sin(a), Math.cos(a) * radius];
        };
        for (let i = 0; i < 10; i++) {
            quad(ring(i, y, r), ring(i + 1, y, r), ring(i + 1, end, top), ring(i, end, top), tint);
        }
    }
    band(BUTT + .17, 2.88, .064, .078, lacquer);
    band(BUTT, BUTT + .18, .004, .114, steel);
    band(BUTT + .18, BUTT + .29, .114, .065, brass);
    band(1.98, 2.69, .08, .133, iron);
    for (const y of [-1.34, -1.28, 1.83, 1.94, 2.34, 2.60]) {
        const r = y > 2 ? .14 : .087;
        band(y, y + .038, r, r, brass);
    }
    // Two wrapped grips. The highlights follow the alternating binding.
    band(-1.12, .99, .081, .081, silk);
    for (let i = 0; i < 16; i++) {
        const h = -1.06 + i * .128;
        band(h, h + .060, .086, .086, i % 2 ? lacquer : iron, i % 2 ? -.042 : .042);
    }
    for (const y of [-1.14, -.1, .0, .98]) band(y, y + .048, .091, .091, brass);
    band(2.57, 2.78, .10, .185, brass);
    band(2.78, 3.02, .185, .155, iron);
    band(3.02, 3.23, .155, .002, brass);

    // Raised spine, narrow brass inlay and two bevels catching the sky.
    const curve = {};
    function row(i, face) {
        const t = i / 20, w = Math.pow(1 - t, .72);
        const { x, y } = bladePoint(curve, t);
        const point = (drop, depth) => [x - drop * .27 * w, y - drop * w, face * depth * w];
        return [point(0, .018), point(.055, .06), point(.14, .065), point(.164, .065),
            point(.32, .056), point(.40, .035), point(.48, 0)];
    }
    const shades = [steel, iron, brass, iron, 0x9baeb4, edge];
    for (let i = 0; i < 20; i++) {
        for (const face of [1, -1]) {
            const a = row(i, face), b = row(i + 1, face);
            for (let j = 0; j < shades.length; ++j) {
                quad(a[j], a[j + 1], b[j + 1], b[j], shades[j]);
            }
            if (face > 0) quad(a[0], b[0], row(i + 1, -1)[0], row(i, -1)[0], steel);
        }
    }
    // Hammer poll opposite the edge, with a flared cap and inset pin.
    for (const face of [1, -1]) {
        const z = face * .11;
        quad([0, 2.96, z], [-.51, 3.02, z], [-.51, 2.62, z], [0, 2.7, z], iron);
        quad([-.46, 3.01, z], [-.54, 3.03, z], [-.54, 2.61, z], [-.46, 2.63, z], brass);
        const h = face === 1 ? 3.02 : 2.62;
        const y = face === 1 ? 2.96 : 2.70;
        quad([-.54, h, -.11], [-.54, h, .11], [0, y, .11], [0, y, -.11], steel);
        const a = face * .186;
        quad([0, 2.999, a], [-.142, 2.83, a], [0, 2.67, a], [.142, 2.83, a], silk);
        quad([0, 2.935, a * 1.01], [-.092, 2.83, a * 1.01], [0, 2.735, a * 1.01], [.092, 2.83, a * 1.01], brass);
    }
    quad([-.54, 2.61, -.11], [-.54, 2.61, .11], [-.54, 3.03, .11], [-.54, 3.03, -.11], steel);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        vertexColors: true, side: THREE.DoubleSide, roughness: .39, metalness: .53
    }));
    mesh.name = 'Scythe';
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.visible = false;
    return mesh;
}
