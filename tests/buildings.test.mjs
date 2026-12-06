import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { MESH_ZONES } from '../js/config/constants.js';
import { SPECIAL_BUILDING_LIST } from '../js/config/buildings.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { llToGrid } from '../js/model/grid.js';
import { stepSimulation } from '../js/sim/step.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const ORIGIN = [141.635, 42.632];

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

function signedArea2(ring) {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return a;
}

function hexChroma(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b);
}

test('all special 2.5D buildings emit valid CCW multi-part polygons and vibrant hex colors', () => {
  const game = createGameState(region);
  const { buildings } = game.world;

  SPECIAL_BUILDING_LIST.forEach((def, idx) => {
    assert.match(def.accent, /^#[0-9a-f]{6}$/i, `invalid accent color on ${def.id}`);
    const ll = offsetLL(ORIGIN, idx * 0.6, 0.4);
    const created = buildings.add({ kind: def.id, ll, name: `テスト${def.suffix}` });
    assert.ok(created, `failed to add ${def.id}`);
  });
  assert.equal(buildings.size, SPECIAL_BUILDING_LIST.length);
  assert.ok(buildings.size >= 20, `expected >= 20 unique buildings, got ${buildings.size}`);

  const fc = buildings.toGeoJSON();
  assert.ok(fc.features.length >= 100, `expected rich multi-part models (>=100 parts), got ${fc.features.length}`);
  const maxChromaByKind = new Map();
  for (const f of fc.features) {
    assert.equal(f.geometry.type, 'Polygon');
    const ring = f.geometry.coordinates[0];
    assert.ok(ring.length >= 5);
    assert.ok(signedArea2(ring) > 0, `building ${f.properties.kind} part must be CCW`);
    assert.match(f.properties.color, /^#[0-9a-f]{6}$/i, `invalid color on ${f.properties.kind}`);
    assert.ok(f.properties.h > f.properties.base, `h (${f.properties.h}) must exceed base (${f.properties.base})`);
    const c = hexChroma(f.properties.color);
    maxChromaByKind.set(f.properties.kind, Math.max(maxChromaByKind.get(f.properties.kind) || 0, c));
  }
  for (const def of SPECIAL_BUILDING_LIST) {
    const chroma = maxChromaByKind.get(def.id) || 0;
    assert.ok(chroma >= 28, `building ${def.id} should have visibly colored parts (max chroma=${chroma})`);
  }
});

test('special buildings apply distance-decayed aura effects, boost simulation GDP/landValue, and round-trip in v3 saves', () => {
  seedFlat(...ORIGIN, 2);

  // 建物なしのベースライン
  const baseGame = createGameState(region);
  baseGame.world.graph.addEdgePath([offsetLL(ORIGIN, 0.1, 0.1), offsetLL(ORIGIN, 1.0, 0.8)], 'arterial');
  for (const [gx, gy] of baseGame.world.mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.5, 0.4), 0.55)) {
    baseGame.world.mesh.setZone(gx, gy, 'O_HIGH');
  }
  for (let m = 0; m < 10; m++) stepSimulation(baseGame);

  // タワー＋大公園＋大学を建てた都市
  const boosted = createGameState(region);
  boosted.world.graph.addEdgePath([offsetLL(ORIGIN, 0.1, 0.1), offsetLL(ORIGIN, 1.0, 0.8)], 'arterial');
  for (const [gx, gy] of boosted.world.mesh.gridCoordsInRadius(offsetLL(ORIGIN, 0.5, 0.4), 0.55)) {
    boosted.world.mesh.setZone(gx, gy, 'O_HIGH');
  }
  const parkLL = offsetLL(ORIGIN, 0.45, 0.4);
  const towerLL = offsetLL(ORIGIN, 0.8, 0.5);
  boosted.world.buildings.add({ kind: 'park', ll: parkLL, name: '苫小牧総合公園' });
  boosted.world.buildings.add({ kind: 'landmark_tower', ll: towerLL, name: '苫小牧タワー' });
  for (let m = 0; m < 10; m++) stepSimulation(boosted);

  assert.ok(boosted.stats.gdp > baseGame.stats.gdp, 'special buildings should raise regional GDP');
  assert.ok(boosted.stats.jobs > baseGame.stats.jobs, 'special buildings should add facility jobs');

  // 公園直近では公害軽減と地価上昇が効き、遠方では0になる
  const nearFx = boosted.world.buildings.evaluateAt(toXY(parkLL));
  assert.ok(nearFx.landValueBoost > 0.25);
  assert.ok(nearFx.pollutionDelta < -0.3);
  const farFx = boosted.world.buildings.evaluateAt(toXY(offsetLL(ORIGIN, 25, 25)));
  assert.equal(farFx.landValueBoost, 0);

  // 特別建物の敷地内にはプロシージャル建物が重複生成されない
  assert.equal(boosted.world.buildings.isInsideFootprint(...toXY(parkLL)), true);

  // v3 セーブ・ロード往復
  const saved = serializeGame(boosted);
  const restored = deserializeGame(saved, { sampleTerrain: true });
  assert.equal(restored.world.buildings.size, 2);
  assert.equal(restored.world.buildings.all()[0].name, '苫小牧総合公園');
});

test('Japanese 8-district zoning enforces strict height caps (e.g. 12m in 低層住居専用地域, 45m in 中高層)', () => {
  seedFlat(...ORIGIN, 1);
  const game = createGameState(region);
  const { mesh } = game.world;
  const [gx, gy] = llToGrid(...ORIGIN);

  mesh.setZone(gx, gy, 'R_LOW');
  const lowCell = mesh.get(gx, gy);
  lowCell.dev = 1.0;
  lowCell.landValue = 2000000; // 超高地価でも低層住居専用地域は12m上限を守る

  mesh.setZone(gx + 1, gy, 'R_HIGH');
  const midCell = mesh.get(gx + 1, gy);
  midCell.dev = 1.0;
  midCell.landValue = 2000000;

  const fc = mesh.toBuildingsGeoJSON(null, { detail: 'high' });
  const lowBlds = fc.features.filter((f) => f.properties.z === 'R_LOW');
  const midBlds = fc.features.filter((f) => f.properties.z === 'R_HIGH');
  assert.ok(lowBlds.length > 0 && midBlds.length > 0);
  for (const b of lowBlds) assert.ok(b.properties.h <= MESH_ZONES.R_LOW.maxHeightM + 0.05, `R_LOW exceeded 12m: ${b.properties.h}`);
  for (const b of midBlds) assert.ok(b.properties.h <= MESH_ZONES.R_HIGH.maxHeightM + 0.05, `R_HIGH exceeded 45m: ${b.properties.h}`);
});

test('procedural 2.5D zoned buildings exhibit varied colors, roof/tower multi-parts, and skyline height diversity', () => {
  seedFlat(...ORIGIN, 2);
  const game = createGameState(region);
  const { mesh } = game.world;
  const [gx, gy] = llToGrid(...ORIGIN);

  const zones = ['R_LOW', 'R_HIGH', 'C_LOW', 'C_HIGH', 'O_HIGH', 'I_LIGHT', 'I_HEAVY'];
  zones.forEach((z, i) => {
    mesh.setZone(gx + i, gy, z);
    const c = mesh.get(gx + i, gy);
    c.dev = 0.92;
    c.landValue = z === 'O_HIGH' ? 1200000 : 350000;
  });

  // 非ユニークなゾーニング建物は白〜淡いオフホワイト基調に統一されつつ、形状・屋根段差・高さの多様性を保つこと
  const fc = mesh.toBuildingsGeoJSON(null, { detail: 'high' });
  const colors = new Set(fc.features.map((f) => f.properties.color));
  assert.ok(colors.size >= 4, `expected subtle white/light-neutral shading variety (>=4), got ${colors.size}`);
  for (const hex of colors) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    assert.ok(r >= 210 && g >= 215 && b >= 220, `expected architectural white/pale-neutral color, got ${hex}`);
  }

  const multiParts = fc.features.filter((f) => f.properties.base > 0);
  assert.ok(multiParts.length >= 15, `expected roofs/setbacks/towers with base > 0, got ${multiParts.length}`);

  const rLowParts = fc.features.filter((f) => f.properties.z === 'R_LOW');
  assert.ok(rLowParts.some((f) => f.properties.base > 0), 'expected 2-tier roofed houses in R_LOW');

  // 商業地域は低層〜超高層まで幅広い高さ分散を持つこと
  const oHeights = fc.features.filter((f) => f.properties.z === 'O_HIGH').map((f) => f.properties.h);
  const spread = Math.max(...oHeights) - Math.min(...oHeights);
  assert.ok(spread >= 80, `expected strong O_HIGH skyline height spread (>=80m), got ${spread}`);

  // すべての用途地域で maxHeightM を厳守すること
  for (const f of fc.features) {
    const cap = MESH_ZONES[f.properties.z].maxHeightM;
    assert.ok(f.properties.h <= cap + 0.05, `${f.properties.z} exceeded height cap ${cap}m: ${f.properties.h}`);
  }
});

test('buildHubBuildingsGeoJSON emits multi-part 2.5D architecture and clears existing procedural buildings under airports, ports, and special buildings', async () => {
  const { buildHubBuildingsGeoJSON, isInsideHubFootprint } = await import('../js/model/buildings.js');
  seedFlat(...ORIGIN, 2);
  const game = createGameState(region);
  const { graph: g, mesh, buildings } = game.world;
  const apLL = offsetLL(ORIGIN, 1.0, 1.0);
  const [agx, agy] = llToGrid(...apLL);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      mesh.setZone(agx + dx, agy + dy, 'R_LOW');
      const c = mesh.get(agx + dx, agy + dy);
      if (c) c.dev = 0.9;
    }
  }

  const before = mesh.toBuildingsGeoJSON(null, { detail: 'high', buildings, graph: g });
  const ap = g.addNode({ kind: 'airport', ll: apLL, name: '新千歳空港' });
  const after = mesh.toBuildingsGeoJSON(null, { detail: 'high', buildings, graph: g });

  assert.ok(after.features.length < before.features.length, `expected airport to clear procedural buildings (${after.features.length} vs ${before.features.length})`);
  // 空港敷地内にプロシージャル建物の中心が1棟も残っていないこと
  for (const f of after.features) {
    const ring = f.geometry.coordinates[0];
    const cx = (ring[0][0] + ring[2][0]) * 0.5;
    const cy = (ring[0][1] + ring[2][1]) * 0.5;
    const [x, y] = toXY([cx, cy]);
    assert.equal(isInsideHubFootprint(g, x, y, 0), false, 'procedural building should not overlap airport footprint');
  }

  const fc = buildHubBuildingsGeoJSON(g);
  const portParts = fc.features.filter((f) => f.properties.kind === 'port');
  const airportParts = fc.features.filter((f) => f.properties.nodeId === ap.id);

  assert.ok(portParts.length >= 20, `expected rich multi-part 2.5D port models, got ${portParts.length}`);
  assert.ok(airportParts.length >= 15, `expected rich multi-part 2.5D airport model, got ${airportParts.length}`);
  assert.ok(airportParts.some((f) => f.properties.h >= 60), 'airport should include a tall ATC control tower');
  assert.ok(portParts.some((f) => f.properties.h >= 40), 'port should include tall gantry cranes');
  for (const f of fc.features) {
    assert.ok(f.properties.h > f.properties.base, `invalid extrusion height: ${f.properties.h} <= ${f.properties.base}`);
    assert.ok(/^#[0-9a-f]{6}$/i.test(f.properties.color), `invalid hex color: ${f.properties.color}`);
  }
});



test('airport footprint and models follow the node angle; angle survives save', async () => {
  const { InfraGraph, normAngle } = await import('../js/model/graph.js');
  const { isInsideHubFootprint, buildHubBuildingsGeoJSON } = await import('../js/model/buildings.js');
  const { toXY: xy } = await import('../js/geo.js');
  const g = new InfraGraph();
  const n = g.addNode({ kind: 'airport', ll: [141.6, 42.7], name: 'A', angle: 90 });
  const [cx, cy] = xy(n.ll);
  // 90°回すと滑走路は南北向き：北0.35kmは敷地内、東0.35kmは敷地外
  assert.equal(isInsideHubFootprint(g, cx, cy + 0.35, 0), true);
  assert.equal(isInsideHubFootprint(g, cx + 0.35, cy, 0), false);
  const back = new InfraGraph();
  back.deserialize(JSON.parse(JSON.stringify(g.serialize())));
  assert.equal([...back.nodes.values()][0].angle, 90);
  assert.ok(buildHubBuildingsGeoJSON(back).features.length > 5);
  assert.equal(normAngle(195), -165);
  assert.equal(normAngle(370), 10);
  assert.equal(normAngle(-100), -100);
});

test('special buildings snap to the nearest road facing it, and unconnected ones get half effect', async () => {
  const { snapBuildingToRoad, buildingRoadAccess, buildingHalfKm } = await import('../js/model/roadSnap.js');
  const { createGameState: cgs } = await import('../js/model/world.js');
  const game = cgs(getRegion('hokkaido'), { difficulty: 'easy' });
  const g = game.world.graph;
  const base = toXY([141.635, 42.632]);
  const L = (dx, dy) => toLL([base[0] + dx, base[1] + dy]);
  g.addEdgePath([L(0, 0), L(2, 0)], 'arterial');
  const kind = SPECIAL_BUILDING_LIST[0].id || SPECIAL_BUILDING_LIST[0].kind;
  const half = buildingHalfKm(kind);
  // 道路の北 0.25km にカーソル → 道路沿い（北側）に吸着し、正面（−y）が南の道路を向く
  const s = snapBuildingToRoad(game.world, L(1, 0.25), kind);
  assert.ok(s, 'snapped');
  const c = toXY(s.ll);
  assert.ok(Math.abs(c[0] - (base[0] + 1)) < 1e-6);
  assert.ok(Math.abs(c[1] - base[1] - half - 0.012) < 1e-3, `offset ${c[1] - base[1]}`);
  assert.ok(Math.abs(s.angle) < 0.1 || Math.abs(Math.abs(s.angle) - 360) < 0.1, `angle ${s.angle}`);
  // 南側なら 180° 回る
  const s2 = snapBuildingToRoad(game.world, L(1, -0.25), kind);
  assert.ok(Math.abs(Math.abs(s2.angle) - 180) < 0.1, `angle ${s2.angle}`);
  // 遠すぎれば吸着しない
  assert.equal(snapBuildingToRoad(game.world, L(1, 3), kind), null);
  const bs = game.world.buildings;
  const near = bs.add({ kind, ll: s.ll, angle: s.angle });
  const far = bs.add({ kind, ll: L(1, 3) });
  bs.updateRoadAccess(game.world);
  assert.equal(near.connected, true);
  assert.equal(far.connected, false);
  assert.equal(buildingRoadAccess(game.world, far).connected, false);
  const full = bs.evaluateAt(toXY(s.ll));
  const fx = bs.evaluateAt(toXY(L(1, 3)));
  if (full.landValueBoost > 0) assert.ok(fx.landValueBoost < full.landValueBoost);
  const back = new (bs.constructor)();
  back.deserialize(JSON.parse(JSON.stringify(bs.serialize())));
  assert.equal(back.get(near.id).angle, near.angle);
});
