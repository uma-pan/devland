import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat } from '../js/geo.js';
import { resolveAdminAt, suggestFacilityName, aggregateAdminStats } from '../js/config/places.js';
import { MeshGrid, llToGrid } from '../js/model/grid.js';
import { InfraGraph } from '../js/model/graph.js';

setRefLat(43.2);

test('resolveAdminAt maps real Japanese prefectures, municipalities, and fine districts accurately', () => {
  const goryokaku = resolveAdminAt(140.753, 41.797);
  assert.equal(goryokaku.pref, '北海道');
  assert.equal(goryokaku.muni, '函館市');
  assert.equal(goryokaku.district, '五稜郭');
  assert.equal(goryokaku.majorCity, '函館');

  const odori = resolveAdminAt(141.354, 43.060);
  assert.equal(odori.pref, '北海道');
  assert.equal(odori.muni, '札幌市中央区');
  assert.equal(odori.district, '大通');
  assert.equal(odori.majorCity, '札幌');

  const aomori = resolveAdminAt(140.740, 40.824);
  assert.equal(aomori.pref, '青森県');
  assert.equal(aomori.muni, '青森市');
  assert.equal(aomori.majorCity, '青森');
});

test('suggestFacilityName names stations/ICs after fine local places and airports/ports after major cities', () => {
  // 駅は細かい地区名（五稜郭駅）
  assert.equal(suggestFacilityName({ ll: [140.753, 41.797], kind: 'station' }), '五稜郭駅');
  // 空港や港湾はデカい主要都市名（函館空港・旭川空港）
  assert.equal(suggestFacilityName({ ll: [140.819, 41.775], kind: 'airport' }), '函館空港');
  assert.equal(suggestFacilityName({ ll: [142.448, 43.694], kind: 'airport' }), '旭川空港');
  assert.equal(suggestFacilityName({ ll: [144.382, 42.985], kind: 'port' }), '釧路港');
  // 重複時は「新○○」や方角付きに展開
  assert.equal(
    suggestFacilityName({ ll: [140.819, 41.775], kind: 'airport', usedNames: new Set(['函館空港']) }),
    '新函館空港',
  );

  // ライブGSI注記タイル(Anno)の細かい町名があれば駅名へ優先採用されること
  const mockMap = {
    querySourceFeatures: () => [
      {
        geometry: { type: 'Point', coordinates: [140.755, 41.799] },
        properties: { vt_code: 210, vt_text: '本通二丁目' },
      },
      {
        geometry: { type: 'Point', coordinates: [140.754, 41.798] },
        properties: { vt_code: 631, vt_text: '函館小学校' }, // 学校は除外されるべき
      },
    ],
  };
  assert.equal(
    suggestFacilityName({ ll: [140.755, 41.799], kind: 'station', map: mockMap }),
    '本通駅',
  );
});

test('aggregateAdminStats groups 250m cells accurately by prefecture and municipality', () => {
  const mesh = new MeshGrid();
  const g = new InfraGraph();

  // 函館市・札幌市中央区・青森市にセルを配置
  const seedCell = (lon, lat, pop, jobsOffice, gdp) => {
    const [gx, gy] = llToGrid(lon, lat);
    mesh.cells.set(`${gx},${gy}`, {
      key: `${gx},${gy}`,
      gx,
      gy,
      ll: [lon, lat],
      zone: 'O_HIGH',
      dev: 0.8,
      pop,
      dayPop: pop + jobsOffice,
      jobs: { commercial: 0, office: jobsOffice, industry: 0, agriculture: 0 },
      gdp,
      landValue: 500000,
    });
  };

  seedCell(141.354, 43.060, 4000, 8000, 120e8);
  seedCell(140.753, 41.797, 2500, 2000, 45e8);
  seedCell(140.740, 40.824, 1500, 1000, 20e8);

  const stats = aggregateAdminStats(mesh, g);
  assert.equal(stats.prefectures.length, 2);
  assert.equal(stats.prefectures[0].name, '北海道');
  assert.equal(stats.prefectures[0].pop, 6500);
  assert.equal(stats.prefectures[1].name, '青森県');
  assert.equal(stats.prefectures[1].pop, 1500);

  assert.equal(stats.municipalities.length, 3);
  assert.equal(stats.municipalities[0].name, '札幌市中央区');
  assert.equal(stats.municipalities[1].name, '函館市');
  assert.equal(stats.municipalities[2].name, '青森市');
});
