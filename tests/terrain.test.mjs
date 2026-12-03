import test from 'node:test';
import assert from 'node:assert/strict';
import {
  elevation,
  isSea,
  slope,
  waterfront,
  buildability,
  buildable,
  sampleTerrain,
  _setTileForTest,
  _clearTilesForTest,
  _tileCoordsForTest,
} from '../js/terrain.js';

const SAPPORO = [141.35, 43.06];

test('unloaded tiles return undefined / null safely', () => {
  _clearTilesForTest();
  assert.equal(elevation(...SAPPORO), undefined);
  assert.equal(isSea(...SAPPORO), false);
  assert.equal(slope(...SAPPORO), undefined);
  assert.equal(waterfront(...SAPPORO), undefined);
  assert.equal(buildable(...SAPPORO), undefined);
  assert.equal(sampleTerrain(...SAPPORO), null);
});

test('sea tile reports water and zero buildability', () => {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...SAPPORO);
  _setTileForTest(tx, ty, 'sea');

  assert.ok(Number.isNaN(elevation(...SAPPORO)));
  assert.equal(isSea(...SAPPORO), true);
  assert.ok(Number.isNaN(slope(...SAPPORO)));
  assert.equal(waterfront(...SAPPORO), 0);
  assert.equal(buildable(...SAPPORO), 0);

  const s = sampleTerrain(...SAPPORO);
  assert.equal(s.isWater, true);
  assert.equal(s.waterfront, 0);
  assert.equal(s.buildable, 0);
});

test('flat land vs sloped terrain produces expected slope and buildability', () => {
  _clearTilesForTest();
  const { tx, ty, px, py } = _tileCoordsForTest(...SAPPORO);
  const pxM = 40075016 * Math.cos(SAPPORO[1] * Math.PI / 180) / (256 * 1024);

  // Flat plain at 20m
  const flat = new Float32Array(256 * 256).fill(20);
  _setTileForTest(tx, ty, flat);
  assert.equal(elevation(...SAPPORO), 20);
  assert.equal(slope(...SAPPORO), 0);
  assert.equal(waterfront(...SAPPORO), 0);
  assert.equal(buildable(...SAPPORO), 1);

  // 10% east-west ramp (tanθ = 0.10)
  const ramp = new Float32Array(256 * 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      ramp[y * 256 + x] = 50 + (x - px) * pxM * 0.10;
    }
  }
  _setTileForTest(tx, ty, ramp);
  const s = slope(...SAPPORO);
  assert.ok(Math.abs(s - 0.10) < 1e-4, `expected ~0.10, got ${s}`);
  const b = buildable(...SAPPORO);
  assert.ok(b > 0.3 && b < 0.5, `expected moderate buildability for 10% slope, got ${b}`);

  // Ensure py wasn't unused
  assert.ok(py >= 0 && py < 256);
});

test('waterfront decays smoothly with distance from sea pixels', () => {
  _clearTilesForTest();
  const { tx, ty, px, py } = _tileCoordsForTest(...SAPPORO);
  const tile = new Float32Array(256 * 256).fill(10);
  // Make immediate east neighbor sea (1px away)
  tile[py * 256 + Math.min(255, px + 1)] = NaN;
  _setTileForTest(tx, ty, tile);
  assert.equal(waterfront(...SAPPORO, 0.6), 1);

  // Move sea pixel 3px away (~335m at 43°N, inside 600m radius)
  tile.fill(10);
  if (px + 3 < 256) {
    tile[py * 256 + (px + 3)] = NaN;
    const wf = waterfront(...SAPPORO, 0.6);
    assert.ok(wf > 0.3 && wf < 0.8, `expected mid waterfront at 3px, got ${wf}`);
  }
});

test('slope and waterfront work seamlessly across tile boundaries', () => {
  _clearTilesForTest();
  // Exact boundary between tx and tx+1 at z10: lon = (tx / 1024) * 360 - 180
  const tx = 914;
  const ty = 374;
  const lonJustWest = ((tx - 0.5 / 256) / 1024) * 360 - 180; // px = 255 in tile (tx - 1)
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + 0.5) / 1024))) * 180 / Math.PI;

  const westTile = new Float32Array(256 * 256).fill(10);
  const eastTile = 'sea';
  _setTileForTest(tx - 1, ty, westTile);
  _setTileForTest(tx, ty, eastTile);

  assert.equal(waterfront(lonJustWest, lat, 0.6), 1);
  assert.equal(slope(lonJustWest, lat), 0);
});

test('buildability pure function respects elevation and slope bounds', () => {
  assert.equal(buildability(10, 0.01), 1);
  assert.equal(buildability(300, 0.03), 1);
  assert.equal(buildability(1000, 0), 0);
  assert.equal(buildability(50, 0.18), 0);
  assert.equal(buildability(NaN, 0), 0);
  assert.equal(buildability(650, 0), 0.5);
  assert.ok(buildability(100, 0.10) > buildability(100, 0.15));
});
