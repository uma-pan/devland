// プレイ可能地域の定義（将来の全国・複数地域展開に備えたプリセット構成）

export const REGIONS = {
  hokkaido: {
    id: 'hokkaido',
    name: '北海道',
    bounds: { west: 139.3, east: 145.9, south: 41.3, north: 45.6 },
    refLat: 43.2,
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
};

export const DEFAULT_REGION_ID = 'hokkaido';

export function getRegion(id = DEFAULT_REGION_ID) {
  return REGIONS[id] || REGIONS[DEFAULT_REGION_ID];
}
