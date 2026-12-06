// Painterly Ghibli/Gouache World for Skycrest Archipelago.
// Features:
//  - Smooth high-res archipelago terrain & 4 seamless floating islands with baked vertex AO,
//    gouache brushstroke shading, static + cloud shadows, hanging vines, waterfalls & orbiting rocks
//  - Multi-species painterly foliage (pine, sakura, autumn, meadow) with 3-tier LOD + 2D spatial hash culling
//  - Swaying instanced meadow grass tufts & smoothly sculpted mossy boulders
//  - Ghibli watercolor ocean with Worley shoreline foam, planar/sky reflections & real-time skim wake buffer
//  - 1-draw-call GPU-baked volumetric cumulus sky dome + infinite horizon silhouette ring
//  - Zero flatShading, zero per-frame allocations inside update()

import * as THREE from 'three';
import {
  WATER_LEVEL,
  WORLD_RADIUS,
  SKY_PRESETS,
  FLOATING_ISLANDS,
  TREE_CANOPY_ZONES,
  getTerrainHeight,
  getTerrainNormal,
  getIslandSurfaceHeight
} from './terrain_math.js';
import { SKY_SUN_DIRECTIONS } from './bake.js';

const MAX_WAKE_POINTS = 24;
const WAKE_LIFETIME = 3.0;

const SPECIES_ATLAS_UV = {
  pine: [0.0, 0.5],
  sakura: [0.25, 0.5],
  autumn: [0.5, 0.5],
  meadow: [0.75, 0.5]
};

const SPECIES_BARK_COLOR = {
  pine: new THREE.Color('#5a3f34'),
  sakura: new THREE.Color('#543a44'),
  autumn: new THREE.Color('#5f4332'),
  meadow: new THREE.Color('#5c4836')
};

const PRESET_STYLES = {
  golden: {
    sunDir: new THREE.Vector3(
      SKY_SUN_DIRECTIONS.golden.x,
      SKY_SUN_DIRECTIONS.golden.y,
      SKY_SUN_DIRECTIONS.golden.z
    ).normalize(),
    sunColor: new THREE.Color('#ffd084'),
    shadowTint: new THREE.Color('#424a82'),
    aerialColor: new THREE.Color('#6d7eb5'),
    aerialSunColor: new THREE.Color('#f0964e'),
    aerialDensity: 0.0024,
    hemiSky: new THREE.Color('#ffd498'),
    hemiGround: new THREE.Color('#434c80'),
    hemiIntensity: 1.04,
    fillColor: new THREE.Color('#7f90d2'),
    fillIntensity: 0.40,
    oceanShallow: new THREE.Color('#2ab5a4'),
    oceanMid: new THREE.Color('#196488'),
    oceanDeep: new THREE.Color('#142c58'),
    oceanSpec: new THREE.Color('#ffdc92'),
    horizonBase: new THREE.Color('#5a6ca4'),
    horizonRim: new THREE.Color('#eb9452'),
    sunDiscColor: new THREE.Color('#fff2c2'),
    sunHaloColor: new THREE.Color('#ff8e38'),
    sunDiscRadius: 0.032,
    foliageSunBoost: 1.24,
    waterfallTint: new THREE.Color('#d2f4f8')
  },
  azure: {
    sunDir: new THREE.Vector3(
      SKY_SUN_DIRECTIONS.azure.x,
      SKY_SUN_DIRECTIONS.azure.y,
      SKY_SUN_DIRECTIONS.azure.z
    ).normalize(),
    sunColor: new THREE.Color('#fff5df'),
    shadowTint: new THREE.Color('#3f5a96'),
    aerialColor: new THREE.Color('#5da0df'),
    aerialSunColor: new THREE.Color('#b4defc'),
    aerialDensity: 0.0020,
    hemiSky: new THREE.Color('#c2e4ff'),
    hemiGround: new THREE.Color('#3f6090'),
    hemiIntensity: 1.16,
    fillColor: new THREE.Color('#86bef4'),
    fillIntensity: 0.38,
    oceanShallow: new THREE.Color('#1cd4bc'),
    oceanMid: new THREE.Color('#127eb2'),
    oceanDeep: new THREE.Color('#0e4078'),
    oceanSpec: new THREE.Color('#ffffff'),
    horizonBase: new THREE.Color('#4e8ed0'),
    horizonRim: new THREE.Color('#b8e2ff'),
    sunDiscColor: new THREE.Color('#fffef2'),
    sunHaloColor: new THREE.Color('#a4dcff'),
    sunDiscRadius: 0.026,
    foliageSunBoost: 1.16,
    waterfallTint: new THREE.Color('#dcffff')
  },
  aurora: {
    sunDir: new THREE.Vector3(
      SKY_SUN_DIRECTIONS.aurora.x,
      SKY_SUN_DIRECTIONS.aurora.y,
      SKY_SUN_DIRECTIONS.aurora.z
    ).normalize(),
    sunColor: new THREE.Color('#84ccf8'),
    shadowTint: new THREE.Color('#131b3a'),
    aerialColor: new THREE.Color('#101b38'),
    aerialSunColor: new THREE.Color('#247888'),
    aerialDensity: 0.0024,
    hemiSky: new THREE.Color('#406aa8'),
    hemiGround: new THREE.Color('#111834'),
    hemiIntensity: 0.64,
    fillColor: new THREE.Color('#34a694'),
    fillIntensity: 0.28,
    oceanShallow: new THREE.Color('#146c80'),
    oceanMid: new THREE.Color('#0c3056'),
    oceanDeep: new THREE.Color('#061128'),
    oceanSpec: new THREE.Color('#a6ecff'),
    horizonBase: new THREE.Color('#0c1630'),
    horizonRim: new THREE.Color('#26847c'),
    sunDiscColor: new THREE.Color('#e6f5ff'),
    sunHaloColor: new THREE.Color('#38c6b8'),
    sunDiscRadius: 0.025,
    foliageSunBoost: 0.74,
    waterfallTint: new THREE.Color('#7cdbe6')
  }
};

function createRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// SHARED GLSL CHUNKS (Static Shadow PCF, Cloud Shadow, Aerial Perspective)
// ============================================================================

const COMMON_SHADOW_AND_AERIAL_GLSL = /* glsl */ `
  uniform sampler2D uStaticShadowMap;
  uniform mat4 uStaticShadowMatrix;
  uniform vec2 uStaticShadowTexelSize;
  uniform float uHasStaticShadow;
  uniform vec3 uSunDirection;
  uniform vec3 uSunColor;
  uniform vec3 uShadowTint;
  uniform sampler2D uCloudShadowMap;
  uniform vec2 uCloudOffset;
  uniform float uHasCloudShadow;
  uniform vec3 uAerialColor;
  uniform vec3 uAerialSunColor;
  uniform float uAerialDensity;

  float sampleStaticShadow(vec3 worldPos, vec3 worldNormal) {
    if (uHasStaticShadow < 0.5) return 1.0;
    float ndl = max(0.0, dot(worldNormal, uSunDirection));
    vec3 biasedPos = worldPos + worldNormal * (0.24 + 0.36 * (1.0 - ndl));
    vec4 sc = uStaticShadowMatrix * vec4(biasedPos, 1.0);
    if (sc.w <= 0.0001) return 1.0;
    vec3 proj = sc.xyz / sc.w;
    if (proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998 || proj.z <= 0.0 || proj.z >= 1.0) {
      return 1.0;
    }

    float bias = 0.0014 + 0.0018 * (1.0 - ndl);
    float shadow = 0.0;
    vec2 ts = uStaticShadowTexelSize * 1.45;

    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        float depth = texture2D(uStaticShadowMap, proj.xy + vec2(float(x), float(y)) * ts).r;
        shadow += (proj.z - bias <= depth) ? 1.0 : 0.0;
      }
    }
    return shadow * 0.1111111;
  }

  float sampleCloudShadow(vec3 worldPos) {
    if (uHasCloudShadow < 0.5) return 1.0;
    vec2 uv = worldPos.xz * 0.0052 + uCloudOffset;
    float c = texture2D(uCloudShadowMap, uv).r;
    return mix(0.68, 1.0, c);
  }

  vec3 applyAerialPerspective(vec3 col, vec3 worldPos) {
    vec3 toFrag = worldPos - cameraPosition;
    float dist = length(toFrag);
    vec3 viewDir = toFrag / max(0.0001, dist);
    float heightFactor = exp(-max(0.0, worldPos.y + 4.0) * 0.014);
    float fogAmount = 1.0 - exp(-dist * uAerialDensity * (0.68 + 0.52 * heightFactor));
    fogAmount = clamp(fogAmount, 0.0, 0.88);
    float sunAlign = pow(max(0.0, dot(viewDir, uSunDirection)), 4.0);
    vec3 hazeColor = mix(uAerialColor, uAerialSunColor, sunAlign * 0.58);
    return mix(col, hazeColor, fogAmount);
  }
`;

// ============================================================================
// 1. PAINTERLY TERRAIN & FLOATING ISLAND SHADER + GEOMETRY
// ============================================================================

const TERRAIN_VERT = /* glsl */ `
  attribute float aAo;
  attribute float aIsFloating;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAo;
  varying float vIsFloating;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vAo = aAo;
    vIsFloating = aIsFloating;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const TERRAIN_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uBrushTex;
  uniform sampler2D uNoiseTex;

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAo;
  varying float vIsFloating;

  // Seamless world-space painterly brush sampling (blended XZ + cliff side projection)
  vec3 samplePainterlyBrush(vec3 wp, vec3 n) {
    vec3 an = abs(n);
    vec3 w = an / max(0.0001, an.x + an.y + an.z);
    vec4 warp = texture2D(uNoiseTex, wp.xz * 0.016);
    vec2 wOff = (warp.rg - 0.5) * 0.22;

    vec3 bY = texture2D(uBrushTex, wp.xz * 0.068 + wOff).rgb;
    vec3 bX = texture2D(uBrushTex, wp.zy * 0.075 + wOff).rgb;
    vec3 bZ = texture2D(uBrushTex, wp.xy * 0.075 - wOff).rgb;
    return bX * w.x + bY * w.y + bZ * w.z;
  }

  void main() {
    // Clip submerged terrain cleanly during upside-down planar ocean reflection pass
    if (cameraPosition.y < -0.05 && vWorldPos.y < -0.05) discard;

    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float upDot = clamp(N.y, -1.0, 1.0);

    // Multi-scale seamless noise & hand-painted gouache brushstroke pigment variation
    vec4 nBroad = texture2D(uNoiseTex, vWorldPos.xz * 0.012);
    vec4 nDetail = texture2D(uNoiseTex, vWorldPos.xz * 0.052 + vec2(0.17, 0.43));
    vec4 nStrata = texture2D(uNoiseTex, vec2(vWorldPos.x * 0.025 + vWorldPos.z * 0.025, vWorldPos.y * 0.14));
    vec3 brush = samplePainterlyBrush(vWorldPos, N);
    float brushShift = (dot(brush, vec3(0.3333)) - 0.53);

    // ---- Linear-Space Ghibli Gouache Biome Palette (rich saturation under AgX!) ----
    // Lush sunlit meadow grass (deep emerald -> sunlit Ghibli spring green -> golden crest)
    vec3 grassDeep = vec3(0.075, 0.31, 0.11);
    vec3 grassBright = vec3(0.24, 0.52, 0.13);
    vec3 grassWarm = vec3(0.48, 0.58, 0.16);
    vec3 meadowCol = mix(grassDeep, grassBright, smoothstep(0.24, 0.78, nBroad.r * 0.7 + nDetail.r * 0.3));
    float summitWarmth = smoothstep(13.5, 19.5, vWorldPos.y) * 0.42 + smoothstep(0.62, 0.9, nBroad.r) * 0.25;
    meadowCol = mix(meadowCol, grassWarm, clamp(summitWarmth, 0.0, 0.65));

    // Warm ochre / terracotta sandstone / cool lavender-slate stratified cliff rock
    float strataBand = smoothstep(0.22, 0.82, nStrata.g * 0.75 + sin(vWorldPos.y * 1.45 + nBroad.r * 4.0) * 0.15 + 0.18);
    vec3 rockWarm = vec3(0.42, 0.25, 0.15);
    vec3 rockTerracotta = vec3(0.35, 0.17, 0.11);
    vec3 rockSlate = vec3(0.16, 0.17, 0.25);
    vec3 cliffCol = mix(rockSlate, rockWarm, strataBand);
    cliffCol = mix(cliffCol, rockTerracotta, smoothstep(0.45, 0.85, nDetail.g) * 0.48);
    if (vIsFloating > 0.5 && upDot < 0.25) {
      // Rich warm sandstone & cool blue-violet rock crevices on floating undersides
      cliffCol = mix(cliffCol, vec3(0.26, 0.17, 0.24), 0.30);
    }

    // Warm sunlit sandy cove beaches
    vec3 sandDry = vec3(0.72, 0.56, 0.34);
    vec3 sandWet = vec3(0.28, 0.23, 0.17);
    vec3 seaBed = vec3(0.05, 0.14, 0.22);
    vec3 beachCol = mix(sandWet, sandDry, smoothstep(0.05, 1.25, vWorldPos.y));
    beachCol = mix(seaBed, beachCol, smoothstep(-2.4, 0.1, vWorldPos.y));

    // Blend rock vs meadow by slope + painterly noise edge break-up
    float slopeNoise = (nDetail.r - 0.5) * 0.14 + brushShift * 0.12;
    float grassMask = smoothstep(0.58, 0.80, upDot + slopeNoise);
    if (vIsFloating > 0.5) {
      grassMask = smoothstep(0.48, 0.74, upDot + slopeNoise);
    }
    vec3 albedo = mix(cliffCol, meadowCol, grassMask);

    // Apply sandy cove shoreline on main archipelago near WATER_LEVEL
    if (vIsFloating < 0.5) {
      float beachMask = (1.0 - smoothstep(1.0, 2.8, vWorldPos.y + (nDetail.r - 0.5) * 0.8));
      albedo = mix(albedo, beachCol, clamp(beachMask, 0.0, 1.0));
    }

    // Infuse hand-painted gouache brushstroke color & pigment impasto variation
    albedo *= mix(vec3(0.84), vec3(1.18), brush);
    albedo += vec3(0.045, 0.03, -0.025) * brushShift;

    // ---- Wrapped Ghibli Painterly Lighting ----
    float rawNdl = dot(N, uSunDirection);
    float wrapNdl = clamp((rawNdl + 0.28) / 1.28, 0.0, 1.0);
    // Soft painterly gouache light transition (avoid harsh muddy terminator)
    float sunRamp = smoothstep(0.04, 0.72, wrapNdl);

    float staticShadow = sampleStaticShadow(vWorldPos, N);
    float cloudShadow = sampleCloudShadow(vWorldPos);
    float directLight = sunRamp * staticShadow * cloudShadow;

    // Hemisphere + baked vertex AO + warm sunlit bounce + cool blue-violet shadows!
    float skyFill = clamp(upDot * 0.5 + 0.5, 0.0, 1.0);
    vec3 coolAmbient = mix(uShadowTint * 0.72, uShadowTint * 1.18, skyFill) * (0.58 + 0.42 * vAo);

    // Subtle upward turquoise ocean bounce lighting on floating island undersides
    if (vIsFloating > 0.5 && upDot < 0.15) {
      float underBounce = smoothstep(0.15, -0.85, upDot);
      coolAmbient += vec3(0.11, 0.22, 0.28) * underBounce * (0.55 + 0.45 * vAo);
    }

    vec3 litColor = albedo * (coolAmbient * 0.92 + uSunColor * directLight * 1.22);

    // Soft painterly golden-hour grazing rim highlight on hill crests
    float rim = pow(max(0.0, 1.0 - max(0.0, dot(N, V))), 3.2) * max(0.0, dot(V, -uSunDirection) * 0.5 + 0.5);
    litColor += uSunColor * rim * directLight * 0.20;

    // Cool blue-violet aerial perspective
    vec3 finalCol = applyAerialPerspective(litColor, vWorldPos);
    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

function buildMainTerrainGeometry() {
  const segs = 128;
  const span = WORLD_RADIUS * 2.08; // ~291 units across
  const geo = new THREE.PlaneGeometry(span, span, segs, segs);
  geo.rotateX(-Math.PI * 0.5);

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const count = pos.count;
  const ao = new Float32Array(count);
  const isFloating = new Float32Array(count); // all 0

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = getTerrainHeight(x, z);
    pos.setY(i, h);

    const n = getTerrainNormal(x, z);
    norm.setXYZ(i, n.x, n.y, n.z);

    // Baked multi-radius concavity ambient occlusion
    let sumNear = 0;
    let sumFar = 0;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      sumNear += getTerrainHeight(x + ca * 2.2, z + sa * 2.2);
      sumFar += getTerrainHeight(x + ca * 5.6, z + sa * 5.6);
    }
    const diffNear = h - sumNear * 0.125;
    const diffFar = h - sumFar * 0.125;
    const occ = 0.88 + diffNear * 0.16 + diffFar * 0.05;
    ao[i] = Math.max(0.45, Math.min(1.05, occ));
  }

  geo.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  geo.setAttribute('aIsFloating', new THREE.BufferAttribute(isFloating, 1));
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

function buildFloatingIslandGeometry(island) {
  const radialSegs = 44;
  const topRings = 14;
  const sideRings = 14;

  const positions = [];
  const normals = [];
  const aos = [];
  const isFloating = [];
  const indices = [];

  // Exact shared rim positions so top plateau and cliff underside meet with ZERO cracks!
  const rimX = new Float32Array(radialSegs);
  const rimY = new Float32Array(radialSegs);
  const rimZ = new Float32Array(radialSegs);

  for (let s = 0; s < radialSegs; s++) {
    const angle = (s / radialSegs) * Math.PI * 2;
    const wx = island.x + Math.cos(angle) * island.radius;
    const wz = island.z + Math.sin(angle) * island.radius;
    const wy = getIslandSurfaceHeight(wx, wz, island) ?? island.y;
    rimX[s] = wx - island.x;
    rimY[s] = wy - island.y;
    rimZ[s] = wz - island.z;
  }

  // ---- Part A: Top Plateau (strictly matching getIslandSurfaceHeight!) ----
  const centerY = (getIslandSurfaceHeight(island.x, island.z, island) ?? island.y) - island.y;
  positions.push(0, centerY, 0);
  normals.push(0, 1, 0);
  aos.push(1.0);
  isFloating.push(1.0);

  const sampleTopNormal = (lx, lz) => {
    const eps = 0.25;
    const wx = island.x + lx;
    const wz = island.z + lz;
    const hC = getIslandSurfaceHeight(wx, wz, island) ?? island.y;
    const hL = getIslandSurfaceHeight(wx - eps, wz, island) ?? hC;
    const hR = getIslandSurfaceHeight(wx + eps, wz, island) ?? hC;
    const hD = getIslandSurfaceHeight(wx, wz - eps, island) ?? hC;
    const hU = getIslandSurfaceHeight(wx, wz + eps, island) ?? hC;
    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hD - hU;
    const len = Math.hypot(nx, ny, nz) || 1;
    return [nx / len, ny / len, nz / len];
  };

  for (let r = 1; r <= topRings; r++) {
    const frac = r / topRings;
    for (let s = 0; s < radialSegs; s++) {
      let lx;
      let ly;
      let lz;
      if (r === topRings) {
        lx = rimX[s];
        ly = rimY[s];
        lz = rimZ[s];
      } else {
        const angle = (s / radialSegs) * Math.PI * 2;
        lx = Math.cos(angle) * island.radius * frac;
        lz = Math.sin(angle) * island.radius * frac;
        const wy = getIslandSurfaceHeight(island.x + lx, island.z + lz, island) ?? island.y;
        ly = wy - island.y;
      }
      positions.push(lx, ly, lz);
      const n = sampleTopNormal(lx, lz);
      normals.push(n[0], n[1], n[2]);
      aos.push(1.0 - frac * frac * 0.16);
      isFloating.push(1.0);
    }
  }

  // Top center fan
  for (let s = 0; s < radialSegs; s++) {
    const next = (s + 1) % radialSegs;
    indices.push(0, 1 + next, 1 + s);
  }
  // Top rings
  for (let r = 1; r < topRings; r++) {
    const ringA = 1 + (r - 1) * radialSegs;
    const ringB = 1 + r * radialSegs;
    for (let s = 0; s < radialSegs; s++) {
      const next = (s + 1) % radialSegs;
      const a0 = ringA + s;
      const a1 = ringA + next;
      const b0 = ringB + s;
      const b1 = ringB + next;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  // ---- Part B: Stratified Sculpted Cliff Underside (smoothly joined to exact rim!) ----
  const sideBaseVertex = positions.length / 3;
  const seed = island.x * 0.13 - island.z * 0.17;

  // Compute underside positions in a separate buffer first so smooth normals only average cliff faces
  const underPositions = [];
  const underAos = [];
  const underIndices = [];

  for (let r = 0; r <= sideRings; r++) {
    const t = r / sideRings; // 0 at rim, 1 at tapered bottom spire
    // Sculpted overhanging lip -> stepped rock strata -> tapered floating crag root
    const baseTaper = Math.pow(Math.max(0, 1 - t), 0.72);
    const strataStep = r === 0 ? 0 : Math.sin(t * Math.PI * 4.0) * 0.065 * (1 - t);
    const yDrop = -Math.pow(Math.max(0, t), 1.08) * island.thickness;

    for (let s = 0; s < radialSegs; s++) {
      const angle = (s / radialSegs) * Math.PI * 2;
      if (r === 0) {
        underPositions.push(rimX[s], rimY[s], rimZ[s]);
        underAos.push(0.84);
      } else {
        const cragWarp =
          1 +
          0.11 * Math.sin(angle * 3 + seed + t * 2.1) * Math.sin(t * Math.PI) +
          0.07 * Math.cos(angle * 5 - seed * 1.4 + t * 3.4) * Math.sin(t * Math.PI);
        const radScale = Math.max(0.04, (baseTaper + strataStep) * cragWarp);
        const lx = rimX[s] * radScale;
        const lz = rimZ[s] * radScale;
        const ly = rimY[s] * (1 - t) + yDrop + Math.sin(angle * 4 + seed) * 0.35 * t * (1 - t);
        underPositions.push(lx, ly, lz);
        // Darken recessed cliff strata & underside hollows for crisp gouache volume
        const strataCrevice = 0.56 + 0.34 * (1 - t * 0.55) + Math.sin(t * Math.PI * 4.0) * 0.12;
        underAos.push(Math.max(0.42, Math.min(0.95, strataCrevice)));
      }
    }
  }

  // Bottom apex closing cap
  const bottomApexIdx = underPositions.length / 3;
  underPositions.push(0, -island.thickness - 0.55, 0);
  underAos.push(0.46);

  for (let r = 0; r < sideRings; r++) {
    const ringA = r * radialSegs;
    const ringB = (r + 1) * radialSegs;
    for (let s = 0; s < radialSegs; s++) {
      const next = (s + 1) % radialSegs;
      const a0 = ringA + s;
      const a1 = ringA + next;
      const b0 = ringB + s;
      const b1 = ringB + next;
      // Winding facing outward
      underIndices.push(a0, a1, b1);
      underIndices.push(a0, b1, b0);
    }
  }
  const lastRing = sideRings * radialSegs;
  for (let s = 0; s < radialSegs; s++) {
    const next = (s + 1) % radialSegs;
    underIndices.push(lastRing + s, lastRing + next, bottomApexIdx);
  }

  // Compute smooth vertex normals on the cliff underside separately so rim has crisp bevel without faceting
  const underGeo = new THREE.BufferGeometry();
  underGeo.setAttribute('position', new THREE.Float32BufferAttribute(underPositions, 3));
  underGeo.setIndex(underIndices);
  underGeo.computeVertexNormals();
  const underNormAttr = underGeo.attributes.normal;

  for (let i = 0; i < underPositions.length / 3; i++) {
    positions.push(underPositions[i * 3], underPositions[i * 3 + 1], underPositions[i * 3 + 2]);
    normals.push(underNormAttr.getX(i), underNormAttr.getY(i), underNormAttr.getZ(i));
    aos.push(underAos[i]);
    isFloating.push(1.0);
  }
  for (let i = 0; i < underIndices.length; i++) {
    indices.push(sideBaseVertex + underIndices[i]);
  }
  underGeo.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aAo', new THREE.Float32BufferAttribute(aos, 1));
  geo.setAttribute('aIsFloating', new THREE.Float32BufferAttribute(isFloating, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

// ============================================================================
// 2. MULTI-SPECIES PAINTERLY FOLIAGE (3-TIER LOD + 2D SPATIAL HASH CULLING)
// ============================================================================

function mergeGeometriesSimple(geos) {
  let totalVerts = 0;
  let totalIdx = 0;
  for (let i = 0; i < geos.length; i++) {
    totalVerts += geos[i].attributes.position.count;
    totalIdx += geos[i].index ? geos[i].index.count : geos[i].attributes.position.count;
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const ao = new Float32Array(totalVerts);
  const idx = new Uint32Array(totalIdx);

  let vOffset = 0;
  let iOffset = 0;
  for (let g = 0; g < geos.length; g++) {
    const geo = geos[g];
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const u = geo.attributes.uv;
    const a = geo.attributes.aAo;
    const vc = p.count;

    for (let i = 0; i < vc; i++) {
      const vo3 = (vOffset + i) * 3;
      const vo2 = (vOffset + i) * 2;
      pos[vo3] = p.getX(i);
      pos[vo3 + 1] = p.getY(i);
      pos[vo3 + 2] = p.getZ(i);
      norm[vo3] = n ? n.getX(i) : 0;
      norm[vo3 + 1] = n ? n.getY(i) : 1;
      norm[vo3 + 2] = n ? n.getZ(i) : 0;
      uv[vo2] = u ? u.getX(i) : 0;
      uv[vo2 + 1] = u ? u.getY(i) : 0;
      ao[vOffset + i] = a ? a.getX(i) : 1.0;
    }

    if (geo.index) {
      const srcIdx = geo.index.array;
      for (let i = 0; i < srcIdx.length; i++) {
        idx[iOffset + i] = srcIdx[i] + vOffset;
      }
      iOffset += srcIdx.length;
    } else {
      for (let i = 0; i < vc; i++) {
        idx[iOffset + i] = vOffset + i;
      }
      iOffset += vc;
    }
    vOffset += vc;
    geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  merged.setIndex(new THREE.BufferAttribute(idx, 1));
  merged.computeBoundingSphere();
  return merged;
}

function buildCurvedBranchTube(points, radiusBottom, radiusTop, radialSegs = 8) {
  const curve = new THREE.CatmullRomCurve3(points);
  const tubularSegs = 8;
  const geo = new THREE.TubeGeometry(curve, tubularSegs, 1.0, radialSegs, false);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const ao = new Float32Array(pos.count);

  const center = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, uv.getX(i)));
    curve.getPointAt(t, center);
    v.fromBufferAttribute(pos, i).sub(center);
    // Flared organic root base tapering smoothly toward canopy fork
    const rootFlare = 1.0 + Math.pow(Math.max(0, 1.0 - t * 3.5), 2.0) * 0.45;
    const rad = (radiusBottom + (radiusTop - radiusBottom) * t) * rootFlare;
    v.multiplyScalar(rad).add(center);
    pos.setXYZ(i, v.x, v.y, v.z);
    ao[i] = 0.62 + 0.36 * Math.sin(t * Math.PI * 0.72);
  }
  geo.setAttribute('aAo', new THREE.BufferAttribute(ao, 1));
  geo.computeVertexNormals();
  return geo;
}

// Smooth curved storybook tree trunk + 3 forked upper boughs (ZERO cones, ZERO flatShading!)
function buildOrganicTrunkGeometry() {
  const parts = [];
  // Main gently curved trunk (height normalized to 1.0 so instance scale sets exact trunkHeight)
  parts.push(
    buildCurvedBranchTube(
      [
        new THREE.Vector3(0, -0.14, 0),
        new THREE.Vector3(0.05, 0.25, 0.03),
        new THREE.Vector3(-0.04, 0.62, -0.02),
        new THREE.Vector3(0.02, 0.96, 0.01)
      ],
      0.135,
      0.062,
      9
    )
  );
  // 3 graceful spreading upper boughs supporting the foliage canopy cloud
  const boughAngles = [0.4, 2.55, 4.65];
  for (let b = 0; b < 3; b++) {
    const a = boughAngles[b];
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    parts.push(
      buildCurvedBranchTube(
        [
          new THREE.Vector3(0, 0.64 + b * 0.04, 0),
          new THREE.Vector3(ca * 0.18, 0.84 + b * 0.03, sa * 0.18),
          new THREE.Vector3(ca * 0.36, 1.02 + b * 0.02, sa * 0.36)
        ],
        0.052,
        0.022,
        6
      )
    );
  }
  return mergeGeometriesSimple(parts);
}

// Gently domed/cupped foliage puff card (3x3 subdivided cushion so canopy never looks flat or paper-thin)
function buildCuppedFoliageCardGeometry() {
  const geo = new THREE.PlaneGeometry(1.0, 1.0, 2, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const r2 = x * x + y * y;
    pos.setZ(i, (0.28 - r2 * 0.56) * 0.38);
  }
  geo.computeVertexNormals();
  return geo;
}

const BARK_VERT = /* glsl */ `
  attribute float aAo;
  attribute vec3 aBarkColor;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAo;
  varying vec3 vBarkColor;

  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    vAo = aAo;
    vBarkColor = aBarkColor;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BARK_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uBrushTex;

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vAo;
  varying vec3 vBarkColor;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 brush = texture2D(uBrushTex, vec2(vWorldPos.x + vWorldPos.z, vWorldPos.y * 1.6) * 0.18).rgb;
    vec3 albedo = vBarkColor * mix(vec3(0.8), vec3(1.2), brush);

    float ndl = clamp((dot(N, uSunDirection) + 0.25) / 1.25, 0.0, 1.0);
    float shadow = sampleStaticShadow(vWorldPos, N) * sampleCloudShadow(vWorldPos);
    float lit = smoothstep(0.05, 0.78, ndl) * shadow;

    vec3 ambient = uShadowTint * (0.55 + 0.45 * vAo);
    vec3 col = albedo * (ambient + uSunColor * lit * 1.15);
    gl_FragColor = vec4(applyAerialPerspective(col, vWorldPos), 1.0);
  }
`;

const FOLIAGE_VERT = /* glsl */ `
  attribute vec2 aCellUv;
  attribute vec3 aCanopyNormal;
  attribute vec3 aTint;
  attribute vec2 aCanopyMeta; // x: heightFrac (0..1), y: phase

  uniform float uTime;

  varying vec2 vUv;
  varying vec2 vCellUv;
  varying vec3 vWorldPos;
  varying vec3 vCanopyNormal;
  varying vec3 vTint;
  varying float vHeightFrac;

  void main() {
    vUv = uv;
    vCellUv = aCellUv;
    vCanopyNormal = normalize(aCanopyNormal);
    vTint = aTint;
    vHeightFrac = aCanopyMeta.x;

    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);

    // Gentle multi-frequency wind rustle swaying outer painted leaf puffs
    float phase = aCanopyMeta.y;
    float gust = sin(uTime * 1.45 + wp.x * 0.19 + wp.z * 0.17 + phase)
               + 0.45 * cos(uTime * 2.65 + wp.y * 0.42 - phase * 1.3);
    float edgeWeight = (0.35 + 0.65 * vHeightFrac) * (0.4 + 0.6 * length(uv - 0.5));
    wp.x += gust * 0.11 * edgeWeight;
    wp.y += sin(uTime * 1.9 + phase + wp.z * 0.25) * 0.045 * edgeWeight;
    wp.z += cos(uTime * 1.3 + wp.x * 0.21 - phase) * 0.09 * edgeWeight;

    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FOLIAGE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFoliageAtlas;
  uniform float uSunBoost;

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec2 vUv;
  varying vec2 vCellUv;
  varying vec3 vWorldPos;
  varying vec3 vCanopyNormal;
  varying vec3 vTint;
  varying float vHeightFrac;

  void main() {
    // Clamp slightly inside cell to prevent any neighbor bleed at grazing mip angles
    vec2 cellLocal = clamp(vUv, vec2(0.012), vec2(0.988));
    vec2 atlasUv = vCellUv + cellLocal * vec2(0.25, 0.5);
    vec4 tex = texture2D(uFoliageAtlas, atlasUv);

    if (tex.a < 0.36) discard;

    vec3 N = normalize(vCanopyNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // Spherized canopy normal lighting creates lush fluffy Ghibli painted clouds
    float wrapNdl = clamp((dot(N, uSunDirection) + 0.38) / 1.38, 0.0, 1.0);
    float sunRamp = smoothstep(0.06, 0.80, wrapNdl);

    float staticShadow = sampleStaticShadow(vWorldPos + N * 0.45, N);
    float cloudShadow = sampleCloudShadow(vWorldPos);
    float direct = sunRamp * mix(0.45, 1.0, staticShadow) * cloudShadow;

    // Warm sunlit canopy crown vs cool blue-violet shadowed underside AO
    float canopyAo = mix(0.56, 1.08, vHeightFrac);
    vec3 baseCol = tex.rgb * vTint;
    vec3 shadowCol = baseCol * uShadowTint * 1.15 * canopyAo;
    vec3 sunLitCol = baseCol * uSunColor * (1.08 * uSunBoost) * (0.86 + 0.24 * vHeightFrac);

    vec3 col = mix(shadowCol, sunLitCol, clamp(direct * 0.85 + vHeightFrac * 0.16, 0.0, 1.0));

    // Subsurface sun-translucency backlighting glowing through sakura petals & emerald leaves
    float backLit = pow(max(0.0, dot(V, -uSunDirection)), 3.2);
    float rimGlow = pow(max(0.0, 1.0 - abs(dot(N, V))), 1.6);
    vec3 translucency = baseCol * uSunColor * (0.42 + 0.58 * vHeightFrac) * (backLit * 0.65 + rimGlow * 0.22) * cloudShadow;
    col += translucency;

    col = applyAerialPerspective(col, vWorldPos);
    gl_FragColor = vec4(col, tex.a);
  }
`;

const FOLIAGE_DEPTH_VERT = /* glsl */ `
  attribute vec2 aCellUv;
  varying vec2 vUv;
  varying vec2 vCellUv;
  void main() {
    vUv = uv;
    vCellUv = aCellUv;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

const FOLIAGE_DEPTH_FRAG = /* glsl */ `
  precision mediump float;
  #include <packing>
  uniform sampler2D uFoliageAtlas;
  varying vec2 vUv;
  varying vec2 vCellUv;
  void main() {
    vec2 cellLocal = clamp(vUv, vec2(0.015), vec2(0.985));
    float a = texture2D(uFoliageAtlas, vCellUv + cellLocal * vec2(0.25, 0.5)).a;
    if (a < 0.40) discard;
    gl_FragColor = packDepthToRGBA(gl_FragCoord.z);
  }
`;

// Build pre-computed 3-tier LOD canopy cards + 2D spatial hash grid for all trees
function buildFoliageSystem(bakedAssets, commonUniforms) {
  const trees = TREE_CANOPY_ZONES;
  const treeCount = trees.length;

  // ---- A. Curved Organic Trunks (1 InstancedMesh) ----
  const trunkGeo = buildOrganicTrunkGeometry();
  const trunkColors = new Float32Array(treeCount * 3);
  const trunkMat = new THREE.ShaderMaterial({
    vertexShader: BARK_VERT,
    fragmentShader: BARK_FRAG,
    uniforms: {
      ...commonUniforms,
      uBrushTex: { value: bakedAssets.brushTex }
    }
  });
  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  trunkMesh.frustumCulled = false;

  const dummyObj = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  for (let i = 0; i < treeCount; i++) {
    const t = trees[i];
    const r = createRng(Math.floor(t.seed * 997) + i * 31 + 17);
    dummyObj.position.set(t.x, t.groundY - 0.12, t.z);
    dummyObj.rotation.set((r() - 0.5) * 0.08, r() * Math.PI * 2, (r() - 0.5) * 0.08);
    const widthScale = t.scale * (t.species === 'pine' ? 1.15 : 1.0);
    dummyObj.scale.set(widthScale * 2.4, t.trunkHeight * 1.05, widthScale * 2.4);
    dummyObj.updateMatrix();
    trunkMesh.setMatrixAt(i, dummyObj.matrix);

    const baseBark = SPECIES_BARK_COLOR[t.species] || SPECIES_BARK_COLOR.meadow;
    tmpColor.copy(baseBark).offsetHSL((r() - 0.5) * 0.02, 0, (r() - 0.5) * 0.06);
    trunkColors[i * 3] = tmpColor.r;
    trunkColors[i * 3 + 1] = tmpColor.g;
    trunkColors[i * 3 + 2] = tmpColor.b;
  }
  trunkGeo.setAttribute('aBarkColor', new THREE.InstancedBufferAttribute(trunkColors, 3));
  trunkMesh.instanceMatrix.needsUpdate = true;

  // ---- B. Pre-Computed 3-Tier LOD Painterly Canopy Cards + 2D Spatial Hash ----
  const LOD0_CARDS = 14;
  const LOD1_CARDS = 6;
  const LOD2_CARDS = 2;
  const CARDS_PER_TREE_TOTAL = LOD0_CARDS + LOD1_CARDS + LOD2_CARDS; // 22 precomputed per tree
  const MAX_ACTIVE_CARDS = treeCount * LOD0_CARDS;

  const preMatrices = new Float32Array(treeCount * CARDS_PER_TREE_TOTAL * 16);
  const preCellUv = new Float32Array(treeCount * CARDS_PER_TREE_TOTAL * 2);
  const preNormal = new Float32Array(treeCount * CARDS_PER_TREE_TOTAL * 3);
  const preTint = new Float32Array(treeCount * CARDS_PER_TREE_TOTAL * 3);
  const preMeta = new Float32Array(treeCount * CARDS_PER_TREE_TOTAL * 2);

  const cardPos = new THREE.Vector3();
  const cardNorm = new THREE.Vector3();
  const cardQuat = new THREE.Quaternion();
  const cardScale = new THREE.Vector3();
  const cardMat4 = new THREE.Matrix4();
  const lookMat = new THREE.Matrix4();
  const upVec = new THREE.Vector3(0, 1, 0);
  const rollQuat = new THREE.Quaternion();
  const zAxis = new THREE.Vector3(0, 0, 1);

  function fillTierCards(treeIdx, tierOffset, cardCount, cardScaleMult, r) {
    const t = trees[treeIdx];
    const cellUv = SPECIES_ATLAS_UV[t.species] || SPECIES_ATLAS_UV.meadow;
    const isPine = t.species === 'pine';
    const isSakura = t.species === 'sakura';
    const crownRadius = t.radius;

    // Subtle per-tree artistic pigment hue shift
    const tintR = 0.94 + r() * 0.14;
    const tintG = 0.94 + r() * 0.13;
    const tintB = 0.93 + r() * 0.14;

    for (let c = 0; c < cardCount; c++) {
      const slot = treeIdx * CARDS_PER_TREE_TOTAL + tierOffset + c;
      const frac = cardCount > 1 ? c / (cardCount - 1) : 0.5;

      // Golden-angle Fibonacci distribution for uniform fluffy volumetric silhouette
      const goldenAngle = c * 2.39996323 + t.seed;
      let ox;
      let oy;
      let oz;

      if (cardCount === 2) {
        // LOD2 crossed silhouette cards centered on crown
        ox = 0;
        oy = 0.15;
        oz = 0;
      } else if (isPine) {
        // Spreading layered Japanese coastal pine bough clouds (3 horizontal tiers, NOT a cone!)
        const tier = c % 3;
        const tierY = tier === 0 ? -0.45 : tier === 1 ? 0.12 : 0.65;
        const tierSpread = tier === 0 ? 0.88 : tier === 1 ? 0.72 : 0.42;
        const rad = crownRadius * tierSpread * (0.48 + 0.52 * r());
        ox = Math.cos(goldenAngle) * rad;
        oz = Math.sin(goldenAngle) * rad;
        oy = tierY * crownRadius * 0.68 + (r() - 0.5) * 0.25;
      } else {
        // Billowing Ghibli cloud dome (wider & softer for Sakura, fuller for Meadow & Autumn)
        const horizStretch = isSakura ? 1.15 : 1.0;
        const vertStretch = isSakura ? 0.76 : 0.92;
        const elev = -0.35 + frac * 1.18; // bottom-to-top cloud layering
        const ringR = Math.sqrt(Math.max(0.06, 1.0 - elev * elev * 0.68));
        const rad = crownRadius * (0.36 + 0.52 * ringR) * horizStretch;
        ox = Math.cos(goldenAngle) * rad;
        oz = Math.sin(goldenAngle) * rad;
        oy = elev * crownRadius * 0.74 * vertStretch;
      }

      cardPos.set(t.x + ox, t.y + oy, t.z + oz);

      // Outward spherized normal pointing away from canopy center (for soft cloud-like shading)
      cardNorm.set(ox, oy + crownRadius * 0.42, oz);
      if (cardNorm.lengthSq() < 0.001) cardNorm.set(0, 1, 0);
      cardNorm.normalize();

      // Orient card tangent-outward with artistic tilt so it looks full from side AND from above!
      if (cardCount === 2) {
        cardQuat.setFromAxisAngle(upVec, c * Math.PI * 0.5 + t.seed);
      } else {
        // Mix outward facing with slight upward tilt on upper cards so aerial flight view is lush!
        const aimX = ox * 1.05;
        const aimY = oy * 0.95 + crownRadius * (frac > 0.65 ? 0.85 : 0.25);
        const aimZ = oz * 1.05;
        lookMat.lookAt(
          cardPos,
          cardScale.set(cardPos.x + aimX, cardPos.y + aimY, cardPos.z + aimZ),
          upVec
        );
        cardQuat.setFromRotationMatrix(lookMat);
        rollQuat.setFromAxisAngle(zAxis, (r() - 0.5) * Math.PI * 1.4);
        cardQuat.multiply(rollQuat);
      }

      const puffSize = crownRadius * cardScaleMult * (0.86 + r() * 0.34);
      cardScale.set(puffSize, puffSize * (isPine ? 0.78 : 0.96), puffSize);
      cardMat4.compose(cardPos, cardQuat, cardScale);
      cardMat4.toArray(preMatrices, slot * 16);

      preCellUv[slot * 2] = cellUv[0];
      preCellUv[slot * 2 + 1] = cellUv[1];

      preNormal[slot * 3] = cardNorm.x;
      preNormal[slot * 3 + 1] = cardNorm.y;
      preNormal[slot * 3 + 2] = cardNorm.z;

      const microShade = 0.93 + r() * 0.14;
      preTint[slot * 3] = tintR * microShade;
      preTint[slot * 3 + 1] = tintG * microShade;
      preTint[slot * 3 + 2] = tintB * microShade;

      const hFrac = Math.max(0, Math.min(1, (oy / Math.max(0.5, crownRadius) + 0.65) / 1.45));
      preMeta[slot * 2] = hFrac;
      preMeta[slot * 2 + 1] = t.seed + c * 0.73;
    }
  }

  for (let i = 0; i < treeCount; i++) {
    const r = createRng(Math.floor(trees[i].seed * 1301) + i * 73 + 9);
    fillTierCards(i, 0, LOD0_CARDS, 1.06, r);
    fillTierCards(i, LOD0_CARDS, LOD1_CARDS, 1.42, r);
    fillTierCards(i, LOD0_CARDS + LOD1_CARDS, LOD2_CARDS, 2.15, r);
  }

  // ---- C. 2D Spatial Hash Grid for Fast Zero-Alloc Tree Culling ----
  const GRID_MIN = -144;
  const CELL_SIZE = 24;
  const GRID_DIM = 12; // 12 * 24 = 288 covering [-144, 144]
  const TOTAL_CELLS = GRID_DIM * GRID_DIM;
  const buckets = Array.from({ length: TOTAL_CELLS }, () => []);

  for (let i = 0; i < treeCount; i++) {
    const t = trees[i];
    const cx = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((t.x - GRID_MIN) / CELL_SIZE)));
    const cz = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((t.z - GRID_MIN) / CELL_SIZE)));
    buckets[cz * GRID_DIM + cx].push(i);
  }

  const cellOffsets = new Int32Array(TOTAL_CELLS);
  const cellCounts = new Int32Array(TOTAL_CELLS);
  const cellTrees = new Int32Array(treeCount);
  let flatCursor = 0;
  for (let c = 0; c < TOTAL_CELLS; c++) {
    cellOffsets[c] = flatCursor;
    cellCounts[c] = buckets[c].length;
    for (let k = 0; k < buckets[c].length; k++) {
      cellTrees[flatCursor++] = buckets[c][k];
    }
  }

  // ---- D. Shared InstancedMesh with Pre-Allocated Dynamic Attribute Buffers ----
  const cardGeo = buildCuppedFoliageCardGeometry();
  const activeCellUv = new Float32Array(MAX_ACTIVE_CARDS * 2);
  const activeNormal = new Float32Array(MAX_ACTIVE_CARDS * 3);
  const activeTint = new Float32Array(MAX_ACTIVE_CARDS * 3);
  const activeMeta = new Float32Array(MAX_ACTIVE_CARDS * 2);

  const cellUvAttr = new THREE.InstancedBufferAttribute(activeCellUv, 2);
  const normalAttr = new THREE.InstancedBufferAttribute(activeNormal, 3);
  const tintAttr = new THREE.InstancedBufferAttribute(activeTint, 3);
  const metaAttr = new THREE.InstancedBufferAttribute(activeMeta, 2);
  cellUvAttr.setUsage(THREE.DynamicDrawUsage);
  normalAttr.setUsage(THREE.DynamicDrawUsage);
  tintAttr.setUsage(THREE.DynamicDrawUsage);
  metaAttr.setUsage(THREE.DynamicDrawUsage);

  cardGeo.setAttribute('aCellUv', cellUvAttr);
  cardGeo.setAttribute('aCanopyNormal', normalAttr);
  cardGeo.setAttribute('aTint', tintAttr);
  cardGeo.setAttribute('aCanopyMeta', metaAttr);

  const canopyMat = new THREE.ShaderMaterial({
    vertexShader: FOLIAGE_VERT,
    fragmentShader: FOLIAGE_FRAG,
    side: THREE.DoubleSide,
    transparent: false,
    alphaToCoverage: true,
    uniforms: {
      ...commonUniforms,
      uFoliageAtlas: { value: bakedAssets.foliageAtlas },
      uTime: { value: 0 },
      uSunBoost: { value: 1.2 }
    }
  });

  const depthMat = new THREE.ShaderMaterial({
    vertexShader: FOLIAGE_DEPTH_VERT,
    fragmentShader: FOLIAGE_DEPTH_FRAG,
    side: THREE.DoubleSide,
    depthWrite: true,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 1.5,
    uniforms: {
      uFoliageAtlas: { value: bakedAssets.foliageAtlas }
    }
  });

  const canopyMesh = new THREE.InstancedMesh(cardGeo, canopyMat, MAX_ACTIVE_CARDS);
  canopyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  canopyMesh.castShadow = true;
  canopyMesh.receiveShadow = true;
  canopyMesh.frustumCulled = false;
  canopyMesh.customDepthMaterial = depthMat;

  // Scratch objects for zero-allocation LOD updates
  const frustum = new THREE.Frustum();
  const projScreenMatrix = new THREE.Matrix4();
  const testSphere = new THREE.Sphere();
  const lastCamPos = new THREE.Vector3(9999, 9999, 9999);
  const lastCamQuat = new THREE.Quaternion();
  let forceRebuild = true;

  function copyCardToActive(srcSlot, dstIdx) {
    const dstMatArr = canopyMesh.instanceMatrix.array;
    const s16 = srcSlot * 16;
    const d16 = dstIdx * 16;
    for (let k = 0; k < 16; k++) dstMatArr[d16 + k] = preMatrices[s16 + k];

    const s2 = srcSlot * 2;
    const d2 = dstIdx * 2;
    activeCellUv[d2] = preCellUv[s2];
    activeCellUv[d2 + 1] = preCellUv[s2 + 1];
    activeMeta[d2] = preMeta[s2];
    activeMeta[d2 + 1] = preMeta[s2 + 1];

    const s3 = srcSlot * 3;
    const d3 = dstIdx * 3;
    activeNormal[d3] = preNormal[s3];
    activeNormal[d3 + 1] = preNormal[s3 + 1];
    activeNormal[d3 + 2] = preNormal[s3 + 2];
    activeTint[d3] = preTint[s3];
    activeTint[d3 + 1] = preTint[s3 + 1];
    activeTint[d3 + 2] = preTint[s3 + 2];
  }

  // Populate ALL 92 trees across the archipelago at LOD1 so static shadow bake sees every island!
  function populateAllForShadowBake() {
    let cursor = 0;
    for (let i = 0; i < treeCount; i++) {
      const base = i * CARDS_PER_TREE_TOTAL + LOD0_CARDS;
      for (let c = 0; c < LOD1_CARDS; c++) {
        copyCardToActive(base + c, cursor++);
      }
    }
    canopyMesh.count = cursor;
    canopyMesh.instanceMatrix.needsUpdate = true;
    cellUvAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    tintAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
    forceRebuild = true;
  }

  function updateLOD(camera) {
    if (!camera) return;
    const camPos = camera.position;
    const movedSq = camPos.distanceToSquared(lastCamPos);
    const rotDiff = 1.0 - Math.abs(camera.quaternion.dot(lastCamQuat));
    if (!forceRebuild && movedSq < 0.25 && rotDiff < 0.0008) {
      return;
    }
    forceRebuild = false;
    lastCamPos.copy(camPos);
    lastCamQuat.copy(camera.quaternion);

    projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreenMatrix);

    const viewRange = 170;
    const minCx = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((camPos.x - viewRange - GRID_MIN) / CELL_SIZE)));
    const maxCx = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((camPos.x + viewRange - GRID_MIN) / CELL_SIZE)));
    const minCz = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((camPos.z - viewRange - GRID_MIN) / CELL_SIZE)));
    const maxCz = Math.max(0, Math.min(GRID_DIM - 1, Math.floor((camPos.z + viewRange - GRID_MIN) / CELL_SIZE)));

    let cursor = 0;
    const lod0Sq = 46 * 46;
    const lod1Sq = 92 * 92;

    for (let cz = minCz; cz <= maxCz; cz++) {
      const row = cz * GRID_DIM;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const cellId = row + cx;
        const count = cellCounts[cellId];
        if (count === 0) continue;
        const offset = cellOffsets[cellId];

        for (let k = 0; k < count; k++) {
          const ti = cellTrees[offset + k];
          const t = trees[ti];

          // Frustum cull with generous margin so canopies never clip near screen edges
          testSphere.center.set(t.x, t.y, t.z);
          testSphere.radius = t.radius * 1.9 + 2.5;
          if (!frustum.intersectsSphere(testSphere)) continue;

          const dx = t.x - camPos.x;
          const dy = t.y - camPos.y;
          const dz = t.z - camPos.z;
          const distSq = dx * dx + dy * dy + dz * dz;

          let tierOff;
          let tierCards;
          if (distSq < lod0Sq) {
            tierOff = 0;
            tierCards = LOD0_CARDS;
          } else if (distSq < lod1Sq) {
            tierOff = LOD0_CARDS;
            tierCards = LOD1_CARDS;
          } else {
            tierOff = LOD0_CARDS + LOD1_CARDS;
            tierCards = LOD2_CARDS;
          }

          const base = ti * CARDS_PER_TREE_TOTAL + tierOff;
          for (let c = 0; c < tierCards && cursor < MAX_ACTIVE_CARDS; c++) {
            copyCardToActive(base + c, cursor++);
          }
        }
      }
    }

    canopyMesh.count = cursor;
    canopyMesh.instanceMatrix.needsUpdate = true;
    cellUvAttr.needsUpdate = true;
    normalAttr.needsUpdate = true;
    tintAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
  }

  // Initial population covers entire archipelago for startup static shadow bake!
  populateAllForShadowBake();

  return {
    trunkMesh,
    canopyMesh,
    canopyMat,
    trunkMat,
    depthMat,
    populateAllForShadowBake,
    updateLOD,
    dispose() {
      trunkGeo.dispose();
      trunkMat.dispose();
      cardGeo.dispose();
      canopyMat.dispose();
      depthMat.dispose();
    }
  };
}

// ============================================================================
// 3. SWAYING INSTANCED MEADOW GRASS TUFTS & HANGING FLOATING-ISLAND VINES
// ============================================================================

function buildCrossedQuadGeometry(width, height, anchorTop = false) {
  const planes = [];
  const angles = anchorTop ? [0, Math.PI * 0.5] : [0, Math.PI / 3, (Math.PI * 2) / 3];
  for (let i = 0; i < angles.length; i++) {
    const g = new THREE.PlaneGeometry(width, height, 1, 2);
    g.translate(0, anchorTop ? -height * 0.5 : height * 0.5, 0);
    g.rotateY(angles[i]);
    planes.push(g);
  }
  return mergeGeometriesSimple(planes);
}

const GRASS_VINE_VERT = /* glsl */ `
  attribute vec3 aTint;
  attribute float aPhase;

  uniform float uTime;
  uniform float uIsVine;

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vTint;

  void main() {
    vUv = uv;
    vTint = aTint;

    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    // Grass anchors at bottom (uv.y == 0); hanging vines anchor at top (uv.y == 1)
    float swayMask = uIsVine > 0.5 ? (1.0 - uv.y) : uv.y;
    swayMask *= swayMask;

    float wave = sin(uTime * 1.85 + wp.x * 0.28 + wp.z * 0.22 + aPhase)
               + 0.4 * sin(uTime * 3.1 + wp.x * 0.55 - aPhase);
    float amp = uIsVine > 0.5 ? 0.34 : 0.16;
    wp.x += wave * amp * swayMask;
    wp.z += cos(uTime * 1.5 + wp.z * 0.26 + aPhase) * amp * 0.72 * swayMask;

    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GRASS_VINE_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uFoliageAtlas;
  uniform vec2 uCellOffset;
  uniform float uIsVine;

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec3 vTint;

  void main() {
    vec2 localUv = clamp(vUv, vec2(0.015), vec2(0.985));
    vec4 tex = texture2D(uFoliageAtlas, uCellOffset + localUv * vec2(0.25, 0.5));
    if (tex.a < 0.38) discard;

    vec3 N = vec3(0.0, 1.0, 0.0);
    float shadow = sampleStaticShadow(vWorldPos + vec3(0.0, 0.3, 0.0), N) * sampleCloudShadow(vWorldPos);
    float tipLight = uIsVine > 0.5 ? (0.65 + 0.35 * (1.0 - vUv.y)) : (0.58 + 0.48 * vUv.y);

    vec3 albedo = tex.rgb * vTint;
    vec3 col = albedo * (uShadowTint * 0.75 * tipLight + uSunColor * shadow * (0.95 * tipLight));
    gl_FragColor = vec4(applyAerialPerspective(col, vWorldPos), tex.a);
  }
`;

function buildMeadowGrass(bakedAssets, commonUniforms) {
  const rng = createRng(55123);
  const placements = [];

  // Scatter swaying meadow grass tufts across Skycrest Isle, coastal islets, and floating islands
  const mainTargets = [
    { x: 0, z: 0, r: 26, count: 440 },
    { x: 0, z: -58, r: 17, count: 140 },
    { x: 57, z: 2, r: 16, count: 130 },
    { x: 2, z: 60, r: 16, count: 120 },
    { x: -58, z: -2, r: 17, count: 140 }
  ];

  for (let m = 0; m < mainTargets.length; m++) {
    const t = mainTargets[m];
    let placed = 0;
    let attempts = 0;
    while (placed < t.count && attempts < t.count * 5) {
      attempts++;
      const a = rng() * Math.PI * 2;
      const rad = Math.sqrt(rng()) * t.r;
      const x = t.x + Math.cos(a) * rad;
      const z = t.z + Math.sin(a) * rad;
      const y = getTerrainHeight(x, z);
      if (y < WATER_LEVEL + 2.1) continue;
      const n = getTerrainNormal(x, z);
      if (n.y < 0.72) continue;
      placements.push({ x, y: y - 0.06, z, scale: 0.72 + rng() * 0.55 });
      placed++;
    }
  }

  for (let f = 0; f < FLOATING_ISLANDS.length; f++) {
    const isl = FLOATING_ISLANDS[f];
    for (let k = 0; k < 44; k++) {
      const a = rng() * Math.PI * 2;
      const rad = Math.sqrt(rng()) * isl.radius * 0.88;
      const x = isl.x + Math.cos(a) * rad;
      const z = isl.z + Math.sin(a) * rad;
      const y = getIslandSurfaceHeight(x, z, isl);
      if (y === null) continue;
      placements.push({ x, y: y - 0.05, z, scale: 0.68 + rng() * 0.48 });
    }
  }

  const geo = buildCrossedQuadGeometry(1.15, 0.86, false);
  const count = placements.length;
  const tints = new Float32Array(count * 3);
  const phases = new Float32Array(count);

  const mat = new THREE.ShaderMaterial({
    vertexShader: GRASS_VINE_VERT,
    fragmentShader: GRASS_VINE_FRAG,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
    uniforms: {
      ...commonUniforms,
      uFoliageAtlas: { value: bakedAssets.foliageAtlas },
      uCellOffset: { value: new THREE.Vector2(0.0, 0.0) }, // Cell 4 (col 0, row 1 -> UV v in 0..0.5)
      uTime: { value: 0 },
      uIsVine: { value: 0.0 }
    }
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const p = placements[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(p.scale, p.scale * (0.85 + rng() * 0.35), p.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    const warm = 0.88 + rng() * 0.24;
    tints[i * 3] = warm;
    tints[i * 3 + 1] = 0.94 + rng() * 0.14;
    tints[i * 3 + 2] = 0.84 + rng() * 0.16;
    phases[i] = rng() * Math.PI * 2;
  }
  geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, mat, dispose() { geo.dispose(); mat.dispose(); } };
}

function buildHangingVines(bakedAssets, commonUniforms) {
  const rng = createRng(77412);
  const placements = [];

  for (let f = 0; f < FLOATING_ISLANDS.length; f++) {
    const isl = FLOATING_ISLANDS[f];
    const vineCount = 14;
    for (let k = 0; k < vineCount; k++) {
      const angle = (k / vineCount) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const rad = isl.radius * (0.94 + rng() * 0.04);
      const x = isl.x + Math.cos(angle) * rad;
      const z = isl.z + Math.sin(angle) * rad;
      const rimY = getIslandSurfaceHeight(x, z, isl) ?? isl.y;
      placements.push({
        x,
        y: rimY - 0.18,
        z,
        rotY: -angle + Math.PI * 0.5,
        width: 1.5 + rng() * 1.1,
        length: 3.2 + rng() * 3.8
      });
    }
  }

  const geo = buildCrossedQuadGeometry(1.0, 1.0, true);
  const count = placements.length;
  const tints = new Float32Array(count * 3);
  const phases = new Float32Array(count);

  const mat = new THREE.ShaderMaterial({
    vertexShader: GRASS_VINE_VERT,
    fragmentShader: GRASS_VINE_FRAG,
    side: THREE.DoubleSide,
    alphaToCoverage: true,
    uniforms: {
      ...commonUniforms,
      uFoliageAtlas: { value: bakedAssets.foliageAtlas },
      uCellOffset: { value: new THREE.Vector2(0.25, 0.0) }, // Cell 5 (col 1, row 1 -> UV u: 0.25..0.5, v: 0..0.5)
      uTime: { value: 0 },
      uIsVine: { value: 1.0 }
    }
  });

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.castShadow = false;
  mesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const p = placements[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.rotY, 0);
    dummy.scale.set(p.width, p.length, p.width);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);

    tints[i * 3] = 0.88 + rng() * 0.20;
    tints[i * 3 + 1] = 0.94 + rng() * 0.14;
    tints[i * 3 + 2] = 0.86 + rng() * 0.18;
    phases[i] = rng() * Math.PI * 2;
  }
  geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(tints, 3));
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
  mesh.instanceMatrix.needsUpdate = true;

  return { mesh, mat, dispose() { geo.dispose(); mat.dispose(); } };
}

// ============================================================================
// 4. SMOOTH PAINTERLY MOSSY BOULDERS & ORBITING FLOATING-ISLAND STONES
// ============================================================================

function buildSmoothBoulderGeometry() {
  // Smooth organic displaced sphere (ZERO flatShading!)
  const geo = new THREE.IcosahedronGeometry(1.0, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const warp =
      1.0 +
      0.16 * Math.sin(x * 2.7 + y * 1.9) * Math.cos(z * 2.3) +
      0.09 * Math.cos(y * 3.8 - z * 2.9);
    pos.setXYZ(i, x * warp, y * warp * 0.78, z * warp);
  }
  geo.computeVertexNormals();
  return geo;
}

const BOULDER_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BOULDER_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uBrushTex;

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 brush = texture2D(uBrushTex, (vWorldPos.xz + vWorldPos.xy * 0.5) * 0.14).rgb;

    vec3 rockCol = vec3(0.34, 0.25, 0.19);
    vec3 mossCol = vec3(0.15, 0.40, 0.13);
    float mossMask = smoothstep(0.42, 0.76, N.y + (brush.r - 0.5) * 0.25);
    vec3 albedo = mix(rockCol, mossCol, mossMask) * mix(vec3(0.82), vec3(1.18), brush);

    float ndl = clamp((dot(N, uSunDirection) + 0.28) / 1.28, 0.0, 1.0);
    float shadow = sampleStaticShadow(vWorldPos, N) * sampleCloudShadow(vWorldPos);
    float lit = smoothstep(0.06, 0.76, ndl) * shadow;

    vec3 col = albedo * (uShadowTint * 0.84 + uSunColor * lit * 1.18);
    gl_FragColor = vec4(applyAerialPerspective(col, vWorldPos), 1.0);
  }
`;

function buildBouldersAndOrbitingStones(bakedAssets, commonUniforms) {
  const rng = createRng(33019);
  const boulderGeo = buildSmoothBoulderGeometry();
  const boulderMat = new THREE.ShaderMaterial({
    vertexShader: BOULDER_VERT,
    fragmentShader: BOULDER_FRAG,
    uniforms: {
      ...commonUniforms,
      uBrushTex: { value: bakedAssets.brushTex }
    }
  });

  // Static mossy boulders around main islands & floating island rims
  const staticPlacements = [];
  const mainSeeds = [
    { x: 0, z: 0, r: 28, count: 24 },
    { x: 0, z: -58, r: 19, count: 9 },
    { x: 57, z: 2, r: 18, count: 8 },
    { x: 2, z: 60, r: 18, count: 8 },
    { x: -58, z: -2, r: 19, count: 9 }
  ];

  for (let m = 0; m < mainSeeds.length; m++) {
    const s = mainSeeds[m];
    for (let k = 0; k < s.count; k++) {
      const a = rng() * Math.PI * 2;
      const rad = (0.38 + rng() * 0.56) * s.r;
      const x = s.x + Math.cos(a) * rad;
      const z = s.z + Math.sin(a) * rad;
      if (Math.abs(x) < 4.5 && z > -7 && z < 9) continue;
      const y = getTerrainHeight(x, z);
      if (y < WATER_LEVEL - 0.3) continue;
      staticPlacements.push({
        x,
        y: y - 0.15,
        z,
        sx: 0.7 + rng() * 1.35,
        sy: 0.55 + rng() * 0.95,
        sz: 0.7 + rng() * 1.35,
        rx: rng() * 0.5,
        ry: rng() * Math.PI * 2,
        rz: rng() * 0.5
      });
    }
  }

  for (let f = 0; f < FLOATING_ISLANDS.length; f++) {
    const isl = FLOATING_ISLANDS[f];
    for (let k = 0; k < 4; k++) {
      const a = k * 1.57 + rng() * 0.8;
      const rad = isl.radius * (0.66 + rng() * 0.22);
      const x = isl.x + Math.cos(a) * rad;
      const z = isl.z + Math.sin(a) * rad;
      const y = getIslandSurfaceHeight(x, z, isl);
      if (y === null) continue;
      staticPlacements.push({
        x,
        y: y - 0.12,
        z,
        sx: 0.55 + rng() * 0.75,
        sy: 0.45 + rng() * 0.55,
        sz: 0.55 + rng() * 0.75,
        rx: rng() * 0.4,
        ry: rng() * Math.PI * 2,
        rz: rng() * 0.4
      });
    }
  }

  const staticMesh = new THREE.InstancedMesh(boulderGeo, boulderMat, staticPlacements.length);
  staticMesh.castShadow = true;
  staticMesh.receiveShadow = true;
  staticMesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < staticPlacements.length; i++) {
    const p = staticPlacements[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(p.rx, p.ry, p.rz);
    dummy.scale.set(p.sx, p.sy, p.sz);
    dummy.updateMatrix();
    staticMesh.setMatrixAt(i, dummy.matrix);
  }
  staticMesh.instanceMatrix.needsUpdate = true;

  // Gently orbiting mossy satellite stones around each floating island (zero per-frame alloc!)
  const orbitData = [];
  for (let f = 0; f < FLOATING_ISLANDS.length; f++) {
    const isl = FLOATING_ISLANDS[f];
    for (let k = 0; k < 5; k++) {
      orbitData.push({
        cx: isl.x,
        cy: isl.y - 1.6 - rng() * (isl.thickness * 0.65),
        cz: isl.z,
        orbitR: isl.radius + 1.8 + rng() * 3.8,
        angle0: (k / 5) * Math.PI * 2 + rng() * 0.6,
        speed: (0.12 + rng() * 0.16) * (k % 2 === 0 ? 1 : -1),
        bobAmp: 0.35 + rng() * 0.45,
        bobFreq: 0.8 + rng() * 0.7,
        phase: rng() * Math.PI * 2,
        sx: 0.42 + rng() * 0.62,
        sy: 0.36 + rng() * 0.55,
        sz: 0.42 + rng() * 0.62
      });
    }
  }

  const orbitMesh = new THREE.InstancedMesh(boulderGeo, boulderMat, orbitData.length);
  orbitMesh.castShadow = false;
  orbitMesh.frustumCulled = false;

  const orbitPos = new THREE.Vector3();
  const orbitQuat = new THREE.Quaternion();
  const orbitEuler = new THREE.Euler();
  const orbitScale = new THREE.Vector3();
  const orbitMat4 = new THREE.Matrix4();

  function updateOrbitingStones(elapsed) {
    for (let i = 0; i < orbitData.length; i++) {
      const o = orbitData[i];
      const a = o.angle0 + elapsed * o.speed;
      orbitPos.set(
        o.cx + Math.cos(a) * o.orbitR,
        o.cy + Math.sin(elapsed * o.bobFreq + o.phase) * o.bobAmp,
        o.cz + Math.sin(a) * o.orbitR
      );
      orbitEuler.set(elapsed * 0.22 + o.phase, a * 1.4, elapsed * 0.16);
      orbitQuat.setFromEuler(orbitEuler);
      orbitScale.set(o.sx, o.sy, o.sz);
      orbitMat4.compose(orbitPos, orbitQuat, orbitScale);
      orbitMesh.setMatrixAt(i, orbitMat4);
    }
    orbitMesh.instanceMatrix.needsUpdate = true;
  }

  updateOrbitingStones(0);

  return {
    staticMesh,
    orbitMesh,
    updateOrbitingStones,
    dispose() {
      boulderGeo.dispose();
      boulderMat.dispose();
    }
  };
}

// ============================================================================
// 5. FLOATING ISLAND WATERFALL RIBBONS & ANIMATED MIST PUFFS
// ============================================================================

const WATERFALL_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATERFALL_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uNoiseTex;
  uniform float uTime;
  uniform vec3 uWaterfallTint;
  uniform vec3 uSunColor;
  uniform vec3 uAerialColor;
  uniform vec3 uAerialSunColor;
  uniform vec3 uSunDirection;
  uniform float uAerialDensity;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    // vUv.y == 1 at top cliff lip, 0 at bottom dissolving mist
    vec2 uvA = vec2(vUv.x * 2.2, vUv.y * 1.8 + uTime * 1.15);
    vec2 uvB = vec2(vUv.x * 3.8 + 0.31, vUv.y * 2.8 + uTime * 1.75);
    vec4 nA = texture2D(uNoiseTex, uvA);
    vec4 nB = texture2D(uNoiseTex, uvB);

    float streaks = smoothstep(0.28, 0.84, nA.g * 0.62 + nB.r * 0.38);
    float edgeFade = smoothstep(0.0, 0.22, vUv.x) * smoothstep(1.0, 0.78, vUv.x);
    float topFoam = smoothstep(0.76, 1.0, vUv.y);
    float botFade = smoothstep(0.0, 0.36, vUv.y);

    vec3 waterCore = mix(vec3(0.26, 0.76, 0.88), uWaterfallTint, streaks * 0.72 + topFoam * 0.55);
    waterCore += uSunColor * pow(streaks, 2.5) * 0.38;

    float alpha = (0.48 + 0.44 * streaks + 0.22 * topFoam) * edgeFade * botFade;
    if (alpha < 0.02) discard;

    // Gentle aerial blend
    float dist = length(vWorldPos - cameraPosition);
    float fogT = clamp(1.0 - exp(-dist * uAerialDensity * 0.75), 0.0, 0.78);
    waterCore = mix(waterCore, uAerialColor, fogT);

    gl_FragColor = vec4(waterCore, clamp(alpha, 0.0, 0.88));
  }
`;

const MIST_PUFF_VERT = /* glsl */ `
  attribute float aAlpha;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vUv = uv;
    vAlpha = aAlpha;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const MIST_PUFF_FRAG = /* glsl */ `
  precision mediump float;
  uniform sampler2D uFoliageAtlas;
  uniform vec3 uMistTint;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    // Cell 7 (col 3, row 1 -> UV u: 0.75..1.0, v: 0.0..0.5)
    vec2 atlasUv = vec2(0.75, 0.0) + clamp(vUv, vec2(0.02), vec2(0.98)) * vec2(0.25, 0.5);
    vec4 tex = texture2D(uFoliageAtlas, atlasUv);
    float a = tex.a * vAlpha;
    if (a < 0.015) discard;
    gl_FragColor = vec4(tex.rgb * uMistTint, a);
  }
`;

function buildFloatingWaterfalls(bakedAssets, commonUniforms) {
  const waterfallGroup = new THREE.Group();
  const wfGeos = [];

  const wfMat = new THREE.ShaderMaterial({
    vertexShader: WATERFALL_VERT,
    fragmentShader: WATERFALL_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uNoiseTex: { value: bakedAssets.noiseTex },
      uTime: { value: 0 },
      uWaterfallTint: { value: PRESET_STYLES.golden.waterfallTint.clone() },
      uSunColor: commonUniforms.uSunColor,
      uAerialColor: commonUniforms.uAerialColor,
      uAerialSunColor: commonUniforms.uAerialSunColor,
      uSunDirection: commonUniforms.uSunDirection,
      uAerialDensity: commonUniforms.uAerialDensity
    }
  });

  const mistOrigins = [];

  for (let i = 0; i < FLOATING_ISLANDS.length; i++) {
    const isl = FLOATING_ISLANDS[i];
    // Cascade off the scenic inward cliff edge facing Skycrest Isle!
    const inwardAngle = Math.atan2(-isl.z, -isl.x) + (i % 2 === 0 ? 0.28 : -0.28);
    const dirX = Math.cos(inwardAngle);
    const dirZ = Math.sin(inwardAngle);
    const lipX = isl.x + dirX * (isl.radius * 0.96);
    const lipZ = isl.z + dirZ * (isl.radius * 0.96);
    const lipY = (getIslandSurfaceHeight(lipX, lipZ, isl) ?? isl.y) + 0.08;

    const dropHeight = Math.min(18.0, Math.max(12.5, lipY - 2.0));
    const width = 2.6;
    const plane = new THREE.PlaneGeometry(width, dropHeight, 6, 18);
    const pos = plane.attributes.position;

    // Curve top lip outward in a parabolic waterfall arc (strictly clamped [0,1] to avoid IEEE-754 negative zero NaN!)
    for (let v = 0; v < pos.count; v++) {
      const py = pos.getY(v); // [-drop/2, +drop/2]
      const t = Math.max(0, Math.min(1, 1.0 - (py + dropHeight * 0.5) / dropHeight)); // 0 at lip, 1 at bottom
      const forwardArc = Math.pow(t, 0.55) * 3.1;
      const spreadX = pos.getX(v) * (0.82 + t * 0.48);
      pos.setXYZ(v, spreadX, -t * dropHeight, forwardArc);
    }
    plane.computeVertexNormals();
    wfGeos.push(plane);

    const mesh = new THREE.Mesh(plane, wfMat);
    mesh.position.set(lipX, lipY, lipZ);
    mesh.rotation.y = Math.atan2(dirX, dirZ);
    waterfallGroup.add(mesh);

    // Record lip & bottom mist emitters
    mistOrigins.push({
      lipX,
      lipY,
      lipZ,
      dirX,
      dirZ,
      dropHeight
    });
  }

  // Animated instanced mist puffs at waterfall lips & cascade bottoms (zero per-frame alloc!)
  const PUFFS_PER_FALL = 10;
  const totalPuffs = mistOrigins.length * PUFFS_PER_FALL;
  const puffGeo = new THREE.PlaneGeometry(1, 1);
  const puffAlphas = new Float32Array(totalPuffs);
  const puffAlphaAttr = new THREE.InstancedBufferAttribute(puffAlphas, 1);
  puffAlphaAttr.setUsage(THREE.DynamicDrawUsage);
  puffGeo.setAttribute('aAlpha', puffAlphaAttr);

  const mistMat = new THREE.ShaderMaterial({
    vertexShader: MIST_PUFF_VERT,
    fragmentShader: MIST_PUFF_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uFoliageAtlas: { value: bakedAssets.foliageAtlas },
      uMistTint: { value: new THREE.Color('#fff7ee') }
    }
  });

  const mistMesh = new THREE.InstancedMesh(puffGeo, mistMat, totalPuffs);
  mistMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mistMesh.frustumCulled = false;

  const pPos = new THREE.Vector3();
  const pScale = new THREE.Vector3();
  const pQuat = new THREE.Quaternion();
  const pMat4 = new THREE.Matrix4();
  const rng = createRng(82104);
  const puffSeeds = Array.from({ length: totalPuffs }, () => ({
    phase: rng(),
    jitterX: (rng() - 0.5) * 2.2,
    jitterZ: (rng() - 0.5) * 2.2,
    isTop: rng() < 0.35
  }));

  function updateMist(elapsed, camera) {
    if (camera) {
      pQuat.copy(camera.quaternion);
    } else {
      pQuat.identity();
    }

    for (let f = 0; f < mistOrigins.length; f++) {
      const orig = mistOrigins[f];
      for (let k = 0; k < PUFFS_PER_FALL; k++) {
        const idx = f * PUFFS_PER_FALL + k;
        const seed = puffSeeds[idx];
        const cycle = (elapsed * 0.36 + seed.phase) % 1.0;

        if (seed.isTop) {
          pPos.set(
            orig.lipX + orig.dirX * (0.6 + cycle * 1.4) + seed.jitterX * 0.45,
            orig.lipY - 0.4 + cycle * 1.1,
            orig.lipZ + orig.dirZ * (0.6 + cycle * 1.4) + seed.jitterZ * 0.45
          );
          const sz = 1.6 + cycle * 2.4;
          pScale.set(sz, sz, sz);
        } else {
          pPos.set(
            orig.lipX + orig.dirX * (2.6 + cycle * 2.2) + seed.jitterX,
            orig.lipY - orig.dropHeight + 1.8 + cycle * 2.6,
            orig.lipZ + orig.dirZ * (2.6 + cycle * 2.2) + seed.jitterZ
          );
          const sz = 2.6 + cycle * 3.8;
          pScale.set(sz, sz, sz);
        }

        pMat4.compose(pPos, pQuat, pScale);
        mistMesh.setMatrixAt(idx, pMat4);
        puffAlphas[idx] = Math.sin(cycle * Math.PI) * 0.52;
      }
    }
    mistMesh.instanceMatrix.needsUpdate = true;
    puffAlphaAttr.needsUpdate = true;
  }

  updateMist(0, null);

  return {
    waterfallGroup,
    mistMesh,
    wfMat,
    mistMat,
    updateMist,
    dispose() {
      for (let i = 0; i < wfGeos.length; i++) wfGeos[i].dispose();
      wfMat.dispose();
      puffGeo.dispose();
      mistMat.dispose();
    }
  };
}

// ============================================================================
// 6. GHIBLI WATERCOLOR OCEAN (WORLEY FOAM, PLANAR/SKY REFL, WAKE RING-BUFFER)
// ============================================================================

function buildOceanGeometry() {
  const angularSegs = 76;
  const innerRings = 36; // dense [0..146] over archipelago for crisp shoreline depth & foam
  const outerRings = 10; // stretching smoothly [146..520] to distant horizon
  const totalRings = innerRings + outerRings;

  const positions = [];
  const depths = [];
  const indices = [];

  // Center vertex
  positions.push(0, WATER_LEVEL, 0);
  depths.push(Math.max(0, WATER_LEVEL - getTerrainHeight(0, 0)));

  for (let r = 1; r <= totalRings; r++) {
    let radius;
    if (r <= innerRings) {
      radius = (r / innerRings) * 146.0;
    } else {
      const ot = (r - innerRings) / outerRings;
      radius = 146.0 + Math.pow(ot, 1.75) * 380.0;
    }

    for (let s = 0; s < angularSegs; s++) {
      const a = (s / angularSegs) * Math.PI * 2;
      const x = Math.cos(a) * radius;
      const z = Math.sin(a) * radius;
      positions.push(x, WATER_LEVEL, z);
      const h = r <= innerRings ? getTerrainHeight(x, z) : -9.0;
      depths.push(Math.max(0, WATER_LEVEL - h));
    }
  }

  for (let s = 0; s < angularSegs; s++) {
    const next = (s + 1) % angularSegs;
    indices.push(0, 1 + next, 1 + s);
  }
  for (let r = 1; r < totalRings; r++) {
    const ringA = 1 + (r - 1) * angularSegs;
    const ringB = 1 + r * angularSegs;
    for (let s = 0; s < angularSegs; s++) {
      const next = (s + 1) % angularSegs;
      const a0 = ringA + s;
      const a1 = ringA + next;
      const b0 = ringB + s;
      const b1 = ringB + next;
      indices.push(a0, a1, b1);
      indices.push(a0, b1, b0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aWaterDepth', new THREE.Float32BufferAttribute(depths, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const OCEAN_VERT = /* glsl */ `
  attribute float aWaterDepth;

  uniform float uTime;

  varying vec3 vWorldPos;
  varying float vWaterDepth;
  varying vec4 vClipPos;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float shoreCalm = smoothstep(0.0, 2.8, aWaterDepth);
    float farCalm = 1.0 - smoothstep(140.0, 360.0, length(wp.xz));
    float swell = (sin(wp.x * 0.14 + uTime * 1.15) * cos(wp.z * 0.12 - uTime * 0.85) * 0.16
                + sin((wp.x - wp.z) * 0.24 + uTime * 1.55) * 0.08) * shoreCalm * farCalm;
    wp.y += swell;

    vWorldPos = wp.xyz;
    vWaterDepth = aWaterDepth;
    vec4 clip = projectionMatrix * viewMatrix * wp;
    vClipPos = clip;
    gl_Position = clip;
  }
`;

const OCEAN_FRAG = /* glsl */ `
  precision highp float;

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;

  uniform sampler2D uNoiseTex;
  uniform sampler2D uBrushTex;
  uniform sampler2D uSkyTexA;
  uniform sampler2D uSkyTexB;
  uniform float uSkyMix;
  uniform float uCloudDrift;
  uniform sampler2D uPlanarReflTex;
  uniform float uPlanarReflActive;
  uniform float uTime;
  uniform vec3 uOceanShallow;
  uniform vec3 uOceanMid;
  uniform vec3 uOceanDeep;
  uniform vec3 uOceanSpec;
  uniform vec4 uWakePoints[${MAX_WAKE_POINTS}];

  ${COMMON_SHADOW_AND_AERIAL_GLSL}

  varying vec3 vWorldPos;
  varying float vWaterDepth;
  varying vec4 vClipPos;

  vec3 sampleSkyReflection(vec3 dir) {
    vec3 d = normalize(vec3(dir.x, max(0.02, dir.y), dir.z));
    float az = atan(d.x, -d.z) + uCloudDrift;
    float el = asin(clamp(d.y, -1.0, 1.0));
    vec2 uv = vec2(az / TWO_PI + 0.5, el / PI + 0.5);
    vec3 sA = texture2D(uSkyTexA, uv).rgb;
    vec3 sB = texture2D(uSkyTexB, uv).rgb;
    return mix(sA, sB, uSkyMix);
  }

  void main() {
    vec3 toCam = cameraPosition - vWorldPos;
    float viewDist = length(toCam);
    vec3 V = toCam / max(0.0001, viewDist);

    // Dual-layer animated painterly wind waves
    vec2 uv1 = vWorldPos.xz * 0.028 + vec2(uTime * 0.024, -uTime * 0.017);
    vec2 uv2 = vWorldPos.xz * 0.062 + vec2(-uTime * 0.032, uTime * 0.026);
    vec4 n1 = texture2D(uNoiseTex, uv1);
    vec4 n2 = texture2D(uNoiseTex, uv2);
    vec3 brush = texture2D(uBrushTex, vWorldPos.xz * 0.048 + vec2(uTime * 0.012, uTime * 0.008)).rgb;

    float distFade = 1.0 - smoothstep(130.0, 380.0, viewDist);
    vec2 waveGrad = ((n1.rg - 0.5) * 0.65 + (n2.rg - 0.5) * 0.45 + (brush.rg - 0.5) * 0.25) * distFade;

    // ---- Real-time Water Skim Wake Ring-Buffer ----
    float wakeFoam = 0.0;
    vec2 wakeRipple = vec2(0.0);
    for (int i = 0; i < ${MAX_WAKE_POINTS}; i++) {
      vec4 wp = uWakePoints[i];
      if (wp.w > 0.01) {
        vec2 dVec = vWorldPos.xz - wp.xy;
        float dLen = length(dVec);
        float age = wp.z;
        float ringRadius = 0.75 + age * 4.4;
        float ringWidth = 0.65 + age * 0.55;
        float ringDist = abs(dLen - ringRadius);
        float lifeFade = clamp(1.0 - age / ${WAKE_LIFETIME.toFixed(1)}, 0.0, 1.0);
        lifeFade *= lifeFade;
        float ring = exp(-(ringDist * ringDist) / max(0.08, ringWidth * ringWidth * 0.42));
        float innerMist = exp(-(dLen * dLen) / (1.8 + age * 4.5)) * 0.55;
        float contrib = (ring + innerMist) * lifeFade * wp.w;
        wakeFoam += contrib;
        if (dLen > 0.01) {
          wakeRipple += (dVec / dLen) * ring * lifeFade * wp.w * 0.28;
        }
      }
    }

    vec3 N = normalize(vec3(waveGrad.x * 0.42 + wakeRipple.x, 1.0, waveGrad.y * 0.42 + wakeRipple.y));

    // ---- Depth-based Ghibli Watercolor Gradient ----
    float shallowT = smoothstep(0.0, 3.2, vWaterDepth);
    float deepT = smoothstep(2.4, 9.5, vWaterDepth);
    vec3 waterBody = mix(uOceanShallow, uOceanMid, shallowT);
    waterBody = mix(waterBody, uOceanDeep, deepT);

    // Painterly gouache caustic brushstroke modulation in turquoise shallows
    float caustic = smoothstep(0.32, 0.76, (1.0 - n2.b) * 0.6 + n1.g * 0.4) * (1.0 - shallowT * 0.65);
    waterBody += vec3(0.14, 0.26, 0.22) * caustic * distFade;
    waterBody *= mix(vec3(0.90), vec3(1.12), brush);

    // Cloud & archipelago static shadows across the ocean surface
    float shadow = sampleStaticShadow(vWorldPos, vec3(0.0, 1.0, 0.0)) * sampleCloudShadow(vWorldPos);
    waterBody *= mix(uShadowTint * 0.82 + vec3(0.28), vec3(1.06), shadow);

    // ---- Sky & Optional Half-Res Planar Reflection ----
    vec3 R = reflect(-V, N);
    vec3 skyRefl = sampleSkyReflection(R);
    vec3 reflCol = skyRefl;

    if (uPlanarReflActive > 0.5 && vClipPos.w > 0.001) {
      vec2 screenUv = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
      // renderer.js mirrors both forward & up across y=0 -> horizontal flip (1 - x), same y
      vec2 reflUv = vec2(1.0 - screenUv.x, screenUv.y) + vec2(N.x, N.z) * 0.042;
      reflUv = clamp(reflUv, vec2(0.004), vec2(0.996));
      vec3 planar = texture2D(uPlanarReflTex, reflUv).rgb;
      float edgeSoft = smoothstep(0.0, 0.08, screenUv.x) * smoothstep(1.0, 0.92, screenUv.x)
                     * smoothstep(0.0, 0.12, screenUv.y) * smoothstep(1.0, 0.88, screenUv.y);
      reflCol = mix(skyRefl, planar, clamp(edgeSoft * 0.78, 0.0, 0.78));
    }

    float fresnel = 0.08 + 0.84 * pow(max(0.0, 1.0 - max(0.0, dot(N, V))), 4.0);
    vec3 col = mix(waterBody, reflCol, clamp(fresnel * 0.82, 0.06, 0.84));

    // ---- Sparkling Painterly Sun Glitter Path ----
    vec3 H = normalize(uSunDirection + V);
    float ndh = max(0.0, dot(N, H));
    float specBroad = pow(ndh, 48.0) * 0.42;
    float specCrisp = pow(ndh, 280.0) * 1.45;
    float sparkleMask = smoothstep(0.46, 0.78, n2.r * 0.6 + n1.g * 0.4);
    col += uOceanSpec * (specBroad + specCrisp * (0.45 + 0.85 * sparkleMask)) * shadow;

    // ---- Animated Worley Shoreline White Foam ----
    float shoreBand = 1.0 - smoothstep(0.0, 2.35, vWaterDepth);
    float wavePulse = sin(vWaterDepth * 3.8 - uTime * 2.6 + n1.r * 3.5) * 0.5 + 0.5;
    float worleyCells = smoothstep(0.32, 0.74, n2.b * 0.65 + n1.b * 0.35);
    float shoreFoam = shoreBand * smoothstep(0.28, 0.72, worleyCells * 0.65 + wavePulse * 0.45 + shoreBand * 0.45);
    float edgeLip = 1.0 - smoothstep(0.0, 0.35, vWaterDepth);
    float totalFoam = clamp(shoreFoam * 0.88 + edgeLip * 0.85 + wakeFoam * (0.72 + 0.35 * worleyCells), 0.0, 1.0);

    vec3 foamColor = mix(vec3(0.84, 0.92, 0.98), vec3(1.0, 0.98, 0.92), clamp(shadow * 0.75 + 0.25, 0.0, 1.0));
    foamColor *= mix(uShadowTint * 0.8 + vec3(0.45), uSunColor * 0.35 + vec3(0.75), shadow);
    col = mix(col, foamColor, totalFoam * 0.90);

    // Seamless cool blue-violet aerial horizon blend
    col = applyAerialPerspective(col, vWorldPos);
    float horizonBlend = smoothstep(260.0, 500.0, viewDist);
    vec3 horizonSky = sampleSkyReflection(normalize(vec3(-V.x, 0.02, -V.z)));
    col = mix(col, horizonSky, horizonBlend * 0.92);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ============================================================================
// 7. 1-DRAW-CALL SKY DOME & INFINITE HORIZON SILHOUETTE RING
// ============================================================================

const SKY_DOME_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    vec4 wp = vec4(position + cameraPosition, 1.0);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_DOME_FRAG = /* glsl */ `
  precision highp float;

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;

  uniform sampler2D uSkyTexA;
  uniform sampler2D uSkyTexB;
  uniform float uSkyMix;
  uniform float uCloudDrift;
  uniform vec3 uSunDirection;
  uniform vec3 uSunDiscColor;
  uniform vec3 uSunHaloColor;
  uniform float uSunDiscRadius;

  varying vec3 vDir;

  void main() {
    vec3 d = normalize(vDir);

    // Exact equirectangular UV matching bake.js (-Z north at u = 0.5)
    float az = atan(d.x, -d.z) + uCloudDrift;
    float el = asin(clamp(d.y, -1.0, 1.0));
    vec2 skyUv = vec2(az / TWO_PI + 0.5, el / PI + 0.5);

    vec3 skyA = texture2D(uSkyTexA, skyUv).rgb;
    vec3 skyB = texture2D(uSkyTexB, skyUv).rgb;
    vec3 col = mix(skyA, skyB, uSkyMix);

    // Radiant live HDR sun/moon corona disc aligned strictly with uSunDirection
    float sunCos = dot(d, normalize(uSunDirection));
    float angDist = acos(clamp(sunCos, -1.0, 1.0));
    float disc = 1.0 - smoothstep(uSunDiscRadius * 0.72, uSunDiscRadius * 1.15, angDist);
    float innerCorona = exp(-angDist * 20.0) * 0.58;
    float outerHalo = exp(-angDist * 7.5) * 0.14;
    float aboveHorizon = smoothstep(-0.04, 0.06, d.y);

    col += (uSunDiscColor * disc * 2.2 + uSunHaloColor * (innerCorona + outerHalo)) * aboveHorizon;

    gl_FragColor = vec4(max(vec3(0.0), col), 1.0);
  }
`;

const HORIZON_RING_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldDir;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(wp.xyz - vec3(0.0, -4.0, 0.0));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const HORIZON_RING_FRAG = /* glsl */ `
  precision mediump float;

  uniform vec3 uHorizonBase;
  uniform vec3 uHorizonRim;
  uniform vec3 uSunDirection;
  uniform vec3 uAerialColor;

  varying vec2 vUv;
  varying vec3 vWorldDir;

  void main() {
    vec3 d = normalize(vWorldDir);
    float sunAlign = pow(max(0.0, dot(d, uSunDirection)), 3.0);
    vec3 mountainCol = mix(uHorizonBase, uHorizonRim, sunAlign * 0.65 + vUv.y * 0.25);
    // Soft atmospheric fade from base water line into upper ridge mist
    mountainCol = mix(uAerialColor, mountainCol, smoothstep(0.0, 0.55, vUv.y));
    float alpha = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.72, vUv.y) * 0.62;
    gl_FragColor = vec4(mountainCol, alpha);
  }
`;

function buildHorizonRingGeometry() {
  const segs = 120;
  const geo = new THREE.CylinderGeometry(430, 445, 36, segs, 1, true);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 0) {
      const a = Math.atan2(pos.getZ(i), pos.getX(i));
      // Sculpt gentle distant oceanic mountain silhouettes around the infinite horizon
      const ridge =
        8.5 * Math.sin(a * 5.0 + 0.6) +
        5.5 * Math.cos(a * 9.0 - 1.3) +
        3.2 * Math.sin(a * 17.0 + 2.1);
      pos.setY(i, Math.max(4.0, 14.0 + ridge));
    } else {
      pos.setY(i, -6.0);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// MAIN WORLD FACTORY
// ============================================================================

export function createWorld(scene, bakedAssets, shadowUniforms) {
  const worldGroup = new THREE.Group();
  worldGroup.name = 'skycrest-world';
  scene.add(worldGroup);

  // Fallback safe uniforms if called standalone without renderer.js shadowUniforms
  const shared = shadowUniforms || {
    uStaticShadowMap: { value: null },
    uStaticShadowMatrix: { value: new THREE.Matrix4() },
    uStaticShadowTexelSize: { value: new THREE.Vector2(1 / 2048, 1 / 2048) },
    uSunDirection: { value: PRESET_STYLES.golden.sunDir.clone() },
    uSunColor: { value: PRESET_STYLES.golden.sunColor.clone() },
    uShadowTint: { value: PRESET_STYLES.golden.shadowTint.clone() },
    uCloudShadowMap: { value: bakedAssets?.cloudShadowTex || null },
    uCloudOffset: { value: new THREE.Vector2() },
    uAerialColor: { value: PRESET_STYLES.golden.aerialColor.clone() },
    uAerialDensity: { value: PRESET_STYLES.golden.aerialDensity }
  };

  if (bakedAssets?.cloudShadowTex && !shared.uCloudShadowMap.value) {
    shared.uCloudShadowMap.value = bakedAssets.cloudShadowTex;
  }

  // Live uniform refs shared across every painterly world shader (zero per-frame allocs!)
  const commonUniforms = {
    uStaticShadowMap: shared.uStaticShadowMap,
    uStaticShadowMatrix: shared.uStaticShadowMatrix,
    uStaticShadowTexelSize: shared.uStaticShadowTexelSize,
    uHasStaticShadow: { value: shared.uStaticShadowMap.value ? 1.0 : 0.0 },
    uSunDirection: shared.uSunDirection,
    uSunColor: shared.uSunColor,
    uShadowTint: shared.uShadowTint,
    uCloudShadowMap: shared.uCloudShadowMap,
    uCloudOffset: shared.uCloudOffset,
    uHasCloudShadow: { value: shared.uCloudShadowMap.value ? 1.0 : 0.0 },
    uAerialColor: shared.uAerialColor,
    uAerialSunColor: { value: PRESET_STYLES.golden.aerialSunColor.clone() },
    uAerialDensity: shared.uAerialDensity
  };

  // ---- Warm/Cool Ghibli Scene Fill Lights (for hero, crystals & boost rings) ----
  const hemiLight = new THREE.HemisphereLight(
    PRESET_STYLES.golden.hemiSky.getHex(),
    PRESET_STYLES.golden.hemiGround.getHex(),
    PRESET_STYLES.golden.hemiIntensity
  );
  worldGroup.add(hemiLight);

  const rimFillLight = new THREE.DirectionalLight(
    PRESET_STYLES.golden.fillColor.getHex(),
    PRESET_STYLES.golden.fillIntensity
  );
  rimFillLight.position.set(-45, 28, 55);
  rimFillLight.castShadow = false;
  worldGroup.add(rimFillLight);

  // Subtle scene fog for standard materials (hero & collectibles); custom shaders compute full aerial scatter
  scene.fog = new THREE.FogExp2(PRESET_STYLES.golden.aerialColor.getHex(), 0.0009);

  // ---- 1. Main Archipelago Terrain & 4 Seamless Floating Islands ----
  const terrainMat = new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERT,
    fragmentShader: TERRAIN_FRAG,
    uniforms: {
      ...commonUniforms,
      uBrushTex: { value: bakedAssets.brushTex },
      uNoiseTex: { value: bakedAssets.noiseTex }
    }
  });

  const mainTerrainGeo = buildMainTerrainGeometry();
  const mainTerrainMesh = new THREE.Mesh(mainTerrainGeo, terrainMat);
  mainTerrainMesh.castShadow = true;
  mainTerrainMesh.receiveShadow = true;
  worldGroup.add(mainTerrainMesh);

  const floatingGeos = [];
  for (let i = 0; i < FLOATING_ISLANDS.length; i++) {
    const isl = FLOATING_ISLANDS[i];
    const fGeo = buildFloatingIslandGeometry(isl);
    floatingGeos.push(fGeo);
    const fMesh = new THREE.Mesh(fGeo, terrainMat);
    fMesh.position.set(isl.x, isl.y, isl.z);
    fMesh.castShadow = true;
    fMesh.receiveShadow = true;
    worldGroup.add(fMesh);
  }

  // ---- 2. Multi-Species Painterly Foliage (3-Tier LOD + 2D Spatial Hash) ----
  const foliage = buildFoliageSystem(bakedAssets, commonUniforms);
  worldGroup.add(foliage.trunkMesh);
  worldGroup.add(foliage.canopyMesh);

  // ---- 3. Swaying Meadow Grass Tufts & Hanging Vines ----
  const grass = buildMeadowGrass(bakedAssets, commonUniforms);
  worldGroup.add(grass.mesh);

  const vines = buildHangingVines(bakedAssets, commonUniforms);
  worldGroup.add(vines.mesh);

  // ---- 4. Smooth Painterly Mossy Boulders & Orbiting Stones ----
  const boulders = buildBouldersAndOrbitingStones(bakedAssets, commonUniforms);
  worldGroup.add(boulders.staticMesh);
  worldGroup.add(boulders.orbitMesh);

  // ---- 5. Floating Island Waterfalls & Billowing Mist Puffs ----
  const waterfalls = buildFloatingWaterfalls(bakedAssets, commonUniforms);
  worldGroup.add(waterfalls.waterfallGroup);
  worldGroup.add(waterfalls.mistMesh);

  // ---- 6. Ghibli Watercolor Ocean with Wake Ring-Buffer & Reflections ----
  const wakeBuffer = Array.from({ length: MAX_WAKE_POINTS }, () => new THREE.Vector4(0, 0, WAKE_LIFETIME, 0));
  let wakeCursor = 0;
  let lastWakeX = 1e6;
  let lastWakeZ = 1e6;
  let lastWakeElapsed = -10;

  const oceanGeo = buildOceanGeometry();
  const oceanMat = new THREE.ShaderMaterial({
    vertexShader: OCEAN_VERT,
    fragmentShader: OCEAN_FRAG,
    transparent: false,
    depthWrite: true,
    uniforms: {
      ...commonUniforms,
      uNoiseTex: { value: bakedAssets.noiseTex },
      uBrushTex: { value: bakedAssets.brushTex },
      uSkyTexA: { value: bakedAssets.skyPanoramas.golden },
      uSkyTexB: { value: bakedAssets.skyPanoramas.golden },
      uSkyMix: { value: 1.0 },
      uCloudDrift: { value: 0.0 },
      uPlanarReflTex: { value: bakedAssets.skyPanoramas.golden },
      uPlanarReflActive: { value: 0.0 },
      uTime: { value: 0.0 },
      uOceanShallow: { value: PRESET_STYLES.golden.oceanShallow.clone() },
      uOceanMid: { value: PRESET_STYLES.golden.oceanMid.clone() },
      uOceanDeep: { value: PRESET_STYLES.golden.oceanDeep.clone() },
      uOceanSpec: { value: PRESET_STYLES.golden.oceanSpec.clone() },
      uWakePoints: { value: wakeBuffer }
    }
  });

  const waterMesh = new THREE.Mesh(oceanGeo, oceanMat);
  waterMesh.name = 'skycrest-ocean';
  waterMesh.castShadow = false;
  waterMesh.receiveShadow = false;
  waterMesh.frustumCulled = false;
  worldGroup.add(waterMesh);

  // Capture live perspective camera automatically if caller omits 3rd arg in update()
  let cachedMainCamera = null;
  waterMesh.onBeforeRender = (_renderer, _scene, cam) => {
    if (cam && cam.isPerspectiveCamera) {
      cachedMainCamera = cam;
    }
  };

  // ---- 7. 1-Draw-Call Sky Dome & Infinite Horizon Silhouette Ring ----
  const skyGeo = new THREE.SphereGeometry(640, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    vertexShader: SKY_DOME_VERT,
    fragmentShader: SKY_DOME_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSkyTexA: { value: bakedAssets.skyPanoramas.golden },
      uSkyTexB: { value: bakedAssets.skyPanoramas.golden },
      uSkyMix: { value: 1.0 },
      uCloudDrift: { value: 0.0 },
      uSunDirection: shared.uSunDirection,
      uSunDiscColor: { value: PRESET_STYLES.golden.sunDiscColor.clone() },
      uSunHaloColor: { value: PRESET_STYLES.golden.sunHaloColor.clone() },
      uSunDiscRadius: { value: PRESET_STYLES.golden.sunDiscRadius }
    }
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'skycrest-skydome';
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -20;
  worldGroup.add(skyMesh);

  const horizonGeo = buildHorizonRingGeometry();
  const horizonMat = new THREE.ShaderMaterial({
    vertexShader: HORIZON_RING_VERT,
    fragmentShader: HORIZON_RING_FRAG,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHorizonBase: { value: PRESET_STYLES.golden.horizonBase.clone() },
      uHorizonRim: { value: PRESET_STYLES.golden.horizonRim.clone() },
      uSunDirection: shared.uSunDirection,
      uAerialColor: shared.uAerialColor
    }
  });
  const horizonMesh = new THREE.Mesh(horizonGeo, horizonMat);
  horizonMesh.name = 'skycrest-horizon';
  horizonMesh.frustumCulled = false;
  horizonMesh.renderOrder = -10;
  worldGroup.add(horizonMesh);

  // ---- 8. Sky Preset State Machine & Smooth Crossfade ----
  let currentPresetIdx = 0; // Default: 'golden' (Golden Hour)
  let fromPresetId = 'golden';
  let toPresetId = 'golden';
  let blendProgress = 1.0;
  const BLEND_DURATION = 0.72;
  let lastElapsed = 0;

  // Pre-allocated scratch style state for zero-alloc preset interpolation
  const fromStyle = {
    sunColor: PRESET_STYLES.golden.sunColor.clone(),
    shadowTint: PRESET_STYLES.golden.shadowTint.clone(),
    aerialColor: PRESET_STYLES.golden.aerialColor.clone(),
    aerialSunColor: PRESET_STYLES.golden.aerialSunColor.clone(),
    aerialDensity: PRESET_STYLES.golden.aerialDensity,
    hemiSky: PRESET_STYLES.golden.hemiSky.clone(),
    hemiGround: PRESET_STYLES.golden.hemiGround.clone(),
    hemiIntensity: PRESET_STYLES.golden.hemiIntensity,
    fillColor: PRESET_STYLES.golden.fillColor.clone(),
    fillIntensity: PRESET_STYLES.golden.fillIntensity,
    oceanShallow: PRESET_STYLES.golden.oceanShallow.clone(),
    oceanMid: PRESET_STYLES.golden.oceanMid.clone(),
    oceanDeep: PRESET_STYLES.golden.oceanDeep.clone(),
    oceanSpec: PRESET_STYLES.golden.oceanSpec.clone(),
    horizonBase: PRESET_STYLES.golden.horizonBase.clone(),
    horizonRim: PRESET_STYLES.golden.horizonRim.clone(),
    sunDiscColor: PRESET_STYLES.golden.sunDiscColor.clone(),
    sunHaloColor: PRESET_STYLES.golden.sunHaloColor.clone(),
    sunDiscRadius: PRESET_STYLES.golden.sunDiscRadius,
    foliageSunBoost: PRESET_STYLES.golden.foliageSunBoost,
    waterfallTint: PRESET_STYLES.golden.waterfallTint.clone()
  };

  function snapshotCurrentStyleIntoFrom() {
    fromStyle.sunColor.copy(shared.uSunColor.value);
    fromStyle.shadowTint.copy(shared.uShadowTint.value);
    fromStyle.aerialColor.copy(shared.uAerialColor.value);
    fromStyle.aerialSunColor.copy(commonUniforms.uAerialSunColor.value);
    fromStyle.aerialDensity = shared.uAerialDensity.value;
    fromStyle.hemiSky.copy(hemiLight.color);
    fromStyle.hemiGround.copy(hemiLight.groundColor);
    fromStyle.hemiIntensity = hemiLight.intensity;
    fromStyle.fillColor.copy(rimFillLight.color);
    fromStyle.fillIntensity = rimFillLight.intensity;
    fromStyle.oceanShallow.copy(oceanMat.uniforms.uOceanShallow.value);
    fromStyle.oceanMid.copy(oceanMat.uniforms.uOceanMid.value);
    fromStyle.oceanDeep.copy(oceanMat.uniforms.uOceanDeep.value);
    fromStyle.oceanSpec.copy(oceanMat.uniforms.uOceanSpec.value);
    fromStyle.horizonBase.copy(horizonMat.uniforms.uHorizonBase.value);
    fromStyle.horizonRim.copy(horizonMat.uniforms.uHorizonRim.value);
    fromStyle.sunDiscColor.copy(skyMat.uniforms.uSunDiscColor.value);
    fromStyle.sunHaloColor.copy(skyMat.uniforms.uSunHaloColor.value);
    fromStyle.sunDiscRadius = skyMat.uniforms.uSunDiscRadius.value;
    fromStyle.foliageSunBoost = foliage.canopyMat.uniforms.uSunBoost.value;
    fromStyle.waterfallTint.copy(waterfalls.wfMat.uniforms.uWaterfallTint.value);
  }

  function applyInterpolatedStyle(t) {
    const smoothT = t * t * (3.0 - 2.0 * t);
    const target = PRESET_STYLES[toPresetId];

    skyMat.uniforms.uSkyMix.value = smoothT;
    oceanMat.uniforms.uSkyMix.value = smoothT;

    shared.uSunColor.value.lerpColors(fromStyle.sunColor, target.sunColor, smoothT);
    shared.uShadowTint.value.lerpColors(fromStyle.shadowTint, target.shadowTint, smoothT);
    shared.uAerialColor.value.lerpColors(fromStyle.aerialColor, target.aerialColor, smoothT);
    commonUniforms.uAerialSunColor.value.lerpColors(fromStyle.aerialSunColor, target.aerialSunColor, smoothT);
    shared.uAerialDensity.value = fromStyle.aerialDensity + (target.aerialDensity - fromStyle.aerialDensity) * smoothT;

    hemiLight.color.lerpColors(fromStyle.hemiSky, target.hemiSky, smoothT);
    hemiLight.groundColor.lerpColors(fromStyle.hemiGround, target.hemiGround, smoothT);
    hemiLight.intensity = fromStyle.hemiIntensity + (target.hemiIntensity - fromStyle.hemiIntensity) * smoothT;
    rimFillLight.color.lerpColors(fromStyle.fillColor, target.fillColor, smoothT);
    rimFillLight.intensity = fromStyle.fillIntensity + (target.fillIntensity - fromStyle.fillIntensity) * smoothT;

    if (scene.fog) {
      scene.fog.color.copy(shared.uAerialColor.value);
    }

    oceanMat.uniforms.uOceanShallow.value.lerpColors(fromStyle.oceanShallow, target.oceanShallow, smoothT);
    oceanMat.uniforms.uOceanMid.value.lerpColors(fromStyle.oceanMid, target.oceanMid, smoothT);
    oceanMat.uniforms.uOceanDeep.value.lerpColors(fromStyle.oceanDeep, target.oceanDeep, smoothT);
    oceanMat.uniforms.uOceanSpec.value.lerpColors(fromStyle.oceanSpec, target.oceanSpec, smoothT);

    horizonMat.uniforms.uHorizonBase.value.lerpColors(fromStyle.horizonBase, target.horizonBase, smoothT);
    horizonMat.uniforms.uHorizonRim.value.lerpColors(fromStyle.horizonRim, target.horizonRim, smoothT);

    skyMat.uniforms.uSunDiscColor.value.lerpColors(fromStyle.sunDiscColor, target.sunDiscColor, smoothT);
    skyMat.uniforms.uSunHaloColor.value.lerpColors(fromStyle.sunHaloColor, target.sunHaloColor, smoothT);
    skyMat.uniforms.uSunDiscRadius.value =
      fromStyle.sunDiscRadius + (target.sunDiscRadius - fromStyle.sunDiscRadius) * smoothT;

    foliage.canopyMat.uniforms.uSunBoost.value =
      fromStyle.foliageSunBoost + (target.foliageSunBoost - fromStyle.foliageSunBoost) * smoothT;

    waterfalls.wfMat.uniforms.uWaterfallTint.value.lerpColors(fromStyle.waterfallTint, target.waterfallTint, smoothT);
    waterfalls.mistMat.uniforms.uMistTint.value.lerpColors(
      shared.uSunColor.value,
      target.waterfallTint,
      0.55
    );
  }

  function resolvePresetIndex(nameOrIndex) {
    if (typeof nameOrIndex === 'number' && Number.isFinite(nameOrIndex)) {
      return ((nameOrIndex | 0) % SKY_PRESETS.length + SKY_PRESETS.length) % SKY_PRESETS.length;
    }
    if (typeof nameOrIndex === 'string') {
      const low = nameOrIndex.toLowerCase();
      const idx = SKY_PRESETS.findIndex((p) => p.id === low);
      if (idx >= 0) return idx;
      // Graceful aliases
      if (low === 'sunset') return 0;
      if (low === 'daylight') return 1;
      if (low === 'starlight') return 2;
    }
    return 0;
  }

  function setSkyPreset(nameOrIndex) {
    const nextIdx = resolvePresetIndex(nameOrIndex);
    const nextPreset = SKY_PRESETS[nextIdx];
    const sunChanged = nextIdx !== currentPresetIdx;

    if (sunChanged) {
      snapshotCurrentStyleIntoFrom();
      fromPresetId = toPresetId;
      toPresetId = nextPreset.id;
      currentPresetIdx = nextIdx;
      blendProgress = 0.0;

      const fromTex = bakedAssets.skyPanoramas[fromPresetId] || bakedAssets.skyPanoramas.golden;
      const toTex = bakedAssets.skyPanoramas[toPresetId] || bakedAssets.skyPanoramas.golden;
      skyMat.uniforms.uSkyTexA.value = fromTex;
      skyMat.uniforms.uSkyTexB.value = toTex;
      oceanMat.uniforms.uSkyTexA.value = fromTex;
      oceanMat.uniforms.uSkyTexB.value = toTex;

      // Immediately lock sun direction so caller's bakeStaticShadow() bakes the new angle cleanly!
      shared.uSunDirection.value.copy(PRESET_STYLES[toPresetId].sunDir);
      // Populate all archipelago trees at LOD1 so the immediate static shadow bake captures every island!
      foliage.populateAllForShadowBake();
      applyInterpolatedStyle(0.0);
    }

    return {
      id: nextPreset.id,
      label: nextPreset.label,
      index: nextIdx,
      sunChanged
    };
  }

  function cycleSkyPreset() {
    return setSkyPreset((currentPresetIdx + 1) % SKY_PRESETS.length);
  }

  function getSkyPreset() {
    return SKY_PRESETS[currentPresetIdx].id;
  }

  function getSkyPresetInfo() {
    const p = SKY_PRESETS[currentPresetIdx];
    return { id: p.id, label: p.label, index: currentPresetIdx };
  }

  function getSunDirection() {
    return shared.uSunDirection.value;
  }

  function setPlanarReflectionTexture(texOrResult, active) {
    let tex = null;
    let isActive = false;
    if (texOrResult && texOrResult.isTexture) {
      tex = texOrResult;
      isActive = active !== undefined ? Boolean(active) : true;
    } else if (texOrResult && texOrResult.texture && texOrResult.texture.isTexture) {
      tex = texOrResult.texture;
      isActive = Boolean(texOrResult.active) && (active !== undefined ? Boolean(active) : true);
    }
    oceanMat.uniforms.uPlanarReflTex.value = tex || bakedAssets.skyPanoramas.golden;
    oceanMat.uniforms.uPlanarReflActive.value = tex && isActive ? 1.0 : 0.0;
  }

  function pushWaterWake(x, z, strength = 0.8) {
    const dx = x - lastWakeX;
    const dz = z - lastWakeZ;
    if (dx * dx + dz * dz < 1.6 && lastElapsed - lastWakeElapsed < 0.085) {
      return;
    }
    lastWakeX = x;
    lastWakeZ = z;
    lastWakeElapsed = lastElapsed;

    const slot = wakeBuffer[wakeCursor];
    slot.set(x, z, 0.0, Math.max(0.15, Math.min(1.0, strength)));
    wakeCursor = (wakeCursor + 1) % MAX_WAKE_POINTS;
  }

  // Apply initial Golden Hour look immediately
  shared.uSunDirection.value.copy(PRESET_STYLES.golden.sunDir);
  applyInterpolatedStyle(1.0);

  // ---- Zero-Allocation Per-Frame Update ----
  function update(dt, elapsed, camera) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 0;
    const safeElapsed = Number.isFinite(elapsed) ? elapsed : lastElapsed + safeDt;
    lastElapsed = safeElapsed;

    // Reflect whether renderer has bound static shadow & cloud shadow maps
    commonUniforms.uHasStaticShadow.value = shared.uStaticShadowMap.value ? 1.0 : 0.0;
    commonUniforms.uHasCloudShadow.value = shared.uCloudShadowMap.value ? 1.0 : 0.0;

    // Smoothly advance sky preset transition
    if (blendProgress < 1.0) {
      blendProgress = Math.min(1.0, blendProgress + safeDt / BLEND_DURATION);
      applyInterpolatedStyle(blendProgress);
    }

    // Gentle drifting cloud shadows & slow sky breathing rotation
    shared.uCloudOffset.value.set(safeElapsed * 0.0085, safeElapsed * 0.0042);
    const cloudDrift = safeElapsed * 0.0022;
    skyMat.uniforms.uCloudDrift.value = cloudDrift;
    oceanMat.uniforms.uCloudDrift.value = cloudDrift;

    // Update animated shader clocks
    foliage.canopyMat.uniforms.uTime.value = safeElapsed;
    grass.mat.uniforms.uTime.value = safeElapsed;
    vines.mat.uniforms.uTime.value = safeElapsed;
    waterfalls.wfMat.uniforms.uTime.value = safeElapsed;
    oceanMat.uniforms.uTime.value = safeElapsed;

    // Advance water skim wake ring-buffer in place (zero allocations!)
    for (let i = 0; i < MAX_WAKE_POINTS; i++) {
      const slot = wakeBuffer[i];
      if (slot.w > 0.0) {
        slot.z += safeDt;
        if (slot.z >= WAKE_LIFETIME) {
          slot.z = WAKE_LIFETIME;
          slot.w = 0.0;
        }
      }
    }

    const activeCam = camera || cachedMainCamera;
    if (activeCam) {
      foliage.updateLOD(activeCam);
    }

    boulders.updateOrbitingStones(safeElapsed);
    waterfalls.updateMist(safeElapsed, activeCam);
  }

  function dispose() {
    scene.remove(worldGroup);
    mainTerrainGeo.dispose();
    for (let i = 0; i < floatingGeos.length; i++) floatingGeos[i].dispose();
    terrainMat.dispose();
    foliage.dispose();
    grass.dispose();
    vines.dispose();
    boulders.dispose();
    waterfalls.dispose();
    oceanGeo.dispose();
    oceanMat.dispose();
    skyGeo.dispose();
    skyMat.dispose();
    horizonGeo.dispose();
    horizonMat.dispose();
  }

  return {
    setSkyPreset,
    cycleSkyPreset,
    getSkyPreset,
    getSkyPresetInfo,
    getSunDirection,
    setPlanarReflectionTexture,
    pushWaterWake,
    update,
    skyPresets: SKY_PRESETS,
    waterMesh,
    dispose
  };
}
