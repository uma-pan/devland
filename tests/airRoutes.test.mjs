import test from 'node:test';
import assert from 'node:assert/strict';
import { InfraGraph } from '../js/model/graph.js';
import { computeAirRoutes, refFare, fareMult, freqMult, distanceFactor, greatCircleKm, sanitizeAirRoutes, suggestRoute, SEATS_PER_FLIGHT, MAX_FLIGHTS } from '../js/model/airRoutes.js';
import { computeTransportFinance } from '../js/sim/finance.js';

function mkGraph() {
  const g = new InfraGraph();
  const a = g.addNode({ kind: 'airport', ll: [141.69, 42.78], name: '新千歳空港' });
  const b = g.addNode({ kind: 'airport', ll: [144.19, 43.04], name: '釧路空港' });
  return { g, a, b };
}

test('距離・運賃・便数の基本式', () => {
  const km = greatCircleKm(141.692, 42.775, 139.781, 35.549);
  assert.ok(km > 780 && km < 860, `新千歳〜羽田 ${km}`);
  assert.ok(refFare(km) > 17000 && refFare(km) < 22000);
  assert.equal(distanceFactor(100), 0);
  assert.ok(distanceFactor(400) < distanceFactor(800));
  assert.ok(fareMult(refFare(800) / 2, 800) > 1);
  assert.ok(fareMult(refFare(800) * 2, 800) < 1);
  assert.ok(freqMult(1) < freqMult(6));
  assert.ok(Math.abs(freqMult(6) - 1) < 0.05);
  const s = sanitizeAirRoutes([{ to: 'HND', flights: 99, fare: 5 }, { to: 'HND', flights: 1, fare: 9000 }, { bad: 1 }]);
  assert.equal(s.length, 1);
  assert.equal(s[0].flights, MAX_FLIGHTS);
  assert.equal(s[0].fare, 1000);
});

test('自動の空港は需要をそのまま、行き先別に推計', () => {
  const { g, a } = mkGraph();
  const pot = new Map([[a.id, 10000]]);
  const r = computeAirRoutes(g, pot, 'hokkaido');
  assert.equal(r.ride.has(a.id), false, '自動は上書きしない');
  assert.equal(a.airEstimate[0].to, 'HND', '一番は羽田');
  const sum = a.airEstimate.reduce((x, c) => x + c.demand, 0);
  assert.ok(sum > 9000 && sum <= 10001, `推計の合計 ${sum}`);
});

test('路線を設定すると乗客は路線だけ・座席で頭打ち・収支が出る', () => {
  const { g, a } = mkGraph();
  const pot = new Map([[a.id, 10000]]);
  computeAirRoutes(g, pot, 'hokkaido');
  g.setAirRoutes(a.id, [suggestRoute(a, 'HND')]);
  let r = computeAirRoutes(g, pot, 'hokkaido');
  const st = a.airRouteStats[0];
  assert.ok(r.ride.get(a.id) > 0 && r.ride.get(a.id) < 10000);
  assert.ok(st.lf > 0.5 && st.lf <= 1);
  assert.ok(r.revenue > 0 && r.cost > 0);
  // 1便だけだと座席で頭打ち
  g.setAirRoutes(a.id, [{ to: 'HND', flights: 1, fare: st.fare }]);
  r = computeAirRoutes(g, pot, 'hokkaido');
  assert.equal(r.ride.get(a.id), 2 * SEATS_PER_FLIGHT);
  // 運賃を上げると乗客は減る（座席に余裕がある便数で比べる）
  g.setAirRoutes(a.id, [{ to: 'HND', flights: 30, fare: 15000 }]);
  const cheap = computeAirRoutes(g, pot, 'hokkaido').ride.get(a.id);
  g.setAirRoutes(a.id, [{ to: 'HND', flights: 30, fare: 40000 }]);
  const dear = computeAirRoutes(g, pot, 'hokkaido').ride.get(a.id);
  assert.ok(cheap > dear);
  // 空の配列は運休
  g.setAirRoutes(a.id, []);
  assert.equal(computeAirRoutes(g, pot, 'hokkaido').ride.get(a.id), 0);
});

test('地域内の空港どうしの路線は両方の需要が乗る・セーブで保たれる・収支に入る', () => {
  const { g, a, b } = mkGraph();
  const pot = new Map([[a.id, 10000], [b.id, 3000]]);
  computeAirRoutes(g, pot, 'hokkaido');
  const toB = a.airEstimate.find((c) => c.to === `node:${b.id}`);
  assert.ok(toB, '釧路行きが候補');
  g.setAirRoutes(a.id, [{ to: `node:${b.id}`, flights: 10, fare: refFare(toB.km) }]);
  const r = computeAirRoutes(g, pot, 'hokkaido');
  assert.ok(a.airRouteStats[0].demand > toB.demand, '相手側の需要も乗る');
  assert.equal(r.ride.has(b.id), false, '相手が自動なら相手の利用者は上書きしない');
  const g2 = new InfraGraph();
  g2.deserialize(JSON.parse(JSON.stringify(g.serialize())));
  assert.deepEqual(g2.getNode(a.id).airRoutes, a.airRoutes);
  assert.equal(g2.getNode(b.id).airRoutes, undefined);
  g.airRoutes = r;
  const fin = computeTransportFinance(g);
  assert.equal(fin.airRevenue, r.revenue);
});

test('地域ごとの行き先', () => {
  const g = new InfraGraph();
  const h = g.addNode({ kind: 'airport', ll: [139.78, 35.55], name: '羽田' });
  computeAirRoutes(g, new Map([[h.id, 50000]]), 'kanto');
  assert.equal(h.airEstimate[0].to, 'CTS');
  assert.ok(!h.airEstimate.some((c) => c.to === 'HND'));
});
