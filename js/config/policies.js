// CS2 風の都市政策：ON にすると年間費用がかかる代わりに、交通・土地利用・環境に効果がある
export const POLICIES = [
  {
    id: 'tod', icon: '🏙️', name: '駅前高度利用（TOD）',
    desc: '駅勢圏の住宅・商業・オフィスがより高密度に育ち、地価も上がります。',
    effect: '駅周辺の人口・従業者 +12%・地価 +8%', base: 1e9, perPop: 8000,
  },
  {
    id: 'pass', icon: '🎫', name: '通勤定期割引',
    desc: '鉄道運賃を実質2割引にして利用を促します。利用者は増えますが運賃収入は減ります。',
    effect: '実質運賃 −20%・鉄道の選ばれやすさ ↑・通勤満足度 ↑', base: 0, perPop: 0,
  },
  {
    id: 'parkride', icon: '🅿️', name: 'パーク＆ライド',
    desc: '駅前に駐車場・駐輪場を整備し、駅までのアクセス時間を短縮します。',
    effect: '駅までのアクセス時間 −60%・駅の近さ満足度 ↑', base: 3e8, perPop: 1200,
  },
  {
    id: 'nocar', icon: '🚳', name: 'ノーマイカー推進',
    desc: '自動車利用を抑えて鉄道・徒歩へ誘導します。渋滞は減りますが、商業需要がやや落ちます。',
    effect: '自動車の選ばれやすさ ↓↓・渋滞の不満 ↓・商業需要 −3%', base: 2e8, perPop: 500,
  },
  {
    id: 'green', icon: '🌳', name: '工場緑化義務',
    desc: '工場に緑地を義務付けて公害を抑えます。工業の立地需要は下がります。',
    effect: '公害 −40%・住環境満足度 ↑・工業需要 −8%', base: 0, perPop: 0,
  },
  {
    id: 'power_import', icon: '🔌', name: '電力の域外購入',
    desc: '発電所が足りない分の電力を域外の電力会社から買います。成長は止まりませんが、1MW あたり年 2.6 億円かかります。',
    effect: '電力不足を解消（不足分 × 2.6億円/MW・年）', base: 0, perPop: 0,
  },
];

export const POLICY_IDS = POLICIES.map((p) => p.id);

export function policyCost(p, pop) {
  return Math.round((p.base || 0) + (p.perPop || 0) * Math.max(0, pop || 0));
}

// 列車の編成（両数）：輸送力と車両費のトレードオフ
export const CONSIST_OPTIONS = [
  { v: 0.5, label: '短編成' },
  { v: 1, label: '標準' },
  { v: 1.5, label: '長編成' },
  { v: 2, label: '最長編成' },
];
export const consistLabel = (v) => CONSIST_OPTIONS.find((o) => o.v === v)?.label || `×${v}`;
