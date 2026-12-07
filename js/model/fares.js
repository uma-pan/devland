// 運賃体系：対キロ制（初乗り＋距離加算）・ゾーン制（都心からの環状ゾーン）・均一制と、乗継割引。
// 1 トリップの運賃を求め、利用者の手段選択（運賃の差を時間に換算した不効用）と運賃収入の両方に使う。DOM 非依存

export const FARE_TYPES = {
  distance: { name: '対キロ制', desc: '初乗り運賃＋距離に応じた加算。短距離は割高、長距離は距離なり' },
  zone:     { name: 'ゾーン制', desc: '都心駅から同心円のゾーンに分け、またいだゾーン数で決まる。郊外からの通勤を割安にしやすい' },
  flat:     { name: '均一制',   desc: 'どこまで乗っても同じ運賃。長距離が割安になり、短距離は割高' },
};

export const DEFAULT_FARE_SYSTEM = Object.freeze({
  type: 'distance',
  base: 150,        // 初乗り運賃（円）
  baseKm: 3,        // 初乗り区間（km）
  perKm: 16,        // 加算（円/km）
  zoneBase: 180,    // 1 ゾーン内の運賃
  zoneStep: 90,     // ゾーンを 1 つまたぐごとの加算
  ringKm: 5,        // ゾーンの幅（km）
  maxZones: 6,
  flat: 230,        // 均一運賃
  transferDiscount: 1, // 乗継割引：乗り換えるたびにかかる初乗り分のうち、割り引く割合（1＝通算運賃、0＝系統ごとに別運賃）
  centerId: null,   // ゾーンの中心駅（null なら利用者の最も多い駅）
});

// 時間価値：1 分 ≈ 25 円（運賃の差を効用に換算する係数 0.092/25）
export const UTIL_PER_YEN = 0.092 / 25;
// 鉄道の実キロ ≈ 直線距離 × 1.2
export const RAIL_DETOUR = 1.2;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

export function normalizeFareSystem(f) {
  const d = DEFAULT_FARE_SYSTEM;
  const o = f || {};
  return {
    type: FARE_TYPES[o.type] ? o.type : d.type,
    base: Math.round(clamp(num(o.base, d.base), 0, 1000)),
    baseKm: clamp(num(o.baseKm, d.baseKm), 0, 20),
    perKm: clamp(num(o.perKm, d.perKm), 0, 80),
    zoneBase: Math.round(clamp(num(o.zoneBase, d.zoneBase), 0, 1500)),
    zoneStep: Math.round(clamp(num(o.zoneStep, d.zoneStep), 0, 800)),
    ringKm: clamp(num(o.ringKm, d.ringKm), 1, 50),
    maxZones: Math.round(clamp(num(o.maxZones, d.maxZones), 2, 12)),
    flat: Math.round(clamp(num(o.flat, d.flat), 0, 2000)),
    transferDiscount: clamp(num(o.transferDiscount, d.transferDiscount), 0, 1),
    centerId: typeof o.centerId === 'string' ? o.centerId : null,
  };
}

// 1 回乗車分の「初乗り」にあたる額（乗継割引の対象）
export function boardingFare(f) {
  return f.type === 'zone' ? f.zoneBase : f.type === 'flat' ? f.flat : f.base;
}

// 1 トリップの運賃（円）。km：乗車キロ、zones：またいだゾーン数（同一ゾーン内なら 1）、transfers：乗換回数
export function tripFare(f, { km = 0, zones = 1, transfers = 0 } = {}) {
  let y;
  if (f.type === 'zone') y = f.zoneBase + f.zoneStep * Math.max(0, zones - 1);
  else if (f.type === 'flat') y = f.flat;
  else y = f.base + f.perKm * Math.max(0, km - f.baseKm);
  return y + transfers * boardingFare(f) * (1 - f.transferDiscount);
}

// 中心駅からの距離でゾーン番号（1 始まり）
export function zoneOf(f, distKm) {
  return Math.min(f.maxZones, 1 + Math.floor(Math.max(0, distKm) / f.ringKm));
}
export const zonesCrossed = (za, zb) => Math.abs(za - zb) + 1;

// ゾーン制の中心駅：指定の駅（なければ利用者の最も多い在来線駅）
export function fareCenter(graph, f) {
  const c = f.centerId && graph.getNode(f.centerId);
  if (c && c.kind === 'station') return c;
  let best = null;
  for (const n of graph.nodes.values()) {
    if (n.kind !== 'station') continue;
    if (!best || (n.ridership || 0) > (best.ridership || 0)) best = n;
  }
  return best;
}

// 駅ごとのゾーン番号（Map nodeId → zone）
export function stationZones(graph, f) {
  const out = new Map();
  const c = fareCenter(graph, f);
  if (!c) return out;
  for (const n of graph.nodes.values()) {
    if (n.mode !== 'rail') continue;
    out.set(n.id, zoneOf(f, Math.hypot(n.xy[0] - c.xy[0], n.xy[1] - c.xy[1])));
  }
  return out;
}

// 運賃表のサンプル（UI 用）：距離ごとの運賃
export function fareTable(f, kms = [2, 5, 10, 20, 40]) {
  return kms.map((km) => ({ km, yen: Math.round(tripFare(f, { km, zones: f.type === 'zone' ? zoneOf(f, km) : 1 })) }));
}
