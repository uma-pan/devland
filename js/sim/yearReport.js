// 年度末レポート：1年間の成長・財政・交通をまとめ、評価と「次の一手」を提案する（DOM 非依存）
import { computeDemandMap } from './demand.js';

const GRADES = [
  { min: 85, g: 'S', label: '大躍進' },
  { min: 70, g: 'A', label: '順調' },
  { min: 55, g: 'B', label: 'まずまず' },
  { min: 40, g: 'C', label: '伸び悩み' },
  { min: 0, g: 'D', label: '要改善' },
];

export function evaluateCityGrade(game) {
  if (!game) return null;
  const hist = game.history || [];
  const s = game.stats || {};
  const now = hist.length ? hist[hist.length - 1] : { pop: s.pop || 0, money: game.money ?? 0 };
  const prev = hist.length >= 2 ? hist[Math.max(0, hist.length - 13)] : now;
  const popGrowth = hist.length >= 2
    ? (prev.pop > 0 ? (now.pop - prev.pop) / prev.pop : (now.pop > 0 ? 1 : 0))
    : 0;
  const moneyDelta = (now.money ?? 0) - (prev.money ?? 0);
  const railShare = (s.modeShare?.rail || 0) + (s.modeShare?.shinkansen || 0);
  const happy = game.satisfaction?.overall || 0;
  const score = Math.round(
    Math.min(30, Math.max(0, popGrowth * 120)) +
    (s.netIncome > 0 ? 25 : s.netIncome === 0 ? 12 : 0) +
    Math.min(25, happy * 30) +
    Math.min(20, railShare * 50),
  );
  const grade = GRADES.find((x) => score >= x.min);
  return { score, grade, pop: now.pop, popPrev: prev.pop, popGrowth, netIncome: s.netIncome || 0, moneyDelta, happy, railShare };
}

export function buildYearReport(game, { startYear = 2026 } = {}) {
  const hist = game.history || [];
  if (hist.length < 2) return null;
  const ev = evaluateCityGrade(game);
  const s = game.stats || {};
  const { popGrowth, moneyDelta, railShare, happy, score, grade } = ev;
  const now = hist[hist.length - 1];
  const prev = hist[Math.max(0, hist.length - 13)];
  const lines = (game.lines || []).filter((l) => l.lineId && l.valid);
  const sorted = [...lines].sort((a, b) => b.profit - a.profit);
  const best = sorted[0] || null;
  const worst = sorted.length > 1 && sorted[sorted.length - 1].profit < 0 ? sorted[sorted.length - 1] : null;

  // 次の一手
  const hints = [];
  if (game.money < 0) hints.push('💸 資金がマイナスです。地方債の発行か、赤字系統の本数削減を。');
  if (worst) hints.push(`📉 ${worst.name}が赤字です（${Math.round(worst.profit / 1e8)}億円）。本数・編成を減らすか、沿線開発で需要を育てましょう。`);
  const full = lines.find((l) => l.maxCong > 1.2);
  if (full) hints.push(`🚃 ${full.name}が満員です。本数を増やすか長編成にすると取りこぼしが減ります。`);
  const over = lines.find((l) => l.overTph);
  if (over) hints.push(`⚠️ ${over.name}は線路容量オーバー。複線化を検討しましょう。`);
  let unserved = 0;
  for (const n of game.world.graph.nodes.values()) if ((n.kind === 'station' || n.kind === 'shinkansen_station') && n.serviceTph === 0) unserved++;
  let crowded = null;
  for (const n of game.world.graph.nodes.values()) {
    if ((n.kind === 'station' || n.kind === 'shinkansen_station') && (n.congestion || 0) >= 1 && (!crowded || n.congestion > crowded.congestion)) crowded = n;
  }
  if (crowded) hints.push(`🏗️ ${crowded.name || '駅'}が処理容量を超えて混雑（${Math.round(crowded.congestion * 100)}%）。駅をクリックしてホームを増設しましょう。`);
  if (unserved) hints.push(`🚉 列車の来ない駅が${unserved}駅あります。系統ツール（8）で系統を通しましょう。`);
  if (s.pop > 2000) {
    try {
      const dm = computeDemandMap(game.world, { maxPairs: 20 });
      const red = dm.pairs.find((p) => p.status === 'none');
      if (red && dm.servedShare < 0.6) hints.push(`📊 需要マップに鉄道のない大きな需要（約${Math.round(red.km)}km区間）があります。新しい路線のチャンス！`);
    } catch (e) { /* 需要計算に失敗しても続行 */ }
  }
  const d = s.demand || {};
  if ((d.R ?? 0) > 0.5) hints.push('🏠 住宅需要が高まっています。駅の近くに住宅地を指定しましょう。');
  else if ((d.O ?? 0) > 0.5 || (d.C ?? 0) > 0.5) hints.push('🏢 商業・オフィス需要が高まっています。駅前に働く場所を。');
  const parts = game.satisfaction?.parts || {};
  if ((parts.traffic ?? 1) < 0.45) hints.push('🚗 渋滞が不満の種です。並行する鉄道や「ノーマイカー推進」政策が効きます。');
  if ((parts.environment ?? 1) < 0.55) hints.push('🏭 公害の不満が出ています。住宅と工業を離すか「工場緑化義務」を。');
  if (!hints.length) hints.push('✨ 目立った課題はありません。新しい街と路線で、さらに大きな都市を目指しましょう！');

  return {
    year: startYear + Math.floor((game.monthIndex - 1) / 12),
    pop: now.pop,
    popPrev: prev.pop,
    popGrowth,
    netIncome: s.netIncome || 0,
    moneyDelta,
    happy,
    railShare,
    best,
    worst,
    lines: lines.length,
    score,
    grade,
    hints: hints.slice(0, 4),
  };
}
