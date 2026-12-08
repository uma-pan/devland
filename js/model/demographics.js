// 市民の属性（D4）：年齢層（子ども・生産年齢・高齢者）と学歴（大卒率）。DOM 非依存
// ・街区ごとに住民の平均居住年数（resAge）を持ち、年月とともに高齢化する。新しく入居する世帯は若い（平均を引き下げる）
// ・子どもが多いほど教育、高齢者が多いほど医療のサービス需要が増える
// ・教育サービスのカバー率と大学の有無で大卒率が決まり、大卒率が高いほどオフィスの立地需要が増える
// ・生産年齢人口の割合が働き手（労働力）になる
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// 施設がなくても県・隣町の学校に通える（公共サービスの最低カバー率と同じ 25%）
const BASE_EDU = 0.25;
const eduOf = (cell) => Math.max(BASE_EDU, Number(cell?.svc?.education) || 0);

export const LABOR_PARTICIPATION = 0.8;

// 街区の年齢構成（割合）
export function cellAgeMix(cell) {
  const y = cell?.resAge || 0;
  const z = cell?.zone;
  const zoneAdj = z === 'R_HIGH' ? -0.03 : z === 'R_LOW' ? 0.03 : z === 'A' ? 0.08 : 0;
  const elderly = clamp(0.18 + 0.006 * y + zoneAdj, 0.1, 0.5);
  const edu = eduOf(cell);
  const child = clamp(0.16 - 0.0025 * y + 0.03 * (edu - 0.5) - (z === 'R_HIGH' ? 0.02 : 0), 0.06, 0.2);
  return { child, working: 1 - child - elderly, elderly };
}

// 大卒率（生産年齢人口のうち）
export function cellCollegeShare(cell, hasUniversity = false) {
  const edu = eduOf(cell);
  return clamp(0.12 + 0.36 * edu + (hasUniversity ? 0.08 : 0), 0.08, 0.65);
}

// サービス需要の倍率：高齢者が多いと医療、子どもが多いと教育
export const healthDemandMult = (mix) => 0.7 + 1.5 * mix.elderly;
export const educationDemandMult = (mix) => 0.4 + 3.5 * mix.child;

// 大卒率 → オフィス需要の倍率（大卒率 25% で 1）
export const officeDemandMult = (college) => clamp(0.7 + 1.2 * college, 0.7, 1.5);

// 毎月：居住年数を months か月進め、転入者（増えた人口）は居住 0 年として平均に混ぜる
export function ageCells(mesh, months = 1) {
  const dy = months / 12;
  for (const c of mesh.cells.values()) {
    const p = c.pop || 0;
    if (p <= 0) { c.resAge = 0; c._prevPop = 0; continue; }
    const prev = c._prevPop ?? p;
    let a = (c.resAge || 0) + dy;
    if (p > prev && prev >= 0) a = (a * prev) / p;
    c.resAge = Math.min(80, a);
    c._prevPop = p;
  }
}

export function computeDemographics(world) {
  const hasUniversity = !!world.buildings?.all?.().some((b) => b.kind === 'university');
  const uniBonus = hasUniversity ? 0.08 : 0;
  let pop = 0, child = 0, working = 0, elderly = 0, college = 0, ageSum = 0;
  for (const c of world.mesh.cells.values()) {
    const p = c.pop || 0;
    if (p <= 0) continue;
    const y = c.resAge || 0;
    const z = c.zone;
    const zoneAdj = z === 'R_HIGH' ? -0.03 : z === 'R_LOW' ? 0.03 : z === 'A' ? 0.08 : 0;
    let el = 0.18 + 0.006 * y + zoneAdj;
    if (el < 0.1) el = 0.1; else if (el > 0.5) el = 0.5;
    const eduRaw = c.svc ? (c.svc.education || 0) : 0;
    const edu = eduRaw > BASE_EDU ? eduRaw : BASE_EDU;
    let ch = 0.16 - 0.0025 * y + 0.03 * (edu - 0.5) - (z === 'R_HIGH' ? 0.02 : 0);
    if (ch < 0.06) ch = 0.06; else if (ch > 0.2) ch = 0.2;
    const wk = 1 - ch - el;
    let cs = 0.12 + 0.36 * edu + uniBonus;
    if (cs < 0.08) cs = 0.08; else if (cs > 0.65) cs = 0.65;
    const mix = c.ageMix;
    if (mix) { mix.child = ch; mix.working = wk; mix.elderly = el; }
    else c.ageMix = { child: ch, working: wk, elderly: el };
    c.college = cs;
    pop += p;
    child += p * ch;
    working += p * wk;
    elderly += p * el;
    college += p * wk * cs;
    ageSum += p * y;
  }
  const sh = (x) => (pop > 0 ? x / pop : 0);
  const collegeShare = working > 0 ? college / working : 0.25;
  return {
    pop,
    child: Math.round(child),
    working: Math.round(working),
    elderly: Math.round(elderly),
    childShare: sh(child),
    workingShare: pop > 0 ? sh(working) : 0.66,
    elderlyShare: sh(elderly),
    collegeShare,
    college: Math.round(college),
    avgResYears: sh(ageSum),
    hasUniversity,
    workforce: working * LABOR_PARTICIPATION,
    officeMult: officeDemandMult(pop > 0 ? collegeShare : 0.25),
  };
}
