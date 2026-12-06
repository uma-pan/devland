// IC の自動設計：高速道路上の地点と一般道上の地点を選ぶと、実際のランプ（道路エッジ）を組んだ IC を生成する。
//  - ダイヤモンド型：選んだ一般道が近くで高速をまたいでいるとき。交差部の両側に4本の一方通行ランプ、一般道側に2つの交差点
//  - コンパクト型：都市高速向けの詰めたダイヤモンド。上下線それぞれのランプが本線のすぐ脇を並走して降り、高架の真横で交差道路に取り付く
//  - トランペット型：一般道が高速から離れているとき。ループ＋直結ランプ → 取付道路（料金所＝IC）→ 一般道
//  - 並行ランプ型：都市高速の真下・脇を一般道が並走しているとき。上下線それぞれの出口・入口ランプ4本で街路へ直接降りる
// DOM 非依存。planInterchange で計画（プレビュー・費用）を作り、buildInterchange でグラフに反映する
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { toXY, toLL } from '../geo.js';
import { evaluateInfraEdge } from './cost.js';

export const IC_FORMS = {
  auto: { id: 'auto', name: '自動', icon: '✨' },
  trumpet: { id: 'trumpet', name: 'トランペット型', icon: '🎺' },
  diamond: { id: 'diamond', name: 'ダイヤモンド型', icon: '🔷' },
  compact: { id: 'compact', name: 'コンパクト型', icon: '🔹' },
  parallel: { id: 'parallel', name: '並行ランプ型', icon: '🏙️' },
};
export const IC_FORM_IDS = ['auto', 'compact', 'diamond', 'trumpet', 'parallel'];

const isHighway = (e) => {
  const d = INFRA_EDGES[e.kind];
  return d?.mode === 'road' && !d.directAccess && !d.ramp;
};
const isLocalRoad = (e) => !!INFRA_EDGES[e.kind]?.directAccess;

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const norm = (d) => { const L = Math.hypot(d[0], d[1]) || 1; return [d[0] / L, d[1] / L]; };
const perp = (d) => [-d[1], d[0]];

function cubic(p0, p1, p2, p3, steps = 14) {
  const o = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps, v = 1 - u;
    o.push([v * v * v * p0[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0],
      v * v * v * p0[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1]]);
  }
  return o;
}
function straight(a, b, stepKm = 0.1) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(L / stepKm));
  const o = [];
  for (let i = 0; i <= n; i++) o.push([a[0] + (b[0] - a[0]) * (i / n), a[1] + (b[1] - a[1]) * (i / n)]);
  return o;
}
const segDir = (hit) => norm(sub(hit.edge.xy[hit.segIdx + 1], hit.edge.xy[hit.segIdx]));

// 線分の交点（平面座標）
function segIntersect(p, p2, q, q2) {
  const r = sub(p2, p), s = sub(q2, q);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const qp = sub(q, p);
  const t = (qp[0] * s[1] - qp[1] * s[0]) / den;
  const u = (qp[0] * r[1] - qp[1] * r[0]) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { pt: add(p, r, t), rDir: norm(r), sDir: norm(s) };
}

// 一般道 roadEdge が高速と交差する点のうち、H に最も近いもの
function findCrossing(graph, roadEdge, Hxy, maxKm) {
  let best = null;
  for (const hw of graph.edges.values()) {
    if (!isHighway(hw)) continue;
    const [bx0, by0, bx1, by1] = hw.bboxXY || [-Infinity, -Infinity, Infinity, Infinity];
    if (Hxy[0] < bx0 - maxKm || Hxy[0] > bx1 + maxKm || Hxy[1] < by0 - maxKm || Hxy[1] > by1 + maxKm) continue;
    for (let i = 0; i < hw.xy.length - 1; i++) {
      for (let j = 0; j < roadEdge.xy.length - 1; j++) {
        const x = segIntersect(hw.xy[i], hw.xy[i + 1], roadEdge.xy[j], roadEdge.xy[j + 1]);
        if (!x) continue;
        const d = Math.hypot(x.pt[0] - Hxy[0], x.pt[1] - Hxy[1]);
        if (d <= maxKm && (!best || d < best.d)) best = { d, X: x.pt, u: x.rDir, v: x.sDir, hwEdge: hw };
      }
    }
  }
  return best;
}

/**
 * IC の計画を作る。
 * @param {object} graph InfraGraph
 * @param {[number,number]} hLL 高速道路上の地点（経緯度）
 * @param {[number,number]} rLL 一般道上の地点（経緯度）
 * @param {string} form 'auto' | 'trumpet' | 'diamond'
 * @returns {{ ok, reason?, form, points, edges, icKey, cost, lengthKm, preview }}
 */
export function planInterchange(graph, hLL, rLL, form = 'auto', { snapKm = 0.25 } = {}) {
  const hHit = graph.findNearestEdgePoint(hLL, snapKm, isHighway);
  if (!hHit) return { ok: false, reason: '高速道路・バイパスの上を選んでください' };
  const rHit = graph.findNearestEdgePoint(rLL, snapKm, isLocalRoad);
  if (!rHit) return { ok: false, reason: '一般道（市道・国道）を選んでください', H: hHit.ll };
  const Hxy = hHit.xy;
  let u = segDir(hHit);
  const Rxy = rHit.xy;
  let n = perp(u);
  if (dot(sub(Rxy, Hxy), n) < 0) n = [-n[0], -n[1]];

  const cross = findCrossing(graph, rHit.edge, Hxy, 1.2);
  const perpDist = dot(sub(Rxy, Hxy), n);
  const rDir = segDir(rHit);
  const roadParallel = Math.abs(dot(rDir, u)) > 0.85;
  let f = form;
  if (form === 'auto') {
    // 高架の都市高速・バイパスは場所を取らないコンパクト型、郊外の高速はダイヤモンド型
    if (cross) f = (cross.hwEdge.grade === 'elevated' || cross.hwEdge.kind === 'bypass') ? 'compact' : 'diamond';
    else if (perpDist < 0.55 && roadParallel) f = 'parallel';
    else f = 'trumpet';
  }
  if ((f === 'diamond' || f === 'compact') && !cross) return { ok: false, reason: `${IC_FORMS[f].name}は、高速と交差する一般道を選んでください`, H: hHit.ll, form: f };

  const points = []; // { key, type: 'hw'|'road'|'new', xy }
  const edges = []; // { from, to, xy[], kind, tracks, oneway, spd }
  const P = (key, type, xy) => { points.push({ key, type, xy }); return key; };
  // 高速上の取付点：直線で測った位置を高速の線へ寄せ、その点での高速の向きを返す
  const hwPoint = (xy) => {
    const hit = graph.findNearestEdgePoint(toLL(xy), 0.15, isHighway);
    if (!hit) return null;
    let d = segDir(hit);
    if (dot(d, u) < 0) d = [-d[0], -d[1]];
    return { xy: hit.xy, dir: d };
  };

  if (f === 'diamond' || f === 'compact') {
    const compact = f === 'compact';
    const X = cross.X;
    u = cross.u;
    n = perp(u);
    let v = cross.v;
    if (dot(v, n) < 0) v = [-v[0], -v[1]];
    // 選んだ一般道の側を n 側にする。左側通行の向き（n＝u の左）を保つため u ごと反転する
    if (dot(sub(Rxy, X), n) < 0) u = [-u[0], -u[1]], n = [-n[0], -n[1]], v = [-v[0], -v[1]];
    if (Math.abs(dot(v, perp(u))) < 0.5) return { ok: false, reason: '一般道が高速と斜めに交わりすぎています（30°以上の角度が必要）', H: hHit.ll, form: f };
    // コンパクト型：ランプは本線から W km 横に寄って並走し、交差道路にはその横ずれの位置で取り付く
    const W = 0.018; // 高架のすぐ脇（約18m）
    const sinX = Math.abs(dot(v, perp(u)));
    const D = compact ? 0.18 : 0.42, S = compact ? W / sinX : 0.2;
    const hA = hwPoint(add(X, u, -D)), hB = hwPoint(add(X, u, D));
    if (!hA || !hB) return { ok: false, reason: `高速道路の長さが足りません（交差部の前後に${D + 0.05}km以上）`, H: hHit.ll, form: f };
    const tPlus = graph.findNearestEdgePoint(toLL(add(X, v, S)), 0.08, (e) => e.id === rHit.edge.id || isLocalRoad(e));
    const tMinus = graph.findNearestEdgePoint(toLL(add(X, v, -S)), 0.08, (e) => e.id === rHit.edge.id || isLocalRoad(e));
    if (!tPlus || !tMinus) return { ok: false, reason: '一般道の長さが足りません（交差部の両側に0.2km以上）', H: hHit.ll, form: f };
    P('hA', 'hw', hA.xy); P('hB', 'hw', hB.xy);
    P('tP', 'road', tPlus.xy); P('tM', 'road', tMinus.xy);
    // 左側通行：n 側の本線は +u 向き、反対側は −u 向き
    const ramp = (from, to, xy) => edges.push({ from, to, xy, kind: 'ramp', tracks: 1, oneway: true, spd: compact ? 40 : 50 });
    if (compact) {
      // 本線から横へ W 寄せたあと、本線と平行に交差道路まで降りる（＝本線脇の並走ランプ）
      const side = (h, t, sgn, toward) => {
        const shift = cubic(h.xy, add(h.xy, h.dir, 0.03 * toward), add(add(h.xy, u, 0.05 * toward), n, W * sgn), add(add(h.xy, u, 0.08 * toward), n, W * sgn), 10);
        return [...shift, ...straight(shift.at(-1), t, 0.05).slice(1)];
      };
      ramp('hA', 'tP', side(hA, tPlus.xy, 1, 1));
      ramp('tP', 'hB', side(hB, tPlus.xy, 1, -1).reverse());
      ramp('hB', 'tM', side(hB, tMinus.xy, -1, -1));
      ramp('tM', 'hA', side(hA, tMinus.xy, -1, 1).reverse());
    } else {
      const k = 0.18, kt = 0.12;
      ramp('hA', 'tP', cubic(hA.xy, add(hA.xy, hA.dir, k), add(tPlus.xy, u, -kt), tPlus.xy));
      ramp('tP', 'hB', cubic(tPlus.xy, add(tPlus.xy, u, kt), add(hB.xy, hB.dir, -k), hB.xy));
      ramp('hB', 'tM', cubic(hB.xy, add(hB.xy, hB.dir, -k), add(tMinus.xy, u, kt), tMinus.xy));
      ramp('tM', 'hA', cubic(tMinus.xy, add(tMinus.xy, u, -kt), add(hA.xy, hA.dir, k), hA.xy));
    }
    return finish(graph, { f, points, edges, icKey: 'tP', H: toLL(X) });
  }

  if (f === 'parallel') {
    // 一般道の側（n）が本線の進行方向 u の左になるよう u を決める（左側通行）
    u = [n[1], -n[0]];
    if (!roadParallel) return { ok: false, reason: '並行ランプ型は、高速と並んで走る一般道を選んでください', H: hHit.ll, form: f };
    if (perpDist > 0.6) return { ok: false, reason: '並行ランプ型は、高速から0.6km以内を並走する一般道を選んでください', H: hHit.ll, form: f };
    // 選んだ高速地点の真横（一般道上）を基準に、前後へ出口・入口を振り分ける
    const B = add(Hxy, n, perpDist);
    const D = 0.6;
    const hA = hwPoint(add(Hxy, u, -D)), hB = hwPoint(add(Hxy, u, D));
    if (!hA || !hB) return { ok: false, reason: '高速道路の長さが足りません（選んだ地点の前後に0.6km以上）', H: hHit.ll, form: f };
    const onRoad = (s) => graph.findNearestEdgePoint(toLL(add(B, u, s)), 0.1, isLocalRoad);
    const t = [-0.3, -0.1, 0.1, 0.3].map(onRoad);
    if (t.some((x) => !x)) return { ok: false, reason: '一般道の長さが足りません（選んだ地点の前後に0.3km以上並走が必要）', H: hHit.ll, form: f };
    P('hA', 'hw', hA.xy); P('hB', 'hw', hB.xy);
    t.forEach((x, i) => P(`t${i}`, 'road', x.xy));
    const [t0, t1, t2, t3] = t.map((x) => x.xy);
    // 左側通行：一般道側（n 側）の本線は +u 向き、反対側は −u 向き。真下を走る街路でも重ならないよう少し膨らませる
    const k = 0.2, kt = 0.1, bulge = Math.max(0.05, perpDist * 0.25);
    // a→b を進行方向 dir（±u）・横ずれ off でなめらかにつなぐ
    const arc = (a, b, dir, ka, kb, off) => cubic(a, add(add(a, u, ka * dir), n, off), add(add(b, u, -kb * dir), n, off), b);
    const ramp = (from, to, xy) => edges.push({ from, to, xy, kind: 'ramp', tracks: 1, oneway: true, spd: 50 });
    ramp('hA', 't1', arc(hA.xy, t1, 1, k, kt, bulge)); // +u 出口
    ramp('t2', 'hB', arc(t2, hB.xy, 1, kt, k, bulge)); // +u 入口
    ramp('hB', 't3', arc(hB.xy, t3, -1, k, kt, -bulge)); // −u 出口
    ramp('t0', 'hA', arc(t0, hA.xy, -1, kt, k, -bulge)); // −u 入口
    return finish(graph, { f, points, edges, icKey: 't1', H: hHit.ll });
  }

  // トランペット型
  if (perpDist < 0.55) return { ok: false, reason: `一般道が高速に近すぎます（0.55km以上離すか、高速をまたぐ道路でダイヤモンド型・並走する道路で並行ランプ型に）`, H: hHit.ll, form: f };
  // ループは一般道と反対側に置く
  const side = dot(sub(Rxy, Hxy), u) >= 0 ? 1 : -1;
  const us = [u[0] * side, u[1] * side];
  const r = 0.11;
  const hLoop = hwPoint(add(Hxy, us, -0.2));
  const hDir = hwPoint(add(Hxy, us, 0.5));
  if (!hLoop || !hDir) return { ok: false, reason: '高速道路の長さが足りません（選んだ地点の前後に0.5km以上）', H: hHit.ll, form: f };
  const local = (x, y) => add(add(Hxy, us, x), n, y);
  const K = local(0, 0.34);
  const T = local(0, 0.5);
  P('hL', 'hw', hLoop.xy); P('hD', 'hw', hDir.xy);
  P('K', 'new', K); P('T', 'new', T); P('R', 'road', Rxy);
  // ループ：高速に接する円の下端から外側を回って上端へ（180°）、そこから K へ曲がり込む（計 270°）
  const lc = add(hLoop.xy, n, r);
  const ang = (a) => add(add(lc, us, Math.cos(a) * r), n, Math.sin(a) * r);
  const loop = [];
  for (let i = 0; i <= 24; i++) loop.push(ang(-Math.PI / 2 - (i / 24) * Math.PI));
  const top = loop[loop.length - 1];
  const conn = cubic(top, add(top, us, 0.09), add(K, n, -0.08), K, 10).slice(1);
  edges.push({ from: 'hL', to: 'K', xy: [...loop, ...conn], kind: 'ramp', tracks: 1, oneway: false, spd: 40 });
  // 直結ランプ：K から下りて本線へなめらかに合流
  edges.push({ from: 'K', to: 'hD', xy: cubic(K, add(K, n, -0.14), add(hDir.xy, hDir.dir, -0.28 * side), hDir.xy), kind: 'ramp', tracks: 1, oneway: false, spd: 60 });
  edges.push({ from: 'K', to: 'T', xy: straight(K, T), kind: 'ramp', tracks: 2, oneway: false, spd: 50 });
  // 料金所（IC）から一般道への取付道路
  edges.push({ from: 'T', to: 'R', xy: cubic(T, add(T, n, 0.15), add(Rxy, sub(T, Rxy), 0.3), Rxy, 16), kind: 'arterial', tracks: 2, oneway: false, spd: 60 });
  return finish(graph, { f, points, edges, icKey: 'T', H: hHit.ll });
}

function finish(graph, { f, points, edges, icKey, H }) {
  let cost = INFRA_NODES.ic.cost;
  let lengthKm = 0;
  for (const e of edges) {
    e.path = e.xy.map(toLL);
    const ev = evaluateInfraEdge(e.path, e.kind, e.tracks, e.spd);
    e.cost = ev.cost;
    cost += ev.cost;
    lengthKm += ev.lengthKm;
  }
  const preview = {
    type: 'FeatureCollection',
    features: [
      ...edges.map((e) => ({ type: 'Feature', properties: { kind: e.kind, ramp: e.kind === 'ramp', oneway: !!e.oneway }, geometry: { type: 'LineString', coordinates: e.path } })),
      { type: 'Feature', properties: { ic: true }, geometry: { type: 'Point', coordinates: toLL(points.find((p) => p.key === icKey).xy) } },
    ],
  };
  return { ok: true, form: f, points, edges, icKey, cost, lengthKm, preview, H };
}

/** 計画をグラフに反映する。返り値 { icNode, edges } */
export function buildInterchange(graph, plan, { name = '' } = {}) {
  if (!plan?.ok) return null;
  const ids = new Map();
  // 先に取付点（高速・一般道の分割）とノードを用意する
  for (const p of plan.points) {
    const ll = toLL(p.xy);
    if (p.type === 'new') {
      const node = p.key === plan.icKey
        ? graph.addNode({ kind: 'ic', ll, name })
        : graph.addNode({ kind: 'junction', ll });
      ids.set(p.key, node.id);
      continue;
    }
    const filter = p.type === 'hw' ? isHighway : isLocalRoad;
    const hit = graph.findNearestEdgePoint(ll, 0.05, filter);
    if (!hit) return null;
    const res = graph.splitEdgeAt(hit.edge.id, hit.ll, { nodeKind: 'junction' });
    if (!res?.node) return null;
    ids.set(p.key, res.node.id);
  }
  const built = [];
  for (const e of plan.edges) {
    const r = graph.addEdgePath(e.path, e.kind, {
      tracks: e.tracks, maxSpeedKmh: e.spd, fromNodeId: ids.get(e.from), toNodeId: ids.get(e.to), oneway: e.oneway, snapKm: 0,
    });
    if (r?.edge) built.push(r.edge);
  }
  let icNode = graph.getNode(ids.get(plan.icKey));
  if (icNode && icNode.kind !== 'ic') icNode = graph.convertNodeToFacility(icNode.id, 'ic', name) || icNode;
  return { icNode, edges: built };
}
