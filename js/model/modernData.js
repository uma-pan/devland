// 実データ（国土数値情報 A16-20 DID / A29 47都道府県用途地域 / N02-25 鉄道 / N06-25 高速道路 / N10-24 1桁・2桁国道）
// から事前生成した gzip 圧縮アセットをブラウザ・Node.js の両方で高速ロードするローダー
export const LANDUSE_ZONES = ['R_LOW', 'R_HIGH', 'C_LOW', 'C_HIGH', 'O_HIGH', 'I_LIGHT', 'I_HEAVY', 'A'];

let cachedPromise = null;

async function gunzipBuffer(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  // CDN / リバースプロキシ / ブラウザにより既に展開済みの場合はそのまま返す
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  // ブラウザ（DecompressionStream）優先、Node.js では node:zlib を使用
  if (typeof DecompressionStream !== 'undefined' && typeof Response !== 'undefined') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const { gunzipSync } = await import('node:zlib');
  return new Uint8Array(gunzipSync(Buffer.from(bytes)));
}

async function fetchAssetBytes(relPath) {
  const url = new URL(relPath, import.meta.url);
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    const buf = await readFile(url);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const res = await fetch(url.href);
  if (!res.ok) throw new Error(`Failed to load ${relPath}: HTTP ${res.status}`);
  return await res.arrayBuffer();
}

export function decodeLanduseBinary(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'MJLU') throw new Error(`Invalid landuse binary magic: ${magic}`);
  const version = dv.getUint16(4, true);
  if (version !== 1) throw new Error(`Unsupported landuse binary version: ${version}`);
  const count = dv.getUint32(6, true);
  let off = 10;
  // Int16Array / Uint8Array はアライメント安全のため slice して作成
  const gx = new Int16Array(bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + off + count * 2));
  off += count * 2;
  const gy = new Int16Array(bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + off + count * 2));
  off += count * 2;
  const packed = bytes.subarray(off, off + count);
  return { count, gx, gy, packed };
}

export async function loadModernJapanData() {
  if (!cachedPromise) {
    cachedPromise = (async () => {
      const [luGz, infGz] = await Promise.all([
        fetchAssetBytes('../../data/modern-japan-landuse.bin.gz'),
        fetchAssetBytes('../../data/modern-japan-infra.json.gz'),
      ]);
      const [luRaw, infRaw] = await Promise.all([
        gunzipBuffer(luGz),
        gunzipBuffer(infGz),
      ]);
      const landuse = decodeLanduseBinary(luRaw);
      const infra = JSON.parse(new TextDecoder('utf-8').decode(infRaw));
      return { landuse, infra };
    })().catch((err) => {
      cachedPromise = null;
      throw err;
    });
  }
  return cachedPromise;
}
