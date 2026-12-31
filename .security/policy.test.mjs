import test from 'node:test';
import assert from 'node:assert/strict';
import { securityPolicy, beginRoundFor, admitAction } from '../security.mjs';

test('a connection grant is short-lived, single-use and bound to its issuer context', () => {
    const policy = securityPolicy();
    const protocol = () => policy.protocol + ', grant.' + policy.issue('player', 'shared', 'site', 10);
    const grant = protocol();
    assert.equal(policy.redeem(grant, 'shared', 'other', 11), null);
    assert.equal(policy.protocol, 'agy-v2');
    assert.equal(policy.redeem('agy-v1, grant.' + policy.issue('stale', 'shared', 'site', 10), 'shared', 'site', 11), null);
    assert.equal(policy.redeem('agy-v2', 'shared', 'site', 11), null);
    assert.equal(policy.redeem(grant, 'other-edge', 'site', 13), 'player');
    assert.equal(policy.redeem(grant, 'shared', 'site', 13), null);
    assert.equal(policy.redeem(protocol(), 'shared', 'site', 30010), null);
    const reordered = protocol().split(', ').reverse().join(',');
    assert.equal(policy.redeem(reordered, 'shared', 'site', 99), 'player');
    policy.sweep(60011);
    assert.ok(policy.issue('player', 'shared', 'site', 60012));
});

test('admission budgets refill and a single profile cooldown leaves other players online', () => {
    const policy = securityPolicy();
    const client = { sessionOwner: 'player', networkHash: 'shared', readyState: 1, close() { this.readyState = 3; } };
    const issue = (who, t) => policy.issue(who, 'shared', 'site', t);
    for (let i = 0; i < 8; i++) assert.ok(issue('player', 1));
    assert.equal(issue('player', 1), null);
    assert.ok(issue('player', 5000));
    for (let i = 0; i < 5; i++) policy.violation(client, 'invalid_packet', 1, 6000);
    assert.equal(client.readyState, 3);
    assert.equal(issue('player', 7000), null);
    assert.ok(issue('friend', 7000));
    assert.ok(issue('player', 22000));
});

test('commands require live poses and cannot carry across rounds', () => {
    const room = { validator: { roundActive: true }, clients: [{}, {}] };
    const client = {};
    const cmd = { type: 'teleport', command: 1, frame: 2, round: beginRoundFor(client) };
    client.motionSeq = 2;
    client.lastPoseAt = 90;
    assert.equal(admitAction(client, room, cmd, 100), null);
    assert.equal(admitAction(client, room, cmd, 101), 'replay');
    assert.equal(admitAction(client, room, { ...cmd, command: 2 }, 600), 'stale_action');
    beginRoundFor(client);
    assert.equal(admitAction(client, room, cmd, 610), 'late_round');
    assert.equal(client.commandSeq, 0);
});

test('scythe compact poses have a distinct bounded weapon flag', async () => {
    const { createReusableStateObject, packCompactState, unpackCompactState } = await import('../Content/network/NetworkProtocol.js');
    const { validCompactState } = await import('../Content/network/PacketPolicy.js');
    const state = Object.assign(createReusableStateObject(), { hasSword: false, scythe: true, tpMove: 'reap_throw', tpSeq: 1 });
    const packed = packCompactState(state);
    assert.ok(validCompactState(packed));
    assert.ok(unpackCompactState(packed).scythe);
    for (const mask of [128, 16384, 32768, 65536, 262144]) {
        const mixed = packed.slice();
        mixed[25] |= mask;
        assert.equal(validCompactState(mixed), false);
    }
    const phase = packed.slice();
    phase[29] = 1.1;
    assert.equal(validCompactState(phase), false);
});

test('production serves only the reviewed game and admits both approved origins', async t => {
    const { spawn } = await import('node:child_process');
    const { request } = await import('node:http');
    const { readFileSync } = await import('node:fs');
    const { randomBytes } = await import('node:crypto');
    const child = spawn(process.execPath, ['server.js'], {
        env: { NODE_ENV: 'production', AGY_LOOPBACK: '1', PORT: '0',
            ALLOWED_ORIGINS: 'https://ag-thecoderr.github.io' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    t.after(() => child.kill());
    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Local production startup timed out')), 5000);
        child.stdout.on('data', bytes => {
            const match = /Loopback server ready on port (\d+)/.exec(bytes.toString());
            if (match) { clearTimeout(timer); resolve(match[1]); }
        });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', () => { clearTimeout(timer); reject(Error('Local production exited')); });
    });
    const root = 'http://127.0.0.1:' + port;
    const get = (path, opts = {}) => fetch(root + path, { redirect: 'manual', ...opts, signal: AbortSignal.timeout(5000) });
    const launch = await get('/');
    assert.equal(launch.status, 302);
    assert.equal(launch.headers.get('location'), '/Content/index.html');
    const game = await get('/Content/index.html');
    assert.equal(game.status, 200);
    assert.ok(game.headers.get('content-security-policy').includes("script-src 'self'"));
    assert.ok(game.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert.equal(game.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await game.arrayBuffer()), readFileSync('Content/index.html'));
    const melee = await get('/Content/gameplay/player/weapons/MeleeAssist.js?v=2026123101');
    assert.equal(melee.status, 200);
    assert.deepEqual(Buffer.from(await melee.arrayBuffer()), readFileSync('Content/gameplay/player/weapons/MeleeAssist.js'));
    const wasm = await get('/Content/vendor/rapier_wasm3d_bg.wasm', { method: 'HEAD' });
    assert.equal(wasm.status, 200);
    assert.equal(wasm.headers.get('content-type'), 'application/wasm');
    for (const path of ['/server.js', '/security.mjs', '/.security/public-files.json',
        '/Content/tests/test.mjs', '/Content/%2e%2e/server.js', '/engine/Startup.js', '/Content/engine/Unknown.js']) {
        const response = await get(path);
        assert.ok([403,404].includes(response.status), path);
    }
    for (const origin of ['https://ag-thecoderr.github.io', 'https://projectagy-server.onrender.com', 'https://other.example']) {
        const response = await get('/session', { method: 'POST', headers: {
            Origin: origin, Authorization: 'Bearer ' + randomBytes(32).toString('hex')
        } });
        if (origin === 'https://other.example') assert.equal(response.status, 403);
        else {
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('access-control-allow-origin'), origin);
            const { grant } = await response.json();
            assert.match(grant, /^[a-f0-9]{64}$/);
            const protocol = origin.includes('github.io') ? 'agy-v1' : 'agy-v2';
            const status = await new Promise((resolve, reject) => {
                const req = request(root + '/', { headers: {
                    Origin: origin, Upgrade: 'websocket', Connection: 'Upgrade',
                    'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
                    'Sec-WebSocket-Protocol': protocol + ', grant.' + grant
                } });
                req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
                req.on('response', res => { res.resume(); resolve(res.statusCode); });
                req.on('error', reject);
                req.setTimeout(5000, () => req.destroy(Error('Upgrade timed out')));
                req.end();
            });
            assert.equal(status, protocol === 'agy-v1' ? 401 : 101);
        }
    }
});
