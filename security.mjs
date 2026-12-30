// Process-local limits for the single Render instance. Raw IPs, credentials,
// connection handles, names and packet contents never enter security logs.
import { randomBytes } from 'node:crypto';

const MAX_KEYS = 4096;
const LIFETIME = 30000;
const protocol = 'agy-v1';
const grantProtocol = /^grant\.([a-f0-9]{64})$/;

export function securityPolicy() {
    const grants = new Map();
    const buckets = new Map();
    const penalties = new Map();
    let totals = Object.create(null);
    const count = category => { totals[category] = (totals[category] || 0) + 1; };

    function spend(key, max, interval, now) {
        let bucket = buckets.get(key);
        if (!bucket) {
            if (buckets.size >= MAX_KEYS) return false;
            bucket = { tokens: max, updated: now };
            buckets.set(key, bucket);
        }
        bucket.tokens = Math.min(max, bucket.tokens + Math.max(0, now - bucket.updated) * max / interval);
        bucket.updated = now;
        if (bucket.tokens < 1) return false;
        bucket.tokens--;
        return true;
    }

    function blocked(key, now) {
        return (penalties.get(key)?.until ?? 0) > now;
    }

    function penalize(key, threshold, now) {
        let record = penalties.get(key);
        if (!record || now >= record.expires) {
            if (!record && penalties.size >= MAX_KEYS) return;
            record = { strikes: 0, until: 0, expires: now + 300000 };
            penalties.set(key, record);
        }
        if (now < record.until) return;
        record.expires = now + 300000;
        if (++record.strikes < threshold) return;
        const duration = Math.min(300000, 15000 * 2 ** (record.strikes - threshold));
        record.until = now + duration;
        record.expires = record.until + 300000;
        count(threshold === 1 ? 'profile_cooldown' : 'network_cooldown');
    }

    return {
        protocol,
        count,
        issue(owner, network, origin, now) {
            // Give a household more capacity than a single browser. Each
            // player normally needs two grants (menu and arena).
            if (blocked(network, now) || blocked(owner, now) || grants.size >= 1024 ||
                !spend('owner:' + owner, 8, 30000, now) ||
                !spend('net:' + network, 24, 30000, now)) {
                count('admission_limited');
                return null;
            }
            const token = randomBytes(32).toString('hex');
            grants.set(token, { owner, network, origin, expires: now + LIFETIME });
            return token;
        },
        redeem(header, network, origin, now) {
            const offered = (header || '').split(',').map(value => value.trim());
            const proof = offered.length === 2 && offered.includes(protocol)
                ? offered.find(value => value !== protocol) : '';
            const token = grantProtocol.exec(proof)?.[1];
            const grant = grants.get(token);
            // HTTPS and WSS can reach Render through different edge addresses.
            // Enforce the cooldown for both routes without using either as an identity.
            if (!grant || grant.expires <= now || grant.origin !== origin ||
                blocked(grant.network, now) || blocked(network, now) || blocked(grant.owner, now)) {
                count('admission_rejected');
                return null;
            }
            grants.delete(token);
            return grant.owner;
        },
        // Escalate only sustained protocol abuse. A missed hit, jitter,
        // a late round frame or a missed join never incurs a penalty.
        violation(client, reason, weight = 1, now = Date.now()) {
            count(reason);
            const elapsed = Math.max(0, now - (client.lastViolation ?? now));
            client.lastViolation = now;
            client.violations = Math.max(0, (client.violations || 0) - elapsed / 5000) + weight;
            if (client.violations < 5 || client.readyState !== 1) return;
            if (client.sessionOwner) penalize(client.sessionOwner, 1, now);
            if (client.networkHash) penalize(client.networkHash, 6, now);
            count('disconnected');
            client.close();
        },
        sweep(now) {
            for (const [token, item] of grants) if (item.expires <= now) grants.delete(token);
            for (const [key, item] of buckets) if (item.updated + 60000 <= now) buckets.delete(key);
            for (const [key, item] of penalties) if (item.expires <= now) penalties.delete(key);
        },
        report() {
            if (Object.keys(totals).length) console.warn('[security]', JSON.stringify(totals));
            totals = Object.create(null);
        }
    };
}

// A different scope for every seat and round. Never include this in a
// roster, an opponent's packet or a log. Movement has its own sequence.
export function beginRoundFor(client) {
    client.roundId = randomBytes(12).toString('hex');
    client.commandSeq = client.lastClaimFrame = 0;
    client.motionSeq = 0;
    client.motionTime = -1;
    client.lastPoseAt = 0;
    return client.roundId;
}

export function admitAction(client, room, msg, now) {
    if (!client.roundId || msg.round !== client.roundId) return 'late_round';
    if (msg.type === 'state') return 'invalid_frame';
    if (msg.type === 's') {
        if (!Number.isInteger(msg.n)) return 'invalid_frame';
        if (msg.n <= client.motionSeq || msg.t <= client.motionTime) return 'replay';
        return null;
    }
    if (!Number.isSafeInteger(msg.command) || msg.command <= client.commandSeq) return 'replay';
    client.commandSeq = msg.command;
    if (msg.type === 'request_round_reset' || msg.type === 'match_rematch') return null;
    if (!room.validator.roundActive || room.clients.length !== 2 ||
        !client.motionSeq || msg.frame !== client.motionSeq || now - client.lastPoseAt > 350) return 'stale_action';
    if (msg.type === 'hit_claim' || msg.type === 'clash_claim') {
        if (client.lastClaimFrame === msg.frame) return 'duplicate_contact';
        client.lastClaimFrame = msg.frame;
    }
    return null;
}
