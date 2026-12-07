import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { InfraGraph } from '../js/model/graph.js';
import { junctionEdgeDelayMin, junctionGeometry, updateJunctionLoads } from '../js/model/junctions.js';
import { extraAllowed, extrasCapMult, extraCost, extrasUpkeepPerYear, busEdgeTimeMin, applyRoadsideAmenity } from '../js/model/roadDetails.js';
import { MeshGrid } from '../js/model/grid.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
_clearTilesForTest();
{ const { tx, ty } = _tileCoordsForTest(...BASE); for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15)); }

function cross() {
  const g = new InfraGraph();
  g.addEdgePath([off(0, 0), off(4, 0)], 'arterial', { tracks: 4 });
  g.addEdgePath([off(2, -2), off(2, 0)], 'local_road');
  g.addEdgePath([off(2, 0), off(2, 2)], 'local_road');
  const J = [...g.nodes.values()].find((n) => g.edgesOf(n.id).length >= 4);
  return { g, J };
}

test('道路の付帯設備：設置条件・容量・費用・保存', () => {
  const { g } = cross();
  const art = [...g.edges.values()].find((e) => e.kind === 'arterial');
  const loc = [...g.edges.values()].find((e) => e.kind === 'local_road');
  assert.equal(extraAllowed(art, 'bus_lane'), true);
  assert.equal(extraAllowed(loc, 'bus_lane'), false, '2車線にはバスレーンを置けない');
  const cap0 = art.capacity;
  assert.ok(g.setEdgeExtra(art.id, 'bus_lane', true));
  assert.ok(art.capacity < cap0 * 0.6, 'バスレーンで車の容量は 1 車線分（片側）減る');
  assert.equal(g.setEdgeExtra(loc.id, 'bus_lane', true), null);
  assert.ok(g.setEdgeExtra(art.id, 'trees', true));
  assert.ok(extraCost(art, 'trees') > 0);
  assert.ok(extrasUpkeepPerYear(g) > 0);
  // バスは渋滞の影響を受けない
  art.effectiveTimeMin = art.freeFlowTimeMin * 3;
  assert.equal(busEdgeTimeMin(art), art.freeFlowTimeMin);
  // 分割・保存で残る
  const data = g.serialize();
  const g2 = new InfraGraph();
  g2.deserialize(data);
  const a2 = g2.getEdge(art.id);
  assert.deepEqual(a2.extras.sort(), ['bus_lane', 'trees']);
  assert.ok(Math.abs(extrasCapMult(a2) - 0.5) < 1e-9);
  // 車線を減らすとバスレーンは外れる
  g2.upgradeEdge(a2.id, { tracks: 2 });
  assert.deepEqual(a2.extras, ['trees']);
  assert.ok(g2.toGeoJSON().edges?.features || g2.toGeoJSON().features);
});

test('沿道の地価・公害：街路樹・防音壁のある道路の周りのセル', () => {
  const g = new InfraGraph();
  const r = g.addEdgePath([off(0, 0), off(2, 0)], 'arterial');
  g.setEdgeExtra(r.edge.id, 'trees', true);
  g.setEdgeExtra(r.edge.id, 'noise_wall', true);
  const mesh = new MeshGrid();
  const [x, y] = toXY(off(1, 0));
  const near = mesh.getOrCreate(Math.floor(x / 0.25), Math.floor(y / 0.25), { sample: false });
  const far = mesh.getOrCreate(Math.floor(x / 0.25), Math.floor(y / 0.25) + 8, { sample: false });
  applyRoadsideAmenity({ mesh, graph: g });
  assert.ok(near.roadLv > 0.04 && near.roadPoll < -0.08);
  assert.equal(far.roadLv, 0);
});

test('交差点の制御：右折レーンで容量と待ち時間が改善、優先道路で主道路が速くなる', () => {
  const { g, J } = cross();
  assert.ok(J);
  for (const e of g.edges.values()) e.flowPassenger = 30000;
  updateJunctionLoads(g);
  const geo = junctionGeometry(g, J);
  const mainE = geo.arms[geo.main[0]].edge;
  const side = geo.arms.find((a) => geo.roles.get(a.edge.id) !== 'main').edge;
  const cap0 = J.capacity;
  const dSide0 = junctionEdgeDelayMin(g, J, side);
  const dMain0 = junctionEdgeDelayMin(g, J, mainE);
  assert.ok(g.setJunctionOption(J.id, 'turn_lanes', true));
  updateJunctionLoads(g);
  assert.ok(J.capacity > cap0 * 1.15);
  assert.ok(junctionEdgeDelayMin(g, J, side) < dSide0);
  g.setJunctionOption(J.id, 'turn_lanes', false);
  assert.ok(g.setJunctionOption(J.id, 'priority', true));
  updateJunctionLoads(g);
  assert.ok(junctionEdgeDelayMin(g, J, mainE) <= dMain0);
  assert.ok(junctionEdgeDelayMin(g, J, side) > junctionEdgeDelayMin(g, J, mainE));
  // 立体交差にすると制御オプションは外れる
  assert.ok(g.setJunctionControl(J.id, 'cloverleaf'));
  assert.equal(J.jopt, undefined);
  assert.equal(g.setJunctionOption(J.id, 'turn_lanes', true), null);
  // 保存
  g.setJunctionControl(J.id, 'signal');
  g.setJunctionOption(J.id, 'no_right', true);
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  assert.deepEqual(g2.getNode(J.id).jopt, ['no_right']);
});
