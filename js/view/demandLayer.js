// 需要マップの表示：ゾーン（円）と希望線（弧）。緑=鉄道でカバー済み／橙=片側だけ駅あり／赤=未カバー
import { computeDemandMap } from '../sim/demand.js';
import { toLL } from '../geo.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const COLORS = { served: '#16a34a', partial: '#f59e0b', none: '#ef4444' };

// 2点間をゆるい弧で結ぶ（希望線が道路・線路と重なって見えないように）
function arc(a, b, steps = 14) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const bend = Math.min(L * 0.18, 4);
  const mx = (a[0] + b[0]) / 2 - (dy / L) * bend, my = (a[1] + b[1]) / 2 + (dx / L) * bend;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push(toLL([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * my + t * t * b[1]]));
  }
  return out;
}

export function createDemandLayer(map, { legendEl = null, formatPeople = (v) => String(v) } = {}) {
  let enabled = false;
  let lastSig = '';

  function ensure() {
    if (map.getSource('demand-lines')) return;
    map.addSource('demand-lines', { type: 'geojson', data: EMPTY });
    map.addSource('demand-zones', { type: 'geojson', data: EMPTY });
    const before = map.getLayer('infra-nodes') ? 'infra-nodes' : undefined;
    map.addLayer({
      id: 'demand-lines',
      type: 'line',
      source: 'demand-lines',
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, ['+', 1, ['*', ['get', 'w'], 4]], 12, ['+', 1.5, ['*', ['get', 'w'], 10]]],
        'line-opacity': ['+', 0.3, ['*', ['get', 'w'], 0.45]],
      },
    }, before);
    map.addLayer({
      id: 'demand-zones',
      type: 'circle',
      source: 'demand-zones',
      layout: { visibility: 'none' },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, ['+', 2, ['*', ['get', 's'], 9]], 12, ['+', 4, ['*', ['get', 's'], 26]]],
        'circle-color': ['get', 'color'],
        'circle-opacity': 0.35,
        'circle-stroke-color': ['get', 'color'],
        'circle-stroke-width': 1.5,
        'circle-pitch-alignment': 'map',
      },
    }, before);
  }

  function renderLegend(res) {
    if (!legendEl) return;
    if (!enabled) { legendEl.hidden = true; return; }
    legendEl.hidden = false;
    legendEl.innerHTML = `<b>📊 需要マップ</b>
      <div><i style="background:${COLORS.served}"></i>鉄道でつながっている</div>
      <div><i style="background:${COLORS.partial}"></i>片側だけ駅あり</div>
      <div><i style="background:${COLORS.none}"></i>駅なし（未開拓の需要）</div>
      <small>線の太さ＝移動需要・円＝人口＋従業者</small>
      ${res ? `<small>駅勢圏カバー率 <b>${Math.round(res.coverage * 100)}%</b>・主要需要の鉄道接続 <b>${Math.round(res.servedShare * 100)}%</b></small>` : ''}`;
  }

  function update(world, { force = false } = {}) {
    if (!enabled || !world) return;
    ensure();
    const sig = `${world.graph._version}:${world.transit?.version || 0}:${world.mesh.cells.size}:${force ? Math.random() : ''}`;
    if (sig === lastSig) return;
    lastSig = sig;
    const res = computeDemandMap(world);
    const maxFlow = Math.max(1, ...res.pairs.map((p) => p.flow));
    const maxZ = Math.max(1, ...res.zones.map((z) => z.pop + z.jobs));
    const lines = res.pairs.map((p) => ({
      type: 'Feature',
      properties: { color: COLORS[p.status], w: Math.sqrt(p.flow / maxFlow), flow: Math.round(p.flow) },
      geometry: { type: 'LineString', coordinates: arc(p.a.xy, p.b.xy) },
    }));
    const zones = res.zones.map((z) => ({
      type: 'Feature',
      properties: { color: z.station ? COLORS.served : COLORS.none, s: Math.sqrt((z.pop + z.jobs) / maxZ) },
      geometry: { type: 'Point', coordinates: z.ll },
    }));
    map.getSource('demand-lines')?.setData({ type: 'FeatureCollection', features: lines });
    map.getSource('demand-zones')?.setData({ type: 'FeatureCollection', features: zones });
    renderLegend(res);
  }

  function setEnabled(on, world) {
    enabled = !!on;
    ensure();
    for (const id of ['demand-lines', 'demand-zones']) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', enabled ? 'visible' : 'none');
    }
    lastSig = '';
    if (enabled) update(world); else renderLegend(null);
  }

  return {
    init: ensure,
    update,
    setEnabled,
    isEnabled: () => enabled,
    refresh: (world) => { lastSig = ''; update(world); },
  };
}
