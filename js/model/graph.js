// マルチモーダルインフラグラフ（骨格層）：Node / Edge 管理、スナップ、自動分割結合、乗換リンク、GeoJSON・永続化
import { toXY, toLL, distKm, pathLengthKm } from '../geo.js';
import { INFRA_EDGES, INFRA_NODES, TRANSFER_RULES } from '../config/constants.js';
import { evaluateInfraEdge } from './cost.js';

function segProject(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const proj = [a[0] + dx * t, a[1] + dy * t];
  return { proj, t, dist: Math.hypot(p[0] - proj[0], p[1] - proj[1]) };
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
// 在来系鉄道同士(railGroup='conventional')は相互直通可能、新幹線は別軌間のため駅乗換リンクで接続
export function edgeKindsCompatible(kindA, kindB) {
  if (kindA === kindB) return true;
  const a = INFRA_EDGES[kindA];
  const b = INFRA_EDGES[kindB];
  if (!a || !b) return false;
  if (a.mode === 'road' && b.mode === 'road') {
    return !!a.directAccess === !!b.directAccess;
  }
  if (a.mode === 'rail' && b.mode === 'rail') {
    return (a.railGroup || 'conventional') === (b.railGroup || 'conventional');
  }
  return false;
}

export function defaultNodeKindForEdge(edgeKind) {
  return INFRA_EDGES[edgeKind]?.mode === 'rail' ? 'rail_junction' : 'junction';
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
    this._transferCache = null;
    this._transferCacheVer = -1;
  }

  clear() {
    this.nodes.clear();
    this.edges.clear();
    this.adj.clear();
    this.nextNodeNum = 1;
    this.nextEdgeNum = 1;
    this._version++;
    this._transferCache = null;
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

  addNode({ id = null, kind = 'junction', ll, name = '', level = 1, fixed = false, description = '' }) {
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
      capacity: def.capacity * level,
      cost: fixed ? 0 : def.cost,
      upkeep: fixed ? 0 : def.upkeep * level,
      fixed: !!fixed,
      description,
      // 計算派生値（保存不要）
      ridership: 0,
      congestion: 0,
    };
    this.nodes.set(nid, node);
    if (!this.adj.has(nid)) this.adj.set(nid, new Set());
    this._version++;
    return node;
  }

  removeNode(nodeId, { force = false } = {}) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    if (node.fixed && !force) return null;
    const incident = [...(this.adj.get(nodeId) || [])];
    const removedEdges = [];
    for (const eid of incident) {
      const e = this.removeEdge(eid, { pruneOrphanJunctions: false });
      if (e) removedEdges.push(e);
    }
    this.nodes.delete(nodeId);
    this.adj.delete(nodeId);
    this._version++;
    return { node, removedEdges };
  }

  // 指定半径内で最寄りのノードを探す
  findNearestNode(ll, radiusKm, filter = () => true) {
    const p = toXY(ll);
    let best = null;
    for (const node of this.nodes.values()) {
      if (!filter(node)) continue;
      const d = Math.hypot(node.xy[0] - p[0], node.xy[1] - p[1]);
      if (d <= radiusKm && (!best || d < best.distKm)) {
        best = { node, distKm: d };
      }
    }
    return best;
  }

  // 指定半径内で既存エッジの折れ線上の最近点を探す
  findNearestEdgePoint(ll, radiusKm, filter = () => true) {
    const p = toXY(ll);
    const endTol = Number.isFinite(radiusKm)
      ? Math.min(0.02, Math.max(0.005, radiusKm * 0.45))
      : 0.015;
    let best = null;
    for (const edge of this.edges.values()) {
      if (!filter(edge)) continue;
      const xy = edge.xy;
      for (let i = 0; i < xy.length - 1; i++) {
        const res = segProject(p, xy[i], xy[i + 1]);
        if (res.dist <= radiusKm && (!best || res.dist < best.distKm)) {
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
  _insertEdge({ id = null, kind, from, to, path, tracks = null, maxSpeedKmh = null, costOverride = null }) {
    const ev = evaluateInfraEdge(path, kind, tracks, maxSpeedKmh);
    const eid = id || this._allocEdgeId();
    const edge = {
      id: eid,
      kind,
      mode: ev.mode,
      from,
      to,
      path: path.map((pt) => [pt[0], pt[1]]),
      xy: path.map(toXY),
      lengthKm: ev.lengthKm,
      targetSpeedKmh: ev.targetSpeedKmh,
      designSpeedKmh: ev.designSpeedKmh,
      curvePenaltyKmh: ev.curvePenaltyKmh,
      freeFlowTimeMin: ev.freeFlowTimeMin,
      tracks: ev.tracks,
      capacity: ev.capacity,
      cost: costOverride != null ? costOverride : ev.cost,
      upkeep: costOverride != null ? Math.round(costOverride * INFRA_EDGES[kind].upkeepRate) : ev.upkeep,
      // 計算派生値（保存不要）
      flowPassenger: 0,
      flowFreight: 0,
      congestion: 0,
      effectiveTimeMin: ev.freeFlowTimeMin,
    };
    this.edges.set(eid, edge);
    if (!this.adj.has(from)) this.adj.set(from, new Set());
    if (!this.adj.has(to)) this.adj.set(to, new Set());
    this.adj.get(from).add(eid);
    this.adj.get(to).add(eid);
    this._version++;
    return edge;
  }

  // 既存エッジを指定座標で2分割し、中間に共有ノードを生成して返す
  splitEdgeAt(edgeId, splitLL, { nodeKind = null, nodeName = '' } = {}) {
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

    const e1 = this._insertEdge({ kind: edge.kind, from: edge.from, to: midNode.id, path: pathA, tracks: edge.tracks, maxSpeedKmh: edge.targetSpeedKmh, costOverride: costA });
    const e2 = this._insertEdge({ kind: edge.kind, from: midNode.id, to: edge.to, path: pathB, tracks: edge.tracks, maxSpeedKmh: edge.targetSpeedKmh, costOverride: costB });

    return { node: midNode, split: true, removedEdge: edge, newEdges: [e1, e2] };
  }

  // 始点・終点の自動スナップ＆エッジ分割結合を行いながら新しいエッジを敷設する
  addEdgePath(
    path,
    kind,
    {
      tracks = null,
      maxSpeedKmh = null,
      snapKm = 0.08,
      fromSnapKm = snapKm,
      toSnapKm = snapKm,
      fromNodeId = null,
      toNodeId = null,
    } = {},
  ) {
    if (!INFRA_EDGES[kind]) throw new Error(`Unknown infra edge kind: ${kind}`);
    if (!path || path.length < 2) return null;

    const cleanPath = path.map((p) => [p[0], p[1]]);
    const mode = INFRA_EDGES[kind].mode;
    const splitEvents = [];
    const createdNodes = [];

    const resolveEndpoint = (pt, explicitId, rKm) => {
      if (explicitId && this.nodes.has(explicitId)) return this.nodes.get(explicitId);

      if (rKm > 0) {
        // 1. 同一モード（または互換エッジを持つ）近接ノードへスナップ
        const nearNode = this.findNearestNode(pt, rKm, (n) => {
          if (n.mode !== mode) return false;
          const inc = this.edgesOf(n.id);
          if (!inc.length) return true;
          return inc.some((e) => edgeKindsCompatible(e.kind, kind));
        });
        if (nearNode) return nearNode.node;

        // 2. 互換エッジの線上に接触していれば自動分割して分岐ノードを生成
        const nearEdge = this.findNearestEdgePoint(pt, rKm, (e) => edgeKindsCompatible(e.kind, kind));
        if (nearEdge) {
          const res = this.splitEdgeAt(nearEdge.edge.id, nearEdge.ll, { nodeKind: defaultNodeKindForEdge(kind) });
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

    const edge = this._insertEdge({ kind, from: fromNode.id, to: toNode.id, path: cleanPath, tracks, maxSpeedKmh });
    return { edge, fromNode, toNode, createdNodes, splitEvents };
  }

  // 既存エッジ上に施設ノード（駅・新幹線駅・高速IC）を配置する
  placeFacilityOnEdge(ll, kind, { snapKm = 0.25, name = '' } = {}) {
    const nodeDef = INFRA_NODES[kind];
    if (!nodeDef || !nodeDef.isFacility) throw new Error(`Invalid facility node kind: ${kind}`);

    const edgeMatches =
      kind === 'ic' ? ((e) => INFRA_EDGES[e.kind]?.mode === 'road' && !INFRA_EDGES[e.kind]?.directAccess) :
      kind === 'shinkansen_station' ? ((e) => e.kind === 'shinkansen') :
      kind === 'station' ? ((e) => INFRA_EDGES[e.kind]?.mode === 'rail' && INFRA_EDGES[e.kind]?.railGroup !== 'shinkansen') : null;
    if (!edgeMatches) throw new Error(`Facility ${kind} is not placed on an edge`);

    // 近くに既存の同種施設がないかチェック
    const dup = this.findNearestNode(ll, 0.4, (n) => n.kind === kind);
    if (dup) return { ok: false, reason: 'duplicate', existing: dup.node };

    const hit = this.findNearestEdgePoint(ll, snapKm, edgeMatches);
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
      return { ok: true, node: upgradeCandidate, upgraded: true, splitEvent: null };
    }

    const res = this.splitEdgeAt(hit.edge.id, hit.ll, { nodeKind: kind, nodeName: name });
    return { ok: true, node: res.node, upgraded: false, splitEvent: res };
  }

  // エッジを削除し、必要なら次数0の孤立分岐ノード（非施設）を自動整理する
  removeEdge(edgeId, { pruneOrphanJunctions = true } = {}) {
    const edge = this.edges.get(edgeId);
    if (!edge) return null;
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
    return edge;
  }

  // 異モード・新幹線↔在来線間の自動乗換リンク（Virtual Transfer Edge）を動的生成する（トポロジー不変の間はキャッシュ）
  getTransferLinks() {
    if (this._transferCache && this._transferCacheVer === this._version) {
      return this._transferCache;
    }
    const links = [];
    const seen = new Set();
    const list = [...this.nodes.values()];

    for (const rule of TRANSFER_RULES) {
      const setA = new Set(rule.kindsA);
      const setB = new Set(rule.kindsB);
      const maxD2 = rule.maxKm * rule.maxKm;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        if (!setA.has(a.kind)) continue;
        for (let j = 0; j < list.length; j++) {
          if (i === j) continue;
          const b = list[j];
          if (!setB.has(b.kind)) continue;
          const dx = a.xy[0] - b.xy[0];
          const dy = a.xy[1] - b.xy[1];
          const d2 = dx * dx + dy * dy;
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
    this._transferCache = links;
    this._transferCacheVer = this._version;
    return links;
  }

  // MapLibre 描画用 GeoJSON
  toGeoJSON() {
    const edgeFeatures = [];
    for (const e of this.edges.values()) {
      const def = INFRA_EDGES[e.kind];
      const trackRatio = e.tracks / Math.max(1, def.defaultTracks || 2);
      const dynW = Math.round(def.width * (0.72 + 0.28 * Math.sqrt(trackRatio)) * 100) / 100;
      const hasDivider = e.mode === 'road' && (e.tracks >= 4 || !def.directAccess);
      edgeFeatures.push({
        type: 'Feature',
        properties: {
          id: e.id,
          kind: e.kind,
          mode: e.mode,
          color: def.color,
          w: dynW,
          tracks: e.tracks,
          hasDivider,
          flow: e.flowPassenger + e.flowFreight,
          congestion: e.congestion,
        },
        geometry: { type: 'LineString', coordinates: e.path },
      });
    }

    const nodeFeatures = [];
    for (const n of this.nodes.values()) {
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
    }

    return {
      edges: { type: 'FeatureCollection', features: edgeFeatures },
      nodes: { type: 'FeatureCollection', features: nodeFeatures },
    };
  }

  serialize() {
    const round = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];
    return {
      nextNodeNum: this.nextNodeNum,
      nextEdgeNum: this.nextEdgeNum,
      nodes: [...this.nodes.values()].map((n) => ({
        id: n.id,
        kind: n.kind,
        ll: round(n.ll),
        name: n.name,
        level: n.level,
        fixed: n.fixed,
        description: n.description || undefined,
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
        costOverride: e.cost,
      });
    }
  }
}
