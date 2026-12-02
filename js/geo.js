// 距離・曲線などの幾何計算（緯度経度 ⇔ 平面km）
const KM_PER_DEG_LAT = 110.574;
const REF_LAT = 36;
const KM_PER_DEG_LON = 111.320 * Math.cos(REF_LAT * Math.PI / 180);

export function toXY([lon, lat]) {
  return [lon * KM_PER_DEG_LON, lat * KM_PER_DEG_LAT];
}
export function toLL([x, y]) {
  return [x / KM_PER_DEG_LON, y / KM_PER_DEG_LAT];
}
export function distKm(a, b) {
  const dx = (a[0] - b[0]) * KM_PER_DEG_LON;
  const dy = (a[1] - b[1]) * KM_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

// クリック点を通る滑らかな曲線（centripetal Catmull-Rom）を作り、約 stepKm ごとの点列で返す
export function smoothPath(points, stepKm = 0.1) {
  if (points.length < 2) return points.slice();
  const P = points.map(toXY);
  const ext = [
    [2 * P[0][0] - P[1][0], 2 * P[0][1] - P[1][1]],
    ...P,
    [2 * P[P.length - 1][0] - P[P.length - 2][0], 2 * P[P.length - 1][1] - P[P.length - 2][1]],
  ];
  const out = [P[0]];
  for (let i = 1; i < ext.length - 2; i++) {
    const p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
    const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const n = Math.max(2, Math.ceil(segLen / stepKm));
    const t01 = Math.sqrt(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])) || 1e-4;
    const t12 = Math.sqrt(segLen) || 1e-4;
    const t23 = Math.sqrt(Math.hypot(p3[0] - p2[0], p3[1] - p2[1])) || 1e-4;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push(cr(p0, p1, p2, p3, t01, t12, t23, t));
    }
  }
  return out.map(toLL);
}

function cr(p0, p1, p2, p3, t01, t12, t23, u) {
  // Barry-Goldman 形式
  const t0 = 0, t1 = t01, t2 = t1 + t12, t3 = t2 + t23;
  const t = t1 + (t2 - t1) * u;
  const lerp = (a, b, ta, tb) => {
    const w = (tb - ta) === 0 ? 0 : (t - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
  return lerp(B1, B2, t1, t2);
}

export function pathLengthKm(path) {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += distKm(path[i - 1], path[i]);
  return s;
}

// 点列の最小曲線半径（km）。約 windowKm 離れた3点から外接円半径を求める
export function minRadiusKm(path, windowKm = 0.3) {
  if (path.length < 3) return Infinity;
  const P = path.map(toXY);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  let minR = Infinity;
  let j = 0, k = 0;
  for (let i = 0; i < P.length; i++) {
    while (j < P.length && cum[j] - cum[i] < windowKm) j++;
    while (k < P.length && cum[k] - cum[i] < 2 * windowKm) k++;
    if (k >= P.length) break;
    const r = circumR(P[i], P[j], P[k]);
    if (r < minR) minR = r;
  }
  return minR;
}

function circumR(a, b, c) {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  if (area2 < 1e-12) return Infinity;
  return (ab * bc * ca) / (2 * area2);
}

// 点から折れ線への最近点
export function nearestOnPath(pt, path) {
  let best = { d: Infinity, idx: -1 };
  for (let i = 0; i < path.length; i++) {
    const d = distKm(pt, path[i]);
    if (d < best.d) best = { d, idx: i };
  }
  return best;
}

// 決まった種から同じ乱数列を出す
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
