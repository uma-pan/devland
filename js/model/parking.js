// 駐車：拠点（OD のノード）ごとに駐車容量を持たせる。都心（高密度の商業・業務）は
// 駐車場が少なく、車で来る人が多いと「駐車場探し」の不効用で鉄道・バスに移る。
// 立体駐車場を建てると容量が増えて車が増える（渋滞は増える）。DOM 非依存
import { UTIL_PER_YEN } from './fares.js';

// 用途ごとの駐車台数（従業者・住民 1 人あたり）
const SPACES = {
  C_HIGH: { job: 0.3, pop: 0.2 },
  O_HIGH: { job: 0.2, pop: 0.2 },
  C_LOW:  { job: 1.2, pop: 0.5 },
  R_HIGH: { job: 0.8, pop: 0.35 },
  R_MID:  { job: 1.0, pop: 0.5 },
  R_LOW:  { job: 1.5, pop: 0.8 },
};
const DEFAULT_SPACES = { job: 1.5, pop: 0.8 };
export const PARKING_TURNOVER = 1.5;   // 1 台分が 1 日に受け入れる来訪車
export const GARAGE_TURNOVER = 2.5;    // 立体駐車場は回転が良い
export const GARAGE_REACH_KM = 1.2;

export function cellParkingSpaces(cell) {
  const r = SPACES[cell.zone] || DEFAULT_SPACES;
  const j = cell.jobs || {};
  const jobs = (j.commercial || 0) + (j.office || 0) + (j.industry || 0) + (j.agriculture || 0);
  return jobs * r.job + (cell.pop || 0) * r.pop;
}

// 不足率 → 車の不効用（ratio 2 で約 6 分相当）
export const parkingShortPen = (ratio) => Math.max(0, Math.min(1, (ratio - 1) * 0.6));
// 駐車料金（円）→ 不効用
export const parkingFeePen = (yen) => (yen || 0) * UTIL_PER_YEN;
