// 月次シミュレーションの統合オーケストレータ（DOM/MapLibre 非依存）
import { computeNetworkState, createNetworkStepper } from './network.js';
import { computeAccessibility, createAccessibilityStepper } from './access.js';
import { stepLandUse, createLandUseStepper } from './landuse.js';
import { stepTraffic, createTrafficStepper } from './traffic.js';
import { stepEconomy, createEconomyStepper } from './economy.js';
import { applyTransitService } from '../model/lines.js';
import { serviceDebt, annualDebtService, totalDebt } from './finance.js';
import { computeWorldUpkeep } from '../model/world.js';
import { computeSatisfaction, checkProgress } from './progress.js';
import { recordSnapshot, SNAPSHOT_INTERVAL } from './timelapse.js';
import { settleFleet } from '../model/fleet.js';
import { computeServiceCoverage, createServiceCoverageStepper } from '../model/services.js';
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

function runDemographics(game) {
  const { world } = game;
  const hugeWorld = world.mesh.size > 60000;
  if (!hugeWorld) {
    ageCells(world.mesh, 1);
    world.demographics = computeDemographics(world);
  } else if (!world.demographics || game.monthIndex % 3 === 0) {
    ageCells(world.mesh, world.demographics ? 3 : 1);
    world.demographics = computeDemographics(world);
  }
}

function finishStage2PostService(game, state) {
  const { world } = game;
  const isNationwide = !!getRegion(game.regionId).nationwide;
  world.utilities = computeUtilities(world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
  world.industryChain = computeIndustryChain(world);
  state.streetsAdded = world.streets ? world.streets.step(world) : 0;
  applyRoadsideAmenity(world);
  applyForest(world);
}

function finishStage5PostEconomy(game, state) {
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
}

function runStage(game, state, stage) {
  const { world } = game;
  switch (stage) {
    case 0: {
      // Stage 0: 運行系統の反映 + Node単位の最短所要時間行列（BPR混雑込み）
      const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
      if (world.transit) applyTransitService(world, { fareScale });
      if (world.buildings?.size) world.buildings.updateRoadAccess(world);
      const netSig = `${world.graph._version ?? 0}:${world.transit?.version ?? -1}:${fareScale}`;
      const isHugeNet = world.graph.nodes.size > 800;
      if (isHugeNet && world._cachedNetwork && world._netSig === netSig && game.monthIndex % 3 !== 0) {
        state.network = world._cachedNetwork;
      } else {
        state.network = computeNetworkState(world.graph);
        world._cachedNetwork = state.network;
        world._netSig = netSig;
      }
      return;
    }
    case 1: {
      // Stage 1: 2階層アクセシビリティ（Node/TAZ集約 → 250mセル還元）
      state.accessInfo = computeAccessibility(world, state.network);
      return;
    }
    case 2: {
      // Stage 2: 公共サービス・ライフライン・産業チェーン・自律街路・沿道設備・植林
      const svcSig = `${world.buildings?._version ?? 0}:${world.graph._version}:${world.mesh.size}`;
      const svcPeriod = world.mesh.size > 60000 ? 6 : 3;
      if (!world.services || world._svcSig !== svcSig || game.monthIndex % svcPeriod === 0) {
        world.services = computeServiceCoverage(world, state.network);
        world._svcSig = svcSig;
      }
      finishStage2PostService(game, state);
      return;
    }
    case 3: {
      // Stage 3: 地価・需要・250mセル連続成長・人口統計
      const { demand, tazCtx } = stepLandUse(world, state.accessInfo, { satisfaction: game.satisfaction?.overall, policy: game.policy });
      state.demand = demand;
      state.tazCtx = tazCtx;
      runDemographics(game);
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
      finishStage5PostEconomy(game, state);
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

  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const ensureValidState = () => {
    if ((stage > 0 || state) && worldMutationSig(target) !== startSig) {
      stage = 0;
      state = null;
    }
  };

  return {
    reset,
    setGame(nextGame) {
      if (nextGame !== target) reset(nextGame);
    },
    inProgress: () => stage > 0 || !!(state && (state._netStepper || state._accStepper || state._svcStepper || state._svcDone || state._luStepper || state._needDemo || state._trStepper || state._ecoStepper || state._ecoDone)),
    currentStage: () => stage,
    // 1ステージだけ進める（テスト・詳細制御用）
    stepStage(gameOverride = null) {
      if (gameOverride && gameOverride !== target) reset(gameOverride);
      if (!target) return { done: false, stage: 0, result: null };
      ensureValidState();
      if (stage === 0) {
        if (state?._netStepper) {
          const r = state._netStepper.stepChunk(Infinity);
          state.network = r.result;
          target.world._cachedNetwork = r.result;
          target.world._netSig = state._netSig;
          state._netStepper = null;
        } else {
          state = {};
          startSig = worldMutationSig(target);
          runStage(target, state, 0);
        }
      } else if (stage === 1 && state?._accStepper) {
        state.accessInfo = state._accStepper.stepChunk(Infinity).result;
        state._accStepper = null;
      } else if (stage === 2 && (state?._svcStepper || state?._svcDone)) {
        if (state._svcStepper) {
          target.world.services = state._svcStepper.stepChunk(Infinity).result;
          target.world._svcSig = state._svcSig;
          state._svcStepper = null;
        }
        state._svcDone = false;
        finishStage2PostService(target, state);
      } else if (stage === 3 && (state?._luStepper || state?._needDemo)) {
        if (state._luStepper) {
          const r = state._luStepper.stepChunk(Infinity);
          state.demand = r.result.demand;
          state.tazCtx = r.result.tazCtx;
          state._luStepper = null;
        }
        state._needDemo = false;
        runDemographics(target);
      } else if (stage === 4 && state?._trStepper) {
        state.traffic = state._trStepper.stepChunk(Infinity).result;
        state._trStepper = null;
      } else if (stage === 5 && (state?._ecoStepper || state?._ecoDone)) {
        if (state._ecoStepper) {
          state._ecoStepper.stepChunk(Infinity);
          state._ecoStepper = null;
        }
        state._ecoDone = false;
        finishStage5PostEconomy(target, state);
      } else {
        runStage(target, state, stage);
      }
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
    // 指定ミリ秒のフレーム予算内で進めるだけ進める（全6ステージを大規模マップでサブスライス分割）
    stepBudget(budgetMs = 14, gameOverride = null) {
      if (gameOverride && gameOverride !== target) reset(gameOverride);
      if (!target) return { done: false, stage: 0, result: null };
      const t0 = nowMs();
      while (true) {
        ensureValidState();
        const world = target.world;
        const rem = Math.max(4, budgetMs - (nowMs() - t0));
        const hugeMesh = world.mesh.size > 30000;

        // Stage 0（大規模グラフでは Dijkstra を予算時間ごとにフレーム分割）
        if (stage === 0 && world.graph.nodes.size > 400) {
          if (!state) {
            state = {};
            const fareScale = target.policy?.flags?.pass ? 0.8 : 1;
            if (world.transit) applyTransitService(world, { fareScale });
            if (world.buildings?.size) world.buildings.updateRoadAccess(world);
            const netSig = `${world.graph._version ?? 0}:${world.transit?.version ?? -1}:${fareScale}`;
            const isHugeNet = world.graph.nodes.size > 800;
            startSig = worldMutationSig(target);
            if (isHugeNet && world._cachedNetwork && world._netSig === netSig && target.monthIndex % 3 !== 0) {
              state.network = world._cachedNetwork;
              stage = 1;
              if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
              continue;
            }
            state._netSig = netSig;
            state._netStepper = createNetworkStepper(world.graph);
          }
          const r = state._netStepper.stepChunk(rem);
          if (!r.done) return { done: false, stage: 0, result: null };
          state.network = r.result;
          world._cachedNetwork = r.result;
          world._netSig = state._netSig;
          state._netStepper = null;
          stage = 1;
          startSig = worldMutationSig(target);
          if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
          continue;
        }

        // Stage 1（大規模メッシュではアクセシビリティ計算をフレーム分割）
        if (stage === 1 && hugeMesh) {
          if (!state._accStepper) state._accStepper = createAccessibilityStepper(world, state.network);
          const r = state._accStepper.stepChunk(rem);
          if (!r.done) return { done: false, stage: 1, result: null };
          state.accessInfo = r.result;
          state._accStepper = null;
          stage = 2;
          startSig = worldMutationSig(target);
          if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
          continue;
        }

        // Stage 2（大規模メッシュでは公共サービス到達圏をフレーム分割）
        if (stage === 2 && hugeMesh) {
          if (!state._svcDone) {
            const svcSig = `${world.buildings?._version ?? 0}:${world.graph._version}:${world.mesh.size}`;
            const svcPeriod = world.mesh.size > 60000 ? 6 : 3;
            const needSvc = !world.services || world._svcSig !== svcSig || target.monthIndex % svcPeriod === 0;
            if (needSvc) {
              if (!state._svcStepper) {
                state._svcSig = svcSig;
                state._svcStepper = createServiceCoverageStepper(world, state.network);
              }
              const r = state._svcStepper.stepChunk(rem);
              if (!r.done) return { done: false, stage: 2, result: null };
              world.services = r.result;
              world._svcSig = state._svcSig;
              state._svcStepper = null;
              state._svcDone = true;
              startSig = worldMutationSig(target);
              if (nowMs() - t0 >= budgetMs * 0.7) return { done: false, stage: 2, result: null };
            } else {
              state._svcDone = true;
              if (nowMs() - t0 >= budgetMs * 0.4) return { done: false, stage: 2, result: null };
            }
          }
          state._svcDone = false;
          finishStage2PostService(target, state);
          stage = 3;
          startSig = worldMutationSig(target);
          if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
          continue;
        }

        // Stage 3（大規模メッシュでは 250m セル更新をフレーム分割）
        if (stage === 3 && hugeMesh) {
          if (state._needDemo) {
            state._needDemo = false;
            runDemographics(target);
            stage = 4;
            startSig = worldMutationSig(target);
            if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
            continue;
          }
          if (!state._luStepper) {
            state._luStepper = createLandUseStepper(world, state.accessInfo, {
              satisfaction: target.satisfaction?.overall,
              policy: target.policy,
            });
          }
          const r = state._luStepper.stepChunk(rem);
          if (!r.done) {
            startSig = worldMutationSig(target);
            return { done: false, stage: 3, result: null };
          }
          state.demand = r.result.demand;
          state.tazCtx = r.result.tazCtx;
          state._luStepper = null;
          const needDemoNow = world.mesh.size <= 60000 || !world.demographics || target.monthIndex % 3 === 0;
          if (needDemoNow && nowMs() - t0 >= budgetMs * 0.6) {
            state._needDemo = true;
            startSig = worldMutationSig(target);
            return { done: false, stage: 3, result: null };
          }
          runDemographics(target);
          stage = 4;
          startSig = worldMutationSig(target);
          if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
          continue;
        }

        // Stage 4（大規模メッシュでは OD 推計・交通配分・混雑還元をフレーム分割）
        if (stage === 4 && hugeMesh) {
          if (!state._trStepper) {
            state._trStepper = createTrafficStepper(world, state.network, state.accessInfo, {
              policy: target.policy,
              regionId: target.regionId,
            });
          }
          const r = state._trStepper.stepChunk(rem);
          if (!r.done) return { done: false, stage: 4, result: null };
          state.traffic = r.result;
          state._trStepper = null;
          stage = 5;
          startSig = worldMutationSig(target);
          if (nowMs() - t0 >= budgetMs) return { done: false, stage, result: null };
          continue;
        }

        // Stage 5（大規模メッシュでは財政集計ループをフレーム分割）
        if (stage === 5 && hugeMesh) {
          if (!state._ecoDone) {
            if (!state._ecoStepper) {
              state._ecoStepper = createEconomyStepper(target, {
                demand: state.demand,
                traffic: state.traffic,
                tazCtx: state.tazCtx,
              });
            }
            const r = state._ecoStepper.stepChunk(rem);
            if (!r.done) return { done: false, stage: 5, result: null };
            state._ecoStepper = null;
            state._ecoDone = true;
            startSig = worldMutationSig(target);
            if (nowMs() - t0 >= budgetMs * 0.6) return { done: false, stage: 5, result: null };
          }
          state._ecoDone = false;
          finishStage5PostEconomy(target, state);
          const result = state.result;
          stage = 0;
          state = null;
          startSig = '';
          return { done: true, stage: SIM_STAGE_COUNT, result };
        }

        const out = this.stepStage();
        if (out.done) return out;
        if (nowMs() - t0 >= budgetMs) return out;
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

  const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
  if (game.world.transit) applyTransitService(game.world, { fareScale });
  if (game.world.buildings?.size) game.world.buildings.updateRoadAccess(game.world);
  const network = computeNetworkState(game.world.graph);
  game.world._cachedNetwork = network;
  game.world._netSig = `${game.world.graph._version ?? 0}:${game.world.transit?.version ?? -1}:${fareScale}`;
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

// 道路・線路・建物・政策などの編集直後に同期で呼ぶ超軽量更新（<10ms）：
// 維持費・地方債・系統サービス・建物道路接続だけ即時反映し、重い全セル再計算はフレーム分割へ委ねる
export function recomputeLightDerivedState(game) {
  if (!game?.world) return;
  game._simResetNonce = (game._simResetNonce || 0) + 1;
  const { world } = game;
  const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
  if (world.transit) applyTransitService(world, { fareScale });
  if (world.buildings?.size) world.buildings.updateRoadAccess(world);
  const s = game.stats;
  if (s) {
    const nextUpkeep = Math.round(computeWorldUpkeep(world));
    const nextDebtService = Math.round(annualDebtService(game));
    const nextDebt = Math.round(totalDebt(game));
    s.upkeep = nextUpkeep;
    s.debtService = nextDebtService;
    s.debt = nextDebt;
    s.operatingIncome = (s.tax || 0) + (s.transitRevenue || 0) - (s.transitOpCost || 0) - nextUpkeep - (s.serviceCost || 0) - (s.policyCost || 0);
    s.netIncome = s.operatingIncome - nextDebtService;
  }
}

// 編集後（特に一時停止中）の派生状態再計算を 14ms 予算のフレーム分割で非ブロッキング実行するステッパー
// monthIndex・所持金・月次履歴は変更しない。途中で再度編集された場合は即座に中断する
export function createDerivedRecomputeStepper(game) {
  const world = game.world;
  const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
  const isNationwide = !!getRegion(game.regionId).nationwide;
  const netSig = `${world.graph._version ?? 0}:${world.transit?.version ?? -1}:${fareScale}`;
  const svcSig = `${world.buildings?._version ?? 0}:${world.graph._version}:${world.mesh.size}`;
  const startSig = worldMutationSig(game);
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let stage = 0; // 0: net, 1: access, 2: svc+util, 3: landuse(freezeDev), 4: traffic, 5: economy+sat
  let network = null;
  let accessInfo = null;
  let demand = null;
  let tazCtx = null;
  let traffic = null;
  let stepper = null;
  let svcDone = false;
  let done = false;

  function stepBudget(budgetMs = 12) {
    if (done) return { done: true, aborted: false };
    if (worldMutationSig(game) !== startSig) {
      done = true;
      return { done: true, aborted: true };
    }
    const t0 = nowMs();
    while (true) {
      if (worldMutationSig(game) !== startSig) {
        done = true;
        return { done: true, aborted: true };
      }
      const rem = Math.max(4, budgetMs - (nowMs() - t0));

      if (stage === 0) {
        if (!stepper) {
          if (world._cachedNetwork && world._netSig === netSig) {
            network = world._cachedNetwork;
            stage = 1;
            continue;
          }
          stepper = createNetworkStepper(world.graph);
        }
        const r = stepper.stepChunk(rem);
        if (!r.done) return { done: false, aborted: false };
        network = r.result;
        world._cachedNetwork = network;
        world._netSig = netSig;
        stepper = null;
        stage = 1;
        if (nowMs() - t0 >= budgetMs) return { done: false, aborted: false };
        continue;
      }

      if (stage === 1) {
        if (!stepper) stepper = createAccessibilityStepper(world, network);
        const r = stepper.stepChunk(rem);
        if (!r.done) return { done: false, aborted: false };
        accessInfo = r.result;
        stepper = null;
        stage = 2;
        if (nowMs() - t0 >= budgetMs) return { done: false, aborted: false };
        continue;
      }

      if (stage === 2) {
        if (!svcDone) {
          if (!world.services || world._svcSig !== svcSig) {
            if (!stepper) stepper = createServiceCoverageStepper(world, network);
            const r = stepper.stepChunk(rem);
            if (!r.done) return { done: false, aborted: false };
            world.services = r.result;
            world._svcSig = svcSig;
            stepper = null;
            svcDone = true;
            if (nowMs() - t0 >= budgetMs * 0.6) return { done: false, aborted: false };
          } else {
            svcDone = true;
            if (nowMs() - t0 >= budgetMs * 0.4) return { done: false, aborted: false };
          }
        }
        applyRoadsideAmenity(world);
        applyForest(world);
        world.utilities = computeUtilities(world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
        world.industryChain = computeIndustryChain(world);
        stage = 3;
        if (nowMs() - t0 >= budgetMs) return { done: false, aborted: false };
        continue;
      }

      if (stage === 3) {
        if (!stepper) {
          stepper = createLandUseStepper(world, accessInfo, {
            freezeDev: true,
            satisfaction: game.satisfaction?.overall,
            policy: game.policy,
          });
        }
        const r = stepper.stepChunk(rem);
        if (!r.done) return { done: false, aborted: false };
        demand = r.result.demand;
        tazCtx = r.result.tazCtx;
        stepper = null;
        stage = 4;
        if (nowMs() - t0 >= budgetMs) return { done: false, aborted: false };
        continue;
      }

      if (stage === 4) {
        if (!stepper) {
          stepper = createTrafficStepper(world, network, accessInfo, {
            policy: game.policy,
            regionId: game.regionId,
          });
        }
        const r = stepper.stepChunk(rem);
        if (!r.done) return { done: false, aborted: false };
        traffic = r.result;
        stepper = null;
        stage = 5;
        if (nowMs() - t0 >= budgetMs) return { done: false, aborted: false };
        continue;
      }

      if (stage === 5) {
        if (!stepper) stepper = createEconomyStepper(game, { demand, traffic, tazCtx });
        const savedMoney = game.money;
        const savedHistLen = (game.history || []).length;
        const r = stepper.stepChunk(rem);
        if (!r.done) return { done: false, aborted: false };
        game.money = savedMoney;
        if (Array.isArray(game.history) && game.history.length > savedHistLen) {
          game.history.length = savedHistLen;
        }
        computeSatisfaction(game);
        stepper = null;
        done = true;
        return { done: true, aborted: false };
      }
    }
  }

  return { stepBudget };
}

