// Main Application Entry — Async Procedural Asset Baking, 8-Pass HDR Pipeline Orchestration,
// Zero-Allocation Game Loop, Input Shortcuts & window.__SKYCREST__ Inspection API.

import * as THREE from 'three';
import { WATER_LEVEL, RING_CONFIGS } from './terrain_math.js';
import { createRenderer } from './renderer.js';
import { bakeProceduralAssets } from './bake.js';
import { createWorld } from './world.js';
import { createPlayer } from './player.js';
import { createAudioEngine } from './audio.js';
import { createGameplay } from './gameplay.js';

const canvas = document.getElementById('game-canvas');
const loadingScreen = document.getElementById('loading-screen');
const loadingBarFill = document.getElementById('loading-bar-fill');
const loadingStageEl = document.getElementById('loading-stage');
const loadingPercentEl = document.getElementById('loading-percent');

function setLoadingProgress(fraction, label) {
  const clamped = Number.isFinite(fraction)
    ? Math.max(0, Math.min(1, fraction))
    : 0;
  const pct = Math.round(clamped * 100);
  if (loadingBarFill) {
    loadingBarFill.style.width = `${Math.max(4, pct)}%`;
  }
  if (loadingPercentEl) {
    loadingPercentEl.textContent = `${pct}%`;
  }
  if (label && loadingStageEl) {
    loadingStageEl.textContent = label;
  }
}

function hideLoadingScreen() {
  if (!loadingScreen) return;
  loadingScreen.classList.add('is-hidden');
  window.setTimeout(() => {
    loadingScreen.classList.add('is-done');
  }, 460);
}

function nextAnimationFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

async function boot() {
  setLoadingProgress(0.05, 'Initializing WebGL2 HDR pipeline…');

  const rendererBundle = createRenderer(canvas);
  const scene = new THREE.Scene();

  const initWidth = Math.max(1, window.innerWidth);
  const initHeight = Math.max(1, window.innerHeight);
  const camera = new THREE.PerspectiveCamera(60, initWidth / initHeight, 0.15, 950);

  // Ensure dynamic shadow directional light & target belong to scene
  if (rendererBundle.dynamicSunLight && !rendererBundle.dynamicSunLight.parent) {
    scene.add(rendererBundle.dynamicSunLight);
    if (
      rendererBundle.dynamicSunLight.target &&
      !rendererBundle.dynamicSunLight.target.parent
    ) {
      scene.add(rendererBundle.dynamicSunLight.target);
    }
  }

  // Stage 1: Startup procedural pre-baking (noise, brushstrokes, foliage atlas, sky panoramas, cloud shadow)
  const bakedAssets = await bakeProceduralAssets(
    rendererBundle.renderer,
    (fraction, label) => {
      setLoadingProgress(0.08 + fraction * 0.78, label || 'Painting skies & foliage…');
    }
  );

  // Stage 2: Build painterly world, protagonist, audio soundscape & gameplay loop
  setLoadingProgress(0.89, 'Sculpting islands & sky rings…');
  await nextAnimationFrame();

  const world = createWorld(scene, bakedAssets, rendererBundle.shadowUniforms);
  const player = createPlayer(scene, camera, bakedAssets);
  const audio = createAudioEngine();
  const gameplay = createGameplay({ scene, world, player, audio, bakedAssets });

  // Bind drifting cloud shadow map & initial sky look preset (immediate snap on boot)
  if (bakedAssets?.cloudShadowTex) {
    rendererBundle.setCloudShadowMap?.(bakedAssets.cloudShadowTex);
  }
  const initialPresetId = world.getSkyPreset?.() || 'golden';
  rendererBundle.setLookPreset?.(initialPresetId, { immediate: true });

  // Stage 3: Bake static archipelago shadow map once for initial golden-hour sun angle
  setLoadingProgress(0.96, 'Baking golden-hour light…');
  await nextAnimationFrame();

  rendererBundle.bakeStaticShadow?.(
    scene,
    world.getSunDirection?.(),
    player.getHeroGroup?.()
  );

  rendererBundle.resize?.(initWidth, initHeight);

  // Responsive leaderboard drawer: always starts collapsed for cinema viewport clarity;
  // also collapses automatically if switching into narrow mobile width.
  const mobileMediaQuery = window.matchMedia('(max-width: 600px)');
  gameplay.setLeaderboardOpen(false);
  const handleMediaChange = (event) => {
    if (event.matches) {
      gameplay.setLeaderboardOpen(false);
    }
  };
  if (typeof mobileMediaQuery.addEventListener === 'function') {
    mobileMediaQuery.addEventListener('change', handleMediaChange);
  } else if (typeof mobileMediaQuery.addListener === 'function') {
    mobileMediaQuery.addListener(handleMediaChange);
  }

  // Lazily unlock Web Audio strictly on real user gestures (zero autoplay warnings)
  // and fade out the minimal cinema entry title hint on first input.
  const handleFirstGesture = (event) => {
    audio.unlock();
    if (event?.type === 'keydown' || event?.target === canvas) {
      gameplay.dismissTitleHint();
    }
  };
  window.addEventListener('pointerdown', handleFirstGesture, {
    capture: true,
    passive: true,
  });
  window.addEventListener('keydown', handleFirstGesture, {
    capture: true,
    passive: true,
  });

  // Pre-allocated scratch vector for ring boost test helper (zero per-call allocs)
  const testBoostDir = new THREE.Vector3();

  // ---- Coordinated Actions ----
  function syncRendererForSkyPreset(info) {
    const presetId = info?.id || world.getSkyPreset?.() || 'golden';
    rendererBundle.setLookPreset?.(presetId);
    if (info?.sunChanged !== false) {
      rendererBundle.bakeStaticShadow?.(
        scene,
        world.getSunDirection?.(),
        player.getHeroGroup?.()
      );
    }
  }

  function setSkyPreset(presetId) {
    const info =
      world.setSkyPreset(presetId) ||
      world.getSkyPresetInfo?.() || { id: world.getSkyPreset?.() || presetId };
    syncRendererForSkyPreset(info);
    gameplay.notifySkyPresetChanged(info);
    return info;
  }

  function cycleSkyPreset() {
    const info =
      world.cycleSkyPreset() ||
      world.getSkyPresetInfo?.() || { id: world.getSkyPreset?.() };
    syncRendererForSkyPreset(info);
    gameplay.notifySkyPresetChanged(info);
    return info;
  }

  function toggleCameraMode() {
    const mode = player.toggleCameraMode();
    gameplay.notifyCameraModeChanged(mode);
    return mode;
  }

  function resetRun() {
    return gameplay.reset();
  }

  function teleportToRing(ringIndex = 0) {
    if (!Array.isArray(RING_CONFIGS) || RING_CONFIGS.length === 0) {
      return null;
    }
    const idx = ((ringIndex | 0) % RING_CONFIGS.length + RING_CONFIGS.length) % RING_CONFIGS.length;
    const ring = RING_CONFIGS[idx];
    const nx = ring.normal?.x ?? 0;
    const ny = ring.normal?.y ?? 0;
    const nz = ring.normal?.z ?? -1;
    const yaw = Math.atan2(nx, nz);
    // Place hero slightly ahead of the ring entrance along -normal so gliding forward enters cleanly
    player.teleportTo?.(
      ring.x - nx * 4.5,
      ring.y - ny * 4.5 - 0.9,
      ring.z - nz * 4.5,
      yaw
    );
    gameplay.dismissTitleHint();
    return { index: idx, id: ring.id, x: ring.x, y: ring.y, z: ring.z };
  }

  function triggerBoostTest(ringIndex = 0) {
    if (!Array.isArray(RING_CONFIGS) || RING_CONFIGS.length === 0) {
      testBoostDir.set(0, 0.2, -1).normalize();
      player.applyBoost?.(testBoostDir, 26, 12.5);
      return getGameState();
    }
    const idx = ((ringIndex | 0) % RING_CONFIGS.length + RING_CONFIGS.length) % RING_CONFIGS.length;
    const ring = RING_CONFIGS[idx];
    const nx = ring.normal?.x ?? 0;
    const ny = ring.normal?.y ?? 0;
    const nz = ring.normal?.z ?? -1;
    const yaw = Math.atan2(nx, nz);

    // Position hero inside the boost ring center and immediately step gameplay to trigger ring + boost
    player.teleportTo?.(ring.x, ring.y - 0.9, ring.z, yaw);
    gameplay.dismissTitleHint();
    gameplay.update(0.016, elapsedSeconds);
    return getGameState();
  }

  function getGameState() {
    const pState = player.getState();
    const gState = gameplay.getState();
    const skyPreset = world.getSkyPreset();
    const skyPresetInfo = world.getSkyPresetInfo?.() || { id: skyPreset };
    const perfMetrics = rendererBundle.getMetrics?.() || null;
    return {
      ready: true,
      skyPreset,
      skyPresetInfo,
      cameraMode: pState.cameraMode,
      crystalsCollected: gState.crystalsCollected,
      totalCrystals: gState.totalCrystals,
      ringsPassed: gState.ringsPassed,
      totalRings: gState.totalRings,
      timer: gState.timer,
      muted: gState.muted,
      overlay: gState.overlay,
      leaderboard: gState.leaderboard,
      player: pState,
      gameplay: gState,
      perf: perfMetrics,
    };
  }

  // ---- Wire Minimal Cinema HUD Buttons (blur after click so Space never re-triggers focus) ----
  function bindButton(id, handler) {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      audio.unlock();
      handler();
      btn.blur();
    });
  }

  bindButton('btn-sky-preset', cycleSkyPreset);
  bindButton('btn-camera-mode', toggleCameraMode);
  bindButton('btn-reset', resetRun);
  bindButton('btn-mute', () => gameplay.toggleMute());
  bindButton('btn-leaderboard', () => gameplay.toggleLeaderboard());
  bindButton('btn-leaderboard-close', () => gameplay.setLeaderboardOpen(false));
  bindButton('btn-play-again', resetRun);
  bindButton('hud-timer-pill', () => {
    if (gameplay.getState().timer.status === 'idle') {
      gameplay.startTimer();
    }
  });

  // ---- Global Keyboard Shortcuts (T, C, R, M) ----
  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return;
    }

    const code = event.code;
    const key = (event.key || '').toLowerCase();

    if (code === 'KeyT' || key === 't') {
      event.preventDefault();
      cycleSkyPreset();
    } else if (code === 'KeyC' || key === 'c') {
      event.preventDefault();
      toggleCameraMode();
    } else if (code === 'KeyR' || key === 'r') {
      event.preventDefault();
      resetRun();
    } else if (code === 'KeyM' || key === 'm') {
      event.preventDefault();
      gameplay.toggleMute();
    }
  });

  // ---- Resize Handling ----
  function handleResize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    rendererBundle.resize?.(width, height);
  }
  window.addEventListener('resize', handleResize);

  // ---- Public Verification & Debug API ----
  window.__SKYCREST__ = {
    getState: getGameState,
    setSkyPreset,
    cycleSkyPreset,
    toggleCameraMode,
    startTimer: () => gameplay.startTimer(),
    reset: resetRun,
    getLeaderboard: () => gameplay.getLeaderboard(),
    recordRun: (entry) => gameplay.recordRun(entry),
    getPerfMetrics: () => rendererBundle.getMetrics?.() || null,
    setRenderScale: (scale) => rendererBundle.setRenderScale?.(scale),
    triggerBoostTest,
    teleportToRing,
  };

  // ---- Zero-Allocation Main Render Loop (dt <= 0.05) ----
  let lastTime = performance.now();
  let elapsedSeconds = 0;

  // Reusable frame-context object so renderFrame receives zero per-frame allocations!
  const frameParams = {
    scene,
    camera,
    heroGroup: player.getHeroGroup?.() || null,
    sunDirection: world.getSunDirection?.() || null,
    skyPresetId: initialPresetId,
    dt: 0,
    motionBoost: 0,
  };

  function stepFrame(dt) {
    elapsedSeconds += dt;

    player.update(dt, elapsedSeconds);
    gameplay.update(dt, elapsedSeconds);

    const pState = player.getState();
    const pPos = player.getPosition();

    // Push live foam wake trail into watercolor ocean when skimming water
    if (pState?.skimmingWater && pPos) {
      const wakeStrength = Math.max(0.35, Math.min(1.0, (pState.speed || 12) / 22));
      world.pushWaterWake?.(pPos.x, pPos.z, wakeStrength);
    }

    world.update(dt, elapsedSeconds, camera);

    const activePreset = world.getSkyPreset?.() || 'golden';
    const sunDir = world.getSunDirection?.();

    audio.update(dt, pState, activePreset);

    // Update hero-following texel-snapped dynamic shadow light
    if (pPos && sunDir) {
      rendererBundle.updateDynamicShadow?.(pPos, sunDir);
    }

    // Optional half-res planar ocean reflection (skipped automatically when high or low DRS)
    const reflResult = rendererBundle.renderPlanarReflection?.(
      scene,
      camera,
      world.waterMesh,
      WATER_LEVEL
    );
    world.setPlanarReflectionTexture?.(
      reflResult?.texture || null,
      Boolean(reflResult?.active)
    );

    // Execute 8-pass HDR post-processing pipeline with hero-masked motion boost
    frameParams.heroGroup = player.getHeroGroup?.() || null;
    frameParams.sunDirection = sunDir || null;
    frameParams.skyPresetId = activePreset;
    frameParams.dt = dt;
    frameParams.motionBoost = pState?.boostIntensity ?? 0;

    rendererBundle.renderFrame(frameParams);
  }

  // Render first warm-up frame before revealing the live golden-hour vista
  stepFrame(0.016);
  setLoadingProgress(1.0, 'Ready to glide');
  hideLoadingScreen();

  function animate(now) {
    requestAnimationFrame(animate);
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Number.isFinite(rawDt) && rawDt > 0 ? Math.min(rawDt, 0.05) : 0;
    stepFrame(dt);
  }

  requestAnimationFrame(animate);
}

boot().catch((err) => {
  console.error('Skycrest Archipelago boot failed:', err);
  if (loadingStageEl) {
    loadingStageEl.textContent = 'Unable to initialize WebGL2 renderer.';
  }
});
