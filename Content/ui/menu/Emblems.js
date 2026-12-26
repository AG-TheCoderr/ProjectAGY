// Original, self-contained marks. Only these exact SVGs are accepted on the wire.
function portrait(id, label, sky, sun, drawing) {
    const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
        <defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="#141616"/></linearGradient></defs>
        <path fill="url(#s)" d="M0 0h128v128H0z"/>
        <circle fill="${sun}" cx="66" cy="56" r="43"/>
        <path fill="#f4d99d" opacity=".65" d="M0 37l52-2-18 3 23 1-57 2zM77 68l51-6v9l-68 2 43-5zM9 88l51-3-4 2z"/>
        <path fill="#111416" opacity=".6" d="M0 73l16-7 20 13 29-5 17 6 23-13 23 11v50H0z"/>
        <g fill="#101314">${drawing}</g></svg>`;
    return { id, label, svg: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(art) };
}

export const EMBLEM_PRESETS = [
    portrait('kasa', 'Wandering ronin', '#583024', '#df5434', `
        <path d="M17 128l6-29 22-14 6-10-4-11-4-14 37 1-6 19 2 9 27 15 11 34Z"/>
        <path d="M21 60Q44 46 61 23l6 4 5 8 39 23Q67 68 21 60M52 72Q20 63 0 88q31-14 54-9ZM44 79Q22 82 8 99l38-16ZM95 110 117 86l4 4-21 25Z"/>
        <path fill="#e7b567" d="M25 58 61 29 44 50 61 35 54 49 64 29 65 50 68 35 83 52 73 37 105 57Q62 48 25 58M48 65l24-2-8 4zM41 93l32-14-17 12 22-6-25 14z"/>`),
    portrait('oni', 'Crimson oni', '#381b1a', '#bf3526', `
        <path d="M23 19q16 21 27 16l14-8 14 8q11 5 27-16l-8 29-5 22-8 24-20 15-20-15-8-24-5-22Z"/>
        <path fill="#ffdb90" d="M36 48l24 12-9 2-10-5Zm56 0L68 60l9 2 10-5ZM44 84l1-16 9 13 10-8 10 8 9-13 1 16-13 6-7-5-7 5Z"/>
        <path fill="#bf3526" d="M49 39l15 8 15-8-15 16ZM55 92h18l-9 8Z"/>`),
    portrait('kitsune', 'Snow fox', '#354748', '#97b8b5', `
        <path d="M24 15 54 37h20l30-22-7 40 6 17-39 39-39-39 6-17Z"/>
        <path fill="#ffedc8" d="M31 25 52 45l12-3 12 3 21-20-9 32 6 9-19 8-11 23-11-23-19-8 6-9Z"/>
        <path d="M37 54l21 8-7 5ZM91 54l-21 8 7 5ZM56 85h16l-8 9Z"/>
        <path fill="#ae422e" d="m64 47 5 10-5 15-5-15ZM30 69l20 7-8 2ZM98 69l-20 7 8 2Z"/>`),
    portrait('lotus', 'Lotus', '#584329', '#e6ad54', `
        <path d="M64 17Q42 47 64 81Q86 47 64 17M25 31Q25 70 59 82L46 44ZM103 31Q103 70 69 82L82 44ZM12 62Q24 99 64 88L35 69ZM116 62Q104 99 64 88L93 69ZM34 102l30-11 30 11-30 7Z"/>`),
    portrait('raijin', 'Thunder pass', '#253343', '#acafb6', `
        <path d="M0 100l38-39 13 11 29-29 48 51v34H0Z"/>
        <path fill="#f7dc9e" d="M78 12 49 57h16L47 95l39-52-20 3ZM75 64l6-14 18 21-15-8 6 10-9-14Z"/>`),
    portrait('samurai', 'War helm', '#352723', '#c97d41', `
        <path d="M24 87 37 61Q36 33 64 30Q92 33 91 61l13 26-18-2-22 24-22-24ZM16 13l43 34 5-21 5 21 43-34-19 41H35Z"/>
        <path fill="#ffdfa2" d="M31 36 64 54 97 36 78 58H50ZM37 63l24 8-13 2Zm54 0L67 71l13 2ZM51 86l13-9 13 9-13-3ZM56 92h16l-8 9Z"/>`)
];

// The roster is broadcast to every player. Send a short reference for a built-in mark.
const tokens = new Map(EMBLEM_PRESETS.map(mark => [mark.svg, 'mark:' + mark.id]));
const marks = new Map(EMBLEM_PRESETS.map(mark => ['mark:' + mark.id, mark.svg]));
export function rosterPortrait(src) {
    return tokens.get(src) || src;
}

export function safePortrait(src, fallback = '') {
    if (typeof src !== 'string' || src.length > 12288) return fallback;
    if (marks.has(src)) return marks.get(src);
    if (tokens.has(src)) return src;
    return /^data:image\/(webp|jpeg|jpg|png|gif);base64,[A-Za-z0-9+/=]+$/.test(src) ? src : fallback;
}
