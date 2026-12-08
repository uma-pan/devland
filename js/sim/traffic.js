// Stage 4: Node/TAZ 単位の OD 推計・多項ロジット輸送分担・交通配分・混雑率と 250m セルへの還元
import { computeAirRoutes } from '../model/airRoutes.js';
import { INFRA_NODES } from '../config/constants.js';
import { MAX_WAIT_MIN } from '../config/transit.js';
import { updateJunctionLoads } from '../model/junctions.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { moduleAccessMult, moduleAttract } from '../model/modules.js';
import { parkingShortPen, parkingFeePen, PARKING_TURNOVER, GARAGE_TURNOVER, GARAGE_REACH_KM } from '../model/parking.js';
import { buildFreightNetwork, railFreightOption, roadAccess, freightVolume, TRUCK_TONS, FREIGHT_YEN_PER_TKM } from '../model/freight.js';
import { normalizeFareSystem, DEFAULT_FARE_SYSTEM, tripFare, stationZones, zonesCrossed, UTIL_PER_YEN, RAIL_DETOUR } from '../model/fares.js';
import { TRANSIT_FARES } from '../config/progression.js';
import { llToGrid } from '../model/grid.js';

// 駅の平均待ち時間（分）：運転間隔の半分。系統未設定（旧来の自由運行）は5分
function stationWaitMin(node) {
  if (!node || node.serviceTph === undefined) return 5;
  if (!(node.serviceTph > 0)) return Infinity;
  return Math.min(MAX_WAIT_MIN, 30 / node.serviceTph);
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 拠点ノード u の最寄り鉄道駅・道路ノード（乗換リンク1ホップ以内）を整数インデックス付きで構築
function buildModeAccessors(graph, accessNodes, nodeToIdx) {
  const transfers = graph.getTransferLinks();
  const nearByNode = new Map();
  for (let i = 0; i < accessNodes.length; i++) nearByNode.set(accessNodes[i].id, []);
  for (let i = 0; i < transfers.length; i++) {
    const tr = transfers[i];
    nearByNode.get(tr.from)?.push({ id: tr.to, timeMin: tr.timeMin, bus: tr.bus });
    nearByNode.get(tr.to)?.push({ id: tr.from, timeMin: tr.timeMin, bus: tr.bus });
  }

  const railGateway = new Map(); // nodeId -> { nodeId, idx, node, extraMin }
  const roadGateway = new Map();
  const served = (x) => x && (x.serviceTph === undefined || x.serviceTph > 0);

  for (let i = 0; i < accessNodes.length; i++) {
    const n = accessNodes[i];
    if (n.mode === 'rail') {
      if (served(n)) {
        const idx = nodeToIdx.get(n.id);
        if (idx !== undefined) railGateway.set(n.id, { nodeId: n.id, idx, node: n, extraMin: 0 });
      }
    } else {
      let best = null;
      const nbs = nearByNode.get(n.id);
      if (nbs) {
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          const target = graph.getNode(nb.id);
          if (target?.mode === 'rail' && served(target) && (!best || nb.timeMin < best.extraMin)) {
            const idx = nodeToIdx.get(nb.id);
            if (idx !== undefined) best = { nodeId: nb.id, idx, node: target, extraMin: nb.timeMin, bus: nb.bus || null };
          }
        }
      }
      if (best) railGateway.set(n.id, best);
    }

    if (n.mode === 'road' || n.kind === 'port' || n.kind === 'airport') {
      const idx = nodeToIdx.get(n.id);
      if (idx !== undefined) roadGateway.set(n.id, { nodeId: n.id, idx, node: n, extraMin: 0 });
    } else {
      let best = null;
      const nbs = nearByNode.get(n.id);
      if (nbs) {
        for (let k = 0; k < nbs.length; k++) {
          const nb = nbs[k];
          const target = graph.getNode(nb.id);
          if (target && (target.mode === 'road' || target.kind === 'port' || target.kind === 'airport') && (!best || nb.timeMin < best.extraMin)) {
            const idx = nodeToIdx.get(nb.id);
            if (idx !== undefined) best = { nodeId: nb.id, idx, node: target, extraMin: nb.timeMin };
          }
        }
      }
      if (best) roadGateway.set(n.id, best);
    }
  }
  return { railGateway, roadGateway };
}

// 最短経路木の訪問逆順 1 パス O(orderLen) で全終点への配分量をエッジへ一括集約する
function flushTreeDemands(demandBySrc, modeMap, targetEdgeArr, ferryRide = null) {
  for (const [srcIdx, demand] of demandBySrc) {
    const tree = modeMap.get(srcIdx);
    if (!tree) continue;
    const { orderLen, prevPos, prevEdge } = tree;
    for (let k = orderLen - 1; k >= 1; k--) {
      const f = demand[k];
      if (f === 0) continue;
      const pPos = prevPos[k];
      if (pPos < 0) continue;
      const pEdge = prevEdge[k];
      if (pEdge >= 0) targetEdgeArr[pEdge] += f;
      else if (pEdge <= -2 && ferryRide) ferryRide.set(-pEdge - 2, (ferryRide.get(-pEdge - 2) || 0) + f);
      demand[pPos] += f;
    }
  }
}

// 航空旅客（乗降計・人/日）：勢力圏の住民1人あたり 0.012回/日（年4.4回・来訪者含む）、オフィス従業者は出張分を上乗せ
const AIR_TRIPS_PER_RESIDENT = 0.012;
const AIR_TRIPS_PER_OFFICE_JOB = 0.006;
const AIR_ACCESS_TAU_MIN = 80; // アクセス時間による減衰（80分で約37%）

// OD の裾切り：発ノードの全トリップの 0.15% 未満しか行かない着地は省く
export const OD_MIN_SHARE = 0.0015;

export function createTrafficStepper(world, network, accessInfo, { policy = null, regionId = 'hokkaido' } = {}) {
  const flags = policy?.flags || {};
  const accessMult = flags.parkride ? 0.4 : 1;
  const roadPenalty = flags.nocar ? 0.6 : 0;
  const railBonus = flags.pass ? 0.3 : 0;
  const { graph, mesh } = world;
  const { accessNodes, indexed } = network;
  const { N, idxToNode, nodeToIdx, idxToEdge, byMode } = indexed;
  const E = idxToEdge.length;
  const { nodeStats } = accessInfo;

  // 今月の割当バッファ（型付き配列で Map 検索・文字列ハッシュを回避）
  const edgePassArr = new Float64Array(E);
  const edgeFreightArr = new Float64Array(E);
  const nodeRideArr = new Float64Array(N);
  const nodeInflow = new Map();
  const nodeOutflow = new Map();

  // ノードごとの事前計算（施設フラグ・駅待ち時間・運賃不効用・混雑不効用）
  const isFacNode = new Uint8Array(N);
  const stWait = new Float64Array(N);
  const stFarePen = new Float64Array(N);
  const stCrowdPen = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const n = idxToNode[i];
    isFacNode[i] = INFRA_NODES[n.kind]?.isFacility ? 1 : 0;
    stWait[i] = stationWaitMin(n);
    stFarePen[i] = Math.log(Math.max(0.3, n.fareMult || 1));
    stCrowdPen[i] = Math.max(0, (n.congestion || 0) - 0.9) * 0.6;
    nodeInflow.set(n.id, 0);
    nodeOutflow.set(n.id, 0);
  }

  const { railGateway, roadGateway } = buildModeAccessors(graph, accessNodes, nodeToIdx);

  // 運賃体系：運賃の差（標準の対キロ制との差）を不効用に、実際の運賃を収入の倍率に使う
  const fareSys = normalizeFareSystem(world.transit?.fareSystem);
  const fareRef = normalizeFareSystem(DEFAULT_FARE_SYSTEM);
  const zoneMap = fareSys.type === 'zone' ? stationZones(graph, fareSys) : null;
  const stZone = new Uint8Array(N).fill(1);
  if (zoneMap) for (const [id, z] of zoneMap) { const k = nodeToIdx.get(id); if (k !== undefined) stZone[k] = z; }
  const stFareMult = new Float64Array(N);
  for (let i = 0; i < N; i++) stFareMult[i] = idxToNode[i].fareMult || 1;
  // 駅の付帯施設（バスターミナル・駐輪場）による駅までの時間の倍率
  const stAccMult = new Float32Array(N);
  for (let i = 0; i < N; i++) stAccMult[i] = moduleAccessMult(idxToNode[i]);
  const NOMINAL_PER_KM = TRANSIT_FARES.rail.farePerKm;
  let fareRevDaily = 0, fareNomDaily = 0, fareTrips = 0;

  // 駐車：地区の駐車料金＋先月の駐車場不足（駐車場探し）の不効用
  const districts = world.districts;
  const parkPenAt = (n) => {
    let pen = parkingShortPen(n.parkRatio || 0);
    if (districts?.size) {
      const [gx, gy] = llToGrid(n.ll[0], n.ll[1]);
      pen += parkingFeePen(districts.policyAt(gx, gy).parking);
    }
    return pen;
  };

  // アクティブな発着ノードのみ抽出（人口・雇用・ハブのいずれも0のノードはOD計算から除外）
  const activeNodes = [];
  const activeById = new Map();
  for (let i = 0; i < accessNodes.length; i++) {
    const n = accessNodes[i];
    const st = nodeStats.get(n.id) || { pop: 0, jobs: 0, commercial: 0, office: 0, industry: 0 };
    // 港・空港・新幹線駅は域外からの来訪、駅ビルは買い物客を集める
    const extAttr = (n.kind === 'airport' ? 4000 : n.kind === 'port' ? 1500 : n.kind === 'shinkansen_station' ? 2500 : 0) + moduleAttract(n);
    const originTrips = st.pop * 1.4; // 日あたり発トリップ（往復換算）
    const destAttr = st.jobs * 1.2 + st.commercial * 0.8 + extAttr;
    if (originTrips > 1 || destAttr > 1 || st.industry > 1) {
      const idx = nodeToIdx.get(n.id) ?? -1;
      const entry = {
        node: n,
        idx,
        x: n.xy[0],
        y: n.xy[1],
        st,
        originTrips,
        destAttr,
        rg: railGateway.get(n.id) || null,
        dg: roadGateway.get(n.id) || null,
        // 地区ポリシーの駐車料金（車で来る人の不効用）
        parkPen: parkPenAt(n),
        carArr: 0,
        parkCap: (st.parking || 0) * PARKING_TURNOVER,
      };
      activeNodes.push(entry);
      activeById.set(n.id, entry);
    }
  }

  const tripsByMode = { rail: 0, shinkansen: 0, road: 0, walk: 0 };
  // 発ノード別の手段トリップ（市区町村別の鉄道分担率に使う）
  const originMode = new Map();
  const addOrigin = (id, k, v) => {
    let m = originMode.get(id);
    if (!m) { m = { rail: 0, road: 0, walk: 0 }; originMode.set(id, m); }
    m[k] += v;
  };
  // 駅ごとのアクセス手段・乗換（駅 OD バブル用）
  const stAccess = new Map(); // stationIdx → { walk, road, hub, transfer }
  const addAccess = (idx, k, v) => {
    let a = stAccess.get(idx);
    if (!a) { a = { walk: 0, road: 0, hub: 0, transfer: 0, bus: 0 }; stAccess.set(idx, a); }
    a[k] += v;
  };
  // 路線バスの利用者（フィーダーとして駅へ来る・駅から帰る）
  const busRide = new Map();
  const addBus = (gw, v) => { if (gw.bus) busRide.set(gw.bus, (busRide.get(gw.bus) || 0) + v); };
  const accessKind = (N0, gw) => (gw.bus ? 'bus' : N0.node.id === gw.nodeId ? 'walk' : (N0.node.kind === 'port' || N0.node.kind === 'airport') ? 'hub' : 'road');
  const pkmByMode = { rail: 0, shinkansen: 0, road: 0, walk: 0 };

  const matMulti = byMode.multimodal;
  const matRail = byMode.rail;
  const matRoad = byMode.road;

  // 始点ごとの終点需要バッファ（訪問ノード数 orderLen 分だけ確保し全国数千駅でも省メモリ）
  const railDemandBySrc = new Map();
  const roadDemandBySrc = new Map();
  const freightDemandBySrc = new Map();
  const getBuf = (map, srcIdx, tree) => {
    let arr = map.get(srcIdx);
    if (!arr) { arr = new Float64Array(tree.orderLen); map.set(srcIdx, arr); }
    return arr;
  };

  // OD 1組のトリップを手段分担（徒歩・鉄道・自動車）して需要バッファへ加算（SparseTree 直接参照）
  function assignModes(O, D, trips) {
    const dx = O.x - D.x;
    const dy = O.y - D.y;
    const straightKm = Math.sqrt(dx * dx + dy * dy);

    let uWalk = -Infinity;
    let uRail = -Infinity;
    let uRoad = -Infinity;

    // 徒歩（2.5km以内）
    if (straightKm <= 2.5) {
      const tWalk = (straightKm / 4.5) * 60 + 4;
      uWalk = -0.14 * tWalk + 0.25;
    }

    // 鉄道（在来線・新幹線）
    const rgO = O.rg;
    const rgD = D.rg;
    let railTree = null;
    let railDestPos = -1;
    let hasRail = false;
    let tripYen = 0;
    if (rgO && rgD && rgO.idx !== rgD.idx) {
      railTree = matRail.get(rgO.idx);
      if (railTree) {
        railDestPos = railTree.posOf(rgD.idx);
        if (railDestPos >= 0) {
          const tRailCore = railTree.dists[railDestPos];
          const tRail = tRailCore + (rgO.extraMin * stAccMult[rgO.idx] + rgD.extraMin * stAccMult[rgD.idx]) * accessMult + stWait[rgO.idx];
          if (Number.isFinite(tRail)) {
            const nTr = railTree.transfers[railDestPos];
            const transferPen = nTr * 0.35;
            const fq = { km: straightKm * RAIL_DETOUR, zones: zonesCrossed(stZone[rgO.idx], stZone[rgD.idx]), transfers: nTr };
            tripYen = tripFare(fareSys, fq);
            const dYen = (tripYen - tripFare(fareRef, fq)) * stFareMult[rgO.idx];
            const farePen = stFarePen[rgO.idx] + clamp(dYen * UTIL_PER_YEN, -1.5, 3);
            const crowdPen = stCrowdPen[rgO.idx] + stCrowdPen[rgD.idx];
            uRail = -0.092 * tRail - transferPen - farePen - crowdPen + 0.45 + railBonus;
            hasRail = true;
          }
        }
      }
    }

    // 自動車（高速道路・主要幹線）
    const dgO = O.dg;
    const dgD = D.dg;
    let roadTree = null;
    let roadDestPos = -1;
    let tRoad = Infinity;
    let hasRoadPath = false;
    if (dgO && dgD && dgO.idx !== dgD.idx) {
      roadTree = matRoad.get(dgO.idx);
      if (roadTree) {
        roadDestPos = roadTree.posOf(dgD.idx);
        if (roadDestPos >= 0) {
          tRoad = roadTree.dists[roadDestPos] + dgO.extraMin + dgD.extraMin + 4;
          hasRoadPath = true;
        }
      }
    }
    // 一般生活道路フォールバック（15km以内）
    const tLocalFallback = straightKm <= 15 ? (straightKm / 24) * 60 + 6 : Infinity;
    const effectiveRoadTime = tRoad < tLocalFallback ? tRoad : tLocalFallback;
    if (Number.isFinite(effectiveRoadTime)) {
      uRoad = -0.105 * effectiveRoadTime + 0.1 - roadPenalty - (D.parkPen || 0);
    }

    // インライン 3 分岐ソフトマックス（アロケーションゼロ）
    let maxU = uWalk;
    if (uRail > maxU) maxU = uRail;
    if (uRoad > maxU) maxU = uRoad;
    if (!Number.isFinite(maxU)) return;

    const eWalk = Number.isFinite(uWalk) ? Math.exp(Math.max(-50, uWalk - maxU)) : 0;
    const eRail = hasRail ? Math.exp(Math.max(-50, uRail - maxU)) : 0;
    const eRoad = Number.isFinite(uRoad) ? Math.exp(Math.max(-50, uRoad - maxU)) : 0;
    const eSum = eWalk + eRail + eRoad;
    if (eSum <= 0) return;
    const invSum = 1 / eSum;

    if (eWalk > 0) {
      const tw = trips * (eWalk * invSum);
      addOrigin(O.node.id, 'walk', tw);
      tripsByMode.walk += tw;
      pkmByMode.walk += tw * straightKm;
    }

    if (eRail > 0) {
      const tr = trips * (eRail * invSum);
      if (railTree.usesShinkansen[railDestPos]) {
        tripsByMode.shinkansen += tr;
        pkmByMode.shinkansen += tr * straightKm;
      } else {
        tripsByMode.rail += tr;
        pkmByMode.rail += tr * straightKm;
        const m = stFareMult[rgO.idx];
        fareRevDaily += tr * tripYen * m;
        fareNomDaily += tr * straightKm * RAIL_DETOUR * NOMINAL_PER_KM * m;
        fareTrips += tr;
      }
      getBuf(railDemandBySrc, rgO.idx, railTree)[railDestPos] += tr;
      addOrigin(O.node.id, 'rail', tr);
      addAccess(rgO.idx, accessKind(O, rgO), tr);
      addAccess(rgD.idx, accessKind(D, rgD), tr);
      addBus(rgO, tr);
      addBus(rgD, tr);
      if (railTree.transfers[railDestPos] > 0) { addAccess(rgO.idx, 'transfer', tr); addAccess(rgD.idx, 'transfer', tr); }
      nodeRideArr[rgO.idx] += tr;
      nodeRideArr[rgD.idx] += tr;
    }

    if (eRoad > 0) {
      const tc = trips * (eRoad * invSum);
      addOrigin(O.node.id, 'road', tc);
      tripsByMode.road += tc;
      pkmByMode.road += tc * straightKm;
      D.carArr += tc;
      if (hasRoadPath && tRoad <= tLocalFallback) {
        getBuf(roadDemandBySrc, dgO.idx, roadTree)[roadDestPos] += tc;
        if (isFacNode[dgO.idx]) nodeRideArr[dgO.idx] += tc;
        if (isFacNode[dgD.idx]) nodeRideArr[dgD.idx] += tc;
      }
    }
  }

  // 1. Node 単位のスパース OD 推計 & 多項ロジット分担（到達可能ノード＋15km近傍のみ走査・O(M*k)）
  const activeCount = activeNodes.length;
  const activeByNodeIdx = new Int32Array(N);
  activeByNodeIdx.fill(-1);
  // 15km バケットで一般生活道路フォールバック（<=15km）＆駐車場探索を O(1) 化
  const INV_LOCAL_BK = 1 / 15;
  const localBkKey = (bx, by) => (bx + 65536) * 131072 + (by + 65536);
  const activeBuckets = new Map();
  for (let i = 0; i < activeCount; i++) {
    const A = activeNodes[i];
    if (A.idx >= 0) activeByNodeIdx[A.idx] = i;
    const k = localBkKey(Math.floor(A.x * INV_LOCAL_BK), Math.floor(A.y * INV_LOCAL_BK));
    let arr = activeBuckets.get(k);
    if (!arr) { arr = []; activeBuckets.set(k, arr); }
    arr.push(i);
  }

  const candStamp = new Int32Array(activeCount);
  const candIds = new Int32Array(activeCount);
  const candBestT = new Float32Array(activeCount);
  const candW = new Float64Array(activeCount);
  let curCandStamp = 0;
  let phase = 0; // 0: OD loop, 1: air+freight+flush+edges, 2: cell congestion writeback
  let odCursor = 0;
  let parkShort = 0;
  let parkWorst = null;
  let freightTotal = 0;
  let freightRail = 0;
  let freightNetLen = 0;
  let nodeAreaCongArr = null;
  let nodeAreaCong = null;
  let cellIter = null;
  let result = null;

  function stepChunk(budgetMs = Infinity) {
    if (result) return { done: true, result };
    const t0 = budgetMs < Infinity && typeof performance !== 'undefined' ? performance.now() : 0;

    if (phase === 0) {
      let processed = 0;
      while (odCursor < activeCount) {
        const i = odCursor++;
        const O = activeNodes[i];
        if (O.originTrips <= 1) continue;
        const treeMulti = matMulti.get(O.idx);
        const ox = O.x, oy = O.y;

        curCandStamp++;
        let candLen = 0;

        // 自身（同一勢圏内の徒歩トリップ）
        if (O.destAttr > 0) {
          candStamp[i] = curCandStamp;
          candBestT[i] = 8;
          candIds[candLen++] = i;
        }

        // (a) ネットワーク経由で到達可能な着地ノードのみ列挙
        if (treeMulti) {
          const { order, orderLen, dists } = treeMulti;
          for (let k = 0; k < orderLen; k++) {
            const tNet = dists[k];
            if (tNet > 180) break;
            const j = activeByNodeIdx[order[k]];
            if (j < 0 || j === i) continue;
            if (activeNodes[j].destAttr <= 0) continue;
            if (candStamp[j] !== curCandStamp) {
              candStamp[j] = curCandStamp;
              candBestT[j] = tNet;
              candIds[candLen++] = j;
            } else if (tNet < candBestT[j]) {
              candBestT[j] = tNet;
            }
          }
        }

        // (b) 15km 以内の一般生活道路フォールバック候補
        const obx = Math.floor(ox * INV_LOCAL_BK);
        const oby = Math.floor(oy * INV_LOCAL_BK);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const arr = activeBuckets.get(localBkKey(obx + dx, oby + dy));
            if (!arr) continue;
            for (let m = 0; m < arr.length; m++) {
              const j = arr[m];
              if (j === i) continue;
              const D = activeNodes[j];
              if (D.destAttr <= 0) continue;
              const ddx = ox - D.x, ddy = oy - D.y;
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 > 225) continue;
              const tLocal = (Math.sqrt(d2) / 24) * 60 + 5;
              if (candStamp[j] !== curCandStamp) {
                candStamp[j] = curCandStamp;
                candBestT[j] = tLocal;
                candIds[candLen++] = j;
              } else if (tLocal < candBestT[j]) {
                candBestT[j] = tLocal;
              }
            }
          }
        }

        let wSum = 0;
        for (let c = 0; c < candLen; c++) {
          const j = candIds[c];
          const w = activeNodes[j].destAttr * Math.exp(-0.042 * candBestT[j]);
          candW[c] = w;
          wSum += w;
        }

        if (wSum <= 0) continue;
        // 長い裾（全体の OD_MIN_SHARE 未満の着地）は切り捨てて残りに配り直す
        const cut = wSum * OD_MIN_SHARE;
        let kept = 0;
        for (let c = 0; c < candLen; c++) {
          if (candW[c] > 0 && candW[c] < cut) candW[c] = 0;
          else kept += candW[c];
        }
        if (kept <= 0) continue;
        nodeOutflow.set(O.node.id, (nodeOutflow.get(O.node.id) || 0) + O.originTrips);
        const scale = O.originTrips / kept;

        for (let c = 0; c < candLen; c++) {
          const wj = candW[c];
          if (wj <= 0) continue;
          const trips = wj * scale;
          if (trips < 0.5) continue;
          const j = candIds[c];
          const D = activeNodes[j];

          nodeInflow.set(D.node.id, (nodeInflow.get(D.node.id) || 0) + trips);

          if (i === j) {
            addOrigin(O.node.id, 'walk', trips);
            tripsByMode.walk += trips;
            pkmByMode.walk += trips * 0.8;
            continue;
          }

          assignModes(O, D, trips);
        }

        processed++;
        if (budgetMs < Infinity && (processed & 31) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }
      phase = 1;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }

    if (phase === 1) {

  // 1b. 航空旅客：空港の勢力圏の住民・来訪者が飛行機を使う
  const airports = accessNodes.filter((n) => n.kind === 'airport');
  const airPax = new Map();
  if (airports.length) {
    const apActive = airports.map((a) => activeById.get(a.id) || {
      node: a,
      idx: nodeToIdx.get(a.id) ?? -1,
      x: a.xy[0],
      y: a.xy[1],
      st: {},
      rg: railGateway.get(a.id) || null,
      dg: roadGateway.get(a.id) || null,
    });
    const apWs = new Float64Array(apActive.length);
    for (let i = 0; i < activeCount; i++) {
      const O = activeNodes[i];
      const base = (O.st.pop || 0) * AIR_TRIPS_PER_RESIDENT + (O.st.office || 0) * AIR_TRIPS_PER_OFFICE_JOB;
      if (base < 0.5) continue;
      const treeMulti = matMulti.get(O.idx);
      let wSum = 0;
      for (let k = 0; k < apActive.length; k++) {
        const A = apActive[k];
        let w;
        if (A.idx === O.idx) {
          w = 1;
        } else {
          const km = Math.hypot(O.x - A.x, O.y - A.y);
          const tNet = treeMulti ? treeMulti.distOf(A.idx) : Infinity;
          const tRoadEst = km <= 150 ? (km / 40) * 60 + 10 : Infinity;
          const t = tNet < tRoadEst ? tNet : tRoadEst;
          w = Number.isFinite(t) ? Math.exp(-t / AIR_ACCESS_TAU_MIN) : 0;
        }
        apWs[k] = w;
        wSum += w;
      }
      if (wSum <= 0) continue;
      const pax = base * Math.min(1, wSum);
      const scale = pax / wSum;
      for (let k = 0; k < apActive.length; k++) {
        const w = apWs[k];
        if (w <= 0) continue;
        const A = apActive[k];
        const trips = w * scale;
        airPax.set(A.node.id, (airPax.get(A.node.id) || 0) + trips);
        if (A.idx !== O.idx && trips >= 0.5) assignModes(O, A, trips);
      }
    }
  }

  // 2. 貨物トリップ配分（工業・農業 → 最寄りの港湾・空港・物流拠点）
  //    貨物系統（貨物列車）が使えれば、横持ちトラック＋鉄道に一部が移る
  const freightHubs = [];
  for (let i = 0; i < accessNodes.length; i++) {
    const n = accessNodes[i];
    if (n.kind === 'port' || n.kind === 'airport') {
      const idx = nodeToIdx.get(n.id);
      if (idx !== undefined) freightHubs.push({ node: n, idx, x: n.xy[0], y: n.xy[1] });
    }
  }
  // 物流拠点（特別建物）：最寄りの道路ノードで受ける
  for (const b of world.buildings ? world.buildings.all() : []) {
    if (b.kind !== 'logistics') continue;
    const ra = roadAccess(graph, b.ll, nodeToIdx, 2);
    if (ra) freightHubs.push({ node: b, idx: ra.idx, x: b.xy[0], y: b.xy[1], logistics: b });
  }
  for (const h of freightHubs) if (h.logistics) h.logistics.freightIn = 0;
  const airFreight = new Map();
  const portFreight = new Map();
  const freightNet = buildFreightNetwork(world, nodeToIdx);
  freightNetLen = freightNet.length;
  freightTotal = 0; freightRail = 0;
  if (freightHubs.length) {
    for (let i = 0; i < activeCount; i++) {
      const O = activeNodes[i];
      const freightVol = freightVolume(O.st);
      if (freightVol <= 6) continue;
      const roadTree = matRoad.get(O.idx);
      if (!roadTree) continue;
      let bestHub = null;
      let bestPos = -1;
      let bestTime = Infinity;
      for (let k = 0; k < freightHubs.length; k++) {
        const h = freightHubs[k];
        const pos = roadTree.posOf(h.idx);
        if (pos < 0) continue;
        const t = roadTree.dists[pos];
        if (t < bestTime) { bestTime = t; bestHub = h; bestPos = pos; }
      }
      if (!bestHub || !Number.isFinite(bestTime)) continue;
      freightTotal += freightVol;
      let railVol = 0;
      const opt = freightNet.length ? railFreightOption(freightNet, roadTree, bestHub, bestTime) : null;
      if (opt) {
        railVol = Math.min(freightVol * opt.share, opt.fl.line.freightCapDay - opt.fl.used);
        if (railVol > 0.5) {
          opt.fl.used += railVol;
          opt.fl.line.freightVolDay += railVol;
          opt.fl.line.freightTkmDay += railVol * TRUCK_TONS * opt.railKm;
          freightRail += railVol;
          // 発地 → 貨物ホームの横持ちトラック
          if (opt.tO.roadIdx !== O.idx) {
            const termPos = roadTree.posOf(opt.tO.roadIdx);
            if (termPos >= 0) getBuf(freightDemandBySrc, O.idx, roadTree)[termPos] += railVol;
          }
        } else railVol = 0;
      }
      const roadVol = freightVol - railVol;
      if (bestHub.idx !== O.idx && bestPos >= 0 && roadVol > 0) {
        getBuf(freightDemandBySrc, O.idx, roadTree)[bestPos] += roadVol;
      }
      if (bestHub.node.kind === 'airport') airFreight.set(bestHub.node.id, (airFreight.get(bestHub.node.id) || 0) + freightVol);
      else if (bestHub.node.kind === 'port') { nodeRideArr[bestHub.idx] += freightVol; portFreight.set(bestHub.node.id, (portFreight.get(bestHub.node.id) || 0) + freightVol); }
      if (bestHub.logistics) bestHub.logistics.freightIn = (bestHub.logistics.freightIn || 0) + freightVol;
    }
  }
  for (const fl of freightNet) {
    fl.line.freightRevenue = Math.round(fl.line.freightTkmDay * FREIGHT_YEN_PER_TKM * 365);
    fl.line.freightLoad = fl.line.freightCapDay > 0 ? fl.line.freightVolDay / fl.line.freightCapDay : 0;
  }
  for (const line of world.transit?.all() || []) {
    if (!freightNet.some((fl) => fl.line === line)) { line.freightVolDay = 0; line.freightTkmDay = 0; line.freightRevenue = 0; line.freightLoad = 0; }
  }

  // 2.2 駐車場の需給（立体駐車場は近くの拠点の容量に加える・空間バケットで O(1) 探索）
  for (const b of world.buildings ? world.buildings.all() : []) {
    const sp = (SPECIAL_BUILDINGS[b.kind]?.parking || 0) * (b.connected === false ? 0.5 : 1);
    if (!sp) continue;
    let best = null, bd = GARAGE_REACH_KM;
    const bbx = Math.floor(b.xy[0] * INV_LOCAL_BK);
    const bby = Math.floor(b.xy[1] * INV_LOCAL_BK);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const arr = activeBuckets.get(localBkKey(bbx + dx, bby + dy));
        if (!arr) continue;
        for (let m = 0; m < arr.length; m++) {
          const A = activeNodes[arr[m]];
          const d = Math.hypot(A.x - b.xy[0], A.y - b.xy[1]);
          if (d < bd) { bd = d; best = A; }
        }
      }
    }
    if (best) best.parkCap += sp * GARAGE_TURNOVER;
  }
  parkShort = 0; parkWorst = null;
  for (let i = 0; i < activeCount; i++) {
    const A = activeNodes[i];
    const n = A.node;
    n.carArrivals = Math.round((n.carArrivals || 0) * 0.55 + A.carArr * 0.45);
    // 港・空港・新幹線駅は専用の大駐車場を持つとみなす
    const hub = n.kind === 'port' || n.kind === 'airport' || n.kind === 'shinkansen_station';
    n.parkCap = hub ? 0 : Math.round(A.parkCap);
    n.parkRatio = hub ? 0 : n.parkCap > 0 ? n.carArrivals / n.parkCap : (n.carArrivals > 50 ? 3 : 0);
    if (n.parkRatio > 1 && n.carArrivals > 200) {
      parkShort++;
      if (!parkWorst || n.parkRatio > parkWorst.parkRatio) parkWorst = n;
    }
  }

  // 2.3 路線バスの 1 日の利用者（片道 1 乗車）を EMA で平滑
  for (const line of world.transit?.all() || []) {
    if (line.mode !== 'bus') continue;
    line.busRiders = Math.round((line.busRiders || 0) * 0.55 + (busRide.get(line.id) || 0) * 0.45);
  }

  // 2.4 駅ペア別の流量（乗車駅 × 降車駅）を駅ごとに集計（flush で上書きされる前に読む）
  world.stationOD = buildStationOD(railDemandBySrc, stAccess, idxToNode, matRail);
  world.originMode = originMode;

  // 2.5 蓄積した OD 需要を最短経路木の逆順 1 パスでエッジ流量へ一括展開
  flushTreeDemands(railDemandBySrc, matRail, edgePassArr);
  const ferryRide = new Map(); // 系統番号 → 乗船客/日
  flushTreeDemands(roadDemandBySrc, matRoad, edgePassArr, ferryRide);
  for (const line of world.transit?.all() || []) {
    if (line.mode !== 'ferry') continue;
    const num = parseInt(String(line.id).slice(1), 10) || 0;
    line.ferryRiders = Math.round((line.ferryRiders || 0) * 0.55 + (ferryRide.get(num) || 0) * 0.45);
  }
  flushTreeDemands(freightDemandBySrc, matRoad, edgeFreightArr);

  // 3. エッジ流量・混雑率を EMA (alpha=0.45) で平滑更新（BPR フィードバックの発振防止）
  const ALPHA = 0.45;
  for (let ei = 0; ei < E; ei++) {
    const e = idxToEdge[ei];
    const nextP = edgePassArr[ei];
    const nextF = edgeFreightArr[ei];
    e.flowPassenger = Math.round(e.flowPassenger * (1 - ALPHA) + nextP * ALPHA);
    e.flowFreight = Math.round(e.flowFreight * (1 - ALPHA) + nextF * ALPHA);
    const load = e.flowPassenger + e.flowFreight * 1.5;
    // 鉄道は線路容量と列車の輸送力（本数×定員）の小さい方がボトルネック
    const cap = e.mode === 'rail' && e.serviceTph !== undefined
      ? (e.serviceTph > 0 ? Math.min(e.capacity, e.serviceCapacity) : 0)
      : e.capacity;
    e.effCapacity = cap;
    e.congestion = cap > 0 ? clamp(load / cap, 0, 3.0) : 0;
  }

  // 国内航空路線（D10）：路線を設定した空港は、その路線の乗客だけが利用者になる
  const air = computeAirRoutes(graph, airPax, regionId);
  graph.airRoutes = air;
  for (let ni = 0; ni < N; ni++) {
    const n = idxToNode[ni];
    // 空港の利用者は航空旅客数（乗降計）。アクセス交通・貨物は含めない
    if (n.kind === 'airport') {
      nodeRideArr[ni] = air.ride.has(n.id) ? air.ride.get(n.id) : (airPax.get(n.id) || 0);
      n.airFreight = Math.round((n.airFreight || 0) * (1 - ALPHA) + (airFreight.get(n.id) || 0) * ALPHA);
    }
    if (n.kind === 'port') n.portFreight = Math.round((n.portFreight || 0) * (1 - ALPHA) + (portFreight.get(n.id) || 0) * ALPHA);
    const nextR = nodeRideArr[ni];
    n.ridership = Math.round(n.ridership * (1 - ALPHA) + nextR * ALPHA);
    n.congestion = n.capacity > 0 ? clamp(n.ridership / n.capacity, 0, 3.0) : 0;
  }
  // 一般道の交差点・JCT の交通量（流入道路の断面交通量から）
  updateJunctionLoads(graph);

  // 4. ノード混雑率を 250m セルへ還元（O(N)、キャッシュ一致時は Map 検索ゼロ）
  const M = accessNodes.length;
  nodeAreaCongArr = new Float32Array(M);
  nodeAreaCong = new Map();
  for (let i = 0; i < M; i++) {
    const n = accessNodes[i];
    let maxEdgeCong = n.congestion || 0;
    for (const e of graph.edgesOf(n.id)) {
      if (e.congestion > maxEdgeCong) maxEdgeCong = e.congestion;
    }
    const c = clamp(maxEdgeCong, 0, 1.5);
    nodeAreaCongArr[i] = c / 1.5;
    nodeAreaCong.set(n.id, c);
  }
  // 4b. 運賃体系による収入の倍率（区間の距離比例の収入に掛ける）
  const scaleNow = fareNomDaily > 0 ? clamp(fareRevDaily / fareNomDaily, 0.2, 5) : 1;
  graph.fareScale = graph.fareScale ? graph.fareScale * (1 - ALPHA) + scaleNow * ALPHA : scaleNow;

  cellIter = mesh.cells.values();
  phase = 2;
  if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }

    if (phase === 2) {
      const feederTag = accessInfo.feederTag || 0;
      let processed = 0;
      while (true) {
        const nxt = cellIter.next();
        if (nxt.done) break;
        const cell = nxt.value;
        if (feederTag && cell._fTag === feederTag) {
          const entry = cell._feeder;
          if (!entry) {
            cell.congestion = 0;
            cell.parkRatio = 0;
          } else {
            cell.congestion = entry.congAi >= 0 ? nodeAreaCongArr[entry.congAi] : 0;
            const pnode = entry.parkNode;
            cell.parkRatio = pnode && pnode.carArrivals > 50 ? Math.round((pnode.parkRatio || 0) * 100) / 100 : 0;
          }
        } else {
          const nid = cell.access.nearestRailNode || cell.access.nearestRoadNode || cell.access.nearestNodeId;
          cell.congestion = nid ? clamp((nodeAreaCong.get(nid) || 0) / 1.5, 0, 1) : 0;
          const pn = cell.access.nearestRoadNode || cell.access.nearestNodeId;
          const pnode = pn ? graph.getNode(pn) : null;
          cell.parkRatio = pnode && pnode.carArrivals > 50 ? Math.round((pnode.parkRatio || 0) * 100) / 100 : 0;
        }
        processed++;
        if (budgetMs < Infinity && (processed & 4095) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }

      const fares = { type: fareSys.type, trips: Math.round(fareTrips), avgFare: fareTrips > 0 ? Math.round(fareRevDaily / fareTrips) : 0, scale: graph.fareScale };

      // 5. 輸送分担率の正規化（合計 = 1.0 を保証）
      const totalTrips = tripsByMode.rail + tripsByMode.shinkansen + tripsByMode.road + tripsByMode.walk;
      const modeShare = totalTrips > 0
        ? {
            rail: tripsByMode.rail / totalTrips,
            shinkansen: tripsByMode.shinkansen / totalTrips,
            road: tripsByMode.road / totalTrips,
            walk: tripsByMode.walk / totalTrips,
          }
        : { rail: 0, shinkansen: 0, road: 0, walk: 1 };

      result = {
        totalTrips: Math.round(totalTrips),
        tripsByMode,
        modeShare,
        passengerKm: {
          rail: Math.round(pkmByMode.rail),
          shinkansen: Math.round(pkmByMode.shinkansen),
          road: Math.round(pkmByMode.road),
          walk: Math.round(pkmByMode.walk),
        },
        nodeInflow,
        nodeOutflow,
        originMode,
        fares,
        parking: { short: parkShort, worstId: parkWorst?.id || null, worstRatio: parkWorst ? Math.round(parkWorst.parkRatio * 100) / 100 : 0 },
        freight: { total: Math.round(freightTotal), rail: Math.round(freightRail), share: freightTotal > 0 ? freightRail / freightTotal : 0, lines: freightNetLen },
      };
      return { done: true, result };
    }

    return { done: true, result };
  }

  return { stepChunk };
}

export function stepTraffic(world, network, accessInfo, opts = {}) {
  return createTrafficStepper(world, network, accessInfo, opts).stepChunk(Infinity).result;
}

// 駅ごと：{ total, dest:[{id,trips}], orig:[{id,trips}], access:{walk,road,hub,transfer} }（人/日）
const OD_TOP = 14;
export function buildStationOD(railDemandBySrc, stAccess, idxToNode, matRail = null) {
  const by = new Map();
  const ent = (idx) => {
    const n = idxToNode[idx];
    let e = by.get(n.id);
    if (!e) { e = { total: 0, dest: new Map(), orig: new Map(), access: { walk: 0, road: 0, hub: 0, transfer: 0 } }; by.set(n.id, e); }
    return e;
  };
  for (const [o, arr] of railDemandBySrc) {
    const oid = idxToNode[o].id;
    const tree = matRail?.get(o) || null;
    for (let pos = 0; pos < arr.length; pos++) {
      const v = arr[pos];
      if (!(v > 0)) continue;
      const d = tree ? tree.order[pos] : pos;
      const did = idxToNode[d].id;
      const eo = ent(o), ed = ent(d);
      eo.dest.set(did, (eo.dest.get(did) || 0) + v);
      eo.total += v;
      ed.orig.set(oid, (ed.orig.get(oid) || 0) + v);
      ed.total += v;
    }
  }
  for (const [idx, a] of stAccess) {
    const e = ent(idx);
    for (const k of Object.keys(a)) e.access[k] = Math.round(a[k]);
  }
  const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, OD_TOP).map(([id, trips]) => ({ id, trips: Math.round(trips) }));
  const out = new Map();
  for (const [id, e] of by) out.set(id, { total: Math.round(e.total), dest: top(e.dest), orig: top(e.orig), access: e.access });
  return out;
}
