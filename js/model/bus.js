// 路線バス・BRT：道路上を走る系統。経路は道路網の最短経路、バス停は経路沿いに約 400m 間隔で自動配置し、
// 手動で追加・削除できる（キロ程 s で持つ）。鉄道駅の近くを通ると、バス停周辺から駅までのアクセスリンク
// （徒歩＋待ち＋乗車）を作り、駅勢圏を広げるフィーダーになる。DOM 非依存
import { busEdgeTimeMin } from './roadDetails.js';
import { INFRA_EDGES } from '../config/constants.js';
import { runDijkstra } from '../sim/network.js';
import { toXY } from '../geo.js';

export const BUS_STOP_SPACING_KM = 0.4;
export const BUS_STOP_MERGE_KM = 0.08;   // これより近いバス停はまとめる／クリック判定
export const BUS_WALK_KM = 0.45;         // バス停まで歩く範囲
export const BUS_STATION_KM = 0.35;      // 駅前とみなすバス停の距離
export const BUS_STOP_LOSS_MIN = 0.4;    // 1 停留所あたりの停車・加減速ロス
export const BUS_FARE_YEN = 220;         // 1 乗車の基本運賃（系統の運賃倍率を掛ける）
export const BUS_VMAX_KMH = 50;

const isStation = (n) => n && (n.kind === 'station' || n.kind === 'shinkansen_station');
const isRoadNode = (n) => n && n.mode === 'road';
export const isBusLine = (line) => line?.mode === 'bus';

// 道路網（一方通行を考慮）。混雑した実効所要時間で走る
const adjCache = new WeakMap();
function roadAdjacency(graph) {
  const cached = adjCache.get(graph);
  if (cached && cached.ver === graph._version) return cached.adj;
  const adj = new Map();
  for (const id of graph.nodes.keys()) adj.set(id, []);
  for (const e of graph.edges.values()) {
    const def = INFRA_EDGES[e.kind];
    if (def?.mode !== 'road' || !def.directAccess) continue; // 路線バスは一般道（沿道から乗り降りできる道路）を走る
    const t = Math.max(0.05, e.freeFlowTimeMin || (e.lengthKm / 40) * 60);
    adj.get(e.from)?.push({ to: e.to, timeMin: t, edgeId: e.id });
    if (!e.oneway) adj.get(e.to)?.push({ to: e.from, timeMin: t, edgeId: e.id });
  }
  adjCache.set(graph, { ver: graph._version, adj });
  return adj;
}

// 駅をクリックしたら、駅前の道路ノード（0.8km 以内でいちばん近い交差点）から発着する
export function busNodeFor(graph, nodeId) {
  const n = graph.getNode(nodeId);
  if (!n) return null;
  if (isRoadNode(n)) return n.id;
  const hit = graph.findNearestNode(n.ll, 0.8, (x) => isRoadNode(x) && graph.edgesOf(x.id).some((e) => INFRA_EDGES[e.kind]?.directAccess));
  return hit ? hit.node.id : null;
}

export function roadRoute(graph, fromId, toId) {
  if (fromId === toId) return { edgeIds: [], nodeIds: [fromId], timeMin: 0, lengthKm: 0 };
  const { dist, prev } = runDijkstra(roadAdjacency(graph), fromId, 100000);
  if (!dist.has(toId)) return null;
  const edgeIds = [];
  const nodeIds = [toId];
  let cur = toId;
  let guard = 0;
  while (cur !== fromId && guard++ < 20000) {
    const st = prev.get(cur);
    if (!st) return null;
    edgeIds.push(st.edgeId);
    cur = st.from;
    nodeIds.push(cur);
  }
  edgeIds.reverse();
  nodeIds.reverse();
  let lengthKm = 0;
  for (const id of edgeIds) lengthKm += graph.getEdge(id)?.lengthKm || 0;
  return { edgeIds, nodeIds, timeMin: dist.get(toId), lengthKm };
}

// 経路の折れ線（xy）・累積距離
export function routePolyline(graph, edgeIds, nodeIds) {
  const xy = [];
  edgeIds.forEach((id, i) => {
    const e = graph.getEdge(id);
    if (!e?.path) return;
    const pts = e.from === nodeIds[i] ? e.path : [...e.path].reverse();
    for (let k = xy.length ? 1 : 0; k < pts.length; k++) xy.push(toXY(pts[k]));
  });
  const cum = new Float64Array(xy.length);
  for (let i = 1; i < xy.length; i++) cum[i] = cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
  return { xy, cum, len: xy.length ? cum[xy.length - 1] : 0 };
}

export function pointAtS({ xy, cum }, s) {
  if (!xy.length) return [0, 0];
  if (s <= 0) return xy[0];
  const len = cum[cum.length - 1];
  if (s >= len) return xy[xy.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  const u = (s - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
  return [xy[lo][0] + (xy[hi][0] - xy[lo][0]) * u, xy[lo][1] + (xy[hi][1] - xy[lo][1]) * u];
}

// 折れ線上で点 p にいちばん近いキロ程と距離
export function projectS({ xy, cum }, p) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < xy.length - 1; i++) {
    const ax = xy[i][0], ay = xy[i][1];
    const dx = xy[i + 1][0] - ax, dy = xy[i + 1][1] - ay;
    const L2 = dx * dx + dy * dy || 1e-12;
    const u = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2));
    const d = Math.hypot(ax + dx * u - p[0], ay + dy * u - p[1]);
    if (d < bd) { bd = d; best = cum[i] + (cum[i + 1] - cum[i]) * u; }
  }
  return { s: best, d: bd };
}

// バス停の位置（キロ程）：両端＋約 400m 間隔の自動配置＋手動追加 − 手動削除
export function busStopPositions(len, { extraStops = [], removedStops = [] } = {}) {
  if (!(len > 0)) return [0];
  const n = Math.max(1, Math.round(len / BUS_STOP_SPACING_KM));
  const auto = [];
  for (let i = 0; i <= n; i++) auto.push({ s: (len * i) / n, auto: true });
  const removed = (s) => removedStops.some((r) => Math.abs(r - s) < BUS_STOP_MERGE_KM);
  const out = auto.filter((x, i) => i === 0 || i === auto.length - 1 || !removed(x.s));
  for (const s of extraStops) {
    if (!(s > 0 && s < len)) continue;
    if (out.some((x) => Math.abs(x.s - s) < BUS_STOP_MERGE_KM)) continue;
    out.push({ s, auto: false });
  }
  return out.sort((a, b) => a.s - b.s);
}

// 系統の経路：クリックした地点（道路ノード／駅）を順に道路の最短経路で結ぶ
export function computeBusRoute(graph, line) {
  const pts = line.stops.filter((id) => graph.getNode(id));
  const bad = (reason, extra = {}) => ({ valid: false, reason, stops: pts, edgeIds: [], nodeIds: [], lengthKm: 0, timeMin: 0, stations: [], passed: [], busStops: [], ...extra });
  if (pts.length < 2) return bad('stops');
  const roadIds = pts.map((id) => busNodeFor(graph, id));
  if (roadIds.some((x) => !x)) return bad('noroad', { brokenAt: roadIds.findIndex((x) => !x) });
  const edgeIds = [];
  const nodeIds = [roadIds[0]];
  for (let i = 1; i < roadIds.length; i++) {
    const seg = roadRoute(graph, roadIds[i - 1], roadIds[i]);
    if (!seg) return bad('disconnected', { brokenAt: i });
    edgeIds.push(...seg.edgeIds);
    nodeIds.push(...seg.nodeIds.slice(1));
  }
  if (!edgeIds.length) return bad('stops');
  const poly = routePolyline(graph, edgeIds, nodeIds);
  const lengthKm = poly.len;
  const loop = pts.length >= 3 && pts[0] === pts[pts.length - 1];
  const stopsS = busStopPositions(lengthKm, line);
  // 走行時間：道路の実効所要時間（渋滞込み）、ただしバスの最高速度を超えない
  let runMin = 0;
  const edgeT = [];
  let acc = 0;
  for (let i = 0; i < edgeIds.length; i++) {
    const e = graph.getEdge(edgeIds[i]);
    // バス専用レーンの区間は渋滞の影響を受けない（D5）
    const t = Math.max(busEdgeTimeMin(e), (e.lengthKm / BUS_VMAX_KMH) * 60);
    runMin += t;
    acc += e.lengthKm;
    edgeT.push({ km: acc, t: runMin });
  }
  // キロ程 → 走行時刻（停車ロスを足す）
  const timeAt = (s) => {
    let prevKm = 0, prevT = 0;
    for (const x of edgeT) {
      if (s <= x.km) return prevT + ((s - prevKm) / Math.max(1e-9, x.km - prevKm)) * (x.t - prevT);
      prevKm = x.km; prevT = x.t;
    }
    return runMin;
  };
  const busStops = stopsS.map((x, i) => {
    const p = pointAtS(poly, x.s);
    return { s: x.s, auto: x.auto, xy: p, t: timeAt(x.s) + i * BUS_STOP_LOSS_MIN };
  });
  // 駅前を通る（バス停から 350m 以内の）鉄道駅
  const stations = [];
  for (const n of graph.nodes.values()) {
    if (!isStation(n)) continue;
    let best = null;
    for (let i = 0; i < busStops.length; i++) {
      const d = Math.hypot(busStops[i].xy[0] - n.xy[0], busStops[i].xy[1] - n.xy[1]);
      if (d <= BUS_STATION_KM && (!best || d < best.d)) best = { i, d };
    }
    if (best) { stations.push(n.id); busStops[best.i].stationId = n.id; busStops[best.i].stationWalkKm = best.d; }
  }
  const timeMin = busStops.length ? busStops[busStops.length - 1].t : runMin;
  return { valid: true, bus: true, loop, stops: pts, edgeIds, nodeIds, stations, passed: [], busStops, lengthKm, timeMin, baseTimeMin: timeMin };
}

// フィーダーのアクセスリンク：バス停の徒歩圏の道路ノード → バスで駅前へ → 駅
// { from: 道路ノード, to: 駅, timeMin, distKm, transfer: true, bus: lineId }
export function busFeederLinks(graph, lines) {
  const best = new Map(); // `${from}|${to}` → link
  const roadNodes = [...graph.nodes.values()].filter((n) => isRoadNode(n));
  for (const line of lines) {
    if (!isBusLine(line) || !line.valid) continue;
    const r = line.route;
    const stops = r.busStops || [];
    const served = stops.map((st, i) => (st.stationId ? i : -1)).filter((i) => i >= 0);
    if (!served.length) continue;
    const tph = Math.max(0.5, line.effTph || line.tph || 1);
    const wait = Math.min(20, 30 / tph);
    for (const n of roadNodes) {
      // いちばん近いバス停（徒歩圏内）
      let si = -1, sd = Infinity;
      for (let i = 0; i < stops.length; i++) {
        const d = Math.hypot(stops[i].xy[0] - n.xy[0], stops[i].xy[1] - n.xy[1]);
        if (d < sd) { sd = d; si = i; }
      }
      if (si < 0 || sd > BUS_WALK_KM) continue;
      for (const k of served) {
        if (k === si) continue;
        const st = stops[k];
        const ride = Math.abs(st.t - stops[si].t);
        const timeMin = (sd / 4.5) * 60 + wait + ride + ((st.stationWalkKm || 0) / 4.5) * 60 + 1;
        const key = `${n.id}|${st.stationId}`;
        const cur = best.get(key);
        if (!cur || timeMin < cur.timeMin) {
          best.set(key, { from: n.id, to: st.stationId, distKm: Math.hypot(n.xy[0] - graph.getNode(st.stationId).xy[0], n.xy[1] - graph.getNode(st.stationId).xy[1]), timeMin, transfer: true, bus: line.id });
        }
      }
    }
  }
  return [...best.values()];
}

// 1 日の運行バス km と運行費
export function busDailyKm(line, dailyTrips) {
  return line.valid ? dailyTrips * 2 * line.route.lengthKm : 0;
}
