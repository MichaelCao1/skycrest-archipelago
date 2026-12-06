// Core Gameplay Loop, Sculpted Luminous Crystals, Floating Boost Rings,
// Zero-Allocation Particle Pools, 60s Countdown, Leaderboard & Minimal Cinema HUD.

import * as THREE from 'three';
import { CRYSTAL_CONFIGS, RING_CONFIGS, SKY_PRESETS } from './terrain_math.js';
import {
  CountdownTimer,
  LeaderboardStore,
  DEFAULT_DURATION_SECONDS,
  formatTime,
} from './timer.js';

const CRYSTAL_PICKUP_RADIUS = 2.45;
const RING_TRIGGER_MARGIN = 0.95;
const RING_COOLDOWN_SECONDS = 1.15;
const RING_BOOST_FORWARD = 26;
const RING_BOOST_UPWARD = 12.5;

const MAX_BURST_PARTICLES = 192;
const MAX_SHOCKWAVES = 8;

const SKY_ICONS = {
  golden: '☀',
  azure: '☼',
  aurora: '✦',
  // Legacy stored leaderboard entry aliases
  sunset: '☀',
  daylight: '☼',
  starlight: '✦',
};

const PASSED_RING_COLOR = 0x52f2b0;
const PASSED_RING_EMISSIVE = 0xffd46b;
const PASSED_RING_NODE = 0xfff0a6;

function getPresetLabel(presetId) {
  if (Array.isArray(SKY_PRESETS)) {
    const found = SKY_PRESETS.find((p) => p.id === presetId);
    if (found && found.label) return found.label;
  }
  if (presetId === 'azure' || presetId === 'daylight') return 'Azure Daylight';
  if (presetId === 'aurora' || presetId === 'starlight') return 'Starlight Aurora';
  return 'Golden Hour';
}

/**
 * Create a smooth double-terminated faceted crystal spire (no flatShading required;
 * crisp sculpted lathe silhouette with warm beveled highlights for HDR Bloom).
 */
function createCrystalSpireGeometry() {
  const profile = [
    new THREE.Vector2(0.001, -1.05),
    new THREE.Vector2(0.26, -0.58),
    new THREE.Vector2(0.52, -0.14),
    new THREE.Vector2(0.56, 0.08),
    new THREE.Vector2(0.42, 0.56),
    new THREE.Vector2(0.18, 0.94),
    new THREE.Vector2(0.001, 1.16),
  ];
  const geo = new THREE.LatheGeometry(profile, 6);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Soft radial watercolor glow texture for crystal auras.
 */
function createGlowTexture() {
  if (typeof document === 'undefined') {
    return null;
  }
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 2, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 253, 240, 1.0)');
  grad.addColorStop(0.24, 'rgba(255, 244, 214, 0.72)');
  grad.addColorStop(0.56, 'rgba(130, 224, 255, 0.24)');
  grad.addColorStop(1.0, 'rgba(130, 224, 255, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createHudController() {
  const getEl = (id) =>
    typeof document !== 'undefined' ? document.getElementById(id) : null;

  const els = {
    titleHint: getEl('title-hint'),
    timerPill: getEl('hud-timer-pill'),
    timerValue: getEl('hud-timer-value'),
    crystalsValue: getEl('hud-crystals-value'),
    ringsValue: getEl('hud-rings-value'),
    skyIcon: getEl('hud-sky-icon'),
    skyLabel: getEl('hud-sky-label'),
    cameraLabel: getEl('hud-camera-label'),
    muteBtn: getEl('btn-mute'),
    muteIcon: getEl('hud-mute-icon'),
    toast: getEl('hud-toast'),
    leaderboardBtn: getEl('btn-leaderboard'),
    leaderboardPanel: getEl('leaderboard-panel'),
    leaderboardList: getEl('leaderboard-list'),
    overlay: getEl('game-overlay'),
    overlayBadge: getEl('overlay-badge'),
    overlayTitle: getEl('overlay-title'),
    overlaySubtitle: getEl('overlay-subtitle'),
    overlayStatTime: getEl('overlay-stat-time'),
    overlayStatCrystals: getEl('overlay-stat-crystals'),
    overlayStatRings: getEl('overlay-stat-rings'),
    overlayLeaderboardList: getEl('overlay-leaderboard-list'),
  };

  const cache = {
    timerText: '',
    timerState: '',
    crystalsText: '',
    ringsText: '',
    skyId: '',
    cameraMode: '',
    muted: null,
    leaderboardKey: '',
    titleDismissed: false,
  };

  let toastTimeout = null;
  let leaderboardOpen = false;

  function renderLeaderboardInto(listEl, entries) {
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!entries || entries.length === 0) {
      const li = document.createElement('li');
      li.className = 'leaderboard-empty';
      li.textContent = 'Gather all 8 crystals within 60s to record a best flight.';
      listEl.appendChild(li);
      return;
    }

    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      const li = document.createElement('li');
      li.className = index === 0 ? 'leaderboard-row is-best' : 'leaderboard-row';

      const rankSpan = document.createElement('span');
      rankSpan.className = 'lb-rank';
      rankSpan.textContent = `#${index + 1}`;

      const timeSpan = document.createElement('span');
      timeSpan.className = 'lb-time';
      timeSpan.textContent = formatTime(entry.timeSeconds);

      const metaSpan = document.createElement('span');
      metaSpan.className = 'lb-meta';
      const icon = SKY_ICONS[entry.preset] || '☀';
      const ringCount = Number.isFinite(entry.rings) ? entry.rings : 0;
      metaSpan.textContent = `◎${ringCount}/6 · ${icon}`;

      li.appendChild(rankSpan);
      li.appendChild(timeSpan);
      li.appendChild(metaSpan);
      listEl.appendChild(li);
    }
  }

  function setLeaderboardOpen(open) {
    leaderboardOpen = Boolean(open);
    if (els.leaderboardPanel) {
      els.leaderboardPanel.classList.toggle('is-hidden', !leaderboardOpen);
    }
    if (els.leaderboardBtn) {
      els.leaderboardBtn.setAttribute('aria-expanded', String(leaderboardOpen));
    }
    return leaderboardOpen;
  }

  function dismissTitleHint() {
    if (cache.titleDismissed) return;
    cache.titleDismissed = true;
    if (els.titleHint) {
      els.titleHint.classList.add('is-dismissed');
    }
  }

  function showTitleHint() {
    cache.titleDismissed = false;
    if (els.titleHint) {
      els.titleHint.classList.remove('is-dismissed');
    }
  }

  function showToast(message, tone = 'crystal', durationMs = 1900) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.dataset.tone = tone;
    els.toast.classList.add('is-visible');
    if (toastTimeout) {
      clearTimeout(toastTimeout);
    }
    toastTimeout = setTimeout(() => {
      els.toast?.classList.remove('is-visible');
    }, durationMs);
  }

  return {
    updateTimer(timerState) {
      const text = timerState.formatted;
      let visualState = timerState.status;
      if (timerState.status === 'running') {
        if (timerState.remaining < 8) {
          visualState = 'urgent';
        } else if (timerState.remaining < 15) {
          visualState = 'warning';
        }
      }
      if (text !== cache.timerText && els.timerValue) {
        cache.timerText = text;
        els.timerValue.textContent = text;
      }
      if (visualState !== cache.timerState && els.timerPill) {
        cache.timerState = visualState;
        els.timerPill.dataset.state = visualState;
      }
    },

    updateCounters(crystals, totalCrystals, rings, totalRings) {
      const cText = `${crystals}/${totalCrystals}`;
      if (cText !== cache.crystalsText && els.crystalsValue) {
        cache.crystalsText = cText;
        els.crystalsValue.textContent = cText;
      }
      const rText = `${rings}/${totalRings}`;
      if (rText !== cache.ringsText && els.ringsValue) {
        cache.ringsText = rText;
        els.ringsValue.textContent = rText;
      }
    },

    updateSkyPreset(presetId, label) {
      const resolvedLabel = label || getPresetLabel(presetId);
      const key = `${presetId}:${resolvedLabel}`;
      if (key === cache.skyId) return;
      cache.skyId = key;
      if (els.skyIcon) {
        els.skyIcon.textContent = SKY_ICONS[presetId] || '☀';
      }
      if (els.skyLabel) {
        els.skyLabel.textContent = resolvedLabel;
      }
    },

    updateCameraMode(mode) {
      const normalized = mode === 'orbit' ? 'Orbit' : 'Follow';
      if (normalized === cache.cameraMode) return;
      cache.cameraMode = normalized;
      if (els.cameraLabel) {
        els.cameraLabel.textContent = normalized;
      }
    },

    updateMute(muted) {
      if (muted === cache.muted) return;
      cache.muted = muted;
      if (els.muteBtn) {
        els.muteBtn.dataset.muted = String(muted);
        els.muteBtn.setAttribute('aria-pressed', String(muted));
      }
      if (els.muteIcon) {
        els.muteIcon.textContent = muted ? '🔇' : '🔊';
      }
    },

    updateLeaderboard(entries) {
      const key = JSON.stringify(entries || []);
      if (key === cache.leaderboardKey) return;
      cache.leaderboardKey = key;
      renderLeaderboardInto(els.leaderboardList, entries);
      renderLeaderboardInto(els.overlayLeaderboardList, entries);
    },

    showVictory({ elapsedSeconds, crystals, totalCrystals, rings, totalRings, runResult, entries }) {
      renderLeaderboardInto(els.overlayLeaderboardList, entries);
      if (!els.overlay) return;
      els.overlay.dataset.mode = 'victory';
      if (els.overlayBadge) {
        els.overlayBadge.textContent = runResult?.isNewBest ? 'New Best Flight' : 'Archipelago Cleared';
      }
      if (els.overlayTitle) {
        els.overlayTitle.textContent = 'Skycrest Conquered';
      }
      if (els.overlaySubtitle) {
        const rankText = runResult?.rank ? `Ranked #${runResult.rank} on Best Times` : 'Flight Complete';
        els.overlaySubtitle.textContent = `${rankText} · Completed in ${formatTime(elapsedSeconds)}`;
      }
      if (els.overlayStatTime) els.overlayStatTime.textContent = formatTime(elapsedSeconds);
      if (els.overlayStatCrystals) els.overlayStatCrystals.textContent = `${crystals}/${totalCrystals}`;
      if (els.overlayStatRings) els.overlayStatRings.textContent = `${rings}/${totalRings}`;
      els.overlay.classList.remove('is-hidden');
    },

    showTimeout({ crystals, totalCrystals, rings, totalRings, entries }) {
      renderLeaderboardInto(els.overlayLeaderboardList, entries);
      if (!els.overlay) return;
      els.overlay.dataset.mode = 'timeout';
      if (els.overlayBadge) els.overlayBadge.textContent = "Time's Up";
      if (els.overlayTitle) els.overlayTitle.textContent = 'The Winds Subside';
      if (els.overlaySubtitle) {
        els.overlaySubtitle.textContent = `Gathered ${crystals} of ${totalCrystals} crystals. Ride sky rings for extra speed!`;
      }
      if (els.overlayStatTime) els.overlayStatTime.textContent = '0.0s';
      if (els.overlayStatCrystals) els.overlayStatCrystals.textContent = `${crystals}/${totalCrystals}`;
      if (els.overlayStatRings) els.overlayStatRings.textContent = `${rings}/${totalRings}`;
      els.overlay.classList.remove('is-hidden');
    },

    hideOverlay() {
      if (els.overlay) {
        els.overlay.classList.add('is-hidden');
      }
    },

    dismissTitleHint,
    showTitleHint,
    showToast,
    setLeaderboardOpen,
    isLeaderboardOpen: () => leaderboardOpen,
    dispose() {
      if (toastTimeout) {
        clearTimeout(toastTimeout);
        toastTimeout = null;
      }
    },
  };
}

/**
 * Create the complete Skycrest Archipelago gameplay controller:
 * - 8 glowing sculpted crystals with aura halos & pre-allocated pooled burst particles
 * - 6 radiant floating boost rings oriented along ring.normal with pooled sparkle bursts
 * - 60-second CountdownTimer + Top-5 localStorage LeaderboardStore
 * - Continuous Web Audio event hooks (jump, glider open, canopy rustle, water skim, crystal, boost)
 * - Zero per-frame allocations inside update()
 */
export function createGameplay({ scene, world, player, audio, bakedAssets } = {}) {
  const gameplayGroup = new THREE.Group();
  gameplayGroup.name = 'GameplayRoot';
  scene.add(gameplayGroup);

  const hud = createHudController();
  const leaderboard = new LeaderboardStore();
  const glowTexture = createGlowTexture();

  let crystalsCollected = 0;
  let ringsPassed = 0;
  let activeOverlay = null;
  let lastRunResult = null;
  let lastLowTimeSec = null;
  let wasGrounded = true;
  let wasGliding = false;
  let ringBoostFlashTimer = 0;

  // Shared geometries created once at init (ZERO flatShading!)
  const crystalCoreGeo = createCrystalSpireGeometry();
  const crystalInnerGeo = new THREE.SphereGeometry(0.28, 12, 10);
  const crystalHaloGeo = new THREE.TorusGeometry(1.16, 0.042, 12, 36);
  const moteGeo = new THREE.SphereGeometry(0.095, 8, 8);
  const ringChevronGeo = new THREE.SphereGeometry(0.22, 10, 8);
  const sparkGeo = new THREE.SphereGeometry(0.14, 6, 6);
  const shockwaveGeo = new THREE.TorusGeometry(0.65, 0.065, 10, 32);

  // Subtle brush texture from pre-bake (if provided) for painterly sheen on rings
  const brushMap = bakedAssets?.brushTex || null;

  // ---- Build 8 Glowing Sculpted Crystals ----
  const crystals = CRYSTAL_CONFIGS.map((cfg, index) => {
    const group = new THREE.Group();
    group.position.set(cfg.x, cfg.y, cfg.z);

    const baseColor = new THREE.Color(cfg.color ?? 0x6ce8ff);

    const coreMat = new THREE.MeshStandardMaterial({
      color: baseColor,
      emissive: baseColor,
      emissiveIntensity: 1.35,
      roughness: 0.18,
      metalness: 0.25,
    });
    const coreMesh = new THREE.Mesh(crystalCoreGeo, coreMat);
    coreMesh.scale.set(0.78, 1.02, 0.78);
    coreMesh.castShadow = false;
    group.add(coreMesh);

    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xfffdf2,
      transparent: true,
      opacity: 0.85,
    });
    const innerMesh = new THREE.Mesh(crystalInnerGeo, innerMat);
    innerMesh.scale.set(0.75, 1.75, 0.75);
    group.add(innerMesh);

    const haloMat = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.68,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloMesh = new THREE.Mesh(crystalHaloGeo, haloMat);
    haloMesh.rotation.x = Math.PI * 0.36;
    group.add(haloMesh);

    const moteOrbit = new THREE.Group();
    const moteMat = new THREE.MeshBasicMaterial({
      color: 0xfff8e7,
      transparent: true,
      opacity: 0.92,
    });
    for (let m = 0; m < 3; m++) {
      const angle = (m / 3) * Math.PI * 2;
      const mote = new THREE.Mesh(moteGeo, moteMat);
      mote.position.set(
        Math.cos(angle) * 1.2,
        Math.sin(angle * 2) * 0.34,
        Math.sin(angle) * 1.2
      );
      moteOrbit.add(mote);
    }
    group.add(moteOrbit);

    let glowSprite = null;
    let glowMat = null;
    if (glowTexture) {
      glowMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: baseColor,
        transparent: true,
        opacity: 0.76,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      glowSprite = new THREE.Sprite(glowMat);
      glowSprite.scale.set(4.1, 4.1, 1);
      group.add(glowSprite);
    }

    gameplayGroup.add(group);

    return {
      config: cfg,
      index,
      baseY: cfg.y,
      phase: index * 0.85,
      baseColor,
      group,
      coreMesh,
      coreMat,
      innerMat,
      haloMesh,
      haloMat,
      moteMat,
      moteOrbit,
      glowSprite,
      glowMat,
      collected: false,
    };
  });

  // ---- Build 6 Radiant Golden-Turquoise Floating Boost Rings ----
  const zAxis = new THREE.Vector3(0, 0, 1);
  const ringGeometries = [];

  const rings = RING_CONFIGS.map((cfg, index) => {
    const group = new THREE.Group();
    group.position.set(cfg.x, cfg.y, cfg.z);

    const normal = new THREE.Vector3(
      cfg.normal?.x ?? 0,
      cfg.normal?.y ?? 0,
      cfg.normal?.z ?? 1
    );
    if (normal.lengthSq() < 1e-6) {
      normal.set(0, 0, 1);
    } else {
      normal.normalize();
    }

    group.quaternion.setFromUnitVectors(zAxis, normal);

    // Blend golden-turquoise radiant palette with config tint for cohesive Ghibli sky aesthetic
    const baseColor = new THREE.Color(cfg.color ?? 0x4df5ff);
    const goldAccent = new THREE.Color(0xffd27a);
    const radius = Number.isFinite(cfg.radius) && cfg.radius > 0 ? cfg.radius : 3.8;

    const outerGeo = new THREE.TorusGeometry(radius, 0.21, 14, 48);
    ringGeometries.push(outerGeo);
    const outerMat = new THREE.MeshStandardMaterial({
      color: goldAccent,
      emissive: baseColor,
      emissiveIntensity: 1.25,
      roughness: 0.24,
      metalness: 0.32,
      map: brushMap || null,
    });
    const outerMesh = new THREE.Mesh(outerGeo, outerMat);
    group.add(outerMesh);

    const innerBandGroup = new THREE.Group();
    const innerGeo = new THREE.TorusGeometry(Math.max(0.6, radius - 0.42), 0.08, 10, 44);
    ringGeometries.push(innerGeo);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xfff5d6,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerTorus = new THREE.Mesh(innerGeo, innerMat);
    innerBandGroup.add(innerTorus);

    const nodeMat = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.96,
    });
    const nodeCount = 6;
    const nodeRadius = Math.max(0.5, radius - 0.42);
    for (let i = 0; i < nodeCount; i++) {
      const a = (i / nodeCount) * Math.PI * 2;
      const node = new THREE.Mesh(ringChevronGeo, nodeMat);
      node.position.set(Math.cos(a) * nodeRadius, Math.sin(a) * nodeRadius, 0);
      node.rotation.z = a;
      node.scale.set(0.65, 1.55, 0.65);
      innerBandGroup.add(node);
    }
    group.add(innerBandGroup);

    const portalGeo = new THREE.RingGeometry(radius * 0.56, radius - 0.16, 36);
    ringGeometries.push(portalGeo);
    const portalMat = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const portalMesh = new THREE.Mesh(portalGeo, portalMat);
    group.add(portalMesh);

    gameplayGroup.add(group);

    return {
      config: cfg,
      index,
      radius,
      normal,
      baseColor,
      goldAccent,
      group,
      outerMat,
      innerBandGroup,
      innerMat,
      nodeMat,
      portalMat,
      passed: false,
      cooldown: 0,
      pulse: 0,
      phase: index * 1.05,
    };
  });

  // ---- Pre-Allocated Pooled Particle Burst System (ZERO runtime allocations!) ----
  const burstMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const burstInstanced = new THREE.InstancedMesh(sparkGeo, burstMat, MAX_BURST_PARTICLES);
  burstInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  burstInstanced.frustumCulled = false;
  burstInstanced.count = 0;
  gameplayGroup.add(burstInstanced);

  const pPosX = new Float32Array(MAX_BURST_PARTICLES);
  const pPosY = new Float32Array(MAX_BURST_PARTICLES);
  const pPosZ = new Float32Array(MAX_BURST_PARTICLES);
  const pVelX = new Float32Array(MAX_BURST_PARTICLES);
  const pVelY = new Float32Array(MAX_BURST_PARTICLES);
  const pVelZ = new Float32Array(MAX_BURST_PARTICLES);
  const pRotX = new Float32Array(MAX_BURST_PARTICLES);
  const pRotY = new Float32Array(MAX_BURST_PARTICLES);
  const pSpin = new Float32Array(MAX_BURST_PARTICLES);
  const pScale = new Float32Array(MAX_BURST_PARTICLES);
  const pAge = new Float32Array(MAX_BURST_PARTICLES);
  const pMaxAge = new Float32Array(MAX_BURST_PARTICLES);
  const pActive = new Uint8Array(MAX_BURST_PARTICLES);
  const pColorR = new Float32Array(MAX_BURST_PARTICLES);
  const pColorG = new Float32Array(MAX_BURST_PARTICLES);
  const pColorB = new Float32Array(MAX_BURST_PARTICLES);
  let particleCursor = 0;

  // Initialize instanceColor buffer once up front
  const initColor = new THREE.Color(0xffffff);
  const initMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_BURST_PARTICLES; i++) {
    burstInstanced.setMatrixAt(i, initMatrix);
    burstInstanced.setColorAt(i, initColor);
  }
  burstInstanced.instanceMatrix.needsUpdate = true;
  if (burstInstanced.instanceColor) {
    burstInstanced.instanceColor.needsUpdate = true;
  }

  // ---- Pre-Allocated Pooled Shockwave Rings (ZERO runtime allocations!) ----
  const shockwaves = [];
  for (let i = 0; i < MAX_SHOCKWAVES; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffe49e,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(shockwaveGeo, mat);
    mesh.visible = false;
    gameplayGroup.add(mesh);
    shockwaves.push({
      mesh,
      mat,
      active: false,
      age: 0,
      maxAge: 0.72,
    });
  }
  let shockwaveCursor = 0;

  // Pre-allocated scratch objects (ZERO per-frame allocations!)
  const playerCenter = new THREE.Vector3();
  const ringPos = new THREE.Vector3();
  const crystalPos = new THREE.Vector3();
  const boostDir = new THREE.Vector3();
  const scratchPos = new THREE.Vector3();
  const scratchScale = new THREE.Vector3();
  const scratchEuler = new THREE.Euler();
  const scratchQuat = new THREE.Quaternion();
  const scratchMatrix = new THREE.Matrix4();
  const scratchColor = new THREE.Color();

  // Deterministic lightweight LCG for burst variety without GC overhead
  let rngState = 0x2468ace1;
  function nextRand() {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 4294967296;
  }

  function spawnParticleBurst(origin, colorHex, count = 26, directionalVec = null) {
    scratchColor.setHex(colorHex);
    const cr = scratchColor.r;
    const cg = scratchColor.g;
    const cb = scratchColor.b;

    for (let i = 0; i < count; i++) {
      const idx = particleCursor;
      particleCursor = (particleCursor + 1) % MAX_BURST_PARTICLES;

      const theta = nextRand() * Math.PI * 2;
      const phi = Math.acos(2 * nextRand() - 1);
      const speed = 3.8 + nextRand() * 6.8;
      const sinPhi = Math.sin(phi);

      let vx = sinPhi * Math.cos(theta) * speed;
      let vy = Math.abs(Math.cos(phi)) * speed + 2.2;
      let vz = sinPhi * Math.sin(theta) * speed;

      if (directionalVec) {
        vx += directionalVec.x * 8.2;
        vy += directionalVec.y * 8.2;
        vz += directionalVec.z * 8.2;
      }

      pPosX[idx] = origin.x;
      pPosY[idx] = origin.y;
      pPosZ[idx] = origin.z;
      pVelX[idx] = vx;
      pVelY[idx] = vy;
      pVelZ[idx] = vz;
      pRotX[idx] = nextRand() * Math.PI * 2;
      pRotY[idx] = nextRand() * Math.PI * 2;
      pSpin[idx] = (nextRand() - 0.5) * 9.5;
      pScale[idx] = 0.72 + nextRand() * 0.95;
      pAge[idx] = 0;
      pMaxAge[idx] = 0.62 + nextRand() * 0.28;
      pActive[idx] = 1;

      if (i % 3 === 0) {
        // Warm sunlit cream-white glint
        pColorR[idx] = 1.0;
        pColorG[idx] = 0.98;
        pColorB[idx] = 0.9;
      } else {
        pColorR[idx] = cr;
        pColorG[idx] = cg;
        pColorB[idx] = cb;
      }
    }

    // Activate next pooled shockwave ring
    const sw = shockwaves[shockwaveCursor];
    shockwaveCursor = (shockwaveCursor + 1) % MAX_SHOCKWAVES;
    sw.active = true;
    sw.age = 0;
    sw.maxAge = directionalVec ? 0.68 : 0.74;
    sw.mesh.position.copy(origin);
    sw.mesh.scale.setScalar(1);
    if (directionalVec) {
      sw.mesh.quaternion.setFromUnitVectors(zAxis, directionalVec);
    } else {
      sw.mesh.quaternion.setFromEuler(scratchEuler.set(Math.PI * 0.5, 0, 0));
    }
    sw.mat.color.setHex(colorHex);
    sw.mat.opacity = 0.88;
    sw.mesh.visible = true;
  }

  function clearPooledEffects() {
    pActive.fill(0);
    burstInstanced.count = 0;
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      shockwaves[i].active = false;
      shockwaves[i].mesh.visible = false;
    }
  }

  // ---- Countdown Timer ----
  const timer = new CountdownTimer({
    duration: DEFAULT_DURATION_SECONDS,
    onExpire: () => {
      activeOverlay = 'timeout';
      audio?.playTimeout?.();
      player?.setControlsEnabled?.(false);
      hud.showTimeout({
        crystals: crystalsCollected,
        totalCrystals: crystals.length,
        rings: ringsPassed,
        totalRings: rings.length,
        entries: leaderboard.getEntries(),
      });
    },
    onChange: (state) => {
      hud.updateTimer(state);
    },
  });

  function syncHudStatic() {
    hud.updateTimer(timer.getState());
    hud.updateCounters(crystalsCollected, crystals.length, ringsPassed, rings.length);
    hud.updateLeaderboard(leaderboard.getEntries());
    hud.updateMute(Boolean(audio?.isMuted?.()));

    const presetInfo = world?.getSkyPresetInfo?.();
    const presetId = presetInfo?.id || world?.getSkyPreset?.() || 'golden';
    hud.updateSkyPreset(presetId, presetInfo?.label);

    const pState = player?.getState?.();
    if (pState?.cameraMode) {
      hud.updateCameraMode(pState.cameraMode);
    }
  }

  function handleVictory() {
    if (timer.getState().status === 'idle') {
      timer.start();
      timer.tick(0.016);
    }
    const elapsedSeconds = timer.complete();
    if (elapsedSeconds === null) {
      return;
    }

    const currentPreset = world?.getSkyPreset?.() || 'golden';
    lastRunResult = leaderboard.recordRun({
      timeSeconds: elapsedSeconds,
      crystals: crystalsCollected,
      rings: ringsPassed,
      preset: currentPreset,
    });

    activeOverlay = 'victory';
    audio?.playVictory?.();
    player?.setControlsEnabled?.(false);

    hud.updateLeaderboard(lastRunResult.entries);
    hud.showVictory({
      elapsedSeconds,
      crystals: crystalsCollected,
      totalCrystals: crystals.length,
      rings: ringsPassed,
      totalRings: rings.length,
      runResult: lastRunResult,
      entries: lastRunResult.entries,
    });
  }

  function updatePooledEffects(dt) {
    let visibleCount = 0;
    const drag = Math.max(0, 1 - 1.55 * dt);

    for (let i = 0; i < MAX_BURST_PARTICLES; i++) {
      if (!pActive[i]) continue;

      const age = pAge[i] + dt;
      const maxAge = pMaxAge[i];
      if (age >= maxAge) {
        pActive[i] = 0;
        continue;
      }

      pAge[i] = age;
      const t = age / maxAge;
      const fade = 1 - t;

      pVelY[i] -= 9.2 * dt;
      pVelX[i] *= drag;
      pVelY[i] *= drag;
      pVelZ[i] *= drag;

      pPosX[i] += pVelX[i] * dt;
      pPosY[i] += pVelY[i] * dt;
      pPosZ[i] += pVelZ[i] * dt;

      pRotX[i] += pSpin[i] * dt;
      pRotY[i] += pSpin[i] * 0.8 * dt;

      const s = Math.max(0.01, pScale[i] * fade);
      scratchPos.set(pPosX[i], pPosY[i], pPosZ[i]);
      scratchEuler.set(pRotX[i], pRotY[i], 0);
      scratchQuat.setFromEuler(scratchEuler);
      scratchScale.set(s, s * 1.35, s);
      scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);

      burstInstanced.setMatrixAt(visibleCount, scratchMatrix);
      scratchColor.setRGB(pColorR[i] * fade, pColorG[i] * fade, pColorB[i] * fade);
      burstInstanced.setColorAt(visibleCount, scratchColor);
      visibleCount += 1;
    }

    burstInstanced.count = visibleCount;
    if (visibleCount > 0) {
      burstInstanced.instanceMatrix.needsUpdate = true;
      if (burstInstanced.instanceColor) {
        burstInstanced.instanceColor.needsUpdate = true;
      }
    }

    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = shockwaves[i];
      if (!sw.active) continue;
      sw.age += dt;
      if (sw.age >= sw.maxAge) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const t = sw.age / sw.maxAge;
      const fade = 1 - t;
      sw.mesh.scale.setScalar(1 + t * 5.6);
      sw.mat.opacity = fade * fade * 0.82;
    }
  }

  function update(dt, elapsed = 0) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    const pState = player?.getState?.();
    const pPos = player?.getPosition?.();

    // Auto-dismiss minimal cinema title overlay & start 60s countdown on first player movement
    if (pState?.hasMoved) {
      hud.dismissTitleHint();
      if (timer.getState().status === 'idle' && activeOverlay === null) {
        timer.start();
      }
    }

    // Advance countdown timer & low-time audio ticks (<= 10s)
    if (timer.getState().status === 'running' && safeDt > 0) {
      const tState = timer.tick(safeDt);
      if (tState.status === 'running' && tState.remaining <= 10 && tState.remaining > 0) {
        const wholeSec = Math.ceil(tState.remaining);
        if (lastLowTimeSec !== wholeSec) {
          lastLowTimeSec = wholeSec;
          audio?.playTick?.(wholeSec);
        }
      }
    }

    // Player movement SFX triggers (jump, glider open, canopy graze, water skim)
    if (ringBoostFlashTimer > 0) {
      ringBoostFlashTimer = Math.max(0, ringBoostFlashTimer - safeDt);
    }
    if (pState) {
      const triggeredJump =
        pState.justJumped === true ||
        (pState.justJumped === undefined &&
          wasGrounded &&
          !pState.grounded &&
          !pState.swimming &&
          (pState.velocity?.y ?? 0) > 4.5);

      if (triggeredJump && ringBoostFlashTimer <= 0) {
        audio?.playJump?.();
      }

      const triggeredGlider =
        pState.justOpenedGlider === true ||
        (pState.justOpenedGlider === undefined && !wasGliding && Boolean(pState.gliding));
      if (triggeredGlider) {
        audio?.playGliderOpen?.();
      }

      if (pState.canopyGrazed) {
        audio?.playCanopyRustle?.();
      }

      if (pState.skimmingWater) {
        audio?.playWaterSkim?.();
      }

      wasGrounded = Boolean(pState.grounded);
      wasGliding = Boolean(pState.gliding);
    }

    // Sky-preset reactive HDR luminance (extra luminous under Starlight Aurora)
    const presetId = world?.getSkyPreset?.() || 'golden';
    const skyGlowFactor =
      presetId === 'aurora' || presetId === 'starlight'
        ? 1.55
        : presetId === 'golden' || presetId === 'sunset'
          ? 1.25
          : 1.05;

    if (pPos) {
      playerCenter.set(pPos.x, pPos.y + 0.9, pPos.z);
    }

    // Update 8 crystals animation & pickup checks
    for (let i = 0; i < crystals.length; i++) {
      const c = crystals[i];
      if (c.collected) continue;

      const bobOffset = Math.sin(elapsed * 2.3 + c.phase) * 0.28;
      c.group.position.y = c.baseY + bobOffset;
      c.coreMesh.rotation.y = elapsed * 1.35 + c.phase;
      c.haloMesh.rotation.z = -elapsed * 1.15 + c.phase;
      c.haloMesh.rotation.y = elapsed * 0.72;
      c.moteOrbit.rotation.y = elapsed * 1.85 + c.phase;
      c.moteOrbit.rotation.x = Math.sin(elapsed * 1.05 + c.phase) * 0.3;

      c.coreMat.emissiveIntensity =
        (1.15 + Math.sin(elapsed * 3.1 + c.phase) * 0.26) * skyGlowFactor;

      if (c.glowSprite && c.glowMat) {
        const pulseScale = 3.8 + Math.sin(elapsed * 2.7 + c.phase) * 0.45;
        c.glowSprite.scale.set(pulseScale, pulseScale, 1);
        c.glowMat.opacity = Math.min(0.92, 0.65 * skyGlowFactor);
      }

      if (pPos && activeOverlay === null) {
        crystalPos.set(c.config.x, c.baseY, c.config.z);
        if (playerCenter.distanceTo(crystalPos) <= CRYSTAL_PICKUP_RADIUS) {
          c.collected = true;
          c.group.visible = false;
          crystalsCollected += 1;

          spawnParticleBurst(c.group.position, c.baseColor.getHex(), 28, null);
          audio?.playCrystal?.(crystalsCollected);
          hud.updateCounters(
            crystalsCollected,
            crystals.length,
            ringsPassed,
            rings.length
          );

          if (crystalsCollected >= crystals.length) {
            hud.showToast('All 8 Crystals Gathered!', 'crystal', 2400);
            handleVictory();
          } else {
            hud.showToast(
              `+1 Crystal (${crystalsCollected}/${crystals.length})`,
              'crystal',
              1600
            );
          }
        }
      }
    }

    // Update 6 floating boost rings & pass detection
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (r.cooldown > 0) {
        r.cooldown = Math.max(0, r.cooldown - safeDt);
      }
      if (r.pulse > 0) {
        r.pulse = Math.max(0, r.pulse - safeDt * 2.1);
      }

      r.innerBandGroup.rotation.z =
        elapsed * (r.passed ? 2.15 : 1.25) + r.phase;

      const scaleBoost = 1 + r.pulse * 0.14;
      r.group.scale.setScalar(scaleBoost);

      const pulseWave = Math.sin(elapsed * 2.9 + r.phase) * 0.22;
      r.outerMat.emissiveIntensity =
        ((r.passed ? 1.55 : 1.15) + pulseWave + r.pulse * 1.6) * skyGlowFactor;
      r.portalMat.opacity = Math.min(
        0.46,
        ((r.passed ? 0.24 : 0.15) + pulseWave * 0.04 + r.pulse * 0.2) * skyGlowFactor
      );

      if (pPos && activeOverlay === null && r.cooldown <= 0) {
        ringPos.set(r.config.x, r.config.y, r.config.z);
        const dist = playerCenter.distanceTo(ringPos);
        if (dist <= r.radius + RING_TRIGGER_MARGIN) {
          // Align boost vector with player's horizontal velocity along +/- normal
          const vx = pState?.velocity?.x ?? 0;
          const vz = pState?.velocity?.z ?? 0;
          const horizSpeedSq = vx * vx + vz * vz;
          const horizDot = vx * r.normal.x + vz * r.normal.z;

          boostDir.copy(r.normal);
          if (horizSpeedSq > 0.25 && horizDot < 0) {
            boostDir.negate();
          }
          boostDir.normalize();

          player?.applyBoost?.(boostDir, RING_BOOST_FORWARD, RING_BOOST_UPWARD);
          ringBoostFlashTimer = 0.25;
          r.cooldown = RING_COOLDOWN_SECONDS;
          r.pulse = 1.0;

          if (!r.passed) {
            r.passed = true;
            ringsPassed += 1;

            // Transition ring to warm radiant gold/emerald
            r.outerMat.color.setHex(PASSED_RING_COLOR);
            r.outerMat.emissive.setHex(PASSED_RING_EMISSIVE);
            r.innerMat.color.setHex(PASSED_RING_NODE);
            r.nodeMat.color.setHex(PASSED_RING_NODE);
            r.portalMat.color.setHex(PASSED_RING_COLOR);

            hud.updateCounters(
              crystalsCollected,
              crystals.length,
              ringsPassed,
              rings.length
            );
            hud.showToast(
              `Sky Ring Boost! (${ringsPassed}/${rings.length})`,
              'ring',
              1800
            );
          } else {
            hud.showToast('Sky Ring Boost!', 'ring', 1200);
          }

          audio?.playRingBoost?.(ringsPassed || 1);
          spawnParticleBurst(
            ringPos,
            r.passed ? PASSED_RING_EMISSIVE : PASSED_RING_COLOR,
            30,
            boostDir
          );
        }
      }
    }

    // Update pooled sparkles & shockwaves (zero allocations!)
    updatePooledEffects(safeDt);

    // Sync HUD labels cheaply via cached controller
    if (pState?.cameraMode) {
      hud.updateCameraMode(pState.cameraMode);
    }
    const presetInfo = world?.getSkyPresetInfo?.();
    if (presetInfo) {
      hud.updateSkyPreset(presetInfo.id, presetInfo.label);
    }
  }

  function reset() {
    clearPooledEffects();

    crystalsCollected = 0;
    ringsPassed = 0;
    activeOverlay = null;
    lastRunResult = null;
    lastLowTimeSec = null;
    wasGrounded = true;
    wasGliding = false;
    ringBoostFlashTimer = 0;

    for (let i = 0; i < crystals.length; i++) {
      const c = crystals[i];
      c.collected = false;
      c.group.visible = true;
      c.group.position.set(c.config.x, c.baseY, c.config.z);
    }

    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      r.passed = false;
      r.cooldown = 0;
      r.pulse = 0;
      r.group.scale.setScalar(1);
      r.outerMat.color.copy(r.goldAccent);
      r.outerMat.emissive.copy(r.baseColor);
      r.innerMat.color.setHex(0xfff5d6);
      r.nodeMat.color.copy(r.baseColor);
      r.portalMat.color.copy(r.baseColor);
    }

    timer.reset(DEFAULT_DURATION_SECONDS);
    player?.reset?.();
    player?.setControlsEnabled?.(true);
    hud.hideOverlay();
    syncHudStatic();
    return getState();
  }

  function startTimer() {
    if (activeOverlay !== null) {
      reset();
    }
    hud.dismissTitleHint();
    const state = timer.start();
    hud.updateTimer(state);
    return state;
  }

  function toggleMute() {
    audio?.unlock?.();
    const nextMuted = Boolean(audio?.toggleMute?.());
    hud.updateMute(nextMuted);
    hud.showToast(nextMuted ? 'Sound Muted' : 'Sound Enabled', 'sky', 1200);
    return nextMuted;
  }

  function getLeaderboard() {
    return leaderboard.getEntries();
  }

  function recordRun(entry) {
    const result = leaderboard.recordRun(entry);
    hud.updateLeaderboard(result.entries);
    return result;
  }

  function getState() {
    return {
      crystalsCollected,
      totalCrystals: crystals.length,
      ringsPassed,
      totalRings: rings.length,
      timer: timer.getState(),
      muted: Boolean(audio?.isMuted?.()),
      leaderboard: leaderboard.getEntries(),
      lastRunResult,
      overlay: activeOverlay,
    };
  }

  function notifySkyPresetChanged(presetInfo) {
    const id = presetInfo?.id || world?.getSkyPreset?.() || 'golden';
    const label = presetInfo?.label || getPresetLabel(id);
    hud.updateSkyPreset(id, label);
    audio?.playSkySwitch?.(id);
    hud.showToast(`Sky: ${label}`, 'sky', 1500);
  }

  function notifyCameraModeChanged(mode) {
    hud.updateCameraMode(mode);
    hud.showToast(
      mode === 'orbit' ? 'Camera: 360° Orbit' : 'Camera: Follow',
      'sky',
      1300
    );
  }

  function setLeaderboardOpen(open) {
    return hud.setLeaderboardOpen(open);
  }

  function toggleLeaderboard() {
    return hud.setLeaderboardOpen(!hud.isLeaderboardOpen());
  }

  function dismissTitleHint() {
    hud.dismissTitleHint();
  }

  function dispose() {
    clearPooledEffects();
    hud.dispose();
    crystalCoreGeo.dispose();
    crystalInnerGeo.dispose();
    crystalHaloGeo.dispose();
    moteGeo.dispose();
    ringChevronGeo.dispose();
    sparkGeo.dispose();
    shockwaveGeo.dispose();
    burstMat.dispose();
    for (let i = 0; i < ringGeometries.length; i++) {
      ringGeometries[i].dispose();
    }
    for (let i = 0; i < crystals.length; i++) {
      crystals[i].coreMat.dispose();
      crystals[i].innerMat.dispose();
      crystals[i].haloMat.dispose();
      crystals[i].moteMat.dispose();
      crystals[i].glowMat?.dispose();
    }
    for (let i = 0; i < rings.length; i++) {
      rings[i].outerMat.dispose();
      rings[i].innerMat.dispose();
      rings[i].nodeMat.dispose();
      rings[i].portalMat.dispose();
    }
    for (let i = 0; i < shockwaves.length; i++) {
      shockwaves[i].mat.dispose();
    }
    if (glowTexture) glowTexture.dispose();
    scene.remove(gameplayGroup);
  }

  // Initial HUD sync
  syncHudStatic();

  return {
    update,
    reset,
    startTimer,
    toggleMute,
    getState,
    getLeaderboard,
    recordRun,
    notifySkyPresetChanged,
    notifyCameraModeChanged,
    toggleLeaderboard,
    setLeaderboardOpen,
    dismissTitleHint,
    dispose,
  };
}
