// 時代ごとの条件と、線路の費用・速度の計算
import { smoothPath, pathLengthKm, minRadiusKm, distKm } from './geo.js';

export const START_YEAR = 1872;

function interp(table, year) {
  if (year <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (year <= table[i][0]) {
      const [y0, v0] = table[i - 1], [y1, v1] = table[i];
      return v0 + (v1 - v0) * (year - y0) / (y1 - y0);
    }
  }
  return table[table.length - 1][1];
}

export const era = {
  priceIndex: (y) => Math.exp(0.05 * (y - START_YEAR)),
  // 工事費は物価より速く上がる（人件費・用地費）
  buildIndex: (y) => Math.exp(0.062 * (y - START_YEAR)),
  maxSpeed: (type, y) => type === 'shinkansen'
    ? interp([[1958, 210], [1985, 240], [1997, 275], [2013, 320]], y)
    : interp([[1872, 60], [1900, 75], [1925, 90], [1955, 110], [1985, 130]], y),
  roadSpeed: (y) => interp([[1872, 5.5], [1900, 7], [1925, 12], [1950, 16], [1965, 25], [1985, 32], [2010, 35]], y),
  waitMin: (y) => interp([[1872, 45], [1900, 30], [1925, 15], [1950, 10], [1970, 6], [2000, 5]], y),
  catchKm: (y) => interp([[1872, 1.0], [1925, 1.2], [1960, 1.6], [2000, 1.8]], y),
  baseCapFrac: (y) => interp([[1872, 0.08], [1950, 0.25], [2000, 0.45]], y),
};

export const UNLOCK = { elevated: 1905, underground: 1925, shinkansen: 1958 };

export function isUnlocked(key, year) { return year >= (UNLOCK[key] ?? 0); }

const BASE_PER_KM = 35000; // 円（明治初期の物価）。在来線・地上・単線
const HEIGHT_MULT = { ground: 1, elevated: 3, underground: 7 };
const STATION_BASE = 15000;

export function speedFromRadius(type, radiusKm, year) {
  const a = type === 'shinkansen' ? 1.2 : 1.0;
  const curve = 3.6 * Math.sqrt(radiusKm * 1000 * a);
  return Math.max(15, Math.min(era.maxSpeed(type, year), curve));
}

// 人口密度（人/km²）
export function densityAt(pt, towns) {
  let d = 0;
  for (const t of towns) {
    const dist = distKm(pt, [t.lon, t.lat]);
    if (dist > t.s * 4) continue;
    d += t.pop * Math.exp(-dist * dist / (2 * t.s * t.s)) / (2 * Math.PI * t.s * t.s);
  }
  return d;
}

// 線路の評価。points はクリック点（緯度経度）
export function evaluateTrack(points, opt, ctx) {
  return evaluatePath(smoothPath(points, 0.1), opt, ctx);
}

// 点列（緯度経度）になった線路の評価
export function evaluatePath(path, opt, ctx) {
  const lengthKm = pathLengthKm(path);
  const radiusKm = minRadiusKm(path);
  const speed = speedFromRadius(opt.type, radiusKm, ctx.year);

  // 地形をおよそ 200m ごとに調べる
  const step = Math.max(1, Math.round(path.length / 400));
  const samples = [];
  for (let i = 0; i < path.length; i += step) samples.push(path[i]);
  if (samples[samples.length - 1] !== path[path.length - 1]) samples.push(path[path.length - 1]);
  const spacingKm = lengthKm / Math.max(1, samples.length - 1);

  let water = 0, known = 0;
  const h = samples.map(([lon, lat]) => {
    const e = ctx.elevation(lon, lat);
    if (e === undefined) return undefined;
    known++;
    if (Number.isNaN(e)) { water++; return 0; }
    return Math.max(0, e);
  });
  const terrainKnown = known > samples.length * 0.8;

  // 地形の起伏：1km 幅でならした断面からのずれ（切り通し・トンネル・盛土の量の目安）
  let dev = 0, maxGrade = 0;
  if (terrainKnown) {
    const hh = h.map((v) => v ?? 0);
    const w = Math.max(1, Math.round(1 / Math.max(spacingKm, 0.01)));
    const sm = hh.map((_, i) => {
      let s = 0, n = 0;
      for (let k = Math.max(0, i - w); k <= Math.min(hh.length - 1, i + w); k++) { s += hh[k]; n++; }
      return s / n;
    });
    for (let i = 0; i < hh.length; i++) dev += Math.abs(hh[i] - sm[i]);
    dev /= hh.length;
    for (let i = 1; i < sm.length; i++) {
      const g = Math.abs(sm[i] - sm[i - 1]) / (spacingKm * 1000) * 1000; // ‰
      if (g > maxGrade) maxGrade = g;
    }
  }
  const gLimit = opt.type === 'shinkansen' ? 15 : 25;
  let hill = Math.min(4, dev / 15) + Math.max(0, (maxGrade - gLimit) / gLimit) * 0.8;
  let waterAdd = (water / samples.length) * 3.5;

  let urbanAvg = 0;
  for (const p of samples) urbanAvg += densityAt(p, ctx.towns);
  urbanAvg /= samples.length;
  let urban = Math.min(4, urbanAvg / 8000);

  if (opt.height === 'elevated') { urban *= 0.35; }
  if (opt.height === 'underground') { hill *= 0.15; waterAdd *= 0.4; urban *= 0.1; }

  const adds = { hill, water: waterAdd, urban };
  const mult = 1 + hill + waterAdd + urban;
  let perKm = BASE_PER_KM * HEIGHT_MULT[opt.height];
  if (opt.type === 'shinkansen') perKm *= 4;
  else if (opt.tracks === 2) perKm *= 1.8;
  const cost = Math.round(perKm * mult * lengthKm * era.buildIndex(ctx.year));
  // 維持費は明治初期の物価で持ち、毎年の物価を掛けて使う
  const upkeepBase = Math.round(perKm * lengthKm * 0.06);

  return { path, lengthKm, radiusKm, speed, adds, mult, cost, upkeepBase, maxGrade, terrainKnown };
}

export function stationCost(height, type, year) {
  let c = STATION_BASE * HEIGHT_MULT[height] * (type === 'shinkansen' ? 3 : 1);
  return Math.round(c * era.buildIndex(year));
}
