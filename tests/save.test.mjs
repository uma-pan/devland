import test from 'node:test';
import assert from 'node:assert/strict';
import { getRegion } from '../js/config/regions.js';
import { setRefLat } from '../js/geo.js';
import { createGameState, serializeGame, deserializeGame, migrateSave, SAVE_VERSION } from '../js/model/world.js';
import { listSlots, writeSlot, readSlot, deleteSlot, exportSaveText, parseSaveText } from '../js/model/saveSlots.js';

const region = getRegion('hokkaido');
setRefLat(region.refLat);
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };

test('旧形式（v3）のセーブを最新形式へ移行して読める', () => {
  const g = createGameState(region);
  const v3 = { ...serializeGame(g), version: 3 };
  delete v3.meta;
  const m = migrateSave(v3);
  assert.equal(m.version, SAVE_VERSION);
  assert.ok(deserializeGame(v3, { sampleTerrain: false }));
  assert.equal(migrateSave({ version: 2 }), null);
  assert.equal(migrateSave({ version: SAVE_VERSION + 1 }), null);
});

test('スロットの保存・一覧・読込・削除とファイル入出力', () => {
  const st = memStore();
  const g = createGameState(region);
  g.money = 12345e8;
  const data = serializeGame(g);
  assert.ok(writeSlot(st, 2, data, { name: 'テスト', pop: 10, money: g.money, monthIndex: 5 }).ok);
  const list = listSlots(st);
  assert.equal(list.length, 5);
  assert.equal(list[1].meta.name, 'テスト');
  assert.equal(list[0].meta, null);
  assert.equal(readSlot(st, 2).money, data.money);
  deleteSlot(st, 2);
  assert.equal(readSlot(st, 2), null);
  const txt = exportSaveText(data, { name: 'x' });
  const p = parseSaveText(txt);
  assert.ok(p.ok);
  assert.equal(p.data.money, data.money);
  assert.ok(parseSaveText(JSON.stringify(data)).ok, 'ヘッダなしの生セーブも読める');
  assert.equal(parseSaveText('{').ok, false);
  assert.equal(parseSaveText('{"a":1}').ok, false);
});
