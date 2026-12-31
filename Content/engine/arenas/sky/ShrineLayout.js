// Scale the imported island once, before building its BVHs and Rapier meshes.
// Three times the area keeps the artwork's proportions with sqrt(3) per axis.
// Character size, clearance, jump height, water depth and wind speed stay in game units.
export const SHRINE_SCALE = Math.sqrt(3);
export const DEPTH = 0.12;
export const BED_X = 81 * SHRINE_SCALE;
export const BED_Z = 69 * SHRINE_SCALE;
export const GATE_Z = -46.2 * SHRINE_SCALE;

export function sizeShrine(map) {
    // The GLB uses baked world coordinates. Mutating the freshly loaded
    // geometry keeps physics, CPU raycasts and shader positions identical.
    const scaled = new Set();
    for (const mesh of map.children) {
        const geo = mesh.geometry;
        if (!geo || scaled.has(geo)) continue;
        scaled.add(geo);
        geo.scale(SHRINE_SCALE, SHRINE_SCALE, SHRINE_SCALE);
    }
    // Scale positions and lengths, stopping before the tree species and tint.
    const meta = map.userData;
    for (const [key, count] of [['canopy', 6], ['lamps', 4], ['lights', 4], ['bushes', 3], ['rim', 3]]) {
        for (const row of meta[key]) {
            for (let i = 0; i < count; i++) row[i] *= SHRINE_SCALE;
        }
    }
}

// Use the real closest bank for the approach sound, including at diagonal
// corners. The square engine safety clamp sits beyond the island.
export function bankProximity(edge) {
    const result = { distance: 0, pan: 0 };
    return (x, z, yaw) => {
        let nearest = Infinity, vx = 0, vz = 0;
        for (let i = 0, j = edge.length - 1; i < edge.length; j = i++) {
            const ax = edge[j][0], az = edge[j][1];
            const dx = edge[i][0] - ax, dz = edge[i][1] - az;
            const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
            const rx = ax + dx * t - x, rz = az + dz * t - z;
            const d2 = rx * rx + rz * rz;
            if (d2 < nearest) {
                nearest = d2;
                vx = rx;
                vz = rz;
            }
        }
        result.distance = Math.sqrt(nearest);
        result.pan = (vx * Math.cos(yaw) - vz * Math.sin(yaw)) / Math.max(0.001, result.distance);
        return result;
    };
}
