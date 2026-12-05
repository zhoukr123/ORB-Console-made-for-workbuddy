/* ORB Live2D 即兴动作与自主行为引擎（2026-11-25）
 *
 * 解决两件事：
 *   ① 没有预先做进 motion3 的动作，也能在运行时"长"出来：手势原语 → 风格变换
 *      → 采样成标准 motion3 曲线，交给现有 Cubism 动画层播放，衔接与淡入淡出
 *      跟手工动作完全一致。
 *   ② 什么时候做动作由她自己决定：驱力（rest/social/curiosity/play/composure/
 *      groom/alert/comfort/express/think）由心境九维 + 两快变量 + 人格 + 对话背景
 *      算出，再用效用打分 + 冷却 + 去重 + 软最大选择行为。
 *
 * 纯函数模块，无 DOM / PIXI 依赖：浏览器挂 window.OrbImprov，Node 可 require 单测。
 *
 * 前沿依据（2026-11）：
 *   - 分层动画：基础动作 + 可叠加的生理层（呼吸/重心/微动），见 BUas "Creating
 *     Expressive Virtual Humans" 的 additive physiological layers；
 *   - 程序化 + 动作库混合：motion matching / procedural character movement 的
 *     主流做法是"片段库 + 实时合成"，而不是纯预烘焙；
 *   - 行为编排：Livia / Cyrene-Agent 一类伴侣用 behavior orchestrator 按时间、
 *     用户活跃度、心情决定主动行为；
 *   - Imperfection injector：刻意注入时序抖动、左右不对称、过冲，避免机器感。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrbImprov = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TAU = Math.PI * 2;
  var clamp = function (v, lo, hi) {
    var n = Number(v);
    if (!Number.isFinite(n)) n = 0;
    return Math.max(lo, Math.min(hi, n));
  };
  var clamp01 = function (v) { return clamp(v, 0, 1); };
  var num = function (v, d) { var n = Number(v); return Number.isFinite(n) ? n : (d || 0); };
  var r4 = function (v) { return Math.round(v * 10000) / 10000; };

  /* 与 orbInteraction 保持一致；未列出的参数按 -1..1 处理。 */
  var RANGES = {
    ParamEyeLOpen: [0, 1], ParamEyeROpen: [0, 1],
    ParamEyeLSmile: [0, 1], ParamEyeRSmile: [0, 1],
    ParamEyeLSquint: [0, 1], ParamEyeRSquint: [0, 1],
    ParamEyeLBounce: [-1, 1], ParamEyeRBounce: [-1, 1],
    ParamCheek: [0, 1], ParamCheekPuff: [0, 1], ParamGloom: [0, 1],
    ParamMouthOpenY: [0, 1], ParamJawOpen: [0, 1], ParamMouthForm: [-1, 1],
    ParamMouthCornerL: [-1, 1], ParamMouthCornerR: [-1, 1],
    ParamMouthPressLipOpen: [0, 1], ParamMouthFunnel: [0, 1], ParamMouthShrug: [-1, 1],
    ParamBrowLY: [-1, 1], ParamBrowRY: [-1, 1], ParamBrowLAngle: [-1, 1], ParamBrowRAngle: [-1, 1],
    ParamAngleX: [-30, 30], ParamAngleY: [-30, 30], ParamAngleZ: [-30, 30],
    ParamBodyAngleX: [-10, 10], ParamBodyAngleY: [-10, 10], ParamBodyAngleZ: [-10, 10],
    ParamBodyLean: [-1, 1], ParamBreath: [-1, 1], ParamProportion: [-1, 1],
    ParamArmLSwing: [-1, 1], ParamArmRSwing: [-1, 1], ParamBustY: [-1, 1],
    ParamHairFront2Y: [-20, 20], ParamHairBack1Y: [-20, 20],
    ParamEyeBallX: [-1, 1], ParamEyeBallY: [-1, 1],
  };
  function limit(id, v) {
    var r = RANGES[id] || [-1, 1];
    return clamp(v, r[0], r[1]);
  }

  /* ── 确定性随机：同一 seed 必得同一套动作，便于单测与复现 ── */
  function mulberry32(a) {
    var s = (a >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    var h = 2166136261 >>> 0;
    for (var i = 0; i < String(s).length; i++) {
      h ^= String(s).charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }
  /* 平滑噪声：三个不可通约频率叠加，值域约 [-1,1]，无周期感 */
  function noise(t, seed) {
    return (Math.sin(t * 0.73 + seed) * 0.52 +
            Math.sin(t * 0.31 + seed * 2.17) * 0.31 +
            Math.sin(t * 1.13 + seed * 3.71) * 0.17);
  }

  function add(out, id, v) {
    if (!v) return;
    out[id] = (out[id] || 0) + v;
  }

  /* ── 包络：pulse 两端为 0；hold 有平台；snap 快起慢落 ── */
  function env(t, at, dur, st) {
    if (dur <= 0 || t <= at || t >= at + dur) return 0;
    var x = (t - at) / dur;
    var e;
    if (st && st.shape === 'snap') {
      e = x < 0.16 ? (x / 0.16) : Math.pow(1 - (x - 0.16) / 0.84, 1.5);
    } else if (st && st.shape === 'hold') {
      e = Math.min(1, Math.min(x / 0.18, (1 - x) / 0.28));
    } else {
      e = Math.sin(Math.PI * x);
    }
    /* 过冲：动作到位后回弹一下，避免"匀速到位"的机器感 */
    var ov = st ? num(st.overshoot, 0) : 0;
    if (ov > 0) e *= 1 + ov * Math.sin(TAU * 2.0 * x);
    return e;
  }

  /* ── 数据驱动原语解释器（2026-12-02）──────────────────────────────
     目标：orb.prims.json 里加一个原语，不改本文件即可被 synthesize/DSL 消费。
     内置 30 个函数保留为 fallback；registerPrims() 用编译后的同名函数覆盖，
     老角色包没有配置文件时行为完全不变。 */
  var WAVE_TYPES = { env: 1, sin: 1, absSin: 1, biasSin: 1 };
  var PRIM_DEFS = {};
  var PRIM_CONFIG = null;
  var DEPRECATED_PRIMS = Object.create(null);
  /* 被标记 deprecated 的原语仍保留定义：2.5D PSD 不可达，但 Rigby3 骨骼版可达；
     validateMotionDsl({allowDeprecated:true}) 时可按白名单放行，不影响默认行为。 */
  var DEPRECATED_DEFS = {};
  var ACCENT_CANDIDATES = [];
  /* 2026-12-05 手臂能力转移：新增 6 个三段关节角通道（归一化 -1..1）。
     这些键同时进 runtime.js tracking 白名单与 app.js parameterRanges。 */
  var BLINE_KEYS = { ax: 1, ay: 1, az: 1, eL: 1, eR: 1, mo: 1, ex: 1, ey: 1, br: 1, mf: 1, body: 1, mic: 1, armYL: 1, armYR: 1,
    armLSwing: 1, armRSwing: 1, shL: 1, elL: 1, wrL: 1, shR: 1, elR: 1, wrR: 1 };

  function waveValue(ch, x) {
    var f = num(ch.freq, 1), ph = num(ch.phase, 0);
    var s = Math.sin(TAU * f * x + ph);
    switch (ch.wave || 'env') {
      case 'sin': return s;
      case 'absSin': return Math.abs(s);
      case 'biasSin': return num(ch.bias, 0) + num(ch.osc, 0) * s;
      default: return 1;
    }
  }
  function primEnv(t, at, dur, st, ch) {
    if (!ch || ch.shape === undefined) return env(t, at, dur, st);
    var merged = {};
    if (st) Object.keys(st).forEach(function (k) { merged[k] = st[k]; });
    merged.shape = ch.shape;
    return env(t, at, dur, merged);
  }
  function primValue(ch, a, x, e) {
    return a * num(ch.coef, 0) * waveValue(ch, x) * e;
  }
  function validatePrimDef(name, def) {
    var errs = [];
    if (!name || typeof name !== 'string') errs.push('name');
    if (!def || typeof def !== 'object' || !Array.isArray(def.channels)) errs.push('channels');
    if (!errs.length) {
      def.channels.forEach(function (ch, i) {
        if (!ch || typeof ch.param !== 'string' || !ch.param) errs.push('channels[' + i + '].param');
        if (!WAVE_TYPES[ch.wave || 'env']) errs.push('channels[' + i + '].wave');
        if (!Number.isFinite(Number(ch.coef)) || Math.abs(Number(ch.coef)) > 50) errs.push('channels[' + i + '].coef');
        if (ch.freq !== undefined && (!Number.isFinite(Number(ch.freq)) || Number(ch.freq) < 0 || Number(ch.freq) > 16)) errs.push('channels[' + i + '].freq');
        if (ch.phase !== undefined && (!Number.isFinite(Number(ch.phase)) || Math.abs(Number(ch.phase)) > TAU)) errs.push('channels[' + i + '].phase');
        if (ch.shape !== undefined && ['pulse', 'hold', 'snap'].indexOf(ch.shape) < 0) errs.push('channels[' + i + '].shape');
      });
      if (def.blineDirect && typeof def.blineDirect === 'object') {
        Object.keys(def.blineDirect).forEach(function (k) {
          if (!BLINE_KEYS[k] || !Number.isFinite(Number(def.blineDirect[k]))) errs.push('blineDirect.' + k);
        });
      }
    }
    return { ok: errs.length === 0, errors: errs };
  }
  function compilePrim(def) {
    var channels = (def && def.channels || []).filter(function (ch) {
      return ch && typeof ch.param === 'string' && WAVE_TYPES[ch.wave || 'env'];
    });
    return function (o, a, at, d, st, t) {
      if (!(d > 0) || t <= at || t >= at + d) return;
      var x = (t - at) / d;
      for (var i = 0; i < channels.length; i++) {
        var ch = channels[i];
        var e = primEnv(t, at, d, st, ch);
        if (!e) continue;
        add(o, ch.param, primValue(ch, a, x, e));
      }
    };
  }
  function registerPrims(config, opts) {
    var res = { ok: false, count: 0, overridden: 0, deprecated: 0, warnings: [] };
    if (!config || typeof config !== 'object') { res.warnings.push('config missing'); return res; }
    if (String(config.schema || '').indexOf('orb.prims/') !== 0) { res.warnings.push('unsupported schema'); return res; }
    if (!config.prims || typeof config.prims !== 'object') { res.warnings.push('prims missing'); return res; }
    PRIM_CONFIG = config;
    ACCENT_CANDIDATES = Array.isArray(config.accentCandidates) ? config.accentCandidates.slice() : [];
    DEPRECATED_PRIMS = Object.create(null);
    DEPRECATED_DEFS = {};
    (config.deprecatedPrims || []).forEach(function (n) { DEPRECATED_PRIMS[n] = true; });
    Object.keys(config.prims).forEach(function (name) {
      if (DEPRECATED_PRIMS[name]) {
        DEPRECATED_DEFS[name] = config.prims[name];
        res.deprecated++;
        return;
      }
      var def = config.prims[name];
      var v = validatePrimDef(name, def);
      if (!v.ok) { res.warnings.push(name + ': ' + v.errors.join(',')); return; }
      if (PRIMS[name]) res.overridden++;
      PRIMS[name] = compilePrim(def);
      PRIM_DEFS[name] = def;
      res.count++;
    });
    res.ok = res.count > 0;
    return res;
  }
  function getLLMContext() {
    var names = Object.keys(PRIM_DEFS).length ? Object.keys(PRIM_DEFS) : Object.keys(PRIMS);
    return {
      schema: 'orb.motion.dsl/v1',
      usage: '只输出 motion 对象：{intent,expression,parts:[[prim,amp,at,dur,shape]...],dur,accent}。prim 必须来自下面的 prims 列表；amp 建议 0.4~1.5（最高 2.2），dur 0.8~6 秒。expression 可同时指定表情（happy/excited/gentle/shy/think/sad/surprise/neutral/angry/fear/worried/disgust/contempt/smug/love/proud/curious/sleepy/focused/playful/relieved/awkward，以及二次元青年女性常用神态 pout撇嘴/sidelong偷瞄/starry星星眼/smirk坏笑/lipbite咬唇/deadpan无语/tsundere傲娇/sly狡黠/teary泪眼/squintlaugh眯眼笑/puff鼓腮/dumbfound惊呆/wry坏心思/coquette撒娇/fierce认真/upset委屈/daze恍惚/patient耐心/headtilt歪头；wink眨眼/eyeroll翻白眼/stare凝视/browraise挑眉/pucker嘟嘴/tongueout吐舌/lipspress抿嘴/grin露齿笑/gasp倒吸气；blush脸红/bashful羞涩/flustered慌乱/panic惊恐/timid胆怯/hideface捂脸/bliss陶醉闭眼/giggle窃笑/sweet甜笑/smitten心动/lovestruck花痴；puzzled疑惑/questioning疑问/realization恍然/pensive沉思/brooding忧郁；helpless无奈/dejected失意/resentful幽怨/aloof冷傲/haughty傲气/scornful轻蔑；composed冷静/relaxed放松/eager期待/airheaded天然呆/yawn哈欠/sobb哭泣/facepalm扶额/perfunctory敷衍；microsmile憋笑/microbrow眉闪/microfrown微皱眉/microlip唇抽/microglance微瞥/microsurprise微惊）。可在表情名后加 @强度（如 smirk@0.6、happy@0.9），0.2~1.0 对应轻到重，不填默认 0.8；限时生效后平滑回落到心境基准；不填则保持当前表情。手臂仅单轴小幅摆动，不能表达叉腰/抱胸/托腮/指向/捂脸等需旋转与手型的姿态。不要输出低层曲线。',
      prims: names.map(function (n) {
        var d = PRIM_DEFS[n] || {};
        return {
          name: n, label: d.label || n, group: d.group || '', urges: d.urges || [],
          blineDirect: d.blineDirect || null,
          channels: (d.channels || []).map(function (c) { return c.param; })
        };
      }),
      accents: ACCENT_CANDIDATES.slice(),
      version: (PRIM_CONFIG && PRIM_CONFIG.version) || 'builtin',
    };
  }

  /* ── LLM 动作 DSL：语义组合 → 本地确定性 B 线 9 维曲线 ─────────────
     安全闸：白名单原语、时长/幅度/数量上限、非法项丢弃、失败静默。 */
  function isPrimName(n, allowDeprecated) {
    return typeof n === 'string' && (!!PRIMS[n] || (!!allowDeprecated && !!DEPRECATED_DEFS[n]));
  }
  function validateMotionDsl(dsl, opts) {
    opts = opts || {};
    var allowDeprecated = !!opts.allowDeprecated;
    if (!dsl || typeof dsl !== 'object') return { ok: false, errors: ['dsl missing'] };
    var errs = [];
    var rawParts = dsl.parts || dsl.prims || [];
    if (!Array.isArray(rawParts)) return { ok: false, errors: ['parts must be array'] };
    var maxParts = num(opts.maxParts, 5);
    var out = {
      intent: String(dsl.intent || '').slice(0, 80),
      /* 幅度/时长上限按 2.5D 实测放宽（2026-12-04）：
         angleX/Z 在 B=2 时头颈错位 23.8/11.9px、补底层仍连续，B=3.2 达 35.3px 逼近断层；
         故 B 线动作部件上限放宽但仍在实测安全区内。 */
      dur: clamp(num(dsl.dur, 2.2), 0.8, 6),
      style: String(dsl.style || 'gentle').slice(0, 32),
      accent: isPrimName(dsl.accent, allowDeprecated) ? dsl.accent : '',
      seed: num(dsl.seed, 1),
      /* 表情/神态：agent 可在同一 DSL 里改，常驻直到下一次显式修改（页面侧实现）。 */
      expression: /^[a-z_]{1,24}$/i.test(String(dsl.expression || '')) ? String(dsl.expression).toLowerCase() : '',
      parts: []
    };
    rawParts.slice(0, maxParts).forEach(function (p) {
      var name = Array.isArray(p) ? p[0] : (p && p.prim);
      var amp = Array.isArray(p) ? p[1] : (p && p.amp);
      var at = Array.isArray(p) ? p[2] : (p && (p.at !== undefined ? p.at : p.start));
      var dur = Array.isArray(p) ? p[3] : (p && (p.duration !== undefined ? p.duration : p.dur));
      var shape = Array.isArray(p) ? p[4] : (p && p.shape);
      if (!isPrimName(name, allowDeprecated)) { errs.push('unknown prim: ' + String(name)); return; }
      out.parts.push([
        name,
        clamp(num(amp, 1), -2.2, 2.2),
        clamp(num(at, 0), 0, 3.5),
        clamp(num(dur, 1.5), 0.4, 4),
        ['pulse', 'hold', 'snap'].indexOf(shape) >= 0 ? shape : 'pulse'
      ]);
    });
    if (!out.parts.length) errs.push('no valid parts');
    if (out.accent && out.parts.length < maxParts && !out.parts.some(function (p) { return p[0] === out.accent; })) {
      out.parts.push([out.accent, 0.35, 0.2, 1.2, 'pulse']);
    }
    return { ok: out.parts.length > 0, dsl: out, errors: errs };
  }
  function addB(out, key, v) {
    if (!BLINE_KEYS[key] || !v) return;
    out[key] = (out[key] || 0) + v;
  }
  function mapCubismToB(out, id, v) {
    if (!v) return;
    switch (id) {
      case 'ParamAngleX': addB(out, 'ax', v / 30 * 0.6); break;
      case 'ParamAngleY': addB(out, 'ay', v / 30 * 0.35); break;
      case 'ParamAngleZ': addB(out, 'az', v / 30 * 0.6); break;
      case 'ParamBodyAngleX':
      case 'ParamBodyAngleZ': addB(out, 'body', v / 10 * 0.3); break;
      case 'ParamBodyLean': addB(out, 'body', v * 0.18); break;
      case 'ParamEyeBallX': addB(out, 'ex', v); break;
      case 'ParamEyeBallY': addB(out, 'ey', v); break;
      case 'ParamEyeLOpen': addB(out, 'eL', v); break;
      case 'ParamEyeROpen': addB(out, 'eR', v); break;
      case 'ParamEyeLSmile': addB(out, 'eL', v * 0.12); break;
      case 'ParamEyeRSmile': addB(out, 'eR', v * 0.12); break;
      case 'ParamMouthOpenY':
      case 'ParamJawOpen': addB(out, 'mo', v); break;
      case 'ParamBrowLY':
      case 'ParamBrowRY': addB(out, 'br', v * 0.55); break;
      case 'ParamMouthForm': addB(out, 'mf', v * 0.6); break;
      case 'ParamArmLSwing': addB(out, 'armYL', v * 0.9); addB(out, 'az', v * 0.08); break;
      case 'ParamArmRSwing': addB(out, 'armYR', v * 0.9); addB(out, 'az', v * 0.08); break;
      case 'ParamBreath':
      case 'ParamBustY': addB(out, 'ay', v * 0.08); break;
      case 'ParamHairFront2Y':
      case 'ParamHairBack1Y': addB(out, 'az', v / 20 * 0.14); break;
      default:
        if (/^ParamArm/.test(id)) addB(out, 'az', v * 0.08);
        break;
    }
  }
  function sampleDslFrame(dsl, t, opts) {
    var checked = validateMotionDsl(dsl, opts);
    var out = {};
    if (!checked.ok) return out;
    var parts = checked.dsl.parts;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i], name = p[0], amp = p[1], at = p[2], dur = p[3], shape = p[4];
      var fn = PRIMS[name];
      if (!fn) continue;
      var st = { shape: shape, overshoot: 0 };
      var cub = {};
      fn(cub, amp, at, dur, st, t);
      Object.keys(cub).forEach(function (id) { mapCubismToB(out, id, cub[id]); });
      var def = PRIM_DEFS[name];
      if (def && def.blineDirect && typeof def.blineDirect === 'object') {
        var e = env(t, at, dur, st);
        Object.keys(def.blineDirect).forEach(function (k) {
          addB(out, k, num(def.blineDirect[k], 0) * amp * e);
        });
      }
    }
    /* 2.5D 实测边界（2026-12-04）：页面侧 parameterRanges 已放到 angle ±2.2 /
       body ±2.4，40 层 PSD 顶点扫描显示 B=2 时头颈错位 23.8px 仍连续、B=3.2
       才逼近断层。此处旧值 ±0.6 会先把头部原语钳死（tilt/nod 实测恰好 0.600），
       导致 agent 的复杂头部动作永远到不了自然幅度。改为按 opts.axisLimit 解钳：
       2.5D 调用传 axisLimit=2.2；Live2D 侧不传则维持 0.6，不影响既有模型。 */
    var axisLimit = clamp(num(opts && opts.axisLimit, 0.6), 0.6, 2.4);
    var bodyLimit = clamp(num(opts && opts.bodyLimit, 0.6), 0.6, 2.6);
    out.ax = clamp(num(out.ax), -axisLimit, axisLimit);
    out.ay = clamp(num(out.ay), -axisLimit, axisLimit);
    out.az = clamp(num(out.az), -axisLimit, axisLimit);
    out.body = clamp(num(out.body), -bodyLimit, bodyLimit);
    out.armYL = clamp(num(out.armYL), -1, 1);
    out.armYR = clamp(num(out.armYR), -1, 1);
    out.eL = clamp(num(out.eL), -1, 1);
    out.eR = clamp(num(out.eR), -1, 1);
    out.ex = clamp(num(out.ex), -1, 1);
    out.ey = clamp(num(out.ey), -1, 1);
    out.mo = clamp(num(out.mo), 0, 1);
    out.br = clamp(num(out.br), -1, 1);
    out.mf = clamp(num(out.mf), -1, 1);
    return out;
  }
  function buildMotion3FromDsl(dsl, opts) {
    var checked = validateMotionDsl(dsl, opts);
    if (!checked.ok) return null;
    var d = checked.dsl;
    var phrase = { dur: d.dur, parts: d.parts, style: { overshoot: 0.06, asym: 0.12 } };
    return buildMotion3(phrase, { fps: 30, seed: d.seed });
  }

  /* ── 手势原语库：每个原语只写自己负责的参数，可任意叠加 ── */
  var PRIMS = {
    tilt: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleZ', a * 9 * e);
      add(o, 'ParamBodyAngleZ', a * 1.6 * e);
      add(o, 'ParamHairFront2Y', -a * 2.6 * e);
    },
    head_down: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleX', a * 8 * e);
      add(o, 'ParamBodyAngleX', a * 1.5 * e);
    },
    head_up: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleX', -a * 7 * e);
      add(o, 'ParamBodyLean', -a * 0.08 * e);
    },
    nod: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleX', a * 7 * Math.sin(TAU * 1.2 * ((t - at) / d)) * e);
      add(o, 'ParamHairFront2Y', a * 2 * Math.sin(TAU * 1.2 * ((t - at) / d)) * e);
    },
    head_bob: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleX', a * 4 * Math.sin(TAU * 1.8 * ((t - at) / d)) * e);
      add(o, 'ParamBodyAngleX', a * 1.2 * Math.sin(TAU * 1.8 * ((t - at) / d) - 0.4) * e);
    },
    shake_small: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamAngleZ', a * 2.6 * Math.sin(TAU * 6 * ((t - at) / d)) * e);
      add(o, 'ParamBodyAngleZ', a * 1.4 * Math.sin(TAU * 6 * ((t - at) / d) - 0.5) * e);
    },
    lean: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBodyLean', a * 0.22 * e);
      add(o, 'ParamBodyAngleX', a * 2.0 * e);
      add(o, 'ParamAngleX', a * 1.8 * e);
    },
    lean_back: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBodyLean', -a * 0.2 * e);
      add(o, 'ParamAngleX', -a * 3 * e);
      add(o, 'ParamBreath', a * 0.22 * e);
    },
    recoil: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBodyLean', -a * 0.18 * e);
      add(o, 'ParamBodyAngleX', -a * 2.4 * e);
      add(o, 'ParamAngleX', -a * 3 * e);
    },
    brow: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBrowLY', a * 0.36 * e);
      add(o, 'ParamBrowRY', a * 0.36 * e);
      add(o, 'ParamBrowLAngle', a * 0.26 * e);
      add(o, 'ParamBrowRAngle', -a * 0.26 * e);
    },
    brow_down: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBrowLY', -a * 0.32 * e);
      add(o, 'ParamBrowRY', -a * 0.32 * e);
      add(o, 'ParamGloom', a * 0.22 * e);
    },
    mouth: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamMouthForm', a * 0.34 * e);
      add(o, 'ParamMouthCornerL', a * 0.22 * e);
      add(o, 'ParamMouthCornerR', a * 0.22 * e);
    },
    press: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamMouthPressLipOpen', a * 0.5 * e);
      add(o, 'ParamMouthForm', -a * 0.2 * e);
      add(o, 'ParamMouthShrug', a * 0.18 * e);
    },
    eye_smile: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamEyeLSmile', a * 0.8 * e);
      add(o, 'ParamEyeRSmile', a * 0.8 * e);
      add(o, 'ParamEyeLOpen', -a * 0.42 * e);
      add(o, 'ParamEyeROpen', -a * 0.42 * e);
    },
    eye_half: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamEyeLOpen', -a * 0.5 * e);
      add(o, 'ParamEyeROpen', -a * 0.5 * e);
      add(o, 'ParamEyeLSquint', a * 0.2 * e);
    },
    eye_wide: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamEyeLBounce', a * 0.45 * e);
      add(o, 'ParamEyeRBounce', a * 0.45 * e);
      add(o, 'ParamBrowLY', a * 0.25 * e);
    },
    squint: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamEyeLSquint', a * 0.55 * e);
      add(o, 'ParamEyeRSquint', a * 0.55 * e);
    },
    cheek: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamCheek', a * 0.55 * e);
    },
    puff: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamCheekPuff', a * 0.62 * e);
      add(o, 'ParamMouthFunnel', a * 0.25 * e);
      add(o, 'ParamCheek', a * 0.3 * e);
    },
    breathe: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBreath', a * 0.38 * e);
      add(o, 'ParamBodyLean', -a * 0.05 * e);
    },
    breathe_out: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBreath', -a * 0.42 * e);
      add(o, 'ParamBodyLean', a * 0.05 * e);
    },
    bounce: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamProportion', a * 0.12 * Math.abs(Math.sin(TAU * 1.3 * ((t - at) / d))) * e);
      add(o, 'ParamHairFront2Y', a * 2.5 * Math.sin(TAU * 1.3 * ((t - at) / d)) * e);
    },
    sway: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      var s = Math.sin(TAU * 0.55 * ((t - at) / d));
      add(o, 'ParamBodyAngleZ', a * 3.2 * s * e);
      add(o, 'ParamAngleZ', -a * 1.1 * s * e);
      add(o, 'ParamBodyAngleX', a * 0.8 * Math.sin(TAU * 0.55 * ((t - at) / d) - 0.6) * e);
    },
    hair: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamHairFront2Y', a * 5 * e);
      add(o, 'ParamHairBack1Y', -a * 3.5 * e);
    },
    arm_r: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamArmRSwing', a * 0.55 * e);
    },
    arm_l: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamArmLSwing', a * 0.55 * e);
    },
    arm_both: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamArmLSwing', -a * 0.45 * e);
      add(o, 'ParamArmRSwing', a * 0.45 * e);
    },
    arm_small: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamArmLSwing', -a * 0.22 * e);
      add(o, 'ParamArmRSwing', a * 0.22 * e);
    },
    arm_r_wave: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      var x = (t - at) / d;
      add(o, 'ParamArmRSwing', a * (0.5 + 0.3 * Math.sin(TAU * 3 * x)) * e);
      add(o, 'ParamAngleZ', -a * 2 * e);
    },
    bust: function (o, a, at, d, st, t) {
      var e = env(t, at, d, st);
      add(o, 'ParamBustY', a * 0.28 * e);
    },
  };

  /* ── 配方 → 一条标准 motion3（线性段，30fps，首尾回中性） ── */
  function buildPhrase(recipe, style, rnd, intensity) {
    var dur0 = num(recipe.dur, 3.0);
    var parts = [];
    var maxEnd = 0;
    (recipe.parts || []).forEach(function (p) {
      if (!PRIMS[p[0]]) return;
      var at = num(p[2], 0) + (rnd() - 0.5) * 0.12;
      if (at < 0) at = 0;
      var d = Math.max(0.5, num(p[3], 1.6) / Math.max(0.5, num(style.tempo, 1)));
      parts.push([p[0], num(p[1], 1) * num(style.amp, 1) * (0.8 + 0.2 * num(intensity, 1)),
        at, d, { overshoot: num(style.overshoot, 0), shape: p[4] || 'pulse' }]);
      maxEnd = Math.max(maxEnd, at + d);
    });
    if (!parts.length) return null;
    var dur = Math.min(Math.max(dur0, maxEnd + 0.35), dur0 * 1.6 + 0.6);
    return { dur: dur, parts: parts };
  }

  /* 风格里的左右不对称与速度差：真人不会两边一模一样 */
  function sideGain(style, rnd, sign) {
    var asym = clamp(num(style.asym, 0), 0, 1);
    return 1 + (rnd() * 2 - 1) * asym * 0.5 * sign;
  }

  function buildMotion3(phrase, opts) {
    opts = opts || {};
    var fps = num(opts.fps, 30);
    var dur = Math.max(1.0, num(phrase.dur, 3));
    var n = Math.round(dur * fps);
    var frames = [];
    var rnd = mulberry32(num(opts.seed, 1));
    for (var i = 0; i <= n; i++) {
      var t = i / fps;
      var o = {};
      for (var k = 0; k < phrase.parts.length; k++) {
        var p = phrase.parts[k];
        var fn = PRIMS[p[0]];
        if (!fn) continue;
        /* 每次采样都用同一侧增益，保证左右不对称在整条曲线上一致 */
        var gain = p[5] != null ? p[5] : (p[5] = sideGain(phrase.style || {}, rnd, /arm_l|arm_both/.test(p[0]) ? -1 : 1));
        fn(o, p[1] * gain, p[2], p[3], p[4], t);
      }
      frames.push(o);
    }
    var ids = {};
    frames.forEach(function (f) { Object.keys(f).forEach(function (id) { ids[id] = 1; }); });
    var curves = [];
    var NEUTRAL = { ParamEyeLOpen: 1, ParamEyeROpen: 1 };
    Object.keys(ids).forEach(function (id) {
      var base = NEUTRAL[id] || 0;
      var vals = frames.map(function (f) { return limit(id, base + (f[id] || 0)); });
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      if (hi - lo < 0.004) return;   // 全程没动，别塞空曲线
      var seg = [0, r4(vals[0])];
      for (var i = 1; i <= n; i++) {
        var t = Math.min(dur, i / fps);
        seg.push(0, r4(t), r4(vals[i]));
      }
      curves.push({ Target: 'Parameter', Id: id, Segments: seg });
    });
    var segTotal = 0, ptTotal = 0;
    curves.forEach(function (c) { segTotal += (c.Segments.length - 2) / 3; ptTotal += c.Segments.length; });
    return {
      Version: 3,
      Meta: {
        Duration: r4(dur), Fps: fps, Loop: false, AreBeziersRestricted: true,
        CurveCount: curves.length, TotalSegmentCount: segTotal, TotalPointCount: ptTotal,
        UserDataCount: 0, TotalUserDataSize: 0, MotionGroup: 'OrbImprov', Priority: 3,
      },
      Curves: curves,
    };
  }

  function styleFor(persona, cfg, opts) {
    var table = (cfg && cfg.personaStyle) || {};
    var st = table[persona] || table.gentle || {};
    var energy = clamp01(num(opts && opts.energy, 0.5));
    var intensity = num(opts && opts.intensity, 1);
    return {
      amp: num(st.amp, 1) * (0.82 + 0.28 * clamp01(intensity)),
      tempo: num(st.tempo, 1) * (0.9 + 0.2 * energy),
      overshoot: num(st.overshoot, 0.06),
      hold: num(st.hold, 1),
      asym: num(st.asym, 0.12),
      micro: num(st.micro, 1),
    };
  }

  function synthesize(input) {
    input = input || {};
    var cfg = input.config || {};
    var recipe = (cfg.recipes || {})[input.recipe];
    if (!recipe) return null;
    var persona = input.persona || 'gentle';
    var style = styleFor(persona, cfg, input);
    var baseSeed = num(input.seed, num(cfg.seed, 1)) + hashStr(String(input.recipe));
    var rnd = mulberry32(baseSeed);
    /* 结构级变化：一半概率再叠一个"点缀原语"，同一条配方也不是每次一模一样。 */
    var parts = (recipe.parts || []).slice();
    if (rnd() < num(cfg.accentChance, 0.5)) {
      var accents = cfg.accents || [];
      if (accents.length) {
        parts.push([accents[Math.floor(rnd() * accents.length)],
          0.22 + rnd() * 0.3, 0.1 + rnd() * 0.7, 1.2 + rnd() * 1.1]);
      }
    }
    var phrase = buildPhrase({ dur: recipe.dur, parts: parts }, style, rnd, input.intensity);
    if (!phrase) return null;
    phrase.style = style;
    var seed2 = mulberry32(baseSeed ^ 0x9e3779b9)() * 1e9;
    var motion3 = buildMotion3(phrase, { fps: 30, seed: seed2 });
    return {
      recipe: input.recipe, name: 'improv_' + input.recipe + '_' + (input.serial || 0),
      duration: motion3.Meta.Duration, motion3: motion3, style: style,
      urge: recipe.urge || '', curves: motion3.Meta.CurveCount,
    };
  }

  /* ── 驱力：心境 + 快变量 + 人格 + 背景 → 0..1.6 ── */
  function computeUrges(cfg, input) {
    var dims = input.dims || {}, fast = input.fast || {}, tags = input.tags || [];
    var defs = cfg.urges || {}, out = {};
    var affinity = (cfg.personaAffinity || {})[input.persona] || {};
    var mods = cfg.contextMods || {};
    Object.keys(defs).forEach(function (key) {
      var d = defs[key], v = num(d.base, 0);
      var dd = d.dims || {};
      Object.keys(dd).forEach(function (dim) {
        v += num(dd[dim]) * ((clamp01(num(dims[dim], 0.5)) - 0.5) * 2);
      });
      var ff = d.fast || {};
      Object.keys(ff).forEach(function (f) {
        v += num(ff[f]) * clamp(num(fast[f], 0), -1, 1);
      });
      var tt = d.tags || {};
      tags.forEach(function (tag) { v += num(tt[tag], 0); });
      tags.forEach(function (tag) { v *= num((mods[tag] || {})[key], 1); });
      v *= num(affinity[key], 1);
      out[key] = clamp(v, 0, 1.6);
    });
    var delay = num(input.delayMs, 0);
    if (delay > 800) out.think = clamp(num(out.think) + Math.min(0.55, (delay - 800) / 3200 * 0.55), 0, 1.6);
    return out;
  }

  function createAutonomy(cfg) {
    cfg = cfg || {};
    var rnd = mulberry32(num(cfg.seed, 1) | 0);
    var state = {
      lastAt: 0, nextGap: 0, history: [], cooldowns: {}, serial: 0,
      lastDecision: null, lastUrges: null,
    };
    var gap = cfg.minGapMs || [5200, 12000];

    function blocked(tags) {
      var block = (cfg.gates && cfg.gates.blockTags) || [];
      return tags.some(function (t) { return block.indexOf(t) >= 0; });
    }

    function novelty(id, now) {
      var n = 1, win = num(cfg.noveltyWindow, 5), recent = num(cfg.recentWindowMs, 240000);
      var idx = -1;
      for (var i = 0; i < state.history.length; i++) {
        if (state.history[i].id === id) { idx = i; break; }
      }
      if (idx >= 0) {
        n *= idx === 0 ? 0.12 : (idx < win ? 0.30 : 0.60);
        if (now - state.history[idx].at < recent) n *= 0.6;
      }
      return n;
    }

    function evaluate(input) {
      input = input || {};
      if (!cfg.enabled) return null;
      var now = num(input.now, Date.now());
      var tags = input.tags || [];
      state.lastUrges = computeUrges(cfg, input);
      if (blocked(tags)) { state.lastDecision = null; return null; }

      var perMin = num(cfg.maxPerMinute, 5);
      var recentCount = state.history.filter(function (h) { return now - h.at < 60000; }).length;
      if (recentCount >= perMin) { state.lastDecision = null; return null; }
      if (now - state.lastAt < state.nextGap) return null;

      var cands = [];
      (cfg.behaviors || []).forEach(function (b) {
        var cd = num(b.cooldownMs, 0);
        if (state.cooldowns[b.id] && now - state.cooldowns[b.id] < cd) return;
        var avoid = b.avoidTags || [];
        if (avoid.length && tags.some(function (t) { return avoid.indexOf(t) >= 0; })) return;
        var u = num(state.lastUrges[b.urge], 0);
        if (u <= 0.01) return;
        var score = u * num(b.weight, 1) * novelty(b.id, now) * (0.82 + 0.36 * rnd());
        cands.push({ b: b, score: score });
      });
      if (!cands.length) { state.lastDecision = null; return null; }
      cands.sort(function (a, b) { return b.score - a.score; });
      if (cands[0].score < num(cfg.threshold, 0.16)) { state.lastDecision = null; return null; }

      /* 软最大：让"第二想做"的事也有机会，避免每次都是同一件 */
      var top = cands.slice(0, 4);
      var T = Math.max(0.05, num(cfg.temperature, 0.5)) * (0.7 + 0.6 * rnd());
      var weights = top.map(function (c) { return Math.exp((c.score - top[0].score) / T); });
      var sum = weights.reduce(function (a, b) { return a + b; }, 0);
      var pick = rnd() * sum, chosen = top[0], acc = 0;
      for (var i = 0; i < top.length; i++) {
        acc += weights[i];
        if (pick <= acc) { chosen = top[i]; break; }
      }
      var dec = {
        id: chosen.b.id, urge: chosen.b.urge, kind: chosen.b.kind,
        motion: chosen.b.motion || null, recipe: chosen.b.recipe || null,
        score: Math.round(chosen.score * 1000) / 1000,
        urgeValue: Math.round(num(state.lastUrges[chosen.b.urge]) * 1000) / 1000,
        reason: chosen.b.urge + ':' + Math.round(num(state.lastUrges[chosen.b.urge]) * 100) / 100,
      };
      state.lastDecision = dec;
      return dec;
    }

    function notePlayed(id, now) {
      now = num(now, Date.now());
      state.lastAt = now;
      state.cooldowns[id] = now;
      state.history.unshift({ id: id, at: now });
      if (state.history.length > 40) state.history.length = 40;
      var lo = num(gap[0], 5200), hi = num(gap[1], 12000);
      state.nextGap = (lo + (hi - lo) * rnd()) * (0.75 + 0.5 * rnd());
      state.serial++;
    }

    /* 启动/刚被交互后先安静一会儿，避免一进桌面就自顾自演起来 */
    function defer(ms) {
      state.lastAt = Date.now();
      state.nextGap = num(ms, 5000);
    }

    function status(now) {
      now = num(now, Date.now());
      return {
        urges: state.lastUrges, last: state.lastDecision,
        history: state.history.slice(0, 8).map(function (h) { return h.id; }),
        waitMs: Math.max(0, Math.round(state.nextGap - (now - state.lastAt))),
        serial: state.serial,
      };
    }

    return { evaluate: evaluate, notePlayed: notePlayed, status: status, defer: defer };
  }

  /* ── 每帧微动作：呼吸、换重心、头部漂移、发丝延迟、眼球微扫视 ──
     返回的是"叠加量"，由桌宠页加到动作/视线之上；幅度小但持续，是"活着"的关键。 */
  function microLayer(t, s) {
    s = s || {};
    var st = s.style || {};
    var micro = num(s.micro, num(st.micro, 1));
    var w = num(s.weight, 1);
    var energy = clamp01(num(s.energy, 0.5));
    var amp = micro * w * (0.7 + 0.6 * energy);
    var out = {};
    out.ParamAngleZ = 0.85 * amp * noise(t / 7.0, 1.7);
    out.ParamAngleX = 0.65 * amp * noise(t / 9.3, 4.2);
    out.ParamBodyAngleZ = 1.15 * amp * noise(t / 11.7, 2.3);
    out.ParamBodyAngleX = 0.55 * amp * noise(t / 13.1, 5.1);
    out.ParamBodyLean = 0.018 * amp * noise(t / 15.3, 3.3);
    out.ParamBreath = 0.10 * amp * Math.sin(TAU * t / 4.4);
    out.ParamHairFront2Y = -0.22 * amp * noise((t - 0.18) / 9.3, 4.2);
    out.ParamHairBack1Y = -0.18 * amp * noise((t - 0.26) / 11.7, 2.3);
    out.ParamArmLSwing = 0.02 * amp * noise(t / 6.5, 7.1);
    out.ParamArmRSwing = 0.02 * amp * noise(t / 6.9, 8.3);
    if (s.following === false) {
      out.ParamEyeBallX = 0.055 * amp * noise(t / 1.7, 9.4);
      out.ParamEyeBallY = 0.04 * amp * noise(t / 2.1, 11.2);
    }
    return out;
  }

  return {
    version: '1.0',
    RANGES: RANGES, PRIMS: PRIMS,
    mulberry32: mulberry32, hashStr: hashStr, noise: noise,
    buildMotion3: buildMotion3, buildPhrase: buildPhrase,
    styleFor: styleFor, synthesize: synthesize,
    WAVE_TYPES: WAVE_TYPES, primValue: primValue, compilePrim: compilePrim,
    validatePrimDef: validatePrimDef, registerPrims: registerPrims,
    getLLMContext: getLLMContext, validateMotionDsl: validateMotionDsl,
    sampleDslFrame: sampleDslFrame, buildMotion3FromDsl: buildMotion3FromDsl,
    computeUrges: computeUrges, createAutonomy: createAutonomy,
    microLayer: microLayer,
  };
});
