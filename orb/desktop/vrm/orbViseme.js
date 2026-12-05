/* ORB VRM 文字驱动口型（Viseme）层 —— 不依赖音频 / TTS
 *
 * 依据：业内成熟做法是 grapheme→phoneme→viseme→blendshape（VRM 里即
 * preset 口型 aa/ih/ou/ee/oh）。没有音素时间戳时用文字本身生成节奏，
 * 关键纪律：
 *   1) viseme 合并视觉等价音（Oculus 15 viseme / ARKit 82 的收敛原则），
 *      本模型只有 5 个元音口型，因此把声母并入"起始闭合"，韵母决定口型；
 *   2) 标点给停顿，句末归零；
 *   3) 协同发音用短过渡而不是硬切（70~90ms）；
 *   4) 口型拥有嘴部通道，情绪层不得同时写这些 morph（ownership）。
 *
 * 中文方案：汉字 → 拼音（小型常用字表 + 兜口型）→ 韵母 → viseme；
 * 拉丁字母 → a/e/i/o/u 元音直接映射；其余字符只产生时长。
 * 无词典覆盖的汉字退化为 'aa' 中性开口，不阻塞。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrbViseme = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var clamp01 = function (v) { var n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0; };

  /* 韵母 → VRM 口型。合并规则：
   *   a/ia/ua → aa（大开）
   *   i/ai/ei/ui → ih（扁）
   *   o/uo/ou → oh（圆）
   *   u/ü → ou（撮口）
   *   e/ie/üe/eng/en → ee（半开）
   * 鼻音与卷舌尾音并入主元音，避免模型做不出的形变。 */
  var FINAL_TO_VISEME = {
    a: 'aa', ia: 'aa', ua: 'aa', ai: 'aa', an: 'aa', ang: 'aa',
    o: 'oh', uo: 'oh', ou: 'oh', ong: 'oh',
    u: 'ou', ü: 'ou', v: 'ou',
    e: 'ee', ie: 'ee', üe: 'ee', ve: 'ee', en: 'ee', eng: 'ee', er: 'ee',
    i: 'ih', iai: 'ih', ei: 'ih', ui: 'ih', in: 'ih', ing: 'ih',
  };
  /* 常用汉字 → 拼音韵母。未覆盖字走中性 aa。 */
  var HANZI_FINAL = {
    '你':'i','好':'a','谢':'ie','再':'ai','见':'ian','我':'o','是':'i','的':'e',
    '了':'e','在':'ai','有':'ou','和':'e','就':'ou','不':'u','人':'en','都':'ou',
    '一':'i','个':'e','到':'ao','说':'uo','也':'ie','时':'i','年':'ian','得':'e',
    '里':'i','来':'ai','去':'u','上':'ang','下':'ia','大':'a','小':'iao',
    '现':'ian','在':'ai','需':'u','要':'iao','想':'iang','知':'i','道':'ao',
    '觉':'ue','得':'e','开':'ai','心':'in','高':'ao','兴':'ing','难':'an',
    '过':'uo','今':'in','天':'ian','明':'ing','白':'ai','可':'e','以':'i',
    '这':'e','那':'a','么':'e','什':'en','真的':'en','吗':'a','呢':'e',
    '吧':'a','哦':'o','嗯':'en','啊':'a','呀':'a','哈':'a','嘿':'ei',
    '谢':'ie','麻':'a','烦':'an','帮':'ang','忙':'ang','请':'ing','安':'an',
    '静':'ing','慢':'an','快':'uai','乐':'e','新':'in','鲜':'ian','故':'u',
    '事':'i','工':'ong','作':'uo','累':'ei','困':'un','睡':'ui','起':'i',
    '床':'uang','吃':'i','饭':'an','喝':'e','水':'ui','觉':'iao','晚':'an',
    '安':'an','排':'ai','我':'o','们':'en','你':'i','她':'a','他':'a',
    '它':'a','您':'in','请':'ing','问':'en','题':'i','答':'a','案':'an',
    '非':'ei','常':'ang','喜':'i','欢':'uan','陪':'ei','伴':'an','聊':'iao',
    '天':'ian','关':'uan','注':'u','意':'i','好':'ao','奇':'i','怪':'uai',
    '厉':'i','害':'ai','棒':'ang','优':'ou','秀':'ou','温':'en','暖':'uan',
    '抱':'ao','歉':'ian','对':'ui','不':'u','住':'u','再':'ai','见':'ian',
  };

  var DEFAULT_OPTS = { unitMs: 135, gapMs: 45, maxMs: 8000, amp: 0.9,
                       commaMs: 120, stopMs: 240, ellipseMs: 360 };

  function finalOf(ch) {
    var f = HANZI_FINAL[ch];
    if (f) {
      // 长韵母归一到已有口型族
      if (f.length > 2 && FINAL_TO_VISEME[f.slice(-2)]) f = f.slice(-2);
      else if (f.length > 1 && FINAL_TO_VISEME[f]) { /* keep */ }
      else if (f.length > 1) f = f[0];
    }
    return f || 'a';
  }
  function visemeOf(ch) {
    if (/[aA]/.test(ch)) return 'aa';
    if (/[eE]/.test(ch)) return 'ee';
    if (/[iI]/.test(ch)) return 'ih';
    if (/[oO]/.test(ch)) return 'oh';
    if (/[uU]/.test(ch)) return 'ou';
    return FINAL_TO_VISEME[finalOf(ch)] || 'aa';
  }

  /* 生成 [{v:'aa'|'ih'|'ou'|'ee'|'oh'|'sil', o:0..1, ms:int}, ...] */
  function build(text, opts) {
    var o = {}; Object.keys(DEFAULT_OPTS).forEach(function (k) {
      o[k] = (opts && Number.isFinite(opts[k])) ? opts[k] : DEFAULT_OPTS[k];
    });
    var t = String(text || '').replace(/\s+/g, '');
    var out = [], acc = 0;
    for (var i = 0; i < t.length && acc < o.maxMs; i++) {
      var ch = t[i];
      if (/[，,、；;]/.test(ch)) { out.push({ v: 'sil', o: 0, ms: o.commaMs }); acc += o.commaMs; continue; }
      if (/[。．.！!？?]/.test(ch)) { out.push({ v: 'sil', o: 0, ms: o.stopMs }); acc += o.stopMs; continue; }
      if (/…/.test(ch)) { out.push({ v: 'sil', o: 0, ms: o.ellipseMs }); acc += o.ellipseMs; continue; }
      if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(ch)) continue;
      var v = visemeOf(ch);
      var amp = clamp01(o.amp) * (0.82 + 0.18 * ((i * 37) % 7) / 6);
      out.push({ v: v, o: +amp.toFixed(2), ms: o.unitMs });
      out.push({ v: 'sil', o: 0, ms: o.gapMs });
      acc += o.unitMs + o.gapMs;
    }
    if (out.length) out.push({ v: 'sil', o: 0, ms: 180 });
    return out;
  }

  /* 播放器：按时间线推进，返回 5 个 viseme 的当前权重 + 是否仍在说话。
   * 协同发音过渡：权重按 80ms 线性淡入淡出，不硬切。 */
  function createPlayer() {
    var seq = [], idx = 0, elapse = 0, cur = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    return {
      play: function (timeline) { seq = timeline || []; idx = 0; elapse = 0; },
      stop: function () { seq = []; idx = 0; elapse = 0; cur = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 }; },
      isSpeaking: function () { return idx < seq.length; },
      update: function (dtMs) {
        if (!seq.length) return { weights: cur, speaking: false, fresh: false };
        var left = dtMs, fresh = false;
        while (left > 0 && idx < seq.length) {
          var step = seq[idx];
          var take = Math.min(left, step.ms - elapse);
          elapse += take; left -= take;
          var target = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
          if (step.v !== 'sil') target[step.v] = step.o;
          var k = Math.min(1, take / 80);  // 80ms 协同发音过渡
          Object.keys(cur).forEach(function (m) { cur[m] += (target[m] - cur[m]) * k; });
          if (elapse >= step.ms - 0.001) { idx++; elapse = 0; fresh = true; }
        }
        if (idx >= seq.length) seq = [];
        return { weights: cur, speaking: idx < seq.length, fresh: fresh };
      },
    };
  }

  return { build: build, createPlayer: createPlayer, visemeOf: visemeOf,
           FINAL_TO_VISEME: FINAL_TO_VISEME };
});
