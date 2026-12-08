// 住民満足度・マイルストーン（称号/補助金/解放）・実績の判定
// DOM 非依存。発生したイベントは配列で返し、演出は view 側で行う
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { MILESTONES, UNLOCK_REQUIREMENTS, ACHIEVEMENTS } from '../config/progression.js';
import { difficultyOf } from './finance.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- 満足度 ----------
// セル単位の満足度 cell.happy は landuse で算出済み。ここでは人口加重平均と財政要因を合成する
export function computeSatisfaction(game) {
  const { mesh } = game.world;
  let wSum = 0;
  let sCommute = 0, sTraffic = 0, sEnv = 0, sSvc = 0, sTransit = 0;
  for (const cell of mesh.cells.values()) {
    const p = cell.pop || 0;
    const hp = cell.happyParts;
    if (p <= 0 || !hp) continue;
    wSum += p;
    sCommute += (hp.commute || 0) * p;
    sTraffic += (hp.traffic || 0) * p;
    sEnv += (hp.environment || 0) * p;
    sSvc += (hp.services || 0) * p;
    sTransit += (hp.transit || 0) * p;
  }
  const parts = wSum > 0
    ? {
        commute: sCommute / wSum,
        traffic: sTraffic / wSum,
        environment: sEnv / wSum,
        services: sSvc / wSum,
        transit: sTransit / wSum,
      }
    : { commute: 0.6, traffic: 0.6, environment: 0.6, services: 0.6, transit: 0.6 };

  // 財政：赤字・資金ショートは行政サービス低下として満足度を押し下げる
  let fiscal = 0.7;
  const s = game.stats || {};
  if ((s.netIncome || 0) > 0) fiscal = 0.85;
  if ((s.netIncome || 0) < 0) fiscal = 0.55;
  if (game.money < 0) fiscal = 0.25;
  // 住民税率が高いほど不満、低いほど満足
  const taxR = game.policy?.tax?.R ?? 10;
  fiscal = clamp(fiscal - (taxR - 10) * 0.03, 0, 1);
  parts.fiscal = fiscal;
  // 都市政策による満足度の上乗せ
  const pf = game.policy?.flags || {};
  if (pf.pass) parts.commute = clamp(parts.commute + 0.04, 0, 1);
  if (pf.parkride) parts.transit = clamp(parts.transit + 0.05, 0, 1);
  if (pf.nocar) parts.traffic = clamp(parts.traffic + 0.06, 0, 1);
  if (pf.green) parts.environment = clamp(parts.environment + 0.06, 0, 1);

  const overall = clamp(
    parts.commute * 0.28 +
    parts.traffic * 0.18 +
    parts.environment * 0.2 +
    parts.services * 0.12 +
    parts.transit * 0.12 +
    parts.fiscal * 0.1,
    0,
    1,
  );
  game.satisfaction = { overall, parts, pop: wSum };
  return game.satisfaction;
}

// ---------- マイルストーン ----------
export function milestoneIndexFor(pop) {
  let idx = 0;
  for (let i = 0; i < MILESTONES.length; i++) if (pop >= MILESTONES[i].pop) idx = i;
  return idx;
}

export function currentMilestone(game) {
  return MILESTONES[clamp(game.milestoneIdx || 0, 0, MILESTONES.length - 1)];
}

export function nextMilestone(game) {
  return MILESTONES[(game.milestoneIdx || 0) + 1] || null;
}

// 施設・路線種別が建設可能か（不可なら必要マイルストーンを返す）
export function lockedBy(game, kind) {
  if (!game || !difficultyOf(game).unlocks) return null;
  const req = UNLOCK_REQUIREMENTS[kind];
  if (!req) return null;
  const reqIdx = MILESTONES.indexOf(req);
  return (game.milestoneIdx || 0) >= reqIdx ? null : req;
}

function collectCounts(graph) {
  const c = { stations: 0, shinkansenStations: 0, airports: 0, ports: 0, railKm: 0, shinkansenKm: 0 };
  for (const n of graph.nodes.values()) {
    if (n.kind === 'station') c.stations++;
    else if (n.kind === 'shinkansen_station') c.shinkansenStations++;
    else if (n.kind === 'airport') c.airports++;
    else if (n.kind === 'port') c.ports++;
  }
  for (const e of graph.edges.values()) {
    if (e.kind === 'shinkansen') c.shinkansenKm += e.lengthKm;
    else if (INFRA_EDGES[e.kind]?.mode === 'rail') c.railKm += e.lengthKm;
  }
  return c;
}

// 月次の進行判定：称号昇格・実績達成で補助金を支給し、イベント配列を返す
export function checkProgress(game) {
  const events = [];
  const s = game.stats;
  if (!s) return events;
  const diff = difficultyOf(game);

  // 称号は昇格のみ（人口が減っても称号・解放は失わない）
  const idx = milestoneIndexFor(s.pop || 0);
  const cur = game.milestoneIdx || 0;
  if (idx > cur) {
    for (let i = cur + 1; i <= idx; i++) {
      const m = MILESTONES[i];
      const reward = Math.round((m.reward || 0) * diff.rewardMult);
      game.money += reward;
      const unlockNames = diff.unlocks
        ? (m.unlocks || []).map((k) => INFRA_EDGES[k]?.name || INFRA_NODES[k]?.name || k)
        : [];
      events.push({ type: 'milestone', milestone: m, reward, unlockNames });
    }
    game.milestoneIdx = idx;
  }

  // 実績
  if (!game.achievements || typeof game.achievements !== 'object') game.achievements = {};
  const ctx = { game, stats: s, lines: game.lines || [], counts: collectCounts(game.world.graph) };
  for (const a of ACHIEVEMENTS) {
    if (game.achievements[a.id]) continue;
    let ok = false;
    try { ok = !!a.check(ctx); } catch (e) { ok = false; }
    if (a.hold) {
      if (!game.achievementStreak) game.achievementStreak = {};
      game.achievementStreak[a.id] = ok ? (game.achievementStreak[a.id] || 0) + 1 : 0;
      if (game.achievementStreak[a.id] < a.hold) continue;
    }
    if (!ok) continue;
    const reward = Math.round((a.reward || 0) * diff.rewardMult);
    game.achievements[a.id] = game.monthIndex || 0;
    game.money += reward;
    events.push({ type: 'achievement', achievement: a, reward });
  }

  // 資金ショートの警告（連続月数）
  if (game.money < 0) {
    game.negativeMonths = (game.negativeMonths || 0) + 1;
    if (game.negativeMonths === 1 || game.negativeMonths % 12 === 0) {
      events.push({ type: 'warning', text: `資金がマイナスです（${game.negativeMonths}ヶ月目）。地方債の発行や赤字路線の見直しを検討してください。` });
    }
  } else {
    game.negativeMonths = 0;
  }
  return events;
}
