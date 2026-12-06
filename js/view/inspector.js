// サイドバー詳細インスペクタ（地域サマリー・施設ノード・路線エッジ・特別建物・250mセル・未開発地点＋名称変更）
import { getRegion } from '../config/regions.js';
import { INFRA_EDGES, INFRA_NODES, MESH_ZONES } from '../config/constants.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { resolveAdminAt, aggregateAdminStats } from '../config/places.js';
import { llToGrid, totalJobs } from '../model/grid.js';
import { sampleTerrain } from '../terrain.js';

const pct = (x) => `${Math.round((x || 0) * 100)}%`;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderEditableHeader(title, kind, id) {
  const safe = esc(title);
  return `<div class="title-edit-row">
    <h3 class="title-edit-h">${safe}</h3>
    <button type="button" class="rename-btn" data-rename-open="1" title="名前を変更">✏️ 変更</button>
  </div>
  <form class="rename-form" data-rename-kind="${kind}" data-rename-id="${esc(id)}" hidden>
    <input class="rename-input" type="text" maxlength="24" value="${safe}" aria-label="新しい名前" />
    <button type="submit" class="rename-save">保存</button>
    <button type="button" class="rename-cancel" data-rename-cancel="1">✕</button>
  </form>`;
}

export function renderInspector({ el, game, selected, formatYen, formatPeople, onClearSelection }) {
  if (!el || !game) return;
  const s = game.stats;
  const g = game.world.graph;
  const mesh = game.world.mesh;
  const buildings = game.world.buildings;
  const region = getRegion(game.regionId);

  if (!selected) {
    let roadKm = 0, railKm = 0;
    for (const e of g.edges.values()) {
      if (e.mode === 'road') roadKm += e.lengthKm;
      else if (e.mode === 'rail') railKm += e.lengthKm;
    }
    const hubs = [...g.nodes.values()].filter((n) => n.kind === 'port' || n.kind === 'airport');
    const bCount = buildings ? buildings.size : 0;
    const { municipalities } = aggregateAdminStats(mesh, g);
    const topMunis = municipalities.slice(0, 6);
    el.innerHTML = `<h3>${esc(region.name)}</h3><dl>
      <dt>夜間 / 昼間人口</dt><dd>${formatPeople(s.pop)} / ${formatPeople(s.dayPop)}</dd>
      <dt>総従業者</dt><dd>${formatPeople(s.jobs)}</dd>
      <dt>地域GDP</dt><dd>${formatYen(s.gdp || 0)}</dd>
      <dt>道路骨格</dt><dd>${roadKm.toFixed(1)} km</dd>
      <dt>鉄道骨格</dt><dd>${railKm.toFixed(1)} km</dd>
      <dt>用途地域</dt><dd>${mesh.size.toLocaleString()} セル</dd>
      <dt>特別建物</dt><dd>${bCount.toLocaleString()} 棟</dd>
      </dl><p class="muted small" style="margin:10px 0 4px">広域拠点（港湾・空港）</p>
      <ol class="rank">${hubs.map((h) => `<li data-node="${esc(h.id)}"><span>${esc(h.name)}</span><b>${formatPeople(h.ridership || 0)}/日</b></li>`).join('')}</ol>
      ${topMunis.length ? `<p class="muted small" style="margin:10px 0 4px">発展中の市区町村（統計で全件表示）</p>
      <ol class="rank">${topMunis.map((m) => `<li data-muni-lon="${m.centerLL[0]}" data-muni-lat="${m.centerLL[1]}"><span>${esc(m.name)}</span><b>${formatPeople(m.pop)}</b></li>`).join('')}</ol>` : ''}
      <p class="muted small">日本式用途地域を指定し、幹線・鉄道・特別建物（公園・大学・ドーム・タワー等）で国土を発展させます。</p>`;
    return;
  }

  const backBtn = `<button class="ghost" data-back="1">← ${esc(region.name)}全体へ戻る</button>`;

  if (selected.kind === 'building') {
    const b = buildings?.get(selected.id);
    if (!b) { onClearSelection(); return; }
    const def = SPECIAL_BUILDINGS[b.kind];
    const admin = resolveAdminAt(b.ll[0], b.ll[1]);
    const jobs = def.jobs.commercial + def.jobs.office + def.jobs.industry + def.jobs.agriculture;
    const fx = def.effects;
    const bonusLines = [];
    if (fx.landValueBoost) bonusLines.push(`地価 ${fx.landValueBoost > 0 ? '+' : ''}${Math.round(fx.landValueBoost * 100)}%`);
    if (fx.growthBoost) bonusLines.push(`成長 +${Math.round(fx.growthBoost * 100)}%`);
    if (fx.officeGdpBoost) bonusLines.push(`業務GDP +${Math.round(fx.officeGdpBoost * 100)}%`);
    if (fx.commercialGdpBoost) bonusLines.push(`商業GDP +${Math.round(fx.commercialGdpBoost * 100)}%`);
    if (fx.industryGdpBoost) bonusLines.push(`工業GDP +${Math.round(fx.industryGdpBoost * 100)}%`);
    if (fx.pollutionDelta < 0) bonusLines.push(`公害緩和 ${Math.round(fx.pollutionDelta * 100)}%`);
    el.innerHTML = `${renderEditableHeader(b.name, 'building', b.id)}<dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      <dt>種別</dt><dd>${esc(def.name)}</dd>
      <dt>影響半径</dt><dd>${def.radiusKm.toFixed(1)} km</dd>
      <dt>施設雇用</dt><dd>${formatPeople(jobs)}</dd>
      <dt>1日来訪者</dt><dd>${formatPeople(def.visitors)}/日</dd>
      <dt>年間維持費</dt><dd>${formatYen(def.upkeep)}</dd>
      </dl><p class="muted small" style="margin:8px 0 4px"><b>周辺効果：</b>${bonusLines.join('・') || '—'}</p>
      <p class="muted small">${esc(def.desc)}</p>${backBtn}`;
    return;
  }

  if (selected.kind === 'node') {
    const n = g.getNode(selected.id);
    if (!n) { onClearSelection(); return; }
    const def = INFRA_NODES[n.kind];
    const admin = resolveAdminAt(n.ll[0], n.ll[1]);
    const deg = g.degree(n.id);
    const transfers = g.getTransferLinks().filter((l) => l.from === n.id || l.to === n.id).length;
    const congPct = Math.round((n.congestion || 0) * 100);
    el.innerHTML = `${renderEditableHeader(n.name || def.name, 'node', n.id)}<dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      <dt>種別</dt><dd>${n.fixed ? '初期ゲートウェイ' : esc(def.name)}</dd>
      <dt>1日利用・取扱量</dt><dd>${formatPeople(n.ridership || 0)}/日</dd>
      <dt>処理容量</dt><dd>${formatPeople(n.capacity)}/日</dd>
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>接続路線</dt><dd>${deg} 本（乗換 ${transfers}）</dd>
      <dt>年間維持費</dt><dd>${formatYen(n.upkeep)}</dd>
      </dl>${congPct >= 95 ? '<p class="warn-box">拠点の処理容量に近づいています。周辺にバイパス路線や別拠点を分散配置すると混雑が緩和します。</p>' : ''}${n.description ? `<p class="muted small">${esc(n.description)}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'edge') {
    const e = g.getEdge(selected.id);
    if (!e) { onClearSelection(); return; }
    const def = INFRA_EDGES[e.kind];
    const mid = e.path[Math.floor(e.path.length / 2)];
    const admin = mid ? resolveAdminAt(mid[0], mid[1]) : null;
    const congPct = Math.round((e.congestion || 0) * 100);
    const trackLabel = e.mode === 'rail'
      ? (e.tracks === 1 ? '単線' : e.tracks === 2 ? '複線' : e.tracks === 4 ? '複々線' : `${e.tracks}線`)
      : `${e.tracks}車線`;
    const targetSpd = Math.round(e.targetSpeedKmh || def.maxSpeedKmh);
    const actualSpd = Math.round(e.designSpeedKmh);
    const curveNote = targetSpd - actualSpd >= 4 ? ` <small class="minus">（カーブ減速 −${targetSpd - actualSpd}）</small>` : '';
    el.innerHTML = `<h3>${esc(def.name)}（${trackLabel}）</h3><dl>
      ${admin ? `<dt>通過エリア</dt><dd>${esc(admin.pref)} ${esc(admin.muni)}</dd>` : ''}
      <dt>区間延長</dt><dd>${e.lengthKm.toFixed(2)} km</dd>
      <dt>設定最高速度</dt><dd>${targetSpd} km/h</dd>
      <dt>実効設計速度</dt><dd>${actualSpd} km/h${curveNote}</dd>
      <dt>実効所要時間</dt><dd>${(e.effectiveTimeMin || e.freeFlowTimeMin).toFixed(1)} 分</dd>
      <dt>旅客断面交通量</dt><dd>${formatPeople(e.flowPassenger || 0)}/日</dd>
      <dt>貨物断面交通量</dt><dd>${formatPeople(e.flowFreight || 0)}/日</dd>
      <dt>輸送容量</dt><dd>${formatPeople(e.capacity)}/日</dd>
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>年間維持費</dt><dd>${formatYen(e.upkeep)}</dd>
      </dl>${congPct >= 90 ? '<p class="warn-box">混雑により所要時間が増大しています。車線・線数の多い並行路線やバイパスの整備が有効です。</p>' : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'cell') {
    const cell = mesh.get(selected.gx, selected.gy);
    if (!cell) { onClearSelection(); return; }
    const zDef = cell.zone ? MESH_ZONES[cell.zone] : null;
    const admin = resolveAdminAt(cell.ll[0], cell.ll[1]);
    const t = cell.terrain;
    const dayRatio = cell.pop > 10 ? (cell.dayPop / cell.pop).toFixed(2) : (cell.dayPop > 10 ? '都心型' : '—');
    el.innerHTML = `<h3>${zDef ? esc(zDef.name) : '未指定セル'}</h3><dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      ${zDef ? `<dt>容積率 / 高さ上限</dt><dd>${zDef.far}% / ${zDef.maxHeightM}m</dd>` : ''}
      <dt>開発度</dt><dd>${pct(cell.dev)}</dd>
      <dt>地価</dt><dd>${cell.landValue ? `${Math.round(cell.landValue / 10000).toLocaleString()}万円/m²` : '—'}</dd>
      <dt>夜間 / 昼間人口</dt><dd>${formatPeople(cell.pop)} / ${formatPeople(cell.dayPop)}</dd>
      <dt>昼夜間人口比</dt><dd>${dayRatio}</dd>
      <dt>従業者</dt><dd>${formatPeople(totalJobs(cell))}</dd>
      <dt>地域GDP寄与</dt><dd>${formatYen(cell.gdp || 0)}/年</dd>
      <dt>到達性(職/商/物)</dt><dd>${pct(cell.access.job)} / ${pct(cell.access.market)} / ${pct(cell.access.freight)}</dd>
      <dt>周辺混雑度</dt><dd>${pct(cell.congestion)}</dd>
      <dt>標高 / 傾斜</dt><dd>${t && !t.isWater ? `${t.elev.toFixed(0)}m / ${(t.slope * 100).toFixed(1)}%` : '—'}</dd>
      <dt>水辺 / 適性</dt><dd>${t ? `${pct(t.waterfront)} / ${pct(t.buildable)}` : '読込中'}</dd>
      </dl>${zDef?.note ? `<p class="muted small" style="margin:8px 0 0">${esc(zDef.note)}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'point') {
    const [lon, lat] = selected.ll;
    const [gx, gy] = llToGrid(lon, lat);
    const cell = mesh.get(gx, gy);
    if (cell) {
      renderInspector({ el, game, selected: { kind: 'cell', gx, gy }, formatYen, formatPeople, onClearSelection });
      return;
    }
    const admin = resolveAdminAt(lon, lat);
    const t = sampleTerrain(lon, lat);
    if (!t) {
      el.innerHTML = `<h3>地形データ読込中</h3><dl><dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd></dl><p class="muted small">拡大すると標高・傾斜・開発適性を確認できます。</p>${backBtn}`;
      return;
    }
    el.innerHTML = `<h3>${t.isWater ? '水域' : '未開発地'}（250mセル）</h3><dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      <dt>標高</dt><dd>${t.isWater ? '海・水域' : `${t.elev.toFixed(1)} m`}</dd>
      <dt>傾斜</dt><dd>${t.isWater ? '—' : `${(t.slope * 100).toFixed(1)} %`}</dd>
      <dt>水辺近接</dt><dd>${pct(t.waterfront)}</dd>
      <dt>開発適性</dt><dd>${pct(t.buildable)}</dd>
      </dl><p class="muted small">${t.isWater ? '水域には指定できません。' : (t.buildable > 0 ? '用途地域（5）や建物（7）を配置できます。' : '急傾斜または高標高のため開発不可です。')}</p>${backBtn}`;
  }
}

