// Check the staged Git objects or an exact commit, even if the working
// directory has changed since staging. Render checks its build directory.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { isGameAsset } from '../release-files.mjs';

const rootFiles = new Set([
    '.gitignore', '.nojekyll', 'README.md', 'SECURITY.md', 'LICENSE', 'index.html',
    'package.json', 'render.yaml', 'server.js', 'name-registry.mjs', 'security.mjs', 'release-files.mjs',
    '.githooks/pre-commit', '.githooks/pre-push', '.github/dependabot.yml',
    '.github/workflows/release-check.yml', '.security/check.mjs', '.security/policy.test.mjs', '.security/verify-deployment.mjs',
    '.security/public-files.json', '.security/vendor/package.json', '.security/vendor/package-lock.json'
]);
const secret = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(?:gh[pousr]_|github_pat_|sk-proj-|AIza|xox[baprs]-|AKIA|ASIA)[A-Za-z0-9_-]{16,}/,
    /eyJ[\w-]{10,}\.[\w-]{8,}\.[\w-]{10,}/,
    /(?:password|secret|token|api[_-]?key|access[_-]?key|authorization|private[_-]?key)["']?\s*[:=]\s*["'\x60][^"'\n\x60]{8,}["'\x60]/i,
    /(?:password|secret|token|api[_-]?key)\s*[:=]\s*[\w/+.-]{16,}\s*$/im,
    /(?:https?|libsql|postgres(?:ql)?|mysql|redis):\/\/[^\s/@:]+:[^\s/@]+@/i
];
const privateFeature = /\badmin\b|admin(?:Panel|Mode|Controls)|DebugOverlay|SwordTrailDebug|_checkDevFastBoot|\bnew\s+GUI\s*\(|\.addFolder\s*\(|dat\.gui|lil-gui|PeerJS|RTCPeerConnection|agy_mp_server_url|AGY_SERVER_URL|\bLab\/|(?:isFreeCam|isTuningGuiOpen|enableDevGui|enablePhysicsDebug|devMode)\s*[:=]\s*(?!false\b)[^\s=]|toggleFreeCam|godMode|devConsole/i;
const forbiddenPath = /(?:^|\/)(?:admin|private|debug|devtools|devgui|lab|tests?|freecam|peerlobby|secrets?|node_modules)(?:\b|[A-Z_])|\.env(?:\.|$)/;
function digest(bytes, pin) {
    // Forty-character entries are the reviewed Git blob IDs. New entries
    // can also use SHA-256 over the exact file bytes.
    if (pin.length === 40) return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    return createHash('sha256').update(bytes).digest('hex');
}
function stop(reason, file) {
    throw Error('Release blocked — ' + reason + (file ? ' in ' + file : ''));
}
function check(files) {
    const data = file => files.get(file) ?? stop('missing reviewed file', file);
    const json = file => JSON.parse(data(file).toString());
    const { source, digests } = json('.security/public-files.json');
    const known = new Set(source);
    for (const file of [...source, ...Object.keys(digests)]) data(file);
    for (const [file, bytes] of files) {
        const game = file.startsWith('Content/');
        if (!rootFiles.has(file) && !(game && isGameAsset(file.slice(8)) &&
            (known.has(file) || Object.hasOwn(digests, file)))) stop('unreviewed path');
        if (game && forbiddenPath.test(file)) stop('private path');
        if (Object.hasOwn(digests, file) && digest(bytes, digests[file]) !== digests[file]) stop('asset or dependency changed', file);
        if (file.startsWith('Content/vendor/') || /\.(?:glb|png|jpg|webp|woff2|wav|wasm)$/.test(file)) continue;
        const text = bytes.toString();
        if (secret.some(rule => rule.test(text))) stop('possible credential', file);
        if ((game || file === 'index.html') && privateFeature.test(text)) stop('private control', file);
    }
    const pkg = json('package.json');
    for (const section of ['dependencies','devDependencies','optionalDependencies','peerDependencies']) {
        if (Object.keys(pkg[section] || {}).length) stop('unreviewed server dependency');
    }
    const html = data('Content/index.html').toString();
    const scripts = [...html.matchAll(/<script type="(?:importmap|module)">([\s\S]*?)<\/script>/g)];
    if (scripts.length !== 2) stop('unexpected entry scripts');
    for (const [, body] of scripts) {
        const digest = createHash('sha256').update(body).digest('base64');
        if (!html.includes("'sha256-" + digest + "'")) stop('stale entry script integrity');
    }
    console.log('Public release policy passed for ' + files.size + ' files.');
}

function git(args, input) {
    return execFileSync('git', args, { input, maxBuffer: 96 * 1024 * 1024 });
}
function snapshot(ref) {
    const entries = git(ref ? ['ls-tree', '-r', '-z', ref] : ['ls-files', '--stage', '-z'])
        .toString().split('\0').filter(Boolean);
    const names = [], ids = [];
    for (const entry of entries) {
        const [meta, name] = entry.split('\t');
        const [mode, kind, value] = meta.split(' ');
        if (!/^100(644|755)$/.test(mode) || !name || entry.split('\t').length !== 2 ||
            (ref ? kind !== 'blob' : value !== '0')) stop('unsafe or unresolved entry');
        names.push(name);
        ids.push(ref ? value : kind);
    }
    const blobs = git(['cat-file', '--batch'], ids.join('\n') + '\n');
    const files = new Map();
    let offset = 0;
    for (const [i, name] of names.entries()) {
        const end = blobs.indexOf(10, offset);
        const [oid, type, size] = blobs.toString('ascii', offset, end).split(' ');
        if (oid !== ids[i] || type !== 'blob' || !Number.isSafeInteger(Number(size))) stop('unreadable blob');
        offset = end + 1;
        files.set(name, blobs.subarray(offset, offset + Number(size)));
        offset += Number(size) + 1;
    }
    return files;
}
function walk(dir = '', files = new Map()) {
    for (const entry of readdirSync(dir || '.', { withFileTypes: true })) {
        if (!dir && ['.git', 'node_modules'].includes(entry.name)) continue;
        const file = dir + entry.name;
        if (entry.isDirectory()) walk(file + '/', files);
        else if (entry.isFile()) files.set(file, readFileSync(file));
        else stop('symlink or special file');
    }
    return files;
}
try {
    const mode = process.argv[2];
    if (mode === '--staged') check(snapshot());
    else if (mode === '--push') {
        const checked = new Set();
        for (const line of readFileSync(0,'utf8').trim().split('\n').filter(Boolean)) {
            const [, tip,, remote] = line.split(' ');
            if (/^0+$/.test(tip)) continue;
            const base = /^0+$/.test(remote) ? '5b673eed5b25d13481eb4db231f3f99d43a9c481' : remote;
            const commits = git(['rev-list', tip, '^' + base]).toString().trim().split('\n').filter(Boolean);
            for (const revision of [tip, ...commits]) {
                if (checked.has(revision)) continue;
                check(snapshot(revision));
                checked.add(revision);
            }
        }
    } else check(walk());
} catch (error) {
    console.error(error.message.startsWith('Release blocked') ? error.message : 'Release blocked — could not verify files.');
    process.exitCode = 1;
}
