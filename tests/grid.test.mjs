import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, distKm } from '../js/geo.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import {
  MeshGrid,
  cellKey,
  parseCellKey,
  llToGrid,
  gridCenterLL,
  gridBoundsPoly,
  tazKey,
} from '../js/model/grid.js';

const SAPPORO = [141.35, 43.06];
setRefLat(43.2);

function seedFlatLandAround(lon, lat, elev = 20) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(elev));
    }
  }
}

test('grid coordinate conversion round-trips accurately and builds 250m polygons', () => {
  const [gx, gy] = llToGrid(...SAPPORO);
  const center = gridCenterLL(gx, gy);
  const [gx2, gy2] = llToGrid(...center);
  assert.equal(gx2, gx);
  assert.equal(gy2, gy);
  assert.deepEqual(parseCellKey(cellKey(gx, gy)), [gx, gy]);

  const poly = gridBoundsPoly(gx, gy);
  assert.equal(poly.length, 5);
  assert.deepEqual(poly[0], poly[4]);
  const widthKm = distKm(poly[0], poly[1]);
  const heightKm = distKm(poly[1], poly[2]);
  assert.ok(Math.abs(widthKm - 0.25) < 1e-6, `width ${widthKm}`);
  assert.ok(Math.abs(heightKm - 0.25) < 1e-6, `height ${heightKm}`);
});

test('setZone allows buildable land, rejects water/unbuildable, and prunes on clear', () => {
  seedFlatLandAround(...SAPPORO, 25);
  const grid = new MeshGrid();
  const [gx, gy] = llToGrid(...SAPPORO);

  assert.equal(grid.setZone(gx, gy, 'R_HIGH'), true);
  assert.equal(grid.size, 1);
  const cell = grid.get(gx, gy);
  assert.equal(cell.zone, 'R_HIGH');
  assert.equal(cell.terrain.isWater, false);
  assert.equal(cell.terrain.buildable, 1);

  // Clear zone prunes empty cell to keep map sparse
  assert.equal(grid.setZone(gx, gy, null), true);
  assert.equal(grid.size, 0);

  // Sea tile rejects zoning
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...SAPPORO);
  _setTileForTest(tx, ty, 'sea');
  assert.equal(grid.setZone(gx, gy, 'R_LOW'), false);
  assert.equal(grid.size, 0);

  // High mountain (>= 1000m) rejects zoning
  seedFlatLandAround(...SAPPORO, 1200);
  assert.equal(grid.setZone(gx, gy, 'C_LOW'), false);
  assert.equal(grid.size, 0);
});

test('cellsInRadius finds expected cells within circular brush', () => {
  seedFlatLandAround(...SAPPORO, 15);
  const grid = new MeshGrid();
  const cells = grid.cellsInRadius(SAPPORO, 0.5, { create: true });
  // Circle of radius 0.5km has area ~0.785 km^2 => ~12 cells of 0.0625 km^2
  assert.ok(cells.length >= 9 && cells.length <= 16, `unexpected cell count: ${cells.length}`);
  for (const c of cells) {
    assert.ok(distKm(SAPPORO, c.ll) <= 0.5 + 1e-6);
  }
});

test('aggregateToMacro rolls up 250m cells into 1km TAZ buckets accurately', () => {
  seedFlatLandAround(...SAPPORO, 20);
  const grid = new MeshGrid();
  const [gx, gy] = llToGrid(...SAPPORO);
  const baseGx = Math.floor(gx / 4) * 4;
  const baseGy = Math.floor(gy / 4) * 4;

  grid.setZone(baseGx, baseGy, 'R_HIGH');
  grid.setZone(baseGx + 1, baseGy, 'R_HIGH');
  grid.setZone(baseGx, baseGy + 1, 'C_HIGH');
  // Cell in adjacent TAZ
  grid.setZone(baseGx + 4, baseGy, 'O_HIGH');

  grid.get(baseGx, baseGy).pop = 1000;
  grid.get(baseGx, baseGy).dev = 0.5;
  grid.get(baseGx + 1, baseGy).pop = 1500;
  grid.get(baseGx + 1, baseGy).dev = 0.7;
  grid.get(baseGx, baseGy + 1).jobs.commercial = 800;
  grid.get(baseGx, baseGy + 1).dev = 0.6;
  grid.get(baseGx + 4, baseGy).jobs.office = 2000;
  grid.get(baseGx + 4, baseGy).dev = 0.8;

  const macro = grid.aggregateToMacro(4);
  assert.equal(macro.size, 2);

  const m0 = macro.get(tazKey(baseGx, baseGy, 4));
  assert.equal(m0.cellCount, 3);
  assert.equal(m0.pop, 2500);
  assert.equal(m0.jobs.commercial, 800);
  assert.equal(m0.dominantZone, 'R_HIGH');
  assert.ok(Math.abs(m0.avgDev - 0.6) < 1e-6);

  const m1 = macro.get(tazKey(baseGx + 4, baseGy, 4));
  assert.equal(m1.cellCount, 1);
  assert.equal(m1.jobs.office, 2000);
  assert.equal(m1.dominantZone, 'O_HIGH');
});

test('toGeoJSON and serialize/deserialize round-trip cleanly', () => {
  seedFlatLandAround(...SAPPORO, 20);
  const grid = new MeshGrid();
  const [gx, gy] = llToGrid(...SAPPORO);
  grid.setZone(gx, gy, 'O_HIGH');
  grid.get(gx, gy).dev = 0.42;

  const fine = grid.toGeoJSON({ macro: false });
  assert.equal(fine.type, 'FeatureCollection');
  assert.equal(fine.features.length, 1);
  assert.equal(fine.features[0].properties.z, 'O_HIGH');
  assert.equal(fine.features[0].properties.dev, 0.42);
  assert.equal(fine.features[0].geometry.type, 'Polygon');
  assert.equal(fine.features[0].geometry.coordinates[0].length, 5);

  const macro = grid.toGeoJSON({ macro: true });
  assert.equal(macro.features.length, 1);
  assert.equal(macro.features[0].properties.macro, true);

  const saved = grid.serialize();
  assert.deepEqual(saved, [[cellKey(gx, gy), 'O_HIGH', 0.42]]);

  const grid2 = new MeshGrid();
  grid2.deserialize(saved, { sample: true });
  assert.equal(grid2.size, 1);
  assert.equal(grid2.get(gx, gy).zone, 'O_HIGH');
  assert.equal(grid2.get(gx, gy).dev, 0.42);
});

test('toLocalStreetsGeoJSON generates denser urban grids as localRoadDensity grows and respects bbox', () => {
  seedFlatLandAround(...SAPPORO, 20);
  const grid = new MeshGrid();
  const [gx, gy] = llToGrid(...SAPPORO);
  grid.setZone(gx, gy, 'O_HIGH');
  const cell = grid.get(gx, gy);

  // 未成長時は生活道路なし
  cell.localRoadDensity = 0.05;
  assert.equal(grid.toLocalStreetsGeoJSON().features.length, 0);

  // 中密度成長で 2x2 (4本)、高密度成長で 3x3 (6本) の街区道路が生成される
  cell.localRoadDensity = 0.5;
  const mid = grid.toLocalStreetsGeoJSON();
  assert.equal(mid.features.length, 1);
  assert.equal(mid.features[0].geometry.coordinates.length, 4);

  cell.localRoadDensity = 0.85;
  const high = grid.toLocalStreetsGeoJSON();
  assert.equal(high.features[0].geometry.coordinates.length, 6);

  // 遠くの bbox を指定すると0件にフィルタリングされる
  const empty = grid.toLocalStreetsGeoJSON({ west: 144, east: 145, south: 43, north: 44 });
  assert.equal(empty.features.length, 0);
});

test('toBuildingsGeoJSON generates deterministic 2.5D buildings across zones, LODs, and growth', () => {
  seedFlatLandAround(...SAPPORO, 20);
  const grid = new MeshGrid();
  const [gx, gy] = llToGrid(...SAPPORO);

  // 未開発セル (dev < 0.04) には建物が出ない
  grid.setZone(gx, gy, 'O_HIGH');
  const officeCell = grid.get(gx, gy);
  officeCell.dev = 0.02;
  assert.equal(grid.toBuildingsGeoJSON().features.length, 0);

  // 成長途中で現れた建物の足元座標は、さらに dev が増えてもズレない
  officeCell.dev = 0.35;
  officeCell.landValue = 250000;
  const early = grid.toBuildingsGeoJSON(null, { detail: 'high' });
  assert.ok(early.features.length > 0);
  const earlyGroundCoords = new Set(
    early.features.filter((f) => f.properties.base === 0).map((f) => JSON.stringify(f.geometry.coordinates))
  );

  // 高成長・高地価の O_HIGH は2段セットバック高層ビル（base > 0 の上層タワー）を含む
  officeCell.dev = 0.95;
  officeCell.landValue = 1200000;
  const mature = grid.toBuildingsGeoJSON(null, { detail: 'high' });
  const matureRepeat = grid.toBuildingsGeoJSON(null, { detail: 'high' });
  assert.deepEqual(mature, matureRepeat, 'building generation must be deterministic');
  assert.ok(mature.features.length > early.features.length, 'more buildings form as dev grows');
  const matureGroundCoords = new Set(
    mature.features.filter((f) => f.properties.base === 0).map((f) => JSON.stringify(f.geometry.coordinates))
  );
  for (const c of earlyGroundCoords) {
    assert.ok(matureGroundCoords.has(c), 'existing building footprints stay anchored during growth');
  }
  const setbackTowers = mature.features.filter((f) => f.properties.base > 0 && f.properties.h > 85);
  assert.ok(setbackTowers.length > 0, 'high-value O_HIGH should produce 2-tier setback towers');

  // mid LOD は 1 セル 1 棟の軽量シルエット
  const midLod = grid.toBuildingsGeoJSON(null, { detail: 'mid' });
  assert.equal(midLod.features.length, 1);
  assert.equal(midLod.features[0].properties.base, 0);
  assert.ok(midLod.features[0].properties.h > 80);

  // 低密度住宅 R_LOW は小粒な低層住宅群（h < 20m）を複数生成する
  grid.setZone(gx + 1, gy, 'R_LOW');
  const resCell = grid.get(gx + 1, gy);
  resCell.dev = 0.9;
  const all = grid.toBuildingsGeoJSON(null, { detail: 'high' });
  const houses = all.features.filter((f) => f.properties.z === 'R_LOW');
  assert.ok(houses.length >= 10, `expected >= 10 houses, got ${houses.length}`);
  for (const h of houses) {
    assert.ok(h.properties.h > 4 && h.properties.h < 20, `unexpected house height ${h.properties.h}`);
  }

  // 遠くの bbox を指定するとフィルタリングされる
  const far = grid.toBuildingsGeoJSON({ west: 144, east: 145, south: 43, north: 44 }, { detail: 'high' });
  assert.equal(far.features.length, 0);
});

