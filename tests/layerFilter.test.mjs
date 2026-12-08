import test from 'node:test';
import assert from 'node:assert/strict';
import { createLayerFilter, LAYER_ITEMS, LAYER_PRESETS, buildAllowedEdgeKinds, buildAllowedNodeKinds } from '../js/view/layerFilter.js';

function createMockMap() {
  const layers = new Map();
  const ids = [
    'mesh-fill', 'mesh-line', 'districts-fill', 'districts-line', 'landmods-fill',
    'local-streets-casing', 'local-streets', 'infra-junctions', 'junction-badges',
    'buildings-3d', 'special-buildings-3d', 'hub-buildings-3d',
    'infra-underground-casing', 'infra-underground', 'infra-elevated-deck',
    'infra-casing', 'infra-edges', 'infra-road-divider',
    'infra-road-trees', 'infra-road-wall', 'infra-road-buslane',
    'infra-overpass-casing', 'infra-overpass', 'infra-overpass-divider',
    'infra-oneway', 'infra-rail-ties',
    'infra-crossings-bg', 'infra-crossings-dot', 'bld-unconnected', 'bld-unconnected-mark',
    'infra-nodes', 'passages-walk', 'passages-concourse', 'passages-deck',
    'transit-lines', 'transit-bus', 'transit-ferry', 'bus-stops',
    'admin-pref-border', 'admin-muni-border',
  ];
  for (const id of ids) layers.set(id, { visibility: 'visible', filter: null });
  return {
    layers,
    getLayer: (id) => layers.get(id) || null,
    setLayoutProperty: (id, prop, val) => {
      const l = layers.get(id);
      if (l && prop === 'visibility') l.visibility = val;
    },
    setFilter: (id, f) => {
      const l = layers.get(id);
      if (l) l.filter = f;
    },
  };
}

test('layerFilter presets and individual toggles update MapLibre filters, visibility, and label predicates cleanly', () => {
  const map = createMockMap();
  let changes = 0;
  const lf = createLayerFilter({ map, buttonEl: null, panelEl: null, onChange: () => { changes++; }, storageKey: 'test-lf' });

  // 初期状態はすべて ON
  assert.equal(LAYER_ITEMS.every((it) => lf.isOn(it.key)), true);
  assert.equal(LAYER_PRESETS.length, 5);

  // 「鉄道のみ」プリセット適用
  lf.applyPreset('rail');
  assert.equal(changes, 1);
  assert.equal(lf.isOn('highway'), false);
  assert.equal(lf.isOn('road'), false);
  assert.equal(lf.isOn('shinkansen'), true);
  assert.equal(lf.isOn('rail'), true);
  assert.equal(lf.isOn('transit'), true);
  assert.equal(map.layers.get('mesh-fill').visibility, 'none');
  assert.equal(map.layers.get('local-streets').visibility, 'none');
  assert.equal(map.layers.get('infra-crossings-bg').visibility, 'none');
  assert.equal(map.layers.get('bld-unconnected').visibility, 'none');
  assert.equal(map.layers.get('transit-lines').visibility, 'visible');
  assert.equal(map.layers.get('infra-edges').visibility, 'visible');
  assert.equal(map.layers.get('infra-road-divider').visibility, 'none');

  const railKinds = buildAllowedEdgeKinds(lf.getState());
  assert.equal(railKinds.includes('shinkansen'), true);
  assert.equal(railKinds.includes('rail'), true);
  assert.equal(railKinds.includes('highway'), false);
  assert.equal(railKinds.includes('arterial'), false);

  const railNodes = buildAllowedNodeKinds(lf.getState());
  assert.equal(railNodes.includes('station'), true);
  assert.equal(railNodes.includes('shinkansen_station'), true);
  assert.equal(railNodes.includes('ic'), false);

  assert.equal(lf.allowsNodeLabel({ kind: 'station' }), true);
  assert.equal(lf.allowsNodeLabel({ kind: 'shinkansen_station' }), true);
  assert.equal(lf.allowsNodeLabel({ kind: 'ic' }), false);
  assert.equal(lf.allowsBuildingLabel(), false);

  // 「道路のみ」プリセット適用
  lf.applyPreset('road');
  assert.equal(map.layers.get('transit-lines').visibility, 'none');
  assert.equal(map.layers.get('infra-rail-ties').visibility, 'none');
  assert.equal(map.layers.get('local-streets').visibility, 'visible');
  assert.equal(lf.allowsNodeLabel({ kind: 'ic' }), true);
  assert.equal(lf.allowsNodeLabel({ kind: 'station' }), false);

  // 全交通線を OFF にすると infra-edges 自体が visibility: none になる
  lf.set('highway', false);
  lf.set('road', false);
  assert.equal(map.layers.get('infra-edges').visibility, 'none');

  // ラベル個別 OFF
  lf.set('labels', false);
  assert.equal(lf.allowsNodeLabel({ kind: 'airport' }), false);

  // 「すべて」で全復元（一部 OFF の状態から → 全 ON）
  lf.applyPreset('all');
  assert.equal(LAYER_ITEMS.every((it) => lf.isOn(it.key)), true);
  assert.equal(map.layers.get('mesh-fill').visibility, 'visible');
  assert.equal(map.layers.get('infra-edges').visibility, 'visible');
  assert.equal(map.layers.get('infra-nodes').visibility, 'visible');
  assert.equal(lf.allowsBuildingLabel(), true);

  // 全 ON の状態で「すべて」をもう一度押すと全非表示にトグル
  lf.applyPreset('all');
  assert.equal(LAYER_ITEMS.every((it) => !lf.isOn(it.key)), true);
  assert.equal(map.layers.get('mesh-fill').visibility, 'none');
  assert.equal(map.layers.get('infra-edges').visibility, 'none');
  assert.equal(map.layers.get('infra-nodes').visibility, 'none');
  assert.equal(map.layers.get('admin-pref-border').visibility, 'none');
  assert.equal(lf.allowsNodeLabel({ kind: 'station' }), false);
  assert.equal(lf.allowsBuildingLabel(), false);

  // 全 OFF の状態で「すべて」を押すと再び全表示にトグル
  lf.applyPreset('all');
  assert.equal(LAYER_ITEMS.every((it) => lf.isOn(it.key)), true);
  assert.equal(map.layers.get('mesh-fill').visibility, 'visible');
  assert.equal(map.layers.get('infra-edges').visibility, 'visible');
});
