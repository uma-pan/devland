// devland エントリーポイント：地図・ツール・描画・インスペクタ・ゲームループの結線
import { registerBasemap, BASE_SOURCES, BASE_LAYERS } from './basemap.js';
import { setRefLat } from './geo.js';
import { sampleTerrain, ensureAround, ensurePath, ensureTerrain } from './terrain.js';
import { getRegion, DEFAULT_REGION_ID } from './config/regions.js';
import { START_YEAR, INFRA_EDGES, INFRA_NODES, MESH_ZONES } from './config/constants.js';
import {
  SAVE_KEY,
  createGameState,
  serializeGame,
  deserializeGame,
  computeBasicStats,
} from './model/world.js';
import { llToGrid, parseCellKey, totalJobs } from './model/grid.js';
import { stepSimulation } from './sim/step.js';
import { OVERLAY_MODES, initWorldLayers, setOverlayMode, updateMeshLayer, updateLocalStreetsLayer, updateGraphLayers } from './view/mapLayers.js';
import { createToolController } from './view/tools.js';
import { createDashboardController } from './view/dashboard.js';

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
const pct = (x) => Math.round(x * 100) + '%';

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

// ---------- ゲーム状態・永続化 ----------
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
  setLoading('地形を読み込んでいます…');
  const jobs = [];
  for (const e of g.world.graph.edges.values()) jobs.push(ensurePath(e.path, 0.3));
  for (const n of g.world.graph.nodes.values()) {
    if (INFRA_NODES[n.kind].isFacility) jobs.push(ensureAround(n.ll[0], n.ll[1], 2));
  }
  await Promise.all(jobs);
  g.world.mesh.refreshAllTerrain();
  g.stats = computeBasicStats(g.world);
  g.ready = true;
  return g;
}

async function createNewGame(region = ACTIVE_REGION) {
  const g = createGameState(region);
  setLoading('初期ゲートウェイを用意しています…');
  await Promise.all(region.gateways.map((gw) => ensureAround(gw.lon, gw.lat, 3)));
  g.stats = computeBasicStats(g.world);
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
  minZoom: 6,
  maxZoom: 17,
  maxBounds: [[B.west - 1, B.south - 0.8], [B.east + 1, B.north + 0.8]],
  doubleClickZoom: false,
  boxZoom: false,
  attributionControl: { compact: true },
});
window.__map = map;
window.__dbg = () => game;
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

// ---------- 描画 ----------
let lastMeshMacro = null;
function refreshMesh() {
  if (!game?.world?.mesh) return;
  const z = map.getZoom();
  lastMeshMacro = z < 9.5;
  updateMeshLayer(map, game.world.mesh, { zoom: z });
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
    m.getElement().className = `lbl ${it.cls}`;
    m.getElement().textContent = it.text;
    m.setLngLat(it.ll);
  }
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
    $('income').textContent = `年 ${net >= 0 ? '+' : ''}${yen(net)}（維持費 ${yen(s.upkeep)}）`;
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

// ---------- インスペクタ ----------
let selected = null;
function refreshInfo() {
  if (!game) return;
  const el = $('info');
  const s = game.stats;
  const g = game.world.graph;
  const mesh = game.world.mesh;
  const region = getRegion(game.regionId);

  if (!selected) {
    let roadKm = 0, railKm = 0;
    for (const e of g.edges.values()) {
      if (e.mode === 'road') roadKm += e.lengthKm;
      else if (e.mode === 'rail') railKm += e.lengthKm;
    }
    const hubs = [...g.nodes.values()].filter((n) => n.kind === 'port' || n.kind === 'airport');
    el.innerHTML = `<h3>${region.name}</h3><dl>
      <dt>人口</dt><dd>${people(s.pop)}</dd>
      <dt>従業者</dt><dd>${people(s.jobs)}</dd>
      <dt>道路骨格</dt><dd>${roadKm.toFixed(1)} km</dd>
      <dt>鉄道骨格</dt><dd>${railKm.toFixed(1)} km</dd>
      <dt>ゾーニング</dt><dd>${mesh.size.toLocaleString()} セル</dd>
      </dl><p class="muted small" style="margin:10px 0 4px">広域拠点（港湾・空港）</p>
      <ol class="rank">${hubs.map((h) => `<li data-node="${h.id}"><span>${h.name}</span><b>${INFRA_NODES[h.kind].name}</b></li>`).join('')}</ol>
      <p class="muted small">骨格インフラ（幹線・高速・鉄道・新幹線）を引き、250mメッシュにゾーニングして国土を開発します。</p>`;
    return;
  }

  const backBtn = `<button class="ghost" data-back="1">← ${region.name}全体へ戻る</button>`;

  if (selected.kind === 'node') {
    const n = g.getNode(selected.id);
    if (!n) { selected = null; refreshInfo(); return; }
    const def = INFRA_NODES[n.kind];
    const deg = g.degree(n.id);
    const transfers = g.getTransferLinks().filter((l) => l.from === n.id || l.to === n.id).length;
    el.innerHTML = `<h3>${n.name || def.name}</h3><dl>
      <dt>種別</dt><dd>${n.fixed ? '初期ゲートウェイ' : def.name}</dd>
      <dt>処理容量</dt><dd>${people(n.capacity)}/日</dd>
      <dt>接続路線</dt><dd>${deg} 本（乗換 ${transfers}）</dd>
      <dt>年間維持費</dt><dd>${yen(n.upkeep)}</dd>
      </dl>${n.description ? `<p class="muted small">${n.description}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'cell') {
    const cell = mesh.get(selected.gx, selected.gy);
    if (!cell) { selected = null; refreshInfo(); return; }
    const zDef = cell.zone ? MESH_ZONES[cell.zone] : null;
    const t = cell.terrain;
    el.innerHTML = `<h3>${zDef ? zDef.name : '未指定セル'}（250m）</h3><dl>
      <dt>開発度</dt><dd>${pct(cell.dev)}</dd>
      <dt>地価</dt><dd>${cell.landValue ? `${Math.round(cell.landValue / 10000).toLocaleString()}万円/m²` : '—'}</dd>
      <dt>夜間人口</dt><dd>${people(cell.pop)}</dd>
      <dt>従業者</dt><dd>${people(totalJobs(cell))}</dd>
      <dt>到達性(職/商/物)</dt><dd>${pct(cell.access.job)} / ${pct(cell.access.market)} / ${pct(cell.access.freight)}</dd>
      <dt>標高 / 傾斜</dt><dd>${t && !t.isWater ? `${t.elev.toFixed(0)}m / ${(t.slope * 100).toFixed(1)}%` : '—'}</dd>
      <dt>水辺 / 適性</dt><dd>${t ? `${pct(t.waterfront)} / ${pct(t.buildable)}` : '読込中'}</dd>
      </dl>${backBtn}`;
    return;
  }

  if (selected.kind === 'point') {
    const [lon, lat] = selected.ll;
    const [gx, gy] = llToGrid(lon, lat);
    const cell = mesh.get(gx, gy);
    if (cell) { selected = { kind: 'cell', gx, gy }; refreshInfo(); return; }
    const t = sampleTerrain(lon, lat);
    if (!t) {
      el.innerHTML = `<h3>地形データ読込中</h3><p class="muted small">拡大すると標高・傾斜・開発適性を確認できます。</p>${backBtn}`;
      return;
    }
    el.innerHTML = `<h3>${t.isWater ? '水域' : '未開発地'}（250mセル）</h3><dl>
      <dt>標高</dt><dd>${t.isWater ? '海・水域' : `${t.elev.toFixed(1)} m`}</dd>
      <dt>傾斜</dt><dd>${t.isWater ? '—' : `${(t.slope * 100).toFixed(1)} %`}</dd>
      <dt>水辺近接</dt><dd>${pct(t.waterfront)}</dd>
      <dt>開発適性</dt><dd>${pct(t.buildable)}</dd>
      </dl><p class="muted small">${t.isWater ? '水域にはゾーニングできません。' : (t.buildable > 0 ? 'ゾーニングツール（5）で用途を指定できます。' : '急傾斜または高標高のため開発不可です。')}</p>${backBtn}`;
  }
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
  map.easeTo({ center: n.ll, zoom: Math.max(map.getZoom(), 11.5) });
  refreshInfo();
});

// ---------- ツール連携 ----------
const HINTS = {
  view: 'セル・駅・港湾・空港・地形をクリックすると詳細を確認できます。',
  road: 'クリックごとに骨格道路を敷設します。既存路線に繋ぐと自動で分岐・結合します。Q で曲線/直線切替、Shift で直線ロック、Esc/右クリックで終了。',
  rail: 'クリックごとに鉄道・新幹線を敷設します。曲線半径が緩いほど最高速度が上がります。Q で曲線/直線切替、Shift で直線ロック。',
  facility: '在来線に鉄道駅、新幹線に新幹線駅、高速道路に高速ICを配置します。',
  hub: '海岸沿いに港湾、平坦な陸地に空港を配置します。',
  zone: 'ドラッグで250mメッシュに用途を塗ります（R/C/O/I/A/X キーで用途切替）。水域や急斜面は自動で除外されます。',
  remove: '路線や施設ノード（駅・IC・港湾・空港）をクリックして撤去します。初期ゲートウェイは撤去できません。',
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
  },
  onChanged: ({ mesh, graph, top, info }) => {
    if (game) game.stats = computeBasicStats(game.world, game.stats);
    if (mesh) refreshMesh();
    if (graph) refreshGraph();
    if (top) refreshTop();
    if (info) refreshInfo();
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

  document.querySelectorAll('#facilityOpts button[data-v], #hubOpts button[data-v]').forEach((b) => {
    const def = INFRA_NODES[b.dataset.v];
    if (def) b.title = `${yen(def.cost)}・維持費 年${yen(def.upkeep)}`;
  });
  document.querySelectorAll('#roadOpts [data-opt="road"] button, #railOpts [data-opt="rail"] button').forEach((b) => {
    const def = INFRA_EDGES[b.dataset.v];
    if (def) b.title = `${yen(def.perKm)}/km・上限 ${def.maxSpeedKmh}km/h`;
  });

  $('toolHint').textContent = HINTS[t] || '';
  $('undoBtn').disabled = !tools.canUndo();
  $('redoBtn').disabled = !tools.canRedo();
}

document.querySelectorAll('.tools button').forEach((b) => b.addEventListener('click', () => tools.setTool(b.dataset.tool)));
document.querySelectorAll('.seg').forEach((g) => g.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b || b.disabled) return;
  tools.setOption(g.dataset.opt, b.dataset.v);
}));
$('undoBtn').addEventListener('click', () => tools.undo());
$('redoBtn').addEventListener('click', () => tools.redo());

function refreshAll() {
  refreshMesh();
  refreshGraph();
  refreshTop();
  refreshToolUI();
  refreshInfo();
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

// ---------- マップイベント ----------
map.on('load', async () => {
  initWorldLayers(map);
  setOverlayMode(map, activeOverlay);
  const saved = loadSaved();
  game = (saved && await restoreGame(saved)) || await createNewGame();
  setLoading(null);
  refreshAll();
  setSpeed(1);
  requestAnimationFrame(animate);
});

map.on('moveend', async () => {
  const z = map.getZoom();
  if (game?.world?.mesh?.size) updateLocalStreetsLayer(map, game.world.mesh, { zoom: z });
  if (z < 9) return;
  const b = map.getBounds();
  await ensureTerrain({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() }, 60);
  game?.world?.mesh?.refreshAllTerrain();
});

map.on('zoom', () => {
  const z = map.getZoom();
  document.body.classList.toggle('hide-st-lbl', z < 10.5);
  if (game?.world?.mesh?.size && (z < 9.5) !== lastMeshMacro) refreshMesh();
});

// ---------- 統計ダッシュボード ----------
const dashboard = createDashboardController({
  containerEl: $('dashboard'),
  toggleBtnEl: $('statsBtn'),
  getGame: () => game,
  formatYen: yen,
  formatPeople: people,
  onFocusLocation: (ll, kind, id) => {
    map.easeTo({ center: ll, zoom: Math.max(map.getZoom(), kind === 'cell' ? 13 : 11.5) });
    if (kind === 'node') { selected = { kind: 'node', id }; refreshInfo(); }
    else if (kind === 'cell') {
      const [gx, gy] = parseCellKey(id);
      selected = { kind: 'cell', gx, gy };
      refreshInfo();
    }
  },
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
  else if (e.key === 'v' || e.key === 'V') {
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
  selected = null;
  game = await createNewGame();
  setLoading(null);
  map.easeTo(ACTIVE_REGION.initialCamera);
  refreshAll();
  setSpeed(1);
});

window.addEventListener('beforeunload', save);
