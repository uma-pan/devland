// 交差点の細かい制御と道路の付帯設備（D5）。DOM 非依存
//  交差点（平面の信号交差点・ラウンドアバウト）：右折レーン（車線別の進行方向）・右折禁止・優先道路
//  道路（一般道）：バス専用レーン・歩道拡幅・自転車道・街路樹・防音壁
import { INFRA_EDGES } from '../config/constants.js';
import { toXY } from '../geo.js';
import { CELL_KM } from '../config/constants.js';

export const JUNCTION_OPTIONS = {
  turn_lanes: {
    id: 'turn_lanes', icon: '↱', name: '右折レーン・車線別の進行方向', cost: 2.0e8,
    capMult: 1.2, delayMult: 0.8, mainShareMult: 1, sideExtraMin: 0,
    desc: '右折待ちの車を専用レーンに分け、車線ごとに進む方向を決めます。処理容量 +20%・信号待ち −20%。',
  },
  no_right: {
    id: 'no_right', icon: '⛔', name: '右折禁止', cost: 0,
    capMult: 1.15, delayMult: 0.85, mainShareMult: 1, sideExtraMin: 0.3,
    desc: '右折をなくして信号を短くします。処理容量 +15%・信号待ち −15% ですが、従道路から来る車は回り道（+0.3分）になります。',
  },
  priority: {
    id: 'priority', icon: '⏩', name: '優先道路（従道路は一時停止）', cost: 0,
    capMult: 0.9, delayMult: 1.0, mainShareMult: 0.3, sideExtraMin: 0.15,
    desc: '主道路を優先にして信号をなくし、従道路は一時停止にします。主道路はほとんど止まらずに抜けますが、従道路の待ちが増え、処理容量は −10%。交通量の少ない交差点向き。',
  },
};
export const JUNCTION_OPTION_IDS = Object.keys(JUNCTION_OPTIONS);

// 道路の付帯設備。perKm：1km あたりの工事費、lv：沿道の地価、poll：沿道の公害（騒音・排気）の増減、capMult：車の容量
export const ROAD_EXTRAS = {
  bus_lane:   { id: 'bus_lane',   icon: '🚌', name: 'バス専用レーン', perKm: 3.0e7, lv: 0,     poll: 0,     capMult: null, minLanes: 4,
    desc: '片側1車線をバス専用にします。バスは渋滞に関係なく走れますが、車の容量は1車線分減ります（4車線以上）。' },
  sidewalk:   { id: 'sidewalk',   icon: '🚶', name: '歩道の拡幅',     perKm: 1.0e8, lv: 0.03,  poll: 0,     capMult: 1,
    desc: '歩きやすい広い歩道。沿道の地価 +3%。' },
  bike_lane:  { id: 'bike_lane',  icon: '🚲', name: '自転車道',       perKm: 6.0e7, lv: 0.02,  poll: -0.01, capMult: 0.97,
    desc: '車道と分けた自転車の通行帯。沿道の地価 +2%・公害 −1%、車の容量 −3%。' },
  trees:      { id: 'trees',      icon: '🌳', name: '街路樹',         perKm: 4.0e7, lv: 0.04,  poll: -0.03, capMult: 1,
    desc: '並木で景観と空気がよくなります。沿道の地価 +4%・公害 −3%。' },
  noise_wall: { id: 'noise_wall', icon: '🧱', name: '防音壁',         perKm: 1.5e8, lv: 0.01,  poll: -0.06, capMult: 1,
    desc: '交通の騒音を遮ります。沿道の公害 −6%（住宅地の満足度・地価が上がる）。' },
};
export const ROAD_EXTRA_IDS = Object.keys(ROAD_EXTRAS);
export const EXTRA_UPKEEP_RATE = 0.02;


// 道路に付帯設備をつけられるか（一般道のみ。高速・ランプは防音壁だけ）
export function extraAllowed(edge, id) {
  const def = INFRA_EDGES[edge?.kind];
  const x = ROAD_EXTRAS[id];
  if (!def || !x || def.mode !== 'road') return false;
  if (!def.directAccess) return id === 'noise_wall';
  if (x.minLanes && (edge.tracks || 2) < x.minLanes) return false;
  return true;
}

export const hasExtra = (edge, id) => Array.isArray(edge?.extras) && edge.extras.includes(id);
export const extraCost = (edge, id) => Math.round((ROAD_EXTRAS[id]?.perKm || 0) * (edge?.lengthKm || 0));

export function sanitizeExtras(edge, list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list)].filter((id) => extraAllowed(edge, id));
}

// 車の容量の倍率（バス専用レーンは片側1車線分を差し引く）
export function extrasCapMult(edge) {
  let m = 1;
  for (const id of edge?.extras || []) {
    const x = ROAD_EXTRAS[id];
    if (!x) continue;
    if (id === 'bus_lane') {
      const t = Math.max(2, edge.tracks || 2);
      m *= Math.max(0.3, (t - 2) / t);
    } else if (x.capMult) m *= x.capMult;
  }
  return m;
}

export function extrasUpkeepPerYear(graph) {
  let s = 0;
  for (const e of graph.edges.values()) {
    for (const id of e.extras || []) s += extraCost(e, id) * EXTRA_UPKEEP_RATE;
  }
  return Math.round(s);
}

// 交差点の制御オプション
export function junctionOptionAllowed(form, type) {
  return type === 'intersection' && !!form?.atGrade;
}
export const hasJunctionOption = (node, id) => Array.isArray(node?.jopt) && node.jopt.includes(id);
export function junctionOptCapMult(node) {
  let m = 1;
  for (const id of node?.jopt || []) m *= JUNCTION_OPTIONS[id]?.capMult || 1;
  return m;
}
// 平面部の遅れの倍率・主道路の平面部を通る割合の倍率・従道路の追加の遅れ（分）
export function junctionOptEffects(node) {
  let delayMult = 1, mainShareMult = 1, sideExtraMin = 0;
  for (const id of node?.jopt || []) {
    const o = JUNCTION_OPTIONS[id];
    if (!o) continue;
    delayMult *= o.delayMult;
    mainShareMult *= o.mainShareMult;
    sideExtraMin += o.sideExtraMin;
  }
  return { delayMult, mainShareMult, sideExtraMin };
}

// 沿道（道路から 1 セル以内）の地価・公害の増減を各セルへ書き込む
export function applyRoadsideAmenity(world) {
  const { mesh, graph } = world;
  let hasAny = false;
  for (const e of graph.edges.values()) {
    if (e.extras?.length) { hasAny = true; break; }
  }
  if (!hasAny) {
    if (world._hadRoadExtras) {
      for (const c of mesh.cells.values()) { c.roadLv = 0; c.roadPoll = 0; }
      world._hadRoadExtras = false;
    }
    return;
  }
  world._hadRoadExtras = true;
  for (const c of mesh.cells.values()) { c.roadLv = 0; c.roadPoll = 0; }
  for (const e of graph.edges.values()) {
    if (!e.extras?.length) continue;
    let lv = 0, poll = 0;
    for (const id of e.extras) { lv += ROAD_EXTRAS[id]?.lv || 0; poll += ROAD_EXTRAS[id]?.poll || 0; }
    if (!lv && !poll) continue;
    const seen = new Set();
    const xy = e.xy || e.path.map(toXY);
    for (let i = 0; i < xy.length - 1; i++) {
      const [ax, ay] = xy[i], [bx, by] = xy[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL_KM * 0.5)));
      for (let k = 0; k <= n; k++) {
        const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
        const gx = Math.floor(x / CELL_KM), gy = Math.floor(y / CELL_KM);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const key = `${gx + dx},${gy + dy}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const c = mesh.get(gx + dx, gy + dy);
            if (!c) continue;
            // 同じセルに複数の道路が通っても上限あり
            c.roadLv = Math.min(0.12, c.roadLv + lv);
            c.roadPoll = Math.max(-0.15, c.roadPoll + poll);
          }
        }
      }
    }
  }
}

// バス専用レーンの区間はバスが渋滞の影響を受けない
export const busEdgeTimeMin = (e) => (hasExtra(e, 'bus_lane') ? (e.freeFlowTimeMin || e.effectiveTimeMin || 0.05) : (e.effectiveTimeMin || e.freeFlowTimeMin || 0.05));

