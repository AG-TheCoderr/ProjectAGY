// Smoke-test this repository's two public deployments after a release.
// No persistent credentials are required. Never print a session or a roster.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { request } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';

const origin = 'https://ag-thecoderr.github.io';
const server = 'https://projectagy-server.onrender.com';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const revision = process.env.GITHUB_SHA ?? version;
const timeout = () => AbortSignal.timeout(15000);
const assets = [
    "Content/index.html",
    "Content/engine/arenas/sky/ShrineLayout.js",
    "Content/engine/arenas/sky/SkyShrine.js",
    "Content/engine/arenas/sky/Wakes.js",
    "Content/engine/arenas/sky/WaterContacts.js",
    "Content/engine/arenas/sky/garden.js",
    "Content/engine/arenas/sky/particles.js",
    "Content/engine/arenas/sky/water.js",
    "Content/engine/particles/effects/MotionParticles.js",
    "Content/engine/rendering/CombatEffects.js",
    "Content/gameplay/enemies/BasicMob.js",
    "Content/gameplay/player/abilities/swordTrail/SwordTrailConfig.js",
    "Content/gameplay/player/abilities/swordTrail/SwordTrailController.js",
    "Content/gameplay/player/abilities/swordTrail/SwordTrailMaterial.js",
    "Content/gameplay/player/abilities/swordTrail/SwordTrailSampler.js",
    "Content/gameplay/player/abilities/swordTrail/shaders/swordTrail.frag.glsl",
    "Content/gameplay/player/body/skeleton/RoninStrips.js",
    "Content/gameplay/player/weapons/ArrowPool.js",
    "Content/gameplay/player/weapons/WeaponManager.js",
    "Content/main.js",
    "Content/engine/GameEngine.js",
    "Content/engine/rendering/VisualManager.js",
    "Content/gameplay/player/body/skeleton/RoninSkin.js",
    "Content/gameplay/player/body/animation/ProceduralAnimator.js",
    "Content/gameplay/player/input/InputController.js",
    "Content/network/PlayerNames.js",
    "Content/network/NetworkManager.js",
    "Content/ui/menu/MenuController.js",
    "Content/ui/menu/ProfileStudio.js",
    "Content/ui/menu/ProfileName.js",
    "Content/gameplay/player/weapons/BowWeapon.js",
    "Content/gameplay/player/weapons/YumiRig.js",
    "Content/gameplay/player/weapons/ScytheWeapon.js",
    "Content/gameplay/player/weapons/ScytheRig.js",
    "Content/network/ScytheFlight.js",
    "Content/network/NetworkProtocol.js",
    "Content/network/PacketPolicy.js",
    "Content/network/StrikeReferee.js",
    "Content/gameplay/player/abilities/Slash.js",
    "Content/gameplay/player/body/ActionCoordinator.js",
    "Content/gameplay/player/body/CameraMotion.js",
    "Content/gameplay/player/body/CameraResponse.js",
    "Content/gameplay/player/body/CameraSystem.js",
    "Content/gameplay/player/body/DuelStep.js",
    "Content/gameplay/player/body/PlayerBody.js",
    "Content/gameplay/player/body/animation/CombatFlow.js",
    "Content/gameplay/player/body/animation/UnarmedBlend.js",
    "Content/gameplay/player/body/animation/UnarmedPose.js",
    "Content/gameplay/player/body/ik/FootIK.js",
    "Content/gameplay/player/body/physics/CharacterPhysics.js",
    "Content/gameplay/player/body/physics/GroundSensor.js",
    "Content/gameplay/player/weapons/ScythePose.js",
    "Content/gameplay/player/weapons/SwordWeapon.js",
    "Content/gameplay/player/weapons/UnarmedWeapon.js",
    "Content/network/CombatValidator.js",
    "Content/network/RemotePlayer.js",
    "Content/network/Strikes.js",
    "Content/gameplay/player/weapons/MeleeAssist.js"
];

async function matches(file, base = origin + '/ProjectAGY') {
    const res = await fetch(base + '/' + file + '?release=' + revision, {
        signal: timeout(), redirect: 'error', cache: 'no-store'
    });
    return res.ok && readFileSync(file).equals(Buffer.from(await res.arrayBuffer()));
}

async function checkConnection(clientOrigin = origin, protocol = 'agy-v2') {
    const res = await fetch(server + '/session', {
        method: 'POST', headers: { Origin: clientOrigin, Authorization: 'Bearer ' + randomBytes(32).toString('hex') },
        signal: timeout(), redirect: 'error'
    });
    console.log("Session response", res.status, "CORS", res.headers.get("access-control-allow-origin") === clientOrigin);
    if (!res.ok || res.headers.get('access-control-allow-origin') !== clientOrigin) return false;
    const { grant } = await res.json();
    if (!/^[a-f0-9]{64}$/.test(grant)) return false;
    return new Promise(resolve => {
        const req = request(server + '/', {
            signal: timeout(), headers: {
                Origin: clientOrigin, Upgrade: 'websocket', Connection: 'Upgrade',
                'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
                'Sec-WebSocket-Protocol': protocol + ', grant.' + grant
            }
        });
        req.on('upgrade', (response, socket) => {
            console.log("Server upgraded connection", response.statusCode, "Protocol selected", response.headers['sec-websocket-protocol'] === protocol);
            socket.destroy();
            resolve(protocol === 'agy-v2' && response.statusCode === 101 && response.headers['sec-websocket-protocol'] === protocol);
        });
        req.on('response', response => { console.log('Socket upgrade status',response.statusCode); response.resume(); resolve(protocol === 'agy-v1' && response.statusCode === 401); });
        req.on('error', error => { console.log("WebSocket error",error.code); resolve(false); });
        req.end();
    });
}

let ready = false;
for (let attempt = 0; attempt < 13; attempt++) {
    if (attempt) await wait(10000);
    try {
        const health = await fetch(server + '/health?release=' + revision + '&attempt=' + attempt, {
            headers: { Origin: origin }, signal: timeout(), redirect: 'error', cache: 'no-store'
        });
        const current = health.ok && (await health.json()).version === version;
        const page = await matches(assets[0]);
        console.log('Expected version', version, 'Render current', current, 'Pages current', page);
        if (!current || !page) continue;
        const results = await Promise.all(assets.slice(1).map(file => matches(file)));
        if (!results.every(Boolean)) continue;
        console.log('Pages matches all', assets.length, 'checked game files');
        const response = await fetch(server + '/Content/index.html', {
            signal: timeout(), redirect: 'manual', cache: 'no-store'
        });
        const policy = response.headers.get('content-security-policy') || '';
        if (response.status !== 200 || !policy.includes("script-src 'self'") ||
            !policy.includes("frame-ancestors 'none'") ||
            !readFileSync(assets[0]).equals(Buffer.from(await response.arrayBuffer()))) continue;
        const launch = await fetch(server + '/', { signal: timeout(), redirect: 'manual', cache: 'no-store' });
        if (launch.status !== 302 || launch.headers.get('location') !== '/Content/index.html') continue;
        const renderAssets = await Promise.all(assets.slice(1).map(file => matches(file, server)));
        if (!renderAssets.every(Boolean)) continue;
        const forbidden = await Promise.all(['/server.js', '/security.mjs', '/.security/public-files.json', '/Content/tests/test.mjs', '/Content/%2e%2e/server.js'].map(async path =>
            (await fetch(server + path, { signal: timeout(), redirect: 'manual', cache: 'no-store' })).status));
        if (!forbidden.every(status => status === 404 || status === 403)) continue;
        console.log('Render serves all', assets.length, 'checked game files; private paths blocked');
        if (!await checkConnection() || !await checkConnection(server) || !await checkConnection(origin, 'agy-v1')) continue;
        console.log('Stale v1 client rejected before matchmaking');
        console.log('Live session and WebSocket upgrade passed from both origins');
        ready = true;
        break;
    } catch (error) {
        console.log('Awaiting deployment:', error.name, error.message);
    }
}
if (!ready) throw Error('Deployment checks did not complete');
