// 運輸事業の損益（運賃・通行料・施設使用料）と地方債（起債・償還・信用力）
// DOM 非依存。stepEconomy から路線収支を、stepSimulation から月次の元利償還を呼ぶ
import { BUS_FARE_YEN } from '../model/bus.js';
import { moduleCargoFee } from '../model/modules.js';
import { ferryFareYen } from '../model/ferry.js';
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import {
  TRANSIT_FARES,
  ROAD_TOLL_PER_VEH_KM,
  ROAD_TOLL_OP_SHARE,
  PERSONS_PER_CAR,
  FREIGHT_TOLL_MULT,
  HUB_FEES,
  DAYS_PER_YEAR,
  DIFFICULTIES,
  DEFAULT_DIFFICULTY,
  BOND_TERM_MONTHS,
  BOND_BASE_RATE,
  BOND_RISK_RATE,
  CREDIT_REVENUE_MULT,
} from '../config/progression.js';
import { TRAIN_SPECS, STATION_OP_SHARE, dailyTrains, effectiveTph } from '../config/transit.js';
import { STOCKS, DEFAULT_STOCK_FOR_KIND } from '../config/rollingStock.js';

// 有料区間か（鉄道全般・高規格道路）
export function isRevenueEdgeKind(kind) {
  const def = INFRA_EDGES[kind];
  if (!def) return false;
  if (def.mode === 'rail') return true;
  return def.mode === 'road' && !def.directAccess;
}

// 1エッジの年間損益（収入・運行費・維持費）を計算して edge に書き込む
// fareScale：運賃体系（初乗り・ゾーン・均一・乗継割引）による在来線の収入倍率（新幹線は対キロのまま）
export function evaluateEdgeFinance(e, fareScale = 1) {
  const def = INFRA_EDGES[e.kind];
  let revenue = 0;
  let opCost = 0;
  if (def?.mode === 'rail') {
    const f = TRANSIT_FARES[e.kind] || TRANSIT_FARES.rail;
    const fs = e.kind === 'shinkansen' ? 1 : fareScale;
    revenue = (e.flowPassenger || 0) * e.lengthKm * f.farePerKm * (e.fareMult || 1) * fs * DAYS_PER_YEAR;
    if (e.serviceTph !== undefined) {
      // 運行系統モデル：列車の運行費は系統側で計上し、ここでは駅業務費のみ
      opCost = revenue * STATION_OP_SHARE;
    } else {
      const trackScale = Math.max(1, (e.tracks || def.defaultTracks || 2) / 2);
      opCost = revenue * f.opShare + f.fixedPerKm * e.lengthKm * Math.sqrt(trackScale);
    }
  } else if (def?.mode === 'road' && !def.directAccess) {
    const veh = (e.flowPassenger || 0) / PERSONS_PER_CAR + (e.flowFreight || 0) * FREIGHT_TOLL_MULT;
    revenue = veh * e.lengthKm * ROAD_TOLL_PER_VEH_KM * DAYS_PER_YEAR;
    opCost = revenue * ROAD_TOLL_OP_SHARE;
  }
  e.revenue = Math.round(revenue);
  e.opCost = Math.round(opCost);
  e.profit = Math.round(revenue - opCost - (e.upkeep || 0));
  return e;
}

// 同一種別のエッジを「途中で分岐しない一本の路線区間」にまとめる（Union-Find）
function groupLines(graph) {
  const parent = new Map();
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const e of graph.edges.values()) if (isRevenueEdgeKind(e.kind)) parent.set(e.id, e.id);
  for (const nid of graph.nodes.keys()) {
    const inc = graph.edgesOf(nid).filter((e) => parent.has(e.id));
    const byKind = new Map();
    for (const e of inc) {
      if (!byKind.has(e.kind)) byKind.set(e.kind, []);
      byKind.get(e.kind).push(e);
    }
    for (const list of byKind.values()) {
      if (list.length === 2) union(list[0].id, list[1].id);
    }
  }
  const groups = new Map();
  for (const id of parent.keys()) {
    const r = find(id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(graph.getEdge(id));
  }
  return [...groups.values()];
}

function lineName(graph, edges) {
  const def = INFRA_EDGES[edges[0].kind];
  // 区間の端点（区間内での出現回数が1のノード）
  const count = new Map();
  for (const e of edges) {
    count.set(e.from, (count.get(e.from) || 0) + 1);
    count.set(e.to, (count.get(e.to) || 0) + 1);
  }
  const named = [];
  for (const nid of count.keys()) {
    const n = graph.getNode(nid);
    if (n && INFRA_NODES[n.kind]?.isFacility && n.name) named.push(n);
  }
  const ends = [...count.entries()].filter(([, c]) => c === 1).map(([id]) => graph.getNode(id)).filter(Boolean);
  const pickName = (end) => {
    if (!end) return null;
    if (INFRA_NODES[end.kind]?.isFacility && end.name) return end.name;
    let best = null, bestD = Infinity;
    for (const n of named) {
      const d = Math.hypot(n.xy[0] - end.xy[0], n.xy[1] - end.xy[1]);
      if (d < bestD) { bestD = d; best = n; }
    }
    return best ? best.name : null;
  };
  const a = pickName(ends[0]);
  const b = pickName(ends[1]);
  const short = def?.short || def?.name || '路線';
  if (a && b && a !== b) return `${short} ${a}〜${b}`;
  if (a) return `${short} ${a}方面`;
  return `${short}（${edges[0].id}）`;
}

// 全路線の損益を集計（stats へ載せる総額と、ランキング用の路線区間リスト）
// 運行系統ごとの損益：区間収入を本数比で按分し、列車の運行費（本数×列車km×単価）を計上
export function lineTrainCost(line) {
  if (!line.valid) return 0;
  const stock = STOCKS[line.stockId || line.stock] || STOCKS[DEFAULT_STOCK_FOR_KIND[line.trainKind] || 'suburban'];
  const trainKmPerYear = dailyTrains(line) * (line.turnFactor ?? 1) * 2 * line.route.lengthKm * DAYS_PER_YEAR;
  // 長編成ほど車両費は増えるが、運転士・保守の固定分があるため比例よりは緩やか
  const consistMult = 0.35 + 0.65 * (line.consist || 1);
  // 車両基地との回送費（assignDepots が計算）
  return Math.round(trainKmPerYear * stock.costPerCarKm * stock.baseCars * consistMult + (line.deadheadCost || 0));
}

function computeTransitLineFinance(graph, transit) {
  const out = [];
  for (const line of transit.all()) {
    let rev = 0, op = 0, up = 0, pkm = 0, maxFlow = 0, maxCong = 0;
    if (line.valid) {
      for (const id of line.route.edgeIds) {
        const e = graph.getEdge(id);
        if (!e || !(e.serviceTph > 0)) continue;
        const share = (line.effTph ?? effectiveTph(line)) / e.serviceTph;
        rev += e.revenue * share;
        op += e.opCost * share;
        up += (e.upkeep || 0) * share;
        pkm += (e.flowPassenger || 0) * e.lengthKm * share;
        maxFlow = Math.max(maxFlow, Math.round((e.flowPassenger || 0) * share));
        maxCong = Math.max(maxCong, e.congestion || 0);
      }
    }
    const isBus = line.mode === 'bus';
    // 路線バス：運賃収入＝1 日の乗車 × 基本運賃 × 運賃倍率（道路は一般財源で維持するので区間費用はなし）
    if (isBus && line.valid) rev += (line.busRiders || 0) * BUS_FARE_YEN * (line.fare || 1) * DAYS_PER_YEAR;
    const isFerry = line.mode === 'ferry';
    // フェリー：乗船客 × 航路長に応じた運賃（平均で航路の半分を乗ると見なす）
    if (isFerry && line.valid) rev += (line.ferryRiders || 0) * ferryFareYen(line.route.lengthKm / Math.max(1, line.route.ports.length - 1)) * (line.fare || 1) * DAYS_PER_YEAR;
    // 貨物系統：貨物の運賃収入（トンキロ比例）。旅客は乗せない
    const isFreight = !!STOCKS[line.stockId]?.freight;
    if (isFreight && line.valid) rev += line.freightRevenue || 0;
    const trainCost = lineTrainCost(line);
    op += trainCost;
    const km = line.valid ? line.route.lengthKm : 0;
    const midNode = line.valid ? graph.getNode(line.route.nodeIds[Math.floor(line.route.nodeIds.length / 2)]) : graph.getNode(line.stops[0]);
    let riders = isBus ? (line.busRiders || 0) * 2 : isFerry ? (line.ferryRiders || 0) * 2 : 0;
    if (line.valid && !isBus && !isFerry && !isFreight) {
      for (const sid of line.route.stations) {
        const n = graph.getNode(sid);
        if (n && n.serviceTph > 0) riders += (n.ridership || 0) * ((line.effTph ?? effectiveTph(line)) / n.serviceTph);
      }
    }
    out.push({
      id: line.id,
      lineId: line.id,
      kind: line.trainKind || 'rail',
      mode: isBus ? 'bus' : isFerry ? 'ferry' : isFreight ? 'freight' : 'rail',
      freightVol: Math.round(line.freightVolDay || 0),
      freightCap: line.freightCapDay || 0,
      freightTkm: Math.round(line.freightTkmDay || 0),
      name: line.name,
      color: line.color,
      tph: line.tph,
      tphOff: line.tphOff,
      first: line.first,
      last: line.last,
      fare: line.fare,
      consist: line.consist || 1,
      express: !!line.express,
      stockId: line.stockId || line.stock || null,
      group: line.group || null,
      offsetMin: line.offsetMin || 0,
      fleetCars: line.fleet?.cars || 0,
      fleetAgeY: line.fleet ? line.fleet.age / 12 : 0,
      depotId: line.depotId || null,
      deadheadKm: line.deadheadKm || 0,
      deadheadCost: line.deadheadCost || 0,
      svcType: line.svcType || (line.express ? 'rapid' : 'local'),
      turnLimit: line.turnLimit || null,
      passDelayMin: line.passDelayMin || 0,
      passed: line.valid ? (line.route.passed?.length || 0) : 0,
      valid: line.valid,
      edgeIds: line.valid ? [...line.route.edgeIds] : [],
      stations: line.valid ? line.route.stations.length : 0,
      lengthKm: km,
      timeMin: line.valid ? line.route.timeMin : 0,
      revenue: Math.round(rev),
      opCost: Math.round(op),
      trainCost,
      upkeep: Math.round(up),
      profit: Math.round(rev - op - up),
      avgFlow: km > 0 ? Math.round(pkm / km) : 0,
      maxFlow,
      maxCong,
      riders: Math.round(riders / 2),
      overTph: !!line.overTph,
      ll: midNode ? midNode.ll : [0, 0],
    });
  }
  return out;
}

// 区間ごとの損益（収益オーバーレイ用）：区間の収入−駅業務費−維持費から、
// そこを走る系統の列車運行費を系統長に対する区間長の比で按分して差し引く
export function allocateSectionProfit(graph, transit, transitLines = []) {
  for (const e of graph.edges.values()) e.trainCostAlloc = 0;
  if (transit) {
    const costOf = new Map(transitLines.map((l) => [l.id, l.trainCost]));
    for (const line of transit.all()) {
      if (!line.valid || line.mode === 'bus' || line.mode === 'ferry') continue;
      const tc = costOf.has(line.id) ? costOf.get(line.id) : lineTrainCost(line);
      const L = line.route.lengthKm || 0;
      if (!(tc > 0) || !(L > 0)) continue;
      for (const id of line.route.edgeIds) {
        const e = graph.getEdge(id);
        if (e) e.trainCostAlloc += (tc * e.lengthKm) / L;
      }
    }
  }
  for (const e of graph.edges.values()) {
    e.sectionProfit = isRevenueEdgeKind(e.kind) ? Math.round((e.profit || 0) - e.trainCostAlloc) : null;
  }
}

export function computeTransportFinance(graph, transit = null) {
  let revenue = 0;
  let opCost = 0;
  let railRevenue = 0;
  let tollRevenue = 0;
  const fareScale = Number.isFinite(graph.fareScale) ? graph.fareScale : 1;
  for (const e of graph.edges.values()) {
    evaluateEdgeFinance(e, fareScale);
    revenue += e.revenue;
    opCost += e.opCost;
    if (INFRA_EDGES[e.kind]?.mode === 'rail') railRevenue += e.revenue;
    else tollRevenue += e.revenue;
  }
  let hubRevenue = 0;
  for (const n of graph.nodes.values()) {
    const fee = HUB_FEES[n.kind];
    if (!fee) continue;
    // 貨物ターミナル・コンテナ埠頭があれば貨物の取扱料も入る
    const cargo = (n.kind === 'airport' ? n.airFreight : n.kind === 'port' ? n.portFreight : 0) || 0;
    n.cargoRevenue = Math.round(cargo * moduleCargoFee(n) * DAYS_PER_YEAR);
    const r = Math.round((n.ridership || 0) * fee * DAYS_PER_YEAR) + n.cargoRevenue;
    n.revenue = r;
    hubRevenue += r;
  }
  revenue += hubRevenue;
  // 国内航空路線（D10）：運賃収入と運航費
  const air = graph.airRoutes;
  const airRevenue = air ? air.revenue : 0;
  revenue += airRevenue;
  opCost += air ? air.cost : 0;

  const useTransit = !!transit;
  const transitLines = useTransit ? computeTransitLineFinance(graph, transit) : [];
  let busRevenue = 0;
  for (const l of transitLines) {
    opCost += l.trainCost;
    if (l.mode === 'bus' || l.mode === 'ferry' || l.mode === 'freight') busRevenue += l.revenue;
    if (l.mode === 'freight') railRevenue += l.revenue;
  }
  revenue += busRevenue;
  allocateSectionProfit(graph, transit, transitLines);

  const lines = groupLines(graph).filter((edges) => !useTransit || INFRA_EDGES[edges[0].kind]?.mode !== 'rail').map((edges) => {
    let rev = 0, op = 0, up = 0, km = 0, maxFlow = 0, pkm = 0;
    for (const e of edges) {
      rev += e.revenue;
      op += e.opCost;
      up += e.upkeep || 0;
      km += e.lengthKm;
      pkm += (e.flowPassenger || 0) * e.lengthKm;
      if ((e.flowPassenger || 0) > maxFlow) maxFlow = e.flowPassenger || 0;
    }
    const mid = edges[Math.floor(edges.length / 2)];
    const midLL = mid.path[Math.floor(mid.path.length / 2)];
    return {
      id: edges[0].id,
      kind: edges[0].kind,
      mode: INFRA_EDGES[edges[0].kind]?.mode,
      name: lineName(graph, edges),
      edgeIds: edges.map((e) => e.id),
      lengthKm: km,
      revenue: rev,
      opCost: op,
      upkeep: up,
      profit: rev - op - up,
      avgFlow: km > 0 ? Math.round(pkm / km) : 0,
      maxFlow,
      ll: midLL,
    };
  });

  return {
    revenue: Math.round(revenue),
    opCost: Math.round(opCost),
    railRevenue: Math.round(railRevenue),
    tollRevenue: Math.round(tollRevenue),
    hubRevenue,
    busRevenue: Math.round(busRevenue),
    airRevenue: Math.round(airRevenue),
    airCost: Math.round(air ? air.cost : 0),
    lines: [...transitLines, ...lines],
  };
}

// エッジIDから所属路線区間を引く
export function findLineOfEdge(lines, edgeId) {
  return (lines || []).find((l) => !l.lineId && l.edgeIds.includes(edgeId)) || null;
}

// ---------- 地方債 ----------
export function difficultyOf(game) {
  return DIFFICULTIES[game?.difficulty] || DIFFICULTIES[DEFAULT_DIFFICULTY];
}

export function totalDebt(game) {
  let d = 0;
  for (const b of game.bonds || []) d += b.balance;
  return d;
}

// 年間の経常収入（税 + 運輸収入）
function annualRevenue(game) {
  const s = game.stats || {};
  return (s.tax || 0) + (s.transitRevenue || 0);
}

export function creditInfo(game) {
  const diff = difficultyOf(game);
  const limit = Math.max(diff.minCreditLimit, annualRevenue(game) * CREDIT_REVENUE_MULT);
  const debt = totalDebt(game);
  const room = Math.max(0, limit - debt);
  const ratio = limit > 0 ? debt / limit : 1;
  const rating = ratio < 0.2 ? 'AAA' : ratio < 0.4 ? 'AA' : ratio < 0.6 ? 'A' : ratio < 0.8 ? 'BBB' : 'BB';
  return { limit, debt, room, ratio, rating };
}

// 次に発行する債券の年利（起債後の残高比率で上乗せ）
export function quoteBondRate(game, amount) {
  const diff = difficultyOf(game);
  const { limit, debt } = creditInfo(game);
  const after = limit > 0 ? Math.min(1.2, (debt + amount) / limit) : 1;
  return Math.max(0.004, BOND_BASE_RATE + diff.rateAdd + BOND_RISK_RATE * after * after);
}

function annuityPayment(principal, annualRate, months) {
  const r = annualRate / 12;
  if (r <= 0) return principal / months;
  return (principal * r) / (1 - Math.pow(1 + r, -months));
}

export function issueBond(game, amount) {
  const { room } = creditInfo(game);
  if (!(amount > 0)) return { ok: false, reason: 'invalid' };
  if (amount > room + 1) return { ok: false, reason: 'limit' };
  const rate = quoteBondRate(game, amount);
  if (!Array.isArray(game.bonds)) game.bonds = [];
  game.nextBondNum = (game.nextBondNum || 0) + 1;
  const bond = {
    id: `b${game.nextBondNum}`,
    principal: amount,
    balance: amount,
    rate,
    monthsLeft: BOND_TERM_MONTHS,
    payment: annuityPayment(amount, rate, BOND_TERM_MONTHS),
    issuedMonth: game.monthIndex || 0,
  };
  game.bonds.push(bond);
  game.money += amount;
  return { ok: true, bond };
}

export function repayBond(game, bondId) {
  const idx = (game.bonds || []).findIndex((b) => b.id === bondId);
  if (idx < 0) return { ok: false, reason: 'missing' };
  const b = game.bonds[idx];
  if (game.money < b.balance) return { ok: false, reason: 'money', need: b.balance };
  game.money -= b.balance;
  game.bonds.splice(idx, 1);
  return { ok: true, amount: b.balance };
}

// 月次の元利償還（stepSimulation から1ヶ月に1回だけ呼ぶ）
export function serviceDebt(game) {
  let paid = 0;
  let interest = 0;
  const keep = [];
  for (const b of game.bonds || []) {
    const i = b.balance * (b.rate / 12);
    const pay = Math.min(b.payment, b.balance + i);
    b.balance = Math.max(0, b.balance + i - pay);
    b.monthsLeft--;
    paid += pay;
    interest += i;
    if (b.balance > 1 && b.monthsLeft > 0) keep.push(b);
  }
  game.bonds = keep;
  game.money -= paid;
  return { paid, interest };
}

// 年額換算の元利償還見込み（UI表示用）
export function annualDebtService(game) {
  let p = 0;
  for (const b of game.bonds || []) p += b.payment * 12;
  return p;
}

// 駅間区間ごとの損益・乗車率（収益/乗車率オーバーレイの凡例ランキング用）
// 複数の系統が同じ駅間を走る場合は 1 区間にまとめる
export function rankSections(graph, transit) {
  const out = new Map();
  if (!transit) return [];
  for (const line of transit.all()) {
    if (!line.valid) continue;
    const { nodeIds, edgeIds } = line.route;
    const st = new Set(line.route.stations || []);
    let cur = null;
    const flush = (endNode) => {
      if (!cur || !cur.edges.length) return;
      const key = [...cur.edges].sort().join(',');
      if (!out.has(key)) {
        let profit = 0, km = 0, lf = 0, pax = 0;
        for (const id of cur.edges) {
          const e = graph.getEdge(id);
          if (!e) continue;
          profit += e.sectionProfit || 0;
          km += e.lengthKm || 0;
          lf = Math.max(lf, e.congestion || 0);
          pax = Math.max(pax, e.flowPassenger || 0);
        }
        const a = graph.getNode(cur.start), b = graph.getNode(endNode);
        const mid = graph.getEdge(cur.edges[Math.floor(cur.edges.length / 2)]);
        out.set(key, {
          name: `${a?.name || '分岐'}〜${b?.name || '分岐'}`,
          edgeIds: [...cur.edges],
          lines: [line.name],
          profit: Math.round(profit),
          km,
          pk: km > 0 ? profit / km : 0,
          lf,
          pax,
          ll: mid?.path?.[Math.floor(mid.path.length / 2)] || a?.ll || [0, 0],
        });
      } else if (!out.get(key).lines.includes(line.name)) out.get(key).lines.push(line.name);
    };
    for (let i = 0; i < edgeIds.length; i++) {
      if (!cur) cur = { start: nodeIds[i], edges: [] };
      cur.edges.push(edgeIds[i]);
      const nx = nodeIds[i + 1];
      if (st.has(nx) || i === edgeIds.length - 1) {
        flush(nx);
        cur = null;
      }
    }
  }
  return [...out.values()];
}
