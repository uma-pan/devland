import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { stepBuildingLevel, statusOf, distressPressure, targetLevel, levelTaxMult } from '../js/model/buildingLevel.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('段階：地価とサービスが揃うと 6 か月ごとに 1 段ずつ上がる', () => {
  const cell = { dev: 0.9, landValue: 600000, svcCov: 1, svc: { education: 1 } };
  assert.equal(targetLevel(cell), 5);
  for (let m = 0; m < 5; m++) stepBuildingLevel(cell, 'R', 10);
  assert.equal(cell.blv, 1);
  stepBuildingLevel(cell, 'R', 10);
  assert.equal(cell.blv, 2);
  for (let m = 0; m < 30; m++) stepBuildingLevel(cell, 'R', 10);
  assert.equal(cell.blv, 5);
  assert.ok(levelTaxMult(cell) > levelTaxMult({ blv: 1 }));
  assert.equal(cell.bst, 0);
});

test('衰退：高税率で 警告 → 空き家 → 廃墟、税を戻すと回復する', () => {
  assert.equal(distressPressure({ dev: 0.5 }, 'R', 10).total, 0);
  assert.ok(distressPressure({ dev: 0.8, svcCov: 0 }, 'R', 10).svc > 0, '高密度でサービスなし');
  assert.equal(statusOf(0.8, 3), 3, '廃墟はすぐには戻らない');
  const cell = { dev: 0.5, landValue: 50000, svcCov: 0.5 };
  const seen = new Set();
  for (let m = 0; m < 24; m++) seen.add(stepBuildingLevel(cell, 'R', 20));
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
  assert.equal(cell.distressCause, 'tax');
  for (let m = 0; m < 24; m++) stepBuildingLevel(cell, 'R', 10);
  assert.equal(cell.bst, 0);
});

function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(4, 0), off(8, 0)], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(1, 0.4), 1.0)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(7, 0.4), 0.8)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  return game;
}

test('高すぎる住民税で住宅地に空き家・廃墟が出て人口が減る。段階と衰退は保存される', () => {
  const base = town();
  const taxed = town();
  for (let m = 0; m < 24; m++) { stepSimulation(base); stepSimulation(taxed); }
  taxed.policy.tax.R = 22;
  for (let m = 0; m < 24; m++) { stepSimulation(base); stepSimulation(taxed); }
  const b = taxed.stats.buildings;
  assert.ok(b.abandoned + b.vacant > 0, JSON.stringify(b));
  assert.ok(taxed.stats.pop < base.stats.pop * 0.8, `${taxed.stats.pop} < ${base.stats.pop}`);
  assert.equal(base.stats.buildings.abandoned, 0);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(taxed))), region);
  const abandoned = [...g2.world.mesh.cells.values()].filter((c) => c.bst === 3).length;
  assert.equal(abandoned, b.abandoned);
});
