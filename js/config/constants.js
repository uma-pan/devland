// 現代版リアルマップ国土開発シミュレーターの共通定数

export const START_YEAR = 2026;
export const CELL_KM = 0.25; // 250m 四方メッシュ（面積 6.25 ha）
export const TAZ_STRIDE = 4; // 4×4 セル = 1km 四方を基本の集計ゾーン(TAZ)・広域集約単位とする

// 250m セル単位の日本式・用途地域定義（包括的混在ルール・国交省カラー・容積率・高さ制限）
// キー名は既存セーブ互換を維持し、日本の都市計画法に基づく混在用途・高さ上限を再現する
export const MESH_ZONES = {
  R_LOW: {
    name: '低層住居専用地域', short: '低層住', group: 'R', density: 'low',
    color: '#9ccf65', dark: '#6d9b3a', ground: '#eef4d6', footprint: '#dce8ad', footprintLine: '#b7c979',
    far: 100, maxHeightM: 12,
    note: '戸建て中心・高さ12m制限の閑静な住宅地',
    maxPop: 480, maxJobs: { commercial: 20, office: 0, industry: 0, agriculture: 0 },
  },
  R_HIGH: {
    name: '中高層住居専用地域', short: '中高層', group: 'R', density: 'high',
    color: '#7ec484', dark: '#4a8f53', ground: '#eaf2e4', footprint: '#cbe0b8', footprintLine: '#9cbb84',
    far: 300, maxHeightM: 45,
    note: 'マンション・アパート＋小規模店舗（高さ45m）',
    maxPop: 2400, maxJobs: { commercial: 140, office: 20, industry: 0, agriculture: 0 },
  },
  C_LOW: {
    name: '住居地域', short: '住居', group: 'C', density: 'low',
    color: '#dcc96a', dark: '#9c882c', ground: '#f4f0d8', footprint: '#e6dfb2', footprintLine: '#c4b878',
    far: 300, maxHeightM: 60,
    note: '住宅＋ロードサイド商業・小規模オフィス混在',
    maxPop: 1050, maxJobs: { commercial: 420, office: 160, industry: 0, agriculture: 0 },
  },
  C_HIGH: {
    name: '近隣商業地域', short: '近商', group: 'C', density: 'high',
    color: '#88a8dc', dark: '#4b6da8', ground: '#e8eef8', footprint: '#c7d6ee', footprintLine: '#95aed4',
    far: 400, maxHeightM: 90,
    note: '駅前商店街・スーパー＋中層マンション・事務所混在',
    maxPop: 520, maxJobs: { commercial: 1650, office: 480, industry: 0, agriculture: 0 },
  },
  O_HIGH: {
    name: '商業地域', short: '商業', group: 'O', density: 'high',
    color: '#74b8c2', dark: '#387f8a', ground: '#e4f1f3', footprint: '#b9dce1', footprintLine: '#82b6be',
    far: 1000, maxHeightM: 240,
    note: '都心超高層オフィス・百貨店・タワマンが混在可能',
    maxPop: 380, maxJobs: { commercial: 1350, office: 3100, industry: 0, agriculture: 0 },
  },
  I_LIGHT: {
    name: '準工業地域', short: '準工', group: 'I', density: 'low',
    color: '#d4b475', dark: '#967638', ground: '#f3ede0', footprint: '#e4d5ad', footprintLine: '#bfa872',
    far: 300, maxHeightM: 55,
    note: '町工場・物流倉庫＋住宅・店舗も混在できる複合地域',
    maxPop: 380, maxJobs: { commercial: 160, office: 110, industry: 620, agriculture: 0 },
  },
  I_HEAVY: {
    name: '工業専用地域', short: '工専', group: 'I', density: 'high',
    color: '#bfa47a', dark: '#7f653d', ground: '#efe8da', footprint: '#dcd0b2', footprintLine: '#b3a078',
    far: 200, maxHeightM: 45,
    note: '大規模工場・コンビナート専用（住宅建設不可）',
    maxPop: 0, maxJobs: { commercial: 0, office: 30, industry: 1020, agriculture: 0 },
  },
  A: {
    name: '市街化調整・農林', short: '調整/農', group: 'A', density: 'low',
    color: '#a9cc78', dark: '#678a38', ground: '#eaf2d6', footprint: '#d4e4b6', footprintLine: '#a4be78',
    far: 50, maxHeightM: 10,
    note: '田園・農林水産業・市街化抑制区域',
    maxPop: 20, maxJobs: { commercial: 0, office: 0, industry: 0, agriculture: 35 },
  },
};

// 現代広域インフラ（骨格エッジ）の定義
// 既存キー (arterial / highway / avenue / highway_wide / rail / shinkansen) は v3 セーブ互換のため維持する
export const INFRA_EDGES = {
  // ---------- 道路（車線数・設計最高速度を自由にカスタマイズ可能） ----------
  local_road: {
    name: '市道・生活道',
    short: '市道・生活道',
    mode: 'road',
    maxSpeedKmh: 40,
    speedOptions: [30, 40, 50, 60],
    defaultTracks: 2,
    trackOptions: [2, 4],
    rCapKm: 14,
    capacityPerTrack: 6000,
    perKm: 0.6e8,
    upkeepRate: 0.018,
    color: '#ffffff',
    casing: '#b6b0a2',
    width: 2.3,
    directAccess: true,
    curveFactor: 1.05,
    icon: '🛤️',
    accent: '#64748b',
    tag: '2〜4車線・30〜60km/h',
    desc: '低コストで郊外や住宅地を結ぶ生活道路。車線数と制限速度を自由に設定できます。',
  },
  arterial: {
    name: '国道・主要幹線',
    short: '国道・幹線',
    mode: 'road',
    maxSpeedKmh: 60,
    speedOptions: [40, 50, 60, 70, 80],
    defaultTracks: 2,
    trackOptions: [2, 4, 6, 8],
    rCapKm: 20,
    capacityPerTrack: 8500, // 2車線 1.7万 / 4車線 3.4万 / 6車線 5.1万 / 8車線 6.8万/日
    perKm: 1.1e8,
    upkeepRate: 0.02,
    color: '#ffe082',
    casing: '#c8963e',
    width: 2.8,
    directAccess: true,
    curveFactor: 1.0,
    icon: '🛣️',
    accent: '#d97706',
    tag: '2〜8車線・40〜80km/h',
    desc: '標準の国道・主要幹線。2車線の地方国道から6〜8車線の都心大通りまで柔軟に整備できます。',
  },
  bypass: {
    name: 'バイパス・都市高速',
    short: 'バイパス・都市高速',
    mode: 'road',
    maxSpeedKmh: 80,
    speedOptions: [60, 70, 80, 90],
    defaultTracks: 4,
    trackOptions: [2, 4, 6],
    rCapKm: 28,
    capacityPerTrack: 16500, // 2車線 3.3万 / 4車線 6.6万 / 6車線 9.9万/日
    perKm: 5.0e8,
    upkeepRate: 0.023,
    color: '#f6ad55',
    casing: '#c06c28',
    width: 3.6,
    directAccess: false,
    curveFactor: 1.0,
    icon: '🚧',
    accent: '#ea580c',
    tag: '2〜6車線・60〜90km/h・IC',
    desc: '信号なしで都市を迂回する自動車専用道。高速道路より安価で、高速ICで一般道と接続します。',
  },
  highway: {
    name: '高速道路',
    short: '高速道路',
    mode: 'road',
    maxSpeedKmh: 100,
    speedOptions: [70, 80, 100, 120],
    defaultTracks: 4,
    trackOptions: [2, 4, 6, 8],
    rCapKm: 38,
    capacityPerTrack: 21000, // 暫定2車線 4.2万 / 4車線 8.4万 / 6車線 12.6万 / 8車線 16.8万/日
    perKm: 8.5e8,
    upkeepRate: 0.025,
    color: '#f39a4a',
    casing: '#b45d1e',
    width: 4.2,
    directAccess: false,
    curveFactor: 1.0,
    icon: '⚡',
    accent: '#15803d',
    tag: '2〜8車線・70〜120km/h・IC',
    desc: '都市間を結ぶ高速自動車国道。暫定2車線70km/hから8車線120km/h大動脈まで自在に設定可能。',
  },
  ramp: {
    name: '高速ランプ',
    short: 'ランプ',
    mode: 'road',
    maxSpeedKmh: 50,
    speedOptions: [40, 50, 60, 80],
    defaultTracks: 1,
    trackOptions: [1, 2],
    rCapKm: 0.5, // 本線からなめらかに分かれる（ループは数回クリックで描ける）
    capacityPerTrack: 20000, // 1車線 2万 / 2車線 4万/日
    perKm: 4.0e8,
    upkeepRate: 0.023,
    color: '#f6ad55',
    casing: '#c06c28',
    width: 2.4,
    directAccess: false,
    ramp: true, // 高速・一般道のどちらにもつなげる
    oneway: true, // 既定で一方通行（描いた向き）
    curveFactor: 1.0,
    icon: '↪️',
    accent: '#ea580c',
    tag: '1〜2車線・一方通行・40〜80km/h',
    desc: '高速道路どうし・高速と一般道を結ぶ連絡路。描いた向きの一方通行で、本線の途中から分岐・合流できます。ランプを組み合わせて自分だけのJCT・ICを作れます。',
  },
  // 旧セーブ互換用エイリアス（UIからは arterial / highway の車線設定へ統合）
  avenue: {
    name: '大通り（6車線）',
    short: '大通り',
    mode: 'road',
    maxSpeedKmh: 70,
    speedOptions: [50, 60, 70, 80],
    defaultTracks: 6,
    trackOptions: [4, 6, 8],
    rCapKm: 24,
    capacityPerTrack: 9000,
    perKm: 3.6e8,
    upkeepRate: 0.022,
    color: '#ffd666',
    casing: '#b88228',
    width: 4.2,
    directAccess: true,
    curveFactor: 1.0,
    icon: '🏙️',
    accent: '#d97706',
    tag: '6車線・70km/h',
    desc: '中央分離帯を備えた都市大動脈。',
  },
  highway_wide: {
    name: '大動脈高速（6車線）',
    short: '大動脈高速',
    mode: 'road',
    maxSpeedKmh: 120,
    speedOptions: [80, 100, 120],
    defaultTracks: 6,
    trackOptions: [6, 8],
    rCapKm: 45,
    capacityPerTrack: 25000,
    perKm: 1.5e9,
    upkeepRate: 0.028,
    color: '#ee8732',
    casing: '#9e4a14',
    width: 5.4,
    directAccess: false,
    curveFactor: 1.0,
    icon: '⚡',
    accent: '#15803d',
    tag: '6車線・120km/h・IC',
    desc: '超高規格高速道路。',
  },

  // ---------- 鉄道（7バリエーション＋線数・設計最高速度・地上/高架/地下カスタマイズ） ----------
  tram: {
    name: '路面電車・LRT',
    short: '路面電車・LRT',
    mode: 'rail',
    railGroup: 'conventional',
    maxSpeedKmh: 50,
    speedOptions: [40, 50, 60, 70],
    defaultTracks: 2,
    trackOptions: [1, 2],
    defaultGrade: 'surface',
    canTraceRoad: true,
    roadCapacityPenalty: 0.28, // 道路上の併用軌道は車の輸送能力がやや低下
    rCapKm: 12,
    capacityPerTrack: 13000, // 複線 2.6万/日
    perKm: 2.0e8,
    upkeepRate: 0.022,
    color: '#0f9d58',
    casing: '#ffffff',
    width: 2.3,
    directAccess: false,
    curveFactor: 1.55, // 急カーブでも減速しにくい
    icon: '🚋',
    accent: '#059669',
    tag: '50km/h・道路なぞり可・急カーブ強',
    desc: '道路をなぞって併用軌道を敷設できる路面電車。急カーブに強い反面、並走道路の車容量がやや下がります。',
  },
  monorail: {
    name: 'モノレール',
    short: 'モノレール',
    mode: 'rail',
    railGroup: 'monorail',
    maxSpeedKmh: 80,
    speedOptions: [60, 70, 80, 90],
    defaultTracks: 2,
    trackOptions: [1, 2],
    defaultGrade: 'elevated',
    allowedGrades: ['elevated'],
    canTraceRoad: true,
    roadCapacityPenalty: 0, // 高架で道路上空を通るため車の輸送能力を下げない
    rCapKm: 14,
    capacityPerTrack: 28000, // 複線 5.6万/日
    perKm: 5.2e8,
    upkeepRate: 0.026,
    color: '#0d9488',
    casing: '#ffffff',
    width: 2.6,
    directAccess: false,
    curveFactor: 1.45,
    hillScale: 0.55,
    icon: '🚝',
    accent: '#0d9488',
    tag: '高架・80km/h・道路なぞり可',
    desc: '道路の上空を高架走行する都市モノレール。道路をなぞって敷設でき、車の輸送能力も踏切影響もありません。',
  },
  local_rail: {
    name: 'ローカル線（単線）',
    short: 'ローカル線',
    mode: 'rail',
    railGroup: 'conventional',
    maxSpeedKmh: 85,
    speedOptions: [65, 85, 100, 110],
    defaultTracks: 1,
    trackOptions: [1, 2],
    defaultGrade: 'surface',
    rCapKm: 22,
    capacityPerTrack: 24000, // 単線 2.4万 / 複線 4.8万/日
    perKm: 2.6e8,
    upkeepRate: 0.022,
    color: '#767e8d',
    casing: '#ffffff',
    width: 2.4,
    directAccess: false,
    curveFactor: 1.05,
    icon: '🚃',
    accent: '#64748b',
    tag: '85km/h・単線2.4万/日',
    desc: '建設費・維持費を抑えた地方幹線・支線。需要増加に応じて複線化や高架化も可能です。',
  },
  rail: {
    name: '在来幹線（複線）',
    short: '在来幹線',
    mode: 'rail',
    railGroup: 'conventional',
    maxSpeedKmh: 120,
    speedOptions: [90, 110, 120, 130, 160],
    defaultTracks: 2,
    trackOptions: [1, 2, 4],
    defaultGrade: 'surface',
    rCapKm: 30,
    capacityPerTrack: 45000, // 複線 9.0万 / 複々線 18万/日
    perKm: 6.0e8,
    upkeepRate: 0.03,
    color: '#4e5563',
    casing: '#ffffff',
    width: 3.1,
    directAccess: false,
    curveFactor: 1.0,
    icon: '🚆',
    accent: '#334155',
    tag: '120km/h・複線9.0万/日',
    desc: '都市間特急・通勤輸送の主力となる標準在来線。高架化・地下化で踏切を解消できます。',
  },
  commuter_rail: {
    name: '都市複々線・急行線',
    short: '都市複々線',
    mode: 'rail',
    railGroup: 'conventional',
    maxSpeedKmh: 130,
    speedOptions: [100, 120, 130, 140],
    defaultTracks: 4,
    trackOptions: [2, 4, 6],
    defaultGrade: 'surface',
    rCapKm: 34,
    capacityPerTrack: 52000, // 複々線 20.8万/日
    perKm: 1.35e9,
    upkeepRate: 0.032,
    color: '#3b4968',
    casing: '#ffffff',
    width: 4.3,
    directAccess: false,
    curveFactor: 0.95,
    icon: '🚄',
    accent: '#1e40af',
    tag: '130km/h・複々線21万/日',
    desc: '緩行と急行を分離する大都市圏向け複々線。圧倒的な通勤・貨物輸送力を誇ります。',
  },
  subway: {
    name: '地下鉄・地下鉄道',
    short: '地下鉄',
    mode: 'rail',
    railGroup: 'conventional',
    maxSpeedKmh: 90,
    speedOptions: [70, 80, 90, 100],
    defaultTracks: 2,
    trackOptions: [2, 4],
    defaultGrade: 'underground',
    rCapKm: 20,
    capacityPerTrack: 58000, // 複線 11.6万/日
    perKm: 1.1e9,
    upkeepRate: 0.032,
    color: '#0284c7',
    casing: '#ffffff',
    width: 3.3,
    directAccess: false,
    curveFactor: 1.25,
    hillScale: 0.25, // シールド工法により起伏コストを大幅軽減
    icon: '🚇',
    accent: '#0284c7',
    tag: '地下・90km/h・11.6万/日',
    desc: '踏切なしで都心直下を貫く高容量地下鉄道。シールド工法により丘陵や起伏の建設費増を抑えます。',
  },
  shinkansen: {
    name: '新幹線',
    short: '新幹線',
    mode: 'rail',
    railGroup: 'shinkansen',
    maxSpeedKmh: 300,
    speedOptions: [260, 300, 320, 360],
    defaultTracks: 2,
    trackOptions: [2, 4],
    defaultGrade: 'elevated',
    allowedGrades: ['elevated', 'underground'],
    rCapKm: 60,
    capacityPerTrack: 70000, // 複線 14万/日
    perKm: 2.5e9,
    upkeepRate: 0.03,
    color: '#1d4ed8',
    casing: '#ffffff',
    width: 4.2,
    directAccess: false,
    curveFactor: 0.85, // 高速走行には大きな曲線半径が必要
    icon: '🚅',
    accent: '#1d4ed8',
    tag: '高架・300km/h・14万/日',
    desc: '完全立体交差で広域拠点を結ぶフル規格新幹線。大カーブや直線区間で真価を発揮します。',
  },
};

// 構造種別（地上・高架・地下）
export const INFRA_GRADES = {
  surface:     { id: 'surface',     name: '地上', short: '地上', costMult: 1.0,  hillScale: 1.0 },
  elevated:    { id: 'elevated',    name: '高架', short: '高架', costMult: 1.65, hillScale: 0.52 },
  underground: { id: 'underground', name: '地下', short: '地下', costMult: 2.45, hillScale: 0.22 },
};
export const INFRA_GRADE_KEYS = ['surface', 'elevated', 'underground'];

// 多段の高さ（D1）：高架は +1〜+3 層、地下は -1〜-3 層。層が深い（高い）ほど構造が大きくなり割高
// 高架 1 層は 8m、地下 1 層は 10m。±1 層の単価倍率は INFRA_GRADES と一致させる
export const INFRA_LEVELS = {
  '-3': { heightM: -30, costMult: 3.6 },
  '-2': { heightM: -20, costMult: 3.0 },
  '-1': { heightM: -10, costMult: 2.45 },
  '0':  { heightM: 0,   costMult: 1.0 },
  '1':  { heightM: 8,   costMult: 1.65 },
  '2':  { heightM: 16,  costMult: 2.0 },
  '3':  { heightM: 24,  costMult: 2.4 },
};
export const MAX_INFRA_LEVEL = 3;
// 1 層ぶんの高低差を上り下りするアプローチ（取付）区間の長さ（km）。鉄道は25‰、道路は5%程度
export const APPROACH_KM_PER_LEVEL = { rail: 0.32, road: 0.16 };

// 構造種別の既定の層
export function defaultLevelForGrade(grade) {
  return grade === 'elevated' ? 1 : grade === 'underground' ? -1 : 0;
}

// 構造種別と希望の層から実際の層を決める（向き・範囲を正規化）
export function resolveEdgeLevel(grade, level = null) {
  if (grade === 'surface' || !grade) return 0;
  const base = defaultLevelForGrade(grade);
  const n = Math.round(Math.abs(Number(level) || 0));
  if (!n) return base;
  return Math.sign(base) * Math.min(MAX_INFRA_LEVEL, Math.max(1, n));
}

export function levelHeightM(level) {
  return INFRA_LEVELS[String(level)]?.heightM ?? 0;
}

// 表示名（例：高架2層（16m）・地下1層（-10m）・地上）
export function levelLabel(level) {
  if (!level) return '地上';
  const h = levelHeightM(level);
  return `${level > 0 ? '高架' : '地下'}${Math.abs(level)}層（${h}m）`;
}

export const ROAD_EDGE_KINDS = ['local_road', 'arterial', 'bypass', 'highway', 'ramp'];
export const RAIL_EDGE_KINDS = ['tram', 'monorail', 'local_rail', 'rail', 'commuter_rail', 'subway', 'shinkansen'];

// 現代インフラのノード種別定義
export const INFRA_NODES = {
  junction:           { name: '交差点・分岐', mode: 'road', cost: 0,      upkeep: 0,      capacity: 60000,  catchmentKm: 0.8, isFacility: false },
  rail_junction:      { name: '分岐点',       mode: 'rail', cost: 0,      upkeep: 0,      capacity: 120000, catchmentKm: 0,   isFacility: false },
  ic:                 { name: '高速IC',       mode: 'road', cost: 1.2e9,  upkeep: 3.0e7,  capacity: 50000,  catchmentKm: 2.5, isFacility: true, icon: '🔁', accent: '#15803d', tag: '容量5万/日・高速/バイパス上', desc: '高速道路・都市バイパスと一般幹線道路を結ぶインターチェンジ。' },
  station:            { name: '鉄道駅',       mode: 'rail', cost: 1.5e9,  upkeep: 5.0e7,  capacity: 60000,  catchmentKm: 1.5, isFacility: true, icon: '🚉', accent: '#312e81', tag: '容量6万/日・在来/地下鉄/LRT/モノ', desc: '在来線・ローカル線・地下鉄・LRT・モノレール上に設置する駅。駅間距離制限ほぼなしで柔軟に配置可能。' },
  shinkansen_station: { name: '新幹線駅',     mode: 'rail', cost: 8.0e9,  upkeep: 2.0e8,  capacity: 100000, catchmentKm: 2.5, isFacility: true, icon: '🚅', accent: '#db2777', tag: '容量10万/日・新幹線上', desc: '新幹線上に設置する広域ハブ駅。在来線や幹線と自動乗換で連携します。' },
  port:               { name: '港湾',         mode: 'sea',  cost: 5.0e9,  upkeep: 1.2e8,  capacity: 80000,  catchmentKm: 3.0, isFacility: true, icon: '⚓', accent: '#1d4ed8', tag: '容量8万/日・海岸沿い', desc: '海上物流と広域交易のゲートウェイ。工業・商業の貨物輸送を強力に支えます。' },
  airport:            { name: '空港',         mode: 'air',  cost: 1.5e10, upkeep: 3.5e8,  capacity: 120000, catchmentKm: 4.0, isFacility: true, icon: '✈️', accent: '#0284c7', tag: '容量12万/日・平坦地', desc: '全国・海外と結ぶ航空拠点。業務・観光需要と周辺地価を大きく引き上げます。' },
};

// 異モード間・幹線間の自動乗換リンク設定（半径 km と乗換抵抗 分）
export const TRANSFER_RULES = [
  // 並走線の駅（同じ駅の向かいのホーム）：対面乗換
  { kindsA: ['station'],            kindsB: ['station'],                         maxKm: 0.06, timeMin: 1.5 },
  { kindsA: ['shinkansen_station'], kindsB: ['shinkansen_station'],              maxKm: 0.08, timeMin: 2 },
  { kindsA: ['station'],            kindsB: ['station'],                         maxKm: 0.35, timeMin: 4 },
  { kindsA: ['station'],            kindsB: ['junction', 'ic'],                  maxKm: 0.8,  timeMin: 5 },
  { kindsA: ['shinkansen_station'], kindsB: ['station'],                         maxKm: 0.8,  timeMin: 7 },
  { kindsA: ['shinkansen_station'], kindsB: ['junction', 'ic'],                  maxKm: 1.0,  timeMin: 8 },
  { kindsA: ['port'],               kindsB: ['junction', 'ic', 'station'],       maxKm: 1.2,  timeMin: 10 },
  { kindsA: ['airport'],            kindsB: ['station', 'shinkansen_station', 'ic', 'junction'], maxKm: 1.5, timeMin: 12 },
];

// 白紙スタート用の初期資金（5,000億円：現代の広域インフラを自由に計画できる水準）
export const START_MONEY = 5e11;

// 暫定シミュレーション固定値（Phase 2 の空間経済モデル導入まで使用）
export const MAX_LEVEL = 5;
export const IMMIGRATION_BASE = 0.45;
export const FARM_YIELD = 1.2;
