# Prompt Branch B — Solo Single-Agent Execution SOP (Non-Swarm)

Use this branch after `/grill-me` when `/swarm` is **not** active or the user chooses **Solo Single-Agent Mode**. Build the exact same cinema-grade architecture in a strict 6-stage dependency order so every layer compiles, runs, and stays verifiable without rework.

Read [render-art-lookdev.md](./render-art-lookdev.md) first so every shader, pre-bake texture, and pitfall guard is applied on the first write.

---

## Execution Checklist

```text
Solo Build Progress:
- [ ] Stage 1: Pure Math & State Foundations (`src/terrain_math.js`, `src/timer.js`) + Node Tests (`tests/world_math.test.mjs`)
- [ ] Stage 2: WebGL2 Renderer, Split Shadows, DRS & 8-Pass HDR Pipeline (`src/perf.js`, `src/postprocess.js`, `src/renderer.js`)
- [ ] Stage 3: Startup Procedural Pre-Baking & Painterly World (`src/bake.js`, `src/world.js`)
- [ ] Stage 4: Sculpted Protagonist, Flight/Action Juice & Spring Cameras (`src/player.js`)
- [ ] Stage 5: Core Loop, Continuous Web Audio & Minimal Zero-Blur UI (`src/audio.js`, `src/gameplay.js`, `src/main.js`, `index.html`)
- [ ] Stage 6: Static Audits, Local Server & Live Browser Look-Dev + Perf QA
```

---

## Stage 1 — Pure Math, State & Instant Unit Tests
1. Write `src/terrain_math.js` (ZERO `'three'` / DOM imports):
   - Export deterministic `getTerrainHeight`, `getTerrainNormal`, platform/island definitions with `1e-4` rim epsilon (`getIslandSurfaceHeight`, `getSupportHeight` that never snaps upward through undersides), elevated sunlit `PLAYER_SPAWN` with clear sightline corridor, collectible & boost-ring coordinates, interactive canopy/prop zones, and 3 `SKY_PRESETS` (hero preset first).
2. Write `src/timer.js` (ZERO `'three'` / DOM imports):
   - Export `CountdownTimer` (`start`, `tick`, `complete`, `reset`, `getState`) and `LeaderboardStore` (`localStorage`-backed Top-5 ascending with safe fallback when `localStorage` is absent).
3. Write `tests/world_math.test.mjs` (`node:test` + `node:assert/strict`) and **run `node --test tests/world_math.test.mjs` immediately**. Do not advance until 100% pass!

## Stage 2 — Renderer, Split Shadows, DRS & 8-Pass HDR Pipeline
1. Write `src/perf.js`: `?perf=1` zero-blur monospace overlay, `?scale=` manual clamp (`0.4..1.5`), and `Float32Array(90)` DRS (`>40/90` frames `>20.5ms` → `-0.1` down to `0.55`).
2. Write `src/postprocess.js`: WebGL2 `RGBA16F` (+ probed 4x MSAA fallback) 8-pass pipeline (`Scene` + Hero Mask → half-res colored `SSAO` → quarter-res tight-cone `GodRays` → 4-level Karis `Bloom` → AgX/ACES + Split Toning `Grade` without constant floor lift → 8-sector anisotropic `Kuwahara` with hero softening & star protection → Hero-Masked velocity `MotionBlur` → `FXAA` + micro-unsharp + 1/255 dither).
3. Write `src/renderer.js`: lock `setPixelRatio(1)`, `antialias: false`, `NoToneMapping`, `SRGBColorSpace`; 2048² one-shot static world shadow bake + 1024² texel-snapped hero dynamic shadow + conditional half-res planar water reflection (`cam.y <= 15 && scale >= 0.75`).
4. Run `node --check src/perf.js src/postprocess.js src/renderer.js`.

## Stage 3 — Startup Pre-Baking & Painterly World
1. Write `src/bake.js`: 4 rAF-yielded stages baking 512² periodic 4-ch `noiseTex`, 1024² seamless Canvas2D `brushTex`, 256² `cloudShadowTex`, 2048×1024 4×2 sRGB `foliageAtlas` (with 5-pass per-cell alpha-bleed padding), and 3× 1024×512 GPU-raymarched volumetric sky panoramas (deep linear HDR values, 55–65% open sky, sculpted cumulus towers / aurora curtains / crisp stars).
2. Write `src/world.js`: smooth organic terrain & landmarks (ZERO `flatShading: true`), vertex AO, brushstroke/static-shadow/cloud-shadow/aerial-perspective shaders, multi-species `alphaToCoverage` painted foliage (ZERO bare cones; 3-tier LOD + 2D spatial hash culling), watercolor ocean with clamped `Math.pow` waterfalls, shore foam & 24-slot skim wake ring buffer, and 1-draw-call sky dome.
3. Run `node --check src/bake.js src/world.js`.

## Stage 4 — Sculpted Protagonist, Flight Feel & Cameras
1. Write `src/player.js`: smooth Lathe/Capsule/Sphere protagonist (`heroGroup`, `castShadow = true`) + vertex AO + `brushTex` + 8-segment Verlet physics crimson scarf + deployable cambered wings & twin airflow ribbons; responsive controls + coyote time/jump buffer + boost juice (FOV kick, shake, pooled shockwave, `boostIntensity`) + pooled canopy-graze leaf/petal burst & water-skim spray; spring-damped `'follow'` (slightly upward golden framing, terrain/water floor clamp) and `'orbit'` cameras. Never bind `T`/`C`/`R`/`M` inside `player.js`.
2. Run `node --check src/player.js`.

## Stage 5 — Gameplay Loop, Continuous Web Audio & Minimal Cinema UI
1. Write `src/audio.js`: lazy first-gesture unlock, `DynamicsCompressorNode` + 2.4s procedural stereo `ConvolverNode` reverb, continuous modulated wind/cloth/ocean beds, adaptive pentatonic score, and reactive SFX.
2. Write `src/gameplay.js`: glowing collectibles + boost rings/gates with pre-allocated `InstancedMesh` burst pools, 60s auto-start timer, Top-5 `localStorage` leaderboard, minimal overlays, `R` reset.
3. Write `index.html` & `src/main.js`: Three.js r170 CDN import map, inline SVG data-URI favicon, **ZERO `backdrop-filter`**, `#loading-screen` progress bar, auto-fading `#title-hint`, minimal corner HUD (`>= 95%` open desktop / `>= 90%` open `390px` mobile), central `T`/`C`/`R`/`M` shortcuts, and `window.__SKYCREST__` (or `window.__GAME__`) QA bridge.
4. Run `node --check src/*.js` and re-run `node --test tests/world_math.test.mjs`.

## Stage 6 — Mandatory Verification & Visual Look-Dev Fix Loop
1. Run static grep audits: confirm `0` occurrences of `backdrop-filter` in `index.html`/`src/perf.js` and `0` occurrences of `flatShading: true` in `src/`.
2. Launch a local static server (`python3 -m http.server <port> --bind 127.0.0.1`) and open it with the `browser` subagent (`Model: "flash"`):
   - Confirm **0 console errors**, **0 WebGL shader warnings**, **0 network 404s**, and clean pre-bake loading bar completion.
   - Check `/?perf=1` and `/?scale=0.75` (record FPS, Draw Calls, pass timings, scale override).
   - Test movement/jump/glide/boost, `T` (all 3 sky presets), `C` (camera mode), `R` (reset), `localStorage` leaderboard across reload, and `390×844` mobile HUD (`scrollWidth <= 390`, 0 overlaps).
3. **Read every captured screenshot with `read_file`!** If you spot washed-out skies, mesh spikes, shader banding, blocked framing, or HUD overlap, fix the root cause immediately and re-capture until the visuals match animated-film Look-Dev standards.
4. Keep the local server running (or provide the exact one-line launch command) and report verified results + live URL to the user.
