import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import {
  createGameState,
  serializeGame,
  deserializeGame,
  computeBasicStats,
} from '../js/model/world.js';
import { llToGrid } from '../js/model/grid.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);

function seedFlat(lon, lat) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(20));
    }
  }
}

test('createGameState initializes minimal gateway ports in InfraGraph and empty MeshGrid', () => {
  const g = createGameState(region);
  assert.equal(g.world.mesh.size, 0);
  assert.equal(g.world.graph.nodes.size, 3);
  assert.equal(g.world.graph.edges.size, 0);
  assert.equal(g.world.graph.getNode('gw-tomakomai').fixed, true);
  assert.equal(g.world.graph.getNode('gw-otaru').name, '小樽港');
  assert.equal(g.world.graph.getNode('gw-hakodate').name, '函館港');
});

test('serializeGame / deserializeGame round-trip preserves graph, mesh cells, and upkeep', () => {
  const origin = [141.35, 43.06];
  seedFlat(...origin);
  const g = createGameState(region);

  const [x, y] = toXY(origin);
  const p2 = toLL([x + 6, y]);
  g.world.graph.addEdgePath([origin, p2], 'rail');
  g.world.graph.placeFacilityOnEdge(toLL([x + 3, y]), 'station', { name: '札幌駅' });

  const [gx, gy] = llToGrid(...origin);
  g.world.mesh.setZone(gx, gy, 'O_HIGH');
  g.world.mesh.get(gx, gy).dev = 0.5;
  g.money -= 1e10;
  g.monthIndex = 12;

  const statsBefore = computeBasicStats(g.world);
  assert.ok(statsBefore.upkeep > 0);

  const serialized = serializeGame(g);
  const restored = deserializeGame(serialized, { sampleTerrain: true });
  assert.equal(restored.monthIndex, 12);
  assert.equal(restored.money, g.money);
  assert.equal(restored.world.graph.nodes.size, g.world.graph.nodes.size);
  assert.equal(restored.world.graph.edges.size, g.world.graph.edges.size);
  assert.equal(restored.world.mesh.size, 1);
  assert.equal(restored.world.mesh.get(gx, gy).zone, 'O_HIGH');
  assert.equal(restored.world.mesh.get(gx, gy).dev, 0.5);

  const statsAfter = computeBasicStats(restored.world);
  assert.equal(statsAfter.upkeep, statsBefore.upkeep);
});

test('v3 serialize -> deserialize -> recomputeDerivedState restores live stats without advancing month or money', async () => {
  const { stepSimulation, recomputeDerivedState } = await import('../js/sim/step.js');
  const origin = [141.635, 42.632];
  seedFlat(...origin);
  const g = createGameState(region);
  const [x, y] = toXY(origin);

  g.world.graph.addEdgePath([toLL([x + 0.2, y + 0.2]), toLL([x + 0.2, y + 5.2])], 'arterial');
  g.world.graph.addEdgePath([toLL([x + 0.4, y + 0.3]), toLL([x + 0.4, y + 5.3])], 'rail');
  g.world.graph.placeFacilityOnEdge(toLL([x + 0.4, y + 0.3]), 'station', { snapKm: 0.6, name: '港駅' });
  g.world.graph.placeFacilityOnEdge(toLL([x + 0.4, y + 5.3]), 'station', { snapKm: 0.6, name: '新駅' });
  for (const [gx, gy] of g.world.mesh.gridCoordsInRadius(toLL([x + 0.5, y + 0.5]), 0.6)) g.world.mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of g.world.mesh.gridCoordsInRadius(toLL([x + 0.5, y + 5.3]), 0.6)) g.world.mesh.setZone(gx, gy, 'O_HIGH');

  for (let m = 0; m < 24; m++) stepSimulation(g);
  const saved = serializeGame(g);
  const restored = deserializeGame(saved, { sampleTerrain: true });
  recomputeDerivedState(restored);

  assert.equal(restored.monthIndex, g.monthIndex);
  assert.equal(restored.money, Math.round(g.money));
  assert.equal(restored.history.length, g.history.length);
  assert.ok(restored.stats.pop > 0 && Math.abs(restored.stats.pop - g.stats.pop) / g.stats.pop < 0.02);
  assert.ok(restored.stats.gdp > 0);
});
