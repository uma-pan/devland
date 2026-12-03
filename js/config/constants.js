// 現代版リアルマップ国土開発シミュレーターの共通定数

export const START_YEAR = 2026;
export const CELL_KM = 0.25; // 250m 四方メッシュ（面積 6.25 ha）
export const TAZ_STRIDE = 4; // 4×4 セル = 1km 四方を基本の集計ゾーン(TAZ)・広域集約単位とする

// 250m セル単位のゾーニング定義（dev = 1.0 時の収容上限）
export const MESH_ZONES = {
  R_LOW:   { name: '低密度住宅', short: '低住', group: 'R', density: 'low',  color: '#86d9a8', dark: '#2e8b57', maxPop: 450,  maxJobs: { commercial: 20, office: 0, industry: 0, agriculture: 0 } },
  R_HIGH:  { name: '高密度住宅', short: '高住', group: 'R', density: 'high', color: '#3cb371', dark: '#145a32', maxPop: 2500, maxJobs: { commercial: 120, office: 0, industry: 0, agriculture: 0 } },
  C_LOW:   { name: '近隣商業',   short: '低商', group: 'C', density: 'low',  color: '#82abff', dark: '#2c5cc5', maxPop: 60,   maxJobs: { commercial: 250, office: 20, industry: 0, agriculture: 0 } },
  C_HIGH:  { name: '広域商業',   short: '高商', group: 'C', density: 'high', color: '#3b73ff', dark: '#16358c', maxPop: 150,  maxJobs: { commercial: 1800, office: 200, industry: 0, agriculture: 0 } },
  O_HIGH:  { name: 'オフィス業務', short: '業務', group: 'O', density: 'high', color: '#9b72ff', dark: '#4a24a8', maxPop: 50,   maxJobs: { commercial: 150, office: 3200, industry: 0, agriculture: 0 } },
  I_LIGHT: { name: '軽工業・物流', short: '軽工', group: 'I', density: 'low',  color: '#f5dc62', dark: '#a88c00', maxPop: 0,    maxJobs: { commercial: 0, office: 30, industry: 600, agriculture: 0 } },
  I_HEAVY: { name: '重化学工業', short: '重工', group: 'I', density: 'high', color: '#e6a82e', dark: '#8c5a00', maxPop: 0,    maxJobs: { commercial: 0, office: 20, industry: 900, agriculture: 0 } },
  A:       { name: '農林水産業', short: '農林', group: 'A', density: 'low',  color: '#c4e38d', dark: '#638528', maxPop: 15,   maxJobs: { commercial: 0, office: 0, industry: 0, agriculture: 30 } },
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

// 白紙スタート用の初期資金（最初のゲートウェイから骨格と街を立ち上げるための暫定値）
export const START_MONEY = 300000;

// 暫定シミュレーション固定値（Phase 2 の空間経済モデル導入まで使用）
export const MAX_LEVEL = 5;
export const IMMIGRATION_BASE = 0.45;
export const FARM_YIELD = 1.2;
