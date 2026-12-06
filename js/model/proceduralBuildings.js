// 用途地域ごとのプロシージャル 2.5D 建築バリエーション生成（沿道・グリッド共通）
// 建築シルエット（基壇＋セットバック・L字・ツイン・塔屋・切妻風屋根段差・工場サイロ/煙突）と
// 用途別カラーパレットを組み合わせて、均一にならない日本的な都市景観を生成する

export const BLD_PAL = {
  O_HIGH:  ['#c4d4e6', '#b0c5dc', '#d4e0ee', '#eef1f6', '#e2e6ef', '#9caabf', '#b6c1d0', '#e8dfd2'],
  C_HIGH:  ['#ede1d1', '#e3d0ba', '#dfb59f', '#d5c1ad', '#d3dce6', '#f2eee7', '#d4dfd8', '#d9d4cc'],
  R_HIGH:  ['#f2efe8', '#ebe2d3', '#dfd1be', '#d8b7a4', '#dadfe6', '#cfdbe5', '#d5ded9'],
  C_LOW:   ['#f2ede2', '#e7dac6', '#dfd0bb', '#d7dfe7', '#e5c6b5', '#eceae4'],
  R_LOW:   ['#f4f1ea', '#ebe5d9', '#e5dfd2', '#edf0f3', '#e4ddd1', '#f1e9de'],
  I_LIGHT: ['#bcc8d6', '#cfd7e2', '#c3ccd7', '#e8e3d9', '#dcd5c9', '#b5c2ce'],
  I_HEAVY: ['#b3bfce', '#a4b1c1', '#c6cfd9', '#9ba8b8', '#bcc5d1'],
  A:       ['#f0ece2', '#e6dfd0', '#edf2f5'],
};

const ROOF_PAL = {
  R_LOW:   ['#768292', '#9b745d', '#6d8473', '#5c6d82', '#b57a63', '#8c857c'],
  C_LOW:   ['#7d8a9a', '#a37760', '#697a8c', '#90887e'],
  O_CROWN: ['#dce7f4', '#c9d8eb', '#f4f7fb', '#b8cbe0', '#e8e2d6'],
  C_TOP:   ['#c97b63', '#7f93a8', '#b8946e', '#6f857c', '#9a8c9e'],
  I_ROOF:  ['#8899ad', '#77879b', '#98a6b6', '#7d9289'],
  A_ROOF:  ['#8b6f5c', '#6c7986', '#74876e'],
};

function pick(arr, r) {
  return arr[Math.min(arr.length - 1, Math.floor(r * arr.length))];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// 1区画（中心 0,0・半幅 hw・半奥行 hd）に用途別のバリエーション豊かな 2.5D 建物を出力する
// emitBox(ox, oy, bhw, bhd, heightM, baseM, color)
export function emitProceduralBuilding({
  zone,
  hw,
  hd,
  dev,
  localGrow,
  lvScale,
  maxH,
  rType,
  rH,
  rSpike,
  rCol,
  rAcc,
  emitBox,
}) {
  const pal = BLD_PAL[zone] || BLD_PAL.R_LOW;
  const col = pick(pal, rCol);

  // ---------- 商業地域 (O_HIGH)：超高層タワー・ツイン・階段セットバック・L字 ----------
  if (zone === 'O_HIGH') {
    // メリハリのあるスカイライン分布（低層店舗〜超高層ランドマークまで混在）
    let mult;
    if (rSpike > 0.84) mult = 1.25 + rH * 0.35;      // 突出超高層
    else if (rSpike > 0.45) mult = 0.78 + rH * 0.42; // 標準高層ビル
    else mult = 0.38 + rH * 0.42;                    // 谷間の中層ビル
    const totalH = clamp((24 + 185 * localGrow * lvScale) * mult, 12, maxH);
    const crownCol = pick(ROOF_PAL.O_CROWN, rAcc);

    if (rType >= 0.84) {
      // 4. L字型オフィス複合（成長しても1階2翼の足元座標は固定）
      const wingH = clamp(totalH * 0.52, 10, maxH);
      emitBox(-hw * 0.22, 0, hw * 0.74, hd * 0.82, totalH, 0, crownCol);
      emitBox(hw * 0.38, -hd * 0.14, hw * 0.56, hd * 0.66, wingH, 0, col);
      return;
    }

    if (totalH >= 75 && hw > 0.009 && hd > 0.008) {
      if (rType < 0.36) {
        // 1. 商業基壇＋セットバック超高層＋屋上クラウン
        const podH = clamp(totalH * (0.16 + rAcc * 0.1), 12, 30);
        const mainH = totalH - Math.min(10, totalH * 0.08);
        emitBox(0, 0, hw, hd, podH, 0, col);
        emitBox(0, 0, hw * 0.72, hd * 0.72, mainH, podH, crownCol);
        if (totalH >= 110) {
          emitBox(0, 0, hw * 0.46, hd * 0.46, totalH, mainH, col);
        }
      } else if (rType < 0.64) {
        // 2. 階段状テラスセットバック（片側寄せ積層）
        const dir = rAcc < 0.5 ? 1 : -1;
        const h1 = totalH * 0.36;
        const h2 = totalH * 0.72;
        emitBox(0, 0, hw, hd, h1, 0, col);
        emitBox(dir * hw * 0.18, 0, hw * 0.78, hd * 0.84, h2, h1, crownCol);
        emitBox(dir * hw * 0.32, 0, hw * 0.54, hd * 0.64, totalH, h2, col);
      } else {
        // 3. ツインタワー複合ビル（共通基壇＋高さ違いの2棟）
        const podH = clamp(totalH * 0.2, 10, 26);
        const hA = totalH;
        const hB = clamp(totalH * (0.64 + rH * 0.22), podH + 10, maxH);
        emitBox(0, 0, hw, hd, podH, 0, col);
        emitBox(-hw * 0.46, 0, hw * 0.42, hd * 0.74, hA, podH, crownCol);
        emitBox(hw * 0.46, 0, hw * 0.40, hd * 0.70, hB, podH, crownCol);
      }
      return;
    }

    // 中層オフィス・ペンシルビル（1階足元は常に hw, hd で固定し、成長で屋上塔屋や上層タワーへ発展）
    if (rType < 0.48 && totalH >= 20) {
      const mainH = totalH - 3.5;
      emitBox(0, 0, hw, hd, mainH, 0, col);
      emitBox((rAcc - 0.5) * hw * 0.35, 0, hw * 0.38, hd * 0.42, totalH, mainH, crownCol);
    } else {
      emitBox(0, 0, hw, hd, totalH, 0, col);
    }
    return;
  }

  // ---------- 近隣商業地域 (C_HIGH)：駅前ビル・商業基壇・L字・雑居ビル ----------
  if (zone === 'C_HIGH') {
    const mult = rSpike > 0.8 ? (1.18 + rH * 0.32) : rSpike > 0.35 ? (0.7 + rH * 0.45) : (0.42 + rH * 0.34);
    const totalH = clamp((15 + 66 * localGrow * lvScale) * mult, 9, maxH);
    const topCol = pick(ROOF_PAL.C_TOP, rAcc);

    if (rType < 0.34) {
      // 店舗基壇＋セットバック上階
      if (totalH >= 24) {
        const podH = clamp(totalH * 0.3, 8, 16);
        emitBox(0, 0, hw, hd, podH, 0, col);
        emitBox(0, 0, hw * 0.74, hd * 0.76, totalH, podH, pick(pal, (rCol + 0.37) % 1));
      } else {
        emitBox(0, 0, hw, hd, totalH, 0, col);
      }
    } else if (rType < 0.62) {
      // L字型商業ビル（主棟＋低い店舗翼、足元固定）
      const side = rAcc < 0.5 ? 1 : -1;
      const wingH = clamp(totalH * 0.48, 6.5, maxH);
      emitBox(-side * hw * 0.24, 0, hw * 0.7, hd * 0.88, totalH, 0, col);
      emitBox(side * hw * 0.42, hd * 0.16, hw * 0.48, hd * 0.62, wingH, 0, pick(pal, (rCol + 0.5) % 1));
    } else if (rType < 0.84) {
      // 屋上ペントハウス/看板塔付き雑居ビル
      if (totalH >= 18) {
        const mainH = totalH - 3.2;
        emitBox(0, 0, hw * 0.92, hd * 0.92, mainH, 0, col);
        emitBox((rAcc - 0.5) * hw * 0.4, (rCol - 0.5) * hd * 0.25, hw * 0.36, hd * 0.36, totalH, mainH, topCol);
      } else {
        emitBox(0, 0, hw * 0.92, hd * 0.92, totalH, 0, col);
      }
    } else {
      // 幅広商業棟（ショッピング施設風）
      emitBox(0, 0, hw, hd, Math.min(totalH, 26), 0, col);
    }
    return;
  }

  // ---------- 中高層住居専用地域 (R_HIGH)：板状マンション・L字・テラス型 ----------
  if (zone === 'R_HIGH') {
    const mult = rSpike > 0.78 ? (1.1 + rH * 0.28) : rSpike > 0.3 ? (0.68 + rH * 0.4) : (0.45 + rH * 0.28);
    const totalH = clamp((11 + 32 * localGrow * lvScale) * mult, 8, maxH);
    const accentCol = pick(pal, (rCol + 0.43) % 1);

    if (rType < 0.35) {
      // 板状マンション（横長＋高層化すると屋上エレベーター塔屋）
      if (totalH >= 18) {
        const bodyH = Math.min(maxH - 2.6, totalH - 2.6);
        emitBox(0, 0, hw, hd * 0.76, bodyH, 0, col);
        emitBox((rAcc - 0.5) * hw * 0.5, 0, hw * 0.24, hd * 0.36, Math.min(maxH, bodyH + 2.6), bodyH, accentCol);
      } else {
        emitBox(0, 0, hw, hd * 0.76, totalH, 0, col);
      }
    } else if (rType < 0.65) {
      // L字型中庭マンション（足元固定）
      const side = rAcc < 0.5 ? 1 : -1;
      const wingH = clamp(totalH * 0.72, 6.5, maxH);
      emitBox(0, -hd * 0.24, hw * 0.96, hd * 0.56, totalH, 0, col);
      emitBox(side * hw * 0.44, hd * 0.24, hw * 0.46, hd * 0.56, wingH, 0, accentCol);
    } else if (rType < 0.85) {
      // 段差セットバックマンション
      if (totalH >= 22) {
        const lowerH = totalH * 0.62;
        emitBox(0, 0, hw * 0.95, hd * 0.9, lowerH, 0, col);
        emitBox(0, -hd * 0.12, hw * 0.72, hd * 0.64, totalH, lowerH, accentCol);
      } else {
        emitBox(0, 0, hw * 0.95, hd * 0.9, totalH, 0, col);
      }
    } else {
      // スリム集合住宅
      emitBox(0, 0, hw * 0.82, hd * 0.88, totalH, 0, col);
    }
    return;
  }

  // ---------- 住居地域 (C_LOW)：住宅＋ロードサイド店舗＋中層アパート混在 ----------
  if (zone === 'C_LOW') {
    const mult = rSpike > 0.82 ? (1.15 + rH * 0.32) : rSpike > 0.38 ? (0.65 + rH * 0.42) : (0.4 + rH * 0.3);
    const totalH = clamp((8 + 34 * localGrow * lvScale) * mult, 6.5, maxH);
    const roofCol = pick(ROOF_PAL.C_LOW, rAcc);

    if (rType < 0.34) {
      // 屋根色付き住宅・小店舗
      if (totalH <= 16) {
        const baseH = Math.max(5.4, totalH - 2.2);
        emitBox(0, 0, hw * 0.92, hd * 0.9, baseH, 0, col);
        emitBox(0, 0, hw * 0.7, hd * 0.68, totalH, baseH, roofCol);
      } else {
        emitBox(0, 0, hw * 0.92, hd * 0.9, totalH, 0, col);
      }
    } else if (rType < 0.64) {
      // 1Fロードサイド店舗＋上階住居
      if (totalH >= 16) {
        const shopH = clamp(totalH * 0.32, 6, 10);
        emitBox(0, 0, hw, hd, shopH, 0, col);
        emitBox(0, 0, hw * 0.76, hd * 0.74, totalH, shopH, pick(pal, (rCol + 0.33) % 1));
      } else {
        emitBox(0, 0, hw, hd, totalH, 0, col);
      }
    } else if (rType < 0.84) {
      // ロードサイド大型平屋/2F店舗（パラペット帯付き）
      const storeH = clamp(7 + rH * 5, 6.5, maxH);
      emitBox(0, 0, hw, hd * 0.95, storeH - 1.2, 0, col);
      emitBox(0, 0, hw * 0.94, hd * 0.88, storeH, storeH - 1.2, roofCol);
    } else {
      emitBox(0, 0, hw * 0.88, hd * 0.88, totalH, 0, col);
    }
    return;
  }

  // ---------- 準工業・工業専用 (I_LIGHT / I_HEAVY)：工場・のこぎり屋根・サイロ・煙突・混在住宅 ----------
  if (zone === 'I_LIGHT' || zone === 'I_HEAVY') {
    const isApt = zone === 'I_LIGHT' && rSpike > 0.58;
    if (isApt) {
      const h = clamp(12 + 30 * localGrow * lvScale * (0.65 + rH * 0.45), 9, maxH);
      const aptCol = pick(BLD_PAL.R_HIGH, rCol);
      emitBox(0, 0, hw * 0.84, hd * 0.78, h, 0, aptCol);
      if (rType < 0.5 && h >= 16) {
        emitBox(hw * 0.2, 0, hw * 0.25, hd * 0.35, Math.min(maxH, h + 2.5), h, '#cfd6df');
      }
      return;
    }

    const roofCol = pick(ROOF_PAL.I_ROOF, rAcc);
    const baseH = clamp((zone === 'I_HEAVY' ? 10 : 8) + (zone === 'I_HEAVY' ? 14 : 10) * dev * (0.68 + rH * 0.52), 7, maxH - 6);

    if (zone === 'I_HEAVY' && rType < 0.42) {
      // コンビナート・ツインサイロ＋高煙突（すべて maxH 以下）
      emitBox(0, 0, hw, hd * 0.92, baseH, 0, col);
      const siloH = Math.min(maxH, baseH + 7 + rH * 7);
      emitBox(-hw * 0.38, -hd * 0.1, hw * 0.28, hd * 0.32, siloH, baseH, '#dce3ec');
      emitBox(hw * 0.12, -hd * 0.1, hw * 0.28, hd * 0.32, siloH * 0.92, baseH, '#cfd8e3');
      if (dev > 0.35 && rSpike > 0.45) {
        const stackH = Math.min(maxH, baseH + 14 + rAcc * 12);
        emitBox(hw * 0.56, hd * 0.24, hw * 0.14, hd * 0.14, stackH, baseH, rAcc > 0.55 ? '#c96a58' : '#bfc8d4');
      }
    } else if (rType < 0.74) {
      // のこぎり屋根・段差付き工場建屋
      emitBox(0, 0, hw, hd, baseH, 0, col);
      const monitorH = Math.min(maxH, baseH + 3.0 + rH * 2.5);
      emitBox(0, -hd * 0.2, hw * 0.86, hd * 0.32, monitorH, baseH, roofCol);
      if (hw > 0.015) {
        emitBox(0, hd * 0.28, hw * 0.86, hd * 0.28, monitorH - 0.6, baseH, roofCol);
      }
    } else {
      // 大型物流倉庫＋事務所棟
      emitBox(-hw * 0.12, 0, hw * 0.84, hd * 0.94, baseH, 0, col);
      const officeH = Math.min(maxH, baseH + 4.5);
      emitBox(hw * 0.58, -hd * 0.18, hw * 0.34, hd * 0.52, officeH, 0, '#dce2ea');
    }
    return;
  }

  // ---------- 市街化調整・農林 (A)：農家母屋（瓦屋根付き）＋ビニールハウス ----------
  if (zone === 'A') {
    if (rType < 0.38) {
      // 細長いビニールハウス（淡白）
      emitBox(0, 0, hw * 1.15, hd * 0.55, Math.min(maxH, 4.2 + rH * 1.4), 0, '#edf3f7');
    } else {
      // 農家母屋＋瓦屋根キャップ
      const h1 = Math.min(maxH - 2, 5.2 + rH * 1.8);
      emitBox(0, 0, hw, hd, h1, 0, col);
      emitBox(0, 0, hw * 0.76, hd * 0.72, Math.min(maxH, h1 + 2.0), h1, pick(ROOF_PAL.A_ROOF, rAcc));
    }
    return;
  }

  // ---------- 低層住居専用地域 (R_LOW)：色付き屋根の2階建て・L字・モダン戸建て（高さ12m厳守・h>5） ----------
  const roofCol = pick(ROOF_PAL.R_LOW, rAcc);
  const totalH = clamp(6.6 + 4.8 * dev * (0.65 + rH * 0.5), 6.2, maxH);

  if (rType < 0.58) {
    // 2階建て＋色付き屋根段差（切妻・寄棟イメージ）
    const wallH = Math.max(5.2, totalH - (1.8 + rSpike * 1.2));
    emitBox(0, 0, hw, hd, wallH, 0, col);
    emitBox(0, 0, hw * 0.72, hd * 0.68, totalH, wallH, roofCol);
  } else if (rType < 0.84) {
    // L字型・車庫/離れ付き戸建て
    const side = rAcc < 0.5 ? 1 : -1;
    const mainH = Math.max(7.2, totalH);
    const wingH = Math.max(5.3, mainH * 0.66);
    emitBox(-side * hw * 0.16, 0, hw * 0.78, hd * 0.88, mainH, 0, col);
    emitBox(side * hw * 0.44, hd * 0.18, hw * 0.44, hd * 0.58, wingH, 0, roofCol);
  } else {
    // モダンキューブ2階建て（オフセット積層）
    const h1 = Math.max(5.4, totalH * 0.58);
    emitBox(0, 0, hw * 0.96, hd * 0.94, h1, 0, col);
    emitBox((rAcc - 0.5) * hw * 0.28, (rCol - 0.5) * hd * 0.24, hw * 0.74, hd * 0.74, totalH, h1, pick(pal, (rCol + 0.45) % 1));
  }
}
