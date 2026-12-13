import { GameEngine } from './engine/GameEngine.js?v=1789600001009';

/**
 * Main application entry point.
 * Coordinates high-level GameEngine lifecycle between the 2D Field Hub
 * menu interface and the 3D training ground simulation.
 */

let activeEngine = null;

window.initGame = async function() {
    if (activeEngine && (activeEngine.state === 'INITIALIZING' || activeEngine.state === 'RUNNING')) {
        console.warn('[main.js] Game engine already active, skipping redundant re-initialization.');
        return;
    }

    if (activeEngine) {
        try {
            activeEngine.dispose();
        } catch (err) {
            console.warn('[main.js] Previous engine cleanup warning:', err);
        }
        activeEngine = null;
    }

    activeEngine = new GameEngine();
    window.gameEngine = activeEngine;

    await activeEngine.start();
};

window.terminateGame = function() {
    window.multiplayerConfig = { enabled: false };
    if (activeEngine) {
        try {
            activeEngine.dispose();
        } catch (err) {
            console.warn('[main.js] Engine termination warning:', err);
        }
        activeEngine = null;
        window.gameEngine = null;
    }
};

// The menu module can finish loading before the engine's dependency graph.
// Honour a still-pending play request, including ?fast, without a second click.
if (window.inGame && window.gameState === 'PLAYING' && !window.gameEngine) {
    window.initGame();
}
