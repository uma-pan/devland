// サイドバー詳細インスペクタ（地域サマリー・施設ノード・路線エッジ・特別建物・250mセル・未開発地点＋名称変更）
import { renderStationODHTML } from './stationOD.js';
import { SERVICE_TYPES, SERVICE_IDS, effectiveCoverage } from '../model/services.js';
import { getRegion } from '../config/regions.js';
import { INFRA_EDGES, INFRA_NODES, INFRA_GRADES, INFRA_GRADE_KEYS, ROAD_EDGE_KINDS, RAIL_EDGE_KINDS, MESH_ZONES, START_YEAR, levelLabel } from '../config/constants.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { UTILITY_TYPES } from '../model/utilities.js';
import { BUILDING_STATUS, targetLevel } from '../model/buildingLevel.js';
import { resolveAdminAt, aggregateAdminStats } from '../config/places.js';
import { evaluateUpgradeCost, resolveEdgeGrade } from '../model/cost.js';
import { llToGrid, totalJobs } from '../model/grid.js';
import { sampleTerrain } from '../terrain.js';
import { isRevenueEdgeKind, findLineOfEdge } from '../sim/finance.js';
import { maxTphForTracks, tphLabel } from '../config/transit.js';
import { analyzeProfile, profileSVG } from '../model/profile.js';
import { STATION_LEVELS } from '../sim/stationInfo.js';
import { TURNBACK_TPH } from '../model/operations.js';
import { JUNCTION_FORMS, junctionType, formOf, formsFor, formCost, formUpkeep, formCapMult, junctionDelayMin, junctionDelayBreakdown, junctionEdgeDelayMin, isBuiltIC, rampLinks } from '../model/junctions.js';
import { planOverpass } from '../model/overpass.js';
import { DEPOT_LEVELS, NO_DEPOT_KM } from '../model/fleet.js';
import { FREIGHT_YARD_COST, FREIGHT_YARD_UPKEEP } from '../model/freight.js';
import { FLYOVER_COST, FLYOVER_UPKEEP } from '../model/operations.js';
import { RAW_ITEMS, GOODS, cellProcCapacity } from '../model/industryChain.js';
import { ROAD_EXTRAS, ROAD_EXTRA_IDS, extraAllowed, hasExtra, extraCost, EXTRA_UPKEEP_RATE, JUNCTION_OPTIONS, JUNCTION_OPTION_IDS, junctionOptionAllowed, hasJunctionOption } from '../model/roadDetails.js';
import { MODULES, modulesFor, hasModule } from '../model/modules.js';
import { MAX_FLIGHTS, SEATS_PER_FLIGHT, refFare } from '../model/airRoutes.js';
import { PASSAGE_KINDS, passageCandidates, passageEndpointOk, passageLengthKm, passageTimeMin, walkTransferMin } from '../model/passages.js';
import { DISTRICT_POLICIES } from '../model/districts.js';
import { buildCityProfile } from '../sim/cityProfile.js';

// 一方通行の切り替え・向きの反転（ランプは既定で一方通行）
function renderOneway(g, e) {
  const def = INFRA_EDGES[e.kind];
  return `<div class="st-levels"><div class="upgrade-title"><span>${def.ramp ? '↪️ ランプの向き' : '➡️ 一方通行'}</span></div>
    <div class="ow-row">
      <button type="button" class="st-lv${e.oneway ? '' : ' on'}" data-edge-oneway="0" data-edge-id="${esc(e.id)}"${e.oneway ? '' : ' disabled'}><b>↔️ 双方向</b></button>
      <button type="button" class="st-lv${e.oneway ? ' on' : ''}" data-edge-oneway="1" data-edge-id="${esc(e.id)}"${e.oneway ? ' disabled' : ''}><b>➡️ 一方通行</b></button>
      ${e.oneway ? `<button type="button" class="st-lv" data-edge-reverse="1" data-edge-id="${esc(e.id)}"><b>🔄 向きを反転</b></button>` : ''}
    </div>
    ${e.oneway ? '<p class="muted small">地図の矢印の向きだけ通れます。</p>' : ''}
    ${def.ramp ? '<p class="muted small">高速本線は上下線をまとめて1本で表しています。本線から別の本線・一般道へ行くランプと、戻るランプを別々に引くと、行き来できるJCT・ICになります。</p>' : ''}</div>`;
}

// 道路の付帯設備（D5）
function renderRoadExtras(e, formatYen) {
  const ids = ROAD_EXTRA_IDS.filter((id) => extraAllowed(e, id) || hasExtra(e, id));
  if (!ids.length) return '';
  const rows = ids.map((id) => {
    const x = ROAD_EXTRAS[id];
    const on = hasExtra(e, id);
    return `<li><span title="${esc(x.desc)}">${x.icon} ${x.name}${on ? ' <small class="pos">設置済み</small>' : ''}<small class="muted">（${esc(x.desc)}）</small></span>
      <button type="button" class="mini-btn" data-road-extra="${id}" data-edge-id="${esc(e.id)}" data-on="${on ? 0 : 1}">${on ? '撤去' : `設置 ${formatYen(extraCost(e, id))}`}</button></li>`;
  }).join('');
  const busNote = !extraAllowed(e, 'bus_lane') && INFRA_EDGES[e.kind]?.directAccess ? '<p class="muted small">🚌 バス専用レーンは4車線以上の道路に設置できます。</p>' : '';
  return `<div class="depot-box"><div class="upgrade-title"><span>🛣️ 道路の付帯設備</span></div><ul class="psg-list module-list">${rows}</ul>${busNote}<p class="muted small">維持費は工事費の年 ${Math.round(EXTRA_UPKEEP_RATE * 100)}%。沿道（道路から約250m）の地価・公害に効きます。</p></div>`;
}

// 交差点の制御（D5）：平面交差点のみ
function renderJunctionOptions(g, n, formatYen) {
  const t = junctionType(g, n);
  const form = JUNCTION_FORMS[formOf(g, n)];
  if (!junctionOptionAllowed(form, t)) return '';
  const rows = JUNCTION_OPTION_IDS.map((id) => {
    const o = JUNCTION_OPTIONS[id];
    const on = hasJunctionOption(n, id);
    return `<li><span title="${esc(o.desc)}">${o.icon} ${o.name}${on ? ' <small class="pos">実施中</small>' : ''}<small class="muted">（${esc(o.desc)}）</small></span>
      <button type="button" class="mini-btn" data-jopt="${id}" data-node-id="${esc(n.id)}" data-on="${on ? 0 : 1}">${on ? 'やめる' : (o.cost ? `実施 ${formatYen(o.cost)}` : '実施（無料）')}</button></li>`;
  }).join('');
  return `<div class="depot-box"><div class="upgrade-title"><span>🚦 交差点の制御</span></div><ul class="psg-list module-list">${rows}</ul></div>`;
}

// 交差点・JCT・IC の形式の選択ボタン
function renderJunctionForms(g, n, formatYen, skip = []) {
  const t = junctionType(g, n);
  const cur = formOf(g, n);
  const ids = formsFor(g, n).filter((id) => id === cur || !skip.includes(id));
  if (ids.length < 2) return '';
  const base = INFRA_NODES[n.kind].capacity * (n.level || 1);
  const btns = ids.map((id) => {
    const f = JUNCTION_FORMS[id];
    const on = id === cur;
    const cap = Math.round((base * formCapMult(f, t)) / 1000) / 10;
    const cost = formCost(f, t);
    const up = formUpkeep(f, t);
    return `<button type="button" class="st-lv jf-btn${on ? ' on' : ''}" data-junction-control="${id}" data-node-id="${esc(n.id)}"${on ? ' disabled' : ''}>
      <b>${f.icon} ${f.name}</b><small>${f.atGrade ? '' : 'ランプ'}容量${cap}万台/日・${on ? '現在' : (cost ? formatYen(cost) : '無料')}${up > 0 ? `・維持${formatYen(up)}/年` : up < 0 ? `・維持費${formatYen(-up)}/年減` : ''}</small>
      <small class="muted">${f.desc}</small></button>`;
  }).join('');
  const title = t === 'jct' ? '🛣️ JCTの形式を変更' : t === 'ic' ? '🔁 ICの形式を変更' : '🚦 交差点の形式を変更';
  return `<div class="st-levels"><div class="upgrade-title"><span>${title}</span></div>${btns}</div>`;
}

// 一般道の交差点を実際の高架＋側道の立体交差にするボタン
function renderOverpassBtn(g, n, formatYen) {
  const plan = planOverpass(g, null, { nodeId: n.id });
  if (!plan.ok) return `<p class="muted small">🌉 ${esc(plan.reason)}</p>`;
  const kn = INFRA_EDGES[plan.kind].short || INFRA_EDGES[plan.kind].name;
  return `<div class="st-levels"><div class="upgrade-title"><span>🌉 実際に立体交差をつくる</span></div>
    <button type="button" class="st-lv jf-btn" data-junction-overpass="1" data-node-id="${esc(n.id)}">
      <b>🌉 ${esc(kn)}を高架にする</b><small>高架${plan.lengthKm.toFixed(2)}km・${plan.tracks}車線・${formatYen(plan.cost)}</small>
      <small class="muted">交差点の前後を高架の本線でまたぎ、地上は側道として信号交差点に残します（道路ができるので後から改良・撤去できます）。</small></button></div>`;
}

// 主道路の素通り／平面部・ランプの遅れ（表示）
function delayRows(g, n) {
  if (isBuiltIC(g, n)) {
    const es = g.edgesOf(n.id);
    const rampE = es.find((e) => INFRA_EDGES[e.kind]?.ramp);
    const roadE = es.find((e) => INFRA_EDGES[e.kind]?.directAccess);
    return `${rampE ? `<dt>料金所（ランプ側）</dt><dd>${junctionEdgeDelayMin(g, n, rampE).toFixed(1)}分/台</dd>` : ''}${roadE ? `<dt>一般道側</dt><dd>${junctionEdgeDelayMin(g, n, roadE).toFixed(1)}分/台</dd>` : ''}`;
  }
  const f = JUNCTION_FORMS[formOf(g, n)];
  const d = junctionDelayBreakdown(g, n);
  const avg = junctionDelayMin(g, n);
  const cls = (x) => (x >= 1 ? 'minus' : '');
  if (f.atGrade || d.main == null) return `<dt>通過の遅れ</dt><dd class="${cls(avg)}">平均 ${avg.toFixed(1)}分/台</dd>`;
  const mk = d.mainKind ? (INFRA_EDGES[d.mainKind].short || INFRA_EDGES[d.mainKind].name) : '主道路';
  return `<dt>${esc(mk)}（本線）</dt><dd class="${cls(d.main)}">${d.main.toFixed(2)}分/台</dd>
    <dt>ランプ・${f.fullGrade ? '乗換' : '平面部'}</dt><dd class="${cls(d.side)}">${d.side.toFixed(1)}分/台</dd>`;
}

// 交差点・JCT の詳細と、形式（信号／ラウンドアバウト／片側高架／トランペット型／タービン型…）の変更
function renderJunction(g, n, formatYen, formatPeople, backBtn) {
  const t = junctionType(g, n);
  const roads = g.edgesOf(n.id).filter((e) => INFRA_EDGES[e.kind]?.mode === 'road');
  const kinds = [...new Set(roads.map((e) => INFRA_EDGES[e.kind].short || INFRA_EDGES[e.kind].name))].join('・');
  const cong = Math.round((n.congestion || 0) * 100);
  const cars = (v) => `${formatPeople(v).replace(/人$/, '')}台`;
  if (t === 'merge' && !roads.some((e) => INFRA_EDGES[e.kind]?.ramp)) {
    const el = roads.find((e) => e.grade === 'elevated');
    return `<h3>${esc(n.name || '立体交差の取り付け部')}</h3><dl>
      <dt>接続</dt><dd>${roads.length}方向（${esc(kinds)}）</dd>
      ${el ? `<dt>高架の本線</dt><dd>${(el.lengthKm || 0).toFixed(2)}km・${el.tracks}車線</dd>` : ''}
      <dt>通過の遅れ</dt><dd>${junctionDelayMin(g, n).toFixed(2)}分/台</dd></dl>
      <p class="muted small">ここで本線は高架へ上がり、交差点に出入りする車は地上の側道へ分かれます。信号はありません。</p>${backBtn}`;
  }
  if (t === 'merge') {
    const d = junctionDelayBreakdown(g, n);
    const ramps = roads.filter((e) => INFRA_EDGES[e.kind]?.ramp);
    const inR = ramps.filter((e) => e.oneway && e.to === n.id).length;
    const outR = ramps.filter((e) => e.oneway && e.from === n.id).length;
    const role = inR && !outR ? '合流' : outR && !inR ? '分流' : '分流・合流';
    return `<h3>${esc(n.name || `ランプの${role}部`)}</h3><dl>
      <dt>接続</dt><dd>${roads.length}方向（${esc(kinds)}）</dd>
      <dt>ランプの交通量</dt><dd>${cars(n.rampLoad || 0)}/日（容量 ${cars(n.capacity || 0)}）</dd>
      <dt>混雑率</dt><dd class="${cong >= 90 ? 'minus' : ''}">${cong}%</dd>
      ${d.main != null ? `<dt>本線の遅れ</dt><dd>${d.main.toFixed(2)}分/台</dd>` : ''}
      <dt>ランプの${role}</dt><dd class="${d.side >= 1 ? 'minus' : ''}">${d.side.toFixed(1)}分/台</dd></dl>
      <p class="muted small">ランプを本線の途中につなぐと分流・合流部になります。${cong >= 90 ? '<span class="minus">合流が混んでいます。ランプを2車線にするか、別の位置にもランプを設けて分散させましょう。</span>' : '合流する交通が多いと、織り込みで本線も遅れます。'}</p>${backBtn}`;
  }
  if (t !== 'intersection' && t !== 'jct') {
    return `<h3>${esc(n.name || '道路の接続点')}</h3><p class="muted small">道路の折れ点・端点です（3方向以上の道路が集まると交差点・JCTになります）。</p>${backBtn}`;
  }
  const cur = formOf(g, n);
  const f = JUNCTION_FORMS[cur];
  // 実際に高架＋側道を組めるなら、記号だけの「片側高架」は出さない
  const ovOk = t === 'intersection' && planOverpass(g, null, { nodeId: n.id }).ok;
  const muni = resolveAdminAt(n.ll[0], n.ll[1])?.muni || '';
  const title = n.name || (t === 'jct' ? `${muni.replace(/(市|町|村|区)$/, '')}JCT` : f.name);
  const warn = cong >= 90
    ? `<p class="warn-box">${t === 'jct' ? 'JCTのランプが渋滞しています。タービン型やダイレクト型にすると乗り換え交通が速くなります。' : f.atGrade ? '交差点が渋滞しています。主道路だけ高架にする片側高架や、完全立体のクローバー型で信号待ちを減らせます。' : '平面部・ランプが渋滞しています。より上位の形式を検討しましょう。'}</p>`
    : '';
  return `<h3>${esc(title)}</h3><dl>
    <dt>種別</dt><dd>${t === 'jct' ? '高速・バイパスのJCT' : '一般道の交差点'}／${f.icon} ${f.name}</dd>
    <dt>接続</dt><dd>${roads.length}方向（${esc(kinds)}）</dd>
    <dt>通過交通量</dt><dd>${cars(n.ridership || 0)}/日</dd>
    <dt>${f.atGrade ? '交差点' : 'ランプ・平面部'}の交通量</dt><dd>${cars(n.rampLoad || 0)}/日（容量 ${cars(n.capacity || 0)}）</dd>
    <dt>混雑率</dt><dd class="${cong >= 90 ? 'minus' : ''}">${cong}%</dd>
    ${delayRows(g, n)}
    ${n.upkeep ? `<dt>年間維持費</dt><dd>${formatYen(n.upkeep)}</dd>` : ''}</dl>
    ${t === 'intersection' ? renderOverpassBtn(g, n, formatYen) : ''}${renderJunctionForms(g, n, formatYen, ovOk ? ['flyover'] : [])}${renderJunctionOptions(g, n, formatYen)}${warn}
    ${t === 'jct' ? '<p class="muted small">高速・都市高速どうしを直接つなぐと自動でJCTになります。つながずに交差させ、道路ツールの「ランプ」で本線どうしを結べば、自分で設計したJCTを作れます。一般道とはIC（または一般道へ降りるランプ）で乗り降りできます。</p>' : ''}${backBtn}`;
}

// 区間の縦断図（標高・最急勾配・橋梁/トンネル）
const profCache = new Map();
function renderEdgeProfile(e) {
  const key = `${e.id}:${e.kind}:${e.grade}:${e.path.length}:${e.lengthKm}`;
  let prof = profCache.get(key);
  if (!prof) {
    prof = analyzeProfile(e.path, { kind: e.kind, grade: e.grade });
    if (prof.known) { if (profCache.size > 200) profCache.clear(); profCache.set(key, prof); }
  }
  if (!prof.known) return '';
  const st = [];
  if (prof.grade === 'surface') {
    if (prof.bridgeKm >= 0.05) st.push(`橋梁 ${prof.bridgeKm.toFixed(1)}km`);
    if (prof.tunnelKm >= 0.05) st.push(`トンネル ${prof.tunnelKm.toFixed(1)}km`);
  }
  return `<div class="edge-prof"><div class="lp-head"><b>📐 縦断図</b><small>標高 ${Math.round(prof.minElev)}〜${Math.round(prof.maxElev)}m・最急 <span class="${prof.overLimit ? 'minus' : ''}">${Math.round(prof.maxGroundPermil)}‰</span>${st.length ? `・${st.join('・')}` : ''}</small></div>${profileSVG(prof, { width: 216, height: 46 })}</div>`;
}

// 駅の拡張（ホーム増設）
function renderStationLevels(n, formatYen) {
  if (n.kind !== 'station' && n.kind !== 'shinkansen_station') return '';
  const def = INFRA_NODES[n.kind];
  const cur = STATION_LEVELS.find((s) => s.level === (n.level || 1)) || STATION_LEVELS[0];
  const btns = STATION_LEVELS.map((s) => {
    const on = s.level === cur.level;
    const cost = Math.max(0, Math.round(def.cost * (s.costMult - cur.costMult)));
    const sub = on ? '現在' : (s.level > cur.level ? formatYen(cost) : '縮小');
    return `<button type="button" class="st-lv${on ? ' on' : ''}" data-station-level="${s.level}" data-node-id="${esc(n.id)}"${on ? ' disabled' : ''}><b>${s.name}</b><small>容量${(def.capacity * s.level / 10000).toFixed(0)}万/日・折返${TURNBACK_TPH[s.level]}本/時${s.level >= 2 ? '・待避可' : ''}・${sub}</small></button>`;
  }).join('');
  return `<div class="st-levels"><div class="upgrade-title"><span>🏗️ 駅の拡張（ホーム増設）</span></div>${btns}${n.turnCap ? `<p class="muted small">終点として折り返す列車：<b class="${(n.turnTph || 0) > n.turnCap ? 'bad' : ''}">${Math.round(n.turnTph || 0)}</b> / ${n.turnCap} 本/時</p>` : ''}<p class="muted small">2 面 4 線以上は待避線があり、速い列車が遅い列車を追い越せます。駅が混むと周辺の混雑・満足度が悪化し、乗客も鉄道を避けます。</p></div>`;
}

// 車両基地（駅に併設）：容量・割り当てられた系統・回送距離
function renderDepot(game, n, formatYen) {
  if (n.kind !== 'station') return '';
  const lv = n.depot || 0;
  const lines = game.world.transit?.all() || [];
  if (!lv) {
    const far = lines.filter((l) => l.valid && !l.depotId && l.mode !== 'bus' && l.mode !== 'ferry' && l.route.nodeIds.includes(n.id));
    const L1 = DEPOT_LEVELS[1];
    return `<div class="depot-box"><div class="upgrade-title"><span>🚉 車両基地</span></div>
      <button type="button" class="mini-btn" data-depot-level="1" data-node-id="${esc(n.id)}">${L1.name}を併設（${L1.cars}両・${formatYen(L1.cost)}）</button>
      <p class="muted small">列車の留置・検査をする車両基地です。基地から遠い系統は毎日の出庫・入庫に回送費がかかります（基地がない系統は ${NO_DEPOT_KM}km 先の委託先まで回送）。${far.length ? `<br>この駅を通る ${far.map((l) => esc(l.name)).join('・')} は今、近くに基地がありません。` : ''}</p></div>`;
  }
  const L = DEPOT_LEVELS[lv];
  const used = n.depotUsed || 0;
  const assigned = lines.filter((l) => l.depotId === n.id);
  const next = DEPOT_LEVELS[lv + 1];
  return `<div class="depot-box"><div class="upgrade-title"><span>🚉 ${L.name}</span></div>
    <p class="small">留置 <b class="${used > L.cars * 0.95 ? 'bad' : ''}">${used}</b> / ${L.cars} 両・維持費 ${formatYen(L.upkeep)}/年</p>
    ${assigned.length ? `<ul class="psg-list">${assigned.map((l) => `<li><span><span class="line-swatch" style="background:${l.color}"></span>${esc(l.name)}<small class="muted">（${l.fleet?.cars || 0}両・回送 ${l.deadheadKm.toFixed(1)}km）</small></span></li>`).join('')}</ul>` : '<p class="muted small">割り当てられた系統はまだありません（基地から線路でつながる系統の終点に近い順に割り当てます）。</p>'}
    <span class="psg-btns">${next ? `<button type="button" class="mini-btn" data-depot-level="${lv + 1}" data-node-id="${esc(n.id)}">${next.name}に拡張（${next.cars}両・${formatYen(next.cost)}）</button>` : ''}<button type="button" class="mini-btn" data-depot-level="${lv - 1}" data-node-id="${esc(n.id)}">${lv > 1 ? '縮小' : '廃止'}</button></span></div>`;
}

// 施設のモジュール拡張（駅ビル・バスターミナル・第2滑走路・病棟など）
function renderModules(host, obj, formatYen) {
  const ids = modulesFor(obj.kind);
  if (!ids.length) return '';
  const rows = ids.map((id) => {
    const m = MODULES[id];
    const on = hasModule(obj, id);
    return `<li><span>${m.icon} <b>${esc(m.name)}</b><small class="muted"> ${esc(m.desc)}（維持費 ${formatYen(m.upkeep)}/年）</small></span>
      <button type="button" class="mini-btn${on ? '' : ' on'}" data-module="${id}" data-module-host="${host}" data-module-id="${esc(obj.id)}" data-module-on="${on ? 0 : 1}">${on ? '撤去' : `増設 ${formatYen(m.cost)}`}</button></li>`;
  }).join('');
  return `<div class="depot-box"><div class="upgrade-title"><span>🏗️ 施設の拡張</span></div><ul class="psg-list module-list">${rows}</ul></div>`;
}

// 産業チェーン（D3）：農林水産のセルは原料の産出、工業のセルは加工能力と稼働率
function renderChainRows(game, cell) {
  const ch = game.world.industryChain;
  if (!ch) return '';
  if (cell.chainItem && cell.chainT > 0) {
    const it = RAW_ITEMS[cell.chainItem];
    const g = GOODS[it.goes];
    return `<dt>産出</dt><dd>${it.icon} ${it.name} ${cell.chainT.toFixed(1)}t/日</dd>
      <dt>└ ${getRegion(game.regionId).inside}で加工</dt><dd class="${ch.procShare[it.id] < 0.5 ? 'minus' : ''}">${pct(ch.procShare[it.id])}（${g.icon} ${g.name}へ）</dd>`;
  }
  const pc = cellProcCapacity(cell);
  if (pc && pc.food + pc.wood > 0) {
    return `<dt>加工能力</dt><dd>${GOODS.food.icon} ${pc.food.toFixed(1)} ・ ${GOODS.wood.icon} ${pc.wood.toFixed(1)} t/日</dd>
      <dt>└ 工場の稼働率</dt><dd class="${ch.utilAll < 0.5 ? 'minus' : ''}">${GOODS.food.icon} ${pct(ch.util.food)} ・ ${GOODS.wood.icon} ${pct(ch.util.wood)}</dd>`;
  }
  return '';
}

// 鉄道の分岐点の平面交差と立体交差化（D2）
// 国内航空路線（D10）
function renderAirRoutes(game, n, formatYen, formatPeople) {
  if (n.kind !== 'airport') return '';
  const id = esc(n.id);
  const est = n.airEstimate || [];
  const estRows = est.slice(0, 6).map((c) => `<li><span>${esc(c.name)}</span><small>${c.km.toLocaleString()}km</small><b>${formatPeople(c.demand)}/日</b></li>`).join('');
  if (!Array.isArray(n.airRoutes)) {
    return `<div class="depot-box air-box"><div class="upgrade-title"><span>✈️ 国内航空路線</span><small class="muted">自動</small></div>
      <p class="muted small">勢力圏の航空需要 <b>${formatPeople(n.airPotential || 0)}/日</b> をすべて乗降客として数えています（便数・運賃は自動）。行き先別の推計：</p>
      ${estRows ? `<ul class="psg-list air-est">${estRows}</ul>` : '<p class="muted small">近すぎる行き先しかなく、まだ需要がありません。</p>'}
      <button type="button" class="mini-btn" data-air-start="1" data-node-id="${id}">路線と便数・運賃を自分で決める</button>
      <p class="muted small">路線を設定すると、設定した路線の乗客だけが利用者になり、運賃収入と運航費が収支に入ります。</p></div>`;
  }
  const stats = new Map((n.airRouteStats || []).map((r) => [r.to, r]));
  const rows = n.airRoutes.map((r) => {
    const st = stats.get(r.to) || {};
    const to = esc(r.to);
    const lf = Math.round((st.lf || 0) * 100);
    const full = st.demand > st.seats;
    return `<li class="air-route">
      <div class="air-route-h"><b>${esc(st.name || r.to)}</b><small class="muted">${(st.km || 0).toLocaleString()}km</small>
        <button type="button" class="mini-btn" data-air-del="${to}" data-node-id="${id}" title="路線を廃止">✕</button></div>
      <div class="air-route-ctl">
        <span>往復 <button type="button" class="mini-btn" data-air-fl="-1" data-to="${to}" data-node-id="${id}">−</button><b>${r.flights}</b>便/日<button type="button" class="mini-btn" data-air-fl="1" data-to="${to}" data-node-id="${id}">＋</button></span>
        <label>運賃 <input type="number" step="500" min="1000" max="200000" value="${r.fare}" data-air-fare="${to}" data-node-id="${id}">円</label>
        <small class="muted">基準 ${formatYen(st.refFare || refFare(st.km || 800))}</small>
      </div>
      <div class="small">乗客 <b>${formatPeople(st.pax || 0)}</b>/日（需要 ${formatPeople(st.demand || 0)}）・搭乗率 <b class="${full ? 'neg' : lf < 50 ? 'neg' : ''}">${lf}%</b>${full ? '（満席：便を増やす・運賃を上げる余地）' : ''}・
        収支 <b class="${(st.profit || 0) < 0 ? 'neg' : 'plus'}">${formatYen(st.profit || 0)}/年</b>${st.dup ? '<br><span class="muted">相手の空港側でも同じ路線を設定しているため、相手側で数えています。</span>' : ''}</div>
    </li>`;
  }).join('');
  const used = new Set(n.airRoutes.map((r) => r.to));
  const opts = est.filter((c) => !used.has(c.to)).map((c) => `<option value="${esc(c.to)}">${esc(c.name)}（${c.km.toLocaleString()}km・需要 ${formatPeople(c.demand)}/日）</option>`).join('');
  const tot = (n.airRouteStats || []).reduce((a, r) => ({ pax: a.pax + (r.pax || 0), profit: a.profit + (r.profit || 0) }), { pax: 0, profit: 0 });
  return `<div class="depot-box air-box"><div class="upgrade-title"><span>✈️ 国内航空路線</span><small class="muted">${n.airRoutes.length}路線</small></div>
    <p class="small">勢力圏の航空需要 ${formatPeople(n.airPotential || 0)}/日 のうち、路線の乗客 <b>${formatPeople(tot.pax)}/日</b>・路線収支 <b class="${tot.profit < 0 ? 'neg' : 'plus'}">${formatYen(tot.profit)}/年</b></p>
    <ul class="psg-list air-routes">${rows || '<li class="muted small">路線がありません（運休中）。</li>'}</ul>
    ${opts ? `<div class="air-add"><select data-air-add-sel="${id}">${opts}</select><button type="button" class="mini-btn" data-air-add="1" data-node-id="${id}">路線を開設</button></div>` : ''}
    <button type="button" class="mini-btn" data-air-auto="1" data-node-id="${id}">自動に戻す</button>
    <p class="muted small">需要は行き先の大きさと距離（近いほど鉄道・車に負ける）で分かれます。運賃を基準より下げると需要が増え、便数が多いほど便利になります。1便 ${SEATS_PER_FLIGHT}席・往復便数の上限 ${MAX_FLIGHTS}便。</p></div>`;
}

function renderFlyover(game, n, formatYen) {
  if (n.mode !== 'rail') return '';
  const g = game.world.graph;
  if (g.edgesOf(n.id).filter((e) => e.mode === 'rail').length < 3) return '';
  const names = (n.junctionLines || []).map((id) => game.world.transit?.get(id)).filter(Boolean);
  const sw = names.map((l) => `<span class="line-swatch" style="background:${l.color}"></span>${esc(l.name)}`).join('・');
  if (n.flyover) {
    return `<div class="depot-box"><div class="upgrade-title"><span>🌉 立体交差（フライオーバー）</span></div>
      <p class="muted small">分岐していく列車が対向の線路を立体で越えるため、支障なく運転できます。維持費 ${formatYen(FLYOVER_UPKEEP)}/年</p>
      <span class="psg-btns"><button type="button" class="mini-btn" data-flyover="0" data-node-id="${esc(n.id)}">平面交差に戻す</button></span></div>`;
  }
  if (n.gradeSeparated) {
    return `<div class="depot-box"><div class="upgrade-title"><span>🌉 分岐の交差</span></div><p class="muted small">分かれる線路の高さ（層）が違うため、立体交差になっています。支障はありません。</p></div>`;
  }
  const over = n.junctionTph > n.junctionCap;
  const state = n.flatJunction
    ? `<p class="small">支障する系統 ${sw}<br>合計 <b class="${over ? 'neg' : ''}">${n.junctionTph}本/時</b>（上限 ${n.junctionCap}本/時）・1列車の待ち <b class="${n.junctionDelayMin >= 1 ? 'neg' : ''}">${n.junctionDelayMin}分</b></p>`
    : '<p class="muted small">いまは分かれていく系統どうしの支障はありません。</p>';
  return `<div class="depot-box"><div class="upgrade-title"><span>🔀 平面分岐</span></div>${state}
    <button type="button" class="mini-btn" data-flyover="1" data-node-id="${esc(n.id)}">立体交差化（${formatYen(FLYOVER_COST)}）</button>
    <p class="muted small">平面の分岐では、分かれていく列車が対向の線路を横切る間、他の列車が止められます。本数が多いと待ちが増え、上限を超えた分は運転できません。支線を高架・地下（別の層）で敷いても立体交差になります。</p></div>`;
}

// 貨物ホーム（貨物系統のコンテナ積み降ろし）
function renderFreightYard(game, n, formatYen) {
  if (n.kind !== 'station') return '';
  if (!n.freightYard) {
    return `<div class="depot-box"><div class="upgrade-title"><span>🚛 貨物ホーム</span></div>
      <button type="button" class="mini-btn" data-freight-yard="1" data-node-id="${esc(n.id)}">貨物ホームを併設（${formatYen(FREIGHT_YARD_COST)}）</button>
      <p class="muted small">コンテナを積み降ろす貨物駅の設備です。貨物ホームのある駅どうしを貨物列車（系統の車種「コンテナ貨物列車」）で結ぶと、工業・農業から港・空港・物流拠点へのトラックの一部が鉄道に移り、道路の混雑が減ります。</p></div>`;
  }
  const lines = (game.world.transit?.all() || []).filter((l) => l.freightTerminals?.includes(n.id));
  return `<div class="depot-box"><div class="upgrade-title"><span>🚛 貨物ホーム</span></div>
    ${lines.length ? `<ul class="psg-list">${lines.map((l) => `<li><span><span class="line-swatch" style="background:${l.color}"></span>${esc(l.name)}<small class="muted">（${Math.round(l.freightVolDay || 0).toLocaleString()} / ${(l.freightCapDay || 0).toLocaleString()} 台/日）</small></span></li>`).join('')}</ul>` : '<p class="muted small">ここに止まる貨物系統はまだありません。系統ツールで車種「コンテナ貨物列車」の系統を作り、この駅に停めてください。</p>'}
    <p class="muted small">維持費 ${formatYen(FREIGHT_YARD_UPKEEP)}/年</p>
    <span class="psg-btns"><button type="button" class="mini-btn" data-freight-yard="0" data-node-id="${esc(n.id)}">撤去</button></span></div>`;
}

// 乗換連絡通路（地下通路・ペデストリアンデッキ）
function renderPassages(g, n, formatYen) {
  if (!passageEndpointOk(n)) return '';
  const mine = (g.passages || []).filter((p) => p.a === n.id || p.b === n.id);
  const cands = passageCandidates(g, n.id).slice(0, 5);
  if (!mine.length && !cands.length) return '';
  const rows = mine.map((p) => {
    const o = g.getNode(p.a === n.id ? p.b : p.a);
    if (!o) return '';
    const len = passageLengthKm(n, o);
    const k = PASSAGE_KINDS[p.kind];
    return `<li><span>${k.icon} ${esc(o.name || o.id)}<small class="muted">（${k.name}・${Math.round(len * 1000)}m・乗換 ${passageTimeMin(p.kind, len).toFixed(1)}分／徒歩 ${walkTransferMin(n, o).toFixed(0)}分）</small></span><button type="button" class="mini-btn" data-passage-remove="${esc(p.id)}" title="撤去">撤去</button></li>`;
  }).join('');
  const cr = cands.map((c) => `<li><span>${esc(c.name)}<small class="muted">（${Math.round(c.lenKm * 1000)}m・いまは徒歩 ${c.walkMin.toFixed(0)}分）</small></span><span class="psg-btns">${c.options.map((o) => `<button type="button" class="mini-btn" data-passage-build="${o.kind}" data-node-id="${esc(n.id)}" data-to="${esc(c.id)}" title="${PASSAGE_KINDS[o.kind].name}：乗換 ${o.timeMin.toFixed(1)}分">${PASSAGE_KINDS[o.kind].icon} ${o.timeMin.toFixed(1)}分・${formatYen(o.cost)}</button>`).join('')}</span></li>`).join('');
  return `<div class="passages"><div class="upgrade-title"><span>🚶 乗換連絡通路</span></div>${rows ? `<ul class="psg-list">${rows}</ul>` : ''}${cr ? `<p class="muted small">近くの駅・空港・港と通路で結ぶと、乗換時間が短くなります（🚇 地下通路は動く歩道つき、🌉 デッキは安価）。</p><ul class="psg-list">${cr}</ul>` : ''}</div>`;
}

const pct = (x) => `${Math.round((x || 0) * 100)}%`;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function trackLabel(mode, tracks) {
  if (mode === 'rail') {
    if (tracks === 1) return '単線';
    if (tracks === 2) return '複線';
    if (tracks === 4) return '複々線';
    return `${tracks}線`;
  }
  return `${tracks}車線`;
}

export function upgradeCandidateKinds(edge) {
  const def = INFRA_EDGES[edge.kind];
  if (!def) return [edge.kind];
  if (def.mode === 'road') {
    return ROAD_EDGE_KINDS.includes(edge.kind) ? ROAD_EDGE_KINDS : [edge.kind, ...ROAD_EDGE_KINDS];
  }
  const list = RAIL_EDGE_KINDS.filter((k) => INFRA_EDGES[k]?.railGroup === def.railGroup);
  return list.length ? list : [edge.kind];
}

export function readUpgradeFormSpec(box) {
  return {
    kind: box.querySelector('[data-up="kind"]')?.value,
    tracks: Number(box.querySelector('[data-up="tracks"]')?.value),
    maxSpeedKmh: Number(box.querySelector('[data-up="speed"]')?.value),
    grade: box.querySelector('[data-up="grade"]')?.value,
    level: Number(box.querySelector('[data-up="lvl"]')?.value) || null,
  };
}

export function syncUpgradeFormUI(box, game, formatYen, { kindChanged = false } = {}) {
  if (!box || !game) return;
  const g = game.world.graph;
  const edgeId = box.dataset.edgeId;
  const edge = g.getEdge(edgeId);
  if (!edge) return;

  const kindSel = box.querySelector('[data-up="kind"]');
  const trackSel = box.querySelector('[data-up="tracks"]');
  const speedSel = box.querySelector('[data-up="speed"]');
  const gradeSel = box.querySelector('[data-up="grade"]');
  const nextKind = kindSel?.value || edge.kind;
  const nextDef = INFRA_EDGES[nextKind] || INFRA_EDGES[edge.kind];

  if (kindChanged && trackSel && speedSel && gradeSel) {
    const tOpts = nextDef.trackOptions || [nextDef.defaultTracks];
    const sOpts = nextDef.speedOptions || [nextDef.maxSpeedKmh];
    const gOpts = nextDef.allowedGrades || INFRA_GRADE_KEYS;
    const defT = tOpts.includes(edge.tracks) ? edge.tracks : nextDef.defaultTracks;
    const defS = sOpts.includes(Math.round(edge.targetSpeedKmh || edge.designSpeedKmh))
      ? Math.round(edge.targetSpeedKmh || edge.designSpeedKmh)
      : nextDef.maxSpeedKmh;
    const defG = resolveEdgeGrade(nextDef, edge.grade);
    trackSel.innerHTML = tOpts.map((v) => `<option value="${v}"${v === defT ? ' selected' : ''}>${trackLabel(nextDef.mode, v)}</option>`).join('');
    speedSel.innerHTML = sOpts.map((v) => `<option value="${v}"${v === defS ? ' selected' : ''}>${v} km/h</option>`).join('');
    gradeSel.innerHTML = gOpts.map((v) => `<option value="${v}"${v === defG ? ' selected' : ''}>${INFRA_GRADES[v]?.name || v}</option>`).join('');
  }

  const spec = readUpgradeFormSpec(box);
  const oneEv = evaluateUpgradeCost(edge, spec);
  const chainIds = g.getConnectedChainEdges(edgeId);
  let chainCost = 0;
  let chainChanged = 0;
  for (const id of chainIds) {
    const ce = g.getEdge(id);
    if (!ce) continue;
    const cev = evaluateUpgradeCost(ce, spec);
    if (cev.changed) {
      chainChanged++;
      chainCost += cev.cost;
    }
  }

  const costEl = box.querySelector('[data-up-cost]');
  const btnOne = box.querySelector('[data-upgrade-one]');
  const btnChain = box.querySelector('[data-upgrade-chain]');
  if (costEl) {
    if (!oneEv.changed && chainChanged === 0) {
      costEl.innerHTML = '現在の仕様と同じです（変更すると改良費を表示）';
    } else {
      const cap = oneEv.newEv.capacity;
      const capStr = cap >= 10000 ? `${(cap / 10000).toFixed(1)}万/日` : `${cap.toLocaleString()}/日`;
      costEl.innerHTML = `改良後容量 <b>${capStr}</b>・この区間 <b>${formatYen(oneEv.cost)}</b>${chainIds.length > 1 ? `／連続${chainIds.length}区間 <b>${formatYen(chainCost)}</b>` : ''}`;
    }
  }
  if (btnOne) {
    btnOne.disabled = !oneEv.changed || oneEv.cost > game.money;
    btnOne.textContent = oneEv.changed ? `この区間を改良（${formatYen(oneEv.cost)}）` : 'この区間を改良';
  }
  if (btnChain) {
    btnChain.hidden = chainIds.length <= 1;
    btnChain.disabled = chainChanged === 0 || chainCost > game.money;
    btnChain.textContent = chainChanged > 0
      ? `連続区間まとめて改良（${chainChanged}区間・${formatYen(chainCost)}）`
      : `連続区間まとめて改良（${chainIds.length}区間）`;
  }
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

// 路線区間・単一区間の年間損益（運賃/通行料 − 運行費 − 維持費）
function renderEdgeFinance(e, line, formatYen) {
  if (!isRevenueEdgeKind(e.kind)) {
    return `<p class="muted small fin-note">一般道路は無料のため運賃収入はありません。沿線の発展による税収増で投資を回収します。</p>`;
  }
  const isRail = INFRA_EDGES[e.kind]?.mode === 'rail';
  const row = (label, v, cls = '') => `<dt>${label}</dt><dd class="${cls}">${formatYen(v)}</dd>`;
  const pl = (v) => (v >= 0 ? 'plus' : 'minus');
  return `<div class="fin-box">
    <div class="fin-title">${isRail ? '🚃 鉄道事業の収支（年額）' : '🛣️ 有料道路の収支（年額）'}</div>
    ${line && line.edgeIds.length > 1 ? `<div class="fin-line">${esc(line.name)}（${line.lengthKm.toFixed(1)}km・${line.edgeIds.length}区間）</div>` : ''}
    ${!line && isRail && e.serviceTph !== undefined && e.sectionProfit != null ? `<dl>
      ${row('運賃収入', e.revenue, 'plus')}
      ${row('駅業務費', -e.opCost)}
      ${row('列車運行費（按分）', -Math.round(e.trainCostAlloc || 0))}
      ${row('施設維持費', -(e.upkeep || 0))}
      ${row('区間損益', e.sectionProfit, pl(e.sectionProfit))}
    </dl>
    <p class="muted small">列車運行費は、この区間を走る系統の運行費を系統の長さに対する区間の長さで按分しています（地図の「収益」表示と同じ値）。</p>` : `<dl>
      ${row(isRail ? '運賃収入' : '通行料収入', line ? line.revenue : e.revenue, 'plus')}
      ${row('運行費', -(line ? line.opCost : e.opCost))}
      ${row('施設維持費', -(line ? line.upkeep : e.upkeep || 0))}
      ${row('営業損益', line ? line.profit : e.profit, pl(line ? line.profit : e.profit))}
    </dl>`}
    ${(line ? line.profit : (e.sectionProfit ?? e.profit)) < 0 ? `<p class="muted small">${isRail ? '利用者が少なく赤字です。沿線の住宅・オフィス開発や駅の追加で需要を育てましょう。' : '交通量が少なく赤字です。ICの追加や沿線の工業・物流開発で利用を増やしましょう。'}</p>` : ''}
  </div>`;
}

// 運行系統チップ（色・系統名・本数）
function lineChips(game, ids) {
  const t = game.world.transit;
  if (!t || !ids?.length) return '';
  return ids.map((id) => t.get(id)).filter(Boolean)
    .map((l) => `<span class="line-chip" style="background:${l.color}" data-edit-line="${esc(l.id)}" title="クリックで系統を編集">${esc(l.name)} ${tphLabel(l)}</span>`).join('');
}

function serviceRows(game, obj, isEdge, formatPeople) {
  if (obj.serviceTph === undefined) return { rows: '', warn: '' };
  if (!(obj.serviceTph > 0)) {
    return {
      rows: `<dt>運行系統</dt><dd class="minus">なし</dd>`,
      warn: `<p class="warn-box">${isEdge ? 'この区間' : 'この駅'}を走る運行系統がないため、列車が来ません。下部ドックの「🚃 系統（8）」で駅を順にクリックして系統を作りましょう。</p>`,
    };
  }
  const maxTph = isEdge ? (obj.maxTph || maxTphForTracks(obj.tracks || 2)) : 0;
  const singleNote = isEdge && (obj.tracks || 2) <= 1 && obj.passMin > 0 ? `<dt>行き違い</dt><dd>駅間 ${obj.passMin.toFixed(1)}分の単線 → 最大 ${maxTph}本/時</dd>` : '';
  return {
    rows: `<dt>運行系統</dt><dd>${lineChips(game, obj.lineIds)}</dd>
      <dt>運転本数</dt><dd class="${isEdge && (obj.peakTph ?? obj.serviceTph) > maxTph ? 'minus' : ''}">${isEdge ? `ラッシュ時 ${obj.peakTph ?? obj.serviceTph} 本/時（線路容量 ${maxTph}本/時）・終日実効 ${Math.round(obj.serviceTph * 10) / 10}本/時` : `実効 ${Math.round(obj.serviceTph * 10) / 10} 本/時・平均待ち ${(30 / obj.serviceTph).toFixed(1)}分`}</dd>
      ${singleNote}
      ${isEdge ? `<dt>列車輸送力</dt><dd>${formatPeople(obj.effCapacity || obj.serviceCapacity || 0)}/日</dd>` : ''}`,
    warn: isEdge && (obj.peakTph ?? obj.serviceTph) > maxTph ? `<p class="warn-box">線路容量を超える過密ダイヤです。${(obj.tracks || 2) <= 1 ? '単線は駅でしか行き違いできません。途中に駅（交換設備）を置くか、複線化してください。' : '複線化・複々線化するか、本数を減らしてください。'}</p>`
      : isEdge && (obj.congestion || 0) > 1.1 ? '<p class="warn-box">列車が満員です。系統の本数を増やすと輸送力が上がります。</p>' : '',
  };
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
    const crossingTotal = g.getCrossings ? g.getCrossings().length : 0;
    const { municipalities } = aggregateAdminStats(mesh, g, game.world.originMode, game.world.districts);
    const topMunis = municipalities.slice(0, 6);
    const customCities = municipalities.filter((m) => m.isCustom);
    el.innerHTML = `<h3>${esc(region.name)}</h3><dl>
      <dt>夜間 / 昼間人口</dt><dd>${formatPeople(s.pop)} / ${formatPeople(s.dayPop)}</dd>
      <dt>総従業者</dt><dd>${formatPeople(s.jobs)}</dd>
      <dt>地域GDP</dt><dd>${formatYen(s.gdp || 0)}</dd>
      <dt>道路骨格</dt><dd>${roadKm.toFixed(1)} km</dd>
      <dt>鉄道骨格</dt><dd>${railKm.toFixed(1)} km</dd>
      ${crossingTotal > 0 ? `<dt>踏切</dt><dd>${crossingTotal} 箇所</dd>` : ''}
      <dt>用途地域</dt><dd>${mesh.size.toLocaleString()} セル</dd>
      <dt>特別建物</dt><dd>${bCount.toLocaleString()} 棟</dd>
      </dl>
      ${customCities.length ? `<div class="city-list-head"><p class="muted small">設定した市域（クリックで市勢要覧・全国順位）</p><button type="button" class="mini-btn" data-new-city="1">＋新市</button></div>
      <ol class="rank">${customCities.map((m) => {
        const popRank = municipalities.findIndex((x) => x.key === m.key) + 1;
        return `<li data-open-city="${esc(m.key)}" data-muni-lon="${m.centerLL[0]}" data-muni-lat="${m.centerLL[1]}">
          <span><i class="city-dot" style="background:${esc(m.color)}"></i>${esc(m.name)} <small class="muted">全国${popRank}位</small></span>
          <b>${formatPeople(m.pop)}</b>
        </li>`;
      }).join('')}</ol>` : `<div class="city-cta-row"><button type="button" class="ghost" data-new-city="1" title="市域を塗って新しい市をつくり、全国順位や詳細データを確認できます">🏛️ 新しい市（市域）をつくる</button></div>`}
      <p class="muted small" style="margin:10px 0 4px">広域拠点（港湾・空港）</p>
      <ol class="rank">${hubs.map((h) => `<li data-node="${esc(h.id)}"><span>${esc(h.name)}</span><b>${formatPeople(h.ridership || 0)}/日</b></li>`).join('')}</ol>
      ${topMunis.length ? `<p class="muted small" style="margin:10px 0 4px">発展中の市区町村（クリックで市勢要覧）</p>
      <ol class="rank">${topMunis.map((m) => `<li data-open-city="${esc(m.key)}" data-muni-lon="${m.centerLL[0]}" data-muni-lat="${m.centerLL[1]}"><span>${m.isCustom ? `<i class="city-dot" style="background:${esc(m.color)}"></i>` : ''}${esc(m.name)}${m.railStars ? ` <small class="stars" title="鉄道分担率 ${(m.railShare * 100).toFixed(1)}%">${'★'.repeat(m.railStars)}<s>${'★'.repeat(5 - m.railStars)}</s></small>` : ''}</span><b>${formatPeople(m.pop)}</b></li>`).join('')}</ol>` : ''}
      <p class="muted small">日本式用途地域を指定し、幹線・鉄道・特別建物（公園・大学・ドーム・タワー等）で国土を発展させます。</p>`;
    return;
  }

  const backBtn = `<button class="ghost" data-back="1">← ${esc(region.name)}全体へ戻る</button>`;

  if (selected.kind === 'city') {
    const prof = buildCityProfile(game, selected.key, { startYear: START_YEAR });
    if (!prof) { onClearSelection(); return; }
    el.innerHTML = renderCityProfileHTML(prof, { formatYen, formatPeople, backBtn });
    return;
  }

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
      <dt>道路接続</dt><dd class="${b.connected === false ? 'minus' : 'plus'}">${b.connected === false ? '⚠ 未接続（効果・雇用・来訪者 半減）' : `✓ ${esc(b.roadName || '道路')}に面しています`}</dd>
      <dt>影響半径</dt><dd>${def.radiusKm.toFixed(1)} km</dd>
      <dt>施設雇用</dt><dd>${formatPeople(jobs)}</dd>
      <dt>1日来訪者</dt><dd>${formatPeople(def.visitors)}/日</dd>
      <dt>年間維持費</dt><dd>${formatYen(def.upkeep)}</dd>
      ${def.service ? (() => {
        const st = SERVICE_TYPES[def.service.type];
        const load = b.svcLoad || 0;
        return `<dt>公共サービス</dt><dd>${st.icon} ${st.name}</dd>
          <dt>定員</dt><dd>${formatPeople(def.service.capacity * (b.connected === false ? 0.5 : 1))}</dd>
          <dt>到達圏</dt><dd>道路で ${def.service.reachMin} 分（渋滞で縮む）</dd>
          <dt>利用（圏内人口）</dt><dd class="${load > 1 ? 'minus' : ''}">${formatPeople(b.svcDemand || 0)}（負荷 ${Math.round(load * 100)}%）</dd>`;
      })() : ''}
      ${def.utility ? (() => {
        const ut = UTILITY_TYPES[def.utility.type];
        const u = game.world.utilities?.[def.utility.type];
        return `<dt>ライフライン</dt><dd>${ut.icon} ${ut.name}</dd>
          <dt>供給能力</dt><dd>${ut.fmt(def.utility.supply * (b.connected === false ? 0.5 : 1))}</dd>
          ${u ? `<dt>地域の需給</dt><dd class="${u.ratio < 0.999 ? 'minus' : ''}">需要 ${ut.fmt(u.demand)} ／ 供給 ${ut.fmt(u.supply)}</dd>` : ''}`;
      })() : ''}
      </dl>${def.service && (b.svcLoad || 0) > 1 ? `<p class="warn-box">定員を超えています（${Math.round(b.svcLoad * 100)}%）。圏内のカバー率が下がっているので、近くに同じ種類の施設を増やしましょう。</p>` : ''}<p class="muted small" style="margin:8px 0 4px"><b>周辺効果：</b>${bonusLines.join('・') || '—'}</p>${renderModules('building', b, formatYen)}
      ${b.connected === false ? '<p class="warn-box">この建物は道路に面していません。近くまで一般道を引くと接続され、効果が満額になります。</p>' : ''}<p class="muted small">${esc(def.desc)}</p>${backBtn}`;
    return;
  }

  if (selected.kind === 'node') {
    const n = g.getNode(selected.id);
    if (!n) { onClearSelection(); return; }
    if (n.kind === 'junction') {
      el.innerHTML = renderJunction(g, n, formatYen, formatPeople, backBtn);
      return;
    }
    const def = INFRA_NODES[n.kind];
    const admin = resolveAdminAt(n.ll[0], n.ll[1]);
    const deg = g.degree(n.id);
    const transfers = g.getTransferLinks().filter((l) => l.from === n.id || l.to === n.id).length;
    const congPct = Math.round((n.congestion || 0) * 100);
    const svc = serviceRows(game, n, false, formatPeople);
    el.innerHTML = `${renderEditableHeader(n.name || def.name, 'node', n.id)}<dl>
      ${svc.rows}
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      <dt>種別</dt><dd>${n.fixed ? '初期ゲートウェイ' : esc(def.name)}${n.kind === 'ic' ? (isBuiltIC(g, n) ? '（ランプ式）' : `（${JUNCTION_FORMS[formOf(g, n)].name}）`) : ''}</dd>
      ${n.kind === 'airport' ? `<dt>航空旅客（乗降）</dt><dd>${formatPeople(n.ridership || 0)}/日（年 ${formatPeople((n.ridership || 0) * 365)}）</dd>${n.airFreight ? `<dt>航空貨物</dt><dd>${formatPeople(n.airFreight).replace(/人$/, 't')}/日相当</dd>` : ''}` : `<dt>1日利用・取扱量</dt><dd>${formatPeople(n.ridership || 0)}/日${n.kind === 'ic' && n.rampLoad > (n.ridership || 0) * 1.05 ? `（ランプ ${formatPeople(n.rampLoad).replace(/人$/, '台')}）` : ''}</dd>`}
      <dt>処理容量</dt><dd>${formatPeople(n.capacity)}/日</dd>
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>接続路線</dt><dd>${deg} 本（乗換 ${transfers}）</dd>
      <dt>年間維持費</dt><dd>${formatYen(n.upkeep)}</dd>
      ${n.revenue ? `<dt>施設使用料収入</dt><dd class="plus">${formatYen(n.revenue)}/年</dd>` : ''}
      ${n.kind === 'ic' ? delayRows(g, n) : ''}
      </dl>${n.kind === 'airport' ? `<div class="hub-rotate"><span class="muted small">滑走路の向き <b>${(n.angle || 0)}°</b></span>
        <button type="button" class="mini-btn" data-hub-rotate="-15" data-node-id="${esc(n.id)}" title="15°時計回り">⟳ 15°</button>
        <button type="button" class="mini-btn" data-hub-rotate="-5" data-node-id="${esc(n.id)}">⟳ 5°</button>
        <button type="button" class="mini-btn" data-hub-rotate="5" data-node-id="${esc(n.id)}">⟲ 5°</button>
        <button type="button" class="mini-btn" data-hub-rotate="15" data-node-id="${esc(n.id)}" title="15°反時計回り">⟲ 15°</button>
        <button type="button" class="mini-btn" data-hub-rotate="90" data-node-id="${esc(n.id)}" title="90°回転">↻ 90°</button></div>` : ''}${svc.warn}${renderStationODHTML(game, n, formatPeople)}${renderStationLevels(n, formatYen)}${renderDepot(game, n, formatYen)}${renderFreightYard(game, n, formatYen)}${renderFlyover(game, n, formatYen)}${renderAirRoutes(game, n, formatYen, formatPeople)}${renderModules('node', n, formatYen)}${renderPassages(g, n, formatYen)}${n.kind === 'ic' ? renderJunctionForms(g, n, formatYen) : ''}${n.kind === 'ic' ? `<p class="muted small">${g.edgesOf(n.id).some((e) => INFRA_EDGES[e.kind]?.directAccess) ? '一般道が直結しています。' : rampLinks(g).some((r) => r.from === n.id) ? '近くの一般道とランプで接続しています。' : '<span class="minus">一般道とつながっていません。</span>道路ツールで一般道をこのICまで引くと高速に乗り降りできます。'}</p>` : ''}${congPct >= 95 ? '<p class="warn-box">拠点の処理容量に近づいています。周辺にバイパス路線や別拠点を分散配置すると混雑が緩和します。</p>' : ''}${n.description ? `<p class="muted small">${esc(n.description)}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'edge') {
    const e = g.getEdge(selected.id);
    if (!e) { onClearSelection(); return; }
    const def = INFRA_EDGES[e.kind];
    const mid = e.path[Math.floor(e.path.length / 2)];
    const admin = mid ? resolveAdminAt(mid[0], mid[1]) : null;
    const congPct = Math.round((e.congestion || 0) * 100);
    const tLbl = trackLabel(e.mode, e.tracks);
    const curGradeKey = resolveEdgeGrade(def, e.grade);
    const gradeDef = INFRA_GRADES[curGradeKey] || INFRA_GRADES.surface;
    const targetSpd = Math.round(e.targetSpeedKmh || def.maxSpeedKmh);
    const actualSpd = Math.round(e.designSpeedKmh);
    const curveNote = targetSpd - actualSpd >= 4 ? ` <small class="minus">（カーブ減速 −${targetSpd - actualSpd}）</small>` : '';
    const tramDropPct = e.tramShared && e.baseCapacity > 0
      ? Math.max(1, Math.round((1 - e.capacity / e.baseCapacity) * 100))
      : 0;

    const kindOpts = upgradeCandidateKinds(e);
    const tOpts = def.trackOptions || [def.defaultTracks];
    const sOpts = def.speedOptions || [def.maxSpeedKmh];
    const gOpts = def.allowedGrades || INFRA_GRADE_KEYS;
    const chainIds = g.getConnectedChainEdges ? g.getConnectedChainEdges(e.id) : [e.id];

    const svcE = e.mode === 'rail' ? serviceRows(game, e, true, formatPeople) : { rows: '', warn: '' };
    el.innerHTML = `<h3>${esc(def.name)}（${tLbl}・${gradeDef.name}）</h3><dl>
      ${svcE.rows}
      ${admin ? `<dt>通過エリア</dt><dd>${esc(admin.pref)} ${esc(admin.muni)}</dd>` : ''}
      <dt>構造</dt><dd>${e.lvl ? esc(levelLabel(e.lvl)) : esc(gradeDef.name)}</dd>
      ${e.mode === 'road' ? `<dt>通行</dt><dd>${e.oneway ? '➡️ 一方通行' : '↔️ 双方向'}</dd>` : ''}
      <dt>区間延長</dt><dd>${e.lengthKm.toFixed(2)} km</dd>
      <dt>設定最高速度</dt><dd>${targetSpd} km/h</dd>
      <dt>実効設計速度</dt><dd>${actualSpd} km/h${curveNote}</dd>
      <dt>実効所要時間</dt><dd>${(e.effectiveTimeMin || e.freeFlowTimeMin).toFixed(1)} 分</dd>
      ${e.mode === 'rail' && (e.crowdMult || 1) > 1.005 ? `<dt>混雑による体感</dt><dd class="minus">所要時間 +${Math.round(((e.crowdMult || 1) - 1) * 100)}%<small>（乗車率 ${congPct}%・並行路線や別の経路へ乗客が逃げます）</small></dd>` : ''}
      <dt>旅客断面交通量</dt><dd>${formatPeople(e.flowPassenger || 0)}/日</dd>
      <dt>貨物断面交通量</dt><dd>${formatPeople(e.flowFreight || 0)}/日</dd>
      <dt>輸送容量</dt><dd>${formatPeople(e.capacity)}/日</dd>
      ${e.crossingCount > 0 ? `<dt>踏切</dt><dd class="minus">${e.crossingCount} 箇所（高架/地下化で解消可）</dd>` : ''}
      ${e.tramShared ? `<dt>併用軌道</dt><dd class="minus">路面電車並走（車容量 −${tramDropPct}%）</dd>` : ''}
      <dt>混雑率</dt><dd class="${congPct >= 90 ? 'minus' : ''}">${congPct}%</dd>
      <dt>年間維持費</dt><dd>${formatYen(e.upkeep)}</dd>
      </dl>${svcE.warn}
      ${renderEdgeFinance(e, findLineOfEdge(game.lines, e.id), formatYen)}
      ${renderEdgeProfile(e)}
      ${e.mode === 'road' ? renderOneway(g, e) : ''}
      ${e.mode === 'road' ? renderRoadExtras(e, formatYen) : ''}
      <div class="upgrade-box" data-edge-id="${esc(e.id)}">
        <div class="upgrade-title"><span>🔧 路線のアップグレード・構造改良</span></div>
        <div class="upgrade-grid">
          <label>種別</label>
          <select data-up="kind">${kindOpts.map((k) => `<option value="${k}"${k === e.kind ? ' selected' : ''}>${esc(INFRA_EDGES[k].name)}</option>`).join('')}</select>
          <label>${e.mode === 'rail' ? '線数' : '車線数'}</label>
          <select data-up="tracks">${tOpts.map((v) => `<option value="${v}"${v === e.tracks ? ' selected' : ''}>${trackLabel(e.mode, v)}</option>`).join('')}</select>
          <label>最高速度</label>
          <select data-up="speed">${sOpts.map((v) => `<option value="${v}"${v === targetSpd ? ' selected' : ''}>${v} km/h</option>`).join('')}</select>
          <label>構造</label>
          <select data-up="grade">${gOpts.map((v) => `<option value="${v}"${v === curGradeKey ? ' selected' : ''}>${esc(INFRA_GRADES[v]?.name || v)}</option>`).join('')}</select>
          <label>層</label>
          <select data-up="lvl" title="高架・地下の段数（地上では無効）">${[1, 2, 3].map((v) => `<option value="${v}"${v === Math.max(1, Math.abs(e.lvl || 0)) ? ' selected' : ''}>${v}層</option>`).join('')}</select>
        </div>
        <div class="upgrade-cost" data-up-cost>現在の仕様と同じです（変更すると改良費を表示）</div>
        <div class="upgrade-actions">
          <button type="button" class="upgrade-btn" data-upgrade-one="1" disabled>この区間を改良</button>
          <button type="button" class="upgrade-btn secondary" data-upgrade-chain="1"${chainIds.length <= 1 ? ' hidden' : ''} disabled>連続区間まとめて改良（${chainIds.length}区間）</button>
        </div>
      </div>
      ${congPct >= 90 ? '<p class="warn-box">混雑により所要時間が増大しています。上の改良パネルから車線・線数の増設や高規格化が行えます。</p>' : ''}${backBtn}`;
    syncUpgradeFormUI(el.querySelector('.upgrade-box'), game, formatYen);
    return;
  }

  if (selected.kind === 'cell') {
    const cell = mesh.get(selected.gx, selected.gy);
    if (!cell) { onClearSelection(); return; }
    const zDef = cell.zone ? MESH_ZONES[cell.zone] : null;
    const admin = resolveAdminAt(cell.ll[0], cell.ll[1]);
    const t = cell.terrain;
    const dist = game.world.districts?.at(selected.gx, selected.gy) || null;
    const cityKey = dist ? `D:${dist.id}` : `${admin.pref}:${admin.muni}`;
    const cityName = dist ? dist.name : admin.muni;
    const dayRatio = cell.pop > 10 ? (cell.dayPop / cell.pop).toFixed(2) : (cell.dayPop > 10 ? '都心型' : '—');
    el.innerHTML = `<button type="button" class="city-jump-banner" data-open-city="${esc(cityKey)}">
        <span>${dist ? `<i class="city-dot" style="background:${esc(dist.color)}"></i>` : '🏛️ '}<b>${esc(cityName)}</b></span>
        <small>市勢要覧・全国順位 →</small>
      </button>
      <h3>${zDef ? esc(zDef.name) : '未指定セル'}</h3><dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      ${dist ? `<dt>市域・地区</dt><dd><span style="color:${esc(dist.color)}">■</span> ${esc(dist.name)}${districtPolicyText(dist.policy)}</dd>` : ''}
      ${zDef ? `<dt>容積率 / 高さ上限</dt><dd>${zDef.far}% / ${zDef.maxHeightM}m</dd>` : ''}
      <dt>開発度</dt><dd>${pct(cell.dev)}</dd>
      ${zDef && cell.zone !== 'A' && cell.dev > 0.04 ? (() => {
        const st = BUILDING_STATUS[cell.bst || 0];
        const tl = targetLevel(cell);
        const lvTxt = `Lv${cell.blv || 1}${tl > (cell.blv || 1) && !(cell.bst >= 2) ? `（Lv${tl} へ成長中）` : ''}`;
        return `<dt>建物レベル</dt><dd>${'★'.repeat(cell.blv || 1)}${'☆'.repeat(5 - (cell.blv || 1))} ${lvTxt}</dd>
          ${cell.bst ? `<dt>状態</dt><dd class="minus">${st.icon} ${st.name}（${cell.distressCause === 'svc' ? '公共サービス不足' : '税率が高すぎる'}）</dd>` : ''}`;
      })() : ''}
      <dt>地価</dt><dd>${cell.landValue ? `${Math.round(cell.landValue / 10000).toLocaleString()}万円/m²` : '—'}</dd>
      <dt>夜間 / 昼間人口</dt><dd>${formatPeople(cell.pop)} / ${formatPeople(cell.dayPop)}</dd>
      <dt>昼夜間人口比</dt><dd>${dayRatio}</dd>
      ${cell.parkRatio > 0 ? `<dt>駐車場</dt><dd class="${cell.parkRatio > 1 ? 'minus' : ''}">${cell.parkRatio > 1 ? `不足（来訪車が容量の ${cell.parkRatio.toFixed(1)} 倍）` : `余裕あり（使用 ${Math.round(cell.parkRatio * 100)}%）`}</dd>` : ''}
      <dt>従業者</dt><dd>${formatPeople(totalJobs(cell))}</dd>
      ${renderChainRows(game, cell)}
      ${cell.pop > 0 && cell.ageMix ? `<dt>年齢構成</dt><dd>子 ${pct(cell.ageMix.child)} ・ 働 ${pct(cell.ageMix.working)} ・ <span class="${cell.ageMix.elderly >= 0.3 ? 'minus' : ''}">高 ${pct(cell.ageMix.elderly)}</span></dd>
      <dt>└ 大卒率・居住年数</dt><dd>${pct(cell.college)} ・ ${(cell.resAge || 0).toFixed(1)}年</dd>` : ''}
      <dt>地域GDP寄与</dt><dd>${formatYen(cell.gdp || 0)}/年</dd>
      <dt>到達性(職/商/物)</dt><dd>${pct(cell.access.job)} / ${pct(cell.access.market)} / ${pct(cell.access.freight)}</dd>
      <dt>周辺混雑度</dt><dd>${pct(cell.congestion)}</dd>
      ${cell.pop > 0 && cell.happyParts ? `<dt>住民満足度</dt><dd class="${cell.happy < 0.5 ? 'minus' : ''}">${pct(cell.happy)}</dd>
      <dt>└ 通勤/渋滞/環境</dt><dd>${pct(cell.happyParts.commute)} / ${pct(cell.happyParts.traffic)} / ${pct(cell.happyParts.environment)}</dd>` : ''}
      ${cell.svc ? `<dt>公共サービス</dt><dd class="${effectiveCoverage(cell) < 0.5 ? 'minus' : ''}">${pct(cell.svcCov)}</dd>
      <dt>└ ${SERVICE_IDS.map((k) => SERVICE_TYPES[k].icon).join('/')}</dt><dd>${SERVICE_IDS.map((k) => `<span class="${(cell.svc[k] || 0) < 0.3 ? 'minus' : ''}">${pct(cell.svc[k])}</span>`).join(' / ')}</dd>` : ''}
      <dt>標高 / 傾斜</dt><dd>${t && !t.isWater ? `${t.elev.toFixed(0)}m / ${(t.slope * 100).toFixed(1)}%` : '—'}</dd>
      <dt>水辺 / 適性</dt><dd>${t ? `${pct(t.waterfront)} / ${pct(t.buildable)}` : '読込中'}</dd>
      </dl>${zDef?.note ? `<p class="muted small" style="margin:8px 0 0">${esc(zDef.note)}</p>` : ''}${backBtn}`;
    return;
  }

  if (selected.kind === 'point') {
    const [lon, lat] = selected.ll;
    const [gx, gy] = llToGrid(lon, lat);
    const dist = game.world.districts?.at(gx, gy) || null;
    const cell = mesh.get(gx, gy);
    if (cell) {
      renderInspector({ el, game, selected: { kind: 'cell', gx, gy }, formatYen, formatPeople, onClearSelection });
      return;
    }
    // 更地でも設定済みの市域なら、そのままその市の市勢要覧を表示する
    if (dist) {
      const prof = buildCityProfile(game, `D:${dist.id}`, { startYear: START_YEAR });
      if (prof) {
        el.innerHTML = renderCityProfileHTML(prof, { formatYen, formatPeople, backBtn });
        return;
      }
    }
    const admin = resolveAdminAt(lon, lat);
    const t = sampleTerrain(lon, lat);
    if (!t) {
      el.innerHTML = `<h3>地形データ読込中</h3><dl><dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd></dl><p class="muted small">拡大すると標高・傾斜・開発適性を確認できます。</p>${backBtn}`;
      return;
    }
    el.innerHTML = `<button type="button" class="city-jump-banner" data-open-city="${esc(`${admin.pref}:${admin.muni}`)}">
        <span>🏛️ <b>${esc(admin.muni)}</b></span>
        <small>市勢要覧・全国順位 →</small>
      </button>
      <h3>${t.isWater ? '水域' : '未開発地'}（250mセル）</h3><dl>
      <dt>所在地</dt><dd>${esc(admin.fullLabel)}</dd>
      <dt>標高</dt><dd>${t.isWater ? '海・水域' : `${t.elev.toFixed(1)} m`}</dd>
      <dt>傾斜</dt><dd>${t.isWater ? '—' : `${(t.slope * 100).toFixed(1)} %`}</dd>
      <dt>水辺近接</dt><dd>${pct(t.waterfront)}</dd>
      <dt>開発適性</dt><dd>${pct(t.buildable)}</dd>
      </dl><p class="muted small">${t.isWater ? '水域には指定できません。' : (t.buildable > 0 ? '用途地域（5）や建物（7）、新しい市域の指定ができます。' : '急傾斜または高標高のため開発不可です。')}</p>${backBtn}`;
  }
}

function renderMiniMixBar(items) {
  const total = items.reduce((a, x) => a + Math.max(0, x.value || 0), 0);
  if (total <= 0) return '<p class="muted small" style="margin:2px 0">—</p>';
  const segs = items
    .filter((x) => x.value > 0)
    .map((x) => `<i style="width:${(x.value / total) * 100}%;background:${x.color}" title="${x.label}: ${((x.value / total) * 100).toFixed(1)}%"></i>`)
    .join('');
  const leg = items
    .filter((x) => x.value > 0)
    .map((x) => `<span><em style="background:${x.color}"></em>${x.label} ${Math.round((x.value / total) * 100)}%</span>`)
    .join('');
  return `<div class="city-bar">${segs}</div><div class="city-bar-leg">${leg}</div>`;
}

function renderCityProfileHTML(p, { formatYen, formatPeople, backBtn }) {
  const rk = p.ranks;
  const rkTxt = (r) => (r && r.rank > 0 ? `<b>${r.rank}位</b><small>/${r.total}</small>` : '<b>—</b>');
  const dayLabel = p.dayRatio == null ? '—' : `${p.dayRatio.toFixed(2)}（${p.dayRatio >= 1.15 ? '流入型' : p.dayRatio <= 0.88 ? 'ベッドタウン' : '均衡型'}）`;
  const nextTier = p.tier.nextMin ? `${p.tier.nextLabel}まであと ${formatPeople(Math.max(0, p.tier.nextMin - p.pop))}` : '最高格付け';

  const header = p.isCustom
    ? `<div class="city-head">
        <div class="city-head-top">
          <input type="color" class="city-color-in" data-city-color="${esc(p.districtId)}" value="${esc(p.color || '#2563eb')}" title="市域カラーを変更">
          <input type="text" class="city-name-in" data-city-rename="${esc(p.districtId)}" value="${esc(p.name)}" maxlength="24" title="市名を変更（Enterで確定）">
        </div>
        <div class="city-head-sub">
          <span class="city-tier-badge">${p.tier.icon} ${esc(p.tier.label)}</span>
          <small class="muted">${esc(p.pref)}${p.foundedLabel ? `・${esc(p.foundedLabel)}発足` : ''}</small>
        </div>
        <div class="city-head-actions">
          <button type="button" class="mini-btn" data-city-paint="${esc(p.districtId)}">🖌️ 市域を塗る・広げる</button>
          <button type="button" class="mini-btn" data-city-delete="${esc(p.districtId)}" title="市域を廃止（建物・用途地域はそのまま残ります）">✕ 市域を廃止</button>
        </div>
      </div>`
    : `<div class="city-head">
        <h3>${esc(p.name)}</h3>
        <div class="city-head-sub">
          <span class="city-tier-badge">${p.tier.icon} ${esc(p.tier.label)}</span>
          <small class="muted">${esc(p.pref)}・${nextTier}</small>
        </div>
      </div>`;

  // 全国順位グリッド
  const rankGrid = `<div class="city-sec-title">全国順位（全 ${rk.pop.total.toLocaleString()} 市区町村${rk.prefPop.rank ? ` / ${esc(p.pref)}内 ${rk.prefPop.rank}位` : ''}）</div>
    <div class="city-rank-grid">
      <div class="cr-card"><span>人口</span><div class="cr-num">${rkTxt(rk.pop)}</div><small>${formatPeople(p.pop)}</small></div>
      <div class="cr-card"><span>地域GDP</span><div class="cr-num">${rkTxt(rk.gdp)}</div><small>${formatYen(p.gdp)}</small></div>
      <div class="cr-card"><span>昼間人口</span><div class="cr-num">${rkTxt(rk.dayPop)}</div><small>${formatPeople(p.dayPop)}</small></div>
      <div class="cr-card"><span>1人当GDP</span><div class="cr-num">${rkTxt(rk.gdpPerCapita)}</div><small>${formatYen(p.gdpPerCapita)}</small></div>
      <div class="cr-card"><span>平均地価</span><div class="cr-num">${rkTxt(rk.landValue)}</div><small>${p.avgLandValue ? `${Math.round(p.avgLandValue / 10000).toLocaleString()}万/m²` : '—'}</small></div>
      <div class="cr-card"><span>鉄道分担</span><div class="cr-num">${rkTxt(rk.railShare)}</div><small>${p.trips > 0 ? `${(p.railShare * 100).toFixed(1)}%` : '—'}</small></div>
      <div class="cr-card"><span>人口密度</span><div class="cr-num">${rkTxt(rk.density)}</div><small>${p.density.toLocaleString()}人/km²</small></div>
      <div class="cr-card"><span>従業者</span><div class="cr-num">${rkTxt(rk.jobs)}</div><small>${formatPeople(p.jobs)}</small></div>
    </div>`;

  // 人口ランキング前後のライバル自治体
  const above = rk.pop.above;
  const below = rk.pop.below;
  const rivalBox = (above || below)
    ? `<div class="city-rivals">
        ${above ? `<button type="button" class="cr-rival" data-open-city="${esc(above.key)}"><span>▲ ${above.rank}位 ${esc(above.name)}</span><small>あと +${formatPeople(Math.max(0, above.value - p.pop))}</small></button>` : ''}
        <div class="cr-rival me"><span>● ${rk.pop.rank}位 ${esc(p.name)}</span><small>${formatPeople(p.pop)}</small></div>
        ${below ? `<button type="button" class="cr-rival" data-open-city="${esc(below.key)}"><span>▼ ${below.rank}位 ${esc(below.name)}</span><small>+${formatPeople(Math.max(0, p.pop - below.value))}差</small></button>` : ''}
      </div>`
    : '';

  // 土地利用構成
  const landMixBar = renderMiniMixBar([
    { label: '住宅', value: p.landMix.R, color: '#39b56a' },
    { label: '商業', value: p.landMix.C, color: '#3b73ff' },
    { label: '業務', value: p.landMix.O, color: '#9b72ff' },
    { label: '工業', value: p.landMix.I, color: '#eab308' },
    { label: '農地', value: p.landMix.A, color: '#84cc16' },
    { label: '未指定', value: p.landMix.U, color: '#cbd5e1' },
  ]);

  // 産業構成
  const jobMixBar = renderMiniMixBar([
    { label: 'オフィス', value: p.jobsBySector.office, color: '#9b72ff' },
    { label: '商業', value: p.jobsBySector.commercial, color: '#3b73ff' },
    { label: '工業', value: p.jobsBySector.industry, color: '#eab308' },
    { label: '農林', value: p.jobsBySector.agriculture, color: '#84cc16' },
  ]);

  // 年齢構成
  const ageBar = p.ageMix ? renderMiniMixBar([
    { label: '子ども', value: p.ageMix.child, color: '#38bdf8' },
    { label: '現役', value: p.ageMix.working, color: '#22c55e' },
    { label: '高齢', value: p.ageMix.elderly, color: '#f97316' },
  ]) : '';

  // 建物Lv分布
  const blvTotal = p.blvCounts.slice(1).reduce((a, b) => a + b, 0);
  const blvStr = blvTotal > 0
    ? [1, 2, 3, 4, 5].map((lv) => `Lv${lv}:${p.blvCounts[lv]}`).join(' / ')
      + (p.vacantCells || p.ruinCells ? `（空${p.vacantCells}/廃${p.ruinCells}）` : '')
    : '—';

  // 条例（自作市のみ）
  const policyHTML = p.isCustom && p.district
    ? `<div class="city-sec-title">市の条例・独自政策</div>
      <div class="city-policies">${Object.entries(DISTRICT_POLICIES).map(([k, def]) => {
        const val = p.district.policy[k];
        return def.bool
          ? `<label class="cp-row" title="${esc(def.desc)}"><span>${esc(def.name)}</span><input type="checkbox" data-city-pol="${k}" data-city-id="${esc(p.districtId)}"${val ? ' checked' : ''}></label>`
          : `<label class="cp-row" title="${esc(def.desc)}"><span>${esc(def.name)} <b>${val > 0 && k === 'tax' ? '+' : ''}${val}${def.unit}</b></span><input type="range" data-city-pol="${k}" data-city-id="${esc(p.districtId)}" min="${def.min}" max="${def.max}" step="${def.step}" value="${val}"></label>`;
      }).join('')}</div>`
    : '';

  const stationHTML = p.stations.length
    ? `<div class="city-sec-title">市内の駅・IC・拠点（${p.stations.length}）</div>
      <ol class="rank">${p.stations.slice(0, 10).map((st) =>
        `<li data-node="${esc(st.id)}"><span>${esc(st.name)} <small class="muted">${esc(INFRA_NODES[st.kind]?.short || '')}</small></span><b>${formatPeople(st.ridership)}/日</b></li>`
      ).join('')}</ol>`
    : '';

  const bldHTML = p.specialBuildings.length
    ? `<div class="city-sec-title">市内の主要施設（${p.specialBuildings.length}棟）</div>
      <ol class="rank">${p.specialBuildings.slice(0, 8).map((b) =>
        `<li data-building="${esc(b.id)}"><span>${esc(b.name)}</span><small class="muted">${esc(b.kindName)}</small></li>`
      ).join('')}</ol>`
    : '';

  const inf = p.infra;
  return `${header}
    ${rankGrid}
    ${rivalBox}
    <div class="city-sec-title">基本統計・財政</div>
    <dl>
      <dt>市域面積</dt><dd>${p.areaKm2.toFixed(2)} km²（市街化 ${p.zonedAreaKm2.toFixed(2)} km²）</dd>
      <dt>平均開発度</dt><dd>${Math.round(p.avgDev * 100)}%（${p.zonedCells}/${p.territoryCells}セル）</dd>
      <dt>昼夜間人口比</dt><dd>${dayLabel}</dd>
      <dt>最高 / 平均地価</dt><dd>${p.maxLandValue ? `${Math.round(p.maxLandValue / 10000).toLocaleString()}万` : '—'} / ${p.avgLandValue ? `${Math.round(p.avgLandValue / 10000).toLocaleString()}万/m²` : '—'}</dd>
      <dt>推定市税収</dt><dd>${formatYen(p.estTax)}/年</dd>
      <dt>次の格付け</dt><dd>${nextTier}</dd>
      <dt>建物レベル</dt><dd><small>${blvStr}</small></dd>
    </dl>
    <div class="city-sec-title">土地利用構成</div>
    ${landMixBar}
    <div class="city-sec-title">産業別 従業者構成（${formatPeople(p.jobs)}）</div>
    ${jobMixBar}
    ${p.happy != null || p.ageMix ? `<div class="city-sec-title">暮らし・住民</div>
      <dl>
        ${p.happy != null ? `<dt>住民満足度</dt><dd class="${p.happy < 0.5 ? 'minus' : ''}">${pct(p.happy)}<small class="muted">（通${pct(p.happyParts.commute)}/渋${pct(p.happyParts.traffic)}/環${pct(p.happyParts.environment)}）</small></dd>` : ''}
        ${p.svcCov != null ? `<dt>公共サービス</dt><dd class="${p.svcCov < 0.5 ? 'minus' : ''}">${pct(p.svcCov)}<small class="muted">（${SERVICE_IDS.map((k) => `${SERVICE_TYPES[k].icon}${Math.round((p.svcParts[k] || 0) * 100)}%`).join(' ')}）</small></dd>` : ''}
        ${p.college != null ? `<dt>大卒率</dt><dd>${pct(p.college)}</dd>` : ''}
      </dl>
      ${ageBar}` : ''}
    <div class="city-sec-title">市内交通・インフラ</div>
    <dl>
      <dt>鉄道分担率</dt><dd>${p.trips > 0 ? `${(p.railShare * 100).toFixed(1)}% <span class="stars">${'★'.repeat(p.railStars)}<s>${'★'.repeat(5 - p.railStars)}</s></span>` : '—'}</dd>
      <dt>道路延長</dt><dd>一般 ${inf.roadKm.toFixed(1)}km / 高速 ${inf.highwayKm.toFixed(1)}km</dd>
      <dt>鉄道延長</dt><dd>在来 ${inf.railKm.toFixed(1)}km / 新幹線 ${inf.shinkansenKm.toFixed(1)}km</dd>
    </dl>
    ${stationHTML}
    ${bldHTML}
    ${policyHTML}
    ${backBtn}`;
}

function districtPolicyText(p) {
  const t = [];
  if (p.tax) t.push(`税 ${p.tax > 0 ? '+' : ''}${p.tax}%pt`);
  if (p.height) t.push('高さ制限');
  if (p.noTrucks) t.push('大型車禁止');
  if (p.parking) t.push(`駐車 ${p.parking}円`);
  if (p.pollution) t.push('公害規制');
  return t.length ? `（${t.join('・')}）` : '';
}
