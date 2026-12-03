// 国土地理院の標高タイル（dem_png, z10）を必要な所だけ読み込み、任意地点の標高を返す。
// 海は NaN、まだ読み込んでいない所は undefined。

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
  const tx = Math.floor(gx / 256);
  const ty = Math.floor(gy / 256);
  const t = tiles.get(`${tx}/${ty}`);
  if (t === 'sea') return NaN;
  if (!t) return undefined;
  const px = gx - tx * 256;
  const py = gy - ty * 256;
  return t[py * 256 + px];
}

function toGlobalPixel(lon, lat) {
  const fx = lon2x(lon) * 256;
  const fy = lat2y(lat) * 256;
  return [Math.floor(fx), Math.floor(fy)];
}

export function elevation(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  return elevationAtPixel(gx, gy);
}

export function isSea(lon, lat) {
  const h = elevation(lon, lat);
  return h !== undefined && Number.isNaN(h);
}

// 傾斜率（tanθ = 標高差 / 水平距離、非負）。海は NaN、未読込は undefined
export function slope(lon, lat) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return NaN;

  const pxM = pxMetersAt(lat);
  const valid = (v) => v !== undefined && !Number.isNaN(v);

  const hw = elevationAtPixel(gx - 1, gy);
  const he = elevationAtPixel(gx + 1, gy);
  let dzdx = 0;
  if (valid(hw) && valid(he)) dzdx = (he - hw) / (2 * pxM);
  else if (valid(he)) dzdx = (he - h) / pxM;
  else if (valid(hw)) dzdx = (h - hw) / pxM;

  const hn = elevationAtPixel(gx, gy - 1);
  const hs = elevationAtPixel(gx, gy + 1);
  let dzdy = 0;
  if (valid(hn) && valid(hs)) dzdy = (hs - hn) / (2 * pxM);
  else if (valid(hs)) dzdy = (hs - h) / pxM;
  else if (valid(hn)) dzdy = (h - hn) / pxM;

  return Math.hypot(dzdx, dzdy);
}

// 水辺近接度（0..1）。海岸・水域に隣接する陸地ほど高く、水域自体は 0、未読込は undefined
export function waterfront(lon, lat, radiusKm = 0.6) {
  const [gx, gy] = toGlobalPixel(lon, lat);
  const h = elevationAtPixel(gx, gy);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return 0;

  const pxM = pxMetersAt(lat);
  const radiusM = radiusKm * 1000;
  const rPx = Math.max(1, Math.ceil(radiusM / pxM));
  let minDistPx = Infinity;

  for (let dy = -rPx; dy <= rPx; dy++) {
    for (let dx = -rPx; dx <= rPx; dx++) {
      if (dx === 0 && dy === 0) continue;
      const dPx = Math.hypot(dx, dy);
      if (dPx >= minDistPx || dPx * pxM > radiusM) continue;
      const v = elevationAtPixel(gx + dx, gy + dy);
      if (v !== undefined && Number.isNaN(v)) minDistPx = dPx;
    }
  }
  if (!Number.isFinite(minDistPx)) return 0;
  const distM = minDistPx * pxM;
  if (distM <= pxM) return 1;
  return Math.max(0, Math.min(1, 1 - (distM - pxM) / Math.max(pxM, radiusM - pxM)));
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
  const h = elevation(lon, lat);
  if (h === undefined) return undefined;
  if (Number.isNaN(h)) return 0;
  return buildability(h, slope(lon, lat));
}

// 250m セルの terrain 属性を一括サンプリングする。未読込なら null
export function sampleTerrain(lon, lat) {
  const elev = elevation(lon, lat);
  if (elev === undefined) return null;
  if (Number.isNaN(elev)) {
    return { elev: NaN, slope: NaN, isWater: true, waterfront: 0, buildable: 0 };
  }
  const s = slope(lon, lat);
  const wf = waterfront(lon, lat);
  const b = buildability(elev, s);
  return { elev, slope: s, isWater: false, waterfront: wf, buildable: b };
}

// テスト用（ヘッドレス検証時に合成標高タイルを注入・リセットする）
export function _setTileForTest(x, y, data) { tiles.set(`${x}/${y}`, data); }
export function _clearTilesForTest() { tiles.clear(); pending.clear(); }
export function _tileCoordsForTest(lon, lat) {
  const fx = lon2x(lon), fy = lat2y(lat);
  const tx = Math.floor(fx), ty = Math.floor(fy);
  return { tx, ty, px: Math.min(255, Math.floor((fx - tx) * 256)), py: Math.min(255, Math.floor((fy - ty) * 256)) };
}
