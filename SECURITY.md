# Security Policy

## Production Protections

Project A.G.Y includes layered security controls for public static and multiplayer hosting:

- **XSS & Avatar Sanitization:** All player callsigns, tags, titles, room codes, status strings, and avatar data URLs are strictly escaped/sanitized and stripped of control/BiDi spoofing characters before DOM rendering.
- **Reverse-Proxy-Safe IP Accounting & Origin Enforcement:** In production (`NODE_ENV=production`), the multiplayer server enforces an `ALLOWED_ORIGINS` allowlist on WebSocket upgrades, HSTS/nosniff/SAMEORIGIN HTTP security headers, and extracts real client IPs from trusted Cloudflare/proxy headers (preventing `X-Forwarded-For` spoofing).
- **Session & Room Protection:** Private `operatorId` values are never exposed to other players in the online roster; room slot handoffs require matching operator + network fingerprint; Quick Match rooms are reserved for paired duelists; and `match_rematch` is blocked mid-match.
- **Abuse & DoS Controls:** Global connection limits, per-IP socket/connect/HTTP rate caps, room caps, Slowloris HTTP timeouts, strict RFC-6455 masking & opcode validation, TCP backpressure OOM protection, and sliding-window message rate limiting with temporary flood bans.
- **Anti-Cheat & Wire Sanitization:** `CombatValidator` and `NetworkProtocol` enforce finite-number/world-bound checks (blocking `Infinity`/`NaN` coordinate poisoning), strict 43-slot compact wire array sanitization, authoritative opponent targeting, velocity & blade tether clamping, lag-comp rewind ceilings, and damage/hit rate limits.
- **Privacy-Preserving Same-Wi-Fi Detection:** Client IPs are never stored persistently or sent to other players; same-network detection uses an ephemeral per-boot HMAC hash in memory only.
- **No Developer Tools in Production:** Internal debug GUIs (`P`, `O`, `F2`) and development test suites are stripped/disabled in public showcase builds while keeping the in-game `F9` LUT Studio.

## Reporting a Vulnerability

If you discover a security vulnerability, please do not open a public issue with exploit details. Contact the repository owner directly via GitHub (`@AG-TheCoderr`) with reproduction steps.
