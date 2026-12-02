// 物の流れ。産地から町や輸出港へ、道路・鉄道・船のうち安い方法で運ぶ
import { GOODS } from './data/goods.js';
import { distKm } from './geo.js';
import { era } from './rules.js';

function interp(table, year) {
  if (year <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (year <= table[i][0]) {
      const [y0, v0] = table[i - 1], [y1, v1] = table[i];
      return v0 + (v1 - v0) * (year - y0) / (y1 - y0);
    }
  }
  return table[table.length - 1][1];
}

// 1トン・1km あたりの運ぶ費用（明治初期の円）
export const freightRates = {
  road: (y) => interp([[1872, 0.15], [1925, 0.08], [1960, 0.035], [1990, 0.02]], y),
  rail: 0.02,
  ship: 0.008,
  railHandling: 0.3,
  portHandling: 0.5,
};
const RAIL_FARE = 0.04;   // 鉄道会社（プレイヤー）が受け取る運賃（円/t·km、積み下ろしの手数料込み）
const PORT_FEE = 0.3;     // 自分で造った港が受け取る使用料（円/t）

export function goodTrend(good, year) { return interp(GOODS[good].trend, year); }

// 東京湾の内か外か（湾の外と中を船で行き来するときは房総半島を回る）
export function inBay(p) { return p.lat > 35.25 && p.lat < 35.75 && p.lon > 139.55 && p.lon < 140.15; }
function seaKm(a, b) {
  let d = distKm([a.lon, a.lat], [b.lon, b.lat]) * 1.3;
  if (inBay(a) !== inBay(b)) d += 120;
  return d;
}

export function computeFreight(state, net, year) {
  const roadRate = freightRates.road(year);
  const road = (d) => d * 1.25 * roadRate;
  const ports = state.ports.filter((p) => p.status === 'active');
  const stations = net.stations;

  const nearSt = (pt, maxKm) => {
    const out = [];
    stations.forEach((st, a) => { const d = distKm(pt, [st.lon, st.lat]); if (d <= maxKm) out.push({ a, d }); });
    return out;
  };
  // 地点から地点への陸の運び方（道路か鉄道）で一番安いもの
  const landLeg = (from, fromSt, to, toSt) => {
    const dd = distKm(from, to);
    let best = { cost: road(dd), mode: 'road', railKm: 0, a: -1, b: -1 };
    for (const p of fromSt) for (const q of toSt) {
      if (p.a === q.a) continue;
      const km = net.km[p.a][q.a];
      if (!isFinite(km)) continue;
      const c = road(p.d) + freightRates.railHandling * 2 + km * freightRates.rail + road(q.d);
      if (c < best.cost) best = { cost: c, mode: 'rail', railKm: km, a: p.a, b: q.a };
    }
    return best;
  };

  const portPt = ports.map((p) => [p.lon, p.lat]);
  const portSt = portPt.map((pt) => nearSt(pt, 2));
  const cities = state.towns.filter((t) => t.pop >= 20000);
  const cityPt = cities.map((t) => [t.lon, t.lat]);
  const citySt = cities.map((t, i) => nearSt(cityPt[i], t.s * 1.5 + 2));
  // 港から町への陸の運び方（全産地で共通）
  const portToCity = ports.map((p, A) => cities.map((t, j) => landLeg(portPt[A], portSt[A], cityPt[j], citySt[j])));

  let revenue = 0;
  const segTons = new Map(), segRev = new Map();
  const segLen = new Map(state.segments.map((x) => [x.id, x.lengthKm || 0]));
  const portTons = new Map(ports.map((p) => [p.id, 0]));
  const flows = [];
  const priceIdx = era.priceIndex(year);

  for (const site of state.sites) {
    const g = GOODS[site.good];
    const sPt = [site.lon, site.lat];
    const sSt = nearSt(sPt, 6);
    const toPort = ports.map((p, A) => landLeg(sPt, sSt, portPt[A], portSt[A]));
    const scale = g.tol;

    // 行き先の候補と、それぞれへの一番安い運び方
    const cands = [];
    const addShip = (destIdx, destLeg, baseCand) => {
      let best = baseCand;
      ports.forEach((pa, A) => ports.forEach((pb, B) => {
        if (A === B) return;
        const c = toPort[A].cost + freightRates.portHandling * 2 + seaKm(pa, pb) * freightRates.ship + destLeg(B).cost;
        if (c < best.cost) best = { cost: c, mode: 'ship', legs: [toPort[A], destLeg(B)], ports: [pa.id, pb.id] };
      }));
      return best;
    };
    if (g.dest === 'city') {
      cities.forEach((t, j) => {
        const land = landLeg(sPt, sSt, cityPt[j], citySt[j]);
        let c = { cost: land.cost, mode: land.mode, legs: [land], ports: [] };
        c = addShip(j, (B) => portToCity[B][j], c);
        cands.push({ dest: { kind: 'town', id: t.id, lon: t.lon, lat: t.lat, name: t.name }, weight: t.pop, ...c });
      });
    } else {
      ports.forEach((p, A) => {
        if (!p.exportPort) return;
        const leg = toPort[A];
        let c = { cost: leg.cost, mode: leg.mode, legs: [leg], ports: [p.id] };
        c = addShip(A, (B) => (B === A ? { cost: 0, railKm: 0 } : { cost: Infinity }), c);
        cands.push({ dest: { kind: 'port', id: p.id, lon: p.lon, lat: p.lat, name: p.name }, weight: 1, ...c });
      });
    }

    let wsum = 0;
    for (const c of cands) { c.f = Math.exp(-c.cost / scale); c.w = c.weight * c.f; wsum += c.w; }
    let shipped = 0;
    const siteFlows = [];
    for (const c of cands) {
      if (!wsum || c.w <= 0) continue;
      const share = c.w / wsum;
      const tons = site.prod * share * c.f;
      if (tons < 1) continue;
      shipped += tons;
      let railKm = 0;
      for (const leg of c.legs) railKm += leg.railKm || 0;
      revenue += tons * railKm * RAIL_FARE * priceIdx;
      for (const leg of c.legs) {
        if (leg.mode !== 'rail' || leg.a < 0) continue;
        for (const sid of net.pathSegs(leg.a, leg.b)) {
          segTons.set(sid, (segTons.get(sid) || 0) + tons);
          segRev.set(sid, (segRev.get(sid) || 0) + tons * segLen.get(sid) * RAIL_FARE * priceIdx);
        }
      }
      for (const pid of c.ports) {
        portTons.set(pid, (portTons.get(pid) || 0) + tons);
        const port = ports.find((p) => p.id === pid);
        if (port && !port.initial) revenue += tons * PORT_FEE * priceIdx;
      }
      const mode = c.mode === 'ship' ? 'ship' : (railKm > 0 ? 'rail' : 'road');
      siteFlows.push({ site: site.id, good: site.good, dest: c.dest, tons, mode, cost: c.cost, ports: mode === 'ship' ? c.ports : [] });
    }
    site.shipped = shipped;
    site.shipRate = site.prod ? shipped / site.prod : 0;
    site.flows = siteFlows.sort((a, b) => b.tons - a.tons).slice(0, 5);
    flows.push(...site.flows);
  }
  for (const p of state.ports) p.tons = portTons.get(p.id) || 0;
  for (const sg of state.segments) { sg.tons = segTons.get(sg.id) || 0; sg.freightRev = segRev.get(sg.id) || 0; }
  return { revenue, flows };
}

// 毎月：生産量を、出荷できる割合に応じた目標へ少しずつ近づける。産地の町には産業の効果
export function updateProduction(state, year) {
  for (const t of state.towns) t.industry = 0;
  for (const site of state.sites) {
    const target = site.base * goodTrend(site.good, year) * (0.4 + 1.6 * (site.shipRate ?? 0));
    site.prod += (target - site.prod) * 0.012;
    let near = null, bd = Infinity;
    for (const t of state.towns) { const d = distKm([t.lon, t.lat], [site.lon, site.lat]); if (d < bd) { bd = d; near = t; } }
    if (near) near.industry += (site.shipped || 0) * GOODS[site.good].value / 1e6;
  }
}
