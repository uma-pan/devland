// 線路・道路の縦断プロファイル：地表標高を一定間隔でサンプリングし、種別ごとの最急勾配の制約のもとで
// 施工基面（レール面）を決め、橋梁・トンネル・切土・盛土の区間を推定する。DOM 非依存
import { toXY, toLL } from '../geo.js';
import { elevation } from '../terrain.js';
import { INFRA_EDGES, INFRA_GRADES } from '../config/constants.js';

// 種別ごとの最急勾配の目安（‰）
export const GRADE_LIMIT_PERMIL = {
  tram: 67,
  monorail: 60,
  local_rail: 33,
  rail: 25,
  commuter_rail: 25,
  subway: 35,
  shinkansen: 30,
  local_road: 90,
  arterial: 70,
  bypass: 60,
  avenue: 60,
  highway: 50,
  highway_wide: 50,
  ramp: 60,
};

// 平滑化の窓幅（km）：高速な種別ほどゆるやかな縦断線形になる
function smoothWindowKm(kind) {
  const def = INFRA_EDGES[kind];
  const v = def?.maxSpeedKmh || 80;
  return Math.max(0.25, Math.min(2.0, v / 150));
}

// path を stepKm 間隔で再サンプリング（[距離km, [lon,lat]] の列）
function resample(path, stepKm) {
  const xy = path.map(toXY);
  const out = [];
  if (xy.length === 0) return out;
  out.push({ d: 0, xy: xy[0] });
  let acc = 0;
  let nextAt = stepKm;
  for (let i = 0; i < xy.length - 1; i++) {
    const a = xy[i], b = xy[i + 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L <= 0) continue;
    while (nextAt <= acc + L) {
      const t = (nextAt - acc) / L;
      out.push({ d: nextAt, xy: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] });
      nextAt += stepKm;
    }
    acc += L;
  }
  if (acc - out[out.length - 1].d > stepKm * 0.25) out.push({ d: acc, xy: xy[xy.length - 1] });
  return out;
}

/**
 * 縦断プロファイルを解析する。
 * @returns {{ samples, lengthKm, known, maxGroundPermil, maxTrackPermil, limitPermil, overLimit,
 *   bridgeKm, tunnelKm, cutKm, fillKm, minElev, maxElev, structRanges }}
 */
export function analyzeProfile(path, { kind = 'rail', grade = null, elevFn = elevation, maxSamples = 160 } = {}) {
  const def = INFRA_EDGES[kind];
  const gKey = grade && INFRA_GRADES[grade] ? grade : (def?.defaultGrade || 'surface');
  let lengthKm = 0;
  const xy0 = path.map(toXY);
  for (let i = 0; i < xy0.length - 1; i++) lengthKm += Math.hypot(xy0[i + 1][0] - xy0[i][0], xy0[i + 1][1] - xy0[i][1]);
  const stepKm = Math.max(0.03, lengthKm / maxSamples);
  const pts = resample(path, stepKm);
  const limitPermil = GRADE_LIMIT_PERMIL[kind] ?? 35;
  const empty = {
    samples: [], lengthKm, known: false, maxGroundPermil: 0, maxTrackPermil: 0, limitPermil, overLimit: false,
    bridgeKm: 0, tunnelKm: 0, cutKm: 0, fillKm: 0, minElev: 0, maxElev: 0, structRanges: [], grade: gKey,
  };
  if (pts.length < 2) return empty;

  let known = 0;
  for (const p of pts) {
    const ll = toLL(p.xy);
    const h = elevFn(ll[0], ll[1]);
    p.ll = ll;
    if (h === undefined) { p.ground = null; continue; }
    known++;
    p.water = Number.isNaN(h);
    p.ground = p.water ? 0 : Math.max(0, h);
  }
  if (known < 2) return { ...empty, samples: pts.map((p) => ({ d: p.d, ground: 0, track: 0, s: 'ground', ll: p.ll })) };
  // 未取得点は前後の値で埋める
  let last = null;
  for (const p of pts) { if (p.ground == null) p.ground = last ?? 0; else last = p.ground; }

  const n = pts.length;
  const g = pts.map((p) => p.ground);
  // 1) 地表の移動平均（施工基面の素案）
  const half = Math.max(1, Math.round(smoothWindowKm(kind) / stepKm / 2));
  const sm = new Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - half); k <= Math.min(n - 1, i + half); k++) { s += g[k]; c++; }
    sm[i] = s / c;
  }
  // 端点は地表に合わせる（既存線への接続・駅を想定）
  sm[0] = g[0];
  sm[n - 1] = g[n - 1];
  // 2) 最急勾配の制約（前進・後退の2パスで傾きを limit 以内に抑える）
  const maxRise = (limitPermil / 1000) * stepKm * 1000; // m / step
  const track = sm.slice();
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 1; i < n; i++) track[i] = Math.min(track[i - 1] + maxRise, Math.max(track[i - 1] - maxRise, track[i]));
    for (let i = n - 2; i >= 0; i--) track[i] = Math.min(track[i + 1] + maxRise, Math.max(track[i + 1] - maxRise, track[i]));
  }

  // 3) 区間の構造判定
  const samples = [];
  let bridgeKm = 0, tunnelKm = 0, cutKm = 0, fillKm = 0;
  let maxGround = 0, maxTrack = 0;
  let minElev = Infinity, maxElev = -Infinity;
  for (let i = 0; i < n; i++) {
    const diff = g[i] - track[i];
    let s = 'ground';
    if (gKey === 'underground') s = 'tunnel';
    else if (gKey === 'elevated') s = pts[i].water ? 'bridge' : 'viaduct';
    else if (pts[i].water) s = 'bridge';
    else if (diff > 18) s = 'tunnel';
    else if (diff < -12) s = 'bridge';
    else if (diff > 4) s = 'cut';
    else if (diff < -4) s = 'fill';
    samples.push({ d: pts[i].d, ground: g[i], track: gKey === 'surface' ? track[i] : (gKey === 'elevated' ? Math.max(track[i], g[i] + 10) : Math.min(track[i], g[i] - 15)), s, ll: pts[i].ll, water: !!pts[i].water });
    minElev = Math.min(minElev, g[i]);
    maxElev = Math.max(maxElev, g[i]);
    if (i > 0) {
      const ds = (pts[i].d - pts[i - 1].d) * 1000;
      if (ds > 0) {
        maxTrack = Math.max(maxTrack, Math.abs(track[i] - track[i - 1]) / ds * 1000);
      }
      const segKm = pts[i].d - pts[i - 1].d;
      const sPrev = samples[i - 1].s;
      const segS = s === sPrev ? s : (s === 'ground' ? sPrev : s);
      if (segS === 'bridge') bridgeKm += segKm;
      else if (segS === 'tunnel') tunnelKm += segKm;
      else if (segS === 'cut') cutKm += segKm;
      else if (segS === 'fill') fillKm += segKm;
    }
  }

  // 地表の最急勾配：小さな起伏を除くため約 0.2km 区間の平均勾配で測る（端点の強制補正は含めない）
  const half2 = Math.max(1, Math.round(0.15 / stepKm / 2));
  const gs = new Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = Math.max(0, i - half2); k <= Math.min(n - 1, i + half2); k++) { s += g[k]; c++; }
    gs[i] = s / c;
  }
  const lag = Math.max(1, Math.round(0.2 / stepKm));
  for (let i = lag; i < n; i++) {
    if (pts[i].water || pts[i - lag].water) continue;
    const ds = (pts[i].d - pts[i - lag].d) * 1000;
    if (ds > 0) maxGround = Math.max(maxGround, Math.abs(gs[i] - gs[i - lag]) / ds * 1000);
  }

  // 地図表示用：橋梁・トンネル区間の座標列
  const structRanges = [];
  let cur = null;
  for (const smp of samples) {
    const t = smp.s === 'bridge' || smp.s === 'tunnel' ? smp.s : null;
    if (t && cur && cur.s === t) cur.path.push(smp.ll);
    else {
      if (cur && cur.path.length >= 2) structRanges.push(cur);
      cur = t ? { s: t, path: [smp.ll] } : null;
    }
  }
  if (cur && cur.path.length >= 2) structRanges.push(cur);

  return {
    samples,
    lengthKm,
    known: true,
    grade: gKey,
    maxGroundPermil: maxGround,
    maxTrackPermil: maxTrack,
    limitPermil,
    overLimit: gKey === 'surface' && maxGround > limitPermil,
    bridgeKm,
    tunnelKm,
    cutKm,
    fillKm,
    minElev,
    maxElev,
    structRanges,
  };
}

// 縦断図の SVG（地表＝塗り、施工基面＝線、橋梁＝青、トンネル＝破線）
export function profileSVG(prof, { width = 260, height = 64 } = {}) {
  const S = prof.samples;
  if (!S || S.length < 2) return '';
  const L = S[S.length - 1].d || 1;
  let lo = Infinity, hi = -Infinity;
  for (const s of S) { lo = Math.min(lo, s.ground, s.track); hi = Math.max(hi, s.ground, s.track); }
  const span = Math.max(20, hi - lo);
  lo -= span * 0.08;
  hi = lo + span * 1.2;
  const pad = 2;
  const X = (d) => pad + (d / L) * (width - pad * 2);
  const Y = (h) => height - pad - ((h - lo) / (hi - lo)) * (height - pad * 2);
  const ground = `M${X(0).toFixed(1)},${height} ${S.map((s) => `L${X(s.d).toFixed(1)},${Y(s.ground).toFixed(1)}`).join(' ')} L${X(L).toFixed(1)},${height} Z`;
  const water = S.filter((s) => s.water).map((s) => `<rect x="${(X(s.d) - 1).toFixed(1)}" y="${Y(0).toFixed(1)}" width="2.4" height="${(height - Y(0)).toFixed(1)}" fill="#7dd3fc"/>`).join('');
  // 施工基面を構造ごとに色分けして描く
  const COL = { ground: '#334155', cut: '#334155', fill: '#334155', bridge: '#0284c7', viaduct: '#0284c7', tunnel: '#92400e' };
  let segs = '';
  for (let i = 1; i < S.length; i++) {
    const s = S[i].s;
    const dash = s === 'tunnel' ? ' stroke-dasharray="3 2"' : '';
    segs += `<line x1="${X(S[i - 1].d).toFixed(1)}" y1="${Y(S[i - 1].track).toFixed(1)}" x2="${X(S[i].d).toFixed(1)}" y2="${Y(S[i].track).toFixed(1)}" stroke="${COL[s] || '#334155'}" stroke-width="2"${dash}/>`;
  }
  return `<svg class="prof-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-label="縦断図"><path d="${ground}" fill="#d9e7c9" stroke="#8fae73" stroke-width="0.8"/>${water}${segs}</svg>`;
}
