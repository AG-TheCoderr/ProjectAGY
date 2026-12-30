# Security and player privacy

## Playing online

- The live game connects to the Project A.G.Y server on Render over HTTPS and secure WebSockets. The game never opens a direct connection between opponents. If the multiplayer server is unavailable, players can still use the Training Ground.
- Other players can see your callsign, tag, title, emblem or uploaded photo, and lobby status. Choose a photo you are comfortable sharing. Private room codes stay out of the online roster.
- Hosting providers receive your IP address when you connect. The game server uses a temporary keyed hash in memory to enforce connection limits. It does not send IP addresses or network hashes to players. Hosting providers may keep their own access logs.
- Your original photo, settings and combat history stay in your browser. The selected cropped portrait or emblem is shared with other players. Local stats and ratings are not proof of competitive results.

GitHub Pages and Render both serve the public game. Render also accepts health checks, session requests at `/session` and WebSocket upgrades at `/`. Only the reviewed public `/Content/` files can be accessed through the production HTTP file server; runtime secrets, source outside that inventory, and local configuration are excluded. The game document uses its pinned content security policy and cannot be embedded in another site. Asset requests have a separate bounded rate limit from multiplayer HTTP requests. The two site origins have separate browser storage; an existing saved profile or settings on Pages do not automatically transfer to Render.

The browser exchanges its random installation credential over HTTPS for a grant that expires after 30 seconds or one use. The server checks the origin, grant and cooldowns before admitting a socket. It applies network limits to both requests independently because hosting proxies can route them differently. Only origins in `ALLOWED_ORIGINS` and the fixed Render game origin can use these browser APIs in production. The grant never appears in a URL. An established connection stays open during play. Reconnecting requires a new grant. The next arena connection also needs the one-use seat ticket issued to that profile, which expires after 75 seconds.

Possession of a credential identifies a browser installation. It cannot establish who is at the keyboard. Automated clients can still create their own guest credentials. Keep your site data private. The server limits connection attempts, profile activity, traffic volume and combat commands. Repeated protocol violations can temporarily block a profile. Repeated abusive disconnects across a network can trigger a broader cooldown. Cooldowns expire automatically and are held in memory. The game process reports aggregate security counters in server logs without names, credentials, IPs or message contents.

## Reserved names

When storage is available, the server links each reserved name to a hash of a random browser credential. Clearing browser data or switching browsers can cost you access to a reserved name. With storage disabled the browser uses a temporary identity. New reservations compare ASCII names without regard to capitalization. Older names that differ only in case still belong to their respective owners. Display titles come from the game's preset list. Avatars and similar-looking names are not proof of identity.

## File integrity

The game loads its core libraries locally. The browser verifies the terrain model, sword model and ground texture against SHA-256 hashes before loading the arena. Sky Shrine checks its model and textures when you select that arena. If a file check fails, retry the download. A persistent failure may indicate a stale or incomplete deployment.

## Match integrity

The server checks that both players agreed on an arena and assigns each a one-use ticket for their slot. It resolves blade locks using validated contact, movement and player input. A rematch requires both players to agree. After leaving, return to the hub to start a new match. Keep your room code private.

The server rejects repeated or out-of-order combat commands and movement frames. Each round uses a fresh identifier for each player. Hits, clashes and abilities require a recent movement update. The server also limits the velocity it relays for prediction.

The server manages round scores and health, limits movement and ability use, and checks swing timing, blade reach and hit frequency before applying damage. The server checks for a recent swing before accepting a hit. A clash has its own recovery period, and a return cut still has to pass the damage cooldown. For unarmed strikes and bow bashes, it checks the equipped weapon, timing, reach, guard and combo sequence before assigning damage. For arrows, the server checks the draw time, launch position, direction and recovery time. It calculates flight, contact with the opponent, parries and damage. The browser still reports aim, scenery collisions and some movement and animation states. These checks cannot prevent every form of cheating.

## Release checks

- Enable the local checks in each new checkout with `npm run security:install`. The pre-commit hook checks staged files. The pre-push hook also checks outgoing commits and runs the dependency audit. These checks are local to installations that enable the hooks.
- Review every addition before adding its path to `.security/public-files.json`. Keep private tools, credentials, tests and development settings out of the public build. Review binary assets and library updates against their sources before updating the recorded Git blob IDs or SHA-256 hashes. The release configuration is pinned too.
- `npm run check` runs the file policy, session policy tests and startup checks during a Render build. It rejects unknown paths, symlinks, common credential patterns, private controls and unexpected changes to pinned files. Pattern matching cannot recognize every secret. Review the diff before pushing. A build check cannot retract a file already pushed to a public repository.
- `npm run audit:vendor` checks the versions recorded in `.security/vendor` against npm advisories. Keep the inventory and lockfile in sync with the bundled files. No third-party npm runtime packages are installed on the server.

## Reporting an issue

Contact [AG-TheCoderr](https://github.com/AG-TheCoderr) privately with the affected game version, device and steps to reproduce. Leave room codes, session data, personal photos and private network details out of public issues.
