// 路線上を走る列車・自動車・トラックのアニメーション表示
// 交通シミュレーションの断面交通量に比例した密度で車両を配置し、混雑率に応じて減速させる
import { toXY, toLL } from '../geo.js';
import { INFRA_EDGES } from '../config/constants.js';
import { carsFor } from '../config/transit.js';
import { lineStock, lineCars } from '../config/rollingStock.js';
import { FERRY_DETOUR } from '../model/ferry.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const MAX_VEHICLES = 420;
const MIN_ZOOM = 9.2;
const FRAME_MS = 66;       // 通常時は ~15fps で MapLibre GeoJSON Worker 飽和を防ぐ
const FOLLOW_FRAME_MS = 33; // 列車追跡中のみ 30fps
const REBUILD_MS = 3500;

// 画面上の見かけの速さ（px/秒）：最高速度 120km/h の列車で約 70px/秒
const PX_PER_SEC_AT_120 = 70;

// ズーム ≥13 では列車を点ではなく編成（車両ごとの車体）で描く
export const CAR_ZOOM = 13;
export const CROWD_ZOOM = 14;
const CAR_GAP_KM = 0.0012;

// 編成の各車両がキロ程のどこからどこまでを占めるか。先頭（i=0）は進行方向の端。
// 端の駅では編成がはみ出さないようずらし、環状は継ぎ目で車体を 2 つに分ける
export function carRanges(s, fwd, cars, carLenKm, len, loop = false, gap = CAR_GAP_KM) {
  const n = Math.max(1, cars | 0);
  let cl = carLenKm;
  let L = n * cl + (n - 1) * gap;
  if (!loop && L > len) { const k = len / L; cl *= k; gap *= k; L = len; }
  const dir = fwd ? 1 : -1;
  let head = s;
  if (!loop) {
    if (fwd && head - L < 0) head = L;
    if (!fwd && head + L > len) head = len - L;
  }
  const out = [];
  const wrap = (x) => ((x % len) + len) % len;
  for (let i = 0; i < n; i++) {
    const h = head - dir * i * (cl + gap);
    const t = h - dir * cl;
    if (!loop) { out.push({ i, a: h, b: t }); continue; }
    const wh = wrap(h), wt = wrap(t);
    // 継ぎ目をまたぐ車両は 2 つに分ける
    if (fwd ? wt > wh : wt < wh) {
      out.push({ i, a: wh, b: fwd ? 0 : len });
      out.push({ i, a: fwd ? len : 0, b: wt, part: true });
    } else out.push({ i, a: wh, b: wt });
  }
  return out;
}

// 折れ線（xy・累積距離 cum）の a→b 区間を取り出し、進行方向（キロ程の増える向き）の左へ side km ずらす
export function sliceOffset(xy, cum, a, b, side) {
  const len = cum[cum.length - 1];
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(len, Math.max(a, b));
  const find = (d) => {
    let l = 0, h = cum.length - 1;
    while (h - l > 1) { const m = (l + h) >> 1; if (cum[m] <= d) l = m; else h = m; }
    return l;
  };
  const at = (d, i) => {
    const seg = cum[i + 1] - cum[i] || 1e-9;
    const u = (d - cum[i]) / seg;
    const dx = (xy[i + 1][0] - xy[i][0]) / seg, dy = (xy[i + 1][1] - xy[i][1]) / seg;
    return [xy[i][0] + (xy[i + 1][0] - xy[i][0]) * u - dy * side, xy[i][1] + (xy[i + 1][1] - xy[i][1]) * u + dx * side];
  };
  const i0 = find(lo), i1 = find(hi);
  const pts = [at(lo, Math.min(i0, cum.length - 2))];
  for (let i = i0 + 1; i <= i1 && i < cum.length - 1; i++) {
    // 頂点は前後の区間の法線の平均でずらす（カーブで車体が曲がる）
    const pa = xy[i - 1], pb = xy[i], pc = xy[i + 1];
    const l1 = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1e-9, l2 = Math.hypot(pc[0] - pb[0], pc[1] - pb[1]) || 1e-9;
    const nx = -((pb[1] - pa[1]) / l1 + (pc[1] - pb[1]) / l2) / 2, ny = ((pb[0] - pa[0]) / l1 + (pc[0] - pb[0]) / l2) / 2;
    pts.push([pb[0] + nx * side, pb[1] + ny * side]);
  }
  pts.push(at(hi, Math.min(i1, cum.length - 2)));
  return a <= b ? pts : pts.reverse();
}

// 駅で待つ人の数（点の数）：1 日の利用者から。数千人で数点、数十万人で最大 48 点
export const crowdDots = (ridership) => Math.max(0, Math.min(48, Math.round(Math.sqrt(Math.max(0, ridership || 0)) / 9)));

// 1 往復の運行パターン（駅で停車し、加速→惰行→減速する）。τ（秒）→ 位置 s（km）・速度・力行/制動
// stopS：駅のキロ程（昇順）。両端は必ず停車点にする
// loop: 環状運転（端で折り返さず、終点＝始点へ戻って一方向に回り続ける）
export function buildRunProfile(stopS, len, vmaxKmh, { accel = 0.83, decel = 0.97, dwell = 20, turn = 45, loop = false } = {}) {
  const pts = [0];
  for (const s of [...stopS].sort((a, b) => a - b)) if (s > pts[pts.length - 1] + 0.05 && s < len - 0.05) pts.push(s);
  pts.push(Math.max(len, 0.06));
  const vmax = Math.max(5, vmaxKmh / 3.6);
  const legs = [];
  let T = 0;
  const addRun = (s0, dir, Dkm) => {
    const D = Dkm * 1000;
    let vp = vmax;
    let da = (vp * vp) / (2 * accel), db = (vp * vp) / (2 * decel);
    if (da + db > D) {
      vp = Math.sqrt((2 * D * accel * decel) / (accel + decel));
      da = (vp * vp) / (2 * accel);
      db = (vp * vp) / (2 * decel);
    }
    const ta = vp / accel, tb = vp / decel, tc = (D - da - db) / vp;
    legs.push({ run: true, t0: T, T: ta + tc + tb, s0, dir, D, vp, ta, tc, da, db });
    T += ta + tc + tb;
  };
  const addDwell = (s0, dir, d) => { legs.push({ run: false, t0: T, T: d, s0, dir }); T += d; };
  for (let i = 0; i < pts.length - 1; i++) {
    addDwell(pts[i], 1, i === 0 && !loop ? turn : dwell);
    addRun(pts[i], 1, pts[i + 1] - pts[i]);
  }
  for (let i = loop ? 0 : pts.length - 1; i > 0; i--) {
    addDwell(pts[i], -1, i === pts.length - 1 ? turn : dwell);
    addRun(pts[i], -1, pts[i] - pts[i - 1]);
  }
  function sample(tau) {
    let u = ((tau % T) + T) % T;
    let lo = 0, hi = legs.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (legs[m].t0 <= u) lo = m; else hi = m - 1; }
    const L = legs[lo];
    u -= L.t0;
    if (!L.run) return { s: L.s0, fwd: L.dir > 0, kmh: 0, tr: 'stop' };
    let x, v, tr;
    if (u < L.ta) { x = 0.5 * accel * u * u; v = accel * u; tr = 'accel'; }
    else if (u < L.ta + L.tc) { x = L.da + L.vp * (u - L.ta); v = L.vp; tr = 'cruise'; }
    else { const w = Math.min(u - L.ta - L.tc, L.vp / decel); x = L.D - L.db + L.vp * w - 0.5 * decel * w * w; v = Math.max(0, L.vp - decel * w); tr = 'brake'; }
    return { s: L.s0 + (L.dir * Math.min(x, L.D)) / 1000, fwd: L.dir > 0, kmh: v * 3.6, tr };
  }
  return { T, sample, legs };
}

function vehicleClass(edge) {
  const def = INFRA_EDGES[edge.kind];
  if (def?.mode === 'rail') return edge.kind === 'shinkansen' ? 's' : 'r';
  return 'c';
}

export function createVehicleLayer(map) {
  let enabled = true;
  let paused = false;
  let getGraph = () => null;
  let getTransit = () => null;
  let isBusy = () => false;
  let trains = []; // 運行系統ごとの列車（系統カラーで描画）
  let lineGeom = new Map(); // lineId -> { sig, xy[], cum[], len, speedKmh, bb }
  let vehicles = [];
  let geomCache = new Map(); // edgeId -> { path, xy[], cum[], len, minLon, maxLon, minLat, maxLat }
  let lastGraphVer = -1;
  let lastRebuild = 0;
  let lastFrame = 0;
  let rafId = 0;
  let lastT = 0;
  let nextTid = 1;
  let follow = null; // { tid, lid }
  let onFollow = () => {};
  let lastFollowEmit = 0;
  let sourceIsEmpty = true;
  let timeScale = 1;
  let lastTickAt = 0;
  let crowd = []; // ホームで待つ人の点（rebuild ごとに作り直す）
  let carsEmpty = true;

  function ensureLayers() {
    if (map.getSource('vehicles')) return;
    map.addSource('vehicles', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'vehicles',
      type: 'circle',
      source: 'vehicles',
      minzoom: MIN_ZOOM,
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          9, ['match', ['get', 'm'], 's', 2.6, 'r', 2.2, 'f', 3, 'b', 1.6, 't', 1.5, 1.2],
          14, ['match', ['get', 'm'], 's', 5.5, 'r', 4.8, 'f', 6, 'b', 3.6, 't', 3.2, 2.6],
        ],
        'circle-color': ['case', ['has', 'c'], ['get', 'c'], ['match', ['get', 'm'], 's', '#ec4899', 'r', '#2563eb', 't', '#a16207', '#f97316']],
        'circle-stroke-color': ['case', ['==', ['get', 'f'], 1], '#facc15', '#ffffff'],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 1.4],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, 0, MIN_ZOOM + 0.4, ['case', ['==', ['get', 'h'], 1], 0, 0.95]],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, 0, MIN_ZOOM + 0.4, ['case', ['==', ['get', 'h'], 1], 0, 0.9]],
        'circle-pitch-alignment': 'map',
      },
    });
    // 編成（ズーム ≥13）：車体の縁取り → 車体 → 前照灯・尾灯。ホームで待つ人（ズーム ≥14）
    map.addSource('vehicle-cars', { type: 'geojson', data: EMPTY });
    const carW = (k) => ['interpolate', ['exponential', 2], ['zoom'], CAR_ZOOM, 2.6 * k, 16, 6 * k, 19, 40 * k];
    map.addLayer({ id: 'vehicle-crowd', type: 'circle', source: 'vehicle-cars', minzoom: CROWD_ZOOM - 0.1, filter: ['==', ['get', 'k'], 'p'],
      paint: { 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], CROWD_ZOOM, 0.9, 17, 2.2, 19, 6], 'circle-color': ['get', 'c'], 'circle-opacity': 0.85, 'circle-pitch-alignment': 'map' } });
    map.addLayer({ id: 'vehicle-cars-casing', type: 'line', source: 'vehicle-cars', minzoom: CAR_ZOOM - 0.1, filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': ['case', ['==', ['get', 'f'], 1], '#facc15', '#1e293b'], 'line-width': carW(1.45) } });
    map.addLayer({ id: 'vehicle-cars', type: 'line', source: 'vehicle-cars', minzoom: CAR_ZOOM - 0.1, filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'c'], 'line-width': carW(1) } });
    map.addLayer({ id: 'vehicle-lights', type: 'circle', source: 'vehicle-cars', minzoom: CAR_ZOOM - 0.1, filter: ['in', ['get', 'k'], ['literal', ['hl', 'tl']]],
      paint: { 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], CAR_ZOOM, 0.9, 16, 1.8, 19, 9], 'circle-color': ['match', ['get', 'k'], 'hl', '#fffbe6', '#ef4444'], 'circle-pitch-alignment': 'map' } });
  }

  function edgeGeom(e) {
    let g = geomCache.get(e.id);
    if (g && g.path === e.path) return g;
    const pts = e.path;
    const xy = new Array(pts.length);
    const cum = new Float64Array(pts.length);
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p[0] < minLon) minLon = p[0];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[1] > maxLat) maxLat = p[1];
      xy[i] = toXY(p);
      if (i > 0) {
        const dx = xy[i][0] - xy[i - 1][0];
        const dy = xy[i][1] - xy[i - 1][1];
        cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dy * dy);
      }
    }
    g = { path: pts, xy, cum, len: cum[pts.length - 1] || 0.001, minLon, maxLon, minLat, maxLat };
    geomCache.set(e.id, g);
    return g;
  }

  function pointAt(g, s, side) {
    const { xy, cum, len } = g;
    const d = s < 0 ? 0 : s > len ? len : s;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid; else hi = mid;
    }
    const segLen = cum[hi] - cum[lo] || 1e-6;
    const t = (d - cum[lo]) / segLen;
    const a = xy[lo], b = xy[hi];
    const invSeg = 1 / segLen;
    const dx = (b[0] - a[0]) * invSeg;
    const dy = (b[1] - a[1]) * invSeg;
    // 進行方向の左側へ少しずらして上下線・対向車線を分ける（日本は道路も鉄道も左側通行）
    return toLL([a[0] + (b[0] - a[0]) * t - dy * side, a[1] + (b[1] - a[1]) * t + dx * side]);
  }

  // 断面交通量から各エッジの目標車両数を決め、既存車両を維持しつつ増減させる
  function rebuild(graph, zoom) {
    const capMax = zoom < 11 ? 220 : MAX_VEHICLES;
    const wants = [];
    let total = 0;
    for (const e of graph.edges.values()) {
      const cls = vehicleClass(e);
      // 系統管理下の線路は系統ごとの列車で描画する
      if (cls !== 'c' && e.serviceTph !== undefined) continue;
      const flow = (e.flowPassenger || 0) + (cls === 'c' ? (e.flowFreight || 0) * 1.2 : 0);
      if (flow < 50) continue;
      const perKm = cls === 'c' ? Math.min(2.6, flow / 8000) : Math.min(0.8, flow / 25000);
      const n = Math.max(1, Math.round(perKm * e.lengthKm));
      wants.push({ e, cls, n });
      total += n;
    }
    const scale = total > capMax ? capMax / total : 1;
    const byEdge = new Map();
    for (const v of vehicles) {
      if (!graph.getEdge(v.eid)) continue;
      if (!byEdge.has(v.eid)) byEdge.set(v.eid, []);
      byEdge.get(v.eid).push(v);
    }
    const next = [];
    for (const { e, cls, n } of wants) {
      const target = Math.max(scale < 1 ? 0 : 1, Math.round(n * scale));
      const have = byEdge.get(e.id) || [];
      const g = edgeGeom(e);
      for (let i = 0; i < target; i++) {
        if (i < have.length) { next.push(have[i]); continue; }
        const isTruck = cls === 'c' && Math.random() < Math.min(0.5, (e.flowFreight || 0) / Math.max(1, (e.flowPassenger || 0) + (e.flowFreight || 0)));
        next.push({
          eid: e.id,
          s: Math.random() * g.len,
          dir: e.oneway ? 1 : (Math.random() < 0.5 ? 1 : -1),
          m: isTruck ? 't' : cls,
          jitter: 0.85 + Math.random() * 0.3,
        });
      }
    }
    vehicles = next;
  }

  // 系統の経路（停車駅順のエッジ列）を1本の折れ線にする
  function routeGeom(graph, line) {
    const r = line.route;
    if (!line.valid || (!r?.edgeIds?.length && !(line.mode === 'ferry' && r?.path?.length >= 2))) return null;
    const sig = `${graph._version}:${r.edgeIds.join(',')}:${r.timeMin}`;
    const cached = lineGeom.get(line.id);
    if (cached && cached.sig === sig) return cached;
    const xy = [];
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    // フェリー：港を結ぶ航路の折れ線
    if (line.mode === 'ferry') for (const p of r.path || []) {
      if (p[0] < minLon) minLon = p[0];
      if (p[0] > maxLon) maxLon = p[0];
      if (p[1] < minLat) minLat = p[1];
      if (p[1] > maxLat) maxLat = p[1];
      xy.push(toXY(p));
    }
    r.edgeIds.forEach((id, i) => {
      const e = graph.getEdge(id);
      if (!e?.path) return;
      const pts = e.from === r.nodeIds[i] ? e.path : [...e.path].reverse();
      for (let k = xy.length ? 1 : 0; k < pts.length; k++) {
        const p = pts[k];
        if (p[0] < minLon) minLon = p[0];
        if (p[0] > maxLon) maxLon = p[0];
        if (p[1] < minLat) minLat = p[1];
        if (p[1] > maxLat) maxLat = p[1];
        xy.push(toXY(p));
      }
    });
    if (xy.length < 2) return null;
    const cum = new Float64Array(xy.length);
    for (let i = 1; i < xy.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    }
    const stops = [];
    let k = 0;
    // 路線バス：停留所のキロ程そのまま
    if (line.mode === 'ferry') for (const pt of r.ports || []) stops.push({ s: Math.min(cum[xy.length - 1], pt.s / FERRY_DETOUR), name: graph.getNode(pt.id)?.name || '港' });
    if (line.mode === 'bus') for (const st of r.busStops || []) stops.push({ s: Math.min(cum[xy.length - 1], st.s), name: st.stationId ? (graph.getNode(st.stationId)?.name || 'バス停') + '前' : 'バス停' });
    for (const nid of line.mode === 'bus' || line.mode === 'ferry' ? [] : (r.stations || [])) {
      const n = graph.getNode(nid);
      if (!n) continue;
      const p = toXY(n.ll);
      let best = k, bd = Infinity;
      for (let i = k; i < xy.length; i++) {
        const d = Math.hypot(xy[i][0] - p[0], xy[i][1] - p[1]);
        if (d < bd) { bd = d; best = i; }
      }
      k = best;
      stops.push({ s: cum[best], name: n.name || '駅' });
    }
    const len = cum[xy.length - 1] || 0.001;
    const speedKmh = Math.max(20, (r.lengthKm / Math.max(1, r.timeMin)) * 60);
    const kind = line.trainKind || 'rail';
    // 車種の最高速度・加減速度で走らせる（線路の設計速度が低ければそちらに合わせる）
    const stock = lineStock({ ...line, stock: line.stockId || line.stock });
    let maxDesign = 0;
    for (const id of r.edgeIds) maxDesign = Math.max(maxDesign, graph.getEdge(id)?.designSpeedKmh || 0);
    const vmax = Math.min(stock.vmax, maxDesign || stock.vmax, kind === 'tram' ? 40 : Infinity);
    const opts = { accel: stock.accel / 3.6, decel: stock.decel / 3.6, dwell: kind === 'shinkansen' ? 60 : kind === 'tram' ? 12 : kind === 'bus' ? 10 : kind === 'ferry' ? 90 : 20, loop: !!line.loop };
    const stopS = stops.map((x) => x.s);
    const g = {
      sig, path: null, xy, cum, stops, len, speedKmh, loop: !!line.loop, carLenKm: (stock.carLenM || 20) / 1000,
      minLon, maxLon, minLat, maxLat,
      profile: buildRunProfile(stopS, len, vmax, opts),
      // 環状の逆回り（外回り）：キロ程を裏返した停車位置で同じ走り方をする
      profileRev: line.loop ? buildRunProfile(stopS.map((x) => len - x), len, vmax, opts) : null,
    };
    lineGeom.set(line.id, g);
    return g;
  }

  // 本数 × 往復時間 から編成数を決め、往復サイクル上に等間隔で配置する
  function rebuildTrains(graph) {
    const transit = getTransit();
    if (!transit) { trains = []; return; }
    const prev = new Map();
    for (const t of trains) {
      if (!prev.has(t.lid)) prev.set(t.lid, []);
      prev.get(t.lid).push(t);
    }
    const next = [];
    for (const line of transit.all()) {
      const g = routeGeom(graph, line);
      if (!g) continue;
      // 編成数 = 1 往復の所要時間 ÷ 運転間隔（ラッシュ時の本数）
      const cycle = g.profile.T;
      const perLineCap = transit.size > 80 ? 6 : 28;
      const n = Math.max(1, Math.min(perLineCap, Math.round((cycle * (line.tph || 1)) / 3600)));
      const have = prev.get(line.id) || [];
      const kind = line.trainKind || 'rail';
      const cars = lineCars({ ...line, stock: line.stockId || line.stock });
      if (have.length === (g.profileRev ? 2 * n : n) && have[0].cycle === cycle) {
        for (const t of have) { t.c = line.color; t.kind = kind; t.cars = cars; next.push(t); }
        continue;
      }
      const base = have.length ? (have[0].p / have[0].cycle) * cycle : Math.random() * cycle;
      for (let i = 0; i < n; i++) next.push({ id: nextTid++, lid: line.id, p: (base + (i * cycle) / n) % cycle, cycle, c: line.color, m: kind === 'shinkansen' ? 's' : kind === 'bus' ? 'b' : kind === 'ferry' ? 'f' : 'r', kind, cars, cur: null });
      // 環状は内回り・外回りの両方向に同じ本数を走らせる
      if (g.profileRev) for (let i = 0; i < n; i++) next.push({ id: nextTid++, lid: line.id, rev: true, p: (base + ((i + 0.5) * cycle) / n) % cycle, cycle, c: line.color, m: kind === 'shinkansen' ? 's' : kind === 'bus' ? 'b' : kind === 'ferry' ? 'f' : 'r', kind, cars, cur: null });
    }
    trains = next;
  }

  function pickNextEdge(graph, cur, nodeId) {
    const curDef = INFRA_EDGES[cur.kind];
    const cands = graph.edgesOf(nodeId).filter((x) => {
      if (x.id === cur.id) return false;
      const d = INFRA_EDGES[x.kind];
      if (!d || d.mode !== curDef?.mode) return false;
      if (d.mode === 'rail') return (d.railGroup || 'conventional') === (curDef.railGroup || 'conventional');
      if (x.oneway && x.from !== nodeId) return false;
      return true;
    });
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)];
  }

  function setSourceEmpty(src) {
    if (!sourceIsEmpty) {
      src.setData(EMPTY);
      sourceIsEmpty = true;
    }
  }

  function tick(now) {
    rafId = 0;
    if (!enabled || (paused && !follow)) return;
    rafId = requestAnimationFrame(tick);
    if (document.hidden) { lastT = now; return; }
    const frameMs = follow ? FOLLOW_FRAME_MS : FRAME_MS;
    if (now - lastFrame < frameMs) return;

    // カメラ移動・ゾーニング塗装中は GeoJSON 再送信を止めてパン/ズームの 60fps を最優先する
    if (!follow && (map.isMoving() || isBusy())) {
      lastT = now;
      lastFrame = now;
      return;
    }

    const dt = Math.min(0.12, (now - (lastT || now)) / 1000);
    lastT = now;
    lastTickAt = now;
    lastFrame = now;
    const graph = getGraph();
    const src = map.getSource('vehicles');
    const carSrc = map.getSource('vehicle-cars');
    if (!graph || !src) return;
    const zoom = map.getZoom();
    const carMode = zoom >= CAR_ZOOM && !!carSrc;
    if (!carMode && carSrc && !carsEmpty) { carSrc.setData(EMPTY); carsEmpty = true; }
    const effMinZoom = !follow && graph.edges.size > 1000 ? Math.max(MIN_ZOOM, 8.4) : MIN_ZOOM;
    if (zoom < effMinZoom) {
      if (vehicles.length || trains.length) { vehicles = []; trains = []; }
      setSourceEmpty(src);
      return;
    }
    if (graph._version !== lastGraphVer || now - lastRebuild > REBUILD_MS) {
      if (graph._version !== lastGraphVer) geomCache = new Map();
      lastGraphVer = graph._version;
      lastRebuild = now;
      rebuild(graph, zoom);
      rebuildTrains(graph);
      crowd = zoom >= CROWD_ZOOM ? buildCrowd(graph) : [];
    }

    if (!vehicles.length && !trains.length) {
      setSourceEmpty(src);
      return;
    }

    const c = map.getCenter();
    const kmPerPx = (40075 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180))) / (512 * Math.pow(2, zoom));
    const kmPerSecPerKmh = (PX_PER_SEC_AT_120 * kmPerPx) / 120;
    // 実時間 1 秒あたりに進める運行時刻（秒）：実際の速さに対する画面上の速さの倍率
    timeScale = kmPerSecPerKmh * 3600;
    const side = Math.min(0.012, 4 * kmPerPx);
    const b = map.getBounds();
    const padLon = (b.getEast() - b.getWest()) * 0.1;
    const padLat = (b.getNorth() - b.getSouth()) * 0.1;
    const w = b.getWest() - padLon, ea = b.getEast() + padLon, so = b.getSouth() - padLat, no = b.getNorth() + padLat;

    const features = [];
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      let e = graph.getEdge(v.eid);
      if (!e) continue;
      let g = edgeGeom(e);
      const cong = e.congestion || 0;
      const spd = (e.designSpeedKmh || INFRA_EDGES[e.kind]?.maxSpeedKmh || 60) * v.jitter / (1 + cong * cong * 1.5);
      v.s += v.dir * spd * kmPerSecPerKmh * dt;
      if (v.s > g.len || v.s < 0) {
        const endNode = v.s > g.len ? e.to : e.from;
        const nx = pickNextEdge(graph, e, endNode);
        if (nx) {
          const ng = edgeGeom(nx);
          const startsAtFrom = nx.from === endNode;
          const over = v.s > g.len ? v.s - g.len : -v.s;
          v.eid = nx.id;
          v.dir = startsAtFrom ? 1 : -1;
          v.s = startsAtFrom ? Math.min(ng.len, over) : Math.max(0, ng.len - over);
          e = nx;
          g = ng;
        } else if (e.oneway) {
          v.dir = 1;
          v.s = 0;
        } else {
          v.dir = -v.dir;
          v.s = Math.max(0, Math.min(g.len, v.s));
        }
      }
      // エッジ全体が画面外なら pointAt + toLL を丸ごとスキップ
      if (g.maxLon < w || g.minLon > ea || g.maxLat < so || g.minLat > no) continue;
      const ll = pointAt(g, v.s, side * v.dir);
      if (ll[0] < w || ll[0] > ea || ll[1] < so || ll[1] > no) continue;
      features.push({ type: 'Feature', properties: { m: v.m }, geometry: { type: 'Point', coordinates: ll } });
    }

    if (follow && !trains.some((t) => t.id === follow.tid)) {
      const alt = trains.find((t) => t.lid === follow.lid);
      if (alt) follow.tid = alt.id; else stopFollow();
    }
    let followed = null;
    const carFeats = [];
    let visibleTrains = 0;
    const maxVisibleTrains = trains.length > 200 ? 140 : 400;
    for (let i = 0; i < trains.length; i++) {
      const t = trains[i];
      const g = lineGeom.get(t.lid);
      if (!g) continue;
      // 運行パターン上の時刻を進める（画面上の見かけの速さに合わせて時間を圧縮）
      t.p = (t.p + timeScale * dt) % t.cycle;
      const isF = follow && t.id === follow.tid;
      // 路線全体が画面外なら profile.sample / pointAt を丸ごとスキップ
      if (!isF && (visibleTrains >= maxVisibleTrains || g.maxLon < w || g.minLon > ea || g.maxLat < so || g.minLat > no)) continue;
      let cur = t.rev && g.profileRev ? g.profileRev.sample(t.p) : g.profile.sample(t.p);
      if (t.rev && g.profileRev) cur = { ...cur, s: g.len - cur.s, fwd: !cur.fwd };
      t.cur = cur;
      const fwd = cur.fwd;
      const s = cur.s;
      const ll = pointAt(g, s, side * (fwd ? 1 : -1));
      if (isF) followed = { t, g, s, fwd, ll };
      if (!isF && (ll[0] < w || ll[0] > ea || ll[1] < so || ll[1] > no)) continue;
      visibleTrains++;
      // 点はクリック判定用に常に置く（編成表示中は透明）
      features.push({ type: 'Feature', properties: { m: t.m, c: t.c, tid: t.id, lid: t.lid, f: isF ? 1 : 0, h: carMode ? 1 : 0 }, geometry: { type: 'Point', coordinates: ll } });
      if (carMode) pushCars(carFeats, t, g, s, fwd, side * (fwd ? 1 : -1), isF);
    }
    if (carMode) {
      for (const p of crowd) carFeats.push(p);
      if (carFeats.length || !carsEmpty) { carSrc.setData({ type: 'FeatureCollection', features: carFeats }); carsEmpty = carFeats.length === 0; }
    }

    if (features.length === 0) {
      setSourceEmpty(src);
    } else {
      sourceIsEmpty = false;
      src.setData({ type: 'FeatureCollection', features });
    }

    if (followed) {
      map.jumpTo({ center: followed.ll });
      if (now - lastFollowEmit > 250) {
        lastFollowEmit = now;
        const { g, s, fwd } = followed;
        const ahead = fwd ? g.stops.find((x) => x.s > s + 0.05) : [...g.stops].reverse().find((x) => x.s < s - 0.05);
        const bound = fwd ? g.stops[g.stops.length - 1] : g.stops[0];
        onFollow({ lineId: followed.t.lid, next: ahead?.name || null, nextKm: ahead ? Math.abs(ahead.s - s) : 0, bound: bound?.name || null, speedKmh: Math.round(followed.t.cur?.kmh ?? g.speedKmh), stopped: followed.t.cur?.tr === 'stop' });
      }
    }
  }

  // 編成の車体（車両ごとの LineString）と前照灯・尾灯
  function pushCars(out, t, g, s, fwd, side, isF) {
    const ranges = carRanges(s, fwd, t.cars || 1, g.carLenKm || 0.02, g.len, g.loop);
    const f = isF ? 1 : 0;
    for (const r of ranges) {
      const pts = sliceOffset(g.xy, g.cum, r.a, r.b, side);
      if (pts.length < 2) continue;
      out.push({ type: 'Feature', properties: { c: t.c, f, k: r.i === 0 ? 'h' : 'm' }, geometry: { type: 'LineString', coordinates: pts.map(toLL) } });
    }
    const first = ranges[0], last = ranges[ranges.length - 1];
    if (first) out.push({ type: 'Feature', properties: { k: 'hl' }, geometry: { type: 'Point', coordinates: toLL(sliceOffset(g.xy, g.cum, first.a, first.a + (fwd ? -1e-4 : 1e-4), side)[0]) } });
    if (last) out.push({ type: 'Feature', properties: { k: 'tl' }, geometry: { type: 'Point', coordinates: toLL(sliceOffset(g.xy, g.cum, last.b, last.b + (fwd ? 1e-4 : -1e-4), side)[0]) } });
  }

  // 画面内の駅のホームに、1 日の利用者に応じた人の点を置く（線路の両側のホーム）
  function buildCrowd(graph) {
    const out = [];
    const b = map.getBounds();
    for (const n of graph.nodes.values()) {
      if (n.kind !== 'station' && n.kind !== 'shinkansen_station') continue;
      const [lon, lat] = n.ll;
      if (lon < b.getWest() || lon > b.getEast() || lat < b.getSouth() || lat > b.getNorth()) continue;
      const k = crowdDots(n.ridership);
      if (!k) continue;
      const e = graph.edgesOf(n.id).find((x) => x && x.mode === 'rail' && x.path?.length >= 2);
      if (!e) continue;
      const a = toXY(e.path[0]), z = toXY(e.path[e.path.length - 1]);
      const p0 = toXY(n.ll);
      const near = Math.hypot(a[0] - p0[0], a[1] - p0[1]) < Math.hypot(z[0] - p0[0], z[1] - p0[1]) ? [a, toXY(e.path[1])] : [z, toXY(e.path[e.path.length - 2])];
      let dx = near[1][0] - near[0][0], dy = near[1][1] - near[0][1];
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const platLen = 0.06 + 0.04 * (n.level || 1);
      const busy = (n.congestion || 0) > 0.9;
      for (let i = 0; i < k; i++) {
        const along = (Math.random() - 0.5) * platLen;
        const sideSign = Math.random() < 0.5 ? -1 : 1;
        const lat2 = sideSign * (0.009 + Math.random() * 0.004 + (n.level >= 2 ? 0.004 : 0));
        out.push({ type: 'Feature', properties: { k: 'p', c: busy ? '#b91c1c' : '#334155' }, geometry: { type: 'Point', coordinates: toLL([p0[0] + dx * along - dy * lat2, p0[1] + dy * along + dx * lat2]) } });
      }
    }
    return out;
  }

  function stopFollow() {
    if (!follow) return;
    follow = null;
    onFollow(null);
  }

  // クリック地点の列車を追跡（カメラが列車についていく）
  function followAt(point) {
    if (!map.getLayer('vehicles')) return false;
    const r = 8;
    const feats = map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers: ['vehicles'] });
    const f = feats.find((x) => x.properties?.tid);
    if (!f) return false;
    follow = { tid: Number(f.properties.tid), lid: f.properties.lid };
    if (map.getZoom() < 12) map.jumpTo({ zoom: 12.5 });
    start();
    return true;
  }

  map.on('dragstart', () => stopFollow());

  // ---------- 音響用：聞き手（xy, km）の近くの列車 ----------
  function xyAt(g, s) {
    const { xy, cum } = g;
    if (s <= 0) return xy[0];
    if (s >= g.len) return xy[xy.length - 1];
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const u = (s - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
    return [xy[lo][0] + (xy[hi][0] - xy[lo][0]) * u, xy[lo][1] + (xy[hi][1] - xy[lo][1]) * u];
  }
  // 線路上で聞き手にいちばん近い点のキロ程（区間 [s0, s1] の中だけ探す）
  function nearestS(g, p, s0, s1) {
    const { xy, cum } = g;
    let best = s0, bd = Infinity;
    for (let i = 0; i < xy.length - 1; i++) {
      if (cum[i + 1] < s0 || cum[i] > s1) continue;
      const ax = xy[i][0], ay = xy[i][1];
      const dx = xy[i + 1][0] - ax, dy = xy[i + 1][1] - ay;
      const L2 = dx * dx + dy * dy || 1e-12;
      const u = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2));
      const d = Math.hypot(ax + dx * u - p[0], ay + dy * u - p[1]);
      if (d < bd) { bd = d; best = cum[i] + (cum[i + 1] - cum[i]) * u; }
    }
    return Math.max(s0, Math.min(s1, best));
  }
  function audibleTrains(p, maxKm) {
    const out = [];
    if (!enabled || !trains.length || performance.now() - lastTickAt > 1500) return out;
    for (const t of trains) {
      const g = lineGeom.get(t.lid);
      if (!g || !t.cur || t.kind === 'bus' || t.kind === 'ferry') continue; // バス・船は列車の音を出さない
      const lenKm = (t.cars * (t.kind === 'shinkansen' ? 25 : t.kind === 'tram' ? 14 : 20)) / 1000;
      const { s, fwd } = t.cur;
      const head = xyAt(g, s);
      if (Math.hypot(head[0] - p[0], head[1] - p[1]) > maxKm + lenKm) continue;
      const lo = Math.max(0, fwd ? s - lenKm : s), hi = Math.min(g.len, fwd ? s : s + lenKm);
      const sL = nearestS(g, p, Math.max(0, lo - maxKm), Math.min(g.len, hi + maxKm));
      const sb = Math.max(lo, Math.min(hi, sL));
      const q = xyAt(g, sb);
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d > maxKm) continue;
      const jq = xyAt(g, sL);
      // 聞き手との距離の変化率（ドップラー用、-1〜1）
      const dir = fwd ? 1 : -1;
      const q2 = xyAt(g, sb + dir * 0.002);
      const radial = sb === sL ? 0 : (Math.hypot(q2[0] - p[0], q2[1] - p[1]) - d) / 0.002;
      out.push({
        id: t.id, kind: t.kind, cars: t.cars, d, q, jq, jd: Math.hypot(jq[0] - p[0], jq[1] - p[1]),
        headPastM: (fwd ? s - sL : sL - s) * 1000, radial, kmh: t.cur.kmh, tr: t.cur.tr,
      });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }
  // 地点 p（xy）から rKm 以内に列車の車体があるか（踏切用）
  function trainNear(p, rKm) {
    for (const t of trains) {
      const g = lineGeom.get(t.lid);
      if (!g || !t.cur || t.kind === 'bus' || t.kind === 'ferry') continue;
      const lenKm = t.cars * 0.02;
      const { s, fwd } = t.cur;
      const lo = Math.max(0, fwd ? s - lenKm : s), hi = Math.min(g.len, fwd ? s : s + lenKm);
      for (const ss of [lo, (lo + hi) / 2, hi]) {
        const q = xyAt(g, ss);
        if (Math.abs(q[0] - p[0]) < rKm && Math.abs(q[1] - p[1]) < rKm && Math.hypot(q[0] - p[0], q[1] - p[1]) < rKm) return true;
      }
    }
    return false;
  }

  function start() {
    if (!rafId && enabled && (!paused || follow)) {
      lastT = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  function setPaused(next) {
    paused = !!next;
    if (paused && !follow) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    } else if (enabled) {
      start();
    }
  }

  function setEnabled(next) {
    enabled = !!next;
    if (map.getLayer('vehicles')) map.setLayoutProperty('vehicles', 'visibility', enabled ? 'visible' : 'none');
    if (enabled) start();
    else {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      vehicles = [];
      trains = [];
      const src = map.getSource('vehicles');
      if (src) setSourceEmpty(src);
    }
  }

  return {
    init(graphGetter, transitGetter = () => null, busyGetter = () => false) {
      getGraph = graphGetter;
      getTransit = transitGetter;
      isBusy = busyGetter;
      ensureLayers();
      start();
    },
    reset() {
      vehicles = [];
      trains = [];
      lineGeom = new Map();
      geomCache = new Map();
      lastGraphVer = -1;
      sourceIsEmpty = false;
      const src = map.getSource('vehicles');
      if (src) setSourceEmpty(src);
    },
    setPaused,
    setEnabled,
    isEnabled: () => enabled,
    followAt,
    stopFollow,
    isFollowing: () => !!follow,
    setOnFollow(fn) { onFollow = fn || (() => {}); },
    audibleTrains,
    trainNear,
    getTimeScale: () => timeScale,
    isMovingNow: () => enabled && !paused && performance.now() - lastTickAt < 1500,
  };
}
