import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  WATER_LEVEL,
  WORLD_RADIUS,
  SKY_PRESETS,
  MAIN_ISLANDS,
  FLOATING_ISLANDS,
  CRYSTAL_CONFIGS,
  RING_CONFIGS,
  PLAYER_SPAWN,
  TREE_CANOPY_ZONES,
  getTerrainHeight,
  getTerrainNormal,
  getIslandSurfaceHeight,
  getFloatingIslandSurfaceHeight,
  getSupportHeight,
  getCrystalPositions,
  getRingPositions,
  getTreeCanopies,
} from '../src/terrain_math.js';

import {
  DEFAULT_DURATION_SECONDS,
  LEADERBOARD_STORAGE_KEY,
  MAX_LEADERBOARD_ENTRIES,
  formatTime,
  CountdownTimer,
  LeaderboardStore,
} from '../src/timer.js';

function createMockStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

describe('Skycrest Archipelago — Terrain, Normals & Sky Presets', () => {
  it('exports valid world constants and all 3 Ghibli sky presets with Golden Hour default', () => {
    assert.equal(WATER_LEVEL, 0);
    assert.equal(typeof WORLD_RADIUS, 'number');
    assert.ok(Number.isFinite(WORLD_RADIUS) && WORLD_RADIUS >= 135);

    assert.ok(Array.isArray(SKY_PRESETS));
    assert.equal(SKY_PRESETS.length, 3);
    assert.equal(SKY_PRESETS[0].id, 'golden', 'Default sky preset must be golden (Golden Hour)');
    assert.deepEqual(
      SKY_PRESETS.map((p) => p.id),
      ['golden', 'azure', 'aurora']
    );
    assert.deepEqual(
      SKY_PRESETS.map((p) => p.label),
      ['Golden Hour', 'Azure Daylight', 'Starlight Aurora']
    );

    assert.ok(Array.isArray(MAIN_ISLANDS) && MAIN_ISLANDS.length >= 4);
  });

  it('getTerrainHeight(x, z) and getTerrainNormal(x, z) are deterministic, finite, and unit-length', () => {
    const samplePoints = [
      [0, 0],
      [0, 5],
      [5, -7],
      [-18, 22],
      [35, 35],
      [-45, -30],
      [80, 0],
      [0, -110],
      [WORLD_RADIUS, 0],
      [-WORLD_RADIUS, WORLD_RADIUS],
    ];

    for (const [x, z] of samplePoints) {
      const h1 = getTerrainHeight(x, z);
      const h2 = getTerrainHeight(x, z);
      assert.equal(typeof h1, 'number', `height at (${x}, ${z}) must be a number`);
      assert.ok(Number.isFinite(h1), `height at (${x}, ${z}) must be finite`);
      assert.equal(h1, h2, `height at (${x}, ${z}) must be deterministic`);

      const n1 = getTerrainNormal(x, z);
      const n2 = getTerrainNormal(x, z);
      assert.ok(n1 && typeof n1 === 'object', `normal at (${x}, ${z}) must be an object`);
      assert.ok(
        Number.isFinite(n1.x) && Number.isFinite(n1.y) && Number.isFinite(n1.z),
        `normal components at (${x}, ${z}) must be finite`
      );
      assert.deepEqual(n1, n2, `normal at (${x}, ${z}) must be deterministic`);
      const len = Math.hypot(n1.x, n1.y, n1.z);
      assert.ok(
        Math.abs(len - 1) < 1e-3,
        `normal at (${x}, ${z}) must be unit length, got ${len}`
      );
      assert.ok(n1.y > 0, `terrain normal y at (${x}, ${z}) must point upward, got ${n1.y}`);
    }
  });

  it('central island summit rises well above WATER_LEVEL and outer ocean drops below WATER_LEVEL', () => {
    let centralPeak = -Infinity;
    for (let x = -12; x <= 12; x += 2) {
      for (let z = -12; z <= 12; z += 2) {
        const h = getTerrainHeight(x, z);
        if (h > centralPeak) centralPeak = h;
      }
    }
    assert.ok(
      centralPeak >= WATER_LEVEL + 14,
      `Expected central summit >= ${WATER_LEVEL + 14}, got ${centralPeak}`
    );

    const outerRadius = WORLD_RADIUS - 15;
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const ox = Math.cos(angle) * outerRadius;
      const oz = Math.sin(angle) * outerRadius;
      const h = getTerrainHeight(ox, oz);
      assert.ok(
        h < WATER_LEVEL,
        `Expected outer ocean at (${ox.toFixed(1)}, ${oz.toFixed(1)}) < ${WATER_LEVEL}, got ${h}`
      );
    }
  });

  it('PLAYER_SPAWN is safely above WATER_LEVEL and aligns with Skycrest Isle terrain', () => {
    assert.ok(PLAYER_SPAWN && typeof PLAYER_SPAWN === 'object');
    assert.ok(Number.isFinite(PLAYER_SPAWN.x));
    assert.ok(Number.isFinite(PLAYER_SPAWN.y));
    assert.ok(Number.isFinite(PLAYER_SPAWN.z));

    const groundAtSpawn = getTerrainHeight(PLAYER_SPAWN.x, PLAYER_SPAWN.z);
    assert.ok(
      groundAtSpawn > WATER_LEVEL + 0.5,
      `Expected terrain at spawn > ${WATER_LEVEL + 0.5}, got ${groundAtSpawn}`
    );
    assert.ok(
      PLAYER_SPAWN.y > WATER_LEVEL + 0.5,
      `Expected PLAYER_SPAWN.y > ${WATER_LEVEL + 0.5}, got ${PLAYER_SPAWN.y}`
    );
    assert.ok(
      Math.abs(PLAYER_SPAWN.y - groundAtSpawn) <= 1.5,
      `Expected PLAYER_SPAWN.y (${PLAYER_SPAWN.y}) near terrain height (${groundAtSpawn})`
    );
  });
});

describe('Skycrest Archipelago — Floating Islands, Rim Epsilon & Support Collision', () => {
  it('FLOATING_ISLANDS has exact length 4 with unique IDs, valid geometry, high elevation, and 0/28 null rim vertices', () => {
    assert.ok(Array.isArray(FLOATING_ISLANDS));
    assert.equal(FLOATING_ISLANDS.length, 4);

    const ids = new Set();
    for (const island of FLOATING_ISLANDS) {
      assert.equal(typeof island.id, 'string');
      assert.ok(island.id.length > 0);
      assert.ok(!ids.has(island.id), `Duplicate floating island id: ${island.id}`);
      ids.add(island.id);

      assert.ok(Number.isFinite(island.x) && Number.isFinite(island.y) && Number.isFinite(island.z));
      assert.ok(Number.isFinite(island.radius) && island.radius > 0, `Invalid radius for ${island.id}`);
      assert.ok(Number.isFinite(island.thickness) && island.thickness > 0, `Invalid thickness for ${island.id}`);

      const terrainBelow = getTerrainHeight(island.x, island.z);
      assert.ok(
        island.y > WATER_LEVEL + 10,
        `Floating island ${island.id} y=${island.y} should be well above WATER_LEVEL`
      );
      assert.ok(
        island.y > terrainBelow + 5,
        `Floating island ${island.id} y=${island.y} should be well above terrainBelow=${terrainBelow}`
      );

      // Verify 0/28 null rim vertices at exact radius (IEEE-754 rim epsilon check!)
      let nullRimCount = 0;
      for (let si = 0; si < 28; si++) {
        const ang = (si / 28) * Math.PI * 2;
        const rx = island.x + Math.cos(ang) * island.radius;
        const rz = island.z + Math.sin(ang) * island.radius;
        const rimH = getIslandSurfaceHeight(rx, rz, island);
        if (rimH === null || !Number.isFinite(rimH)) {
          nullRimCount += 1;
        }
      }
      assert.equal(
        nullRimCount,
        0,
        `Floating island ${island.id} must have 0/28 null rim vertices, got ${nullRimCount}`
      );
    }
  });

  it('getIslandSurfaceHeight returns top height inside radius and null outside', () => {
    for (const island of FLOATING_ISLANDS) {
      const centerSurface = getIslandSurfaceHeight(island.x, island.z, island);
      assert.equal(typeof centerSurface, 'number');
      assert.ok(Number.isFinite(centerSurface));
      assert.ok(
        centerSurface >= island.y - 1 && centerSurface <= island.y + 4,
        `Unexpected surface height ${centerSurface} for island ${island.id} at y=${island.y}`
      );

      const outsideSurface = getIslandSurfaceHeight(island.x + island.radius + 5, island.z, island);
      assert.equal(outsideSurface, null, `Expected null outside radius of ${island.id}`);
    }
  });

  it('getSupportHeight returns floating surface when above and does NOT snap up from underneath', () => {
    for (const island of FLOATING_ISLANDS) {
      const expectedTop = getIslandSurfaceHeight(island.x, island.z, island);
      assert.notEqual(expectedTop, null);

      const aboveSupport = getSupportHeight(island.x, island.z, expectedTop + 4);
      assert.equal(aboveSupport.surfaceType, 'floating', `Expected floating surface above ${island.id}`);
      assert.equal(aboveSupport.islandId, island.id);
      assert.ok(
        Math.abs(aboveSupport.height - expectedTop) < 1e-6,
        `Expected support height ${expectedTop}, got ${aboveSupport.height}`
      );

      const terrainBelow = getTerrainHeight(island.x, island.z);
      const lowY = Math.min(expectedTop - island.thickness - 2, Math.max(WATER_LEVEL, terrainBelow) + 1);
      const belowFloating = getFloatingIslandSurfaceHeight(island.x, island.z, lowY);
      assert.equal(
        belowFloating,
        null,
        `Player at y=${lowY} under ${island.id} (top=${expectedTop}) must not snap to floating island`
      );

      const belowSupport = getSupportHeight(island.x, island.z, lowY);
      assert.notEqual(
        belowSupport.surfaceType,
        'floating',
        `getSupportHeight at y=${lowY} under ${island.id} must not return 'floating'`
      );
      assert.ok(
        belowSupport.height < expectedTop - 3,
        `Support height ${belowSupport.height} under ${island.id} snapped too high`
      );
    }

    // Open ocean support returns water
    const oceanSupport = getSupportHeight(WORLD_RADIUS - 15, 0, 5);
    assert.equal(oceanSupport.surfaceType, 'water');
    assert.equal(oceanSupport.height, WATER_LEVEL);
    assert.equal(oceanSupport.islandId, null);

    // Central terrain support returns terrain
    const summitH = getTerrainHeight(0, 0);
    const summitSupport = getSupportHeight(0, 0, summitH + 2);
    assert.equal(summitSupport.surfaceType, 'terrain');
    assert.ok(Math.abs(summitSupport.height - summitH) < 1e-6);
  });

  it('floating islands are geometrically reachable from Skycrest summit and connected via the ring network', () => {
    let summitPeak = -Infinity;
    for (let x = -10; x <= 10; x += 2) {
      for (let z = -10; z <= 10; z += 2) {
        const h = getTerrainHeight(x, z);
        if (h > summitPeak) summitPeak = h;
      }
    }

    // Lowest floating island should be glide-reachable after a summit jump (~3m jump apex -> glide ratio ~6:1)
    const lowestIsland = [...FLOATING_ISLANDS].sort((a, b) => a.y - b.y)[0];
    const horizGap = Math.max(0, Math.hypot(lowestIsland.x, lowestIsland.z) - lowestIsland.radius - 10);
    const maxLaunchHeight = summitPeak + 3.2; // jump apex above summit
    const glideDrop = (horizGap / 14.0) * 2.3; // horizontal distance / glide speed * glide fall rate
    assert.ok(
      maxLaunchHeight - glideDrop >= lowestIsland.y - 2.5,
      `Lowest floating island ${lowestIsland.id} (y=${lowestIsland.y}, gap=${horizGap.toFixed(1)}) should be reachable from summit (peak=${summitPeak.toFixed(1)})`
    );

    // Ring network connects all 4 floating islands into a single connected component
    const adj = new Map(FLOATING_ISLANDS.map((i) => [i.id, new Set()]));
    for (const r of RING_CONFIGS) {
      adj.get(r.fromIslandId)?.add(r.toIslandId);
      adj.get(r.toIslandId)?.add(r.fromIslandId);
    }
    const visited = new Set([lowestIsland.id]);
    const queue = [lowestIsland.id];
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const next of adj.get(curr) || []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    assert.equal(visited.size, 4, 'All 4 floating islands must be connected via RING_CONFIGS');
  });
});

describe('Skycrest Archipelago — Crystals, Boost Rings & Tree Canopies', () => {
  it('CRYSTAL_CONFIGS has exact length 8, unique IDs, 4 ground + 4 floating (1 per floating island), all > WATER_LEVEL + 1, pairwise dist >= 10', () => {
    const crystals = getCrystalPositions();
    assert.ok(Array.isArray(CRYSTAL_CONFIGS));
    assert.ok(Array.isArray(crystals));
    assert.equal(CRYSTAL_CONFIGS.length, 8);
    assert.equal(crystals.length, 8);
    assert.deepEqual(crystals, getCrystalPositions());

    const ids = new Set();
    const floatingIslandIds = new Set(FLOATING_ISLANDS.map((i) => i.id));
    const coveredFloatingIslands = new Set();
    let groundCount = 0;
    let floatingCount = 0;

    for (const c of crystals) {
      assert.equal(typeof c.id, 'string');
      assert.ok(!ids.has(c.id), `Duplicate crystal id: ${c.id}`);
      ids.add(c.id);

      assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z));
      assert.ok(c.y > WATER_LEVEL + 1, `Crystal ${c.id} y=${c.y} must be strictly above WATER_LEVEL + 1`);

      if (c.location === 'ground') {
        groundCount += 1;
        const groundH = getTerrainHeight(c.x, c.z);
        assert.ok(c.y > groundH, `Ground crystal ${c.id} y=${c.y} must be above terrain height ${groundH}`);
      } else if (c.location === 'floating') {
        floatingCount += 1;
        assert.ok(floatingIslandIds.has(c.islandId), `Unknown floating island ${c.islandId} on ${c.id}`);
        coveredFloatingIslands.add(c.islandId);
        const island = FLOATING_ISLANDS.find((i) => i.id === c.islandId);
        const surfaceH = getIslandSurfaceHeight(c.x, c.z, island);
        assert.notEqual(surfaceH, null, `Floating crystal ${c.id} must lie within ${island.id} radius`);
        assert.ok(c.y > surfaceH, `Floating crystal ${c.id} y=${c.y} must sit above surface ${surfaceH}`);
      } else {
        assert.fail(`Unexpected crystal location '${c.location}' on ${c.id}`);
      }
    }

    assert.equal(groundCount, 4);
    assert.equal(floatingCount, 4);
    assert.equal(coveredFloatingIslands.size, 4);

    for (let i = 0; i < crystals.length; i++) {
      for (let j = i + 1; j < crystals.length; j++) {
        const a = crystals[i];
        const b = crystals[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
        assert.ok(
          dist >= 10,
          `Crystals ${a.id} and ${b.id} are too close: distance=${dist.toFixed(2)} (< 10)`
        );
      }
    }
  });

  it('RING_CONFIGS has exact length 6 connecting all 4 floating islands with unit normals, positive radii, and clearance >= 4', () => {
    const rings = getRingPositions();
    assert.ok(Array.isArray(RING_CONFIGS));
    assert.ok(Array.isArray(rings));
    assert.equal(RING_CONFIGS.length, 6);
    assert.equal(rings.length, 6);
    assert.deepEqual(rings, getRingPositions());

    const floatingIds = new Set(FLOATING_ISLANDS.map((i) => i.id));
    const connectedIslands = new Set();
    const pairKeys = new Set();
    const ringIds = new Set();

    for (const r of rings) {
      assert.equal(typeof r.id, 'string');
      assert.ok(!ringIds.has(r.id), `Duplicate ring id: ${r.id}`);
      ringIds.add(r.id);

      assert.ok(floatingIds.has(r.fromIslandId), `Invalid fromIslandId ${r.fromIslandId} on ${r.id}`);
      assert.ok(floatingIds.has(r.toIslandId), `Invalid toIslandId ${r.toIslandId} on ${r.id}`);
      assert.notEqual(r.fromIslandId, r.toIslandId);

      connectedIslands.add(r.fromIslandId);
      connectedIslands.add(r.toIslandId);

      const pairKey = [r.fromIslandId, r.toIslandId].sort().join('<->');
      assert.ok(!pairKeys.has(pairKey), `Duplicate ring pair: ${pairKey}`);
      pairKeys.add(pairKey);

      assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.z));
      assert.ok(Number.isFinite(r.radius) && r.radius > 0);

      const floorY = Math.max(WATER_LEVEL, getTerrainHeight(r.x, r.z));
      assert.ok(
        r.y >= floorY + 4 - 1e-6,
        `Ring ${r.id} y=${r.y.toFixed(2)} must have >= 4 clearance above floor ${floorY.toFixed(2)}`
      );

      assert.ok(r.normal && typeof r.normal === 'object');
      const normLen = Math.hypot(r.normal.x, r.normal.y, r.normal.z);
      assert.ok(Math.abs(normLen - 1) < 1e-3, `Ring ${r.id} normal must be unit length, got ${normLen}`);
    }

    assert.equal(connectedIslands.size, 4);
    assert.equal(pairKeys.size, 6);
  });

  it('TREE_CANOPY_ZONES and getTreeCanopies() provide valid deterministic multi-species canopy zones', () => {
    assert.ok(Array.isArray(TREE_CANOPY_ZONES));
    const canopies = getTreeCanopies();
    assert.ok(Array.isArray(canopies));
    assert.equal(canopies.length, TREE_CANOPY_ZONES.length);
    assert.ok(canopies.length >= 20, `Expected >= 20 tree canopies, got ${canopies.length}`);
    assert.deepEqual(canopies, getTreeCanopies());

    const validSpecies = new Set(['pine', 'sakura', 'autumn', 'meadow']);
    const seenSpecies = new Set();

    for (let i = 0; i < canopies.length; i++) {
      const c = canopies[i];
      assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z), `Canopy #${i} coords must be finite`);
      assert.ok(Number.isFinite(c.radius) && c.radius > 0, `Canopy #${i} radius must be positive`);
      assert.ok(validSpecies.has(c.species), `Canopy #${i} has invalid species '${c.species}'`);
      assert.ok(c.y > WATER_LEVEL, `Canopy #${i} y=${c.y} must be above WATER_LEVEL`);
      seenSpecies.add(c.species);
    }

    assert.ok(seenSpecies.size >= 3, `Expected multi-species forest (>= 3 species), saw ${[...seenSpecies].join(', ')}`);
  });
});

describe('Skycrest Archipelago — CountdownTimer & LeaderboardStore', () => {
  it('exports expected defaults and formats time cleanly', () => {
    assert.equal(DEFAULT_DURATION_SECONDS, 60);
    assert.equal(typeof LEADERBOARD_STORAGE_KEY, 'string');
    assert.ok(LEADERBOARD_STORAGE_KEY.length > 0);
    assert.ok(MAX_LEADERBOARD_ENTRIES >= 5);

    assert.equal(formatTime(60), '60.0s');
    assert.equal(formatTime(0), '0.0s');
    assert.equal(formatTime(-4.5), '0.0s');
    assert.equal(formatTime(12.34), '12.3s');
  });

  it('CountdownTimer starts idle at 60s, ticks accurately, and expires once at 0', () => {
    let expireCount = 0;
    let changeCount = 0;
    const timer = new CountdownTimer({
      duration: 60,
      onExpire: () => {
        expireCount += 1;
      },
      onChange: () => {
        changeCount += 1;
      },
    });

    const initial = timer.getState();
    assert.equal(initial.status, 'idle');
    assert.equal(initial.remaining, 60);
    assert.equal(initial.elapsed, 0);
    assert.equal(initial.formatted, '60.0s');

    timer.tick(5);
    assert.equal(timer.getState().status, 'idle');
    assert.equal(timer.getState().remaining, 60);

    const started = timer.start();
    assert.equal(started.status, 'running');
    assert.equal(started.remaining, 60);
    assert.equal(started.elapsed, 0);
    assert.ok(changeCount >= 1);

    timer.tick(0);
    timer.tick(-2);
    timer.tick(Number.NaN);
    assert.equal(timer.getState().remaining, 60);

    timer.tick(12.5);
    assert.equal(timer.getState().status, 'running');
    assert.ok(Math.abs(timer.getState().remaining - 47.5) < 1e-9);
    assert.ok(Math.abs(timer.getState().elapsed - 12.5) < 1e-9);

    timer.tick(20);
    assert.ok(Math.abs(timer.getState().remaining - 27.5) < 1e-9);
    assert.ok(Math.abs(timer.getState().elapsed - 32.5) < 1e-9);
    assert.equal(expireCount, 0);

    const expired = timer.tick(30);
    assert.equal(expired.status, 'expired');
    assert.equal(expired.remaining, 0);
    assert.equal(expired.elapsed, 60);
    assert.equal(expireCount, 1);

    timer.tick(10);
    assert.equal(timer.getState().status, 'expired');
    assert.equal(expireCount, 1);
  });

  it('CountdownTimer complete() transitions running -> completed and returns elapsed time', () => {
    const timer = new CountdownTimer({ duration: 60 });
    assert.equal(timer.complete(), null);

    timer.start();
    timer.tick(24.75);
    const finishTime = timer.complete();
    assert.ok(typeof finishTime === 'number');
    assert.ok(Math.abs(finishTime - 24.75) < 1e-9);
    assert.equal(timer.getState().status, 'completed');

    timer.tick(5);
    assert.equal(timer.getState().status, 'completed');
    assert.equal(timer.complete(), null);
  });

  it('CountdownTimer reset() cleanly restores idle 60s state from running, expired, AND completed and restarts cleanly', () => {
    let expireCount = 0;
    const timer = new CountdownTimer({
      duration: 60,
      onExpire: () => {
        expireCount += 1;
      },
    });

    // Reset from running
    timer.start();
    timer.tick(15);
    const r1 = timer.reset();
    assert.equal(r1.status, 'idle');
    assert.equal(r1.remaining, 60);
    assert.equal(r1.elapsed, 0);

    // Reset from expired
    timer.start();
    timer.tick(65);
    assert.equal(timer.getState().status, 'expired');
    assert.equal(expireCount, 1);
    const r2 = timer.reset();
    assert.equal(r2.status, 'idle');
    assert.equal(r2.remaining, 60);
    assert.equal(r2.elapsed, 0);

    // Reset from completed
    timer.start();
    timer.tick(31.2);
    assert.ok(Math.abs(timer.complete() - 31.2) < 1e-9);
    assert.equal(timer.getState().status, 'completed');
    const r3 = timer.reset();
    assert.equal(r3.status, 'idle');
    assert.equal(r3.remaining, 60);
    assert.equal(r3.elapsed, 0);

    // Fresh 60s countdown
    timer.start();
    assert.equal(timer.getState().status, 'running');
    assert.equal(timer.getState().remaining, 60);
    timer.tick(60);
    assert.equal(timer.getState().status, 'expired');
    assert.equal(expireCount, 2);
  });

  it('LeaderboardStore persists sorted best times, enforces maxEntries=5, and reloads cleanly from storage', () => {
    const mockStorage = createMockStorage();
    const store = new LeaderboardStore({
      storage: mockStorage,
      key: 'test_skycrest_lb',
      maxEntries: 5,
    });

    assert.deepEqual(store.getEntries(), []);

    const r1 = store.recordRun({ timeSeconds: 42.5, crystals: 8, rings: 2, preset: 'golden' });
    assert.equal(r1.isNewBest, true);
    assert.equal(r1.rank, 1);

    const r2 = store.recordRun({ timeSeconds: 31.2, crystals: 8, rings: 4, preset: 'azure' });
    assert.equal(r2.isNewBest, true);
    assert.equal(r2.rank, 1);

    store.recordRun({ timeSeconds: 55.0, crystals: 8, rings: 1, preset: 'aurora' });
    store.recordRun({ timeSeconds: 28.4, crystals: 8, rings: 6, preset: 'aurora' });
    store.recordRun({ timeSeconds: 39.8, crystals: 8, rings: 3, preset: 'golden' });
    store.recordRun({ timeSeconds: 47.1, crystals: 8, rings: 2, preset: 'azure' });
    store.recordRun({ timeSeconds: 35.0, crystals: 8, rings: 5, preset: 'golden' });

    const entries = store.getEntries();
    assert.equal(entries.length, 5);
    assert.deepEqual(
      entries.map((e) => e.timeSeconds),
      [28.4, 31.2, 35.0, 39.8, 42.5]
    );

    const reloaded = new LeaderboardStore({
      storage: mockStorage,
      key: 'test_skycrest_lb',
      maxEntries: 5,
    });
    assert.deepEqual(reloaded.getEntries(), entries);

    reloaded.clear();
    assert.deepEqual(reloaded.getEntries(), []);
    assert.equal(mockStorage.getItem('test_skycrest_lb'), null);
  });

  it('LeaderboardStore works safely without an explicit storage in Node', () => {
    const store = new LeaderboardStore({ key: 'node_fallback_lb', maxEntries: 3 });
    assert.ok(Array.isArray(store.getEntries()));
  });
});
