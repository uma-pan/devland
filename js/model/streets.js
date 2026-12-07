// 自律成長街路ネットワーク（L-System / フロンティア伸長型）＋沿道2.5D建築生成
// 骨格インフラ（主要幹線・駅・港・IC）から補助幹線(tier 2)・生活街路(tier 3)を毎ターン自律的に伸長させ、
// 実地形（海・急斜面回避）と用途別街区パターンに従って街を形成する。
import { toXY, toLL, kmPerDegLon } from '../geo.js';
import { sampleTerrainBasic } from '../terrain.js';
import { CELL_KM, INFRA_EDGES, INFRA_NODES, MESH_ZONES } from '../config/constants.js';
import { xyToGrid, cellKey, ABANDONED_COLOR, fadeColor } from './grid.js';
import { BLD_PAL, emitProceduralBuilding } from './proceduralBuildings.js';
import { isInsideHubFootprint } from './buildings.js';

const KM_PER_DEG_LAT = 110.574;
const BUCKET_KM = 0.14;
const INV_BUCKET_KM = 1 / BUCKET_KM;
const MAX_SEGMENTS = 14000;
const MAX_FRONTIERS = 600;
const TWO_PI = Math.PI * 2;

const round4 = (v) => Math.round(v * 10000) / 10000;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const bucketKey = (bx, by) => (bx + 1048576) * 2097152 + (by + 1048576);

function normAngle(a) {
  let r = a % TWO_PI;
  if (r < 0) r += TWO_PI;
  return r;
}

// 決定論的ハッシュ (0..1)
function hash01(a, b = 0, c = 0) {
  let s = (((a | 0) * 374761393) ^ ((b | 0) * 668265263) ^ ((c | 0) * 1442695041) ^ 0x5bf03635) >>> 0;
  s ^= s >>> 13;
  s = Math.imul(s, 1274126177) >>> 0;
  s ^= s >>> 16;
  return (s >>> 0) / 4294967296;
}

// 点と線分の最短距離の2乗（アロケーションなし高速版）
function pointSegDistSqVal(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) {
    const dx = px - ax, dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return dx * dx + dy * dy;
}

// 2線分の交点判定（端点ちょうどは除外）
function segIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const rX = bx - ax, rY = by - ay;
  const sX = dx - cx, sY = dy - cy;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-10) return null;
  const qpX = cx - ax, qpY = cy - ay;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t > 0.04 && t < 0.995 && u > 0.03 && u < 0.97) {
    return { t, u, x: ax + t * rX, y: ay + t * rY };
  }
  return null;
}

// 用途別の街路デザインパラメータ
function zoneStreetSpec(zone) {
  switch (zone) {
    case 'O_HIGH':
      return { stepMin: 0.095, stepMax: 0.115, jitter: 0.025, branchProb: 0.84, minClear: 0.062, steps: 14, organic: false };
    case 'C_HIGH':
    case 'R_HIGH':
      return { stepMin: 0.092, stepMax: 0.112, jitter: 0.035, branchProb: 0.8, minClear: 0.062, steps: 13, organic: false };
    case 'C_LOW':
      return { stepMin: 0.088, stepMax: 0.115, jitter: 0.1, branchProb: 0.68, minClear: 0.065, steps: 11, organic: true };
    case 'R_LOW':
      return { stepMin: 0.085, stepMax: 0.118, jitter: 0.17, branchProb: 0.6, minClear: 0.068, steps: 10, organic: true };
    case 'I_LIGHT':
    case 'I_HEAVY':
      return { stepMin: 0.13, stepMax: 0.165, jitter: 0.04, branchProb: 0.56, minClear: 0.096, steps: 10, organic: false };
    case 'A':
      return { stepMin: 0.21, stepMax: 0.27, jitter: 0.025, branchProb: 0.34, minClear: 0.17, steps: 6, organic: false };
    default:
      return { stepMin: 0.1, stepMax: 0.125, jitter: 0.08, branchProb: 0.55, minClear: 0.068, steps: 8, organic: false };
  }
}

export class StreetNetwork {
  constructor() {
    this.nodes = [];      // [{ id, x, y, deg, tier }]
    this.segments = [];   // [{ id, a, b, x0, y0, x1, y1, mx, my, len, ang, ux, uy, tier, cellKey, age }]
    this.frontiers = [];  // [{ nodeId, ang, tier, stepsLeft, bridgeLeft }]
    this.nodeBuckets = new Map();
    this.segBuckets = new Map();
    this.cellSegs = new Map();
    this.seededAnchors = new Set();
    this.lastSeedSig = '';
    this.stepCount = 0;
    this.hasFreshSegments = false;
    this._segMark = new Uint32Array(MAX_SEGMENTS + 64);
    this._segMarkGen = 0;
  }

  get segmentCount() {
    return this.segments.length;
  }

  get nodeCount() {
    return this.nodes.length;
  }

  clear() {
    this.nodes = [];
    this.segments = [];
    this.frontiers = [];
    this.nodeBuckets.clear();
    this.segBuckets.clear();
    this.cellSegs.clear();
    this._reachFull = true;
    this.seededAnchors.clear();
    this.lastSeedSig = '';
    this.stepCount = 0;
    this.hasFreshSegments = false;
  }

  // ---------- 空間ハッシュ ----------
  _bKey(bx, by) {
    return bucketKey(bx, by);
  }

  _addNode(x, y, tier = 3) {
    const id = this.nodes.length;
    const node = { id, x, y, deg: 0, tier };
    this.nodes.push(node);
    const bx = Math.floor(x * INV_BUCKET_KM);
    const by = Math.floor(y * INV_BUCKET_KM);
    const k = bucketKey(bx, by);
    let arr = this.nodeBuckets.get(k);
    if (!arr) { arr = []; this.nodeBuckets.set(k, arr); }
    arr.push(id);
    return node;
  }

  _indexSegment(seg) {
    const xMin = Math.floor((seg.x0 < seg.x1 ? seg.x0 : seg.x1) * INV_BUCKET_KM);
    const xMax = Math.floor((seg.x0 > seg.x1 ? seg.x0 : seg.x1) * INV_BUCKET_KM);
    const yMin = Math.floor((seg.y0 < seg.y1 ? seg.y0 : seg.y1) * INV_BUCKET_KM);
    const yMax = Math.floor((seg.y0 > seg.y1 ? seg.y0 : seg.y1) * INV_BUCKET_KM);
    for (let bx = xMin; bx <= xMax; bx++) {
      for (let by = yMin; by <= yMax; by++) {
        const k = bucketKey(bx, by);
        let arr = this.segBuckets.get(k);
        if (!arr) { arr = []; this.segBuckets.set(k, arr); }
        arr.push(seg.id);
      }
    }
    // 250mセル索引（始点・中点・終点のセルへ整数キー登録）
    const invCell = 1 / CELL_KM;
    const k0 = bucketKey(Math.floor(seg.x0 * invCell), Math.floor(seg.y0 * invCell));
    const km = bucketKey(Math.floor(seg.mx * invCell), Math.floor(seg.my * invCell));
    const k1 = bucketKey(Math.floor(seg.x1 * invCell), Math.floor(seg.y1 * invCell));
    let list = this.cellSegs.get(k0);
    if (!list) { list = []; this.cellSegs.set(k0, list); this._newKeys?.add(k0); }
    list.push(seg.id);
    if (km !== k0) {
      list = this.cellSegs.get(km);
      if (!list) { list = []; this.cellSegs.set(km, list); this._newKeys?.add(km); }
      list.push(seg.id);
    }
    if (k1 !== k0 && k1 !== km) {
      list = this.cellSegs.get(k1);
      if (!list) { list = []; this.cellSegs.set(k1, list); this._newKeys?.add(k1); }
      list.push(seg.id);
    }
  }

  _addSegment(aId, bId, tier = 3, age = 0) {
    if (aId === bId) return null;
    const na = this.nodes[aId];
    const nb = this.nodes[bId];
    if (!na || !nb) return null;
    const dx = nb.x - na.x;
    const dy = nb.y - na.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 0.018) return null;

    // 同一ノード対の重複チェック
    const nearby = this._querySegIds(na.x, na.y, nb.x, nb.y, 0.01);
    for (let i = 0; i < nearby.length; i++) {
      const s = this.segments[nearby[i]];
      if (!s) continue;
      if ((s.a === aId && s.b === bId) || (s.a === bId && s.b === aId)) return null;
    }

    const mx = (na.x + nb.x) * 0.5;
    const my = (na.y + nb.y) * 0.5;
    const [gx, gy] = xyToGrid(mx, my);
    const ang = normAngle(Math.atan2(dy, dx));
    const seg = {
      id: this.segments.length,
      a: aId,
      b: bId,
      x0: na.x,
      y0: na.y,
      x1: nb.x,
      y1: nb.y,
      mx,
      my,
      len,
      ang,
      ux: dx / len,
      uy: dy / len,
      tier,
      cellKey: cellKey(gx, gy),
      age,
    };
    this.segments.push(seg);
    if (age < 3) this.hasFreshSegments = true;
    na.deg++;
    nb.deg++;
    if (tier < na.tier) na.tier = tier;
    if (tier < nb.tier) nb.tier = tier;
    this._indexSegment(seg);
    return seg;
  }

  _queryNodeIds(x, y, radiusKm) {
    const r = Math.ceil(radiusKm * INV_BUCKET_KM);
    const bx0 = Math.floor(x * INV_BUCKET_KM);
    const by0 = Math.floor(y * INV_BUCKET_KM);
    const out = [];
    for (let bx = bx0 - r; bx <= bx0 + r; bx++) {
      for (let by = by0 - r; by <= by0 + r; by++) {
        const arr = this.nodeBuckets.get(bucketKey(bx, by));
        if (arr) for (let i = 0; i < arr.length; i++) out.push(arr[i]);
      }
    }
    return out;
  }

  _nextSegMarkGen() {
    this._segMarkGen++;
    if (this._segMarkGen >= 0xffffffff) {
      this._segMark.fill(0);
      this._segMarkGen = 1;
    }
    if (this.segments.length >= this._segMark.length) {
      this._segMark = new Uint32Array(this.segments.length + 2048);
      this._segMarkGen = 1;
    }
    return this._segMarkGen;
  }

  _querySegIds(x0, y0, x1, y1, padKm = 0.06) {
    const xMin = Math.floor(((x0 < x1 ? x0 : x1) - padKm) * INV_BUCKET_KM);
    const xMax = Math.floor(((x0 > x1 ? x0 : x1) + padKm) * INV_BUCKET_KM);
    const yMin = Math.floor(((y0 < y1 ? y0 : y1) - padKm) * INV_BUCKET_KM);
    const yMax = Math.floor(((y0 > y1 ? y0 : y1) + padKm) * INV_BUCKET_KM);
    const mark = this._segMark;
    const gen = this._nextSegMarkGen();
    const out = [];
    for (let bx = xMin; bx <= xMax; bx++) {
      for (let by = yMin; by <= yMax; by++) {
        const arr = this.segBuckets.get(bucketKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const sid = arr[i];
          if (mark[sid] !== gen) { mark[sid] = gen; out.push(sid); }
        }
      }
    }
    return out;
  }

  _findNearestNode(x, y, maxDistKm, excludeId = -1) {
    const r = Math.ceil(maxDistKm * INV_BUCKET_KM);
    const bx0 = Math.floor(x * INV_BUCKET_KM);
    const by0 = Math.floor(y * INV_BUCKET_KM);
    let best = null;
    let bestD2 = maxDistKm * maxDistKm;
    for (let bx = bx0 - r; bx <= bx0 + r; bx++) {
      for (let by = by0 - r; by <= by0 + r; by++) {
        const arr = this.nodeBuckets.get(bucketKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const id = arr[i];
          if (id === excludeId) continue;
          const n = this.nodes[id];
          const dx = n.x - x, dy = n.y - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; best = n; }
        }
      }
    }
    return best;
  }

  _findCrossing(ax, ay, bx, by, fromNodeId) {
    const sids = this._querySegIds(ax, ay, bx, by, 0.02);
    let best = null;
    for (let i = 0; i < sids.length; i++) {
      const s = this.segments[sids[i]];
      if (s.a === fromNodeId || s.b === fromNodeId) continue;
      const hit = segIntersect(ax, ay, bx, by, s.x0, s.y0, s.x1, s.y1);
      if (hit && (!best || hit.t < best.t)) best = { ...hit, seg: s };
    }
    return best;
  }

  // 既存街路に極端に近い・鋭角に重なる線分を弾く
  _isCrowded(ax, ay, bx, by, minClearKm, fromNodeId, toNodeId = -1) {
    const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
    const minC2 = minClearKm * minClearKm;
    const endC2 = (minClearKm * 0.72) ** 2;
    const sids = this._querySegIds(ax, ay, bx, by, minClearKm);
    const ang = normAngle(Math.atan2(by - ay, bx - ax));

    for (let i = 0; i < sids.length; i++) {
      const s = this.segments[sids[i]];
      const sharesFrom = s.a === fromNodeId || s.b === fromNodeId;
      const sharesTo = toNodeId >= 0 && (s.a === toNodeId || s.b === toNodeId);

      // 同じノードから鋭角（< 42°）に出る二重線を禁止
      if (sharesFrom) {
        const sAng = s.a === fromNodeId ? s.ang : normAngle(s.ang + Math.PI);
        let diff = Math.abs(ang - sAng);
        if (diff > Math.PI) diff = TWO_PI - diff;
        if (diff < 0.72) return true;
        continue;
      }
      if (sharesTo) {
        const revAng = normAngle(ang + Math.PI);
        const sAng = s.a === toNodeId ? s.ang : normAngle(s.ang + Math.PI);
        let diff = Math.abs(revAng - sAng);
        if (diff > Math.PI) diff = TWO_PI - diff;
        if (diff < 0.65) return true;
        continue;
      }

      // 中点が既存街路に近すぎる場合は却下
      if (pointSegDistSqVal(mx, my, s.x0, s.y0, s.x1, s.y1) < minC2) return true;

      // 終点がスナップ先でない既存街路に近すぎる場合は却下
      if (toNodeId < 0) {
        if (pointSegDistSqVal(bx, by, s.x0, s.y0, s.x1, s.y1) < endC2) return true;
      }
    }
    return false;
  }

  // ---------- 地形・ゾーニング判定 ----------
  _terrainInfo(x, y) {
    const [lon, lat] = toLL([x, y]);
    const t = sampleTerrainBasic(lon, lat);
    if (!t) return { ok: true, buildable: 1 };
    if (t.isWater || t.buildable < 0.16 || t.slope > 0.16) {
      return { ok: false, buildable: 0 };
    }
    return { ok: true, buildable: t.buildable };
  }

  _cellAt(mesh, x, y) {
    const [gx, gy] = xyToGrid(x, y);
    return mesh.get(gx, gy) || null;
  }

  _hasZonedNearby(mesh, x, y, cellRadius = 2) {
    const [gx0, gy0] = xyToGrid(x, y);
    let bestCell = null;
    let bestD2 = Infinity;
    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      for (let dy = -cellRadius; dy <= cellRadius; dy++) {
        const c = mesh.get(gx0 + dx, gy0 + dy);
        if (!c || !c.zone) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) { bestD2 = d2; bestCell = c; }
      }
    }
    return bestCell;
  }

  _pushFrontier(nodeId, ang, tier, stepsLeft, bridgeLeft = 0) {
    if (this.frontiers.length >= MAX_FRONTIERS) return;
    this.frontiers.push({ nodeId, ang: normAngle(ang), tier, stepsLeft, bridgeLeft });
  }

  // ---------- 幹線・拠点からの種まき ----------
  seedFromInfra(graph, mesh, { force = false } = {}) {
    if (!graph || !mesh || mesh.size === 0) return false;
    const sig = `${mesh.size}:${graph.edges.size}:${graph.nodes.size}`;
    if (!force && sig === this.lastSeedSig) return false;
    this.lastSeedSig = sig;
    let addedSeeds = false;

    // 1. 施設ノード（駅・新幹線駅・IC・港湾・空港）から放射状に補助幹線を発芽（調整区域のみの場合は発芽しない）
    for (const n of graph.nodes.values()) {
      const def = INFRA_NODES[n.kind];
      if (!def || !def.isFacility) continue;
      const [nx, ny] = toXY(n.ll);
      const nearZoned = this._hasZonedNearby(mesh, nx, ny, 3);
      if (!nearZoned || nearZoned.zone === 'A') continue;

      const anchorKey = `node:${n.id}`;
      if (this.seededAnchors.has(anchorKey)) continue;
      this.seededAnchors.add(anchorKey);
      addedSeeds = true;

      const root = this._findNearestNode(nx, ny, 0.06) || this._addNode(nx, ny, 2);
      // ゾーニング中心方向を主軸にして 4 方向へ発芽（港湾は海側を地形判定で自動回避）
      const [zx, zy] = toXY(nearZoned.ll);
      const baseAng = Math.atan2(zy - ny, zx - nx);
      for (let k = 0; k < 4; k++) {
        this._pushFrontier(root.id, baseAng + k * (Math.PI / 2), 2, 8, 3);
      }
    }

    // 2. プレイヤーが敷いた一般幹線道路（directAccess=true：市道・主要幹線・大通り）沿いから垂直に発芽（高速・バイパスはICからのみ接続）
    for (const edge of graph.edges.values()) {
      const eDef = INFRA_EDGES[edge.kind];
      if (!eDef?.directAccess || !edge.path || edge.path.length < 2) continue;
      const xyPath = edge.path.map((ll) => toXY(ll));
      let accDist = 0.09; // 始点から少し進んだ位置から開始
      const spacing = edge.kind === 'avenue' ? 0.24 : edge.kind === 'local_road' ? 0.19 : 0.21;
      const seedTier = edge.kind === 'local_road' ? 3 : 2;

      for (let i = 0; i < xyPath.length - 1; i++) {
        const [x0, y0] = xyPath[i];
        const [x1, y1] = xyPath[i + 1];
        const segLen = Math.hypot(x1 - x0, y1 - y0);
        if (segLen < 1e-4) continue;
        const ang = Math.atan2(y1 - y0, x1 - x0);
        let d = accDist;
        while (d <= segLen) {
          const t = d / segLen;
          const px = x0 + (x1 - x0) * t;
          const py = y0 + (y1 - y0) * t;
          const nearZoned = this._hasZonedNearby(mesh, px, py, 2);
          if (nearZoned) {
            const isAgri = nearZoned.zone === 'A';
            // 市街化調整・農林区域は広めの約400m間隔で左右に農道を伸ばす
            const anchorKey = isAgri
              ? `artA:${edge.id}:${Math.round(px * 2.5)},${Math.round(py * 2.5)}`
              : `art:${edge.id}:${Math.round(px * 25)},${Math.round(py * 25)}`;
            if (!this.seededAnchors.has(anchorKey)) {
              this.seededAnchors.add(anchorKey);
              if (isAgri) {
                if (hash01(Math.round(px * 10), Math.round(py * 10), 77) < 0.78) {
                  addedSeeds = true;
                  const root = this._findNearestNode(px, py, 0.055) || this._addNode(px, py, 3);
                  this._pushFrontier(root.id, ang + Math.PI / 2, 3, 5, 1);
                  this._pushFrontier(root.id, ang - Math.PI / 2, 3, 5, 1);
                }
              } else {
                addedSeeds = true;
                const root = this._findNearestNode(px, py, 0.055) || this._addNode(px, py, seedTier);
                this._pushFrontier(root.id, ang + Math.PI / 2, seedTier, 7, 2);
                this._pushFrontier(root.id, ang - Math.PI / 2, seedTier, 7, 2);
              }
            }
          }
          d += spacing;
        }
        accDist = d - segLen;
      }
    }
    return addedSeeds || true;
  }

  // 新たにゾーニングされた周辺で止まっていた街路ノードを再起動する
  _wakeBorderFrontiers(mesh) {
    if (this.frontiers.length > 140 || this.nodes.length === 0) return;
    const activeNodes = new Set(this.frontiers.map((f) => f.nodeId));
    let woken = 0;
    // ノード末尾（最近伸びた先端）から優先チェック
    for (let i = this.nodes.length - 1; i >= 0 && woken < 16; i--) {
      const n = this.nodes[i];
      if (n.deg >= 3 || activeNodes.has(n.id)) continue;
      const c = this._cellAt(mesh, n.x, n.y);
      const near = c && c.zone ? c : this._hasZonedNearby(mesh, n.x, n.y, 1);
      if (!near || !near.zone) continue;

      // このノードに接続している既存街路の向きを取得
      const sids = this._querySegIds(n.x, n.y, n.x, n.y, 0.02);
      let baseAng = null;
      for (const sid of sids) {
        const s = this.segments[sid];
        if (s.a === n.id) { baseAng = normAngle(s.ang + Math.PI); break; }
        if (s.b === n.id) { baseAng = s.ang; break; }
      }
      if (baseAng === null) continue;
      if (near.zone === 'A') {
        if (hash01(n.id, this.stepCount, 51) >= 0.45) continue;
        this._pushFrontier(n.id, baseAng, 3, 4, 0);
        const side = hash01(n.id, this.stepCount, 53) < 0.5 ? 1 : -1;
        this._pushFrontier(n.id, baseAng + side * (Math.PI / 2), 3, 4, 0);
      } else {
        const tier = n.tier === 2 && hash01(n.id, this.stepCount, 7) < 0.35 ? 2 : 3;
        this._pushFrontier(n.id, baseAng, tier, 7, 1);
        this._pushFrontier(n.id, baseAng + Math.PI / 2, 3, 6, 0);
        this._pushFrontier(n.id, baseAng - Math.PI / 2, 3, 6, 0);
      }
      activeNodes.add(n.id);
      woken++;
    }
  }

  // ゾーニング解除された場所の孤立した生活街路を軽く間引く
  pruneUnzoned(mesh) {
    if (!mesh || this.segments.length === 0) return;
    const keep = [];
    for (const s of this.segments) {
      const c = this._cellAt(mesh, s.mx, s.my);
      if ((c && c.zone) || (s.tier === 2 && this._hasZonedNearby(mesh, s.mx, s.my, 1))) {
        keep.push(s);
      }
    }
    if (keep.length === this.segments.length) return;
    // コンパクトに再構築
    const oldNodes = this.nodes;
    const oldFrontiers = this.frontiers;
    const idMap = new Map();
    this.nodes = [];
    this.segments = [];
    this.frontiers = [];
    this.nodeBuckets.clear();
    this.segBuckets.clear();
    this.cellSegs.clear();
    this._reachFull = true;
    this.seededAnchors.clear();
    this.lastSeedSig = '';

    const remap = (oldId) => {
      if (idMap.has(oldId)) return idMap.get(oldId);
      const on = oldNodes[oldId];
      const nn = this._addNode(on.x, on.y, on.tier);
      idMap.set(oldId, nn.id);
      return nn.id;
    };
    for (const s of keep) {
      this._addSegment(remap(s.a), remap(s.b), s.tier, s.age);
    }
    for (const f of oldFrontiers) {
      if (idMap.has(f.nodeId)) {
        this._pushFrontier(idMap.get(f.nodeId), f.ang, f.tier, f.stepsLeft, f.bridgeLeft);
      }
    }
  }

  // ---------- 1ヶ月分の自律街路成長 ----------
  step(world, { maxNewSegments = null } = {}) {
    const { mesh, graph } = world;
    this.stepCount++;

    // 既存街路のエージング（フェードイン中の新しい街路があるかも同時に追跡）
    let fresh = false;
    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i];
      if (s.age < 120) s.age++;
      if (s.age < 3) fresh = true;
    }
    this.hasFreshSegments = fresh;

    if (!mesh || mesh.size === 0) {
      if (this.segments.length > 0) this.clear();
      return 0;
    }

    const sigChanged = this.seedFromInfra(graph, mesh);
    if (sigChanged || (this.frontiers.length === 0 && this.stepCount % 6 === 0)) {
      this._wakeBorderFrontiers(mesh);
    }

    const budget = maxNewSegments ?? clamp(10 + Math.ceil(mesh.size * 0.24), 10, 44);
    if (this.segments.length >= MAX_SEGMENTS || this.frontiers.length === 0) {
      if (sigChanged) this.applyStreetReachToMesh(mesh, graph);
      return 0;
    }

    // 補助幹線と生活街路をバランスよく混在させつつ、高地価エリアから優先的に伸ばす（事前スコア算出）
    const sc = this.stepCount;
    for (let i = 0; i < this.frontiers.length; i++) {
      const f = this.frontiers[i];
      const n = this.nodes[f.nodeId];
      const c = n ? this._cellAt(mesh, n.x, n.y) : null;
      const jit = 0.85 + hash01(f.nodeId, sc, 41) * 0.35;
      f._score = (f.tier === 2 ? 1.1 : 1.0) * (1 + (c?.landValue || 15000) / 140000) * jit;
    }
    this.frontiers.sort((a, b) => b._score - a._score);

    let added = 0;
    let cursor = 0;
    const nextFrontiers = [];
    const maxChecks = Math.min(this.frontiers.length, budget * 4 + 24);

    while (cursor < this.frontiers.length && added < budget && cursor < maxChecks && this.segments.length < MAX_SEGMENTS) {
      const tip = this.frontiers[cursor++];
      const from = this.nodes[tip.nodeId];
      if (!from || tip.stepsLeft <= 0 || from.deg >= 4) continue;

      const curCell = this._cellAt(mesh, from.x, from.y);
      const refCell = (curCell && curCell.zone) ? curCell : this._hasZonedNearby(mesh, from.x, from.y, 2);
      if (!refCell || !refCell.zone) continue;

      const spec = zoneStreetSpec(refCell.zone);
      const r1 = hash01(from.id, this.stepCount, cursor * 3 + 1);
      const r2 = hash01(from.id, this.stepCount, cursor * 3 + 2);
      const r3 = hash01(from.id, this.stepCount, cursor * 3 + 3);
      const stepLen = (spec.stepMin + (spec.stepMax - spec.stepMin) * r1) * (tip.tier === 2 ? 1.12 : 1.0);
      const jitter = (r2 - 0.5) * 2 * spec.jitter;

      // 地形・海・急斜面を回避する操舵候補（直進優先、ダメなら等高線/海岸沿いへ操舵）
      const steerOffsets = [0, 0.34, -0.34, 0.7, -0.7, 1.05, -1.05];
      let chosen = null;

      for (const off of steerOffsets) {
        const candAng = normAngle(tip.ang + jitter + off);
        const tx = from.x + Math.cos(candAng) * stepLen;
        const ty = from.y + Math.sin(candAng) * stepLen;
        const mx = (from.x + tx) * 0.5;
        const my = (from.y + ty) * 0.5;

        const tMid = this._terrainInfo(mx, my);
        const tEnd = this._terrainInfo(tx, ty);
        if (!tMid.ok || !tEnd.ok) continue;

        const endCell = this._cellAt(mesh, tx, ty);
        const inZoned = !!(endCell && endCell.zone);
        if (!inZoned) {
          // 拠点・幹線からの接続ブリッジ残数があり、かつ近傍にゾーニング済みセルがある方向だけ許可
          if (tip.bridgeLeft <= 0) continue;
          const targetNear = this._hasZonedNearby(mesh, tx, ty, 2);
          if (!targetNear) continue;
          // ゾーニングセルから遠ざかる向きは却下
          const [zx, zy] = toXY(targetNear.ll);
          const dBefore = Math.hypot(zx - from.x, zy - from.y);
          const dAfter = Math.hypot(zx - tx, zy - ty);
          if (dAfter > dBefore + 0.03) continue;
        }

        chosen = { ang: candAng, tx, ty, inZoned, endCell };
        break;
      }

      if (!chosen) continue;

      let tx = chosen.tx;
      let ty = chosen.ty;
      let snapped = false;
      let toNode = null;

      // 1. 既存街路との交差チェック（交差したら手前の交差点でクリーンに接続して街区を閉じる）
      const cross = this._findCrossing(from.x, from.y, tx, ty, from.id);
      if (cross) {
        tx = cross.x;
        ty = cross.y;
        toNode = this._findNearestNode(tx, ty, 0.03, from.id) || this._addNode(tx, ty, Math.min(tip.tier, cross.seg.tier));
        snapped = true;
      } else {
        // 2. 既存交差点ノードへのスナップ（街区閉合）
        const nearNode = this._findNearestNode(tx, ty, 0.052, from.id);
        if (nearNode) {
          toNode = nearNode;
          tx = nearNode.x;
          ty = nearNode.y;
          snapped = true;
        }
      }

      // 3. 密集・鋭角重複チェック（市街化調整・農林区域は住宅街より広い農道間隔を維持）
      const isAgriEnd = chosen.endCell?.zone === 'A';
      const baseClear = isAgriEnd ? Math.max(spec.minClear, 0.17) : spec.minClear;
      const clearMin = tip.tier === 2 && !isAgriEnd ? baseClear * 0.92 : baseClear;
      if (this._isCrowded(from.x, from.y, tx, ty, clearMin, from.id, toNode ? toNode.id : -1)) {
        continue;
      }

      const segTier = isAgriEnd ? 3 : tip.tier;
      if (!toNode) toNode = this._addNode(tx, ty, segTier);
      const seg = this._addSegment(from.id, toNode.id, segTier, 0);
      if (!seg) continue;
      added++;

      // スナップで既存街路に閉合した場合はここで終了（綺麗なT字・十字路）
      if (snapped) continue;

      const nextBridge = chosen.inZoned ? 0 : Math.max(0, tip.bridgeLeft - 1);
      const nextSteps = isAgriEnd ? Math.min(tip.stepsLeft - 1, 1) : (tip.stepsLeft - 1);
      const endSpec = chosen.endCell?.zone ? zoneStreetSpec(chosen.endCell.zone) : spec;

      // 直進継続（補助幹線も一定距離進んだら自然に生活街路へ移行）
      if (nextSteps > 0) {
        const contTier = (segTier === 2 && nextSteps <= 3) ? 3 : segTier;
        nextFrontiers.push({
          nodeId: toNode.id,
          ang: chosen.ang,
          tier: contTier,
          stepsLeft: nextSteps,
          bridgeLeft: nextBridge,
        });
      }

      // 左右への直交分岐（市街化調整区域ではほとんど分岐させず田園景観を保つ）
      if (chosen.inZoned && !isAgriEnd) {
        const bProb = segTier === 2 ? Math.min(0.92, endSpec.branchProb + 0.14) : endSpec.branchProb;
        const rLeft = hash01(toNode.id, this.stepCount, 19);
        const rRight = hash01(toNode.id, this.stepCount, 31);
        const turnNoise = endSpec.organic ? (r3 - 0.5) * 0.24 : 0;

        if (rLeft < bProb) {
          const bTier = (segTier === 2 && rLeft < 0.14 && nextSteps > 4) ? 2 : 3;
          nextFrontiers.push({
            nodeId: toNode.id,
            ang: normAngle(chosen.ang + Math.PI / 2 + turnNoise),
            tier: bTier,
            stepsLeft: Math.min(endSpec.steps, Math.max(4, nextSteps)),
            bridgeLeft: 0,
          });
        }
        if (rRight < bProb) {
          const bTier = (segTier === 2 && rRight < 0.14 && nextSteps > 4) ? 2 : 3;
          nextFrontiers.push({
            nodeId: toNode.id,
            ang: normAngle(chosen.ang - Math.PI / 2 - turnNoise),
            tier: bTier,
            stepsLeft: Math.min(endSpec.steps, Math.max(4, nextSteps)),
            bridgeLeft: 0,
          });
        }
      }
    }

    // 未処理フロンティアを次ターンへ持ち越し（上限キャップ）
    const remaining = this.frontiers.slice(cursor);
    this.frontiers = nextFrontiers.concat(remaining).slice(0, MAX_FRONTIERS);

    if (added > 0 || sigChanged) {
      this.applyStreetReachToMesh(mesh, graph);
    }
    return added;
  }

  // ---------- 街路到達度（streetReach: 0..1）を 250m セルへ反映 ----------
  applyStreetReachToMesh(mesh, graph = null) {
    if (!mesh) return;
    // 幹線道路・施設ノードの直近セルも街路到達扱いとする（グラフトポロジー不変の間はキャッシュ）
    let infraCells = null;
    if (graph) {
      const gVer = graph._version ?? -1;
      if (this._infraCellsCache && this._infraCellsVer === gVer && this._infraCellsGraph === graph) {
        infraCells = this._infraCellsCache;
      } else {
        infraCells = new Set();
        const invCell = 1 / CELL_KM;
        for (const n of graph.nodes.values()) {
          const def = INFRA_NODES[n.kind];
          if (!def || !def.isFacility) continue;
          const gx = Math.floor(n.xy[0] * invCell);
          const gy = Math.floor(n.xy[1] * invCell);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) infraCells.add(bucketKey(gx + dx, gy + dy));
          }
        }
        for (const e of graph.edges.values()) {
          if (!INFRA_EDGES[e.kind]?.directAccess || !e.xy) continue;
          for (let i = 0; i < e.xy.length; i++) {
            const p = e.xy[i];
            infraCells.add(bucketKey(Math.floor(p[0] * invCell), Math.floor(p[1] * invCell)));
          }
        }
        this._infraCellsCache = infraCells;
        this._infraCellsVer = gVer;
        this._infraCellsGraph = graph;
      }
    }

    const cellSegs = this.cellSegs;
    // 差分更新：前回から街路が増えただけ（幹線・施設・塗りの変化なし）なら、新しく街路が入ったセルの周囲 2 セルだけ計算し直す
    const zoneVer = mesh._zoneVer || 0;
    const canDiff = !this._reachFull && this._reachMesh === mesh && this._reachZoneVer === zoneVer
      && this._reachInfra === infraCells && this._newKeys && this._newKeys.size < 4000;
    const newKeys = this._newKeys;
    this._newKeys = new Set();
    this._reachFull = false;
    this._reachMesh = mesh;
    this._reachZoneVer = zoneVer;
    this._reachInfra = infraCells;
    if (canDiff) {
      const seen = new Set();
      for (const k of newKeys) {
        const bx = Math.floor(k / 2097152) - 1048576, by = (k % 2097152) - 1048576;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
          const cell = mesh.get(bx + dx, by + dy);
          if (!cell || seen.has(cell)) continue;
          seen.add(cell);
          this._reachCell(cell, cellSegs, infraCells);
        }
      }
      return;
    }
    for (const cell of mesh.cells.values()) this._reachCell(cell, cellSegs, infraCells);
  }

  _reachCell(cell, cellSegs, infraCells) {
    {
      if (!cell.zone) { cell.streetReach = 0; return; }
      const cx = cell.gx, cy = cell.gy;
      const ck = bucketKey(cx, cy);
      if (cellSegs.has(ck) || (infraCells && infraCells.has(ck))) {
        cell.streetReach = 1.0;
        return;
      }
      // まず3×3近傍をチェック（見つかれば即 0.62 確定）
      let near1 = false;
      for (let dx = -1; dx <= 1 && !near1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue;
          const k = bucketKey(cx + dx, cy + dy);
          if (cellSegs.has(k) || (infraCells && infraCells.has(k))) { near1 = true; break; }
        }
      }
      if (near1) { cell.streetReach = 0.62; return; }

      // 外周リング（チェビシェフ距離 2）のみチェック
      let near2 = false;
      for (let dx = -2; dx <= 2 && !near2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1) continue;
          const k = bucketKey(cx + dx, cy + dy);
          if (cellSegs.has(k) || (infraCells && infraCells.has(k))) { near2 = true; break; }
        }
      }
      cell.streetReach = near2 ? 0.32 : 0.0;
    }
  }

  // ---------- GeoJSON 出力（街路網） ----------
  toGeoJSON(bbox = null, { minTier = 3, maxFeatures = Infinity } = {}) {
    let xMin = -Infinity, yMin = -Infinity, xMax = Infinity, yMax = Infinity;
    if (bbox) {
      [xMin, yMin] = toXY([bbox.west, bbox.south]);
      [xMax, yMax] = toXY([bbox.east, bbox.north]);
    }
    const invLon = 1 / kmPerDegLon();
    const invLat = 1 / KM_PER_DEG_LAT;
    const features = [];
    const segs = this.segments;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.tier > minTier) continue;
      if (s.mx < xMin - 0.25 || s.mx > xMax + 0.25 || s.my < yMin - 0.25 || s.my > yMax + 0.25) continue;
      features.push({
        type: 'Feature',
        properties: { tier: s.tier, age: s.age },
        geometry: {
          type: 'LineString',
          coordinates: [
            [s.x0 * invLon, s.y0 * invLat],
            [s.x1 * invLon, s.y1 * invLat],
          ],
        },
      });
      if (features.length >= maxFeatures) break;
    }
    return { type: 'FeatureCollection', features };
  }

  // ---------- 沿道2.5D建築群の生成（伸びた街路の両側に建物を整列配置） ----------
  toRoadsideBuildingsGeoJSON(mesh, bbox = null, { buildings = null, graph = null, maxFeatures = Infinity, centerXY = null } = {}) {
    const features = [];
    const coveredCells = new Set();
    if (!mesh || this.segments.length === 0) {
      return { fc: { type: 'FeatureCollection', features }, coveredCells };
    }

    let xMin = -Infinity, yMin = -Infinity, xMax = Infinity, yMax = Infinity;
    if (bbox) {
      [xMin, yMin] = toXY([bbox.west, bbox.south]);
      [xMax, yMax] = toXY([bbox.east, bbox.north]);
    }

    const invLon = 1 / kmPerDegLon();
    const invLat = 1 / KM_PER_DEG_LAT;
    const invCellKm = 1 / CELL_KM;
    const invCellArea = 1 / (CELL_KM * CELL_KM);
    const hasSpecial = !!(buildings && buildings.size > 0);
    const hasHubs = !!(graph?.nodes && graph.nodes.size > 0);
    const segs = this.segments;
    const segBuckets = this.segBuckets;

    // 画面内の候補セグメントを抽出（maxFeatures が有限かつ中心座標があれば中心に近い街路から優先配置）
    const candSegs = [];
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si];
      if (seg.mx < xMin - 0.25 || seg.mx > xMax + 0.25 || seg.my < yMin - 0.25 || seg.my > yMax + 0.25) continue;
      candSegs.push(seg);
    }
    if (centerXY && Number.isFinite(maxFeatures) && candSegs.length > 260) {
      const cpx = centerXY[0], cpy = centerXY[1];
      candSegs.sort((a, b) => {
        const da = (a.mx - cpx) * (a.mx - cpx) + (a.my - cpy) * (a.my - cpy);
        const db = (b.mx - cpx) * (b.mx - cpx) + (b.my - cpy) * (b.my - cpy);
        return da - db;
      });
    }

    // 建物同士の重なり防止用軽量空間ハッシュ（セル 22m、整数キー＋フラット数値配列でGCゼロ）
    const INV_BLD_CELL = 1 / 0.022;
    const placed = new Map();
    const overlapsExisting = (cx, cy, r) => {
      const bx0 = Math.floor(cx * INV_BLD_CELL);
      const by0 = Math.floor(cy * INV_BLD_CELL);
      for (let bx = bx0 - 1; bx <= bx0 + 1; bx++) {
        for (let by = by0 - 1; by <= by0 + 1; by++) {
          const arr = placed.get(bucketKey(bx, by));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i += 3) {
            const dx = cx - arr[i];
            const dy = cy - arr[i + 1];
            const minD = r + arr[i + 2];
            if (dx * dx + dy * dy < minD * minD) return true;
          }
        }
      }
      return false;
    };
    const recordPlaced = (cx, cy, r) => {
      const k = bucketKey(Math.floor(cx * INV_BLD_CELL), Math.floor(cy * INV_BLD_CELL));
      let arr = placed.get(k);
      if (!arr) { arr = []; placed.set(k, arr); }
      arr.push(cx, cy, r);
    };

    // 建物中心が他の街路（交差点や隣接道路）に被っていないかチェック（直接バケット走査・アロケーションゼロ）
    const hitsOtherStreet = (cx, cy, clearance, ownSegId) => {
      const pad = clearance + 0.01;
      const x0b = Math.floor((cx - pad) * INV_BUCKET_KM);
      const x1b = Math.floor((cx + pad) * INV_BUCKET_KM);
      const y0b = Math.floor((cy - pad) * INV_BUCKET_KM);
      const y1b = Math.floor((cy + pad) * INV_BUCKET_KM);
      const c2 = clearance * clearance;
      for (let bx = x0b; bx <= x1b; bx++) {
        for (let by = y0b; by <= y1b; by++) {
          const arr = segBuckets.get(bucketKey(bx, by));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const sid = arr[i];
            if (sid === ownSegId) continue;
            const s = segs[sid];
            if (pointSegDistSqVal(cx, cy, s.x0, s.y0, s.x1, s.y1) < c2) return true;
          }
        }
      }
      return false;
    };

    // セルごとの派生プロパティを1回だけ算出して再利用
    const cellMetaCache = new Map();
    const getCellMeta = (cell) => {
      let m = cellMetaCache.get(cell);
      if (m) return m;
      const z = cell.zone;
      const lvVal = cell.landValue || 15000;
      const lvLog = Math.log10(lvVal > 10000 ? lvVal : 10000);
      const rawLvScale = 0.55 + (lvLog - 4.0) * 0.44;
      const lvScale = rawLvScale < 0.55 ? 0.55 : rawLvScale > 1.65 ? 1.65 : rawLvScale;
      const popDen = cell.pop * invCellArea;
      const rawDayRatio = cell.pop > 10 ? cell.dayPop / cell.pop : (cell.dayPop > 10 ? 3.0 : 1.0);
      const dayRatio = rawDayRatio < 0.2 ? 0.2 : rawDayRatio > 3.5 ? 3.5 : rawDayRatio;
      const acc = cell.access;
      const accessScore = acc.job > acc.market
        ? (acc.job > acc.freight ? acc.job : acc.freight)
        : (acc.market > acc.freight ? acc.market : acc.freight);
      m = {
        k: cell.key,
        z,
        dev: cell.dev || 0,
        lvLog,
        lvScale,
        popDen,
        dayRatio,
        accessScore,
        cong: cell.congestion || 0,
        buildable: cell.terrain ? cell.terrain.buildable : 1,
        happy: cell.pop > 0 && Number.isFinite(cell.happy) ? Math.round(cell.happy * 100) / 100 : -1,
        svc: cell.pop > 0 ? Math.round((cell.svcCov || 0) * 100) / 100 : -1,
        bst: cell.bst || 0,
        blv: cell.bst === 3 ? 0 : (cell.blv || 1),
        park: cell.parkRatio || 0,
        maxH: MESH_ZONES[z]?.maxHeightM || 60,
        palette: BLD_PAL[z] || BLD_PAL.R_LOW,
      };
      cellMetaCache.set(cell, m);
      return m;
    };

    for (let si = 0; si < candSegs.length; si++) {
      if (features.length >= maxFeatures) break;
      const seg = candSegs[si];

      const ux = seg.ux !== undefined ? seg.ux : Math.cos(seg.ang);
      const uy = seg.uy !== undefined ? seg.uy : Math.sin(seg.ang);
      const roadHalfW = seg.tier === 2 ? 0.0065 : 0.0045;

      // 沿道の代表的な用途を中点セルから取得
      const midCell = mesh.get(Math.floor(seg.mx * invCellKm), Math.floor(seg.my * invCellKm));
      if (midCell && midCell.zone && midCell.dev >= 0.04) coveredCells.add(midCell.key);

      const zoneSample = midCell?.zone || 'R_LOW';
      if (zoneSample === 'A') continue;

      // 用途別の間口ピッチ・奥行き
      let pitch, depthMin, depthMax;
      if (zoneSample === 'O_HIGH' || zoneSample === 'C_HIGH' || zoneSample === 'R_HIGH') {
        pitch = 0.036; depthMin = 0.018; depthMax = 0.028;
      } else if (zoneSample === 'I_HEAVY') {
        pitch = 0.056; depthMin = 0.028; depthMax = 0.042;
      } else if (zoneSample === 'I_LIGHT') {
        pitch = 0.042; depthMin = 0.02; depthMax = 0.032;
      } else if (zoneSample === 'C_LOW') {
        pitch = 0.027; depthMin = 0.014; depthMax = 0.022;
      } else {
        pitch = 0.021; depthMin = 0.01; depthMax = 0.015;
      }

      const endMargin = 0.014;
      if (seg.len < endMargin * 2 + pitch * 0.5) continue;
      const count = Math.max(1, Math.floor((seg.len - endMargin * 2) / pitch));
      const actualPitch = (seg.len - endMargin * 2) / count;
      const segId = seg.id;

      for (let k = 0; k < count; k++) {
        if (features.length >= maxFeatures) break;
        const along = endMargin + (k + 0.5) * actualPitch;
        const ax = seg.x0 + ux * along;
        const ay = seg.y0 + uy * along;

        for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
          if (features.length >= maxFeatures) break;
          const sign = sideIdx === 0 ? 1 : -1;
          const nx = -uy * sign;
          const ny = ux * sign;
          const sBase = sideIdx * 17;

          const rOrder = hash01(segId, k, sBase + 1);
          const rW = hash01(segId, k, sBase + 2);
          const rD = hash01(segId, k, sBase + 3);
          const rSetback = hash01(segId, k, sBase + 7);
          const rOpen = hash01(segId, k, sBase + 8);
          if (rOpen < 0.08) continue; // ポケット空き地・駐車場による自然な抜け感

          const depth = depthMin + (depthMax - depthMin) * rD;
          const width = actualPitch * (0.58 + rW * 0.34);
          const offset = roadHalfW + 0.0024 + rSetback * 0.0036 + depth * 0.5;

          const cx = ax + nx * offset;
          const cy = ay + ny * offset;

          const cell = mesh.get(Math.floor(cx * invCellKm), Math.floor(cy * invCellKm));
          if (!cell || !cell.zone || cell.zone === 'A') continue;
          const dev = cell.dev || 0;
          if (dev < 0.04) continue;
          coveredCells.add(cell.key);

          const threshold = rOrder * 0.84;
          if (dev < threshold) continue;

          const hw = width * 0.5;
          const hd = depth * 0.5;
          const rad = Math.sqrt(hw * hw + hd * hd) * 0.78;
          if (hasSpecial && buildings.isInsideFootprint(cx, cy, rad)) continue;
          if (hasHubs && isInsideHubFootprint(graph, cx, cy, rad)) continue;
          if (hitsOtherStreet(cx, cy, rad + 0.005, segId)) continue;
          if (overlapsExisting(cx, cy, rad)) continue;
          recordPlaced(cx, cy, rad);

          const rSpike = hash01(segId, k, sBase + 4);
          const rH = hash01(segId, k, sBase + 5);
          const rCol = hash01(segId, k, sBase + 6);
          const rType = hash01(segId, k, sBase + 9);
          const rAcc = hash01(segId, k, sBase + 10);

          const m = getCellMeta(cell);
          const z = m.z;
          const maxH = m.maxH;
          const lvScale = m.lvScale;
          const denomGrow = 1 - threshold * 0.5;
          const rawGrow = (dev - threshold * 0.5) / (denomGrow > 0.2 ? denomGrow : 0.2);
          const localGrow = rawGrow < 0.1 ? 0.1 : rawGrow > 1 ? 1 : rawGrow;

          const pushRotBox = (ox, oy, bhw, bhd, heightM, baseM, col) => {
            if (heightM <= baseM + 0.5 || features.length >= maxFeatures) return;
            // 空き家は色あせ、廃墟は煤けた茶色に
            if (m.bst === 3) col = ABANDONED_COLOR;
            else if (m.bst === 2) col = fadeColor(col);
            const pcx = cx + ux * ox + nx * oy;
            const pcy = cy + uy * ox + ny * oy;
            const wx = ux * bhw, wy = uy * bhw;
            const dx = -uy * bhd, dy = ux * bhd;
            const p0 = [(pcx - wx - dx) * invLon, (pcy - wy - dy) * invLat];
            const p1 = [(pcx + wx - dx) * invLon, (pcy + wy - dy) * invLat];
            const p2 = [(pcx + wx + dx) * invLon, (pcy + wy + dy) * invLat];
            const p3 = [(pcx - wx + dx) * invLon, (pcy - wy + dy) * invLat];
            features.push({
              type: 'Feature',
              properties: {
                k: m.k,
                z,
                dev,
                popDen: m.popDen,
                dayRatio: m.dayRatio,
                lvLog: m.lvLog,
                access: m.accessScore,
                cong: m.cong,
                buildable: m.buildable,
                happy: m.happy,
                svc: m.svc,
                blv: m.blv,
                bst: m.bst,
                park: m.park,
                h: Math.round(heightM * 10) / 10,
                base: Math.round(baseM * 10) / 10,
                color: col,
              },
              geometry: { type: 'Polygon', coordinates: [[p0, p1, p2, p3, p0]] },
            });
          };

          emitProceduralBuilding({
            zone: z,
            hw,
            hd,
            dev,
            localGrow,
            lvScale,
            maxH,
            rType,
            rH,
            rSpike,
            rCol,
            rAcc,
            emitBox: pushRotBox,
          });
        }
      }
    }

    return { fc: { type: 'FeatureCollection', features }, coveredCells };
  }

  // ---------- シリアライズ（v3 セーブ互換・オプショナル） ----------
  serialize() {
    return {
      sc: this.stepCount,
      n: this.nodes.map((n) => [round4(n.x), round4(n.y), n.tier]),
      e: this.segments.map((s) => [s.a, s.b, s.tier, s.age]),
      f: this.frontiers.map((f) => [f.nodeId, Math.round(f.ang * 1000) / 1000, f.tier, f.stepsLeft, f.bridgeLeft]),
    };
  }

  deserialize(data) {
    this.clear();
    if (!data || !Array.isArray(data.n) || !Array.isArray(data.e)) return;
    this.stepCount = Number(data.sc) || 0;
    for (const [x, y, tier = 3] of data.n) {
      this._addNode(Number(x) || 0, Number(y) || 0, Number(tier) || 3);
    }
    for (const [a, b, tier = 3, age = 1] of data.e) {
      this._addSegment(a, b, Number(tier) || 3, Number(age) || 0);
    }
    if (Array.isArray(data.f)) {
      for (const [nodeId, ang, tier = 3, stepsLeft = 6, bridgeLeft = 0] of data.f) {
        if (this.nodes[nodeId]) {
          this._pushFrontier(nodeId, Number(ang) || 0, Number(tier) || 3, Number(stepsLeft) || 0, Number(bridgeLeft) || 0);
        }
      }
    }
  }
}
