import test from 'node:test';
import assert from 'node:assert/strict';
import { INFRA_EDGES, MESH_ZONES } from '../js/config/constants.js';
import { InfraGraph } from '../js/model/graph.js';
import { createGameState } from '../js/model/world.js';
import { getRegion } from '../js/config/regions.js';
import { llToGrid } from '../js/model/grid.js';
import { setRefLat } from '../js/geo.js';
import { syncBuildingDimensionMode } from '../js/view/mapLayers.js';
import { buildInspectHighlightGeoJSON } from '../js/view/inspectHighlight.js';

const region = getRegion('tokyo');
const ORIGIN = [139.767, 35.681];
setRefLat(region.refLat);

function offsetLL(ll, dxKm, dyKm) {
  const cosLat = Math.cos((ll[1] * Math.PI) / 180);
  return [ll[0] + dxKm / (111.32 * cosLat), ll[1] + dyKm / 110.574];
}

test('INFRA_EDGES and MESH_ZONES define Japanese 2D cartographic palette and casings', () => {
  for (const [key, def] of Object.entries(INFRA_EDGES)) {
    assert.match(def.color, /^#[0-9a-f]{6}$/i, `invalid edge color on ${key}`);
    assert.match(def.casing, /^#[0-9a-f]{6}$/i, `invalid edge casing on ${key}`);
  }
  assert.equal(INFRA_EDGES.arterial.color, '#ffe082');
  assert.equal(INFRA_EDGES.arterial.casing, '#c8963e');
  assert.equal(INFRA_EDGES.highway.color, '#f39a4a');
  assert.equal(INFRA_EDGES.highway.casing, '#b45d1e');
  assert.equal(INFRA_EDGES.local_road.color, '#ffffff');
  assert.equal(INFRA_EDGES.local_road.casing, '#b6b0a2');

  const zoneCodes = Object.keys(MESH_ZONES);
  assert.equal(zoneCodes.length, 8);
  for (const code of zoneCodes) {
    const z = MESH_ZONES[code];
    assert.match(z.ground, /^#[0-9a-f]{6}$/i, `invalid ground color on ${code}`);
    assert.match(z.footprint, /^#[0-9a-f]{6}$/i, `invalid footprint color on ${code}`);
    assert.match(z.footprintLine, /^#[0-9a-f]{6}$/i, `invalid footprintLine color on ${code}`);
  }
});

test('graph.toGeoJSON emits casing colors and oriented station platform polygons', () => {
  const g = new InfraGraph();
  const a = offsetLL(ORIGIN, 0, 0);
  const b = offsetLL(ORIGIN, 2, 0);
  const c = offsetLL(ORIGIN, 2, 2);
  const res = g.addEdgePath([a, b], 'rail');
  const stRes = g.placeFacilityOnEdge(offsetLL(ORIGIN, 1, 0), 'station', { snapKm: 0.5, name: 'テスト駅' });
  const shinkRes = g.addEdgePath([b, c], 'shinkansen');
  const shRes = g.placeFacilityOnEdge(offsetLL(ORIGIN, 2, 1), 'shinkansen_station', { snapKm: 0.5, name: 'テスト新幹線駅' });
  assert.ok(res && shinkRes && stRes?.node && shRes?.node);

  const gj = g.toGeoJSON();
  assert.ok(gj.edges.features.length >= 2);
  for (const f of gj.edges.features) {
    assert.match(f.properties.casing, /^#[0-9a-f]{6}$/i);
  }
  const railEdge = gj.edges.features.find((f) => f.properties.kind === 'rail');
  assert.equal(railEdge.properties.casing, '#ffffff');

  assert.ok(gj.platforms && gj.platforms.type === 'FeatureCollection');
  assert.equal(gj.platforms.features.length, 2);

  const convPlat = gj.platforms.features.find((f) => f.properties.kind === 'station');
  const shPlat = gj.platforms.features.find((f) => f.properties.kind === 'shinkansen_station');
  assert.ok(convPlat && shPlat);
  assert.equal(convPlat.geometry.type, 'Polygon');
  assert.equal(convPlat.geometry.coordinates[0].length, 5);

  // 東西方向の在来線駅ホームは東西（経度差）が南北（緯度差）より長い
  const convRing = convPlat.geometry.coordinates[0];
  const convDx = Math.abs(Math.max(...convRing.map((p) => p[0])) - Math.min(...convRing.map((p) => p[0])));
  const convDy = Math.abs(Math.max(...convRing.map((p) => p[1])) - Math.min(...convRing.map((p) => p[1])));
  assert.ok(convDx > convDy * 2, `expected horizontal conventional station platform, dx=${convDx}, dy=${convDy}`);

  // 南北方向の新幹線駅ホームは南北（緯度差）が東西（経度差）より長い
  const shRing = shPlat.geometry.coordinates[0];
  const shDx = Math.abs(Math.max(...shRing.map((p) => p[0])) - Math.min(...shRing.map((p) => p[0])));
  const shDy = Math.abs(Math.max(...shRing.map((p) => p[1])) - Math.min(...shRing.map((p) => p[1])));
  assert.ok(shDy > shDx * 2, `expected vertical shinkansen station platform, dx=${shDx}, dy=${shDy}`);
});

test('syncBuildingDimensionMode switches between 2D footprints and 3D extrusions by pitch', () => {
  const layerIds = [
    'buildings-3d', 'special-buildings-3d', 'hub-buildings-3d',
    'buildings-2d-fill', 'buildings-2d-line', 'special-buildings-2d', 'hub-buildings-2d',
  ];
  const vis = new Map(layerIds.map((id) => [id, 'visible']));
  let pitch = 0;
  const mockMap = {
    getPitch: () => pitch,
    getLayer: (id) => (vis.has(id) ? { id } : null),
    setLayoutProperty: (id, prop, val) => {
      if (prop === 'visibility') vis.set(id, val);
    },
  };

  // 2D mode (pitch = 0)
  syncBuildingDimensionMode(mockMap, { visible: true });
  assert.equal(vis.get('buildings-2d-fill'), 'visible');
  assert.equal(vis.get('buildings-2d-line'), 'visible');
  assert.equal(vis.get('special-buildings-2d'), 'visible');
  assert.equal(vis.get('hub-buildings-2d'), 'visible');
  assert.equal(vis.get('buildings-3d'), 'none');
  assert.equal(vis.get('special-buildings-3d'), 'none');
  assert.equal(vis.get('hub-buildings-3d'), 'none');

  // 2.5D mode (pitch = 46)
  pitch = 46;
  syncBuildingDimensionMode(mockMap, { visible: true });
  assert.equal(vis.get('buildings-3d'), 'visible');
  assert.equal(vis.get('special-buildings-3d'), 'visible');
  assert.equal(vis.get('hub-buildings-3d'), 'visible');
  assert.equal(vis.get('buildings-2d-fill'), 'none');
  assert.equal(vis.get('buildings-2d-line'), 'none');
  assert.equal(vis.get('special-buildings-2d'), 'none');
  assert.equal(vis.get('hub-buildings-2d'), 'none');

  // Hidden (buildings filter OFF)
  syncBuildingDimensionMode(mockMap, { visible: false });
  for (const id of layerIds) {
    assert.equal(vis.get(id), 'none', `expected ${id} hidden when visible=false`);
  }
});

test('buildInspectHighlightGeoJSON emits box, curved commute arcs, edge, node, and city borders', () => {
  const game = createGameState(region);
  const { mesh, graph, districts } = game.world;
  const [gx, gy] = llToGrid(...ORIGIN);

  // Residential origin cell
  mesh.setZone(gx, gy, 'R_HIGH');
  const resCell = mesh.get(gx, gy);
  resCell.pop = 800;
  resCell.jobs = { commercial: 0, office: 0, industry: 0, agriculture: 0 };

  // Nearby employment cells (distinct sectors, >=3 cells apart)
  mesh.setZone(gx + 6, gy, 'O_HIGH');
  mesh.get(gx + 6, gy).jobs = { commercial: 100, office: 1200, industry: 0, agriculture: 0 };

  mesh.setZone(gx, gy + 7, 'C_HIGH');
  mesh.get(gx, gy + 7).jobs = { commercial: 900, office: 100, industry: 0, agriculture: 0 };

  mesh.setZone(gx - 8, gy, 'I_HEAVY');
  mesh.get(gx - 8, gy).jobs = { commercial: 0, office: 10, industry: 700, agriculture: 0 };

  const resHL = buildInspectHighlightGeoJSON(game, { kind: 'cell', gx, gy });
  assert.ok(resHL.features.some((f) => f.properties.role === 'box'));
  const resArcs = resHL.features.filter((f) => f.properties.role === 'arc');
  const resTargets = resHL.features.filter((f) => f.properties.role === 'target');
  assert.equal(resArcs.length, 3);
  assert.equal(resTargets.length, 3);
  const colors = new Set(resArcs.map((f) => f.properties.color));
  assert.equal(colors.has('#0d9488'), true); // office
  assert.equal(colors.has('#2563eb'), true); // commercial
  assert.equal(colors.has('#d97706'), true); // industry
  // Bezier arc has 19 points (0..18)
  assert.equal(resArcs[0].geometry.coordinates.length, 19);

  // Employment cell points back to residential cell
  const jobHL = buildInspectHighlightGeoJSON(game, { kind: 'cell', gx: gx + 6, gy });
  const jobArcs = jobHL.features.filter((f) => f.properties.role === 'arc');
  assert.equal(jobArcs.length, 1);
  assert.equal(jobArcs[0].properties.color, '#16a34a');

  // Edge and Node highlights
  const addedEdge = graph.addEdgePath([ORIGIN, offsetLL(ORIGIN, 1.5, 0)], 'arterial');
  const edgeId = addedEdge.edges?.[0]?.id || [...graph.edges.keys()][0];
  const nodeId = [...graph.nodes.keys()][0];
  const edgeHL = buildInspectHighlightGeoJSON(game, { kind: 'edge', id: edgeId });
  assert.equal(edgeHL.features.length, 1);
  assert.equal(edgeHL.features[0].properties.role, 'edge');
  const nodeHL = buildInspectHighlightGeoJSON(game, { kind: 'node', id: nodeId });
  assert.equal(nodeHL.features.length, 1);
  assert.equal(nodeHL.features[0].properties.role, 'node');

  // Custom city exterior border (2 adjacent cells share 1 interior edge -> 6 exterior edges)
  const d = districts.add({ name: 'テスト市', color: '#e11d48' });
  districts.setCell(gx, gy, d.id);
  districts.setCell(gx + 1, gy, d.id);
  const cityHL = buildInspectHighlightGeoJSON(game, { kind: 'city', key: `D:${d.id}` });
  assert.equal(cityHL.features.length, 6);
  assert.ok(cityHL.features.every((f) => f.properties.role === 'city' && f.properties.color === '#e11d48'));
});
