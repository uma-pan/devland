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
  const cellToIdx = new Map();
  for (const cell of mesh.cells.values()) {
    if (!cell.zone) { cell.svc = null; cell.svcCov = 0; continue; }
    cellToIdx.set(cell, cellList.length);
    cellList.push(cell);
  }
  const C = cellList.length;
  const bestF0 = new Array(C), bestF1 = new Array(C), bestF2 = new Array(C), bestF3 = new Array(C);
  const bestW0 = new Float32Array(C), bestW1 = new Float32Array(C), bestW2 = new Float32Array(C), bestW3 = new Float32Array(C);
  const bestT0 = new Float32Array(C), bestT1 = new Float32Array(C), bestT2 = new Float32Array(C), bestT3 = new Float32Array(C);
  bestT0.fill(Infinity); bestT1.fill(Infinity); bestT2.fill(Infinity); bestT3.fill(Infinity);
  const bestFArrs = [bestF0, bestF1, bestF2, bestF3];
  const bestWArrs = [bestW0, bestW1, bestW2, bestW3];
  const bestTArrs = [bestT0, bestT1, bestT2, bestT3];

  // 候補の絞り込み（施設数 × セル数の総当たりを避ける）
  // (a) 道路網経由：道路ノードごとに上位 K 件の施設を保持
  // (b) 生活道路経由：各施設の生活道路到達半径内の 4km チャンクのみを走査（施設中心で O(施設×到達圏セル)）
  const K = 3;
  const N = network?.indexed?.N || 0;
  const nodeCandArr = new Array(4);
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
  }

  // 1a. 道路網経由の到達評価（各セルの最寄り道路ノードにある上位 K 件のみチェック・O(C)）
  if (N && graph && idx) {
    for (let ci = 0; ci < C; ci++) {
      const cell = cellList[ci];
      const rnId = cell.access?.nearestRoadNode;
      if (!rnId) continue;
      const rn = graph.getNode(rnId);
      if (!rn) continue;
      const rnIdx = idx.get(rn.id);
      if (rnIdx === undefined) continue;
      const cx = cell.xy[0], cy = cell.xy[1];
      const rnAccess = localMin(Math.hypot(rn.xy[0] - cx, rn.xy[1] - cy)) * (1 + (cell.congestion || 0));
      for (let ti = 0; ti < 4; ti++) {
        const list = nodeCandArr[ti][rnIdx];
        if (!list.length) continue;
        let bestF = bestFArrs[ti][ci], bestW = bestWArrs[ti][ci], bestT = bestTArrs[ti][ci];
        for (let k = 0; k < list.length; k++) {
          const e = list[k];
          const t = e.t + rnAccess;
          const w = reachWeight(t, e.f.sv.reachMin);
          if (better(w, t, bestW, bestT)) { bestW = w; bestF = e.f; bestT = t; }
        }
        bestFArrs[ti][ci] = bestF;
        bestWArrs[ti][ci] = bestW;
        bestTArrs[ti][ci] = bestT;
      }
    }
  }

  // 1b. 生活道路経由の到達評価（各施設の到達半径内の 4km チャンクのみを走査）
  const chunks = mesh._chunks;
  const CHUNK_KM = 4; // 16 cells * 0.25km
  const chunkIntKey = (cx, cy) => (cx + 1048576) * 2097152 + (cy + 1048576);
  const evalLocalCell = (f, ti, cell) => {
    const ci = cellToIdx.get(cell);
    if (ci === undefined) return;
    const dx = f.x - cell.xy[0], dy = f.y - cell.xy[1];
    const t = localMin(Math.hypot(dx, dy)) * (1 + (cell.congestion || 0));
    const w = reachWeight(t, f.sv.reachMin);
    if (w <= 0) return;
    if (better(w, t, bestWArrs[ti][ci], bestTArrs[ti][ci])) {
      bestFArrs[ti][ci] = f;
      bestWArrs[ti][ci] = w;
      bestTArrs[ti][ci] = t;
    }
  };
  for (let ti = 0; ti < 4; ti++) {
    const list = facilities[SERVICE_IDS[ti]];
    for (let fi = 0; fi < list.length; fi++) {
      const f = list[fi];
      const rKm = (f.sv.reachMin * REACH_SOFT / 60) * LOCAL_KMH / DETOUR + 0.3;
      const r2 = rKm * rKm;
      if (chunks) {
        const cx0 = Math.floor((f.x - rKm) / CHUNK_KM);
        const cx1 = Math.floor((f.x + rKm) / CHUNK_KM);
        const cy0 = Math.floor((f.y - rKm) / CHUNK_KM);
        const cy1 = Math.floor((f.y + rKm) / CHUNK_KM);
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cy = cy0; cy <= cy1; cy++) {
            const set = chunks.get(chunkIntKey(cx, cy));
            if (!set) continue;
            for (const cell of set) {
              const dx = f.x - cell.xy[0], dy = f.y - cell.xy[1];
              if (dx * dx + dy * dy <= r2) evalLocalCell(f, ti, cell);
            }
          }
        }
      } else {
        for (let ci = 0; ci < C; ci++) {
          const cell = cellList[ci];
          const dx = f.x - cell.xy[0], dy = f.y - cell.xy[1];
          if (dx * dx + dy * dy <= r2) evalLocalCell(f, ti, cell);
        }
      }
    }
  }

  // 1c. 選ばれた最寄り施設へセル需要を集約
  for (let ci = 0; ci < C; ci++) {
    const f0 = bestF0[ci], f1 = bestF1[ci], f2 = bestF2[ci], f3 = bestF3[ci];
    if (!f0 && !f1 && !f2 && !f3) continue;
    const cell = cellList[ci];
    const p = cell.pop || 0;
    const j = cell.jobs;
    const dem = p + 0.2 * ((j?.commercial || 0) + (j?.office || 0) + (j?.industry || 0));
    if (f0 || f1) {
      const mix = cell.ageMix || cellAgeMix(cell);
      if (f0) f0.demand += dem + p * (healthDemandMult(mix) - 1);
      if (f1) f1.demand += dem + p * (educationDemandMult(mix) - 1);
    }
    if (f2) f2.demand += dem;
    if (f3) f3.demand += dem;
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
