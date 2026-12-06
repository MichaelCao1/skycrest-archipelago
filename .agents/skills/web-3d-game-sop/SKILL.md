---
name: web-3d-game-sop
description: >-
  End-to-end SOP for designing, rendering, building, and verifying cinema-grade
  playable 3D browser games (Three.js CDN ES Modules, zero bundler, zero external
  art/audio assets) with painterly/stylized WebGL2 HDR post-processing, startup
  procedural pre-baking, continuous Web Audio soundscapes, Node unit tests, and
  live browser Look-Dev QA. Use when a user wants to create a 3D web game,
  interactive 3D visual demo, or stylized Three.js prototype from scratch —
  including beginners who want a polished playable result in one pass.
---

# Cinema-Grade 3D Web Game SOP (`web-3d-game-sop`)

Transforms a user's high-level game idea into a playable, visually arresting **WebGL2 real-time 3D browser demo** in a single structured pass — zero bundler, zero `npm install`, zero external `.glb`/`.png`/`.mp3` assets, and zero plastic low-poly look.

This SOP distills a two-round production evolution (Round 1: clean zero-DOM math/physics/HUD/test architecture; Round 2: Ghibli/gouache 8-pass HDR pipeline, pre-baked procedural art, tactile game feel, continuous Web Audio, and Look-Dev QA) into one repeatable workflow with **two execution branches**: **Swarm Parallel** and **Solo Single-Agent**.

---

## Workflow Overview

```text
Phase 0: /grill-me Discovery (3–5 structured questions + capability framing)
   │
   ▼
Phase 1: Lock Game Blueprint & Shared Interface Contracts
   │
   ├──► Branch A: Swarm Parallel SOP   ──► references/prompt-branch-swarm.md
   │    (5 specialists: @renderer, @assets, @hero-flight, @gameplay-audio, @verifier)
   │
   └──► Branch B: Solo Phased SOP      ──► references/prompt-branch-solo.md
        (1 agent, strict 6-stage build order + self-verification)
   │
   ▼
Phase 2: Automated Node Tests + Live Browser Look-Dev & Perf QA Gate
```

---

## Phase 0: `/grill-me` Requirements Interview (Mandatory First Step)

Before writing a single line of code, interview the user (use `ask_question` when available, or concise numbered questions in chat) so even a complete beginner can pick their dream game effortlessly. Recommend strong defaults on every question.

### Core Questions (Keep to 4–5 fast picks)

1. **Genre & Core Gameplay Loop**
   - *(Recommended)* **Aerial Gliding & Exploration** (floating islands, boost rings, crystals, 60s time trial + leaderboard)
   - **Cozy World Wander / Photo Mode** (scenic traversal, landmarks, dynamic weather/time-of-day)
   - **High-Speed Arcade / Racing** (stylized drift/hover circuit, boost gates, lap timer, ghost/best times)
   - **Action / Magic Arena** (stylized spell projectiles, dodge/dash juice, wave survival)
   - Custom idea (let the user describe freely)
2. **Art Direction & Primary Hero Lighting**
   - *(Recommended)* **Ghibli / Gouache Painterly — Golden Hour** (warm sunset key, cool blue-violet aerial perspective & shadows, Kuwahara brushwork, sakura/autumn/pine painted canopies)
   - **Moebius / Ligne-Claire Comic** (cel shading, ink outlines, sunlit desert/sky palette)
   - **Stylized Neon Nocturne / Synth-Fantasy** (deep twilight indigo, glowing cyan/magenta bloom, wet reflections, aurora sky)
   - **Pastel Diorama / Cozy Storybook** (soft daylight bounce, lush painted foliage, warm miniature depth)
3. **Controls, Camera & Replayability**
   - *(Recommended)* Third-person spring-follow camera + `C` orbit toggle + `T` 3-preset sky switcher + 60s challenge timer + `localStorage` Top-5 leaderboard
   - First-person immersion + scenic waypoints
   - Top-down / isometric diorama camera + score chase
4. **Execution Mode**
   - *(Recommended when `/swarm` is available or for maximum depth)* **Swarm Parallel Mode** (5 specialized agents building rendering, procedural art, physics, gameplay/audio, and QA concurrently)
   - **Solo Single-Agent Mode** (lightweight, lower token budget, strict sequential build)

### Capability Boundary Guardrails (Serve Maximally, Promise Realistically)

Always confirm scope honestly at the end of `/grill-me` so the user gets peak quality within pure-code browser WebGL2 bounds:

| Excels At (Lean In Hard!) | Out of Pure-Code Scope (Offer Smart Pivot) |
|---|---|
| Procedural landscapes, islands, oceans, waterfalls, sculpted clouds, dynamic skies | Photorealistic scanned humans or licensed AAA `.glb` rigs → *Pivot to charming sculpted Lathe/Capsule/SDF stylized silhouette + physics cape/scarf!* |
| 8-pass WebGL2 HDR post-processing (SSAO, volumetric god rays, bloom, split toning, Kuwahara, hero-masked motion blur, FXAA) | Heavy raytraced global illumination → *Pivot to baked static shadow map + half-res SSAO + sky hemisphere + volumetric shafts!* |
| Procedural Canvas2D & GPU pre-baked brush, noise, foliage/petal atlases & sky panoramas | External image/audio downloads → *Pivot to startup 0.5–1.5s GPU/Canvas2D pre-baking + pure Web Audio synth + 2.4s procedural convolution reverb!* |
| Crisp arcade/exploration loops, 60s time trials, `localStorage` leaderboards, responsive 390px mobile HUD | Online multiplayer backends or persistent cloud DBs → *Pivot to local best-times leaderboard & ghost/PB replay!* |

---

## Phase 1: Architectural & Visual Iron Rules

Apply these non-negotiable standards in **both** Swarm and Solo branches. Read [references/render-art-lookdev.md](./references/render-art-lookdev.md) before authoring rendering, baking, or shader code.

### 1. Zero-Bundler Clean Architecture
- Load Three.js `r170` via `<script type="importmap">` CDN in `index.html` (`https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js`); zero `npm install`, zero build step, inline `data:image/svg+xml` favicon (eliminates `/favicon.ico` 404).
- **Strict Pure-Logic Separation**: Keep world math (`src/terrain_math.js`) and timer/leaderboard state (`src/timer.js`) 100% free of `'three'` and top-level DOM APIs so built-in `node --test` runs directly with zero mocks.
- Always expose a clean debug/QA bridge (`window.__GAME__` / `window.__SKYCREST__`) for automated inspection of state, sky presets, camera toggle, reset, perf telemetry, and render scale.

### 2. Look-Dev First (Anti-Plastic Mandate)
- **BANNED**: `flatShading: true` low-poly triangle look, bare `ConeGeometry` pine trees, unshaded primitive `BoxGeometry` heroes, and large-area CSS `backdrop-filter: blur(...)` overlays.
- **REQUIRED**:
  1. **Startup Pre-Baking (0.5–1.5s with animated progress bar)**: Staged async yields (`requestAnimationFrame`) baking 512² periodic 4-channel noise (`FBM/Ridged/Worley/Detail`), 1024² seamless Canvas2D oil/gouache brushwork, 2048×1024 4×2 hand-painted foliage/petal/grass/mist atlas (with RGB alpha-bleed padding), 3× 1024×512 GPU-raymarched volumetric sky panoramas (1-Draw-Call runtime sky!), 256² cloud shadow map, and 2048² static world shadow map.
  2. **8-Pass WebGL2 HDR Pipeline**: `RGBA16F` (+ probed 4x MSAA with fallback) `Scene` & Hero Mask → Half-res colored `SSAO` → Quarter-res `GodRays` (static shadow raymarch + Henyey-Greenstein) → 4-level Karis `Bloom` → Filmic `Grade` (AgX/ACES + Split Toning + vignette) → 8-sector anisotropic `Kuwahara` painting filter (softened on hero, star-protected on sky) → Hero-Masked velocity `MotionBlur` → `FXAA` + micro-unsharp + 1/255 triangular dither.
  3. **Split Shadows + Zero-Alloc + DRS**: Static baked archipelago shadow (zero runtime redraw) + 1024² world-space texel-snapped hero shadow; lock `renderer.setPixelRatio(1)` and `antialias: false`; ZERO `new THREE.*` inside `update()`/`render()`; object-pool all particles; 90-frame DRS (`>40/90` frames `>20.5ms` steps scale `-0.1` down to `0.55`) with `?perf=1` and `?scale=` query overrides.
  4. **Minimal Cinema UI & Dynamic Web Audio**: Title/controls hint auto-fades on first input leaving >= 95% desktop / >= 90% `390px` mobile viewport open; lightweight translucent pills (no CSS blur); continuous Web Audio soundscape (`DynamicsCompressorNode` + 2.4s procedural stereo `ConvolverNode` reverb + speed/altitude wind, cloth, ocean beds + pentatonic event SFX, lazily unlocked on first gesture).

---

## Phase 2: Choose Your Execution Branch

After `/grill-me` locks the user's preferences, execute **exactly one** branch:

- **Branch A — Swarm Parallel Execution (`/swarm`)**:
  Read [references/prompt-branch-swarm.md](./references/prompt-branch-swarm.md). Spawns 5 strictly file-isolated specialists (`@renderer`, `@assets`, `@hero-flight`, `@gameplay-audio`, `@verifier`) + stall monitor, defines exact shared contracts upfront, writes `plan.json`, and runs a peer-to-peer Look-Dev fix loop until `@verifier` signs off.
- **Branch B — Solo Single-Agent Execution (Non-Swarm)**:
  Read [references/prompt-branch-solo.md](./references/prompt-branch-solo.md). Executes the exact same architecture in a disciplined 6-phase sequential pipeline, verifying syntax, math invariants, shaders, and live browser screenshots step by step without spawning a swarm.

---

## Phase 3: Mandatory Verification & Look-Dev Gate

Never declare a 3D game complete until **every check passes**:

1. **Node Unit Tests**: `node --test tests/world_math.test.mjs` — 100% pass covering terrain/level determinism, platform rim epsilon & underside non-snapping, collectible spacing, route/ring connectivity, and timer start/tick/expire/complete/reset + `localStorage` leaderboard.
2. **Static Quality Audits**:
   - `node --check src/*.js` exits 0 across every module.
   - Zero `backdrop-filter` in `index.html` and perf overlay.
   - Zero `flatShading: true` in world/hero code and zero `new THREE.*` inside hot loops.
3. **Live Browser Verification (`/browser` against local `python3 -m http.server`)**:
   - **Zero console errors**, **zero WebGL shader warnings**, **zero network 404s** (confirm inline SVG favicon & pre-bake loading bar completion).
   - **`?perf=1` & `?scale=0.75`**: Verify live FPS, per-pass CPU timings, Draw Calls, HDR/MSAA flags, and manual scale override.
   - **Gameplay & Presets**: Test live keyboard movement/jump/glide/boost, all 3 lighting/sky presets (`T`), camera toggle (`C`), full reset (`R`), and `localStorage` persistence across reload.
   - **`390px` Mobile Viewport (`390×844`)**: Verify `scrollWidth <= 390`, zero HUD overlaps, crisp readability, and >= 90% open viewport.
   - **Mandatory Visual Screenshot Audit**: Inspect actual rendered screenshots of all 3 sky presets, active motion/boost gameplay, `?perf=1`, and `390px` mobile. Fix any washed-out skies, NaN geometry spikes, blocked spawn sightlines, or plastic shading before shipping!

---

## Reference Playbooks

- [references/render-art-lookdev.md](./references/render-art-lookdev.md) — Exact 8-pass WebGL2 HDR specs, startup pre-baking recipes, game-feel & audio architecture, and battle-tested bug/Look-Dev pitfalls to avoid on the first try.
- [references/prompt-branch-swarm.md](./references/prompt-branch-swarm.md) — Copy-ready `/swarm` coordinator workflow and 5 specialist worker brief templates.
- [references/prompt-branch-solo.md](./references/prompt-branch-solo.md) — Sequential 6-stage single-agent SOP and self-verification runbook.
