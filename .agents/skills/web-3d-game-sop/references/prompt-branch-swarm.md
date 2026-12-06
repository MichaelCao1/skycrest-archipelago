# Prompt Branch A — Swarm Parallel Execution SOP (`/swarm`)

Use this branch after `/grill-me` when `/swarm` is active or the user chooses **Swarm Parallel Mode**. You act purely as the **Swarm Coordinator** (never edit game code inline; design airtight contracts, launch all 5 specialists in parallel, monitor progress, and judge screenshots before signing off).

Before invoking `swarm`, load `native_swarm` / `swarm_pane` rules if active, and read [render-art-lookdev.md](./render-art-lookdev.md) so every numerical rendering parameter is locked in the briefs.

---

## Step 1: Lock the 5 Non-Overlapping File Ownership Slices

Adapt module specifics to the genre/style chosen in `/grill-me`, while preserving **strictly disjoint file ownership** (zero two-workers-one-file collisions):

| Worker Name | Owns Exclusively | Primary Deliverable |
|---|---|---|
| `renderer` | `src/perf.js`, `src/renderer.js`, `src/postprocess.js` | WebGL2 8-pass HDR + Kuwahara/stylized pipeline, split static/dynamic texel-snapped shadows, conditional planar reflection, 90-frame DRS & `?perf=1` / `?scale=`. |
| `assets` | `src/terrain_math.js`, `src/bake.js`, `src/world.js` | Zero-Three.js deterministic world math + startup pre-baked noise/brush/foliageAtlas/GPU sky panoramas + painterly world, 3-tier LOD foliage, water & 3 sky presets. |
| `hero-flight` *(or `mechanics`)* | `src/player.js` | Smooth sculpted protagonist/vehicle + physics scarf/trails + movement/action game feel (coyote time, boost FOV kick, shake, pooled VFX bursts) + spring follow/orbit cameras. |
| `gameplay-audio` | `src/timer.js`, `src/audio.js`, `src/gameplay.js`, `src/main.js`, `index.html` | Zero-DOM timer & `localStorage` leaderboard, continuous dynamic Web Audio soundscape (compressor + 2.4s reverb), collectibles/objectives, startup progress bar, zero-blur minimal HUD (390px-safe), CDN import map & inline SVG favicon. |
| `verifier` | `tests/world_math.test.mjs` | Built-in `node:test` unit suite + static audits + live Chromium `/browser` QA (`?perf=1`, `?scale=0.75`, 0 console/shader errors, 3 skies, controls, 390px mobile HUD, Look-Dev screenshot audit). |
| `monitor` | *(stall monitor only, if `swarm_monitor` skill exists)* | Wakes stalled members automatically; never assign code tasks. |

---

## Step 2: Coordinator Boot Sequence (Single Parallel Turn)

In one turn:
1. Call `swarm{action:"title", title:"<Game Title>: Cinema 3D Build"}`.
2. Spawn all 5 workers (`renderer`, `assets`, `hero-flight`, `gameplay-audio`, `verifier`) + `monitor` (leave `model` unset so workers inherit your model; use `workspace:"inherit"` for a fresh non-git directory or disjoint files).
3. Write `<appData>/brain/<conv-id>/.system_generated/swarm/plan.json` grouping workers into 3 outcome threads (`t-render-art`, `t-flight-loop`, `t-qa`).
4. End the turn with the `open_board` link on its own line so the user can watch live collaboration.

---

## Step 3: Copy-Ready Brief Templates (Substitute `<...>` from `/grill-me`)

### Brief Template 1 — `@renderer`
```text
You are @renderer for "<GAME_TITLE>" in <WORKSPACE> (Three.js r170 CDN import map, pure ES Modules, NO bundler/npm/external assets).
YOU OWN: src/perf.js, src/renderer.js, src/postprocess.js. Do NOT edit other files.

IRON RULES:
- ZERO per-frame allocations (`new THREE.*` forbidden in render/update loops).
- Lock `renderer.setPixelRatio(1)` and `antialias: false` on main WebGL2 context.
- ZERO CSS `backdrop-filter: blur` in `#perf-overlay`.
- ZERO WebGL2 shader compilation warnings/errors.

BUILD:
1. src/perf.js: `createPerfMonitor({ onScaleChange })` — parse `?scale=` (clamp 0.4..1.5, disables DRS) and `?perf=1` (lightweight monospace overlay showing FPS, frame ms, 8 per-pass ms, Draw Calls, Triangles, DRS scale, HDR/MSAA flags). Pre-allocated `Float32Array(90)`: if `!manualScale` and >40/90 frames >20.5ms, step `scale = Math.max(0.55, scale - 0.1)`.
2. src/postprocess.js: `createPostProcess(renderer, perf)` — WebGL2 `RGBA16F` + probed 4x MSAA (graceful fallback) + DepthTexture 8-pass pipeline:
   - Pass 1 `Scene` (+ half-res `heroMaskRT` rendering `heroGroup` silhouette)
   - Pass 2 `SSAO` (half-res 12-tap golden-angle + H/V bilateral blur + cool blue-violet tint)
   - Pass 3 `GodRays` (quarter-res 18-step IGN raymarch through `uStaticShadowMap` + Henyey-Greenstein g=0.72; tighten cone `smoothstep(0.32, 0.97, cosTheta)` & low `skyScale=0.20` so night/sky presets never wash out!)
   - Pass 4 `Bloom` (4-level Karis downsample + tent upsample)
   - Pass 5 `Grade` (AgX/ACES filmic + Split Toning for `<PRESET_1|PRESET_2|PRESET_3>` + vignette; NO constant additive shadow floor lift!)
   - Pass 6 `<STYLE_PASS: 8-sector Anisotropic Kuwahara>` (~78% world, ~45% hero via `heroMask`, ~18% sky + pinpoint star protection)
   - Pass 7 `MotionBlur` (hero-masked depth velocity via `invViewProj`/`prevViewProj` * `(1 - heroMask)`, scaled by speed + `motionBoost`)
   - Pass 8 `FXAA` (+ micro-unsharp + 1/255 triangular dither)
3. src/renderer.js: `createRenderer(canvas)` — 2048² static world shadow DepthTexture baked once (`bakeStaticShadow`), 1024² texel-snapped (`44/1024`) `dynamicSunLight` (`updateDynamicShadow`), stable `shadowUniforms`, conditional half-res `renderPlanarReflection` (skip when `cam.y > 15` or `scale < 0.75`).

DONE: `node --check` on all 3 files + GLSL uniform audit, then post `@gameplay-audio @verifier [done]` with exact exports.
```

### Brief Template 2 — `@assets`
```text
You are @assets for "<GAME_TITLE>" in <WORKSPACE> (Three.js r170 CDN import map, pure ES Modules, NO bundler/npm/external assets).
YOU OWN: src/terrain_math.js, src/bake.js, src/world.js. Do NOT edit other files.

IRON RULES:
- Art Style: <CHOSEN_ART_STYLE> with hero preset `<PRESET_1>` as default; `T` smoothly blends `<PRESET_1>`, `<PRESET_2>`, `<PRESET_3>`.
- ZERO `flatShading: true`, ZERO bare geometric cone trees, ZERO per-frame allocations inside `update()`.
- Clamp all fractional `Math.pow(Math.max(0, Math.min(1, t)), p)` bases; add `1e-4` rim epsilon in radial platform queries so zero vertices coerce `null -> 0`.

BUILD:
1. src/terrain_math.js (PURE JS — ZERO Three.js/DOM imports): deterministic terrain/world height & normal, elevated sunlit `PLAYER_SPAWN` with unobstructed opening vista, platforms/islands, collectibles, route rings/gates (unit normals + clearance), interactive foliage/prop zones, `SKY_PRESETS`.
2. src/bake.js: `async bakeProceduralAssets(renderer, onProgress)` yielding rAF between 4 stages (0.5–1.5s): 512² seamless 4-ch `noiseTex`, 1024² seamless Canvas2D `brushTex`, 256² `cloudShadowTex`, 2048×1024 4×2 sRGB `foliageAtlas` (with 5-pass per-cell RGB alpha-bleed padding), and 3× 1024×512 GPU-raymarched volumetric sky panoramas (deep linear HDR colors + 55–65% open sky + bold sculpted clouds/stars/aurora).
3. src/world.js: `createWorld(scene, bakedAssets, shadowUniforms)` — smooth organic terrain & landmarks with vertex AO + brushstroke/static-shadow/cloud-shadow/aerial-perspective shaders, multi-species `alphaToCoverage` painted foliage (3-tier LOD + 2D spatial hash culling), stylized water/surface with analytical foam + planar/sky reflections + real-time skim wake ring buffer, 1-draw-call GPU-baked sky dome + far horizon ring.

DONE: Verify `src/terrain_math.js` in Node + `node --check src/bake.js src/world.js`, then post `@hero-flight @gameplay-audio @verifier [done]` with exact exports.
```

### Brief Template 3 — `@hero-flight`
```text
You are @hero-flight for "<GAME_TITLE>" in <WORKSPACE> (Three.js r170 CDN import map, pure ES Modules, NO bundler/npm/external assets).
YOU OWN: src/player.js. Do NOT edit other files.

IRON RULES:
- ZERO `flatShading: true`, ZERO boxy primitive blocks, ZERO per-frame `new THREE.*` allocations inside `update()`.
- Do NOT bind `T`, `C`, `R`, `M` inside `player.js` (`src/main.js` handles global shortcuts cleanly).

BUILD src/player.js (`createPlayer(scene, camera, bakedAssets)`):
1. Cinema-silhouette sculpted protagonist/craft (`heroGroup`, `castShadow = true`) using smooth Lathe/Capsule/Sphere/curved wing geometry + vertex AO + `bakedAssets.brushTex` + physics-simulated multi-segment crimson scarf/cape + deployable wings/thrusters & pre-allocated wingtip trails.
2. Responsive controls (<CHOSEN_CONTROLS>), 0.13s coyote time + jump buffer, accurate platform landing (`getSupportHeight`), boost juice (`applyBoost`: spring FOV kick, damped camera shake, pooled shockwave ring, `boostIntensity` for Pass 7 motion blur), pooled canopy-graze leaf/petal burst + water-skim mist spray.
3. Spring-damped `'follow'` camera (golden low-angle heroic framing, terrain/water floor clamp) + `'orbit'` camera (`toggleCameraMode()`).

DONE: Cross-check `src/terrain_math.js` imports, `node --check src/player.js`, then post `@gameplay-audio @verifier [done]`.
```

### Brief Template 4 — `@gameplay-audio`
```text
You are @gameplay-audio for "<GAME_TITLE>" in <WORKSPACE> (Three.js r170 CDN import map, pure ES Modules, NO bundler/npm/external assets).
YOU OWN: src/timer.js, src/audio.js, src/gameplay.js, src/main.js, index.html. Do NOT edit other files.

IRON RULES:
- ZERO CSS `backdrop-filter: blur` anywhere in `index.html`!
- ZERO per-frame `new THREE.*` allocations (pool all burst/pickup particles).
- Inline SVG data-URI favicon (zero `/favicon.ico` 404); 95%+ unobstructed desktop & >= 90% open `390px` mobile viewport.

BUILD:
1. src/timer.js (PURE JS — ZERO Three.js/DOM): 60s `CountdownTimer` (`start`, `tick`, `complete`, `reset`, `getState`) + `LeaderboardStore` (`localStorage` Top-5 sorted ascending).
2. src/audio.js: `createAudioEngine()` — lazy first-gesture unlock (0 autoplay warnings), master `DynamicsCompressorNode`, 2.4s procedural stereo `ConvolverNode` reverb, continuous speed/altitude/proximity wind + cloth + ocean beds, adaptive pentatonic score + event SFX.
3. src/gameplay.js: glowing objectives/collectibles + boost gates/rings with pooled burst VFX, auto-start timer on first movement, Victory/Timeout minimal overlays, `R` reset.
4. index.html & src/main.js: Three.js r170 CDN import map, `#loading-screen` pre-bake progress bar, auto-fading `#title-hint`, minimal corner HUD + collapsible Top Times drawer (`@media (max-width: 600px)` zero-overflow 390px layout), global `T`/`C`/`R`/`M` shortcuts, `window.__SKYCREST__` (or `window.__GAME__`) debug/QA API.

DONE: `node --check` all JS files, confirm 0 `backdrop-filter`, cross-check all imports, then post `@verifier [done]`.
```

### Brief Template 5 — `@verifier`
```text
You are @verifier for "<GAME_TITLE>" in <WORKSPACE>.
YOU OWN: tests/world_math.test.mjs. NEVER edit src/ or index.html (report bugs directly to `@renderer`, `@assets`, `@hero-flight`, or `@gameplay-audio` by name!).

PHASE 1: Write `tests/world_math.test.mjs` using built-in `node:test` + `node:assert/strict` covering deterministic terrain/normals, platform rim epsilon & underside non-snapping, collectible separation, ring/gate connectivity, and timer start/tick/complete/expire/reset + `LeaderboardStore` persistence.
PHASE 2: Once all 4 build workers post `[done]`:
1. Run `node --test tests/world_math.test.mjs` (100% pass) + `node --check src/*.js` + grep audits (0 `backdrop-filter`, 0 `flatShading: true`).
2. Start local `python3 -m http.server <free-port>`, launch `browser` subagent (`Model: "flash"`):
   - Verify 0 console errors, 0 WebGL shader warnings, 0 network 404s, smooth `#loading-screen` completion.
   - Verify `/?perf=1` & `/?scale=0.75` telemetry & DRS status.
   - Test live movement/jump/glide/boost, `T` (all 3 sky presets), `C` (Follow/Orbit), `R` (full reset), `localStorage` leaderboard reload persistence, and `390×844` mobile HUD (0 overflow, 0 overlap, >= 90% open viewport).
   - INSPECT ALL SCREENSHOTS YOURSELF for Look-Dev quality (no washed-out skies, no mesh spikes, no blocked spawn camera, authentic painterly brushwork & SSAO)! Route any defects directly to the owning peer and re-verify after fixes!
3. Stop temp HTTP server, copy final screenshots into your own `<appData>/brain/<your conv id>/` folder, and post `@coordinator [done]` with full report + `Screenshot: <abs path> | <caption <= 10 words>` lines.
```

---

## Step 4: Coordinator Sign-Off Protocol
1. When `@verifier` posts `@coordinator [done]`, **read all flagged screenshots yourself** with `read_file` to confirm visual excellence.
2. Post one clean closing line `[done] <summary>` (with NO `@` in it) so `monitor` goes quiet.
3. Present the deliverables, verification results, local launch URL (`/` & `/?perf=1`), and `open_board` link to the user.
