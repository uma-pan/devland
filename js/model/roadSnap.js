// 特別建物の道路スナップ（Cities: Skylines 2 風）：一番近い一般道に正面を向けて沿わせ、
// 道路に面しているか（接続しているか）を判定する。DOM 非依存
import { toXY, toLL } from '../geo.js';
import { INFRA_EDGES } from '../config/constants.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';

function project(p, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2)) : 0;
  const x = ax + dx * t, y = ay + dy * t;
  const L = Math.sqrt(L2) || 1;
  return { x, y, d: Math.hypot(p[0] - x, p[1] - y), ux: dx / L, uy: dy / L };
}

// 建物が面せる道路：一般道（幹線・生活道路）と、市街地に自動で伸びる街路。高架・地下・高速は除く
export function isFrontageEdge(e) {
  const def = INFRA_EDGES[e.kind];
  return !!def && def.mode === 'road' && !!def.directAccess && (e.grade || 'surface') === 'surface';
}

const FRONTAGE_CELL_KM = 2;
const frontageGridCache = new WeakMap();

function getFrontageGrid(graph) {
  const ver = graph._version ?? -1;
  let cached = frontageGridCache.get(graph);
  if (cached && cached.ver === ver) return cached;
  const buckets = new Map();
  for (const e of graph.edges.values()) {
    if (!isFrontageEdge(e)) continue;
    const bb = e.bboxXY;
    let x0, y0, x1, y1;
    if (bb) {
      x0 = bb[0]; y0 = bb[1]; x1 = bb[2]; y1 = bb[3];
    } else if (e.xy?.length) {
      x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
      for (let i = 0; i < e.xy.length; i++) {
        const p = e.xy[i];
        if (p[0] < x0) x0 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[0] > x1) x1 = p[0];
        if (p[1] > y1) y1 = p[1];
      }
    } else continue;
    const gx0 = Math.floor(x0 / FRONTAGE_CELL_KM);
    const gx1 = Math.floor(x1 / FRONTAGE_CELL_KM);
    const gy0 = Math.floor(y0 / FRONTAGE_CELL_KM);
    const gy1 = Math.floor(y1 / FRONTAGE_CELL_KM);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const k = gx * 65536 + gy;
        let arr = buckets.get(k);
        if (!arr) { arr = []; buckets.set(k, arr); }
        arr.push(e);
      }
    }
  }
  cached = { ver, buckets };
  frontageGridCache.set(graph, cached);
  return cached;
}

// 点 xy（km）に最も近い道路の一点と向き
export function nearestFrontage(world, xy, maxKm) {
  let best = null;
  const g = world?.graph;
  if (g && g.edges.size > 0) {
    const { buckets } = getFrontageGrid(g);
    const gx0 = Math.floor((xy[0] - maxKm) / FRONTAGE_CELL_KM);
    const gx1 = Math.floor((xy[0] + maxKm) / FRONTAGE_CELL_KM);
    const gy0 = Math.floor((xy[1] - maxKm) / FRONTAGE_CELL_KM);
    const gy1 = Math.floor((xy[1] + maxKm) / FRONTAGE_CELL_KM);
    const singleCell = gx0 === gx1 && gy0 === gy1;
    const seen = singleCell ? null : new Set();
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const arr = buckets.get(gx * 65536 + gy);
        if (!arr) continue;
        for (let a = 0; a < arr.length; a++) {
          const e = arr[a];
          if (seen) {
            if (seen.has(e)) continue;
            seen.add(e);
          }
          const bb = e.bboxXY;
          if (bb && (xy[0] < bb[0] - maxKm || xy[0] > bb[2] + maxKm || xy[1] < bb[1] - maxKm || xy[1] > bb[3] + maxKm)) continue;
          const P = e.xy;
          for (let i = 0; i < P.length - 1; i++) {
            const r = project(xy, P[i][0], P[i][1], P[i + 1][0], P[i + 1][1]);
            if (r.d <= maxKm && (!best || r.d < best.d)) best = { ...r, edgeId: e.id, name: e.name || INFRA_EDGES[e.kind]?.name || '道路' };
          }
        }
      }
    }
  }
  const st = world?.streets;
  if (st?.segments?.length && st._querySegIds) {
    for (const sid of st._querySegIds(xy[0], xy[1], xy[0], xy[1], maxKm)) {
      const s = st.segments[sid];
      if (!s) continue;
      const r = project(xy, s.x0, s.y0, s.x1, s.y1);
      if (r.d <= maxKm && (!best || r.d < best.d)) best = { ...r, edgeId: null, name: '街路' };
    }
  }
  return best;
}

// 建物の半奥行（km）：モデルの外形はおおむね footprint の 0.5 倍
export const buildingHalfKm = (kind) => (SPECIAL_BUILDINGS[kind]?.footprintKm || 0.15) * 0.5;
// 道路の路肩からの後退距離
const SETBACK_KM = 0.012;

// カーソル位置 ll に置こうとしている建物を、近くの道路に面するよう吸着させる
// 戻り値 { ll, angle（度・ローカル +y が道路と反対＝正面が道路側）, front:[ll,ll]（建物正面→道路の接続線）, road } / null
export function snapBuildingToRoad(world, ll, kind, { searchKm = null } = {}) {
  const half = buildingHalfKm(kind);
  const xy = toXY(ll);
  const r = nearestFrontage(world, xy, searchKm ?? half + 0.35);
  if (!r) return null;
  // 道路から見てカーソル側へ建物を置く
  let nx = -r.uy, ny = r.ux;
  if ((xy[0] - r.x) * nx + (xy[1] - r.y) * ny < 0) { nx = -nx; ny = -ny; }
  const off = half + SETBACK_KM;
  const c = [r.x + nx * off, r.y + ny * off];
  // ローカル +y 軸 = (−sinθ, cosθ) を n に合わせる
  const angle = Math.round(((Math.atan2(-nx, ny) * 180) / Math.PI) * 10) / 10;
  return {
    ll: toLL(c),
    angle,
    front: [toLL([r.x + nx * SETBACK_KM * 0.5, r.y + ny * SETBACK_KM * 0.5]), toLL([r.x + nx * (SETBACK_KM + half * 0.15), r.y + ny * (SETBACK_KM + half * 0.15)])],
    road: { edgeId: r.edgeId, name: r.name, distKm: r.d },
  };
}

// 建物が道路に面しているか（建物の外周から 60m 以内に道路があれば接続）
export function buildingRoadAccess(world, b) {
  const half = buildingHalfKm(b.kind);
  const r = nearestFrontage(world, b.xy || toXY(b.ll), half * 1.42 + 0.06);
  return r ? { connected: true, name: r.name, edgeId: r.edgeId, distKm: r.d } : { connected: false };
}

// 敷地の外形（プレビュー用・経緯度リング）
export function buildingFootprintRing(kind, ll, angleDeg = 0) {
  const half = buildingHalfKm(kind);
  const [cx, cy] = toXY(ll);
  const a = (angleDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const pts = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]];
  return pts.map(([x, y]) => toLL([cx + x * c - y * s, cy + x * s + y * c]));
}
