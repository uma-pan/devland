// 経営パネル：財政（収支内訳・地方債）・路線収支ランキング・目標（称号/実績）・住民満足度
import { RAW_ITEMS, RAW_IDS, GOODS, GOODS_IDS } from '../model/industryChain.js';
import { summarizeGroups } from '../model/groups.js';
import { SERVICE_TYPES as PUBLIC_SERVICES, SERVICE_IDS } from '../model/services.js';
import { FARE_TYPES, fareTable, fareCenter } from '../model/fares.js';
import { INFRA_EDGES } from '../config/constants.js';
import { MILESTONES, ACHIEVEMENTS, BOND_AMOUNTS, BOND_TERM_MONTHS } from '../config/progression.js';
import { creditInfo, quoteBondRate, issueBond, repayBond, difficultyOf, annualDebtService } from '../sim/finance.js';
import { currentMilestone, nextMilestone } from '../sim/progress.js';
import { resolveAdminAt } from '../config/places.js';
import { getRegion } from '../config/regions.js';
import { TPH_MIN, TPH_MAX, FARE_MIN, FARE_MAX, TRAIN_SPECS, carSpec, carsFor, consistForCars } from '../config/transit.js';
import { STOCKS, DEFAULT_STOCK_FOR_KIND, SERVICE_TYPES } from '../config/rollingStock.js';
const stockOfRow = (l) => STOCKS[l.stockId] || STOCKS[DEFAULT_STOCK_FOR_KIND[l.kind] || 'suburban'];
import { POLICIES, policyCost } from '../config/policies.js';
import { autoGenerateLines } from '../model/lines.js';
import { sanitizePolicy } from '../model/world.js';
import { DISTRICT_POLICIES, districtStats } from '../model/districts.js';
import { UTILITY_TYPES, UTILITY_IDS, POWER_IMPORT_YEN_PER_MW_YEAR } from '../model/utilities.js';

const TAX_GROUPS = [
  { id: 'R', label: '住宅（住民税）', tip: '上げると税収↑・住宅需要と満足度↓' },
  { id: 'C', label: '商業', tip: '上げると税収↑・商業需要↓' },
  { id: 'O', label: 'オフィス', tip: '上げると税収↑・オフィス需要↓' },
  { id: 'I', label: '工業・農業', tip: '上げると税収↑・工業需要↓' },
];

const TABS = [
  { id: 'finance', label: '💴 財政・地方債' },
  { id: 'lines', label: '🚃 運行系統・収支' },
  { id: 'goals', label: '🏅 目標・実績' },
  { id: 'happy', label: '😊 住民満足度' },
  { id: 'districts', label: '🗺️ 地区' },
  { id: 'industry', label: '🌾 産業チェーン' },
];

const HAPPY_PARTS = [
  { id: 'commute', label: '通勤の便利さ', tip: '職場への到達性。鉄道・幹線で住宅地とオフィス街を短時間で結ぶと上がります。' },
  { id: 'traffic', label: '渋滞の少なさ', tip: '最寄り拠点周辺の混雑。車線・線数の増設、並行路線、鉄道への転換で改善します。' },
  { id: 'environment', label: '住環境（公害）', tip: '工業地帯からの距離。住宅と工専地域を離し、公園で緩衝すると改善します。' },
  { id: 'services', label: '公共サービス', tip: '診療所・病院・学校・消防署・警察署を、道路で到達圏内に、定員が足りるように置くと上がります。' },
  { id: 'transit', label: '駅の近さ', tip: '最寄り駅の勢圏に住む人ほど高くなります。' },
  { id: 'fiscal', label: '財政の健全さ', tip: '黒字財政で上がり、赤字・資金ショートで下がります。' },
];

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const pct = (x) => `${Math.round(Math.max(0, x || 0) * 100)}%`;
const happyFace = (x) => (x >= 0.8 ? '😄' : x >= 0.65 ? '🙂' : x >= 0.5 ? '😐' : x >= 0.35 ? '😟' : '😡');

// 正負を扱える折れ線（0基準線つき）
function renderSignedChart(values, { color = '#0f766e', formatV = (v) => String(v), label = '' } = {}) {
  const W = 300, H = 96, padL = 6, padR = 6, padT = 16, padB = 10;
  if (!values || values.length < 2) {
    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#8b859c" font-size="11">推移データを蓄積中…</text></svg>`;
  }
  let lo = 0, hi = 0;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < 1) hi = lo + 1;
  const span = (hi - lo) * 1.1;
  const top = hi + (span - (hi - lo)) / 2;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const yOf = (v) => padT + ((top - v) / span) * innerH;
  const n = values.length;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${(padL + (i / (n - 1)) * innerW).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
  const zeroY = yOf(0).toFixed(1);
  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">
    <line x1="${padL}" y1="${zeroY}" x2="${W - padR}" y2="${zeroY}" stroke="#c9c4d6" stroke-dasharray="3 3"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
    <text x="${padL}" y="11" fill="#6e6880" font-size="10">${esc(label)} 最新 ${esc(formatV(values[n - 1]))}</text>
    <text x="${W - padR}" y="11" text-anchor="end" fill="#6e6880" font-size="10">${n}ヶ月</text>
  </svg>`;
}

export function createGovPanelController({ containerEl, toggleBtnEl, getGame, formatYen, formatPeople, log, onMoneyChanged, onFocusLocation, onEditLine = () => {}, onTransitChanged = () => {}, onPolicyChanged = () => {} }) {
  let open = false;
  let tab = 'finance';
  let lineFilter = 'rail';

  function setOpen(next, nextTab = null) {
    open = !!next;
    if (nextTab) tab = nextTab;
    containerEl.hidden = !open;
    toggleBtnEl?.classList.toggle('on', open);
    if (open) render();
  }

  toggleBtnEl?.addEventListener('click', () => setOpen(!open));

  containerEl.addEventListener('click', (e) => {
    if (e.target === containerEl || e.target.closest('[data-close-gov]')) { setOpen(false); return; }
    const t = e.target.closest('[data-gov-tab]');
    if (t) { tab = t.dataset.govTab; render(); return; }
    const f = e.target.closest('[data-line-filter]');
    if (f) { lineFilter = f.dataset.lineFilter; render(); return; }
    const game = getGame();
    if (!game) return;
    const ft = e.target.closest('[data-fare-type]');
    if (ft) {
      game.world.transit.setFareSystem({ type: ft.dataset.fareType });
      log(`運賃体系を${FARE_TYPES[ft.dataset.fareType].name}に変更しました`);
      onTransitChanged();
      render();
      return;
    }
    const dDel = e.target.closest('[data-district-del]');
    if (dDel) {
      const d = game.world.districts.get(dDel.dataset.districtDel);
      if (d && game.world.districts.remove(d.id)) {
        log(`地区「${d.name}」を解除しました`);
        onPolicyChanged();
      }
      render();
      return;
    }
    const dFocus = e.target.closest('[data-district-focus]');
    if (dFocus) {
      const id = dFocus.dataset.districtFocus;
      let sx = 0, sy = 0, n = 0;
      for (const [k, v] of game.world.districts.cells) if (v === id) { const c = game.world.mesh.cells.get(k); if (c) { sx += c.ll[0]; sy += c.ll[1]; n++; } }
      if (n) { setOpen(false); onFocusLocation?.([sx / n, sy / n]); }
      return;
    }
    const editL = e.target.closest('[data-edit-line]');
    if (editL) { setOpen(false); onEditLine(editL.dataset.editLine); return; }
    const delL = e.target.closest('[data-del-line]');
    if (delL) {
      const l = game.world.transit?.get(delL.dataset.delLine);
      if (l) {
        game.world.transit.remove(l.id);
        log(`${l.name}を廃止しました`);
        onTransitChanged();
        render();
      }
      return;
    }
    if (e.target.closest('[data-auto-lines]')) {
      const created = autoGenerateLines(game.world);
      log(created.length ? `系統のない駅に ${created.length} 系統を自動設定しました` : '系統のない駅はありません');
      if (created.length) onTransitChanged();
      render();
      return;
    }
    const pol = e.target.closest('[data-toggle-policy]');
    if (pol) {
      const p = sanitizePolicy(game.policy);
      const id = pol.dataset.togglePolicy;
      if (p.flags[id]) delete p.flags[id]; else p.flags[id] = true;
      game.policy = sanitizePolicy(p);
      const def = POLICIES.find((x) => x.id === id);
      log(`${def.icon} 政策「${def.name}」を${game.policy.flags[id] ? '実施' : '廃止'}しました`);
      onPolicyChanged();
      render();
      return;
    }
    if (e.target.closest('[data-reset-policy]')) {
      game.policy = sanitizePolicy(null);
      onPolicyChanged();
      render();
      return;
    }
    if (e.target.closest('select, input')) return;
    const issue = e.target.closest('[data-issue]');
    if (issue) {
      const amount = Number(issue.dataset.issue);
      const res = issueBond(game, amount);
      if (res.ok) {
        log(`地方債 ${formatYen(amount)} を発行しました（年利 ${(res.bond.rate * 100).toFixed(2)}%・20年償還）`);
        onMoneyChanged();
      } else {
        log(res.reason === 'limit' ? '起債上限を超えるため発行できません' : '地方債を発行できません');
      }
      render();
      return;
    }
    const repay = e.target.closest('[data-repay]');
    if (repay) {
      const res = repayBond(game, repay.dataset.repay);
      if (res.ok) {
        log(`地方債 ${formatYen(res.amount)} を繰上償還しました`);
        onMoneyChanged();
      } else if (res.reason === 'money') {
        log(`資金が足りません（繰上償還 ${formatYen(res.need)}）`);
      }
      render();
      return;
    }
    const jump = e.target.closest('[data-jump-lon]');
    if (jump) {
      onFocusLocation([Number(jump.dataset.jumpLon), Number(jump.dataset.jumpLat)], jump.dataset.jumpKind, jump.dataset.jumpId);
      setOpen(false);
    }
  });

  // 系統の本数・運賃（行内セレクト）、税率・予算スライダー
  containerEl.addEventListener('change', (e) => {
    const game = getGame();
    if (!game) return;
    const nm = e.target.closest('[data-line-name]');
    if (nm) {
      const id = nm.dataset.lineName;
      const v = nm.value.trim().slice(0, 24);
      const l = game.world.transit?.get(id);
      if (l && v && v !== l.name) {
        game.world.transit.update(id, { name: v });
        log(`系統名を「${v}」に変更しました`);
        onTransitChanged();
      }
      render();
      return;
    }
    const dn = e.target.closest('[data-district-name]');
    if (dn) {
      game.world.districts.update(dn.dataset.districtName, { name: dn.value.trim() });
      onPolicyChanged();
      render();
      return;
    }
    const dc = e.target.closest('[data-district-color]');
    if (dc) {
      game.world.districts.update(dc.dataset.districtColor, { color: dc.value });
      onPolicyChanged();
      render();
      return;
    }
    const dp = e.target.closest('[data-district-policy]');
    if (dp) {
      const key = dp.dataset.districtPolicy;
      const v = DISTRICT_POLICIES[key]?.bool ? dp.checked : Number(dp.value);
      const d = game.world.districts.update(dp.dataset.districtId, { policy: { [key]: v } });
      if (d) log(`地区「${d.name}」：${DISTRICT_POLICIES[key].name}を${DISTRICT_POLICIES[key].bool ? (v ? '実施' : '廃止') : `${d.policy[key]}${DISTRICT_POLICIES[key].unit}`}にしました`);
      onPolicyChanged();
      render();
      return;
    }
    const fp = e.target.closest('[data-fare-param]');
    if (fp) {
      const v = Number(fp.value);
      if (Number.isFinite(v)) {
        const key = fp.dataset.fareParam;
        game.world.transit.setFareSystem({ [key]: key === 'transferDiscount' ? v / 100 : v });
        onTransitChanged();
      }
      render();
      return;
    }
    const sel = e.target.closest('[data-line-param]');
    if (sel) {
      const id = sel.dataset.lineId;
      if (game.world.transit?.get(id)) {
        const key = sel.dataset.lineParam;
        const v = Number(sel.value);
        const l = game.world.transit.get(id);
        if (!Number.isFinite(v)) { render(); return; }
        if (key === 'cars') { const st = STOCKS[l.stockId] || STOCKS[DEFAULT_STOCK_FOR_KIND[l.trainKind] || 'suburban']; game.world.transit.update(id, { consist: Math.max(1, Math.min(st.maxCars, v)) / st.baseCars }); }
        else if (key === 'fare') game.world.transit.update(id, { fare: v / 100 });
        else game.world.transit.update(id, { [key]: v });
        onTransitChanged();
        render();
      }
      return;
    }
    const pol = e.target.closest('[data-policy]');
    if (pol) {
      const p = sanitizePolicy(game.policy);
      const key = pol.dataset.policy;
      if (key === 'budget') p.budget = Number(pol.value);
      else p.tax[key] = Number(pol.value);
      game.policy = sanitizePolicy(p);
      onPolicyChanged();
      render();
    }
  });
  containerEl.addEventListener('input', (e) => {
    const pol = e.target.closest('[data-policy]');
    if (!pol) return;
    const out = containerEl.querySelector(`[data-policy-out="${pol.dataset.policy}"]`);
    if (out) out.textContent = pol.dataset.policy === 'budget' ? `${pol.value}%` : `${pol.value}%`;
  });

  function renderPolicy(game) {
    const p = sanitizePolicy(game.policy);
    const s = game.stats || {};
    const taxBy = s.taxBy || {};
    const rows = TAX_GROUPS.map((g) => `<div class="pol-row" title="${esc(g.tip)}">
        <span>${g.label}</span>
        <input type="range" min="0" max="30" step="1" value="${p.tax[g.id]}" data-policy="${g.id}">
        <b data-policy-out="${g.id}">${p.tax[g.id]}%</b>
        <small>${formatYen(taxBy[g.id] || 0)}/年</small>
      </div>`).join('');
    return `<section class="dash-box">
        <h3>税率と予算 <button type="button" class="mini-btn" data-reset-policy="1">標準に戻す</button></h3>
        <p class="muted small">税率を上げると税収は増えますが、その用途の需要（成長）が鈍ります。住民税は満足度にも影響します。</p>
        ${rows}
        <div class="pol-row" title="行政サービス予算。増やすと満足度・地価が上がり、減らすと費用を節約できます">
          <span>行政サービス予算</span>
          <input type="range" min="50" max="150" step="5" value="${p.budget}" data-policy="budget">
          <b data-policy-out="budget">${p.budget}%</b>
          <small>${formatYen(s.serviceCost || 0)}/年</small>
        </div>
      </section>`;
  }

  function renderPolicyCards(game) {
    const flags = sanitizePolicy(game.policy).flags;
    const pop = game.stats?.pop || 0;
    return `<section class="dash-box">
      <h3>📜 都市政策</h3>
      <p class="muted small">クリックで実施／廃止。実施中は毎年の費用がかかります（費用は人口に応じて変わります）。</p>
      <div class="policy-grid">${POLICIES.map((p) => {
        const on = !!flags[p.id];
        const u = game.world.utilities;
        const cost = p.id === 'power_import' ? Math.round(Math.max(0, (u?.power.demand || 0) - (u?.power.supply || 0)) * POWER_IMPORT_YEN_PER_MW_YEAR) : policyCost(p, pop);
        return `<button type="button" class="policy-card${on ? ' on' : ''}" data-toggle-policy="${p.id}">
          <span class="pc-ico">${p.icon}</span>
          <b>${esc(p.name)}</b>
          <small>${esc(p.desc)}</small>
          <em>${esc(p.effect)}</em>
          <span class="pc-cost">${cost > 0 ? `年 ${formatYen(cost)}` : '費用なし'}・${on ? '<b>実施中</b>' : '未実施'}</span>
        </button>`;
      }).join('')}</div>
    </section>`;
  }

  function renderFinance(game) {
    const s = game.stats;
    const credit = creditInfo(game);
    const ds = annualDebtService(game);
    const hist = game.history || [];
    const rows = [
      ['収入', null],
      ['住民税・事業税・固定資産税', s.tax, 'plus'],
      ['鉄道運賃収入', s.railRevenue, 'plus'],
      ['有料道路 通行料', s.tollRevenue, 'plus'],
      ['港湾・空港 施設使用料', s.hubRevenue, 'plus'],
      ...(s.airRevenue ? [['航空路線 運賃収入', s.airRevenue, 'plus']] : []),
      ['支出', null],
      ['行政サービス費（教育・福祉・消防など）', -s.serviceCost],
      ['インフラ・特別建物 維持費', -s.upkeep],
      ['都市政策の実施費', -(s.policyCost || 0)],
      ['鉄道・有料道路・航空 運行費', -s.transitOpCost],
      ['地方債 元利償還', -ds],
    ];
    const table = rows.map(([label, v, cls]) => (v === null
      ? `<tr class="fin-sec"><th colspan="2">${label}</th></tr>`
      : `<tr><td>${label}</td><td class="${cls || (v < 0 ? 'neg' : '')}">${v >= 0 ? '+' : ''}${formatYen(v)}</td></tr>`)).join('');
    const net = s.netIncome || 0;

    const bondBtns = BOND_AMOUNTS.map((a) => {
      const disabled = a > credit.room + 1;
      const rate = quoteBondRate(game, a);
      return `<button type="button" class="bond-btn" data-issue="${a}"${disabled ? ' disabled' : ''}>
        <b>${formatYen(a)}</b><small>年利 ${(rate * 100).toFixed(2)}%</small></button>`;
    }).join('');
    const bondList = (game.bonds || []).length
      ? `<table class="fin-table bonds"><thead><tr><th>債券</th><th>残高</th><th>年利</th><th>残り</th><th>月返済</th><th></th></tr></thead><tbody>
        ${game.bonds.map((b) => `<tr><td>${esc(b.id.toUpperCase())}</td><td>${formatYen(b.balance)}</td><td>${(b.rate * 100).toFixed(2)}%</td>
          <td>${Math.ceil(b.monthsLeft / 12)}年</td><td>${formatYen(b.payment)}</td>
          <td><button type="button" class="mini-btn" data-repay="${esc(b.id)}"${game.money < b.balance ? ' disabled' : ''}>繰上償還</button></td></tr>`).join('')}
      </tbody></table>`
      : '<p class="muted small">発行中の地方債はありません。大型投資（新幹線・空港など）の前倒しに活用できます。</p>';

    return `<div class="dash-kpis">
        <div class="kpi"><span>所持金</span><b class="${game.money < 0 ? 'minus' : ''}">${formatYen(game.money)}</b><small>${esc(difficultyOf(game).icon)} ${esc(difficultyOf(game).name)}</small></div>
        <div class="kpi"><span>年間収支（償還後）</span><b class="${net < 0 ? 'minus' : ''}">${net >= 0 ? '+' : ''}${formatYen(net)}</b><small>営業収支 ${formatYen(s.operatingIncome || 0)}</small></div>
        <div class="kpi"><span>地方債残高 / 格付け</span><b>${formatYen(credit.debt)}</b><small>格付け <b class="rating r-${credit.rating}">${credit.rating}</b>・起債余力 ${formatYen(credit.room)}</small></div>
      </div>
      <div class="dash-grid">
        <section class="dash-box">
          <h3>年間収支の内訳</h3>
          <table class="fin-table">${table}
            <tr class="fin-total"><td>差引（年額）</td><td class="${net < 0 ? 'neg' : 'plus'}">${net >= 0 ? '+' : ''}${formatYen(net)}</td></tr>
          </table>
        </section>
        <section class="dash-box">
          <h3>所持金の推移</h3>
          ${renderSignedChart(hist.map((h) => h.money ?? 0), { color: '#0f766e', formatV: formatYen, label: '所持金' })}
          <h4 class="subh">年間収支の推移</h4>
          ${renderSignedChart(hist.map((h) => h.net ?? (h.tax - h.upkeep)), { color: '#7c3aed', formatV: formatYen, label: '年間収支' })}
        </section>
      </div>
      <section class="dash-box">
        <h3>地方債の発行（${BOND_TERM_MONTHS / 12}年元利均等償還）</h3>
        <p class="muted small">起債上限は年間収入（税＋運輸収入）の8倍。残高が増えるほど格付けが下がり金利が上がります。</p>
        <div class="bond-row">${bondBtns}</div>
        ${bondList}
      </section>
      ${renderPolicy(game)}
      ${renderPolicyCards(game)}`;
  }

  // 運賃体系（全系統共通）：対キロ制・ゾーン制・均一制と乗継割引
  function renderFareSystem(game) {
    const f = game.world.transit.fareSystem;
    const st = game.stats?.fares;
    const inp = (key, val, min, max, step, unit, title) => `<label class="fare-in" title="${title}"><span>${title}</span><input type="number" data-fare-param="${key}" value="${val}" min="${min}" max="${max}" step="${step}">${unit}</label>`;
    const params = f.type === 'zone'
      ? `${inp('zoneBase', f.zoneBase, 0, 1500, 10, '円', '1ゾーン')}${inp('zoneStep', f.zoneStep, 0, 800, 10, '円', 'ゾーン加算')}${inp('ringKm', f.ringKm, 1, 50, 1, 'km', 'ゾーン幅')}`
      : f.type === 'flat'
        ? inp('flat', f.flat, 0, 2000, 10, '円', '均一運賃')
        : `${inp('base', f.base, 0, 1000, 10, '円', '初乗り')}${inp('baseKm', f.baseKm, 0, 20, 1, 'km', '初乗り区間')}${inp('perKm', f.perKm, 0, 80, 1, '円/km', '加算')}`;
    const center = f.type === 'zone' ? fareCenter(game.world.graph, f) : null;
    const tbl = fareTable(f).map((r) => `<span><small>${r.km}km</small> <b>${r.yen}円</b></span>`).join('');
    return `<div class="fare-sys">
      <div class="fare-head"><b>🎫 運賃体系</b><span class="fare-types">${Object.entries(FARE_TYPES).map(([k, t]) => `<button type="button" class="mini-btn${k === f.type ? ' on' : ''}" data-fare-type="${k}" title="${esc(t.desc)}">${t.name}</button>`).join('')}</span></div>
      <div class="fare-params">${params}<label class="fare-in" title="乗り換えるたびにかかる初乗り運賃のうち割り引く割合（100%＝通算運賃）"><span>乗継割引</span><input type="number" data-fare-param="transferDiscount" value="${Math.round(f.transferDiscount * 100)}" min="0" max="100" step="10">%</label></div>
      <div class="fare-table">${tbl}${center ? `<small class="muted">（ゾーン中心：${esc(center.name)}）</small>` : ''}</div>
      <p class="muted small">${esc(FARE_TYPES[f.type].desc)}。系統ごとの「割増%」は割増・割引としてこの運賃に掛かります。${st?.trips ? `在来線の平均運賃 <b>${st.avgFare}円</b>（${formatPeople(st.trips)}/日）` : ''}</p>
    </div>`;
  }

  function renderTransitLines(game) {
    const all = (game.lines || []).filter((l) => l.lineId);
    const unserved = [...game.world.graph.nodes.values()].filter((n) => (n.kind === 'station' || n.kind === 'shinkansen_station') && !(n.serviceTph > 0));
    const head = `<p class="muted small" style="margin:10px 0">系統ごとにラッシュ時・日中の本数（本/時）、運賃、編成両数を1刻みで設定できます（始発・終電やダイヤは「編集」から）。本数を増やすと待ち時間が減り輸送力が上がる一方、車両運行費が増えます。
      新しい系統は下部ドックの <b>🚃 系統（8）</b> で駅を順にクリックして作成します。</p>
      ${unserved.length ? `<p class="warn-badge">⚠ 系統が走っていない駅が ${unserved.length} 駅あります（${unserved.slice(0, 4).map((n) => esc(n.name)).join('・')}${unserved.length > 4 ? '…' : ''}） <button type="button" class="mini-btn" data-auto-lines="1">自動で系統を設定</button></p>` : ''}`;
    if (!all.length) return `${head}<p class="muted small">運行系統がありません。駅を2つ以上置いて線路でつなぎ、系統を作ると列車が走り始めます。</p>`;
    let total = 0;
    for (const l of all) total += l.profit;
    const maxAbs = Math.max(1, ...all.map((l) => Math.abs(l.profit)));
    const sorted = [...all].sort((a, b) => b.profit - a.profit);
    // 行内の数値入力（1刻みで細かく設定）
    const num = (l, key, val, min, max, step, title) => `<input type="number" class="line-num" data-line-param="${key}" data-line-id="${esc(l.lineId)}" value="${val}" min="${min}" max="${max}" step="${step}" title="${title}">`;
    const groups = summarizeGroups(all, game.world.transit);
    const groupBox = groups.length ? `<div class="admin-table-wrap"><table class="admin-table line-table group-table">
        <thead><tr><th>系統グループ</th><th>系統</th><th title="グループのラッシュ時の本数の合計">本数計</th><th>利用者</th><th>最大混雑</th><th title="共通の駅での発車間隔のそろい具合（100%＝等間隔）">等間隔度</th><th>営業損益</th></tr></thead>
        <tbody>${groups.map((g) => `<tr><td><b>${esc(g.name)}</b></td><td>${g.rows.map((r) => `<span class="line-swatch" style="background:${r.color}" title="${esc(r.name)}"></span>`).join('')} ${g.rows.length}</td>
          <td>${g.tph}本/時</td><td>${formatPeople(g.riders)}/日</td><td>${pct(g.maxCong)}</td>
          <td class="${g.headway.evenness < 0.5 ? 'minus' : 'plus'}" title="${g.headway.stationId ? `${esc(game.world.graph.getNode(g.headway.stationId)?.name || '')}で最大${Math.round(g.headway.maxGap)}分あく` : ''}">${Math.round(g.headway.evenness * 100)}%</td>
          <td class="${g.profit < 0 ? 'minus' : 'plus'}">${g.profit >= 0 ? '+' : ''}${formatYen(g.profit)}</td></tr>`).join('')}</tbody></table></div>
        <p class="muted small" style="margin:4px 0 10px">グループは系統の編集で設定します。「🕒 等間隔に揃える」で発車時刻のずらしを自動で調整できます。</p>` : '';
    const fr = game.stats?.freight;
    const freightBox = fr && fr.total > 0 ? `<p class="muted small" style="margin:6px 0">🚛 貨物 ${Math.round(fr.total).toLocaleString()} 台/日（トラック換算）のうち <b>${pct(fr.share)}</b> を貨物列車で輸送${fr.lines ? '' : '。貨物ホームのある駅どうしを「コンテナ貨物列車」の系統で結ぶと、トラックを鉄道に移せます'}</p>` : '';
    const pk = game.stats?.parking;
    const pkNode = pk?.worstId ? game.world.graph.getNode(pk.worstId) : null;
    const parkBox = pk && pk.short > 0 ? `<p class="muted small" style="margin:6px 0">🅿️ 駐車場が足りない拠点が ${pk.short} か所あります（最大 ${pk.worstRatio.toFixed(1)} 倍${pkNode?.name ? `：${esc(pkNode.name)}付近` : ''}）。車で来にくいぶん鉄道・バスが選ばれています。立体駐車場（建物「商業・観光」）で車を呼び込むか、地区の駐車料金でさらに鉄道へ誘導できます。オーバーレイ「駐車」で分布が分かります。</p>` : '';
    return `${head}${renderFareSystem(game)}${freightBox}${parkBox}${groupBox}
      <p class="muted small" style="margin:0 0 8px">系統の営業損益 合計 <b class="${total < 0 ? 'minus' : 'plus'}">${total >= 0 ? '+' : ''}${formatYen(total)}</b>／年（運賃 − 駅・車両運行費 − 線路維持費の按分）</p>
      <div class="admin-table-wrap"><table class="admin-table line-table">
        <thead><tr><th>系統</th><th>延長・駅</th><th title="ラッシュ時（7〜9時・17〜19時）の本数">ラッシュ</th><th title="日中・夜間の本数">日中</th><th title="運賃体系に対する割増・割引（標準＝100%）">割増%</th><th>両数</th><th>利用者</th><th>混雑</th><th>営業損益</th><th></th></tr></thead>
        <tbody>${sorted.map((l) => {
          const w = Math.round((Math.abs(l.profit) / maxAbs) * 100);
          const warn = !l.valid ? '<span class="warn-badge" title="停車駅の間の線路が途切れています">⚠不通</span>'
            : l.overTph ? '<span class="warn-badge" title="線路容量を超える本数です（超えた分は運転できません）。単線なら途中に駅を置くか複線化を">⚠過密ダイヤ</span>'
            : l.maxCong > 1.2 ? '<span class="warn-badge" title="列車が満員です。本数を増やしましょう">⚠満員</span>' : '';
          return `<tr class="gov-line-row" data-jump-lon="${l.ll[0]}" data-jump-lat="${l.ll[1]}" data-jump-kind="edge" data-jump-id="${esc(l.edgeIds[0] || '')}">
            <td><span class="line-swatch" style="background:${l.color}"></span><input type="text" class="line-name-in" data-line-name="${esc(l.lineId)}" value="${esc(l.name)}" maxlength="24" title="系統名（クリックして変更・Enterで確定）"> ${l.svcType && l.svcType !== 'local' ? `<span class="exp-badge">${SERVICE_TYPES[l.svcType]?.short || '快速'}</span>` : ''}${warn}</td>
            <td>${l.lengthKm.toFixed(1)}km・${l.stations}駅${l.passed ? `<small class="muted">（${l.passed}駅通過）</small>` : ''}</td>
            <td>${num(l, 'tph', l.tph, TPH_MIN, TPH_MAX, 1, 'ラッシュ時の本数（本/時・片道）')}</td>
            <td>${num(l, 'tphOff', l.tphOff ?? l.tph, TPH_MIN, TPH_MAX, 1, '日中・夜間の本数（本/時・片道）')}</td>
            <td>${num(l, 'fare', Math.round(l.fare * 100), FARE_MIN * 100, FARE_MAX * 100, 5, '割増・割引（運賃体系の運賃に掛ける。標準＝100%）')}</td>
            <td>${num(l, 'cars', Math.max(1, Math.round(stockOfRow(l).baseCars * l.consist)), 1, stockOfRow(l).maxCars, 1, `編成両数（${stockOfRow(l).name}・最大${stockOfRow(l).maxCars}）`)}</td>
            ${l.mode === 'freight' ? `<td title="貨物（トラック換算 1台＝10t）／輸送力">🚛 ${l.freightVol.toLocaleString()}台/日</td><td>${pct(l.freightCap ? l.freightVol / l.freightCap : 0)}</td>` : `<td>${formatPeople(l.riders)}/日</td>
            <td>${pct(l.maxCong)}</td>`}
            <td class="pl-cell"><i class="${l.profit < 0 ? 'neg' : 'pos'}" style="width:${w}%"></i><span class="${l.profit < 0 ? 'minus' : 'plus'}">${l.profit >= 0 ? '+' : ''}${formatYen(l.profit)}</span></td>
            <td><button type="button" class="mini-btn" data-edit-line="${esc(l.lineId)}">編集</button> <button type="button" class="mini-btn" data-del-line="${esc(l.lineId)}" title="廃止">✕</button></td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
  }

  function renderLines(game) {
    if (lineFilter === 'rail' && game.world.transit) {
      const filterBtns = `<div class="seg gov-seg">
        <button type="button" data-line-filter="rail" class="on">鉄道系統</button>
        <button type="button" data-line-filter="road">有料道路</button></div>`;
      return filterBtns + renderTransitLines(game);
    }
    const lines = (game.lines || []).filter((l) => (lineFilter === 'rail' ? l.mode === 'rail' : l.mode === 'road'));
    const sorted = [...lines].sort((a, b) => b.profit - a.profit);
    let total = 0;
    for (const l of lines) total += l.profit;
    const filterBtns = `<div class="seg gov-seg">
      <button type="button" data-line-filter="rail" class="${lineFilter === 'rail' ? 'on' : ''}">鉄道</button>
      <button type="button" data-line-filter="road" class="${lineFilter === 'road' ? 'on' : ''}">有料道路</button></div>`;
    if (!sorted.length) {
      return `${filterBtns}<p class="muted small" style="margin-top:12px">${lineFilter === 'rail' ? '鉄道路線がありません。駅を2つ以上置いて鉄道を開業すると、運賃収入と路線ごとの損益が表示されます。' : '高速道路・バイパス（有料）がありません。'}</p>`;
    }
    const maxAbs = Math.max(1, ...sorted.map((l) => Math.abs(l.profit)));
    return `${filterBtns}
      <p class="muted small" style="margin:10px 0">合計 営業損益 <b class="${total < 0 ? 'minus' : 'plus'}">${total >= 0 ? '+' : ''}${formatYen(total)}</b>／年（運賃 − 運行費 − 維持費）。行をクリックで地図へ移動。</p>
      <div class="admin-table-wrap"><table class="admin-table line-table">
        <thead><tr><th>路線区間</th><th>延長</th><th>平均断面</th><th>収入</th><th>営業損益</th></tr></thead>
        <tbody>${sorted.map((l) => {
          const w = Math.round((Math.abs(l.profit) / maxAbs) * 100);
          return `<tr data-jump-lon="${l.ll[0]}" data-jump-lat="${l.ll[1]}" data-jump-kind="edge" data-jump-id="${esc(l.id)}">
            <td><span class="line-swatch" style="background:${INFRA_EDGES[l.kind]?.color || '#888'}"></span><b>${esc(l.name)}</b></td>
            <td>${l.lengthKm.toFixed(1)}km</td>
            <td>${formatPeople(l.avgFlow)}/日</td>
            <td>${formatYen(l.revenue)}</td>
            <td class="pl-cell"><i class="${l.profit < 0 ? 'neg' : 'pos'}" style="width:${w}%"></i><span class="${l.profit < 0 ? 'minus' : 'plus'}">${l.profit >= 0 ? '+' : ''}${formatYen(l.profit)}</span></td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
  }

  function renderGoals(game) {
    const s = game.stats;
    const cur = currentMilestone(game);
    const next = nextMilestone(game);
    const diff = difficultyOf(game);
    const progress = next ? Math.min(1, Math.max(0, (s.pop - cur.pop) / (next.pop - cur.pop))) : 1;
    const msList = MILESTONES.map((m, i) => {
      const done = i <= (game.milestoneIdx || 0);
      const unlocks = diff.unlocks && m.unlocks?.length
        ? m.unlocks.map((k) => INFRA_EDGES[k]?.short || INFRA_EDGES[k]?.name || ({ airport: '空港', shinkansen_station: '新幹線駅' })[k] || k).join('・')
        : '';
      return `<li class="${done ? 'done' : ''}">
        <span class="ms-ico">${m.icon}</span>
        <span class="ms-body"><b>${esc(m.title)}</b><small>人口 ${formatPeople(m.pop)}${m.reward ? `・補助金 ${formatYen(m.reward * diff.rewardMult)}` : ''}${unlocks ? `・🔓 ${esc(unlocks)}` : ''}</small></span>
        <span class="ms-state">${done ? '✅' : '🔒'}</span>
      </li>`;
    }).join('');
    const got = game.achievements || {};
    const achCount = ACHIEVEMENTS.filter((a) => got[a.id] != null).length;
    const achGrid = ACHIEVEMENTS.map((a) => {
      const done = got[a.id] != null;
      return `<div class="ach ${done ? 'done' : ''}" title="${esc(a.desc)}">
        <span class="ach-ico">${a.icon}</span>
        <b>${esc(a.title)}</b>
        <small>${esc(a.desc)}</small>
        <em>${done ? '達成済み' : `報酬 ${formatYen(a.reward * diff.rewardMult)}`}</em>
      </div>`;
    }).join('');
    return `<div class="goal-hero">
        <span class="goal-ico">${cur.icon}</span>
        <div class="goal-main">
          <div class="goal-title">現在の称号：<b>${esc(cur.title)}</b></div>
          ${next ? `<div class="goal-bar"><i style="width:${(progress * 100).toFixed(1)}%"></i></div>
          <div class="muted small">次の称号「${esc(next.title)}」まで あと ${formatPeople(Math.max(0, next.pop - s.pop))}（人口 ${formatPeople(s.pop)} / ${formatPeople(next.pop)}）</div>`
          : '<div class="muted small">最高位の称号に到達しました！</div>'}
        </div>
      </div>
      <div class="dash-grid">
        <section class="dash-box">
          <h3>称号と解放</h3>
          ${diff.unlocks ? '' : '<p class="muted small">「やさしい」では全施設が最初から解放されています。</p>'}
          <ol class="ms-list">${msList}</ol>
        </section>
        <section class="dash-box">
          <h3>実績（${achCount} / ${ACHIEVEMENTS.length}）</h3>
          <div class="ach-grid">${achGrid}</div>
        </section>
      </div>`;
  }

  function renderHappy(game) {
    const sat = game.satisfaction || { overall: 0, parts: {} };
    const bars = HAPPY_PARTS.map((p) => {
      const v = sat.parts?.[p.id] ?? 0;
      return `<div class="hp-row" title="${esc(p.tip)}">
        <span>${p.label}</span>
        <div class="hp-bar"><i style="width:${pct(v)};background:${v >= 0.7 ? '#16a34a' : v >= 0.5 ? '#eab308' : '#ef4444'}"></i></div>
        <b>${pct(v)}</b>
      </div>`;
    }).join('');
    // 不満の大きい地区（人口のある 250m セル）
    const worst = [...game.world.mesh.cells.values()]
      .filter((c) => c.pop >= 150 && c.happyParts)
      .sort((a, b) => a.happy - b.happy)
      .slice(0, 6);
    const worstPart = (c) => {
      let k = 'commute', v = 2;
      for (const p of HAPPY_PARTS) {
        const x = c.happyParts[p.id];
        if (x != null && x < v) { v = x; k = p.id; }
      }
      return HAPPY_PARTS.find((p) => p.id === k)?.label || '';
    };
    const advice = HAPPY_PARTS
      .filter((p) => (sat.parts?.[p.id] ?? 1) < 0.55)
      .map((p) => `<li><b>${p.label}</b>：${esc(p.tip)}</li>`).join('');
    return `<div class="goal-hero">
        <span class="goal-ico">${happyFace(sat.overall)}</span>
        <div class="goal-main">
          <div class="goal-title">住民満足度 <b>${pct(sat.overall)}</b></div>
          <div class="muted small">満足度が高いほど転入が増え、住宅地が育ちやすくなります。60%を下回ると転出超過に傾きます。</div>
        </div>
      </div>
      <div class="dash-grid">
        <section class="dash-box"><h3>満足度の内訳（人口加重）</h3>${bars}
          ${advice ? `<h4 class="subh">改善のヒント</h4><ul class="advice">${advice}</ul>` : ''}
        </section>
        <section class="dash-box"><h3>不満の大きい地区</h3>
          ${worst.length ? `<ol class="rank">${worst.map((c) => `<li data-jump-lon="${c.ll[0]}" data-jump-lat="${c.ll[1]}" data-jump-kind="cell" data-jump-id="${esc(c.key)}">
            <span>${esc(((a) => a.district || a.muniShort)(c._admin || resolveAdminAt(c.ll[0], c.ll[1])))}（${esc(worstPart(c))}）</span><b>${pct(c.happy)}</b></li>`).join('')}</ol>`
            : '<p class="muted small">住民がまだいません。</p>'}
          <p class="muted small">GIS オーバーレイ「満足度」で地図上でも確認できます。</p>
        </section>
        ${renderServices(game)}
        ${renderDemographics(game)}
        ${renderUtilities(game)}
        ${renderBuildingLevels(game)}
      </div>`;
  }

  // 公共サービスの充足状況（種類ごとのカバー人口・施設数・定員超過）
  function renderServices(game) {
    const sv = game.world.services;
    if (!sv) return '';
    const rows = SERVICE_IDS.map((k) => {
      const s = sv[k];
      const t = PUBLIC_SERVICES[k];
      const v = s.share || 0;
      return `<div class="hp-row" title="${t.name}：施設 ${s.facilities} か所・定員 ${formatPeople(s.capacity)}${s.overloaded ? `・定員超過 ${s.overloaded} か所` : ''}">
        <span>${t.icon} ${t.name}</span>
        <div class="hp-bar"><i style="width:${pct(v)};background:${v >= 0.7 ? '#16a34a' : v >= 0.4 ? '#eab308' : '#ef4444'}"></i></div>
        <b>${pct(v)}</b>
      </div>`;
    }).join('');
    const short = SERVICE_IDS.filter((k) => (sv[k].share || 0) < 0.4 && sv[k].pop > 2000);
    const over = SERVICE_IDS.filter((k) => sv[k].overloaded > 0);
    return `<section class="dash-box"><h3>公共サービスのカバー率（人口加重）</h3>${rows}
      ${short.length ? `<p class="warn-box">${short.map((k) => PUBLIC_SERVICES[k].name).join('・')}が足りません。カバーされない地区は高密度化が止まり、満足度も下がります（建物ツール「🏥 公共サービス」）。</p>` : ''}
      ${over.length ? `<p class="muted small">定員を超えている施設：${over.map((k) => `${PUBLIC_SERVICES[k].name} ${sv[k].overloaded}か所`).join('・')}</p>` : ''}
      <p class="muted small">到達圏は道路網上の所要時間で決まり、渋滞すると縮みます。オーバーレイ「サービス」で地図上の不足地区が分かります。</p></section>`;
  }

  function renderDistricts(game) {
    const ds = game.world.districts;
    const list = ds ? ds.all() : [];
    const intro = `<p class="muted small">ゾーニングツールの「＋新しい地区」カードで地区を作り、ドラッグで 250m メッシュを塗ります。地区ごとに税率・高さ制限・大型車通行禁止・駐車料金・公害規制を設定できます。</p>`;
    if (!list.length) return `<section class="dash-box"><h3>地区</h3>${intro}<p class="muted">まだ地区がありません。</p></section>`;
    const st = districtStats(ds, game.world.mesh);
    const rows = list.map((d) => {
      const s = st.get(d.id);
      const ctrl = Object.entries(DISTRICT_POLICIES).map(([k, def]) => def.bool
        ? `<label class="dist-pol" title="${esc(def.desc)}"><input type="checkbox" data-district-policy="${k}" data-district-id="${d.id}"${d.policy[k] ? ' checked' : ''}> ${def.name}</label>`
        : `<label class="dist-pol" title="${esc(def.desc)}">${def.name} <input type="number" min="${def.min}" max="${def.max}" step="${def.step}" value="${d.policy[k]}" data-district-policy="${k}" data-district-id="${d.id}"> ${def.unit}</label>`).join('');
      return `<div class="dist-row" style="border-left:5px solid ${esc(d.color)}">
        <div class="dist-head">
          <input type="color" value="${esc(d.color)}" data-district-color="${d.id}" title="色">
          <input type="text" class="dist-name" maxlength="24" value="${esc(d.name)}" data-district-name="${d.id}">
          <button type="button" class="mini-btn" data-district-focus="${d.id}" title="地図で見る">📍</button>
          <button type="button" class="mini-btn" data-district-del="${d.id}" title="地区を解除（ゾーンは残ります）">解除</button>
        </div>
        <div class="dist-stats muted small">${s.cells} メッシュ（${(s.cells * 0.0625).toFixed(2)} km²）・人口 ${formatPeople(s.pop)}・従業者 ${formatPeople(s.jobs)}${s.happy != null ? `・満足度 ${pct(s.happy)}` : ''}${s.svc != null ? `・サービス ${pct(s.svc)}` : ''}・平均地価 ${(s.landValue / 10000).toFixed(1)}万円/m²</div>
        <div class="dist-pols">${ctrl}</div>
      </div>`;
    }).join('');
    return `<section class="dash-box"><h3>地区とポリシー</h3>${intro}${rows}</section>`;
  }

  function renderBuildingLevels(game) {
    const b = game.stats?.buildings;
    if (!b || !b.cells) return '';
    const max = Math.max(1, ...b.levels);
    const bars = b.levels.map((n, i) => `<div class="hp-row"><span>Lv${i + 1} ${'★'.repeat(i + 1)}</span><div class="hp-bar"><i style="width:${(n / max) * 100}%;background:#0e7490"></i></div><b>${n}</b></div>`).join('');
    const bad = b.warn + b.vacant + b.abandoned;
    return `<section class="dash-box"><h3>建物のレベルと衰退（平均 Lv${b.avgLevel.toFixed(1)}）</h3>${bars}
      ${bad ? `<p class="warn-box">⚠️ 高家賃の警告 ${b.warn}・🏚️ 空き家 ${b.vacant}・💀 廃墟 ${b.abandoned} メッシュ。原因は${b.cause.tax >= b.cause.svc ? '税率の高さ（12% を超えると衰退が進む）' : '公共サービスの不足（施設の定員超過・到達圏外）'}です。</p>` : ''}
      <p class="muted small">地価・公共サービス・教育が揃うと段階が上がり、税収も増えます（Lv5 は Lv1 の約 1.2 倍）。税率が高すぎる、または高密度なのにサービスが足りないと「高家賃の警告 → 空き家（入居 6 割）→ 廃墟（無人）」と進みます。オーバーレイ「建物Lv」で確認できます。</p></section>`;
  }

  function renderUtilities(game) {
    const u = game.world.utilities;
    if (!u) return '';
    const rows = UTILITY_IDS.map((k) => {
      const x = u[k];
      const t = UTILITY_TYPES[k];
      const use = x.supply + x.imported > 0 ? x.demand / (x.supply + x.imported) : 0;
      return `<div class="hp-row" title="${t.name}：供給 ${t.fmt(x.supply)}（うち基礎供給 ${t.fmt(x.base)}・施設 ${x.facilities} か所）${x.imported ? `・域外購入 ${t.fmt(x.imported)}` : ''}／需要 ${t.fmt(x.demand)}">
        <span>${t.icon} ${t.name}</span>
        <div class="hp-bar"><i style="width:${pct(Math.min(1, use))};background:${x.ratio < 0.999 ? '#ef4444' : use > 0.85 ? '#eab308' : '#16a34a'}"></i></div>
        <b>${t.fmt(x.demand)} / ${t.fmt(x.supply + x.imported)}</b>
      </div>`;
    }).join('');
    const areaHtml = u.regional && u.byArea
      ? (() => {
          const active = Object.values(u.byArea).filter((a) => a.active);
          if (!active.length) return '';
          return `<div class="muted small" style="margin-top:6px;line-height:1.7">エリア別充足率（電力は全国連系で余剰の35%まで融通）：<br>${active.map((a) => {
            const bad = a.short.length > 0;
            const detail = bad ? `（${a.short.map((k) => UTILITY_TYPES[k].icon).join('')}不足 ${pct(a.ratio)}）` : '✓';
            return `<span style="display:inline-block;margin:2px 4px 0 0;padding:1px 6px;border-radius:999px;background:${bad ? '#fee2e2;color:#b91c1c' : '#ecfdf5;color:#047857'}">${a.name} ${detail}</span>`;
          }).join('')}</div>`;
        })()
      : '';
    return `<section class="dash-box"><h3>ライフラインの需給（需要／供給）</h3>${rows}${areaHtml}
      ${u.short.length ? `<p class="warn-box">${u.short.map((k) => UTILITY_TYPES[k].name).join('・')}が不足しています（充足率 ${pct(u.ratio)}）。新しい開発が${u.growthMult <= 0 ? '止まっています' : `${pct(1 - u.growthMult)}遅れています`}。建物ツール「🔌 ライフライン」で施設を建てるか、${u.short.includes('power') ? '都市政策「電力の域外購入」で補ってください。' : '施設を増やしてください。'}</p>` : ''}
      ${u.importCost ? `<p class="muted small">域外からの電力購入：${UTILITY_TYPES.power.fmt(u.power.imported)}（年 ${formatYen(u.importCost)}）</p>` : ''}
      <p class="muted small">${u.regional ? '全国モードでは北海道〜沖縄の10エリア別に需給を判定します（電力のみ広域連系あり）。' : '送電線・配管は敷かず、地域全体の供給量で判定します。施設がなくても県・隣町から少しだけ融通されます（約 4 万人分）。'}</p></section>`;
  }

  // 市民の属性（D4）：年齢構成と大卒率
  function renderDemographics(game) {
    const d = game.world.demographics;
    if (!d || d.pop <= 0) return '';
    const seg = (w, color, label) => `<i style="width:${pct(w)};background:${color}" title="${label} ${pct(w)}"></i>`;
    const hints = [];
    if (d.elderlyShare >= 0.3) hints.push(`高齢化が進んでいます（高齢者 ${pct(d.elderlyShare)}）。医療の需要が増えるので病院・診療所の定員に注意しましょう。新しい住宅地を開くと若い世帯が入居します。`);
    if (d.collegeShare < 0.25) hints.push(`大卒率が低め（${pct(d.collegeShare)}）でオフィスが集まりにくくなっています。高校・大学を建てて教育のカバー率を上げましょう。`);
    return `<section class="dash-box"><h3>👪 市民の属性</h3>
      <div class="demo-bar">${seg(d.childShare, '#f59e0b', '子ども（0〜14歳）')}${seg(d.workingShare, '#2563eb', '生産年齢（15〜64歳）')}${seg(d.elderlyShare, '#94a3b8', '高齢者（65歳〜）')}</div>
      <div class="demo-legend"><span><i style="background:#f59e0b"></i>子ども ${pct(d.childShare)}（${formatPeople(d.child)}）</span><span><i style="background:#2563eb"></i>生産年齢 ${pct(d.workingShare)}（${formatPeople(d.working)}）</span><span><i style="background:#94a3b8"></i>高齢者 ${pct(d.elderlyShare)}（${formatPeople(d.elderly)}）</span></div>
      <dl class="kv"><dt>大卒率（生産年齢）</dt><dd>${pct(d.collegeShare)}${d.hasUniversity ? '（🎓 大学あり）' : ''}</dd>
      <dt>働き手（労働力）</dt><dd>${formatPeople(Math.round(d.workforce))}</dd>
      <dt>オフィス需要の倍率</dt><dd>×${d.officeMult.toFixed(2)}</dd>
      <dt>平均の居住年数</dt><dd>${d.avgResYears.toFixed(1)}年</dd></dl>
      ${hints.length ? `<p class="warn-box">${hints.join('<br>')}</p>` : ''}
      <p class="muted small">街区は年月とともに高齢化し、新しく入居する世帯は若い世代です。子どもが多いと教育、高齢者が多いと医療の需要が増えます。教育のカバー率と大学で大卒率が上がり、オフィスの立地需要が増えます。</p></section>`;
  }

  // 産業チェーン（D3）：原料 → 加工 → 移出
  function renderIndustry(game) {
    const ch = game.world.industryChain;
    const R = getRegion(game.regionId);
    if (!ch) return '<p class="muted">まだ集計されていません（時間を進めてください）。</p>';
    const t = (x) => `${Math.round(x).toLocaleString()}t`;
    const rawRows = RAW_IDS.map((id) => {
      const it = RAW_ITEMS[id];
      const g = GOODS[it.goes];
      const has = ch.raw[id] > 0.05;
      return `<div class="hp-row" title="${it.name}：${t(ch.raw[id])}/日のうち ${pct(ch.procShare[id])} を${R.inside}の${g.name}工場で加工">
        <span>${it.icon} ${it.name} ${t(ch.raw[id])}</span>
        <div class="hp-bar"><i style="width:${has ? pct(ch.procShare[id]) : '0%'};background:#16a34a"></i></div>
        <b>${has ? pct(ch.procShare[id]) : '—'}</b></div>`;
    }).join('');
    const goodsRows = GOODS_IDS.map((id) => {
      const g = GOODS[id];
      const u = ch.util[id];
      return `<div class="hp-row" title="${g.name}：加工能力 ${t(ch.cap[id])}/日・原料 ${t(ch.input[id])}/日${ch.imports[id] > 0 ? `・不足分 ${t(ch.imports[id])}/日は${R.outside}から仕入れ` : ''}">
        <span>${g.icon} ${g.name} ${t(ch.cap[id])}</span>
        <div class="hp-bar"><i style="width:${pct(Math.min(1, u))};background:${u < 0.5 ? '#eab308' : '#2563eb'}"></i></div>
        <b>${ch.cap[id] > 0 ? pct(u) : '—'}</b></div>`;
    }).join('');
    const hints = [];
    if (ch.cap.food + ch.cap.wood <= 0) hints.push(`工業地域がまだないため、原料はすべて加工されずに${R.outside}へ出ています。工業地域を指定すると${R.inside}で加工され、農林水産業の手取りが上がります。`);
    else {
      if (ch.util.food < 0.6) hints.push(`食品工場の原料が足りません（稼働 ${pct(ch.util.food)}）。平坦な土地・水辺に「調整/農」を指定して畑作・酪農・漁業を育てるか、港を整備しましょう。`);
      if (ch.share.food < 0.6 && ch.input.food > 0) hints.push(`農水産物の ${pct(1 - ch.share.food)} が加工されずに${R.outside}へ出ています。準工業地域（食品加工が得意）を増やしましょう。`);
      if (ch.cap.wood > 0 && ch.util.wood < 0.6) hints.push(`製材・製紙工場の木材が足りません（稼働 ${pct(ch.util.wood)}）。斜面に「調整/農」を指定すると林業が育ちます。`);
      if (ch.input.wood > 0 && ch.share.wood < 0.6) hints.push('木材の多くが加工されずに出ています。工業専用地域（製材・製紙が得意）を増やしましょう。');
    }
    return `<section class="dash-box"><h3>🌾 原料の産出（t/日）と${R.inside}で加工される割合</h3>${rawRows}
      <p class="muted small">「調整/農」のセルの地形で原料が決まります：平坦＝畑作・米、なだらか＝酪農、急斜面＝林業、水辺＝漁業。港 ${ch.ports} か所の水揚げも水産に入ります。</p></section>
      <section class="dash-box"><h3>🏭 工場の加工能力（t/日）と稼働率</h3>${goodsRows}
      <p class="muted small">準工業地域は食品加工 75%・製材 25%、工業専用地域は食品 45%・製材・製紙 55% の割合で加工能力を持ちます。稼働率が高いほど工業の生産性（GDP）と成長が上がり（最大 +15%）、${R.inside}で加工される割合が高いほど農林水産業の生産性と成長が上がります（最大 +10%）。</p></section>
      <section class="dash-box"><h3>🚢 消費と移出（1日）</h3>
      <dl class="kv"><dt>${R.inside}の食品消費</dt><dd>${t(ch.localFood)}</dd>
      <dt>加工品の移出</dt><dd>${GOODS.food.icon} ${t(ch.exports.food)} ・ ${GOODS.wood.icon} ${t(ch.exports.wood)}</dd>
      <dt>未加工の原料の移出</dt><dd>${t(ch.exports.raw)}</dd>
      <dt>原料の${R.outside}からの仕入れ</dt><dd>${t(ch.imports.food + ch.imports.wood)}</dd>
      <dt>原料の価値（年）</dt><dd>${formatYen(ch.rawValueYear)}</dd>
      <dt>${R.inside}加工による付加価値（年）</dt><dd>${formatYen(ch.addedValueYear)}</dd>
      <dt>チェーンの貨物（1日）</dt><dd>${t(ch.freightT)}（トラック ${Math.round(ch.freightT / 10).toLocaleString()} 台分）</dd></dl>
      ${hints.length ? `<p class="warn-box">${hints.join('<br>')}</p>` : '<p class="muted small">原料と加工能力のつり合いがとれています。</p>'}</section>`;
  }

  // 描き直しの入れ子（innerHTML でフォーカス中の入力欄が消える → blur → change → render）を防ぐ
  let rendering = false;
  function render() {
    if (!open) return;
    if (rendering) { setTimeout(render, 0); return; }
    rendering = true;
    try { renderNow(); } finally { rendering = false; }
  }
  function renderNow() {
    const game = getGame();
    if (!game?.stats) return;
    let body = '';
    if (tab === 'finance') body = renderFinance(game);
    else if (tab === 'lines') body = renderLines(game);
    else if (tab === 'goals') body = renderGoals(game);
    else if (tab === 'districts') body = renderDistricts(game);
    else if (tab === 'industry') body = renderIndustry(game);
    else body = renderHappy(game);
    containerEl.innerHTML = `<div class="dash-card">
      <div class="dash-head">
        <div><h2>経営パネル</h2><p class="muted small">財政・税率・地方債・運行系統・称号と実績・住民満足度</p></div>
        <button class="dash-close" data-close-gov="1" title="閉じる（F / Esc）">✕</button>
      </div>
      <div class="gov-tabs">${TABS.map((t) => `<button type="button" data-gov-tab="${t.id}" class="${t.id === tab ? 'on' : ''}">${t.label}</button>`).join('')}</div>
      ${body}
    </div>`;
  }

  return { isOpen: () => open, setOpen, toggle: () => setOpen(!open), render };
}
