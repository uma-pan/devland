// 現代広域インフラ（幹線・高速・鉄道・新幹線）の設計最高速度・建設費・維持費・輸送容量の評価
import { pathLengthKm, minRadiusKm } from '../geo.js';
import { elevation, slope } from '../terrain.js';
import { INFRA_EDGES } from '../config/constants.js';

export function evaluateInfraEdge(path, kind, tracks = null) {
  const def = INFRA_EDGES[kind];
  if (!def) throw new Error(`Unknown infra edge kind: ${kind}`);
  const tCount = Math.max(1, Number(tracks) || def.defaultTracks);
  const lengthKm = pathLengthKm(path);
  const radiusKm = minRadiusKm(path, 0.15);

  // 最小曲線半径による速度制限（鉄道 a=1.0、道路 a=1.5）
  const lateralA = def.mode === 'rail' ? 1.0 : 1.5;
  const curveSpeed = Number.isFinite(radiusKm) ? 3.6 * Math.sqrt(radiusKm * 1000 * lateralA) : def.maxSpeedKmh;
  const designSpeedKmh = Math.max(20, Math.min(def.maxSpeedKmh, curveSpeed));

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
  const n = Math.max(1, known);
  const adds = {
    hill: Math.min(3.5, dev / 18 + avgSlope * 6),
    water: (water / n) * 4.5,
  };
  const mult = 1 + adds.hill + adds.water;

  // 車線数・複線数による単価スケーリング（基準比 0.4 + 0.6 * ratio）
  const trackRatio = tCount / def.defaultTracks;
  const trackScale = 0.4 + 0.6 * trackRatio;

  const cost = Math.round(def.perKm * lengthKm * mult * trackScale);
  const upkeep = Math.round(cost * def.upkeepRate);
  const capacity = Math.round(def.capacityPerTrack * tCount);
  const freeFlowTimeMin = lengthKm > 0 ? (lengthKm / designSpeedKmh) * 60 : 0;

  return {
    kind,
    mode: def.mode,
    tracks: tCount,
    lengthKm,
    radiusKm,
    designSpeedKmh,
    freeFlowTimeMin,
    capacity,
    adds,
    mult,
    cost,
    upkeep,
    terrainKnown: known > 0,
  };
}
