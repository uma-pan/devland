// MapLibre レイヤー定義・描画更新（250m メッシュセル + インフラグラフ + 編集オーバーレイ）
import { MESH_ZONES } from '../config/constants.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

function zoneMatchExpr(prop) {
  const expr = ['match', ['get', 'z']];
  for (const [code, def] of Object.entries(MESH_ZONES)) {
    expr.push(code, def[prop]);
  }
  expr.push('#cccccc');
  return expr;
}

export function initMeshLayers(map, beforeLayerId = undefined) {
  if (!map.getSource('mesh-cells')) {
    map.addSource('mesh-cells', { type: 'geojson', data: EMPTY });
  }
  const baseColor = zoneMatchExpr('color');
  const darkColor = zoneMatchExpr('dark');
  const before = beforeLayerId && map.getLayer(beforeLayerId) ? beforeLayerId : undefined;

  if (!map.getLayer('mesh-fill')) {
    map.addLayer({
      id: 'mesh-fill',
      type: 'fill',
      source: 'mesh-cells',
      paint: {
        'fill-color': ['interpolate', ['linear'], ['get', 'dev'], 0, baseColor, 1, darkColor],
        'fill-opacity': ['interpolate', ['linear'], ['get', 'dev'], 0, 0.32, 0.25, 0.68, 1, 0.9],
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
        'line-opacity': 0.55,
      },
    }, before);
  }
}

export function initWorldLayers(map) {
  initMeshLayers(map);

  for (const id of ['infra-edges', 'infra-nodes', 'draft', 'brush', 'snap']) {
    if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  }

  map.addLayer({
    id: 'infra-casing',
    type: 'line',
    source: 'infra-edges',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#ffffff',
      'line-width': ['interpolate', ['linear'], ['zoom'], 7, ['+', ['*', ['get', 'w'], 0.45], 0.8], 14, ['+', ['*', ['get', 'w'], 2.2], 3]],
    },
  });

  map.addLayer({
    id: 'infra-edges',
    type: 'line',
    source: 'infra-edges',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 7, ['*', ['get', 'w'], 0.45], 14, ['*', ['get', 'w'], 2.2]],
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

  // 施設ノード（駅・新幹線駅・IC・港湾・空港）を描画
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

// ズームレベルに応じて 250m セルまたは 1km マクロ集約を切り替え描画する
export function updateMeshLayer(map, grid, { zoom = map.getZoom() } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  const macro = zoom < 9.5;
  src.setData(grid.toGeoJSON({ macro }));
}

export function updateGraphLayers(map, graph) {
  if (!graph) return;
  const { edges, nodes } = graph.toGeoJSON();
  map.getSource('infra-edges')?.setData(edges);
  map.getSource('infra-nodes')?.setData(nodes);
}
