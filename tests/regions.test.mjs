import test from 'node:test';
import assert from 'node:assert/strict';
import { REGIONS, REGION_IDS, getRegion } from '../js/config/regions.js';
import { resolveAdminAt } from '../js/config/places.js';
import { DIFFICULTIES, DIFFICULTY_KEYS, refillSandboxMoney, isSandbox, SANDBOX_MONEY } from '../js/config/progression.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { lockedBy } from '../js/sim/progress.js';
import { setRefLat } from '../js/geo.js';

test('全リージョンの定義が揃っている', () => {
  assert.ok(REGION_IDS.length >= 3);
  for (const id of REGION_IDS) {
    const r = REGIONS[id];
    assert.equal(r.id, id);
    assert.ok(r.name && r.inside && r.outside && r.desc);
    const b = r.bounds;
    assert.ok(b.west < b.east && b.south < b.north);
    assert.ok(r.refLat > b.south && r.refLat < b.north);
    const [lon, lat] = r.initialCamera.center;
    assert.ok(lon > b.west && lon < b.east && lat > b.south && lat < b.north);
    assert.ok(r.gateways.length >= 1);
    for (const gw of r.gateways) assert.ok(gw.lon > b.west && gw.lon < b.east && gw.lat > b.south && gw.lat < b.north, `${gw.name} が範囲内`);
  }
  assert.equal(getRegion('nope').id, 'hokkaido');
});

test('東京圏・関西圏の地名が引ける', () => {
  assert.equal(resolveAdminAt(139.700, 35.690).pref, '東京都');
  assert.equal(resolveAdminAt(139.698, 35.660).muni, '渋谷区');
  assert.equal(resolveAdminAt(135.500, 34.703).muni, '大阪市北区');
  assert.equal(resolveAdminAt(135.342, 34.737).muni, '西宮市');
  assert.equal(resolveAdminAt(141.35, 43.06).pref, '北海道');
  // 港・空港の大きな施設名は最寄りの主要都市
  assert.ok(['東京', '品川', '渋谷'].includes(resolveAdminAt(139.75, 35.66).majorCity));
});

test('ゲートウェイは地域ごと・セーブで地域が保たれる', () => {
  for (const id of REGION_IDS) {
    const r = getRegion(id);
    setRefLat(r.refLat);
    const g = createGameState(r, { difficulty: 'normal' });
    assert.equal(g.regionId, id);
    const names = [...g.world.graph.nodes.values()].map((n) => n.name);
    for (const gw of r.gateways) assert.ok(names.includes(gw.name));
    const back = deserializeGame(JSON.parse(JSON.stringify(serializeGame(g))), { sampleTerrain: false });
    assert.equal(back.regionId, id);
  }
  setRefLat(getRegion('hokkaido').refLat);
});

test('サンドボックス：資金無限・全解禁', () => {
  assert.ok(DIFFICULTY_KEYS.includes('sandbox'));
  const g = createGameState(getRegion('kanto'), { difficulty: 'sandbox' });
  assert.ok(isSandbox(g));
  assert.equal(g.money, SANDBOX_MONEY);
  g.money = -5e12;
  assert.equal(refillSandboxMoney(g), true);
  assert.equal(g.money, SANDBOX_MONEY);
  assert.equal(lockedBy(g, 'airport'), null);
  assert.equal(lockedBy(g, 'shinkansen_station'), null);
  const n = createGameState(getRegion('hokkaido'), { difficulty: 'normal' });
  n.money = -1;
  assert.equal(refillSandboxMoney(n), false);
  assert.equal(n.money, -1);
  assert.equal(DIFFICULTIES.sandbox.rewardMult, 0);
});
