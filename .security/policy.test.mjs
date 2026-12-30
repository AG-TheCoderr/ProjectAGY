import test from 'node:test';
import assert from 'node:assert/strict';
import { securityPolicy, beginRoundFor, admitAction } from '../security.mjs';

test('a connection grant is short-lived, single-use and bound to its issuer context', () => {
    const policy = securityPolicy();
    const protocol = () => policy.protocol + ', grant.' + policy.issue('player', 'shared', 'site', 10);
    const grant = protocol();
    assert.equal(policy.redeem(grant, 'shared', 'other', 11), null);
    assert.equal(policy.redeem('agy-v1', 'shared', 'site', 11), null);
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
