// 開業・称号昇格・実績達成の演出（中央バナー＋紙吹雪 / 小さめの開業トースト）
// 連続発生時はキューに積み、1件ずつ表示する

const CONFETTI_COLORS = ['#ff5c39', '#fbbf24', '#34d399', '#60a5fa', '#a78bfa', '#f472b6'];

export function createCeremonyController({ rootEl }) {
  const queue = [];
  let showing = false;
  let timer = null;

  function confetti(host, count = 46) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      p.className = 'confetti';
      p.style.left = `${Math.random() * 100}%`;
      p.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      p.style.animationDelay = `${Math.random() * 0.5}s`;
      p.style.animationDuration = `${1.6 + Math.random() * 1.4}s`;
      p.style.setProperty('--dx', `${(Math.random() - 0.5) * 180}px`);
      p.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
      frag.appendChild(p);
    }
    host.appendChild(frag);
  }

  function dismiss() {
    if (timer) { clearTimeout(timer); timer = null; }
    const cur = rootEl.querySelector('.ceremony');
    if (cur) {
      cur.classList.add('out');
      setTimeout(() => cur.remove(), 260);
    }
    showing = false;
    setTimeout(next, 280);
  }

  function next() {
    if (showing || !queue.length) return;
    showing = true;
    const it = queue.shift();
    const el = document.createElement('div');
    el.className = `ceremony ${it.big ? 'big' : 'small'}`;
    el.innerHTML = `<div class="cer-card">
        <div class="cer-ico">${it.icon || '🎉'}</div>
        <div class="cer-kicker">${it.kicker || ''}</div>
        <div class="cer-title">${it.title || ''}</div>
        ${it.sub ? `<div class="cer-sub">${it.sub}</div>` : ''}
      </div>`;
    if (it.big) confetti(el);
    el.addEventListener('click', dismiss);
    rootEl.appendChild(el);
    timer = setTimeout(dismiss, it.big ? 3800 : 2400);
  }

  function show(item) {
    // 同時多発時（16倍速など）は溜めすぎない
    if (queue.length > 6) queue.splice(0, queue.length - 6);
    queue.push(item);
    next();
  }

  return { show, dismiss };
}
