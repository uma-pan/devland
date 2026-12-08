// 2階層アクセシビリティ計算：
//   上位層: 250mセル → Node勢圏/1km TAZ 集約 → 拠点Node単位のHansen型重力ポテンシャル (O(M^2))
//   下位層: 拠点Nodeのポテンシャルをフィーダー距離減衰で250mセルへ還元 (O(N))
import { cellParkingSpaces } from '../model/parking.js';
import { INFRA_NODES, TAZ_STRIDE } from '../config/constants.js';
import { totalJobs } from '../model/grid.js';

const MAX_FEEDER_KM = 4.0;
const NODE_INDEX_CELL_KM = 2.0;
const INV_NODE_CELL_KM = 1 / NODE_INDEX_CELL_KM;
const nKey = (bx, by) => (bx + 1048576) * 2097152 + (by + 1048576);

// 拠点ノードを 2km 空間グリッドへ登録し、各 250m セルから O(1) で近傍ノードを引けるようにする
function buildNodeSpatialIndex(nodes) {
  const buckets = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const k = nKey(Math.floor(n.xy[0] * INV_NODE_CELL_KM), Math.floor(n.xy[1] * INV_NODE_CELL_KM));
    let arr = buckets.get(k);
    if (!arr) { arr = []; buckets.set(k, arr); }
    arr.push({ node: n, ai: i });
  }
  return {
    near(xy, radiusKm) {
      const r = Math.ceil(radiusKm * INV_NODE_CELL_KM);
      const r2 = radiusKm * radiusKm;
      const x = xy[0], y = xy[1];
      const bx = Math.floor(x * INV_NODE_CELL_KM);
      const by = Math.floor(y * INV_NODE_CELL_KM);
      const out = [];
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          const arr = buckets.get(nKey(bx + dx, by + dy));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const item = arr[i];
            const n = item.node;
            const ddx = n.xy[0] - x, ddy = n.xy[1] - y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 <= r2) out.push({ node: n, ai: item.ai, distKm: Math.sqrt(d2) });
          }
        }
      }
      return out;
    },
  };
}

// セル〜アクセスノード間のフィーダー所要時間（分）
function feederTimeMin(distKm, nodeKind) {
  // 駅は徒歩圏（800m以内）で特に高効率、それ以遠はバス・フィーダー道路（18km/h相当）
  if (nodeKind === 'station' || nodeKind === 'shinkansen_station') {
    if (distKm <= 0.8) return (distKm / 4.8) * 60;
    return 10 + ((distKm - 0.8) / 18) * 60;
  }
  // 幹線・IC・港・空港は一般道路フィーダー（22km/h相当）
  return (distKm / 22) * 60;
}

// 域外接続ゲートウェイ（港湾・空港・新幹線駅）のベース集客・物流重み
// 白紙スタート（人口0）でも初期ゲートウェイ周辺に成長の種を生む役割を持つ
function externalHubWeights(node) {
  if (node.kind === 'port') return { pop: 6000, jobs: 4500, freight: 12000 };
  if (node.kind === 'airport') return { pop: 15000, jobs: 18000, freight: 10000 };
  if (node.kind === 'shinkansen_station') return { pop: 8000, jobs: 12000, freight: 2000 };
  if (node.kind === 'ic') return { pop: 0, jobs: 0, freight: 4000 };
  return { pop: 0, jobs: 0, freight: 0 };
}

const LAMBDA_JOB = 0.045;
const LAMBDA_MARKET = 0.040;
const LAMBDA_FREIGHT = 0.028;

// グラフトポロジー（graph._version）が変わらない間、各セルの近傍拠点ノードとフィーダー減衰係数を直接セルへキャッシュ
const feederCacheByGraph = new WeakMap();
let nextFeederTag = 1;

export function createAccessibilityStepper(world, network) {
  const { mesh, graph } = world;
  const accessNodes = network.accessNodes;
  const M = accessNodes.length;
  const gVer = graph._version ?? -1;
  const firstId = M > 0 ? accessNodes[0].id : null;
  const lastId = M > 0 ? accessNodes[M - 1].id : null;

  let gCache = feederCacheByGraph.get(graph);
  if (!gCache || gCache.version !== gVer || gCache.nodeCount !== M || gCache.firstId !== firstId || gCache.lastId !== lastId) {
    gCache = {
      tag: nextFeederTag++,
      version: gVer,
      nodeCount: M,
      firstId,
      lastId,
      nodeIndex: buildNodeSpatialIndex(accessNodes),
    };
    feederCacheByGraph.set(graph, gCache);
  }
  const { nodeIndex, tag } = gCache;

  let phase = 0; // 0: TAZ, 1: cell->nodeStats, 2: node potentials, 3: node->cell
  let tazMap = null;
  let nodeStatsArr = null;
  let nodeStats = null;
  let cellIter1 = null;
  let N = 0;
  let nodeIdxs = null;
  let jobsByNode = null;
  let popByNode = null;
  let freightByNode = null;
  let jobPotArr = null;
  let marketPotArr = null;
  let freightPotArr = null;
  let nodePotentials = null;
  let matMulti = null;
  let matRoad = null;
  let fSeenStamp = null;
  let fBestTime = null;
  let fTouched = null;
  let fStamp = 0;
  let potCursor = 0;
  let cellIter2 = null;
  let result = null;

  const INV_SCALE_JOB = -1 / 25000;
  const INV_SCALE_MARKET = -1 / 30000;
  const INV_SCALE_FREIGHT = -1 / 15000;

  function stepChunk(budgetMs = Infinity) {
    if (result) return { done: true, result };
    const t0 = budgetMs < Infinity && typeof performance !== 'undefined' ? performance.now() : 0;

    if (phase === 0) {
      // 1. 1km TAZ 集約（シミュレーション専用軽量パス：toLL・文字列生成ゼロ）
      tazMap = mesh.aggregateToMacro(TAZ_STRIDE, null, { simOnly: true });
      nodeStatsArr = new Array(M);
      nodeStats = new Map();
      for (let i = 0; i < M; i++) {
        const st = { pop: 0, jobs: 0, commercial: 0, office: 0, industry: 0, agriculture: 0, parking: 0, cellCount: 0 };
        nodeStatsArr[i] = st;
        nodeStats.set(accessNodes[i].id, st);
      }
      cellIter1 = mesh.cells.values();
      phase = 1;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }

    if (phase === 1) {
      // 2. 250m セル → 最寄り拠点ノードへの勢圏集計（O(N)、Map 検索ゼロ）
      let processed = 0;
      while (true) {
        const nxt = cellIter1.next();
        if (nxt.done) break;
        const cell = nxt.value;
        let entry;
        if (cell._fTag === tag) {
          entry = cell._feeder;
        } else {
          const near = nodeIndex.near(cell.xy, MAX_FEEDER_KM);
          if (!near.length) {
            entry = null;
          } else {
            let primaryAi = -1;
            let primaryDist = Infinity;
            let nearestRail = null;
            let nearestRailAi = -1;
            let nearestRailObj = null;
            let nearestRailD = Infinity;
            let nearestRoad = null;
            let nearestRoadAi = -1;
            let nearestRoadObj = null;
            let nearestRoadD = Infinity;
            let nearestAny = null;
            let nearestAnyAi = -1;
            let nearestAnyObj = null;
            let nearestAnyD = Infinity;
            const len = near.length;
            const linkAi = new Int32Array(len);
            const linkJ = new Float32Array(len);
            const linkM = new Float32Array(len);
            const linkF = new Float32Array(len);

            for (let i = 0; i < len; i++) {
              const { node, ai, distKm } = near[i];
              const catchKm = Math.max(0.8, INFRA_NODES[node.kind]?.catchmentKm || 0.8);
              if (distKm <= catchKm && distKm < primaryDist) {
                primaryDist = distKm;
                primaryAi = ai;
              }
              const fTime = feederTimeMin(distKm, node.kind);
              const extraPenalty = distKm > catchKm ? Math.exp(-(distKm - catchKm) * 0.7) : 1;
              linkAi[i] = ai;
              linkJ[i] = Math.exp(-LAMBDA_JOB * fTime) * extraPenalty;
              linkM[i] = Math.exp(-LAMBDA_MARKET * fTime) * extraPenalty;
              linkF[i] = Math.exp(-LAMBDA_FREIGHT * fTime) * extraPenalty;
              if (distKm < nearestAnyD) { nearestAnyD = distKm; nearestAny = node.id; nearestAnyAi = ai; nearestAnyObj = node; }
              if ((node.kind === 'station' || node.kind === 'shinkansen_station') && distKm < nearestRailD) {
                nearestRailD = distKm;
                nearestRail = node.id;
                nearestRailAi = ai;
                nearestRailObj = node;
              }
              if ((node.kind === 'junction' || node.kind === 'ic') && distKm < nearestRoadD) {
                nearestRoadD = distKm;
                nearestRoad = node.id;
                nearestRoadAi = ai;
                nearestRoadObj = node;
              }
            }
            const congAi = nearestRailAi >= 0 ? nearestRailAi : (nearestRoadAi >= 0 ? nearestRoadAi : nearestAnyAi);
            const parkNode = nearestRoadObj || nearestAnyObj;
            entry = {
              primaryAi,
              congAi,
              parkNode,
              nearestRail,
              nearestRailObj,
              nearestRoad,
              nearestAny,
              len,
              linkAi,
              linkJ,
              linkM,
              linkF,
            };
          }
          cell._fTag = tag;
          cell._feeder = entry;
        }

        if (entry && entry.primaryAi >= 0) {
          const st = nodeStatsArr[entry.primaryAi];
          const j = cell.jobs;
          const jc = j.commercial || 0;
          const jo = j.office || 0;
          const ji = j.industry || 0;
          const ja = j.agriculture || 0;
          st.pop += cell.pop || 0;
          st.jobs += jc + jo + ji + ja;
          st.commercial += jc;
          st.office += jo;
          st.industry += ji;
          st.agriculture += ja;
          st.parking += cellParkingSpaces(cell);
          st.cellCount++;
        }
        processed++;
        if (budgetMs < Infinity && (processed & 2047) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }

      // Phase 2 準備
      const indexed = network.indexed;
      N = indexed.N;
      const { nodeToIdx, byMode } = indexed;
      nodeIdxs = new Int32Array(M);
      jobsByNode = new Float64Array(N);
      popByNode = new Float64Array(N);
      freightByNode = new Float64Array(N);
      for (let j = 0; j < M; j++) {
        const v = accessNodes[j];
        const vIdx = nodeToIdx.get(v.id) ?? -1;
        nodeIdxs[j] = vIdx;
        if (vIdx < 0) continue;
        const st = nodeStatsArr[j];
        const ext = externalHubWeights(v);
        jobsByNode[vIdx] = st.jobs + ext.jobs;
        popByNode[vIdx] = st.pop + ext.pop;
        freightByNode[vIdx] = ext.freight;
      }
      jobPotArr = new Float64Array(M);
      marketPotArr = new Float64Array(M);
      freightPotArr = new Float64Array(M);
      nodePotentials = new Map();
      matMulti = byMode.multimodal;
      matRoad = byMode.road;
      fSeenStamp = new Int32Array(N);
      fBestTime = new Float32Array(N);
      fTouched = new Int32Array(N);
      fStamp = 0;
      potCursor = 0;
      phase = 2;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }

    if (phase === 2) {
      // 3. 上位層：拠点 Node 単位で Hansen 型重力ポテンシャルを算出
      let processed = 0;
      while (potCursor < M) {
        const i = potCursor++;
        const uIdx = nodeIdxs[i];
        const treeMulti = matMulti.get(uIdx);
        const treeRoad = matRoad.get(uIdx);
        let jobRaw = 0;
        let marketRaw = 0;
        let freightRaw = 0;

        fStamp++;
        let fTouchedLen = 0;
        if (treeMulti) {
          const { order, orderLen, dists } = treeMulti;
          for (let k = 0; k < orderLen; k++) {
            const vIdx = order[k];
            const t = dists[k];
            const vj = jobsByNode[vIdx];
            const vp = popByNode[vIdx];
            if (vj > 0) jobRaw += vj * Math.exp(-LAMBDA_JOB * t);
            if (vp > 0) marketRaw += vp * Math.exp(-LAMBDA_MARKET * t);
            if (freightByNode[vIdx] > 0) {
              fSeenStamp[vIdx] = fStamp;
              fBestTime[vIdx] = t;
              fTouched[fTouchedLen++] = vIdx;
            }
          }
        }

        if (treeRoad) {
          const { order, orderLen, dists } = treeRoad;
          for (let k = 0; k < orderLen; k++) {
            const vIdx = order[k];
            if (freightByNode[vIdx] <= 0) continue;
            const t = dists[k];
            if (fSeenStamp[vIdx] !== fStamp) {
              fSeenStamp[vIdx] = fStamp;
              fBestTime[vIdx] = t;
              fTouched[fTouchedLen++] = vIdx;
            } else if (t < fBestTime[vIdx]) {
              fBestTime[vIdx] = t;
            }
          }
        }

        for (let k = 0; k < fTouchedLen; k++) {
          const vIdx = fTouched[k];
          freightRaw += freightByNode[vIdx] * Math.exp(-LAMBDA_FREIGHT * fBestTime[vIdx]);
        }

        jobPotArr[i] = jobRaw;
        marketPotArr[i] = marketRaw;
        freightPotArr[i] = freightRaw;
        nodePotentials.set(accessNodes[i].id, { jobRaw, marketRaw, freightRaw });
        processed++;
        if (budgetMs < Infinity && (processed & 63) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }
      cellIter2 = mesh.cells.values();
      phase = 3;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }

    if (phase === 3) {
      // 4. 下位層：Node ポテンシャルを事前計算済みフィーダー係数で 250m セルへ還元
      let processed = 0;
      while (true) {
        const nxt = cellIter2.next();
        if (nxt.done) break;
        const cell = nxt.value;
        const entry = cell._feeder;
        const acc = cell.access;
        if (!entry) {
          acc.job = 0;
          acc.market = 0;
          acc.freight = 0;
          acc.nearestRailNode = null;
          acc.nearestRoadNode = null;
          acc.nearestNodeId = null;
          continue;
        }

        let bestJobRaw = 0;
        let bestMarketRaw = 0;
        let bestFreightRaw = 0;
        const len = entry.len;
        const linkAi = entry.linkAi;
        const linkJ = entry.linkJ;
        const linkM = entry.linkM;
        const linkF = entry.linkF;

        for (let i = 0; i < len; i++) {
          const ai = linkAi[i];
          const jVal = jobPotArr[ai] * linkJ[i];
          const mVal = marketPotArr[ai] * linkM[i];
          const fVal = freightPotArr[ai] * linkF[i];
          if (jVal > bestJobRaw) bestJobRaw = jVal;
          if (mVal > bestMarketRaw) bestMarketRaw = mVal;
          if (fVal > bestFreightRaw) bestFreightRaw = fVal;
        }

        acc.job = 1 - Math.exp(bestJobRaw * INV_SCALE_JOB);
        acc.market = 1 - Math.exp(bestMarketRaw * INV_SCALE_MARKET);
        acc.freight = 1 - Math.exp(bestFreightRaw * INV_SCALE_FREIGHT);
        acc.nearestRailNode = entry.nearestRail;
        acc.nearestRoadNode = entry.nearestRoad;
        acc.nearestNodeId = entry.nearestAny;
        processed++;
        if (budgetMs < Infinity && (processed & 2047) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }

      result = {
        tazMap,
        nodeStats,
        nodePotentials,
        feederTag: tag,
        graphNodeCount: graph.nodes.size,
      };
      return { done: true, result };
    }

    return { done: true, result };
  }

  return { stepChunk };
}

export function computeAccessibility(world, network) {
  return createAccessibilityStepper(world, network).stepChunk(Infinity).result;
}
