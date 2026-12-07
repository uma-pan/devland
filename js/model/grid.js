// 250m スパースメッシュ（面層）：セル座標変換、地形サンプリング、ゾーン管理、1km TAZ 集約、GeoJSON 生成
import { toXY, toLL, kmPerDegLon } from '../geo.js';
import { sampleTerrain } from '../terrain.js';
import { CELL_KM, TAZ_STRIDE, MESH_ZONES } from '../config/constants.js';
import { BLD_PAL, emitProceduralBuilding } from './proceduralBuildings.js';
import { isInsideHubFootprint, hasHubNearBox } from './buildings.js';

const KM_PER_DEG_LAT = 110.574;

export function cellKey(gx, gy) {
  return `${gx},${gy}`;
}

export function parseCellKey(key) {
  const i = key.indexOf(',');
  return [Number(key.slice(0, i)), Number(key.slice(i + 1))];
}

export function xyToGrid(x, y) {
  return [Math.floor(x / CELL_KM), Math.floor(y / CELL_KM)];
}

export function llToGrid(lon, lat) {
  const [x, y] = toXY([lon, lat]);
  return xyToGrid(x, y);
}

// 沿道ブラシ（D6）：折れ線（経緯度）から widthKm 以内に中心があるセル
export function gridCoordsAlongPath(pathLL, widthKm) {
  const xy = pathLL.map(toXY);
  const seen = new Set();
  const out = [];
  const w2 = widthKm * widthKm;
  for (let i = 0; i < xy.length - 1; i++) {
    const [ax, ay] = xy[i], [bx, by] = xy[i + 1];
    const [g0x, g0y] = xyToGrid(Math.min(ax, bx) - widthKm, Math.min(ay, by) - widthKm);
    const [g1x, g1y] = xyToGrid(Math.max(ax, bx) + widthKm, Math.max(ay, by) + widthKm);
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy || 1e-12;
    for (let gx = g0x; gx <= g1x; gx++) {
      for (let gy = g0y; gy <= g1y; gy++) {
        const key = `${gx},${gy}`;
        if (seen.has(key)) continue;
        const [cx, cy] = gridCenterXY(gx, gy);
        const u = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / L2));
        const ex = ax + dx * u - cx, ey = ay + dy * u - cy;
        if (ex * ex + ey * ey <= w2) { seen.add(key); out.push([gx, gy]); }
      }
    }
  }
  return out;
}

export function gridCenterXY(gx, gy) {
  return [(gx + 0.5) * CELL_KM, (gy + 0.5) * CELL_KM];
}

export function gridCenterLL(gx, gy) {
  return toLL(gridCenterXY(gx, gy));
}

export function gridBoundsPoly(gx, gy, span = 1) {
  const x0 = gx * CELL_KM;
  const y0 = gy * CELL_KM;
  const x1 = (gx + span) * CELL_KM;
  const y1 = (gy + span) * CELL_KM;
  const sw = toLL([x0, y0]);
  const se = toLL([x1, y0]);
  const ne = toLL([x1, y1]);
  const nw = toLL([x0, y1]);
  return [sw, se, ne, nw, sw];
}

export function tazCoords(gx, gy, stride = TAZ_STRIDE) {
  return [Math.floor(gx / stride), Math.floor(gy / stride)];
}

export function tazKey(gx, gy, stride = TAZ_STRIDE) {
  const [tx, ty] = tazCoords(gx, gy, stride);
  return `${tx},${ty}`;
}

export const ABANDONED_COLOR = '#6b5d52';
const fadeCache = new Map();
export function fadeColor(hex) {
  let c = fadeCache.get(hex);
  if (c) return c;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#a8a29e';
  const n = parseInt(m[1], 16);
  const mix = (v) => Math.round(v * 0.45 + 168 * 0.55);
  c = `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
  fadeCache.set(hex, c);
  return c;
}

export function createCell(gx, gy, terrain = null) {
  const xy = gridCenterXY(gx, gy);
  const ll = toLL(xy);
  return {
    key: cellKey(gx, gy),
    gx,
    gy,
    xy,
    ll,
    terrain, // null（未読込） | { elev, slope, isWater, waterfront, buildable }
    zone: null,
    dev: 0,
    pop: 0,
    jobs: { commercial: 0, office: 0, industry: 0, agriculture: 0 },
    localRoadDensity: 0,
    streetReach: 0,
    // 計算派生値（定期更新・保存不要）
    landValue: 0,
    access: { job: 0, market: 0, freight: 0, nearestRailNode: null, nearestRoadNode: null },
    dayPop: 0,
    congestion: 0,
    gdp: 0,
  };
}

export function totalJobs(cell) {
  const j = cell.jobs;
  return j.commercial + j.office + j.industry + j.agriculture;
}

const intKey = (gx, gy) => (gx + 1048576) * 2097152 + (gy + 1048576);

export class MeshGrid {
  constructor() {
    /** @type {Map<string, ReturnType<typeof createCell>>} */
    this.cells = new Map();
    /** @type {Map<number, ReturnType<typeof createCell>>} */
    this._byInt = new Map();
  }

  get size() {
    return this.cells.size;
  }

  clear() {
    this.cells.clear();
    this._byInt.clear();
  }

  get(gx, gy) {
    return this._byInt.get(intKey(gx, gy)) || null;
  }

  getByKey(key) {
    return this.cells.get(key) || null;
  }

  has(gx, gy) {
    return this._byInt.has(intKey(gx, gy));
  }

  // セルを取得または生成。sample=true なら読み込み済み標高タイルから地形属性をキャッシュする
  getOrCreate(gx, gy, { sample = true } = {}) {
    const ik = intKey(gx, gy);
    let cell = this._byInt.get(ik);
    if (!cell) {
      const ll = gridCenterLL(gx, gy);
      const terrain = sample ? sampleTerrain(ll[0], ll[1]) : null;
      cell = createCell(gx, gy, terrain);
      this.cells.set(cell.key, cell);
      this._byInt.set(ik, cell);
    } else if (sample && !cell.terrain) {
      cell.terrain = sampleTerrain(cell.ll[0], cell.ll[1]);
    }
    return cell;
  }

  // 整地（D7）のあとに地形属性を取り直す
  resample(cell) {
    cell.terrain = sampleTerrain(cell.ll[0], cell.ll[1]);
    return cell.terrain;
  }

  // 未確定の地形属性を遅延サンプリングで埋める
  refreshTerrain(cell) {
    if (!cell.terrain) {
      cell.terrain = sampleTerrain(cell.ll[0], cell.ll[1]);
    }
    return cell.terrain;
  }

  refreshAllTerrain() {
    let updated = 0;
    for (const cell of this.cells.values()) {
      if (!cell.terrain) {
        const t = sampleTerrain(cell.ll[0], cell.ll[1]);
        if (t) {
          cell.terrain = t;
          updated++;
        }
      }
    }
    return updated;
  }

  // ゾーニング設定・解除。水域や開発不可（buildable <= 0）のセルは塗らない
  setZone(gx, gy, zone) {
    this._zoneVer = (this._zoneVer || 0) + 1; // 街路到達度の差分更新が「塗り替えあり」を知るため
    const ik = intKey(gx, gy);
    if (zone === null) {
      const cell = this._byInt.get(ik);
      if (!cell) return false;
      cell.zone = null;
      cell.dev = 0;
      cell.pop = 0;
      cell.jobs.commercial = 0;
      cell.jobs.office = 0;
      cell.jobs.industry = 0;
      cell.jobs.agriculture = 0;
      cell.localRoadDensity = 0;
      this.cells.delete(cell.key);
      this._byInt.delete(ik);
      return true;
    }
    if (!MESH_ZONES[zone]) return false;

    const existing = this._byInt.get(ik);
    const ll = existing ? existing.ll : gridCenterLL(gx, gy);
    const terrain = existing?.terrain || sampleTerrain(ll[0], ll[1]);
    if (terrain && (terrain.isWater || terrain.buildable <= 0)) {
      return false;
    }

    const cell = existing || createCell(gx, gy, terrain);
    if (!existing) {
      this.cells.set(cell.key, cell);
      this._byInt.set(ik, cell);
    } else if (!cell.terrain && terrain) cell.terrain = terrain;

    if (cell.zone !== zone) {
      cell.zone = zone;
      cell.dev = 0;
      cell.pop = 0;
      cell.jobs.commercial = 0;
      cell.jobs.office = 0;
      cell.jobs.industry = 0;
      cell.jobs.agriculture = 0;
      cell.localRoadDensity = 0;
    }
    return true;
  }

  // 中心 [lon, lat] から radiusKm 以内のセル座標 [gx, gy] を列挙
  gridCoordsInRadius(ll, radiusKm) {
    const [cx, cy] = toXY(ll);
    const [gx0, gy0] = xyToGrid(cx - radiusKm, cy - radiusKm);
    const [gx1, gy1] = xyToGrid(cx + radiusKm, cy + radiusKm);
    const r2 = radiusKm * radiusKm;
    const out = [];
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const [x, y] = gridCenterXY(gx, gy);
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) out.push([gx, gy]);
      }
    }
    return out;
  }

  // 中心 [lon, lat] から radiusKm 以内のアクティブセルを取得（create=true で未作成セルも生成）
  cellsInRadius(ll, radiusKm, { create = false, sample = true } = {}) {
    const coords = this.gridCoordsInRadius(ll, radiusKm);
    const out = [];
    for (const [gx, gy] of coords) {
      const cell = create ? this.getOrCreate(gx, gy, { sample }) : this.get(gx, gy);
      if (cell) out.push(cell);
    }
    return out;
  }

  // 指定 bbox 内のアクティブセルを返す
  cellsInBounds(bbox) {
    const [x0, y0] = toXY([bbox.west, bbox.south]);
    const [x1, y1] = toXY([bbox.east, bbox.north]);
    const [gx0, gy0] = xyToGrid(x0, y0);
    const [gx1, gy1] = xyToGrid(x1, y1);
    const out = [];
    for (const cell of this.cells.values()) {
      if (cell.gx >= gx0 && cell.gx <= gx1 && cell.gy >= gy0 && cell.gy <= gy1) out.push(cell);
    }
    return out;
  }

  // 4×4 セル（1km）等の集計ゾーン(TAZ)単位へ O(N) で線形集約する
  aggregateToMacro(stride = TAZ_STRIDE) {
    const macro = new Map();
    for (const cell of this.cells.values()) {
      if (!cell.zone && cell.dev <= 0) continue;
      const [tx, ty] = tazCoords(cell.gx, cell.gy, stride);
      const key = `${tx},${ty}`;
      let m = macro.get(key);
      if (!m) {
        const gx0 = tx * stride;
        const gy0 = ty * stride;
        const centerXY = [(gx0 + stride / 2) * CELL_KM, (gy0 + stride / 2) * CELL_KM];
        m = {
          key,
          tx,
          ty,
          gx0,
          gy0,
          stride,
          xy: centerXY,
          ll: toLL(centerXY),
          cellCount: 0,
          pop: 0,
          dayPop: 0,
          jobs: { commercial: 0, office: 0, industry: 0, agriculture: 0 },
          devSum: 0,
          landValueSum: 0,
          happyW: 0,
          happyPop: 0,
          svcW: 0,
          gdp: 0,
          zoneCounts: {},
        };
        macro.set(key, m);
      }
      m.cellCount++;
      m.pop += cell.pop;
      m.dayPop += cell.dayPop;
      m.jobs.commercial += cell.jobs.commercial;
      m.jobs.office += cell.jobs.office;
      m.jobs.industry += cell.jobs.industry;
      m.jobs.agriculture += cell.jobs.agriculture;
      m.devSum += cell.dev;
      m.landValueSum += cell.landValue;
      if (cell.pop > 0 && Number.isFinite(cell.happy)) {
        m.happyW += cell.happy * cell.pop;
        m.happyPop += cell.pop;
        m.svcW += (Number.isFinite(cell.svcCov) ? cell.svcCov : 0) * cell.pop;
      }
      m.gdp += cell.gdp;
      if (cell.zone) m.zoneCounts[cell.zone] = (m.zoneCounts[cell.zone] || 0) + 1;
    }
    for (const m of macro.values()) {
      m.avgDev = m.cellCount ? m.devSum / m.cellCount : 0;
      m.avgLandValue = m.cellCount ? m.landValueSum / m.cellCount : 0;
      m.avgHappy = m.happyPop > 0 ? m.happyW / m.happyPop : -1;
      m.avgSvc = m.happyPop > 0 ? m.svcW / m.happyPop : -1;
      let topZone = '';
      let topCount = 0;
      for (const [z, c] of Object.entries(m.zoneCounts)) {
        if (c > topCount) { topCount = c; topZone = z; }
      }
      m.dominantZone = topZone;
    }
    return macro;
  }

  // MapLibre 描画用 GeoJSON FeatureCollection を生成
  toGeoJSON({ macro = false, stride = TAZ_STRIDE, bbox = null } = {}) {
    const features = [];
    const invLon = 1 / kmPerDegLon();
    const invLat = 1 / KM_PER_DEG_LAT;
    const fastPoly = (gx, gy, span) => {
      const lon0 = gx * CELL_KM * invLon;
      const lat0 = gy * CELL_KM * invLat;
      const lon1 = (gx + span) * CELL_KM * invLon;
      const lat1 = (gy + span) * CELL_KM * invLat;
      const sw = [lon0, lat0];
      return [[sw, [lon1, lat0], [lon1, lat1], [lon0, lat1], sw]];
    };

    if (macro) {
      const agg = this.aggregateToMacro(stride);
      const areaKm2 = stride * CELL_KM * stride * CELL_KM;
      for (const m of agg.values()) {
        if (!m.dominantZone) continue;
        const popDen = m.pop / areaKm2; // 人/km²
        const dayRatio = m.pop > 20 ? m.dayPop / m.pop : (m.dayPop > 20 ? 3.0 : 1.0);
        features.push({
          type: 'Feature',
          properties: {
            k: m.key,
            z: m.dominantZone,
            dev: m.avgDev,
            pop: m.pop,
            popDen,
            dayPop: m.dayPop,
            dayRatio: dayRatio < 0.2 ? 0.2 : dayRatio > 3.5 ? 3.5 : dayRatio,
            jobs: m.jobs.commercial + m.jobs.office + m.jobs.industry + m.jobs.agriculture,
            lv: m.avgLandValue,
            lvLog: Math.log10(m.avgLandValue > 10000 ? m.avgLandValue : 10000),
            access: m.avgDev,
            happy: m.avgHappy,
            svc: m.avgSvc,
            cong: 0,
            buildable: 1,
            macro: true,
          },
          geometry: { type: 'Polygon', coordinates: fastPoly(m.gx0, m.gy0, stride) },
        });
      }
      return { type: 'FeatureCollection', features };
    }

    let gx0 = -Infinity, gy0 = -Infinity, gx1 = Infinity, gy1 = Infinity;
    if (bbox) {
      const [x0, y0] = toXY([bbox.west, bbox.south]);
      const [x1, y1] = toXY([bbox.east, bbox.north]);
      [gx0, gy0] = xyToGrid(x0, y0);
      [gx1, gy1] = xyToGrid(x1, y1);
    }

    const invCellArea = 1 / (CELL_KM * CELL_KM);
    for (const cell of this.cells.values()) {
      if (!cell.zone) continue;
      if (cell.gx < gx0 || cell.gx > gx1 || cell.gy < gy0 || cell.gy > gy1) continue;
      const popDen = cell.pop * invCellArea;
      const rawDayRatio = cell.pop > 10 ? cell.dayPop / cell.pop : (cell.dayPop > 10 ? 3.0 : 1.0);
      const acc = cell.access;
      const accessScore = acc.job > acc.market
        ? (acc.job > acc.freight ? acc.job : acc.freight)
        : (acc.market > acc.freight ? acc.market : acc.freight);
      features.push({
        type: 'Feature',
        properties: {
          k: cell.key,
          z: cell.zone,
          dev: cell.dev,
          pop: cell.pop,
          popDen,
          dayPop: cell.dayPop,
          dayRatio: rawDayRatio < 0.2 ? 0.2 : rawDayRatio > 3.5 ? 3.5 : rawDayRatio,
          jobs: totalJobs(cell),
          lv: cell.landValue,
          lvLog: Math.log10(cell.landValue > 10000 ? cell.landValue : 10000),
          access: accessScore,
          cong: cell.congestion || 0,
          happy: cell.pop > 0 && Number.isFinite(cell.happy) ? cell.happy : -1,
          svc: cell.pop > 0 ? Math.round((cell.svcCov || 0) * 100) / 100 : -1,
          blv: cell.zone && cell.zone !== 'A' && cell.dev > 0.04 ? (cell.bst === 3 ? 0 : cell.blv || 1) : -1,
          bst: cell.bst || 0,
          park: cell.parkRatio || 0,
          localRoad: cell.localRoadDensity || 0,
          buildable: cell.terrain ? cell.terrain.buildable : 1,
          macro: false,
        },
        geometry: { type: 'Polygon', coordinates: fastPoly(cell.gx, cell.gy, 1) },
      });
    }
    return { type: 'FeatureCollection', features };
  }

  // 開発度・用途に応じた自動成長の生活道路（細街路・街区グリッド）をプロシージャルに生成する
  // ビューポート bbox を渡すことで画面内セルのみを高速に生成する
  toLocalStreetsGeoJSON(bbox = null) {
    const features = [];
    let gx0 = -Infinity, gy0 = -Infinity, gx1 = Infinity, gy1 = Infinity;
    if (bbox) {
      const [x0, y0] = toXY([bbox.west, bbox.south]);
      const [x1, y1] = toXY([bbox.east, bbox.north]);
      [gx0, gy0] = xyToGrid(x0, y0);
      [gx1, gy1] = xyToGrid(x1, y1);
    }

    const invLon = 1 / kmPerDegLon();
    const invLat = 1 / KM_PER_DEG_LAT;

    for (const cell of this.cells.values()) {
      const d = cell.localRoadDensity || 0;
      if (!cell.zone || d < 0.12) continue;
      if (cell.gx < gx0 || cell.gx > gx1 || cell.gy < gy0 || cell.gy > gy1) continue;

      const x0 = cell.gx * CELL_KM;
      const y0 = cell.gy * CELL_KM;
      // セル座標ベースの決定論的シード（0..1）
      const h1 = (((cell.gx * 73856093) ^ (cell.gy * 19349663)) >>> 0) % 1000 / 1000;
      const h2 = (((cell.gx * 83492791) ^ (cell.gy * 2971215073)) >>> 0) % 1000 / 1000;
      const z = cell.zone;
      const lines = [];

      const addH = (fracY, f0 = 0, f1 = 1) => {
        const lat = (y0 + CELL_KM * fracY) * invLat;
        lines.push([[(x0 + CELL_KM * f0) * invLon, lat], [(x0 + CELL_KM * f1) * invLon, lat]]);
      };
      const addV = (fracX, f0 = 0, f1 = 1) => {
        const lon = (x0 + CELL_KM * fracX) * invLon;
        lines.push([[lon, (y0 + CELL_KM * f0) * invLat], [lon, (y0 + CELL_KM * f1) * invLat]]);
      };

      if (z === 'A') {
        // 農地は外周の細い農道のみ
        addH(0.5);
      } else if (z === 'I_LIGHT' || z === 'I_HEAVY') {
        // 工業は大区画の直線アクセス路
        addH(0.5);
        if (d >= 0.45) addV(0.5);
      } else if (z === 'R_HIGH' || z === 'C_HIGH' || z === 'O_HIGH') {
        // 高密度市街地：成長に応じて 1x1 -> 2x2 -> 3x3 の緻密な都市街区グリッドへ発展
        if (d < 0.4) {
          addH(0.5);
          addV(0.5);
        } else if (d < 0.72) {
          addH(0.33); addH(0.67);
          addV(0.33); addV(0.67);
        } else {
          addH(0.25); addH(0.5); addH(0.75);
          addV(0.25); addV(0.5); addV(0.75);
        }
      } else {
        // 低密度住宅・近隣商業：幹線とT字路が混ざる住宅街区パターン
        const m1 = 0.44 + h1 * 0.12;
        const m2 = 0.44 + h2 * 0.12;
        addH(m1);
        addV(m2);
        if (d >= 0.42) {
          if (h1 > 0.5) addH(0.22, 0, m2);
          else addH(0.78, m2, 1);
          if (h2 > 0.5) addV(0.22, m1, 1);
          else addV(0.78, 0, m1);
        }
        if (d >= 0.75) {
          addH(h1 > 0.5 ? 0.78 : 0.22);
          addV(h2 > 0.5 ? 0.78 : 0.22);
        }
      }

      if (lines.length) {
        features.push({
          type: 'Feature',
          properties: { d, z },
          geometry: { type: 'MultiLineString', coordinates: lines },
        });
      }
    }
    return { type: 'FeatureCollection', features };
  }

  // 開発度・用途・地価に応じて 2.5D 立体建物群（fill-extrusion 用）をプロシージャルに生成する
  // detail: 'high' (zoom >= 12.2, 個別ビル・戸建て・セットバックタワー) | 'mid' (zoom 10.2〜12.2, 軽量塊LOD)
  toBuildingsGeoJSON(bbox = null, { detail = 'high', excludeKeys = null, buildings = null, graph = null, maxFeatures = Infinity } = {}) {
    const features = [];
    let gx0 = -Infinity, gy0 = -Infinity, gx1 = Infinity, gy1 = Infinity;
    if (bbox) {
      const [x0, y0] = toXY([bbox.west, bbox.south]);
      const [x1, y1] = toXY([bbox.east, bbox.north]);
      [gx0, gy0] = xyToGrid(x0, y0);
      [gx1, gy1] = xyToGrid(x1, y1);
    }

    const invLon = 1 / kmPerDegLon();
    const invLat = 1 / KM_PER_DEG_LAT;
    const invCellArea = 1 / (CELL_KM * CELL_KM);
    const hasSpecial = !!(buildings && buildings.size > 0);
    const hasHubs = !!(graph?.nodes && graph.nodes.size > 0);

    // セル座標ごとの決定論的 PRNG（再描画しても同じ建物が同じ場所で伸びる）
    const makeRand = (gx, gy) => {
      let s = (((gx * 374761393) ^ (gy * 668265263) ^ 0x5bf03635) >>> 0) || 1;
      return () => {
        s ^= s << 13; s >>>= 0;
        s ^= s >>> 17;
        s ^= s << 5; s >>>= 0;
        return s / 4294967296;
      };
    };

    for (const cell of this.cells.values()) {
      if (features.length >= maxFeatures) break;
      const dev = cell.dev || 0;
      if (!cell.zone || dev < 0.04) continue;
      if (excludeKeys && excludeKeys.has(cell.key)) continue;
      if (cell.gx < gx0 || cell.gx > gx1 || cell.gy < gy0 || cell.gy > gy1) continue;

      const x0 = cell.gx * CELL_KM;
      const y0 = cell.gy * CELL_KM;
      const z = cell.zone;
      const zDef = MESH_ZONES[z];
      const maxH = zDef?.maxHeightM || 60;
      const rnd = makeRand(cell.gx, cell.gy);

      // 地価に応じた高さスケーリング（駅近・CBDほど高層タワー化）
      const lvVal = cell.landValue || 15000;
      const lvLog = Math.log10(lvVal > 10000 ? lvVal : 10000);
      const rawLvScale = 0.55 + (lvLog - 4.0) * 0.44;
      const lvScale = rawLvScale < 0.55 ? 0.55 : rawLvScale > 1.65 ? 1.65 : rawLvScale;

      // GIS ヒートマップと連動させるための共通プロパティ値
      const popDen = cell.pop * invCellArea;
      const rawDayRatio = cell.pop > 10 ? cell.dayPop / cell.pop : (cell.dayPop > 10 ? 3.0 : 1.0);
      const dayRatio = rawDayRatio < 0.2 ? 0.2 : rawDayRatio > 3.5 ? 3.5 : rawDayRatio;
      const acc = cell.access;
      const accessScore = acc.job > acc.market
        ? (acc.job > acc.freight ? acc.job : acc.freight)
        : (acc.market > acc.freight ? acc.market : acc.freight);
      const cong = cell.congestion || 0;
      const buildable = cell.terrain ? cell.terrain.buildable : 1;
      const cellKeyStr = cell.key;
      const happyVal = cell.pop > 0 && Number.isFinite(cell.happy) ? Math.round(cell.happy * 100) / 100 : -1;
      const svcVal = cell.pop > 0 ? Math.round((cell.svcCov || 0) * 100) / 100 : -1;
      const checkSpecial = hasSpecial && buildings.hasFootprintNearBox(x0, y0, x0 + CELL_KM, y0 + CELL_KM, 0.015);
      const checkHubs = hasHubs && hasHubNearBox(graph, x0, y0, x0 + CELL_KM, y0 + CELL_KM, 0.015);

      const bst = cell.bst || 0;
      const blvVal = bst === 3 ? 0 : (cell.blv || 1);
      const pushBox = (bx0, by0, bx1, by1, heightM, baseM, color) => {
        if (heightM <= baseM + 0.5 || features.length >= maxFeatures) return;
        // 空き家は色あせ、廃墟は煤けた茶色に
        if (bst === 3) color = ABANDONED_COLOR;
        else if (bst === 2) color = fadeColor(color);
        if (checkSpecial || checkHubs) {
          const cx = (bx0 + bx1) * 0.5;
          const cy = (by0 + by1) * 0.5;
          if (checkSpecial && buildings.isInsideFootprint(cx, cy, 0.015)) return;
          if (checkHubs && isInsideHubFootprint(graph, cx, cy, 0.015)) return;
        }
        const lon0 = bx0 * invLon, lat0 = by0 * invLat;
        const lon1 = bx1 * invLon, lat1 = by1 * invLat;
        const sw = [lon0, lat0];
        features.push({
          type: 'Feature',
          properties: {
            k: cellKeyStr,
            z,
            dev,
            popDen,
            dayRatio,
            lvLog,
            access: accessScore,
            cong,
            buildable,
            happy: happyVal,
            svc: svcVal,
            blv: blvVal,
            bst,
            park: cell.parkRatio || 0,
            h: Math.round(heightM * 10) / 10,
            base: Math.round(baseM * 10) / 10,
            color,
          },
          geometry: { type: 'Polygon', coordinates: [[sw, [lon1, lat0], [lon1, lat1], [lon0, lat1], sw]] },
        });
      };

      const palette = BLD_PAL[z] || BLD_PAL.R_LOW;
      const palLen = palette.length;

      // ミドル LOD（ズーム 10.2〜12.2）：1セル 1 棟の軽量な立体シルエット
      if (detail === 'mid') {
        if (z === 'A') continue;
        const pad = z === 'I_LIGHT' || z === 'I_HEAVY' ? 0.025 : 0.032;
        let hBase;
        if (z === 'O_HIGH') hBase = 32 + 175 * dev * lvScale;
        else if (z === 'C_HIGH') hBase = 20 + 62 * dev * lvScale;
        else if (z === 'R_HIGH') hBase = 14 + 32 * dev * lvScale;
        else if (z === 'C_LOW') hBase = 10 + 34 * dev * lvScale;
        else if (z === 'I_HEAVY') hBase = 12 + 18 * dev;
        else if (z === 'I_LIGHT') hBase = 11 + 24 * dev;
        else hBase = 6 + 5 * dev;
        const h = Math.min(maxH, hBase * (0.85 + rnd() * 0.25));
        pushBox(x0 + pad, y0 + pad, x0 + CELL_KM - pad, y0 + CELL_KM - pad, h, 0, palette[Math.floor(rnd() * palLen)]);
        continue;
      }

      // フル詳細 LOD（zoom >= 12.2）：日本式用途地域の高さ制限・多様な建築シルエット群
      if (z === 'A') {
        if (dev >= 0.2) {
          const cx = x0 + (0.24 + rnd() * 0.52) * CELL_KM;
          const cy = y0 + (0.24 + rnd() * 0.52) * CELL_KM;
          emitProceduralBuilding({
            zone: z, hw: 0.015, hd: 0.011, dev, localGrow: dev, lvScale, maxH,
            rType: rnd(), rH: rnd(), rSpike: rnd(), rCol: rnd(), rAcc: rnd(),
            emitBox: (ox, oy, bhw, bhd, heightM, baseM, col) =>
              pushBox(cx + ox - bhw, cy + oy - bhd, cx + ox + bhw, cy + oy + bhd, heightM, baseM, col),
          });
        }
        continue;
      }

      const n =
        z === 'R_LOW' ? 5 :
        z === 'C_LOW' ? 4 :
        z === 'I_HEAVY' ? 2 : 3;
      const step = CELL_KM / n;
      const margin =
        z === 'R_LOW' ? 0.007 :
        z === 'C_LOW' ? 0.009 :
        (z === 'I_LIGHT' || z === 'I_HEAVY') ? 0.013 : 0.011;
      const maxW = step - margin * 2;
      const orderSpan = z === 'R_LOW' ? 0.88 : (z === 'I_LIGHT' || z === 'I_HEAVY') ? 0.85 : 0.82;

      for (let ix = 0; ix < n; ix++) {
        for (let iy = 0; iy < n; iy++) {
          const order = rnd() * orderSpan;
          const rw = rnd(), rlen = rnd(), rox = rnd(), roy = rnd();
          const rType = rnd(), rH = rnd(), rSpike = rnd(), rCol = rnd(), rAcc = rnd();
          const rOpen = rnd();
          if (dev < order) continue;
          // わずかにポケット空き地・中庭を残して画一的な壁化を防ぐ
          if (rOpen < 0.07) continue;

          const localGrow = Math.min(1, (dev - order * 0.5) / Math.max(0.2, 1 - order * 0.5));
          const w = maxW * (0.56 + rw * 0.40);
          const len = maxW * (0.54 + rlen * 0.42);
          const ox = (maxW - w) * rox;
          const oy = (maxW - len) * roy;
          const cx = x0 + ix * step + margin + ox + w * 0.5;
          const cy = y0 + iy * step + margin + oy + len * 0.5;

          emitProceduralBuilding({
            zone: z,
            hw: w * 0.5,
            hd: len * 0.5,
            dev,
            localGrow,
            lvScale,
            maxH,
            rType,
            rH,
            rSpike,
            rCol,
            rAcc,
            emitBox: (bx, by, bhw, bhd, heightM, baseM, col) =>
              pushBox(cx + bx - bhw, cy + by - bhd, cx + bx + bhw, cy + by + bhd, heightM, baseM, col),
          });
        }
      }
    }

    return { type: 'FeatureCollection', features };
  }

  // 永続化用のコンパクト表現（派生値や地形キャッシュは保存しない）
  serialize() {
    const out = [];
    for (const cell of this.cells.values()) {
      if (!cell.zone && cell.dev <= 0) continue;
      const e = [cell.key, cell.zone, Math.round(cell.dev * 1000) / 1000];
      // 建物の段階・衰退（既定値なら省略して保存サイズを抑える）
      const ra = Math.round((cell.resAge || 0) * 10) / 10;
      if ((cell.blv || 1) > 1 || cell.distress > 0 || ra > 0) e.push(cell.blv || 1, Math.round((cell.distress || 0) * 100) / 100);
      // 住民の平均居住年数（市民の属性・D4）
      if (ra > 0) e.push(ra);
      out.push(e);
    }
    return out;
  }

  deserialize(entries = [], { sample = true } = {}) {
    this.clear();
    for (const [key, zone, dev = 0, blv = 1, distress = 0, resAge = 0] of entries) {
      if (!zone || !MESH_ZONES[zone]) continue;
      const [gx, gy] = parseCellKey(key);
      const cell = this.getOrCreate(gx, gy, { sample });
      cell.zone = zone;
      cell.dev = Math.max(0, Math.min(1, Number(dev) || 0));
      cell.blv = Math.max(1, Math.min(5, Math.round(Number(blv) || 1)));
      cell.distress = Math.max(0, Math.min(1.2, Number(distress) || 0));
      cell.bst = cell.distress >= 1 ? 3 : cell.distress >= 0.6 ? 2 : cell.distress >= 0.25 ? 1 : 0;
      cell.resAge = Math.max(0, Math.min(80, Number(resAge) || 0));
    }
  }
}
