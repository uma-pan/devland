// MapLibre レイヤー定義・2.5D 立体建築(fill-extrusion)・自動生活道路・GIS オーバーレイ切替（7ビュー）
import { MESH_ZONES } from '../config/constants.js';
import { toXY } from '../geo.js';
import { gridBoundsPoly } from '../model/grid.js';
import { buildHubBuildingsGeoJSON } from '../model/buildings.js';
import { junctionFeatures, junctionPictogram } from '../model/junctions.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

export const OVERLAY_MODES = [
  {
    id: 'normal',
    label: '通常',
    legendTitle: '2D 地図景観（街区・建築・道路鉄道網）',
    gradient: 'linear-gradient(90deg, #dce8ad, #f7f5ee, #ffe082, #f39a4a)',
    minLabel: '住宅・郊外',
    maxLabel: '都心・幹線',
  },
  {
    id: 'pop',
    label: '人口密度',
    legendTitle: '夜間人口密度（人/km²）',
    gradient: 'linear-gradient(90deg, #f7f4e8, #fde047, #fb923c, #e11d48, #7e22ce)',
    minLabel: '0',
    maxLabel: '40,000+',
  },
  {
    id: 'daynight',
    label: '昼夜間比',
    legendTitle: '昼夜間人口比（昼÷夜）',
    gradient: 'linear-gradient(90deg, #2563eb, #93c5fd, #f8fafc, #fca5a5, #dc2626)',
    minLabel: '夜型(0.4)',
    maxLabel: '都心(2.5+)',
  },
  {
    id: 'landvalue',
    label: '地価',
    legendTitle: '地価（円/m²・対数）',
    gradient: 'linear-gradient(90deg, #bbf7d0, #fde047, #fb923c, #ef4444, #a21caf)',
    minLabel: '1万円',
    maxLabel: '300万円+',
  },
  {
    id: 'access',
    label: '到達性',
    legendTitle: 'アクセシビリティ（到達性）',
    gradient: 'linear-gradient(90deg, #e0f2fe, #38bdf8, #6366f1, #4c1d95)',
    minLabel: '低(0%)',
    maxLabel: '高(100%)',
  },
  {
    id: 'congestion',
    label: '混雑率',
    legendTitle: '路線交通量・混雑率',
    gradient: 'linear-gradient(90deg, #22c55e, #eab308, #f97316, #dc2626)',
    minLabel: '空(0%)',
    maxLabel: '混雑(120%+)',
  },
  {
    id: 'profit',
    label: '収益',
    legendTitle: '区間ごとの損益（列車運行費を按分・億円/km/年）',
    gradient: 'linear-gradient(90deg, #7f1d1d, #dc2626, #fca5a5, #e5e7eb, #86efac, #16a34a, #14532d)',
    minLabel: '赤字 −3',
    maxLabel: '+6 黒字',
  },
  {
    id: 'ridership',
    label: '乗車率',
    legendTitle: '鉄道の乗車率（色）と断面輸送量（太さ・人/日）',
    gradient: 'linear-gradient(90deg, #93c5fd, #22c55e, #eab308, #f97316, #dc2626, #7e22ce)',
    minLabel: '空き(0%)',
    maxLabel: '超満員(200%)',
  },
  {
    id: 'happy',
    label: '満足度',
    legendTitle: '住民満足度（人口のある地区）',
    gradient: 'linear-gradient(90deg, #dc2626, #f97316, #facc15, #84cc16, #16a34a)',
    minLabel: '不満(20%)',
    maxLabel: '満足(90%+)',
  },
  {
    id: 'service',
    label: 'サービス',
    legendTitle: '公共サービスのカバー率（医療・教育・消防・警察の加重平均）',
    gradient: 'linear-gradient(90deg, #7f1d1d, #ef4444, #fbbf24, #a3e635, #0ea5e9)',
    minLabel: '不足(0%)',
    maxLabel: '充足(100%)',
  },
  {
    id: 'parking',
    label: '駐車',
    legendTitle: '駐車場の需給（来訪車 ÷ 駐車容量）',
    gradient: 'linear-gradient(90deg, #16a34a, #a3e635, #fbbf24, #ef4444, #7f1d1d)',
    minLabel: '余裕',
    maxLabel: '不足(2倍+)',
  },
  {
    id: 'level',
    label: '建物Lv',
    legendTitle: '建物のレベル（Lv1〜5）と衰退（茶＝空き家・黒＝廃墟）',
    gradient: 'linear-gradient(90deg, #1c1917, #a16207, #fde68a, #86efac, #22c55e, #0e7490, #6d28d9)',
    minLabel: '廃墟・空き家',
    maxLabel: 'Lv5',
  },
  {
    id: 'district',
    label: '市域・地区',
    legendTitle: '設定した市域・地区（クリックで市勢要覧・全国順位）',
    gradient: 'linear-gradient(90deg, #e11d48, #2563eb, #16a34a, #d97706, #7c3aed)',
    minLabel: '市域ごとの色',
    maxLabel: '破線＝市境',
  },
  {
    id: 'terrain',
    label: '地形適性',
    legendTitle: 'セル開発適性（傾斜・標高）',
    gradient: 'linear-gradient(90deg, #ef4444, #f59e0b, #84cc16, #16a34a)',
    minLabel: '困難(0%)',
    maxLabel: '適地(100%)',
  },
];

function zoneMatchExpr(prop) {
  const expr = ['match', ['get', 'z']];
  for (const [code, def] of Object.entries(MESH_ZONES)) {
    expr.push(code, def[prop]);
  }
  expr.push('#cccccc');
  return expr;
}

// 通常モード（2D 地図 / 2.5D 建築模型ビュー）：柔らかな街区パステルカラーで地図としての可読性を高める
function URBAN_GROUND_COLOR() {
  const expr = ['match', ['get', 'z']];
  for (const [code, def] of Object.entries(MESH_ZONES)) {
    expr.push(code, def.ground || def.color);
  }
  expr.push('#e8e6de');
  return expr;
}
const URBAN_GROUND_OPACITY = ['interpolate', ['linear'], ['get', 'dev'], 0, 0.42, 0.25, 0.65, 1, 0.80];
const FOOTPRINT_2D_COLOR = () => zoneMatchExpr('footprint');
const FOOTPRINT_2D_LINE = () => zoneMatchExpr('footprintLine');
const NORMAL_CASING_COLOR = ['coalesce', ['get', 'casing'], '#ffffff'];

// ゾーニングツール選択中：用途色をはっきり表示して塗りやすくする
const ZONING_FILL_COLOR = () => ['interpolate', ['linear'], ['get', 'dev'], 0, zoneMatchExpr('color'), 1, zoneMatchExpr('dark')];
const ZONING_FILL_OPACITY = ['interpolate', ['linear'], ['get', 'dev'], 0, 0.36, 0.25, 0.62, 1, 0.78];

const NORMAL_EDGE_COLOR = ['get', 'color'];
const NORMAL_EDGE_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['*', ['get', 'w'], 0.45], 14, ['*', ['get', 'w'], 2.2]];
// 高架の重ね描き（ovp 1：立体交差の本線は一回り細く、2：その他の高架道路は通常の太さ）
const ovpK = (narrow, normal) => ['case', ['==', ['get', 'ovp'], 1], narrow, normal];
const OVP_EDGE_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['*', ['get', 'w'], ovpK(0.3, 0.45)], 14, ['*', ['get', 'w'], ovpK(1.45, 2.2)]];
const OVP_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['+', ['*', ['get', 'w'], ovpK(0.3, 0.45)], 0.8], 14, ['+', ['*', ['get', 'w'], ovpK(1.45, 2.2)], ovpK(2.6, 3)]];
const NORMAL_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['+', ['*', ['get', 'w'], 0.45], 0.8], 14, ['+', ['*', ['get', 'w'], 2.2], 3]];

const POP_EXPR = [
  'interpolate', ['linear'], ['get', 'popDen'],
  0, '#f7f4e8', 2000, '#fde047', 10000, '#fb923c', 25000, '#e11d48', 40000, '#7e22ce',
];
const DAYNIGHT_EXPR = [
  'interpolate', ['linear'], ['get', 'dayRatio'],
  0.35, '#2563eb', 0.75, '#93c5fd', 1.0, '#f8fafc', 1.6, '#fca5a5', 2.5, '#dc2626',
];
const LANDVALUE_EXPR = [
  'interpolate', ['linear'], ['get', 'lvLog'],
  4.0, '#bbf7d0', 4.8, '#fde047', 5.5, '#fb923c', 6.1, '#ef4444', 6.6, '#a21caf',
];
const ACCESS_EXPR = [
  'interpolate', ['linear'], ['get', 'access'],
  0.0, '#e0f2fe', 0.25, '#38bdf8', 0.6, '#6366f1', 0.95, '#4c1d95',
];
const CONG_CELL_EXPR = [
  'interpolate', ['linear'], ['get', 'cong'],
  0, '#dcfce7', 0.5, '#fef08a', 0.85, '#fdba74', 1.0, '#fca5a5',
];
const HAPPY_EXPR = [
  'case', ['<', ['get', 'happy'], 0], 'rgba(226,223,235,0.55)',
  ['interpolate', ['linear'], ['get', 'happy'],
    0.2, '#dc2626', 0.4, '#f97316', 0.55, '#facc15', 0.7, '#84cc16', 0.9, '#16a34a'],
];
const SERVICE_EXPR = [
  'case', ['<', ['get', 'svc'], 0], 'rgba(226,223,235,0.55)',
  ['interpolate', ['linear'], ['get', 'svc'],
    0, '#7f1d1d', 0.25, '#ef4444', 0.5, '#fbbf24', 0.75, '#a3e635', 1, '#0ea5e9'],
];
const PARKING_EXPR = [
  'case', ['<=', ['coalesce', ['get', 'park'], 0], 0], 'rgba(226,223,235,0.45)',
  ['interpolate', ['linear'], ['get', 'park'], 0.3, '#16a34a', 0.7, '#a3e635', 1.0, '#fbbf24', 1.5, '#ef4444', 2.2, '#7f1d1d'],
];
const LEVEL_EXPR = [
  'case',
  ['<', ['coalesce', ['get', 'blv'], -1], 0], 'rgba(226,223,235,0.55)',
  ['==', ['coalesce', ['get', 'bst'], 0], 3], '#1c1917',
  ['==', ['coalesce', ['get', 'bst'], 0], 2], '#a16207',
  ['match', ['get', 'blv'], 1, '#fde68a', 2, '#86efac', 3, '#22c55e', 4, '#0e7490', '#6d28d9'],
];
const TERRAIN_EXPR = [
  'interpolate', ['linear'], ['get', 'buildable'],
  0.0, '#ef4444', 0.4, '#f59e0b', 0.75, '#84cc16', 1.0, '#16a34a',
];

let currentOverlay = 'normal';
let zoningHighlight = false;

export function initMeshLayers(map, beforeLayerId = undefined) {
  if (!map.getSource('mesh-cells')) {
    map.addSource('mesh-cells', { type: 'geojson', data: EMPTY });
  }
  const darkColor = zoneMatchExpr('dark');
  const before = beforeLayerId && map.getLayer(beforeLayerId) ? beforeLayerId : undefined;

  if (!map.getLayer('mesh-fill')) {
    map.addLayer({
      id: 'mesh-fill',
      type: 'fill',
      source: 'mesh-cells',
      paint: {
        'fill-color': URBAN_GROUND_COLOR(),
        'fill-opacity': URBAN_GROUND_OPACITY,
      },
    }, before);
  }

  if (!map.getLayer('mesh-line')) {
    map.addLayer({
      id: 'mesh-line',
      type: 'line',
      source: 'mesh-cells',
      minzoom: 11,
      paint: {
        'line-color': darkColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.35, 14, 0.8],
        'line-opacity': 0.25,
      },
    }, before);
  }
}

export const REF_ROAD_LAYERS = ['ref-pref-road', 'ref-national-road', 'ref-expressway'];
export const REF_RAIL_LAYERS = ['ref-rail'];
export const REF_STATION_LAYERS = ['ref-rail-stations'];
export const REF_GUIDE_LAYERS = [...REF_ROAD_LAYERS, ...REF_RAIL_LAYERS, ...REF_STATION_LAYERS];

// 現実路線・駅ガイドのオンデマンド表示
// null: 全非表示 / 'road': 国道中心 / 'highway': 高速中心 / 'rail': 鉄道＋現実駅 / 'rail_road': 鉄道＋現実駅＋道路（LRT・モノレール用） / 'stations': 現実駅＋鉄道（駅配置用）
export function setRefGuideMode(map, mode = null) {
  const showLine = (id, on, opacity) => {
    if (!map.getLayer(id)) return;
    map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on && opacity != null) map.setPaintProperty(id, 'line-opacity', opacity);
  };
  const showCircle = (id, on) => {
    if (!map.getLayer(id)) return;
    map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  };
  if (mode === 'road') {
    showLine('ref-national-road', true, 0.58);
    showLine('ref-pref-road', true, 0.36);
    showLine('ref-expressway', false);
    showLine('ref-rail', false);
    showCircle('ref-rail-stations', false);
  } else if (mode === 'highway') {
    showLine('ref-expressway', true, 0.64);
    showLine('ref-national-road', true, 0.30);
    showLine('ref-pref-road', false);
    showLine('ref-rail', false);
    showCircle('ref-rail-stations', false);
  } else if (mode === 'rail') {
    showLine('ref-rail', true, 0.64);
    showCircle('ref-rail-stations', true);
    showLine('ref-national-road', false);
    showLine('ref-pref-road', false);
    showLine('ref-expressway', false);
  } else if (mode === 'rail_road') {
    showLine('ref-rail', true, 0.56);
    showCircle('ref-rail-stations', true);
    showLine('ref-national-road', true, 0.52);
    showLine('ref-pref-road', true, 0.32);
    showLine('ref-expressway', false);
  } else if (mode === 'stations') {
    showLine('ref-rail', true, 0.42);
    showCircle('ref-rail-stations', true);
    showLine('ref-national-road', false);
    showLine('ref-pref-road', false);
    showLine('ref-expressway', false);
  } else {
    for (const id of REF_GUIDE_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
    }
  }
}

export function initWorldLayers(map) {
  // 2.5D 立体建築の側面陰影が Subway Builder の模型のように美しく映える光源設定
  if (typeof map.setLight === 'function') {
    map.setLight({
      anchor: 'viewport',
      color: '#ffffff',
      intensity: 0.48,
      position: [1.5, 205, 36],
    });
  }

  // 現実の都道府県・市区町村界（地理院ベクトルタイル AdmBdry を控えめに描画）
  if (map.getSource('gsivt')) {
    if (!map.getLayer('admin-muni-border')) {
      map.addLayer({
        id: 'admin-muni-border',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'AdmBdry',
        minzoom: 8,
        filter: ['==', ['get', 'vt_code'], 1212],
        paint: {
          'line-color': '#64748b',
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 13, 1.1],
          'line-dasharray': [4, 3],
          'line-opacity': 0.28,
        },
      });
    }
    if (!map.getLayer('admin-pref-border')) {
      map.addLayer({
        id: 'admin-pref-border',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'AdmBdry',
        filter: ['==', ['get', 'vt_code'], 1211],
        paint: {
          'line-color': '#475569',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.9, 12, 1.8],
          'line-dasharray': [6, 3],
          'line-opacity': 0.36,
        },
      });
    }
  }

  initMeshLayers(map);

  for (const id of ['local-streets', 'buildings-3d', 'special-buildings-3d', 'hub-buildings-3d', 'infra-edges', 'infra-nodes', 'infra-crossings', 'station-platforms', 'passages', 'districts', 'district-lines', 'landmods', 'draft', 'brush', 'snap']) {
    if (!map.getSource(id)) {
      const opts = (id === 'buildings-3d' || id === 'local-streets')
        ? { type: 'geojson', data: EMPTY, buffer: 48, tolerance: 0.5 }
        : { type: 'geojson', data: EMPTY };
      map.addSource(id, opts);
    }
  }

  // 自律成長する補助幹線(tier 2)・生活街路(tier 3)の縁取りと路面
  map.addLayer({
    id: 'local-streets-casing',
    type: 'line',
    source: 'local-streets',
    minzoom: 10.4,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'tier'], 2, 'rgba(172, 165, 152, 0.86)', 'rgba(190, 184, 172, 0.74)'],
      'line-width': ['interpolate', ['linear'], ['zoom'],
        10.4, ['match', ['get', 'tier'], 2, 1.8, 0.9],
        13.5, ['match', ['get', 'tier'], 2, 4.6, 2.7],
        16,   ['match', ['get', 'tier'], 2, 8.2, 5.2],
      ],
      'line-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 0.65, 2, 0.95],
    },
  });

  map.addLayer({
    id: 'local-streets',
    type: 'line',
    source: 'local-streets',
    minzoom: 10.4,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'tier'], 2, '#ffffff', '#fcfbf8'],
      'line-width': ['interpolate', ['linear'], ['zoom'],
        10.4, ['match', ['get', 'tier'], 2, 1.1, 0.5],
        13.5, ['match', ['get', 'tier'], 2, 3.1, 1.65],
        16,   ['match', ['get', 'tier'], 2, 6.0, 3.5],
      ],
      'line-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 0.75, 2, 0.98],
    },
  });

  // 2D フラット建築フットプリント（真上地図モード pitch < 8 で表示）
  map.addLayer({
    id: 'buildings-2d-fill',
    type: 'fill',
    source: 'buildings-3d',
    minzoom: 10.2,
    filter: ['==', ['coalesce', ['get', 'base'], 0], 0],
    paint: {
      'fill-color': FOOTPRINT_2D_COLOR(),
      'fill-opacity': 0.94,
    },
  });
  map.addLayer({
    id: 'buildings-2d-line',
    type: 'line',
    source: 'buildings-3d',
    minzoom: 11.6,
    filter: ['==', ['coalesce', ['get', 'base'], 0], 0],
    paint: {
      'line-color': FOOTPRINT_2D_LINE(),
      'line-width': ['interpolate', ['linear'], ['zoom'], 11.6, 0.45, 15, 1.0],
      'line-opacity': 0.88,
    },
  });
  map.addLayer({
    id: 'special-buildings-2d',
    type: 'fill',
    source: 'special-buildings-3d',
    minzoom: 9.2,
    paint: {
      'fill-color': ['get', 'color'],
      'fill-opacity': 0.95,
      'fill-outline-color': 'rgba(30,41,59,0.32)',
    },
  });
  map.addLayer({
    id: 'hub-buildings-2d',
    type: 'fill',
    source: 'hub-buildings-3d',
    minzoom: 8.5,
    paint: {
      'fill-color': ['get', 'color'],
      'fill-opacity': 0.96,
      'fill-outline-color': 'rgba(30,41,59,0.32)',
    },
  });

  // 2.5D プロシージャル立体建築群（Subway Builder 風のミニマル建築模型）
  map.addLayer({
    id: 'buildings-3d',
    type: 'fill-extrusion',
    source: 'buildings-3d',
    minzoom: 10.2,
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.94,
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // プレイヤー建設の 2.5D 特別建物・ランドマーク（公園・ドーム・タワー・大学・病院など）
  map.addLayer({
    id: 'special-buildings-3d',
    type: 'fill-extrusion',
    source: 'special-buildings-3d',
    minzoom: 9.2,
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.97,
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // 道路に面していない特別建物の警告マーカー（CS2 の「道路未接続」アイコン相当）
  map.addSource('bld-unconnected', { type: 'geojson', data: EMPTY });
  map.addLayer({
    id: 'bld-unconnected',
    type: 'circle',
    source: 'bld-unconnected',
    minzoom: 9.5,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 15, 11],
      'circle-color': '#ef4444',
      'circle-opacity': 0.9,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2.5,
    },
  });
  map.addLayer({
    id: 'bld-unconnected-mark',
    type: 'circle',
    source: 'bld-unconnected',
    minzoom: 9.5,
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 15, 3], 'circle-color': '#ffffff' },
  });

  // 港湾・空港の 2.5D 複合建築モデル（埠頭・ガントリークレーン・滑走路・管制塔等）
  map.addLayer({
    id: 'hub-buildings-3d',
    type: 'fill-extrusion',
    source: 'hub-buildings-3d',
    minzoom: 8.5,
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-height': ['get', 'h'],
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.98,
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // 現実の国道・高速道路・鉄道路線ガイド（ゾーニングや街路の上に配置してなぞり時の視認性を確保）
  if (map.getSource('gsivt')) {
    if (!map.getLayer('ref-pref-road')) {
      map.addLayer({
        id: 'ref-pref-road',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'RdCL',
        minzoom: 11,
        filter: ['==', ['get', 'vt_rdctg'], '都道府県道'],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#b88c24',
          'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.1, 14, 2.2],
          'line-opacity': 0.36,
        },
      });
    }
    if (!map.getLayer('ref-national-road')) {
      map.addLayer({
        id: 'ref-national-road',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'RdCL',
        filter: ['in', ['get', 'vt_rdctg'], ['literal', ['国道', '主要道路']]],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#dc4c3e',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.0, 10, 1.8, 14, 3.2],
          'line-opacity': 0.58,
        },
      });
    }
    if (!map.getLayer('ref-expressway')) {
      map.addLayer({
        id: 'ref-expressway',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'RdCL',
        filter: ['any', ['==', ['get', 'vt_rdctg'], '高速自動車国道等'], ['==', ['get', 'vt_motorway'], 1]],
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#16a34a',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.2, 10, 2.2, 14, 3.6],
          'line-opacity': 0.64,
        },
      });
    }
    if (!map.getLayer('ref-rail')) {
      map.addLayer({
        id: 'ref-rail',
        type: 'line',
        source: 'gsivt',
        'source-layer': 'RailCL',
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#4338ca',
          'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.1, 10, 2.0, 14, 3.2],
          'line-dasharray': [3, 2],
          'line-opacity': 0.64,
        },
      });
    }
    if (!map.getLayer('ref-rail-stations')) {
      map.addLayer({
        id: 'ref-rail-stations',
        type: 'circle',
        source: 'gsivt',
        'source-layer': 'Anno',
        minzoom: 9,
        filter: ['==', ['get', 'vt_code'], 422],
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 13, 5.2, 16, 6.5],
          'circle-color': '#ffffff',
          'circle-stroke-color': '#4338ca',
          'circle-stroke-width': 2.0,
          'circle-opacity': 0.92,
        },
      });
    }
  }

  // 地下トンネル路線（破線＋半透明で地上・高架と明確に区別）
  map.addLayer({
    id: 'infra-underground-casing',
    type: 'line',
    source: 'infra-edges',
    filter: ['==', ['get', 'grade'], 'underground'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': 'rgba(255,255,255,0.55)',
      'line-width': NORMAL_CASING_WIDTH,
    },
  });

  map.addLayer({
    id: 'infra-underground',
    type: 'line',
    source: 'infra-edges',
    filter: ['==', ['get', 'grade'], 'underground'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': NORMAL_EDGE_COLOR,
      'line-width': NORMAL_EDGE_WIDTH,
      'line-dasharray': [3, 2],
      'line-opacity': 0.72,
    },
  });

  // 高架橋デッキ（高架路線・モノレール・新幹線の下に立体高架の影とコンクリ桁を描画）
  map.addLayer({
    id: 'infra-elevated-deck',
    type: 'line',
    source: 'infra-edges',
    filter: ['==', ['get', 'grade'], 'elevated'],
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'z'] },
    paint: {
      'line-color': 'rgba(71, 85, 105, 0.55)',
      // 多段の高架（D1）：上の層ほど影（桁）を太く濃く
      'line-opacity': ['min', 1, ['+', 0.7, ['*', 0.15, ['coalesce', ['get', 'lvl'], 1]]]],
      'line-width': ['interpolate', ['linear'], ['zoom'],
        7, ['*', ['+', ['*', ['get', 'w'], 0.45], 2.2], ['+', 0.75, ['*', 0.25, ['coalesce', ['get', 'lvl'], 1]]]],
        14, ['*', ['+', ['*', ['get', 'w'], 2.2], 6.4], ['+', 0.75, ['*', 0.25, ['coalesce', ['get', 'lvl'], 1]]]]],
      'line-translate': [1.5, 2.0],
    },
  });

  // 骨格インフラ（地上・高架）はビル群の間を鮮明に視認できるよう buildings-3d の上に描画
  map.addLayer({
    id: 'infra-casing',
    type: 'line',
    source: 'infra-edges',
    filter: ['!=', ['get', 'grade'], 'underground'],
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'z'] },
    paint: {
      'line-color': NORMAL_CASING_COLOR,
      'line-width': NORMAL_CASING_WIDTH,
    },
  });

  map.addLayer({
    id: 'infra-edges',
    type: 'line',
    source: 'infra-edges',
    filter: ['!=', ['get', 'grade'], 'underground'],
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'z'] },
    paint: {
      'line-color': NORMAL_EDGE_COLOR,
      'line-width': NORMAL_EDGE_WIDTH,
    },
  });

  // 4車線以上の国道・大通り・バイパス・高速道路の中央分離帯（車線数に応じて太さを変えて格を区別）
  map.addLayer({
    id: 'infra-road-divider',
    type: 'line',
    source: 'infra-edges',
    minzoom: 9.5,
    filter: ['all', ['==', ['get', 'hasDivider'], true], ['!=', ['get', 'grade'], 'underground']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': 'rgba(255,255,255,0.74)',
      'line-width': ['interpolate', ['linear'], ['zoom'],
        9.5, ['case', ['>=', ['get', 'tracks'], 6], 1.15, 0.72],
        14,  ['case', ['>=', ['get', 'tracks'], 6], 2.3, 1.45],
      ],
    },
  });

  // 道路の付帯設備（D5）：街路樹（両脇の緑の点列）・防音壁（両脇の灰色の線）・バス専用レーン（赤い帯）
  map.addLayer({
    id: 'infra-road-trees',
    type: 'line',
    source: 'infra-edges',
    minzoom: 11,
    filter: ['==', ['get', 'tr'], 1],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#15803d',
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.6, 15, 3.6],
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 11, ['*', ['get', 'w'], 0.9], 15, ['*', ['get', 'w'], 3.4]],
      'line-dasharray': [0.1, 2.2],
    },
  });
  map.addLayer({
    id: 'infra-road-wall',
    type: 'line',
    source: 'infra-edges',
    minzoom: 10.5,
    filter: ['==', ['get', 'nw'], 1],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': '#64748b',
      'line-width': ['interpolate', ['linear'], ['zoom'], 10.5, 0.8, 15, 2],
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 10.5, ['*', ['get', 'w'], 0.7], 15, ['*', ['get', 'w'], 2.6]],
    },
  });
  map.addLayer({
    id: 'infra-road-buslane',
    type: 'line',
    source: 'infra-edges',
    minzoom: 11,
    filter: ['==', ['get', 'bl'], 1],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': 'rgba(220, 38, 38, 0.75)',
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.8, 15, 2.2],
      'line-gap-width': ['interpolate', ['linear'], ['zoom'], 11, ['*', ['get', 'w'], 0.25], 15, ['*', ['get', 'w'], 1.1]],
    },
  });

  // 高架道路は交差する地上の道路の上に重ねる。一般道の立体交差の本線は側道の上に一回り細く重ね、両脇に側道が見えるようにする
  map.addLayer({
    id: 'infra-overpass-casing',
    type: 'line',
    source: 'infra-edges',
    filter: ['>', ['get', 'ovp'], 0],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': NORMAL_CASING_COLOR, 'line-width': OVP_CASING_WIDTH },
  });
  map.addLayer({
    id: 'infra-overpass',
    type: 'line',
    source: 'infra-edges',
    filter: ['>', ['get', 'ovp'], 0],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': NORMAL_EDGE_COLOR, 'line-width': OVP_EDGE_WIDTH },
  });
  map.addLayer({
    id: 'infra-overpass-divider',
    type: 'line',
    source: 'infra-edges',
    minzoom: 9.5,
    filter: ['all', ['==', ['get', 'ovp'], 2], ['==', ['get', 'hasDivider'], true]],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': 'rgba(255,255,255,0.74)',
      'line-width': ['interpolate', ['linear'], ['zoom'], 9.5, ['case', ['>=', ['get', 'tracks'], 6], 1.15, 0.72], 14, ['case', ['>=', ['get', 'tracks'], 6], 2.3, 1.45]],
    },
  });

  // 一方通行（ランプなど）の向きの矢印
  if (!map.hasImage('ow-arrow')) {
    // 進行方向（+x）を向いた三角の矢印
    const S = 32;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const cx = cv.getContext('2d');
    cx.beginPath(); cx.moveTo(8, 6); cx.lineTo(26, 16); cx.lineTo(8, 26); cx.lineTo(13, 16); cx.closePath();
    cx.lineJoin = 'round';
    cx.lineWidth = 4; cx.strokeStyle = '#ffffff'; cx.stroke();
    cx.fillStyle = '#9a3412'; cx.fill();
    map.addImage('ow-arrow', cx.getImageData(0, 0, S, S), { pixelRatio: 2 });
  }
  map.addLayer({
    id: 'infra-oneway',
    type: 'symbol',
    source: 'infra-edges',
    minzoom: 12,
    filter: ['all', ['==', ['get', 'oneway'], true], ['!=', ['get', 'grade'], 'underground']],
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 60,
      'icon-image': 'ow-arrow',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.9, 16, 1.6],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });

  map.addLayer({
    id: 'infra-rail-ties',
    type: 'line',
    source: 'infra-edges',
    filter: ['all', ['==', ['get', 'mode'], 'rail'], ['!=', ['get', 'grade'], 'underground']],
    paint: {
      'line-color': '#ffffff',
      'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 14, 1.8],
      'line-dasharray': [1, 2],
    },
  });

  // 整地・植林（D7）：森は濃い緑の点描、整地は砂色
  map.addLayer({
    id: 'landmods-fill',
    type: 'fill',
    source: 'landmods',
    paint: {
      'fill-color': ['match', ['get', 't'], 'forest', '#166534', '#d6b56d'],
      'fill-opacity': ['match', ['get', 't'], 'forest', 0.5, 0.45],
      'fill-outline-color': ['match', ['get', 't'], 'forest', '#14532d', '#a16207'],
    },
  });

  // 地区：塗ったセルの淡い塗りと、地区の境界線
  map.addLayer({
    id: 'districts-fill',
    type: 'fill',
    source: 'districts',
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0 },
  });
  map.addLayer({
    id: 'districts-line',
    type: 'line',
    source: 'district-lines',
    minzoom: 9,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 14, 2.2], 'line-opacity': 0.42, 'line-dasharray': [2.5, 2] },
  });

  // 乗換連絡通路：地下通路は紫の破線、デッキは白縁の実線
  for (const [kind, color, dash] of [['underground', '#a855f7', [1.2, 0.8]], ['deck', '#f8fafc', null]]) {
    map.addLayer({
      id: `passages-${kind}`,
      type: 'line',
      source: 'passages',
      minzoom: 11,
      filter: ['==', ['get', 'kind'], kind],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': color,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.5, 15, 5],
        'line-opacity': 0.9,
        ...(dash ? { 'line-dasharray': dash } : {}),
      },
    });
  }

  // 地上鉄道×地上道路の踏切マーカー（黄×黒の警戒バッジ：高架化・地下化で消滅）
  map.addLayer({
    id: 'infra-crossings-bg',
    type: 'circle',
    source: 'infra-crossings',
    minzoom: 9.5,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9.5, 4.2, 14, 7.2],
      'circle-color': '#facc15',
      'circle-stroke-color': '#18181b',
      'circle-stroke-width': 2.0,
    },
  });

  map.addLayer({
    id: 'infra-crossings-dot',
    type: 'circle',
    source: 'infra-crossings',
    minzoom: 11,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 1.6, 14, 2.6],
      'circle-color': '#18181b',
    },
  });

  // 敷設プレビュー：橋梁（青い太線）・トンネル（茶の破線）・新しい踏切（黄黒の点）
  map.addLayer({
    id: 'draft-bridge',
    type: 'line',
    source: 'draft',
    filter: ['==', ['get', 'struct'], 'bridge'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#0284c7', 'line-width': 9, 'line-opacity': 0.5 },
  });
  map.addLayer({
    id: 'draft-tunnel',
    type: 'line',
    source: 'draft',
    filter: ['==', ['get', 'struct'], 'tunnel'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#92400e', 'line-width': 8, 'line-opacity': 0.55, 'line-dasharray': [1.2, 0.8] },
  });
  map.addLayer({
    id: 'draft',
    type: 'line',
    source: 'draft',
    filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!', ['has', 'struct']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['case', ['boolean', ['get', 'traced'], false], '#0ea5e9', ['boolean', ['get', 'arc'], false], '#23202e', '#5b6cff'],
      'line-width': ['case', ['boolean', ['get', 'traced'], false], 5, ['boolean', ['get', 'arc'], false], 4, 3],
      'line-opacity': 0.92,
    },
  });
  map.addLayer({
    id: 'draft-cross',
    type: 'circle',
    source: 'draft',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#facc15', 'circle-stroke-color': '#18181b', 'circle-stroke-width': 2 },
  });

  // 駅ホーム枠（ズームイン時に線路に沿った矩形ホームを描く）
  map.addLayer({
    id: 'station-platforms-fill',
    type: 'fill',
    source: 'station-platforms',
    minzoom: 11.0,
    paint: {
      'fill-color': ['match', ['get', 'kind'], 'shinkansen_station', '#dbeafe', '#dfe6ee'],
      'fill-opacity': 0.94,
    },
  });
  map.addLayer({
    id: 'station-platforms-line',
    type: 'line',
    source: 'station-platforms',
    minzoom: 11.0,
    paint: {
      'line-color': ['match', ['get', 'kind'], 'shinkansen_station', '#2563eb', '#64748b'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.0, 15, 1.8],
    },
  });

  map.addLayer({
    id: 'infra-nodes',
    type: 'circle',
    source: 'infra-nodes',
    filter: ['==', ['get', 'isFacility'], true],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'],
        6, ['match', ['get', 'kind'], 'airport', 5, 'port', 4.5, 'shinkansen_station', 4.5, 3],
        13, ['match', ['get', 'kind'], 'airport', 10, 'port', 8.5, 'shinkansen_station', 8.5, 'station', 6.5, 'ic', 6.5, 5],
      ],
      'circle-color': ['match', ['get', 'kind'],
        'port', '#1d4ed8',
        'airport', '#0284c7',
        'shinkansen_station', '#1d4ed8',
        'ic', '#15803d',
        'station', '#475569',
        '#475569',
      ],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2.2,
    },
  });

  map.addLayer({ id: 'brush', type: 'fill', source: 'brush', paint: { 'fill-color': ['match', ['get', 'part'], 'runway', '#334155', 'free', '#dc2626', '#23202e'], 'fill-opacity': ['match', ['get', 'part'], 'runway', 0.45, 'free', 0.14, 0.08] } });
  map.addLayer({ id: 'brush-line', type: 'line', source: 'brush', paint: { 'line-color': '#23202e', 'line-width': 1, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap', paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff5c39', 'circle-stroke-width': 2 } });

  syncBuildingDimensionMode(map, { visible: true });
}

// 2D 真上地図モード（pitch < 8）はフラット建築フットプリント、2.5D 俯瞰モードは立体モデルを表示
export function syncBuildingDimensionMode(map, { visible = true } = {}) {
  if (!map?.getLayer) return;
  const setVis = (id, on) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  };
  const has2d = !!map.getLayer('buildings-2d-fill');
  if (!has2d) {
    for (const id of ['buildings-3d', 'special-buildings-3d', 'hub-buildings-3d']) setVis(id, !!visible);
    return;
  }
  const is3d = (typeof map.getPitch === 'function' ? map.getPitch() : 0) >= 8;
  for (const id of ['buildings-3d', 'special-buildings-3d', 'hub-buildings-3d']) setVis(id, !!visible && is3d);
  for (const id of ['buildings-2d-fill', 'buildings-2d-line', 'special-buildings-2d', 'hub-buildings-2d']) setVis(id, !!visible && !is3d);
}

// 表示の塗り替えのあとに呼ぶフック（昼夜の見た目 D8 がビルの色を上書きし直す）
let paintHook = null;
export function setPaintHook(fn) { paintHook = fn; }
export const getOverlayMode = () => currentOverlay;
export const isZoningHighlight = () => zoningHighlight;

function applyPaintState(map) {
  applyPaintStateInner(map);
  if (paintHook) paintHook();
}

function applyPaintStateInner(map) {
  if (!map.getLayer('mesh-fill') || !map.getLayer('infra-edges')) return;
  const hasBld = !!map.getLayer('buildings-3d');
  const hasBld2d = !!map.getLayer('buildings-2d-fill');

  // まずエッジを通常スタイルにリセット（congestion/profit/ridership のみ上書き）
  map.setPaintProperty('infra-edges', 'line-color', NORMAL_EDGE_COLOR);
  map.setPaintProperty('infra-edges', 'line-width', NORMAL_EDGE_WIDTH);
  if (map.getLayer('infra-overpass')) map.setPaintProperty('infra-overpass', 'line-color', NORMAL_EDGE_COLOR);
  if (map.getLayer('infra-overpass-casing')) map.setPaintProperty('infra-overpass-casing', 'line-color', NORMAL_CASING_COLOR);
  map.setPaintProperty('infra-casing', 'line-width', NORMAL_CASING_WIDTH);
  map.setPaintProperty('infra-casing', 'line-color', NORMAL_CASING_COLOR);
  if (map.getLayer('infra-underground')) {
    map.setPaintProperty('infra-underground', 'line-color', NORMAL_EDGE_COLOR);
    map.setPaintProperty('infra-underground', 'line-width', NORMAL_EDGE_WIDTH);
  }
  if (map.getLayer('infra-underground-casing')) {
    map.setPaintProperty('infra-underground-casing', 'line-width', NORMAL_CASING_WIDTH);
  }
  map.setLayoutProperty('infra-rail-ties', 'visibility', 'visible');
  if (map.getLayer('infra-road-divider')) map.setLayoutProperty('infra-road-divider', 'visibility', 'visible');

  const setBldOverlay = (expr, op3d, op2d = 0.9) => {
    if (hasBld) {
      map.setPaintProperty('buildings-3d', 'fill-extrusion-color', expr);
      map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', op3d);
    }
    if (hasBld2d) {
      map.setPaintProperty('buildings-2d-fill', 'fill-color', expr);
      map.setPaintProperty('buildings-2d-fill', 'fill-opacity', op2d);
    }
  };

  switch (currentOverlay) {
    case 'pop':
      map.setPaintProperty('mesh-fill', 'fill-color', POP_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      setBldOverlay(POP_EXPR, 0.88);
      break;

    case 'daynight':
      map.setPaintProperty('mesh-fill', 'fill-color', DAYNIGHT_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      setBldOverlay(DAYNIGHT_EXPR, 0.88);
      break;

    case 'landvalue':
      map.setPaintProperty('mesh-fill', 'fill-color', LANDVALUE_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.82);
      setBldOverlay(LANDVALUE_EXPR, 0.88);
      break;

    case 'access':
      map.setPaintProperty('mesh-fill', 'fill-color', ACCESS_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.78);
      setBldOverlay(ACCESS_EXPR, 0.86);
      break;

    case 'congestion': {
      map.setPaintProperty('mesh-fill', 'fill-color', CONG_CELL_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.36);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ['get', 'color']);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.52);
      }
      if (hasBld2d) {
        map.setPaintProperty('buildings-2d-fill', 'fill-color', FOOTPRINT_2D_COLOR());
        map.setPaintProperty('buildings-2d-fill', 'fill-opacity', 0.72);
      }
      const flowWidth = [
        'interpolate', ['linear'], ['zoom'],
        7, ['+', 2, ['min', 7, ['/', ['get', 'flow'], 12000]]],
        14, ['+', 4, ['min', 14, ['/', ['get', 'flow'], 6000]]],
      ];
      const flowCasing = [
        'interpolate', ['linear'], ['zoom'],
        7, ['+', 3.5, ['min', 7, ['/', ['get', 'flow'], 12000]]],
        14, ['+', 6.5, ['min', 14, ['/', ['get', 'flow'], 6000]]],
      ];
      const congColor = [
        'interpolate', ['linear'], ['get', 'congestion'],
        0.0, '#22c55e', 0.6, '#eab308', 0.9, '#f97316', 1.2, '#dc2626',
      ];
      map.setPaintProperty('infra-edges', 'line-color', congColor);
      if (map.getLayer('infra-overpass')) map.setPaintProperty('infra-overpass', 'line-color', congColor);
      if (map.getLayer('infra-overpass-casing')) map.setPaintProperty('infra-overpass-casing', 'line-color', '#ffffff');
      map.setPaintProperty('infra-edges', 'line-width', flowWidth);
      map.setPaintProperty('infra-casing', 'line-width', flowCasing);
      map.setPaintProperty('infra-casing', 'line-color', '#ffffff');
      if (map.getLayer('infra-underground')) {
        map.setPaintProperty('infra-underground', 'line-color', congColor);
        map.setPaintProperty('infra-underground', 'line-width', flowWidth);
      }
      if (map.getLayer('infra-underground-casing')) {
        map.setPaintProperty('infra-underground-casing', 'line-width', flowCasing);
      }
      map.setLayoutProperty('infra-rail-ties', 'visibility', 'none');
      if (map.getLayer('infra-road-divider')) map.setLayoutProperty('infra-road-divider', 'visibility', 'none');
      break;
    }

    case 'profit':
    case 'ridership': {
      // 街は薄く、路線網だけを塗り分ける
      map.setPaintProperty('mesh-fill', 'fill-color', '#f1f5f9');
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.55);
      setBldOverlay('#e2e8f0', 0.35, 0.45);
      const isProfit = currentOverlay === 'profit';
      const target = isProfit ? ['==', ['get', 'rv'], 1] : ['==', ['get', 'mode'], 'rail'];
      const color = isProfit
        ? ['case', target, ['interpolate', ['linear'], ['get', 'pk'],
          -3, '#7f1d1d', -1, '#dc2626', -0.15, '#fca5a5', 0, '#e5e7eb', 0.3, '#86efac', 2, '#16a34a', 6, '#14532d'], '#cbd5e1']
        : ['case', target, ['interpolate', ['linear'], ['get', 'congestion'],
          0, '#93c5fd', 0.35, '#22c55e', 0.7, '#eab308', 1.0, '#f97316', 1.4, '#dc2626', 2.0, '#7e22ce'], '#cbd5e1'];
      // 乗車率：太さ＝断面輸送量（人/日）。収益：有料区間を太く
      const k = isProfit ? ['case', target, 1, 0] : ['case', target, ['^', ['min', 1, ['/', ['get', 'pax'], 150000]], 0.7], 0];
      const width = ['interpolate', ['linear'], ['zoom'],
        7, ['+', 1.2, ['*', k, isProfit ? 2.6 : 7]],
        14, ['+', 2.5, ['*', k, isProfit ? 6 : 16]]];
      const casing = ['interpolate', ['linear'], ['zoom'],
        7, ['+', 2.4, ['*', k, isProfit ? 2.6 : 7]],
        14, ['+', 4.5, ['*', k, isProfit ? 6 : 16]]];
      map.setPaintProperty('infra-edges', 'line-color', color);
      if (map.getLayer('infra-overpass')) map.setPaintProperty('infra-overpass', 'line-color', color);
      if (map.getLayer('infra-overpass-casing')) map.setPaintProperty('infra-overpass-casing', 'line-color', '#ffffff');
      map.setPaintProperty('infra-edges', 'line-width', width);
      map.setPaintProperty('infra-casing', 'line-width', casing);
      map.setPaintProperty('infra-casing', 'line-color', '#ffffff');
      if (map.getLayer('infra-underground')) {
        map.setPaintProperty('infra-underground', 'line-color', color);
        map.setPaintProperty('infra-underground', 'line-width', width);
      }
      if (map.getLayer('infra-underground-casing')) map.setPaintProperty('infra-underground-casing', 'line-width', casing);
      map.setLayoutProperty('infra-rail-ties', 'visibility', 'none');
      if (map.getLayer('infra-road-divider')) map.setLayoutProperty('infra-road-divider', 'visibility', 'none');
      break;
    }

    case 'happy':
      map.setPaintProperty('mesh-fill', 'fill-color', HAPPY_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      setBldOverlay(HAPPY_EXPR, 0.88);
      break;

    case 'service':
      map.setPaintProperty('mesh-fill', 'fill-color', SERVICE_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.78);
      setBldOverlay(SERVICE_EXPR, 0.88);
      break;

    case 'parking':
      map.setPaintProperty('mesh-fill', 'fill-color', PARKING_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      setBldOverlay(PARKING_EXPR, 0.88);
      break;

    case 'level':
      map.setPaintProperty('mesh-fill', 'fill-color', LEVEL_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      setBldOverlay(LEVEL_EXPR, 0.9);
      break;

    case 'terrain':
      map.setPaintProperty('mesh-fill', 'fill-color', TERRAIN_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.75);
      setBldOverlay(TERRAIN_EXPR, 0.75);
      break;

    case 'normal':
    default:
      if (zoningHighlight) {
        map.setPaintProperty('mesh-fill', 'fill-color', ZONING_FILL_COLOR());
        map.setPaintProperty('mesh-fill', 'fill-opacity', ZONING_FILL_OPACITY);
        map.setPaintProperty('mesh-line', 'line-opacity', 0.6);
        if (hasBld) {
          map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ['get', 'color']);
          map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.65);
        }
        if (hasBld2d) {
          map.setPaintProperty('buildings-2d-fill', 'fill-color', FOOTPRINT_2D_COLOR());
          map.setPaintProperty('buildings-2d-fill', 'fill-opacity', 0.65);
        }
      } else {
        map.setPaintProperty('mesh-fill', 'fill-color', URBAN_GROUND_COLOR());
        map.setPaintProperty('mesh-fill', 'fill-opacity', URBAN_GROUND_OPACITY);
        map.setPaintProperty('mesh-line', 'line-opacity', 0.2);
        if (hasBld) {
          map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ['get', 'color']);
          map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.95);
        }
        if (hasBld2d) {
          map.setPaintProperty('buildings-2d-fill', 'fill-color', FOOTPRINT_2D_COLOR());
          map.setPaintProperty('buildings-2d-fill', 'fill-opacity', 0.94);
        }
      }
      break;
  }
}

// 月次の交通量・損益で線の塗りが変わるオーバーレイ
const FLOW_OVERLAYS = new Set(['congestion', 'profit', 'ridership']);

export function setOverlayMode(map, modeId) {
  currentOverlay = modeId;
  applyPaintState(map);
  if (FLOW_OVERLAYS.has(modeId) && layerState.graphFlowDirty && layerState.graphRef) {
    updateGraphLayers(map, layerState.graphRef, { force: true });
  }
}

// ゾーニングツール選択中だけ用途カラーを強調し、通常時は白い2.5D都市景観を引き立てる
export function setZoningHighlight(map, active) {
  const next = !!active;
  if (zoningHighlight === next) return;
  zoningHighlight = next;
  if (currentOverlay === 'normal') applyPaintState(map);
}

function clampBBoxToCamera(map, padRatio = 0.2, zoom = map.getZoom()) {
  const b = map.getBounds();
  const w0 = b.getWest(), e0 = b.getEast(), s0 = b.getSouth(), n0 = b.getNorth();
  const dw = (e0 - w0) * padRatio;
  const dh = (n0 - s0) * padRatio;
  let west = w0 - dw;
  let east = e0 + dw;
  let south = s0 - dh;
  let north = n0 + dh;

  // 2.5D チルト視点では水平線方向の bounds が実視認域の数倍に膨張するため、カメラ中心基準の半径でクランプ
  const pitch = typeof map.getPitch === 'function' ? map.getPitch() : 0;
  if (pitch > 5 && typeof map.getCenter === 'function') {
    const c = map.getCenter();
    const cosLat = Math.max(0.2, Math.cos((c.lat * Math.PI) / 180));
    const kmPerPx = (40075 * cosLat) / (512 * Math.pow(2, zoom));
    const canvas = typeof map.getCanvas === 'function' ? map.getCanvas() : null;
    const cw = canvas?.clientWidth || 1280;
    const ch = canvas?.clientHeight || 800;
    const maxRadKm = Math.max(1.8, Math.hypot(cw, ch) * kmPerPx * 0.72);
    const maxDLon = maxRadKm / (111.32 * cosLat);
    const maxDLat = maxRadKm / 110.574;
    west = Math.max(west, c.lng - maxDLon);
    east = Math.min(east, c.lng + maxDLon);
    south = Math.max(south, c.lat - maxDLat);
    north = Math.min(north, c.lat + maxDLat);
  }
  return { west, east, south, north };
}

function bboxContains(outer, inner) {
  if (!outer || !inner) return false;
  return outer.west <= inner.west && outer.east >= inner.east && outer.south <= inner.south && outer.north >= inner.north;
}

export function meshLodForZoom(z) {
  if (z < 6.6) return { macro: true, stride: 32, id: 'm32' }; // 8km マクロ（日本列島俯瞰）
  if (z < 8.1) return { macro: true, stride: 16, id: 'm16' }; // 4km マクロ（地方圏俯瞰）
  if (z < 9.6) return { macro: true, stride: 4,  id: 'm4'  }; // 1km TAZ マクロ（都市圏）
  return { macro: false, stride: 1, id: 'fine' };             // 250m 詳細セル（視界内のみ）
}

const layerState = {
  meshBBox: null,
  meshLodId: null,
  streetsEmpty: true,
  streetsBBox: null,
  streetsTier: -1,
  streetsSegCount: -1,
  bldEmpty: true,
  bldBBox: null,
  bldDetail: null,
  specialSig: '',
  unconnSig: '',
  graphRef: null,
  graphTopoVer: -1,
  graphBBox: null,
  graphTrunkOnly: false,
  hubGeo: null,
  graphFlowDirty: false,
};

// ゾーニングドラッグ中やカメラ移動終了時に 250m/マクロメッシュを視界内だけ超軽量更新する
export function updateMeshCellsOnly(map, grid, { zoom = map.getZoom(), bounds = null, force = true } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  const lod = meshLodForZoom(zoom);
  const useViewport = !lod.macro || lod.stride <= 4;
  if (!force && !bounds && layerState.meshLodId === lod.id) {
    if (!useViewport) return;
    if (layerState.meshBBox) {
      const viewNow = clampBBoxToCamera(map, 0.04, zoom);
      if (bboxContains(layerState.meshBBox, viewNow)) return;
    }
  }
  const bbox = useViewport ? (bounds || clampBBoxToCamera(map, 0.45, zoom)) : null;
  src.setData(grid.toGeoJSON({ macro: lod.macro, stride: lod.stride, bbox }));
  layerState.meshLodId = lod.id;
  layerState.meshBBox = bbox;
}

// ズームレベルに応じて 250m セルまたは多段マクロ集約（1km/4km/8km）、自律街路・2.5D立体建物を更新する
export function updateMeshLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null, buildings = null, graph = null, skipBuildings = false, forceStreets = true } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  updateMeshCellsOnly(map, grid, { zoom, bounds, force: true });
  updateLocalStreetsLayer(map, grid, { zoom, bounds, streets, force: forceStreets });
  if (!skipBuildings) {
    updateBuildingsLayer(map, grid, { zoom, bounds, streets, buildings, graph, force: true });
  }
}

export function updateLocalStreetsLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null, force = true } = {}) {
  const src = map.getSource('local-streets');
  if (!src || !grid) return;
  if (zoom < 10.4) {
    if (!layerState.streetsEmpty) {
      src.setData(EMPTY);
      layerState.streetsEmpty = true;
      layerState.streetsBBox = null;
      layerState.streetsTier = -1;
      layerState.streetsSegCount = -1;
    }
    return;
  }
  const minTier = zoom >= 11.3 ? 3 : 2;
  const segCount = streets ? streets.segmentCount : -1;
  if (!force && !bounds && !layerState.streetsEmpty && layerState.streetsTier === minTier &&
      (!streets || (layerState.streetsSegCount === segCount && !streets.hasFreshSegments))) {
    const viewNow = clampBBoxToCamera(map, 0.02, zoom);
    if (bboxContains(layerState.streetsBBox, viewNow)) return;
  }
  const bbox = bounds || clampBBoxToCamera(map, 0.24, zoom);
  if (streets) {
    src.setData(streets.toGeoJSON(bbox, { minTier, maxFeatures: 4500 }));
    layerState.streetsEmpty = false;
    layerState.streetsBBox = bbox;
    layerState.streetsTier = minTier;
    layerState.streetsSegCount = segCount;
  } else if (zoom >= 11.2) {
    src.setData(grid.toLocalStreetsGeoJSON(bbox));
    layerState.streetsEmpty = false;
    layerState.streetsBBox = bbox;
    layerState.streetsTier = minTier;
    layerState.streetsSegCount = -1;
  } else if (!layerState.streetsEmpty) {
    src.setData(EMPTY);
    layerState.streetsEmpty = true;
    layerState.streetsBBox = null;
    layerState.streetsTier = -1;
    layerState.streetsSegCount = -1;
  }
}

export function updateBuildingsLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null, buildings = null, graph = null, force = true } = {}) {
  const src = map.getSource('buildings-3d');
  if (!src || !grid) return;
  if (zoom < 10.2) {
    if (!layerState.bldEmpty) {
      src.setData(EMPTY);
      layerState.bldEmpty = true;
      layerState.bldBBox = null;
      layerState.bldDetail = null;
    }
    return;
  }
  const detail = zoom >= 12.2 ? 'high' : 'mid';
  if (!force && !bounds && !layerState.bldEmpty && layerState.bldDetail === detail) {
    const viewNow = clampBBoxToCamera(map, 0.02, zoom);
    if (bboxContains(layerState.bldBBox, viewNow)) return;
  }
  const bbox = bounds || clampBBoxToCamera(map, 0.26, zoom);
  const c = typeof map.getCenter === 'function' ? map.getCenter() : null;
  const centerXY = c ? toXY([c.lng, c.lat]) : null;
  const maxFeats = detail === 'high' ? 3200 : 2200;

  if (detail === 'high' && streets && streets.segmentCount > 0) {
    const { fc, coveredCells } = streets.toRoadsideBuildingsGeoJSON(grid, bbox, {
      buildings,
      graph,
      maxFeatures: maxFeats,
      centerXY,
    });
    const remain = maxFeats - fc.features.length;
    if (remain > 0) {
      const fallback = grid.toBuildingsGeoJSON(bbox, {
        detail: 'high',
        excludeKeys: coveredCells,
        buildings,
        graph,
        maxFeatures: remain,
      });
      if (fallback.features.length) {
        fc.features.push(...fallback.features);
      }
    }
    src.setData(fc);
  } else {
    src.setData(grid.toBuildingsGeoJSON(bbox, { detail, buildings, graph, maxFeatures: maxFeats }));
  }
  layerState.bldEmpty = false;
  layerState.bldBBox = bbox;
  layerState.bldDetail = detail;
}

// 道路未接続の特別建物に赤いマーカー
export function updateBuildingAccessMarkers(map, buildings) {
  const src = map.getSource('bld-unconnected');
  if (!src || !buildings) return;
  const bad = buildings.all().filter((b) => b.connected === false);
  const sig = bad.map((b) => b.id).join(',');
  if (layerState.unconnSig === sig) return;
  layerState.unconnSig = sig;
  src.setData({ type: 'FeatureCollection', features: bad.map((b) => ({ type: 'Feature', properties: { id: b.id }, geometry: { type: 'Point', coordinates: b.ll } })) });
}

export function updateSpecialBuildingsLayer(map, buildings) {
  const src = map.getSource('special-buildings-3d');
  if (!src || !buildings) return;
  if (buildings.size === 0) {
    if (layerState.specialSig !== '') {
      src.setData(EMPTY);
      layerState.specialSig = '';
    }
    return;
  }
  // 特別建物はキャッシュ済み全量 GeoJSON を変更時のみ送信（minzoom=9.2 は MapLibre GPU 側で自動制御）
  const fc = buildings.toGeoJSON();
  const sig = `${buildings.size}:${fc.features.length}`;
  if (layerState.specialSig === sig && fc === buildings._lastUploaded) return;
  src.setData(fc);
  buildings._lastUploaded = fc;
  layerState.specialSig = sig;
}

// 交差点・JCT・IC の形式アイコン（地図の縮尺に関係なく一定の大きさ。形は模式図）
export function drawJunctionIcon(id) {
  const m = /^jf-(\w+)-(\w+)$/.exec(id);
  if (!m) return null;
  const [, type, form] = m;
  const pic = junctionPictogram(form, type);
  const S = 64, pad = 9;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const cx = cv.getContext('2d');
  // 背景（白い角丸）
  const r = 12;
  cx.beginPath();
  cx.moveTo(r, 1); cx.arcTo(S - 1, 1, S - 1, S - 1, r); cx.arcTo(S - 1, S - 1, 1, S - 1, r); cx.arcTo(1, S - 1, 1, 1, r); cx.arcTo(1, 1, S - 1, 1, r); cx.closePath();
  cx.fillStyle = 'rgba(255,255,255,0.96)'; cx.fill();
  cx.lineWidth = 2; cx.strokeStyle = type === 'intersection' ? '#94a3b8' : '#fb923c'; cx.stroke();
  cx.save();
  cx.beginPath(); cx.rect(3, 3, S - 6, S - 6); cx.clip();
  let ext = 0.2;
  for (const sh of pic.shapes) for (const [x, y] of sh.pts) ext = Math.max(ext, Math.abs(x), Math.abs(y));
  const k = (S / 2 - pad) / ext;
  const X = (p) => [S / 2 + p[0] * k, S / 2 - p[1] * k];
  const stroke = (pts, color, w, dash = null) => {
    cx.beginPath();
    pts.forEach((p, i) => { const [x, y] = X(p); if (i) cx.lineTo(x, y); else cx.moveTo(x, y); });
    cx.setLineDash(dash || []); cx.strokeStyle = color; cx.lineWidth = w; cx.lineCap = 'round'; cx.lineJoin = 'round'; cx.stroke();
  };
  // 道路（主道路＝太線、分岐＝細線）。道路は枠いっぱいまで伸ばす
  const roadCol = type === 'intersection' ? '#475569' : '#f26a4b';
  const busyRoads = pic.shapes.length >= 8;
  const far = (ext / 0.2) * 10;
  for (const rd of pic.roads) {
    const pts = rd.pts.map(([x, y]) => [x * far, y * far]);
    if (!rd.main && type === 'ic') stroke(pts, '#475569', 3.5);
    else stroke(pts, roadCol, busyRoads ? 3 : (rd.main ? 5 : 4));
  }
  // ランプの多い形式（タービン・ダイレクト）は細い線で描いて潰れないようにする
  const busy = pic.shapes.length >= 8;
  const dw = busy ? [3.4, 1.6] : [6, 3.4];
  for (const sh of pic.shapes) if (sh.s === 'ramp') stroke(sh.pts, '#78716c', busy ? 1.8 : 2.6);
  for (const sh of pic.shapes) {
    if (sh.s === 'deck') { stroke(sh.pts, '#334155', dw[0]); stroke(sh.pts, '#f8fafc', dw[1]); }
    else if (sh.s === 'ring') stroke(sh.pts, '#475569', 3.2);
    else if (sh.s !== 'ramp') stroke(sh.pts, '#64748b', 2.6);
  }
  cx.restore();
  return cx.getImageData(0, 0, S, S);
}

function ensureJunctionLayers(map) {
  if (map.getSource('junctions')) return;
  map.addSource('junctions', { type: 'geojson', data: EMPTY });
  if (!map.__jfMissing) {
    map.__jfMissing = true;
    map.on('styleimagemissing', (ev) => {
      if (!ev.id?.startsWith('jf-') || map.hasImage(ev.id)) return;
      const img = drawJunctionIcon(ev.id);
      if (img) map.addImage(ev.id, img, { pixelRatio: 2 });
    });
  }
  const before = map.getLayer('infra-nodes') ? 'infra-nodes' : undefined;
  map.addLayer({
    id: 'infra-junctions',
    type: 'circle',
    source: 'junctions',
    minzoom: 10,
    filter: ['!=', ['get', 'jt'], 'ic'],
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'],
        10, ['match', ['get', 'ctl'], 'signal', 1.5, 'merge', 1.2, 3],
        14, ['match', ['get', 'ctl'], 'signal', 4, 'merge', 3.5, 7]],
      'circle-color': ['case', ['==', ['get', 'jt'], 'jct'], '#ea580c', ['==', ['get', 'jt'], 'merge'], '#fdba74', ['match', ['get', 'ctl'], 'roundabout', '#22c55e', 'signal', '#475569', 'flyover', '#0ea5e9', 'diamond', '#0284c7', '#f97316']],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 0.8, 14, 2],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 12, 1],
    },
  }, before);
  // 立体交差の高架は、下の側道の交差点マーカーより上に描く
  for (const id of ['infra-overpass-casing', 'infra-overpass', 'infra-overpass-divider', 'infra-oneway']) if (map.getLayer(id)) map.moveLayer(id, before);
  map.addLayer({
    id: 'junction-badges',
    type: 'symbol',
    source: 'junctions',
    minzoom: 11.5,
    filter: ['==', ['get', 'badge'], true],
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.8, 15, 1.15],
      'icon-anchor': 'bottom-left',
      'icon-offset': [6, -6],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
}

export function updateGraphLayers(map, graph, { force = false } = {}) {
  if (!graph) return;
  ensureJunctionLayers(map);
  const zoom = typeof map.getZoom === 'function' ? map.getZoom() : 10;
  const isHuge = graph.edges.size > 600;
  const trunkOnly = isHuge && zoom < 7.8;
  const versionChanged = layerState.graphRef !== graph || layerState.graphTopoVer !== graph._version;
  const hubGeo = versionChanged || !layerState.hubGeo ? buildHubBuildingsGeoJSON(graph) : layerState.hubGeo;
  let viewportMoved = false;
  if (isHuge && !trunkOnly && layerState.graphBBox) {
    const viewNow = clampBBoxToCamera(map, 0.04, zoom);
    if (!bboxContains(layerState.graphBBox, viewNow)) viewportMoved = true;
  }
  const topoChanged = force
    || viewportMoved
    || versionChanged
    || layerState.graphTrunkOnly !== trunkOnly
    || layerState.hubGeo !== hubGeo;

  layerState.graphRef = graph;
  const graphBBox = isHuge && !trunkOnly ? clampBBoxToCamera(map, 0.45, zoom) : null;

  if (!topoChanged) {
    // トポロジー不変の月次更新：混雑率/収益/乗車率オーバーレイ時のみ infra-edges を再送信し、通常時は全ソースをスキップ
    if (FLOW_OVERLAYS.has(currentOverlay)) {
      const { edges } = graph.toGeoJSON({ bbox: graphBBox, trunkOnly });
      map.getSource('infra-edges')?.setData(edges);
      layerState.graphFlowDirty = false;
    } else {
      layerState.graphFlowDirty = true;
    }
    return;
  }

  const { edges, nodes, crossings, platforms } = graph.toGeoJSON({ bbox: graphBBox, trunkOnly });
  if (!isHuge || zoom >= 9.5) {
    const jf = junctionFeatures(graph);
    map.getSource('junctions')?.setData(jf.points);
  }
  map.getSource('infra-edges')?.setData(edges);
  map.getSource('infra-nodes')?.setData(nodes);
  map.getSource('infra-crossings')?.setData(crossings);
  map.getSource('station-platforms')?.setData(platforms);
  if (versionChanged || force) {
    map.getSource('passages')?.setData({ type: 'FeatureCollection', features: (graph.passages || []).map((p) => {
      const a = graph.getNode(p.a), b = graph.getNode(p.b);
      return a && b ? { type: 'Feature', properties: { id: p.id, kind: p.kind }, geometry: { type: 'LineString', coordinates: [a.ll, b.ll] } } : null;
    }).filter(Boolean) });
    map.getSource('hub-buildings-3d')?.setData(hubGeo);
  }
  layerState.graphTopoVer = graph._version;
  layerState.graphBBox = graphBBox;
  layerState.graphTrunkOnly = trunkOnly;
  layerState.hubGeo = hubGeo;
  layerState.graphFlowDirty = false;
}

// 地区の塗り（セルごとの正方形）と境界線（隣のセルと地区が違う辺だけ）
let districtVer = -1;
export function updateDistrictLayer(map, districts, { force = false } = {}) {
  if (!districts || !map.getSource('districts')) return;
  if (!force && districtVer === districts.version) return;
  districtVer = districts.version;
  const fills = [];
  const lines = [];
  const color = new Map(districts.all().map((d) => [d.id, d.color]));
  for (const [k, id] of districts.cells) {
    const [gx, gy] = k.split(',').map(Number);
    const c = color.get(id) || '#64748b';
    const ring = gridBoundsPoly(gx, gy);
    fills.push({ type: 'Feature', properties: { color: c, id }, geometry: { type: 'Polygon', coordinates: [ring] } });
    // ring: sw, se, ne, nw → 辺 下・右・上・左
    const nb = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let i = 0; i < 4; i++) {
      if (districts.cells.get(`${gx + nb[i][0]},${gy + nb[i][1]}`) === id) continue;
      lines.push({ type: 'Feature', properties: { color: c }, geometry: { type: 'LineString', coordinates: [ring[i], ring[i + 1]] } });
    }
  }
  map.getSource('districts').setData({ type: 'FeatureCollection', features: fills });
  map.getSource('district-lines').setData({ type: 'FeatureCollection', features: lines });
}

// 整地・植林（D7）のセル
let landModSig = '';
export function updateLandModLayer(map, world, { force = false } = {}) {
  const src = map.getSource('landmods');
  if (!src || !world) return;
  const sig = `${world._landVer || 0}:${world.terraform?.size || 0}:${world.forest?.size || 0}`;
  if (!force && sig === landModSig) return;
  landModSig = sig;
  const feats = [];
  for (const k of world.terraform?.keys() || []) {
    const [gx, gy] = k.split(',').map(Number);
    feats.push({ type: 'Feature', properties: { t: 'flat' }, geometry: { type: 'Polygon', coordinates: [gridBoundsPoly(gx, gy)] } });
  }
  for (const k of world.forest || []) {
    const [gx, gy] = k.split(',').map(Number);
    feats.push({ type: 'Feature', properties: { t: 'forest' }, geometry: { type: 'Polygon', coordinates: [gridBoundsPoly(gx, gy)] } });
  }
  src.setData({ type: 'FeatureCollection', features: feats });
}

// 地区・市域の塗りを濃く見せる（市域ペイント中・市域オーバーレイ中だけ面塗りし、通常時は完全透明＋控えめな境界線のみ）
export function setDistrictEmphasis(map, on) {
  if (map.getLayer('districts-fill')) map.setPaintProperty('districts-fill', 'fill-opacity', on ? 0.28 : 0);
  if (map.getLayer('districts-line')) map.setPaintProperty('districts-line', 'line-opacity', on ? 0.85 : 0.42);
}
