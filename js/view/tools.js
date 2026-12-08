// 現代インフラ敷設・駅/IC/港/空港配置・250mメッシュゾーニング・撤去・Undo/Redo
import { distKm, arcThenStraight, headingAt, toXY, toLL } from '../geo.js';
import { elevation, sampleTerrain, ensureAround, ensurePath } from '../terrain.js';
import { corridorFrom, projectOnCorridor, planParallel, commitParallel, snapSToNode, PARALLEL_SPACING } from '../model/parallel.js';
import { INFRA_EDGES, INFRA_NODES, INFRA_GRADES, MESH_ZONES, levelLabel, CELL_KM } from '../config/constants.js';
import { PASSAGE_KINDS, passageCost, passageLengthKm } from '../model/passages.js';
import { DEPOT_LEVELS } from '../model/fleet.js';
import { FREIGHT_YARD_COST } from '../model/freight.js';
import { FLYOVER_COST } from '../model/operations.js';
import { ROAD_EXTRAS, JUNCTION_OPTIONS, extraCost } from '../model/roadDetails.js';
import { PLANT_COST, flattenCost, flattenCell, unflattenCell, setForest } from '../model/landMods.js';
import { MODULES } from '../model/modules.js';
import { SPECIAL_BUILDINGS, SPECIAL_BUILDING_LIST } from '../config/buildings.js';
import { suggestFacilityName } from '../config/places.js';
import { evaluateInfraEdge, evaluateUpgradeCost, resolveEdgeGrade } from '../model/cost.js';
import { edgeKindsCompatible, nodeAcceptsKind, normAngle } from '../model/graph.js';
import { hubFootprintPreview } from '../model/buildings.js';
import { snapBuildingToRoad, buildingFootprintRing } from '../model/roadSnap.js';
import { parseCellKey, gridCoordsAlongPath, gridCenterXY } from '../model/grid.js';
import { buildRefGraph, snapToRefGraph, traceRefPath } from '../model/refTrace.js';
import { REF_ROAD_LAYERS, REF_RAIL_LAYERS } from './mapLayers.js';
import { stationSiteInfo, nearestStationFromNode, STATION_LEVELS } from '../sim/stationInfo.js';
import { analyzeProfile, profileSVG } from '../model/profile.js';
import { planInterchange, buildInterchange, IC_FORMS, IC_FORM_IDS } from '../model/interchange.js';
import { planOverpass, buildOverpass } from '../model/overpass.js';
import { recordPlayerCell, recordPlayerBuilding, computeGraphAddedIds, applyPlayerGraphDelta } from '../model/playerDev.js';
import { JUNCTION_FORMS, formOf, formsFor, formCost, junctionType } from '../model/junctions.js';
import { emptySelection, selectionSize, collectInRect, mergeSelection, pruneSelection, summarizeSelection, planBulkUpgrade, normRect, BULK_OPS } from '../model/selection.js';

const EMPTY = { type: 'FeatureCollection', features: [] };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fc = (features) => ({ type: 'FeatureCollection', features });
const BRUSH_KM = { s: 0.25, m: 0.6, l: 1.2, r1: 0.6, r2: 0.6 };
// 沿道ブラシ（D6）：道路の中心線から塗る幅（片側 km）。r1＝沿道 1 列（約 250m）、r2＝2 列（約 500m）
const ROADSIDE_KM = { r1: 0.2, r2: 0.42 };
const isRoadsideBrush = (b) => b === 'r1' || b === 'r2';
// 撤去時に戻ってくる建設費の割合（用地・資材の売却）
const SALVAGE_RATE = 0.2;

function brushCircle(ll, rKm) {
  const pts = [];
  const cosLat = Math.max(0.2, Math.cos(ll[1] * Math.PI / 180));
  for (let k = 0; k <= 32; k++) {
    const a = (k / 32) * 2 * Math.PI;
    pts.push([ll[0] + (rKm * Math.cos(a)) / (111.32 * cosLat), ll[1] + (rKm * Math.sin(a)) / 110.574]);
  }
  return fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } }]);
}

function findCoast(ll, kmPerPx) {
  const maxKm = Math.max(1.5, kmPerPx * 25);
  const step = Math.max(0.1, maxKm / 15);
  const cosLat = Math.max(0.2, Math.cos(ll[1] * Math.PI / 180));
  const seaAt = (p) => { const h = elevation(p[0], p[1]); return h !== undefined && Number.isNaN(h); };
  const off = (p, dx, dy) => [p[0] + dx / (111.32 * cosLat), p[1] + dy / 110.574];
  let best = null;
  for (let dx = -maxKm; dx <= maxKm; dx += step) {
    for (let dy = -maxKm; dy <= maxKm; dy += step) {
      const d = Math.hypot(dx, dy);
      if (d > maxKm || (best && d >= best.d)) continue;
      const p = off(ll, dx, dy);
      const h = elevation(p[0], p[1]);
      if (h === undefined || Number.isNaN(h)) continue;
      const r = Math.max(0.15, step);
      if ([[r, 0], [-r, 0], [0, r], [0, -r]].some(([a, b]) => seaAt(off(p, a, b)))) best = { d, p };
    }
  }
  return best ? best.p : null;
}

export function createToolController({
  map,
  maplibregl,
  getGame,
  formatYen,
  log,
  onInspect,
  onChanged,
  onUIUpdate,
  checkLocked = () => null,
  onBuilt = () => {},
  onLinePick = () => {},
  getLineMode = () => 'rail',
  onLineRouteClick = () => false,
  onPickVehicle = () => false,
  sfx = () => {},
}) {
  let tool = 'view';
  const opt = {
    road: 'arterial',
    roadTracks: INFRA_EDGES.arterial.defaultTracks,
    roadSpeed: INFRA_EDGES.arterial.maxSpeedKmh,
    roadGrade: resolveEdgeGrade(INFRA_EDGES.arterial),
    rail: 'rail',
    railTracks: INFRA_EDGES.rail.defaultTracks,
    railSpeed: INFRA_EDGES.rail.maxSpeedKmh,
    railGrade: resolveEdgeGrade(INFRA_EDGES.rail),
    // 多段の高さ（D1）：高架・地下の層（1〜3）
    roadLevel: 1,
    railLevel: 1,
    facility: 'station',
    icForm: 'auto',
    hub: 'port',
    zone: 'R_LOW',
    brush: 'm',
    curve: 'smooth',
    trace: false,
    autoStation: false,
    plan: false,
    parallel: false,
    parSpacing: 'platform',
    parStations: true,
    bcat: 'civic',
    building: 'city_hall',
  };

  let history = [];
  let future = [];
  let chain = null;
  let preview = null;
  let shiftHeld = false;
  let altHeld = false;
  let lastMouse = null;
  let committing = false;
  let painting = null;
  let paintTimer = null;
  let brushActive = false;
  let snapActive = false;
  let mouseMoveRaf = 0;
  let pendingMouseEvent = null;
  let lastHoverCheck = 0;

  function setBrushData(data) {
    if (!data) {
      if (!brushActive) return;
      map.getSource('brush')?.setData(EMPTY);
      brushActive = false;
      return;
    }
    map.getSource('brush')?.setData(data);
    brushActive = true;
  }

  let lastSnapKey = null;
  const isRailKind = (k) => INFRA_EDGES[k]?.mode === 'rail';
  const midLL = (path) => path[Math.floor(path.length / 2)];
  function setSnapPoint(ll) {
    if (!ll) {
      if (!snapActive) return;
      map.getSource('snap')?.setData(EMPTY);
      snapActive = false;
      return;
    }
    map.getSource('snap')?.setData(fc([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: ll } }]));
    snapActive = true;
  }

  const speedTag = (() => {
    const el = document.createElement('div');
    el.className = 'speedtag';
    return new maplibregl.Marker({ element: el });
  })();

  const kmPerPx = (lat) => (40075 * Math.cos(lat * Math.PI / 180)) / (512 * Math.pow(2, map.getZoom()));
  const isTouchDevice = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  const pickPx = (base) => (isTouchDevice() ? Math.round(base * 1.55) : base);

  // ズーム倍率だけでなく2.5Dチルト時の遠近感も含めたカーソル位置の正確な 1px あたり距離(km)
  function localKmPerPx(lngLat) {
    const lng = Array.isArray(lngLat) ? lngLat[0] : lngLat.lng;
    const lat = Array.isArray(lngLat) ? lngLat[1] : lngLat.lat;
    if (typeof map.project === 'function' && typeof map.unproject === 'function') {
      try {
        const p = map.project([lng, lat]);
        const q = map.unproject([p.x + 10, p.y]);
        const d = distKm([lng, lat], [q.lng, q.lat]) / 10;
        if (Number.isFinite(d) && d > 0) return d;
      } catch (e) {
        // fallback to center zoom scale
      }
    }
    return kmPerPx(lat);
  }

  // 画面ピクセル基準のスナップ半径(km)：拡大時は細かく、広域でも吸い寄せすぎないよう上限・下限を設定
  // 系統ツールでクリックできるノード：鉄道は駅、バスは一般道の交差点と駅
  function linePickFilter() {
    if (getLineMode() === 'ferry') return (n) => n.kind === 'port';
    if (getLineMode() !== 'bus') return (n) => n.kind === 'station' || n.kind === 'shinkansen_station';
    const g = getGame()?.world?.graph;
    if (!g) return () => false;
    return (n) => n.kind === 'station' || n.kind === 'shinkansen_station' || (n.mode === 'road' && n.kind === 'junction' && g.edgesOf(n.id).some((ed) => INFRA_EDGES[ed.kind]?.directAccess));
  }

  function snapKmAt(lngLat, px, { minKm = 0.004, maxKm = Infinity } = {}) {
    const raw = localKmPerPx(lngLat) * pickPx(px);
    return Math.max(minKm, Math.min(maxKm, raw));
  }

  const curEdgeKind = () => (tool === 'rail' ? opt.rail : opt.road);
  const curTracks = () => (tool === 'rail' ? opt.railTracks : opt.roadTracks);
  const curMaxSpeed = () => (tool === 'rail' ? opt.railSpeed : opt.roadSpeed);
  const curGrade = () => (tool === 'rail' ? opt.railGrade : opt.roadGrade);
  const curLevelPref = () => (tool === 'rail' ? opt.railLevel : opt.roadLevel);
  // 同じ層の既存の高架・地下とぶつからない層を自動で選ぶ（D1）
  function autoLevel(path, kind, grade) {
    const g = getGame()?.world?.graph;
    const gk = resolveEdgeGrade(INFRA_EDGES[kind], grade);
    if (!g || gk === 'surface') return { level: 0, bumped: false, conflicts: 0 };
    return g.freeLevelFor(path, gk, curLevelPref());
  }
  const tipEl = () => document.getElementById('tip');
  const mapEl = () => document.getElementById('map');

  // ---------- Undo / Redo ----------
  function doAction(a) {
    if (!a.already) a.do();
    history.push(a);
    if (history.length > 100) history.shift();
    future = [];
    onUIUpdate();
  }

  function undo() {
    const a = history.pop();
    if (!a) return;
    a.undo();
    future.push(a);
    if (chain) endChain();
    refreshPlans();
    onChanged({ mesh: true, graph: true, buildings: true, top: true, info: true });
    onUIUpdate();
  }

  function redo() {
    const game = getGame();
    const a = future.pop();
    if (!a || !game) return;
    if ((a.cost || 0) > game.money) {
      log('資金が不足しているためやり直せません');
      future.push(a);
      return;
    }
    a.do();
    history.push(a);
    refreshPlans();
    onChanged({ mesh: true, graph: true, buildings: true, top: true, info: true });
    onUIUpdate();
  }

  function clearHistory() {
    history = [];
    future = [];
    endChain();
    onUIUpdate();
  }

  // マイルストーン未達で解放されていない種別なら理由をログに出して true を返す
  function blockedByLock(kind) {
    const msg = checkLocked(kind);
    if (!msg) return false;
    log(msg);
    return true;
  }

  // グラフ変更をスナップショットで完全可逆にするラッパー
  function commitGraphAction(mutateFn, cost = 0) {
    const game = getGame();
    const g = game.world.graph;
    const before = g.serialize();
    const result = mutateFn(g);
    if (!result) return null;
    if (typeof cost === 'function') cost = cost(result);
    const after = g.serialize();
    const devDelta = computeGraphAddedIds(before, after);
    applyPlayerGraphDelta(game, devDelta);
    game.money -= cost;
    doAction({
      already: true,
      cost,
      do: () => {
        game.world.graph.deserialize(after);
        applyPlayerGraphDelta(game, devDelta);
        game.money -= cost;
      },
      undo: () => {
        game.world.graph.deserialize(before);
        applyPlayerGraphDelta(game, devDelta, { undo: true });
        game.money += cost;
      },
    });
    return result;
  }

  // ---------- スナップ・命名 ----------
  function snapEdgeOrNode(lngLat, edgeKind, px = 12) {
    const g = getGame()?.world?.graph;
    if (!g) return null;
    const ll = [lngLat.lng, lngLat.lat];
    const rKm = snapKmAt(lngLat, px, { minKm: 0.004, maxKm: 1.2 });
    const mode = INFRA_EDGES[edgeKind].mode;
    const nearChainStart = chain && distKm(chain.P, ll) < rKm * 1.4;

    const nHit = g.findNearestNode(ll, rKm, (n) => {
      if (chain?.fromNodeId && n.id === chain.fromNodeId) return false;
      if (n.mode !== mode) return false;
      return nodeAcceptsKind(g, n, edgeKind);
    });
    if (nHit) {
      const incs = g.edgesOf(nHit.node.id).filter((e) => edgeKindsCompatible(e.kind, edgeKind));
      // ランプは本線（高速）の向きに沿って分岐させる
      const inc = incs.find((e) => !INFRA_EDGES[e.kind]?.ramp) || incs[0];
      let heading = null;
      if (inc) {
        heading = inc.from === nHit.node.id ? headingAt(inc.path, 0) : headingAt(inc.path, inc.path.length - 1);
      }
      return { ll: nHit.node.ll, nodeId: nHit.node.id, heading, isSnap: true };
    }

    const eHit = g.findNearestEdgePoint(ll, rKm, (e) => {
      if (!edgeKindsCompatible(e.kind, edgeKind)) return false;
      // 分岐開始直後に元の路線へ吸い戻されるのを防ぐ
      if (nearChainStart && chain?.fromNodeId && (e.from === chain.fromNodeId || e.to === chain.fromNodeId)) return false;
      return true;
    });
    if (eHit) {
      if (nearChainStart && distKm(chain.P, eHit.ll) < rKm * 0.9) return null;
      const endNode = eHit.atStart ? g.getNode(eHit.edge.from) : eHit.atEnd ? g.getNode(eHit.edge.to) : null;
      if (endNode && !nodeAcceptsKind(g, endNode, edgeKind)) return null;
      return { ll: eHit.ll, nodeId: null, heading: headingAt(eHit.edge.path, eHit.segIdx), isSnap: true };
    }
    return null;
  }

  // ---------- 既存プレイヤー道路のローカルグラフ化（路面電車・モノレールの道路なぞり用） ----------
  const playerRoadCache = { version: -1, graph: null };
  function getPlayerRoadTraceGraph() {
    const g = getGame()?.world?.graph;
    if (!g) return null;
    if (playerRoadCache.graph && playerRoadCache.version === g._version) {
      return playerRoadCache.graph;
    }
    const feats = [];
    for (const e of g.edges.values()) {
      if (e.mode !== 'road' || e.path.length < 2) continue;
      if (e.grade === 'underground') continue;
      feats.push({
        geometry: { type: 'LineString', coordinates: e.path },
        properties: { refLabel: `既存${INFRA_EDGES[e.kind]?.name || '道路'}` },
      });
    }
    playerRoadCache.version = g._version;
    playerRoadCache.graph = buildRefGraph(feats, { mergeKm: 0.015 });
    return playerRoadCache.graph;
  }

  // ---------- 現実の国道・高速・鉄道のローカルグラフ化＆スナップ ----------
  const refCache = { mode: null, graph: null, dirty: true, lastBuildAt: 0 };
  map.on('moveend', () => { refCache.dirty = true; });
  map.on('sourcedata', (e) => { if (e.sourceId === 'gsivt' && e.isSourceLoaded) refCache.dirty = true; });

  function refModeForKind(edgeKind) {
    const def = INFRA_EDGES[edgeKind];
    if (!def) return 'road';
    if (def.mode === 'rail') return def.canTraceRoad ? 'rail_road' : 'rail';
    return 'road';
  }

  function getRefGraph(mode) {
    const now = performance.now();
    const emptyRetry = refCache.graph && refCache.graph.size === 0 && now - refCache.lastBuildAt > 350;
    if (!refCache.dirty && !emptyRetry && refCache.mode === mode && refCache.graph) {
      return refCache.graph;
    }
    const candidateLayers = mode === 'rail_road'
      ? [...REF_RAIL_LAYERS, ...REF_ROAD_LAYERS]
      : (mode === 'rail' ? REF_RAIL_LAYERS : REF_ROAD_LAYERS);
    const activeLayers = candidateLayers.filter((id) => map.getLayer?.(id) && map.getLayoutProperty?.(id, 'visibility') !== 'none');
    let feats = [];
    if (activeLayers.length && typeof map.queryRenderedFeatures === 'function') {
      try {
        feats = map.queryRenderedFeatures({ layers: activeLayers });
      } catch (e) {
        feats = [];
      }
    }
    const centerLat = map.getCenter?.()?.lat ?? 43.0;
    const mergeKm = Math.max(0.008, Math.min(0.16, kmPerPx(centerLat) * 4.0));
    refCache.mode = mode;
    refCache.graph = buildRefGraph(feats, { mergeKm });
    refCache.dirty = false;
    refCache.lastBuildAt = now;
    return refCache.graph;
  }

  function snapTargetForDraw(lngLat, edgeKind) {
    if (altHeld) return null;
    const existing = snapEdgeOrNode(lngLat, edgeKind);
    if (existing) return existing;
    if (shiftHeld) return null;

    // 路面電車・モノレールはプレイヤーが敷設した既存道路にも自動吸着してなぞれる
    if (INFRA_EDGES[edgeKind]?.canTraceRoad) {
      const prg = getPlayerRoadTraceGraph();
      if (prg && prg.size > 0) {
        const prKm = snapKmAt(lngLat, 16, { minKm: 0.008, maxKm: 1.2 });
        const prHit = snapToRefGraph(prg, [lngLat.lng, lngLat.lat], prKm);
        if (prHit) {
          return {
            ll: prHit.ll,
            nodeId: null,
            heading: prHit.heading,
            isSnap: false,
            isRoadTraceSnap: true,
            refLabel: prHit.label,
          };
        }
      }
    }

    if (!opt.trace) return null;
    const rg = getRefGraph(refModeForKind(edgeKind));
    const rKm = snapKmAt(lngLat, 16, { minKm: 0.006, maxKm: 1.5 });
    const rHit = snapToRefGraph(rg, [lngLat.lng, lngLat.lat], rKm);
    if (!rHit) return null;
    return {
      ll: rHit.ll,
      nodeId: null,
      heading: rHit.heading,
      isSnap: false, // 現実路線への吸着ではチェーンを終了せず連続なぞり可能にする
      isRefSnap: true,
      refLabel: rHit.label,
    };
  }

  function autoFacilityName(ll, kind) {
    const g = getGame().world.graph;
    const usedNames = new Set([...g.nodes.values()].map((n) => n.name).filter(Boolean));
    return suggestFacilityName({ ll, kind, usedNames, map });
  }

  // ---------- 骨格敷設（円弧＋直線 / 既存道路なぞり / 現実路線なぞり） ----------
  function showChainPoint(ll) {
    setSnapPoint(ll);
  }

  function startChain(lngLat) {
    const kind = curEdgeKind();
    const hit = snapTargetForDraw(lngLat, kind);
    const P = hit ? hit.ll : [lngLat.lng, lngLat.lat];
    chain = {
      P,
      h: null,
      fromTrack: hit ? hit.heading : null,
      fromNodeId: hit ? hit.nodeId : null,
      fromSnapKm: hit?.isSnap ? snapKmAt(lngLat, 12, { minKm: 0.006, maxKm: 0.25 }) : 0,
    };
    showChainPoint(P);
    onUIUpdate();
  }

  function currentHeading(T) {
    if (chain.h) return chain.h;
    if (!chain.fromTrack) return null;
    const f = chain.fromTrack;
    const a = toXY(chain.P), b = toXY(T);
    const d = [b[0] - a[0], b[1] - a[1]];
    return f[0] * d[0] + f[1] * d[1] >= 0 ? f : [-f[0], -f[1]];
  }

  function chainPiece(T) {
    const edgeKind = curEdgeKind();
    const def = INFRA_EDGES[edgeKind];
    const R = def.rCapKm;
    const h = currentHeading(T);
    if (shiftHeld) {
      const a = toXY(chain.P), b = toXY(T);
      if (h) {
        const t = Math.max(0.015, (b[0] - a[0]) * h[0] + (b[1] - a[1]) * h[1]);
        return arcThenStraight(chain.P, null, toLL([a[0] + h[0] * t, a[1] + h[1] * t]), R);
      }
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ang = Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 12)) * (Math.PI / 12);
      return arcThenStraight(chain.P, null, toLL([a[0] + Math.cos(ang) * L, a[1] + Math.sin(ang) * L]), R);
    }
    if (!altHeld && def.canTraceRoad) {
      const prg = getPlayerRoadTraceGraph();
      if (prg && prg.size > 0) {
        const maxSnapKm = snapKmAt(T, 18, { minKm: 0.01, maxKm: 1.4 });
        const simplifyKm = Math.max(0.003, Math.min(0.04, localKmPerPx(T) * 1.1));
        const roadTraced = traceRefPath(prg, chain.P, T, { maxSnapKm, simplifyKm });
        if (roadTraced) return { ...roadTraced, roadTraced: true };
      }
    }
    if (opt.trace && !altHeld) {
      const rg = getRefGraph(refModeForKind(edgeKind));
      const maxSnapKm = snapKmAt(T, 20, { minKm: 0.01, maxKm: 2.0 });
      const simplifyKm = Math.max(0.004, Math.min(0.06, localKmPerPx(T) * 1.4));
      const traced = traceRefPath(rg, chain.P, T, { maxSnapKm, simplifyKm });
      if (traced) return traced;
    }
    if (opt.curve === 'straight') return arcThenStraight(chain.P, null, T, R);
    return arcThenStraight(chain.P, h, T, R);
  }

  function endChain() {
    const wasChaining = !!chain;
    chain = null;
    preview = null;
    refreshDraft();
    showChainPoint(null);
    const tip = tipEl();
    if (tip) tip.hidden = true;
    renderLayPanel();
    if (wasChaining) onUIUpdate();
  }

  // 橋梁・トンネル区間と新しい踏切をプレビューに重ねる
  function draftExtras() {
    const out = [];
    if (preview?.prof && preview.ev.grade === 'surface') {
      for (const r of preview.prof.structRanges) out.push({ type: 'Feature', properties: { struct: r.s }, geometry: { type: 'LineString', coordinates: r.path } });
    }
    for (const ll of preview?.crossings || []) out.push({ type: 'Feature', properties: { crossing: true }, geometry: { type: 'Point', coordinates: ll } });
    return out;
  }

  function refreshDraft() {
    const src = map.getSource('draft');
    if (!src) return;
    if (!chain || !preview) {
      src.setData(EMPTY);
      speedTag.remove();
      return;
    }
    if (preview.traced) {
      const feats = [{ type: 'Feature', properties: { arc: false, traced: true }, geometry: { type: 'LineString', coordinates: preview.path } }, ...draftExtras()];
      speedTag.getElement().textContent = `${Math.round(preview.ev.designSpeedKmh)} km/h`;
      speedTag.setLngLat(preview.path[Math.floor(preview.path.length / 2)]).addTo(map);
      src.setData(fc(feats));
      return;
    }
    const feats = [{ type: 'Feature', properties: { arc: false, traced: false }, geometry: { type: 'LineString', coordinates: preview.path } }, ...draftExtras()];
    if (preview.arcPath.length >= 2 && Number.isFinite(preview.radiusKm)) {
      feats.push({ type: 'Feature', properties: { arc: true, traced: false }, geometry: { type: 'LineString', coordinates: preview.arcPath } });
      speedTag.getElement().textContent = `${Math.round(preview.ev.designSpeedKmh)} km/h`;
      speedTag.setLngLat(preview.arcPath[Math.floor(preview.arcPath.length / 2)]).addTo(map);
    } else {
      speedTag.remove();
    }
    src.setData(fc(feats));
  }

  // ---------- 敷設プレビューの解析（縦断・踏切・駅間） ----------
  let lastAnalyzeAt = 0;
  let lastAnalyzeKey = '';
  let lastAnalyzeRes = null;
  let lastLayHtml = '';

  function analyzePreview(p, { force = false } = {}) {
    const g = getGame()?.world?.graph;
    const kind = p.ev.kind;
    const end = p.path[p.path.length - 1];
    const start = p.path[0];
    const key = `${start[0].toFixed(4)},${start[1].toFixed(4)}:${end[0].toFixed(4)},${end[1].toFixed(4)}:${kind}:${p.ev.grade}:${p.traced ? 1 : 0}:${g ? g._version : 0}`;
    const now = performance.now();
    if (!force && lastAnalyzeRes && (key === lastAnalyzeKey || now - lastAnalyzeAt < 65)) {
      p.prof = lastAnalyzeRes.prof;
      p.crossings = lastAnalyzeRes.crossings;
      return;
    }
    const prof = analyzeProfile(p.path, { kind, grade: p.ev.grade });
    const crossings = g ? g.previewCrossings(p.path, kind, p.ev.grade) : [];
    p.prof = prof;
    p.crossings = crossings;
    lastAnalyzeAt = now;
    lastAnalyzeKey = key;
    lastAnalyzeRes = { prof, crossings };
  }

  let stDistCache = null;
  function stationDistance() {
    if (tool !== 'rail' || !chain || !preview) return null;
    const g = getGame()?.world?.graph;
    if (!g) return null;
    let base = null;
    if (chain.fromNodeId) {
      const key = `${chain.fromNodeId}:${g._version}`;
      if (!stDistCache || stDistCache.key !== key) stDistCache = { key, r: nearestStationFromNode(g, chain.fromNodeId) };
      if (stDistCache.r) base = stDistCache.r.km;
    }
    if (base == null) return opt.autoStation ? preview.ev.lengthKm : null;
    return base + preview.ev.lengthKm;
  }

  function renderLayPanel() {
    const el = document.getElementById('layPanel');
    if (!el) return;
    if (!chain || !preview || (tool !== 'rail' && tool !== 'road') || preview.ev.lengthKm < 0.02) {
      if (!el.hidden) el.hidden = true;
      lastLayHtml = '';
      return;
    }
    const ev = preview.ev;
    const prof = preview.prof || {};
    const base = ev.cost / (ev.mult || 1);
    const parts = [
      ['本体', base, '#6366f1'],
      ['起伏', base * (ev.adds?.hill || 0), '#b45309'],
      ['水域', base * (ev.adds?.water || 0), '#0284c7'],
    ].filter((p) => p[1] > 0.5);
    const total = Math.max(1, parts.reduce((s, p) => s + p[1], 0));
    const bar = parts.map((p) => `<i style="width:${(p[1] / total) * 100}%;background:${p[2]}"></i>`).join('');
    const legend = parts.map((p) => `<span><i style="background:${p[2]}"></i>${p[0]} ${formatYen(p[1])}</span>`).join('');
    const gradeDef = INFRA_GRADES[ev.grade] || INFRA_GRADES.surface;
    const rows = [];
    if (prof.known) {
      rows.push(['標高', `${Math.round(prof.minElev)}〜${Math.round(prof.maxElev)}m`]);
      const over = prof.overLimit;
      rows.push(['最急勾配', `<b class="${over ? 'neg' : ''}">${Math.round(prof.maxGroundPermil)}‰</b> <small>（上限${prof.limitPermil}‰）</small>`]);
      if (ev.grade === 'surface') {
        const st = [];
        if (prof.bridgeKm >= 0.05) st.push(`橋${prof.bridgeKm.toFixed(1)}`);
        if (prof.tunnelKm >= 0.05) st.push(`トンネル${prof.tunnelKm.toFixed(1)}`);
        if (prof.cutKm + prof.fillKm >= 0.1) st.push(`切盛土${(prof.cutKm + prof.fillKm).toFixed(1)}`);
        if (st.length) st[st.length - 1] += 'km';
        rows.push(['構造物', st.join('・') || 'なし（平坦）']);
      } else {
        rows.push(['構造物', `全線${levelLabel(ev.level)}`]);
      }
    }
    if (ev.level) {
      const lv = preview.lv || {};
      const ap = `${ev.approachKm.toFixed(2)}km${ev.approachTooShort ? ' <b class="neg">区間が短すぎます</b>' : ''}`;
      rows.push(['高さ', `${levelLabel(ev.level)}${lv.bumped ? ' <small>（同じ層と交差するため自動で変更）</small>' : ''}${lv.conflicts ? ` <b class="neg">同じ層と${lv.conflicts}か所交差</b>` : ''}`]);
      rows.push(['取付区間', ap]);
    }
    if (Number.isFinite(ev.radiusKm) && ev.radiusKm < 50) rows.push(['最小曲線半径', `R ${Math.round(ev.radiusKm * 1000).toLocaleString()}m`]);
    const cross = preview.crossings?.length || 0;
    if (ev.grade === 'surface' && (ev.mode === 'road' || (ev.kind !== 'tram' && ev.kind !== 'monorail'))) {
      rows.push(['新しい踏切', cross ? `<b class="neg">${cross}か所</b> <small>E で高架/地下</small>` : 'なし']);
    }
    const st = stationDistance();
    if (st != null) rows.push(['前の駅から', `${st.toFixed(2)}km${st > 6 && ev.kind !== 'shinkansen' ? ' <small>（駅を置くと乗客を拾えます）</small>' : ''}`]);
    if (INFRA_EDGES[ev.kind]?.oneway) rows.push(['通行', '➡️ 一方通行（描いている向き）']);
    rows.push(['維持費', `${formatYen(ev.upkeep)}/年`]);
    const hint = prof.overLimit && ev.grade === 'surface'
      ? '<p class="lp-hint">急な坂を勾配上限まで緩めるため、トンネル・橋梁が増えて建設費が上がり、速度も落ちます。迂回するか地下/高架を検討しましょう。</p>'
      : '';
    const html = `<div class="lp-head"><b>📐 縦断図・工事内訳${opt.plan ? '（計画）' : ''}</b><small>${ev.lengthKm.toFixed(2)}km・${ev.level ? levelLabel(ev.level) : gradeDef.name}</small></div>
      ${prof.known ? profileSVG(prof, { width: 272, height: 58 }) : '<div class="muted small">地形データ読込中…</div>'}
      <dl class="lp-stats">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="lp-bar">${bar}</div><div class="lp-legend">${legend}</div>${hint}`;
    if (html !== lastLayHtml) {
      el.innerHTML = html;
      lastLayHtml = html;
    }
    if (el.hidden) el.hidden = false;
  }

  function hideTip() {
    const tip = tipEl();
    if (tip && !chain) tip.hidden = true;
  }

  function placeTip(tip, point) {
    const rect = mapEl().getBoundingClientRect();
    tip.hidden = false;
    const w = tip.offsetWidth, hgt = tip.offsetHeight;
    let x = rect.left + point.x + 16, y = rect.top + point.y + 16;
    if (x + w > window.innerWidth - 8) x = rect.left + point.x - w - 16;
    if (y + hgt > window.innerHeight - 8) y = rect.top + point.y - hgt - 16;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  // 駅の建設候補地：前後の駅までの線路距離・駅勢圏の需要を表示し、勢圏を円で示す
  let stationTipCache = null;
  function showStationTip(point, hit) {
    const game = getGame();
    const tip = tipEl();
    if (!tip || !game) return;
    const key = `${hit.edge.id}:${hit.segIdx}:${Math.round((hit.t || 0) * 20)}:${game.world.graph._version}:${game.monthIndex}`;
    if (!stationTipCache || stationTipCache.key !== key) {
      stationTipCache = { key, info: stationSiteInfo(game.world, hit, opt.facility) };
    }
    const { info } = stationTipCache;
    setBrushData(brushCircle(hit.ll, info.radiusKm));
    const fmtN = (v) => (v >= 10000 ? `${(v / 10000).toFixed(1)}万` : Math.round(v).toLocaleString());
    const nb = info.neighbors.length
      ? info.neighbors.map((x) => `${x.node.name || '駅'} <b>${x.km.toFixed(2)}km</b>`).join(' / ')
      : '線路沿いに駅なし';
    const d = info.demand;
    const warns = [];
    if (info.neighbors[0] && info.neighbors[0].km < 0.5) warns.push('隣の駅に近すぎます');
    if (d.newPop + d.newJobs < 200 && d.zonedNew < 3) warns.push('新しく取り込める需要が少なめ');
    tip.innerHTML = `🚉 隣駅 ${nb}<br>勢圏${info.radiusKm}km 人口 <b>${fmtN(d.pop)}</b>・従業 <b>${fmtN(d.jobs)}</b>`
      + `<span class="tag">新規 ${fmtN(d.newPop + d.newJobs)}</span>${d.zoned ? ` <span class="tag">用途地域 ${d.zoned}セル</span>` : ''}`
      + `${warns.length ? `<br><span class="warn">${warns.join('・')}</span>` : ''}`;
    placeTip(tip, point);
  }

  function showTip(point) {
    const tip = tipEl();
    const game = getGame();
    if (!tip || !game) return;
    if (!chain || !preview) { tip.hidden = true; return; }
    const ev = preview.ev;
    const def = INFRA_EDGES[ev.kind];
    const gradeDef = INFRA_GRADES[ev.grade] || INFRA_GRADES.surface;
    const multiGrade = (def?.allowedGrades?.length || 0) > 1;
    // コンパクト表示：距離・費用・速度の1行＋必要なときだけ短いタグ/警告
    const tags = [];
    if (shiftHeld) tags.push('直線');
    else if (preview.roadTraced) tags.push('道路なぞり');
    else if (opt.trace && preview.traced) tags.push('なぞり');
    if (altHeld) tags.push('スナップOFF');
    if (opt.plan) tags.push('📝 計画');
    if (multiGrade && ev.grade !== 'surface') tags.push(gradeDef.name);
    const pen = Math.round(ev.curvePenaltyKmh || 0);
    const warns = [];
    if (pen >= 4) warns.push(`カーブ減速 −${pen}km/h`);
    if (!ev.terrainKnown) warns.push('地形読込中');
    if (ev.cost > game.money && !opt.plan) warns.push('資金不足');
    const lock = checkLocked(ev.kind);
    if (lock) warns.push(lock);
    const prof = preview.prof;
    if (prof?.overLimit) warns.push(`急勾配 ${Math.round(prof.maxGroundPermil)}‰`);
    const cross = preview.crossings?.length || 0;
    if (cross) warns.push(`踏切 ${cross}か所`);
    const info = [];
    const st = stationDistance();
    if (st != null) info.push(`前の駅から ${st.toFixed(1)}km`);
    if (opt.autoStation && tool === 'rail') info.push('🚉 終点に駅');
    const sub = [...info.map((t) => `<span class="tag">${t}</span>`), ...(warns.length ? [`<span class="warn">${warns.join('・')}</span>`] : [])];
    tip.innerHTML = `<b>${ev.lengthKm.toFixed(2)}km</b> · ${formatYen(ev.cost)} · ${Math.round(ev.designSpeedKmh)}km/h${tags.map((t) => ` <span class="tag">${t}</span>`).join('')}${sub.length ? `<br>${sub.join(' ')}` : ''}`;
    renderLayPanel();
    const rect = mapEl().getBoundingClientRect();
    tip.hidden = false;
    const w = tip.offsetWidth, hgt = tip.offsetHeight;
    let x = rect.left + point.x + 16, y = rect.top + point.y + 16;
    if (x + w > window.innerWidth - 8) x = rect.left + point.x - w - 16;
    if (y + hgt > window.innerHeight - 8) y = rect.top + point.y - hgt - 16;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, y)}px`;
  }

  function redrawPreview() {
    if (!lastMouse) return;
    if (tool === 'road' || tool === 'rail') {
      const hit = lastMouse.lngLat ? snapTargetForDraw(lastMouse.lngLat, curEdgeKind()) : null;
      const T = hit ? hit.ll : lastMouse.T;
      setSnapPoint(hit ? hit.ll : (chain ? chain.P : null));
      // 新しい接続先に吸い付いた瞬間だけ「カチッ」
      const snapKey = hit?.isSnap ? (hit.nodeId || `${hit.ll[0].toFixed(4)},${hit.ll[1].toFixed(4)}`) : null;
      if (snapKey && snapKey !== lastSnapKey) sfx('snap', { kind: tool === 'rail' ? 'rail' : 'road', ll: hit.ll });
      lastSnapKey = snapKey;
      if (!chain) return;
      const g = chainPiece(T);
      const lv = autoLevel(g.path, curEdgeKind(), curGrade());
      preview = { ...g, lv, ev: evaluateInfraEdge(g.path, curEdgeKind(), curTracks(), curMaxSpeed(), curGrade(), lv.level) };
      analyzePreview(preview, { force: true });
      refreshDraft();
      showTip(lastMouse.point);
    }
  }

  async function commitPiece(T, snapHit) {
    if (committing) return;
    const game = getGame();
    if (!game) return;
    committing = true;
    try {
      const kind = curEdgeKind();
      const tracks = curTracks();
      const maxSpeedKmh = curMaxSpeed();
      const grade = curGrade();
      const geom = chainPiece(T);
      await ensurePath(geom.path, 0.25);
      const lv = autoLevel(geom.path, kind, grade);
      const level = lv.level || null;
      const ev = evaluateInfraEdge(geom.path, kind, tracks, maxSpeedKmh, grade, level);
      if (ev.lengthKm < 0.012) return;
      if (blockedByLock(kind)) return;
      if (lv.bumped) log(`同じ高さの${lv.from > 0 ? '高架' : '地下'}と交差するため、${levelLabel(lv.level)}で建設します`);
      else if (lv.conflicts) log(`⚠ ${levelLabel(ev.level)}の既存構造と${lv.conflicts}か所で交差します（空いている層がありません）`);
      if (ev.approachTooShort) log(`⚠ 区間が短く、${levelLabel(ev.level)}への取付（約${ev.approachKm.toFixed(2)}km）が収まりきりません`);
      if (opt.plan) {
        // 計画モード：お金を払わず計画線として保存（あとで「着工」でまとめて建設）
        const piece = {
          id: `P${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          path: geom.path.map((p) => [p[0], p[1]]),
          kind, tracks, maxSpeedKmh, grade, level,
          cost: ev.cost,
          lengthKm: ev.lengthKm,
          fromNodeId: chain.fromNodeId || null,
          toNodeId: snapHit?.nodeId || null,
        };
        const add = () => { const gm = getGame(); gm.plans = [...(gm.plans || []), piece]; };
        const del = () => { const gm = getGame(); gm.plans = (gm.plans || []).filter((p) => p.id !== piece.id); };
        add();
        doAction({ already: true, cost: 0, do: add, undo: del });
        sfx('click', { ll: midLL(piece.path) });
        chain.P = piece.path[piece.path.length - 1];
        chain.h = geom.heading;
        chain.fromTrack = null;
        chain.fromNodeId = null;
        chain.fromSnapKm = 0;
        showChainPoint(chain.P);
        if (snapHit?.isSnap && !shiftHeld) endChain();
        refreshPlans();
        return;
      }
      if (ev.cost > game.money) {
        log(`資金が足りません（${formatYen(ev.cost)}）`);
        return;
      }
      const autoSt = tool === 'rail' && opt.autoStation;
      const stKind = kind === 'shinkansen' ? 'shinkansen_station' : 'station';
      const stDef = INFRA_NODES[stKind];
      const stSepKm = kind === 'shinkansen' ? 3.0 : (kind === 'tram' ? 0.3 : 0.5);
      let builtStations = [];
      // プレビューでスナップ表示されていた端点だけスナップし、未スナップ端点が勝手に既存路線へ吸い付かないようにする
      const fromSnapKm = chain.fromNodeId ? 0 : (chain.fromSnapKm || 0);
      const toSnapKm = snapHit?.isSnap ? snapKmAt(T, 12, { minKm: 0.006, maxKm: 0.25 }) : 0;
      const res = commitGraphAction(
        (g) => {
          const r = g.addEdgePath(geom.path, kind, {
            tracks,
            maxSpeedKmh,
            grade,
            level,
            fromSnapKm,
            toSnapKm,
            fromNodeId: chain.fromNodeId,
            toNodeId: snapHit?.nodeId || null,
          });
          if (r && autoSt && !blockedByLock(stKind)) {
            // 「駅も置く」：区間の始点（駅のない新規の始点のみ）と終点に駅を設置
            const isSt = (n) => n.kind === 'station' || n.kind === 'shinkansen_station';
            const cands = [r.toNode];
            if (!chain.fromNodeId || !g.findNearestNode(r.fromNode.ll, stSepKm, isSt)) cands.unshift(r.fromNode);
            let budget = game.money - ev.cost;
            for (const n of cands) {
              if (!n || INFRA_NODES[n.kind]?.isFacility || n.fixed) continue;
              if (g.findNearestNode(n.ll, stSepKm, isSt)) continue;
              if (budget < stDef.cost) { log(`資金が足りないため駅は設置しませんでした（${formatYen(stDef.cost)}）`); break; }
              if (g.convertNodeToFacility(n.id, stKind, autoFacilityName(n.ll, stKind))) {
                builtStations.push(n);
                budget -= stDef.cost;
              }
            }
          }
          return r;
        },
        () => ev.cost + builtStations.length * stDef.cost,
      );
      if (!res) return;
      sfx(isRailKind(kind) ? 'layRail' : 'layRoad', { ll: midLL(geom.path), kind, grade, lengthKm: ev.lengthKm });
      for (const n of builtStations) {
        log(`${n.name}を建設しました`);
        onBuilt({ type: 'node', node: n });
      }
      if (chain) {
        chain.P = res.toNode.ll;
        chain.h = geom.heading;
        chain.fromTrack = null;
        chain.fromNodeId = res.toNode.id;
        chain.fromSnapKm = 0;
        showChainPoint(chain.P);
      }
      if (snapHit?.isSnap && !shiftHeld) endChain();
      onChanged({ graph: true, top: true, info: true });
    } finally {
      committing = false;
    }
  }

  // ---------- 駅・新幹線駅・IC 配置 ----------
  function facilityMatchesEdge(facilityKind, edge) {
    const ed = INFRA_EDGES[edge.kind];
    if (!ed) return false;
    if (facilityKind === 'ic') return ed.mode === 'road' && !ed.directAccess && !ed.ramp;
    if (facilityKind === 'shinkansen_station') return edge.kind === 'shinkansen';
    return ed.mode === 'rail' && ed.railGroup !== 'shinkansen';
  }

  function facilityTargetLabel(kind) {
    if (kind === 'ic') return '高速道路・バイパス';
    if (kind === 'shinkansen_station') return INFRA_EDGES.shinkansen.name;
    return '在来線・地下鉄・LRT・モノレール';
  }

  // ---------- IC の自動設計（高速の地点 → 一般道の地点を選ぶとランプを組んだ IC を生成） ----------
  let icPick = null; // { ll } 高速上で選んだ地点
  let icPlan = null;
  function ensureIcLayers() {
    if (map.getSource('ic-plan')) return;
    map.addSource('ic-plan', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'ic-plan-casing', type: 'line', source: 'ic-plan', filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 9], 'line-opacity': 0.85 },
    });
    map.addLayer({
      id: 'ic-plan-line', type: 'line', source: 'ic-plan', filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['get', 'bad'], '#ef4444', ['get', 'ramp'], '#f97316', ['get', 'elevated'], '#2563eb', '#475569'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.6, 16, 5],
        'line-dasharray': [2, 1.2],
      },
    });
    map.addLayer({
      id: 'ic-plan-pt', type: 'circle', source: 'ic-plan', filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': ['case', ['get', 'ic'], 7, ['get', 'cross'], 7, 6],
        'circle-color': ['case', ['get', 'ic'], '#ea580c', ['get', 'cross'], '#2563eb', '#ffffff'],
        'circle-stroke-color': ['case', ['any', ['get', 'cross'], ['get', 'end']], '#2563eb', '#ea580c'], 'circle-stroke-width': 2.5,
      },
    });
  }
  function setIcPlanData(fcData) {
    ensureIcLayers();
    map.getSource('ic-plan')?.setData(fcData || EMPTY);
  }
  let icHoverKey = '';
  function cancelIcPick() {
    icPick = null;
    icPlan = null;
    icHoverKey = '';
    setIcPlanData(null);
    const tip = tipEl();
    if (tip) tip.hidden = true;
  }
  const isHwEdge = (ed) => { const d = INFRA_EDGES[ed.kind]; return d?.mode === 'road' && !d.directAccess && !d.ramp; };
  function icHover(e) {
    const game = getGame();
    const g = game.world.graph;
    const ll = [e.lngLat.lng, e.lngLat.lat];
    const tip = tipEl();
    const formName = IC_FORMS[opt.icForm].name;
    const hKey = `${icPick ? `${icPick.ll[0].toFixed(5)},${icPick.ll[1].toFixed(5)}` : '0'}:${Math.round(ll[0] * 6000)},${Math.round(ll[1] * 6000)}:${opt.icForm}:${g._version}:${Math.round(map.getZoom() * 2)}`;
    if (hKey === icHoverKey) {
      if (tip && !tip.hidden) placeTip(tip, e.point);
      return;
    }
    icHoverKey = hKey;
    if (!icPick) {
      const hit = g.findNearestEdgePoint(ll, snapKmAt(e.lngLat, 15, { minKm: 0.008, maxKm: 1.5 }), isHwEdge);
      setSnapPoint(hit ? hit.ll : null);
      if (tip) {
        tip.innerHTML = hit
          ? `🔁 <b>ICを作る</b>：ここで高速から分かれます（クリック）<br><small>次に一般道を選ぶとランプを自動で組みます・形式 <b>${formName}</b>（Qで切替）・Shift+クリックでランプなしの簡易IC</small>`
          : '🔁 まず<b>高速道路・バイパス</b>の上をクリック';
        placeTip(tip, e.point);
      }
      return;
    }
    const plan = planInterchange(g, icPick.ll, ll, opt.icForm, { snapKm: snapKmAt(e.lngLat, 18, { minKm: 0.01, maxKm: 1.5 }) });
    icPlan = plan;
    if (plan.ok) {
      setIcPlanData({ type: 'FeatureCollection', features: [...plan.preview.features, { type: 'Feature', properties: { ic: false }, geometry: { type: 'Point', coordinates: icPick.ll } }] });
      setSnapPoint(null);
      const ramps = plan.edges.filter((x) => x.kind === 'ramp').length;
      const short = plan.cost > game.money;
      if (tip) {
        tip.innerHTML = `${IC_FORMS[plan.form].icon} <b>${IC_FORMS[plan.form].name}</b>・ランプ${ramps}本・計${plan.lengthKm.toFixed(1)}km<br>`
          + `<b class="${short ? 'neg' : ''}">${formatYen(plan.cost)}</b>${short ? ' <span class="warn">資金不足</span>' : ''}<small>　クリックで建設・Qで形式（${formName}）・Escで取消</small>`;
        placeTip(tip, e.point);
      }
    } else {
      const feats = [{ type: 'Feature', properties: { ic: false }, geometry: { type: 'Point', coordinates: icPick.ll } }];
      feats.push({ type: 'Feature', properties: { bad: true, ramp: false }, geometry: { type: 'LineString', coordinates: [icPick.ll, ll] } });
      setIcPlanData({ type: 'FeatureCollection', features: feats });
      if (tip) { tip.innerHTML = `🔁 ${plan.reason}<br><small>形式 ${formName}（Qで切替）・Escで取消</small>`; placeTip(tip, e.point); }
    }
  }
  function icClick(lngLat) {
    const game = getGame();
    const g = game.world.graph;
    const ll = [lngLat.lng, lngLat.lat];
    if (!icPick) {
      if (shiftHeld) { placeFacility(lngLat); return; }
      const hit = g.findNearestEdgePoint(ll, snapKmAt(lngLat, 15, { minKm: 0.008, maxKm: 1.5 }), isHwEdge);
      if (!hit) { log('ICは高速道路・バイパスの上から作り始めてください'); return; }
      icPick = { ll: hit.ll };
      icHoverKey = '';
      setIcPlanData({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { ic: false }, geometry: { type: 'Point', coordinates: hit.ll } }] });
      return;
    }
    const plan = planInterchange(g, icPick.ll, ll, opt.icForm, { snapKm: snapKmAt(lngLat, 18, { minKm: 0.01, maxKm: 1.5 }) });
    if (!plan.ok) { log(`ICを作れません：${plan.reason}`); return; }
    if (blockedByLock('ic')) return;
    if (plan.cost > game.money) { log(`資金が足りません（${formatYen(plan.cost)}）`); return; }
    const icLL = toLL(plan.points.find((p) => p.key === plan.icKey).xy);
    const name = autoFacilityName(icLL, 'ic');
    const res = commitGraphAction((gr) => buildInterchange(gr, plan, { name }), plan.cost);
    if (!res?.icNode) { log('ICの建設に失敗しました'); return; }
    log(`${IC_FORMS[plan.form].icon} ${res.icNode.name}（${IC_FORMS[plan.form].name}・ランプ${plan.edges.filter((x) => x.kind === 'ramp').length}本）を建設しました（${formatYen(plan.cost)}）`);
    cancelIcPick();
    sfx('layRoad', { ll: res.icNode.ll, grade: 'elevated' });
    onChanged({ graph: true, top: true, info: true });
    onBuilt({ type: 'node', node: res.icNode });
  }
  function cycleIcForm() {
    const i = IC_FORM_IDS.indexOf(opt.icForm);
    opt.icForm = IC_FORM_IDS[(i + 1) % IC_FORM_IDS.length];
    icHoverKey = '';
    log(`IC の形式：${IC_FORMS[opt.icForm].name}`);
    onUIUpdate();
  }

  // ---------- 一般道の立体交差（交差点付近の道路を選ぶと、前後を高架でまたぐ本線＋側道の交差点を生成） ----------
  // 立体交差の種類ごとの説明文
  function overpassWords(plan) {
    const nm = (k) => (k ? INFRA_EDGES[k].short || INFRA_EDGES[k].name : '');
    const kn = nm(plan.kind), cn = nm(plan.crossKind);
    const rail = plan.crossKind && INFRA_EDGES[plan.crossKind].mode === 'rail';
    if (plan.mode === 'railup') {
      return { title: '鉄道の高架化', what: `${kn}を高架にして${cn}をまたぐ`, done: `${kn}を高架にして踏切をなくしました`, note: '踏切待ちがなくなり、道路も鉄道も速くなります' };
    }
    if (plan.mode === 'bridge' && rail) {
      return { title: '跨線橋', what: `${kn}を高架にして${cn}をまたぐ`, done: `${kn}の跨線橋を建設しました`, note: '踏切がなくなり、道路の渋滞と遅れが減ります' };
    }
    if (plan.mode === 'bridge') {
      return { title: '立体交差', what: `${kn}を高架にして${cn}の上を通す`, done: `${kn}を高架にして${cn}と立体交差させました`, note: '交わる道路とはつながらず、上下ですれ違います' };
    }
    return { title: '立体交差', what: `${kn}を高架にして交差点をまたぐ・${plan.tracks}車線`, done: `${kn}の立体交差を建設しました`, note: '通過交通は信号なしで高架を、出入りする車は地上の側道と交差点を通ります' };
  }
  const overpassSnap = (lngLat) => snapKmAt(lngLat, 15, { minKm: 0.008, maxKm: 1.2 });
  let overpassHoverKey = '';
  function overpassHover(e) {
    const game = getGame();
    const g = game.world.graph;
    const tip = tipEl();
    const oKey = `${Math.round(e.lngLat.lng * 6000)},${Math.round(e.lngLat.lat * 6000)}:${g._version}:${Math.round(map.getZoom() * 2)}`;
    if (oKey === overpassHoverKey) {
      if (tip && !tip.hidden) placeTip(tip, e.point);
      return;
    }
    overpassHoverKey = oKey;
    const plan = planOverpass(g, [e.lngLat.lng, e.lngLat.lat], { snapKm: overpassSnap(e.lngLat) });
    setSnapPoint(null);
    if (plan.ok) {
      setIcPlanData(plan.preview);
      const short = plan.cost > game.money;
      const d = overpassWords(plan);
      if (tip) {
        tip.innerHTML = `🌉 <b>${d.title}</b>：${d.what}（${plan.lengthKm.toFixed(2)}km）<br>`
          + `<b class="${short ? 'neg' : ''}">${formatYen(plan.cost)}</b>${short ? ' <span class="warn">資金不足</span>' : ''}<small>　${d.note}・クリックで建設</small>`;
        placeTip(tip, e.point);
      }
    } else {
      setIcPlanData(plan.X ? { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { cross: true }, geometry: { type: 'Point', coordinates: plan.X } }] } : null);
      if (tip) { tip.innerHTML = `🌉 ${plan.reason}`; placeTip(tip, e.point); }
    }
  }
  function commitOverpass(plan) {
    const game = getGame();
    if (!plan.ok) { log(`立体交差にできません：${plan.reason}`); return { ok: false }; }
    if (plan.cost > game.money) { log(`資金が足りません（${formatYen(plan.cost)}）`); return { ok: false }; }
    const res = commitGraphAction((gr) => buildOverpass(gr, plan), plan.cost);
    if (!res?.edge) { log('立体交差の建設に失敗しました'); return { ok: false }; }
    const d = overpassWords(plan);
    log(`🌉 ${d.done}（高架${plan.lengthKm.toFixed(2)}km・${formatYen(plan.cost)}）。${d.note}`);
    sfx(isRailKind(res.edge.kind) ? 'layRail' : 'layRoad', { ll: plan.X || res.edge.path?.[0], kind: res.edge.kind, grade: 'elevated' });
    setIcPlanData(null);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, node: res.node };
  }
  function overpassClick(lngLat) {
    const g = getGame().world.graph;
    commitOverpass(planOverpass(g, [lngLat.lng, lngLat.lat], { snapKm: overpassSnap(lngLat) }));
  }
  // インスペクタの「高架で立体交差にする」：交差点の主道路を高架にする
  function buildOverpassAt(nodeId) {
    const g = getGame()?.world?.graph;
    if (!g) return { ok: false };
    return commitOverpass(planOverpass(g, null, { nodeId }));
  }

  function placeFacility(lngLat) {
    const game = getGame();
    const kind = opt.facility;
    const def = INFRA_NODES[kind];
    if (blockedByLock(kind)) return;
    if (def.cost > game.money) {
      log(`資金が足りません（${formatYen(def.cost)}）`);
      return;
    }
    const ll = [lngLat.lng, lngLat.lat];
    const snapKm = snapKmAt(lngLat, 15, { minKm: 0.008, maxKm: 1.5 });
    const name = autoFacilityName(ll, kind);
    let failReason = null;
    const res = commitGraphAction((g) => {
      const r = g.placeFacilityOnEdge(ll, kind, { snapKm, name });
      if (!r.ok) { failReason = r.reason; return null; }
      return r;
    }, def.cost);

    if (!res) {
      const targetName = facilityTargetLabel(kind);
      if (failReason === 'duplicate' || failReason === 'occupied') log(`近くにすでに${def.name}があります`);
      else log(`${def.name}は${targetName}の上に配置してください`);
      return;
    }
    log(`${res.node.name}を建設しました`);
    if (!/station/.test(kind)) sfx('construct', { ll: res.node.ll });
    onChanged({ graph: true, top: true, info: true });
    onBuilt({ type: 'node', node: res.node });
  }

  // ---------- 港湾・空港 配置 ----------
  // ---------- 右ドラッグで配置物を回転（Cities: Skylines 風）----------
  // 空港・特別建物の配置中は、右ボタンを押しながら左右に動かすと向きが変わる（カメラは回らない）
  let rotDrag = null; // { x, start, anchor }
  let rotHold = null; // ドラッグ後、カーソルを大きく動かすまで位置を固定 { anchor, x, y }
  let lastBuildingHover = null;
  const ROT_DEG_PER_PX = 0.6;
  const rotatable = () => (tool === 'hub' && opt.hub === 'airport') || tool === 'building';
  function rotEvent(e) {
    if (rotDrag) return rotDrag.anchor;
    if (rotHold) {
      const oe = e.originalEvent;
      if (oe && oe.type === 'mousemove' && Math.hypot(oe.clientX - rotHold.x, oe.clientY - rotHold.y) > 14) rotHold = null;
      else return rotHold.anchor;
    }
    return e;
  }
  const snapAnchor = (e) => ({ lngLat: e.lngLat, point: e.point, originalEvent: { altKey: !!e.originalEvent?.altKey, type: 'anchor' } });
  function startRotateDrag(clientX) {
    const last = tool === 'hub' ? lastHubHover : lastBuildingHover;
    if (!last) return false;
    // 建物は今見えている向き（道路スナップ中なら道路沿いの向き）から回し始める
    let start = hubAngle;
    if (tool === 'building') {
      const p = buildingPlacement(last.lngLat, last.originalEvent?.altKey);
      buildingAngle = p.angle;
      start = p.angle;
      last.lngLat = { lng: p.ll[0], lat: p.ll[1] };
    }
    rotDrag = { x: clientX, start, anchor: snapAnchor(last) };
    rotHold = null;
    map.dragRotate.disable();
    return true;
  }
  function updateRotateDrag(clientX, shift) {
    let a = rotDrag.start - (clientX - rotDrag.x) * ROT_DEG_PER_PX;
    a = shift ? Math.round(a / 15) * 15 : Math.round(a);
    if (tool === 'hub') { hubAngle = normAngle(a); hubHover(rotDrag.anchor); }
    else { buildingAngle = normAngle(a); buildingHover(rotDrag.anchor); }
  }
  function endRotateDrag(clientX, clientY) {
    if (!rotDrag) return;
    rotHold = { anchor: rotDrag.anchor, x: clientX, y: clientY };
    rotDrag = null;
    map.dragRotate.enable();
  }

  // ---------- 空港の向き（配置中は R で回転、建設後はインスペクタから） ----------
  let hubAngle = 0;
  let lastHubHover = null;
  // 滑走路番号風の表記（磁方位の1/10・例：東西＝09/27）
  function runwayLabel(angle) {
    const brg = (((90 - (angle || 0)) % 180) + 180) % 180; // 北から時計回りの方位（0〜180）
    const a = Math.round(brg / 10) || 18;
    const b = a + 18 > 36 ? a - 18 : a + 18;
    const pad = (v) => String(v).padStart(2, '0');
    return `${pad(Math.min(a, b))}/${pad(Math.max(a, b))}`;
  }
  function hubHover(e) {
    e = rotEvent(e);
    lastHubHover = e;
    const tip = tipEl();
    if (opt.hub !== 'airport') { setBrushData(null); if (tip) tip.hidden = true; return; }
    const ll = [e.lngLat.lng, e.lngLat.lat];
    const parts = hubFootprintPreview('airport', ll, hubAngle);
    setBrushData(fc(parts.map((p) => ({ type: 'Feature', properties: { part: p.part }, geometry: { type: 'Polygon', coordinates: [p.ring] } }))));
    if (tip) {
      tip.innerHTML = `✈️ <b>空港</b>・滑走路 <b>${runwayLabel(hubAngle)}</b>（${hubAngle}°）<br><small><b>右ドラッグ</b>で回転（Shiftで15°刻み）・<b>R</b> で15°回転</small>`;
      placeTip(tip, e.point);
    }
  }
  function rotateHubPreview(step) {
    hubAngle = normAngle(hubAngle + step);
    if (lastHubHover) hubHover(lastHubHover);
  }
  // 建設済みの空港・港湾の向きを変える（敷地の建物は自動で建て替え）
  function rotateHub(nodeId, step) {
    const game = getGame();
    const n = game?.world?.graph?.getNode(nodeId);
    if (!n || (n.kind !== 'airport' && n.kind !== 'port')) return { ok: false };
    const r = commitGraphAction((g) => {
      const nn = g.getNode(nodeId);
      nn.angle = normAngle((nn.angle || 0) + step);
      g._version++;
      return nn;
    }, 0);
    if (!r) return { ok: false };
    if (n.kind === 'airport') log(`${r.name}の滑走路を ${runwayLabel(r.angle)}（${r.angle}°）に向けました`);
    onChanged({ graph: true, mesh: true, info: true });
    return { ok: true };
  }

  async function placeHub(lngLat) {
    const game = getGame();
    const kind = opt.hub;
    const def = INFRA_NODES[kind];
    if (blockedByLock(kind)) return;
    if (def.cost > game.money) {
      log(`資金が足りません（${formatYen(def.cost)}）`);
      return;
    }
    await ensureAround(lngLat.lng, lngLat.lat, 3);
    let ll = [lngLat.lng, lngLat.lat];
    if (kind === 'port') {
      ll = findCoast(ll, kmPerPx(lngLat.lat));
      if (!ll) { log('港湾は海岸沿いに配置してください'); return; }
      if (game.world.graph.findNearestNode(ll, 3, (n) => n.kind === 'port')) {
        log('近くにすでに港湾があります');
        return;
      }
    } else if (kind === 'airport') {
      const t = sampleTerrain(ll[0], ll[1]);
      if (!t || t.isWater || t.buildable < 0.45) {
        log('空港は平坦な陸地に配置してください');
        return;
      }
      if (game.world.graph.findNearestNode(ll, 8, (n) => n.kind === 'airport')) {
        log('近くにすでに空港があります');
        return;
      }
    }
    const name = autoFacilityName(ll, kind);
    const node = commitGraphAction((g) => g.addNode({ kind, ll, name, angle: kind === 'airport' ? hubAngle : 0 }), def.cost);
    if (!node) return;
    log(`${node.name}を建設しました${kind === 'airport' ? `（滑走路の向き ${runwayLabel(node.angle)}）` : ''}`);
    onChanged({ graph: true, mesh: true, top: true, info: true });
    onBuilt({ type: 'node', node });
  }

  // ---------- 特別建物・ランドマーク建設 ----------
  const MAJOR_BUILDING_KINDS = new Set([
    'city_hall', 'landmark_tower', 'tv_tower', 'stadium', 'arena', 'university',
    'convention_center', 'museum', 'clock_museum', 'concert_hall', 'theme_park', 'tech_park', 'hospital',
  ]);

  function autoBuildingName(ll, kind) {
    const game = getGame();
    const def = SPECIAL_BUILDINGS[kind];
    const usedNames = new Set((game.world.buildings?.all() || []).map((b) => b.name));
    return suggestFacilityName({
      ll,
      kind,
      suffix: def.suffix || '',
      isMajor: MAJOR_BUILDING_KINDS.has(kind),
      usedNames,
      map,
    });
  }

  // CS2 風：特別建物は近くの一般道・街路に正面を向けて吸着する（Alt を押している間は自由配置）
  let buildingFree = false;
  let buildingAngle = 0;
  function buildingPlacement(lngLat, altKey = false) {
    const game = getGame();
    const ll = [lngLat.lng, lngLat.lat];
    // 右ドラッグで向きを決めている間・決めた直後は道路スナップせず、その向きで置く
    const free = altKey || !!rotDrag || !!rotHold;
    const snap = free ? null : snapBuildingToRoad(game.world, ll, opt.building);
    return snap ? { ...snap, snapped: true } : { ll, angle: buildingAngle, snapped: false };
  }
  function buildingHover(e) {
    e = rotEvent(e);
    lastBuildingHover = e;
    const game = getGame();
    const def = SPECIAL_BUILDINGS[opt.building];
    if (!def) { setBrushData(null); return; }
    const p = buildingPlacement(e.lngLat, e.originalEvent?.altKey);
    const feats = [{ type: 'Feature', properties: { part: p.snapped ? 'site' : 'free' }, geometry: { type: 'Polygon', coordinates: [buildingFootprintRing(opt.building, p.ll, p.angle)] } }];
    if (p.snapped) feats.push({ type: 'Feature', properties: { part: 'runway' }, geometry: { type: 'Polygon', coordinates: [frontRing(p)] } });
    setBrushData(fc(feats));
    setSnapPoint(p.snapped ? p.front[0] : null);
    const tip = tipEl();
    if (tip) {
      const overlap = game.world.buildings?.hasOverlap(p.ll, opt.building);
      tip.innerHTML = p.snapped
        ? `🔗 <b>${esc(p.road.name)}</b>に面して建てます（道路に接続）${overlap ? '<br><span class="neg">⚠ 近くに別の特別建物があります</span>' : ''}<br><small>道路沿いに自動で向きを合わせます・<b>右ドラッグ</b>で自由に回転・Alt で自由配置</small>`
        : (rotDrag || rotHold)
          ? `🔄 向き <b>${Math.round(buildingAngle)}°</b>（右ドラッグで回転・Shiftで15°刻み）<br><small>そのままクリックでこの向きに建設・マウスを動かすと道路スナップに戻ります</small>${p.ll && !snapBuildingToRoad(game.world, p.ll, opt.building, { searchKm: 0.01 + (SPECIAL_BUILDINGS[opt.building]?.footprintKm || 0.15) * 0.75 }) ? '<br><span class="neg">⚠ 道路に面していません（効果半減）</span>' : ''}`
          : `<span class="neg">⚠ 近くに道路がありません</span>：道路に面していない建物は効果・来訪者が<b>半減</b>します<br><small>一般道の近くにカーソルを寄せると吸着します・<b>右ドラッグ</b>で回転</small>`;
      placeTip(tip, e.point);
    }
  }
  // 建物正面から道路への取付部（プレビューの濃い帯）
  function frontRing(p) {
    const [a, b] = p.front.map((q) => toXY(q));
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    const w = 0.012, nx = (-dy / L) * w, ny = (dx / L) * w;
    return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny]].map((q) => toLL(q));
  }

  async function placeBuilding(lngLat, altKey = false) {
    const game = getGame();
    const buildings = game?.world?.buildings;
    if (!buildings) return;
    const kind = opt.building;
    const def = SPECIAL_BUILDINGS[kind];
    if (!def) return;
    if (def.cost > game.money) {
      log(`資金が足りません（${formatYen(def.cost)}）`);
      return;
    }
    await ensureAround(lngLat.lng, lngLat.lat, 1);
    const place = buildingPlacement(lngLat, altKey);
    const ll = place.ll;
    const t = sampleTerrain(ll[0], ll[1]);
    if (t && (t.isWater || t.buildable < 0.22)) {
      log(`${def.name}は水域や急斜面には建設できません`);
      return;
    }
    if (buildings.hasOverlap(ll, kind)) {
      log('近くに別の特別建物があるため建設できません');
      return;
    }
    const name = autoBuildingName(ll, kind);
    const created = buildings.add({ kind, ll, name, angle: place.angle });
    if (!created) return;
    buildings.updateRoadAccess(game.world);
    const snapshot = { id: created.id, kind: created.kind, ll: [...created.ll], name: created.name, angle: created.angle };
    recordPlayerBuilding(game, created.id);
    game.money -= def.cost;
    doAction({
      already: true,
      cost: def.cost,
      do: () => {
        game.world.buildings.add(snapshot);
        recordPlayerBuilding(game, snapshot.id);
        game.money -= def.cost;
      },
      undo: () => {
        game.world.buildings.remove(snapshot.id);
        recordPlayerBuilding(game, snapshot.id, { removed: true });
        game.money += def.cost;
      },
    });
    sfx('construct', { ll: created.ll });
    log(created.connected ? `${created.name}を建設しました（${created.roadName}に接続）` : `${created.name}を建設しました — ⚠ 道路に面していないため効果が半減します。近くに道路を引くと接続されます`);
    onChanged({ mesh: true, buildings: true, top: true, info: true });
  }

  // ---------- 250m メッシュゾーニング ----------
  function throttleMeshPaint() {
    if (paintTimer) return;
    paintTimer = setTimeout(() => {
      paintTimer = null;
      // ドラッグ中はメッシュ面だけを超軽量更新（シミュレーション再計算・2.5D建物再生成・セーブは指を離した時のみ）
      onChanged({ meshCellsOnly: true });
    }, 60);
  }

  // 沿道ブラシ（D6）：カーソル近くの一般道（交差点から交差点まで）の両側のセル
  function roadsideTarget(ll) {
    const game = getGame();
    const g = game?.world?.graph;
    if (!g) return null;
    const hit = g.findNearestEdgePoint(ll, 0.5, (e) => e.mode === 'road' && !!INFRA_EDGES[e.kind]?.directAccess && e.grade !== 'underground');
    if (!hit) return null;
    const coords = gridCoordsAlongPath(hit.edge.path, ROADSIDE_KM[opt.brush] || 0.2);
    return { edge: hit.edge, coords };
  }
  function roadsidePreview(t) {
    if (!t) return null;
    const h = CELL_KM / 2;
    const feats = t.coords.map(([gx, gy]) => {
      const [cx, cy] = gridCenterXY(gx, gy);
      const ring = [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h], [cx - h, cy - h]].map(toLL);
      return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
    });
    return fc(feats);
  }
  function brushPreview(ll) {
    return isRoadsideBrush(opt.brush) ? roadsidePreview(roadsideTarget(ll)) : brushCircle(ll, BRUSH_KM[opt.brush]);
  }
  function brushCoords(mesh, ll) {
    if (isRoadsideBrush(opt.brush)) return roadsideTarget(ll)?.coords || [];
    return mesh.gridCoordsInRadius(ll, BRUSH_KM[opt.brush]);
  }

  function paintMeshAt(ll) {
    const game = getGame();
    const mesh = game.world.mesh;
    // 地区ペイント（D:<id>、D:X で消す）
    if (String(opt.zone).startsWith('D:')) {
      const ds = game.world.districts;
      const id = opt.zone === 'D:X' ? null : opt.zone.slice(2);
      if (id && !ds.get(id)) return;
      for (const [gx, gy] of brushCoords(mesh, ll)) {
        const prev = ds.setCell(gx, gy, id);
        if (prev === undefined) continue;
        const key = `D${gx},${gy}`;
        if (!painting.changes.has(key)) painting.changes.set(key, { district: true, gx, gy, prev, next: id });
        else painting.changes.get(key).next = id;
        painting.dirty = true;
      }
      return;
    }
    // 整地・植林（L:plant / L:cut / L:flat / L:unflat）
    if (String(opt.zone).startsWith('L:')) {
      const op = opt.zone.slice(2);
      for (const [gx, gy] of brushCoords(mesh, ll)) {
        const key = `L${gx},${gy}`;
        if (painting.changes.has(key)) continue;
        let cost = 0, ok = false;
        if (op === 'plant') {
          cost = PLANT_COST;
          if (game.money < cost) { painting.short = true; break; }
          ok = setForest(game.world, gx, gy, true);
        } else if (op === 'cut') {
          ok = setForest(game.world, gx, gy, false);
        } else if (op === 'flat') {
          if (game.world.terraform?.has(`${gx},${gy}`)) continue;
          cost = flattenCost(gx, gy);
          if (cost == null) continue;
          if (game.money < cost) { painting.short = true; break; }
          ok = flattenCell(game.world, gx, gy);
        } else if (op === 'unflat') {
          ok = unflattenCell(game.world, gx, gy);
        }
        if (!ok) continue;
        game.money -= cost;
        painting.cost = (painting.cost || 0) + cost;
        painting.changes.set(key, { land: op, gx, gy, cost });
        painting.dirty = true;
      }
      return;
    }
    const targetZone = opt.zone === 'X' ? null : opt.zone;
    const coords = brushCoords(mesh, ll);
    for (const [gx, gy] of coords) {
      const existing = mesh.get(gx, gy);
      const prevZone = existing ? existing.zone : null;
      const prevDev = existing ? existing.dev : 0;
      const prevPop = existing ? existing.pop : 0;
      const prevLv = existing ? existing.landValue : 0;
      if (prevZone === targetZone) continue;

      const key = `${gx},${gy}`;
      const ok = mesh.setZone(gx, gy, targetZone);
      if (!ok) continue;
      recordPlayerCell(game, gx, gy, { prevPop, prevLv, removed: !targetZone });
      if (!painting.changes.has(key)) {
        painting.changes.set(key, { gx, gy, prevZone, prevDev, prevPop, prevLv, nextZone: targetZone });
      } else {
        painting.changes.get(key).nextZone = targetZone;
      }
      painting.dirty = true;
    }
  }

  // ---------- 撤去 ----------
  function removeAt(lngLat) {
    const game = getGame();
    const g = game.world.graph;
    const ll = [lngLat.lng, lngLat.lat];
    const rKm = snapKmAt(lngLat, 12, { minKm: 0.006, maxKm: 1.2 });

    // 特別建物の撤去チェック
    const bHit = game.world.buildings?.findNearest(ll, Math.max(0.02, rKm * 1.2));
    if (bHit) {
      const snap = { id: bHit.building.id, kind: bHit.building.kind, ll: [...bHit.building.ll], name: bHit.building.name };
      game.world.buildings.remove(snap.id);
      doAction({
        already: true,
        cost: 0,
        do: () => game.world.buildings.remove(snap.id),
        undo: () => game.world.buildings.add(snap),
      });
      log(`${snap.name}を撤去しました`);
      sfx('demolish', { ll: snap.ll, size: 0.9 });
      onChanged({ mesh: true, buildings: true, top: true, info: true });
      return;
    }

    const nHit = g.findNearestNode(ll, rKm, (n) => INFRA_NODES[n.kind].isFacility);
    if (nHit) {
      if (nHit.node.fixed) { log(`${nHit.node.name}は初期ゲートウェイのため撤去できません`); return; }
      const isHub = nHit.node.kind === 'port' || nHit.node.kind === 'airport';
      const name = nHit.node.name || INFRA_NODES[nHit.node.kind].name;
      const refund = Math.round((nHit.node.cost || 0) * SALVAGE_RATE);
      commitGraphAction((gr) => gr.removeNode(nHit.node.id), -refund);
      sfx('demolish', { ll: nHit.node.ll, size: isHub ? 1 : 0.5 });
      log(`${name}を撤去しました${refund > 0 ? `（売却益 +${formatYen(refund)}）` : ''}`);
      onChanged({ graph: true, mesh: isHub, top: true, info: true });
      return;
    }

    const eHit = g.findNearestEdgePoint(ll, rKm);
    if (eHit) {
      const refund = Math.round((eHit.edge.cost || 0) * SALVAGE_RATE);
      const eKind = eHit.edge.kind;
      commitGraphAction((gr) => gr.removeEdge(eHit.edge.id), -refund);
      sfx('demolish', { ll, size: 0.35, kind: isRailKind(eKind) ? 'rail' : 'road' });
      log(`${INFRA_EDGES[eHit.edge.kind].name}を撤去しました${refund > 0 ? `（用地・資材の売却益 +${formatYen(refund)}）` : ''}`);
      onChanged({ graph: true, top: true, info: true });
    }
  }

  // ---------- 既存路線のアップグレード・構造変更（Undo/Redo 完全対応） ----------
  function upgradeEdges(edgeIds, spec) {
    const game = getGame();
    const g = game?.world?.graph;
    if (!g || !Array.isArray(edgeIds) || !edgeIds.length) return { ok: false, reason: 'invalid' };
    let totalCost = 0;
    const targets = [];
    for (const id of edgeIds) {
      const e = g.getEdge(id);
      if (!e) continue;
      const ev = evaluateUpgradeCost(e, spec);
      if (ev.changed) {
        targets.push(id);
        totalCost += ev.cost;
      }
    }
    if (!targets.length) return { ok: false, reason: 'unchanged' };
    if (spec.kind && blockedByLock(spec.kind)) return { ok: false, reason: 'locked' };
    if (totalCost > game.money) {
      log(`資金が足りません（改良費 ${formatYen(totalCost)}）`);
      return { ok: false, reason: 'money', cost: totalCost };
    }
    const updatedCount = commitGraphAction((gr) => {
      let n = 0;
      for (const id of targets) {
        if (gr.upgradeEdge(id, spec)) n++;
      }
      return n > 0 ? n : null;
    }, totalCost);
    if (!updatedCount) return { ok: false, reason: 'failed' };
    {
      const e0 = g.getEdge(targets[0]);
      if (e0) sfx(isRailKind(e0.kind) ? 'layRail' : 'layRoad', { ll: midLL(e0.path), kind: e0.kind, grade: e0.grade });
    }
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, count: updatedCount, cost: totalCost };
  }

  // ---------- 計画線（下書き）：表示・着工・破棄 ----------
  function ensurePlanLayer() {
    if (map.getSource('plans')) return;
    map.addSource('plans', { type: 'geojson', data: EMPTY });
    const before = map.getLayer('draft-bridge') ? 'draft-bridge' : undefined;
    map.addLayer({
      id: 'plans',
      type: 'line',
      source: 'plans',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 2, 13, 5],
        'line-opacity': 0.7,
        'line-dasharray': [2, 1.2],
      },
    }, before);
  }

  function refreshPlans() {
    const game = getGame();
    if (!game) return;
    ensurePlanLayer();
    const plans = game.plans || [];
    map.getSource('plans')?.setData(fc(plans.map((p) => ({
      type: 'Feature',
      properties: { color: INFRA_EDGES[p.kind]?.color || '#64748b' },
      geometry: { type: 'LineString', coordinates: p.path },
    }))));
    const bar = document.getElementById('planBar');
    document.body.classList.toggle('has-plans', plans.length > 0);
    if (!bar) return;
    if (!plans.length) { bar.hidden = true; return; }
    const total = plans.reduce((s, p) => s + (p.cost || 0), 0);
    const km = plans.reduce((s, p) => s + (p.lengthKm || 0), 0);
    bar.innerHTML = `<b>📝 計画線</b> ${plans.length}区間・${km.toFixed(1)}km・総額 <b class="${total > game.money ? 'neg' : ''}">${formatYen(total)}</b>
      <button type="button" class="mini-btn pb-build" data-plan-build="1">🏗️ 着工</button>
      <button type="button" class="mini-btn" data-plan-discard="1">破棄</button>`;
    bar.hidden = false;
  }

  function planSnapshotAction(mutate) {
    const game = getGame();
    const g = game.world.graph;
    const before = g.serialize();
    const plansBefore = [...(game.plans || [])];
    const out = mutate(g);
    if (!out) return null;
    const after = g.serialize();
    const plansAfter = [...(game.plans || [])];
    const cost = out.cost || 0;
    game.money -= cost;
    doAction({
      already: true,
      cost,
      do: () => { game.world.graph.deserialize(after); game.plans = [...plansAfter]; game.money -= cost; },
      undo: () => { game.world.graph.deserialize(before); game.plans = [...plansBefore]; game.money += cost; },
    });
    return out;
  }

  // 計画線を順に着工（資金が足りる分だけ）。区間の端は既存線・先に建てた計画線へ接続する
  function buildPlans() {
    const game = getGame();
    const plans = game?.plans || [];
    if (!plans.length) return;
    const res = planSnapshotAction((g) => {
      let budget = game.money;
      const built = [];
      let cost = 0;
      let short = false;
      for (const p of plans) {
        if (checkLocked(p.kind)) continue;
        const c = evaluateInfraEdge(p.path, p.kind, p.tracks, p.maxSpeedKmh, p.grade, p.level ?? null).cost;
        if (c > budget) { short = true; break; }
        if (p.parallel) {
          const pr = commitParallel(g, { path: p.path, stations: p.stations || [] }, { kind: p.kind, tracks: p.tracks, maxSpeedKmh: p.maxSpeedKmh, grade: p.grade });
          if (!pr) continue;
          built.push(p.id);
          budget -= c;
          cost += c;
          continue;
        }
        const r = g.addEdgePath(p.path, p.kind, {
          tracks: p.tracks,
          maxSpeedKmh: p.maxSpeedKmh,
          grade: p.grade,
          level: p.level ?? null,
          fromNodeId: p.fromNodeId && g.getNode(p.fromNodeId) ? p.fromNodeId : null,
          toNodeId: p.toNodeId && g.getNode(p.toNodeId) ? p.toNodeId : null,
          fromSnapKm: 0.03,
          toSnapKm: 0.03,
        });
        if (!r) continue;
        built.push(p.id);
        budget -= c;
        cost += c;
      }
      if (!built.length) {
        log(short ? '資金が足りないため着工できません' : '着工できる計画線がありません');
        return null;
      }
      game.plans = plans.filter((p) => !built.includes(p.id));
      return { cost, n: built.length, short };
    });
    if (!res) return;
    log(`🏗️ 計画線 ${res.n}区間を着工・開通しました（${formatYen(res.cost)}）${res.short ? '。残りは資金が貯まったら着工できます' : ''}`);
    refreshPlans();
    onChanged({ graph: true, top: true, info: true });
  }

  function discardPlans() {
    const game = getGame();
    if (!game?.plans?.length) return;
    const n = game.plans.length;
    planSnapshotAction(() => { game.plans = []; return { cost: 0 }; });
    log(`計画線 ${n}区間を破棄しました（Ctrl+Z で元に戻せます）`);
    refreshPlans();
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-plan-build]')) buildPlans();
    else if (e.target.closest('[data-plan-discard]')) discardPlans();
  });

  // ---------- 交差点の形式変更（Undo 対応） ----------
  function setJunctionControl(nodeId, control) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    const next = JUNCTION_FORMS[control];
    if (!n || !next || formOf(g, n) === control || !formsFor(g, n).includes(control)) return { ok: false };
    const jt = junctionType(g, n);
    const cost = formCost(next, jt);
    if (cost > game.money) {
      log(`資金が足りません（${next.name} ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setJunctionControl(nodeId, control), cost);
    if (!r) return { ok: false };
    log(`${next.icon} ${jt === 'jct' ? 'JCT' : jt === 'ic' ? (n.name || 'IC') : '交差点'}を${next.name}にしました${cost ? `（${formatYen(cost)}）` : ''}`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true };
  }

  // ---------- 一方通行の切り替え・向きの反転（Undo 対応） ----------
  function setEdgeOneway(edgeId, oneway) {
    const g = getGame()?.world?.graph;
    const e = g?.getEdge(edgeId);
    if (!e || e.mode !== 'road' || !!e.oneway === !!oneway) return { ok: false };
    const r = commitGraphAction((gr) => gr.setEdgeOneway(edgeId, oneway), 0);
    if (!r) return { ok: false };
    log(oneway ? '➡️ 一方通行にしました（矢印の向きだけ通れます）' : '↔️ 双方向通行に戻しました');
    onChanged({ graph: true, info: true });
    return { ok: true };
  }
  function reverseEdge(edgeId) {
    const g = getGame()?.world?.graph;
    if (!g?.getEdge(edgeId)) return { ok: false };
    const r = commitGraphAction((gr) => gr.reverseEdge(edgeId), 0);
    if (!r) return { ok: false };
    log('🔄 通行の向きを反転しました');
    onChanged({ graph: true, info: true });
    return { ok: true };
  }

  // ---------- 駅の拡張（ホーム増設・Undo 対応） ----------
  function upgradeStation(nodeId, level) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    if (!n || (n.kind !== 'station' && n.kind !== 'shinkansen_station')) return { ok: false };
    const cur = STATION_LEVELS.find((s) => s.level === (n.level || 1));
    const next = STATION_LEVELS.find((s) => s.level === level);
    if (!cur || !next || next.level === cur.level) return { ok: false };
    const def = INFRA_NODES[n.kind];
    const cost = Math.max(0, Math.round(def.cost * (next.costMult - cur.costMult)));
    if (cost > game.money) {
      log(`資金が足りません（駅改良費 ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setNodeLevel(nodeId, level), cost);
    if (!r) return { ok: false };
    log(next.level > cur.level
      ? `🏗️ ${n.name}を${next.name}に拡張しました（${formatYen(cost)}）`
      : `${n.name}を${next.name}に縮小しました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 車両基地（駅に併設）：0＝撤去、1・2＝規模
  function setDepot(nodeId, level) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    if (!n || n.kind !== 'station') return { ok: false };
    const cur = n.depot || 0;
    let cost = 0;
    for (let lv = cur + 1; lv <= level; lv++) cost += DEPOT_LEVELS[lv].cost;
    if (cost > game.money) {
      log(`資金が足りません（車両基地 ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setDepot(nodeId, level), cost);
    if (!r) return { ok: false };
    log(level > cur ? `🚉 ${n.name}に${DEPOT_LEVELS[level].name}を整備しました（${formatYen(cost)}）` : `${n.name}の車両基地を${level ? '縮小' : '廃止'}しました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 施設のモジュール（付帯施設）の増設・撤去。host: 'node'（駅・空港・港）| 'building'（特別建物）
  function setModule(host, id, moduleId, on) {
    const game = getGame();
    const m = MODULES[moduleId];
    if (!game || !m) return { ok: false };
    const cost = on ? m.cost : 0;
    if (cost > game.money) {
      log(`資金が足りません（${m.name} ${formatYen(cost)}）`);
      return { ok: false };
    }
    let target = null;
    if (host === 'node') {
      target = game.world.graph.getNode(id);
      const r = commitGraphAction((gr) => gr.setModule(id, moduleId, on), cost);
      if (!r) return { ok: false };
    } else {
      target = game.world.buildings.get(id);
      if (!game.world.buildings.setModule(id, moduleId, on)) return { ok: false };
      game.money -= cost;
    }
    log(on ? `${m.icon} ${target?.name || ''}に${m.name}を増設しました（${formatYen(cost)}）` : `${target?.name || ''}の${m.name}を撤去しました`);
    onChanged({ graph: host === 'node', buildings: host === 'building', top: true, info: true });
    return { ok: true, cost };
  }

  // 貨物ホームの併設・撤去
  function setFreightYard(nodeId, on) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    if (!n || n.kind !== 'station') return { ok: false };
    const cost = on ? FREIGHT_YARD_COST : 0;
    if (cost > game.money) {
      log(`資金が足りません（貨物ホーム ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setFreightYard(nodeId, on), cost);
    if (!r) return { ok: false };
    log(on ? `🚛 ${n.name}に貨物ホームを併設しました（${formatYen(cost)}）` : `${n.name}の貨物ホームを撤去しました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 道路の付帯設備（D5）
  function setRoadExtra(edgeId, extraId, on) {
    const game = getGame();
    const g = game?.world?.graph;
    const e = g?.getEdge(edgeId);
    const x = ROAD_EXTRAS[extraId];
    if (!e || !x) return { ok: false };
    const cost = on ? extraCost(e, extraId) : 0;
    if (cost > game.money) {
      log(`資金が足りません（${x.name} ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setEdgeExtra(edgeId, extraId, on), cost);
    if (!r) return { ok: false };
    log(on ? `${x.icon} ${x.name}を設置しました（${formatYen(cost)}）` : `${x.name}を撤去しました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 交差点の制御（D5）
  function setJunctionOption(nodeId, optId, on) {
    const game = getGame();
    const g = game?.world?.graph;
    const o = JUNCTION_OPTIONS[optId];
    if (!g?.getNode(nodeId) || !o) return { ok: false };
    const cost = on ? o.cost : 0;
    if (cost > game.money) {
      log(`資金が足りません（${o.name} ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setJunctionOption(nodeId, optId, on), cost);
    if (!r) return { ok: false };
    log(on ? `${o.icon} 交差点を「${o.name}」にしました${cost ? `（${formatYen(cost)}）` : ''}` : `交差点の「${o.name}」をやめました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 鉄道の分岐点の立体交差化（D2）
  function setFlyover(nodeId, on) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    if (!n || n.mode !== 'rail') return { ok: false };
    const cost = on ? FLYOVER_COST : 0;
    if (cost > game.money) {
      log(`資金が足りません（立体交差化 ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.setFlyover(nodeId, on), cost);
    if (!r) return { ok: false };
    log(on ? `🌉 ${n.name || '分岐点'}を立体交差化しました（${formatYen(cost)}）` : `${n.name || '分岐点'}を平面交差に戻しました`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  // 国内航空路線の設定（D10）。routes＝null で「自動」に戻す
  function setAirRoutes(nodeId, routes, msg = null) {
    const game = getGame();
    const g = game?.world?.graph;
    const n = g?.getNode(nodeId);
    if (!n || n.kind !== 'airport') return { ok: false };
    const r = commitGraphAction((gr) => gr.setAirRoutes(nodeId, routes), 0);
    if (!r) return { ok: false };
    if (msg) log(msg);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true };
  }

  // 乗換連絡通路の建設・撤去
  function buildPassage(a, b, kind) {
    const game = getGame();
    const g = game?.world?.graph;
    const na = g?.getNode(a), nb = g?.getNode(b);
    if (!na || !nb || !PASSAGE_KINDS[kind]) return { ok: false };
    const cost = passageCost(kind, passageLengthKm(na, nb));
    if (cost > game.money) {
      log(`資金が足りません（連絡通路 ${formatYen(cost)}）`);
      return { ok: false };
    }
    const r = commitGraphAction((gr) => gr.addPassage(a, b, kind), cost);
    if (!r) return { ok: false };
    log(`${PASSAGE_KINDS[kind].icon} ${na.name}〜${nb.name}に${PASSAGE_KINDS[kind].name}を整備しました（${formatYen(cost)}）`);
    onChanged({ graph: true, top: true, info: true });
    return { ok: true, cost };
  }

  function removePassage(id) {
    const r = commitGraphAction((gr) => gr.removePassage(id), 0);
    if (!r) return { ok: false };
    log('連絡通路を撤去しました');
    onChanged({ graph: true, top: true, info: true });
    return { ok: true };
  }

  // ---------- ツール切替・状態 ----------
  function setTool(t) {
    const game = getGame();
    if (!game?.ready) return;
    if (tool === 'select' && t !== 'select') { selection = emptySelection(); refreshSelLayer(); }
    tool = t;
    endChain();
    cancelPar();
    cancelIcPick();
    overpassHoverKey = '';
    lastAnalyzeKey = '';
    lastAnalyzeRes = null;
    rotHold = null;
    if (rotDrag) { rotDrag = null; map.dragRotate.enable(); }
    setSnapPoint(null);
    setBrushData(null);
    hideTip();
    mapEl()?.classList.toggle('cursor-draw', t !== 'view');
    onUIUpdate();
  }

  function setOption(key, val) {
    if (key === 'roadTracks' || key === 'roadSpeed' || key === 'railTracks' || key === 'railSpeed') {
      opt[key] = Number(val);
    } else if (key === 'roadLevel' || key === 'railLevel') {
      opt[key] = Math.max(1, Math.min(3, Math.round(Number(val)) || 1));
    } else if (key === 'roadGrade') {
      opt.roadGrade = resolveEdgeGrade(INFRA_EDGES[opt.road], val);
    } else if (key === 'railGrade') {
      opt.railGrade = resolveEdgeGrade(INFRA_EDGES[opt.rail], val);
    } else if (key === 'trace') {
      opt.trace = Boolean(val);
      refCache.dirty = true;
    } else if (key === 'autoStation') {
      opt.autoStation = Boolean(val);
    } else if (key === 'plan') {
      opt.plan = Boolean(val);
    } else if (key === 'parallel') {
      opt.parallel = Boolean(val);
      endChain();
      cancelPar();
    } else if (key === 'parStations') {
      opt.parStations = Boolean(val);
    } else {
      opt[key] = val;
    }
    if (key === 'road' && INFRA_EDGES[val]) {
      opt.roadTracks = INFRA_EDGES[val].defaultTracks;
      opt.roadSpeed = INFRA_EDGES[val].maxSpeedKmh;
      opt.roadGrade = resolveEdgeGrade(INFRA_EDGES[val]);
      refCache.dirty = true;
    } else if (key === 'rail' && INFRA_EDGES[val]) {
      opt.railTracks = INFRA_EDGES[val].defaultTracks;
      opt.railSpeed = INFRA_EDGES[val].maxSpeedKmh;
      opt.railGrade = resolveEdgeGrade(INFRA_EDGES[val]);
      refCache.dirty = true;
    } else if (key === 'curve') {
      refCache.dirty = true;
    } else if (key === 'bcat') {
      const cur = SPECIAL_BUILDINGS[opt.building];
      if (!cur || cur.category !== val) {
        const first = SPECIAL_BUILDING_LIST.find((b) => b.category === val);
        if (first) opt.building = first.id;
      }
    } else if (key === 'building' && SPECIAL_BUILDINGS[val]) {
      opt.bcat = SPECIAL_BUILDINGS[val].category;
    }
    if (key === 'facility' && val !== 'ic') cancelIcPick();
    if (chain) redrawPreview();
    onUIUpdate();
  }

  // ---------- 中ボタン（ホイールクリック）ドラッグによる全ツール共通パン移動 ----------
  const canvas = map.getCanvas();
  let midPan = null;
  let rightDownPos = null;

  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 1) {
      e.preventDefault();
      midPan = { x: e.clientX, y: e.clientY };
      canvas.style.cursor = 'grabbing';
    } else if (e.button === 2) {
      rightDownPos = { x: e.clientX, y: e.clientY };
      if (rotatable() && startRotateDrag(e.clientX)) {
        e.stopPropagation();
        e.preventDefault();
      }
    }
  }, true);
  canvas.addEventListener('contextmenu', (e) => { if (rotatable()) e.preventDefault(); });
  canvas.addEventListener('auxclick', (e) => {
    if (e.button === 1) e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (rotDrag) { updateRotateDrag(e.clientX, e.shiftKey); return; }
    if (!midPan) return;
    const dx = e.clientX - midPan.x;
    const dy = e.clientY - midPan.y;
    midPan.x = e.clientX;
    midPan.y = e.clientY;
    if (dx || dy) map.panBy([-dx, -dy], { animate: false });
  });
  window.addEventListener('mouseup', (e) => {
    if (rotDrag && e.button === 2) endRotateDrag(e.clientX, e.clientY);
    if (midPan && e.button === 1) {
      midPan = null;
      canvas.style.cursor = '';
    }
  });
  window.addEventListener('blur', () => {
    if (midPan) { midPan = null; canvas.style.cursor = ''; }
    if (rotDrag) { rotDrag = null; map.dragRotate.enable(); }
  });

  // ---------- MapLibre & DOM イベント結線 ----------
  function finishPainting({ clearBrush = false } = {}) {
    if (!painting) return;
    if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
    map.dragPan.enable();
    const p = painting;
    painting = null;
    if (clearBrush) setBrushData(null);
    if (!p.changes.size) { if (p.short) log('資金が足りません'); return; }
    const game = getGame();
    const entries = [...p.changes.values()];
    if (entries[0]?.land) {
      // 整地・植林：Undo で元に戻し、費用も返す
      const w = game.world;
      const total = entries.reduce((a, it) => a + (it.cost || 0), 0);
      const apply = (it, fwd) => {
        const on = fwd;
        if (it.land === 'plant') setForest(w, it.gx, it.gy, on);
        else if (it.land === 'cut') setForest(w, it.gx, it.gy, !on);
        else if (it.land === 'flat') (on ? flattenCell : unflattenCell)(w, it.gx, it.gy);
        else if (it.land === 'unflat') (on ? unflattenCell : flattenCell)(w, it.gx, it.gy);
      };
      doAction({
        already: true,
        cost: total,
        do: () => { for (const it of entries) apply(it, true); game.money -= total; },
        undo: () => { for (const it of entries) apply(it, false); game.money += total; },
      });
      const names = { plant: '🌲 植林', cut: '🪓 伐採', flat: '⛏️ 整地', unflat: '↩️ 整地を戻す' };
      log(`${names[entries[0].land]}：${entries.length}セル${total ? `（${formatYen(total)}）` : ''}${p.short ? '・資金が尽きたため途中まで' : ''}`);
      onChanged({ mesh: true, graph: true, top: true, info: true });
      return;
    }
    doAction({
      already: true,
      cost: 0,
      do: () => {
        for (const it of entries) {
          if (it.district) game.world.districts.setCell(it.gx, it.gy, it.next);
          else {
            game.world.mesh.setZone(it.gx, it.gy, it.nextZone);
            recordPlayerCell(game, it.gx, it.gy, { prevPop: it.prevPop, prevLv: it.prevLv, removed: !it.nextZone });
          }
        }
      },
      undo: () => {
        for (const it of entries) {
          if (it.district) { game.world.districts.setCell(it.gx, it.gy, it.prev); continue; }
          game.world.mesh.setZone(it.gx, it.gy, it.prevZone);
          if (it.prevZone) {
            const c = game.world.mesh.get(it.gx, it.gy);
            if (c) c.dev = it.prevDev;
          } else {
            recordPlayerCell(game, it.gx, it.gy, { removed: true });
          }
        }
      },
    });
    onChanged({ mesh: true, info: true });
  }

  // スマホのゾーニング時：1本指タッチはマップ移動より先に dragPan を止め、2本指なら即座にマップ移動/拡大縮小へ譲る
  canvas.addEventListener('touchstart', (e) => {
    const game = getGame();
    if (!game?.ready || tool !== 'zone') return;
    if (e.touches.length === 1) {
      map.dragPan.disable();
    } else if (e.touches.length >= 2) {
      finishPainting({ clearBrush: true });
      map.dragPan.enable();
    }
  }, { capture: true, passive: true });

  map.on('mousedown', async (e) => {
    const game = getGame();
    if (!game?.ready || tool !== 'zone' || e.originalEvent.button !== 0) return;
    map.dragPan.disable();
    painting = { changes: new Map(), dirty: false };
    const ll = [e.lngLat.lng, e.lngLat.lat];
    await ensureAround(ll[0], ll[1], BRUSH_KM[opt.brush] + 0.5);
    if (isRoadsideBrush(opt.brush)) { const rt = roadsideTarget(ll); if (rt) await ensurePath(rt.edge.path, 0.6); }
    if (!painting) return;
    paintMeshAt(ll);
    onChanged({ meshCellsOnly: true });
  });

  window.addEventListener('mouseup', () => finishPainting());

  map.on('touchstart', async (e) => {
    const game = getGame();
    if (!game?.ready || tool !== 'zone') return;
    const touches = e.originalEvent.touches;
    if (!touches || touches.length !== 1) {
      finishPainting({ clearBrush: true });
      return;
    }
    e.preventDefault();
    map.dragPan.disable();
    painting = { changes: new Map(), dirty: false };
    const ll = [e.lngLat.lng, e.lngLat.lat];
    setBrushData(brushPreview(ll));
    await ensureAround(ll[0], ll[1], BRUSH_KM[opt.brush] + 0.5);
    if (isRoadsideBrush(opt.brush)) { const rt = roadsideTarget(ll); if (rt) await ensurePath(rt.edge.path, 0.6); }
    if (!painting) return;
    paintMeshAt(ll);
    onChanged({ meshCellsOnly: true });
  });

  map.on('touchmove', (e) => {
    const game = getGame();
    if (!game?.ready || tool !== 'zone') return;
    const touches = e.originalEvent.touches;
    if (!touches || touches.length !== 1) {
      finishPainting({ clearBrush: true });
      return;
    }
    if (!painting) return;
    e.preventDefault();
    const ll = [e.lngLat.lng, e.lngLat.lat];
    setBrushData(brushPreview(ll));
    paintMeshAt(ll);
    if (painting.dirty) { painting.dirty = false; throttleMeshPaint(); }
  });

  window.addEventListener('touchend', () => {
    finishPainting({ clearBrush: true });
    if (tool === 'zone') map.dragPan.enable();
  });
  window.addEventListener('touchcancel', () => {
    finishPainting({ clearBrush: true });
    if (tool === 'zone') map.dragPan.enable();
  });

  function processMouseMove(e) {
    const game = getGame();
    if (!game?.ready || midPan) return;
    shiftHeld = e.originalEvent.shiftKey;
    altHeld = e.originalEvent.altKey;
    const ll = [e.lngLat.lng, e.lngLat.lat];
    let snap = null;

    if ((tool === 'road' || tool === 'rail') && opt.parallel) {
      lastMouse = { T: ll, lngLat: e.lngLat, point: e.point };
      parHover(e);
      setBrushData(null);
      return;
    } else if (tool === 'road' || tool === 'rail') {
      const hit = snapTargetForDraw(e.lngLat, curEdgeKind());
      const T = hit ? hit.ll : ll;
      if (hit) snap = hit.ll;
      lastMouse = { T, lngLat: e.lngLat, point: e.point };
      if (chain) {
        const g = chainPiece(T);
        const lv = autoLevel(g.path, curEdgeKind(), curGrade());
        preview = { ...g, lv, ev: evaluateInfraEdge(g.path, curEdgeKind(), curTracks(), curMaxSpeed(), curGrade(), lv.level) };
        analyzePreview(preview);
        refreshDraft();
        showTip(e.point);
      }
      setBrushData(null);
    } else if (tool === 'zone') {
      setBrushData(brushPreview(ll));
    } else if (tool === 'facility' && opt.facility === 'ic') {
      icHover(e);
      return;
    } else if (tool === 'facility' && opt.facility === 'overpass') {
      overpassHover(e);
      return;
    } else if (tool === 'hub') {
      hubHover(e);
      return;
    } else if (tool === 'facility') {
      const hit = game.world.graph.findNearestEdgePoint(ll, snapKmAt(e.lngLat, 15, { minKm: 0.008, maxKm: 1.5 }), (ed) => facilityMatchesEdge(opt.facility, ed));
      if (hit) snap = hit.ll;
      if (hit && (opt.facility === 'station' || opt.facility === 'shinkansen_station')) showStationTip(e.point, hit);
      else { setBrushData(null); hideTip(); }
    } else if (tool === 'line') {
      const hit = game.world.graph.findNearestNode(ll, snapKmAt(e.lngLat, getLineMode() === 'bus' ? 10 : 16, { minKm: 0.02, maxKm: 2 }), linePickFilter());
      if (hit) snap = hit.node.ll;
      setBrushData(null);
    } else if (tool === 'building') {
      buildingHover(e);
      return;
    } else {
      setBrushData(null);
    }

    setSnapPoint(snap);

    if (tool === 'view') {
      const now = performance.now();
      if (!map.isMoving() && now - lastHoverCheck >= 100) {
        lastHoverCheck = now;
        const f = map.queryRenderedFeatures(e.point, { layers: ['infra-nodes', 'hub-buildings-3d', 'special-buildings-3d', 'infra-edges', 'infra-underground', 'buildings-3d', 'mesh-fill'] });
        map.getCanvas().style.cursor = f.length ? 'pointer' : '';
      }
    }
  }

  map.on('mousemove', (e) => {
    const game = getGame();
    if (!game?.ready || midPan) return;
    // ゾーニングのドラッグ塗りは取りこぼさないよう即時セル反映し、GeoJSON/UI プレビュー更新は rAF で 1 フレーム1回にまとめる
    if (tool === 'zone' && painting) {
      paintMeshAt([e.lngLat.lng, e.lngLat.lat]);
      if (painting.dirty) { painting.dirty = false; throttleMeshPaint(); }
    }
    pendingMouseEvent = e;
    if (!mouseMoveRaf) {
      mouseMoveRaf = requestAnimationFrame(() => {
        mouseMoveRaf = 0;
        const ev = pendingMouseEvent;
        pendingMouseEvent = null;
        if (ev) processMouseMove(ev);
      });
    }
  });

  map.on('click', (e) => {
    const game = getGame();
    if (!game?.ready) return;
    shiftHeld = e.originalEvent.shiftKey;
    altHeld = e.originalEvent.altKey;
    const ll = [e.lngLat.lng, e.lngLat.lat];

    if ((tool === 'road' || tool === 'rail') && opt.parallel) {
      parClick(e);
    } else if (tool === 'road' || tool === 'rail') {
      const hit = snapTargetForDraw(e.lngLat, curEdgeKind());
      if (!chain) { startChain(e.lngLat); return; }
      const T = hit ? hit.ll : ll;
      if (distKm(chain.P, T) < 0.012) return;
      commitPiece(T, hit);
    } else if (tool === 'facility' && opt.facility === 'ic') {
      icClick(e.lngLat);
    } else if (tool === 'facility' && opt.facility === 'overpass') {
      overpassClick(e.lngLat);
    } else if (tool === 'facility') {
      placeFacility(e.lngLat);
    } else if (tool === 'hub') {
      const at = rotHold ? rotHold.anchor.lngLat : e.lngLat;
      rotHold = null;
      placeHub(at);
    } else if (tool === 'building') {
      if (rotHold) {
        const at = rotHold.anchor.lngLat;
        placeBuilding(at, true).finally(() => { rotHold = null; });
      } else placeBuilding(e.lngLat, e.originalEvent.altKey);
    } else if (tool === 'remove') {
      removeAt(e.lngLat);
    } else if (tool === 'line') {
      const bus = getLineMode() === 'bus';
      const hit = game.world.graph.findNearestNode(ll, snapKmAt(e.lngLat, bus ? 10 : 16, { minKm: 0.02, maxKm: 2 }), linePickFilter());
      // バス：経路上のクリックはバス停の追加・削除（交差点・駅より優先しない）
      if (bus && !hit && onLineRouteClick(ll)) return;
      if (hit) onLinePick(hit.node.id);
      else log(bus ? 'バスが通る交差点・駅をクリックしてください（できた経路をクリックするとバス停の追加・削除）' : '系統の停車駅にする駅をクリックしてください');
    } else if (tool === 'view') {
      const nodeFeat = map.queryRenderedFeatures(e.point, { layers: ['infra-nodes'] })[0];
      if (nodeFeat) { onInspect({ kind: 'node', id: nodeFeat.properties.id }); return; }
      if (onPickVehicle(e)) return;
      const hubFeat = map.queryRenderedFeatures(e.point, { layers: ['hub-buildings-3d'] })[0];
      if (hubFeat && hubFeat.properties.nodeId) { onInspect({ kind: 'node', id: hubFeat.properties.nodeId }); return; }
      const nearNode = game.world.graph.findNearestNode(ll, snapKmAt(e.lngLat, 14, { minKm: 0.012, maxKm: 1.5 }), (n) => INFRA_NODES[n.kind].isFacility);
      if (nearNode) { onInspect({ kind: 'node', id: nearNode.node.id }); return; }
      // 交差点・JCT
      const jr = 7;
      const jFeat = (map.getLayer('junction-badges') ? map.queryRenderedFeatures(e.point, { layers: ['junction-badges'] })[0] : null)
        || (map.getLayer('infra-junctions') ? map.queryRenderedFeatures([[e.point.x - jr, e.point.y - jr], [e.point.x + jr, e.point.y + jr]], { layers: ['infra-junctions'] })[0] : null);
      if (jFeat) { onInspect({ kind: 'node', id: jFeat.properties.id }); return; }
      const sbFeat = map.queryRenderedFeatures(e.point, { layers: ['special-buildings-3d'] })[0];
      if (sbFeat && sbFeat.properties.id) { onInspect({ kind: 'building', id: sbFeat.properties.id }); return; }
      const nearBld = game.world.buildings?.findNearest(ll, snapKmAt(e.lngLat, 14, { minKm: 0.012, maxKm: 0.8 }));
      if (nearBld) { onInspect({ kind: 'building', id: nearBld.building.id }); return; }
      const edgeFeat = map.queryRenderedFeatures(e.point, { layers: ['infra-edges', 'infra-underground'] })[0];
      if (edgeFeat) { onInspect({ kind: 'edge', id: edgeFeat.properties.id }); return; }
      const nearEdge = game.world.graph.findNearestEdgePoint(ll, snapKmAt(e.lngLat, 10, { minKm: 0.006, maxKm: 1.0 }));
      if (nearEdge) { onInspect({ kind: 'edge', id: nearEdge.edge.id }); return; }
      const bldFeat = map.queryRenderedFeatures(e.point, { layers: ['buildings-3d'] })[0];
      if (bldFeat && bldFeat.properties.k) {
        const [gx, gy] = parseCellKey(bldFeat.properties.k);
        onInspect({ kind: 'cell', gx, gy });
        return;
      }
      const cellFeat = map.queryRenderedFeatures(e.point, { layers: ['mesh-fill'] })[0];
      if (cellFeat && !cellFeat.properties.macro) {
        const [gx, gy] = parseCellKey(cellFeat.properties.k);
        onInspect({ kind: 'cell', gx, gy });
        return;
      }
      onInspect({ kind: 'point', ll });
    }
  });

  map.on('dblclick', (e) => { if (chain) { e.preventDefault(); endChain(); } });
  map.on('contextmenu', (e) => {
    const moved = rightDownPos ? Math.hypot(e.originalEvent.clientX - rightDownPos.x, e.originalEvent.clientY - rightDownPos.y) : 0;
    rightDownPos = null;
    if (chain && moved < 6) { e.preventDefault(); endChain(); }
    else if (par && moved < 6) { e.preventDefault(); cancelPar(); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Shift') { shiftHeld = false; redrawPreview(); }
    if (e.key === 'Alt') { altHeld = false; redrawPreview(); }
  });
  window.addEventListener('blur', () => {
    if (shiftHeld || altHeld) { shiftHeld = false; altHeld = false; redrawPreview(); }
  });

  const ZONE_SHORTCUTS = {
    r: ['R_LOW', 'R_HIGH', 'C_LOW'],
    c: ['C_HIGH', 'O_HIGH'],
    o: ['O_HIGH'],
    i: ['I_LIGHT', 'I_HEAVY'],
    f: ['A'],
    x: ['X'],
  };

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Shift' && !shiftHeld) { shiftHeld = true; redrawPreview(); }
    if (e.key === 'Alt' && !altHeld) { altHeld = true; redrawPreview(); }
    if (e.target.closest('input, textarea, select')) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      redo();
      return;
    }
    if (e.ctrlKey || e.metaKey) return;

    const lk = e.key.toLowerCase();
    const keys = { 1: 'road', 2: 'rail', 3: 'facility', 4: 'hub', 5: 'zone', 6: 'remove', 7: 'building', 8: 'line', 9: 'select' };
    if (tool === 'select' && (e.key === 'Delete' || e.key === 'Backspace') && selectionSize(selection)) { e.preventDefault(); bulkRemove(); return; }
    if (tool === 'select' && e.key === 'Escape' && selectionSize(selection)) { clearSelection(); return; }
    if (keys[e.key]) setTool(keys[e.key]);
    else if (e.key === 'Escape') {
      if (icPick) cancelIcPick();
      else if (chain) endChain();
      else if (par) cancelPar();
      else if (tool !== 'view') setTool('view');
      else onInspect(null);
    }
    else if (tool === 'zone' && ZONE_SHORTCUTS[lk]) {
      const cycle = ZONE_SHORTCUTS[lk];
      const idx = cycle.indexOf(opt.zone);
      opt.zone = cycle[(idx + 1) % cycle.length];
      onUIUpdate();
    } else if (tool === 'facility' && opt.facility === 'ic' && (lk === 'q' || e.key === 'Tab')) {
      if (e.key === 'Tab') e.preventDefault();
      cycleIcForm();
    } else if ((tool === 'road' || tool === 'rail') && lk === 'n') {
      setOption('parallel', !opt.parallel);
      onUIUpdate();
    } else if ((tool === 'road' || tool === 'rail') && opt.parallel && (lk === 'q' || e.key === 'Tab')) {
      if (e.key === 'Tab') e.preventDefault();
      const keys2 = PARALLEL_SPACING.map(([k]) => k);
      opt.parSpacing = keys2[(keys2.indexOf(opt.parSpacing) + 1) % keys2.length];
      onUIUpdate();
      if (lastMouse) parHover({ lngLat: lastMouse.lngLat, point: lastMouse.point });
    } else if ((tool === 'road' || tool === 'rail') && (lk === 'q' || lk === 'c' || e.key === 'Tab')) {
      if (e.key === 'Tab') e.preventDefault();
      opt.curve = opt.curve === 'smooth' ? 'straight' : 'smooth';
      onUIUpdate();
      redrawPreview();
    } else if ((tool === 'road' || tool === 'rail') && lk === 'e') {
      const def = INFRA_EDGES[curEdgeKind()];
      const allowed = def?.allowedGrades || ['surface', 'elevated', 'underground'];
      if (allowed.length > 1) {
        const gKey = tool === 'rail' ? 'railGrade' : 'roadGrade';
        const idx = allowed.indexOf(opt[gKey]);
        opt[gKey] = allowed[(idx + 1) % allowed.length];
        onUIUpdate();
        redrawPreview();
      }
    } else if ((tool === 'road' || tool === 'rail') && lk === 'p') {
      opt.plan = !opt.plan;
      onUIUpdate();
      redrawPreview();
    } else if (tool === 'rail' && lk === 'b' && opt.parallel) {
      opt.parStations = !opt.parStations;
      onUIUpdate();
      if (lastMouse) parHover({ lngLat: lastMouse.lngLat, point: lastMouse.point });
    } else if (tool === 'rail' && lk === 'b') {
      opt.autoStation = !opt.autoStation;
      onUIUpdate();
      redrawPreview();
    } else if (tool === 'hub' && lk === 'r') {
      rotateHubPreview((e.shiftKey ? -1 : 1) * (e.altKey ? 5 : 15));
    } else if ((tool === 'road' || tool === 'rail' || tool === 'facility') && lk === 'r') {
      opt.trace = !opt.trace;
      refCache.dirty = true;
      onUIUpdate();
      redrawPreview();
    }
  });

  // ---------- 並走敷設（N）：既存の線路・道路の隣に平行な別線を敷く ----------
  // 1 回目のクリックで始点、2 回目で終点（同じ場所をもう一度＝ダブルクリックでその駅間だけ）。カーソルのある側に敷く
  let par = null; // { cor, sA, side, edgeId, range:[s0,s1] }
  let parPlan = null;
  let parCorCache = null;

  function ensureParLayers() {
    if (map.getSource('par-hl')) return;
    map.addSource('par-hl', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'par-src', type: 'line', source: 'par-hl', filter: ['==', ['get', 'r'], 'src'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#f97316', 'line-width': 10, 'line-opacity': 0.28 } });
    map.addLayer({ id: 'par-new', type: 'line', source: 'par-hl', filter: ['==', ['get', 'r'], 'new'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#5b6cff', 'line-width': 4, 'line-opacity': 0.95 } });
    map.addLayer({ id: 'par-st', type: 'circle', source: 'par-hl', filter: ['==', ['get', 'r'], 'st'], paint: { 'circle-radius': 6, 'circle-color': '#fff', 'circle-stroke-color': '#5b6cff', 'circle-stroke-width': 3 } });
  }

  function setParData(feats) {
    ensureParLayers();
    map.getSource('par-hl')?.setData(feats ? fc(feats) : EMPTY);
  }

  function cancelPar() {
    const had = !!(par || parPlan);
    par = null;
    parPlan = null;
    if (map.getSource('par-hl')) setParData(null);
    const tip = tipEl();
    if (tip && had) tip.hidden = true;
  }

  function parCorridor(edgeId) {
    const g = getGame().world.graph;
    if (parCorCache && parCorCache.edgeId === edgeId && parCorCache.ver === g._version) return parCorCache.cor;
    const cor = corridorFrom(g, edgeId);
    parCorCache = { edgeId, ver: g._version, cor };
    return cor;
  }

  function parSourceHit(lngLat) {
    const g = getGame().world.graph;
    const mode = INFRA_EDGES[curEdgeKind()]?.mode;
    const r = snapKmAt(lngLat, 16, { minKm: 0.01, maxKm: 1.2 });
    return g.findNearestEdgePoint([lngLat.lng, lngLat.lat], r, (e) => e.mode === mode);
  }

  function parSpec() {
    return { kind: curEdgeKind(), tracks: curTracks(), maxSpeedKmh: curMaxSpeed(), grade: curGrade() };
  }

  function parBuildPlan(cor, sA, sB, side) {
    const g = getGame().world.graph;
    const sp = parSpec();
    const plan = planParallel(g, cor, sA, sB, side, { kind: sp.kind, tracks: sp.tracks, spacing: opt.parSpacing, stations: opt.parStations && tool === 'rail' });
    if (!plan) return null;
    plan.ev = evaluateInfraEdge(plan.path, sp.kind, sp.tracks, sp.maxSpeedKmh, sp.grade);
    const stKind = sp.kind === 'shinkansen' ? 'shinkansen_station' : 'station';
    plan.stCost = plan.stations.length * (INFRA_NODES[stKind]?.cost || 0);
    plan.cost = plan.ev.cost + plan.stCost;
    return plan;
  }

  function parShow(plan, cor, point, label) {
    const feats = [];
    if (cor) feats.push({ type: 'Feature', properties: { r: 'src' }, geometry: { type: 'LineString', coordinates: cor.xy.map(toLL) } });
    if (plan) {
      feats.push({ type: 'Feature', properties: { r: 'new' }, geometry: { type: 'LineString', coordinates: plan.path } });
      for (const st of plan.stations) feats.push({ type: 'Feature', properties: { r: 'st' }, geometry: { type: 'Point', coordinates: st.ll } });
    }
    setParData(feats);
    const tip = tipEl();
    if (!tip) return;
    if (!plan) {
      tip.innerHTML = label;
      placeTip(tip, point);
      return;
    }
    const game = getGame();
    const warns = [];
    if (plan.cost > game.money && !opt.plan) warns.push('資金不足');
    const lock = checkLocked(plan.ev.kind);
    if (lock) warns.push(lock);
    const sp = PARALLEL_SPACING.find(([k]) => k === opt.parSpacing)?.[1] || '';
    const tags = [`${plan.side > 0 ? '左' : '右'}側`, `間隔 ${Math.round(plan.offsetKm * 1000)}m（${sp}）`];
    if (plan.stations.length) tags.push(`🚉 駅 ${plan.stations.length}（${formatYen(plan.stCost)}）`);
    if (opt.plan) tags.push('📝 計画');
    tip.innerHTML = `⇉ <b>${plan.ev.lengthKm.toFixed(2)}km</b> · ${formatYen(plan.cost)} · ${Math.round(plan.ev.designSpeedKmh)}km/h`
      + `<br>${tags.map((t) => `<span class="tag">${t}</span>`).join(' ')}`
      + `<br><small>${label}</small>`
      + `${warns.length ? `<br><span class="warn">${warns.join('・')}</span>` : ''}`;
    placeTip(tip, point);
  }

  function parSnapS(cor, s, lngLat) {
    const hit = snapSToNode(cor, s, snapKmAt(lngLat, 12, { minKm: 0.01, maxKm: 0.5 }));
    return hit ? hit.s : s;
  }

  function parHover(e) {
    const game = getGame();
    if (!game) return;
    const p = toXY([e.lngLat.lng, e.lngLat.lat]);
    if (par) {
      const pr = projectOnCorridor(par.cor, p);
      const side = pr.dist > 0.002 ? pr.side : par.side;
      par.side = side;
      const sB = parSnapS(par.cor, pr.s, e.lngLat);
      const near = Math.abs(sB - par.sA) < 0.03;
      parPlan = near ? parBuildPlan(par.cor, par.range[0], par.range[1], side) : parBuildPlan(par.cor, par.sA, sB, side);
      parShow(parPlan, par.cor, e.point, near ? 'もう一度クリックでこの駅間に敷く／動かして終点を決める' : 'クリックで終点（Esc・右クリックで取消）');
      return;
    }
    const hit = parSourceHit(e.lngLat);
    if (!hit) {
      parPlan = null;
      setParData(null);
      const tip = tipEl();
      if (tip) { tip.innerHTML = `⇉ 並走：並べたい${tool === 'rail' ? '線路' : '道路'}にカーソルを合わせてください`; placeTip(tip, e.point); }
      return;
    }
    const cor = parCorridor(hit.edge.id);
    const pr = projectOnCorridor(cor, p);
    const range = cor.edgeRanges.get(hit.edge.id);
    parPlan = parBuildPlan(cor, range[0], range[1], pr.side);
    parShow(parPlan, cor, e.point, 'クリックで始点・ダブルクリックでこの駅間');
  }

  function parClick(e) {
    const p = toXY([e.lngLat.lng, e.lngLat.lat]);
    if (!par) {
      const hit = parSourceHit(e.lngLat);
      if (!hit) { log(`並走させる${tool === 'rail' ? '線路' : '道路'}をクリックしてください`); return; }
      const cor = parCorridor(hit.edge.id);
      const pr = projectOnCorridor(cor, p);
      par = { cor, sA: parSnapS(cor, pr.s, e.lngLat), side: pr.side, edgeId: hit.edge.id, range: cor.edgeRanges.get(hit.edge.id) };
      parHover(e);
      return;
    }
    parHover(e);
    if (parPlan) commitPar(parPlan);
  }

  async function commitPar(plan) {
    if (committing) return;
    const game = getGame();
    if (!game || !plan) return;
    committing = true;
    try {
      const sp = parSpec();
      await ensurePath(plan.path, 0.25);
      const ev = evaluateInfraEdge(plan.path, sp.kind, sp.tracks, sp.maxSpeedKmh, sp.grade);
      if (blockedByLock(sp.kind)) return;
      const stKind = sp.kind === 'shinkansen' ? 'shinkansen_station' : 'station';
      if (plan.stations.length && checkLocked(stKind)) plan.stations = [];
      if (opt.plan) {
        const piece = {
          id: `P${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          path: plan.path.map((q) => [q[0], q[1]]),
          kind: sp.kind, tracks: sp.tracks, maxSpeedKmh: sp.maxSpeedKmh, grade: sp.grade,
          cost: ev.cost, lengthKm: ev.lengthKm,
          parallel: true,
          stations: plan.stations.map((st) => ({ ll: st.ll, name: st.name, kind: st.kind })),
        };
        const add = () => { const gm = getGame(); gm.plans = [...(gm.plans || []), piece]; };
        const del = () => { const gm = getGame(); gm.plans = (gm.plans || []).filter((q) => q.id !== piece.id); };
        add();
        doAction({ already: true, cost: 0, do: add, undo: del });
        sfx('click', { ll: midLL(piece.path) });
        cancelPar();
        refreshPlans();
        return;
      }
      const stCost = plan.stations.length * (INFRA_NODES[stKind]?.cost || 0);
      if (ev.cost + stCost > game.money) { log(`資金が足りません（${formatYen(ev.cost + stCost)}）`); return; }
      const res = commitGraphAction(
        (g) => commitParallel(g, plan, { ...sp, withStations: plan.stations.length > 0 }),
        (r) => ev.cost + r.stations.length * (INFRA_NODES[stKind]?.cost || 0),
      );
      if (!res) { log('並走線を敷けませんでした'); return; }
      sfx(isRailKind(sp.kind) ? 'layRail' : 'layRoad', { ll: midLL(plan.path), kind: sp.kind, grade: sp.grade, lengthKm: ev.lengthKm });
      log(`⇉ 並走線 ${ev.lengthKm.toFixed(1)}km を敷設しました（${formatYen(ev.cost)}）${res.stations.length ? `・駅 ${res.stations.length}` : ''}`);
      for (const n of res.stations) onBuilt({ type: 'node', node: n });
      cancelPar();
      onChanged({ graph: true, top: true, info: true });
    } finally {
      committing = false;
    }
  }

  // ---------- 範囲選択ツール（9）：ドラッグした矩形にかかるエッジ・施設・建物を選び、一括撤去・一括改良 ----------
  let selection = emptySelection();
  let selBox = null; // { a:[x,y], b:[x,y], mode:'set'|'add'|'sub' }
  const selFilter = { road: true, rail: true, facility: true, building: true };
  let selBoxEl = null;
  function selBoxDiv() {
    if (selBoxEl) return selBoxEl;
    selBoxEl = document.createElement('div');
    selBoxEl.className = 'sel-box';
    selBoxEl.hidden = true;
    map.getContainer().appendChild(selBoxEl);
    return selBoxEl;
  }
  function ensureSelLayers() {
    if (map.getSource('sel-hl')) return;
    map.addSource('sel-hl', { type: 'geojson', data: EMPTY });
    map.addLayer({ id: 'sel-hl-line', type: 'line', source: 'sel-hl', filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#f97316', 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 5, 15, 14] } });
    map.addLayer({ id: 'sel-hl-pt', type: 'circle', source: 'sel-hl', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 6, 15, 13], 'circle-color': 'rgba(249,115,22,0.25)', 'circle-stroke-color': '#f97316', 'circle-stroke-width': 2.5 } });
  }
  function refreshSelLayer() {
    const game = getGame();
    if (!game?.world) return;
    ensureSelLayers();
    pruneSelection(game.world, selection);
    const g = game.world.graph;
    const feats = [];
    for (const id of selection.edgeIds) { const e = g.getEdge(id); if (e) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: e.path } }); }
    for (const id of selection.nodeIds) { const n = g.getNode(id); if (n) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: n.ll } }); }
    const bmap = new Map((game.world.buildings?.all() || []).map((b) => [b.id, b]));
    for (const id of selection.buildingIds) { const b = bmap.get(id); if (b) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: b.ll } }); }
    map.getSource('sel-hl')?.setData(fc(feats));
  }
  function setSelection(next) {
    selection = next;
    refreshSelLayer();
    onUIUpdate();
  }
  function clearSelection() { setSelection(emptySelection()); }
  const projectPx = (ll) => { const p = map.project(ll); return [p.x, p.y]; };
  // クリック（ほぼ動かさない）：その地点の 1 要素を選ぶ（Shift で追加・Alt で外す）
  function pickOneAt(px) {
    const game = getGame();
    const ll = map.unproject(px);
    const lngLat = { lng: ll.lng, lat: ll.lat };
    const rKm = snapKmAt(lngLat, 12, { minKm: 0.006, maxKm: 1.2 });
    const one = emptySelection();
    const P = [ll.lng, ll.lat];
    const b = selFilter.building ? game.world.buildings?.findNearest(P, Math.max(0.02, rKm * 1.2)) : null;
    if (b) { one.buildingIds.add(b.building.id); return one; }
    const n = selFilter.facility ? game.world.graph.findNearestNode(P, rKm, (x) => INFRA_NODES[x.kind]?.isFacility && !x.fixed) : null;
    if (n) { one.nodeIds.add(n.node.id); return one; }
    const e = game.world.graph.findNearestEdgePoint(P, rKm);
    if (e && (e.edge.mode === 'rail' ? selFilter.rail : selFilter.road)) one.edgeIds.add(e.edge.id);
    return one;
  }
  function finishSelBox() {
    const box = selBox;
    selBox = null;
    selBoxDiv().hidden = true;
    map.dragPan.enable();
    const game = getGame();
    if (!box || !game?.world) return;
    const small = Math.hypot(box.b[0] - box.a[0], box.b[1] - box.a[1]) < 5;
    const picked = small ? pickOneAt(box.b) : collectInRect(game.world, normRect(box.a, box.b), projectPx, selFilter);
    if (box.mode === 'add') setSelection(mergeSelection(selection, picked));
    else if (box.mode === 'sub') {
      const next = mergeSelection(selection, emptySelection());
      for (const k of ['edgeIds', 'nodeIds', 'buildingIds']) for (const id of picked[k]) next[k].delete(id);
      setSelection(next);
    } else setSelection(picked);
    if (selectionSize(selection)) sfx('click', {});
  }
  const canvasXY = (ev) => { const r = canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
  canvas.addEventListener('mousedown', (ev) => {
    const game = getGame();
    if (!game?.ready || tool !== 'select' || ev.button !== 0) return;
    map.dragPan.disable();
    const p = canvasXY(ev);
    selBox = { a: p, b: p, mode: ev.shiftKey ? 'add' : ev.altKey ? 'sub' : 'set' };
  }, true);
  window.addEventListener('mousemove', (ev) => {
    if (!selBox) return;
    selBox.b = canvasXY(ev);
    const r = normRect(selBox.a, selBox.b);
    const el = selBoxDiv();
    el.hidden = (r.x1 - r.x0) + (r.y1 - r.y0) < 6;
    el.classList.toggle('sub', selBox.mode === 'sub');
    Object.assign(el.style, { left: `${r.x0}px`, top: `${r.y0}px`, width: `${r.x1 - r.x0}px`, height: `${r.y1 - r.y0}px` });
  });
  window.addEventListener('mouseup', () => { if (selBox) finishSelBox(); });

  function selectionInfo() {
    const game = getGame();
    if (!game?.world) return null;
    pruneSelection(game.world, selection);
    const size = selectionSize(selection);
    const summary = summarizeSelection(game.world, selection, SALVAGE_RATE);
    const ops = {};
    for (const [op, label] of BULK_OPS) {
      const p = planBulkUpgrade(game.world.graph, selection.edgeIds, op);
      ops[op] = { label, n: p.edges.length, cost: p.cost };
    }
    return { size, summary, ops, filter: { ...selFilter } };
  }
  function setSelFilter(key, val) {
    if (!(key in selFilter)) return;
    selFilter[key] = !!val;
    onUIUpdate();
  }
  // 一括撤去：建物・施設・路線をまとめて撤去し、Undo 1 回で戻せる
  function bulkRemove() {
    const game = getGame();
    if (!game?.world || !selectionSize(selection)) return;
    const g = game.world.graph;
    const B = game.world.buildings;
    const sum = summarizeSelection(game.world, selection, SALVAGE_RATE);
    const beforeG = g.serialize();
    const beforeB = B ? B.serialize() : null;
    for (const id of selection.buildingIds) B?.remove(id);
    for (const id of selection.nodeIds) if (g.getNode(id)) g.removeNode(id);
    for (const id of selection.edgeIds) if (g.getEdge(id)) g.removeEdge(id);
    const afterG = g.serialize();
    const afterB = B ? B.serialize() : null;
    const refund = sum.refund;
    game.money += refund;
    doAction({
      already: true,
      cost: -refund,
      do: () => { game.world.graph.deserialize(afterG); if (afterB) game.world.buildings.deserialize(afterB); game.money += refund; },
      undo: () => { game.world.graph.deserialize(beforeG); if (beforeB) game.world.buildings.deserialize(beforeB); game.money -= refund; },
    });
    const parts = [];
    if (sum.railN) parts.push(`鉄道${sum.railN}区間`);
    if (sum.roadN) parts.push(`道路${sum.roadN}区間`);
    if (sum.facilities) parts.push(`施設${sum.facilities}か所`);
    if (sum.buildings) parts.push(`建物${sum.buildings}棟`);
    log(`🗑️ ${parts.join('・')}を一括撤去しました${refund > 0 ? `（売却益 +${formatYen(refund)}）` : ''}`);
    sfx('demolish', { size: Math.min(1, 0.4 + selectionSize(selection) * 0.05) });
    selection = emptySelection();
    refreshSelLayer();
    onChanged({ mesh: true, graph: true, buildings: true, top: true, info: true });
  }
  function bulkUpgrade(op) {
    const game = getGame();
    if (!game?.world || !selection.edgeIds.size) return;
    const plan = planBulkUpgrade(game.world.graph, selection.edgeIds, op);
    const label = BULK_OPS.find(([k]) => k === op)?.[1] || op;
    if (!plan.edges.length) { log(`${label}：対象になる区間がありません（すでに上限、または対応していない種別です）`); return; }
    if (plan.cost > game.money) { log(`資金が足りません（${label} ${formatYen(plan.cost)}）`); return; }
    const done = commitGraphAction((gr) => {
      let n = 0;
      for (const x of plan.edges) if (gr.upgradeEdge(x.id, x.spec)?.changed) n++;
      return n || null;
    }, plan.cost);
    if (!done) return;
    log(`🔧 ${done}区間を${label}しました（${formatYen(plan.cost)}${plan.skipped ? `・対象外 ${plan.skipped}区間` : ''}）`);
    const e0 = game.world.graph.getEdge(plan.edges[0].id);
    if (e0) sfx(e0.mode === 'rail' ? 'layRail' : 'layRoad', { ll: e0.path[0], kind: e0.kind, grade: e0.grade });
    refreshSelLayer();
    onChanged({ graph: true, top: true, info: true });
  }

  return {
    getTool: () => tool,
    selectionInfo,
    setSelFilter,
    clearSelection,
    bulkRemove,
    bulkUpgrade,
    refreshSelection: refreshSelLayer,
    getOpt: () => opt,
    isPainting: () => !!painting,
    isChaining: () => !!chain,
    canUndo: () => history.length > 0,
    canRedo: () => future.length > 0,
    setTool,
    setOption,
    upgradeEdges,
    upgradeStation,
    buildPassage,
    setDepot,
    setFreightYard,
    setFlyover,
    setAirRoutes,
    setRoadExtra,
    setJunctionOption,
    setModule,
    removePassage,
    setJunctionControl,
    buildOverpassAt,
    rotateHub,
    runwayLabel,
    setEdgeOneway,
    reverseEdge,
    refreshPlans,
    buildPlans,
    undo,
    redo,
    clearHistory,
    endChain,
    invalidateRefCache: () => {
      refCache.dirty = true;
      if (typeof map.once === 'function') map.once('idle', () => { refCache.dirty = true; });
    },
  };
}
