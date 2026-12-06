import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { analyzeProfile, profileSVG, GRADE_LIMIT_PERMIL } from '../js/model/profile.js';
import { nearestStationFromNode, STATION_LEVELS } from '../js/sim/stationInfo.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };
const xOf = (lon) => toXY([lon, BASE[1]])[0] - toXY(BASE)[0];

test('profile: a steep hill exceeds the grade limit and needs a tunnel; water needs a bridge', () => {
  const path = [off(0, 0), off(10, 0)];
  // 4〜6km に高さ 200m の山
  const hill = (lon) => { const x = xOf(lon); return x > 4 && x < 6 ? 200 : 10; };
  const p = analyzeProfile(path, { kind: 'rail', elevFn: hill });
  assert.ok(p.known);
  assert.ok(p.overLimit, `max ground ${p.maxGroundPermil}`);
  assert.ok(p.tunnelKm > 0.5, `tunnel ${p.tunnelKm}`);
  assert.ok(p.maxTrackPermil <= GRADE_LIMIT_PERMIL.rail + 1);
  assert.ok(p.structRanges.some((r) => r.s === 'tunnel'));
  assert.ok(profileSVG(p).startsWith('<svg'));

  const sea = (lon) => { const x = xOf(lon); return x > 3 && x < 5 ? NaN : 5; };
  const q = analyzeProfile(path, { kind: 'rail', elevFn: sea });
  assert.ok(q.bridgeKm > 1.5 && q.bridgeKm < 2.6, `bridge ${q.bridgeKm}`);
  assert.equal(q.tunnelKm, 0);

  // 地下で敷けば全線トンネル扱い・勾配超過の警告なし
  const u = analyzeProfile(path, { kind: 'subway', grade: 'underground', elevFn: hill });
  assert.equal(u.overLimit, false);
  assert.ok(u.tunnelKm > 9.5);

  // 地形未取得
  assert.equal(analyzeProfile(path, { kind: 'rail', elevFn: () => undefined }).known, false);
});

test('previewCrossings counts new level crossings only for surface rail/road', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(0, -3), off(0, 3)], 'arterial');
  g.addEdgePath([off(2, -3), off(2, 3)], 'arterial');
  g.addEdgePath([off(5, -3), off(5, 3)], 'arterial', { grade: 'elevated' });
  const path = [off(-1, 0), off(6, 0)];
  assert.equal(g.previewCrossings(path, 'rail', 'surface').length, 2);
  assert.equal(g.previewCrossings(path, 'rail', 'elevated').length, 0);
  assert.equal(g.previewCrossings(path, 'monorail').length, 0);
  g.addEdgePath([off(-1, 1), off(6, 1)], 'rail');
  assert.equal(g.previewCrossings([off(1, -2), off(1, 2)], 'arterial', 'surface').length, 1);
});

test('auto station conversion, nearest station along rail and station levels survive save', () => {
  const g = new InfraGraph();
  g.addEdgePath([off(0, 0), off(0, 4)], 'rail');
  const st = g.placeFacilityOnEdge(off(0, 0), 'station', { snapKm: 0.3, name: '始発駅' });
  assert.ok(st.ok);
  const r = g.addEdgePath([off(0, 4), off(0, 7)], 'rail', { fromSnapKm: 0.05 });
  const near = nearestStationFromNode(g, r.toNode.id);
  assert.ok(near && Math.abs(near.km - 7) < 0.2, JSON.stringify(near?.km));
  assert.ok(g.convertNodeToFacility(r.toNode.id, 'station', '終点駅'));
  assert.equal(nearestStationFromNode(g, r.toNode.id).km, 0);
  assert.equal(g.convertNodeToFacility(r.toNode.id, 'station', 'x'), null, 'already a facility');

  const n = g.setNodeLevel(st.node.id, 3);
  assert.equal(n.capacity, 60000 * 3);
  assert.equal(STATION_LEVELS.length, 3);
  const g2 = new InfraGraph();
  g2.deserialize(g.serialize());
  assert.equal(g2.getNode(st.node.id).level, 3);
  assert.equal(g2.getNode(st.node.id).capacity, 180000);
  assert.equal(g2.getNode(r.toNode.id).kind, 'station');
});

test('single track: long station gaps limit trains; a passing station in between raises the limit', async () => {
  const { TransitLines, applyTransitService, singleTrackSegments, serviceCapacityFor } = await import('../js/model/lines.js');
  const { diagramSVG } = await import('../js/view/diagram.js');
  const g = new InfraGraph();
  g.addEdgePath([off(0, 0), off(0, 24)], 'local_rail');
  const a = g.placeFacilityOnEdge(off(0, 0), 'station', { snapKm: 0.3, name: 'A駅' }).node;
  const b = g.placeFacilityOnEdge(off(0, 24), 'station', { snapKm: 0.3, name: 'B駅' }).node;
  const world = { graph: g, transit: new TransitLines() };
  const line = world.transit.add({ stops: [a.id, b.id], tph: 6 });
  applyTransitService(world);
  const segs = singleTrackSegments(g, line.route);
  assert.equal(segs.length, 1);
  assert.ok(segs[0].limit <= 2, `limit ${segs[0].limit}`);
  assert.ok(line.overTph, 'too many trains for a 24km single-track gap');
  const e = g.getEdge(line.route.edgeIds[0]);
  assert.ok(e.serviceCapacity < serviceCapacityFor('local_rail', 6) * 0.5, 'capacity capped');
  // 中間に交換駅を置くと区間が半分になり本数上限が上がる
  g.placeFacilityOnEdge(off(0, 12), 'station', { snapKm: 0.3, name: '中駅' });
  applyTransitService(world);
  const segs2 = singleTrackSegments(g, line.route);
  assert.equal(segs2.length, 2);
  assert.ok(segs2[0].limit > segs[0].limit);
  // 複線なら制約なし
  for (const id of line.route.edgeIds) g.upgradeEdge(id, { tracks: 2 });
  applyTransitService(world);
  assert.equal(singleTrackSegments(g, line.route).length, 0);
  assert.equal(line.overTph, false);
  // ダイヤグラム
  const svg = diagramSVG(g, line.route, { tph: 4 });
  assert.ok(svg.includes('<polyline') && svg.includes('中'));
});

test('plans survive save/load', async () => {
  const { createGameState, serializeGame, deserializeGame } = await import('../js/model/world.js');
  const game = createGameState(region, { difficulty: 'easy' });
  game.plans = [{ id: 'P1', path: [off(0, 0), off(1, 1)], kind: 'rail', tracks: 2, maxSpeedKmh: 120, grade: 'surface', cost: 1e9, lengthKm: 1.4 }];
  const back = deserializeGame(serializeGame(game), { sampleTerrain: false });
  assert.equal(back.plans.length, 1);
  assert.equal(back.plans[0].kind, 'rail');
});
