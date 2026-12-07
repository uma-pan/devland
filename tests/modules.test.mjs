import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame, computeWorldUpkeep } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { computeNetworkState } from '../js/sim/network.js';
import { computeServiceCoverage } from '../js/model/services.js';
import { MODULES, modulesFor, moduleCapMult, moduleAccessMult } from '../js/model/modules.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('置き場所ごとの候補と倍率', () => {
  assert.deepEqual(modulesFor('station'), ['station_building', 'bus_terminal', 'bike_parking']);
  assert.ok(modulesFor('airport').includes('runway2'));
  assert.equal(moduleCapMult({ modules: ['runway2'] }), MODULES.runway2.capMult);
  assert.ok(Math.abs(moduleAccessMult({ modules: ['bus_terminal', 'bike_parking'] }) - 0.75 * 0.88) < 1e-9);
});

function commuterTown() {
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
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 10), 1.2)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 0.4), 0.6)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  return { game, sA, sB };
}

test('駅前バスターミナル・駐輪場で鉄道が選ばれ、駅ビルで雇用と地価が増える。保存される', () => {
  const a = commuterTown();
  const b = commuterTown();
  const g = b.game.world.graph;
  g.setModule(b.sB, 'bus_terminal', true);
  g.setModule(b.sB, 'bike_parking', true);
  g.setModule(b.sA, 'station_building', true);
  assert.equal(g.setModule(b.sA, 'runway2', true), null, '駅に滑走路は付けられない');
  for (let m = 0; m < 24; m++) { stepSimulation(a.game); stepSimulation(b.game); }
  assert.ok(b.game.stats.modeShare.rail > a.game.stats.modeShare.rail, `${a.game.stats.modeShare.rail} → ${b.game.stats.modeShare.rail}`);
  assert.ok(b.game.stats.jobsBySector.commercial >= a.game.stats.jobsBySector.commercial + 500);
  const lvNear = (gm, sid) => { const cs = [...gm.world.mesh.cells.values()].filter((c) => c.access.nearestRailNode === sid && c.zone); return cs.reduce((s, c) => s + c.landValue, 0) / Math.max(1, cs.length); };
  assert.ok(lvNear(b.game, b.sA) > lvNear(a.game, a.sA), '駅ビルで地価');
  const up = MODULES.bus_terminal.upkeep + MODULES.bike_parking.upkeep + MODULES.station_building.upkeep;
  assert.ok(computeWorldUpkeep(b.game.world) - computeWorldUpkeep(a.game.world) >= up - 1);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(b.game))), region);
  assert.deepEqual(g2.world.graph.getNode(b.sB).modules, ['bus_terminal', 'bike_parking']);
});

test('空港の第2滑走路で容量 1.6 倍、病棟増築で医療の定員が増える', () => {
  const { game } = commuterTown();
  const ap = game.world.graph.addNode({ kind: 'airport', ll: off(2, 3), name: '空港' });
  const cap0 = ap.capacity;
  game.world.graph.setModule(ap.id, 'runway2', true);
  assert.equal(ap.capacity, cap0 * 1.6);
  game.world.graph.setNodeLevel(ap.id, 2);
  assert.equal(ap.capacity, cap0 * 2 * 1.6, 'レベルと掛け合わせる');
  const h = game.world.buildings.add({ kind: 'hospital', ll: off(5.6, 9.6) });
  for (const c of game.world.mesh.cells.values()) if (c.zone) c.pop = 4000;
  const net = computeNetworkState(game.world.graph);
  const s0 = computeServiceCoverage(game.world, net);
  game.world.buildings.setModule(h.id, 'hospital_ward', true);
  const s1 = computeServiceCoverage(game.world, net);
  assert.ok(Math.abs(s1.health.capacity - s0.health.capacity * 1.6) < 2);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), region);
  assert.deepEqual(g2.world.buildings.get(h.id).modules, ['hospital_ward']);
  assert.equal(g2.world.graph.getNode(ap.id).capacity, ap.capacity);
});
