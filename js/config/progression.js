// ゲーム進行の定義：難易度・運賃/通行料・マイルストーン（称号・解放）・実績
// DOM 非依存（sim / view 双方から参照）

// ---------- 難易度 ----------
// unlocks=false の難易度ではマイルストーンによる施設解放の制限を行わない（自由建設）
export const DIFFICULTIES = {
  easy: {
    id: 'easy',
    name: 'やさしい',
    icon: '🌱',
    startMoney: 5e11,
    unlocks: false,
    minCreditLimit: 5e11,
    rateAdd: -0.003,
    rewardMult: 1.0,
    desc: '初期資金5,000億円・全施設を最初から建設可能。自由に国土を描きたい人向け。',
  },
  normal: {
    id: 'normal',
    name: 'ふつう',
    icon: '🏙️',
    startMoney: 1.5e11,
    unlocks: true,
    minCreditLimit: 1.5e11,
    rateAdd: 0,
    rewardMult: 1.0,
    desc: '初期資金1,500億円。人口規模に応じて空港・地下鉄・新幹線が解放されます。',
  },
  hard: {
    id: 'hard',
    name: 'むずかしい',
    icon: '🔥',
    startMoney: 5e10,
    unlocks: true,
    minCreditLimit: 5e10,
    rateAdd: 0.008,
    rewardMult: 0.7,
    desc: '初期資金500億円・地方債金利が高め。路線ごとの採算を見極める経営勝負。',
  },
  // サンドボックス（D9）：資金無限・全施設解禁。お金を気にせず国土を描く
  sandbox: {
    id: 'sandbox',
    name: 'サンドボックス',
    icon: '🏖️',
    startMoney: 1e16,
    infiniteMoney: true,
    unlocks: false,
    minCreditLimit: 1e16,
    rateAdd: 0,
    rewardMult: 0,
    desc: '資金無限・全施設を最初から建設可能。採算を気にせず自由に描くモード（補助金・実績の報酬なし）。',
  },
};
export const DIFFICULTY_KEYS = ['easy', 'normal', 'hard', 'sandbox'];
export const SANDBOX_MONEY = 1e16;
// 資金無限のモードでは、お金を常に一定以上に保つ
export function refillSandboxMoney(game) {
  if (!DIFFICULTIES[game?.difficulty]?.infiniteMoney) return false;
  if (!(game.money >= SANDBOX_MONEY / 2)) game.money = SANDBOX_MONEY;
  return true;
}
export const isSandbox = (game) => !!DIFFICULTIES[game?.difficulty]?.infiniteMoney;
export const DEFAULT_DIFFICULTY = 'normal';

// ---------- 運賃・通行料（円/人km・円/台km） ----------
// opShare: 運賃収入に比例する運行費の比率 / fixedPerKm: 列車を走らせるための年間固定運行費（円/km・年）
export const TRANSIT_FARES = {
  tram:          { farePerKm: 26, opShare: 0.45, fixedPerKm: 1.5e7 },
  monorail:      { farePerKm: 28, opShare: 0.42, fixedPerKm: 4.0e7 },
  local_rail:    { farePerKm: 20, opShare: 0.45, fixedPerKm: 1.2e7 },
  rail:          { farePerKm: 18, opShare: 0.42, fixedPerKm: 3.0e7 },
  commuter_rail: { farePerKm: 17, opShare: 0.40, fixedPerKm: 6.0e7 },
  subway:        { farePerKm: 25, opShare: 0.40, fixedPerKm: 8.0e7 },
  shinkansen:    { farePerKm: 30, opShare: 0.38, fixedPerKm: 1.0e8 },
};
// 有料道路（高速・バイパス）：1台あたり通行料。旅客トリップは乗車人数1.3人/台、貨物は大型車料金1.6倍
export const ROAD_TOLL_PER_VEH_KM = 24;
export const ROAD_TOLL_OP_SHARE = 0.25;
export const PERSONS_PER_CAR = 1.3;
export const FREIGHT_TOLL_MULT = 1.6;
// 港湾・空港の施設使用料（取扱1人・1単位あたり円）
export const HUB_FEES = { port: 320, airport: 750 };
export const DAYS_PER_YEAR = 365;

// ---------- 地方債 ----------
export const BOND_TERM_MONTHS = 240; // 20年元利均等
export const BOND_BASE_RATE = 0.012;
export const BOND_RISK_RATE = 0.03; // 起債余力を使い切るほど上乗せされる
export const BOND_AMOUNTS = [1e10, 5e10, 1e11, 3e11];
export const CREDIT_REVENUE_MULT = 8; // 起債上限 = 年間収入 × 8（難易度の最低保証あり）

// ---------- マイルストーン（人口による称号・補助金・施設解放） ----------
export const MILESTONES = [
  { id: 'frontier',    pop: 0,         title: '開拓地',         icon: '🏕️', reward: 0 },
  { id: 'town',        pop: 10000,     title: '町',             icon: '🏘️', reward: 5e9,   unlocks: [] },
  { id: 'city',        pop: 50000,     title: '市',             icon: '🏙️', reward: 1.5e10, unlocks: ['airport'] },
  { id: 'core',        pop: 200000,    title: '中核市',         icon: '🌆', reward: 4e10,  unlocks: ['subway', 'monorail', 'shinkansen', 'shinkansen_station'] },
  { id: 'designated',  pop: 500000,    title: '政令指定都市',   icon: '🏛️', reward: 8e10,  unlocks: [] },
  { id: 'metro',       pop: 1000000,   title: '大都市圏',       icon: '🌃', reward: 1.5e11, unlocks: [] },
  { id: 'mega',        pop: 3000000,   title: 'メガロポリス',   icon: '🗼', reward: 3e11,  unlocks: [] },
  { id: 'capital',     pop: 10000000,  title: '首都圏級',       icon: '👑', reward: 6e11,  unlocks: [] },
  { id: 'belt',        pop: 30000000,  title: '太平洋ベルト',   icon: '🚄', reward: 1.2e12, unlocks: [] },
  { id: 'archipelago', pop: 60000000,  title: '列島大経済圏',   icon: '🗾', reward: 2.5e12, unlocks: [] },
  { id: 'nation100m',  pop: 100000000, title: '一億人国家',     icon: '🌅', reward: 5.0e12, unlocks: [] },
];

// kind → 解放に必要なマイルストーン
export const UNLOCK_REQUIREMENTS = (() => {
  const out = {};
  for (const m of MILESTONES) for (const k of m.unlocks || []) out[k] = m;
  return out;
})();

// ---------- 実績（1回限りの達成ボーナス） ----------
// check(ctx) の ctx: { game, stats, lines, counts }
// hold: 条件を連続して満たす必要がある月数（交通量の立ち上がり途中など一時的な達成を除外）
export const ACHIEVEMENTS = [
  {
    id: 'first_rail', icon: '🚉', title: '鉄道開業', reward: 2e9,
    desc: '鉄道駅を2つ以上つないで最初の鉄道を開業する',
    check: ({ counts }) => counts.stations >= 2 && counts.railKm > 0,
  },
  {
    id: 'first_profit', hold: 3, icon: '💹', title: '初の黒字路線', reward: 3e9,
    desc: '運賃収入で運行費・維持費をまかなう黒字路線を生み出す',
    check: ({ lines }) => lines.some((l) => l.mode === 'rail' && l.profit > 0 && l.revenue > 1e8),
  },
  {
    id: 'airport_open', icon: '✈️', title: '空の玄関口', reward: 5e9,
    desc: '空港を開港する',
    check: ({ counts }) => counts.airports >= 1,
  },
  {
    id: 'shinkansen_open', icon: '🚅', title: '新幹線開業', reward: 2e10,
    desc: '新幹線駅を2つ以上つないで新幹線を開業する',
    check: ({ counts }) => counts.shinkansenStations >= 2 && counts.shinkansenKm > 0,
  },
  {
    id: 'rail_share_20', hold: 6, icon: '🚃', title: '鉄道のまち', reward: 1e10,
    desc: '鉄道（在来線＋新幹線）の輸送分担率20%を達成（人口3万人以上）',
    check: ({ stats }) => stats.pop >= 30000 && (stats.modeShare.rail + stats.modeShare.shinkansen) >= 0.2,
  },
  {
    id: 'rail_share_40', hold: 6, icon: '🚇', title: '公共交通都市', reward: 3e10,
    desc: '鉄道の輸送分担率40%を達成（人口20万人以上）',
    check: ({ stats }) => stats.pop >= 200000 && (stats.modeShare.rail + stats.modeShare.shinkansen) >= 0.4,
  },
  {
    id: 'gdp_1t', icon: '💴', title: 'GDP 1兆円', reward: 2e10,
    desc: '地域GDP（年額）1兆円を突破する',
    check: ({ stats }) => stats.gdp >= 1e12,
  },
  {
    id: 'gdp_10t', icon: '💰', title: 'GDP 10兆円', reward: 1e11,
    desc: '地域GDP（年額）10兆円を突破する',
    check: ({ stats }) => stats.gdp >= 1e13,
  },
  {
    id: 'happy_85', hold: 12, icon: '😊', title: '住みよいまち', reward: 2e10,
    desc: '住民満足度85%以上を達成（人口5万人以上）',
    check: ({ game, stats }) => stats.pop >= 50000 && (game.satisfaction?.overall || 0) >= 0.85,
  },
  {
    id: 'smooth_traffic', hold: 12, icon: '🟢', title: '渋滞ゼロ', reward: 1e10,
    desc: '人口10万人以上で、混雑率100%を超える路線をゼロにする',
    check: ({ game, stats }) => {
      if (stats.pop < 100000) return false;
      for (const e of game.world.graph.edges.values()) if ((e.congestion || 0) > 1) return false;
      return true;
    },
  },
  {
    id: 'lines_5', icon: '🗺️', title: '路線網の誕生', reward: 1e10,
    desc: '運行中の系統を5本にする',
    check: ({ game }) => (game.world.transit?.all() || []).filter((l) => l.valid).length >= 5,
  },
  {
    id: 'all_served', hold: 3, icon: '🚉', title: 'すべての駅に列車を', reward: 8e9,
    desc: '駅が5つ以上あり、すべての駅に系統の列車が停まる状態を保つ',
    check: ({ game }) => {
      let n = 0;
      for (const nd of game.world.graph.nodes.values()) {
        if (nd.kind !== 'station' && nd.kind !== 'shinkansen_station') continue;
        n++;
        if (!(nd.serviceTph > 0)) return false;
      }
      return n >= 5;
    },
  },
  {
    id: 'busy_line', hold: 3, icon: '🚆', title: '大動脈', reward: 2e10,
    desc: '1日10万人が利用する系統を生み出す',
    check: ({ lines }) => lines.some((l) => l.lineId && l.riders >= 100000),
  },
  {
    id: 'frequent_profit', hold: 6, icon: '⏱️', title: '待たずに乗れる', reward: 1.5e10,
    desc: '毎時20本以上の高頻度運転で黒字の系統をつくる',
    check: ({ lines }) => lines.some((l) => l.lineId && l.tph >= 20 && l.profit > 0),
  },
  {
    id: 'policy_maker', hold: 6, icon: '📜', title: '政策通', reward: 5e9,
    desc: '人口5万人以上で、都市政策を3つ以上同時に実施する',
    check: ({ game, stats }) => stats.pop >= 50000 && Object.values(game.policy?.flags || {}).filter(Boolean).length >= 3,
  },
  {
    id: 'debt_free', hold: 12, icon: '🧾', title: '無借金経営', reward: 1e10,
    desc: '人口20万人以上で地方債残高ゼロ・黒字財政を達成',
    check: ({ game, stats }) => stats.pop >= 200000 && !(game.bonds || []).length && (stats.netIncome || 0) > 0,
  },
];
