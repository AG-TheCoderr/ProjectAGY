/**
 * SkillTree.js
 *
 * Extensible data-driven Skill Tree state, persistence, runtime engine sync,
 * and interactive cyber-constellation renderer for Project A.G.Y.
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
        tag: 'TIER 0 · ORIGIN NODE',
        subtitle: 'Always Active',
        accent: '#ff2f2f',
        x: 280,
        y: 68,
        description: 'Foundational cyber-duelist neural link. Channels kinetic energy into one active Tier I Mobility Branch bound to your mobility key.',
        stats: [
            { label: 'ACTIVE SLOTS', value: '1 MOBILITY' },
            { label: 'BRANCHES', value: '2 UNLOCKED' },
            { label: 'RESPEC COST', value: 'FREE' },
            { label: 'TIER STATUS', value: 'BASE ONLINE' }
        ],
        mechanics: [
            'Select either AirBorne Redirect or Phase Teleport below to bind it to your mobility slot.',
            'Switching branches is instant, persists across sessions, and updates HUD charges automatically.',
            'Additional Tier II specialization nodes will branch downward from your chosen mobility path.'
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
        tag: 'TIER I · MOBILITY [E] · EXCLUSIVE',
        subtitle: '2 Charges · Ground Refill',
        accent: '#ffd23f',
        x: 148,
        y: 224,
        description: 'Manifests a fractured golden crystal deflector under your boot to redirect your earned 3D momentum vector without flying.',
        stats: [
            { label: 'CHARGES', value: '2 MAX' },
            { label: 'REFILL', value: '0.48s GROUND' },
            { label: 'SPEED CARRY', value: '96% (20–52 m/s)' },
            { label: 'CLIMB CAP', value: '15.5 m/s MAX' }
        ],
        mechanics: [
            'WASD + Camera Hybrid: hold A/D/S + [E] to snap-bank sideways or back while keeping crosshair on target.',
            'Ground-Only Refill: blocks infinite sky-chaining while recharging fast (0.48s/charge) upon touchdown.',
            'Deflection-Normal Crystal Plate: spawns flush to your kicking boot and resets fall height to save lethal drops.'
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
        tag: 'TIER I · MOBILITY [E] · EXCLUSIVE',
        subtitle: '3 Charges · 2.2s Auto',
        accent: '#2bd9ff',
        x: 412,
        y: 224,
        description: 'Instant short-range spatial blink that slips directly through incoming blade arcs and repositions in a flash of sunset afterimages.',
        stats: [
            { label: 'CHARGES', value: '3 MAX' },
            { label: 'RECHARGE', value: '2.2s AUTO' },
            { label: 'BLINK RANGE', value: '6.0 UNITS' },
            { label: 'RECOVERY', value: 'INSTANT SNAP' }
        ],
        mechanics: [
            'Directional Spatial Blink: teleports instantly along your movement or camera vector with collision-safe arrival raycast.',
            'Progressive 3-Charge Pool: automatically regenerates charges anywhere (grounded or mid-air) every 2.2 seconds.',
            'Afterimage Distortion: leaves additive sunset ghost silhouettes and triggers anamorphic warp FOV snap.'
        ]
    }),
    airborne_t2: Object.freeze({
        id: 'airborne_t2',
        tier: 2,
        kind: 'locked',
        parentId: 'airborne',
        name: 'AIRBORNE MASTERY',
        shortName: 'TIER II',
        tag: 'TIER II · EXPANSION SOCKET',
        subtitle: 'Coming Soon',
        accent: '#ffd23f',
        x: 148,
        y: 368,
        description: 'Reserved Tier II specialization slot branching from AirBorne Redirect (e.g., Vector Skim vs. Meteor Breaker).',
        stats: [
            { label: 'REQUIREMENT', value: 'AIRBORNE TIER I' },
            { label: 'STATUS', value: 'EXPANSION SLOT' }
        ],
        mechanics: [
            'Future specialization upgrades for AirBorne Redirect will unlock here.'
        ]
    }),
    teleport_t2: Object.freeze({
        id: 'teleport_t2',
        tier: 2,
        kind: 'locked',
        parentId: 'teleport',
        name: 'PHASE MASTERY',
        shortName: 'TIER II',
        tag: 'TIER II · EXPANSION SOCKET',
        subtitle: 'Coming Soon',
        accent: '#2bd9ff',
        x: 412,
        y: 368,
        description: 'Reserved Tier II specialization slot branching from Phase Teleport (e.g., Echo Strike vs. Extended Blink).',
        stats: [
            { label: 'REQUIREMENT', value: 'TELEPORT TIER I' },
            { label: 'STATUS', value: 'EXPANSION SLOT' }
        ],
        mechanics: [
            'Future specialization upgrades for Phase Teleport will unlock here.'
        ]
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
 * Updates the Main Menu SKILL TREE button subtitle so the active [E] branch is visible at a glance.
 */
export function updateMainMenuSkillBadge() {
    if (typeof document === 'undefined') return;
    const sub = document.getElementById('menuSkillTreeSub');
    if (!sub) return;
    const activeId = getActiveMobilitySkillId();
    const node = SKILL_TREE_NODES[activeId];
    if (node) {
        sub.textContent = `Active [E]: ${node.name}`;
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
    // Crisp cyber-circuit routed path from origin core out to branch node
    const midY = Math.round(y1 + (y2 - y1) * 0.44);
    return `M ${x1} ${y1} L ${x1} ${midY} L ${x2} ${midY} L ${x2} ${y2}`;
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

    let statusBadge = 'ORIGIN CORE';
    let statusClass = 'core';
    if (isActive) {
        statusBadge = `EQUIPPED [${escapeHtml(keybindLabel)}]`;
        statusClass = 'active';
    } else if (isMobility) {
        statusBadge = 'READY TO EQUIP';
        statusClass = 'available';
    } else if (isLocked) {
        statusBadge = 'LOCKED · COMING SOON';
        statusClass = 'locked';
    }

    const statsHtml = (node.stats || []).map(st => `
        <div class="st-stat-card">
            <span class="st-stat-label">${escapeHtml(st.label)}</span>
            <b class="st-stat-val">${escapeHtml(st.value)}</b>
        </div>
    `).join('');

    const mechHtml = (node.mechanics || []).map(line => `
        <li>${escapeHtml(line)}</li>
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
            <div class="st-locked-note mono">BASE LEVEL ACTIVE · TIER II BRANCHES UNLOCK IN NEXT UPDATE</div>
        `;
    } else {
        actionHtml = `
            <div class="st-locked-note mono">CLICK AIRBORNE OR TELEPORT ON THE TREE TO SWITCH [${escapeHtml(keybindLabel)}]</div>
        `;
    }

    return `
        <div class="st-insp-card" style="--node-accent:${escapeHtml(node.accent)}">
            <div class="st-insp-top">
                <div class="st-insp-icon">${getNodeIconSvg(node.id)}</div>
                <div class="st-insp-head">
                    <div class="st-insp-tag mono">${escapeHtml(node.tag)}</div>
                    <h3 class="st-insp-title">${escapeHtml(node.name)}</h3>
                </div>
            </div>
            <div class="st-status-pill ${statusClass} mono">${statusBadge}</div>
            <p class="st-insp-desc">${escapeHtml(node.description)}</p>
            <div class="st-stat-grid">${statsHtml}</div>
            <div class="st-mech-head mono">TACTICAL MECHANICS</div>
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
        const activeNode = SKILL_TREE_NODES[activeId] || SKILL_TREE_NODES.airborne;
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
            else if (node.kind === 'mobility') pillText = isActive ? `ACTIVE [${escapeHtml(keyLabel)}]` : 'CLICK TO SELECT';
            else pillText = 'LOCKED';

            return `
                <button
                    type="button"
                    class="${classes}"
                    data-st-node="${escapeHtml(node.id)}"
                    aria-pressed="${isActive ? 'true' : 'false'}"
                    style="left:${leftPct}%;top:${topPct}%;--node-accent:${escapeHtml(node.accent)}"
                >
                    <span class="st-node-ring" aria-hidden="true"></span>
                    <span class="st-node-icon">${getNodeIconSvg(node.id)}</span>
                    <span class="st-node-label">${escapeHtml(node.shortName)}</span>
                    ${node.kind === 'mobility' ? `<span class="st-node-sub mono">${escapeHtml(node.subtitle)}</span>` : ''}
                    <span class="st-node-pill mono">${pillText}</span>
                </button>
            `;
        }).join('');

        container.innerHTML = `
            <div class="st-root">
                <div class="st-topbar">
                    <div class="st-top-meta">
                        <span class="st-tier-chip mono">BASE TIER · LEVEL I</span>
                        <span class="st-top-hint">Select your active <kbd>${escapeHtml(keyLabel)}</kbd> mobility branch — only one Tier I path can be active.</span>
                    </div>
                    <div class="st-active-badge" style="--node-accent:${escapeHtml(activeNode.accent)}">
                        <span class="st-active-dot"></span>
                        <span class="mono">ACTIVE [${escapeHtml(keyLabel)}]:</span>
                        <strong>${escapeHtml(activeNode.name)}</strong>
                    </div>
                </div>

                <div class="st-shell">
                    <div class="st-canvas-wrap" aria-label="Skill Tree Constellation">
                        <div class="st-grid-bg" aria-hidden="true"></div>
                        <svg class="st-svg" viewBox="0 0 ${TREE_VIEW_W} ${TREE_VIEW_H}" preserveAspectRatio="none" aria-hidden="true">
                            ${edgesSvg}
                        </svg>
                        <div class="st-fork-divider mono" aria-hidden="true">
                            <span>◀</span>
                            <b>OR</b>
                            <span>▶</span>
                        </div>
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
