import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { computeNetworkState } from '../js/sim/network.js';
import { computeServiceCoverage, reachWeight, serviceDevCap, BASE_COVERAGE } from '../js/model/services.js';
import { sampleTerrain } from '../js/terrain.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('到達圏：時間内は 1、1.5 倍まで徐々に 0', () => {
  assert.equal(reachWeight(5, 10), 1);
  assert.equal(reachWeight(10, 10), 1);
  assert.ok(Math.abs(reachWeight(12.5, 10) - 0.5) < 1e-9);
  assert.equal(reachWeight(16, 10), 0);
  assert.equal(serviceDevCap({ svcCov: 0 }), 0.45 + 0.55 * BASE_COVERAGE);
  assert.equal(serviceDevCap({ svcCov: 1 }), 1);
});

// 東西 12km の幹線沿いに住宅地。西端に診療所
function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(3, 0), off(6, 0), off(9, 0), off(12, 0)], 'arterial');
  for (const x of [1, 6, 11]) for (const [gx, gy] of mesh.gridCoordsInRadius(off(x, 0.4), 0.5)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  return game;
}

test('施設の近くはカバーされ、遠い地区・定員超過はカバー率が下がる', () => {
  const game = town();
  const { world } = game;
  for (const c of world.mesh.cells.values()) if (c.zone) { c.pop = 300; c.dev = 0.5; }
  world.buildings.add({ kind: 'clinic', ll: off(1, 0.15) });
  const net = computeNetworkState(world.graph);
  const sum = computeServiceCoverage(world, net);
  const near = world.mesh.cells.get([...world.mesh.cells.keys()].find((k) => { const c = world.mesh.cells.get(k); return c.zone && Math.hypot(c.xy[0] - off2(1)[0], c.xy[1] - off2(1)[1]) < 0.3; }));
  const far = [...world.mesh.cells.values()].find((c) => c.zone && c.xy[0] - B[0] > 10.5);
  assert.ok(near.svc.health > 0.5, `近い ${near.svc.health}`);
  assert.equal(far.svc.health, 0, '12km 先は 10 分圏外');
  assert.equal(far.svc.fire, 0);
  assert.equal(sum.health.facilities, 1);
  assert.ok(sum.health.share > 0 && sum.health.share < 1);
  // 定員を大きく超えるとカバー率が下がる
  for (const c of world.mesh.cells.values()) if (c.zone) c.pop = 3000;
  computeServiceCoverage(world, net);
  const b = world.buildings.all()[0];
  assert.ok(b.svcLoad > 1, `負荷 ${b.svcLoad}`);
  assert.ok(near.svc.health <= 1 / b.svcLoad + 0.006, `${near.svc.health} vs ${1 / b.svcLoad}`);
});
const off2 = (x) => toXY(off(x, 0.4));

test('サービスを置くと住宅地が高密度化し、満足度が上がる', () => {
  const plain = town();
  for (let m = 0; m < 36; m++) stepSimulation(plain);
  const served = town();
  for (const x of [1, 6, 11]) {
    served.world.buildings.add({ kind: 'clinic', ll: off(x, -0.25) });
    served.world.buildings.add({ kind: 'school', ll: off(x + 0.3, -0.25) });
    served.world.buildings.add({ kind: 'fire_station', ll: off(x - 0.3, -0.25) });
    served.world.buildings.add({ kind: 'police_box', ll: off(x + 0.5, -0.2) });
  }
  for (let m = 0; m < 36; m++) stepSimulation(served);
  assert.ok(served.world.services.overall > 0.6, `カバー率 ${served.world.services.overall}`);
  assert.ok(plain.world.services.overall === 0);
  const maxDev = (g) => Math.max(...[...g.world.mesh.cells.values()].filter((c) => c.zone).map((c) => c.dev));
  assert.ok(maxDev(plain) <= serviceDevCap({ svcCov: 0 }) + 1e-9, `施設なしは開発度に上限 ${maxDev(plain)}`);
  assert.ok(served.stats.pop > plain.stats.pop, `人口 ${plain.stats.pop} → ${served.stats.pop}`);
  assert.ok(served.satisfaction.parts.services > plain.satisfaction.parts.services);
});
