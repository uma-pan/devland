import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import {
  recordPlayerCell,
  recordPlayerBuilding,
  recordPlayerLine,
  computeGraphAddedIds,
  applyPlayerGraphDelta,
  summarizePlayerDev,
} from '../js/model/playerDev.js';
import { llToGrid } from '../js/model/grid.js';

test('playerDev tracks player-built cells, infrastructure, stations, lines, GeoJSON flags, and save/load round-trip', () => {
  const game = createGameState();
  const { mesh, graph, buildings, transit, districts } = game.world;

  // 初期状態は未開発
  let sum = summarizePlayerDev(game);
  assert.equal(sum.hasAny, false);
  assert.equal(sum.totals.cells, 0);

  // 既存市街（プレイヤー開発ではない）を1つ置く
  const [exGx, exGy] = llToGrid(139.767, 35.681);
  const exCell = mesh.getOrCreate(exGx, exGy, { sample: false });
  exCell.zone = 'R_HIGH';
  exCell.dev = 0.8;
  exCell.pop = 1200;
  exCell.gdp = 5e9;

  // プレイヤーが北海道の更地を2セル開拓
  game.monthIndex = 5;
  const [pGx, pGy] = llToGrid(140.73, 41.77);
  for (let dx = 0; dx < 2; dx++) {
    const c = mesh.getOrCreate(pGx + dx, pGy, { sample: false });
    c.zone = 'R_LOW';
    recordPlayerCell(game, pGx + dx, pGy, { prevPop: 0, prevLv: 0 });
    // 成長後をシミュレート
    c.dev = 0.65;
    c.pop = 320;
    c.dayPop = 210;
    c.jobs.commercial = 40;
    c.gdp = 1.5e9;
    c.landValue = 180000;
    c.blv = 3;
  }

  // プレイヤーが道路・鉄道・駅を追加（commitGraphAction 相当の差分記録）
  const before = graph.serialize();
  const n1 = graph.addNode({ kind: 'station', ll: [140.73, 41.77], name: '新函館中央駅' });
  const n2 = graph.addNode({ kind: 'station', ll: [140.75, 41.77], name: '新函館東駅' });
  graph.addEdgePath([[140.73, 41.77], [140.75, 41.77]], 'rail', { fromNodeId: n1.id, toNodeId: n2.id });
  graph.addEdgePath([[140.73, 41.77], [140.74, 41.78]], 'arterial');
  const after = graph.serialize();
  const delta = computeGraphAddedIds(before, after);
  assert.equal(delta.addedNodes.length, 2);
  assert.ok(delta.addedEdges.length >= 2);
  applyPlayerGraphDelta(game, delta);

  n1.ridership = 4200;
  n2.ridership = 1800;

  // 特別建物と新規系統を追加
  const b = buildings.add({ kind: 'park', ll: [140.732, 41.771], name: '新市街公園' });
  recordPlayerBuilding(game, b.id);
  const line = transit.add({ name: '新函館線', stops: [n1.id, n2.id], tph: 6 });
  recordPlayerLine(game, line.id);
  game.lines = [{ lineId: line.id, riders: 3000, profit: 4.5e8, valid: true }];

  // 集計：既存東京セル（1200人）は含まれず、プレイヤー開拓分だけ抽出される
  sum = summarizePlayerDev(game, { startYear: 2026 });
  assert.equal(sum.hasAny, true);
  assert.equal(sum.totals.cells, 2);
  assert.equal(sum.totals.pop, 640);
  assert.equal(sum.totals.popDelta, 640);
  assert.equal(sum.totals.jobs, 80);
  assert.equal(sum.totals.gdp, 3e9);
  assert.equal(sum.totals.nodeCount, 2);
  assert.equal(sum.totals.nodeRidership, 6000);
  assert.equal(sum.totals.buildingCount, 1);
  assert.equal(sum.totals.lineCount, 1);
  assert.equal(sum.totals.lineRiders, 3000);
  assert.ok(sum.totals.railKm > 0.5);
  assert.ok(sum.totals.roadKm > 0.5);
  assert.equal(sum.areas.length, 1);
  assert.equal(sum.areas[0].sinceLabel, '2026年6月');
  assert.equal(sum.nodes[0].name, '新函館中央駅');
  assert.equal(sum.lines[0].name, '新函館線');

  // GeoJSON 出力で既存セルは pBuilt=0、開拓セルは pBuilt=1 / pPop=320 になる
  const fc = mesh.toGeoJSON({ macro: false });
  const exFeat = fc.features.find((f) => f.properties.k === `${exGx},${exGy}`);
  const pFeat = fc.features.find((f) => f.properties.k === `${pGx},${pGy}`);
  assert.equal(exFeat.properties.pBuilt, 0);
  assert.equal(exFeat.properties.pPop, 0);
  assert.equal(pFeat.properties.pBuilt, 1);
  assert.equal(pFeat.properties.pPop, 320);

  // マクロ集計でも pBuilt=1 が維持される
  const macroFc = mesh.toGeoJSON({ macro: true, stride: 4 });
  assert.ok(macroFc.features.some((f) => f.properties.pBuilt === 1 && f.properties.pPop > 0));

  // 地区（District）を塗るとその地区名でグルーピングされる
  const dist = districts.add({ name: '北斗ニュータウン' });
  districts.setCell(pGx, pGy, dist.id);
  const sumWithDist = summarizePlayerDev(game);
  assert.ok(sumWithDist.areas.some((a) => a.isDistrict && a.name === '北斗ニュータウン'));

  // セーブ・ロード往復で playerDev と _pBuilt マークが完全復元される
  const saved = JSON.parse(JSON.stringify(serializeGame(game)));
  const restored = deserializeGame(saved, { sampleTerrain: false });
  assert.equal(restored.playerDev.cells.size, 2);
  assert.equal(restored.playerDev.nodes.size, 2);
  assert.equal(restored.playerDev.buildings.size, 1);
  assert.equal(restored.playerDev.lines.size, 1);
  assert.equal(restored.world.mesh.get(pGx, pGy)._pBuilt, true);
  assert.equal(restored.world.mesh.get(exGx, exGy)._pBuilt, undefined);

  // Undo 相当（applyPlayerGraphDelta undo: true）で削除される
  applyPlayerGraphDelta(restored, delta, { undo: true });
  assert.equal(restored.playerDev.nodes.size, 0);
  assert.equal(restored.playerDev.edges.size, 0);
});
