// Pure deterministic terrain, floating island, crystal, ring, and tree canopy math
// for Skycrest Archipelago. Zero Three.js or DOM dependencies so this module runs
// directly in both browser ES modules and Node.js unit tests.

export const WATER_LEVEL = 0;
export const WORLD_RADIUS = 140;

export const SKY_PRESETS = Object.freeze([
  Object.freeze({ id: 'golden', label: 'Golden Hour' }),
  Object.freeze({ id: 'azure', label: 'Azure Daylight' }),
  Object.freeze({ id: 'aurora', label: 'Starlight Aurora' })
]);

// Central Skycrest Isle (peak ~19.6 with north-facing sunlit scenic overlook)
// plus 4 surrounding coastal islets.
export const MAIN_ISLANDS = Object.freeze([
  Object.freeze({
    id: 'skycrest-isle',
    name: 'Skycrest Isle',
    x: 0,
    z: 0,
    radius: 30.0,
    height: 19.6,
    seed: 0.7
  }),
  Object.freeze({
    id: 'emerald-atoll',
    name: 'Emerald Atoll',
    x: 0,
    z: -58,
    radius: 21.0,
    height: 10.4,
    seed: 2.1
  }),
  Object.freeze({
    id: 'sunlit-cay',
    name: 'Sunlit Cay',
    x: 57,
    z: 2,
    radius: 20.0,
    height: 9.8,
    seed: 3.8
  }),
  Object.freeze({
    id: 'coral-bluff',
    name: 'Coral Bluff',
    x: 2,
    z: 60,
    radius: 19.5,
    height: 9.2,
    seed: 5.2
  }),
  Object.freeze({
    id: 'whisper-shoal',
    name: 'Whisper Shoal',
    x: -58,
    z: -2,
    radius: 21.0,
    height: 10.6,
    seed: 6.4
  })
]);

// Exactly 4 floating islands arranged in an ascending scenic sky circuit
// reachable via jump/glide from Skycrest summit and connected by 6 boost rings.
export const FLOATING_ISLANDS = Object.freeze([
  Object.freeze({
    id: 'sky-1',
    name: 'Zephyr Shelf',
    x: 24,
    y: 17.6,
    z: -24,
    radius: 11.4,
    thickness: 9.2
  }),
  Object.freeze({
    id: 'sky-2',
    name: 'Nimbus Perch',
    x: -26,
    y: 21.4,
    z: -26,
    radius: 10.8,
    thickness: 9.6
  }),
  Object.freeze({
    id: 'sky-3',
    name: 'Aether Crown',
    x: -31,
    y: 25.2,
    z: 25,
    radius: 10.4,
    thickness: 10.2
  }),
  Object.freeze({
    id: 'sky-4',
    name: 'Starfall Spire',
    x: 29,
    y: 28.6,
    z: 31,
    radius: 10.2,
    thickness: 10.8
  })
]);

const SEAFLOOR_BASE = -6.2;
const ISLAND_FALLOFF_SPAN = 1.28;

function deterministicNoise2D(x, z) {
  const n1 = Math.sin(x * 0.068 + 0.42) * Math.cos(z * 0.064 - 0.31);
  const n2 = Math.sin(x * 0.135 - z * 0.115 + 1.18) * 0.5;
  const n3 = Math.cos(x * 0.215 + z * 0.185 - 0.74) * 0.25;
  return (n1 + n2 + n3) / 1.75;
}

function getIslandContribution(x, z, island) {
  const dx = x - island.x;
  const dz = z - island.z;
  const dist = Math.hypot(dx, dz);

  // Subtle organic coastline undulation (kept gentle near island summit)
  const angle = Math.atan2(dz, dx);
  const coastWarp =
    1 +
    0.075 * Math.sin(angle * 3 + island.seed) +
    0.045 * Math.cos(angle * 5 - island.seed * 1.6);

  const effectiveRadius = island.radius * coastWarp;
  const u = dist / effectiveRadius;

  if (u >= ISLAND_FALLOFF_SPAN) {
    return SEAFLOOR_BASE;
  }

  const cosTerm = 0.5 * (1 + Math.cos((Math.PI * u) / ISLAND_FALLOFF_SPAN));
  const profile = Math.pow(cosTerm, 1.36);
  let elevation = SEAFLOOR_BASE + (island.height - SEAFLOOR_BASE) * profile;

  // Sculpted mid-slope terraced undulation vanishing cleanly at peak and seafloor
  const slopeMask = Math.sin(Math.min(1, u) * Math.PI);
  const detail = deterministicNoise2D(x + island.seed * 7, z - island.seed * 5) * 0.85 * slopeMask;
  elevation += detail;

  // Sunlit walkable overlook terrace on Skycrest Isle's crest & south shoulder
  // so PLAYER_SPAWN at (0, 5.0) faces north (-Z) with an unobstructed vista over crystal-1
  if (island.id === 'skycrest-isle') {
    const odx = x - 0;
    const odz = z - 4.8;
    const overlookPad = Math.exp(-(odx * odx + odz * odz) / (2 * 5.8 * 5.8));
    elevation += overlookPad * 0.55;

    const sdx = x - 0;
    const sdz = z - 16.5;
    const spawnShoulder = Math.exp(-(sdx * sdx + sdz * sdz) / (2 * 6.8 * 6.8));
    elevation += spawnShoulder * 1.45;
  }

  return elevation;
}

/**
 * Deterministic smooth archipelago terrain height at world (x, z).
 * Positive on islands, negative in ocean, central summit ~19.6, always finite.
 */
export function getTerrainHeight(x, z) {
  const px = Number.isFinite(x) ? x : 0;
  const pz = Number.isFinite(z) ? z : 0;

  let maxH = SEAFLOOR_BASE;
  for (let i = 0; i < MAIN_ISLANDS.length; i++) {
    const h = getIslandContribution(px, pz, MAIN_ISLANDS[i]);
    if (h > maxH) maxH = h;
  }

  // Gentle seafloor undulation well below WATER_LEVEL in open ocean
  const oceanRipple = deterministicNoise2D(px * 0.58, pz * 0.58) * 0.65;
  const landBlend = Math.max(0, Math.min(1, (maxH - (SEAFLOOR_BASE + 0.5)) / 3.5));
  const height = maxH + oceanRipple * (1 - landBlend);

  // Outer rim gradually deepens toward WORLD_RADIUS
  const r = Math.hypot(px, pz);
  if (r > 96) {
    const t = Math.min(1, (r - 96) / (WORLD_RADIUS - 96));
    return height - t * t * 2.6;
  }

  return height;
}

/**
 * Deterministic unit surface normal { x, y, z } of the terrain at world (x, z).
 */
export function getTerrainNormal(x, z) {
  const px = Number.isFinite(x) ? x : 0;
  const pz = Number.isFinite(z) ? z : 0;
  const eps = 0.35;

  const hL = getTerrainHeight(px - eps, pz);
  const hR = getTerrainHeight(px + eps, pz);
  const hD = getTerrainHeight(px, pz - eps);
  const hU = getTerrainHeight(px, pz + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;

  return {
    x: nx / len,
    y: ny / len,
    z: nz / len
  };
}

/**
 * Top surface height of a single floating island at (x, z), or null if outside its radius.
 * Uses a 1e-4 boundary epsilon so rim vertices never round to null.
 */
export function getIslandSurfaceHeight(x, z, island) {
  if (!island) return null;
  const dx = x - island.x;
  const dz = z - island.z;
  const distSq = dx * dx + dz * dz;
  const r = island.radius;
  const rEps = r + 1e-4;
  if (distSq > rEps * rEps) return null;

  const t = Math.min(1, Math.sqrt(distSq) / r);
  const mound = Math.cos(t * Math.PI * 0.5) * 0.92;
  const micro =
    0.14 *
    Math.sin(dx * 0.42 + island.x * 0.3) *
    Math.cos(dz * 0.42 - island.z * 0.3) *
    (1 - t * t);
  return island.y + mound + micro;
}

/**
 * Highest floating island surface covering (x, z) reachable from currentY
 * (surface height <= currentY + 2.5 so players flying underneath never snap upward).
 */
export function getFloatingIslandSurfaceHeight(x, z, currentY = Infinity) {
  const maxReachY = Number.isFinite(currentY) ? currentY + 2.5 : Infinity;
  let best = null;

  for (let i = 0; i < FLOATING_ISLANDS.length; i++) {
    const island = FLOATING_ISLANDS[i];
    const surfaceY = getIslandSurfaceHeight(x, z, island);
    if (surfaceY === null) continue;
    if (surfaceY > maxReachY) continue;
    if (!best || surfaceY > best.height) {
      best = { height: surfaceY, island };
    }
  }

  return best;
}

function findMainIslandId(x, z) {
  let bestId = null;
  let bestRatio = Infinity;
  for (let i = 0; i < MAIN_ISLANDS.length; i++) {
    const island = MAIN_ISLANDS[i];
    const ratio = Math.hypot(x - island.x, z - island.z) / island.radius;
    if (ratio <= 1.18 && ratio < bestRatio) {
      bestRatio = ratio;
      bestId = island.id;
    }
  }
  return bestId;
}

/**
 * Unified support height query for player landing & collision.
 * Returns { height, surfaceType: 'floating' | 'terrain' | 'water', islandId: string | null }.
 */
export function getSupportHeight(x, z, currentY = Infinity) {
  const terrainY = getTerrainHeight(x, z);
  const floating = getFloatingIslandSurfaceHeight(x, z, currentY);

  if (floating && floating.height >= Math.max(terrainY, WATER_LEVEL)) {
    return {
      height: floating.height,
      surfaceType: 'floating',
      islandId: floating.island.id
    };
  }

  if (terrainY >= WATER_LEVEL) {
    return {
      height: terrainY,
      surfaceType: 'terrain',
      islandId: findMainIslandId(x, z)
    };
  }

  return {
    height: WATER_LEVEL,
    surfaceType: 'water',
    islandId: null
  };
}

// Spawn on Skycrest Isle's sunlit scenic overlook facing north (-Z)
// with clear sightline across crystal-1, northern floating islands, boost rings, trees, and ocean.
const SPAWN_X = 0;
const SPAWN_Z = 5.0;
export const PLAYER_SPAWN = Object.freeze({
  x: SPAWN_X,
  y: getTerrainHeight(SPAWN_X, SPAWN_Z),
  z: SPAWN_Z
});

// Deterministic single source of truth for the 8 collectible crystals:
// 4 ground + 4 floating (1 per floating island), pairwise dist >= 10, all > WATER_LEVEL + 1.
const GROUND_CRYSTAL_SEEDS = [
  { id: 'crystal-1', x: 0, z: -3.5, islandId: 'skycrest-isle', color: '#58f6ff' },
  { id: 'crystal-2', x: 0, z: -56.5, islandId: 'emerald-atoll', color: '#64ffb2' },
  { id: 'crystal-3', x: 55.5, z: 2.0, islandId: 'sunlit-cay', color: '#ffd766' },
  { id: 'crystal-4', x: -56.5, z: -2.0, islandId: 'whisper-shoal', color: '#ff8be6' }
];

const FLOATING_CRYSTAL_COLORS = ['#68f5ff', '#92aeff', '#d088ff', '#ffb06a'];

export const CRYSTAL_CONFIGS = Object.freeze([
  ...GROUND_CRYSTAL_SEEDS.map((c) => {
    const groundY = getTerrainHeight(c.x, c.z);
    return Object.freeze({
      id: c.id,
      x: c.x,
      y: groundY + 1.45,
      z: c.z,
      location: 'ground',
      islandId: c.islandId,
      color: c.color
    });
  }),
  ...FLOATING_ISLANDS.map((island, idx) => {
    const surfaceY = getIslandSurfaceHeight(island.x, island.z, island);
    return Object.freeze({
      id: `crystal-${idx + 5}`,
      x: island.x,
      y: surfaceY + 1.55,
      z: island.z,
      location: 'floating',
      islandId: island.id,
      color: FLOATING_CRYSTAL_COLORS[idx]
    });
  })
]);

export function getCrystalPositions() {
  return CRYSTAL_CONFIGS.map((c) => ({ ...c }));
}

// Deterministic single source of truth for the 6 floating boost rings
// connecting all 6 pairwise bridges between the 4 floating islands.
const ISLAND_BY_ID = Object.fromEntries(FLOATING_ISLANDS.map((i) => [i.id, i]));

const RING_PAIRS = [
  { id: 'ring-1', from: 'sky-1', to: 'sky-2', t: 0.5, arc: 2.2, color: '#54f4ff' },
  { id: 'ring-2', from: 'sky-2', to: 'sky-3', t: 0.5, arc: 2.2, color: '#84adff' },
  { id: 'ring-3', from: 'sky-3', to: 'sky-4', t: 0.5, arc: 2.2, color: '#cc86ff' },
  { id: 'ring-4', from: 'sky-4', to: 'sky-1', t: 0.5, arc: 2.2, color: '#ffc266' },
  { id: 'ring-5', from: 'sky-1', to: 'sky-3', t: 0.36, arc: 2.4, color: '#5affba' },
  { id: 'ring-6', from: 'sky-2', to: 'sky-4', t: 0.64, arc: 2.4, color: '#ff8cd4' }
];

export const RING_CONFIGS = Object.freeze(
  RING_PAIRS.map((pair) => {
    const a = ISLAND_BY_ID[pair.from];
    const b = ISLAND_BY_ID[pair.to];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1;

    const x = a.x + dx * pair.t;
    const z = a.z + dz * pair.t;
    const baseY = a.y + dy * pair.t + pair.arc;
    const floorClearance = Math.max(WATER_LEVEL, getTerrainHeight(x, z)) + 6.5;
    const y = Math.max(baseY, floorClearance);

    return Object.freeze({
      id: pair.id,
      fromIslandId: a.id,
      toIslandId: b.id,
      x,
      y,
      z,
      radius: 3.8,
      normal: Object.freeze({
        x: dx / len,
        y: dy / len,
        z: dz / len
      }),
      color: pair.color
    });
  })
);

export function getRingPositions() {
  return RING_CONFIGS.map((r) => ({
    ...r,
    normal: { ...r.normal }
  }));
}

// Deterministic seeded PRNG for lush multi-species tree placement across all islands.
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TREE_SPECIES = Object.freeze(['pine', 'sakura', 'autumn', 'meadow']);

const ISLAND_SPECIES_WEIGHTS = {
  'skycrest-isle': ['sakura', 'meadow', 'autumn', 'pine', 'sakura', 'meadow'],
  'emerald-atoll': ['meadow', 'pine', 'meadow', 'sakura'],
  'sunlit-cay': ['autumn', 'meadow', 'autumn', 'pine'],
  'coral-bluff': ['sakura', 'meadow', 'pine', 'sakura'],
  'whisper-shoal': ['pine', 'autumn', 'sakura', 'pine'],
  'sky-1': ['sakura', 'meadow', 'sakura'],
  'sky-2': ['pine', 'sakura', 'meadow'],
  'sky-3': ['autumn', 'sakura', 'meadow'],
  'sky-4': ['autumn', 'pine', 'sakura']
};

function buildTreeCanopyZones() {
  const rand = createSeededRandom(20260417);
  const zones = [];
  let treeIndex = 0;

  const isTooCloseToKeyPoint = (x, z, minCrystalDist = 4.6) => {
    // Keep Skycrest Isle spawn & opening sightline corridor (-Z toward crystal-1) clean
    if (Math.abs(x) < 5.6 && z > -10.5 && z < 11.5) {
      return true;
    }
    for (let i = 0; i < CRYSTAL_CONFIGS.length; i++) {
      const c = CRYSTAL_CONFIGS[i];
      if (Math.hypot(x - c.x, z - c.z) < minCrystalDist) return true;
    }
    return false;
  };

  const isTooCloseToTree = (x, z, minSpacing) => {
    for (let i = 0; i < zones.length; i++) {
      const t = zones[i];
      if (Math.hypot(x - t.x, z - t.z) < minSpacing) return true;
    }
    return false;
  };

  const addTree = ({ x, z, groundY, species, islandId, surfaceType, scale, seed }) => {
    const trunkHeight =
      species === 'pine'
        ? 3.8 * scale
        : species === 'sakura'
          ? 2.85 * scale
          : species === 'autumn'
            ? 3.15 * scale
            : 2.95 * scale;
    const radius =
      species === 'pine'
        ? 2.25 * scale
        : species === 'sakura'
          ? 3.05 * scale
          : species === 'autumn'
            ? 2.85 * scale
            : 2.95 * scale;

    treeIndex += 1;
    zones.push(
      Object.freeze({
        id: `tree-${treeIndex}`,
        x,
        y: groundY + trunkHeight,
        z,
        groundY,
        trunkHeight,
        radius,
        species,
        islandId,
        surfaceType,
        scale,
        seed
      })
    );
  };

  // Curated hero framing trees flanking the Skycrest Isle golden-hour overlook
  // (frame the player's opening vista without blocking crystal-1 or the sky circuit)
  const heroVistaTrees = [
    { x: -8.2, z: -2.5, species: 'sakura', scale: 1.18 },
    { x: 8.4, z: -3.2, species: 'autumn', scale: 1.14 },
    { x: -10.5, z: 5.5, species: 'meadow', scale: 1.08 },
    { x: 10.8, z: 4.8, species: 'sakura', scale: 1.12 },
    { x: -7.5, z: -11.5, species: 'pine', scale: 1.15 },
    { x: 8.8, z: -12.2, species: 'sakura', scale: 1.06 }
  ];

  for (let i = 0; i < heroVistaTrees.length; i++) {
    const ht = heroVistaTrees[i];
    const groundY = getTerrainHeight(ht.x, ht.z);
    if (groundY > WATER_LEVEL + 2.0) {
      addTree({
        x: ht.x,
        z: ht.z,
        groundY,
        species: ht.species,
        islandId: 'skycrest-isle',
        surfaceType: 'terrain',
        scale: ht.scale,
        seed: 0.13 + i * 1.37
      });
    }
  }

  // Natural procedural groves on main islands
  const mainCounts = {
    'skycrest-isle': 24,
    'emerald-atoll': 12,
    'sunlit-cay': 11,
    'coral-bluff': 11,
    'whisper-shoal': 12
  };

  for (let m = 0; m < MAIN_ISLANDS.length; m++) {
    const island = MAIN_ISLANDS[m];
    const target = mainCounts[island.id] || 10;
    const palette = ISLAND_SPECIES_WEIGHTS[island.id] || TREE_SPECIES;
    let placed = 0;
    let attempts = 0;

    while (placed < target && attempts < target * 45) {
      attempts += 1;
      const angle = rand() * Math.PI * 2;
      const radial = (0.14 + Math.sqrt(rand()) * 0.72) * island.radius;
      const x = island.x + Math.cos(angle) * radial;
      const z = island.z + Math.sin(angle) * radial;

      const groundY = getTerrainHeight(x, z);
      if (groundY < WATER_LEVEL + 1.5) continue;

      const normal = getTerrainNormal(x, z);
      if (normal.y < 0.58) continue; // avoid sheer vertical cliffs

      if (isTooCloseToKeyPoint(x, z, 4.1)) continue;
      if (isTooCloseToTree(x, z, 3.85)) continue;

      const species = palette[Math.floor(rand() * palette.length)];
      const scale = 0.86 + rand() * 0.38;
      addTree({
        x,
        z,
        groundY,
        species,
        islandId: island.id,
        surfaceType: 'terrain',
        scale,
        seed: rand() * 100
      });
      placed += 1;
    }
  }

  // Windswept storybook groves around the rims of all 4 floating islands
  for (let f = 0; f < FLOATING_ISLANDS.length; f++) {
    const island = FLOATING_ISLANDS[f];
    const palette = ISLAND_SPECIES_WEIGHTS[island.id] || TREE_SPECIES;
    const target = 4;
    const baseAngle = f * 1.15 + 0.35;

    for (let k = 0; k < target; k++) {
      const angle = baseAngle + (k / target) * Math.PI * 2 + (rand() - 0.5) * 0.45;
      const radial = island.radius * (0.46 + rand() * 0.24);
      const x = island.x + Math.cos(angle) * radial;
      const z = island.z + Math.sin(angle) * radial;
      const groundY = getIslandSurfaceHeight(x, z, island);
      if (groundY === null) continue;
      if (isTooCloseToTree(x, z, 3.8)) continue;

      const species = palette[k % palette.length];
      const scale = 0.82 + rand() * 0.28;
      addTree({
        x,
        z,
        groundY,
        species,
        islandId: island.id,
        surfaceType: 'floating',
        scale,
        seed: rand() * 100
      });
    }
  }

  return Object.freeze(zones);
}

export const TREE_CANOPY_ZONES = buildTreeCanopyZones();

export function getTreeCanopies() {
  return TREE_CANOPY_ZONES.map((z) => ({ ...z }));
}
