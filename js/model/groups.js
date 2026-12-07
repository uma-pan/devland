// 系統グループ：「本線＋区間運転＋支線直通」などを 1 つにまとめ、合計の本数・利用者・損益と、
// 共通区間での発車間隔のそろい具合（等間隔か）を評価する。DOM 非依存

// 系統 line の、駅 nodeId を通る時刻（始発駅からの分）。運行計算（_ops.marks）があれば使う
export function arrivalAt(line, nodeId) {
  const m = line?._ops?.marks?.find((x) => x.nodeId === nodeId);
  if (m) return m.t;
  const i = line?.route?.nodeIds?.indexOf(nodeId) ?? -1;
  if (i < 0) return null;
  return line.route.lengthKm > 0 ? (i / Math.max(1, line.route.nodeIds.length - 1)) * line.route.timeMin : 0;
}

// グループの全系統が通る駅のうち、いちばん始点側の駅（なければ最も多くの系統が通る駅）
export function commonStation(lines) {
  if (!lines.length) return null;
  const count = new Map();
  for (const l of lines) for (const id of new Set(l.route?.stations || [])) count.set(id, (count.get(id) || 0) + 1);
  const all = (lines[0].route?.stations || []).filter((id) => count.get(id) === lines.length);
  if (all.length) return all[0];
  let best = null, bc = 1;
  for (const [id, c] of count) if (c > bc) { best = id; bc = c; }
  return best;
}

// 共通駅での下りの発車時刻（0〜60 分）と、等間隔度（最小の間隔 ÷ 理想の間隔、1 で完全な等間隔）
export function headwayEvenness(lines, stationId = commonStation(lines)) {
  if (!stationId) return { stationId: null, deps: [], evenness: 1, maxGap: 0, ideal: 0 };
  const deps = [];
  for (const l of lines) {
    const tph = Math.max(1, Math.round(l.tph || 1));
    const at = arrivalAt(l, stationId);
    if (at == null) continue;
    for (let k = 0; k < tph; k++) deps.push({ t: ((((l.offsetMin || 0) + at + (k * 60) / tph) % 60) + 60) % 60, lineId: l.id });
  }
  deps.sort((a, b) => a.t - b.t);
  if (deps.length < 2) return { stationId, deps, evenness: 1, maxGap: 60, ideal: 60 };
  const gaps = deps.map((d, i) => (i === deps.length - 1 ? deps[0].t + 60 - d.t : deps[i + 1].t - d.t));
  const ideal = 60 / deps.length;
  return { stationId, deps, evenness: Math.max(0, Math.min(1, Math.min(...gaps) / ideal)), maxGap: Math.max(...gaps), ideal };
}

// 損益表の行（computeTransportFinance の lines）をグループごとに集計
export function summarizeGroups(rows, transit) {
  const by = new Map();
  for (const r of rows) {
    if (!r.lineId) continue;
    const line = transit?.get(r.lineId);
    const g = line?.group;
    if (!g) continue;
    if (!by.has(g)) by.set(g, { name: g, rows: [], lines: [], tph: 0, riders: 0, profit: 0, revenue: 0, maxCong: 0 });
    const e = by.get(g);
    e.rows.push(r);
    if (line.valid) e.lines.push(line);
    e.tph += r.tph || 0;
    e.riders += r.riders || 0;
    e.profit += r.profit || 0;
    e.revenue += r.revenue || 0;
    e.maxCong = Math.max(e.maxCong, r.maxCong || 0);
  }
  for (const e of by.values()) e.headway = headwayEvenness(e.lines);
  return [...by.values()].sort((a, b) => b.riders - a.riders);
}

// 等間隔になるオフセットを提案：本数の多い系統から順に、共通駅の空いている時刻へずらす
export function suggestOffsets(lines, stationId = commonStation(lines)) {
  const out = new Map();
  if (!stationId || !lines.length) return out;
  const sorted = [...lines].sort((a, b) => (b.tph || 0) - (a.tph || 0));
  const total = sorted.reduce((s, l) => s + Math.max(1, Math.round(l.tph || 1)), 0);
  const ideal = 60 / total;
  const taken = [];
  for (const l of sorted) {
    const tph = Math.max(1, Math.round(l.tph || 1));
    const at = arrivalAt(l, stationId) || 0;
    let best = 0, bestScore = -1;
    for (let off = 0; off < 60 / tph; off++) {
      const ts = Array.from({ length: tph }, (_, k) => (((off + at + (k * 60) / tph) % 60) + 60) % 60);
      let score = Infinity;
      for (const t of ts) for (const u of taken) score = Math.min(score, Math.min(Math.abs(t - u), 60 - Math.abs(t - u)));
      if (!taken.length) score = 60;
      if (score > bestScore + 1e-9) { bestScore = score; best = off; }
      if (score >= ideal - 1e-9) break;
    }
    out.set(l.id, best);
    for (let k = 0; k < tph; k++) taken.push((((best + at + (k * 60) / tph) % 60) + 60) % 60);
  }
  return out;
}
