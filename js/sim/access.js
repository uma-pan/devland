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
    arr.push(n);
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
            const n = arr[i];
            const ddx = n.xy[0] - x, ddy = n.xy[1] - y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 <= r2) out.push({ node: n, distKm: Math.sqrt(d2) });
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

// グラフトポロジー（graph._version）が変わらない間、各セルの近傍拠点ノードとフィーダー減衰係数をキャッシュ
const feederCacheByGraph = new WeakMap();

export function computeAccessibility(world, network) {
  const { mesh, graph } = world;
  const accessNodes = network.accessNodes;
  const gVer = graph._version ?? -1;

  let gCache = feederCacheByGraph.get(graph);
  if (!gCache || gCache.version !== gVer || gCache.nodeCount !== accessNodes.length) {
    gCache = {
      version: gVer,
      nodeCount: accessNodes.length,
      nodeIndex: buildNodeSpatialIndex(accessNodes),
      byCell: new Map(), // cell -> { primaryId, nearestRail, nearestRoad, nearestAny, links: [{ id, jCoef, mCoef, fCoef }] }
    };
    feederCacheByGraph.set(graph, gCache);
  }
  const { nodeIndex, byCell } = gCache;

  // 1. 1km TAZ 集約（下流の集積度・OD推計にも流用）
  const tazMap = mesh.aggregateToMacro(TAZ_STRIDE);

  // 2. 250m セル → 最寄り拠点ノードへの勢圏集計（O(N)）
  /** @type {Map<string, { pop: number, jobs: number, commercial: number, office: number, industry: number, cellCount: number }>} */
  const nodeStats = new Map();
  for (let i = 0; i < accessNodes.length; i++) {
    nodeStats.set(accessNodes[i].id, { pop: 0, jobs: 0, commercial: 0, office: 0, industry: 0, agriculture: 0, parking: 0, cellCount: 0 });
  }

  for (const cell of mesh.cells.values()) {
    let entry = byCell.get(cell);
    if (entry === undefined) {
      const near = nodeIndex.near(cell.xy, MAX_FEEDER_KM);
      if (!near.length) {
        entry = null;
      } else {
        let primaryId = null;
        let primaryDist = Infinity;
        let nearestRail = null;
        let nearestRailD = Infinity;
        let nearestRoad = null;
        let nearestRoadD = Infinity;
        let nearestAny = null;
        let nearestAnyD = Infinity;
        const links = new Array(near.length);

        for (let i = 0; i < near.length; i++) {
          const { node, distKm } = near[i];
          const catchKm = Math.max(0.8, INFRA_NODES[node.kind]?.catchmentKm || 0.8);
          if (distKm <= catchKm && distKm < primaryDist) {
            primaryDist = distKm;
            primaryId = node.id;
          }
          const fTime = feederTimeMin(distKm, node.kind);
          const extraPenalty = distKm > catchKm ? Math.exp(-(distKm - catchKm) * 0.7) : 1;
          links[i] = {
            id: node.id,
            jCoef: Math.exp(-LAMBDA_JOB * fTime) * extraPenalty,
            mCoef: Math.exp(-LAMBDA_MARKET * fTime) * extraPenalty,
            fCoef: Math.exp(-LAMBDA_FREIGHT * fTime) * extraPenalty,
          };
          if (distKm < nearestAnyD) { nearestAnyD = distKm; nearestAny = node.id; }
          if ((node.kind === 'station' || node.kind === 'shinkansen_station') && distKm < nearestRailD) {
            nearestRailD = distKm;
            nearestRail = node.id;
          }
          if ((node.kind === 'junction' || node.kind === 'ic') && distKm < nearestRoadD) {
            nearestRoadD = distKm;
            nearestRoad = node.id;
          }
        }
        entry = { primaryId, nearestRail, nearestRoad, nearestAny, links };
      }
      byCell.set(cell, entry);
    }

    if (entry && entry.primaryId) {
      const st = nodeStats.get(entry.primaryId);
      if (st) {
        st.pop += cell.pop || 0;
        st.jobs += totalJobs(cell);
        st.commercial += cell.jobs.commercial || 0;
        st.office += cell.jobs.office || 0;
        st.industry += cell.jobs.industry || 0;
        st.agriculture += cell.jobs.agriculture || 0;
        st.parking += cellParkingSpaces(cell);
        st.cellCount++;
      }
    }
  }

  // 3. 上位層：拠点 Node 単位で Hansen 型重力ポテンシャルを算出（SparseTree 訪問ノードのみ走査・O(M*k)）
  const M = accessNodes.length;
  const { N, nodeToIdx, byMode } = network.indexed;
  const nodeIds = new Array(M);
  const nodeIdxs = new Int32Array(M);
  const jobsByNode = new Float64Array(N);
  const popByNode = new Float64Array(N);
  const freightByNode = new Float64Array(N);
  for (let j = 0; j < M; j++) {
    const v = accessNodes[j];
    const vIdx = nodeToIdx.get(v.id) ?? -1;
    nodeIds[j] = v.id;
    nodeIdxs[j] = vIdx;
    if (vIdx < 0) continue;
    const st = nodeStats.get(v.id);
    const ext = externalHubWeights(v);
    jobsByNode[vIdx] = (st ? st.jobs : 0) + ext.jobs;
    popByNode[vIdx] = (st ? st.pop : 0) + ext.pop;
    freightByNode[vIdx] = ext.freight;
  }

  /** @type {Map<string, { jobRaw: number, marketRaw: number, freightRaw: number }>} */
  const nodePotentials = new Map();
  const matMulti = byMode.multimodal;
  const matRoad = byMode.road;
  // 貨物ハブ（港・空港・IC・新幹線）のノードごとの最短時間を重複なく取るための軽量スクラッチ
  const fSeenStamp = new Int32Array(N);
  const fBestTime = new Float32Array(N);
  const fTouched = new Int32Array(N);
  let fStamp = 0;

  for (let i = 0; i < M; i++) {
    const uId = nodeIds[i];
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

    nodePotentials.set(uId, { jobRaw, marketRaw, freightRaw });
  }

  // 4. 下位層：Node ポテンシャルを事前計算済みフィーダー係数で 250m セルへ還元（O(N)）
  const INV_SCALE_JOB = -1 / 25000;
  const INV_SCALE_MARKET = -1 / 30000;
  const INV_SCALE_FREIGHT = -1 / 15000;

  for (const cell of mesh.cells.values()) {
    const entry = byCell.get(cell);
    if (!entry) {
      cell.access.job = 0;
      cell.access.market = 0;
      cell.access.freight = 0;
      cell.access.nearestRailNode = null;
      cell.access.nearestRoadNode = null;
      cell.access.nearestNodeId = null;
      continue;
    }

    let bestJobRaw = 0;
    let bestMarketRaw = 0;
    let bestFreightRaw = 0;
    const links = entry.links;

    for (let i = 0; i < links.length; i++) {
      const lk = links[i];
      const pot = nodePotentials.get(lk.id);
      if (!pot) continue;

      const jVal = pot.jobRaw * lk.jCoef;
      const mVal = pot.marketRaw * lk.mCoef;
      const fVal = pot.freightRaw * lk.fCoef;

      if (jVal > bestJobRaw) bestJobRaw = jVal;
      if (mVal > bestMarketRaw) bestMarketRaw = mVal;
      if (fVal > bestFreightRaw) bestFreightRaw = fVal;
    }

    cell.access.job = 1 - Math.exp(bestJobRaw * INV_SCALE_JOB);
    cell.access.market = 1 - Math.exp(bestMarketRaw * INV_SCALE_MARKET);
    cell.access.freight = 1 - Math.exp(bestFreightRaw * INV_SCALE_FREIGHT);
    cell.access.nearestRailNode = entry.nearestRail;
    cell.access.nearestRoadNode = entry.nearestRoad;
    cell.access.nearestNodeId = entry.nearestAny;
  }

  return {
    tazMap,
    nodeStats,
    nodePotentials,
    graphNodeCount: graph.nodes.size,
  };
}
