import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { applyTransitService } from '../js/model/lines.js';
import { junctionDelayMin, FLAT_JUNCTION_TPH } from '../js/model/operations.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);
function seed() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
}
// 本線 W(0)〜M(15)〜E(20)、x=10 の分岐点 J から北へ支線 N(10,10)
function wye({ branchGrade = null } = {}) {
  seed();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0, 0), off(20, 0)], 'rail');
  g.addEdgePath([off(10, 0), off(10, 10)], 'rail', branchGrade ? { grade: branchGrade } : {});
  const st = {};
  for (const [k, x, y] of [['W', 0, 0], ['M', 15, 0], ['E', 20, 0], ['N', 10, 10]]) {
    const n = g.placeFacilityOnEdge(off(x, y), 'station', { name: k }).node;
    g.setNodeLevel(n.id, 3);
    st[k] = n.id;
  }
  const J = [...g.nodes.values()].find((n) => g.edgesOf(n.id).filter((e) => e.mode === 'rail').length >= 3);
  return { game, g, st, J };
}

test('待ち時間の式：本数が増えるほど急に増え、上限で頭打ち', () => {
  assert.equal(junctionDelayMin(0), 0);
  assert.ok(junctionDelayMin(8) < junctionDelayMin(16));
  assert.ok(junctionDelayMin(16) < junctionDelayMin(26));
  assert.equal(junctionDelayMin(FLAT_JUNCTION_TPH * 2), 4);
});

test('平面分岐：分かれていく系統どうしは支障して遅れ、上限を超えると本数が絞られる', () => {
  const { game, g, st, J } = wye();
  assert.ok(J, '分岐点がある');
  const t = game.world.transit;
  const a = t.add({ stops: [st.W, st.E], tph: 10 });
  const b = t.add({ stops: [st.N, st.M], tph: 6 });
  applyTransitService(game.world);
  assert.equal(J.flatJunction, true);
  assert.equal(J.junctionTph, 16);
  assert.ok(J.junctionDelayMin > 0.3 && J.junctionDelayMin < 1.5, `遅れ ${J.junctionDelayMin}`);
  assert.ok(a.junctionDelays.length === 1 && b.junctionDelays.length === 1);
  assert.equal(a.turnFactor, 1);
  // 同じ線路をまっすぐ通るだけの系統どうしは支障しない
  const c = t.add({ stops: [st.W, st.E], tph: 4 });
  applyTransitService(game.world);
  assert.equal(J.junctionTph, 20, 'c も a と同じく支線と支障する');
  // 本数を増やすと上限超過
  a.tph = 20; b.tph = 16; t.remove(c.id);
  applyTransitService(game.world);
  assert.ok(J.junctionTph > FLAT_JUNCTION_TPH);
  assert.ok(a.turnFactor < 1 && a.junctionLimit?.nodeId === J.id);
  assert.equal(J.junctionDelayMin, 4);
});

test('立体交差化すると支障がなくなり、保存しても残る', () => {
  const { game, g, st, J } = wye();
  const t = game.world.transit;
  const a = t.add({ stops: [st.W, st.E], tph: 20 });
  const b = t.add({ stops: [st.N, st.M], tph: 16 });
  applyTransitService(game.world);
  const slow = a.route.timeMin;
  assert.ok(g.setFlyover(J.id, true));
  applyTransitService(game.world);
  assert.equal(J.flatJunction, false);
  assert.equal(J.gradeSeparated, true);
  assert.equal(a.turnFactor, 1);
  assert.ok(a.route.timeMin < slow);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), region).world.graph;
  assert.equal(g2.getNode(J.id).flyover, true);
  assert.equal(g.setFlyover(st.W, true) != null, true, '駅（鉄道ノード）も立体交差化できる');
});

test('支線を高架にした分岐は最初から立体交差（自動フライオーバー）', () => {
  const { game, st, J } = wye({ branchGrade: 'elevated' });
  const t = game.world.transit;
  t.add({ stops: [st.W, st.E], tph: 20 });
  t.add({ stops: [st.N, st.M], tph: 16 });
  applyTransitService(game.world);
  assert.equal(J.flatJunction, false);
  assert.equal(J.gradeSeparated, true);
});
