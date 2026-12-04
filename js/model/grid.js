// 250m スパースメッシュ（面層）：セル座標変換、地形サンプリング、ゾーン管理、1km TAZ 集約、GeoJSON 生成
import { toXY, toLL, kmPerDegLon } from '../geo.js';
import { sampleTerrain } from '../terrain.js';
import { CELL_KM, TAZ_STRIDE, MESH_ZONES } from '../config/constants.js';

const KM_PER_DEG_LAT = 110.574;
const BLD_PAL = {
  O_HIGH:  ['#f4f6fa', '#eceff5', '#e4e8f1', '#f8f9fc'],
  C_HIGH:  ['#f8f6f2', '#f1eee8', '#e8e4dc', '#faf8f5'],
  R_HIGH:  ['#f5f4f0', '#eceae4', '#e4e2db', '#f9f8f5'],
  C_LOW:   ['#f6f4ee', '#ede9e0', '#e6e2d8'],
  R_LOW:   ['#f4f2ec', '#ebe8e0', '#e3dfd6'],
  I_LIGHT: ['#e9ecf1', '#e0e4eb', '#eceae4'],
  I_HEAVY: ['#dce0e6', '#cfd5de', '#c5ccd6'],
  A:       ['#edeae0', '#e5e1d4'],
};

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
  toBuildingsGeoJSON(bbox = null, { detail = 'high', excludeKeys = null, buildings = null, maxFeatures = Infinity } = {}) {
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

      const pushBox = (bx0, by0, bx1, by1, heightM, baseM, color) => {
        if (heightM <= baseM + 0.5 || features.length >= maxFeatures) return;
        if (hasSpecial && buildings.isInsideFootprint((bx0 + bx1) * 0.5, (by0 + by1) * 0.5, 0.012)) return;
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

      // フル詳細 LOD（zoom >= 12.2）：日本式用途地域の高さ制限・混在建築群
      if (z === 'A') {
        if (dev >= 0.2) {
          const cx = x0 + (0.2 + rnd() * 0.55) * CELL_KM;
          const cy = y0 + (0.2 + rnd() * 0.55) * CELL_KM;
          pushBox(cx, cy, cx + 0.028, cy + 0.018, Math.min(maxH, 5 + rnd() * 2.5), 0, palette[Math.floor(rnd() * palLen)]);
        }
        continue;
      }

      if (z === 'I_LIGHT' || z === 'I_HEAVY') {
        const n = z === 'I_LIGHT' ? 3 : 2;
        const step = CELL_KM / n;
        for (let ix = 0; ix < n; ix++) {
          for (let iy = 0; iy < n; iy++) {
            const thresh = rnd() * 0.85;
            const rw = rnd(), rh = rnd(), rhScale = rnd();
            const col = palette[Math.floor(rnd() * palLen)];
            const rStack = rnd(), rStackH = rnd();
            if (dev < thresh) continue;
            const m = z === 'I_LIGHT' ? 0.012 : 0.014;
            const bx0 = x0 + ix * step + m;
            const by0 = y0 + iy * step + m;
            const bw = (step - m * 2) * (0.72 + rw * 0.25);
            const bh = (step - m * 2) * (0.68 + rh * 0.28);
            // 準工業は工場・倉庫と中層マンションが混在
            const isApt = z === 'I_LIGHT' && rStack > 0.55;
            const rawH = isApt
              ? (12 + 34 * dev * lvScale * (0.75 + rhScale * 0.4))
              : ((z === 'I_HEAVY' ? 12 : 9) + (z === 'I_HEAVY' ? 16 : 11) * dev * (0.75 + rhScale * 0.5));
            const h = Math.min(maxH, rawH);
            pushBox(bx0, by0, bx0 + bw, by0 + bh, h, 0, col);
            if (z === 'I_HEAVY' && dev > 0.45 && rStack > 0.65) {
              pushBox(bx0 + 0.008, by0 + 0.008, bx0 + 0.02, by0 + 0.02, h + 18 + rStackH * 24, h, '#cfd5de');
            }
          }
        }
        continue;
      }

      if (z === 'O_HIGH' || z === 'C_HIGH' || z === 'R_HIGH' || z === 'C_LOW') {
        // 商業・近隣商業・中高層住居・住居地域：用途別の高さ制限付き市街地
        const n = z === 'C_LOW' ? 4 : 3;
        const step = CELL_KM / n;
        for (let ix = 0; ix < n; ix++) {
          for (let iy = 0; iy < n; iy++) {
            const order = rnd() * 0.82;
            const rw = rnd(), rlen = rnd(), rox = rnd(), roy = rnd();
            const rSpike = rnd(), rSpikeVal = rnd();
            const col = palette[Math.floor(rnd() * palLen)];
            if (dev < order) continue;
            const localGrow = Math.min(1, (dev - order * 0.5) / Math.max(0.2, 1 - order * 0.5));
            const margin = z === 'C_LOW' ? 0.009 : 0.011;
            const maxW = step - margin * 2;
            const w = maxW * (0.66 + rw * 0.3);
            const len = maxW * (0.66 + rlen * 0.3);
            const ox = (maxW - w) * rox;
            const oy = (maxW - len) * roy;
            const bx0 = x0 + ix * step + margin + ox;
            const by0 = y0 + iy * step + margin + oy;

            let minH, spanH;
            if (z === 'O_HIGH') { minH = 26; spanH = 195; }
            else if (z === 'C_HIGH') { minH = 16; spanH = 68; }
            else if (z === 'R_HIGH') { minH = 12; spanH = 34; }
            else { minH = 9; spanH = 38; }

            const spike = rSpike > 0.78 ? 1.32 : (0.64 + rSpikeVal * 0.5);
            const totalH = Math.min(maxH, (minH + spanH * localGrow * lvScale) * spike);

            if (totalH > 85 && w > 0.032 && len > 0.032) {
              const podiumH = Math.min(28, totalH * 0.24);
              pushBox(bx0, by0, bx0 + w, by0 + len, podiumH, 0, col);
              const insetX = w * 0.16;
              const insetY = len * 0.16;
              pushBox(bx0 + insetX, by0 + insetY, bx0 + w - insetX, by0 + len - insetY, totalH, podiumH, '#f8f9fc');
            } else {
              pushBox(bx0, by0, bx0 + w, by0 + len, totalH, 0, col);
            }
          }
        }
        continue;
      }

      // 低層住居専用地域 (R_LOW)：高さ12m制限の戸建て住宅街（5×5）
      const n = 5;
      const step = CELL_KM / n;
      for (let ix = 0; ix < n; ix++) {
        for (let iy = 0; iy < n; iy++) {
          const order = rnd() * 0.88;
          const rw = rnd(), rlen = rnd(), rox = rnd(), roy = rnd(), rH = rnd();
          const col = palette[Math.floor(rnd() * palLen)];
          if (dev < order) continue;
          const margin = 0.007;
          const maxW = step - margin * 2;
          const w = maxW * (0.62 + rw * 0.34);
          const len = maxW * (0.58 + rlen * 0.36);
          const ox = (maxW - w) * rox;
          const oy = (maxW - len) * roy;
          const bx0 = x0 + ix * step + margin + ox;
          const by0 = y0 + iy * step + margin + oy;
          const h = Math.min(maxH, 5.5 + 5.5 * dev * (0.7 + rH * 0.5));
          pushBox(bx0, by0, bx0 + w, by0 + len, h, 0, col);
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
