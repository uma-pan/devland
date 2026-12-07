// 並走敷設（既存の線路・道路の隣に平行な別線を敷く）。DOM 非依存
// ・元線は駅を通り抜け、分岐点ではまっすぐ続く線へ進んで 1 本の回廊としてたどる
// ・オフセット線形は XY（km）で法線方向にずらす。カーブは同心円になり、折れ点はマイター（上限つき）
// ・新しい線は元線とは独立したエッジ（個別に改良・撤去・系統割当ができる）
import { toXY, toLL } from '../geo.js';
import { INFRA_EDGES } from '../config/constants.js';

// 線路中心間隔（m）と、1 車線の幅（m）
const TRACK_SPACING_M = { shinkansen: 4.3, default: 4.0 };
const LANE_M = 3.5;

export const PARALLEL_SPACING = [
  ['tight', '密着'],
  ['platform', 'ホーム分'],
  ['apart', '離す'],
];

function edgeHalfWidthM(kind, tracks) {
  const def = INFRA_EDGES[kind];
  if (!def) return 4;
  const n = tracks || def.defaultTracks || 1;
  if (def.mode === 'rail') {
    const sp = kind === 'shinkansen' ? TRACK_SPACING_M.shinkansen : TRACK_SPACING_M.default;
    return (n * sp) / 2;
  }
  return (n * LANE_M) / 2 + 0.75; // 路肩
}

// 元線と新線の中心線どうしの間隔（km）
export function parallelOffsetKm(srcKind, srcTracks, newKind, newTracks, spacing = 'platform') {
  const a = edgeHalfWidthM(srcKind, srcTracks);
  const b = edgeHalfWidthM(newKind, newTracks);
  const railBoth = INFRA_EDGES[srcKind]?.mode === 'rail' && INFRA_EDGES[newKind]?.mode === 'rail';
  let gap = railBoth ? 0 : 2; // 道路は中央分離・植樹帯
  if (spacing === 'platform') gap += railBoth ? 9 : 6; // 島式ホーム（約 9m）／歩道
  if (spacing === 'apart') gap += 36;
  return (a + b + gap) / 1000;
}

function cumLengths(xy) {
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  return cum;
}

// 同じモードのエッジだけを数えた次数
function modeEdgesOf(graph, nodeId, mode) {
  return graph.edgesOf(nodeId).filter((e) => e.mode === mode);
}

// エッジから前後へ、まっすぐ続く限り 1 本の回廊としてたどる
// → { xy, cum, lengthKm, edgeIds, mode, kind, tracks, nodes: [{ id, s }], edgeRanges: Map(edgeId → [s0, s1]) }
export function corridorFrom(graph, edgeId, { maxEdges = 400 } = {}) {
  const start = graph.getEdge(edgeId);
  if (!start) return null;
  const mode = start.mode;
  const seq = [{ edge: start, fwd: true }];
  const used = new Set([start.id]);
  // 前方（to 側）と後方（from 側）へ伸ばす。分岐点では、まっすぐ続く（向きの変化が 35° 未満の）線へ進む
  const dirOut = (edge, nid) => {
    const pts = edge.from === nid ? edge.xy : edge.xy.slice().reverse();
    const a = pts[0];
    const b = pts.find((q) => Math.hypot(q[0] - a[0], q[1] - a[1]) > 0.005) || pts[pts.length - 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  };
  const COS_STRAIGHT = Math.cos((35 * Math.PI) / 180);
  const extend = (edge0, nodeId, pushFn) => {
    let nid = nodeId;
    let prev = edge0;
    for (let k = 0; k < maxEdges; k++) {
      const inc = modeEdgesOf(graph, nid, mode).filter((e) => !used.has(e.id));
      if (!inc.length) break;
      // 到着方向（前のエッジを nid へ向かってたどる向き）
      const back = dirOut(prev, nid);
      const arr = [-back[0], -back[1]];
      let nxt = null;
      let bestCos = COS_STRAIGHT;
      for (const e of inc) {
        const d = dirOut(e, nid);
        const c = d[0] * arr[0] + d[1] * arr[1];
        if (c > bestCos) { bestCos = c; nxt = e; }
      }
      if (!nxt && inc.length === 1 && modeEdgesOf(graph, nid, mode).length === 2) nxt = inc[0]; // 分岐のない急カーブ
      if (!nxt) break;
      used.add(nxt.id);
      const fwd = nxt.from === nid;
      pushFn({ edge: nxt, fwd });
      nid = fwd ? nxt.to : nxt.from;
      prev = nxt;
    }
  };
  extend(start, start.to, (x) => seq.push(x));
  const back = [];
  extend(start, start.from, (x) => back.push(x));
  // 後方は start.from から外へ向かう向きで集めたので、反転して回廊の向き（start と同じ）に揃える
  const ordered = back.reverse().map(({ edge, fwd }) => ({ edge, fwd: !fwd })).concat(seq);

  const xy = [];
  const nodes = [];
  const edgeRanges = new Map();
  let s = 0;
  for (const { edge, fwd } of ordered) {
    const pts = fwd ? edge.xy : edge.xy.slice().reverse();
    const fromId = fwd ? edge.from : edge.to;
    if (!xy.length) { xy.push(pts[0]); nodes.push({ id: fromId, s: 0 }); }
    const s0 = s;
    for (let i = 1; i < pts.length; i++) {
      const last = xy[xy.length - 1];
      s += Math.hypot(pts[i][0] - last[0], pts[i][1] - last[1]);
      xy.push(pts[i]);
    }
    nodes.push({ id: fwd ? edge.to : edge.from, s });
    edgeRanges.set(edge.id, [s0, s]);
  }
  const cum = cumLengths(xy);
  return { xy, cum, lengthKm: cum[cum.length - 1], edgeIds: ordered.map((o) => o.edge.id), mode, kind: start.kind, tracks: start.tracks, nodes, edgeRanges };
}

// 点を回廊へ投影：{ s, dist, side }（side = +1 左 / -1 右、進行方向基準）
export function projectOnCorridor(cor, p) {
  let best = null;
  const { xy, cum } = cor;
  for (let i = 0; i < xy.length - 1; i++) {
    const a = xy[i], b = xy[i + 1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    const qx = a[0] + dx * t, qy = a[1] + dy * t;
    const d = Math.hypot(p[0] - qx, p[1] - qy);
    if (!best || d < best.dist) {
      const cross = dx * (p[1] - a[1]) - dy * (p[0] - a[0]);
      best = { s: cum[i] + Math.sqrt(l2) * t, dist: d, side: cross >= 0 ? 1 : -1 };
    }
  }
  return best;
}

function pointAt(xy, cum, s) {
  if (s <= 0) return xy[0];
  const L = cum[cum.length - 1];
  if (s >= L) return xy[xy.length - 1];
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1];
  const t = seg > 0 ? (s - cum[i - 1]) / seg : 0;
  return [xy[i - 1][0] + (xy[i][0] - xy[i - 1][0]) * t, xy[i - 1][1] + (xy[i][1] - xy[i - 1][1]) * t];
}

// 回廊の [s0, s1] 区間を切り出す（s0 > s1 なら逆向き）
export function slicePolyline(xy, cum, s0, s1) {
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.min(cum[cum.length - 1], Math.max(s0, s1));
  const out = [pointAt(xy, cum, lo)];
  for (let i = 0; i < xy.length; i++) if (cum[i] > lo + 1e-9 && cum[i] < hi - 1e-9) out.push(xy[i]);
  out.push(pointAt(xy, cum, hi));
  return s0 <= s1 ? out : out.reverse();
}

// 法線方向にずらす（d > 0 で進行方向の左）。折れ点はマイター、鋭角は上限で切る
export function offsetPolylineXY(xy, d) {
  const n = xy.length;
  if (n < 2) return xy.slice();
  const segN = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = xy[i + 1][0] - xy[i][0], dy = xy[i + 1][1] - xy[i][1];
    const L = Math.hypot(dx, dy) || 1;
    segN.push([-dy / L, dx / L]);
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = segN[Math.max(0, i - 1)];
    const b = segN[Math.min(n - 2, i)];
    let mx = a[0] + b[0], my = a[1] + b[1];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-6) { mx = b[0]; my = b[1]; } else { mx /= ml; my /= ml; }
    const cos = mx * b[0] + my * b[1];
    const k = 1 / Math.max(0.35, cos); // マイター長の上限（約 2.9 倍）
    out.push([xy[i][0] + mx * d * k, xy[i][1] + my * d * k]);
  }
  return out;
}

const isStation = (n) => n && (n.kind === 'station' || n.kind === 'shinkansen_station');

// 並走線の計画：{ path(ll), xy, offsetKm, side, s0, s1, stations: [{ ll, name, kind, srcId }] }
// sA / sB は回廊上の始点・終点、side は +1（左）/ -1（右）
export function planParallel(graph, cor, sA, sB, side, { kind, tracks, spacing = 'platform', stations = true } = {}) {
  if (!cor) return null;
  const s0 = Math.max(0, Math.min(cor.lengthKm, sA));
  const s1 = Math.max(0, Math.min(cor.lengthKm, sB));
  if (Math.abs(s1 - s0) < 0.02) return null;
  const off = parallelOffsetKm(cor.kind, cor.tracks, kind, tracks, spacing) * side;
  const base = slicePolyline(cor.xy, cor.cum, s0, s1);
  // オフセットは元線の向きで計算してから、敷く向き（s0→s1）へ並べ直す
  const fwdBase = s0 <= s1 ? base : base.slice().reverse();
  let xy = offsetPolylineXY(fwdBase, off);
  if (s0 > s1) xy = xy.reverse();
  const out = { path: xy.map(toLL), xy, offsetKm: Math.abs(off), side, s0, s1, stations: [] };
  if (stations && INFRA_EDGES[kind]?.mode === 'rail') {
    const lo = Math.min(s0, s1), hi = Math.max(s0, s1);
    const stKind = kind === 'shinkansen' ? 'shinkansen_station' : 'station';
    const corFwdOff = (s) => {
      // 駅位置の法線（回廊の向き基準）でずらす
      const p = pointAt(cor.xy, cor.cum, s);
      const q = pointAt(cor.xy, cor.cum, Math.min(cor.lengthKm, s + 0.01));
      const r = pointAt(cor.xy, cor.cum, Math.max(0, s - 0.01));
      const dx = q[0] - r[0], dy = q[1] - r[1];
      const L = Math.hypot(dx, dy) || 1;
      return [p[0] - (dy / L) * off, p[1] + (dx / L) * off];
    };
    for (const nd of cor.nodes) {
      if (nd.s < lo - 1e-6 || nd.s > hi + 1e-6) continue;
      const n = graph.getNode(nd.id);
      if (!isStation(n)) continue;
      out.stations.push({ ll: toLL(corFwdOff(nd.s)), name: n.name, kind: stKind, srcId: n.id, s: nd.s });
    }
  }
  return out;
}

// 新線の端を回廊のノードにそろえたいとき用：s に最も近い回廊ノード（tolKm 以内）
export function snapSToNode(cor, s, tolKm) {
  let best = null;
  for (const nd of cor.nodes) {
    const d = Math.abs(nd.s - s);
    if (d <= tolKm && (!best || d < best.d)) best = { s: nd.s, id: nd.id, d };
  }
  return best;
}


// 並走線をグラフに追加する（元線とはつながない独立したエッジ）。駅は新線のエッジ上だけに置く
// → { edge, fromNode, toNode, stations: [node], edgeIds: Set }
export function commitParallel(graph, plan, { kind, tracks = null, maxSpeedKmh = null, grade = null, withStations = true } = {}) {
  if (!plan || plan.path.length < 2) return null;
  // 端点は「同じ位置にある同モードのノード」（前に敷いた並走線の続き）だけにつなぎ、他の線（分岐線など）には吸着させない
  const mode = INFRA_EDGES[kind]?.mode;
  const endNode = (ll) => graph.findNearestNode(ll, 0.003, (n) => n.mode === mode)?.node?.id || null;
  const r = graph.addEdgePath(plan.path, kind, { tracks, maxSpeedKmh, grade, snapKm: 0, fromNodeId: endNode(plan.path[0]), toNodeId: endNode(plan.path[plan.path.length - 1]) });
  if (!r) return null;
  const onEdges = new Set([r.edge.id]);
  const stations = [];
  if (withStations) {
    for (const st of plan.stations) {
      const res = graph.placeFacilityOnEdge(st.ll, st.kind, { snapKm: 0.02, name: st.name, onEdges });
      if (!res.ok) continue;
      stations.push(res.node);
      const sp = res.splitEvent;
      if (sp?.split) {
        onEdges.delete(sp.removedEdge.id);
        for (const e of sp.newEdges) onEdges.add(e.id);
      }
    }
  }
  return { ...r, stations, edgeIds: onEdges };
}
