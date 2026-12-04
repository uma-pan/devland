// 新ハイブリッドモデル（MeshGrid × InfraGraph）の統合 World コンテナと v3 シリアライズ
import { getRegion, DEFAULT_REGION_ID } from '../config/regions.js';
import { START_MONEY } from '../config/constants.js';
import { MeshGrid } from './grid.js';
import { InfraGraph } from './graph.js';
import { StreetNetwork } from './streets.js';
import { BuildingRegistry } from './buildings.js';

export const SAVE_VERSION = 3;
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
  return { mesh, graph, streets, buildings };
}

export function createGameState(region = getRegion(DEFAULT_REGION_ID)) {
  return {
    version: SAVE_VERSION,
    regionId: region.id,
    monthIndex: 0,
    money: START_MONEY,
    world: createWorld(region),
    stats: createEmptyStats(),
    history: [],
    ready: false,
  };
}

export function serializeGame(game) {
  return {
    version: SAVE_VERSION,
    regionId: game.regionId,
    monthIndex: game.monthIndex,
    money: Math.round(game.money),
    graph: game.world.graph.serialize(),
    cells: game.world.mesh.serialize(),
    streets: game.world.streets ? game.world.streets.serialize() : null,
    buildings: game.world.buildings ? game.world.buildings.serialize() : [],
    history: (game.history || []).slice(-240),
  };
}

export function deserializeGame(data, { sampleTerrain = true } = {}) {
  if (!data || data.version !== SAVE_VERSION) return null;
  const region = getRegion(data.regionId || DEFAULT_REGION_ID);
  const game = {
    version: SAVE_VERSION,
    regionId: region.id,
    monthIndex: Number(data.monthIndex) || 0,
    money: Number.isFinite(data.money) ? data.money : START_MONEY,
    world: { mesh: new MeshGrid(), graph: new InfraGraph(), streets: new StreetNetwork(), buildings: new BuildingRegistry() },
    stats: createEmptyStats(),
    history: Array.isArray(data.history) ? data.history.slice(-240) : [],
    ready: false,
  };
  game.world.graph.deserialize(data.graph);
  game.world.mesh.deserialize(data.cells || [], { sample: sampleTerrain });
  if (data.streets) game.world.streets.deserialize(data.streets);
  if (data.buildings) game.world.buildings.deserialize(data.buildings);
  return game;
}

// Phase 2 の本格シミュレーション実装前（#06）の軽量集計・維持費ステップ
export function computeWorldUpkeep(world) {
  let upkeep = 0;
  for (const e of world.graph.edges.values()) upkeep += e.upkeep || 0;
  for (const n of world.graph.nodes.values()) upkeep += n.upkeep || 0;
  if (world.buildings) upkeep += world.buildings.totalUpkeep();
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
