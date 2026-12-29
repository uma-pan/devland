// 道路・建物を描かないリアル地形の下地地図。標高タイルから陸と海、高さの色分けと陰影を自前で描く。
import { injectDemTile } from './terrain.js';

const STOPS = [
  [0,    [247, 245, 238]], // #F7F5EE warm map paper
  [25,   [243, 242, 233]],
  [100,  [235, 237, 223]],
  [400,  [225, 227, 211]],
  [1000, [215, 214, 200]],
  [2000, [205, 200, 191]],
];
const SEA_R = 203, SEA_G = 226, SEA_B = 240;

// 0〜2000m の 1m 刻み標高カラー LUT（毎ピクセル配列アロケーションを回避）
const MAX_LUT_H = 2000;
const COLOR_LUT = new Uint8Array((MAX_LUT_H + 1) * 3);
for (let h = 0; h <= MAX_LUT_H; h++) {
  let c = STOPS[STOPS.length - 1][1];
  if (h <= STOPS[0][0]) {
    c = STOPS[0][1];
  } else {
    for (let i = 1; i < STOPS.length; i++) {
      if (h <= STOPS[i][0]) {
        const [h0, c0] = STOPS[i - 1], [h1, c1] = STOPS[i];
        const w = (h - h0) / (h1 - h0);
        c = [c0[0] + (c1[0] - c0[0]) * w, c0[1] + (c1[1] - c0[1]) * w, c0[2] + (c1[2] - c0[2]) * w];
        break;
      }
    }
  }
  const off = h * 3;
  COLOR_LUT[off] = c[0];
  COLOR_LUT[off + 1] = c[1];
  COLOR_LUT[off + 2] = c[2];
}

// 光源定数（zen=45°, az=315°）のベクトル成分（三角関数ゼロ陰影計算用）
const COS_ZEN = Math.cos(Math.PI / 4);
const SIN_ZEN = Math.sin(Math.PI / 4);
const COS_AZ = Math.cos(315 * Math.PI / 180);
const SIN_AZ = Math.sin(315 * Math.PI / 180);
const LX = -SIN_ZEN * COS_AZ;
const LY = SIN_ZEN * SIN_AZ;

const TILE_CACHE_MAX = 256;
const tileCache = new Map(); // "z/x/y" -> ArrayBuffer (PNG)
let seaTileBufPromise = null;

let decodeCtx = null;
function getDecodeCtx() {
  if (!decodeCtx) decodeCtx = new OffscreenCanvas(256, 256).getContext('2d', { willReadFrequently: true });
  return decodeCtx;
}

function getSeaTileBuf() {
  if (!seaTileBufPromise) {
    const cv = new OffscreenCanvas(256, 256);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = `rgb(${SEA_R},${SEA_G},${SEA_B})`;
    ctx.fillRect(0, 0, 256, 256);
    seaTileBufPromise = cv.convertToBlob({ type: 'image/png' }).then((b) => b.arrayBuffer());
  }
  return seaTileBufPromise;
}

function cachePut(key, buf) {
  if (tileCache.has(key)) tileCache.delete(key);
  tileCache.set(key, buf);
  if (tileCache.size > TILE_CACHE_MAX) {
    const oldest = tileCache.keys().next().value;
    tileCache.delete(oldest);
  }
}

export function registerBasemap(maplibregl) {
  maplibregl.addProtocol('relief', async (params, abort) => {
    const [, zStr, xStr, yStr] = params.url.match(/relief:\/\/(\d+)\/(\d+)\/(\d+)/);
    const cacheKey = `${zStr}/${xStr}/${yStr}`;
    const cached = tileCache.get(cacheKey);
    if (cached) {
      // LRU 更新 & transfer されてもキャッシュ本体が壊れないよう複製を返す
      tileCache.delete(cacheKey);
      tileCache.set(cacheKey, cached);
      return { data: cached.slice(0) };
    }

    const z = +zStr, x = +xStr, y = +yStr;
    let d = null;
    let is404 = false;
    try {
      const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${z}/${x}/${y}.png`, { signal: abort.signal });
      if (res.ok) {
        const bmp = await createImageBitmap(await res.blob());
        const c2 = getDecodeCtx();
        c2.clearRect(0, 0, 256, 256);
        c2.drawImage(bmp, 0, 0);
        bmp.close();
        d = c2.getImageData(0, 0, 256, 256).data;
      } else if (res.status === 404) {
        is404 = true;
      }
    } catch (e) {
      if (abort.signal.aborted) throw e;
    }

    // 完全海上タイル（404等）は共有 PNG バッファを即返す
    if (!d) {
      if (z === 10 && is404) injectDemTile(x, y, 'sea');
      const seaBuf = await getSeaTileBuf();
      return { data: seaBuf.slice(0) };
    }

    const cv = new OffscreenCanvas(256, 256);
    const ctx = cv.getContext('2d');
    const out = ctx.createImageData(256, 256);
    const outData = out.data;

    // 標高の配列（海は NaN）
    const H = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
      const p = i << 2;
      const v = (d[p] << 16) | (d[p + 1] << 8) | d[p + 2];
      H[i] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) * 0.01;
    }
    // z10 は terrain.js と共有し二重フェッチを回避
    if (z === 10) injectDemTile(x, y, H);

    // 陰影計算（ベクトル内積のみで三角関数を完全排除）
    const nTiles = 1 << z;
    const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / nTiles)));
    const px = 40075016 * Math.cos(latRad) / (256 * nTiles);
    const exag = 1 + Math.max(0, 12 - z) * 0.35;
    const scale = exag / (2 * px);

    for (let yy = 0; yy < 256; yy++) {
      const row = yy << 8;
      const rowUp = (yy > 0 ? yy - 1 : 0) << 8;
      const rowDn = (yy < 255 ? yy + 1 : 255) << 8;
      for (let xx = 0; xx < 256; xx++) {
        const i = row | xx;
        const p = i << 2;
        const h = H[i];
        if (h !== h) { // NaN 判定（isNaN より高速）
          outData[p] = SEA_R; outData[p + 1] = SEA_G; outData[p + 2] = SEA_B; outData[p + 3] = 255;
          continue;
        }
        const xL = xx > 0 ? xx - 1 : 0;
        const xR = xx < 255 ? xx + 1 : 255;
        let hL = H[row | xL]; if (hL !== hL) hL = 0;
        let hR = H[row | xR]; if (hR !== hR) hR = 0;
        let hU = H[rowUp | xx]; if (hU !== hU) hU = 0;
        let hD = H[rowDn | xx]; if (hD !== hD) hD = 0;

        const dzdx = (hR - hL) * scale;
        const dzdy = (hD - hU) * scale;
        const hs = (COS_ZEN + dzdx * LX + dzdy * LY) / Math.sqrt(1 + dzdx * dzdx + dzdy * dzdy);
        const k = 0.78 + 0.31 * hs;
        const km = k > 1.04 ? 1.04 : k;

        const lutIdx = (h <= 0 ? 0 : h >= MAX_LUT_H ? MAX_LUT_H : (h | 0)) * 3;
        const r = COLOR_LUT[lutIdx] * km;
        const g = COLOR_LUT[lutIdx + 1] * km;
        const b = COLOR_LUT[lutIdx + 2] * km;
        outData[p] = r > 255 ? 255 : r;
        outData[p + 1] = g > 255 ? 255 : g;
        outData[p + 2] = b > 255 ? 255 : b;
        outData[p + 3] = 255;
      }
    }

    ctx.putImageData(out, 0, 0);
    const buf = await (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer();
    cachePut(cacheKey, buf);
    return { data: buf.slice(0) };
  });
}

export const BASE_SOURCES = {
  relief: { type: 'raster', tiles: ['relief://{z}/{x}/{y}'], tileSize: 256, minzoom: 5, maxzoom: 14,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル（標高タイル・ベクトルタイル）を加工して作成</a>' },
  gsivt: { type: 'vector', tiles: ['https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/{z}/{x}/{y}.pbf'], minzoom: 4, maxzoom: 16 },
};

export const BASE_LAYERS = [
  { id: 'relief', type: 'raster', source: 'relief' },
  // 川と湖だけを描く（道路・建物・地名は描かない）
  { id: 'water-area', type: 'fill', source: 'gsivt', 'source-layer': 'WA', paint: { 'fill-color': 'rgb(203, 226, 240)', 'fill-outline-color': 'rgb(138, 179, 209)' } },
  { id: 'river', type: 'line', source: 'gsivt', 'source-layer': 'RvrCL', paint: {
    'line-color': 'rgb(132, 176, 210)', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 12, 1.2, 16, 2.8],
  } },
];
