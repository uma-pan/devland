import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { applyTransitService } from '../js/model/lines.js';
import { requiredCars, settleFleet, salvageValue, DEPOT_LEVELS, NO_DEPOT_KM, depotUpkeepPerYear } from '../js/model/fleet.js';
import { trainsNeeded } from '../js/model/operations.js';
import { STOCKS } from '../js/config/rollingStock.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const off = (dx, dy) => { const [x, y] = toXY(BASE); return toLL([x + dx, y + dy]); };

// 南北 12km の線路に 南・中・北 の 3 駅、南の 6km 先に車両基地を置ける駅
function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const g = game.world.graph;
  g.addEdgePath([off(0.4, -5.6), off(0.4, 12.4)], 'rail');
  const d = g.placeFacilityOnEdge(off(0.4, -5.6), 'station', { snapKm: 0.6, name: '基地前' }).node;
  const s = g.placeFacilityOnEdge(off(0.4, 0.4), 'station', { snapKm: 0.6, name: '南駅' }).node;
  const n = g.placeFacilityOnEdge(off(0.4, 12.4), 'station', { snapKm: 0.6, name: '北駅' }).node;
  const line = game.world.transit.add({ name: '本線', stops: [s.id, n.id], tph: 6 });
  applyTransitService(game.world);
  return { game, g, s, n, d, line };
}

test('必要両数（予備込み）の車両を買い、本数を減らすと売却する', () => {
  const { game, line } = town();
  const need = requiredCars(line);
  const st = STOCKS[line.stockId];
  assert.ok(need >= trainsNeeded(line) * st.baseCars);
  const m0 = game.money;
  const ev = settleFleet(game);
  assert.equal(ev[0].kind, 'buy');
  assert.equal(line.fleet.cars, need);
  assert.equal(m0 - game.money, need * st.pricePerCar);
  assert.equal(settleFleet(game).length, 0, '足りていれば何もしない');
  game.world.transit.update(line.id, { tph: 2 });
  applyTransitService(game.world);
  const m1 = game.money;
  const ev2 = settleFleet(game);
  assert.equal(ev2[0].kind, 'sell');
  assert.ok(game.money > m1 && game.money - m1 < (need - line.fleet.cars) * st.pricePerCar * 0.31);
  assert.ok(salvageValue(st, 10, 0) > salvageValue(st, 10, 120));
});

test('耐用年数で更新、車両費導入前のセーブは初回無償、保有車両は保存される', () => {
  const { game, line } = town();
  settleFleet(game);
  const st = STOCKS[line.stockId];
  line.fleet.age = st.lifeYears * 12 - 1;
  const m0 = game.money;
  const ev = settleFleet(game, { advanceMonth: true });
  assert.equal(ev[0].kind, 'renew');
  assert.equal(line.fleet.age, 0);
  assert.equal(m0 - game.money, line.fleet.cars * st.pricePerCar);
  const raw = JSON.parse(JSON.stringify(serializeGame(game)));
  const g2 = deserializeGame(raw, { sampleTerrain: false });
  assert.deepEqual(g2.world.transit.get(line.id).fleet, line.fleet);
  assert.equal(g2.fleetReady, true);
  // 旧セーブ：fleetReady も fleet もない → 初回は無償で保有
  delete raw.fleetReady;
  for (const l of raw.transit.lines) delete l.fleet;
  const old = deserializeGame(raw, { sampleTerrain: false });
  applyTransitService(old.world);
  const mOld = old.money;
  settleFleet(old);
  assert.equal(old.money, mOld);
  assert.ok(old.world.transit.get(line.id).fleet.cars > 0);
});

test('車両基地から遠いと回送費、終点近くに基地を置くと減る', () => {
  const { game, g, s, d, line } = town();
  assert.equal(line.depotId, null);
  assert.equal(line.deadheadKm, NO_DEPOT_KM);
  const far = line.deadheadCost;
  assert.ok(far > 0);
  g.setDepot(d.id, 1);
  applyTransitService(game.world);
  assert.equal(line.depotId, d.id);
  assert.ok(Math.abs(line.deadheadKm - 6) < 0.5, `回送 ${line.deadheadKm}km`);
  assert.ok(line.deadheadCost < far);
  assert.ok(d.depotUsed > 0);
  g.setDepot(s.id, 1);
  applyTransitService(game.world);
  assert.equal(line.depotId, s.id, '経路上の基地が優先');
  assert.equal(line.deadheadCost, 0);
  assert.equal(depotUpkeepPerYear(g), DEPOT_LEVELS[1].upkeep * 2);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.equal(g2.world.graph.getNode(s.id).depot, 1);
});
