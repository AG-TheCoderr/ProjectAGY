// Triple the horizontal footprint while retaining elevation and player scale.
export const SHRINE_SCALE = Math.sqrt(3);
export const WATER_SPAN = 160 * SHRINE_SCALE;

const CLEARANCE = 1.4; // Capsule, wall thickness and a small separation margin.

// A blink skips Rapier's normal movement sweep. Test its destination against
// the same shoreline and cylinders as the character controller, with room for
// the capsule plus the half-width of the invisible wall.
export function shorelineLimit(edge, obstacles) {
    function clear(x, z) {
        let inside = false;
        for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
            const ax = edge[j][0],
                az = edge[j][1];
            const dx = edge[i][0] - ax,
                dz = edge[i][1] - az;
            if (az > z !== edge[i][1] > z && x < ax + ((z - az) * dx) / dz) inside = !inside;
            const along = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz);
            const t = Math.min(1, Math.max(0, along));
            const rx = x - ax - dx * t,
                rz = z - az - dz * t;
            if (rx * rx + rz * rz < CLEARANCE * CLEARANCE) return false;
        }
        if (!inside) return false;
        for (let i = 0; i < obstacles.length; i++) {
            const o = obstacles[i],
                dx = x - o[0],
                dz = z - o[1];
            if (dx * dx + dz * dz < (o[2] + 0.93) ** 2) return false;
        }
        return true;
    }

    return (x, z, tx, tz) => {
        if (clear(tx, tz)) return 1;
        let lo = 0,
            hi = 1;
        for (let i = 0; i < 10; i++) {
            const t = (lo + hi) * 0.5;
            if (clear(x + (tx - x) * t, z + (tz - z) * t)) lo = t;
            else hi = t;
        }
        return lo;
    };
}

// The asset stores the pool perimeter in winding order. Offset adjacent
// edges together so the inner face plus capsule clearance lands on the rim.
// Rocks and moss provide footing, never an invisible vertical barrier.
export function fitBank(lake) {
    const n = lake.length;
    return lake.map(([x, z], i) => {
        const [ax, az] = lake[(i + n - 1) % n];
        const [bx, bz] = lake[(i + 1) % n];
        const left = Math.hypot(x - ax, z - az);
        const right = Math.hypot(bx - x, bz - z);
        const nx = (z - az) / left, nz = (ax - x) / left;
        const mx = (bz - z) / right, mz = (x - bx) / right;
        const scale = CLEARANCE / (1 + nx * mx + nz * mz);
        return [x + (nx + mx) * scale, z + (nz + mz) * scale];
    });
}

// Install once during map loading. The same geometry serves the movement
// capsule, boot probes and teleport rays. Skip faces buried under the bed.
export function installBanks(map, collidables, addMesh) {
    for (const name of ['Terraces', 'Shore', 'Moss', 'Crag']) {
        const mesh = map.getObjectByName(name);
        const geo = mesh.geometry;
        geo.computeBoundsTree();
        collidables.push(mesh);
        const pos = geo.attributes.position;
        const index = geo.index.array;
        const triangles = new Uint32Array(index.length);
        let count = 0;
        for (let i = 0; i < index.length; i += 3) {
            const a = index[i], b = index[i + 1], c = index[i + 2];
            if (Math.max(pos.getY(a), pos.getY(b), pos.getY(c)) <= 0) continue;
            triangles[count++] = a;
            triangles[count++] = b;
            triangles[count++] = c;
        }
        if (count) addMesh(pos.array, triangles.subarray(0, count));
    }
}
