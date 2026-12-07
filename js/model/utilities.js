// ライフライン（電力・上水道・下水道・ごみ処理）：送電線や配管は敷かず、地域全体の
// 供給量と需要量のバランスとして扱う。不足すると新規開発が止まる。電力だけは域外から
// 購入（割高）して一時的に補える。DOM 非依存
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { UNCONNECTED_MULT } from './buildings.js';
import { JAPAN_AREAS, JAPAN_AREA_IDS } from '../config/regions.js';
import { areaIdAt } from '../config/places.js';

export const UTILITY_TYPES = {
  power:   { name: '電力',     icon: '⚡', unit: 'MW',   base: 40,    fmt: (v) => `${Math.round(v).toLocaleString()} MW` },
  water:   { name: '上水道',   icon: '🚰', unit: 'm³/日', base: 15000, fmt: (v) => `${(v / 10000).toFixed(1)}万 m³/日` },
  sewage:  { name: '下水道',   icon: '🚽', unit: 'm³/日', base: 13000, fmt: (v) => `${(v / 10000).toFixed(1)}万 m³/日` },
  garbage: { name: 'ごみ処理', icon: '🗑️', unit: 't/日',  base: 40,    fmt: (v) => `${Math.round(v).toLocaleString()} t/日` },
};
export const UTILITY_IDS = Object.keys(UTILITY_TYPES);
// 域外からの電力購入単価（円/MW・年）＝ 30 円/kWh × 8,760 時間
export const POWER_IMPORT_YEN_PER_MW_YEAR = 30 * 1000 * 8760;
// 全国モードでの広域電力連系（余剰エリアの最大 35% を不足エリアへ融通）
export const INTER_AREA_POWER_SHARE = 0.35;

export const utilityOf = (kind) => SPECIAL_BUILDINGS[kind]?.utility || null;

// セルの需要（住民・従業者あたりの原単位）
export function cellUtilityDemand(cell) {
  const pop = cell.pop || 0;
  const j = cell.jobs || {};
  const com = j.commercial || 0, off = j.office || 0, ind = j.industry || 0;
  const water = pop * 0.3 + (com + off) * 0.08 + ind * 0.5;
  return {
    power: (pop * 0.8 + com * 1.5 + off * 1.5 + ind * 4) / 1000,
    water,
    sewage: water * 0.9,
    garbage: pop * 0.0009 + com * 0.0006 + off * 0.0003 + ind * 0.001,
  };
}

// 不足率 → 成長の倍率（9 割供給で 0.75、6 割以下で新規開発が止まる）
export const utilityGrowthMult = (ratio) => Math.max(0, Math.min(1, 1 - (1 - ratio) * 2.5));

function areaOfObj(obj) {
  if (obj._areaId) return obj._areaId;
  const id = obj._admin?.areaId || areaIdAt(obj.ll[0], obj.ll[1]);
  obj._areaId = id;
  return id;
}

export function computeUtilities(world, { importPower = false, regional = false } = {}) {
  const out = {};
  for (const id of UTILITY_IDS) out[id] = { supply: UTILITY_TYPES[id].base, base: UTILITY_TYPES[id].base, demand: 0, facilities: 0, imported: 0 };

  if (!regional) {
    for (const b of world.buildings ? world.buildings.all() : []) {
      const u = utilityOf(b.kind);
      if (!u) continue;
      const s = u.supply * (b.connected === false ? UNCONNECTED_MULT : 1);
      out[u.type].supply += s;
      out[u.type].facilities++;
      b.utilSupply = s;
    }
    let pDem = 0, wDem = 0, gDem = 0;
    for (const cell of world.mesh.cells.values()) {
      if (!cell.zone) continue;
      const pop = cell.pop || 0;
      const j = cell.jobs;
      const com = j.commercial || 0, off = j.office || 0, ind = j.industry || 0;
      const water = pop * 0.3 + (com + off) * 0.08 + ind * 0.5;
      pDem += (pop * 0.8 + com * 1.5 + off * 1.5 + ind * 4) * 0.001;
      wDem += water;
      gDem += pop * 0.0009 + com * 0.0006 + off * 0.0003 + ind * 0.001;
    }
    out.power.demand += pDem;
    out.water.demand += wDem;
    out.sewage.demand += wDem * 0.9;
    out.garbage.demand += gDem;
    if (importPower) {
      const p = out.power;
      p.imported = Math.max(0, p.demand - p.supply);
    }
    let minRatio = 1, worst = null;
    for (const id of UTILITY_IDS) {
      const u = out[id];
      u.ratio = u.demand > 0 ? Math.min(1, (u.supply + u.imported) / u.demand) : 1;
      u.surplus = u.supply + u.imported - u.demand;
      if (u.ratio < minRatio) { minRatio = u.ratio; worst = id; }
    }
    out.ratio = minRatio;
    out.worst = worst;
    out.growthMult = utilityGrowthMult(minRatio);
    out.importCost = Math.round(out.power.imported * POWER_IMPORT_YEN_PER_MW_YEAR);
    out.short = UTILITY_IDS.filter((id) => out[id].ratio < 0.999);
    return out;
  }

  // 全国モード：10広域エリア別に需給を計算（電力のみ全国連系で余剰の35%まで融通）
  const byArea = {};
  for (const aid of JAPAN_AREA_IDS) {
    const a = { id: aid, name: JAPAN_AREAS[aid].name, active: false };
    for (const id of UTILITY_IDS) a[id] = { supply: UTILITY_TYPES[id].base, base: UTILITY_TYPES[id].base, demand: 0, facilities: 0, imported: 0, shared: 0 };
    byArea[aid] = a;
  }
  for (const b of world.buildings ? world.buildings.all() : []) {
    const u = utilityOf(b.kind);
    if (!u) continue;
    const aid = areaOfObj(b);
    const s = u.supply * (b.connected === false ? UNCONNECTED_MULT : 1);
    byArea[aid][u.type].supply += s;
    byArea[aid][u.type].facilities++;
    byArea[aid].active = true;
    b.utilSupply = s;
  }
  for (const cell of world.mesh.cells.values()) {
    if (!cell.zone) continue;
    const aid = areaOfObj(cell);
    const a = byArea[aid];
    a.active = true;
    const pop = cell.pop || 0;
    const j = cell.jobs;
    const com = j.commercial || 0, off = j.office || 0, ind = j.industry || 0;
    const water = pop * 0.3 + (com + off) * 0.08 + ind * 0.5;
    a.power.demand += (pop * 0.8 + com * 1.5 + off * 1.5 + ind * 4) * 0.001;
    a.water.demand += water;
    a.sewage.demand += water * 0.9;
    a.garbage.demand += pop * 0.0009 + com * 0.0006 + off * 0.0003 + ind * 0.001;
  }

  // 広域電力連系：余剰エリアから不足エリアへ最大 35% を自動融通
  let poolPower = 0;
  let totalDeficit = 0;
  for (const aid of JAPAN_AREA_IDS) {
    const p = byArea[aid].power;
    if (p.supply > p.demand) poolPower += (p.supply - p.demand) * INTER_AREA_POWER_SHARE;
    else if (p.demand > p.supply) totalDeficit += p.demand - p.supply;
  }
  if (poolPower > 0 && totalDeficit > 0) {
    const fill = Math.min(1, poolPower / totalDeficit);
    for (const aid of JAPAN_AREA_IDS) {
      const p = byArea[aid].power;
      if (p.demand > p.supply) p.shared = (p.demand - p.supply) * fill;
    }
  }

  // 全国合算は開発中エリア（active）の供給・需要を集計
  for (const id of UTILITY_IDS) out[id] = { supply: 0, base: 0, demand: 0, facilities: 0, imported: 0 };
  let worstAreaRatio = 1;
  let worstType = null;
  let activeAreas = 0;
  for (const aid of JAPAN_AREA_IDS) {
    const a = byArea[aid];
    if (importPower) {
      const p = a.power;
      p.imported = Math.max(0, p.demand - p.supply - p.shared);
    }
    let aMin = 1, aWorst = null;
    for (const id of UTILITY_IDS) {
      const u = a[id];
      const effSup = u.supply + (u.shared || 0) + (u.imported || 0);
      u.ratio = u.demand > 0 ? Math.min(1, effSup / u.demand) : 1;
      u.surplus = effSup - u.demand;
      if (u.ratio < aMin) { aMin = u.ratio; aWorst = id; }
      if (a.active) {
        out[id].supply += u.supply;
        out[id].base += u.base;
        out[id].demand += u.demand;
        out[id].facilities += u.facilities;
        out[id].imported += u.imported || 0;
      }
    }
    a.ratio = aMin;
    a.worst = aWorst;
    a.growthMult = utilityGrowthMult(aMin);
    a.short = UTILITY_IDS.filter((id) => a[id].ratio < 0.999);
    if (a.active) {
      activeAreas++;
      if (aMin < worstAreaRatio) { worstAreaRatio = aMin; worstType = aWorst; }
    }
  }
  if (activeAreas === 0) {
    for (const id of UTILITY_IDS) out[id].supply = out[id].base = UTILITY_TYPES[id].base;
  }
  for (const id of UTILITY_IDS) {
    const u = out[id];
    u.ratio = u.demand > 0 ? Math.min(1, (u.supply + u.imported) / u.demand) : 1;
    u.surplus = u.supply + u.imported - u.demand;
  }
  out.ratio = worstAreaRatio;
  out.worst = worstType;
  out.growthMult = utilityGrowthMult(worstAreaRatio);
  out.importCost = Math.round(out.power.imported * POWER_IMPORT_YEN_PER_MW_YEAR);
  out.short = UTILITY_IDS.filter((id) => out[id].ratio < 0.999 || JAPAN_AREA_IDS.some((aid) => byArea[aid].active && byArea[aid][id].ratio < 0.999));
  out.byArea = byArea;
  out.regional = true;
  return out;
}
