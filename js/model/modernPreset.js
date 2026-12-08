// 現代の日本（2026年再現）プリセットビルダー（DOM / MapLibre 非依存）
// 日本全国・東京圏・関西圏・北海道のいずれのリージョンでも共通データから自動クリップして構築する
import {
  MODERN_SHINKANSEN,
  MODERN_RAIL_LINES,
  MODERN_HIGHWAYS,
  MODERN_AIRPORTS,
  MODERN_DOMESTIC_AIR_LINKS,
  MODERN_URBAN_CENTERS,
  MODERN_AGRI_PLAINS,
} from '../config/modernJapan.js';
import { MESH_ZONES } from '../config/constants.js';
import { JAPAN_AREAS, JAPAN_AREA_IDS } from '../config/regions.js';
import { MILESTONES, DIFFICULTIES, SANDBOX_MONEY } from '../config/progression.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { toLL } from '../geo.js';
import { llToGrid } from './grid.js';
import { computeUtilities, UTILITY_IDS } from './utilities.js';
import { settleFleet } from './fleet.js';
import { applyTransitService } from './lines.js';
import { snapBuildingToRoad } from './roadSnap.js';

function inBounds(lon, lat, b, margin = 0.04) {
  if (!b) return true;
  return lon >= b.west + margin && lon <= b.east - margin && lat >= b.south + margin && lat <= b.north - margin;
}

// 方位角（-180..180度）が海側マスク [minDeg, maxDeg] に入るか
function inAngleRange(deg, range) {
  if (!range) return false;
  let [a, b] = range;
  let x = deg;
  // 180度跨ぎ（例: [145, 225]）に対応
  if (b > 180 && x < 0) x += 360;
  if (a < -180 && x > 0) x -= 360;
  return x >= a && x <= b;
}

// 角度差（度、0..180）
function angleDiffDeg(a, b) {
  let d = Math.abs(((a - b + 540) % 360) - 180);
  return d;
}

// 決定論的な軽量ハッシュ（0..1）：市街地の輪郭に自然な凹凸と用途混在を与える
function hash01(gx, gy) {
  let h = (gx * 374761393 + gy * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// 標高タイル先読み用の主要地点リストを返す（ブラウザ起動時の水域除外用）
export function modernTerrainTargets(region) {
  const b = region?.bounds;
  const targets = [];
  for (const c of MODERN_URBAN_CENTERS) {
    if (!inBounds(c.lon, c.lat, b, 0.02)) continue;
    // 主要都市は広めに、地方都市は中心周辺を先読み
    const km = c.hub ? 10 : 5;
    targets.push({ lon: c.lon, lat: c.lat, km, priority: c.rHigh });
  }
  targets.sort((a, b2) => b2.priority - a.priority);
  return targets;
}

// 現代の日本（2026年再現）データを game.world へ構築する
export function populateModernJapan(game, region, { sampleTerrain = false } = {}) {
  const { world } = game;
  const { graph, mesh, buildings, transit } = world;
  const b = region?.bounds;
  const isNationwide = !!region?.nationwide;

  // 1. 共有ノードマップ（駅・新幹線駅・IC の重複生成を防ぎ、乗換・系統ルーティングを確実にする）
  const nodeByKey = new Map();
  const getOrAddNode = (key, kind, name, lon, lat, extra = {}) => {
    let n = nodeByKey.get(key);
    if (n) return n;
    n = graph.addNode({ kind, ll: [lon, lat], name, ...extra });
    nodeByKey.set(key, n);
    return n;
  };

  // 2. 全国新幹線網（駅・高架複線・系統・車両基地）
  const shinkStationNodes = [];
  for (const line of MODERN_SHINKANSEN) {
    const visibleStops = line.stops.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (visibleStops.length < 2) continue;
    const stopIds = [];
    for (const [key, name, lon, lat] of visibleStops) {
      const n = getOrAddNode(key, 'shinkansen_station', name, lon, lat);
      stopIds.push(n.id);
      shinkStationNodes.push(n);
    }
    for (let i = 0; i < stopIds.length - 1; i++) {
      const a = graph.getNode(stopIds[i]);
      const c = graph.getNode(stopIds[i + 1]);
      if (!a || !c || a.id === c.id) continue;
      graph.addEdgePath([a.ll, c.ll], 'shinkansen', {
        fromNodeId: a.id,
        toNodeId: c.id,
        tracks: 2,
        grade: 'elevated',
        snapKm: 0,
      });
    }
    // 始点・終点に大型新幹線車両基地を配置
    const firstN = graph.getNode(stopIds[0]);
    const lastN = graph.getNode(stopIds[stopIds.length - 1]);
    if (firstN) firstN.depot = Math.max(firstN.depot || 0, 3);
    if (lastN) lastN.depot = Math.max(lastN.depot || 0, 3);

    transit.add({
      name: line.name,
      color: line.color,
      stops: stopIds,
      tph: line.tph,
      tphOff: line.tphOff,
      consist: line.consist,
      stock: line.stock || 'shinkansen',
    });
  }

  // 3. 主要都市圏の在来幹線・環状線・地下鉄・モノレール
  for (const line of MODERN_RAIL_LINES) {
    const visibleStops = line.stops.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (visibleStops.length < 2) continue;
    const stopIds = [];
    for (const [key, name, lon, lat] of visibleStops) {
      const n = getOrAddNode(key, 'station', name, lon, lat);
      stopIds.push(n.id);
    }
    const isFullLoop = !!line.loop && visibleStops.length === line.stops.length && stopIds.length >= 4;
    const segCount = isFullLoop ? stopIds.length : stopIds.length - 1;
    const tracks = line.kind === 'commuter_rail' ? 4 : line.kind === 'local_rail' ? 1 : 2;
    const grade = line.kind === 'subway' ? 'underground' : line.kind === 'monorail' ? 'elevated' : 'surface';

    for (let i = 0; i < segCount; i++) {
      const a = graph.getNode(stopIds[i]);
      const c = graph.getNode(stopIds[(i + 1) % stopIds.length]);
      if (!a || !c || a.id === c.id) continue;
      graph.addEdgePath([a.ll, c.ll], line.kind, {
        fromNodeId: a.id,
        toNodeId: c.id,
        tracks,
        grade,
        snapKm: 0,
      });
    }
    const depotNode = graph.getNode(stopIds[0]);
    if (depotNode) depotNode.depot = Math.max(depotNode.depot || 0, line.kind === 'commuter_rail' ? 3 : 2);

    const routeStops = isFullLoop ? [...stopIds, stopIds[0]] : stopIds;
    transit.add({
      name: line.name,
      color: line.color,
      stops: routeStops,
      tph: line.tph,
      tphOff: line.tphOff,
      consist: line.consist,
      stock: line.stock,
    });
  }

  // 4. 全国の主要高速道路網（IC＋高速道路）
  const icNodes = [];
  for (const hw of MODERN_HIGHWAYS) {
    const visibleNodes = hw.nodes.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (visibleNodes.length < 2) continue;
    const ids = [];
    for (const [key, name, lon, lat] of visibleNodes) {
      const n = getOrAddNode(key, 'ic', name, lon, lat);
      ids.push(n.id);
      icNodes.push(n);
    }
    for (let i = 0; i < ids.length - 1; i++) {
      const a = graph.getNode(ids[i]);
      const c = graph.getNode(ids[i + 1]);
      if (!a || !c || a.id === c.id) continue;
      graph.addEdgePath([a.ll, c.ll], 'highway', {
        fromNodeId: a.id,
        toNodeId: c.id,
        tracks: hw.tracks || 4,
        grade: 'elevated',
        snapKm: 0,
      });
    }
  }

  // 5. 主要空港＋国内幹線航空路線
  const airportById = new Map();
  for (const ap of MODERN_AIRPORTS) {
    if (!inBounds(ap.lon, ap.lat, b)) continue;
    const n = graph.addNode({
      id: ap.id,
      kind: 'airport',
      ll: [ap.lon, ap.lat],
      name: ap.name,
    });
    airportById.set(ap.id, n);
  }
  for (const [fromId, toId, flights, fare] of MODERN_DOMESTIC_AIR_LINKS) {
    const a = airportById.get(fromId);
    const c = airportById.get(toId);
    if (!a || !c) continue;
    if (!Array.isArray(a.airRoutes)) a.airRoutes = [];
    a.airRoutes.push({ to: `node:${c.id}`, flights, fare });
  }

  // 6. 主要都市の中心交差点＋郊外放射幹線網＋最寄り高速IC / 港 / 空港を結ぶ一般国道アクセス網
  // MAX_FEEDER_KM (4km) 以内に全市街地が収まるよう、半径3km超の都市圏には放射・副都心幹線ノードを配置する
  const accessNodeList = [...graph.nodes.values()];
  const hasNearbyAccess = (xy, minKm) => {
    const minD2 = minKm * minKm;
    for (let i = 0; i < accessNodeList.length; i++) {
      const n = accessNodeList[i];
      const dx = n.xy[0] - xy[0], dy = n.xy[1] - xy[1];
      if (dx * dx + dy * dy < minD2) return true;
    }
    return false;
  };
  const DIRS = ['東', '北東', '北', '北西', '西', '南西', '南', '南東'];

  const roadAnchors = [];
  for (const uc of MODERN_URBAN_CENTERS) {
    if (!inBounds(uc.lon, uc.lat, b)) continue;
    const anchor = graph.addNode({ kind: 'junction', ll: [uc.lon, uc.lat], name: `${uc.name}中央` });
    accessNodeList.push(anchor);
    const subAnchors = [anchor];
    roadAnchors.push({ uc, node: anchor, subAnchors });
    // 最寄り IC（25km以内）へ一般国道を接続
    let bestIc = null;
    let bestD2 = Infinity;
    for (let i = 0; i < icNodes.length; i++) {
      const ic = icNodes[i];
      const dx = (ic.xy[0] - anchor.xy[0]);
      const dy = (ic.xy[1] - anchor.xy[1]);
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2 && d2 <= 25 * 25) { bestD2 = d2; bestIc = ic; }
    }
    if (bestIc) {
      graph.addEdgePath([anchor.ll, bestIc.ll], 'arterial', {
        fromNodeId: anchor.id,
        toNodeId: bestIc.id,
        tracks: uc.hub ? 4 : 2,
        snapKm: 0,
      });
    } else {
      // 近くに高速ICがない地方都市も、中心部を貫く一般国道を敷いて道路接続 100% を保証する
      const endPt = [uc.lon + 0.015, uc.lat + 0.008];
      if (inBounds(endPt[0], endPt[1], b, 0.01)) {
        graph.addEdgePath([anchor.ll, endPt], 'arterial', {
          fromNodeId: anchor.id,
          tracks: 2,
          snapKm: 0,
        });
      }
    }

    // 広域都市圏の郊外アクセスを担保する放射幹線（海側方位は除外、既存駅・IC近傍は重複生成しない）
    const rKmMax = uc.rLow * 0.25;
    if (rKmMax > 3.2) {
      const rings = rKmMax > 7.4
        ? [Math.min(4.6, rKmMax * 0.48), Math.min(8.4, rKmMax * 0.80)]
        : [Math.min(4.4, rKmMax * 0.64)];
      const spokes = rKmMax > 6.5 ? 8 : 6;
      const ring1BySpoke = new Array(spokes).fill(null);
      for (let ri = 0; ri < rings.length; ri++) {
        const ringKm = rings[ri];
        for (let si = 0; si < spokes; si++) {
          const degRaw = (si * 360) / spokes;
          const deg = degRaw > 180 ? degRaw - 360 : degRaw;
          if (uc.sea && inAngleRange(deg, uc.sea)) continue;
          const rad = (deg * Math.PI) / 180;
          const xy = [anchor.xy[0] + Math.cos(rad) * ringKm, anchor.xy[1] + Math.sin(rad) * ringKm];
          const ll = toLL(xy);
          if (!inBounds(ll[0], ll[1], b, 0.03)) continue;
          if (hasNearbyAccess(xy, 2.75)) continue;
          const dirLabel = DIRS[Math.round(((degRaw % 360) / 45)) % 8];
          const sub = graph.addNode({ kind: 'junction', ll, name: `${uc.name}${dirLabel}${ri ? '外環' : '幹線'}` });
          accessNodeList.push(sub);
          subAnchors.push(sub);
          if (ri === 0) ring1BySpoke[si] = sub;
          const parent = (ri > 0 && ring1BySpoke[si]) ? ring1BySpoke[si] : anchor;
          graph.addEdgePath([parent.ll, sub.ll], 'arterial', {
            fromNodeId: parent.id,
            toNodeId: sub.id,
            tracks: uc.hub ? 4 : 2,
            snapKm: 0,
          });
        }
      }
    }
  }
  // 空港・港湾も最寄り都市アンカーまたはIC（35km以内）へ国道接続
  for (const n of graph.nodes.values()) {
    if (n.kind !== 'port' && n.kind !== 'airport') continue;
    let best = null;
    let bestD2 = 35 * 35;
    for (const r of roadAnchors) {
      const dx = r.node.xy[0] - n.xy[0], dy = r.node.xy[1] - n.xy[1];
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = r.node; }
    }
    for (const ic of icNodes) {
      const dx = ic.xy[0] - n.xy[0], dy = ic.xy[1] - n.xy[1];
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; best = ic; }
    }
    if (best) {
      graph.addEdgePath([n.ll, best.ll], 'arterial', {
        fromNodeId: n.id,
        toNodeId: best.id,
        tracks: 4,
        snapKm: 0,
      });
    }
  }

  // 7. 47都道府県・主要都市圏の 250m 市街地メッシュ生成（職住比 ~0.52 で需要バランスを安定化）
  const setCellPreset = (gx, gy, zone, dev, blv, popMult = 1) => {
    const zDef = MESH_ZONES[zone];
    if (!zDef) return null;
    const existing = mesh.get(gx, gy);
    if (existing) {
      // 既に高密度なセル（都心や他都市の高密度域）を低密度で上書きしない
      const curRank = existing.zone === 'O_HIGH' ? 5 : existing.zone === 'C_HIGH' ? 4 : existing.zone === 'R_HIGH' ? 3 : existing.zone === 'I_HEAVY' || existing.zone === 'I_LIGHT' ? 2 : 1;
      const nextRank = zone === 'O_HIGH' ? 5 : zone === 'C_HIGH' ? 4 : zone === 'R_HIGH' ? 3 : zone === 'I_HEAVY' || zone === 'I_LIGHT' ? 2 : 1;
      if (curRank > nextRank || (curRank === nextRank && existing.dev >= dev)) return existing;
    }
    const cell = mesh.getOrCreate(gx, gy, { sample: sampleTerrain });
    if (sampleTerrain && cell.terrain && (cell.terrain.isWater || cell.terrain.buildable <= 0)) {
      mesh.setZone(gx, gy, null);
      return null;
    }
    cell.zone = zone;
    cell.dev = Math.max(0.15, Math.min(0.95, dev));
    cell.blv = blv;
    cell.streetReach = zone === 'A' ? 0.5 : 1.0;
    cell.pop = Math.round(zDef.maxPop * cell.dev * popMult);
    cell.jobs.commercial = Math.round(zDef.maxJobs.commercial * cell.dev);
    cell.jobs.office = Math.round(zDef.maxJobs.office * cell.dev);
    cell.jobs.industry = Math.round(zDef.maxJobs.industry * cell.dev);
    cell.jobs.agriculture = Math.round(zDef.maxJobs.agriculture * cell.dev);
    cell.localRoadDensity = zone === 'A' ? cell.dev * 0.25 : Math.pow(cell.dev, 0.72);
    return cell;
  };

  for (const uc of MODERN_URBAN_CENTERS) {
    if (!inBounds(uc.lon, uc.lat, b)) continue;
    const [gx0, gy0] = llToGrid(uc.lon, uc.lat);
    const rMax = Math.round(uc.rLow * 1.04);
    const rCore = uc.rCore;
    const rHigh = Math.round(uc.rHigh * 1.04);
    // 初期開発度は平衡点付近に抑えて開始直後の急減を防ぐ
    const baseDev = Math.min(0.90, (uc.dev || 0.86) * 0.96);

    for (let dx = -rMax; dx <= rMax; dx++) {
      for (let dy = -rMax; dy <= rMax; dy++) {
        const d = Math.hypot(dx, dy);
        if (d > rMax) continue;
        const gx = gx0 + dx;
        const gy = gy0 + dy;
        const h = hash01(gx, gy);

        // 海側の方位角マスク（中心2セル以外を除外して東京湾・大阪湾・伊勢湾・瀬戸内海・博多湾等を守る）
        if (d > 2.2 && uc.sea) {
          const deg = Math.atan2(dy, dx) * (180 / Math.PI);
          if (inAngleRange(deg, uc.sea)) continue;
        }
        // 外縁を自然な有機的シルエットにする
        if (d > rMax * (0.89 + 0.13 * h)) continue;

        let zone;
        let dev;
        let blv;
        if (d <= rCore * 0.80) {
          zone = h < 0.88 ? 'O_HIGH' : 'C_HIGH';
          dev = baseDev * (0.93 + 0.07 * h);
          blv = uc.hub ? 5 : 4;
        } else if (d <= rCore * 1.32) {
          zone = h < 0.68 ? 'O_HIGH' : (h < 0.84 ? 'C_HIGH' : 'R_HIGH');
          dev = baseDev * (0.89 + 0.09 * h);
          blv = uc.hub ? 4 : 3;
        } else if (d <= rHigh) {
          // 中核市街地：中高層住宅を中心に副都心オフィス・駅前商業を織り交ぜる
          if (h < 0.11) {
            // 副都心・主要駅前の業務集積（丸の内・新宿・渋谷・新大阪・名駅・博多・みなとみらい相当）
            zone = 'O_HIGH';
            dev = baseDev * (0.85 + 0.10 * h);
            blv = 4;
          } else if (h < 0.145) {
            zone = 'C_HIGH';
            dev = baseDev * (0.82 + 0.10 * h);
            blv = 3;
          } else {
            zone = 'R_HIGH';
            const falloff = 1 - 0.12 * ((d - rCore) / Math.max(1, rHigh - rCore));
            dev = baseDev * falloff * (0.90 + 0.10 * h);
            blv = uc.hub ? 4 : 3;
          }
        } else {
          // 外縁部：地価が落ち着く郊外リングに準工業・物流・臨海工業と低層住宅を配置
          const deg = Math.atan2(dy, dx) * (180 / Math.PI);
          const nearInd = uc.ind !== undefined && (
            angleDiffDeg(deg, uc.ind) < 48
            || (uc.sea && (angleDiffDeg(deg, uc.sea[0]) < 26 || angleDiffDeg(deg, uc.sea[1]) < 26))
          );
          if ((nearInd && h < 0.58) || h < 0.28) {
            zone = (nearInd && h < 0.24) ? 'I_HEAVY' : 'I_LIGHT';
            dev = baseDev * (0.76 + 0.14 * h);
            blv = 2;
          } else if (h < 0.35) {
            zone = 'C_LOW';
            dev = baseDev * (0.74 + 0.14 * h);
            blv = 2;
          } else {
            zone = 'R_LOW';
            const falloff = 1 - 0.18 * ((d - rHigh) / Math.max(1, rMax - rHigh));
            dev = baseDev * falloff * (0.82 + 0.12 * h);
            blv = 2;
          }
        }
        setCellPreset(gx, gy, zone, dev, blv);
      }
    }
  }

  // 主要平野の農業地帯
  for (const ag of MODERN_AGRI_PLAINS) {
    if (!inBounds(ag.lon, ag.lat, b)) continue;
    const [gx0, gy0] = llToGrid(ag.lon, ag.lat);
    for (let dx = -ag.r; dx <= ag.r; dx++) {
      for (let dy = -ag.r; dy <= ag.r; dy++) {
        const d = Math.hypot(dx, dy);
        if (d > ag.r) continue;
        const gx = gx0 + dx, gy = gy0 + dy;
        if (mesh.has(gx, gy)) continue;
        const h = hash01(gx, gy);
        if (h < 0.22) continue;
        setCellPreset(gx, gy, 'A', 0.68 + 0.22 * h, 1);
      }
    }
  }

  const addSnappedBuilding = (kind, ll, name) => {
    const sn = snapBuildingToRoad(world, ll, kind, { searchKm: 2.5 });
    return buildings.add({
      kind,
      ll: sn ? sn.ll : ll,
      angle: sn ? sn.angle : 0,
      name,
    });
  };

  // 8. 主要都市のランドマーク＆広域公共サービス（副都心幹線ノードへ分散配置し1億人規模を安定カバー）
  for (const r of roadAnchors) {
    const uc = r.uc;
    const [lon, lat] = r.node.ll;
    const subs = r.subAnchors || [r.node];
    // 大都市ハブは複数配置し、郊外幹線アンカーにも分散して外縁部のサービス不足を防ぐ
    const copies = uc.rHigh >= 34 ? 4 : uc.rHigh >= 22 ? 2 : 1;
    if (uc.hub) {
      addSnappedBuilding('city_hall', [lon + 0.002, lat + 0.001], `${uc.name}庁舎`);
    }
    for (let k = 0; k < copies; k++) {
      const baseNode = subs[(k * Math.max(1, Math.floor(subs.length / copies))) % subs.length] || r.node;
      const [blon, blat] = baseNode.ll;
      const ox = k === 0 ? 0 : ((k % 2) * 0.003);
      const oy = k === 0 ? 0 : (Math.floor(k / 2) * 0.003);
      addSnappedBuilding('regional_hospital', [blon - 0.003 - ox, blat + 0.002 + oy], `${uc.name}医療センター${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_edu', [blon + 0.004 + ox, blat - 0.002 - oy], `${uc.name}学園都市${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_fire', [blon - 0.002 - ox, blat - 0.003 - oy], `${uc.name}防災センター${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_police', [blon + 0.001 + ox, blat + 0.003 + oy], `${uc.name}警察本部${copies > 1 ? k + 1 : ''}`);
    }
  }

  // 9. エリア別の初期ライフラインを需要に対して約 118% 充足するよう道路沿いへ自動配置
  const utilCheck = computeUtilities(world, { regional: isNationwide });
  const anchorsByArea = new Map();
  for (const r of roadAnchors) {
    const [lon, lat] = r.node.ll;
    const cell = mesh.get(...llToGrid(lon, lat));
    const aid = cell?._areaId;
    if (!aid) continue;
    let list = anchorsByArea.get(aid);
    if (!list) { list = []; anchorsByArea.set(aid, list); }
    list.push(r.node.ll);
  }

  const placeAreaUtilities = (areaId, demandObj, fallbackLL) => {
    const anchors = anchorsByArea.get(areaId);
    const pool = anchors?.length ? anchors : (roadAnchors.length ? roadAnchors.map((r) => r.node.ll) : [fallbackLL]);
    const specs = [
      { type: 'power', mega: 'mega_power_plant', std: 'power_plant', off: [0.004, -0.002] },
      { type: 'water', mega: 'regional_water', std: 'water_plant', off: [-0.004, 0.002] },
      { type: 'sewage', mega: 'regional_sewage', std: 'sewage_plant', off: [0.003, 0.003] },
      { type: 'garbage', mega: 'regional_waste', std: 'incinerator', off: [-0.003, -0.003] },
    ];
    for (const sp of specs) {
      const target = (demandObj[sp.type]?.demand || 0) * 1.18;
      let cur = demandObj[sp.type]?.supply || 0;
      const megaSup = SPECIAL_BUILDINGS[sp.mega].utility.supply;
      const stdSup = SPECIAL_BUILDINGS[sp.std].utility.supply;
      let idx = 0;
      while (cur < target && idx < 24) {
        const deficit = target - cur;
        const useMega = deficit >= stdSup * 2.2;
        const kind = useMega ? sp.mega : sp.std;
        const base = pool[idx % pool.length];
        const ring = Math.floor(idx / pool.length);
        const ll = [base[0] + sp.off[0] + ring * 0.003, base[1] + sp.off[1] - ring * 0.002];
        const areaName = JAPAN_AREAS[areaId]?.name || region.name;
        addSnappedBuilding(kind, ll, `${areaName}${SPECIAL_BUILDINGS[kind].short}${idx + 1}`);
        cur += useMega ? megaSup : stdSup;
        idx++;
      }
    }
  };

  if (isNationwide && utilCheck.byArea) {
    for (const aid of JAPAN_AREA_IDS) {
      const a = utilCheck.byArea[aid];
      if (!a?.active) continue;
      placeAreaUtilities(aid, a, JAPAN_AREAS[aid].center);
    }
  } else {
    placeAreaUtilities(region.id, utilCheck, region.initialCamera.center);
  }

  // 10. 運行系統を線路網へ反映し、初期車両を無償配備（初月赤字を防ぐ）
  applyTransitService(world, { fareScale: 1 });
  game.fleetReady = true;
  const savedMoneyBeforeFleet = game.money;
  settleFleet(game, { advanceMonth: false });
  game.money = savedMoneyBeforeFleet;

  // 11. 初期人口に応じて称号（milestoneIdx）と現代スタート資金を設定
  let totalPop = 0;
  for (const c of mesh.cells.values()) totalPop += c.pop || 0;
  let mIdx = 0;
  for (let i = 0; i < MILESTONES.length; i++) {
    if (totalPop >= MILESTONES[i].pop) mIdx = i;
  }
  game.milestoneIdx = mIdx;
  game.startMode = 'modern';

  const diff = DIFFICULTIES[game.difficulty];
  if (diff?.infiniteMoney) {
    game.money = SANDBOX_MONEY;
  } else {
    const scale = isNationwide ? 1.0 : Math.max(0.25, Math.min(0.6, totalPop / 60_000_000));
    const baseByDiff = { easy: 8e12, normal: 4e12, hard: 1.5e12 };
    game.money = Math.round((baseByDiff[game.difficulty] || 4e12) * scale);
  }

  return {
    pop: totalPop,
    cells: mesh.size,
    nodes: graph.nodes.size,
    edges: graph.edges.size,
    lines: transit.size,
    buildings: buildings.size,
  };
}
