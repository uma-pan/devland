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

  // Allow close station spacing (e.g. 150m for trams/urban rail)
  const closeSt = g.placeFacilityOnEdge(offsetLL(ORIGIN, 4.15, 0.4), 'station', { snapKm: 0.8, name: '近接電停' });
  assert.equal(closeSt.ok, true);

  // Reject physically overlapping station (<45m)
  const dup = g.placeFacilityOnEdge(offsetLL(ORIGIN, 4.02, 0.4), 'station', { snapKm: 0.8, name: '重複駅' });
  assert.equal(dup.ok, false);
  assert.ok(dup.reason === 'duplicate' || dup.reason === 'occupied');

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

test('4 customizable road classes scale capacity, cost, divider, and serialize custom lanes/speeds', async () => {
  const { ROAD_EDGE_KINDS: ALL_ROADS, INFRA_EDGES: DEFS } = await import('../js/config/constants.js');
  const { edgeKindsCompatible } = await import('../js/model/graph.js');
  seedFlatLand(...ORIGIN, 20);
  // ランプ（連絡路）を除く4つの道路クラス
  const ROAD_EDGE_KINDS = ALL_ROADS.filter((k) => !DEFS[k].ramp);
  assert.equal(ROAD_EDGE_KINDS.length, 4);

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

  // 国道はデフォルト2車線60km/hで、車線数(2→6)や最高速度(40→80)のカスタムで容量・速度・費用が変わること
  const art2 = evaluateInfraEdge(straight, 'arterial', 2, 60);
  const art6 = evaluateInfraEdge(straight, 'arterial', 6, 60);
  const artSlow = evaluateInfraEdge(straight, 'arterial', 2, 40);
  const artFast = evaluateInfraEdge(straight, 'arterial', 2, 80);
  assert.equal(art2.tracks, 2);
  assert.equal(art6.tracks, 6);
  assert.equal(art6.capacity, art2.capacity * 3);
  assert.ok(art6.cost >= art2.cost * 2.15, `6-lane arterial should cost much more than 2-lane (${art6.cost} vs ${art2.cost})`);
  assert.equal(artSlow.designSpeedKmh, 40);
  assert.equal(artFast.designSpeedKmh, 80);
  assert.ok(artFast.cost > artSlow.cost, 'higher design speed should increase construction cost');

  // 高速道路の暫定2車線70km/hと8車線120km/hの比較
  const hw2 = evaluateInfraEdge(straight, 'highway', 2, 70);
  const hw8 = evaluateInfraEdge(straight, 'highway', 8, 120);
  assert.equal(hw8.capacity, hw2.capacity * 4);
  assert.equal(hw2.designSpeedKmh, 70);
  assert.equal(hw8.designSpeedKmh, 120);

  // 一般幹線同士・高規格高速同士は直結でき、一般道と高速は直接結合しない（IC経由）
  assert.equal(edgeKindsCompatible('local_road', 'arterial'), true);
  assert.equal(edgeKindsCompatible('arterial', 'avenue'), true);
  assert.equal(edgeKindsCompatible('bypass', 'highway'), true);
  assert.equal(edgeKindsCompatible('highway', 'highway_wide'), true);
  assert.equal(edgeKindsCompatible('arterial', 'bypass'), false);
  assert.equal(edgeKindsCompatible('arterial', 'highway'), false);

  // 車線数に応じた中央分離帯フラグとカスタム速度・車線数のセーブ往復
  const g = new InfraGraph();
  const r2 = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 4, 0)], 'arterial', { tracks: 2, maxSpeedKmh: 50 });
  const r6 = g.addEdgePath([offsetLL(ORIGIN, 0, 2), offsetLL(ORIGIN, 4, 2)], 'arterial', { tracks: 6, maxSpeedKmh: 80 });
  const gj = g.toGeoJSON();
  const f2 = gj.edges.features.find((f) => f.properties.id === r2.edge.id);
  const f6 = gj.edges.features.find((f) => f.properties.id === r6.edge.id);
  assert.equal(f2.properties.hasDivider, false, '2-lane arterial should not render a median divider');
  assert.equal(f6.properties.hasDivider, true, '6-lane arterial should render a median divider');
  assert.ok(f6.properties.w > f2.properties.w, '6-lane arterial should render wider than 2-lane');

  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  const e2Restored = g2.getEdge(r2.edge.id);
  const e6Restored = g2.getEdge(r6.edge.id);
  assert.equal(e2Restored.tracks, 2);
  assert.equal(e2Restored.targetSpeedKmh, 50);
  assert.equal(e6Restored.tracks, 6);
  assert.equal(e6Restored.targetSpeedKmh, 80);

  // 旧セーブ互換（avenue / highway_wide）も正常に配置・IC接続可能
  g.addEdgePath([offsetLL(ORIGIN, 0, 4), offsetLL(ORIGIN, 6, 4)], 'bypass');
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 3, 4), 'ic', { snapKm: 0.6, name: 'バイパスIC' }).ok, true);
  g.addEdgePath([offsetLL(ORIGIN, 0, 7), offsetLL(ORIGIN, 6, 7)], 'highway_wide');
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 3, 7), 'ic', { snapKm: 0.6, name: '大動脈IC' }).ok, true);
});

test('7 rail varieties including monorail support cross-connection, station placement, and subway hill mitigation', async () => {
  const { RAIL_EDGE_KINDS } = await import('../js/config/constants.js');
  const { edgeKindsCompatible } = await import('../js/model/graph.js');
  seedFlatLand(...ORIGIN, 20);
  assert.equal(RAIL_EDGE_KINDS.length, 7);
  assert.ok(RAIL_EDGE_KINDS.includes('monorail'));

  // 在来系5種（tram / local_rail / rail / commuter_rail / subway）は相互直結でき、モノレール・新幹線とは別軌間
  assert.equal(edgeKindsCompatible('tram', 'local_rail'), true);
  assert.equal(edgeKindsCompatible('local_rail', 'rail'), true);
  assert.equal(edgeKindsCompatible('rail', 'commuter_rail'), true);
  assert.equal(edgeKindsCompatible('commuter_rail', 'subway'), true);
  assert.equal(edgeKindsCompatible('monorail', 'monorail'), true);
  assert.equal(edgeKindsCompatible('monorail', 'rail'), false);
  assert.equal(edgeKindsCompatible('rail', 'shinkansen'), false);
  assert.equal(edgeKindsCompatible('subway', 'shinkansen'), false);

  const g = new InfraGraph();
  g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 5, 0)], 'tram');
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 0), 'station', { snapKm: 0.6, name: '電停' }).ok, true);

  g.addEdgePath([offsetLL(ORIGIN, 0, 0.2), offsetLL(ORIGIN, 5, 0.2)], 'monorail');
  const monoSt = g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 0.2), 'station', { snapKm: 0.6, name: 'モノレール駅' });
  assert.equal(monoSt.ok, true);
  // 近接する在来/電停駅とモノレール駅は徒歩乗換で接続されること
  assert.ok(g.getTransferLinks().some((l) => l.from === monoSt.node.id || l.to === monoSt.node.id));

  g.addEdgePath([offsetLL(ORIGIN, 0, 2), offsetLL(ORIGIN, 5, 2)], 'subway');
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 2), 'station', { snapKm: 0.6, name: '地下鉄駅' }).ok, true);

  g.addEdgePath([offsetLL(ORIGIN, 0, 4), offsetLL(ORIGIN, 5, 4)], 'shinkansen');
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 4), 'station', { snapKm: 0.6, name: '誤駅' }).ok, false);
  assert.equal(g.placeFacilityOnEdge(offsetLL(ORIGIN, 2.5, 4), 'shinkansen_station', { snapKm: 0.6, name: '新幹線駅' }).ok, true);

  // 山岳・丘陵地形では地下鉄の地形倍率上昇が地上在来幹線より大幅に抑えられること
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...ORIGIN);
  const hillyTile = new Float32Array(256 * 256);
  for (let py = 0; py < 256; py++) {
    for (let px = 0; px < 256; px++) {
      hillyTile[py * 256 + px] = 80 + Math.sin(px * 0.28) * 90 + Math.cos(py * 0.25) * 60;
    }
  }
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) _setTileForTest(tx + dx, ty + dy, hillyTile);
  const path = Array.from({ length: 21 }, (_, i) => offsetLL(ORIGIN, i * 0.25, 0));
  const evSurface = evaluateInfraEdge(path, 'rail');
  const evSubway = evaluateInfraEdge(path, 'subway');
  assert.ok(evSubway.mult < evSurface.mult, `subway terrain mult (${evSubway.mult}) should be lower than surface rail (${evSurface.mult})`);
});

test('winding / curvy routes decelerate realistically compared to straight routes', () => {
  seedFlatLand(...ORIGIN, 20);
  const straight = Array.from({ length: 41 }, (_, i) => offsetLL(ORIGIN, i * 0.15, 0));
  // 同じ約6km区間をS字連続カーブ（振幅0.22km、半波長0.6km）で蛇行するルート
  const winding = Array.from({ length: 61 }, (_, i) => {
    const x = i * 0.1;
    const y = Math.sin(x * Math.PI / 0.6) * 0.22;
    return offsetLL(ORIGIN, x, y);
  });

  const evRoadStraight = evaluateInfraEdge(straight, 'highway', 4, 100);
  const evRoadWinding = evaluateInfraEdge(winding, 'highway', 4, 100);
  assert.equal(evRoadStraight.designSpeedKmh, 100);
  assert.equal(evRoadStraight.curvePenaltyKmh, 0);
  // 最小半径約170mのS字が続く（設計100km/hなら半径460m以上が必要）。道路構造令並みの横加速度で約75km/h前後
  assert.ok(
    evRoadWinding.designSpeedKmh <= 80,
    `winding highway should decelerate significantly from 100km/h, got ${evRoadWinding.designSpeedKmh}km/h`,
  );
  assert.ok(evRoadWinding.curvePenaltyKmh >= 20, `expected curvePenaltyKmh >= 20, got ${evRoadWinding.curvePenaltyKmh}`);
  assert.ok(evRoadWinding.freeFlowTimeMin > evRoadStraight.freeFlowTimeMin * 1.4);

  // 新幹線は急カーブで大幅に減速する一方、路面電車は急カーブ耐性が高いこと
  const evShinkStraight = evaluateInfraEdge(straight, 'shinkansen');
  const evShinkWinding = evaluateInfraEdge(winding, 'shinkansen');
  const evTramStraight = evaluateInfraEdge(straight, 'tram');
  const evTramWinding = evaluateInfraEdge(winding, 'tram');
  const shinkRatio = evShinkWinding.designSpeedKmh / evShinkStraight.designSpeedKmh;
  const tramRatio = evTramWinding.designSpeedKmh / evTramStraight.designSpeedKmh;
  assert.ok(shinkRatio < 0.45, `shinkansen should heavily decelerate on tight S-curves, ratio=${shinkRatio}`);
  assert.ok(tramRatio > shinkRatio + 0.25, `tram (${tramRatio}) should keep much higher speed ratio than shinkansen (${shinkRatio})`);
});

test('zoomed-in precision drawing allows close parallel roads, short segments, and tight T-branches without false snapping', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  // 既存道路 (0,0) -> (0.5, 0)
  const base = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 0.5, 0)], 'arterial');
  assert.ok(base);

  // 30m (0.03km) 離れた並行道路を未スナップ (fromSnapKm=0, toSnapKm=0) で引いても既存道路へ吸い付かないこと
  const parallel = g.addEdgePath(
    [offsetLL(ORIGIN, 0.05, 0.03), offsetLL(ORIGIN, 0.45, 0.03)],
    'arterial',
    { fromSnapKm: 0, toSnapKm: 0 },
  );
  assert.ok(parallel);
  assert.equal(parallel.splitEvents.length, 0);
  assert.equal(g.edges.size, 2);

  // 25m (0.025km) の短い接続道路が縮退せずに引けること
  const shortSeg = g.addEdgePath(
    [offsetLL(ORIGIN, 0.2, 0.03), offsetLL(ORIGIN, 0.2, 0.055)],
    'local_road',
    { fromSnapKm: 0.01, toSnapKm: 0 },
  );
  assert.ok(shortSeg && shortSeg.edge.lengthKm >= 0.02);

  // 既存端点から 25m (0.025km) の位置へ拡大時スナップ半径(0.015km)で分岐しても端点に吸収されずT字分割されること
  const hit = g.findNearestEdgePoint(offsetLL(ORIGIN, 0.025, 0.002), 0.015, (e) => e.id === base.edge.id);
  assert.ok(hit);
  assert.equal(hit.atStart, false, '25m away from start node should not collapse to atStart when zoomed in');
});

test('surface rail x surface road creates level crossings while elevated/underground and rail x rail do not', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  // 東西の地上国道と南北の地上在来線が交差 -> 踏切 1 箇所
  const roadRes = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 4, 0)], 'arterial', { grade: 'surface' });
  const baseCap = roadRes.edge.baseCapacity;
  const baseTime = roadRes.edge.baseFreeFlowTimeMin;
  const railRes = g.addEdgePath([offsetLL(ORIGIN, 2, -2), offsetLL(ORIGIN, 2, 2)], 'rail', { grade: 'surface' });

  const crossings = g.getCrossings();
  assert.equal(crossings.length, 1, 'surface rail crossing surface road should create 1 level crossing');
  assert.equal(roadRes.edge.crossingCount, 1);
  assert.equal(railRes.edge.crossingCount, 1);
  assert.ok(roadRes.edge.capacity < baseCap, 'level crossing should reduce road capacity');
  assert.ok(roadRes.edge.freeFlowTimeMin > baseTime, 'level crossing should add waiting delay to road');
  assert.equal(g.toGeoJSON().crossings.features.length, 1);

  // 鉄道同士の交差では踏切ができないこと
  g.addEdgePath([offsetLL(ORIGIN, 0, 1), offsetLL(ORIGIN, 4, 1)], 'local_rail', { grade: 'surface' });
  assert.equal(g.getCrossings().length, 1, 'rail x rail intersection must not create a level crossing');

  // 高架・地下の鉄道と地上道路の交差では踏切ができないこと
  g.addEdgePath([offsetLL(ORIGIN, 1, -2), offsetLL(ORIGIN, 1, 2)], 'rail', { grade: 'elevated' });
  g.addEdgePath([offsetLL(ORIGIN, 3, -2), offsetLL(ORIGIN, 3, 2)], 'subway', { grade: 'underground' });
  assert.equal(g.getCrossings().length, 1, 'elevated/underground rail must not create level crossings');
});

test('surface tram tracing a road reduces road car capacity while elevated monorail preserves 100% road capacity', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  const roadA = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 4, 0)], 'arterial', { tracks: 4, grade: 'surface' }).edge;
  const roadB = g.addEdgePath([offsetLL(ORIGIN, 0, 2), offsetLL(ORIGIN, 4, 2)], 'arterial', { tracks: 4, grade: 'surface' }).edge;
  const baseCapA = roadA.baseCapacity;
  const baseCapB = roadB.baseCapacity;

  // 路面電車（地上）が roadA の上をなぞる -> 併用軌道で車容量が低下
  g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 4, 0)], 'tram', { grade: 'surface' });
  // モノレール（高架）が roadB の上をなぞる -> 車容量は維持される
  g.addEdgePath([offsetLL(ORIGIN, 0, 2), offsetLL(ORIGIN, 4, 2)], 'monorail', { grade: 'elevated' });

  g.recomputeRoadRailInteractions();
  assert.equal(roadA.tramShared, true);
  assert.ok(roadA.capacity < baseCapA * 0.85, `tram-shared road capacity (${roadA.capacity}) should drop below base (${baseCapA})`);
  assert.equal(roadB.tramShared, false);
  assert.equal(roadB.capacity, baseCapB, `monorail-traced road capacity (${roadB.capacity}) must remain at full base (${baseCapB})`);
  assert.equal(g.getCrossings().length, 0, 'tram and monorail tracing roads should not generate railway barrier crossings');
});

test('upgradeEdge and getConnectedChainEdges upgrade lanes/speed/grade, remove crossings, and persist grade in v3 saves', () => {
  seedFlatLand(...ORIGIN, 20);
  const g = new InfraGraph();

  // 2区間の連続した地上道路と、それに交差する地上鉄道を作成
  const r1 = g.addEdgePath([ORIGIN, offsetLL(ORIGIN, 2, 0)], 'arterial', { tracks: 2, maxSpeedKmh: 60, grade: 'surface' });
  const r2 = g.addEdgePath([offsetLL(ORIGIN, 2, 0), offsetLL(ORIGIN, 4, 0)], 'arterial', { tracks: 2, maxSpeedKmh: 60, grade: 'surface' });
  const rail = g.addEdgePath([offsetLL(ORIGIN, 1, -2), offsetLL(ORIGIN, 1, 2)], 'rail', { tracks: 2, maxSpeedKmh: 120, grade: 'surface' });

  assert.equal(g.getCrossings().length, 1);

  // 連続区間検出
  const chainIds = g.getConnectedChainEdges(r1.edge.id);
  assert.equal(chainIds.length, 2);
  assert.ok(chainIds.includes(r1.edge.id) && chainIds.includes(r2.edge.id));

  // 既存道路を 6車線・80km/h へアップグレード
  for (const id of chainIds) {
    assert.ok(g.upgradeEdge(id, { kind: 'arterial', tracks: 6, maxSpeedKmh: 80, grade: 'surface' }));
  }
  assert.equal(r1.edge.tracks, 6);
  assert.equal(r1.edge.targetSpeedKmh, 80);
  assert.equal(r2.edge.tracks, 6);

  // 既存鉄道を高架化へアップグレード -> 踏切が解消されること！
  assert.ok(g.upgradeEdge(rail.edge.id, { kind: 'rail', tracks: 4, maxSpeedKmh: 130, grade: 'elevated' }));
  assert.equal(rail.edge.grade, 'elevated');
  assert.equal(rail.edge.tracks, 4);
  assert.equal(g.getCrossings().length, 0, 'upgrading rail to elevated should eliminate level crossing');
  assert.equal(r1.edge.crossingCount, 0);

  // v3 セーブ往復で grade ('elevated') とカスタム線数・速度が保持されること
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  const restoredRail = g2.getEdge(rail.edge.id);
  assert.equal(restoredRail.grade, 'elevated');
  assert.equal(restoredRail.tracks, 4);
  assert.equal(restoredRail.targetSpeedKmh, 130);
  assert.equal(g2.getCrossings().length, 0);
});




test('rounded save coordinates and densely traced vertices do not count as sharp curves', () => {
  seedFlatLand(...ORIGIN, 20);
  const round = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];
  // 5m 間隔の直線（保存時の丸めで頂点が最大約1mずれる）
  const straight = Array.from({ length: 43 }, (_, i) => round(offsetLL(ORIGIN, i * 0.005, i * 0.0001)));
  assert.equal(evaluateInfraEdge(straight, 'bypass', 4, 80).designSpeedKmh, 80);
  // 半径400mのゆるいカーブ（10m 間隔）は 80km/h のまま
  const R = 0.4;
  const gentle = Array.from({ length: 22 }, (_, i) => { const a = (i * 0.01) / R; return round(offsetLL(ORIGIN, R * Math.sin(a), R * (1 - Math.cos(a)))); });
  assert.equal(evaluateInfraEdge(gentle, 'bypass', 4, 80, 'elevated').designSpeedKmh, 80);
  // 半径50mの急カーブはしっかり減速する
  const r = 0.05;
  const tight = Array.from({ length: 16 }, (_, i) => { const a = (i * 0.005) / r; return offsetLL(ORIGIN, r * Math.sin(a), r * (1 - Math.cos(a))); });
  assert.ok(evaluateInfraEdge(tight, 'bypass', 4, 80).designSpeedKmh < 40);
});
