// インフラグラフの BPR 混雑実効所要時間計算と、拠点 Node 単位のモード別 Dijkstra 最短経路探索
import { INFRA_NODES } from '../config/constants.js';

// 軽量バイナリ最小ヒープ（Dijkstra 用）
class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(key, val) {
    const a = this.a;
    a.push([key, val]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    if (!a.length) return null;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && a[l][0] < a[s][0]) s = l;
        if (r < n && a[r][0] < a[s][0]) s = r;
        if (s === i) break;
        [a[i], a[s]] = [a[s], a[i]];
        i = s;
      }
    }
    return top;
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
      // 主要幹線（arterial）に接続する交差点のみ直接アクセス拠点とする（高速道路の単なる中間点は除外）
      const inc = graph.edgesOf(node.id);
      if (inc.some((e) => e.kind === 'arterial')) out.push(node);
    }
  }
  return out;
}

// モード別の重み付き隣接リストを構築する
// mode: 'multimodal' | 'rail' | 'road'
export function buildAdjacency(graph, mode = 'multimodal') {
  /** @type {Map<string, Array<{ to: string, timeMin: number, edgeId: string|null, kind: string, transfer: boolean }>>} */
  const adj = new Map();
  for (const id of graph.nodes.keys()) adj.set(id, []);

  for (const edge of graph.edges.values()) {
    if (mode === 'rail' && edge.mode !== 'rail') continue;
    if (mode === 'road' && edge.mode !== 'road') continue;
    const t = Number.isFinite(edge.effectiveTimeMin) && edge.effectiveTimeMin > 0
      ? edge.effectiveTimeMin
      : Math.max(0.1, edge.freeFlowTimeMin || 0.1);
    adj.get(edge.from)?.push({ to: edge.to, timeMin: t, edgeId: edge.id, kind: edge.kind, transfer: false });
    adj.get(edge.to)?.push({ to: edge.from, timeMin: t, edgeId: edge.id, kind: edge.kind, transfer: false });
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
