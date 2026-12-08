/**
 * IWeapon.js
 * 
 * Abstract base class and standard lifecycle contract for all physical weapons in Project A.G.Y.
 * Weapons represent equipped physical armaments (Katana, Dagger, Spear, Unarmed) with distinct
 * 3D meshes, socket bindings, stance offsets, edge collision nodes, and attack movesets.
 */

export class IWeapon {
    /**
     * @param {string} id - Unique weapon identifier (e.g. 'katana', 'unarmed')
     * @param {string} name - Human-readable weapon name
     * @param {Object} player - Local Player instance
     */
    constructor(id, name, player) {
        this.id = id;
        this.name = name;
        this.player = player;
        this.isEquipped = false;
        this.isAttacking = false;
    }

    /**
     * Attaches weapon mesh and pivots to player rig.
     * @param {THREE.Object3D} [parentMount] - Target bone socket or combat mount
     */
    equip(parentMount) {}

    /**
     * Removes weapon from active combat stance.
     */
    unequip() {}

    /**
     * Drops the weapon into the world as a physics prop.
     */
    drop() {}

    /**
     * Initiates weapon attack (e.g. primary slash, thrust, or combo initiation).
     * @param {Object} [inputContext]
     */
    onAttackStart(inputContext) {}

    /**
     * Releases weapon attack state (e.g. key up, end of swing).
     */
    onAttackEnd() {}

    /**
     * Routes dynamic mouse movements for freestyle angular slicing.
     * @param {{movementX: number, movementY: number}} event
     * @param {Function} [origMouseMove]
     */
    onMouseMove(event, origMouseMove) {}

    /**
     * Advances per-frame weapon kinematics, edge node collisions, and VFX ribbons.
     * @param {number} deltaTime
     */
    update(deltaTime) {}

    /**
     * Emits zero-GC snapshot of weapon transform and swing status for networking.
     * @param {Object} [targetObj]
     * @returns {Object}
     */
    getCombatState(targetObj) {
        return targetObj || {};
    }

    /**
     * Tears down geometries, materials, listeners, and timers.
     */
    dispose() {}
}
