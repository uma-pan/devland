import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation, recomputeDerivedState } from '../js/sim/step.js';
import { computeLineRoute, applyTransitService, autoGenerateLines, serveNewStation, serviceCapacityFor } from '../js/model/lines.js';
import { computeNetworkState } from '../js/sim/network.js';
import { lineTrainCost, rankSections } from '../js/sim/finance.js';
import { generateChirps } from '../js/sim/chirps.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };

function seedFlat(radius = 3) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(15));
  }
}

// 南北 12km の線路に 南・中・北 の 3 駅
function railTown() {
  seedFlat();
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0.4, 0.4), off(0.4, 12.4)], 'rail');
  const s = g.placeFacilityOnEdge(off(0.4, 0.4), 'station', { snapKm: 0.6, name: '南駅' }).node;
  const m = g.placeFacilityOnEdge(off(0.4, 6.4), 'station', { snapKm: 0.6, name: '中駅' }).node;
  const n = g.placeFacilityOnEdge(off(0.4, 12.4), 'station', { snapKm: 0.6, name: '北駅' }).node;
  return { game, g, s, m, n };
}

test('line route follows rail and stops at every station on the way', () => {
  const { game, g, s, m, n } = railTown();
  const line = game.world.transit.add({ stops: [s.id, n.id], tph: 6 });
  const r = computeLineRoute(g, line);
  assert.ok(r.valid);
  assert.ok(Math.abs(r.lengthKm - 12) < 0.6, `length ${r.lengthKm}`);
  assert.deepEqual(r.stations, [s.id, m.id, n.id]);
  assert.equal(computeLineRoute(g, { stops: [s.id] }).valid, false, 'needs 2 stops');
});

test('track without a line has no service and cannot be used by passengers', () => {
  const { game, g, s, n } = railTown();
  applyTransitService(game.world);
  for (const e of g.edges.values()) if (e.mode === 'rail') assert.equal(e.serviceTph, 0);
  let net = computeNetworkState(g);
  assert.equal(net.travelTime('rail', s.id, n.id), Infinity, 'no line → no rail trip');
  game.world.transit.add({ stops: [s.id, n.id], tph: 4 });
  applyTransitService(game.world);
  const served = [...g.edges.values()].filter((e) => e.mode === 'rail');
  assert.ok(served.every((e) => e.serviceTph === 4 && e.lineIds.length === 1));
  assert.equal(g.getNode(s.id).serviceTph, 4);
  net = computeNetworkState(g);
  const t = net.travelTime('rail', s.id, n.id);
  assert.ok(Number.isFinite(t) && t > 0, `served trip ${t}`);
});

test('more trains per hour raises capacity and train cost', () => {
  const { game, g, s, n } = railTown();
  const line = game.world.transit.add({ stops: [s.id, n.id], tph: 2 });
  applyTransitService(game.world);
  // 回送費（車両基地との往復）は編成数に比例するので除いて比べる
  const c2 = lineTrainCost(line) - line.deadheadCost;
  const cap2 = [...g.edges.values()].find((e) => e.mode === 'rail').serviceCapacity;
  game.world.transit.update(line.id, { tph: 10 });
  applyTransitService(game.world);
  const c10 = lineTrainCost(line) - line.deadheadCost;
  const cap10 = [...g.edges.values()].find((e) => e.mode === 'rail').serviceCapacity;
  assert.ok(Math.abs(c10 / c2 - 5) < 0.01, `cost scales with tph: ${c2} → ${c10}`);
  assert.ok(cap10 > cap2 * 4.9);
  assert.equal(serviceCapacityFor('rail', 10), cap10);
});

test('auto lines, new station extension and save/load round-trip', () => {
  const { game, g, s, n } = railTown();
  const created = autoGenerateLines(game.world);
  assert.equal(created.length, 1, 'one line covers the whole corridor');
  assert.equal(autoGenerateLines(game.world).length, 0, 'idempotent');
  // 北へ線路を延ばして新駅 → 既存系統が延伸される
  g.addEdgePath([off(0.4, 12.4), off(0.4, 18.4)], 'rail');
  const far = g.placeFacilityOnEdge(off(0.4, 18.4), 'station', { snapKm: 0.6, name: '遠駅' }).node;
  const res = serveNewStation(game.world, far.id);
  assert.equal(res.action, 'extended');
  applyTransitService(game.world);
  assert.ok(g.getNode(far.id).serviceTph > 0);
  game.world.transit.update(created[0].id, { tph: 12, fare: 1.5, color: '#123456' });
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  const l = restored.world.transit.all()[0];
  assert.equal(l.tph, 12);
  assert.equal(l.fare, 1.5);
  assert.equal(l.color, '#123456');
  assert.equal(l.stops.length, game.world.transit.all()[0].stops.length);
  assert.ok(s && n);
});

test('higher fares earn more per rider but carry fewer passengers', () => {
  function run(fare) {
    const { game, g } = railTown();
    autoGenerateLines(game.world);
    game.world.transit.update(game.world.transit.all()[0].id, { fare, tph: 10 });
    for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 0.6), 1.0)) game.world.mesh.setZone(gx, gy, 'R_HIGH');
    for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 12.4), 0.9)) game.world.mesh.setZone(gx, gy, 'O_HIGH');
    g.addEdgePath([off(0.2, 0.2), off(0.2, 12.2)], 'arterial');
    for (let i = 0; i < 18; i++) stepSimulation(game);
    const rail = [...g.edges.values()].filter((e) => e.mode === 'rail');
    return rail.reduce((a, e) => a + (e.flowPassenger || 0), 0);
  }
  const cheap = run(0.6);
  const pricey = run(2.0);
  assert.ok(cheap > pricey, `cheap ${cheap} > pricey ${pricey}`);
});

test('tax policy: higher rates collect more tax, budget scales service cost', () => {
  const { game } = railTown();
  autoGenerateLines(game.world);
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 0.6), 1.0)) game.world.mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 12.4), 0.9)) game.world.mesh.setZone(gx, gy, 'O_HIGH');
  for (let i = 0; i < 12; i++) stepSimulation(game);
  recomputeDerivedState(game);
  const base = { tax: game.stats.tax, svc: game.stats.serviceCost };
  game.policy = { tax: { R: 20, C: 20, O: 20, I: 20 }, budget: 150 };
  recomputeDerivedState(game);
  assert.ok(game.stats.tax > base.tax * 1.5, `${base.tax} → ${game.stats.tax}`);
  assert.ok(Math.abs(game.stats.serviceCost / base.svc - 1.5) < 0.05);
  assert.ok(game.stats.taxBy.R > 0 && game.stats.taxBy.O > 0);
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.equal(restored.policy.tax.R, 20);
  assert.equal(restored.policy.budget, 150);
});

test('chirps react to unserved stations and high taxes, honoring cooldowns', () => {
  const { game } = railTown();
  game.stats = { pop: 5000, demand: {} };
  game.satisfaction = { overall: 0.6, parts: {} };
  game.policy = { tax: { R: 25, C: 10, O: 10, I: 10 }, budget: 100 };
  applyTransitService(game.world);
  const rnd = () => 0.01;
  const state = { cooldown: {}, seenLines: {} };
  const topics = new Set();
  for (let m = 0; m < 6; m++) {
    game.monthIndex = m;
    for (const c of generateChirps(game, [], { rnd, state })) {
      topics.add(c.topic);
      assert.ok(c.handle && c.text && c.avatar);
    }
  }
  assert.ok(topics.has('unserved') || topics.has('taxR_hi'), [...topics].join(','));
  const st2 = { cooldown: {}, seenLines: {} };
  game.monthIndex = 10;
  const first = generateChirps(game, [{ type: 'milestone', milestone: { id: 'town', title: '町' } }], { rnd, state: st2 });
  assert.ok(first.some((c) => c.topic === 'ms:town'));
});

test('station site info: neighbors along track and catchment demand', async () => {
  const { stationSiteInfo } = await import('../js/sim/stationInfo.js');
  const { game, g } = railTown();
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 3.2), 0.6)) {
    const c = game.world.mesh.getOrCreate(gx, gy);
    game.world.mesh.setZone(gx, gy, 'R_HIGH');
    c.pop = 100;
  }
  const hit = g.findNearestEdgePoint(off(0.4, 3.4), 0.5, (e) => e.mode === 'rail');
  const info = stationSiteInfo(game.world, hit);
  assert.equal(info.neighbors.length, 2);
  const names = info.neighbors.map((x) => x.node.name).sort();
  assert.deepEqual(names, ['中駅', '南駅']);
  assert.ok(Math.abs(info.neighbors[0].km - 3) < 0.5 && Math.abs(info.neighbors[1].km - 3) < 0.5, JSON.stringify(info.neighbors.map((x) => x.km)));
  assert.ok(info.demand.pop > 0 && info.demand.zoned > 0);
});

test('demand map: desire lines are marked served only when both ends reach a served line', async () => {
  const { computeDemandMap } = await import('../js/sim/demand.js');
  const { game, g, s, n } = railTown();
  const put = (dx, dy, zone, pop, jobs) => {
    for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(dx, dy), 0.5)) {
      const c = game.world.mesh.getOrCreate(gx, gy);
      game.world.mesh.setZone(gx, gy, zone);
      c.pop = pop;
      c.jobs.office = jobs;
    }
  };
  put(0.5, 0.6, 'R_HIGH', 400, 0);
  put(0.5, 12.2, 'O_HIGH', 0, 500);
  put(8, 6, 'O_HIGH', 0, 500);
  applyTransitService(game.world);
  let res = computeDemandMap(game.world);
  assert.ok(res.pairs.length >= 2);
  assert.ok(res.pairs.every((p) => p.status !== 'served'), 'no line yet');
  game.world.transit.add({ stops: [s.id, n.id], tph: 6 });
  applyTransitService(game.world);
  res = computeDemandMap(game.world);
  const sn = res.pairs.find((p) => p.status === 'served');
  assert.ok(sn, 'south-north demand served by the line');
  assert.ok(res.pairs.some((p) => p.status === 'partial'), 'east office has no station');
  assert.ok(g);
});

test('consist scales capacity and cost; policies have effects and costs', async () => {
  const { buildYearReport } = await import('../js/sim/yearReport.js');
  const { game, g, s, n } = railTown();
  const line = game.world.transit.add({ stops: [s.id, n.id], tph: 6, consist: 1 });
  applyTransitService(game.world);
  const cost1 = lineTrainCost(line);
  const cap1 = [...g.edges.values()].find((e) => e.mode === 'rail').serviceCapacity;
  game.world.transit.update(line.id, { consist: 2 });
  applyTransitService(game.world);
  assert.ok(Math.abs([...g.edges.values()].find((e) => e.mode === 'rail').serviceCapacity - cap1 * 2) <= 1, '両数を倍にすると輸送力も倍（丸め誤差 1 人まで）');
  const cost2 = lineTrainCost(line);
  assert.ok(cost2 > cost1 && cost2 < cost1 * 2, `${cost1} → ${cost2}`);
  // 通勤定期割引で実質運賃が下がる
  applyTransitService(game.world, { fareScale: 0.8 });
  assert.ok(Math.abs(g.getNode(s.id).fareMult - 0.8) < 1e-9);
  // 政策費用と保存
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 0.6), 1.0)) game.world.mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 12.4), 0.9)) game.world.mesh.setZone(gx, gy, 'O_HIGH');
  for (let i = 0; i < 13; i++) stepSimulation(game);
  game.policy = { tax: { R: 10, C: 10, O: 10, I: 10 }, budget: 100, flags: { tod: true, parkride: true } };
  recomputeDerivedState(game);
  assert.ok(game.stats.policyCost > 0);
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.deepEqual(restored.policy.flags, { tod: true, parkride: true });
  assert.equal(restored.world.transit.all()[0].consist, 2);
  const rep = buildYearReport(game);
  assert.ok(rep && rep.grade && rep.hints.length >= 1);
});

test('express skips stations, is faster, and a new station on its route becomes a stop', () => {
  const { game, g, s, m, n } = railTown();
  const local = game.world.transit.add({ stops: [s.id, n.id], tph: 6 });
  applyTransitService(game.world);
  const tLocal = computeNetworkState(g).travelTime('rail', s.id, n.id);
  game.world.transit.update(local.id, { express: true });
  applyTransitService(game.world);
  const r = local.route;
  assert.deepEqual(r.stations, [s.id, n.id]);
  assert.deepEqual(r.passed, [m.id]);
  assert.equal(g.getNode(m.id).serviceTph, 0, 'passed station has no stopping trains');
  assert.equal(g.getNode(m.id).throughTph, 6);
  const tExp = computeNetworkState(g).travelTime('rail', s.id, n.id);
  assert.ok(tExp < tLocal, `${tExp} < ${tLocal}`);
  // 保存・読込で快速設定が残る
  const back = deserializeGame(serializeGame(game));
  assert.equal(back.world.transit.get(local.id).express, true);
  // 通過駅に新駅 → 快速の停車駅に追加
  const x = g.placeFacilityOnEdge(off(0.4, 9.4), 'station', { snapKm: 0.6, name: '新駅' }).node;
  const res = serveNewStation(game.world, x.id);
  assert.equal(res.action, 'stopAdded');
  assert.deepEqual(game.world.transit.get(local.id).stops, [s.id, x.id, n.id]);
});

test('fine-grained service: off-peak tph, service hours and cars change cost/capacity and survive save', async () => {
  const { effectiveTph, dailyTrains, carsFor, consistForCars } = await import('../js/config/transit.js');
  const { game, g, s, n } = railTown();
  const line = game.world.transit.add({ stops: [s.id, n.id], tph: 8 });
  // 既定（終日同じ・5〜23時）は従来どおり tph と一致
  assert.equal(effectiveTph(line), 8);
  assert.equal(dailyTrains(line), 8 * 18);
  applyTransitService(game.world);
  const cost0 = lineTrainCost(line);
  const cap0 = [...g.edges.values()].find((e) => e.mode === 'rail').serviceCapacity;
  // 日中を減らすと車両費は大きく減るが、ラッシュ時の本数（線路容量の判定）は維持
  game.world.transit.update(line.id, { tphOff: 3 });
  applyTransitService(game.world);
  const e1 = [...g.edges.values()].find((e) => e.mode === 'rail');
  assert.equal(e1.peakTph, 8);
  assert.ok(e1.serviceTph < 8 && e1.serviceTph > 3, `eff ${e1.serviceTph}`);
  assert.ok(lineTrainCost(line) < cost0 * 0.6, 'off-peak cut saves train cost');
  assert.ok(e1.serviceCapacity < cap0 && e1.serviceCapacity > cap0 * 0.5);
  // 終電を翌1時まで延ばすと本数・費用が増える
  const c1 = lineTrainCost(line);
  game.world.transit.update(line.id, { last: 25 });
  assert.ok(lineTrainCost(line) > c1);
  assert.equal(line.last, 25);
  // 両数 ⇄ 編成倍率
  assert.equal(carsFor('rail', 1), 8);
  assert.equal(carsFor('rail', consistForCars('rail', 11)), 11);
  game.world.transit.update(line.id, { consist: consistForCars('rail', 12), fare: 1.35, tph: 11 });
  // 範囲外は丸める
  game.world.transit.update(line.id, { tph: 99 });
  assert.equal(line.tph, 30);
  game.world.transit.update(line.id, { tph: 11 });
  const back = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  const l2 = back.world.transit.get(line.id);
  assert.equal(l2.tph, 11);
  assert.equal(l2.tphOff, 3);
  assert.equal(l2.last, 25);
  assert.equal(l2.first, 5);
  assert.equal(l2.fare, 1.35);
  assert.equal(carsFor('rail', l2.consist), 12);
  // tphOff 未設定の系統は終日同じ本数のまま保存される
  const l3 = game.world.transit.add({ stops: [s.id, n.id], tph: 5 });
  const back2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.equal(back2.world.transit.get(l3.id).tphOff, undefined);
  assert.equal(effectiveTph(back2.world.transit.get(l3.id)), 5);
});

test('airport ridership scales with the catchment population (realistic air demand)', () => {
  const { game, g } = railTown();
  const mesh = game.world.mesh;
  g.addEdgePath([off(0.2, 0.2), off(0.2, 12.2)], 'arterial');
  g.addEdgePath([off(0.2, 6.2), off(6, 6)], 'arterial');
  g.addNode({ kind: 'airport', ll: off(6, 6), name: '空港' });
  autoGenerateLines(game.world);
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(0.5, 0.6), 1.4)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(0.5, 12.4), 1.0)) mesh.setZone(gx, gy, 'O_HIGH');
  // ライフライン（C2）が足りないと 4 万人ほどで成長が止まるので、施設をそろえておく
  ['power_plant', 'water_plant', 'sewage_plant', 'incinerator'].forEach((kind, i) => game.world.buildings.add({ kind, ll: off(3 + i * 0.6, 6.4) }));
  for (let m = 0; m < 36; m++) stepSimulation(game);
  const ap = [...g.nodes.values()].find((n) => n.kind === 'airport');
  const pop = game.stats.pop;
  // 勢力圏人口1人あたり年2〜6回程度（地方空港の実績相当）
  const perCapitaYear = (ap.ridership * 365) / pop;
  assert.ok(pop > 50000, `pop ${pop}`);
  assert.ok(perCapitaYear > 2 && perCapitaYear < 6, `air trips/person/year ${perCapitaYear.toFixed(2)} (${ap.ridership}/day, pop ${pop})`);
});

test('区間損益：列車運行費を区間長で按分し、駅間ごとにランキングできる', () => {
  const { game, g, s, n } = railTown();
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 0.6), 1.2)) game.world.mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(off(0.5, 12.4), 1.0)) game.world.mesh.setZone(gx, gy, 'O_HIGH');
  const line = game.world.transit.add({ stops: [s.id, n.id], tph: 6 });
  for (let m = 0; m < 24; m++) stepSimulation(game);
  const rails = [...g.edges.values()].filter((e) => e.mode === 'rail');
  const tc = lineTrainCost(game.world.transit.get(line.id));
  const alloc = rails.reduce((a, e) => a + e.trainCostAlloc, 0);
  assert.ok(tc > 0 && Math.abs(alloc - tc) / tc < 0.01, `alloc ${alloc} vs ${tc}`);
  for (const e of rails) assert.equal(e.sectionProfit, Math.round(e.profit - e.trainCostAlloc));
  const sec = rankSections(g, game.world.transit);
  assert.equal(sec.length, 2);
  assert.deepEqual(sec.map((x) => x.name).sort(), ['中駅〜北駅', '南駅〜中駅'].sort());
  const sum = sec.reduce((a, x) => a + x.profit, 0);
  assert.ok(Math.abs(sum - rails.reduce((a, e) => a + e.sectionProfit, 0)) <= 2);
  // 走る系統がない線路は収入ゼロで赤字
  g.addEdgePath([off(3, 0.4), off(3, 3.4)], 'rail');
  recomputeDerivedState(game);
  const idle = [...g.edges.values()].find((e) => e.mode === 'rail' && e.trainCostAlloc === 0 && e.lengthKm > 2);
  assert.ok(idle && idle.sectionProfit < 0);
  const f = g.toGeoJSON().edges.features.find((x) => x.properties.id === idle.id).properties;
  assert.equal(f.rv, 1);
  assert.ok(f.pk < 0);
});

test('駅 OD：駅ペア別の流量と市区町村の鉄道分担率', async () => {
  const { buildStationOD } = await import('../js/sim/traffic.js');
  const { railStars } = await import('../js/config/places.js');
  const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const m = new Map([[0, Float64Array.from([0, 30, 10])], [1, Float64Array.from([25, 0, 0])]]);
  const od = buildStationOD(m, new Map([[0, { walk: 40, road: 0, hub: 0, transfer: 5 }]]), nodes);
  assert.equal(od.get('a').total, 30 + 10 + 25);
  assert.deepEqual(od.get('a').dest.map((x) => x.id), ['b', 'c']);
  assert.deepEqual(od.get('a').orig.map((x) => x.id), ['b']);
  assert.equal(od.get('c').orig[0].trips, 10);
  assert.equal(od.get('a').access.walk, 40);
  assert.equal(railStars(0.01), 1);
  assert.equal(railStars(0.2), 4);
  assert.equal(railStars(0.5), 5);
});
