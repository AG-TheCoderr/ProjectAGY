import { Vector3, Quaternion, DynamicDrawUsage } from 'three';
import { SCALE } from './HumanoidDefinition.js';

// The two scarf tails and obi panel are separate rectangular patches in the
// lapel tile. The exporter writes rows across the width, U increasing down
// the length. Include the unpainted seam. Cord tassels share W but use
// different atlas tiles. Derive the layout for both resolutions at load time.
function findStrips(geometry, rig) {
    const { uv, _drape, position, normal } = geometry.attributes;
    const strips = [];
    if (!uv || !_drape) return strips;
    for (let i = 0; i < uv.count; ++i) {
        if (uv.getX(i) > .01 || Math.abs(uv.getY(i) - .744) > .001) continue;
        let cols = 1;
        while (i + cols < uv.count && uv.getX(i + cols) === uv.getX(i) &&
               uv.getY(i + cols) > uv.getY(i + cols - 1)) ++cols;
        let rows = 1;
        for (let j = i + cols; j + cols <= uv.count && uv.getY(j) === uv.getY(i) &&
             uv.getX(j) > uv.getX(j - cols); j += cols) ++rows;
        if (rows < 3 || cols < 2) continue;
        const end = i + rows * cols - 1;
        const scarf = _drape.getZ(end) > 0;
        if (scarf || _drape.getW(end) > 0) {
            strips.push(new Strip(geometry, rig, i, cols, rows, scarf));
        }
        i = end;
    }
    if (strips.length) {
        position.setUsage(DynamicDrawUsage);
        normal.setUsage(DynamicDrawUsage);
    }
    return strips;
}

// Project distance constraints. The sewn edge is immovable.
function constrain(a, b, rest, stiffness, pinned) {
    const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
    const d = Math.sqrt(x * x + y * y + z * z);
    if (d < 1e-7) return;
    const k = (1 - rest / d) * stiffness * (pinned ? 1 : .5);
    if (!pinned) {
        a.x += k * x;
        a.y += k * y;
        a.z += k * z;
    }
    b.x -= k * x;
    b.y -= k * y;
    b.z -= k * z;
}

const across = new Vector3(), along = new Vector3(), face = new Vector3();
const tmp = new Vector3(), inverse = new Quaternion();

class Strip {
    constructor(geometry, rig, start, cols, rows, scarf) {
        const { position, skinWeight, skinIndex, _drape } = geometry.attributes;
        this.start = start;
        this.range = { start: 3 * start, count: 3 * cols * rows };
        this.cols = cols;
        this.rows = rows;
        this.scarf = scarf;
        this.anchor = new Vector3().fromArray(rig.defByName[scarf ? 'spine' : 'pelvis'].at);
        this.edges = [];
        this.previous = [];
        this.rest = [];
        this.fold = new Float32Array(cols * rows);
        this.pins = [new Vector3(), new Vector3()];
        this.lengths = new Float32Array(rows);
        this.widths = new Float32Array(rows);
        this.diagonals = new Float32Array(rows);
        const center = new Vector3(), last = new Vector3();
        for (let r = 0; r < rows; ++r) {
            const i = start + r * cols;
            const left = new Vector3().fromBufferAttribute(position, i);
            const right = new Vector3().fromBufferAttribute(position, i + cols - 1);
            center.lerpVectors(left, right, .5);
            const w = left.distanceTo(right);
            this.widths[r] = w;
            if (r) {
                this.lengths[r] = center.distanceTo(last);
                this.diagonals[r] = Math.hypot(this.lengths[r], (w + this.widths[r - 1]) * .5);
            }
            last.copy(center);
            // Keep the authored folds between the two simulated edges.
            for (let c = 0; c < cols; ++c) {
                const j = i + c;
                this.fold[j - start] = position.getZ(j) - (left.z + (right.z - left.z) * c / (cols - 1));
                if (!scarf) {
                    // Contact with the thigh is already handled by the solver.
                    skinIndex.setXYZW(j, skinIndex.getX(start), 0, 0, 0);
                    skinWeight.setXYZW(j, 1, 0, 0, 0);
                    _drape.setW(j, 0);
                }
            }
            this.rest.push(left.sub(this.anchor), right.sub(this.anchor));
            this.edges.push(new Vector3(), new Vector3());
            this.previous.push(new Vector3(), new Vector3());
        }
        // The shorter, outer tail is sewn into the collar along an upward slant.
        this.outer = scarf && this.rest[0].y < this.rest[1].y;
    }

    attach(origin, rotation, reset) {
        for (let i = 0; i < 2; ++i) {
            this.pins[i].copy(this.rest[i]).applyQuaternion(rotation).add(origin);
        }
        if (!reset) return;
        for (let i = 0; i < this.edges.length; ++i) {
            const p = this.edges[i].copy(this.rest[i]).applyQuaternion(rotation).add(origin);
            this.previous[i].copy(p);
        }
    }

    step(body, dt, remaining, iterations) {
        const p = this.edges, prev = this.previous;
        p[0].lerp(this.pins[0], 1 / remaining);
        p[1].lerp(this.pins[1], 1 / remaining);
        // Verlet integration. Turbulence acts on the loose fabric as an air
        // force and disappears in still air, leaving only weight and drag.
        const air = this.scarf ? (this.outer ? 2.7 : 2.1) : .85;
        // The narrow tails brush the coat at rest. Let them shed twist
        // there without damping a jump, a run or a gust of wind.
        const rest = body.grounded ? Math.max(0, 1 - body.pressure * 8) : 0;
        const drag = Math.exp(-(this.scarf ? 4.4 + 1.6 * rest : 6) * dt) * (dt / body.lastStep);
        const force = tmp.copy(body.relativeWind).multiplyScalar(air).add(body.inertia);
        force.y -= 9.81 * SCALE;
        const dt2 = dt * dt;
        const flutter = body.pressure * (this.scarf ? 36 : 4);
        for (let r = 1; r < this.rows; ++r) {
            const t = r / (this.rows - 1);
            const wave = body.phase - 6 * t + (this.outer ? 2.3 : 0);
            const side = flutter * (t * Math.cos(wave) + (this.outer ? .84 : -.53));
            const lift = flutter * (t * Math.sin(wave * 1.32) + (this.outer ? .47 : -.16));
            for (let j = 2 * r; j <= 2 * r + 1; ++j) {
                const v = p[j], old = prev[j];
                const dx = v.x - old.x, dy = v.y - old.y, dz = v.z - old.z;
                old.copy(v);
                v.x += drag * dx + (force.x + side * body.right.x) * dt2;
                v.y += drag * dy + (force.y + lift) * dt2;
                v.z += drag * dz + (force.z + side * body.right.z) * dt2;
            }
        }
        for (let pass = 0; pass < iterations; ++pass) {
            for (let r = 1; r < this.rows; ++r) {
                const j = 2 * r, pinned = r === 1;
                const length = this.lengths[r], diagonal = this.diagonals[r];
                // Soft bending and shear allow creases and independent twist.
                if (r > 1) {
                    const span = length + this.lengths[r - 1];
                    constrain(p[j - 4], p[j], span, .16, r === 2);
                    constrain(p[j - 3], p[j + 1], span, .16, r === 2);
                }
                constrain(p[j - 2], p[j + 1], diagonal, .38, pinned);
                constrain(p[j - 1], p[j], diagonal, .38, pinned);
                constrain(p[j - 2], p[j], length, 1, pinned);
                constrain(p[j - 1], p[j + 1], length, 1, pinned);
                constrain(p[j], p[j + 1], this.widths[r], 1, false);
                if (pass === iterations - 1 || pass === 0) {
                    body.collide(p[j], this, r);
                    body.collide(p[j + 1], this, r);
                }
            }
        }
        // A knee or a whip turn can move farther than a whole row in a tick.
        // Limit transient stretch from contact corrections, starting at the seam.
        for (let i = 2; i < p.length; ++i) {
            const max = this.lengths[i >> 1] * 1.05;
            if (p[i].distanceToSquared(p[i - 2]) > max * max) constrain(p[i - 2], p[i], max, 1, true);
        }
    }

    // Transform the narrow dynamic patches back into bind space. The original
    // skin, lighting, shadow pass and first-person draw range stay shared.
    write(geometry, origin, rotation) {
        const { position, normal } = geometry.attributes;
        const { start, cols, rows, edges } = this;
        inverse.copy(rotation).invert();
        for (let r = 1; r < rows; ++r) {
            const a = 2 * r, b = Math.min(a + 2, edges.length - 2);
            across.subVectors(edges[a + 1], edges[a]);
            along.subVectors(edges[b], edges[a - 2]).add(edges[b + 1]).sub(edges[a - 1]);
            face.crossVectors(across, along).normalize();
            for (let c = 0; c < cols; ++c) {
                const i = r * cols + c;
                tmp.lerpVectors(edges[a], edges[a + 1], c / (cols - 1)).addScaledVector(face, -this.fold[i]);
                tmp.sub(origin).applyQuaternion(inverse).add(this.anchor);
                position.setXYZ(start + i, tmp.x, tmp.y, tmp.z);
            }
        }
        for (let r = 0; r < rows; ++r) {
            for (let c = 0; c < cols; ++c) {
                const i = start + r * cols + c;
                across.fromBufferAttribute(position, c + 1 < cols ? i + 1 : i)
                    .sub(tmp.fromBufferAttribute(position, c ? i - 1 : i));
                along.fromBufferAttribute(position, r + 1 < rows ? i + cols : i)
                    .sub(tmp.fromBufferAttribute(position, r ? i - cols : i));
                face.crossVectors(across, along).normalize();
                if (!this.scarf) face.negate();
                normal.setXYZ(i, face.x, face.y, face.z);
            }
        }
        position.updateRanges.push(this.range);
        normal.updateRanges.push(this.range);
    }
}

// Collision proxies in world-aligned axes relative to the moving root.
// No contact queries or forces are sent to gameplay physics.
class Capsule {
    a = new Vector3();
    axis = new Vector3();

    set(a, b, radius) {
        this.a.copy(a);
        this.axis.subVectors(b, a);
        this.invLengthSq = 1 / Math.max(1e-6, this.axis.lengthSq());
        this.radius = radius;
    }

    project(point, margin) {
        tmp.subVectors(point, this.a);
        const t = Math.min(1, Math.max(0, tmp.dot(this.axis) * this.invLengthSq));
        tmp.addScaledVector(this.axis, -t);
        const r = this.radius + margin, d2 = tmp.lengthSq();
        if (d2 < r * r && d2 > 1e-10) point.addScaledVector(tmp, r / Math.sqrt(d2) - 1);
    }
}

const joint = new Vector3(), end = new Vector3(), q = new Quaternion();
export class RoninStrips {
    constructor(geometry, rig) {
        this.geometry = geometry;
        this.rig = rig;
        this.strips = findStrips(geometry, rig);
        this.pelvis = new Vector3();
        this.spine = new Vector3();
        this.waistQ = new Quaternion();
        this.chestQ = new Quaternion();
        this.right = new Vector3();
        this.front = new Vector3();
        this.chestFront = new Vector3();
        this.relativeWind = new Vector3();
        this.inertia = new Vector3();
        this.lastVelocity = new Vector3();
        this.capsules = [new Capsule(), new Capsule(), new Capsule(), new Capsule(), new Capsule()];
        this.reset();
    }

    reset() {
        this.phase = 0;
        this.lastStep = 0;
    }

    pose() {
        const { root, bones } = this.rig;
        this.pelvis.copy(bones.pelvis.position).applyQuaternion(root.quaternion);
        this.waistQ.multiplyQuaternions(root.quaternion, bones.pelvis.quaternion);
        this.spine.copy(bones.spine.position).applyQuaternion(this.waistQ).add(this.pelvis);
        this.chestQ.multiplyQuaternions(this.waistQ, bones.spine.quaternion);
        this.right.set(1, 0, 0).applyQuaternion(root.quaternion);
        this.front.set(0, 0, 1).applyQuaternion(this.waistQ);
        this.chestFront.set(0, 0, 1).applyQuaternion(this.chestQ);
        end.copy(bones.head.position).applyQuaternion(this.chestQ).add(this.spine);
        this.capsules[0].set(this.pelvis, end, .399);
        for (let side = 0; side < 2; ++side) {
            const thigh = side ? bones.thighR : bones.thighL;
            const shin = side ? bones.shinR : bones.shinL;
            const foot = side ? bones.footR : bones.footL;
            joint.copy(thigh.position).applyQuaternion(this.waistQ).add(this.pelvis);
            q.multiplyQuaternions(this.waistQ, thigh.quaternion);
            end.copy(shin.position).applyQuaternion(q).add(joint);
            this.capsules[2 * side + 1].set(joint, end, .36);
            q.multiply(shin.quaternion);
            joint.copy(foot.position).applyQuaternion(q).add(end);
            this.capsules[2 * side + 2].set(end, joint, .33);
        }
    }

    collide(point, strip, row) {
        // Guide the fabric out of the collar and over the broad back of the
        // coat. Let the lower rows swing around the sides on sharp turns.
        const margin = strip.outer ? .105 : .04;
        const front = strip.scarf ? this.chestFront : this.front;
        const center = strip.scarf ? this.spine : this.pelvis;
        tmp.subVectors(point, center);
        const side = Math.abs(tmp.dot(this.right));
        const clearance = strip.scarf ? Math.min(.4 + margin, .245 + row * .115) : .415;
        const depth = tmp.dot(front);
        const limit = clearance - Math.max(0, side - .52) * 1.4;
        if (strip.scarf && (row < 4 || side < .92) && depth > -limit) {
            point.addScaledVector(front, -limit - depth);
        } else if (!strip.scarf && side < .72 && depth < limit) {
            point.addScaledVector(front, limit - depth);
        }
        for (let i = 0; i < this.capsules.length; ++i) this.capsules[i].project(point, margin);
        if (this.grounded) point.y = Math.max(.045, point.y);
    }

    update(h, physics, reduced = false) {
        const strips = this.strips;
        if (!strips.length) return;
        this.pose();
        const reset = !this.lastStep, v = physics.velocity;
        this.grounded = physics.grounded;
        if (reset) this.lastVelocity.copy(v);
        // Translate with the player, retaining a fraction of the change in
        // velocity. Clamp impulses from abrupt starts and network corrections.
        this.inertia.subVectors(this.lastVelocity, v).multiplyScalar(.52 / h).clampLength(0, 115);
        this.lastVelocity.copy(v);
        this.relativeWind.copy(v).multiplyScalar(-1).clampLength(0, 50);
        if (physics.position) globalThis.window?.gameEngine?.combatEffects?.wind(physics.position, this.relativeWind);
        const wind = globalThis.window?.grassWindUniforms;
        const time = (wind?.uTime?.value ?? 0) * (wind?.uWindSpeed?.value ?? 1);
        const gust = Math.max(0, Math.sin(time * 1.8) + .45 * Math.sin(time * 3.1) - .52);
        this.relativeWind.x += Math.min(.95, (wind?.uWindStrength?.value ?? 0) * 44) * gust;
        this.pressure = Math.min(1, this.relativeWind.length() / 38);

        // Interpolate pins between poses. Cap work after stalls and use the
        // lower-resolution grid's wider spacing to take fewer steps on mobile.
        const light = reduced || strips[0].cols === 3;
        const count = Math.ceil(h * (light ? 60 : 120));
        const dt = h / count;
        if (reset) this.lastStep = dt;
        for (let i = 0; i < strips.length; ++i) {
            const s = strips[i];
            s.attach(s.scarf ? this.spine : this.pelvis, s.scarf ? this.chestQ : this.waistQ, reset);
        }
        for (let n = count; n > 0; --n) {
            this.phase += dt * (5 + 12 * this.pressure);
            for (let i = 0; i < strips.length; ++i) {
                strips[i].step(this, dt, n, light ? 4 : 6);
            }
            this.lastStep = dt;
        }
        const { position, normal } = this.geometry.attributes;
        // Reuse ranges even when no frame was drawn since the last step.
        position.clearUpdateRanges();
        normal.clearUpdateRanges();
        for (let i = 0; i < strips.length; ++i) {
            const s = strips[i];
            s.write(this.geometry, s.scarf ? this.spine : this.pelvis, s.scarf ? this.chestQ : this.waistQ);
        }
        position.needsUpdate = true;
        normal.needsUpdate = true;
    }
}
