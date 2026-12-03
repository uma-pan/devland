// 毎月の計算：つながり（道と鉄道のまとまり）、需要、区画の成長、地価、税と維持費
import { toXY, rng } from '../geo.js';
import { CAP, TAX, WAYS, MAX_LEVEL, IMMIGRATION_BASE, FARM_YIELD, STATION_COST, SERVICES, NEEDS } from './data.js';
import { nearestRoadPoint, segDist } from './world.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 道どうし・線路どうしのつながりと、駅・港を介したつながりをまとめる
export function components(w) {
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const r of w.roads) parent.set(r.id, r.id);
  // 道の点が、別の道（同じ種類）の線の上か近くにあればつなぐ（丁字路・十字路・延長）
  for (const r of w.roads) {
    const kind = WAYS[r.way].kind;
    for (let i = 0; i < r.xy.length; i++) {
      const p = r.xy[i];
      w.segGrid.near(p, 0.1, (sg) => {
        if (sg.road === r || WAYS[sg.road.way].kind !== kind) return;
        if (segDist(p, sg.a, sg.b) < 0.03) union(r.id, sg.road.id);
      });
    }
  }
  const attach = (ll, rKm, kind) => {
    const hit = nearestRoadPoint(w, ll, rKm, (road) => WAYS[road.way].kind === kind);
    return hit ? hit.road.id : null;
  };
  for (const st of w.stations) {
    const road = attach([st.lon, st.lat], 0.4, 'road');
    if (road != null) union(st.road, road);
  }
  const comp = new Map();
  for (const r of w.roads) comp.set(r.id, find(r.id));
  const portComp = new Set();
  for (const p of w.ports) { const r = attach([p.lon, p.lat], 0.6, 'road'); if (r != null) portComp.add(find(r)); }
  return { comp, portComp, find };
}

export function newStats() { return { pop: 0, jobs: 0, demand: { R: 0, C: 0, I: 0, A: 0 }, tax: 0, upkeep: 0 }; }

export function stepMonth(game) {
  const w = game.world;
  const R = rng((game.monthIndex + 1) * 2654435761);
  const { comp, portComp } = components(w);

  // まとまりごとの集計
  const agg = new Map();
  const A = (c) => { let a = agg.get(c); if (!a) { a = { res: 0, C: 0, I: 0, A: 0, lots: 0 }; agg.set(c, a); } return a; };
  for (const l of w.lots) {
    const c = comp.get(l.road);
    const a = A(c);
    a.lots++;
    if (l.zone === 'R') a.res += CAP.R[l.level];
    else if (l.zone) a[l.zone] += CAP[l.zone][l.level];
  }
  const imm = IMMIGRATION_BASE;
  const yieldF = FARM_YIELD;
  const demand = new Map();
  for (const [c, a] of agg) {
    const port = portComp.has(c);
    const W = a.res * 0.5, J = a.C + a.I + a.A + a.res * 0.35;
    const food = a.A * 15 * yieldF;
    demand.set(c, {
      R: clamp((J - W) / Math.max(200, W) + imm * (port ? 1 : 0.35) + 0.05, -1, 1),
      C: clamp((a.res * 0.1 - a.C) / Math.max(30, a.res * 0.1), -1, 1),
      I: clamp((port ? 0.35 : 0.05) + (W - J) / Math.max(200, W) * 0.8 - a.I / Math.max(60, a.res * 0.3) * 0.4, -1, 1),
      A: clamp((a.res - food) / Math.max(100, a.res) + (port ? 0.15 : 0), -1, 1),
    });
  }

  // 地価：近くのにぎわいと駅・公共施設
  if (game.monthIndex % 3 === 0 || !game.valued) { landValue(w); game.valued = true; }

  // 公共の建物が届く範囲（区画ごとに、届いている建物の種類）
  if (game.monthIndex % 3 === 0 || game.coverDirty !== false) { coverage(w); game.coverDirty = false; }

  // 区画の成長
  const maxLv = MAX_LEVEL;
  for (const l of w.lots) {
    if (!l.zone) continue;
    const c = comp.get(l.road);
    const d = demand.get(c)?.[l.zone] ?? 0;
    const access = portComp.has(c) ? 1 : 0.35;
    if (l.level === 0) {
      if (d > 0 && R() < 0.12 * d * access) l.level = 1;
    } else if (l.level < maxLv && d > -0.2) {
      const need = l.zone === 'A' ? 0.15 : 0.25 + l.level * 0.12; // 高い段階ほど地価が要る
      const svc = NEEDS[l.zone][l.level + 1];
      l.blocked = svc && !(l.cover && l.cover.has(svc)) ? svc : null;
      if (!l.blocked && l.value > need && R() < 0.006 * (l.value - need + 0.1) * (1 + d)) l.level++;
    } else if (d < -0.5 && R() < 0.01) l.level--;
  }

  // 人口・働き口・税・維持費
  let pop = 0, jobs = 0, tax = 0;
  for (const l of w.lots) {
    if (!l.zone || !l.level) continue;
    const v = CAP[l.zone][l.level];
    if (l.zone === 'R') pop += v; else jobs += v;
    tax += v * TAX[l.zone];
  }
  let upkeep = 0;
  for (const r of w.roads) upkeep += (r.cost || 0) * 0.03;
  upkeep += w.stations.length * STATION_COST * 0.05;
  upkeep += w.ports.filter((p) => !p.initial).length * 1500;
  for (const l of w.lots) if (l.service) upkeep += SERVICES[l.service].upkeep;
  game.money += (tax - upkeep) / 12;

  // 全体の需要（人口の多いまとまりほど重く数える。まだ開発前なら初期需要を表示）
  const gd = { R: 0, C: 0, I: 0, A: 0 }; let wsum = 0;
  for (const [c, d] of demand) { const wgt = (agg.get(c).res || 0) + 50; wsum += wgt; for (const z in gd) gd[z] += d[z] * wgt; }
  if (wsum) {
    for (const z in gd) gd[z] /= wsum;
  } else {
    gd.R = 0.5; gd.C = 0.15; gd.I = 0.4; gd.A = 0.15;
  }
  game.stats = { pop, jobs, tax, upkeep, demand: gd, demandByComp: demand, comp, portComp };
  game.monthIndex++;
}

function landValue(w) {
  // 0.5km のます目ごとのにぎわいを数え、近くのます目から足し合わせる
  const cell = 0.5;
  const act = new Map();
  const key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const l of w.lots) {
    if (!l.zone || !l.level) continue;
    const k = key(l.xy[0], l.xy[1]);
    act.set(k, (act.get(k) || 0) + CAP[l.zone][l.level] * (l.zone === 'C' ? 2 : 1));
  }
  // 駅の近くは、鉄道でつながった先のにぎわいも効く
  const stXY = w.stations.map((s) => toXY([s.lon, s.lat]));
  const railNet = new Map(); // 線路の id ごとの、駅のまわりのにぎわい
  w.stations.forEach((s, i) => {
    let a = 0;
    for (const l of w.lots) if (l.level && Math.hypot(l.xy[0] - stXY[i][0], l.xy[1] - stXY[i][1]) < 1) a += CAP[l.zone][l.level];
    railNet.set(s.road, (railNet.get(s.road) || 0) + a);
  });
  for (const l of w.lots) {
    const cx = Math.floor(l.xy[0] / cell), cy = Math.floor(l.xy[1] / cell);
    let v = 0;
    for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) {
      const a = act.get(`${cx + dx},${cy + dy}`);
      if (a) v += a * Math.exp(-Math.hypot(dx, dy) / 1.5);
    }
    let val = 1 - Math.exp(-v / 4000);
    for (let i = 0; i < stXY.length; i++) {
      const d = Math.hypot(l.xy[0] - stXY[i][0], l.xy[1] - stXY[i][1]);
      if (d < 0.8) val += 0.35 * (1 - d / 0.8) * (1 - Math.exp(-(railNet.get(w.stations[i].road) || 0) / 15000));
    }
    if (l.cover) for (const k of l.cover) val += SERVICES[k].value;
    l.value = clamp(val, 0, 1);
  }
}

// 公共の建物が届いている区画に印を付ける
export function coverage(w) {
  for (const l of w.lots) l.cover = null;
  for (const b of w.lots) {
    if (!b.service) continue;
    const r = SERVICES[b.service].radius;
    w.lotGrid.near(b.xy, r, (l) => {
      if (Math.hypot(l.xy[0] - b.xy[0], l.xy[1] - b.xy[1]) > r) return;
      if (!l.cover) l.cover = new Set();
      l.cover.add(b.service);
    });
  }
}
