import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { planInterchange, buildInterchange } from '../js/model/interchange.js';
import { junctionType, isBuiltIC, formsFor } from '../js/model/junctions.js';
import { buildAdjacency, runDijkstra } from '../js/sim/network.js';

setRefLat(getRegion('hokkaido').refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };
const reach = (g, a, b) => Number.isFinite(runDijkstra(buildAdjacency(g, 'road'), a, 999).dist.get(b) ?? Infinity);

test('trumpet IC: pick a highway point and a distant general road', () => {
  const g = new InfraGraph();
  const hw = g.addEdgePath([off(-6, 0), off(6, 0)], 'highway');
  const town = g.addEdgePath([off(-3, 2), off(3, 2)], 'arterial');
  const plan = planInterchange(g, off(0, 0.02), off(0.5, 2));
  assert.ok(plan.ok, plan.reason);
  assert.equal(plan.form, 'trumpet');
  assert.ok(plan.cost > 1.2e9);
  assert.equal(plan.edges.filter((e) => e.kind === 'ramp').length, 3);
  const r = buildInterchange(g, plan, { name: 'テストIC' });
  assert.ok(r.icNode && r.icNode.kind === 'ic');
  assert.ok(isBuiltIC(g, r.icNode));
  assert.deepEqual(formsFor(g, r.icNode), []);
  assert.equal(junctionType(g, r.icNode), 'ic');
  // 町の道路から高速の両端へ行ける
  assert.ok(reach(g, town.fromNode.id, hw.fromNode.id));
  assert.ok(reach(g, town.fromNode.id, hw.toNode.id));
  assert.ok(reach(g, hw.toNode.id, town.toNode.id));
});

test('diamond IC: the general road crosses the highway', () => {
  const g = new InfraGraph();
  const hw = g.addEdgePath([off(-6, 0), off(6, 0)], 'highway');
  const road = g.addEdgePath([off(1, -3), off(1, 3)], 'arterial');
  assert.equal(reach(g, road.fromNode.id, hw.fromNode.id), false, 'the road just passes over the highway');
  const plan = planInterchange(g, off(1.1, 0), off(1, 1.5));
  assert.ok(plan.ok, plan.reason);
  assert.equal(plan.form, 'diamond');
  assert.equal(plan.edges.length, 4);
  assert.ok(plan.edges.every((e) => e.oneway));
  const r = buildInterchange(g, plan, { name: 'ダイヤIC' });
  assert.equal(r.edges.length, 4);
  assert.equal(r.icNode.kind, 'ic');
  // 南北どちら側からも高速の両方向へ出入りできる
  for (const end of [road.fromNode.id, road.toNode.id]) {
    assert.ok(reach(g, end, hw.fromNode.id));
    assert.ok(reach(g, end, hw.toNode.id));
    assert.ok(reach(g, hw.fromNode.id, end));
  }
  // 交差しない道路でダイヤモンド型を指定すると理由つきで失敗
  const g2 = new InfraGraph();
  g2.addEdgePath([off(-6, 0), off(6, 0)], 'highway');
  g2.addEdgePath([off(-3, 2), off(3, 2)], 'arterial');
  const bad = planInterchange(g2, off(0, 0), off(0, 2), 'diamond');
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /またぐ/);
  // 近すぎる一般道はトランペット型にできない（自動なら並行ランプ型になる）
  const g3 = new InfraGraph();
  g3.addEdgePath([off(-6, 0), off(6, 0)], 'highway');
  g3.addEdgePath([off(-3, 0.3), off(3, 0.3)], 'arterial');
  assert.equal(planInterchange(g3, off(0, 0), off(0, 0.3), 'trumpet').ok, false);
  assert.equal(planInterchange(g3, off(0, 0), off(0, 0.3)).form, 'parallel');
});

test('parallel-ramp IC: an urban expressway with a street running alongside or underneath', () => {
  for (const dy of [0.08, 0, 0.4]) {
    const g = new InfraGraph();
    const hw = g.addEdgePath([off(-6, 0), off(6, 0)], 'bypass', { grade: 'elevated' });
    const st = g.addEdgePath([off(-6, dy), off(6, dy)], 'arterial');
    const plan = planInterchange(g, off(0, 0), off(0.4, dy));
    assert.ok(plan.ok, `${dy}: ${plan.reason}`);
    assert.equal(plan.form, 'parallel');
    assert.equal(plan.edges.length, 4);
    assert.ok(plan.edges.every((e) => e.kind === 'ramp' && e.oneway));
    const r = buildInterchange(g, plan, { name: '都市高速IC' });
    assert.equal(r.edges.length, 4);
    assert.equal(r.icNode.kind, 'ic');
    for (const end of [st.fromNode.id, st.toNode.id]) {
      assert.ok(reach(g, end, hw.fromNode.id));
      assert.ok(reach(g, end, hw.toNode.id));
      assert.ok(reach(g, hw.fromNode.id, end));
      assert.ok(reach(g, hw.toNode.id, end));
    }
  }
  // 並走していない道路では並行ランプ型は作れない
  const g = new InfraGraph();
  g.addEdgePath([off(-6, 0), off(6, 0)], 'bypass');
  g.addEdgePath([off(0.3, 0.1), off(0.3, 3)], 'arterial');
  const bad = planInterchange(g, off(0, 0), off(0.3, 1), 'parallel');
  assert.equal(bad.ok, false);
});
