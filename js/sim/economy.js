// Stage 5: 財政収支・マクロ統計集計（#10 で地域GDP・産業構造・昼夜間人口・月次履歴へ拡充）
import { CELL_KM } from '../config/constants.js';
import { computeWorldUpkeep, createEmptyStats } from '../model/world.js';

const CELL_AREA_M2 = (CELL_KM * 1000) * (CELL_KM * 1000); // 62,500 m²

// 年間税収単価（円/人・年、現代日本の自治体＋広域財源スケール）
const TAX_PER_POP = 180000;
const TAX_PER_JOB = {
  commercial: 260000,
  office: 420000,
  industry: 320000,
  agriculture: 90000,
};
// 固定資産税の実効年率（地価×面積×開発度×係数）
const PROPERTY_TAX_RATE = 0.0045;

export function stepEconomy(game, { demand, traffic = null } = {}) {
  const { mesh } = game.world;
  const s = createEmptyStats();
  if (demand) s.demand = { ...demand };
  if (traffic?.modeShare) {
    s.modeShare = { ...traffic.modeShare };
    s.passengerKm = { ...traffic.passengerKm };
    s.totalTrips = traffic.totalTrips || 0;
  } else if (game.stats?.modeShare) {
    s.modeShare = { ...game.stats.modeShare };
  }

  let tax = 0;
  for (const cell of mesh.cells.values()) {
    if (!cell.zone && cell.dev <= 0) continue;
    const pop = cell.pop || 0;
    const j = cell.jobs;
    s.pop += pop;
    s.dayPop += cell.dayPop || 0;
    s.jobsBySector.commercial += j.commercial || 0;
    s.jobsBySector.office += j.office || 0;
    s.jobsBySector.industry += j.industry || 0;
    s.jobsBySector.agriculture += j.agriculture || 0;

    // 住民税 + 事業・法人税 + 固定資産税
    tax += pop * TAX_PER_POP;
    tax += (j.commercial || 0) * TAX_PER_JOB.commercial;
    tax += (j.office || 0) * TAX_PER_JOB.office;
    tax += (j.industry || 0) * TAX_PER_JOB.industry;
    tax += (j.agriculture || 0) * TAX_PER_JOB.agriculture;
    if (cell.dev > 0 && cell.landValue > 0) {
      tax += cell.landValue * CELL_AREA_M2 * cell.dev * PROPERTY_TAX_RATE;
    }
  }

  s.jobs =
    s.jobsBySector.commercial +
    s.jobsBySector.office +
    s.jobsBySector.industry +
    s.jobsBySector.agriculture;
  s.tax = Math.round(tax);
  s.upkeep = Math.round(computeWorldUpkeep(game.world));

  game.money += (s.tax - s.upkeep) / 12;
  game.stats = s;
  return s;
}
