/**
 * src/perf.js — Dynamic Resolution Scaling (DRS) & Performance Probe
 * Zero per-frame allocations; opaque lightweight overlay without CSS blur filters.
 */

export const PASS_NAMES = Object.freeze([
  'Scene',
  'SSAO',
  'GodRays',
  'Bloom',
  'Grade',
  'Kuwahara',
  'MotionBlur',
  'FXAA',
]);

const DRS_WINDOW_SIZE = 90;
const DRS_BUDGET_MS = 20.5;
const DRS_SLOW_THRESHOLD = 40; // step down if > 40 of last 90 frames exceed 20.5ms
const DRS_MIN_SCALE = 0.55;
const DRS_STEP = 0.1;
const MANUAL_MIN_SCALE = 0.4;
const MANUAL_MAX_SCALE = 1.5;

function clamp(val, min, max) {
  return val < min ? min : val > max ? max : val;
}

function parseQueryConfig() {
  const result = {
    scale: 1.0,
    manualScale: false,
    perfEnabled: false,
  };
  if (typeof window === 'undefined' || !window.location) {
    return result;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('scale')) {
      const parsed = Number.parseFloat(params.get('scale'));
      if (Number.isFinite(parsed)) {
        result.scale = Math.round(clamp(parsed, MANUAL_MIN_SCALE, MANUAL_MAX_SCALE) * 100) / 100;
        result.manualScale = true;
      }
    }
    const perfParam = params.get('perf');
    if (perfParam === '1' || perfParam === 'true') {
      result.perfEnabled = true;
    }
  } catch {
    // Ignore malformed query string
  }
  return result;
}

export function createPerfMonitor({ onScaleChange } = {}) {
  const initial = parseQueryConfig();

  let scale = initial.scale;
  let manualScale = initial.manualScale;
  const perfEnabled = initial.perfEnabled;

  // Pre-allocated rolling frame-time buffer for DRS (zero per-frame allocations)
  const frameTimes = new Float32Array(DRS_WINDOW_SIZE);
  let writeIndex = 0;
  let sampleCount = 0;
  let drsDrops = 0;

  // Frame pacing state
  let hasPrevFrame = false;
  let prevFrameStart = 0;
  let currentFrameStart = 0;
  let smoothedFrameMs = 16.67;
  let smoothedCpuMs = 4.0;
  let currentFps = 60.0;
  let drawCalls = 0;
  let triangles = 0;
  let renderWidth = 0;
  let renderHeight = 0;
  let modeLabel = 'WebGL2 HDR';
  let hdrEnabled = true;
  let msaaSamples = 0;

  // Pre-allocated per-pass timing buffers
  const passCount = PASS_NAMES.length;
  const passNameToIndex = new Map();
  for (let i = 0; i < passCount; i += 1) {
    passNameToIndex.set(PASS_NAMES[i], i);
  }
  const passStartMs = new Float64Array(passCount);
  const passLastMs = new Float32Array(passCount);
  const passSmoothMs = new Float32Array(passCount);

  // Pre-allocated stats snapshot objects (reused to keep zero per-frame allocations)
  const passesSnapshot = {
    Scene: 0,
    SSAO: 0,
    GodRays: 0,
    Bloom: 0,
    Grade: 0,
    Kuwahara: 0,
    MotionBlur: 0,
    FXAA: 0,
  };

  const statsSnapshot = {
    fps: 60,
    frameMs: 16.67,
    cpuFrameMs: 4.0,
    drawCalls: 0,
    triangles: 0,
    scale,
    manualScale,
    passes: passesSnapshot,
    drsDrops: 0,
    perfEnabled,
    width: 0,
    height: 0,
    hdr: true,
    msaaSamples: 0,
    modeLabel,
  };

  // Optional lightweight corner overlay (no CSS blur filters)
  let overlayEl = null;
  let lastOverlayUpdate = 0;

  if (perfEnabled && typeof document !== 'undefined' && document.body) {
    const existing = document.getElementById('perf-overlay');
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
    overlayEl = document.createElement('div');
    overlayEl.id = 'perf-overlay';
    overlayEl.setAttribute('aria-live', 'off');
    overlayEl.style.cssText = [
      'position:fixed',
      'left:12px',
      'bottom:12px',
      'z-index:60',
      'pointer-events:none',
      'padding:8px 10px',
      'border-radius:8px',
      'background:rgba(10,14,24,0.86)',
      'border:1px solid rgba(255,244,218,0.28)',
      'color:#f1f5f9',
      'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
      'font-size:11px',
      'line-height:1.4',
      'white-space:pre',
      'letter-spacing:0.01em',
      'min-width:216px',
      'text-shadow:0 1px 1px rgba(0,0,0,0.85)',
    ].join(';');
    overlayEl.textContent = 'PERF PROBE INITIALIZING...';
    document.body.appendChild(overlayEl);
  }

  function nowMs() {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function beginFrame() {
    const now = nowMs();
    if (hasPrevFrame) {
      const delta = now - prevFrameStart;
      // Ignore tab-switch pauses (> 250ms) and non-positive deltas
      if (delta > 0.5 && delta < 250) {
        smoothedFrameMs = smoothedFrameMs * 0.9 + delta * 0.1;
        currentFps = smoothedFrameMs > 0.001 ? 1000 / smoothedFrameMs : 0;

        frameTimes[writeIndex] = delta;
        writeIndex = (writeIndex + 1) % DRS_WINDOW_SIZE;
        if (sampleCount < DRS_WINDOW_SIZE) {
          sampleCount += 1;
        }

        if (!manualScale && sampleCount === DRS_WINDOW_SIZE && scale > DRS_MIN_SCALE) {
          let slowFrames = 0;
          for (let i = 0; i < DRS_WINDOW_SIZE; i += 1) {
            if (frameTimes[i] > DRS_BUDGET_MS) {
              slowFrames += 1;
            }
          }
          if (slowFrames > DRS_SLOW_THRESHOLD) {
            const nextScale = Math.max(DRS_MIN_SCALE, +(scale - DRS_STEP).toFixed(2));
            writeIndex = 0;
            sampleCount = 0;
            if (nextScale !== scale) {
              scale = nextScale;
              drsDrops += 1;
              if (typeof onScaleChange === 'function') {
                onScaleChange(scale);
              }
            }
          }
        }
      }
    }
    prevFrameStart = now;
    currentFrameStart = now;
    hasPrevFrame = true;

    for (let i = 0; i < passCount; i += 1) {
      passLastMs[i] = 0;
    }
  }

  function beginPass(name) {
    const idx = passNameToIndex.get(name);
    if (idx !== undefined) {
      passStartMs[idx] = nowMs();
    }
  }

  function endPass(name) {
    const idx = passNameToIndex.get(name);
    if (idx !== undefined) {
      const elapsed = Math.max(0, nowMs() - passStartMs[idx]);
      passLastMs[idx] = elapsed;
      passSmoothMs[idx] = passSmoothMs[idx] * 0.85 + elapsed * 0.15;
    }
  }

  function syncSnapshot() {
    for (let i = 0; i < passCount; i += 1) {
      passesSnapshot[PASS_NAMES[i]] = +passSmoothMs[i].toFixed(2);
    }
    statsSnapshot.fps = +currentFps.toFixed(1);
    statsSnapshot.frameMs = +smoothedFrameMs.toFixed(2);
    statsSnapshot.cpuFrameMs = +smoothedCpuMs.toFixed(2);
    statsSnapshot.drawCalls = drawCalls;
    statsSnapshot.triangles = triangles;
    statsSnapshot.scale = scale;
    statsSnapshot.manualScale = manualScale;
    statsSnapshot.drsDrops = drsDrops;
    statsSnapshot.perfEnabled = perfEnabled;
    statsSnapshot.width = renderWidth;
    statsSnapshot.height = renderHeight;
    statsSnapshot.hdr = hdrEnabled;
    statsSnapshot.msaaSamples = msaaSamples;
    statsSnapshot.modeLabel = modeLabel;
  }

  function updateOverlay(now) {
    if (!overlayEl || now - lastOverlayUpdate < 180) {
      return;
    }
    lastOverlayUpdate = now;
    const scaleTag = manualScale ? 'MAN' : `DRS(${drsDrops})`;
    const triK = triangles >= 1000 ? `${(triangles / 1000).toFixed(1)}k` : `${triangles}`;
    overlayEl.textContent =
      `FPS ${currentFps.toFixed(1).padStart(5)} | ${smoothedFrameMs.toFixed(1).padStart(4)}ms (CPU ${smoothedCpuMs.toFixed(1)}ms)\n` +
      `RES ${renderWidth}x${renderHeight} | S ${scale.toFixed(2)} ${scaleTag}\n` +
      `DC  ${String(drawCalls).padStart(4)} | TRI ${triK.padStart(6)} | ${modeLabel}\n` +
      `Scene ${passSmoothMs[0].toFixed(2)} | SSAO ${passSmoothMs[1].toFixed(2)}\n` +
      `Rays  ${passSmoothMs[2].toFixed(2)} | Blm  ${passSmoothMs[3].toFixed(2)}\n` +
      `Grade ${passSmoothMs[4].toFixed(2)} | Kuw  ${passSmoothMs[5].toFixed(2)}\n` +
      `MBlur ${passSmoothMs[6].toFixed(2)} | FXAA ${passSmoothMs[7].toFixed(2)}`;
  }

  function endFrame(renderer) {
    const now = nowMs();
    const cpuMs = Math.max(0, now - currentFrameStart);
    smoothedCpuMs = smoothedCpuMs * 0.88 + cpuMs * 0.12;

    if (renderer && renderer.info && renderer.info.render) {
      drawCalls = renderer.info.render.calls;
      triangles = renderer.info.render.triangles;
    }

    updateOverlay(now);
  }

  function getScale() {
    return scale;
  }

  function setScale(val) {
    const parsed = Number(val);
    if (!Number.isFinite(parsed)) {
      return scale;
    }
    const clamped = Math.round(clamp(parsed, MANUAL_MIN_SCALE, MANUAL_MAX_SCALE) * 100) / 100;
    manualScale = true;
    writeIndex = 0;
    sampleCount = 0;
    if (clamped !== scale) {
      scale = clamped;
      if (typeof onScaleChange === 'function') {
        onScaleChange(scale);
      }
    }
    return scale;
  }

  function setRenderDimensions(w, h) {
    renderWidth = w | 0;
    renderHeight = h | 0;
  }

  function setCapabilitiesInfo(caps) {
    if (!caps) return;
    hdrEnabled = Boolean(caps.hdr);
    msaaSamples = caps.msaaSamples | 0;
    modeLabel = caps.modeLabel || (hdrEnabled ? `HDR ${msaaSamples}x` : 'LDR');
  }

  function getStats() {
    syncSnapshot();
    return statsSnapshot;
  }

  function dispose() {
    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl);
    }
    overlayEl = null;
  }

  return {
    beginFrame,
    beginPass,
    endPass,
    endFrame,
    getScale,
    setScale,
    setRenderDimensions,
    setCapabilitiesInfo,
    getStats,
    dispose,
  };
}
