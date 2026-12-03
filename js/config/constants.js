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

// 白紙スタート用の初期資金（最初のゲートウェイから骨格と街を立ち上げるための暫定値）
export const START_MONEY = 300000;

// 暫定シミュレーション固定値（Phase 2 の空間経済モデル導入まで使用）
export const MAX_LEVEL = 5;
export const IMMIGRATION_BASE = 0.45;
export const FARM_YIELD = 1.2;
