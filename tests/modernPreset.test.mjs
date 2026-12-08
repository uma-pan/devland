import test from 'node:test';
import assert from 'node:assert/strict';
import { getRegion } from '../js/config/regions.js';
import { setRefLat } from '../js/geo.js';
import { createGameState, serializeGame, deserializeGame } from '../js/model/world.js';
import { loadModernJapanData } from '../js/model/modernData.js';
import { populateModernJapan } from '../js/model/modernPreset.js';
import { recomputeDerivedState, stepSimulation } from '../js/sim/step.js';
import { compressPayload, decompressPayload } from '../js/model/storage.js';

test('Modern Japan 2026 real MLIT preset builds nationwide (~100M+) world with real curved alignments, 100% regional utilities, and stable/growing population', async () => {
  const realData = await loadModernJapanData();
  const reg = getRegion('japan');
  setRefLat(reg.refLat);
  const g = createGameState(reg, { difficulty: 'normal' });
  const info = populateModernJapan(g, reg, { realData });
  recomputeDerivedState(g, { calibrateEquilibrium: true });

  const initialPop = g.stats.pop;
  assert.equal(info.source, 'mlit-real');
  assert.ok(initialPop >= 95_000_000 && initialPop <= 135_000_000, `expected ~100-135M nationwide pop, got ${initialPop}`);
  assert.ok(g.world.mesh.size >= 180_000, `expected nationwide real DID+A29 mesh >=180k cells, got ${g.world.mesh.size}`);
  assert.ok(g.world.transit.size >= 150, `expected 150+ real transit lines, got ${g.world.transit.size}`);
  // 実線形（3頂点以上の曲線エッジ）が高速・国道・鉄道に多数存在することを確認
  let curvedEdges = 0;
  for (const e of g.world.graph.edges.values()) if (e.path && e.path.length >= 3) curvedEdges++;
  assert.ok(curvedEdges >= 1000, `expected 1000+ real curved infra edges, got ${curvedEdges}`);
  assert.ok(g.world.utilities.ratio >= 0.999, `expected 100% utility ratio across all 10 areas, got ${g.world.utilities.ratio}`);
  assert.ok(g.stats.netIncome > 0, `expected positive initial netIncome, got ${g.stats.netIncome}`);
  assert.ok(g.milestoneIdx >= 9, `expected top-tier milestone for ~100M nation, got ${g.milestoneIdx}`);

  // ロード直後から3ヶ月進行しても人口が急減せず安定・微増し、NaN なし・黒字・ユーティリティ維持
  for (let m = 1; m <= 3; m++) {
    stepSimulation(g);
    assert.ok(g.stats.pop >= initialPop * 0.995, `month ${m} pop ${g.stats.pop} dropped below initial ${initialPop}`);
  }
  assert.ok(Number.isFinite(g.stats.pop) && Number.isFinite(g.stats.gdp) && Number.isFinite(g.stats.netIncome));
  assert.ok(g.world.utilities.ratio >= 0.999, `expected 100% utilities after 3 months, got ${g.world.utilities.ratio}`);
  assert.ok(g.stats.netIncome > 0, `expected positive netIncome after 3 months, got ${g.stats.netIncome}`);

  // gzip 圧縮セーブ＆復元の往復検証
  const snap = serializeGame(g);
  const gz = await compressPayload(snap);
  assert.ok(gz.bytes < 6_000_000, `expected compact gzipped modern Japan save, got ${gz.bytes} bytes`);
  const restored = deserializeGame(await decompressPayload(gz), { sampleTerrain: false });
  assert.equal(restored.regionId, 'japan');
  assert.equal(restored.world.mesh.size, g.world.mesh.size);
  assert.equal(restored.world.transit.size, g.world.transit.size);
});

test('Modern Japan 2026 real MLIT preset clips cleanly to kanto, kansai, and hokkaido regions with stable population and 100% utilities', async () => {
  const realData = await loadModernJapanData();
  const expected = [
    ['kanto',    32_000_000, 48_000_000, 40],
    ['kansai',   17_000_000, 26_000_000, 25],
    ['hokkaido',  4_500_000,  7_500_000, 10],
  ];
  for (const [rid, minPop, maxPop, minLines] of expected) {
    const reg = getRegion(rid);
    setRefLat(reg.refLat);
    const g = createGameState(reg, { difficulty: 'normal' });
    populateModernJapan(g, reg, { realData });
    recomputeDerivedState(g, { calibrateEquilibrium: true });
    const pop0 = g.stats.pop;
    for (let m = 1; m <= 4; m++) {
      stepSimulation(g);
      assert.ok(g.stats.pop >= pop0 * 0.995, `${rid} month ${m} pop ${g.stats.pop} dropped below initial ${pop0}`);
    }

    assert.ok(g.stats.pop >= minPop && g.stats.pop <= maxPop, `${rid} pop ${g.stats.pop} out of [${minPop}, ${maxPop}]`);
    assert.ok(g.world.transit.size >= minLines, `${rid} lines ${g.world.transit.size} < ${minLines}`);
    assert.ok(g.world.utilities.ratio >= 0.999, `${rid} utility ratio ${g.world.utilities.ratio} < 1`);
    assert.ok(g.stats.netIncome > 0, `${rid} netIncome ${g.stats.netIncome} <= 0`);
  }
});
