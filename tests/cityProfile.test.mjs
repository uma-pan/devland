import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { aggregateAdminStats } from '../js/config/places.js';
import { buildCityProfile, cityTierForPop } from '../js/sim/cityProfile.js';
import { llToGrid, gridCenterLL } from '../js/model/grid.js';

test('custom city territory integrates with nationwide municipality rankings and builds detailed city profile', () => {
  const game = createGameState();
  const { mesh, graph, buildings, districts } = game.world;

  // 既存都市1：東京（大都市）
  const [tx, ty] = llToGrid(139.767, 35.681);
  const tokyo = mesh.getOrCreate(tx, ty, { sample: false });
  tokyo.zone = 'O_HIGH';
  tokyo.dev = 0.9;
  tokyo.pop = 300000;
  tokyo.dayPop = 600000;
  tokyo.jobs.office = 250000;
  tokyo.gdp = 2.0e12;
  tokyo.landValue = 2500000;
  tokyo.blv = 5;

  // 既存都市2：大阪（中規模）
  const [ox, oy] = llToGrid(135.502, 34.693);
  const osaka = mesh.getOrCreate(ox, oy, { sample: false });
  osaka.zone = 'C_HIGH';
  osaka.dev = 0.7;
  osaka.pop = 40000;
  osaka.dayPop = 55000;
  osaka.jobs.commercial = 22000;
  osaka.gdp = 2.2e11;
  osaka.landValue = 800000;
  osaka.blv = 4;

  // プレイヤーが北海道に新しい市「新函館市」の市域（3セル：うち2セル市街化＋1セル更地）を作成
  game.monthIndex = 14;
  const city = districts.add({ name: '新函館市', color: '#0ea5e9', foundedMonth: game.monthIndex });
  const [hx, hy] = llToGrid(140.73, 41.77);
  for (let dx = 0; dx < 3; dx++) districts.setCell(hx + dx, hy, city.id);

  // 2セルを用途指定して成長させる（合計人口 120,000 → 全国2位、特例市級！）
  const c0 = mesh.getOrCreate(hx, hy, { sample: false });
  c0.zone = 'R_HIGH';
  c0.dev = 0.8;
  c0.pop = 90000;
  c0.dayPop = 70000;
  c0.jobs.commercial = 15000;
  c0.gdp = 5.0e11;
  c0.landValue = 420000;
  c0.blv = 4;
  c0.happy = 0.78;
  c0.happyParts = { commute: 0.8, traffic: 0.75, environment: 0.82 };
  c0.svcCov = 0.85;
  c0.svc = { medical: 0.9, education: 0.8, safety: 0.85, park: 0.85 };
  c0.ageMix = { child: 0.16, working: 0.64, elderly: 0.20 };
  c0.college = 0.42;

  const c1 = mesh.getOrCreate(hx + 1, hy, { sample: false });
  c1.zone = 'O_HIGH';
  c1.dev = 0.6;
  c1.pop = 30000;
  c1.dayPop = 80000;
  c1.jobs.office = 45000;
  c1.gdp = 4.0e11;
  c1.landValue = 680000;
  c1.blv = 5;

  // 市域内に駅・路線・特別建物を配置
  const ll0 = gridCenterLL(hx, hy);
  const ll1 = gridCenterLL(hx + 1, hy);
  const st = graph.addNode({ kind: 'station', ll: ll0, name: '新函館中央駅' });
  st.ridership = 35000;
  graph.addEdgePath([ll0, ll1], 'rail');
  buildings.add({ kind: 'university', ll: ll1, name: '新函館大学' });

  // aggregateAdminStats に自作市が全国同列に入り、既存市区町村と重複しないこと
  const agg = aggregateAdminStats(mesh, graph, null, districts);
  const customRow = agg.municipalities.find((m) => m.key === `D:${city.id}`);
  assert.ok(customRow, 'custom city appears in nationwide municipalities');
  assert.equal(customRow.isCustom, true);
  assert.equal(customRow.pop, 120000);
  assert.equal(customRow.territoryCells, 3);
  assert.equal(customRow.cells, 2);
  assert.equal(customRow.facilities, 1);

  // buildCityProfile で全国順位・ライバル・市格・土地利用・施設が詳細に算出されること
  const prof = buildCityProfile(game, `D:${city.id}`);
  assert.ok(prof);
  assert.equal(prof.name, '新函館市');
  assert.equal(prof.foundedLabel, '2027年3月');
  assert.equal(prof.tier.label, '特例市級');
  assert.equal(prof.ranks.pop.rank, 2);
  assert.equal(prof.ranks.pop.total, 3);
  assert.equal(prof.ranks.pop.above.rank, 1);
  assert.equal(prof.ranks.pop.below.rank, 3);
  assert.equal(prof.ranks.gdp.rank, 2);
  assert.equal(prof.ranks.landValue.rank, 3);
  assert.equal(prof.maxLandValue, 680000);
  assert.equal(prof.territoryCells, 3);
  assert.equal(prof.zonedCells, 2);
  assert.equal(prof.unzonedCells, 1);
  assert.equal(prof.landMix.R, 1);
  assert.equal(prof.landMix.O, 1);
  assert.equal(prof.landMix.U, 1);
  assert.equal(prof.jobsBySector.office, 45000);
  assert.equal(prof.jobsBySector.commercial, 15000);
  assert.equal(prof.stations.length, 1);
  assert.equal(prof.stations[0].name, '新函館中央駅');
  assert.equal(prof.specialBuildings.length, 1);
  assert.equal(prof.specialBuildings[0].name, '新函館大学');
  assert.ok(prof.infra.railKm > 0.1);
  assert.ok(prof.happy > 0.7);
  assert.ok(prof.ageMix.working > 0.6);

  // 既存の市区町村でも同じ市勢要覧プロファイルが引けること
  const tokyoKey = agg.municipalities[0].key;
  const tokyoProf = buildCityProfile(game, tokyoKey);
  assert.equal(tokyoProf.isCustom, false);
  assert.equal(tokyoProf.ranks.pop.rank, 1);
  assert.equal(cityTierForPop(600000).label, '政令指定都市級');

  // 更地だけ（用途地域0セル）の新しい市でもエラーなく市勢要覧が返ること
  const emptyCity = districts.add({ name: '更地新市', foundedMonth: 20 });
  const [ex, ey] = llToGrid(141.5, 43.2);
  districts.setCell(ex, ey, emptyCity.id);
  const emptyProf = buildCityProfile(game, `D:${emptyCity.id}`);
  assert.ok(emptyProf);
  assert.equal(emptyProf.pop, 0);
  assert.equal(emptyProf.territoryCells, 1);
  assert.equal(emptyProf.unzonedCells, 1);
  assert.ok(Array.isArray(emptyProf.centerLL));

  // セーブ/ロードで foundedMonth と市域が完全復元されること
  const restored = deserializeGame(JSON.parse(JSON.stringify(serializeGame(game))), { sampleTerrain: false });
  assert.equal(restored.world.districts.get(city.id).foundedMonth, 14);
  assert.equal(restored.world.districts.cellCount(city.id), 3);
});
