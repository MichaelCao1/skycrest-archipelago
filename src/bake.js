// Startup Pre-Baked Procedural Art & Volumetric Sky Pipeline for Skycrest Archipelago.
// Runs once on app boot across 4 smooth rAF-yielded stages (~0.4-1.0s):
//   1. noiseTex (512x512 seamless periodic 4-ch FBM/Ridged/Worley/Detail DataTexture)
//   2. brushTex (1024x1024 seamless gouache brushstroke CanvasTexture) + cloudShadowTex (256x256)
//   3. foliageAtlas (2048x1024 4x2 hand-painted RGBA foliage atlas w/ alpha color-bleed padding)
//   4. skyPanoramas (3x 1024x512 GPU-raymarched volumetric cumulus/aurora equirectangular textures)

import * as THREE from 'three';

export const SKY_SUN_DIRECTIONS = Object.freeze({
  golden: Object.freeze({ x: 0.4804, y: 0.2802, z: -0.8313 }),
  azure: Object.freeze({ x: 0.4201, y: 0.7002, z: -0.5772 }),
  aurora: Object.freeze({ x: -0.4601, y: 0.4201, z: -0.7822 })
});

export const FOLIAGE_ATLAS_CELLS = Object.freeze({
  pine: { col: 0, row: 0 },
  sakura: { col: 1, row: 0 },
  autumn: { col: 2, row: 0 },
  meadow: { col: 3, row: 0 },
  grass: { col: 0, row: 1 },
  vine: { col: 1, row: 1 },
  petal: { col: 2, row: 1 },
  mist: { col: 3, row: 1 }
});

function nextFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function createRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2i(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const ix0 = ((x0 % period) + period) % period;
  const iy0 = ((y0 % period) + period) % period;
  const ix1 = (ix0 + 1) % period;
  const iy1 = (iy0 + 1) % period;

  const v00 = hash2i(ix0, iy0, seed);
  const v10 = hash2i(ix1, iy0, seed);
  const v01 = hash2i(ix0, iy1, seed);
  const v11 = hash2i(ix1, iy1, seed);

  const a = v00 + (v10 - v00) * sx;
  const b = v01 + (v11 - v01) * sx;
  return a + (b - a) * sy;
}

function buildWorleyGrid(cells, seed) {
  const pts = new Float32Array(cells * cells * 2);
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const idx = (cy * cells + cx) * 2;
      pts[idx] = hash2i(cx, cy, seed);
      pts[idx + 1] = hash2i(cx, cy, seed + 97);
    }
  }
  return pts;
}

function samplePeriodicWorley(u, v, cells, pts) {
  const gx = u * cells;
  const gy = v * cells;
  const cx = Math.floor(gx);
  const cy = Math.floor(gy);
  let minDistSq = 9.0;

  for (let oy = -1; oy <= 1; oy++) {
    const ny = (((cy + oy) % cells) + cells) % cells;
    const rowOff = ny * cells;
    for (let ox = -1; ox <= 1; ox++) {
      const nx = (((cx + ox) % cells) + cells) % cells;
      const idx = (rowOff + nx) * 2;
      const px = cx + ox + pts[idx];
      const py = cy + oy + pts[idx + 1];
      const dx = gx - px;
      const dy = gy - py;
      const dSq = dx * dx + dy * dy;
      if (dSq < minDistSq) minDistSq = dSq;
    }
  }
  return Math.min(1, Math.sqrt(minDistSq));
}

// Stage 1: 512x512 seamless periodic 4-channel DataTexture
// R: FBM, G: Ridged, B: Worley cellular, A: fine grain detail
function bakeNoiseTexture() {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const worley12 = buildWorleyGrid(12, 311);
  const worley24 = buildWorleyGrid(24, 577);
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    const v = y * invSize;
    const rowBase = y * size * 4;
    for (let x = 0; x < size; x++) {
      const u = x * invSize;

      // R: 4-octave periodic FBM
      const f1 = periodicValueNoise(u, v, 8, 11);
      const f2 = periodicValueNoise(u, v, 16, 23);
      const f3 = periodicValueNoise(u, v, 32, 37);
      const f4 = periodicValueNoise(u, v, 64, 53);
      const fbm = f1 * 0.5333 + f2 * 0.2667 + f3 * 0.1333 + f4 * 0.0667;

      // G: 4-octave periodic Ridged multifractal
      const r1 = 1 - Math.abs(periodicValueNoise(u, v, 8, 101) * 2 - 1);
      const r2 = 1 - Math.abs(periodicValueNoise(u, v, 16, 131) * 2 - 1);
      const r3 = 1 - Math.abs(periodicValueNoise(u, v, 32, 167) * 2 - 1);
      const r4 = 1 - Math.abs(periodicValueNoise(u, v, 64, 199) * 2 - 1);
      const ridged = (r1 * r1 * 0.52 + r2 * r2 * 0.27 + r3 * r3 * 0.14 + r4 * r4 * 0.07);

      // B: Blended periodic Worley cellular distance (0 at cell center, 1 at ridges)
      const w1 = samplePeriodicWorley(u, v, 12, worley12);
      const w2 = samplePeriodicWorley(u, v, 24, worley24);
      const worley = Math.min(1, w1 * 0.68 + w2 * 0.32);

      // A: High-frequency fine grain / cold-press paper tooth
      const d1 = periodicValueNoise(u, v, 64, 709);
      const d2 = periodicValueNoise(u, v, 128, 823);
      const grain = hash2i(x, y, 919);
      const detail = d1 * 0.45 + d2 * 0.35 + grain * 0.2;

      const idx = rowBase + x * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(fbm * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(ridged * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(worley * 255)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(detail * 255)));
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Stage 2a: 1024x1024 seamless hand-painted oil/gouache brushstroke texture
function bakeBrushTexture(renderer) {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { alpha: false });
  const rng = createRng(88421);

  // Neutral mid-tone warm parchment gouache base
  ctx.fillStyle = '#8b8882';
  ctx.fillRect(0, 0, size, size);

  const drawToroidal = (cx, cy, bound, drawFn) => {
    for (let oy = -1; oy <= 1; oy++) {
      const py = cy + oy * size;
      if (py + bound < 0 || py - bound > size) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const px = cx + ox * size;
        if (px + bound < 0 || px - bound > size) continue;
        ctx.save();
        ctx.translate(px, py);
        drawFn();
        ctx.restore();
      }
    }
  };

  // Layer 1: Broad soft gouache underpainting washes (warm ochre & cool slate-violet shifts)
  for (let i = 0; i < 320; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const len = 58 + rng() * 96;
    const wid = 24 + rng() * 44;
    const angle = (rng() - 0.5) * 1.15 - 0.35;
    const curve = (rng() - 0.5) * 26;
    const warm = rng() > 0.45;
    const lum = 114 + Math.floor(rng() * 52);
    const r = Math.min(255, lum + (warm ? 10 : -7));
    const g = Math.min(255, lum + (warm ? 4 : -2));
    const b = Math.min(255, lum + (warm ? -8 : 11));
    const alpha = 0.22 + rng() * 0.22;
    const bound = len * 0.75 + wid;

    drawToroidal(cx, cy, bound, () => {
      ctx.rotate(angle);
      ctx.strokeStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
      ctx.lineWidth = wid;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-len * 0.5, 0);
      ctx.quadraticCurveTo(0, curve, len * 0.5, 0);
      ctx.stroke();
    });
  }

  // Layer 2: Multi-bristle directional curved gouache dabs with subtle impasto highlight/shadow
  for (let i = 0; i < 820; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const len = 26 + rng() * 64;
    const wid = 8 + rng() * 18;
    const angle = (rng() - 0.5) * 1.5 - 0.3;
    const curve = (rng() - 0.5) * 14;
    const lum = 104 + Math.floor(rng() * 72);
    const warmShift = (rng() - 0.46) * 18;
    const r = Math.max(0, Math.min(255, Math.round(lum + warmShift * 0.7)));
    const g = Math.max(0, Math.min(255, Math.round(lum + warmShift * 0.2)));
    const b = Math.max(0, Math.min(255, Math.round(lum - warmShift * 0.75)));
    const alpha = 0.28 + rng() * 0.34;
    const bound = len * 0.7 + wid;

    drawToroidal(cx, cy, bound, () => {
      ctx.rotate(angle);
      ctx.lineCap = 'round';

      // Subtle impasto shadow underside
      ctx.strokeStyle = `rgba(${Math.max(0, r - 28)},${Math.max(0, g - 26)},${Math.max(0, b - 18)},${(alpha * 0.45).toFixed(3)})`;
      ctx.lineWidth = wid * 1.05;
      ctx.beginPath();
      ctx.moveTo(-len * 0.5, 1.8);
      ctx.quadraticCurveTo(0, curve + 1.8, len * 0.5, 1.8);
      ctx.stroke();

      // Main pigment stroke
      ctx.strokeStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
      ctx.lineWidth = wid;
      ctx.beginPath();
      ctx.moveTo(-len * 0.5, 0);
      ctx.quadraticCurveTo(0, curve, len * 0.5, 0);
      ctx.stroke();

      // Fine bristle tracks & sunlit impasto top edge
      ctx.strokeStyle = `rgba(${Math.min(255, r + 26)},${Math.min(255, g + 22)},${Math.min(255, b + 16)},${(alpha * 0.42).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, wid * 0.22);
      ctx.beginPath();
      ctx.moveTo(-len * 0.44, -wid * 0.24);
      ctx.quadraticCurveTo(0, curve - wid * 0.22, len * 0.44, -wid * 0.24);
      ctx.stroke();

      ctx.strokeStyle = `rgba(${Math.max(0, r - 18)},${Math.max(0, g - 18)},${Math.max(0, b - 12)},${(alpha * 0.32).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, wid * 0.14);
      ctx.beginPath();
      ctx.moveTo(-len * 0.4, wid * 0.16);
      ctx.quadraticCurveTo(0, curve + wid * 0.14, len * 0.4, wid * 0.16);
      ctx.stroke();
    });
  }

  // Layer 3: Fine dry-brush gouache flecks for lively canvas tooth
  for (let i = 0; i < 420; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const len = 8 + rng() * 18;
    const wid = 2.5 + rng() * 5.5;
    const angle = rng() * Math.PI;
    const bright = rng() > 0.45;
    const c = bright ? 168 + Math.floor(rng() * 44) : 82 + Math.floor(rng() * 34);
    const alpha = 0.16 + rng() * 0.18;

    drawToroidal(cx, cy, len + wid, () => {
      ctx.rotate(angle);
      ctx.fillStyle = `rgba(${c},${c - 2},${bright ? c - 8 : c + 6},${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.5, wid * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(4, renderer?.capabilities?.getMaxAnisotropy?.() || 1);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Stage 2b: 256x256 seamless drifting cumulus cloud shadow DataTexture
function bakeCloudShadowTexture() {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const inv = 1 / size;

  for (let y = 0; y < size; y++) {
    const v = y * inv;
    const row = y * size * 4;
    for (let x = 0; x < size; x++) {
      const u = x * inv;
      const n1 = periodicValueNoise(u, v, 3, 401);
      const n2 = periodicValueNoise(u, v, 6, 439);
      const n3 = periodicValueNoise(u, v, 12, 479);
      const n = n1 * 0.58 + n2 * 0.28 + n3 * 0.14;
      // Smooth billowing cumulus coverage: 1.0 = full sun, ~0.42 = soft cloud shadow
      const t = Math.max(0, Math.min(1, (n - 0.44) / 0.26));
      const smooth = t * t * (3 - 2 * t);
      const lightVal = 1.0 - smooth * 0.56;
      const byte = Math.max(0, Math.min(255, Math.round(lightVal * 255)));

      const idx = row + x * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Painterly brush dab helpers for the 2048x1024 4x2 foliage atlas
function paintLeafCluster(ctx, ox, oy, cellSize, rng, config) {
  const cx = ox + cellSize * 0.5;
  const cy = oy + cellSize * 0.5;

  // Clip strictly inside cell margin so cells never touch
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox + 10, oy + 10, cellSize - 20, cellSize - 20);
  ctx.clip();

  // Subtle interior twigs so canopy has authentic depth
  if (config.twigColor) {
    ctx.strokeStyle = config.twigColor;
    ctx.lineCap = 'round';
    for (let t = 0; t < 5; t++) {
      const a = (t / 5) * Math.PI * 2 + rng() * 0.6;
      const rLen = cellSize * (0.2 + rng() * 0.14);
      ctx.lineWidth = 4 + rng() * 4;
      ctx.beginPath();
      ctx.moveTo(cx + (rng() - 0.5) * 24, cy + (rng() - 0.5) * 24);
      ctx.quadraticCurveTo(
        cx + Math.cos(a + 0.25) * rLen * 0.55,
        cy + Math.sin(a + 0.25) * rLen * 0.55,
        cx + Math.cos(a) * rLen,
        cy + Math.sin(a) * rLen
      );
      ctx.stroke();
    }
  }

  // Paint 4 depth passes: deep shadow -> mid body -> sunlit crown -> luminous rim flecks
  const layers = config.layers;
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    for (let i = 0; i < layer.count; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.62) * cellSize * layer.spread;
      const px = cx + Math.cos(angle) * dist + (layer.offsetX || 0) * cellSize;
      const py = cy + Math.sin(angle) * dist + (layer.offsetY || 0) * cellSize;

      const rx = (layer.minR + rng() * (layer.maxR - layer.minR)) * cellSize;
      const ry = rx * (layer.aspectMin + rng() * (layer.aspectMax - layer.aspectMin));
      const rot = config.radial ? angle + (rng() - 0.5) * 0.55 : rng() * Math.PI * 2;
      const color = layer.colors[Math.floor(rng() * layer.colors.length)];

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.fillStyle = color;

      if (config.shape === 'pine') {
        // Fan of painted pine needle brush strokes
        const needles = 5;
        for (let n = 0; n < needles; n++) {
          const na = ((n / (needles - 1)) - 0.5) * 1.15;
          ctx.save();
          ctx.rotate(na);
          ctx.beginPath();
          ctx.ellipse(rx * 0.45, 0, rx * 0.62, ry * 0.34, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      } else if (config.shape === 'petal-puff') {
        // Soft overlapping 4-5 petal sakura flower rosette
        const petals = 4 + (rng() > 0.5 ? 1 : 0);
        for (let p = 0; p < petals; p++) {
          const pa = (p / petals) * Math.PI * 2;
          ctx.beginPath();
          ctx.ellipse(Math.cos(pa) * rx * 0.42, Math.sin(pa) * rx * 0.42, rx * 0.54, ry * 0.42, pa, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (config.shape === 'maple') {
        // Stylized 3-lobe painterly autumn leaf dab
        for (let lobe = -1; lobe <= 1; lobe++) {
          ctx.beginPath();
          ctx.ellipse(lobe * rx * 0.28, -Math.abs(lobe) * ry * 0.14, rx * 0.56, ry * 0.46, lobe * 0.48, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Organic gouache brushstroke oval dab
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Optional tiny warm stamens on sakura blossoms
  if (config.stamens) {
    ctx.fillStyle = '#ffdf78';
    for (let s = 0; s < 36; s++) {
      const a = rng() * Math.PI * 2;
      const d = Math.pow(rng(), 0.7) * cellSize * 0.34;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d - cellSize * 0.03, 2.2 + rng() * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function paintGrassTuftCell(ctx, ox, oy, cellSize, rng) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox + 8, oy + 8, cellSize - 16, cellSize - 10);
  ctx.clip();

  const baseY = oy + cellSize - 4;
  const blades = 36;

  // Back shaded blades first, then vibrant mid blades, then sunlit front blades
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < blades / 3; i++) {
      const t = (i + rng() * 0.85) / (blades / 3);
      const bx = ox + cellSize * (0.14 + t * 0.72);
      const lean = (t - 0.5) * cellSize * (0.55 + rng() * 0.45) + (rng() - 0.5) * 44;
      const height = cellSize * (0.42 + rng() * 0.46) * (pass === 1 ? 1.05 : 0.92);
      const width = 10 + rng() * 14;

      const tipX = bx + lean;
      const tipY = baseY - height;
      const ctrlX = bx + lean * 0.32;
      const ctrlY = baseY - height * 0.58;

      const grad = ctx.createLinearGradient(bx, baseY, tipX, tipY);
      if (pass === 0) {
        grad.addColorStop(0, '#21543d');
        grad.addColorStop(0.6, '#397b49');
        grad.addColorStop(1, '#79af51');
      } else if (pass === 1) {
        grad.addColorStop(0, '#2c6844');
        grad.addColorStop(0.55, '#559c4d');
        grad.addColorStop(1, '#a9cf61');
      } else {
        grad.addColorStop(0, '#367549');
        grad.addColorStop(0.5, '#72b453');
        grad.addColorStop(1, '#d3e576');
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(bx - width * 0.5, baseY);
      ctx.quadraticCurveTo(ctrlX - width * 0.35, ctrlY, tipX, tipY);
      ctx.quadraticCurveTo(ctrlX + width * 0.35, ctrlY, bx + width * 0.5, baseY);
      ctx.closePath();
      ctx.fill();
    }
  }

  // Tiny cheerful cream & golden meadow wildflowers tucked among grass tips
  const flowers = ['#fff7dd', '#ffe47c', '#ffd6e2'];
  for (let f = 0; f < 6; f++) {
    const fx = ox + cellSize * (0.22 + rng() * 0.56);
    const fy = oy + cellSize * (0.24 + rng() * 0.36);
    const fr = 6 + rng() * 5;
    ctx.fillStyle = flowers[f % flowers.length];
    for (let p = 0; p < 5; p++) {
      const a = (p / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(fx + Math.cos(a) * fr * 0.62, fy + Math.sin(a) * fr * 0.62, fr * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#f5ba3b';
    ctx.beginPath();
    ctx.arc(fx, fy, fr * 0.36, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function paintHangingVineCell(ctx, ox, oy, cellSize, rng) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(ox + 8, oy + 4, cellSize - 16, cellSize - 12);
  ctx.clip();

  const strands = 6;
  for (let s = 0; s < strands; s++) {
    const sx = ox + cellSize * (0.14 + (s / (strands - 1)) * 0.72 + (rng() - 0.5) * 0.05);
    const topY = oy + 6;
    const len = cellSize * (0.48 + rng() * 0.44);
    const sway = (rng() - 0.5) * 56;

    // Slender painterly vine stem
    ctx.strokeStyle = '#2d5c3e';
    ctx.lineWidth = 4.5 + rng() * 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, topY);
    ctx.quadraticCurveTo(sx + sway, topY + len * 0.5, sx + sway * 0.35, topY + len);
    ctx.stroke();

    // Cascading heart/teardrop painted leaves along the vine
    const leafCount = 9 + Math.floor(rng() * 6);
    for (let k = 0; k < leafCount; k++) {
      const u = (k + 0.4) / leafCount;
      const omt = 1 - u;
      const lx = omt * omt * sx + 2 * omt * u * (sx + sway) + u * u * (sx + sway * 0.35);
      const ly = topY + u * len;
      const side = (k % 2 === 0 ? 1 : -1);
      const lSize = (18 + rng() * 14) * (1.08 - u * 0.45);
      const leafColors = ['#265c43', '#3b804e', '#65ab55', '#9dcf68'];

      ctx.save();
      ctx.translate(lx + side * lSize * 0.45, ly);
      ctx.rotate(side * (0.55 + rng() * 0.45));
      ctx.fillStyle = leafColors[Math.min(leafColors.length - 1, Math.floor(rng() * leafColors.length))];
      ctx.beginPath();
      ctx.ellipse(0, 0, lSize * 0.78, lSize * 0.46, 0, 0, Math.PI * 2);
      ctx.fill();

      // Sunlit painterly highlight streak
      ctx.fillStyle = 'rgba(214, 240, 140, 0.38)';
      ctx.beginPath();
      ctx.ellipse(-lSize * 0.14, -lSize * 0.12, lSize * 0.42, lSize * 0.18, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();
}

function paintPetalSpriteCell(ctx, ox, oy, cellSize) {
  const cx = ox + cellSize * 0.5;
  const cy = oy + cellSize * 0.5;
  const r = cellSize * 0.36;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.28);

  // Soft ivory-cream hand-painted leaf/petal so vertex/instance color tints cleanly
  const grad = ctx.createRadialGradient(-r * 0.18, -r * 0.18, r * 0.08, 0, 0, r * 1.15);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.55, '#fbf7f2');
  grad.addColorStop(1, '#dfd8d4');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.05);
  ctx.bezierCurveTo(r * 0.88, -r * 0.62, r * 0.85, r * 0.58, 0, r * 1.02);
  ctx.bezierCurveTo(-r * 0.85, r * 0.58, -r * 0.88, -r * 0.62, 0, -r * 1.05);
  ctx.closePath();
  ctx.fill();

  // Delicate central vein highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.76);
  ctx.quadraticCurveTo(r * 0.08, 0, 0, r * 0.76);
  ctx.stroke();

  ctx.restore();
}

function paintMistPuffCell(ctx, ox, oy, cellSize, rng) {
  const cx = ox + cellSize * 0.5;
  const cy = oy + cellSize * 0.5;

  ctx.save();
  ctx.beginPath();
  ctx.rect(ox + 8, oy + 8, cellSize - 16, cellSize - 16);
  ctx.clip();

  // Layered fluffy radial painterly mist dabs
  const puffs = 14;
  for (let i = 0; i < puffs; i++) {
    const a = (i / puffs) * Math.PI * 2 + rng() * 0.4;
    const dist = i === 0 ? 0 : cellSize * (0.07 + rng() * 0.16);
    const px = cx + Math.cos(a) * dist;
    const py = cy + Math.sin(a) * dist;
    const pr = cellSize * (i === 0 ? 0.34 : 0.14 + rng() * 0.12);

    const grad = ctx.createRadialGradient(px, py - pr * 0.12, pr * 0.08, px, py, pr);
    grad.addColorStop(0, 'rgba(255, 253, 250, 0.52)');
    grad.addColorStop(0.55, 'rgba(244, 248, 255, 0.28)');
    grad.addColorStop(1, 'rgba(235, 244, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

// Fast per-cell alpha edge color-bleed padding (eliminates dark mipmap fringes!)
function applyPerCellAlphaColorBleed(ctx, width, height, cellSize, passes = 5) {
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const totalPixels = width * height;
  const filled = new Uint8Array(totalPixels);
  const nextFilled = new Uint8Array(totalPixels);
  const nextRgb = new Uint8Array(totalPixels * 3);

  for (let i = 0; i < totalPixels; i++) {
    if (data[i * 4 + 3] > 18) {
      filled[i] = 1;
      nextFilled[i] = 1;
    }
  }

  const cols = width / cellSize;
  const rows = height / cellSize;

  for (let pass = 0; pass < passes; pass++) {
    let anyChanged = false;
    for (let cr = 0; cr < rows; cr++) {
      const yMin = cr * cellSize;
      const yMax = yMin + cellSize - 1;
      for (let cc = 0; cc < cols; cc++) {
        const xMin = cc * cellSize;
        const xMax = xMin + cellSize - 1;

        for (let y = yMin; y <= yMax; y++) {
          const rowIdx = y * width;
          for (let x = xMin; x <= xMax; x++) {
            const p = rowIdx + x;
            if (filled[p]) continue;

            let sr = 0;
            let sg = 0;
            let sb = 0;
            let count = 0;

            if (x > xMin && filled[p - 1]) {
              const di = (p - 1) * 4;
              sr += data[di]; sg += data[di + 1]; sb += data[di + 2]; count++;
            }
            if (x < xMax && filled[p + 1]) {
              const di = (p + 1) * 4;
              sr += data[di]; sg += data[di + 1]; sb += data[di + 2]; count++;
            }
            if (y > yMin && filled[p - width]) {
              const di = (p - width) * 4;
              sr += data[di]; sg += data[di + 1]; sb += data[di + 2]; count++;
            }
            if (y < yMax && filled[p + width]) {
              const di = (p + width) * 4;
              sr += data[di]; sg += data[di + 1]; sb += data[di + 2]; count++;
            }

            if (count > 0) {
              const inv = 1 / count;
              const ri = p * 3;
              nextRgb[ri] = (sr * inv) | 0;
              nextRgb[ri + 1] = (sg * inv) | 0;
              nextRgb[ri + 2] = (sb * inv) | 0;
              nextFilled[p] = 1;
              anyChanged = true;
            }
          }
        }
      }
    }

    if (!anyChanged) break;
    for (let i = 0; i < totalPixels; i++) {
      if (!filled[i] && nextFilled[i]) {
        filled[i] = 1;
        const di = i * 4;
        const ri = i * 3;
        data[di] = nextRgb[ri];
        data[di + 1] = nextRgb[ri + 1];
        data[di + 2] = nextRgb[ri + 2];
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

// Stage 3: 2048x1024 hand-painted 4x2 foliage atlas with edge color-bleed padding
function bakeFoliageAtlas(renderer) {
  const width = 2048;
  const height = 1024;
  const cellSize = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: true });
  ctx.clearRect(0, 0, width, height);

  const rng = createRng(99107);

  // Cell 0 (col 0, row 0): Coastal Pine bough cluster
  paintLeafCluster(ctx, 0 * cellSize, 0 * cellSize, cellSize, rng, {
    shape: 'pine',
    radial: true,
    twigColor: '#4c382e',
    layers: [
      { count: 44, spread: 0.34, offsetY: 0.04, minR: 0.08, maxR: 0.13, aspectMin: 0.45, aspectMax: 0.65, colors: ['#183a3c', '#1e4643', '#234f47'] },
      { count: 52, spread: 0.37, offsetY: 0.0, minR: 0.075, maxR: 0.12, aspectMin: 0.42, aspectMax: 0.62, colors: ['#285c49', '#316a4c', '#3c774d'] },
      { count: 42, spread: 0.36, offsetY: -0.04, minR: 0.06, maxR: 0.105, aspectMin: 0.38, aspectMax: 0.56, colors: ['#528a51', '#6b9f56', '#89b462'] },
      { count: 20, spread: 0.30, offsetY: -0.07, minR: 0.045, maxR: 0.08, aspectMin: 0.35, aspectMax: 0.52, colors: ['#a5c76e', '#bdd681'] }
    ]
  });

  // Cell 1 (col 1, row 0): Sakura cherry blossom cluster
  paintLeafCluster(ctx, 1 * cellSize, 0 * cellSize, cellSize, rng, {
    shape: 'petal-puff',
    radial: false,
    twigColor: '#563644',
    stamens: true,
    layers: [
      { count: 42, spread: 0.34, offsetY: 0.04, minR: 0.075, maxR: 0.12, aspectMin: 0.72, aspectMax: 0.95, colors: ['#b15d7b', '#c46c8a', '#cf7896'] },
      { count: 56, spread: 0.37, offsetY: 0.0, minR: 0.065, maxR: 0.11, aspectMin: 0.72, aspectMax: 0.96, colors: ['#e48eab', '#f0a2bc', '#f6b3c9'] },
      { count: 48, spread: 0.36, offsetY: -0.04, minR: 0.055, maxR: 0.095, aspectMin: 0.75, aspectMax: 0.98, colors: ['#fcc8da', '#ffd8e6', '#ffe7ef'] },
      { count: 24, spread: 0.30, offsetY: -0.08, minR: 0.04, maxR: 0.075, aspectMin: 0.78, aspectMax: 1.0, colors: ['#fff3f7', '#fffaf9'] }
    ]
  });

  // Cell 2 (col 2, row 0): Golden Autumn broadleaf cluster
  paintLeafCluster(ctx, 2 * cellSize, 0 * cellSize, cellSize, rng, {
    shape: 'maple',
    radial: false,
    twigColor: '#4c3228',
    layers: [
      { count: 42, spread: 0.34, offsetY: 0.04, minR: 0.075, maxR: 0.12, aspectMin: 0.68, aspectMax: 0.92, colors: ['#7d2e24', '#963826', '#ad4528'] },
      { count: 54, spread: 0.37, offsetY: 0.0, minR: 0.065, maxR: 0.11, aspectMin: 0.68, aspectMax: 0.94, colors: ['#cf582a', '#df702d', '#eb8830'] },
      { count: 46, spread: 0.36, offsetY: -0.04, minR: 0.055, maxR: 0.095, aspectMin: 0.70, aspectMax: 0.95, colors: ['#f4a538', '#f9be46', '#fdd158'] },
      { count: 22, spread: 0.30, offsetY: -0.08, minR: 0.04, maxR: 0.075, aspectMin: 0.72, aspectMax: 0.96, colors: ['#ffe47b', '#fff0a4'] }
    ]
  });

  // Cell 3 (col 3, row 0): Lush Emerald meadow foliage cluster
  paintLeafCluster(ctx, 3 * cellSize, 0 * cellSize, cellSize, rng, {
    shape: 'oval',
    radial: false,
    twigColor: '#4a3a2b',
    layers: [
      { count: 46, spread: 0.34, offsetY: 0.04, minR: 0.075, maxR: 0.125, aspectMin: 0.65, aspectMax: 0.92, colors: ['#1f4f49', '#255d4a', '#2c6c4b'] },
      { count: 58, spread: 0.37, offsetY: 0.0, minR: 0.065, maxR: 0.11, aspectMin: 0.65, aspectMax: 0.94, colors: ['#39804c', '#4a934d', '#5da54e'] },
      { count: 48, spread: 0.36, offsetY: -0.04, minR: 0.055, maxR: 0.095, aspectMin: 0.68, aspectMax: 0.95, colors: ['#7bbc52', '#95cb59', '#b0d862'] },
      { count: 24, spread: 0.30, offsetY: -0.08, minR: 0.04, maxR: 0.075, aspectMin: 0.70, aspectMax: 0.96, colors: ['#cfe575', '#e4f092'] }
    ]
  });

  // Cell 4 (col 0, row 1): Swaying stylized grass tuft blades
  paintGrassTuftCell(ctx, 0 * cellSize, 1 * cellSize, cellSize, rng);

  // Cell 5 (col 1, row 1): Hanging floating-island emerald vine fronds
  paintHangingVineCell(ctx, 1 * cellSize, 1 * cellSize, cellSize, rng);

  // Cell 6 (col 2, row 1): Individual leaf / sakura petal sprite
  paintPetalSpriteCell(ctx, 2 * cellSize, 1 * cellSize, cellSize);

  // Cell 7 (col 3, row 1): Soft painterly cloud / waterfall mist puff sprite
  paintMistPuffCell(ctx, 3 * cellSize, 1 * cellSize, cellSize, rng);

  // Dilate RGB into alpha=0 boundary pixels inside each cell so mipmaps never show dark edges
  applyPerCellAlphaColorBleed(ctx, width, height, cellSize, 5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(4, renderer?.capabilities?.getMaxAnisotropy?.() || 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// Stage 4: GPU-baked 1024x512 equirectangular volumetric cumulus sky panoramas
const SKY_BAKE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const SKY_BAKE_FRAG = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform sampler2D uNoiseTex;
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uMidSkyColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunGlowColor;
  uniform vec3 uCloudLitColor;
  uniform vec3 uCloudShadowColor;
  uniform vec3 uCloudRimColor;
  uniform float uCloudCoverage;
  uniform float uCloudDensity;
  uniform float uAuroraStrength;
  uniform float uStarStrength;
  uniform float uSeedOffset;

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    float denom = max(0.001, 1.0 + g2 - 2.0 * g * cosTheta);
    return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
  }

  float sampleCloudDensity(vec3 p, float heightFrac) {
    // Macro cloud bank island mask so 55-65% of the sky stays crisp open sky
    // punctuated by bold towering Studio Ghibli cumulus clusters!
    vec2 uvMacro = p.xz * 0.044 + vec2(uSeedOffset * 0.29, -uSeedOffset * 0.17);
    vec2 uvMain = p.xz * 0.105 + vec2(uSeedOffset * 0.41, uSeedOffset * 0.23);
    vec2 uvDetail = p.xz * 0.27 + vec2(-uSeedOffset * 0.19, heightFrac * 0.32);

    vec4 nMacro = texture2D(uNoiseTex, uvMacro);
    vec4 nA = texture2D(uNoiseTex, uvMain);
    vec4 nB = texture2D(uNoiseTex, uvDetail);

    // Distinct isolated cumulus banks with crisp clear-sky corridors between them
    float bankThreshold = mix(0.62, 0.44, clamp(uCloudCoverage, 0.0, 1.0));
    float macroBank = smoothstep(bankThreshold, bankThreshold + 0.22, nMacro.r * 0.72 + (1.0 - nMacro.b) * 0.28);
    if (macroBank <= 0.001) return 0.0;

    // Towering cauliflower turret height scales with bank core strength (flat base, tall peaks)
    float localTop = 0.28 + 0.72 * macroBank;
    float hLocal = heightFrac / max(0.15, localTop);
    if (hLocal >= 1.0) return 0.0;

    float baseShape = smoothstep(0.0, 0.14, hLocal) * smoothstep(1.0, 0.56, hLocal);
    float turret = (nA.r * 0.55 + (1.0 - nA.b) * 0.45);
    float crispEdge = (1.0 - nB.b) * 0.62 + nB.r * 0.38;

    // Carve crisp billowy cauliflower puffs instead of hazy mist
    float d = macroBank * (0.55 + 0.75 * turret) - 0.36 - (1.0 - crispEdge) * (0.22 + 0.30 * hLocal);
    return smoothstep(0.0, 0.24, d) * baseShape * uCloudDensity;
  }

  vec3 renderAurora(vec3 dir) {
    if (uAuroraStrength <= 0.001 || dir.y <= 0.015) return vec3(0.0);
    vec3 accum = vec3(0.0);
    float hBase = 1.05;
    float hSpan = 1.18;

    for (int i = 0; i < 16; i++) {
      float fi = float(i) / 15.0;
      float t = (hBase + fi * hSpan) / max(0.09, dir.y);
      vec2 p = dir.xz * t;

      // Two sweeping sinusoidal northern aurora arcs with vertical curtain striations
      float waveA = sin(p.x * 0.34 + 0.6 + sin(p.y * 0.22 + 0.8) * 1.35);
      float arcA = exp(-pow(abs(p.y + 2.4 + waveA * 1.65) * 0.58, 2.0));

      float waveB = cos(p.x * 0.28 - 0.9 + sin(p.y * 0.26 - 1.1) * 1.25);
      float arcB = exp(-pow(abs(p.y + 4.8 + waveB * 2.15) * 0.44, 2.0));

      vec4 n1 = texture2D(uNoiseTex, p * 0.08 + vec2(0.14, 0.22));
      vec4 nRay = texture2D(uNoiseTex, vec2(p.x * 0.26 + n1.r * 0.35, p.y * 0.08 + fi * 0.04));

      float shafts = smoothstep(0.24, 0.86, nRay.g * 0.68 + n1.r * 0.32);
      float curtain = (arcA * 1.1 + arcB * 0.85) * (0.35 + 0.95 * shafts);

      // Vertical curtain spectrum: luminous emerald bottom -> vivid cyan mid -> violet-magenta top
      float vertEnv = smoothstep(0.0, 0.18, fi) * pow(max(0.0, 1.0 - fi), 1.25);
      float horizonFade = smoothstep(0.02, 0.16, dir.y) * smoothstep(0.96, 0.52, dir.y);

      vec3 colBot = vec3(0.12, 1.55, 0.90);
      vec3 colMid = vec3(0.14, 1.05, 1.48);
      vec3 colTop = vec3(0.84, 0.26, 1.34);
      vec3 bandCol = mix(colBot, colMid, smoothstep(0.05, 0.48, fi));
      bandCol = mix(bandCol, colTop, smoothstep(0.42, 0.92, fi));

      accum += bandCol * curtain * vertEnv * horizonFade * 0.17;
    }
    return accum * uAuroraStrength;
  }

  vec3 renderStars(vec3 dir) {
    if (uStarStrength <= 0.001 || dir.y <= 0.0) return vec3(0.0);
    vec3 col = vec3(0.0);
    float above = smoothstep(0.01, 0.22, dir.y);

    // Subtle deep-indigo Milky Way stardust veil (kept dark so midnight sky stays velvety)
    vec3 mwAxis = normalize(vec3(0.45, 0.72, -0.52));
    float mwBand = exp(-pow(abs(dot(dir, mwAxis)) * 5.2, 2.0));
    vec4 mwNoise = texture2D(uNoiseTex, dir.xz / (dir.y + 0.55) * 0.35 + 0.5);
    col += vec3(0.022, 0.032, 0.072) * mwBand * mwNoise.r * above;

    // Crisp pinpoint starfield across two fine unit-sphere grids
    vec3 cell1 = floor(dir * 250.0);
    float h1 = hash13(cell1);
    if (h1 > 0.9925) {
      vec3 center1 = normalize(cell1 + 0.5);
      float d1 = length(dir - center1) * 250.0;
      float star = exp(-d1 * d1 * 32.0) * smoothstep(0.9925, 0.9998, h1);
      vec3 tint = mix(vec3(0.76, 0.90, 1.0), vec3(1.0, 0.90, 0.74), hash13(cell1 + 17.0));
      col += tint * star * 2.6 * above;
    }

    vec3 cell2 = floor(dir * 410.0);
    float h2 = hash13(cell2 + 41.0);
    if (h2 > 0.9945) {
      vec3 center2 = normalize(cell2 + 0.5);
      float d2 = length(dir - center2) * 410.0;
      float star = exp(-d2 * d2 * 36.0) * smoothstep(0.9945, 0.9999, h2);
      col += vec3(0.86, 0.93, 1.0) * star * 1.45 * above;
    }

    return col * uStarStrength;
  }

  void main() {
    // Exact equirectangular mapping aligned so -Z (north) sits at u = 0.5
    float az = (vUv.x - 0.5) * TWO_PI;
    float el = (vUv.y - 0.5) * PI;
    float cosEl = cos(el);
    vec3 dir = normalize(vec3(cosEl * sin(az), sin(el), -cosEl * cos(az)));

    float yUp = max(0.0, dir.y);
    float sunCos = dot(dir, uSunDir);

    // 1. Deep Painterly Rayleigh + Mie Sky Gradient (linear HDR calibrated for AgX)
    vec3 sky = mix(uHorizonColor, uMidSkyColor, pow(yUp, 0.36));
    sky = mix(sky, uZenithColor, pow(yUp, 0.92));

    // Directional horizon warm glow focused toward sun, keeping opposite sky richly saturated
    float horizMask = pow(max(0.0, 1.0 - yUp), 4.2);
    float sunAzGlow = pow(max(0.0, sunCos * 0.5 + 0.5), 4.5);
    sky += uSunGlowColor * horizMask * sunAzGlow * 0.42;

    // Focused physical Mie forward scatter tightly around solar/lunar disc
    float mieTight = pow(max(0.0, sunCos), 48.0) * 0.52;
    float mieBroad = pow(max(0.0, sunCos), 9.0) * 0.14;
    sky += uSunGlowColor * (mieTight + mieBroad) * smoothstep(-0.06, 0.14, dir.y);

    // Lower hemisphere ocean-bounce reflection tint
    if (dir.y < 0.0) {
      float belowT = smoothstep(0.0, -0.35, dir.y);
      sky = mix(uHorizonColor * 0.82, uGroundColor, belowT);
    }

    // 2. Stars & Aurora Borealis (active for Starlight Aurora)
    sky += renderStars(dir);
    sky += renderAurora(dir);

    // 3. Volumetric Raymarched Ghibli Cumulus Cloud Shell
    if (dir.y > 0.015 && uCloudDensity > 0.001) {
      float rEarth = 18.0;
      float rMin = rEarth + 0.92;
      float rMax = rEarth + 2.55;

      float b = rEarth * dir.y;
      float tStart = sqrt(max(0.0, b * b + rMin * rMin - rEarth * rEarth)) - b;
      float tEnd = sqrt(max(0.0, b * b + rMax * rMax - rEarth * rEarth)) - b;

      tEnd = min(tEnd, tStart + 15.0);
      const int STEPS = 28;
      float stepLen = (tEnd - tStart) / float(STEPS);

      float transmittance = 1.0;
      vec3 cloudAccum = vec3(0.0);

      float phaseFwd = hgPhase(sunCos, 0.74);
      float phaseBack = hgPhase(sunCos, -0.20);
      float phase = mix(phaseBack, phaseFwd, 0.72);
      float silverLining = pow(max(0.0, sunCos), 12.0) * 0.95;

      float jitter = fract(sin(dot(vUv, vec2(127.1, 311.7))) * 43758.5453) * 0.85;

      for (int i = 0; i < STEPS; i++) {
        if (transmittance < 0.02) break;
        float t = tStart + (float(i) + jitter) * stepLen;
        vec3 pos = vec3(0.0, rEarth, 0.0) + dir * t;
        float alt = length(pos) - rEarth;
        float hFrac = clamp((alt - 0.92) / 1.63, 0.0, 1.0);

        float dens = sampleCloudDensity(pos, hFrac);
        if (dens > 0.002) {
          // 4-step sun-march self-shadowing for bold sculpted Miyazaki cloud volume
          float sunOptical = 0.0;
          for (int s = 1; s <= 4; s++) {
            float st = float(s) * 0.30;
            vec3 sp = pos + uSunDir * st;
            float sAlt = length(sp) - rEarth;
            float sFrac = clamp((sAlt - 0.92) / 1.63, 0.0, 1.0);
            if (sFrac > 0.0 && sFrac < 1.0) {
              sunOptical += sampleCloudDensity(sp, sFrac) * 0.38;
            }
          }

          float lightTrans = exp(-sunOptical * 2.35);
          float powder = 1.0 - exp(-dens * 4.5);
          float sunLit = clamp(lightTrans * (0.48 + 0.52 * powder) + lightTrans * phase * 0.38, 0.0, 1.35);

          // High-contrast Ghibli cloud shading: cool cobalt/violet undersides -> blazing sunlit crowns
          float heightTint = smoothstep(0.06, 0.78, hFrac);
          vec3 baseShade = mix(uCloudShadowColor, uCloudLitColor, clamp(sunLit * 0.82 + heightTint * 0.24, 0.0, 1.0));
          baseShade += uCloudRimColor * lightTrans * silverLining * (0.40 + 0.60 * heightTint);

          // Gentle distance aerial softening preserving sculptural horizon cloud silhouettes
          float distFade = exp(-t * 0.015);
          vec3 sampleCol = mix(uHorizonColor * 0.95, baseShade, distFade);

          float stepExtinction = exp(-dens * stepLen * 1.95);
          float alpha = 1.0 - stepExtinction;
          cloudAccum += transmittance * sampleCol * alpha;
          transmittance *= stepExtinction;
        }
      }

      float horizonFade = smoothstep(0.015, 0.085, dir.y);
      sky = mix(sky, sky * transmittance + cloudAccum, horizonFade);
    }

    gl_FragColor = vec4(max(vec3(0.0), sky), 1.0);
  }
`;

const SKY_BAKE_CONFIGS = {
  golden: {
    sunDir: SKY_SUN_DIRECTIONS.golden,
    zenith: new THREE.Color(0.032, 0.088, 0.30),
    midSky: new THREE.Color(0.14, 0.22, 0.44),
    horizon: new THREE.Color(0.95, 0.40, 0.14),
    ground: new THREE.Color(0.12, 0.14, 0.28),
    sunGlow: new THREE.Color(1.45, 0.72, 0.24),
    cloudLit: new THREE.Color(1.45, 0.96, 0.56),
    cloudShadow: new THREE.Color(0.13, 0.15, 0.34),
    cloudRim: new THREE.Color(1.95, 1.25, 0.58),
    coverage: 0.56,
    density: 2.55,
    aurora: 0.0,
    stars: 0.0,
    seed: 1.4
  },
  azure: {
    sunDir: SKY_SUN_DIRECTIONS.azure,
    zenith: new THREE.Color(0.018, 0.11, 0.54),
    midSky: new THREE.Color(0.065, 0.32, 0.80),
    horizon: new THREE.Color(0.36, 0.68, 0.94),
    ground: new THREE.Color(0.10, 0.28, 0.52),
    sunGlow: new THREE.Color(1.15, 0.98, 0.72),
    cloudLit: new THREE.Color(1.45, 1.44, 1.38),
    cloudShadow: new THREE.Color(0.16, 0.26, 0.52),
    cloudRim: new THREE.Color(1.62, 1.64, 1.58),
    coverage: 0.54,
    density: 2.75,
    aurora: 0.0,
    stars: 0.0,
    seed: 4.8
  },
  aurora: {
    sunDir: SKY_SUN_DIRECTIONS.aurora,
    zenith: new THREE.Color(0.004, 0.008, 0.034),
    midSky: new THREE.Color(0.010, 0.022, 0.075),
    horizon: new THREE.Color(0.024, 0.060, 0.14),
    ground: new THREE.Color(0.008, 0.016, 0.042),
    sunGlow: new THREE.Color(0.22, 0.38, 0.62),
    cloudLit: new THREE.Color(0.12, 0.22, 0.36),
    cloudShadow: new THREE.Color(0.014, 0.022, 0.058),
    cloudRim: new THREE.Color(0.30, 0.56, 0.74),
    coverage: 0.34,
    density: 0.55,
    aurora: 2.35,
    stars: 1.25,
    seed: 8.3
  }
};

function bakeSkyPanoramas(renderer, noiseTex) {
  const width = 1024;
  const height = 512;

  const isWebGL2 = Boolean(renderer?.capabilities?.isWebGL2);
  const canHalfFloatFBO =
    isWebGL2 &&
    Boolean(
      renderer.extensions?.get?.('EXT_color_buffer_float') ||
      renderer.extensions?.get?.('EXT_color_buffer_half_float')
    );

  const rtOptions = {
    type: canHalfFloatFBO ? THREE.HalfFloatType : THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false
  };

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    vertexShader: SKY_BAKE_VERT,
    fragmentShader: SKY_BAKE_FRAG,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uNoiseTex: { value: noiseTex },
      uSunDir: { value: new THREE.Vector3() },
      uZenithColor: { value: new THREE.Color() },
      uMidSkyColor: { value: new THREE.Color() },
      uHorizonColor: { value: new THREE.Color() },
      uGroundColor: { value: new THREE.Color() },
      uSunGlowColor: { value: new THREE.Color() },
      uCloudLitColor: { value: new THREE.Color() },
      uCloudShadowColor: { value: new THREE.Color() },
      uCloudRimColor: { value: new THREE.Color() },
      uCloudCoverage: { value: 0.5 },
      uCloudDensity: { value: 1.5 },
      uAuroraStrength: { value: 0.0 },
      uStarStrength: { value: 0.0 },
      uSeedOffset: { value: 0.0 }
    }
  });

  const bakeScene = new THREE.Scene();
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  bakeScene.add(new THREE.Mesh(quadGeo, quadMat));

  const prevRT = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevToneMapping = renderer.toneMapping;
  renderer.autoClear = true;
  renderer.toneMapping = THREE.NoToneMapping;

  const targets = {};
  const textures = {};

  for (const presetId of ['golden', 'azure', 'aurora']) {
    const cfg = SKY_BAKE_CONFIGS[presetId];
    const rt = new THREE.WebGLRenderTarget(width, height, rtOptions);
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    rt.texture.wrapS = THREE.RepeatWrapping;
    rt.texture.wrapT = THREE.ClampToEdgeWrapping;

    quadMat.uniforms.uSunDir.value.set(cfg.sunDir.x, cfg.sunDir.y, cfg.sunDir.z).normalize();
    quadMat.uniforms.uZenithColor.value.copy(cfg.zenith);
    quadMat.uniforms.uMidSkyColor.value.copy(cfg.midSky);
    quadMat.uniforms.uHorizonColor.value.copy(cfg.horizon);
    quadMat.uniforms.uGroundColor.value.copy(cfg.ground);
    quadMat.uniforms.uSunGlowColor.value.copy(cfg.sunGlow);
    quadMat.uniforms.uCloudLitColor.value.copy(cfg.cloudLit);
    quadMat.uniforms.uCloudShadowColor.value.copy(cfg.cloudShadow);
    quadMat.uniforms.uCloudRimColor.value.copy(cfg.cloudRim);
    quadMat.uniforms.uCloudCoverage.value = cfg.coverage;
    quadMat.uniforms.uCloudDensity.value = cfg.density;
    quadMat.uniforms.uAuroraStrength.value = cfg.aurora;
    quadMat.uniforms.uStarStrength.value = cfg.stars;
    quadMat.uniforms.uSeedOffset.value = cfg.seed;

    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(bakeScene, bakeCam);

    targets[presetId] = rt;
    textures[presetId] = rt.texture;
  }

  renderer.setRenderTarget(prevRT);
  renderer.autoClear = prevAutoClear;
  renderer.toneMapping = prevToneMapping;

  quadGeo.dispose();
  quadMat.dispose();

  return { textures, targets };
}

/**
 * Startup pre-baking pipeline. Yields 1 rAF between stages so the loading progress bar
 * animates smoothly while all procedural textures & GPU sky panoramas bake once.
 */
export async function bakeProceduralAssets(renderer, onProgress) {
  const report = (fraction, label) => {
    if (typeof onProgress === 'function') {
      onProgress(Math.max(0, Math.min(1, fraction)), label);
    }
  };

  report(0.05, 'Preparing procedural painterly canvas...');
  await nextFrame();

  // Stage 1: Seamless periodic 4-channel noise DataTexture
  report(0.22, 'Baking seamless multi-channel noise...');
  const noiseTex = bakeNoiseTexture();
  await nextFrame();

  // Stage 2: Gouache brushstroke texture + drifting cumulus cloud shadow map
  report(0.48, 'Painting gouache brushwork & cloud shadows...');
  const brushTex = bakeBrushTexture(renderer);
  const cloudShadowTex = bakeCloudShadowTexture();
  await nextFrame();

  // Stage 3: 2048x1024 4x2 hand-painted foliage atlas with alpha edge bleed
  report(0.76, 'Hand-painting multi-species foliage atlas...');
  const foliageAtlas = bakeFoliageAtlas(renderer);
  await nextFrame();

  // Stage 4: GPU-raymarched volumetric cumulus sky panoramas for all 3 presets
  report(0.92, 'Baking volumetric sky panoramas...');
  const { textures: skyPanoramas, targets: skyTargets } = bakeSkyPanoramas(renderer, noiseTex);
  await nextFrame();

  report(1.0, 'Skycrest Archipelago ready');

  function dispose() {
    noiseTex.dispose();
    brushTex.dispose();
    cloudShadowTex.dispose();
    foliageAtlas.dispose();
    for (const key of Object.keys(skyTargets)) {
      skyTargets[key].dispose();
    }
  }

  return {
    noiseTex,
    brushTex,
    foliageAtlas,
    skyPanoramas,
    cloudShadowTex,
    dispose
  };
}
