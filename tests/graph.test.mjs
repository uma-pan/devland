import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toLL, toXY, arcThenStraight } from '../js/geo.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { evaluateInfraEdge } from '../js/model/cost.js';
import { InfraGraph } from '../js/model/graph.js';

setRefLat(43.2);
const ORIGIN = [141.35, 43.06];

function offsetLL(base, dxKm, dyKm) {
  const [x, y] = toXY(base);
  return toLL([x + dxKm, y + dyKm]);
}

function seedFlatLand(lon, lat, elev = 20) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(elev));
    }
  }
}

test('evaluateInfraEdge computes realistic speed, free-flow time, and terrain multipliers', () => {
  seedFlatLand(...ORIGIN, 20);
  const p0 = ORIGIN;
  const p1 = offsetLL(ORIGIN, 10, 0);
  const straight = [p0, offsetLL(ORIGIN, 5, 0), p1];

  const evRail = evaluateInfraEdge(straight, 'rail');
  assert.ok(Math.abs(evRail.lengthKm - 10) < 0.01);
  assert.equal(evRail.designSpeedKmh, 120);
  assert.ok(Math.abs(evRail.freeFlowTimeMin - 5.0) < 0.05);
  assert.ok(evRail.cost > 0 && Number.isFinite(evRail.cost));
  assert.equal(evRail.mult, 1);

  // Over sea should increase cost significantly via water multiplier
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...ORIGIN);
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) _setTileForTest(tx + dx, ty + dy, 'sea');
  const evSea = evaluateInfraEdge(straight, 'rail');
  assert.ok(evSea.cost > evRail.cost * 4, `expected sea bridge/tunnel premium: ${evSea.cost} vs ${evRail.cost}`);
});

test('addEdgePath snaps endpoints and splits existing edge on T-junction', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  // Horizontal arterial from (0,0) to (4,0)
  const a = ORIGIN;
  const b = offsetLL(ORIGIN, 4, 0);
  const r1 = g.addEdgePath([a, offsetLL(ORIGIN, 2, 0), b], 'arterial');
  assert.equal(g.nodes.size, 2);
  assert.equal(g.edges.size, 1);

  // Continue from endpoint b to (6, 0) -> shares node b (no split)
  const c = offsetLL(ORIGIN, 6, 0);
  const r2 = g.addEdgePath([b, c], 'arterial');
  assert.equal(r2.fromNode.id, r1.toNode.id);
  assert.equal(r2.splitEvents.length, 0);
  assert.equal(g.nodes.size, 3);
  assert.equal(g.edges.size, 2);
  assert.equal(g.degree(r1.toNode.id), 2);

  // Branch north from midpoint (2, 0) to (2, 3) -> splits edge r1 into 2 edges!
  const mid = offsetLL(ORIGIN, 2, 0.01);
  const north = offsetLL(ORIGIN, 2, 3);
  const r3 = g.addEdgePath([mid, north], 'arterial');
  assert.equal(r3.splitEvents.length, 1);
  assert.equal(g.nodes.size, 5); // a, b, c, mid, north
  assert.equal(g.edges.size, 4); // (a-mid), (mid-b), (b-c), (mid-north)
  assert.equal(g.degree(r3.fromNode.id), 3);
});

test('placeFacilityOnEdge creates stations on rail and ICs on highway, and keeps fixed gateways safe', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  const railPath = arcThenStraight(ORIGIN, [1, 0], offsetLL(ORIGIN, 8, 1), 0.6).path;
  g.addEdgePath(railPath, 'rail');
  assert.equal(g.edges.size, 1);

  // Place station near middle of rail
  const stRes = g.placeFacilityOnEdge(offsetLL(ORIGIN, 4, 0.4), 'station', { snapKm: 0.8, name: '札幌駅' });
  assert.equal(stRes.ok, true);
  assert.equal(stRes.node.kind, 'station');
  assert.equal(stRes.node.name, '札幌駅');
  assert.equal(g.edges.size, 2); // rail was split into 2 edges at station

  // Reject duplicate station too close
  const dup = g.placeFacilityOnEdge(offsetLL(ORIGIN, 4.1, 0.4), 'station', { snapKm: 0.8, name: '重複駅' });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'duplicate');

  // Fixed gateway port cannot be removed without force
  const port = g.addNode({ id: 'gw-1', kind: 'port', ll: offsetLL(ORIGIN, 4, 0.7), name: '小樽港', fixed: true });
  assert.equal(g.removeNode(port.id), null);
  assert.ok(g.getNode(port.id));
});

test('getTransferLinks connects nearby intermodal nodes and removeEdge prunes orphan junctions', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  // Rail with station
  g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 6, 0)], 'rail');
  const st = g.placeFacilityOnEdge(offsetLL(ORIGIN, 3, 0), 'station', { name: '中央駅' }).node;

  // Arterial road passing within 0.3km of station
  const roadRes = g.addEdgePath([offsetLL(ORIGIN, 3, 0.3), offsetLL(ORIGIN, 3, 2.3)], 'arterial');
  // Port within 0.6km of station & road junction
  const port = g.addNode({ kind: 'port', ll: offsetLL(ORIGIN, 3.2, 0.4), name: '中央港' });

  const links = g.getTransferLinks();
  assert.ok(links.some((l) => (l.from === st.id && l.to === roadRes.fromNode.id) || (l.to === st.id && l.from === roadRes.fromNode.id)));
  assert.ok(links.some((l) => (l.from === port.id && l.to === st.id) || (l.to === port.id && l.from === st.id)));

  // Remove road edge -> both orphan road junctions should be pruned, station & port stay
  g.removeEdge(roadRes.edge.id);
  assert.equal(g.getNode(roadRes.fromNode.id), null);
  assert.equal(g.getNode(roadRes.toNode.id), null);
  assert.ok(g.getNode(st.id));
  assert.ok(g.getNode(port.id));
});

test('InfraGraph serialize / deserialize and toGeoJSON preserve topology', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();
  g.addNode({ id: 'gw-tomakomai', kind: 'port', ll: ORIGIN, name: '苫小牧港', fixed: true });
  g.addEdgePath([offsetLL(ORIGIN, 0.5, 0), offsetLL(ORIGIN, 5, 0)], 'highway');
  g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 0), 'ic', { name: '苫小牧IC' });

  const gj = g.toGeoJSON();
  assert.equal(gj.edges.features.length, 2);
  assert.equal(gj.nodes.features.length, 4);

  const saved = g.serialize();
  const g2 = new InfraGraph();
  g2.deserialize(saved);
  assert.equal(g2.nodes.size, g.nodes.size);
  assert.equal(g2.edges.size, g.edges.size);
  assert.equal(g2.getNode('gw-tomakomai').fixed, true);
  for (const [id, n] of g.nodes) {
    assert.equal(g2.degree(id), g.degree(id), `degree mismatch for ${n.id}`);
  }
});

test('arcThenStraight forms wide sweeping curves without sharp kinks when drawing smooth roads and rails', async () => {
  const { INFRA_EDGES } = await import('../js/config/constants.js');
  // 幹線道路で東向きから北東30°・距離4km先へ引く場合、大きく滑らかな円弧になること
  const target = offsetLL(ORIGIN, 4.0, 1.6);
  const res = arcThenStraight(ORIGIN, [1, 0], target, INFRA_EDGES.arterial.rCapKm);
  assert.ok(res.path.length >= 12, `expected smoothly tessellated arc, got ${res.path.length} points`);
  assert.ok(res.radiusKm > 3.5, `expected wide curve radius (>3.5km), got ${res.radiusKm}`);

  // 135°の鋭角折り返しでも発散せず安全に有限パスを返すこと
  const hairpinTarget = offsetLL(ORIGIN, -2.0, 1.5);
  const hp = arcThenStraight(ORIGIN, [1, 0], hairpinTarget, INFRA_EDGES.arterial.rCapKm);
  assert.ok(hp.path.length >= 10 && hp.path.length <= 200);
  assert.ok(Number.isFinite(hp.radiusKm) && hp.radiusKm > 0.2);
});

test('6 road tiers form monotonic capacity/speed/cost hierarchy and connect within general vs expressway groups', async () => {
  const { ROAD_EDGE_KINDS } = await import('../js/config/constants.js');
  const { edgeKindsCompatible } = await import('../js/model/graph.js');
  seedFlatLand(...ORIGIN, 20);
  assert.equal(ROAD_EDGE_KINDS.length, 6);

  const straight = [ORIGIN, offsetLL(ORIGIN, 2.5, 0), offsetLL(ORIGIN, 5, 0)];
  let prevCap = 0;
  let prevSpeed = 0;
  let prevCost = 0;
  for (const k of ROAD_EDGE_KINDS) {
    const ev = evaluateInfraEdge(straight, k);
    assert.ok(ev.capacity > prevCap, `${k} capacity (${ev.capacity}) should exceed previous (${prevCap})`);
    assert.ok(ev.designSpeedKmh > prevSpeed, `${k} speed (${ev.designSpeedKmh}) should exceed previous (${prevSpeed})`);
    assert.ok(ev.cost > prevCost, `${k} cost (${ev.cost}) should exceed previous (${prevCost})`);
    prevCap = ev.capacity;
    prevSpeed = ev.designSpeedKmh;
    prevCost = ev.cost;
  }

  // 一般幹線同士・高規格高速同士は直結でき、一般道と高速は直接結合しない（IC経由）
  assert.equal(edgeKindsCompatible('local_road', 'arterial'), true);
  assert.equal(edgeKindsCompatible('arterial', 'avenue'), true);
  assert.equal(edgeKindsCompatible('bypass', 'highway'), true);
  assert.equal(edgeKindsCompatible('highway', 'highway_wide'), true);
  assert.equal(edgeKindsCompatible('avenue', 'bypass'), false);
  assert.equal(edgeKindsCompatible('arterial', 'highway'), false);

  // 一般幹線同士のT字結合（avenue に local_road を接続）とバイパス/大動脈高速へのIC配置
  const g = new InfraGraph();
  const ave = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 4, 0)], 'avenue');
  const branch = g.addEdgePath([offsetLL(ORIGIN, 2, 0.01), offsetLL(ORIGIN, 2, 2)], 'local_road');
  assert.equal(branch.splitEvents.length, 1, 'local_road should split and T-connect into avenue');
  assert.ok(ave.edge);

  g.addEdgePath([offsetLL(ORIGIN, 0, 4), offsetLL(ORIGIN, 6, 4)], 'bypass');
  const bpIc = g.placeFacilityOnEdge(offsetLL(ORIGIN, 3, 4), 'ic', { snapKm: 0.6, name: 'バイパスIC' });
  assert.equal(bpIc.ok, true, 'IC should be placeable on urban bypass');

  g.addEdgePath([offsetLL(ORIGIN, 0, 7), offsetLL(ORIGIN, 6, 7)], 'highway_wide');
  const hwIc = g.placeFacilityOnEdge(offsetLL(ORIGIN, 3, 7), 'ic', { snapKm: 0.6, name: '大動脈IC' });
  assert.equal(hwIc.ok, true, 'IC should be placeable on 6-lane highway_wide');
});
