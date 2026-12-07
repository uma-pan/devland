// 車両費と車両基地：系統ごとの保有車両（必要編成数×両数＋予備）を購入・売却・耐用年数で更新し、
// 駅に併設した車両基地から系統の終点までの回送距離で回送費を計上する。DOM 非依存
import { STOCKS, DEFAULT_STOCK_FOR_KIND, lineCars, lineStockId } from '../config/rollingStock.js';
import { trainsNeeded } from './operations.js';

export const SPARE_RATIO = 0.1;          // 検査・故障予備
export const SALVAGE_RATIO = 0.3;        // 売却時：残存価値の 3 割
export const DEPOT_LEVELS = [
  null,
  { name: '車両基地', cars: 120, cost: 8e9, upkeep: 3.0e8 },
  { name: '大規模車両基地（検修庫つき）', cars: 320, cost: 1.4e10, upkeep: 6.5e8 }, // cost は Lv1 からの追加分
];
export const NO_DEPOT_KM = 40;           // 車両基地がない・満杯の系統は、遠くの基地（委託検修）まで回送する
export const DEPOT_NODE_KINDS = new Set(['station']);

const isNonRail = (l) => l?.mode === 'bus' || l?.mode === 'ferry';
export const fleetStockId = (line) => (STOCKS[line?.stockId] ? line.stockId : line?.mode && DEFAULT_STOCK_FOR_KIND[line.mode] && !STOCKS[line.stock] ? DEFAULT_STOCK_FOR_KIND[line.mode] : lineStockId(line));
export const fleetStock = (line) => STOCKS[fleetStockId(line)];
const carsPerSet = (line) => lineCars({ ...line, stock: fleetStockId(line) });

// 必要両数（バス・船は台数・隻数）
export function requiredCars(line) {
  if (!line?.valid) return 0;
  const sets = trainsNeeded(line);
  const cars = sets * carsPerSet(line);
  return cars + Math.ceil(cars * SPARE_RATIO);
}

// 車両の購入費（必要両数を新たにそろえる場合）
export function purchaseCost(line, cars = requiredCars(line)) {
  return Math.round(cars * fleetStock(line).pricePerCar);
}

export function salvageValue(stock, cars, ageMonths) {
  const life = (stock.lifeYears || 25) * 12;
  return Math.round(cars * stock.pricePerCar * Math.max(0.05, 1 - ageMonths / life) * SALVAGE_RATIO);
}

// 毎月（と系統を変えた直後）：不足分を買い、余剰を売り、耐用年数を過ぎたら更新する。
// advanceMonth=true なら車齢を 1 か月進める。戻り値は出来事の一覧（所持金はここで増減）
export function settleFleet(game, { advanceMonth = false } = {}) {
  const events = [];
  const free = !game.fleetReady;
  game.fleetReady = true;
  for (const line of game.world.transit.all()) {
    const stock = fleetStock(line);
    const stockId = fleetStockId(line);
    let f = line.fleet || null;
    // 車種を変えたら旧車両は売却
    if (f && f.stockId !== stockId) {
      const old = STOCKS[f.stockId];
      if (old && f.cars > 0) {
        const v = salvageValue(old, f.cars, f.age);
        game.money += v;
        events.push({ lineId: line.id, kind: 'sell', cars: f.cars, cost: -v, stockId: f.stockId });
      }
      f = null;
    }
    if (!f) f = { stockId, cars: 0, age: 0 };
    if (advanceMonth && f.cars > 0) f.age += 1;
    const need = requiredCars(line);
    if (need > f.cars) {
      const add = need - f.cars;
      const cost = free ? 0 : Math.round(add * stock.pricePerCar);
      game.money -= cost;
      // 車齢は両数で加重平均（新車は 0 か月）
      f.age = f.cars + add > 0 ? (f.age * f.cars) / (f.cars + add) : 0;
      f.cars = need;
      if (cost > 0) events.push({ lineId: line.id, kind: 'buy', cars: add, cost, stockId });
    } else if (need < f.cars) {
      const sub = f.cars - need;
      const v = salvageValue(stock, sub, f.age);
      game.money += v;
      f.cars = need;
      events.push({ lineId: line.id, kind: 'sell', cars: sub, cost: -v, stockId });
    }
    if (f.cars > 0 && f.age >= (stock.lifeYears || 25) * 12) {
      const cost = Math.round(f.cars * stock.pricePerCar);
      game.money -= cost;
      f.age = 0;
      events.push({ lineId: line.id, kind: 'renew', cars: f.cars, cost, stockId });
    }
    line.fleet = f.cars > 0 ? f : undefined;
  }
  return events;
}

// 線路網上の距離（km）：車両基地からの単一始点 Dijkstra（鉄道の線路だけ）
function railDistFrom(graph, startId) {
  const dist = new Map([[startId, 0]]);
  const done = new Set();
  const q = [[0, startId]];
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (q[i][0] < q[bi][0]) bi = i;
    const [d, u] = q.splice(bi, 1)[0];
    if (done.has(u)) continue;
    done.add(u);
    for (const e of graph.edgesOf(u)) {
      if (e.mode !== 'rail') continue;
      const v = e.from === u ? e.to : e.from;
      const nd = d + e.lengthKm;
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); q.push([nd, v]); }
    }
  }
  return dist;
}

export function depotNodes(graph) {
  return [...graph.nodes.values()].filter((n) => n.depot > 0 && DEPOT_LEVELS[n.depot]);
}

// 系統を最寄りの車両基地へ割り当て（容量を超えたら次に近い基地、どこも無理なら遠方回送）、
// line.depotId / line.deadheadKm / line.deadheadCost（円/年）と、基地の使用両数 node.depotUsed を書き込む
export function assignDepots(graph, lines, { daysPerYear = 365 } = {}) {
  const depots = depotNodes(graph);
  for (const d of depots) d.depotUsed = 0;
  const dists = new Map(depots.map((d) => [d.id, railDistFrom(graph, d.id)]));
  const rail = lines.filter((l) => l.valid && !isNonRail(l));
  for (const l of lines) { l.depotId = null; l.deadheadKm = 0; l.deadheadCost = 0; }
  // 大きい系統から順に近い基地を確保
  rail.sort((a, b) => requiredCars(b) - requiredCars(a));
  for (const l of rail) {
    const need = l.fleet?.cars || requiredCars(l);
    const ends = [l.route.nodeIds[0], l.route.nodeIds[l.route.nodeIds.length - 1]];
    const opts = depots.map((d) => {
      const dm = dists.get(d.id);
      // 経路上のどこかに基地があれば回送はほぼ不要
      const onRoute = l.route.nodeIds.includes(d.id);
      const km = onRoute ? 0 : Math.min(...ends.map((id) => dm.get(id) ?? Infinity));
      return { d, km };
    }).filter((o) => Number.isFinite(o.km)).sort((a, b) => a.km - b.km);
    const pick = opts.find((o) => o.d.depotUsed + need <= DEPOT_LEVELS[o.d.depot].cars);
    const km = pick ? pick.km : NO_DEPOT_KM;
    if (pick) { pick.d.depotUsed += need; l.depotId = pick.d.id; }
    l.deadheadKm = km;
    // 朝の出庫・夜の入庫で 1 編成 1 日 1 往復の回送
    const sets = trainsNeeded(l);
    const st = fleetStock(l);
    l.deadheadCost = Math.round(sets * 2 * km * carsPerSet(l) * st.costPerCarKm * daysPerYear);
  }
  return depots;
}

export function depotUpkeepPerYear(graph) {
  let s = 0;
  for (const n of depotNodes(graph)) for (let lv = 1; lv <= n.depot; lv++) s += DEPOT_LEVELS[lv].upkeep;
  return s;
}

// 保有車両の簿価（残存価値）合計
export function fleetBookValue(lines) {
  let s = 0;
  for (const l of lines) {
    const f = l.fleet;
    const st = f && STOCKS[f.stockId];
    if (st) s += f.cars * st.pricePerCar * Math.max(0, 1 - f.age / ((st.lifeYears || 25) * 12));
  }
  return Math.round(s);
}
