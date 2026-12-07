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

export function stepSimulation(game) {
  const { world } = game;
  const isNationwide = !!getRegion(game.regionId).nationwide;

  // Stage 0: 運行系統の経路・本数・輸送力を線路網へ反映
  const fareScale = game.policy?.flags?.pass ? 0.8 : 1;
  if (world.transit) applyTransitService(world, { fareScale });
  // 特別建物が道路に面しているか（面していなければ効果半減）
  if (world.buildings?.size) world.buildings.updateRoadAccess(world);

  // Stage 1: Node単位の最短所要時間行列（BPR混雑込み）
  const network = computeNetworkState(world.graph);

  // Stage 2: 2階層アクセシビリティ（Node/TAZ集約 → 250mセル還元）
  const accessInfo = computeAccessibility(world, network);
  // Stage 2.2: 公共サービスの到達圏・定員によるカバー率
  // 施設・道路が変わらない間は 3 か月ごと（渋滞による到達圏の変化を拾う）に再計算
  const svcSig = `${world.buildings?._version ?? 0}:${world.graph._version}:${world.mesh.size}`;
  if (!world.services || world._svcSig !== svcSig || game.monthIndex % 3 === 0) {
    world.services = computeServiceCoverage(world, network);
    world._svcSig = svcSig;
  }

  // Stage 2.3: ライフライン（電力・上下水道・ごみ）の需給（全国モードは10広域エリア別）
  world.utilities = computeUtilities(world, { importPower: !!game.policy?.flags?.power_import, regional: isNationwide });
  // Stage 2.4: 産業チェーン（原料 → 加工 → 移出）の需給（先月の従業者で判定）
  world.industryChain = computeIndustryChain(world);

  // Stage 2.5: 自律成長街路の伸長（幹線・拠点から補助幹線・生活街路がにょきにょき伸びる）
  const streetsAdded = world.streets ? world.streets.step(world) : 0;

  // Stage 2.6: 道路の付帯設備（街路樹・防音壁など）の沿道への効果
  applyRoadsideAmenity(world);
  // 植林（D7）：周辺の森の量
  applyForest(world);

  // Stage 3: 地価・需要・250mセル連続成長
  const { demand, tazCtx } = stepLandUse(world, accessInfo, { satisfaction: game.satisfaction?.overall, policy: game.policy });
  // Stage 3.2: 市民の属性（居住年数を進めて年齢構成・大卒率を集計）
  ageCells(world.mesh);
  world.demographics = computeDemographics(world);

  // Stage 4: Node単位OD推計・多項ロジット分担・交通配分・混雑率還元
  const traffic = stepTraffic(world, network, accessInfo, { policy: game.policy, regionId: game.regionId });

  // Stage 5: 財政収支・統計集計
  stepEconomy(game, { demand, traffic, tazCtx });

  // Stage 5.2: 車両の購入・売却・耐用年数での更新（月1回）
  const fleetEvents = settleFleet(game, { advanceMonth: true });

  // Stage 5.5: 地方債の元利償還（月1回）
  const debt = serviceDebt(game);
  game.interestPaidAnnual = Math.round(debt.interest * 12);

  const stats = game.stats;
  // Stage 6: 住民満足度・称号/実績判定
  computeSatisfaction(game);

  game.monthIndex++;
  const events = checkProgress(game);
  if (game.monthIndex % SNAPSHOT_INTERVAL === 0) recordSnapshot(game);
  // サンドボックス（D9）：資金は無限
  refillSandboxMoney(game);
  return { network, accessInfo, demand, tazCtx, traffic, stats, streetsAdded, events, fleetEvents };
}

// ロード復元時・編集直後に monthIndex や所持金・履歴を進めずに派生状態を再計算する
export function recomputeDerivedState(game) {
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
  const { demand, tazCtx } = stepLandUse(game.world, accessInfo, { freezeDev: true, satisfaction: sat, policy: game.policy });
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
