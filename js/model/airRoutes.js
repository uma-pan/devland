// 国内航空路線（D10）。DOM 非依存
// 空港ごとに「行き先（地域外の主要空港・地域内の別の空港）・1日の往復便数・片道運賃」を設定する。
//  ・空港の勢力圏の航空需要（乗降計）を、行き先の重み × 距離（短いと鉄道・車に負ける）で路線別に分ける
//  ・路線の需要は運賃（基準運賃との比）と便数（多いほど便利）で増減し、座席数で頭打ちになる
//  ・路線を 1 本も設定していない空港は「自動」：今までどおり需要をすべて乗降客として数える（行き先別の内訳は推計表示）
//  ・路線を設定すると、その路線の乗客だけが空港の利用者になり、運賃収入と運航費が収支に入る

// 地域外の行き先（地域ごと）。w：その地域から見た需要の重み
export const AIR_DESTINATIONS = {
  hokkaido: [
    { id: 'HND', name: '東京（羽田）', lon: 139.781, lat: 35.549, w: 1.0 },
    { id: 'ITM', name: '大阪（伊丹・関西）', lon: 135.438, lat: 34.785, w: 0.35 },
    { id: 'NGO', name: '名古屋（中部）', lon: 136.805, lat: 34.858, w: 0.2 },
    { id: 'FUK', name: '福岡', lon: 130.451, lat: 33.586, w: 0.12 },
    { id: 'SDJ', name: '仙台', lon: 140.917, lat: 38.140, w: 0.08 },
    { id: 'OKA', name: '沖縄（那覇）', lon: 127.646, lat: 26.206, w: 0.05 },
  ],
  kanto: [
    { id: 'CTS', name: '札幌（新千歳）', lon: 141.692, lat: 42.775, w: 1.0 },
    { id: 'FUK', name: '福岡', lon: 130.451, lat: 33.586, w: 0.9 },
    { id: 'OKA', name: '沖縄（那覇）', lon: 127.646, lat: 26.206, w: 0.7 },
    { id: 'ITM', name: '大阪（伊丹・関西）', lon: 135.438, lat: 34.785, w: 0.45 },
    { id: 'KOJ', name: '鹿児島', lon: 130.719, lat: 31.803, w: 0.3 },
    { id: 'HIJ', name: '広島', lon: 132.919, lat: 34.436, w: 0.2 },
  ],
  kansai: [
    { id: 'CTS', name: '札幌（新千歳）', lon: 141.692, lat: 42.775, w: 0.7 },
    { id: 'OKA', name: '沖縄（那覇）', lon: 127.646, lat: 26.206, w: 0.6 },
    { id: 'HND', name: '東京（羽田）', lon: 139.781, lat: 35.549, w: 0.35 },
    { id: 'FUK', name: '福岡', lon: 130.451, lat: 33.586, w: 0.25 },
    { id: 'SDJ', name: '仙台', lon: 140.917, lat: 38.140, w: 0.2 },
    { id: 'KOJ', name: '鹿児島', lon: 130.719, lat: 31.803, w: 0.15 },
  ],
  // 日本全国モード：域外は国際線主要ハブ、国内線はマップ上の空港どうし（羽田↔新千歳↔伊丹↔福岡↔那覇 等）で結ぶ
  japan: [
    { id: 'ICN', name: 'ソウル（仁川）', lon: 126.440, lat: 37.460, w: 0.65 },
    { id: 'TPE', name: '台北（桃園）', lon: 121.234, lat: 25.079, w: 0.55 },
    { id: 'PVG', name: '上海（浦東）', lon: 121.805, lat: 31.144, w: 0.45 },
    { id: 'HKG', name: '香港', lon: 113.918, lat: 22.308, w: 0.35 },
    { id: 'SIN', name: 'シンガポール', lon: 103.991, lat: 1.364, w: 0.30 },
    { id: 'HNL', name: 'ホノルル', lon: -157.922, lat: 21.318, w: 0.25 },
    { id: 'LAX', name: 'ロサンゼルス', lon: -118.408, lat: 33.942, w: 0.30 },
  ],
};

export const SEATS_PER_FLIGHT = 166;      // 中型機（B737・A320 クラス）
export const MAX_FLIGHTS = 40;            // 1路線の往復便数の上限
export const INTRA_MIN_KM = 100;          // 地域内の空港どうしはこれより遠い組み合わせだけ
const INTRA_WEIGHT = 0.3;                 // 地域内路線の重み（相手空港の需要の比で按分）
const INTRA_WEIGHT_NATIONWIDE = 0.55;     // 全国モードでは国内空港間の幹線航空需要を厚めに見積もる
const FARE_ELASTICITY = 1.3;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function greatCircleKm(lon1, lat1, lon2, lat2) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// 基準運賃（片道・円）：距離に比例＋固定分。東京〜札幌（約830km）で約2万円
export const refFare = (km) => Math.round((8000 + 14 * km) / 100) * 100;
// 1便（片道）の運航費（燃料・乗務員・着陸料・機材費）
export const flightCost = (km) => Math.round(1.2e6 + 1500 * km);

// 距離による飛行機の競争力（短いと新幹線・鉄道・車に負ける）
export function distanceFactor(km) {
  if (km < 150) return 0;
  if (km < 300) return 0.08 * (km - 150) / 150;
  if (km < 600) return 0.08 + 0.92 * (km - 300) / 300;
  return 1;
}
// 運賃の倍率（基準運賃より安いほど需要が増える）
export const fareMult = (fare, km) => clamp(Math.pow(Math.max(1, fare) / refFare(km), -FARE_ELASTICITY), 0.15, 2);
// 便数の倍率（0便は運休・往復6便でほぼ「自動」と同じ、それ以上で少し上積み）
export const freqMult = (flights) => (flights > 0 ? clamp(1.15 * (1 - Math.exp(-(flights + 1) / 3.5)), 0, 1.15) : 0);

export function destinationsFor(regionId) {
  return AIR_DESTINATIONS[regionId] || AIR_DESTINATIONS.hokkaido;
}

export function sanitizeAirRoutes(list) {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set();
  const out = [];
  for (const r of list) {
    if (!r || typeof r.to !== 'string' || seen.has(r.to)) continue;
    seen.add(r.to);
    out.push({
      to: r.to,
      flights: clamp(Math.round(Number(r.flights) || 0), 0, MAX_FLIGHTS),
      fare: clamp(Math.round(Number(r.fare) || 0), 1000, 200000),
    });
  }
  return out;
}

const nodeKey = (id) => `node:${id}`;
const isNodeKey = (to) => typeof to === 'string' && to.startsWith('node:');

// 空港 a から見た行き先の候補（地域外＋地域内の別の空港）と、それぞれの重み
function candidates(a, airports, dests, potential, intraW = INTRA_WEIGHT) {
  const out = [];
  for (const d of dests) {
    const km = greatCircleKm(a.ll[0], a.ll[1], d.lon, d.lat);
    out.push({ to: d.id, name: d.name, km, w: d.w * distanceFactor(km), external: true });
  }
  const pa = potential.get(a.id) || 0;
  for (const b of airports) {
    if (b.id === a.id) continue;
    const km = greatCircleKm(a.ll[0], a.ll[1], b.ll[0], b.ll[1]);
    if (km < INTRA_MIN_KM) continue;
    const pb = potential.get(b.id) || 0;
    const rel = pa + pb > 0 ? pb / (pa + pb) : 0;
    out.push({ to: nodeKey(b.id), name: b.name, km, w: intraW * rel * distanceFactor(km), nodeId: b.id });
  }
  return out;
}

// 空港 a の行き先別の需要（乗降計・人/日。運賃・便数は加味しない「素」の需要）
export function baseDemandByDest(a, airports, dests, potential, intraW = INTRA_WEIGHT) {
  const P = potential.get(a.id) || 0;
  const cands = candidates(a, airports, dests, potential, intraW);
  // 重みの合計が 1 未満なら、残りは行き先が近すぎて飛行機を使わない（飛ばない）需要
  const sum = cands.reduce((s, c) => s + c.w, 0);
  const norm = Math.max(1, sum);
  for (const c of cands) c.demand = sum > 0 ? P * c.w / norm : 0;
  return cands;
}

// 路線の乗客数・収支を計算し、空港の乗降客数（設定した空港だけ）を返す
//  potential：空港 id → 勢力圏の航空需要（乗降計・人/日）
export function computeAirRoutes(graph, potential, regionId) {
  const airports = [...graph.nodes.values()].filter((n) => n.kind === 'airport');
  const dests = destinationsFor(regionId);
  const intraW = regionId === 'japan' ? INTRA_WEIGHT_NATIONWIDE : INTRA_WEIGHT;
  const destById = new Map(dests.map((d) => [d.id, d]));
  const byAirport = new Map();
  for (const a of airports) byAirport.set(a.id, baseDemandByDest(a, airports, dests, potential, intraW));
  const ride = new Map();
  let revenue = 0, cost = 0, pax = 0, flights = 0;
  const intraDone = new Set();
  for (const a of airports) {
    const cands = byAirport.get(a.id);
    a.airEstimate = cands.filter((c) => c.demand >= 1).sort((x, y) => y.demand - x.demand)
      .map((c) => ({ to: c.to, name: c.name, km: Math.round(c.km), demand: Math.round(c.demand) }));
    a.airPotential = Math.round(potential.get(a.id) || 0);
    if (!Array.isArray(a.airRoutes)) { a.airRouteStats = undefined; continue; }
    if (!ride.has(a.id)) ride.set(a.id, 0);
    a.airRouteStats = [];
    for (const r of a.airRoutes) {
      const c = cands.find((x) => x.to === r.to);
      const ext = destById.get(r.to);
      const other = isNodeKey(r.to) ? graph.getNode?.(r.to.slice(5)) || graph.nodes.get(r.to.slice(5)) : null;
      if (!c && !ext && !other) continue;
      const km = c ? c.km : ext ? greatCircleKm(a.ll[0], a.ll[1], ext.lon, ext.lat) : greatCircleKm(a.ll[0], a.ll[1], other.ll[0], other.ll[1]);
      let base = c ? c.demand : 0;
      // 地域内の路線は相手の空港の需要も乗る（同じ路線を相手側でも設定していたら二重に数えない）
      if (other) {
        const pairKey = [a.id, other.id].sort().join('|');
        if (intraDone.has(pairKey)) { a.airRouteStats.push({ ...r, km: Math.round(km), name: other.name, demand: 0, pax: 0, seats: 0, lf: 0, revenue: 0, cost: 0, profit: 0, dup: true }); continue; }
        intraDone.add(pairKey);
        const back = byAirport.get(other.id)?.find((x) => x.to === nodeKey(a.id));
        base += back ? back.demand : 0;
      }
      const demand = base * fareMult(r.fare, km) * freqMult(r.flights);
      const seats = r.flights * 2 * SEATS_PER_FLIGHT;
      const p = Math.min(demand, seats);
      const rev = p * r.fare * 365;
      const cst = r.flights * 2 * flightCost(km) * 365;
      revenue += rev; cost += cst; pax += p; flights += r.flights;
      ride.set(a.id, (ride.get(a.id) || 0) + p);
      // 相手の空港も路線を設定している（自動でない）なら、その乗客も相手の利用者に数える
      if (other && Array.isArray(other.airRoutes)) ride.set(other.id, (ride.get(other.id) || 0) + p);
      a.airRouteStats.push({
        to: r.to, name: c?.name || ext?.name || other?.name || r.to, km: Math.round(km), flights: r.flights, fare: r.fare,
        refFare: refFare(km), demand: Math.round(demand), pax: Math.round(p), seats, lf: seats > 0 ? p / seats : 0,
        revenue: Math.round(rev), cost: Math.round(cst), profit: Math.round(rev - cst),
      });
    }
  }
  return { ride, revenue: Math.round(revenue), cost: Math.round(cost), pax: Math.round(pax), flights };
}

// 推計需要から、おすすめの路線の初期値（基準運賃で、路線の収支が最もよくなる便数）
export function suggestRoute(a, to) {
  const c = (a.airEstimate || []).find((x) => x.to === to);
  const km = c?.km || 800;
  const demand = c?.demand || 0;
  const fare = refFare(km);
  let best = 1, bestProfit = -Infinity;
  for (let f = 1; f <= MAX_FLIGHTS; f++) {
    const pax = Math.min(demand * freqMult(f), f * 2 * SEATS_PER_FLIGHT);
    const profit = pax * fare - f * 2 * flightCost(km);
    if (profit > bestProfit + 1) { bestProfit = profit; best = f; }
  }
  return { to, flights: best, fare };
}
