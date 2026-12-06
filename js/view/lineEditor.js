// 運行系統エディタ（ボトムドック）：駅を順にクリック → 色・本数・運賃を決めて開業
import { computeLineRoute, lineTrainKind, railRoute, serviceCapacityFor, singleTrackSegments } from '../model/lines.js';
import { lineTrainCost } from '../sim/finance.js';
import { TPH_OPTIONS, FARE_OPTIONS, LINE_COLORS, DEFAULT_TPH, TRAIN_SPECS } from '../config/transit.js';
import { CONSIST_OPTIONS } from '../config/policies.js';
import { diagramSVG } from './diagram.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function createLineEditor({ getGame, transitLayer, log, formatYen, formatPeople, onTransitChanged }) {
  let draft = null;
  let diagOpen = false;

  const transit = () => getGame()?.world?.transit;
  const graph = () => getGame()?.world?.graph;

  function fresh() {
    return { editId: null, name: '', color: transit()?.nextColor() || LINE_COLORS[0], stops: [], tph: DEFAULT_TPH, fare: 1.0, consist: 1, express: false };
  }
  function ensure() {
    if (!draft) draft = fresh();
    return draft;
  }

  function redraw() {
    const game = getGame();
    if (game) transitLayer.setDraft(game.world, draft);
  }

  // 経路上（停車駅の間）にある駅なら、その位置に停車駅として挿入する
  function insertOnRoute(d, nodeId) {
    const g = graph();
    const r = computeLineRoute(g, { stops: d.stops, express: true });
    if (!r.valid) return false;
    const idx = r.nodeIds.indexOf(nodeId);
    if (idx < 0) return false;
    let pos = d.stops.length;
    for (let i = 0; i < d.stops.length; i++) {
      if (r.nodeIds.indexOf(d.stops[i]) > idx) { pos = i; break; }
    }
    if (pos === d.stops.length) return false;
    d.stops.splice(pos, 0, nodeId);
    if (!d.express) log('各駅停車は経路上の駅すべてに停車します（快速にすると停車駅を選べます）');
    return true;
  }

  function pick(nodeId) {
    const g = graph();
    if (!g) return;
    const d = ensure();
    const last = d.stops[d.stops.length - 1];
    if (last === nodeId) {
      d.stops.pop();
    } else if (d.stops.includes(nodeId)) {
      // 途中の停車駅をクリック → 停車駅から外す（快速なら通過駅になる）
      d.stops.splice(d.stops.indexOf(nodeId), 1);
    } else if (d.stops.length >= 2 && insertOnRoute(d, nodeId)) {
      // 経路の途中にある駅 → 正しい位置に停車駅として挿入
    } else {
      if (last && !railRoute(g, last, nodeId)) {
        log(`${g.getNode(last)?.name || '直前の駅'}から${g.getNode(nodeId)?.name || 'この駅'}へは線路がつながっていません`);
        return;
      }
      d.stops.push(nodeId);
    }
    redraw();
  }

  function preview() {
    const g = graph();
    if (!g || !draft || draft.stops.length < 2) return null;
    const route = computeLineRoute(g, { stops: draft.stops, express: !!draft.express });
    if (!route.valid) return { route };
    const trainKind = lineTrainKind(g, route);
    const cost = lineTrainCost({ valid: true, trainKind, tph: draft.tph, route, consist: draft.consist || 1 });
    const roundTrip = route.timeMin * 2 + 10;
    const trains = Math.max(1, Math.ceil((roundTrip * draft.tph) / 60));
    const singles = singleTrackSegments(g, route);
    const worst = singles.reduce((a, s) => (!a || s.limit < a.limit ? s : a), null);
    return { route, trainKind, cost, trains, capacity: serviceCapacityFor(trainKind, draft.tph, draft.consist || 1), worst };
  }

  function commit() {
    const t = transit();
    if (!t || !draft) return;
    if (draft.stops.length < 2) { log('停車駅を2つ以上選んでください'); return; }
    const p = preview();
    if (!p?.route?.valid) { log('停車駅の間で線路がつながっていません'); return; }
    const spec = { name: draft.name.trim(), color: draft.color, stops: draft.stops, tph: draft.tph, fare: draft.fare, consist: draft.consist || 1, express: !!draft.express };
    let line;
    if (draft.editId && t.get(draft.editId)) {
      if (!spec.name) delete spec.name;
      line = t.update(draft.editId, spec);
      log(`🚃 ${line.name}の運行計画を変更しました（${line.tph}本/時）`);
    } else {
      if (!spec.name) {
        const g = graph();
        const trim = (s) => String(s || '').replace(/駅$/, '');
        spec.name = `${trim(g.getNode(draft.stops[0])?.name)}〜${trim(g.getNode(draft.stops[draft.stops.length - 1])?.name)}線`;
      }
      if (spec.express && !/快速/.test(spec.name)) spec.name = `快速 ${spec.name}`;
      line = t.add(spec);
      log(`🚃 新系統「${line.name}」が運行を開始しました（${line.tph}本/時）`);
    }
    draft = null;
    redraw();
    onTransitChanged({ created: line });
  }

  function edit(id) {
    const l = transit()?.get(id);
    if (!l) return;
    draft = { editId: l.id, name: l.name, color: l.color, stops: [...l.stops], tph: l.tph, fare: l.fare, consist: l.consist || 1, express: !!l.express };
    redraw();
  }

  function remove(id) {
    const t = transit();
    const l = t?.get(id);
    if (!l) return;
    t.remove(id);
    if (draft?.editId === id) draft = null;
    redraw();
    log(`${l.name}を廃止しました。走る系統のない区間には列車が来なくなります`);
    onTransitChanged({});
  }

  function setLineParam(id, key, val) {
    const t = transit();
    if (!t?.get(id)) return;
    t.update(id, { [key]: val });
    onTransitChanged({});
  }

  function handleClick(e) {
    const b = e.target.closest('[data-line-act]');
    if (!b) return false;
    const act = b.dataset.lineAct;
    const d = ensure();
    if (act === 'color') d.color = b.dataset.v;
    else if (act === 'tph') d.tph = Number(b.dataset.v);
    else if (act === 'fare') d.fare = Number(b.dataset.v);
    else if (act === 'consist') d.consist = Number(b.dataset.v);
    else if (act === 'express') d.express = b.dataset.v === '1';
    else if (act === 'diagram') diagOpen = !diagOpen;
    else if (act === 'undo') d.stops.pop();
    else if (act === 'reverse') d.stops.reverse();
    else if (act === 'clear') draft = null;
    else if (act === 'commit') { commit(); return true; }
    else if (act === 'edit') edit(b.dataset.id);
    else if (act === 'delete') { remove(b.dataset.id); return true; }
    redraw();
    return true;
  }

  function handleInput(e) {
    const el = e.target.closest('[data-line-input]');
    if (!el) return false;
    ensure().name = el.value.slice(0, 24);
    return true;
  }

  // 系統一覧の名前欄で直接改名（確定時）
  function handleChange(e) {
    const el = e.target.closest('[data-line-rename]');
    if (!el) return false;
    const t = transit();
    const l = t?.get(el.dataset.lineRename);
    const v = el.value.trim().slice(0, 24);
    if (!l || !v || v === l.name) { el.value = l?.name || ''; return false; }
    t.update(l.id, { name: v });
    if (draft?.editId === l.id) draft.name = v;
    log(`系統名を「${v}」に変更しました`);
    onTransitChanged({});
    return true;
  }

  function sig() {
    const t = transit();
    return `${t?.version || 0}:${diagOpen ? 'D' : ''}:${draft ? JSON.stringify({ ...draft, name: undefined }) : ''}`;
  }

  function summaryHTML() {
    const d = draft;
    if (d?.editId) return `<b>🚃 系統の編集：${esc(d.name)}</b>駅をクリックで停車駅を追加（停車駅を再クリックで外す）。${d.express ? '快速は選んだ駅だけに停車し、ほかは通過します。' : '経路上の駅はすべて停車します。'}`;
    return '<b>🚃 運行系統</b>駅を順にクリックして系統を作ります。系統が走っていない線路には列車が来ません。本数を増やすと待ち時間が減り輸送力が上がりますが、車両費がかさみます。「快速」にすると選んだ駅だけに止まって速くなります。';
  }

  // 区間ごとの混雑（断面輸送量 ÷ 輸送力）を停車駅間の帯で表示
  function sectionLoadHTML(d) {
    const g = graph();
    const l = d?.editId ? transit()?.get(d.editId) : null;
    const r = l?.route;
    if (!g || !r?.valid || r.stations.length < 2) return '';
    const stopSet = new Set(r.stations);
    const secs = [];
    let from = r.nodeIds[0], maxC = 0, flow = 0;
    for (let i = 0; i < r.edgeIds.length; i++) {
      const e = g.getEdge(r.edgeIds[i]);
      if (e) { maxC = Math.max(maxC, e.congestion || 0); flow = Math.max(flow, e.flowPassenger || 0); }
      const to = r.nodeIds[i + 1];
      if (stopSet.has(to) || i === r.edgeIds.length - 1) {
        secs.push({ a: g.getNode(from)?.name || '?', b: g.getNode(to)?.name || '?', c: maxC, flow });
        from = to; maxC = 0; flow = 0;
      }
    }
    if (!secs.some((s) => s.flow > 0)) return '';
    const col = (c) => (c >= 1 ? '#dc2626' : c >= 0.8 ? '#f59e0b' : '#16a34a');
    const trim = (s) => String(s).replace(/駅$/, '');
    const rows = secs.slice(0, 14).map((s) => `<div class="sl-row" title="${esc(s.a)}→${esc(s.b)}：断面 ${formatPeople(s.flow)}/日・混雑${Math.round(s.c * 100)}%">
      <span class="sl-name">${esc(trim(s.a))}→${esc(trim(s.b))}</span><span class="sl-bar"><i style="width:${Math.min(100, s.c * 80)}%;background:${col(s.c)}"></i></span><b style="color:${col(s.c)}">${Math.round(s.c * 100)}%</b></div>`).join('');
    return `<div class="sl-box"><div class="dd-lbl">区間ごとの混雑（断面輸送量 ÷ 輸送力）</div>${rows}${secs.length > 14 ? `<small class="muted">ほか${secs.length - 14}区間</small>` : ''}</div>`;
  }

  function cardsHTML() {
    const g = graph();
    const t = transit();
    if (!g || !t) return '';
    const d = draft || fresh();
    const p = preview();
    const stopChips = d.stops.length
      ? d.stops.map((id, i) => `<span class="ln-stop" style="--lc:${d.color}">${i + 1}. ${esc(g.getNode(id)?.name || '?')}</span>`).join('<span class="ln-arrow">→</span>')
      : '<span class="muted small">地図上の駅をクリックして停車駅を追加</span>';
    let info = '';
    if (p?.route?.valid) {
      const spec = TRAIN_SPECS[p.trainKind] || TRAIN_SPECS.rail;
      const sched = p.route.timeMin > 0 ? Math.round(p.route.lengthKm / (p.route.timeMin / 60)) : 0;
      const passN = p.route.passed?.length || 0;
      const singleWarn = p.worst && d.tph > p.worst.limit
        ? `<br><span class="neg">⚠ 単線区間（駅間${p.worst.timeMin.toFixed(1)}分）は行き違いのため最大${p.worst.limit}本/時。途中に駅を置くか複線化を</span>` : '';
      info = `<div class="ln-info">${p.route.lengthKm.toFixed(1)}km・所要${Math.round(p.route.timeMin)}分（表定${sched}km/h）・${p.route.stations.length}駅停車${passN ? `・<b>${passN}駅通過</b>` : ''}・待ち平均${(30 / d.tph).toFixed(1)}分<br>
        車両 ${p.trains}編成（定員${Math.round(spec.capacity * (d.consist || 1))}人）・輸送力 ${formatPeople(p.capacity)}/日・車両運行費 <b>${formatYen(p.cost)}/年</b>${singleWarn}</div>`;
    } else if (p?.route) {
      info = '<div class="ln-info neg">停車駅の間で線路がつながっていません</div>';
    }
    const colors = LINE_COLORS.map((c) => `<button type="button" class="ln-color${c === d.color ? ' on' : ''}" data-line-act="color" data-v="${c}" style="background:${c}" title="${c}"></button>`).join('');
    const tphBtns = TPH_OPTIONS.map((v) => `<button type="button" data-line-act="tph" data-v="${v}" class="${v === d.tph ? 'on' : ''}">${v}</button>`).join('');
    const consistBtns = CONSIST_OPTIONS.map((o) => `<button type="button" data-line-act="consist" data-v="${o.v}" class="${o.v === (d.consist || 1) ? 'on' : ''}" title="定員×${o.v}・車両費×${(0.35 + 0.65 * o.v).toFixed(2)}">${o.label}</button>`).join('');
    const fareBtns = FARE_OPTIONS.map((v) => `<button type="button" data-line-act="fare" data-v="${v}" class="${v === d.fare ? 'on' : ''}">×${v}</button>`).join('');
    const editor = `<div class="ln-editor">
      <div class="ln-row"><input data-line-input="1" class="ln-name" maxlength="24" placeholder="系統名（空欄で自動）" value="${esc(d.name)}"><div class="ln-colors">${colors}</div></div>
      <div class="ln-stops">${stopChips}</div>
      <div class="ln-row"><span class="dd-lbl">本数/時</span><div class="seg">${tphBtns}</div></div>
      <div class="ln-row"><span class="dd-lbl">運賃</span><div class="seg">${fareBtns}</div></div>
      <div class="ln-row"><span class="dd-lbl">編成</span><div class="seg">${consistBtns}</div></div>
      <div class="ln-row"><span class="dd-lbl">停車</span><div class="seg"><button type="button" data-line-act="express" data-v="0" class="${d.express ? '' : 'on'}" title="経路上の駅すべてに停車">各駅停車</button><button type="button" data-line-act="express" data-v="1" class="${d.express ? 'on' : ''}" title="クリックした駅だけに停車して所要時間を短縮">快速（選んだ駅のみ）</button></div></div>
      ${info}${diagOpen && p?.route?.valid ? `<div class="dg-box"><div class="dd-lbl">📈 ダイヤグラム（1時間・実線＝下り／破線＝上り・${d.tph}本/時${d.express ? '・快速' : ''}）</div>${diagramSVG(g, p.route, { tph: d.tph, color: d.color })}</div>` : ''}${sectionLoadHTML(d)}
      <div class="ln-row ln-actions">
        <button type="button" class="mini-btn" data-line-act="undo"${d.stops.length ? '' : ' disabled'}>↶ 1駅戻す</button>
        <button type="button" class="mini-btn" data-line-act="reverse"${d.stops.length > 1 ? '' : ' disabled'}>⇄ 反転</button>
        <button type="button" class="mini-btn${diagOpen ? ' on' : ''}" data-line-act="diagram"${p?.route?.valid ? '' : ' disabled'}>📈 ダイヤ</button>
        <button type="button" class="mini-btn" data-line-act="clear">${d.editId ? '編集をやめる' : 'クリア'}</button>
        <button type="button" class="ln-commit" data-line-act="commit"${p?.route?.valid ? '' : ' disabled'}>${d.editId ? '変更を保存' : '✓ 運行開始'}</button>
      </div>
    </div>`;
    const list = t.all().map((l) => `<div class="ln-item${draft?.editId === l.id ? ' on' : ''}${l.valid === false ? ' bad' : ''}">
        <i style="background:${l.color}"></i><input type="text" class="ln-item-name" data-line-rename="${esc(l.id)}" value="${esc(l.name)}" maxlength="24" title="系統名（クリックして変更・Enterで確定）">
        <small>${l.valid === false ? '⚠ 不通' : `${(l.route?.lengthKm || 0).toFixed(1)}km・${l.tph}本/時`}</small>
        <button type="button" class="mini-btn" data-line-act="edit" data-id="${esc(l.id)}">編集</button>
        <button type="button" class="mini-btn" data-line-act="delete" data-id="${esc(l.id)}" title="廃止">✕</button>
      </div>`).join('');
    return `<div class="ln-wrap">${editor}<div class="ln-list"><div class="dd-lbl">運行中の系統（${t.size}）</div>${list || '<p class="muted small">まだ系統がありません</p>'}</div></div>`;
  }

  return {
    pick,
    edit,
    remove,
    setLineParam,
    handleClick,
    handleInput,
    handleChange,
    sig,
    summaryHTML,
    cardsHTML,
    reset() { draft = null; redraw(); },
    hasDraft: () => !!draft,
  };
}
