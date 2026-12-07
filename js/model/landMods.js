// 整地と植林（D7）。DOM 非依存
//  整地：250m セルの地面を平らにする（盛土・切土）。傾斜が 1 割になり、開発適性が上がり、道路・鉄道の起伏の費用も下がる。
//        費用は元の傾斜が急なほど高い。海は埋め立てられない
//  植林：用途地域のない土地・「調整/農」のセルに森をつくる。周り（約1km）の公害を吸収し、景観で地価が少し上がる。
//        「調整/農」の森は林業（木材）の原料になる
import { setTerraformMap, rawElevation, rawSlope } from '../terrain.js';
import { gridCenterXY, tazCoords } from './grid.js';
import { toLL } from '../geo.js';
import { TAZ_STRIDE } from '../config/constants.js';

export const FLATTEN_BASE_COST = 1.5e8;
export const PLANT_COST = 2.0e7;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export const cellKey = (gx, gy) => `${gx},${gy}`;
const cellLL = (gx, gy) => toLL(gridCenterXY(gx, gy));

// 整地の費用（元の傾斜が急なほど土を動かす量が多い）。海・未読込は null
export function flattenCost(gx, gy) {
  const [lon, lat] = cellLL(gx, gy);
  const h = rawElevation(lon, lat);
  const s = rawSlope(lon, lat);
  if (h === undefined || s === undefined || Number.isNaN(h)) return null;
  return Math.round(FLATTEN_BASE_COST * (1 + s / 0.03));
}

export function canPlant(cell) {
  return !cell || !cell.zone || cell.zone === 'A';
}

export function createLandMods(world) {
  if (!world.terraform) world.terraform = new Map();
  if (!world.forest) world.forest = new Set();
  setTerraformMap(world.terraform);
  return world;
}

// 平らにする：セルの中心の元の標高にそろえる。戻り値：変更があれば true
export function flattenCell(world, gx, gy) {
  createLandMods(world);
  const k = cellKey(gx, gy);
  if (world.terraform.has(k)) return false;
  const [lon, lat] = cellLL(gx, gy);
  const h = rawElevation(lon, lat);
  if (h === undefined || Number.isNaN(h)) return false;
  world.terraform.set(k, Math.round(h * 10) / 10);
  world._landVer = (world._landVer || 0) + 1;
  resampleCell(world, gx, gy);
  return true;
}
export function unflattenCell(world, gx, gy) {
  createLandMods(world);
  const ok = world.terraform.delete(cellKey(gx, gy));
  if (ok) { world._landVer = (world._landVer || 0) + 1; resampleCell(world, gx, gy); }
  return ok;
}
export function setForest(world, gx, gy, on) {
  createLandMods(world);
  const k = cellKey(gx, gy);
  if (!!on === world.forest.has(k)) return false;
  if (on && !canPlant(world.mesh.get(gx, gy))) return false;
  if (on) world.forest.add(k); else world.forest.delete(k);
  world._landVer = (world._landVer || 0) + 1;
  const c = world.mesh.get(gx, gy);
  if (c) c.forest = !!on;
  return true;
}

function resampleCell(world, gx, gy) {
  const c = world.mesh.get(gx, gy);
  if (c && typeof world.mesh.resample === 'function') world.mesh.resample(c);
}

// 毎月：セルの森フラグを付け、1km TAZ ごとの周辺（3×3）の森の数を返す
const tazInt = (tx, ty) => (tx + 1048576) * 2097152 + (ty + 1048576);
export function applyForest(world) {
  createLandMods(world);
  const near = new Map();
  if (world.forest.size === 0) {
    if (world._hadForest) {
      for (const c of world.mesh.cells.values()) {
        c.forest = false;
        c.forestNear = 0;
      }
      world._hadForest = false;
    }
    return near;
  }
  world._hadForest = true;
  const byTaz = new Map();
  for (const k of world.forest) {
    const comma = k.indexOf(',');
    const gx = Number(k.slice(0, comma));
    const gy = Number(k.slice(comma + 1));
    const tx = gx >> 2, ty = gy >> 2;
    const tk = tazInt(tx, ty);
    let rec = byTaz.get(tk);
    if (!rec) { rec = { tx, ty, n: 0 }; byTaz.set(tk, rec); }
    rec.n++;
  }
  const nearInt = new Map();
  for (const { tx, ty, n } of byTaz.values()) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const w = dx === 0 && dy === 0 ? 1 : 0.5;
        const ntx = tx + dx, nty = ty + dy;
        const ik = tazInt(ntx, nty);
        const v = (nearInt.get(ik) || 0) + n * w;
        nearInt.set(ik, v);
        near.set(`${ntx},${nty}`, v);
      }
    }
  }
  for (const c of world.mesh.cells.values()) {
    c.forest = world.forest.has(c.key);
    c.forestNear = nearInt.get(tazInt(c.gx >> 2, c.gy >> 2)) || 0;
  }
  return near;
}

// 周辺の森（セル数）→ 公害の減少・地価の上昇
export const forestPollutionRelief = (n) => clamp(n * 0.008, 0, 0.15);
export const forestLvBoost = (n) => clamp(n * 0.003, 0, 0.06);

export function serializeLandMods(world) {
  const t = world.terraform?.size ? [...world.terraform.entries()] : undefined;
  const f = world.forest?.size ? [...world.forest] : undefined;
  return t || f ? { t, f } : undefined;
}
export function deserializeLandMods(world, data) {
  world.terraform = new Map(Array.isArray(data?.t) ? data.t.filter((e) => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1])) : []);
  world.forest = new Set(Array.isArray(data?.f) ? data.f.filter((k) => typeof k === 'string') : []);
  setTerraformMap(world.terraform);
}
