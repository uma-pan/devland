import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState } from '../js/model/world.js';
import { corridorFrom, projectOnCorridor, offsetPolylineXY, planParallel, parallelOffsetKm, slicePolyline, commitParallel } from '../js/model/parallel.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
const rel = (ll) => { const p = toXY(ll); return [p[0] - B[0], p[1] - B[1]]; };
function seed() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
}

test('オフセット：直線は平行移動、直角の折れはマイターで角が保たれる', () => {
  const xy = [[0, 0], [1, 0], [1, 1]];
  const o = offsetPolylineXY(xy, 0.01); // 左（北・西側）へ 10m
  assert.ok(Math.abs(o[0][1] - 0.01) < 1e-9);
  assert.ok(Math.abs(o[1][0] - 0.99) < 1e-9 && Math.abs(o[1][1] - 0.01) < 1e-9, '内側の角');
  assert.ok(Math.abs(o[2][0] - 0.99) < 1e-9);
  const s = slicePolyline(xy, [0, 1, 2], 0.5, 1.5);
  assert.deepEqual(s.map((p) => p.map((v) => Math.round(v * 100) / 100)), [[0.5, 0], [1, 0], [1, 0.5]]);
});

test('間隔：複線＋複線は密着 8m・ホーム分 17m', () => {
  assert.ok(Math.abs(parallelOffsetKm('rail', 2, 'rail', 2, 'tight') - 0.008) < 1e-9);
  assert.ok(Math.abs(parallelOffsetKm('rail', 2, 'rail', 2, 'platform') - 0.017) < 1e-9);
});

test('回廊は駅を通り抜け、分岐点ではまっすぐ続く線へ進む', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(6, 0)], 'rail');
  g.addEdgePath([off(6, 0), off(6, 3)], 'rail');
  g.addEdgePath([off(6, 0), off(9, 0)], 'rail');
  g.placeFacilityOnEdge(off(2, 0), 'station', { name: 'A駅' });
  g.placeFacilityOnEdge(off(4, 0), 'station', { name: 'B駅' });
  const e0 = [...g.edges.values()].find((e) => Math.abs(rel(e.path[0])[0]) < 0.01 || Math.abs(rel(e.path[e.path.length - 1])[0]) < 0.01);
  const cor = corridorFrom(g, e0.id);
  assert.equal(cor.edgeIds.length, 4, '0→A→B→分岐→9 の 4 区間（直角の分岐線には入らない）');
  assert.ok(Math.abs(cor.lengthKm - 9) < 0.02);
  const pr = projectOnCorridor(cor, toXY(off(3, -0.2)));
  assert.ok(Math.abs(pr.s - 3) < 0.05 && pr.dist > 0.19);
});

test('並走線を独立したエッジとして敷き、元線の駅の隣に相対式の駅を並べる', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(6, 0)], 'rail', { tracks: 2 });
  g.placeFacilityOnEdge(off(2, 0), 'station', { name: 'A駅' });
  g.placeFacilityOnEdge(off(4, 0), 'station', { name: 'B駅' });
  const edgesBefore = new Set(g.edges.keys());
  const cor = corridorFrom(g, [...g.edges.keys()][0]);
  const startS = projectOnCorridor(cor, toXY(off(1, 0))).s;
  const endS = projectOnCorridor(cor, toXY(off(5, 0))).s;
  const side = projectOnCorridor(cor, toXY(off(3, 0.05))).side;
  const plan = planParallel(g, cor, startS, endS, side, { kind: 'rail', tracks: 2, spacing: 'platform' });
  assert.equal(plan.stations.length, 2);
  const res = commitParallel(g, plan, { kind: 'rail', tracks: 2 });
  assert.ok(res);
  const newEdges = [...g.edges.values()].filter((e) => !edgesBefore.has(e.id));
  assert.ok(newEdges.length >= 3, '駅で分割された新しい区間');
  // 元線は変わらない
  for (const id of edgesBefore) assert.ok(g.getEdge(id), '元線のエッジは残る');
  // 新線は北側に 17m ずれている
  for (const e of newEdges) for (const p of e.path) assert.ok(Math.abs(rel(p)[1] - 0.017) < 0.002, `y=${rel(p)[1]}`);
  // 新線の駅は同名で、元線の駅とは乗換リンクでつながる
  const sts = [...g.nodes.values()].filter((n) => n.kind === 'station');
  assert.equal(sts.length, 4);
  assert.equal(sts.filter((n) => n.name === 'A駅').length, 2);
  const links = g.getTransferLinks();
  const a = sts.filter((n) => n.name === 'A駅').map((n) => n.id);
  const link = links.find((l) => a.includes(l.from) && a.includes(l.to));
  assert.ok(link && link.timeMin <= 2, '同じホームの向かい側なので乗換は短い');
  // 元線と新線はつながっていない（独立）
  const newNodeIds = new Set(newEdges.flatMap((e) => [e.from, e.to]));
  for (const id of edgesBefore) { const e = g.getEdge(id); assert.ok(!newNodeIds.has(e.from) && !newNodeIds.has(e.to)); }
});

test('並走線の端が分岐線の上に来ても、分岐線にはつながない', () => {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(4, 0)], 'rail');
  g.addEdgePath([off(4, 0), off(4, 3)], 'rail'); // 分岐（北へ）
  g.addEdgePath([off(4, 0), off(7, 0)], 'rail');
  const e0 = [...g.edges.values()].find((e) => e.path.some((p) => Math.abs(rel(p)[0]) < 0.01));
  const cor = corridorFrom(g, e0.id);
  const branch = [...g.edges.values()].find((e) => Math.abs(rel(e.path[0])[0] - rel(e.path[e.path.length - 1])[0]) < 0.01);
  const plan = planParallel(g, cor, 0, cor.lengthKm, projectOnCorridor(cor, toXY(off(2, 0.1))).side, { kind: 'rail', tracks: 2 });
  // 分岐点の真上（s=4）までを敷く
  const sJ = projectOnCorridor(cor, toXY(off(4, 0))).s;
  const side = projectOnCorridor(cor, toXY(off(2, 0.1))).side;
  const plan1 = planParallel(g, cor, projectOnCorridor(cor, toXY(off(0, 0))).s, sJ, side, { kind: 'rail', tracks: 2, spacing: 'tight' });
  const before = g.edges.size;
  const r = commitParallel(g, plan1, { kind: 'rail', tracks: 2 });
  assert.ok(r);
  assert.equal(g.edges.size, before + 1, '分岐線は分割されない');
  assert.ok(g.getEdge(branch.id));
  assert.ok(plan.path.length >= 2);
  // 続きを敷くと前の並走線の端につながる
  const plan2 = planParallel(g, cor, sJ, projectOnCorridor(cor, toXY(off(7, 0))).s, side, { kind: 'rail', tracks: 2, spacing: 'tight' });
  const r2 = commitParallel(g, plan2, { kind: 'rail', tracks: 2 });
  assert.ok(r2.fromNode.id === r.toNode.id || r2.toNode.id === r.toNode.id, '並走線どうしは続く');
});
