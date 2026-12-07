// 駅 OD バブル：選んだ駅の利用者がどの駅へ行く／どの駅から来るかを、相手駅の円の大きさと弧で示す
// あわせて、駅へのアクセス手段（駅勢圏から徒歩・周辺の道路から・港/空港から）と乗換の割合を出す
import { toXY, toLL } from '../geo.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const isStation = (n) => n && (n.kind === 'station' || n.kind === 'shinkansen_station');
let dir = 'dest'; // 'dest' 行き先 / 'orig' 発地

export function setODDir(d) { dir = d === 'orig' ? 'orig' : 'dest'; }
export function getODDir() { return dir; }

function arc(a, b, steps = 16) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const bend = Math.min(L * 0.2, 5);
  const mx = (a[0] + b[0]) / 2 - (dy / L) * bend, my = (a[1] + b[1]) / 2 + (dx / L) * bend;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    out.push(toLL([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * my + t * t * b[1]]));
  }
  return out;
}

// 駅 OD のパネル HTML（インスペクタの駅の欄に差し込む）
export function renderStationODHTML(game, node, formatPeople) {
  if (!isStation(node)) return '';
  const od = game.world.stationOD?.get(node.id);
  const g = game.world.graph;
  if (!od || od.total < 1) {
    return '<div class="od-box"><p class="muted small">⭕ 利用者の行き先：この駅に止まる系統がないか、まだ利用者がいません。</p></div>';
  }
  const list = (dir === 'dest' ? od.dest : od.orig).filter((x) => g.getNode(x.id));
  const tot = list.reduce((a, x) => a + x.trips, 0) || 1;
  const max = list[0]?.trips || 1;
  const rows = list.slice(0, 6).map((x) => {
    const n = g.getNode(x.id);
    return `<li data-node="${x.id}"><span>${(n.name || '駅').replace(/[<>&"]/g, '')}</span><i style="width:${Math.max(4, Math.round((x.trips / max) * 100))}%"></i><b>${formatPeople(x.trips)}</b><small>${Math.round((x.trips / tot) * 100)}%</small></li>`;
  }).join('');
  const a = od.access;
  const acc = [['walk', '駅勢圏から徒歩', '#16a34a'], ['road', '周辺の道路から（徒歩・車）', '#64748b'], ['hub', '港・空港から', '#0ea5e9'], ['bus', '路線バスで', '#f59e0b']];
  const accSum = acc.reduce((s, [k]) => s + (a[k] || 0), 0) || 1;
  const bar = acc.filter(([k]) => a[k] > 0).map(([k, l, c]) => `<span style="flex:${a[k]};background:${c}" title="${l} ${Math.round((a[k] / accSum) * 100)}%"></span>`).join('');
  const legend = acc.filter(([k]) => a[k] > 0).map(([k, l, c]) => `<em><i style="background:${c}"></i>${l} ${Math.round((a[k] / accSum) * 100)}%</em>`).join('');
  const trPct = Math.round(((a.transfer || 0) / Math.max(1, od.total * 2)) * 200) / 2;
  return `<div class="od-box">
    <div class="od-head"><b>⭕ 利用者の流れ</b><span class="seg">
      <button type="button" data-od-dir="dest" class="${dir === 'dest' ? 'on' : ''}">行き先</button><button type="button" data-od-dir="orig" class="${dir === 'orig' ? 'on' : ''}">どこから</button></span></div>
    <p class="muted small">1日 ${formatPeople(od.total)}（乗車＋降車）。地図の円の大きさ＝相手駅との人数</p>
    <ol class="od-list">${rows}</ol>
    <div class="od-acc">${bar}</div><div class="od-leg">${legend}</div>
    <p class="muted small">乗換を含む利用 <b>${Math.min(100, trPct)}%</b>${trPct >= 40 ? '（乗換駅として機能しています）' : ''}</p>
  </div>`;
}

export function createStationODLayer(map) {
  let shownKey = '';

  function ensure() {
    if (map.getSource('station-od')) return;
    map.addSource('station-od', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'station-od-lines', type: 'line', source: 'station-od', filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': ['get', 'color'], 'line-width': ['+', 1, ['*', ['get', 'w'], 9]], 'line-opacity': ['+', 0.25, ['*', ['get', 'w'], 0.5]] },
    });
    map.addLayer({
      id: 'station-od-bubbles', type: 'circle', source: 'station-od', filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['+', 3, ['*', ['get', 'w'], 16]], 13, ['+', 6, ['*', ['get', 'w'], 42]]],
        'circle-color': ['get', 'color'], 'circle-opacity': ['case', ['get', 'self'], 0.12, 0.4],
        'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['case', ['get', 'self'], 3, 1.5],
        'circle-pitch-alignment': 'map',
      },
    });
  }

  function sync(game, selected) {
    const n = selected?.kind === 'node' ? game?.world.graph.getNode(selected.id) : null;
    if (!isStation(n)) {
      if (shownKey && map.getSource('station-od')) map.getSource('station-od').setData(EMPTY);
      shownKey = '';
      return;
    }
    const od = game.world.stationOD?.get(n.id);
    const key = `${n.id}:${dir}:${game.monthIndex}:${od?.total || 0}`;
    if (key === shownKey) return;
    shownKey = key;
    ensure();
    const g = game.world.graph;
    const list = (od ? (dir === 'dest' ? od.dest : od.orig) : []).filter((x) => g.getNode(x.id));
    const max = list[0]?.trips || 1;
    const color = dir === 'dest' ? '#7c3aed' : '#ea580c';
    const p0 = toXY(n.ll);
    const feats = [{ type: 'Feature', properties: { w: 0.5, color, self: true }, geometry: { type: 'Point', coordinates: n.ll } }];
    for (const x of list) {
      const m = g.getNode(x.id);
      const w = Math.sqrt(x.trips / max);
      const p1 = toXY(m.ll);
      feats.push({ type: 'Feature', properties: { w, color, self: false }, geometry: { type: 'Point', coordinates: m.ll } });
      const coords = dir === 'dest' ? arc(p0, p1) : arc(p1, p0);
      feats.push({ type: 'Feature', properties: { w, color }, geometry: { type: 'LineString', coordinates: coords } });
    }
    map.getSource('station-od').setData({ type: 'FeatureCollection', features: feats });
  }

  return { sync };
}
