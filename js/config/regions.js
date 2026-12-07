// プレイ可能地域の定義（将来の全国・複数地域展開に備えたプリセット構成）

export const REGIONS = {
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
