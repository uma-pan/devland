// ゲームの状態と、毎月の計算（鉄道網・人の流れ・町の成長・収支）
import { TOWNS } from './data/towns.js';
import { distKm } from './geo.js';
import { era, START_YEAR } from './rules.js';
import { SITES, INITIAL_PORTS, GOODS } from './data/goods.js';
import { computeFreight, updateProduction, goodTrend } from './freight.js';

const K_TRIPS = 0.02;      // 人の流れの強さ（年間）
const FARE_PER_KM = 0.010; // 明治初期の運賃（円/人km）
const ACCESS_A1 = 3e5; // 鉄道による便利さの伸びの目安
const ACCESS_DECAY_MIN = 80;

export function newState() {
  return {
    version: 1,
    monthIndex: 0, // 1872年1月からの月数
    money: 2_500_000,
    towns: TOWNS.map((t) => ({ ...t, pop: t.p0, growth: 0, railShare: 0, walkShare: 0, roadShare: 0, access: 0 })),
    segments: [],
    stations: [],
    sites: SITES.map((x) => ({ ...x, prod: x.base * goodTrend(x.good, START_YEAR), shipped: 0, shipRate: 0, flows: [] })),
    ports: INITIAL_PORTS.map((p) => ({ ...p, status: 'active', paid: true, tons: 0 })),
    nextId: 1,
    last: { revenue: 0, freight: 0, upkeep: 0, trips: 0, rail: 0, walk: 0, road: 0 },
    netVersion: 0,
  };
}

export function yearOf(state) { return START_YEAR + Math.floor(state.monthIndex / 12); }
export function monthOf(state) { return (state.monthIndex % 12) + 1; }
export function fracYear(state) { return START_YEAR + state.monthIndex / 12; }

// ---- 鉄道網 ----
export function buildNetwork(state) {
  const segs = state.segments.filter((s) => s.status === 'active');
  const offset = new Map();
  let n = 0;
  for (const s of segs) { offset.set(s.id, n); n += s.path.length; }
  const adj = Array.from({ length: n }, () => []);
  const coords = new Array(n);
  for (const s of segs) {
    const o = offset.get(s.id);
    const v = s.speed * 0.8; // 平均速度
    for (let i = 0; i < s.path.length; i++) {
      coords[o + i] = s.path[i];
      if (i > 0) {
        const km = distKm(s.path[i - 1], s.path[i]);
        const min = km / v * 60;
        adj[o + i - 1].push([o + i, min, km]);
        adj[o + i].push([o + i - 1, min, km]);
      }
    }
  }
  // 別の線路どうしで近い点をつなぐ（乗り換え・分岐）
  const cell = 0.06;
  const grid = new Map();
  const key = (p) => `${Math.floor(p[0] * 91 / cell)},${Math.floor(p[1] * 111 / cell)}`;
  const segOf = new Int32Array(n);
  for (const s of segs) { const o = offset.get(s.id); for (let i = 0; i < s.path.length; i++) segOf[o + i] = s.id; }
  for (let i = 0; i < n; i++) {
    const k = key(coords[i]);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  for (let i = 0; i < n; i++) {
    const [cx, cy] = key(coords[i]).split(',').map(Number);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(`${cx + dx},${cy + dy}`);
      if (!list) continue;
      for (const j of list) {
        if (j <= i || segOf[j] === segOf[i]) continue;
        if (distKm(coords[i], coords[j]) < 0.05) {
          adj[i].push([j, 0.5, 0]);
          adj[j].push([i, 0.5, 0]);
        }
      }
    }
  }
  const stations = state.stations.filter((st) => offset.has(st.seg));
  const node = stations.map((st) => offset.get(st.seg) + Math.min(st.idx, state.segments.find((s) => s.id === st.seg).path.length - 1));
  // 駅から駅への所要時間（分）と距離（km）
  const time = [], km = [], prevs = [];
  for (let a = 0; a < stations.length; a++) {
    const [dt, dk, prev] = dijkstra(adj, node[a], n);
    time.push(node.map((b) => dt[b]));
    km.push(node.map((b) => dk[b]));
    prevs.push(prev);
  }
  // 駅 a から駅 b へ行くときに通る線路（区間の id の一覧）。一度求めたら覚えておく
  const memo = new Map();
  const pathSegs = (a, b) => {
    const k = a * 100000 + b;
    if (memo.has(k)) return memo.get(k);
    const out = [];
    const prev = prevs[a];
    let u = node[b], last = -1, guard = 0;
    const seen = new Set();
    while (u !== -1 && u !== node[a] && guard++ < 200000) {
      const p = prev[u];
      // 同じ区間の中を進む辺だけ数える（乗り換えの辺は数えない）
      if (p !== -1 && segOf[p] === segOf[u] && !seen.has(segOf[u])) { seen.add(segOf[u]); out.push(segOf[u]); }
      u = p;
    }
    memo.set(k, out);
    return out;
  };
  return { stations, time, km, pathSegs };
}

function dijkstra(adj, src, n) {
  const dt = new Float64Array(n).fill(Infinity);
  const dk = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  dt[src] = 0; dk[src] = 0;
  const heap = [[0, src]];
  while (heap.length) {
    const [d, u] = pop(heap);
    if (d > dt[u]) continue;
    for (const [v, w, k] of adj[u]) {
      const nd = d + w;
      if (nd < dt[v]) { dt[v] = nd; dk[v] = dk[u] + k; prev[v] = u; push(heap, [nd, v]); }
    }
  }
  return [dt, dk, prev];
}
function push(h, x) { h.push(x); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function pop(h) {
  const top = h[0]; const last = h.pop();
  if (h.length) {
    h[0] = last; let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1; let m = i;
      if (l < h.length && h[l][0] < h[m][0]) m = l;
      if (r < h.length && h[r][0] < h[m][0]) m = r;
      if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m;
    }
  }
  return top;
}

// ---- 人の流れ ----
export function computeFlows(state, net) {
  const year = fracYear(state);
  const towns = state.towns;
  const vRoad = era.roadSpeed(year);
  const wait = era.waitMin(year);
  const catchKm = era.catchKm(year);
  const fare = FARE_PER_KM * era.priceIndex(year);

  // 町ごとの近くの駅
  const near = towns.map((t) => {
    const list = [];
    net.stations.forEach((st, a) => {
      const d = distKm([t.lon, t.lat], [st.lon, st.lat]);
      if (d <= t.s * 2.5 + 6) list.push({ a, d });
    });
    return list;
  });
  const cov = (t, list, r) => {
    let miss = 1;
    for (const { d } of list) {
      const c = (1 - Math.exp(-r * r / (2 * t.s * t.s))) * Math.exp(-d * d / (2 * (t.s * t.s + r * r)));
      miss *= 1 - Math.min(1, c);
    }
    return 1 - miss;
  };
  const accMin = (t, d) => Math.sqrt(d * d + 0.5 * t.s * t.s) / 4.5 * 60 + 3;

  const N = towns.length;
  const trips = new Float64Array(N), rail = new Float64Array(N), walk = new Float64Array(N), road = new Float64Array(N), A = new Float64Array(N);
  const boardings = new Float64Array(net.stations.length);
  const segLen = new Map(state.segments.map((s) => [s.id, s.lengthKm || 0]));
  const segPass = new Map(); // 区間ごとの年間の乗客数
  const segRev = new Map();
  let revenue = 0;

  for (let i = 0; i < N; i++) {
    const ti = towns[i];
        for (let j = i + 1; j < N; j++) {
      const tj = towns[j];
      const d = distKm([ti.lon, ti.lat], [tj.lon, tj.lat]);
      const T = K_TRIPS * ti.pop * tj.pop / Math.pow(Math.max(d, 1.5), 1.8);
      const tWalk = d / 4.5 * 60;
      const tRoad = Math.min(d < 6 ? tWalk : Infinity, d / vRoad * 60 + 8);
      let railTrips = 0, tRailBest = Infinity, elig = 0;
      if (near[i].length && near[j].length) {
        let best = Infinity, bestKm = 0, ba = -1, bb = -1;
        for (const p of near[i]) for (const q of near[j]) {
          const tt = net.time[p.a][q.a];
          if (!isFinite(tt) || p.a === q.a) continue;
          const tot = accMin(ti, p.d) + wait + tt + accMin(tj, q.d);
          if (tot < best) { best = tot; bestKm = net.km[p.a][q.a]; ba = p.a; bb = q.a; }
        }
        if (isFinite(best)) {
          const r = Math.min(6, catchKm + 0.12 * d);
          elig = cov(ti, near[i], r) * cov(tj, near[j], r);
          const beta = 4 / tRoad;
          const P = 1 / (1 + Math.exp(Math.max(-30, Math.min(30, beta * (best - tRoad)))));
          railTrips = T * elig * P;
          tRailBest = best;
          revenue += railTrips * bestKm * fare;
          boardings[ba] += railTrips / 2; boardings[bb] += railTrips / 2;
          for (const sid of net.pathSegs(ba, bb)) {
            segPass.set(sid, (segPass.get(sid) || 0) + railTrips);
            segRev.set(sid, (segRev.get(sid) || 0) + railTrips * segLen.get(sid) * fare);
          }
        }
      }
      const other = T - railTrips;
      for (const k of [i, j]) {
        trips[k] += T; rail[k] += railTrips;
        if (d < 4) walk[k] += other; else road[k] += other;
      }
      // 鉄道で行きやすくなった分（道路だけの場合との差）
      const tBest = Math.min(tRoad, tRailBest);
      const gain = elig * (Math.exp(-tBest / ACCESS_DECAY_MIN) - Math.exp(-tRoad / ACCESS_DECAY_MIN));
      A[i] += tj.pop * gain; A[j] += ti.pop * gain;
    }
  }
  let sT = 0, sR = 0, sW = 0, sRd = 0;
  for (let i = 0; i < N; i++) {
    const t = towns[i];
    t.railShare = trips[i] ? rail[i] / trips[i] : 0;
    t.walkShare = trips[i] ? walk[i] / trips[i] : 0;
    t.roadShare = trips[i] ? road[i] / trips[i] : 0;
    t.access = 1 - Math.exp(-A[i] / ACCESS_A1);
    sT += trips[i]; sR += rail[i]; sW += walk[i]; sRd += road[i];
  }
  net.stations.forEach((st, a) => { st.boardings = boardings[a]; });
  for (const sg of state.segments) {
    sg.pass = segPass.get(sg.id) || 0;
    sg.passRev = segRev.get(sg.id) || 0;
  }
  return { revenue, trips: sT / 2, rail: sR / 2, walk: sW / 2, road: sRd / 2 };
}

// ---- 毎月の進行 ----
export function stepMonth(state, getNet) {
  const year = fracYear(state);
  const events = [];
  // 工事の完了
  for (const s of state.segments) {
    if (s.status === 'building' && state.monthIndex >= s.buildEnd) {
      s.status = 'active';
      state.netVersion++;
      events.push(`${s.label}が開業しました`);
    }
  }
  for (const p of state.ports) {
    if (p.status === 'building' && state.monthIndex >= p.buildEnd) {
      p.status = 'active';
      events.push(`${p.name}が開港しました`);
    }
  }
  const net = getNet();
  const f = computeFlows(state, net);
  const fr = computeFreight(state, net, year);
  state.flows = fr.flows;
  updateProduction(state, year);
  const pi = era.priceIndex(year);
  let upkeep = 0;
  for (const s of state.segments) if (s.status === 'active') upkeep += s.upkeepBase * pi;
  upkeep += net.stations.length * 800 * pi;
  upkeep += state.ports.filter((p) => p.status === 'active' && !p.initial).length * 6000 * pi;
  state.money += (f.revenue + fr.revenue - upkeep) / 12;
  state.last = { revenue: f.revenue + fr.revenue, freight: fr.revenue, upkeep, trips: f.trips, rail: f.rail, walk: f.walk, road: f.road };

  // 町の成長
  const base = era.baseCapFrac(year);
  for (const t of state.towns) {
    // 産業（近くの産地から出荷された物の値打ち）があると伸びしろが増える
    const cap = t.pmax * (base + (1 - base) * t.access) * (1 + 0.6 * (1 - Math.exp(-(t.industry || 0))));
    const r = Math.max(-0.02, Math.min(0.06, 0.004 + 0.06 * (1 - t.pop / cap)));
    t.growth = r;
    t.pop *= Math.pow(1 + r, 1 / 12);
  }
  state.monthIndex++;
  return events;
}
