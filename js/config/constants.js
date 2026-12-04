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
export const INFRA_EDGES = {
  arterial: {
    name: '主要幹線道路',
    mode: 'road',
    maxSpeedKmh: 60,
    rCapKm: 0.35,
    defaultTracks: 2,
    capacityPerTrack: 12000,
    perKm: 1.5e8,
    upkeepRate: 0.02,
    color: '#5c6378',
    width: 3,
    directAccess: true,
  },
  highway: {
    name: '高速道路',
    mode: 'road',
    maxSpeedKmh: 100,
    rCapKm: 1.2,
    defaultTracks: 4,
    capacityPerTrack: 18000,
    perKm: 8.0e8,
    upkeepRate: 0.025,
    color: '#ff7a59',
    width: 4,
    directAccess: false,
  },
  rail: {
    name: '鉄道（在来線）',
    mode: 'rail',
    maxSpeedKmh: 120,
    rCapKm: 0.6,
    defaultTracks: 2,
    capacityPerTrack: 45000,
    perKm: 6.0e8,
    upkeepRate: 0.03,
    color: '#2a2540',
    width: 3,
    directAccess: false,
  },
  shinkansen: {
    name: '新幹線',
    mode: 'rail',
    maxSpeedKmh: 300,
    rCapKm: 4.0,
    defaultTracks: 2,
    capacityPerTrack: 70000,
    perKm: 2.5e9,
    upkeepRate: 0.03,
    color: '#d43b8f',
    width: 4,
    directAccess: false,
  },
};

// 現代インフラのノード種別定義
export const INFRA_NODES = {
  junction:           { name: '交差点・分岐', mode: 'road', cost: 0,      upkeep: 0,      capacity: 60000,  catchmentKm: 0.8, isFacility: false },
  rail_junction:      { name: '分岐点',       mode: 'rail', cost: 0,      upkeep: 0,      capacity: 120000, catchmentKm: 0,   isFacility: false },
  ic:                 { name: '高速IC',       mode: 'road', cost: 1.2e9,  upkeep: 3.0e7,  capacity: 50000,  catchmentKm: 2.5, isFacility: true },
  station:            { name: '駅',           mode: 'rail', cost: 1.5e9,  upkeep: 5.0e7,  capacity: 60000,  catchmentKm: 1.5, isFacility: true },
  shinkansen_station: { name: '新幹線駅',     mode: 'rail', cost: 8.0e9,  upkeep: 2.0e8,  capacity: 100000, catchmentKm: 2.5, isFacility: true },
  port:               { name: '港湾',         mode: 'sea',  cost: 5.0e9,  upkeep: 1.2e8,  capacity: 80000,  catchmentKm: 3.0, isFacility: true },
  airport:            { name: '空港',         mode: 'air',  cost: 1.5e10, upkeep: 3.5e8,  capacity: 120000, catchmentKm: 4.0, isFacility: true },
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
