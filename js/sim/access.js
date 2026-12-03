// 2階層アクセシビリティ計算：
//   上位層: 250mセル → Node勢圏/1km TAZ 集約 → 拠点Node単位のHansen型重力ポテンシャル (O(M^2))
//   下位層: 拠点Nodeのポテンシャルをフィーダー距離減衰で250mセルへ還元 (O(N))
import { INFRA_NODES, TAZ_STRIDE } from '../config/constants.js';
import { totalJobs } from '../model/grid.js';

const MAX_FEEDER_KM = 4.0;
const NODE_INDEX_CELL_KM = 2.0;

// 拠点ノードを 2km 空間グリッドへ登録し、各 250m セルから O(1) で近傍ノードを引けるようにする
function buildNodeSpatialIndex(nodes) {
  const buckets = new Map();
  for (const n of nodes) {
    const bx = Math.floor(n.xy[0] / NODE_INDEX_CELL_KM);
    const by = Math.floor(n.xy[1] / NODE_INDEX_CELL_KM);
    const k = `${bx},${by}`;
    let arr = buckets.get(k);
    if (!arr) { arr = []; buckets.set(k, arr); }
    arr.push(n);
  }
  return {
    near(xy, radiusKm) {
      const r = Math.ceil(radiusKm / NODE_INDEX_CELL_KM);
      const bx = Math.floor(xy[0] / NODE_INDEX_CELL_KM);
      const by = Math.floor(xy[1] / NODE_INDEX_CELL_KM);
      const out = [];
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          const arr = buckets.get(`${bx + dx},${by + dy}`);
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const n = arr[i];
            const d = Math.hypot(n.xy[0] - xy[0], n.xy[1] - xy[1]);
            if (d <= radiusKm) out.push({ node: n, distKm: d });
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

export function computeAccessibility(world, network) {
  const { mesh, graph } = world;
  const accessNodes = network.accessNodes;
  const nodeIndex = buildNodeSpatialIndex(accessNodes);

  // 1. 1km TAZ 集約（下流の集積度・OD推計にも流用）
  const tazMap = mesh.aggregateToMacro(TAZ_STRIDE);

  // 2. 250m セル → 最寄り拠点ノードへの勢圏集計（O(N)）
  /** @type {Map<string, { pop: number, jobs: number, commercial: number, office: number, industry: number, cellCount: number }>} */
  const nodeStats = new Map();
  for (const n of accessNodes) {
    nodeStats.set(n.id, { pop: 0, jobs: 0, commercial: 0, office: 0, industry: 0, cellCount: 0 });
  }

  // 各セルの近傍アクセスノード一覧を一時保持（Step 4 の還元で再利用し空間探索を1回に抑える）
  const cellNearNodes = new Map();

  for (const cell of mesh.cells.values()) {
    const near = nodeIndex.near(cell.xy, MAX_FEEDER_KM);
    if (!near.length) continue;
    cellNearNodes.set(cell.key, near);

    // 勢圏内（ノードの catchmentKm 以内）の最近ノードへ人口・従業者を帰属集計
    let primaryNode = null;
    let primaryDist = Infinity;
    for (let i = 0; i < near.length; i++) {
      const { node, distKm } = near[i];
      const catchKm = Math.max(0.8, INFRA_NODES[node.kind]?.catchmentKm || 0.8);
      if (distKm <= catchKm && distKm < primaryDist) {
        primaryDist = distKm;
        primaryNode = node;
      }
    }
    if (primaryNode) {
      const st = nodeStats.get(primaryNode.id);
      if (st) {
        st.pop += cell.pop || 0;
        st.jobs += totalJobs(cell);
        st.commercial += cell.jobs.commercial || 0;
        st.office += cell.jobs.office || 0;
        st.industry += cell.jobs.industry || 0;
        st.cellCount++;
      }
    }
  }

  // 3. 上位層：拠点 Node 単位で Hansen 型重力ポテンシャルを算出（O(M^2)）
  const LAMBDA_JOB = 0.045;
  const LAMBDA_MARKET = 0.040;
  const LAMBDA_FREIGHT = 0.028;

  /** @type {Map<string, { jobRaw: number, marketRaw: number, freightRaw: number }>} */
  const nodePotentials = new Map();

  for (let i = 0; i < accessNodes.length; i++) {
    const u = accessNodes[i];
    let jobRaw = 0;
    let marketRaw = 0;
    let freightRaw = 0;

    for (let j = 0; j < accessNodes.length; j++) {
      const v = accessNodes[j];
      const tMulti = network.travelTime('multimodal', u.id, v.id);
      if (Number.isFinite(tMulti)) {
        const st = nodeStats.get(v.id);
        const ext = externalHubWeights(v);
        const vJobs = (st ? st.jobs : 0) + ext.jobs;
        const vPop = (st ? st.pop : 0) + ext.pop;
        if (vJobs > 0) jobRaw += vJobs * Math.exp(-LAMBDA_JOB * tMulti);
        if (vPop > 0) marketRaw += vPop * Math.exp(-LAMBDA_MARKET * tMulti);
      }

      const extFreight = externalHubWeights(v).freight;
      if (extFreight > 0) {
        const tRoad = network.travelTime('road', u.id, v.id);
        const tBest = Math.min(tRoad, tMulti);
        if (Number.isFinite(tBest)) {
          freightRaw += extFreight * Math.exp(-LAMBDA_FREIGHT * tBest);
        }
      }
    }

    nodePotentials.set(u.id, { jobRaw, marketRaw, freightRaw });
  }

  // 4. 下位層：Node ポテンシャルをフィーダー距離減衰で 250m セルへ還元（O(N)）
  const SCALE_JOB = 25000;
  const SCALE_MARKET = 30000;
  const SCALE_FREIGHT = 15000;

  for (const cell of mesh.cells.values()) {
    const near = cellNearNodes.get(cell.key);
    if (!near || !near.length) {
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
    let nearestRail = null;
    let nearestRailD = Infinity;
    let nearestRoad = null;
    let nearestRoadD = Infinity;
    let nearestAny = null;
    let nearestAnyD = Infinity;

    for (let i = 0; i < near.length; i++) {
      const { node, distKm } = near[i];
      const pot = nodePotentials.get(node.id);
      if (!pot) continue;

      const fTime = feederTimeMin(distKm, node.kind);
      // 幹線・駅などノード勢圏を越える距離には緩やかな追加減衰
      const catchKm = Math.max(0.8, INFRA_NODES[node.kind]?.catchmentKm || 0.8);
      const extraPenalty = distKm > catchKm ? Math.exp(-(distKm - catchKm) * 0.7) : 1;

      const jVal = pot.jobRaw * Math.exp(-LAMBDA_JOB * fTime) * extraPenalty;
      const mVal = pot.marketRaw * Math.exp(-LAMBDA_MARKET * fTime) * extraPenalty;
      const fVal = pot.freightRaw * Math.exp(-LAMBDA_FREIGHT * fTime) * extraPenalty;

      if (jVal > bestJobRaw) bestJobRaw = jVal;
      if (mVal > bestMarketRaw) bestMarketRaw = mVal;
      if (fVal > bestFreightRaw) bestFreightRaw = fVal;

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

    cell.access.job = 1 - Math.exp(-bestJobRaw / SCALE_JOB);
    cell.access.market = 1 - Math.exp(-bestMarketRaw / SCALE_MARKET);
    cell.access.freight = 1 - Math.exp(-bestFreightRaw / SCALE_FREIGHT);
    cell.access.nearestRailNode = nearestRail;
    cell.access.nearestRoadNode = nearestRoad;
    cell.access.nearestNodeId = nearestAny;
  }

  return {
    tazMap,
    nodeStats,
    nodePotentials,
    graphNodeCount: graph.nodes.size,
  };
}
