// 現代広域インフラ（道路・鉄道）の設計速度・カーブ減速・建設費・維持費・輸送容量の評価
import { pathLengthKm, analyzePathCurvature } from '../geo.js';
import { elevation, slope } from '../terrain.js';
import { INFRA_EDGES } from '../config/constants.js';

export function evaluateInfraEdge(path, kind, tracks = null, maxSpeedKmh = null) {
  const def = INFRA_EDGES[kind];
  if (!def) throw new Error(`Unknown infra edge kind: ${kind}`);
  const tCount = Math.max(1, Number(tracks) || def.defaultTracks);
  const targetSpeedKmh = Math.max(20, Number(maxSpeedKmh) || def.maxSpeedKmh);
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
  const lateralA = (def.mode === 'rail' ? 0.72 : 0.95) * curveFactor;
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
  const sinuosityCoeff = (def.mode === 'rail' ? 0.22 : 0.28) / curveFactor;
  const sinuosityScale = 1 / (1 + curv.sinuosityRadPerKm * sinuosityCoeff);
  const gradeScale = 1 / (1 + Math.max(0, avgSlope - 0.02) * (def.mode === 'rail' ? 6.0 : 3.5));
  const rawSpeed = Math.max(18, Math.min(targetSpeedKmh, integratedSpeed * sinuosityScale * gradeScale));
  const designSpeedKmh = Math.abs(targetSpeedKmh - rawSpeed) < 1e-6 ? targetSpeedKmh : rawSpeed;
  const curvePenaltyKmh = Math.max(0, targetSpeedKmh - designSpeedKmh);
  const sinuosityDegPerKm = curv.sinuosityRadPerKm * (180 / Math.PI);

  const n = Math.max(1, known);
  const hillScale = def.hillScale ?? 1.0;
  const adds = {
    hill: Math.min(3.5, (dev / 18 + avgSlope * 6) * hillScale),
    water: (water / n) * 4.5,
  };
  const mult = 1 + adds.hill + adds.water;

  // 車線数・線数と設計最高速度による単価スケーリング
  const trackRatio = tCount / def.defaultTracks;
  const trackScale = 0.4 + 0.6 * trackRatio;
  const speedRatio = targetSpeedKmh / def.maxSpeedKmh;
  const speedScale = 0.72 + 0.28 * Math.pow(Math.max(0.5, speedRatio), 1.4);

  const cost = Math.round(def.perKm * lengthKm * mult * trackScale * speedScale);
  const upkeep = Math.round(cost * def.upkeepRate);
  const capacity = Math.round(def.capacityPerTrack * tCount);
  const freeFlowTimeMin = lengthKm > 0 ? (lengthKm / designSpeedKmh) * 60 : 0;

  return {
    kind,
    mode: def.mode,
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
