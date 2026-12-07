import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRunProfile } from '../js/view/vehicles.js';
import { listenerHeightKm, distanceGain, AUDIO_CATS } from '../js/view/audio.js';

test('運行パターン：各駅で停車し、駅間は加速→惰行→減速、最高速度を超えない', () => {
  const stops = [0, 1.2, 3.0, 5.0];
  const P = buildRunProfile(stops, 5.0, 100, { dwell: 20, turn: 40 });
  // 往路 3 区間・復路 3 区間＋各停車
  assert.equal(P.legs.filter((l) => l.run).length, 6);
  assert.equal(P.legs.filter((l) => !l.run).length, 6);
  let vmax = 0, lastS = -1, monotonic = true, seenAccel = false, seenBrake = false, seenCruise = false;
  for (let t = 0; t < P.T; t += 0.5) {
    const c = P.sample(t);
    vmax = Math.max(vmax, c.kmh);
    if (c.tr === 'accel') seenAccel = true;
    if (c.tr === 'brake') seenBrake = true;
    if (c.tr === 'cruise') seenCruise = true;
    if (c.fwd) { if (c.s < lastS - 1e-9) monotonic = false; lastS = c.s; }
    assert.ok(c.s >= -1e-9 && c.s <= 5.0 + 1e-9);
  }
  assert.ok(vmax <= 100.01 && vmax > 90, `vmax=${vmax}`);
  assert.ok(monotonic && seenAccel && seenBrake && seenCruise);
  // 駅に停車している時刻がある（速度 0・駅のキロ程）
  for (const s of stops) {
    let found = false;
    for (let t = 0; t < P.T; t += 0.5) { const c = P.sample(t); if (c.tr === 'stop' && Math.abs(c.s - s) < 1e-6) { found = true; break; } }
    assert.ok(found, `stop at ${s}`);
  }
  // 周期性
  const a = P.sample(123.4), b = P.sample(123.4 + P.T);
  assert.ok(Math.abs(a.s - b.s) < 1e-9);
});

test('運行パターン：駅間が短いと最高速度に達せず三角形の速度曲線になる', () => {
  const P = buildRunProfile([0, 0.3], 0.3, 120);
  let vmax = 0;
  for (let t = 0; t < P.T; t += 0.25) vmax = Math.max(vmax, P.sample(t).kmh);
  assert.ok(vmax < 90, `vmax=${vmax}`);
  // 減速の終わりにちょうど次の駅に着く
  const run = P.legs.find((l) => l.run);
  const end = P.sample(run.t0 + run.T - 1e-6);
  assert.ok(Math.abs(end.s - 0.3) < 0.002 && end.kmh < 1);
});

test('音の距離減衰と聞き手の高さ', () => {
  assert.equal(distanceGain(0.01), 1);
  assert.ok(distanceGain(0.1) > distanceGain(0.3) && distanceGain(0.3) > distanceGain(1));
  assert.ok(distanceGain(0.25) > 0.25 && distanceGain(0.25) < 0.5);
  assert.ok(listenerHeightKm(15) > listenerHeightKm(17));
  assert.ok(Math.abs(listenerHeightKm(16) - 0.12) < 1e-9);
  assert.ok(AUDIO_CATS.some(([k]) => k === 'train'));
});
