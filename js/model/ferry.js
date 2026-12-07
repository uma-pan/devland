// フェリー・水上バス：港湾どうしを結ぶ定期航路。航路は港を順に結ぶ海上の直線（折れ線）。
// 港と港のあいだに「乗船＋待ち＋航行」のリンクを作り、旅客・自動車（カーフェリー）が使える。DOM 非依存

export const FERRY_DETOUR = 1.15;      // 直線距離に対する実際の航路長
export const FERRY_BOARD_MIN = 15;     // 乗船・下船の手続き（分）
export const ferryFareYen = (km) => Math.round(400 + 22 * km); // 1 乗船の基本運賃

export const isFerryLine = (line) => line?.mode === 'ferry';
const isPort = (n) => n && n.kind === 'port';

export function computeFerryRoute(graph, line, stock) {
  const pts = line.stops.filter((id) => graph.getNode(id));
  const bad = (reason) => ({ valid: false, reason, stops: pts, edgeIds: [], nodeIds: [], lengthKm: 0, timeMin: 0, stations: [], passed: [], path: [] });
  if (pts.length < 2) return bad('stops');
  if (!pts.every((id) => isPort(graph.getNode(id)))) return bad('noport');
  const v = Math.max(10, stock?.vmax || 35);
  const legs = [];
  let lengthKm = 0;
  let t = 0;
  const ports = [{ id: pts[0], s: 0, t: 0 }];
  for (let i = 1; i < pts.length; i++) {
    const a = graph.getNode(pts[i - 1]), b = graph.getNode(pts[i]);
    const km = Math.hypot(a.xy[0] - b.xy[0], a.xy[1] - b.xy[1]) * FERRY_DETOUR;
    lengthKm += km;
    t += (km / v) * 60 + (i < pts.length - 1 ? FERRY_BOARD_MIN : 0);
    legs.push(km);
    ports.push({ id: pts[i], s: lengthKm, t });
  }
  const path = pts.map((id) => graph.getNode(id).ll);
  const loop = pts.length >= 3 && pts[0] === pts[pts.length - 1];
  return { valid: true, ferry: true, loop, stops: pts, edgeIds: [], nodeIds: [...pts], stations: [], passed: [], ports, path, lengthKm, timeMin: t, baseTimeMin: t };
}

// 航路上の港どうしのリンク（どの 2 港の間も、途中の寄港を含めて乗り通せる）
export function ferryLinks(graph, lines) {
  const out = [];
  for (const line of lines) {
    if (!isFerryLine(line) || !line.valid) continue;
    const ports = line.route.ports;
    const wait = Math.min(90, 30 / Math.max(0.2, line.effTph || line.tph || 1));
    for (let i = 0; i < ports.length; i++) {
      for (let j = i + 1; j < ports.length; j++) {
        if (ports[i].id === ports[j].id) continue;
        out.push({ from: ports[i].id, to: ports[j].id, distKm: ports[j].s - ports[i].s, timeMin: ports[j].t - ports[i].t + FERRY_BOARD_MIN + wait, transfer: true, ferry: line.id });
      }
    }
  }
  return out;
}

