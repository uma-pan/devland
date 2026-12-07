// 車種（系統ごとに選ぶ車両）と列車種別。DOM 非依存
// vmax: 最高速度 km/h、accel/decel: 起動加速度・減速度 km/h/s、capPerCar: 1 両の定員、baseCars/maxCars: 標準・最大両数
// costPerCarKm: 運行費 円/両km、pricePerCar: 車両購入費 円/両、lifeYears: 耐用年数、carLenM: 1 両の長さ m（描画用）
export const STOCKS = {
  lrv:        { name: 'LRV（低床路面電車）', groups: ['tram'],          vmax: 70,  accel: 3.5, decel: 4.5, capPerCar: 160, baseCars: 1,  maxCars: 3,  unit: '編成', costPerCarKm: 450, pricePerCar: 3.2e8, lifeYears: 30, carLenM: 30 },
  monorail:   { name: 'モノレール車両',     groups: ['monorail'],      vmax: 80,  accel: 3.5, decel: 4.0, capPerCar: 105, baseCars: 4,  maxCars: 8,  unit: '両',   costPerCarKm: 225, pricePerCar: 2.2e8, lifeYears: 30, carLenM: 15 },
  dmu:        { name: '気動車',             groups: ['conventional'],  vmax: 100, accel: 1.8, decel: 3.5, capPerCar: 125, baseCars: 2,  maxCars: 6,  unit: '両',   costPerCarKm: 340, pricePerCar: 2.0e8, lifeYears: 25, carLenM: 21 },
  commuter:   { name: '通勤形電車',         groups: ['conventional'],  vmax: 120, accel: 3.3, decel: 4.2, capPerCar: 150, baseCars: 10, maxCars: 15, unit: '両',   costPerCarKm: 195, pricePerCar: 1.4e8, lifeYears: 30, carLenM: 20 },
  suburban:   { name: '近郊形電車',         groups: ['conventional'],  vmax: 130, accel: 2.5, decel: 4.2, capPerCar: 137.5, baseCars: 8,  maxCars: 15, unit: '両',   costPerCarKm: 187, pricePerCar: 1.6e8, lifeYears: 30, carLenM: 20 },
  liner:      { name: 'ライナー（座席指定）', groups: ['conventional'], vmax: 130, accel: 2.5, decel: 4.2, capPerCar: 80,  baseCars: 8,  maxCars: 12, unit: '両',   costPerCarKm: 230, pricePerCar: 2.0e8, lifeYears: 30, carLenM: 20 },
  ltd:        { name: '特急形電車',         groups: ['conventional'],  vmax: 160, accel: 2.2, decel: 4.0, capPerCar: 62,  baseCars: 8,  maxCars: 12, unit: '両',   costPerCarKm: 265, pricePerCar: 2.6e8, lifeYears: 25, carLenM: 21 },
  bus:        { name: '路線バス（大型）',   groups: ['bus'],           vmax: 60,  accel: 3.0, decel: 4.0, capPerCar: 75,  baseCars: 1,  maxCars: 1,  unit: '台',   costPerCarKm: 520, pricePerCar: 3.0e7, lifeYears: 15, carLenM: 11 },
  brt:        { name: '連節バス（BRT）',    groups: ['bus'],           vmax: 60,  accel: 2.6, decel: 4.0, capPerCar: 115, baseCars: 1,  maxCars: 1,  unit: '台',   costPerCarKm: 700, pricePerCar: 9.0e7, lifeYears: 15, carLenM: 18 },
  ferry:      { name: 'カーフェリー',       groups: ['ferry'],         vmax: 35,  accel: 0.3, decel: 0.4, capPerCar: 600, baseCars: 1,  maxCars: 1,  unit: '隻',   costPerCarKm: 2600, pricePerCar: 4.0e9, lifeYears: 25, carLenM: 120 },
  hydrofoil:  { name: '高速船',             groups: ['ferry'],         vmax: 70,  accel: 0.6, decel: 0.8, capPerCar: 260, baseCars: 1,  maxCars: 1,  unit: '隻',   costPerCarKm: 3400, pricePerCar: 2.2e9, lifeYears: 20, carLenM: 30 },
  // 貨物列車：旅客は乗せない。freightPerCar はコンテナ車 1 両の積載（トラック換算の台数・1 台 10t）
  freight:    { name: 'コンテナ貨物列車',   groups: ['conventional'],  vmax: 110, accel: 1.0, decel: 3.0, capPerCar: 0,   baseCars: 20, maxCars: 26, unit: '両',   costPerCarKm: 110, pricePerCar: 6.0e7, lifeYears: 30, carLenM: 20, freight: true, freightPerCar: 2.5 },
  shinkansen: { name: '新幹線電車',         groups: ['shinkansen'],    vmax: 300, accel: 2.6, decel: 4.0, capPerCar: 82,  baseCars: 16, maxCars: 16, unit: '両',   costPerCarKm: 262, pricePerCar: 3.0e8, lifeYears: 20, carLenM: 25 },
};
export const STOCK_IDS = Object.keys(STOCKS);

// 線路種別 → 既定の車種（旧セーブ・新規系統）
export const DEFAULT_STOCK_FOR_KIND = {
  tram: 'lrv', monorail: 'monorail', local_rail: 'dmu', rail: 'suburban',
  commuter_rail: 'commuter', subway: 'commuter', shinkansen: 'shinkansen', bus: 'bus', ferry: 'ferry',
};

// 列車種別：stopsAll＝経路上の駅すべてに停車、surcharge＝料金券（特急料金・ライナー券）を取れる
export const SERVICE_TYPES = {
  local:   { name: '各駅停車', short: '各停', stopsAll: true,  surcharge: false },
  rapid:   { name: '快速',     short: '快速', stopsAll: false, surcharge: false },
  express: { name: '急行',     short: '急行', stopsAll: false, surcharge: false },
  liner:   { name: 'ライナー', short: 'ライナー', stopsAll: false, surcharge: true },
  ltd:     { name: '特急',     short: '特急', stopsAll: false, surcharge: true },
};
export const SERVICE_TYPE_IDS = Object.keys(SERVICE_TYPES);
export const SURCHARGE_MAX = 1.5; // 運賃の +150% まで
export const DEFAULT_SURCHARGE = { liner: 0.3, ltd: 0.6 };

export function railGroupOf(kind, INFRA_EDGES) {
  const d = INFRA_EDGES?.[kind];
  if (kind === 'tram') return 'tram';
  if (kind === 'monorail') return 'monorail';
  if (kind === 'bus') return 'bus';
  if (kind === 'ferry') return 'ferry';
  return d?.railGroup || (kind === 'shinkansen' ? 'shinkansen' : 'conventional');
}

// 線路種別で走れる車種
export function stocksForKind(kind, INFRA_EDGES) {
  const grp = railGroupOf(kind, INFRA_EDGES);
  return STOCK_IDS.filter((id) => STOCKS[id].groups.includes(grp) || (grp === 'conventional' && id === 'lrv' && kind === 'local_rail'));
}

export function lineStock(line) {
  return STOCKS[line?.stock] || STOCKS[DEFAULT_STOCK_FOR_KIND[line?.trainKind] || 'suburban'];
}
export function lineStockId(line) {
  return STOCKS[line?.stock] ? line.stock : (DEFAULT_STOCK_FOR_KIND[line?.trainKind] || 'suburban');
}
export const isFreightStock = (id) => !!STOCKS[id]?.freight;
export const lineCars = (line) => Math.max(1, Math.round(lineStock(line).baseCars * (line?.consist || 1)));
export const trainCapacity = (line) => lineStock(line).capPerCar * lineCars(line);
export const costPerTrainKm = (line) => lineStock(line).costPerCarKm * lineCars(line);
export const svcTypeOf = (line) => (SERVICE_TYPES[line?.svcType] ? line.svcType : (line?.express ? 'rapid' : 'local'));
export const surchargeOf = (line) => (SERVICE_TYPES[svcTypeOf(line)].surcharge ? Math.max(0, Math.min(SURCHARGE_MAX, Number(line?.surcharge ?? DEFAULT_SURCHARGE[svcTypeOf(line)] ?? 0))) : 0);

// 1 駅停車あたりのロス（分）：停車時間＋加減速で失う時間。v は駅間の巡航速度 km/h
export function stopLossMin(stock, vKmh, dwellMin = 0.35) {
  const v = Math.min(stock.vmax, Math.max(20, vKmh));
  return dwellMin + (v / (2 * stock.accel) + v / (2 * stock.decel)) / 60;
}
