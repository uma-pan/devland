import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveEdgeLevel, levelLabel, INFRA_LEVELS } from '../js/config/constants.js';
import { evaluateInfraEdge, evaluateUpgradeCost } from '../js/model/cost.js';
import { InfraGraph } from '../js/model/graph.js';

const B = [141.6, 43.06];
const off = (dx, dy) => [B[0] + dx * 0.0123, B[1] + dy * 0.009];

test('resolveEdgeLevel normalizes sign and range', () => {
  assert.equal(resolveEdgeLevel('surface', 3), 0);
  assert.equal(resolveEdgeLevel('elevated', null), 1);
  assert.equal(resolveEdgeLevel('elevated', 2), 2);
  assert.equal(resolveEdgeLevel('elevated', 9), 3);
  assert.equal(resolveEdgeLevel('underground', 2), -2);
  assert.equal(resolveEdgeLevel('underground', -3), -3);
  assert.equal(levelLabel(2), '高架2層（16m）');
  assert.equal(levelLabel(-1), '地下1層（-10m）');
  assert.equal(levelLabel(0), '地上');
});

test('higher levels cost more and need longer approaches', () => {
  const path = [off(0, 0), off(3, 0)];
  const e1 = evaluateInfraEdge(path, 'rail', 2, null, 'elevated', 1);
  const e2 = evaluateInfraEdge(path, 'rail', 2, null, 'elevated', 2);
  const e3 = evaluateInfraEdge(path, 'rail', 2, null, 'elevated', 3);
  assert.ok(e2.cost > e1.cost && e3.cost > e2.cost);
  assert.equal(e2.level, 2);
  assert.equal(e2.heightM, 16);
  assert.ok(e3.approachKm > e1.approachKm);
  assert.equal(e1.approachTooShort, false);
  // ±1 層は従来の高架・地下と同じ単価
  const legacy = evaluateInfraEdge(path, 'rail', 2, null, 'elevated');
  assert.equal(legacy.cost, e1.cost);
  assert.equal(INFRA_LEVELS['1'].costMult, 1.65);
  // 300m の区間に 3 層の取付は収まらない
  const short = evaluateInfraEdge([off(0, 0), off(0.3, 0)], 'rail', 2, null, 'elevated', 3);
  assert.equal(short.approachTooShort, true);
  // 地下鉄（既定が地下）は地下1層が基準
  const sub1 = evaluateInfraEdge(path, 'subway', null, null, 'underground', 1);
  const sub2 = evaluateInfraEdge(path, 'subway', null, null, 'underground', 2);
  assert.equal(sub1.level, -1);
  assert.ok(sub2.cost > sub1.cost);
});

test('same-level crossings are detected and auto-bumped to a free level', () => {
  const g = new InfraGraph();
  const a = g.addEdgePath([off(-2, 0), off(2, 0)], 'arterial', { grade: 'elevated' });
  assert.equal(a.edge.lvl, 1);
  const cross = [off(0, -2), off(0, 2)];
  assert.equal(g.levelConflicts(cross, 1).length, 1);
  assert.equal(g.levelConflicts(cross, 2).length, 0);
  assert.equal(g.levelConflicts(cross, -1).length, 0);
  const fl = g.freeLevelFor(cross, 'elevated', 1);
  assert.deepEqual([fl.level, fl.bumped], [2, true]);
  const b = g.addEdgePath(cross, 'rail', { grade: 'elevated', level: fl.level });
  assert.equal(b.edge.lvl, 2);
  // 3本目は 1・2 層がふさがっているので 3 層へ
  const diag = [off(-1, -1.5), off(1, 1.5)];
  assert.equal(g.freeLevelFor(diag, 'elevated', 1).level, 3);
  // 地上は常に 0
  assert.equal(g.freeLevelFor(diag, 'surface', 2).level, 0);
  // 端点でつながるだけなら衝突ではない
  assert.equal(g.levelConflicts([off(2, 0), off(4, 1)], 1).length, 0);
});

test('levels survive split, serialize and upgrade', () => {
  const g = new InfraGraph();
  const r = g.addEdgePath([off(0, 0), off(4, 0)], 'rail', { grade: 'elevated', level: 3 });
  const res = g.splitEdgeAt(r.edge.id, off(2, 0));
  assert.ok(res.newEdges.every((e) => e.lvl === 3));
  const data = g.serialize();
  assert.ok(data.edges.every((e) => e.lv === 3));
  const g2 = new InfraGraph();
  g2.deserialize(data);
  assert.ok([...g2.edges.values()].every((e) => e.lvl === 3));
  const z = g2.toGeoJSON().edges?.features || g2.toGeoJSON().features;
  const e0 = [...g2.edges.values()][0];
  // 層を下げる改良
  const up = evaluateUpgradeCost(e0, { level: 1 });
  assert.equal(up.changed, true);
  assert.equal(up.newEv.level, 1);
  g2.upgradeEdge(e0.id, { level: 1 });
  assert.equal(e0.lvl, 1);
  // 構造を変えずに他の仕様だけ変えても層は保たれる
  const e1 = [...g2.edges.values()][1];
  g2.upgradeEdge(e1.id, { tracks: 4 });
  assert.equal(e1.lvl, 3);
  // 地上にすると 0
  g2.upgradeEdge(e1.id, { grade: 'surface' });
  assert.equal(e1.lvl, 0);
  assert.ok(z);
});
