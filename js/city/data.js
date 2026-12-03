// 北海道版の初期データと決まりごと

export const REGION = { west: 139.3, east: 145.9, south: 41.3, north: 45.6, refLat: 43.2 };
export const START_YEAR = 2026;

// 集落の暫定初期データ（#03 で白紙＋最小ゲートウェイ構成へ置換予定）
export const SETTLEMENTS = [
  ['函館', 140.729, 41.768, 25000, true],
  ['松前', 140.108, 41.430, 6000, true],
  ['江差', 140.127, 41.869, 7000, true],
  ['森', 140.574, 42.108, 1500, false],
  ['八雲', 140.267, 42.253, 300, false],
  ['寿都', 140.232, 42.790, 3000, false],
  ['岩内', 140.512, 42.980, 3000, false],
  ['小樽', 140.995, 43.192, 3000, true],
  ['札幌', 141.350, 43.062, 1000, false],
  ['石狩', 141.318, 43.172, 1500, false],
  ['厚田', 141.432, 43.398, 800, false],
  ['増毛', 141.522, 43.852, 2000, false],
  ['留萌', 141.640, 43.940, 800, false],
  ['苫前', 141.650, 44.307, 500, false],
  ['宗谷', 141.680, 45.410, 400, false],
  ['室蘭', 140.973, 42.316, 800, true],
  ['勇払', 141.700, 42.620, 500, false],
  ['千歳', 141.652, 42.821, 300, false],
  ['浦河', 142.770, 42.168, 1500, false],
  ['様似', 142.930, 42.127, 500, false],
  ['広尾', 143.312, 42.285, 500, false],
  ['釧路', 144.382, 42.984, 1500, true],
  ['厚岸', 144.848, 43.049, 1500, false],
  ['根室', 145.585, 43.330, 3000, true],
  ['網走', 144.270, 44.020, 500, false],
  ['紋別', 143.355, 44.357, 300, false],
].map(([name, lon, lat, pop, port], id) => ({ id, name, lon, lat, pop, port }));

// 区画の種類
export const ZONES = {
  R: { name: '住宅', color: '#5fc28a', dark: '#1f7a4c' },
  C: { name: '商業', color: '#5b8cff', dark: '#2147b8' },
  I: { name: '工業', color: '#f2d43d', dark: '#9c8200' },
  A: { name: '農地', color: '#c9e59a', dark: '#6f8f35' },
};
// 区画（約80m四方）一つあたりの住む人・働く人（段階 0〜5）
export const CAP = {
  R: [0, 10, 30, 80, 200, 500],
  C: [0, 5, 15, 40, 100, 250],
  I: [0, 10, 25, 50, 90, 150],
  A: [0, 3, 4, 5, 6, 7],
};

// 時代進行を廃止し、最初から現代水準の固定値で動作させる（Phase 2 で新シミュレーションへ移行）
export const MAX_LEVEL = 5;
export const IMMIGRATION_BASE = 0.35;
export const FARM_YIELD = 1.2;

// 道と線路の種類（最初からすべて使用可能）
export const WAYS = {
  road:       { name: '道',       kind: 'road', perKm: 6000,   speed: 6,   color: '#a39587', width: 2,   frontage: true },
  paved:      { name: '舗装道路', kind: 'road', perKm: 25000,  speed: 40,  color: '#6e6880', width: 3,   frontage: true },
  highway:    { name: '高速道路', kind: 'road', perKm: 200000, speed: 90,  color: '#ff7a59', width: 4,   frontage: false },
  rail:       { name: '鉄道',     kind: 'rail', perKm: 50000,  speed: 60,  color: '#2a2540', width: 3,   frontage: false },
  shinkansen: { name: '新幹線',   kind: 'rail', perKm: 500000, speed: 260, color: '#d43b8f', width: 4,   frontage: false },
};
export const STATION_COST = 15000;
export const PORT_COST = 80000;
export const R_CAP_KM = { road: 0.15, paved: 0.3, highway: 1.0, rail: 0.6, shinkansen: 4.0 };

// 税（1人・1年あたりの円）
export const TAX = { R: 2, C: 4, I: 4, A: 1 };
export const START_MONEY = 60000;

// 公共の建物。区画一つに建てる。radius の内側の地価を上げ、建物が大きく育つための条件にもなる
export const SERVICES = {
  park:     { name: '公園',   char: '園', color: '#7fcf6b', cost: 3000,  upkeep: 300,  radius: 0.6, value: 0.2 },
  school:   { name: '学校',   char: '学', color: '#ff9a52', cost: 12000, upkeep: 1500, radius: 1.5, value: 0.08 },
  office:   { name: '役場',   char: '役', color: '#8e7cf0', cost: 15000, upkeep: 2000, radius: 2.5, value: 0.08 },
  hospital: { name: '病院',   char: '病', color: '#ef5a7a', cost: 30000, upkeep: 4000, radius: 2.0, value: 0.1 },
  power:    { name: '発電所', char: '電', color: '#4b4d5e', cost: 60000, upkeep: 6000, radius: 6.0, value: 0 },
};
// 段階を上げるのに必要な建物（その区画が建物の radius の内側にあること）
export const NEEDS = {
  R: { 3: 'school', 4: 'hospital', 5: 'park' },
  C: { 3: 'office', 4: 'power' },
  I: { 3: 'power' },
  A: {},
};
