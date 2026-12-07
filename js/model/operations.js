// 列車運行の制約：車種による所要時間、終点の折り返し能力、環状運転、追い越し（待避線）。DOM 非依存
import { lineStock, stopLossMin } from '../config/rollingStock.js';

const isStationKind = (k) => k === 'station' || k === 'shinkansen_station';

// 終点の折り返し能力（本/時）：駅の規模（ホームの面・線数）で決まる
export const TURNBACK_TPH = { 1: 12, 2: 20, 3: 30 };
export const turnbackCap = (node) => TURNBACK_TPH[Math.max(1, Math.min(3, node?.level || 1))];
// 折り返しに要る時間（分）
export const TURN_MIN = 5;

// 停車駅リストの最初と最後が同じなら環状系統
export const isLoopLine = (line) => Array.isArray(line?.stops) && line.stops.length >= 4 && line.stops[0] === line.stops[line.stops.length - 1];

// エッジ 1 本を、ある車種で走る時間（分）。設計速度より車両の最高速度が低ければ遅くなる
export function edgeRunMin(edge, stock) {
  const design = Math.max(10, edge.designSpeedKmh || 60);
  const v = Math.min(design, stock.vmax);
  return Math.max(0.05, edge.freeFlowTimeMin || (edge.lengthKm / design) * 60) * (design / v);
}

// 系統の所要時間（片道・分）と、停車駅ごとの到着時刻（経路距離 s・時刻 t の表）
export function lineRunTimes(graph, line) {
  const r = line.route;
  const stock = lineStock(line);
  const stopSet = new Set(r.stations);
  let t = 0;
  let s = 0;
  const marks = [{ nodeId: r.nodeIds[0], s: 0, t: 0, stop: true }];
  const perEdge = [];
  for (let i = 0; i < r.edgeIds.length; i++) {
    const e = graph.getEdge(r.edgeIds[i]);
    if (!e) continue;
    const run = edgeRunMin(e, stock);
    const nid = r.nodeIds[i + 1];
    const stop = stopSet.has(nid) && i < r.edgeIds.length - 1;
    const loss = stop ? stopLossMin(stock, Math.min(stock.vmax, e.designSpeedKmh || 60)) : 0;
    perEdge.push({ edgeId: e.id, run, loss, stopAtEnd: stop, len: e.lengthKm });
    t += run + loss;
    s += e.lengthKm;
    marks.push({ nodeId: nid, s, t, stop: stop || i === r.edgeIds.length - 1 });
  }
  return { timeMin: t, marks, perEdge };
}

// 必要編成数：ラッシュ時の本数で 1 周するのに要る列車（環状は内回り・外回りの 2 方向）
export function trainsNeeded(line) {
  if (!line?.valid) return 0;
  const tph = line.tph || 1;
  if (line.loop) return 2 * Math.max(1, Math.ceil((line.route.timeMin * tph) / 60));
  return Math.max(1, Math.ceil(((line.route.timeMin + TURN_MIN) * 2 * tph) / 60));
}

// 終点の折り返し：駅ごとに終点として折り返す系統の本数を合計し、能力を超えたら超えた分は運転できない
// → line.turnFactor（0〜1）、line.turnLimit = { nodeId, cap, tph }
export function applyTurnback(graph, lines) {
  const byNode = new Map();
  for (const l of lines) {
    l.turnFactor = 1;
    l.turnLimit = null;
    if (!l.valid || l.loop) continue;
    const ends = [l.route.nodeIds[0], l.route.nodeIds[l.route.nodeIds.length - 1]];
    for (const nid of ends) {
      if (!byNode.has(nid)) byNode.set(nid, []);
      byNode.get(nid).push(l);
    }
  }
  const out = [];
  for (const [nid, ls] of byNode) {
    const n = graph.getNode(nid);
    if (!n) continue;
    const tph = ls.reduce((a, l) => a + (l.tph || 0), 0);
    const cap = turnbackCap(n);
    n.turnTph = tph;
    n.turnCap = cap;
    if (tph <= cap) continue;
    const f = cap / tph;
    out.push({ nodeId: nid, cap, tph });
    for (const l of ls) {
      if (f < l.turnFactor) {
        l.turnFactor = f;
        l.turnLimit = { nodeId: nid, cap, tph };
      }
    }
  }
  return out;
}

// 追い越し：同じ線路を速い系統と遅い系統が走ると、速い列車は遅い列車に追いつき、
// 待避線のある駅（島式 2 面 4 線以上）か分岐点まで後ろについて走らされる。
// 遅れの期待値 ≒ 区間で縮まる時間差 Δ × 追いつく確率 min(1, Δ × 遅い系統の本数 / 60)
// → line.passDelayMin と line.overtakes = [{ slowId, delayMin, fromId, toId }]
export function applyOvertaking(graph, lines) {
  const valid = lines.filter((l) => l.valid && l._ops);
  for (const l of valid) { l.passDelayMin = 0; l.overtakes = []; }
  // エッジごとの「その系統がそのエッジにかける時間（走行＋その先の駅での停車ロス）」
  const tOn = new Map(); // lineId → Map(edgeId → min)
  for (const l of valid) {
    const m = new Map();
    for (const pe of l._ops.perEdge) m.set(pe.edgeId, pe.run + pe.loss);
    tOn.set(l.id, m);
  }
  const canPass = (nid) => {
    const n = graph.getNode(nid);
    return !n || !isStationKind(n.kind) ? false : (n.level || 1) >= 2;
  };
  for (const F of valid) {
    const tf = tOn.get(F.id);
    for (const S of valid) {
      if (S === F) continue;
      const ts = tOn.get(S.id);
      // 平均速度で速い方を F とする（同じなら追い越しは起きない）
      if (S.route.timeMin / Math.max(0.1, S.route.lengthKm) <= F.route.timeMin / Math.max(0.1, F.route.lengthKm) * 1.02) continue;
      let acc = 0;
      let from = null;
      const flush = (toId) => {
        if (acc > 0.05) {
          const d = acc * Math.min(1, (acc * (S.tph || 1)) / 60);
          if (d > 0.05) {
            F.passDelayMin += d;
            F.overtakes.push({ slowId: S.id, delayMin: Math.round(d * 10) / 10, fromId: from, toId });
          }
        }
        acc = 0;
        from = null;
      };
      const r = F.route;
      for (let i = 0; i < r.edgeIds.length; i++) {
        const eid = r.edgeIds[i];
        if (ts.has(eid)) {
          if (from === null) from = r.nodeIds[i];
          acc += Math.max(0, ts.get(eid) - tf.get(eid));
        } else if (from !== null) {
          flush(r.nodeIds[i]);
        }
        if (from !== null && canPass(r.nodeIds[i + 1])) flush(r.nodeIds[i + 1]);
      }
      if (from !== null) flush(r.nodeIds[r.nodeIds.length - 1]);
    }
    F.passDelayMin = Math.round(F.passDelayMin * 10) / 10;
  }
}

// ---------- 平面交差の支障と立体交差化（D2） ----------
// 複線の分岐・合流を平面で組むと、分岐していく列車が反対方向の線路を横切るため、
// その間は対向列車が通れない。分岐点を通る系統の本数の合計が多いほど待ちが増え、上限を超えると運転できない。
// 立体交差（フライオーバー）にすると支障はなくなる。分岐する線路どうしの層（D1）が違えば最初から立体交差
export const FLAT_JUNCTION_TPH = 30;
export const FLYOVER_COST = 6e9;
export const FLYOVER_UPKEEP = 6e7;
const MAX_JUNCTION_DELAY_MIN = 4;

const edgeLevel = (e) => e?.lvl ?? (e?.grade === 'elevated' ? 1 : e?.grade === 'underground' ? -1 : 0);

// 支障の度合い ρ（本数 / 上限）から、1 列車あたりの平均の待ち時間（分）
export function junctionDelayMin(tph, cap = FLAT_JUNCTION_TPH) {
  const rho = tph / Math.max(1, cap);
  if (rho <= 0) return 0;
  if (rho >= 0.95) return MAX_JUNCTION_DELAY_MIN;
  return Math.min(MAX_JUNCTION_DELAY_MIN, (rho * rho) / (1 - rho));
}

// 系統ごとの分岐点の通り方（入ってくる線路 → 出ていく線路）
function junctionMoves(line) {
  const r = line.route;
  const out = [];
  const n = r.edgeIds.length;
  for (let i = 1; i < n; i++) out.push({ nodeId: r.nodeIds[i], a: r.edgeIds[i - 1], b: r.edgeIds[i] });
  if (line.loop && n >= 2) out.push({ nodeId: r.nodeIds[0], a: r.edgeIds[n - 1], b: r.edgeIds[0] });
  return out;
}

// → node.flatJunction / junctionTph / junctionCap / junctionDelayMin / junctionLines、
//    line.junctionDelays = [{ nodeId, delayMin }]、line.passDelayMin に加算、上限超過は line.turnFactor を絞る
export function applyJunctionConflicts(graph, lines) {
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'rail') continue;
    n.flatJunction = false;
    n.gradeSeparated = false;
    n.junctionTph = 0;
    n.junctionCap = FLAT_JUNCTION_TPH;
    n.junctionDelayMin = 0;
    n.junctionLines = [];
  }
  const byNode = new Map();
  for (const l of lines) {
    l.junctionDelays = [];
    l.junctionLimit = null;
    if (!l.valid || !l.route) continue;
    for (const m of junctionMoves(l)) {
      if (m.a === m.b) continue;
      if (!byNode.has(m.nodeId)) byNode.set(m.nodeId, []);
      byNode.get(m.nodeId).push({ line: l, a: m.a, b: m.b });
    }
  }
  const out = [];
  for (const [nid, moves] of byNode) {
    const n = graph.getNode(nid);
    if (!n) continue;
    const railEdges = graph.edgesOf(nid).filter((e) => e.mode === 'rail');
    if (railEdges.length < 3) continue;
    // 互いに支障する通り方：1 本の線路を共有し、もう 1 本が違う（同じ線路から別々の方向へ分かれる・合流する）
    const involved = new Set();
    let separated = false;
    for (let i = 0; i < moves.length; i++) {
      for (let j = i + 1; j < moves.length; j++) {
        const p = moves[i], q = moves[j];
        if (p.line === q.line) continue;
        const ps = [p.a, p.b], qs = [q.a, q.b];
        const shared = ps.filter((x) => qs.includes(x));
        if (shared.length !== 1) continue;
        const pOther = graph.getEdge(ps.find((x) => x !== shared[0]));
        const qOther = graph.getEdge(qs.find((x) => x !== shared[0]));
        const sh = graph.getEdge(shared[0]);
        // 単線どうしの分岐は単線区間の制約で扱う
        if ((sh?.tracks || 2) < 2) continue;
        if (n.flyover || edgeLevel(pOther) !== edgeLevel(qOther)) { separated = true; continue; }
        involved.add(p.line);
        involved.add(q.line);
      }
    }
    if (separated && !involved.size) n.gradeSeparated = true;
    if (!involved.size) continue;
    const ls = [...involved];
    const tph = ls.reduce((a, l) => a + (l.tph || 0) * (l.turnFactor ?? 1), 0);
    const cap = FLAT_JUNCTION_TPH;
    const d = Math.round(junctionDelayMin(tph, cap) * 10) / 10;
    n.flatJunction = true;
    n.junctionTph = Math.round(tph * 10) / 10;
    n.junctionCap = cap;
    n.junctionDelayMin = d;
    n.junctionLines = ls.map((l) => l.id);
    out.push({ nodeId: nid, tph, cap, delayMin: d });
    for (const l of ls) {
      if (d > 0) {
        l.junctionDelays.push({ nodeId: nid, delayMin: d });
        l.passDelayMin = Math.round(((l.passDelayMin || 0) + d) * 10) / 10;
      }
      if (tph > cap) {
        const f = (l.turnFactor ?? 1) * (cap / tph);
        if (f < (l.turnFactor ?? 1)) {
          l.turnFactor = f;
          l.junctionLimit = { nodeId: nid, cap, tph };
        }
      }
    }
  }
  return out;
}

export function flyoverUpkeepPerYear(graph) {
  let s = 0;
  for (const n of graph.nodes.values()) if (n.flyover) s += FLYOVER_UPKEEP;
  return s;
}
