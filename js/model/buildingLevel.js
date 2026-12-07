// 建物のレベル（Lv1〜5）と衰退（高家賃の警告 → 空き家 → 廃墟）。CS2 風。
// 連続成長（dev）の上に段階を重ねる：地価・公共サービス・教育が揃うと段階が上がり、
// 税が高すぎる・サービスが足りないと衰退が進む。DOM 非依存
import { effectiveCoverage } from './services.js';

export const MAX_LEVEL = 5;
export const BUILDING_STATUS = [
  { id: 'ok',        name: '健全',         icon: '' },
  { id: 'warn',      name: '高家賃の警告', icon: '⚠️' },
  { id: 'vacant',    name: '空き家',       icon: '🏚️' },
  { id: 'abandoned', name: '廃墟',         icon: '💀' },
];
// 状態ごとの入居率（空き家は 6 割、廃墟は 0）
export const OCCUPANCY = [1, 1, 0.6, 0];
const LEVEL_UP_MONTHS = 6;
const LEVEL_DOWN_MONTHS = 12;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 段階の目安（0..1）：地価・サービス・教育・開発度
export function levelScore(cell) {
  const lv = cell.landValue > 0 ? cell.landValue : 15000;
  const lvNorm = clamp((Math.log10(lv) - 4.2) / 1.6, 0, 1);
  const edu = Number.isFinite(cell.svc?.education) ? cell.svc.education : 0;
  return 0.35 * lvNorm + 0.35 * effectiveCoverage(cell) + 0.15 * edu + 0.15 * (cell.dev || 0);
}
export const targetLevel = (cell) => clamp(1 + Math.floor(levelScore(cell) * MAX_LEVEL), 1, MAX_LEVEL);

// 衰退の圧力：税率（地区の上下込み）が 12% を超えた分と、高密度なのにサービスが足りない分
export function distressPressure(cell, group, taxRate) {
  const taxTerm = Math.max(0, (taxRate - 12) / 6);
  let svcTerm = 0;
  if ((group === 'R' || group === 'C' || group === 'O') && (cell.dev || 0) > 0.6 && Number.isFinite(cell.svcCov)) {
    svcTerm = clamp((0.35 - cell.svcCov) / 0.35, 0, 1) * 0.6;
  }
  return { total: taxTerm + svcTerm, tax: taxTerm, svc: svcTerm };
}

export function statusOf(distress, prev = 0) {
  if (distress >= 1 || (prev === 3 && distress >= 0.7)) return 3;
  if (distress >= 0.6) return 2;
  if (distress >= 0.25) return 1;
  return 0;
}

// 月 1 回：段階と衰退を進める。戻り値は状態（0..3）
export function stepBuildingLevel(cell, group, taxRate) {
  const dev = cell.dev || 0;
  if (group === 'A' || !(dev > 0.04)) {
    cell.blv = 1; cell.blvT = 0; cell.distress = 0; cell.bst = 0;
    return 0;
  }
  const taxTerm = taxRate > 12 ? (taxRate - 12) / 6 : 0;
  let svcTerm = 0;
  if ((group === 'R' || group === 'C' || group === 'O') && dev > 0.6 && Number.isFinite(cell.svcCov)) {
    svcTerm = cell.svcCov < 0.35 ? ((0.35 - cell.svcCov) / 0.35) * 0.6 : 0;
  }
  const totalP = taxTerm + svcTerm;
  cell.distressCause = taxTerm >= svcTerm ? 'tax' : 'svc';
  let d = cell.distress || 0;
  d = totalP > 0.2 ? d + 0.05 * (totalP < 2 ? totalP : 2) : d - 0.06;
  cell.distress = d < 0 ? 0 : d > 1.2 ? 1.2 : d;
  const prevBst = cell.bst || 0;
  const bst = cell.distress >= 1 || (prevBst === 3 && cell.distress >= 0.7) ? 3
    : cell.distress >= 0.6 ? 2
    : cell.distress >= 0.25 ? 1 : 0;
  cell.bst = bst;

  const cur = cell.blv || 1;
  const lv = cell.landValue > 0 ? cell.landValue : 15000;
  const lvNorm = clamp((Math.log10(lv) - 4.2) / 1.6, 0, 1);
  const edu = Number.isFinite(cell.svc?.education) ? cell.svc.education : 0;
  const effCov = Number.isFinite(cell.svcCov) && cell.svcCov > 0.25 ? cell.svcCov : 0.25;
  const score = 0.35 * lvNorm + 0.35 * effCov + 0.15 * edu + 0.15 * dev;
  let tgt = 1 + Math.floor(score * MAX_LEVEL);
  if (tgt < 1) tgt = 1; else if (tgt > MAX_LEVEL) tgt = MAX_LEVEL;
  if (bst >= 2 && tgt > cur) tgt = cur;
  let t = cell.blvT || 0;
  if (tgt > cur) t = (t > 0 ? t : 0) + 1;
  else if (tgt < cur) t = (t < 0 ? t : 0) - 1;
  else t = 0;
  if (t >= LEVEL_UP_MONTHS) { cell.blv = cur + 1; t = 0; }
  else if (t <= -LEVEL_DOWN_MONTHS) { cell.blv = cur - 1; t = 0; }
  else cell.blv = cur;
  cell.blvT = t;
  return bst;
}

export const occupancyOf = (cell) => OCCUPANCY[cell.bst || 0] ?? 1;
// 段階による税収の倍率（Lv1 0.95 〜 Lv5 1.15）
export const levelTaxMult = (cell) => 0.9 + 0.05 * (cell.blv || 1);
