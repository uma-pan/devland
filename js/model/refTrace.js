// 現実の国道・高速道路・鉄道路線（国土地理院ベクトルタイル等）をローカルグラフ化し、
// 沿線スナップおよび 2 点間の自動トレース（A* 最短経路＋簡略化）を行う純粋モジュール
import { toXY, toLL, minRadiusKm } from '../geo.js';

const bucketKey = (bx, by) => (bx + 1048576) * 2097152 + (by + 1048576);

function segProjXY(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = 0;
  if (l2 > 1e-12) {
    t = ((px - ax) * dx + (py - ay) * dy) / l2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  const ex = px - qx;
  const ey = py - qy;
  return { x: qx, y: qy, t, d2: ex * ex + ey * ey };
}

// 軽量バイナリ最小ヒープ（A* 探索用）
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
    const topV = vals[0];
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
    return topV;
  }
}

// Douglas-Peucker ポリライン簡略化（XY km 座標列）
export function simplifyXY(pts, tolKm = 0.014) {
  if (pts.length <= 2 || tolKm <= 0) return pts.slice();
  const tol2 = tolKm * tolKm;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];

  while (stack.length) {
    const [i0, i1] = stack.pop();
    if (i1 <= i0 + 1) continue;
    const a = pts[i0], b = pts[i1];
    let maxD2 = -1;
    let maxIdx = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const p = pts[i];
      const d2 = segProjXY(p[0], p[1], a[0], a[1], b[0], b[1]).d2;
      if (d2 > maxD2) { maxD2 = d2; maxIdx = i; }
    }
    if (maxD2 > tol2 && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([i0, maxIdx], [maxIdx, i1]);
    }
  }

  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

// 地理院ベクトルタイル属性から分かりやすい路線ラベルを生成
export function refFeatureLabel(props = {}) {
  if (!props) return '現実路線';
  if (props.vt_motorway === 1 || props.vt_rdctg === '高速自動車国道等') return '高速道路';
  if (props.vt_rdctg === '国道') return '国道';
  if (props.vt_rdctg === '主要道路') return '主要国道';
  if (props.vt_rdctg === '都道府県道') return '都道府県道';
  if (props.vt_rtcode === 'JR') return 'JR線';
  if (props.vt_rtcode === '地下鉄') return '地下鉄';
  if (props.vt_rtcode) return `鉄道(${props.vt_rtcode})`;
  if (props.refLabel) return props.refLabel;
  return '現実路線';
}

// 画面内の現実路線フィーチャ群（LineString / MultiLineString）を空間結合してローカルグラフを構築する
export function buildRefGraph(features = [], { mergeKm = 0.04 } = {}) {
  const nodes = []; // [{ id, x, y }]
  const adj = [];   // adj[nodeId] = [{ to, edgeId, len }]
  const edges = []; // [{ id, a, b, len, label, alive }]

  const cellKm = Math.max(0.02, mergeKm);
  const invCell = 1 / cellKm;
  const merge2 = mergeKm * mergeKm;
  const nodeBuckets = new Map();
  const edgePairSet = new Set();

  const getOrCreateNode = (x, y) => {
    const bx0 = Math.floor(x * invCell);
    const by0 = Math.floor(y * invCell);
    let bestId = -1;
    let bestD2 = merge2;
    for (let bx = bx0 - 1; bx <= bx0 + 1; bx++) {
      for (let by = by0 - 1; by <= by0 + 1; by++) {
        const arr = nodeBuckets.get(bucketKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const nid = arr[i];
          const n = nodes[nid];
          const dx = n.x - x, dy = n.y - y;
          const d2 = dx * dx + dy * dy;
          if (d2 <= bestD2) { bestD2 = d2; bestId = nid; }
        }
      }
    }
    if (bestId !== -1) return bestId;
    const id = nodes.length;
    nodes.push({ id, x, y });
    adj.push([]);
    const k = bucketKey(bx0, by0);
    let arr = nodeBuckets.get(k);
    if (!arr) { arr = []; nodeBuckets.set(k, arr); }
    arr.push(id);
    return id;
  };

  const addEdge = (a, b, label) => {
    if (a === b) return -1;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const pk = lo * 1048576 + hi;
    if (edgePairSet.has(pk)) return -1;
    const na = nodes[a], nb = nodes[b];
    const len = Math.hypot(nb.x - na.x, nb.y - na.y);
    if (len < 1e-4) return -1;
    edgePairSet.add(pk);
    const id = edges.length;
    edges.push({ id, a, b, len, label, alive: true });
    adj[a].push({ to: b, edgeId: id, len });
    adj[b].push({ to: a, edgeId: id, len });
    return id;
  };

  const ingestLine = (coords, label) => {
    if (!coords || coords.length < 2) return;
    let prevId = -1;
    for (let i = 0; i < coords.length; i++) {
      const pt = coords[i];
      if (!pt || pt.length < 2) continue;
      const [x, y] = toXY(pt);
      const nid = getOrCreateNode(x, y);
      if (prevId !== -1 && nid !== prevId) {
        addEdge(prevId, nid, label);
      }
      prevId = nid;
    }
  };

  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const g = f?.geometry;
    if (!g) continue;
    const label = refFeatureLabel(f.properties);
    if (g.type === 'LineString') {
      ingestLine(g.coordinates, label);
    } else if (g.type === 'MultiLineString') {
      for (let j = 0; j < g.coordinates.length; j++) {
        ingestLine(g.coordinates[j], label);
      }
    }
  }

  // 空間インデックス（エッジ検索用）
  const edgeCellKm = Math.max(0.18, mergeKm * 4);
  const invEdgeCell = 1 / edgeCellKm;
  const edgeBuckets = new Map();
  const indexEdge = (eid) => {
    const e = edges[eid];
    if (!e || !e.alive) return;
    const na = nodes[e.a], nb = nodes[e.b];
    const x0 = Math.floor(Math.min(na.x, nb.x) * invEdgeCell);
    const x1 = Math.floor(Math.max(na.x, nb.x) * invEdgeCell);
    const y0 = Math.floor(Math.min(na.y, nb.y) * invEdgeCell);
    const y1 = Math.floor(Math.max(na.y, nb.y) * invEdgeCell);
    for (let bx = x0; bx <= x1; bx++) {
      for (let by = y0; by <= y1; by++) {
        const k = bucketKey(bx, by);
        let arr = edgeBuckets.get(k);
        if (!arr) { arr = []; edgeBuckets.set(k, arr); }
        arr.push(eid);
      }
    }
  };
  for (let i = 0; i < edges.length; i++) indexEdge(i);

  // 1. 交差点（X字・T字で頂点を共有せずに交差している2線分）を自動分割してノード共有させる
  const segCross = (ax, ay, bx, by, cx, cy, dx, dy) => {
    const rX = bx - ax, rY = by - ay;
    const sX = dx - cx, sY = dy - cy;
    const denom = rX * sY - rY * sX;
    if (Math.abs(denom) < 1e-10) return null;
    const qpX = cx - ax, qpY = cy - ay;
    const t = (qpX * sY - qpY * sX) / denom;
    const u = (qpX * rY - qpY * rX) / denom;
    if (t > 0.015 && t < 0.985 && u > 0.015 && u < 0.985) {
      return { t, u, x: ax + t * rX, y: ay + t * rY };
    }
    return null;
  };

  const origEdgeCount = edges.length;
  const edgeSplits = new Map(); // eid -> [{ t, nid }]
  const checkedPairs = new Set();
  for (let eid1 = 0; eid1 < origEdgeCount; eid1++) {
    const e1 = edges[eid1];
    if (!e1 || !e1.alive) continue;
    const a1 = nodes[e1.a], b1 = nodes[e1.b];
    const minX = Math.min(a1.x, b1.x), maxX = Math.max(a1.x, b1.x);
    const minY = Math.min(a1.y, b1.y), maxY = Math.max(a1.y, b1.y);
    const bx0 = Math.floor(minX * invEdgeCell);
    const bx1 = Math.floor(maxX * invEdgeCell);
    const by0 = Math.floor(minY * invEdgeCell);
    const by1 = Math.floor(maxY * invEdgeCell);
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const arr = edgeBuckets.get(bucketKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const eid2 = arr[i];
          if (eid2 <= eid1 || eid2 >= origEdgeCount) continue;
          const e2 = edges[eid2];
          if (!e2 || !e2.alive) continue;
          if (e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b) continue;
          const pairKey = eid1 * 1048576 + eid2;
          if (checkedPairs.has(pairKey)) continue;
          checkedPairs.add(pairKey);
          const a2 = nodes[e2.a], b2 = nodes[e2.b];
          if (Math.max(a2.x, b2.x) < minX || Math.min(a2.x, b2.x) > maxX ||
              Math.max(a2.y, b2.y) < minY || Math.min(a2.y, b2.y) > maxY) continue;
          const hit = segCross(a1.x, a1.y, b1.x, b1.y, a2.x, a2.y, b2.x, b2.y);
          if (!hit) continue;
          const nid = getOrCreateNode(hit.x, hit.y);
          let s1 = edgeSplits.get(eid1);
          if (!s1) { s1 = []; edgeSplits.set(eid1, s1); }
          s1.push({ t: hit.t, nid });
          let s2 = edgeSplits.get(eid2);
          if (!s2) { s2 = []; edgeSplits.set(eid2, s2); }
          s2.push({ t: hit.u, nid });
        }
      }
    }
  }

  for (const [eid, list] of edgeSplits) {
    const e = edges[eid];
    if (!e || !e.alive || !list.length) continue;
    list.sort((p, q) => p.t - q.t);
    e.alive = false;
    adj[e.a] = adj[e.a].filter((it) => it.edgeId !== e.id);
    adj[e.b] = adj[e.b].filter((it) => it.edgeId !== e.id);
    let prev = e.a;
    for (let i = 0; i < list.length; i++) {
      const next = list[i].nid;
      if (next !== prev) {
        const idNew = addEdge(prev, next, e.label);
        if (idNew !== -1) indexEdge(idNew);
        prev = next;
      }
    }
    if (prev !== e.b) {
      const idNew = addEdge(prev, e.b, e.label);
      if (idNew !== -1) indexEdge(idNew);
    }
  }

  // 2. T字合流・交差点付近のわずかな隙間・タイル境界の途切れを自動接続（次数1端点を近傍エッジへ接続）
  const stitchR = Math.max(mergeKm * 2.6, 0.055);
  const stitchR2 = stitchR * stitchR;
  const origNodeCount = nodes.length;
  for (let nid = 0; nid < origNodeCount; nid++) {
    if (adj[nid].length !== 1) continue;
    const n = nodes[nid];
    const ownEdgeId = adj[nid][0].edgeId;
    const bx0 = Math.floor((n.x - stitchR) * invEdgeCell);
    const bx1 = Math.floor((n.x + stitchR) * invEdgeCell);
    const by0 = Math.floor((n.y - stitchR) * invEdgeCell);
    const by1 = Math.floor((n.y + stitchR) * invEdgeCell);

    let bestHit = null;
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const arr = edgeBuckets.get(bucketKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const eid = arr[i];
          if (eid === ownEdgeId) continue;
          const e = edges[eid];
          if (!e.alive || e.a === nid || e.b === nid) continue;
          const na = nodes[e.a], nb = nodes[e.b];
          const proj = segProjXY(n.x, n.y, na.x, na.y, nb.x, nb.y);
          if (proj.d2 <= stitchR2 && (!bestHit || proj.d2 < bestHit.d2)) {
            bestHit = { eid, proj, d2: proj.d2 };
          }
        }
      }
    }

    if (bestHit) {
      const e = edges[bestHit.eid];
      const { t, x, y } = bestHit.proj;
      if (t < 0.08) {
        const idNew = addEdge(nid, e.a, e.label);
        if (idNew !== -1) indexEdge(idNew);
      } else if (t > 0.92) {
        const idNew = addEdge(nid, e.b, e.label);
        if (idNew !== -1) indexEdge(idNew);
      } else {
        // 中間ノードを作って既存エッジを2分割し、T字接続を完成させる
        const midId = nodes.length;
        nodes.push({ id: midId, x, y });
        adj.push([]);
        e.alive = false;
        adj[e.a] = adj[e.a].filter((it) => it.edgeId !== e.id);
        adj[e.b] = adj[e.b].filter((it) => it.edgeId !== e.id);
        const e1 = addEdge(e.a, midId, e.label);
        const e2 = addEdge(midId, e.b, e.label);
        const e3 = addEdge(nid, midId, e.label);
        if (e1 !== -1) indexEdge(e1);
        if (e2 !== -1) indexEdge(e2);
        if (e3 !== -1) indexEdge(e3);
      }
    }
  }

  return {
    nodes,
    edges,
    adj,
    edgeBuckets,
    invEdgeCell,
    size: edges.length,
  };
}

// 指定座標に近い現実路線エッジ候補を距離順に最大 limit 件返す（交差点付近で複数路線を拾う用）
function snapCandidatesToRefGraph(refGraph, ll, maxDistKm = 0.25, limit = 4) {
  if (!refGraph || !refGraph.size) return [];
  const [px, py] = toXY(ll);
  const { nodes, edges, edgeBuckets, invEdgeCell } = refGraph;
  const bx0 = Math.floor((px - maxDistKm) * invEdgeCell);
  const bx1 = Math.floor((px + maxDistKm) * invEdgeCell);
  const by0 = Math.floor((py - maxDistKm) * invEdgeCell);
  const by1 = Math.floor((py + maxDistKm) * invEdgeCell);
  const maxD2 = maxDistKm * maxDistKm;

  const seen = new Set();
  const hits = [];
  for (let bx = bx0; bx <= bx1; bx++) {
    for (let by = by0; by <= by1; by++) {
      const arr = edgeBuckets.get(bucketKey(bx, by));
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const eid = arr[i];
        if (seen.has(eid)) continue;
        seen.add(eid);
        const e = edges[eid];
        if (!e || !e.alive) continue;
        const na = nodes[e.a], nb = nodes[e.b];
        const proj = segProjXY(px, py, na.x, na.y, nb.x, nb.y);
        if (proj.d2 <= maxD2) {
          hits.push({ edge: e, proj, d2: proj.d2 });
        }
      }
    }
  }
  if (!hits.length) return [];
  hits.sort((a, b) => a.d2 - b.d2);
  return hits.slice(0, limit).map(({ edge, proj, d2 }) => {
    const na = nodes[edge.a], nb = nodes[edge.b];
    const dx = nb.x - na.x, dy = nb.y - na.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      edge,
      xy: [proj.x, proj.y],
      ll: toLL([proj.x, proj.y]),
      t: proj.t,
      distKm: Math.sqrt(d2),
      heading: [dx / len, dy / len],
      label: edge.label,
    };
  });
}

// 指定座標に最も近い現実路線上の点・方向・路線ラベルを返す
export function snapToRefGraph(refGraph, ll, maxDistKm = 0.25) {
  const cands = snapCandidatesToRefGraph(refGraph, ll, maxDistKm, 1);
  return cands.length ? cands[0] : null;
}

// 2点間を現実路線グラフに沿って A* 最短経路でトレースし、簡略化されたジオメトリを返す
export function traceRefPath(
  refGraph,
  startLL,
  endLL,
  { maxSnapKm = 0.35, maxDetourRatio = 3.2, simplifyKm = 0.014, maxExplored = 8000 } = {},
) {
  if (!refGraph || !refGraph.size) return null;
  const sCands = snapCandidatesToRefGraph(refGraph, startLL, maxSnapKm, 4);
  const eCands = snapCandidatesToRefGraph(refGraph, endLL, maxSnapKm, 4);
  if (!sCands.length || !eCands.length) return null;

  const sPrimary = sCands[0];
  const ePrimary = eCands[0];
  const straightKm = Math.hypot(ePrimary.xy[0] - sPrimary.xy[0], ePrimary.xy[1] - sPrimary.xy[1]);
  if (straightKm < 0.015) return null;

  let rawXY = null;
  let chosenStart = sPrimary;
  let chosenEnd = ePrimary;

  // 同一エッジ上の2点があれば直接その区間を返す
  for (let i = 0; i < sCands.length && !rawXY; i++) {
    for (let j = 0; j < eCands.length; j++) {
      if (sCands[i].edge.id === eCands[j].edge.id) {
        chosenStart = sCands[i];
        chosenEnd = eCands[j];
        rawXY = [chosenStart.xy, chosenEnd.xy];
        break;
      }
    }
  }

  if (!rawXY) {
    const { nodes, adj } = refGraph;
    const N = nodes.length;
    const GOAL_ID = N; // 仮想ゴールノードID
    const maxCost = Math.max(1.5, straightKm * maxDetourRatio + 0.9);

    const gScore = new Float64Array(N + 1);
    gScore.fill(Infinity);
    const parent = new Int32Array(N + 1);
    parent.fill(-1);
    const startCandOf = new Int16Array(N + 1);
    startCandOf.fill(-1);
    const closed = new Uint8Array(N + 1);

    const heap = new MinHeap();
    const [ex0, ey0] = ePrimary.xy;

    // 始点側候補エッジすべてから A* を展開（交差点付近の分断・側道対策。オフロード距離に2.5倍ペナルティを掛け、近傍の正規エッジを優先）
    for (let i = 0; i < sCands.length; i++) {
      const sc = sCands[i];
      const [sx, sy] = sc.xy;
      const se = sc.edge;
      const sA = nodes[se.a], sB = nodes[se.b];
      const dSA = sc.distKm * 2.5 + Math.hypot(sx - sA.x, sy - sA.y);
      const dSB = sc.distKm * 2.5 + Math.hypot(sx - sB.x, sy - sB.y);
      if (dSA < gScore[se.a]) {
        gScore[se.a] = dSA;
        startCandOf[se.a] = i;
        heap.push(dSA + Math.hypot(ex0 - sA.x, ey0 - sA.y), se.a);
      }
      if (dSB < gScore[se.b]) {
        gScore[se.b] = dSB;
        startCandOf[se.b] = i;
        heap.push(dSB + Math.hypot(ex0 - sB.x, ey0 - sB.y), se.b);
      }
    }

    // 終点側候補エッジの端点マップを構築
    const goalTransitions = new Map(); // nodeId -> [{ candIdx, dist }]
    const addGoalTrans = (nid, candIdx, dist) => {
      let arr = goalTransitions.get(nid);
      if (!arr) { arr = []; goalTransitions.set(nid, arr); }
      arr.push({ candIdx, dist });
    };
    for (let j = 0; j < eCands.length; j++) {
      const ec = eCands[j];
      const [ex, ey] = ec.xy;
      const ee = ec.edge;
      const eA = nodes[ee.a], eB = nodes[ee.b];
      addGoalTrans(ee.a, j, ec.distKm * 2.5 + Math.hypot(ex - eA.x, ey - eA.y));
      addGoalTrans(ee.b, j, ec.distKm * 2.5 + Math.hypot(ex - eB.x, ey - eB.y));
    }

    let explored = 0;
    let found = false;
    let winningGoalCand = 0;

    while (heap.size > 0 && explored < maxExplored) {
      const u = heap.pop();
      if (closed[u]) continue;
      closed[u] = 1;
      explored++;

      if (u === GOAL_ID) {
        found = true;
        break;
      }

      const gu = gScore[u];
      if (gu > maxCost) continue;

      const gList = goalTransitions.get(u);
      if (gList) {
        for (let k = 0; k < gList.length; k++) {
          const gt = gList[k];
          const ng = gu + gt.dist;
          if (ng < gScore[GOAL_ID] && ng <= maxCost) {
            gScore[GOAL_ID] = ng;
            parent[GOAL_ID] = u;
            winningGoalCand = gt.candIdx;
            heap.push(ng, GOAL_ID);
          }
        }
      }

      const list = adj[u];
      for (let i = 0; i < list.length; i++) {
        const nb = list[i];
        const v = nb.to;
        if (closed[v]) continue;
        const ng = gu + nb.len;
        if (ng < gScore[v] && ng <= maxCost) {
          gScore[v] = ng;
          parent[v] = u;
          const nv = nodes[v];
          heap.push(ng + Math.hypot(ex0 - nv.x, ey0 - nv.y), v);
        }
      }
    }

    if (!found) return null;

    // 経路復元
    const midIds = [];
    let cur = parent[GOAL_ID];
    while (cur !== -1) {
      midIds.push(cur);
      cur = parent[cur];
    }
    midIds.reverse();

    const firstNodeId = midIds[0];
    const startIdx = firstNodeId !== undefined && startCandOf[firstNodeId] >= 0 ? startCandOf[firstNodeId] : 0;
    chosenStart = sCands[startIdx];
    chosenEnd = eCands[winningGoalCand] || ePrimary;

    rawXY = [chosenStart.xy];
    for (let i = 0; i < midIds.length; i++) {
      const n = nodes[midIds[i]];
      const prev = rawXY[rawXY.length - 1];
      if (Math.hypot(n.x - prev[0], n.y - prev[1]) > 0.004) {
        rawXY.push([n.x, n.y]);
      }
    }
    const last = rawXY[rawXY.length - 1];
    if (Math.hypot(chosenEnd.xy[0] - last[0], chosenEnd.xy[1] - last[1]) > 0.004) {
      rawXY.push(chosenEnd.xy);
    }
  }

  if (!rawXY || rawXY.length < 2) return null;

  // 始点・終点は要求座標（スナップ済み）に一致させつつ中間頂点を簡略化
  const simpXY = simplifyXY(rawXY, simplifyKm);
  const path = simpXY.map((p) => toLL(p));
  path[0] = [startLL[0], startLL[1]];

  const pPrev = simpXY[simpXY.length - 2];
  const pLast = simpXY[simpXY.length - 1];
  const hdx = pLast[0] - pPrev[0];
  const hdy = pLast[1] - pPrev[1];
  const hlen = Math.hypot(hdx, hdy) || 1;

  return {
    path,
    arcPath: path,
    radiusKm: minRadiusKm(path, 0.15),
    heading: [hdx / hlen, hdy / hlen],
    traced: true,
    refLabel: chosenEnd.label || chosenStart.label || '現実路線',
    endLL: chosenEnd.ll,
  };
}
