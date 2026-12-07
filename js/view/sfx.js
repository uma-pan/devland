// 実音風の効果音シンセサイザ（Web Audio）。外部の音声ファイルは使わず、すべてその場で合成する
// ・金属の鳴り（レール・犬釘・踏切・硬貨・チャイム）は実測に近い固有振動数比のモーダル合成
// ・砕石・瓦礫・砂利は JS で生成する粒状ノイズ（毎回ちがう音になる）
// ・残響は屋外（建物の反射）と駅コンコースの 2 種類のインパルス応答をその場で生成
// AudioContext / OfflineAudioContext のどちらでも動く（試聴用の書き出しにも使う）。DOM 非依存

const R = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const logR = (a, b) => Math.exp(R(Math.log(a), Math.log(b)));

// ---------- ノイズ素材（ループの継ぎ目はクロスフェードで消す） ----------
function makeNoise(ctx, seconds = 4) {
  const SR = ctx.sampleRate;
  const len = Math.floor(SR * seconds);
  const xf = Math.floor(SR * 0.05);
  const out = {};
  for (const color of ['white', 'pink', 'brown']) {
    const buf = ctx.createBuffer(2, len, SR);
    for (let ch = 0; ch < 2; ch++) {
      const tmp = new Float32Array(len + xf);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
      for (let i = 0; i < tmp.length; i++) {
        const w = Math.random() * 2 - 1;
        if (color === 'white') tmp[i] = w * 0.5;
        else if (color === 'pink') {
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
          b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
          tmp[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
          b6 = w * 0.115926;
        } else {
          last = (last + 0.02 * w) / 1.02;
          tmp[i] = last * 3.5;
        }
      }
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = tmp[i];
      for (let i = 0; i < xf; i++) {
        const a = i / xf;
        d[i] = tmp[i] * a + tmp[len + i] * (1 - a);
      }
    }
    out[color] = buf;
  }
  return out;
}

// ---------- 残響（インパルス応答） ----------
// 尾部は時間とともに暗くなる（高域ほど早く減衰する）拡散ノイズ。屋外は建物の反射を早期反射として入れる
function makeIR(ctx, { seconds, t60, pre = 0.01, lpFrom = 8000, lpTo = 1500, early = [], density = 1 }) {
  const SR = ctx.sampleRate;
  const len = Math.floor(SR * seconds);
  const buf = ctx.createBuffer(2, len, SR);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let y = 0;
    const p0 = Math.floor(pre * SR);
    for (let i = p0; i < len; i++) {
      const t = (i - p0) / SR;
      const fc = lpFrom * Math.pow(lpTo / lpFrom, Math.min(1, t / t60));
      const a = 1 - Math.exp((-2 * Math.PI * fc) / SR);
      const n = Math.random() < density ? Math.random() * 2 - 1 : 0;
      y += a * (n - y);
      const fadeIn = Math.min(1, t / 0.012);
      d[i] = y * Math.exp((-6.9 * t) / t60) * fadeIn * 0.6;
    }
    for (const [tt, amp, side] of early) {
      if (side === 'L' && ch === 1) continue;
      if (side === 'R' && ch === 0) continue;
      const s = Math.floor(tt * SR);
      for (let k = 0; k < Math.floor(0.003 * SR) && s + k < len; k++) d[s + k] += (Math.random() * 2 - 1) * amp * (1 - k / (0.003 * SR));
    }
  }
  return buf;
}

// RBJ バンドパス（ピーク 0dB）を JS で直接かけた粒の雲。数百粒でもノードは 1 個で済む
function grainBuffer(ctx, { count, span, fLo, fHi, Q = 2, dLo = 0.003, dHi = 0.012, gLo = 0.3, gHi = 1, shape = () => 1, lowShelf = 0 }) {
  const SR = ctx.sampleRate;
  const len = Math.ceil((span + dHi * 6 + 0.02) * SR);
  const buf = ctx.createBuffer(1, len, SR);
  const d = buf.getChannelData(0);
  for (let i = 0; i < count; i++) {
    const u = Math.random();
    if (Math.random() > shape(u)) continue;
    const start = Math.floor(u * span * SR);
    const dec = R(dLo, dHi);
    const amp = R(gLo, gHi);
    const f = logR(fLo, fHi);
    const w0 = (2 * Math.PI * Math.min(f, SR * 0.45)) / SR;
    const alpha = Math.sin(w0) / (2 * Q);
    const cw = Math.cos(w0);
    const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, lp = 0;
    const n = Math.min(len - start, Math.floor(dec * 6 * SR));
    const tau = (dec * SR) / 5;
    const att = Math.max(1, Math.floor(0.0005 * SR));
    const k2 = Math.sqrt(Q) * 2.2;
    for (let k = 0; k < n; k++) {
      const x = Math.random() * 2 - 1;
      const y = (alpha * x - alpha * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      const e = (k < att ? k / att : 1) * Math.exp(-k / tau);
      let v = y * e * amp * k2;
      if (lowShelf) { lp += 0.02 * (x * e * amp - lp); v += lp * lowShelf; }
      d[start + k] += v;
    }
  }
  return buf;
}

export function createSfx(ctx) {
  const SR = ctx.sampleRate;
  const N = makeNoise(ctx);
  const IR = {
    outdoor: makeIR(ctx, {
      seconds: 1.6, t60: 1.1, pre: 0.012, lpFrom: 6500, lpTo: 1200, density: 0.35,
      early: [[0.019, 0.5, 'L'], [0.031, 0.42, 'R'], [0.047, 0.33, 'L'], [0.068, 0.3, 'R'], [0.093, 0.22, 'L'], [0.121, 0.18, 'R'], [0.16, 0.12, 'B']],
    }),
    hall: makeIR(ctx, { seconds: 3.2, t60: 2.4, pre: 0.022, lpFrom: 7000, lpTo: 2200, density: 1, early: [[0.027, 0.3, 'L'], [0.041, 0.28, 'R'], [0.059, 0.22, 'B']] }),
  };
  const SOFT = (() => {
    const c = new Float32Array(1024);
    for (let i = 0; i < c.length; i++) { const x = (i / (c.length - 1)) * 2 - 1; c[i] = Math.tanh(x * 2.2) / Math.tanh(2.2); }
    return c;
  })();

  // ---------- 基本部品 ----------
  // 継続音ボイスの生成中は、長時間鳴らす音源を集めておき dispose() でまとめて止める
  let collect = null;
  const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  function filt(type, f, Q = 0.707, gain = 0) {
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = Math.min(f, SR * 0.45);
    b.Q.value = Q;
    if (gain) b.gain.value = gain;
    return b;
  }
  function nsrc(color, t, dur, rate = 1) {
    const s = ctx.createBufferSource();
    s.buffer = N[color];
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(t, Math.random() * (s.buffer.duration - 0.2));
    if (Number.isFinite(dur)) s.stop(t + dur);
    if (collect) collect.push(s);
    return s;
  }
  // 振幅変調：ゲインが [1-depth, 1] の間を rate Hz で揺れるノード（エンベロープとは別段にする）
  function amNode(t, dur, rate, depth, type = 'sine') {
    const n = g(1 - depth / 2);
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = rate;
    o.connect(g(depth / 2)).connect(n.gain);
    o.start(t);
    if (Number.isFinite(dur)) o.stop(t + dur);
    if (collect) collect.push(o);
    n.lfo = o;
    return n;
  }
  // 指数減衰（decay 秒でほぼ無音）の打撃エンベロープ
  function hitEnv(node, t, peak, attack, decay) {
    const p = node.gain;
    p.setValueAtTime(0, t);
    p.linearRampToValueAtTime(peak, t + attack);
    p.setTargetAtTime(0, t + attack, Math.max(0.0004, decay / 5));
    return t + attack + decay * 1.25 + 0.01;
  }
  // AD + 持続 + リリース
  function sustainEnv(node, t, peak, attack, hold, release) {
    const p = node.gain;
    p.setValueAtTime(0, t);
    p.linearRampToValueAtTime(peak, t + attack);
    p.setValueAtTime(peak, t + attack + hold);
    p.setTargetAtTime(0, t + attack + hold, release / 4);
    return t + attack + hold + release * 1.3;
  }
  // 出力先（定位・距離のこもり・屋外残響・ホール残響）
  function place(out, o = {}, wet = 0, hall = 0) {
    const bus = g(o.gain ?? 1);
    let n = bus;
    if (o.lp && o.lp < 18000) { const f = filt('lowpass', o.lp, 0.6); n.connect(f); n = f; }
    if (o.pan) { const p = ctx.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); n.connect(p); n = p; }
    n.connect(out.dry);
    const w = wet * (o.wetMul ?? 1);
    if (w && out.wet) n.connect(g(w)).connect(out.wet);
    if (hall && out.hall) n.connect(g(hall)).connect(out.hall);
    return bus;
  }
  // モーダル合成：固有振動数比 ratios・振幅 amps・減衰時間 decays（秒）の正弦波の束
  function modal(dst, t, { f0, ratios, amps, decays, attack = 0.0012, gain = 0.2, detune = 0.004, bend = 0 }) {
    const bus = g(gain);
    bus.connect(dst);
    let end = t;
    for (let i = 0; i < ratios.length; i++) {
      const f = f0 * ratios[i] * (1 + R(-detune, detune));
      if (f > SR * 0.45 || f < 20) continue;
      const o = ctx.createOscillator();
      if (bend) {
        o.frequency.setValueAtTime(f * (1 + bend), t);
        o.frequency.exponentialRampToValueAtTime(f, t + 0.04);
      } else o.frequency.value = f;
      const e = g(0);
      const stop = hitEnv(e, t, amps[i] ?? 0.3, attack, decays[i] ?? 0.2);
      o.connect(e).connect(bus);
      o.start(t);
      o.stop(stop);
      end = Math.max(end, stop);
    }
    return end;
  }
  function noiseHit(dst, t, { color = 'white', attack = 0.0006, decay = 0.02, gain = 0.3, type = 'bandpass', f = 1000, Q = 1, f2 = 0, hp = 0 }) {
    const dur = attack + decay * 1.3 + 0.02;
    const s = nsrc(color, t, dur);
    const bf = filt(type, f, Q);
    if (f2) bf.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const e = g(0);
    hitEnv(e, t, gain, attack, decay);
    let n = s.connect(bf);
    if (hp) n = n.connect(filt('highpass', hp, 0.7));
    n.connect(e).connect(dst);
    return t + dur;
  }
  function thump(dst, t, { f0 = 100, f1 = 45, dur = 0.25, gain = 0.5, drive = 1.6, click = 0.25 }) {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const pre = g(drive);
    const sh = ctx.createWaveShaper();
    sh.curve = SOFT;
    const e = g(0);
    const end = hitEnv(e, t, gain, 0.003, dur);
    o.connect(pre).connect(sh).connect(e).connect(dst);
    o.start(t);
    o.stop(end);
    if (click) noiseHit(dst, t, { type: 'lowpass', f: 2500, Q: 0.5, decay: 0.01, gain: gain * click });
    return end;
  }
  function grains(dst, t, opts, gain = 0.5, filterType = null, f = 0) {
    const s = ctx.createBufferSource();
    s.buffer = grainBuffer(ctx, opts);
    const gg = g(gain);
    let n = s;
    if (filterType) { const bf = filt(filterType, f, 0.7); n.connect(bf); n = bf; }
    n.connect(gg).connect(dst);
    s.start(t);
    return t + s.buffer.duration;
  }
  function osc(type, f) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    if (collect) collect.push(o);
    return o;
  }
  function disposeAll(nodes, outNode, t) {
    for (const n of nodes) { try { n.stop(t + 0.6); } catch { /* 停止済み */ } }
    setTimeout(() => { try { outNode.disconnect(); } catch { /* 切断済み */ } }, Math.max(0, (t - ctx.currentTime + 0.8) * 1000));
  }
  // 鋼材（はり）の曲げ振動の固有振動数比（自由端）
  const BEAM = [1, 2.756, 5.404, 8.933, 13.344];

  // ================= 効果音 =================
  const lib = {};

  // スナップ：ラッチが噛み合う「カチッ」。鉄道は金属的に高く、道路は鈍く低い
  lib.snap = (out, t, o = {}) => {
    const b = place(out, { gain: 0.5, ...o }, 0.04);
    const rail = o.kind === 'rail';
    const k = R(0.94, 1.06);
    noiseHit(b, t, { decay: 0.0035, gain: 0.32, type: 'highpass', f: rail ? 2600 : 1300, Q: 0.7 });
    modal(b, t, { f0: (rail ? 2650 : 980) * k, ratios: [1, 2.71, 4.93], amps: [1, 0.45, 0.22], decays: rail ? [0.055, 0.03, 0.014] : [0.03, 0.012, 0.006], gain: rail ? 0.07 : 0.085 });
    const t2 = t + R(0.007, 0.012);
    noiseHit(b, t2, { decay: 0.005, gain: 0.16, type: 'bandpass', f: rail ? 4300 : 1900, Q: 1.3 });
  };

  // UI のボタン：やわらかい「トッ」
  lib.click = (out, t, o = {}) => {
    const b = place(out, { gain: 0.35, ...o });
    noiseHit(b, t, { decay: 0.006, gain: 0.25, type: 'bandpass', f: R(1400, 1700), Q: 1.4 });
    modal(b, t, { f0: R(1050, 1200), ratios: [1, 2.3], amps: [1, 0.3], decays: [0.018, 0.008], gain: 0.05 });
  };

  // 線路の敷設：レールを砕石の上に落とす「ガシャン」→ 枕木の鈍い響き → 犬釘を打つ「カーン、カーン」
  lib.layRail = (out, t, o = {}) => {
    const under = o.grade === 'underground';
    const elev = o.grade === 'elevated';
    const slab = o.kind === 'shinkansen' || o.kind === 'subway' || under || elev;
    const b = place(out, { gain: 0.8, lp: under ? 1600 : o.lp, ...o, ...(under ? { lp: 1600 } : {}) }, under ? 0.15 : 0.32, under ? 0.45 : 0);
    // レール 2 本が少しずれて落ちる
    for (let r = 0; r < 2; r++) {
      const tr = t + r * R(0.035, 0.06);
      thump(b, tr, { f0: R(105, 125), f1: 50, dur: 0.22, gain: 0.42, click: 0.5 });
      modal(b, tr + 0.002, { f0: R(830, 990), ratios: BEAM, amps: [0.7, 1, 0.55, 0.3, 0.15], decays: [1.0, 0.8, 0.5, 0.3, 0.18], gain: 0.085, detune: 0.006 });
      modal(b, tr + 0.002, { f0: R(170, 200), ratios: [1, 2.4], amps: [1, 0.4], decays: [0.28, 0.12], gain: 0.12 });
    }
    // 砕石が崩れる（スラブ軌道はコンクリートの鈍い音だけ）
    if (!slab) {
      grains(b, t + 0.01, { count: 160, span: 0.55, fLo: 700, fHi: 5200, Q: 2.5, dLo: 0.003, dHi: 0.016, shape: (u) => Math.pow(1 - u, 0.7) }, 0.11);
    } else {
      thump(b, t + 0.015, { f0: 80, f1: 40, dur: 0.3, gain: 0.3, click: 0.2 });
      modal(b, t + 0.02, { f0: R(120, 150), ratios: [1, 2.3, 3.9], amps: [1, 0.5, 0.25], decays: [0.45, 0.22, 0.1], gain: 0.1 });
    }
    // 犬釘・締結装置を打つ
    const strikes = clamp(Math.round(2 + (o.lengthKm || 0) * 0.6), 2, 4);
    let ts = t + R(0.38, 0.45);
    for (let i = 0; i < strikes; i++) {
      const f0 = R(1850, 2250);
      noiseHit(b, ts, { decay: 0.008, gain: 0.32, type: 'highpass', f: 1600, Q: 0.8 });
      modal(b, ts, { f0, ratios: [1, 2.05, 3.27, 4.63], amps: [1, 0.55, 0.35, 0.18], decays: [0.32, 0.15, 0.08, 0.045], gain: 0.1 });
      thump(b, ts, { f0: 230, f1: 140, dur: 0.035, gain: 0.18, click: 0 });
      ts += R(0.21, 0.29);
    }
    return ts + 1;
  };

  // 道路の敷設：アスファルトを落とす「ドサッ」と砂利 → フィニッシャーのディーゼル音 → ローラーの振動 → 湯気
  lib.layRoad = (out, t, o = {}) => {
    const under = o.grade === 'underground';
    const elev = o.grade === 'elevated';
    const b = place(out, { gain: 0.8, ...o, ...(under ? { lp: 1300 } : {}) }, under ? 0.12 : 0.28, under ? 0.5 : 0);
    thump(b, t, { f0: 78, f1: 38, dur: 0.38, gain: 0.5, click: 0.35 });
    grains(b, t + 0.01, { count: 220, span: 0.75, fLo: 450, fHi: 3200, Q: 1.6, dLo: 0.004, dHi: 0.014, shape: (u) => Math.sin(Math.PI * Math.min(1, u * 1.4 + 0.05)) }, 0.09);
    // ディーゼル（2 気筒分ずらしてうなり）
    const dur = 1.2;
    const eng = g(0);
    const lp = filt('lowpass', 260, 1.4);
    for (const f of [R(44, 48), R(44, 48) * 1.012, R(88, 96)]) {
      const os = ctx.createOscillator();
      os.type = 'sawtooth';
      os.frequency.value = f;
      os.connect(lp);
      os.start(t + 0.05);
      os.stop(t + dur + 0.8);
    }
    const fire = amNode(t + 0.05, dur + 0.8, R(21, 25), 0.6); // 燃焼の脈動
    lp.connect(fire).connect(eng).connect(b);
    sustainEnv(eng, t + 0.05, 0.05, 0.18, dur * 0.6, 0.5);
    // 振動ローラー
    const rol = nsrc('brown', t + 0.15, dur + 0.8);
    const rlp = filt('lowpass', 150, 0.9);
    const rg = g(0);
    rol.connect(rlp).connect(amNode(t + 0.15, dur + 0.9, R(10, 12.5), 0.5)).connect(rg).connect(b);
    sustainEnv(rg, t + 0.15, 0.32, 0.12, dur * 0.55, 0.45);
    // 熱いアスファルトの湯気「シュー」
    const st = nsrc('pink', t + 0.3, 1.6);
    const sg = g(0);
    st.connect(filt('highpass', 2600, 0.6)).connect(sg).connect(b);
    sustainEnv(sg, t + 0.3, 0.03, 0.35, 0.3, 0.7);
    if (elev) {
      // 高架：橋桁をクレーンで据える鈍い金属音
      modal(b, t + 0.12, { f0: R(135, 155), ratios: BEAM, amps: [1, 0.6, 0.3, 0.15, 0.08], decays: [0.9, 0.6, 0.35, 0.2, 0.1], gain: 0.13 });
      thump(b, t + 0.12, { f0: 60, f1: 32, dur: 0.4, gain: 0.35 });
    }
    return t + dur + 1.5;
  };

  // 撤去：コンクリートが割れる → 崩れ落ちる → 瓦礫がこぼれる → 土ぼこり。線路はレールが放られる金属音つき
  lib.demolish = (out, t, o = {}) => {
    const size = clamp(o.size ?? 0.5, 0.1, 1);
    const b = place(out, { gain: 0.85, ...o }, 0.35);
    for (let i = 0; i < 3 + Math.round(size * 2); i++) {
      noiseHit(b, t + R(0, 0.12), { decay: R(0.015, 0.045), gain: R(0.25, 0.45), type: 'bandpass', f: R(900, 2600), Q: 0.9 });
    }
    thump(b, t + 0.05, { f0: 62, f1: 30, dur: 0.45 + size * 0.2, gain: 0.55 + size * 0.15, click: 0.3 });
    const rumble = nsrc('brown', t + 0.05, 1.4);
    const rg = g(0);
    rumble.connect(filt('lowpass', 280, 0.8)).connect(rg).connect(b);
    hitEnv(rg, t + 0.05, 0.42 * size + 0.15, 0.03, 0.8);
    grains(b, t + 0.08, { count: Math.round(160 + 140 * size), span: 1.1, fLo: 500, fHi: 4200, Q: 1.8, dLo: 0.004, dHi: 0.02, shape: (u) => Math.exp(-u * 3.2) }, 0.12);
    // 大きめの破片がぶつかる「コン」
    for (let i = 0; i < 4 + Math.round(size * 4); i++) {
      modal(b, t + 0.1 + Math.pow(Math.random(), 1.6) * 0.9, { f0: R(260, 560), ratios: [1, 2.2, 3.7], amps: [1, 0.5, 0.25], decays: [0.09, 0.05, 0.03], gain: R(0.04, 0.09) });
    }
    const dust = nsrc('pink', t + 0.1, 2);
    const dg = g(0);
    dust.connect(filt('bandpass', 650, 0.5)).connect(dg).connect(b);
    sustainEnv(dg, t + 0.1, 0.07, 0.25, 0.2, 1.1);
    if (o.kind === 'rail') {
      for (let i = 0; i < 2; i++) {
        modal(b, t + 0.25 + i * R(0.18, 0.3), { f0: R(800, 1000), ratios: BEAM, amps: [0.7, 1, 0.5, 0.3, 0.15], decays: [0.8, 0.6, 0.4, 0.25, 0.15], gain: 0.07, detune: 0.008 });
      }
    }
    return t + 2.2;
  };

  // 建物の建設：鉄骨を据える「ゴーン」、インパクトレンチ「ダダダッ」、コンクリート打設
  lib.construct = (out, t, o = {}) => {
    const b = place(out, { gain: 0.8, ...o }, 0.35);
    thump(b, t, { f0: 70, f1: 36, dur: 0.35, gain: 0.45 });
    modal(b, t + 0.01, { f0: R(240, 290), ratios: BEAM, amps: [1, 0.7, 0.4, 0.2, 0.1], decays: [1.3, 0.8, 0.45, 0.25, 0.12], gain: 0.12, detune: 0.005 });
    // インパクトレンチ
    for (let k = 0; k < 2; k++) {
      const tw = t + 0.55 + k * R(0.45, 0.6);
      const ww = ctx.createOscillator();
      ww.type = 'sawtooth';
      ww.frequency.value = R(62, 75);
      const bp = filt('bandpass', R(1000, 1400), 1.6);
      const wg = g(0);
      const end = sustainEnv(wg, tw, 0.11, 0.01, R(0.25, 0.4), 0.05);
      ww.connect(bp).connect(amNode(tw, end - tw, R(26, 32), 0.85, 'square')).connect(wg).connect(b);
      ww.start(tw); ww.stop(end);
    }
    grains(b, t + 0.2, { count: 120, span: 1.0, fLo: 300, fHi: 1800, Q: 1.2, dLo: 0.006, dHi: 0.02, shape: (u) => 1 - u * 0.6 }, 0.07);
    for (let i = 0; i < 3; i++) {
      modal(b, t + 1.4 + i * R(0.2, 0.32), { f0: R(1700, 2100), ratios: [1, 2.1, 3.4], amps: [1, 0.5, 0.25], decays: [0.18, 0.08, 0.04], gain: 0.05 });
    }
    return t + 2.6;
  };

  // 駅の開業：コンコースに響くビブラフォン風の 3 音チャイム → ざわめき → 遠くで電車の警笛「ファーン」
  lib.stationOpen = (out, t, o = {}) => {
    const b = place(out, { gain: 0.8, ...o }, 0.15, 0.55);
    // 構内放送スピーカーの帯域
    const pa = filt('highpass', 280, 0.7);
    const pk = filt('peaking', 2400, 1, 3.5);
    const plp = filt('lowpass', 6500, 0.7);
    pa.connect(pk).connect(plp).connect(b);
    const notes = o.shinkansen ? [783.99, 1046.5, 1318.5, 1567.98] : [659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      const tn = t + i * 0.36;
      const nb = amNode(tn, 2.8, 5.2, 0.35);
      nb.connect(pa);
      modal(nb, tn, { f0: f, ratios: [1, 3.93, 9.54], amps: [1, 0.22, 0.07], decays: [2.2, 0.55, 0.18], gain: 0.16, detune: 0.001 });
      noiseHit(nb, tn, { decay: 0.006, gain: 0.05, type: 'bandpass', f: 3000, Q: 1 });
    });
    // ざわめき（音声のフォルマント帯を不規則に揺らす）
    const crowd = g(0);
    for (const [f, q] of [[450, 3], [900, 3.5], [1500, 4], [2600, 4]]) {
      const s = nsrc('pink', t, 5);
      const bp = filt('bandpass', f, q);
      s.connect(bp).connect(amNode(t, 5, R(2, 4.5), 0.8)).connect(g(0.4)).connect(crowd);
    }
    const cb = place(out, { gain: 0.6, ...o }, 0, 0.6);
    crowd.connect(cb);
    sustainEnv(crowd, t, 0.09, 0.8, 1.8, 1.4);
    // 遠くの電車の警笛（タイフォン風の空気笛）
    lib.horn(out, t + 1.55, { ...o, gain: (o.gain ?? 1) * 0.55, wetMul: 1.6 });
    return t + 5;
  };

  // 電車の空気笛「ファーン」：2 本の管のうなり・立ち上がりの音程のしゃくり・管の共鳴
  lib.horn = (out, t, o = {}) => {
    const b = place(out, { gain: 0.6, ...o }, 0.45);
    const f = o.f || R(345, 362);
    const len = o.len || R(0.55, 0.7);
    const hg = g(0);
    const bp = filt('bandpass', 950, 1.1);
    const pk = filt('peaking', 2300, 1.2, 6);
    const lp = filt('lowpass', 5200, 0.7);
    for (const m of [1, 1.0045, 2.002]) {
      const os = ctx.createOscillator();
      os.type = 'sawtooth';
      os.frequency.setValueAtTime(f * m * 0.965, t);
      os.frequency.exponentialRampToValueAtTime(f * m, t + 0.07);
      const og = g(m > 2 ? 0.25 : 0.5);
      os.connect(og).connect(bp);
      os.start(t);
      os.stop(t + len + 0.6);
    }
    const air = nsrc('pink', t, len + 0.5);
    const ag = g(0.08);
    air.connect(filt('bandpass', 1800, 0.8)).connect(ag).connect(bp);
    bp.connect(pk).connect(lp).connect(hg).connect(b);
    sustainEnv(hg, t, 0.33, 0.06, len, 0.22);
    return t + len + 0.8;
  };

  // 硬貨：円板の固有振動（ベッセル関数比に近い）＋ はね返りで間隔が詰まっていく
  lib.coins = (out, t, o = {}) => {
    const b = place(out, { gain: 0.7, ...o }, 0.12);
    const n = clamp(o.count ?? 4, 2, 8);
    let tc = t;
    for (let c = 0; c < n; c++) {
      const f0 = R(3100, 4700);
      let gap = R(0.06, 0.09);
      let amp = R(0.7, 1);
      const bounces = 2 + Math.floor(Math.random() * 3);
      let tb = tc;
      for (let k = 0; k < bounces; k++) {
        noiseHit(b, tb, { decay: 0.002, gain: 0.18 * amp, type: 'highpass', f: 5000, Q: 0.7 });
        modal(b, tb, { f0: f0 * R(0.995, 1.005), ratios: [1, 1.594, 2.136, 2.653, 3.156], amps: [1, 0.7, 0.55, 0.4, 0.25], decays: [0.38, 0.3, 0.22, 0.16, 0.1].map((d) => d * (0.5 + amp * 0.5)), gain: 0.05 * amp });
        tb += gap;
        gap *= R(0.55, 0.7);
        amp *= R(0.45, 0.6);
      }
      tc += R(0.05, 0.14);
    }
    return tc + 0.6;
  };

  // 実績・称号：グロッケン（鉄琴）の上行アルペジオ
  lib.fanfare = (out, t, o = {}) => {
    const b = place(out, { gain: 0.6, ...o }, 0.1, 0.4);
    [1046.5, 1318.5, 1567.98, 2093].forEach((f, i) => {
      modal(b, t + i * 0.11, { f0: f, ratios: [1, 2.756, 5.404], amps: [1, 0.35, 0.12], decays: [1.6, 0.45, 0.15], gain: 0.09 });
      noiseHit(b, t + i * 0.11, { decay: 0.004, gain: 0.05, type: 'highpass', f: 4000, Q: 0.7 });
    });
    return t + 2.5;
  };

  // 空港の開港：ジェット機の離陸（タービンの高音が上がり、轟音が近づいて遠ざかる）
  lib.jet = (out, t, o = {}) => {
    const dur = 7.5;
    const b = g(o.gain ?? 0.8);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(-0.85, t);
    pan.pan.linearRampToValueAtTime(0.9, t + dur);
    b.connect(pan).connect(out.dry);
    if (out.wet) pan.connect(g(0.4)).connect(out.wet);
    const roar = g(0);
    const lp = filt('lowpass', 500, 0.6);
    lp.frequency.setValueAtTime(500, t);
    lp.frequency.linearRampToValueAtTime(2600, t + dur * 0.45);
    lp.frequency.linearRampToValueAtTime(700, t + dur);
    nsrc('brown', t, dur).connect(lp);
    const pk = nsrc('pink', t, dur);
    const pg = g(0.5);
    pk.connect(pg).connect(lp);
    lp.connect(roar).connect(b);
    roar.gain.setValueAtTime(0, t);
    roar.gain.linearRampToValueAtTime(0.18, t + 1.5);
    roar.gain.linearRampToValueAtTime(0.55, t + dur * 0.45);
    roar.gain.linearRampToValueAtTime(0.0, t + dur);
    // タービンの高音（ドップラーで下がっていく）
    const tw = g(0);
    for (const [f, a] of [[3600, 0.03], [5300, 0.018], [7400, 0.008]]) {
      const os = ctx.createOscillator();
      os.frequency.setValueAtTime(f * 0.8, t);
      os.frequency.linearRampToValueAtTime(f * 1.06, t + dur * 0.42);
      os.frequency.linearRampToValueAtTime(f * 0.9, t + dur * 0.55);
      const og = g(a);
      os.connect(og).connect(tw);
      os.start(t);
      os.stop(t + dur);
    }
    tw.connect(b);
    tw.gain.setValueAtTime(0, t);
    tw.gain.linearRampToValueAtTime(1, t + 1.2);
    tw.gain.linearRampToValueAtTime(1.2, t + dur * 0.45);
    tw.gain.linearRampToValueAtTime(0, t + dur * 0.8);
    return t + dur;
  };

  // 港の開港：大型船の汽笛（低い管の音・港に反響）
  lib.shipHorn = (out, t, o = {}) => {
    const b = place(out, { gain: 0.8, ...o }, 0.8);
    const f = R(88, 96);
    const hg = g(0);
    const bp = filt('bandpass', 380, 0.9);
    const lp = filt('lowpass', 1400, 0.7);
    for (const [m, a] of [[1, 0.5], [1.004, 0.4], [2, 0.25], [3, 0.12]]) {
      const os = ctx.createOscillator();
      os.type = 'sawtooth';
      os.frequency.setValueAtTime(f * m * 0.97, t);
      os.frequency.exponentialRampToValueAtTime(f * m, t + 0.25);
      const og = g(a);
      os.connect(og).connect(bp);
      os.start(t);
      os.stop(t + 3.6);
    }
    bp.connect(lp).connect(hg).connect(b);
    sustainEnv(hg, t, 0.45, 0.25, 2.0, 1.0);
    return t + 5;
  };

  // ================= 継続音（ボイス） =================

  // 踏切の警報音（電子音式）：2 本の警報機が少し違う高さ・半拍ずれで「カンカン」と鳴る
  class CrossingVoice {
    constructor(out, t) {
      this.bus = g(0);
      this.pan = ctx.createStereoPanner();
      this.lp = filt('lowpass', 12000, 0.6);
      const hp = filt('highpass', 420, 0.7);
      const pk = filt('peaking', 1450, 1.2, 4);
      this.in = g(1);
      this.in.connect(hp).connect(pk).connect(this.bus).connect(this.lp).connect(this.pan).connect(out.dry);
      if (out.wet) this.pan.connect(g(0.35)).connect(out.wet);
      this.f = [R(690, 710), 0];
      this.f[1] = this.f[0] * R(1.025, 1.04);
      this.period = R(0.6, 0.66);
      this.next = [t + 0.02, t + 0.02 + this.period * R(0.45, 0.55)];
    }
    update(t, { gain = 0, pan = 0, lp = 12000 }) {
      this.bus.gain.setTargetAtTime(gain, t, 0.08);
      this.pan.pan.setTargetAtTime(clamp(pan, -1, 1), t, 0.1);
      this.lp.frequency.setTargetAtTime(clamp(lp, 300, 16000), t, 0.1);
      for (let k = 0; k < 2; k++) {
        while (this.next[k] < t + 0.35) {
          const ts = Math.max(this.next[k], t);
          modal(this.in, ts, { f0: this.f[k], ratios: [1, 2.01, 2.98, 4.06, 5.2], amps: [1, 0.42, 0.3, 0.14, 0.06], decays: [0.26, 0.17, 0.11, 0.07, 0.04], gain: k ? 0.11 : 0.15, attack: 0.0015 });
          this.next[k] += this.period;
        }
      }
    }
    stop(t) { this.bus.gain.setTargetAtTime(0, t, 0.15); }
    dispose(t) { this.stop(t); disposeAll([], this.pan, t + 0.6); }
  }

  // 列車の走行音。p.traction は 'accel'（加速）/'brake'（減速）/'cruise'（惰行）
  // ・転動音：低い「ゴー」（ブラウンノイズ）＋ 車輪とレールの凹凸による中域の「シャー」（速度で帯域が上がる）
  // ・継ぎ目：台車 2 軸ずつの「タタン…タタン」。車両長と速度から打撃の間隔を出す
  // ・VVVF インバータ：低速では一定の高い搬送波音、速度とともに音程が上がるうなり（加速・減速時だけ大きい）
  // ・気動車：エンジンの脈動（加速時は回転が上がる）　・新幹線：風切り音
  class TrainVoice {
    constructor(out, t, { kind = 'rail', cars = 8 } = {}) {
      collect = this.nodes = [];
      this.kind = kind;
      this.cars = clamp(Math.round(cars), 1, 16);
      this.carLen = kind === 'shinkansen' ? 25 : kind === 'tram' ? 14 : 20;
      this.electric = kind !== 'local_rail';
      this.bus = g(0);
      this.air = filt('lowpass', 12000, 0.6);
      this.pan = ctx.createStereoPanner();
      this.bus.connect(this.air).connect(this.pan).connect(out.dry);
      if (out.wet) this.pan.connect(g(0.25)).connect(out.wet);
      // 継ぎ目の音は列車の中でも聞き手にいちばん近い点で鳴るので別に定位させる
      this.jBus = g(1);
      this.jPan = ctx.createStereoPanner();
      this.jBus.connect(this.jPan).connect(this.air);
      const T = 36000;
      this.rollF = filt('lowpass', 400, 0.7);
      this.rollG = g(0);
      nsrc('brown', t, T).connect(filt('highpass', 70, 0.7)).connect(this.rollF).connect(this.rollG).connect(this.bus);
      this.roarF = filt('bandpass', 900, 0.9);
      this.roarG = g(0);
      nsrc('pink', t, T).connect(this.roarF).connect(amNode(t, T, R(5, 8), 0.25)).connect(this.roarG).connect(this.bus);
      this.hissG = g(0);
      nsrc('white', t, T).connect(filt('bandpass', 3800, 1.1)).connect(this.hissG).connect(this.bus);
      if (this.electric) {
        this.motG = g(0);
        this.motBP = filt('bandpass', 1200, 1.8);
        const mix = g(1);
        this.mot = [[1, 'sawtooth', 0.5], [1.5, 'square', 0.2], [2, 'sawtooth', 0.28], [3, 'sine', 0.12]].map(([m, type, a]) => {
          const os = osc(type, 300 * m);
          os.connect(g(a)).connect(mix);
          os.start(t);
          os.stop(t + T);
          os._m = m;
          return os;
        });
        mix.connect(this.motBP).connect(this.motG).connect(this.bus);
        mix.connect(filt('lowpass', 900, 0.7)).connect(g(0.5)).connect(this.motG);
        this.car = osc('sine', R(1020, 1080));
        this.carF = this.car.frequency.value;
        this.carG = g(0);
        this.car.connect(this.carG).connect(this.bus);
        this.car.start(t);
        this.car.stop(t + T);
      } else {
        this.dieselG = g(0);
        this.dlp = filt('lowpass', 300, 1.1);
        this.dsl = [1, 1.5, 2].map((m) => {
          const os = osc('sawtooth', 42 * m);
          os.connect(g(m === 1 ? 0.6 : 0.3)).connect(this.dlp);
          os.start(t);
          os.stop(t + T);
          os._m = m;
          return os;
        });
        this.fire = amNode(t, T, 14, 0.55);
        this.dlp.connect(this.fire).connect(this.dieselG).connect(this.bus);
        // 排気のざらつき
        nsrc('pink', t, T).connect(filt('bandpass', 180, 1.5)).connect(g(0.6)).connect(this.fire);
      }
      if (kind === 'shinkansen') {
        this.aeroG = g(0);
        nsrc('pink', t, T).connect(filt('highpass', 500, 0.7)).connect(filt('lowpass', 6500, 0.7)).connect(this.aeroG).connect(this.bus);
      }
      // 先頭からの車軸位置（m）。台車ごとに 2 軸
      const L = this.carLen;
      this.axles = [];
      for (let c = 0; c < this.cars; c++) for (const o of [2.1, 4.2, L - 4.2, L - 2.1]) this.axles.push(c * L + o);
      this.hpDone = null;
      this.k = R(0.95, 1.05);
      // ロングレール（新幹線・地下鉄）は継ぎ目がほとんど無いので小さく
      this.jointMul = kind === 'shinkansen' ? 0.18 : kind === 'subway' ? 0.55 : 1;
      // 停車中も聞こえる送風機・補助電源のうなり
      this.idleG = g(0);
      nsrc('pink', t, T).connect(filt('bandpass', 700, 1.2)).connect(this.idleG).connect(this.air);
      if (this.electric) {
        const hum = osc('triangle', R(118, 124));
        hum.connect(g(0.25)).connect(this.idleG);
        hum.start(t);
        hum.stop(t + T);
      }
      this.H = null;
      this.tLast = t;
      collect = null;
    }
    dispose(t) {
      this.bus.gain.setTargetAtTime(0, t, 0.15);
      this.idleG.gain.setTargetAtTime(0, t, 0.15);
      this.jBus.gain.setTargetAtTime(0, t, 0.15);
      disposeAll(this.nodes, this.pan, t + 0.5);
    }
    _clack(t, gain, idx, k) {
      const lead = idx % 2 === 0;
      const a = gain * (lead ? 1 : 0.8) * R(0.85, 1.1);
      thump(this.jBus, t, { f0: R(115, 135) * k, f1: 70, dur: 0.045, gain: 0.08 * a, drive: 1.2, click: 0 });
      noiseHit(this.jBus, t, { type: 'bandpass', f: R(380, 520) * k, Q: 1.3, decay: 0.04, gain: 0.4 * a });
      noiseHit(this.jBus, t, { type: 'bandpass', f: R(1300, 1700) * k, Q: 1.6, decay: 0.012, gain: 0.22 * a });
      modal(this.jBus, t, { f0: R(1750, 2050) * k, ratios: [1, 2.63], amps: [1, 0.4], decays: [0.03, 0.012], gain: 0.025 * a });
    }
    _airRelease(t) {
      const s = nsrc('white', t, 2.2);
      const e = g(0);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(0.09, t + 0.03);
      e.gain.setTargetAtTime(0.05, t + 0.03, 0.2);
      e.gain.setTargetAtTime(0, t + 0.7, 0.35);
      const hp = filt('highpass', 2200, 0.7);
      const pk = filt('peaking', 4500, 1.5, 5);
      s.connect(hp).connect(pk).connect(e).connect(this.jBus);
      thump(this.jBus, t, { f0: 160, f1: 90, dur: 0.05, gain: 0.05, click: 0.4 });
    }
    update(t, p) {
      const kmh = Math.max(0, p.speedKmh || 0);
      const v = kmh / 3.6;
      const moving = p.moving !== false && v > 0.5;
      const near = clamp(p.gain ?? 0, 0, 1.2);
      const gain = moving ? near : 0;
      const k = 0.07;
      this.bus.gain.setTargetAtTime(gain, t, k);
      this.jBus.gain.setTargetAtTime(clamp(p.jointGain ?? near, 0, 1.2), t, k);
      this.idleG.gain.setTargetAtTime(near * (moving ? 0.02 : 0.035), t, 0.3);
      // 停車した瞬間：空気ブレーキの緩解「プシュー」
      if (this.lastKmh > 1.5 && kmh <= 1.5 && this.lastTr === 'brake' && near > 0.01) this._airRelease(t + 0.4);
      this.lastKmh = kmh;
      this.lastTr = p.traction;
      this.pan.pan.setTargetAtTime(clamp(p.pan ?? 0, -1, 1), t, k);
      this.jPan.pan.setTargetAtTime(clamp(p.jointPan ?? p.pan ?? 0, -1, 1), t, k);
      this.air.frequency.setTargetAtTime(clamp(p.lp ?? 12000, 400, 16000), t, k);
      const sp = clamp(kmh / 90, 0, 1.6);
      this.rollG.gain.setTargetAtTime(0.07 * clamp(sp, 0.12, 1.3), t, k);
      this.rollF.frequency.setTargetAtTime(180 + kmh * 3.5, t, k);
      this.roarG.gain.setTargetAtTime(0.5 * Math.pow(sp, 1.2), t, k);
      this.roarF.frequency.setTargetAtTime(500 + kmh * 7, t, k);
      this.hissG.gain.setTargetAtTime(0.03 * Math.pow(sp, 2), t, k);
      const dop = clamp(p.doppler ?? 1, 0.8, 1.2);
      const tr = p.traction || 'cruise';
      if (this.electric) {
        // 主電動機の回転に比例するうなり。新幹線は高速域まで引っ張る
        const fm = (110 + kmh * (this.kind === 'shinkansen' ? 7 : 15)) * dop;
        for (const os of this.mot) os.frequency.setTargetAtTime(Math.min(fm * os._m, SR * 0.4), t, 0.1);
        this.motBP.frequency.setTargetAtTime(Math.min(fm * 1.6, 9000), t, 0.1);
        const lvl = tr === 'accel' ? 0.055 : tr === 'brake' ? 0.035 : 0.004;
        this.motG.gain.setTargetAtTime(lvl * clamp(kmh / 8, 0.3, 1), t, 0.15);
        const low = tr !== 'cruise' ? clamp((22 - kmh) / 12, 0, 1) : 0;
        this.carG.gain.setTargetAtTime(0.02 * low, t, 0.12);
        this.car.frequency.setTargetAtTime(this.carF * dop, t, 0.12);
      } else {
        const rpm = tr === 'accel' ? 1.45 : tr === 'brake' ? 0.85 : 1.1;
        for (const os of this.dsl) os.frequency.setTargetAtTime(42 * rpm * os._m * dop, t, 0.4);
        this.fire.lfo.frequency.setTargetAtTime(14 * rpm, t, 0.4);
        this.dlp.frequency.setTargetAtTime(tr === 'accel' ? 520 : 300, t, 0.4);
        this.dieselG.gain.setTargetAtTime(tr === 'accel' ? 0.14 : 0.07, t, 0.4);
      }
      if (this.aeroG) this.aeroG.gain.setTargetAtTime(0.14 * clamp((kmh - 120) / 160, 0, 1), t, k);
      // 継ぎ目：p.headPast は聞き手にいちばん近い線路上の点を先頭が過ぎた距離（m、手前は負）。
      // その点の継ぎ目と 25m 先の継ぎ目（小さめ）を、各車軸が踏む時刻に打つ。加減速中も位置から計算するのでずれない
      // 画面上の列車は実際より速く動く（timeScale 倍）ので、先頭が継ぎ目を過ぎた後は実速度で積分して打つ
      const dtR = Math.max(0, t - this.tLast);
      this.tLast = t;
      let hp = p.headPast;
      const ts = p.timeScale ?? 1;
      if (hp != null && hp >= 0 && ts > 1.3) {
        hp = this.H == null || this.H < 0 ? Math.min(hp, 1) : this.H + v * dtR;
      }
      this.H = hp ?? null;
      if (hp == null || !moving || (p.jointGain ?? gain) < 0.002) { this.hpDone = hp ?? null; return; }
      const ahead = hp + v * 0.3;
      let from = this.hpDone;
      if (from == null || from > hp + 1 || from < hp - v * 0.6) from = hp;
      for (const [J, jg] of [[0, 1], [25, 0.28]]) {
        for (let i = 0; i < this.axles.length; i++) {
          const at = J + this.axles[i];
          if (at > from && at <= ahead) this._clack(t + Math.max(0, (at - hp) / v), jg * this.jointMul, i, this.k);
        }
      }
      this.hpDone = ahead;
    }
    stop(t) {
      this.bus.gain.setTargetAtTime(0, t, 0.2);
      this.hpDone = null;
    }
  }

  // 環境音：街（交通のざわめき・ときどき通り過ぎる車）と自然（風の息・木の葉・小鳥）
  class AmbienceVoice {
    constructor(out, t) {
      const T = 36000;
      this.cityG = g(0);
      nsrc('pink', t, T).connect(filt('lowpass', 680, 0.7)).connect(filt('highpass', 65, 0.7)).connect(this.cityG).connect(out.dry);
      this.rumbleG = g(0);
      nsrc('brown', t, T).connect(filt('lowpass', 110, 0.7)).connect(this.rumbleG).connect(out.dry);
      this.windG = g(0);
      const wbp = filt('bandpass', 380, 0.55);
      // 風の息：周期の違う 2 つの揺れを重ねて規則的に聞こえないようにする
      const gust = amNode(t, T, 0.071, 0.75);
      const gust2 = amNode(t, T, 0.19, 0.4);
      nsrc('brown', t, T).connect(wbp).connect(gust).connect(gust2).connect(this.windG);
      const leaves = amNode(t, T, 0.071, 0.9);
      nsrc('pink', t, T).connect(filt('highpass', 3200, 0.6)).connect(leaves).connect(g(0.35)).connect(this.windG);
      this.windG.connect(out.dry);
      this.out = out;
      this.nextCar = t + R(1, 3);
      this.nextBird = t + R(3, 8);
      this.city = 0;
      this.nature = 0;
    }
    _carPass(t, gain) {
      const dur = R(2.2, 3.6);
      const s = nsrc('pink', t, dur);
      const bp = filt('bandpass', 380, 1.1);
      bp.frequency.setValueAtTime(R(320, 420), t);
      bp.frequency.linearRampToValueAtTime(R(800, 1000), t + dur * 0.5);
      bp.frequency.linearRampToValueAtTime(R(350, 450), t + dur);
      const e = g(0);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(gain, t + dur * 0.5);
      e.gain.linearRampToValueAtTime(0, t + dur);
      const p = ctx.createStereoPanner();
      const dir = Math.random() < 0.5 ? -1 : 1;
      p.pan.setValueAtTime(-0.8 * dir, t);
      p.pan.linearRampToValueAtTime(0.8 * dir, t + dur);
      s.connect(bp).connect(e).connect(p).connect(this.out.dry);
      if (this.out.wet) p.connect(g(0.3)).connect(this.out.wet);
    }
    _bird(t, gain) {
      // 小鳥のさえずり：短い周波数スイープの音節を 3〜7 個
      const p = ctx.createStereoPanner();
      p.pan.value = R(-0.8, 0.8);
      const bus = g(gain);
      bus.connect(p).connect(this.out.dry);
      if (this.out.wet) p.connect(g(0.35)).connect(this.out.wet);
      const base = R(3200, 4600);
      const n = 3 + Math.floor(Math.random() * 5);
      let ts = t;
      const up = Math.random() < 0.5;
      for (let i = 0; i < n; i++) {
        const d = R(0.04, 0.09);
        const os = ctx.createOscillator();
        const f1 = base * R(0.85, 1.1), f2 = f1 * (up ? R(1.2, 1.5) : R(0.65, 0.8));
        os.frequency.setValueAtTime(f1, ts);
        os.frequency.exponentialRampToValueAtTime(f2, ts + d);
        const e = g(0);
        e.gain.setValueAtTime(0, ts);
        e.gain.linearRampToValueAtTime(1, ts + d * 0.25);
        e.gain.linearRampToValueAtTime(0, ts + d);
        os.connect(e).connect(bus);
        os.start(ts);
        os.stop(ts + d + 0.01);
        ts += d + R(0.03, 0.08);
      }
    }
    update(t, { city = 0, nature = 0 }) {
      this.city = city;
      this.nature = nature;
      this.cityG.gain.setTargetAtTime(0.16 * city, t, 0.6);
      this.rumbleG.gain.setTargetAtTime(0.12 * city, t, 0.6);
      this.windG.gain.setTargetAtTime(0.1 * nature, t, 0.8);
      if (t >= this.nextCar) {
        if (city > 0.08) this._carPass(t, 0.06 * Math.sqrt(city) * R(0.6, 1));
        this.nextCar = t + R(1.2, 4.5) / Math.max(0.3, city * 2);
      }
      if (t >= this.nextBird) {
        if (nature > 0.35) this._bird(t, 0.03 * nature * R(0.5, 1));
        this.nextBird = t + R(4, 12);
      }
    }
    stop(t) {
      for (const n of [this.cityG, this.rumbleG, this.windG]) n.gain.setTargetAtTime(0, t, 0.4);
    }
  }

  return { ctx, IR, lib, CrossingVoice, TrainVoice, AmbienceVoice };
}
