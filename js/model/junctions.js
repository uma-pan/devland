// 道路の交差点・ジャンクションの形式と性能。
//  - 一般道の交差点：信号／ラウンドアバウト／片側高架（オーバーパス）／ダイヤモンド型／トランペット型／クローバー型
//  - 高速どうしの JCT：トランペット型・Y型（直結）（3方向）、クローバー型・タービン型・ダイレクト型（4方向）
//  - IC：トランペット型（料金所）・ダイヤモンド型・スマートIC
// 交差点に集まる道路を「主道路（まっすぐ抜ける軸）」「従道路（2本目の軸）」「分岐」に分け、
// 形式ごとに「本線をそのまま抜ける遅れ」と「ランプ・平面部を通る遅れ」を区別して道路ごとの遅れを決める。DOM 非依存
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { toXY, toLL } from '../geo.js';
import { junctionOptionAllowed, junctionOptCapMult, junctionOptEffects } from './roadDetails.js';

const T_INT = 'intersection';
const T_JCT = 'jct';
const T_IC = 'ic';
const T_MERGE = 'merge';

// pick(v, type)：値が {intersection, jct, ic} 形式なら種別ごとの値、そうでなければそのまま
const pick = (v, t) => (v && typeof v === 'object' && !Array.isArray(v) ? (v[t] ?? 0) : v);

/**
 * 形式の定義
 *  types: 使える場所、legs: 3＝3方向のみ / 4＝4方向以上のみ / 0＝制限なし
 *  atGrade: 平面交差（全方向が平面部を通る）
 *  fullGrade: 2本目の軸も立体で抜ける（クローバー・タービン等）。false なら主道路だけ立体（片側高架・ダイヤモンド）
 *  through: 本線をそのまま抜けるときの遅れ [基本, 混雑係数]、ramp: ランプ・平面部の遅れ [基本, 混雑係数]
 *  capMult: 平面部・ランプの処理容量（交差点の基本容量 6万台/日 に対する倍率）
 */
export const JUNCTION_FORMS = {
  signal: {
    id: 'signal', name: '信号交差点', icon: '🚦', types: [T_INT], legs: 0, atGrade: true,
    ramp: [0.3, 0.9], through: [0, 0], capMult: 1.0, cost: 0, upkeep: 0,
    desc: '標準的な平面交差。交通量が増えると信号待ちが長くなります。',
  },
  roundabout: {
    id: 'roundabout', name: 'ラウンドアバウト', icon: '⭕', types: [T_INT], legs: 0, atGrade: true,
    ramp: [0.1, 1.6], through: [0, 0], capMult: 0.7, cost: 3.0e8, upkeep: 2.0e6,
    desc: '信号なしで止まらず流れる環状交差点。交通量が少ないうちは最速ですが、多いと詰まりやすい。',
  },
  flyover: {
    id: 'flyover', name: '片側高架（オーバーパス）', icon: '🌉', types: [T_INT], legs: 0, fullGrade: false,
    ramp: [0.3, 0.9], through: [0.02, 0], capMult: 1.0, cost: 1.5e9, upkeep: 1.2e7,
    desc: '主道路だけを高架でまたがせ、交差道路と右左折は側道の信号交差点で処理。主道路の流れが一気に速くなります。',
  },
  diamond: {
    id: 'diamond', name: 'ダイヤモンド型', icon: '🔷', types: [T_INT, T_IC], legs: 4, fullGrade: false,
    ramp: { intersection: [0.2, 0.7], ic: [0.15, 1.2] }, through: [0.02, 0],
    capMult: { intersection: 1.6, ic: 0.9 }, cost: { intersection: 3.0e9, ic: 3.0e8 }, upkeep: { intersection: 3.0e7, ic: 0 },
    desc: '主道路を立体にし、ひし形のランプと両端2か所の信号で交差道路とつなぐ。料金所がなく少量なら速いが、多いと信号で詰まる。',
  },
  trumpet: {
    id: 'trumpet', name: 'トランペット型', icon: '🎺', types: [T_INT, T_JCT, T_IC], legs: 3, fullGrade: true,
    ramp: [0.35, 0.7], through: [0, 0],
    capMult: { intersection: 2.0, jct: 1.0, ic: 1.0 }, cost: { intersection: 3.5e9, jct: 0, ic: 0 }, upkeep: { intersection: 3.0e7, jct: 0, ic: 0 },
    desc: 'T字の分岐を1つのループと1本の直結ランプで立体化。信号はなくなるが、ループ部は速度が落ちます。',
  },
  y_direct: {
    id: 'y_direct', name: 'Y型（直結）', icon: '🔱', types: [T_JCT], legs: 3, fullGrade: true,
    ramp: [0.08, 0.2], through: [0, 0], capMult: 2.2, cost: 6.0e9, upkeep: 4.0e7,
    desc: '分岐する全方向を高速のまま曲がれる直結ランプでつなぐ。ループがなく、乗り換え交通も速い。',
  },
  cloverleaf: {
    id: 'cloverleaf', name: 'クローバー型', icon: '🍀', types: [T_INT, T_JCT], legs: 4, fullGrade: true,
    ramp: [0.35, 0.7], through: [0.03, 0.35],
    capMult: { intersection: 2.2, jct: 1.0 }, cost: { intersection: 4.5e9, jct: 0 }, upkeep: { intersection: 4.0e7, jct: 0 },
    desc: '4つのループで全方向を立体化。安価な完全立体だが、ループの出入りが本線上で交錯（織り込み）し、混むと本線まで遅れます。',
  },
  turbine: {
    id: 'turbine', name: 'タービン型', icon: '🌀', types: [T_JCT], legs: 4, fullGrade: true,
    ramp: [0.12, 0.25], through: [0, 0], capMult: 2.5, cost: 9.0e9, upkeep: 6.0e7,
    desc: '右折ランプを中心のまわりに渦巻き状に回して織り込みをなくす。ループより速く、大交通量に強い。',
  },
  stack: {
    id: 'stack', name: 'ダイレクト型（多層）', icon: '🏗️', types: [T_JCT], legs: 4, fullGrade: true,
    ramp: [0.05, 0.1], through: [0, 0], capMult: 3.5, cost: 1.6e10, upkeep: 1.0e8,
    desc: '全方向を多層の高架ランプで直結する最上位の形式。非常に高価だが、乗り換え交通もほぼ減速しません。',
  },
  smart: {
    id: 'smart', name: 'スマートIC', icon: '📶', types: [T_IC], legs: 0, fullGrade: true,
    ramp: [0.15, 1.4], through: [0, 0], capMult: 0.4, cost: 0, upkeep: -2.0e7,
    desc: 'ETC専用の簡易IC。料金所がなく維持費も安いが、ランプが狭く容量は小さい。交通量の少ないICに。',
  },
  // ランプの分流・合流部（自動。選択はできない）
  merge: {
    id: 'merge', name: '分流・合流部', icon: '↪️', types: [T_MERGE], legs: 0, fullGrade: true, fixed: true,
    ramp: [0.1, 0.5], through: [0.02, 0.2], capMult: 0.7, cost: 0, upkeep: 0,
    desc: '本線とランプの分かれ目・合流点。合流する交通が多いと本線にも遅れが出ます（織り込み）。',
  },
};
// 旧セーブの「立体交差」はクローバー型として扱う
const ALIASES = { interchange: 'cloverleaf' };
export const JUNCTION_FORM_IDS = Object.keys(JUNCTION_FORMS);
// 互換用の別名
export const JUNCTION_CONTROLS = JUNCTION_FORMS;
export const JUNCTION_CONTROL_IDS = JUNCTION_FORM_IDS;

export const formCost = (form, type) => pick(form.cost, type) || 0;
export const formUpkeep = (form, type) => pick(form.upkeep, type) || 0;
export const formCapMult = (form, type) => pick(form.capMult, type) || 1;
export const formRamp = (form, type) => pick(form.ramp, type);

function roadEdges(graph, nodeId) {
  return graph.edgesOf(nodeId).filter((e) => INFRA_EDGES[e.kind]?.mode === 'road');
}

// ノードの道路上の役割・形式・ランプ構築済み判定を graph._version 単位でキャッシュ
const jInfoCache = new WeakMap();
function getJInfoMap(graph) {
  let entry = jInfoCache.get(graph);
  if (!entry || entry.ver !== graph._version) {
    entry = { ver: graph._version, types: new Map(), builtIC: new Map(), forms: new Map() };
    jInfoCache.set(graph, entry);
  }
  return entry;
}

// ノードの道路上の役割：'intersection'（一般道が3方向以上）/ 'jct'（高速・バイパス同士の分岐）/ 'merge'（ランプの分合流）/ 'ic' / 'none'
export function junctionType(graph, node) {
  if (!node) return 'none';
  if (node.kind === 'ic') return T_IC;
  if (node.kind !== 'junction') return 'none';
  const cache = getJInfoMap(graph);
  const hit = cache.types.get(node.id);
  if (hit && hit.ctl === node.control) return hit.t;
  let count = 0;
  let direct = false;
  let hasRamp = false;
  for (const e of graph.edgesOf(node.id)) {
    const def = INFRA_EDGES[e.kind];
    if (def?.mode !== 'road') continue;
    count++;
    if (def.directAccess) direct = true;
    if (def.ramp) hasRamp = true;
  }
  let t;
  if (count < 3) t = 'none';
  else if (node.control === 'merge') t = T_MERGE;
  else if (direct) t = T_INT;
  else if (hasRamp) t = T_MERGE;
  else t = T_JCT;
  cache.types.set(node.id, { ctl: node.control, t });
  return t;
}

// 交差点に集まる道路の方向（単位ベクトル）
function armsOf(graph, node) {
  const arms = [];
  for (const e of roadEdges(graph, node.id)) {
    const p = e.path || [];
    if (p.length < 2) continue;
    const atStart = e.from === node.id;
    // ノードから 0.15km 程度離れた点の方向を使う（細かい折れを無視）
    const seq = atStart ? p : [...p].reverse();
    const o = node.xy;
    let q = toXY(seq[1]);
    for (let i = 1; i < seq.length; i++) {
      q = toXY(seq[i]);
      if (Math.hypot(q[0] - o[0], q[1] - o[1]) >= 0.15) break;
    }
    const dx = q[0] - o[0], dy = q[1] - o[1];
    const L = Math.hypot(dx, dy) || 1;
    arms.push({ edge: e, dir: [dx / L, dy / L], cap: e.capacity || INFRA_EDGES[e.kind]?.capacity || 1, direct: !!INFRA_EDGES[e.kind]?.directAccess });
  }
  return arms;
}

// 一番まっすぐ・太く抜ける2本の組（主道路の軸）を選ぶ
function bestPair(arms, idxs, prefer = null) {
  let best = null;
  for (let a = 0; a < idxs.length; a++) {
    for (let b = a + 1; b < idxs.length; b++) {
      const A = arms[idxs[a]], B = arms[idxs[b]];
      const straight = Math.max(0, -(A.dir[0] * B.dir[0] + A.dir[1] * B.dir[1]));
      let score = Math.min(A.cap, B.cap) * (0.4 + straight) * (A.edge.kind === B.edge.kind ? 1.25 : 1);
      if (prefer && prefer(A) && prefer(B)) score *= 10;
      if (!best || score > best.score) best = { score, i: idxs[a], j: idxs[b] };
    }
  }
  return best;
}

// 各道路の役割（main：主道路の軸、second：2本目の軸、branch：分岐）
const geoCache = new WeakMap();
export function junctionGeometry(graph, node) {
  let byGraph = geoCache.get(graph);
  if (!byGraph || byGraph.ver !== graph._version) { byGraph = { ver: graph._version, map: new Map() }; geoCache.set(graph, byGraph); }
  const hit = byGraph.map.get(node.id);
  if (hit) return hit;
  const arms = armsOf(graph, node);
  const roles = new Map();
  let main = null, second = null;
  if (arms.length >= 2) {
    const all = arms.map((_, i) => i);
    // IC は高速・バイパス側を主道路にする
    const p = bestPair(arms, all, node.kind === 'ic' ? (a) => !a.direct && !INFRA_EDGES[a.edge.kind]?.ramp : (a) => !INFRA_EDGES[a.edge.kind]?.ramp);
    if (p) {
      main = [p.i, p.j];
      const rest = all.filter((i) => i !== p.i && i !== p.j);
      if (rest.length >= 2) {
        const q = bestPair(arms, rest);
        if (q) second = [q.i, q.j];
      }
    }
  }
  arms.forEach((a, i) => roles.set(a.edge.id, main?.includes(i) ? 'main' : second?.includes(i) ? 'second' : 'branch'));
  const out = { arms, roles, main, second, legs: arms.length };
  byGraph.map.set(node.id, out);
  return out;
}

function legsOk(form, legs) {
  if (form.legs === 3) return legs <= 3;
  if (form.legs === 4) return legs >= 4;
  return true;
}

// その地点で選べる形式
// ランプを実際に組んだ IC（自動設計の IC など）。形式は実際のランプの形で決まるので選択しない
export function isBuiltIC(graph, node) {
  if (node?.kind !== 'ic') return false;
  const cache = getJInfoMap(graph);
  const hit = cache.builtIC.get(node.id);
  if (hit !== undefined) return hit;
  const res = graph.edgesOf(node.id).some((e) => INFRA_EDGES[e.kind]?.ramp);
  cache.builtIC.set(node.id, res);
  return res;
}

export function formsFor(graph, node) {
  const t = junctionType(graph, node);
  if (t === T_MERGE) return ['merge'];
  if (t === T_IC && isBuiltIC(graph, node)) return [];
  if (t !== T_INT && t !== T_JCT && t !== T_IC) return [];
  const legs = t === T_IC ? 0 : junctionGeometry(graph, node).legs;
  return JUNCTION_FORM_IDS.filter((id) => {
    const f = JUNCTION_FORMS[id];
    return f.types.includes(t) && (t === T_IC || legsOk(f, legs));
  });
}

export function defaultForm(graph, node) {
  const t = junctionType(graph, node);
  if (t === T_IC) return 'trumpet';
  if (t === T_MERGE) return 'merge';
  if (t === T_JCT) return junctionGeometry(graph, node).legs >= 4 ? 'cloverleaf' : 'trumpet';
  return 'signal';
}

// 現在の形式（無効な組み合わせ＝道路が増えて3方向→4方向になった等は既定の形式）
export function formOf(graph, node) {
  if (!node) return 'signal';
  const cache = getJInfoMap(graph);
  const hit = cache.forms.get(node.id);
  if (hit && hit.ctl === node.control) return hit.form;
  const id = ALIASES[node.control] || node.control;
  const form = (id && JUNCTION_FORMS[id] && formsFor(graph, node).includes(id)) ? id : defaultForm(graph, node);
  cache.forms.set(node.id, { ctl: node.control, form });
  return form;
}

// 互換：グラフなしで呼ばれた場合は保存値のみで判定
export function controlOf(node, graph = null) {
  if (graph) return formOf(graph, node);
  const id = ALIASES[node?.control] || node?.control;
  return JUNCTION_FORMS[id] ? id : 'signal';
}

// 道路ごとの「ランプ・平面部を通る割合」：平面交差は全車、立体なら主道路を抜ける車の一部（右左折）だけ
function rampShare(form, role) {
  if (form.atGrade) return 1;
  if (role === 'main') return form.id === 'merge' ? 0.1 : 0.25;
  if (role === 'second') return form.fullGrade ? 0.25 : 1;
  return 1;
}

const curve = ([b, s], c) => b + s * c * c;

// 道路 edge からこの交差点に出入りするときの遅れ（分）
export function junctionEdgeDelayMin(graph, node, edge) {
  const t = junctionType(graph, node);
  if (t === 'none') return 0;
  const c = Math.min(2.5, Math.max(0, node.congestion || 0));
  // 実際のランプを組んだ IC：ランプ側は料金所、一般道側は軽い信号待ち
  if (t === T_IC && isBuiltIC(graph, node)) {
    const isRamp = edge ? !!INFRA_EDGES[edge.kind]?.ramp : true;
    return isRamp ? 0.35 + 0.6 * c * c : 0.15 + 0.6 * c * c;
  }
  const form = JUNCTION_FORMS[formOf(graph, node)];
  const role = edge ? (junctionGeometry(graph, node).roles.get(edge.id) || 'branch') : 'branch';
  let share = rampShare(form, role);
  const toll = t === T_IC && form.id === 'trumpet' ? 0.25 : 0; // 料金所
  // 交差点の制御（D5）：右折レーン・右折禁止・優先道路
  let rampMult = 1, extra = 0;
  if (node.jopt?.length && junctionOptionAllowed(form, t)) {
    const fx = junctionOptEffects(node);
    rampMult = fx.delayMult;
    if (role === 'main') share *= fx.mainShareMult;
    else extra = fx.sideExtraMin;
  }
  return curve(form.through, c) * (1 - share) + (curve(formRamp(form, t), c) * rampMult + toll) * share + extra;
}

// IC のランプ（一般道側）から出入りするときの遅れ
export function rampDelayMin(graph, node) {
  return junctionEdgeDelayMin(graph, node, null);
}

// 交差点を1回通過するときの平均的な遅れ（分）：交通量で重み付け
export function junctionDelayMin(graph, node) {
  if (junctionType(graph, node) === 'none') return 0;
  const geo = junctionGeometry(graph, node);
  let w = 0, s = 0;
  for (const a of geo.arms) {
    const f = Math.max(1, (a.edge.flowPassenger || 0) + (a.edge.flowFreight || 0));
    w += f;
    s += f * junctionEdgeDelayMin(graph, node, a.edge);
  }
  return w > 0 ? s / w : rampDelayMin(graph, node);
}

// 主道路をそのまま抜ける遅れと、平面部・ランプを通る遅れ（表示用）
export function junctionDelayBreakdown(graph, node) {
  const geo = junctionGeometry(graph, node);
  const mainArm = geo.main ? geo.arms[geo.main[0]] : null;
  return {
    main: mainArm ? junctionEdgeDelayMin(graph, node, mainArm.edge) : null,
    side: rampDelayMin(graph, node),
    mainKind: mainArm ? mainArm.edge.kind : null,
  };
}

const flowOf = (e) => (e.flowPassenger || 0) + (e.flowFreight || 0) * 1.5;

// 交差点・JCT・IC の交通量（平面部・ランプを通る量）・処理容量・混雑率・維持費を更新
export function updateJunctionLoads(graph) {
  for (const n of graph.nodes.values()) {
    const t = junctionType(graph, n);
    if (t === 'none') continue;
    const form = JUNCTION_FORMS[formOf(graph, n)];
    const def = INFRA_NODES[n.kind];
    const geo = junctionGeometry(graph, n);
    n.capacity = def.capacity * (n.level || 1) * formCapMult(form, t) * (junctionOptionAllowed(form, t) ? junctionOptCapMult(n) : 1);
    n.upkeep = Math.max(0, (n.fixed ? 0 : def.upkeep * (n.level || 1)) + formUpkeep(form, t));
    let total = 0, load = 0;
    for (const a of geo.arms) {
      const f = flowOf(a.edge);
      total += f;
      load += f * rampShare(form, geo.roles.get(a.edge.id));
    }
    if (t === T_IC && isBuiltIC(graph, n)) {
      let rl = 0;
      for (const a of geo.arms) if (INFRA_EDGES[a.edge.kind]?.ramp) rl += flowOf(a.edge);
      n.rampLoad = Math.round(rl);
      n.congestion = n.capacity > 0 ? Math.min(3, Math.max(n.ridership || 0, n.rampLoad) / n.capacity) : 0;
      continue;
    }
    if (t === T_IC) {
      // IC：一般道側（直結・ランプ）の乗り降り。本線の前後の交通量の差でも推定
      let branch = 0;
      const mains = [];
      for (const a of geo.arms) (geo.roles.get(a.edge.id) === 'main' ? mains.push(flowOf(a.edge)) : (branch += flowOf(a.edge)));
      const diff = mains.length === 2 ? Math.abs(mains[0] - mains[1]) : 0;
      n.rampLoad = Math.round(Math.max(branch, diff));
      // 周辺から直接 IC を使う交通（ridership）と一般道からの乗り降りは重なるので大きい方
      n.congestion = n.capacity > 0 ? Math.min(3, Math.max(n.ridership || 0, n.rampLoad) / n.capacity) : 0;
      continue;
    }
    n.ridership = Math.round(total / 2);
    n.rampLoad = Math.round(load / 2);
    n.congestion = n.capacity > 0 ? Math.min(3, n.rampLoad / n.capacity) : 0;
  }
}

// ---------------- 地図表示 ----------------
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const perp = (d) => [-d[1], d[0]];
const norm = (d) => { const L = Math.hypot(d[0], d[1]) || 1; return [d[0] / L, d[1] / L]; };

// 座標の出力先（地図用は経緯度、アイコン用はそのままの平面座標）
let OUT = toLL;

function ring(cxy, rKm, steps = 20, a0 = 0, a1 = Math.PI * 2, r1 = rKm) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const a = a0 + (a1 - a0) * u;
    const r = rKm + (r1 - rKm) * u;
    out.push(OUT([cxy[0] + Math.cos(a) * r, cxy[1] + Math.sin(a) * r]));
  }
  return out;
}
function bezier(p0, p1, p2, steps = 12) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps, v = 1 - u;
    out.push(OUT([v * v * p0[0] + 2 * u * v * p1[0] + u * u * p2[0], v * v * p0[1] + 2 * u * v * p1[1] + u * u * p2[1]]));
  }
  return out;
}
const line = (s, coords) => ({ type: 'Feature', properties: { s }, geometry: { type: 'LineString', coordinates: coords } });

// 形式ごとの模式的な形（ランプ・ループ・高架）
function formShapes(ctx, formId, type) {
  const { c, arms, mainA, mainB, others } = ctx;
  const branch = ctx.branch || others[0]?.dir || perp(mainA);
  const sc = type === T_JCT ? 1.3 : 1;
  const out = [];
  const deck = (d1, d2, k = 0.16 * sc) => out.push(line('deck', [OUT(add(c, d1, k)), OUT(add(c, d2, k))]));
  switch (formId) {
    case 'roundabout':
      out.push(line('ring', ring(c, 0.06)));
      break;
    case 'flyover':
      deck(mainA, mainB, 0.2);
      break;
    case 'diamond': {
      deck(mainA, mainB, 0.22);
      const side = others[0]?.dir || branch;
      const sideB = others[1]?.dir || [-side[0], -side[1]];
      // ひし形のランプ：主道路の前後の点と交差道路の左右の点を結ぶ
      for (const m of [mainA, mainB]) {
        for (const s of [side, sideB]) {
          out.push(line('ramp', [OUT(add(c, m, 0.22 * sc)), OUT(add(c, s, 0.09 * sc))]));
        }
      }
      break;
    }
    case 'trumpet': {
      // 分岐とどちらかの主道路の間にループ、反対側に直結ランプ
      const r = 0.075 * sc;
      const lc = add(c, norm(add(branch, mainA)), r * 1.35);
      out.push(line('loop', ring(lc, r, 18)));
      out.push(line('ramp', bezier(add(c, branch, 0.26 * sc), add(c, norm(add(branch, mainB)), 0.1 * sc), add(c, mainB, 0.26 * sc))));
      deck(mainA, mainB, 0.12 * sc);
      break;
    }
    case 'y_direct':
      for (const m of [mainA, mainB]) {
        out.push(line('ramp', bezier(add(c, branch, 0.3 * sc), add(c, norm(add(branch, m)), 0.08 * sc), add(c, m, 0.3 * sc))));
      }
      break;
    case 'cloverleaf': {
      const r = (type === T_JCT ? 0.12 : 0.09);
      for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
        out.push(line(type === T_JCT ? 'jct' : 'loop', ring([c[0] + sx * r * 1.05, c[1] + sy * r * 1.05], r, 16)));
      }
      break;
    }
    case 'turbine': {
      // 右折ランプ：手前で左へ分かれ、交差点の中心のまわりを時計回りに大きく回り込み（2本の本線を高架でまたぐ）、
      // 右隣の方向の道路へ合流する。4本が同じ向きに渦を巻く。左折は四隅の短い直結ランプ
      const ds = (arms.length >= 4 ? arms.map((a) => a.dir) : [mainA, branch, mainB, [-branch[0], -branch[1]]])
        .map((d) => ({ d, a: Math.atan2(d[1], d[0]) }))
        .sort((p, q) => p.a - q.a);
      const D = 0.5 * sc, r = 0.15 * sc, r2 = 0.3 * sc, off = 0.025 * sc, sw = (35 * Math.PI) / 180, sw0 = (70 * Math.PI) / 180;
      const at = (th, rr = r) => [c[0] + Math.cos(th) * rr, c[1] + Math.sin(th) * rr];
      const cw = (th) => [Math.sin(th), -Math.cos(th)]; // 時計回りの接線
      const rotCW = (d) => [d[1], -d[0]];
      const rotCCW = (d) => [-d[1], d[0]];
      const cubic = (p0, p1, p2, p3, steps = 10) => {
        const o = [];
        for (let i = 0; i <= steps; i++) {
          const u = i / steps, v = 1 - u;
          o.push([v * v * v * p0[0] + 3 * v * v * u * p1[0] + 3 * v * u * u * p2[0] + u * u * u * p3[0],
            v * v * v * p0[1] + 3 * v * v * u * p1[1] + 3 * v * u * u * p2[1] + u * u * u * p3[1]]);
        }
        return o;
      };
      for (let k = 0; k < ds.length; k++) {
        const I = ds[k], J = ds[(k + 1) % ds.length]; // J は反時計回りの隣（右折先）
        const ui = I.d, uj = J.d;
        // 本線から分かれる点（進入側＝時計回り側）と合流点（反時計回り側）
        const p0 = add(add(c, ui, D), rotCW(ui), off);
        const p3 = add(add(c, uj, D), rotCCW(uj), off);
        const th0 = I.a - sw0;
        let th1 = J.a + sw;
        while (th1 >= th0) th1 -= Math.PI * 2;
        // 内側から外側へ半径を広げる渦巻き（隣のランプと重ならない）
        const a0 = at(th0, r), a1 = at(th1, r2);
        const h = (D - r) * 0.6, h2 = (D - r2) * 0.8;
        const lead = cubic(p0, add(p0, ui, -h * 0.9), add(a0, cw(th0), -h * 0.45), a0, 14);
        const arc = [];
        const steps = 32;
        for (let i = 1; i < steps; i++) { const t = i / steps; arc.push(at(th0 + (th1 - th0) * t, r + (r2 - r) * t)); }
        const tail = cubic(a1, add(a1, cw(th1), h2), add(p3, uj, -h2), p3);
        out.push(line('deck', [...lead, ...arc, ...tail].map((p) => OUT(p))));
        // 左折（時計回りの隣へ）は四隅の短い直結ランプ
        const P = ds[(k - 1 + ds.length) % ds.length].d;
        const q0 = add(add(c, ui, D * 0.85), rotCW(ui), off * 2);
        const q3 = add(add(c, P, D * 0.85), rotCCW(P), off * 2);
        out.push(line('ramp', cubic(q0, add(q0, ui, -D * 0.35), add(q3, P, -D * 0.35), q3).map((p) => OUT(p))));
      }
      break;
    }
    case 'stack': {
      // 隣り合う方向を結ぶ直結ランプ（外側）と、中心を横切る高架ランプ（内側）
      const ds = arms.length >= 4 ? arms.map((a) => a.dir) : [mainA, branch, mainB, [-branch[0], -branch[1]]];
      const ang = ds.map((d) => Math.atan2(d[1], d[0]));
      const order = ds.map((_, i) => i).sort((i, j) => ang[i] - ang[j]);
      for (let k = 0; k < order.length; k++) {
        const d1 = ds[order[k]], d2 = ds[order[(k + 1) % order.length]];
        out.push(line('ramp', bezier(add(c, d1, 0.28 * sc), add(c, norm(add(d1, d2)), 0.16 * sc), add(c, d2, 0.28 * sc))));
        out.push(line('deck', bezier(add(add(c, d1, 0.24 * sc), perp(d1), 0.03), add(c, norm(add(d1, d2)), -0.03), add(add(c, d2, 0.24 * sc), perp(d2), -0.03), 10)));
      }
      break;
    }
    case 'smart':
      out.push(line('ramp', [OUT(add(c, mainA, 0.1)), OUT(add(c, branch, 0.12)), OUT(add(c, mainB, 0.1))]));
      break;
    default:
      break;
  }
  return out;
}


// 形式を表す小さなアイコン用の模式図（主道路を横向き、分岐を上向きに置いた平面座標 km）
export function junctionPictogram(formId, type) {
  const f = JUNCTION_FORMS[formId];
  const four = f && (f.legs === 4 || (f.legs === 0 && type === T_INT));
  const otherDirs = four ? [[0, 1], [0, -1]] : [[0, 1]];
  const ctx = {
    c: [0, 0],
    mainA: [1, 0],
    mainB: [-1, 0],
    others: otherDirs.map((dir) => ({ dir })),
    arms: [[1, 0], [-1, 0], ...otherDirs].map((dir) => ({ dir })),
    branch: [0, 1],
  };
  const prev = OUT;
  OUT = (xy) => [xy[0], xy[1]];
  try {
    const shapes = formShapes(ctx, formId, type).map((ft) => ({ s: ft.properties.s, pts: ft.geometry.coordinates }));
    const roads = [{ main: true, pts: [[-1, 0], [1, 0]] }, ...otherDirs.map((d) => ({ main: false, pts: [[0, 0], d] }))];
    return { shapes, roads, scale: type === T_JCT ? 1.3 : 1 };
  } finally {
    OUT = prev;
  }
}

export function junctionFeatures(graph) {
  // 形式は地図上に縮尺どおりの形を描かず（実際の道路と食い違うため）、交差点の脇のアイコンで示す
  const points = [];
  for (const n of graph.nodes.values()) {
    const t = junctionType(graph, n);
    if (t === 'none') continue;
    const ctl = formOf(graph, n);
    const badge = ctl !== 'signal' && ctl !== 'merge' && !(t === T_IC && isBuiltIC(graph, n));
    points.push({ type: 'Feature', properties: { id: n.id, jt: t, ctl, name: n.name || '', badge, icon: badge ? `jf-${t}-${ctl}` : '' }, geometry: { type: 'Point', coordinates: n.ll } });
  }
  return {
    points: { type: 'FeatureCollection', features: points },
    shapes: { type: 'FeatureCollection', features: [] },
  };
}

// IC と近くの一般道（直接アクセス可能な道路）を結ぶランプ。IC に一般道を直接つないでいない古いセーブも高速に乗れるようにする
const rampCache = new WeakMap();
export function rampLinks(graph, maxKm = 0.8) {
  const hit = rampCache.get(graph);
  if (hit && hit.ver === graph._version) return hit.out;
  const out = [];
  rampCache.set(graph, { ver: graph._version, out });
  // 一般道やランプが直接つながっている IC は対象外
  const ics = [...graph.nodes.values()].filter((n) => n.kind === 'ic' && !graph.edgesOf(n.id).some((e) => INFRA_EDGES[e.kind]?.directAccess || INFRA_EDGES[e.kind]?.ramp));
  if (!ics.length) return out;
  const roadNodes = [];
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'road' || n.kind === 'ic') continue;
    if (graph.edgesOf(n.id).some((e) => INFRA_EDGES[e.kind]?.directAccess)) roadNodes.push(n);
  }
  for (const ic of ics) {
    let best = null;
    for (const n of roadNodes) {
      const d = Math.hypot(n.xy[0] - ic.xy[0], n.xy[1] - ic.xy[1]);
      if (d <= maxKm && (!best || d < best.d)) best = { n, d };
    }
    if (best) out.push({ from: ic.id, to: best.n.id, timeMin: 1 + (best.d / 40) * 60 });
  }
  return out;
}
