// 国土地理院の標高タイル（dem_png）を読み込み、任意地点の標高を返す。海は NaN。
const Z = 10;
const URL = (x, y) => `https://cyberjapandata.gsi.go.jp/xyz/dem_png/${Z}/${x}/${y}.png`;

import { isMeijiWater, isReclaimed, pixelLonLat } from './basemap.js';

const tiles = new Map(); // "x/y" -> Float32Array(256*256) | null（読み込み失敗）
let ready = false;

function lon2x(lon) { return (lon + 180) / 360 * (1 << Z); }
function lat2y(lat) {
  const r = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * (1 << Z);
}

export async function loadTerrain(region, onProgress) {
  const x0 = Math.floor(lon2x(region.west)), x1 = Math.floor(lon2x(region.east));
  const y0 = Math.floor(lat2y(region.north)), y1 = Math.floor(lat2y(region.south));
  const jobs = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) jobs.push([x, y]);
  let done = 0;
  await Promise.all(jobs.map(async ([x, y]) => {
    try {
      const res = await fetch(URL(x, y));
      if (!res.ok) {
        // 404 は全面海のタイル
        tiles.set(`${x}/${y}`, res.status === 404 ? 'sea' : null);
      } else {
        const bmp = await createImageBitmap(await res.blob());
        const cv = new OffscreenCanvas(256, 256);
        const ctx = cv.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        const d = ctx.getImageData(0, 0, 256, 256).data;
        const h = new Float32Array(256 * 256);
        for (let i = 0; i < h.length; i++) {
          const v = d[i * 4] * 65536 + d[i * 4 + 1] * 256 + d[i * 4 + 2];
          if (v === 8388608) h[i] = NaN;
          else h[i] = (v < 8388608 ? v : v - 16777216) * 0.01;
        }
        // 明治の海・川だった所は水として扱う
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
          else {
            // 低湿地タイルが無い所でも、東京湾岸の埋立地は海に戻す
            for (let i = 0; i < h.length; i++) {
              const [lon, lat] = pixelLonLat(Z, x, y, i % 256 + 0.5, Math.floor(i / 256) + 0.5);
              if (isReclaimed(lon, lat, h[i])) h[i] = NaN;
            }
          }
        } catch (e) { /* 読めなければそのまま */ }
        tiles.set(`${x}/${y}`, h);
      }
    } catch (e) {
      tiles.set(`${x}/${y}`, null);
    }
    done++;
    onProgress?.(done / jobs.length);
  }));
  ready = true;
}

export function terrainReady() { return ready; }

// 標高（m）。海は NaN、不明は undefined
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
