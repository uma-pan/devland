import test from 'node:test';
import assert from 'node:assert/strict';
import { railCrowdMult, updateEdgeEffectiveTimes, CROWD_START } from '../js/sim/network.js';
import { OD_MIN_SHARE } from '../js/sim/traffic.js';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';

test('乗車率 70% までは体感時間が延びず、超えると単調に延びる', () => {
  assert.equal(railCrowdMult(0), 1);
  assert.equal(railCrowdMult(CROWD_START), 1);
  let prev = 1;
  for (const r of [0.8, 1, 1.2, 1.5, 2, 3, 5]) {
    const m = railCrowdMult(r);
    assert.ok(m > prev || (r > 3 && m === prev), `r=${r}`);
    prev = m;
  }
  assert.ok(railCrowdMult(1) > 1.1 && railCrowdMult(1) < 1.2);
  assert.ok(railCrowdMult(2) > 2 && railCrowdMult(2) < 3);
});

test('混んだ線路は実効所要時間が延び、道路は BPR のまま', () => {
  const edges = new Map([
    ['a', { id: 'a', mode: 'rail', freeFlowTimeMin: 10, congestion: 0.5 }],
    ['b', { id: 'b', mode: 'rail', freeFlowTimeMin: 10, congestion: 1.5 }],
    ['c', { id: 'c', mode: 'road', freeFlowTimeMin: 10, congestion: 1.0 }],
  ]);
  updateEdgeEffectiveTimes({ edges });
  assert.equal(edges.get('a').effectiveTimeMin, 10);
  assert.ok(edges.get('b').effectiveTimeMin > 15);
  assert.ok(Math.abs(edges.get('c').effectiveTimeMin - 11.5) < 1e-9);
  assert.ok(OD_MIN_SHARE > 0 && OD_MIN_SHARE < 0.01);
});

test('街路到達度の差分更新は全セル再計算と一致する', () => {
  const region = getRegion('hokkaido');
  setRefLat(region.refLat);
  const BASE = [141.635, 42.632];
  const B = toXY(BASE);
  const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(6, 0)], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(3, 0.5), 1.5)) mesh.setZone(gx, gy, 'R_HIGH');
  for (let m = 0; m < 10; m++) stepSimulation(game);
  // 途中で塗り足しても正しく反映される
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5, 1.5), 0.6)) mesh.setZone(gx, gy, 'C_HIGH');
  for (let m = 0; m < 10; m++) stepSimulation(game);
  const diff = [...mesh.cells.values()].map((c) => c.streetReach);
  game.world.streets._reachFull = true;
  game.world.streets.applyStreetReachToMesh(mesh, graph);
  const full = [...mesh.cells.values()].map((c) => c.streetReach);
  assert.deepEqual(diff, full);
  assert.ok(full.some((v) => v > 0));
});
