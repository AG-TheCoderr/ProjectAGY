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
            if (rx * rx + rz * rz < 1.4 * 1.4) return false;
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

// The lake continues beneath overhanging rocks and moss. Build a small bank
// outline at load time so walking, the camera and Phase Step agree on the edge.
export function fitBank(lake, shore, moss) {
    const count = 96,
        step = (Math.PI * 2) / count;
    const radius = new Float32Array(count).fill(Infinity);
    for (let i = 0; i < count; ++i) {
        const dx = Math.cos(i * step),
            dz = Math.sin(i * step);
        for (let j = 0; j < lake.length; ++j) {
            const [x, z] = lake[j],
                [a, b] = lake[(j + 1) % lake.length];
            const det = dx * (b - z) - dz * (a - x);
            if (Math.abs(det) < 1e-6) continue;
            const along = (x * dz - z * dx) / det;
            const r = (x * b - z * a) / det;
            if (along >= 0 && along <= 1 && r > 0) radius[i] = Math.min(radius[i], r);
        }
    }
    for (const attr of [shore, moss]) {
        for (let i = 0; i < attr.count; ++i) {
            const y = attr.getY(i);
            if (y < 0.52 || y > 6) continue;
            const x = attr.getX(i),
                z = attr.getZ(i);
            const k = (count + Math.round(Math.atan2(z, x) / step)) % count;
            radius[k] = Math.min(radius[k], Math.sqrt(x * x + z * z));
        }
    }
    // Round off narrow notches where a capsule would get caught.
    const edge = [];
    for (let i = 0; i < count; ++i) {
        let r = radius[i];
        for (let j = -6; j <= 6; ++j) {
            const reach = radius[(i + j + count) % count] + Math.max(0, Math.abs(j) - 1) * 4;
            r = Math.min(r, reach);
        }
        edge.push([Math.cos(i * step) * r, Math.sin(i * step) * r]);
    }
    return edge;
}
