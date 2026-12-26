// Shared by the solo HUD and both sides of the duel. Only pass static IDs and labels.
export function healthStroke(id, label) {
    return `<div class="vitality" id="${id}" role="meter" aria-label="${label}"
                 aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">
        <div class="hp-track" aria-hidden="true">
            <span class="hp-trail"></span><span class="hp-ink"></span>
        </div>
    </div>`;
}

// The parent clips a fixed-size stroke. Only the two layers inside it scale.
// A fresh spawn, health correction upwards or heal cancels any outstanding trail.
export function paintHealth(meter, current, max, previous) {
    const fraction = Math.min(1, Math.max(0, current / Math.max(1, max)));
    if (fraction !== previous) {
        meter.classList.toggle('hurt', fraction < previous);
        meter.classList.toggle('critical', fraction > 0 && fraction <= 0.25);
        meter.setAttribute('aria-valuenow', Math.round(fraction * 100));
        meter.style.setProperty('--remaining', fraction);
    }
    return fraction;
}
