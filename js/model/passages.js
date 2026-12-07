// 乗換連絡通路：少し離れた駅どうし（別路線・新幹線駅・空港など）を地下通路やペデストリアンデッキで結び、
// 自動の乗換リンク（徒歩 4.5km/h＋乗換の手間）より速い乗換リンクを作る。DOM 非依存

export const PASSAGE_KINDS = {
  underground: { name: '地下連絡通路', icon: '🚇', yenPer100m: 3e8, walkKmh: 5.4, overheadMin: 1.0, maintPerYearPer100m: 6e6 },
  deck:        { name: 'ペデストリアンデッキ', icon: '🌉', yenPer100m: 1.5e8, walkKmh: 4.8, overheadMin: 1.5, maintPerYearPer100m: 3e6 },
};
export const PASSAGE_MAX_KM = 1.0;
export const PASSAGE_MIN_COST = 5e8; // 出入口・改札の改造など、短くてもかかる費用

const PASSAGE_NODE_KINDS = new Set(['station', 'shinkansen_station', 'airport', 'port']);
export const passageEndpointOk = (n) => !!n && PASSAGE_NODE_KINDS.has(n.kind);

const nodeKm = (a, b) => Math.hypot(a.xy[0] - b.xy[0], a.xy[1] - b.xy[1]);

// 通路の長さ：直線距離の 1.1 倍（曲がり・階段）
export const passageLengthKm = (a, b) => nodeKm(a, b) * 1.1;

export function passageCost(kind, lenKm) {
  const k = PASSAGE_KINDS[kind];
  if (!k) return Infinity;
  return Math.max(PASSAGE_MIN_COST, Math.round(k.yenPer100m * lenKm * 10));
}

export function passageMaintPerYear(kind, lenKm) {
  const k = PASSAGE_KINDS[kind];
  return k ? Math.round(k.maintPerYearPer100m * lenKm * 10) : 0;
}

export function passageTimeMin(kind, lenKm) {
  const k = PASSAGE_KINDS[kind];
  return k ? k.overheadMin + (lenKm / k.walkKmh) * 60 : Infinity;
}

// 自動リンク（徒歩）での乗換時間の目安。比較表示用
export const walkTransferMin = (a, b) => 4 + (nodeKm(a, b) / 4.5) * 60;

// 駅 nodeId から通路を作れる相手駅の候補（近い順）
export function passageCandidates(graph, nodeId, maxKm = PASSAGE_MAX_KM) {
  const a = graph.getNode(nodeId);
  if (!passageEndpointOk(a)) return [];
  const existing = new Set((graph.passages || []).filter((p) => p.a === nodeId || p.b === nodeId).map((p) => (p.a === nodeId ? p.b : p.a)));
  const out = [];
  for (const b of graph.nodes.values()) {
    if (b.id === nodeId || !passageEndpointOk(b) || existing.has(b.id)) continue;
    const d = nodeKm(a, b);
    if (d > maxKm || d < 0.03) continue;
    const len = passageLengthKm(a, b);
    out.push({
      id: b.id,
      name: b.name || b.id,
      distKm: d,
      lenKm: len,
      walkMin: walkTransferMin(a, b),
      options: Object.keys(PASSAGE_KINDS).map((kind) => ({ kind, cost: passageCost(kind, len), timeMin: passageTimeMin(kind, len) })),
    });
  }
  return out.sort((x, y) => x.distKm - y.distKm);
}

// Dijkstra 用の乗換リンク（両方向は呼び出し側が無向として扱う）
export function passageLinks(graph) {
  const out = [];
  for (const p of graph.passages || []) {
    const a = graph.getNode(p.a), b = graph.getNode(p.b);
    if (!a || !b) continue;
    const len = passageLengthKm(a, b);
    out.push({ from: p.a, to: p.b, distKm: len, timeMin: passageTimeMin(p.kind, len), transfer: true, passage: p.id });
  }
  return out;
}

export function passagesMaintPerYear(graph) {
  let s = 0;
  for (const p of graph.passages || []) {
    const a = graph.getNode(p.a), b = graph.getNode(p.b);
    if (a && b) s += passageMaintPerYear(p.kind, passageLengthKm(a, b));
  }
  return s;
}
