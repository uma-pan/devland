import test from 'node:test';
import assert from 'node:assert/strict';
import { setRefLat, toXY, toLL } from '../js/geo.js';
import { getRegion } from '../js/config/regions.js';
import { gridCoordsAlongPath, gridCenterXY } from '../js/model/grid.js';

setRefLat(getRegion('hokkaido').refLat);
const B = toXY([141.635, 42.632]);
const off = (dx, dy) => toLL([B[0] + dx, B[1] + dy]);

test('沿道ブラシ：道路の両側の帯だけを選ぶ', () => {
  const path = [off(0, 0), off(2, 0)];
  const one = gridCoordsAlongPath(path, 0.2);
  const two = gridCoordsAlongPath(path, 0.42);
  assert.ok(two.length > one.length * 1.5);
  // 2km の道路の両側 1 列 → 約 8 セル × 2 列（道路がセル境界上ならさらに）
  assert.ok(one.length >= 8 && one.length <= 30, `${one.length}`);
  const keys = new Set(one.map((c) => c.join(',')));
  assert.equal(keys.size, one.length, '重複なし');
  for (const [gx, gy] of two) {
    const [x, y] = gridCenterXY(gx, gy);
    assert.ok(Math.abs(y - B[1]) <= 0.42 + 1e-9);
    assert.ok(x >= B[0] - 0.43 && x <= B[0] + 2.43);
  }
  // 折れ線（L 字）にも沿う
  const L = gridCoordsAlongPath([off(0, 0), off(1, 0), off(1, 1)], 0.2);
  assert.ok(L.some(([gx, gy]) => gridCenterXY(gx, gy)[1] > B[1] + 0.6));
});
