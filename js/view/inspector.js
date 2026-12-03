// サイドバー詳細インスペクタ（地域サマリー・施設ノード・路線エッジ・250mセル・未開発地点）
import { getRegion } from '../config/regions.js';
import { INFRA_EDGES, INFRA_NODES, MESH_ZONES } from '../config/constants.js';
import { llToGrid, totalJobs } from '../model/grid.js';
import { sampleTerrain } from '../terrain.js';

const pct = (x) => `${Math.round((x || 0) * 100)}%`;

export function renderInspector({ el, game, selected, formatYen, formatPeople, onClearSelection }) {
  if (!el || !game) return;
  const s = game.stats;
  const g = game.world.graph;
  const mesh = game.world.mesh;
  const region = getRegion(game.regionId);

  if (!selected) {
    let roadKm = 0, railKm = 0;
    for (const e of g.edges.values()) {
      if (e.mode === 'road') roadKm += e.lengthKm;
      else if (e.mode === 'rail') railKm += e.lengthKm;
    }
    const hubs = [...g.nodes.values()].filter((n) => n.kind === 'port' || n.kind === 'airport');
    el.innerHTML = `<h3>${region.name}</h3><dl>
      <dt>夜間 / 昼間人口</dt><dd>${formatPeople(s.pop)} / ${formatPeople(s.dayPop)}</dd>
      <dt>総従業者</dt><dd>${formatPeople(s.jobs)}</dd>
      <dt>地域GDP</dt><dd>${formatYen(s.gdp || 0)}</dd>
      <dt>道路骨格</dt><dd>${roadKm.toFixed(1)} km</dd>
      <dt>鉄道骨格</dt><dd>${railKm.toFixed(1)} km</dd>
      <dt>ゾーニング</dt><dd>${mesh.size.toLocaleString()} セル</dd>
      </dl><p class="muted small" style="margin:10px 0 4px">広域拠点（港湾・空港）</p>
      <ol class="rank">${hubs.map((h) => `<li data-node="${h.id}"><span>${h.name}</span><b>${formatPeople(h.ridership || 0)}/日</b></li>`).join('')}</ol>
      <p class="muted small">骨格インフラ（幹線・高速・鉄道・新幹線）を引き、250mメッシュにゾーニングして国土を開発します。右上でGISオーバーレイ、上部「統計」で詳細指標を確認できます。</p>`;
    return;
  }

  const backBtn = `<button class="ghost" data-back="1">← ${region.name}全体へ戻る</button>`;

  if (selected.kind === 'node') {
    const n = g.getNode(selected.id);
    if (!n) { onClearSelection(); return; }
    const def = INFRA_NODES[n.kind];
    const deg = g.degree(n.id);
    const transfers = g.getTransferLinks().filter((l) => l.from === n.id || l.to === n.id).length;
    const congPct = Math.round((n.congestion || 0) * 100);
    el.innerHTML = `<h3>${n.name || def.name}</h3><dl>
      <dt>種別</dt><dd>${n.fixed ? '初期ゲートウェイ' : def.name}</dd>
      <dt>1日利用・取扱量</dt><dd>${formatPeople(n.ridership || 0)}/日</dd>
      <dt>処理容量</dt><dd>${formatPeople(n.capacity)}/日</dd>
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>接続路線</dt><dd>${deg} 本（乗換 ${transfers}）</dd>
      <dt>年間維持費</dt><dd>${formatYen(n.upkeep)}</dd>
      </dl>${congPct >= 95 ? '<p class="warn-box">拠点の処理容量に近づいています。周辺にバイパス路線や別拠点を分散配置すると混雑が緩和します。</p>' : ''}${n.description ? `<p class="muted small">${n.description}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'edge') {
    const e = g.getEdge(selected.id);
    if (!e) { onClearSelection(); return; }
    const def = INFRA_EDGES[e.kind];
    const congPct = Math.round((e.congestion || 0) * 100);
    el.innerHTML = `<h3>${def.name}</h3><dl>
      <dt>区間延長</dt><dd>${e.lengthKm.toFixed(2)} km</dd>
      <dt>設計最高速度</dt><dd>${Math.round(e.designSpeedKmh)} km/h</dd>
      <dt>実効所要時間</dt><dd>${(e.effectiveTimeMin || e.freeFlowTimeMin).toFixed(1)} 分</dd>
      <dt>旅客断面交通量</dt><dd>${formatPeople(e.flowPassenger || 0)}/日</dd>
      <dt>貨物断面交通量</dt><dd>${formatPeople(e.flowFreight || 0)}/日</dd>
      <dt>輸送容量</dt><dd>${formatPeople(e.capacity)}/日</dd>
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>年間維持費</dt><dd>${formatYen(e.upkeep)}</dd>
      </dl>${congPct >= 90 ? '<p class="warn-box">混雑により所要時間が増大しています。並行路線・高速化・新線バイパスの検討が有効です。</p>' : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'cell') {
    const cell = mesh.get(selected.gx, selected.gy);
    if (!cell) { onClearSelection(); return; }
    const zDef = cell.zone ? MESH_ZONES[cell.zone] : null;
    const t = cell.terrain;
    const dayRatio = cell.pop > 10 ? (cell.dayPop / cell.pop).toFixed(2) : (cell.dayPop > 10 ? '都心型' : '—');
    el.innerHTML = `<h3>${zDef ? zDef.name : '未指定セル'}（250m）</h3><dl>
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
      </dl>${backBtn}`;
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
    const t = sampleTerrain(lon, lat);
    if (!t) {
      el.innerHTML = `<h3>地形データ読込中</h3><p class="muted small">拡大すると標高・傾斜・開発適性を確認できます。</p>${backBtn}`;
      return;
    }
    el.innerHTML = `<h3>${t.isWater ? '水域' : '未開発地'}（250mセル）</h3><dl>
      <dt>標高</dt><dd>${t.isWater ? '海・水域' : `${t.elev.toFixed(1)} m`}</dd>
      <dt>傾斜</dt><dd>${t.isWater ? '—' : `${(t.slope * 100).toFixed(1)} %`}</dd>
      <dt>水辺近接</dt><dd>${pct(t.waterfront)}</dd>
      <dt>開発適性</dt><dd>${pct(t.buildable)}</dd>
      </dl><p class="muted small">${t.isWater ? '水域にはゾーニングできません。' : (t.buildable > 0 ? 'ゾーニングツール（5）で用途を指定できます。' : '急傾斜または高標高のため開発不可です。')}</p>${backBtn}`;
  }
}
