import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { planOverpass, buildOverpass } from '../js/model/overpass.js';
import { junctionType, formsFor } from '../js/model/junctions.js';
import { buildAdjacency, runDijkstra } from '../js/sim/network.js';

setRefLat(getRegion('hokkaido').refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };
const route = (g, a, b) => {
  const r = runDijkstra(buildAdjacency(g, 'road'), a, 999);
  return { t: r.dist.get(b) };
};

function cross(connected) {
  const g = new InfraGraph();
  const main = g.addEdgePath([off(-3, 0), off(3, 0)], 'arterial', { tracks: 4 });
  let crossRd;
  if (connected) {
    g.addEdgePath([off(0, -2), off(0, 0)], 'local_road');
    crossRd = g.addEdgePath([off(0, 0), off(0, 2)], 'local_road');
  } else {
    crossRd = g.addEdgePath([off(0, -2), off(0, 2)], 'local_road');
  }
  return { g, main, crossRd };
}

test('overpass over a connected intersection: elevated through road, side road keeps the signal', () => {
  const { g, main } = cross(true);
  const mid = [...g.nodes.values()].find((n) => junctionType(g, n) === 'intersection');
  assert.ok(mid);
  const plan = planOverpass(g, off(-0.2, 0.01));
  assert.ok(plan.ok, plan.reason);
  assert.equal(plan.nodeId, mid.id);
  assert.ok(plan.lengthKm > 0.5 && plan.lengthKm < 0.7);
  const before = route(g, main.fromNode.id, main.toNode.id).t;
  const r = buildOverpass(g, plan);
  assert.ok(r?.edge);
  assert.equal(r.edge.grade, 'elevated');
  assert.equal(r.edge.tracks, 4);
  for (const n of r.ends) {
    assert.equal(junctionType(g, n), 'merge');
    assert.deepEqual(formsFor(g, n), ['merge']);
  }
  assert.equal(junctionType(g, r.node), 'intersection');
  // 通過交通は信号を避けて高架を通る
  const after = route(g, main.fromNode.id, main.toNode.id);
  assert.ok(after.t < before, `${after.t} < ${before}`);
  // 交差道路からは側道経由で本線へ出られる
  const cr = [...g.nodes.values()].find((n) => Math.abs(n.xy[1] - toXY(off(0, 2))[1]) < 0.01);
  assert.ok(Number.isFinite(route(g, cr.id, main.toNode.id).t));
  // 保存して読み直しても取り付け部の扱いは変わらない
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  for (const n of r.ends) assert.equal(junctionType(g2, g2.getNode(n.id)), 'merge');
});

test('overpass over a crossing that was not connected joins the side road to the cross road', () => {
  const { g, main, crossRd } = cross(false);
  assert.ok(!Number.isFinite(route(g, crossRd.fromNode.id, main.fromNode.id).t ?? Infinity));
  const plan = planOverpass(g, off(0.15, 0));
  assert.ok(plan.ok, plan.reason);
  assert.ok(plan.crossEdgeId);
  const r = buildOverpass(g, plan);
  assert.ok(r?.edge);
  assert.equal(junctionType(g, r.node), 'intersection');
  assert.equal(g.edgesOf(r.node.id).length, 4);
  assert.ok(Number.isFinite(route(g, crossRd.fromNode.id, main.fromNode.id).t));
  assert.ok(Number.isFinite(route(g, crossRd.toNode.id, main.toNode.id).t));
});

test('overpass from the intersection inspector uses the main road, and refuses cramped spots', () => {
  const { g, main } = cross(true);
  const mid = [...g.nodes.values()].find((n) => junctionType(g, n) === 'intersection');
  const plan = planOverpass(g, null, { nodeId: mid.id });
  assert.ok(plan.ok, plan.reason);
  assert.equal(plan.kind, 'arterial');
  // 取り付け部が置けないほど近くに交差点がある
  const g2 = new InfraGraph();
  g2.addEdgePath([off(-0.1, 0), off(3, 0)], 'arterial');
  g2.addEdgePath([off(0, -1), off(0, 1)], 'local_road');
  const bad = planOverpass(g2, off(0.2, 0));
  assert.equal(bad.ok, false);
  // 交差点がない
  const g3 = new InfraGraph();
  g3.addEdgePath([off(-3, 0), off(3, 0)], 'arterial');
  assert.equal(planOverpass(g3, off(0, 0)).ok, false);
});

test('an intersection that already has an overpass is not offered again', () => {
  const { g } = cross(true);
  const mid = [...g.nodes.values()].find((n) => junctionType(g, n) === 'intersection');
  assert.ok(buildOverpass(g, planOverpass(g, null, { nodeId: mid.id })));
  const again = planOverpass(g, null, { nodeId: mid.id });
  assert.equal(again.ok, false);
  assert.match(again.reason, /すでに/);
});

test('level crossing: pick the road to bridge over the railway, or the railway to lift over the road', () => {
  for (const pickRail of [false, true]) {
    const g = new InfraGraph();
    const rd = g.addEdgePath([off(-3, 0), off(3, 0)], 'arterial');
    const rl = g.addEdgePath([off(0.2, -3), off(0.2, 3)], 'rail');
    g.recomputeRoadRailInteractions();
    assert.equal(rd.edge.crossingCount, 1);
    const plan = planOverpass(g, pickRail ? off(0.2, 0.3) : off(0.5, 0));
    assert.ok(plan.ok, plan.reason);
    assert.equal(plan.mode, pickRail ? 'railup' : 'bridge');
    assert.equal(plan.kind, pickRail ? 'rail' : 'arterial');
    const r = buildOverpass(g, plan);
    assert.ok(r?.edge);
    assert.equal(r.edge.grade, 'elevated');
    assert.equal(g.recomputeRoadRailInteractions().length, 0, 'the level crossing is gone');
    // 道路も鉄道も端から端までつながったまま
    const ends = pickRail ? [rl.fromNode.id, rl.toNode.id] : [rd.fromNode.id, rd.toNode.id];
    const mode = pickRail ? 'rail' : 'road';
    assert.ok(Number.isFinite(runDijkstra(buildAdjacency(g, mode), ends[0], 999).dist.get(ends[1])));
  }
});

test('highways: lift the highway over a general road, or bridge the general road over the highway', () => {
  for (const pickHw of [true, false]) {
    const g = new InfraGraph();
    const hw = g.addEdgePath([off(-4, 0), off(4, 0)], 'highway');
    const rd = g.addEdgePath([off(0.3, -3), off(0.3, 3)], 'arterial');
    const plan = planOverpass(g, pickHw ? off(0, 0) : off(0.3, 0.4));
    assert.ok(plan.ok, plan.reason);
    assert.equal(plan.mode, 'bridge');
    assert.equal(plan.kind, pickHw ? 'highway' : 'arterial');
    assert.equal(plan.crossKind, pickHw ? 'arterial' : 'highway');
    const r = buildOverpass(g, plan);
    assert.equal(r.edge.grade, 'elevated');
    assert.equal(r.edge.kind, pickHw ? 'highway' : 'arterial');
    // つながらないまま（側道・交差点はつくらない）
    assert.equal(Number.isFinite(runDijkstra(buildAdjacency(g, 'road'), rd.fromNode.id, 999).dist.get(hw.fromNode.id) ?? Infinity), false);
    const e = pickHw ? hw : rd;
    assert.ok(Number.isFinite(runDijkstra(buildAdjacency(g, 'road'), e.fromNode.id, 999).dist.get(e.toNode.id)));
  }
});

test('pointing at a road that is already elevated explains it is already grade-separated', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(0, -3), off(0.5, 3)], 'highway', { grade: 'elevated' });
  g.addEdgePath([off(-3, 0.1), off(3, 0)], 'arterial');
  const onHw = planOverpass(g, off(0.28, 0.25));
  assert.equal(onHw.ok, false);
  assert.match(onHw.reason, /すでに高架/);
  assert.match(onHw.reason, /立体交差済み/);
  const onRoad = planOverpass(g, off(0.4, 0.05));
  assert.equal(onRoad.ok, false);
  assert.match(onRoad.reason, /すでに立体交差/);
});
