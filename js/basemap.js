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
// そこで、低湿地タイルに何も描かれていない所（またはタイルが無い所）だけ、次の条件で埋立地とみなす
// 高く盛った埋立地（ごみ処分場など）や大きな工業用地。ここは高さ45mまで埋立地とみなす
const BAY_BOXES = [
  [139.755, 35.580, 139.885, 35.648], // 芝浦・台場・有明・豊洲・夢の島・中央防波堤
  [139.735, 35.525, 139.810, 35.598], // 品川沖・大井・羽田
  [139.640, 35.440, 139.790, 35.525], // 川崎・横浜の臨海部
  [139.620, 35.385, 139.700, 35.445], // 本牧・根岸
  [139.865, 35.600, 139.950, 35.650], // 浦安・葛西沖
  [139.940, 35.540, 140.110, 35.660], // 船橋〜千葉の臨海部
  [139.780, 35.290, 140.000, 35.540], // 市原〜袖ケ浦〜君津・富津の臨海部
];
// 東京湾全体。ここでは、明治期の低湿地タイルに陸として描かれていない低い土地（6m 未満）を埋立地とみなす
const BAY = [139.60, 35.25, 140.15, 35.76];
export function isReclaimed(lon, lat, h) {
  if (!(h < 45)) return false;
  if (h < 6 && lon >= BAY[0] && lon <= BAY[2] && lat >= BAY[1] && lat <= BAY[3]) return true;
  for (const [w, s, e, n] of BAY_BOXES) if (lon >= w && lon <= e && lat >= s && lat <= n) return true;
  return false;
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
