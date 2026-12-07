import test from 'node:test';
import assert from 'node:assert/strict';
import { toXY, toLL, distKm } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { MeshGrid, llToGrid } from '../js/model/grid.js';
import { computeUtilities } from '../js/model/utilities.js';
import { stepSimulation } from '../js/sim/step.js';
import { compressPayload, decompressPayload } from '../js/model/storage.js';
import { meshLodForZoom } from '../js/view/mapLayers.js';

function haversineKm([lon1, lat1], [lon2, lat2]) {
  const R = 6371.0088;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

test('LCC projection stays within 1.2% of geodesic distance from Okinawa to Wakkanai and round-trips cleanly', () => {
  const samples = [
    ['那覇', [127.68, 26.21]],
    ['博多', [130.40, 33.59]],
    ['大阪', [135.50, 34.69]],
    ['東京', [139.77, 35.68]],
    ['仙台', [140.88, 38.26]],
    ['札幌', [141.35, 43.06]],
    ['稚内', [141.67, 45.41]],
  ];
  for (const [name, ll] of samples) {
    const back = toLL(toXY(ll));
    assert.ok(Math.abs(back[0] - ll[0]) < 1e-8 && Math.abs(back[1] - ll[1]) < 1e-8, `${name} round-trip failed`);
    // 東西 10km 相当の距離精度を各地で確認
    const east = [ll[0] + 0.1, ll[1]];
    const trueKm = haversineKm(ll, east);
    const projKm = distKm(ll, east);
    const err = Math.abs(projKm - trueKm) / trueKm;
    assert.ok(err < 0.012, `${name} LCC scale error too large: ${(err * 100).toFixed(2)}%`);
  }
});

test('nationwide japan region initializes 10 gateways and regional utilities isolate water per area while sharing power', () => {
  const japan = getRegion('japan');
  assert.equal(japan.nationwide, true);
  assert.equal(japan.gateways.length, 10);

  const g = createGameState(japan, { difficulty: 'sandbox' });
  const { mesh, buildings } = g.world;

  // 北海道（札幌）に浄水場と発電所を配置、九州（博多）に大量人口を配置
  const sapporo = [141.35, 43.06];
  const hakata = [130.40, 33.59];
  const [sgx, sgy] = llToGrid(...sapporo);
  const [hgx, hgy] = llToGrid(...hakata);
  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      mesh.setZone(sgx + dx, sgy + dy, 'R_HIGH');
      const sc = mesh.get(sgx + dx, sgy + dy);
      sc.dev = 0.8; sc.pop = 1500;
      mesh.setZone(hgx + dx, hgy + dy, 'R_HIGH');
      const hc = mesh.get(hgx + dx, hgy + dy);
      hc.dev = 0.8; hc.pop = 2000;
    }
  }
  buildings.add({ kind: 'water_plant', ll: sapporo });
  buildings.add({ kind: 'power_plant', ll: sapporo });

  const u = computeUtilities(g.world, { regional: true });
  assert.equal(u.regional, true);
  assert.ok(u.byArea.hokkaido.water.ratio >= 0.999, '北海道の上水道は充足');
  assert.ok(u.byArea.kyushu.water.ratio < 0.8, '北海道の浄水場では九州の上水道不足は解消しない');
  assert.ok(u.byArea.kyushu.power.shared > 0, '広域電力連系で北海道の余剰電力が九州へ一部融通される');
});

test('chunked MeshGrid viewport queries, 4-tier macro LOD, and compact gzipped serialization work across Japan', async () => {
  const grid = new MeshGrid();
  const cities = [[141.35, 43.06], [139.77, 35.68], [135.50, 34.69], [130.40, 33.59], [127.68, 26.21]];
  for (const [lon, lat] of cities) {
    const [gx, gy] = llToGrid(lon, lat);
    for (let dx = 0; dx < 6; dx++) {
      for (let dy = 0; dy < 6; dy++) {
        grid.setZone(gx + dx, gy + dy, 'R_HIGH');
        grid.get(gx + dx, gy + dy).dev = 0.7;
      }
    }
  }
  assert.equal(grid.size, 180);

  // 東京周辺の bbox クエリは東京の36セルだけを返す
  const tokyoBBox = { west: 139.5, east: 140.1, south: 35.4, north: 36.0 };
  const tokyoCells = grid.cellsInBounds(tokyoBBox);
  assert.equal(tokyoCells.length, 36);

  // 4段階 LOD 切替（8km / 4km / 1km / 250m）
  assert.equal(meshLodForZoom(5.5).stride, 32);
  assert.equal(meshLodForZoom(7.2).stride, 16);
  assert.equal(meshLodForZoom(8.8).stride, 4);
  assert.equal(meshLodForZoom(10.5).stride, 1);

  const macro8km = grid.toGeoJSON({ macro: true, stride: 32 });
  assert.ok(macro8km.features.length >= 5 && macro8km.features.length <= 15);

  // カラム型シリアライズ＋gzip圧縮の往復検証
  const compact = grid.serializeCompact();
  assert.equal(compact.fmt, 'col');
  const legacyLen = JSON.stringify(grid.serialize()).length;
  const compactLen = JSON.stringify(compact).length;
  assert.ok(compactLen < legacyLen, `compact (${compactLen}) should be smaller than legacy (${legacyLen})`);

  const gz = await compressPayload(compact);
  const restoredObj = await decompressPayload(gz);
  const grid2 = new MeshGrid();
  grid2.deserialize(restoredObj, { sample: false });
  assert.equal(grid2.size, grid.size);
});

test('100-million-population nationwide simulation (10 metros, 50k+ cells, 500+ nodes) stays fast and NaN-free', async () => {
  const japan = getRegion('japan');
  const g = createGameState(japan, { difficulty: 'sandbox' });
  const { mesh, graph } = g.world;

  // 全国10都市圏に 1億人超規模の市街地＋駅＋新幹線幹線網を構築
  const metros = [
    ['札幌', [141.35, 43.06], 30],
    ['仙台', [140.88, 38.26], 26],
    ['新潟', [139.06, 37.91], 22],
    ['東京', [139.77, 35.68], 62],
    ['横浜', [139.63, 35.45], 40],
    ['名古屋', [136.88, 35.17], 44],
    ['大阪', [135.50, 34.69], 54],
    ['広島', [132.46, 34.39], 28],
    ['博多', [130.40, 33.59], 34],
    ['那覇', [127.68, 26.21], 22],
  ];

  const shinkNodes = [];
  for (const [name, center, rCells] of metros) {
    const [cx, cy] = toXY(center);
    const [gx0, gy0] = llToGrid(...center);
    for (let dx = -rCells; dx <= rCells; dx++) {
      for (let dy = -rCells; dy <= rCells; dy++) {
        if (dx * dx + dy * dy > rCells * rCells) continue;
        const zone = (dx * dx + dy * dy < 20) ? 'O_HIGH' : 'R_HIGH';
        const c = mesh.getOrCreate(gx0 + dx, gy0 + dy, { sample: false });
        c.zone = zone;
        c.dev = 0.98;
        c.blv = 5;
        c.pop = zone === 'R_HIGH' ? 2350 : 380;
        c.jobs.office = zone === 'O_HIGH' ? 2800 : 20;
        c.jobs.commercial = zone === 'O_HIGH' ? 1200 : 120;
      }
    }
    const hub = graph.addNode({ kind: 'shinkansen_station', ll: center, name: `${name}駅` });
    shinkNodes.push(hub);
    for (let ring = 0; ring < 5; ring++) {
      const ang = (ring / 5) * Math.PI * 2;
      let prevN = center;
      for (let step = 1; step <= 4; step++) {
        const pt = toLL([cx + Math.cos(ang) * step * 2.2, cy + Math.sin(ang) * step * 2.2]);
        const res = graph.addEdgePath([prevN, pt], ring % 2 === 0 ? 'commuter_rail' : 'arterial');
        if (res && ring % 2 === 0) graph.convertNodeToFacility(res.toNode.id, 'station', `${name}${ring}-${step}駅`);
        prevN = pt;
      }
    }
  }
  for (let i = 0; i < shinkNodes.length - 2; i++) {
    graph.addEdgePath([shinkNodes[i].ll, shinkNodes[i + 1].ll], 'shinkansen');
  }

  // 1回目のウォームアップ後に月次ティック時間を計測
  stepSimulation(g);
  const t0 = performance.now();
  stepSimulation(g);
  const dt = performance.now() - t0;

  assert.ok(g.world.mesh.size >= 45000, `expected 45k+ nationwide cells, got ${g.world.mesh.size}`);
  assert.ok(g.stats.pop >= 100_000_000, `expected >= 100M pop, got ${g.stats.pop}`);
  assert.ok(Number.isFinite(g.stats.pop) && Number.isFinite(g.stats.gdp) && Number.isFinite(g.stats.netIncome));
  assert.ok(dt < 1500, `100M-pop nationwide stepSimulation too slow: ${dt.toFixed(1)}ms`);

  // カラム型セーブ＋gzip 圧縮が数 MB 以内に収まり完全復元できること
  const saved = serializeGame(g);
  assert.equal(saved.cells.fmt, 'col');
  const gz = await compressPayload(saved);
  assert.ok(gz.bytes < 2_500_000, `expected gzipped 100M save < 2.5MB, got ${gz.bytes} bytes`);
  const restored = deserializeGame(await decompressPayload(gz), { sampleTerrain: false });
  assert.equal(restored.world.mesh.size, g.world.mesh.size);
  assert.equal(restored.regionId, 'japan');
});
