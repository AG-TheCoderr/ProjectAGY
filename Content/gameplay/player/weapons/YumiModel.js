import * as THREE from 'three';

// One indexed mesh per prop. The two bow shapes share topology, so string,
// bindings and limbs flex together in the vertex shader with one uniform.
const ink = 0x211d22,
    lacquer = 0x3c2724,
    gold = 0xe1ad59,
    cord = 0x8e2821,
    horn = 0x14151a;
const nockHeight = 0.235;
export const ARROW_LENGTH = 2.43;
export const brace = (power) => 0.48 + 1.52 * power;

class Sections {
    constructor() {
        this.xyz = [];
        this.colors = [];
        this.indices = [];
    }

    // Tapered elliptical section. Local X is the width across each limb.
    tube(x, y, z, x2, y2, z2, r, end, tint, sides = 8, depth = 1) {
        const base = this.xyz.length / 3;
        const len = Math.hypot(y2 - y, z2 - z) || 1;
        const sy = (z2 - z) / len,
            sz = (y - y2) / len;
        const col = new THREE.Color(tint);
        for (let j = 0; j < 2; j++) {
            for (let i = 0; i < sides; i++) {
                const a = ((i + 0.5) * Math.PI * 2) / sides;
                const w = j ? end : r;
                const t = Math.sin(a) * w * depth;
                this.xyz.push((j ? x2 : x) + w * Math.cos(a), (j ? y2 : y) + sy * t, (j ? z2 : z) + sz * t);
                this.colors.push(col.r, col.g, col.b);
                if (j) {
                    const lo = base + i,
                        hi = base + ((i + 1) % sides);
                    this.indices.push(lo, hi, hi + sides, lo, hi + sides, lo + sides);
                    if (i > 0 && i < sides - 1) this.indices.push(base, hi, lo, base + sides, lo + sides, hi + sides);
                }
            }
        }
    }

    mesh(name, bent = null) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(this.xyz, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
        geo.setIndex(this.indices);
        geo.computeVertexNormals();
        if (bent) geo.morphAttributes.position = [new THREE.Float32BufferAttribute(bent.xyz, 3)];
        const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.22 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = name;
        mesh.castShadow = true;
        return mesh;
    }
}

function bowShape(draw) {
    const b = new Sections();
    const nock = brace(draw);
    for (const sign of [-1, 1]) {
        const length = sign > 0 ? 3.36 : 2.44;
        let y = 0.18 * sign,
            z = 0,
            r = 0.071;
        for (let i = 1; i <= 32; i++) {
            const t = i / 32;
            const ny = sign * (0.18 + (length - 0.18) * t - draw * 0.22 * t * t);
            const nz =
                0.48 * t * t -
                0.21 * Math.sin(2 * Math.PI * t) +
                0.89 * draw * t * t +
                0.115 * Math.sin(3 * Math.PI * t);
            const nr = 0.067 - t * 0.038 + 0.012 * Math.sin(t * Math.PI);
            const trim = i === 2 || i === 5 || i === 25 || i === 29 || i === 32;
            const tint = trim ? gold : i < 5 || (i > 25 && i < 29) ? cord : i >= 30 ? horn : lacquer;
            const band = trim ? 0.008 : 0;
            b.tube(0, y, z, 0, ny, nz, r + band, nr + band, tint, 8, 1.4);
            if (!trim && i > 5 && i < 25) {
                // Fine brass inlay bordered by black bamboo laminations.
                b.tube(0, y, z - r * 1.19, 0, ny, nz - nr * 1.19, r * 0.88, nr * 0.88, ink, 6, 0.39);
                b.tube(0, y, z + r * 1.34, 0, ny, nz + nr * 1.34, 0.009, 0.009, gold, 4);
            }
            y = ny;
            z = nz;
            r = nr;
        }
        b.tube(0, y, z, 0, nockHeight, nock, 0.008, 0.009, 0xe2cfab, 5);
        b.tube(
            0,
            nockHeight,
            nock,
            0,
            nockHeight + (y - nockHeight) * 0.065,
            nock + (z - nock) * 0.065,
            0.015,
            0.012,
            cord,
            6
        );
    }
    for (let i = 0; i < 14; i++) {
        const y = i * 0.031 - 0.23;
        b.tube(0, y, 0, 0, y + 0.032, 0, 0.081, 0.075, i === 0 || i === 13 ? gold : ink);
    }
    return b;
}

export function createYumi() {
    return bowShape(0).mesh('Yumi • black bamboo', bowShape(1));
}

function fletch(b, x, y, z) {
    b.tube(x, y, z, x, y, z - 0.085, 0.024, 0.026, gold);
    b.tube(x, y, z - 0.086, x, y, z - 0.37, 0.068, 0.036, horn, 4, 0.33);
    b.tube(x, y, z - 0.086, x, y, z - 0.37, 0.02, 0.015, 0xd1b893, 4, 4);
    b.tube(x, y, z - 0.37, x, y, z - 0.41, 0.024, 0.024, cord);
}

export function createArrow() {
    const b = new Sections();
    b.tube(0, 0, ARROW_LENGTH, 0, 0, 0.18, 0.023, 0.019, 0x98603a);
    b.tube(0, 0, 0.255, 0, 0, 0.17, 0.028, 0.026, gold);
    b.tube(0, 0, 0.2, 0, 0, 0.15, 0.026, 0.087, 0xa39489, 4, 0.42);
    b.tube(0, 0, 0.15, 0, 0, 0, 0.087, 0.001, 0xebe5d8, 4, 0.42);
    fletch(b, 0, 0, ARROW_LENGTH);
    return b.mesh('Willow arrow');
}

export function createQuiver() {
    const b = new Sections();
    b.tube(0, -1, 0, 0, 0.68, 0, 0.125, 0.201, ink, 12);
    for (const y of [-1, -0.91, 0.32, 0.54, 0.66]) {
        const r = 0.139 + 0.046 * (y + 1);
        b.tube(0, y, 0, 0, y + 0.035, 0, r, r, gold, 12);
    }
    b.tube(0, 0.35, 0, 0, 0.54, 0, 0.205, 0.21, cord, 12);
    b.tube(0, 0.695, 0, 0, 0.704, 0, 0.187, 0.187, horn, 12);
    for (let i = 0; i < 7; i++) {
        const y = -0.62 + i * 0.14;
        const r = 0.142 + i * 0.0069;
        b.tube(0, y, 0, 0, y + 0.026, 0, r + 0.008, r + 0.005, lacquer, 12);
    }
    for (let i = 0; i < 5; i++) {
        const x = (i - 2) * 0.066,
            z = i % 2 ? -0.075 : 0.065;
        const y = 1.2 + 0.12 * Math.sin(i * 2.2);
        b.tube(x, 0.66, z, x * 1.5, y + 0.08, z, 0.02, 0.02, lacquer, 6);
        b.tube(x * 1.5, y, z, x * 1.7, y + 0.29, z, 0.026, 0.062, horn, 4, 1.7);
        b.tube(x * 1.7, y + 0.22, z, x * 1.7, y + 0.25, z, 0.059, 0.061, 0xb19068, 4, 1.7);
        b.tube(x * 1.7, y + 0.29, z, x * 1.7, y + 0.34, z, 0.021, 0.021, gold, 5);
    }
    const quiver = b.mesh('Ebira');
    quiver.position.set(-0.24, 0.28, -0.52);
    quiver.rotation.z = 0.56;
    return quiver;
}

export function disposeProp(mesh) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
}

export { nockHeight };
