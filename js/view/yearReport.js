// 年度末レポートのカード表示
import { buildYearReport } from '../sim/yearReport.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createYearReport({ rootEl, getGame, startYear, formatYen, formatPeople }) {
  let timer = 0;

  function hide() {
    if (timer) clearTimeout(timer);
    timer = 0;
    rootEl.classList.remove('show');
    setTimeout(() => { if (!rootEl.classList.contains('show')) rootEl.hidden = true; }, 260);
  }

  function show(rep) {
    const pct = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
    rootEl.innerHTML = `<div class="yr-card">
      <div class="yr-head">
        <div><small>年度末レポート</small><b>${rep.year}年度</b></div>
        <div class="yr-grade g-${rep.grade.g}"><span>${rep.grade.g}</span><small>${esc(rep.grade.label)}</small></div>
        <button type="button" class="yr-x" data-yr-close="1">✕</button>
      </div>
      <div class="yr-kpis">
        <div><span>人口</span><b>${formatPeople(rep.pop)}</b><small class="${rep.popGrowth < 0 ? 'minus' : 'plus'}">${pct(rep.popGrowth)}</small></div>
        <div><span>年間収支</span><b class="${rep.netIncome < 0 ? 'minus' : ''}">${formatYen(rep.netIncome)}</b><small>資金 ${rep.moneyDelta >= 0 ? '+' : ''}${formatYen(rep.moneyDelta)}</small></div>
        <div><span>満足度</span><b>${Math.round(rep.happy * 100)}%</b><small>鉄道分担 ${Math.round(rep.railShare * 100)}%</small></div>
      </div>
      ${rep.best ? `<div class="yr-line">🏆 稼ぎ頭 <i style="background:${rep.best.color}"></i><b>${esc(rep.best.name)}</b> ${formatYen(rep.best.profit)}・${formatPeople(rep.best.riders)}/日</div>` : ''}
      <div class="yr-hints"><small>次の一手</small>${rep.hints.map((h) => `<p>${esc(h)}</p>`).join('')}</div>
    </div>`;
    rootEl.hidden = false;
    requestAnimationFrame(() => rootEl.classList.add('show'));
    if (timer) clearTimeout(timer);
    timer = setTimeout(hide, 18000);
  }

  rootEl.addEventListener('click', (e) => { if (e.target.closest('[data-yr-close]')) hide(); });
  rootEl.addEventListener('pointerenter', () => { if (timer) { clearTimeout(timer); timer = 0; } });
  rootEl.addEventListener('pointerleave', () => { if (!rootEl.hidden && !timer) timer = setTimeout(hide, 6000); });

  // 毎月呼ぶ。年が明けた月にだけレポートを出す
  function onMonth() {
    const game = getGame();
    if (!game || game.monthIndex < 12 || game.monthIndex % 12 !== 0) return null;
    const rep = buildYearReport(game, { startYear });
    if (rep) show(rep);
    return rep;
  }

  return { onMonth, hide, showNow: () => { const g = getGame(); const r = g && buildYearReport(g, { startYear }); if (r) show(r); } };
}
