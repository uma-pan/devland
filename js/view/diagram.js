// 系統のダイヤグラム（列車運行図表）：横軸＝時刻（1時間）、縦軸＝駅（距離）。
// 下り・上りの各列車を斜線で描き、停車駅では停車時間ぶん水平になる。DOM 非依存の SVG 文字列を返す
import { STOP_MIN } from '../model/lines.js';

const isStationKind = (k) => k === 'station' || k === 'shinkansen_station';
const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// 経路上の駅（停車・通過）と、始点からの距離・走行時間
export function routeTimetable(graph, route) {
  const pts = [];
  let km = 0, min = 0;
  const stopSet = new Set(route.stations || []);
  for (let i = 0; i < route.nodeIds.length; i++) {
    if (i > 0) {
      const e = graph.getEdge(route.edgeIds[i - 1]);
      km += e?.lengthKm || 0;
      min += Math.max(0.05, e?.freeFlowTimeMin || 0);
    }
    const n = graph.getNode(route.nodeIds[i]);
    if (isStationKind(n?.kind)) pts.push({ id: n.id, name: n.name || '駅', km, run: min, stop: stopSet.has(n.id), pass: (n.level || 1) >= 2 });
  }
  return pts;
}

// 経路上の各ノードの距離（追い越し区間の位置決め用）
function nodeKm(graph, route) {
  const m = new Map();
  let km = 0;
  route.nodeIds.forEach((id, i) => {
    if (i > 0) km += graph.getEdge(route.edgeIds[i - 1])?.lengthKm || 0;
    if (!m.has(id)) m.set(id, km);
  });
  return m;
}

// overtakes: [{ fromId, toId, delayMin, slowName }] … 遅い列車の後ろにつかされる区間（赤帯）
// others: 同じグループの系統 [{ route, tph, color, offsetMin }] … 共通の駅を通る時刻で重ねて描く（等間隔かが見える）
// offsetMin: この系統の発車時刻のずらし（分）
export function diagramSVG(graph, route, { tph = 6, color = '#2563eb', width = 380, height = 180, overtakes = [], others = [], offsetMin = 0 } = {}) {
  if (!route?.valid) return '';
  const st = routeTimetable(graph, route);
  if (st.length < 2) return '';
  const totalKm = Math.max(0.1, st[st.length - 1].km);
  const L = 70, R = 6, T = 16, B = 6;
  const W = width - L - R, H = height - T - B;
  const X = (t) => L + (t / 60) * W;
  const Y = (k) => T + (k / totalKm) * H;

  // 駅ごとの到着・発車（始発からの経過分）。停車駅でのみ停車時間を加算
  function times(seq) {
    const out = [];
    let dwell = 0;
    const base = seq[0].run;
    seq.forEach((s, i) => {
      const run = Math.abs(s.run - base);
      const arr = run + dwell;
      const stopHere = s.stop && i > 0 && i < seq.length - 1;
      const dep = arr + (stopHere ? STOP_MIN : 0);
      if (stopHere) dwell += STOP_MIN;
      out.push({ s, arr, dep });
    });
    return out;
  }
  const down = times(st);
  const up = times([...st].reverse());
  const trip = down[down.length - 1].arr;
  const h = 60 / Math.max(1, tph);

  let paths = '';
  const drawTrips = (tt, offset, dashed) => {
    for (let t0 = offset - Math.ceil(trip / h + 1) * h; t0 < 60; t0 += h) {
      const pts = [];
      for (const p of tt) {
        pts.push(`${X(t0 + p.arr).toFixed(1)},${Y(p.s.km).toFixed(1)}`);
        if (p.dep > p.arr) pts.push(`${X(t0 + p.dep).toFixed(1)},${Y(p.s.km).toFixed(1)}`);
      }
      paths += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="1.4"${dashed ? ' stroke-dasharray="4 2"' : ''}/>`;
    }
  };
  // 同じグループのほかの系統（細線）：この系統の駅軸に、共通の駅だけを結んで描く
  const kmOf = new Map(st.map((s) => [s.id, s.km]));
  for (const o of others) {
    if (!o.route?.valid) continue;
    const ost = routeTimetable(graph, o.route);
    if (ost.length < 2) continue;
    const oh = 60 / Math.max(1, o.tph || 1);
    for (const [seq, off, dashed] of [[times(ost), o.offsetMin || 0, false], [times([...ost].reverse()), (o.offsetMin || 0) + oh / 2, true]]) {
      const shared = seq.filter((p) => kmOf.has(p.s.id));
      if (shared.length < 2) continue;
      const otrip = seq[seq.length - 1].arr;
      for (let t0 = off - Math.ceil(otrip / oh + 1) * oh; t0 < 60; t0 += oh) {
        const pts = [];
        for (const p of shared) {
          pts.push(`${X(t0 + p.arr).toFixed(1)},${Y(kmOf.get(p.s.id)).toFixed(1)}`);
          if (p.dep > p.arr) pts.push(`${X(t0 + p.dep).toFixed(1)},${Y(kmOf.get(p.s.id)).toFixed(1)}`);
        }
        paths += `<polyline points="${pts.join(' ')}" fill="none" stroke="${o.color || '#94a3b8'}" stroke-width="1" opacity=".75"${dashed ? ' stroke-dasharray="3 2"' : ''}/>`;
      }
    }
  }
  drawTrips(down, offsetMin, false);
  drawTrips(up, offsetMin + h / 2, true);

  // 目盛り（10分ごと）と駅の横線
  let grid = '';
  for (let m = 0; m <= 60; m += 10) {
    grid += `<line x1="${X(m)}" y1="${T}" x2="${X(m)}" y2="${T + H}" stroke="#e2e8f0"/><text x="${X(m)}" y="${T - 4}" font-size="9" text-anchor="middle" fill="#64748b">${m}分</text>`;
  }
  const every = Math.max(1, Math.ceil(st.length / 12));
  st.forEach((s, i) => {
    const y = Y(s.km).toFixed(1);
    grid += `<line x1="${L}" y1="${y}" x2="${L + W}" y2="${y}" stroke="${s.stop ? '#cbd5e1' : '#eef2f7'}"${s.stop ? '' : ' stroke-dasharray="2 2"'}/>`;
    if (i % every === 0 || i === st.length - 1) {
      const nm = String(s.name).replace(/駅$/, '');
      grid += `<text x="${L - 4}" y="${(Number(y) + 3).toFixed(1)}" font-size="9" text-anchor="end" fill="${s.stop ? '#334155' : '#94a3b8'}">${escAttr(nm.length > 6 ? `${nm.slice(0, 6)}…` : nm)}</text>`;
    }
  });
  // 待避線のある駅（2 面 4 線以上）に印、追い越せず詰まる区間に赤帯
  st.forEach((s) => {
    if (!s.pass) return;
    const y = Y(s.km);
    grid += `<rect x="${L + W - 22}" y="${(y - 5).toFixed(1)}" width="20" height="10" rx="2" fill="#dcfce7" stroke="#16a34a" stroke-width=".6"/><text x="${L + W - 12}" y="${(y + 3).toFixed(1)}" font-size="7" text-anchor="middle" fill="#15803d">待避</text>`;
  });
  if (overtakes.length) {
    const km = nodeKm(graph, route);
    for (const o of overtakes) {
      const a = km.get(o.fromId), b = km.get(o.toId);
      if (a == null || b == null) continue;
      const y0 = Y(Math.min(a, b)), y1 = Y(Math.max(a, b));
      grid += `<rect x="${L + 1}" y="${y0.toFixed(1)}" width="5" height="${Math.max(2, y1 - y0).toFixed(1)}" fill="#ef4444" opacity=".75"><title>${escAttr(`${o.slowName || '遅い列車'}の後ろを走らされる（+${o.delayMin}分）`)}</title></rect>`;
    }
  }
  const clipId = `dgc${Math.random().toString(36).slice(2, 7)}`;
  return `<svg class="diagram-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-label="ダイヤグラム">
    <defs><clipPath id="${clipId}"><rect x="${L}" y="${T - 2}" width="${W}" height="${H + 4}"/></clipPath></defs>
    ${grid}<g clip-path="url(#${clipId})">${paths}</g></svg>`;
}
