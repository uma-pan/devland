// 世界の状態：道と線路、道沿いの区画、駅、港、集落。区画は道の形から毎回同じように作り直せる
import { toXY, toLL, distKm, pathLengthKm, rng } from '../geo.js';
import { elevation } from '../terrain.js';
import { WAYS, CAP } from './data.js';

export const LOT_STEP = 0.08;   // 区画の間口（km）
export const LOT_DEPTH = 0.08;  // 区画の奥行き（km）
const ROAD_HALF = 0.012;

// 0.1km 四方のます目で近くの物を探す
export class Grid {
  constructor(cell = 0.1) { this.cell = cell; this.map = new Map(); }
  key(x, y) { return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`; }
  add(xy, item) { const k = this.key(xy[0], xy[1]); let a = this.map.get(k); if (!a) { a = []; this.map.set(k, a); } a.push(item); }
  near(xy, r, fn) {
    const c = this.cell, n = Math.ceil(r / c);
    const cx = Math.floor(xy[0] / c), cy = Math.floor(xy[1] / c);
    for (let dx = -n; dx <= n; dx++) for (let dy = -n; dy <= n; dy++) {
      const a = this.map.get(`${cx + dx},${cy + dy}`);
      if (a) for (const it of a) if (fn(it) === false) return;
    }
  }
  clear() { this.map.clear(); }
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function newWorld() {
  return {
    roads: [], stations: [], ports: [], lots: [], lotByKey: new Map(),
    lotGrid: new Grid(0.1), segGrid: new Grid(0.1), nextId: 1,
  };
}

// 道（線路）の区間を平面座標で格子に登録
function indexRoad(w, road) {
  const P = road.path.map(toXY);
  road.xy = P;
  for (let i = 1; i < P.length; i++) {
    const m = [(P[i - 1][0] + P[i][0]) / 2, (P[i - 1][1] + P[i][1]) / 2];
    w.segGrid.add(m, { road, a: P[i - 1], b: P[i] });
  }
}

export function rebuildIndex(w) {
  w.segGrid.clear(); w.lotGrid.clear(); w.lotByKey.clear();
  for (const r of w.roads) indexRoad(w, r);
  for (const l of w.lots) { w.lotGrid.add(l.xy, l); w.lotByKey.set(l.key, l); }
}

// 道を加えて、道沿いの区画を作る。区画は地形を読み込んでから作ること
export function addRoad(w, road, { lots = true } = {}) {
  road.lengthKm = pathLengthKm(road.path);
  w.roads.push(road);
  indexRoad(w, road);
  // 新しい道に重なる区画は取り壊す
  const hit = new Set();
  const P = road.xy;
  for (let i = 1; i < P.length; i++) {
    const m = [(P[i - 1][0] + P[i][0]) / 2, (P[i - 1][1] + P[i][1]) / 2];
    w.lotGrid.near(m, 0.15, (l) => { if (l.road !== road.id && segDist(l.xy, P[i - 1], P[i]) < LOT_DEPTH / 2 + ROAD_HALF) hit.add(l); });
  }
  if (hit.size) { w.lots = w.lots.filter((l) => !hit.has(l)); w.lotGrid.clear(); w.lotByKey.clear(); for (const l of w.lots) { w.lotGrid.add(l.xy, l); w.lotByKey.set(l.key, l); } }
  if (lots && WAYS[road.way].frontage) makeLots(w, road);
  return [...hit];
}
export function makeLotsFor(w, road) { if (WAYS[road.way].frontage) makeLots(w, road); }

export function removeRoad(w, road) {
  w.roads = w.roads.filter((r) => r !== road);
  w.lots = w.lots.filter((l) => l.road !== road.id);
  w.stations = w.stations.filter((s) => s.road !== road.id);
  rebuildIndex(w);
}

function makeLots(w, road) {
  const P = road.xy;
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const total = cum[cum.length - 1];
  let j = 0;
  for (let k = 0, s = 0.05; s < total - 0.04; k++, s += LOT_STEP) {
    while (j < P.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1e-9;
    const t = (s - cum[j]) / seg;
    const p = [P[j][0] + (P[j + 1][0] - P[j][0]) * t, P[j][1] + (P[j + 1][1] - P[j][1]) * t];
    const d = [(P[j + 1][0] - P[j][0]) / seg, (P[j + 1][1] - P[j][1]) / seg];
    for (const side of [1, -1]) {
      const n = [-d[1] * side, d[0] * side];
      const off = ROAD_HALF + LOT_DEPTH / 2;
      const c = [p[0] + n[0] * off, p[1] + n[1] * off];
      const cLL = toLL(c);
      // 海・高い山・急な斜面には作らない
      const h = elevation(cLL[0], cLL[1]);
      const h0 = elevation(...toLL(p));
      if (h === undefined || Number.isNaN(h) || h > 700) continue;
      if (h0 !== undefined && !Number.isNaN(h0) && Math.abs(h - h0) > 15) continue;
      // ほかの区画や道と重なる所には作らない
      let ok = true;
      w.lotGrid.near(c, 0.1, (l) => { if (Math.hypot(l.xy[0] - c[0], l.xy[1] - c[1]) < LOT_STEP * 0.85) { ok = false; return false; } });
      if (!ok) continue;
      w.segGrid.near(c, 0.15, (sg) => { if (segDist(c, sg.a, sg.b) < LOT_DEPTH / 2 + ROAD_HALF - 0.004) { ok = false; return false; } });
      if (!ok) continue;
      const h2 = LOT_STEP / 2 * 0.95;
      const a0 = ROAD_HALF + 0.003, a1 = ROAD_HALF + LOT_DEPTH;
      const corner = (along, out) => toLL([p[0] + d[0] * along + n[0] * out, p[1] + d[1] * along + n[1] * out]);
      const poly = [corner(-h2, a0), corner(h2, a0), corner(h2, a1), corner(-h2, a1), corner(-h2, a0)];
      const key = `${road.id}:${side}:${k}`;
      const lot = { id: key, key, road: road.id, xy: c, c: cLL, poly, zone: null, level: 0, auto: !!road.auto, settlement: road.settlement ?? null, value: 0 };
      w.lots.push(lot);
      w.lotByKey.set(key, lot);
      w.lotGrid.add(c, lot);
    }
  }
}

export function lotsNear(w, ll, rKm) {
  const c = toXY(ll), out = [];
  w.lotGrid.near(c, rKm, (l) => { if (Math.hypot(l.xy[0] - c[0], l.xy[1] - c[1]) <= rKm) out.push(l); });
  return out;
}

// 近い道（線路）の点
export function nearestRoadPoint(w, ll, rKm, filter = () => true) {
  const c = toXY(ll);
  let best = null;
  w.segGrid.near(c, rKm, (sg) => {
    if (!filter(sg.road)) return;
    const d = segDist(c, sg.a, sg.b);
    if (d <= rKm && (!best || d < best.d)) best = { d, road: sg.road, a: sg.a, b: sg.b };
  });
  if (!best) return null;
  const r = best.road;
  // 区間の上の一番近い点（丁字路を道の途中に作れるように、頂点ではなく線の上に合わせる）
  const dx = best.b[0] - best.a[0], dy = best.b[1] - best.a[1];
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((c[0] - best.a[0]) * dx + (c[1] - best.a[1]) * dy) / L2)) : 0;
  const proj = [best.a[0] + dx * t, best.a[1] + dy * t];
  let bi = 0, bd = Infinity;
  for (let i = 0; i < r.xy.length; i++) { const d = Math.hypot(r.xy[i][0] - proj[0], r.xy[i][1] - proj[1]); if (d < bd) { bd = d; bi = i; } }
  // 端の近くなら端そのものに合わせる（道を延ばす時）
  const end = bi === 0 || bi === r.xy.length - 1;
  const atEnd = end && bd < 0.04;
  return { road: r, idx: bi, ll: atEnd ? r.path[bi] : toLL(proj), d: best.d, atEnd };
}

export { segDist };

export function lotCapacity(l) { return l.zone ? CAP[l.zone][l.level] : 0; }

// ---- 集落の最初の形：道を格子に並べ、人口に合わせて区画を埋める ----
export function settlementLayout(st) {
  const n = Math.max(1, Math.min(7, Math.round(Math.sqrt(st.pop / 600))));
  const spacing = 0.2;
  const half = ((n - 1) * spacing) / 2 + 0.25;
  const c = toXY([st.lon, st.lat]);
  // 陸が一番多く入る向きを選ぶ
  let bestAng = 0, bestLand = -1;
  for (let a = 0; a < 90; a += 15) {
    const r = a * Math.PI / 180;
    let land = 0;
    for (let i = 0; i < n; i++) for (const t of [-1, -0.5, 0, 0.5, 1]) {
      for (const dir of [0, 1]) {
        const off = (i - (n - 1) / 2) * spacing;
        const ux = dir ? [Math.cos(r), Math.sin(r)] : [-Math.sin(r), Math.cos(r)];
        const vx = dir ? [-Math.sin(r), Math.cos(r)] : [Math.cos(r), Math.sin(r)];
        const p = toLL([c[0] + ux[0] * t * half + vx[0] * off, c[1] + ux[1] * t * half + vx[1] * off]);
        const h = elevation(p[0], p[1]);
        if (h !== undefined && !Number.isNaN(h) && h < 200) land++;
      }
    }
    if (land > bestLand) { bestLand = land; bestAng = r; }
  }
  const roads = [];
  for (const dir of [0, 1]) {
    const ux = dir ? [Math.cos(bestAng), Math.sin(bestAng)] : [-Math.sin(bestAng), Math.cos(bestAng)];
    const vx = dir ? [-Math.sin(bestAng), Math.cos(bestAng)] : [Math.cos(bestAng), Math.sin(bestAng)];
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * spacing;
      // 中心から両側へ伸ばし、海に出たところで止める
      const pts = [];
      for (const sgn of [-1, 1]) {
        const arm = [];
        for (let t = 0; t <= half + 1e-9; t += 0.05) {
          const p = toLL([c[0] + ux[0] * t * sgn + vx[0] * off, c[1] + ux[1] * t * sgn + vx[1] * off]);
          const h = elevation(p[0], p[1]);
          if (h === undefined || Number.isNaN(h)) break;
          arm.push(p);
        }
        if (sgn < 0) pts.push(...arm.reverse()); else pts.push(...arm.slice(1));
      }
      if (pts.length >= 3 && pathLengthKm(pts) > 0.15) roads.push(pts);
    }
  }
  return roads;
}

export function settlementFill(w, st, lots) {
  // 中心に近い区画から、住宅・商業・農地で人口を埋める
  const c = [st.lon, st.lat];
  const sorted = lots.slice().sort((a, b) => distKm(a.c, c) - distKm(b.c, c));
  const lv = st.pop >= 10000 ? 3 : st.pop >= 2500 ? 2 : 1;
  let need = st.pop * 0.85;
  const R = rng(st.id * 7919 + 13);
  let i = 0;
  for (; i < sorted.length && need > 0; i++) {
    const l = sorted[i];
    if (R() < 0.1) { l.zone = 'C'; l.level = Math.max(1, lv - 1); }
    else { l.zone = 'R'; l.level = lv; need -= CAP.R[lv]; }
  }
  // 外側は農地
  const farms = Math.min(sorted.length - i, Math.ceil(st.pop * 0.15 / CAP.A[1]));
  for (let k = 0; k < farms; k++, i++) { sorted[i].zone = 'A'; sorted[i].level = 1; }
}
