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

  // Stage 3: 地価・需要・250mセル連続成長
  const { demand, tazCtx } = stepLandUse(world, accessInfo);

  // Stage 4: Node単位OD推計・多項ロジット分担・交通配分・混雑率還元
  const traffic = stepTraffic(world, network, accessInfo);

  // Stage 5: 財政収支・統計集計
  const stats = stepEconomy(game, { demand, traffic, tazCtx });

  game.monthIndex++;
  return { network, accessInfo, demand, tazCtx, traffic, stats };
}
