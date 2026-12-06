// チュートリアル：やることを1つずつ案内し、ゲーム状態を見て達成したら自動で次へ進む
const STORE_KEY = 'devland.tutorial.v1';

const countEdges = (g, mode) => {
  let n = 0;
  for (const e of g.edges.values()) if (e.mode === mode) n++;
  return n;
};
const countZone = (mesh, letters) => {
  let n = 0;
  for (const c of mesh.cells.values()) if (c.zone && letters.includes(c.zone[0])) n++;
  return n;
};
const countStations = (g) => {
  let n = 0;
  for (const nd of g.nodes.values()) if (nd.kind === 'station' || nd.kind === 'shinkansen_station') n++;
  return n;
};

// base: ステップ開始時の状態。check(ctx, base) が true で達成
const STEPS = [
  {
    id: 'welcome',
    icon: '🗾',
    title: 'ようこそ、devland へ',
    body: '現実の北海道の地形の上に、道路・鉄道・街をゼロからつくるゲームです。<br>まずは<b>小さな鉄道のまち</b>をつくりながら基本操作を覚えましょう。（所要5分ほど）',
    manual: true,
  },
  {
    id: 'road',
    icon: '🛣️',
    title: '幹線道路を敷く',
    body: '下のドックの <b>🛣️ 道路</b>（キー <kbd>1</kbd>）を選び、地図を<b>クリック → クリック</b>で道路を引きます。右クリック／ダブルクリックで敷設を終了。<br>港の近くの平地に、2〜3kmほど引いてみましょう。',
    target: '#dockBar [data-tool="road"]',
    base: ({ g }) => countEdges(g, 'road'),
    check: ({ g }, b) => countEdges(g, 'road') > b,
  },
  {
    id: 'zoneR',
    icon: '🏠',
    title: '住宅地を指定する',
    body: '<b>🗺️ 用途地域</b>（キー <kbd>5</kbd>）で「低層住居」などの住宅を選び、道路沿いを<b>ドラッグで塗り</b>ます。<br>道路が届く場所から家が建ち始めます。',
    target: '#dockBar [data-tool="zone"]',
    base: ({ mesh }) => countZone(mesh, 'R'),
    check: ({ mesh }, b) => countZone(mesh, 'R') >= b + 6,
  },
  {
    id: 'zoneJob',
    icon: '🏢',
    title: '働く場所をつくる',
    body: '住民には職場が必要です。住宅から<b>少し離れた場所</b>に「商業」や「オフィス」を塗りましょう（キー <kbd>C</kbd> / <kbd>O</kbd> で切替）。<br>住宅と職場が離れているほど、あとで鉄道が活躍します。',
    target: '#dockBar [data-tool="zone"]',
    base: ({ mesh }) => countZone(mesh, 'CO'),
    check: ({ mesh }, b) => countZone(mesh, 'CO') >= b + 4,
  },
  {
    id: 'rail',
    icon: '🚆',
    title: '鉄道を敷く',
    body: '<b>🚆 鉄道</b>（キー <kbd>2</kbd>）で、<b>住宅地と職場を結ぶ</b>線路を引きます。カーブが急だと速度が落ちるので、なめらかに引くのがコツです。',
    target: '#dockBar [data-tool="rail"]',
    base: ({ g }) => countEdges(g, 'rail'),
    check: ({ g }, b) => countEdges(g, 'rail') > b,
  },
  {
    id: 'stations',
    icon: '🚉',
    title: '駅を2つ置く',
    body: '<b>🚉 駅・IC</b>（キー <kbd>3</kbd>）で「鉄道駅」を選び、線路の上をクリックして駅を置きます。<br><b>住宅地側と職場側に1つずつ</b>置きましょう。',
    target: '#dockBar [data-tool="facility"]',
    check: ({ g }) => countStations(g) >= 2,
  },
  {
    id: 'line',
    icon: '🚃',
    title: '運行系統を確認する',
    body: '線路を敷いただけでは列車は走りません。走らせるのは<b>運行系統</b>です（駅を置くと自動で1本できています）。<br><b>🚃 系統</b>（キー <kbd>8</kbd>）を開いて、系統の一覧を見てみましょう。',
    target: '#dockBar [data-tool="line"]',
    check: ({ tool, transit }) => tool === 'line' && transit && transit.size > 0,
  },
  {
    id: 'lineEdit',
    icon: '🎨',
    title: '系統を作る・編集する',
    body: '系統ツールでは、<b>駅を順にクリック</b> → 色・<b>本数/時</b>・運賃を選んで「✓ 運行開始」で新しい系統ができます。既存系統は一覧の「編集」から変更できます。<br>本数を増やすと待ち時間が減って便利になりますが、車両費がかかります。',
    manual: true,
  },
  {
    id: 'time',
    icon: '⏩',
    title: '時間を進める',
    body: '右上の <b>▶ / ▶▶</b> で時間が進みます（<kbd>Space</kbd> で一時停止・再生）。<br>街が育ち、列車が走り出すのを眺めましょう。<b>3ヶ月</b>進めてください。',
    target: '#speed',
    base: ({ game }) => game.monthIndex || 0,
    check: ({ game }, b) => (game.monthIndex || 0) >= b + 3,
  },
  {
    id: 'gov',
    icon: '💴',
    title: '経営パネルを開く',
    body: 'ヘッダーの <b>経営</b>（キー <kbd>F</kbd>）で、収支・<b>税率と予算</b>・地方債・<b>系統ごとの損益</b>・称号と実績が見られます。<br>赤字の系統は本数や運賃を見直しましょう。',
    target: '#govBtn',
    check: ({ govOpen }) => govOpen,
  },
  {
    id: 'chirp',
    icon: '💬',
    title: '住民の声を聞く',
    body: 'ヘッダーの <b>💬</b> では、住民が街の感想をつぶやきます。「満員で乗れない」「渋滞がひどい」などは改善のヒントです。',
    target: '#chirpBtn',
    check: ({ chirpOpen }) => chirpOpen,
  },
  {
    id: 'done',
    icon: '🎉',
    title: 'チュートリアル完了！',
    body: 'これで基本はばっちりです。人口が増えると称号が上がり、補助金や新しい施設（空港・地下鉄・新幹線など）が解放されます。<br>オーバーレイ（地価・混雑率など）を切り替えて、街の課題を探してみてください。',
    manual: true,
    last: true,
  },
];

function loadState() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
}
function saveState(st) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { /* 保存不可 */ }
}

export function createTutorial({ rootEl, buttonEl, getGame, getTool, isGovOpen, isChirpOpen }) {
  let idx = -1;
  let base = null;
  let timer = 0;
  let pulsed = null;

  function ctx() {
    const game = getGame();
    if (!game?.world) return null;
    return {
      game,
      g: game.world.graph,
      mesh: game.world.mesh,
      transit: game.world.transit,
      tool: getTool(),
      govOpen: isGovOpen(),
      chirpOpen: isChirpOpen(),
    };
  }

  function setPulse(sel) {
    if (pulsed) pulsed.classList.remove('tut-pulse');
    pulsed = sel ? document.querySelector(sel) : null;
    if (pulsed) pulsed.classList.add('tut-pulse');
  }

  function enter(i) {
    idx = i;
    const step = STEPS[idx];
    const c = ctx();
    base = step.base && c ? step.base(c) : null;
    saveState({ step: step.id, done: false });
    render();
  }

  function render() {
    if (!rootEl) return;
    if (idx < 0) {
      rootEl.hidden = true;
      setPulse(null);
      return;
    }
    const step = STEPS[idx];
    rootEl.hidden = false;
    const total = STEPS.length - 1;
    rootEl.innerHTML = `<div class="tut-card">
      <div class="tut-head">
        <span class="tut-ico">${step.icon}</span>
        <div class="tut-ttl"><small>チュートリアル ${Math.min(idx + 1, total)} / ${total}</small><b>${step.title}</b></div>
        <button type="button" class="tut-x" data-tut="close" title="チュートリアルを閉じる">✕</button>
      </div>
      <div class="tut-bar"><i style="width:${((idx) / total) * 100}%"></i></div>
      <p class="tut-body">${step.body}</p>
      <div class="tut-actions">
        ${idx > 0 ? '<button type="button" class="mini-btn" data-tut="back">← 戻る</button>' : ''}
        ${!step.manual && !step.last ? '<span class="tut-wait">⏳ 達成すると自動で次へ</span><button type="button" class="mini-btn" data-tut="skip">スキップ</button>' : ''}
        ${step.manual ? `<button type="button" class="tut-next" data-tut="next">${step.last ? 'はじめる！' : idx === 0 ? 'はじめる →' : '次へ →'}</button>` : ''}
      </div>
    </div>`;
    setPulse(step.target || null);
  }

  function finish() {
    idx = -1;
    saveState({ done: true });
    render();
    stopTimer();
  }

  function next() {
    if (idx < 0) return;
    if (idx >= STEPS.length - 1) { finish(); return; }
    enter(idx + 1);
  }

  function tick() {
    if (idx < 0) return;
    const step = STEPS[idx];
    if (step.manual || !step.check) return;
    const c = ctx();
    if (!c) return;
    if (base === null && step.base) base = step.base(c);
    let ok = false;
    try { ok = step.check(c, base); } catch (e) { ok = false; }
    if (ok) {
      rootEl?.querySelector('.tut-card')?.classList.add('tut-ok');
      const cur = idx;
      setTimeout(() => { if (idx === cur) next(); }, 700);
      base = Number.NaN; // 二重判定防止（次の enter で再設定）
    }
  }

  function startTimer() {
    if (!timer) timer = setInterval(tick, 400);
  }
  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = 0;
  }

  rootEl?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tut]');
    if (!b) return;
    const act = b.dataset.tut;
    if (act === 'next' || act === 'skip') next();
    else if (act === 'back') enter(Math.max(0, idx - 1));
    else if (act === 'close') finish();
  });
  buttonEl?.addEventListener('click', () => start({ force: true }));

  function start({ force = false } = {}) {
    const st = loadState();
    if (!force && st.done) return false;
    let i = 0;
    if (!force && st.step) i = Math.max(0, STEPS.findIndex((s) => s.id === st.step));
    enter(i);
    startTimer();
    return true;
  }

  // 途中まで進めていた場合だけ再開（ロード時用）
  function resume() {
    const st = loadState();
    if (st.done || !st.step) return false;
    return start();
  }

  return {
    start,
    resume,
    stop: () => { idx = -1; render(); stopTimer(); },
    isActive: () => idx >= 0,
    _steps: STEPS,
  };
}
