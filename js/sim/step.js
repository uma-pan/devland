// 月次シミュレーションの統合オーケストレータ（DOM/MapLibre 非依存）
import { computeNetworkState } from './network.js';
import { computeAccessibility } from './access.js';
import { stepLandUse } from './landuse.js';
import { stepTraffic } from './traffic.js';
import { stepEconomy } from './economy.js';
import { applyTransitService } from '../model/lines.js';
import { serviceDebt } from './finance.js';
import { computeSatisfaction, checkProgress } from './progress.js';
import { recordSnapshot, SNAPSHOT_INTERVAL } from './timelapse.js';
import { settleFleet } from '../model/fleet.js';
import { computeServiceCoverage } from '../model/services.js';
import { computeUtilities } from '../model/utilities.js';
import { computeIndustryChain } from '../model/industryChain.js';
import { ageCells, computeDemographics } from '../model/demographics.js';
import { applyRoadsideAmenity } from '../model/roadDetails.js';
import { applyForest } from '../model/landMods.js';
import { refillSandboxMoney } from '../config/progression.js';
import { getRegion } from '../config/regions.js';

export const SIM_STAGE_COUNT = 6;

function worldMutationSig(game) {
  const w = game.world;
  return `${game._simResetNonce || 0}:${w.graph._version ?? 0}:${w.mesh._zoneVer ?? 0}:${w.buildings?._version ?? 0}:${w._landVer ?? 0}`;
}

function runStage(game, state, stage) {
  const { world } = game;
  switch (stage) {
    case 0: {
      // Stage 0: 運行系統の反映 + Node単位の最短所要時間行列（BPR混雑込み）
      const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
      if (world.transit) applyTransitService(world, { fareScale });
      if (world.buildings?.size) world.buildings.updateRoadAccess(world);
      state.network = computeNetworkState(world.graph);
      return;
    }
    case 1: {
      // Stage 1: 2階層アクセシビリティ（Node/TAZ集約 → 250mセル還元）
      state.accessInfo = computeAccessibility(world, state.network);
      return;
    }
    case 2: {
      // Stage 2: 公共サービス・ライフライン・産業チェーン・自律街路・沿道設備・植林
      const isNationwide = !!getRegion(game.regionId).nationwide;
      const svcSig = `${world.buildings?._version ?? 0}:${world.graph._version}:${world.mesh.size}`;
      if (!world.services || world._svcSig !== svcSig || game.monthIndex % 3 === 0) {
        world.services = computeServiceCoverage(world, state.network);
        world._svcSig = svcSig;
      }
      world.utilities = computeUtilities(world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
      world.industryChain = computeIndustryChain(world);
      state.streetsAdded = world.streets ? world.streets.step(world) : 0;
      applyRoadsideAmenity(world);
      applyForest(world);
      return;
    }
    case 3: {
      // Stage 3: 地価・需要・250mセル連続成長・人口統計
      const { demand, tazCtx } = stepLandUse(world, state.accessInfo, { satisfaction: game.satisfaction?.overall, policy: game.policy });
      state.demand = demand;
      state.tazCtx = tazCtx;
      ageCells(world.mesh);
      world.demographics = computeDemographics(world);
      return;
    }
    case 4: {
      // Stage 4: Node単位OD推計・多項ロジット分担・交通配分・混雑率還元
      state.traffic = stepTraffic(world, state.network, state.accessInfo, { policy: game.policy, regionId: game.regionId });
      return;
    }
    case 5: {
      // Stage 5: 財政収支・車両・地方債・満足度・月次コミット
      stepEconomy(game, { demand: state.demand, traffic: state.traffic, tazCtx: state.tazCtx });
      const fleetEvents = settleFleet(game, { advanceMonth: true });
      const debt = serviceDebt(game);
      game.interestPaidAnnual = Math.round(debt.interest * 12);
      const stats = game.stats;
      computeSatisfaction(game);
      game.monthIndex++;
      const events = checkProgress(game);
      if (game.monthIndex % SNAPSHOT_INTERVAL === 0) recordSnapshot(game);
      refillSandboxMoney(game);
      state.result = {
        network: state.network,
        accessInfo: state.accessInfo,
        demand: state.demand,
        tazCtx: state.tazCtx,
        traffic: state.traffic,
        stats,
        streetsAdded: state.streetsAdded || 0,
        events,
        fleetEvents,
      };
      return;
    }
  }
}

export function stepSimulation(game) {
  const state = {};
  for (let s = 0; s < SIM_STAGE_COUNT; s++) runStage(game, state, s);
  return state.result;
}

// 協調的フレーム分割ランナー：大規模都市（4,000セル以上・1億人規模）でも1フレームあたり予算時間以内で
// 月次シミュレーションを段階実行し、パン・ズーム・描画の60fps応答性を維持する
export function createSimRunner(initialGame = null) {
  let target = initialGame;
  let stage = 0;
  let state = null;
  let startSig = '';

  const reset = (nextGame = target) => {
    target = nextGame;
    stage = 0;
    state = null;
    startSig = '';
  };

  return {
    reset,
    setGame(nextGame) {
      if (nextGame !== target) reset(nextGame);
    },
    inProgress: () => stage > 0,
    currentStage: () => stage,
    // 1ステージだけ進める（テスト・詳細制御用）
    stepStage(gameOverride = null) {
      if (gameOverride && gameOverride !== target) reset(gameOverride);
      if (!target) return { done: false, stage: 0, result: null };
      if (stage > 0 && worldMutationSig(target) !== startSig) {
        stage = 0;
        state = null;
      }
      if (stage === 0) {
        state = {};
        startSig = worldMutationSig(target);
      }
      runStage(target, state, stage);
      stage++;
      if (stage >= SIM_STAGE_COUNT) {
        const result = state.result;
        stage = 0;
        state = null;
        startSig = '';
        return { done: true, stage: SIM_STAGE_COUNT, result };
      }
      startSig = worldMutationSig(target);
      return { done: false, stage, result: null };
    },
    // 指定ミリ秒のフレーム予算内で進めるだけ進める（最低1ステージは前進）
    stepBudget(budgetMs = 14, gameOverride = null) {
      if (gameOverride && gameOverride !== target) reset(gameOverride);
      if (!target) return { done: false, stage: 0, result: null };
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      let out = null;
      while (true) {
        out = this.stepStage();
        if (out.done) return out;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - t0 >= budgetMs) return out;
      }
    },
  };
}

// ロード復元時・編集直後に monthIndex や所持金・履歴を進めずに派生状態を再計算する
export function recomputeDerivedState(game, { calibrateEquilibrium = false } = {}) {
  game._simResetNonce = (game._simResetNonce || 0) + 1;
  const savedMoney = game.money;
  const savedHistLen = (game.history || []).length;
  const isNationwide = !!getRegion(game.regionId).nationwide;

  if (game.world.streets) {
    game.world.streets.pruneUnzoned(game.world.mesh);
    game.world.streets.seedFromInfra(game.world.graph, game.world.mesh);
    game.world.streets.applyStreetReachToMesh(game.world.mesh, game.world.graph);
  }

  if (game.world.transit) applyTransitService(game.world, { fareScale: game.policy?.flags?.pass ? 0.8 : 1 });
  if (game.world.buildings?.size) game.world.buildings.updateRoadAccess(game.world);
  const network = computeNetworkState(game.world.graph);
  // 1パス目で保存済み dev から pop / jobs を復元し、2パス目でそれを踏まえたアクセシビリティ・地価・交通を算出
  let accessInfo = computeAccessibility(game.world, network);
  const sat = game.satisfaction?.overall;
  applyRoadsideAmenity(game.world);
  applyForest(game.world);
  stepLandUse(game.world, accessInfo, { freezeDev: true, satisfaction: sat, policy: game.policy });
  accessInfo = computeAccessibility(game.world, network);
  game.world.services = computeServiceCoverage(game.world, network);
  game.world.utilities = computeUtilities(game.world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
  const { demand, tazCtx } = stepLandUse(game.world, accessInfo, {
    freezeDev: true,
    calibrateEquilibrium,
    satisfaction: calibrateEquilibrium && !Number.isFinite(sat) ? 0.72 : sat,
    policy: game.policy,
  });
  if (calibrateEquilibrium) {
    game.world.utilities = computeUtilities(game.world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
  }
  game.world.industryChain = computeIndustryChain(game.world);
  game.world.demographics = computeDemographics(game.world);
  const traffic = stepTraffic(game.world, network, accessInfo, { policy: game.policy, regionId: game.regionId });
  const stats = stepEconomy(game, { demand, traffic, tazCtx });
  computeSatisfaction(game);

  game.money = savedMoney;
  if (Array.isArray(game.history) && game.history.length > savedHistLen) {
    game.history.length = savedHistLen;
  }
  return { network, accessInfo, demand, tazCtx, traffic, stats };
}
