import test from 'node:test';
import assert from 'node:assert/strict';
import { rawItemForCell, cellRawTons, cellProcCapacity, computeIndustryChain, chainIndustryMult, chainPrimaryMult, industryMultFor, primaryMultFor, PORT_FISH_T } from '../js/model/industryChain.js';

const cell = (zone, { slope = 0.01, waterfront = 0, agri = 0, ind = 0, pop = 0 } = {}) => ({
  zone, terrain: { slope, waterfront, elev: 20 }, jobs: { agriculture: agri, industry: ind }, pop,
});
function world(cells, ports = 0) {
  const m = new Map(cells.map((c, i) => [String(i), c]));
  const nodes = new Map();
  for (let i = 0; i < ports; i++) nodes.set(`p${i}`, { id: `p${i}`, kind: 'port', level: 1 });
  return { mesh: { cells: m }, graph: { nodes } };
}

test('地形で原料が決まる：平坦＝畑作、なだらか＝酪農、急斜面＝林業、水辺＝漁業', () => {
  assert.equal(rawItemForCell(cell('A', { slope: 0.01 })), 'crops');
  assert.equal(rawItemForCell(cell('A', { slope: 0.07 })), 'milk');
  assert.equal(rawItemForCell(cell('A', { slope: 0.2 })), 'timber');
  assert.equal(rawItemForCell(cell('A', { waterfront: 0.8 })), 'fish');
  assert.equal(rawItemForCell(cell('R_LOW')), null);
  assert.ok(cellRawTons(cell('A', { agri: 30 })).t > 0);
  const l = cellProcCapacity(cell('I_LIGHT', { ind: 600 }));
  const h = cellProcCapacity(cell('I_HEAVY', { ind: 600 }));
  assert.ok(l.food > l.wood && h.wood > h.food);
  assert.equal(cellProcCapacity(cell('C_LOW')), null);
});

test('工業がないと原料はすべて未加工で移出、工場は原料が足りないと稼働率が下がる', () => {
  const farms = Array.from({ length: 20 }, () => cell('A', { agri: 30 }));
  const a = computeIndustryChain(world(farms));
  assert.ok(a.raw.crops > 100);
  assert.equal(a.share.food, 0);
  assert.ok(Math.abs(a.exports.raw - a.raw.crops) < 1e-6);
  assert.equal(a.addedValueYear, 0);
  // 大きな工場を足す：原料は全部加工され、工場の稼働率は 1 未満
  const big = computeIndustryChain(world([...farms, cell('I_LIGHT', { ind: 10000 })]));
  assert.ok(Math.abs(big.share.food - 1) < 1e-9);
  assert.ok(big.util.food < 1);
  assert.ok(big.imports.food > 0);
  assert.ok(big.addedValueYear > 0);
  // 小さな工場：稼働率 100%、原料の一部は未加工で出る
  const small = computeIndustryChain(world([...farms, cell('I_LIGHT', { ind: 600 })]));
  assert.ok(Math.abs(small.util.food - 1) < 1e-9);
  assert.ok(small.share.food < 1 && small.exports.raw > 0);
});

test('港の水揚げ、倍率と食品消費', () => {
  const r = computeIndustryChain(world([cell('R_LOW', { pop: 10000 }), cell('I_LIGHT', { ind: 600 })], 2));
  assert.equal(r.raw.fish, PORT_FISH_T * 2);
  assert.ok(r.localFood > 0 && r.localFood <= r.goods.food);
  assert.equal(industryMultFor(0), 0.95);
  assert.ok(Math.abs(industryMultFor(1) - 1.15) < 1e-9);
  assert.ok(Math.abs(primaryMultFor(1) - 1.1) < 1e-9);
  const c = cell('I_LIGHT', { ind: 600 });
  assert.ok(chainIndustryMult(r, c) > 0.95);
  assert.equal(chainIndustryMult(null, c), 1);
  const f = cell('A', { agri: 30 });
  f.chainItem = 'crops';
  assert.ok(chainPrimaryMult(r, f) >= 0.95);
});
