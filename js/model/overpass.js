// 立体交差（オーバーパス）の自動設計。
//  - 一般道どうし：下の説明のとおり（高架の本線＋側道の信号交差点）
//  - 道路×鉄道の踏切：道路を跨線橋にする（道路側を選んだとき）か、鉄道を高架にする（鉄道側を選んだとき）。踏切がなくなる
//  - 高速・バイパス×一般道、高速どうし（平面ではつながない組み合わせ）：選んだ側の交差区間だけを高架にしてまたがせる
//  高架にしたい道路の交差点付近を選ぶと、交差点の前後を高架の本線（通過交通・信号なし）でまたぎ、
//  元の地上部分は側道として残して交差道路と信号交差点でつなぐ。
//  高架の取り付け部（地上→高架の分かれ目）は信号のない分流・合流部になる。
// DOM 非依存。planOverpass で計画（プレビュー・費用）を作り、buildOverpass でグラフに反映する
import { INFRA_EDGES, INFRA_GRADES } from '../config/constants.js';
import { toXY, toLL } from '../geo.js';
import { evaluateInfraEdge, resolveEdgeGrade } from './cost.js';
import { junctionType } from './junctions.js';

const MAX_HALF_KM = 0.3; // 交差点から高架の取り付け部までの最大距離
const MIN_HALF_KM = 0.12;
const STRUCTURE_PER_LANE = 2.5e8; // 交差道路をまたぐ橋桁・擁壁・側道の付け替え（1車線あたり）

const RAIL_HALF_KM = 0.45; // 鉄道は勾配がゆるいので取り付けが長い
const RAIL_MIN_HALF_KM = 0.2;
const RAIL_STRUCTURE_PER_TRACK = 4e8;
const surface = (e) => (e.grade || 'surface') === 'surface';
const isSurfaceRoad = (e) => e.mode === 'road' && !INFRA_EDGES[e.kind]?.ramp && surface(e);
// 踏切ができる鉄道（路面電車・モノレールは除く）
const isCrossRail = (e) => e.mode === 'rail' && surface(e) && e.kind !== 'tram' && e.kind !== 'monorail';
// 高架・地下も含めた道路・鉄道（すでに立体交差になっているかの案内用）
const isAnyCrossable = (e) => (e.mode === 'road' && !INFRA_EDGES[e.kind]?.ramp) || (e.mode === 'rail' && e.kind !== 'tram');
const kindName = (e) => INFRA_EDGES[e.kind]?.short || INFRA_EDGES[e.kind]?.name || '';
const gradeName = (e) => INFRA_GRADES[e.grade || 'surface']?.name || '';
const isSurfaceLocal = (e) => !!INFRA_EDGES[e.kind]?.directAccess && (e.grade || 'surface') === 'surface';
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const norm = (d) => { const L = Math.hypot(d[0], d[1]) || 1; return [d[0] / L, d[1] / L]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// xy 列を先頭から L km 進んだところまで切り出す
function walk(seq, L) {
  const out = [seq[0]];
  let acc = 0;
  for (let i = 1; i < seq.length; i++) {
    const d = dist(seq[i - 1], seq[i]);
    if (acc + d >= L) {
      const t = (L - acc) / (d || 1);
      out.push([seq[i - 1][0] + (seq[i][0] - seq[i - 1][0]) * t, seq[i - 1][1] + (seq[i][1] - seq[i - 1][1]) * t]);
      return { pts: out, len: L };
    }
    acc += d;
    out.push(seq[i]);
  }
  return { pts: out, len: acc };
}
const lenOf = (seq) => seq.reduce((s, p, i) => (i ? s + dist(seq[i - 1], p) : 0), 0);

// ノードから外へ向かう xy 列
const outward = (e, nodeId) => (e.from === nodeId ? e.xy : [...e.xy].reverse());
// ノードから見た道路の向き（0.1km 先の点）
function armDir(e, nodeId) {
  const seq = outward(e, nodeId);
  return norm(sub(walk(seq, 0.1).pts.at(-1), seq[0]));
}

function segIntersect(p, p2, q, q2) {
  const r = sub(p2, p), s = sub(q2, q);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const qp = sub(q, p);
  const t = (qp[0] * s[1] - qp[1] * s[0]) / den;
  const u = (qp[0] * r[1] - qp[1] * r[0]) / den;
  if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) return null;
  return { pt: [p[0] + r[0] * t, p[1] + r[1] * t], t };
}

// 道路・鉄道 E と交わる相手（filter）のうち、P にいちばん近い交差地点
function nearestCrossing(graph, E, P, maxKm, filter) {
  let best = null;
  for (const o of graph.edges.values()) {
    if (o.id === E.id || !filter(o)) continue;
    const [ax0, ay0, ax1, ay1] = E.bboxXY, [bx0, by0, bx1, by1] = o.bboxXY;
    if (bx1 < ax0 || bx0 > ax1 || by1 < ay0 || by0 > ay1) continue;
    for (let i = 0; i < E.xy.length - 1; i++) {
      for (let j = 0; j < o.xy.length - 1; j++) {
        const x = segIntersect(E.xy[i], E.xy[i + 1], o.xy[j], o.xy[j + 1]);
        if (!x) continue;
        const d = dist(x.pt, P);
        if (d <= maxKm && (!best || d < best.d)) best = { d, X: x.pt, edge: o };
      }
    }
  }
  return best;
}

// 交差点 node で、道路 e のまっすぐ向こう側に続く道路
function continuation(graph, node, e) {
  const d0 = armDir(e, node.id);
  let best = null;
  for (const o of graph.edgesOf(node.id)) {
    if (o.id === e.id || !isSurfaceLocal(o)) continue;
    const c = dot(d0, armDir(o, node.id));
    if (c < -0.8 && (!best || c < best.c)) best = { e: o, c };
  }
  return best?.e || null;
}

// 交差点の主道路（いちばん太くまっすぐ抜ける2本）
function mainPair(graph, node) {
  const es = graph.edgesOf(node.id).filter(isSurfaceLocal);
  let best = null;
  for (let i = 0; i < es.length; i++) {
    for (let j = i + 1; j < es.length; j++) {
      const c = dot(armDir(es[i], node.id), armDir(es[j], node.id));
      if (c > -0.8) continue;
      const score = Math.min(es[i].capacity || 1, es[j].capacity || 1) * (1 - c);
      if (!best || score > best.score) best = { score, a: es[i], b: es[j] };
    }
  }
  return best;
}

const isPlainIntersection = (graph, n) => n && junctionType(graph, n) === 'intersection' && n.control !== 'merge';

/**
 * 立体交差の計画を作る。
 * @param {object} graph InfraGraph
 * @param {[number,number]|null} ll 高架にしたい道路の、交差点付近の地点（経緯度）
 * @param {{ nodeId?: string, snapKm?: number, searchKm?: number }} opts nodeId を渡すとその交差点の主道路を高架にする
 */
export function planOverpass(graph, ll, { nodeId = null, snapKm = 0.2, searchKm = 0.45 } = {}) {
  let E, E2, node = null, X, crossEdge = null, seqA, seqB, mode = 'junction';
  if (nodeId) {
    node = graph.getNode(nodeId);
    if (!isPlainIntersection(graph, node)) return { ok: false, reason: '一般道の交差点を選んでください' };
    const p = mainPair(graph, node);
    if (!p) return { ok: false, reason: 'まっすぐ抜ける道路がない交差点は高架にできません' };
    E = p.a; E2 = p.b;
  } else {
    const hR = graph.findNearestEdgePoint(ll, snapKm, isSurfaceRoad);
    const hT = graph.findNearestEdgePoint(ll, snapKm, isCrossRail);
    const llXY = toXY(ll);
    let hit = hR && hT ? (dist(hR.xy, llXY) <= dist(hT.xy, llXY) ? hR : hT) : (hR || hT);
    // 高架・地下の道路・鉄道を指しているときは、すでに立体交差になっていることを伝える
    const hAny = graph.findNearestEdgePoint(ll, snapKm, (e) => isAnyCrossable(e) && !surface(e));
    if (hAny && (!hit || dist(hAny.xy, llXY) < dist(hit.xy, llXY) - 1e-4)) {
      const c = nearestCrossing(graph, hAny.edge, hAny.xy, searchKm, (o) => isAnyCrossable(o) && (o.grade || 'surface') !== (hAny.edge.grade || 'surface'));
      const me = `${kindName(hAny.edge)}はすでに${gradeName(hAny.edge)}です`;
      return c
        ? { ok: false, reason: `${me}。${kindName(c.edge)}（${gradeName(c.edge)}）とは上下ですれ違っています（立体交差済み）${hAny.edge.mode === 'road' && c.edge.mode === 'road' ? '。ここで乗り降りしたいときは「高速IC」ツールのコンパクト型で' : ''}`, X: toLL(c.X) }
        : { ok: false, reason: `${me}（地上の道路・鉄道を選ぶと立体交差にできます）` };
    }
    if (!hit) return { ok: false, reason: '立体交差にしたい道路・鉄道（地上）の上を選んでください' };
    E = hit.edge;
    const onRail = E.mode === 'rail';
    const P = hit.xy;
    let best = null;
    // 線の途中で交わっている相手（道路どうし・踏切）
    const scan = (filter, type) => {
      for (const o of graph.edges.values()) {
        if (o.id === E.id || !filter(o)) continue;
        const [ax0, ay0, ax1, ay1] = E.bboxXY, [bx0, by0, bx1, by1] = o.bboxXY;
        if (bx1 < ax0 || bx0 > ax1 || by1 < ay0 || by0 > ay1) continue;
        for (let i = 0; i < E.xy.length - 1; i++) {
          for (let j = 0; j < o.xy.length - 1; j++) {
            const x = segIntersect(E.xy[i], E.xy[i + 1], o.xy[j], o.xy[j + 1]);
            if (!x) continue;
            const d = dist(x.pt, P);
            if (d <= searchKm && (!best || d < best.d)) best = { d, X: x.pt, seg: i, cross: o, type };
          }
        }
      }
    };
    if (onRail) {
      scan(isSurfaceRoad, 'railup');
    } else {
      if (INFRA_EDGES[E.kind].directAccess) {
        // 候補1：E の端の交差点
        for (const nid of [E.from, E.to]) {
          const n = graph.getNode(nid);
          if (!isPlainIntersection(graph, n)) continue;
          const d = dist(n.xy, P);
          if (d <= searchKm && (!best || d < best.d)) best = { d, node: n, type: 'junction' };
        }
        // 候補2：つながっていない平面の交差（道路どうしが線の途中で交わっている）
        scan(isSurfaceLocal, 'junction');
      }
      // 候補3：つながらない道路どうしの交差（高速・バイパス×一般道、高速どうし）→ 選んだ側を高架でまたがせる
      const eDirect = !!INFRA_EDGES[E.kind].directAccess;
      scan((o) => isSurfaceRoad(o) && !(eDirect && INFRA_EDGES[o.kind]?.directAccess), 'bridge');
      // 候補4：踏切
      scan(isCrossRail, 'bridge');
    }
    if (!best) {
      const c = nearestCrossing(graph, E, P, searchKm, (o) => isAnyCrossable(o) && !surface(o));
      if (c) return { ok: false, reason: `${kindName(c.edge)}は${gradeName(c.edge)}なので、ここはすでに立体交差になっています`, X: toLL(c.X) };
      return { ok: false, reason: onRail ? '近くに踏切がありません（道路と交わる地点の0.45km以内を選んでください）' : '近くに交差する道路・鉄道がありません（交わる地点の0.45km以内を選んでください）' };
    }
    mode = best.type;
    if (best.node) {
      node = best.node;
      E2 = continuation(graph, node, E);
      if (!E2) return { ok: false, reason: '交差点の向こう側に道路が続いていません（まっすぐ抜ける道路を選んでください）' };
    } else {
      X = best.X;
      crossEdge = best.cross;
      seqA = [X, ...E.xy.slice(0, best.seg + 1).reverse()];
      seqB = [X, ...E.xy.slice(best.seg + 1)];
    }
  }
  if (node) {
    // すでに高架の取り付け部にはさまれた交差点（立体交差の側道どうし）
    const fa = E.from === node.id ? E.to : E.from, fb = E2.from === node.id ? E2.to : E2.from;
    const flown = graph.edgesOf(fa).some((e) => e.grade === 'elevated' && (e.from === fb || e.to === fb));
    if (flown) return { ok: false, reason: 'この交差点はすでに立体交差になっています', X: toLL(node.xy) };
    X = node.xy;
    seqA = outward(E, node.id);
    seqB = outward(E2, node.id);
  }
  const isRail = mode === 'railup';
  if (resolveEdgeGrade(INFRA_EDGES[E.kind], 'elevated') !== 'elevated') return { ok: false, reason: `${INFRA_EDGES[E.kind].name}は高架にできません`, X: toLL(X) };
  const half = Math.min(isRail ? RAIL_HALF_KM : MAX_HALF_KM, lenOf(seqA) - 0.03, lenOf(seqB) - 0.03);
  if (half < (isRail ? RAIL_MIN_HALF_KM : MIN_HALF_KM)) {
    const what = mode === 'junction' ? '交差点' : '交差地点';
    const tail = isRail ? '駅・分岐・線路の端があり、高架の取り付け部が置けません（前後に0.2km以上必要）' : '別の交差点・道路の端があり、高架の取り付け部が置けません（前後に0.15km以上必要）';
    return { ok: false, reason: `${what}のすぐ近くに${tail}`, X: toLL(X) };
  }
  const a = walk(seqA, half), b = walk(seqB, half);
  const xy = [...a.pts.reverse(), ...b.pts.slice(1)];
  const path = xy.map(toLL);
  const kind = E.kind;
  const tracks = E.tracks;
  const spd = E.targetSpeedKmh || INFRA_EDGES[kind].maxSpeedKmh;
  const ev = evaluateInfraEdge(path, kind, tracks, spd, 'elevated');
  const preview = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { kind, elevated: true }, geometry: { type: 'LineString', coordinates: path } },
      { type: 'Feature', properties: { end: true }, geometry: { type: 'Point', coordinates: path[0] } },
      { type: 'Feature', properties: { end: true }, geometry: { type: 'Point', coordinates: path.at(-1) } },
      { type: 'Feature', properties: { cross: true }, geometry: { type: 'Point', coordinates: toLL(X) } },
    ],
  };
  return {
    ok: true, mode, kind, tracks, spd, path, cost: ev.cost + (isRail ? RAIL_STRUCTURE_PER_TRACK : STRUCTURE_PER_LANE) * tracks, lengthKm: ev.lengthKm,
    nodeId: node?.id || null, X: toLL(X), crossEdgeId: crossEdge?.id || null, crossKind: crossEdge?.kind || null,
    mainEdgeIds: [E.id, E2?.id].filter(Boolean), preview,
  };
}

/** 計画をグラフに反映する。返り値 { node, edge, ends } */
export function buildOverpass(graph, plan) {
  if (!plan?.ok) return null;
  if (plan.mode === 'bridge' || plan.mode === 'railup') return buildCrossingLift(graph, plan);
  let node = plan.nodeId ? graph.getNode(plan.nodeId) : null;
  if (!node) {
    // つながっていない交差：両方の道路を交差点で分割し、ひとつの交差点にまとめる
    const main = graph.edges.get(plan.mainEdgeIds[0]);
    const cross = graph.edges.get(plan.crossEdgeId);
    if (!main || !cross) return null;
    const r1 = graph.splitEdgeAt(main.id, plan.X, { nodeKind: 'junction' });
    const r2 = graph.splitEdgeAt(cross.id, plan.X, { nodeKind: 'junction' });
    if (!r1?.node || !r2?.node) return null;
    node = r1.node;
    if (r2.node.id !== node.id) graph.mergeNodeInto(r2.node.id, node.id);
  }
  // 交差点の前後で地上の道路を分割し、高架の取り付け部をつくる
  const ends = [];
  for (const ll of [plan.path[0], plan.path.at(-1)]) {
    const inc = new Set([...graph.edgesOf(node.id)].filter(isSurfaceLocal).map((e) => e.id));
    const hit = graph.findNearestEdgePoint(ll, 0.03, (e) => inc.has(e.id));
    if (!hit) return null;
    const r = graph.splitEdgeAt(hit.edge.id, hit.ll, { nodeKind: 'junction' });
    if (!r?.node) return null;
    ends.push(r.node);
  }
  const res = graph.addEdgePath(plan.path, plan.kind, {
    tracks: plan.tracks, maxSpeedKmh: plan.spd, grade: 'elevated',
    fromNodeId: ends[0].id, toNodeId: ends[1].id, snapKm: 0, oneway: false,
  });
  if (!res?.edge) return null;
  for (const n of ends) {
    n.control = 'merge';
    graph.setJunctionControl(n.id, 'merge');
  }
  return { node, edge: res.edge, ends };
}

// 踏切の解消：選んだ道路（または鉄道）の踏切の前後を切り出し、その区間だけ高架にする（側道はつくらない）
function buildCrossingLift(graph, plan) {
  const E = graph.edges.get(plan.mainEdgeIds[0]);
  if (!E) return null;
  const r1 = graph.splitEdgeAt(E.id, plan.path[0]);
  if (!r1?.node) return null;
  const pieces = new Set(r1.newEdges.map((e) => e.id));
  const hitB = graph.findNearestEdgePoint(plan.path.at(-1), 0.03, (e) => pieces.has(e.id));
  if (!hitB) return null;
  const r2 = graph.splitEdgeAt(hitB.edge.id, hitB.ll);
  if (!r2?.node) return null;
  const mid = graph.edgesOf(r1.node.id).find((e) => (e.from === r2.node.id || e.to === r2.node.id) && e.kind === plan.kind);
  if (!mid) return null;
  const up = graph.upgradeEdge(mid.id, { grade: 'elevated' });
  if (!up?.changed) return null;
  return { node: null, edge: up.edge, ends: [r1.node, r2.node] };
}
