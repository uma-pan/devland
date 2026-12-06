// 運行系統の路線図レイヤー（系統カラーの並走帯）と、系統編集中の下書き表示
import { computeLineRoute } from '../model/lines.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const fc = (features) => ({ type: 'FeatureCollection', features });

export function createTransitLayer(map) {
  let emphasis = false;
  let lastSig = '';

  function ensure() {
    if (map.getSource('transit-lines')) return;
    map.addSource('transit-lines', { type: 'geojson', data: EMPTY });
    map.addSource('line-draft', { type: 'geojson', data: EMPTY });
    map.addSource('line-draft-stops', { type: 'geojson', data: EMPTY });
    const before = map.getLayer('draft') ? 'draft' : undefined;
    map.addLayer({
      id: 'transit-lines',
      type: 'line',
      source: 'transit-lines',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 1.2, 11, 2.4, 14, 4.5],
        'line-offset': ['interpolate', ['linear'], ['zoom'],
          7, ['*', ['get', 'o'], 1.3],
          11, ['*', ['get', 'o'], 2.6],
          14, ['*', ['get', 'o'], 4.8]],
        'line-opacity': 0.85,
      },
    }, before);
    map.addLayer({
      id: 'line-draft',
      type: 'line',
      source: 'line-draft',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 3, 14, 8],
        'line-opacity': 0.75,
        'line-dasharray': [1.5, 1],
      },
    }, before);
    map.addLayer({
      id: 'line-draft-stops',
      type: 'circle',
      source: 'line-draft-stops',
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, ['case', ['boolean', ['get', 'pass'], false], 2.5, 5], 14, ['case', ['boolean', ['get', 'pass'], false], 5, 11]],
        'circle-color': '#ffffff',
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': ['case', ['get', 'end'], 4, 2.5],
      },
    });
  }

  function setEmphasis(on) {
    emphasis = !!on;
    if (!map.getLayer('transit-lines')) return;
    map.setPaintProperty('transit-lines', 'line-opacity', emphasis ? 1 : 0.85);
    map.setPaintProperty('transit-lines', 'line-width', emphasis
      ? ['interpolate', ['linear'], ['zoom'], 7, 2, 11, 3.6, 14, 6.5]
      : ['interpolate', ['linear'], ['zoom'], 7, 1.2, 11, 2.4, 14, 4.5]);
  }

  // 1 本の鉄道エッジ上を k 系統が走るなら、系統ごとに帯をずらして並走表示
  function update(world, { force = false } = {}) {
    ensure();
    const { graph, transit } = world || {};
    if (!graph || !transit) return;
    const sig = `${graph._version}:${transit.version}`;
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const colorOf = new Map(transit.all().map((l) => [l.id, l.color]));
    const features = [];
    for (const e of graph.edges.values()) {
      const ids = (e.lineIds || []).filter((id) => colorOf.has(id));
      if (!ids.length || !e.path || e.path.length < 2) continue;
      const k = ids.length;
      ids.forEach((id, i) => {
        features.push({
          type: 'Feature',
          properties: { color: colorOf.get(id), o: i - (k - 1) / 2, lineId: id },
          geometry: { type: 'LineString', coordinates: e.path },
        });
      });
    }
    map.getSource('transit-lines')?.setData(fc(features));
  }

  // 編集中の系統：停車駅をつないだ経路を破線で、停車駅をリングで表示
  function setDraft(world, draft) {
    ensure();
    if (!draft || !world?.graph || !draft.stops?.length) {
      map.getSource('line-draft')?.setData(EMPTY);
      map.getSource('line-draft-stops')?.setData(EMPTY);
      return null;
    }
    const { graph } = world;
    const color = draft.color || '#2563eb';
    const route = draft.stops.length >= 2 ? computeLineRoute(graph, { stops: draft.stops, express: !!draft.express }) : null;
    const lines = [];
    if (route?.valid) {
      for (const id of route.edgeIds) {
        const e = graph.getEdge(id);
        if (e?.path) lines.push({ type: 'Feature', properties: { color }, geometry: { type: 'LineString', coordinates: e.path } });
      }
    }
    const stops = draft.stops.map((id, i) => {
      const n = graph.getNode(id);
      if (!n) return null;
      return { type: 'Feature', properties: { color, end: i === 0 || i === draft.stops.length - 1 }, geometry: { type: 'Point', coordinates: n.ll } };
    }).filter(Boolean);
    // 快速の通過駅は小さな灰色の点
    for (const id of route?.passed || []) {
      const n = graph.getNode(id);
      if (n) stops.push({ type: 'Feature', properties: { color: '#94a3b8', end: false, pass: true }, geometry: { type: 'Point', coordinates: n.ll } });
    }
    map.getSource('line-draft')?.setData(fc(lines));
    map.getSource('line-draft-stops')?.setData(fc(stops));
    return route;
  }

  return {
    init: ensure,
    update,
    setDraft,
    setEmphasis,
    invalidate: () => { lastSig = ''; },
  };
}
