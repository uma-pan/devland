// 運行系統（列車の運転系統）の定義：車両性能・運行費・本数/運賃の選択肢・系統カラー
// DOM 非依存

// 鉄道種別ごとの1編成あたり定員（人）と運行費（円/列車km）
export const TRAIN_SPECS = {
  tram:          { name: 'LRV',            capacity: 160,  costPerTrainKm: 450 },
  monorail:      { name: 'モノレール車両', capacity: 420,  costPerTrainKm: 900 },
  local_rail:    { name: '気動車・2両',    capacity: 260,  costPerTrainKm: 700 },
  rail:          { name: '近郊形・8両',    capacity: 1100, costPerTrainKm: 1500 },
  commuter_rail: { name: '通勤形・10両',   capacity: 1500, costPerTrainKm: 2000 },
  subway:        { name: '地下鉄・10両',   capacity: 1400, costPerTrainKm: 1900 },
  shinkansen:    { name: '新幹線・16両',   capacity: 1300, costPerTrainKm: 4200 },
};

export const SERVICE_HOURS_PER_DAY = 18; // 5時〜23時
export const STATION_OP_SHARE = 0.12; // 駅業務・券売など運賃に比例する費用
export const TPH_OPTIONS = [1, 2, 4, 6, 8, 10, 12, 15, 20, 30];
export const DEFAULT_TPH = 6;
export const FARE_OPTIONS = [0.6, 0.8, 1.0, 1.25, 1.5, 2.0];
export const MAX_WAIT_MIN = 30;

// ---------- 細かな運行設定（ラッシュ/日中の本数・始発/終電・編成両数・運賃） ----------
export const TPH_MIN = 1;
export const TPH_MAX = 30;
export const FARE_MIN = 0.5;
export const FARE_MAX = 2.5;
export const FIRST_HOUR_RANGE = [4, 8];   // 始発（時）
export const LAST_HOUR_RANGE = [20, 26];  // 終電（時・24以上は翌日。25＝翌1時）
export const DEFAULT_FIRST_HOUR = 5;
export const DEFAULT_LAST_HOUR = 23;
// ラッシュ時間帯（朝7〜9時・夕17〜19時）
export const PEAK_HOURS = [7, 8, 17, 18];
// 1日の時間帯別の移動需要（相対値・0〜23時）
export const HOURLY_DEMAND = [
  0.1, 0.05, 0.05, 0.05, 0.1, 0.4, 0.8, 2.0, 2.0, 1.0, 0.7, 0.7,
  0.7, 0.7, 0.7, 0.75, 1.0, 1.8, 1.8, 1.0, 0.7, 0.5, 0.35, 0.2,
];
const DEFAULT_DEMAND_SUM = HOURLY_DEMAND.slice(DEFAULT_FIRST_HOUR, DEFAULT_LAST_HOUR).reduce((a, b) => a + b, 0);

// 鉄道種別ごとの標準両数と最大両数（ホーム長）
export const CAR_SPECS = {
  tram:          { base: 1,  max: 3,  unit: '編成' },
  monorail:      { base: 4,  max: 8,  unit: '両' },
  local_rail:    { base: 2,  max: 6,  unit: '両' },
  rail:          { base: 8,  max: 15, unit: '両' },
  commuter_rail: { base: 10, max: 15, unit: '両' },
  subway:        { base: 10, max: 10, unit: '両' },
  shinkansen:    { base: 16, max: 16, unit: '両' },
};
export const carSpec = (kind) => CAR_SPECS[kind] || CAR_SPECS.rail;
// 編成倍率（consist）⇄ 両数
export const carsFor = (kind, consist = 1) => Math.max(1, Math.round(carSpec(kind).base * consist));
export const consistForCars = (kind, cars) => {
  const c = carSpec(kind);
  return Math.max(1, Math.min(c.max * 2, Math.round(cars))) / c.base;
};

const clampNum = (v, a, b, d) => (Number.isFinite(Number(v)) ? Math.max(a, Math.min(b, Number(v))) : d);
export function lineHours(line) {
  const first = Math.round(clampNum(line?.first, FIRST_HOUR_RANGE[0], FIRST_HOUR_RANGE[1], DEFAULT_FIRST_HOUR));
  const last = Math.round(clampNum(line?.last, LAST_HOUR_RANGE[0], LAST_HOUR_RANGE[1], DEFAULT_LAST_HOUR));
  return { first, last };
}
export const offPeakTph = (line) => clampNum(line?.tphOff, TPH_MIN, TPH_MAX, line?.tph || DEFAULT_TPH);
// 時刻 h（0〜25）の運転本数
export function tphAtHour(line, h) {
  const { first, last } = lineHours(line);
  if (h < first || h >= last) return 0;
  return PEAK_HOURS.includes(h % 24) ? line.tph : offPeakTph(line);
}
// 1日の片道運転本数（本）
export function dailyTrains(line) {
  const { first, last } = lineHours(line);
  let n = 0;
  for (let h = first; h < last; h++) n += tphAtHour(line, h);
  return n;
}
// 需要で重み付けした実効本数（本/時）：待ち時間・輸送力の計算に使う。
// 標準の運転時間（5〜23時）で終日同じ本数なら tph と一致する。運転時間を削ると深夜・早朝の客を取りこぼす
export function effectiveTph(line) {
  const { first, last } = lineHours(line);
  let s = 0;
  for (let h = first; h < last; h++) s += HOURLY_DEMAND[h % 24] * tphAtHour(line, h);
  return Math.round((s / DEFAULT_DEMAND_SUM) * 100) / 100;
}
// 運行設定の正規化（セーブ復元・UI 入力）
export function sanitizeLineService(l) {
  const out = {
    tph: Math.round(clampNum(l?.tph, TPH_MIN, TPH_MAX, DEFAULT_TPH)),
    fare: Math.round(clampNum(l?.fare, FARE_MIN, FARE_MAX, 1) * 100) / 100,
    consist: clampNum(l?.consist, 0.1, 4, 1),
  };
  out.tphOff = Math.round(clampNum(l?.tphOff, TPH_MIN, TPH_MAX, out.tph));
  Object.assign(out, lineHours(l));
  return out;
}
export const hourLabel = (h) => (h >= 24 ? `翌${h - 24}時` : `${h}時`);

// 線路1本あたりの最大運転本数（本/時・片道）：単線は行き違いで制約が大きい
export function maxTphForTracks(tracks) {
  if (tracks <= 1) return 4;
  if (tracks === 2) return 24;
  return 24 * Math.floor(tracks / 2);
}

// 系統カラー（路線図・地図・列車表示に使用）
export const LINE_COLORS = [
  '#e60012', '#f39700', '#009944', '#0079c2', '#9b7cb6', '#00a7db',
  '#e85298', '#6cbb5a', '#b6007a', '#d7c447', '#8f5e2e', '#00ada9',
];
// 本数の短い表記：終日同じなら「6本/時」、分けていれば「8/4本/時」（ラッシュ/日中）
export const tphLabel = (line) => (line.tphOff !== undefined && line.tphOff !== line.tph ? `${line.tph}/${line.tphOff}本/時` : `${line.tph}本/時`);
// 運行間隔（分）の表記
export const headwayLabel = (tph) => { const m = 60 / tph; return Number.isInteger(m) ? `${m}分間隔` : `約${m.toFixed(1)}分間隔`; };
