// 選択対象（セル・建物・路線・駅・市域）の青いアウトライン＆通勤希望線（曲線破線）オーバーレイ
import { toLL } from '../geo.js';
import { gridBoundsPoly, gridCenterXY, llToGrid, totalJobs } from '../model/grid.js';

const EMPTY = { type: 'FeatureCollection', features: [] };

const SECTOR_COLOR = {
  office: '#0d9488',
  commercial: '#2563eb',
  industry: '#d97706',
  agriculture: '#65a30d',
  residential: '#16a34a',
};

function curvedArc(a, b, steps = 18) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const bend = Math.min(len * 0.22, 3.8);
  const mx = (a[0] + b[0]) * 0.5 - (dy / len) * bend;
  const my = (a[1] + b[1]) * 0.5 + (dx / len) * bend;
  const coords = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    coords.push(toLL([
      u * u * a[0] + 2 * u * t * mx + t * t * b[0],
      u * u * a[1] + 2 * u * t * my + t * t * b[1],
    ]));
  }
  return coords;
}

function dominantSector(jobs) {
  if (!jobs) return 'office';
  let best = 'office';
  let bestVal = -1;
  for (const k of ['office', 'commercial', 'industry', 'agriculture']) {
    const v = jobs[k] || 0;
    if (v > bestVal) { bestVal = v; best = k; }
  }
  return best;
}

// 選択セルから近傍の通勤/雇用クラスタへの希望線を計算（最大5本・O(1)走査で高速）
function findDesireTargets(mesh, gx, gy, originCell) {
  const isRes = (originCell.pop || 0) >= 10;
  const oJobs = totalJobs(originCell);
  if (!isRes && oJobs < 10) return [];

  const candidates = [];
  const R = 72; // 72 * 0.25km = 18km 圏
  for (let dy = -R; dy <= R; ) {
    const stepY = Math.abs(dy) <= 20 ? 1 : 2;
    for (let dx = -R; dx <= R; ) {
      const stepX = Math.abs(dx) <= 20 ? 1 : 2;
      if (dx !== 0 || dy !== 0) {
        const dCell = Math.hypot(dx, dy);
        if (dCell >= 2 && dCell <= R) {
          const c = mesh.get(gx + dx, gy + dy);
          if (c) {
            const dKm = dCell * 0.25;
            if (isRes) {
              const j = totalJobs(c);
              if (j >= 15) {
                const score = j / Math.pow(Math.max(0.5, dKm), 1.35);
                candidates.push({ gx: gx + dx, gy: gy + dy, score, color: SECTOR_COLOR[dominantSector(c.jobs)] });
              }
            } else {
              const p = c.pop || 0;
              if (p >= 20) {
                const score = p / Math.pow(Math.max(0.5, dKm), 1.35);
                candidates.push({ gx: gx + dx, gy: gy + dy, score, color: SECTOR_COLOR.residential });
              }
            }
          }
        }
      }
      dx += stepX;
    }
    dy += stepY;
  }

  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (let i = 0; i < candidates.length && picked.length < 5; i++) {
    const cand = candidates[i];
    let tooClose = false;
    for (let k = 0; k < picked.length; k++) {
      if (Math.hypot(cand.gx - picked[k].gx, cand.gy - picked[k].gy) < 3) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) picked.push(cand);
  }
  return picked;
}

export function buildInspectHighlightGeoJSON(game, selected) {
  if (!game?.world || !selected) return EMPTY;
  const feats = [];
  const { mesh, graph, buildings, districts } = game.world;

  if (selected.kind === 'cell' || selected.kind === 'building') {
    let gx = selected.gx;
    let gy = selected.gy;
    if (selected.kind === 'building') {
      const b = buildings?.get(selected.id);
      if (!b?.ll) return EMPTY;
      [gx, gy] = llToGrid(b.ll[0], b.ll[1]);
    }
    if (!Number.isFinite(gx) || !Number.isFinite(gy)) return EMPTY;

    const ring = gridBoundsPoly(gx, gy);
    feats.push({
      type: 'Feature',
      properties: { role: 'box', color: '#2563eb' },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });

    const cell = mesh?.get(gx, gy);
    if (cell) {
      const targets = findDesireTargets(mesh, gx, gy, cell);
      if (targets.length) {
        const originXY = gridCenterXY(gx, gy);
        const maxScore = targets[0].score || 1;
        for (const t of targets) {
          const destXY = gridCenterXY(t.gx, t.gy);
          const w = Math.max(0.2, Math.min(1, Math.sqrt(t.score / maxScore)));
          feats.push({
            type: 'Feature',
            properties: { role: 'arc', color: t.color, w },
            geometry: { type: 'LineString', coordinates: curvedArc(originXY, destXY) },
          });
          feats.push({
            type: 'Feature',
            properties: { role: 'target', color: t.color, w },
            geometry: { type: 'Point', coordinates: toLL(destXY) },
          });
        }
      }
    }
  } else if (selected.kind === 'edge') {
    const e = graph?.getEdge(selected.id);
    if (!e?.path) return EMPTY;
    feats.push({
      type: 'Feature',
      properties: { role: 'edge', color: '#2563eb' },
      geometry: { type: 'LineString', coordinates: e.path },
    });
  } else if (selected.kind === 'node') {
    const n = graph?.getNode(selected.id);
    if (!n?.ll) return EMPTY;
    feats.push({
      type: 'Feature',
      properties: { role: 'node', color: '#2563eb' },
      geometry: { type: 'Point', coordinates: n.ll },
    });
  } else if (selected.kind === 'city' && String(selected.key || '').startsWith('D:') && districts) {
    const did = String(selected.key).slice(2);
    const d = districts.get(did);
    if (!d) return EMPTY;
    const col = d.color || '#2563eb';
    const nb = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (const [k, id] of districts.cells) {
      if (id !== did) continue;
      const [cx, cy] = k.split(',').map(Number);
      const ring = gridBoundsPoly(cx, cy);
      for (let i = 0; i < 4; i++) {
        if (districts.cells.get(`${cx + nb[i][0]},${cy + nb[i][1]}`) === did) continue;
        feats.push({
          type: 'Feature',
          properties: { role: 'city', color: col },
          geometry: { type: 'LineString', coordinates: [ring[i], ring[i + 1]] },
        });
      }
    }
  }

  return feats.length ? { type: 'FeatureCollection', features: feats } : EMPTY;
}

export function createInspectHighlightLayer(map) {
  let lastSig = '';

  function ensure() {
    if (map.getSource('inspect-hl')) return;
    map.addSource('inspect-hl', { type: 'geojson', data: EMPTY });
    map.addLayer({
      id: 'inspect-hl-fill',
      type: 'fill',
      source: 'inspect-hl',
      filter: ['==', ['get', 'role'], 'box'],
      paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.12 },
    });
    map.addLayer({
      id: 'inspect-hl-edge',
      type: 'line',
      source: 'inspect-hl',
      filter: ['==', ['get', 'role'], 'edge'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#2563eb',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 6, 15, 13],
        'line-opacity': 0.45,
      },
    });
    map.addLayer({
      id: 'inspect-hl-box',
      type: 'line',
      source: 'inspect-hl',
      filter: ['any', ['==', ['get', 'role'], 'box'], ['==', ['get', 'role'], 'city']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['coalesce', ['get', 'color'], '#2563eb'], 'line-width': 2.6 },
    });
    map.addLayer({
      id: 'inspect-hl-arc',
      type: 'line',
      source: 'inspect-hl',
      filter: ['==', ['get', 'role'], 'arc'],
      layout: { 'line-cap': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-width': ['+', 1.5, ['*', ['get', 'w'], 2.2]],
        'line-dasharray': [2.2, 1.6],
        'line-opacity': 0.86,
      },
    });
    map.addLayer({
      id: 'inspect-hl-pt',
      type: 'circle',
      source: 'inspect-hl',
      filter: ['any', ['==', ['get', 'role'], 'target'], ['==', ['get', 'role'], 'node']],
      paint: {
        'circle-radius': ['case', ['==', ['get', 'role'], 'node'], 11, ['+', 3.5, ['*', ['get', 'w'], 4]]],
        'circle-color': ['case', ['==', ['get', 'role'], 'node'], 'rgba(37,99,235,0.14)', ['get', 'color']],
        'circle-stroke-color': ['case', ['==', ['get', 'role'], 'node'], '#2563eb', '#ffffff'],
        'circle-stroke-width': ['case', ['==', ['get', 'role'], 'node'], 2.5, 1.8],
      },
    });
  }

  function sync(game, selected) {
    if (!selected || !game?.world) {
      if (lastSig && map.getSource('inspect-hl')) map.getSource('inspect-hl').setData(EMPTY);
      lastSig = '';
      return;
    }
    const sig = `${selected.kind}:${selected.id ?? selected.key ?? `${selected.gx},${selected.gy}`}:${game.monthIndex || 0}:${game.world.districts?.version || 0}`;
    if (sig === lastSig) return;
    lastSig = sig;
    ensure();
    map.getSource('inspect-hl')?.setData(buildInspectHighlightGeoJSON(game, selected));
  }

  return { sync };
}
