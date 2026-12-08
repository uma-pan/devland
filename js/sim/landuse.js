// Stage 3: 地価・需要・250mセル連続成長・生活道路密度のシミュレーション（全セル O(N) 線形処理）
import { chainIndustryMult, chainPrimaryMult } from '../model/industryChain.js';
import { LABOR_PARTICIPATION } from '../model/demographics.js';
import { forestPollutionRelief, forestLvBoost } from '../model/landMods.js';
import { stepBuildingLevel, occupancyOf } from '../model/buildingLevel.js';
import { moduleLvBoost } from '../model/modules.js';
import { MESH_ZONES, TAZ_STRIDE } from '../config/constants.js';
import { tazCoords, totalJobs } from '../model/grid.js';
import { effectiveCoverage, serviceDevCap } from '../model/services.js';


const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const tazIntKey = (tx, ty) => (tx + 1048576) * 2097152 + (ty + 1048576);
const EMPTY_CTX = { agg: 0, pollution: 0 };

// 1km TAZ の 3×3 畳み込みで集積度と重工業公害スコアを O(M) で算出する
const KERNEL_DIAG = Math.exp(-Math.SQRT2 * 0.85);
const KERNEL_ORTH = Math.exp(-0.85);
let nextTazCtxTag = 1;

function computeTazContext(tazMap) {
  /** @type {Map<string, { agg: number, pollution: number }>} */
  const ctx = new Map();
  const byInt = new Map();
  const srcByInt = tazMap._byInt || null;
  const isSimOnly = !!tazMap._simOnly;
  for (const m of tazMap.values()) {
    let actSum = 0;
    let heavySum = 0;
    const mtx = m.tx, mty = m.ty;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const nb = srcByInt ? srcByInt.get(tazIntKey(mtx + dx, mty + dy)) : tazMap.get(`${mtx + dx},${mty + dy}`);
        if (!nb) continue;
        const w = dx === 0 && dy === 0 ? 1.0 : (dx === 0 || dy === 0 ? KERNEL_ORTH : KERNEL_DIAG);
        const nbActivity = isSimOnly
          ? nb.pop + nb.commercial * 1.8 + nb.office * 2.2 + nb.industry * 0.9
          : nb.pop + nb.jobs.commercial * 1.8 + nb.jobs.office * 2.2 + nb.jobs.industry * 0.9;
        actSum += nbActivity * w;
        heavySum += (isSimOnly ? nb.heavyCount : (nb.zoneCounts.I_HEAVY || 0)) * w;
      }
    }
    const val = {
      agg: 1 - Math.exp(-actSum / 45000),
      pollution: clamp(heavySum * 0.035, 0, 0.35),
    };
    if (!isSimOnly) ctx.set(m.key, val);
    byInt.set(tazIntKey(mtx, mty), val);
  }
  ctx._byInt = byInt;
  ctx._tag = nextTazCtxTag++;
  return ctx;
}

// 域外接続ハブ（港湾・空港・新幹線駅）による移住・企業誘致キャパシティ
function computeHubPower(graph) {
  let power = 0;
  for (const n of graph.nodes.values()) {
    if (n.kind === 'port') power += 12000;
    else if (n.kind === 'airport') power += 35000;
    else if (n.kind === 'shinkansen_station') power += 25000;
  }
  return power;
}

export function computeDemand(world) {
  const { mesh, graph } = world;
  let pop = 0;
  let commercial = 0;
  let office = 0;
  let industry = 0;
  let agriculture = 0;

  for (const cell of mesh.cells.values()) {
    pop += cell.pop || 0;
    const j = cell.jobs;
    commercial += j.commercial || 0;
    office += j.office || 0;
    industry += j.industry || 0;
    agriculture += j.agriculture || 0;
  }

  const hubPower = computeHubPower(graph);
  // 働き手は生産年齢人口 × 労働参加率（市民の属性・D4）。集計前は従来の 52%
  const dg = world.demographics;
  const workforce = dg && dg.pop > 0 ? pop * dg.workingShare * LABOR_PARTICIPATION : pop * 0.52;
  const totalJ = commercial + office + industry + agriculture;

  // 白紙状態でもゲートウェイがあれば移住・立地需要がしっかり正になる
  const migrationDrive = clamp(0.28 + 0.32 * (1 - Math.exp(-hubPower / 30000)), 0.15, 0.65);
  const R = clamp((totalJ - workforce) / Math.max(2000, workforce) + migrationDrive, -1, 1);

  const targetC = Math.max(500, pop * 0.15 + hubPower * 0.02);
  const C = clamp((targetC - commercial) / Math.max(600, targetC) + 0.08, -1, 1);

  // 大卒率が高いほどオフィスが立地したがる
  const targetO = Math.max(400, (pop * 0.16 + hubPower * 0.05) * (dg?.officeMult ?? 1));
  const O = clamp((targetO - office) / Math.max(600, targetO) + 0.05, -1, 1);

  const targetI = Math.max(800, pop * 0.14 + hubPower * 0.06);
  const I = clamp((targetI - industry) / Math.max(800, targetI) + 0.12, -1, 1);

  const targetA = Math.max(150, pop * 0.025 + 150);
  const A = clamp((targetA - agriculture) / Math.max(200, targetA), -1, 1);

  return { R, C, O, I, A };
}

// 用途別の立地適性（0..1）
function zoneSuitability(cell, zDef, landValue, pollution) {
  const t = cell.terrain;
  const buildable = t ? (t.isWater ? 0 : t.buildable) : 1;
  if (buildable <= 0) return 0;

  const accObj = cell.access;
  const job = accObj.job;
  const market = accObj.market;
  const freight = accObj.freight;
  const nearestRailNode = accObj.nearestRailNode;
  const railBonus = nearestRailNode ? 1.15 : 0.85;
  const envOk = 1 - pollution;

  switch (cell.zone) {
    case 'R_LOW': {
      const acc = clamp((0.55 * job + 0.35 * market + 0.15 * freight) * 2.2, 0, 1);
      // あまりに都心超高地価になると低密度住宅は割に合わなくなる
      const priceFit = landValue > 400000 ? clamp(1 - (landValue - 400000) / 1600000, 0.35, 1) : 1;
      return clamp(acc * buildable * envOk * priceFit, 0, 1);
    }
    case 'R_HIGH': {
      const acc = clamp((0.6 * job + 0.4 * market) * 2.0 * railBonus, 0, 1);
      // 高密度住宅は一定の地価・駅アクセスの裏付けがあると大きく育つ
      const lvFactor = clamp((landValue - 20000) / 140000, 0.18, 1);
      return clamp(acc * lvFactor * buildable * envOk, 0, 1);
    }
    case 'C_LOW': {
      const acc = clamp((0.7 * market + 0.3 * job) * 2.2, 0, 1);
      return clamp(acc * buildable * (1 - pollution * 0.5), 0, 1);
    }
    case 'C_HIGH': {
      const acc = clamp((0.65 * market + 0.35 * job) * 2.0 * railBonus, 0, 1);
      const lvFactor = clamp((landValue - 35000) / 200000, 0.15, 1);
      return clamp(acc * lvFactor * buildable * (1 - pollution * 0.5), 0, 1);
    }
    case 'O_HIGH': {
      const acc = clamp((0.5 * job + 0.4 * market + 0.1 * freight) * 2.1 * (nearestRailNode ? 1.25 : 0.7), 0, 1);
      const lvFactor = clamp((landValue - 40000) / 220000, 0.15, 1);
      return clamp(acc * lvFactor * buildable * (1 - pollution * 0.3), 0, 1);
    }
    case 'I_LIGHT': {
      const acc = clamp((0.65 * freight + 0.35 * job) * 2.2, 0, 1);
      const priceFit = landValue > 250000 ? clamp(1 - (landValue - 250000) / 800000, 0.3, 1) : 1;
      return clamp(acc * buildable * priceFit, 0, 1);
    }
    case 'I_HEAVY': {
      const acc = clamp((0.85 * freight + 0.15 * job) * 2.3, 0, 1);
      const flatPref = Math.pow(buildable, 1.5);
      const priceFit = landValue > 180000 ? clamp(1 - (landValue - 180000) / 600000, 0.2, 1) : 1;
      return clamp(acc * flatPref * priceFit, 0, 1);
    }
    case 'A': {
      const acc = clamp(0.35 + 0.65 * (0.6 * freight + 0.4 * market) * 1.8, 0, 1);
      const priceFit = landValue > 90000 ? clamp(1 - (landValue - 90000) / 250000, 0.15, 1) : 1;
      return clamp(acc * buildable * priceFit, 0, 1);
    }
    default:
      return 0;
  }
}

export function createLandUseStepper(world, accessInfo, { freezeDev = false, calibrateEquilibrium = false, satisfaction = null, policy = null } = {}) {
  const { mesh } = world;
  const budgetBoost = policy ? ((policy.budget ?? 100) - 100) / 100 : 0;
  const flags = policy?.flags || {};
  const pollMult = flags.green ? 0.6 : 1;
  const todOn = !!flags.tod;

  const BASE_LAND_VALUE = 15000; // 円/m²
  const utilGrowth = world.utilities ? world.utilities.growthMult : 1;
  const utilByArea = world.utilities?.byArea || null;
  const hasBuildings = !!(world.buildings && world.buildings.size > 0);
  const hasDistricts = !!(world.districts && world.districts.cells?.size > 0);
  const hasStreets = !!world.streets;
  const chain = world.industryChain;
  const policyTax = policy?.tax || null;
  const feederTag = accessInfo.feederTag || 0;

  let tazCtx = null;
  let tazTag = 0;
  let ctxByInt = null;
  let demand = null;
  let hasRailModules = false;
  let cellIter = null;
  let phase = 0; // 0: tazCtx, 1: demand+setup, 2: cells
  let finished = false;
  let result = null;

  function stepChunk(budgetMs = Infinity) {
    if (finished) return { done: true, result };
    const t0 = budgetMs < Infinity && typeof performance !== 'undefined' ? performance.now() : 0;
    if (phase === 0) {
      tazCtx = computeTazContext(accessInfo.tazMap);
      tazTag = tazCtx._tag;
      ctxByInt = tazCtx._byInt;
      phase = 1;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }
    if (phase === 1) {
      demand = computeDemand(world);
      if (Number.isFinite(satisfaction)) {
        demand.R = clamp(demand.R + (satisfaction - 0.6) * 0.45, -1, 1);
      }
      if (policy?.tax) {
        for (const g of ['R', 'C', 'O', 'I']) {
          const r = policy.tax[g];
          if (Number.isFinite(r)) demand[g] = clamp(demand[g] - (r - 10) * 0.035, -1, 1);
        }
      }
      if (flags.green) demand.I = clamp(demand.I - 0.08, -1, 1);
      if (flags.nocar) demand.C = clamp(demand.C - 0.03, -1, 1);
      if (world.graph) {
        for (const n of world.graph.nodes.values()) {
          if (n.modules?.length) { hasRailModules = true; break; }
        }
      }
      cellIter = mesh.cells.values();
      result = { demand, tazCtx };
      phase = 2;
      if (budgetMs < Infinity && performance.now() - t0 >= budgetMs) return { done: false, result: null };
    }
    let processed = 0;
    while (true) {
      const nxt = cellIter.next();
      if (nxt.done) {
        finished = true;
        return { done: true, result };
      }
      const cell = nxt.value;
      const zone = cell.zone;
      if (!zone) continue;
      const zDef = MESH_ZONES[zone];
      if (!zDef) continue;
      const group = zDef.group;

    const ctx = ctxByInt.get(tazIntKey(cell.gx >> 2, cell.gy >> 2)) || EMPTY_CTX;
    cell._tazCtx = ctx;
    cell._tazCtxTag = tazTag;

    const t = cell.terrain;
    const buildable = t ? (t.isWater ? 0 : t.buildable) : 1;
    const waterfront = t ? t.waterfront : 0;

    // 特別建物・ランドマークの周辺効果（公園の公害緩和・病院の住宅成長・庁舎/タワーの地価向上）
    const bFx = hasBuildings ? world.buildings.evaluateForCell(cell) : null;
    // 地区ポリシー（税率の上下・高さ制限・大型車通行禁止・公害規制）
    const dp = hasDistricts ? world.districts.policyAt(cell.gx, cell.gy) : null;
    const dPoll = dp?.pollution ? 0.6 : 1;
    // 沿道の街路樹・防音壁などで公害が減る（D5）
    const forestNear = cell.forestNear || 0;
    const effPollution = clamp(((ctx.pollution || 0) * pollMult + (bFx ? bFx.pollutionDelta : 0)) * dPoll - (dp?.noTrucks ? 0.05 : 0) + (cell.roadPoll || 0) - (forestNear > 0 ? forestPollutionRelief(forestNear) : 0), 0, 0.8);
    // 駅前高度利用：駅勢圏の住宅・商業・オフィスを高密度化
    const accObj = cell.access;
    const hasRail = !!accObj.nearestRailNode;
    const isPollSensitive = group === 'R' || group === 'C' || group === 'O';
    const todMult = todOn && hasRail && isPollSensitive ? 1.12 : 1;

    // 1. 地価計算（円/m²）
    const accMult = 1 + 14 * accObj.job + 12 * accObj.market + 4 * accObj.freight;
    const aggMult = 1 + 18 * ctx.agg;
    const terrainMult = (0.45 + 0.55 * buildable) * (1 + 0.25 * waterfront);
    const railPrem = hasRail ? 1.25 : 1.0;
    // 駅ビルのある駅の勢圏は地価が上がる
    let railModBoost = 0;
    if (hasRailModules && hasRail) {
      const rn = (feederTag && cell._fTag === feederTag) ? cell._feeder?.nearestRailObj : world.graph?.getNode(accObj.nearestRailNode);
      if (rn?.modules?.length) railModBoost = moduleLvBoost(rn);
    }
    const bldLvMult = 1 + (bFx ? bFx.landValueBoost : 0) + railModBoost;
    const cong = cell.congestion || 0;
    const pen = clamp(0.22 * cong + (isPollSensitive ? effPollution : 0), 0, 0.5);

    const rawLV = BASE_LAND_VALUE * accMult * aggMult * terrainMult * railPrem * bldLvMult * (1 - pen) * (todMult > 1 ? 1.08 : 1) * (dp?.height ? 1.06 : 1) * (1 + (cell.roadLv || 0) + (forestNear > 0 ? forestLvBoost(forestNear) : 0));
    cell.landValue = clamp(Math.round(Number.isFinite(rawLV) ? rawLV : BASE_LAND_VALUE), 5000, 15000000);

    // 1.5 住民満足度（通勤・渋滞・環境・公共サービス・鉄道利便）
    const parts = cell.happyParts || (cell.happyParts = { commute: 0, traffic: 0, environment: 0, services: 0, transit: 0 });
    parts.commute = clamp(0.2 + 1.3 * accObj.job, 0, 1);
    parts.traffic = clamp(1 - cong * 0.9 + (dp?.noTrucks ? 0.08 : 0), 0, 1);
    parts.environment = clamp(1 - effPollution * 1.7, 0, 1);
    // 公共サービス（医療・教育・消防・警察）の到達圏・定員によるカバー率が中心。予算と周辺の文化施設が少し上乗せ
    const svcCov = effectiveCoverage(cell);
    parts.services = clamp(0.1 + 0.8 * svcCov + budgetBoost * 0.3 + (bFx ? Math.max(0, bFx.landValueBoost) * 0.3 - Math.max(0, bFx.pollutionDelta) : 0), 0, 1);
    parts.transit = hasRail ? 0.92 : (accObj.nearestRoadNode ? 0.5 : 0.3);
    cell.happy = clamp(
      (parts.commute * 0.28 + parts.traffic * 0.18 + parts.environment * 0.2 + parts.services * 0.12 + parts.transit * 0.12) / 0.9,
      0,
      1,
    );

    // 2. セル連続成長（dev: 0..1）
    if (!freezeDev || calibrateEquilibrium) {
      const d = clamp((demand[group] ?? 0) - (dp?.tax || 0) * 0.035, -1, 1);
      const suit = zoneSuitability(cell, zDef, cell.landValue, isPollSensitive ? effPollution : 0);
      // 自律街路が届いたセル（または既に市街化され生活道路密度が育っているセル）ほど素早く維持・開発される
      const effectiveStreet = Math.max(cell.streetReach || 0, Math.min(1, (cell.localRoadDensity || 0) * 1.15));
      const streetFactor = (!hasStreets || group === 'A')
        ? 1.0
        : (0.32 + 0.68 * effectiveStreet);
      const bldGrowthMult = 1 + (bFx ? bFx.growthBoost : 0);
      // 住宅は満足度の低い地区ほど育ちにくい
      const happyMult = group === 'R' ? 0.78 + 0.4 * cell.happy : 1;
      // サービスが足りない街は高密度化できない（住宅・商業・オフィス）
      let svcCap = isPollSensitive ? (0.45 + 0.55 * svcCov) : 1;
      if (dp?.height && svcCap > 0.55) svcCap = 0.55;
      // 工業：大型車通行禁止・公害規制のある地区は立地しにくい
      if (group === 'I') svcCap *= (dp?.noTrucks ? 0.8 : 1) * (dp?.pollution ? 0.9 : 1);
      const targetDev = clamp(suit * (0.55 + 0.45 * (d > 0 ? d : 0)) * (0.65 + 0.35 * streetFactor) * bldGrowthMult * happyMult, 0, svcCap);

      if (calibrateEquilibrium) {
        // プリセット初期状態の平衡キャリブレーション：実地形・到達度に応じた持続可能上限へ揃える
        const cap = targetDev > 0.08 ? Math.max(0.12, targetDev * 0.96) : targetDev;
        if (cell.dev > cap) cell.dev = cap;
        cell.distress = 0;
        cell.bst = 0;
      } else {
        // 建物の段階と衰退（税が高すぎる・サービス不足で 警告 → 空き家 → 廃墟）
        const taxRate = (policyTax?.[group] ?? 10) + (dp?.tax || 0);
        const bst = stepBuildingLevel(cell, group, taxRate);

        if (bst >= 3) {
          // 廃墟：誰も住まず、建物は少しずつ朽ちる
          cell.dev = clamp(cell.dev * 0.99, 0, 1);
        } else if (d >= -0.25) {
          if (targetDev > cell.dev && bst < 2) {
            // ライフラインが足りないと新規開発が止まる（全国モードはエリア別の需給を適用）
            const cellUtilGrowth = utilByArea && cell._areaId
              ? (utilByArea[cell._areaId]?.growthMult ?? utilGrowth)
              : utilGrowth;
            // 産業チェーン（D3）：原料が集まる工場・加工先のある農林水産業ほど育ちやすい
            const chainGrowth = group === 'I' ? chainIndustryMult(chain, cell)
              : group === 'A' ? chainPrimaryMult(chain, cell) : 1;
            const rate = (0.045 + 0.085 * (d > 0 ? d : 0)) * streetFactor * (1 + (bFx ? bFx.growthBoost * 0.5 : 0)) * cellUtilGrowth * chainGrowth;
            cell.dev = clamp(cell.dev + (targetDev - cell.dev) * rate, 0, 1);
          } else {
            // 目標が現在開発度より低い場合は緩やかに調整
            cell.dev = clamp(cell.dev + (targetDev - cell.dev) * 0.02, 0, 1);
          }
        } else {
          cell.dev = clamp(cell.dev * 0.985, 0, 1);
        }
      }
    }

    // 3. 人口・従業者・自動生活道路密度を更新
    const dev = cell.dev;
    const occ = occupancyOf(cell);
    const devOcc = dev * occ;
    const devTodOcc = devOcc * todMult;
    const j = cell.jobs;
    const maxJ = zDef.maxJobs;
    cell.pop = zDef.maxPop ? Math.round(zDef.maxPop * devTodOcc) : 0;
    const jc = maxJ.commercial ? Math.round(maxJ.commercial * devTodOcc) : 0;
    const jo = maxJ.office ? Math.round(maxJ.office * devTodOcc) : 0;
    const ji = maxJ.industry ? Math.round(maxJ.industry * devOcc) : 0;
    const ja = maxJ.agriculture ? Math.round(maxJ.agriculture * dev) : 0;
    j.commercial = jc;
    j.office = jo;
    j.industry = ji;
    j.agriculture = ja;

    cell.localRoadDensity = group === 'A'
      ? clamp(dev * 0.25, 0, 1)
      : (dev <= 0 ? 0 : dev >= 1 ? 1 : Math.pow(dev, 0.72));

    // 暫定の昼間人口（#10 で交通・通勤モデルと統合して精緻化）
    cell.dayPop = Math.round(cell.pop * 0.45 + (jc + jo + ji + ja) * 1.15);
    processed++;
    if (budgetMs < Infinity && (processed & 1023) === 0 && performance.now() - t0 >= budgetMs) {
      return { done: false, result: null };
    }
    }
  }

  return { stepChunk };
}

export function stepLandUse(world, accessInfo, opts = {}) {
  return createLandUseStepper(world, accessInfo, opts).stepChunk(Infinity).result;
}
