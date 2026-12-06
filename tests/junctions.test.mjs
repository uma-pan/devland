import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { junctionType, junctionDelayMin, junctionEdgeDelayMin, junctionFeatures, rampLinks, formsFor, formOf, junctionGeometry, updateJunctionLoads, JUNCTION_FORMS } from '../js/model/junctions.js';
import { computeNetworkState } from '../js/sim/network.js';

setRefLat(getRegion('hokkaido').refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };

function cross(kind = 'arterial') {
  // 十字路：縦の道を横の道の中央へ接続
  const g2 = new InfraGraph();
  g2.addEdgePath([off(-2, 0), off(2, 0)], kind);
  g2.addEdgePath([off(0, -2), off(0, 0)], kind);
  g2.addEdgePath([off(0, 0), off(0, 2)], kind);
  const n = [...g2.nodes.values()].find((x) => Math.hypot(x.xy[0] - toXY(off(0, 0))[0], x.xy[1] - toXY(off(0, 0))[1]) < 0.01);
  return { g: g2, n };
}

test('intersection types, delays by control and save/load', () => {
  const { g, n } = cross('arterial');
  assert.equal(junctionType(g, n), 'intersection');
  n.congestion = 0.2;
  const sig = junctionDelayMin(g, n);
  g.setJunctionControl(n.id, 'roundabout');
  const ra = junctionDelayMin(g, n);
  assert.ok(ra < sig, 'roundabout is faster at low volume');
  n.congestion = 1.2;
  const raBusy = junctionDelayMin(g, n);
  g.setJunctionControl(n.id, 'signal');
  const sigBusy = junctionDelayMin(g, n);
  assert.ok(raBusy > sigBusy, 'roundabout jams at high volume');
  g.setJunctionControl(n.id, 'cloverleaf');
  assert.ok(junctionDelayMin(g, n) < sigBusy);
  assert.equal(n.capacity, 60000 * JUNCTION_FORMS.cloverleaf.capMult.intersection);
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  assert.equal(g2.getNode(n.id).control, 'cloverleaf');
  assert.equal(g2.getNode(n.id).capacity, n.capacity);
  const f = junctionFeatures(g2);
  assert.equal(f.points.features.length, 1);
  assert.equal(f.shapes.features.length, 4, 'cloverleaf loops');
  // 旧セーブの「立体交差」はクローバー型として読み込む
  const old = g.serialize();
  old.nodes.find((x) => x.id === n.id).control = 'interchange';
  const g3 = new InfraGraph();
  g3.deserialize(old);
  assert.equal(formOf(g3, g3.getNode(n.id)), 'cloverleaf');
  // 高速どうしは JCT（4方向はクローバー型が既定）
  const h = cross('highway');
  assert.equal(junctionType(h.g, h.n), 'jct');
  assert.equal(formOf(h.g, h.n), 'cloverleaf');
  assert.deepEqual(formsFor(h.g, h.n), ['cloverleaf', 'turbine', 'stack']);
});

test('flyover: the main road passes freely while the side road waits at the signal', () => {
  // 太い幹線（avenue）を横に、細い市道を縦に
  const g = new InfraGraph();
  g.addEdgePath([off(-2, 0), off(2, 0)], 'avenue');
  g.addEdgePath([off(0, -2), off(0, 0)], 'local_road');
  g.addEdgePath([off(0, 0), off(0, 2)], 'local_road');
  const n = [...g.nodes.values()].find((x) => x.kind === 'junction' && g.edgesOf(x.id).length === 4);
  const geo = junctionGeometry(g, n);
  const mainKinds = geo.main.map((i) => geo.arms[i].edge.kind);
  assert.deepEqual(mainKinds, ['avenue', 'avenue']);
  const av = geo.arms[geo.main[0]].edge;
  const lr = geo.arms.find((a) => a.edge.kind === 'local_road').edge;
  n.congestion = 0.8;
  const sigMain = junctionEdgeDelayMin(g, n, av);
  assert.ok(g.setJunctionControl(n.id, 'flyover'));
  const flyMain = junctionEdgeDelayMin(g, n, av);
  const flySide = junctionEdgeDelayMin(g, n, lr);
  assert.ok(flyMain < sigMain * 0.5, `main ${flyMain} vs ${sigMain}`);
  assert.ok(flySide >= sigMain * 0.99, 'side road still waits at the signal');
  // 平面部の交通量は主道路の素通り分が減る
  av.flowPassenger = 40000; lr.flowPassenger = 8000;
  for (const a of geo.arms) a.edge.flowPassenger = a.edge.kind === 'avenue' ? 40000 : 8000;
  updateJunctionLoads(g);
  assert.ok(n.rampLoad < n.ridership * 0.5);
  // 4方向なのでトランペット型は選べない／ダイヤモンド型は選べる
  assert.ok(!formsFor(g, n).includes('trumpet'));
  assert.ok(formsFor(g, n).includes('diamond'));
  assert.equal(g.setJunctionControl(n.id, 'trumpet'), null);
  assert.ok(junctionFeatures(g).shapes.features.some((f) => f.properties.s === 'deck'));
});

test('JCT forms: trumpet by default on a 3-way split; turbine speeds up the transfer', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(-5, 0), off(5, 0)], 'highway');
  g.addEdgePath([off(0, 0), off(0, 5)], 'highway');
  const n = [...g.nodes.values()].find((x) => x.kind === 'junction' && g.edgesOf(x.id).length === 3);
  assert.equal(junctionType(g, n), 'jct');
  assert.equal(formOf(g, n), 'trumpet');
  assert.deepEqual(formsFor(g, n), ['trumpet', 'y_direct']);
  const geo = junctionGeometry(g, n);
  const branch = geo.arms.find((a) => geo.roles.get(a.edge.id) === 'branch').edge;
  const main = geo.arms[geo.main[0]].edge;
  n.congestion = 0.5;
  const tBranch = junctionEdgeDelayMin(g, n, branch);
  const tMain = junctionEdgeDelayMin(g, n, main);
  assert.ok(tMain < tBranch * 0.4, 'the through route barely slows down');
  g.setJunctionControl(n.id, 'y_direct');
  assert.ok(junctionEdgeDelayMin(g, n, branch) < tBranch * 0.5);
  const shapes = junctionFeatures(g).shapes.features;
  assert.equal(shapes.filter((f) => f.properties.s === 'ramp').length, 2, 'Y: two direct ramps');
});

test('highway connects to general roads through an IC', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(0, 0), off(20, 0)], 'highway');
  const icA = g.placeFacilityOnEdge(off(0, 0), 'ic', { snapKm: 0.3, name: 'A IC' }).node;
  const icB = g.placeFacilityOnEdge(off(20, 0), 'ic', { snapKm: 0.3, name: 'B IC' }).node;
  // 町Aの一般道を IC に直結
  const a = g.addEdgePath([off(0, -3), off(0, 0)], 'arterial', { toSnapKm: 0.1 });
  assert.equal(a.toNode.id, icA.id, 'arterial snaps onto the IC');
  // 町Bの一般道は IC の近く（0.5km）まで → ランプで接続
  const b = g.addEdgePath([off(20.5, -3), off(20.5, -0.1)], 'arterial');
  assert.ok(rampLinks(g).some((r) => r.from === icB.id && r.to === b.toNode.id));
  const net = computeNetworkState(g);
  const t = net.travelTime('road', a.fromNode.id, b.fromNode.id);
  assert.ok(Number.isFinite(t), 'town A to town B via the highway');
});

test('IC forms: smart IC is cheap to run but small', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(0, 0), off(10, 0)], 'highway');
  const ic = g.placeFacilityOnEdge(off(5, 0), 'ic', { snapKm: 0.3, name: 'C IC' }).node;
  g.addEdgePath([off(5, -3), off(5, 0)], 'arterial', { toSnapKm: 0.1 });
  assert.equal(formOf(g, ic), 'trumpet');
  assert.deepEqual(formsFor(g, ic), ['diamond', 'trumpet', 'smart']);
  const up0 = ic.upkeep, cap0 = ic.capacity;
  assert.ok(g.setJunctionControl(ic.id, 'smart'));
  assert.ok(ic.upkeep < up0 && ic.capacity < cap0);
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  assert.equal(formOf(g2, g2.getNode(ic.id)), 'smart');
  assert.ok(junctionFeatures(g2).shapes.features.length > 0);
});
