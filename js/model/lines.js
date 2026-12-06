// 運行系統（列車の運転系統）レジストリ：停車駅列・本数・運賃・カラーと、線路網上の経路・運行サービス量の算出
// 系統が走っていない線路区間には列車が来ない（旅客は利用できない）
import { INFRA_EDGES } from '../config/constants.js';
import { TRAIN_SPECS, SERVICE_HOURS_PER_DAY, LINE_COLORS, maxTphForTracks, sanitizeLineService, effectiveTph, DEFAULT_FIRST_HOUR, DEFAULT_LAST_HOUR } from '../config/transit.js';
import { runDijkstra } from '../sim/network.js';

const isStationKind = (k) => k === 'station' || k === 'shinkansen_station';
// 日あたり実効輸送力 = 本数 × 定員 × 運転時間 × 2方向 × ピーク集中係数
const PEAK_FACTOR = 0.35;
// 1駅停車あたりの停車時間＋加減速ロス（分）
export const STOP_MIN = 0.6;

const SERVICE_KEYS = ['tph', 'tphOff', 'fare', 'consist', 'first', 'last'];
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

export class TransitLines {
  constructor() {
    this.lines = [];
    this.nextNum = 1;
    this.version = 0;
  }

  get size() { return this.lines.length; }
  all() { return this.lines; }
  get(id) { return this.lines.find((l) => l.id === id) || null; }

  nextColor() {
    const used = new Set(this.lines.map((l) => l.color));
    return LINE_COLORS.find((c) => !used.has(c)) || LINE_COLORS[this.lines.length % LINE_COLORS.length];
  }

  add({ name = '', color = null, stops = [], express = false, ...svc } = {}) {
    const id = `L${this.nextNum++}`;
    const line = { id, name: name || `${id.slice(1)}号線`, color: color || this.nextColor(), stops: [...stops], express: !!express };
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
      lines: this.lines.map(({ id, name, color, stops, tph, tphOff, fare, consist, first, last, express }) => ({
        id, name, color, stops: [...stops], tph, fare, consist,
        tphOff: tphOff !== undefined && tphOff !== tph ? tphOff : undefined,
        first: first !== DEFAULT_FIRST_HOUR ? first : undefined,
        last: last !== DEFAULT_LAST_HOUR ? last : undefined,
        express: express ? true : undefined,
      })),
    };
  }

  deserialize(data) {
    this.lines = [];
    this.nextNum = Number(data?.nextNum) || 1;
    for (const l of data?.lines || []) {
      if (!l || !l.id || !Array.isArray(l.stops)) continue;
      const line = {
        id: l.id,
        name: String(l.name || l.id),
        color: l.color || LINE_COLORS[this.lines.length % LINE_COLORS.length],
        stops: l.stops.filter((s) => typeof s === 'string'),
        express: !!l.express,
      };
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
  const { dist, prev } = runDijkstra(railAdjacency(graph), fromId, 100000);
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
  const onRoute = nodeIds.filter((id) => isStationKind(graph.getNode(id)?.kind));
  const stopSet = new Set(stops);
  const stations = line.express ? onRoute.filter((id) => stopSet.has(id)) : onRoute;
  const passed = line.express ? onRoute.filter((id) => !stopSet.has(id)) : [];
  return { valid: true, stops, edgeIds, nodeIds, stations, passed, lengthKm, timeMin: timeMin + stations.length * STOP_MIN };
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

export function serviceCapacityFor(kind, tph, consist = 1) {
  const spec = TRAIN_SPECS[kind] || TRAIN_SPECS.rail;
  return Math.round(tph * spec.capacity * consist * SERVICE_HOURS_PER_DAY * 2 * PEAK_FACTOR);
}

// 全系統の経路を求め、鉄道エッジ・駅ノードに運転本数・輸送力・運賃倍率を書き込む
// fareScale: 政策（通勤定期割引）などによる実質運賃の倍率
export function applyTransitService(world, { fareScale = 1 } = {}) {
  const { graph } = world;
  const transit = world.transit;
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
  }
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'rail') continue;
    n.serviceTph = 0;
    n.throughTph = 0;
    n.lineIds = [];
    n.fareMult = 1;
    n._fareW = 0;
  }
  if (!transit) return;
  for (const line of transit.all()) {
    const route = computeLineRoute(graph, line);
    line.route = route;
    line.valid = route.valid;
    line.trainKind = route.valid ? lineTrainKind(graph, route) : null;
    if (!route.valid) continue;
    // 単線区間：列車の行き違いは駅（交換設備）でしかできない。
    // 駅間の単線区間が長いほど 1 時間に走らせられる本数が減る（往復の走行時間＋交換の余裕）
    for (const seg of singleTrackSegments(graph, route)) {
      for (const se of seg.edges) {
        se.maxTph = Math.min(se.maxTph, seg.limit);
        se.passMin = Math.max(se.passMin, seg.timeMin);
      }
    }
    // 待ち時間・輸送力は需要で重み付けした実効本数、線路容量の判定はラッシュ時の本数で行う
    const eff = effectiveTph(line);
    line.effTph = eff;
    for (const id of route.edgeIds) {
      const e = graph.getEdge(id);
      if (!e) continue;
      e.serviceTph += eff;
      e.peakTph += line.tph;
      e.serviceCapacity += serviceCapacityFor(e.kind, eff, line.consist || 1);
      e._fareW += line.fare * fareScale * eff;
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
      n._fareW += line.fare * fareScale * eff;
      if (!n.lineIds.includes(line.id)) n.lineIds.push(line.id);
    }
  }
  for (const e of graph.edges.values()) {
    if (e.serviceTph > 0) e.fareMult = e._fareW / e.serviceTph;
    // 線路容量を超える分の列車は運転できない（輸送力を頭打ちにする）
    if (e.peakTph > e.maxTph) e.serviceCapacity = Math.round(e.serviceCapacity * (e.maxTph / e.peakTph));
  }
  for (const line of transit.all()) {
    line.overTph = !!line.valid && line.route.edgeIds.some((id) => {
      const e = graph.getEdge(id);
      return e && e.peakTph > e.maxTph;
    });
  }
  for (const n of graph.nodes.values()) {
    if (n.serviceTph > 0) n.fareMult = n._fareW / n.serviceTph;
  }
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
