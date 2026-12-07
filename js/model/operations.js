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
