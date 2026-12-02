import { REGION } from './data/towns.js';
import { registerBasemap, BASE_SOURCES, BASE_LAYERS } from './basemap.js';
import { distKm, rng, arcThenStraight, headingAt } from './geo.js';
import { loadTerrain, elevation, isSea, terrainReady } from './terrain.js';
import { evaluatePath, stationCost, isUnlocked, UNLOCK, era } from './rules.js';
import { newState, buildNetwork, stepMonth, computeFlows, yearOf, monthOf, fracYear } from './sim.js';
import { GOODS, SITES, INITIAL_PORTS } from './data/goods.js';
import { computeFreight, goodTrend, inBay } from './freight.js';

const SAVE_KEY = 'devland-save-v1';
const $ = (id) => document.getElementById(id);

// ---------- 状態 ----------
let state = load() ?? newState();
let net = null, netVer = -1;
function getNet() {
  if (netVer !== state.netVersion || !net) { net = buildNetwork(state); netVer = state.netVersion; }
  return net;
}
let tool = 'view';
const opt = { type: 'conv', height: 'ground', tracks: 1 };
// 引いている途中の線路。P = いまの端、h = その向き、hist = 一つ前に戻すための記録
let chain = null;
let preview = null;
let cursorLL = null;
let speed = 0; // 地形を読み終えるまで止めておく
let selected = null; // {kind:'town'|'station', id}
let armedDelete = null;

function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) { /* 保存できない環境 */ }
}
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (!s || s.version !== 1) return null;
    if (!s.sites) s.sites = SITES.map((x) => ({ ...x, prod: x.base * goodTrend(x.good, 1872 + s.monthIndex / 12), shipped: 0, shipRate: 0, flows: [] }));
    if (!s.ports) s.ports = INITIAL_PORTS.map((p) => ({ ...p, status: 'active', paid: true, tons: 0 }));
    return s;
  } catch (e) { return null; }
}

// ---------- 表示用の書式 ----------
function yen(v) {
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  if (a >= 1e12) return sign + (a / 1e12).toFixed(a >= 1e13 ? 0 : 1) + '兆円';
  if (a >= 1e8) return sign + (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + '億円';
  if (a >= 1e4) return sign + Math.round(a / 1e4).toLocaleString() + '万円';
  return sign + Math.round(a) + '円';
}
function people(v) {
  if (v >= 1e4) return (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + '万人';
  return Math.round(v).toLocaleString() + '人';
}
function tons(v) { return v >= 1e4 ? (v / 1e4).toFixed(v >= 1e5 ? 0 : 1) + '万t' : Math.round(v).toLocaleString() + 't'; }
const pct = (x) => (x * 100).toFixed(x < 0.1 ? 1 : 0) + '%';
function log(msg) {
  const el = document.createElement('div');
  el.textContent = msg;
  $('log').appendChild(el);
  setTimeout(() => el.remove(), 8000);
  while ($('log').children.length > 5) $('log').firstChild.remove();
}

// ---------- 地図 ----------
registerBasemap(maplibregl);
const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: BASE_SOURCES,
    layers: BASE_LAYERS,
  },
  center: [139.72, 35.66], zoom: 9.2, minZoom: 7.5, maxZoom: 17,
  maxBounds: [[REGION.west - 0.6, REGION.south - 0.4], [REGION.east + 0.6, REGION.north + 0.4]],
  doubleClickZoom: false,
  attributionControl: { compact: true },
});
window.__map = map; // 調べもの用
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

const EMPTY = { type: 'FeatureCollection', features: [] };
const fc = (features) => ({ type: 'FeatureCollection', features });

map.on('load', () => {
  for (const id of ['towns', 'dots', 'flows', 'sites', 'ports', 'tracks', 'draft', 'stations', 'trains', 'snap']) map.addSource(id, { type: 'geojson', data: EMPTY });

  map.addLayer({ id: 'towns', type: 'circle', source: 'towns', maxzoom: 11.5, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 7.5, ['*', 0.012, ['sqrt', ['get', 'pop']]], 11, ['*', 0.04, ['sqrt', ['get', 'pop']]]],
    'circle-color': ['interpolate', ['linear'], ['get', 'rail'], 0, '#b9b2cc', 0.3, '#4757ff'],
    'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9.5, 0.55, 11.5, 0],
    'circle-stroke-width': 1, 'circle-stroke-color': '#ffffff', 'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 9.5, 0.8, 11.5, 0],
  } });
  map.addLayer({ id: 'dots', type: 'circle', source: 'dots', minzoom: 9.5, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 9.5, 1.2, 12, 2.6, 15, 4.5],
    'circle-color': ['match', ['get', 'm'], 2, '#4757ff', 1, '#f08a9b', '#9cc5a1'],
    'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9.5, 0, 10.5, 0.85],
  } });
  map.addLayer({ id: 'flows', type: 'line', source: 'flows', maxzoom: 11.5, filter: ['!=', ['get', 'mode'], 'ship'], layout: { 'line-cap': 'round' }, paint: {
    'line-color': ['get', 'color'], 'line-opacity': 0.45,
    'line-width': ['interpolate', ['linear'], ['get', 'tons'], 0, 0.5, 20000, 3, 100000, 7],
  } });
  map.addLayer({ id: 'flows-ship', type: 'line', source: 'flows', maxzoom: 11.5, filter: ['==', ['get', 'mode'], 'ship'], paint: {
    'line-color': ['get', 'color'], 'line-opacity': 0.5, 'line-dasharray': [1, 1.4],
    'line-width': ['interpolate', ['linear'], ['get', 'tons'], 0, 0.5, 20000, 3, 100000, 7],
  } });
  map.addLayer({ id: 'tracks-casing', type: 'line', source: 'tracks', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 14, 9],
    'line-opacity': ['match', ['get', 'status'], 'active', 1, 0.7],
  } });
  const trackWidth = ['interpolate', ['linear'], ['zoom'], 8, ['case', ['==', ['get', 'tracks'], 2], 2.6, 1.8], 14, ['case', ['==', ['get', 'tracks'], 2], 6, 4]];
  // 営業中の線路は、運んでいる人の多さで太さと色が変わる。貨物は横に並べた茶色の帯で示す
  const passWidth = ['interpolate', ['linear'], ['get', 'pd'], 0, 2, 1000, 3.5, 10000, 7, 50000, 12, 200000, 18];
  map.addLayer({ id: 'tracks-sel', type: 'line', source: 'tracks', filter: ['get', 'sel'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': '#ff5c39', 'line-opacity': 0.35, 'line-width': ['+', passWidth, 10],
  } });
  map.addLayer({ id: 'tracks-freight', type: 'line', source: 'tracks', filter: ['all', ['==', ['get', 'status'], 'active'], ['>', ['get', 'tons'], 500]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': '#8a5a44', 'line-opacity': 0.85,
    'line-width': ['interpolate', ['linear'], ['get', 'tons'], 500, 1.5, 50000, 4, 500000, 9],
    'line-offset': ['+', ['/', passWidth, 2], ['interpolate', ['linear'], ['get', 'tons'], 500, 1.5, 50000, 3, 500000, 5.5]],
  } });
  map.addLayer({ id: 'tracks', type: 'line', source: 'tracks', filter: ['==', ['get', 'status'], 'active'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': ['case', ['==', ['get', 'type'], 'shinkansen'], '#ff5c39',
      ['interpolate', ['linear'], ['get', 'pd'], 0, '#a8a1bd', 300, '#6f63d9', 5000, '#3a22c9', 50000, '#1a0b70']],
    'line-width': passWidth,
  } });
  map.addLayer({ id: 'tracks-plan', type: 'line', source: 'tracks', filter: ['!=', ['get', 'status'], 'active'], layout: { 'line-join': 'round' }, paint: {
    'line-color': ['case', ['==', ['get', 'status'], 'plan'], '#5b6cff', '#9a93ad'], 'line-width': trackWidth, 'line-dasharray': [2, 1.5],
  } });
  map.addLayer({ id: 'tracks-under', type: 'line', source: 'tracks', filter: ['==', ['get', 'height'], 'underground'], paint: {
    'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.6, 14, 1.6], 'line-dasharray': [1, 1.5],
  } });
  map.addLayer({ id: 'draft', type: 'line', source: 'draft', layout: { 'line-cap': 'round' }, paint: {
    'line-color': ['case', ['get', 'arc'], '#23202e', '#5b6cff'], 'line-width': ['case', ['get', 'arc'], 4, 3], 'line-opacity': 0.9,
  } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['+', 2.5, ['*', 0.0004, ['sqrt', ['get', 'b']]]], 14, ['+', 6, ['*', 0.001, ['sqrt', ['get', 'b']]]]],
    'circle-color': '#ffffff', 'circle-stroke-color': ['case', ['get', 'active'], '#2a2540', '#9a93ad'], 'circle-stroke-width': 2,
  } });
  map.addLayer({ id: 'sites', type: 'circle', source: 'sites', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['+', 3, ['*', 0.012, ['sqrt', ['get', 'prod']]]], 13, ['+', 6, ['*', 0.025, ['sqrt', ['get', 'prod']]]]],
    'circle-color': ['get', 'color'], 'circle-opacity': 0.85, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
  } });
  map.addLayer({ id: 'ports', type: 'circle', source: 'ports', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 5, 13, 9],
    'circle-color': ['case', ['==', ['get', 'status'], 'active'], '#1f3bd6', '#ffffff'],
    'circle-stroke-color': '#1f3bd6', 'circle-stroke-width': 2,
  } });
  map.addLayer({ id: 'trains', type: 'circle', source: 'trains', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2, 14, 5], 'circle-color': ['match', ['get', 'type'], 'shinkansen', '#ff5c39', 'freight', '#8a5a44', '#ffffff'],
    'circle-stroke-color': '#23202e', 'circle-stroke-width': 1.2,
  } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap', paint: {
    'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff5c39', 'circle-stroke-width': 2,
  } });

  refreshAll();
  requestAnimationFrame(animate);
  loadTerrain(REGION, (p) => { $('loading').textContent = `地形を読み込んでいます… ${Math.round(p * 100)}%`; }).then(() => {
    $('loading').remove();
    setSpeed(1);
    dotCache.clear();
    refreshDots();
  });
});

map.on('zoom', updateLabelVisibility);

// ---------- 町と人の点 ----------
const labelMarkers = { towns: new Map(), stations: new Map(), sites: new Map(), ports: new Map() };
function updateLabelVisibility() {
  const z = map.getZoom();
  document.body.classList.toggle('hide-town-lbl', z < 8.6);
  document.body.classList.toggle('hide-st-lbl', z < 10.3);
  document.body.classList.toggle('hide-site-lbl', z < 9.3);
  document.body.classList.toggle('hide-load-lbl', z < 9.8);
}
function refreshTowns() {
  map.getSource('towns')?.setData(fc(state.towns.map((t) => ({
    type: 'Feature', id: t.id, properties: { id: t.id, pop: t.pop, rail: t.railShare },
    geometry: { type: 'Point', coordinates: [t.lon, t.lat] },
  }))));
  for (const t of state.towns) {
    let m = labelMarkers.towns.get(t.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl town';
      m = new maplibregl.Marker({ element: el }).setLngLat([t.lon, t.lat]).addTo(map);
      labelMarkers.towns.set(t.id, m);
    }
    m.getElement().innerHTML = `${t.name}<small>${people(t.pop)}</small>`;
  }
  updateLabelVisibility();
}

// 人の点：1点がおよそ PER_DOT 人。位置は町ごとに決まった乱数で作るので、増えても前の点は動かない
const PER_DOT = 1500;
const dotCache = new Map(); // townId -> {gen, pts: [[lon,lat,u]]}
function townDots(t) {
  let c = dotCache.get(t.id);
  if (!c) { c = { gen: rng(9973 * (t.id + 1)), pts: [] }; dotCache.set(t.id, c); }
  const want = Math.round(t.pop / PER_DOT);
  let guard = 0;
  while (c.pts.length < want && guard < want * 4) {
    guard++;
    const r = c.gen, u1 = Math.max(1e-9, r()), u2 = r(), u = r();
    const rad = t.s * Math.sqrt(-2 * Math.log(u1));
    const ll = [t.lon + rad * Math.cos(2 * Math.PI * u2) / 90.06, t.lat + rad * Math.sin(2 * Math.PI * u2) / 110.574];
    if (terrainReady() && isSea(ll[0], ll[1])) continue;
    c.pts.push([ll[0], ll[1], u]);
  }
  return c.pts.slice(0, want);
}
function refreshDots() {
  if (!map.getSource('dots')) return;
  const n = getNet();
  const catchKm = era.catchKm(fracYear(state)) * 1.2;
  const feats = [];
  for (const t of state.towns) {
    const pts = townDots(t);
    const nearSt = n.stations.filter((st) => distKm([t.lon, t.lat], [st.lon, st.lat]) < t.s * 4 + catchKm);
    const near = pts.map((p) => nearSt.some((st) => distKm(p, [st.lon, st.lat]) < catchKm));
    const covered = near.filter(Boolean).length / Math.max(1, pts.length);
    const pRail = covered > 0 ? Math.min(0.95, t.railShare / covered) : 0;
    const other = t.walkShare + t.roadShare || 1;
    pts.forEach((p, k) => {
      const u = p[2];
      let m;
      if (near[k] && u < pRail) m = 2;
      else {
        const v = near[k] ? (u - pRail) / Math.max(1e-6, 1 - pRail) : u;
        m = v < t.walkShare / other ? 0 : 1;
      }
      feats.push({ type: 'Feature', properties: { m, t: t.id }, geometry: { type: 'Point', coordinates: [p[0], p[1]] } });
    });
  }
  map.getSource('dots').setData(fc(feats));
}

// ---------- 線路と駅 ----------
function refreshTracks() {
  map.getSource('tracks')?.setData(fc(state.segments.map((s) => ({
    type: 'Feature', properties: { id: s.id, status: s.status, type: s.opt.type, tracks: s.opt.type === 'shinkansen' ? 2 : s.opt.tracks, height: s.opt.height,
      pd: (s.pass || 0) / 365, tons: s.tons || 0, sel: selected?.kind === 'seg' && selected.id === s.id },
    geometry: { type: 'LineString', coordinates: s.path },
  }))));
}
function segById(id) { return state.segments.find((s) => s.id === id); }

// 営業中の区間の真ん中に、運んでいる量を出す
const loadMarkers = new Map();
function refreshLoadLabels() {
  const alive = new Set();
  for (const s of state.segments) {
    if (s.status !== 'active') continue;
    const pd = (s.pass || 0) / 365, t = s.tons || 0;
    if (pd < 1 && t < 100) continue;
    alive.add(s.id);
    let m = loadMarkers.get(s.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl load';
      m = new maplibregl.Marker({ element: el }).setLngLat(s.path[Math.floor(s.path.length / 2)]).addTo(map);
      loadMarkers.set(s.id, m);
    }
    m.getElement().innerHTML = `${pd >= 1 ? `<b>${people(pd)}</b>/日` : ''}${t >= 100 ? `<span>${tons(t)}/年</span>` : ''}`;
  }
  for (const [id, m] of loadMarkers) if (!alive.has(id)) { m.remove(); loadMarkers.delete(id); }
}
function refreshStations() {
  const n = getNet();
  const bmap = new Map(n.stations.map((st) => [st.id, st.boardings ?? 0]));
  map.getSource('stations')?.setData(fc(state.stations.map((st) => ({
    type: 'Feature', properties: { id: st.id, b: bmap.get(st.id) ?? 0, active: segById(st.seg)?.status === 'active' },
    geometry: { type: 'Point', coordinates: [st.lon, st.lat] },
  }))));
  const alive = new Set(state.stations.map((s) => s.id));
  for (const [id, m] of labelMarkers.stations) if (!alive.has(id)) { m.remove(); labelMarkers.stations.delete(id); }
  for (const st of state.stations) {
    let m = labelMarkers.stations.get(st.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl st';
      m = new maplibregl.Marker({ element: el }).setLngLat([st.lon, st.lat]).addTo(map);
      labelMarkers.stations.set(st.id, m);
    }
    m.getElement().textContent = st.name;
  }
  updateLabelVisibility();
}

// ---------- 産地・港・荷の流れ ----------
function refreshFreight() {
  if (!map.getSource('sites')) return;
  map.getSource('sites').setData(fc(state.sites.map((x) => ({
    type: 'Feature', properties: { id: x.id, prod: x.prod, color: GOODS[x.good].color },
    geometry: { type: 'Point', coordinates: [x.lon, x.lat] },
  }))));
  map.getSource('ports').setData(fc(state.ports.map((p) => ({
    type: 'Feature', properties: { id: p.id, status: p.status },
    geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
  }))));
  const flows = (state.flows || []).filter((f) => f.tons > 300);
  const curve = (a, b, bend = 0.12) => {
    const mx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * bend, my = (a[1] + b[1]) / 2 + (b[0] - a[0]) * bend;
    const line = [];
    for (let k = 0; k <= 12; k++) {
      const t = k / 12;
      line.push([(1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * mx + t * t * b[0], (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * my + t * t * b[1]]);
    }
    return line;
  };
  map.getSource('flows').setData(fc(flows.map((f) => {
    const site = state.sites[f.site];
    const a = [site.lon, site.lat], b = [f.dest.lon, f.dest.lat];
    let line;
    if (f.mode === 'ship' && f.ports.length === 2) {
      // 船の荷は、積む港・（房総半島を回るなら岬の沖）・降ろす港を通して描く
      const pa = state.ports.find((p) => p.id === f.ports[0]), pb = state.ports.find((p) => p.id === f.ports[1]);
      if (!pa || !pb) return null;
      const A = [pa.lon, pa.lat], B = [pb.lon, pb.lat];
      let sea = [A, B];
      if (inBay(pa) !== inBay(pb)) {
        const capes = [[139.80, 35.20], [139.87, 34.83], [140.45, 35.05], [140.95, 35.70]];
        sea = inBay(pa) ? [A, ...capes, B] : [A, ...capes.slice().reverse(), B];
        if (Math.min(pa.lat, pb.lat) < 35.4 && Math.max(pa.lat, pb.lat) < 35.75) sea = [A, B];
      }
      line = [...curve(a, A, 0.05), ...sea, ...curve(B, b, 0.05)];
    } else line = curve(a, b);
    return { type: 'Feature', properties: { tons: f.tons, mode: f.mode, color: GOODS[f.good].color }, geometry: { type: 'LineString', coordinates: line } };
  }).filter(Boolean)));
  for (const x of state.sites) {
    let m = labelMarkers.sites.get(x.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl site';
      m = new maplibregl.Marker({ element: el, offset: [0, 18] }).setLngLat([x.lon, x.lat]).addTo(map);
      labelMarkers.sites.set(x.id, m);
    }
    const g = GOODS[x.good];
    m.getElement().innerHTML = `<i style="background:${g.color}">${g.short}</i>${x.name}`;
  }
  const alive = new Set(state.ports.map((p) => p.id));
  for (const [id, m] of labelMarkers.ports) if (!alive.has(id)) { m.remove(); labelMarkers.ports.delete(id); }
  for (const p of state.ports) {
    let m = labelMarkers.ports.get(p.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl port';
      m = new maplibregl.Marker({ element: el, offset: [0, 18] }).setLngLat([p.lon, p.lat]).addTo(map);
      labelMarkers.ports.set(p.id, m);
    }
    m.getElement().textContent = p.name;
  }
}

const PORT_BASE_COST = 200000;
function portCost(year) { return Math.round(PORT_BASE_COST * era.buildIndex(year)); }
// クリックした所の近くで、陸で海に面した地点を探す（見つかればそこに港を置く）
function findCoast(ll) {
  const kmPerPx = 40075 * Math.cos(ll[1] * Math.PI / 180) / (512 * Math.pow(2, map.getZoom()));
  const maxKm = Math.max(1.5, kmPerPx * 25);
  const step = Math.max(0.1, maxKm / 15);
  const seaAt = (p) => { const h = elevation(p[0], p[1]); return h !== undefined && Number.isNaN(h); };
  const off = (p, dx, dy) => [p[0] + dx / 90.06, p[1] + dy / 110.574];
  let best = null;
  for (let dx = -maxKm; dx <= maxKm; dx += step) for (let dy = -maxKm; dy <= maxKm; dy += step) {
    const d = Math.hypot(dx, dy);
    if (d > maxKm || (best && d >= best.d)) continue;
    const p = off(ll, dx, dy);
    const h = elevation(p[0], p[1]);
    if (h === undefined || Number.isNaN(h)) continue;
    const r = Math.max(0.15, step);
    if ([[r, 0], [-r, 0], [0, r], [0, -r]].some(([a, b]) => seaAt(off(p, a, b)))) best = { d, p };
  }
  return best && best.p;
}
function portName(ll) {
  let best = null, bd = Infinity;
  for (const t of state.towns) { const d = distKm(ll, [t.lon, t.lat]); if (d < bd) { bd = d; best = t; } }
  const used = new Set(state.ports.map((p) => p.name));
  for (const c of [`${best.name}港`, `新${best.name}港`, `${best.name}第二港`]) if (!used.has(c)) return c;
  return `${best.name}港${state.ports.length}`;
}
function placePort(lngLat) {
  if (!terrainReady()) { log('地形を読み込み中です。少し待ってください'); return; }
  const ll = findCoast([lngLat.lng, lngLat.lat]);
  if (!ll) { log('港は海岸沿いに置いてください'); return; }
  for (const p of state.ports) if (distKm(ll, [p.lon, p.lat]) < 3) { log('近くにすでに港があります'); return; }
  doAction(() => state.ports.push({ id: `p${state.nextId++}`, name: portName(ll), lon: ll[0], lat: ll[1], status: 'plan', paid: false, tons: 0, exportPort: false }));
  refreshAll();
}

function stationName(ll) {
  let best = null, bd = Infinity;
  for (const t of state.towns) { const d = distKm(ll, [t.lon, t.lat]); if (d < bd) { bd = d; best = t; } }
  const used = new Set(state.stations.map((s) => s.name));
  if (!used.has(best.name)) return best.name;
  const dx = ll[0] - best.lon, dy = ll[1] - best.lat;
  const dir = Math.abs(dx) * 0.81 > Math.abs(dy) ? (dx > 0 ? '東' : '西') : (dy > 0 ? '北' : '南');
  for (const cand of [`${dir}${best.name}`, `新${best.name}`]) if (!used.has(cand)) return cand;
  for (let k = 2; ; k++) if (!used.has(`${best.name}${k}`)) return `${best.name}${k}`;
}

// 画面上で近い線路の点を探す
function nearestTrackPoint(lngLat, maxPx = 12, filter = () => true) {
  const p = map.project(lngLat);
  let best = null;
  for (const s of state.segments) {
    if (!filter(s)) continue;
    for (let i = 0; i < s.path.length; i++) {
      const q = map.project(s.path[i]);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < maxPx && (!best || d < best.d)) best = { d, seg: s, idx: i, ll: s.path[i] };
    }
  }
  return best;
}
function nearestStation(lngLat, maxPx = 12) {
  const p = map.project(lngLat);
  let best = null;
  for (const st of state.stations) {
    const q = map.project([st.lon, st.lat]);
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < maxPx && (!best || d < best.d)) best = { d, st };
  }
  return best;
}

function evalCtx() {
  return { year: fracYear(state), towns: state.towns, elevation };
}

// ---------- 線路を引く（trainsworld 風：クリックごとに一区間ずつ計画に入る） ----------
const R_CAP = { conv: 1.2, shinkansen: 4.0 }; // 曲がるときの最大半径（km）
const speedTag = (() => { const el = document.createElement('div'); el.className = 'speedtag'; return new maplibregl.Marker({ element: el }); })();

function startChain(lngLat) {
  const hit = nearestTrackPoint(lngLat, 12);
  const P = hit ? hit.ll : [lngLat.lng, lngLat.lat];
  chain = { P, h: null, fromTrack: hit ? headingAt(hit.seg.path, hit.idx) : null, hist: [] };
}
function chainPiece(T) {
  let h = chain.h;
  if (!h && chain.fromTrack) {
    // 既存の線路から出るときは、その線路の向き（カーソルに近い方）に沿って出る
    const f = chain.fromTrack;
    const d = [(T[0] - chain.P[0]) * 0.81, T[1] - chain.P[1]];
    h = f[0] * d[0] + f[1] * d[1] >= 0 ? f : [-f[0], -f[1]];
  }
  return arcThenStraight(chain.P, h, T, R_CAP[opt.type]);
}
function commitPiece(T, endsOnTrack) {
  const g = chainPiece(T);
  const ev = evaluatePath(g.path, opt, evalCtx());
  if (ev.lengthKm < 0.1) return;
  doAction(() => {
    state.segments.push({
      id: state.nextId++, label: '', points: g.path, path: ev.path, opt: { ...opt, tracks: opt.type === 'shinkansen' ? 2 : opt.tracks },
      speed: ev.speed, lengthKm: ev.lengthKm, cost: ev.cost, upkeepBase: ev.upkeepBase, status: 'plan',
    });
  }, { chain: { P: chain.P, h: chain.h, fromTrack: chain.fromTrack } });
  log(`計画に追加しました：${ev.lengthKm.toFixed(1)} km、${yen(ev.cost)}`);
  chain.P = T; chain.h = g.heading; chain.fromTrack = null;
  if (endsOnTrack) endChain();
  refreshAll();
}
function endChain() {
  chain = null; preview = null;
  refreshDraft();
  speedTag.remove();
  $('tip').hidden = true;
}
function cancelDraft() { endChain(); }

function refreshDraft() {
  const src = map.getSource('draft');
  if (!src) return;
  if (!chain || !preview) { src.setData(EMPTY); speedTag.remove(); return; }
  const feats = [{ type: 'Feature', properties: { arc: false }, geometry: { type: 'LineString', coordinates: preview.path } }];
  if (preview.arcPath.length >= 2 && isFinite(preview.radiusKm)) {
    feats.push({ type: 'Feature', properties: { arc: true }, geometry: { type: 'LineString', coordinates: preview.arcPath } });
    const mid = preview.arcPath[Math.floor(preview.arcPath.length / 2)];
    speedTag.getElement().textContent = `${Math.round(preview.speed)} km/h`;
    speedTag.setLngLat(mid).addTo(map);
  } else speedTag.remove();
  src.setData(fc(feats));
}

// ---------- 元に戻す・やり直す ----------
// 計画や撤去の操作ごとに、線路・駅・港の状態と使ったお金を記録する。着工すると記録は消える
let history = [], future = [];
const snap = () => JSON.parse(JSON.stringify({ segments: state.segments, stations: state.stations, ports: state.ports, nextId: state.nextId }));
function doAction(fn, extra = {}) {
  const before = snap(), money0 = state.money;
  fn();
  history.push({ before, after: snap(), cost: money0 - state.money, ...extra });
  if (history.length > 200) history.shift();
  future = [];
  refreshUndo();
}
function restore(data) {
  // 時間の経過で変わった工事の進み具合は、今のものを残す
  const cur = new Map(state.segments.map((x) => [x.id, x]));
  const curP = new Map(state.ports.map((x) => [x.id, x]));
  for (const x of data.segments) { const c = cur.get(x.id); if (c && c.status !== 'plan') { x.status = c.status; x.buildEnd = c.buildEnd; x.label = c.label; } }
  for (const x of data.ports) { const c = curP.get(x.id); if (c && c.status !== 'plan') { x.status = c.status; x.buildEnd = c.buildEnd; } }
  state.segments = data.segments; state.stations = data.stations; state.ports = data.ports; state.nextId = data.nextId;
  state.netVersion++;
}
function undo() {
  const h = history.pop();
  if (!h) return;
  restore(JSON.parse(JSON.stringify(h.before)));
  state.money += h.cost;
  future.push(h);
  if (h.chain && tool === 'track') chain = { ...h.chain, hist: [] }; // 引いている途中なら、一つ前の端から続けられる
  preview = null;
  refreshAll(); refreshDraft(); refreshUndo();
}
function redo() {
  const h = future.pop();
  if (!h) return;
  if (h.cost > state.money) { log('お金が足りないのでやり直せません'); future.push(h); return; }
  restore(JSON.parse(JSON.stringify(h.after)));
  state.money -= h.cost;
  history.push(h);
  if (h.chain && chain) chain = null;
  refreshAll(); refreshDraft(); refreshUndo();
}
function refreshUndo() {
  $('undoBtn').disabled = !history.length;
  $('redoBtn').disabled = !future.length;
}

function planSegments() { return state.segments.filter((s) => s.status === 'plan'); }
function planTotal() {
  const y = fracYear(state);
  let c = 0;
  for (const s of planSegments()) c += s.cost;
  for (const st of state.stations) if (!st.paid) { const s = segById(st.seg); c += stationCost(s.opt.height, s.opt.type, y); }
  for (const p of state.ports) if (!p.paid) c += portCost(y);
  return c;
}
function refreshPlan() {
  const total = planTotal();
  const has = planSegments().length > 0 || state.stations.some((s) => !s.paid) || state.ports.some((p) => !p.paid);
  $('planCost').textContent = yen(total);
  $('planCost').style.color = total > state.money ? 'var(--accent)' : '';
  $('buildBtn').disabled = !has || total > state.money;
  $('clearPlanBtn').disabled = !has;
}

function lineLabel(seg) {
  const sts = state.stations.filter((st) => st.seg === seg.id).sort((a, b) => a.idx - b.idx);
  const kind = seg.opt.type === 'shinkansen' ? '新幹線' : '線';
  if (sts.length >= 2) return `${sts[0].name}〜${sts[sts.length - 1].name}間の${kind}`;
  if (sts.length === 1) return `${sts[0].name}を通る${kind}`;
  return `${seg.lengthKm.toFixed(1)}kmの${kind}`;
}

function startConstruction() {
  const total = planTotal();
  if (total > state.money || $('buildBtn').disabled) return;
  // 費用は着工した時点の物価で計算し直す
  const ctx = evalCtx();
  let sum = 0;
  for (const s of planSegments()) {
    const ev = evaluatePath(s.path, s.opt, ctx);
    s.cost = ev.cost; s.upkeepBase = ev.upkeepBase; s.speed = ev.speed;
    sum += s.cost;
  }
  for (const st of state.stations) if (!st.paid) { const s = segById(st.seg); sum += stationCost(s.opt.height, s.opt.type, ctx.year); }
  for (const p of state.ports) if (!p.paid) sum += portCost(ctx.year);
  if (sum > state.money) { log('物価が上がって予算が足りなくなりました'); refreshPlan(); return; }
  state.money -= sum;
  let n = 0;
  for (const s of planSegments()) {
    s.status = 'building';
    s.label = lineLabel(s);
    const months = Math.ceil(6 + s.lengthKm / 4 * (s.opt.height === 'underground' ? 2.5 : s.opt.height === 'elevated' ? 1.5 : 1));
    s.buildEnd = state.monthIndex + months;
    n++;
  }
  for (const st of state.stations) st.paid = true;
  let np = 0;
  for (const p of state.ports) if (!p.paid) { p.paid = true; p.status = 'building'; p.buildEnd = state.monthIndex + 18; np++; }
  state.netVersion++;
  history = []; future = []; refreshUndo();
  const what = [n && `線路${n}本`, np && `港${np}か所`].filter(Boolean).join('と') || '駅';
  log(`${what}を着工しました（${yen(sum)}）`);
  refreshAll();
}

function clearPlan() { doAction(clearPlanInner); refreshAll(); }
function clearPlanInner() {
  const planIds = new Set(planSegments().map((s) => s.id));
  state.segments = state.segments.filter((s) => !planIds.has(s.id));
  state.stations = state.stations.filter((st) => st.paid && !planIds.has(st.seg));
  state.ports = state.ports.filter((p) => p.paid);
}

function placeStation(lngLat) {
  const hit = nearestTrackPoint(lngLat, 14);
  if (!hit) { log('駅は線路の上に置いてください'); return; }
  const ll = hit.ll;
  // 同じ線路の近すぎる駅を避ける
  for (const st of state.stations) {
    if (distKm(ll, [st.lon, st.lat]) < 0.4) { log('近くにすでに駅があります'); return; }
  }
  const st = { id: state.nextId++, seg: hit.seg.id, idx: hit.idx, lon: ll[0], lat: ll[1], name: stationName(ll), paid: false };
  let c = 0;
  if (hit.seg.status !== 'plan') {
    c = stationCost(hit.seg.opt.height, hit.seg.opt.type, fracYear(state));
    if (c > state.money) { log(`お金が足りません（駅 ${yen(c)}）`); return; }
    st.paid = true;
    log(`${st.name}駅をつくりました（${yen(c)}）`);
  }
  doAction(() => { state.money -= c; state.stations.push(st); });
  // 駅が加わったら、どの線路の網でも作り直す
  state.netVersion++;
  refreshAll();
}

function nearestPort(lngLat, maxPx = 12) {
  const p = map.project(lngLat);
  let best = null;
  for (const port of state.ports) {
    const q = map.project([port.lon, port.lat]);
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < maxPx && (!best || d < best.d)) best = { d, port };
  }
  return best;
}
function deleteAt(lngLat) {
  const ph = nearestPort(lngLat, 12);
  if (ph) {
    if (ph.port.initial) { log(`${ph.port.name}は撤去できません`); return; }
    if (ph.port.paid && armedDelete !== ph.port.id) { armedDelete = ph.port.id; log('もう一度クリックすると港を撤去します（費用は戻りません）'); return; }
    armedDelete = null;
    doAction(() => { state.ports = state.ports.filter((p) => p !== ph.port); });
    log(`${ph.port.name}を撤去しました`);
    refreshAll();
    return;
  }
  const sh = nearestStation(lngLat, 10);
  if (sh) {
    doAction(() => { state.stations = state.stations.filter((s) => s !== sh.st); });
    state.netVersion++;
    log(`${sh.st.name}駅を撤去しました`);
    refreshAll();
    return;
  }
  const hit = nearestTrackPoint(lngLat, 10);
  if (!hit) return;
  const s = hit.seg;
  if (s.status !== 'plan' && armedDelete !== s.id) {
    armedDelete = s.id;
    log('使っている線路です。もう一度クリックすると撤去します（費用は戻りません）');
    return;
  }
  armedDelete = null;
  doAction(() => {
    state.segments = state.segments.filter((x) => x !== s);
    state.stations = state.stations.filter((st) => st.seg !== s.id);
  });
  state.netVersion++;
  refreshAll();
}

// ---------- 情報欄 ----------
// 何も選んでいない時は、自分の路線網の成績を出す
function summaryHTML() {
  const act = state.segments.filter((s) => s.status === 'active');
  if (!act.length) return '<p class="muted">町・駅・産地・港・線路をクリックすると、ここに詳しい情報が出ます。</p>';
  const n = getNet();
  const pd = n.stations.reduce((a, st) => a + (st.boardings || 0), 0) / 365;
  const tonsAll = state.sites.reduce((a, x) => a + (x.flows || []).filter((f) => f.mode === 'rail').reduce((b, f) => b + f.tons, 0), 0);
  const km = act.reduce((a, s) => a + s.lengthKm, 0);
  const top = act.slice().sort((a, b) => ((b.passRev || 0) + (b.freightRev || 0)) - ((a.passRev || 0) + (a.freightRev || 0))).slice(0, 5);
  const rows = top.map((s) => `<li data-seg="${s.id}"><span>${segName(s)}</span><b>${yen((s.passRev || 0) + (s.freightRev || 0))}</b></li>`).join('');
  return `<h3>自分の鉄道</h3><dl>
    <dt>営業キロ</dt><dd>${km.toFixed(1)} km</dd>
    <dt>乗る人</dt><dd>${people(pd)} / 日</dd>
    <dt>鉄道で運ぶ荷</dt><dd>${tons(tonsAll)} / 年</dd>
    </dl><p class="muted small" style="margin:10px 0 4px">よく稼いでいる区間（年間の収入）</p><ol class="rank">${rows}</ol>
    <p class="muted small">線路をクリックすると、その区間の詳しい情報が出ます。</p>`;
}
function segName(s) {
  const n = getNet();
  const sts = state.stations.filter((st) => st.seg === s.id);
  if (sts.length >= 2) return `${sts[0].name}〜${sts[sts.length - 1].name}`;
  // 区間の両端に一番近い駅の名前で呼ぶ
  const near = (pt) => { let b = null, bd = Infinity; for (const st of state.stations) { const d = distKm(pt, [st.lon, st.lat]); if (d < bd) { bd = d; b = st; } } return b; };
  const a = near(s.path[0]), b = near(s.path[s.path.length - 1]);
  if (a && b && a !== b) return `${a.name}〜${b.name}付近`;
  if (a) return `${a.name}付近`;
  return `${s.lengthKm.toFixed(1)}kmの区間`;
}
function refreshInfo() {
  const el = $('info');
  if (!selected) { el.innerHTML = summaryHTML(); return; }
  if (selected.kind === 'town') {
    const t = state.towns[selected.id];
    el.innerHTML = `<h3>${t.name}</h3><dl>
      <dt>人口</dt><dd>${people(t.pop)}</dd>
      <dt>伸び</dt><dd>${(t.growth * 100).toFixed(1)}% / 年</dd>
      <dt>鉄道で出かける割合</dt><dd>${pct(t.railShare)}</dd>
      <dt>徒歩</dt><dd>${pct(t.walkShare)}</dd>
      <dt>道路</dt><dd>${pct(t.roadShare)}</dd>
      <dt>鉄道による便利さ</dt><dd>${pct(t.access)}</dd>
      </dl><p class="muted small">鉄道で人口の多い町と速く結ばれるほど、町は大きく育ちます。</p>`;
  } else if (selected.kind === 'seg') {
    const sg = segById(selected.id);
    if (!sg) { selected = null; refreshInfo(); return; }
    const y = fracYear(state);
    const rev = (sg.passRev || 0) + (sg.freightRev || 0);
    const upk = (sg.upkeepBase || 0) * era.priceIndex(y);
    el.innerHTML = `<h3>${segName(sg)}</h3><dl>
      <dt>状態</dt><dd>${{ plan: '計画中', building: '工事中', active: '営業中' }[sg.status]}</dd>
      <dt>長さ</dt><dd>${sg.lengthKm.toFixed(1)} km</dd>
      <dt>線路</dt><dd>${sg.opt.type === 'shinkansen' ? '新幹線' : '在来線'}・${{ ground: '地上', elevated: '高架', underground: '地下' }[sg.opt.height]}・${sg.opt.type === 'shinkansen' || sg.opt.tracks === 2 ? '複線' : '単線'}</dd>
      <dt>最高速度</dt><dd>${Math.round(sg.speed)} km/h</dd>
      <dt>通る人</dt><dd>${people((sg.pass || 0) / 365)} / 日</dd>
      <dt>通る荷</dt><dd>${tons(sg.tons || 0)} / 年</dd>
      <dt>収入</dt><dd>${yen(rev)} / 年</dd>
      <dt>維持費</dt><dd>${yen(upk)} / 年</dd>
      <dt>収支</dt><dd style="color:${rev - upk >= 0 ? '' : 'var(--accent)'}">${rev - upk >= 0 ? '+' : ''}${yen(rev - upk)} / 年</dd>
      </dl><p class="muted small">収入は、この区間を通った人と荷の運賃のうち、この区間の長さの分です。</p>`;
  } else if (selected.kind === 'site') {
    const x = state.sites[selected.id];
    const g = GOODS[x.good];
    const modeName = { road: '道路', rail: '鉄道', ship: '船' };
    const rows = (x.flows || []).map((f) => `<dt>${f.dest.name}</dt><dd>${modeName[f.mode]}　${tons(f.tons)}</dd>`).join('');
    el.innerHTML = `<h3><i class="good" style="background:${g.color}">${g.short}</i>${x.name}</h3><dl>
      <dt>生産</dt><dd>${tons(x.prod)} / 年</dd>
      <dt>市場に出せた割合</dt><dd>${pct(x.shipRate || 0)}</dd>
      </dl><p class="muted small" style="margin:10px 0 4px">主な行き先</p><dl>${rows || '<dt>なし</dt><dd></dd>'}</dl>
      <p class="muted small">${g.dest === 'export' ? '横浜港から輸出されます。' : '人口の多い町へ運ばれます。'}運ぶ費用が下がるほど多く出荷でき、産地も産地の町も育ちます。</p>`;
  } else if (selected.kind === 'port') {
    const p = state.ports.find((q) => q.id === selected.id);
    if (!p) { selected = null; el.innerHTML = ''; return; }
    el.innerHTML = `<h3>${p.name}</h3><dl>
      <dt>状態</dt><dd>${{ plan: '計画中', building: '工事中', active: '営業中' }[p.status]}</dd>
      <dt>取扱量</dt><dd>${tons(p.tons || 0)} / 年</dd>
      </dl><p class="muted small">${p.initial ? '開港している港です。生糸はここから輸出されます。' : '港どうしは船で結ばれます。近くに駅があると鉄道とつながります。自分で造った港は使用料が入ります。'}</p>`;
  } else {
    const st = state.stations.find((s) => s.id === selected.id);
    if (!st) { selected = null; el.innerHTML = ''; return; }
    const s = segById(st.seg);
    const nst = getNet().stations.find((x) => x.id === st.id);
    el.innerHTML = `<h3>${st.name}駅</h3><dl>
      <dt>状態</dt><dd>${{ plan: '計画中', building: '工事中', active: '営業中' }[s.status]}</dd>
      <dt>乗る人</dt><dd>${nst ? people((nst.boardings ?? 0) / 365) + ' / 日' : '—'}</dd>
      <dt>線路</dt><dd>${s.opt.type === 'shinkansen' ? '新幹線' : '在来線'}・${{ ground: '地上', elevated: '高架', underground: '地下' }[s.opt.height]}</dd>
      <dt>最高速度</dt><dd>${Math.round(s.speed)} km/h</dd>
      </dl>`;
  }
}

// ---------- 上の帯 ----------
function refreshTop() {
  $('date').textContent = `${yearOf(state)}年 ${monthOf(state)}月`;
  $('money').textContent = yen(state.money);
  const net = state.last.revenue - state.last.upkeep;
  $('income').textContent = state.last.revenue ? `年 ${net >= 0 ? '+' : ''}${yen(net)}（旅客 ${yen(state.last.revenue - (state.last.freight || 0))}・貨物 ${yen(state.last.freight || 0)}）` : '';
  $('income').classList.toggle('minus', net < 0);
  const tot = state.last.trips || 1;
  const bars = document.querySelectorAll('.share .bar i');
  bars[0].style.width = pct(state.last.walk / tot); bars[1].style.width = pct(state.last.road / tot); bars[2].style.width = pct(state.last.rail / tot);
  $('share').title = `徒歩 ${pct(state.last.walk / tot)}　道路 ${pct(state.last.road / tot)}　鉄道 ${pct(state.last.rail / tot)}`;
  $('pop').textContent = `人口 ${people(state.towns.reduce((a, t) => a + t.pop, 0))}`;
}

function refreshOptions() {
  const y = fracYear(state);
  document.querySelectorAll('.seg').forEach((g) => {
    const key = g.dataset.opt;
    g.querySelectorAll('button').forEach((b) => {
      let v = b.dataset.v;
      if (key === 'tracks') v = Number(v);
      b.classList.toggle('on', opt[key] === v);
      if (key === 'height' && v !== 'ground') b.disabled = !isUnlocked(v, y);
      if (key === 'type' && v === 'shinkansen') b.disabled = !isUnlocked('shinkansen', y);
      if (key === 'tracks') b.disabled = opt.type === 'shinkansen';
      const lock = UNLOCK[v];
      b.title = b.disabled && lock ? `${lock}年から使えます` : '';
    });
  });
  const hints = {
    view: '町や駅をクリックすると詳しい情報が出ます。',
    track: 'クリックで始点を決め、クリックするごとに一区間ずつ計画に入ります。前の区間の向きに沿って曲がります。Esc・右クリック・ダブルクリックで引き終わり、Ctrl+Z で一つ戻す。既存の線路から始めたり、既存の線路で終えたりするとつながります。',
    station: '線路の上をクリックすると駅を置きます。駅から歩ける範囲の人が鉄道を使います。',
    delete: '駅・線路・港をクリックすると撤去します。',
    port: '海岸沿いをクリックすると港を計画します。港どうしは船で結ばれ、石炭や米を安く運べます。',
  };
  $('toolHint').textContent = hints[tool];
}

function refreshAll() {
  refreshTowns(); refreshTracks(); refreshStations(); refreshFreight(); refreshLoadLabels(); refreshDots(); refreshPlan(); refreshTop(); refreshOptions(); refreshInfo();
}

// ---------- 引いている途中の表示 ----------
function showTip(point) {
  const tip = $('tip');
  if (tool !== 'track' || !chain || !preview) { tip.hidden = true; return; }
  const ev = preview.ev;
  const a = ev.adds;
  const radius = isFinite(ev.radiusKm) ? `${Math.round(ev.radiusKm * 1000).toLocaleString()} m` : '直線';
  const over = ev.cost + planTotal() > state.money;
  tip.innerHTML = `<b>${ev.lengthKm.toFixed(1)} km　${yen(ev.cost)}</b>　費用 ${ev.mult.toFixed(2)}倍<br>
    最高 ${Math.round(ev.speed)} km/h（${ev.speed >= era.maxSpeed(opt.type, fracYear(state)) - 0.5 ? 'この時代の上限' : `最小半径 ${radius} の曲線で制限`}）${ev.terrainKnown ? `　最急勾配 ${Math.round(ev.maxGrade)}‰` : ''}<br>
    <span class="adds"><span>起伏 +${a.hill.toFixed(2)}</span><span>海 +${a.water.toFixed(2)}</span><span>市街地 +${a.urban.toFixed(2)}</span></span>
    ${!ev.terrainKnown ? '<br><span class="warn">地形を読み込み中のため、起伏は未計算</span>' : ''}
    ${over ? '<br><span class="warn">計画と合わせると予算を超えます</span>' : ''}`;
  const rect = $('map').getBoundingClientRect();
  tip.hidden = false;
  // 画面の端からはみ出さないように、入りきらない時はカーソルの左や上に出す
  const w = tip.offsetWidth, hgt = tip.offsetHeight;
  let x = rect.left + point.x + 16, y = rect.top + point.y + 16;
  if (x + w > window.innerWidth - 8) x = rect.left + point.x - w - 16;
  if (y + hgt > window.innerHeight - 8) y = rect.top + point.y - hgt - 16;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}

// ---------- 地図の操作 ----------
map.on('mousemove', (e) => {
  cursorLL = [e.lngLat.lng, e.lngLat.lat];
  let snapLL = null;
  if (tool === 'track') {
    const hit = nearestTrackPoint(e.lngLat, 12);
    if (hit) { snapLL = hit.ll; cursorLL = hit.ll; }
    if (chain) {
      const g = chainPiece(cursorLL);
      const ev = evaluatePath(g.path, opt, evalCtx());
      preview = { ...g, ev, speed: ev.speed };
    }
    refreshDraft();
    showTip(e.point);
  } else if (tool === 'station') {
    const hit = nearestTrackPoint(e.lngLat, 14);
    if (hit) snapLL = hit.ll;
  }
  map.getSource('snap')?.setData(snapLL ? fc([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: snapLL } }]) : EMPTY);
  if (tool === 'view') {
    const f = map.queryRenderedFeatures(e.point, { layers: ['stations', 'towns', 'dots', 'sites', 'ports', 'tracks'] });
    map.getCanvas().style.cursor = f.length ? 'pointer' : '';
  }
});

map.on('click', (e) => {
  if (tool === 'track') {
    const hit = nearestTrackPoint(e.lngLat, 12);
    const ll = hit ? hit.ll : [e.lngLat.lng, e.lngLat.lat];
    if (!chain) { startChain(e.lngLat); return; }
    if (distKm(chain.P, ll) < 0.1) return;
    // 既存の線路（自分が今引いた区間の端以外）につないだら、そこで終わり
    commitPiece(ll, !!hit);
  } else if (tool === 'station') {
    placeStation(e.lngLat);
  } else if (tool === 'delete') {
    deleteAt(e.lngLat);
  } else if (tool === 'port') {
    placePort(e.lngLat);
  } else {
    const pt = map.queryRenderedFeatures(e.point, { layers: ['ports'] })[0];
    if (!pt && !map.queryRenderedFeatures(e.point, { layers: ['stations', 'sites'] }).length) {
      const hit = nearestTrackPoint(e.lngLat, 8);
      if (hit) { selected = { kind: 'seg', id: hit.seg.id }; refreshTracks(); refreshInfo(); return; }
    }
    if (pt) { selected = { kind: 'port', id: pt.properties.id }; refreshInfo(); return; }
    const site = map.queryRenderedFeatures(e.point, { layers: ['sites'] })[0];
    if (site) { selected = { kind: 'site', id: site.properties.id }; refreshInfo(); return; }
    const st = map.queryRenderedFeatures(e.point, { layers: ['stations'] })[0];
    if (st) { selected = { kind: 'station', id: st.properties.id }; refreshInfo(); return; }
    const f = map.queryRenderedFeatures(e.point, { layers: ['towns', 'dots'] })[0];
    if (f) { selected = { kind: 'town', id: f.properties.id ?? f.properties.t }; refreshInfo(); }
  }
});
map.on('dblclick', (e) => { if (tool === 'track') { e.preventDefault(); endChain(); } });
map.on('contextmenu', (e) => { if (tool === 'track' && chain) { e.preventDefault(); endChain(); } });

function setTool(t) {
  tool = t;
  cancelDraft();
  armedDelete = null;
  document.querySelectorAll('.tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  $('map').classList.toggle('cursor-draw', t !== 'view');
  map.getSource('snap')?.setData(EMPTY);
  refreshOptions();
}
document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('.seg').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const key = g.dataset.opt;
  opt[key] = key === 'tracks' ? Number(b.dataset.v) : b.dataset.v;
  if (key === 'type' && opt.type === 'shinkansen') opt.tracks = 2;
  refreshOptions();
}));
$('buildBtn').addEventListener('click', startConstruction);
$('clearPlanBtn').addEventListener('click', clearPlan);
$('undoBtn').addEventListener('click', undo);
$('info').addEventListener('click', (e) => {
  const li = e.target.closest('[data-seg]');
  if (!li) return;
  const sg = segById(Number(li.dataset.seg));
  if (!sg) return;
  selected = { kind: 'seg', id: sg.id };
  map.easeTo({ center: sg.path[Math.floor(sg.path.length / 2)], zoom: Math.max(map.getZoom(), 10.5) });
  refreshTracks(); refreshInfo();
});
$('redoBtn').addEventListener('click', redo);
$('newGameBtn').addEventListener('click', () => {
  if ($('newGameBtn').dataset.armed) {
    for (const k of ['stations', 'ports']) { for (const m of labelMarkers[k].values()) m.remove(); labelMarkers[k].clear(); }
    state = newState(); netVer = -1; dotCache.clear(); selected = null; history = []; future = []; refreshUndo();
    $('info').innerHTML = '<p class="muted">町や駅をクリックすると、ここに詳しい情報が出ます。</p>';
    delete $('newGameBtn').dataset.armed; $('newGameBtn').textContent = '最初からやり直す';
    computeNow(); refreshAll(); save();
  } else {
    $('newGameBtn').dataset.armed = '1';
    $('newGameBtn').textContent = 'もう一度押すと消えます';
    setTimeout(() => { delete $('newGameBtn').dataset.armed; $('newGameBtn').textContent = '最初からやり直す'; }, 3000);
  }
});
document.querySelectorAll('#speed button').forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))));
function setSpeed(s) {
  speed = s;
  document.querySelectorAll('#speed button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === s));
}

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea')) return;
  if (e.key === '1') setTool('track');
  else if (e.key === '2') setTool('station');
  else if (e.key === '3') setTool('delete');
  else if (e.key === '4') setTool('port');
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  else if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
  else if (e.key === 'Escape') { if (chain) endChain(); else if (tool === 'view' && selected) { selected = null; refreshTracks(); refreshInfo(); } else setTool('view'); }
  else if (e.key === 'Enter' && tool === 'track') endChain();
  else if (e.key === 'Backspace' && tool === 'track') { undo(); e.preventDefault(); }
  else if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) startConstruction();
  else if (e.key === ' ') { setSpeed(speed ? 0 : 1); e.preventDefault(); }
});

// ---------- 時間の進行 ----------
const MONTH_MS = 1500;
let acc = 0, lastT = performance.now();
let lastYear = yearOf(state);
function computeNow() {
  const f = computeFlows(state, getNet());
  const fr = computeFreight(state, getNet(), fracYear(state));
  state.flows = fr.flows;
  state.last = { ...state.last, revenue: f.revenue + fr.revenue, freight: fr.revenue, trips: f.trips, rail: f.rail, walk: f.walk, road: f.road };
}
function tickMonth() {
  const events = stepMonth(state, getNet);
  events.forEach(log);
  const y = yearOf(state);
  if (y !== lastYear) {
    for (const [k, uy] of Object.entries(UNLOCK)) {
      if (y === uy) log(`${y}年：${{ elevated: '高架線', underground: '地下鉄', shinkansen: '新幹線' }[k]}がつくれるようになりました`);
    }
    lastYear = y;
    refreshDots(); refreshTowns(); refreshFreight(); save();
  }
  if (events.length) { refreshTracks(); refreshStations(); refreshFreight(); refreshDots(); }
  if (state.monthIndex % 3 === 0) { refreshFreight(); refreshTracks(); refreshLoadLabels(); refreshStations(); }
  refreshTop(); refreshPlan(); refreshInfo(); refreshOptions();
}

// 列車の動き（見た目だけ）
function animate(now) {
  const dt = Math.min(200, now - lastT); lastT = now;
  if (speed) {
    acc += dt * speed;
    while (acc >= MONTH_MS) { acc -= MONTH_MS; tickMonth(); }
  }
  const src = map.getSource('trains');
  if (src) {
    const feats = [];
    const tt = now / 1000;
    for (const s of state.segments) {
      if (s.status !== 'active') continue;
      const pd = (s.pass || 0) / 365, t = s.tons || 0;
      if (pd < 1 && t < 100) continue;
      // 乗る人や荷が多い区間ほど列車を多く走らせる（見た目だけ）
      const per10km = Math.min(8, 0.3 + Math.sqrt(pd) / 40);
      const count = Math.max(1, Math.round(s.lengthKm / 10 * per10km));
      const fcount = t >= 100 ? Math.max(1, Math.round(s.lengthKm / 10 * Math.min(4, Math.sqrt(t) / 150))) : 0;
      const period = Math.max(4, s.lengthKm / s.speed * 60 * 0.5); // 秒
      for (let k = 0; k < count + fcount; k++) {
        let ph = ((tt / period) + k / (count + fcount) + s.id * 0.37) % 2;
        if (ph > 1) ph = 2 - ph;
        const i = Math.min(s.path.length - 1, Math.floor(ph * (s.path.length - 1)));
        feats.push({ type: 'Feature', properties: { type: k >= count ? 'freight' : s.opt.type }, geometry: { type: 'Point', coordinates: s.path[i] } });
      }
    }
    src.setData(fc(feats));
  }
  requestAnimationFrame(animate);
}

computeNow();
refreshTop(); refreshOptions(); refreshPlan();
window.addEventListener('beforeunload', save);
