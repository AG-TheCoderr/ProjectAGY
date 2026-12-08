import { FloatingHealthBars } from './FloatingHealthBars.js?v=1789600000011';

export class UIManager {
    constructor() {
        // Root container for all game UI
        this.container = document.createElement('div');
        this.container.id = 'game-ui-root';
        this.container.style.cssText = 'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; z-index:100; overflow:hidden;';
        document.body.appendChild(this.container);

        this.floatingBars = new FloatingHealthBars(this.container);
    }

    update(deltaTime, camera) {
        if (window.entities) {
            this.floatingBars.update(camera, window.entities);
        }
    }

    dispose() {
        this.floatingBars.dispose();
        if (this.container.parentNode) {
            this.container.parentNode.removeChild(this.container);
        }
    }
}

