# Security and player privacy

## Playing online

- The live game connects to the Project A.G.Y server on Render over HTTPS and secure WebSockets. The game never opens a direct connection between opponents. If the multiplayer server is unavailable, players can still use the Training Ground.
- Other players can see your callsign, tag, title, emblem or uploaded photo, and lobby status. Choose a photo you are comfortable sharing. Private room codes stay out of the online roster.
- Hosting providers receive your IP address when you connect. The game server uses a temporary keyed hash in memory to enforce connection limits. It does not send IP addresses or network hashes to players. Hosting providers may keep their own access logs.
- Settings, profile and progression are saved in the browser. Callsigns are not verified identities. Local stats and ratings are not proof of competitive results.

## File integrity

The game loads its core libraries locally. The browser verifies the terrain model, sword model and ground texture against SHA-256 hashes before loading the arena. If a file check fails, retry the download. A persistent failure may indicate a stale or incomplete deployment.

## Match integrity

The server assigns paired players one-use tickets for their arena slots. When a session ends, return to the hub to start a new match. Keep your room code private.

The server manages round scores and health, limits movement and ability use, and checks swing timing, blade reach and hit frequency before applying damage. The server checks for a recent swing before accepting a hit. A clash has its own recovery period, and a return cut still has to pass the damage cooldown. Some inputs and animation states still come from the browser. These checks cannot prevent every form of cheating.

## Reporting an issue

Contact [AG-TheCoderr](https://github.com/AG-TheCoderr) privately with the affected game version, device and steps to reproduce. Leave room codes, session data, personal photos and private network details out of public issues.
