// サウンドエンジン：AudioContext・カテゴリ別の音量・残響・3D 的な定位（地図の中心＝聞き手）
// 効果音の中身は sfx.js。ここでは「いつ・どこで・どの大きさで」鳴らすかだけを扱う
import { createSfx } from './sfx.js';
import { toXY, toLL } from '../geo.js';
import { xyToGrid } from '../model/grid.js';

const KEY = 'devland.audio.v1';
export const AUDIO_CATS = [
  ['ui', '操作音'],
  ['build', '建設・撤去'],
  ['event', '開業・お知らせ'],
  ['train', '列車・踏切'],
  ['ambient', '環境音'],
];
const DEFAULTS = { master: 0.8, mute: false, ui: 0.8, build: 0.9, event: 0.85, train: 1, ambient: 0.7 };
const CAT_OF = {
  snap: 'ui', click: 'ui',
  layRail: 'build', layRoad: 'build', demolish: 'build', construct: 'build',
  stationOpen: 'event', horn: 'event', coins: 'event', fanfare: 'event', jet: 'event', shipHorn: 'event',
};
const MAX_TRAIN_VOICES = 4;
const MAX_CROSSINGS = 3;
const REF_KM = 0.05; // この距離（50m）以内で音量 1

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function loadAudioSettings() {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) || '{}') || {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

// 地図のズームから聞き手の高さ（km）：ズーム 17 で 60m、1 段引くごとに 2 倍
export function listenerHeightKm(zoom) {
  return 0.06 * Math.pow(2, 17 - zoom);
}
// 距離減衰：物理（逆距離則）よりゆるやかにして、ふだんの俯瞰ズーム（13〜15）でも聞こえるようにする
export function distanceGain(rKm) {
  return Math.min(1, Math.pow(REF_KM / Math.max(1e-6, rKm), 0.75));
}

export function createAudio({ map, getGame, vehicles }) {
  let settings = loadAudioSettings();
  let ctx = null;
  let sfx = null;
  let master = null;
  let meter = null;
  const cats = {};
  let amb = null;
  const trainVoices = new Map(); // trainId -> { v, seen }
  const crossVoices = new Map(); // key -> { v, until, seen }
  let timer = 0;
  const lastPlay = new Map();

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* 保存できなくても続行 */ }
  }

  function build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC({ latencyHint: 'interactive' });
    sfx = createSfx(ctx);
    master = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 28;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 6;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -2;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.001;
    lim.release.value = 0.08;
    master.connect(hp).connect(comp).connect(lim).connect(ctx.destination);
    meter = ctx.createAnalyser();
    meter.fftSize = 2048;
    lim.connect(meter);
    const wet = ctx.createConvolver();
    wet.buffer = sfx.IR.outdoor;
    const hall = ctx.createConvolver();
    hall.buffer = sfx.IR.hall;
    const wg = ctx.createGain(); wg.gain.value = 0.9;
    const hg = ctx.createGain(); hg.gain.value = 0.9;
    wet.connect(wg).connect(master);
    hall.connect(hg).connect(master);
    for (const [k] of AUDIO_CATS) {
      const dry = ctx.createGain(), w = ctx.createGain(), h = ctx.createGain();
      dry.connect(master);
      w.connect(wet);
      h.connect(hall);
      cats[k] = { dry, wet: w, hall: h };
    }
    applyVolumes();
    return true;
  }

  function applyVolumes() {
    if (!ctx) return;
    const t = ctx.currentTime;
    master.gain.setTargetAtTime(settings.mute ? 0 : settings.master, t, 0.05);
    for (const [k] of AUDIO_CATS) {
      const v = settings[k] ?? 1;
      for (const n of Object.values(cats[k])) n.gain.setTargetAtTime(v, t, 0.05);
    }
  }

  // ブラウザの自動再生制限：最初のクリック・キー操作で AudioContext を作る
  function unlock() {
    if (!ctx && !build()) return;
    if (ctx.state === 'suspended') ctx.resume();
    if (!timer) timer = setInterval(update, 100);
  }
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, unlock, { capture: true, passive: true });

  const active = () => ctx && ctx.state === 'running' && !settings.mute && settings.master > 0;

  function screenPan(ll) {
    if (!ll) return 0;
    const p = map.project(ll);
    const w = map.getContainer().clientWidth || 1;
    return clamp((p.x / w) * 2 - 1, -1, 1) * 0.8;
  }

  // ---------- 単発の効果音 ----------
  function play(name, opts = {}) {
    if (!active()) return;
    const fn = sfx.lib[name];
    if (!fn) return;
    const now = performance.now();
    if (now - (lastPlay.get(name) || 0) < (name === 'snap' ? 70 : 120)) return;
    lastPlay.set(name, now);
    const cat = cats[CAT_OF[name] || 'ui'];
    const o = { ...opts };
    if (opts.ll) o.pan = screenPan(opts.ll);
    delete o.ll;
    try {
      fn(cat, ctx.currentTime + 0.01, o);
    } catch (e) {
      console.warn('sfx', name, e);
    }
  }

  // ---------- 継続音（列車・踏切・環境音）：100ms ごと ----------
  function update() {
    if (!active()) return;
    const t = ctx.currentTime;
    const game = getGame();
    const zoom = map.getZoom();
    const c = map.getCenter();
    const L = toXY([c.lng, c.lat]);
    const h = listenerHeightKm(zoom);
    const ts = vehicles.getTimeScale?.() ?? 1;
    const moving = vehicles.isMovingNow?.() ?? false;

    // 列車
    const seen = new Set();
    if (moving && zoom >= 12.5) {
      const maxKm = clamp(h * 3, 0.5, 2.5);
      const list = vehicles.audibleTrains(L, maxKm).slice(0, MAX_TRAIN_VOICES);
      for (const a of list) {
        const r = Math.hypot(a.d, h);
        const gain = distanceGain(r) * 0.9;
        if (gain < 0.004) continue;
        seen.add(a.id);
        let tv = trainVoices.get(a.id);
        if (!tv) {
          tv = { v: new sfx.TrainVoice(cats.train, t, { kind: a.kind, cars: a.cars }) };
          trainVoices.set(a.id, tv);
        }
        const v = a.kmh / 3.6;
        tv.v.update(t, {
          speedKmh: a.kmh,
          gain,
          pan: screenPan(toLL(a.q)),
          jointPan: screenPan(toLL(a.jq)),
          jointGain: distanceGain(Math.hypot(a.jd, h)) * 0.9,
          lp: clamp(16000 * Math.min(1, 0.12 / r) + 700, 700, 16000),
          doppler: 1 / (1 + (a.radial * v) / 343),
          headPast: a.headPastM,
          timeScale: ts,
          traction: a.tr === 'stop' ? 'cruise' : a.tr,
          moving: a.tr !== 'stop',
        });
      }
    }
    for (const [id, tv] of trainVoices) {
      if (!seen.has(id)) { tv.v.dispose(t); trainVoices.delete(id); }
    }

    // 踏切：近くの列車が 250m 以内にいる間と、その後 1.5 秒鳴る
    const cseen = new Set();
    const g = game?.world?.graph;
    if (g && zoom >= 13 && typeof g.getCrossings === 'function') {
      const maxKm = clamp(h * 3, 0.4, 2);
      const near = [];
      for (const x of g.getCrossings()) {
        const d = Math.hypot(x.xy[0] - L[0], x.xy[1] - L[1]);
        if (d < maxKm) near.push({ x, d });
      }
      near.sort((a, b) => a.d - b.d);
      const nowMs = performance.now();
      for (const { x, d } of near.slice(0, MAX_CROSSINGS)) {
        const key = `${x.xy[0].toFixed(4)},${x.xy[1].toFixed(4)}`;
        let cv = crossVoices.get(key);
        const on = moving && vehicles.trainNear(x.xy, 0.25);
        if (on) {
          if (!cv) { cv = { v: new sfx.CrossingVoice(cats.train, t), until: 0 }; crossVoices.set(key, cv); }
          cv.until = nowMs + 1500;
        }
        if (!cv) continue;
        cseen.add(key);
        const r = Math.hypot(d, h);
        cv.v.update(t, {
          gain: nowMs < cv.until ? distanceGain(r) * 0.8 : 0,
          pan: screenPan(toLL(x.xy)),
          lp: clamp(16000 * Math.min(1, 0.15 / r) + 900, 900, 16000),
        });
        if (nowMs > cv.until + 2000) { cv.v.dispose(t); crossVoices.delete(key); cseen.delete(key); }
      }
    }
    for (const [key, cv] of crossVoices) {
      if (!cseen.has(key)) { cv.v.dispose(t); crossVoices.delete(key); }
    }

    // 環境音：中心付近の人口・従業者密度で街のざわめきと自然音の比率を決める
    if (!amb) amb = new sfx.AmbienceVoice(cats.ambient, t);
    let city = 0;
    const mesh = game?.world?.mesh;
    if (mesh) {
      const [gx, gy] = xyToGrid(L[0], L[1]);
      let sum = 0;
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
        const cell = mesh.get(gx + dx, gy + dy);
        if (cell) sum += (cell.pop || 0) + (cell.dayPop || 0) * 0.5;
      }
      const den = sum / (49 * 0.0625); // 人/km²
      city = clamp(Math.sqrt(den / 9000), 0, 1);
    }
    const near = clamp((zoom - 10) / 5, 0.2, 1);
    amb.update(t, { city: city * near, nature: clamp(1 - city * 1.4, 0, 1) * (0.35 + 0.65 * near) });
  }

  // ---------- 設定 UI（ヘッダーの 🔊 ボタン＋ポップオーバー） ----------
  let syncUI = () => {};
  function mountControls(button, panel) {
    if (!button || !panel) return;
    const icon = () => {
      const muted = settings.mute || settings.master === 0;
      button.textContent = button.dataset.iconOnly === '1' ? (muted ? '🔇' : '🔊') : (muted ? '🔇 音' : '🔊 音');
      button.classList.toggle('on', !settings.mute);
    };
    const row = (k, label) => `<label class="aud-row"><span>${label}</span><input type="range" min="0" max="100" step="1" data-aud="${k}" value="${Math.round((settings[k] ?? 1) * 100)}"><output>${Math.round((settings[k] ?? 1) * 100)}</output></label>`;
    panel.innerHTML = `<div class="aud-head"><b>サウンド</b><label class="aud-mute"><input type="checkbox" data-aud-mute ${settings.mute ? 'checked' : ''}> ミュート</label></div>
      ${row('master', '全体')}
      ${AUDIO_CATS.map(([k, l]) => row(k, l)).join('')}
      <p class="muted small">効果音はすべてブラウザ内で合成しています。地図に寄るほど列車・踏切の音が近くなります。</p>`;
    icon();
    syncUI = () => { icon(); const m = panel.querySelector('[data-aud-mute]'); if (m) m.checked = settings.mute; };
    button.addEventListener('click', (e) => {
      e.stopPropagation();
      unlock();
      panel.hidden = !panel.hidden;
      if (!panel.hidden) {
        const r = button.getBoundingClientRect();
        panel.style.top = `${Math.round(r.bottom + 6)}px`;
        panel.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!panel.hidden && !panel.contains(e.target) && e.target !== button) panel.hidden = true;
    });
    panel.addEventListener('input', (e) => {
      const el = e.target;
      if (el.matches('[data-aud]')) {
        settings[el.dataset.aud] = Number(el.value) / 100;
        el.nextElementSibling.textContent = el.value;
      } else if (el.matches('[data-aud-mute]')) {
        settings.mute = el.checked;
      } else return;
      applyVolumes();
      icon();
      save();
    });
    panel.addEventListener('change', (e) => {
      if (e.target.matches('[data-aud]') && e.target.dataset.aud !== 'master') play(e.target.dataset.aud === 'ui' ? 'click' : 'snap', { kind: 'rail' });
    });
  }

  function setMuted(m) {
    settings.mute = !!m;
    applyVolumes();
    syncUI();
    save();
  }

  return {
    play,
    mountControls,
    setMuted,
    isMuted: () => settings.mute,
    settings: () => ({ ...settings }),
    // 試験用
    _meter: () => meter,
    _state: () => {
      let rms = 0;
      if (meter) {
        const a = new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(a);
        rms = Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
      }
      return { ctx: ctx?.state || null, trains: trainVoices.size, crossings: crossVoices.size, amb: !!amb, rmsDb: rms > 0 ? Math.round(20 * Math.log10(rms)) : -999 };
    },
  };
}
