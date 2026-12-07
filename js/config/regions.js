// プレイ可能地域の定義（日本全国同時開発＋地方圏プリセット）

// 日本全国モードでの10広域エリア（電力エリア・地域経済圏の単位＋クイックジャンプ座標）
export const JAPAN_AREAS = {
  hokkaido: { id: 'hokkaido', name: '北海道', center: [141.35, 43.06], zoom: 8.6 },
  tohoku:   { id: 'tohoku',   name: '東北',   center: [140.87, 38.27], zoom: 8.6 },
  kanto:    { id: 'kanto',    name: '関東',   center: [139.75, 35.66], zoom: 9.4 },
  hokuriku: { id: 'hokuriku', name: '北陸',   center: [136.65, 36.60], zoom: 8.8 },
  chubu:    { id: 'chubu',    name: '中部',   center: [136.91, 35.17], zoom: 9.0 },
  kansai:   { id: 'kansai',   name: '関西',   center: [135.48, 34.69], zoom: 9.3 },
  chugoku:  { id: 'chugoku',  name: '中国',   center: [132.46, 34.40], zoom: 8.8 },
  shikoku:  { id: 'shikoku',  name: '四国',   center: [133.80, 33.90], zoom: 8.5 },
  kyushu:   { id: 'kyushu',   name: '九州',   center: [130.42, 33.59], zoom: 8.8 },
  okinawa:  { id: 'okinawa',  name: '沖縄',   center: [127.68, 26.21], zoom: 9.8 },
};
export const JAPAN_AREA_IDS = Object.keys(JAPAN_AREAS);

const PREF_TO_AREA = {
  北海道: 'hokkaido',
  青森県: 'tohoku', 岩手県: 'tohoku', 宮城県: 'tohoku', 秋田県: 'tohoku', 山形県: 'tohoku', 福島県: 'tohoku', 新潟県: 'tohoku',
  茨城県: 'kanto', 栃木県: 'kanto', 群馬県: 'kanto', 埼玉県: 'kanto', 千葉県: 'kanto', 東京都: 'kanto', 神奈川県: 'kanto', 山梨県: 'kanto',
  富山県: 'hokuriku', 石川県: 'hokuriku', 福井県: 'hokuriku',
  長野県: 'chubu', 岐阜県: 'chubu', 静岡県: 'chubu', 愛知県: 'chubu', 三重県: 'chubu',
  滋賀県: 'kansai', 京都府: 'kansai', 大阪府: 'kansai', 兵庫県: 'kansai', 奈良県: 'kansai', 和歌山県: 'kansai',
  鳥取県: 'chugoku', 島根県: 'chugoku', 岡山県: 'chugoku', 広島県: 'chugoku', 山口県: 'chugoku',
  徳島県: 'shikoku', 香川県: 'shikoku', 愛媛県: 'shikoku', 高知県: 'shikoku',
  福岡県: 'kyushu', 佐賀県: 'kyushu', 長崎県: 'kyushu', 熊本県: 'kyushu', 大分県: 'kyushu', 宮崎県: 'kyushu', 鹿児島県: 'kyushu',
  沖縄県: 'okinawa',
};

export function prefToAreaId(pref) {
  return PREF_TO_AREA[pref] || 'kanto';
}

export const REGIONS = {
  japan: {
    id: 'japan',
    name: '日本全国',
    nationwide: true,
    bounds: { west: 122.5, east: 146.5, south: 24.0, north: 45.8 },
    refLat: 36.0,
    inside: '国内',
    outside: '海外',
    desc: '北海道から沖縄まで日本列島を1枚の地図で同時開発。新幹線・高速道路・国内航空・海運で1億人国家を築く。',
    initialCamera: { center: [137.5, 36.2], zoom: 5.4 },
    gateways: [
      { id: 'gw-tomakomai', name: '苫小牧港', kind: 'port', lon: 141.635, lat: 42.632, fixed: true, description: '北海道・道央圏の太平洋側ゲートウェイ。' },
      { id: 'gw-sendai',    name: '仙台塩釜港', kind: 'port', lon: 141.018, lat: 38.272, fixed: true, description: '東北地方の広域物流・旅客ゲートウェイ。' },
      { id: 'gw-niigata',   name: '新潟港', kind: 'port', lon: 139.071, lat: 37.947, fixed: true, description: '日本海側の主要物流ゲートウェイ。' },
      { id: 'gw-tokyo',     name: '東京港', kind: 'port', lon: 139.792, lat: 35.618, fixed: true, description: '首都圏のコンテナ・物流の玄関口。' },
      { id: 'gw-yokohama',  name: '横浜港', kind: 'port', lon: 139.660, lat: 35.452, fixed: true, description: '関東南部の国際旅客・貨物港。' },
      { id: 'gw-nagoya',    name: '名古屋港', kind: 'port', lon: 136.882, lat: 35.086, fixed: true, description: '中京圏・モノづくり大動脈の玄関口。' },
      { id: 'gw-osaka',     name: '大阪港', kind: 'port', lon: 135.432, lat: 34.650, fixed: true, description: '関西圏の物流・旅客の玄関口。' },
      { id: 'gw-hiroshima', name: '広島港', kind: 'port', lon: 132.463, lat: 34.351, fixed: true, description: '瀬戸内海・中国地方の中枢港。' },
      { id: 'gw-hakata',    name: '博多港', kind: 'port', lon: 130.402, lat: 33.606, fixed: true, description: '九州・アジア連絡の拠点港。' },
      { id: 'gw-naha',      name: '那覇港', kind: 'port', lon: 127.670, lat: 26.212, fixed: true, description: '沖縄・南西諸島の玄関口。' },
    ],
  },
  hokkaido: {
    id: 'hokkaido',
    name: '北海道',
    bounds: { west: 139.3, east: 145.9, south: 41.3, north: 45.6 },
    refLat: 43.2,
    inside: '道内',
    outside: '道外',
    desc: '石狩平野から道東まで、広大な北の大地。農業・酪農・漁業・林業の産業チェーンが育てやすい。',
    initialCamera: { center: [141.35, 42.75], zoom: 8.4 },
    // 初期状態は白紙地形＋最小限の域外接続ゲートウェイ港のみ
    gateways: [
      {
        id: 'gw-tomakomai',
        name: '苫小牧港',
        kind: 'port',
        lon: 141.635,
        lat: 42.632,
        fixed: true,
        description: '太平洋側の広域物流ゲートウェイ。石狩平野への南の玄関口。',
      },
      {
        id: 'gw-otaru',
        name: '小樽港',
        kind: 'port',
        lon: 141.008,
        lat: 43.198,
        fixed: true,
        description: '日本海側のゲートウェイ。道央西部への玄関口。',
      },
      {
        id: 'gw-hakodate',
        name: '函館港',
        kind: 'port',
        lon: 140.722,
        lat: 41.773,
        fixed: true,
        description: '津軽海峡に面する本州連絡ゲートウェイ。',
      },
    ],
  },
  kanto: {
    id: 'kanto',
    name: '東京圏',
    bounds: { west: 138.4, east: 141.0, south: 34.8, north: 36.9 },
    refLat: 35.7,
    inside: '圏内',
    outside: '圏外',
    desc: '関東平野と東京湾。平坦で街が広がりやすい一方、山地は西側に集まる。',
    initialCamera: { center: [139.75, 35.62], zoom: 9.2 },
    gateways: [
      { id: 'gw-tokyo', name: '東京港', kind: 'port', lon: 139.792, lat: 35.618, fixed: true, description: '東京湾奥のコンテナ・物流の玄関口。' },
      { id: 'gw-yokohama', name: '横浜港', kind: 'port', lon: 139.660, lat: 35.452, fixed: true, description: '国際旅客・貨物の玄関口。' },
      { id: 'gw-chiba', name: '千葉港', kind: 'port', lon: 140.080, lat: 35.585, fixed: true, description: '東京湾東岸の工業港。' },
    ],
  },
  kansai: {
    id: 'kansai',
    name: '関西圏',
    bounds: { west: 134.6, east: 136.6, south: 33.9, north: 35.6 },
    refLat: 34.7,
    inside: '圏内',
    outside: '圏外',
    desc: '大阪湾をかこむ大阪・京都・神戸。盆地と山に区切られた都市をつなぐ。',
    initialCamera: { center: [135.45, 34.68], zoom: 9.2 },
    gateways: [
      { id: 'gw-osaka', name: '大阪港', kind: 'port', lon: 135.432, lat: 34.650, fixed: true, description: '大阪湾奥の物流・旅客の玄関口。' },
      { id: 'gw-kobe', name: '神戸港', kind: 'port', lon: 135.200, lat: 34.680, fixed: true, description: '西日本の国際貿易港。' },
      { id: 'gw-sakai', name: '堺泉北港', kind: 'port', lon: 135.445, lat: 34.560, fixed: true, description: '大阪湾南部の工業港。' },
    ],
  },
};

export const REGION_IDS = Object.keys(REGIONS);

export const DEFAULT_REGION_ID = 'hokkaido';

export function getRegion(id = DEFAULT_REGION_ID) {
  return REGIONS[id] || REGIONS[DEFAULT_REGION_ID];
}
