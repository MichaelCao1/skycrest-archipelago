# Skycrest Archipelago

> **吉卜力 / 水粉动画电影级实时 3D 浮空群岛滑翔探索网页游戏**  
> A Ghibli / gouache cinema-grade real-time 3D floating-island gliding game built with pure ES Modules + Three.js r170 CDN import map — **zero bundler, zero `npm install`, zero external `.glb`/`.png`/`.mp3` runtime assets**.

[![Live Preview](https://img.shields.io/badge/Play_Now-GitHub_Pages-2ea44f?style=for-the-badge)](https://michaelcao1.github.io/skycrest-archipelago/)
[![Perf Mode](https://img.shields.io/badge/Telemetry-?perf=1-3b82f6?style=for-the-badge)](https://michaelcao1.github.io/skycrest-archipelago/?perf=1)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)](./LICENSE)

---

## Live Preview / 在线试玩

- **标准体验（Play Now）**：https://michaelcao1.github.io/skycrest-archipelago/
- **开启实时性能与 8-Pass 耗时探针**：https://michaelcao1.github.io/skycrest-archipelago/?perf=1
- **手动指定渲染缩放（例如 `0.75`）**：https://michaelcao1.github.io/skycrest-archipelago/?perf=1&scale=0.75

---

## Visual Showcase / 实机画面

| Golden Hour（黄金时刻 · 默认） | Azure Daylight（晴空碧海） |
| :---: | :---: |
| ![Golden Hour](./docs/screenshots/ghibli_golden.png) | ![Azure Daylight](./docs/screenshots/ghibli_azure.png) |

| Starlight Aurora（星夜极光） | Ring Boost Gliding & Hero-Masked Motion Blur（穿环滑翔动态模糊） |
| :---: | :---: |
| ![Starlight Aurora](./docs/screenshots/ghibli_aurora.png) | ![Glide Boost](./docs/screenshots/ghibli_glide_boost.png) |

| Live `?perf=1` WebGL2 8-Pass Telemetry | 390px Mobile Responsive HUD（零溢出 / 92.6% 无遮挡） |
| :---: | :---: |
| ![Perf Overlay](./docs/screenshots/ghibli_perf_overlay.png) | ![Mobile 390px HUD](./docs/screenshots/ghibli_mobile_390.png) |

---

## Key Features / 核心特性

### 1. 8-Pass WebGL2 HDR Painterly Pipeline (`src/renderer.js`, `src/postprocess.js`, `src/perf.js`)
- **Pass 1 (`Scene` + Hero Mask)**：`RGBA16F` + 4x MSAA（不支持时自动回退）HDR 渲染 + 可读 `DepthTexture` + 半分辨率主角遮罩。
- **Pass 2 (`SSAO`)**：半分辨率黄金角多点采样 + 深度双边模糊 + 冷蓝紫色偏阴影。
- **Pass 3 (`GodRays`)**：1/4 分辨率静态阴影图光线步进 + Henyey-Greenstein 体积丁达尔光束。
- **Pass 4 (`Bloom`)**：4 级 Karis 下采样 + 帐篷滤波上采样柔和辉光。
- **Pass 5 (`Grade`)**：AgX/ACES 电影级色调映射 + 冷阴影 / 暖高光分离调色（Split Toning）+ 轻暗角。
- **Pass 6 (`Kuwahara`)**：8 扇区各向异性桑原水粉滤镜（世界 ~78% / 主角 ~45% / 天空星点保护）。
- **Pass 7 (`MotionBlur`)**：基于 `invViewProj` 与 `prevViewProj` 的主角遮罩速度动态模糊（穿环滑翔背景拉丝、前景主角锐利）。
- **Pass 8 (`FXAA`)**：轻量 FXAA + 微锐化 + 1/255 三角抖动消除天空色带。
- **动静分离阴影与 DRS 自保**：2048² 启动一次性烘焙全岛静态阴影 + 1024² 世界空间纹素对齐动态主角阴影 + 90 帧动态分辨率缩放（DRS）。

### 2. Startup Pre-Baked Procedural Art & World (`src/bake.js`, `src/world.js`, `src/terrain_math.js`)
- 启动阶段分步预烘焙：512² 4 通道无缝噪声图（FBM / Ridged / Worley / Detail）、1024² Canvas2D 无缝水粉笔触图、2048×1024 8 格手绘树叶/樱花/金秋/草丛/藤蔓/水雾图集（含溢色防暗边）、256² 流动云影图、以及 3 套 1024×512 GPU 光线步进立体积云/极光全景图（运行时 1 Draw Call 采样）。
- 多树种 `alphaToCoverage` 蓬松手绘树冠（松林 / 樱花 / 金秋阔叶 / 草甸），3 级 LOD + 2D 空间哈希裁剪；带悬瀑水雾与垂藤的 4 座浮空岛；带解析海岸白沫、低空平面反射与擦水尾迹的水彩海洋。

### 3. Protagonist Flight Feel & Continuous Web Audio (`src/player.js`, `src/audio.js`, `src/gameplay.js`)
- 柔和有机建模探险者 + 8 段 Verlet 物理飘动鲜红围巾 + 水粉布纹展开滑翔翼与翼尖气流拖尾。
- 8 颗发光水晶 + 6 个连接四座浮空岛的悬浮加速光环 + 60 秒挑战倒计时 + `localStorage` Top-5 最佳用时排行榜。
- 穿环 FOV 拉宽 + 镜头震动 + 对象池音爆环；擦树落叶/樱花爆发；擦水水雾；纯 Web Audio 连续动态声景（主压缩器 + 2.4s 程序化立体声卷积混响 + 速度/高度风声、翼布拍动、近水海浪与五声音阶配乐）。

---

## Controls / 操作指南

| Key / Input | Action |
|---|---|
| `WASD` / `Arrow Keys` | Move & steer in mid-air（首次移动自动启动 60s 倒计时） |
| `Space` | Jump（含土狼时间 & 跳跃缓冲）/ 空中展开滑翔翼 |
| `Shift` | Ground sprint / high-speed glide & dive surge |
| `Mouse Drag` / `Wheel` | Look around / zoom in Orbit mode |
| `T` | Cycle sky presets: **Golden Hour → Azure Daylight → Starlight Aurora** |
| `C` | Toggle **Follow** / **Orbit** camera |
| `M` | Mute / unmute dynamic Web Audio soundscape |
| `R` | Reset 60s timer, crystals, rings & spawn position |

---

## Local Run & Tests / 本地运行与测试

No build tools or `npm install` required:

```bash
# 1. Start a local static server
python3 -m http.server 8080

# Open http://localhost:8080/ (or http://localhost:8080/?perf=1)

# 2. Run built-in Node unit tests (17 tests covering terrain, islands, crystals, rings, timer & leaderboard)
node --test tests/world_math.test.mjs
```

---

## Included Agent Skill SOP / 附带 3D 游戏开发 SOP Skill

This repository also open-sources the reusable Antigravity / Agent SOP skill distilled from building **Skycrest Archipelago** (including `/grill-me` discovery, **Swarm Parallel** & **Solo Single-Agent** prompt branches, and the full 8-pass HDR / Look-Dev playbook):

- [`.agents/skills/web-3d-game-sop/SKILL.md`](./.agents/skills/web-3d-game-sop/SKILL.md)
- [`.agents/skills/web-3d-game-sop/references/render-art-lookdev.md`](./.agents/skills/web-3d-game-sop/references/render-art-lookdev.md)
- [`.agents/skills/web-3d-game-sop/references/prompt-branch-swarm.md`](./.agents/skills/web-3d-game-sop/references/prompt-branch-swarm.md)
- [`.agents/skills/web-3d-game-sop/references/prompt-branch-solo.md`](./.agents/skills/web-3d-game-sop/references/prompt-branch-solo.md)

---

## Project Structure / 项目结构

```text
├── index.html                  # Three.js r170 CDN import map, inline SVG favicon, zero-blur minimal HUD
├── src/
│   ├── perf.js                 # 90-frame DRS & ?perf=1 / ?scale= telemetry
│   ├── postprocess.js          # WebGL2 8-pass HDR + SSAO + GodRays + Bloom + Kuwahara + MotionBlur + FXAA
│   ├── renderer.js             # Renderer, 2048² static shadow bake, 1024² texel-snapped hero shadow
│   ├── terrain_math.js         # Zero-Three.js deterministic world, islands, crystals, rings & canopies
│   ├── bake.js                 # Startup procedural baking (noise, gouache brush, foliage atlas, sky panoramas)
│   ├── world.js                # Painterly terrain, waterfalls, LOD foliage, watercolor ocean, sky dome
│   ├── player.js               # Sculpted hero, Verlet scarf, glider, boost juice & spring cameras
│   ├── timer.js                # Zero-DOM 60s CountdownTimer & localStorage LeaderboardStore
│   ├── audio.js                # Continuous dynamic Web Audio soundscape + 2.4s procedural stereo reverb
│   ├── gameplay.js             # 8 glowing crystals, 6 boost rings, pooled bursts, HUD & challenge loop
│   └── main.js                 # Async pre-bake boot flow, frame loop, shortcuts & QA bridge
├── tests/
│   └── world_math.test.mjs     # Built-in Node unit test suite (17/17 passing)
├── docs/screenshots/           # Verified Chromium screenshots for README showcase
└── .agents/skills/             # Open-sourced web-3d-game-sop reusable Agent Skill
```

## License

Released under the [MIT License](./LICENSE).
