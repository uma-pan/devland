import test from 'node:test';
import assert from 'node:assert/strict';
import { getRegion } from '../js/config/regions.js';
import { setRefLat } from '../js/geo.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { populateModernJapan } from '../js/model/modernPreset.js';
import { recomputeDerivedState, stepSimulation } from '../js/sim/step.js';
import { compressPayload, decompressPayload } from '../js/model/storage.js';

test('Modern Japan 2026 preset builds realistic nationwide (~100M) world with 100% regional utilities and stable/growing population', async () => {
  const reg = getRegion('japan');
  setRefLat(reg.refLat);
  const g = createGameState(reg, { difficulty: 'normal' });
  populateModernJapan(g, reg);
  recomputeDerivedState(g, { calibrateEquilibrium: true });

  const initialPop = g.stats.pop;
  assert.ok(initialPop >= 95_000_000 && initialPop <= 130_000_000, `expected ~100M nationwide pop, got ${initialPop}`);
  assert.ok(g.world.transit.size >= 25, `expected 25+ transit lines, got ${g.world.transit.size}`);
  assert.ok(g.world.utilities.ratio >= 0.999, `expected 100% utility ratio across all 10 areas, got ${g.world.utilities.ratio}`);
  assert.ok(g.stats.netIncome > 0, `expected positive initial netIncome, got ${g.stats.netIncome}`);
  assert.ok(g.stats.modeShare.rail + g.stats.modeShare.shinkansen >= 0.2, 'expected meaningful rail+shinkansen share');
  assert.ok(g.milestoneIdx >= 9, `expected top-tier milestone for ~100M nation, got ${g.milestoneIdx}`);

  // ロード直後から6ヶ月進行しても人口が急減せず安定・微増し、NaN なし・黒字・ユーティリティ維持
  for (let m = 1; m <= 6; m++) {
    stepSimulation(g);
    assert.ok(g.stats.pop >= initialPop * 0.995, `month ${m} pop ${g.stats.pop} dropped below initial ${initialPop}`);
  }
  assert.ok(Number.isFinite(g.stats.pop) && Number.isFinite(g.stats.gdp) && Number.isFinite(g.stats.netIncome));
  assert.ok(g.world.utilities.ratio >= 0.999, `expected 100% utilities after 6 months, got ${g.world.utilities.ratio}`);
  assert.ok(g.stats.netIncome > 0, `expected positive netIncome after 6 months, got ${g.stats.netIncome}`);

  // gzip 圧縮セーブ＆復元の往復検証
  const snap = serializeGame(g);
  const gz = await compressPayload(snap);
  assert.ok(gz.bytes < 3_000_000, `expected compact gzipped modern Japan save, got ${gz.bytes} bytes`);
  const restored = deserializeGame(await decompressPayload(gz), { sampleTerrain: false });
  assert.equal(restored.regionId, 'japan');
  assert.equal(restored.world.mesh.size, g.world.mesh.size);
  assert.equal(restored.world.transit.size, g.world.transit.size);
});

test('Modern Japan 2026 preset clips cleanly to kanto, kansai, and hokkaido regions with stable population and 100% utilities', () => {
  const expected = [
    ['kanto',    28_000_000, 42_000_000, 8],
    ['kansai',   15_000_000, 24_000_000, 4],
    ['hokkaido',  4_500_000,  7_000_000, 4],
  ];
  for (const [rid, minPop, maxPop, minLines] of expected) {
    const reg = getRegion(rid);
    setRefLat(reg.refLat);
    const g = createGameState(reg, { difficulty: 'normal' });
    populateModernJapan(g, reg);
    recomputeDerivedState(g, { calibrateEquilibrium: true });
    const pop0 = g.stats.pop;
    for (let m = 1; m <= 6; m++) {
      stepSimulation(g);
      assert.ok(g.stats.pop >= pop0 * 0.995, `${rid} month ${m} pop ${g.stats.pop} dropped below initial ${pop0}`);
    }

    assert.ok(g.stats.pop >= minPop && g.stats.pop <= maxPop, `${rid} pop ${g.stats.pop} out of [${minPop}, ${maxPop}]`);
    assert.ok(g.world.transit.size >= minLines, `${rid} lines ${g.world.transit.size} < ${minLines}`);
    assert.ok(g.world.utilities.ratio >= 0.999, `${rid} utility ratio ${g.world.utilities.ratio} < 1`);
    assert.ok(g.stats.netIncome > 0, `${rid} netIncome ${g.stats.netIncome} <= 0`);
  }
});
