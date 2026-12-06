// 運行系統エディタ（ボトムドック）：駅を順にクリック → 色・本数・運賃を決めて開業
import { computeLineRoute, lineTrainKind, railRoute, serviceCapacityFor, singleTrackSegments } from '../model/lines.js';
import { lineTrainCost } from '../sim/finance.js';
import {
  LINE_COLORS, DEFAULT_TPH, TRAIN_SPECS, TPH_MIN, TPH_MAX, FARE_MIN, FARE_MAX, FIRST_HOUR_RANGE, LAST_HOUR_RANGE,
  DEFAULT_FIRST_HOUR, DEFAULT_LAST_HOUR, PEAK_HOURS, carSpec, carsFor, consistForCars, tphAtHour, dailyTrains,
  effectiveTph, headwayLabel, hourLabel, tphLabel,
} from '../config/transit.js';
import { diagramSVG } from './diagram.js';

// 運行パターンのプリセット（細かい調整の出発点）
const PRESETS = {
  metro: { label: '都市鉄道', title: 'ラッシュ20本・日中10本・5時〜翌1時', tph: 20, tphOff: 10, first: 5, last: 25 },
  commuter: { label: '通勤路線', title: 'ラッシュ12本・日中6本・5時〜24時', tph: 12, tphOff: 6, first: 5, last: 24 },
  suburban: { label: '郊外線', title: 'ラッシュ6本・日中3本・5時〜23時', tph: 6, tphOff: 3, first: 5, last: 23 },
  rural: { label: 'ローカル線', title: 'ラッシュ2本・日中1本・6時〜22時', tph: 2, tphOff: 1, first: 6, last: 22 },
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function createLineEditor({ getGame, transitLayer, log, formatYen, formatPeople, onTransitChanged }) {
  let draft = null;
  let diagOpen = false;

  const transit = () => getGame()?.world?.transit;
  const graph = () => getGame()?.world?.graph;

  function fresh() {
    return { editId: null, name: '', color: transit()?.nextColor() || LINE_COLORS[0], stops: [], tph: DEFAULT_TPH, tphOff: null, fare: 1.0, consist: 1, first: DEFAULT_FIRST_HOUR, last: DEFAULT_LAST_HOUR, express: false };
  }
  // 草案の運行設定を系統と同じ形にする（tphOff null＝終日同じ）
  const svcOf = (d) => ({ tph: d.tph, tphOff: d.tphOff ?? undefined, fare: d.fare, consist: d.consist || 1, first: d.first ?? DEFAULT_FIRST_HOUR, last: d.last ?? DEFAULT_LAST_HOUR });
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
    const svc = svcOf(draft);
    const cost = lineTrainCost({ valid: true, trainKind, route, ...svc });
    // 必要編成数：ラッシュ時の本数で往復するのに要る列車＋予備
    const roundTrip = route.timeMin * 2 + 10;
    const trains = Math.max(1, Math.ceil((roundTrip * draft.tph) / 60));
    const singles = singleTrackSegments(g, route);
    const worst = singles.reduce((a, s) => (!a || s.limit < a.limit ? s : a), null);
    const eff = effectiveTph(svc);
    return { route, trainKind, cost, trains, eff, daily: dailyTrains(svc), capacity: serviceCapacityFor(trainKind, eff, draft.consist || 1), worst };
  }

  function commit() {
    const t = transit();
    if (!t || !draft) return;
    if (draft.stops.length < 2) { log('停車駅を2つ以上選んでください'); return; }
    const p = preview();
    if (!p?.route?.valid) { log('停車駅の間で線路がつながっていません'); return; }
    const spec = { name: draft.name.trim(), color: draft.color, stops: draft.stops, ...svcOf(draft), tphOff: draft.tphOff ?? null, express: !!draft.express };
    let line;
    if (draft.editId && t.get(draft.editId)) {
      if (!spec.name) delete spec.name;
      line = t.update(draft.editId, spec);
      log(`🚃 ${line.name}の運行計画を変更しました（${tphLabel(line)}）`);
    } else {
      if (!spec.name) {
        const g = graph();
        const trim = (s) => String(s || '').replace(/駅$/, '');
        spec.name = `${trim(g.getNode(draft.stops[0])?.name)}〜${trim(g.getNode(draft.stops[draft.stops.length - 1])?.name)}線`;
      }
      if (spec.express && !/快速/.test(spec.name)) spec.name = `快速 ${spec.name}`;
      line = t.add(spec);
      log(`🚃 新系統「${line.name}」が運行を開始しました（${tphLabel(line)}）`);
    }
    draft = null;
    redraw();
    onTransitChanged({ created: line });
  }

  function edit(id) {
    const l = transit()?.get(id);
    if (!l) return;
    draft = { editId: l.id, name: l.name, color: l.color, stops: [...l.stops], tph: l.tph, tphOff: l.tphOff ?? null, fare: l.fare, consist: l.consist || 1, first: l.first ?? DEFAULT_FIRST_HOUR, last: l.last ?? DEFAULT_LAST_HOUR, express: !!l.express };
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
    else if (act === 'split') d.tphOff = d.tphOff == null ? Math.max(TPH_MIN, Math.round(d.tph / 2)) : null;
    else if (act === 'step') applyParam(d, b.dataset.k, Number(b.dataset.cur) + Number(b.dataset.v), b.dataset.kind);
    else if (act === 'preset') Object.assign(d, PRESETS[b.dataset.v] || {});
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

  // スライダー・数値欄の値を草案へ反映（両数は種別の標準両数から編成倍率へ換算）
  function applyParam(d, key, v, kind) {
    if (!Number.isFinite(v)) return;
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    if (key === 'tph') d.tph = clamp(Math.round(v), TPH_MIN, TPH_MAX);
    else if (key === 'tphOff') d.tphOff = clamp(Math.round(v), TPH_MIN, TPH_MAX);
    else if (key === 'fare') d.fare = clamp(Math.round(v) / 100, FARE_MIN, FARE_MAX);
    else if (key === 'cars') d.consist = consistForCars(kind, clamp(Math.round(v), 1, carSpec(kind).max));
    else if (key === 'first') d.first = clamp(Math.round(v), FIRST_HOUR_RANGE[0], FIRST_HOUR_RANGE[1]);
    else if (key === 'last') d.last = clamp(Math.round(v), LAST_HOUR_RANGE[0], LAST_HOUR_RANGE[1]);
  }
  // ドラッグ中は再描画せずラベルだけ更新する（再描画するとスライダーがつかめなくなる）
  function rangeText(key, v, kind) {
    if (key === 'tph' || key === 'tphOff') return `${v}本/時（${headwayLabel(v)}）`;
    if (key === 'fare') return `${v}%`;
    if (key === 'cars') return `${v}${carSpec(kind).unit}・定員${Math.round((TRAIN_SPECS[kind] || TRAIN_SPECS.rail).capacity * consistForCars(kind, v))}人`;
    return String(v);
  }

  function handleInput(e) {
    const r = e.target.closest('[data-line-range]');
    if (r) {
      const out = r.parentElement?.querySelector('[data-range-out]');
      if (out) out.textContent = rangeText(r.dataset.lineRange, Number(r.value), r.dataset.kind);
      return true;
    }
    const el = e.target.closest('[data-line-input]');
    if (!el) return false;
    ensure().name = el.value.slice(0, 24);
    return true;
  }

  // 系統一覧の名前欄で直接改名（確定時）
  function handleChange(e) {
    const r = e.target.closest('[data-line-range]');
    if (r) {
      applyParam(ensure(), r.dataset.lineRange, Number(r.value), r.dataset.kind);
      redraw();
      return true;
    }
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
      info = `<div class="ln-info">${p.route.lengthKm.toFixed(1)}km・所要${Math.round(p.route.timeMin)}分（表定${sched}km/h）・${p.route.stations.length}駅停車${passN ? `・<b>${passN}駅通過</b>` : ''}・待ち平均${(30 / Math.max(0.1, p.eff)).toFixed(1)}分（実効${p.eff}本/時）<br>
        車両 ${p.trains}編成×${carsFor(p.trainKind, d.consist || 1)}${carSpec(p.trainKind).unit}（1編成 定員${Math.round(spec.capacity * (d.consist || 1))}人）・輸送力 ${formatPeople(p.capacity)}/日・車両運行費 <b>${formatYen(p.cost)}/年</b>${singleWarn}</div>`;
    } else if (p?.route) {
      info = '<div class="ln-info neg">停車駅の間で線路がつながっていません</div>';
    }
    const colors = LINE_COLORS.map((c) => `<button type="button" class="ln-color${c === d.color ? ' on' : ''}" data-line-act="color" data-v="${c}" style="background:${c}" title="${c}"></button>`).join('');
    const kind = p?.trainKind || 'rail';
    const cars = carsFor(kind, d.consist || 1);
    const cs = carSpec(kind);
    const slider = (key, val, min, max, step, curForStep, stepV) => `<span class="ln-slider">
        <button type="button" class="mini-btn" data-line-act="step" data-k="${key}" data-cur="${curForStep}" data-v="${-stepV}" data-kind="${kind}"${curForStep <= min ? ' disabled' : ''}>−</button>
        <input type="range" data-line-range="${key}" data-kind="${kind}" min="${min}" max="${max}" step="${step}" value="${val}">
        <button type="button" class="mini-btn" data-line-act="step" data-k="${key}" data-cur="${curForStep}" data-v="${stepV}" data-kind="${kind}"${curForStep >= max ? ' disabled' : ''}>＋</button>
        <b data-range-out>${rangeText(key, val, kind)}</b></span>`;
    const hourSel = (key, val, [lo, hi]) => `<select data-line-range="${key}">${Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
      .map((h) => `<option value="${h}"${h === val ? ' selected' : ''}>${hourLabel(h)}</option>`).join('')}</select>`;
    const svc = svcOf(d);
    // 時間帯別の運転本数（trainsworld のダイヤ設定のように一日の流れを見える化）
    const maxT = Math.max(d.tph, d.tphOff ?? 0, 1);
    const bars = [];
    for (let h = 4; h < 26; h++) {
      const t = tphAtHour(svc, h);
      const peak = PEAK_HOURS.includes(h % 24);
      bars.push(`<i class="${t ? (peak ? 'pk' : '') : 'off'}" style="height:${t ? Math.max(8, (t / maxT) * 100) : 4}%;${t ? `background:${d.color}` : ''}" title="${hourLabel(h)}台：${t ? `${t}本（${headwayLabel(t)}）` : '運休'}"></i>`);
    }
    const hours = (svc.last - svc.first);
    const svcBox = `<div class="ln-svc">
      <div class="ln-row"><span class="dd-lbl" title="朝7〜9時・夕17〜19時">ラッシュ時</span>${slider('tph', d.tph, TPH_MIN, TPH_MAX, 1, d.tph, 1)}</div>
      <div class="ln-row"><span class="dd-lbl">日中・夜間</span>${d.tphOff == null
        ? `<span class="muted small">ラッシュ時と同じ</span> <button type="button" class="mini-btn" data-line-act="split" title="昼間や夜は本数を減らして車両費を節約">日中の本数を分ける</button>`
        : `${slider('tphOff', d.tphOff, TPH_MIN, TPH_MAX, 1, d.tphOff, 1)} <button type="button" class="mini-btn" data-line-act="split" title="終日同じ本数に戻す">終日同じに</button>`}</div>
      <div class="ln-row"><span class="dd-lbl">運転時間</span>始発 ${hourSel('first', svc.first, FIRST_HOUR_RANGE)} 〜 終電 ${hourSel('last', svc.last, LAST_HOUR_RANGE)} <small class="muted">（${hours}時間・1日 片道${p?.daily ?? dailyTrains(svc)}本）</small></div>
      <div class="tt-chart" title="時間帯別の運転本数（濃い色＝ラッシュ時）">${bars.join('')}</div>
      <div class="tt-axis"><span>4時</span><span>12時</span><span>20時</span><span>翌1時</span></div>
      <div class="ln-row"><span class="dd-lbl">編成</span>${slider('cars', cars, 1, cs.max, 1, cars, 1)}<small class="muted">（標準${cs.base}${cs.unit}）</small></div>
      <div class="ln-row"><span class="dd-lbl">運賃</span>${slider('fare', Math.round(d.fare * 100), FARE_MIN * 100, FARE_MAX * 100, 5, Math.round(d.fare * 100), 5)}<small class="muted">（標準100%）</small></div>
      <div class="ln-row"><span class="dd-lbl">プリセット</span><div class="seg">${Object.entries(PRESETS).map(([k, v]) => `<button type="button" data-line-act="preset" data-v="${k}" title="${v.title}">${v.label}</button>`).join('')}</div></div>
    </div>`;
    const editor = `<div class="ln-editor">
      <div class="ln-row"><input data-line-input="1" class="ln-name" maxlength="24" placeholder="系統名（空欄で自動）" value="${esc(d.name)}"><div class="ln-colors">${colors}</div></div>
      <div class="ln-stops">${stopChips}</div>
      ${svcBox}
      <div class="ln-row"><span class="dd-lbl">停車</span><div class="seg"><button type="button" data-line-act="express" data-v="0" class="${d.express ? '' : 'on'}" title="経路上の駅すべてに停車">各駅停車</button><button type="button" data-line-act="express" data-v="1" class="${d.express ? 'on' : ''}" title="クリックした駅だけに停車して所要時間を短縮">快速（選んだ駅のみ）</button></div></div>
      ${info}${diagOpen && p?.route?.valid ? `<div class="dg-box"><div class="dd-lbl">📈 ダイヤグラム（ラッシュ時の1時間・実線＝下り／破線＝上り・${d.tph}本/時${d.express ? '・快速' : ''}）</div>${diagramSVG(g, p.route, { tph: d.tph, color: d.color })}</div>` : ''}${sectionLoadHTML(d)}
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
        <small>${l.valid === false ? '⚠ 不通' : `${(l.route?.lengthKm || 0).toFixed(1)}km・${tphLabel(l)}`}</small>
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
