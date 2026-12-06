import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { DIFFICULTIES, MILESTONES } from '../js/config/progression.js';
import { evaluateEdgeFinance, issueBond, repayBond, serviceDebt, creditInfo, quoteBondRate, totalDebt } from '../js/sim/finance.js';
import { lockedBy, checkProgress } from '../js/sim/progress.js';
import { recordSnapshot, decodeSnapshot } from '../js/sim/timelapse.js';
import { autoGenerateLines } from '../js/model/lines.js';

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

function buildTown(game) {
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0.2, 0.2), off(0.2, 12.2)], 'arterial');
  graph.addEdgePath([off(0.4, 0.4), off(0.4, 12.4)], 'rail');
  graph.placeFacilityOnEdge(off(0.4, 0.4), 'station', { snapKm: 0.6, name: '南駅' });
  graph.placeFacilityOnEdge(off(0.4, 12.4), 'station', { snapKm: 0.6, name: '北駅' });
  autoGenerateLines(game.world);
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(0.5, 0.6), 1.0)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(0.5, 12.4), 0.9)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(1.2, 12.4), 0.6)) mesh.setZone(gx, gy, 'C_HIGH');
}

test('difficulty sets start money and unlock gating', () => {
  const easy = createGameState(region, { difficulty: 'easy' });
  const normal = createGameState(region, { difficulty: 'normal' });
  const hard = createGameState(region, { difficulty: 'hard' });
  assert.equal(easy.money, DIFFICULTIES.easy.startMoney);
  assert.equal(normal.money, DIFFICULTIES.normal.startMoney);
  assert.equal(hard.money, DIFFICULTIES.hard.startMoney);
  assert.equal(lockedBy(easy, 'shinkansen'), null, 'easy has no locks');
  assert.equal(lockedBy(normal, 'shinkansen')?.id, 'core');
  assert.equal(lockedBy(normal, 'airport')?.id, 'city');
  assert.equal(lockedBy(normal, 'rail'), null, 'conventional rail is always available');
  normal.milestoneIdx = MILESTONES.findIndex((m) => m.id === 'core');
  assert.equal(lockedBy(normal, 'shinkansen'), null, 'unlocked after reaching the milestone');
});

test('edge finance: rail fare revenue scales with flow; free roads earn nothing', () => {
  seedFlat();
  const game = createGameState(region);
  const g = game.world.graph;
  const rail = g.addEdgePath([off(0.4, 0.4), off(0.4, 10.4)], 'rail').edge;
  const road = g.addEdgePath([off(2, 0), off(2, 10)], 'arterial').edge;
  rail.flowPassenger = 0;
  evaluateEdgeFinance(rail);
  assert.equal(rail.revenue, 0);
  assert.ok(rail.profit < 0, 'empty line runs a deficit');
  rail.flowPassenger = 60000;
  evaluateEdgeFinance(rail);
  assert.ok(rail.revenue > 3e9, `busy line earns billions: ${rail.revenue}`);
  assert.ok(rail.profit > 0, 'busy line is profitable');
  road.flowPassenger = 30000;
  evaluateEdgeFinance(road);
  assert.equal(road.revenue, 0);
});

test('bonds: issue adds money, debt service amortizes to zero, repay early works', () => {
  const game = createGameState(region, { difficulty: 'normal' });
  const m0 = game.money;
  const r1 = quoteBondRate(game, 1e10);
  const r2 = quoteBondRate(game, 1.4e11);
  assert.ok(r2 > r1, 'bigger issuance costs more interest');
  const res = issueBond(game, 1e10);
  assert.ok(res.ok);
  assert.equal(game.money, m0 + 1e10);
  assert.equal(totalDebt(game), 1e10);
  assert.equal(issueBond(game, 1e13).ok, false, 'over credit limit is rejected');
  let paid = 0;
  for (let i = 0; i < 240; i++) paid += serviceDebt(game).paid;
  assert.equal(game.bonds.length, 0, 'bond fully repaid after its term');
  assert.ok(paid > 1e10, 'total repayment includes interest');
  issueBond(game, 1e10);
  game.money = 2e10;
  const rp = repayBond(game, game.bonds[0].id);
  assert.ok(rp.ok);
  assert.equal(game.bonds.length, 0);
  assert.ok(creditInfo(game).room > 0);
});

test('simulation earns fare revenue, awards milestones/achievements once, and records snapshots', () => {
  seedFlat();
  const game = createGameState(region, { difficulty: 'normal' });
  buildTown(game);
  const seen = [];
  for (let m = 0; m < 36; m++) {
    const res = stepSimulation(game);
    for (const ev of res.events) seen.push(ev.type === 'milestone' ? `m:${ev.milestone.id}` : ev.type === 'achievement' ? `a:${ev.achievement.id}` : ev.type);
    assert.ok(Number.isFinite(game.money));
  }
  const s = game.stats;
  assert.ok(s.transitRevenue > 0, 'rail line generates fare revenue');
  assert.ok(s.serviceCost > 0, 'public service cost is charged');
  assert.ok(Number.isFinite(s.netIncome));
  assert.ok(game.lines.length >= 1 && game.lines[0].name.includes('南'), `line named after stations: ${game.lines[0]?.name}`);
  assert.ok(game.satisfaction && game.satisfaction.overall > 0 && game.satisfaction.overall <= 1);
  assert.ok(seen.includes('m:town'), `reached town: ${seen}`);
  assert.ok(seen.includes('a:first_rail'));
  assert.equal(seen.filter((x) => x === 'a:first_rail').length, 1, 'achievement only once');
  assert.equal(checkProgress(game).filter((e) => e.type === 'milestone').length, 0, 'no repeated milestones');
  assert.equal(game.snapshots.length, 3, 'one snapshot per year');
  const snap = decodeSnapshot(game.snapshots[2]);
  let sum = 0;
  for (const v of snap.values()) sum += v;
  assert.ok(Math.abs(sum - game.snapshots[2].pop) <= snap.size, 'snapshot totals match');
});

test('progress state survives save/load round-trip', () => {
  seedFlat();
  const game = createGameState(region, { difficulty: 'hard' });
  buildTown(game);
  for (let m = 0; m < 14; m++) stepSimulation(game);
  issueBond(game, 1e10);
  recordSnapshot(game, { force: true });
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.equal(restored.difficulty, 'hard');
  assert.equal(restored.milestoneIdx, game.milestoneIdx);
  assert.deepEqual(restored.achievements, game.achievements);
  assert.equal(restored.bonds.length, 1);
  assert.equal(restored.bonds[0].balance, game.bonds[0].balance);
  assert.equal(restored.snapshots.length, game.snapshots.length);
  // 旧セーブ（難易度なし）は制限なしで復元
  const legacy = serializeGame(game);
  delete legacy.difficulty;
  assert.equal(deserializeGame(legacy, { sampleTerrain: false }).difficulty, 'easy');
});
