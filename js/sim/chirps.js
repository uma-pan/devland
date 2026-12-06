// 住民の声（つぶやき）の生成：街の状態から住民の反応を月次で選ぶ（DOM 非依存）
// 投稿者は架空の一般住民。実在の人物名は使わない

const HANDLES = {
  commuter: ['通勤おつかれ会社員', '朝ラッシュ戦士', '定期券ユーザー', '始発派エンジニア', '終電ギリギリOL'],
  student: ['駅チカ大学生', '自転車通学の高校生', '寝坊しがちな学生'],
  family: ['子育て中のパパ', '郊外暮らしのママ', '三世代同居の長男'],
  shop: ['駅前のパン屋', '商店街の八百屋', '角のカフェ店主'],
  biz: ['オフィス街の課長', 'スタートアップ社長', '営業まわりの新人'],
  factory: ['工場勤務20年', '物流センターの夜勤組'],
  elder: ['年金暮らしの元教師', '散歩好きのおばあちゃん'],
  fan: ['鉄道ファン', '撮り鉄見習い', '時刻表マニア'],
  farmer: ['じゃがいも農家', '酪農家の三代目'],
};
const AVATARS = { commuter: '🧑‍💼', student: '🧑‍🎓', family: '👨‍👩‍👧', shop: '🧑‍🍳', biz: '👔', factory: '👷', elder: '👵', fan: '📷', farmer: '🧑‍🌾' };

const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length) % arr.length];

// 月次で候補を作り、トピックごとのクールダウンを守りながら 0〜2 件を選ぶ
export function generateChirps(game, events = [], { rnd = Math.random, state = null } = {}) {
  const st = state || (game._chirpState ||= { cooldown: {}, seenLines: {} });
  const month = game.monthIndex || 0;
  const s = game.stats || {};
  const sat = game.satisfaction || { overall: 0.6, parts: {} };
  const parts = sat.parts || {};
  const tax = game.policy?.tax || { R: 10, C: 10, O: 10, I: 10 };
  const budget = game.policy?.budget ?? 100;
  const lines = (game.lines || []).filter((l) => l.lineId);
  const graph = game.world?.graph;
  const cands = [];
  const add = (topic, who, text, weight = 1, cooldown = 8) => cands.push({ topic, who, text, weight, cooldown });

  // 称号・実績・警告は即時に話題になる
  for (const ev of events) {
    if (ev.type === 'milestone') add(`ms:${ev.milestone.id}`, 'elder', `うちの街もついに「${ev.milestone.title}」だって！昔は何もなかったのにねえ`, 6, 0);
    if (ev.type === 'achievement' && ev.achievement.id === 'first_rail') add('ach:first_rail', 'fan', '鉄道開業おめでとう！一番列車に乗ってきた🚃', 6, 0);
  }

  // 運行系統
  if (graph && s.pop > 200) {
    let unserved = null;
    for (const n of graph.nodes.values()) {
      if ((n.kind === 'station' || n.kind === 'shinkansen_station') && n.serviceTph === 0) { unserved = n; break; }
    }
    if (unserved) add('unserved', 'commuter', `${unserved.name || '駅'}、駅はあるのに電車が1本も来ないんだけど…？`, 3);
  }
  for (const l of lines) {
    if (!st.seenLines[l.lineId]) {
      st.seenLines[l.lineId] = month;
      if (month > 0) add(`new:${l.lineId}`, 'fan', `新しい${l.name}、さっそく乗ってきた！${l.tph >= 10 ? '本数多くて便利' : 'ラインカラーがいい感じ'}`, 4, 0);
      continue;
    }
    if (!l.valid) add(`broken:${l.lineId}`, 'commuter', `${l.name}が途中で線路が切れてて運休してる…`, 3);
    else if (l.overTph) add(`over:${l.lineId}`, 'fan', `${l.name}、線路の容量に対してダイヤ詰め込みすぎじゃない？遅延の予感`, 2);
    else if (l.maxCong > 1.25) add(`full:${l.lineId}`, 'commuter', `${l.name}の朝ラッシュ、満員で2本見送った😩 もっと本数増やして！`, 3);
    else if (l.tph >= 12 && l.riders > 2000) add(`freq:${l.lineId}`, 'student', `${l.name}は時刻表見なくても来るから最高`, 1, 18);
    else if (l.tph <= 2 && l.riders > 500) add(`rare:${l.lineId}`, 'student', `${l.name}、1本逃すと${Math.round(60 / l.tph)}分待ち…`, 2);
    if (l.fare >= 1.5) add(`fare:${l.lineId}`, 'family', `${l.name}の運賃高すぎ。家族で乗ると車の方が安い…`, 2, 12);
    else if (l.fare <= 0.8 && l.riders > 1000) add(`cheap:${l.lineId}`, 'elder', `${l.name}は運賃が安くて助かるよ`, 1, 18);
    if (l.profit > 1e9 && l.riders > 5000) add(`profit:${l.lineId}`, 'biz', `${l.name}、毎日混んでるし相当もうかってそう`, 1, 24);
  }

  // 交通・環境・サービス
  if ((parts.traffic ?? 1) < 0.45 && s.pop > 1000) add('traffic', 'commuter', '幹線道路の渋滞ひどすぎ。鉄道を通すか道路を広げてほしい🚗💦', 2);
  if ((parts.environment ?? 1) < 0.55 && s.pop > 1000) add('pollution', 'family', '工場の近くだと洗濯物が外に干せない…住宅地と離してほしい', 2);
  if ((parts.services ?? 1) < 0.35 && s.pop > 3000) add('services', 'family', '近くに病院も公園もないのがつらい', 1);
  if ((parts.commute ?? 0) > 0.85 && s.pop > 3000) add('commute_good', 'biz', '駅から会社まで近くて通勤ラク。この街に引っ越して正解', 1, 18);

  // 税率・予算
  if (tax.R >= 15) add('taxR_hi', 'family', `住民税${tax.R}%って…引っ越しも考えちゃう`, 2, 10);
  else if (tax.R <= 6) add('taxR_lo', 'family', '住民税が安いから住みやすい！', 1, 18);
  if (tax.C >= 15) add('taxC_hi', 'shop', '商業の税金が高くて店を広げられない', 1, 12);
  if (tax.I >= 15) add('taxI_hi', 'factory', '工業の税が上がって工場の増設が延期になった', 1, 12);
  if (tax.O <= 6) add('taxO_lo', 'biz', 'オフィス税が安いからここに本社を移すことにした', 1, 18);
  if (budget >= 125) add('budget_hi', 'elder', '公共サービスが充実してて安心して暮らせる', 1, 18);
  else if (budget <= 75) add('budget_lo', 'family', '役所の窓口が減ってずっと待たされた…予算削りすぎでは', 2, 12);

  // 需要・財政・満足度
  const d = s.demand || {};
  if ((d.R ?? 0) > 0.6) add('demandR', 'family', '家を探してるけど空きがない！住宅地をもっと増やして', 1, 12);
  if ((d.C ?? 0) > 0.6) add('demandC', 'shop', '駅前にお店を出したいのに場所がない', 1, 12);
  if ((d.I ?? 0) > 0.6) add('demandI', 'factory', '工場用地が足りないって社長が言ってた', 1, 12);
  if (game.money < 0) add('broke', 'elder', '市の財政、赤字って本当？大丈夫なの…', 3, 6);
  if (sat.overall >= 0.8 && s.pop > 2000) add('happy', 'elder', 'この街、本当に住みやすくなったねえ😊', 1, 24);
  if (sat.overall < 0.45 && s.pop > 2000) add('unhappy', 'commuter', '正直この街、住みにくい。改善してほしいことだらけ', 2, 10);
  if (s.pop > 300 && (s.agriCells || 0) > 0 && rnd() < 0.1) add('farm', 'farmer', '今年の作物は出来がいい。駅ができて出荷も楽になった', 1, 24);

  // クールダウン中を除外し、重み付きで選択
  const ok = cands.filter((c) => !(st.cooldown[c.topic] > month));
  const out = [];
  const max = ok.some((c) => c.cooldown === 0) ? 2 : (rnd() < 0.55 ? 1 : 0);
  const pool = [...ok];
  while (out.length < max && pool.length) {
    let tw = 0;
    for (const c of pool) tw += c.weight;
    let r = rnd() * tw;
    let idx = 0;
    for (; idx < pool.length - 1; idx++) { r -= pool[idx].weight; if (r <= 0) break; }
    const c = pool.splice(idx, 1)[0];
    st.cooldown[c.topic] = month + (c.cooldown || 0);
    out.push({
      month,
      topic: c.topic,
      handle: pick(HANDLES[c.who] || HANDLES.commuter, rnd),
      avatar: AVATARS[c.who] || '🙂',
      text: c.text,
      likes: Math.round(5 + rnd() * Math.min(5000, (s.pop || 0) / 40)),
    });
  }
  return out;
}
