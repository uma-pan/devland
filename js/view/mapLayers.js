// MapLibre レイヤー定義・2.5D 立体建築(fill-extrusion)・自動生活道路・GIS オーバーレイ切替（7ビュー）
import { MESH_ZONES } from '../config/constants.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

export const OVERLAY_MODES = [
  {
    id: 'normal',
    label: '通常',
    legendTitle: '2.5D 都市景観（建築模型＋骨格）',
    gradient: 'linear-gradient(90deg, #86d9a8, #f4f6fa, #3b73ff, #9b72ff)',
    minLabel: '住宅・郊外',
    maxLabel: '都心・高層',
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

// 通常モード（建築模型ビュー）：成長した街は淡い都市舗装ベースにして白い2.5Dビル群を主役にする
const URBAN_GROUND_COLOR = () => [
  'case',
  ['==', ['get', 'z'], 'A'], '#d8e7b8',
  ['>', ['get', 'dev'], 0.08], '#e8e7e2',
  zoneMatchExpr('color'),
];
const URBAN_GROUND_OPACITY = ['interpolate', ['linear'], ['get', 'dev'], 0, 0.36, 0.15, 0.52, 1, 0.68];

// ゾーニングツール選択中：用途色をはっきり表示して塗りやすくする
const ZONING_FILL_COLOR = () => ['interpolate', ['linear'], ['get', 'dev'], 0, zoneMatchExpr('color'), 1, zoneMatchExpr('dark')];
const ZONING_FILL_OPACITY = ['interpolate', ['linear'], ['get', 'dev'], 0, 0.36, 0.25, 0.62, 1, 0.78];

const NORMAL_EDGE_COLOR = ['get', 'color'];
const NORMAL_EDGE_WIDTH = ['interpolate', ['linear'], ['zoom'], 7, ['*', ['get', 'w'], 0.45], 14, ['*', ['get', 'w'], 2.2]];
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

  initMeshLayers(map);

  for (const id of ['local-streets', 'buildings-3d', 'special-buildings-3d', 'infra-edges', 'infra-nodes', 'draft', 'brush', 'snap']) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  }

  // 自律成長する補助幹線(tier 2)・生活街路(tier 3)の縁取りと路面
  map.addLayer({
    id: 'local-streets-casing',
    type: 'line',
    source: 'local-streets',
    minzoom: 10.4,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['match', ['get', 'tier'], 2, 'rgba(155, 165, 184, 0.72)', 'rgba(182, 190, 204, 0.58)'],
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
      'line-color': ['match', ['get', 'tier'], 2, '#f9fafc', '#ffffff'],
      'line-width': ['interpolate', ['linear'], ['zoom'],
        10.4, ['match', ['get', 'tier'], 2, 1.1, 0.5],
        13.5, ['match', ['get', 'tier'], 2, 3.1, 1.65],
        16,   ['match', ['get', 'tier'], 2, 6.0, 3.5],
      ],
      'line-opacity': ['interpolate', ['linear'], ['get', 'age'], 0, 0.75, 2, 0.98],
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

  // 骨格インフラはビル群の間を鮮明に視認できるよう buildings-3d の上に描画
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

function applyPaintState(map) {
  if (!map.getLayer('mesh-fill') || !map.getLayer('infra-edges')) return;
  const hasBld = !!map.getLayer('buildings-3d');

  // まずエッジを通常スタイルにリセット（congestion のみ上書き）
  map.setPaintProperty('infra-edges', 'line-color', NORMAL_EDGE_COLOR);
  map.setPaintProperty('infra-edges', 'line-width', NORMAL_EDGE_WIDTH);
  map.setPaintProperty('infra-casing', 'line-width', NORMAL_CASING_WIDTH);
  map.setLayoutProperty('infra-rail-ties', 'visibility', 'visible');

  switch (currentOverlay) {
    case 'pop':
      map.setPaintProperty('mesh-fill', 'fill-color', POP_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', POP_EXPR);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.88);
      }
      break;

    case 'daynight':
      map.setPaintProperty('mesh-fill', 'fill-color', DAYNIGHT_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.8);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', DAYNIGHT_EXPR);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.88);
      }
      break;

    case 'landvalue':
      map.setPaintProperty('mesh-fill', 'fill-color', LANDVALUE_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.82);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', LANDVALUE_EXPR);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.88);
      }
      break;

    case 'access':
      map.setPaintProperty('mesh-fill', 'fill-color', ACCESS_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.78);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ACCESS_EXPR);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.86);
      }
      break;

    case 'congestion': {
      map.setPaintProperty('mesh-fill', 'fill-color', CONG_CELL_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.36);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ['get', 'color']);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.52);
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
      map.setPaintProperty('infra-edges', 'line-color', [
        'interpolate', ['linear'], ['get', 'congestion'],
        0.0, '#22c55e', 0.6, '#eab308', 0.9, '#f97316', 1.2, '#dc2626',
      ]);
      map.setPaintProperty('infra-edges', 'line-width', flowWidth);
      map.setPaintProperty('infra-casing', 'line-width', flowCasing);
      map.setLayoutProperty('infra-rail-ties', 'visibility', 'none');
      break;
    }

    case 'terrain':
      map.setPaintProperty('mesh-fill', 'fill-color', TERRAIN_EXPR);
      map.setPaintProperty('mesh-fill', 'fill-opacity', 0.75);
      if (hasBld) {
        map.setPaintProperty('buildings-3d', 'fill-extrusion-color', TERRAIN_EXPR);
        map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.75);
      }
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
      } else {
        map.setPaintProperty('mesh-fill', 'fill-color', URBAN_GROUND_COLOR());
        map.setPaintProperty('mesh-fill', 'fill-opacity', URBAN_GROUND_OPACITY);
        map.setPaintProperty('mesh-line', 'line-opacity', 0.18);
        if (hasBld) {
          map.setPaintProperty('buildings-3d', 'fill-extrusion-color', ['get', 'color']);
          map.setPaintProperty('buildings-3d', 'fill-extrusion-opacity', 0.95);
        }
      }
      break;
  }
}

export function setOverlayMode(map, modeId) {
  currentOverlay = modeId;
  applyPaintState(map);
}

// ゾーニングツール選択中だけ用途カラーを強調し、通常時は白い2.5D都市景観を引き立てる
export function setZoningHighlight(map, active) {
  const next = !!active;
  if (zoningHighlight === next) return;
  zoningHighlight = next;
  if (currentOverlay === 'normal') applyPaintState(map);
}

function viewportBBox(map, padRatio = 0.15) {
  const b = map.getBounds();
  const dw = (b.getEast() - b.getWest()) * padRatio;
  const dh = (b.getNorth() - b.getSouth()) * padRatio;
  return {
    west: b.getWest() - dw,
    east: b.getEast() + dw,
    south: b.getSouth() - dh,
    north: b.getNorth() + dh,
  };
}

// ズームレベルに応じて 250m セルまたは 1km マクロ集約、自律街路・2.5D立体建物を更新する
export function updateMeshLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null, buildings = null } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  const macro = zoom < 9.5;
  src.setData(grid.toGeoJSON({ macro }));
  updateLocalStreetsLayer(map, grid, { zoom, bounds, streets });
  updateBuildingsLayer(map, grid, { zoom, bounds, streets, buildings });
  if (buildings) updateSpecialBuildingsLayer(map, buildings, { zoom, bounds });
}

export function updateLocalStreetsLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null } = {}) {
  const src = map.getSource('local-streets');
  if (!src || !grid) return;
  if (zoom < 10.4) {
    src.setData(EMPTY);
    return;
  }
  const bbox = bounds || viewportBBox(map, 0.14);
  if (streets) {
    const minTier = zoom >= 11.3 ? 3 : 2;
    src.setData(streets.toGeoJSON(bbox, { minTier }));
  } else if (zoom >= 11.2) {
    src.setData(grid.toLocalStreetsGeoJSON(bbox));
  } else {
    src.setData(EMPTY);
  }
}

export function updateBuildingsLayer(map, grid, { zoom = map.getZoom(), bounds = null, streets = null, buildings = null } = {}) {
  const src = map.getSource('buildings-3d');
  if (!src || !grid) return;
  if (zoom < 10.2) {
    src.setData(EMPTY);
    return;
  }
  const detail = zoom >= 12.2 ? 'high' : 'mid';
  const bbox = bounds || viewportBBox(map, 0.18);
  if (detail === 'high' && streets && streets.segmentCount > 0) {
    const { fc, coveredCells } = streets.toRoadsideBuildingsGeoJSON(grid, bbox, { buildings });
    const fallback = grid.toBuildingsGeoJSON(bbox, { detail: 'high', excludeKeys: coveredCells, buildings });
    if (fallback.features.length) {
      fc.features.push(...fallback.features);
    }
    src.setData(fc);
  } else {
    src.setData(grid.toBuildingsGeoJSON(bbox, { detail, buildings }));
  }
}

export function updateSpecialBuildingsLayer(map, buildings, { zoom = map.getZoom(), bounds = null } = {}) {
  const src = map.getSource('special-buildings-3d');
  if (!src || !buildings) return;
  if (zoom < 9.2 || buildings.size === 0) {
    src.setData(EMPTY);
    return;
  }
  const bbox = bounds || viewportBBox(map, 0.25);
  src.setData(buildings.toGeoJSON(bbox));
}

export function updateGraphLayers(map, graph) {
  if (!graph) return;
  const { edges, nodes } = graph.toGeoJSON();
  map.getSource('infra-edges')?.setData(edges);
  map.getSource('infra-nodes')?.setData(nodes);
}
