// devland エントリーポイント：地図・ツール・GISオーバーレイ・統計ダッシュボード・インスペクタの結線
import { registerBasemap, BASE_SOURCES, BASE_LAYERS } from './basemap.js';
import { setRefLat } from './geo.js';
import { ensureAround, ensurePath, ensureTerrain } from './terrain.js';
import { getRegion, DEFAULT_REGION_ID } from './config/regions.js';
import { START_YEAR, INFRA_EDGES, INFRA_NODES, MESH_ZONES } from './config/constants.js';
import { SPECIAL_BUILDINGS } from './config/buildings.js';
import {
  SAVE_KEY,
  createGameState,
  serializeGame,
  deserializeGame,
} from './model/world.js';
import { parseCellKey } from './model/grid.js';
import { stepSimulation, recomputeDerivedState } from './sim/step.js';
import {
  OVERLAY_MODES,
  initWorldLayers,
  setOverlayMode,
  setZoningHighlight,
  updateMeshLayer,
  updateLocalStreetsLayer,
  updateBuildingsLayer,
  updateSpecialBuildingsLayer,
  updateGraphLayers,
} from './view/mapLayers.js';
import { createToolController } from './view/tools.js';
import { createDashboardController } from './view/dashboard.js';
import { renderInspector } from './view/inspector.js';

const ACTIVE_REGION = getRegion(DEFAULT_REGION_ID);
setRefLat(ACTIVE_REGION.refLat);
const $ = (id) => document.getElementById(id);

// ---------- 書式 ----------
function yen(v) {
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  if (a >= 1e12) return sign + (a / 1e12).toFixed(a >= 1e14 ? 0 : 2) + '兆円';
  if (a >= 1e8) return sign + (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + '億円';
  if (a >= 1e4) return sign + (a / 1e4).toFixed(a >= 1e6 ? 0 : 1) + '万円';
  return sign + Math.round(a).toLocaleString() + '円';
}
function people(v) {
  if (v >= 1e4) return (v / 1e4).toFixed(v >= 1e6 ? 0 : 1) + '万人';
  return Math.round(v).toLocaleString() + '人';
}

function log(msg) {
  const el = document.createElement('div');
  el.textContent = msg;
  $('log').appendChild(el);
  setTimeout(() => el.remove(), 8000);
  while ($('log').children.length > 5) $('log').firstChild.remove();
}

function setLoading(t) {
  const el = $('loading');
  if (!el) return;
  if (t) { el.hidden = false; el.textContent = t; } else el.hidden = true;
}

// ---------- ゲーム状態・永続化 (v3) ----------
let game = null;
const yearOf = () => START_YEAR + Math.floor(game.monthIndex / 12);

function save() {
  if (!game?.ready) return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(serializeGame(game)));
  } catch (e) { /* 保存できない環境 */ }
}

function loadSaved() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

async function restoreGame(data) {
  const g = deserializeGame(data, { sampleTerrain: false });
  if (!g) return null;
  setLoading('地形とセーブデータを復元しています…');
  const jobs = [];
  for (const e of g.world.graph.edges.values()) jobs.push(ensurePath(e.path, 0.3));
  for (const n of g.world.graph.nodes.values()) {
    if (INFRA_NODES[n.kind].isFacility) jobs.push(ensureAround(n.ll[0], n.ll[1], 2));
  }
  await Promise.all(jobs);
  g.world.mesh.refreshAllTerrain();
  recomputeDerivedState(g);
  g.ready = true;
  return g;
}

async function createNewGame(region = ACTIVE_REGION) {
  const g = createGameState(region);
  setLoading('初期ゲートウェイを用意しています…');
  await Promise.all(region.gateways.map((gw) => ensureAround(gw.lon, gw.lat, 3)));
  recomputeDerivedState(g);
  g.ready = true;
  return g;
}

// ---------- 地図 ----------
registerBasemap(maplibregl);
const B = ACTIVE_REGION.bounds;
const map = new maplibregl.Map({
  container: 'map',
  style: { version: 8, sources: BASE_SOURCES, layers: BASE_LAYERS },
  center: ACTIVE_REGION.initialCamera.center,
  zoom: ACTIVE_REGION.initialCamera.zoom,
  pitch: 36,
  maxPitch: 65,
  minZoom: 6,
  maxZoom: 17,
  maxBounds: [[B.west - 1, B.south - 0.8], [B.east + 1, B.north + 0.8]],
  doubleClickZoom: false,
  boxZoom: false,
  attributionControl: { compact: true },
});
window.__map = map;
window.__dbg = () => game;
map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-right');

// ---------- 描画 ----------
let lastMeshMacro = null;
let lastBldLod = null;
let lastStreetLod = null;
const bldLodFor = (z) => (z >= 12.2 ? 'high' : z >= 10.2 ? 'mid' : 'none');
const streetLodFor = (z) => (z >= 11.3 ? 3 : z >= 10.4 ? 2 : 0);

function refreshMesh() {
  if (!game?.world?.mesh) return;
  const z = map.getZoom();
  lastMeshMacro = z < 9.5;
  lastBldLod = bldLodFor(z);
  lastStreetLod = streetLodFor(z);
  updateMeshLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings });
}
window.__refreshMesh = refreshMesh;

const labelMarkers = new Map();
function labelClassFor(kind) {
  if (kind === 'port') return 'port';
  if (kind === 'airport') return 'airport';
  if (kind === 'shinkansen_station') return 'shinkansen';
  if (kind === 'ic') return 'ic';
  return 'st';
}

function refreshLabels() {
  if (!game) return;
  const items = [];
  for (const n of game.world.graph.nodes.values()) {
    if (!INFRA_NODES[n.kind].isFacility || !n.name) continue;
    items.push({ id: n.id, ll: n.ll, text: n.name, cls: labelClassFor(n.kind) });
  }
  if (game.world.buildings) {
    for (const b of game.world.buildings.all()) {
      items.push({ id: `b:${b.id}`, ll: b.ll, text: b.name, cls: 'bld' });
    }
  }
  const alive = new Set(items.map((i) => i.id));
  for (const [id, m] of labelMarkers) {
    if (!alive.has(id)) { m.remove(); labelMarkers.delete(id); }
  }
  for (const it of items) {
    let m = labelMarkers.get(it.id);
    if (!m) {
      const el = document.createElement('div');
      el.className = `lbl ${it.cls}`;
      m = new maplibregl.Marker({ element: el, offset: [0, 16] }).setLngLat(it.ll).addTo(map);
      labelMarkers.set(it.id, m);
    }
    const el = m.getElement();
    el.className = `maplibregl-marker lbl ${it.cls}`;
    el.textContent = it.text;
    m.setLngLat(it.ll);
  }
}

function refreshBuildings() {
  if (!game?.world?.buildings) return;
  updateSpecialBuildingsLayer(map, game.world.buildings, { zoom: map.getZoom() });
  refreshLabels();
}

function refreshGraph() {
  if (!game?.world?.graph) return;
  updateGraphLayers(map, game.world.graph);
  refreshLabels();
}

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
    if ($('gdp')) $('gdp').textContent = `GDP ${yen(s.gdp || 0)}`;
    for (const z of ['R', 'C', 'O', 'I', 'A']) {
      const v = s.demand[z] || 0;
      const bar = document.querySelector(`.rci [data-z="${z}"] i`);
      if (bar) {
        bar.style.height = `${Math.min(1, Math.abs(v)) * 100}%`;
        bar.classList.toggle('neg', v < 0);
      }
    }
  }
}

// ---------- モバイルボトムシート & 動的レイアウト計測 ----------
const mobileMQ = window.matchMedia('(max-width: 820px)');
const isMobile = () => mobileMQ.matches;
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

function setSheetOpen(open) {
  const next = !!open && isMobile();
  document.body.classList.toggle('sheet-open', next);
  $('sheetToggle')?.setAttribute('aria-expanded', String(next));
}

function updateSheetSummary() {
  const el = $('sheetSummary');
  if (!el) return;
  const heading = $('info')?.querySelector('h3')?.textContent?.trim();
  el.textContent = heading || '詳細・情報';
}

function syncLayoutMetrics() {
  const root = document.documentElement;
  if (isMobile()) {
    const topH = Math.ceil($('top')?.getBoundingClientRect().height || 76);
    const sideH = Math.ceil($('side')?.getBoundingClientRect().height || 96);
    root.style.setProperty('--top', `${topH}px`);
    root.style.setProperty('--sheet-h', `${sideH}px`);
  } else {
    root.style.removeProperty('--top');
    root.style.removeProperty('--sheet-h');
    document.body.classList.remove('sheet-open');
    $('sheetToggle')?.setAttribute('aria-expanded', 'false');
  }
}

$('sheetToggle')?.addEventListener('click', () => {
  setSheetOpen(!document.body.classList.contains('sheet-open'));
});

if (typeof ResizeObserver !== 'undefined') {
  const ro = new ResizeObserver(syncLayoutMetrics);
  if ($('top')) ro.observe($('top'));
  if ($('side')) ro.observe($('side'));
}
mobileMQ.addEventListener('change', () => {
  syncLayoutMetrics();
  setTimeout(() => map.resize(), 50);
});
window.addEventListener('resize', syncLayoutMetrics);
syncLayoutMetrics();

// ---------- インスペクタ ----------
let selected = null;
function refreshInfo() {
  renderInspector({
    el: $('info'),
    game,
    selected,
    formatYen: yen,
    formatPeople: people,
    onClearSelection: () => {
      selected = null;
      refreshInfo();
    },
  });
  updateSheetSummary();
}

$('info').addEventListener('click', (e) => {
  if (e.target.closest('[data-back]')) {
    selected = null;
    refreshInfo();
    return;
  }
  const li = e.target.closest('[data-node]');
  if (!li || !game) return;
  const n = game.world.graph.getNode(li.dataset.node);
  if (!n) return;
  selected = { kind: 'node', id: n.id };
  map.easeTo({ center: n.ll, zoom: Math.max(map.getZoom(), 12.5) });
  if (isMobile()) setSheetOpen(false);
  refreshInfo();
});

// ---------- ツール連携 ----------
const HINTS = {
  view: 'セル・建物・駅・路線・港湾・空港をタップ/クリックで詳細表示。2本指ドラッグまたは右ドラッグで回転・傾き、T で2.5D/2D切替。',
  road: 'タップ/クリックごとに骨格道路を敷設します。既存路線に繋ぐと自動で分岐・結合。下の「敷設を終了」または右クリック/Escで終了。',
  rail: 'タップ/クリックごとに鉄道・新幹線を敷設します。曲線半径が緩いほど最高速度が上がります。「敷設を終了」またはEscで終了。',
  facility: '在来線に鉄道駅、新幹線に新幹線駅、高速道路に高速ICを配置します。',
  hub: '海岸沿いに港湾、平坦な陸地に空港を配置します。',
  zone: 'ドラッグで日本式用途地域を指定します（2本指/中ボタンドラッグで地図移動）。',
  building: '平坦な陸地をタップ/クリックして特別建物を建設します。',
  remove: '路線・駅・IC・港湾・空港・特別建物をタップ/クリックして撤去します。初期ゲートウェイは撤去できません。',
};

const tools = createToolController({
  map,
  maplibregl,
  getGame: () => game,
  formatYen: yen,
  log,
  onInspect: async (target) => {
    selected = target;
    if (target?.kind === 'point') {
      await ensureAround(target.ll[0], target.ll[1], 1);
    }
    refreshInfo();
    if (isMobile()) setSheetOpen(!!target);
  },
  onChanged: ({ mesh, graph, buildings, top, info }) => {
    if (game) recomputeDerivedState(game);
    if (mesh) refreshMesh();
    if (graph) refreshGraph();
    if (buildings) refreshBuildings();
    if (top) refreshTop();
    if (info) refreshInfo();
    if (dashboard.isOpen()) dashboard.render();
    save();
  },
  onUIUpdate: () => refreshToolUI(),
});

function refreshToolUI() {
  const t = tools.getTool();
  const opt = tools.getOpt();
  document.querySelectorAll('.tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  document.querySelectorAll('.seg button[data-v]').forEach((b) => {
    const key = b.parentElement.dataset.opt;
    b.classList.toggle('on', opt[key] === b.dataset.v);
  });
  $('roadOpts').hidden = t !== 'road';
  $('railOpts').hidden = t !== 'rail';
  $('facilityOpts').hidden = t !== 'facility';
  $('hubOpts').hidden = t !== 'hub';
  $('zoneOpts').hidden = t !== 'zone';
  if ($('buildingOpts')) $('buildingOpts').hidden = t !== 'building';
  document.querySelector('#side .opts')?.classList.toggle(
    'has-active-opt',
    t === 'road' || t === 'rail' || t === 'facility' || t === 'hub' || t === 'zone' || t === 'building'
  );

  // 特別建物カテゴリに応じて建物ボタンをフィルタ
  document.querySelectorAll('#buildingOpts [data-opt="building"] button').forEach((b) => {
    b.hidden = b.dataset.cat !== opt.bcat;
    const def = SPECIAL_BUILDINGS[b.dataset.v];
    if (def) b.title = `${def.name}：建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}`;
  });

  document.querySelectorAll('#zoneOpts [data-opt="zone"] button').forEach((b) => {
    const zDef = MESH_ZONES[b.dataset.v];
    if (zDef) b.title = `${zDef.name}（容積率${zDef.far}%・高さ${zDef.maxHeightM}m）`;
  });

  document.querySelectorAll('#facilityOpts button[data-v], #hubOpts button[data-v]').forEach((b) => {
    const def = INFRA_NODES[b.dataset.v];
    if (def) b.title = `${yen(def.cost)}・維持費 年${yen(def.upkeep)}`;
  });
  document.querySelectorAll('#roadOpts [data-opt="road"] button, #railOpts [data-opt="rail"] button').forEach((b) => {
    const def = INFRA_EDGES[b.dataset.v];
    if (def) b.title = `${yen(def.perKm)}/km・上限 ${def.maxSpeedKmh}km/h`;
  });

  setZoningHighlight(map, t === 'zone');
  let hintText = HINTS[t] || '';
  if (t === 'building') {
    const def = SPECIAL_BUILDINGS[opt.building];
    if (def) hintText = `${def.name}（建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}）：${def.desc}`;
  } else if (t === 'zone') {
    const zDef = MESH_ZONES[opt.zone];
    if (zDef) hintText = `${zDef.name}（容積率${zDef.far}%・高さ${zDef.maxHeightM}m）：${zDef.note}。2本指/中ボタンドラッグで移動。`;
  }
  $('toolHint').textContent = hintText;
  const noUndo = !tools.canUndo();
  const noRedo = !tools.canRedo();
  $('undoBtn').disabled = noUndo;
  $('redoBtn').disabled = noRedo;
  if ($('mUndoBtn')) $('mUndoBtn').disabled = noUndo;
  if ($('mRedoBtn')) $('mRedoBtn').disabled = noRedo;
  if ($('chainFinishBtn')) $('chainFinishBtn').hidden = !tools.isChaining();
  if (isMobile() || isTouch()) syncLayoutMetrics();
}

document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('click', () => {
  tools.setTool(b.dataset.tool);
  if (isMobile() && b.dataset.tool !== 'view') setSheetOpen(false);
}));
document.querySelectorAll('.seg').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b || b.disabled) return;
  tools.setOption(g.dataset.opt, b.dataset.v);
}));
$('undoBtn').addEventListener('click', () => tools.undo());
$('redoBtn').addEventListener('click', () => tools.redo());
$('mUndoBtn')?.addEventListener('click', () => tools.undo());
$('mRedoBtn')?.addEventListener('click', () => tools.redo());
$('chainFinishBtn')?.addEventListener('click', () => tools.endChain());

function refreshAll() {
  refreshMesh();
  refreshGraph();
  refreshBuildings();
  refreshTop();
  refreshToolUI();
  refreshInfo();
  syncLayoutMetrics();
}

// ---------- GIS オーバーレイ ----------
let activeOverlay = 'normal';
function initOverlayUI() {
  const bar = $('overlayBar');
  if (!bar) return;
  bar.innerHTML = OVERLAY_MODES.map((m) =>
    `<button data-overlay="${m.id}" class="${m.id === activeOverlay ? 'on' : ''}">${m.label}</button>`
  ).join('');
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-overlay]');
    if (b) selectOverlay(b.dataset.overlay);
  });
  renderOverlayLegend();
}

function renderOverlayLegend() {
  const el = $('overlayLegend');
  if (!el) return;
  const def = OVERLAY_MODES.find((m) => m.id === activeOverlay);
  if (!def || def.id === 'normal') { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<div class="lg-title">${def.legendTitle}</div>
    <div class="lg-bar" style="background:${def.gradient}"></div>
    <div class="lg-scale"><span>${def.minLabel}</span><span>${def.maxLabel}</span></div>`;
}

function selectOverlay(modeId) {
  activeOverlay = modeId;
  document.querySelectorAll('#overlayBar button').forEach((b) => b.classList.toggle('on', b.dataset.overlay === modeId));
  renderOverlayLegend();
  setOverlayMode(map, modeId);
}
initOverlayUI();

// ---------- 2.5D / 2D 視点切替 ----------
function syncTiltBtn() {
  const btn = $('tiltBtn');
  if (!btn) return;
  const is3d = map.getPitch() >= 8;
  btn.classList.toggle('on', is3d);
  btn.textContent = is3d ? '2.5D' : '2D';
}
function toggleTiltView() {
  const is3d = map.getPitch() >= 8;
  if (is3d) {
    map.easeTo({ pitch: 0, bearing: 0, duration: 380 });
  } else {
    map.easeTo({ pitch: 46, duration: 380 });
  }
}
$('tiltBtn')?.addEventListener('click', toggleTiltView);
map.on('pitch', syncTiltBtn);
syncTiltBtn();

// ---------- 統計ダッシュボード ----------
const dashboard = createDashboardController({
  containerEl: $('dashboard'),
  toggleBtnEl: $('statsBtn'),
  getGame: () => game,
  formatYen: yen,
  formatPeople: people,
  onFocusLocation: (ll, kind, id) => {
    map.easeTo({ center: ll, zoom: Math.max(map.getZoom(), kind === 'cell' ? 13.5 : 12.5) });
    if (kind === 'node' || kind === 'edge') {
      selected = { kind, id };
      refreshInfo();
    } else if (kind === 'cell') {
      const [gx, gy] = parseCellKey(id);
      selected = { kind: 'cell', gx, gy };
      refreshInfo();
    }
    if (isMobile()) setSheetOpen(false);
  },
});

// ---------- マップイベント ----------
map.on('load', async () => {
  initWorldLayers(map);
  setOverlayMode(map, activeOverlay);
  const saved = loadSaved();
  game = (saved && await restoreGame(saved)) || await createNewGame();
  setLoading(null);
  refreshAll();
  map.resize();
  setSpeed(1);
  requestAnimationFrame(animate);
});

map.on('moveend', async () => {
  const z = map.getZoom();
  if (game?.world?.mesh?.size) {
    updateLocalStreetsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets });
    updateBuildingsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings });
    lastBldLod = bldLodFor(z);
    lastStreetLod = streetLodFor(z);
  }
  if (game?.world?.buildings?.size) {
    updateSpecialBuildingsLayer(map, game.world.buildings, { zoom: z });
  }
  if (z < 9) return;
  const b = map.getBounds();
  await ensureTerrain({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() }, 60);
  game?.world?.mesh?.refreshAllTerrain();
});

map.on('zoom', () => {
  const z = map.getZoom();
  document.body.classList.toggle('hide-st-lbl', z < 10.5);
  if (game?.world?.buildings?.size) {
    updateSpecialBuildingsLayer(map, game.world.buildings, { zoom: z });
  }
  if (!game?.world?.mesh?.size) return;
  if ((z < 9.5) !== lastMeshMacro) {
    refreshMesh();
    return;
  }
  if (bldLodFor(z) !== lastBldLod) {
    lastBldLod = bldLodFor(z);
    updateBuildingsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings });
  }
  if (streetLodFor(z) !== lastStreetLod) {
    lastStreetLod = streetLodFor(z);
    updateLocalStreetsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets });
  }
});

// ---------- 時間進行 ----------
let speed = 0;
function setSpeed(s) {
  speed = s;
  document.querySelectorAll('#speed button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === s));
}
document.querySelectorAll('#speed button').forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))));
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea') || e.ctrlKey || e.metaKey) return;
  if (e.key === ' ') { setSpeed(speed ? 0 : 1); e.preventDefault(); }
  else if (e.key === 't' || e.key === 'T') {
    toggleTiltView();
  } else if (e.key === 'v' || e.key === 'V') {
    const idx = OVERLAY_MODES.findIndex((m) => m.id === activeOverlay);
    selectOverlay(OVERLAY_MODES[(idx + 1) % OVERLAY_MODES.length].id);
  } else if (e.key === 'd' || e.key === 'D') {
    dashboard.toggle();
  } else if (e.key === 'Escape' && dashboard.isOpen()) {
    dashboard.setOpen(false);
  }
});

const MONTH_MS = 1500;
let acc = 0;
let lastT = performance.now();

function stepMonthNow() {
  const y0 = yearOf();
  stepSimulation(game);
  if (yearOf() !== y0) save();
}

function animate(now) {
  const dt = Math.min(200, now - lastT);
  lastT = now;
  if (speed && game?.ready && !tools.isPainting()) {
    acc += dt * speed;
    let ticked = false;
    while (acc >= MONTH_MS) { acc -= MONTH_MS; stepMonthNow(); ticked = true; }
    if (ticked) {
      refreshTop();
      if (dashboard.isOpen()) dashboard.render();
      if (game.monthIndex % 2 === 0) {
        refreshMesh();
        refreshGraph();
        refreshInfo();
      } else {
        // 毎ターン自律街路の伸長を即反映（にょきにょき伸びる様子を滑らかに描画）
        updateLocalStreetsLayer(map, game.world.mesh, { zoom: map.getZoom(), streets: game.world.streets });
      }
    }
  }
  requestAnimationFrame(animate);
}

// ---------- リセット ----------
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
  for (const m of labelMarkers.values()) m.remove();
  labelMarkers.clear();
  tools.clearHistory();
  dashboard.setOpen(false);
  selected = null;
  game = await createNewGame();
  setLoading(null);
  map.easeTo({ ...ACTIVE_REGION.initialCamera, pitch: 36, bearing: 0 });
  refreshAll();
  setSpeed(1);
});

window.addEventListener('beforeunload', save);
