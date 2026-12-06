import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { llToGrid } from '../js/model/grid.js';
import { computeNetworkState, updateEdgeEffectiveTimes } from '../js/sim/network.js';
import { computeAccessibility } from '../js/sim/access.js';
import { autoGenerateLines } from '../js/model/lines.js';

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

test('100-turn headless simulation grows population, establishes land-value gradient, and stays NaN-free', async () => {
  const { stepSimulation } = await import('../js/sim/step.js');
  seedFlat(...BASE, 3);
  const game = createGameState(region);
  const { graph, mesh } = game.world;

  // 苫小牧港から幹線道路と鉄道を北へ10km敷設し、2駅配置
  graph.addEdgePath([offsetLL(BASE, 0.2, 0.2), offsetLL(BASE, 0.2, 2.0)], 'arterial');
  graph.addEdgePath([offsetLL(BASE, 0.4, 2.0), offsetLL(BASE, 0.4, 12.0)], 'rail');
  graph.placeFacilityOnEdge(offsetLL(BASE, 0.4, 2.0), 'station', { snapKm: 0.5, name: '苫小牧駅' });
  graph.placeFacilityOnEdge(offsetLL(BASE, 0.4, 12.0), 'station', { snapKm: 0.5, name: '新都心駅' });
  autoGenerateLines(game.world);

  // 駅近に商業・オフィス・高密度住宅、やや離れた位置に低密度住宅、港近くに軽工業をゾーニング
  const paintBlock = (center, radiusKm, zone) => {
    for (const [gx, gy] of mesh.gridCoordsInRadius(center, radiusKm)) {
      mesh.setZone(gx, gy, zone);
    }
  };
  paintBlock(offsetLL(BASE, 0.5, 12.0), 0.6, 'O_HIGH');
  paintBlock(offsetLL(BASE, 1.3, 12.0), 0.6, 'C_HIGH');
  paintBlock(offsetLL(BASE, 0.5, 2.5), 0.9, 'R_HIGH');
  paintBlock(offsetLL(BASE, 2.4, 2.5), 0.7, 'R_LOW');
  paintBlock(offsetLL(BASE, 0.9, 0.7), 0.6, 'I_LIGHT');

  const [nearGx, nearGy] = llToGrid(...offsetLL(BASE, 0.5, 2.5));
  const [farGx, farGy] = llToGrid(...offsetLL(BASE, 2.4, 2.5));

  for (let m = 0; m < 100; m++) {
    stepSimulation(game);
    assert.ok(Number.isFinite(game.money), `non-finite money at month ${m}`);
    assert.ok(Number.isFinite(game.stats.pop) && game.stats.pop >= 0, `invalid pop at month ${m}`);
    assert.ok(Number.isFinite(game.stats.tax) && game.stats.tax >= 0, `invalid tax at month ${m}`);
    for (const cell of mesh.cells.values()) {
      assert.ok(Number.isFinite(cell.dev) && cell.dev >= 0 && cell.dev <= 1, `invalid dev at ${cell.key}`);
      assert.ok(Number.isFinite(cell.landValue) && cell.landValue > 0, `invalid landValue at ${cell.key}`);
      assert.ok(Number.isFinite(cell.pop) && cell.pop >= 0, `invalid cell pop at ${cell.key}`);
    }
  }

  assert.equal(game.monthIndex, 100);
  assert.ok(game.stats.pop > 15000, `expected substantial population growth after 100 months, got ${game.stats.pop}`);
  assert.ok(game.stats.jobs > 10000, `expected substantial jobs growth after 100 months, got ${game.stats.jobs}`);
  assert.ok(game.stats.tax > 0, `expected positive tax revenue, got ${game.stats.tax}`);

  const cNear = mesh.get(nearGx, nearGy);
  const cFar = mesh.get(farGx, farGy);
  assert.ok(
    cNear.landValue > cFar.landValue * 1.3,
    `expected station-adjacent land value (${cNear.landValue}) > suburban (${cFar.landValue})`,
  );
});

test('100-turn OD logit mode share, edge flow assignment, and BPR congestion stay stable and sum to 1', async () => {
  const { stepSimulation } = await import('../js/sim/step.js');
  seedFlat(...BASE, 3);
  const game = createGameState(region);
  const { graph, mesh } = game.world;

  // 住宅エリア（南）とオフィス・商業エリア（北12km）を在来線＋主要幹線の両方で接続
  graph.addEdgePath([offsetLL(BASE, 0.2, 0.2), offsetLL(BASE, 0.2, 12.2)], 'arterial');
  graph.addEdgePath([offsetLL(BASE, 0.4, 0.4), offsetLL(BASE, 0.4, 12.4)], 'rail');
  const stSouth = graph.placeFacilityOnEdge(offsetLL(BASE, 0.4, 0.4), 'station', { snapKm: 0.6, name: '南駅' }).node;
  const stNorth = graph.placeFacilityOnEdge(offsetLL(BASE, 0.4, 12.4), 'station', { snapKm: 0.6, name: '北CBD駅' }).node;
  autoGenerateLines(game.world);

  // 南駅周辺に高密度住宅、北CBD駅周辺にオフィス＋商業、港近くに工業をゾーニング
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(BASE, 0.5, 0.6), 1.0)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(BASE, 0.5, 12.4), 0.9)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(BASE, 1.2, 12.4), 0.6)) mesh.setZone(gx, gy, 'C_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(offsetLL(BASE, 1.0, 0.3), 0.5)) mesh.setZone(gx, gy, 'I_LIGHT');

  let lastRes = null;
  for (let m = 0; m < 100; m++) {
    lastRes = stepSimulation(game);
    const ms = game.stats.modeShare;
    const sum = (ms.rail || 0) + (ms.shinkansen || 0) + (ms.road || 0) + (ms.walk || 0);
    assert.ok(Math.abs(sum - 1) < 1e-6, `modeShare sum != 1 at month ${m}: ${sum}`);
    for (const e of graph.edges.values()) {
      assert.ok(Number.isFinite(e.flowPassenger) && e.flowPassenger >= 0);
      assert.ok(Number.isFinite(e.congestion) && e.congestion >= 0 && e.congestion <= 3);
      assert.ok(Number.isFinite(e.effectiveTimeMin) && e.effectiveTimeMin > 0);
    }
  }

  assert.ok(lastRes.traffic.totalTrips > 5000, `expected >5000 daily trips, got ${lastRes.traffic.totalTrips}`);
  assert.ok(game.stats.modeShare.rail > 0.1, `expected meaningful rail mode share, got ${JSON.stringify(game.stats.modeShare)}`);
  assert.ok(stSouth.ridership > 1000 && stNorth.ridership > 1000, `expected station ridership >1000: ${stSouth.ridership}, ${stNorth.ridership}`);
  const railEdge = [...graph.edges.values()].find((e) => e.mode === 'rail');
  assert.ok(railEdge.flowPassenger > 1000, `expected rail edge passenger flow >1000, got ${railEdge.flowPassenger}`);

  // #10 経済・昼夜間人口・月次履歴の総合検証
  assert.equal(game.history.length, 100);
  assert.ok(game.stats.gdp > 1e11, `expected regional GDP > 100B JPY, got ${game.stats.gdp}`);
  assert.ok(game.stats.gdpPerCapita > 1e6 && game.stats.gdpPerCapita < 1e8, `unexpected per-capita GDP: ${game.stats.gdpPerCapita}`);
  const sec = game.stats.gdpBySector;
  assert.equal(sec.primary + sec.secondary + sec.commercial + sec.office + sec.transport, game.stats.gdp);
  assert.ok(sec.office > 0 && sec.commercial > 0 && sec.secondary > 0 && sec.transport > 0);

  // 住宅セルは昼間人口 < 夜間人口、オフィスCBDセルは昼間人口 > 夜間人口になること
  const [resGx, resGy] = llToGrid(...offsetLL(BASE, 0.5, 0.6));
  const [cbdGx, cbdGy] = llToGrid(...offsetLL(BASE, 0.5, 12.4));
  const resCell = mesh.get(resGx, resGy);
  const cbdCell = mesh.get(cbdGx, cbdGy);
  assert.ok(resCell.dayPop < resCell.pop, `expected residential dayPop(${resCell.dayPop}) < pop(${resCell.pop})`);
  assert.ok(cbdCell.dayPop > cbdCell.pop * 5, `expected CBD dayPop(${cbdCell.dayPop}) >> pop(${cbdCell.pop})`);
});
