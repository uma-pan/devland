// 施設のモジュール拡張：駅・空港・病院・大学などに付帯施設を増設する（今の駅レベルアップを一般化）。
// 効果は「定員・容量の倍率」「雇用」「駅までのアクセス時間の倍率」「集客」など。DOM 非依存
export const MODULES = {
  // ----- 駅 -----
  station_building: { host: 'station', icon: '🏬', name: '駅ビル', cost: 6.0e9, upkeep: 1.5e8,
    jobs: { commercial: 600, office: 200 }, attract: 1500, lvBoost: 0.08,
    desc: '駅に商業ビルを併設。駅前の地価が上がり、買い物客・従業者が駅に集まります。' },
  bus_terminal: { host: 'station', icon: '🚌', name: '駅前バスターミナル', cost: 2.5e9, upkeep: 6.0e7, accessMult: 0.75,
    desc: '駅前広場にバスの乗り場を集約。周辺から駅までの時間が 25% 短くなります。' },
  bike_parking: { host: 'station', icon: '🚲', name: '駐輪場', cost: 4.0e8, upkeep: 1.0e7, accessMult: 0.88,
    desc: '自転車で駅に来やすくなり、駅までの時間が 12% 短くなります。安価で効果的。' },
  // ----- 空港 -----
  runway2: { host: 'airport', icon: '🛫', name: '第2滑走路', cost: 2.5e10, upkeep: 4.0e8, capMult: 1.6,
    desc: '発着回数を増やし、空港の処理容量が 1.6 倍になります。' },
  cargo_terminal: { host: 'airport', icon: '📦', name: '航空貨物ターミナル', cost: 6.0e9, upkeep: 1.5e8, cargoFee: 30000,
    desc: '航空貨物を扱う上屋。空港が貨物の行き先になり、取扱量に応じた使用料収入が入ります。' },
  // ----- 港湾 -----
  container_berth: { host: 'port', icon: '🏗️', name: 'コンテナ埠頭', cost: 1.2e10, upkeep: 2.5e8, capMult: 1.5, cargoFee: 8000,
    desc: 'ガントリークレーンのある大型岸壁。港の容量が 1.5 倍になり、貨物の取扱料収入が入ります。' },
  // ----- 特別建物 -----
  hospital_ward: { host: 'hospital', icon: '🛏️', name: '病棟増築', cost: 5.0e9, upkeep: 2.0e8, svcCapMult: 1.6, jobs: { office: 300 },
    desc: '病床を増やし、医療の定員が 1.6 倍になります。' },
  clinic_annex: { host: 'clinic', icon: '🩹', name: '分院', cost: 8.0e8, upkeep: 4.0e7, svcCapMult: 1.5, jobs: { office: 30 },
    desc: '診療所の診察室を増やし、定員が 1.5 倍になります。' },
  research_wing: { host: 'university', icon: '🔬', name: '研究棟', cost: 7.0e9, upkeep: 2.0e8, svcCapMult: 1.3, jobs: { office: 400 },
    desc: '産学連携の研究棟。教育の定員が 1.3 倍になり、研究職の雇用が生まれます。' },
  school_gym: { host: 'school', icon: '🏀', name: '増築校舎', cost: 6.0e8, upkeep: 2.0e7, svcCapMult: 1.5,
    desc: '教室を増やし、教育の定員が 1.5 倍になります。' },
};
export const MODULE_IDS = Object.keys(MODULES);

// 置き場所（駅・空港の node.kind、建物の b.kind）ごとの候補
export const modulesFor = (hostKind) => MODULE_IDS.filter((id) => MODULES[id].host === hostKind);
export const hasModule = (obj, id) => Array.isArray(obj?.modules) && obj.modules.includes(id);
export const sanitizeModules = (hostKind, list) => (Array.isArray(list) ? [...new Set(list)].filter((id) => MODULES[id]?.host === hostKind) : []);

function fold(obj, key, init, op) {
  let v = init;
  for (const id of obj?.modules || []) { const m = MODULES[id]; if (m && m[key] != null) v = op(v, m[key]); }
  return v;
}
export const moduleCapMult = (obj) => fold(obj, 'capMult', 1, (a, b) => a * b);
export const moduleSvcCapMult = (obj) => fold(obj, 'svcCapMult', 1, (a, b) => a * b);
export const moduleAccessMult = (obj) => fold(obj, 'accessMult', 1, (a, b) => a * b);
export const moduleAttract = (obj) => fold(obj, 'attract', 0, (a, b) => a + b);
export const moduleLvBoost = (obj) => fold(obj, 'lvBoost', 0, (a, b) => a + b);
export const moduleCargoFee = (obj) => fold(obj, 'cargoFee', 0, (a, b) => a + b);
export const moduleUpkeep = (obj) => fold(obj, 'upkeep', 0, (a, b) => a + b);
export function moduleJobs(obj) {
  const j = { commercial: 0, office: 0, industry: 0 };
  for (const id of obj?.modules || []) {
    const mj = MODULES[id]?.jobs;
    if (!mj) continue;
    for (const k of Object.keys(j)) j[k] += mj[k] || 0;
  }
  return j;
}

// 駅・空港・港の付帯施設の維持費（特別建物の分は建物の維持費に含む）
export function nodeModulesUpkeepPerYear(graph) {
  let s = 0;
  for (const n of graph.nodes.values()) s += moduleUpkeep(n);
  return s;
}
