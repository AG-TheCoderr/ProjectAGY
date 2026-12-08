/**
 * DisposerAdapter — duck-typed bridge between the particle stack and
 * Project A.G.Y's `core/disposerV2.js` (or any teardown registry).
 *
 * WHY THIS EXISTS
 *   `particle/` must never import anything outside `particle/`, so it cannot
 *   know the concrete disposer API. The core already duck-types a disposer
 *   (`registerWithDisposer` in ParticleSystem.js); this adapter goes one step
 *   further: it normalises *every* registry shape we have seen in the wild
 *   behind two verbs — `register(disposable)` and `onDispose(fn)` — and falls
 *   back to bookkeeping its own list when the host registry is missing or
 *   incompatible.
 *
 *   Pass the adapter itself as `ParticleSystem({ disposer })`: the core will
 *   call `adapter.register(...)` for the system and for every emitter it
 *   creates, and effects register themselves the same way. One adapter, one
 *   teardown path.
 *
 * SUPPORTED HOST SHAPES (detected once, at construction)
 *   object-registration   disposer.register(d) | .add(d) | .track(d) | .manage(d) | .attach(d)
 *   scoped registration   disposer.scope(name) | .createScope(name)  → sub-registrar, then as above
 *   callback-registration disposer.onDispose(fn) | .addCleanup(fn) | .defer(fn) | .queue(fn) | .subscribe(fn)
 *   callable registry     disposer(fn)  — the disposer is itself the push function
 *   manual fallback       nothing matched → the adapter keeps the list and
 *                         `disposeAll()` tears everything down in reverse order.
 *
 * The detected shape is reported on `adapter.mode`
 * ('object' | 'scope' | 'callback' | 'callable' | 'manual') so wiring code and
 * tests can assert what actually happened.
 *
 * GUARANTEES
 *   - `disposeAll()` is idempotent and never throws: each entry is disposed in
 *     a try/catch so one bad teardown cannot strand the rest.
 *   - Entries are disposed in REVERSE registration order (LIFO), which is what
 *     nested resource graphs expect (effects → emitters → system → renderer).
 *   - `unregister(target)` is best-effort: it forwards to the host when the
 *     host supports removal, and always removes the entry from the adapter's
 *     own bookkeeping.
 *
 * This file lives in `integration/` and imports nothing at all.
 */

const OBJECT_METHODS = ['register', 'add', 'track', 'manage', 'attach'];
const SCOPE_METHODS = ['scope', 'createScope'];
const CALLBACK_METHODS = ['onDispose', 'addCleanup', 'defer', 'queue', 'subscribe'];
const REMOVE_METHODS = ['unregister', 'remove', 'forget', 'detach', 'release'];

/** True when `x` looks like a disposable resource (dispose/destroy method). */
export function isDisposable(x) {
    return !!x && (typeof x.dispose === 'function' || typeof x.destroy === 'function');
}

/** Call dispose()/destroy() on anything, swallowing errors. Returns true if something ran. */
export function disposeAny(target) {
    if (!target) return false;
    if (typeof target.dispose === 'function') { target.dispose(); return true; }
    if (typeof target.destroy === 'function') { target.destroy(); return true; }
    if (typeof target === 'function') { target(); return true; }
    return false;
}

export class DisposerAdapter {
    /**
     * @param {object|Function|null} [disposer] host registry (e.g. the project's
     *        disposerV2 instance). `null`/undefined selects manual mode.
     * @param {object} [options]
     * @param {string} [options.scopeName='particles'] scope label when the host
     *        registry is scope-based.
     * @param {boolean} [options.keepOwnList=true] also track entries locally so
     *        `disposeAll()` works even when the host never calls back.
     */
    constructor(disposer = null, options = {}) {
        this.scopeName = options.scopeName || 'particles';
        this.keepOwnList = options.keepOwnList !== false;
        this.disposed = false;

        /** @type {Array<object|Function>} registration order; disposed in reverse */
        this._entries = [];
        this._seen = new Set();

        this.host = disposer || null;
        this._hostRemove = null;
        this._scope = null;

        /* ---- shape detection (once) ---- */
        this.mode = 'manual';
        this._objectMethod = null;
        this._callbackMethod = null;
        this._callable = false;

        if (this.host) {
            if (typeof this.host === 'function') {
                this.mode = 'callable';
                this._callable = true;
            } else if (typeof this.host === 'object') {
                for (const m of REMOVE_METHODS) {
                    if (typeof this.host[m] === 'function') { this._hostRemove = (t) => this.host[m](t); break; }
                }
                for (const m of OBJECT_METHODS) {
                    if (typeof this.host[m] === 'function') { this.mode = 'object'; this._objectMethod = m; break; }
                }
                if (this.mode === 'manual') {
                    for (const m of SCOPE_METHODS) {
                        if (typeof this.host[m] === 'function') {
                            const scope = this.host[m](this.scopeName);
                            if (scope && (OBJECT_METHODS.some((k) => typeof scope[k] === 'function')
                                || CALLBACK_METHODS.some((k) => typeof scope[k] === 'function'))) {
                                this.mode = 'scope';
                                this._scope = scope;
                                for (const k of OBJECT_METHODS) {
                                    if (typeof scope[k] === 'function') { this._objectMethod = k; break; }
                                }
                                if (!this._objectMethod) {
                                    for (const k of CALLBACK_METHODS) {
                                        if (typeof scope[k] === 'function') { this._callbackMethod = k; break; }
                                    }
                                }
                            }
                            break;
                        }
                    }
                }
                if (this.mode === 'object' || this.mode === 'manual') {
                    if (!this._objectMethod) {
                        for (const m of CALLBACK_METHODS) {
                            if (typeof this.host[m] === 'function') { this.mode = 'callback'; this._callbackMethod = m; break; }
                        }
                    }
                }
            }
        }
    }

    /** Wrap anything into an adapter; an adapter passes through untouched. */
    static wrap(disposer, options) {
        if (!disposer) return new DisposerAdapter(null, options);
        if (disposer instanceof DisposerAdapter) return disposer;
        return new DisposerAdapter(disposer, options);
    }

    /** True when a host registry (not the manual fallback) received entries. */
    get hostManaged() { return this.mode !== 'manual'; }

    /** Number of live entries tracked by this adapter. */
    get size() { return this._entries.length; }

    /* ------------------------------------------------------------------ */
    /* Registration                                                        */
    /* ------------------------------------------------------------------ */

    /**
     * Register a disposable resource (anything with dispose()/destroy()).
     * Safe to call with non-disposables: they are tracked but skipped later.
     * @returns {boolean} true when the host registry accepted the entry.
     */
    register(disposable) {
        if (this.disposed || !disposable) return false;
        if (this._seen.has(disposable)) return true;
        this._seen.add(disposable);
        if (this.keepOwnList) this._entries.push(disposable);

        const sink = this._scope || this.host;
        if (this._callable && !this._scope) {
            // callable registries take teardown callbacks, not objects
            if (isDisposable(disposable)) this.host(() => disposeAny(disposable));
            return true;
        }
        if (this._objectMethod && sink) { sink[this._objectMethod](disposable); return true; }
        if (this._callbackMethod && sink && isDisposable(disposable)) {
            sink[this._callbackMethod](() => disposeAny(disposable));
            return true;
        }
        return false; // manual fallback: tracked locally only
    }

    /** Alias so `adapter.add(x)` also works if host code prefers it. */
    add(disposable) { return this.register(disposable); }

    /**
     * Register a raw teardown callback.
     * @returns {boolean} true when the host registry accepted the callback.
     */
    onDispose(fn) {
        if (this.disposed || typeof fn !== 'function') return false;
        if (this._seen.has(fn)) return true;
        this._seen.add(fn);
        if (this.keepOwnList) this._entries.push(fn);

        const sink = this._scope || this.host;
        if (this._callable && !this._scope) { this.host(fn); return true; }
        if (this._callbackMethod && sink) { sink[this._callbackMethod](fn); return true; }
        if (this._objectMethod && sink) { sink[this._objectMethod]({ dispose: fn }); return true; }
        return false;
    }

    /**
     * Best-effort removal: forwards to the host when possible and always
     * drops the entry from local bookkeeping (so disposeAll skips it).
     */
    unregister(target) {
        if (!target) return false;
        if (this._hostRemove) { try { this._hostRemove(target); } catch { /* host may not know it */ } }
        const i = this._entries.indexOf(target);
        if (i >= 0) this._entries.splice(i, 1);
        this._seen.delete(target);
        return i >= 0;
    }

    /* ------------------------------------------------------------------ */
    /* Teardown                                                            */
    /* ------------------------------------------------------------------ */

    /**
     * Dispose everything this adapter tracked, in reverse registration order.
     * Idempotent; individual failures are swallowed so one bad teardown cannot
     * strand the rest. Use this as the fallback path when the host registry
     * never fires (manual mode) or to tear the particle stack down *now*
     * without waiting for the host's shutdown sequence.
     */
    disposeAll() {
        if (this.disposed) return 0;
        this.disposed = true;
        let n = 0;
        for (let i = this._entries.length - 1; i >= 0; i--) {
            const entry = this._entries[i];
            try { if (disposeAny(entry)) n++; } catch { /* keep going */ }
        }
        this._entries.length = 0;
        this._seen.clear();
        this._scope = null;
        return n;
    }

    /** disposeAll alias, so the adapter itself is a disposable. */
    dispose() { return this.disposeAll(); }

    /** Human-readable summary for logs/tests. */
    describe() {
        return {
            mode: this.mode,
            scopeName: this.scopeName,
            tracked: this._entries.length,
            hostManaged: this.hostManaged,
            disposed: this.disposed,
        };
    }
}

export default DisposerAdapter;
