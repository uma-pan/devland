import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { normalizeFareSystem, tripFare, zoneOf, zonesCrossed, fareTable, DEFAULT_FARE_SYSTEM } from '../js/model/fares.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('対キロ制：初乗り区間までは初乗り運賃、その先は距離で加算', () => {
  const f = normalizeFareSystem({ type: 'distance', base: 150, baseKm: 3, perKm: 16 });
  assert.equal(tripFare(f, { km: 2 }), 150);
  assert.equal(tripFare(f, { km: 13 }), 150 + 160);
  // 乗継割引なしだと乗り換えのたびに初乗りが加わる
  const g = normalizeFareSystem({ ...f, transferDiscount: 0 });
  assert.equal(tripFare(g, { km: 13, transfers: 1 }), 310 + 150);
  const h = normalizeFareSystem({ ...f, transferDiscount: 0.5 });
  assert.equal(tripFare(h, { km: 13, transfers: 2 }), 310 + 150);
});

test('ゾーン制・均一制', () => {
  const z = normalizeFareSystem({ type: 'zone', zoneBase: 180, zoneStep: 90, ringKm: 5 });
  assert.equal(zoneOf(z, 0), 1);
  assert.equal(zoneOf(z, 7), 2);
  assert.equal(zoneOf(z, 999), z.maxZones);
  assert.equal(zonesCrossed(1, 3), 3);
  assert.equal(tripFare(z, { zones: 3 }), 360);
  const fl = normalizeFareSystem({ type: 'flat', flat: 230 });
  assert.equal(tripFare(fl, { km: 1 }), tripFare(fl, { km: 40 }));
  assert.equal(fareTable(fl).length, 5);
  // 不正値は既定値・範囲に丸める
  const n = normalizeFareSystem({ type: 'x', base: -5, perKm: 1e9 });
  assert.equal(n.type, DEFAULT_FARE_SYSTEM.type);
  assert.equal(n.base, 0);
  assert.equal(n.perKm, 80);
});

function commuterTown(fareSystem) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(1.8, 0), off(5, 0)], 'arterial');
  graph.addEdgePath([off(5.1, 0.1), off(5.1, 10)], 'rail');
  graph.addEdgePath([off(5.25, 9.6), off(5.25, 10.4)], 'arterial');
  const sA = graph.placeFacilityOnEdge(off(5.1, 0.2), 'station', { name: '都心駅' }).node.id;
  const sB = graph.placeFacilityOnEdge(off(5.1, 10), 'station', { name: '郊外駅' }).node.id;
  game.world.transit.add({ name: '本線', stops: [sA, sB], tph: 8 });
  if (fareSystem) game.world.transit.setFareSystem(fareSystem);
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 10), 0.7)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 0.4), 0.6)) mesh.setZone(gx, gy, 'O_HIGH');
  for (let m = 0; m < 24; m++) stepSimulation(game);
  return game;
}

test('長距離通勤では均一制が安く、鉄道の利用が増える。運賃体系は保存される', () => {
  const dist = commuterTown(null);
  const flat = commuterTown({ type: 'flat', flat: 150 });
  assert.ok(dist.stats.fares.trips > 0);
  assert.ok(flat.stats.fares.avgFare < dist.stats.fares.avgFare, `${flat.stats.fares.avgFare} < ${dist.stats.fares.avgFare}`);
  assert.ok(flat.stats.modeShare.rail > dist.stats.modeShare.rail, `${flat.stats.modeShare.rail} > ${dist.stats.modeShare.rail}`);
  assert.ok(flat.world.graph.fareScale < dist.world.graph.fareScale);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(flat))), region);
  assert.equal(g2.world.transit.fareSystem.type, 'flat');
  assert.equal(g2.world.transit.fareSystem.flat, 150);
});
