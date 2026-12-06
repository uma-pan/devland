// タイムラプス・前後比較パネル：年次スナップショット（1km 人口）をスライダーで再生し、
// 「人口」表示と「現在との増減」表示を切り替える
import { TAZ_STRIDE, START_YEAR } from '../config/constants.js';
import { gridBoundsPoly } from '../model/grid.js';
import { decodeSnapshot, currentTazPop } from '../sim/timelapse.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const AREA_KM2 = (TAZ_STRIDE * 0.25) ** 2;

const POP_COLOR = [
  'interpolate', ['linear'], ['get', 'den'],
  0, 'rgba(247,244,232,0)', 300, '#fef3c7', 2000, '#fde047', 8000, '#fb923c', 18000, '#e11d48', 30000, '#7e22ce',
];
const DIFF_COLOR = [
  'interpolate', ['linear'], ['get', 'diff'],
  -3000, '#2563eb', -300, '#93c5fd', 0, '#f8fafc', 300, '#86efac', 3000, '#16a34a', 12000, '#14532d',
];

export function createTimelapseController({ map, panelEl, toggleBtnEl, getGame, formatPeople, onOpenChange = () => {} }) {
  let open = false;
  let mode = 'pop'; // 'pop' | 'diff'
  let idx = 0; // スナップショット index（末尾+1 = 現在）
  let playing = 0;
  const polyCache = new Map();

  function ensureLayer() {
    if (map.getSource('timelapse')) return;
    map.addSource('timelapse', { type: 'geojson', data: EMPTY });
    const before = map.getLayer('infra-casing') ? 'infra-casing' : undefined;
    map.addLayer({
      id: 'timelapse-fill',
      type: 'fill',
      source: 'timelapse',
      layout: { visibility: 'none' },
      paint: { 'fill-color': POP_COLOR, 'fill-opacity': 0.82, 'fill-outline-color': 'rgba(255,255,255,0.25)' },
    }, before);
  }

  function frames(game) {
    const snaps = game.snapshots || [];
    return [...snaps.map((s) => ({ m: s.m, pop: s.pop, get: () => decodeSnapshot(s) })),
      { m: game.monthIndex, pop: game.stats?.pop || 0, get: () => currentTazPop(game.world.mesh), now: true }];
  }

  function poly(key) {
    let p = polyCache.get(key);
    if (!p) {
      const [tx, ty] = key.split(',').map(Number);
      p = [gridBoundsPoly(tx * TAZ_STRIDE, ty * TAZ_STRIDE, TAZ_STRIDE)];
      polyCache.set(key, p);
    }
    return p;
  }

  function draw() {
    const game = getGame();
    if (!game || !open) return;
    const fr = frames(game);
    idx = Math.max(0, Math.min(fr.length - 1, idx));
    const cur = fr[idx].get();
    const now = mode === 'diff' ? fr[fr.length - 1].get() : null;
    const features = [];
    const keys = new Set(cur.keys());
    if (now) for (const k of now.keys()) keys.add(k);
    for (const k of keys) {
      const a = cur.get(k) || 0;
      const props = mode === 'diff' ? { diff: (now.get(k) || 0) - a } : { den: a / AREA_KM2 };
      if (mode === 'pop' && a <= 0) continue;
      if (mode === 'diff' && props.diff === 0) continue;
      features.push({ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: poly(k) } });
    }
    map.getSource('timelapse')?.setData({ type: 'FeatureCollection', features });
    map.setPaintProperty('timelapse-fill', 'fill-color', mode === 'diff' ? DIFF_COLOR : POP_COLOR);
    renderPanel(fr);
  }

  const labelOf = (m) => `${START_YEAR + Math.floor(m / 12)}年${(m % 12) + 1}月`;

  function renderPanel(fr) {
    const f = fr[idx];
    const last = fr[fr.length - 1];
    const delta = last.pop - f.pop;
    panelEl.innerHTML = `<div class="tl-head">
        <b>⏳ タイムラプス</b>
        <div class="seg tl-mode">
          <button type="button" data-tl-mode="pop" class="${mode === 'pop' ? 'on' : ''}">人口</button>
          <button type="button" data-tl-mode="diff" class="${mode === 'diff' ? 'on' : ''}">現在との差</button>
        </div>
        <button type="button" class="tl-close" data-tl-close title="閉じる">✕</button>
      </div>
      ${fr.length < 2 ? '<p class="muted small">1年ごとに街の姿を記録します。時間を進めると再生できるようになります。</p>' : `
      <div class="tl-row">
        <button type="button" class="tl-play" data-tl-play>${playing ? '❚❚' : '▶'}</button>
        <input type="range" min="0" max="${fr.length - 1}" value="${idx}" data-tl-range>
      </div>`}
      <div class="tl-meta"><b>${labelOf(f.m)}${f.now ? '（現在）' : ''}</b>　人口 ${formatPeople(f.pop)}
        ${mode === 'diff' && !f.now ? `<span class="${delta >= 0 ? 'plus' : 'minus'}">→ 現在まで ${delta >= 0 ? '+' : '−'}${formatPeople(Math.abs(delta))}</span>` : ''}</div>
      <div class="lg-bar" style="background:${mode === 'diff'
        ? 'linear-gradient(90deg,#2563eb,#93c5fd,#f8fafc,#86efac,#16a34a,#14532d)'
        : 'linear-gradient(90deg,#fef3c7,#fde047,#fb923c,#e11d48,#7e22ce)'}"></div>
      <div class="lg-scale"><span>${mode === 'diff' ? '減少' : '低密度'}</span><span>${mode === 'diff' ? 'その後に成長' : '高密度'}</span></div>`;
  }

  function stopPlay() {
    if (playing) clearInterval(playing);
    playing = 0;
  }

  function setOpen(next) {
    open = !!next;
    panelEl.hidden = !open;
    toggleBtnEl?.classList.toggle('on', open);
    ensureLayer();
    map.setLayoutProperty('timelapse-fill', 'visibility', open ? 'visible' : 'none');
    if (open) {
      const game = getGame();
      idx = game ? frames(game).length - 1 : 0;
      if (game && frames(game).length > 1) idx = 0;
      draw();
    } else {
      stopPlay();
    }
    onOpenChange(open);
  }

  toggleBtnEl?.addEventListener('click', () => setOpen(!open));
  panelEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-tl-close]')) { setOpen(false); return; }
    const m = e.target.closest('[data-tl-mode]');
    if (m) { mode = m.dataset.tlMode; draw(); return; }
    if (e.target.closest('[data-tl-play]')) {
      if (playing) { stopPlay(); draw(); return; }
      const game = getGame();
      if (!game) return;
      if (idx >= frames(game).length - 1) idx = 0;
      playing = setInterval(() => {
        const n = frames(getGame()).length;
        if (idx >= n - 1) { stopPlay(); draw(); return; }
        idx++;
        draw();
      }, 650);
      draw();
    }
  });
  panelEl.addEventListener('input', (e) => {
    const r = e.target.closest('[data-tl-range]');
    if (!r) return;
    stopPlay();
    idx = Number(r.value);
    draw();
  });

  return {
    isOpen: () => open,
    setOpen,
    toggle: () => setOpen(!open),
    // 月が進んだときに「現在」フレームを更新（現在表示中のみ）
    refresh() {
      if (!open || playing) return;
      const game = getGame();
      if (game && idx >= frames(game).length - 2) draw();
    },
  };
}
