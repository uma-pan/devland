import test from 'node:test';
import assert from 'node:assert/strict';
import { cellAgeMix, cellCollegeShare, ageCells, computeDemographics, healthDemandMult, educationDemandMult, officeDemandMult } from '../js/model/demographics.js';
import { MeshGrid } from '../js/model/grid.js';

const mk = (o = {}) => ({ zone: 'R_LOW', pop: 300, resAge: 0, svc: { education: 0.5 }, ...o });
const W = (cells, univ = false) => ({ mesh: { cells: new Map(cells.map((c, i) => [String(i), c])) }, buildings: { all: () => (univ ? [{ kind: 'university' }] : []) } });

test('街区は年月とともに高齢化し、子どもが減る', () => {
  const young = cellAgeMix(mk({ resAge: 0 }));
  const old = cellAgeMix(mk({ resAge: 30 }));
  assert.ok(old.elderly > young.elderly + 0.15);
  assert.ok(old.child < young.child);
  for (const m of [young, old]) assert.ok(Math.abs(m.child + m.working + m.elderly - 1) < 1e-9);
  assert.ok(healthDemandMult(old) > healthDemandMult(young));
  assert.ok(educationDemandMult(young) > educationDemandMult(old));
});

test('居住年数：毎月 1/12 年ずつ進み、転入者は平均を引き下げる', () => {
  const c = mk({ resAge: 10, _prevPop: 300 });
  const mesh = { cells: new Map([['a', c]]) };
  ageCells(mesh);
  assert.ok(Math.abs(c.resAge - (10 + 1 / 12)) < 1e-9);
  c.pop = 600;
  ageCells(mesh);
  assert.ok(c.resAge < 5.2 && c.resAge > 4.9, `${c.resAge}`);
  c.pop = 0;
  ageCells(mesh);
  assert.equal(c.resAge, 0);
});

test('教育のカバー率と大学で大卒率が上がり、オフィス需要が増える', () => {
  assert.ok(cellCollegeShare(mk({ svc: { education: 1 } })) > cellCollegeShare(mk({ svc: { education: 0.25 } })));
  assert.ok(cellCollegeShare(mk(), true) > cellCollegeShare(mk(), false));
  assert.ok(officeDemandMult(0.45) > officeDemandMult(0.25));
  const lo = computeDemographics(W([mk({ svc: { education: 0.25 } })]));
  const hi = computeDemographics(W([mk({ svc: { education: 1 } })], true));
  assert.ok(hi.collegeShare > lo.collegeShare && hi.officeMult > lo.officeMult);
  assert.equal(hi.hasUniversity, true);
  assert.equal(lo.child + lo.working + lo.elderly, 300);
  assert.ok(lo.workforce > 0 && lo.workforce < 300);
  const empty = computeDemographics(W([]));
  assert.equal(empty.pop, 0);
  assert.equal(empty.officeMult, officeDemandMult(0.25));
});

test('居住年数は保存・復元される', () => {
  const g = new MeshGrid();
  const c = g.getOrCreate(10, 10, { sample: false });
  c.zone = 'R_LOW'; c.dev = 0.5; c.resAge = 12.34;
  const data = g.serialize();
  const g2 = new MeshGrid();
  g2.deserialize(data, { sample: false });
  assert.equal(g2.get(10, 10).resAge, 12.3);
});
