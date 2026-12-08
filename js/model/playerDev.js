// プレイヤー自身が更地を開拓・建設した成果の自動トラッキング＆集計
// 現代日本2026（全国22万セル・1億人超）でも、自分の開拓分だけを O(開拓数) で瞬時に切り出して集計する
import { CELL_KM, INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { resolveAdminAt } from '../config/places.js';
import { totalJobs } from './grid.js';

const CELL_AREA_KM2 = CELL_KM * CELL_KM;

export function createPlayerDev() {
  return {
    // key ("gx,gy") -> { gx, gy, m: 開発開始月, basePop: 開発前人口, baseLv: 開発前地価 }
    cells: new Map(),
    nodes: new Set(),
    edges: new Set(),
    buildings: new Set(),
    lines: new Set(),
  };
}

export function ensurePlayerDev(game) {
  if (!game) return null;
  if (!game.playerDev || !(game.playerDev.cells instanceof Map)) {
    game.playerDev = createPlayerDev();
  }
  return game.playerDev;
}

export function recordPlayerCell(game, gx, gy, { prevPop = 0, prevLv = 0, removed = false } = {}) {
  const pd = ensurePlayerDev(game);
  if (!pd) return;
  const key = `${gx},${gy}`;
  const cell = game.world?.mesh?.get?.(gx, gy) || null;
  if (removed) {
    pd.cells.delete(key);
    if (cell) {
      cell._pBuilt = false;
      cell._pBasePop = 0;
    }
    return;
  }
  if (!pd.cells.has(key)) {
    pd.cells.set(key, {
      gx,
      gy,
      m: game.monthIndex || 0,
      basePop: Math.max(0, Math.round(prevPop || 0)),
      baseLv: Math.max(0, Math.round(prevLv || 0)),
    });
  }
  if (cell) {
    const rec = pd.cells.get(key);
    cell._pBuilt = true;
    cell._pBasePop = rec.basePop;
  }
}

export function recordPlayerBuilding(game, id, { removed = false } = {}) {
  const pd = ensurePlayerDev(game);
  if (!pd || !id) return;
  if (removed) pd.buildings.delete(id);
  else pd.buildings.add(id);
}

export function recordPlayerLine(game, id, { removed = false } = {}) {
  const pd = ensurePlayerDev(game);
  if (!pd || !id) return;
  if (removed) pd.lines.delete(id);
  else pd.lines.add(id);
}

// commitGraphAction 前後のシリアライズ差分から、プレイヤーが新設したエッジ・施設ノードを抽出・記録する
export function computeGraphAddedIds(before, after) {
  const beforeEdgeIds = new Set((before?.edges || []).map((e) => e.id));
  const beforeFacIds = new Set(
    (before?.nodes || []).filter((n) => INFRA_NODES[n.kind]?.isFacility).map((n) => n.id),
  );
  const addedEdges = [];
  for (const e of after?.edges || []) {
    if (!beforeEdgeIds.has(e.id)) addedEdges.push(e.id);
  }
  const addedNodes = [];
  for (const n of after?.nodes || []) {
    if (INFRA_NODES[n.kind]?.isFacility && !beforeFacIds.has(n.id)) addedNodes.push(n.id);
  }
  return { addedEdges, addedNodes };
}

export function applyPlayerGraphDelta(game, delta, { undo = false } = {}) {
  const pd = ensurePlayerDev(game);
  if (!pd || !delta) return;
  for (const id of delta.addedEdges || []) {
    if (undo) pd.edges.delete(id);
    else pd.edges.add(id);
  }
  for (const id of delta.addedNodes || []) {
    if (undo) pd.nodes.delete(id);
    else pd.nodes.add(id);
  }
}

// ロード後・復元後に mesh の各セルへ _pBuilt / _pBasePop マークを高速反映する
export function syncPlayerDevMarks(game) {
  const pd = ensurePlayerDev(game);
  const mesh = game?.world?.mesh;
  if (!pd || !mesh) return;
  for (const [key, rec] of pd.cells) {
    const cell = mesh.get(rec.gx, rec.gy);
    if (!cell || !cell.zone) {
      pd.cells.delete(key);
      continue;
    }
    cell._pBuilt = true;
    cell._pBasePop = rec.basePop || 0;
  }
}

export function serializePlayerDev(pd) {
  if (!pd || !(pd.cells instanceof Map)) return undefined;
  if (!pd.cells.size && !pd.nodes.size && !pd.edges.size && !pd.buildings.size && !pd.lines.size) {
    return undefined;
  }
  const c = [];
  for (const rec of pd.cells.values()) {
    c.push(rec.gx, rec.gy, rec.m || 0, rec.basePop || 0, rec.baseLv || 0);
  }
  return {
    c,
    n: [...pd.nodes],
    e: [...pd.edges],
    b: [...pd.buildings],
    l: [...pd.lines],
  };
}

export function deserializePlayerDev(raw) {
  const pd = createPlayerDev();
  if (!raw || typeof raw !== 'object') return pd;
  const c = raw.c;
  if (Array.isArray(c)) {
    for (let i = 0; i + 4 < c.length; i += 5) {
      const gx = Number(c[i]), gy = Number(c[i + 1]);
      if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue;
      pd.cells.set(`${gx},${gy}`, {
        gx,
        gy,
        m: Number(c[i + 2]) || 0,
        basePop: Math.max(0, Number(c[i + 3]) || 0),
        baseLv: Math.max(0, Number(c[i + 4]) || 0),
      });
    }
  }
  if (Array.isArray(raw.n)) for (const id of raw.n) if (typeof id === 'string') pd.nodes.add(id);
  if (Array.isArray(raw.e)) for (const id of raw.e) if (typeof id === 'string') pd.edges.add(id);
  if (Array.isArray(raw.b)) for (const id of raw.b) if (typeof id === 'string') pd.buildings.add(id);
  if (Array.isArray(raw.l)) for (const id of raw.l) if (typeof id === 'string') pd.lines.add(id);
  return pd;
}

// プレイヤーが開拓・建設した成果を O(開拓数) で集計
export function summarizePlayerDev(game, { startYear = 2026 } = {}) {
  const pd = game?.playerDev;
  const empty = {
    hasAny: false,
    totals: {
      cells: 0, areaKm2: 0, developedCells: 0,
      pop: 0, basePop: 0, popDelta: 0, dayPop: 0, jobs: 0, gdp: 0,
      avgLandValue: 0, avgDev: 0, maxBlv: 0,
      roadKm: 0, railKm: 0, nodeCount: 0, nodeRidership: 0,
      buildingCount: 0, lineCount: 0, lineRiders: 0, lineProfit: 0,
    },
    areas: [],
    nodes: [],
    lines: [],
  };
  if (!pd || !game?.world) return empty;
  const { mesh, graph, buildings, transit, districts } = game.world;

  const totals = { ...empty.totals };
  const areaMap = new Map();
  let lvSum = 0, devSum = 0;

  for (const [key, rec] of pd.cells) {
    const cell = mesh.get(rec.gx, rec.gy);
    if (!cell || !cell.zone) continue;
    const pop = cell.pop || 0;
    const basePop = rec.basePop || 0;
    const popDelta = pop - basePop;
    const dayPop = cell.dayPop || 0;
    const jobs = totalJobs(cell);
    const gdp = cell.gdp || 0;
    const lv = cell.landValue || 0;
    const dev = cell.dev || 0;
    const blv = cell.blv || 1;

    totals.cells++;
    if (dev >= 0.1) totals.developedCells++;
    totals.pop += pop;
    totals.basePop += basePop;
    totals.popDelta += popDelta;
    totals.dayPop += dayPop;
    totals.jobs += jobs;
    totals.gdp += gdp;
    lvSum += lv;
    devSum += dev;
    if (blv > totals.maxBlv) totals.maxBlv = blv;

    // 地区（District）が塗られていれば地区単位、なければ市区町村単位で自動グルーピング
    const dist = districts?.at?.(rec.gx, rec.gy) || null;
    const admin = cell._admin || (cell._admin = resolveAdminAt(cell.ll[0], cell.ll[1]));
    const aKey = dist ? `D:${dist.id}` : `M:${admin.pref}:${admin.muniShort}`;
    let a = areaMap.get(aKey);
    if (!a) {
      a = {
        id: aKey,
        name: dist ? dist.name : admin.muniShort,
        pref: admin.pref,
        isDistrict: !!dist,
        color: dist ? dist.color : null,
        sinceMonth: rec.m || 0,
        cells: 0,
        pop: 0,
        basePop: 0,
        popDelta: 0,
        dayPop: 0,
        jobs: 0,
        gdp: 0,
        lvSum: 0,
        devSum: 0,
        maxBlv: 0,
        lonSum: 0,
        latSum: 0,
        nodeCount: 0,
        nodeRidership: 0,
      };
      areaMap.set(aKey, a);
    }
    if ((rec.m || 0) < a.sinceMonth) a.sinceMonth = rec.m || 0;
    a.cells++;
    a.pop += pop;
    a.basePop += basePop;
    a.popDelta += popDelta;
    a.dayPop += dayPop;
    a.jobs += jobs;
    a.gdp += gdp;
    a.lvSum += lv;
    a.devSum += dev;
    if (blv > a.maxBlv) a.maxBlv = blv;
    a.lonSum += cell.ll[0];
    a.latSum += cell.ll[1];
  }

  totals.areaKm2 = totals.cells * CELL_AREA_KM2;
  totals.avgLandValue = totals.cells > 0 ? lvSum / totals.cells : 0;
  totals.avgDev = totals.cells > 0 ? devSum / totals.cells : 0;

  // プレイヤーが敷設した道路・鉄道エッジ
  for (const id of pd.edges) {
    const e = graph.getEdge(id);
    if (!e) continue;
    const def = INFRA_EDGES[e.kind];
    if (def?.mode === 'rail') totals.railKm += e.lengthKm || 0;
    else if (def?.mode === 'road') totals.roadKm += e.lengthKm || 0;
  }

  // プレイヤーが建てた駅・IC・港・空港
  const nodeRows = [];
  for (const id of pd.nodes) {
    const n = graph.getNode(id);
    if (!n || !INFRA_NODES[n.kind]?.isFacility) continue;
    totals.nodeCount++;
    const rid = n.ridership || 0;
    totals.nodeRidership += rid;
    nodeRows.push({
      id: n.id,
      kind: n.kind,
      name: n.name || INFRA_NODES[n.kind].name,
      ridership: rid,
      congestion: n.congestion || 0,
      ll: n.ll,
    });
    // 同じ市区町村の開発エリアがあれば駅数・乗降を紐づけ
    const admin = resolveAdminAt(n.ll[0], n.ll[1]);
    const mKey = `M:${admin.pref}:${admin.muniShort}`;
    const area = areaMap.get(mKey);
    if (area) {
      area.nodeCount++;
      area.nodeRidership += rid;
    }
  }
  nodeRows.sort((a, b) => b.ridership - a.ridership);

  // プレイヤーが建てた特別建物
  if (buildings) {
    for (const id of pd.buildings) {
      if (buildings.get(id)) totals.buildingCount++;
    }
  }

  // プレイヤーが開業した系統
  const lineRows = [];
  const lineStatsById = new Map();
  for (const ls of game.lines || []) {
    if (ls.lineId) lineStatsById.set(ls.lineId, ls);
  }
  if (transit) {
    for (const id of pd.lines) {
      const l = transit.get(id);
      if (!l) continue;
      totals.lineCount++;
      const ls = lineStatsById.get(id);
      const riders = (ls?.riders ?? l.riders ?? 0) + (l.busRiders || 0) + (l.ferryRiders || 0);
      const profit = ls?.profit ?? l.profit ?? 0;
      totals.lineRiders += riders;
      totals.lineProfit += profit;
      const firstNode = l.stops?.length ? graph.getNode(l.stops[0]) : null;
      lineRows.push({
        id: l.id,
        name: l.name,
        color: l.color,
        mode: l.mode || 'rail',
        lengthKm: l.route?.lengthKm || 0,
        riders,
        profit,
        ll: firstNode?.ll || null,
      });
    }
  }
  lineRows.sort((a, b) => b.riders - a.riders || b.profit - a.profit);

  const areas = [...areaMap.values()].map((a) => ({
    id: a.id,
    name: a.name,
    pref: a.pref,
    isDistrict: a.isDistrict,
    color: a.color,
    sinceMonth: a.sinceMonth,
    sinceLabel: `${startYear + Math.floor(a.sinceMonth / 12)}年${(a.sinceMonth % 12) + 1}月`,
    cells: a.cells,
    areaKm2: a.cells * CELL_AREA_KM2,
    pop: a.pop,
    basePop: a.basePop,
    popDelta: a.popDelta,
    dayPop: a.dayPop,
    jobs: a.jobs,
    gdp: a.gdp,
    avgLandValue: a.cells ? a.lvSum / a.cells : 0,
    avgDev: a.cells ? a.devSum / a.cells : 0,
    maxBlv: a.maxBlv,
    nodeCount: a.nodeCount,
    nodeRidership: a.nodeRidership,
    centerLL: [a.lonSum / a.cells, a.latSum / a.cells],
  }));
  areas.sort((a, b) => b.popDelta - a.popDelta || b.gdp - a.gdp || b.cells - a.cells);

  const hasAny = totals.cells > 0 || totals.roadKm > 0 || totals.railKm > 0
    || totals.nodeCount > 0 || totals.buildingCount > 0 || totals.lineCount > 0;

  return { hasAny, totals, areas, nodes: nodeRows, lines: lineRows };
}
