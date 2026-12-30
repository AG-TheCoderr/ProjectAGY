import { canonicalName, isGuestName, openNameSession } from '../../network/PlayerNames.js';

let socket = null;
let ready = false;
let handshakeTimer;
let sequence = 0;
const waiting = new Map();
const updates = new EventTarget();
let saving = false;
let acceptName;

export function connectProfile(ws, onName) {
    clearTimeout(handshakeTimer);
    ready = false;
    socket = ws;
    acceptName = onName;
    for (const entry of waiting.values()) entry.finish('offline');
    updates.dispatchEvent(new Event('change'));
    if (!ws || !openNameSession(ws)) return;
    handshakeTimer = setTimeout(() => {
        ready = false;
        updates.dispatchEvent(new Event('change'));
    }, 12000);
}

export function handleNameResponse(msg) {
    const { status, name, requestId } = msg;
    if (!requestId) {
        clearTimeout(handshakeTimer);
        ready = status === 'named' || status === 'guest';
    }
    if ((status === 'named' || status === 'claimed') && canonicalName(name) === name) {
        acceptName(name, true);
    } else if ((status === 'guest' || status === 'offline') && isGuestName(name)) {
        acceptName(name, false);
    }
    waiting.get(requestId)?.finish(status);
    if (!requestId || status === 'claimed') updates.dispatchEvent(new Event('change'));
}

function request(name, save) {
    if (!ready || socket?.readyState !== 1) return Promise.resolve('offline');
    const requestId = ++sequence;
    return new Promise(resolve => {
        const finish = status => {
            clearTimeout(timeout);
            waiting.delete(requestId);
            resolve(status);
        };
        const timeout = setTimeout(() => finish('offline'), 8500);
        waiting.set(requestId, { finish });
        try {
            socket.send(JSON.stringify({ type: save ? 'profile_claim' : 'profile_check', name, requestId }));
        } catch {
            finish('offline');
        }
    });
}

const explanations = {
    invalid: 'Use 3–16 letters, digits, _ or -. Start with a letter or digit.',
    offline: 'Connect to the game server to reserve a name.',
    unavailable: 'Name service unavailable. You can play as a guest.',
    taken: 'Already taken, including capitalization variants. Try another name.',
    busy: 'Finish your duel or leave the queue to rename.',
    slow: 'Too many changes. Try again in a minute.',
    available: 'Available',
    claimed: 'Name saved',
    checking: 'Checking…',
    saving: 'Saving…'
};

// A check is advisory. Only a successful claim changes a player's name.
export function bindNameEditor(form, profile, pool, signal) {
    const input = form.querySelector('input');
    const button = form.querySelector('[type="submit"]');
    const hint = form.querySelector('output');
    const shuffle = form.querySelector('[type="button"]');
    let delay;
    let edit = 0;
    let dirty = false;
    const show = state => {
        hint.dataset.state = state;
        hint.textContent = explanations[state] || state;
        if (profile.hasName && state === 'available') hint.textContent += ' · Renaming releases ' + profile.callsign;
        input.setAttribute('aria-invalid', String(state === 'invalid' || state === 'taken'));
        button.disabled = saving || !ready || !canonicalName(input.value) ||
            canonicalName(input.value) === profile.callsign || ['taken', 'invalid'].includes(state);
        button.textContent = saving ? 'Saving…' : profile.hasName ? 'Rename' : 'Claim name';
        input.readOnly = saving;
        shuffle.disabled = saving;
    };
    const check = () => {
        clearTimeout(delay);
        const version = ++edit;
        const name = canonicalName(input.value);
        if (!ready) return show(socket?.readyState === 1 ? 'unavailable' : 'offline');
        if (saving) return show('saving');
        if (!input.value) return show('3–16 letters, digits, _ or -. Case variants count as the same name.');
        if (!name) {
            show('invalid');
            if (/^guest-/i.test(input.value.trim())) hint.textContent = 'Guest names are reserved.';
            return;
        }
        if (name === profile.callsign) return show('Reserved on this browser');
        show('checking');
        delay = setTimeout(async () => {
            const status = await request(name, false);
            if (version === edit && !signal.aborted) show(status);
        }, 330);
    };
    const refresh = () => {
        if (!dirty) input.value = profile.hasName ? profile.callsign : profile.suggestedName || '';
        check();
    };
    input.addEventListener('input', () => { dirty = true; check(); });
    shuffle.addEventListener('click', () => {
        dirty = true;
        input.value = pool[Math.floor(Math.random() * pool.length)] + Math.floor(Math.random() * 900 + 100);
        input.focus();
        check();
    });
    form.addEventListener('submit', async e => {
        e.preventDefault();
        const name = canonicalName(input.value);
        if (!name || saving || !ready || button.disabled || name === profile.callsign) return;
        clearTimeout(delay);
        ++edit;
        saving = true;
        show('saving');
        const status = await request(name, true);
        saving = false;
        updates.dispatchEvent(new Event('change'));
        if (signal.aborted) return;
        clearTimeout(delay);
        if (status === 'claimed') {
            input.value = name;
            dirty = false;
        }
        show(status === 'offline' && ready ? 'unavailable' : status);
    });
    updates.addEventListener('change', refresh, { signal });
    signal.addEventListener('abort', () => clearTimeout(delay), { once: true });
    refresh();
}
