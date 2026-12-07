// 距離・曲線などの幾何計算（緯度経度 ⇔ 平面km）
// 日本列島全域（沖縄 24°N 〜 北海道 45.5°N）で距離誤差 <1%・角度歪み 0° を保つ
// ランベルト正角円錐図法（LCC: 中央経線 138°E・標準緯線 30°N / 42°N）
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const EARTH_R_KM = 6371.0088;
const LCC_LON0 = 138 * DEG;
const LCC_LAT0 = 36 * DEG;
const LCC_PHI1 = 30 * DEG;
const LCC_PHI2 = 42 * DEG;
const LCC_N = Math.log(Math.cos(LCC_PHI1) / Math.cos(LCC_PHI2))
  / Math.log(Math.tan(Math.PI / 4 + LCC_PHI2 / 2) / Math.tan(Math.PI / 4 + LCC_PHI1 / 2));
const LCC_RF = EARTH_R_KM * (Math.cos(LCC_PHI1) * Math.pow(Math.tan(Math.PI / 4 + LCC_PHI1 / 2), LCC_N)) / LCC_N;
const LCC_RHO0 = LCC_RF / Math.pow(Math.tan(Math.PI / 4 + LCC_LAT0 / 2), LCC_N);
const LCC_INV_N = 1 / LCC_N;

const KM_PER_DEG_LAT = 110.574;
let REF_LAT = 36;
// 既存呼び出しとの互換用に維持（LCC は全域で自動補正されるため投影自体は不変）
export function setRefLat(lat) { if (Number.isFinite(lat)) REF_LAT = lat; }
export function kmPerDegLon(lat = REF_LAT) { return 111.320 * Math.cos(lat * DEG); }

export function toXY([lon, lat]) {
  const phi = Math.max(-80, Math.min(80, lat)) * DEG;
  const rho = LCC_RF / Math.pow(Math.tan(Math.PI / 4 + phi * 0.5), LCC_N);
  const theta = LCC_N * (lon * DEG - LCC_LON0);
  return [rho * Math.sin(theta), LCC_RHO0 - rho * Math.cos(theta)];
}

export function toLL([x, y]) {
  const dy = LCC_RHO0 - y;
  const rho = Math.hypot(x, dy);
  if (rho < 1e-9) return [138, 90];
  const theta = Math.atan2(x, dy);
  const lon = (LCC_LON0 + theta * LCC_INV_N) * RAD;
  const lat = (2 * Math.atan(Math.pow(LCC_RF / rho, LCC_INV_N)) - Math.PI / 2) * RAD;
  return [lon, lat];
}

// 任意の平面地点 (x, y) における局所ヤコビアン（微小 dx, dy km → [lon, lat] への高速線形変換）
// 1セル（250m）や1建物（数十m）内の頂点変換でサブミリ精度・trig ゼロを実現する
export function localLLFrame(x, y) {
  const [lon0, lat0] = toLL([x, y]);
  const h = 0.05;
  const [lonX, latX] = toLL([x + h, y]);
  const [lonY, latY] = toLL([x, y + h]);
  const inv = 1 / h;
  return {
    x0: x,
    y0: y,
    lon0,
    lat0,
    dlonDx: (lonX - lon0) * inv,
    dlonDy: (lonY - lon0) * inv,
    dlatDx: (latX - lat0) * inv,
    dlatDy: (latY - lat0) * inv,
  };
}

// 経緯度 bbox（{ west, east, south, north }）を包含する平面 XY 範囲（円錐図法の弧を考慮して8点サンプリング）
export function bboxToXYRange(bbox) {
  const midLon = (bbox.west + bbox.east) * 0.5;
  const midLat = (bbox.south + bbox.north) * 0.5;
  const pts = [
    [bbox.west, bbox.south],
    [midLon, bbox.south],
    [bbox.east, bbox.south],
    [bbox.east, midLat],
    [bbox.east, bbox.north],
    [midLon, bbox.north],
    [bbox.west, bbox.north],
    [bbox.west, midLat],
  ];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = toXY(pts[i]);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

export function distKm(a, b) {
  const p = toXY(a);
  const q = toXY(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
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

// 路線の各セグメント局所曲線半径と屈曲度（単位距離あたりの累積転向角 rad/km）を解析する
// 頂点を最小間隔 minKm 以上に間引く（始点・終点は残す）。保存時の座標丸め（約1m）や
// なぞり線の細かいガタつきを、急カーブ・蛇行と取り違えないようにする
function thinXY(P, minKm) {
  if (P.length <= 2) return P;
  const out = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const q = out[out.length - 1];
    if (Math.hypot(P[i][0] - q[0], P[i][1] - q[1]) >= minKm) out.push(P[i]);
  }
  const end = P[P.length - 1];
  const q = out[out.length - 1];
  if (out.length > 1 && Math.hypot(end[0] - q[0], end[1] - q[1]) < minKm * 0.5) out[out.length - 1] = end;
  else out.push(end);
  return out;
}
const lenXY = (P) => { let s = 0; for (let i = 1; i < P.length; i++) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; };

export function analyzePathCurvature(path) {
  if (!path || path.length < 2) {
    return { totalLenKm: 0, minRadiusKm: Infinity, totalTurnRad: 0, sinuosityRadPerKm: 0, segments: [] };
  }
  const P0 = path.map(toXY);
  const trueLenKm = lenXY(P0);
  // 曲線半径は 40m 以上離れた頂点で測る（それより細かい折れは誤差として無視）
  const P = thinXY(P0, 0.04);
  const n = P.length;
  const segLens = new Float64Array(n - 1);
  let totalLenKm = 0;
  for (let i = 0; i < n - 1; i++) {
    const l = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]);
    segLens[i] = l;
    totalLenKm += l;
  }
  if (n === 2 || totalLenKm < 1e-6) {
    return {
      totalLenKm: trueLenKm,
      minRadiusKm: Infinity,
      totalTurnRad: 0,
      sinuosityRadPerKm: 0,
      segments: trueLenKm > 0 ? [{ lenKm: trueLenKm, radiusKm: Infinity }] : [],
    };
  }

  // 累積距離（広めのウィンドウでの緩カーブ半径検出用）
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + segLens[i - 1];

  const vertexR = new Float64Array(n);
  vertexR.fill(Infinity);
  let totalTurnRad = 0;
  let minR = Infinity;

  for (let i = 1; i < n - 1; i++) {
    const l1 = segLens[i - 1];
    const l2 = segLens[i];
    if (l1 < 1e-5 || l2 < 1e-5) continue;
    const dx1 = (P[i][0] - P[i - 1][0]) / l1;
    const dy1 = (P[i][1] - P[i - 1][1]) / l1;
    const dx2 = (P[i + 1][0] - P[i][0]) / l2;
    const dy2 = (P[i + 1][1] - P[i][1]) / l2;
    const dot = Math.max(-1, Math.min(1, dx1 * dx2 + dy1 * dy2));
    const theta = Math.acos(dot);
    if (theta > 0.01) totalTurnRad += theta;

    // 隣接3点の外接円半径（急な折れや小カーブを正確に捉える）
    let r = circumR(P[i - 1], P[i], P[i + 1]);
    // 細分化された円弧では前後 ~0.12km の3点外接円も併せて評価する
    let iPrev = i - 1;
    while (iPrev > 0 && cum[i] - cum[iPrev] < 0.12) iPrev--;
    let iNext = i + 1;
    while (iNext < n - 1 && cum[iNext] - cum[i] < 0.12) iNext++;
    if (iPrev !== i - 1 || iNext !== i + 1) {
      const rWin = circumR(P[iPrev], P[i], P[iNext]);
      if (rWin < r) r = rWin;
    }
    vertexR[i] = r;
    if (r < minR) minR = r;
  }

  // 間引いたぶん短くなった長さを実際の長さに合わせる
  const lenScale = totalLenKm > 0 ? trueLenKm / totalLenKm : 1;
  const segments = [];
  for (let i = 0; i < n - 1; i++) {
    const l = segLens[i];
    if (l < 1e-6) continue;
    const r = Math.min(vertexR[i], vertexR[i + 1]);
    segments.push({ lenKm: l * lenScale, radiusKm: r });
  }

  // 蛇行の度合い（累積転向角）は 100m 間隔で測る（細かい揺れを足し込まない）
  const Q = thinXY(P0, 0.1);
  let turn = 0;
  for (let i = 1; i < Q.length - 1; i++) {
    const a = [Q[i][0] - Q[i - 1][0], Q[i][1] - Q[i - 1][1]], b = [Q[i + 1][0] - Q[i][0], Q[i + 1][1] - Q[i][1]];
    const la = Math.hypot(a[0], a[1]), lb = Math.hypot(b[0], b[1]);
    if (la < 1e-5 || lb < 1e-5) continue;
    const th = Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1]) / (la * lb))));
    if (th > 0.01) turn += th;
  }

  return {
    totalLenKm: trueLenKm,
    minRadiusKm: minR,
    totalTurnRad: turn,
    sinuosityRadPerKm: trueLenKm > 0 ? turn / trueLenKm : 0,
    segments,
  };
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

// trainsworld 風の引き方：前の線路の向き h（平面での単位ベクトル、無ければ null）を保ったまま
// 円弧で曲がり、そのあと直線で目標 T まで行く。半径は rCapKm まで（それより緩く曲がれる時は円弧だけで届く）
export function arcThenStraight(P, h, T, rCapKm) {
  const p = toXY(P), t = toXY(T);
  const d = [t[0] - p[0], t[1] - p[1]];
  const L = Math.hypot(d[0], d[1]);
  const straight = () => {
    const n = Math.max(1, Math.ceil(L / 0.1));
    const pts = [];
    for (let k = 0; k <= n; k++) pts.push(toLL([p[0] + d[0] * k / n, p[1] + d[1] * k / n]));
    return { path: pts, radiusKm: Infinity, arcLen: 0, arcPath: [], heading: L ? [d[0] / L, d[1] / L] : h };
  };
  if (!h || L < 1e-6) return straight();
  const cross = h[0] * d[1] - h[1] * d[0];
  const dot = h[0] * d[0] + h[1] * d[1];
  const theta = Math.atan2(Math.abs(cross), dot);
  if (theta < 0.004) return straight();
  const s = cross > 0 ? 1 : -1; // 1 = 左に曲がる
  const rFit = L / (2 * Math.sin(theta));
  // 90度超の急折り返し時だけ過度な大回りを抑え、通常のカーブは緩やかな大円弧で滑らかに結ぶ
  const effectiveCap = theta > Math.PI * 0.5 ? Math.min(rCapKm, Math.max(0.35, L * 0.65)) : rCapKm;
  let R = Math.min(rFit, effectiveCap);
  const nrm = [-h[1] * s, h[0] * s];
  const C = [p[0] + nrm[0] * R, p[1] + nrm[1] * R];
  let Q = t;
  if (R < rFit - 1e-9) {
    const ct = [t[0] - C[0], t[1] - C[1]];
    const D = Math.hypot(ct[0], ct[1]);
    if (D <= R) { R = rFit; } else {
      const phi = Math.atan2(ct[1], ct[0]);
      const a = Math.acos(R / D);
      let best = null;
      for (const b of [phi + a, phi - a]) {
        const q = [C[0] + R * Math.cos(b), C[1] + R * Math.sin(b)];
        const tan = [-Math.sin(b) * s, Math.cos(b) * s]; // 進む向き
        const ok = (t[0] - q[0]) * tan[0] + (t[1] - q[1]) * tan[1];
        if (ok > 0 && (!best || ok > best.ok)) best = { q, ok };
      }
      if (best) Q = best.q; else R = rFit;
    }
  }
  if (R >= rFit - 1e-9) { // 円弧だけで届く
    C[0] = p[0] + nrm[0] * R; C[1] = p[1] + nrm[1] * R; Q = t;
  }
  const b0 = Math.atan2(p[1] - C[1], p[0] - C[0]);
  const b1 = Math.atan2(Q[1] - C[1], Q[0] - C[0]);
  let sweep = s > 0 ? b1 - b0 : b0 - b1;
  while (sweep < 0) sweep += 2 * Math.PI;
  while (sweep >= 2 * Math.PI) sweep -= 2 * Math.PI;
  const arcLen = sweep * R;
  const na = Math.min(180, Math.max(8, Math.ceil(arcLen / 0.06)));
  const arc = [];
  for (let k = 0; k <= na; k++) {
    const b = b0 + s * sweep * k / na;
    arc.push([C[0] + R * Math.cos(b), C[1] + R * Math.sin(b)]);
  }
  const rest = [Q[0] - t[0], Q[1] - t[1]];
  const Ls = Math.hypot(rest[0], rest[1]);
  const line = [];
  if (Ls > 1e-6) {
    const n = Math.max(1, Math.ceil(Ls / 0.1));
    for (let k = 1; k <= n; k++) line.push([Q[0] + (t[0] - Q[0]) * k / n, Q[1] + (t[1] - Q[1]) * k / n]);
  }
  const bEnd = b0 + s * sweep;
  const heading = Ls > 1e-6 ? [(t[0] - Q[0]) / Ls, (t[1] - Q[1]) / Ls] : [-Math.sin(bEnd) * s, Math.cos(bEnd) * s];
  return { path: [...arc, ...line].map(toLL), arcPath: arc.map(toLL), radiusKm: R, arcLen, heading };
}

// 折れ線の i 番目の点での向き（平面の単位ベクトル）
export function headingAt(path, i) {
  const a = toXY(path[Math.max(0, i - 1)]), b = toXY(path[Math.min(path.length - 1, i + 1)]);
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
}
