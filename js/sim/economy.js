import { levelTaxMult } from '../model/buildingLevel.js';
import { chainIndustryMult, chainPrimaryMult } from '../model/industryChain.js';
import { moduleJobs } from '../model/modules.js';
import { POLICIES, policyCost } from '../config/policies.js';
// Stage 5: 地域GDP・産業構造・昼夜間人口・財政収支・月次履歴の集計
import { CELL_KM, TAZ_STRIDE } from '../config/constants.js';
import { tazCoords } from '../model/grid.js';
import { computeWorldUpkeep, createEmptyStats } from '../model/world.js';
import { computeTransportFinance, annualDebtService, totalDebt } from './finance.js';

const CELL_AREA_M2 = (CELL_KM * 1000) * (CELL_KM * 1000); // 62,500 m²

// 産業セクター別・1人当たり年間付加価値（GDP寄与、円）
const GDP_PER_JOB = {
  agriculture: 5.5e6,
  industryLight: 11.0e6,
  industryHeavy: 14.5e6,
  commercial: 8.2e6,
  office: 16.5e6,
};

// 年間税収単価（円/人・年）
const TAX_PER_POP = 180000;
const TAX_PER_JOB = {
  commercial: 260000,
  office: 420000,
  industry: 320000,
  agriculture: 90000,
};
// 固定資産税（評価額ベース。地価モデルの都心プレミアムが大きいため実効税率は低めに設定）
const PROPERTY_TAX_RATE = 0.0009;
// 行政サービス費（教育・福祉・消防・ごみ処理等の住民1人あたり年間経費、円）
const SERVICE_COST_PER_POP = 200000;
const SERVICE_COST_PER_JOB = 25000;

export function createEconomyStepper(game, { demand, traffic = null, tazCtx = null } = {}) {
  const { mesh, graph } = game.world;
  const s = createEmptyStats();
  if (demand) s.demand = { ...demand };
  if (traffic?.modeShare) {
    s.modeShare = { ...traffic.modeShare };
    s.passengerKm = { ...traffic.passengerKm };
    s.totalTrips = traffic.totalTrips || 0;
    if (traffic.fares) s.fares = { ...traffic.fares };
    if (traffic.freight) s.freight = { ...traffic.freight };
    if (traffic.parking) s.parking = { ...traffic.parking };
  } else if (game.stats?.modeShare) {
    s.modeShare = { ...game.stats.modeShare };
    if (game.stats.fares) s.fares = { ...game.stats.fares };
    if (game.stats.freight) s.freight = { ...game.stats.freight };
    if (game.stats.parking) s.parking = { ...game.stats.parking };
  }

  // 税率（標準10%）による用途別の税収倍率
  const pt = game.policy?.tax || { R: 10, C: 10, O: 10, I: 10 };
  const tm = { R: pt.R / 10, C: pt.C / 10, O: pt.O / 10, I: pt.I / 10, A: 1 };
  const budgetMult = (game.policy?.budget ?? 100) / 100;
  const taxBy = { R: 0, C: 0, O: 0, I: 0 };
  let tax = 0;
  let gdpPrimary = 0;
  let gdpSecondary = 0;
  let gdpCommercial = 0;
  let gdpOffice = 0;
  const bld = { cells: 0, lvSum: 0, levels: [0, 0, 0, 0, 0], warn: 0, vacant: 0, abandoned: 0, cause: { tax: 0, svc: 0 } };
  const ctxByInt = tazCtx?._byInt || null;
  const tazTag = tazCtx?._tag || 0;
  const tazIntKey = (tx, ty) => (tx + 1048576) * 2097152 + (ty + 1048576);
  const hasBuildings = !!(game.world.buildings && game.world.buildings.size > 0);
  const hasDistricts = !!(game.world.districts && game.world.districts.cells?.size > 0);
  const chain = game.world.industryChain;
  const PROP_MULT = CELL_AREA_M2 * PROPERTY_TAX_RATE;
  let bldCells = 0, bldLvSum = 0, bldWarn = 0, bldVacant = 0, bldAband = 0, bldCauseTax = 0, bldCauseSvc = 0;
  const bldLevels = bld.levels;
  let totPop = 0, totDayPop = 0, totC = 0, totO = 0, totI = 0, totA = 0;
  let taxR = 0, taxC = 0, taxO = 0, taxI = 0;
  const tmR = tm.R, tmC = tm.C, tmO = tm.O, tmI = tm.I;

  const cellIter = mesh.cells.values();
  let cellsDone = false;
  let result = null;

  function stepChunk(budgetMs = Infinity) {
    if (result) return { done: true, result };
    const t0 = budgetMs < Infinity && typeof performance !== 'undefined' ? performance.now() : 0;

    if (!cellsDone) {
      let processed = 0;
      while (true) {
        const nxt = cellIter.next();
        if (nxt.done) { cellsDone = true; break; }
        const cell = nxt.value;
        const zone = cell.zone;
        const dev = cell.dev;
        if (!zone && dev <= 0) {
          cell.gdp = 0;
          cell.dayPop = 0;
          continue;
        }

        const pop = cell.pop || 0;
        const j = cell.jobs;
        const cJobs = j.commercial || 0;
        const oJobs = j.office || 0;
        const iJobs = j.industry || 0;
        const aJobs = j.agriculture || 0;

        // 昼間人口（残留住民 42% + 通勤従業者 + 商業来街者）
        const dayPop = Math.round(pop * 0.42 + oJobs * 1.05 + cJobs * 1.65 + iJobs * 1.0 + aJobs * 0.95);
        cell.dayPop = dayPop;

        // 集積の経済ボーナス（stepLandUse が書き込んだ _tazCtx を直参照、単独呼び出し時はフォールバック）
        let agg = 0;
        if (tazTag && cell._tazCtxTag === tazTag) {
          agg = cell._tazCtx.agg;
        } else if (ctxByInt) {
          agg = ctxByInt.get(tazIntKey(cell.gx >> 2, cell.gy >> 2))?.agg || 0;
        } else if (tazCtx) {
          const [tx, ty] = tazCoords(cell.gx, cell.gy, TAZ_STRIDE);
          agg = tazCtx.get(`${tx},${ty}`)?.agg || 0;
        }

        const bFx = hasBuildings ? game.world.buildings.evaluateForCell(cell) : null;
        // 産業チェーン（D3）：該当セクターの雇用があるセルだけ倍率計算
        const cGdpPrimary = aJobs > 0 ? aJobs * GDP_PER_JOB.agriculture * chainPrimaryMult(chain, cell) : 0;
        const cGdpSecondary = iJobs > 0
          ? iJobs * (zone === 'I_HEAVY' ? GDP_PER_JOB.industryHeavy : GDP_PER_JOB.industryLight) * (1 + 0.15 * agg + (bFx ? bFx.industryGdpBoost : 0)) * chainIndustryMult(chain, cell)
          : 0;
        const cGdpCommercial = cJobs > 0 ? cJobs * GDP_PER_JOB.commercial * (1 + 0.25 * agg + (bFx ? bFx.commercialGdpBoost : 0)) : 0;
        const cGdpOffice = oJobs > 0 ? oJobs * GDP_PER_JOB.office * (1 + 0.45 * agg + (bFx ? bFx.officeGdpBoost : 0)) : 0;
        cell.gdp = Math.round(cGdpPrimary + cGdpSecondary + cGdpCommercial + cGdpOffice);

        gdpPrimary += cGdpPrimary;
        gdpSecondary += cGdpSecondary;
        gdpCommercial += cGdpCommercial;
        gdpOffice += cGdpOffice;

        totPop += pop;
        if (zone && zone !== 'A' && dev > 0.04) {
          const lv = cell.blv || 1;
          bldCells++; bldLvSum += lv; bldLevels[lv - 1]++;
          const bst = cell.bst;
          if (bst === 1) bldWarn++;
          else if (bst === 2) bldVacant++;
          else if (bst === 3) bldAband++;
          if (bst >= 1) { if (cell.distressCause === 'svc') bldCauseSvc++; else bldCauseTax++; }
        }
        totDayPop += dayPop;
        totC += cJobs;
        totO += oJobs;
        totI += iJobs;
        totA += aJobs;

        // 住民税 + 事業・法人税 + 固定資産税（地区ポリシーの税率の上下を反映）
        const dTax = hasDistricts ? game.world.districts.policyAt(cell.gx, cell.gy).tax * 0.1 : 0;
        const lm = 0.9 + 0.05 * (cell.blv || 1);
        const tR = pop > 0 ? pop * TAX_PER_POP * (tmR + dTax) * lm : 0;
        const tC = cJobs > 0 ? cJobs * TAX_PER_JOB.commercial * (tmC + dTax) * lm : 0;
        const tO = oJobs > 0 ? oJobs * TAX_PER_JOB.office * (tmO + dTax) * lm : 0;
        const tI = (iJobs > 0 ? iJobs * TAX_PER_JOB.industry * (tmI + dTax) * lm : 0) + (aJobs > 0 ? aJobs * TAX_PER_JOB.agriculture : 0);
        taxR += tR; taxC += tC; taxO += tO; taxI += tI;
        tax += tR + tC + tO + tI;
        if (dev > 0 && cell.landValue > 0) {
          const ch = zone ? zone.charCodeAt(0) : 65; // 'R'=82, 'C'=67, 'O'=79, 'I'=73, 'A'=65
          const baseProp = cell.landValue * PROP_MULT * dev;
          let prop;
          if (ch === 82) { prop = baseProp * tmR; taxR += prop; }
          else if (ch === 67) { prop = baseProp * tmC; taxC += prop; }
          else if (ch === 79) { prop = baseProp * tmO; taxO += prop; }
          else if (ch === 73) { prop = baseProp * tmI; taxI += prop; }
          else { prop = baseProp; }
          tax += prop;
        }
        processed++;
        if (budgetMs < Infinity && (processed & 2047) === 0 && performance.now() - t0 >= budgetMs) {
          return { done: false, result: null };
        }
      }
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) {
        return { done: false, result: null };
      }
    }

    s.pop = totPop;
    s.dayPop = totDayPop;
    s.jobsBySector.commercial = totC;
    s.jobsBySector.office = totO;
    s.jobsBySector.industry = totI;
    s.jobsBySector.agriculture = totA;
    bld.cells = bldCells; bld.lvSum = bldLvSum; bld.warn = bldWarn; bld.vacant = bldVacant; bld.abandoned = bldAband;
    bld.cause.tax = bldCauseTax; bld.cause.svc = bldCauseSvc;
    taxBy.R = taxR; taxBy.C = taxC; taxBy.O = taxO; taxBy.I = taxI;

    // 駅ビルなど駅・空港・港の付帯施設の雇用
    for (const n of graph.nodes.values()) {
      if (!n.modules?.length) continue;
      const mj = moduleJobs(n);
      s.jobsBySector.commercial += mj.commercial;
      s.jobsBySector.office += mj.office;
      s.dayPop += mj.commercial + mj.office;
      gdpCommercial += mj.commercial * GDP_PER_JOB.commercial * 1.2;
      gdpOffice += mj.office * GDP_PER_JOB.office * 1.1;
      tax += mj.commercial * TAX_PER_JOB.commercial + mj.office * TAX_PER_JOB.office;
    }

    // 特別建物・ランドマークの直接雇用・集客・付加価値・税収を加算
    if (game.world.buildings && game.world.buildings.size > 0) {
      const bj = game.world.buildings.totalJobs();
      const visitors = game.world.buildings.totalVisitors();
      s.jobsBySector.commercial += bj.commercial;
      s.jobsBySector.office += bj.office;
      s.jobsBySector.industry += bj.industry;
      s.jobsBySector.agriculture += bj.agriculture;
      s.dayPop += Math.round(bj.commercial + bj.office + bj.industry + visitors * 0.45);
      gdpCommercial += bj.commercial * GDP_PER_JOB.commercial * 1.2 + visitors * 1200 * 300;
      gdpOffice += bj.office * GDP_PER_JOB.office * 1.25;
      gdpSecondary += bj.industry * GDP_PER_JOB.industryLight * 1.2;
      tax += bj.commercial * TAX_PER_JOB.commercial + bj.office * TAX_PER_JOB.office + bj.industry * TAX_PER_JOB.industry;
    }

    // 運輸・広域物流セクターの付加価値（年間換算）
    const pkm = s.passengerKm;
    let hubGdp = 0;
    for (const n of graph.nodes.values()) {
      if (n.kind === 'port' || n.kind === 'airport') hubGdp += (n.ridership || 0) * 1800 * 300;
    }
    const gdpTransport = Math.round(
      ((pkm.rail || 0) * 28 + (pkm.shinkansen || 0) * 45 + (pkm.road || 0) * 18) * 300 + hubGdp,
    );

    s.jobs =
      s.jobsBySector.commercial +
      s.jobsBySector.office +
      s.jobsBySector.industry +
      s.jobsBySector.agriculture;

    s.gdpBySector = {
      primary: Math.round(gdpPrimary),
      secondary: Math.round(gdpSecondary),
      commercial: Math.round(gdpCommercial),
      office: Math.round(gdpOffice),
      transport: gdpTransport,
    };
    s.gdp =
      s.gdpBySector.primary +
      s.gdpBySector.secondary +
      s.gdpBySector.commercial +
      s.gdpBySector.office +
      s.gdpBySector.transport;
    s.gdpPerCapita = s.pop > 0 ? Math.round(s.gdp / s.pop) : 0;

    s.tax = Math.round(tax);
    bld.avgLevel = bld.cells ? bld.lvSum / bld.cells : 1;
    s.buildings = bld;
    s.upkeep = Math.round(computeWorldUpkeep(game.world));

    // 運輸事業（運賃・通行料・港湾/空港使用料）の損益
    const fin = computeTransportFinance(graph, game.world.transit || null);
    s.transitRevenue = fin.revenue;
    s.railRevenue = fin.railRevenue;
    s.tollRevenue = fin.tollRevenue;
    s.hubRevenue = fin.hubRevenue;
    s.airRevenue = fin.airRevenue || 0;
    s.airCost = fin.airCost || 0;
    s.transitOpCost = fin.opCost;
    s.debtService = Math.round(annualDebtService(game));
    s.debt = Math.round(totalDebt(game));
    s.serviceCost = Math.round((s.pop * SERVICE_COST_PER_POP + s.jobs * SERVICE_COST_PER_JOB) * budgetMult);
    // 都市政策の年間費用
    const flags = game.policy?.flags || {};
    s.policyCost = 0;
    for (const p of POLICIES) if (flags[p.id]) s.policyCost += policyCost(p, s.pop);
    // 域外からの電力購入（不足分だけ割高な単価で買う）
    s.utilityImportCost = flags.power_import ? (game.world.utilities?.importCost || 0) : 0;
    s.policyCost += s.utilityImportCost;
    s.taxBy = { R: Math.round(taxBy.R), C: Math.round(taxBy.C), O: Math.round(taxBy.O), I: Math.round(taxBy.I) };
    s.operatingIncome = s.tax + s.transitRevenue - s.transitOpCost - s.upkeep - s.serviceCost - s.policyCost;
    s.netIncome = s.operatingIncome - s.debtService;
    game.lines = fin.lines;

    // 元利償還は stepSimulation 側で月1回だけ差し引く（再計算時に二重計上しないため）
    game.money += s.operatingIncome / 12;
    game.stats = s;

    // 月次履歴をリングバッファで蓄積（最大240ヶ月=20年分）
    if (!Array.isArray(game.history)) game.history = [];
    game.history.push({
      m: game.monthIndex,
      pop: s.pop,
      jobs: s.jobs,
      gdp: s.gdp,
      tax: s.tax,
      upkeep: s.upkeep,
      fare: s.transitRevenue,
      net: s.netIncome,
      money: Math.round(game.money),
      happy: Math.round((game.satisfaction?.overall || 0) * 1000) / 1000,
      modeShare: {
        rail: Math.round((s.modeShare.rail || 0) * 1000) / 1000,
        shinkansen: Math.round((s.modeShare.shinkansen || 0) * 1000) / 1000,
        road: Math.round((s.modeShare.road || 0) * 1000) / 1000,
        walk: Math.round((s.modeShare.walk || 0) * 1000) / 1000,
      },
    });
    if (game.history.length > 240) game.history.shift();

    result = s;
    return { done: true, result };
  }

  return { stepChunk };
}

export function stepEconomy(game, opts = {}) {
  return createEconomyStepper(game, opts).stepChunk(Infinity).result;
}
