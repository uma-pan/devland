import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL, pathLengthKm } from '../js/geo.js';
import { buildRefGraph, snapToRefGraph, traceRefPath, simplifyXY } from '../js/model/refTrace.js';
import { InfraGraph } from '../js/model/graph.js';
import { evaluateInfraEdge } from '../js/model/cost.js';
import { _setTileForTest, _clearTilesForTest, _tileCoordsForTest } from '../js/terrain.js';

setRefLat(43.2);
const ORIGIN = [141.35, 43.06];

function pt(dxKm, dyKm) {
  const [x, y] = toXY(ORIGIN);
  return toLL([x + dxKm, y + dyKm]);
}

function seedFlat(lon, lat, elev = 20) {
  _clearTilesForTest();
  const { tx, ty } = _tileCoordsForTest(lon, lat);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      _setTileForTest(tx + dx, ty + dy, new Float32Array(256 * 256).fill(elev));
    }
  }
}

test('buildRefGraph stitches tile-split curved national highway and traceRefPath follows the curve accurately', () => {
  // タイル境界（x=2.0km）でわずかに20mズレて2分割された大きなカーブを描く国道36号風ライン
  const tileA = [];
  const tileB = [];
  for (let i = 0; i <= 10; i++) {
    const x = (i / 10) * 2.0;
    const y = Math.sin((x / 4.0) * Math.PI) * 0.9;
    tileA.push(pt(x, y));
  }
  for (let i = 0; i <= 10; i++) {
    const x = 2.018 + (i / 10) * 2.0; // 18m のタイル境界ギャップを模擬
    const y = Math.sin((x / 4.0) * Math.PI) * 0.9;
    tileB.push(pt(x, y));
  }

  const features = [
    { type: 'Feature', properties: { vt_rdctg: '国道' }, geometry: { type: 'LineString', coordinates: tileA } },
    { type: 'Feature', properties: { vt_rdctg: '国道' }, geometry: { type: 'LineString', coordinates: tileB } },
  ];

  const rg = buildRefGraph(features, { mergeKm: 0.04 });
  assert.ok(rg.size >= 18);

  // カーソルが線から少しズレた位置でもスナップ＆トレースできること
  const start = pt(0.2, 0.16);
  const end = pt(3.8, 0.18);
  const snap = snapToRefGraph(rg, end, 0.3);
  assert.ok(snap, 'should snap near national highway');
  assert.equal(snap.label, '国道');

  const traced = traceRefPath(rg, start, end, { maxSnapKm: 0.3, simplifyKm: 0.015 });
  assert.ok(traced, 'should trace across tile boundary gap');
  assert.equal(traced.traced, true);
  assert.equal(traced.refLabel, '国道');
  assert.ok(traced.path.length >= 6, `expected curved polyline vertices, got ${traced.path.length}`);

  // 実際の弧長は直線距離（約3.6km）より長く、カーブ頂点（y ≈ 0.9km）を通過していること
  const len = pathLengthKm(traced.path);
  assert.ok(len > 3.9 && len < 4.6, `expected curved road length ~4.1km, got ${len}`);
  const maxY = Math.max(...traced.path.map((p) => toXY(p)[1] - toXY(ORIGIN)[1]));
  assert.ok(maxY > 0.82, `traced path should follow curve apex (maxY=${maxY})`);

  // InfraGraph と evaluateInfraEdge へそのまま敷設可能であること
  seedFlat(...ORIGIN);
  const ev = evaluateInfraEdge(traced.path, 'arterial');
  assert.ok(ev.cost > 0 && ev.designSpeedKmh >= 40);
  const g = new InfraGraph();
  const res = g.addEdgePath(traced.path, 'arterial');
  assert.ok(res && res.edge.lengthKm > 3.9);
});

test('buildRefGraph stitches T-junction branches between real rail lines and traces across junctions', () => {
  // 東西の本線（JR線）と、途中 x=2.0km から北へ分岐する支線（わずかに25m隙間あり）
  const mainLine = [pt(0, 0), pt(1, 0), pt(2, 0), pt(3, 0), pt(4, 0)];
  const branchLine = [pt(2.0, 0.025), pt(2.0, 1.0), pt(2.6, 2.0)];

  const rg = buildRefGraph([
    { type: 'Feature', properties: { vt_rtcode: 'JR' }, geometry: { type: 'LineString', coordinates: mainLine } },
    { type: 'Feature', properties: { vt_rtcode: 'JR' }, geometry: { type: 'LineString', coordinates: branchLine } },
  ], { mergeKm: 0.04 });

  const traced = traceRefPath(rg, pt(0.5, 0), pt(2.6, 2.0), { maxSnapKm: 0.25 });
  assert.ok(traced, 'should trace from main rail line onto T-junction branch');
  assert.equal(traced.refLabel, 'JR線');
  const len = pathLengthKm(traced.path);
  // 経路距離は 1.5km（東）+ 1.0km（北）+ 1.166km（北東）≈ 3.67km
  assert.ok(len > 3.4 && len < 3.95, `unexpected branch trace length ${len}`);
});

test('traceRefPath safely returns null for far clicks or disconnected routes and simplifyXY preserves corners', () => {
  const lineA = [pt(0, 0), pt(2, 0)];
  const lineB = [pt(0, 3), pt(2, 3)]; // 非連結の別路線
  const rg = buildRefGraph([
    { type: 'Feature', properties: { vt_rdctg: '高速自動車国道等' }, geometry: { type: 'LineString', coordinates: lineA } },
    { type: 'Feature', properties: { vt_rdctg: '高速自動車国道等' }, geometry: { type: 'LineString', coordinates: lineB } },
  ], { mergeKm: 0.04 });

  assert.equal(traceRefPath(rg, pt(0.5, 0), pt(1.5, 3), { maxSnapKm: 0.25 }), null);
  assert.equal(traceRefPath(rg, pt(0.5, 0), pt(0.5, 1.5), { maxSnapKm: 0.25 }), null);

  // Douglas-Peucker は直線上の冗長頂点を間引き、直角コーナーは保持する
  const simp = simplifyXY([[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1]], 0.01);
  assert.equal(simp.length, 3);
  assert.deepEqual(simp[1], [1, 0]);
});

test('buildRefGraph splits X-intersections without shared vertices and traces across junctions despite nearby stubs', () => {
  // 東西国道と南北国道が中央 (2, 0) で頂点を共有せず X 字交差 + 交差点至近に非連結の短い側道断片あり
  const ewRoad = [pt(0, 0), pt(4, 0)];
  const nsRoad = [pt(2, -2), pt(2, 2)];
  const stub = [pt(0.05, 0.01), pt(0.18, 0.01)]; // 始点すぐ近くにある独立断片

  const rg = buildRefGraph([
    { type: 'Feature', properties: { vt_rdctg: '国道' }, geometry: { type: 'LineString', coordinates: ewRoad } },
    { type: 'Feature', properties: { vt_rdctg: '国道' }, geometry: { type: 'LineString', coordinates: nsRoad } },
    { type: 'Feature', properties: { vt_rdctg: '都道府県道' }, geometry: { type: 'LineString', coordinates: stub } },
  ], { mergeKm: 0.01 });

  // 始点が側道断片に近くても、複数候補A*により交差点で右折して南北国道まで途切れずトレースできること
  const traced = traceRefPath(rg, pt(0.1, 0.012), pt(2.0, 1.5), { maxSnapKm: 0.2 });
  assert.ok(traced, 'should turn across X-intersection without breaking');
  const len = pathLengthKm(traced.path);
  // 距離は 約1.9km（東）+ 1.5km（北）≈ 3.4km
  assert.ok(len > 3.1 && len < 3.7, `unexpected X-intersection trace length: ${len}`);
});

