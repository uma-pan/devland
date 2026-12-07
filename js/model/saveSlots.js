// セーブスロットとファイル入出力（DOM 非依存。大容量データは IndexedDB + gzip へ保存可能）
import { migrateSave, SAVE_VERSION } from './world.js';
import { idbWrite, idbRead, idbDelete } from './storage.js';

export const SLOT_COUNT = 5;
const dataKey = (i) => `devland.slot.${i}`;
const metaKey = (i) => `devland.slot.${i}.meta`;

export function listSlots(storage) {
  const out = [];
  for (let i = 1; i <= SLOT_COUNT; i++) {
    let meta = null;
    try { meta = JSON.parse(storage.getItem(metaKey(i)) || 'null'); } catch (e) { meta = null; }
    out.push({ slot: i, meta });
  }
  return out;
}

// meta: { name, savedAt, monthIndex, pop, money, thumb }
export function writeSlot(storage, slot, data, meta) {
  if (!(slot >= 1 && slot <= SLOT_COUNT)) throw new Error('bad slot');
  const json = JSON.stringify(data);
  try {
    storage.setItem(dataKey(slot), json);
    storage.setItem(metaKey(slot), JSON.stringify({ ...meta, bytes: json.length, version: SAVE_VERSION }));
    return { ok: true, bytes: json.length };
  } catch (e) {
    // サムネイルを外してもう一度（容量不足対策）
    try {
      storage.setItem(dataKey(slot), json);
      storage.setItem(metaKey(slot), JSON.stringify({ ...meta, thumb: null, bytes: json.length, version: SAVE_VERSION }));
      return { ok: true, bytes: json.length, noThumb: true };
    } catch (e2) {
      return { ok: false, reason: 'quota' };
    }
  }
}

export function readSlot(storage, slot) {
  try {
    const raw = storage.getItem(dataKey(slot));
    return raw ? migrateSave(JSON.parse(raw)) : null;
  } catch (e) {
    return null;
  }
}

export function deleteSlot(storage, slot) {
  storage.removeItem(dataKey(slot));
  storage.removeItem(metaKey(slot));
}

// 全国大規模ワールド向け：本体は IndexedDB（gzip 圧縮）、軽量メタのみ localStorage へ保存
export async function writeSlotAsync(storage, slot, data, meta) {
  if (!(slot >= 1 && slot <= SLOT_COUNT)) throw new Error('bad slot');
  const res = await idbWrite(dataKey(slot), data);
  if (!res.ok) return res;
  // IndexedDB へ書けた場合は旧 localStorage の大容量本体を掃除して空きを確保
  if (res.backend === 'indexedDB') {
    try { storage.removeItem(dataKey(slot)); } catch (e) { /* なし */ }
  }
  try {
    storage.setItem(metaKey(slot), JSON.stringify({ ...meta, bytes: res.bytes, rawBytes: res.rawBytes, gzip: !!res.gzip, version: SAVE_VERSION }));
  } catch (e) {
    try {
      storage.setItem(metaKey(slot), JSON.stringify({ ...meta, thumb: null, bytes: res.bytes, version: SAVE_VERSION }));
      return { ok: true, bytes: res.bytes, noThumb: true };
    } catch (e2) { /* メタのみ失敗は無視 */ }
  }
  return { ok: true, bytes: res.bytes, gzip: !!res.gzip };
}

export async function readSlotAsync(storage, slot) {
  const raw = await idbRead(dataKey(slot));
  if (raw) return migrateSave(raw);
  return readSlot(storage, slot);
}

export async function deleteSlotAsync(storage, slot) {
  await idbDelete(dataKey(slot));
  try {
    storage.removeItem(dataKey(slot));
    storage.removeItem(metaKey(slot));
  } catch (e) { /* なし */ }
}

// ファイル書き出し用の文字列（ヘッダ付き）
export function exportSaveText(data, meta = {}) {
  return JSON.stringify({ app: 'devland', exportedAt: new Date().toISOString(), meta, save: data });
}

// 読み込み：{ ok, data, meta } / { ok:false, reason }
export function parseSaveText(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { return { ok: false, reason: 'JSON として読めません' }; }
  const save = obj && obj.app === 'devland' ? obj.save : obj;
  if (!save || typeof save !== 'object' || !save.graph) return { ok: false, reason: 'devland のセーブデータではありません' };
  if (Number(save.version) > SAVE_VERSION) return { ok: false, reason: 'このバージョンより新しいセーブです' };
  const data = migrateSave(save);
  if (!data) return { ok: false, reason: '古すぎる、または壊れたセーブです' };
  return { ok: true, data, meta: obj.meta || null };
}
