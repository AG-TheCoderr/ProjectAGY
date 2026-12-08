/**
 * ParticleAccessor.js — Project A.G.Y.
 * ---------------------------------------------------------------------------
 * "Callable properties".
 *
 * The brief asks for two things that normally fight each other:
 *
 *   emitter.position.x = 3;            // read/write like data
 *   emitter.position(player.position); // chain like a builder
 *
 * So every configurable field on an emitter is a *function object that also
 * carries the data as its own properties*. Calling it sets the value and
 * returns the owner (for chaining); reading its properties is a plain,
 * monomorphic property load — identical in cost to a normal object field.
 *
 * Nothing here is per-frame: accessors are built once, when the emitter is
 * constructed.
 *
 * @module particle/ParticleAccessor
 */

import { Curve1D, Gradient } from './ParticleMath.js';

/* -------------------------------------------------------------------------- */
/* vec3                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {object} owner      returned by the setter so chains keep flowing
 * @param {number} x @param {number} y @param {number} z
 * @param {(self:Function)=>void} [onChange]
 */
export function vec3(owner, x = 0, y = 0, z = 0, onChange = null) {
    const fn = function (a, b, c) {
        if (a === undefined) return owner;
        if (typeof a === 'number') {
            if (b === undefined) { fn.y = a; }              // gravity(0) → set Y
            else { fn.x = a; fn.y = b; fn.z = c || 0; }
        } else if (Array.isArray(a)) {
            fn.x = a[0] || 0; fn.y = a[1] || 0; fn.z = a[2] || 0;
        } else if (a && typeof a === 'object') {
            fn.x = a.x !== undefined ? a.x : fn.x;
            fn.y = a.y !== undefined ? a.y : fn.y;
            fn.z = a.z !== undefined ? a.z : fn.z;
        }
        if (onChange) onChange(fn);
        return owner;
    };
    fn.x = x; fn.y = y; fn.z = z;
    fn.isVec3Like = true;

    fn.set = function (a, b, c) {
        if (typeof a === 'object' && a !== null) { fn.x = a.x; fn.y = a.y; fn.z = a.z; }
        else { fn.x = a; fn.y = b; fn.z = c; }
        if (onChange) onChange(fn);
        return owner;
    };
    fn.copy = function (v) { return fn.set(v); };
    fn.clone = function () { return { x: fn.x, y: fn.y, z: fn.z }; };
    fn.toArray = function () { return [fn.x, fn.y, fn.z]; };
    // `Function.prototype.length` is non-writable — redefine it as our method so
    // this object duck-types as a THREE.Vector3 in strict mode.
    Object.defineProperty(fn, 'length', {
        value: function () { return Math.hypot(fn.x, fn.y, fn.z); },
        writable: true, configurable: true, enumerable: false,
    });
    fn.lengthSq = function () { return fn.x * fn.x + fn.y * fn.y + fn.z * fn.z; };
    fn.normalize = function () {
        const l = fn.length() || 1;
        fn.x /= l; fn.y /= l; fn.z /= l;
        if (onChange) onChange(fn);
        return owner;
    };
    /** Three.js compatibility — `object.getWorldPosition(emitter.position)`. */
    fn.setFromMatrixPosition = function (m) {
        const e = m.elements || m;
        fn.x = e[12]; fn.y = e[13]; fn.z = e[14];
        if (onChange) onChange(fn);
        return owner;
    };
    return fn;
}

/* -------------------------------------------------------------------------- */
/* scalar                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A number/boolean/spec that can also be assigned by calling it.
 * `.value` is the canonical read path used inside the engine; `valueOf()` is
 * provided so user code can write `emitter.duration * 2`.
 */
export function scalar(owner, initial, onChange = null) {
    const fn = function (v) {
        if (v === undefined) return fn.value;
        fn.value = typeof v === 'function' ? v(fn.value) : v;
        if (onChange) onChange(fn.value);
        return owner;
    };
    fn.value = initial;
    fn.valueOf = function () { return fn.value; };
    fn.toString = function () { return String(fn.value); };
    fn.toJSON = function () { return fn.value; };
    return fn;
}

/* -------------------------------------------------------------------------- */
/* config record                                                               */
/* -------------------------------------------------------------------------- */

/**
 * A plain config record that can also be updated by calling it with a partial
 * object (or a boolean / number shorthand).
 *
 * @param {object} owner
 * @param {object} fields      initial field values
 * @param {(self:Function, spec:*)=>void} [onChange]
 * @param {(spec:*)=>object} [normalize] map shorthand input to a partial object
 */
export function config(owner, fields, onChange = null, normalize = null) {
    const fn = function (spec) {
        if (spec === undefined) return fn;
        const partial = normalize ? normalize(spec) : spec;
        if (partial && typeof partial === 'object') {
            const keys = Object.keys(partial);
            for (let ki = 0; ki < keys.length; ki++) {
                const k = keys[ki];
                const v = partial[k];
                const cur = fn[k];
                if (v && typeof v === 'object' && cur && typeof cur === 'object' && !Array.isArray(cur)) {
                    Object.assign(cur, v);
                } else {
                    fn[k] = v;
                }
            }
        }
        if (onChange) onChange(fn, spec);
        return owner;
    };

    // `Function.prototype.length` and `.name` are non-writable. Config records
    // legitimately use those keys (e.g. `trail.length`), so redefine them as
    // plain writable data properties BEFORE assigning anything.
    Object.defineProperty(fn, 'length', { value: 0, writable: true, configurable: true, enumerable: true });
    Object.defineProperty(fn, 'name', { value: '', writable: true, configurable: true, enumerable: true });

    const fieldKeys = Object.keys(fields);
    for (let i = 0; i < fieldKeys.length; i++) {
        const k = fieldKeys[i];
        const v = fields[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) fn[k] = { ...v };
        else if (Array.isArray(v)) fn[k] = v.slice();
        else fn[k] = v;
    }

    fn.toJSON = function () {
        const out = {};
        for (let i = 0; i < fieldKeys.length; i++) out[fieldKeys[i]] = fn[fieldKeys[i]];
        return out;
    };
    return fn;
}

/* -------------------------------------------------------------------------- */
/* curve / gradient                                                            */
/* -------------------------------------------------------------------------- */

/**
 * `sizeOverLife([0.4,1.2,0])` sets and bakes; `.curve` is the baked Curve1D;
 * `.eval(t)` reads it. Passing `null` disables the curve.
 */
export function curve(owner, initial = null, onChange = null, lutSize = 64) {
    const fn = function (spec) {
        if (spec === undefined) return fn.curve;
        fn.curve = spec === null || spec === false ? null : Curve1D.from(spec).bake(lutSize);
        fn.enabled = !!fn.curve;
        if (onChange) onChange(fn);
        return owner;
    };
    fn.curve = initial === null || initial === undefined ? null : Curve1D.from(initial).bake(lutSize);
    fn.enabled = !!fn.curve;
    fn.eval = function (t) { return fn.curve ? fn.curve.eval(t) : 1; };
    fn.lutSize = lutSize;
    return fn;
}

/** Same idea for colour ramps. */
export function gradient(owner, initial = null, onChange = null, lutSize = 64) {
    const fn = function (spec) {
        if (spec === undefined) return fn.ramp;
        fn.ramp = spec === null || spec === false ? null : Gradient.from(spec).bake(lutSize);
        fn.enabled = !!fn.ramp;
        if (onChange) onChange(fn);
        return owner;
    };
    fn.ramp = initial === null || initial === undefined ? null : Gradient.from(initial).bake(lutSize);
    fn.enabled = !!fn.ramp;
    fn.eval = function (t, out) {
        if (!fn.ramp) { out.r = out.g = out.b = 1; return out; }
        return fn.ramp.eval(t, out);
    };
    fn.lutSize = lutSize;
    return fn;
}

/* -------------------------------------------------------------------------- */
/* Helpers used by ParticleEmitter                                             */
/* -------------------------------------------------------------------------- */

/** Resolve a "randomizable" spec (number | [min,max] | {min,max}) for docs. */
export function describeSpec(spec) {
    if (Array.isArray(spec)) return `[${spec[0]}, ${spec[1]}]`;
    if (spec && typeof spec === 'object') return `{${spec.min}, ${spec.max}}`;
    return String(spec);
}

/**
 * Read a possibly-callable field as a plain value. Lets engine internals and
 * third-party code accept either `4` or `scalar(…, 4)`.
 */
export function valueOf(field) {
    if (field && typeof field === 'function' && 'value' in field) return field.value;
    return field;
}
