// 公共サービスのカバレッジ（CS2 風）：医療・教育・消防・警察の施設は定員（カバーできる人口）と
// 到達圏（道路網上の所要時間）を持つ。渋滞すると所要時間が延びて到達圏が縮み、
// 定員を超える人口を抱えるとカバー率が下がる。DOM 非依存
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { UNCONNECTED_MULT } from './buildings.js';
import { moduleSvcCapMult } from './modules.js';
import { cellAgeMix, healthDemandMult, educationDemandMult } from './demographics.js';

export const SERVICE_TYPES = {
  health:    { name: '医療', icon: '🏥', weight: 0.3 },
  education: { name: '教育', icon: '🏫', weight: 0.3 },
  fire:      { name: '消防', icon: '🚒', weight: 0.2 },
  police:    { name: '警察', icon: '🚓', weight: 0.2 },
};
export const SERVICE_IDS = Object.keys(SERVICE_TYPES);
// 施設がなくても県・隣町のサービスでまかなえる最低限のカバー率
export const BASE_COVERAGE = 0.25;
// 到達圏を超えても 1.5 倍の時間までは徐々にカバーが薄くなる
export const REACH_SOFT = 1.5;
const LOCAL_KMH = 22;    // 生活道路の走行速度
const DETOUR = 1.3;      // 生活道路の迂回率
const ROAD_SNAP_KM = 2;  // 施設から幹線道路までの最大距離
const BK = 2;            // 施設バケットの格子（km）
const bkey = (x, y) => (x + 65536) * 131072 + (y + 65536);

export const serviceOf = (kind) => SPECIAL_BUILDINGS[kind]?.service || null;
const localMin = (km) => (km * DETOUR / LOCAL_KMH) * 60;

export function reachWeight(t, reach) {
  if (!(t <= reach * REACH_SOFT)) return 0;
  if (t <= reach) return 1;
  return 1 - (t - reach) / (reach * (REACH_SOFT - 1));
}

// 住民と従業者（昼間に事故・火災に遭う人）をサービス需要とみなす
const cellDemand = (cell) => (cell.pop || 0) + 0.2 * ((cell.jobs?.commercial || 0) + (cell.jobs?.office || 0) + (cell.jobs?.industry || 0));

// network：computeNetworkState の戻り値（treeFrom を使う）。なければ直線距離の生活道路で近似
export function computeServiceCoverage(world, network = null) {
  const { mesh, graph, buildings } = world;
  const idx = network?.indexed?.nodeToIdx || null;
  const facilities = { health: [], education: [], fire: [], police: [] };
  for (const b of buildings ? buildings.all() : []) {
    const sv = serviceOf(b.kind);
    if (!sv) continue;
    const cap = sv.capacity * moduleSvcCapMult(b) * (b.connected === false ? UNCONNECTED_MULT : 1);
    let tree = null, accessMin = 0;
    if ((network?.sparseTreeFrom || network?.treeFrom) && graph) {
      const hit = graph.findNearestNode(b.ll, ROAD_SNAP_KM, (n) => n.mode === 'road');
      if (hit) {
        tree = network.sparseTreeFrom
          ? network.sparseTreeFrom('road', hit.node.id, sv.reachMin * REACH_SOFT + 5)
          : network.treeFrom('road', hit.node.id, sv.reachMin * REACH_SOFT + 5);
        accessMin = localMin(Math.hypot(hit.node.xy[0] - b.xy[0], hit.node.xy[1] - b.xy[1]));
      }
    }
    b.svcDemand = 0;
    b.svcLoad = 0;
    facilities[sv.type].push({ b, sv, cap, tree, accessMin, demand: 0, x: b.xy[0], y: b.xy[1], rMax: (sv.reachMin * REACH_SOFT / 60) * 60 }); // rMax km：時速 60km での上限距離
  }

  const totalFac = facilities.health.length + facilities.education.length + facilities.fire.length + facilities.police.length;
  if (totalFac === 0) {
    let popAll = 0;
    for (const cell of mesh.cells.values()) {
      cell.svc = cell.zone ? { health: 0, education: 0, fire: 0, police: 0 } : null;
      cell.svcCov = 0;
      if (cell.zone) popAll += cell.pop || 0;
    }
    const summary = { overall: 0 };
    for (const type of SERVICE_IDS) summary[type] = { facilities: 0, capacity: 0, pop: popAll, coveredPop: 0, overloaded: 0, share: 0 };
    return summary;
  }

  const cells = [];
  for (const cell of mesh.cells.values()) {
    if (!cell.zone) { cell.svc = null; cell.svcCov = 0; continue; }
    const dem = cellDemand(cell);
    // 市民の属性（D4）：高齢者が多いと医療、子どもが多いと教育の需要が増える
    const mix = cellAgeMix(cell);
    const p = cell.pop || 0;
    const demBy = { health: dem + p * (healthDemandMult(mix) - 1), education: dem + p * (educationDemandMult(mix) - 1), fire: dem, police: dem };
    cells.push({ cell, dem, demBy, best: { health: null, education: null, fire: null, police: null }, w: { health: 0, education: 0, fire: 0, police: 0 } });
  }

  // 候補の絞り込み（施設数 × セル数の総当たりを避ける）
  // (a) 道路網経由：道路ノードごとに、種類別に重みの大きい施設を上位 K 件だけ覚える
  // (b) 生活道路経由：施設を格子バケットに入れ、生活道路で到達圏に入りうる近所だけを調べる
  const K = 3;
  const N = network?.indexed?.N || 0;
  const nodeCand = {};
  const buckets = {};
  const localRings = {};
  const better = (w, t, bw, bt) => w > bw + 1e-9 || (w > 0 && Math.abs(w - bw) < 1e-9 && t < bt);
  const pushCand = (L, f, t, w) => {
    if (L.length < K) L.push({ f, t, w });
    else {
      let wi = 0;
      for (let j = 1; j < K; j++) if (better(L[wi].w, L[wi].t, L[j].w, L[j].t)) wi = j;
      if (better(w, t, L[wi].w, L[wi].t)) L[wi] = { f, t, w };
    }
  };
  for (const type of SERVICE_IDS) {
    const cand = N ? Array.from({ length: N }, () => []) : [];
    for (const f of facilities[type]) {
      if (!f.tree) continue;
      if (f.tree.order) {
        const { order, orderLen, dists } = f.tree;
        for (let k = 0; k < orderLen; k++) {
          const t = f.accessMin + dists[k];
          const w = reachWeight(t, f.sv.reachMin);
          if (w <= 0) continue;
          pushCand(cand[order[k]], f, t, w);
        }
      } else {
        for (let i = 0; i < N; i++) {
          const tn = f.tree[i];
          if (!(tn < Infinity)) continue;
          const t = f.accessMin + tn;
          const w = reachWeight(t, f.sv.reachMin);
          if (w <= 0) continue;
          pushCand(cand[i], f, t, w);
        }
      }
    }
    nodeCand[type] = cand;
    const m = new Map();
    let rMax = 0;
    for (const f of facilities[type]) {
      const k = bkey(Math.floor(f.x / BK), Math.floor(f.y / BK));
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(f);
      rMax = Math.max(rMax, f.sv.reachMin * REACH_SOFT);
    }
    buckets[type] = m;
    localRings[type] = Math.ceil((rMax / 60) * LOCAL_KMH / DETOUR / BK) + 1;
  }
  const LOCAL_LB_PER_RING = localMin(BK);

  // 1. 各セルの最寄り（重みが最大、同点なら早く着く）施設を種類ごとに選び、施設に需要を積む
  for (const c of cells) {
    const cell = c.cell;
    const cx = cell.xy[0], cy = cell.xy[1];
    const bx = Math.floor(cx / BK), by = Math.floor(cy / BK);
    const cong = cell.congestion || 0;
    const rnId = cell.access?.nearestRoadNode;
    const rn = rnId && graph ? graph.getNode(rnId) : null;
    const rnIdx = rn && idx ? idx.get(rn.id) : undefined;
    const rnAccess = rn ? localMin(Math.hypot(rn.xy[0] - cx, rn.xy[1] - cy)) * (1 + cong) : Infinity;
    for (const type of SERVICE_IDS) {
      const m = buckets[type];
      if (!m.size) continue;
      let bestF = null, bestW = 0, bestT = Infinity;
      if (rnIdx !== undefined && nodeCand[type].length) {
        for (const e of nodeCand[type][rnIdx]) {
          const t = e.t + rnAccess;
          const w = reachWeight(t, e.f.sv.reachMin);
          if (better(w, t, bestW, bestT)) { bestW = w; bestF = e.f; bestT = t; }
        }
      }
      for (let ring = 0; ring <= localRings[type]; ring++) {
        if (ring > 1 && bestW >= 1 && (ring - 1) * LOCAL_LB_PER_RING * (1 + cong) >= bestT) break;
        for (let dx = -ring; dx <= ring; dx++) {
          const edge = Math.abs(dx) === ring;
          for (let dy = -ring; dy <= ring; dy += edge ? 1 : 2 * ring) {
            const list = m.get(bkey(bx + dx, by + dy));
            if (!list) { if (ring === 0) break; continue; }
            for (const f of list) {
              const t = localMin(Math.hypot(f.x - cx, f.y - cy)) * (1 + cong);
              const w = reachWeight(t, f.sv.reachMin);
              if (better(w, t, bestW, bestT)) { bestW = w; bestF = f; bestT = t; }
            }
            if (ring === 0) break;
          }
        }
      }
      if (bestF) {
        c.best[type] = bestF;
        c.w[type] = bestW;
        bestF.demand += c.demBy[type];
      }
    }
  }

  // 2. 定員に対する負荷でカバー率を割り引く
  for (const type of SERVICE_IDS) {
    for (const f of facilities[type]) {
      f.ratio = f.demand > f.cap ? f.cap / f.demand : 1;
      f.b.svcDemand = Math.round(f.demand);
      f.b.svcLoad = f.cap > 0 ? f.demand / f.cap : 0;
    }
  }
  const summary = {};
  for (const type of SERVICE_IDS) summary[type] = { facilities: facilities[type].length, capacity: Math.round(facilities[type].reduce((a, f) => a + f.cap, 0)), pop: 0, coveredPop: 0, overloaded: facilities[type].filter((f) => f.ratio < 1).length };
  let popAll = 0, covPop = 0;
  for (const c of cells) {
    const svc = {};
    let total = 0;
    for (const type of SERVICE_IDS) {
      const f = c.best[type];
      const v = f ? c.w[type] * f.ratio : 0;
      svc[type] = Math.round(v * 100) / 100;
      total += SERVICE_TYPES[type].weight * v;
      const p = c.cell.pop || 0;
      summary[type].pop += p;
      summary[type].coveredPop += p * v;
    }
    c.cell.svc = svc;
    c.cell.svcCov = total;
    popAll += c.cell.pop || 0;
    covPop += (c.cell.pop || 0) * total;
  }
  for (const type of SERVICE_IDS) {
    const s = summary[type];
    s.share = s.pop > 0 ? s.coveredPop / s.pop : 0;
    s.coveredPop = Math.round(s.coveredPop);
  }
  summary.overall = popAll > 0 ? covPop / popAll : 0;
  return summary;
}

// 成長と満足度に効く実効カバー率（施設がなくても最低限 BASE_COVERAGE）
export const effectiveCoverage = (cell) => Math.max(BASE_COVERAGE, Number.isFinite(cell?.svcCov) ? cell.svcCov : BASE_COVERAGE);
// 住宅・商業・オフィスの開発度の上限（サービス不足だと高密度化できない）
export const serviceDevCap = (cell) => 0.45 + 0.55 * effectiveCoverage(cell);
