// インフラグラフの BPR 混雑実効所要時間計算と、拠点 Node 単位のモード別 Dijkstra 最短経路探索
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { junctionEdgeDelayMin, rampDelayMin, rampLinks } from '../model/junctions.js';

// 軽量バイナリ最小ヒープ（Dijkstra 用・並列配列でペア配列アロケーションを回避）
class MinHeap {
  constructor() { this.keys = []; this.vals = []; }
  get size() { return this.keys.length; }
  push(key, val) {
    const keys = this.keys, vals = this.vals;
    let i = keys.length;
    keys.push(key);
    vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= keys[i]) break;
      const tk = keys[p]; keys[p] = keys[i]; keys[i] = tk;
      const tv = vals[p]; vals[p] = vals[i]; vals[i] = tv;
      i = p;
    }
  }
  pop() {
    const keys = this.keys, vals = this.vals;
    const n0 = keys.length;
    if (!n0) return null;
    const topK = keys[0], topV = vals[0];
    const lastK = keys.pop(), lastV = vals.pop();
    const n = n0 - 1;
    if (n) {
      keys[0] = lastK;
      vals[0] = lastV;
      let i = 0;
      while (true) {
        let s = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < n && keys[l] < keys[s]) s = l;
        if (r < n && keys[r] < keys[s]) s = r;
        if (s === i) break;
        const tk = keys[i]; keys[i] = keys[s]; keys[s] = tk;
        const tv = vals[i]; vals[i] = vals[s]; vals[s] = tv;
        i = s;
      }
    }
    return [topK, topV];
  }
}

// 鉄道の混雑による体感時間の倍率：乗車率 70% まで 1、100% で約 1.14、150% で約 1.6、200% で約 2.5
export const CROWD_START = 0.7;
export function railCrowdMult(load) {
  const r = Math.max(0, Math.min(3, load || 0));
  return 1 + 0.45 * Math.max(0, r - CROWD_START) + 0.9 * Math.max(0, r - 1) ** 2;
}

// BPR 型混雑関数で各エッジの実効所要時間（分）を更新する
// t = t0 * (1 + alpha * (flow / cap)^beta)
export function updateEdgeEffectiveTimes(graph, { alpha = 0.15, beta = 4, maxRatio = 3.0 } = {}) {
  for (const edge of graph.edges.values()) {
    let t0 = Number.isFinite(edge.freeFlowTimeMin) && edge.freeFlowTimeMin > 0
      ? edge.freeFlowTimeMin
      : (edge.lengthKm / Math.max(10, edge.designSpeedKmh || 40)) * 60;
    // 鉄道：走る車種の最高速度と追い越し待ち（applyTransitService が書き込む）
    if (edge.mode === 'rail') t0 = t0 * (edge.lineTimeMult || 1) + (edge.lineDelayMin || 0);
    const ratio = Math.max(0, Math.min(maxRatio, Number.isFinite(edge.congestion) ? edge.congestion : 0));
    if (edge.mode === 'rail') {
      // 鉄道は乗車率 70% を超えると「混んだ電車に乗る時間」として体感所要時間が延びる（前月の乗車率で決まり、翌月の経路選択に効く）
      edge.crowdMult = railCrowdMult(ratio);
      edge.effectiveTimeMin = t0 * edge.crowdMult;
    } else {
      edge.effectiveTimeMin = t0 * (1 + alpha * Math.pow(ratio, beta));
    }
  }
}

// セルのアクセス拠点となり得るノード一覧を抽出（駅・新幹線駅・IC・港・空港・幹線接続交差点）
export function getAccessNodes(graph) {
  const out = [];
  for (const node of graph.nodes.values()) {
    const def = INFRA_NODES[node.kind];
    if (!def) continue;
    if (def.isFacility) {
      out.push(node);
      continue;
    }
    if (node.kind === 'junction') {
      // 直接アクセス可能な一般幹線（市道・主要幹線・大通り）に接続する交差点のみアクセス拠点とする（高速・バイパスの中間点は除外）
      const inc = graph.edgesOf(node.id);
      if (inc.some((e) => INFRA_EDGES[e.kind]?.directAccess)) out.push(node);
    }
  }
  return out;
}

// 駅を通る列車のうち停車する列車の割合（通過駅を設定していない場合は 1）
function stopShare(n) {
  if (!n || !(n.throughTph > 0)) return 0;
  return Math.min(1, (n.serviceTph || 0) / n.throughTph);
}

// モード別の重み付き隣接リストを構築する
// mode: 'multimodal' | 'rail' | 'road'
export function buildAdjacency(graph, mode = 'multimodal') {
  /** @type {Map<string, Array<{ to: string, timeMin: number, edgeId: string|null, kind: string, transfer: boolean }>>} */
  const adj = new Map();
  for (const id of graph.nodes.keys()) adj.set(id, []);
  // 交差点の遅れは道路ごと（主道路は高架で素通り、従道路は平面部の信号…など形式で変わる）
  const jDelay = (id, edge) => {
    const n = graph.getNode(id);
    return n && (n.kind === 'junction' || n.kind === 'ic') ? junctionEdgeDelayMin(graph, n, edge) : 0;
  };

  for (const edge of graph.edges.values()) {
    if (mode === 'rail' && edge.mode !== 'rail') continue;
    if (mode === 'road' && edge.mode !== 'road') continue;
    // 運行系統が1本も走っていない線路は旅客が利用できない（serviceTph 未設定＝旧来の自由運行）
    if (edge.mode === 'rail' && edge.serviceTph === 0) continue;
    let t = Number.isFinite(edge.effectiveTimeMin) && edge.effectiveTimeMin > 0
      ? edge.effectiveTimeMin
      : Math.max(0.1, edge.freeFlowTimeMin || 0.1);
    // 鉄道：両端の駅での停車時間（停車する列車の割合で按分。快速が多い区間ほど速い）
    if (edge.mode === 'rail') t += 0.3 * (stopShare(graph.getNode(edge.from)) + stopShare(graph.getNode(edge.to)));
    // 道路：両端の交差点での遅れ（信号・ラウンドアバウト・立体交差、IC のランプ）
    else if (edge.mode === 'road') t += 0.5 * (jDelay(edge.from, edge) + jDelay(edge.to, edge));
    adj.get(edge.from)?.push({ to: edge.to, timeMin: t, edgeId: edge.id, kind: edge.kind, transfer: false });
    // 一方通行（ランプなど）は from → to のみ
    if (!edge.oneway) adj.get(edge.to)?.push({ to: edge.from, timeMin: t, edgeId: edge.id, kind: edge.kind, transfer: false });
  }

  // IC と近くの一般道を結ぶランプ
  if (mode !== 'rail') {
    for (const r of rampLinks(graph)) {
      const tm = r.timeMin + 0.5 * rampDelayMin(graph, graph.getNode(r.from));
      adj.get(r.from)?.push({ to: r.to, timeMin: tm, edgeId: null, kind: 'ramp', transfer: false });
      adj.get(r.to)?.push({ to: r.from, timeMin: tm, edgeId: null, kind: 'ramp', transfer: false });
    }
  }

  // 乗換リンクを追加
  const transfers = graph.getTransferLinks();
  for (const tr of transfers) {
    const a = graph.getNode(tr.from);
    const b = graph.getNode(tr.to);
    if (!a || !b) continue;
    if (mode === 'rail') {
      // 鉄道モードでは駅↔新幹線駅の乗換のみ許可
      if (a.mode !== 'rail' || b.mode !== 'rail') continue;
    } else if (mode === 'road') {
      // 道路モードでは道路系・港湾・空港の接続のみ許可
      const ok = (n) => n.mode === 'road' || n.kind === 'port' || n.kind === 'airport';
      if (!ok(a) || !ok(b)) continue;
    }
    adj.get(tr.from)?.push({ to: tr.to, timeMin: tr.timeMin, edgeId: null, kind: 'transfer', transfer: true });
    adj.get(tr.to)?.push({ to: tr.from, timeMin: tr.timeMin, edgeId: null, kind: 'transfer', transfer: true });
  }

  return adj;
}

// 単一始点 Dijkstra（拠点ノード単位）
export function runDijkstra(adj, startId, maxTimeMin = 240) {
  const dist = new Map();
  const prev = new Map();
  if (!adj.has(startId)) return { dist, prev };

  dist.set(startId, 0);
  const heap = new MinHeap();
  heap.push(0, startId);

  while (heap.size) {
    const [d, u] = heap.pop();
    if (d > (dist.get(u) ?? Infinity)) continue;
    if (d > maxTimeMin) break;
    const neighbors = adj.get(u);
    if (!neighbors) continue;
    for (let i = 0; i < neighbors.length; i++) {
      const nb = neighbors[i];
      const nd = d + nb.timeMin;
      if (nd <= maxTimeMin && nd < (dist.get(nb.to) ?? Infinity)) {
        dist.set(nb.to, nd);
        prev.set(nb.to, { from: u, edgeId: nb.edgeId, kind: nb.kind, transfer: nb.transfer });
        heap.push(nd, nb.to);
      }
    }
  }
  return { dist, prev };
}

// 整数ノード専用バイナリ最小ヒープ（再利用可能・アロケーションゼロ）
class IntMinHeap {
  constructor(cap = 256) {
    this.keys = new Float64Array(cap);
    this.vals = new Int32Array(cap);
    this.size = 0;
  }
  clear() { this.size = 0; }
  _grow() {
    const nextCap = this.keys.length * 2;
    const nk = new Float64Array(nextCap);
    const nv = new Int32Array(nextCap);
    nk.set(this.keys);
    nv.set(this.vals);
    this.keys = nk;
    this.vals = nv;
  }
  push(key, val) {
    if (this.size >= this.keys.length) this._grow();
    const keys = this.keys, vals = this.vals;
    let i = this.size++;
    keys[i] = key;
    vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= keys[i]) break;
      const tk = keys[p]; keys[p] = keys[i]; keys[i] = tk;
      const tv = vals[p]; vals[p] = vals[i]; vals[i] = tv;
      i = p;
    }
  }
  popVal() {
    const n = --this.size;
    const keys = this.keys, vals = this.vals;
    const topV = vals[0];
    if (n > 0) {
      const lastK = keys[n], lastV = vals[n];
      keys[0] = lastK;
      vals[0] = lastV;
      let i = 0;
      while (true) {
        let s = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < n && keys[l] < keys[s]) s = l;
        if (r < n && keys[r] < keys[s]) s = r;
        if (s === i) break;
        const tk = keys[i]; keys[i] = keys[s]; keys[s] = tk;
        const tv = vals[i]; vals[i] = vals[s]; vals[s] = tv;
        i = s;
      }
    }
    return topV;
  }
}

const FLAG_TRANSFER = 1;
const FLAG_SHINKANSEN = 2;

function buildIndexedAdjacency(graph, mode, idxToNode, nodeToIdx, idxToEdge) {
  const N = idxToNode.length;
  const adjTo = new Array(N);
  const adjTime = new Array(N);
  const adjEdge = new Array(N);
  const adjFlags = new Array(N);
  for (let i = 0; i < N; i++) {
    adjTo[i] = [];
    adjTime[i] = [];
    adjEdge[i] = [];
    adjFlags[i] = [];
  }

  const jDelay = (n, edge) => (
    n && (n.kind === 'junction' || n.kind === 'ic') ? junctionEdgeDelayMin(graph, n, edge) : 0
  );

  for (let ei = 0; ei < idxToEdge.length; ei++) {
    const edge = idxToEdge[ei];
    if (mode === 'rail' && edge.mode !== 'rail') continue;
    if (mode === 'road' && edge.mode !== 'road') continue;
    if (edge.mode === 'rail' && edge.serviceTph === 0) continue;
    const u = nodeToIdx.get(edge.from);
    const v = nodeToIdx.get(edge.to);
    if (u === undefined || v === undefined) continue;

    let t = Number.isFinite(edge.effectiveTimeMin) && edge.effectiveTimeMin > 0
      ? edge.effectiveTimeMin
      : Math.max(0.1, edge.freeFlowTimeMin || 0.1);
    const nFrom = idxToNode[u];
    const nTo = idxToNode[v];
    if (edge.mode === 'rail') t += 0.3 * (stopShare(nFrom) + stopShare(nTo));
    else if (edge.mode === 'road') t += 0.5 * (jDelay(nFrom, edge) + jDelay(nTo, edge));

    const flags = edge.kind === 'shinkansen' ? FLAG_SHINKANSEN : 0;
    adjTo[u].push(v); adjTime[u].push(t); adjEdge[u].push(ei); adjFlags[u].push(flags);
    if (!edge.oneway) {
      adjTo[v].push(u); adjTime[v].push(t); adjEdge[v].push(ei); adjFlags[v].push(flags);
    }
  }

  if (mode !== 'rail') {
    for (const r of rampLinks(graph)) {
      const u = nodeToIdx.get(r.from);
      const v = nodeToIdx.get(r.to);
      if (u === undefined || v === undefined) continue;
      const tm = r.timeMin + 0.5 * rampDelayMin(graph, idxToNode[u]);
      adjTo[u].push(v); adjTime[u].push(tm); adjEdge[u].push(-1); adjFlags[u].push(0);
      adjTo[v].push(u); adjTime[v].push(tm); adjEdge[v].push(-1); adjFlags[v].push(0);
    }
  }

  const transfers = graph.getTransferLinks();
  for (let i = 0; i < transfers.length; i++) {
    const tr = transfers[i];
    const u = nodeToIdx.get(tr.from);
    const v = nodeToIdx.get(tr.to);
    if (u === undefined || v === undefined) continue;
    const a = idxToNode[u];
    const b = idxToNode[v];
    if (mode === 'rail') {
      if (a.mode !== 'rail' || b.mode !== 'rail') continue;
    } else if (mode === 'road') {
      const okA = a.mode === 'road' || a.kind === 'port' || a.kind === 'airport';
      const okB = b.mode === 'road' || b.kind === 'port' || b.kind === 'airport';
      if (!okA || !okB) continue;
    }
    // フェリー航路のリンクは -(2 + 系統番号) で印をつけ、配分時に乗船客を数える
    const le = tr.ferry ? -(2 + (parseInt(String(tr.ferry).slice(1), 10) || 0)) : -1;
    adjTo[u].push(v); adjTime[u].push(tr.timeMin); adjEdge[u].push(le); adjFlags[u].push(FLAG_TRANSFER);
    adjTo[v].push(u); adjTime[v].push(tr.timeMin); adjEdge[v].push(le); adjFlags[v].push(FLAG_TRANSFER);
  }

  return { adjTo, adjTime, adjEdge, adjFlags };
}

const sharedHeap = new IntMinHeap(512);

// O(1) スタンプ消去式の再利用スクラッチバッファ（全国 1 万ノードでも 1 起点あたり確保ゼロ・fill(Infinity) ゼロ）
let scratchCap = 0;
let sDist = null;
let sPrevNode = null;
let sPrevEdge = null;
let sTransfers = null;
let sShink = null;
let sStamp = null;
let sOrder = null;
let sPos = null;
let curStamp = 0;

function ensureScratch(N) {
  if (N <= scratchCap) return;
  const nextCap = Math.max(256, N * 2);
  sDist = new Float64Array(nextCap);
  sPrevNode = new Int32Array(nextCap);
  sPrevEdge = new Int32Array(nextCap);
  sTransfers = new Uint16Array(nextCap);
  sShink = new Uint8Array(nextCap);
  sStamp = new Int32Array(nextCap);
  sOrder = new Int32Array(nextCap);
  sPos = new Int32Array(nextCap);
  scratchCap = nextCap;
  curStamp = 0;
}

class SparseTree {
  constructor(startIdx, order, dists, prevNode, prevPos, prevEdge, transfers, usesShinkansen) {
    this.startIdx = startIdx;
    this.order = order;
    this.orderLen = order.length;
    this.dists = dists;
    this.prevNode = prevNode;
    this.prevPos = prevPos;
    this.prevEdge = prevEdge;
    this.transfers = transfers;
    this.usesShinkansen = usesShinkansen;

    // 訪問ノード数だけ確保するオープンアドレス整数ハッシュ（O(1) 引当て・GC ゼロ）
    let sz = 8;
    const target = order.length * 2 + 2;
    while (sz < target) sz <<= 1;
    const keys = new Int32Array(sz);
    keys.fill(-1);
    const vals = new Int32Array(sz);
    const mask = sz - 1;
    for (let k = 0; k < order.length; k++) {
      const nodeIdx = order[k];
      let h = ((nodeIdx * 2654435761) >>> 0) & mask;
      while (keys[h] !== -1) h = (h + 1) & mask;
      keys[h] = nodeIdx;
      vals[h] = k;
    }
    this._htKeys = keys;
    this._htVals = vals;
    this._htMask = mask;
  }

  posOf(v) {
    const keys = this._htKeys;
    const mask = this._htMask;
    let h = ((v * 2654435761) >>> 0) & mask;
    while (true) {
      const k = keys[h];
      if (k === v) return this._htVals[h];
      if (k === -1) return -1;
      h = (h + 1) & mask;
    }
  }

  distOf(v) {
    const p = this.posOf(v);
    return p >= 0 ? this.dists[p] : Infinity;
  }
}

function runIndexedDijkstra(N, adjTo, adjTime, adjEdge, adjFlags, startIdx, maxTimeMin, maxVisited = N) {
  ensureScratch(N);
  curStamp++;
  if (curStamp >= 0x7ffffff0) {
    sStamp.fill(0);
    curStamp = 1;
  }
  const stamp = curStamp;
  let orderLen = 0;

  sStamp[startIdx] = stamp;
  sDist[startIdx] = 0;
  sPrevNode[startIdx] = -1;
  sPrevEdge[startIdx] = -1;
  sTransfers[startIdx] = 0;
  sShink[startIdx] = 0;

  sharedHeap.clear();
  sharedHeap.push(0, startIdx);

  while (sharedHeap.size > 0) {
    const d = sharedHeap.keys[0];
    const u = sharedHeap.popVal();
    if (d > sDist[u]) continue;
    if (d > maxTimeMin) break;
    sPos[u] = orderLen;
    sOrder[orderLen++] = u;
    if (orderLen >= maxVisited) break;

    const nbTo = adjTo[u];
    const nbTime = adjTime[u];
    const nbEdge = adjEdge[u];
    const nbFlags = adjFlags[u];
    const uTr = sTransfers[u];
    const uSh = sShink[u];
    const len = nbTo.length;
    for (let i = 0; i < len; i++) {
      const nd = d + nbTime[i];
      if (nd > maxTimeMin) continue;
      const v = nbTo[i];
      if (sStamp[v] !== stamp || nd < sDist[v]) {
        sStamp[v] = stamp;
        sDist[v] = nd;
        sPrevNode[v] = u;
        sPrevEdge[v] = nbEdge[i];
        const fl = nbFlags[i];
        sTransfers[v] = uTr + (fl & FLAG_TRANSFER);
        sShink[v] = uSh | ((fl & FLAG_SHINKANSEN) ? 1 : 0);
        sharedHeap.push(nd, v);
      }
    }
  }

  // 訪問ノード数（orderLen）ぶんだけコンパクトにパックして返す
  const order = new Int32Array(orderLen);
  const dists = new Float32Array(orderLen);
  const prevNode = new Int32Array(orderLen);
  const prevPos = new Int32Array(orderLen);
  const prevEdge = new Int32Array(orderLen);
  const transfers = new Uint16Array(orderLen);
  const usesShinkansen = new Uint8Array(orderLen);

  for (let k = 0; k < orderLen; k++) {
    const u = sOrder[k];
    order[k] = u;
    dists[k] = sDist[u];
    const pn = sPrevNode[u];
    prevNode[k] = pn;
    prevPos[k] = pn >= 0 ? sPos[pn] : -1;
    prevEdge[k] = sPrevEdge[u];
    transfers[k] = sTransfers[u];
    usesShinkansen[k] = sShink[u];
  }

  return new SparseTree(startIdx, order, dists, prevNode, prevPos, prevEdge, transfers, usesShinkansen);
}

// 大規模ネットワーク（全国数百〜数万ノード）用の広域ハブ選定：新幹線駅・空港・港＋主要上位駅
function selectBackboneHubs(accessNodes, limit = 180) {
  const hubs = new Set();
  const cands = [];
  for (let i = 0; i < accessNodes.length; i++) {
    const n = accessNodes[i];
    if (n.kind === 'shinkansen_station' || n.kind === 'airport' || n.kind === 'port') {
      hubs.add(n.id);
    } else if (n.kind === 'station' || n.kind === 'ic') {
      cands.push(n);
    }
  }
  if (cands.length > 0 && hubs.size < limit) {
    cands.sort((a, b) => (b.ridership || 0) - (a.ridership || 0) || (b.capacity || 0) - (a.capacity || 0));
    const take = Math.min(cands.length, limit - hubs.size);
    for (let i = 0; i < take; i++) hubs.add(cands[i].id);
  }
  return hubs;
}

// 全アクセス拠点ノードを起点としたモード別最短所要時間木を算出する（フレーム分割対応ステッパー）
// 拠点数が 180 を超える広域・全国規模では 2 階層打ち切りを自動適用し O(M^2) を回避
export function createNetworkStepper(graph, { maxTimeMin = 240 } = {}) {
  updateEdgeEffectiveTimes(graph);
  const accessNodes = getAccessNodes(graph);

  const idxToNode = [];
  const nodeToIdx = new Map();
  for (const n of graph.nodes.values()) {
    nodeToIdx.set(n.id, idxToNode.length);
    idxToNode.push(n);
  }
  const idxToEdge = [];
  for (const e of graph.edges.values()) {
    idxToEdge.push(e);
  }
  const N = idxToNode.length;
  const largeScale = accessNodes.length > 180;
  const ultraLarge = accessNodes.length > 1000;
  const backboneHubs = largeScale ? selectBackboneHubs(accessNodes, ultraLarge ? 120 : 180) : null;

  const modes = ['multimodal', 'rail', 'road'];
  const byMode = { multimodal: new Map(), rail: new Map(), road: new Map() };
  const adjByMode = {};
  let modeIdx = 0;
  let nodeCursor = 0;
  let result = null;

  function buildResult() {
    const indexed = { N, idxToNode, nodeToIdx, idxToEdge, byMode, largeScale };

    function travelTime(mode, fromId, toId) {
      if (fromId === toId) return 0;
      const u = nodeToIdx.get(fromId);
      const v = nodeToIdx.get(toId);
      if (u === undefined || v === undefined) return Infinity;
      const tree = byMode[mode]?.get(u);
      if (!tree) return Infinity;
      return tree.distOf(v);
    }

    // 最短経路のエッジID・通過ノードID列を復元する
    function reconstructPath(mode, fromId, toId) {
      if (fromId === toId) return { edgeIds: [], nodeIds: [fromId], transfers: 0, usesShinkansen: false };
      const u = nodeToIdx.get(fromId);
      const v = nodeToIdx.get(toId);
      if (u === undefined || v === undefined) return null;
      const tree = byMode[mode]?.get(u);
      if (!tree) return null;
      const targetPos = tree.posOf(v);
      if (targetPos < 0) return null;

      const edgeIds = [];
      const nodeIds = [toId];
      let curPos = targetPos;
      let guard = 0;
      while (curPos > 0 && guard++ < 500) {
        const pPos = tree.prevPos[curPos];
        if (pPos < 0) return null;
        const pEdge = tree.prevEdge[curPos];
        if (pEdge >= 0) edgeIds.push(idxToEdge[pEdge].id);
        curPos = pPos;
        nodeIds.push(idxToNode[tree.order[curPos]].id);
      }
      if (tree.order[curPos] !== u) return null;
      edgeIds.reverse();
      nodeIds.reverse();
      return {
        edgeIds,
        nodeIds,
        transfers: tree.transfers[targetPos],
        usesShinkansen: tree.usesShinkansen[targetPos] !== 0,
      };
    }

    // 任意のノードからのスパース最短時間木（公共サービスの到達圏など）
    function sparseTreeFrom(mode, nodeId, maxMin = maxTimeMin) {
      const s = nodeToIdx.get(nodeId);
      if (s === undefined) return null;
      const pre = byMode[mode]?.get(s);
      if (pre) return pre;
      const a = adjByMode[mode];
      if (!a) return null;
      return runIndexedDijkstra(N, a.adjTo, a.adjTime, a.adjEdge, a.adjFlags, s, maxMin);
    }

    // 互換 API：密配列 Float64Array(N) での所要時間取得
    function treeFrom(mode, nodeId, maxMin = maxTimeMin) {
      const st = sparseTreeFrom(mode, nodeId, maxMin);
      if (!st) return null;
      const dense = new Float64Array(N);
      dense.fill(Infinity);
      for (let k = 0; k < st.orderLen; k++) dense[st.order[k]] = st.dists[k];
      return dense;
    }

    return { accessNodes, indexed, travelTime, reconstructPath, sparseTreeFrom, treeFrom };
  }

  function stepChunk(budgetMs = Infinity) {
    if (result) return { done: true, result };
    const t0 = budgetMs < Infinity && typeof performance !== 'undefined' ? performance.now() : 0;
    let processed = 0;
    while (modeIdx < modes.length) {
      const mode = modes[modeIdx];
      let adj = adjByMode[mode];
      if (!adj) {
        adj = buildIndexedAdjacency(graph, mode, idxToNode, nodeToIdx, idxToEdge);
        adjByMode[mode] = adj;
      }
      const { adjTo, adjTime, adjEdge, adjFlags } = adj;
      const modeMap = byMode[mode];
      while (nodeCursor < accessNodes.length) {
        const node = accessNodes[nodeCursor++];
        if (mode === 'rail' && node.mode !== 'rail') continue;
        if (mode === 'road' && node.mode !== 'road' && node.kind !== 'port' && node.kind !== 'airport') continue;
        const sIdx = nodeToIdx.get(node.id);
        if (sIdx === undefined) continue;
        let tLim = maxTimeMin;
        let vLim = N;
        if (largeScale) {
          if (backboneHubs.has(node.id)) {
            tLim = Math.max(maxTimeMin, ultraLarge ? 360 : 420);
            vLim = Math.min(N, ultraLarge ? 650 : 1400);
          } else {
            tLim = Math.min(maxTimeMin, ultraLarge ? 90 : 115);
            vLim = ultraLarge ? 100 : 260;
          }
        }
        modeMap.set(sIdx, runIndexedDijkstra(N, adjTo, adjTime, adjEdge, adjFlags, sIdx, tLim, vLim));
        processed++;
        if (budgetMs < Infinity && (processed & 15) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }
      modeIdx++;
      nodeCursor = 0;
      if (budgetMs < Infinity && processed > 0 && performance.now() - t0 >= budgetMs) {
        return { done: false, result: null };
      }
    }
    result = buildResult();
    return { done: true, result };
  }

  return { stepChunk };
}

export function computeNetworkState(graph, opts = {}) {
  return createNetworkStepper(graph, opts).stepChunk(Infinity).result;
}
