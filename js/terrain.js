// 国土地理院の標高タイル（dem_png, z10）を必要な所だけ読み込み、任意地点の標高を返す。
// 海は NaN、まだ読み込んでいない所は undefined。

import { toXY } from './geo.js';

const Z = 10;
// 整地（D7）：250m セルの key → 平らにした標高(m)。ワールドの terraform マップを参照する
let terraform = null;
const CELL = 0.25;
export function setTerraformMap(m) { terraform = m && m.size !== undefined ? m : null; }
function flatAt(lon, lat) {
  if (!terraform || !terraform.size) return undefined;
  const [x, y] = toXY([lon, lat]);
  return terraform.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`);
}
// 平らにしたセルの傾斜は元の 1 割
const FLAT_SLOPE_MULT = 0.1;
const tiles = new Map(); // "x/y" -> Float32Array | 'sea' | null（失敗）
const pending = new Map(); // "x/y" -> Promise
const MAX_CACHED_TILES = 450; // 全国パンでも DEM キャッシュを約 115MB 上限に抑える（LRU 破棄）

function setTile(key, val) {
  if (tiles.has(key)) tiles.delete(key);
  tiles.set(key, val);
  if (tiles.size > MAX_CACHED_TILES) {
    // 最も古い Float32Array タイルから破棄（'sea' / null は 0 バイトなので後回し）
    for (const [k, v] of tiles) {
      if (tiles.size <= MAX_CACHED_TILES) break;
      if (v && v !== 'sea') tiles.delete(k);
    }
    while (tiles.size > MAX_CACHED_TILES * 2) {
      const oldest = tiles.keys().next().value;
      tiles.delete(oldest);
    }
  }
}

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
      if (!res.ok) { setTile(key, res.status === 404 ? 'sea' : null); return; }
      const bmp = await createImageBitmap(await res.blob());
      const ctx = new OffscreenCanvas(256, 256).getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const d = ctx.getImageData(0, 0, 256, 256).data;
      const h = new Float32Array(256 * 256);
      for (let i = 0; i < h.length; i++) {
        const v = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
        h[i] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) * 0.01;
      }
      setTile(key, h);
    } catch (e) {
      setTile(key, null);
    } finally {
      pending.delete(key);
    }
  })();
  pending.set(key, job);
  return job;
}

// basemap.js 等が既にデコード済みの z10 標高配列を共有キャッシュへ注入（二重フェッチ回避）
export function injectDemTile(x, y, data) {
  const key = `${x}/${y}`;
  if (!tiles.has(key)) setTile(key, data);
}

// 範囲内のタイルを読み込む（多すぎる時は max 枚まで）
export async function ensureTerrain(bbox, max = 80) {
  const x0 = Math.floor(lon2x(bbox.west)), x1 = Math.floor(lon2x(bbox.east));
  const y0 = Math.floor(lat2y(bbox.north)), y1 = Math.floor(lat2y(bbox.south));
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
    if (jobs.length >= max) break;
    const key = `${x}/${y}`;
    if (tiles.has(key)) continue;
    jobs.push(loadTile(x, y));
  }
  if (jobs.length) await Promise.all(jobs);
}
function kmPerDegLonAt(lat) {
  return Math.max(20, 111.32 * Math.cos(lat * Math.PI / 180));
}
function pxMetersAt(lat) {
  return 40075016 * Math.cos(lat * Math.PI / 180) / (256 * (1 << Z));
}

export function ensureAround(lon, lat, km) {
  const dLon = km / kmPerDegLonAt(lat), dLat = km / 110.574;
  return ensureTerrain({ west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat });
}
export function ensurePath(path, km = 0.5) {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const [lon, lat] of path) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
  const midLat = (s + n) / 2;
  const dLon = km / kmPerDegLonAt(midLat), dLat = km / 110.574;
  return ensureTerrain({ west: w - dLon, east: e + dLon, south: s - dLat, north: n + dLat }, 200);
}

// z10 のグローバルピクセル座標 (gx, gy) から標高を引く（タイル境界を跨いで参照可能）
function elevationAtPixel(gx, gy) {
  const tx = gx >> 8;
  const ty = gy >> 8;
  const t = tiles.get(`${tx}/${ty}`);
  if (t === 'sea') return NaN;
  if (!t) return undefined;
  return t[((gy & 255) << 8) | (gx & 255)];
}

function toGlobalPixel(lon, lat) {
  const fx = lon2x(lon) * 256;
  const fy = lat2y(lat) * 256;
  return [Math.floor(fx), Math.floor(fy)];
}

export function elevation(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined || Number.isNaN(h)) return h;
  const f = flatAt(lon, lat);
  return f !== undefined ? f : h;
}

// 整地前の元の標高（整地の費用計算用）
export function rawElevation(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  return elevationAtPixel(gx, gy);
}

export function isSea(lon, lat) {
  const h = elevation(lon, lat);
  return h !== undefined && Number.isNaN(h);
}

function slopeAtPixel(gx, gy, lat, h) {
  const pxM = pxMetersAt(lat);
  const tx = gx >> 8;
  const ty = gy >> 8;
  const px = gx & 255;
  const py = gy & 255;
  const t = tiles.get(`${tx}/${ty}`);
  const inside = t && t !== 'sea' && px > 0 && px < 255 && py > 0 && py < 255;

  let hw, he, hn, hs;
  if (inside) {
    const idx = (py << 8) | px;
    hw = t[idx - 1];
    he = t[idx + 1];
    hn = t[idx - 256];
    hs = t[idx + 256];
  } else {
    hw = elevationAtPixel(gx - 1, gy);
    he = elevationAtPixel(gx + 1, gy);
    hn = elevationAtPixel(gx, gy - 1);
    hs = elevationAtPixel(gx, gy + 1);
  }

  const vw = hw !== undefined && !Number.isNaN(hw);
  const ve = he !== undefined && !Number.isNaN(he);
  let dzdx = 0;
  if (vw && ve) dzdx = (he - hw) / (2 * pxM);
  else if (ve) dzdx = (he - h) / pxM;
  else if (vw) dzdx = (h - hw) / pxM;

  const vn = hn !== undefined && !Number.isNaN(hn);
  const vs = hs !== undefined && !Number.isNaN(hs);
  let dzdy = 0;
  if (vn && vs) dzdy = (hs - hn) / (2 * pxM);
  else if (vs) dzdy = (hs - h) / pxM;
  else if (vn) dzdy = (h - hn) / pxM;

  return Math.sqrt(dzdx * dzdx + dzdy * dzdy);
}

// 傾斜率（tanθ = 標高差 / 水平距離、非負）。海は NaN、未読込は undefined
export function slope(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return NaN;
  const s0 = slopeAtPixel(gx, gy, lat, h);
  return flatAt(lon, lat) !== undefined ? s0 * FLAT_SLOPE_MULT : s0;
}

// 整地前の元の傾斜
export function rawSlope(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return NaN;
  return slopeAtPixel(gx, gy, lat, h);
}

function waterfrontAtPixel(gx, gy, lat, radiusKm = 0.6) {
  const pxM = pxMetersAt(lat);
  const radiusM = radiusKm * 1000;
  const rPx = Math.max(1, Math.ceil(radiusM / pxM));
  const maxD2 = (radiusM / pxM) * (radiusM / pxM);
  let minDistSq = Infinity;

  const tx = gx >> 8;
  const ty = gy >> 8;
  const px = gx & 255;
  const py = gy & 255;
  const t = tiles.get(`${tx}/${ty}`);
  const inside = t && t !== 'sea' && px >= rPx && px + rPx < 256 && py >= rPx && py + rPx < 256;

  if (inside) {
    for (let dy = -rPx; dy <= rPx; dy++) {
      const dy2 = dy * dy;
      if (dy2 >= minDistSq || dy2 > maxD2) continue;
      const row = (py + dy) << 8;
      for (let dx = -rPx; dx <= rPx; dx++) {
        const d2 = dx * dx + dy2;
        if (d2 === 0 || d2 >= minDistSq || d2 > maxD2) continue;
        const v = t[row | (px + dx)];
        if (Number.isNaN(v)) minDistSq = d2;
      }
    }
  } else {
    for (let dy = -rPx; dy <= rPx; dy++) {
      const dy2 = dy * dy;
      if (dy2 >= minDistSq || dy2 > maxD2) continue;
      for (let dx = -rPx; dx <= rPx; dx++) {
        const d2 = dx * dx + dy2;
        if (d2 === 0 || d2 >= minDistSq || d2 > maxD2) continue;
        const v = elevationAtPixel(gx + dx, gy + dy);
        if (v !== undefined && Number.isNaN(v)) minDistSq = d2;
      }
    }
  }

  if (!Number.isFinite(minDistSq)) return 0;
  const distM = Math.sqrt(minDistSq) * pxM;
  if (distM <= pxM) return 1;
  return Math.max(0, Math.min(1, 1 - (distM - pxM) / Math.max(pxM, radiusM - pxM)));
}

// 水辺近接度（0..1）。海岸・水域に隣接する陸地ほど高く、水域自体は 0、未読込は undefined
export function waterfront(lon, lat, radiusKm = 0.6) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return 0;
  return waterfrontAtPixel(gx, gy, lat, radiusKm);
}

// 標高(m)と傾斜率(tanθ)から開発適性（0..1）を算出する純粋関数
export function buildability(elev, slopeVal) {
  if (elev === undefined || slopeVal === undefined) return undefined;
  if (Number.isNaN(elev) || Number.isNaN(slopeVal)) return 0;
  if (elev >= 1000 || slopeVal >= 0.18) return 0;

  const elevFactor = elev <= 300 ? 1 : (1000 - elev) / 700;
  const slopeFactor = slopeVal <= 0.03 ? 1 : Math.pow((0.18 - slopeVal) / 0.15, 1.5);
  return Math.max(0, Math.min(1, elevFactor * slopeFactor));
}

// 任意地点の開発適性（0..1）。水域は 0、未読込は undefined
export function buildable(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return 0;
  const f = flatAt(lon, lat);
  if (f !== undefined) return buildability(f, slopeAtPixel(gx, gy, lat, h) * FLAT_SLOPE_MULT);
  return buildability(h, slopeAtPixel(gx, gy, lat, h));
}

// 街路伸長などの高頻度判定用（waterfront 近傍探索を省いた軽量地形判定）
export function sampleTerrainBasic(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const elev = elevationAtPixel(gx, gy);
  if (elev === undefined) return null;
  if (Number.isNaN(elev)) {
    return { elev: NaN, slope: NaN, isWater: true, buildable: 0 };
  }
  const f = flatAt(lon, lat);
  const s = slopeAtPixel(gx, gy, lat, elev) * (f !== undefined ? FLAT_SLOPE_MULT : 1);
  const e2 = f !== undefined ? f : elev;
  return { elev: e2, slope: s, isWater: false, buildable: buildability(e2, s) };
}

// 250m セルの terrain 属性を一括サンプリングする。未読込なら null
export function sampleTerrain(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const elev = elevationAtPixel(gx, gy);
  if (elev === undefined) return null;
  if (Number.isNaN(elev)) {
    return { elev: NaN, slope: NaN, isWater: true, waterfront: 0, buildable: 0 };
  }
  const f = flatAt(lon, lat);
  const s = slopeAtPixel(gx, gy, lat, elev) * (f !== undefined ? FLAT_SLOPE_MULT : 1);
  const e2 = f !== undefined ? f : elev;
  const wf = waterfrontAtPixel(gx, gy, lat);
  const b = buildability(e2, s);
  return { elev: e2, slope: s, isWater: false, waterfront: wf, buildable: b, flat: f !== undefined };
}

// テスト用（ヘッドレス検証時に合成標高タイルを注入・リセットする）
export function _setTileForTest(x, y, data) { tiles.set(`${x}/${y}`, data); }
export function _clearTilesForTest() { tiles.clear(); pending.clear(); }
export function _tileCoordsForTest(lon, lat) {
  const fx = lon2x(lon), fy = lat2y(lat);
  const tx = Math.floor(fx), ty = Math.floor(fy);
  return { tx, ty, px: Math.min(255, Math.floor((fx - tx) * 256)), py: Math.min(255, Math.floor((fy - ty) * 256)) };
}
