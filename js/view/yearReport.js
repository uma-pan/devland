// 都市評価の常時ミニバッジ表示（右下に小さく表示・クリック時のみ詳細を表示し、毎年の自動ポップアップは出さない）
import { buildYearReport, evaluateCityGrade } from '../sim/yearReport.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createYearReport({ rootEl, getGame, startYear, formatYen, formatPeople }) {
  let open = false;
  let lastBadgeKey = '';

  function ensureShell() {
    if (!rootEl || rootEl.firstElementChild) return;
    rootEl.innerHTML = `<div class="yr-popover" hidden></div>
      <button type="button" class="yr-pill" data-yr-toggle="1" aria-expanded="false" title="都市評価（クリックで詳細を表示）">
        <span class="yr-pill-g g-C">-</span>
        <span class="yr-pill-meta"><b>評価</b><small>--</small></span>
      </button>`;
  }

  function renderDetail() {
    if (!rootEl) return;
    const popEl = rootEl.querySelector('.yr-popover');
    if (!popEl) return;
    const game = getGame();
    const rep = game ? buildYearReport(game, { startYear }) : null;
    const ev = rep || (game ? evaluateCityGrade(game) : null);
    if (!ev) {
      popEl.hidden = true;
      return;
    }
    const pct = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
    const yearLabel = rep ? `${rep.year}年度` : `${startYear + Math.floor((game.monthIndex || 0) / 12)}年`;
    popEl.innerHTML = `<div class="yr-card">
      <div class="yr-head">
        <div><small>都市評価</small><b>${yearLabel}（${ev.score}点）</b></div>
        <div class="yr-grade g-${ev.grade.g}"><span>${ev.grade.g}</span><small>${esc(ev.grade.label)}</small></div>
        <button type="button" class="yr-x" data-yr-close="1" aria-label="閉じる">✕</button>
      </div>
      <div class="yr-kpis">
        <div><span>人口</span><b>${formatPeople(ev.pop)}</b><small class="${ev.popGrowth < 0 ? 'minus' : 'plus'}">${pct(ev.popGrowth)}</small></div>
        <div><span>年間収支</span><b class="${ev.netIncome < 0 ? 'minus' : ''}">${formatYen(ev.netIncome)}</b><small>資金 ${ev.moneyDelta >= 0 ? '+' : ''}${formatYen(ev.moneyDelta)}</small></div>
        <div><span>満足度</span><b>${Math.round(ev.happy * 100)}%</b><small>鉄道分担 ${Math.round(ev.railShare * 100)}%</small></div>
      </div>
      ${rep?.best ? `<div class="yr-line">🏆 稼ぎ頭 <i style="background:${rep.best.color}"></i><b>${esc(rep.best.name)}</b> ${formatYen(rep.best.profit)}・${formatPeople(rep.best.riders)}/日</div>` : ''}
      ${rep?.hints?.length ? `<div class="yr-hints"><small>次の一手</small>${rep.hints.map((h) => `<p>${esc(h)}</p>`).join('')}</div>` : ''}
    </div>`;
  }

  function setOpen(next) {
    open = !!next;
    if (!rootEl) return;
    ensureShell();
    const popEl = rootEl.querySelector('.yr-popover');
    const btn = rootEl.querySelector('.yr-pill');
    if (popEl) {
      if (open) renderDetail();
      popEl.hidden = !open;
    }
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    rootEl.classList.toggle('open', open);
  }

  function hide() {
    setOpen(false);
  }

  function refresh() {
    if (!rootEl) return null;
    const game = getGame();
    if (!game) {
      rootEl.hidden = true;
      return null;
    }
    const ev = evaluateCityGrade(game);
    if (!ev) return null;
    ensureShell();
    rootEl.hidden = false;
    const key = `${ev.grade.g}|${ev.grade.label}|${ev.score}`;
    if (key !== lastBadgeKey) {
      lastBadgeKey = key;
      const gEl = rootEl.querySelector('.yr-pill-g');
      const bEl = rootEl.querySelector('.yr-pill-meta b');
      const sEl = rootEl.querySelector('.yr-pill-meta small');
      if (gEl) {
        gEl.className = `yr-pill-g g-${ev.grade.g}`;
        gEl.textContent = ev.grade.g;
      }
      if (bEl) bEl.textContent = ev.grade.label;
      if (sEl) sEl.textContent = `${ev.score}点`;
    }
    if (open) renderDetail();
    return ev;
  }

  // 毎月呼ばれるが、自動ポップアップは出さず右下バッジだけ静かに更新する
  function onMonth() {
    return refresh();
  }

  if (rootEl) {
    rootEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('[data-yr-close]')) { hide(); return; }
      if (e.target.closest('[data-yr-toggle]')) { setOpen(!open); return; }
    });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      if (!open) return;
      if (rootEl?.contains(e.target)) return;
      hide();
    });
  }

  return {
    onMonth,
    refresh,
    hide,
    isOpen: () => open,
    showNow: () => { refresh(); setOpen(true); },
  };
}
