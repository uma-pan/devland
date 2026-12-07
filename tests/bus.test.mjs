import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { busStopPositions, computeBusRoute, BUS_STOP_SPACING_KM } from '../js/model/bus.js';
import { computeTransportFinance } from '../js/sim/finance.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('バス停は約 400m 間隔、手動の追加・削除が効く', () => {
  const a = busStopPositions(2.0);
  assert.equal(a.length, Math.round(2 / BUS_STOP_SPACING_KM) + 1);
  assert.equal(a[0].s, 0);
  assert.equal(a[a.length - 1].s, 2);
  const b = busStopPositions(2.0, { removedStops: [0.8], extraStops: [1.1] });
  assert.ok(!b.some((x) => Math.abs(x.s - 0.8) < 1e-6));
  assert.ok(b.some((x) => Math.abs(x.s - 1.1) < 1e-6 && !x.auto));
  // 端は消せない
  assert.equal(busStopPositions(2.0, { removedStops: [0] })[0].s, 0);
});

function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  // 都心（東）に駅、西へ 4km の住宅地。鉄道は都心から北へ
  graph.addEdgePath([off(0, 0), off(1.8, 0), off(5, 0)], 'arterial');
  graph.addEdgePath([off(1.8, 0), off(1.8, 0.9)], 'arterial');
  graph.addEdgePath([off(5.1, 0.1), off(5.1, 8)], 'rail');
  graph.addEdgePath([off(5.25, 7.6), off(5.25, 8.4)], 'arterial');
  const sA = graph.placeFacilityOnEdge(off(5.1, 0.2), 'station', { name: '都心駅' }).node.id;
  const sB = graph.placeFacilityOnEdge(off(5.1, 8), 'station', { name: '北駅' }).node.id;
  game.world.transit.add({ name: '本線', stops: [sA, sB], tph: 8 });
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(1.8, 0.3), 0.6)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 8), 0.7)) mesh.setZone(gx, gy, 'O_HIGH');
  return { game, graph, sA, sB };
}

test('路線バスが駅へのフィーダーになり、鉄道利用と収入が増える', () => {
  const base = town();
  for (let m = 0; m < 24; m++) stepSimulation(base.game);
  const railNoBus = base.game.stats.modeShare.rail;

  const t = town();
  const { game, graph, sA } = t;
  const west = graph.findNearestNode(off(1.8, 0), 0.3, (n) => n.mode === 'road').node.id;
  const bus = game.world.transit.add({ name: 'バス', mode: 'bus', stops: [west, sA], tph: 6 });
  for (let m = 0; m < 24; m++) stepSimulation(game);
  assert.ok(bus.valid, 'バス経路が有効');
  assert.equal(bus.trainKind, 'bus');
  assert.ok(bus.route.busStops.length >= 7);
  assert.ok(bus.route.stations.includes(sA), '駅前を通る');
  assert.ok(graph.serviceLinks.length > 0, 'フィーダーリンクができる');
  assert.ok(bus.busRiders > 0, 'バスの利用者がいる');
  assert.ok(game.stats.modeShare.rail > railNoBus, `鉄道分担率が上がる ${railNoBus} → ${game.stats.modeShare.rail}`);
  const fin = computeTransportFinance(graph, game.world.transit);
  const row = fin.lines.find((l) => l.lineId === bus.id);
  assert.equal(row.mode, 'bus');
  assert.ok(row.revenue > 0 && row.trainCost > 0);
  assert.ok(game.world.stationOD.get(sA).access.bus > 0);

  // セーブ・ロードでバス系統（手動バス停を含む）が残る
  game.world.transit.update(bus.id, { extraStops: [1.23], removedStops: [0.8] });
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), region);
  const b2 = g2.world.transit.get(bus.id);
  assert.equal(b2.mode, 'bus');
  assert.deepEqual(b2.extraStops, [1.23]);
  assert.deepEqual(b2.removedStops, [0.8]);
  assert.ok(computeBusRoute(g2.world.graph, b2).valid);
});
