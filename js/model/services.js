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
      if (cell.zone) {
        const s = cell.svc;
        if (s) { s.health = 0; s.education = 0; s.fire = 0; s.police = 0; }
        else cell.svc = { health: 0, education: 0, fire: 0, police: 0 };
        popAll += cell.pop || 0;
      } else {
        cell.svc = null;
      }
      cell.svcCov = 0;
    }
    const summary = { overall: 0 };
    for (const type of SERVICE_IDS) summary[type] = { facilities: 0, capacity: 0, pop: popAll, coveredPop: 0, overloaded: 0, share: 0 };
    return summary;
  }

  const cellList = [];
  for (const cell of mesh.cells.values()) {
    if (!cell.zone) { cell.svc = null; cell.svcCov = 0; continue; }
    cellList.push(cell);
  }
  const C = cellList.length;
  const bestF0 = new Array(C), bestF1 = new Array(C), bestF2 = new Array(C), bestF3 = new Array(C);
  const bestW0 = new Float32Array(C), bestW1 = new Float32Array(C), bestW2 = new Float32Array(C), bestW3 = new Float32Array(C);
  const bestFArrs = [bestF0, bestF1, bestF2, bestF3];
  const bestWArrs = [bestW0, bestW1, bestW2, bestW3];

  // 候補の絞り込み（施設数 × セル数の総当たりを避ける）
  const K = 3;
  const N = network?.indexed?.N || 0;
  const nodeCandArr = new Array(4);
  const bucketArr = new Array(4);
  const localRingArr = new Int32Array(4);
  const better = (w, t, bw, bt) => w > bw + 1e-9 || (w > 0 && Math.abs(w - bw) < 1e-9 && t < bt);
  const pushCand = (L, f, t, w) => {
    if (L.length < K) L.push({ f, t, w });
    else {
      let wi = 0;
      for (let j = 1; j < K; j++) if (better(L[wi].w, L[wi].t, L[j].w, L[j].t)) wi = j;
      if (better(w, t, L[wi].w, L[wi].t)) L[wi] = { f, t, w };
    }
  };
  for (let ti = 0; ti < 4; ti++) {
    const type = SERVICE_IDS[ti];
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
    nodeCandArr[ti] = cand;
    const m = new Map();
    let rMax = 0;
    for (const f of facilities[type]) {
      const k = bkey(Math.floor(f.x / BK), Math.floor(f.y / BK));
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(f);
      rMax = Math.max(rMax, f.sv.reachMin * REACH_SOFT);
    }
    bucketArr[ti] = m;
    localRingArr[ti] = Math.ceil((rMax / 60) * LOCAL_KMH / DETOUR / BK) + 1;
  }
  const LOCAL_LB_PER_RING = localMin(BK);

  // 1. 各セルの最寄り（重みが最大、同点なら早く着く）施設を種類ごとに選び、施設に需要を積む
  for (let ci = 0; ci < C; ci++) {
    const cell = cellList[ci];
    const cx = cell.xy[0], cy = cell.xy[1];
    const bx = Math.floor(cx / BK), by = Math.floor(cy / BK);
    const cong = cell.congestion || 0;
    const rnId = cell.access?.nearestRoadNode;
    const rn = rnId && graph ? graph.getNode(rnId) : null;
    const rnIdx = rn && idx ? idx.get(rn.id) : undefined;
    const rnAccess = rn ? localMin(Math.hypot(rn.xy[0] - cx, rn.xy[1] - cy)) * (1 + cong) : Infinity;

    const p = cell.pop || 0;
    const j = cell.jobs;
    const dem = p + 0.2 * ((j?.commercial || 0) + (j?.office || 0) + (j?.industry || 0));
    const mix = cell.ageMix || cellAgeMix(cell);

    for (let ti = 0; ti < 4; ti++) {
      const m = bucketArr[ti];
      if (!m.size) continue;
      let bestF = null, bestW = 0, bestT = Infinity;
      const candList = nodeCandArr[ti];
      if (rnIdx !== undefined && candList.length) {
        const list = candList[rnIdx];
        for (let k = 0; k < list.length; k++) {
          const e = list[k];
          const t = e.t + rnAccess;
          const w = reachWeight(t, e.f.sv.reachMin);
          if (better(w, t, bestW, bestT)) { bestW = w; bestF = e.f; bestT = t; }
        }
      }
      const maxRing = localRingArr[ti];
      for (let ring = 0; ring <= maxRing; ring++) {
        if (ring > 1 && bestW >= 1 && (ring - 1) * LOCAL_LB_PER_RING * (1 + cong) >= bestT) break;
        for (let dx = -ring; dx <= ring; dx++) {
          const edge = Math.abs(dx) === ring;
          for (let dy = -ring; dy <= ring; dy += edge ? 1 : 2 * ring) {
            const list = m.get(bkey(bx + dx, by + dy));
            if (!list) { if (ring === 0) break; continue; }
            for (let k = 0; k < list.length; k++) {
              const f = list[k];
              const t = localMin(Math.hypot(f.x - cx, f.y - cy)) * (1 + cong);
              const w = reachWeight(t, f.sv.reachMin);
              if (better(w, t, bestW, bestT)) { bestW = w; bestF = f; bestT = t; }
            }
            if (ring === 0) break;
          }
        }
      }
      if (bestF) {
        bestFArrs[ti][ci] = bestF;
        bestWArrs[ti][ci] = bestW;
        const dType = ti === 0 ? dem + p * (healthDemandMult(mix) - 1)
          : ti === 1 ? dem + p * (educationDemandMult(mix) - 1) : dem;
        bestF.demand += dType;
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
  const sH = summary.health, sE = summary.education, sF = summary.fire, sP = summary.police;
  for (let ci = 0; ci < C; ci++) {
    const cell = cellList[ci];
    const p = cell.pop || 0;
    const v0 = bestF0[ci] ? bestW0[ci] * bestF0[ci].ratio : 0;
    const v1 = bestF1[ci] ? bestW1[ci] * bestF1[ci].ratio : 0;
    const v2 = bestF2[ci] ? bestW2[ci] * bestF2[ci].ratio : 0;
    const v3 = bestF3[ci] ? bestW3[ci] * bestF3[ci].ratio : 0;
    const svc = cell.svc || (cell.svc = { health: 0, education: 0, fire: 0, police: 0 });
    svc.health = Math.round(v0 * 100) / 100;
    svc.education = Math.round(v1 * 100) / 100;
    svc.fire = Math.round(v2 * 100) / 100;
    svc.police = Math.round(v3 * 100) / 100;
    const total = 0.3 * v0 + 0.3 * v1 + 0.2 * v2 + 0.2 * v3;
    cell.svcCov = total;
    sH.pop += p; sH.coveredPop += p * v0;
    sE.pop += p; sE.coveredPop += p * v1;
    sF.pop += p; sF.coveredPop += p * v2;
    sP.pop += p; sP.coveredPop += p * v3;
    popAll += p;
    covPop += p * total;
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
