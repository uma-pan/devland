// 自治体（自作の新しい市＆既存市区町村）の詳細「市勢要覧」プロファイルと全国順位・ライバル都市比較
import { CELL_KM, INFRA_EDGES, INFRA_NODES, MESH_ZONES, START_YEAR } from '../config/constants.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { aggregateAdminStats, resolveAdminAt } from '../config/places.js';
import { SERVICE_IDS } from '../model/services.js';
import { llToGrid, gridCenterLL, totalJobs } from '../model/grid.js';

const CELL_AREA_KM2 = CELL_KM * CELL_KM;

// 日本の地方自治法をベースにした都市格付け
export const CITY_TIERS = [
  { min: 500000, label: '政令指定都市級', icon: '👑', nextMin: null, nextLabel: null },
  { min: 200000, label: '中核市級',       icon: '🏙️', nextMin: 500000, nextLabel: '政令指定都市級' },
  { min: 100000, label: '特例市級',       icon: '🏢', nextMin: 200000, nextLabel: '中核市級' },
  { min: 50000,  label: '市',             icon: '🏛️', nextMin: 100000, nextLabel: '特例市級' },
  { min: 10000,  label: '町',             icon: '🏘️', nextMin: 50000,  nextLabel: '市' },
  { min: 0,      label: '村・開拓地',     icon: '🌱', nextMin: 10000,  nextLabel: '町' },
];

export function cityTierForPop(pop) {
  const p = Math.max(0, Math.round(pop || 0));
  return CITY_TIERS.find((t) => p >= t.min) || CITY_TIERS[CITY_TIERS.length - 1];
}

// 配列内の順位（1始まり）と前後ライバル都市を求める
function computeRank(list, key, metricFn) {
  if (!list.length) return { rank: 0, total: 0, above: null, below: null };
  const sorted = [...list].sort((a, b) => metricFn(b) - metricFn(a) || b.pop - a.pop || a.name.localeCompare(b.name));
  const idx = sorted.findIndex((x) => x.key === key);
  if (idx < 0) return { rank: 0, total: sorted.length, above: null, below: null };
  const above = idx > 0 ? { key: sorted[idx - 1].key, name: sorted[idx - 1].name, pref: sorted[idx - 1].pref, value: metricFn(sorted[idx - 1]), rank: idx } : null;
  const below = idx + 1 < sorted.length ? { key: sorted[idx + 1].key, name: sorted[idx + 1].name, pref: sorted[idx + 1].pref, value: metricFn(sorted[idx + 1]), rank: idx + 2 } : null;
  return { rank: idx + 1, total: sorted.length, above, below };
}

/**
 * 任意の自治体（自作市 "D:d1" または既存市区町村 "北海道:札幌市"）の詳細市勢要覧を算出する
 */
export function buildCityProfile(game, cityKey, { startYear = START_YEAR } = {}) {
  if (!game?.world || !cityKey) return null;
  const { mesh, graph, buildings, districts } = game.world;
  const isCustom = String(cityKey).startsWith('D:');
  const districtId = isCustom ? String(cityKey).slice(2) : null;
  const district = districtId ? districts?.get?.(districtId) || null : null;
  if (isCustom && !district) return null;

  const { municipalities } = aggregateAdminStats(mesh, graph, game.world.originMode, districts);
  let entry = municipalities.find((m) => m.key === cityKey) || null;

  // セルを1つも塗っていない直後の自作市でもプロファイルを返せるようにする
  if (!entry && isCustom && district) {
    entry = {
      key: cityKey,
      name: district.name,
      pref: '未指定',
      isCustom: true,
      districtId: district.id,
      color: district.color,
      pop: 0,
      dayPop: 0,
      jobs: 0,
      gdp: 0,
      gdpPerCapita: 0,
      cells: 0,
      territoryCells: 0,
      areaKm2: 0,
      density: 0,
      facilities: 0,
      avgLandValue: 0,
      trips: 0,
      railShare: 0,
      railStars: 0,
      centerLL: null,
    };
  }
  if (!entry) return null;

  // 全国順位＆県内順位
  const inPref = municipalities.filter((m) => m.pref === entry.pref);
  const ranks = {
    pop: computeRank(municipalities, cityKey, (m) => m.pop),
    prefPop: computeRank(inPref, cityKey, (m) => m.pop),
    dayPop: computeRank(municipalities, cityKey, (m) => m.dayPop),
    gdp: computeRank(municipalities, cityKey, (m) => m.gdp),
    gdpPerCapita: computeRank(municipalities.filter((m) => m.pop > 0 || m.key === cityKey), cityKey, (m) => m.gdpPerCapita),
    jobs: computeRank(municipalities, cityKey, (m) => m.jobs),
    landValue: computeRank(municipalities.filter((m) => m.avgLandValue > 0 || m.key === cityKey), cityKey, (m) => m.avgLandValue),
    density: computeRank(municipalities.filter((m) => m.areaKm2 > 0 || m.key === cityKey), cityKey, (m) => m.density),
    railShare: computeRank(municipalities.filter((m) => m.trips > 0 || m.key === cityKey), cityKey, (m) => m.railShare),
  };

  // 詳細集計（対象市のセルだけを対象に精密集計）
  const jobsBySector = { office: 0, commercial: 0, industry: 0, agriculture: 0 };
  const zoneCounts = {};
  const blvCounts = [0, 0, 0, 0, 0, 0]; // index 1..5
  let vacantCells = 0, ruinCells = 0, devSum = 0, zonedCells = 0, maxLandValue = 0, maxBlv = 0;
  let happyW = 0, happyPop = 0, commW = 0, trafW = 0, envW = 0;
  let svcW = 0, svcPartsW = Object.fromEntries(SERVICE_IDS.map((k) => [k, 0]));
  let ageChildW = 0, ageWorkW = 0, ageEldW = 0, collegeW = 0, agePop = 0;
  let estTax = 0;
  const taxRates = game.policy?.tax || { R: 10, C: 10, O: 10, I: 10 };
  const dTaxAdj = district?.policy?.tax || 0;

  const visitCell = (cell) => {
    if (!cell || !cell.zone) return;
    zonedCells++;
    devSum += cell.dev || 0;
    zoneCounts[cell.zone] = (zoneCounts[cell.zone] || 0) + 1;
    const lv = cell.landValue || 0;
    if (lv > maxLandValue) maxLandValue = lv;

    jobsBySector.office += cell.jobs?.office || 0;
    jobsBySector.commercial += cell.jobs?.commercial || 0;
    jobsBySector.industry += cell.jobs?.industry || 0;
    jobsBySector.agriculture += cell.jobs?.agriculture || 0;

    if (cell.zone !== 'A' && (cell.dev || 0) > 0.04) {
      const lvIdx = Math.max(1, Math.min(5, Math.round(cell.blv || 1)));
      blvCounts[lvIdx]++;
      if (lvIdx > maxBlv) maxBlv = lvIdx;
      if (cell.bst === 2) vacantCells++;
      else if (cell.bst === 3) ruinCells++;
    }

    const pop = cell.pop || 0;
    if (pop > 0) {
      if (Number.isFinite(cell.happy)) {
        happyW += cell.happy * pop;
        happyPop += pop;
        commW += (cell.happyParts?.commute ?? 0) * pop;
        trafW += (cell.happyParts?.traffic ?? 0) * pop;
        envW += (cell.happyParts?.environment ?? 0) * pop;
        svcW += (cell.svcCov || 0) * pop;
        if (cell.svc) {
          for (const sid of SERVICE_IDS) svcPartsW[sid] += (cell.svc[sid] || 0) * pop;
        }
      }
      if (cell.ageMix) {
        ageChildW += (cell.ageMix.child || 0) * pop;
        ageWorkW += (cell.ageMix.working || 0) * pop;
        ageEldW += (cell.ageMix.elderly || 0) * pop;
        collegeW += (cell.college || 0) * pop;
        agePop += pop;
      }
    }

    // 簡易市税寄与（GDP ベースに用途別税率を適用）
    const zk = cell.zone[0];
    const r = Math.max(0, ((taxRates[zk] ?? 10) + dTaxAdj) / 100);
    estTax += (cell.gdp || 0) * r * 0.14;
  };

  let territoryCells = 0;
  let cellKeySet = null;
  if (isCustom && districts) {
    cellKeySet = new Set();
    for (const [k, id] of districts.cells) {
      if (id !== districtId) continue;
      territoryCells++;
      cellKeySet.add(k);
      const cell = mesh.cells.get(k);
      if (cell) visitCell(cell);
    }
  } else {
    const hasDistricts = !!(districts && districts.size > 0 && districts.cells?.size > 0);
    for (const cell of mesh.cells.values()) {
      if (!cell.zone) continue;
      if (hasDistricts && districts.cells.has(cell.key)) continue;
      const a = cell._admin || (cell._admin = resolveAdminAt(cell.ll[0], cell.ll[1]));
      if (`${a.pref}:${a.muni}` !== cityKey) continue;
      territoryCells++;
      visitCell(cell);
    }
  }

  const belongsLL = (ll) => {
    if (isCustom) {
      const [gx, gy] = llToGrid(ll[0], ll[1]);
      return cellKeySet ? cellKeySet.has(`${gx},${gy}`) : false;
    }
    const [gx, gy] = llToGrid(ll[0], ll[1]);
    if (districts?.cells?.has(`${gx},${gy}`)) return false;
    const a = resolveAdminAt(ll[0], ll[1]);
    return `${a.pref}:${a.muni}` === cityKey;
  };

  // 市内の駅・IC・港・空港、路線延長、特別建物
  const stations = [];
  let roadKm = 0, highwayKm = 0, railKm = 0, shinkansenKm = 0;
  if (graph?.nodes) {
    for (const n of graph.nodes.values()) {
      if (!INFRA_NODES[n.kind]?.isFacility) continue;
      if (!belongsLL(n.ll)) continue;
      stations.push({
        id: n.id,
        kind: n.kind,
        name: n.name || INFRA_NODES[n.kind].name,
        ridership: Math.round(n.ridership || 0),
        congestion: n.congestion || 0,
        ll: n.ll,
      });
    }
    stations.sort((a, b) => b.ridership - a.ridership);
  }
  if (graph?.edges) {
    for (const e of graph.edges.values()) {
      const mid = e.path?.[Math.floor(e.path.length / 2)];
      if (!mid || !belongsLL(mid)) continue;
      const def = INFRA_EDGES[e.kind];
      if (e.kind === 'shinkansen') shinkansenKm += e.lengthKm || 0;
      else if (def?.mode === 'rail') railKm += e.lengthKm || 0;
      else if (def?.mode === 'road') {
        if (def.directAccess) roadKm += e.lengthKm || 0;
        else highwayKm += e.lengthKm || 0;
      }
    }
  }
  const specialBuildings = [];
  if (buildings) {
    for (const b of buildings.all()) {
      if (!belongsLL(b.ll)) continue;
      specialBuildings.push({
        id: b.id,
        kind: b.kind,
        name: b.name || SPECIAL_BUILDINGS[b.kind]?.name || b.kind,
        kindName: SPECIAL_BUILDINGS[b.kind]?.name || b.kind,
        ll: b.ll,
      });
    }
  }

  const areaKm2 = territoryCells * CELL_AREA_KM2;
  const zonedAreaKm2 = zonedCells * CELL_AREA_KM2;
  const unzonedCells = Math.max(0, territoryCells - zonedCells);
  const tier = cityTierForPop(entry.pop);
  const dayRatio = entry.pop > 10 ? entry.dayPop / entry.pop : (entry.dayPop > 10 ? 2.5 : null);
  const foundedLabel = district?.foundedMonth != null
    ? `${startYear + Math.floor(district.foundedMonth / 12)}年${(district.foundedMonth % 12) + 1}月`
    : null;

  // 用途地域構成（住/商/業/工/農/未指定）
  const landMix = {
    R: (zoneCounts.R_LOW || 0) + (zoneCounts.R_HIGH || 0),
    C: (zoneCounts.C_LOW || 0) + (zoneCounts.C_HIGH || 0),
    O: zoneCounts.O_HIGH || 0,
    I: (zoneCounts.I_LIGHT || 0) + (zoneCounts.I_HEAVY || 0),
    A: zoneCounts.A || 0,
    U: unzonedCells,
  };

  const centerLL = entry.centerLL || (district ? districts.centroidLL(district.id, gridCenterLL) : null);

  return {
    key: cityKey,
    isCustom,
    districtId,
    district,
    name: entry.name,
    pref: entry.pref,
    color: entry.color,
    foundedLabel,
    tier,
    centerLL,
    territoryCells,
    zonedCells,
    unzonedCells,
    areaKm2,
    zonedAreaKm2,
    avgDev: zonedCells > 0 ? devSum / zonedCells : 0,
    pop: entry.pop,
    dayPop: entry.dayPop,
    dayRatio,
    density: areaKm2 > 0 ? Math.round(entry.pop / areaKm2) : 0,
    jobs: entry.jobs,
    jobsBySector: {
      office: Math.round(jobsBySector.office),
      commercial: Math.round(jobsBySector.commercial),
      industry: Math.round(jobsBySector.industry),
      agriculture: Math.round(jobsBySector.agriculture),
    },
    gdp: entry.gdp,
    gdpPerCapita: entry.gdpPerCapita,
    estTax: Math.round(estTax),
    avgLandValue: entry.avgLandValue,
    maxLandValue: Math.round(maxLandValue),
    landMix,
    blvCounts,
    maxBlv,
    vacantCells,
    ruinCells,
    happy: happyPop > 0 ? happyW / happyPop : null,
    happyParts: happyPop > 0 ? { commute: commW / happyPop, traffic: trafW / happyPop, environment: envW / happyPop } : null,
    svcCov: happyPop > 0 ? svcW / happyPop : null,
    svcParts: happyPop > 0 ? Object.fromEntries(SERVICE_IDS.map((k) => [k, svcPartsW[k] / happyPop])) : null,
    ageMix: agePop > 0 ? { child: ageChildW / agePop, working: ageWorkW / agePop, elderly: ageEldW / agePop } : null,
    college: agePop > 0 ? collegeW / agePop : null,
    trips: entry.trips,
    railShare: entry.railShare,
    railStars: entry.railStars,
    infra: { roadKm, highwayKm, railKm, shinkansenKm },
    stations,
    specialBuildings,
    ranks,
  };
}
