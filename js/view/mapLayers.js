// MapLibre レイヤー定義・描画更新・GIS オーバーレイ切替（7ビュー）
import { MESH_ZONES } from '../config/constants.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

export const OVERLAY_MODES = [
  {
    id: 'normal',
    label: '通常',
    legendTitle: '都市計画（用途×開発度）',
    gradient: 'linear-gradient(90deg, #86d9a8, #3b73ff, #9b72ff, #f5dc62)',
    minLabel: '住宅・商業',
    maxLabel: '業務・工業',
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

const NORMAL_FILL_COLOR = () => ['interpolate', ['linear'], ['get', 'dev'], 0, zoneMatchExpr('color'), 1, zoneMatchExpr('dark')];
const NORMAL_FILL_OPACITY = ['interpolate', ['linear'], ['get', 'dev'], 0, 0.32, 0.25, 0.68, 1, 0.9];
const NORMAL_EDGE_COLOR = ['get', 'color'];
const NORMAL_EDGE_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['*', ['get', 'w'], 0.45], 14, ['*', ['get', 'w'], 2.2]];
const NORMAL_CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['+', ['*', ['get', 'w'], 0.45], 0.8], 14, ['+', ['*', ['get', 'w'], 2.2], 3]];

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
        'fill-color': NORMAL_FILL_COLOR(),
        'fill-opacity': NORMAL_FILL_OPACITY,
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
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.4, 14, 1.0],
        'line-opacity': 0.5,
      },
    }, before);
  }
}

export function initWorldLayers(map) {
  initMeshLayers(map);

  for (const id of ['local-streets', 'infra-edges', 'infra-nodes', 'draft', 'brush', 'snap']) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  }

  // 自動成長した生活道路網（骨格インフラの下に繊細な白線で描画）
  map.addLayer({
    id: 'local-streets',
    type: 'line',
    source: 'local-streets',
    minzoom: 11.2,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': 'rgba(255, 255, 255, 0.78)',
      'line-width': ['interpolate', ['linear'], ['zoom'], 11.2, 0.5, 13.5, 1.3, 16, 2.6],
      'line-opacity': ['interpolate', ['linear'], ['get', 'd'], 0.12, 0.35, 0.8, 0.9],
    },
  });

  map.addLayer({
    id: 'infra-casing',
    type: 'line',
    source: 'infra-edges',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ffffff',
      'line-width': NORMAL_CASING_WIDTH,
    },
  });

  map.addLayer({
    id: 'infra-edges',
    type: 'line',
    source: 'infra-edges',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': NORMAL_EDGE_COLOR,
      'line-width': NORMAL_EDGE_WIDTH,
    },
  });

  map.addLayer({
    id: 'infra-rail-ties',
    type: 'line',
    source: 'infra-edges',
    filter: ['==', ['get', 'mode'], 'rail'],
    paint: {
      'line-color': '#ffffff',
      'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 14, 1.8],
      'line-dasharray': [1, 2],
    },
  });

  map.addLayer({
    id: 'draft',
    type: 'line',
    source: 'draft',
    layout: { 'line-cap': 'round' },
    paint: {
      'line-color': ['case', ['get', 'arc'], '#23202e', '#5b6cff'],
      'line-width': ['case', ['get', 'arc'], 4, 3],
      'line-opacity': 0.9,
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
        13, ['match', ['get', 'kind'], 'airport', 10, 'port', 8.5, 'shinkansen_station', 8.5, 'station', 7, 'ic', 6.5, 5],
      ],
      'circle-color': ['match', ['get', 'kind'],
        'port', '#1f3bd6',
        'airport', '#0ea5e9',
        'shinkansen_station', '#d43b8f',
        'ic', '#ff7a59',
        'station', '#ffffff',
        '#ffffff',
      ],
      'circle-stroke-color': ['match', ['get', 'kind'],
        'station', '#2a2540',
        '#ffffff',
      ],
      'circle-stroke-width': 2,
    },
  });

  map.addLayer({ id: 'brush', type: 'fill', source: 'brush', paint: { 'fill-color': '#23202e', 'fill-opacity': 0.08 } });
  map.addLayer({ id: 'brush-line', type: 'line', source: 'brush', paint: { 'line-color': '#23202e', 'line-width': 1, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap', paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff5c39', 'circle-stroke-width': 2 } });
}

// GIS オーバーレイの配色・ライン幅を動的に切り替える
export function setOverlayMode(map, modeId) {
  if (!map.getLayer('mesh-fill') || !map.getLayer('infra-edges')) return;

  // まずエッジを通常スタイルにリセット（congestion のみ上書き）
  map.setPaintProperty('infra-edges', 'line-color', NORMAL_EDGE_COLOR);
  map.setPaintProperty('infra-edges', 'line-width', NORMAL_EDGE_WIDTH);
  map.setPaintProperty('infra-casing', 'line-width', NORMAL_CASING_WIDTH);
  map.setLayoutProperty('infra-rail-ties', 'visibility', 'visible');

  switch (modeId) {
    case 'pop':
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'popDen'],
        0, '#f7f4e8',
        2000, '#fde047',
        10000, '#fb923c',
        25000, '#e11d48',
        40000, '#7e22ce',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.82);
      break;

    case 'daynight':
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'dayRatio'],
        0.35, '#2563eb',
        0.75, '#93c5fd',
        1.0, '#f8fafc',
        1.6, '#fca5a5',
        2.5, '#dc2626',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.82);
      break;

    case 'landvalue':
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'lvLog'],
        4.0, '#bbf7d0',
        4.8, '#fde047',
        5.5, '#fb923c',
        6.1, '#ef4444',
        6.6, '#a21caf',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.84);
      break;

    case 'access':
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'access'],
        0.0, '#e0f2fe',
        0.25, '#38bdf8',
        0.6, '#6366f1',
        0.95, '#4c1d95',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      break;

    case 'congestion': {
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'cong'],
        0, '#dcfce7',
        0.5, '#fef08a',
        0.85, '#fdba74',
        1.0, '#fca5a5',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.42);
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
      map.setPaintProperty('infra-edges', 'line-color', [
        'interpolate', ['linear'], ['get', 'congestion'],
        0.0, '#22c55e',
        0.6, '#eab308',
        0.9, '#f97316',
        1.2, '#dc2626',
      ]);
      map.setPaintProperty('infra-edges', 'line-width', flowWidth);
      map.setPaintProperty('infra-casing', 'line-width', flowCasing);
      map.setLayoutProperty('infra-rail-ties', 'visibility', 'none');
      break;
    }

    case 'terrain':
      map.setPaintProperty('mesh-fill', 'fill-color', [
        'interpolate', ['linear'], ['get', 'buildable'],
        0.0, '#ef4444',
        0.4, '#f59e0b',
        0.75, '#84cc16',
        1.0, '#16a34a',
      ]);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.78);
      break;

    case 'normal':
    default:
      map.setPaintProperty('mesh-fill', 'fill-color', NORMAL_FILL_COLOR());
      map.setPaintProperty('mesh-fill', 'fill-opacity', NORMAL_FILL_OPACITY);
      break;
  }
}

// ズームレベルに応じて 250m セルまたは 1km マクロ集約を切り替え描画する
export function updateMeshLayer(map, grid, { zoom = map.getZoom(), bounds = null } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  const macro = zoom < 9.5;
  src.setData(grid.toGeoJSON({ macro }));
  updateLocalStreetsLayer(map, grid, { zoom, bounds });
}

// ズームイン時に現在ビューポート内の自動成長生活道路を更新する
export function updateLocalStreetsLayer(map, grid, { zoom = map.getZoom(), bounds = null } = {}) {
  const src = map.getSource('local-streets');
  if (!src || !grid) return;
  if (zoom < 11.2) {
    src.setData(EMPTY);
    return;
  }
  const bbox = bounds || (() => {
    const b = map.getBounds();
    return { west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() };
  })();
  src.setData(grid.toLocalStreetsGeoJSON(bbox));
}

export function updateGraphLayers(map, graph) {
  if (!graph) return;
  const { edges, nodes } = graph.toGeoJSON();
  map.getSource('infra-edges')?.setData(edges);
  map.getSource('infra-nodes')?.setData(nodes);
}
