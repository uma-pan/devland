import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { llToGrid } from '../js/model/grid.js';
import { computeNetworkState, updateEdgeEffectiveTimes } from '../js/sim/network.js';
import { computeAccessibility } from '../js/sim/access.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632]; // 苫小牧港

function offsetLL(base, dxKm, dyKm) {
  const [x, y] = toXY(base);
  return toLL([x + dxKm, y + dyKm]);
}

function seedFlat(lon, lat, radiusTiles = 2) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -radiusTiles; dx <= radiusTiles; dx++) {
    for (let dy = -radiusTiles; dy <= radiusTiles; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(15));
    }
  }
}

test('network Dijkstra computes shortest times across multimodal transfer links and BPR congestion', () => {
  seedFlat(...BASE, 3);
  const game = createGameState(region);
  const g = game.world.graph;

  // 港のすぐ近くに幹線道路を引き、鉄道駅へ接続 → 20km先の新拠点駅へ鉄道で結ぶ
  const pRoad0 = offsetLL(BASE, 0.2, 0.2);
  const pRoad1 = offsetLL(BASE, 0.2, 2.0);
  g.addEdgePath([pRoad0, pRoad1], 'arterial');

  const rail0 = offsetLL(BASE, 0.4, 2.0);
  const rail1 = offsetLL(BASE, 0.4, 22.0);
  const railEdge = g.addEdgePath([rail0, rail1], 'rail').edge;
  const stSouth = g.placeFacilityOnEdge(rail0, 'station', { snapKm: 0.5, name: '南駅' }).node;
  const stNorth = g.placeFacilityOnEdge(rail1, 'station', { snapKm: 0.5, name: '北駅' }).node;

  const net0 = computeNetworkState(g);
  const tRail0 = net0.travelTime('rail', stSouth.id, stNorth.id);
  // 20km at 120km/h => 10 minutes
  assert.ok(Math.abs(tRail0 - 10) < 0.3, `expected ~10min rail time, got ${tRail0}`);

  // 港から乗換リンク経由で北駅へ到達可能
  const tPortToNorth = net0.travelTime('multimodal', 'gw-tomakomai', stNorth.id);
  assert.ok(Number.isFinite(tPortToNorth) && tPortToNorth > tRail0 && tPortToNorth < 60, `unexpected multimodal time: ${tPortToNorth}`);

  // BPR 混雑率 1.5 を入れると実効所要時間が増大する
  for (const e of g.edges.values()) {
    if (e.mode === 'rail') e.congestion = 1.5;
  }
  updateEdgeEffectiveTimes(g);
  const netCong = computeNetworkState(g);
  const tRailCong = netCong.travelTime('rail', stSouth.id, stNorth.id);
  assert.ok(tRailCong > tRail0 * 1.5, `expected congested time > 1.5x free-flow: ${tRailCong} vs ${tRail0}`);
  assert.ok(railEdge.id);
});

test('two-tier accessibility propagates from gateway and stations to 250m cells with distance decay', () => {
  seedFlat(...BASE, 3);
  const game = createGameState(region);
  const { graph, mesh } = game.world;

  // 港近傍に幹線＋駅、10km北にもう1駅
  graph.addEdgePath([offsetLL(BASE, 0.2, 0.2), offsetLL(BASE, 0.2, 1.0)], 'arterial');
  graph.addEdgePath([offsetLL(BASE, 0.3, 1.0), offsetLL(BASE, 0.3, 11.0)], 'rail');
  graph.placeFacilityOnEdge(offsetLL(BASE, 0.3, 1.0), 'station', { snapKm: 0.5, name: '港駅' });
  graph.placeFacilityOnEdge(offsetLL(BASE, 0.3, 11.0), 'station', { snapKm: 0.5, name: '都心駅' });

  // 都心駅のすぐ近く、2km離れた場所、15km離れた孤立場所に250mセルを配置
  const nearLL = offsetLL(BASE, 0.5, 11.0);
  const midLL = offsetLL(BASE, 2.5, 11.0);
  const farLL = offsetLL(BASE, 25.0, 11.0);

  const [gx1, gy1] = llToGrid(...nearLL);
  const [gx2, gy2] = llToGrid(...midLL);
  const [gx3, gy3] = llToGrid(...farLL);
  mesh.setZone(gx1, gy1, 'R_HIGH');
  mesh.setZone(gx2, gy2, 'R_LOW');
  mesh.setZone(gx3, gy3, 'R_LOW');

  const net = computeNetworkState(graph);
  computeAccessibility(game.world, net);

  const cNear = mesh.get(gx1, gy1);
  const cMid = mesh.get(gx2, gy2);
  const cFar = mesh.get(gx3, gy3);

  for (const c of [cNear, cMid, cFar]) {
    assert.ok(Number.isFinite(c.access.job) && c.access.job >= 0 && c.access.job <= 1);
    assert.ok(Number.isFinite(c.access.market) && c.access.market >= 0 && c.access.market <= 1);
    assert.ok(Number.isFinite(c.access.freight) && c.access.freight >= 0 && c.access.freight <= 1);
  }
  assert.ok(cNear.access.job > cMid.access.job, `expected near(${cNear.access.job}) > mid(${cMid.access.job})`);
  assert.ok(cMid.access.job > cFar.access.job, `expected mid(${cMid.access.job}) > far(${cFar.access.job})`);
  assert.equal(cFar.access.job, 0);
  assert.ok(cNear.access.nearestRailNode !== null);
});
