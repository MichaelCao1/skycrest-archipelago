# Rendering, Procedural Art & Look-Dev Technical Playbook

Use this playbook during implementation (both Swarm and Solo branches) to hit **animated-film real-time 3D quality** on the first build while maintaining high frame rates and zero WebGL2 warnings.

---

## 1. Startup Pre-Baking Pipeline (`src/bake.js`)

Run once at boot over 4–5 `requestAnimationFrame`-yielded stages while displaying a clean progress bar (`0.5–1.5s` total). Zero external images or models.

| Asset | Resolution & Format | Recipe & Why It Matters |
|---|---|---|
| `noiseTex` | `512×512` `RGBA` `DataTexture` (`RepeatWrapping`, mipmapped) | Seamless periodic 4-channel noise: **R** = FBM, **G** = Ridged multifractal, **B** = Worley cellular, **A** = fine detail. Drives terrain shading, water foam, clouds, and wind. |
| `brushTex` | `1024×1024` Canvas2D, linear space, `RepeatWrapping` | Thousands of toroidal-wrapped curved bristle strokes with subtle warm/cool pigment shifts and impasto luminance. Multiplied onto terrain, cliffs, rocks, glider fabric, and clothing to destroy CG plastic smoothness. |
| `foliageAtlas` | `2048×1024` Canvas2D `4×2` (8-cell) sRGB RGBA | Hand-painted botanical clusters: cells 0–3 = 4 tree species (e.g. pine, sakura, autumn maple, meadow broadleaf), cell 4 = wildflower grass tufts, cell 5 = hanging vines, cell 6 = falling leaf/petal particle, cell 7 = soft waterfall/water-skim mist puff. **CRITICAL**: Run 4–5 passes of per-cell RGB alpha-bleed dilation into transparent pixels so mipmaps never bleed black fringes! |
| `skyPanoramas` | `3× 1024×512` GPU `RenderTarget` (`RGBA16F` w/ `UnsignedByte` fallback) | Raymarched volumetric cumulus clouds + Rayleigh/Mie scattering + bright silver linings + stars/aurora ribbons rendered **once** at startup for all 3 presets. Runtime sky dome samples 2 panoramas with smooth `uMix` crossfade in **1 single Draw Call**. |
| `cloudShadowTex` | `256×256` seamless grayscale | Soft drifting cloud density map projected onto terrain and ocean (`uCloudOffset += wind * dt`). |

### Linear HDR Sky Calibration (Avoid Washed-Out Skies!)
Remember that linear `0.38` displays as bright pastel sRGB `~0.65`! Keep linear zenith/night colors deep and rich:
- **Golden Hour (default hero preset)**: Sapphire-cerulean zenith `(0.032, 0.088, 0.30)`, periwinkle-gold mid `(0.14, 0.22, 0.44)`, warm apricot-amber horizon `(0.95, 0.40, 0.14)`, warm gold cloud crowns `(1.45, 0.96, 0.56)` with cool indigo-violet undersides `(0.13, 0.15, 0.34)`.
- **Azure Daylight**: Deep Miyazaki cobalt zenith `(0.018, 0.11, 0.54)`, vivid azure mid `(0.065, 0.32, 0.80)`, luminous cyan horizon `(0.36, 0.68, 0.94)`, crisp white-gold cumulus crowns `(1.45, 1.44, 1.38)` with cool cobalt bases `(0.16, 0.26, 0.52)`.
- **Starlight Aurora**: Velvet midnight zenith `(0.004, 0.008, 0.034)`, navy mid `(0.010, 0.022, 0.075)`, midnight-teal horizon `(0.024, 0.060, 0.14)`, sparse clouds, vibrant emerald/cyan/violet silk aurora curtains, and tight Gaussian pinpoint stars.
- **Cloud Coverage**: Combine a macro cloud-bank mask with vertical turret carving so **55–65% of the sky stays open**, letting towering flat-based cauliflower cumulus clusters read dramatically instead of turning into a 100% grey overcast blanket!

---

## 2. WebGL2 8-Pass HDR Post-Processing (`src/postprocess.js`)

Configure main renderer with `antialias: false`, `renderer.setPixelRatio(1)`, `toneMapping = THREE.NoToneMapping`, `outputColorSpace = THREE.SRGBColorSpace`. Probe `RGBA16F` + `4x MSAA` with clean fallback if unavailable.

| Pass | Resolution | Core Technique & Key Tuning |
|---|---|---|
| **1. Scene + Hero Mask** | `1.0×` (scaled by DRS) + `0.5×` mask | Render 3D scene to `RGBA16F` + readable `DepthTexture`. Render `heroGroup` silhouette white-on-black to `heroMaskRT` so Pass 6 & Pass 7 distinguish hero from background. |
| **2. SSAO** | `0.5×` | 10–12 golden-angle spiral taps from linear depth, `dFdx/dFdy` normals, H+V depth-aware bilateral blur, **cool blue-violet tint** (`uSsaoTint`) for cohesive anime/gouache shadow depth. |
| **3. Volumetric God Rays** | `0.25×` | 16–20 interleaved-gradient-noise (IGN) jittered raymarch steps through baked `uStaticShadowMap` + Henyey-Greenstein (`g ≈ 0.72`) + bilateral upsample. **Tighten cone** (`smoothstep(0.32, 0.97, cosTheta)`, low `skyScale ≈ 0.20`, intensity `golden 0.36 / azure 0.22 / aurora 0.10`) so shafts never wash out the whole sky! |
| **4. Multi-Mip Bloom** | `0.5× → 0.25× → 0.125× → 0.0625×` | 4-level progressive downsample using **Karis average** on the first tap (eliminates specular fireflies) + additive tent-filter upsample. Thresholds: `golden 1.12`, `azure 1.16`, `aurora 0.88`. |
| **5. Grade** | `1.0×` | Combine `HDR * SSAO + GodRays + Bloom` → AgX/ACES filmic tone map → Split Toning (cool indigo shadows / warm honey highlights, **NO additive constant shadow floor lift** that turns night skies grey!) + subtle vignette. |
| **6. Anisotropic Kuwahara** | `1.0×` | Structure tensor (Sobel gradients) + 8 directional Gaussian sectors. Blend weights: **~78% world**, **~45% hero** (via `heroMask` so protagonist stays expressive), **~18% sky** + Sobel pinpoint star protection so stars never blur into squares! |
| **7. Hero-Masked Motion Blur** | `1.0×` | Reconstruct world pos from `DepthTexture` + `invViewProj`, reproject via `prevViewProj`, scale velocity by flight speed + `boostIntensity`, multiply by `(1.0 - heroMask)`. Background streaks cinematically while hero & glider stay razor-sharp! |
| **8. FXAA + Micro-Unsharp + Dither** | `1.0×` to screen | Lightweight luma FXAA + subtle unsharp mask restoring painterly crispness + `1/255` triangular noise dither eliminating 8-bit sky banding. |

---

## 3. Split Shadows, Vegetation LOD & Performance Budget (`src/renderer.js`, `src/perf.js`, `src/world.js`)

- **Static + Dynamic Texel-Snapped Shadows**:
  - Bake a `2048²` static world orthographic `DepthTexture` ONCE after world build (hide `heroGroup` during bake; re-bake only when `T` changes sun angle). Zero per-frame static shadow redraw!
  - Track hero with a tight `1024²` `DirectionalLight` (`[-22, 22]` frustum) whose target snaps in light-view space to exact multiples of `44 / 1024` — zero shadow-edge shimmer during motion.
- **Planar Water Reflection Budget**:
  - Half-res planar reflection looks magical during low water-skimming, but **doubles scene Draw Calls & triangles**. Automatically skip when `camera.position.y > 15` OR DRS `scale < 0.75`!
- **Multi-Species Painterly Foliage (Zero Bare Cones)**:
  - Curved organic trunks + cupped, spherized-normal instanced foliage cards (`alphaToCoverage: true`, alpha-cutout `customDepthMaterial` for accurate shadows), backlit sun translucency, warm-top / cool-violet-bottom canopy AO, gentle vertex wind sway.
  - Use **2–3 LOD tiers** + **2D spatial hash grid culling** writing into pre-allocated `InstancedMesh` buffers with zero per-frame allocations.
- **Dynamic Resolution Scaling (DRS) & Perf Telemetry**:
  - Lock `setPixelRatio(1)`. Track last 90 frames in `Float32Array(90)`: if `!manualScale` and `> 40` frames exceed `20.5ms`, step `scale = Math.max(0.55, scale - 0.1)`.
  - Support `?scale=<float>` (manual override) and `?perf=1` (lightweight no-blur monospace overlay showing FPS, frame ms, per-pass ms, Draw Calls, Triangles, DRS scale, HDR/MSAA flags).

---

## 4. Protagonist Silhouette, Game Feel & Continuous Web Audio

- **Protagonist**: Sculpt smooth organic forms (`LatheGeometry` / `CapsuleGeometry` / `SphereGeometry`) with baked vertex AO + `brushTex` canvas modulation; attach an 8-segment **Verlet physics crimson scarf/cape** and **cambered deployable glider wings** with twin pre-allocated wingtip airflow ribbons.
- **Game Feel ("Juice")**:
  - `0.13s` coyote time + `0.13s` jump buffer + auto-glider unfurl over cliff drops.
  - **Boost / Dash Trigger**: `+12°–14°` spring FOV kick + damped camera shake + pooled expanding sonic-boom shockwave ring + `boostIntensity` ramp driving Pass 7 motion blur.
  - **Environmental Reactivity**: Tree canopy grazing bursts pooled painted leaves/petals (`foliageAtlas` cell 6); low water skimming spawns pooled mist puffs (`foliageAtlas` cell 7) + writes into ocean wake ring-buffer uniform!
- **Continuous Dynamic Web Audio (`src/audio.js`)**:
  - Unlock lazily on first `pointerdown`/`keydown` (zero autoplay warnings).
  - Route through master `DynamicsCompressorNode` + **2.4s procedural stereo `ConvolverNode` reverb** (synthesized once at init).
  - Continuously modulate wind rush (speed/altitude/dive pitch), glider cloth flutter, ocean/waterfall proximity bed, and a gentle pentatonic/lydian ambient score shifting across sky presets — layered with crisp ascending pentatonic pickup/boost SFX.

---

## 5. Battle-Tested Pitfalls (Never Repeat These!)

1. **IEEE-754 Rim-Boundary `null` Spikes**: Radial island height queries like `if (distSq > r * r) return null` fail on ~30–50% of outer ring vertices due to floating-point rounding, coercing `null → 0` in `Float32BufferAttribute` and dragging giant spikes down into the ocean!
   - *Fix*: Add epsilon `distSq > (r + 1e-4) ** 2`, clamp `t = Math.min(1, Math.sqrt(distSq) / r)`, and seal outer rim rings explicitly (`ri === topRings ? island.y : (h ?? island.y)`).
2. **`Math.pow(-eps, fractional)` `NaN` Bounding Sphere Error**: Computing normalized height `t = 1 - (py + h*0.5)/h` produces `-2.22e-16` at the top row → `Math.pow(t, 0.55) === NaN` → Three.js logs `computeBoundingSphere(): Computed radius is NaN`!
   - *Fix*: Always clamp `t = Math.max(0, Math.min(1, ...))` before every fractional `Math.pow`.
3. **Blocked Spawn Sightline**: Spawning halfway down a shadowed slope looking into a hill hides the sky, landmarks, and visual wow factor (especially on `390px` portrait mobile!).
   - *Fix*: Place spawn on an elevated sunlit crest overlook facing the primary vista (`-Z`), carve a clear tree-free sightline corridor ahead, and frame the default Follow camera at a gentle slightly upward heroic pitch (`~0.06–0.16 rad`, `lookYOffset ≈ 2.2–2.4`).
4. **CSS `backdrop-filter: blur` Bottleneck**: Full-width or multi-card glass blur over a fullscreen WebGL2 canvas triggers expensive browser compositor readbacks and hurts mobile/laptop FPS.
   - *Fix*: Use clean translucent dark pills (`rgba(14, 19, 32, 0.44)` + subtle hairline border + text-shadow), ZERO `backdrop-filter`, and auto-fade title hints on first input so >= 95% of the viewport stays unobstructed.
5. **Key Double-Binding Bugs**: Never bind global toggles (`T`, `C`, `R`, `M`) in both `player.js` and `main.js`; keep `player.js` strictly to movement/jump/glide/sprint and dispatch global shortcuts centrally in `main.js`.
