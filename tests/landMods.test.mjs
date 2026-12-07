import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, slope, elevation } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { flattenCost, flattenCell, unflattenCell, setForest, applyForest, forestPollutionRelief, forestLvBoost } from '../js/model/landMods.js';
import { xyToGrid, gridCenterXY } from '../js/model/grid.js';
import { evaluateInfraEdge } from '../js/model/cost.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
// 東へ上る斜面（約 64 px ごとに折り返すのこぎり形）
function slopeTiles() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
    const a = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) a[i] = 100 + ((i & 255) % 64) * 6;
    _setTileForTest(tx + dx, ty + dy, a);
  }
}

test('整地：傾斜が 1 割になり、開発適性・路線の費用が改善し、戻せる', () => {
  slopeTiles();
  const game = createGameState(region, { difficulty: 'easy' });
  const w = game.world;
  const [gx, gy] = xyToGrid(...toXY(off(0, 0)));
  const ll = toLL(gridCenterXY(gx, gy));
  const s0 = slope(ll[0], ll[1]);
  assert.ok(s0 > 0.03, `傾斜 ${s0}`);
  const cost = flattenCost(gx, gy);
  assert.ok(cost > 1.5e8);
  const c = w.mesh.getOrCreate(gx, gy);
  const b0 = c.terrain.buildable;
  assert.ok(flattenCell(w, gx, gy));
  assert.equal(flattenCell(w, gx, gy), false, '二重に整地しない');
  assert.ok(Math.abs(slope(ll[0], ll[1]) - s0 * 0.1) < 1e-9);
  assert.ok(c.terrain.buildable > b0);
  assert.ok(c.terrain.flat);
  // 整地したセルを通る路線は起伏の費用が安い
  const path = [toLL([gridCenterXY(gx, gy)[0] - 0.1, gridCenterXY(gx, gy)[1]]), toLL([gridCenterXY(gx, gy)[0] + 0.1, gridCenterXY(gx, gy)[1]])];
  const evFlat = evaluateInfraEdge(path, 'arterial');
  // 保存・復元
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))));
  assert.equal(g2.world.terraform.size, 1);
  assert.ok(unflattenCell(g2.world, gx, gy));
  const evRaw = evaluateInfraEdge(path, 'arterial');
  assert.ok(evFlat.adds.hill <= evRaw.adds.hill);
  assert.ok(Math.abs(slope(ll[0], ll[1]) - s0) < 1e-9);
});

test('植林：用途地域のない土地・調整/農だけに植えられ、周りの公害を吸収する', () => {
  slopeTiles();
  const game = createGameState(region, { difficulty: 'easy' });
  const w = game.world;
  const [gx, gy] = xyToGrid(...toXY(off(0, 0)));
  const r = w.mesh.getOrCreate(gx + 1, gy);
  w.mesh.setZone(gx + 1, gy, 'R_LOW');
  assert.equal(setForest(w, gx + 1, gy, true), false, '住宅地には植えない');
  for (let i = 0; i < 6; i++) assert.ok(setForest(w, gx - 1 - i, gy, true));
  applyForest(w);
  assert.ok(r.forestNear >= 3);
  assert.ok(forestPollutionRelief(r.forestNear) > 0 && forestLvBoost(r.forestNear) > 0);
  assert.ok(forestPollutionRelief(1000) <= 0.15);
  assert.ok(setForest(w, gx - 1, gy, false));
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))));
  assert.equal(g2.world.forest.size, 5);
});
