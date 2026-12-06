// Stage 4: Node/TAZ 単位の OD 推計・多項ロジット輸送分担・交通配分・混雑率と 250m セルへの還元
import { INFRA_NODES } from '../config/constants.js';
import { MAX_WAIT_MIN } from '../config/transit.js';
import { updateJunctionLoads } from '../model/junctions.js';

// 駅の平均待ち時間（分）：運転間隔の半分。系統未設定（旧来の自由運行）は5分
function stationWaitMin(node) {
  if (!node || node.serviceTph === undefined) return 5;
  if (!(node.serviceTph > 0)) return Infinity;
  return Math.min(MAX_WAIT_MIN, 30 / node.serviceTph);
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// オーバーフロー安全な多項ロジット（ソフトマックス）
function softmax(utilities) {
  let maxU = -Infinity;
  for (const k in utilities) {
    if (Number.isFinite(utilities[k]) && utilities[k] > maxU) maxU = utilities[k];
  }
  const probs = {};
  if (!Number.isFinite(maxU)) return probs;
  let sum = 0;
  for (const k in utilities) {
    const u = utilities[k];
    if (!Number.isFinite(u)) { probs[k] = 0; continue; }
    const e = Math.exp(Math.max(-50, u - maxU));
    probs[k] = e;
    sum += e;
  }
  if (sum <= 0) return probs;
  for (const k in probs) probs[k] /= sum;
  return probs;
}

// 拠点ノード u の最寄り鉄道駅・道路ノード（乗換リンク1ホップ以内）を引くヘルパー
function buildModeAccessors(graph, accessNodes) {
  const transfers = graph.getTransferLinks();
  const nearByNode = new Map();
  for (const n of accessNodes) nearByNode.set(n.id, []);
  for (const tr of transfers) {
    nearByNode.get(tr.from)?.push({ id: tr.to, timeMin: tr.timeMin });
    nearByNode.get(tr.to)?.push({ id: tr.from, timeMin: tr.timeMin });
  }

  const railGateway = new Map(); // nodeId -> { nodeId, extraMin }
  const roadGateway = new Map();
  for (const n of accessNodes) {
    const served = (x) => x && (x.serviceTph === undefined || x.serviceTph > 0);
    if (n.mode === 'rail') {
      if (served(n)) railGateway.set(n.id, { nodeId: n.id, extraMin: 0 });
    } else {
      let best = null;
      for (const nb of nearByNode.get(n.id) || []) {
        const target = graph.getNode(nb.id);
        if (target?.mode === 'rail' && served(target) && (!best || nb.timeMin < best.extraMin)) {
          best = { nodeId: nb.id, extraMin: nb.timeMin };
        }
      }
      if (best) railGateway.set(n.id, best);
    }

    if (n.mode === 'road' || n.kind === 'port' || n.kind === 'airport') {
      roadGateway.set(n.id, { nodeId: n.id, extraMin: 0 });
    } else {
      let best = null;
      for (const nb of nearByNode.get(n.id) || []) {
        const target = graph.getNode(nb.id);
        if (target && (target.mode === 'road' || target.kind === 'port' || target.kind === 'airport') && (!best || nb.timeMin < best.extraMin)) {
          best = { nodeId: nb.id, extraMin: nb.timeMin };
        }
      }
      if (best) roadGateway.set(n.id, best);
    }
  }
  return { railGateway, roadGateway };
}

// 航空旅客（乗降計・人/日）：勢力圏の住民1人あたり 0.012回/日（年4.4回・来訪者含む）、オフィス従業者は出張分を上乗せ
const AIR_TRIPS_PER_RESIDENT = 0.012;
const AIR_TRIPS_PER_OFFICE_JOB = 0.006;
const AIR_ACCESS_TAU_MIN = 80; // アクセス時間による減衰（80分で約37%）

export function stepTraffic(world, network, accessInfo, { policy = null } = {}) {
  const flags = policy?.flags || {};
  const accessMult = flags.parkride ? 0.4 : 1;
  const roadPenalty = flags.nocar ? 0.6 : 0;
  const railBonus = flags.pass ? 0.3 : 0;
  const { graph, mesh } = world;
  const { accessNodes } = network;
  const { nodeStats } = accessInfo;

  // 今月の割当バッファ（最後に EMA で既存エッジ流量とブレンドして振動を防ぐ）
  const edgePass = new Map();
  const edgeFreight = new Map();
  const nodeRide = new Map();
  const nodeInflow = new Map();
  const nodeOutflow = new Map();

  for (const e of graph.edges.values()) {
    edgePass.set(e.id, 0);
    edgeFreight.set(e.id, 0);
  }
  for (const n of graph.nodes.values()) {
    nodeRide.set(n.id, 0);
    nodeInflow.set(n.id, 0);
    nodeOutflow.set(n.id, 0);
  }

  const { railGateway, roadGateway } = buildModeAccessors(graph, accessNodes);

  // アクティブな発着ノードのみ抽出（人口・雇用・ハブのいずれも0のノードはOD計算から除外）
  const activeNodes = [];
  for (const n of accessNodes) {
    const st = nodeStats.get(n.id) || { pop: 0, jobs: 0, commercial: 0, office: 0, industry: 0 };
    const extAttr = n.kind === 'airport' ? 4000 : n.kind === 'port' ? 1500 : n.kind === 'shinkansen_station' ? 2500 : 0;
    const originTrips = st.pop * 1.4; // 日あたり発トリップ（往復換算）
    const destAttr = st.jobs * 1.2 + st.commercial * 0.8 + extAttr;
    if (originTrips > 1 || destAttr > 1 || st.industry > 1) {
      activeNodes.push({ node: n, st, originTrips, destAttr });
    }
  }

  const tripsByMode = { rail: 0, shinkansen: 0, road: 0, walk: 0 };
  const pkmByMode = { rail: 0, shinkansen: 0, road: 0, walk: 0 };

  // OD 1組のトリップを手段分担（徒歩・鉄道・自動車）して経路へ配分
  function assignModes(O, D, trips) {
    const straightKm = Math.hypot(O.node.xy[0] - D.node.xy[0], O.node.xy[1] - D.node.xy[1]);
    const utilities = {};

    // 徒歩（2.5km以内）
    if (straightKm <= 2.5) {
      const tWalk = (straightKm / 4.5) * 60 + 4;
      utilities.walk = -0.14 * tWalk + 0.25;
    }

    // 鉄道（在来線・新幹線）
    let railPath = null;
    const rgO = railGateway.get(O.node.id);
    const rgD = railGateway.get(D.node.id);
    if (rgO && rgD && rgO.nodeId !== rgD.nodeId) {
      const tRailCore = network.travelTime('rail', rgO.nodeId, rgD.nodeId);
      if (Number.isFinite(tRailCore)) {
        railPath = network.reconstructPath('rail', rgO.nodeId, rgD.nodeId);
        const originSt = graph.getNode(rgO.nodeId);
        const wait = stationWaitMin(originSt); // 運転間隔の半分を待つ
        const tRail = tRailCore + (rgO.extraMin + rgD.extraMin) * accessMult + wait;
        const transferPen = (railPath?.transfers || 0) * 0.35;
        // 運賃倍率が高いほど敬遠される（2倍で約7分相当の不効用）
        const farePen = Math.log(Math.max(0.3, originSt?.fareMult || 1)) * 1.0;
        // 駅が処理容量を超えて混雑していると敬遠される（前月の混雑率）
        const destSt = graph.getNode(rgD.nodeId);
        const crowdPen = (Math.max(0, (originSt?.congestion || 0) - 0.9) + Math.max(0, (destSt?.congestion || 0) - 0.9)) * 0.6;
        if (Number.isFinite(tRail)) utilities.rail = -0.092 * tRail - transferPen - farePen - crowdPen + 0.45 + railBonus;
      }
    }

    // 自動車（高速道路・主要幹線）
    let roadPath = null;
    const dgO = roadGateway.get(O.node.id);
    const dgD = roadGateway.get(D.node.id);
    let tRoad = Infinity;
    if (dgO && dgD && dgO.nodeId !== dgD.nodeId) {
      const tRoadCore = network.travelTime('road', dgO.nodeId, dgD.nodeId);
      if (Number.isFinite(tRoadCore)) {
        roadPath = network.reconstructPath('road', dgO.nodeId, dgD.nodeId);
        tRoad = tRoadCore + dgO.extraMin + dgD.extraMin + 4;
      }
    }
    // 一般生活道路フォールバック（15km以内）
    const tLocalFallback = straightKm <= 15 ? (straightKm / 24) * 60 + 6 : Infinity;
    const effectiveRoadTime = Math.min(tRoad, tLocalFallback);
    if (Number.isFinite(effectiveRoadTime)) {
      utilities.road = -0.105 * effectiveRoadTime + 0.1 - roadPenalty;
    }

    const probs = softmax(utilities);
    if (probs.walk > 0) {
      const tw = trips * probs.walk;
      tripsByMode.walk += tw;
      pkmByMode.walk += tw * straightKm;
    }

    if (probs.rail > 0 && railPath) {
      const tr = trips * probs.rail;
      const bucket = railPath.usesShinkansen ? 'shinkansen' : 'rail';
      tripsByMode[bucket] += tr;
      pkmByMode[bucket] += tr * straightKm;
      for (const eid of railPath.edgeIds) {
        edgePass.set(eid, (edgePass.get(eid) || 0) + tr);
      }
      // 乗降駅に利用者を加算
      nodeRide.set(rgO.nodeId, (nodeRide.get(rgO.nodeId) || 0) + tr);
      nodeRide.set(rgD.nodeId, (nodeRide.get(rgD.nodeId) || 0) + tr);
    }

    if (probs.road > 0) {
      const tc = trips * probs.road;
      tripsByMode.road += tc;
      pkmByMode.road += tc * straightKm;
      if (roadPath && tRoad <= tLocalFallback) {
        for (const eid of roadPath.edgeIds) {
          edgePass.set(eid, (edgePass.get(eid) || 0) + tc);
        }
        if (INFRA_NODES[dgO.nodeId ? graph.getNode(dgO.nodeId)?.kind : '']?.isFacility) {
          nodeRide.set(dgO.nodeId, (nodeRide.get(dgO.nodeId) || 0) + tc);
        }
        if (INFRA_NODES[dgD.nodeId ? graph.getNode(dgD.nodeId)?.kind : '']?.isFacility) {
          nodeRide.set(dgD.nodeId, (nodeRide.get(dgD.nodeId) || 0) + tc);
        }
      }
    }
  }

  // 1. Node 単位の OD 推計 & 多項ロジット分担 & 最短経路配分（O(M^2)）
  for (let i = 0; i < activeNodes.length; i++) {
    const O = activeNodes[i];
    if (O.originTrips <= 1) continue;

    // 各着地への重力モデル重みを計算
    const weights = new Float64Array(activeNodes.length);
    let wSum = 0;
    for (let j = 0; j < activeNodes.length; j++) {
      const D = activeNodes[j];
      if (D.destAttr <= 0) continue;
      let tBest;
      if (i === j) {
        tBest = 8; // 同一ノード勢圏内の移動
      } else {
        const tNet = network.travelTime('multimodal', O.node.id, D.node.id);
        const straightKm = Math.hypot(O.node.xy[0] - D.node.xy[0], O.node.xy[1] - D.node.xy[1]);
        const tLocalRoad = straightKm <= 15 ? (straightKm / 24) * 60 + 5 : Infinity;
        tBest = Math.min(tNet, tLocalRoad);
      }
      if (!Number.isFinite(tBest) || tBest > 180) continue;
      const w = D.destAttr * Math.exp(-0.042 * tBest);
      weights[j] = w;
      wSum += w;
    }

    if (wSum <= 0) continue;
    nodeOutflow.set(O.node.id, (nodeOutflow.get(O.node.id) || 0) + O.originTrips);

    for (let j = 0; j < activeNodes.length; j++) {
      if (weights[j] <= 0) continue;
      const D = activeNodes[j];
      const trips = O.originTrips * (weights[j] / wSum);
      if (trips < 0.5) continue;

      nodeInflow.set(D.node.id, (nodeInflow.get(D.node.id) || 0) + trips);

      if (i === j) {
        // 同一勢圏内トリップ（徒歩・域内生活道路）
        tripsByMode.walk += trips;
        pkmByMode.walk += trips * 0.8;
        continue;
      }

      assignModes(O, D, trips);
    }
  }

  // 1b. 航空旅客：空港の勢力圏の住民・来訪者が飛行機を使う（実際の地方空港は勢力圏人口1人あたり年3〜5回）。
  // 空港までのアクセス時間が長いほど利用は減り、複数の空港があれば近い方に分かれる。
  // 空港への行き来（アクセス交通）も鉄道・道路に配分する
  const airports = accessNodes.filter((n) => n.kind === 'airport');
  const airPax = new Map();
  if (airports.length) {
    const apActive = airports.map((a) => activeNodes.find((x) => x.node.id === a.id) || { node: a, st: {} });
    for (const O of activeNodes) {
      const base = (O.st.pop || 0) * AIR_TRIPS_PER_RESIDENT + (O.st.office || 0) * AIR_TRIPS_PER_OFFICE_JOB;
      if (base < 0.5) continue;
      const ws = apActive.map((A) => {
        if (A.node.id === O.node.id) return { A, t: 8, w: 1 };
        const km = Math.hypot(O.node.xy[0] - A.node.xy[0], O.node.xy[1] - A.node.xy[1]);
        // 道路網が未整備でも一般道で向かえる（平均40km/h）
        const t = Math.min(network.travelTime('multimodal', O.node.id, A.node.id), km <= 150 ? (km / 40) * 60 + 10 : Infinity);
        return { A, t, w: Number.isFinite(t) ? Math.exp(-t / AIR_ACCESS_TAU_MIN) : 0 };
      });
      const wSum = ws.reduce((a, x) => a + x.w, 0);
      if (wSum <= 0) continue;
      const pax = base * Math.min(1, wSum);
      for (const { A, w } of ws) {
        if (w <= 0) continue;
        const trips = pax * (w / wSum);
        airPax.set(A.node.id, (airPax.get(A.node.id) || 0) + trips);
        if (A.node.id !== O.node.id && trips >= 0.5) assignModes(O, A, trips);
      }
    }
  }

  // 2. 貨物トリップ配分（工業ノード → 最寄り港湾・空港・高速IC）
  const freightHubs = accessNodes.filter((n) => n.kind === 'port' || n.kind === 'airport');
  const airFreight = new Map();
  if (freightHubs.length) {
    for (const O of activeNodes) {
      if (O.st.industry <= 10) continue;
      const freightVol = O.st.industry * 0.65;
      let bestHub = null;
      let bestTime = Infinity;
      for (const h of freightHubs) {
        const t = network.travelTime('road', O.node.id, h.id);
        if (t < bestTime) { bestTime = t; bestHub = h; }
      }
      if (bestHub && Number.isFinite(bestTime)) {
        const path = network.reconstructPath('road', O.node.id, bestHub.id);
        if (path) {
          for (const eid of path.edgeIds) {
            edgeFreight.set(eid, (edgeFreight.get(eid) || 0) + freightVol);
          }
          if (bestHub.kind === 'airport') airFreight.set(bestHub.id, (airFreight.get(bestHub.id) || 0) + freightVol);
          else nodeRide.set(bestHub.id, (nodeRide.get(bestHub.id) || 0) + freightVol);
        }
      }
    }
  }

  // 3. エッジ流量・混雑率を EMA (alpha=0.45) で平滑更新（BPR フィードバックの発振防止）
  const ALPHA = 0.45;
  for (const e of graph.edges.values()) {
    const nextP = edgePass.get(e.id) || 0;
    const nextF = edgeFreight.get(e.id) || 0;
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

  for (const n of graph.nodes.values()) {
    // 空港の利用者は航空旅客数（乗降計）。アクセス交通・貨物は含めない
    if (n.kind === 'airport') {
      nodeRide.set(n.id, airPax.get(n.id) || 0);
      n.airFreight = Math.round((n.airFreight || 0) * (1 - ALPHA) + (airFreight.get(n.id) || 0) * ALPHA);
    }
    const nextR = nodeRide.get(n.id) || 0;
    n.ridership = Math.round(n.ridership * (1 - ALPHA) + nextR * ALPHA);
    n.congestion = n.capacity > 0 ? clamp(n.ridership / n.capacity, 0, 3.0) : 0;
  }
  // 一般道の交差点・JCT の交通量（流入道路の断面交通量から）
  updateJunctionLoads(graph);

  // 4. ノード混雑率を 250m セルへ還元（O(N)）
  const nodeAreaCong = new Map();
  for (const n of accessNodes) {
    let maxEdgeCong = n.congestion || 0;
    for (const e of graph.edgesOf(n.id)) {
      if (e.congestion > maxEdgeCong) maxEdgeCong = e.congestion;
    }
    nodeAreaCong.set(n.id, clamp(maxEdgeCong, 0, 1.5));
  }

  for (const cell of mesh.cells.values()) {
    const nid = cell.access.nearestRailNode || cell.access.nearestRoadNode || cell.access.nearestNodeId;
    cell.congestion = nid ? clamp((nodeAreaCong.get(nid) || 0) / 1.5, 0, 1) : 0;
  }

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

  return {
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
  };
}
