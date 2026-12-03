// 250m スパースメッシュ（面層）：セル座標変換、地形サンプリング、ゾーン管理、1km TAZ 集約、GeoJSON 生成
import { toXY, toLL } from '../geo.js';
import { sampleTerrain } from '../terrain.js';
import { CELL_KM, TAZ_STRIDE, MESH_ZONES } from '../config/constants.js';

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

export class MeshGrid {
  constructor() {
    /** @type {Map<string, ReturnType<typeof createCell>>} */
    this.cells = new Map();
  }

  get size() {
    return this.cells.size;
  }

  clear() {
    this.cells.clear();
  }

  get(gx, gy) {
    return this.cells.get(cellKey(gx, gy)) || null;
  }

  getByKey(key) {
    return this.cells.get(key) || null;
  }

  has(gx, gy) {
    return this.cells.has(cellKey(gx, gy));
  }

  // セルを取得または生成。sample=true なら読み込み済み標高タイルから地形属性をキャッシュする
  getOrCreate(gx, gy, { sample = true } = {}) {
    const key = cellKey(gx, gy);
    let cell = this.cells.get(key);
    if (!cell) {
      const ll = gridCenterLL(gx, gy);
      const terrain = sample ? sampleTerrain(ll[0], ll[1]) : null;
      cell = createCell(gx, gy, terrain);
      this.cells.set(key, cell);
    } else if (sample && !cell.terrain) {
      cell.terrain = sampleTerrain(cell.ll[0], cell.ll[1]);
    }
    return cell;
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
    const key = cellKey(gx, gy);
    if (zone === null) {
      const cell = this.cells.get(key);
      if (!cell) return false;
      cell.zone = null;
      cell.dev = 0;
      cell.pop = 0;
      cell.jobs.commercial = 0;
      cell.jobs.office = 0;
      cell.jobs.industry = 0;
      cell.jobs.agriculture = 0;
      cell.localRoadDensity = 0;
      this.cells.delete(key);
      return true;
    }
    if (!MESH_ZONES[zone]) return false;

    const existing = this.cells.get(key);
    const ll = existing ? existing.ll : gridCenterLL(gx, gy);
    const terrain = existing?.terrain || sampleTerrain(ll[0], ll[1]);
    if (terrain && (terrain.isWater || terrain.buildable <= 0)) {
      return false;
    }

    const cell = existing || createCell(gx, gy, terrain);
    if (!existing) this.cells.set(key, cell);
    else if (!cell.terrain && terrain) cell.terrain = terrain;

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
      m.gdp += cell.gdp;
      if (cell.zone) m.zoneCounts[cell.zone] = (m.zoneCounts[cell.zone] || 0) + 1;
    }
    for (const m of macro.values()) {
      m.avgDev = m.cellCount ? m.devSum / m.cellCount : 0;
      m.avgLandValue = m.cellCount ? m.landValueSum / m.cellCount : 0;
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
  toGeoJSON({ macro = false, stride = TAZ_STRIDE } = {}) {
    const features = [];
    if (macro) {
      const agg = this.aggregateToMacro(stride);
      for (const m of agg.values()) {
        if (!m.dominantZone) continue;
        const popDen = m.pop / (stride * CELL_KM * stride * CELL_KM); // 人/km²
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
            dayRatio: Math.max(0.2, Math.min(3.5, dayRatio)),
            jobs: m.jobs.commercial + m.jobs.office + m.jobs.industry + m.jobs.agriculture,
            lv: m.avgLandValue,
            lvLog: Math.log10(Math.max(10000, m.avgLandValue)),
            access: m.avgDev,
            cong: 0,
            buildable: 1,
            macro: true,
          },
          geometry: { type: 'Polygon', coordinates: [gridBoundsPoly(m.gx0, m.gy0, stride)] },
        });
      }
      return { type: 'FeatureCollection', features };
    }

    const cellAreaKm2 = CELL_KM * CELL_KM;
    for (const cell of this.cells.values()) {
      if (!cell.zone) continue;
      const popDen = cell.pop / cellAreaKm2;
      const dayRatio = cell.pop > 10 ? cell.dayPop / cell.pop : (cell.dayPop > 10 ? 3.0 : 1.0);
      const accessScore = Math.max(cell.access.job, cell.access.market, cell.access.freight);
      features.push({
        type: 'Feature',
        properties: {
          k: cell.key,
          z: cell.zone,
          dev: cell.dev,
          pop: cell.pop,
          popDen,
          dayPop: cell.dayPop,
          dayRatio: Math.max(0.2, Math.min(3.5, dayRatio)),
          jobs: totalJobs(cell),
          lv: cell.landValue,
          lvLog: Math.log10(Math.max(10000, cell.landValue)),
          access: accessScore,
          cong: cell.congestion || 0,
          localRoad: cell.localRoadDensity || 0,
          buildable: cell.terrain ? cell.terrain.buildable : 1,
          macro: false,
        },
        geometry: { type: 'Polygon', coordinates: [gridBoundsPoly(cell.gx, cell.gy, 1)] },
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
        const y = y0 + CELL_KM * fracY;
        lines.push([toLL([x0 + CELL_KM * f0, y]), toLL([x0 + CELL_KM * f1, y])]);
      };
      const addV = (fracX, f0 = 0, f1 = 1) => {
        const x = x0 + CELL_KM * fracX;
        lines.push([toLL([x, y0 + CELL_KM * f0]), toLL([x, y0 + CELL_KM * f1])]);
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

  // 永続化用のコンパクト表現（派生値や地形キャッシュは保存しない）
  serialize() {
    const out = [];
    for (const cell of this.cells.values()) {
      if (!cell.zone && cell.dev <= 0) continue;
      out.push([cell.key, cell.zone, Math.round(cell.dev * 1000) / 1000]);
    }
    return out;
  }

  deserialize(entries = [], { sample = true } = {}) {
    this.clear();
    for (const [key, zone, dev = 0] of entries) {
      if (!zone || !MESH_ZONES[zone]) continue;
      const [gx, gy] = parseCellKey(key);
      const cell = this.getOrCreate(gx, gy, { sample });
      cell.zone = zone;
      cell.dev = Math.max(0, Math.min(1, Number(dev) || 0));
    }
  }
}
