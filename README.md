# PROJECT A.G.Y

**AVENGE. GRIND. YIELDLESS.**

A real-time 3D browser sword-duelling engine built with Three.js, Rapier3D physics, procedural humanoid inverse kinematics, GPU-instanced plasma sword trails, Web Audio synthesis, and hybrid 1v1 PvP multiplayer.

> **Play Live:** https://ag-thecoderr.github.io/ProjectAGY/

---

## Highlights

- **3D Procedural Movement & Kinematics** — Rapier3D kinematic character controller with analytical slope adherence, momentum slides, sprint leaps, two-bone ground Foot IK, and dynamic multi-body ragdoll physics.
- **Dual-Mode Sword Combat** — Seamless third-person combo attacks and 6-DOF first-person freestyle katana combat with spring-damped blade stabilization, mutual clash detection, and GPU-instanced plasma ribbon trails.
- **Mobility Skills** — Sprint exhaustion system, instant Teleport blink, Charged Launch dash, and Airborne Platform Dash.
- **Cinematic Rendering & Live 3D LUT Studio (`F9`)** — Custom EffectComposer post-processing pipeline with selective bloom, sprint speed lines, radial hit-stop shockwaves, and an in-game Live 3D LUT Studio (`F9`) supporting `.cube` color grading presets.
- **Procedural Web Audio Synthesizer** — Zero-sample real-time katana whooshes, metallic steel chime harmonics, spatial wind ambience, and teleport synthesis via Web Audio API.
- **Hybrid 1v1 PvP Multiplayer**
  - **Render WebSocket Server (`wss://`)** for live Online Players Roster, 1v1 Quick Match queue, Private Room Codes, Direct Challenges, and server-authoritative anti-cheat (`CombatValidator`).
  - **Same-Wi-Fi Direct WebRTC P2P** — Automatically detects when two players in a match share the same local network (using privacy-preserving server-side hashing) and establishes a direct low-latency P2P link with automatic fallback to WebSocket if blocked by Wi-Fi isolation.
  - **Serverless P2P Fallback** — Private Room Codes remain playable directly on static GitHub Pages even when the dedicated server is offline or waking up.

---

## Default Controls

| Action | Control |
| :--- | :--- |
| Move | `W` `A` `S` `D` |
| Sprint / Slide | `Shift` / `C` or `Ctrl` |
| Jump | `Space` |
| Slash / Attack | `Left Click` |
| Guard / Parry | `Right Click` |
| Switch Camera (1P / 3P) | `V` |
| Teleport / Mobility Skills | `Q` / `E` |
| Live 3D LUT Studio | `F9` |
| Pause / Menu | `Esc` |

*(Full keybinding remapping and mobile touch controls are built into the in-game Settings menu.)*

---

## Run Locally

Requires **Node.js 18+**. Zero external npm dependencies are needed for the multiplayer server.

```bash
npm start
```

Then open **http://localhost:8080** in your browser.

---

## Deploy Multiplayer Backend on Render

This repository includes a production-ready [`render.yaml`](render.yaml) Blueprint for the zero-dependency Node WebSocket authority (`server.js`):

1. Connect this repository in **Render → New → Blueprint** (it automatically reads `render.yaml`).
2. Render configures:
   - `NODE_ENV=production`
   - `ALLOWED_ORIGINS=https://ag-thecoderr.github.io`
   - `/health` health check endpoint (used by the GitHub Pages frontend to pre-warm the server on menu load)
   - Connection caps, per-IP limits, sliding-window message rate limits, and origin validation.

---

## Repository Layout

```text
├── index.html          # Static GitHub Pages entry point
├── server.js           # Hardened zero-dependency Node HTTP + RFC-6455 WebSocket authority
├── package.json        # ESM runtime configuration
├── render.yaml         # Render Blueprint for multiplayer server deployment
└── Content/
    ├── index.html      # Field Hub UI & game shell
    ├── main.js         # GameEngine lifecycle entrypoint
    ├── assets/         # 3D models, textures, fonts, audio, and 3D LUTs
    ├── engine/         # Rendering, post-FX, LUT Studio, particles, audio, config
    ├── gameplay/       # Player kinematics, IK, procedural animator, weapons, skills, AI
    ├── network/        # Dual-transport NetworkManager, RemotePlayer rig, CombatValidator
    ├── ui/             # HUD, mobile controls, menus, Profile Studio
    └── vendor/         # Rapier3D WASM physics runtime
```

---

## License

Copyright (c) 2026 AG-TheCoderr. **All Rights Reserved.**  
See [`LICENSE`](LICENSE) for full terms.
