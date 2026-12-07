// 現代広域インフラ（道路・鉄道）の設計速度・カーブ減速・建設費・維持費・輸送容量の評価
import { pathLengthKm, analyzePathCurvature } from '../geo.js';
import { elevation, slope } from '../terrain.js';
import { INFRA_EDGES, INFRA_GRADES, INFRA_LEVELS, APPROACH_KM_PER_LEVEL, resolveEdgeLevel, levelHeightM } from '../config/constants.js';

export function resolveEdgeGrade(def, grade = null) {
  const allowed = def?.allowedGrades || ['surface', 'elevated', 'underground'];
  if (grade && INFRA_GRADES[grade] && allowed.includes(grade)) return grade;
  return def?.defaultGrade || 'surface';
}

export function evaluateInfraEdge(path, kind, tracks = null, maxSpeedKmh = null, grade = null, level = null) {
  const def = INFRA_EDGES[kind];
  if (!def) throw new Error(`Unknown infra edge kind: ${kind}`);
  const tCount = Math.max(1, Number(tracks) || def.defaultTracks);
  const targetSpeedKmh = Math.max(20, Number(maxSpeedKmh) || def.maxSpeedKmh);
  const gKey = resolveEdgeGrade(def, grade);
  const gradeDef = INFRA_GRADES[gKey];
  const baseGradeDef = INFRA_GRADES[def.defaultGrade || 'surface'] || INFRA_GRADES.surface;
  const lvl = resolveEdgeLevel(gKey, level);
  const levelCostMult = INFRA_LEVELS[String(lvl)]?.costMult ?? gradeDef.costMult;
  const curv = analyzePathCurvature(path);
  const lengthKm = curv.totalLenKm || pathLengthKm(path);
  const radiusKm = curv.minRadiusKm;

  let water = 0;
  let known = 0;
  let slopeSum = 0;
  let slopeCount = 0;
  const hs = [];
  const step = Math.max(1, Math.round(path.length / 300));

  for (let i = 0; i < path.length; i += step) {
    const [lon, lat] = path[i];
    const h = elevation(lon, lat);
    if (h === undefined) continue;
    known++;
    if (Number.isNaN(h)) {
      water++;
      hs.push(0);
    } else {
      hs.push(h);
      const s = slope(lon, lat);
      if (s !== undefined && !Number.isNaN(s)) {
        slopeSum += s;
        slopeCount++;
      }
    }
  }

  // 移動平均からの偏差で起伏（トンネル・切盛土）を算出
  let dev = 0;
  for (let i = 0; i < hs.length; i++) {
    let sum = 0;
    let cnt = 0;
    for (let k = Math.max(0, i - 5); k <= Math.min(hs.length - 1, i + 5); k++) {
      sum += hs[k];
      cnt++;
    }
    dev += Math.abs(hs[i] - sum / cnt);
  }
  dev = hs.length ? dev / hs.length : 0;

  const avgSlope = slopeCount ? slopeSum / slopeCount : 0;

  // セグメント別の局所曲線半径による速度制限＋連続カーブ（屈曲度）・急勾配による減速
  const curveFactor = def.curveFactor || 1.0;
  // 道路は道路構造令並み（80km/h で半径280m・片勾配込みの横加速度 約1.7m/s²）
  const lateralA = (def.mode === 'rail' ? 0.72 : 1.7) * curveFactor;
  let segTimeHr = 0;
  for (let i = 0; i < curv.segments.length; i++) {
    const seg = curv.segments[i];
    const vCurve = Number.isFinite(seg.radiusKm)
      ? 3.6 * Math.sqrt(seg.radiusKm * 1000 * lateralA)
      : targetSpeedKmh;
    const vLocal = Math.max(18, Math.min(targetSpeedKmh, vCurve));
    segTimeHr += seg.lenKm / vLocal;
  }
  const integratedSpeed = segTimeHr > 0 ? lengthKm / segTimeHr : targetSpeedKmh;
  // 連続カーブ（蛇行）の減速。道路は1つのカーブの減速を半径で見ているので、くねくね続く区間だけに効かせる
  const sinuosityCoeff = (def.mode === 'rail' ? 0.22 : 0.15) / curveFactor;
  const sinuosityExcess = def.mode === 'rail' ? curv.sinuosityRadPerKm : Math.max(0, curv.sinuosityRadPerKm - 2.0);
  const sinuosityScale = 1 / (1 + sinuosityExcess * sinuosityCoeff);
  const gradeScale = 1 / (1 + Math.max(0, avgSlope - 0.02) * (def.mode === 'rail' ? 6.0 : 3.5));
  const rawSpeed = Math.max(18, Math.min(targetSpeedKmh, integratedSpeed * sinuosityScale * gradeScale));
  const designSpeedKmh = Math.abs(targetSpeedKmh - rawSpeed) < 1e-6 ? targetSpeedKmh : rawSpeed;
  const curvePenaltyKmh = Math.max(0, targetSpeedKmh - designSpeedKmh);
  const sinuosityDegPerKm = curv.sinuosityRadPerKm * (180 / Math.PI);

  const n = Math.max(1, known);
  const hillScale = Math.min(def.hillScale ?? 1.0, gradeDef.hillScale);
  const adds = {
    hill: Math.min(3.5, (dev / 18 + avgSlope * 6) * hillScale),
    water: (water / n) * 4.5,
  };
  const mult = 1 + adds.hill + adds.water;

  // 車線数・線数・設計最高速度・構造（地上/高架/地下）による単価スケーリング
  const trackRatio = tCount / def.defaultTracks;
  const trackScale = 0.4 + 0.6 * trackRatio;
  const speedRatio = targetSpeedKmh / def.maxSpeedKmh;
  const speedScale = 0.72 + 0.28 * Math.pow(Math.max(0.5, speedRatio), 1.4);
  // 構造（地上/高架/地下）と層による単価。既定構造（地下鉄なら地下1層）を 1 とした比
  const gradeCostScale = levelCostMult / baseGradeDef.costMult;
  // 高低差を上り下りするアプローチ区間（両端）。区間が短すぎると取付が収まらない
  const approachKm = Math.abs(lvl) * (APPROACH_KM_PER_LEVEL[def.mode] || 0.2) * 2;
  const approachTooShort = lvl !== 0 && lengthKm < approachKm;

  const cost = Math.round(def.perKm * lengthKm * mult * trackScale * speedScale * gradeCostScale);
  const upkeep = Math.round(cost * def.upkeepRate);
  const capacity = Math.round(def.capacityPerTrack * tCount);
  const freeFlowTimeMin = lengthKm > 0 ? (lengthKm / designSpeedKmh) * 60 : 0;

  return {
    kind,
    mode: def.mode,
    grade: gKey,
    level: lvl,
    heightM: levelHeightM(lvl),
    approachKm,
    approachTooShort,
    tracks: tCount,
    targetSpeedKmh,
    lengthKm,
    radiusKm,
    designSpeedKmh,
    curvePenaltyKmh,
    sinuosityDegPerKm,
    freeFlowTimeMin,
    capacity,
    adds,
    mult,
    cost,
    upkeep,
    terrainKnown: known > 0,
  };
}

// 既存エッジのアップグレード／改良（種別・車線/線数・最高速度・地上/高架/地下変更）の費用を計算
export function evaluateUpgradeCost(edge, { kind = edge.kind, tracks = edge.tracks, maxSpeedKmh = edge.targetSpeedKmh, grade = edge.grade, level = null } = {}) {
  const def = INFRA_EDGES[kind];
  if (!def) throw new Error(`Unknown infra edge kind: ${kind}`);
  const nextGrade = resolveEdgeGrade(def, grade);
  const curGrade = edge.grade || INFRA_EDGES[edge.kind]?.defaultGrade || 'surface';
  const curSpeed = edge.targetSpeedKmh || INFRA_EDGES[edge.kind]?.maxSpeedKmh || def.maxSpeedKmh;
  // 層は指定がなければ現状を引き継ぐ（構造を変えると resolveEdgeLevel が向きを合わせる）
  const curLevel = edge.lvl ?? resolveEdgeLevel(curGrade, null);
  const wantLevel = level != null ? level : (nextGrade === curGrade ? curLevel : null);
  const newEv = evaluateInfraEdge(edge.path, kind, tracks, maxSpeedKmh, nextGrade, wantLevel);

  const changed =
    kind !== edge.kind ||
    Number(tracks) !== Number(edge.tracks) ||
    Number(newEv.targetSpeedKmh) !== Number(curSpeed) ||
    nextGrade !== curGrade ||
    newEv.level !== curLevel;

  if (!changed) return { changed: false, cost: 0, newEv };

  const gradeChanged = nextGrade !== curGrade || newEv.level !== curLevel;
  const oldCost = edge.cost || 0;
  const upgradeCost = gradeChanged
    ? Math.max(Math.round(newEv.cost * 0.55), Math.round(newEv.cost - oldCost * 0.35))
    : Math.max(Math.round(newEv.cost * 0.2), Math.round(newEv.cost - oldCost * 0.72));

  return {
    changed: true,
    cost: Math.max(1e6, upgradeCost),
    newEv,
  };
}
