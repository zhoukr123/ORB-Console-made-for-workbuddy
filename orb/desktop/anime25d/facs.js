/* ORB FACS 表情合成层（2026-12-05）
 *
 * 目的：把 22 类离散预设表情升级为 FACS 级「动作单元（Action Unit）+ 组合」表达。
 *
 * 设计边界（诚实说明）：
 *   2.5D PSD 引擎只有 9 个连续通道（eL/eR 眼睑、br 眉、mf 嘴角、mo 嘴开合、
 *   ax/ay 头倾、ex/ey 视线、az 头转），没有独立的表情肌群图层。因此这里不是
 *   「44 块独立肌肉」的逐点驱动，而是把 FACS 的 AU 语义**确定性合成**到现有通道：
 *     · 44 个面部 AU（Ekman FACS 标准编号）+ 8 个头位 AU（51-58）；
 *     · 每个 AU 带强度 A(0.2)/B(0.4)/C(0.6)/D(0.8)/E(1.0)；
 *     · 组合 = 各 AU 强度加权后的通道增量叠加 + 相容/互斥抑制；
 *     · 微表情 = 200~400ms 的低强度 AU 突发（Ekman micro-expression 口径）。
 *   这样「上千种组合」通过 AU 位集实现，而不是穷举预设图。
 *
 * 通道语义（与 pet_anime25d.html 的 moodEmotion 完全一致）：
 *   eL/eR ∈[0,1] 眼睑开度（1=睁）；br∈[-1,1] 眉（正=扬）；mf∈[-1,1] 嘴形（正=笑）；
 *   mo∈[0,1] 嘴开合（内部直觉语义：0=闭 1=张，推给引擎时由页面反转）；
 *   ax/ay∈[-2.2,2.2] 头俯仰/侧倾；ex/ey∈[-1,1] 视线；az∈[-2.2,2.2] 头转。
 *
 * 纯函数、零依赖：浏览器挂 window.OrbFACS，Node 可 require 单测。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.OrbFACS = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /* 2026-12-05 精细神态扩展：原 10 通道之外新增 4 条引擎原生、但导演层从未放行的通道——
     mAng 嘴角歪斜(→mouthCAng，坏笑/撇嘴单侧)、bAL/bAR 左右眉角(→browAngL/R，挑眉/倒八字)、
     isc 虹膜缩放(→irisScale，星星眼/惊讶)。这些都是 app.js deform() 里现成的变形代码，
     不动 PSD 原画 → 零重影。默认全中性，未指定时严格保持基准帧。 */
  var CH = ['eL', 'eR', 'br', 'mf', 'mo', 'ax', 'ay', 'ex', 'ey', 'az', 'mAng', 'bAL', 'bAR', 'isc'];
  var RANGE = {
    eL: [0, 1], eR: [0, 1], br: [-1, 1], mf: [-1, 1], mo: [0, 1],
    ax: [-2.2, 2.2], ay: [-2.2, 2.2], ex: [-1, 1], ey: [-1, 1], az: [-2.2, 2.2],
    mAng: [-1, 1], bAL: [-1, 1], bAR: [-1, 1], isc: [0.6, 1.5]
  };
  /* 眼睑/虹膜缩放是「相对中性」的绝对量：中性 eL=eR=1、isc=1、其余 0。 */
  var NEUTRAL = { eL: 1, eR: 1, br: 0, mf: 0, mo: 0, ax: 0, ay: 0, ex: 0, ey: 0, az: 0,
    mAng: 0, bAL: 0, bAR: 0, isc: 1 };
  var INTENSITY = { A: 0.2, B: 0.4, C: 0.6, D: 0.8, E: 1.0 };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function num(v, d) { v = Number(v); return isFinite(v) ? v : d; }

  /* ---------- 44 个面部 UA + 8 个头位 UA ----------
     值 = 该 AU 满强度(E)时对通道的增量。依据 Ekman FACS 解剖语义映射到 2.5D 可用通道：
     眼睑类→eL/eR，眉类→br，口唇类→mf/mo，头位类→ax/ay/az，注视类→ex/ey。
     一个 AU 可影响多通道（如 AU6 颊肌上提同时眯眼+嘴角），这正是「复合肌肉组合」的来源。 */
  var AU = {
    1:  { name: '内侧眉上扬',   d: { br: 0.30, bAL: -0.18, bAR: 0.18 } },
    2:  { name: '外侧眉上扬',   d: { br: 0.26, bAL: 0.16, bAR: -0.16 } },
    4:  { name: '皱眉',         d: { br: -0.45, mf: -0.05, bAL: 0.22, bAR: -0.22 } },
    5:  { name: '上眼睑抬',     d: { eL: 0.10, eR: 0.10, isc: 0.10 } },
    6:  { name: '颊肌上提',     d: { eL: -0.16, eR: -0.16, mf: 0.24 } },
    7:  { name: '眼睑收紧',     d: { eL: -0.26, eR: -0.26 } },
    9:  { name: '皱鼻',         d: { mf: -0.20, br: -0.12 } },
    10: { name: '上唇抬',       d: { mf: -0.24, mo: 0.04 } },
    11: { name: '鼻唇沟加深',   d: { mf: 0.12 } },
    12: { name: '嘴角上扬',     d: { mf: 0.46, eL: -0.06, eR: -0.06, mAng: 0.14 } },
    13: { name: '尖唇牵拉',     d: { mf: 0.16, mAng: -0.10 } },
    14: { name: '酒窝',         d: { mf: 0.20, eL: -0.04, eR: -0.04, mAng: 0.10 } },
    15: { name: '嘴角下垂',     d: { mf: -0.42, mAng: -0.12 } },
    16: { name: '下唇下降',     d: { mo: 0.16 } },
    17: { name: '下巴上抬',     d: { mf: -0.12, mo: 0.03 } },
    18: { name: '噘嘴',         d: { mf: -0.18, mo: -0.06 } },
    19: { name: '伸舌',         d: { mo: 0.30 } },
    20: { name: '唇横向拉伸',   d: { mf: 0.10, mo: 0.05 } },
    21: { name: '颈紧',         d: { ax: 0.06 } },
    22: { name: '唇漏斗',       d: { mo: 0.12, mf: -0.08 } },
    23: { name: '唇收紧',       d: { mo: -0.10, mf: 0.06 } },
    24: { name: '唇按压',       d: { mo: -0.16 } },
    25: { name: '唇分开',       d: { mo: 0.24 } },
    26: { name: '下颌下降',     d: { mo: 0.52 } },
    27: { name: '嘴拉伸',       d: { mo: 0.40, mf: -0.10 } },
    28: { name: '吸唇',         d: { mo: -0.12 } },
    29: { name: '下颌前突',     d: { ay: -0.12 } },
    30: { name: '下颌侧移',     d: { ay: 0.12, ex: 0.08 } },
    31: { name: '咬肌紧咬',     d: { mo: -0.08, mf: -0.06 } },
    32: { name: '咬唇',         d: { mo: 0.10, mf: -0.06 } },
    33: { name: '鼓腮',         d: { mo: 0.10, mf: 0.06 } },
    34: { name: '颊充气',       d: { mo: 0.08 } },
    35: { name: '吸颊',         d: { mo: -0.06, mf: -0.06 } },
    36: { name: '卷舌',         d: { mo: 0.10 } },
    37: { name: '舔唇',         d: { mo: 0.12 } },
    38: { name: '鼻纹',         d: { mf: -0.14, br: -0.08 } },
    39: { name: '鼻翼扩张',     d: { mf: -0.10, mo: 0.04 } },
    41: { name: '眼睑下垂',     d: { eL: -0.22, eR: -0.22 } },
    42: { name: '眯缝眼',       d: { eL: -0.30, eR: -0.30 } },
    43: { name: '闭眼',         d: { eL: -0.94, eR: -0.94 } },
    44: { name: '斜视眯眼',     d: { eL: -0.36, eR: -0.36 } },
    45: { name: '眨眼',         d: { eL: -0.92, eR: -0.92 } },
    46: { name: '单眼眨',       d: { eL: -0.92 } },
    /* 头位 / 注视（FACS 头位编号 51-58，映射到 ax/ay/az/ex/ey） */
    51: { name: '头左转',       d: { az: -0.62, ex: -0.30 } },
    52: { name: '头右转',       d: { az: 0.62, ex: 0.30 } },
    53: { name: '抬头',         d: { ax: -0.38, ey: 0.12 } },
    54: { name: '低头',         d: { ax: 0.38, ey: -0.12 } },
    55: { name: '头左倾',       d: { ay: -0.38 } },
    56: { name: '头右倾',       d: { ay: 0.38 } },
    57: { name: '头前伸',       d: { ax: 0.16 } },
    58: { name: '头后仰',       d: { ax: -0.16 } }
  };
  var AU_IDS = Object.keys(AU).map(Number).sort(function (a, b) { return a - b; });

  /* 互斥对：笑(12) ↔ 嘴角下垂(15)、皱眉(4) ↔ 扬眉(1/2) 等；合成时按强度大者压小者，
     避免两个相反 AU 全强度叠加后互相抵消成「无表情」，保留主导肌肉的表达。 */
  var ANTAGONIST = {
    12: [15, 17], 15: [12], 14: [15], 13: [15],
    1: [4], 2: [4], 4: [1, 2],
    6: [7, 42], 7: [6], 42: [6],
    25: [24, 28], 24: [25, 26], 26: [24, 28], 28: [25, 26],
    23: [25, 26], 27: [23]
  };
  function strengthOf(raw) {
    if (raw && typeof raw === 'object') return clamp(num(raw.s, num(raw.level, 1)), 0, 1);
    if (typeof raw === 'string' && /^[A-E]$/i.test(raw)) return INTENSITY[raw.toUpperCase()];
    return clamp(num(raw, 1), 0, 1);
  }

  /** 解析 AU 表达式。支持：
   *   '6+12'                 两个 AU 满强度
   *   '6+12@0.7'             整体强度 0.7
   *   '6:A+12:D'            逐 AU 强度（A-E 或 0~1）
   *   'au:6+12@0.6'         带前缀（agent 输出友好）
   *   {6:0.8, 12:'A', 4:1}  对象形式
   * 返回 {6:0.8,12:1,...} 的 AU→强度映射。 */
  function parse(spec) {
    var out = {};
    if (!spec) return out;
    if (typeof spec === 'object') {
      Object.keys(spec).forEach(function (k) {
        var n = Number(k);
        if (AU[n]) out[n] = strengthOf(spec[k]);
      });
      return out;
    }
    var s = String(spec).trim().replace(/^au\s*[:：]/i, '');
    var globalScale = 1;
    var at = s.indexOf('@');
    if (at >= 0) { globalScale = clamp(num(s.slice(at + 1), 1), 0, 1); s = s.slice(0, at); }
    /* 逐 AU 强度：6:A+12:D */
    var hasColon = /[A-Ea-e]/.test(s) && s.indexOf(':') >= 0;
    if (hasColon) {
      s.split('+').forEach(function (token) {
        var parts = token.split(':');
        var n = Number(parts[0].trim());
        if (AU[n]) out[n] = clamp(strengthOf(parts[1]) * globalScale, 0, 1);
      });
      return out;
    }
    s.split('+').forEach(function (token) {
      var n = Number(token.trim());
      if (AU[n]) out[n] = globalScale;
    });
    return out;
  }

  /** 合成 AU 组合 → 9/10 通道向量（绝对量，可直接替换 moodEmotion）。 */
  function compose(spec) {
    var aus = parse(spec);
    var eff = {};
    Object.keys(aus).forEach(function (k) { eff[k] = aus[k]; });
    /* 互斥抑制：强度更大的 AU 压低拮抗 AU（最多压到 30%，不是完全清零，保留微表情张力）。 */
    Object.keys(aus).forEach(function (k) {
      var anti = ANTAGONIST[k] || [];
      anti.forEach(function (a) {
        if (!eff[a]) return;
        if (aus[k] > aus[a]) eff[a] = Math.min(eff[a], aus[a] * 0.30);
      });
    });
    var v = {};
    CH.forEach(function (c) { v[c] = NEUTRAL[c]; });
    Object.keys(eff).forEach(function (k) {
      var au = AU[k], s = eff[k];
      if (!au || !s) return;
      Object.keys(au.d).forEach(function (c) { v[c] += au.d[c] * s; });
    });
    CH.forEach(function (c) { v[c] = clamp(v[c], RANGE[c][0], RANGE[c][1]); });
    return v;
  }

  /** 把组合向量叠加到基准向量（微表情用）：relative 叠加、各自 clamp。 */
  function blend(base, vec, weight) {
    var out = {}, w = clamp(num(weight, 1), 0, 1);
    CH.forEach(function (c) {
      var b = num(base && base[c], NEUTRAL[c]);
      var d = num(vec && vec[c], NEUTRAL[c]) - NEUTRAL[c];
      out[c] = clamp(b + d * w, RANGE[c][0], RANGE[c][1]);
    });
    return out;
  }

  /* ---------- 22 类语义表情 → AU 组合（Ekman / 常用社交情绪映射）----------
     保留页面现有 22 类语义，但用 AU 组合表达，从而支持 FACS 级复合。
     FACS 经典对应：快乐=6+12；悲伤=1+4+15；愤怒=4+7+23；恐惧=1+2+4+5+20+26；
     惊讶=1+2+5+26；厌恶=9+10+15+16。 */
  var EMOTION_AU = {
    happy:     '6+12',
    excited:   '6+12+5+25',
    gentle:    '6+11',
    shy:       '6+12+54+41',
    think:     '4+7+54',
    sad:       '1+4+15',
    surprise:  '1+2+5+26',
    neutral:   '0',
    angry:     '4+7+23+38',
    fear:      '1+2+4+5+20+26',
    worried:   '1+4+15+54',
    disgust:   '9+10+15+16',
    contempt:  '12+14+52',
    smug:      '12+14+53',
    love:      '6+12+41',
    proud:     '12+10+53',
    curious:   '1+2+5+51+12',
    sleepy:    '41+43+54',
    focused:   '7+54',
    playful:   '6+12+46+52',
    relieved:  '6+12+41+54',
    awkward:   '12+17+55',
    /* 二次元青年女性常用神态（2026-12-05）：映射仍只用标准 AU，复用已登记的通道增量。
       撇嘴=嘴角下垂15+下唇17+皱鼻9；偷瞄=斜视眯眼44+头转52+视线下移54；
       星星眼=睁眼5+眉扬1+2+笑12+虹膜放大(isc 由 5 带出)；
       坏笑=单侧嘴角(14+12)+斜视44+头倾55；傲娇=皱眉4+撇嘴15+头转51+眼睑收紧7；
       咬唇=唇按压24+唇收紧23+眼睑下垂41；无语=眼睑下垂41+眯眼42+嘴角平。 */
    pout:      '15+17+9',
    sidelong:  '44+52+54',
    glance:    '44+51+41',
    starry:    '5+1+2+12',
    smirk:     '14+12+44+55',
    lipbite:   '24+23+41',
    deadpan:   '41+42+7',
    tsundere:  '4+15+7+51',
    sly:       '12+14+44+52',
    teary:     '1+15+41+54',
    /* 第二批：二次元青年女性常见神态（2026-12-05 续）。
       眯眼笑=颊肌6+笑12+眯眼42；鼓腮=鼓腮33+唇紧23+撇嘴15；
       惊呆=瞪眼5+扬眉1+2+下颌26；坏心思=单侧笑14+斜视44+头倾56；
       撒娇=眯眼42+笑12+头倾55+眼睑下垂41；认真=眼睑收紧7+皱眉4+下颌紧23；
       委屈=眉内侧1+撇嘴15+眼睑下垂41+头倾54；恍惚=眼睑下垂41+视线游离54+嘴松25；
       耐心=轻眯眼7+平嘴+头微倾55；好奇歪头=扬眉1+笑12+头倾56。 */
    squintlaugh:'6+12+42',
    puff:      '33+23+15',
    dumbfound: '5+1+2+26',
    wry:       '14+44+56',
    coquette:  '42+12+55+41',
    fierce:    '7+4+23',
    upset:     '1+15+41+54',
    daze:      '41+54+25',
    patient:   '7+55',
    headtilt:  '1+12+56',
    /* 第三批（2026-12-05）：尽量覆盖二次元青年女性角色的完整表情谱。
       全部只用标准 AU 组合，不新增 AU、不新增通道，因此零重影、零渲染风险。
       眼型/视线：wink单眼眨、eyeroll翻白眼、stare凝视、browraise挑眉；
       嘴型：pucker嘟嘴、tongueout吐舌、lipspress抿嘴、grin露齿、gasp倒吸气；
       羞怯慌乱：blush脸红、bashful羞涩、flustered慌乱、panic惊恐、timid胆怯、hideface捂脸；
       喜悦温柔：bliss陶醉闭眼、giggle窃笑、sweet甜笑、smitten心动、lovestruck花痴；
       思考疑惑：puzzled疑惑、questioning疑问、realization恍然、pensive沉思、brooding忧郁；
       消极复合：helpless无奈、dejected失意、resentful幽怨、aloof冷傲、haughty傲气、scornful轻蔑；
       状态神态：composed冷静、relaxed放松、eager期待、airheaded天然呆、yawn哈欠、sobb哭泣、facepalm扶额、perfunctory敷衍；
       微表情态：microsmile憋笑、microbrow眉闪、microfrown微皱眉、microlip唇抽、microglance微瞥、microsurprise微惊。 */
    wink:      '46+12+14',
    eyeroll:   '5+41+54',
    stare:     '7+5+54',
    browraise: '1+2+5',
    pucker:    '18+22+23',
    tongueout: '19+25+46',
    lipspress: '24+23+17',
    grin:      '6+12+25+20',
    gasp:      '1+2+5+26+27',
    blush:     '6+12+41+54',
    bashful:   '6+12+54+41+55',
    flustered: '1+2+5+7+20+54',
    panic:     '1+2+4+5+20+26+55',
    timid:     '1+4+15+54+55+41',
    hideface:  '41+43+54+15',
    bliss:     '6+12+43+41',
    giggle:    '6+12+7+55',
    sweet:     '6+12+14+41',
    smitten:   '6+12+41+54+5',
    lovestruck:'5+12+41+53',
    puzzled:   '1+4+54+55+15',
    questioning:'1+2+5+54+55',
    realization:'1+2+5+26+12',
    pensive:   '4+7+54+23',
    brooding:  '4+7+15+54',
    helpless:  '15+41+54+55+12',
    dejected:  '1+4+15+41+54',
    resentful: '4+15+54+7',
    aloof:     '41+42+53+23',
    haughty:   '12+10+53+41',
    scornful:  '9+10+15+52',
    composed:  '7+41+55',
    relaxed:   '6+11+41',
    eager:     '1+2+5+12+25',
    airheaded: '41+25+54+56',
    yawn:      '43+27+54',
    sobb:      '1+4+15+7+54',
    facepalm:  '41+54+15+7',
    perfunctory:'41+42+7+54',
    /* 微表情态刻意用低强度 AU 组合（@0.4），它们天生幅度小，
       专供 fireMicro 的低强度调用；若用满强度 AU，微表情会比主表情还夸张。 */
    microsmile:'12@0.4',
    microbrow: '1@0.4',
    microfrown:'4@0.4',
    microlip:  '15@0.4',
    microglance:'52@0.4',
    microsurprise:'5@0.4'
  };
  var EMOTION_NAMES = Object.keys(EMOTION_AU);

  /* 纯通道直调：AU 组合之上做小幅定点增强，用于 AU 表覆盖不到、但引擎原生支持的细节。
     每项只动一个通道，默认空；未列出的表情完全不受影响。 */
  var CHANNEL_BOOST = {
    starry:  { isc: 0.28 },   // 星星眼：虹膜明显放大（AU5 只给 0.10，不够）
    surprise:{ isc: 0.18 },   // 惊讶：瞳孔放大
    love:    { isc: 0.12 },
    sidelong:{ ex: 0.42 },    // 偷瞄：视线横移为主， AU44/52 的 ex 偏弱
    glance:  { ex: -0.42 },
    smirk:   { mAng: 0.45 },  // 坏笑：单侧嘴角歪斜是主特征
    sly:     { mAng: 0.30 },
    pout:    { mAng: -0.20 }, // 撇嘴：嘴角轻微歪斜，比纯下垂更生动
    deadpan: { mAng: 0 },
    squintlaugh:{ mAng: 0.20 }, // 眯眼笑：单侧嘴角更明显
    puff:    { mf: -0.12 },     // 鼓腮：嘴角收紧
    dumbfound:{ isc: 0.22 },    // 惊呆：瞳孔放大
    wry:     { mAng: 0.42 },    // 坏心思：单侧歪嘴
    coquette:{ mAng: 0.24 },    // 撒娇：嘴角带一点歪
    upset:   { mAng: -0.16 },   // 委屈：撇嘴带歪
    daze:    { ey: -0.15 },     // 恍惚：视线飘远
    headtilt:{ ay: 0.10 },      // 好奇歪头：下巴微抬
    /* 第三批定点增强：只补 AU 表覆盖不到、但引擎原生支持的视线/歪头/虹膜细节。 */
    wink:      { eR: 0.10 },     // 单眼眨后另一眼略睁，对比更明显（AU46 只压 eL）
    eyeroll:   { ey: 0.60 },     // 翻白眼：视线明显上移（0.45 实测仅 0.33，偏弱）
    stare:     { isc: 0.12 },    // 凝视：瞳孔略聚焦
    browraise: { br: 0.12 },     // 挑眉：眉整体再抬一点
    pucker:    { mf: -0.12 },    // 嘟嘴：嘴角收拢
    tongueout: { mo: 0.15 },     // 吐舌：唇分开（不影响默认 mo=0 语义，仅表情通道）
    lipspress: { mf: -0.08 },
    grin:      { mf: 0.15, mAng: 0.10 },
    gasp:      { isc: 0.20 },
    blush:     { ay: -0.10, ex: -0.12 },  // 脸红：低头+眼神躲
    bashful:   { ay: -0.12, ex: -0.14 },
    flustered: { isc: 0.12 },
    panic:     { isc: 0.15 },
    timid:     { ex: -0.18 },
    hideface:  { ay: 0.15 },
    bliss:     { mf: 0.10 },     // 闭眼笑：AU43 已闭眼，嘴角补一点笑意
    giggle:    { mAng: 0.16 },
    sweet:     { mAng: 0.14 },
    smitten:   { isc: 0.10 },
    lovestruck:{ isc: 0.26, ay: 0.10 },
    puzzled:   { ay: 0.14 },
    questioning:{ ay: 0.14, br: 0.10 },
    realization:{ isc: 0.15, ay: -0.08 },
    pensive:   { ey: -0.10 },
    brooding:  { ey: -0.12 },
    helpless:  { mAng: -0.14 },
    dejected:  { ay: 0.14 },
    resentful: { ex: -0.14 },
    aloof:     { ey: -0.10, ex: 0.14 },
    haughty:   { ay: -0.12 },
    scornful:  { ex: -0.18 },
    eager:     { isc: 0.12, ay: -0.08 },
    airheaded: { ey: 0.15 },
    yawn:      { ey: 0.12 },
    sobb:      { ey: -0.10 },
    facepalm:  { ay: 0.18 },
    perfunctory:{ ey: -0.08 },
    microsmile:{ mf: 0.04 },
    microbrow: { br: 0.06 },
    microfrown:{ br: -0.06 },
    microlip:  { mAng: -0.05 },
    microglance:{ ex: 0.16 },
    microsurprise:{ isc: 0.06 }
  };
  /** 语义表情名 → 通道向量（走 AU 合成 + 定点增强）。未知名返回 neutral。
      2026-12-05：第二参数 scale ∈ [0,1] 对应 FACS 强度 A~E；默认 1 时与旧行为完全等价。
      定点增强（CHANNEL_BOOST）也要同比缩放，否则低强度表情的星星眼仍是满虹膜。 */
  function emotionVec(name, scale) {
    var key = String(name || '').toLowerCase();
    var s = clamp(num(scale, 1), 0, 1);
    var spec = EMOTION_AU[key] || '0';
    if (s < 1 && spec !== '0') spec += '@' + s;
    var v = compose(spec);
    var boost = CHANNEL_BOOST[key];
    if (boost) Object.keys(boost).forEach(function (c) {
      if (RANGE[c]) v[c] = clamp(v[c] + boost[c] * s, RANGE[c][0], RANGE[c][1]);
    });
    return v;
  }

  /* ---------- 微表情 ----------
     Ekman micro-expression：0.05~0.4s、低强度、常泄漏真实情绪。这里选 200~400ms、
     强度 0.3~0.55，避免闪得像鬼脸。七种基础微表情 + 轻蔑。 */
  var MICRO_POOL = ['happy', 'sad', 'angry', 'fear', 'surprise', 'disgust', 'contempt'];
  function micro(rnd) {
    var r = (typeof rnd === 'function' ? rnd : Math.random);
    var emo = MICRO_POOL[Math.floor(r() * MICRO_POOL.length) % MICRO_POOL.length];
    var intensity = 0.30 + r() * 0.25;
    var durMs = 200 + Math.floor(r() * 200);
    return {
      emotion: emo, intensity: intensity, durMs: durMs,
      vec: compose(EMOTION_AU[emo]),
      base: 'facs'
    };
  }

  return {
    version: '1.0',
    CH: CH, RANGE: RANGE, NEUTRAL: NEUTRAL, INTENSITY: INTENSITY,
    AU: AU, AU_IDS: AU_IDS, ANTAGONIST: ANTAGONIST,
    EMOTION_AU: EMOTION_AU, EMOTION_NAMES: EMOTION_NAMES, CHANNEL_BOOST: CHANNEL_BOOST,
    parse: parse, compose: compose, blend: blend,
    emotionVec: emotionVec, micro: micro,
    isAuSpec: function (s) { return /^\s*au\s*[:：]/i.test(String(s || '')) || /^\d+(:\d+)?(\+\d+(:\d+)?)*(@[\d.]+)?$/.test(String(s || '').trim()); }
  };
});
