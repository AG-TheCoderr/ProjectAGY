/**
 * particle/effects/index.js — barrel for the five Project A.G.Y. effects.
 *
 * Effects are thin compositions of emitters. They contain presentation
 * choreography only — no gameplay rules, no damage numbers, no state that the
 * game should own. The game decides WHEN to fire them; the effect decides what
 * that looks like.
 *
 *   import { SwordSpark, Teleport } from './particle/effects/index.js';
 *
 *   const spark = new SwordSpark(particles, { autoDestroy: true });
 *   spark.swing(bladeTip, bladeForward, 1.2);
 *
 * Every effect shares the EffectBase contract:
 *   play / pause / resume / stop / clear / reset / restart / destroy / dispose
 *   trigger(...) / then(fn) / setPosition / setDirection / place / attachTo /
 *   detach / setTint / setIntensity / setScale
 *   alive / playing / finished / capacity / emitters
 *
 * @module particle/effects/index
 */

export { EffectBase } from './EffectBase.js';
export { SwordSpark } from './SwordSpark.js';
export { AirSlash } from './AirSlash.js';
export { Teleport } from './Teleport.js';
export { Explosion } from './Explosion.js';
export { MagicBurst } from './MagicBurst.js';
export { DashJump } from './DashJump.js';

/**
 * Lookup by the `effectName` each class declares, so a data-driven layer can
 * build effects from strings (save files, timelines, network messages).
 *
 *   EFFECTS.get('teleport')  // → Teleport class
 *   new (EFFECTS.get(name))(system, options)
 */
import { SwordSpark } from './SwordSpark.js';
import { AirSlash } from './AirSlash.js';
import { Teleport } from './Teleport.js';
import { Explosion } from './Explosion.js';
import { MagicBurst } from './MagicBurst.js';
import { DashJump } from './DashJump.js';

export const EFFECTS = new Map([
    [SwordSpark.effectName, SwordSpark],
    [AirSlash.effectName, AirSlash],
    [Teleport.effectName, Teleport],
    [Explosion.effectName, Explosion],
    [MagicBurst.effectName, MagicBurst],
    [DashJump.effectName, DashJump],
    // convenience aliases
    ['swordspark', SwordSpark],
    ['airslash', AirSlash],
    ['teleport', Teleport],
    ['explosion', Explosion],
    ['magicburst', MagicBurst],
    ['dashjump', DashJump],
    ['dash_jump', DashJump],
]);

/** Effect names in declaration order, for UI lists. */
export const EFFECT_NAMES = ['swordSpark', 'airSlash', 'teleport', 'explosion', 'magicBurst', 'dashJump'];

/**
 * Instantiate an effect by name.
 * @param {string} name
 * @param {import('../ParticleSystem.js').ParticleSystem} system
 * @param {object} [options]
 */
export function createEffect(name, system, options) {
    const key = String(name || '').trim();
    const Klass = EFFECTS.get(key) || EFFECTS.get(key.toLowerCase());
    if (!Klass) {
        throw new Error(`[effects] Unknown effect "${name}". Known: ${[...new Set(EFFECTS.keys())].join(', ')}`);
    }
    return new Klass(system, options);
}
