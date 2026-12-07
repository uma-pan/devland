import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { computeUtilities, cellUtilityDemand, utilityGrowthMult, UTILITY_TYPES, POWER_IMPORT_YEN_PER_MW_YEAR } from '../js/model/utilities.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('需要の原単位と成長倍率', () => {
  const d = cellUtilityDemand({ pop: 1000, jobs: { industry: 100 } });
  assert.ok(Math.abs(d.power - (800 + 400) / 1000) < 1e-9);
  assert.equal(d.water, 300 + 50);
  assert.ok(Math.abs(d.sewage - 315) < 1e-9);
  assert.equal(utilityGrowthMult(1), 1);
  assert.ok(Math.abs(utilityGrowthMult(0.9) - 0.75) < 1e-9);
  assert.equal(utilityGrowthMult(0.5), 0);
});

function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(4, 0), off(8, 0)], 'arterial');
  graph.addEdgePath([off(4, -3), off(4, 0), off(4, 3)], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(1, 0.4), 1.4)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(7, 0.4), 1.0)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  for (const [i, k] of ['clinic', 'school', 'fire_station', 'police_box', 'hospital', 'high_school', 'police_station'].entries()) game.world.buildings.add({ kind: k, ll: off(0.2 + i * 0.4, -0.25) });
  return game;
}

test('施設なしでは不足で成長が止まり、施設か電力購入で解消する', () => {
  const none = town();
  const built = town();
  ['power_plant', 'water_plant', 'sewage_plant', 'incinerator'].forEach((kind, i) => built.world.buildings.add({ kind, ll: off(3 + i * 0.5, -0.4) }));
  for (let m = 0; m < 48; m++) { stepSimulation(none); stepSimulation(built); }
  const u = none.world.utilities;
  assert.ok(u.short.length > 0, '施設なしは不足');
  assert.ok(u.growthMult < 1);
  assert.ok(none.stats.pop < 75000, `頭打ち ${none.stats.pop}`);
  assert.equal(built.world.utilities.short.length, 0);
  assert.equal(built.world.utilities.power.facilities, 1);
  assert.ok(built.stats.pop > none.stats.pop * 1.1, `${built.stats.pop} > ${none.stats.pop}`);

  // 電力だけ足りない状態で域外購入をすると、不足分の費用がかかる
  const w = computeUtilities({ mesh: none.world.mesh, buildings: { all: () => none.world.buildings.all().concat([{ kind: 'water_plant' }, { kind: 'sewage_plant' }, { kind: 'incinerator' }]) } }, { importPower: true });
  if (w.power.demand > w.power.supply) {
    assert.ok(w.power.imported > 0);
    assert.equal(w.power.ratio, 1);
    assert.equal(w.importCost, Math.round(w.power.imported * POWER_IMPORT_YEN_PER_MW_YEAR));
  }
  assert.equal(w.power.supply, UTILITY_TYPES.power.base);
});

test('電力の域外購入：成長は止まらないが費用がかかる', () => {
  const g = town();
  ['water_plant', 'sewage_plant', 'incinerator'].forEach((kind, i) => g.world.buildings.add({ kind, ll: off(3 + i * 0.5, -0.4) }));
  g.policy.flags.power_import = true;
  for (let m = 0; m < 48; m++) stepSimulation(g);
  assert.equal(g.world.utilities.short.length, 0);
  assert.ok(g.world.utilities.power.imported > 0);
  assert.ok(g.stats.utilityImportCost > 0);
  assert.ok(g.stats.policyCost >= g.stats.utilityImportCost);
});
