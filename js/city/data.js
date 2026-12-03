// 現行の区画・インフラ定義（Phase 1〜2 でメッシュ／インフラグラフ定義へ順次移行）
import { getRegion } from '../config/regions.js';

export { START_YEAR, START_MONEY, MAX_LEVEL, IMMIGRATION_BASE, FARM_YIELD } from '../config/constants.js';
export const REGION = { ...getRegion().bounds, refLat: getRegion().refLat };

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
