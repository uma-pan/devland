// マルチモーダルインフラグラフ（骨格層）：Node / Edge 管理、スナップ、自動分割結合、乗換リンク、GeoJSON・永続化
import { sanitizeAirRoutes } from './airRoutes.js';
import { MODULES, sanitizeModules, moduleCapMult, hasModule } from './modules.js';
import { toXY, toLL, distKm, pathLengthKm, bboxToXYRange } from '../geo.js';
import { INFRA_EDGES, INFRA_NODES, TRANSFER_RULES, MAX_INFRA_LEVEL, resolveEdgeLevel } from '../config/constants.js';
import { evaluateInfraEdge, evaluateUpgradeCost } from './cost.js';
import { JUNCTION_FORMS, junctionType, formsFor, formCost, formUpkeep, formCapMult, formOf } from './junctions.js';
import { ROAD_EXTRAS, JUNCTION_OPTIONS, sanitizeExtras, extraAllowed, extrasCapMult, junctionOptionAllowed, junctionOptCapMult } from './roadDetails.js';
import { PASSAGE_KINDS, passageEndpointOk, passageLinks } from './passages.js';

function segProject(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const proj = [a[0] + dx * t, a[1] + dy * t];
  return { proj, t, dist: Math.hypot(p[0] - proj[0], p[1] - proj[1]) };
}

function segIntersect2D(a, b, c, d) {
  const rX = b[0] - a[0], rY = b[1] - a[1];
  const sX = d[0] - c[0], sY = d[1] - c[1];
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-10) return null;
  const qpX = c[0] - a[0], qpY = c[1] - a[1];
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t > 0.005 && t < 0.995 && u > 0.005 && u < 0.995) {
    return [a[0] + t * rX, a[1] + t * rY];
  }
  return null;
}

function polylineBBox(xy) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < xy.length; i++) {
    const p = xy[i];
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

// 折れ線を指定区間 (segIdx, t) で2本に正確に分割する
function splitPolyline(path, xy, segIdx, t, midLL) {
  const left = path.slice(0, segIdx + 1);
  const lastLeft = left[left.length - 1];
  if (distKm(lastLeft, midLL) > 1e-4) left.push(midLL);
  else left[left.length - 1] = midLL;

  const right = [midLL];
  const startIdx = t >= 1 - 1e-6 ? segIdx + 2 : segIdx + 1;
  for (let i = startIdx; i < path.length; i++) {
    if (distKm(right[right.length - 1], path[i]) > 1e-4) right.push(path[i]);
  }
  if (right.length < 2) right.push(path[path.length - 1]);
  return [left, right];
}

// 異なるエッジ種別同士が分岐・直通結合できるか
// 一般幹線同士(directAccess=true)は直接交差点接続、高規格・高速同士(directAccess=false)はJCT接続
// 在来系鉄道同士(railGroup='conventional')は相互直通可能、モノレール・新幹線は別系統（駅乗換リンクで接続）
export function edgeKindsCompatible(kindA, kindB) {
  if (kindA === kindB) return true;
  const a = INFRA_EDGES[kindA];
  const b = INFRA_EDGES[kindB];
  if (!a || !b) return false;
  if (a.mode === 'road' && b.mode === 'road') {
    // ランプは高速・一般道のどちらにもつながる
    if (a.ramp || b.ramp) return true;
    return !!a.directAccess === !!b.directAccess;
  }
  if (a.mode === 'rail' && b.mode === 'rail') {
    return (a.railGroup || 'conventional') === (b.railGroup || 'conventional');
  }
  return false;
}

// ノード（交差点・分岐）に edgeKind の道路をつなげられるか。
// ランプの分合流点でも、高速本線と一般道が直接つながる（平面交差）ことはない。一般道は IC にはつなげる
export function nodeAcceptsKind(graph, node, edgeKind) {
  const def = INFRA_EDGES[edgeKind];
  if (!def || !node || node.mode !== def.mode) return false;
  if (node.kind === 'ic' && def.mode === 'road' && (def.directAccess || def.ramp)) return true;
  const inc = graph.edgesOf(node.id);
  if (!inc.length) return true;
  if (!inc.some((e) => edgeKindsCompatible(e.kind, edgeKind))) return false;
  if (def.mode === 'road' && !def.ramp) {
    const isHw = (k) => !INFRA_EDGES[k]?.directAccess && !INFRA_EDGES[k]?.ramp;
    if (def.directAccess && inc.some((e) => isHw(e.kind))) return false;
    if (isHw(edgeKind) && inc.some((e) => INFRA_EDGES[e.kind]?.directAccess)) return false;
  }
  return true;
}

export function defaultNodeKindForEdge(edgeKind) {
  return INFRA_EDGES[edgeKind]?.mode === 'rail' ? 'rail_junction' : 'junction';
}

// 角度を (-180, 180] 度に正規化（ターミナルの側も区別するので 360° で扱う）
export function normAngle(a) {
  let v = Number(a) || 0;
  v = ((v % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return Math.round(v * 10) / 10;
}

export class InfraGraph {
  constructor() {
    /** @type {Map<string, Object>} */
    this.nodes = new Map();
    /** @type {Map<string, Object>} */
    this.edges = new Map();
    /** @type {Map<string, Set<string>>} */
    this.adj = new Map();
    this.nextNodeNum = 1;
    this.nextEdgeNum = 1;
    this._version = 0;
    this._railVer = 0;
    this._roadShrinkVer = 0;
    this._transferCache = null;
    this._transferCacheVer = -1;
    this._crossings = [];
    this._interactionVer = -1;
    this.passages = []; // 乗換連絡通路 [{ id, a, b, kind }]
  }

  clear() {
    this.nodes.clear();
    this.edges.clear();
    this.adj.clear();
    this.nextNodeNum = 1;
    this.nextEdgeNum = 1;
    this.passages = [];
    this._version++;
    this._railVer++;
    this._roadShrinkVer++;
    this._transferCache = null;
  }

  // ---------- 乗換連絡通路 ----------
  addPassage(a, b, kind) {
    if (a === b || !passageEndpointOk(this.getNode(a)) || !passageEndpointOk(this.getNode(b)) || !PASSAGE_KINDS[kind]) return null;
    if (this.passages.some((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a))) return null;
    let n = this.passages.length + 1;
    while (this.passages.some((p) => p.id === `p${n}`)) n++;
    const p = { id: `p${n}`, a, b, kind };
    this.passages.push(p);
    this._version++;
    return p;
  }

  removePassage(id) {
    const i = this.passages.findIndex((p) => p.id === id);
    if (i < 0) return null;
    const [p] = this.passages.splice(i, 1);
    this._version++;
    return p;
  }

  _allocNodeId() {
    let id;
    do { id = `n${this.nextNodeNum++}`; } while (this.nodes.has(id));
    return id;
  }

  _allocEdgeId() {
    let id;
    do { id = `e${this.nextEdgeNum++}`; } while (this.edges.has(id));
    return id;
  }

  getNode(id) { return this.nodes.get(id) || null; }
  getEdge(id) { return this.edges.get(id) || null; }

  edgesOf(nodeId) {
    const ids = this.adj.get(nodeId);
    if (!ids) return [];
    const out = [];
    for (const eid of ids) {
      const e = this.edges.get(eid);
      if (e) out.push(e);
    }
    return out;
  }

  degree(nodeId) {
    return this.adj.get(nodeId)?.size || 0;
  }

  addNode({ id = null, kind = 'junction', ll, name = '', level = 1, fixed = false, description = '', control = null, angle = 0, ang = null, depot = 0, freightYard = false, flyover = false, modules = null, jopt = null, ar = null }) {
    const def = INFRA_NODES[kind];
    if (!def) throw new Error(`Unknown node kind: ${kind}`);
    const nid = id || this._allocNodeId();
    const node = {
      id: nid,
      kind,
      mode: def.mode,
      ll: [ll[0], ll[1]],
      xy: toXY(ll),
      name,
      level,
      // 交差点の形式による容量・維持費は道路がつながった後に updateJunctionLoads で反映
      capacity: def.capacity * level,
      cost: fixed ? 0 : def.cost,
      upkeep: fixed ? 0 : def.upkeep * level,
      fixed: !!fixed,
      // 付帯施設（駅ビル・バスターミナル・第2滑走路など）
      modules: sanitizeModules(kind, modules),
      description,
      control: control || undefined,
      // 敷地の向き（度・東向き基準の反時計回り。空港の滑走路など）
      angle: normAngle(ang ?? angle),
      // 車両基地（駅に併設。0＝なし、1・2＝規模）
      depot: kind === 'station' && depot > 0 ? Math.min(2, Math.round(depot)) : 0,
      // 貨物ホーム（駅に併設。貨物系統がコンテナを積み降ろしできる）
      freightYard: kind === 'station' && !!freightYard,
      // 鉄道の分岐点の立体交差化（フライオーバー・D2）
      flyover: def.mode === 'rail' && !!flyover,
      // 交差点の制御（右折レーン・右折禁止・優先道路。D5）
      jopt: Array.isArray(jopt) && jopt.length ? jopt.filter((id) => JUNCTION_OPTIONS[id]) : undefined,
      // 国内航空路線（空港のみ。undefined＝自動、配列＝設定した路線だけ運航。D10）
      airRoutes: kind === 'airport' ? sanitizeAirRoutes(ar) : undefined,
      // 計算派生値（保存不要）
      ridership: 0,
      congestion: 0,
    };
    node.capacity *= moduleCapMult(node);
    this.nodes.set(nid, node);
    if (!this.adj.has(nid)) this.adj.set(nid, new Set());
    this._version++;
    if (node.mode === 'rail') this._railVer++;
    return node;
  }

  removeNode(nodeId, { force = false } = {}) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    if (node.fixed && !force) return null;
    const incident = [...(this.adj.get(nodeId) || [])];
    const removedEdges = [];
    let railTouched = node.mode === 'rail';
    for (const eid of incident) {
      const e = this.removeEdge(eid, { pruneOrphanJunctions: false });
      if (e) {
        removedEdges.push(e);
        if (e.mode === 'rail') railTouched = true;
      }
    }
    this.nodes.delete(nodeId);
    this.adj.delete(nodeId);
    this.passages = this.passages.filter((p) => p.a !== nodeId && p.b !== nodeId);
    this._version++;
    if (railTouched) this._railVer++;
    return { node, removedEdges };
  }

  // 指定半径内で最寄りのノードを探す
  findNearestNode(ll, radiusKm, filter = () => true) {
    const p = toXY(ll);
    let best = null;
    let maxR = radiusKm;
    for (const node of this.nodes.values()) {
      const dx = node.xy[0] - p[0];
      if (dx > maxR || dx < -maxR) continue;
      const dy = node.xy[1] - p[1];
      if (dy > maxR || dy < -maxR) continue;
      if (!filter(node)) continue;
      const d = Math.hypot(dx, dy);
      if (d <= maxR && (!best || d < best.distKm)) {
        best = { node, distKm: d };
        maxR = d;
      }
    }
    return best;
  }

  // 指定半径内で既存エッジの折れ線上の最近点を探す
  findNearestEdgePoint(ll, radiusKm, filter = () => true) {
    const p = toXY(ll);
    const px = p[0], py = p[1];
    const endTol = Number.isFinite(radiusKm)
      ? Math.min(0.02, Math.max(0.005, radiusKm * 0.45))
      : 0.015;
    let best = null;
    let maxR = radiusKm;
    for (const edge of this.edges.values()) {
      const bb = edge.bboxXY;
      if (bb && maxR < Infinity && (px < bb[0] - maxR || px > bb[2] + maxR || py < bb[1] - maxR || py > bb[3] + maxR)) continue;
      if (!filter(edge)) continue;
      const xy = edge.xy;
      for (let i = 0; i < xy.length - 1; i++) {
        const res = segProject(p, xy[i], xy[i + 1]);
        if (res.dist <= maxR && (!best || res.dist < best.distKm)) {
          maxR = res.dist;
          const hitLL = toLL(res.proj);
          const fromNode = this.nodes.get(edge.from);
          const toNode = this.nodes.get(edge.to);
          const dStart = fromNode ? Math.hypot(res.proj[0] - fromNode.xy[0], res.proj[1] - fromNode.xy[1]) : Infinity;
          const dEnd = toNode ? Math.hypot(res.proj[0] - toNode.xy[0], res.proj[1] - toNode.xy[1]) : Infinity;
          best = {
            edge,
            segIdx: i,
            t: res.t,
            xy: res.proj,
            ll: hitLL,
            distKm: res.dist,
            atStart: dStart < endTol,
            atEnd: dEnd < endTol,
          };
        }
      }
    }
    return best;
  }

  // 内部用：評価済みエッジを直接登録する
  _insertEdge({ id = null, kind, from, to, path, tracks = null, maxSpeedKmh = null, grade = null, level = null, costOverride = null, oneway = null, extras = null }) {
    const ev = evaluateInfraEdge(path, kind, tracks, maxSpeedKmh, grade, level);
    const eid = id || this._allocEdgeId();
    const xy = path.map(toXY);
    const edge = {
      id: eid,
      kind,
      mode: ev.mode,
      grade: ev.grade,
      // 層（高架 +1〜+3・地下 -1〜-3・地上 0）
      lvl: ev.level,
      from,
      to,
      path: path.map((pt) => [pt[0], pt[1]]),
      xy,
      bboxXY: polylineBBox(xy),
      lengthKm: ev.lengthKm,
      targetSpeedKmh: ev.targetSpeedKmh,
      designSpeedKmh: ev.designSpeedKmh,
      curvePenaltyKmh: ev.curvePenaltyKmh,
      baseFreeFlowTimeMin: ev.freeFlowTimeMin,
      freeFlowTimeMin: ev.freeFlowTimeMin,
      tracks: ev.tracks,
      baseCapacity: ev.capacity,
      capacity: ev.capacity,
      // 一方通行（from → to の向きだけ通れる）。道路のみ
      oneway: ev.mode === 'road' ? (oneway ?? !!INFRA_EDGES[kind].oneway) : false,
      crossingCount: 0,
      tramShared: false,
      tramSharedFrac: 0,
      cost: costOverride != null ? costOverride : ev.cost,
      upkeep: costOverride != null ? Math.round(costOverride * INFRA_EDGES[kind].upkeepRate) : ev.upkeep,
      // 計算派生値（保存不要）
      flowPassenger: 0,
      flowFreight: 0,
      congestion: 0,
      effectiveTimeMin: ev.freeFlowTimeMin,
    };
    // 道路の付帯設備（D5）
    edge.extras = sanitizeExtras(edge, extras);
    this.edges.set(eid, edge);
    if (!this.adj.has(from)) this.adj.set(from, new Set());
    if (!this.adj.has(to)) this.adj.set(to, new Set());
    this.adj.get(from).add(eid);
    this.adj.get(to).add(eid);
    this._version++;
    if (ev.mode === 'rail') this._railVer++;
    return edge;
  }

  // 既存エッジを指定座標で2分割し、中間に共有ノードを生成して返す
  splitEdgeAt(edgeId, splitLL, { nodeKind = null, nodeName = '', deferInteractions = false } = {}) {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;
    const hit = this.findNearestEdgePoint(splitLL, Infinity, (e) => e.id === edgeId);
    if (!hit) return null;

    if (hit.atStart) return { node: this.nodes.get(edge.from), split: false, removedEdge: null, newEdges: [edge] };
    if (hit.atEnd) return { node: this.nodes.get(edge.to), split: false, removedEdge: null, newEdges: [edge] };

    const midKind = nodeKind || defaultNodeKindForEdge(edge.kind);
    const midNode = this.addNode({ kind: midKind, ll: hit.ll, name: nodeName });

    const [pathA, pathB] = splitPolyline(edge.path, edge.xy, hit.segIdx, hit.t, hit.ll);
    const lenA = pathLengthKm(pathA);
    const lenB = pathLengthKm(pathB);
    const totalLen = Math.max(1e-6, lenA + lenB);
    const costA = Math.round(edge.cost * (lenA / totalLen));
    const costB = Math.max(0, edge.cost - costA);

    // 旧エッジを隣接リストから外し、2本の新エッジへ置換
    this.edges.delete(edge.id);
    this.adj.get(edge.from)?.delete(edge.id);
    this.adj.get(edge.to)?.delete(edge.id);

    const e1 = this._insertEdge({ kind: edge.kind, from: edge.from, to: midNode.id, path: pathA, tracks: edge.tracks, maxSpeedKmh: edge.targetSpeedKmh, grade: edge.grade, level: edge.lvl, costOverride: costA, oneway: edge.oneway, extras: edge.extras });
    const e2 = this._insertEdge({ kind: edge.kind, from: midNode.id, to: edge.to, path: pathB, tracks: edge.tracks, maxSpeedKmh: edge.targetSpeedKmh, grade: edge.grade, level: edge.lvl, costOverride: costB, oneway: edge.oneway, extras: edge.extras });
    if (!deferInteractions) this.recomputeRoadRailInteractions();

    return { node: midNode, split: true, removedEdge: edge, newEdges: [e1, e2] };
  }

  // 始点・終点の自動スナップ＆エッジ分割結合を行いながら新しいエッジを敷設する
  addEdgePath(
    path,
    kind,
    {
      tracks = null,
      maxSpeedKmh = null,
      grade = null,
      level = null,
      snapKm = 0.08,
      fromSnapKm = snapKm,
      toSnapKm = snapKm,
      fromNodeId = null,
      toNodeId = null,
      oneway = null,
      deferInteractions = false,
    } = {},
  ) {
    if (!INFRA_EDGES[kind]) throw new Error(`Unknown infra edge kind: ${kind}`);
    if (!path || path.length < 2) return null;

    const cleanPath = path.map((p) => [p[0], p[1]]);
    const mode = INFRA_EDGES[kind].mode;
    const wasInteractionsClean = this._interactionVer === this._version;
    const splitEvents = [];
    const createdNodes = [];

    const resolveEndpoint = (pt, explicitId, rKm) => {
      if (explicitId && this.nodes.has(explicitId)) return this.nodes.get(explicitId);

      if (rKm > 0) {
        // 1. 同一モード（または互換エッジを持つ）近接ノードへスナップ
        // 一般道・ランプは IC に直結できる（IC で高速と一般道がつながる）
        const nearNode = this.findNearestNode(pt, rKm, (n) => n.mode === mode && nodeAcceptsKind(this, n, kind));
        if (nearNode) return nearNode.node;

        // 2. 互換エッジの線上に接触していれば自動分割して分岐ノードを生成
        const nearEdge = this.findNearestEdgePoint(pt, rKm, (e) => edgeKindsCompatible(e.kind, kind));
        // 端点に当たった場合、その分岐点につなげない組み合わせ（高速本線×一般道）なら新しいノードにする
        const endNode = nearEdge && (nearEdge.atStart ? this.nodes.get(nearEdge.edge.from) : nearEdge.atEnd ? this.nodes.get(nearEdge.edge.to) : null);
        if (nearEdge && !(endNode && !nodeAcceptsKind(this, endNode, kind))) {
          const res = this.splitEdgeAt(nearEdge.edge.id, nearEdge.ll, { nodeKind: defaultNodeKindForEdge(kind), deferInteractions: true });
          if (res.split) {
            splitEvents.push(res);
            createdNodes.push(res.node);
          }
          return res.node;
        }
      }

      // 3. 新規ジャンクションノードを生成
      const node = this.addNode({ kind: defaultNodeKindForEdge(kind), ll: pt });
      createdNodes.push(node);
      return node;
    };

    const fromNode = resolveEndpoint(cleanPath[0], fromNodeId, fromSnapKm);
    const toNode = resolveEndpoint(cleanPath[cleanPath.length - 1], toNodeId, toSnapKm);

    // 端点座標をスナップ済みノードへ正確に一致させる
    cleanPath[0] = [fromNode.ll[0], fromNode.ll[1]];
    cleanPath[cleanPath.length - 1] = [toNode.ll[0], toNode.ll[1]];

    if (fromNode.id === toNode.id || pathLengthKm(cleanPath) < 0.008) {
      // 縮退エッジは作成しない
      return null;
    }

    const edge = this._insertEdge({ kind, from: fromNode.id, to: toNode.id, path: cleanPath, tracks, maxSpeedKmh, grade, level, oneway });
    if (!deferInteractions) {
      if (wasInteractionsClean) {
        const removedEdges = splitEvents.map((s) => s.removedEdge).filter(Boolean);
        const addedEdges = [edge];
        for (const s of splitEvents) if (s.newEdges) addedEdges.push(...s.newEdges);
        this._updateInteractionsForEdges(removedEdges, addedEdges);
      } else {
        this.recomputeRoadRailInteractions();
      }
    }
    return { edge, fromNode, toNode, createdNodes, splitEvents };
  }

  // 既存エッジ上に施設ノード（駅・新幹線駅・高速IC）を配置する
  // onEdges を渡すと、その ID 集合のエッジだけに置く（並走線の相対式ホームなど、すぐ隣の別線の駅とは重複扱いしない）
  placeFacilityOnEdge(ll, kind, { snapKm = 0.25, name = '', onEdges = null } = {}) {
    const nodeDef = INFRA_NODES[kind];
    if (!nodeDef || !nodeDef.isFacility) throw new Error(`Invalid facility node kind: ${kind}`);

    const edgeMatches =
      kind === 'ic' ? ((e) => INFRA_EDGES[e.kind]?.mode === 'road' && !INFRA_EDGES[e.kind]?.directAccess && !INFRA_EDGES[e.kind]?.ramp) :
      kind === 'shinkansen_station' ? ((e) => e.kind === 'shinkansen') :
      kind === 'station' ? ((e) => INFRA_EDGES[e.kind]?.mode === 'rail' && INFRA_EDGES[e.kind]?.railGroup !== 'shinkansen') : null;
    if (!edgeMatches) throw new Error(`Facility ${kind} is not placed on an edge`);

    // 物理的に丸被りする距離（駅/IC: 45m, 新幹線駅: 80m）だけ除外し、路面電車・都市鉄道の短い駅間を許容
    const minSepKm = kind === 'shinkansen_station' ? 0.08 : 0.045;
    const onLine = (n) => !onEdges || this.edgesOf(n.id).some((e) => onEdges.has(e.id));
    const dup = this.findNearestNode(ll, minSepKm, (n) => n.kind === kind && onLine(n));
    if (dup) return { ok: false, reason: 'duplicate', existing: dup.node };

    const hit = this.findNearestEdgePoint(ll, snapKm, onEdges ? ((e) => onEdges.has(e.id) && edgeMatches(e)) : edgeMatches);
    if (!hit) return { ok: false, reason: 'no_edge' };

    // 既存端点（非施設の分岐点）に近ければそのノードを昇格する
    const upgradeCandidate = hit.atStart ? this.nodes.get(hit.edge.from) : hit.atEnd ? this.nodes.get(hit.edge.to) : null;
    if (upgradeCandidate) {
      if (INFRA_NODES[upgradeCandidate.kind].isFacility) {
        return { ok: false, reason: 'occupied', existing: upgradeCandidate };
      }
      upgradeCandidate.kind = kind;
      upgradeCandidate.name = name;
      upgradeCandidate.capacity = nodeDef.capacity * upgradeCandidate.level;
      upgradeCandidate.cost = nodeDef.cost;
      upgradeCandidate.upkeep = nodeDef.upkeep * upgradeCandidate.level;
      this._version++;
      if (nodeDef.mode === 'rail') this._railVer++;
      return { ok: true, node: upgradeCandidate, upgraded: true, splitEvent: null };
    }

    const res = this.splitEdgeAt(hit.edge.id, hit.ll, { nodeKind: kind, nodeName: name });
    return { ok: true, node: res.node, upgraded: false, splitEvent: res };
  }

  // エッジを削除し、必要なら次数0の孤立分岐ノード（非施設）を自動整理する
  removeEdge(edgeId, { pruneOrphanJunctions = true } = {}) {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;
    const wasInteractionsClean = this._interactionVer === this._version;
    this.edges.delete(edgeId);
    this.adj.get(edge.from)?.delete(edgeId);
    this.adj.get(edge.to)?.delete(edgeId);

    if (pruneOrphanJunctions) {
      for (const nid of [edge.from, edge.to]) {
        const n = this.nodes.get(nid);
        if (n && !n.fixed && !INFRA_NODES[n.kind].isFacility && this.degree(nid) === 0) {
          this.nodes.delete(nid);
          this.adj.delete(nid);
        }
      }
    }
    this._version++;
    if (edge.mode === 'rail') this._railVer++;
    else if (edge.mode === 'road') this._roadShrinkVer++;
    if (wasInteractionsClean) this._updateInteractionsForEdges([edge], []);
    else this.recomputeRoadRailInteractions();
    return edge;
  }

  // 既存エッジのアップグレード／改良（種別・車線/線数・最高速度・地上/高架/地下）
  upgradeEdge(edgeId, { kind = null, tracks = null, maxSpeedKmh = null, grade = null, level = null } = {}) {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;
    const nextKind = kind && INFRA_EDGES[kind] ? kind : edge.kind;
    if (INFRA_EDGES[nextKind].mode !== edge.mode) return null;
    const evRes = evaluateUpgradeCost(edge, {
      kind: nextKind,
      tracks: tracks != null ? Number(tracks) : edge.tracks,
      maxSpeedKmh: maxSpeedKmh != null ? Number(maxSpeedKmh) : edge.targetSpeedKmh,
      grade: grade || edge.grade,
      level,
    });
    if (!evRes.changed) return { changed: false, cost: 0, edge };

    const ev = evRes.newEv;
    if (nextKind !== edge.kind && edge.mode === 'road') edge.oneway = !!INFRA_EDGES[nextKind].oneway;
    edge.kind = nextKind;
    edge.grade = ev.grade;
    edge.lvl = ev.level;
    edge.tracks = ev.tracks;
    edge.targetSpeedKmh = ev.targetSpeedKmh;
    edge.designSpeedKmh = ev.designSpeedKmh;
    edge.curvePenaltyKmh = ev.curvePenaltyKmh;
    edge.baseFreeFlowTimeMin = ev.freeFlowTimeMin;
    edge.freeFlowTimeMin = ev.freeFlowTimeMin;
    edge.baseCapacity = ev.capacity;
    edge.capacity = ev.capacity;
    edge.cost = ev.cost;
    edge.upkeep = ev.upkeep;
    edge.effectiveTimeMin = ev.freeFlowTimeMin;
    // 車線を減らすとバス専用レーンが置けなくなることがある
    edge.extras = sanitizeExtras(edge, edge.extras);
    this._version++;
    if (edge.mode === 'rail') this._railVer++;
    else if (edge.mode === 'road') this._roadShrinkVer++;
    this.recomputeRoadRailInteractions();
    return { changed: true, cost: evRes.cost, edge };
  }

  // 同一種別・同一構造で連続する区間（分岐のない一本道）のエッジID一覧を取得（一括アップグレード用）
  getConnectedChainEdges(edgeId) {
    const start = this.edges.get(edgeId);
    if (!start) return [];
    const visited = new Set([start.id]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.pop();
      for (const nid of [cur.from, cur.to]) {
        const inc = this.edgesOf(nid);
        if (inc.length !== 2) continue;
        for (const nb of inc) {
          if (visited.has(nb.id)) continue;
          if (nb.kind === start.kind && nb.grade === start.grade && nb.tracks === start.tracks) {
            visited.add(nb.id);
            queue.push(nb);
          }
        }
      }
    }
    return [...visited];
  }

  // 地上鉄道×地上道路の踏切検出と、路面電車（併用軌道）並走による道路容量低下を一括再計算
  // ※ 鉄道同士の交差干渉は行わず、高架・地下およびモノレールは踏切も道路容量低下も発生しない
  recomputeRoadRailInteractions() {
    if (this._interactionVer === this._version) return this._crossings;

    const surfaceRoads = [];
    const surfaceRails = [];
    const surfaceTrams = [];

    for (const e of this.edges.values()) {
      e.crossingCount = 0;
      e.tramShared = false;
      e.tramSharedFrac = 0;
      e.capacity = e.baseCapacity ?? e.capacity;
      e.freeFlowTimeMin = e.baseFreeFlowTimeMin ?? e.freeFlowTimeMin;
      if (!e.bboxXY) e.bboxXY = polylineBBox(e.xy);

      if (e.mode === 'road' && e.grade === 'surface') {
        surfaceRoads.push(e);
      } else if (e.mode === 'rail' && e.grade === 'surface') {
        if (e.kind === 'tram') surfaceTrams.push(e);
        else if (e.kind !== 'monorail') surfaceRails.push(e);
      }
    }

    const crossings = [];
    const crossGrid = new Map();
    const C_INV = 10; // 0.1km バケット（重複閾値 30m に対し 3x3 探索で完全網羅）
    const cKey = (cx, cy) => (cx + 1048576) * 2097152 + (cy + 1048576);
    const addCrossing = (pt, roadEdge, railEdge) => {
      const px = pt[0], py = pt[1];
      const cx = Math.floor(px * C_INV);
      const cy = Math.floor(py * C_INV);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const arr = crossGrid.get(cKey(cx + dx, cy + dy));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i];
            const ex = c.xy[0] - px, ey = c.xy[1] - py;
            if (ex * ex + ey * ey < 0.0009) return; // 0.03km^2
          }
        }
      }
      const entry = { xy: pt, ll: toLL(pt), roadEdgeId: roadEdge.id, railEdgeId: railEdge.id };
      crossings.push(entry);
      const ck = cKey(cx, cy);
      let bucket = crossGrid.get(ck);
      if (!bucket) { bucket = []; crossGrid.set(ck, bucket); }
      bucket.push(entry);
      roadEdge.crossingCount++;
      railEdge.crossingCount++;
    };

    // 1. 地上鉄道（一般在来線・ローカル線・複々線等）× 地上道路 → 踏切（2km 空間バケットで O(E) 化）
    const GRID_KM = 2;
    const INV_GRID = 1 / GRID_KM;
    const gKey = (gx, gy) => (gx + 65536) * 131072 + (gy + 65536);
    const indexEdges = (list, pad = 0) => {
      const m = new Map();
      for (let i = 0; i < list.length; i++) {
        const b = list[i].bboxXY;
        const x0 = Math.floor((b[0] - pad) * INV_GRID);
        const x1 = Math.floor((b[2] + pad) * INV_GRID);
        const y0 = Math.floor((b[1] - pad) * INV_GRID);
        const y1 = Math.floor((b[3] + pad) * INV_GRID);
        for (let gx = x0; gx <= x1; gx++) {
          for (let gy = y0; gy <= y1; gy++) {
            const k = gKey(gx, gy);
            let arr = m.get(k);
            if (!arr) { arr = []; m.set(k, arr); }
            arr.push(i);
          }
        }
      }
      return m;
    };

    if (surfaceRails.length > 0 && surfaceRoads.length > 0) {
      const railGrid = indexEdges(surfaceRails, 0);
      const seenRail = new Int32Array(surfaceRails.length);
      let rStamp = 0;
      for (let i = 0; i < surfaceRoads.length; i++) {
        const r = surfaceRoads[i];
        const rb = r.bboxXY;
        const x0 = Math.floor(rb[0] * INV_GRID), x1 = Math.floor(rb[2] * INV_GRID);
        const y0 = Math.floor(rb[1] * INV_GRID), y1 = Math.floor(rb[3] * INV_GRID);
        rStamp++;
        for (let gx = x0; gx <= x1; gx++) {
          for (let gy = y0; gy <= y1; gy++) {
            const arr = railGrid.get(gKey(gx, gy));
            if (!arr) continue;
            for (let k = 0; k < arr.length; k++) {
              const j = arr[k];
              if (seenRail[j] === rStamp) continue;
              seenRail[j] = rStamp;
              const t = surfaceRails[j];
              const tb = t.bboxXY;
              if (rb[2] < tb[0] || rb[0] > tb[2] || rb[3] < tb[1] || rb[1] > tb[3]) continue;
              const rxy = r.xy, txy = t.xy;
              const rLen = rxy.length - 1, tLen = txy.length - 1;
              for (let a = 0; a < rLen; a++) {
                const a0 = rxy[a], a1 = rxy[a + 1];
                const ax0 = a0[0] < a1[0] ? a0[0] : a1[0];
                const ax1 = a0[0] > a1[0] ? a0[0] : a1[0];
                if (ax1 < tb[0] || ax0 > tb[2]) continue;
                const ay0 = a0[1] < a1[1] ? a0[1] : a1[1];
                const ay1 = a0[1] > a1[1] ? a0[1] : a1[1];
                if (ay1 < tb[1] || ay0 > tb[3]) continue;
                for (let b = 0; b < tLen; b++) {
                  const b0 = txy[b], b1 = txy[b + 1];
                  const bx0 = b0[0] < b1[0] ? b0[0] : b1[0];
                  const bx1 = b0[0] > b1[0] ? b0[0] : b1[0];
                  if (ax1 < bx0 || ax0 > bx1) continue;
                  const by0 = b0[1] < b1[1] ? b0[1] : b1[1];
                  const by1 = b0[1] > b1[1] ? b0[1] : b1[1];
                  if (ay1 < by0 || ay0 > by1) continue;
                  const hit = segIntersect2D(a0, a1, b0, b1);
                  if (hit) addCrossing(hit, r, t);
                }
              }
            }
          }
        }
      }
    }

    // 2. 地上路面電車（併用軌道）と重なる地上道路 → 車の輸送能力を低下（モノレールは対象外）
    const TRAM_OVERLAP_KM = 0.035;
    if (surfaceTrams.length > 0 && surfaceRoads.length > 0) {
      const tramGrid = indexEdges(surfaceTrams, TRAM_OVERLAP_KM);
      const seenTram = new Int32Array(surfaceTrams.length);
      let tStamp = 0;
      for (let i = 0; i < surfaceRoads.length; i++) {
        const r = surfaceRoads[i];
        const rb = r.bboxXY;
        const candTrams = [];
        const x0 = Math.floor((rb[0] - TRAM_OVERLAP_KM) * INV_GRID);
        const x1 = Math.floor((rb[2] + TRAM_OVERLAP_KM) * INV_GRID);
        const y0 = Math.floor((rb[1] - TRAM_OVERLAP_KM) * INV_GRID);
        const y1 = Math.floor((rb[3] + TRAM_OVERLAP_KM) * INV_GRID);
        tStamp++;
        for (let gx = x0; gx <= x1; gx++) {
          for (let gy = y0; gy <= y1; gy++) {
            const arr = tramGrid.get(gKey(gx, gy));
            if (!arr) continue;
            for (let k = 0; k < arr.length; k++) {
              const j = arr[k];
              if (seenTram[j] === tStamp) continue;
              seenTram[j] = tStamp;
              const tr = surfaceTrams[j];
              const tb = tr.bboxXY;
              if (rb[2] + TRAM_OVERLAP_KM < tb[0] || rb[0] - TRAM_OVERLAP_KM > tb[2] ||
                  rb[3] + TRAM_OVERLAP_KM < tb[1] || rb[1] - TRAM_OVERLAP_KM > tb[3]) continue;
              candTrams.push(tr);
            }
          }
        }
        if (!candTrams.length) continue;

        // 道路延長に沿って等間隔サンプリングし、路面電車が並走している割合を測定
        const steps = Math.max(4, Math.min(28, Math.ceil(r.lengthKm / 0.06)));
        let totalSamples = 0;
        let sharedSamples = 0;
        for (let s = 0; s < r.xy.length - 1; s++) {
          const p0 = r.xy[s], p1 = r.xy[s + 1];
          const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const sub = Math.max(1, Math.round((segLen / Math.max(0.01, r.lengthKm)) * steps));
          for (let k = 0; k < sub; k++) {
            const u = (k + 0.5) / sub;
            const pt = [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u];
            totalSamples++;
            let near = false;
            for (let ti = 0; ti < candTrams.length && !near; ti++) {
              const txy = candTrams[ti].xy;
              for (let m = 0; m < txy.length - 1; m++) {
                if (segProject(pt, txy[m], txy[m + 1]).dist <= TRAM_OVERLAP_KM) {
                  near = true;
                  break;
                }
              }
            }
            if (near) sharedSamples++;
          }
        }
        const frac = totalSamples > 0 ? sharedSamples / totalSamples : 0;
        if (frac >= 0.15) {
          r.tramShared = true;
          r.tramSharedFrac = frac;
        }
      }
    }

    // 3. 踏切・併用軌道の影響を輸送容量および自由流所要時間へ反映
    for (const e of this.edges.values()) this._applyEdgeInteractionStats(e);

    this._crossings = crossings;
    this._interactionVer = this._version;
    return crossings;
  }

  _applyEdgeInteractionStats(e) {
    const baseCap = e.baseCapacity ?? e.capacity;
    const baseT0 = e.baseFreeFlowTimeMin ?? e.freeFlowTimeMin;
    if (e.mode === 'road') {
      const tramMult = e.tramShared ? Math.max(0.68, 1 - 0.28 * e.tramSharedFrac) : 1.0;
      const crossMult = e.crossingCount > 0 ? Math.max(0.65, 1 - 0.06 * e.crossingCount) : 1.0;
      e.capacity = Math.round(baseCap * tramMult * crossMult * extrasCapMult(e));
      e.freeFlowTimeMin = baseT0 + e.crossingCount * 0.35;
    } else if (e.mode === 'rail') {
      e.capacity = baseCap;
      e.freeFlowTimeMin = baseT0 + (e.crossingCount > 0 ? e.crossingCount * 0.08 : 0);
    }
  }

  // 単一エッジの追加・分割・削除に伴う踏切・併用軌道の差分更新（全3,500本の再走査を回避・<1ms）
  _updateInteractionsForEdges(removedEdges = [], addedEdges = []) {
    // 地上路面電車の追加・削除は近傍道路の併用軌道割合に影響するため全再計算へフォールバック
    for (let i = 0; i < removedEdges.length; i++) {
      const e = removedEdges[i];
      if (e && e.kind === 'tram' && e.grade === 'surface') return this.recomputeRoadRailInteractions();
    }
    for (let i = 0; i < addedEdges.length; i++) {
      const e = addedEdges[i];
      if (e && e.kind === 'tram' && e.grade === 'surface') return this.recomputeRoadRailInteractions();
    }

    const crossings = this._crossings;
    const dirtyEdges = new Set();

    // 1. 削除・分割されたエッジに紐づく踏切を除去
    if (removedEdges.length > 0 && crossings.length > 0) {
      const remIds = new Set();
      for (let i = 0; i < removedEdges.length; i++) if (removedEdges[i]) remIds.add(removedEdges[i].id);
      let w = 0;
      for (let i = 0; i < crossings.length; i++) {
        const c = crossings[i];
        if (remIds.has(c.roadEdgeId) || remIds.has(c.railEdgeId)) {
          const re = this.edges.get(c.roadEdgeId);
          const te = this.edges.get(c.railEdgeId);
          if (re && re.crossingCount > 0) { re.crossingCount--; dirtyEdges.add(re); }
          if (te && te.crossingCount > 0) { te.crossingCount--; dirtyEdges.add(te); }
        } else {
          crossings[w++] = c;
        }
      }
      crossings.length = w;
    }

    // 2. 新規・分割後エッジと交差する異モード地上エッジのみ判定
    const TRAM_OVERLAP_KM = 0.035;
    for (let ai = 0; ai < addedEdges.length; ai++) {
      const e = addedEdges[ai];
      if (!e || !this.edges.has(e.id)) continue;
      e.crossingCount = 0;
      e.tramShared = false;
      e.tramSharedFrac = 0;
      if (!e.bboxXY) e.bboxXY = polylineBBox(e.xy);
      dirtyEdges.add(e);
      if (e.grade !== 'surface') continue;
      const isRoad = e.mode === 'road';
      const isRail = e.mode === 'rail' && e.kind !== 'monorail' && e.kind !== 'tram';
      if (!isRoad && !isRail) continue;

      const eb = e.bboxXY;
      const exy = e.xy;
      const eLen = exy.length - 1;
      const candTrams = isRoad ? [] : null;

      for (const other of this.edges.values()) {
        if (other.grade !== 'surface') continue;
        if (isRoad) {
          if (other.mode !== 'rail' || other.kind === 'monorail') continue;
        } else {
          if (other.mode !== 'road') continue;
        }
        const ob = other.bboxXY || (other.bboxXY = polylineBBox(other.xy));
        if (isRoad && other.kind === 'tram') {
          if (!(eb[2] + TRAM_OVERLAP_KM < ob[0] || eb[0] - TRAM_OVERLAP_KM > ob[2] ||
                eb[3] + TRAM_OVERLAP_KM < ob[1] || eb[1] - TRAM_OVERLAP_KM > ob[3])) {
            candTrams.push(other);
          }
          continue;
        }
        if (eb[2] < ob[0] || eb[0] > ob[2] || eb[3] < ob[1] || eb[1] > ob[3]) continue;
        const oxy = other.xy;
        const oLen = oxy.length - 1;
        const roadEdge = isRoad ? e : other;
        const railEdge = isRoad ? other : e;
        for (let a = 0; a < eLen; a++) {
          const a0 = exy[a], a1 = exy[a + 1];
          const ax0 = a0[0] < a1[0] ? a0[0] : a1[0];
          const ax1 = a0[0] > a1[0] ? a0[0] : a1[0];
          if (ax1 < ob[0] || ax0 > ob[2]) continue;
          const ay0 = a0[1] < a1[1] ? a0[1] : a1[1];
          const ay1 = a0[1] > a1[1] ? a0[1] : a1[1];
          if (ay1 < ob[1] || ay0 > ob[3]) continue;
          for (let b = 0; b < oLen; b++) {
            const b0 = oxy[b], b1 = oxy[b + 1];
            const bx0 = b0[0] < b1[0] ? b0[0] : b1[0];
            const bx1 = b0[0] > b1[0] ? b0[0] : b1[0];
            if (ax1 < bx0 || ax0 > bx1) continue;
            const by0 = b0[1] < b1[1] ? b0[1] : b1[1];
            const by1 = b0[1] > b1[1] ? b0[1] : b1[1];
            if (ay1 < by0 || ay0 > by1) continue;
            const hit = segIntersect2D(a0, a1, b0, b1);
            if (!hit) continue;
            let dup = false;
            for (let ci = 0; ci < crossings.length; ci++) {
              const cx = crossings[ci].xy[0] - hit[0], cy = crossings[ci].xy[1] - hit[1];
              if (cx * cx + cy * cy < 0.0009) { dup = true; break; }
            }
            if (!dup) {
              crossings.push({ xy: hit, ll: toLL(hit), roadEdgeId: roadEdge.id, railEdgeId: railEdge.id });
              roadEdge.crossingCount++;
              railEdge.crossingCount++;
              dirtyEdges.add(other);
            }
          }
        }
      }

      if (isRoad && candTrams.length > 0) {
        const steps = Math.max(4, Math.min(28, Math.ceil(e.lengthKm / 0.06)));
        let totalSamples = 0, sharedSamples = 0;
        for (let s = 0; s < eLen; s++) {
          const p0 = exy[s], p1 = exy[s + 1];
          const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          const sub = Math.max(1, Math.round((segLen / Math.max(0.01, e.lengthKm)) * steps));
          for (let k = 0; k < sub; k++) {
            const u = (k + 0.5) / sub;
            const pt = [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u];
            totalSamples++;
            let near = false;
            for (let ti = 0; ti < candTrams.length && !near; ti++) {
              const txy = candTrams[ti].xy;
              for (let m = 0; m < txy.length - 1; m++) {
                if (segProject(pt, txy[m], txy[m + 1]).dist <= TRAM_OVERLAP_KM) { near = true; break; }
              }
            }
            if (near) sharedSamples++;
          }
        }
        const frac = totalSamples > 0 ? sharedSamples / totalSamples : 0;
        if (frac >= 0.15) { e.tramShared = true; e.tramSharedFrac = frac; }
      }
    }

    for (const e of dirtyEdges) this._applyEdgeInteractionStats(e);
    this._interactionVer = this._version;
    return crossings;
  }

  // 多段の高さ（D1）：新設予定の経路が、同じ層（高架/地下の同じ段）の既存エッジと平面上で交差する地点
  // 同じ層どうしは立体的にぶつかるので、どちらかを別の層へ逃がす必要がある
  levelConflicts(path, level, { ignoreIds = null } = {}) {
    if (!level || !path || path.length < 2) return [];
    const xy = path.map(toXY);
    const bb = polylineBBox(xy);
    const out = [];
    const endTol = 0.03;
    const nearEnd = (p) => Math.hypot(p[0] - xy[0][0], p[1] - xy[0][1]) < endTol
      || Math.hypot(p[0] - xy[xy.length - 1][0], p[1] - xy[xy.length - 1][1]) < endTol;
    for (const e of this.edges.values()) {
      if (ignoreIds && ignoreIds.has(e.id)) continue;
      const el = e.lvl ?? (e.grade === 'elevated' ? 1 : e.grade === 'underground' ? -1 : 0);
      if (el !== level) continue;
      const eb = e.bboxXY || (e.bboxXY = polylineBBox(e.xy));
      if (eb[2] < bb[0] || eb[0] > bb[2] || eb[3] < bb[1] || eb[1] > bb[3]) continue;
      for (let a = 0; a < xy.length - 1; a++) {
        for (let b = 0; b < e.xy.length - 1; b++) {
          const hit = segIntersect2D(xy[a], xy[a + 1], e.xy[b], e.xy[b + 1]);
          // 端点での接続（同じ高架どうしをつなぐ）は衝突ではない
          if (!hit || nearEnd(hit)) continue;
          if (!out.some((p) => Math.hypot(p[0] - hit[0], p[1] - hit[1]) < 0.03)) out.push(hit);
        }
      }
    }
    return out.map(toLL);
  }

  // 同じ層の既存エッジとぶつからない層を探す（希望の層から外側へ。見つからなければ希望の層のまま）
  freeLevelFor(path, grade, level = null, opts = {}) {
    const want = resolveEdgeLevel(grade, level);
    if (!want) return { level: 0, bumped: false, conflicts: 0 };
    const sign = Math.sign(want);
    const firstConf = this.levelConflicts(path, want, opts).length;
    if (!firstConf) return { level: want, bumped: false, conflicts: 0 };
    for (let n = Math.abs(want) + 1; n <= MAX_INFRA_LEVEL; n++) {
      if (!this.levelConflicts(path, sign * n, opts).length) return { level: sign * n, bumped: true, conflicts: 0, from: want };
    }
    return { level: want, bumped: false, conflicts: firstConf };
  }

  // 新設予定の経路（lon/lat 列）が既存の地上道路・地上鉄道と平面交差する地点（＝新しい踏切）
  previewCrossings(path, kind, grade = null) {
    const def = INFRA_EDGES[kind];
    if (!def || path.length < 2) return [];
    const g = grade || def.defaultGrade || 'surface';
    if (g !== 'surface') return [];
    let isRail;
    if (def.mode === 'rail') {
      if (kind === 'tram' || kind === 'monorail') return [];
      isRail = true;
    } else isRail = false;
    const xy = path.map(toXY);
    const bb = polylineBBox(xy);
    const out = [];
    for (const e of this.edges.values()) {
      if ((e.grade || 'surface') !== 'surface') continue;
      if (isRail ? e.mode !== 'road' : (e.mode !== 'rail' || e.kind === 'tram' || e.kind === 'monorail')) continue;
      const eb = e.bboxXY || (e.bboxXY = polylineBBox(e.xy));
      if (eb[2] < bb[0] || eb[0] > bb[2] || eb[3] < bb[1] || eb[1] > bb[3]) continue;
      for (let a = 0; a < xy.length - 1; a++) {
        for (let b = 0; b < e.xy.length - 1; b++) {
          const hit = segIntersect2D(xy[a], xy[a + 1], e.xy[b], e.xy[b + 1]);
          if (hit && !out.some((p) => Math.hypot(p[0] - hit[0], p[1] - hit[1]) < 0.03)) out.push(hit);
        }
      }
    }
    return out.map(toLL);
  }

  // 非施設ノード（分岐点）を駅などの施設に昇格する
  convertNodeToFacility(nodeId, kind, name = '') {
    const n = this.nodes.get(nodeId);
    const def = INFRA_NODES[kind];
    if (!n || !def || INFRA_NODES[n.kind]?.isFacility || n.fixed) return null;
    n.kind = kind;
    n.mode = def.mode;
    n.name = name;
    n.capacity = def.capacity * n.level;
    n.cost = def.cost;
    n.upkeep = def.upkeep * n.level;
    this._version++;
    if (n.mode === 'rail') this._railVer++;
    return n;
  }

  // ノード src につながる道路をすべて dst へ付け替え、src を消す（同じ地点の交差をひとつの交差点にまとめる）
  mergeNodeInto(srcId, dstId) {
    const src = this.nodes.get(srcId), dst = this.nodes.get(dstId);
    if (!src || !dst || srcId === dstId) return null;
    if (!this.adj.has(dstId)) this.adj.set(dstId, new Set());
    let railTouched = src.mode === 'rail' || dst.mode === 'rail';
    for (const eid of [...(this.adj.get(srcId) || [])]) {
      const e = this.edges.get(eid);
      if (!e) continue;
      if (e.mode === 'rail') railTouched = true;
      if (e.from === srcId) { e.from = dstId; e.path[0] = [...dst.ll]; e.xy[0] = [...dst.xy]; }
      if (e.to === srcId) { e.to = dstId; e.path[e.path.length - 1] = [...dst.ll]; e.xy[e.xy.length - 1] = [...dst.xy]; }
      e.bboxXY = polylineBBox(e.xy);
      if (e.from === e.to) { this.edges.delete(eid); this.adj.get(dstId).delete(eid); continue; }
      this.adj.get(dstId).add(eid);
    }
    this.adj.delete(srcId);
    this.nodes.delete(srcId);
    this._version++;
    if (railTouched) this._railVer++;
    this._roadShrinkVer++;
    this.recomputeRoadRailInteractions();
    return dst;
  }

  // 道路の一方通行の切り替え
  setEdgeOneway(edgeId, oneway) {
    const e = this.edges.get(edgeId);
    if (!e || e.mode !== 'road') return null;
    e.oneway = !!oneway;
    this._version++;
    return e;
  }

  // 道路の向きを反転（一方通行の向きを逆にする）
  reverseEdge(edgeId) {
    const e = this.edges.get(edgeId);
    if (!e) return null;
    [e.from, e.to] = [e.to, e.from];
    e.path.reverse();
    e.xy.reverse();
    this._version++;
    if (e.mode === 'rail') this._railVer++;
    return e;
  }

  // 交差点・JCT・IC の形式（信号／ラウンドアバウト／片側高架／トランペット型／タービン型 など）を変更
  setJunctionControl(nodeId, control) {
    const n = this.nodes.get(nodeId);
    const form = JUNCTION_FORMS[control];
    if (!n || !form || !formsFor(this, n).includes(control)) return null;
    const t = junctionType(this, n);
    const def = INFRA_NODES[n.kind];
    n.control = control;
    if (!junctionOptionAllowed(form, t)) n.jopt = undefined;
    n.capacity = def.capacity * (n.level || 1) * formCapMult(form, t) * junctionOptCapMult(n);
    n.cost = (n.fixed ? 0 : def.cost) + formCost(form, t);
    n.upkeep = Math.max(0, (n.fixed ? 0 : def.upkeep * (n.level || 1)) + formUpkeep(form, t));
    this._version++;
    return n;
  }

  // 駅の規模（1〜3）を変更：処理容量・維持費が規模に比例
  setDepot(nodeId, level) {
    const n = this.nodes.get(nodeId);
    if (!n || n.kind !== 'station') return null;
    const lv = Math.max(0, Math.min(2, Math.round(level)));
    if ((n.depot || 0) === lv) return null;
    n.depot = lv;
    this._version++;
    this._railVer++;
    return n;
  }

  // 付帯施設の増設・撤去
  setModule(nodeId, moduleId, on) {
    const n = this.nodes.get(nodeId);
    const def = n && INFRA_NODES[n.kind];
    if (!def || MODULES[moduleId]?.host !== n.kind) return null;
    const has = hasModule(n, moduleId);
    if (has === !!on) return null;
    n.modules = on ? [...(n.modules || []), moduleId] : n.modules.filter((x) => x !== moduleId);
    n.capacity = def.capacity * (n.level || 1) * moduleCapMult(n);
    this._version++;
    if (n.mode === 'rail') this._railVer++;
    return n;
  }

  // 貨物ホームの併設・撤去
  setFreightYard(nodeId, on) {
    const n = this.nodes.get(nodeId);
    if (!n || n.kind !== 'station' || !!n.freightYard === !!on) return null;
    n.freightYard = !!on;
    this._version++;
    this._railVer++;
    return n;
  }

  // 道路の付帯設備の設置・撤去（D5）
  setEdgeExtra(edgeId, extraId, on) {
    const e = this.edges.get(edgeId);
    if (!e || !ROAD_EXTRAS[extraId]) return null;
    const has = (e.extras || []).includes(extraId);
    if (!!on === has) return null;
    if (on && !extraAllowed(e, extraId)) return null;
    e.extras = on ? [...(e.extras || []), extraId] : e.extras.filter((x) => x !== extraId);
    this._version++;
    this.recomputeRoadRailInteractions();
    return e;
  }

  // 交差点の制御オプション（D5）：平面交差点（信号・ラウンドアバウト）のみ。組み合わせ可
  setJunctionOption(nodeId, optId, on) {
    const n = this.nodes.get(nodeId);
    if (!n || !JUNCTION_OPTIONS[optId]) return null;
    const t = junctionType(this, n);
    if (on && !junctionOptionAllowed(JUNCTION_FORMS[formOf(this, n)], t)) return null;
    const has = (n.jopt || []).includes(optId);
    if (!!on === has) return null;
    const next = on ? [...(n.jopt || []), optId] : n.jopt.filter((x) => x !== optId);
    n.jopt = next.length ? next : undefined;
    this._version++;
    return n;
  }

  // 鉄道の分岐点の立体交差化（D2）
  // 空港の航空路線を差し替える（null で「自動」に戻す）。差し替え前の路線を返す
  setAirRoutes(id, routes) {
    const n = this.nodes.get(id);
    if (!n || n.kind !== 'airport') return null;
    const prev = Array.isArray(n.airRoutes) ? n.airRoutes.map((r) => ({ ...r })) : null;
    n.airRoutes = routes == null ? undefined : sanitizeAirRoutes(routes);
    this.version = (this.version || 0) + 1;
    return { prev };
  }

  setFlyover(nodeId, on) {
    const n = this.nodes.get(nodeId);
    if (!n || n.mode !== 'rail' || !!n.flyover === !!on) return null;
    n.flyover = !!on;
    this._version++;
    this._railVer++;
    return n;
  }

  setNodeLevel(nodeId, level) {
    const n = this.nodes.get(nodeId);
    const def = n && INFRA_NODES[n.kind];
    if (!def) return null;
    const lv = Math.max(1, Math.min(3, Math.round(level)));
    n.level = lv;
    n.capacity = def.capacity * lv * moduleCapMult(n);
    n.upkeep = n.fixed ? 0 : def.upkeep * lv;
    this._version++;
    if (n.mode === 'rail') this._railVer++;
    return n;
  }

  getCrossings() {
    return this.recomputeRoadRailInteractions();
  }

  // 異モード・新幹線↔在来線間の自動乗換リンク（Virtual Transfer Edge）を動的生成する（トポロジー不変の間はキャッシュ）
  // 乗換リンク（距離ルールによる自動リンク）＋路線バスのフィーダー・フェリー航路のリンク（applyTransitService が毎月書き込む）
  getTransferLinks() {
    const rule = this._ruleTransferLinks();
    const extra = (this.serviceLinks || []).filter((l) => this.nodes.has(l.from) && this.nodes.has(l.to));
    if (this.passages.length) extra.push(...passageLinks(this));
    return extra.length ? rule.concat(extra) : rule;
  }

  _ruleTransferLinks() {
    if (this._transferCache && this._transferCacheVer === this._version) {
      return this._transferCache;
    }
    const links = [];
    const seen = new Set();
    const list = [...this.nodes.values()];

    // 2km 空間バケットで全国数万ノードの自動乗換リンク生成を O(N^2) → O(N) 化
    const BK = 2.0;
    const INV_BK = 1 / BK;
    const bKey = (bx, by) => (bx + 65536) * 131072 + (by + 65536);
    const buckets = new Map();
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      const k = bKey(Math.floor(n.xy[0] * INV_BK), Math.floor(n.xy[1] * INV_BK));
      let arr = buckets.get(k);
      if (!arr) { arr = []; buckets.set(k, arr); }
      arr.push(n);
    }

    for (const rule of TRANSFER_RULES) {
      const setA = new Set(rule.kindsA);
      const setB = new Set(rule.kindsB);
      const maxD2 = rule.maxKm * rule.maxKm;
      const rCells = Math.ceil(rule.maxKm * INV_BK);
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        if (!setA.has(a.kind)) continue;
        const bx0 = Math.floor(a.xy[0] * INV_BK);
        const by0 = Math.floor(a.xy[1] * INV_BK);
        for (let dx = -rCells; dx <= rCells; dx++) {
          for (let dy = -rCells; dy <= rCells; dy++) {
            const arr = buckets.get(bKey(bx0 + dx, by0 + dy));
            if (!arr) continue;
            for (let j = 0; j < arr.length; j++) {
              const b = arr[j];
              if (a === b || !setB.has(b.kind)) continue;
              const ddx = a.xy[0] - b.xy[0];
              const ddy = a.xy[1] - b.xy[1];
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 > maxD2) continue;
              const pairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
              if (seen.has(pairKey)) continue;
              seen.add(pairKey);
              const d = Math.sqrt(d2);
              const walkMin = (d / 4.5) * 60; // 徒歩移動時間（4.5km/h）
              links.push({
                from: a.id,
                to: b.id,
                distKm: d,
                timeMin: rule.timeMin + walkMin,
                transfer: true,
              });
            }
          }
        }
      }
    }
    this._transferCache = links;
    this._transferCacheVer = this._version;
    return links;
  }

  // MapLibre 描画用 GeoJSON（全国大規模時は bbox / trunkOnly で画面内＋幹線骨格のみ抽出可能）
  toGeoJSON({ bbox = null, trunkOnly = false } = {}) {
    const crossings = this.recomputeRoadRailInteractions();
    const xyRange = bbox ? bboxToXYRange(bbox) : null;
    const isTrunkEdge = (k) => k === 'shinkansen' || k === 'highway' || k === 'highway_wide' || k === 'rail' || k === 'commuter_rail' || k === 'arterial';
    const isMajorNode = (k) => k === 'airport' || k === 'port' || k === 'shinkansen_station' || k === 'station' || k === 'ic';
    const edgeFeatures = [];
    for (const e of this.edges.values()) {
      if (trunkOnly && !isTrunkEdge(e.kind)) continue;
      if (xyRange && !isTrunkEdge(e.kind)) {
        const eb = e.bboxXY || (e.bboxXY = polylineBBox(e.xy));
        if (eb[2] < xyRange.minX || eb[0] > xyRange.maxX || eb[3] < xyRange.minY || eb[1] > xyRange.maxY) continue;
      } else if (xyRange) {
        const eb = e.bboxXY || (e.bboxXY = polylineBBox(e.xy));
        if (eb[2] < xyRange.minX || eb[0] > xyRange.maxX || eb[3] < xyRange.minY || eb[1] > xyRange.maxY) continue;
      }
      const def = INFRA_EDGES[e.kind];
      const trackRatio = e.tracks / Math.max(1, def.defaultTracks || 2);
      const dynW = Math.round(def.width * (0.72 + 0.28 * Math.sqrt(trackRatio)) * 100) / 100;
      const hasDivider = e.mode === 'road' && !def.ramp && (e.tracks >= 4 || !def.directAccess);
      edgeFeatures.push({
        type: 'Feature',
        properties: {
          id: e.id,
          kind: e.kind,
          mode: e.mode,
          grade: e.grade || def.defaultGrade || 'surface',
          color: def.color,
          casing: def.casing || '#ffffff',
          w: dynW,
          tracks: e.tracks,
          hasDivider,
          // 一般道の立体交差の高架（側道の上に一回り細く描く）
          // 2：その他の高架道路（交差する地上の道路の上に重ねて描く）
          ovp: e.grade !== 'elevated' || e.mode !== 'road' ? 0
            : (def.directAccess && this.nodes.get(e.from)?.control === 'merge' && this.nodes.get(e.to)?.control === 'merge') ? 1 : 2,
          // 線の重なり順（高架を手前に）
          z: 1 + (e.lvl ?? (e.grade === 'elevated' ? 1 : e.grade === 'underground' ? -1 : 0)),
          lvl: e.lvl ?? 0,
          tr: e.extras?.includes('trees') ? 1 : 0,
          nw: e.extras?.includes('noise_wall') ? 1 : 0,
          bl: e.extras?.includes('bus_lane') ? 1 : 0,
          oneway: !!e.oneway,
          tramShared: !!e.tramShared,
          crossingCount: e.crossingCount || 0,
          flow: e.flowPassenger + e.flowFreight,
          congestion: e.congestion,
          // 収益・乗車率オーバーレイ：有料区間か、区間損益（億円/km/年）、旅客数（人/日）
          rv: e.sectionProfit == null ? 0 : 1,
          pk: e.sectionProfit == null || !(e.lengthKm > 0) ? 0 : Math.round((e.sectionProfit / e.lengthKm / 1e8) * 100) / 100,
          pax: e.flowPassenger || 0,
        },
        geometry: { type: 'LineString', coordinates: e.path },
      });
    }

    const nodeFeatures = [];
    const platformFeatures = [];
    for (const n of this.nodes.values()) {
      if (trunkOnly && !isMajorNode(n.kind)) continue;
      if (xyRange && (n.xy[0] < xyRange.minX || n.xy[0] > xyRange.maxX || n.xy[1] < xyRange.minY || n.xy[1] > xyRange.maxY)) continue;
      nodeFeatures.push({
        type: 'Feature',
        properties: {
          id: n.id,
          kind: n.kind,
          mode: n.mode,
          name: n.name,
          isFacility: INFRA_NODES[n.kind].isFacility,
          ridership: n.ridership,
          congestion: n.congestion,
        },
        geometry: { type: 'Point', coordinates: n.ll },
      });
      if (!trunkOnly && (n.kind === 'station' || n.kind === 'shinkansen_station')) {
        let ux = 1, uy = 0;
        const inc = this.edgesOf(n.id);
        for (let i = 0; i < inc.length; i++) {
          const e = inc[i];
          if (e.mode !== 'rail' || !e.xy || e.xy.length < 2) continue;
          const pts = e.xy;
          const p0 = e.from === n.id ? pts[0] : pts[pts.length - 1];
          const p1 = e.from === n.id ? pts[1] : pts[pts.length - 2];
          const dx = p1[0] - p0[0];
          const dy = p1[1] - p0[1];
          const len = Math.hypot(dx, dy);
          if (len > 1e-6) { ux = dx / len; uy = dy / len; break; }
        }
        const hl = n.kind === 'shinkansen_station' ? 0.15 : 0.10;
        const hw = n.kind === 'shinkansen_station' ? 0.034 : 0.025;
        const cx = n.xy[0], cy = n.xy[1];
        const c1 = toLL([cx + ux * hl - uy * hw, cy + uy * hl + ux * hw]);
        const c2 = toLL([cx + ux * hl + uy * hw, cy + uy * hl - ux * hw]);
        const c3 = toLL([cx - ux * hl + uy * hw, cy - uy * hl - ux * hw]);
        const c4 = toLL([cx - ux * hl - uy * hw, cy - uy * hl + ux * hw]);
        platformFeatures.push({
          type: 'Feature',
          properties: { id: n.id, kind: n.kind },
          geometry: { type: 'Polygon', coordinates: [[c1, c2, c3, c4, c1]] },
        });
      }
    }

    const crossingFeatures = [];
    if (!trunkOnly) {
      for (let idx = 0; idx < crossings.length; idx++) {
        const c = crossings[idx];
        if (xyRange && (c.xy[0] < xyRange.minX || c.xy[0] > xyRange.maxX || c.xy[1] < xyRange.minY || c.xy[1] > xyRange.maxY)) continue;
        crossingFeatures.push({
          type: 'Feature',
          properties: { id: `x-${idx}`, roadEdgeId: c.roadEdgeId, railEdgeId: c.railEdgeId },
          geometry: { type: 'Point', coordinates: c.ll },
        });
      }
    }

    return {
      edges: { type: 'FeatureCollection', features: edgeFeatures },
      nodes: { type: 'FeatureCollection', features: nodeFeatures },
      crossings: { type: 'FeatureCollection', features: crossingFeatures },
      platforms: { type: 'FeatureCollection', features: platformFeatures },
    };
  }

  serialize() {
    const round = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];
    return {
      nextNodeNum: this.nextNodeNum,
      nextEdgeNum: this.nextEdgeNum,
      passages: this.passages.length ? this.passages.map((p) => ({ ...p })) : undefined,
      nodes: [...this.nodes.values()].map((n) => ({
        id: n.id,
        kind: n.kind,
        ll: round(n.ll),
        name: n.name,
        level: n.level,
        fixed: n.fixed,
        description: n.description || undefined,
        control: n.control || undefined,
        ang: n.angle ? n.angle : undefined,
        depot: n.depot || undefined,
        freightYard: n.freightYard || undefined,
        flyover: n.flyover || undefined,
        jopt: n.jopt?.length ? [...n.jopt] : undefined,
        ar: Array.isArray(n.airRoutes) ? n.airRoutes.map((r) => ({ ...r })) : undefined,
        modules: n.modules?.length ? [...n.modules] : undefined,
      })),
      edges: [...this.edges.values()].map((e) => {
        const def = INFRA_EDGES[e.kind];
        const out = {
          id: e.id,
          kind: e.kind,
          from: e.from,
          to: e.to,
          path: e.path.map(round),
          tracks: e.tracks,
          cost: e.cost,
        };
        if (e.targetSpeedKmh && def && e.targetSpeedKmh !== def.maxSpeedKmh) {
          out.spd = e.targetSpeedKmh;
        }
        if (e.grade && def && e.grade !== (def.defaultGrade || 'surface')) {
          out.grd = e.grade;
        }
        if (Math.abs(e.lvl || 0) > 1) out.lv = e.lvl;
        if (e.extras?.length) out.ex = [...e.extras];
        if (def && !!e.oneway !== !!def.oneway) out.ow = e.oneway ? 1 : 0;
        return out;
      }),
    };
  }

  deserialize(data) {
    this.clear();
    if (!data) return;
    this.nextNodeNum = data.nextNodeNum || 1;
    this.nextEdgeNum = data.nextEdgeNum || 1;
    for (const n of data.nodes || []) {
      this.addNode(n);
    }
    for (const e of data.edges || []) {
      if (!this.nodes.has(e.from) || !this.nodes.has(e.to)) continue;
      this._insertEdge({
        id: e.id,
        kind: e.kind,
        from: e.from,
        to: e.to,
        path: e.path,
        tracks: e.tracks,
        maxSpeedKmh: e.spd ?? null,
        grade: e.grd ?? null,
        level: e.lv ?? null,
        extras: e.ex ?? null,
        costOverride: e.cost,
        oneway: e.ow != null ? !!e.ow : null,
      });
    }
    this.passages = (data.passages || []).filter((p) => this.nodes.has(p.a) && this.nodes.has(p.b)).map((p) => ({ ...p }));
    // 交差点の形式（道路がそろってから容量・維持費を反映）
    for (const n of this.nodes.values()) {
      if (n.control && JUNCTION_FORMS[n.control === 'interchange' ? 'cloverleaf' : n.control]) {
        const c = n.control === 'interchange' ? 'cloverleaf' : n.control;
        if (!this.setJunctionControl(n.id, c)) n.control = undefined;
      }
    }
    this.recomputeRoadRailInteractions();
  }
}
