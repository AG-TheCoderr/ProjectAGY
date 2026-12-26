import { paintRange, rangeStage } from './MenuRange.js';

const edge = 256;
const maxBytes = 8 * 1024 * 1024;

export function portraitEditor() {
    return `<input id="profileFileInput" hidden type="file" accept="image/jpeg,image/png,image/webp">
        <div id="profPhotoDrawer" hidden>
            <div class="portrait-frame"><canvas id="profileCropCanvas" width="${edge}" height="${edge}" tabindex="0"
                aria-label="Portrait preview. Drag or use arrow keys to position."></canvas></div>
            <div class="portrait-tools">
                <h3>Frame portrait</h3>
                <p>Drag to position. Only the crop is shared.</p>
                <div class="prof-zoom-row">
                    <label for="profileZoomRange">Zoom</label>
                    ${rangeStage('<input id="profileZoomRange" type="range" min="1" max="3" step="0.02" value="1" data-unit="×">')}
                    <output for="profileZoomRange">1.00×</output>
                </div>
                <div class="portrait-actions">
                    <button id="btnUsePortrait" class="profile-primary">Use photo</button>
                    <button id="btnResetCropZoom">Reset</button>
                    <button id="btnCancelPortrait">Cancel</button>
                </div>
                <button id="btnRemovePortrait" hidden>Remove photo</button>
            </div>
        </div>`;
}

function thumbnail(canvas) {
    const out = document.createElement('canvas');
    for (const size of [128, 96]) {
        out.width = out.height = size;
        out.getContext('2d').drawImage(canvas, 0, 0, size, size);
        for (const quality of [0.88, 0.73, 0.55, 0.4]) {
            let result = out.toDataURL('image/webp', quality);
            if (!result.startsWith('data:image/webp')) result = out.toDataURL('image/jpeg', quality);
            if (result.length <= 12000) return result;
        }
    }
    throw new Error('Photo too detailed');
}

export function bindPortrait(root, profile, commit, signal) {
    const canvas = root.querySelector('#profileCropCanvas');
    const input = root.querySelector('#profileFileInput');
    const drawer = root.querySelector('#profPhotoDrawer');
    const zoom = root.querySelector('#profileZoomRange');
    const fields = root.querySelector('.profile-fields');
    const error = root.querySelector('#portraitError');
    const remove = root.querySelector('#btnRemovePortrait');
    let image, source, drag;
    let x = 0, y = 0, load = 0;

    function draw() {
        if (!image) return;
        const scale = zoom.valueAsNumber * edge / Math.min(image.width, image.height);
        const w = image.width * scale, h = image.height * scale;
        const dx = (w - edge) / 2, dy = (h - edge) / 2;
        x = Math.max(-dx, Math.min(dx, x));
        y = Math.max(-dy, Math.min(dy, y));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#131411';
        ctx.fillRect(0, 0, edge, edge);
        ctx.drawImage(image, x - dx, y - dy, w, h);
    }

    function close() {
        ++load;
        image = source = drag = null;
        drawer.hidden = true;
        fields.hidden = false;
        error.textContent = '';
        root.querySelector('#btnQuickOpenUpload').focus({ preventScroll: true });
    }

    async function preview(file) {
        const version = ++load;
        error.textContent = '';
        if (file && (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > maxBytes)) {
            error.textContent = 'Choose a PNG, JPEG or WebP up to 8 MB.';
            return;
        }
        try {
            let data = profile.customPhotoSourceDataUrl || profile.customPhotoDataUrl;
            if (file) {
                const original = await createImageBitmap(file);
                try {
                    if (signal.aborted || version !== load) return;
                    const ratio = Math.min(1, 768 / Math.max(original.width, original.height));
                    const copy = document.createElement('canvas');
                    copy.width = Math.max(1, Math.round(original.width * ratio));
                    copy.height = Math.max(1, Math.round(original.height * ratio));
                    copy.getContext('2d').drawImage(original, 0, 0, copy.width, copy.height);
                    data = copy.toDataURL('image/webp', .9);
                    if (!data.startsWith('data:image/webp')) data = copy.toDataURL('image/jpeg', .9);
                } finally { original.close(); }
            }
            if (!/^data:image\/(webp|png|jpeg|jpg);base64,/.test(data)) throw new Error();
            const next = new Image();
            next.src = data;
            await next.decode();
            if (signal.aborted || version !== load) return;
            image = next;
            source = data;
            zoom.value = file ? 1 : profile.cropZoom;
            x = file ? 0 : profile.cropPanX * 2;
            y = file ? 0 : profile.cropPanY * 2;
            paintRange(zoom);
            fields.hidden = true;
            drawer.hidden = false;
            remove.hidden = !!file;
            remove.textContent = 'Remove photo';
            draw();
            canvas.focus({ preventScroll: true });
            drawer.scrollIntoView({ block: 'nearest' });
        } catch {
            if (version === load && !signal.aborted) error.textContent = 'Couldn’t read that image. Try another photo.';
        }
    }

    const choose = () => input.click();
    root.querySelector('#btnTogglePhotoStudio').onclick = () => profile.emblemId === 'custom' ? preview() : choose();
    root.querySelector('#btnQuickOpenUpload').onclick = choose;
    root.querySelector('#btnReframe').onclick = () => preview();
    input.onchange = () => {
        if (input.files[0]) preview(input.files[0]);
        input.value = '';
    };
    root.ondragover = e => e.preventDefault();
    root.ondrop = e => {
        e.preventDefault();
        if (e.dataTransfer.files[0]) preview(e.dataTransfer.files[0]);
    };
    document.addEventListener('paste', e => {
        const file = e.clipboardData?.files?.[0];
        if (file) { e.preventDefault(); preview(file); }
    }, { signal });
    root.querySelector('#btnCancelPortrait').onclick = close;
    remove.onclick = () => {
        if (remove.textContent === 'Remove photo') {
            remove.textContent = 'Confirm removal';
            return;
        }
        commit({ customPhotoDataUrl: '', customPhotoSourceDataUrl: '', cropZoom: 1, cropPanX: 0, cropPanY: 0 });
        close();
    };
    root.querySelector('#btnUsePortrait').onclick = () => {
        if (!image) return;
        try {
            const photo = thumbnail(canvas);
            commit({ customPhotoDataUrl: photo, customPhotoSourceDataUrl: source,
                cropZoom: zoom.valueAsNumber, cropPanX: x / 2, cropPanY: y / 2 });
            close();
        } catch { error.textContent = 'Couldn’t save this portrait. Try a smaller photo.'; }
    };
    root.querySelector('#btnResetCropZoom').onclick = () => {
        x = y = 0;
        zoom.value = 1;
        paintRange(zoom);
        draw();
    };
    zoom.oninput = () => { paintRange(zoom, true); draw(); };
    canvas.onwheel = e => {
        e.preventDefault();
        zoom.value = zoom.valueAsNumber + (e.deltaY < 0 ? .08 : -.08);
        zoom.oninput();
    };
    canvas.onpointerdown = e => {
        if (!e.isPrimary) return;
        drag = { id: e.pointerId, left: e.clientX, top: e.clientY, x, y, scale: edge / canvas.clientWidth };
        canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = e => {
        if (drag?.id !== e.pointerId) return;
        x = drag.x + (e.clientX - drag.left) * drag.scale;
        y = drag.y + (e.clientY - drag.top) * drag.scale;
        draw();
    };
    canvas.onlostpointercapture = () => { drag = null; };
    canvas.onkeydown = e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        x += e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0;
        y += e.key === 'ArrowUp' ? -5 : e.key === 'ArrowDown' ? 5 : 0;
        draw();
    };
    signal.addEventListener('abort', () => { image = source = drag = null; });
}
