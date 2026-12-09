// 地区：250m メッシュに地区を塗って名前を付け、地区ごとのポリシー（税率の上下・高さ制限・
// 大型車通行禁止・駐車料金・公害規制）を設定する。統計も地区単位で集計する。DOM 非依存

export const DISTRICT_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'];

export const DISTRICT_POLICIES = {
  tax:       { name: '税率の上下', unit: '%pt', min: -5, max: 5, step: 1, desc: 'この地区だけ税率を上げ下げする（下げると立地が増え、上げると税収が増えるが育ちにくい）' },
  height:    { name: '高さ制限', bool: true, desc: '高層化を禁じ、街並みを守る（開発度の上限 55%）。地価は少し上がる' },
  noTrucks:  { name: '大型車通行禁止', bool: true, desc: '騒音・排気が減り住環境が良くなるが、工業は立地しにくい' },
  parking:   { name: '駐車料金', unit: '円', min: 0, max: 1500, step: 100, desc: 'この地区に車で来る人に駐車料金がかかり、鉄道・バスに移る' },
  pollution: { name: '公害規制', bool: true, desc: '工場の排出を規制して公害を 4 割減らす。工業の立地・生産性は少し落ちる' },
};
export const DISTRICT_POLICY_IDS = Object.keys(DISTRICT_POLICIES);
export const EMPTY_POLICY = Object.freeze({ tax: 0, height: false, noTrucks: false, parking: 0, pollution: false });

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const cellKey = (gx, gy) => `${gx},${gy}`;

export function sanitizePolicy(p) {
  const o = p || {};
  return {
    tax: Math.round(clamp(Number(o.tax) || 0, DISTRICT_POLICIES.tax.min, DISTRICT_POLICIES.tax.max)),
    height: !!o.height,
    noTrucks: !!o.noTrucks,
    parking: Math.round(clamp(Number(o.parking) || 0, 0, DISTRICT_POLICIES.parking.max) / 100) * 100,
    pollution: !!o.pollution,
  };
}

export class Districts {
  constructor() {
    this.list = [];
    this.cells = new Map(); // "gx,gy" → districtId
    this.nextNum = 1;
    this.version = 0;
  }

  get size() { return this.list.length; }
  all() { return this.list; }
  get(id) { return this.list.find((d) => d.id === id) || null; }

  add({ name = '', color = null, policy = null, foundedMonth = null, id = null } = {}) {
    const did = id || `d${this.nextNum++}`;
    const n = Number(String(did).slice(1));
    if (Number.isFinite(n) && n >= this.nextNum) this.nextNum = n + 1;
    const d = {
      id: did,
      name: String(name || `地区${this.list.length + 1}`).slice(0, 24),
      color: color || DISTRICT_COLORS[this.list.length % DISTRICT_COLORS.length],
      policy: sanitizePolicy(policy),
      foundedMonth: Number.isFinite(Number(foundedMonth)) ? Math.max(0, Math.round(Number(foundedMonth))) : null,
    };
    this.list.push(d);
    this.version++;
    return d;
  }

  update(id, patch) {
    const d = this.get(id);
    if (!d) return null;
    if (patch.name != null) d.name = String(patch.name).slice(0, 24) || d.name;
    if (patch.color) d.color = patch.color;
    if (patch.policy) d.policy = sanitizePolicy({ ...d.policy, ...patch.policy });
    if (patch.foundedMonth !== undefined) {
      d.foundedMonth = Number.isFinite(Number(patch.foundedMonth)) ? Math.max(0, Math.round(Number(patch.foundedMonth))) : null;
    }
    this.version++;
    return d;
  }

  remove(id) {
    const i = this.list.findIndex((d) => d.id === id);
    if (i < 0) return false;
    this.list.splice(i, 1);
    for (const [k, v] of this.cells) if (v === id) this.cells.delete(k);
    this.version++;
    return true;
  }

  // 塗る（id=null で消す）。変化したら直前の値を返す（undefined＝変化なし）
  setCell(gx, gy, id) {
    const k = cellKey(gx, gy);
    const prev = this.cells.get(k) || null;
    if (prev === (id || null)) return undefined;
    if (id && !this.get(id)) return undefined;
    if (id) this.cells.set(k, id); else this.cells.delete(k);
    this.version++;
    return prev;
  }

  idAt(gx, gy) { return this.cells.get(cellKey(gx, gy)) || null; }
  at(gx, gy) { const id = this.idAt(gx, gy); return id ? this.get(id) : null; }
  policyAt(gx, gy) { return this.at(gx, gy)?.policy || EMPTY_POLICY; }
  cellCount(id) { let n = 0; for (const v of this.cells.values()) if (v === id) n++; return n; }

  cellsOf(id) {
    const out = [];
    for (const [k, v] of this.cells) {
      if (v !== id) continue;
      const comma = k.indexOf(',');
      out.push([Number(k.slice(0, comma)), Number(k.slice(comma + 1))]);
    }
    return out;
  }

  centroidLL(id, gridCenterLLFn) {
    let sx = 0, sy = 0, n = 0;
    for (const [k, v] of this.cells) {
      if (v !== id) continue;
      const comma = k.indexOf(',');
      const [lon, lat] = gridCenterLLFn(Number(k.slice(0, comma)), Number(k.slice(comma + 1)));
      sx += lon;
      sy += lat;
      n++;
    }
    return n > 0 ? [sx / n, sy / n] : null;
  }

  serialize() {
    if (!this.list.length) return undefined;
    const byId = new Map(this.list.map((d) => [d.id, []]));
    for (const [k, v] of this.cells) byId.get(v)?.push(k);
    return {
      nextNum: this.nextNum,
      list: this.list.map((d) => ({
        id: d.id,
        name: d.name,
        color: d.color,
        policy: { ...d.policy },
        foundedMonth: d.foundedMonth ?? undefined,
        cells: byId.get(d.id),
      })),
    };
  }

  deserialize(data) {
    this.list = [];
    this.cells.clear();
    this.nextNum = Number(data?.nextNum) || 1;
    for (const d of data?.list || []) {
      if (!d?.id) continue;
      this.add({ id: d.id, name: d.name, color: d.color, policy: d.policy, foundedMonth: d.foundedMonth ?? null });
      for (const k of d.cells || []) if (typeof k === 'string') this.cells.set(k, d.id);
    }
    this.version++;
  }
}

// 地区ごとの統計（人口・従業者・満足度・サービス・地価）
export function districtStats(districts, mesh) {
  const out = new Map(districts.all().map((d) => [d.id, { cells: 0, pop: 0, jobs: 0, happyW: 0, svcW: 0, lvSum: 0, gdp: 0 }]));
  for (const [k, id] of districts.cells) {
    const s = out.get(id);
    if (!s) continue;
    s.cells++;
    const c = mesh.cells.get(k);
    if (!c) continue;
    const jobs = (c.jobs?.commercial || 0) + (c.jobs?.office || 0) + (c.jobs?.industry || 0) + (c.jobs?.agriculture || 0);
    s.pop += c.pop || 0;
    s.jobs += jobs;
    s.happyW += (c.happy || 0) * (c.pop || 0);
    s.svcW += (c.svcCov || 0) * (c.pop || 0);
    s.lvSum += c.landValue || 0;
    s.gdp += c.gdp || 0;
  }
  for (const s of out.values()) {
    s.happy = s.pop > 0 ? s.happyW / s.pop : null;
    s.svc = s.pop > 0 ? s.svcW / s.pop : null;
    s.landValue = s.cells ? s.lvSum / s.cells : 0;
  }
  return out;
}
