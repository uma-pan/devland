// 住民の声フィード（ヘッダーの 💬 ボタン）。CS2 の Chirper 風に街の反応を時系列で流す
import { generateChirps } from '../sim/chirps.js';

const MAX_ITEMS = 60;

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createChirper({ buttonEl, panelEl, getGame, startYear, onToast = () => {} }) {
  let items = [];
  let unread = 0;
  let open = false;
  let lastToastMonth = -99;

  function dateLabel(m) {
    return `${startYear + Math.floor(m / 12)}年${(m % 12) + 1}月`;
  }

  function syncButton() {
    if (!buttonEl) return;
    buttonEl.innerHTML = `💬${unread ? `<span class="chirp-badge">${unread > 9 ? '9+' : unread}</span>` : ''}`;
    buttonEl.classList.toggle('on', open);
  }

  function render() {
    if (!panelEl || !open) return;
    panelEl.innerHTML = `<div class="chirp-head"><b>💬 住民の声</b><button type="button" class="chirp-close" data-close-chirp="1">✕</button></div>
      <div class="chirp-list">${items.length ? items.map((c) => `<div class="chirp">
          <span class="chirp-av">${c.avatar}</span>
          <div class="chirp-body"><div class="chirp-meta"><b>@${esc(c.handle)}</b><small>${dateLabel(c.month)}</small></div>
          <p>${esc(c.text)}</p><small class="chirp-like">♡ ${c.likes}</small></div>
        </div>`).join('') : '<p class="muted small" style="padding:12px">まだ住民の声はありません。街が育つと住民がつぶやき始めます。</p>'}</div>`;
  }

  function setOpen(next) {
    open = !!next;
    if (panelEl) panelEl.hidden = !open;
    if (open) unread = 0;
    syncButton();
    render();
  }

  buttonEl?.addEventListener('click', () => setOpen(!open));
  panelEl?.addEventListener('click', (e) => { if (e.target.closest('[data-close-chirp]')) setOpen(false); });

  function add(list) {
    if (!list.length) return;
    items = [...list.reverse(), ...items].slice(0, MAX_ITEMS);
    if (!open) unread += list.length;
    syncButton();
    render();
    // ログへの通知は控えめに（話題性の高いものか、半年に1回まで）
    const top = list.find((c) => /^(ms:|new:|ach:)/.test(c.topic)) || list[0];
    const hot = /^(ms:|new:|ach:)/.test(top.topic);
    if (top && !open && (hot || top.month - lastToastMonth >= 6)) {
      lastToastMonth = top.month;
      onToast(`${top.avatar} @${top.handle}「${top.text}」`);
    }
  }

  function onMonth(events) {
    const game = getGame();
    if (!game?.stats) return;
    add(generateChirps(game, events));
  }

  // 系統の新設など、操作に対する即時の反応
  function push({ kind, line } = {}) {
    const game = getGame();
    if (!game) return;
    if (kind === 'line' && line) {
      if (!game._chirpState) game._chirpState = { cooldown: {}, seenLines: {} };
      game._chirpState.seenLines[line.id] = game.monthIndex || 0;
      add([{ month: game.monthIndex || 0, topic: `new:${line.id}`, handle: '時刻表マニア', avatar: '📷', text: `【速報】${line.name}が${line.tph}本/時で運行開始！ラインカラーいいね`, likes: 12 + Math.round(Math.random() * 300) }]);
    }
  }

  function reset() {
    items = [];
    unread = 0;
    syncButton();
    render();
  }

  syncButton();
  return { onMonth, push, reset, setOpen, isOpen: () => open };
}
