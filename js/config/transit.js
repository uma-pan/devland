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
