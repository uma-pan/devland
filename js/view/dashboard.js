// 統計ダッシュボード（あなたの開発成果・地域GDP・産業構造・輸送分担率・都道府県/市区町村別統計・SVG推移チャート・ランキング）
import { INFRA_EDGES, INFRA_NODES, MESH_ZONES, START_YEAR } from '../config/constants.js';
import { getRegion } from '../config/regions.js';
import { resolveAdminAt, aggregateAdminStats } from '../config/places.js';
import { summarizePlayerDev } from '../model/playerDev.js';

function pct1(x) {
  return `${(Math.max(0, x || 0) * 100).toFixed(1)}%`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 外部ライブラリ不要の軽量 SVG 折れ線＋エリアチャート
function renderSparklineSVG(values, { color = '#4757ff', fill = 'rgba(71,87,255,0.12)', formatMax = (v) => String(v) } = {}) {
  const W = 280, H = 88, padL = 6, padR = 6, padT = 16, padB = 14;
  if (!values || values.length < 2) {
    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#8b859c" font-size="11">推移データを蓄積中…</text></svg>`;
  }
  let maxV = 0;
  for (const v of values) if (v > maxV) maxV = v;
  const topV = maxV > 0 ? maxV * 1.12 : 1;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = values.length;

  const pts = values.map((v, i) => {
    const x = padL + (i / (n - 1)) * innerW;
    const y = padT + innerH - (Math.max(0, v) / topV) * innerH;
    return [x.toFixed(1), y.toFixed(1)];
  });
  const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const areaD = `${lineD} L${pts[n - 1][0]},${(padT + innerH).toFixed(1)} L${pts[0][0]},${(padT + innerH).toFixed(1)} Z`;

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">
    <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#eceaf2" stroke-dasharray="2 2"/>
    <line x1="${padL}" y1="${padT + innerH}" x2="${W - padR}" y2="${padT + innerH}" stroke="#e2dfeb"/>
    <path d="${areaD}" fill="${fill}"/>
    <path d="${lineD}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <text x="${padL}" y="11" fill="#6e6880" font-size="10">最大 ${formatMax(maxV)}</text>
    <text x="${W - padR}" y="11" text-anchor="end" fill="#6e6880" font-size="10">${n}ヶ月推移</text>
  </svg>`;
}

function renderStackedBar(items) {
  const total = items.reduce((a, it) => a + Math.max(0, it.value), 0);
  if (total <= 0) {
    return `<div class="sbar"><i style="width:100%;background:#e2dfeb"></i></div><div class="slegend"><span class="muted">データなし</span></div>`;
  }
  const bars = items
    .filter((it) => it.value > 0)
    .map((it) => `<i style="width:${(it.value / total) * 100}%;background:${it.color}" title="${it.label}: ${pct1(it.value / total)}"></i>`)
    .join('');
  const legend = items
    .map((it) => `<span><em style="background:${it.color}"></em>${it.label} <b>${pct1(it.value / total)}</b></span>`)
    .join('');
  return `<div class="sbar">${bars}</div><div class="slegend">${legend}</div>`;
}

export function createDashboardController({ containerEl, toggleBtnEl, getGame, formatYen, formatPeople, onFocusLocation, onOpenPlayerDevOverlay }) {
  let open = false;

  function setOpen(next) {
    open = !!next;
    containerEl.hidden = !open;
    toggleBtnEl?.classList.toggle('on', open);
    if (open) render();
  }

  function toggle() {
    setOpen(!open);
  }

  toggleBtnEl?.addEventListener('click', toggle);
  containerEl.addEventListener('click', (e) => {
    if (e.target === containerEl || e.target.closest('[data-close-dash]')) {
      setOpen(false);
      return;
    }
    if (e.target.closest('[data-open-playerdev-overlay]')) {
      onOpenPlayerDevOverlay?.();
      setOpen(false);
      return;
    }
    const jump = e.target.closest('[data-jump-lon]');
    if (jump) {
      const lon = Number(jump.dataset.jumpLon);
      const lat = Number(jump.dataset.jumpLat);
      if (Number.isFinite(lon) && Number.isFinite(lat)) {
        onFocusLocation([lon, lat], jump.dataset.jumpKind, jump.dataset.jumpId);
        setOpen(false);
      }
    }
  });

  function render() {
    if (!open) return;
    const game = getGame();
    if (!game) return;
    const s = game.stats;
    const { graph, mesh } = game.world;
    const hist = game.history || [];

    // 路線延長の集計
    let railKm = 0, shinkansenKm = 0, arterialKm = 0, highwayKm = 0;
    for (const e of graph.edges.values()) {
      const def = INFRA_EDGES[e.kind];
      if (e.kind === 'shinkansen') shinkansenKm += e.lengthKm;
      else if (def?.mode === 'rail') railKm += e.lengthKm;
      else if (def?.mode === 'road') {
        if (def.directAccess) arterialKm += e.lengthKm;
        else highwayKm += e.lengthKm;
      }
    }

    const net = s.netIncome ?? (s.tax - s.upkeep);

    // 産業構造（GDP & 従業者）
    const gSec = s.gdpBySector || { primary: 0, secondary: 0, commercial: 0, office: 0, transport: 0 };
    const jSec = s.jobsBySector || { agriculture: 0, industry: 0, commercial: 0, office: 0 };
    const gdpItems = [
      { label: 'オフィス業務', value: gSec.office, color: '#9b72ff' },
      { label: '商業サービス', value: gSec.commercial, color: '#3b73ff' },
      { label: '工業・製造', value: gSec.secondary, color: '#eab308' },
      { label: '運輸・港湾', value: gSec.transport, color: '#0ea5e9' },
      { label: '農林水産', value: gSec.primary, color: '#84cc16' },
    ];
    const jobItems = [
      { label: 'オフィス', value: jSec.office, color: '#9b72ff' },
      { label: '商業', value: jSec.commercial, color: '#3b73ff' },
      { label: '工業', value: jSec.industry, color: '#eab308' },
      { label: '農林', value: jSec.agriculture, color: '#84cc16' },
    ];

    // 交通機関分担率
    const ms = s.modeShare || { rail: 0, shinkansen: 0, road: 0, walk: 1 };
    const pkm = s.passengerKm || { rail: 0, shinkansen: 0, road: 0, walk: 0 };
    const modeItems = [
      { label: '鉄道', value: ms.rail, color: '#3b49df' },
      { label: '新幹線', value: ms.shinkansen, color: '#d43b8f' },
      { label: '自動車', value: ms.road, color: '#f97316' },
      { label: '徒歩・域内', value: ms.walk, color: '#5fc28a' },
    ];

    // 現実の10広域エリア・都道府県・市区町村別集計
    const { areas, prefectures, municipalities } = aggregateAdminStats(mesh, graph, game.world.originMode);
    const isNationwide = !!getRegion(game.regionId).nationwide;
    const utilByArea = game.world.utilities?.byArea || null;

    // ランキング1: 乗降客数・取扱量トップ拠点
    const topNodes = [...graph.nodes.values()]
      .filter((n) => INFRA_NODES[n.kind]?.isFacility)
      .sort((a, b) => (b.ridership || 0) - (a.ridership || 0))
      .slice(0, 5);

    // ランキング2: 混雑率ワースト路線
    const topEdges = [...graph.edges.values()]
      .sort((a, b) => (b.congestion || 0) - (a.congestion || 0))
      .slice(0, 5);

    // ランキング3: 地価トップ地区（250mセル）
    const topCells = [...mesh.cells.values()]
      .filter((c) => c.zone && c.landValue > 0)
      .sort((a, b) => (b.landValue || 0) - (a.landValue || 0))
      .slice(0, 5);

    const popSvg = renderSparklineSVG(hist.map((h) => h.pop), {
      color: '#2e8b57',
      fill: 'rgba(46,139,87,0.14)',
      formatMax: formatPeople,
    });
    const gdpSvg = renderSparklineSVG(hist.map((h) => h.gdp), {
      color: '#5b2bc4',
      fill: 'rgba(91,43,196,0.14)',
      formatMax: formatYen,
    });

    const renderAreaCards = () => {
      if (!isNationwide || !areas?.length) return '';
      return `<section class="dash-box dash-areas-box">
        <div class="dash-areas-head">
          <h3>全国10エリア別 開発状況</h3>
          <span class="muted small">クリックで各エリアへカメラ移動</span>
        </div>
        <div class="dash-areas-grid">${areas.map((a) => {
          const ua = utilByArea?.[a.id];
          const uPct = ua?.active ? Math.round((ua.ratio ?? 1) * 100) : null;
          const uShort = uPct !== null && uPct < 100;
          const activeCls = a.cells > 0 || a.pop > 0 ? ' active' : '';
          return `<button type="button" class="dash-area-card${activeCls}" data-jump-lon="${a.centerLL[0]}" data-jump-lat="${a.centerLL[1]}" data-jump-kind="japan-area" data-jump-id="${esc(a.id)}">
            <div class="dac-top"><b>${esc(a.name)}</b>${uPct !== null ? `<span class="dac-util${uShort ? ' warn' : ''}" title="ライフライン充足率（電力・水道・下水・ごみ）">⚡${uPct}%</span>` : '<span class="dac-util idle">未開発</span>'}</div>
            <div class="dac-pop">${formatPeople(a.pop)}</div>
            <div class="dac-meta"><span>GDP ${formatYen(a.gdp)}</span><span>${a.railStars ? `🚆${(a.railShare * 100).toFixed(0)}%` : '—'}</span></div>
          </button>`;
        }).join('')}</div>
      </section>`;
    };

    const renderAdminTable = (rows, { showPref = false, limit = 12 } = {}) => {
      if (!rows.length) return '<p class="muted small">用途地域を指定すると都道府県・市区町村別に自動集計されます。</p>';
      return `<div class="admin-table-wrap"><table class="admin-table">
        <thead><tr><th>名称</th><th>人口</th><th>昼間</th><th>従業者</th><th>GDP</th><th>地価</th><th title="発生トリップに占める鉄道（在来線・新幹線）の割合。★3＝地方中核都市、★5＝大都市の都心並み">鉄道分担</th></tr></thead>
        <tbody>${rows.slice(0, limit).map((r) => `<tr data-jump-lon="${r.centerLL[0]}" data-jump-lat="${r.centerLL[1]}" data-jump-kind="area" data-jump-id="${esc(r.name)}">
          <td><b>${esc(r.name)}</b>${showPref ? `<small class="admin-pref">${esc(r.pref)}</small>` : ''}</td>
          <td>${formatPeople(r.pop)}</td>
          <td>${formatPeople(r.dayPop)}</td>
          <td>${formatPeople(r.jobs)}</td>
          <td>${formatYen(r.gdp)}</td>
          <td>${r.avgLandValue ? `${Math.round(r.avgLandValue / 10000).toLocaleString()}万` : '—'}</td>
          <td>${r.railStars ? `<span class="stars">${'★'.repeat(r.railStars)}<s>${'★'.repeat(5 - r.railStars)}</s></span> <small>${(r.railShare * 100).toFixed(1)}%</small>` : '—'}</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    };

    const pdev = summarizePlayerDev(game, { startYear: START_YEAR });
    const renderPlayerDevSection = () => {
      const pt = pdev.totals;
      if (!pdev.hasAny) {
        return `<section class="dash-box dash-pdev-box empty">
          <div class="dash-areas-head">
            <h3>🏗️ あなたの開発成果</h3>
            <span class="muted small">更地に用途地域・路線・駅を配置すると、ここにあなたの開発分だけ切り出して集計されます</span>
          </div>
        </section>`;
      }
      const areaRows = pdev.areas.length
        ? `<div class="admin-table-wrap"><table class="admin-table">
            <thead><tr><th>開発エリア</th><th>開始</th><th>面積</th><th>人口（開発前→現在）</th><th>従業者</th><th>GDP</th><th>平均地価</th><th>開発度</th></tr></thead>
            <tbody>${pdev.areas.slice(0, 15).map((a) => `<tr data-jump-lon="${a.centerLL[0]}" data-jump-lat="${a.centerLL[1]}" data-jump-kind="area" data-jump-id="${esc(a.name)}">
              <td>${a.isDistrict ? `<i class="pdev-dot" style="background:${esc(a.color)}"></i>` : ''}<b>${esc(a.name)}</b><small class="admin-pref">${esc(a.pref)}</small></td>
              <td><small>${esc(a.sinceLabel)}</small></td>
              <td>${a.areaKm2.toFixed(2)}km² <small class="muted">(${a.cells})</small></td>
              <td><b class="${a.popDelta > 0 ? 'plus' : ''}">${a.popDelta >= 0 ? '+' : ''}${formatPeople(a.popDelta)}</b> <small class="muted">(${formatPeople(a.basePop)}→${formatPeople(a.pop)})</small></td>
              <td>${formatPeople(a.jobs)}</td>
              <td>${formatYen(a.gdp)}</td>
              <td>${a.avgLandValue ? `${Math.round(a.avgLandValue / 10000).toLocaleString()}万` : '—'}</td>
              <td>${Math.round(a.avgDev * 100)}%${a.maxBlv > 1 ? ` <small>Lv${a.maxBlv}</small>` : ''}</td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : '<p class="muted small">用途地域（5）を塗ると、エリア別の人口増・GDP・地価推移がここに表示されます。</p>';
      const nodeList = pdev.nodes.length
        ? `<ol class="rank">${pdev.nodes.slice(0, 8).map((n) =>
            `<li data-jump-lon="${n.ll[0]}" data-jump-lat="${n.ll[1]}" data-jump-kind="node" data-jump-id="${esc(n.id)}">
              <span>${esc(n.name)} <small class="muted">${esc(INFRA_NODES[n.kind]?.short || INFRA_NODES[n.kind]?.name || '')}</small></span>
              <b>${formatPeople(n.ridership)}/日</b>
            </li>`
          ).join('')}</ol>`
        : '<p class="muted small">まだ新設した駅・IC・拠点はありません</p>';
      const lineList = pdev.lines.length
        ? `<ol class="rank">${pdev.lines.slice(0, 8).map((l) =>
            `<li${l.ll ? ` data-jump-lon="${l.ll[0]}" data-jump-lat="${l.ll[1]}" data-jump-kind="area" data-jump-id="${esc(l.name)}"` : ''}>
              <span><i class="pdev-dot" style="background:${esc(l.color)}"></i>${esc(l.name)} <small class="muted">${l.lengthKm.toFixed(1)}km</small></span>
              <b>${formatPeople(l.riders)}/日 <small class="${l.profit < 0 ? 'minus' : 'plus'}">${l.profit >= 0 ? '+' : ''}${formatYen(l.profit)}</small></b>
            </li>`
          ).join('')}</ol>`
        : '<p class="muted small">まだ新規開業した系統はありません</p>';
      return `<section class="dash-box dash-pdev-box">
        <div class="dash-areas-head">
          <h3>🏗️ あなたの開発成果（全国合計から自分の開拓分だけ抽出）</h3>
          <button type="button" class="mini-btn" data-open-playerdev-overlay="1">🗺️ 地図で開発エリアを強調表示</button>
        </div>
        <div class="dash-kpis dash-pdev-kpis">
          <div class="kpi"><span>開拓エリア人口増</span><b class="${pt.popDelta > 0 ? 'plus' : ''}">${pt.popDelta >= 0 ? '+' : ''}${formatPeople(pt.popDelta)}</b><small>現在 ${formatPeople(pt.pop)}（開発前 ${formatPeople(pt.basePop)}）</small></div>
          <div class="kpi"><span>開拓エリア従業者・昼間</span><b>${formatPeople(pt.jobs)}</b><small>昼間人口 ${formatPeople(pt.dayPop)}</small></div>
          <div class="kpi"><span>生み出した地域GDP</span><b>${formatYen(pt.gdp)}</b><small>平均開発度 ${Math.round(pt.avgDev * 100)}%（最大Lv${pt.maxBlv || 1}）</small></div>
          <div class="kpi"><span>開拓面積・平均地価</span><b>${pt.areaKm2.toFixed(2)} km²</b><small>${pt.cells}セル・地価 ${pt.avgLandValue ? `${Math.round(pt.avgLandValue / 10000).toLocaleString()}万/m²` : '—'}</small></div>
          <div class="kpi"><span>新設インフラ</span><b>道${pt.roadKm.toFixed(1)} / 鉄${pt.railKm.toFixed(1)}km</b><small>新設駅/IC ${pt.nodeCount}・特別建物 ${pt.buildingCount}棟</small></div>
          <div class="kpi"><span>自作系統の成績</span><b>${pt.lineCount}系統・${formatPeople(pt.lineRiders)}/日</b><small class="${pt.lineProfit < 0 ? 'minus' : 'plus'}">年間損益 ${pt.lineProfit >= 0 ? '+' : ''}${formatYen(pt.lineProfit)}</small></div>
        </div>
        <h4 class="subh">開発エリア別 ビフォー／アフター（${pdev.areas.length}エリア・クリックでカメラ移動）</h4>
        ${areaRows}
        ${(pdev.nodes.length || pdev.lines.length) ? `<div class="dash-grid" style="margin-top:10px;margin-bottom:0">
          <div><h4 class="subh">あなたが新設した駅・拠点（${pdev.nodes.length}）</h4>${nodeList}</div>
          <div><h4 class="subh">あなたが開業した運行系統（${pdev.lines.length}）</h4>${lineList}</div>
        </div>` : ''}
      </section>`;
    };

    containerEl.innerHTML = `<div class="dash-card">
      <div class="dash-head">
        <div>
          <h2>国土・経済統計ダッシュボード</h2>
          <p class="muted small">${isNationwide ? 'あなたの開発成果・全国10エリア・47都道府県・市区町村別統計' : 'あなたの開発成果・都道府県/市区町村別統計'}・地域GDP・産業構造・交通機関分担率</p>
        </div>
        <button class="dash-close" data-close-dash="1" title="閉じる（G / Esc）">✕</button>
      </div>

      ${renderPlayerDevSection()}

      <div class="dash-kpis">
        <div class="kpi"><span>総人口（夜間 / 昼間）</span><b>${formatPeople(s.pop)}</b><small>昼間 ${formatPeople(s.dayPop)}</small></div>
        <div class="kpi"><span>総従業者数</span><b>${formatPeople(s.jobs)}</b><small>日トリップ ${formatPeople(s.totalTrips || 0)}</small></div>
        <div class="kpi"><span>地域GDP（年額）</span><b>${formatYen(s.gdp)}</b><small>1人当たり ${formatYen(s.gdpPerCapita || 0)}</small></div>
        <div class="kpi"><span>年間財政収支</span><b class="${net < 0 ? 'minus' : ''}">${net >= 0 ? '+' : ''}${formatYen(net)}</b><small>税 ${formatYen(s.tax)}・運賃 ${formatYen(s.transitRevenue || 0)} / 支出 ${formatYen((s.serviceCost || 0) + s.upkeep + (s.transitOpCost || 0) + (s.debtService || 0))}</small></div>
        <div class="kpi"><span>鉄道網延長</span><b>${(railKm + shinkansenKm).toFixed(1)} km</b><small>在来 ${railKm.toFixed(1)} / 新幹線 ${shinkansenKm.toFixed(1)}</small></div>
        <div class="kpi"><span>道路骨格延長</span><b>${(arterialKm + highwayKm).toFixed(1)} km</b><small>一般 ${arterialKm.toFixed(1)} / 高速・高規格 ${highwayKm.toFixed(1)}</small></div>
      </div>

      ${renderAreaCards()}

      <div class="dash-grid">
        <section class="dash-box">
          <h3>都道府県別 統計（${prefectures.length}）</h3>
          ${renderAdminTable(prefectures, { showPref: false, limit: isNationwide ? 15 : 10 })}
        </section>
        <section class="dash-box">
          <h3>市区町村別 統計（上位15 / 全${municipalities.length}）</h3>
          ${renderAdminTable(municipalities, { showPref: prefectures.length > 1, limit: 15 })}
        </section>
      </div>

      <div class="dash-grid">
        <section class="dash-box">
          <h3>人口推移</h3>
          ${popSvg}
        </section>
        <section class="dash-box">
          <h3>地域GDP推移</h3>
          ${gdpSvg}
        </section>
      </div>

      <div class="dash-grid">
        <section class="dash-box">
          <h3>産業構造（地域GDP構成比）</h3>
          ${renderStackedBar(gdpItems)}
          <h4 class="subh">従業者構成比</h4>
          ${renderStackedBar(jobItems)}
        </section>
        <section class="dash-box">
          <h3>交通機関の輸送分担率</h3>
          ${renderStackedBar(modeItems)}
          <dl class="pkm-list">
            <dt>在来線 輸送人キロ</dt><dd>${(pkm.rail || 0).toLocaleString()} 人km/日</dd>
            <dt>新幹線 輸送人キロ</dt><dd>${(pkm.shinkansen || 0).toLocaleString()} 人km/日</dd>
            <dt>自動車 輸送人キロ</dt><dd>${(pkm.road || 0).toLocaleString()} 人km/日</dd>
          </dl>
        </section>
      </div>

      <div class="dash-grid dash-grid-3">
        <section class="dash-box">
          <h3>乗降・取扱トップ拠点</h3>
          ${topNodes.length ? `<ol class="rank">${topNodes.map((n) =>
            `<li data-jump-lon="${n.ll[0]}" data-jump-lat="${n.ll[1]}" data-jump-kind="node" data-jump-id="${esc(n.id)}">
              <span>${esc(n.name || INFRA_NODES[n.kind].name)}</span><b>${formatPeople(n.ridership || 0)}/日</b>
            </li>`
          ).join('')}</ol>` : '<p class="muted small">拠点なし</p>'}
        </section>

        <section class="dash-box">
          <h3>混雑率ワースト路線</h3>
          ${topEdges.length ? `<ol class="rank">${topEdges.map((e) => {
            const mid = e.path[Math.floor(e.path.length / 2)];
            const pctVal = Math.round((e.congestion || 0) * 100);
            return `<li data-jump-lon="${mid[0]}" data-jump-lat="${mid[1]}" data-jump-kind="edge" data-jump-id="${esc(e.id)}">
              <span>${esc(INFRA_EDGES[e.kind].name)} (${e.lengthKm.toFixed(1)}km)</span>
              <b class="${pctVal >= 90 ? 'minus' : ''}">${pctVal}%</b>
            </li>`;
          }).join('')}</ol>` : '<p class="muted small">路線なし</p>'}
        </section>

        <section class="dash-box">
          <h3>地価トップ地区（250m）</h3>
          ${topCells.length ? `<ol class="rank">${topCells.map((c) => {
            const a = c._admin || resolveAdminAt(c.ll[0], c.ll[1]);
            const place = a.district || a.muniShort;
            return `<li data-jump-lon="${c.ll[0]}" data-jump-lat="${c.ll[1]}" data-jump-kind="cell" data-jump-id="${esc(c.key)}">
              <span>${esc(place)}・${MESH_ZONES[c.zone]?.short || c.zone}</span>
              <b>${Math.round(c.landValue / 10000).toLocaleString()}万/m²</b>
            </li>`;
          }).join('')}</ol>` : '<p class="muted small">ゾーニングなし</p>'}
        </section>
      </div>
    </div>`;
  }

  return {
    isOpen: () => open,
    setOpen,
    toggle,
    render,
  };
}
