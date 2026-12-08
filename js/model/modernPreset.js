// 現代の日本（2026年再現）プリセットビルダー（DOM / MapLibre 非依存）
// 国土数値情報の実データ（A16-20 DID・A29 全47都道府県用途地域・N02-25 鉄道・N06-25 高速道路・N10-24 1桁/2桁国道）
// から日本全国・東京圏・関西圏・北海道のいずれのリージョンでも自動クリップして構築する
import {
  MODERN_SHINKANSEN,
  MODERN_RAIL_LINES,
  MODERN_HIGHWAYS,
  MODERN_AIRPORTS,
  MODERN_DOMESTIC_AIR_LINKS,
  MODERN_URBAN_CENTERS,
  MODERN_AGRI_PLAINS,
} from '../config/modernJapan.js';
import { CELL_KM, MESH_ZONES } from '../config/constants.js';
import { JAPAN_AREAS, JAPAN_AREA_IDS } from '../config/regions.js';
import { MILESTONES, DIFFICULTIES, SANDBOX_MONEY } from '../config/progression.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { toLL, toXY } from '../geo.js';
import { llToGrid } from './grid.js';
import { computeUtilities } from './utilities.js';
import { settleFleet } from './fleet.js';
import { applyTransitService } from './lines.js';
import { snapBuildingToRoad } from './roadSnap.js';
import { LANDUSE_ZONES } from './modernData.js';

function inBounds(lon, lat, b, margin = 0.02) {
  if (!b) return true;
  return lon >= b.west + margin && lon <= b.east - margin && lat >= b.south + margin && lat <= b.north - margin;
}

// 標高タイル先読み用の主要地点リストを返す（ブラウザ起動時の水域除外用）
export function modernTerrainTargets(region) {
  const b = region?.bounds;
  const targets = [];
  for (const c of MODERN_URBAN_CENTERS) {
    if (!inBounds(c.lon, c.lat, b, 0.02)) continue;
    const km = c.hub ? 10 : 5;
    targets.push({ lon: c.lon, lat: c.lat, km, priority: c.rHigh });
  }
  targets.sort((a, b2) => b2.priority - a.priority);
  return targets;
}

// 高速空間索引（近傍ノード検索 O(1)）
function createNodeGrid(cellKm = 4.0) {
  const inv = 1 / cellKm;
  const buckets = new Map();
  const keyOf = (bx, by) => (bx + 1048576) * 2097152 + (by + 1048576);
  const add = (node) => {
    const k = keyOf(Math.floor(node.xy[0] * inv), Math.floor(node.xy[1] * inv));
    let arr = buckets.get(k);
    if (!arr) { arr = []; buckets.set(k, arr); }
    arr.push(node);
  };
  const nearest = (xy, maxKm, pred = null) => {
    const r = Math.ceil(maxKm * inv);
    const bx = Math.floor(xy[0] * inv);
    const by = Math.floor(xy[1] * inv);
    let best = null;
    let bestD2 = maxKm * maxKm;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const arr = buckets.get(keyOf(bx + dx, by + dy));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const n = arr[i];
          if (pred && !pred(n)) continue;
          const ddx = n.xy[0] - xy[0], ddy = n.xy[1] - xy[1];
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 < bestD2) { bestD2 = d2; best = n; }
        }
      }
    }
    return best;
  };
  return { add, nearest };
}

// 実データ版（国土数値情報 A16-20 / A29 / N02-25 / N06-25 / N10-24）の構築
function populateFromRealData(game, region, realData, { sampleTerrain = false } = {}) {
  const { world } = game;
  const { graph, mesh, buildings, transit } = world;
  const { landuse, infra } = realData;
  const b = region?.bounds;
  const isNationwide = !!region?.nationwide;

  const roadIndex = createNodeGrid(4.0);
  const allAccessIndex = createNodeGrid(4.0);

  // 1. 実線形・新幹線駅＆在来線・私鉄・地下鉄・モノレール駅（N02-25）
  const shinkIdMap = new Map();
  for (let i = 0; i < infra.shinkNodes.length; i++) {
    const [lon, lat, name] = infra.shinkNodes[i];
    if (!inBounds(lon, lat, b, 0.015)) continue;
    const n = graph.addNode({ kind: 'shinkansen_station', ll: [lon, lat], name: name || '新幹線駅' });
    shinkIdMap.set(i, n);
    allAccessIndex.add(n);
  }
  const railIdMap = new Map();
  for (let i = 0; i < infra.railNodes.length; i++) {
    const [lon, lat, name] = infra.railNodes[i];
    if (!inBounds(lon, lat, b, 0.015)) continue;
    const n = graph.addNode({ kind: 'station', ll: [lon, lat], name: name || '駅' });
    railIdMap.set(i, n);
    allAccessIndex.add(n);
  }

  // 実曲線アライメントの鉄道エッジを投入（交差・踏切再計算は最後に1回だけ実行）
  const validRailPairs = new Set();
  for (let i = 0; i < infra.railEdges.length; i++) {
    const [shink, u, v, kind, grade, tracks, path] = infra.railEdges[i];
    const mp = shink ? shinkIdMap : railIdMap;
    const nu = mp.get(u);
    const nv = mp.get(v);
    if (!nu || !nv || nu.id === nv.id) continue;
    const res = graph.addEdgePath(path, kind, {
      fromNodeId: nu.id,
      toNodeId: nv.id,
      tracks: tracks || 2,
      grade: grade || 'surface',
      snapKm: 0,
      deferInteractions: true,
    });
    if (res?.edge) {
      validRailPairs.add(`${nu.id}|${nv.id}`);
      validRailPairs.add(`${nv.id}|${nu.id}`);
    }
  }

  // 運行系統（新幹線・JR幹線・都市圏私鉄・地下鉄・モノレール）
  for (let i = 0; i < infra.transit.length; i++) {
    const [name, shink, color, rawStops, tph, tphOff, consist, stock] = infra.transit[i];
    const mp = shink ? shinkIdMap : railIdMap;
    // リージョン内に収まる最長の連続区間を抽出する
    let bestSeg = [];
    let curSeg = [];
    for (let k = 0; k < rawStops.length; k++) {
      const n = mp.get(rawStops[k]);
      if (!n) {
        if (curSeg.length > bestSeg.length) bestSeg = curSeg;
        curSeg = [];
        continue;
      }
      if (curSeg.length > 0) {
        const prev = curSeg[curSeg.length - 1];
        if (prev === n.id) continue;
        if (!validRailPairs.has(`${prev}|${n.id}`)) {
          if (curSeg.length > bestSeg.length) bestSeg = curSeg;
          curSeg = [n.id];
          continue;
        }
      }
      curSeg.push(n.id);
    }
    if (curSeg.length > bestSeg.length) bestSeg = curSeg;
    if (bestSeg.length < 2) continue;

    // 始点・終点に車両基地を配置
    const firstN = graph.getNode(bestSeg[0]);
    const lastN = graph.getNode(bestSeg[bestSeg.length - 1]);
    const depotLv = shink ? 3 : 2;
    if (firstN) firstN.depot = Math.max(firstN.depot || 0, depotLv);
    if (lastN) lastN.depot = Math.max(lastN.depot || 0, depotLv);

    transit.add({
      name,
      color,
      stops: bestSeg,
      tph,
      tphOff,
      consist,
      stock,
    });
  }

  // 2. 実線形・全国高速道路網（N06-25）
  const hwIdMap = new Map();
  for (let i = 0; i < infra.hwNodes.length; i++) {
    const [lon, lat, name] = infra.hwNodes[i];
    if (!inBounds(lon, lat, b, 0.015)) continue;
    const n = graph.addNode({ kind: 'ic', ll: [lon, lat], name: name || '' });
    hwIdMap.set(i, n);
    roadIndex.add(n);
    allAccessIndex.add(n);
  }
  for (let i = 0; i < infra.hwEdges.length; i++) {
    const [u, v, tracks, path] = infra.hwEdges[i];
    const nu = hwIdMap.get(u);
    const nv = hwIdMap.get(v);
    if (!nu || !nv || nu.id === nv.id) continue;
    graph.addEdgePath(path, 'highway', {
      fromNodeId: nu.id,
      toNodeId: nv.id,
      tracks: tracks || 4,
      grade: 'elevated',
      snapKm: 0,
      deferInteractions: true,
    });
  }

  // 3. 実線形・全国1桁・2桁国道（国道1号〜国道58号 全58路線・N10-24）
  const nrIdMap = new Map();
  for (let i = 0; i < infra.nrNodes.length; i++) {
    const [lon, lat, name] = infra.nrNodes[i];
    if (!inBounds(lon, lat, b, 0.015)) continue;
    const n = graph.addNode({ kind: 'junction', ll: [lon, lat], name: name || '' });
    nrIdMap.set(i, n);
    roadIndex.add(n);
    allAccessIndex.add(n);
  }
  for (let i = 0; i < infra.nrEdges.length; i++) {
    const [u, v, tracks, _num, path] = infra.nrEdges[i];
    const nu = nrIdMap.get(u);
    const nv = nrIdMap.get(v);
    if (!nu || !nv || nu.id === nv.id) continue;
    graph.addEdgePath(path, 'arterial', {
      fromNodeId: nu.id,
      toNodeId: nv.id,
      tracks: tracks || 2,
      snapKm: 0,
      deferInteractions: true,
    });
  }

  // 高速道路 IC と近接する一般国道ジャンクション（3.5km以内）を国道ランプで自動接続
  for (const ic of hwIdMap.values()) {
    const nr = roadIndex.nearest(ic.xy, 3.5, (n) => n.kind === 'junction');
    if (nr) {
      graph.addEdgePath([ic.ll, nr.ll], 'arterial', {
        fromNodeId: ic.id,
        toNodeId: nr.id,
        tracks: 2,
        snapKm: 0,
        deferInteractions: true,
      });
    }
  }

  // 4. 主要空港（20空港）＋国内幹線航空路線＋空港・港湾の国道接続
  const airportById = new Map();
  for (const ap of MODERN_AIRPORTS) {
    if (!inBounds(ap.lon, ap.lat, b)) continue;
    const n = graph.addNode({ id: ap.id, kind: 'airport', ll: [ap.lon, ap.lat], name: ap.name });
    airportById.set(ap.id, n);
    allAccessIndex.add(n);
  }
  for (const [fromId, toId, flights, fare] of MODERN_DOMESTIC_AIR_LINKS) {
    const a = airportById.get(fromId);
    const c = airportById.get(toId);
    if (!a || !c) continue;
    if (!Array.isArray(a.airRoutes)) a.airRoutes = [];
    a.airRoutes.push({ to: `node:${c.id}`, flights, fare });
  }
  for (const n of graph.nodes.values()) {
    if (n.kind !== 'port' && n.kind !== 'airport') continue;
    const nearRoad = roadIndex.nearest(n.xy, 35);
    if (nearRoad) {
      graph.addEdgePath([n.ll, nearRoad.ll], 'arterial', {
        fromNodeId: n.id,
        toNodeId: nearRoad.id,
        tracks: 4,
        snapKm: 0,
        deferInteractions: true,
      });
    }
  }

  // 5. 全国969市区町村の DID 都市アクセス補完（国道・駅から3.5km超の市中心へ一般国道アクセスを接続）
  const visibleDidCities = [];
  for (let i = 0; i < infra.didCities.length; i++) {
    const [name, lon, lat, pop, rKm] = infra.didCities[i];
    if (!inBounds(lon, lat, b, 0.02)) continue;
    const xy = toXY([lon, lat]);
    visibleDidCities.push({ name, lon, lat, pop, rKm, xy });
    const nearAny = allAccessIndex.nearest(xy, 3.6);
    if (!nearAny) {
      const anchor = graph.addNode({ kind: 'junction', ll: [lon, lat], name: `${name}中央` });
      roadIndex.add(anchor);
      allAccessIndex.add(anchor);
      const nearRoad = roadIndex.nearest(anchor.xy, 28, (n) => n.id !== anchor.id);
      if (nearRoad) {
        graph.addEdgePath([anchor.ll, nearRoad.ll], 'arterial', {
          fromNodeId: anchor.id,
          toNodeId: nearRoad.id,
          tracks: pop >= 100000 ? 4 : 2,
          snapKm: 0,
          deferInteractions: true,
        });
      } else {
        const endPt = [lon + 0.015, lat + 0.008];
        if (inBounds(endPt[0], endPt[1], b, 0.01)) {
          graph.addEdgePath([anchor.ll, endPt], 'arterial', {
            fromNodeId: anchor.id,
            tracks: 2,
            snapKm: 0,
            deferInteractions: true,
          });
        }
      }
    }
  }

  // 全エッジ投入後に踏切・交差判定を1回だけ一括実行
  graph.recomputeRoadRailInteractions();

  // 6. 実データ 250m 土地利用メッシュ（A16-20 DID ＋ 全47都道府県 A29 実用途地域 ＋ 主要平野農地）
  const { count, gx: gxArr, gy: gyArr, packed } = landuse;
  for (let i = 0; i < count; i++) {
    const gx = gxArr[i];
    const gy = gyArr[i];
    if (b) {
      const [lon, lat] = toLL([(gx + 0.5) * CELL_KM, (gy + 0.5) * CELL_KM]);
      if (lon < b.west + 0.01 || lon > b.east - 0.01 || lat < b.south + 0.01 || lat > b.north - 0.01) continue;
    }
    const pk = packed[i];
    const zone = LANDUSE_ZONES[pk & 7];
    const zDef = MESH_ZONES[zone];
    if (!zDef) continue;
    const dev = 0.20 + ((pk >> 3) / 31) * 0.72;
    const cell = mesh.getOrCreate(gx, gy, { sample: sampleTerrain });
    if (sampleTerrain && cell.terrain && (cell.terrain.isWater || cell.terrain.buildable <= 0)) {
      mesh.setZone(gx, gy, null);
      continue;
    }
    cell.zone = zone;
    cell.dev = dev;
    cell.blv = zone === 'O_HIGH' ? 5 : zone === 'C_HIGH' ? 4 : zone === 'R_HIGH' ? 3 : zone === 'A' ? 1 : 2;
    cell.streetReach = zone === 'A' ? 0.5 : 1.0;
    cell.pop = zDef.maxPop ? Math.round(zDef.maxPop * dev) : 0;
    cell.jobs.commercial = zDef.maxJobs.commercial ? Math.round(zDef.maxJobs.commercial * dev) : 0;
    cell.jobs.office = zDef.maxJobs.office ? Math.round(zDef.maxJobs.office * dev) : 0;
    cell.jobs.industry = zDef.maxJobs.industry ? Math.round(zDef.maxJobs.industry * dev) : 0;
    cell.jobs.agriculture = zDef.maxJobs.agriculture ? Math.round(zDef.maxJobs.agriculture * dev) : 0;
    cell.localRoadDensity = zone === 'A' ? dev * 0.25 : Math.pow(dev, 0.72);
  }

  const addSnappedBuilding = (kind, ll, name) => {
    const sn = snapBuildingToRoad(world, ll, kind, { searchKm: 3.5 });
    return buildings.add({
      kind,
      ll: sn ? sn.ll : ll,
      angle: sn ? sn.angle : 0,
      name,
    });
  };

  // 7. 全国47都道府県・主要都市圏の広域公共サービス配置（近傍クラスター人口に応じて定員を配分し高カバー率を維持）
  const placedSvc = []; // { xy, lon, lat, name, clusterPop }
  for (let i = 0; i < visibleDidCities.length; i++) {
    const c = visibleDidCities[i];
    const minDist = c.pop >= 400000 ? 10 : c.pop >= 150000 ? 16 : c.pop >= 50000 ? 22 : 30;
    const r2 = minDist * minDist;
    let host = null;
    let bestD2 = r2;
    for (let j = 0; j < placedSvc.length; j++) {
      const dx = placedSvc[j].xy[0] - c.xy[0], dy = placedSvc[j].xy[1] - c.xy[1];
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) { bestD2 = d2; host = placedSvc[j]; }
    }
    if (host) {
      host.clusterPop += c.pop;
    } else {
      placedSvc.push({ xy: c.xy, lon: c.lon, lat: c.lat, name: c.name, pop: c.pop, clusterPop: c.pop });
    }
  }

  for (let i = 0; i < placedSvc.length; i++) {
    const c = placedSvc[i];
    // 広域サービス1施設あたり定員350万人：クラスター実人口の約1.3倍を確保（1〜4基）
    const copies = Math.max(1, Math.min(4, Math.ceil((c.clusterPop * 1.35) / 3_500_000)));
    if (c.clusterPop >= 600000) {
      addSnappedBuilding('city_hall', [c.lon + 0.002, c.lat + 0.001], `${c.name}庁舎`);
    }
    for (let k = 0; k < copies; k++) {
      const ox = (k % 2) * 0.006;
      const oy = Math.floor(k / 2) * 0.006;
      addSnappedBuilding('regional_hospital', [c.lon - 0.003 - ox, c.lat + 0.002 + oy], `${c.name}医療センター${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_edu', [c.lon + 0.004 + ox, c.lat - 0.002 - oy], `${c.name}学園都市${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_fire', [c.lon - 0.002 - ox, c.lat - 0.003 - oy], `${c.name}防災センター${copies > 1 ? k + 1 : ''}`);
      addSnappedBuilding('regional_police', [c.lon + 0.001 + ox, c.lat + 0.003 + oy], `${c.name}警察本部${copies > 1 ? k + 1 : ''}`);
    }
  }

  // 8. エリア別ライフラインを需要の約 120% 充足するよう道路沿いへ自動配置
  const utilCheck = computeUtilities(world, { regional: isNationwide });
  const anchorsByArea = new Map();
  for (const c of visibleDidCities) {
    const cell = mesh.get(...llToGrid(c.lon, c.lat));
    const aid = cell?._areaId;
    if (!aid) continue;
    let list = anchorsByArea.get(aid);
    if (!list) { list = []; anchorsByArea.set(aid, list); }
    if (list.length < 16) list.push([c.lon, c.lat]);
  }
  const fallbackPool = visibleDidCities.length
    ? visibleDidCities.slice(0, 12).map((c) => [c.lon, c.lat])
    : [region.initialCamera.center];

  const placeAreaUtilities = (areaId, demandObj, fallbackLL) => {
    const anchors = anchorsByArea.get(areaId);
    const pool = anchors?.length ? anchors : (fallbackPool.length ? fallbackPool : [fallbackLL]);
    const specs = [
      { type: 'power', mega: 'mega_power_plant', std: 'power_plant', off: [0.004, -0.002] },
      { type: 'water', mega: 'regional_water', std: 'water_plant', off: [-0.004, 0.002] },
      { type: 'sewage', mega: 'regional_sewage', std: 'sewage_plant', off: [0.003, 0.003] },
      { type: 'garbage', mega: 'regional_waste', std: 'incinerator', off: [-0.003, -0.003] },
    ];
    for (const sp of specs) {
      const target = (demandObj[sp.type]?.demand || 0) * 1.22;
      let cur = demandObj[sp.type]?.supply || 0;
      const megaSup = SPECIAL_BUILDINGS[sp.mega].utility.supply;
      const stdSup = SPECIAL_BUILDINGS[sp.std].utility.supply;
      let idx = 0;
      while (cur < target && idx < 36) {
        const deficit = target - cur;
        const useMega = deficit >= stdSup * 2.2;
        const kind = useMega ? sp.mega : sp.std;
        const base = pool[idx % pool.length];
        const ring = Math.floor(idx / pool.length);
        const ll = [base[0] + sp.off[0] + ring * 0.004, base[1] + sp.off[1] - ring * 0.003];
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

  // 9. 運行系統反映・初期車両の無償配備・称号＆初期資金
  applyTransitService(world, { fareScale: 1 });
  game.fleetReady = true;
  const savedMoneyBeforeFleet = game.money;
  settleFleet(game, { advanceMonth: false });
  game.money = savedMoneyBeforeFleet;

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
    source: 'mlit-real',
  };
}

// 現代の日本（2026年再現）データを game.world へ構築する
// realData（loadModernJapanData() の戻り値）を渡すと実国土数値情報データから構築する
export function populateModernJapan(game, region, { sampleTerrain = false, realData = null } = {}) {
  if (realData?.landuse && realData?.infra) {
    return populateFromRealData(game, region, realData, { sampleTerrain });
  }
  // フォールバック：realData 未ロード時は軽量プリセットで構築
  const { world } = game;
  const { graph, mesh, buildings, transit } = world;
  const b = region?.bounds;
  const isNationwide = !!region?.nationwide;
  const nodeByKey = new Map();
  const getOrAddNode = (key, kind, name, lon, lat, extra = {}) => {
    let n = nodeByKey.get(key);
    if (n) return n;
    n = graph.addNode({ kind, ll: [lon, lat], name, ...extra });
    nodeByKey.set(key, n);
    return n;
  };
  for (const line of MODERN_SHINKANSEN) {
    const vs = line.stops.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (vs.length < 2) continue;
    const ids = vs.map(([k, nm, lon, lat]) => getOrAddNode(k, 'shinkansen_station', nm, lon, lat).id);
    for (let i = 0; i < ids.length - 1; i++) {
      const a = graph.getNode(ids[i]), c = graph.getNode(ids[i + 1]);
      if (a && c && a.id !== c.id) graph.addEdgePath([a.ll, c.ll], 'shinkansen', { fromNodeId: a.id, toNodeId: c.id, tracks: 2, grade: 'elevated', snapKm: 0, deferInteractions: true });
    }
    graph.getNode(ids[0]).depot = 3;
    graph.getNode(ids[ids.length - 1]).depot = 3;
    transit.add({ name: line.name, color: line.color, stops: ids, tph: line.tph, tphOff: line.tphOff, consist: line.consist, stock: line.stock || 'shinkansen' });
  }
  for (const line of MODERN_RAIL_LINES) {
    const vs = line.stops.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (vs.length < 2) continue;
    const ids = vs.map(([k, nm, lon, lat]) => getOrAddNode(k, 'station', nm, lon, lat).id);
    const loop = !!line.loop && vs.length === line.stops.length && ids.length >= 4;
    for (let i = 0; i < (loop ? ids.length : ids.length - 1); i++) {
      const a = graph.getNode(ids[i]), c = graph.getNode(ids[(i + 1) % ids.length]);
      if (a && c && a.id !== c.id) graph.addEdgePath([a.ll, c.ll], line.kind, { fromNodeId: a.id, toNodeId: c.id, tracks: 2, grade: line.kind === 'subway' ? 'underground' : 'surface', snapKm: 0, deferInteractions: true });
    }
    graph.getNode(ids[0]).depot = 2;
    transit.add({ name: line.name, color: line.color, stops: loop ? [...ids, ids[0]] : ids, tph: line.tph, tphOff: line.tphOff, consist: line.consist, stock: line.stock });
  }
  for (const hw of MODERN_HIGHWAYS) {
    const vn = hw.nodes.filter(([, , lon, lat]) => inBounds(lon, lat, b));
    if (vn.length < 2) continue;
    const ids = vn.map(([k, nm, lon, lat]) => getOrAddNode(k, 'ic', nm, lon, lat).id);
    for (let i = 0; i < ids.length - 1; i++) {
      const a = graph.getNode(ids[i]), c = graph.getNode(ids[i + 1]);
      if (a && c && a.id !== c.id) graph.addEdgePath([a.ll, c.ll], 'highway', { fromNodeId: a.id, toNodeId: c.id, tracks: hw.tracks || 4, grade: 'elevated', snapKm: 0, deferInteractions: true });
    }
  }
  graph.recomputeRoadRailInteractions();
  applyTransitService(world, { fareScale: 1 });
  game.fleetReady = true;
  game.startMode = 'modern';
  return { pop: 0, cells: mesh.size, nodes: graph.nodes.size, edges: graph.edges.size, lines: transit.size, buildings: buildings.size, source: 'fallback' };
}
