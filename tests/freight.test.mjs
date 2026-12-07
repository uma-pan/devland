import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame, computeWorldUpkeep } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { freightVolume, FREIGHT_YARD_UPKEEP } from '../js/model/freight.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('貨物量：工業と農業の従業者から', () => {
  assert.equal(freightVolume({ industry: 100, agriculture: 100 }), 95);
});

// 東端に工業地帯、40km 西に苫小牧港（地域の玄関口）。並行する線路の両端に駅
function corridor(withFreight) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 8; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(10, 0), off(20, 0), off(30, 0), off(40, 0)], 'arterial');
  graph.addEdgePath([off(0.5, -0.8), off(20, -0.8), off(40, -0.8)], 'rail');
  const sA = graph.placeFacilityOnEdge(off(1, -0.8), 'station', { name: '工業駅' }).node;
  const sB = graph.placeFacilityOnEdge(off(39.5, -0.8), 'station', { name: '港駅' }).node;
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(39, 0.6), 1.0)) mesh.setZone(gx, gy, 'I_HEAVY');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(36.8, 0.6), 0.9)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  if (withFreight) {
    graph.setFreightYard(sA.id, true);
    graph.setFreightYard(sB.id, true);
    game.world.transit.add({ name: '貨物線', stops: [sA.id, sB.id], stock: 'freight', tph: 2, tphOff: 2 });
  }
  return game;
}
const roadFreight = (g) => [...g.world.graph.edges.values()].filter((e) => e.mode === 'road' && e.lengthKm > 2).reduce((a, e) => a + (e.flowFreight || 0) * e.lengthKm, 0);

test('貨物列車があるとトラックが減り、貨物の運賃収入が入る。旅客は乗せない', () => {
  const road = corridor(false);
  const rail = corridor(true);
  for (let m = 0; m < 24; m++) { stepSimulation(road); stepSimulation(rail); }
  assert.ok(road.stats.freight.total > 0, '貨物が発生する');
  assert.equal(road.stats.freight.rail, 0);
  assert.ok(rail.stats.freight.share > 0.2, `鉄道分担 ${rail.stats.freight.share}`);
  assert.ok(roadFreight(rail) < roadFreight(road) * 0.85, `トラック台km ${roadFreight(rail)} < ${roadFreight(road)}`);
  const row = rail.lines.find((l) => l.mode === 'freight');
  assert.ok(row && row.revenue > 0 && row.freightVol > 0, JSON.stringify(row && { rev: row.revenue, vol: row.freightVol }));
  assert.equal(row.riders, 0);
  const line = rail.world.transit.all()[0];
  assert.ok(line.freightVolDay <= line.freightCapDay + 1e-6);
  // 貨物列車は線路の本数を使うが、旅客の運行本数には入らない
  const e = rail.world.graph.getEdge(line.route.edgeIds[0]);
  assert.ok(e.freightTph > 0 && e.peakTph > 0);
  assert.equal(e.serviceTph, 0);
  // 貨物ホームの維持費と保存
  assert.ok(computeWorldUpkeep(rail.world) - computeWorldUpkeep(road.world) >= 2 * FREIGHT_YARD_UPKEEP - 1);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(rail))), region);
  assert.equal([...g2.world.graph.nodes.values()].filter((n) => n.freightYard).length, 2);
});

test('輸送力を超える貨物は鉄道に載らない', () => {
  const g = corridor(true);
  const line = g.world.transit.all()[0];
  g.world.transit.update(line.id, { tph: 1, tphOff: 1, consist: 0.5 });
  for (let m = 0; m < 12; m++) stepSimulation(g);
  const l = g.world.transit.all()[0];
  assert.ok(l.freightCapDay > 0);
  assert.ok(l.freightVolDay <= l.freightCapDay + 1e-6, `${l.freightVolDay} ≤ ${l.freightCapDay}`);
});

test('物流拠点が港より近ければ、貨物はそこへ向かう', () => {
  const g = corridor(false);
  const b = g.world.buildings.add({ kind: 'logistics', ll: off(30.5, 0.3) });
  for (let m = 0; m < 12; m++) stepSimulation(g);
  assert.ok(b.freightIn > 0, `物流拠点 ${b.freightIn}`);
});
