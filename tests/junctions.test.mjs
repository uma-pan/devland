import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { junctionType, junctionDelayMin, junctionFeatures, rampLinks, JUNCTION_CONTROLS } from '../js/model/junctions.js';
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
  g.setJunctionControl(n.id, 'interchange');
  assert.ok(junctionDelayMin(g, n) < 0.3);
  assert.equal(n.capacity, 60000 * JUNCTION_CONTROLS.interchange.capMult);
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  assert.equal(g2.getNode(n.id).control, 'interchange');
  assert.equal(g2.getNode(n.id).capacity, n.capacity);
  const f = junctionFeatures(g2);
  assert.equal(f.points.features.length, 1);
  assert.equal(f.shapes.features.length, 4, 'cloverleaf loops');
  // 高速どうしは JCT（遅れなし）
  const h = cross('highway');
  assert.equal(junctionType(h.g, h.n), 'jct');
  assert.equal(junctionDelayMin(h.g, h.n), 0);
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
