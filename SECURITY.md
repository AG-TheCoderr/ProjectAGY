# Security and player privacy

## Playing online

- The live game connects to the Project A.G.Y server on Render over HTTPS and secure WebSockets. The game never opens a direct connection between opponents. If the multiplayer server is unavailable, players can still use the Training Ground.
- Other players can see your callsign, tag, title, emblem or uploaded photo, and lobby status. Choose a photo you are comfortable sharing. Private room codes stay out of the online roster.
- Hosting providers receive your IP address when you connect. The game server uses a temporary keyed hash in memory to enforce connection limits. It does not send IP addresses or network hashes to players. Hosting providers may keep their own access logs.
- Your original photo, settings and combat history stay in your browser. The selected cropped portrait or emblem is shared with other players. Local stats and ratings are not proof of competitive results.

GitHub Pages serves the public game. Render serves only health checks at `/health` and `/healthz` and multiplayer WebSocket upgrades at `/`. All other production HTTP paths return 404. Local development can still serve game files.

Production WebSocket connections require an HTTPS origin in `ALLOWED_ORIGINS`. Browser origin checks do not authenticate a player. Non-browser clients can supply their own origin header. During a lobby transition, the browser keeps the arena ticket in memory for up to 75 seconds. Each ticket admits one player to one seat.

## Reserved names

When storage is available, the server links each reserved name to a hash of a random browser credential. The browser sends the credential to the dedicated server over a secure WebSocket on the live site. Keep your site data private. Clearing it or switching browsers can cost you access to a reserved name. Capitalization matters, and similar names can belong to different people.

## File integrity

The game loads its core libraries locally. The browser verifies the terrain model, sword model and ground texture against SHA-256 hashes before loading the arena. Sky Shrine checks its model and textures when you select that arena. If a file check fails, retry the download. A persistent failure may indicate a stale or incomplete deployment.

## Match integrity

The server checks that both players agreed on an arena and assigns each a one-use ticket for their slot. It resolves blade locks using validated contact, movement and player input. A rematch requires both players to agree. After leaving, return to the hub to start a new match. Keep your room code private.

The server manages round scores and health, limits movement and ability use, and checks swing timing, blade reach and hit frequency before applying damage. The server checks for a recent swing before accepting a hit. A clash has its own recovery period, and a return cut still has to pass the damage cooldown. For unarmed strikes and bow bashes, it checks the equipped weapon, timing, reach, guard and combo sequence before assigning damage. For arrows, the server checks the draw time, launch position, direction and recovery time. It calculates flight, contact with the opponent, parries and damage. The browser still reports aim, scenery collisions and some movement and animation states. These checks cannot prevent every form of cheating.

## Reporting an issue

Contact [AG-TheCoderr](https://github.com/AG-TheCoderr) privately with the affected game version, device and steps to reproduce. Leave room codes, session data, personal photos and private network details out of public issues.
