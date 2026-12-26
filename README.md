<p align="center">
  <img src="Content/assets/textures/MainMenuBackground.png" alt="PROJECT A.G.Y — Sunset battlefield with a lone duelist" width="100%" />
</p>

<h1 align="center">PROJECT A.G.Y</h1>

<p align="center">
  <strong>AVENGE. &nbsp;GRIND. &nbsp;YIELDLESS.</strong>
</p>

<p align="center">
  A fast-paced 3D browser sword-duelling game — clash steel 1v1 online, carve your own blade arcs in first-person freestyle, or chain acrobatic third-person combos across a sunlit battlefield.
</p>

<p align="center">
  <a href="https://ag-thecoderr.github.io/ProjectAGY/">
    <img src="https://img.shields.io/badge/%E2%96%B6%20PLAY%20NOW-LIVE%20IN%20BROWSER-ff2f2f?style=for-the-badge" alt="Play Now Live in Browser" />
  </a>
  <img src="https://img.shields.io/badge/MODE-1v1%20ONLINE%20%26%20SOLO-111318?style=for-the-badge" alt="1v1 Online and Solo" />
  <img src="https://img.shields.io/badge/PLATFORM-PC%20%26%20MOBILE-111318?style=for-the-badge" alt="PC and Mobile" />
</p>

---

### Step Onto the Field

Two duelists. One open hillside. No auto-aim crutches.

**PROJECT A.G.Y** is built around raw blade feel, momentum, and split-second reads. Sprint across steep ridges, slide downhill into a rising slash, blink out of a fatal strike with **Phase Step**, or launch off mid-air energy platforms with **AirBorne Dash** — all right in your browser with zero downloads.

---

### Game Modes

- **Enter Duel (1v1 PvP)** — Jump into **Quick Match**, host a four-character **Private Room Code** for a friend, or challenge live players directly from the **Players Online** roster. Duels use the dedicated server so opponents never need a direct connection. Share a private room code only with the player you want to invite.
- **Practice** — Sharpen timing, movement chains, and blade control through focused drills.
- **Training Ground** — Free-roam the open sunset arena, test mobility loadouts, and fight patrolling stone golems at your own pace.
- **Customize & Operator Profile** — Build your identity with custom callsigns, combat titles, photo/emblem avatars, ELO & clash stats, mobility loadouts, and 5 glowing blade aura palettes (**Crimson**, **Ember**, **Violet**, **Cyan**, **Gold**).

---

### What's new in 1.2.0

- **Guard and counter.** Hold the right mouse button or the mobile **Guard** button to meet a strike. After an even or favorable clash, attack during recoil while standing or walking to deliver a return cut. Steer with A/D or the movement stick. Third person and first-person Tap support return cuts. Freestyle keeps manual blade control.
- **Black Ronin.** The scarf and waist cloth follow your movement. New surface detail, lighting and mist give the outfit and hillside more depth. Mobile devices still load a lighter model.
- **Startup.** The game checks the terrain, sword and ground texture before entry. If a check fails, select **Retry**. Loading reaches 100% after the first frame renders.

### Combat & Feel

- **Dual-Stance Katana Combat** — Swap anytime (`V`) between **First-Person Freestyle** (free-aimed 3D blade arcs) and **Third-Person Combos** (fluid directional strikes).
- **Real Blade Clashes** — Meet an opponent's swing mid-arc to trigger sparks, shockwaves, and mutual steel clashes instead of trading blind hits.
- **Kinetic Movement** — Momentum-driven sprinting, steep-slope sliding, ridge wall-kicks, high jumps, and dynamic ragdoll impacts.
- **Mobility Skills** — Equip **Phase Step** for instant teleport blinks or **AirBorne Dash** to summon mid-air launch platforms mid-duel.
- **In-Game 3D LUT Studio (`F9`)** — Tune the battlefield's lighting, color grade, vignette, and cinematic look live while playing.
- **PC & Mobile Ready** — Full mouse + keyboard support with custom key remapping, plus responsive touch controls on phones and tablets.

---

### Controls

| Action | Default Key |
| :--- | :--- |
| Move | `W` `A` `S` `D` |
| Sprint | `Shift` |
| Jump / Charged Launch | `Space` |
| Slash / Attack | `Left Click` |
| Sword Guard | Hold `Right Click` |
| Mobility Skill (Phase Step / AirBorne Dash) | `E` |
| Toggle Camera (1st / 3rd Person) | `V` |
| Weapon Wheel | `Tab` |
| Drop Weapon | `X` |
| Live 3D LUT Studio | `F9` |
| Free Cursor (Hold) | `Alt` |
| Pause / Menu | `Esc` |

*All bindings, sensitivity, graphics presets, and audio mix can be customized in **Settings**.*

---

<details>
<summary>Run Locally (Optional)</summary>

Requires **Node.js 18+** (no external packages needed):

```bash
npm start
```

Open `http://localhost:8080` in your browser.

</details>

---

<p align="center">
  <sub>© 2026 AG-TheCoderr · All Rights Reserved · <a href="LICENSE">License</a> · <a href="SECURITY.md">Security</a></sub>
</p>


### Third-party libraries

The game serves [Three.js 0.160.0](Content/vendor/three/LICENSE) and [three-mesh-bvh 0.7.3](Content/vendor/three-mesh-bvh/LICENSE) locally. Each library retains its own MIT license.
