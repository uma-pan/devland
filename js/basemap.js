// 道路・建物を描かないリアル地形の下地地図。標高タイルから陸と海、高さの色分けと陰影を自前で描く。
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
    // 標高の配列（海は NaN）
    const H = new Float32Array(256 * 256).fill(NaN);
    if (d) {
      for (let i = 0; i < H.length; i++) {
        const v = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
        if (v === 8388608) continue;
        H[i] = (v < 8388608 ? v : v - 16777216) * 0.01;
      }
    }
    // 陰影も標高から自前で付ける（タイル中央の緯度から1pxの実距離を算出）
    const nTiles = 1 << +z;
    const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * (+y + 0.5) / nTiles)));
    const px = 40075016 * Math.cos(latRad) / (256 * nTiles);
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
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル（標高タイル・ベクトルタイル）を加工して作成</a>' },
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
