// 範囲選択と一括操作（DOM 非依存）
// ・画面上の矩形（ピクセル）と、各要素を画面座標へ投影する関数から「矩形にかかる」エッジ・施設・建物を集める
// ・一括改良（線数・車線を 1 段増やす／高架化・地下化・地上化／最高速度を 1 段上げる）と一括撤去の費用見積もり
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { evaluateUpgradeCost } from './cost.js';

export const SALVAGE_RATE_DEFAULT = 0.2;

export const SELECT_FILTER_KEYS = [
  ['road', '道路'],
  ['rail', '鉄道'],
  ['facility', '駅・施設'],
  ['building', '建物'],
];

export function emptySelection() {
  return { edgeIds: new Set(), nodeIds: new Set(), buildingIds: new Set() };
}

export function selectionSize(sel) {
  return (sel?.edgeIds.size || 0) + (sel?.nodeIds.size || 0) + (sel?.buildingIds.size || 0);
}

const inRect = (p, r) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;

function segCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

// 線分が矩形に（一部でも）かかるか
export function segmentHitsRect(a, b, r) {
  if (inRect(a, r) || inRect(b, r)) return true;
  if (Math.max(a[0], b[0]) < r.x0 || Math.min(a[0], b[0]) > r.x1 || Math.max(a[1], b[1]) < r.y0 || Math.min(a[1], b[1]) > r.y1) return false;
  return segCross(a[0], a[1], b[0], b[1], r.x0, r.y0, r.x1, r.y0)
    || segCross(a[0], a[1], b[0], b[1], r.x1, r.y0, r.x1, r.y1)
    || segCross(a[0], a[1], b[0], b[1], r.x1, r.y1, r.x0, r.y1)
    || segCross(a[0], a[1], b[0], b[1], r.x0, r.y1, r.x0, r.y0);
}

export function normRect(a, b) {
  return { x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) };
}

// project(ll) → [x, y]（画面ピクセル）。filters は { road, rail, facility, building } の真偽
export function collectInRect(world, rect, project, filters = {}) {
  const f = { road: true, rail: true, facility: true, building: true, ...filters };
  const sel = emptySelection();
  const g = world.graph;
  for (const e of g.edges.values()) {
    const mode = INFRA_EDGES[e.kind]?.mode;
    if (!(mode === 'road' ? f.road : mode === 'rail' ? f.rail : false)) continue;
    const pts = e.path.map(project);
    for (let i = 0; i < pts.length - 1; i++) {
      if (segmentHitsRect(pts[i], pts[i + 1], rect)) { sel.edgeIds.add(e.id); break; }
    }
    if (pts.length === 1 && inRect(pts[0], rect)) sel.edgeIds.add(e.id);
  }
  if (f.facility) {
    for (const n of g.nodes.values()) {
      if (!INFRA_NODES[n.kind]?.isFacility || n.fixed) continue;
      if (inRect(project(n.ll), rect)) sel.nodeIds.add(n.id);
    }
  }
  if (f.building && world.buildings) {
    for (const b of world.buildings.all()) {
      if (inRect(project(b.ll), rect)) sel.buildingIds.add(b.id);
    }
  }
  return sel;
}

export function mergeSelection(a, b) {
  const out = emptySelection();
  for (const k of ['edgeIds', 'nodeIds', 'buildingIds']) {
    for (const id of a[k]) out[k].add(id);
    for (const id of b[k]) out[k].add(id);
  }
  return out;
}

// 選択の中身（消えた要素は落とす）
export function pruneSelection(world, sel) {
  const g = world.graph;
  for (const id of [...sel.edgeIds]) if (!g.getEdge(id)) sel.edgeIds.delete(id);
  for (const id of [...sel.nodeIds]) if (!g.getNode(id)) sel.nodeIds.delete(id);
  const bIds = new Set((world.buildings?.all() || []).map((b) => b.id));
  for (const id of [...sel.buildingIds]) if (!bIds.has(id)) sel.buildingIds.delete(id);
  return sel;
}

export function summarizeSelection(world, sel, salvageRate = SALVAGE_RATE_DEFAULT) {
  const g = world.graph;
  const s = { roadN: 0, roadKm: 0, railN: 0, railKm: 0, facilities: 0, stations: 0, buildings: sel.buildingIds.size, refund: 0, upkeep: 0 };
  for (const id of sel.edgeIds) {
    const e = g.getEdge(id);
    if (!e) continue;
    if (e.mode === 'rail') { s.railN++; s.railKm += e.lengthKm; } else { s.roadN++; s.roadKm += e.lengthKm; }
    s.refund += (e.cost || 0) * salvageRate;
    s.upkeep += e.upkeep || 0;
  }
  for (const id of sel.nodeIds) {
    const n = g.getNode(id);
    if (!n) continue;
    s.facilities++;
    if (n.kind === 'station' || n.kind === 'shinkansen_station') s.stations++;
    s.refund += (n.cost || 0) * salvageRate;
  }
  s.refund = Math.round(s.refund);
  s.upkeep = Math.round(s.upkeep);
  return s;
}

export const BULK_OPS = [
  ['tracks', '線数・車線を増やす'],
  ['speed', '最高速度を上げる'],
  ['elevated', '高架化'],
  ['underground', '地下化'],
  ['surface', '地上化'],
];

// 1 本のエッジに対する一括改良の内容（変わらないなら null）
export function bulkSpecFor(edge, op) {
  const def = INFRA_EDGES[edge.kind];
  if (!def) return null;
  if (op === 'tracks') {
    const opts = (def.trackOptions || [def.defaultTracks]).slice().sort((a, b) => a - b);
    const next = opts.find((v) => v > edge.tracks);
    return next ? { tracks: next } : null;
  }
  if (op === 'speed') {
    const opts = (def.speedOptions || [def.maxSpeedKmh]).slice().sort((a, b) => a - b);
    const cur = edge.targetSpeedKmh || def.maxSpeedKmh;
    const next = opts.find((v) => v > cur);
    return next ? { maxSpeedKmh: next } : null;
  }
  if (op === 'elevated' || op === 'underground' || op === 'surface') {
    const allowed = def.allowedGrades || ['surface', 'elevated', 'underground'];
    const cur = edge.grade || def.defaultGrade || 'surface';
    if (!allowed.includes(op) || cur === op) return null;
    return { grade: op };
  }
  return null;
}

// 一括改良の見積もり：{ edges: [{ id, spec, cost }], cost, skipped }
export function planBulkUpgrade(graph, edgeIds, op) {
  const out = { edges: [], cost: 0, skipped: 0 };
  for (const id of edgeIds) {
    const e = graph.getEdge(id);
    if (!e) continue;
    const spec = bulkSpecFor(e, op);
    if (!spec) { out.skipped++; continue; }
    const ev = evaluateUpgradeCost(e, spec);
    if (!ev.changed) { out.skipped++; continue; }
    out.edges.push({ id, spec, cost: ev.cost });
    out.cost += ev.cost;
  }
  return out;
}
