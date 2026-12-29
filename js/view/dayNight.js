// 昼夜の見た目（D8）。時刻に応じて空の色・光源・地面の暗さ・ビルの窓明かり・街灯・車両の灯火を変える。
// 見た目だけでシミュレーション（需要・交通・収支）には一切影響しない。
// 時刻はゲーム内の「見た目の時計」：進行中は等倍で 1 日 ≒ 4 分、一時停止中は止まる。
// モード：cycle（時刻が進む）・day（常に昼）・night（常に夜）・real（端末の現在時刻）
import { MESH_ZONES } from '../config/constants.js';

function footprint2dExpr() {
  const expr = ['match', ['get', 'z']];
  for (const [code, def] of Object.entries(MESH_ZONES)) {
    expr.push(code, def.footprint || def.color);
  }
  expr.push('#e2e8f0');
  return expr;
}

export const DAY_REAL_SEC = 240;
export const THEME_MODES = ['light', 'dark'];
export const THEME_LABEL = { light: 'ライト', dark: 'ダーク' };
export const THEME_ICON = { light: '☀️', dark: '🌙' };
export const DAYNIGHT_MODES = ['cycle', 'day', 'night', 'real'];
export const DAYNIGHT_MODE_LABEL = { light: 'ライトモード', dark: 'ダークモード', cycle: '時刻が進む', day: 'ライトモード', night: 'ダークモード', real: '現在時刻' };
const MODE_ICON = { light: '☀️', dark: '🌙', cycle: '🕐', day: '☀️', night: '🌙', real: '⌚' };
const FIXED_HOUR = { light: 13, dark: 22, day: 13, night: 22 };

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function nextMode(mode) {
  const i = DAYNIGHT_MODES.indexOf(mode);
  return DAYNIGHT_MODES[(i + 1) % DAYNIGHT_MODES.length];
}

// 進行中の経過（実時間ミリ秒 × 速度）で時刻を進める
export function advanceHour(hour, dtMs, speed) {
  if (!(speed > 0) || !(dtMs > 0)) return hour;
  const h = hour + (dtMs / 1000) * speed * (24 / DAY_REAL_SEC);
  return ((h % 24) + 24) % 24;
}

export function hourForMode(mode, cycleHour, now = new Date()) {
  if (mode === 'light' || mode === 'dark' || mode === 'day' || mode === 'night') return FIXED_HOUR[mode];
  if (mode === 'real') return now.getHours() + now.getMinutes() / 60;
  return cycleHour;
}

export function formatHour(h) {
  const t = Math.floor(((h % 24) + 24) % 24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export const modeIcon = (mode) => MODE_ICON[mode] || MODE_ICON.cycle;

function hexToRgb(h) {
  const s = h.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}
export function mixHex(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b), k = clamp(t, 0, 1);
  return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * k).toString(16).padStart(2, '0')).join('');
}

// 太陽の高さ（−1〜1）：6 時に日の出・18 時に日の入り
export const sunElevation = (h) => Math.sin((Math.PI * (h - 6)) / 12);

// 時刻 → 見た目の状態
//  night：夜の濃さ（0＝昼・1＝深夜）、dusk：朝焼け・夕焼けの強さ（0〜1）
export function phaseFor(hour) {
  const e = sunElevation(hour);
  const night = clamp((0.08 - e) / 0.3, 0, 1);
  const dusk = clamp(1 - Math.abs(e - 0.02) / 0.22, 0, 1) * (1 - night * 0.6);
  const evening = hour >= 12;
  const duskColor = evening ? '#ff9a5c' : '#ffc38a';
  const day = '#ffffff';
  let light = mixHex(day, duskColor, dusk);
  light = mixHex(light, '#8ea2ff', night);
  const sky = mixHex(mixHex('#8cc8f2', evening ? '#f4925f' : '#f6b38a', dusk), '#0a1230', night);
  const horizon = mixHex(mixHex('#d8ecfa', '#ffcf9e', dusk), '#1d2a55', night);
  const shade = mixHex(evening ? '#5a2a4a' : '#6a4a5a', '#081232', night);
  return {
    hour, night, dusk,
    light, lightIntensity: 0.48 - 0.2 * night + 0.04 * dusk,
    sky, horizon,
    // 地面に重ねる暗さ（ビル・道路・車両は上に描くので明かりが浮かぶ）
    shade, shadeOpacity: Math.min(0.62, 0.58 * night + 0.16 * dusk),
    // ビルの窓明かり・街灯・車両の灯火の強さ
    lights: clamp((night - 0.15) / 0.6, 0, 1),
  };
}

// 状態を少しだけ丸めて、細かい変化で毎回地図を描き直さない
export function phaseKey(p) {
  return `${Math.round(p.night * 40)}|${Math.round(p.dusk * 20)}|${p.hour >= 12 ? 1 : 0}`;
}

// ---------- 地図への反映（MapLibre） ----------
const SHADE_ID = 'daynight-shade';
const GLOW_ID = 'daynight-vehicle-glow';
const LAMP_ID = 'daynight-street-lamps';

// ビルの色：昼は元の色、夜は約 6 割の窓が灯る（暖色）・残りは暗い紺へ
export function buildingColorExpr(lights) {
  if (lights <= 0.001) return ['get', 'color'];
  const lit = ['<', ['%', ['abs', ['*', ['to-number', ['get', 'h'], 6], 7.31]], 1], ['+', 0.5, ['*', 0.25, ['min', 1, ['/', ['to-number', ['get', 'h'], 6], 60]]]]];
  const base = ['to-color', ['get', 'color']];
  return ['case', lit,
    ['interpolate', ['linear'], ['literal', lights], 0, base, 1, '#ffd98a'],
    ['interpolate', ['linear'], ['literal', lights], 0, base, 1, '#27304f'],
  ];
}

export function ensureNightLayers(map) {
  let added = false;
  if (!map.getLayer(SHADE_ID)) {
    added = true;
    const before = map.getLayer('local-streets-casing') ? 'local-streets-casing' : undefined;
    map.addLayer({ id: SHADE_ID, type: 'background', paint: { 'background-color': '#081232', 'background-opacity': 0 } }, before);
  }
  if (!map.getLayer(LAMP_ID) && map.getSource('local-streets') && map.getLayer('local-streets')) {
    added = true;
    const before = map.getLayer('buildings-3d') ? 'buildings-3d' : undefined;
    map.addLayer({
      id: LAMP_ID, type: 'line', source: 'local-streets', minzoom: 10.4,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffb24d', 'line-opacity': 0, 'line-blur': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 6],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10.4, 2.4, 13.5, 6, 16, 12],
      },
    }, before);
  }
  if (!map.getLayer(GLOW_ID) && map.getSource('vehicles') && map.getLayer('vehicles')) {
    added = true;
    map.addLayer({
      id: GLOW_ID, type: 'circle', source: 'vehicles', minzoom: 9.2,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 14, 12],
        'circle-color': ['match', ['get', 'm'], 'r', '#fff3c4', 's', '#fff3c4', 'f', '#fff3c4', '#ffd27a'],
        'circle-blur': 1, 'circle-opacity': 0, 'circle-pitch-alignment': 'map',
      },
    }, 'vehicles');
  }
  return added;
}

// overlayNormal：通常表示のとき true（GIS 表示では地図を暗くしない）
export function applyDayNight(map, p, { overlayNormal = true, zoningHighlight = false } = {}) {
  if (!map?.getLayer) return;
  ensureNightLayers(map);
  const on = overlayNormal ? 1 : 0;
  if (typeof map.setLight === 'function') {
    map.setLight({ anchor: 'viewport', color: on ? p.light : '#ffffff', intensity: on ? p.lightIntensity : 0.48, position: [1.5, 205, 36] });
  }
  if (typeof map.setSky === 'function') {
    try {
      map.setSky({ 'sky-color': on ? p.sky : '#8cc8f2', 'horizon-color': on ? p.horizon : '#d8ecfa', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-color': on ? p.horizon : '#d8ecfa', 'fog-ground-blend': 0.6 });
    } catch { /* 古い MapLibre は空の設定なし */ }
  }
  if (map.getLayer(SHADE_ID)) {
    map.setPaintProperty(SHADE_ID, 'background-color', p.shade);
    map.setPaintProperty(SHADE_ID, 'background-opacity', on * p.shadeOpacity);
  }
  if (map.getLayer(LAMP_ID)) map.setPaintProperty(LAMP_ID, 'line-opacity', on * 0.38 * p.lights);
  if (map.getLayer('local-streets')) {
    map.setPaintProperty('local-streets', 'line-color', on && p.lights > 0
      ? mixHex('#ffffff', '#ffd9a0', p.lights)
      : ['match', ['get', 'tier'], 2, '#ffffff', '#fcfbf8']);
  }
  if (map.getLayer(GLOW_ID)) map.setPaintProperty(GLOW_ID, 'circle-opacity', on * 0.55 * p.lights);
  if (map.getLayer('vehicle-lights')) {
    const k = 1 + 1.6 * on * p.lights;
    map.setPaintProperty('vehicle-lights', 'circle-radius', ['interpolate', ['exponential', 2], ['zoom'], 13, 0.9 * k, 16, 1.8 * k, 19, 9 * k]);
    map.setPaintProperty('vehicle-lights', 'circle-blur', 0.5 * on * p.lights);
  }
  // ビルの色は通常表示のときだけ（GIS 表示は値の色で塗るので触らない）
  if (overlayNormal && map.getLayer('buildings-3d')) {
    map.setPaintProperty('buildings-3d', 'fill-extrusion-color', buildingColorExpr(zoningHighlight ? 0 : p.lights));
  }
  if (overlayNormal && map.getLayer('buildings-2d-fill')) {
    const fpExpr = footprint2dExpr();
    map.setPaintProperty('buildings-2d-fill', 'fill-color', !zoningHighlight && p.lights > 0.001
      ? ['interpolate', ['linear'], ['literal', p.lights], 0, ['to-color', fpExpr], 1, '#2d3753']
      : fpExpr);
  }
}

// ライト / ダークモード切替コントローラ（昼夜サイクル廃止・見た目のみ切替）
export function createDayNight({ map, getOverlay, getZoning, onTick = () => {} }) {
  let mode = 'light';
  let lastKey = '';
  try {
    const saved = localStorage.getItem('devland.theme');
    if (saved === 'dark' || saved === 'light') {
      mode = saved;
    } else if (localStorage.getItem('devland.daynight') === 'night') {
      mode = 'dark';
    }
  } catch { /* ignore */ }

  function applyDomTheme() {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = mode;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? '#131622' : '#ffffff');
  }

  function current() { return phaseFor(hourForMode(mode, 13)); }
  function refresh(force = false) {
    applyDomTheme();
    const p = current();
    const overlayNormal = getOverlay() === 'normal';
    const key = `${mode}|${overlayNormal}|${getZoning() ? 1 : 0}`;
    let added = false;
    try { added = map.loaded?.() !== false && map.getLayer('mesh-fill') ? ensureNightLayers(map) : false; } catch { /* ignore */ }
    if (force || added || key !== lastKey) {
      lastKey = key;
      try { applyDayNight(map, p, { overlayNormal, zoningHighlight: getZoning() }); } catch (e) { console.warn('theme', e); }
    }
    onTick({ mode, hour: p.hour, label: THEME_LABEL[mode], icon: THEME_ICON[mode], phase: p });
  }

  applyDomTheme();
  return {
    tick: () => refresh(false),
    refresh,
    getMode: () => mode,
    getHour: () => hourForMode(mode, 13),
    setMode(m) {
      const next = (m === 'dark' || m === 'night') ? 'dark' : 'light';
      mode = next;
      try { localStorage.setItem('devland.theme', mode); } catch { /* ignore */ }
      refresh(true);
    },
    cycleMode() {
      this.setMode(mode === 'dark' ? 'light' : 'dark');
      return mode;
    },
    stop: () => {},
  };
}
