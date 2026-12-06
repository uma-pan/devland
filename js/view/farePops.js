// 駅の上に「+◯万円」の運賃収入がふわっと浮かぶ演出（時間が進んでいる間だけ）
const MAX_POPS = 6;
const INTERVAL_MS = 700;
const FARE_PER_TRIP = 180; // 円（運賃倍率 1.0 のとき）

function fmt(v) {
  if (v >= 1e8) return `${(v / 1e8).toFixed(1)}億`;
  if (v >= 1e4) return `${Math.round(v / 1e4)}万`;
  return `${Math.round(v)}`;
}

export function createFarePops({ map, maplibregl, getGame, isActive }) {
  let live = 0;
  let timer = 0;

  function spawn() {
    const game = getGame();
    if (!game?.world || !isActive() || map.getZoom() < 9.5 || live >= MAX_POPS || document.hidden) return;
    const b = map.getBounds();
    const cands = [];
    let total = 0;
    for (const n of game.world.graph.nodes.values()) {
      if (n.kind !== 'station' && n.kind !== 'shinkansen_station') continue;
      if (!(n.ridership > 50) || n.serviceTph === 0) continue;
      if (!b.contains(n.ll)) continue;
      const w = Math.sqrt(n.ridership);
      cands.push({ n, w });
      total += w;
    }
    if (!cands.length) return;
    let r = Math.random() * total;
    let pick = cands[0];
    for (const c of cands) { r -= c.w; if (r <= 0) { pick = c; break; } }
    const n = pick.n;
    const daily = n.ridership * FARE_PER_TRIP * (n.fareMult || 1) * (n.kind === 'shinkansen_station' ? 3 : 1);
    const el = document.createElement('div');
    el.className = `fare-pop${daily >= 1e7 ? ' big' : ''}`;
    el.textContent = `+${fmt(daily)}円`;
    const jitter = [(Math.random() - 0.5) * 24, -18 - Math.random() * 8];
    const marker = new maplibregl.Marker({ element: el, offset: jitter }).setLngLat(n.ll).addTo(map);
    live++;
    setTimeout(() => { marker.remove(); live--; }, 1700);
  }

  function start() {
    if (!timer) timer = setInterval(spawn, INTERVAL_MS);
  }

  return { start, stop: () => { clearInterval(timer); timer = 0; } };
}
