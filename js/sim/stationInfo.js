// 駅の建設候補地の情報：線路沿いの前後の駅までの距離と、駅勢圏の需要（人口・従業者・新規カバー）
import { INFRA_EDGES, INFRA_NODES } from '../config/constants.js';
import { toXY } from '../geo.js';
import { totalJobs } from '../model/grid.js';

const isStation = (n) => n && (n.kind === 'station' || n.kind === 'shinkansen_station');

// 鉄道エッジ上の点（hit: findNearestEdgePoint の結果）から、線路沿いに両方向の最寄り駅を探す
export function neighborStations(graph, hit) {
  const e = hit.edge;
  const xy = e.xy || e.path.map(toXY);
  // 点から edge.from 側・edge.to 側までの線路長
  let toFrom = 0;
  for (let i = 0; i < hit.segIdx; i++) toFrom += Math.hypot(xy[i + 1][0] - xy[i][0], xy[i + 1][1] - xy[i][1]);
  const seg = Math.hypot(xy[hit.segIdx + 1][0] - xy[hit.segIdx][0], xy[hit.segIdx + 1][1] - xy[hit.segIdx][1]);
  toFrom += seg * (hit.t || 0);
  toFrom = Math.min(toFrom, e.lengthKm);
  const toTo = Math.max(0, e.lengthKm - toFrom);

  // 線路のみを長さで辿る Dijkstra（駅に着いたらその先は探索しない）
  function search(startNode, startKm) {
    const dist = new Map([[startNode, startKm]]);
    const queue = [[startKm, startNode]];
    let best = null;
    while (queue.length) {
      queue.sort((a, b) => a[0] - b[0]);
      const [d, nid] = queue.shift();
      if (d > (dist.get(nid) ?? Infinity) + 1e-9) continue;
      if (best && d >= best.km) break;
      const n = graph.getNode(nid);
      if (isStation(n)) { best = { node: n, km: d }; continue; }
      for (const ed of graph.edgesOf(nid)) {
        if (ed.id === e.id) continue;
        if (INFRA_EDGES[ed.kind]?.mode !== 'rail') continue;
        const other = ed.from === nid ? ed.to : ed.from;
        const nd = d + ed.lengthKm;
        if (nd < (dist.get(other) ?? Infinity) && nd < 300) {
          dist.set(other, nd);
          queue.push([nd, other]);
        }
      }
    }
    return best;
  }
  const a = search(e.from, toFrom);
  const b = search(e.to, toTo);
  return [a, b].filter(Boolean).sort((x, y) => x.km - y.km);
}

// 駅勢圏の需要。他の既存駅の勢圏と重なる分を除いた「新規カバー」も返す
export function catchmentDemand(world, ll, radiusKm, { excludeNodeId = null } = {}) {
  const { graph, mesh } = world;
  const others = [...graph.nodes.values()].filter((n) => isStation(n) && n.id !== excludeNodeId);
  let pop = 0, jobs = 0, newPop = 0, newJobs = 0, zoned = 0, zonedNew = 0;
  for (const [gx, gy] of mesh.gridCoordsInRadius(ll, radiusKm)) {
    const c = mesh.get(gx, gy);
    if (!c) continue;
    const p = c.pop || 0;
    const j = c.jobs ? totalJobs(c) : 0;
    const cx = c.xy || toXY(c.ll);
    const covered = others.some((n) => {
      const r = INFRA_NODES[n.kind]?.catchmentKm || 1.5;
      return Math.hypot(n.xy[0] - cx[0], n.xy[1] - cx[1]) <= r;
    });
    pop += p;
    jobs += j;
    if (c.zone) zoned++;
    if (!covered) {
      newPop += p;
      newJobs += j;
      if (c.zone) zonedNew++;
    }
  }
  return { pop: Math.round(pop), jobs: Math.round(jobs), newPop: Math.round(newPop), newJobs: Math.round(newJobs), zoned, zonedNew };
}

export function stationSiteInfo(world, hit, kind = 'station') {
  const radiusKm = INFRA_NODES[kind]?.catchmentKm || 1.5;
  return {
    radiusKm,
    neighbors: neighborStations(world.graph, hit),
    demand: catchmentDemand(world, hit.ll, radiusKm),
  };
}

// ノードから線路沿いに最寄りの駅（ノード自身が駅なら距離0）
export function nearestStationFromNode(graph, nodeId, maxKm = 120) {
  const start = graph.getNode(nodeId);
  if (!start) return null;
  if (isStation(start)) return { node: start, km: 0 };
  const dist = new Map([[nodeId, 0]]);
  const queue = [[0, nodeId]];
  while (queue.length) {
    queue.sort((a, b) => a[0] - b[0]);
    const [d, nid] = queue.shift();
    if (d > (dist.get(nid) ?? Infinity) + 1e-9) continue;
    const n = graph.getNode(nid);
    if (isStation(n)) return { node: n, km: d };
    for (const ed of graph.edgesOf(nid)) {
      if (INFRA_EDGES[ed.kind]?.mode !== 'rail') continue;
      const other = ed.from === nid ? ed.to : ed.from;
      const nd = d + ed.lengthKm;
      if (nd < (dist.get(other) ?? Infinity) && nd < maxKm) {
        dist.set(other, nd);
        queue.push([nd, other]);
      }
    }
  }
  return null;
}

// 駅の規模（ホーム・駅舎）。level が上がるほど処理容量（×level）と維持費が増える
export const STATION_LEVELS = [
  { level: 1, name: '相対式ホーム（2面2線）', costMult: 0 },
  { level: 2, name: '島式ホーム（2面4線）', costMult: 0.7 },
  { level: 3, name: '大規模ターミナル（4面8線）', costMult: 1.6 },
];
