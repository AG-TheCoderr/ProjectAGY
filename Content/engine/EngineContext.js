/**
 * EngineContext.js
 * 
 * Centralized, zero-GC Service Registry & Dependency Container for Project A.G.Y.
 * Decouples engine subsystems (Rendering, Physics, Audio, Particles, Player, UI, Network)
 * from brittle global window.* singletons.
 */

export const EngineState = Object.freeze({
    UNINITIALIZED: 'UNINITIALIZED',
    INITIALIZING: 'INITIALIZING',
    RUNNING: 'RUNNING',
    PAUSED: 'PAUSED',
    DISPOSED: 'DISPOSED'
});

export class EngineContext {
    /**
     * @param {Object} engine - Parent GameEngine instance
     */
    constructor(engine) {
        this.engine = engine;
        this._services = new Map();
    }

    /**
     * Registers a subsystem service by name.
     * @param {string} name - Service identifier (e.g. 'physics', 'visual', 'audio')
     * @param {*} service - Subsystem instance
     * @returns {*} Registered service instance
     */
    register(name, service) {
        this._services.set(name, service);
        return service;
    }

    /**
     * Retrieves a registered subsystem service.
     * @param {string} name - Service identifier
     * @returns {*} Registered service or null if absent
     */
    get(name) {
        return this._services.get(name) || null;
    }

    /**
     * Checks if a service is registered.
     * @param {string} name - Service identifier
     * @returns {boolean}
     */
    has(name) {
        return this._services.has(name);
    }

    /**
     * Removes a service registration.
     * @param {string} name - Service identifier
     * @returns {boolean}
     */
    unregister(name) {
        return this._services.delete(name);
    }

    /**
     * Returns an iterator of all registered service names.
     * @returns {IterableIterator<string>}
     */
    keys() {
        return this._services.keys();
    }

    /**
     * Clears all service registrations.
     */
    clear() {
        this._services.clear();
    }

    /**
     * Disposes the context and systematically triggers dispose()
     * on any registered services that implement lifecycle cleanup.
     */
    dispose() {
        for (const [name, service] of this._services) {
            if (service && typeof service.dispose === 'function') {
                try {
                    service.dispose();
                } catch (err) {
                    console.warn(`[EngineContext] Error disposing service "${name}":`, err);
                }
            }
        }
        this._services.clear();
        this.engine = null;
    }
}
