// セーブメニュー：5 つのスロット（サムネイル・日付・人口・資金）とファイルへの書き出し／読み込み
import { listSlots, writeSlotAsync, readSlotAsync, deleteSlotAsync, exportSaveText, parseSaveText, SLOT_COUNT } from '../model/saveSlots.js';
import { serializeGame } from '../model/world.js';
import { captureMapCanvas } from './share.js';
import { START_YEAR } from '../config/constants.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ymLabel = (m) => `${START_YEAR + Math.floor((m || 0) / 12)}年${((m || 0) % 12) + 1}月`;

async function makeThumb(map) {
  const raw = await captureMapCanvas(map);
  if (!raw) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = 240, h = Math.round((img.height / img.width) * w);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      try { resolve(c.toDataURL('image/jpeg', 0.7)); } catch (e) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = raw;
  });
}

export function createSaveMenu({ map, containerEl, getGame, onLoad, formatYen, formatPeople, log, storage = window.localStorage }) {
  let open = false;
  let busy = false;
  let msg = '';

  function render() {
    if (!open) { containerEl.hidden = true; return; }
    containerEl.hidden = false;
    const slots = listSlots(storage);
    const game = getGame();
    containerEl.innerHTML = `<div class="dash-card save-card">
      <div class="dash-head">
        <div><h2>💾 セーブ・ロード</h2><p class="muted small">自動保存とは別に ${SLOT_COUNT} つまで残せます（IndexedDB 圧縮保存対応）。ファイルに書き出すと別の端末へ持っていけます</p></div>
        <button class="dash-close" data-save-close="1" title="閉じる（Esc）">✕</button>
      </div>
      <div class="save-grid">${slots.map(({ slot, meta }) => `<div class="save-slot${meta ? '' : ' empty'}">
        <div class="save-thumb">${meta?.thumb ? `<img src="${meta.thumb}" alt="">` : `<span>${meta ? '🗺️' : '空き'}</span>`}</div>
        <div class="save-meta">
          <b>${meta ? esc(meta.name || `スロット ${slot}`) : `スロット ${slot}`}</b>
          ${meta ? `<small>${ymLabel(meta.monthIndex)} · 人口 ${formatPeople(meta.pop || 0)} · ${formatYen(meta.money || 0)}</small><small class="muted">${new Date(meta.savedAt).toLocaleString('ja-JP')}</small>` : '<small class="muted">まだ保存していません</small>'}
        </div>
        <div class="save-actions">
          <button type="button" class="mini-btn" data-save-slot="${slot}" ${game?.ready ? '' : 'disabled'}>${meta ? '上書き' : '保存'}</button>
          ${meta ? `<button type="button" class="mini-btn" data-load-slot="${slot}">読込</button><button type="button" class="mini-btn danger" data-del-slot="${slot}">削除</button>` : ''}
        </div>
      </div>`).join('')}</div>
      <div class="save-file">
        <button type="button" class="bond-btn" data-export="1" ${game?.ready ? '' : 'disabled'}>⬇ ファイルに書き出す<small>.json（今の状態）</small></button>
        <label class="bond-btn file-pick">⬆ ファイルから読み込む<small>書き出した .json</small><input type="file" accept=".json,application/json" data-import="1" hidden></label>
      </div>
      ${msg ? `<p class="save-msg">${esc(msg)}</p>` : ''}
    </div>`;
  }

  function setOpen(v) {
    open = v;
    msg = '';
    render();
  }

  async function saveTo(slot) {
    const game = getGame();
    if (!game?.ready || busy) return;
    busy = true;
    try {
      const thumb = await makeThumb(map);
      const prev = listSlots(storage)[slot - 1]?.meta;
      const meta = { name: prev?.name || `${ymLabel(game.monthIndex)}の街`, savedAt: Date.now(), monthIndex: game.monthIndex, pop: Math.round(game.stats?.pop || 0), money: Math.round(game.money), thumb };
      const r = await writeSlotAsync(storage, slot, serializeGame(game), meta);
      msg = r.ok ? `スロット ${slot} に保存しました${r.noThumb ? '（サムネイルなし）' : ''}` : '保存できませんでした（ブラウザの保存容量が足りません。古いスロットを削除してください）';
      log?.(msg);
    } finally {
      busy = false;
      render();
    }
  }

  async function loadFrom(data, label) {
    if (busy) return;
    busy = true;
    try {
      setOpen(false);
      const ok = await onLoad(data);
      log?.(ok ? `${label}を読み込みました` : `${label}を読み込めませんでした`);
    } finally {
      busy = false;
    }
  }

  containerEl.addEventListener('click', async (e) => {
    if (e.target === containerEl || e.target.closest('[data-save-close]')) { setOpen(false); return; }
    const s = e.target.closest('[data-save-slot]');
    if (s) { saveTo(Number(s.dataset.saveSlot)); return; }
    const l = e.target.closest('[data-load-slot]');
    if (l) {
      const slot = Number(l.dataset.loadSlot);
      const data = await readSlotAsync(storage, slot);
      if (!data) { msg = 'このスロットは読み込めません'; render(); return; }
      loadFrom(data, `スロット ${slot}`);
      return;
    }
    const d = e.target.closest('[data-del-slot]');
    if (d) {
      if (!d.dataset.armed) { d.dataset.armed = '1'; d.textContent = '本当に削除'; return; }
      await deleteSlotAsync(storage, Number(d.dataset.delSlot));
      msg = `スロット ${d.dataset.delSlot} を削除しました`;
      render();
      return;
    }
    if (e.target.closest('[data-export]')) {
      const game = getGame();
      if (!game?.ready) return;
      const txt = exportSaveText(serializeGame(game), { monthIndex: game.monthIndex, pop: Math.round(game.stats?.pop || 0) });
      const blob = new Blob([txt], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `devland-${START_YEAR + Math.floor(game.monthIndex / 12)}-${(game.monthIndex % 12) + 1}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      msg = 'ファイルに書き出しました';
      render();
    }
  });
  containerEl.addEventListener('change', async (e) => {
    const inp = e.target.closest('[data-import]');
    if (!inp || !inp.files?.[0]) return;
    const text = await inp.files[0].text();
    const p = parseSaveText(text);
    if (!p.ok) { msg = `読み込めません：${p.reason}`; render(); return; }
    loadFrom(p.data, 'ファイル');
  });

  return { isOpen: () => open, setOpen, toggle: () => setOpen(!open), render };
}
