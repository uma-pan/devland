// 月次シミュレーションの統合オーケストレータ（DOM/MapLibre 非依存）
import { computeNetworkState } from './network.js';
import { computeAccessibility } from './access.js';
import { stepLandUse } from './landuse.js';
import { stepTraffic } from './traffic.js';
import { stepEconomy } from './economy.js';

export function stepSimulation(game) {
  const { world } = game;

  // Stage 1: Node単位の最短所要時間行列（BPR混雑込み）
  const network = computeNetworkState(world.graph);

  // Stage 2: 2階層アクセシビリティ（Node/TAZ集約 → 250mセル還元）
  const accessInfo = computeAccessibility(world, network);

  // Stage 2.5: 自律成長街路の伸長（幹線・拠点から補助幹線・生活街路がにょきにょき伸びる）
  const streetsAdded = world.streets ? world.streets.step(world) : 0;

  // Stage 3: 地価・需要・250mセル連続成長
  const { demand, tazCtx } = stepLandUse(world, accessInfo);

  // Stage 4: Node単位OD推計・多項ロジット分担・交通配分・混雑率還元
  const traffic = stepTraffic(world, network, accessInfo);

  // Stage 5: 財政収支・統計集計
  const stats = stepEconomy(game, { demand, traffic, tazCtx });

  game.monthIndex++;
  return { network, accessInfo, demand, tazCtx, traffic, stats, streetsAdded };
}

// ロード復元時・編集直後に monthIndex や所持金・履歴を進めずに派生状態を再計算する
export function recomputeDerivedState(game) {
  const savedMoney = game.money;
  const savedHistLen = (game.history || []).length;

  if (game.world.streets) {
    game.world.streets.pruneUnzoned(game.world.mesh);
    game.world.streets.seedFromInfra(game.world.graph, game.world.mesh);
    game.world.streets.applyStreetReachToMesh(game.world.mesh, game.world.graph);
  }

  const network = computeNetworkState(game.world.graph);
  // 1パス目で保存済み dev から pop / jobs を復元し、2パス目でそれを踏まえたアクセシビリティ・地価・交通を算出
  let accessInfo = computeAccessibility(game.world, network);
  stepLandUse(game.world, accessInfo, { freezeDev: true });
  accessInfo = computeAccessibility(game.world, network);
  const { demand, tazCtx } = stepLandUse(game.world, accessInfo, { freezeDev: true });
  const traffic = stepTraffic(game.world, network, accessInfo);
  const stats = stepEconomy(game, { demand, traffic, tazCtx });

  game.money = savedMoney;
  if (Array.isArray(game.history) && game.history.length > savedHistLen) {
    game.history.length = savedHistLen;
  }
  return { network, accessInfo, demand, tazCtx, traffic, stats };
}
