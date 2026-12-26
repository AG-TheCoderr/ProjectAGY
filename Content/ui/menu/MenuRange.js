// The input owns the value, focus, hit area and keyboard behavior. Only
// the decorative wake has a lifetime separate from the user's input.
export function rangeStage(input, initialPercent = 0) {
    return `<div class="range-stage" style="--v:${initialPercent}%">
        ${input}
        <span class="rail" aria-hidden="true">
            <span class="trail"></span><span class="fill"></span><span class="knob"></span>
        </span>
    </div>`;
}

const idleTimers = new WeakMap();

export function paintRange(input, interactive = false) {
    const value = input.valueAsNumber;
    const stage = input.parentElement;
    const position = (value - Number(input.min)) * 100 / (Number(input.max) - Number(input.min));
    const previous = parseFloat(stage.style.getPropertyValue('--v'));
    stage.style.setProperty('--v', position + '%');
    const text = (input.step.includes('.') ? value.toFixed(2) : value) + input.dataset.unit;
    input.setAttribute('aria-valuetext', text);
    stage.nextElementSibling.textContent = text;

    if (!interactive || previous === position) return;
    stage.classList.toggle('backward', position < previous);
    stage.classList.add('moving');
    clearTimeout(idleTimers.get(stage));
    idleTimers.set(stage, setTimeout(() => {
        stage.classList.remove('moving');
        idleTimers.delete(stage);
    }, 110));
}
