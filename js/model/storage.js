// 大容量セーブ向け IndexedDB + gzip 圧縮ストレージ（5MB 上限の localStorage を突破）
// 全国 30 万セル＋1 万駅規模（生 JSON 50〜100MB）でも gzip 圧縮で数 MB にして IndexedDB へ高速保存する。
// IndexedDB 非対応環境（テスト・プライベートモード等）では自動的に localStorage へフォールバック。

const DB_NAME = 'devland-db';
const DB_VERSION = 1;
const STORE_NAME = 'saves';

let dbPromise = null;

function hasIDB() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDB() {
  if (!hasIDB()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
  return dbPromise;
}

// ブラウザ標準 CompressionStream('gzip') で JSON 文字列をバイナリ圧縮（非対応時は文字列そのまま）
export async function compressPayload(obj) {
  const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
  if (typeof CompressionStream === 'function' && typeof Response === 'function') {
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(new TextEncoder().encode(json));
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return { gzip: true, bytes: buf.byteLength, rawBytes: json.length, data: new Uint8Array(buf) };
    } catch (e) {
      // フォールバック
    }
  }
  return { gzip: false, bytes: json.length, rawBytes: json.length, data: json };
}

export async function decompressPayload(record) {
  if (!record) return null;
  if (typeof record === 'string') {
    try { return JSON.parse(record); } catch (e) { return null; }
  }
  if (record.gzip && record.data && typeof DecompressionStream === 'function' && typeof Response === 'function') {
    try {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      writer.write(record.data instanceof Uint8Array ? record.data : new Uint8Array(record.data));
      writer.close();
      const text = await new Response(ds.readable).text();
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }
  if (typeof record.data === 'string') {
    try { return JSON.parse(record.data); } catch (e) { return null; }
  }
  return typeof record === 'object' ? record : null;
}

export async function idbWrite(key, obj) {
  const payload = await compressPayload(obj);
  const db = await openDB();
  if (!db) {
    // localStorage フォールバック
    try {
      const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
      globalThis.localStorage?.setItem(key, json);
      return { ok: true, bytes: json.length, backend: 'localStorage' };
    } catch (e) {
      return { ok: false, reason: 'quota', backend: 'localStorage' };
    }
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(payload, key);
      tx.oncomplete = () => resolve({ ok: true, bytes: payload.bytes, rawBytes: payload.rawBytes, gzip: payload.gzip, backend: 'indexedDB' });
      tx.onerror = () => resolve({ ok: false, reason: 'idb-error', backend: 'indexedDB' });
    } catch (e) {
      resolve({ ok: false, reason: 'idb-error', backend: 'indexedDB' });
    }
  });
}

export async function idbRead(key) {
  const db = await openDB();
  if (db) {
    const rec = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
    if (rec != null) return decompressPayload(rec);
  }
  // 旧 localStorage に残っているデータの移行フォールバック
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export async function idbDelete(key) {
  const db = await openDB();
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (e) {
        resolve();
      }
    });
  }
  try { globalThis.localStorage?.removeItem(key); } catch (e) { /* なし */ }
}
