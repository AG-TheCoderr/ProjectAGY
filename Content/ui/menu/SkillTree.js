/**
 * SkillTree.js
 *
 * Extensible data-driven Skill Tree state, persistence, runtime engine sync,
 * and interactive skill tree for Project A.G.Y.
 *
 * Base Level (Tier 0 -> Tier I):
 *   OPERATOR CORE -> mutually exclusive [E] Mobility Fork:
 *     - AIRBORNE REDIRECT ('airborne')
 *     - PHASE TELEPORT    ('teleport')
 */

export const SKILL_TREE_STORAGE_KEY = 'agy_skill_tree_v1';
export const BASE_MOBILITY_IDS = Object.freeze(['airborne', 'teleport']);

// SVG coordinate space (560 x 440) shared 1:1 with percentage-anchored HTML nodes
const TREE_VIEW_W = 560;
const TREE_VIEW_H = 440;

export const SKILL_TREE_NODES = Object.freeze({
    core: Object.freeze({
        id: 'core',
        tier: 0,
        kind: 'root',
        name: 'OPERATOR CORE',
        shortName: 'CORE',
        tag: 'Origin',
        subtitle: 'Always Active',
        accent: '#ff2f2f',
        x: 280,
        y: 68,
        description: 'Equip one movement skill at a time.',
        stats: [
            { label: 'ACTIVE SLOTS', value: '1 MOBILITY' },
            { label: 'BRANCHES', value: '2 UNLOCKED' },
            { label: 'RESPEC COST', value: 'FREE' },
            { label: 'TIER STATUS', value: 'BASE ONLINE' }
        ],
        mechanics: [
            'Choose a branch to switch skills. Your choice saves automatically.',
        ]
    }),
    airborne: Object.freeze({
        id: 'airborne',
        tier: 1,
        kind: 'mobility',
        exclusiveGroup: 'mobility_e',
        loadoutName: 'AirBorne Dash',
        name: 'AIRBORNE REDIRECT',
        shortName: 'AIRBORNE',
        tag: 'Tier I · Mobility',
        subtitle: '2 Charges · Ground Refill',
        accent: '#ffd23f',
        x: 148,
        y: 224,
        description: 'Change direction midair while carrying your speed.',
        stats: [
            { label: 'CHARGES', value: '2 MAX' },
            { label: 'REFILL', value: '0.48s GROUND' },
            { label: 'SPEED CARRY', value: '96% (20–52 m/s)' },
            { label: 'CLIMB CAP', value: '15.5 m/s MAX' }
        ],
        mechanics: [
            'Hold a direction and press [E] to turn in the air.',
            'Land to refill your charges. A redirect also resets your fall distance.',
        ]
    }),
    teleport: Object.freeze({
        id: 'teleport',
        tier: 1,
        kind: 'mobility',
        exclusiveGroup: 'mobility_e',
        loadoutName: 'Phase Step',
        name: 'PHASE TELEPORT',
        shortName: 'TELEPORT',
        tag: 'Tier I · Mobility',
        subtitle: '3 Charges · 2.2s Auto',
        accent: '#2bd9ff',
        x: 412,
        y: 224,
        description: 'Blink a short distance in the direction you move.',
        stats: [
            { label: 'CHARGES', value: '3 MAX' },
            { label: 'RECHARGE', value: '2.2s AUTO' },
            { label: 'BLINK RANGE', value: '6.0 UNITS' },
            { label: 'RECOVERY', value: 'INSTANT SNAP' }
        ],
        mechanics: [
            'Press [E] while moving, or stand still to blink where you aim.',
            'Charges return even in midair.',
        ]
    }),
    airborne_t2: Object.freeze({
        id: 'airborne_t2',
        tier: 2,
        kind: 'locked',
        parentId: 'airborne',
        name: 'AIRBORNE MASTERY',
        shortName: 'TIER II',
        tag: 'Tier II',
        subtitle: 'Coming Soon',
        accent: '#ffd23f',
        x: 148,
        y: 368,
        description: 'This branch extends Airborne Redirect.',
        stats: [
            { label: 'REQUIREMENT', value: 'AIRBORNE TIER I' },
            { label: 'STATUS', value: 'EXPANSION SLOT' }
        ],
        mechanics: []
    }),
    teleport_t2: Object.freeze({
        id: 'teleport_t2',
        tier: 2,
        kind: 'locked',
        parentId: 'teleport',
        name: 'PHASE MASTERY',
        shortName: 'TIER II',
        tag: 'Tier II',
        subtitle: 'Coming Soon',
        accent: '#2bd9ff',
        x: 412,
        y: 368,
        description: 'This branch extends Phase Teleport.',
        stats: [
            { label: 'REQUIREMENT', value: 'TELEPORT TIER I' },
            { label: 'STATUS', value: 'EXPANSION SLOT' }
        ],
        mechanics: []
    })
});

export const SKILL_TREE_EDGES = Object.freeze([
    Object.freeze({ from: 'core', to: 'airborne', kind: 'mobility' }),
    Object.freeze({ from: 'core', to: 'teleport', kind: 'mobility' }),
    Object.freeze({ from: 'airborne', to: 'airborne_t2', kind: 'locked' }),
    Object.freeze({ from: 'teleport', to: 'teleport_t2', kind: 'locked' })
]);

function normalizeMobilityId(id) {
    return id === 'teleport' ? 'teleport' : 'airborne';
}

function getStorage() {
    try {
        if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
    } catch (_) {}
    return null;
}

/**
 * Reads persisted Skill Tree selection, falling back cleanly to legacy agy_customization.
 * Safe in headless Node environments without localStorage.
 */
export function loadSkillTreeState() {
    const storage = getStorage();
    if (storage) {
        try {
            const raw = storage.getItem(SKILL_TREE_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && BASE_MOBILITY_IDS.includes(parsed.activeMobilitySkill)) {
                    return {
                        version: 1,
                        activeMobilitySkill: parsed.activeMobilitySkill,
                        unlockedNodes: Array.isArray(parsed.unlockedNodes) && parsed.unlockedNodes.length
                            ? parsed.unlockedNodes
                            : ['core', 'airborne', 'teleport']
                    };
                }
            }
        } catch (_) {}

        // Migrate from legacy agy_customization if present
        try {
            const legacyRaw = storage.getItem('agy_customization');
            if (legacyRaw) {
                const legacy = JSON.parse(legacyRaw);
                if (legacy && Array.isArray(legacy.loadout)) {
                    if (legacy.loadout.includes('Phase Step') && !legacy.loadout.includes('AirBorne Dash')) {
                        return {
                            version: 1,
                            activeMobilitySkill: 'teleport',
                            unlockedNodes: ['core', 'airborne', 'teleport']
                        };
                    }
                }
            }
        } catch (_) {}
    }

    return {
        version: 1,
        activeMobilitySkill: 'airborne',
        unlockedNodes: ['core', 'airborne', 'teleport']
    };
}

export const skillTreeState = loadSkillTreeState();

export function saveSkillTreeState() {
    const storage = getStorage();
    if (!storage) return;
    try {
        storage.setItem(SKILL_TREE_STORAGE_KEY, JSON.stringify({
            version: 1,
            activeMobilitySkill: skillTreeState.activeMobilitySkill,
            unlockedNodes: skillTreeState.unlockedNodes
        }));
    } catch (_) {}
}

export function getActiveMobilitySkillId() {
    return normalizeMobilityId(skillTreeState.activeMobilitySkill);
}

/**
 * Syncs SkillTree state when legacy Customize loadout or GUI changes the mobility skill.
 * @param {string} skillId - 'airborne' | 'teleport'
 */
export function syncSkillTreeSelection(skillId) {
    const normalized = normalizeMobilityId(skillId);
    skillTreeState.activeMobilitySkill = normalized;
    saveSkillTreeState();
    updateMainMenuSkillBadge();
    return normalized;
}

/**
 * Applies the selected Skill Tree mobility branch to a live Player instance & HUD.
 * @param {Object} [playerOverride]
 */
export function applySkillTreeToActivePlayer(playerOverride = null) {
    const activeId = getActiveMobilitySkillId();
    const player = playerOverride || (typeof window !== 'undefined' ? window.player : null);
    if (!player) return activeId;

    if (player.skills && typeof player.skills.setActiveMobilitySkill === 'function') {
        player.skills.setActiveMobilitySkill(activeId);
    }

    const airSkill = player.skills && typeof player.skills.getSkill === 'function'
        ? player.skills.getSkill('airborne')
        : null;
    if (airSkill) {
        airSkill.activeMobilityChoice = activeId;
    }

    const activeSkill = player.skills && typeof player.skills.getActiveMobilitySkill === 'function'
        ? player.skills.getActiveMobilitySkill()
        : null;
    if (activeSkill && typeof window !== 'undefined' && window.playerHud && typeof window.playerHud.setTeleportCharges === 'function') {
        window.playerHud.setTeleportCharges(activeSkill.charges, activeSkill.maxCharges);
    }
    if (typeof window !== 'undefined' && window.mobileControls && typeof window.mobileControls.updateMobilityLabel === 'function') {
        window.mobileControls.updateMobilityLabel(activeId);
    }

    return activeId;
}

/**
 * Selects & equips one of the base Tier I mobility skills ('airborne' or 'teleport').
 * Mutually exclusive: selecting one automatically switches off the other.
 * @param {string} skillId
 * @param {Object} [options]
 * @returns {{ changed: boolean, activeMobilitySkill: string, node: Object }}
 */
export function selectMobilitySkill(skillId, options = {}) {
    if (!BASE_MOBILITY_IDS.includes(skillId)) {
        return {
            changed: false,
            activeMobilitySkill: getActiveMobilitySkillId(),
            node: SKILL_TREE_NODES[getActiveMobilitySkillId()]
        };
    }

    const prev = getActiveMobilitySkillId();
    const changed = prev !== skillId;
    skillTreeState.activeMobilitySkill = skillId;
    saveSkillTreeState();

    if (typeof options.onSyncLoadout === 'function') {
        options.onSyncLoadout(skillId);
    }

    applySkillTreeToActivePlayer(options.player || null);
    updateMainMenuSkillBadge();

    return {
        changed,
        activeMobilitySkill: skillId,
        node: SKILL_TREE_NODES[skillId]
    };
}

/**
 * Show the equipped branch and its current binding in the main menu.
 */
export function updateMainMenuSkillBadge() {
    if (typeof document === 'undefined') return;
    const sub = document.getElementById('menuSkillTreeSub');
    if (!sub) return;
    const activeId = getActiveMobilitySkillId();
    const node = SKILL_TREE_NODES[activeId];
    if (node) {
        const key = globalThis.window?.keybinds?.Teleport || 'E';
        sub.textContent = key === 'NONE' ? node.name : `[${key}] ${node.name}`;
    }
}

function getNodeIconSvg(id) {
    if (id === 'core') {
        return `<svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2.5 20.5 12 12 21.5 3.5 12Z"/>
            <path d="M12 7.5 16.5 12 12 16.5 7.5 12Z"/>
            <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>
        </svg>`;
    }
    if (id === 'airborne') {
        return `<svg viewBox="0 0 24 24" aria-hidden="true">
            <polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5"/>
            <path d="M8.5 14.5 15.5 9.5M12 9h3.8v3.8"/>
            <path d="M7.5 17.2h9"/>
        </svg>`;
    }
    if (id === 'teleport') {
        return `<svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M13 2.5 5.5 13h5.5l-1.5 8.5L18.5 11H13l0-8.5Z"/>
            <circle cx="5.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/>
            <circle cx="18.5" cy="17.5" r="1.2" fill="currentColor" stroke="none"/>
        </svg>`;
    }
    return `<svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6" y="10.5" width="12" height="9.5" rx="2"/>
        <path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7"/>
        <circle cx="12" cy="15.2" r="1.2" fill="currentColor" stroke="none"/>
    </svg>`;
}

function buildEdgePath(fromNode, toNode) {
    const x1 = fromNode.x;
    const y1 = fromNode.y;
    const x2 = toNode.x;
    const y2 = toNode.y;
    if (Math.abs(x1 - x2) < 1) {
        return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    // Sweep out from the core and land vertically at the selected seal.
    const midY = (y1 + y2) / 2;
    return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

function escapeHtml(raw) {
    return String(raw ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderInspectorHtml(nodeId, activeId, keybindLabel) {
    const node = SKILL_TREE_NODES[nodeId] || SKILL_TREE_NODES[activeId] || SKILL_TREE_NODES.airborne;
    const isMobility = node.kind === 'mobility';
    const isActive = isMobility && node.id === activeId;
    const isLocked = node.kind === 'locked';

    const statsHtml = (node.stats || []).map(st => `
        <div class="st-stat-card">
            <span class="st-stat-label">${escapeHtml(st.label)}</span>
            <b class="st-stat-val">${escapeHtml(st.value)}</b>
        </div>
    `).join('');

    const mechHtml = (node.mechanics || []).map(line => `
        <li>${escapeHtml(line.replace('[E]', `[${keybindLabel}]`))}</li>
    `).join('');

    let actionHtml = '';
    if (isMobility) {
        if (isActive) {
            actionHtml = `
                <button type="button" class="st-equip-btn is-equipped" disabled>
                    ✓ EQUIPPED ON [${escapeHtml(keybindLabel)}]
                </button>
            `;
        } else {
            actionHtml = `
                <button type="button" class="st-equip-btn" data-st-equip="${escapeHtml(node.id)}">
                    SELECT ${escapeHtml(node.shortName)} FOR [${escapeHtml(keybindLabel)}]
                </button>
            `;
        }
    } else if (isLocked) {
        actionHtml = `
            <div class="st-locked-note mono">Tier II is unavailable.</div>
        `;
    } else {
        actionHtml = `
            <div class="st-locked-note mono">Movement key &nbsp; [${escapeHtml(keybindLabel)}]</div>
        `;
    }

    return `
        <div class="st-insp-card" style="--node-accent:${escapeHtml(node.accent)}">
            <div class="st-insp-top">
                <div class="st-insp-icon">${getNodeIconSvg(node.id)}</div>
                <div class="st-insp-head">
                    <div class="st-insp-tag mono">${escapeHtml(node.tag.replace('[E]', `[${keybindLabel}]`))}</div>
                    <h3 class="st-insp-title">${escapeHtml(node.name)}</h3>
                </div>
            </div>
            <p class="st-insp-desc">${escapeHtml(node.description)}</p>
            <div class="st-stat-grid">${statsHtml}</div>
            <ul class="st-mech-list">${mechHtml}</ul>
            <div class="st-insp-footer">${actionHtml}</div>
        </div>
    `;
}

/**
 * Renders the interactive Base Skill Tree into `container` and binds live node selection & inspection.
 * @param {HTMLElement} container
 * @param {Object} [callbacks]
 * @param {Function} [callbacks.getKeybind] - Returns active mobility keybind label (default 'E')
 * @param {Function} [callbacks.onSelectSkill] - Called when active mobility skill changes
 * @param {Function} [callbacks.onSyncLoadout] - Keeps legacy Customize loadout synced
 * @param {Function} [callbacks.onPlayClick] - Optional UI audio trigger
 */
export function renderSkillTreeModal(container, callbacks = {}) {
    if (!container) return;

    const getKeybind = typeof callbacks.getKeybind === 'function'
        ? callbacks.getKeybind
        : () => 'E';

    let inspectedId = getActiveMobilitySkillId();

    const paint = () => {
        const activeId = getActiveMobilitySkillId();
        const keyLabel = String(getKeybind() || 'E').toUpperCase();

        const edgesSvg = SKILL_TREE_EDGES.map(edge => {
            const fromNode = SKILL_TREE_NODES[edge.from];
            const toNode = SKILL_TREE_NODES[edge.to];
            if (!fromNode || !toNode) return '';
            const d = buildEdgePath(fromNode, toNode);
            const isActiveEdge = edge.kind === 'mobility' && edge.to === activeId;
            const isLockedEdge = edge.kind === 'locked';
            const edgeColor = toNode.accent || '#ff2f2f';

            if (isLockedEdge) {
                const parentActive = edge.from === activeId;
                return `<path class="st-edge st-edge-locked ${parentActive ? 'parent-active' : ''}" d="${d}" style="--edge-color:${edgeColor}"/>`;
            }

            return `
                <path class="st-edge ${isActiveEdge ? 'is-active' : 'is-inactive'}" d="${d}" style="--edge-color:${edgeColor}"/>
                ${isActiveEdge ? `<path class="st-edge-flow" d="${d}" style="--edge-color:${edgeColor}"/>` : ''}
            `;
        }).join('');

        const nodesHtml = Object.values(SKILL_TREE_NODES).map(node => {
            const leftPct = ((node.x / TREE_VIEW_W) * 100).toFixed(3);
            const topPct = ((node.y / TREE_VIEW_H) * 100).toFixed(3);
            const isActive = node.kind === 'mobility' && node.id === activeId;
            const isInspected = node.id === inspectedId;
            const classes = [
                'st-node',
                `st-kind-${node.kind}`,
                isActive ? 'is-active' : '',
                isInspected ? 'is-inspected' : ''
            ].filter(Boolean).join(' ');

            let pillText = '';
            if (node.kind === 'root') pillText = 'ORIGIN';
            else if (node.kind === 'mobility') pillText = isActive ? `ACTIVE [${escapeHtml(keyLabel)}]` : 'Select';
            else pillText = 'LOCKED';

            return `
                <button
                    type="button"
                    class="${classes}"
                    data-st-node="${escapeHtml(node.id)}"
                    aria-pressed="${isActive ? 'true' : 'false'}"
                    style="left:${leftPct}%;top:${topPct}%;--node-accent:${escapeHtml(node.accent)}"
                >
                    <span class="st-node-icon">${getNodeIconSvg(node.id)}</span>
                    <span class="st-node-label">${escapeHtml(node.shortName)}</span>
                    ${node.kind === 'mobility' ? `<span class="st-node-sub mono">${escapeHtml(node.subtitle)}</span>` : ''}
                    <span class="st-node-pill mono">${pillText}</span>
                </button>
            `;
        }).join('');

        const keepFocus = container.contains?.(container.ownerDocument?.activeElement);
        container.innerHTML = `
            <div class="st-root">
                <div class="st-shell">
                    <div class="st-canvas-wrap" aria-label="Movement skills">
                        <svg class="st-svg" viewBox="0 0 ${TREE_VIEW_W} ${TREE_VIEW_H}" preserveAspectRatio="none" aria-hidden="true">
                            ${edgesSvg}
                        </svg>
                        <div class="st-nodes-layer">
                            ${nodesHtml}
                        </div>
                    </div>

                    <div class="st-inspector" id="stInspectorPane">
                        ${renderInspectorHtml(inspectedId, activeId, keyLabel)}
                    </div>
                </div>
            </div>
        `;
        if (keepFocus) container.querySelector(`[data-st-node="${inspectedId}"]`)?.focus({ preventScroll: true });
    };

    const handleSelect = (skillId) => {
        const res = selectMobilitySkill(skillId, {
            onSyncLoadout: callbacks.onSyncLoadout
        });
        inspectedId = skillId;
        if (typeof callbacks.onPlayClick === 'function') {
            callbacks.onPlayClick(res.changed ? 'toggleOn' : 'click');
        }
        if (typeof callbacks.onSelectSkill === 'function') {
            callbacks.onSelectSkill(res);
        }
        paint();
    };

    // Delegate click & hover inside this container cleanly
    if (container._stClickHandler) {
        container.removeEventListener('click', container._stClickHandler);
    }
    if (container._stOverHandler) {
        container.removeEventListener('mouseover', container._stOverHandler);
    }

    container._stClickHandler = (e) => {
        const equipBtn = e.target.closest('[data-st-equip]');
        if (equipBtn) {
            handleSelect(equipBtn.dataset.stEquip);
            return;
        }
        const nodeBtn = e.target.closest('[data-st-node]');
        if (!nodeBtn) return;
        const id = nodeBtn.dataset.stNode;
        const node = SKILL_TREE_NODES[id];
        if (!node) return;

        if (node.kind === 'mobility') {
            handleSelect(id);
        } else {
            inspectedId = id;
            if (typeof callbacks.onPlayClick === 'function') callbacks.onPlayClick('click');
            paint();
        }
    };

    container._stOverHandler = (e) => {
        const nodeBtn = e.target.closest('[data-st-node]');
        if (!nodeBtn) return;
        const id = nodeBtn.dataset.stNode;
        if (!id || id === inspectedId || !SKILL_TREE_NODES[id]) return;
        inspectedId = id;
        const inspPane = container.querySelector('#stInspectorPane');
        if (inspPane) {
            inspPane.innerHTML = renderInspectorHtml(inspectedId, getActiveMobilitySkillId(), String(getKeybind() || 'E').toUpperCase());
        }
        container.querySelectorAll('.st-node').forEach(el => {
            el.classList.toggle('is-inspected', el.dataset.stNode === inspectedId);
        });
    };

    container.addEventListener('click', container._stClickHandler);
    container.addEventListener('mouseover', container._stOverHandler);

    paint();
}

/**
 * Detaches delegated Skill Tree listeners from a modal container cleanly.
 * @param {HTMLElement} container
 */
export function disposeSkillTreeModal(container) {
    if (!container) return;
    if (container._stClickHandler) {
        container.removeEventListener('click', container._stClickHandler);
        container._stClickHandler = null;
    }
    if (container._stOverHandler) {
        container.removeEventListener('mouseover', container._stOverHandler);
        container._stOverHandler = null;
    }
}
