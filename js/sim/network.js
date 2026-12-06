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

// BPR 型混雑関数で各エッジの実効所要時間（分）を更新する
// t = t0 * (1 + alpha * (flow / cap)^beta)
export function updateEdgeEffectiveTimes(graph, { alpha = 0.15, beta = 4, maxRatio = 3.0 } = {}) {
  for (const edge of graph.edges.values()) {
    const t0 = Number.isFinite(edge.freeFlowTimeMin) && edge.freeFlowTimeMin > 0
      ? edge.freeFlowTimeMin
      : (edge.lengthKm / Math.max(10, edge.designSpeedKmh || 40)) * 60;
    const ratio = Math.max(0, Math.min(maxRatio, Number.isFinite(edge.congestion) ? edge.congestion : 0));
    edge.effectiveTimeMin = t0 * (1 + alpha * Math.pow(ratio, beta));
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

// 全アクセス拠点ノードを起点としたモード別最短所要時間行列を算出する
export function computeNetworkState(graph, { maxTimeMin = 240 } = {}) {
  updateEdgeEffectiveTimes(graph);
  const accessNodes = getAccessNodes(graph);

  const modes = ['multimodal', 'rail', 'road'];
  const matrices = { multimodal: new Map(), rail: new Map(), road: new Map() };
  const trees = { multimodal: new Map(), rail: new Map(), road: new Map() };

  for (const mode of modes) {
    const adj = buildAdjacency(graph, mode);
    for (const node of accessNodes) {
      if (mode === 'rail' && node.mode !== 'rail') continue;
      if (mode === 'road' && node.mode !== 'road' && node.kind !== 'port' && node.kind !== 'airport') continue;
      const res = runDijkstra(adj, node.id, maxTimeMin);
      matrices[mode].set(node.id, res.dist);
      trees[mode].set(node.id, res.prev);
    }
  }

  function travelTime(mode, fromId, toId) {
    if (fromId === toId) return 0;
    const row = matrices[mode]?.get(fromId);
    if (!row) return Infinity;
    const t = row.get(toId);
    return t === undefined ? Infinity : t;
  }

  // 最短経路のエッジID・通過ノードID列を復元する
  function reconstructPath(mode, fromId, toId) {
    if (fromId === toId) return { edgeIds: [], nodeIds: [fromId], transfers: 0, usesShinkansen: false };
    const prev = trees[mode]?.get(fromId);
    if (!prev || !prev.has(toId)) return null;
    const edgeIds = [];
    const nodeIds = [toId];
    let transfers = 0;
    let usesShinkansen = false;
    let cur = toId;
    let guard = 0;
    while (cur !== fromId && guard++ < 500) {
      const step = prev.get(cur);
      if (!step) return null;
      if (step.edgeId) {
        edgeIds.push(step.edgeId);
        if (step.kind === 'shinkansen') usesShinkansen = true;
      }
      if (step.transfer) transfers++;
      cur = step.from;
      nodeIds.push(cur);
    }
    if (cur !== fromId) return null;
    edgeIds.reverse();
    nodeIds.reverse();
    return { edgeIds, nodeIds, transfers, usesShinkansen };
  }

  return {
    accessNodes,
    matrices,
    trees,
    travelTime,
    reconstructPath,
  };
}
