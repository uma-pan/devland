import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { computeTransportFinance } from '../js/sim/finance.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);

function seedAround(ll) {
  const { tx, ty } = _tileCoordsForTest(...ll);
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
}

function twoPorts(withFerry) {
  _clearTilesForTest();
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  const A = graph.getNode('gw-tomakomai'), H = graph.getNode('gw-hakodate');
  seedAround(A.ll); seedAround(H.ll);
  const near = (n, dx, dy) => toLL([n.xy[0] + dx, n.xy[1] + dy]);
  graph.addEdgePath([near(A, 0, 0), near(A, 1.5, 0)], 'arterial');
  graph.addEdgePath([near(H, 0, 0), near(H, 1.5, 0)], 'arterial');
  for (const [gx, gy] of mesh.gridCoordsInRadius(near(A, 1.2, 0.3), 0.6)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(near(H, 1.2, 0.3), 0.6)) mesh.setZone(gx, gy, 'C_HIGH');
  const line = withFerry ? game.world.transit.add({ name: '航路', mode: 'ferry', stops: [A.id, H.id], tph: 1, stock: 'hydrofoil' }) : null;
  for (let m = 0; m < 24; m++) stepSimulation(game);
  return { game, graph, line, A, H };
}

test('フェリー航路：港どうしを結び、乗船客・運賃収入が出る', () => {
  const { game, graph, line, A, H } = twoPorts(true);
  assert.ok(line.valid);
  assert.equal(line.trainKind, 'ferry');
  assert.equal(line.stockId, 'hydrofoil');
  const dist = Math.hypot(A.xy[0] - H.xy[0], A.xy[1] - H.xy[1]);
  assert.ok(line.route.lengthKm > dist && line.route.lengthKm < dist * 1.3);
  assert.ok(Math.abs(line.route.timeMin - (line.route.lengthKm / 70) * 60) < 1);
  assert.ok(graph.serviceLinks.some((l) => l.ferry === line.id));
  assert.ok(line.ferryRiders > 0, `乗船客 ${line.ferryRiders}`);
  const fin = computeTransportFinance(graph, game.world.transit);
  const row = fin.lines.find((l) => l.lineId === line.id);
  assert.equal(row.mode, 'ferry');
  assert.ok(row.revenue > 0 && row.trainCost > 0);
  // 港以外は停泊地にできない
  const bad = game.world.transit.add({ name: 'x', mode: 'ferry', stops: [A.id, [...graph.nodes.values()].find((n) => n.kind === 'junction').id] });
  stepSimulation(game);
  assert.equal(bad.valid, false);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), region);
  assert.equal(g2.world.transit.get(line.id).mode, 'ferry');
});
