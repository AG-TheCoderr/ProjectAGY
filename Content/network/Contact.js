/**
 * Closest distance between two 3D line segments (A0->A1 and B0->B1)
 * Optionally write the midpoint of the closest pair for shared client/server FX.
 */
export function segmentToSegmentDistance(p1, q1, p2, q2, contact = null) {
    const ux = q1.x - p1.x;
    const uy = q1.y - p1.y;
    const uz = q1.z - p1.z;
    const vx = q2.x - p2.x;
    const vy = q2.y - p2.y;
    const vz = q2.z - p2.z;
    const wx = p1.x - p2.x;
    const wy = p1.y - p2.y;
    const wz = p1.z - p2.z;

    const a = ux * ux + uy * uy + uz * uz;
    const b = ux * vx + uy * vy + uz * vz;
    const c = vx * vx + vy * vy + vz * vz;
    const d = ux * wx + uy * wy + uz * wz;
    const e = vx * wx + vy * wy + vz * wz;
    const D = a * c - b * b;

    let sN, sD = D;
    let tN, tD = D;

    if (D < 1e-6) {
        sN = 0.0;
        sD = 1.0;
        tN = e;
        tD = c;
    } else {
        sN = (b * e - c * d);
        tN = (a * e - b * d);
        if (sN < 0.0) {
            sN = 0.0;
            tN = e;
            tD = c;
        } else if (sN > sD) {
            sN = sD;
            tN = e + b;
            tD = c;
        }
    }

    if (tN < 0.0) {
        tN = 0.0;
        if (-d < 0.0) sN = 0.0;
        else if (-d > a) sN = sD;
        else {
            sN = -d;
            sD = a;
        }
    } else if (tN > tD) {
        tN = tD;
        if ((-d + b) < 0.0) sN = 0;
        else if ((-d + b) > a) sN = sD;
        else {
            sN = (-d + b);
            sD = a;
        }
    }

    const sc = (Math.abs(sN) < 1e-6 ? 0.0 : sN / sD);
    const tc = (Math.abs(tN) < 1e-6 ? 0.0 : tN / tD);

    const dpx = wx + (sc * ux) - (tc * vx);
    const dpy = wy + (sc * uy) - (tc * vy);
    const dpz = wz + (sc * uz) - (tc * vz);

    if (contact) {
        contact.x = p1.x + sc * ux - dpx * 0.5;
        contact.y = p1.y + sc * uy - dpy * 0.5;
        contact.z = p1.z + sc * uz - dpz * 0.5;
    }
    return Math.sqrt(dpx * dpx + dpy * dpy + dpz * dpz);
}
