// 需要マップ（trainsworld 風）：街をゾーンにまとめ、ゾーン間の移動需要（希望線）と
// 鉄道でどれだけカバーできているかを求める。ネットワークに依存しない「潜在的な需要」
import { INFRA_NODES } from '../config/constants.js';
import { toLL } from '../geo.js';
import { totalJobs } from '../model/grid.js';

const isStation = (n) => n && (n.kind === 'station' || n.kind === 'shinkansen_station');

// 系統が走っている線路でつながった駅のまとまり（Union-Find）
function servedComponents(graph) {
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
    return x;
  };
  const union = (a, b) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const e of graph.edges.values()) {
    if (e.serviceTph > 0 || (e.serviceTph === undefined && e.mode === 'rail')) union(e.from, e.to);
  }
  return (id) => (parent.has(id) ? find(id) : null);
}

export function computeDemandMap(world, { zoneKm = 2.0, cellKm = 0.75, maxZones = 300, maxPairs = 30, minPairKm = 2.5 } = {}) {
  const { graph, mesh } = world;
  // 1. 250m セルを zoneKm 四方のゾーンへ集約
  const zmap = new Map();
  for (const c of mesh.cells.values()) {
    const p = c.pop || 0;
    const j = c.jobs ? totalJobs(c) : 0;
    if (p + j < 1) continue;
    const kx = Math.floor(c.xy[0] / cellKm), ky = Math.floor(c.xy[1] / cellKm);
    const key = `${kx},${ky}`;
    let z = zmap.get(key);
    if (!z) { z = { key, pop: 0, jobs: 0, sx: 0, sy: 0, w: 0 }; zmap.set(key, z); }
    z.pop += p;
    z.jobs += j;
    const w = p + j;
    z.sx += c.xy[0] * w;
    z.sy += c.xy[1] * w;
    z.w += w;
  }
  // 1.5 グリッドの境目で街が分断されないよう、大きい順に半径 zoneKm 以内へ貪欲にまとめる
  const raw = [...zmap.values()].map((z) => ({ ...z, xy: [z.sx / z.w, z.sy / z.w] }));
  raw.sort((a, b) => b.w - a.w);
  const clusters = [];
  for (const z of raw) {
    let best = null;
    for (const c of clusters) {
      const d = Math.hypot(c.xy[0] - z.xy[0], c.xy[1] - z.xy[1]);
      if (d <= zoneKm && (!best || d < best.d)) best = { c, d };
    }
    if (best) {
      const c = best.c;
      c.pop += z.pop; c.jobs += z.jobs; c.sx += z.sx; c.sy += z.sy; c.w += z.w;
      c.xy = [c.sx / c.w, c.sy / c.w];
    } else {
      clusters.push({ key: z.key, pop: z.pop, jobs: z.jobs, sx: z.sx, sy: z.sy, w: z.w, xy: z.xy });
    }
  }
  let zones = clusters.filter((z) => z.pop + z.jobs >= 40);
  zones.sort((a, b) => (b.pop + b.jobs) - (a.pop + a.jobs));
  zones = zones.slice(0, maxZones);

  // 2. ゾーンの最寄り運行駅（勢圏内）
  const comp = servedComponents(graph);
  const stations = [...graph.nodes.values()].filter((n) => isStation(n) && (n.serviceTph === undefined || n.serviceTph > 0));
  for (const z of zones) {
    z.xy = [z.sx / z.w, z.sy / z.w];
    z.ll = toLL(z.xy);
    let best = null;
    for (const n of stations) {
      const r = (INFRA_NODES[n.kind]?.catchmentKm || 1.5) + zoneKm * 0.35;
      const d = Math.hypot(n.xy[0] - z.xy[0], n.xy[1] - z.xy[1]);
      if (d <= r && (!best || d < best.d)) best = { n, d };
    }
    z.station = best ? best.n : null;
    z.comp = best ? comp(best.n.id) : null;
  }

  // 3. 重力モデルで発生トリップを着地へ配分（同一ゾーン内移動も分母に含める）
  const flows = new Map();
  for (let i = 0; i < zones.length; i++) {
    const O = zones[i];
    if (O.pop < 1) continue;
    const origin = O.pop * 1.4;
    let wSum = O.jobs * Math.exp(-0.12 * 0.7) + 1e-9;
    const ws = new Float64Array(zones.length);
    for (let j = 0; j < zones.length; j++) {
      if (i === j || zones[j].jobs < 1) continue;
      const d = Math.hypot(O.xy[0] - zones[j].xy[0], O.xy[1] - zones[j].xy[1]);
      if (d > 60) continue;
      ws[j] = zones[j].jobs * Math.exp(-0.12 * d);
      wSum += ws[j];
    }
    for (let j = 0; j < zones.length; j++) {
      if (!ws[j]) continue;
      const t = origin * (ws[j] / wSum);
      const a = Math.min(i, j), b = Math.max(i, j);
      const k = a * 100000 + b;
      flows.set(k, (flows.get(k) || 0) + t);
    }
  }

  // 4. 主要な希望線を抽出し、鉄道でのカバー状況を判定
  let pairs = [];
  for (const [k, flow] of flows) {
    const a = zones[Math.floor(k / 100000)], b = zones[k % 100000];
    const km = Math.hypot(a.xy[0] - b.xy[0], a.xy[1] - b.xy[1]);
    if (km < minPairKm) continue;
    let status = 'none';
    if (a.station && b.station && a.station !== b.station && a.comp && a.comp === b.comp) status = 'served';
    else if (a.station || b.station) status = 'partial';
    pairs.push({ a, b, flow, km, status });
  }
  pairs.sort((x, y) => y.flow - x.flow);
  pairs = pairs.slice(0, maxPairs);

  let total = 0, served = 0;
  for (const p of pairs) { total += p.flow; if (p.status === 'served') served += p.flow; }
  let popAll = 0, popCovered = 0;
  for (const z of zones) { popAll += z.pop + z.jobs; if (z.station) popCovered += z.pop + z.jobs; }
  return {
    zones,
    pairs,
    coverage: popAll > 0 ? popCovered / popAll : 0,
    servedShare: total > 0 ? served / total : 0,
  };
}
