// 成果の共有：統計バナー付きスクリーンショット（PNG）と、鉄道網の路線図（SVG / PNG）の自動生成
import { toXY } from '../geo.js';
import { INFRA_EDGES, INFRA_NODES, START_YEAR } from '../config/constants.js';
import { currentMilestone } from '../sim/progress.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function download(href, filename) {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// MapLibre の WebGL キャンバスは描画直後でないと読み出せないため render イベント内で取得する
export function captureMapCanvas(map) {
  return new Promise((resolve) => {
    map.once('render', () => {
      try {
        resolve(map.getCanvas().toDataURL('image/png'));
      } catch (e) {
        resolve(null);
      }
    });
    map.triggerRepaint();
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function dateLabel(game) {
  return `${START_YEAR + Math.floor(game.monthIndex / 12)}年${(game.monthIndex % 12) + 1}月`;
}

// ---------- 路線図（地理配置ベース・簡略化） ----------
export function buildRouteMapSVG(game, { width = 1000, height = 720, formatPeople = (v) => String(v) } = {}) {
  const g = game.world.graph;
  const railEdges = [...g.edges.values()].filter((e) => INFRA_EDGES[e.kind]?.mode === 'rail');
  const stations = [...g.nodes.values()].filter((n) => n.kind === 'station' || n.kind === 'shinkansen_station' || n.kind === 'airport' || n.kind === 'port');
  const pad = 70, headH = 64, footH = 46;
  if (!railEdges.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
      <rect width="100%" height="100%" fill="#fbfaf7"/><text x="${width / 2}" y="${height / 2}" text-anchor="middle" font-size="20" fill="#6e6880" font-family="sans-serif">鉄道路線がまだありません</text></svg>`;
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const exy = railEdges.map((e) => {
    const step = Math.max(1, Math.floor(e.path.length / 24));
    const pts = [];
    for (let i = 0; i < e.path.length; i += step) pts.push(toXY(e.path[i]));
    pts.push(toXY(e.path[e.path.length - 1]));
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    return { e, pts };
  });
  const usedStations = stations.filter((n) => {
    if (n.kind === 'station' || n.kind === 'shinkansen_station') return g.degree(n.id) > 0;
    const [x, y] = n.xy;
    return x >= x0 - 5 && x <= x1 + 5 && y >= y0 - 5 && y <= y1 + 5;
  });
  for (const n of usedStations) { x0 = Math.min(x0, n.xy[0]); x1 = Math.max(x1, n.xy[0]); y0 = Math.min(y0, n.xy[1]); y1 = Math.max(y1, n.xy[1]); }
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const innerW = width - pad * 2, innerH = height - headH - footH - pad;
  const k = Math.min(innerW / w, innerH / h);
  const ox = pad + (innerW - w * k) / 2;
  const oy = headH + pad / 2 + (innerH - h * k) / 2;
  const P = (p) => [ox + (p[0] - x0) * k, oy + (y1 - p[1]) * k];

  const order = ['tram', 'local_rail', 'monorail', 'rail', 'commuter_rail', 'subway', 'shinkansen'];
  exy.sort((a, b) => order.indexOf(a.e.kind) - order.indexOf(b.e.kind));
  const lineW = (kind) => (kind === 'shinkansen' ? 7 : kind === 'commuter_rail' || kind === 'subway' ? 6 : kind === 'tram' ? 3.5 : 5);
  const pathD = (pts) => pts.map((p, i) => { const [x, y] = P(p); return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`; }).join(' ');
  const casings = exy.map(({ e, pts }) => `<path d="${pathD(pts)}" stroke="#fff" stroke-width="${lineW(e.kind) + 4}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  // 運行系統があれば系統カラーの並走帯で描く（系統のない線路は灰色）
  const tLines = game.world.transit?.all() || [];
  const colorOf = new Map(tLines.map((l) => [l.id, l]));
  const useLines = tLines.length > 0;
  const offsetPts = (pts, off) => {
    const sp = pts.map(P);
    if (!off) return sp;
    return sp.map((p, i) => {
      const a = sp[Math.max(0, i - 1)], b = sp[Math.min(sp.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const L = Math.hypot(dx, dy) || 1;
      return [p[0] - (dy / L) * off, p[1] + (dx / L) * off];
    });
  };
  const dScreen = (sp) => sp.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const lines = exy.map(({ e, pts }) => {
    const dash = e.grade === 'underground' ? ' stroke-dasharray="10 5"' : '';
    if (!useLines) return `<path d="${pathD(pts)}" stroke="${INFRA_EDGES[e.kind].color}" stroke-width="${lineW(e.kind)}" fill="none" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
    const ids = (e.lineIds || []).filter((id) => colorOf.has(id));
    if (!ids.length) return `<path d="${pathD(pts)}" stroke="#c4c0cf" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
    const w = Math.max(3, lineW(e.kind) - 1);
    return ids.map((id, i) => `<path d="${dScreen(offsetPts(pts, (i - (ids.length - 1) / 2) * w))}" stroke="${colorOf.get(id).color}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"${dash}/>`).join('');
  }).join('');

  const stMarks = usedStations.map((n) => {
    const [x, y] = P(n.xy);
    if (n.kind === 'airport' || n.kind === 'port') {
      return `<text x="${x.toFixed(1)}" y="${(y + 6).toFixed(1)}" text-anchor="middle" font-size="18">${INFRA_NODES[n.kind].icon}</text>`;
    }
    const big = n.kind === 'shinkansen_station' || (n.ridership || 0) > 30000;
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${big ? 7.5 : 5.5}" fill="#fff" stroke="#23202e" stroke-width="${big ? 3 : 2.2}"/>`;
  }).join('');
  const stLabels = usedStations.filter((n) => n.name).map((n) => {
    const [x, y] = P(n.xy);
    const big = n.kind === 'shinkansen_station' || n.kind === 'airport' || (n.ridership || 0) > 30000;
    return `<text x="${(x + 10).toFixed(1)}" y="${(y - 8).toFixed(1)}" font-size="${big ? 15 : 12.5}" font-weight="${big ? 700 : 500}" fill="#23202e" stroke="#fbfaf7" stroke-width="4" paint-order="stroke">${esc(n.name)}</text>`;
  }).join('');

  const kinds = order.filter((kk) => railEdges.some((e) => e.kind === kk));
  const legend = useLines ? tLines.filter((l) => l.valid !== false).slice(0, 7).map((l, i) => `<g transform="translate(${pad + i * 128},${height - footH + 16})">
      <line x1="0" y1="0" x2="28" y2="0" stroke="${l.color}" stroke-width="6" stroke-linecap="round"/>
      <text x="36" y="4.5" font-size="12" fill="#4b4560">${esc(l.name.length > 7 ? `${l.name.slice(0, 7)}…` : l.name)}</text></g>`).join('') : kinds.map((kk, i) => `<g transform="translate(${pad + i * 128},${height - footH + 16})">
      <line x1="0" y1="0" x2="28" y2="0" stroke="${INFRA_EDGES[kk].color}" stroke-width="${lineW(kk)}" stroke-linecap="round"/>
      <text x="36" y="4.5" font-size="12" fill="#4b4560">${esc(INFRA_EDGES[kk].short || INFRA_EDGES[kk].name)}</text></g>`).join('');
  let railKm = 0;
  for (const e of railEdges) railKm += e.lengthKm;
  const ms = currentMilestone(game);
  const s = game.stats || {};

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" font-family="'Hiragino Sans','Noto Sans JP','Yu Gothic UI',sans-serif">
    <rect width="100%" height="100%" fill="#fbfaf7"/>
    <rect x="0" y="0" width="${width}" height="${headH}" fill="#23202e"/>
    <text x="${pad - 40}" y="40" font-size="24" font-weight="800" fill="#fff">鉄道路線図</text>
    <text x="${width - 30}" y="28" text-anchor="end" font-size="13" fill="#d6d2e3">${esc(ms.icon)} ${esc(ms.title)}・${esc(dateLabel(game))}</text>
    <text x="${width - 30}" y="48" text-anchor="end" font-size="13" fill="#d6d2e3">駅 ${usedStations.filter((n) => n.kind.includes('station')).length}・路線 ${railKm.toFixed(1)}km・人口 ${esc(formatPeople(s.pop || 0))}</text>
    ${casings}${lines}${stMarks}${stLabels}
    <line x1="${pad}" y1="${height - footH}" x2="${width - pad}" y2="${height - footH}" stroke="#e2dfeb"/>
    ${legend}
    <text x="${width - 30}" y="${height - 12}" text-anchor="end" font-size="10" fill="#9a94ab">devland</text>
  </svg>`;
}

async function svgToPngDataURL(svg, width, height, scale = 2) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImage(url);
    const c = document.createElement('canvas');
    c.width = width * scale;
    c.height = height * scale;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- 共有モーダル ----------
export function createShareController({ map, containerEl, toggleBtnEl, getGame, formatYen, formatPeople, getLabels }) {
  let open = false;
  let tab = 'shot';
  let shotURL = null;
  let svgCache = null;

  async function makeScreenshot() {
    const game = getGame();
    const raw = await captureMapCanvas(map);
    if (!raw || !game) return null;
    const img = await loadImage(raw);
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const dpr = img.width / map.getCanvas().clientWidth;

    // DOM マーカーの駅・拠点名をキャンバスへ描き込む
    ctx.font = `600 ${12 * dpr}px "Hiragino Sans","Noto Sans JP",sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    for (const lb of getLabels()) {
      const p = map.project(lb.ll);
      if (p.x < 0 || p.y < 0 || p.x > c.width / dpr || p.y > c.height / dpr) continue;
      const x = p.x * dpr, y = (p.y + 20) * dpr;
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 4 * dpr;
      ctx.strokeText(lb.text, x, y);
      ctx.fillStyle = '#23202e';
      ctx.fillText(lb.text, x, y);
    }

    // 下部の統計バナー
    const s = game.stats || {};
    const ms = currentMilestone(game);
    const bh = 64 * dpr;
    const grad = ctx.createLinearGradient(0, c.height - bh * 1.6, 0, c.height);
    grad.addColorStop(0, 'rgba(35,32,46,0)');
    grad.addColorStop(0.4, 'rgba(35,32,46,0.78)');
    grad.addColorStop(1, 'rgba(35,32,46,0.92)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, c.height - bh * 1.6, c.width, bh * 1.6);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = `800 ${22 * dpr}px "Hiragino Sans","Noto Sans JP",sans-serif`;
    ctx.fillText(`${ms.icon} ${ms.title}　${dateLabel(game)}`, 20 * dpr, c.height - 34 * dpr);
    ctx.font = `500 ${13 * dpr}px "Hiragino Sans","Noto Sans JP",sans-serif`;
    ctx.fillStyle = '#e4e0ef';
    const rail = ((s.modeShare?.rail || 0) + (s.modeShare?.shinkansen || 0)) * 100;
    ctx.fillText(
      `人口 ${formatPeople(s.pop || 0)} ・ 地域GDP ${formatYen(s.gdp || 0)} ・ 鉄道分担率 ${rail.toFixed(0)}% ・ 満足度 ${Math.round((game.satisfaction?.overall || 0) * 100)}%`,
      20 * dpr,
      c.height - 13 * dpr,
    );
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = `600 ${11 * dpr}px sans-serif`;
    ctx.fillText('devland ・ 地図・標高：国土地理院', c.width - 16 * dpr, c.height - 13 * dpr);
    return c.toDataURL('image/png');
  }

  async function render() {
    if (!open) return;
    const game = getGame();
    if (!game) return;
    const tabs = `<div class="gov-tabs">
      <button type="button" data-share-tab="shot" class="${tab === 'shot' ? 'on' : ''}">📸 スクリーンショット</button>
      <button type="button" data-share-tab="route" class="${tab === 'route' ? 'on' : ''}">🗺️ 路線図</button></div>`;
    let body = '';
    if (tab === 'shot') {
      body = shotURL
        ? `<img class="share-preview" src="${shotURL}" alt="スクリーンショット">
           <div class="share-actions"><button type="button" class="upgrade-btn" data-share-dl="shot">PNG を保存</button>
           <button type="button" class="upgrade-btn secondary" data-share-retake>撮り直す</button></div>`
        : '<p class="muted small">撮影中…</p>';
    } else {
      svgCache = buildRouteMapSVG(game, { formatPeople });
      body = `<div class="share-preview svg">${svgCache}</div>
        <div class="share-actions"><button type="button" class="upgrade-btn" data-share-dl="route-png">PNG を保存</button>
        <button type="button" class="upgrade-btn secondary" data-share-dl="route-svg">SVG を保存</button></div>`;
    }
    containerEl.innerHTML = `<div class="dash-card share-card">
      <div class="dash-head"><div><h2>成果を共有</h2><p class="muted small">今の国土を画像として保存できます（駅名と統計バナーつき）</p></div>
      <button class="dash-close" data-close-share="1" title="閉じる（Esc）">✕</button></div>
      ${tabs}${body}</div>`;
  }

  async function takeShot() {
    shotURL = null;
    const wasOpen = open;
    // モーダルを一時的に隠して地図だけを撮影
    containerEl.hidden = true;
    shotURL = await makeScreenshot();
    containerEl.hidden = !wasOpen;
    render();
  }

  function setOpen(next) {
    open = !!next;
    toggleBtnEl?.classList.toggle('on', open);
    if (!open) { containerEl.hidden = true; return; }
    if (tab === 'shot') takeShot();
    else { containerEl.hidden = false; render(); }
  }

  toggleBtnEl?.addEventListener('click', () => setOpen(!open));
  containerEl.addEventListener('click', async (e) => {
    if (e.target === containerEl || e.target.closest('[data-close-share]')) { setOpen(false); return; }
    const t = e.target.closest('[data-share-tab]');
    if (t) {
      tab = t.dataset.shareTab;
      if (tab === 'shot' && !shotURL) takeShot();
      else render();
      return;
    }
    if (e.target.closest('[data-share-retake]')) { takeShot(); return; }
    const dl = e.target.closest('[data-share-dl]');
    if (!dl) return;
    const game = getGame();
    const stamp = game ? `${START_YEAR + Math.floor(game.monthIndex / 12)}-${String((game.monthIndex % 12) + 1).padStart(2, '0')}` : 'now';
    if (dl.dataset.shareDl === 'shot' && shotURL) download(shotURL, `devland-${stamp}.png`);
    else if (dl.dataset.shareDl === 'route-svg' && svgCache) {
      const url = URL.createObjectURL(new Blob([svgCache], { type: 'image/svg+xml;charset=utf-8' }));
      download(url, `devland-route-${stamp}.svg`);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } else if (dl.dataset.shareDl === 'route-png' && svgCache) {
      download(await svgToPngDataURL(svgCache, 1000, 720), `devland-route-${stamp}.png`);
    }
  });

  return { isOpen: () => open, setOpen };
}
