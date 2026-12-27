import { ARENAS, validArena, agreedArena } from '../../network/Arenas.js';

const remembered = 'agy_training_arena';
const terrain = { meadow: 'Tall grass', sky: 'Shallow water' };

function choiceLabel(id, mine, theirs, duel) {
    if (id === mine) return duel ? (id === theirs ? 'Both' : 'You') : 'Selected';
    return id === theirs ? 'Opponent' : '';
}

export function arenaPicker(mine, theirs = null, duel = false) {
    const cards = Object.entries(ARENAS)
        .map(
            ([id, name]) => `
        <button type="button" id="arena-${id}" data-arena="${id}" aria-pressed="${id === mine}">
            <img src="./assets/arenas/${id}.jpg" alt="" draggable="false">
            <span class="ap-choice">${choiceLabel(id, mine, theirs, duel)}</span>
            <span class="ap-label">
                <span class="ap-name">${name}</span>
                <span class="ap-terrain">${terrain[id]}</span>
            </span>
        </button>`
        )
        .join('');
    const status =
        !duel || !mine
            ? 'Choose an arena'
            : !theirs
              ? 'Waiting for their choice'
              : !agreedArena(mine, theirs)
                ? 'Choose the same arena'
                : ARENAS[mine];
    return `<div class="ap-picker">
        <div class="ap-heading" role="status">${status}</div>
        <div class="ap-scenes" role="group" aria-label="Arena">${cards}</div>
    </div>`;
}

export function bindArenaPicker(root, choose) {
    const buttons = Array.from(root.querySelectorAll('[data-arena]'));
    for (const [i, button] of buttons.entries()) {
        button.onclick = () => {
            button.focus({ preventScroll: true });
            choose(button.dataset.arena);
        };
        button.onkeydown = (event) => {
            const dir = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
            if (!dir) return;
            event.preventDefault();
            const next = buttons[(i + dir + buttons.length) % buttons.length];
            // Solo can preview immediately. A duel vote requires explicit confirmation.
            if (root.querySelector('#btnEnterTraining')) next.click();
            else next.focus();
        };
    }
}

export function trainingPicker(root, enter) {
    let selected = 'meadow';
    try {
        const saved = localStorage.getItem(remembered);
        if (validArena(saved)) selected = saved;
    } catch {}
    root.innerHTML =
        arenaPicker(selected) + '<button type="button" id="btnEnterTraining">Enter training</button>';
    bindArenaPicker(root, (id) => {
        selected = id;
        for (const card of root.querySelectorAll('[data-arena]')) {
            card.setAttribute('aria-pressed', String(card.dataset.arena === id));
            card.querySelector('.ap-choice').textContent = choiceLabel(card.dataset.arena, id, null, false);
        }
    });
    root.querySelector('#btnEnterTraining').onclick = () => {
        try {
            localStorage.setItem(remembered, selected);
        } catch {}
        enter(null, selected);
    };
}
