import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { applyTransitService } from '../js/model/lines.js';
import { trainsNeeded } from '../js/model/operations.js';
import { lineTrainCost } from '../js/sim/finance.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
function seed() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
}
// 20km の直線（160km/h）に 5 駅
function corridor({ speed = 160 } = {}) {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(20, 0)], 'rail', { maxSpeedKmh: speed });
  const st = [0, 5, 10, 15, 20].map((x, i) => g.placeFacilityOnEdge(off(x, 0), 'station', { name: `S${i}` }).node.id);
  return { game, g, st };
}

test('車種：特急形は 160km/h 区間で近郊形より速く、気動車は遅い', () => {
  const { game, st } = corridor();
  const t = game.world.transit;
  const a = t.add({ stops: [st[0], st[4]], stock: 'suburban' });
  const b = t.add({ stops: [st[0], st[4]], stock: 'ltd', svcType: 'ltd' });
  const c = t.add({ stops: [st[0], st[4]], stock: 'dmu' });
  applyTransitService(game.world);
  assert.ok(b.route.baseTimeMin < a.route.baseTimeMin, `特急 ${b.route.baseTimeMin} < 近郊 ${a.route.baseTimeMin}`);
  assert.ok(c.route.baseTimeMin > a.route.baseTimeMin);
  assert.equal(b.route.stations.length, 2, '特急は選んだ駅だけ');
  assert.ok(lineTrainCost(b) > 0);
  // 特急料金：運賃倍率に上乗せされる
  const e = game.world.graph.getEdge(b.route.edgeIds[0]);
  assert.ok(e.fareMult > 1);
});

test('新幹線の線路に在来線の車種を指定しても既定の車種で走る', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(30, 0)], 'shinkansen');
  const s0 = g.placeFacilityOnEdge(off(0, 0), 'shinkansen_station', { name: 'A' }).node.id;
  const s1 = g.placeFacilityOnEdge(off(30, 0), 'shinkansen_station', { name: 'B' }).node.id;
  const l = game.world.transit.add({ stops: [s0, s1], stock: 'commuter' });
  applyTransitService(game.world);
  assert.equal(l.stockOk, false);
  assert.equal(l.stockId, 'shinkansen');
});

test('終点の折り返し能力を超えた本数は走れない（駅を大きくすると解消）', () => {
  const { game, g, st } = corridor();
  const t = game.world.transit;
  const a = t.add({ stops: [st[0], st[2]], tph: 10 });
  const b = t.add({ stops: [st[0], st[4]], tph: 10 });
  applyTransitService(game.world);
  assert.ok(a.turnFactor < 1 && a.turnLimit.nodeId === st[0], 'S0 で 20本 > 12本');
  assert.ok(a.effTph < 10);
  g.setNodeLevel(st[0], 2);
  applyTransitService(game.world);
  assert.equal(a.turnFactor, 1);
});

test('環状運転：最初と最後が同じ駅なら折り返さず、両方向分の編成が要る', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(4, 0)], 'rail');
  g.addEdgePath([off(4, 0), off(4, 4)], 'rail');
  g.addEdgePath([off(4, 4), off(0, 4)], 'rail');
  g.addEdgePath([off(0, 4), off(0, 0)], 'rail');
  const ids = [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y], i) => g.placeFacilityOnEdge(off(x, y), 'station', { name: `R${i}` }).node.id);
  const l = game.world.transit.add({ stops: [...ids, ids[0]], tph: 12 });
  applyTransitService(game.world);
  assert.ok(l.valid && l.loop);
  assert.equal(l.turnFactor, 1, '環状は折り返し制約を受けない');
  assert.equal(l.route.stations.length, 4, '始発駅を二重に数えない');
  assert.ok(Math.abs(l.route.lengthKm - 16) < 0.1);
  assert.ok(trainsNeeded(l) >= 2);
});

test('追い越し：待避線のない区間では特急が各停に詰まり、島式 2 面 4 線の駅で解消する', () => {
  const { game, g, st } = corridor();
  const t = game.world.transit;
  const loc = t.add({ stops: [st[0], st[4]], tph: 6, stock: 'commuter' });
  const ltd = t.add({ stops: [st[0], st[4]], tph: 2, stock: 'ltd', svcType: 'ltd' });
  g.setNodeLevel(st[0], 2); g.setNodeLevel(st[4], 2);
  applyTransitService(game.world);
  assert.ok(ltd.passDelayMin > 1, `特急の遅れ ${ltd.passDelayMin}`);
  assert.equal(loc.passDelayMin, 0);
  const d0 = ltd.passDelayMin;
  g.setNodeLevel(st[2], 2);
  applyTransitService(game.world);
  assert.ok(ltd.passDelayMin < d0 * 0.8, `中間駅に待避線：${d0} → ${ltd.passDelayMin}`);
  // 遅れは線路の所要時間にも反映される
  const e = g.getEdge(ltd.route.edgeIds[0]);
  assert.ok(e.lineDelayMin > 0);
});

test('車種・種別・料金券はセーブに残り、旧セーブ（指定なし）は従来どおり', () => {
  const { game, st } = corridor();
  const t = game.world.transit;
  t.add({ stops: [st[0], st[4]], stock: 'ltd', svcType: 'ltd', surcharge: 0.8 });
  t.add({ stops: [st[0], st[2], st[4]], express: true });
  const restored = deserializeGame(serializeGame(game), { sampleTerrain: false });
  const [a, b] = restored.world.transit.all();
  assert.equal(a.stock, 'ltd');
  assert.equal(a.svcType, 'ltd');
  assert.equal(a.surcharge, 0.8);
  assert.equal(b.svcType, 'rapid');
  assert.equal(b.stock, undefined);
});
