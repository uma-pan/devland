// 250m メッシュセルの MapLibre 描画レイヤー管理（Phase 3 で GIS オーバーレイ切替へ拡張）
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

export function initMeshLayers(map, beforeLayerId = 'lots') {
  if (!map.getSource('mesh-cells')) {
    map.addSource('mesh-cells', { type: 'geojson', data: EMPTY });
  }
  const baseColor = zoneMatchExpr('color');
  const darkColor = zoneMatchExpr('dark');
  const before = map.getLayer(beforeLayerId) ? beforeLayerId : undefined;

  if (!map.getLayer('mesh-fill')) {
    map.addLayer({
      id: 'mesh-fill',
      type: 'fill',
      source: 'mesh-cells',
      paint: {
        'fill-color': ['interpolate', ['linear'], ['get', 'dev'], 0, baseColor, 1, darkColor],
        'fill-opacity': ['interpolate', ['linear'], ['get', 'dev'], 0, 0.28, 0.2, 0.65, 1, 0.9],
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

// ズームレベルに応じて 250m セルまたは 1km マクロ集約を切り替え描画する
export function updateMeshLayer(map, grid, { zoom = map.getZoom() } = {}) {
  const src = map.getSource('mesh-cells');
  if (!src || !grid) return;
  const macro = zoom < 9.5;
  src.setData(grid.toGeoJSON({ macro }));
}
