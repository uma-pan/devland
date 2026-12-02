// 毎月の計算：つながり（道と鉄道のまとまり）、需要、区画の成長、集落の自然な広がり、税と維持費
import { toXY, toLL, distKm, rng } from '../geo.js';
import { elevation } from '../terrain.js';
import { CAP, TAX, WAYS, era, START_YEAR, STATION_COST, SERVICES, NEEDS } from './data.js';
import { Grid, nearestRoadPoint, segDist } from './world.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 道どうし・線路どうしのつながりと、駅・港・集落を介したつながりをまとめる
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
  const year = START_YEAR + game.monthIndex / 12;
  const R = rng((game.monthIndex + 1) * 2654435761);
  const { comp, portComp } = components(w);
  const settleComp = new Map();
  for (const st of game.settlements) {
    const hit = nearestRoadPoint(w, [st.lon, st.lat], 0.4, (r) => WAYS[r.way].kind === 'road');
    if (hit) settleComp.set(st.id, comp.get(hit.road.id));
  }
  const hasSettle = new Set(settleComp.values());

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
  const imm = era.immigration(year);
  const yieldF = era.farmYield(year);
  const demand = new Map();
  for (const [c, a] of agg) {
    const port = portComp.has(c);
    // 区画の外で働く人（漁業・自分の畑・行商など）もいるので、住む人の35%は自分で働き口を持つとみなす
    const W = a.res * 0.5, J = a.C + a.I + a.A + a.res * 0.35;
    const food = a.A * 15 * yieldF;
    demand.set(c, {
      R: clamp((J - W) / Math.max(200, W) + imm * (port ? 1 : 0.35) + 0.05, -1, 1),
      C: clamp((a.res * 0.1 - a.C) / Math.max(30, a.res * 0.1), -1, 1),
      I: clamp((port ? 0.35 : 0.05) + (W - J) / Math.max(200, W) * 0.8 - a.I / Math.max(60, a.res * 0.3) * 0.4, -1, 1),
      A: clamp((a.res - food) / Math.max(100, a.res) + (port ? 0.15 : 0), -1, 1),
    });
  }

  // 首都：まわりの住宅・商業の需要が上がる
  const cap = game.capital != null ? game.settlements.find((s) => s.id === game.capital) : null;
  const capComp = cap ? settleComp.get(cap.id) : null;
  if (capComp != null && demand.has(capComp)) {
    const d = demand.get(capComp);
    d.R = clamp(d.R + 0.35, -1, 1); d.C = clamp(d.C + 0.35, -1, 1); d.I = clamp(d.I + 0.1, -1, 1);
  }
  // 地価：近くのにぎわいと駅、首都
  if (game.monthIndex % 3 === 0 || !game.valued || game.valuedCap !== game.capital) { landValue(w, cap); game.valued = true; game.valuedCap = game.capital; }

  // 公共の建物が届く範囲（区画ごとに、届いている建物の種類）
  if (game.monthIndex % 3 === 0 || game.coverDirty !== false) { coverage(w); game.coverDirty = false; }

  // 区画の成長
  const maxLv = era.maxLevel(year);
  for (const l of w.lots) {
    if (!l.zone) continue;
    const c = comp.get(l.road);
    const d = demand.get(c)?.[l.zone] ?? 0;
    const access = hasSettle.has(c) || portComp.has(c) ? 1 : 0.35;
    if (l.level === 0) {
      if (d > 0 && R() < 0.12 * d * access) l.level = 1;
    } else if (l.level < maxLv && d > -0.2) {
      const need = l.zone === 'A' ? 0.15 : 0.25 + l.level * 0.12; // 高い段階ほど地価が要る
      const svc = NEEDS[l.zone][l.level + 1];
      l.blocked = svc && !(l.cover && l.cover.has(svc)) ? svc : null;
      if (!l.blocked && l.value > need && R() < 0.006 * (l.value - need + 0.1) * (1 + d)) l.level++;
    } else if (d < -0.5 && R() < 0.01) l.level--;
  }

  // 手を入れていない集落は、需要に合わせて自然に広がる
  for (const st of game.settlements) {
    const c = settleComp.get(st.id);
    if (c == null) continue;
    const d = demand.get(c);
    if (!d) continue;
    const want = ['R', 'C', 'I', 'A'].filter((z) => d[z] > 0.05);
    if (!want.length) continue;
    const mine = w.lots.filter((l) => l.settlement === st.id);
    const pending = mine.filter((l) => l.zone && l.level === 0).length;
    const cand = mine.filter((l) => l.auto && !l.zone && !l.service);
    // まだ建っていない区画が多い間は、新しく塗らない
    const n = Math.max(0, Math.min(Math.ceil(1 + (agg.get(c)?.res || 0) / 8000), Math.ceil(4 + st.pop / 2000) - pending));
    cand.sort((a, b) => distKm(a.c, [st.lon, st.lat]) - distKm(b.c, [st.lon, st.lat]));
    for (let k = 0; k < Math.min(n, cand.length); k++) {
      // 中心の近くは住宅と商業、少し離れると工業、外側は農地になりやすい
      const dist = distKm(cand[k].c, [st.lon, st.lat]);
      const wt = { R: 1, C: dist < 0.8 ? 1.5 : 0.25, I: dist > 0.8 ? 1 : 0.15, A: dist > 1.5 ? 1.5 : 0.1 };
      let tot = 0; for (const z of want) tot += d[z] * wt[z];
      let u = R() * tot, pick = want[0];
      for (const z of want) { u -= d[z] * wt[z]; if (u <= 0) { pick = z; break; } }
      cand[k].zone = pick;
    }
    st.needRoad = cand.length < 6 && pending < 4 && d.R > 0.1;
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
  for (const r of w.roads) if (!r.auto) upkeep += (r.cost || 0) * 0.03;
  upkeep += w.stations.length * STATION_COST * 0.05;
  upkeep += w.ports.filter((p) => !p.initial).length * 1500;
  for (const l of w.lots) if (l.service) upkeep += SERVICES[l.service].upkeep;
  game.money += (tax - upkeep) / 12;

  // 全体の需要（人口の多いまとまりほど重く数える）
  const gd = { R: 0, C: 0, I: 0, A: 0 }; let wsum = 0;
  for (const [c, d] of demand) { const wgt = (agg.get(c).res || 0) + 50; wsum += wgt; for (const z in gd) gd[z] += d[z] * wgt; }
  if (wsum) for (const z in gd) gd[z] /= wsum;
  game.stats = { pop, jobs, tax, upkeep, demand: gd, demandByComp: demand, comp, portComp };
  game.monthIndex++;
}

function landValue(w, cap) {
  const capXY = cap ? toXY([cap.lon, cap.lat]) : null;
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
    if (capXY) { const d = Math.hypot(l.xy[0] - capXY[0], l.xy[1] - capXY[1]); if (d < 6) val += 0.3 * (1 - d / 6); }
    if (l.cover) for (const k of l.cover) val += SERVICES[k].value;
    l.value = clamp(val, 0, 1);
  }
}

// 集落から新しい道を伸ばす候補（陸で、なだらかな向き）
export function autoRoadPath(w, st, R) {
  const roads = w.roads.filter((r) => r.auto && r.settlement === st.id);
  if (!roads.length) return null;
  for (let tries = 0; tries < 12; tries++) {
    const r = roads[Math.floor(R() * roads.length)];
    const i = R() < 0.5 ? 0 : r.path.length - 1;
    const start = r.xy[i];
    const ang = R() * Math.PI * 2;
    const dir = [Math.cos(ang), Math.sin(ang)];
    const len = 0.5 + R() * 0.7;
    const h0 = elevation(...r.path[i]);
    if (h0 === undefined || Number.isNaN(h0)) continue;
    const pts = [r.path[i]];
    let okLen = 0;
    for (let t = 0.05; t <= len; t += 0.05) {
      const p = toLL([start[0] + dir[0] * t, start[1] + dir[1] * t]);
      const h = elevation(p[0], p[1]);
      if (h === undefined || Number.isNaN(h) || Math.abs(h - h0) > 40) break;
      // ほかの道に近づきすぎたら止める
      let close = false;
      if (t > 0.2) w.segGrid.near(toXY(p), 0.1, (sg) => { if (sg.road !== r) { const q = toXY(p); const dd = Math.min(Math.hypot(q[0] - sg.a[0], q[1] - sg.a[1]), Math.hypot(q[0] - sg.b[0], q[1] - sg.b[1])); if (dd < 0.12) { close = true; return false; } } });
      if (close) break;
      pts.push(p); okLen = t;
    }
    if (okLen >= 0.3) return pts;
  }
  return null;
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
