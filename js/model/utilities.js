// ライフライン（電力・上水道・下水道・ごみ処理）：送電線や配管は敷かず、地域全体の
// 供給量と需要量のバランスとして扱う。不足すると新規開発が止まる。電力だけは域外から
// 購入（割高）して一時的に補える。DOM 非依存
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { UNCONNECTED_MULT } from './buildings.js';

export const UTILITY_TYPES = {
  power:   { name: '電力',     icon: '⚡', unit: 'MW',   base: 40,    fmt: (v) => `${Math.round(v).toLocaleString()} MW` },
  water:   { name: '上水道',   icon: '🚰', unit: 'm³/日', base: 15000, fmt: (v) => `${(v / 10000).toFixed(1)}万 m³/日` },
  sewage:  { name: '下水道',   icon: '🚽', unit: 'm³/日', base: 13000, fmt: (v) => `${(v / 10000).toFixed(1)}万 m³/日` },
  garbage: { name: 'ごみ処理', icon: '🗑️', unit: 't/日',  base: 40,    fmt: (v) => `${Math.round(v).toLocaleString()} t/日` },
};
export const UTILITY_IDS = Object.keys(UTILITY_TYPES);
// 域外からの電力購入単価（円/MW・年）＝ 30 円/kWh × 8,760 時間
export const POWER_IMPORT_YEN_PER_MW_YEAR = 30 * 1000 * 8760;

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

export function computeUtilities(world, { importPower = false } = {}) {
  const out = {};
  for (const id of UTILITY_IDS) out[id] = { supply: UTILITY_TYPES[id].base, base: UTILITY_TYPES[id].base, demand: 0, facilities: 0, imported: 0 };
  for (const b of world.buildings ? world.buildings.all() : []) {
    const u = utilityOf(b.kind);
    if (!u) continue;
    const s = u.supply * (b.connected === false ? UNCONNECTED_MULT : 1);
    out[u.type].supply += s;
    out[u.type].facilities++;
    b.utilSupply = s;
  }
  for (const cell of world.mesh.cells.values()) {
    if (!cell.zone) continue;
    const d = cellUtilityDemand(cell);
    for (const id of UTILITY_IDS) out[id].demand += d[id];
  }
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
