// プレイヤー建設の2.5D特別建物レジストリ（配置・撤去・影響評価・複合2.5Dモデル生成・永続化）
import { moduleJobs, moduleUpkeep, sanitizeModules, MODULES, hasModule } from './modules.js';
import { toXY, toLL, distKm } from '../geo.js';
import { SPECIAL_BUILDINGS } from '../config/buildings.js';
import { buildingRoadAccess } from './roadSnap.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// 中心 (cx, cy) から (dx, dy) オフセットした CCW 長方形ポリゴン（km → [lon, lat]）
// 回転付き（ang ラジアン・中心 (cx,cy) 回り）の箱／多角形：港湾・空港の向き変更に使う
function rot(cx, cy, x, y, c, s) {
  return toLL([cx + x * c - y * s, cy + x * s + y * c]);
}
function boxPolyR(cx, cy, dx, dy, w, d, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const x0 = dx - w * 0.5, x1 = dx + w * 0.5, y0 = dy - d * 0.5, y1 = dy + d * 0.5;
  const sw = rot(cx, cy, x0, y0, c, s);
  return [[sw, rot(cx, cy, x1, y0, c, s), rot(cx, cy, x1, y1, c, s), rot(cx, cy, x0, y1, c, s), sw]];
}
function ngonPolyR(cx, cy, dx, dy, rx, ry, sides, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push(rot(cx, cy, dx + Math.cos(a) * rx, dy + Math.sin(a) * ry, c, s));
  }
  ring.push(ring[0]);
  return [ring];
}

function boxPoly(cx, cy, dx, dy, w, d) {
  const x0 = cx + dx - w * 0.5;
  const x1 = cx + dx + w * 0.5;
  const y0 = cy + dy - d * 0.5;
  const y1 = cy + dy + d * 0.5;
  const sw = toLL([x0, y0]);
  const se = toLL([x1, y0]);
  const ne = toLL([x1, y1]);
  const nw = toLL([x0, y1]);
  return [[sw, se, ne, nw, sw]];
}

// 中心 (cx, cy) の CCW 正多角形ポリゴン（ドーム球場・樹冠・円筒タワー等）
function ngonPoly(cx, cy, dx, dy, rx, ry, sides = 16) {
  const ring = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    ring.push(toLL([cx + dx + Math.cos(a) * rx, cy + dy + Math.sin(a) * ry]));
  }
  ring.push(ring[0]);
  return [ring];
}

// 各特別建物・ユニーク建物の固有 2.5D 複合建築ジオメトリ（白い一般市街地に映える鮮やかなカラーリング）
function buildModelParts(b) {
  const [cx, cy] = b.xy;
  const parts = [];
  // 道路に沿わせた向き（度）。モデルのローカル −y 側（正面）が道路を向く
  const ang = ((b.angle || 0) * Math.PI) / 180;
  const pushBox = (dx, dy, w, d, h, base, color) => {
    parts.push({
      type: 'Feature',
      properties: { id: b.id, kind: b.kind, h, base, color },
      geometry: { type: 'Polygon', coordinates: ang ? boxPolyR(cx, cy, dx, dy, w, d, ang) : boxPoly(cx, cy, dx, dy, w, d) },
    });
  };
  const pushNgon = (dx, dy, rx, ry, h, base, color, sides = 16) => {
    parts.push({
      type: 'Feature',
      properties: { id: b.id, kind: b.kind, h, base, color },
      geometry: { type: 'Polygon', coordinates: ang ? ngonPolyR(cx, cy, dx, dy, rx, ry, sides, ang) : ngonPoly(cx, cy, dx, dy, rx, ry, sides) },
    });
  };

  switch (b.kind) {
    case 'city_hall': {
      // 緑の前庭＋石材基壇＋ロイヤルブルーのツインタワー庁舎＋ゴールドクラウン
      pushBox(0, 0, 0.132, 0.118, 2.5, 0, '#78c27a');
      pushBox(0, 0.006, 0.104, 0.078, 18, 2.5, '#e8dcc4');
      pushBox(-0.026, 0.008, 0.032, 0.044, 92, 18, '#3b6fd8');
      pushBox(0.026, 0.008, 0.032, 0.044, 92, 18, '#3b6fd8');
      pushBox(0, 0.008, 0.022, 0.026, 68, 52, '#60a5fa');
      pushBox(-0.026, 0.008, 0.022, 0.028, 102, 92, '#eab308');
      pushBox(0.026, 0.008, 0.022, 0.028, 102, 92, '#eab308');
      break;
    }

    case 'landmark_tower': {
      // 広大商業基壇＋サファイアブルー＆ガラスの4段超高層（285m）＋展望リング＋紅白尖塔
      pushBox(0, 0, 0.14, 0.14, 3, 0, '#cbd5e1');
      pushBox(0, 0, 0.108, 0.108, 28, 3, '#1e3a8a');
      pushBox(0, 0, 0.07, 0.07, 130, 28, '#2563eb');
      pushBox(0, 0, 0.054, 0.054, 210, 130, '#38bdf8');
      pushBox(0, 0, 0.038, 0.038, 248, 210, '#60a5fa');
      pushNgon(0, 0, 0.026, 0.026, 260, 244, '#f59e0b', 12);
      pushBox(0, 0, 0.012, 0.012, 286, 260, '#ef4444');
      break;
    }

    case 'tv_tower': {
      // 大通公園風の緑広場＋紅白ストライプの展望電波塔（220m）
      pushBox(0, 0, 0.138, 0.125, 2, 0, '#6ec773');
      pushBox(0, 0, 0.068, 0.068, 22, 2, '#f8fafc');
      pushBox(0, 0, 0.05, 0.05, 64, 22, '#dc2626');
      pushBox(0, 0, 0.04, 0.04, 104, 64, '#f8fafc');
      pushNgon(0, 0, 0.032, 0.032, 122, 104, '#b91c1c', 8);
      pushBox(0, 0, 0.026, 0.026, 162, 122, '#ef4444');
      pushNgon(0, 0, 0.019, 0.019, 176, 162, '#fbbf24', 10);
      pushBox(0, 0, 0.01, 0.01, 224, 176, '#dc2626');
      break;
    }

    case 'clock_museum': {
      // 北海道庁旧本庁舎風の庭園＋重厚な赤レンガ本館＋緑青ドーム屋根＋左右翼棟
      pushBox(0, 0, 0.158, 0.135, 2, 0, '#72c276');
      pushBox(-0.046, -0.04, 0.036, 0.024, 2.8, 2, '#38bdf8');
      pushBox(0, 0.012, 0.116, 0.056, 26, 2, '#b43b2c');
      pushBox(-0.046, 0.012, 0.028, 0.068, 30, 2, '#9e3023');
      pushBox(0.046, 0.012, 0.028, 0.068, 30, 2, '#9e3023');
      pushBox(0, 0.012, 0.12, 0.052, 31, 26, '#334155');
      pushNgon(0, 0.012, 0.018, 0.018, 46, 31, '#2b937b', 12);
      pushNgon(0, 0.012, 0.009, 0.009, 54, 46, '#eab308', 8);
      break;
    }

    case 'park': {
      // 広大な芝生公園＋ターコイズ池＋赤屋根パビリオン＋深い森の立体樹冠群
      pushBox(0, 0, 0.178, 0.168, 2, 0, '#62c466');
      pushNgon(-0.028, -0.018, 0.044, 0.032, 2.9, 2, '#38bdf8', 14);
      pushBox(0.032, 0.022, 0.032, 0.024, 11, 2, '#fef3c7');
      pushBox(0.032, 0.022, 0.038, 0.03, 14.5, 11, '#e05a47');
      const trees = [
        [-0.064, 0.052, 0.016, 14], [-0.035, 0.058, 0.015, 12], [0.004, 0.056, 0.017, 15],
        [0.062, 0.052, 0.016, 13], [-0.068, 0.004, 0.017, 14.5], [0.068, -0.012, 0.016, 12.5],
        [-0.056, -0.058, 0.015, 11.5], [0.012, -0.055, 0.018, 15.5], [0.056, -0.054, 0.016, 13.5],
      ];
      for (const [tx, ty, tr, th] of trees) {
        pushNgon(tx, ty, tr, tr, th, 2, '#2d8a47', 8);
      }
      break;
    }

    case 'botanical_garden': {
      // 花壇付き庭園＋エメラルド＆シアンガラスの大温室ドーム×3
      pushBox(0, 0, 0.186, 0.168, 2, 0, '#59bf68');
      pushBox(-0.052, -0.046, 0.044, 0.024, 3.2, 2, '#f472b6');
      pushBox(0.052, -0.046, 0.044, 0.024, 3.2, 2, '#facc15');
      pushNgon(0, 0.01, 0.048, 0.042, 20, 2, '#0ea5e9', 14);
      pushNgon(0, 0.01, 0.034, 0.03, 30, 20, '#38bdf8', 14);
      pushNgon(0, 0.01, 0.018, 0.016, 36, 30, '#bae6fd', 12);
      pushNgon(-0.058, 0.02, 0.026, 0.024, 18, 2, '#10b981', 12);
      pushNgon(0.058, 0.02, 0.026, 0.024, 18, 2, '#10b981', 12);
      break;
    }

    case 'concert_hall': {
      // プラザ基壇＋ワインレッド外壁＋黄金の多段大屋根ホール＋ガラスホワイエ
      pushBox(0, 0, 0.165, 0.145, 2.5, 0, '#e2d9c8');
      pushBox(0, -0.015, 0.118, 0.072, 24, 2.5, '#9f1239');
      pushNgon(0, 0.012, 0.068, 0.048, 34, 2.5, '#be123c', 12);
      pushNgon(0, 0.012, 0.054, 0.038, 43, 34, '#d97706', 12);
      pushNgon(0, 0.012, 0.034, 0.024, 50, 43, '#f59e0b', 12);
      pushBox(0, -0.048, 0.09, 0.022, 16, 2.5, '#38bdf8');
      break;
    }

    case 'shrine_castle': {
      // 水堀＋石垣＋緑苑＋漆黒屋根＆白壁＆金鯱の5層天守閣
      pushBox(0, 0, 0.195, 0.185, 1.8, 0, '#38bdf8');
      pushBox(0, 0, 0.15, 0.14, 3, 1.8, '#65c466');
      pushBox(0, 0, 0.088, 0.082, 14, 3, '#78716c');
      pushBox(0, 0, 0.068, 0.062, 22, 14, '#f8fafc');
      pushBox(0, 0, 0.074, 0.068, 26, 22, '#1e293b');
      pushBox(0, 0, 0.052, 0.048, 34, 26, '#f8fafc');
      pushBox(0, 0, 0.058, 0.054, 38, 34, '#1e293b');
      pushBox(0, 0, 0.038, 0.034, 46, 38, '#f8fafc');
      pushBox(0, 0, 0.044, 0.04, 51, 46, '#1e293b');
      pushBox(0, 0, 0.018, 0.01, 56, 51, '#f59e0b');
      break;
    }

    case 'university': {
      // 緑芝生キャンパス＋赤レンガ本館＆時計塔＋砂岩研究棟＋青屋根講堂
      pushBox(0, 0, 0.194, 0.174, 2, 0, '#6bc96e');
      pushBox(0, 0.042, 0.118, 0.036, 24, 2, '#c2593f');
      pushBox(0, 0.042, 0.024, 0.024, 50, 24, '#a6442c');
      pushBox(0, 0.042, 0.016, 0.016, 60, 50, '#d97706');
      pushBox(-0.06, -0.022, 0.044, 0.068, 28, 2, '#e8c48d');
      pushBox(0.06, -0.022, 0.044, 0.068, 28, 2, '#e8c48d');
      pushNgon(0, -0.044, 0.03, 0.024, 20, 2, '#2563eb', 12);
      break;
    }

    case 'hospital': {
      // クリーン基壇＋ティールブルーの医療棟＋白い病棟ウィング＋鮮やか赤十字＆ヘリポート
      pushBox(0, 0, 0.142, 0.126, 2.2, 0, '#cbd5e1');
      pushBox(0, 0, 0.114, 0.094, 15, 2.2, '#0ea5e9');
      pushBox(-0.035, 0, 0.032, 0.086, 54, 15, '#e0f2fe');
      pushBox(0.035, 0, 0.032, 0.086, 54, 15, '#e0f2fe');
      pushBox(0, 0, 0.042, 0.034, 48, 15, '#0284c7');
      pushNgon(-0.035, 0, 0.013, 0.013, 56.5, 54, '#ef4444', 12);
      pushBox(0.035, 0, 0.02, 0.007, 56.5, 54, '#dc2626');
      pushBox(0.035, 0, 0.007, 0.02, 56.5, 54, '#dc2626');
      break;
    }

    case 'research_lab': {
      // 未来型六角コア＋ティール＆エメラルドのガラス研究ウィング＋屋上観測ドーム
      pushBox(0, 0, 0.175, 0.158, 2.2, 0, '#99f6e4');
      pushNgon(0, 0, 0.056, 0.056, 38, 2.2, '#0d9488', 6);
      pushBox(-0.056, 0, 0.052, 0.032, 24, 2.2, '#14b8a6');
      pushBox(0.056, 0, 0.052, 0.032, 24, 2.2, '#14b8a6');
      pushBox(0, 0.052, 0.034, 0.046, 28, 2.2, '#0284c7');
      pushNgon(0, 0, 0.028, 0.028, 52, 38, '#38bdf8', 12);
      break;
    }

    case 'fire_hq': {
      // 鮮烈な消防レッド指令棟＋車両ガレージ＋高層訓練塔
      pushBox(0, 0, 0.125, 0.115, 2, 0, '#cbd5e1');
      pushBox(-0.014, -0.008, 0.078, 0.068, 22, 2, '#dc2626');
      pushBox(-0.014, -0.008, 0.082, 0.022, 26, 22, '#f8fafc');
      pushBox(0.038, 0.016, 0.026, 0.026, 56, 2, '#ef4444');
      pushBox(0.038, 0.016, 0.03, 0.03, 60, 56, '#facc15');
      break;
    }

    case 'clinic': {
      // 白い 3 階建ての診療所＋赤十字
      pushBox(0, 0, 0.058, 0.05, 1.5, 0, '#cbd5e1');
      pushBox(0, 0.004, 0.042, 0.032, 11, 1.5, '#f8fafc');
      pushBox(0, 0.004, 0.012, 0.004, 12, 11, '#ef4444');
      pushBox(0, 0.004, 0.004, 0.012, 12, 11, '#ef4444');
      break;
    }

    case 'school': {
      // 校庭（土色）＋L 字の校舎＋体育館
      pushBox(0, -0.018, 0.096, 0.05, 0.8, 0, '#d6b98c');
      pushBox(-0.02, 0.028, 0.06, 0.022, 13, 0, '#f1e3c6');
      pushBox(0.036, 0.016, 0.022, 0.046, 13, 0, '#f1e3c6');
      pushBox(-0.03, -0.02, 0.026, 0.03, 10, 0.8, '#94a3b8');
      break;
    }

    case 'high_school': {
      pushBox(0, -0.02, 0.116, 0.062, 0.8, 0, '#c9a979');
      pushBox(0, 0.036, 0.09, 0.024, 17, 0, '#e8d5b0');
      pushBox(0.046, 0.0, 0.022, 0.05, 17, 0, '#e8d5b0');
      pushBox(-0.036, -0.024, 0.036, 0.036, 12, 0.8, '#64748b');
      pushBox(0, 0.036, 0.012, 0.012, 22, 17, '#b45309');
      break;
    }

    case 'fire_station': {
      pushBox(0, 0, 0.068, 0.06, 1.5, 0, '#cbd5e1');
      pushBox(-0.008, -0.004, 0.046, 0.04, 12, 1.5, '#dc2626');
      pushBox(-0.008, -0.022, 0.046, 0.006, 7, 1.5, '#f8fafc');
      pushBox(0.024, 0.016, 0.012, 0.012, 26, 1.5, '#ef4444');
      break;
    }

    case 'police_box': {
      pushBox(0, 0, 0.036, 0.032, 1, 0, '#cbd5e1');
      pushBox(0, 0, 0.018, 0.016, 7, 1, '#f8fafc');
      pushBox(0, 0, 0.02, 0.018, 8, 7, '#1d4ed8');
      pushNgon(0, 0, 0.003, 0.003, 9.5, 8, '#ef4444', 8);
      break;
    }

    case 'police_station': {
      pushBox(0, 0, 0.096, 0.088, 1.5, 0, '#cbd5e1');
      pushBox(0, 0.006, 0.07, 0.054, 24, 1.5, '#e2e8f0');
      pushBox(0, 0.006, 0.072, 0.012, 26, 24, '#1e40af');
      pushBox(0.02, 0.012, 0.012, 0.012, 32, 26, '#93c5fd');
      break;
    }

    case 'parking_garage': {
      // 灰色の 5 層の自走式立体駐車場＋青い P サイン
      pushBox(0, 0, 0.078, 0.062, 1, 0, '#cbd5e1');
      for (let f = 0; f < 5; f++) pushBox(0, 0, 0.07, 0.054, 3.2 * (f + 1) + 0.6, 3.2 * f + 1, f % 2 ? '#94a3b8' : '#a8b3c4');
      pushBox(0.03, 0.022, 0.012, 0.012, 22, 16.6, '#2563eb');
      break;
    }

    case 'mall': {
      // 華やかなテラコッタ＆イエローの大型モール＋スカイブルーガラスアトリウム＋立体駐車場
      pushBox(0, 0, 0.188, 0.144, 2, 0, '#d6d3d1');
      pushBox(-0.024, 0, 0.126, 0.114, 23, 2, '#f97316');
      pushBox(-0.024, 0, 0.088, 0.038, 31, 23, '#38bdf8');
      pushBox(-0.024, 0.042, 0.116, 0.018, 27, 23, '#facc15');
      pushBox(0.065, 0, 0.044, 0.108, 26, 2, '#fb923c');
      break;
    }

    case 'stadium': {
      // 芝生広場＋鮮やかなロイヤルブルー＆ゴールド帯の3段ドーム球場
      pushNgon(0, 0, 0.114, 0.104, 3, 0, '#4ade80', 16);
      pushNgon(0, 0, 0.096, 0.088, 28, 3, '#1d4ed8', 16);
      pushNgon(0, 0, 0.088, 0.08, 33, 28, '#f59e0b', 16);
      pushNgon(0, 0, 0.08, 0.072, 43, 33, '#3b82f6', 16);
      pushNgon(0, 0, 0.058, 0.052, 52, 43, '#60a5fa', 16);
      pushNgon(0, 0, 0.034, 0.03, 58, 52, '#dbeafe', 16);
      break;
    }

    case 'ferris_park': {
      // 緑とカラフルパビリオン＋マゼンタ＆ゴールドの巨大シンボルタワー・大観覧車プラザ
      pushBox(0, 0, 0.21, 0.195, 2, 0, '#74cc77');
      pushNgon(0, 0.012, 0.056, 0.056, 6, 2, '#fde047', 16);
      pushBox(-0.064, -0.052, 0.046, 0.038, 20, 2, '#8b5cf6');
      pushBox(0.062, -0.052, 0.046, 0.038, 22, 2, '#3b82f6');
      pushBox(-0.064, 0.052, 0.042, 0.034, 18, 2, '#f97316');
      pushBox(0.062, 0.052, 0.042, 0.034, 18, 2, '#14b8a6');
      // 観覧車シンボルリング＆支柱
      pushBox(0, 0.012, 0.014, 0.062, 86, 6, '#ec4899');
      pushNgon(0, 0.012, 0.018, 0.018, 96, 82, '#f59e0b', 12);
      pushBox(-0.018, 0.012, 0.012, 0.012, 54, 6, '#f43f5e');
      pushBox(0.018, 0.012, 0.012, 0.012, 54, 6, '#f43f5e');
      break;
    }

    case 'resort_hotel': {
      // ターコイズリゾートプール＋黄金＆シアン高層ホテル棟＋スカイラウンジ
      pushBox(0, 0, 0.158, 0.142, 2, 0, '#67c77c');
      pushBox(0, -0.044, 0.095, 0.034, 3.2, 2, '#06b6d4');
      pushBox(0, 0.016, 0.118, 0.052, 24, 2, '#f59e0b');
      pushBox(0, 0.016, 0.088, 0.038, 98, 24, '#0891b2');
      pushBox(0, 0.016, 0.064, 0.032, 132, 98, '#0ea5e9');
      pushBox(0, 0.016, 0.07, 0.036, 142, 132, '#eab308');
      break;
    }

    case 'power_plant': {
      // ダークスレートタービン建屋＋アンバー変電設備＋鮮烈な紅白ツイン煙突
      pushBox(0, 0, 0.168, 0.138, 2, 0, '#94a3b8');
      pushBox(-0.022, -0.008, 0.096, 0.07, 29, 2, '#475569');
      pushBox(0.05, -0.018, 0.04, 0.058, 18, 2, '#d97706');
      pushNgon(-0.042, 0.044, 0.01, 0.01, 76, 2, '#f8fafc', 10);
      pushNgon(-0.042, 0.044, 0.0095, 0.0095, 98, 76, '#ef4444', 10);
      pushNgon(0.006, 0.044, 0.01, 0.01, 76, 2, '#f8fafc', 10);
      pushNgon(0.006, 0.044, 0.0095, 0.0095, 98, 76, '#ef4444', 10);
      break;
    }

    case 'solar_farm': {
      // 緑緩衝帯＋深いネイビーブルーの太陽光パネルアレイ（3×4）＋白管理棟
      pushBox(0, 0, 0.204, 0.184, 1.8, 0, '#72c276');
      for (let ix = -1; ix <= 1; ix++) {
        for (let iy = -1; iy <= 2; iy++) {
          if (ix === 1 && iy === 2) continue;
          pushBox(ix * 0.058, iy * 0.04 - 0.02, 0.048, 0.028, 7.5, 1.8, '#1e3a8a');
        }
      }
      pushBox(0.058, 0.058, 0.042, 0.032, 16, 1.8, '#f59e0b');
      break;
    }

    case 'wind_farm': {
      // 牧草地に白い風車（塔＋ナセル）を 3×2 列
      pushBox(0, 0, 0.23, 0.2, 0.6, 0, '#a7d7a0');
      for (let ix = -1; ix <= 1; ix++) for (let iy = 0; iy <= 1; iy++) {
        const x = ix * 0.07, y = iy * 0.08 - 0.04;
        pushNgon(x, y, 0.004, 0.004, 70, 0.6, '#f8fafc', 8);
        pushBox(x, y, 0.012, 0.006, 74, 70, '#e2e8f0');
        pushBox(x, y + 0.004, 0.003, 0.03, 75, 73, '#f1f5f9');
      }
      break;
    }

    case 'water_plant': {
      // 沈殿池（水色の浅い池）× 4 ＋管理棟
      pushBox(0, 0, 0.16, 0.14, 1, 0, '#cbd5e1');
      for (let ix = 0; ix <= 1; ix++) for (let iy = 0; iy <= 1; iy++) pushBox(-0.03 + ix * 0.05, -0.02 + iy * 0.05, 0.042, 0.042, 2.2, 1, '#38bdf8');
      pushBox(0.058, 0.03, 0.03, 0.05, 14, 1, '#e0f2fe');
      break;
    }

    case 'sewage_plant': {
      // 円形の反応槽＋長方形の処理槽
      pushBox(0, 0, 0.18, 0.16, 1, 0, '#cbd5e1');
      pushNgon(-0.04, 0.03, 0.03, 0.03, 4, 1, '#65a30d', 16);
      pushNgon(0.03, 0.03, 0.03, 0.03, 4, 1, '#65a30d', 16);
      pushBox(-0.01, -0.04, 0.12, 0.04, 3, 1, '#4d7c0f');
      pushBox(0.065, -0.04, 0.03, 0.04, 12, 1, '#e7e5e4');
      break;
    }

    case 'incinerator': {
      // 工場棟＋高い煙突
      pushBox(0, 0, 0.14, 0.12, 1.5, 0, '#a8a29e');
      pushBox(-0.01, 0, 0.09, 0.07, 26, 1.5, '#e7e5e4');
      pushBox(-0.01, 0, 0.092, 0.02, 28, 26, '#57534e');
      pushNgon(0.045, 0.035, 0.009, 0.009, 100, 1.5, '#f5f5f4', 12);
      pushNgon(0.045, 0.035, 0.0092, 0.0092, 104, 100, '#ef4444', 12);
      break;
    }

    case 'logistics': {
      // 鮮やかコバルトブルーの大型倉庫×2＋イエローアクセント帯＋円筒らせんランプ塔
      pushBox(0, 0, 0.188, 0.148, 2, 0, '#cbd5e1');
      pushBox(-0.044, 0, 0.078, 0.126, 24, 2, '#1d4ed8');
      pushBox(-0.044, 0, 0.08, 0.02, 27, 24, '#facc15');
      pushBox(0.046, 0, 0.074, 0.126, 24, 2, '#2563eb');
      pushBox(0.046, 0, 0.076, 0.02, 27, 24, '#facc15');
      pushNgon(0.002, 0.026, 0.017, 0.017, 29, 2, '#475569', 12);
      pushNgon(0.002, -0.026, 0.017, 0.017, 29, 2, '#475569', 12);
      break;
    }

    case 'datacenter': {
      // ディープインディゴのサーバー棟×2＋発光シアン冷却チラー群
      pushBox(0, 0, 0.158, 0.134, 2, 0, '#94a3b8');
      pushBox(0, 0.032, 0.134, 0.048, 32, 2, '#3730a3');
      pushBox(0, -0.032, 0.134, 0.048, 32, 2, '#4338ca');
      for (let i = -2; i <= 2; i++) {
        pushBox(i * 0.024, 0.032, 0.015, 0.018, 38, 32, '#06b6d4');
        pushBox(i * 0.024, -0.032, 0.015, 0.018, 38, 32, '#06b6d4');
      }
      break;
    }

    case 'semiconductor_fab': {
      // 広大クリーンルーム建屋（スカイ＆ティール）＋高圧ガス/ユーティリティ円筒タンク群
      pushBox(0, 0, 0.212, 0.18, 2, 0, '#cbd5e1');
      pushBox(-0.02, 0.012, 0.148, 0.105, 34, 2, '#0284c7');
      pushBox(-0.02, 0.012, 0.118, 0.072, 41, 34, '#14b8a6');
      pushBox(0.074, 0.025, 0.032, 0.08, 26, 2, '#0f766e');
      pushNgon(-0.068, -0.064, 0.016, 0.016, 28, 2, '#38bdf8', 12);
      pushNgon(-0.03, -0.064, 0.016, 0.016, 28, 2, '#38bdf8', 12);
      pushNgon(0.008, -0.064, 0.016, 0.016, 28, 2, '#38bdf8', 12);
      break;
    }

    case 'market_hub': {
      // 鮮やかなオレンジ＆オーシャンブルーの大屋根市場棟＋管理棟
      pushBox(0, 0, 0.188, 0.15, 2, 0, '#d6d3d1');
      pushBox(-0.036, 0, 0.092, 0.116, 20, 2, '#ea580c');
      pushBox(-0.036, 0, 0.068, 0.116, 25, 20, '#fb923c');
      pushBox(0.052, 0.016, 0.064, 0.084, 18, 2, '#2563eb');
      pushBox(0.052, -0.044, 0.058, 0.026, 28, 2, '#f59e0b');
      break;
    }

    default:
      pushBox(0, 0, 0.1, 0.1, 24, 0, '#3b82f6');
      break;
  }

  return parts;
}

const ZERO_EFFECT = Object.freeze({
  landValueBoost: 0,
  growthBoost: 0,
  officeGdpBoost: 0,
  commercialGdpBoost: 0,
  industryGdpBoost: 0,
  pollutionDelta: 0,
});

// 道路に面していない特別建物の効果倍率（来訪者や従業員がたどり着きにくい）
export const UNCONNECTED_MULT = 0.5;

const FOOT_CELL_KM = 1.0;
const INV_FOOT_CELL_KM = 1 / FOOT_CELL_KM;
const footKey = (bx, by) => (bx + 1048576) * 2097152 + (by + 1048576);

export class BuildingRegistry {
  constructor() {
    this.items = new Map(); // id -> { id, kind, ll, xy, name, _halfFoot, _parts }
    this._seq = 1;
    this._version = 0;
    this._geoCache = null;
    this._footCache = null; // { ver, list, buckets }
    this._cellFxCache = new WeakMap(); // cell -> { ver, fx }
    this._roadAccessSig = '';
  }

  get size() {
    return this.items.size;
  }

  clear() {
    this.items.clear();
    this._seq = 1;
    this._version++;
    this._geoCache = null;
    this._footCache = null;
    this._roadAccessSig = '';
  }

  get(id) {
    return this.items.get(id) || null;
  }

  all() {
    return [...this.items.values()];
  }

  add({ id = null, kind, ll, name = '', angle = 0 }) {
    const def = SPECIAL_BUILDINGS[kind];
    if (!def) return null;
    const bid = id || `b${this._seq++}`;
    const num = Number(String(bid).replace(/^b/, ''));
    if (Number.isFinite(num) && num >= this._seq) this._seq = num + 1;
    const angDeg = Number(angle) || 0;
    const rad = -(angDeg * Math.PI) / 180;
    const item = {
      id: bid,
      kind,
      ll: [ll[0], ll[1]],
      xy: toXY(ll),
      name: name || def.name,
      angle: angDeg,
      connected: true,
      roadName: '',
      _halfFoot: (def.footprintKm || 0.15) * 0.56,
      _cos: Math.cos(rad),
      _sin: Math.sin(rad),
      _parts: null,
    };
    this.items.set(bid, item);
    this._version++;
    this._geoCache = null;
    this._footCache = null;
    this._roadAccessSig = '';
    return item;
  }

  // 付帯施設（病棟・研究棟など）の増設・撤去
  setModule(id, moduleId, on) {
    const b = this.items.get(id);
    if (!b || MODULES[moduleId]?.host !== b.kind) return null;
    if (hasModule(b, moduleId) === !!on) return null;
    b.modules = on ? [...(b.modules || []), moduleId] : b.modules.filter((x) => x !== moduleId);
    this._version++;
    return b;
  }

  remove(id) {
    const ok = this.items.delete(id);
    if (ok) {
      this._version++;
      this._geoCache = null;
      this._footCache = null;
      this._roadAccessSig = '';
    }
    return ok;
  }

  findNearest(ll, maxKm = 0.25) {
    let best = null;
    let bestD = maxKm;
    for (const b of this.items.values()) {
      const d = distKm(ll, b.ll);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best ? { building: best, distKm: bestD } : null;
  }

  hasOverlap(ll, kind) {
    const def = SPECIAL_BUILDINGS[kind];
    const rNew = (def?.footprintKm || 0.15) * 0.65;
    for (const b of this.items.values()) {
      const bDef = SPECIAL_BUILDINGS[b.kind];
      const rOld = (bDef?.footprintKm || 0.15) * 0.65;
      if (distKm(ll, b.ll) < rNew + rOld) return true;
    }
    return false;
  }

  _ensureFootIndex() {
    if (this._footCache && this._footCache.ver === this._version) return this._footCache;
    const buckets = new Map();
    const list = [];
    for (const b of this.items.values()) {
      if (b._cos === undefined) {
        const rad = -((b.angle || 0) * Math.PI) / 180;
        b._cos = Math.cos(rad);
        b._sin = Math.sin(rad);
      }
      const baseHalf = Math.max(b._halfFoot, 0.085) + 0.012;
      // 回転時の最大半径（余裕込みでセル登録）
      const reach = (baseHalf + 0.05) * 1.45;
      const entry = {
        x: b.xy[0],
        y: b.xy[1],
        baseHalf,
        hasAng: !!b.angle,
        c: b._cos,
        sn: b._sin,
        reach,
      };
      list.push(entry);
      const bx0 = Math.floor((entry.x - reach) * INV_FOOT_CELL_KM);
      const bx1 = Math.floor((entry.x + reach) * INV_FOOT_CELL_KM);
      const by0 = Math.floor((entry.y - reach) * INV_FOOT_CELL_KM);
      const by1 = Math.floor((entry.y + reach) * INV_FOOT_CELL_KM);
      for (let bx = bx0; bx <= bx1; bx++) {
        for (let by = by0; by <= by1; by++) {
          const k = footKey(bx, by);
          let arr = buckets.get(k);
          if (!arr) { arr = []; buckets.set(k, arr); }
          arr.push(entry);
        }
      }
    }
    this._footCache = { ver: this._version, list, buckets };
    return this._footCache;
  }

  // 指定矩形 [x0..x1, y0..y1] 付近に特別建物の敷地が存在し得るかを O(1) で粗判定
  hasFootprintNearBox(x0, y0, x1, y1, padKm = 0.018) {
    if (this.items.size === 0) return false;
    const { buckets } = this._ensureFootIndex();
    const bx0 = Math.floor((x0 - padKm) * INV_FOOT_CELL_KM);
    const bx1 = Math.floor((x1 + padKm) * INV_FOOT_CELL_KM);
    const by0 = Math.floor((y0 - padKm) * INV_FOOT_CELL_KM);
    const by1 = Math.floor((y1 + padKm) * INV_FOOT_CELL_KM);
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const arr = buckets.get(footKey(bx, by));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const e = arr[i];
          const r = e.reach + padKm;
          if (e.x + r >= x0 && e.x - r <= x1 && e.y + r >= y0 && e.y - r <= y1) return true;
        }
      }
    }
    return false;
  }

  // プロシージャル2.5D建物が特別建物の敷地に食い込まないかチェック（空間バケットで O(1)）
  isInsideFootprint(x, y, padKm = 0.018) {
    if (this.items.size === 0) return false;
    const { buckets } = this._ensureFootIndex();
    const arr = buckets.get(footKey(Math.floor(x * INV_FOOT_CELL_KM), Math.floor(y * INV_FOOT_CELL_KM)));
    if (!arr) return false;
    for (let i = 0; i < arr.length; i++) {
      const e = arr[i];
      const half = e.baseHalf + padKm;
      let rx = x - e.x;
      let ry = y - e.y;
      if (e.hasAng) {
        const nx = rx * e.c - ry * e.sn;
        ry = rx * e.sn + ry * e.c;
        rx = nx;
      }
      if (rx >= -half && rx <= half && ry >= -half && ry <= half) return true;
    }
    return false;
  }

  _ensureFxBuckets() {
    if (this._fxBucketVer === this._version && this._fxBuckets) return this._fxBuckets;
    const BK = 6;
    const INV_BK = 1 / BK;
    const bKey = (bx, by) => (bx + 65536) * 131072 + (by + 65536);
    const buckets = new Map();
    for (const b of this.items.values()) {
      const def = SPECIAL_BUILDINGS[b.kind];
      if (!def || !(def.radiusKm > 0)) continue;
      const r = def.radiusKm;
      const x = b.xy[0], y = b.xy[1];
      const rec = {
        x,
        y,
        r,
        invR: 1 / r,
        r2: r * r,
        mult: b.connected === false ? UNCONNECTED_MULT : 1,
        e: def.effects,
      };
      const bx0 = Math.floor((x - r) * INV_BK), bx1 = Math.floor((x + r) * INV_BK);
      const by0 = Math.floor((y - r) * INV_BK), by1 = Math.floor((y + r) * INV_BK);
      for (let bx = bx0; bx <= bx1; bx++) {
        for (let by = by0; by <= by1; by++) {
          const k = bKey(bx, by);
          let arr = buckets.get(k);
          if (!arr) { arr = []; buckets.set(k, arr); }
          arr.push(rec);
        }
      }
    }
    this._fxBuckets = buckets;
    this._fxBucketVer = this._version;
    this._fxTag = (this._fxTag || 0) + 1;
    return buckets;
  }

  // セル単位の累積ボーナス評価（6km空間バケット＋セル直接キャッシュで O(1)）
  evaluateForCell(cell) {
    if (this.items.size === 0) return ZERO_EFFECT;
    const buckets = this._ensureFxBuckets();
    const tag = this._fxTag;
    if (cell._bFxReg === this && cell._bFxTag === tag) return cell._bFx;
    const fx = this._evalBucketsAt(buckets, cell.xy[0], cell.xy[1]);
    cell._bFxReg = this;
    cell._bFxTag = tag;
    cell._bFx = fx;
    return fx;
  }

  _evalBucketsAt(buckets, x, y) {
    const bx = Math.floor(x / 6);
    const by = Math.floor(y / 6);
    const arr = buckets.get((bx + 65536) * 131072 + (by + 65536));
    if (!arr) return ZERO_EFFECT;
    let lv = 0, gr = 0, og = 0, cg = 0, ig = 0, pd = 0;
    let hit = false;
    for (let i = 0; i < arr.length; i++) {
      const rec = arr[i];
      const dx = x - rec.x;
      if (dx >= rec.r || dx <= -rec.r) continue;
      const dy = y - rec.y;
      if (dy >= rec.r || dy <= -rec.r) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rec.r2) continue;
      hit = true;
      const w = (1 - Math.sqrt(d2) * rec.invR) ** 1.35 * rec.mult;
      const e = rec.e;
      lv += e.landValueBoost * w;
      gr += e.growthBoost * w;
      og += e.officeGdpBoost * w;
      cg += e.commercialGdpBoost * w;
      ig += e.industryGdpBoost * w;
      pd += e.pollutionDelta * w;
    }
    if (!hit) return ZERO_EFFECT;
    // 過度なインフレを抑える上限キャップ
    return {
      landValueBoost: clamp(lv, -0.35, 0.95),
      growthBoost: clamp(gr, 0, 0.65),
      officeGdpBoost: clamp(og, 0, 0.75),
      commercialGdpBoost: clamp(cg, 0, 0.75),
      industryGdpBoost: clamp(ig, 0, 0.75),
      pollutionDelta: clamp(pd, -0.7, 0.35),
    };
  }

  // 任意の平面座標 xy (km) における全特別建物の累積ボーナスを評価
  evaluateAt(xy) {
    if (this.items.size === 0) return ZERO_EFFECT;
    return this._evalBucketsAt(this._ensureFxBuckets(), xy[0], xy[1]);
  }

  totalUpkeep() {
    let sum = 0;
    for (const b of this.items.values()) {
      sum += (SPECIAL_BUILDINGS[b.kind]?.upkeep || 0) + moduleUpkeep(b);
    }
    return sum;
  }

  totalJobs() {
    const jobs = { commercial: 0, office: 0, industry: 0, agriculture: 0 };
    for (const b of this.items.values()) {
      const j = SPECIAL_BUILDINGS[b.kind]?.jobs;
      if (!j) continue;
      const m = b.connected === false ? UNCONNECTED_MULT : 1;
      const mj = moduleJobs(b);
      jobs.commercial += (j.commercial + mj.commercial) * m;
      jobs.office += (j.office + mj.office) * m;
      jobs.industry += (j.industry + mj.industry) * m;
      jobs.agriculture += j.agriculture * m;
    }
    for (const k of Object.keys(jobs)) jobs[k] = Math.round(jobs[k]);
    return jobs;
  }

  totalVisitors() {
    let sum = 0;
    for (const b of this.items.values()) {
      sum += (SPECIAL_BUILDINGS[b.kind]?.visitors || 0) * (b.connected === false ? UNCONNECTED_MULT : 1);
    }
    return sum;
  }

  toGeoJSON(bbox = null) {
    if (!bbox && this._geoCache) return this._geoCache;
    const features = [];
    for (const b of this.items.values()) {
      if (bbox) {
        const [lon, lat] = b.ll;
        if (lon < bbox.west - 0.05 || lon > bbox.east + 0.05 || lat < bbox.south - 0.05 || lat > bbox.north + 0.05) {
          continue;
        }
      }
      if (!b._parts) b._parts = buildModelParts(b);
      for (let i = 0; i < b._parts.length; i++) features.push(b._parts[i]);
    }
    const fc = { type: 'FeatureCollection', features };
    if (!bbox) this._geoCache = fc;
    return fc;
  }

  serialize() {
    return [...this.items.values()].map((b) => ({
      id: b.id,
      kind: b.kind,
      ll: [Math.round(b.ll[0] * 1e5) / 1e5, Math.round(b.ll[1] * 1e5) / 1e5],
      name: b.name,
      ang: b.angle ? b.angle : undefined,
      modules: b.modules?.length ? [...b.modules] : undefined,
    }));
  }

  // 各建物が道路に面しているか判定（面していない建物は効果・雇用・来訪者が半減）
  updateRoadAccess(world) {
    if (this.items.size === 0) return false;
    const gVer = world?.graph?._version ?? -1;
    const gShrink = world?.graph?._roadShrinkVer ?? gVer;
    const stCnt = world?.streets?.segmentCount ?? 0;
    const shrinkSig = `${this._version}:${gShrink}`;
    const sig = `${this._version}:${gVer}:${stCnt}`;
    if (this._roadAccessSig === sig) return false;
    const onlyRoadsOrStreetsGrew = this._roadAccessShrinkSig === shrinkSig && stCnt >= (this._roadAccessStCnt ?? 0);
    let changed = false;
    for (const b of this.items.values()) {
      if (onlyRoadsOrStreetsGrew && b.connected === true) continue;
      const r = buildingRoadAccess(world, b);
      if (b.connected !== r.connected) changed = true;
      b.connected = r.connected;
      b.roadName = r.name || '';
    }
    if (changed) this._version++;
    this._roadAccessShrinkSig = `${this._version}:${gShrink}`;
    this._roadAccessStCnt = stCnt;
    this._roadAccessSig = `${this._version}:${gVer}:${stCnt}`;
    return changed;
  }

  deserialize(entries = []) {
    this.clear();
    if (!Array.isArray(entries)) return;
    for (const it of entries) {
      if (!it || !SPECIAL_BUILDINGS[it.kind] || !Array.isArray(it.ll)) continue;
      const b = this.add({ id: it.id, kind: it.kind, ll: it.ll, name: it.name, angle: it.ang });
      if (b && it.modules) b.modules = sanitizeModules(b.kind, it.modules);
    }
  }
}

// 港湾・空港の敷地フットプリント（半幅 hw, 半奥行 hd km）
export const HUB_FOOTPRINTS = {
  port: { hw: 0.145, hd: 0.145 },
  airport: { hw: 0.415, hd: 0.145 },
};

// 配置プレビュー用：敷地の外形と滑走路（経緯度リング）
export function hubFootprintPreview(kind, ll, angleDeg = 0) {
  const fp = HUB_FOOTPRINTS[kind];
  if (!fp) return [];
  const [cx, cy] = toXY(ll);
  const ang = (angleDeg * Math.PI) / 180;
  const out = [{ part: 'site', ring: boxPolyR(cx, cy, 0, 0, fp.hw * 2, fp.hd * 2, ang)[0] }];
  if (kind === 'airport') out.push({ part: 'runway', ring: boxPolyR(cx, cy, 0, -0.058, 0.74, 0.068, ang)[0] });
  return out;
}

// ハブ（港湾・空港）の事前抽出＋回転三角関数キャッシュ（全ノード反復・毎回の cos/sin を排除）
const hubCacheByGraph = new WeakMap();
function getHubFootprints(graph) {
  if (!graph?.nodes || graph.nodes.size === 0) return null;
  const ver = graph._version ?? -1;
  let cached = hubCacheByGraph.get(graph);
  if (cached && cached.ver === ver) {
    // 角度が直接変更された場合も検知
    let angOk = true;
    for (let i = 0; i < cached.items.length; i++) {
      if ((cached.items[i].node.angle || 0) !== cached.items[i].angDeg) { angOk = false; break; }
    }
    if (angOk) return cached;
  }
  const items = [];
  for (const node of graph.nodes.values()) {
    const fp = HUB_FOOTPRINTS[node.kind];
    if (!fp) continue;
    const xy = node.xy || toXY(node.ll);
    const angDeg = node.angle || 0;
    const a = -(angDeg * Math.PI) / 180;
    const maxR = Math.hypot(fp.hw, fp.hd) + 0.05;
    items.push({
      node,
      x: xy[0],
      y: xy[1],
      hw: fp.hw,
      hd: fp.hd,
      angDeg,
      hasAng: !!angDeg,
      c: Math.cos(a),
      sn: Math.sin(a),
      maxR,
    });
  }
  cached = { ver, items, geo: null };
  hubCacheByGraph.set(graph, cached);
  return cached;
}

// 矩形 [x0..x1, y0..y1] 付近に港湾・空港の敷地が存在し得るかを O(ハブ数) で粗判定
export function hasHubNearBox(graph, x0, y0, x1, y1, padKm = 0.015) {
  const hc = getHubFootprints(graph);
  if (!hc || hc.items.length === 0) return false;
  const items = hc.items;
  for (let i = 0; i < items.length; i++) {
    const h = items[i];
    const r = h.maxR + padKm;
    if (h.x + r >= x0 && h.x - r <= x1 && h.y + r >= y0 && h.y - r <= y1) return true;
  }
  return false;
}

// 港湾・空港の敷地内に既存プロシージャル建物が重ならないよう判定する
export function isInsideHubFootprint(graph, x, y, padKm = 0.015) {
  const hc = getHubFootprints(graph);
  if (!hc || hc.items.length === 0) return false;
  const items = hc.items;
  for (let i = 0; i < items.length; i++) {
    const h = items[i];
    const rx = x - h.x;
    const ry = y - h.y;
    const r = h.maxR + padKm;
    if (rx < -r || rx > r || ry < -r || ry > r) continue;
    let lx = rx, ly = ry;
    if (h.hasAng) {
      lx = rx * h.c - ry * h.sn;
      ly = rx * h.sn + ry * h.c;
    }
    if (Math.abs(lx) <= h.hw + padKm && Math.abs(ly) <= h.hd + padKm) {
      return true;
    }
  }
  return false;
}

// 港湾・空港ノード（初期ゲートウェイ含む）の 2.5D 複合施設モデル（埠頭・ガントリークレーン・滑走路・管制塔等）
export function buildHubBuildingsGeoJSON(graph) {
  const hc = getHubFootprints(graph);
  if (!hc) return { type: 'FeatureCollection', features: [] };
  if (hc.geo) return hc.geo;
  const features = [];

  for (let idx = 0; idx < hc.items.length; idx++) {
    const node = hc.items[idx].node;
    const [cx, cy] = node.xy || toXY(node.ll);
    const ang = ((node.angle || 0) * Math.PI) / 180;
    const pushBox = (dx, dy, w, d, h, base, color) => {
      features.push({
        type: 'Feature',
        properties: { nodeId: node.id, kind: node.kind, h, base, color },
        geometry: { type: 'Polygon', coordinates: boxPolyR(cx, cy, dx, dy, w, d, ang) },
      });
    };
    const pushNgon = (dx, dy, rx, ry, h, base, color, sides = 12) => {
      features.push({
        type: 'Feature',
        properties: { nodeId: node.id, kind: node.kind, h, base, color },
        geometry: { type: 'Polygon', coordinates: ngonPolyR(cx, cy, dx, dy, rx, ry, sides, ang) },
      });
    };

    if (node.kind === 'port') {
      // コンクリート埠頭・桟橋ベース
      pushBox(0, 0, 0.25, 0.16, 3.0, 0, '#cbd5e1');
      pushBox(-0.07, -0.095, 0.05, 0.055, 2.8, 0, '#94a3b8');
      pushBox(0.06, -0.095, 0.05, 0.055, 2.8, 0, '#94a3b8');
      // 旅客フェリーターミナル（ブルーガラス＋白い屋根）
      pushBox(-0.068, 0.025, 0.088, 0.056, 17, 3.0, '#0ea5e9');
      pushBox(-0.068, 0.025, 0.094, 0.062, 20, 17, '#f8fafc');
      pushNgon(-0.068, 0.025, 0.022, 0.022, 26, 20, '#38bdf8', 10);
      // 物流倉庫×2
      pushBox(0.055, 0.036, 0.092, 0.044, 14, 3.0, '#475569');
      pushBox(0.055, 0.036, 0.086, 0.036, 16.5, 14, '#e2e8f0');
      pushBox(0.065, -0.014, 0.066, 0.032, 12, 3.0, '#334155');
      // カラフルなコンテナヤード
      pushBox(-0.015, -0.038, 0.036, 0.016, 10, 3.0, '#dc2626');
      pushBox(0.026, -0.038, 0.032, 0.016, 12, 3.0, '#2563eb');
      pushBox(-0.012, -0.058, 0.032, 0.014, 8.5, 3.0, '#f59e0b');
      pushBox(0.028, -0.058, 0.028, 0.014, 10.5, 3.0, '#10b981');
      // 紅白ガントリークレーン×2（脚＋高架ブーム）
      for (const gx of [-0.07, 0.06]) {
        pushBox(gx - 0.012, -0.088, 0.008, 0.014, 42, 2.8, '#dc2626');
        pushBox(gx + 0.012, -0.088, 0.008, 0.014, 42, 2.8, '#dc2626');
        pushBox(gx, -0.095, 0.016, 0.062, 39, 33, '#ef4444');
        pushBox(gx, -0.088, 0.032, 0.016, 46, 42, '#f8fafc');
      }
      // 港湾管制マスト／灯台
      pushNgon(-0.11, 0.052, 0.01, 0.01, 32, 3.0, '#f8fafc', 8);
      pushNgon(-0.11, 0.052, 0.012, 0.012, 37, 32, '#ef4444', 8);
    } else if (node.kind === 'airport') {
      // 空港敷地エプロン・誘導路
      pushBox(0, 0, 0.78, 0.24, 2.0, 0, '#cbd5e1');
      // 長大アスファルト滑走路＋白線センターライン
      pushBox(0, -0.058, 0.74, 0.068, 2.8, 2.0, '#334155');
      for (const rx of [-0.30, -0.18, -0.06, 0.06, 0.18, 0.30]) {
        pushBox(rx, -0.058, 0.055, 0.008, 3.3, 2.8, '#f8fafc');
      }
      // 誘導路
      pushBox(0, 0.004, 0.56, 0.026, 2.6, 2.0, '#64748b');
      // メイン旅客ターミナル（白大屋根＋シアンガラス＋搭乗ブリッジ翼）
      pushBox(-0.02, 0.066, 0.24, 0.058, 20, 2.0, '#0ea5e9');
      pushBox(-0.02, 0.066, 0.252, 0.064, 24, 20, '#f8fafc');
      pushBox(-0.02, 0.066, 0.11, 0.038, 29, 24, '#38bdf8');
      // 搭乗フィンガー／ボーディングブリッジ×3
      for (const jx of [-0.10, -0.02, 0.06]) {
        pushBox(jx, 0.028, 0.018, 0.034, 13, 2.0, '#1d4ed8');
      }
      // 管制塔（白シャフト＋八角ガラス管制室＋白いレーダードーム）
      pushNgon(0.155, 0.066, 0.014, 0.014, 48, 2.0, '#e2e8f0', 8);
      pushNgon(0.155, 0.066, 0.024, 0.024, 60, 48, '#0284c7', 8);
      pushNgon(0.155, 0.066, 0.013, 0.013, 68, 60, '#f8fafc', 10);
      // 大型格納庫
      pushBox(-0.23, 0.064, 0.11, 0.066, 20, 2.0, '#475569');
      pushBox(-0.23, 0.064, 0.104, 0.054, 24, 20, '#cbd5e1');
    }
  }

  hc.geo = { type: 'FeatureCollection', features };
  return hc.geo;
}

