// 住民の声（つぶやき）の生成：街の状態から住民の反応を月次で選ぶ（DOM 非依存）
// 投稿者は架空の一般住民。実在の人物名は使わない

const ROLES = {
  commuter: ['会社員', '通勤民', '定期券ユーザー', 'サラリーマン', 'OL', '営業マン', 'エンジニア', '看護師', '公務員'],
  student: ['大学生', '高校生', '受験生', '新入生', '院生', '専門学生'],
  family: ['パパ', 'ママ', '子育て世帯', '共働き夫婦', '主婦', '新婚さん'],
  shop: ['パン屋', '八百屋', 'カフェ店主', 'ラーメン屋', '花屋', '古本屋', '居酒屋の大将', 'コンビニ店長'],
  biz: ['課長', '社長', '新人', '部長', 'フリーランス', '起業家', 'コンサル'],
  factory: ['工場勤務', '夜勤組', 'フォークリフト乗り', 'トラック運転手', '現場監督'],
  elder: ['おばあちゃん', 'おじいちゃん', '元教師', '年金暮らし', '町内会長', '散歩好き'],
  fan: ['鉄道ファン', '撮り鉄', '時刻表マニア', '乗り鉄', '駅メモ勢', '車両オタク'],
  farmer: ['農家', '酪農家', '漁師', '果樹園主', '養蜂家'],
  kid: ['小学生', 'キッズ', 'ちびっこ'],
};
const PLACES = ['駅前の', '郊外の', '北口の', '南口の', '川沿いの', '坂の上の', '港町の', '新興住宅地の', '団地の', '商店街の', '線路沿いの', '丘の上の', '', '', ''];
const TAILS = ['', '', '', '_official', '2号', '🍀', '☕', '📷', '🐈', '_note', '（本人）'];
const AVATARS = {
  commuter: ['🧑‍💼', '👩‍💼', '🧑‍💻', '👨‍⚕️'], student: ['🧑‍🎓', '👩‍🎓', '🎒'], family: ['👨‍👩‍👧', '👩‍👦', '🧑‍🍼'],
  shop: ['🧑‍🍳', '🥖', '☕', '🍜'], biz: ['👔', '💼', '🧑‍💼'], factory: ['👷', '🚚', '🏭'],
  elder: ['👵', '👴', '🧓'], fan: ['📷', '🚃', '🚄'], farmer: ['🧑‍🌾', '🐄', '🎣'], kid: ['🧒', '👦', '👧'],
};

const pick = (arr, rnd) => arr[Math.floor(rnd() * arr.length) % arr.length];

function makeHandle(who, rnd) {
  return `${pick(PLACES, rnd)}${pick(ROLES[who] || ROLES.commuter, rnd)}${pick(TAILS, rnd)}`;
}

const SEASON = (m) => {
  const mm = m % 12; // 0 = 1月
  if (mm === 11 || mm <= 1) return 'winter';
  if (mm <= 4) return 'spring';
  if (mm <= 7) return 'summer';
  return 'autumn';
};

// 季節の雑談（いつでも候補になる賑やかし）
const SEASONAL = {
  winter: [
    ['family', '朝から雪かき2時間…腰がやばい'], ['commuter', '路面ツルツル。今日は歩いて駅まで行くのが命がけ'],
    ['kid', '雪だるま3つ作った！⛄'], ['elder', 'ストーブの前から一歩も動けないねえ'], ['shop', '寒い日は肉まんが飛ぶように売れる'],
    ['commuter', '電車は雪でも動くから助かる。道路は大渋滞'], ['student', '吹雪で休校にならないかな〜'], ['fan', '雪の中を走る列車、絵になりすぎる📷'],
  ],
  spring: [
    ['student', '新生活スタート！一人暮らし始めました'], ['family', '公園の桜が満開🌸 お弁当持ってきた'], ['commuter', '新年度で電車が混んでる。新人さんがんばれ'],
    ['elder', '雪がとけて散歩が気持ちいい季節になったね'], ['shop', '春の新メニュー始めました！'], ['farmer', '畑の準備が始まった。今年もやるぞ'],
    ['biz', '新卒が入ってきてオフィスが賑やか'], ['kid', 'ランドセル買ってもらった！'],
  ],
  summer: [
    ['family', '北海道なのに今日30度超えてない？'], ['shop', 'ソフトクリームが売り切れました🍦'], ['student', '夏休み、電車で隣町まで遊びに行く'],
    ['elder', '夕方の風が気持ちいい。ビールがうまい🍺'], ['fan', '夏ダイヤで臨時列車増えてほしいなあ'], ['kid', '虫取りでカブトムシ見つけた！'],
    ['commuter', '冷房の効いた電車が天国'], ['farmer', 'とうもろこしが甘く育ってる🌽'],
  ],
  autumn: [
    ['farmer', 'じゃがいもの収穫最盛期。今年は豊作！🥔'], ['family', '紅葉を見に家族でドライブ🍁'], ['shop', '新米入荷しました🍚'],
    ['elder', '日が短くなったねえ。もう冬の支度だ'], ['student', '学園祭の準備で毎日終電'], ['commuter', '朝晩冷えてきた。そろそろタイヤ交換か'],
    ['kid', '落ち葉のプールで遊んだ'], ['fan', '紅葉と列車の組み合わせ撮りに行く📷'],
  ],
};

// 日常の雑談（季節を問わない）
const DAILY = [
  ['shop', '今日は常連さんがたくさん来てくれた。ありがたい'], ['commuter', '会議が3連続…帰りたい'], ['student', 'テスト前なのに部屋の掃除が捗る'],
  ['family', '子どもが「電車の運転士になる」って言い出した'], ['elder', '孫が遊びに来た。駅まで迎えに行ったよ'], ['biz', '新しい取引先が決まった！🎉'],
  ['kid', '今日の給食カレーだった'], ['factory', '夜勤明けのラーメンが沁みる'], ['fan', '今日も運転本数を数えてたら1日終わった'],
  ['shop', '近所に新しいお店ができて、ちょっと焦ってる'], ['commuter', '電車で座れた日は1日いいことある気がする'], ['family', '休日は家族で公園。この街は子育てしやすい'],
];

// 運行・交通に関するバリエーション
const T = {
  unserved: [
    (n) => `${n}、駅はあるのに電車が1本も来ないんだけど…？`,
    (n) => `${n}の駅舎ピカピカなのに列車ゼロ。ただの待合室になってる`,
    (n) => `${n}の時刻表、真っ白で草`,
  ],
  full: [
    (l) => `${l}の朝ラッシュ、満員で2本見送った😩 もっと本数増やして！`,
    (l) => `${l}、ドアが閉まらないレベルで混んでる`,
    (l) => `${l}で押しつぶされてカバンが平らになった`,
    (l) => `${l}の混雑、そろそろ増発してくれないと死人が出る`,
  ],
  freq: [
    (l) => `${l}は時刻表見なくても来るから最高`,
    (l) => `${l}、待ってる間にもう次の電車が見えてる`,
    (l) => `${l}の本数多すぎて逆に乗り遅れる気がしない`,
  ],
  rare: [
    (l, w) => `${l}、1本逃すと${w}分待ち…`,
    (l, w) => `${l}の待ち時間${w}分で文庫本1冊読める`,
    (l) => `${l}、本数少なすぎて結局車で行った`,
  ],
  fareHi: [
    (l) => `${l}の運賃高すぎ。家族で乗ると車の方が安い…`,
    (l) => `${l}、ひと駅で財布が軽くなる`,
    (l) => `${l}の運賃見て二度見した`,
  ],
  fareLo: [
    (l) => `${l}は運賃が安くて助かるよ`,
    (l) => `${l}安すぎて採算とれてるのか心配になる`,
  ],
  profit: [
    (l) => `${l}、毎日混んでるし相当もうかってそう`,
    (l) => `${l}の車内広告がどんどん増えてる。儲かってるな`,
  ],
  newLine: [
    (l) => `新しい${l}、さっそく乗ってきた！`,
    (l) => `${l}開業おめでとう🎉 ラインカラーいいね`,
    (l) => `${l}のおかげで通勤が20分短くなった！`,
    (l) => `${l}の一番列車、ホームが人でいっぱいだった📷`,
  ],
  broken: [(l) => `${l}が途中で線路が切れてて運休してる…`, (l) => `${l}、いつまで運休なの？`],
  over: [(l) => `${l}、線路の容量に対してダイヤ詰め込みすぎじゃない？遅延の予感`, (l) => `${l}、毎日5分遅れ。複線化してくれ`],
  traffic: [
    () => '幹線道路の渋滞ひどすぎ。鉄道を通すか道路を広げてほしい🚗💦',
    () => '車で10分の距離に40分かかった。この街の道路どうなってるの',
    () => 'カーナビが「この先渋滞」しか言わない',
  ],
  pollution: [() => '工場の近くだと洗濯物が外に干せない…住宅地と離してほしい', () => '窓開けると工場のにおいがする。引っ越そうかな', () => '子どもの咳が心配。家の近くに工場はちょっと…'],
  services: [() => '近くに病院も公園もないのがつらい', () => '子どもを遊ばせる公園がほしい', () => '大きい病院まで電車で40分はきつい'],
  commuteGood: [() => '駅から会社まで近くて通勤ラク。この街に引っ越して正解', () => '通勤時間が短くなって趣味の時間が増えた', () => 'ドアtoドア15分。都会より快適かも'],
};

// 特別建物ごとの話題
const BUILDING_T = {
  stadium: [(n) => `${n}で試合観てきた！応援で声枯れた📣`, (n) => `${n}帰りの電車が満員。それだけ盛り上がった証拠`],
  university: [(n) => `${n}のキャンパス広すぎて迷子`, (n) => `${n}の学食が安くてうまい`],
  hospital: [(n) => `${n}が近くにあるのは本当に安心`, (n) => `${n}の看護師さん優しかった`],
  park: [(n) => `${n}で朝ラン。空気がおいしい`, (n) => `${n}の芝生でピクニック🧺`],
  mall: [(n) => `${n}で一日中買い物してた🛍️`, (n) => `${n}の駐車場、休日は満車`],
  ferris_park: [(n) => `${n}の観覧車から街が一望できた🎡`],
  concert_hall: [(n) => `${n}のコンサート最高だった🎻`],
  landmark_tower: [(n) => `${n}の展望台から港まで見えた`, (n) => `${n}、夜のライトアップがきれい`],
  tv_tower: [(n) => `${n}がこの街のシンボルになってきたね`],
  botanical_garden: [(n) => `${n}の温室で南国気分🌴`],
  shrine_castle: [(n) => `${n}でおみくじ大吉！`],
  resort_hotel: [(n) => `${n}に泊まってきた。温泉最高♨️`],
  power_plant: [(n) => `${n}のおかげで電気代が安定してるらしい`],
  logistics: [(n) => `${n}ができてから通販が翌日に届く📦`],
  datacenter: [(n) => `${n}、何してるのかよくわからないけど大事らしい`],
  semiconductor_fab: [(n) => `${n}の求人がすごい。街に人が増えてる`],
  city_hall: [(n) => `${n}の窓口、思ったより早く終わった`],
};

function stationName(n) { return n?.name || '駅'; }

// 月次で候補を作り、トピックごとのクールダウンを守りながら 0〜2 件を選ぶ
export function generateChirps(game, events = [], { rnd = Math.random, state = null } = {}) {
  const st = state || (game._chirpState ||= { cooldown: {}, seenLines: {} });
  if (!st.cooldown) st.cooldown = {};
  if (!st.seenLines) st.seenLines = {};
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
  const v = (arr, ...args) => pick(arr, rnd)(...args);

  // 称号・実績は即時に話題になる
  for (const ev of events) {
    if (ev.type === 'milestone') {
      add(`ms:${ev.milestone.id}`, 'elder', pick([
        `うちの街もついに「${ev.milestone.title}」だって！昔は何もなかったのにねえ`,
        `祝・${ev.milestone.title}昇格🎉 駅前で記念セールやるよ！`,
        `${ev.milestone.title}になったらしい。実感ないけど人は増えた気がする`,
      ], rnd), 6, 0);
    }
    if (ev.type === 'achievement') {
      const a = ev.achievement;
      if (a.id === 'first_rail') add('ach:first_rail', 'fan', pick(['鉄道開業おめでとう！一番列車に乗ってきた🚃', 'ついにこの街にも鉄道が！レールの匂いがする', '開業初日、入場券だけ買いに来た📷'], rnd), 6, 0);
      else add(`ach:${a.id}`, 'biz', `ニュースで見た、「${a.title}」だって。この街やるじゃん`, 3, 0);
    }
  }

  // 運行系統
  if (graph && s.pop > 200) {
    const unserved = [...graph.nodes.values()].filter((n) => (n.kind === 'station' || n.kind === 'shinkansen_station') && n.serviceTph === 0);
    if (unserved.length) add('unserved', pick(['commuter', 'student', 'elder'], rnd), v(T.unserved, stationName(pick(unserved, rnd))), 3);
  }
  for (const l of lines) {
    if (!st.seenLines[l.lineId]) {
      st.seenLines[l.lineId] = month;
      if (month > 0) add(`new:${l.lineId}`, pick(['fan', 'commuter', 'student'], rnd), v(T.newLine, l.name), 4, 0);
      continue;
    }
    if (!l.valid) add(`broken:${l.lineId}`, 'commuter', v(T.broken, l.name), 3);
    else if (l.overTph) add(`over:${l.lineId}`, 'fan', v(T.over, l.name), 2);
    else if (l.maxCong > 1.25) add(`full:${l.lineId}`, pick(['commuter', 'student'], rnd), v(T.full, l.name), 3);
    else if (l.tph >= 12 && l.riders > 2000) add(`freq:${l.lineId}`, pick(['student', 'commuter'], rnd), v(T.freq, l.name), 1, 18);
    else if (l.tph <= 2 && l.riders > 500) add(`rare:${l.lineId}`, 'student', v(T.rare, l.name, Math.round(60 / l.tph)), 2);
    if (l.fare >= 1.5) add(`fare:${l.lineId}`, 'family', v(T.fareHi, l.name), 2, 12);
    else if (l.fare <= 0.8 && l.riders > 1000) add(`cheap:${l.lineId}`, 'elder', v(T.fareLo, l.name), 1, 18);
    if (l.profit > 1e9 && l.riders > 5000) add(`profit:${l.lineId}`, 'biz', v(T.profit, l.name), 1, 24);
  }
  // 混雑する駅
  if (graph) {
    let busy = null;
    for (const n of graph.nodes.values()) if (n.kind === 'station' && (n.congestion || 0) > 0.95 && (!busy || n.congestion > busy.congestion)) busy = n;
    if (busy) add(`busyst:${busy.id}`, 'commuter', pick([`${busy.name}の改札、朝は行列。駅を広げて！`, `${busy.name}のホームから人があふれそう`], rnd), 2, 10);
  }

  // 交通・環境・サービス
  if ((parts.traffic ?? 1) < 0.45 && s.pop > 1000) {
    add('traffic', pick(['commuter', 'family'], rnd), v(T.traffic), 2);
    add('traffic_truck', 'factory', pick(['渋滞でトラックが全然進まない。配達が遅れる…', '物流は道路が命。バイパスがほしい', '荷待ちで2時間ロス。道路なんとかして'], rnd), 1, 12);
  }
  if ((parts.environment ?? 1) < 0.55 && s.pop > 1000) add('pollution', 'family', v(T.pollution), 2);
  if ((parts.services ?? 1) < 0.35 && s.pop > 3000) add('services', 'family', v(T.services), 1);
  if ((parts.commute ?? 0) > 0.85 && s.pop > 3000) add('commute_good', 'biz', v(T.commuteGood), 1, 18);

  // 特別建物
  const blds = game.world?.buildings?.all?.() || [];
  if (blds.length && s.pop > 500) {
    const b = pick(blds, rnd);
    const tpl = BUILDING_T[b.kind];
    add(`bld:${b.id}`, pick(['family', 'student', 'elder', 'commuter'], rnd), tpl ? v(tpl, b.name) : `${b.name}に行ってきた。街にこういう場所があるのはいいね`, 1, 14);
  }

  // 税率・予算
  if (tax.R >= 15) add('taxR_hi', 'family', pick([`住民税${tax.R}%って…引っ越しも考えちゃう`, `給与明細見て震えた。住民税高すぎ`, `住民税${tax.R}%、隣町に住んだ方が得では？`], rnd), 2, 10);
  else if (tax.R <= 6) add('taxR_lo', 'family', pick(['住民税が安いから住みやすい！', '税金安いって聞いて引っ越してきました'], rnd), 1, 18);
  if (tax.C >= 15) add('taxC_hi', 'shop', pick(['商業の税金が高くて店を広げられない', '税金で利益が消える…値上げするしかないか'], rnd), 1, 12);
  if (tax.I >= 15) add('taxI_hi', 'factory', pick(['工業の税が上がって工場の増設が延期になった', '本社が「税の安い街に移転」って言い出した'], rnd), 1, 12);
  if (tax.O <= 6) add('taxO_lo', 'biz', pick(['オフィス税が安いからここに本社を移すことにした', 'この街、法人税安くてスタートアップに優しい'], rnd), 1, 18);
  if (budget >= 125) add('budget_hi', 'elder', pick(['公共サービスが充実してて安心して暮らせる', '除雪車がすぐ来てくれる。税金の使い道として満足'], rnd), 1, 18);
  else if (budget <= 75) add('budget_lo', 'family', pick(['役所の窓口が減ってずっと待たされた…予算削りすぎでは', '図書館の開館時間が短くなった。悲しい', '除雪が全然来ない！予算どうなってるの'], rnd), 2, 12);

  // 都市政策への反応
  const pf = game.policy?.flags || {};
  if (pf.pass) add('pol_pass', pick(['commuter', 'student'], rnd), pick(['通勤定期が安くなった！電車通勤に切り替えます', '定期割引ありがたい。浮いたお金でランチ豪華にする'], rnd), 1, 18);
  if (pf.tod) add('pol_tod', pick(['biz', 'elder'], rnd), pick(['駅前にタワマンが建ち始めた。景色が変わっていく', '駅から徒歩1分のマンション、即完売らしい'], rnd), 1, 18);
  if (pf.parkride) add('pol_pr', 'family', pick(['駅前の駐車場に停めて電車で都心へ。これ楽ちん', '駐輪場が広くなって駅まで自転車で行けるようになった'], rnd), 1, 18);
  if (pf.nocar) add('pol_nocar', pick(['commuter', 'shop'], rnd), pick(['車通勤やめて電車にした。意外と快適', 'ノーマイカーって言われても、車じゃないと買い物できないよ…', 'お客さんの車が減って売上がちょっと落ちた'], rnd), 1, 14);
  if (pf.green) add('pol_green', pick(['factory', 'family'], rnd), pick(['工場の周りに緑が増えて、昼休みの散歩が気持ちいい', '緑化のおかげで空気がきれいになった気がする'], rnd), 1, 18);
  for (const l of lines) {
    if ((l.consist || 1) <= 0.5 && l.maxCong > 1.0) add(`short:${l.lineId}`, 'commuter', `${l.name}、編成が短すぎてホームの端まで走らされる`, 2, 12);
    if ((l.consist || 1) >= 2 && l.maxCong < 0.3 && l.riders > 0) add(`long:${l.lineId}`, 'fan', `${l.name}の長編成、昼間はガラガラで貸切状態`, 1, 18);
    if (l.express && l.passed > 0) {
      const tl = game.world.transit?.get(l.lineId);
      const pid = tl?.route?.passed?.[0];
      const pn = pid ? game.world.graph.getNode(pid)?.name : null;
      if (pn) add(`exp:${l.lineId}`, pick(['commuter', 'family', 'fan'], rnd), pick([`${l.name}、${pn}を通過するのやめてほしい…目の前を素通りしていく`, `${l.name}速い！${Math.round(l.timeMin)}分で着いた`, `${pn}にも快速止めてください（切実）`, `${l.name}の通過シーン、迫力あって撮り鉄的には最高`], rnd), 1, 14);
    }
  }

  // 需要・財政・満足度・成長
  const d = s.demand || {};
  if ((d.R ?? 0) > 0.6) add('demandR', 'family', pick(['家を探してるけど空きがない！住宅地をもっと増やして', '内見10件行って全部埋まってた', '家賃がどんどん上がってる…'], rnd), 1, 12);
  if ((d.C ?? 0) > 0.6) add('demandC', 'shop', pick(['駅前にお店を出したいのに場所がない', '2号店出したいけど空きテナントゼロ'], rnd), 1, 12);
  if ((d.O ?? 0) > 0.6) add('demandO', 'biz', pick(['社員が増えてオフィスが手狭。どこか空いてない？', 'オフィス街、どこも満室らしい'], rnd), 1, 12);
  if ((d.I ?? 0) > 0.6) add('demandI', 'factory', pick(['工場用地が足りないって社長が言ってた', '倉庫を建てたいのに土地がない'], rnd), 1, 12);
  if (game.money < 0) add('broke', 'elder', pick(['市の財政、赤字って本当？大丈夫なの…', 'ニュースで「財政難」って言ってた。心配', '役所が電気代節約してて庁舎が暗い'], rnd), 3, 6);
  if (sat.overall >= 0.8 && s.pop > 2000) add('happy', 'elder', pick(['この街、本当に住みやすくなったねえ😊', '住めば都って言うけど、ここは本当に都', 'この街に生まれてよかった'], rnd), 1, 24);
  if (sat.overall < 0.45 && s.pop > 2000) add('unhappy', 'commuter', pick(['正直この街、住みにくい。改善してほしいことだらけ', '引っ越し先探し始めた', '市長に言いたいことが山ほどある'], rnd), 2, 10);
  const hist = game.history || [];
  const prev = hist.length >= 13 ? hist[hist.length - 13]?.pop : null;
  if (prev && s.pop > prev * 1.25 && s.pop > 3000) add('boom', 'shop', pick(['最近お客さんが急に増えた。街が大きくなってる！', 'どこを見ても工事中。この街、伸びてるなあ', '知らない顔が増えた。転入ラッシュかな'], rnd), 1, 12);
  if ((s.agriCells || 0) > 0 && s.pop > 300) add('farm', 'farmer', pick(['今年の作物は出来がいい。駅ができて出荷も楽になった', '朝どれ野菜を駅前の直売所に並べてきた', '牛の出産ラッシュで寝不足🐄'], rnd), 1, 20);

  // 賑やかし（季節・日常）は人がいれば常に候補
  if (s.pop > 100) {
    const [sw, stxt] = pick(SEASONAL[SEASON(month)], rnd);
    add(`season:${stxt}`, sw, stxt, 1.2, 30);
    const [dw, dtxt] = pick(DAILY, rnd);
    add(`daily:${dtxt}`, dw, dtxt, 0.8, 30);
  }

  // クールダウン中を除外し、重み付きで選択
  const ok = cands.filter((c) => !(st.cooldown[c.topic] > month));
  const out = [];
  const max = ok.some((c) => c.cooldown === 0) ? 2 : (rnd() < 0.7 ? 1 : (rnd() < 0.5 ? 2 : 0));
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
      handle: makeHandle(c.who, rnd),
      avatar: pick(AVATARS[c.who] || ['🙂'], rnd),
      text: c.text,
      likes: Math.round(3 + rnd() * Math.min(5000, 20 + (s.pop || 0) / 40)),
    });
  }
  return out;
}
