import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { InfraGraph } from '../js/model/graph.js';
import { passageCandidates, passageCost, passageTimeMin, passageLengthKm, walkTransferMin, passagesMaintPerYear, PASSAGE_MIN_COST } from '../js/model/passages.js';

setRefLat(getRegion('hokkaido').refLat);
const BASE = [141.35, 43.06];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };

function scene() {
  const g = new InfraGraph();
  const a = g.addNode({ kind: 'station', ll: off(0, 0), name: '大通' });
  const b = g.addNode({ kind: 'station', ll: off(0.6, 0), name: 'すすきの' });
  const far = g.addNode({ kind: 'station', ll: off(3, 0), name: '遠い駅' });
  return { g, a, b, far };
}

test('少し離れた駅は候補に出て、通路を作ると速い乗換リンクができる', () => {
  const { g, a, b, far } = scene();
  const cand = passageCandidates(g, a.id);
  assert.deepEqual(cand.map((c) => c.id), [b.id]);
  assert.ok(!cand.some((c) => c.id === far.id));
  // 0.6km 離れた在来線駅どうしは自動の乗換リンクがない（0.35km まで）
  const before = g.getTransferLinks().filter((l) => (l.from === a.id && l.to === b.id) || (l.from === b.id && l.to === a.id));
  assert.equal(before.length, 0);
  const p = g.addPassage(a.id, b.id, 'underground');
  assert.ok(p);
  assert.equal(g.addPassage(b.id, a.id, 'deck'), null, '同じ駅どうしは 1 本まで');
  const link = g.getTransferLinks().find((l) => l.passage === p.id);
  assert.ok(link && link.transfer);
  assert.ok(link.timeMin < walkTransferMin(a, b), `${link.timeMin} < ${walkTransferMin(a, b)}`);
  assert.equal(passageCandidates(g, a.id).length, 0, '結んだ駅は候補から外れる');
});

test('費用・時間：地下通路は高いが速く、デッキは安い。短くても最低費用がかかる', () => {
  const { a, b } = scene();
  const len = passageLengthKm(a, b);
  assert.ok(passageCost('underground', len) > passageCost('deck', len));
  assert.ok(passageTimeMin('underground', len) < passageTimeMin('deck', len));
  assert.equal(passageCost('deck', 0.01), PASSAGE_MIN_COST);
});

test('通路は保存・復元され、駅を撤去すると通路も消える', () => {
  const { g, a, b } = scene();
  const p = g.addPassage(a.id, b.id, 'deck');
  assert.ok(passagesMaintPerYear(g) > 0);
  const g2 = new InfraGraph();
  g2.deserialize(JSON.parse(JSON.stringify(g.serialize())));
  assert.deepEqual(g2.passages, [{ id: p.id, a: a.id, b: b.id, kind: 'deck' }]);
  g2.removeNode(b.id);
  assert.equal(g2.passages.length, 0);
  assert.equal(g.removePassage(p.id).id, p.id);
  assert.equal(g.passages.length, 0);
  assert.equal(new InfraGraph().addPassage('x', 'y', 'deck'), null);
});
