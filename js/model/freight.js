// 貨物輸送網：工業・農業から港湾・空港・物流拠点への貨物を、トラック（道路）と
// 貨物列車（貨物ホームのある駅どうしを結ぶ貨物系統）に配分する。DOM 非依存
// 貨物量はトラック換算の台数（1 台 10t）で扱う
import { STOCKS } from '../config/rollingStock.js';
import { toXY } from '../geo.js';

export const TRUCK_TONS = 10;
export const FREIGHT_YARD_COST = 3.0e9;
export const FREIGHT_YARD_UPKEEP = 8.0e7;
export const FREIGHT_YEN_PER_TKM = 15;      // 貨物列車の運賃収入（円/トンキロ）
const DRAY_KMH = 30;                         // 駅〜港・物流拠点の横持ちトラックの速度
const HANDLING_MIN = 45;                     // 積み替えの手間（分換算）
const RAIL_TIME_WEIGHT = 0.35;               // 貨物列車の 1 分はトラックの 1 分より安い（人件費・燃料）
const MAX_DRAY_MIN = 25;
const SHARE_SCALE = 12;

// 地点から道路網への入口：近くの道路ノード、なければ最寄りの道路の近い方の端点（横持ちの距離 km 付き）
export function roadAccess(graph, ll, nodeToIdx, radiusKm = 2.5) {
  const p = toXY(ll);
  const hit = graph.findNearestNode(ll, radiusKm, (x) => x.mode === 'road' && nodeToIdx.has(x.id));
  if (hit) return { idx: nodeToIdx.get(hit.node.id), km: hit.distKm };
  const ep = graph.findNearestEdgePoint(ll, radiusKm, (e) => e.mode === 'road');
  if (!ep) return null;
  let best = null;
  for (const nid of [ep.edge.from, ep.edge.to]) {
    const n = graph.getNode(nid);
    if (!n || !nodeToIdx.has(nid)) continue;
    // 道路沿いの距離は線形補間で近似
    const along = Math.hypot(n.xy[0] - ep.xy[0], n.xy[1] - ep.xy[1]);
    const km = ep.distKm + along;
    if (!best || km < best.km) best = { idx: nodeToIdx.get(nid), km, alongKm: along };
  }
  return best;
}

// 1 日の発生貨物量（トラック台）
export const freightVolume = (st) => (st.industry || 0) * 0.65 + (st.agriculture || 0) * 0.3;

export function freightYardUpkeepPerYear(graph) {
  let n = 0;
  for (const nd of graph.nodes.values()) if (nd.freightYard) n++;
  return n * FREIGHT_YARD_UPKEEP;
}

// 貨物系統ごとの貨物ホーム（線路上の位置 km と最寄り道路ノード）を用意する
export function buildFreightNetwork(world, nodeToIdx) {
  const { graph } = world;
  const lines = [];
  for (const line of world.transit?.all() || []) {
    if (!line.valid || !STOCKS[line.stockId]?.freight || !(line.freightCapDay > 0)) continue;
    const sts = line.route.stations;
    let km = 0;
    const pos = new Map();
    for (let i = 0; i < sts.length; i++) {
      const a = graph.getNode(sts[i]);
      if (i > 0) { const b = graph.getNode(sts[i - 1]); if (a && b) km += Math.hypot(a.xy[0] - b.xy[0], a.xy[1] - b.xy[1]) * 1.1; }
      if (a?.freightYard && !pos.has(a.id)) pos.set(a.id, km);
    }
    const terms = [];
    for (const [id, k] of pos) {
      const n = graph.getNode(id);
      const ra = roadAccess(graph, n.ll, nodeToIdx);
      if (!ra) continue;
      const drayMin = (ra.km * 1.3 / DRAY_KMH) * 60;
      terms.push({ node: n, km: k, roadIdx: ra.idx, drayMin, x: n.xy[0], y: n.xy[1] });
    }
    if (terms.length < 2) continue;
    const vmax = STOCKS[line.stockId].vmax || 100;
    line.freightVolDay = 0;
    line.freightTkmDay = 0;
    lines.push({ line, terms, kmh: vmax * 0.55, used: 0 });
  }
  return lines;
}

// 発地 O（道路の最短時間木 roadTree または dist 配列）から拠点 H への貨物について、鉄道に回る割合を返す
export function railFreightOption(net, distRoad, hub, roadMin) {
  const isSparse = typeof distRoad?.distOf === 'function';
  let best = null;
  for (const fl of net) {
    if (fl.used >= fl.line.freightCapDay) continue;
    for (const tO of fl.terms) {
      const toTerm = isSparse ? distRoad.distOf(tO.roadIdx) : distRoad[tO.roadIdx];
      if (!(toTerm < MAX_DRAY_MIN)) continue;
      const drayO = toTerm + tO.drayMin;
      for (const tH of fl.terms) {
        if (tH === tO) continue;
        const drayH = (Math.hypot(tH.x - hub.x, tH.y - hub.y) * 1.3 / DRAY_KMH) * 60;
        if (drayH > MAX_DRAY_MIN) continue;
        const railKm = Math.abs(tH.km - tO.km);
        const railMin = (railKm / fl.kmh) * 60;
        const cost = drayO + drayH + RAIL_TIME_WEIGHT * railMin + HANDLING_MIN;
        if (!best || cost < best.cost) best = { fl, tO, tH, railKm, cost };
      }
    }
  }
  if (!best) return null;
  best.share = 1 / (1 + Math.exp((best.cost - roadMin) / SHARE_SCALE));
  return best;
}
