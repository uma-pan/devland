// 月次シミュレーションの統合オーケストレータ（DOM/MapLibre 非依存）
import { computeNetworkState } from './network.js';
import { computeAccessibility } from './access.js';
import { stepLandUse } from './landuse.js';
import { stepEconomy } from './economy.js';

export function stepSimulation(game) {
  const { world } = game;

  // Stage 1: Node単位の最短所要時間行列（BPR混雑込み）
  const network = computeNetworkState(world.graph);

  // Stage 2: 2階層アクセシビリティ（Node/TAZ集約 → 250mセル還元）
  const accessInfo = computeAccessibility(world, network);

  // Stage 3: 地価・需要・250mセル連続成長
  const { demand, tazCtx } = stepLandUse(world, accessInfo);

  // Stage 5: 財政収支・統計集計（Stage 4 交通配分は #09 で統合）
  const stats = stepEconomy(game, { demand });

  game.monthIndex++;
  return { network, accessInfo, demand, tazCtx, stats };
}
