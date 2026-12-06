// 現代版リアルマップ国土開発シミュレーターの共通定数

export const START_YEAR = 2026;
export const CELL_KM = 0.25; // 250m 四方メッシュ（面積 6.25 ha）
export const TAZ_STRIDE = 4; // 4×4 セル = 1km 四方を基本の集計ゾーン(TAZ)・広域集約単位とする

// 250m セル単位の日本式・用途地域定義（包括的混在ルール・国交省カラー・容積率・高さ制限）
// キー名は既存セーブ互換を維持し、日本の都市計画法に基づく混在用途・高さ上限を再現する
export const MESH_ZONES = {
  R_LOW: {
    name: '低層住居専用地域', short: '低層住', group: 'R', density: 'low',
    color: '#39b56a', dark: '#1f7a44', far: 100, maxHeightM: 12,
    note: '戸建て中心・高さ12m制限の閑静な住宅地',
    maxPop: 480, maxJobs: { commercial: 20, office: 0, industry: 0, agriculture: 0 },
  },
  R_HIGH: {
    name: '中高層住居専用地域', short: '中高層', group: 'R', density: 'high',
    color: '#7dd87d', dark: '#2d8640', far: 300, maxHeightM: 45,
    note: 'マンション・アパート＋小規模店舗（高さ45m）',
    maxPop: 2400, maxJobs: { commercial: 140, office: 20, industry: 0, agriculture: 0 },
  },
  C_LOW: {
    name: '住居地域', short: '住居', group: 'C', density: 'low',
    color: '#f2e35c', dark: '#a38d00', far: 300, maxHeightM: 60,
    note: '住宅＋ロードサイド商業・小規模オフィス混在',
    maxPop: 1050, maxJobs: { commercial: 420, office: 160, industry: 0, agriculture: 0 },
  },
  C_HIGH: {
    name: '近隣商業地域', short: '近商', group: 'C', density: 'high',
    color: '#f89b6c', dark: '#c25422', far: 400, maxHeightM: 90,
    note: '駅前商店街・スーパー＋中層マンション・事務所混在',
    maxPop: 520, maxJobs: { commercial: 1650, office: 480, industry: 0, agriculture: 0 },
  },
  O_HIGH: {
    name: '商業地域', short: '商業', group: 'O', density: 'high',
    color: '#f2668b', dark: '#b52852', far: 1000, maxHeightM: 240,
    note: '都心超高層オフィス・百貨店・タワマンが混在可能',
    maxPop: 380, maxJobs: { commercial: 1350, office: 3100, industry: 0, agriculture: 0 },
  },
  I_LIGHT: {
    name: '準工業地域', short: '準工', group: 'I', density: 'low',
    color: '#9c7cf4', dark: '#5b3bc4', far: 300, maxHeightM: 55,
    note: '町工場・物流倉庫＋住宅・店舗も混在できる複合地域',
    maxPop: 380, maxJobs: { commercial: 160, office: 110, industry: 620, agriculture: 0 },
  },
  I_HEAVY: {
    name: '工業専用地域', short: '工専', group: 'I', density: 'high',
    color: '#5aa9e6', dark: '#1e6aa8', far: 200, maxHeightM: 45,
    note: '大規模工場・コンビナート専用（住宅建設不可）',
    maxPop: 0, maxJobs: { commercial: 0, office: 30, industry: 1020, agriculture: 0 },
  },
  A: {
    name: '市街化調整・農林', short: '調整/農', group: 'A', density: 'low',
    color: '#b8d87a', dark: '#638528', far: 50, maxHeightM: 10,
    note: '田園・農林水産業・市街化抑制区域',
    maxPop: 20, maxJobs: { commercial: 0, office: 0, industry: 0, agriculture: 35 },
  },
};

// 現代広域インフラ（骨格エッジ）の定義
// 既存キー (arterial / highway / rail / shinkansen) は v3 セーブ互換のため維持する
export const INFRA_EDGES = {
  local_road: {
    name: '2車線市道',
    short: '市道(2車線)',
    mode: 'road',
    lanes: 2,
    maxSpeedKmh: 45,
    rCapKm: 14,
    defaultTracks: 2,
    capacityPerTrack: 6000, // 合計 12,000/日
    perKm: 0.6e8,
    upkeepRate: 0.018,
    color: '#8892a4',
    width: 2.2,
    directAccess: true,
    icon: '🛤️',
    accent: '#64748b',
    tag: '45km/h・1.2万/日',
    desc: '低コストで郊外や住宅地を結ぶ2車線の生活幹線道路。沿道から街路が伸長します。',
  },
  arterial: {
    name: '主要幹線道路',
    short: '主要幹線(4車線)',
    mode: 'road',
    lanes: 4,
    maxSpeedKmh: 60,
    rCapKm: 20,
    defaultTracks: 4,
    capacityPerTrack: 7000, // 合計 28,000/日
    perKm: 1.6e8,
    upkeepRate: 0.02,
    color: '#5c6378',
    width: 3.1,
    directAccess: true,
    icon: '🛣️',
    accent: '#475569',
    tag: '60km/h・2.8万/日',
    desc: '国道級の標準的な4車線幹線道路。建設費と輸送力のバランスに優れます。',
  },
  avenue: {
    name: '大通り（6車線）',
    short: '大通り(6車線)',
    mode: 'road',
    lanes: 6,
    maxSpeedKmh: 70,
    rCapKm: 24,
    defaultTracks: 6,
    capacityPerTrack: 9000, // 合計 54,000/日
    perKm: 3.6e8,
    upkeepRate: 0.022,
    color: '#384666',
    width: 4.2,
    directAccess: true,
    icon: '🏙️',
    accent: '#2563eb',
    tag: '70km/h・5.4万/日',
    desc: '中央分離帯を備えた6車線の都市大動脈。都心部の大交通量を直接さばけます。',
  },
  bypass: {
    name: '都市バイパス',
    short: 'バイパス(高規格)',
    mode: 'road',
    lanes: 4,
    maxSpeedKmh: 85,
    rCapKm: 28,
    defaultTracks: 4,
    capacityPerTrack: 17000, // 合計 68,000/日
    perKm: 5.2e8,
    upkeepRate: 0.023,
    color: '#f59e0b',
    width: 3.7,
    directAccess: false,
    icon: '🚧',
    accent: '#d97706',
    tag: '85km/h・6.8万/日・IC接続',
    desc: '信号なしで都市を迂回する高規格自動車専用道路。高速道路より安価で、高速ICで接続します。',
  },
  highway: {
    name: '高速道路（4車線）',
    short: '高速道路(4車線)',
    mode: 'road',
    lanes: 4,
    maxSpeedKmh: 100,
    rCapKm: 35,
    defaultTracks: 4,
    capacityPerTrack: 20000, // 合計 80,000/日
    perKm: 8.5e8,
    upkeepRate: 0.025,
    color: '#ff7a59',
    width: 4.3,
    directAccess: false,
    icon: '🛣️',
    accent: '#ea580c',
    tag: '100km/h・8.0万/日・IC接続',
    desc: '都市間を高速に結ぶ標準4車線の高速道路。高速ICを配置して一般幹線と接続します。',
  },
  highway_wide: {
    name: '大動脈高速（6車線）',
    short: '大動脈高速(6車線)',
    mode: 'road',
    lanes: 6,
    maxSpeedKmh: 120,
    rCapKm: 45,
    defaultTracks: 6,
    capacityPerTrack: 25000, // 合計 150,000/日
    perKm: 1.5e9,
    upkeepRate: 0.028,
    color: '#e11d48',
    width: 5.4,
    directAccess: false,
    icon: '⚡',
    accent: '#e11d48',
    tag: '120km/h・15万/日・IC接続',
    desc: 'メガシティや大港湾・空港を結ぶ超高規格6車線高速道路。圧倒的な輸送容量を誇ります。',
  },
  rail: {
    name: '鉄道（在来線）',
    short: '在来線（複線）',
    mode: 'rail',
    lanes: 2,
    maxSpeedKmh: 120,
    rCapKm: 28,
    defaultTracks: 2,
    capacityPerTrack: 45000,
    perKm: 6.0e8,
    upkeepRate: 0.03,
    color: '#2a2540',
    width: 3,
    directAccess: false,
    icon: '🚆',
    accent: '#312e81',
    tag: '120km/h・9.0万/日',
    desc: '通勤・都市間輸送の基幹となる複線在来線。鉄道駅を配置して周辺開発を促進します。',
  },
  shinkansen: {
    name: '新幹線',
    short: '新幹線',
    mode: 'rail',
    lanes: 2,
    maxSpeedKmh: 300,
    rCapKm: 60,
    defaultTracks: 2,
    capacityPerTrack: 70000,
    perKm: 2.5e9,
    upkeepRate: 0.03,
    color: '#d43b8f',
    width: 4,
    directAccess: false,
    icon: '🚅',
    accent: '#db2777',
    tag: '300km/h・14万/日',
    desc: '広域拠点を超高速で結ぶ新幹線。大カーブほど設計最高速度を活かせます。',
  },
};

export const ROAD_EDGE_KINDS = ['local_road', 'arterial', 'avenue', 'bypass', 'highway', 'highway_wide'];
export const RAIL_EDGE_KINDS = ['rail', 'shinkansen'];

// 現代インフラのノード種別定義
export const INFRA_NODES = {
  junction:           { name: '交差点・分岐', mode: 'road', cost: 0,      upkeep: 0,      capacity: 60000,  catchmentKm: 0.8, isFacility: false },
  rail_junction:      { name: '分岐点',       mode: 'rail', cost: 0,      upkeep: 0,      capacity: 120000, catchmentKm: 0,   isFacility: false },
  ic:                 { name: '高速IC',       mode: 'road', cost: 1.2e9,  upkeep: 3.0e7,  capacity: 50000,  catchmentKm: 2.5, isFacility: true, icon: '🔁', accent: '#ea580c', tag: '容量5万/日・高速/バイパス上', desc: '高速道路・都市バイパスと一般幹線道路を結ぶインターチェンジ。' },
  station:            { name: '鉄道駅',       mode: 'rail', cost: 1.5e9,  upkeep: 5.0e7,  capacity: 60000,  catchmentKm: 1.5, isFacility: true, icon: '🚉', accent: '#312e81', tag: '容量6万/日・在来線上', desc: '在来線上に設置する駅。半径1.5km圏内の到達性と地価を押し上げます。' },
  shinkansen_station: { name: '新幹線駅',     mode: 'rail', cost: 8.0e9,  upkeep: 2.0e8,  capacity: 100000, catchmentKm: 2.5, isFacility: true, icon: '🚅', accent: '#db2777', tag: '容量10万/日・新幹線上', desc: '新幹線上に設置する広域ハブ駅。在来線や幹線と自動乗換で連携します。' },
  port:               { name: '港湾',         mode: 'sea',  cost: 5.0e9,  upkeep: 1.2e8,  capacity: 80000,  catchmentKm: 3.0, isFacility: true, icon: '⚓', accent: '#1d4ed8', tag: '容量8万/日・海岸沿い', desc: '海上物流と広域交易のゲートウェイ。工業・商業の貨物輸送を強力に支えます。' },
  airport:            { name: '空港',         mode: 'air',  cost: 1.5e10, upkeep: 3.5e8,  capacity: 120000, catchmentKm: 4.0, isFacility: true, icon: '✈️', accent: '#0284c7', tag: '容量12万/日・平坦地', desc: '全国・海外と結ぶ航空拠点。業務・観光需要と周辺地価を大きく引き上げます。' },
};

// 異モード間・幹線間の自動乗換リンク設定（半径 km と乗換抵抗 分）
export const TRANSFER_RULES = [
  { kindsA: ['station'],            kindsB: ['junction', 'ic'],                  maxKm: 0.8, timeMin: 5 },
  { kindsA: ['shinkansen_station'], kindsB: ['station'],                         maxKm: 0.8, timeMin: 7 },
  { kindsA: ['shinkansen_station'], kindsB: ['junction', 'ic'],                  maxKm: 1.0, timeMin: 8 },
  { kindsA: ['port'],               kindsB: ['junction', 'ic', 'station'],       maxKm: 1.2, timeMin: 10 },
  { kindsA: ['airport'],            kindsB: ['station', 'shinkansen_station', 'ic', 'junction'], maxKm: 1.5, timeMin: 12 },
];

// 白紙スタート用の初期資金（5,000億円：現代の広域インフラを自由に計画できる水準）
export const START_MONEY = 5e11;

// 暫定シミュレーション固定値（Phase 2 の空間経済モデル導入まで使用）
export const MAX_LEVEL = 5;
export const IMMIGRATION_BASE = 0.45;
export const FARM_YIELD = 1.2;
