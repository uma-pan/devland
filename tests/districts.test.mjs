import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest, sampleTerrain } from '../js/terrain.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { stepSimulation } from '../js/sim/step.js';
import { Districts, sanitizePolicy, districtStats, EMPTY_POLICY } from '../js/model/districts.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const BASE = [141.635, 42.632];
const B = toXY(BASE);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('地区：塗る・消す・解除・ポリシーの丸め', () => {
  const ds = new Districts();
  const a = ds.add({ name: '旧市街' });
  const b = ds.add({});
  assert.equal(b.name, '地区2');
  assert.notEqual(a.color, b.color);
  assert.equal(ds.setCell(1, 2, a.id), null, '新たに塗ると直前値 null');
  assert.equal(ds.setCell(1, 2, a.id), undefined, '同じ値は変化なし');
  assert.equal(ds.setCell(1, 2, b.id), a.id);
  assert.equal(ds.setCell(3, 3, 'nope'), undefined, '存在しない地区は塗れない');
  ds.setCell(2, 2, a.id);
  assert.equal(ds.cellCount(a.id), 1);
  assert.equal(ds.at(1, 2).id, b.id);
  assert.equal(ds.setCell(1, 2, null), b.id);
  assert.deepEqual(ds.policyAt(1, 2), EMPTY_POLICY);
  ds.update(a.id, { policy: { tax: 99, parking: 1234, height: 1 } });
  assert.deepEqual(ds.policyAt(2, 2), { tax: 5, height: true, noTrucks: false, parking: 1200, pollution: false });
  assert.deepEqual(sanitizePolicy({ tax: -9 }).tax, -5);
  ds.remove(a.id);
  assert.equal(ds.idAt(2, 2), null, '解除するとセルも外れる');
  const c = ds.add({});
  assert.notEqual(c.id, a.id, 'ID は再利用しない');
});

function town() {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(...BASE);
  for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) _setTileForTest(tx + dx, ty + dy, new Float32Array(65536).fill(15));
  const game = createGameState(region, { difficulty: 'easy' });
  const { graph, mesh } = game.world;
  graph.addEdgePath([off(0, 0), off(1.8, 0), off(5, 0)], 'arterial');
  graph.addEdgePath([off(5.1, 0.1), off(5.1, 10)], 'rail');
  graph.addEdgePath([off(5.25, 9.6), off(5.25, 10.4)], 'arterial');
  const sA = graph.placeFacilityOnEdge(off(5.1, 0.2), 'station', { name: '都心駅' }).node.id;
  const sB = graph.placeFacilityOnEdge(off(5.1, 10), 'station', { name: '郊外駅' }).node.id;
  game.world.transit.add({ name: '本線', stops: [sA, sB], tph: 8 });
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 10), 0.7)) mesh.setZone(gx, gy, 'R_HIGH');
  for (const [gx, gy] of mesh.gridCoordsInRadius(off(5.4, 0.4), 0.6)) mesh.setZone(gx, gy, 'O_HIGH');
  for (const c of mesh.cells.values()) c.terrain = sampleTerrain(c.ll[0], c.ll[1]);
  return game;
}
function paint(game, center, r, policy) {
  const d = game.world.districts.add({ name: '都心', policy });
  for (const [gx, gy] of game.world.mesh.gridCoordsInRadius(center, r)) game.world.districts.setCell(gx, gy, d.id);
  return d;
}

test('都心の駐車料金で鉄道に移る。地区は保存される', () => {
  const plain = town();
  const park = town();
  paint(park, off(4, 0.2), 3.5, { parking: 1500 });
  for (let m = 0; m < 24; m++) { stepSimulation(plain); stepSimulation(park); }
  assert.ok(park.stats.modeShare.rail > plain.stats.modeShare.rail, `${park.stats.modeShare.rail} > ${plain.stats.modeShare.rail}`);
  const g2 = deserializeGame(JSON.parse(JSON.stringify(serializeGame(park))), region);
  assert.equal(g2.world.districts.size, 1);
  assert.equal(g2.world.districts.all()[0].policy.parking, 1500);
  assert.equal(g2.world.districts.cellCount(g2.world.districts.all()[0].id), park.world.districts.cellCount(park.world.districts.all()[0].id));
});

test('地区の高さ制限は開発度を抑え、減税は育ちを早める', () => {
  const base = town();
  const capped = town();
  const cut = town();
  paint(capped, off(5.4, 10), 1.0, { height: true });
  paint(cut, off(5.4, 10), 1.0, { tax: -5 });
  for (let m = 0; m < 36; m++) { stepSimulation(base); stepSimulation(capped); stepSimulation(cut); }
  const maxDev = (g) => Math.max(...[...g.world.mesh.cells.values()].filter((c) => c.zone === 'R_HIGH').map((c) => c.dev));
  assert.ok(maxDev(capped) <= 0.55 + 1e-9, `高さ制限 ${maxDev(capped)}`);
  const resPop = (g) => [...g.world.mesh.cells.values()].filter((c) => c.zone === 'R_HIGH').reduce((a, c) => a + c.pop, 0);
  assert.ok(resPop(cut) >= resPop(base), `減税 ${resPop(cut)} ≥ ${resPop(base)}`);
  const st = districtStats(cut.world.districts, cut.world.mesh).get(cut.world.districts.all()[0].id);
  assert.ok(st.cells > 0 && st.pop > 0);
});
