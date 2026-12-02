// 時代に左右されない下地の地図。標高タイルから陸と海、高さの色分けを自前で描く。
// 道路や建物は描かないので、明治から始めても現代の街並みが出てこない。
const STOPS = [
  [0, [241, 239, 230]],
  [20, [234, 236, 222]],
  [100, [223, 228, 210]],
  [400, [214, 216, 200]],
  [1000, [204, 202, 192]],
  [2000, [196, 190, 186]],
];
const SEA = [214, 220, 239];

function color(h) {
  if (h <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    if (h <= STOPS[i][0]) {
      const [h0, c0] = STOPS[i - 1], [h1, c1] = STOPS[i];
      const w = (h - h0) / (h1 - h0);
      return [0, 1, 2].map((k) => c0[k] + (c1[k] - c0[k]) * w);
    }
  }
  return STOPS[STOPS.length - 1][1];
}

// 国土地理院「明治期の低湿地」タイルで、明治の海・川だった所（いまの埋立地など）を水に戻す
export function isMeijiWater(r, g, b, a) {
  if (a < 128) return false;
  return (Math.abs(r - 147) < 8 && Math.abs(g - 200) < 8 && b > 240) || (Math.abs(r - 209) < 8 && Math.abs(g - 234) < 8 && b > 245);
}

// 明治期の低湿地タイルは沖合の埋立地（台場・有明・羽田沖・京葉の埋立地など）を覆っていない。
// そこで、低湿地タイルに何も描かれていない所（またはタイルが無い所）だけ、次の範囲で埋立地とみなす
// 明治の海岸線より沖側の帯（おおよそ手で引いたもの）。ここで低湿地タイルに陸として描かれていない所を埋立地とみなす
const RECLAIM_POLYS = [
  // 芝浦〜品川〜大森〜羽田〜川崎〜鶴見〜横浜〜本牧
  [[139.762, 35.660], [139.757, 35.645], [139.742, 35.620], [139.735, 35.585], [139.748, 35.556], [139.733, 35.536],
   [139.690, 35.497], [139.632, 35.473], [139.641, 35.447], [139.663, 35.418], [139.720, 35.370], [139.870, 35.460],
   [139.890, 35.550], [139.870, 35.615], [139.800, 35.650], [139.775, 35.665]],
  // 深川〜葛西〜浦安〜船橋〜千葉〜市原〜木更津〜富津
  [[139.800, 35.664], [139.830, 35.660], [139.862, 35.654], [139.892, 35.654], [139.950, 35.672], [139.985, 35.686],
   [140.040, 35.656], [140.100, 35.602], [140.082, 35.522], [140.032, 35.482], [139.925, 35.382], [139.855, 35.300],
   [139.815, 35.300], [139.875, 35.385], [139.975, 35.470], [140.035, 35.530], [140.055, 35.600], [139.980, 35.630],
   [139.880, 35.622], [139.800, 35.618]],
];
function inPoly(lon, lat, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function isReclaimed(lon, lat, h) {
  if (!(h < 45)) return false; // ごみ処分場などは高く盛られているので高めに見る
  return RECLAIM_POLYS.some((p) => inPoly(lon, lat, p));
}
export function pixelLonLat(z, x, y, px, py) {
  const n = 1 << z;
  const lon = (x + px / 256) / n * 360 - 180;
  const yy = Math.PI * (1 - 2 * (y + py / 256) / n);
  return [lon, Math.atan(Math.sinh(yy)) * 180 / Math.PI];
}

async function tileImage(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  return createImageBitmap(await res.blob());
}

// 明治の水部のマスク（256×256、1=水）。z10 未満は z10 のタイルを縮めて作る
async function meijiWaterMask(z, x, y, signal) {
  const ctx = new OffscreenCanvas(256, 256).getContext('2d');
  if (z >= 10) {
    const img = await tileImage(`https://cyberjapandata.gsi.go.jp/xyz/swale/${z}/${x}/${y}.png`, signal).catch(() => null);
    if (!img) return null;
    ctx.drawImage(img, 0, 0);
  } else if (z >= 8) {
    const n = 1 << (10 - z), size = 256 / n;
    const jobs = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      jobs.push(tileImage(`https://cyberjapandata.gsi.go.jp/xyz/swale/10/${x * n + i}/${y * n + j}.png`, signal).catch(() => null)
        .then((img) => { if (img) { ctx.imageSmoothingEnabled = false; ctx.drawImage(img, i * size, j * size, size, size); } }));
    }
    await Promise.all(jobs);
  } else return null;
  const d = ctx.getImageData(0, 0, 256, 256).data;
  const m = new Uint8Array(256 * 256);
  let any = false;
  // 1 = 明治の水部、2 = 何も描かれていない所
  for (let i = 0; i < m.length; i++) {
    if (isMeijiWater(d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3])) { m[i] = 1; any = true; }
    else if (d[i * 4 + 3] < 200) m[i] = 2; // タイルの端のにじみも「描かれていない」扱い
  }
  // タイルの端の1〜2列は、内側が水なら水にそろえる（境目に線が出るのを防ぐ）
  for (let k = 0; k < 256; k++) {
    for (const [e, inner] of [[k, k + 512], [k + 255 * 256, k + 253 * 256], [k * 256, k * 256 + 2], [k * 256 + 255, k * 256 + 253]]) {
      if (m[inner] === 1) { m[e] = 1; }
    }
    for (const [e, inner] of [[k + 256, k + 512], [k + 254 * 256, k + 253 * 256], [k * 256 + 1, k * 256 + 2], [k * 256 + 254, k * 256 + 253]]) {
      if (m[inner] === 1) { m[e] = 1; }
    }
  }
  return m;
}

export function registerBasemap(maplibregl) {
  maplibregl.addProtocol('relief', async (params, abort) => {
    const [, z, x, y] = params.url.match(/relief:\/\/(\d+)\/(\d+)\/(\d+)/);
    const cv = new OffscreenCanvas(256, 256);
    const ctx = cv.getContext('2d');
    const out = ctx.createImageData(256, 256);
    let d = null;
    try {
      const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${z}/${x}/${y}.png`, { signal: abort.signal });
      if (res.ok) {
        const bmp = await createImageBitmap(await res.blob());
        const c2 = new OffscreenCanvas(256, 256).getContext('2d');
        c2.drawImage(bmp, 0, 0);
        d = c2.getImageData(0, 0, 256, 256).data;
      }
    } catch (e) {
      if (abort.signal.aborted) throw e;
    }
    const water = await meijiWaterMask(+z, +x, +y, abort.signal);
    // 標高の配列（海・明治の水部は NaN）
    const H = new Float32Array(256 * 256).fill(NaN);
    if (d) {
      for (let i = 0; i < H.length; i++) {
        if (water && water[i] === 1) continue;
        const v = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
        if (v === 8388608) continue;
        const h = (v < 8388608 ? v : v - 16777216) * 0.01;
        if ((!water || water[i] === 2) && +z >= 9) {
          const [lon, lat] = pixelLonLat(+z, +x, +y, i % 256 + 0.5, Math.floor(i / 256) + 0.5);
          if (isReclaimed(lon, lat, h)) continue;
        }
        H[i] = h;
      }
    }
    // 陰影も標高から自前で付ける（地理院の陰影起伏図だと埋立地の起伏が出てしまうため）
    const px = 40075016 * Math.cos(36 * Math.PI / 180) / (256 * (1 << z));
    const exag = 1 + Math.max(0, 12 - z) * 0.35;
    const zen = Math.PI / 4, az = 315 * Math.PI / 180;
    const at = (xx, yy) => {
      const v = H[Math.min(255, Math.max(0, yy)) * 256 + Math.min(255, Math.max(0, xx))];
      return Number.isNaN(v) ? 0 : v;
    };
    for (let yy = 0; yy < 256; yy++) for (let xx = 0; xx < 256; xx++) {
      const i = yy * 256 + xx;
      const h = H[i];
      let c = SEA, k = 1;
      if (!Number.isNaN(h)) {
        c = color(h);
        const dzdx = (at(xx + 1, yy) - at(xx - 1, yy)) / (2 * px) * exag;
        const dzdy = (at(xx, yy + 1) - at(xx, yy - 1)) / (2 * px) * exag;
        const slope = Math.atan(Math.hypot(dzdx, dzdy));
        const aspect = Math.atan2(dzdy, -dzdx);
        const hs = Math.cos(zen) * Math.cos(slope) + Math.sin(zen) * Math.sin(slope) * Math.cos(az - aspect);
        k = Math.min(1.08, 0.62 + 0.55 * hs);
      }
      out.data[i * 4] = Math.min(255, c[0] * k); out.data[i * 4 + 1] = Math.min(255, c[1] * k); out.data[i * 4 + 2] = Math.min(255, c[2] * k); out.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
    const blob = await cv.convertToBlob({ type: 'image/png' });
    return { data: await blob.arrayBuffer() };
  });
}

export const BASE_SOURCES = {
  relief: { type: 'raster', tiles: ['relief://{z}/{x}/{y}'], tileSize: 256, minzoom: 5, maxzoom: 14,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル（標高タイル・明治期の低湿地・ベクトルタイル）を加工して作成</a>' },
  gsivt: { type: 'vector', tiles: ['https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/{z}/{x}/{y}.pbf'], minzoom: 4, maxzoom: 16 },
};

export const BASE_LAYERS = [
  { id: 'relief', type: 'raster', source: 'relief' },
  // 川と湖だけを描く（道路・建物・地名は描かない）
  { id: 'water-area', type: 'fill', source: 'gsivt', 'source-layer': 'WA', paint: { 'fill-color': 'rgb(214,220,239)' } },
  { id: 'river', type: 'line', source: 'gsivt', 'source-layer': 'RvrCL', paint: {
    'line-color': 'rgb(170,184,226)', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.4, 12, 1, 16, 2.5],
  } },
];
