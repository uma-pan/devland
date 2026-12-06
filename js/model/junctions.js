// 道路の交差点・ジャンクションの種類と性能：信号交差点／ラウンドアバウト／立体交差、高速同士の JCT、IC。
// 交差点を通過するときの遅れ（分）は交差点の交通量（混雑率）で増える。DOM 非依存
import { INFRA_EDGES } from '../config/constants.js';
import { toXY, toLL } from '../geo.js';

// 一般道の交差点の制御方式
export const JUNCTION_CONTROLS = {
  signal: {
    id: 'signal', name: '信号交差点', icon: '🚦', cost: 0, upkeep: 0, capMult: 1.0,
    base: 0.3, slope: 0.9,
    desc: '標準的な平面交差。交通量が増えると信号待ちが長くなります。',
  },
  roundabout: {
    id: 'roundabout', name: 'ラウンドアバウト', icon: '⭕', cost: 3.0e8, upkeep: 2.0e6, capMult: 0.7,
    base: 0.1, slope: 1.6,
    desc: '信号なしで止まらず流れる環状交差点。交通量が少ないうちは最速ですが、多いと詰まりやすい。',
  },
  interchange: {
    id: 'interchange', name: '立体交差', icon: '🌀', cost: 5.0e9, upkeep: 5.0e7, capMult: 3.0,
    base: 0.03, slope: 0.15,
    desc: '幹線同士を上下に分けて交差させ、信号をなくします。高価ですが大交通量でもほぼ遅れません。',
  },
};
export const JUNCTION_CONTROL_IDS = Object.keys(JUNCTION_CONTROLS);

function roadEdges(graph, nodeId) {
  return graph.edgesOf(nodeId).filter((e) => INFRA_EDGES[e.kind]?.mode === 'road');
}

// ノードの道路上の役割：'intersection'（一般道が3方向以上）/ 'jct'（高速・バイパス同士の分岐）/ 'ic' / 'none'
export function junctionType(graph, node) {
  if (!node) return 'none';
  if (node.kind === 'ic') return 'ic';
  if (node.kind !== 'junction') return 'none';
  const es = roadEdges(graph, node.id);
  if (es.length < 3) return 'none';
  const direct = es.some((e) => INFRA_EDGES[e.kind]?.directAccess);
  return direct ? 'intersection' : 'jct';
}

export function controlOf(node) {
  return JUNCTION_CONTROLS[node?.control] ? node.control : 'signal';
}

// 交差点を1回通過するときの遅れ（分）
export function junctionDelayMin(graph, node) {
  const t = junctionType(graph, node);
  const c = Math.min(2.5, Math.max(0, node?.congestion || 0));
  if (t === 'intersection') {
    const ctl = JUNCTION_CONTROLS[controlOf(node)];
    return ctl.base + ctl.slope * c * c;
  }
  if (t === 'ic') return 0.3 + 0.6 * c * c; // ランプ・料金所
  return 0; // JCT は本線どうしを直結（速度低下なし）
}

// 一般道の交差点の交通量（流入する道路の断面交通量の合計の半分）と混雑率を更新
export function updateJunctionLoads(graph) {
  for (const n of graph.nodes.values()) {
    const t = junctionType(graph, n);
    if (t !== 'intersection' && t !== 'jct') continue;
    let sum = 0;
    for (const e of roadEdges(graph, n.id)) sum += (e.flowPassenger || 0) + (e.flowFreight || 0) * 1.5;
    n.ridership = Math.round(sum / 2);
    n.congestion = t === 'intersection' && n.capacity > 0 ? Math.min(3, n.ridership / n.capacity) : 0;
  }
}

// 地図表示用：ラウンドアバウトの環・立体交差のループ・JCT の印
function ring(cxy, rKm, steps = 20) {
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    out.push(toLL([cxy[0] + Math.cos(a) * rKm, cxy[1] + Math.sin(a) * rKm]));
  }
  return out;
}

export function junctionFeatures(graph) {
  const points = [];
  const shapes = [];
  for (const n of graph.nodes.values()) {
    const t = junctionType(graph, n);
    if (t !== 'intersection' && t !== 'jct') continue;
    const ctl = t === 'intersection' ? controlOf(n) : 'jct';
    points.push({ type: 'Feature', properties: { id: n.id, jt: t, ctl, name: n.name || '' }, geometry: { type: 'Point', coordinates: n.ll } });
    const c = toXY(n.ll);
    if (ctl === 'roundabout') {
      shapes.push({ type: 'Feature', properties: { s: 'ring' }, geometry: { type: 'LineString', coordinates: ring(c, 0.06) } });
    } else if (ctl === 'interchange' || ctl === 'jct') {
      // クローバー型のループ（4象限）
      const r = ctl === 'jct' ? 0.12 : 0.09;
      for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
        shapes.push({ type: 'Feature', properties: { s: ctl === 'jct' ? 'jct' : 'loop' }, geometry: { type: 'LineString', coordinates: ring([c[0] + sx * r * 1.05, c[1] + sy * r * 1.05], r, 16) } });
      }
    }
  }
  return {
    points: { type: 'FeatureCollection', features: points },
    shapes: { type: 'FeatureCollection', features: shapes },
  };
}

// IC と近くの一般道（直接アクセス可能な道路）を結ぶランプ。IC に一般道を直接つないでいない古いセーブも高速に乗れるようにする
const rampCache = new WeakMap();
export function rampLinks(graph, maxKm = 0.8) {
  const hit = rampCache.get(graph);
  if (hit && hit.ver === graph._version) return hit.out;
  const out = [];
  rampCache.set(graph, { ver: graph._version, out });
  const ics = [...graph.nodes.values()].filter((n) => n.kind === 'ic');
  if (!ics.length) return out;
  const roadNodes = [];
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'road' || n.kind === 'ic') continue;
    if (graph.edgesOf(n.id).some((e) => INFRA_EDGES[e.kind]?.directAccess)) roadNodes.push(n);
  }
  for (const ic of ics) {
    let best = null;
    for (const n of roadNodes) {
      const d = Math.hypot(n.xy[0] - ic.xy[0], n.xy[1] - ic.xy[1]);
      if (d <= maxKm && (!best || d < best.d)) best = { n, d };
    }
    if (best) out.push({ from: ic.id, to: best.n.id, timeMin: 1 + (best.d / 40) * 60 });
  }
  return out;
}
