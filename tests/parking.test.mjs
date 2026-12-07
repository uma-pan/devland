import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { cellParkingSpaces, parkingShortPen } from '../js/model/parking.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('都心は駐車台数が少なく、不足の不効用は 1 倍を超えてから', () => {
  const cbd = cellParkingSpaces({ zone: 'O_HIGH', pop: 0, jobs: { office: 1000 } });
  const sub = cellParkingSpaces({ zone: 'C_LOW', pop: 0, jobs: { commercial: 1000 } });
  assert.ok(cbd < sub / 3);
  assert.equal(parkingShortPen(0.8), 0);
  assert.ok(parkingShortPen(2) > 0.5);
});

// 郊外の住宅地から 10km 先の業務地区へ、鉄道と幹線道路が並ぶ
function commuterTown(garages = 0) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(1.8, 0), off(5, 0)], 'arterial');
  graph.addEdgePath([off(5, 0), off(5.25, 5), off(5.25, 10.4)], 'arterial');
  graph.addEdgePath([off(5.1, 0.1), off(5.1, 10)], 'rail');
  const sA = graph.placeFacilityOnEdge(off(5.1, 0.2), 'station', { name: '都心駅' }).node.id;
  const sB = graph.placeFacilityOnEdge(off(5.1, 10), 'station', { name: '郊外駅' }).node.id;
  game.world.transit.add({ name: '本線', stops: [sA, sB], tph: 8 });
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 10), 0.8)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 0.4), 0.6)) mesh.setZone(gx, gy, 'O_HIGH');
  for (let i = 0; i < garages; i++) game.world.buildings.add({ kind: 'parking_garage', ll: off(5.5 + (i % 3) * 0.15, 0.1 + Math.floor(i / 3) * 0.15) });
  for (let m = 0; m < 24; m++) stepSimulation(game);
  return game;
}

test('都心の駐車場不足で鉄道が選ばれ、立体駐車場を建てると車が増える', () => {
  const base = commuterTown(0);
  const built = commuterTown(9);
  assert.ok(base.stats.parking.short > 0, JSON.stringify(base.stats.parking));
  assert.ok(base.stats.parking.worstRatio > 1);
  const cbd = [...base.world.mesh.cells.values()].find((c) => c.zone === 'O_HIGH' && c.parkRatio > 0);
  assert.ok(cbd && cbd.parkRatio > 1, `都心セル ${cbd?.parkRatio}`);
  const capSum = (g) => [...g.world.graph.nodes.values()].reduce((a, n) => a + (n.parkCap || 0), 0);
  assert.ok(capSum(built) > capSum(base) + 9 * 1200, `容量 ${capSum(base)} → ${capSum(built)}`);
  assert.ok(built.stats.modeShare.road > base.stats.modeShare.road, `自動車 ${base.stats.modeShare.road} → ${built.stats.modeShare.road}`);
  assert.ok(built.stats.modeShare.rail < base.stats.modeShare.rail);
});
