// 運行系統エディタ（ボトムドック）：駅を順にクリック → 色・本数・運賃を決めて開業
import { computeLineRoute, lineTrainKind, railRoute, serviceCapacityFor, singleTrackSegments } from '../model/lines.js';
import { lineTrainCost } from '../sim/finance.js';
import {
  LINE_COLORS, DEFAULT_TPH, TRAIN_SPECS, TPH_MIN, TPH_MAX, FARE_MIN, FARE_MAX, FIRST_HOUR_RANGE, LAST_HOUR_RANGE,
  DEFAULT_FIRST_HOUR, DEFAULT_LAST_HOUR, PEAK_HOURS, carSpec, carsFor, consistForCars, tphAtHour, dailyTrains,
  effectiveTph, headwayLabel, hourLabel, tphLabel,
} from '../config/transit.js';
import { diagramSVG } from './diagram.js';
import { INFRA_EDGES } from '../config/constants.js';
import { STOCKS, SERVICE_TYPES, SERVICE_TYPE_IDS, DEFAULT_STOCK_FOR_KIND, DEFAULT_SURCHARGE, SURCHARGE_MAX, stocksForKind, trainCapacity, lineCars } from '../config/rollingStock.js';
import { lineRunTimes, trainsNeeded, isLoopLine, TURN_MIN } from '../model/operations.js';
import { busNodeFor, roadRoute, routePolyline, projectS, BUS_STOP_MERGE_KM, BUS_FARE_YEN } from '../model/bus.js';
import { toXY } from '../geo.js';
import { headwayEvenness, suggestOffsets } from '../model/groups.js';
import { requiredCars, NO_DEPOT_KM } from '../model/fleet.js';
import { recordPlayerLine } from '../model/playerDev.js';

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
  let advOpen = false;
  let listOpen = false;
  let lastMode = null; // 新規系統の種別（null＝鉄道、'bus'＝路線バス）

  const transit = () => getGame()?.world?.transit;
  const graph = () => getGame()?.world?.graph;

  function fresh() {
    return { editId: null, name: '', color: transit()?.nextColor() || LINE_COLORS[0], stops: [], tph: DEFAULT_TPH, tphOff: null, fare: 1.0, consist: 1, first: DEFAULT_FIRST_HOUR, last: DEFAULT_LAST_HOUR, express: false, stock: null, svcType: 'local', surcharge: null, mode: lastMode, extraStops: [], removedStops: [], group: '', offsetMin: 0 };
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

  const isBus = (d) => d?.mode === 'bus';
  const isFerry = (d) => d?.mode === 'ferry';
  const nonRail = (d) => !!d?.mode;
  // 草案から経路計算用の系統オブジェクト
  const routeSpec = (d) => ({ stops: d.stops, express: !!d.express, mode: d.mode || undefined, extraStops: d.extraStops || [], removedStops: d.removedStops || [] });

  function pickBus(d, nodeId) {
    const g = graph();
    const last = d.stops[d.stops.length - 1];
    if (last === nodeId) { d.stops.pop(); redraw(); return; }
    if (!busNodeFor(g, nodeId)) { log('この駅の近く（800m 以内）に一般道がありません'); return; }
    if (last && !roadRoute(g, busNodeFor(g, last), busNodeFor(g, nodeId))) { log('一般道でつながっていません（高速道路はバスが走りません）'); return; }
    d.stops.push(nodeId);
    redraw();
  }

  // バス：経路上をクリック → その位置のバス停を消す／なければ手動で追加
  function routeClick(ll) {
    const d = draft;
    const g = graph();
    if (!isBus(d) || !g) return false;
    const p = preview();
    if (!p?.route?.valid) return false;
    const poly = routePolyline(g, p.route.edgeIds, p.route.nodeIds);
    const { s, d: dist } = projectS(poly, toXY(ll));
    if (dist > 0.15) return false;
    const near = p.route.busStops.find((x) => Math.abs(x.s - s) < BUS_STOP_MERGE_KM * 1.5);
    const r3 = (x) => Math.round(x * 1000) / 1000;
    if (near) {
      if (near.s <= 0.001 || near.s >= p.route.lengthKm - 0.001) { log('始点・終点のバス停は外せません'); return true; }
      if (near.auto) d.removedStops = [...(d.removedStops || []), r3(near.s)];
      else d.extraStops = (d.extraStops || []).filter((x) => Math.abs(x - near.s) > 1e-6);
      log('バス停を外しました');
    } else {
      d.extraStops = [...(d.extraStops || []), r3(s)];
      d.removedStops = (d.removedStops || []).filter((x) => Math.abs(x - s) > BUS_STOP_MERGE_KM);
      log('バス停を追加しました');
    }
    redraw();
    return true;
  }

  function pick(nodeId) {
    const g = graph();
    if (!g) return;
    const d = ensure();
    if (isBus(d)) { pickBus(d, nodeId); return; }
    if (isFerry(d)) {
      const n = g.getNode(nodeId);
      if (n?.kind !== 'port') { log('航路は港湾どうしを結びます（⚓ 港をクリック）'); return; }
      if (d.stops[d.stops.length - 1] === nodeId) d.stops.pop(); else d.stops.push(nodeId);
      redraw();
      return;
    }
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

  // 同じグループのほかの系統（確定済み）
  function groupMates(d) {
    const name = (d?.group || '').trim();
    if (!name) return [];
    return (transit()?.all() || []).filter((l) => l.group === name && l.id !== d.editId && l.valid && !l.mode);
  }
  // グループ全体の発車時刻を等間隔になるようにずらす（確定済みの系統は即反映、編集中の系統は草案に）
  function evenGroup(d) {
    const mates = groupMates(d);
    const self = d.editId ? transit()?.get(d.editId) : null;
    const lines = self ? [...mates, { ...self, tph: d.tph }] : mates;
    if (lines.length < 2) { log('同じグループに系統が 2 つ以上必要です'); return; }
    const offs = suggestOffsets(lines);
    for (const l of mates) if (offs.has(l.id)) transit().update(l.id, { offsetMin: offs.get(l.id) });
    if (self && offs.has(self.id)) d.offsetMin = offs.get(self.id);
    const ev = headwayEvenness(lines.map((l) => ({ ...l, offsetMin: offs.get(l.id) ?? l.offsetMin })));
    log(`🕒 グループ「${d.group}」の発車時刻を揃えました（等間隔度 ${Math.round(ev.evenness * 100)}%）`);
    onTransitChanged({});
  }

  // 編集中の系統が今受けている追い越し待ち（確定済みの系統のみ・ダイヤに赤帯で描く）
  function diagOvertakes(d) {
    const l = d?.editId ? transit()?.get(d.editId) : null;
    if (!l?.overtakes?.length) return [];
    return l.overtakes.map((o) => ({ ...o, slowName: transit()?.get(o.slowId)?.name }));
  }

  function preview() {
    const g = graph();
    if (!g || !draft || draft.stops.length < 2) return null;
    const route = computeLineRoute(g, routeSpec(draft));
    if (!route.valid) return { route };
    if (nonRail(draft)) {
      const svc = svcOf(draft);
      const allowed = isBus(draft) ? ['bus', 'brt'] : ['ferry', 'hydrofoil'];
      const stockId = allowed.includes(draft.stock) ? draft.stock : allowed[0];
      // 車種で速さが変わるので選んだ車種で引き直す（フェリー）
      const r2 = isFerry(draft) ? computeLineRoute(g, { ...routeSpec(draft), stock: stockId }) : route;
      const pl = { valid: true, trainKind: draft.mode, route: r2, ...svc, consist: 1, stock: stockId, stockId };
      const eff = effectiveTph(svc);
      const committed = draft.editId ? transit()?.get(draft.editId) : null;
      return { route: r2, trainKind: draft.mode, bus: isBus(draft), ferry: isFerry(draft), cost: lineTrainCost(pl), trains: trainsNeeded(pl), eff, daily: dailyTrains(svc), capacity: Math.round(eff * STOCKS[stockId].capPerCar * 18 * 2 * 0.35), stockId, allowed, cap: STOCKS[stockId].capPerCar, cars: 1, committed, fleet: fleetPlan({ ...pl, mode: draft.mode }, committed) };
    }
    const trainKind = lineTrainKind(g, route);
    const svc = svcOf(draft);
    const allowed = stocksForKind(trainKind, INFRA_EDGES);
    const stockId = draft.stock && allowed.includes(draft.stock) ? draft.stock : DEFAULT_STOCK_FOR_KIND[trainKind] || 'suburban';
    const pl = { valid: true, trainKind, route, ...svc, stock: stockId, stockId, svcType: draft.svcType, loop: !!route.loop };
    const ops = lineRunTimes(g, pl);
    route.timeMin = ops.timeMin;
    const cost = lineTrainCost(pl);
    // 必要編成数：ラッシュ時の本数で 1 周（往復または環状）するのに要る列車
    const trains = trainsNeeded(pl);
    const singles = singleTrackSegments(g, route);
    const worst = singles.reduce((a, s) => (!a || s.limit < a.limit ? s : a), null);
    const eff = effectiveTph(svc);
    const cap = trainCapacity(pl);
    const committed = draft.editId ? transit()?.get(draft.editId) : null;
    return { route, trainKind, cost, trains, eff, daily: dailyTrains(svc), capacity: Math.round(eff * cap * 18 * 2 * 0.35), worst, stockId, allowed, cap, cars: lineCars(pl), committed, fleet: fleetPlan(pl, committed) };
  }

  // 車両の手配：必要両数（予備込み）と、いまの保有から追加で買う費用
  function fleetPlan(pl, committed) {
    const need = requiredCars(pl);
    const st = STOCKS[pl.stockId];
    const have = committed?.fleet?.stockId === pl.stockId ? committed.fleet.cars : 0;
    const buy = Math.max(0, need - have);
    return { need, have, buy, cost: Math.round(buy * (st?.pricePerCar || 0)), life: st?.lifeYears || 0, unit: st?.unit === '編成' ? '編成' : (st?.unit || '両') };
  }
  function fleetLine(p) {
    const f = p.fleet;
    if (!f) return '';
    const cl = p.committed;
    const dep = cl?.valid && cl.mode !== 'bus' && cl.mode !== 'ferry'
      ? (cl.depotId ? `・車両基地 ${esc(graph().getNode(cl.depotId)?.name || '')}（回送 ${cl.deadheadKm.toFixed(1)}km・${formatYen(cl.deadheadCost)}/年）` : `・<span class="neg">近くに車両基地がなく ${NO_DEPOT_KM}km 回送（${formatYen(cl.deadheadCost)}/年）→ 駅に車両基地を併設しましょう</span>`)
      : '';
    return `<br>🚃 車両 ${f.need}${f.unit}（予備込み・耐用${f.life}年）${f.buy ? `・<b>購入 ${f.buy}${f.unit} ${formatYen(f.cost)}</b>` : f.have ? '・追加購入なし' : ''}${dep}`;
  }

  function commit() {
    const t = transit();
    if (!t || !draft) return;
    if (draft.stops.length < 2) { log('停車駅を2つ以上選んでください'); return; }
    const p = preview();
    if (!p?.route?.valid) { log(isBus(draft) ? '一般道でつながっていません' : '停車駅の間で線路がつながっていません'); return; }
    const spec = { name: draft.name.trim(), color: draft.color, stops: draft.stops, ...svcOf(draft), tphOff: draft.tphOff ?? null, express: !!draft.express, stock: p.stockId, svcType: draft.svcType || (draft.express ? 'rapid' : 'local'), surcharge: draft.surcharge, mode: draft.mode || null, extraStops: draft.extraStops || [], removedStops: draft.removedStops || [], group: (draft.group || '').trim() || null, offsetMin: draft.offsetMin || 0 };
    if (nonRail(draft)) spec.consist = 1;
    let line;
    if (draft.editId && t.get(draft.editId)) {
      if (!spec.name) delete spec.name;
      line = t.update(draft.editId, spec);
      log(`🚃 ${line.name}の運行計画を変更しました（${tphLabel(line)}）`);
    } else {
      if (!spec.name) {
        const g = graph();
        const trim = (s) => String(s || '').replace(/駅$/, '');
        const nm = (id) => trim(g.getNode(id)?.name || (isBus(draft) ? '' : ''));
        const a = nm(draft.stops[0]), b = nm(draft.stops[draft.stops.length - 1]);
        spec.name = isBus(draft) ? `${a || '市内'}〜${b || '循環'}バス`
          : isFerry(draft) ? `${a.replace(/港$/, '')}〜${b.replace(/港$/, '')}航路`
          : `${a}〜${b}線`;
      }
      const short = SERVICE_TYPES[spec.svcType]?.short;
      if (spec.svcType !== 'local' && short && !spec.name.includes(short)) spec.name = `${short} ${spec.name}`;
      line = t.add(spec);
      recordPlayerLine(getGame(), line.id);
      if (isFerry(draft)) log(`⛴️ 航路「${line.name}」が就航しました（${tphLabel(line)}）`);
      else if (isBus(draft)) log(`🚌 路線バス「${line.name}」が運行を開始しました（${tphLabel(line)}・バス停${line.route?.busStops?.length || p.route.busStops.length}か所）`);
      else log(`🚃 新系統「${line.name}」が運行を開始しました（${tphLabel(line)}）`);
    }
    draft = null;
    redraw();
    onTransitChanged({ created: line });
  }

  function edit(id) {
    const l = transit()?.get(id);
    if (!l) return;
    draft = { editId: l.id, name: l.name, color: l.color, stops: [...l.stops], tph: l.tph, tphOff: l.tphOff ?? null, fare: l.fare, consist: l.consist || 1, first: l.first ?? DEFAULT_FIRST_HOUR, last: l.last ?? DEFAULT_LAST_HOUR, express: !!l.express, stock: l.stock || null, svcType: l.svcType || (l.express ? 'rapid' : 'local'), surcharge: l.surcharge ?? null, mode: l.mode || null, extraStops: [...(l.extraStops || [])], removedStops: [...(l.removedStops || [])], group: l.group || '', offsetMin: l.offsetMin || 0 };
    redraw();
  }

  function remove(id) {
    const t = transit();
    const l = t?.get(id);
    if (!l) return;
    t.remove(id);
    recordPlayerLine(getGame(), id, { removed: true });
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
    else if (act === 'express') { d.express = b.dataset.v === '1'; d.svcType = d.express ? 'rapid' : 'local'; }
    else if (act === 'svc') {
      d.svcType = b.dataset.v;
      d.express = !SERVICE_TYPES[d.svcType].stopsAll;
      // 種別に合う車種を自動で選ぶ（在来線のみ）
      const kind = preview()?.trainKind;
      if (kind && stocksForKind(kind, INFRA_EDGES).includes(d.svcType === 'ltd' ? 'ltd' : d.svcType === 'liner' ? 'liner' : '')) d.stock = d.svcType;
    }
    else if (act === 'stock') d.stock = b.dataset.v;
    else if (act === 'mode') {
      const m = b.dataset.v === 'bus' || b.dataset.v === 'ferry' ? b.dataset.v : null;
      if (m !== (d.mode || null)) {
        lastMode = m;
        draft = { ...fresh(), color: d.color, name: d.name, mode: m };
        if (m === 'bus') Object.assign(draft, { tph: 4, tphOff: 2, first: 6, last: 23 });
        if (m === 'ferry') Object.assign(draft, { tph: 1, tphOff: 1, first: 7, last: 21 });
      }
    }
    else if (act === 'diagram') { diagOpen = !diagOpen; if (diagOpen) listOpen = false; }
    else if (act === 'toggleAdv') { advOpen = !advOpen; if (advOpen) listOpen = false; }
    else if (act === 'toggleList') { listOpen = !listOpen; if (listOpen) { advOpen = false; diagOpen = false; } }
    else if (act === 'even') evenGroup(d);
    else if (act === 'undo') d.stops.pop();
    else if (act === 'reverse') d.stops.reverse();
    else if (act === 'clear') { draft = null; diagOpen = false; }
    else if (act === 'commit') { commit(); return true; }
    else if (act === 'edit') { edit(b.dataset.id); listOpen = false; }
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
    else if (key === 'cars') {
      const st = STOCKS[d.stock] && stocksForKind(kind, INFRA_EDGES).includes(d.stock) ? STOCKS[d.stock] : STOCKS[DEFAULT_STOCK_FOR_KIND[kind] || 'suburban'];
      d.consist = clamp(Math.round(v), 1, st.maxCars) / st.baseCars;
    }
    else if (key === 'first') d.first = clamp(Math.round(v), FIRST_HOUR_RANGE[0], FIRST_HOUR_RANGE[1]);
    else if (key === 'last') d.last = clamp(Math.round(v), LAST_HOUR_RANGE[0], LAST_HOUR_RANGE[1]);
    else if (key === 'surcharge') d.surcharge = clamp(Math.round(v) / 100, 0, SURCHARGE_MAX);
    else if (key === 'stock') d.stock = STOCKS[v] ? v : null;
    else if (key === 'offset') d.offsetMin = clamp(Math.round(v), 0, 59);
  }
  // ドラッグ中は再描画せずラベルだけ更新する（再描画するとスライダーがつかめなくなる）
  function rangeText(key, v, kind) {
    if (key === 'tph' || key === 'tphOff') return `${v}本/時（${headwayLabel(v)}）`;
    if (key === 'fare') return `${v}%`;
    if (key === 'cars') {
      const st = STOCKS[draft?.stock] && stocksForKind(kind, INFRA_EDGES).includes(draft.stock) ? STOCKS[draft.stock] : STOCKS[DEFAULT_STOCK_FOR_KIND[kind] || 'suburban'];
      return `${v}${st.unit}・定員${Math.round(st.capPerCar * v)}人`;
    }
    if (key === 'surcharge') return `+${v}%`;
    if (key === 'offset') return `${v}分`;
    return String(v);
  }

  function handleInput(e) {
    const sq = e.target.closest('[data-line-search]');
    if (sq) {
      const q = sq.value.trim().toLowerCase();
      const panel = sq.closest('.ln-list-panel');
      if (panel) {
        panel.querySelectorAll('.ln-item').forEach((row) => {
          const name = (row.dataset.lineName || '').toLowerCase();
          row.hidden = !!q && !name.includes(q);
        });
      }
      return true;
    }
    const r = e.target.closest('[data-line-range]');
    if (r) {
      const out = r.parentElement?.querySelector('[data-range-out]');
      if (out) out.textContent = rangeText(r.dataset.lineRange, Number(r.value), r.dataset.kind);
      return true;
    }
    const gi = e.target.closest('[data-line-group]');
    if (gi) { ensure().group = gi.value.slice(0, 40); return true; }
    const el = e.target.closest('[data-line-input]');
    if (!el) return false;
    ensure().name = el.value.slice(0, 24);
    return true;
  }

  // 系統一覧の名前欄で直接改名（確定時）
  function handleChange(e) {
    if (e.target.closest('[data-line-group]')) { redraw(); return true; }
    const r = e.target.closest('[data-line-range]');
    if (r && r.dataset.lineRange === 'stock') {
      ensure().stock = STOCKS[r.value] ? r.value : null;
      redraw();
      return true;
    }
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
    return `${t?.version || 0}:${diagOpen ? 'D' : ''}${advOpen ? 'A' : ''}${listOpen ? 'L' : ''}:${draft ? JSON.stringify({ ...draft, name: undefined }) : ''}`;
  }

  function summaryHTML() {
    const d = draft;
    if (isFerry(d) || (!d && lastMode === 'ferry')) return `<b>⛴️ 航路${d?.editId ? `の編集：${esc(d.name)}` : ''}</b>地図上の港（⚓）を順にクリックして寄港地を選択`;
    if (isBus(d) || (!d && lastMode === 'bus')) return `<b>🚌 路線バス${d?.editId ? `の編集：${esc(d.name)}` : ''}</b>交差点や駅を順にクリックして経路を選択（経路上クリックでバス停増減）`;
    if (d?.editId) return `<b>🚃 編集：${esc(d.name)}</b>地図上の駅をクリックで追加・再クリックで解除`;
    return '<b>🚃 運行系統</b>地図上の駅を順にクリックして停車駅を選択（細かい本数・編成は「⚙ 詳細」で調整）';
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
      ? d.stops.map((id, i) => `<span class="ln-stop" style="--lc:${d.color}">${i + 1}. ${esc(g.getNode(id)?.name || (g.getNode(id)?.mode === 'road' ? '交差点' : '?'))}</span>`).join('<span class="ln-arrow">→</span>')
      : `<span class="muted small">${isBus(d) ? '地図上の交差点・駅をクリックして経路を作る' : isFerry(d) ? '地図上の港（⚓）をクリックして寄港地を追加' : '地図上の駅をクリックして停車駅を追加'}</span>`;
    let info = '';
    if (p?.route?.valid && p.ferry) {
      const stk = STOCKS[p.stockId];
      const r = p.route;
      const cl = p.committed;
      info = `<div class="ln-info">航路 ${r.lengthKm.toFixed(0)}km・所要${Math.floor(r.timeMin / 60) ? `${Math.floor(r.timeMin / 60)}時間` : ''}${Math.round(r.timeMin % 60)}分・寄港${r.ports.length}港・待ち平均${Math.round(30 / Math.max(0.1, p.eff))}分<br>
        ${esc(stk.name)}（${stk.vmax}km/h・定員${stk.capPerCar}人） ${p.trains}隻・輸送力 ${formatPeople(p.capacity)}/日・運航費 <b>${formatYen(p.cost)}/年</b>${fleetLine(p)}${cl?.valid ? `<br>乗船 <b>${formatPeople(cl.ferryRiders || 0)}/日</b>` : ''}</div>`;
    } else if (p?.route?.valid && p.bus) {
      const stk = STOCKS[p.stockId];
      const r = p.route;
      const cl = p.committed;
      const man = r.busStops.filter((x) => !x.auto).length;
      const stNames = r.stations.map((id) => g.getNode(id)?.name).filter(Boolean);
      info = `<div class="ln-info">${r.lengthKm.toFixed(1)}km・所要${Math.round(r.timeMin)}分（表定${Math.round(r.lengthKm / Math.max(0.1, r.timeMin / 60))}km/h・渋滞込み）・バス停${r.busStops.length}か所${man ? `（手動 ${man}）` : ''}${(d.removedStops || []).length ? `・削除 ${(d.removedStops || []).length}` : ''}・待ち平均${(30 / Math.max(0.1, p.eff)).toFixed(1)}分<br>
        ${stNames.length ? `🚉 駅前に停車：${stNames.map(esc).join('・')}（駅へのフィーダーになります）` : '<span class="neg">⚠ 駅前を通っていません。駅の 350m 以内を通ると、バス停の周りから駅へ乗客を運べます</span>'}<br>
        ${esc(stk.name)}（定員${stk.capPerCar}人） ${p.trains}台・輸送力 ${formatPeople(p.capacity)}/日・運行費 <b>${formatYen(p.cost)}/年</b>・運賃 ${Math.round(BUS_FARE_YEN * d.fare)}円${fleetLine(p)}${cl?.valid ? `<br>利用 <b>${formatPeople(cl.busRiders || 0)}/日</b>` : ''}</div>`;
    } else if (p?.route?.valid) {
      const stk = STOCKS[p.stockId];
      const sched = p.route.timeMin > 0 ? Math.round(p.route.lengthKm / (p.route.timeMin / 60)) : 0;
      const cl = p.committed;
      const opsWarn = [];
      if (p.route.loop) opsWarn.push('<span class="pos">🔁 環状運転（終点で折り返さず、内回り・外回りで運転）</span>');
      if (cl?.turnLimit) opsWarn.push(`<span class="neg">⚠ 終点 ${esc(graph().getNode(cl.turnLimit.nodeId)?.name || '')} の折り返しは最大${cl.turnLimit.cap}本/時（この駅で折り返す系統の合計 ${Math.round(cl.turnLimit.tph)}本）。超えた分は運転できません → 駅を島式2面4線・ターミナルに拡張するか、途中駅で折り返す系統に分けましょう</span>`);
      const jDelay = (cl?.junctionDelays || []).reduce((a, j) => a + j.delayMin, 0);
      const passOnly = Math.round(((cl?.passDelayMin || 0) - jDelay) * 10) / 10;
      if (cl?.junctionLimit) opsWarn.push(`<span class="neg">⚠ 平面分岐 ${esc(graph().getNode(cl.junctionLimit.nodeId)?.name || '分岐点')} は最大${cl.junctionLimit.cap}本/時（支障する系統の合計 ${Math.round(cl.junctionLimit.tph)}本）。超えた分は運転できません → 分岐点を立体交差化しましょう</span>`);
      else if (jDelay > 0.3) {
        const wj = [...cl.junctionDelays].sort((a, b) => b.delayMin - a.delayMin)[0];
        opsWarn.push(`<span class="neg">⚠ 平面分岐での支障待ち +${Math.round(jDelay * 10) / 10}分（最大：${esc(graph().getNode(wj.nodeId)?.name || '分岐点')}）→ 分岐点を選んで立体交差化すると解消します</span>`);
      }
      if (passOnly > 0.4 && cl.overtakes?.length) {
        const worst = [...cl.overtakes].sort((a, b) => b.delayMin - a.delayMin)[0];
        const sl = transit()?.get(worst?.slowId);
        opsWarn.push(`<span class="neg">⚠ 待避できず遅い列車に詰まって +${passOnly}分（最大：${esc(sl?.name || '')}の後ろ、${esc(graph().getNode(worst?.fromId)?.name || '')}→${esc(graph().getNode(worst?.toId)?.name || '')}）→ 途中駅を島式2面4線（待避線）にするか、並走線（N）で線路を分けましょう</span>`);
      }
      if (cl && cl.stock && cl.stockOk === false) opsWarn.push('<span class="neg">⚠ この線路には選んだ車種は走れないため、既定の車種で運転しています</span>');
      const passN = p.route.passed?.length || 0;
      const singleWarn = p.worst && d.tph > p.worst.limit
        ? `<br><span class="neg">⚠ 単線区間（駅間${p.worst.timeMin.toFixed(1)}分）は行き違いのため最大${p.worst.limit}本/時。途中に駅を置くか複線化を</span>` : '';
      info = `<div class="ln-info">${p.route.lengthKm.toFixed(1)}km・所要${Math.round(p.route.timeMin)}分（表定${sched}km/h）・${p.route.stations.length}駅停車${passN ? `・<b>${passN}駅通過</b>` : ''}・待ち平均${(30 / Math.max(0.1, p.eff)).toFixed(1)}分（実効${p.eff}本/時）<br>
        ${esc(stk.name)}（最高${stk.vmax}km/h・加速${stk.accel}km/h/s） ${p.trains}編成×${p.cars}${stk.unit}（1編成 定員${Math.round(p.cap)}人）・輸送力 ${formatPeople(p.capacity)}/日・車両運行費 <b>${formatYen(p.cost)}/年</b>${fleetLine(p)}${singleWarn}${opsWarn.length ? `<br>${opsWarn.join('<br>')}` : ''}</div>`;
    } else if (p?.route) {
      info = `<div class="ln-info neg">${isBus(d) ? '一般道でつながっていません（高速道路はバスが走りません）' : isFerry(d) ? '寄港地はすべて港湾にしてください' : '停車駅の間で線路がつながっていません'}</div>`;
    }
    let quickInfo = '';
    if (p?.route?.valid) {
      const r = p.route;
      const mins = Math.round(r.timeMin || 0);
      const timeTxt = mins >= 60 ? `${Math.floor(mins / 60)}時間${mins % 60}分` : `${mins}分`;
      const stopCount = p.ferry ? `${r.ports.length}港` : p.bus ? `バス停${r.busStops.length}` : `${r.stations.length}駅${r.passed?.length ? `(${r.passed.length}通過)` : ''}`;
      quickInfo = `<div class="ln-quick-info"><b>${r.lengthKm.toFixed(1)}km</b>・${timeTxt}・${stopCount}・${tphLabel(svcOf(d))}・運行費 <b>${formatYen(p.cost)}/年</b></div>`;
    } else if (p?.route) {
      quickInfo = `<div class="ln-quick-info neg">⚠ ${isBus(d) ? '一般道でつながっていません（高速道路はバスが走りません）' : isFerry(d) ? '寄港地はすべて港湾にしてください' : '停車駅の間で線路がつながっていません'}</div>`;
    }
    const colors = LINE_COLORS.map((c) => `<button type="button" class="ln-color${c === d.color ? ' on' : ''}" data-line-act="color" data-v="${c}" style="background:${c}" title="${c}"></button>`).join('');
    const kind = p?.trainKind || 'rail';
    const stkSel = STOCKS[p?.stockId] || STOCKS[DEFAULT_STOCK_FOR_KIND[kind] || 'suburban'];
    const cars = Math.max(1, Math.round(stkSel.baseCars * (d.consist || 1)));
    const cs = { base: stkSel.baseCars, max: stkSel.maxCars, unit: stkSel.unit };
    const slider = (key, val, min, max, step, curForStep, stepV) => `<span class="ln-slider">
        <button type="button" class="mini-btn" data-line-act="step" data-k="${key}" data-cur="${curForStep}" data-v="${-stepV}" data-kind="${kind}"${curForStep <= min ? ' disabled' : ''}>−</button>
        <input type="range" data-line-range="${key}" data-kind="${kind}" min="${min}" max="${max}" step="${step}" value="${val}">
        <button type="button" class="mini-btn" data-line-act="step" data-k="${key}" data-cur="${curForStep}" data-v="${stepV}" data-kind="${kind}"${curForStep >= max ? ' disabled' : ''}>＋</button>
        <b data-range-out>${rangeText(key, val, kind)}</b></span>`;
    const hourSel = (key, val, [lo, hi]) => `<select data-line-range="${key}">${Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
      .map((h) => `<option value="${h}"${h === val ? ' selected' : ''}>${hourLabel(h)}</option>`).join('')}</select>`;
    const svc = svcOf(d);
    let advPanel = '';
    if (advOpen) {
      // 時間帯別の運転本数（trainsworld のダイヤ設定のように一日の流れを見える化）
      const maxT = Math.max(d.tph, d.tphOff ?? 0, 1);
      const bars = [];
      for (let h = 4; h < 26; h++) {
        const th = tphAtHour(svc, h);
        const peak = PEAK_HOURS.includes(h % 24);
        bars.push(`<i class="${th ? (peak ? 'pk' : '') : 'off'}" style="height:${th ? Math.max(8, (th / maxT) * 100) : 4}%;${th ? `background:${d.color}` : ''}" title="${hourLabel(h)}台：${th ? `${th}本（${headwayLabel(th)}）` : '運休'}"></i>`);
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
        ${nonRail(d) ? '' : `<div class="ln-row"><span class="dd-lbl">編成</span>${slider('cars', cars, 1, cs.max, 1, cars, 1)}<small class="muted">（標準${cs.base}${cs.unit}）</small></div>`}
        <div class="ln-row"><span class="dd-lbl" title="運賃体系（経営パネル）の運賃に掛ける割増・割引">割増・割引</span>${slider('fare', Math.round(d.fare * 100), FARE_MIN * 100, FARE_MAX * 100, 5, Math.round(d.fare * 100), 5)}<small class="muted">（標準100%）</small></div>
        <div class="ln-row"><span class="dd-lbl">プリセット</span><div class="seg">${Object.entries(PRESETS).map(([k, v]) => `<button type="button" data-line-act="preset" data-v="${k}" title="${v.title}">${v.label}</button>`).join('')}</div></div>
      </div>`;
      const extraRows = `${p?.allowed ? `<div class="ln-row"><span class="dd-lbl">車種</span><select data-line-range="stock">${p.allowed.map((k) => `<option value="${k}"${k === p.stockId ? ' selected' : ''}>${STOCKS[k].name}（${STOCKS[k].vmax}km/h・${STOCKS[k].capPerCar}人/${STOCKS[k].unit}）</option>`).join('')}</select></div>` : ''}
        ${SERVICE_TYPES[d.svcType]?.surcharge ? `<div class="ln-row"><span class="dd-lbl" title="特急料金・ライナー券。収入は増えるが、乗客は運賃が高いほど避ける">料金券</span>${slider('surcharge', Math.round((d.surcharge ?? DEFAULT_SURCHARGE[d.svcType] ?? 0) * 100), 0, SURCHARGE_MAX * 100, 10, Math.round((d.surcharge ?? DEFAULT_SURCHARGE[d.svcType] ?? 0) * 100), 10)}<small class="muted">（運賃への上乗せ）</small></div>` : ''}
        ${nonRail(d) ? '' : (() => {
          const groups = [...new Set((t.all() || []).map((l) => l.group).filter(Boolean))];
          const mates = groupMates(d);
          const ev = mates.length && d.editId ? headwayEvenness([...mates, { ...t.get(d.editId), tph: d.tph, offsetMin: d.offsetMin || 0 }]) : null;
          return `<div class="ln-row"><span class="dd-lbl" title="本線・区間運転・支線直通などをまとめて、損益・本数・発車間隔を比べる">グループ</span><input class="ln-name ln-group" data-line-group="1" list="lnGroups" maxlength="40" placeholder="例：本線系統（空欄＝なし）" value="${esc(d.group || '')}"><datalist id="lnGroups">${groups.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
            ${mates.length ? `<small class="muted">同じグループ ${mates.length} 系統${ev ? `・共通駅の等間隔度 <b class="${ev.evenness < 0.5 ? 'neg' : 'pos'}">${Math.round(ev.evenness * 100)}%</b>（最大${Math.round(ev.maxGap)}分あく）` : ''}</small> <button type="button" class="mini-btn" data-line-act="even" title="グループの発車時刻を等間隔になるようにずらす">🕒 等間隔に揃える</button>` : ''}</div>
            <div class="ln-row"><span class="dd-lbl" title="始発駅の発車時刻を毎時何分ずらすか（ダイヤグラムに反映）">発車のずらし</span>${slider('offset', d.offsetMin || 0, 0, 59, 1, d.offsetMin || 0, 1)}</div>`;
        })()}`;
      advPanel = `<div class="ln-drawer-body">${svcBox}${extraRows}${info}${sectionLoadHTML(d)}</div>`;
    }
    const diagPanel = diagOpen && p?.route?.valid && !p.bus && !p.ferry
      ? `<div class="ln-drawer-body"><div class="dg-box"><div class="dd-lbl">📈 ダイヤグラム（ラッシュ時の1時間・実線＝下り／破線＝上り・${d.tph}本/時・${SERVICE_TYPES[d.svcType || (d.express ? 'rapid' : 'local')].short}）</div>${diagramSVG(g, p.route, { tph: d.tph, color: d.color, overtakes: diagOvertakes(d), offsetMin: d.offsetMin || 0, others: groupMates(d).map((l) => ({ route: l.route, tph: l.tph, color: l.color, offsetMin: l.offsetMin || 0 })) })}${diagOvertakes(d).length ? '<p class="muted small"><span style="color:#ef4444">■</span> 追い越せず遅い列車の後ろを走る区間。途中駅を 2 面 4 線（待避線）にすると解消します</p>' : ''}</div></div>`
      : '';
    let listPanel = '';
    if (listOpen) {
      const list = t.all().map((l) => `<div class="ln-item${draft?.editId === l.id ? ' on' : ''}${l.valid === false ? ' bad' : ''}" data-line-name="${esc(l.name)}">
          <i style="background:${l.color}"${l.mode === 'bus' ? ' class="bus" title="路線バス"' : ''}></i><input type="text" class="ln-item-name" data-line-rename="${esc(l.id)}" value="${esc(l.name)}" maxlength="24" title="系統名（クリックして変更・Enterで確定）">
          <small>${l.valid === false ? '⚠ 不通' : `${(l.route?.lengthKm || 0).toFixed(1)}km・${tphLabel(l)}`}</small>
          <button type="button" class="mini-btn" data-line-act="edit" data-id="${esc(l.id)}">編集</button>
          <button type="button" class="mini-btn" data-line-act="delete" data-id="${esc(l.id)}" title="廃止">✕</button>
        </div>`).join('');
      listPanel = `<div class="ln-list-panel">
        <div class="ln-list-head"><span class="dd-lbl">運行中の系統（${t.size}）</span><input type="search" class="ln-search" data-line-search="1" placeholder="系統名で絞り込み…"></div>
        <div class="ln-list-scroll">${list || '<p class="muted small">まだ系統がありません</p>'}</div>
      </div>`;
    }
    const modeSeg = d.editId ? '' : `<div class="seg ln-seg-compact"><button type="button" data-line-act="mode" data-v="rail" class="${nonRail(d) ? '' : 'on'}">🚃 鉄道</button><button type="button" data-line-act="mode" data-v="bus" class="${isBus(d) ? 'on' : ''}">🚌 バス</button><button type="button" data-line-act="mode" data-v="ferry" class="${isFerry(d) ? 'on' : ''}">⛴️ 航路</button></div>`;
    const svcSeg = nonRail(d) ? '' : `<div class="seg ln-seg-compact">${SERVICE_TYPE_IDS.map((k) => `<button type="button" data-line-act="svc" data-v="${k}" class="${(d.svcType || (d.express ? 'rapid' : 'local')) === k ? 'on' : ''}" title="${SERVICE_TYPES[k].stopsAll ? '経路上の駅すべてに停車' : 'クリックした駅だけに停車して所要時間を短縮'}">${SERVICE_TYPES[k].short || SERVICE_TYPES[k].name}</button>`).join('')}</div>`;
    const editor = `<div class="ln-editor">
      ${advPanel}${diagPanel}${listPanel}
      <div class="ln-row ln-top-bar">
        ${modeSeg}
        ${svcSeg}
        <input data-line-input="1" class="ln-name" maxlength="24" placeholder="系統名（空欄で自動）" value="${esc(d.name)}">
        <div class="ln-colors">${colors}</div>
        <div class="ln-toggles">
          <button type="button" class="mini-btn ln-tab-btn${advOpen ? ' on' : ''}" data-line-act="toggleAdv" title="本数・編成・運賃・ダイヤ設定を開閉">⚙ 詳細 <small>${d.tph}本/時</small></button>
          <button type="button" class="mini-btn ln-tab-btn${listOpen ? ' on' : ''}" data-line-act="toggleList" title="運行中の系統一覧を開閉">📋 一覧 <small>${t.size}</small></button>
        </div>
      </div>
      <div class="ln-row ln-stops-bar">
        <div class="ln-stops">${stopChips}</div>
        <div class="ln-actions">
          <button type="button" class="mini-btn" data-line-act="undo"${d.stops.length ? '' : ' disabled'} title="直前の駅を取り消す">↶ 戻す</button>
          <button type="button" class="mini-btn" data-line-act="reverse"${d.stops.length > 1 ? '' : ' disabled'} title="駅順を反転">⇄</button>
          ${nonRail(d) ? '' : `<button type="button" class="mini-btn${diagOpen ? ' on' : ''}" data-line-act="diagram"${p?.route?.valid ? '' : ' disabled'} title="ダイヤグラムを表示">📈</button>`}
          <button type="button" class="mini-btn" data-line-act="clear">${d.editId ? '中止' : 'クリア'}</button>
          <button type="button" class="ln-commit" data-line-act="commit"${p?.route?.valid ? '' : ' disabled'}>${d.editId ? '変更を保存' : '✓ 運行開始'}</button>
        </div>
      </div>
      ${quickInfo}
    </div>`;
    return `<div class="ln-wrap">${editor}</div>`;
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
    reset() { draft = null; diagOpen = false; advOpen = false; listOpen = false; redraw(); },
    hasDraft: () => !!draft,
    routeClick,
    mode: () => (draft ? draft.mode || 'rail' : lastMode || 'rail'),
  };
}
