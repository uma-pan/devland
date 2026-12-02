// 国土地理院の標高タイル（dem_png, z10）を必要な所だけ読み込み、任意地点の標高を返す。
// 海は NaN、まだ読み込んでいない所は undefined。
import { isMeijiWater, isReclaimed, pixelLonLat } from './basemap.js';

const Z = 10;
const tiles = new Map(); // "x/y" -> Float32Array | 'sea' | null（失敗）
const pending = new Map(); // "x/y" -> Promise

function lon2x(lon) { return (lon + 180) / 360 * (1 << Z); }
function lat2y(lat) {
  const r = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * (1 << Z);
}

async function loadTile(x, y) {
  const key = `${x}/${y}`;
  if (tiles.has(key)) return;
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    try {
      const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${Z}/${x}/${y}.png`);
      if (!res.ok) { tiles.set(key, res.status === 404 ? 'sea' : null); return; }
      const bmp = await createImageBitmap(await res.blob());
      const ctx = new OffscreenCanvas(256, 256).getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, 256, 256).data;
      const h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) {
        const v = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
        h[i] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) * 0.01;
      }
      // 明治期の低湿地タイルがある所は、当時の海・川を水として扱う
      try {
        const r2 = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/swale/${Z}/${x}/${y}.png`);
        if (r2.ok) {
          const b2 = await createImageBitmap(await r2.blob());
          const c2 = new OffscreenCanvas(256, 256).getContext('2d');
          c2.drawImage(b2, 0, 0);
          const w = c2.getImageData(0, 0, 256, 256).data;
          for (let i = 0; i < h.length; i++) {
            if (isMeijiWater(w[i * 4], w[i * 4 + 1], w[i * 4 + 2], w[i * 4 + 3])) h[i] = NaN;
            else if (w[i * 4 + 3] < 200) {
              const [lon, lat] = pixelLonLat(Z, x, y, i % 256 + 0.5, Math.floor(i / 256) + 0.5);
              if (isReclaimed(lon, lat, h[i])) h[i] = NaN;
            }
          }
        }
      } catch (e) { /* 無ければそのまま */ }
      tiles.set(key, h);
    } catch (e) {
      tiles.set(key, null);
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, job);
  return job;
}

// 範囲内のタイルを読み込む（多すぎる時は max 枚まで）
export async function ensureTerrain(bbox, max = 80) {
  const x0 = Math.floor(lon2x(bbox.west)), x1 = Math.floor(lon2x(bbox.east));
  const y0 = Math.floor(lat2y(bbox.north)), y1 = Math.floor(lat2y(bbox.south));
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    if (jobs.length >= max) break;
    jobs.push(loadTile(x, y));
  }
  await Promise.all(jobs);
}
export function ensureAround(lon, lat, km) {
  const dLon = km / 80, dLat = km / 111;
  return ensureTerrain({ west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat });
}
export function ensurePath(path, km = 0.5) {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const [lon, lat] of path) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
  return ensureTerrain({ west: w - km / 80, east: e + km / 80, south: s - km / 111, north: n + km / 111 }, 200);
}

export function elevation(lon, lat) {
  const fx = lon2x(lon), fy = lat2y(lat);
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const t = tiles.get(`${tx}/${ty}`);
  if (t === 'sea') return NaN;
  if (!t) return undefined;
  const px = Math.min(255, Math.floor((fx - tx) * 256));
  const py = Math.min(255, Math.floor((fy - ty) * 256));
  return t[py * 256 + px];
}
export function isSea(lon, lat) {
  const h = elevation(lon, lat);
  return h !== undefined && Number.isNaN(h);
}
