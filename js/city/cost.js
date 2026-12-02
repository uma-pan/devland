// 道・線路の費用と最高速度
import { pathLengthKm, minRadiusKm } from '../geo.js';
import { elevation } from '../terrain.js';
import { WAYS } from './data.js';

export function evaluateWay(path, way) {
  const def = WAYS[way];
  const lengthKm = pathLengthKm(path);
  const radiusKm = minRadiusKm(path, 0.15);
  const curve = 3.6 * Math.sqrt(radiusKm * 1000 * (def.kind === 'rail' ? 1.0 : 1.5));
  const speed = Math.max(10, Math.min(def.speed, curve));
  let water = 0, known = 0, dev = 0;
  const step = Math.max(1, Math.round(path.length / 300));
  const hs = [];
  for (let i = 0; i < path.length; i += step) {
    const h = elevation(path[i][0], path[i][1]);
    if (h === undefined) continue;
    known++;
    if (Number.isNaN(h)) { water++; hs.push(0); } else hs.push(h);
  }
  for (let i = 0; i < hs.length; i++) {
    let s = 0, n = 0;
    for (let k = Math.max(0, i - 5); k <= Math.min(hs.length - 1, i + 5); k++) { s += hs[k]; n++; }
    dev += Math.abs(hs[i] - s / n);
  }
  dev = hs.length ? dev / hs.length : 0;
  const n = Math.max(1, known);
  const adds = { hill: Math.min(4, dev / 15), water: (water / n) * 4 };
  const mult = 1 + adds.hill + adds.water;
  const cost = Math.round(def.perKm * lengthKm * mult);
  return { lengthKm, radiusKm, speed, adds, mult, cost, terrainKnown: known > 0 };
}
