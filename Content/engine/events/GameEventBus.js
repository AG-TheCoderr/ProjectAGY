/**
 * GameEventBus.js
 * 
 * High-performance, zero-GC Pub/Sub event dispatcher for Project A.G.Y.
 * 
 * Features:
 * - 100% Zero-GC in 60-144 FPS loops: uses copy-on-write listener arrays so emit()
 *   never allocates arrays, objects, or slices.
 * - Direct primitive multi-parameter forwarding (up to 5 arguments) without rest array allocations.
 * - Safe exception handling per listener to protect the master animation loop.
 * - Global singleton instance exported for seamless system-wide integration.
 */

export class GameEventBus {
    constructor() {
        /** @type {Map<string, Array<Function>>} */
        this._listeners = new Map();
    }

    /**
     * Subscribes a listener function to a given event.
     * Returns an unsubscription callback.
     * @param {string} event 
     * @param {Function} fn 
     * @returns {Function} Unsubscribe function
     */
    on(event, fn) {
        if (typeof fn !== 'function') return () => {};
        const existing = this._listeners.get(event);
        if (!existing) {
            this._listeners.set(event, [fn]);
        } else {
            // Copy-on-write: preserves active iteration during emit()
            const next = existing.slice();
            next.push(fn);
            this._listeners.set(event, next);
        }
        return () => this.off(event, fn);
    }

    /**
     * Unsubscribes a listener function from a given event.
     * @param {string} event 
     * @param {Function} fn 
     */
    off(event, fn) {
        const existing = this._listeners.get(event);
        if (!existing) return;
        const idx = existing.indexOf(fn);
        if (idx === -1) return;
        if (existing.length === 1) {
            this._listeners.delete(event);
        } else {
            // Copy-on-write
            const next = existing.slice();
            next.splice(idx, 1);
            this._listeners.set(event, next);
        }
    }

    /**
     * Subscribes a one-shot listener function that unregisters itself after first invocation.
     * @param {string} event 
     * @param {Function} fn 
     * @returns {Function} Unsubscribe function
     */
    once(event, fn) {
        if (typeof fn !== 'function') return () => {};
        const wrapper = (a, b, c, d, e) => {
            this.off(event, wrapper);
            fn(a, b, c, d, e);
        };
        return this.on(event, wrapper);
    }

    /**
     * Dispatches an event to all subscribers with zero heap allocations.
     * Directly forwards up to 5 primitive or object arguments without rest array overhead.
     * @param {string} event 
     * @param {*} [a] 
     * @param {*} [b] 
     * @param {*} [c] 
     * @param {*} [d] 
     * @param {*} [e] 
     */
    emit(event, a, b, c, d, e) {
        const list = this._listeners.get(event);
        if (!list) return;
        const len = list.length;
        for (let i = 0; i < len; i++) {
            try {
                list[i](a, b, c, d, e);
            } catch (err) {
                console.error(`[GameEventBus] Error in listener for event "${event}":`, err);
            }
        }
    }

    /**
     * Checks if any listeners are registered for an event.
     * @param {string} event 
     * @returns {boolean}
     */
    hasListeners(event) {
        const list = this._listeners.get(event);
        return !!(list && list.length > 0);
    }

    /**
     * Returns the count of registered listeners for an event.
     * @param {string} event 
     * @returns {number}
     */
    listenerCount(event) {
        const list = this._listeners.get(event);
        return list ? list.length : 0;
    }

    /**
     * Clears all registered listeners.
     */
    clear() {
        this._listeners.clear();
    }
}

// Global singleton instance for Project A.G.Y.
export const eventBus = new GameEventBus();

if (typeof window !== 'undefined') {
    window.gameEventBus = eventBus;
}
