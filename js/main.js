import { registerBasemap, BASE_SOURCES, BASE_LAYERS } from './basemap.js';
import { distKm, rng, arcThenStraight, headingAt, setRefLat, toXY, toLL } from './geo.js';
import { elevation, ensureAround, ensurePath, ensureTerrain } from './terrain.js';
import { REGION, START_YEAR, SETTLEMENTS, ZONES, CAP, WAYS, R_CAP_KM, STATION_COST, PORT_COST, START_MONEY, TECH, unlocked, era, SERVICES, NEEDS } from './city/data.js';
import { newWorld, addRoad, removeRoad, makeLotsFor, rebuildIndex, lotsNear, nearestRoadPoint, settlementLayout, settlementFill } from './city/world.js';
import { stepMonth, autoRoadPath } from './city/sim.js';
import { evaluateWay } from './city/cost.js';

setRefLat(REGION.refLat);
const SAVE_KEY = 'devland-city-v2';
const $ = (id) => document.getElementById(id);

// ---------- 書式 ----------
function yen(v) {
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  if (a >= 1e8) return sign + (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + '億円';
  if (a >= 1e4) return sign + (a / 1e4).toFixed(a >= 1e6 ? 0 : 1) + '万円';
  return sign + Math.round(a).toLocaleString() + '円';
}
function people(v) { return v >= 1e4 ? (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + '万人' : Math.round(v).toLocaleString() + '人'; }
const pct = (x) => Math.round(x * 100) + '%';
function log(msg) {
  const el = document.createElement('div');
  el.textContent = msg;
  $('log').appendChild(el);
  setTimeout(() => el.remove(), 8000);
  while ($('log').children.length > 5) $('log').firstChild.remove();
}

// ---------- ゲームの状態 ----------
let game = null;
function newGameState() {
  return { version: 2, monthIndex: 0, money: START_MONEY, world: newWorld(), settlements: SETTLEMENTS.map((s) => ({ ...s })), stats: null, ready: false, capital: null };
}
const yearOf = () => START_YEAR + Math.floor(game.monthIndex / 12);
const fracYear = () => START_YEAR + game.monthIndex / 12;

// 保存は道・駅・港と、区画の用途と段階だけ。区画の形は道から作り直す
function save() {
  if (!game?.ready) return;
  try {
    const w = game.world;
    const round = (p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5];
    const data = {
      version: 2, monthIndex: game.monthIndex, money: game.money, nextId: w.nextId, capital: game.capital,
      roads: w.roads.map((r) => ({ id: r.id, way: r.way, path: r.path.map(round), auto: r.auto || false, settlement: r.settlement ?? null, init: r.init || false, cost: r.cost || 0 })),
      stations: w.stations, ports: w.ports,
      lots: w.lots.filter((l) => l.zone || l.service).map((l) => [l.key, l.zone, l.level, l.auto ? 1 : 0, l.service || 0]),
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch (e) { /* 保存できない環境 */ }
}
function loadSaved() {
  try { const d = JSON.parse(localStorage.getItem(SAVE_KEY)); return d && d.version === 2 ? d : null; } catch (e) { return null; }
}

async function restoreGame(d) {
  const g = newGameState();
  g.monthIndex = d.monthIndex; g.money = d.money; g.capital = d.capital ?? null;
  const w = g.world;
  w.nextId = d.nextId;
  setLoading('地形を読み込んでいます…');
  await Promise.all(d.roads.map((r) => ensurePath(r.path, 0.3)));
  // 作ったときと同じ順番で区画を作り直す（最初の集落の道はまとめて加えてから区画を作る）
  const roads = d.roads.map((r) => ({ ...r }));
  for (const r of roads.filter((x) => x.init)) addRoad(w, r, { lots: false });
  for (const r of w.roads.slice()) makeLotsFor(w, r);
  for (const r of roads.filter((x) => !x.init)) addRoad(w, r);
  w.stations = d.stations || []; w.ports = d.ports || [];
  for (const [key, z, lv, auto, svc] of d.lots) { const l = w.lotByKey.get(key); if (l) { l.zone = z; l.level = lv; l.auto = !!auto; l.service = svc || null; } }
  g.ready = true;
  return g;
}

async function createNewGame() {
  const g = newGameState();
  const w = g.world;
  setLoading('集落を用意しています…');
  await Promise.all(g.settlements.map((st) => ensureAround(st.lon, st.lat, 3)));
  for (const st of g.settlements) {
    const paths = settlementLayout(st);
    for (const path of paths) addRoad(w, { id: w.nextId++, way: 'road', path, auto: true, settlement: st.id, init: true, cost: 0 }, { lots: false });
  }
  for (const r of w.roads.slice()) makeLotsFor(w, r);
  for (const st of g.settlements) {
    const mine = w.lots.filter((l) => l.settlement === st.id);
    settlementFill(w, st, mine);
    // 大きめの集落には、初めから役場と学校がある
    const near = mine.filter((l) => !l.service).sort((a, b) => distKm(a.c, [st.lon, st.lat]) - distKm(b.c, [st.lon, st.lat]));
    const put = (k) => { const l = near.shift(); if (l) { l.service = k; l.zone = null; l.level = 0; l.auto = false; } };
    if (st.pop >= 3000) put('office');
    if (st.pop >= 1500) put('school');
  }
  for (const st of g.settlements) if (st.port) w.ports.push({ id: `p${w.nextId++}`, name: `${st.name}港`, lon: st.lon, lat: st.lat, initial: true });
  g.ready = true;
  return g;
}

function setLoading(t) {
  const el = $('loading');
  if (!el) return;
  if (t) { el.hidden = false; el.textContent = t; } else el.hidden = true;
}

// ---------- 地図 ----------
registerBasemap(maplibregl);
const map = new maplibregl.Map({
  container: 'map',
  style: { version: 8, sources: BASE_SOURCES, layers: BASE_LAYERS },
  center: [141.35, 43.06], zoom: 11, minZoom: 6, maxZoom: 17,
  maxBounds: [[REGION.west - 1, REGION.south - 0.8], [REGION.east + 1, REGION.north + 0.8]],
  doubleClickZoom: false,
  boxZoom: false, // Shift は直線を引くのに使う
  attributionControl: { compact: true },
});
window.__map = map;
window.__dbg = () => game; // 調べもの用
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
const EMPTY = { type: 'FeatureCollection', features: [] };
const fc = (features) => ({ type: 'FeatureCollection', features });

map.on('load', async () => {
  for (const id of ['lots', 'ways', 'stations', 'ports', 'draft', 'snap', 'brush', 'towns']) map.addSource(id, { type: 'geojson', data: EMPTY });
  const zoneColor = ['match', ['get', 'z'], 'R', ZONES.R.color, 'C', ZONES.C.color, 'I', ZONES.I.color, 'A', ZONES.A.color, '#ffffff'];
  const zoneDark = ['match', ['get', 'z'], 'R', ZONES.R.dark, 'C', ZONES.C.dark, 'I', ZONES.I.dark, 'A', ZONES.A.dark, '#8f88a3'];
  map.addLayer({ id: 'towns', type: 'circle', source: 'towns', maxzoom: 10, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, ['+', 2, ['*', 0.02, ['sqrt', ['get', 'pop']]]], 10, ['+', 4, ['*', 0.05, ['sqrt', ['get', 'pop']]]]],
    'circle-color': ZONES.R.color, 'circle-opacity': ['interpolate', ['linear'], ['zoom'], 8.5, 0.85, 10, 0], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1,
  } });
  map.addLayer({ id: 'lots', type: 'fill', source: 'lots', minzoom: 8.5, paint: {
    'fill-color': ['case', ['!=', ['get', 's'], ''], ['get', 'sc'], ['>', ['get', 'lv'], 1], ['interpolate', ['linear'], ['get', 'lv'], 1, zoneColor, 5, zoneDark], zoneColor],
    'fill-opacity': ['case', ['!=', ['get', 's'], ''], 0.95, ['==', ['get', 'z'], ''], 0.0, ['==', ['get', 'lv'], 0], 0.22, 0.92],
  } });
  map.addLayer({ id: 'lots-line', type: 'line', source: 'lots', minzoom: 12.5, paint: {
    'line-color': ['case', ['!=', ['get', 's'], ''], '#23202e', ['==', ['get', 'z'], ''], '#a59dbb', zoneDark],
    'line-width': ['case', ['==', ['get', 'z'], ''], 0.5, ['==', ['get', 'lv'], 0], 1, 0.4],
    'line-opacity': ['case', ['!=', ['get', 's'], ''], 0.9, ['==', ['get', 'z'], ''], ['case', ['get', 'show'], 0.9, 0], 0.7],
  } });
  map.addLayer({ id: 'ways-casing', type: 'line', source: 'ways', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, ['+', ['*', ['get', 'w'], 0.4], 0.6], 15, ['+', ['*', ['get', 'w'], 2.5], 3]],
  } });
  map.addLayer({ id: 'ways', type: 'line', source: 'ways', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: {
    'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, ['*', ['get', 'w'], 0.4], 15, ['*', ['get', 'w'], 2.5]],
  } });
  map.addLayer({ id: 'rail-ties', type: 'line', source: 'ways', filter: ['==', ['get', 'kind'], 'rail'], paint: {
    'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 15, 2], 'line-dasharray': [1, 2],
  } });
  map.addLayer({ id: 'draft', type: 'line', source: 'draft', layout: { 'line-cap': 'round' }, paint: {
    'line-color': ['case', ['get', 'arc'], '#23202e', '#5b6cff'], 'line-width': ['case', ['get', 'arc'], 4, 3], 'line-opacity': 0.9,
  } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 3, 14, 7], 'circle-color': '#fff', 'circle-stroke-color': '#2a2540', 'circle-stroke-width': 2,
  } });
  map.addLayer({ id: 'ports', type: 'circle', source: 'ports', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 13, 8], 'circle-color': '#1f3bd6', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5,
  } });
  map.addLayer({ id: 'brush', type: 'fill', source: 'brush', paint: { 'fill-color': '#23202e', 'fill-opacity': 0.08 } });
  map.addLayer({ id: 'brush-line', type: 'line', source: 'brush', paint: { 'line-color': '#23202e', 'line-width': 1, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'snap', type: 'circle', source: 'snap', paint: { 'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ff5c39', 'circle-stroke-width': 2 } });

  const saved = loadSaved();
  game = saved ? await restoreGame(saved) : await createNewGame();
  setLoading(null);
  stepMonthNow(true);
  refreshAll();
  setSpeed(1);
  requestAnimationFrame(animate);
});

// 見えている範囲の地形を読み込む（引く・塗る時の判定に使う）
map.on('moveend', () => {
  if (map.getZoom() < 9) return;
  const b = map.getBounds();
  ensureTerrain({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() }, 60);
});

// ---------- 描画 ----------
function refreshLots() {
  if (!game) return;
  const show = tool === 'zone';
  map.getSource('lots')?.setData(fc(game.world.lots.map((l) => ({
    type: 'Feature', properties: { z: l.zone || '', lv: l.level, show, k: l.key, s: l.service || '', sc: l.service ? SERVICES[l.service].color : '' },
    geometry: { type: 'Polygon', coordinates: [l.poly] },
  }))));
  refreshServiceMarkers();
}
// 公共の建物の印
const svcMarkers = new Map();
function refreshServiceMarkers() {
  const alive = new Set();
  for (const l of game.world.lots) {
    if (!l.service) continue;
    alive.add(l.key);
    let m = svcMarkers.get(l.key);
    if (!m) { const el = document.createElement('div'); el.className = 'svc'; m = new maplibregl.Marker({ element: el }).setLngLat(l.c).addTo(map); svcMarkers.set(l.key, m); }
    m.getElement().textContent = SERVICES[l.service].char;
  }
  for (const [k, m] of svcMarkers) if (!alive.has(k)) { m.remove(); svcMarkers.delete(k); }
}
function refreshWays() {
  if (!game) return;
  map.getSource('ways')?.setData(fc(game.world.roads.map((r) => ({
    type: 'Feature', properties: { id: r.id, color: WAYS[r.way].color, w: WAYS[r.way].width, kind: WAYS[r.way].kind },
    geometry: { type: 'LineString', coordinates: r.path },
  }))));
  map.getSource('stations')?.setData(fc(game.world.stations.map((s) => ({ type: 'Feature', properties: { id: s.id }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } }))));
  map.getSource('ports')?.setData(fc(game.world.ports.map((p) => ({ type: 'Feature', properties: { id: p.id }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }))));
  refreshLabels();
}

// 集落の名前と人口（中心から3km以内の住む人）
const townMarkers = new Map(), labelMarkers = new Map();
function townPop(st) {
  let p = 0;
  for (const l of lotsNear(game.world, [st.lon, st.lat], 3)) if (l.zone === 'R') p += CAP.R[l.level];
  return p;
}
function refreshTowns() {
  if (!game) return;
  const feats = [];
  for (const st of game.settlements) {
    st.cur = townPop(st);
    feats.push({ type: 'Feature', properties: { pop: st.cur }, geometry: { type: 'Point', coordinates: [st.lon, st.lat] } });
    let m = townMarkers.get(st.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'lbl town';
      m = new maplibregl.Marker({ element: el }).setLngLat([st.lon, st.lat]).addTo(map);
      townMarkers.set(st.id, m);
    }
    m.getElement().innerHTML = `${st.name}${game.capital === st.id ? '<em>首都</em>' : ''}<small>${people(st.cur)}</small>`;
  }
  map.getSource('towns')?.setData(fc(feats));
}
// 駅と自分で造った港の名前
function refreshLabels() {
  const items = [...game.world.stations.map((s) => ({ id: `s${s.id}`, ll: [s.lon, s.lat], text: s.name, cls: 'st' })),
    ...game.world.ports.filter((p) => !p.initial).map((p) => ({ id: p.id, ll: [p.lon, p.lat], text: p.name, cls: 'port' }))];
  const alive = new Set(items.map((i) => i.id));
  for (const [id, m] of labelMarkers) if (!alive.has(id)) { m.remove(); labelMarkers.delete(id); }
  for (const it of items) {
    let m = labelMarkers.get(it.id);
    if (!m) { const el = document.createElement('div'); el.className = `lbl ${it.cls}`; m = new maplibregl.Marker({ element: el, offset: [0, 16] }).setLngLat(it.ll).addTo(map); labelMarkers.set(it.id, m); }
    m.getElement().textContent = it.text;
  }
}
map.on('zoom', () => {
  const z = map.getZoom();
  document.body.classList.toggle('hide-small-lbl', z < 9.5);
  document.body.classList.toggle('hide-st-lbl', z < 11);
  document.body.classList.toggle('hide-svc', z < 12);
});

function refreshTop() {
  if (!game) return;
  $('date').textContent = `${yearOf()}年 ${(game.monthIndex % 12) + 1}月`;
  $('money').textContent = yen(game.money);
  const s = game.stats;
  if (s) {
    const net = s.tax - s.upkeep;
    $('income').textContent = `年 ${net >= 0 ? '+' : ''}${yen(net)}（税 ${yen(s.tax)}）`;
    $('income').classList.toggle('minus', net < 0);
    $('pop').textContent = `人口 ${people(s.pop)}`;
    for (const z of ['R', 'C', 'I', 'A']) {
      const v = s.demand[z];
      const bar = document.querySelector(`.rci [data-z="${z}"] i`);
      bar.style.height = `${Math.min(1, Math.abs(v)) * 100}%`;
      bar.classList.toggle('neg', v < 0);
    }
  }
}

function refreshOptions() {
  if (!game) return;
  const y = fracYear();
  document.querySelectorAll('.seg button[data-v]').forEach((b) => {
    const key = b.parentElement.dataset.opt;
    const v = b.dataset.v;
    b.classList.toggle('on', opt[key] === v);
    if (WAYS[v]) { b.disabled = !unlocked(WAYS[v].unlock, y); b.title = b.disabled ? `${TECH.find((t) => t.key === WAYS[v].unlock).year}年から使えます` : ''; }
  });
  $('roadOpts').hidden = tool !== 'road';
  $('railOpts').hidden = tool !== 'rail';
  $('zoneOpts').hidden = tool !== 'zone';
  $('buildOpts').hidden = tool !== 'build';
  document.querySelectorAll('#buildOpts button[data-v]').forEach((b) => {
    const sv = SERVICES[b.dataset.v];
    b.disabled = y < sv.year;
    b.title = b.disabled ? `${sv.year}年から使えます` : `${yen(sv.cost)}・維持費 年${yen(sv.upkeep)}・届く範囲 ${sv.radius}km`;
  });
  document.querySelectorAll('.tools button').forEach((b) => {
    b.classList.toggle('on', b.dataset.tool === tool);
    if (b.dataset.tool === 'rail' || b.dataset.tool === 'station') {
      b.disabled = !unlocked('rail', y);
      b.title = b.disabled ? `${TECH.find((t) => t.key === 'rail').year}年から使えます` : '';
    }
  });
  const hints = {
    view: '区画や集落をクリックすると詳しい情報が出ます。',
    road: 'クリックするごとに一区間ずつ道ができ、両側に区画ができます。「なめらか」は前の向きや既存の道に沿って曲がり、「直線」は好きな向きにまっすぐ出ます（丁字路など。Q で切り替え）。Shift を押している間は、いまの向きのまままっすぐ延ばします。Esc か右クリックで引き終わり。',
    rail: 'クリックで一区間ずつ線路を敷きます。曲がり方と Shift は道路と同じです。駅を置くと、駅のまわりの地価が上がり、離れた町どうしがつながります。',
    station: '線路の上をクリックすると駅を置きます。近くの道とつながります。',
    zone: 'ドラッグで道沿いの区画を塗ります（R・C・I・A キーでも用途を切り替え）。上の棒が伸びている用途ほど建物が建ちます。',
    port: '海岸沿いをクリックすると港を造ります。港とつながった町には本州から人が移ってきて、工業も育ちます。',
    remove: '道・線路・駅・港・公共の建物をクリックすると撤去します。',
    build: '道沿いの区画をクリックすると建てます。まわりの地価が上がり、住宅は学校・病院・公園、商業は役場・発電所、工業は発電所が届いていないと大きく育ちません。',
  };
  $('toolHint').textContent = hints[tool];
}

function refreshAll() { refreshLots(); refreshWays(); refreshTowns(); refreshTop(); refreshOptions(); refreshInfo(); refreshUndo(); }

// ---------- 情報欄 ----------
let selected = null;
function refreshInfo() {
  if (!game) return;
  const el = $('info');
  const s = game.stats;
  if (!selected) {
    const top = game.settlements.slice().sort((a, b) => (b.cur || 0) - (a.cur || 0)).slice(0, 6);
    el.innerHTML = `<h3>北海道</h3><dl>
      <dt>人口</dt><dd>${people(s?.pop || 0)}</dd>
      <dt>働き口</dt><dd>${people(s?.jobs || 0)}</dd>
      <dt>道路</dt><dd>${game.world.roads.filter((r) => WAYS[r.way].kind === 'road').reduce((a, r) => a + r.lengthKm, 0).toFixed(0)} km</dd>
      <dt>鉄道</dt><dd>${game.world.roads.filter((r) => WAYS[r.way].kind === 'rail').reduce((a, r) => a + r.lengthKm, 0).toFixed(0)} km</dd>
      </dl><p class="muted small" style="margin:10px 0 4px">大きな町</p><ol class="rank">${top.map((t) => `<li data-town="${t.id}"><span>${t.name}</span><b>${people(t.cur || 0)}</b></li>`).join('')}</ol>
      <p class="muted small">上の棒は、住宅・商業・工業・農地それぞれの需要です。伸びている用途の区画を塗ると建物が建ちます。</p>`;
    return;
  }
  if (selected.kind === 'lot') {
    const l = game.world.lotByKey.get(selected.id);
    if (!l) { selected = null; refreshInfo(); return; }
    if (l.service) {
      const sv = SERVICES[l.service];
      el.innerHTML = `<h3>${sv.name}</h3><dl>
        <dt>届く範囲</dt><dd>${sv.radius} km</dd>
        <dt>維持費</dt><dd>${yen(sv.upkeep)} / 年</dd>
        </dl><p class="muted small">範囲の内側の地価が上がります。${Object.entries(NEEDS).flatMap(([z, m]) => Object.entries(m).filter(([, k]) => k === l.service).map(([lv]) => `${ZONES[z].name}の段階${lv}`)).join('・') || ''}${Object.values(NEEDS).some((m) => Object.values(m).includes(l.service)) ? 'に育つにはこれが必要です。' : ''}</p>`;
      return;
    }
    const cap = l.zone ? CAP[l.zone][l.level] : 0;
    el.innerHTML = `<h3>${l.zone ? ZONES[l.zone].name : '空き地'}の区画</h3><dl>
      <dt>段階</dt><dd>${l.level ? `${l.level}（この時代は${era.maxLevel(fracYear())}まで）` : (l.zone ? 'まだ建っていない' : '—')}</dd>
      <dt>${l.zone === 'R' ? '住む人' : '働く人'}</dt><dd>${people(cap)}</dd>
      <dt>地価</dt><dd>${pct(l.value || 0)}</dd>
      <dt>届いている建物</dt><dd>${l.cover ? [...l.cover].map((k) => SERVICES[k].name).join('・') : 'なし'}</dd>
      </dl>${l.blocked ? `<p class="warn-box">${SERVICES[l.blocked].name}が近くにないので、これ以上大きく育ちません。</p>` : ''}
      <p class="muted small">地価はまわりのにぎわい・駅の近さ・公共の建物で決まります。地価が高いほど大きな建物に育ちます。</p>`;
  } else if (selected.kind === 'town') {
    const st = game.settlements.find((t) => t.id === selected.id);
    el.innerHTML = `<h3>${st.name}</h3><dl>
      <dt>人口</dt><dd>${people(st.cur || 0)}</dd>
      <dt>港</dt><dd>${game.world.ports.some((p) => distKm([p.lon, p.lat], [st.lon, st.lat]) < 5) ? 'あり' : 'なし'}</dd>
      </dl>
      <button id="capitalBtn" class="ghost">${game.capital === st.id ? '首都です' : 'ここを首都にする'}</button>
      <p class="muted small">首都にすると、まわりの地価と、住宅・商業の需要が上がります。</p>`;
    $('capitalBtn').onclick = () => {
      if (game.capital === st.id) return;
      game.capital = st.id;
      log(`${st.name}を首都にしました`);
      refreshTowns(); refreshInfo();
    };
  }
}
$('info').addEventListener('click', (e) => {
  const li = e.target.closest('[data-town]');
  if (!li) return;
  const st = game.settlements.find((t) => t.id === Number(li.dataset.town));
  selected = { kind: 'town', id: st.id };
  map.easeTo({ center: [st.lon, st.lat], zoom: Math.max(map.getZoom(), 12.5) });
  refreshInfo();
});

// ---------- 道具 ----------
let tool = 'view';
const opt = { road: 'road', rail: 'rail', zone: 'R', brush: 'm', build: 'school', curve: 'smooth' };
function setTool(t) {
  if (!game?.ready) return;
  const b = document.querySelector(`.tools button[data-tool="${t}"]`);
  if (b?.disabled) return;
  tool = t;
  endChain();
  map.getSource('snap')?.setData(EMPTY);
  map.getSource('brush')?.setData(EMPTY);
  $('map').classList.toggle('cursor-draw', t !== 'view');
  refreshOptions();
  refreshLots();
}
document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('.seg').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  opt[g.dataset.opt] = b.dataset.v;
  refreshOptions();
}));

// ---------- 道と線路を引く（trainsworld 風：クリックごとに一区間） ----------
let chain = null, preview = null;
const speedTag = (() => { const el = document.createElement('div'); el.className = 'speedtag'; return new maplibregl.Marker({ element: el }); })();
const curWay = () => (tool === 'rail' ? opt.rail : opt.road);
const wayKind = () => WAYS[curWay()].kind;
const kmPerPx = (lat) => 40075 * Math.cos(lat * Math.PI / 180) / (512 * Math.pow(2, map.getZoom()));

function snapPoint(lngLat, px = 12) {
  return nearestRoadPoint(game.world, [lngLat.lng, lngLat.lat], kmPerPx(lngLat.lat) * px, (r) => WAYS[r.way].kind === wayKind());
}
function startChain(lngLat) {
  const hit = snapPoint(lngLat);
  const P = hit ? hit.ll : [lngLat.lng, lngLat.lat];
  // 既存の道から始めると、その道の向きを覚えておく（「なめらか」ならそれに沿って分かれ、「直線」なら好きな向きに出る）
  chain = { P, h: null, fromTrack: hit ? headingAt(hit.road.path, hit.idx) : null };
}
let shiftHeld = false;
function currentHeading(T) {
  if (chain.h) return chain.h;
  if (!chain.fromTrack) return null;
  const f = chain.fromTrack, a = toXY(chain.P), b = toXY(T);
  const d = [b[0] - a[0], b[1] - a[1]];
  return f[0] * d[0] + f[1] * d[1] >= 0 ? f : [-f[0], -f[1]];
}
function chainPiece(T) {
  const R = R_CAP_KM[curWay()];
  const h = currentHeading(T);
  if (shiftHeld) {
    const a = toXY(chain.P), b = toXY(T);
    if (h) {
      // Shift：いまの向きのまま、まっすぐ延ばす（カーソルはその線の上に写す）
      const t = Math.max(0.05, (b[0] - a[0]) * h[0] + (b[1] - a[1]) * h[1]);
      return arcThenStraight(chain.P, null, toLL([a[0] + h[0] * t, a[1] + h[1] * t]), R);
    }
    // 向きがまだ無い時は 15 度刻みにそろえる
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ang = Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 12)) * (Math.PI / 12);
    return arcThenStraight(chain.P, null, toLL([a[0] + Math.cos(ang) * L, a[1] + Math.sin(ang) * L]), R);
  }
  if (opt.curve === 'straight') return arcThenStraight(chain.P, null, T, R);
  return arcThenStraight(chain.P, h, T, R);
}
function endChain() { chain = null; preview = null; refreshDraft(); $('tip').hidden = true; }
function refreshDraft() {
  const src = map.getSource('draft');
  if (!src) return;
  if (!chain || !preview) { src.setData(EMPTY); speedTag.remove(); return; }
  const feats = [{ type: 'Feature', properties: { arc: false }, geometry: { type: 'LineString', coordinates: preview.path } }];
  if (preview.arcPath.length >= 2 && isFinite(preview.radiusKm)) {
    feats.push({ type: 'Feature', properties: { arc: true }, geometry: { type: 'LineString', coordinates: preview.arcPath } });
    speedTag.getElement().textContent = `${Math.round(preview.ev.speed)} km/h`;
    speedTag.setLngLat(preview.arcPath[Math.floor(preview.arcPath.length / 2)]).addTo(map);
  } else speedTag.remove();
  src.setData(fc(feats));
}
let committing = false;
async function commitPiece(T, endsOnWay) {
  if (committing) return;
  committing = true;
  try {
    const g = chainPiece(T);
    const way = curWay();
    await ensurePath(g.path, 0.3);
    const ev = evaluateWay(g.path, way);
    if (ev.lengthKm < 0.05) return;
    if (ev.cost > game.money) { log(`お金が足りません（${yen(ev.cost)}）`); return; }
    const road = { id: game.world.nextId++, way, path: g.path, cost: ev.cost, speed: ev.speed };
    let hit = [];
    doAction({
      do: () => { hit = addRoad(game.world, road); game.money -= ev.cost; },
      undo: () => { removeRoad(game.world, road); game.world.lots.push(...hit); rebuildIndex(game.world); game.money += ev.cost; },
      cost: ev.cost,
    });
    if (chain) { chain.P = g.path[g.path.length - 1]; chain.h = g.heading; chain.fromTrack = null; }
    if (endsOnWay && !shiftHeld) endChain();
    refreshLots(); refreshWays(); refreshTop();
  } finally { committing = false; }
}

function showTip(point) {
  const tip = $('tip');
  if (!chain || !preview) { tip.hidden = true; return; }
  const ev = preview.ev;
  tip.innerHTML = `<b>${ev.lengthKm.toFixed(2)} km　${yen(ev.cost)}</b>　費用 ${ev.mult.toFixed(2)}倍<br>
    最高 ${Math.round(ev.speed)} km/h<br>
    <span class="adds"><span>起伏 +${ev.adds.hill.toFixed(2)}</span><span>海 +${ev.adds.water.toFixed(2)}</span></span>
    ${!ev.terrainKnown ? '<br><span class="warn">地形を読み込み中</span>' : ''}${ev.cost > game.money ? '<br><span class="warn">お金が足りません</span>' : ''}`;
  const rect = $('map').getBoundingClientRect();
  tip.hidden = false;
  const w = tip.offsetWidth, hgt = tip.offsetHeight;
  let x = rect.left + point.x + 16, y = rect.top + point.y + 16;
  if (x + w > window.innerWidth - 8) x = rect.left + point.x - w - 16;
  if (y + hgt > window.innerHeight - 8) y = rect.top + point.y - hgt - 16;
  tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
}

// ---------- 区画を塗る ----------
let painting = null;
const BRUSH_KM = { s: 0.12, m: 0.3, l: 0.7 };
function brushCircle(ll, r) {
  const pts = [];
  for (let k = 0; k <= 32; k++) { const a = k / 32 * 2 * Math.PI; pts.push([ll[0] + r * Math.cos(a) / (111.32 * Math.cos(ll[1] * Math.PI / 180)), ll[1] + r * Math.sin(a) / 110.574]); }
  return fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } }]);
}
function paintAt(ll) {
  const z = opt.zone === 'X' ? null : opt.zone;
  for (const l of lotsNear(game.world, ll, BRUSH_KM[opt.brush])) {
    if (l.service) continue;
    if (l.zone === z && !l.auto) continue;
    if (!painting.prev.has(l)) painting.prev.set(l, [l.zone, l.level, l.auto]);
    if (l.zone !== z) l.level = 0;
    l.zone = z; l.auto = false;
    painting.dirty = true;
  }
}
map.on('mousedown', (e) => {
  if (tool !== 'zone' || e.originalEvent.button !== 0) return;
  map.dragPan.disable();
  painting = { prev: new Map(), dirty: false };
  paintAt([e.lngLat.lng, e.lngLat.lat]);
  refreshLots();
});
window.addEventListener('mouseup', () => {
  if (!painting) return;
  map.dragPan.enable();
  const p = painting; painting = null;
  if (!p.prev.size) return;
  const after = new Map([...p.prev.keys()].map((l) => [l, [l.zone, l.level, l.auto]]));
  doAction({
    do: () => { for (const [l, v] of after) [l.zone, l.level, l.auto] = v; },
    undo: () => { for (const [l, v] of p.prev) [l.zone, l.level, l.auto] = v; },
    cost: 0, already: true,
  });
  refreshLots();
});

// ---------- 駅・港 ----------
function nearestSettlement(ll) {
  let best = null, bd = Infinity;
  for (const st of game.settlements) { const d = distKm(ll, [st.lon, st.lat]); if (d < bd) { bd = d; best = st; } }
  return [best, bd];
}
function stationName(ll) {
  const [best, bd] = nearestSettlement(ll);
  const used = new Set(game.world.stations.map((s) => s.name));
  let base = best.name;
  if (bd >= 4) {
    const a = toXY(ll), b = toXY([best.lon, best.lat]);
    const dx = a[0] - b[0], dy = a[1] - b[1];
    base = `${Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '東' : '西') : (dy > 0 ? '北' : '南')}${best.name}`;
  }
  if (!used.has(base)) return base;
  for (let k = 2; ; k++) if (!used.has(`${base}${k}`)) return `${base}${k}`;
}
function placeStation(lngLat) {
  const hit = nearestRoadPoint(game.world, [lngLat.lng, lngLat.lat], kmPerPx(lngLat.lat) * 14, (r) => WAYS[r.way].kind === 'rail');
  if (!hit) { log('駅は線路の上に置いてください'); return; }
  if (game.world.stations.some((s) => distKm(hit.ll, [s.lon, s.lat]) < 0.5)) { log('近くにすでに駅があります'); return; }
  if (STATION_COST > game.money) { log('お金が足りません'); return; }
  const st = { id: game.world.nextId++, road: hit.road.id, lon: hit.ll[0], lat: hit.ll[1], name: stationName(hit.ll) };
  doAction({
    do: () => { game.world.stations.push(st); game.money -= STATION_COST; },
    undo: () => { game.world.stations = game.world.stations.filter((s) => s !== st); game.money += STATION_COST; },
    cost: STATION_COST,
  });
  if (!nearestRoadPoint(game.world, hit.ll, 0.4, (r) => WAYS[r.way].kind === 'road')) log(`${st.name}駅の近くに道がありません。道とつなぐと町と行き来できます`);
  else log(`${st.name}駅をつくりました`);
  refreshWays(); refreshTop();
}
function findCoast(ll) {
  const maxKm = Math.max(1.5, kmPerPx(ll[1]) * 25), step = Math.max(0.1, maxKm / 15);
  const seaAt = (p) => { const h = elevation(p[0], p[1]); return h !== undefined && Number.isNaN(h); };
  const off = (p, dx, dy) => [p[0] + dx / (111.32 * Math.cos(p[1] * Math.PI / 180)), p[1] + dy / 110.574];
  let best = null;
  for (let dx = -maxKm; dx <= maxKm; dx += step) for (let dy = -maxKm; dy <= maxKm; dy += step) {
    const d = Math.hypot(dx, dy);
    if (d > maxKm || (best && d >= best.d)) continue;
    const p = off(ll, dx, dy), h = elevation(p[0], p[1]);
    if (h === undefined || Number.isNaN(h)) continue;
    const r = Math.max(0.15, step);
    if ([[r, 0], [-r, 0], [0, r], [0, -r]].some(([a, b]) => seaAt(off(p, a, b)))) best = { d, p };
  }
  return best && best.p;
}
async function placePort(lngLat) {
  await ensureAround(lngLat.lng, lngLat.lat, 3);
  const ll = findCoast([lngLat.lng, lngLat.lat]);
  if (!ll) { log('港は海岸沿いに置いてください'); return; }
  if (game.world.ports.some((p) => distKm(ll, [p.lon, p.lat]) < 3)) { log('近くにすでに港があります'); return; }
  if (PORT_COST > game.money) { log(`お金が足りません（${yen(PORT_COST)}）`); return; }
  const [best, bd] = nearestSettlement(ll);
  const port = { id: `p${game.world.nextId++}`, name: `${bd < 5 ? best.name : '新'}港`, lon: ll[0], lat: ll[1] };
  doAction({
    do: () => { game.world.ports.push(port); game.money -= PORT_COST; },
    undo: () => { game.world.ports = game.world.ports.filter((p) => p !== port); game.money += PORT_COST; },
    cost: PORT_COST,
  });
  if (!nearestRoadPoint(game.world, ll, 0.6, (r) => WAYS[r.way].kind === 'road')) log(`${port.name}の近くに道がありません。道とつなぐと港が使えます`);
  else log(`${port.name}を造りました`);
  refreshWays(); refreshTop();
}

// ---------- 公共の建物 ----------
function lotAt(point) {
  const f = map.queryRenderedFeatures(point, { layers: ['lots'] })[0];
  return f ? game.world.lotByKey.get(f.properties.k) : null;
}
function placeService(e) {
  // 区画の線が見えていなくても選べるよう、近くの区画も探す
  let l = lotAt(e.point);
  if (!l) { const near = lotsNear(game.world, [e.lngLat.lng, e.lngLat.lat], Math.max(0.06, kmPerPx(e.lngLat.lat) * 10)); l = near.sort((a, b) => distKm(a.c, [e.lngLat.lng, e.lngLat.lat]) - distKm(b.c, [e.lngLat.lng, e.lngLat.lat]))[0]; }
  if (!l) { log('公共の建物は道沿いの区画に建ててください'); return; }
  if (l.service) { log('そこにはすでに建物があります'); return; }
  const sv = SERVICES[opt.build];
  if (sv.cost > game.money) { log(`お金が足りません（${yen(sv.cost)}）`); return; }
  const prev = [l.zone, l.level, l.auto];
  doAction({
    do: () => { l.service = opt.build; l.zone = null; l.level = 0; l.auto = false; game.money -= sv.cost; game.coverDirty = true; },
    undo: () => { l.service = null; [l.zone, l.level, l.auto] = prev; game.money += sv.cost; game.coverDirty = true; },
    cost: sv.cost,
  });
  log(`${sv.name}を建てました`);
  refreshLots(); refreshTop();
}

// ---------- 撤去 ----------
function removeAt(lngLat) {
  const w = game.world;
  const k = kmPerPx(lngLat.lat);
  const ll = [lngLat.lng, lngLat.lat];
  const svcLot = w.lots.find((l) => l.service && distKm(ll, l.c) < Math.max(0.05, k * 10));
  if (svcLot) {
    const svc = svcLot.service;
    doAction({ do: () => { svcLot.service = null; game.coverDirty = true; }, undo: () => { svcLot.service = svc; game.coverDirty = true; }, cost: 0 });
    log(`${SERVICES[svc].name}を撤去しました`);
    refreshLots(); return;
  }
  const st = w.stations.find((s) => distKm(ll, [s.lon, s.lat]) < k * 10);
  if (st) { doAction({ do: () => { w.stations = w.stations.filter((s) => s !== st); }, undo: () => { w.stations.push(st); }, cost: 0 }); refreshWays(); return; }
  const port = w.ports.find((p) => !p.initial && distKm(ll, [p.lon, p.lat]) < k * 10);
  if (port) { doAction({ do: () => { w.ports = w.ports.filter((p) => p !== port); }, undo: () => { w.ports.push(port); }, cost: 0 }); refreshWays(); return; }
  const hit = nearestRoadPoint(w, ll, k * 8);
  if (!hit) return;
  const road = hit.road;
  const lots = w.lots.filter((l) => l.road === road.id);
  const sts = w.stations.filter((s) => s.road === road.id);
  doAction({
    do: () => removeRoad(w, road),
    undo: () => { addRoad(w, road, { lots: false }); w.lots.push(...lots); w.stations.push(...sts); rebuildIndex(w); },
    cost: 0,
  });
  refreshLots(); refreshWays();
}

// ---------- 元に戻す・やり直す ----------
let history = [], future = [];
function doAction(a) {
  if (!a.already) a.do();
  history.push(a);
  if (history.length > 100) history.shift();
  future = [];
  refreshUndo();
}
function undo() {
  const a = history.pop();
  if (!a) return;
  a.undo();
  future.push(a);
  if (chain) endChain();
  refreshAll();
}
function redo() {
  const a = future.pop();
  if (!a) return;
  if ((a.cost || 0) > game.money) { log('お金が足りないのでやり直せません'); future.push(a); return; }
  a.do();
  history.push(a);
  refreshAll();
}
function refreshUndo() { $('undoBtn').disabled = !history.length; $('redoBtn').disabled = !future.length; }
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);

// ---------- 地図の操作 ----------
let lotTimer = null;
function throttleLots() { if (lotTimer) return; lotTimer = setTimeout(() => { lotTimer = null; refreshLots(); }, 120); }

map.on('mousemove', (e) => {
  if (!game?.ready) return;
  shiftHeld = e.originalEvent.shiftKey;
  const ll = [e.lngLat.lng, e.lngLat.lat];
  let snap = null;
  if (tool === 'road' || tool === 'rail') {
    const hit = snapPoint(e.lngLat);
    const T = hit ? hit.ll : ll;
    if (hit) snap = hit.ll;
    lastMouse = { T, point: e.point };
    if (chain) {
      const g = chainPiece(T);
      preview = { ...g, ev: evaluateWay(g.path, curWay()) };
      refreshDraft(); showTip(e.point);
    }
  } else if (tool === 'zone') {
    map.getSource('brush')?.setData(brushCircle(ll, BRUSH_KM[opt.brush]));
    if (painting) { paintAt(ll); if (painting.dirty) { painting.dirty = false; throttleLots(); } }
  } else if (tool === 'station') {
    const hit = nearestRoadPoint(game.world, ll, kmPerPx(e.lngLat.lat) * 14, (r) => WAYS[r.way].kind === 'rail');
    if (hit) snap = hit.ll;
  } else if (tool === 'build') {
    map.getSource('brush')?.setData(brushCircle(ll, SERVICES[opt.build].radius));
  }
  map.getSource('snap')?.setData(snap ? fc([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: snap } }]) : EMPTY);
  if (tool === 'view') {
    const f = map.queryRenderedFeatures(e.point, { layers: ['lots', 'towns', 'ports'] });
    map.getCanvas().style.cursor = f.length ? 'pointer' : '';
  }
});

map.on('click', (e) => {
  if (!game?.ready) return;
  shiftHeld = e.originalEvent.shiftKey;
  const ll = [e.lngLat.lng, e.lngLat.lat];
  if (tool === 'road' || tool === 'rail') {
    const hit = snapPoint(e.lngLat);
    if (!chain) { startChain(e.lngLat); return; }
    const T = hit ? hit.ll : ll;
    if (distKm(chain.P, T) < 0.05) return;
    commitPiece(T, !!hit);
  } else if (tool === 'build') placeService(e);
  else if (tool === 'station') placeStation(e.lngLat);
  else if (tool === 'port') placePort(e.lngLat);
  else if (tool === 'remove') removeAt(e.lngLat);
  else if (tool === 'view') {
    const lot = map.queryRenderedFeatures(e.point, { layers: ['lots'] })[0];
    if (lot && lot.properties.z) { selected = { kind: 'lot', id: lot.properties.k }; refreshInfo(); return; }
    const [near, d] = nearestSettlement(ll);
    if (d < Math.max(1.5, kmPerPx(ll[1]) * 20)) { selected = { kind: 'town', id: near.id }; refreshInfo(); return; }
    selected = null; refreshInfo();
  }
});
map.on('dblclick', (e) => { if (chain) { e.preventDefault(); endChain(); } });
map.on('contextmenu', (e) => { if (chain) { e.preventDefault(); endChain(); } });

window.addEventListener('keyup', (e) => { if (e.key === 'Shift') { shiftHeld = false; redrawPreview(); } });
function redrawPreview() {
  if (!chain || !lastMouse) return;
  const g = chainPiece(lastMouse.T);
  preview = { ...g, ev: evaluateWay(g.path, curWay()) };
  refreshDraft(); showTip(lastMouse.point);
}
let lastMouse = null;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Shift' && !shiftHeld) { shiftHeld = true; redrawPreview(); }
  if (e.target.closest('input, textarea')) return;
  if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
  if (e.ctrlKey || e.metaKey) return;
  const keys = { 1: 'road', 2: 'rail', 3: 'station', 4: 'zone', 5: 'build', 6: 'port', 7: 'remove' };
  if (keys[e.key]) setTool(keys[e.key]);
  else if (e.key === 'Escape') { if (chain) endChain(); else setTool('view'); }
  else if (e.key === ' ') { setSpeed(speed ? 0 : 1); e.preventDefault(); }
  else if (tool === 'zone' && 'rcia'.includes(e.key.toLowerCase())) { opt.zone = e.key.toUpperCase(); refreshOptions(); }
  else if ((tool === 'road' || tool === 'rail') && (e.key === 'q' || e.key === 'Q')) { opt.curve = opt.curve === 'smooth' ? 'straight' : 'smooth'; refreshOptions(); redrawPreview(); }
});

// ---------- 時間 ----------
let speed = 0;
document.querySelectorAll('#speed button').forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))));
function setSpeed(s) {
  speed = s;
  document.querySelectorAll('#speed button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === s));
}
const MONTH_MS = 1500;
let acc = 0, lastT = performance.now(), growing = false;
function stepMonthNow(silent) {
  const y0 = yearOf();
  stepMonth(game);
  const y = yearOf();
  if (!silent && y !== y0) {
    for (const t of TECH) if (t.year === y) log(`${y}年：${t.name}が使えるようになりました`);
    save();
  }
  if (!silent && game.monthIndex % 3 === 0) growSettlements();
}
// 集落が手狭になったら、自然に道を伸ばす
async function growSettlements() {
  if (growing) return;
  growing = true;
  try {
    const R = rng(game.monthIndex * 31 + 7);
    let any = false;
    for (const st of game.settlements) {
      if (!st.needRoad) continue;
      await ensureAround(st.lon, st.lat, 4);
      const path = autoRoadPath(game.world, st, R);
      st.needRoad = false;
      if (!path) continue;
      addRoad(game.world, { id: game.world.nextId++, way: 'road', path, auto: true, settlement: st.id, cost: 0 });
      any = true;
    }
    if (any) { refreshWays(); refreshLots(); }
  } finally { growing = false; }
}
function animate(now) {
  const dt = Math.min(200, now - lastT); lastT = now;
  if (speed && game?.ready && !painting) {
    acc += dt * speed;
    let ticked = false;
    while (acc >= MONTH_MS) { acc -= MONTH_MS; stepMonthNow(false); ticked = true; }
    if (ticked) {
      refreshTop(); refreshOptions();
      if (game.monthIndex % 2 === 0) { refreshLots(); refreshTowns(); refreshInfo(); }
    }
  }
  requestAnimationFrame(animate);
}

$('newGameBtn').addEventListener('click', async () => {
  const b = $('newGameBtn');
  if (!b.dataset.armed) {
    b.dataset.armed = '1'; b.textContent = 'もう一度押すと消えます';
    setTimeout(() => { delete b.dataset.armed; b.textContent = '最初からやり直す'; }, 3000);
    return;
  }
  delete b.dataset.armed; b.textContent = '最初からやり直す';
  setSpeed(0);
  game.ready = false;
  try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* なし */ }
  for (const m of townMarkers.values()) m.remove(); townMarkers.clear();
  for (const m of labelMarkers.values()) m.remove(); labelMarkers.clear();
  for (const m of svcMarkers.values()) m.remove(); svcMarkers.clear();
  game = await createNewGame();
  setLoading(null);
  history = []; future = []; selected = null;
  stepMonthNow(true);
  refreshAll();
  setSpeed(1);
});
window.addEventListener('beforeunload', save);
