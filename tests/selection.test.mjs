import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { segmentHitsRect, normRect, collectInRect, summarizeSelection, planBulkUpgrade, bulkSpecFor, mergeSelection, emptySelection } from '../js/model/selection.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };
function seed() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
}
// 1km = 100px の画面（北が上）
const project = (ll) => { const [x, y] = toXY(ll); const [bx, by] = toXY(BASE); return [(x - bx) * 100, -(y - by) * 100]; };

test('線分と矩形の交差判定', () => {
  const r = normRect([10, 10], [20, 20]);
  assert.ok(segmentHitsRect([0, 15], [30, 15], r), '横断');
  assert.ok(segmentHitsRect([12, 12], [50, 50], r), '端点が内側');
  assert.ok(!segmentHitsRect([0, 0], [5, 30], r), '外');
  assert.ok(segmentHitsRect([0, 30], [30, 0], r), '斜めに横切る');
  assert.ok(!segmentHitsRect([0, 25], [25, 50], r));
});

test('矩形にかかる路線・駅・建物を種別フィルタつきで集める', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(4, 0)], 'rail');
  g.addEdgePath([off(0, 3), off(4, 3)], 'arterial');
  g.addEdgePath([off(10, 0), off(14, 0)], 'rail');
  const st = g.placeFacilityOnEdge(off(2, 0), 'station', { name: 'テスト駅' }).node;
  const rect = normRect(project(off(1, 4)), project(off(3, -1)));
  const all = collectInRect(game.world, rect, project);
  const kinds = [...all.edgeIds].map((id) => g.getEdge(id).mode).sort();
  assert.ok(kinds.includes('rail') && kinds.includes('road'));
  assert.ok(![...all.edgeIds].some((id) => toXY(g.getEdge(id).path[0])[0] - toXY(BASE)[0] > 9), '遠い線路は入らない');
  assert.ok(all.nodeIds.has(st.id));
  const railOnly = collectInRect(game.world, rect, project, { road: false, facility: false });
  assert.ok([...railOnly.edgeIds].every((id) => g.getEdge(id).mode === 'rail'));
  assert.equal(railOnly.nodeIds.size, 0);
  const sum = summarizeSelection(game.world, all, 0.2);
  assert.ok(sum.railN >= 1 && sum.roadN >= 1 && sum.stations === 1 && sum.refund > 0);
  const m = mergeSelection(railOnly, emptySelection());
  assert.equal(m.edgeIds.size, railOnly.edgeIds.size);
});

test('一括改良：線数を 1 段増やす・高架化・速度向上の見積もり', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  const r = g.addEdgePath([off(0, 0), off(4, 0)], 'rail', { tracks: 1 });
  const e = g.getEdge(r.edgeIds?.[0] || [...g.edges.keys()][0]);
  const t = bulkSpecFor(e, 'tracks');
  assert.ok(t && t.tracks > e.tracks);
  assert.deepEqual(bulkSpecFor(e, 'elevated'), { grade: 'elevated' });
  assert.equal(bulkSpecFor(e, 'surface'), null, 'すでに地上');
  const p = planBulkUpgrade(g, [e.id], 'elevated');
  assert.equal(p.edges.length, 1);
  assert.ok(p.cost > 0);
  for (const x of p.edges) g.upgradeEdge(x.id, x.spec);
  assert.equal(g.getEdge(e.id).grade, 'elevated');
  assert.equal(planBulkUpgrade(g, [e.id], 'elevated').edges.length, 0);
});
