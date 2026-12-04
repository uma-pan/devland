// プレイヤー建設の2.5D特別建物レジストリ（配置・撤去・影響評価・複合2.5Dモデル生成・永続化）
import { toXY, toLL, distKm } from '../geo.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// 中心 (cx, cy) から (dx, dy) オフセットした CCW 長方形ポリゴン（km → [lon, lat]）
function boxPoly(cx, cy, dx, dy, w, d) {
  const x0 = cx + dx - w * 0.5;
  const x1 = cx + dx + w * 0.5;
  const y0 = cy + dy - d * 0.5;
  const y1 = cy + dy + d * 0.5;
  const sw = toLL([x0, y0]);
  const se = toLL([x1, y0]);
  const ne = toLL([x1, y1]);
  const nw = toLL([x0, y1]);
  return [[sw, se, ne, nw, sw]];
}

// 中心 (cx, cy) の CCW 正多角形ポリゴン（ドーム球場・樹冠・円筒タワー等）
function ngonPoly(cx, cy, dx, dy, rx, ry, sides = 16) {
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push(toLL([cx + dx + Math.cos(a) * rx, cy + dy + Math.sin(a) * ry]));
  }
  ring.push(ring[0]);
  return [ring];
}

// 各特別建物の固有 2.5D 複合建築ジオメトリを生成
function buildModelParts(b) {
  const [cx, cy] = b.xy;
  const parts = [];
  const pushBox = (dx, dy, w, d, h, base, color) => {
    parts.push({
      type: 'Feature',
      properties: { id: b.id, kind: b.kind, h, base, color },
      geometry: { type: 'Polygon', coordinates: boxPoly(cx, cy, dx, dy, w, d) },
    });
  };
  const pushNgon = (dx, dy, rx, ry, h, base, color, sides = 16) => {
    parts.push({
      type: 'Feature',
      properties: { id: b.id, kind: b.kind, h, base, color },
      geometry: { type: 'Polygon', coordinates: ngonPoly(cx, cy, dx, dy, rx, ry, sides) },
    });
  };

  switch (b.kind) {
    case 'city_hall': {
      // 前庭プラザ＋重厚な低層議会基壇＋ツインタワー庁舎＋中央連絡ブリッジ
      pushBox(0, 0, 0.125, 0.11, 2.5, 0, '#dce2ea');
      pushBox(0, 0.008, 0.098, 0.072, 18, 2.5, '#e8edf5');
      pushBox(-0.025, 0.008, 0.032, 0.044, 92, 18, '#f4f7fc');
      pushBox(0.025, 0.008, 0.032, 0.044, 92, 18, '#f4f7fc');
      pushBox(0, 0.008, 0.022, 0.026, 68, 52, '#cfdcf0');
      pushBox(-0.025, 0.008, 0.02, 0.026, 102, 92, '#d8e3f2');
      pushBox(0.025, 0.008, 0.02, 0.026, 102, 92, '#d8e3f2');
      break;
    }

    case 'park': {
      // 広大な芝生公園＋水辺の池＋白い中央パビリオン＋立体樹冠ボリューム群
      pushBox(0, 0, 0.175, 0.165, 1.8, 0, '#84cc7a');
      pushNgon(-0.028, -0.018, 0.042, 0.03, 2.6, 1.8, '#7cc6eb', 14);
      pushBox(0.032, 0.022, 0.032, 0.024, 11, 1.8, '#f7f6f1');
      pushBox(0.032, 0.022, 0.036, 0.028, 13.5, 11, '#d8e2d8');
      const trees = [
        [-0.064, 0.052, 0.015, 13], [-0.035, 0.058, 0.014, 11.5], [0.004, 0.056, 0.016, 14],
        [0.062, 0.052, 0.015, 12.5], [-0.068, 0.004, 0.016, 13.5], [0.068, -0.012, 0.015, 12],
        [-0.056, -0.058, 0.014, 11], [0.012, -0.055, 0.017, 14.5], [0.056, -0.054, 0.015, 13],
      ];
      for (const [tx, ty, tr, th] of trees) {
        pushNgon(tx, ty, tr, tr, th, 1.8, '#4ea858', 8);
      }
      break;
    }

    case 'landmark_tower': {
      // 広大商業基壇＋4段テーパード超高層（280m）＋展望デッキ＋尖塔
      pushBox(0, 0, 0.135, 0.135, 3, 0, '#e3e8f0');
      pushBox(0, 0, 0.105, 0.105, 28, 3, '#eef2f8');
      pushBox(0, 0, 0.068, 0.068, 128, 28, '#f7f9fd');
      pushBox(0, 0, 0.052, 0.052, 208, 128, '#eaf1fc');
      pushBox(0, 0, 0.036, 0.036, 248, 208, '#f9fbff');
      // 展望リング
      pushNgon(0, 0, 0.024, 0.024, 258, 244, '#cfe2fb', 12);
      // 尖塔
      pushBox(0, 0, 0.012, 0.012, 282, 258, '#dde6f2');
      break;
    }

    case 'university': {
      // 芝生キャンパス＋中央時計塔付き本館＋左右研究棟＋講堂
      pushBox(0, 0, 0.19, 0.17, 1.8, 0, '#96cf8c');
      pushBox(0, 0.042, 0.115, 0.034, 24, 1.8, '#f3efe6');
      pushBox(0, 0.042, 0.022, 0.022, 48, 24, '#e5dccb');
      pushBox(0, 0.042, 0.014, 0.014, 56, 48, '#c9b89c');
      pushBox(-0.058, -0.022, 0.042, 0.068, 28, 1.8, '#f5f4f0');
      pushBox(0.058, -0.022, 0.042, 0.068, 28, 1.8, '#f5f4f0');
      pushNgon(0, -0.044, 0.028, 0.022, 18, 1.8, '#ebe6dc', 12);
      break;
    }

    case 'hospital': {
      // H字型大型白亜病棟＋中央コア＋屋上ヘリポート
      pushBox(0, 0, 0.135, 0.12, 2.2, 0, '#e3e8ee');
      pushBox(0, 0, 0.11, 0.09, 14, 2.2, '#f3f6fa');
      pushBox(-0.034, 0, 0.03, 0.084, 52, 14, '#ffffff');
      pushBox(0.034, 0, 0.03, 0.084, 52, 14, '#ffffff');
      pushBox(0, 0, 0.042, 0.034, 48, 14, '#f5f8fc');
      // 屋上ヘリポート＆赤十字アクセント
      pushNgon(-0.034, 0, 0.012, 0.012, 54, 52, '#f87171', 12);
      pushBox(0.034, 0, 0.016, 0.006, 54, 52, '#ef4444');
      pushBox(0.034, 0, 0.006, 0.016, 54, 52, '#ef4444');
      break;
    }

    case 'mall': {
      // 広大ショッピングモール＋ガラスアトリウム＋立体駐車場棟
      pushBox(0, 0, 0.185, 0.14, 2, 0, '#e0e3ea');
      pushBox(-0.024, 0, 0.125, 0.112, 22, 2, '#f9f6f0');
      pushBox(-0.024, 0, 0.082, 0.034, 29, 22, '#d2e4fa');
      pushBox(0.064, 0, 0.042, 0.108, 26, 2, '#dfe4ec');
      break;
    }

    case 'stadium': {
      // 全天候型ドーム球場：外周デッキ＋16角形アリーナ外壁＋3段球面ドーム屋根
      pushNgon(0, 0, 0.112, 0.102, 3, 0, '#e0e4ec', 16);
      pushNgon(0, 0, 0.095, 0.086, 28, 3, '#f3f6fb', 16);
      pushNgon(0, 0, 0.082, 0.074, 40, 28, '#e8eef7', 16);
      pushNgon(0, 0, 0.062, 0.056, 50, 40, '#f5f8fc', 16);
      pushNgon(0, 0, 0.036, 0.032, 56, 50, '#ffffff', 16);
      break;
    }

    case 'power_plant': {
      // コンバインド発電所：タービン建屋＋変電所＋高層ツインストック煙突
      pushBox(0, 0, 0.165, 0.135, 2, 0, '#d7dce4');
      pushBox(-0.022, -0.008, 0.095, 0.068, 28, 2, '#e2e7ef');
      pushBox(0.05, -0.018, 0.038, 0.058, 16, 2, '#cbd3df');
      // 2本の高層煙突（紅白アクセント）
      pushNgon(-0.042, 0.044, 0.009, 0.009, 76, 2, '#eef1f6', 10);
      pushNgon(-0.042, 0.044, 0.0085, 0.0085, 96, 76, '#f2776b', 10);
      pushNgon(0.006, 0.044, 0.009, 0.009, 76, 2, '#eef1f6', 10);
      pushNgon(0.006, 0.044, 0.0085, 0.0085, 96, 76, '#f2776b', 10);
      break;
    }

    case 'logistics': {
      // 大型マルチランプ物流センター：大型倉庫×2＋中央らせんランプ塔
      pushBox(0, 0, 0.185, 0.145, 2, 0, '#dde1e8');
      pushBox(-0.042, 0, 0.078, 0.125, 24, 2, '#edf0f5');
      pushBox(0.046, 0, 0.072, 0.125, 24, 2, '#e6ebf2');
      pushNgon(0.003, 0.025, 0.016, 0.016, 27, 2, '#d5dde9', 12);
      pushNgon(0.003, -0.025, 0.016, 0.016, 27, 2, '#d5dde9', 12);
      break;
    }

    case 'datacenter': {
      // ハイパースケールDC：白灰サーバー棟×2＋屋上冷却チラー群
      pushBox(0, 0, 0.155, 0.13, 2, 0, '#d8dfe9');
      pushBox(0, 0.03, 0.132, 0.048, 30, 2, '#e6edf6');
      pushBox(0, -0.03, 0.132, 0.048, 30, 2, '#eef3fa');
      for (let i = -2; i <= 2; i++) {
        pushBox(i * 0.024, 0.03, 0.014, 0.018, 35, 30, '#bfd2ea');
        pushBox(i * 0.024, -0.03, 0.014, 0.018, 35, 30, '#bfd2ea');
      }
      break;
    }

    default:
      pushBox(0, 0, 0.1, 0.1, 24, 0, '#f4f6fa');
      break;
  }

  return parts;
}

const ZERO_EFFECT = Object.freeze({
  landValueBoost: 0,
  growthBoost: 0,
  officeGdpBoost: 0,
  commercialGdpBoost: 0,
  industryGdpBoost: 0,
  pollutionDelta: 0,
});

export class BuildingRegistry {
  constructor() {
    this.items = new Map(); // id -> { id, kind, ll, xy, name, _halfFoot, _parts }
    this._seq = 1;
    this._geoCache = null;
  }

  get size() {
    return this.items.size;
  }

  clear() {
    this.items.clear();
    this._seq = 1;
    this._geoCache = null;
  }

  get(id) {
    return this.items.get(id) || null;
  }

  all() {
    return [...this.items.values()];
  }

  add({ id = null, kind, ll, name = '' }) {
    const def = SPECIAL_BUILDINGS[kind];
    if (!def) return null;
    const bid = id || `b${this._seq++}`;
    const num = Number(String(bid).replace(/^b/, ''));
    if (Number.isFinite(num) && num >= this._seq) this._seq = num + 1;
    const item = {
      id: bid,
      kind,
      ll: [ll[0], ll[1]],
      xy: toXY(ll),
      name: name || def.name,
      _halfFoot: (def.footprintKm || 0.15) * 0.56,
      _parts: null,
    };
    this.items.set(bid, item);
    this._geoCache = null;
    return item;
  }

  remove(id) {
    const ok = this.items.delete(id);
    if (ok) this._geoCache = null;
    return ok;
  }

  findNearest(ll, maxKm = 0.25) {
    let best = null;
    let bestD = maxKm;
    for (const b of this.items.values()) {
      const d = distKm(ll, b.ll);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best ? { building: best, distKm: bestD } : null;
  }

  hasOverlap(ll, kind) {
    const def = SPECIAL_BUILDINGS[kind];
    const rNew = (def?.footprintKm || 0.15) * 0.65;
    for (const b of this.items.values()) {
      const bDef = SPECIAL_BUILDINGS[b.kind];
      const rOld = (bDef?.footprintKm || 0.15) * 0.65;
      if (distKm(ll, b.ll) < rNew + rOld) return true;
    }
    return false;
  }

  // プロシージャル2.5D建物が特別建物の敷地に食い込まないかチェック
  isInsideFootprint(x, y, padKm = 0.015) {
    if (this.items.size === 0) return false;
    for (const b of this.items.values()) {
      const half = b._halfFoot + padKm;
      if (Math.abs(x - b.xy[0]) <= half && Math.abs(y - b.xy[1]) <= half) return true;
    }
    return false;
  }

  // 任意の平面座標 xy (km) における全特別建物の累積ボーナスを評価
  evaluateAt(xy) {
    if (this.items.size === 0) return ZERO_EFFECT;
    const x = xy[0], y = xy[1];
    let lv = 0, gr = 0, og = 0, cg = 0, ig = 0, pd = 0;
    let hit = false;
    for (const b of this.items.values()) {
      const def = SPECIAL_BUILDINGS[b.kind];
      if (!def) continue;
      const r = def.radiusKm;
      const dx = x - b.xy[0];
      if (dx >= r || dx <= -r) continue;
      const dy = y - b.xy[1];
      if (dy >= r || dy <= -r) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      hit = true;
      const d = Math.sqrt(d2);
      // 滑らかな二次減衰 (中心 1.0 → 半径端 0.0)
      const w = (1 - d / r) ** 1.35;
      const e = def.effects;
      lv += e.landValueBoost * w;
      gr += e.growthBoost * w;
      og += e.officeGdpBoost * w;
      cg += e.commercialGdpBoost * w;
      ig += e.industryGdpBoost * w;
      pd += e.pollutionDelta * w;
    }
    if (!hit) return ZERO_EFFECT;
    // 過度なインフレを抑える上限キャップ
    return {
      landValueBoost: clamp(lv, -0.35, 0.95),
      growthBoost: clamp(gr, 0, 0.65),
      officeGdpBoost: clamp(og, 0, 0.75),
      commercialGdpBoost: clamp(cg, 0, 0.75),
      industryGdpBoost: clamp(ig, 0, 0.75),
      pollutionDelta: clamp(pd, -0.7, 0.35),
    };
  }

  totalUpkeep() {
    let sum = 0;
    for (const b of this.items.values()) {
      sum += SPECIAL_BUILDINGS[b.kind]?.upkeep || 0;
    }
    return sum;
  }

  totalJobs() {
    const jobs = { commercial: 0, office: 0, industry: 0, agriculture: 0 };
    for (const b of this.items.values()) {
      const j = SPECIAL_BUILDINGS[b.kind]?.jobs;
      if (!j) continue;
      jobs.commercial += j.commercial;
      jobs.office += j.office;
      jobs.industry += j.industry;
      jobs.agriculture += j.agriculture;
    }
    return jobs;
  }

  totalVisitors() {
    let sum = 0;
    for (const b of this.items.values()) {
      sum += SPECIAL_BUILDINGS[b.kind]?.visitors || 0;
    }
    return sum;
  }

  toGeoJSON(bbox = null) {
    if (!bbox && this._geoCache) return this._geoCache;
    const features = [];
    for (const b of this.items.values()) {
      if (bbox) {
        const [lon, lat] = b.ll;
        if (lon < bbox.west - 0.05 || lon > bbox.east + 0.05 || lat < bbox.south - 0.05 || lat > bbox.north + 0.05) {
          continue;
        }
      }
      if (!b._parts) b._parts = buildModelParts(b);
      for (let i = 0; i < b._parts.length; i++) features.push(b._parts[i]);
    }
    const fc = { type: 'FeatureCollection', features };
    if (!bbox) this._geoCache = fc;
    return fc;
  }

  serialize() {
    return [...this.items.values()].map((b) => ({
      id: b.id,
      kind: b.kind,
      ll: [Math.round(b.ll[0] * 1e5) / 1e5, Math.round(b.ll[1] * 1e5) / 1e5],
      name: b.name,
    }));
  }

  deserialize(entries = []) {
    this.clear();
    if (!Array.isArray(entries)) return;
    for (const it of entries) {
      if (!it || !SPECIAL_BUILDINGS[it.kind] || !Array.isArray(it.ll)) continue;
      this.add({ id: it.id, kind: it.kind, ll: it.ll, name: it.name });
    }
  }
}
