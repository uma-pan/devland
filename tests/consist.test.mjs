import test from 'node:test';
import assert from 'node:assert/strict';
import { carRanges, sliceOffset, crowdDots } from '../js/view/vehicles.js';
import { STOCKS } from '../js/config/rollingStock.js';

test('編成の車両範囲：先頭が進行方向・端の駅でははみ出さない', () => {
  const r = carRanges(1.0, true, 4, 0.02, 5);
  assert.equal(r.length, 4);
  assert.equal(r[0].a, 1.0);
  assert.ok(r[0].b < r[0].a && r[3].b < r[3].a);
  assert.ok(Math.abs(r[0].a - r[3].b - (4 * 0.02 + 3 * 0.0012)) < 1e-9);
  // 始発駅（s=0）で前向き → 編成全体が線路内に収まる
  const r0 = carRanges(0, true, 10, 0.02, 5);
  assert.ok(Math.min(...r0.map((x) => Math.min(x.a, x.b))) >= -1e-9);
  // 終点で後ろ向き
  const r1 = carRanges(5, false, 10, 0.02, 5);
  assert.ok(Math.max(...r1.map((x) => Math.max(x.a, x.b))) <= 5 + 1e-9);
  // 路線より長い編成は縮める
  const r2 = carRanges(0.05, true, 10, 0.02, 0.1);
  assert.ok(Math.min(...r2.map((x) => Math.min(x.a, x.b))) >= -1e-9);
});

test('環状では継ぎ目をまたぐ車両を 2 つに分ける', () => {
  const r = carRanges(0.03, true, 3, 0.02, 2, true);
  assert.ok(r.some((x) => x.part));
  for (const x of r) { assert.ok(x.a >= 0 && x.a <= 2); assert.ok(x.b >= 0 && x.b <= 2); }
});

test('折れ線の切り出しとオフセット：カーブに沿って曲がる', () => {
  const xy = [[0, 0], [1, 0], [1, 1]];
  const cum = [0, 1, 2];
  const pts = sliceOffset(xy, cum, 0.5, 1.5, 0.1);
  assert.equal(pts.length, 3); // 角の頂点を含む
  assert.ok(Math.abs(pts[0][1] - 0.1) < 1e-9); // 進行方向（+x）の左＝+y
  assert.ok(Math.abs(pts[2][0] - 0.9) < 1e-9); // 上向き区間の左＝−x
  const rev = sliceOffset(xy, cum, 1.5, 0.5, 0.1);
  assert.deepEqual(rev[0], pts[2]);
});

test('車両長と待つ人の点', () => {
  for (const [id, s] of Object.entries(STOCKS)) assert.ok(s.groups.includes('ferry') ? s.carLenM >= 20 && s.carLenM <= 200 : s.carLenM >= 10 && s.carLenM <= 35, id);
  assert.equal(crowdDots(0), 0);
  assert.ok(crowdDots(5000) >= 5 && crowdDots(5000) <= 10);
  assert.equal(crowdDots(1e7), 48);
});
