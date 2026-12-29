// devland エントリーポイント：地図・ツール・GISオーバーレイ・統計ダッシュボード・インスペクタの結線
import { PLANT_COST, FLATTEN_BASE_COST } from './model/landMods.js';
import { registerBasemap, BASE_SOURCES, BASE_LAYERS } from './basemap.js';
import { setRefLat } from './geo.js';
import { ensureAround, ensurePath, ensureTerrain } from './terrain.js';
import { getRegion, DEFAULT_REGION_ID, REGIONS, REGION_IDS, JAPAN_AREAS, JAPAN_AREA_IDS } from './config/regions.js';
import { START_YEAR, INFRA_EDGES, INFRA_NODES, INFRA_GRADES, INFRA_GRADE_KEYS, MESH_ZONES, ROAD_EDGE_KINDS, RAIL_EDGE_KINDS, INFRA_LEVELS, resolveEdgeLevel, levelLabel } from './config/constants.js';
import { BUILDING_CATEGORIES, SPECIAL_BUILDINGS, SPECIAL_BUILDING_LIST } from './config/buildings.js';
import { resolveEdgeGrade } from './model/cost.js';
import {
  SAVE_KEY,
  createGameState,
  serializeGame,
  deserializeGame,
} from './model/world.js';
import { parseCellKey, gridCenterLL } from './model/grid.js';
import { DISTRICT_POLICIES } from './model/districts.js';
import { stepSimulation, recomputeDerivedState, recomputeLightDerivedState, createDerivedRecomputeStepper, createSimRunner } from './sim/step.js';
import { populateModernJapan, modernTerrainTargets } from './model/modernPreset.js';
import { loadModernJapanData } from './model/modernData.js';
import { settleFleet } from './model/fleet.js';
import { UTILITY_TYPES } from './model/utilities.js';
import { STOCKS } from './config/rollingStock.js';
import {
  OVERLAY_MODES,
  REF_STATION_LAYERS,
  initWorldLayers,
  setOverlayMode,
  setZoningHighlight,
  setRefGuideMode,
  updateMeshLayer,
  updateMeshCellsOnly,
  meshLodForZoom,
  updateLocalStreetsLayer,
  updateBuildingsLayer,
  updateSpecialBuildingsLayer,
  updateBuildingAccessMarkers,
  updateGraphLayers,
  updateDistrictLayer,
  updateLandModLayer,
  setDistrictEmphasis,
  syncBuildingDimensionMode,
  setPaintHook,
  getOverlayMode,
  isZoningHighlight,
} from './view/mapLayers.js';
import { idbWrite, idbRead, idbDelete } from './model/storage.js';
import { createDayNight, DAYNIGHT_MODE_LABEL } from './view/dayNight.js';
import { suggestRoute, sanitizeAirRoutes } from './model/airRoutes.js';
import { createToolController } from './view/tools.js';
import { createDashboardController } from './view/dashboard.js';
import { renderInspector, syncUpgradeFormUI, readUpgradeFormSpec } from './view/inspector.js';
import { createGovPanelController } from './view/govPanel.js';
import { createCeremonyController } from './view/ceremony.js';
import { createVehicleLayer } from './view/vehicles.js';
import { createAudio } from './view/audio.js';
import { rankSections } from './sim/finance.js';
import { SELECT_FILTER_KEYS } from './model/selection.js';
import { PARALLEL_SPACING } from './model/parallel.js';
import { createTransitLayer } from './view/transitLayer.js';
import { createLineEditor } from './view/lineEditor.js';
import { createChirper } from './view/chirper.js';
import { createTutorial } from './view/tutorial.js';
import { createDemandLayer } from './view/demandLayer.js';
import { createStationODLayer, setODDir } from './view/stationOD.js';
import { createInspectHighlightLayer } from './view/inspectHighlight.js';
import { createSaveMenu } from './view/saveMenu.js';
import { createYearReport } from './view/yearReport.js';
import { createFarePops } from './view/farePops.js';
import { createTimelapseController } from './view/timelapse.js';
import { createShareController } from './view/share.js';
import { createLayerFilter } from './view/layerFilter.js';
import { DIFFICULTIES, DIFFICULTY_KEYS, DEFAULT_DIFFICULTY, refillSandboxMoney } from './config/progression.js';
import { lockedBy, currentMilestone, nextMilestone } from './sim/progress.js';
import { recordSnapshot } from './sim/timelapse.js';

// 遊ぶ地域（全国対応）：前回のセーブの地域（初回は日本全国）ではじめる
const LAST_REGION_KEY = 'devland.lastRegion';
let ACTIVE_REGION = getRegion((() => {
  try {
    return localStorage.getItem(LAST_REGION_KEY) || JSON.parse(localStorage.getItem(SAVE_KEY) || 'null')?.regionId || 'japan';
  } catch { return 'japan'; }
})());
const $ = (id) => document.getElementById(id);
setRefLat(ACTIVE_REGION.refLat);
function applyRegion(region, { moveCamera = false } = {}) {
  ACTIVE_REGION = region;
  setRefLat(region.refLat);
  try { localStorage.setItem(LAST_REGION_KEY, region.id); } catch (e) { /* なし */ }
  syncRegionJumpBar(region);
  if (typeof map === 'undefined' || !map) return;
  const b = region.bounds;
  map.setMaxBounds([[b.west - 1, b.south - 0.8], [b.east + 1, b.north + 0.8]]);
  if (moveCamera) map.jumpTo({ ...region.initialCamera, pitch: 0, bearing: 0 });
}

let activeJumpArea = 'all';
let regionMenuOpen = false;
function setRegionMenuOpen(next) {
  const bar = $('regionJumpBar');
  const btn = $('regionMenuBtn');
  regionMenuOpen = !!next && !!ACTIVE_REGION?.nationwide;
  if (bar) bar.hidden = !regionMenuOpen;
  if (btn) {
    btn.classList.toggle('on', regionMenuOpen);
    btn.setAttribute('aria-expanded', String(regionMenuOpen));
  }
}
$('regionMenuBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setRegionMenuOpen(!regionMenuOpen);
});
document.addEventListener('click', (e) => {
  if (!regionMenuOpen) return;
  if ($('regionJumpBar')?.contains(e.target) || $('regionMenuBtn')?.contains(e.target)) return;
  setRegionMenuOpen(false);
});
function syncRegionJumpBar(region = ACTIVE_REGION) {
  const bar = $('regionJumpBar');
  const btn = $('regionMenuBtn');
  if (!bar) return;
  const isNationwide = !!region?.nationwide;
  if (btn) btn.hidden = !isNationwide;
  if (!isNationwide) setRegionMenuOpen(false);
  else bar.hidden = !regionMenuOpen;
  if (!isNationwide) return;
  if (!bar.dataset.init) {
    bar.dataset.init = '1';
    bar.innerHTML = `<button type="button" data-jump-area="all" class="on" title="日本全国を俯瞰">🗾 全国</button>` +
      JAPAN_AREA_IDS.map((aid) => `<button type="button" data-jump-area="${aid}" title="${JAPAN_AREAS[aid].name}エリアへ移動">${JAPAN_AREAS[aid].name}</button>`).join('');
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-jump-area]');
      if (!b || typeof map === 'undefined' || !map) return;
      const aid = b.dataset.jumpArea;
      activeJumpArea = aid;
      bar.querySelectorAll('[data-jump-area]').forEach((x) => x.classList.toggle('on', x.dataset.jumpArea === aid));
      if (aid === 'all') {
        const cam = REGIONS.japan.initialCamera;
        map.easeTo({ center: cam.center, zoom: cam.zoom, pitch: map.getPitch() >= 8 ? 46 : 0, bearing: 0, duration: 650 });
      } else {
        const area = JAPAN_AREAS[aid];
        if (area) map.easeTo({ center: area.center, zoom: area.zoom, duration: 650 });
      }
      setRegionMenuOpen(false);
    });
  }
  bar.querySelectorAll('[data-jump-area]').forEach((b) => b.classList.toggle('on', b.dataset.jumpArea === activeJumpArea));
}

// ---------- 書式 ----------
function yen(v) {
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  if (a >= 1e12) return sign + (a / 1e12).toFixed(a >= 1e14 ? 0 : 2) + '兆円';
  if (a >= 1e8) return sign + (a / 1e8).toFixed(a >= 1e10 ? 0 : 1) + '億円';
  if (a >= 1e4) return sign + (a / 1e4).toFixed(a >= 1e6 ? 0 : 1) + '万円';
  return sign + Math.round(a).toLocaleString() + '円';
}
function people(v) {
  if (v >= 1e8) return (v / 1e8).toFixed(2) + '億人';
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

// ---------- ゲーム状態・永続化 (v5: IndexedDB + gzip) ----------
let game = null;
const yearOf = () => START_YEAR + Math.floor(game.monthIndex / 12);

let saveTimer = null;
let saveBusy = false;
async function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!game?.ready || saveBusy) return;
  saveBusy = true;
  try {
    const snap = serializeGame(game);
    try { localStorage.setItem(LAST_REGION_KEY, game.regionId || ACTIVE_REGION.id); } catch (e) { /* なし */ }
    const r = await idbWrite(SAVE_KEY, snap);
    if (r?.ok && r.backend === 'indexedDB') {
      try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* なし */ }
    }
  } catch (e) { /* 保存できない環境 */ }
  finally { saveBusy = false; }
}

function scheduleSave() {
  if (!game?.ready) return;
  if (saveTimer) clearTimeout(saveTimer);
  const delay = (game.world?.mesh?.size || 0) >= 40000 ? 4500 : 1400;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (tools?.isPainting?.() || isWasdPanning || map?.isMoving?.()) {
      scheduleSave();
      return;
    }
    saveNow();
  }, delay);
}

async function loadSaved() {
  try {
    return await idbRead(SAVE_KEY);
  } catch (e) {
    return null;
  }
}

async function restoreGame(data) {
  // セーブの地域の座標系に合わせてから復元する
  if (data && typeof data === 'object') applyRegion(getRegion(data.regionId || DEFAULT_REGION_ID), { moveCamera: !!game });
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

async function createNewGame(region = ACTIVE_REGION, difficulty = DEFAULT_DIFFICULTY, { startMode = 'blank' } = {}) {
  applyRegion(region, { moveCamera: true });
  const g = createGameState(region, { difficulty });
  if (startMode === 'modern') {
    setLoading('現代の日本（実土地利用・鉄道・高速・1〜2桁国道）を読み込んでいます…');
    const targets = modernTerrainTargets(region).slice(0, region.nationwide ? 16 : 12);
    const [realData] = await Promise.all([
      loadModernJapanData().catch((e) => { console.warn('modernData load failed, using fallback', e); log(`⚠️ 実データ読込失敗: ${e?.message || e}`); return null; }),
      ...region.gateways.map((gw) => ensureAround(gw.lon, gw.lat, 3)),
      ...targets.map((t) => ensureAround(t.lon, t.lat, t.km)),
    ]);
    setLoading('全国の新幹線・在来線・高速道路・1〜2桁国道・全市街地を構築しています…');
    populateModernJapan(g, region, { sampleTerrain: true, realData });
    g.world.mesh.refreshAllTerrain();
    g.world.mesh.pruneUnbuildable();
    recomputeDerivedState(g, { calibrateEquilibrium: true });
    recordSnapshot(g, { force: true });
    g.ready = true;
    log(`🗾 現代の日本（2026年再現・${region.name}）で開始しました（人口 ${people(g.stats.pop)}・${g.world.transit.size}系統）`);
    return g;
  }
  setLoading('初期ゲートウェイを用意しています…');
  await Promise.all(region.gateways.map((gw) => ensureAround(gw.lon, gw.lat, 3)));
  recomputeDerivedState(g);
  recordSnapshot(g, { force: true });
  g.ready = true;
  return g;
}

// 新規ゲーム開始時の開始スタイル・地域・難易度選択（Promise で選択結果を返す）
let chosenRegionId = null;
let chosenStartMode = 'blank';
function chooseDifficulty() {
  const el = $('newGameModal');
  if (!el) return Promise.resolve(DEFAULT_DIFFICULTY);
  let regionId = ACTIVE_REGION.id;
  let startMode = chosenStartMode || 'blank';
  const regionHTML = () => REGION_IDS.map((id) => {
    const r = REGIONS[id];
    return `<button type="button" class="region-card${id === regionId ? ' on' : ''}" data-region="${id}"><b>${r.name}</b><small>${r.desc || ''}</small></button>`;
  }).join('');
  el.innerHTML = `<div class="dash-card newgame-card">
    <h2>新しい国土をはじめる</h2>
    <p class="muted small">白紙からの開拓、または今の日本（2026年再現）をベースにした再開発・延伸を選べます。</p>
    <h3 class="newgame-h">開始スタイル</h3>
    <div class="startmode-grid">
      <button type="button" class="region-card${startMode === 'blank' ? ' on' : ''}" data-start="blank">
        <b>🌱 白紙から開拓</b>
        <small>人口0・ゲートウェイ港のみの白紙のリアル地形から、ゼロから鉄道・道路・街を築きます。</small>
      </button>
      <button type="button" class="region-card${startMode === 'modern' ? ' on' : ''}" data-start="modern">
        <b>🗾 現代の日本（2026年再現）</b>
        <small>国土数値情報ベースで全国の全市街地（実用途地域・DID）・新幹線・在来線・私鉄・高速道路・1〜2桁国道の実線形を再現した状態から再開発します。</small>
      </button>
    </div>
    <h3 class="newgame-h">地域</h3>
    <div class="region-grid">${regionHTML()}</div>
    <h3 class="newgame-h">難易度</h3>
    <div class="diff-grid">${DIFFICULTY_KEYS.map((k) => {
      const d = DIFFICULTIES[k];
      return `<button type="button" class="diff-card${k === DEFAULT_DIFFICULTY ? ' rec' : ''}${d.infiniteMoney ? ' sandbox' : ''}" data-diff="${k}">
        <span class="diff-ico">${d.icon}</span><b>${d.name}</b>
        <span class="diff-money">${d.infiniteMoney ? '資金 ∞' : `初期資金 ${yen(d.startMoney)}`}</span>
        <small>${d.desc}</small>${k === DEFAULT_DIFFICULTY ? '<em>おすすめ</em>' : ''}
      </button>`;
    }).join('')}</div>
  </div>`;
  el.hidden = false;
  return new Promise((resolve) => {
    const onClick = (e) => {
      const sb = e.target.closest('[data-start]');
      if (sb) {
        startMode = sb.dataset.start;
        el.querySelectorAll('[data-start]').forEach((x) => x.classList.toggle('on', x.dataset.start === startMode));
        return;
      }
      const rb = e.target.closest('[data-region]');
      if (rb) {
        regionId = rb.dataset.region;
        el.querySelectorAll('[data-region]').forEach((x) => x.classList.toggle('on', x.dataset.region === regionId));
        return;
      }
      const b = e.target.closest('[data-diff]');
      if (!b) return;
      el.removeEventListener('click', onClick);
      el.hidden = true;
      chosenRegionId = regionId;
      chosenStartMode = startMode;
      resolve(b.dataset.diff);
    };
    el.addEventListener('click', onClick);
  });
}
const chosenRegion = () => getRegion(chosenRegionId || ACTIVE_REGION.id);

// ---------- 地図 ----------
registerBasemap(maplibregl);
const B = ACTIVE_REGION.bounds;
const map = new maplibregl.Map({
  container: 'map',
  style: { version: 8, sources: BASE_SOURCES, layers: BASE_LAYERS },
  center: ACTIVE_REGION.initialCamera.center,
  zoom: ACTIVE_REGION.initialCamera.zoom,
  pitch: 0,
  maxPitch: 65,
  minZoom: 4.2,
  maxZoom: 17,
  maxBounds: [[B.west - 1, B.south - 0.8], [B.east + 1, B.north + 0.8]],
  doubleClickZoom: false,
  boxZoom: false,
  keyboard: false,
  attributionControl: { compact: true },
});
window.__map = map;
window.__dbg = () => game;
map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ maxWidth: 108, unit: 'metric' }), 'bottom-left');
// デスクトップ幅で自動展開される著作権表示（<details open>）を既定で折りたたみ（ⓘクリックで展開・下部ツールピルとの重なり回避）
function collapseAttrib() {
  const attr = map.getContainer()?.querySelector('.maplibregl-ctrl-attrib');
  if (!attr) return;
  attr.removeAttribute('open');
  attr.classList.remove('maplibregl-compact-show');
}
collapseAttrib();
setTimeout(collapseAttrib, 0);

// ---------- 描画 ----------
let lastMeshLodId = null;
let lastBldLod = null;
let lastStreetLod = null;
const bldLodFor = (z) => (z >= 12.2 ? 'high' : z >= 10.2 ? 'mid' : 'none');
let activeOverlay = 'normal';
const streetLodFor = (z) => (z >= 11.3 ? 3 : z >= 10.4 ? 2 : 0);

function refreshMesh({ skipBuildings = false, forceStreets = true } = {}) {
  if (!game?.world?.mesh) return;
  updateLandModLayer(map, game.world);
  const z = map.getZoom();
  lastMeshLodId = meshLodForZoom(z).id;
  lastBldLod = bldLodFor(z);
  lastStreetLod = streetLodFor(z);
  updateMeshLayer(map, game.world.mesh, {
    zoom: z,
    streets: game.world.streets,
    buildings: game.world.buildings,
    graph: game.world.graph,
    skipBuildings,
    forceStreets,
  });
}
window.__refreshMesh = refreshMesh;

const labelMarkers = new Map(); // id -> { marker, text, cls, lon, lat }
function labelClassFor(kind) {
  if (kind === 'port') return 'port';
  if (kind === 'airport') return 'airport';
  if (kind === 'shinkansen_station') return 'shinkansen';
  if (kind === 'ic') return 'ic';
  return 'st';
}

let layerFilter = null;
let yearReport = null;

function refreshLabels() {
  if (!game) return;
  if (layerFilter && !layerFilter.isOn('labels')) {
    for (const [id, entry] of labelMarkers) { entry.marker.remove(); labelMarkers.delete(id); }
    return;
  }
  const z = map.getZoom();
  const b = map.getBounds();
  const padLon = (b.getEast() - b.getWest()) * 0.12;
  const padLat = (b.getNorth() - b.getSouth()) * 0.12;
  const w = b.getWest() - padLon, e = b.getEast() + padLon;
  const s = b.getSouth() - padLat, nLat = b.getNorth() + padLat;
  const cLon = (w + e) * 0.5, cLat = (s + nLat) * 0.5;
  const isHuge = game.world.graph.nodes.size > 150 || (game.world.buildings?.size || 0) > 80;
  const showMinor = z >= 9.6 || !isHuge;
  const showBuildings = z >= 10.6 || !isHuge;
  const maxMarkers = z < 7.2 ? 48 : z < 9.6 ? 70 : 95;

  const items = [];
  for (const nd of game.world.graph.nodes.values()) {
    if (!INFRA_NODES[nd.kind].isFacility || !nd.name) continue;
    if (layerFilter && !layerFilter.allowsNodeLabel(nd)) continue;
    const isMajor = nd.kind === 'port' || nd.kind === 'airport' || nd.kind === 'shinkansen_station';
    if (!isMajor && !showMinor) continue;
    const [lon, lat] = nd.ll;
    if (isHuge && (lon < w || lon > e || lat < s || lat > nLat)) continue;
    const prio = nd.kind === 'airport' || nd.kind === 'port' ? 0 : nd.kind === 'shinkansen_station' ? 1 : nd.kind === 'station' ? 2 : 3;
    const d2 = (lon - cLon) * (lon - cLon) + (lat - cLat) * (lat - cLat);
    items.push({ id: nd.id, ll: nd.ll, text: nd.name, cls: labelClassFor(nd.kind), prio, d2 });
  }
  if (game.world.buildings && (!layerFilter || layerFilter.allowsBuildingLabel()) && (showBuildings || z >= 8.2)) {
    for (const bld of game.world.buildings.all()) {
      const isHall = bld.kind === 'city_hall';
      if (!showBuildings && !isHall) continue;
      const [lon, lat] = bld.ll;
      if (isHuge && (lon < w || lon > e || lat < s || lat > nLat)) continue;
      const d2 = (lon - cLon) * (lon - cLon) + (lat - cLat) * (lat - cLat);
      items.push({ id: `b:${bld.id}`, ll: bld.ll, text: bld.name, cls: 'bld', prio: isHall ? 1.5 : 4, d2 });
    }
  }
  if (game.world.districts && game.world.districts.size > 0) {
    for (const d of game.world.districts.all()) {
      const ll = game.world.districts.centroidLL(d.id, gridCenterLL);
      if (!ll) continue;
      const [lon, lat] = ll;
      if (isHuge && (lon < w || lon > e || lat < s || lat > nLat)) continue;
      const d2 = (lon - cLon) * (lon - cLon) + (lat - cLat) * (lat - cLat);
      items.push({ id: `c:${d.id}`, cityKey: `D:${d.id}`, color: d.color, ll, text: `🏛️ ${d.name}`, cls: 'city', prio: 0.5, d2 });
    }
  }
  if (isHuge && items.length > maxMarkers) {
    items.sort((a, b2) => (a.prio - b2.prio) || (a.d2 - b2.d2));
    items.length = maxMarkers;
  }

  const alive = new Set();
  for (let i = 0; i < items.length; i++) alive.add(items[i].id);
  for (const [id, entry] of labelMarkers) {
    if (!alive.has(id)) { entry.marker.remove(); labelMarkers.delete(id); }
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let entry = labelMarkers.get(it.id);
    if (!entry) {
      const el = document.createElement('div');
      el.className = `lbl ${it.cls}`;
      el.textContent = it.text;
      if (it.cityKey) {
        el.style.setProperty('--city-col', it.color || '#2563eb');
        el.title = `${it.text}（クリックで市勢要覧・全国順位）`;
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          selected = { kind: 'city', key: it.cityKey };
          refreshInfo({ force: true });
          if (isMobile()) setSheetOpen(true);
        });
      }
      const marker = new maplibregl.Marker({ element: el, offset: it.cityKey ? [0, 0] : [0, 16] }).setLngLat(it.ll).addTo(map);
      labelMarkers.set(it.id, { marker, text: it.text, cls: it.cls, color: it.color, lon: it.ll[0], lat: it.ll[1] });
      continue;
    }
    const el = entry.marker.getElement();
    if (entry.cls !== it.cls) {
      el.className = `maplibregl-marker lbl ${it.cls}`;
      entry.cls = it.cls;
    }
    if (entry.text !== it.text) {
      el.textContent = it.text;
      entry.text = it.text;
    }
    if (it.cityKey && entry.color !== it.color) {
      el.style.setProperty('--city-col', it.color || '#2563eb');
      entry.color = it.color;
    }
    if (entry.lon !== it.ll[0] || entry.lat !== it.ll[1]) {
      entry.marker.setLngLat(it.ll);
      entry.lon = it.ll[0];
      entry.lat = it.ll[1];
    }
  }
}

// 現実の駅位置ガイド（国土地理院ベクトルタイル Anno vt_code=422 の駅名ラベル）
const refStationMarkers = new Map(); // key -> { marker, text, lon, lat }
let refStationTimer = null;
function clearRefStationMarkers() {
  if (!refStationMarkers.size) return;
  for (const entry of refStationMarkers.values()) entry.marker.remove();
  refStationMarkers.clear();
}

function refreshRefStationMarkers() {
  const showStations = lastRefGuideMode === 'rail' || lastRefGuideMode === 'rail_road' || lastRefGuideMode === 'stations';
  if (!showStations || map.getZoom() < 10.6) {
    clearRefStationMarkers();
    return;
  }
  const activeLayers = REF_STATION_LAYERS.filter((id) => map.getLayer?.(id) && map.getLayoutProperty?.(id, 'visibility') !== 'none');
  if (!activeLayers.length) {
    clearRefStationMarkers();
    return;
  }
  let feats = [];
  try {
    feats = map.queryRenderedFeatures({ layers: activeLayers });
  } catch (e) {
    feats = [];
  }
  const center = map.getCenter();
  const seen = new Map();
  for (let i = 0; i < feats.length; i++) {
    const f = feats[i];
    if (f.geometry?.type !== 'Point') continue;
    const coords = f.geometry.coordinates;
    const rawName = String(f.properties?.knj || f.properties?.vt_text || '').trim();
    if (!rawName) continue;
    const key = rawName;
    if (seen.has(key)) continue;
    const d2 = (coords[0] - center.lng) ** 2 + (coords[1] - center.lat) ** 2;
    seen.set(key, { id: key, name: rawName, ll: coords, d2 });
  }
  const list = [...seen.values()].sort((a, b) => a.d2 - b.d2).slice(0, 42);
  const alive = new Set(list.map((it) => it.id));
  for (const [id, entry] of refStationMarkers) {
    if (!alive.has(id)) {
      entry.marker.remove();
      refStationMarkers.delete(id);
    }
  }
  for (const it of list) {
    const existing = refStationMarkers.get(it.id);
    if (!existing) {
      const el = document.createElement('div');
      el.className = 'ref-st-lbl';
      el.textContent = it.name;
      const marker = new maplibregl.Marker({ element: el, offset: [0, -13] }).setLngLat(it.ll).addTo(map);
      refStationMarkers.set(it.id, { marker, text: it.name, lon: it.ll[0], lat: it.ll[1] });
    } else if (existing.lon !== it.ll[0] || existing.lat !== it.ll[1]) {
      existing.marker.setLngLat(it.ll);
      existing.lon = it.ll[0];
      existing.lat = it.ll[1];
    }
  }
}

function scheduleRefStationRefresh(delay = 140) {
  if (refStationTimer) clearTimeout(refStationTimer);
  refStationTimer = setTimeout(() => {
    refStationTimer = null;
    refreshRefStationMarkers();
  }, delay);
}

function refreshBuildings() {
  if (!game?.world?.buildings) return;
  updateSpecialBuildingsLayer(map, game.world.buildings);
  refreshBuildingAccess();
  refreshLabels();
}

// 特別建物の道路接続を判定し直して未接続マーカーを更新
function refreshBuildingAccess() {
  const b = game?.world?.buildings;
  if (!b) return;
  if (b.size) b.updateRoadAccess(game.world);
  updateBuildingAccessMarkers(map, b);
}

function refreshGraph({ force = true } = {}) {
  if (!game?.world?.graph) return;
  updateGraphLayers(map, game.world.graph, { force });
  if (activeOverlay === 'profit' || activeOverlay === 'ridership') renderOverlayLegend();
  refreshBuildingAccess();
  transitLayer.update(game.world);
  demandLayer.update(game.world);
  if (force) refreshLabels();
}

function refreshTop() {
  if (!game) return;
  $('date').textContent = `${yearOf()}年 ${(game.monthIndex % 12) + 1}月`;
  if (refillSandboxMoney(game)) {
    $('money').textContent = '∞ サンドボックス';
    $('money').classList.remove('minus');
  } else {
    $('money').textContent = yen(game.money);
    $('money').classList.toggle('minus', game.money < 0);
  }
  const s = game.stats;
  if (s) {
    const net = s.netIncome ?? (s.tax - s.upkeep);
    $('income').textContent = `年 ${net >= 0 ? '+' : ''}${yen(net)}（運賃 ${yen(s.transitRevenue || 0)}）`;
    $('income').classList.toggle('minus', net < 0);
    const sat = game.satisfaction?.overall ?? 0;
    const face = sat >= 0.8 ? '😄' : sat >= 0.65 ? '🙂' : sat >= 0.5 ? '😐' : sat >= 0.35 ? '😟' : '😡';
    if ($('happyBadge')) {
      $('happyBadge').textContent = `${face} ${Math.round(sat * 100)}%`;
      $('happyBadge').classList.toggle('minus', sat < 0.5);
    }
    const cur = currentMilestone(game);
    const nxt = nextMilestone(game);
    if ($('titleBadge')) {
      const prog = nxt ? Math.max(0, Math.min(1, (s.pop - cur.pop) / (nxt.pop - cur.pop))) : 1;
      $('titleBadge').innerHTML = `<span>${cur.icon} ${cur.title}</span><i style="--p:${(prog * 100).toFixed(1)}%"></i>`;
      $('titleBadge').title = nxt ? `次の称号「${nxt.title}」まで あと ${people(Math.max(0, nxt.pop - s.pop))}（クリックで目標を表示）` : '最高位の称号です';
    }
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
  yearReport?.refresh();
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
  if (typeof refreshToolUI === 'function' && game?.ready) refreshToolUI();
  setTimeout(() => map.resize(), 50);
});
window.addEventListener('resize', syncLayoutMetrics);
syncLayoutMetrics();

// ---------- インスペクタ（左フローティングカード：選択時・概要ボタン時のみ表示） ----------
let selected = null;
let overviewOpen = false;
let stationOD = null;
let inspectHighlight = null;

function syncSideVisibility() {
  const show = !!selected || overviewOpen;
  document.body.classList.toggle('side-open', show);
  const ovBtn = $('overviewBtn');
  if (ovBtn) ovBtn.classList.toggle('on', overviewOpen && !selected);
  const headTitle = $('sideFloatTitle');
  if (headTitle) {
    if (!selected) headTitle.textContent = '全国・地域の概要';
    else if (selected.kind === 'city') headTitle.textContent = '市勢要覧・全国順位';
    else if (selected.kind === 'node') headTitle.textContent = '施設インスペクタ';
    else if (selected.kind === 'edge') headTitle.textContent = '路線インスペクタ';
    else if (selected.kind === 'building') headTitle.textContent = '建物インスペクタ';
    else headTitle.textContent = '区画インスペクタ';
  }
}

$('overviewBtn')?.addEventListener('click', () => {
  if (overviewOpen && !selected) {
    overviewOpen = false;
  } else {
    selected = null;
    overviewOpen = true;
  }
  refreshInfo({ force: true });
});

$('sideCloseBtn')?.addEventListener('click', () => {
  selected = null;
  overviewOpen = false;
  refreshInfo({ force: true });
});

function refreshInfo({ force = false } = {}) {
  if (!force && document.activeElement?.closest?.('.rename-form, .upgrade-box')) return;
  syncSideVisibility();
  renderInspector({
    el: $('info'),
    game,
    selected,
    formatYen: yen,
    formatPeople: people,
    onClearSelection: () => {
      selected = null;
      refreshInfo({ force: true });
    },
  });
  stationOD?.sync(game, selected);
  inspectHighlight?.sync(game, selected);
  updateSheetSummary();
}

// 国内航空路線（D10）：路線の一覧を書き換えて設定する
function airRouteEdit(nodeId, fn, msg = null) {
  const n = game?.world?.graph?.getNode(nodeId);
  if (!n || n.kind !== 'airport') return;
  const cur = Array.isArray(n.airRoutes) ? n.airRoutes.map((r) => ({ ...r })) : [];
  const next = fn(cur, n);
  if (!next) return;
  // 変わらない操作は記録しない（取り消しの履歴を汚さない）
  if (Array.isArray(n.airRoutes) && JSON.stringify(sanitizeAirRoutes(next)) === JSON.stringify(n.airRoutes)) return;
  const res = tools.setAirRoutes(nodeId, next, msg);
  if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
}

$('info').addEventListener('change', (e) => {
  const fare = e.target.closest('[data-air-fare]');
  if (fare && game) {
    const v = Number(fare.value);
    airRouteEdit(fare.dataset.nodeId, (rs) => rs.map((r) => (r.to === fare.dataset.airFare ? { ...r, fare: v } : r)));
    return;
  }
  const sel = e.target.closest('.upgrade-box [data-up]');
  if (!sel || !game) return;
  const box = sel.closest('.upgrade-box');
  syncUpgradeFormUI(box, game, yen, { kindChanged: sel.dataset.up === 'kind' });
});

$('info').addEventListener('click', (e) => {
  const odBtn = e.target.closest('[data-od-dir]');
  if (odBtn) {
    setODDir(odBtn.dataset.odDir);
    refreshInfo({ force: true });
    return;
  }
  if (e.target.closest('[data-back]')) {
    selected = null;
    refreshInfo({ force: true });
    return;
  }
  const upOne = e.target.closest('[data-upgrade-one]');
  const upChain = e.target.closest('[data-upgrade-chain]');
  if ((upOne || upChain) && game) {
    const box = (upOne || upChain).closest('.upgrade-box');
    const edgeId = box?.dataset?.edgeId;
    if (!box || !edgeId) return;
    const spec = readUpgradeFormSpec(box);
    const ids = upChain ? game.world.graph.getConnectedChainEdges(edgeId) : [edgeId];
    const res = tools.upgradeEdges(ids, spec);
    if (res.ok) {
      const def = INFRA_EDGES[spec.kind];
      const grd = INFRA_GRADES[resolveEdgeGrade(def, spec.grade)]?.name || '地上';
      log(`${def.name}（${trackLabel(def.mode, spec.tracks)}・${spec.maxSpeedKmh}km/h・${grd}）へ ${res.count}区間を改良しました（${yen(res.cost)}）`);
      refreshInfo({ force: true });
    }
    return;
  }
  const ow = e.target.closest('[data-edge-oneway]');
  if (ow && game) {
    const res = tools.setEdgeOneway(ow.dataset.edgeId, ow.dataset.edgeOneway === '1');
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const rev = e.target.closest('[data-edge-reverse]');
  if (rev && game) {
    const res = tools.reverseEdge(rev.dataset.edgeId);
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const hr = e.target.closest('[data-hub-rotate]');
  if (hr && game) {
    const res = tools.rotateHub(hr.dataset.nodeId, Number(hr.dataset.hubRotate));
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const ov = e.target.closest('[data-junction-overpass]');
  if (ov && game) {
    const res = tools.buildOverpassAt(ov.dataset.nodeId);
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const jc = e.target.closest('[data-junction-control]');
  if (jc && game) {
    const res = tools.setJunctionControl(jc.dataset.nodeId, jc.dataset.junctionControl);
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const dep = e.target.closest('[data-depot-level]');
  if (dep && game) {
    const res = tools.setDepot(dep.dataset.nodeId, Number(dep.dataset.depotLevel));
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const mod = e.target.closest('[data-module]');
  if (mod && game) {
    const res = tools.setModule(mod.dataset.moduleHost, mod.dataset.moduleId, mod.dataset.module, mod.dataset.moduleOn === '1');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const rx = e.target.closest('[data-road-extra]');
  if (rx && game) {
    const res = tools.setRoadExtra(rx.dataset.edgeId, rx.dataset.roadExtra, rx.dataset.on === '1');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const jo = e.target.closest('[data-jopt]');
  if (jo && game) {
    const res = tools.setJunctionOption(jo.dataset.nodeId, jo.dataset.jopt, jo.dataset.on === '1');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const airStart = e.target.closest('[data-air-start]');
  if (airStart && game) {
    airRouteEdit(airStart.dataset.nodeId, (rs, n) => (n.airEstimate || []).slice(0, 3).map((c) => suggestRoute(n, c.to)), '✈️ 航空路線を設定しました（需要の多い3路線から）');
    return;
  }
  const airAuto = e.target.closest('[data-air-auto]');
  if (airAuto && game) {
    const res = tools.setAirRoutes(airAuto.dataset.nodeId, null, '✈️ 航空路線を自動に戻しました');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const airFl = e.target.closest('[data-air-fl]');
  if (airFl && game) {
    const d = Number(airFl.dataset.airFl);
    airRouteEdit(airFl.dataset.nodeId, (rs) => rs.map((r) => (r.to === airFl.dataset.to ? { ...r, flights: Math.max(0, r.flights + d) } : r)));
    return;
  }
  const airDel = e.target.closest('[data-air-del]');
  if (airDel && game) {
    airRouteEdit(airDel.dataset.nodeId, (rs) => rs.filter((r) => r.to !== airDel.dataset.airDel), '✈️ 航空路線を廃止しました');
    return;
  }
  const airAdd = e.target.closest('[data-air-add]');
  if (airAdd && game) {
    const sel = $('info').querySelector(`[data-air-add-sel="${CSS.escape(airAdd.dataset.nodeId)}"]`);
    if (sel?.value) airRouteEdit(airAdd.dataset.nodeId, (rs, n) => [...rs, suggestRoute(n, sel.value)], '✈️ 航空路線を開設しました');
    return;
  }
  const fo = e.target.closest('[data-flyover]');
  if (fo && game) {
    const res = tools.setFlyover(fo.dataset.nodeId, fo.dataset.flyover === '1');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const fy = e.target.closest('[data-freight-yard]');
  if (fy && game) {
    const res = tools.setFreightYard(fy.dataset.nodeId, fy.dataset.freightYard === '1');
    if (res.ok) { recomputeAfterEdit(game); refreshInfo({ force: true }); }
    return;
  }
  const psgB = e.target.closest('[data-passage-build]');
  if (psgB && game) {
    const res = tools.buildPassage(psgB.dataset.nodeId, psgB.dataset.to, psgB.dataset.passageBuild);
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const psgR = e.target.closest('[data-passage-remove]');
  if (psgR && game) {
    const res = tools.removePassage(psgR.dataset.passageRemove);
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  const stLv = e.target.closest('[data-station-level]');
  if (stLv && game) {
    const res = tools.upgradeStation(stLv.dataset.nodeId, Number(stLv.dataset.stationLevel));
    if (res.ok) refreshInfo({ force: true });
    return;
  }
  if (e.target.closest('[data-rename-open]')) {
    const row = $('info').querySelector('.title-edit-row');
    const form = $('info').querySelector('.rename-form');
    if (row && form) {
      row.hidden = true;
      form.hidden = false;
      const inp = form.querySelector('.rename-input');
      inp?.focus();
      inp?.select();
    }
    return;
  }
  if (e.target.closest('[data-rename-cancel]')) {
    const row = $('info').querySelector('.title-edit-row');
    const form = $('info').querySelector('.rename-form');
    if (row && form) {
      form.hidden = true;
      row.hidden = false;
    }
    return;
  }
  const openCity = e.target.closest('[data-open-city]');
  if (openCity && game) {
    const key = openCity.dataset.openCity;
    selected = { kind: 'city', key };
    const lon = Number(openCity.dataset.muniLon);
    const lat = Number(openCity.dataset.muniLat);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 11.8) });
    }
    refreshInfo({ force: true });
    if (isMobile()) setSheetOpen(true);
    return;
  }
  if (e.target.closest('[data-new-city]') && game) {
    createNewCityAndPaint();
    return;
  }
  const paintCity = e.target.closest('[data-city-paint]');
  if (paintCity && game) {
    const did = paintCity.dataset.cityPaint;
    if (game.world.districts?.get(did)) {
      tools.setTool('zone');
      renderedDockKey = null;
      tools.setOption('zone', `D:${did}`);
      refreshToolUI();
      log(`🖌️ 市域をドラッグで塗って広げられます（消しゴムは「市域を消す」）`);
    }
    return;
  }
  const delCity = e.target.closest('[data-city-delete]');
  if (delCity && game) {
    const d = game.world.districts?.get(delCity.dataset.cityDelete);
    if (d && game.world.districts.remove(d.id)) {
      updateDistrictLayer(map, game.world.districts, { force: true });
      refreshLabels();
      selected = null;
      renderedDockKey = null;
      refreshToolUI();
      refreshInfo({ force: true });
      if (dashboard.isOpen()) dashboard.render();
      scheduleSave();
      log(`市域「${d.name}」を廃止しました（用途地域や建物はそのまま残ります）`);
    }
    return;
  }
  const bldLi = e.target.closest('[data-building]');
  if (bldLi && game) {
    const b = game.world.buildings?.get(bldLi.dataset.building);
    if (b) {
      selected = { kind: 'building', id: b.id };
      map.easeTo({ center: b.ll, zoom: Math.max(map.getZoom(), 13.0) });
      refreshInfo({ force: true });
      if (isMobile()) setSheetOpen(false);
    }
    return;
  }
  const muniLi = e.target.closest('[data-muni-lon]');
  if (muniLi) {
    const lon = Number(muniLi.dataset.muniLon);
    const lat = Number(muniLi.dataset.muniLat);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 11.8) });
      if (isMobile()) setSheetOpen(false);
    }
    return;
  }
  const chip = e.target.closest('[data-edit-line]');
  if (chip && game) {
    tools.setTool('line');
    lineEditor.edit(chip.dataset.editLine);
    refreshToolUI();
    return;
  }
  const li = e.target.closest('[data-node]');
  if (!li || !game) return;
  const n = game.world.graph.getNode(li.dataset.node);
  if (!n) return;
  selected = { kind: 'node', id: n.id };
  map.easeTo({ center: n.ll, zoom: Math.max(map.getZoom(), 12.5) });
  if (isMobile()) setSheetOpen(false);
  refreshInfo({ force: true });
});

$('info').addEventListener('change', (e) => {
  if (!game?.world?.districts) return;
  const rn = e.target.closest('[data-city-rename]');
  if (rn) {
    const next = rn.value.trim().slice(0, 24);
    const d = next ? game.world.districts.update(rn.dataset.cityRename, { name: next }) : null;
    if (d) {
      refreshLabels();
      renderedDockKey = null;
      refreshToolUI();
      if (dashboard.isOpen()) dashboard.render();
      scheduleSave();
      log(`市名を「${d.name}」に変更しました`);
    }
    return;
  }
  const col = e.target.closest('[data-city-color]');
  if (col) {
    const d = game.world.districts.update(col.dataset.cityColor, { color: col.value });
    if (d) {
      updateDistrictLayer(map, game.world.districts, { force: true });
      refreshLabels();
      renderedDockKey = null;
      refreshToolUI();
      scheduleSave();
    }
    return;
  }
  const pol = e.target.closest('[data-city-pol]');
  if (pol) {
    const key = pol.dataset.cityPol;
    const val = DISTRICT_POLICIES[key]?.bool ? pol.checked : Number(pol.value);
    const d = game.world.districts.update(pol.dataset.cityId, { policy: { [key]: val } });
    if (d) {
      recomputeAfterEdit(game);
      refreshInfo({ force: true });
      scheduleSave();
      log(`「${d.name}」の条例：${DISTRICT_POLICIES[key].name}を更新しました`);
    }
  }
});
$('info').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.closest('[data-city-rename]')) e.target.blur();
});

$('info').addEventListener('submit', (e) => {
  const form = e.target.closest('.rename-form');
  if (!form || !game) return;
  e.preventDefault();
  const nextName = (form.querySelector('.rename-input')?.value || '').trim().slice(0, 24);
  if (!nextName) return;
  const kind = form.dataset.renameKind;
  const id = form.dataset.renameId;
  if (kind === 'node') {
    const n = game.world.graph.getNode(id);
    if (n) {
      n.name = nextName;
      refreshLabels();
      log(`「${nextName}」に名称を変更しました`);
    }
  } else if (kind === 'building') {
    const b = game.world.buildings?.get(id);
    if (b) {
      b.name = nextName;
      refreshLabels();
      log(`「${nextName}」に名称を変更しました`);
    }
  }
  refreshInfo({ force: true });
  if (dashboard.isOpen()) dashboard.render();
  scheduleSave();
});

function createNewCityAndPaint() {
  if (!game?.world?.districts) return;
  const n = game.world.districts.size + 1;
  const d = game.world.districts.add({ name: `新市${n}`, foundedMonth: game.monthIndex || 0 });
  tools.setTool('zone');
  renderedDockKey = null;
  tools.setOption('zone', `D:${d.id}`);
  refreshToolUI();
  log(`🏛️ 「${d.name}」を作成しました。地図上をドラッグして市域を塗ってください（市域や市名ラベルをクリックで市勢要覧・全国順位・改名）`);
}

// ---------- ツール連携 ----------
const HINTS = {
  view: 'セル・建物・駅・路線・港湾・空港・市域をクリックで詳細表示。市域や市名ラベルをクリックすると市勢要覧・全国順位を確認できます。',
  road: '車線数・最高速度・構造（地上/高架/地下）を設定して敷設。地上鉄道との交差は踏切になり、高架/地下化で解消できます（Q/C・E・R切替）。',
  rail: '路面電車・モノレール〜新幹線まで7種。敷設中は左上に縦断図（勾配・橋梁・トンネル）と踏切・工事費内訳を表示。Bで「駅も置く」、Pで計画モード（下書きしてあとで着工）、Eで地上/高架/地下、Rで現実路線＆駅表示。Nで並走（既存線の隣に独立した線を敷く＝複々線・急行線）。',
  facility: '在来線・地下鉄・LRT・モノレールに鉄道駅、新幹線に新幹線駅、高速/バイパスにICを配置（重なり以外の間隔制限なし・Rで現実駅表示）。',
  hub: '海岸沿いに港湾、平坦な陸地に空港を配置します。',
  zone: 'ドラッグで日本式用途地域・市域（新しい市）を指定します（WASD / 中ボタンドラッグ / 2本指で移動）。',
  building: 'マップ下部の建物カタログから選び、平坦な陸地をクリックして建設します（Escで閉じる）。',
  select: 'ドラッグで囲んだ路線・駅・建物をまとめて選び、一括撤去・複線化/車線増・高架化/地下化・速度向上ができます（費用は事前に表示、Ctrl+Z 1 回で戻せます）。',
  remove: '路線・駅・IC・港湾・空港・特別建物をタップ/クリックして撤去します（路線・施設は建設費の2割が売却益として戻ります）。初期ゲートウェイは撤去できません。',
};

const tools = createToolController({
  map,
  maplibregl,
  getGame: () => game,
  onPickVehicle: (e) => vehicles.followAt(e.point),
  sfx: (name, opts) => audio.play(name, opts),
  formatYen: yen,
  log,
  onInspect: async (target) => {
    // 市域・地区オーバーレイ中は、市域内のセルをクリックしたらそのまま市勢要覧を開く
    if (activeOverlay === 'district' && target?.kind === 'cell' && game?.world?.districts) {
      const d = game.world.districts.at(target.gx, target.gy);
      if (d) target = { kind: 'city', key: `D:${d.id}` };
    }
    selected = target;
    if (!target) overviewOpen = false;
    if (target?.kind === 'point') {
      await ensureAround(target.ll[0], target.ll[1], 1);
    }
    refreshInfo({ force: true });
    if (isMobile()) setSheetOpen(!!target);
  },
  onChanged: ({ mesh, meshCellsOnly, graph, buildings, top, info }) => {
    if (meshCellsOnly) {
      if (game?.world?.mesh) updateMeshCellsOnly(map, game.world.mesh, { zoom: map.getZoom() });
      if (game?.world?.districts) updateDistrictLayer(map, game.world.districts);
      if (game?.world) updateLandModLayer(map, game.world);
      return;
    }
    if (game?.world?.districts) {
      updateDistrictLayer(map, game.world.districts);
      refreshLabels();
    }
    if (game?.world) updateLandModLayer(map, game.world);
    if (game) recomputeAfterEdit(game);
    if (mesh) refreshMesh();
    if (graph) refreshGraph();
    if (buildings) refreshBuildings();
    if (top) refreshTop();
    if (info) refreshInfo();
    if (dashboard.isOpen()) dashboard.render();
    scheduleSave();
  },
  onUIUpdate: () => refreshToolUI(),
  checkLocked: (kind) => {
    const m = lockedBy(game, kind);
    if (!m) return null;
    const name = INFRA_EDGES[kind]?.name || INFRA_NODES[kind]?.name || kind;
    return `🔒 ${name}は称号「${m.title}」（人口${people(m.pop)}）で解放されます`;
  },
  onLinePick: (id) => { lineEditor.pick(id); refreshToolUI(); },
  getLineMode: () => lineEditor.mode(),
  onLineRouteClick: (ll) => { const ok = lineEditor.routeClick(ll); if (ok) refreshToolUI(); return ok; },
  onBuilt: ({ node }) => {
    if (!node) return;
    // 系統は自動では作らない（プレイヤーが系統ツールで引く）。通る系統がなければ案内だけ出す
    if ((node.kind === 'station' || node.kind === 'shinkansen_station') && game?.world?.transit) {
      const served = game.world.transit.all().some((l) => l.route?.nodeIds?.includes(node.id) || l.stops.includes(node.id));
      if (!served) log(`🚉 ${node.name}には、まだ列車が止まりません。🚃 系統ツール（8）で駅を順にクリックして系統を作りましょう`);
    }
    if (node.kind === 'station' || node.kind === 'shinkansen_station') audio.play('stationOpen', { ll: node.ll, shinkansen: node.kind === 'shinkansen_station' });
    else if (node.kind === 'airport') audio.play('jet', { ll: node.ll });
    else if (node.kind === 'port') audio.play('shipHorn', { ll: node.ll });
    const big = node.kind === 'shinkansen_station' || node.kind === 'airport' || node.kind === 'port';
    const kicker = node.kind === 'airport' ? '開港' : node.kind === 'port' ? '開港' : node.kind === 'ic' ? '供用開始' : '開業';
    if (node.kind === 'ic') return;
    ceremony.show({ big, icon: INFRA_NODES[node.kind]?.icon || '🎉', kicker: `祝・${kicker}`, title: node.name || INFRA_NODES[node.kind]?.name, sub: big ? '新しい拠点が地域の到達性と地価を押し上げます' : '' });
  },
});

// ---------- CS2 風・統一ボトムコマンドドック（PCは全ツール項目を下部表示） ----------
let renderedDockKey = null;
let renderedSpecKey = null;
let lastRefGuideMode = null;

function edgeCap(def, tracks = null) {
  return (tracks || def.defaultTracks) * def.capacityPerTrack;
}

function edgeUnitCost(def, tracks = null, speedKmh = null, grade = null, level = null) {
  const t = tracks || def.defaultTracks;
  const s = speedKmh || def.maxSpeedKmh;
  const gKey = resolveEdgeGrade(def, grade);
  const baseG = resolveEdgeGrade(def, def.defaultGrade || 'surface');
  const lvMult = INFRA_LEVELS[String(resolveEdgeLevel(gKey, level))]?.costMult;
  const gradeMult = (lvMult || INFRA_GRADES[gKey]?.costMult || 1) / (INFRA_GRADES[baseG]?.costMult || 1);
  const trackScale = 0.4 + 0.6 * (t / def.defaultTracks);
  const speedScale = 0.72 + 0.28 * Math.pow(Math.max(0.5, s / def.maxSpeedKmh), 1.4);
  return Math.round(def.perKm * trackScale * speedScale * gradeMult);
}

function trackLabel(mode, tracks) {
  if (mode === 'rail') {
    if (tracks === 1) return '単線';
    if (tracks === 2) return '複線';
    if (tracks === 4) return '複々線';
    return `${tracks}線`;
  }
  return `${tracks}車線`;
}

function fmtCap(cap) {
  return cap >= 10000 ? `${(cap / 10000).toFixed(cap >= 100000 ? 0 : 1)}万/日` : `${cap.toLocaleString()}/日`;
}

function initBottomDock() {
  const tabsEl = $('ddTabs');
  const cardsEl = $('ddCards');
  if (!tabsEl || !cardsEl) return;

  tabsEl.innerHTML = BUILDING_CATEGORIES.map((cat) => {
    const cnt = SPECIAL_BUILDING_LIST.filter((b) => b.category === cat.id).length;
    return `<button type="button" role="tab" data-bcat="${cat.id}"><span>${cat.icon}</span><span>${cat.label}</span><span class="cnt">${cnt}</span></button>`;
  }).join('');

  tabsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-bcat]');
    if (b) tools.setOption('bcat', b.dataset.bcat);
  });

  cardsEl.addEventListener('input', (e) => { lineEditor.handleInput(e); });
  cardsEl.addEventListener('change', (e) => { if (lineEditor.handleChange(e)) refreshToolUI(); });
  cardsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('[data-line-rename]')) e.target.blur(); });
  cardsEl.addEventListener('click', (e) => {
    if (lineEditor.handleClick(e)) { refreshToolUI(); return; }
    const dn = e.target.closest('button[data-district-new]');
    if (dn && game) {
      createNewCityAndPaint();
      return;
    }
    const card = e.target.closest('button[data-dock-opt]');
    if (card) tools.setOption(card.dataset.dockOpt, card.dataset.dockVal);
  });

  $('ddSummary')?.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ic-form]');
    if (b) tools.setOption('icForm', b.dataset.icForm);
    const op = e.target.closest('button[data-sel-op]')?.dataset.selOp;
    if (op === 'remove') tools.bulkRemove();
    else if (op === 'clear') tools.clearSelection();
    else if (op) tools.bulkUpgrade(op);
  });
  $('ddSummary')?.addEventListener('change', (e) => {
    const k = e.target.closest('[data-sel-filter]')?.dataset.selFilter;
    if (k) tools.setSelFilter(k, e.target.checked);
  });
  $('ddClose')?.addEventListener('click', () => tools.setTool('view'));
  $('dUndoBtn')?.addEventListener('click', () => tools.undo());
  $('dRedoBtn')?.addEventListener('click', () => tools.redo());
}
initBottomDock();

function renderDockCardsHTML(tool, opt) {
  if (tool === 'line') return lineEditor.cardsHTML();
  if (tool === 'road' || tool === 'rail') {
    const kinds = tool === 'road' ? ROAD_EDGE_KINDS : RAIL_EDGE_KINDS;
    const maxCap = tool === 'road' ? 168000 : 210000;
    return kinds.map((k) => {
      const def = INFRA_EDGES[k];
      const cap = edgeCap(def);
      const pct = Math.min(100, Math.max(8, Math.round((cap / maxCap) * 100)));
      const lock = lockedBy(game, k);
      return `<button type="button" class="bdock-card road-card${lock ? ' locked' : ''}" data-dock-opt="${tool}" data-dock-val="${k}" style="--card-accent:${def.accent || def.color}" title="${lock ? `🔒 称号「${lock.title}」（人口${people(lock.pop)}）で解放　` : ''}${def.name}（基準 ${yen(def.perKm)}/km・基準 ${def.maxSpeedKmh}km/h）：${def.desc || ''}">${lock ? `<span class="bc-lock">🔒 ${lock.title}</span>` : ''}
        <div class="bc-top">
          <span class="bc-icon">${def.icon || '🛣️'}</span>
          <span class="bc-name">${def.short || def.name}</span>
        </div>
        <div class="bc-cost">${yen(def.perKm)}/km〜</div>
        <div class="bc-tag">${def.tag || `${def.maxSpeedKmh}km/h・${fmtCap(cap)}`}</div>
        <div class="bc-cap" title="基準輸送容量 ${fmtCap(cap)}"><i style="width:${pct}%"></i></div>
      </button>`;
    }).join('');
  }

  if (tool === 'facility' || tool === 'hub') {
    const kinds = tool === 'facility' ? ['station', 'shinkansen_station', 'ic'] : ['port', 'airport'];
    return kinds.map((k) => {
      const def = INFRA_NODES[k];
      const lock = lockedBy(game, k);
      return `<button type="button" class="bdock-card${lock ? ' locked' : ''}" data-dock-opt="${tool}" data-dock-val="${k}" style="--card-accent:${def.accent || '#3b82f6'}" title="${lock ? `🔒 称号「${lock.title}」（人口${people(lock.pop)}）で解放　` : ''}${def.name}（建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}）：${def.desc || ''}">${lock ? `<span class="bc-lock">🔒 ${lock.title}</span>` : ''}
        <div class="bc-top">
          <span class="bc-icon">${def.icon || '🚉'}</span>
          <span class="bc-name">${def.name}</span>
        </div>
        <div class="bc-cost">${yen(def.cost)}</div>
        <div class="bc-tag">${def.tag || `容量 ${fmtCap(def.capacity)}`}</div>
      </button>`;
    }).join('') + (tool === 'facility' ? `<button type="button" class="bdock-card" data-dock-opt="facility" data-dock-val="overpass" style="--card-accent:#2563eb" title="立体交差：交わる地点の近くで高架にしたい道路・鉄道をクリック。一般道どうしは高架の本線＋側道の交差点、高速との交差や踏切は選んだ側の交差区間を高架にします">
        <div class="bc-top">
          <span class="bc-icon">🌉</span>
          <span class="bc-name">立体交差</span>
        </div>
        <div class="bc-cost">高架ぶんの建設費</div>
        <div class="bc-tag">一般道・高速・踏切</div>
      </button>` : '');
  }

  if (tool === 'zone') {
    const zoneCards = Object.entries(MESH_ZONES).map(([code, z]) => `
      <button type="button" class="bdock-card zone-card" data-dock-opt="zone" data-dock-val="${code}" style="--card-accent:${z.color}" title="${z.name}（容積率${z.far}%・高さ${z.maxHeightM}m）：${z.note}">
        <div class="bc-top">
          <span class="bc-swatch"></span>
          <span class="bc-name">${z.short}</span>
        </div>
        <div class="bc-cost" style="color:${z.dark}">容積${z.far}% / ${z.maxHeightM}m</div>
        <div class="bc-tag">${z.name}</div>
      </button>`).join('');
    const clearCard = `
      <button type="button" class="bdock-card zone-card" data-dock-opt="zone" data-dock-val="X" style="--card-accent:#94a3b8" title="指定済みの用途地域を解除します">
        <div class="bc-top">
          <span class="bc-icon">🧹</span>
          <span class="bc-name">指定解除</span>
        </div>
        <div class="bc-cost" style="color:#64748b">リセット</div>
        <div class="bc-tag">用途地域を消去</div>
      </button>`;
    // 市域・地区ペイント（市域をクリックすると市勢要覧・全国順位・改名・条例設定が開く）
    const ds = game?.world?.districts?.all() || [];
    const dCards = ds.map((d) => {
      const cnt = game.world.districts.cellCount(d.id);
      return `<button type="button" class="bdock-card zone-card" data-dock-opt="zone" data-dock-val="D:${d.id}" style="--card-accent:${d.color}" title="市域「${esc(d.name)}」をドラッグで塗る">
        <div class="bc-top"><span class="bc-swatch"></span><span class="bc-name">${esc(d.name)}</span></div>
        <div class="bc-cost" style="color:${d.color}">市域</div>
        <div class="bc-tag">${(cnt * 0.0625).toFixed(2)}km²（${cnt}）</div>
      </button>`;
    }).join('');
    const dNew = `
      <button type="button" class="bdock-card zone-card" data-district-new="1" style="--card-accent:#0f172a" title="新しい市（市域）をつくって地図上で境界を塗ります">
        <div class="bc-top"><span class="bc-icon">🏛️</span><span class="bc-name">＋新しい市</span></div>
        <div class="bc-cost">市域ペイント</div>
        <div class="bc-tag">全国順位・市勢要覧対応</div>
      </button>
      <button type="button" class="bdock-card zone-card" data-dock-opt="zone" data-dock-val="D:X" style="--card-accent:#94a3b8" title="塗った市域を消します（用途地域はそのまま）">
        <div class="bc-top"><span class="bc-icon">🧽</span><span class="bc-name">市域を消す</span></div>
        <div class="bc-cost" style="color:#64748b">市域ペイント</div>
        <div class="bc-tag">用途地域はそのまま</div>
      </button>`;
    // 整地・植林（D7）
    const landCards = [
      ['L:plant', '🌲', '植林', '#15803d', `${yen(PLANT_COST)}/セル`, '公害を吸収・地価↑', '用途地域のない土地・調整/農に森をつくります。周り約1kmの公害を吸収し、景観で地価が上がります。調整/農の森は林業の原料になります'],
      ['L:cut', '🪓', '伐採', '#78716c', '無料', '森を消す', '植林した森を消します'],
      ['L:flat', '⛏️', '整地', '#a16207', `${yen(FLATTEN_BASE_COST)}〜/セル`, '傾斜を平らに', '盛土・切土で地面を平らにします（傾斜が1割に）。開発適性が上がり、道路・鉄道の起伏の費用も下がります。元の傾斜が急なほど高価。海は埋め立てられません'],
      ['L:unflat', '↩️', '整地を戻す', '#94a3b8', '無料', '元の地形へ', '整地したセルを元の地形に戻します（費用は戻りません）'],
    ].map(([v, icon, name, color, cost, tag, title]) => `
      <button type="button" class="bdock-card zone-card" data-dock-opt="zone" data-dock-val="${v}" style="--card-accent:${color}" title="${title}">
        <div class="bc-top"><span class="bc-icon">${icon}</span><span class="bc-name">${name}</span></div>
        <div class="bc-cost" style="color:${color}">${cost}</div>
        <div class="bc-tag">${tag}</div>
      </button>`).join('');
    return zoneCards + clearCard + '<span class="dock-sep"></span>' + dCards + dNew + '<span class="dock-sep"></span>' + landCards;
  }

  if (tool === 'building') {
    const list = SPECIAL_BUILDING_LIST.filter((b) => b.category === opt.bcat);
    return list.map((def) => `
      <button type="button" class="bdock-card" data-dock-opt="building" data-dock-val="${def.id}" style="--card-accent:${def.accent || '#3b82f6'}" title="${def.name}（建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}・半径${def.radiusKm}km）：${def.desc}">
        <div class="bc-top">
          <span class="bc-icon">${def.icon || '🏛️'}</span>
          <span class="bc-name">${def.name}</span>
        </div>
        <div class="bc-cost">${yen(def.cost)}</div>
        <div class="bc-tag">${def.tag || ''}</div>
      </button>`).join('');
  }

  return '';
}

function dockSummaryHTML(tool, opt) {
  if (tool === 'line') return lineEditor.summaryHTML();
  if (tool === 'road' || tool === 'rail') {
    const k = opt[tool];
    const def = INFRA_EDGES[k];
    if (!def) return '';
    const tracks = tool === 'rail' ? opt.railTracks : opt.roadTracks;
    const speed = tool === 'rail' ? opt.railSpeed : opt.roadSpeed;
    const grade = tool === 'rail' ? opt.railGrade : opt.roadGrade;
    const gradeName = INFRA_GRADES[resolveEdgeGrade(def, grade)]?.name || '地上';
    return `<b>${def.icon || ''} ${def.name}（${trackLabel(def.mode, tracks)}・${speed}km/h・${gradeName}）</b>${def.desc || ''}`;
  }
  if (tool === 'facility' && opt.facility === 'overpass') {
    return '<b>🌉 立体交差</b>交わる地点の近くで、高架にしたい道路・鉄道をクリック。<br>・一般道どうし：交差点の前後約0.3kmを高架の本線でまたぎ、元の道路は側道として信号交差点に残ります。<br>・高速・バイパスと一般道、高速どうし：選んだ側の交差区間を高架にして上を通します（つながりません）。<br>・踏切：道路を選ぶと跨線橋、鉄道を選ぶと鉄道の高架化で、踏切がなくなります。';
  }
  if (tool === 'facility' || tool === 'hub') {
    const def = INFRA_NODES[opt[tool]];
    if (!def) return '';
    if (tool === 'facility' && opt.facility === 'ic') {
      const forms = [['auto', '✨ 自動'], ['compact', '🔹 コンパクト'], ['diamond', '🔷 ダイヤモンド'], ['trumpet', '🎺 トランペット'], ['parallel', '🏙️ 並行ランプ']]
        .map(([id, nm]) => `<button type="button" class="ic-form-btn${opt.icForm === id ? ' on' : ''}" data-ic-form="${id}">${nm}</button>`).join('');
      return `<b>🔁 IC（ランプを自動で組む）</b>①高速道路の上をクリック → ②つなぎたい一般道をクリック。一般道が高速と交差していれば、高架の都市高速・バイパスならコンパクト型（上下線のランプが本線脇を降りて高架の真横に交差点）、地上の高速ならダイヤモンド型、都市高速の真下・脇を並走していれば並行ランプ型（上下線の出入口4本）、離れていればトランペット型（料金所・取付道路つき）になります。<span class="ic-forms">${forms}</span>`;
    }
    return `<b>${def.icon || ''} ${def.name}</b>建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}・処理容量 ${fmtCap(def.capacity)} — ${def.desc || ''}${opt.hub === 'airport' && tool === 'hub' ? '<br><b>右ドラッグ</b>で滑走路の向きを回転（Shiftで15°刻み・Rキーでも可）。回したらそのままクリックで建設。建設後もインスペクタから向きを変えられます。' : ''}`;
  }
  if (tool === 'zone') {
    if (opt.zone === 'X') return '<b>🧹 指定解除</b>ドラッグした250mセルの用途地域指定を解除します。';
    if (opt.zone === 'D:X') return '<b>🧽 地区を消す</b>ドラッグしたセルを地区から外します（用途地域はそのまま）。';
    if (String(opt.zone).startsWith('D:')) {
      const d = game?.world?.districts?.get(opt.zone.slice(2));
      return d ? `<b style="color:${d.color}">🗺️ 地区「${esc(d.name)}」</b>をドラッグで塗ります。名前・税率・高さ制限・大型車通行禁止・駐車料金・公害規制は経営パネルの「🗺️ 地区」タブで設定できます。` : '';
    }
    const z = MESH_ZONES[opt.zone];
    if (!z) return '';
    return `<b>${z.name}</b>容積率 ${z.far}%・高さ上限 ${z.maxHeightM}m — ${z.note}`;
  }
  if (tool === 'building') {
    const def = SPECIAL_BUILDINGS[opt.building];
    if (!def) return '';
    return `<b>${def.icon || ''} ${def.name}</b>建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}・半径${def.radiusKm}km — ${def.desc}`;
  }
  if (tool === 'remove') {
    return '<b>🗑️ 撤去モード</b>路線・駅・IC・港湾・空港・特別建物をクリックして撤去します（初期ゲートウェイは撤去不可）。';
  }
  if (tool === 'select') return selectionPanelHTML();
  return '';
}

// 範囲選択ツール：選択内容と一括操作（費用つき）
function selectionPanelHTML() {
  const info = tools.selectionInfo();
  if (!info) return '';
  const filt = SELECT_FILTER_KEYS.map(([k, l]) => `<label class="sel-filt"><input type="checkbox" data-sel-filter="${k}" ${info.filter[k] ? 'checked' : ''}>${l}</label>`).join('');
  const head = '<b>⬚ 範囲選択</b>ドラッグで囲んで選択（Shift で追加・Alt で除外・クリックで 1 つ）。';
  if (!info.size) return `<div class="sel-panel">${head}<span class="sel-filts">対象：${filt}</span></div>`;
  const s = info.summary;
  const parts = [];
  if (s.railN) parts.push(`鉄道 ${s.railN}区間 ${s.railKm.toFixed(1)}km`);
  if (s.roadN) parts.push(`道路 ${s.roadN}区間 ${s.roadKm.toFixed(1)}km`);
  if (s.facilities) parts.push(`施設 ${s.facilities}${s.stations ? `（駅 ${s.stations}）` : ''}`);
  if (s.buildings) parts.push(`建物 ${s.buildings}`);
  const money = game?.money ?? 0;
  const opBtns = Object.entries(info.ops).filter(([, o]) => o.n > 0)
    .map(([op, o]) => `<button type="button" class="sel-op${o.cost > money ? ' short' : ''}" data-sel-op="${op}">${o.label}<small>${o.n}区間・${yen(o.cost)}</small></button>`).join('');
  return `<div class="sel-panel">${head}<span class="sel-filts">対象：${filt}</span>
    <div class="sel-sum">選択中：<b>${parts.join('・') || 'なし'}</b>${s.upkeep ? `<small>（年維持費 ${yen(s.upkeep)}）</small>` : ''}</div>
    <div class="sel-ops">${opBtns}<button type="button" class="sel-op danger" data-sel-op="remove">一括撤去<small>${s.refund > 0 ? `売却益 +${yen(s.refund)}` : 'Delete'}</small></button><button type="button" class="sel-op ghost" data-sel-op="clear">選択解除<small>Esc</small></button></div></div>`;
}

function syncSpecControls(t, opt, showSpecBar) {
  const isEdgeTool = t === 'road' || t === 'rail';
  const specBar = $('ddSpecBar');
  if (specBar) specBar.hidden = !showSpecBar;
  if (!isEdgeTool) return;

  const kind = opt[t];
  const def = INFRA_EDGES[kind];
  if (!def) return;

  const isRail = t === 'rail';
  const tracksKey = isRail ? 'railTracks' : 'roadTracks';
  const speedKey = isRail ? 'railSpeed' : 'roadSpeed';
  const gradeKey = isRail ? 'railGrade' : 'roadGrade';
  const tracksVal = opt[tracksKey];
  const speedVal = opt[speedKey];
  const gradeVal = resolveEdgeGrade(def, opt[gradeKey]);
  const trackOpts = def.trackOptions || [def.defaultTracks];
  const speedOpts = def.speedOptions || [def.maxSpeedKmh];
  const gradeOpts = def.allowedGrades || INFRA_GRADE_KEYS;

  const specKey = `${t}:${kind}`;
  if (renderedSpecKey !== specKey) {
    renderedSpecKey = specKey;
    const trackHTML = trackOpts.map((v) => `<button type="button" data-v="${v}">${trackLabel(def.mode, v)}</button>`).join('');
    const speedHTML = speedOpts.map((v) => `<button type="button" data-v="${v}">${v}</button>`).join('');
    const gradeHTML = gradeOpts.map((v) => `<button type="button" data-v="${v}">${INFRA_GRADES[v]?.name || v}</button>`).join('');

    const ddTrackSeg = $('ddTrackSeg');
    const ddSpeedSeg = $('ddSpeedSeg');
    const ddGradeSeg = $('ddGradeSeg');
    if ($('ddTrackLabel')) $('ddTrackLabel').textContent = isRail ? '線数' : '車線数';
    if (ddTrackSeg) { ddTrackSeg.dataset.opt = tracksKey; ddTrackSeg.innerHTML = trackHTML; }
    if (ddSpeedSeg) { ddSpeedSeg.dataset.opt = speedKey; ddSpeedSeg.innerHTML = speedHTML; }
    if (ddGradeSeg) { ddGradeSeg.dataset.opt = gradeKey; ddGradeSeg.innerHTML = gradeHTML; }
    const ddLevelSeg = $('ddLevelSeg');
    if (ddLevelSeg) {
      ddLevelSeg.dataset.opt = isRail ? 'railLevel' : 'roadLevel';
      ddLevelSeg.innerHTML = [1, 2, 3].map((v) => `<button type="button" data-v="${v}">${v}層</button>`).join('');
    }

    // モバイルボトムシートの車線/線数・速度・構造ボタンも同期
    const mTrackEl = $(isRail ? 'mRailTracks' : 'mRoadTracks');
    const mSpeedEl = $(isRail ? 'mRailSpeed' : 'mRoadSpeed');
    const mGradeEl = $(isRail ? 'mRailGrade' : 'mRoadGrade');
    if (mTrackEl) mTrackEl.innerHTML = trackHTML;
    if (mSpeedEl) mSpeedEl.innerHTML = speedHTML;
    if (mGradeEl) mGradeEl.innerHTML = gradeHTML;
  }

  const levelVal = isRail ? opt.railLevel : opt.roadLevel;
  if ($('ddLevelGroup')) $('ddLevelGroup').hidden = gradeVal === 'surface';
  const unitCost = edgeUnitCost(def, tracksVal, speedVal, gradeVal, levelVal);
  const cap = edgeCap(def, tracksVal);
  const gradeName = gradeVal === 'surface' ? '地上' : levelLabel(resolveEdgeLevel(gradeVal, levelVal));
  const metaEl = $('ddSpecMeta');
  if (metaEl) {
    const extraNote = def.canTraceRoad
      ? (kind === 'tram' && gradeVal === 'surface' ? '・道路なぞり可(車容量減)' : '・道路なぞり可(車容量維持)')
      : (gradeVal !== 'surface' ? '・踏切なし' : '');
    metaEl.innerHTML = `単価 <b>${yen(unitCost)}/km</b>・容量 <b>${fmtCap(cap)}</b>・<b>${speedVal}km/h</b>・<b>${gradeName}</b>${extraNote}`;
  }
}

function refreshBottomDock(t, opt) {
  const drawer = $('dockDrawer');
  if (!drawer) return;
  const mobile = isMobile();

  // PCでは view 以外の全ツールをマップ下部ドロワーに表示。モバイルは建物カタログおよび敷設クイックバーのみ表示
  const showDrawer = mobile
    ? (t === 'building' || t === 'road' || t === 'rail' || t === 'line')
    : (t !== 'view');
  const compact = t === 'remove' || t === 'select' || (mobile && (t === 'road' || t === 'rail'));
  const showSpecBar = showDrawer && !compact && (t === 'road' || t === 'rail');

  drawer.hidden = !showDrawer;
  drawer.classList.toggle('compact-drawer', compact);
  document.body.classList.toggle('dock-drawer-open', showDrawer && !compact);
  document.body.classList.toggle('dock-drawer-spec', showSpecBar);
  document.body.classList.toggle('dock-drawer-compact', showDrawer && compact);
  setDistrictEmphasis(map, (t === 'zone' && String(opt.zone).startsWith('D:')) || activeOverlay === 'district');
  if (!showDrawer) {
    syncSpecControls(t, opt, false);
    return;
  }

  const tabsEl = $('ddTabs');
  const cardsEl = $('ddCards');
  const sumEl = $('ddSummary');
  const curveWrap = $('ddCurveWrap');
  const traceBtn = $('ddTraceBtn');
  const brushWrap = $('ddBrushWrap');

  const isBld = t === 'building';
  if (tabsEl) {
    tabsEl.hidden = !isBld;
    if (isBld) {
      tabsEl.querySelectorAll('button[data-bcat]').forEach((b) => {
        const on = b.dataset.bcat === opt.bcat;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
    }
  }
  if (curveWrap) curveWrap.hidden = !(t === 'road' || t === 'rail');
  if (traceBtn) traceBtn.hidden = !(t === 'road' || t === 'rail' || (t === 'facility' && opt.facility !== 'ic'));
  const planBtn = $('ddPlanBtn');
  if (planBtn) {
    planBtn.hidden = !(t === 'road' || t === 'rail');
    planBtn.classList.toggle('on', !!opt.plan);
    planBtn.setAttribute('aria-pressed', String(!!opt.plan));
    planBtn.textContent = opt.plan ? '📝 計画モード ON' : '📝 計画モード OFF';
  }
  const parBtn = $('ddParBtn');
  if (parBtn) {
    parBtn.hidden = !(t === 'road' || t === 'rail');
    parBtn.classList.toggle('on', !!opt.parallel);
    parBtn.setAttribute('aria-pressed', String(!!opt.parallel));
    parBtn.textContent = opt.parallel ? '⇉ 並走 ON' : '⇉ 並走 OFF';
  }
  const parSpBtn = $('ddParSpBtn');
  if (parSpBtn) {
    parSpBtn.hidden = !((t === 'road' || t === 'rail') && opt.parallel);
    parSpBtn.textContent = `間隔：${PARALLEL_SPACING.find(([k]) => k === opt.parSpacing)?.[1] || ''}`;
  }
  const autoStBtn = $('ddAutoStBtn');
  if (autoStBtn) {
    autoStBtn.hidden = t !== 'rail';
    const on = opt.parallel ? opt.parStations : opt.autoStation;
    autoStBtn.classList.toggle('on', !!on);
    autoStBtn.setAttribute('aria-pressed', String(!!on));
    autoStBtn.textContent = opt.parallel ? (on ? '🚉 駅も並べる ON' : '🚉 駅も並べる OFF') : (on ? '🚉 駅も置く ON' : '🚉 駅も置く OFF');
  }
  if (brushWrap) brushWrap.hidden = !(t === 'zone' && !mobile);

  syncSpecControls(t, opt, showSpecBar);

  if (cardsEl && !compact) {
    const nextKey = `${isBld ? `building:${opt.bcat}` : t}:${game?.milestoneIdx || 0}:${game?.difficulty || ''}${t === 'line' ? `:${lineEditor.sig()}` : ''}${t === 'zone' ? `:d${game?.world?.districts?.version || 0}` : ''}`;
    if (renderedDockKey !== nextKey) {
      renderedDockKey = nextKey;
      cardsEl.innerHTML = renderDockCardsHTML(t, opt);
    }
    const activeOptKey = t;
    const activeVal = opt[activeOptKey];
    cardsEl.querySelectorAll('button[data-dock-opt]').forEach((c) => {
      c.classList.toggle('on', c.dataset.dockOpt === activeOptKey && c.dataset.dockVal === activeVal);
    });
  }

  if (sumEl) {
    sumEl.innerHTML = dockSummaryHTML(t, opt);
  }
}

let lastToolForLines = 'view';
function refreshToolUI() {
  const t = tools.getTool();
  const opt = tools.getOpt();
  if (t !== lastToolForLines) {
    if (lastToolForLines === 'line') lineEditor.reset();
    transitLayer.setEmphasis(t === 'line');
    lastToolForLines = t;
  }
  document.querySelectorAll('.tools button').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  $('roadOpts').hidden = t !== 'road';
  $('railOpts').hidden = t !== 'rail';
  $('facilityOpts').hidden = t !== 'facility';
  $('hubOpts').hidden = t !== 'hub';
  $('zoneOpts').hidden = t !== 'zone';
  document.querySelector('#side .opts')?.classList.toggle(
    'has-active-opt',
    t === 'road' || t === 'rail' || t === 'facility' || t === 'hub' || t === 'zone'
  );

  // CS2 風統一ボトムドック更新（ここで動的スペックボタンも生成される）
  refreshBottomDock(t, opt);

  // 全 .seg ボタンの選択状態を同期（動的生成された車線/速度/構造ボタン含む）
  document.querySelectorAll('.seg button[data-v]').forEach((b) => {
    const key = b.parentElement?.dataset?.opt;
    if (!key) return;
    b.classList.toggle('on', String(opt[key]) === String(b.dataset.v));
  });

  // 独立した「現実なぞり / 現実駅表示 ON/OFF」トグルボタンの状態を同期
  const isStationOnly = t === 'facility';
  document.querySelectorAll('[data-toggle-trace]').forEach((b) => {
    const on = !!opt.trace;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.textContent = isStationOnly
      ? (on ? '現実駅表示 ON' : '現実駅表示 OFF')
      : (on ? '現実なぞり ON' : '現実なぞり OFF');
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
    if (def) b.title = `基準 ${yen(def.perKm)}/km・基準 ${def.maxSpeedKmh}km/h・容量 ${fmtCap(edgeCap(def))}`;
  });

  setZoningHighlight(map, t === 'zone');

  // 現実路線・現実駅ガイドは「現実なぞり/現実駅表示 ON」中のみゾーニング上に表示
  let guideMode = null;
  if (opt.trace) {
    if (t === 'road') guideMode = (opt.road === 'highway' || opt.road === 'highway_wide') ? 'highway' : 'road';
    else if (t === 'rail') guideMode = INFRA_EDGES[opt.rail]?.canTraceRoad ? 'rail_road' : 'rail';
    else if (t === 'facility' && opt.facility !== 'ic') guideMode = 'stations';
  }
  if (guideMode !== lastRefGuideMode) {
    lastRefGuideMode = guideMode;
    setRefGuideMode(map, guideMode);
    tools.invalidateRefCache?.();
    if (guideMode === 'rail' || guideMode === 'rail_road' || guideMode === 'stations') {
      scheduleRefStationRefresh(120);
    } else {
      clearRefStationMarkers();
    }
  }

  let hintText = HINTS[t] || '';
  if (t === 'building') {
    const def = SPECIAL_BUILDINGS[opt.building];
    if (def) hintText = `${def.name}（建設 ${yen(def.cost)}・年維持 ${yen(def.upkeep)}）：${def.desc}`;
  } else if (t === 'zone') {
    const zDef = MESH_ZONES[opt.zone];
    if (zDef) hintText = `${zDef.name}（容積率${zDef.far}%・高さ${zDef.maxHeightM}m）：${zDef.note}。WASD / 中ボタンドラッグで移動。`;
  } else if (t === 'road' || t === 'rail') {
    const def = INFRA_EDGES[opt[t]];
    const tracks = t === 'rail' ? opt.railTracks : opt.roadTracks;
    const speed = t === 'rail' ? opt.railSpeed : opt.roadSpeed;
    const grade = t === 'rail' ? opt.railGrade : opt.roadGrade;
    const gradeName = def ? (INFRA_GRADES[resolveEdgeGrade(def, grade)]?.name || '地上') : '地上';
    const unitCost = def ? edgeUnitCost(def, tracks, speed, grade) : 0;
    const cap = def ? edgeCap(def, tracks) : 0;
    const modeNote = opt.trace
      ? (t === 'rail'
        ? (def?.canTraceRoad ? '【現実なぞりON】現実の鉄道・道路・駅位置を表示してトレース（RでOFF）。' : '【現実なぞりON】現実の鉄道路線・駅位置を表示してトレース（RでOFF）。')
        : '【現実なぞりON】現実の国道・高速に沿って自動トレース（RでOFF）。')
      : '';
    if (def) hintText = `${modeNote}${def.name}（${trackLabel(def.mode, tracks)}・${speed}km/h・${gradeName}・${yen(unitCost)}/km・容量${fmtCap(cap)}）：${def.desc}`;
  }
  $('toolHint').textContent = hintText;
  if ($('pcHint')) $('pcHint').textContent = hintText;
  const noUndo = !tools.canUndo();
  const noRedo = !tools.canRedo();
  $('undoBtn').disabled = noUndo;
  $('redoBtn').disabled = noRedo;
  if ($('mUndoBtn')) $('mUndoBtn').disabled = noUndo;
  if ($('mRedoBtn')) $('mRedoBtn').disabled = noRedo;
  if ($('dUndoBtn')) $('dUndoBtn').disabled = noUndo;
  if ($('dRedoBtn')) $('dRedoBtn').disabled = noRedo;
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
$('ddPlanBtn')?.addEventListener('click', () => tools.setOption('plan', !tools.getOpt().plan));
$('ddAutoStBtn')?.addEventListener('click', () => {
  const o = tools.getOpt();
  if (o.parallel) tools.setOption('parStations', !o.parStations);
  else tools.setOption('autoStation', !o.autoStation);
});
$('ddParBtn')?.addEventListener('click', () => tools.setOption('parallel', !tools.getOpt().parallel));
$('ddParSpBtn')?.addEventListener('click', () => {
  const keys = PARALLEL_SPACING.map(([k]) => k);
  tools.setOption('parSpacing', keys[(keys.indexOf(tools.getOpt().parSpacing) + 1) % keys.length]);
});
document.querySelectorAll('[data-toggle-trace]').forEach((b) => b.addEventListener('click', () => {
  tools.setOption('trace', !tools.getOpt().trace);
}));
$('undoBtn').addEventListener('click', () => tools.undo());
$('redoBtn').addEventListener('click', () => tools.redo());
$('mUndoBtn')?.addEventListener('click', () => tools.undo());
$('mRedoBtn')?.addEventListener('click', () => tools.redo());
$('chainFinishBtn')?.addEventListener('click', () => tools.endChain());

function refreshAll() {
  refreshMesh();
  refreshGraph();
  tools.refreshPlans();
  refreshBuildings();
  refreshTop();
  refreshToolUI();
  refreshInfo();
  syncLayoutMetrics();
}

// ---------- GIS オーバーレイ ----------
const OVERLAY_ICONS = {
  normal: '🗺️',
  pop: '👥',
  daynight: '🌗',
  landvalue: '💴',
  access: '🧭',
  congestion: '🚦',
  profit: '📈',
  ridership: '🚃',
  happy: '😊',
  service: '🏥',
  parking: '🅿️',
  level: '🏢',
  district: '🏛️',
  terrain: '⛰️',
};

function initOverlayUI() {
  const bar = $('overlayBar');
  if (!bar) return;
  bar.innerHTML = OVERLAY_MODES.map((m) =>
    `<button type="button" data-overlay="${m.id}" class="${m.id === activeOverlay ? 'on' : ''}" title="${m.legendTitle}"><span class="ov-ico" aria-hidden="true">${OVERLAY_ICONS[m.id] || '🗺️'}</span><b>${m.label}</b></button>`
  ).join('');
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-overlay]');
    if (b) selectOverlay(b.dataset.overlay);
  });
  renderOverlayLegend();
}

function renderOverlayLegend() {
  const el = $('overlayLegend');
  const floatEl = $('overlayLegendFloat');
  const def = OVERLAY_MODES.find((m) => m.id === activeOverlay);
  if (!def || def.id === 'normal') {
    if (el) el.hidden = true;
    if (floatEl) floatEl.hidden = true;
    return;
  }
  const html = `<div class="lg-title">${def.legendTitle}</div>
    <div class="lg-bar" style="background:${def.gradient}"></div>
    <div class="lg-scale"><span>${def.minLabel}</span><span>${def.maxLabel}</span></div>${sectionRankingHTML(def.id)}`;
  if (el) {
    el.hidden = false;
    el.innerHTML = html;
  }
  if (floatEl) {
    floatEl.hidden = !!(layerFilter?.isOpen?.());
    floatEl.innerHTML = html;
  }
}

// 収益・乗車率オーバーレイ：駅間区間のランキング（クリックでその区間へ移動して詳細表示）
let rankedSections = [];
function sectionRankingHTML(mode) {
  rankedSections = [];
  if ((mode !== 'profit' && mode !== 'ridership') || !game?.world?.transit) return '';
  const all = rankSections(game.world.graph, game.world.transit);
  if (!all.length) return '<div class="lg-rank muted">運行系統がまだありません</div>';
  const pct = (v) => `${Math.round(v * 100)}%`;
  const groups = [];
  if (mode === 'profit') {
    const red = all.filter((x) => x.profit < 0).sort((a, b) => a.profit - b.profit).slice(0, 3);
    const black = all.filter((x) => x.profit >= 0).sort((a, b) => b.profit - a.profit).slice(0, 3);
    const nRed = all.filter((x) => x.profit < 0).length;
    groups.push([`赤字区間 ${nRed}/${all.length}`, red, (x) => `<b class="neg">${yen(x.profit)}</b>`]);
    groups.push(['黒字の稼ぎ頭', black, (x) => `<b class="pos">+${yen(x.profit)}</b>`]);
  } else {
    const hot = all.filter((x) => x.lf >= 0.9).sort((a, b) => b.lf - a.lf).slice(0, 3);
    const idle = all.filter((x) => x.lf < 0.25).sort((a, b) => a.lf - b.lf).slice(0, 3);
    groups.push(['混雑している区間', hot, (x) => `<b class="neg">${pct(x.lf)}</b> <small>${people(x.pax)}/日</small>`]);
    groups.push(['空いている区間', idle, (x) => `<b>${pct(x.lf)}</b> <small>${people(x.pax)}/日</small>`]);
  }
  let html = '';
  for (const [title, list, val] of groups) {
    html += `<div class="lg-rank-t">${title}</div>`;
    if (!list.length) { html += '<div class="lg-rank muted">なし</div>'; continue; }
    for (const x of list) {
      const i = rankedSections.push(x) - 1;
      html += `<button type="button" class="lg-rank" data-sec="${i}" title="${esc(x.lines.join('・'))}・${x.km.toFixed(1)}km"><span>${esc(x.name)}</span><em>${val(x)}</em></button>`;
    }
  }
  return html;
}
function onLegendRankClick(e) {
  const b = e.target.closest('[data-sec]');
  if (!b) return;
  const x = rankedSections[Number(b.dataset.sec)];
  if (!x) return;
  map.flyTo({ center: x.ll, zoom: Math.max(map.getZoom(), 13.5), duration: 700 });
  selected = { kind: 'edge', id: x.edgeIds[Math.floor(x.edgeIds.length / 2)] };
  refreshInfo();
}
$('overlayLegend')?.addEventListener('click', onLegendRankClick);
$('overlayLegendFloat')?.addEventListener('click', onLegendRankClick);

function selectOverlay(modeId) {
  activeOverlay = modeId;
  document.querySelectorAll('#overlayBar button').forEach((b) => b.classList.toggle('on', b.dataset.overlay === modeId));
  renderOverlayLegend();
  setOverlayMode(map, modeId);
  layerFilter?.apply();
  layerFilter?.updateButton?.();
  refreshToolUI();
}
initOverlayUI();

// ---------- 2.5D / 2D 視点切替 ----------
let lastIs3dMode = null;
function syncTiltBtn() {
  const btn = $('tiltBtn');
  const is3d = map.getPitch() >= 8;
  if (btn) {
    btn.classList.toggle('on', is3d);
    btn.textContent = is3d ? '2.5D' : '2D';
  }
  if (is3d !== lastIs3dMode) {
    lastIs3dMode = is3d;
    syncBuildingDimensionMode(map, { visible: !layerFilter || layerFilter.isOn('buildings') });
  }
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
$('quickLinesBtn')?.addEventListener('click', () => {
  tools.setTool('line');
  refreshToolUI();
});
map.on('pitch', syncTiltBtn);
syncTiltBtn();
syncRegionJumpBar();

// ---------- 統計ダッシュボード ----------
const dashboard = createDashboardController({
  containerEl: $('dashboard'),
  toggleBtnEl: $('statsBtn'),
  getGame: () => game,
  formatYen: yen,
  formatPeople: people,
  onFocusLocation: (ll, kind, id) => {
    if (kind === 'japan-area') {
      const area = JAPAN_AREAS[id];
      activeJumpArea = id;
      syncRegionJumpBar();
      map.easeTo({ center: ll, zoom: area?.zoom || 9.0, duration: 650 });
    } else {
      map.easeTo({ center: ll, zoom: Math.max(map.getZoom(), kind === 'cell' ? 13.5 : 12.5) });
    }
    if (kind === 'city') {
      selected = { kind: 'city', key: id };
      refreshInfo({ force: true });
      if (isMobile()) setSheetOpen(true);
      return;
    }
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

// ---------- 経営パネル・演出・車両・タイムラプス・共有 ----------
const focusLocation = (ll, kind, id) => {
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
};

const govPanelBase = createGovPanelController({
  containerEl: $('govPanel'),
  toggleBtnEl: $('govBtn'),
  getGame: () => game,
  formatYen: yen,
  formatPeople: people,
  log,
  onMoneyChanged: () => {
    if (game) recomputeAfterEdit(game);
    refreshTop();
    scheduleSave();
  },
  onFocusLocation: focusLocation,
  onEditLine: (id) => {
    tools.setTool('line');
    lineEditor.edit(id);
    const l = game?.world?.transit?.get(id);
    const n = l && game.world.graph.getNode(l.stops[0]);
    if (n) map.easeTo({ center: n.ll, duration: 600 });
    refreshToolUI();
  },
  onTransitChanged: () => onTransitChanged({}),
  onPolicyChanged: () => {
    if (!game) return;
    recomputeAfterEdit(game);
    refreshTop();
    scheduleSave();
  },
});
// パネル上でホバー・操作中は月次の再描画でボタンが消えないようにする
let govHoverUntil = 0;
$('govPanel')?.addEventListener('pointermove', () => { govHoverUntil = performance.now() + 1500; });
// 系統名などの入力中も再描画しない
const govPanel = { ...govPanelBase, isInteracting: () => performance.now() < govHoverUntil || !!document.activeElement?.closest?.('#govPanel input[type="text"], #govPanel input[type="number"]') };
$('titleBadge')?.addEventListener('click', () => govPanel.setOpen(true, 'goals'));
$('happyBadge')?.addEventListener('click', () => govPanel.setOpen(true, 'happy'));
$('moneyBox')?.addEventListener('click', () => govPanel.setOpen(true, 'finance'));

const ceremony = createCeremonyController({ rootEl: $('ceremonyRoot') });
const vehicles = createVehicleLayer(map);
const audio = createAudio({ map, getGame: () => game, vehicles });
audio.mountControls($('audioBtn'), $('audioPanel'));
window.__audio = audio;
const transitLayer = createTransitLayer(map);
// 列車追跡（クリックした列車にカメラがついていく）
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
vehicles.setOnFollow((info) => {
  const el = $('followChip');
  if (!el) return;
  if (!info) { el.hidden = true; return; }
  const line = game?.world?.transit?.get(info.lineId);
  el.innerHTML = `<span>🎥</span><span class="fc-line" style="background:${line?.color || '#2563eb'}">${esc(line?.name || '列車')}</span>
    <span>${info.bound ? `${esc(info.bound)}行き` : ''}${info.next ? `・次は <b>${esc(info.next)}</b> <small>${info.nextKm.toFixed(1)}km</small>` : ''}</span>
    <small>${info.stopped ? '停車中' : `${info.speedKmh}km/h`}</small><button type="button" data-stop-follow="1">✕ 追跡をやめる</button>`;
  el.hidden = false;
});
$('followChip')?.addEventListener('click', (e) => { if (e.target.closest('[data-stop-follow]')) vehicles.stopFollow(); });
yearReport = createYearReport({ rootEl: $('yearReport'), getGame: () => game, startYear: START_YEAR, formatYen: yen, formatPeople: people });
const farePops = createFarePops({ map, maplibregl, getGame: () => game, isActive: () => speed > 0 && vehicles.isEnabled() });
farePops.start();
const demandLayer = createDemandLayer(map, { legendEl: $('demandLegend'), formatPeople: people });
stationOD = createStationODLayer(map);
inspectHighlight = createInspectHighlightLayer(map);
layerFilter = createLayerFilter({
  map,
  buttonEl: $('layerFilterBtn'),
  panelEl: $('layerFilterPanel'),
  drawerEl: $('layerDrawer'),
  isOverlayActive: () => activeOverlay !== 'normal',
  onOpenChange: () => renderOverlayLegend(),
  onChange: () => refreshLabels(),
});
$('layerDrawer')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-ld-close]')) layerFilter.setOpen(false);
});
$('demandBtn')?.addEventListener('click', () => {
  demandLayer.setEnabled(!demandLayer.isEnabled(), game?.world);
  $('demandBtn').classList.toggle('on', demandLayer.isEnabled());
});
const chirper = createChirper({
  buttonEl: $('chirpBtn'),
  panelEl: $('chirpPanel'),
  slotEl: $('chirpSlot'),
  getGame: () => game,
  startYear: START_YEAR,
});
const lineEditor = createLineEditor({
  getGame: () => game,
  transitLayer,
  log,
  formatYen: yen,
  formatPeople: people,
  onTransitChanged: (ev) => onTransitChanged(ev),
});
// 系統の新設・変更・廃止：経路と運行量を再計算して路線図・収支を更新
// 車両の購入・売却・更新をログに出す（系統ごとに 1 行）
// 廃墟・空き家が増えはじめたらログに出す（同じ状況では繰り返さない）
let lastBad = 0;
function logAbandonment() {
  const b = game?.stats?.buildings;
  if (!b) return;
  const bad = b.vacant + b.abandoned;
  if (bad > 0 && bad >= lastBad * 2 + 2) log(`🏚️ 空き家・廃墟が ${bad} メッシュに増えました（原因：${b.cause.tax >= b.cause.svc ? '税率が高すぎる' : '公共サービス不足'}）`);
  if (bad >= lastBad * 2 + 2 || bad === 0) lastBad = bad;
}

// ライフライン不足の始まり・解消をログに出す（毎月は出さない）
let lastUtilShort = '';
function logUtilityShortage() {
  const u = game?.world?.utilities;
  if (!u) return;
  const key = u.short.join(',');
  if (key === lastUtilShort) return;
  const added = u.short.filter((k) => !lastUtilShort.split(',').includes(k));
  lastUtilShort = key;
  if (added.length) log(`⚠️ ${added.map((k) => UTILITY_TYPES[k].name).join('・')}が不足しています。新しい開発が止まります（建物ツール「🔌 ライフライン」）`);
  else if (!u.short.length) log('✅ ライフラインの不足が解消しました');
}

function logFleetEvents(evs) {
  if (!evs?.length || !game) return;
  for (const ev of evs) {
    const l = game.world.transit.get(ev.lineId);
    const st = STOCKS[ev.stockId];
    const unit = st?.unit === '編成' ? '編成' : (st?.unit || '両');
    const nm = l?.name || '系統';
    if (ev.kind === 'buy') log(`🚃 ${nm}：${st?.name || '車両'}を ${ev.cars}${unit} 購入（${yen(ev.cost)}）`);
    else if (ev.kind === 'sell') log(`${nm}：余った車両 ${ev.cars}${unit} を売却（+${yen(-ev.cost)}）`);
    else if (ev.kind === 'renew') log(`🔧 ${nm}：耐用年数を迎えた ${ev.cars}${unit} を新車に更新（${yen(ev.cost)}）`);
  }
}

function onTransitChanged({ created = null } = {}) {
  if (!game) return;
  recomputeAfterEdit(game);
  logFleetEvents(settleFleet(game));
  transitLayer.update(game.world, { force: true });
  demandLayer.refresh(game.world);
  refreshTop();
  if (selected) refreshInfo();
  if (govPanel.isOpen()) govPanel.render();
  renderedDockKey = null;
  refreshToolUI();
  scheduleSave();
  if (created) chirper.push({ kind: 'line', line: created });
}
$('vehicleBtn')?.addEventListener('click', () => {
  vehicles.setEnabled(!vehicles.isEnabled());
  $('vehicleBtn').classList.toggle('on', vehicles.isEnabled());
});

const tutorial = createTutorial({
  rootEl: $('tutorial'),
  buttonEl: $('tutorialBtn'),
  getGame: () => game,
  getTool: () => tools.getTool(),
  isGovOpen: () => govPanel.isOpen(),
  isChirpOpen: () => chirper.isOpen(),
});

const timelapse = createTimelapseController({
  map,
  panelEl: $('timelapsePanel'),
  toggleBtnEl: $('timelapseBtn'),
  getGame: () => game,
  formatPeople: people,
});

const share = createShareController({
  map,
  containerEl: $('shareModal'),
  toggleBtnEl: $('shareBtn'),
  getGame: () => game,
  formatYen: yen,
  formatPeople: people,
  getLabels: () => [...labelMarkers.values()].map((m) => ({ ll: [m.lon, m.lat], text: m.text })),
});

// ---------- マップイベント ----------
let rafId = 0;
const pendingSync = { full: false, buildings: false, streets: false, streetsForce: false };
let lastAutoMeshSync = 0;
let lastAutoBldSync = 0;
let lastAutoPanelSync = 0;

function flushPendingVisualSync({ force = false } = {}) {
  if (!game?.ready) return;
  const now = performance.now();
  if (pendingSync.full) {
    // 高速再生中はメッシュ・グラフ再送信を 350ms 間隔、3D 建物再構築を 1100ms 間隔に間引く
    if (!force && now - lastAutoMeshSync < 350) return;
    const doBuildings = force || (pendingSync.buildings && now - lastAutoBldSync >= 1100);
    pendingSync.full = false;
    pendingSync.streets = false;
    const forceStreets = pendingSync.streetsForce;
    pendingSync.streetsForce = false;
    if (doBuildings) pendingSync.buildings = false;
    refreshMesh({ skipBuildings: !doBuildings, forceStreets });
    refreshGraph({ force: false });
    lastAutoMeshSync = now;
    if (doBuildings) lastAutoBldSync = now;
  } else if (pendingSync.buildings) {
    if (!force && now - lastAutoBldSync < 1100) return;
    pendingSync.buildings = false;
    const z = map.getZoom();
    lastBldLod = bldLodFor(z);
    updateBuildingsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings, graph: game.world.graph, force: true });
    lastAutoBldSync = now;
  } else if (pendingSync.streets) {
    if (!force && now - lastAutoMeshSync < 280) return;
    pendingSync.streets = false;
    const forceStreets = pendingSync.streetsForce;
    pendingSync.streetsForce = false;
    updateLocalStreetsLayer(map, game.world.mesh, { zoom: map.getZoom(), streets: game.world.streets, force: forceStreets });
    lastAutoMeshSync = now;
  }
}

function ensureLoop() {
  if (!rafId && (speed > 0 || derivedRecomputeStepper || pendingSync.full || pendingSync.buildings || pendingSync.streets)) {
    lastT = performance.now();
    rafId = requestAnimationFrame(animate);
  }
}

map.on('load', async () => {
  initWorldLayers(map);
  initDayNight();
  collapseAttrib();
  map.on('resize', collapseAttrib);
  transitLayer.init();
  demandLayer.init();
  setOverlayMode(map, activeOverlay);
  layerFilter?.apply();
  vehicles.init(() => game?.world?.graph, () => game?.world?.transit, () => isWasdPanning || tools.isPainting());
  const saved = await loadSaved();
  game = saved ? await restoreGame(saved) : null;
  if (!game) {
    setLoading(null);
    const diff = await chooseDifficulty();
    game = await createNewGame(chosenRegion(), diff, { startMode: chosenStartMode });
    setLoading(null);
    refreshAll();
    map.resize();
    // 現代日本モードでは初心者チュートリアルを省いて即プレイ開始
    if (chosenStartMode !== 'modern' && tutorial.start()) setSpeed(0); else setSpeed(1);
    return;
  }
  setLoading(null);
  refreshAll();
  map.resize();
  setSpeed(1);
  tutorial.resume();
});

// ---------- ライト / ダークモード切替（見た目だけ・昼夜サイクルなし） ----------
let dayNight = null;
function initDayNight() {
  const btn = document.getElementById('dayNightBtn');
  dayNight = createDayNight({
    map,
    getOverlay: getOverlayMode,
    getZoning: isZoningHighlight,
    onTick: (s) => {
      if (!btn) return;
      const text = btn.dataset.iconOnly === '1' ? s.icon : `${s.icon} ${s.label}`;
      if (btn.textContent !== text) btn.textContent = text;
      btn.classList.toggle('on', s.mode === 'dark');
      btn.title = `表示テーマ：${DAYNIGHT_MODE_LABEL[s.mode]}（クリックでライト / ダーク切替）`;
    },
  });
  setPaintHook(() => dayNight?.refresh(true));
  btn?.addEventListener('click', () => {
    const m = dayNight.cycleMode();
    log(`表示テーマ：${DAYNIGHT_MODE_LABEL[m]}`);
  });
  window.__dayNight = dayNight;
  dayNight.refresh(true);
}

let isWasdPanning = false;

async function handleCameraSettle() {
  if (pendingSync.full || pendingSync.buildings || pendingSync.streets) {
    flushPendingVisualSync({ force: true });
  } else if (game?.world?.mesh?.size) {
    const z = map.getZoom();
    // 前回パディング範囲内に収まっており LOD 変化もない場合は再構築をスキップ
    updateMeshCellsOnly(map, game.world.mesh, { zoom: z, force: false });
    updateLocalStreetsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, force: false });
    updateBuildingsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings, graph: game.world.graph, force: false });
    lastMeshLodId = meshLodForZoom(z).id;
    lastBldLod = bldLodFor(z);
    lastStreetLod = streetLodFor(z);
  }
  if (game?.world?.graph && game.world.graph.edges.size > 600) {
    updateGraphLayers(map, game.world.graph, { force: false });
  }
  if (game && (game.world.graph.nodes.size > 150 || (game.world.buildings?.size || 0) > 80)) {
    refreshLabels();
  }
  const z = map.getZoom();
  refreshRefStationMarkers();
  if (z < 9) return;
  const b = map.getBounds();
  const vBox = { west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() };
  await ensureTerrain(vBox, 60);
  game?.world?.mesh?.refreshAllTerrain(vBox);
}

map.on('moveend', () => {
  if (isWasdPanning) return;
  handleCameraSettle();
});
map.on('sourcedata', (e) => {
  if (e.sourceId === 'gsivt' && e.isSourceLoaded && (lastRefGuideMode === 'rail' || lastRefGuideMode === 'rail_road' || lastRefGuideMode === 'stations')) {
    scheduleRefStationRefresh(180);
  }
});

// ---------- WASD / 矢印キーによる滑らかな連続パン ----------
const PAN_KEY_MAP = {
  KeyW: 'up',
  ArrowUp: 'up',
  KeyS: 'down',
  ArrowDown: 'down',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
};
const activePanKeys = new Set();
let panRafId = 0;
let panLastT = 0;
let panFast = false;

function stopWasdPan() {
  if (panRafId) {
    cancelAnimationFrame(panRafId);
    panRafId = 0;
  }
  const wasPanning = isWasdPanning;
  activePanKeys.clear();
  isWasdPanning = false;
  if (wasPanning) {
    handleCameraSettle();
    ensureLoop();
  }
}

function stepWasdPan(now) {
  panRafId = 0;
  if (!activePanKeys.size) {
    stopWasdPan();
    return;
  }
  const dt = Math.min(50, Math.max(4, now - panLastT)) / 1000;
  panLastT = now;

  let vx = 0, vy = 0;
  for (const code of activePanKeys) {
    const dir = PAN_KEY_MAP[code];
    if (dir === 'up') vy -= 1;
    else if (dir === 'down') vy += 1;
    else if (dir === 'left') vx -= 1;
    else if (dir === 'right') vx += 1;
  }
  if (vx !== 0 && vy !== 0) {
    vx *= Math.SQRT1_2;
    vy *= Math.SQRT1_2;
  }
  if (vx !== 0 || vy !== 0) {
    const pxPerSec = panFast ? 1150 : 620;
    isWasdPanning = true;
    map.panBy([vx * pxPerSec * dt, vy * pxPerSec * dt], { animate: false });
  }
  panRafId = requestAnimationFrame(stepWasdPan);
}

window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  panFast = e.shiftKey;
  if (PAN_KEY_MAP[e.code]) {
    if (e.code.startsWith('Arrow')) e.preventDefault();
    if (!activePanKeys.has(e.code)) {
      activePanKeys.add(e.code);
      if (!panRafId) {
        const now = performance.now();
        panLastT = now - 16;
        stepWasdPan(now);
      }
    }
  }
});

window.addEventListener('keyup', (e) => {
  panFast = e.shiftKey;
  if (activePanKeys.delete(e.code) && activePanKeys.size === 0) {
    stopWasdPan();
  }
});

window.addEventListener('blur', stopWasdPan);

map.on('zoom', () => {
  const z = map.getZoom();
  document.body.classList.toggle('hide-st-lbl', z < 10.5);
  if (game?.world?.graph && game.world.graph.edges.size > 600) {
    updateGraphLayers(map, game.world.graph, { force: false });
  }
  if (!game?.world?.mesh?.size) return;
  const nextLodId = meshLodForZoom(z).id;
  if (nextLodId !== lastMeshLodId) {
    refreshMesh();
    return;
  }
  if (bldLodFor(z) !== lastBldLod) {
    lastBldLod = bldLodFor(z);
    updateBuildingsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, buildings: game.world.buildings, graph: game.world.graph, force: true });
  }
  if (streetLodFor(z) !== lastStreetLod) {
    lastStreetLod = streetLodFor(z);
    updateLocalStreetsLayer(map, game.world.mesh, { zoom: z, streets: game.world.streets, force: true });
  }
});

// ---------- 時間進行 ----------
const MONTH_MS = 6000;
let speed = 0;
let acc = 0;
let lastT = performance.now();
let lastMonthProgQ = -1;
function syncMonthProgress() {
  const el = $('date');
  if (!el) return;
  el.classList.toggle('paused', speed === 0);
  const p = Math.max(0, Math.min(1, acc / MONTH_MS));
  const q = Math.round(p * 50);
  if (q !== lastMonthProgQ) {
    lastMonthProgQ = q;
    el.style.setProperty('--month-prog', (q / 50).toFixed(2));
  }
}
function setSpeed(s) {
  speed = s;
  if (s > 0) {
    cancelDerivedRecompute();
    lastT = performance.now();
  }
  vehicles.setPaused(s === 0);
  document.querySelectorAll('#speed button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === s));
  syncMonthProgress();
  if (s === 0 && game?.ready) {
    if ((pendingSync.full || pendingSync.buildings || pendingSync.streets) && !isWasdPanning && !map.isMoving() && !tools.isPainting()) {
      flushPendingVisualSync({ force: true });
    }
    refreshInfo();
    if (dashboard.isOpen()) dashboard.render();
    if (govPanel.isOpen() && !govPanel.isInteracting()) govPanel.render();
  }
  ensureLoop();
}
document.querySelectorAll('#speed button').forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))));
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape' && vehicles.isFollowing()) { vehicles.stopFollow(); return; }
  if (e.key === ' ') { setSpeed(speed ? 0 : 1); e.preventDefault(); }
  else if (e.key === 't' || e.key === 'T') {
    toggleTiltView();
  } else if (e.key === 'v' || e.key === 'V') {
    const idx = OVERLAY_MODES.findIndex((m) => m.id === activeOverlay);
    selectOverlay(OVERLAY_MODES[(idx + 1) % OVERLAY_MODES.length].id);
  } else if (e.key === 'm' || e.key === 'M') {
    audio.setMuted(!audio.isMuted());
    log(audio.isMuted() ? '🔇 サウンドをミュートしました（M で戻す）' : '🔊 サウンドを戻しました');
  } else if (e.key === 'g' || e.key === 'G') {
    dashboard.toggle();
  } else if (e.key === 'l' || e.key === 'L') {
    layerFilter?.toggle();
  } else if (e.key === 'f' || e.key === 'F') {
    govPanel.toggle();
  } else if (e.key === 'Escape' && layerFilter?.isOpen()) {
    layerFilter.setOpen(false);
  } else if (e.key === 'Escape' && yearReport?.isOpen()) {
    yearReport.hide();
  } else if (e.key === 'Escape' && dashboard.isOpen()) {
    dashboard.setOpen(false);
  } else if (e.key === 'Escape' && govPanel.isOpen()) {
    govPanel.setOpen(false);
  } else if (e.key === 'Escape' && share.isOpen()) {
    share.setOpen(false);
  }
});

function handleSimEvents(events) {
  chirper.onMonth(events);
  yearReport.onMonth();
  if (demandLayer.isEnabled() && game && game.monthIndex % 2 === 0) demandLayer.refresh(game.world);
  let milestoneHit = false;
  for (const ev of events || []) {
    if (ev.type === 'milestone') {
      milestoneHit = true;
      const m = ev.milestone;
      const unlock = ev.unlockNames?.length ? `🔓 ${ev.unlockNames.join('・')} が建設可能に` : '';
      audio.play('fanfare');
      if (ev.reward) setTimeout(() => audio.play('coins', { count: 6 }), 700);
      ceremony.show({ big: true, icon: m.icon, kicker: '称号昇格', title: m.title, sub: [`人口 ${people(m.pop)} 達成！`, ev.reward ? `国からの補助金 ${yen(ev.reward)}` : '', unlock].filter(Boolean).join('<br>') });
      log(`${m.icon} 称号「${m.title}」に昇格しました${ev.reward ? `（補助金 ${yen(ev.reward)}）` : ''}`);
    } else if (ev.type === 'achievement') {
      const a = ev.achievement;
      audio.play(ev.reward ? 'coins' : 'fanfare', { count: 4 });
      ceremony.show({ big: false, icon: a.icon, kicker: '実績解除', title: a.title, sub: ev.reward ? `ボーナス ${yen(ev.reward)}` : '' });
      log(`${a.icon} 実績「${a.title}」を達成（${yen(ev.reward)}）`);
    } else if (ev.type === 'warning') {
      log(`⚠️ ${ev.text}`);
    }
  }
  if (milestoneHit) {
    renderedDockKey = null;
    refreshToolUI();
    scheduleSave();
  }
}

const SLICED_CELL_THRESHOLD = 4000;
const simRunner = createSimRunner();
let lastOverviewSync = 0;

let derivedRecomputeStepper = null;
let derivedRecomputeTimer = null;
function cancelDerivedRecompute() {
  if (derivedRecomputeTimer) { clearTimeout(derivedRecomputeTimer); derivedRecomputeTimer = null; }
  derivedRecomputeStepper = null;
}

function recomputeAfterEdit(g = game) {
  if (!g) return;
  cancelDerivedRecompute();
  const isLarge = g.world.mesh.size > 4000 || g.world.graph.nodes.size > 250;
  if (!isLarge) {
    recomputeDerivedState(g);
    return;
  }
  // 大規模マップでは編集のたびに全セル同期再計算（数秒フリーズ）せず、
  // 維持費・地方債・系統・建物道路接続だけ即時反映。再生中は通常 simRunner が処理し、
  // 一時停止中は操作が落ち着いてから 12ms フレーム分割で非ブロッキング再計算する
  recomputeLightDerivedState(g);
  if (speed === 0) {
    derivedRecomputeTimer = setTimeout(() => {
      derivedRecomputeTimer = null;
      if (!game || game !== g || speed > 0) return;
      derivedRecomputeStepper = createDerivedRecomputeStepper(g);
      ensureLoop();
    }, 450);
  }
}

function finishMonth(y0, res) {
  handleSimEvents(res?.events);
  logFleetEvents(res?.fleetEvents);
  logUtilityShortage();
  logAbandonment();
  if (yearOf() !== y0) scheduleSave();
  return res;
}

function stepMonthNow() {
  const y0 = yearOf();
  return finishMonth(y0, stepSimulation(game));
}

function animate(now) {
  rafId = 0;
  const dt = Math.min(200, Math.max(0, now - lastT));
  lastT = now;

  if (speed === 0 && derivedRecomputeStepper && game?.ready && !tools.isPainting() && !isWasdPanning && !map.isMoving()) {
    const r = derivedRecomputeStepper.stepBudget(12);
    if (r.done) {
      derivedRecomputeStepper = null;
      if (!r.aborted) {
        refreshTop();
        refreshInfo();
        if (dashboard.isOpen()) dashboard.render();
        if (govPanel.isOpen() && !govPanel.isInteracting()) govPanel.render();
        if (getOverlayMode() !== 'normal') pendingSync.full = true;
      }
    }
  }

  if (speed && game?.ready && !tools.isPainting() && !isWasdPanning && !map.isMoving()) {
    // 1フレームにシミュレーションが溜まりすぎて画面が固まるのを防ぐ（大規模都市は協調的フレーム分割）
    acc = Math.min(acc + dt * speed, MONTH_MS * 2.5);
    let ticked = false;
    let totalStreetsAdded = 0;

    if (game.world.mesh.size >= SLICED_CELL_THRESHOLD || simRunner.inProgress()) {
      simRunner.setGame(game);
      if (acc >= MONTH_MS || simRunner.inProgress()) {
        const y0 = yearOf();
        const out = simRunner.stepBudget(14, game);
        if (out.done) {
          acc = Math.max(0, acc - MONTH_MS);
          const res = finishMonth(y0, out.result);
          totalStreetsAdded += res?.streetsAdded || 0;
          ticked = true;
        }
      }
    } else {
      let stepsRun = 0;
      const simStart = performance.now();
      while (acc >= MONTH_MS && stepsRun < 2) {
        acc -= MONTH_MS;
        const res = stepMonthNow();
        totalStreetsAdded += res?.streetsAdded || 0;
        ticked = true;
        stepsRun++;
        if (performance.now() - simStart > 22) break;
      }
    }

    if (ticked) {
      refreshTop();
      if (now - lastAutoPanelSync >= 400) {
        if (selected) {
          refreshInfo();
        } else {
          const ovInterval = game.world.mesh.size >= SLICED_CELL_THRESHOLD ? 2500 : 1200;
          if (now - lastOverviewSync >= ovInterval) {
            refreshInfo();
            lastOverviewSync = now;
          }
        }
        if (dashboard.isOpen()) dashboard.render();
        if (govPanel.isOpen() && !govPanel.isInteracting()) govPanel.render();
        lastAutoPanelSync = now;
      }
      if (game.world.buildings) updateBuildingAccessMarkers(map, game.world.buildings);
      timelapse.refresh();
      if (totalStreetsAdded > 0 || game.world.streets?.hasFreshSegments) {
        pendingSync.streetsForce = true;
      }
      const meshSyncEvery = game.world.mesh.size >= 40000 && getOverlayMode() === 'normal' ? 6 : 2;
      if (game.monthIndex % meshSyncEvery === 0) {
        pendingSync.full = true;
        pendingSync.buildings = true;
      } else if (pendingSync.streetsForce) {
        pendingSync.streets = true;
      }
    }
    syncMonthProgress();
  }

  // カメラ操作・アニメーション中は重たい GeoJSON 再送信を保留し、操作終了後に反映してカクつきを防ぐ
  if ((pendingSync.full || pendingSync.buildings || pendingSync.streets) && !isWasdPanning && !map.isMoving() && !tools.isPainting()) {
    flushPendingVisualSync();
  }

  if (speed > 0 || simRunner.inProgress() || derivedRecomputeStepper || pendingSync.full || pendingSync.buildings || pendingSync.streets) {
    rafId = requestAnimationFrame(animate);
  }
}

// ---------- リセット・ロード ----------
// 盤面を差し替える前に、表示・ツール・パネルの状態を片付ける
function resetViewState() {
  cancelDerivedRecompute();
  acc = 0;
  setSpeed(0);
  simRunner.reset(null);
  pendingSync.full = false;
  pendingSync.buildings = false;
  pendingSync.streets = false;
  pendingSync.streetsForce = false;
  game.ready = false;
  for (const entry of labelMarkers.values()) entry.marker.remove();
  labelMarkers.clear();
  clearRefStationMarkers();
  tools.clearHistory();
  dashboard.setOpen(false);
  govPanel.setOpen(false);
  yearReport?.hide();
  if (timelapse.isOpen()) timelapse.setOpen(false);
  vehicles.reset();
  lineEditor.reset();
  transitLayer.invalidate();
  chirper.reset();
  selected = null;
  overviewOpen = false;
  syncSideVisibility();
  inspectHighlight?.sync(null, null);
}

// スロット・ファイルから読み込んだセーブで盤面を差し替える
async function loadGameData(data) {
  resetViewState();
  const g = await restoreGame(data);
  if (!g) {
    setLoading(null);
    return false;
  }
  game = g;
  renderedDockKey = null;
  setLoading(null);
  saveNow();
  refreshAll();
  setSpeed(1);
  return true;
}

const saveMenu = createSaveMenu({
  map,
  containerEl: $('saveModal'),
  getGame: () => game,
  onLoad: loadGameData,
  formatYen: yen,
  formatPeople: people,
  log,
});
$('saveBtn')?.addEventListener('click', () => saveMenu.toggle());
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveMenu.toggle(); }
  else if (e.key === 'Escape' && saveMenu.isOpen()) saveMenu.setOpen(false);
});

$('newGameBtn').addEventListener('click', async () => {
  const b = $('newGameBtn');
  if (!b.dataset.armed) {
    b.dataset.armed = '1'; b.textContent = 'もう一度押すと消えます';
    setTimeout(() => { delete b.dataset.armed; b.textContent = '最初からやり直す'; }, 3000);
    return;
  }
  delete b.dataset.armed; b.textContent = '最初からやり直す';
  resetViewState();
  await idbDelete(SAVE_KEY);
  const diff = await chooseDifficulty();
  game = await createNewGame(chosenRegion(), diff, { startMode: chosenStartMode });
  renderedDockKey = null;
  setLoading(null);
  refreshAll();
  if (chosenStartMode !== 'modern' && tutorial.start()) setSpeed(0); else setSpeed(1);
});

window.addEventListener('beforeunload', saveNow);
