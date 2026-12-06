import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const ORIGIN = [141.635, 42.632]; // 苫小牧港

function offsetLL(base, dxKm, dyKm) {
  const [x, y] = toXY(base);
  return toLL([x + dxKm, y + dyKm]);
}

function seedFlat(lon, lat, radius = 2, elev = 18) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(elev));
    }
  }
}

test('StreetNetwork sprouts tier-2 collectors and tier-3 local streets progressively from arterials and ports', () => {
  seedFlat(...ORIGIN, 2);
  const game = createGameState(region);
  const { graph, mesh, streets } = game.world;

  // 港から北東方向（斜め）に主要幹線道路を1本引く
  const p0 = offsetLL(ORIGIN, 0.1, 0.1);
  const p1 = offsetLL(ORIGIN, 1.4, 1.1);
  graph.addEdgePath([p0, p1], 'arterial');

  // 幹線沿いに高密度商業・業務・住宅をゾーニング
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.7, 0.6), 0.75)) {
    mesh.setZone(gx, gy, 'O_HIGH');
  }

  assert.equal(streets.segmentCount, 0);
  const c1 = streets.step(game.world);
  assert.ok(c1 > 0, 'first step should sprout initial collector segments');
  const countAfter1 = streets.segmentCount;

  for (let i = 0; i < 8; i++) streets.step(game.world);
  assert.ok(streets.segmentCount > countAfter1 + 20, `streets should keep growing organically (got ${streets.segmentCount})`);

  const tier2 = streets.segments.filter((s) => s.tier === 2);
  const tier3 = streets.segments.filter((s) => s.tier === 3);
  assert.ok(tier2.length > 0, 'should contain tier-2 collector streets');
  assert.ok(tier3.length > 0, 'should branch tier-3 local streets');

  // 街路が届いたセルは streetReach === 1 になる
  let reached = 0;
  for (const cell of mesh.cells.values()) {
    if (cell.streetReach >= 0.99) reached++;
  }
  assert.ok(reached >= 5, `expected >= 5 cells directly reached by streets, got ${reached}`);

  // GeoJSON フィルタ（minTier: 2 は補助幹線のみ）
  const onlyT2 = streets.toGeoJSON(null, { minTier: 2 });
  assert.equal(onlyT2.features.length, tier2.length);
});

test('StreetNetwork avoids water tiles when sprouting near coastline', () => {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...ORIGIN);
  // 北側は陸地、南側タイル（ty + 1）は海にする
  for (let dx = -1; dx <= 1; dx++) {
    _setTileForTest(tx + dx, ty - 1, new Float32Array(256 * 256).fill(15));
    _setTileForTest(tx + dx, ty, new Float32Array(256 * 256).fill(15));
    _setTileForTest(tx + dx, ty + 1, 'sea');
  }

  const game = createGameState(region);
  const { graph, mesh, streets } = game.world;
  const p0 = offsetLL(ORIGIN, -0.4, 0.2);
  const p1 = offsetLL(ORIGIN, 0.6, 0.2);
  graph.addEdgePath([p0, p1], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.1, 0.1), 0.7)) {
    mesh.setZone(gx, gy, 'R_LOW');
  }

  for (let i = 0; i < 12; i++) streets.step(game.world);
  assert.ok(streets.segmentCount > 10);

  for (const s of streets.segments) {
    const tMid = sampleTerrain(...toLL([s.mx, s.my]));
    const tEnd = sampleTerrain(...toLL([s.x1, s.y1]));
    if (tMid) assert.equal(tMid.isWater, false, 'street midpoint must not enter sea');
    if (tEnd) assert.equal(tEnd.isWater, false, 'street endpoint must not enter sea');
  }
});

test('StreetNetwork generates roadside-aligned 2.5D buildings and round-trips through v3 serialize/deserialize', () => {
  seedFlat(...ORIGIN, 2);
  const game = createGameState(region);
  const { graph, mesh, streets } = game.world;

  graph.addEdgePath([offsetLL(ORIGIN, 0.1, 0.1), offsetLL(ORIGIN, 1.1, 0.8)], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.4, 0.3), 0.55)) {
    mesh.setZone(gx, gy, 'R_HIGH');
  }
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.85, 0.65), 0.45)) {
    mesh.setZone(gx, gy, 'C_HIGH');
  }

  for (let m = 0; m < 18; m++) stepSimulation(game);
  assert.ok(streets.segmentCount > 15, `expected sprouted streets, got ${streets.segmentCount}`);

  const { fc, coveredCells } = streets.toRoadsideBuildingsGeoJSON(mesh, null);
  assert.ok(fc.features.length > 10, `expected roadside 2.5D buildings, got ${fc.features.length}`);
  assert.ok(coveredCells.size > 0);
  for (const f of fc.features) {
    assert.equal(f.geometry.type, 'Polygon');
    const ring = f.geometry.coordinates[0];
    assert.equal(ring.length, 5);
    assert.ok(f.properties.h > 5);
    assert.match(f.properties.color, /^#[0-9a-f]{6}$/i, `invalid building color: ${f.properties.color}`);
    // GeoJSON 外周リングは反時計回り（正の符号付き面積）でないと MapLibre 3D 法線が反転する
    let area2 = 0;
    for (let i = 0; i < 4; i++) {
      area2 += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    }
    assert.ok(area2 > 0, `building polygon must be CCW (area2=${area2})`);
  }

  // セーブ・ロード往復で街路網が保持される
  const saved = serializeGame(game);
  const restored = deserializeGame(saved, { sampleTerrain: true });
  assert.equal(restored.world.streets.segmentCount, streets.segmentCount);
  assert.equal(restored.world.streets.nodeCount, streets.nodeCount);

  // ゾーニングを全解除すると pruneUnzoned で生活街路もクリーンに消える
  mesh.clear();
  restored.world.streets.pruneUnzoned(mesh);
  assert.equal(restored.world.streets.segmentCount, 0);
});

test('StreetNetwork keeps Urban Control / Agricultural zone (A) sparse compared to residential zones', () => {
  seedFlat(...ORIGIN, 2);

  function buildScenario(zone) {
    const game = createGameState(region);
    const { graph, mesh, streets } = game.world;
    graph.addEdgePath([offsetLL(ORIGIN, 0.1, 0.1), offsetLL(ORIGIN, 2.0, 1.2)], 'arterial');
    for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(ORIGIN, 1.0, 0.65), 1.0)) {
      mesh.setZone(gx, gy, zone);
    }
    for (let i = 0; i < 12; i++) streets.step(game.world);
    return streets.segmentCount;
  }

  const urbanCount = buildScenario('R_LOW');
  const agriCount = buildScenario('A');
  assert.ok(urbanCount >= 25, `expected dense urban streets, got ${urbanCount}`);
  assert.ok(agriCount >= 6, `expected rural farm roads to form in zone A, got ${agriCount}`);
  assert.ok(agriCount <= Math.max(18, urbanCount * 0.45), `expected sparser farm roads in zone A (got ${agriCount} vs urban ${urbanCount})`);
});
