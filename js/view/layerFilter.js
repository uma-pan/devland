// マップ表示要素（レイヤー）の表示/非表示フィルタ＆凡例コントローラ
// 高速道路・一般道・新幹線・在来線・運行系統・駅ドット・ラベル・用途地域・建物・警告・行政界を個別に切替できる
import { syncBuildingDimensionMode } from './mapLayers.js';

const HIGHWAY_KINDS = ['highway', 'highway_wide', 'bypass', 'ramp'];
const ROAD_KINDS = ['arterial', 'avenue', 'local_road'];
const SHINKANSEN_KINDS = ['shinkansen'];
const RAIL_KINDS = ['rail', 'commuter_rail', 'local_rail', 'subway', 'tram', 'monorail'];

export const LAYER_ITEMS = [
  { key: 'highway',    label: '高速道路',           desc: '高速・都市高速・IC',    swatch: 'sw-highway' },
  { key: 'road',       label: '一般道・国道',       desc: '国道・幹線・生活道路',  swatch: 'sw-road' },
  { key: 'shinkansen', label: '新幹線',             desc: '新幹線路線・新幹線駅',  swatch: 'sw-shinkansen' },
  { key: 'rail',       label: '在来線・地下鉄',     desc: 'JR・私鉄・地下鉄・LRT', swatch: 'sw-rail' },
  { key: 'transit',    label: '運行系統（色帯）',   desc: '路線ごとのカラー表示',  swatch: 'sw-transit' },
  { key: 'hubs',       label: '駅・IC・港・空港点', desc: '丸アイコン',            swatch: 'sw-hubs' },
  { key: 'labels',     label: '駅名・施設名ラベル', desc: '地図上の文字表示',      swatch: 'sw-labels' },
  { key: 'zoning',     label: '用途地域（街の色）', desc: '住商工農メッシュ',      swatch: 'sw-zoning' },
  { key: 'buildings',  label: '建物（2.5D・施設）', desc: '立体ビル・特別建物',    swatch: 'sw-buildings' },
  { key: 'warnings',   label: '踏切・未接続警告',   desc: '黄黒の踏切・赤アイコン', swatch: 'sw-warnings' },
  { key: 'borders',    label: '行政界',             desc: '都道府県・市区町村界',  swatch: 'sw-borders' },
];

export const LAYER_PRESETS = [
  {
    id: 'all',
    label: 'すべて',
    state: { highway: true, road: true, shinkansen: true, rail: true, transit: true, hubs: true, labels: true, zoning: true, buildings: true, warnings: true, borders: true },
  },
  {
    id: 'clean',
    label: 'すっきり',
    state: { highway: true, road: false, shinkansen: true, rail: true, transit: false, hubs: true, labels: true, zoning: false, buildings: false, warnings: false, borders: true },
  },
  {
    id: 'rail',
    label: '鉄道のみ',
    state: { highway: false, road: false, shinkansen: true, rail: true, transit: true, hubs: true, labels: true, zoning: false, buildings: false, warnings: false, borders: true },
  },
  {
    id: 'road',
    label: '道路のみ',
    state: { highway: true, road: true, shinkansen: false, rail: false, transit: false, hubs: true, labels: true, zoning: false, buildings: false, warnings: false, borders: true },
  },
  {
    id: 'urban',
    label: '街・用途',
    state: { highway: false, road: true, shinkansen: false, rail: false, transit: false, hubs: false, labels: false, zoning: true, buildings: true, warnings: false, borders: true },
  },
];

// 各 infra-edges ベースレイヤーの初期フィルタ定義（mapLayers.js と一致）
const INFRA_EDGE_BASE_FILTERS = [
  ['infra-underground-casing', ['==', ['get', 'grade'], 'underground']],
  ['infra-underground',        ['==', ['get', 'grade'], 'underground']],
  ['infra-elevated-deck',      ['==', ['get', 'grade'], 'elevated']],
  ['infra-casing',             ['!=', ['get', 'grade'], 'underground']],
  ['infra-edges',              ['!=', ['get', 'grade'], 'underground']],
  ['infra-road-divider',       ['all', ['==', ['get', 'hasDivider'], true], ['!=', ['get', 'grade'], 'underground']]],
  ['infra-road-trees',         ['==', ['get', 'tr'], 1]],
  ['infra-road-wall',          ['==', ['get', 'nw'], 1]],
  ['infra-road-buslane',       ['==', ['get', 'bl'], 1]],
  ['infra-overpass-casing',    ['>', ['get', 'ovp'], 0]],
  ['infra-overpass',           ['>', ['get', 'ovp'], 0]],
  ['infra-overpass-divider',   ['all', ['==', ['get', 'ovp'], 2], ['==', ['get', 'hasDivider'], true]]],
  ['infra-oneway',             ['all', ['==', ['get', 'oneway'], true], ['!=', ['get', 'grade'], 'underground']]],
  ['infra-rail-ties',          ['all', ['==', ['get', 'mode'], 'rail'], ['!=', ['get', 'grade'], 'underground']]],
];

const SIMPLE_LAYER_GROUPS = {
  road:      ['local-streets-casing', 'local-streets', 'infra-junctions', 'junction-badges'],
  transit:   ['transit-lines', 'transit-bus', 'transit-ferry', 'bus-stops'],
  zoning:    ['mesh-fill', 'mesh-line', 'districts-fill', 'landmods-fill'],
  warnings:  ['infra-crossings-bg', 'infra-crossings-dot', 'bld-unconnected', 'bld-unconnected-mark'],
  borders:   ['admin-pref-border', 'admin-muni-border', 'districts-line'],
};

function defaultState() {
  const s = {};
  for (const it of LAYER_ITEMS) s[it.key] = true;
  return s;
}

function loadSavedState(storageKey) {
  const base = defaultState();
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return base;
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object') {
      for (const it of LAYER_ITEMS) {
        if (typeof obj[it.key] === 'boolean') base[it.key] = obj[it.key];
      }
    }
  } catch (e) { /* ストレージ無効環境 */ }
  return base;
}

function saveState(storageKey, state) {
  try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch (e) { /* 無視 */ }
}

export function buildAllowedEdgeKinds(state) {
  const kinds = [];
  if (state.highway) kinds.push(...HIGHWAY_KINDS);
  if (state.road) kinds.push(...ROAD_KINDS);
  if (state.shinkansen) kinds.push(...SHINKANSEN_KINDS);
  if (state.rail) kinds.push(...RAIL_KINDS);
  return kinds;
}

export function buildAllowedNodeKinds(state) {
  const kinds = ['port', 'airport'];
  if (state.highway) kinds.push('ic');
  if (state.shinkansen) kinds.push('shinkansen_station');
  if (state.rail) kinds.push('station');
  return kinds;
}

export function createLayerFilter({ map, buttonEl, panelEl, drawerEl = null, isOverlayActive = () => false, onOpenChange = () => {}, onChange = () => {}, storageKey = 'devland:layerFilter:v1' }) {
  const state = loadSavedState(storageKey);
  let open = false;

  const setVis = (id, on) => {
    if (map?.getLayer?.(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  };

  function apply() {
    if (!map) return;

    // 1. 単純グループ（レイヤー単位で visibility を切替）
    for (const [key, ids] of Object.entries(SIMPLE_LAYER_GROUPS)) {
      const on = !!state[key];
      for (let i = 0; i < ids.length; i++) setVis(ids[i], on);
    }

    // 1b. 建物（2D フットプリント / 2.5D 立体モデルを現在の pitch に合わせて切替）
    syncBuildingDimensionMode(map, { visible: !!state.buildings });

    // 2. 骨格インフラ（高速 / 一般道 / 新幹線 / 在来線 を kind フィルタで個別切替）
    const allowedEdges = buildAllowedEdgeKinds(state);
    const anyEdge = allowedEdges.length > 0;
    const allEdges = state.highway && state.road && state.shinkansen && state.rail;
    const kindFilter = ['in', ['get', 'kind'], ['literal', allowedEdges]];

    for (let i = 0; i < INFRA_EDGE_BASE_FILTERS.length; i++) {
      const [id, baseFilter] = INFRA_EDGE_BASE_FILTERS[i];
      if (!map.getLayer?.(id)) continue;
      if (!anyEdge) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }
      // 道路付帯設備は一般道 OFF なら非表示
      if ((id === 'infra-road-trees' || id === 'infra-road-wall' || id === 'infra-road-buslane') && !state.road) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }
      // 枕木は新幹線・在来線の両方が OFF なら非表示（オーバーレイ側で非表示の場合もあるのでここでは kindFilter のみ更新）
      if (id === 'infra-rail-ties' && !state.shinkansen && !state.rail) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }
      if (id === 'infra-road-divider' && !state.highway && !state.road) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }
      if (id !== 'infra-rail-ties' && id !== 'infra-road-divider') {
        map.setLayoutProperty(id, 'visibility', 'visible');
      }
      map.setFilter(id, allEdges ? baseFilter : ['all', baseFilter, kindFilter]);
    }

    // 3. 駅・IC・港・空港ドット + 駅ホーム枠
    const allowedNodes = buildAllowedNodeKinds(state);
    if (map.getLayer?.('infra-nodes')) {
      if (!state.hubs) {
        map.setLayoutProperty('infra-nodes', 'visibility', 'none');
      } else {
        map.setLayoutProperty('infra-nodes', 'visibility', 'visible');
        map.setFilter('infra-nodes', ['all', ['==', ['get', 'isFacility'], true], ['in', ['get', 'kind'], ['literal', allowedNodes]]]);
      }
    }
    const platFilter = ['in', ['get', 'kind'], ['literal', allowedNodes.filter((k) => k === 'station' || k === 'shinkansen_station')]];
    const showPlat = !!state.hubs && (!!state.rail || !!state.shinkansen);
    for (const pid of ['station-platforms-fill', 'station-platforms-line']) {
      if (!map.getLayer?.(pid)) continue;
      map.setLayoutProperty(pid, 'visibility', showPlat ? 'visible' : 'none');
      if (showPlat) map.setFilter(pid, platFilter);
    }

    // 4. 乗換連絡通路（鉄道系または駅ドットが両方 OFF なら隠す）
    const showPassages = state.hubs && (state.rail || state.shinkansen);
    for (const pid of ['passages-walk', 'passages-concourse', 'passages-deck']) setVis(pid, showPassages);
  }

  function activePresetId() {
    for (const p of LAYER_PRESETS) {
      if (LAYER_ITEMS.every((it) => !!state[it.key] === !!p.state[it.key])) return p.id;
    }
    return null;
  }

  function updateButton() {
    if (!buttonEl) return;
    const total = LAYER_ITEMS.length;
    const onCount = LAYER_ITEMS.reduce((a, it) => a + (state[it.key] ? 1 : 0), 0);
    const filtered = onCount < total;
    const ovOn = !!isOverlayActive();
    if (drawerEl) {
      buttonEl.textContent = filtered ? `🗺️ レイヤー (${onCount}/${total})` : '🗺️ レイヤー';
    } else {
      buttonEl.textContent = filtered ? `🗂 表示 (${onCount}/${total})` : '🗂 表示';
    }
    buttonEl.classList.toggle('on', open || filtered || ovOn);
    buttonEl.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function renderPanel() {
    if (!panelEl) return;
    const curPreset = activePresetId();
    const allOn = LAYER_ITEMS.every((it) => !!state[it.key]);
    if (!panelEl.firstElementChild) {
      const presetsHtml = LAYER_PRESETS.map((p) => {
        const tip = p.id === 'all' ? (allOn ? ' title="もう一度押すとすべて非表示"' : ' title="押すとすべて表示"') : '';
        return `<button type="button" class="lf-preset${curPreset === p.id ? ' on' : ''}" data-lf-preset="${p.id}"${tip}>${p.label}</button>`;
      }).join('');
      const rowsHtml = LAYER_ITEMS.map((it) => {
        const on = !!state[it.key];
        return `<label class="lf-row${on ? ' on' : ''}">
          <input type="checkbox" data-lf-key="${it.key}"${on ? ' checked' : ''}>
          <span class="lf-swatch ${it.swatch}" aria-hidden="true"></span>
          <span class="lf-txt"><b>${it.label}</b><small>${it.desc}</small></span>
        </label>`;
      }).join('');
      const headHtml = drawerEl
        ? ''
        : `<div class="lf-head"><strong>🗂 表示する要素・凡例</strong><button type="button" class="lf-close" data-lf-close="1" aria-label="閉じる">✕</button></div>`;
      panelEl.innerHTML = `${headHtml}
      <div class="lf-presets" role="group" aria-label="表示プリセット">${presetsHtml}</div>
      <div class="lf-list">${rowsHtml}</div>`;
      return;
    }
    panelEl.querySelectorAll('[data-lf-preset]').forEach((b) => {
      const id = b.dataset.lfPreset;
      b.classList.toggle('on', id === curPreset);
      if (id === 'all') {
        b.title = allOn ? 'もう一度押すとすべて非表示' : '押すとすべて表示';
      }
    });
    panelEl.querySelectorAll('input[data-lf-key]').forEach((cb) => {
      const on = !!state[cb.dataset.lfKey];
      cb.checked = on;
      cb.closest('.lf-row')?.classList.toggle('on', on);
    });
  }

  function setOpen(next) {
    open = !!next;
    if (drawerEl) {
      drawerEl.hidden = !open;
      if (panelEl) {
        panelEl.hidden = false;
        if (open) renderPanel();
      }
    } else if (panelEl) {
      panelEl.hidden = !open;
      if (open) renderPanel();
    }
    updateButton();
    onOpenChange(open);
  }

  function commit() {
    saveState(storageKey, state);
    apply();
    updateButton();
    if (open) renderPanel();
    onChange(state);
  }

  function set(key, val) {
    if (!(key in state)) return;
    state[key] = !!val;
    commit();
  }

  function setAll(val) {
    const on = !!val;
    for (const it of LAYER_ITEMS) state[it.key] = on;
    commit();
  }

  function applyPreset(presetId) {
    if (presetId === 'all') {
      const allOn = LAYER_ITEMS.every((it) => !!state[it.key]);
      setAll(!allOn);
      return;
    }
    const p = LAYER_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    for (const it of LAYER_ITEMS) state[it.key] = !!p.state[it.key];
    commit();
  }

  function allowsNodeLabel(nd) {
    if (!state.labels) return false;
    if (!nd) return false;
    if (nd.kind === 'shinkansen_station') return !!state.shinkansen;
    if (nd.kind === 'station') return !!state.rail;
    if (nd.kind === 'ic') return !!state.highway;
    return true; // port, airport
  }

  function allowsBuildingLabel() {
    return !!state.labels && !!state.buildings;
  }

  if (buttonEl) {
    buttonEl.addEventListener('click', (e) => {
      e.stopPropagation();
      setOpen(!open);
    });
  }
  if (panelEl) {
    panelEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('[data-lf-close]')) { setOpen(false); return; }
      const pBtn = e.target.closest('[data-lf-preset]');
      if (pBtn) { applyPreset(pBtn.dataset.lfPreset); return; }
    });
    panelEl.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-lf-key]');
      if (!cb) return;
      set(cb.dataset.lfKey, cb.checked);
    });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      if (!open) return;
      if (drawerEl?.contains(e.target) || panelEl?.contains(e.target) || buttonEl?.contains(e.target)) return;
      setOpen(false);
    });
  }

  updateButton();

  return {
    apply,
    set,
    setAll,
    applyPreset,
    setOpen,
    updateButton,
    toggle: () => setOpen(!open),
    isOpen: () => open,
    isOn: (key) => !!state[key],
    allowsNodeLabel,
    allowsBuildingLabel,
    getState: () => ({ ...state }),
  };
}
