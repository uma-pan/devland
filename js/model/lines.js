// 運行系統（列車の運転系統）レジストリ：停車駅列・本数・運賃・カラーと、線路網上の経路・運行サービス量の算出
// 系統が走っていない線路区間には列車が来ない（旅客は利用できない）
import { normalizeFareSystem } from './fares.js';
import { INFRA_EDGES } from '../config/constants.js';
import { TRAIN_SPECS, SERVICE_HOURS_PER_DAY, LINE_COLORS, maxTphForTracks, sanitizeLineService, effectiveTph, DEFAULT_FIRST_HOUR, DEFAULT_LAST_HOUR } from '../config/transit.js';
import { runDijkstra } from '../sim/network.js';
import { STOCKS, SERVICE_TYPES, stocksForKind, lineStockId, trainCapacity, svcTypeOf, surchargeOf, SURCHARGE_MAX } from '../config/rollingStock.js';
import { lineRunTimes, applyTurnback, applyJunctionConflicts, applyOvertaking, isLoopLine, edgeRunMin } from './operations.js';
import { lineStock } from '../config/rollingStock.js';
import { assignDepots } from './fleet.js';

// 貨物系統（車種が貨物列車）：旅客は乗せず、線路の本数だけ使う
export const FREIGHT_HOURS_PER_DAY = 16;
export const isFreightLine = (line) => !!STOCKS[line?.stockId || line?.stock]?.freight;
import { isBusLine, computeBusRoute, busFeederLinks } from './bus.js';
import { isFerryLine, computeFerryRoute, ferryLinks } from './ferry.js';

const isStationKind = (k) => k === 'station' || k === 'shinkansen_station';
// 日あたり実効輸送力 = 本数 × 定員 × 運転時間 × 2方向 × ピーク集中係数
const PEAK_FACTOR = 0.35;
// 1駅停車あたりの停車時間＋加減速ロス（分）
export const STOP_MIN = 0.6;

const SERVICE_KEYS = ['tph', 'tphOff', 'fare', 'consist', 'first', 'last'];
// 系統の付加情報：mode（'bus' で路線バス）、バス停の手動追加・削除（キロ程）、系統グループ、発車時刻のずらし（分）
const EXTRA_KEYS = ['mode', 'extraStops', 'removedStops', 'group', 'offsetMin', 'fleet'];
function applyExtras(line, src) {
  for (const k of EXTRA_KEYS) {
    if (src[k] === undefined) continue;
    const v = src[k];
    if (k === 'mode') line.mode = v === 'bus' || v === 'ferry' ? v : undefined;
    else if (k === 'extraStops' || k === 'removedStops') line[k] = Array.isArray(v) ? v.map(Number).filter(Number.isFinite).map((x) => Math.round(x * 1000) / 1000) : [];
    else if (k === 'group') line.group = v ? String(v).slice(0, 40) : undefined;
    else if (k === 'fleet') line.fleet = v && STOCKS[v.stockId] && Number(v.cars) > 0 ? { stockId: v.stockId, cars: Math.round(Number(v.cars)), age: Math.max(0, Number(v.age) || 0) } : undefined;
    else if (k === 'offsetMin') line.offsetMin = Number.isFinite(Number(v)) && Number(v) ? Math.max(0, Math.min(59, Math.round(Number(v)))) : undefined;
  }
}
// 運行設定を正規化して書き込む（tphOff 未指定＝終日ラッシュ時と同じ本数）
function applyService(line, svc) {
  const v = sanitizeLineService(svc);
  line.tph = v.tph;
  line.tphOff = svc.tphOff !== undefined && svc.tphOff !== null ? v.tphOff : undefined;
  line.fare = v.fare;
  line.consist = v.consist;
  line.first = v.first;
  line.last = v.last;
}

// 車種・列車種別・料金券（旧セーブは未指定＝線路種別の既定車種、express で各停/快速）
function applyKind(line, { stock = null, svcType = null, surcharge = null } = {}) {
  line.stock = STOCKS[stock] ? stock : undefined;
  if (line.mode === 'bus' || line.mode === 'ferry') {
    if (line.stock && !STOCKS[line.stock].groups.includes(line.mode)) line.stock = undefined;
    line.svcType = 'local';
    line.express = false;
    line.surcharge = undefined;
    return;
  }
  const st = SERVICE_TYPES[svcType] ? svcType : (line.express ? 'rapid' : 'local');
  line.svcType = st;
  line.express = !SERVICE_TYPES[st].stopsAll;
  line.surcharge = SERVICE_TYPES[st].surcharge && Number.isFinite(Number(surcharge)) && surcharge !== null
    ? Math.max(0, Math.min(SURCHARGE_MAX, Number(surcharge))) : undefined;
}

export class TransitLines {
  constructor() {
    this.lines = [];
    this.nextNum = 1;
    this.version = 0;
    this.fareSystem = normalizeFareSystem(null);
  }

  setFareSystem(patch) {
    this.fareSystem = normalizeFareSystem({ ...this.fareSystem, ...patch });
    this.version++;
    return this.fareSystem;
  }

  get size() { return this.lines.length; }
  all() { return this.lines; }
  get(id) { return this.lines.find((l) => l.id === id) || null; }

  nextColor() {
    const used = new Set(this.lines.map((l) => l.color));
    return LINE_COLORS.find((c) => !used.has(c)) || LINE_COLORS[this.lines.length % LINE_COLORS.length];
  }

  add({ name = '', color = null, stops = [], express = false, stock = null, svcType = null, surcharge = null, ...svc } = {}) {
    const id = `L${this.nextNum++}`;
    const line = { id, name: name || `${id.slice(1)}号線`, color: color || this.nextColor(), stops: [...stops], express: !!express };
    applyExtras(line, svc);
    applyKind(line, { stock, svcType, surcharge });
    applyService(line, svc);
    this.lines.push(line);
    this.version++;
    return line;
  }

  update(id, patch) {
    const l = this.get(id);
    if (!l) return null;
    for (const k of ['name', 'color', 'stops', 'express']) {
      if (patch[k] !== undefined) l[k] = k === 'stops' ? [...patch[k]] : patch[k];
    }
    applyExtras(l, patch);
    if (patch.express !== undefined && patch.svcType === undefined) l.svcType = patch.express ? (SERVICE_TYPES[l.svcType]?.stopsAll === false ? l.svcType : 'rapid') : 'local';
    applyKind(l, { stock: patch.stock !== undefined ? patch.stock : l.stock, svcType: patch.svcType !== undefined ? patch.svcType : l.svcType, surcharge: patch.surcharge !== undefined ? patch.surcharge : l.surcharge });
    applyService(l, { ...l, ...Object.fromEntries(SERVICE_KEYS.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]])) });
    this.version++;
    return l;
  }

  remove(id) {
    const i = this.lines.findIndex((l) => l.id === id);
    if (i < 0) return null;
    const [l] = this.lines.splice(i, 1);
    this.version++;
    return l;
  }

  serialize() {
    return {
      nextNum: this.nextNum,
      lines: this.lines.map(({ id, name, color, stops, tph, tphOff, fare, consist, first, last, express, stock, svcType, surcharge, mode, extraStops, removedStops, group, offsetMin, fleet }) => ({
        id, name, color, stops: [...stops], tph, fare, consist,
        fleet: fleet ? { ...fleet } : undefined,
        mode: mode || undefined,
        extraStops: extraStops?.length ? [...extraStops] : undefined,
        removedStops: removedStops?.length ? [...removedStops] : undefined,
        group: group || undefined,
        offsetMin: offsetMin || undefined,
        stock: stock || undefined,
        svcType: svcType && svcType !== (express ? 'rapid' : 'local') ? svcType : undefined,
        surcharge: surcharge != null ? surcharge : undefined,
        tphOff: tphOff !== undefined && tphOff !== tph ? tphOff : undefined,
        first: first !== DEFAULT_FIRST_HOUR ? first : undefined,
        last: last !== DEFAULT_LAST_HOUR ? last : undefined,
        express: express ? true : undefined,
      })),
      fareSystem: { ...this.fareSystem },
    };
  }

  deserialize(data) {
    this.lines = [];
    this.nextNum = Number(data?.nextNum) || 1;
    this.fareSystem = normalizeFareSystem(data?.fareSystem);
    for (const l of data?.lines || []) {
      if (!l || !l.id || !Array.isArray(l.stops)) continue;
      const line = {
        id: l.id,
        name: String(l.name || l.id),
        color: l.color || LINE_COLORS[this.lines.length % LINE_COLORS.length],
        stops: l.stops.filter((s) => typeof s === 'string'),
        express: !!l.express,
      };
      applyExtras(line, l);
      applyKind(line, l);
      applyService(line, l);
      this.lines.push(line);
    }
    this.version++;
  }
}

// ---------- 線路網上の経路探索（鉄道エッジのみ・乗換リンクなし） ----------
const adjCache = new WeakMap();
function railAdjacency(graph) {
  const cached = adjCache.get(graph);
  if (cached && cached.ver === graph._version) return cached.adj;
  const adj = new Map();
  for (const id of graph.nodes.keys()) adj.set(id, []);
  for (const e of graph.edges.values()) {
    if (INFRA_EDGES[e.kind]?.mode !== 'rail') continue;
    const t = Math.max(0.05, e.freeFlowTimeMin || (e.lengthKm / 60) * 60);
    adj.get(e.from)?.push({ to: e.to, timeMin: t, edgeId: e.id, kind: e.kind, transfer: false });
    adj.get(e.to)?.push({ to: e.from, timeMin: t, edgeId: e.id, kind: e.kind, transfer: false });
  }
  adjCache.set(graph, { ver: graph._version, adj });
  return adj;
}

export function railRoute(graph, fromId, toId) {
  if (!graph.getNode(fromId) || !graph.getNode(toId)) return null;
  if (fromId === toId) return { edgeIds: [], nodeIds: [fromId], timeMin: 0, lengthKm: 0 };
  const adj = railAdjacency(graph);
  // 隣接駅どうしの直結エッジがある場合は Dijkstra を省略して O(deg) で即返却
  const directList = adj.get(fromId);
  if (directList) {
    let bestDirect = null;
    for (let i = 0; i < directList.length; i++) {
      const nb = directList[i];
      if (nb.to === toId && (!bestDirect || nb.timeMin < bestDirect.timeMin)) bestDirect = nb;
    }
    if (bestDirect) {
      const e = graph.getEdge(bestDirect.edgeId);
      return {
        edgeIds: [bestDirect.edgeId],
        nodeIds: [fromId, toId],
        timeMin: bestDirect.timeMin,
        lengthKm: e?.lengthKm || 0,
      };
    }
  }
  const { dist, prev } = runDijkstra(adj, fromId, 100000);
  if (!dist.has(toId)) return null;
  const edgeIds = [];
  const nodeIds = [toId];
  let cur = toId;
  let guard = 0;
  while (cur !== fromId && guard++ < 5000) {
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

// 系統の全経路（停車駅を順に結ぶ）。停車駅が消えていれば除外し、2駅未満・不通なら無効
export function computeLineRoute(graph, line) {
  if (isBusLine(line)) return computeBusRoute(graph, line);
  if (isFerryLine(line)) return computeFerryRoute(graph, line, lineStock({ ...line, trainKind: 'ferry' }));
  const stops = line.stops.filter((id) => graph.getNode(id));
  if (stops.length < 2) return { valid: false, reason: 'stops', stops, edgeIds: [], nodeIds: [], lengthKm: 0, timeMin: 0 };
  const edgeIds = [];
  const nodeIds = [stops[0]];
  let lengthKm = 0;
  let timeMin = 0;
  for (let i = 1; i < stops.length; i++) {
    const seg = railRoute(graph, stops[i - 1], stops[i]);
    if (!seg) return { valid: false, reason: 'disconnected', stops, edgeIds: [], nodeIds: [], lengthKm: 0, timeMin: 0, brokenAt: i };
    edgeIds.push(...seg.edgeIds);
    nodeIds.push(...seg.nodeIds.slice(1));
    lengthKm += seg.lengthKm;
    timeMin += seg.timeMin;
  }
  // 各駅停車は経路上の駅すべてに停車。快速は選んだ停車駅のみ停車し、ほかは通過する
  const loop = stops.length >= 4 && stops[0] === stops[stops.length - 1];
  const onRoute = nodeIds.filter((id, i) => isStationKind(graph.getNode(id)?.kind) && !(loop && i === nodeIds.length - 1));
  const stopSet = new Set(stops);
  const stations = line.express ? onRoute.filter((id) => stopSet.has(id)) : onRoute;
  const passed = line.express ? onRoute.filter((id) => !stopSet.has(id)) : [];
  return { valid: true, loop, stops, edgeIds, nodeIds, stations, passed, lengthKm, timeMin: timeMin + stations.length * STOP_MIN };
}

// 系統の主たる車両種別（経路上で最も長い鉄道種別）
export function lineTrainKind(graph, route) {
  const len = new Map();
  for (const id of route.edgeIds || []) {
    const e = graph.getEdge(id);
    if (e) len.set(e.kind, (len.get(e.kind) || 0) + e.lengthKm);
  }
  let best = 'rail', bestL = -1;
  for (const [k, l] of len) if (l > bestL) { bestL = l; best = k; }
  return best;
}

// 経路上の単線区間（駅〜駅のあいだがすべて単線）と、その区間で可能な最大本数
export function singleTrackSegments(graph, route) {
  const out = [];
  let segEdges = [], segTime = 0, single = true;
  for (let i = 0; i < route.edgeIds.length; i++) {
    const e = graph.getEdge(route.edgeIds[i]);
    if (!e) continue;
    segEdges.push(e);
    segTime += Math.max(0.05, e.freeFlowTimeMin || 0);
    if ((e.tracks || 2) > 1) single = false;
    const nextNode = graph.getNode(route.nodeIds[i + 1]);
    if (isStationKind(nextNode?.kind) || i === route.edgeIds.length - 1) {
      if (single && segEdges.length) {
        out.push({ edges: segEdges, timeMin: segTime, limit: Math.max(1, Math.min(12, Math.floor(60 / (2 * segTime + 2)))) });
      }
      segEdges = []; segTime = 0; single = true;
    }
  }
  return out;
}

// 系統の 1 日あたり輸送力（車種の定員×両数×本数）
export function lineServiceCapacity(line, tph) {
  return Math.round(tph * trainCapacity(line) * SERVICE_HOURS_PER_DAY * 2 * PEAK_FACTOR);
}

export function serviceCapacityFor(kind, tph, consist = 1) {
  const spec = TRAIN_SPECS[kind] || TRAIN_SPECS.rail;
  return Math.round(tph * spec.capacity * consist * SERVICE_HOURS_PER_DAY * 2 * PEAK_FACTOR);
}

// 全系統の経路を求め、鉄道エッジ・駅ノードに運転本数・輸送力・運賃倍率を書き込む
// fareScale: 政策（通勤定期割引）などによる実質運賃の倍率
export function applyTransitService(world, { fareScale = 1 } = {}) {
  const { graph } = world;
  const transit = world.transit;
  let nodeHash = 0;
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'rail') continue;
    if (n.depot || n.freightYard || n.platforms || n.passingLoop || n.level || n.turnback) {
      nodeHash = (Math.imul(nodeHash, 31) + (n.depot || 0) * 7 + (n.freightYard ? 13 : 0) + (n.platforms || 0) * 19 + (n.passingLoop ? 29 : 0) + (n.level || 0) * 37 + (n.turnback || 0) * 43) | 0;
    }
  }
  const railVer = graph._railVer ?? graph._version ?? 0;
  const fullVer = graph._version ?? 0;
  const railSig = `${railVer}:${transit?.version ?? -1}:${fareScale}:${nodeHash}`;
  const fullSig = `${fullVer}:${transit?.version ?? -1}:${fareScale}`;
  if (world._transitRailSig === railSig && world._transitFullSig === fullSig) return;

  // 鉄道トポロジー不変（道路のみ編集時）は 279 本の鉄道系統再計算を丸ごとスキップし、バス・フェリーのみ更新
  if (world._transitRailSig === railSig) {
    world._transitFullSig = fullSig;
    if (!transit) { graph.serviceLinks = []; return; }
    const busLines = [];
    for (const line of transit.all()) {
      if (!isBusLine(line) && !isFerryLine(line)) continue;
      const route = computeLineRoute(graph, line);
      line.route = route;
      line.valid = route.valid;
      const m = line.mode;
      line.trainKind = m;
      line.loop = route.valid && !!route.loop;
      line._ops = null;
      line.stockOk = true;
      line.stockId = line.stock && STOCKS[line.stock]?.groups.includes(m) ? line.stock : m;
      line.turnFactor = 1; line.turnLimit = null; line.passDelayMin = 0; line.overtakes = [];
      if (route.valid) {
        line.effTph = Math.round(effectiveTph(line) * 100) / 100;
        line.schedKmh = route.timeMin > 0 ? Math.round(route.lengthKm / (route.timeMin / 60)) : 0;
        busLines.push(line);
      }
    }
    graph.serviceLinks = busLines.length
      ? busFeederLinks(graph, busLines.filter(isBusLine)).concat(ferryLinks(graph, busLines.filter(isFerryLine)))
      : [];
    return;
  }

  world._transitRailSig = railSig;
  world._transitFullSig = fullSig;
  for (const e of graph.edges.values()) {
    if (INFRA_EDGES[e.kind]?.mode !== 'rail') continue;
    e.serviceTph = 0;
    e.peakTph = 0;
    e.serviceCapacity = 0;
    e.lineIds = [];
    e.fareMult = 1;
    e._fareW = 0;
    e.maxTph = maxTphForTracks(e.tracks || 2);
    e.passMin = 0;
    e._tmW = 0;
    e._dlW = 0;
    e.lineTimeMult = 1;
    e.lineDelayMin = 0;
    e.freightTph = 0;
    e.freightLineIds = [];
  }
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'rail') continue;
    n.serviceTph = 0;
    n.throughTph = 0;
    n.lineIds = [];
    n.fareMult = 1;
    n._fareW = 0;
    n.freightTph = 0;
  }
  graph.serviceLinks = [];
  if (!transit) return;
  // 1. 経路・車種・所要時間
  const busLines = [];
  for (const line of transit.all()) {
    const route = computeLineRoute(graph, line);
    line.route = route;
    line.valid = route.valid;
    if (isBusLine(line) || isFerryLine(line)) {
      // 路線バス・フェリー：線路の本数・折り返し・追い越しの計算には入れない
      const m = line.mode;
      line.trainKind = m;
      line.loop = route.valid && !!route.loop;
      line._ops = null;
      line.stockOk = true;
      line.stockId = line.stock && STOCKS[line.stock]?.groups.includes(m) ? line.stock : m;
      line.turnFactor = 1; line.turnLimit = null; line.passDelayMin = 0; line.overtakes = [];
      if (route.valid) {
        line.effTph = Math.round(effectiveTph(line) * 100) / 100;
        line.schedKmh = route.timeMin > 0 ? Math.round(route.lengthKm / (route.timeMin / 60)) : 0;
        busLines.push(line);
      }
      continue;
    }
    line.trainKind = route.valid ? lineTrainKind(graph, route) : null;
    line.loop = route.valid && !!route.loop;
    line._ops = null;
    if (!route.valid) continue;
    // 線路に合わない車種（新幹線の線路に在来線電車など）は既定の車種で走らせる
    line.stockOk = !line.stock || stocksForKind(line.trainKind, INFRA_EDGES).includes(line.stock);
    line.stockId = line.stockOk ? lineStockId(line) : lineStockId({ trainKind: line.trainKind });
    line._ops = lineRunTimes(graph, { ...line, stock: line.stockId });
    route.baseTimeMin = line._ops.timeMin;
    route.timeMin = line._ops.timeMin;
  }
  const valid = transit.all().filter((l) => l.valid && !isBusLine(l) && !isFerryLine(l));
  // バスのフィーダー（バス停の徒歩圏 → 駅前）とフェリー航路（港 ↔ 港）のリンク
  graph.serviceLinks = busFeederLinks(graph, busLines.filter(isBusLine)).concat(ferryLinks(graph, busLines.filter(isFerryLine)));
  // 2. 終点の折り返し能力・追い越し（待避線）
  applyTurnback(graph, valid);
  applyOvertaking(graph, valid);
  // 平面交差の支障（D2）
  applyJunctionConflicts(graph, valid);
  for (const line of valid) {
    line.route.timeMin = line._ops.timeMin + (line.passDelayMin || 0);
    line.schedKmh = line.route.timeMin > 0 ? Math.round(line.route.lengthKm / (line.route.timeMin / 60)) : 0;
  }
  // 3. 線路・駅へ本数・輸送力・運賃・所要時間の倍率を書き込む
  for (const line of valid) {
    const route = line.route;
    // 単線区間：列車の行き違いは駅（交換設備）でしかできない。
    // 駅間の単線区間が長いほど 1 時間に走らせられる本数が減る（往復の走行時間＋交換の余裕）
    for (const seg of singleTrackSegments(graph, route)) {
      for (const se of seg.edges) {
        se.maxTph = Math.min(se.maxTph, seg.limit);
        se.passMin = Math.max(se.passMin, seg.timeMin);
      }
    }
    // 待ち時間・輸送力は需要で重み付けした実効本数、線路容量の判定はラッシュ時の本数で行う
    // 終点で折り返しきれない列車は運転できない
    const eff = Math.round(effectiveTph(line) * (line.turnFactor ?? 1) * 100) / 100;
    line.effTph = eff;
    const stock = lineStock({ ...line, stock: line.stockId });
    if (stock.freight) {
      // 貨物列車：線路の本数（容量）は使うが、旅客の輸送力・待ち時間・運賃には入れない
      const cars = Math.max(1, Math.round(stock.baseCars * (line.consist || 1)));
      line.freightCapDay = Math.round(eff * FREIGHT_HOURS_PER_DAY * cars * stock.freightPerCar);
      line.freightTerminals = route.stations.filter((nid) => graph.getNode(nid)?.freightYard);
      for (const id of route.edgeIds) {
        const e = graph.getEdge(id);
        if (!e) continue;
        e.peakTph += line.tph * (line.turnFactor ?? 1);
        e.freightTph += eff;
        if (!e.freightLineIds.includes(line.id)) e.freightLineIds.push(line.id);
      }
      for (const nid of line.freightTerminals) {
        const n = graph.getNode(nid);
        if (n) n.freightTph += eff;
      }
      continue;
    }
    line.freightCapDay = 0;
    line.freightTerminals = [];
    const fareW = line.fare * (1 + surchargeOf(line)) * fareScale;
    const delayPerKm = route.lengthKm > 0 ? (line.passDelayMin || 0) / route.lengthKm : 0;
    for (const id of route.edgeIds) {
      const e = graph.getEdge(id);
      if (!e) continue;
      e.serviceTph += eff;
      e.peakTph += line.tph * (line.turnFactor ?? 1);
      e.serviceCapacity += lineServiceCapacity({ ...line, stock: line.stockId }, eff);
      e._fareW += fareW * eff;
      e._tmW = (e._tmW || 0) + eff * (edgeRunMin(e, stock) / Math.max(0.05, e.freeFlowTimeMin || 0.05));
      e._dlW = (e._dlW || 0) + eff * delayPerKm * e.lengthKm;
      if (!e.lineIds.includes(line.id)) e.lineIds.push(line.id);
    }
    for (const nid of route.stations.concat(route.passed || [])) {
      const n = graph.getNode(nid);
      if (n) n.throughTph = (n.throughTph || 0) + eff;
    }
    for (const nid of route.stations) {
      const n = graph.getNode(nid);
      if (!n) continue;
      n.serviceTph += eff;
      n._fareW += fareW * eff;
      if (!n.lineIds.includes(line.id)) n.lineIds.push(line.id);
    }
  }
  for (const e of graph.edges.values()) {
    if (e.serviceTph > 0) {
      e.fareMult = e._fareW / e.serviceTph;
      // 車種の最高速度・追い越し待ちによる所要時間の補正（本数で重み付け）
      e.lineTimeMult = (e._tmW || 0) / e.serviceTph || 1;
      e.lineDelayMin = (e._dlW || 0) / e.serviceTph;
    }
    // 線路容量を超える分の列車は運転できない（輸送力を頭打ちにする）
    if (e.peakTph > e.maxTph) e.serviceCapacity = Math.round(e.serviceCapacity * (e.maxTph / e.peakTph));
  }
  for (const line of transit.all()) {
    line.overTph = !!line.valid && !isBusLine(line) && !isFerryLine(line) && line.route.edgeIds.some((id) => {
      const e = graph.getEdge(id);
      return e && e.peakTph > e.maxTph;
    });
  }
  for (const n of graph.nodes.values()) {
    if (n.serviceTph > 0) n.fareMult = n._fareW / n.serviceTph;
  }
  // 4. 車両基地の割り当てと回送費
  assignDepots(graph, transit.all());
}

// ---------- 自動系統生成・延伸 ----------
function stationsReachable(graph, fromId) {
  const { dist } = runDijkstra(railAdjacency(graph), fromId, 100000);
  const out = [];
  for (const [id, d] of dist) {
    if (id !== fromId && isStationKind(graph.getNode(id)?.kind)) out.push({ id, d });
  }
  return out;
}

function servedStations(world) {
  const set = new Set();
  for (const l of world.transit?.all() || []) {
    const r = computeLineRoute(world.graph, l);
    if (r.valid) for (const s of r.stations) set.add(s);
  }
  return set;
}

function autoName(graph, a, b) {
  const na = graph.getNode(a)?.name || '';
  const nb = graph.getNode(b)?.name || '';
  const trim = (s) => s.replace(/駅$/, '');
  return na && nb ? `${trim(na)}〜${trim(nb)}線` : '';
}

// 系統が1本も通っていない駅群に、端から端までの系統を自動で用意する（旧セーブ移行・初回の手助け）
export function autoGenerateLines(world, { maxLines = 24 } = {}) {
  const { graph } = world;
  const created = [];
  let served = servedStations(world);
  const stations = [...graph.nodes.values()].filter((n) => isStationKind(n.kind));
  for (const st of stations) {
    if (created.length >= maxLines) break;
    if (served.has(st.id)) continue;
    const reach = stationsReachable(graph, st.id);
    if (!reach.length) continue;
    // st から最も遠い駅 → そこから最も遠い駅、で端点ペアを求める（ダブルスイープ）
    const far1 = reach.reduce((a, b) => (b.d > a.d ? b : a));
    const reach2 = stationsReachable(graph, far1.id);
    const far2 = reach2.length ? reach2.reduce((a, b) => (b.d > a.d ? b : a)) : { id: st.id };
    let [a, b] = [far1.id, far2.id];
    // 端点ペアの経路が st を通らない（分岐線上の駅）なら st〜最遠駅の系統にする
    const route = railRoute(graph, a, b);
    if (!route || !route.nodeIds.includes(st.id)) { a = st.id; b = far1.id; }
    const line = world.transit.add({ stops: [a, b], name: autoName(graph, a, b) });
    created.push(line);
    served = servedStations(world);
  }
  return created;
}

// 新設駅への対応：既存系統の経路上なら何もしない／終点から延伸できる系統があれば延伸／なければ新系統
export function serveNewStation(world, nodeId) {
  const { graph } = world;
  if (servedStations(world).has(nodeId)) return { action: 'served' };
  // 快速の通過駅になる場合：その快速の停車駅に加える
  for (const line of world.transit.all()) {
    if (!line.express) continue;
    const r = computeLineRoute(graph, line);
    if (!r.valid || !r.passed.includes(nodeId)) continue;
    const idx = r.nodeIds.indexOf(nodeId);
    const stops = [...line.stops];
    let pos = stops.length;
    for (let i = 0; i < stops.length; i++) {
      if (r.nodeIds.indexOf(stops[i]) > idx) { pos = i; break; }
    }
    stops.splice(pos, 0, nodeId);
    world.transit.update(line.id, { stops });
    return { action: 'stopAdded', line };
  }
  let best = null;
  for (const line of world.transit.all()) {
    for (const end of [0, line.stops.length - 1]) {
      const r = railRoute(graph, line.stops[end], nodeId);
      if (r && (!best || r.timeMin < best.t)) best = { line, end, t: r.timeMin };
    }
  }
  if (best) {
    const stops = [...best.line.stops];
    if (best.end === 0) stops.unshift(nodeId); else stops.push(nodeId);
    world.transit.update(best.line.id, { stops });
    return { action: 'extended', line: best.line };
  }
  const reach = stationsReachable(graph, nodeId);
  if (!reach.length) return { action: 'none' };
  const far = reach.reduce((a, b) => (b.d > a.d ? b : a));
  const line = world.transit.add({ stops: [nodeId, far.id], name: autoName(graph, nodeId, far.id) });
  return { action: 'created', line };
}
