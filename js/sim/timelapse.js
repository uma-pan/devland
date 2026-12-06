// 年次スナップショット（1km TAZ 単位の夜間人口）によるタイムラプス・前後比較
// localStorage 容量を抑えるため 1km 集約・整数化したフラット配列で保持する
import { TAZ_STRIDE } from '../config/constants.js';
import { tazCoords } from '../model/grid.js';

export const SNAPSHOT_INTERVAL = 12; // 12ヶ月ごと
export const MAX_SNAPSHOTS = 40; // 最大40年分

// 現在の TAZ 人口を Map("tx,ty" -> pop) で返す
export function currentTazPop(mesh) {
  const out = new Map();
  for (const cell of mesh.cells.values()) {
    if (!(cell.pop > 0)) continue;
    const [tx, ty] = tazCoords(cell.gx, cell.gy, TAZ_STRIDE);
    const k = `${tx},${ty}`;
    out.set(k, (out.get(k) || 0) + cell.pop);
  }
  return out;
}

function encode(map) {
  const flat = [];
  for (const [k, pop] of map) {
    const [tx, ty] = k.split(',').map(Number);
    flat.push(tx, ty, Math.round(pop));
  }
  return flat;
}

export function decodeSnapshot(snap) {
  const out = new Map();
  const d = snap?.d || [];
  for (let i = 0; i + 2 < d.length; i += 3) out.set(`${d[i]},${d[i + 1]}`, d[i + 2]);
  return out;
}

export function recordSnapshot(game, { force = false } = {}) {
  if (!Array.isArray(game.snapshots)) game.snapshots = [];
  const m = game.monthIndex || 0;
  const last = game.snapshots[game.snapshots.length - 1];
  if (!force && last && m - last.m < SNAPSHOT_INTERVAL) return false;
  if (last && last.m === m) game.snapshots.pop();
  let pop = 0;
  const map = currentTazPop(game.world.mesh);
  for (const v of map.values()) pop += v;
  game.snapshots.push({ m, pop: Math.round(pop), d: encode(map) });
  if (game.snapshots.length > MAX_SNAPSHOTS) game.snapshots.shift();
  return true;
}

export function sanitizeSnapshots(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s && Number.isFinite(s.m) && Array.isArray(s.d))
    .slice(-MAX_SNAPSHOTS);
}
