// 住民の声フィード（ヘッダーの 💬 ボタン）。CS2 の Chirper 風に街の反応を時系列で流す
import { generateChirps } from '../sim/chirps.js';

const MAX_ITEMS = 60;

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function createChirper({ buttonEl, panelEl, getGame, startYear }) {
  let items = [];
  let unread = 0;
  let open = false;
  // 💬 ボタンから出る吹き出し（最新のつぶやきを順番に数秒ずつ表示）
  const bubble = document.createElement('div');
  bubble.className = 'chirp-bubble';
  bubble.hidden = true;
  document.body.appendChild(bubble);
  let queue = [];
  let bubbleTimer = 0;

  function placeBubble() {
    if (!buttonEl) return;
    const r = buttonEl.getBoundingClientRect();
    const w = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - 28));
    bubble.style.width = `${w}px`;
    bubble.style.left = `${left}px`;
    bubble.style.top = `${r.bottom + 10}px`;
    bubble.style.setProperty('--tail-x', `${Math.max(14, r.left + r.width / 2 - left - 7)}px`);
  }

  function showNext() {
    bubbleTimer = 0;
    if (open || !queue.length) { bubble.classList.remove('show'); setTimeout(() => { if (!bubble.classList.contains('show')) bubble.hidden = true; }, 250); return; }
    const c = queue.shift();
    bubble.innerHTML = `<span class="chirp-av">${c.avatar}</span><div><b>@${esc(c.handle)}</b><p>${esc(c.text)}</p></div>`;
    placeBubble();
    bubble.hidden = false;
    requestAnimationFrame(() => bubble.classList.add('show'));
    bubbleTimer = setTimeout(showNext, 5200);
  }

  function enqueue(list) {
    queue.push(...list);
    if (queue.length > 3) queue = queue.slice(-3);
    if (!bubbleTimer) showNext();
  }

  bubble.addEventListener('click', () => { queue = []; setOpen(true); });
  window.addEventListener('resize', () => { if (!bubble.hidden) placeBubble(); });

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
    if (open) {
      unread = 0;
      queue = [];
      if (bubbleTimer) clearTimeout(bubbleTimer);
      showNext();
    }
    syncButton();
    render();
  }

  buttonEl?.addEventListener('click', () => setOpen(!open));
  panelEl?.addEventListener('click', (e) => { if (e.target.closest('[data-close-chirp]')) setOpen(false); });

  function add(list) {
    if (!list.length) return;
    items = [...[...list].reverse(), ...items].slice(0, MAX_ITEMS);
    if (!open) unread += list.length;
    syncButton();
    render();
    if (!open) enqueue(list);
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
      const r = (a) => a[Math.floor(Math.random() * a.length)];
      const text = r([
        `【速報】${line.name}が${line.tph}本/時で運行開始！`,
        `${line.name}できたって！さっそく乗りに行く🚃`,
        `${line.name}、${line.tph}本/時か…${line.tph >= 10 ? '多くて便利そう' : 'もうちょい増やしてほしい'}`,
        `うちの最寄りに${line.name}が来る！通勤が楽になる`,
      ]);
      add([{ month: game.monthIndex || 0, topic: `new:${line.id}`, handle: r(['時刻表マニア', '駅前の撮り鉄', '線路沿いの会社員', '乗り鉄🚃', '北口の大学生']), avatar: r(['📷', '🚃', '🧑‍💼', '🧑‍🎓']), text, likes: 12 + Math.round(Math.random() * 300) }]);
    }
  }

  function reset() {
    items = [];
    queue = [];
    unread = 0;
    syncButton();
    render();
  }

  syncButton();
  return { onMonth, push, reset, setOpen, isOpen: () => open };
}
