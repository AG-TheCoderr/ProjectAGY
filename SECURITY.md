# Security Policy

## Production Protections

Project A.G.Y includes built-in security controls for public static + multiplayer hosting:

- **XSS & Avatar Sanitization:** All player callsigns, tags, titles, room codes, status strings, and avatar data URLs are strictly escaped/validated before DOM rendering across menus, profiles, toasts, and duel HUDs.
- **WebSocket Origin Enforcement:** In production (`NODE_ENV=production`), the multiplayer server enforces an `ALLOWED_ORIGINS` allowlist on WebSocket upgrades.
- **Abuse & DoS Controls:** Global connection limits (`MAX_CLIENTS`), per-IP socket limits (`MAX_CLIENTS_PER_IP`), room creation limits (`MAX_ROOMS`), RFC-6455 client masking validation, and sliding-window per-socket message rate limiting.
- **Privacy-Preserving Same-Wi-Fi Detection:** Client IPs are never stored persistently or shared with other players; same-network detection uses an ephemeral per-boot HMAC hash that exists only in memory.
- **Server-Authoritative Combat Validation:** Velocity clamping, blade tether checks, reach validation, and hit rate-limiting run server-side via `CombatValidator`.
- **No Developer Tools in Production:** Internal debug GUIs (`P`, `O`, `F2`) and development test suites are stripped/disabled in public showcase builds.

## Reporting a Vulnerability

If you discover a security vulnerability, please do not open a public issue with exploit details. Contact the repository owner directly via GitHub (`@AG-TheCoderr`) with reproduction steps.
