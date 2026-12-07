import test from 'node:test';
import assert from 'node:assert/strict';
import { phaseFor, advanceHour, hourForMode, formatHour, nextMode, mixHex, buildingColorExpr, applyDayNight, DAY_REAL_SEC, phaseKey } from '../js/view/dayNight.js';

test('昼は明るく夜は暗い', () => {
  const noon = phaseFor(12), mid = phaseFor(0), eve = phaseFor(18);
  assert.equal(noon.night, 0);
  assert.equal(noon.lights, 0);
  assert.equal(mid.night, 1);
  assert.equal(mid.lights, 1);
  assert.ok(mid.shadeOpacity > 0.5);
  assert.ok(noon.shadeOpacity < 0.01);
  assert.ok(eve.dusk > 0.5, '日の入りは夕焼け');
  assert.ok(noon.lightIntensity > mid.lightIntensity);
});

test('時計は進行中だけ進み、24時で一周する', () => {
  assert.equal(advanceHour(9, 1000, 0), 9);
  const h = advanceHour(9, DAY_REAL_SEC * 1000, 1);
  assert.ok(Math.abs(h - 9) < 1e-9);
  assert.ok(Math.abs(advanceHour(23, (DAY_REAL_SEC / 24) * 1000 * 2, 1) - 1) < 1e-9);
  assert.ok(advanceHour(0, 1000, 16) > advanceHour(0, 1000, 1));
});

test('モードと時刻表示', () => {
  assert.equal(hourForMode('day', 3), 13);
  assert.equal(hourForMode('night', 3), 22);
  assert.equal(hourForMode('cycle', 3.5), 3.5);
  assert.equal(hourForMode('real', 0, new Date(2026, 0, 1, 20, 30)), 20.5);
  assert.equal(formatHour(7.25), '07:15');
  assert.equal(formatHour(24.5), '00:30');
  assert.equal(nextMode('real'), 'cycle');
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.notEqual(phaseKey(phaseFor(12)), phaseKey(phaseFor(0)));
});

test('ビルの色は昼は元の色、夜は窓明かり', () => {
  assert.deepEqual(buildingColorExpr(0), ['get', 'color']);
  const e = buildingColorExpr(1);
  assert.equal(e[0], 'case');
  assert.ok(JSON.stringify(e).includes('#ffd98a'));
});

test('地図への反映はシミュレーションの状態に触れない（モック地図）', () => {
  const layers = new Set(['mesh-fill', 'local-streets', 'local-streets-casing', 'buildings-3d', 'vehicles', 'vehicle-lights']);
  const sources = new Set(['local-streets', 'vehicles']);
  const paint = {};
  const map = {
    getLayer: (id) => layers.has(id), getSource: (id) => sources.has(id),
    addLayer: (l) => layers.add(l.id),
    setPaintProperty: (id, k, v) => { paint[`${id}.${k}`] = v; },
    setLight: (l) => { paint.light = l; },
  };
  applyDayNight(map, phaseFor(0));
  assert.ok(layers.has('daynight-shade'));
  assert.ok(paint['daynight-shade.background-opacity'] > 0.5);
  assert.ok(paint['daynight-vehicle-glow.circle-opacity'] > 0);
  assert.equal(paint['buildings-3d.fill-extrusion-color'][0], 'case');
  applyDayNight(map, phaseFor(0), { overlayNormal: false });
  assert.equal(paint['daynight-shade.background-opacity'], 0, 'GIS 表示では暗くしない');
  applyDayNight(map, phaseFor(12));
  assert.deepEqual(paint['buildings-3d.fill-extrusion-color'], ['get', 'color']);
});
