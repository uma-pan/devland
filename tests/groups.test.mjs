import test from 'node:test';
import assert from 'node:assert/strict';
import { headwayEvenness, suggestOffsets, commonStation, summarizeGroups } from '../js/model/groups.js';
import { TransitLines } from '../js/model/lines.js';

// 共通区間 A→B を走る 2 系統（どちらも A を始発 0 分で発車）
const mk = (id, tph, offsetMin = 0, t0 = 0) => ({ id, tph, offsetMin, valid: true, route: { stations: ['A', 'B', 'C'], nodeIds: ['A', 'B', 'C'], lengthKm: 10, timeMin: 10 }, _ops: { marks: [{ nodeId: 'A', t: t0 }, { nodeId: 'B', t: t0 + 5 }] } });

test('同じ時刻に発車する 2 系統は等間隔度 0、ずらすと 1', () => {
  assert.equal(commonStation([mk('a', 6), mk('b', 6)]), 'A');
  const bad = headwayEvenness([mk('a', 6), mk('b', 6)]);
  assert.equal(bad.deps.length, 12);
  assert.ok(bad.evenness < 0.01);
  assert.equal(bad.maxGap, 10);
  const good = headwayEvenness([mk('a', 6), mk('b', 6, 5)]);
  assert.ok(Math.abs(good.evenness - 1) < 1e-9);
  assert.equal(good.maxGap, 5);
});

test('等間隔になるオフセットを提案する（本数が違っても）', () => {
  const lines = [mk('a', 6), mk('b', 6)];
  const offs = suggestOffsets(lines);
  const ev = headwayEvenness(lines.map((l) => ({ ...l, offsetMin: offs.get(l.id) })));
  assert.ok(ev.evenness > 0.99, `evenness ${ev.evenness}`);
  const l3 = [mk('a', 4), mk('b', 4, 0, 3), mk('c', 4, 0, 1)];
  const o3 = suggestOffsets(l3);
  const e3 = headwayEvenness(l3.map((l) => ({ ...l, offsetMin: o3.get(l.id) })));
  assert.ok(e3.evenness > 0.95, `evenness ${e3.evenness}`);
});

test('グループと発車のずらしは保存され、グループ集計に出る', () => {
  const T = new TransitLines();
  const a = T.add({ name: '本線', stops: ['A', 'C'], group: '本線系統', offsetMin: 7, tph: 6 });
  const b = T.add({ name: '区間', stops: ['A', 'B'], group: '本線系統', tph: 6 });
  T.add({ name: '別', stops: ['X', 'Y'] });
  const T2 = new TransitLines();
  T2.deserialize(JSON.parse(JSON.stringify(T.serialize())));
  assert.equal(T2.get(a.id).group, '本線系統');
  assert.equal(T2.get(a.id).offsetMin, 7);
  assert.equal(T2.get(b.id).offsetMin, undefined);
  T2.update(a.id, { offsetMin: 75 });
  assert.equal(T2.get(a.id).offsetMin, 59);
  Object.assign(T2.get(a.id), mk(a.id, 6, 59), { group: '本線系統' });
  Object.assign(T2.get(b.id), mk(b.id, 6, 0), { group: '本線系統' });
  const rows = [{ lineId: a.id, tph: 6, riders: 100, profit: 10, maxCong: 0.5 }, { lineId: b.id, tph: 6, riders: 50, profit: -3, maxCong: 0.9 }];
  const g = summarizeGroups(rows, T2);
  assert.equal(g.length, 1);
  assert.equal(g[0].tph, 12);
  assert.equal(g[0].riders, 150);
  assert.equal(g[0].profit, 7);
  assert.equal(g[0].maxCong, 0.9);
});
