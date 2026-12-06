// 路線上を走る列車・自動車・トラックのアニメーション表示
// 交通シミュレーションの断面交通量に比例した密度で車両を配置し、混雑率に応じて減速させる
import { toXY, toLL } from '../geo.js';
import { INFRA_EDGES } from '../config/constants.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const MAX_VEHICLES = 700;
const MIN_ZOOM = 9.2;
const FRAME_MS = 33;
const REBUILD_MS = 2500;

// 画面上の見かけの速さ（px/秒）：最高速度 120km/h の列車で約 70px/秒
const PX_PER_SEC_AT_120 = 70;

function vehicleClass(edge) {
  const def = INFRA_EDGES[edge.kind];
  if (def?.mode === 'rail') return edge.kind === 'shinkansen' ? 's' : 'r';
  return 'c';
}

export function createVehicleLayer(map) {
  let enabled = true;
  let getGraph = () => null;
  let getTransit = () => null;
  let trains = []; // 運行系統ごとの列車（系統カラーで描画）
  let lineGeom = new Map(); // lineId -> { sig, xy[], cum[], len, speedKmh }
  let vehicles = [];
  let geomCache = new Map(); // edgeId -> { xy[], cum[], len, ver }
  let lastGraphVer = -1;
  let lastRebuild = 0;
  let lastFrame = 0;
  let rafId = 0;
  let lastT = 0;
  let nextTid = 1;
  let follow = null; // { tid, lid }
  let onFollow = () => {};
  let lastFollowEmit = 0;

  function ensureLayers() {
    if (map.getSource('vehicles')) return;
    map.addSource('vehicles', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'vehicles',
      type: 'circle',
      source: 'vehicles',
      minzoom: MIN_ZOOM,
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          9, ['match', ['get', 'm'], 's', 2.6, 'r', 2.2, 't', 1.5, 1.2],
          14, ['match', ['get', 'm'], 's', 5.5, 'r', 4.8, 't', 3.2, 2.6],
        ],
        'circle-color': ['case', ['has', 'c'], ['get', 'c'], ['match', ['get', 'm'], 's', '#ec4899', 'r', '#2563eb', 't', '#a16207', '#f97316']],
        'circle-stroke-color': ['case', ['==', ['get', 'f'], 1], '#facc15', '#ffffff'],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 1.4],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, 0, MIN_ZOOM + 0.4, 0.95],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, 0, MIN_ZOOM + 0.4, 0.9],
        'circle-pitch-alignment': 'map',
      },
    });
  }

  function edgeGeom(e) {
    let g = geomCache.get(e.id);
    if (g && g.path === e.path) return g;
    const xy = e.path.map((p) => toXY(p));
    const cum = [0];
    for (let i = 1; i < xy.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
    }
    g = { path: e.path, xy, cum, len: cum[cum.length - 1] || 0.001 };
    geomCache.set(e.id, g);
    return g;
  }

  function pointAt(g, s, side) {
    const { xy, cum, len } = g;
    const d = Math.max(0, Math.min(len, s));
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid; else hi = mid;
    }
    const segLen = cum[hi] - cum[lo] || 1e-6;
    const t = (d - cum[lo]) / segLen;
    const a = xy[lo], b = xy[hi];
    const dx = (b[0] - a[0]) / segLen, dy = (b[1] - a[1]) / segLen;
    // 進行方向の左側へ少しずらして上下線・対向車線を分ける（日本は道路も鉄道も左側通行）
    const ox = -dy * side, oy = dx * side;
    return toLL([a[0] + (b[0] - a[0]) * t + ox, a[1] + (b[1] - a[1]) * t + oy]);
  }

  // 断面交通量から各エッジの目標車両数を決め、既存車両を維持しつつ増減させる
  function rebuild(graph) {
    const wants = [];
    let total = 0;
    for (const e of graph.edges.values()) {
      const cls = vehicleClass(e);
      // 系統管理下の線路は系統ごとの列車で描画する
      if (cls !== 'c' && e.serviceTph !== undefined) continue;
      const flow = (e.flowPassenger || 0) + (cls === 'c' ? (e.flowFreight || 0) * 1.2 : 0);
      if (flow < 50) continue;
      const perKm = cls === 'c' ? Math.min(3.2, flow / 7000) : Math.min(0.9, flow / 25000);
      const n = Math.max(1, Math.round(perKm * e.lengthKm));
      wants.push({ e, cls, n });
      total += n;
    }
    const scale = total > MAX_VEHICLES ? MAX_VEHICLES / total : 1;
    const byEdge = new Map();
    for (const v of vehicles) {
      if (!graph.getEdge(v.eid)) continue;
      if (!byEdge.has(v.eid)) byEdge.set(v.eid, []);
      byEdge.get(v.eid).push(v);
    }
    const next = [];
    for (const { e, cls, n } of wants) {
      const target = Math.max(scale < 1 ? 0 : 1, Math.round(n * scale));
      const have = byEdge.get(e.id) || [];
      const g = edgeGeom(e);
      for (let i = 0; i < target; i++) {
        if (i < have.length) { next.push(have[i]); continue; }
        const isTruck = cls === 'c' && Math.random() < Math.min(0.5, (e.flowFreight || 0) / Math.max(1, (e.flowPassenger || 0) + (e.flowFreight || 0)));
        next.push({
          eid: e.id,
          s: Math.random() * g.len,
          dir: e.oneway ? 1 : (Math.random() < 0.5 ? 1 : -1),
          m: isTruck ? 't' : cls,
          jitter: 0.85 + Math.random() * 0.3,
        });
      }
    }
    // 車両の移り先（隣接エッジ）で増えた分は次回の rebuild で調整される
    vehicles = next;
  }

  // 系統の経路（停車駅順のエッジ列）を1本の折れ線にする
  function routeGeom(graph, line) {
    const r = line.route;
    if (!line.valid || !r?.edgeIds?.length) return null;
    const sig = `${graph._version}:${r.edgeIds.join(',')}:${r.timeMin}`;
    const cached = lineGeom.get(line.id);
    if (cached && cached.sig === sig) return cached;
    const xy = [];
    r.edgeIds.forEach((id, i) => {
      const e = graph.getEdge(id);
      if (!e?.path) return;
      const pts = e.from === r.nodeIds[i] ? e.path : [...e.path].reverse();
      for (let k = xy.length ? 1 : 0; k < pts.length; k++) xy.push(toXY(pts[k]));
    });
    if (xy.length < 2) return null;
    const cum = [0];
    for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
    // 停車駅の位置（経路上の距離）：ノード座標に最も近い経路点で求める
    const stops = [];
    let k = 0;
    for (const nid of r.stations || []) {
      const n = graph.getNode(nid);
      if (!n) continue;
      const p = toXY(n.ll);
      let best = k, bd = Infinity;
      for (let i = k; i < xy.length; i++) {
        const d = Math.hypot(xy[i][0] - p[0], xy[i][1] - p[1]);
        if (d < bd) { bd = d; best = i; }
      }
      k = best;
      stops.push({ s: cum[best], name: n.name || '駅' });
    }
    const g = { sig, path: null, xy, cum, stops, len: cum[cum.length - 1] || 0.001, speedKmh: Math.max(20, (r.lengthKm / Math.max(1, r.timeMin)) * 60) };
    lineGeom.set(line.id, g);
    return g;
  }

  // 本数 × 往復時間 から編成数を決め、往復サイクル上に等間隔で配置する
  function rebuildTrains(graph) {
    const transit = getTransit();
    if (!transit) { trains = []; return; }
    const prev = new Map();
    for (const t of trains) {
      if (!prev.has(t.lid)) prev.set(t.lid, []);
      prev.get(t.lid).push(t);
    }
    const next = [];
    for (const line of transit.all()) {
      const g = routeGeom(graph, line);
      if (!g) continue;
      const roundTripMin = (line.route.timeMin || 1) * 2 + 6;
      const n = Math.max(1, Math.min(36, Math.round((roundTripMin * line.tph) / 60)));
      const have = prev.get(line.id) || [];
      const cycle = g.len * 2;
      const base = have.length ? have[0].p : Math.random() * cycle;
      if (have.length === n && have[0].cycle === cycle) {
        for (const t of have) { t.c = line.color; next.push(t); }
        continue;
      }
      for (let i = 0; i < n; i++) next.push({ id: nextTid++, lid: line.id, p: (base + (i * cycle) / n) % cycle, cycle, c: line.color, m: line.trainKind === 'shinkansen' ? 's' : 'r' });
    }
    trains = next;
  }

  function pickNextEdge(graph, cur, nodeId) {
    const curDef = INFRA_EDGES[cur.kind];
    const cands = graph.edgesOf(nodeId).filter((x) => {
      if (x.id === cur.id) return false;
      const d = INFRA_EDGES[x.kind];
      if (!d || d.mode !== curDef?.mode) return false;
      if (d.mode === 'rail') return (d.railGroup || 'conventional') === (curDef.railGroup || 'conventional');
      // 一方通行（ランプなど）は描かれた向きにしか入れない
      if (x.oneway && x.from !== nodeId) return false;
      return true;
    });
    if (!cands.length) return null;
    return cands[Math.floor(Math.random() * cands.length)];
  }

  function tick(now) {
    rafId = 0;
    if (!enabled) return;
    rafId = requestAnimationFrame(tick);
    if (now - lastFrame < FRAME_MS) return;
    const dt = Math.min(0.1, (now - (lastT || now)) / 1000);
    lastT = now;
    lastFrame = now;
    const graph = getGraph();
    const src = map.getSource('vehicles');
    if (!graph || !src) return;
    const zoom = map.getZoom();
    if (zoom < MIN_ZOOM) {
      if (vehicles.length || trains.length) { vehicles = []; trains = []; src.setData(EMPTY); }
      return;
    }
    if (graph._version !== lastGraphVer || now - lastRebuild > REBUILD_MS) {
      if (graph._version !== lastGraphVer) geomCache = new Map();
      lastGraphVer = graph._version;
      lastRebuild = now;
      rebuild(graph);
      rebuildTrains(graph);
    }

    const c = map.getCenter();
    const kmPerPx = (40075 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180))) / (512 * Math.pow(2, zoom));
    const kmPerSecPerKmh = (PX_PER_SEC_AT_120 * kmPerPx) / 120;
    const side = Math.min(0.012, 4 * kmPerPx);
    const b = map.getBounds();
    const padLon = (b.getEast() - b.getWest()) * 0.1;
    const padLat = (b.getNorth() - b.getSouth()) * 0.1;
    const w = b.getWest() - padLon, ea = b.getEast() + padLon, so = b.getSouth() - padLat, no = b.getNorth() + padLat;

    const features = [];
    for (const v of vehicles) {
      let e = graph.getEdge(v.eid);
      if (!e) continue;
      let g = edgeGeom(e);
      const spd = (e.designSpeedKmh || INFRA_EDGES[e.kind]?.maxSpeedKmh || 60) * v.jitter / (1 + Math.pow(e.congestion || 0, 2) * 1.5);
      v.s += v.dir * spd * kmPerSecPerKmh * dt;
      if (v.s > g.len || v.s < 0) {
        const endNode = v.s > g.len ? e.to : e.from;
        const nx = pickNextEdge(graph, e, endNode);
        if (nx) {
          const ng = edgeGeom(nx);
          const startsAtFrom = nx.from === endNode;
          const over = v.s > g.len ? v.s - g.len : -v.s;
          v.eid = nx.id;
          v.dir = startsAtFrom ? 1 : -1;
          v.s = startsAtFrom ? Math.min(ng.len, over) : Math.max(0, ng.len - over);
          e = nx;
          g = ng;
        } else if (e.oneway) {
          // 一方通行の行き止まりでは折り返さず、始点から出直す
          v.dir = 1;
          v.s = 0;
        } else {
          v.dir = -v.dir;
          v.s = Math.max(0, Math.min(g.len, v.s));
        }
      }
      const ll = pointAt(g, v.s, side * v.dir);
      if (ll[0] < w || ll[0] > ea || ll[1] < so || ll[1] > no) continue;
      features.push({ type: 'Feature', properties: { m: v.m }, geometry: { type: 'Point', coordinates: ll } });
    }
    if (follow && !trains.some((t) => t.id === follow.tid)) {
      const alt = trains.find((t) => t.lid === follow.lid);
      if (alt) follow.tid = alt.id; else stopFollow();
    }
    let followed = null;
    for (const t of trains) {
      const g = lineGeom.get(t.lid);
      if (!g) continue;
      t.p = (t.p + g.speedKmh * kmPerSecPerKmh * dt) % t.cycle;
      const fwd = t.p < g.len;
      const s = fwd ? t.p : t.cycle - t.p;
      const ll = pointAt(g, s, side * (fwd ? 1 : -1));
      const isF = follow && t.id === follow.tid;
      if (isF) followed = { t, g, s, fwd, ll };
      if (!isF && (ll[0] < w || ll[0] > ea || ll[1] < so || ll[1] > no)) continue;
      features.push({ type: 'Feature', properties: { m: t.m, c: t.c, tid: t.id, lid: t.lid, f: isF ? 1 : 0 }, geometry: { type: 'Point', coordinates: ll } });
    }
    src.setData({ type: 'FeatureCollection', features });
    if (followed) {
      map.jumpTo({ center: followed.ll });
      if (now - lastFollowEmit > 250) {
        lastFollowEmit = now;
        const { g, s, fwd } = followed;
        const ahead = fwd ? g.stops.find((x) => x.s > s + 0.05) : [...g.stops].reverse().find((x) => x.s < s - 0.05);
        const bound = fwd ? g.stops[g.stops.length - 1] : g.stops[0];
        onFollow({ lineId: followed.t.lid, next: ahead?.name || null, nextKm: ahead ? Math.abs(ahead.s - s) : 0, bound: bound?.name || null, speedKmh: Math.round(g.speedKmh) });
      }
    }
  }

  function stopFollow() {
    if (!follow) return;
    follow = null;
    onFollow(null);
  }

  // クリック地点の列車を追跡（カメラが列車についていく）
  function followAt(point) {
    if (!map.getLayer('vehicles')) return false;
    const r = 8;
    const feats = map.queryRenderedFeatures([[point.x - r, point.y - r], [point.x + r, point.y + r]], { layers: ['vehicles'] });
    const f = feats.find((x) => x.properties?.tid);
    if (!f) return false;
    follow = { tid: Number(f.properties.tid), lid: f.properties.lid };
    if (map.getZoom() < 12) map.jumpTo({ zoom: 12.5 });
    return true;
  }

  map.on('dragstart', () => stopFollow());

  function start() {
    if (!rafId && enabled) {
      lastT = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  function setEnabled(next) {
    enabled = !!next;
    if (map.getLayer('vehicles')) map.setLayoutProperty('vehicles', 'visibility', enabled ? 'visible' : 'none');
    if (enabled) start();
    else {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      vehicles = [];
      trains = [];
      map.getSource('vehicles')?.setData(EMPTY);
    }
  }

  return {
    init(graphGetter, transitGetter = () => null) {
      getGraph = graphGetter;
      getTransit = transitGetter;
      ensureLayers();
      start();
    },
    reset() {
      vehicles = [];
      trains = [];
      lineGeom = new Map();
      geomCache = new Map();
      lastGraphVer = -1;
    },
    setEnabled,
    isEnabled: () => enabled,
    followAt,
    stopFollow,
    isFollowing: () => !!follow,
    setOnFollow(fn) { onFollow = fn || (() => {}); },
  };
}
