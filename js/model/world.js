// 新ハイブリッドモデル（MeshGrid × InfraGraph）の統合 World コンテナと v3 シリアライズ
import { getRegion, DEFAULT_REGION_ID } from '../config/regions.js';
import { START_MONEY } from '../config/constants.js';
import { DIFFICULTIES, DEFAULT_DIFFICULTY } from '../config/progression.js';
import { sanitizeSnapshots } from '../sim/timelapse.js';
import { MeshGrid } from './grid.js';
import { InfraGraph } from './graph.js';
import { StreetNetwork } from './streets.js';
import { BuildingRegistry } from './buildings.js';
import { POLICY_IDS } from '../config/policies.js';
import { TransitLines, autoGenerateLines } from './lines.js';
import { passagesMaintPerYear } from './passages.js';
import { depotUpkeepPerYear } from './fleet.js';
import { freightYardUpkeepPerYear } from './freight.js';
import { flyoverUpkeepPerYear } from './operations.js';
import { extrasUpkeepPerYear } from './roadDetails.js';
import { nodeModulesUpkeepPerYear } from './modules.js';
import { Districts } from './districts.js';
import { createLandMods, serializeLandMods, deserializeLandMods } from './landMods.js';
import { createPlayerDev, serializePlayerDev, deserializePlayerDev, syncPlayerDevMarks } from './playerDev.js';

export const SAVE_VERSION = 5;

// セーブ形式の移行：MIGRATIONS[n] は vn → vn+1。新しい項目は既定値を入れて、旧セーブで従来どおり動くようにする
export const MIGRATIONS = {
  // v3 → v4：スロット・ファイル入出力の導入（中身は同じ。保存メタ情報の器を足す）
  3: (d) => ({ ...d, version: 4, meta: d.meta || null }),
  // v4 → v5：全国スケール向けカラム型セル圧縮＆LCC投影対応（旧配列セルもそのまま復元可能）
  4: (d) => ({ ...d, version: 5 }),
};

export function migrateSave(data) {
  if (!data || typeof data !== 'object') return null;
  let d = data;
  let v = Number(d.version);
  if (!Number.isFinite(v) || v < 3 || v > SAVE_VERSION) return null;
  while (v < SAVE_VERSION) {
    const fn = MIGRATIONS[v];
    if (!fn) return null;
    d = fn(d);
    v = Number(d.version);
  }
  return d;
}
export const SAVE_KEY = 'devland-v3';

export function createEmptyStats() {
  return {
    pop: 0,
    dayPop: 0,
    jobs: 0,
    jobsBySector: { commercial: 0, office: 0, industry: 0, agriculture: 0 },
    gdp: 0,
    gdpPerCapita: 0,
    gdpBySector: { primary: 0, secondary: 0, commercial: 0, office: 0, transport: 0 },
    tax: 0,
    upkeep: 0,
    transitRevenue: 0,
    railRevenue: 0,
    tollRevenue: 0,
    hubRevenue: 0,
    transitOpCost: 0,
    serviceCost: 0,
    debtService: 0,
    debt: 0,
    operatingIncome: 0,
    netIncome: 0,
    demand: { R: 0.6, C: 0.3, O: 0.25, I: 0.45, A: 0.2 },
    modeShare: { rail: 0, shinkansen: 0, road: 0, walk: 1 },
    passengerKm: { rail: 0, shinkansen: 0, road: 0, walk: 0 },
    totalTrips: 0,
  };
}

export function createWorld(region = getRegion(DEFAULT_REGION_ID)) {
  const mesh = new MeshGrid();
  const graph = new InfraGraph();
  const streets = new StreetNetwork();
  const buildings = new BuildingRegistry();
  const transit = new TransitLines();
  const districts = new Districts();
  for (const gw of region.gateways || []) {
    graph.addNode({
      id: gw.id,
      kind: gw.kind || 'port',
      ll: [gw.lon, gw.lat],
      name: gw.name,
      fixed: !!gw.fixed,
      description: gw.description || '',
    });
  }
  return createLandMods({ mesh, graph, streets, buildings, transit, districts });
}

// CS2 風の税率（%・標準10%）と行政サービス予算（%・標準100%）
export function createDefaultPolicy() {
  return { tax: { R: 10, C: 10, O: 10, I: 10 }, budget: 100, flags: {} };
}

export function sanitizePolicy(p) {
  const d = createDefaultPolicy();
  if (!p || typeof p !== 'object') return d;
  const clampN = (v, a, b, def) => (Number.isFinite(Number(v)) ? Math.max(a, Math.min(b, Number(v))) : def);
  for (const k of ['R', 'C', 'O', 'I']) d.tax[k] = clampN(p.tax?.[k], 0, 30, 10);
  d.budget = clampN(p.budget, 50, 150, 100);
  for (const id of POLICY_IDS) if (p.flags?.[id]) d.flags[id] = true;
  return d;
}

// 経営・進行状態（難易度・地方債・称号・実績・タイムラプス）の初期値
function createProgressState(difficulty = DEFAULT_DIFFICULTY) {
  return {
    difficulty: DIFFICULTIES[difficulty] ? difficulty : DEFAULT_DIFFICULTY,
    bonds: [],
    nextBondNum: 0,
    milestoneIdx: 0,
    achievements: {},
    achievementStreak: {},
    negativeMonths: 0,
    snapshots: [],
    satisfaction: null,
    lines: [],
    policy: createDefaultPolicy(),
  };
}

export function createGameState(region = getRegion(DEFAULT_REGION_ID), { difficulty = DEFAULT_DIFFICULTY } = {}) {
  const progress = createProgressState(difficulty);
  return {
    version: SAVE_VERSION,
    regionId: region.id,
    monthIndex: 0,
    money: DIFFICULTIES[progress.difficulty]?.startMoney ?? START_MONEY,
    world: createWorld(region),
    stats: createEmptyStats(),
    history: [],
    playerDev: createPlayerDev(),
    ...progress,
    fleetReady: true,
    ready: false,
  };
}

export function serializeGame(game) {
  return {
    version: SAVE_VERSION,
    regionId: game.regionId,
    monthIndex: game.monthIndex,
    money: Math.round(game.money),
    fleetReady: game.fleetReady ? true : undefined,
    graph: game.world.graph.serialize(),
    cells: game.world.mesh.serializeCompact(),
    streets: game.world.streets ? game.world.streets.serialize() : null,
    buildings: game.world.buildings ? game.world.buildings.serialize() : [],
    history: (game.history || []).slice(-240),
    difficulty: game.difficulty,
    bonds: (game.bonds || []).map((b) => ({ ...b })),
    nextBondNum: game.nextBondNum || 0,
    milestoneIdx: game.milestoneIdx || 0,
    achievements: game.achievements || {},
    achievementStreak: game.achievementStreak || {},
    negativeMonths: game.negativeMonths || 0,
    snapshots: game.snapshots || [],
    transit: game.world.transit ? game.world.transit.serialize() : null,
    districts: game.world.districts ? game.world.districts.serialize() : undefined,
    landMods: serializeLandMods(game.world),
    playerDev: serializePlayerDev(game.playerDev),
    policy: game.policy || createDefaultPolicy(),
    plans: (game.plans || []).map((p) => ({ ...p, path: p.path.map((q) => [Math.round(q[0] * 1e5) / 1e5, Math.round(q[1] * 1e5) / 1e5]) })),
  };
}

export function deserializeGame(raw, { sampleTerrain = true } = {}) {
  const data = migrateSave(raw);
  if (!data) return null;
  const region = getRegion(data.regionId || DEFAULT_REGION_ID);
  const game = {
    version: SAVE_VERSION,
    regionId: region.id,
    monthIndex: Number(data.monthIndex) || 0,
    money: Number.isFinite(data.money) ? data.money : START_MONEY,
    // 車両費導入前のセーブは、走っている系統の車両を初回だけ無償で保有させる
    fleetReady: !!data.fleetReady,
    world: { mesh: new MeshGrid(), graph: new InfraGraph(), streets: new StreetNetwork(), buildings: new BuildingRegistry(), transit: new TransitLines(), districts: new Districts() },
    stats: createEmptyStats(),
    history: Array.isArray(data.history) ? data.history.slice(-240) : [],
    playerDev: deserializePlayerDev(data.playerDev),
    // 旧セーブ（難易度導入前）は「やさしい」相当（制限なし）として復元する
    ...createProgressState(data.difficulty || 'easy'),
    ready: false,
  };
  game.bonds = Array.isArray(data.bonds)
    ? data.bonds.filter((b) => b && Number.isFinite(b.balance) && b.balance > 0)
    : [];
  game.nextBondNum = Number(data.nextBondNum) || game.bonds.length;
  game.milestoneIdx = Number(data.milestoneIdx) || 0;
  game.achievements = data.achievements && typeof data.achievements === 'object' ? { ...data.achievements } : {};
  game.achievementStreak = data.achievementStreak && typeof data.achievementStreak === 'object' ? { ...data.achievementStreak } : {};
  game.negativeMonths = Number(data.negativeMonths) || 0;
  game.snapshots = sanitizeSnapshots(data.snapshots);
  game.policy = sanitizePolicy(data.policy);
  game.plans = Array.isArray(data.plans)
    ? data.plans.filter((p) => p && Array.isArray(p.path) && p.path.length >= 2 && typeof p.kind === 'string')
    : [];
  // 整地・植林（D7）：路線の評価・セルの地形サンプリングより先に整地を有効にする
  deserializeLandMods(game.world, data.landMods);
  game.world.graph.deserialize(data.graph);
  game.world.mesh.deserialize(data.cells || [], { sample: sampleTerrain });
  syncPlayerDevMarks(game);
  if (data.streets) game.world.streets.deserialize(data.streets);
  if (data.buildings) game.world.buildings.deserialize(data.buildings);
  // 運行系統導入前のセーブは、駅のつながりから系統を自動生成して従来どおり列車が走るようにする
  if (data.districts) game.world.districts.deserialize(data.districts);
  if (data.transit) game.world.transit.deserialize(data.transit);
  else autoGenerateLines(game.world);
  return game;
}

// Phase 2 の本格シミュレーション実装前（#06）の軽量集計・維持費ステップ
export function computeWorldUpkeep(world) {
  let upkeep = 0;
  for (const e of world.graph.edges.values()) upkeep += e.upkeep || 0;
  for (const n of world.graph.nodes.values()) upkeep += n.upkeep || 0;
  if (world.buildings) upkeep += world.buildings.totalUpkeep();
  upkeep += passagesMaintPerYear(world.graph);
  upkeep += depotUpkeepPerYear(world.graph);
  upkeep += freightYardUpkeepPerYear(world.graph);
  upkeep += flyoverUpkeepPerYear(world.graph);
  upkeep += extrasUpkeepPerYear(world.graph);
  upkeep += nodeModulesUpkeepPerYear(world.graph);
  return upkeep;
}

export function computeBasicStats(world, prevStats = null) {
  const s = createEmptyStats();
  if (prevStats?.demand) s.demand = { ...prevStats.demand };
  if (prevStats?.modeShare) s.modeShare = { ...prevStats.modeShare };
  for (const cell of world.mesh.cells.values()) {
    s.pop += cell.pop || 0;
    s.dayPop += cell.dayPop || 0;
    s.jobsBySector.commercial += cell.jobs.commercial || 0;
    s.jobsBySector.office += cell.jobs.office || 0;
    s.jobsBySector.industry += cell.jobs.industry || 0;
    s.jobsBySector.agriculture += cell.jobs.agriculture || 0;
    s.gdp += cell.gdp || 0;
  }
  if (world.buildings) {
    const bj = world.buildings.totalJobs();
    s.jobsBySector.commercial += bj.commercial;
    s.jobsBySector.office += bj.office;
    s.jobsBySector.industry += bj.industry;
    s.jobsBySector.agriculture += bj.agriculture;
  }
  s.jobs = s.jobsBySector.commercial + s.jobsBySector.office + s.jobsBySector.industry + s.jobsBySector.agriculture;
  s.upkeep = computeWorldUpkeep(world);
  return s;
}
