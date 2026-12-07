// 北海道の産業チェーン（D3）：農業・酪農・漁業・林業の原料 → 道内の工場で食品加工・製材 → 小売・道外への移出。DOM 非依存
// 原料は用途地域「調整/農」のセルの地形で決まる（平坦＝畑作・米、なだらか＝酪農、急斜面＝林業、水辺＝漁業）。
// 港は水揚げ（漁業）の拠点になる。工業地域の従業者が加工能力になる。
// ・工場の稼働率（原料 ÷ 加工能力）が高いほど工業の生産性・成長が上がる
// ・道内で加工される原料の割合が高いほど、農林水産業の手取り（生産性・成長）が上がる
// 足りない原料は道外から、余った原料は加工せずに道外へ出す

export const RAW_ITEMS = {
  crops:  { id: 'crops',  name: '畑作・米', icon: '🌾', yenPerT: 60000,  tPerJob: 0.25, goes: 'food' },
  milk:   { id: 'milk',   name: '生乳',     icon: '🥛', yenPerT: 100000, tPerJob: 0.35, goes: 'food' },
  fish:   { id: 'fish',   name: '水産',     icon: '🐟', yenPerT: 350000, tPerJob: 0.15, goes: 'food' },
  timber: { id: 'timber', name: '木材',     icon: '🌲', yenPerT: 15000,  tPerJob: 0.6,  goes: 'wood' },
};
export const RAW_IDS = Object.keys(RAW_ITEMS);

export const GOODS = {
  food: { id: 'food', name: '食品加工', icon: '🧀', valueMult: 2.4 },
  wood: { id: 'wood', name: '製材・製紙', icon: '🪵', valueMult: 2.0 },
};
export const GOODS_IDS = Object.keys(GOODS);

// 工業の従業者 1 人あたりの原料の加工能力（t/日）。軽工業は食品寄り、重工業は製材・製紙寄り
export const PROC_T_PER_JOB = 0.08;
const PROC_SPLIT = {
  I_LIGHT: { food: 0.75, wood: 0.25 },
  I_HEAVY: { food: 0.45, wood: 0.55 },
};
// 港 1 か所の水揚げ（t/日・港の規模あたり）
export const PORT_FISH_T = 40;
// 1 人あたりの食品の消費（t/日）
const FOOD_T_PER_POP = 0.0015;
// 加工品の重さは原料の 6 割
const GOODS_YIELD = 0.6;

// セルが産む原料の種類（地形から）
export function rawItemForCell(cell) {
  if (cell?.zone !== 'A') return null;
  // 植林した「調整/農」は林業（D7）
  if (cell.forest) return 'timber';
  const t = cell.terrain || {};
  if ((t.waterfront || 0) > 0.35) return 'fish';
  const s = Number.isFinite(t.slope) ? t.slope : 0;
  if (s < 0.04) return 'crops';
  if (s < 0.1) return 'milk';
  return 'timber';
}

export function cellRawTons(cell) {
  const item = rawItemForCell(cell);
  if (!item) return { item: null, t: 0 };
  return { item, t: (cell.jobs?.agriculture || 0) * RAW_ITEMS[item].tPerJob };
}

export function cellProcCapacity(cell) {
  const split = PROC_SPLIT[cell?.zone];
  if (!split) return null;
  const t = (cell.jobs?.industry || 0) * PROC_T_PER_JOB;
  return { food: t * split.food, wood: t * split.wood };
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 工場の稼働率 → 工業の生産性の倍率（0.95〜1.15。原料が道内で足りない分は道外から仕入れるので減り方は小さい）
export const industryMultFor = (util) => 0.95 + 0.2 * clamp(util, 0, 1);
// 道内で加工される割合 → 農林水産業の生産性の倍率（0.95〜1.1）
export const primaryMultFor = (share) => 0.95 + 0.15 * clamp(share, 0, 1);

export function computeIndustryChain(world) {
  const raw = { crops: 0, milk: 0, fish: 0, timber: 0 };
  const cap = { food: 0, wood: 0 };
  let pop = 0;
  for (const c of world.mesh.cells.values()) {
    pop += c.pop || 0;
    const r = cellRawTons(c);
    c.chainItem = r.item;
    c.chainT = r.t;
    if (r.item) raw[r.item] += r.t;
    const pc = cellProcCapacity(c);
    if (pc) { cap.food += pc.food; cap.wood += pc.wood; }
  }
  // 港の水揚げ
  let ports = 0;
  for (const n of world.graph.nodes.values()) {
    if (n.kind !== 'port') continue;
    ports++;
    raw.fish += PORT_FISH_T * Math.max(1, n.level || 1);
  }
  const input = { food: raw.crops + raw.milk + raw.fish, wood: raw.timber };
  const processedIn = {}, util = {}, share = {};
  for (const g of GOODS_IDS) {
    processedIn[g] = Math.min(input[g], cap[g]);
    util[g] = cap[g] > 0 ? processedIn[g] / cap[g] : 0;
    share[g] = input[g] > 0 ? processedIn[g] / input[g] : 0;
  }
  const procShare = {};
  for (const id of RAW_IDS) procShare[id] = share[RAW_ITEMS[id].goes];
  const goods = { food: processedIn.food * GOODS_YIELD, wood: processedIn.wood * GOODS_YIELD };
  const localFood = Math.min(goods.food, pop * FOOD_T_PER_POP);
  const exports = {
    raw: RAW_IDS.reduce((s, id) => s + raw[id] * (1 - procShare[id]), 0),
    food: goods.food - localFood,
    wood: goods.wood,
  };
  // 原料の不足を道外から仕入れる量
  const imports = { food: Math.max(0, cap.food - input.food), wood: Math.max(0, cap.wood - input.wood) };
  const capAll = cap.food + cap.wood;
  const utilAll = capAll > 0 ? (processedIn.food + processedIn.wood) / capAll : 0;
  const rawAll = input.food + input.wood;
  const shareAll = rawAll > 0 ? (processedIn.food + processedIn.wood) / rawAll : 0;
  // 年間の付加価値（原料の価値＋加工で上乗せされる価値）
  let rawValue = 0, addedValue = 0;
  for (const id of RAW_IDS) {
    const it = RAW_ITEMS[id];
    rawValue += raw[id] * it.yenPerT * 365;
    addedValue += raw[id] * procShare[id] * it.yenPerT * (GOODS[it.goes].valueMult - 1) * 365;
  }
  return {
    raw, cap, input, processedIn, goods, util, share, procShare, localFood, exports, imports, ports,
    utilAll, shareAll,
    // 1 日あたりの貨物（t）：原料 → 工場、加工品・未加工の原料 → 港・空港（移出）
    freightT: processedIn.food + processedIn.wood + exports.raw + exports.food + exports.wood,
    rawValueYear: Math.round(rawValue),
    addedValueYear: Math.round(addedValue),
    indMult: { food: industryMultFor(util.food), wood: industryMultFor(util.wood), all: industryMultFor(utilAll) },
    primaryMult: { food: primaryMultFor(share.food), wood: primaryMultFor(share.wood), all: primaryMultFor(shareAll) },
  };
}

// セルごとの倍率（経済・成長で使う）
export function chainIndustryMult(chain, cell) {
  if (!chain || !PROC_SPLIT[cell?.zone]) return 1;
  const sp = PROC_SPLIT[cell.zone];
  return sp.food * chain.indMult.food + sp.wood * chain.indMult.wood;
}
export function chainPrimaryMult(chain, cell) {
  if (!chain || !cell?.chainItem) return 1;
  return chain.primaryMult[RAW_ITEMS[cell.chainItem].goes];
}
