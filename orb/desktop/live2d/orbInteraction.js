/* ORB Live2D 交互与表演决策（2026-11-25）
 *
 * 纯函数模块，无 DOM / PIXI 依赖：浏览器里挂 window.OrbInteraction，Node 里可 require 单测。
 *
 * 表情神态由三层共同决定：
 *   ① 心境 affectState：九维 + 两快变量 + 五档 mood → VAD + 连续微表情基线
 *   ② 性格 persona：PAD 底色 + 表情混音偏置 + 增益（强度/微动/眨眼/视线/动作频率）
 *   ③ 对话背景 context：用户情绪 / 疲劳 / 时段 / 沉默 / 刚说过话 / 事件 / 回复延迟
 *      → 参数偏置 + 表情混音偏置 + 硬闸（不主动动作 / 视线不游移）
 *
 * 参考：Soullink EmotionIntent/VAD/FACS/parameterMap/ownership；LumiPet 的
 * afterMotionUpdate 写入时机与多表情混音规则；Open-LLM-VTuber / Molili 的
 * 多维情绪向量 → Live2D 参数连续混合。刻意不引入外部 SDK（PIXI v4 兼容）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrbInteraction = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var clamp = function (v, lo, hi) {
    var n = Number(v);
    if (!Number.isFinite(n)) n = 0;
    return Math.max(lo, Math.min(hi, n));
  };
  var clamp01 = function (v) { return clamp(v, 0, 1); };
  var num = function (v, d) { var n = Number(v); return Number.isFinite(n) ? n : (d || 0); };
  var pos = function (v) { return clamp01((clamp(v, -1, 1) + 1) / 2); };

  /* Cubism 参数常见范围；未知参数按 -1..1 处理，避免写越界。 */
  var RANGES = {
    ParamEyeLOpen: [0, 1], ParamEyeROpen: [0, 1],
    ParamEyeLSmile: [0, 1], ParamEyeRSmile: [0, 1],
    ParamEyeLSquint: [0, 1], ParamEyeRSquint: [0, 1],
    ParamEyeLBounce: [-1, 1], ParamEyeRBounce: [-1, 1],
    ParamCheek: [0, 1], ParamCheekPuff: [0, 1],
    ParamGloom: [0, 1], ParamMouthOpenY: [0, 1], ParamJawOpen: [0, 1],
    ParamMouthForm: [-1, 1], ParamMouthCornerL: [-1, 1], ParamMouthCornerR: [-1, 1],
    ParamEyeBallX: [-1, 1], ParamEyeBallY: [-1, 1],
    ParamBrowLAngle: [-1, 1], ParamBrowRAngle: [-1, 1],
    ParamBrowLY: [-1, 1], ParamBrowRY: [-1, 1],
    ParamBodyLean: [-1, 1], ParamBreath: [-1, 1],
  };
  function limit(id, v) {
    var r = RANGES[id] || [-1, 1];
    return clamp(v, r[0], r[1]);
  }

  /* ── 命中部位：归一化坐标 → 语义部位。多个椭圆/矩形按 priority 取最高。 ── */
  function inArea(a, nx, ny) {
    if (a.shape === 'rect') {
      return nx >= a.x && nx <= a.x + a.w && ny >= a.y && ny <= a.y + a.h;
    }
    var dx = (nx - num(a.cx)) / Math.max(0.0001, num(a.rx, 0.01));
    var dy = (ny - num(a.cy)) / Math.max(0.0001, num(a.ry, 0.01));
    return dx * dx + dy * dy <= 1;
  }
  function resolvePart(bounds, lx, ly, areas) {
    if (!bounds || !bounds.width || !bounds.height) return null;
    var nx = (lx - bounds.x) / bounds.width;
    var ny = (ly - bounds.y) / bounds.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    var best = null;
    for (var i = 0; i < (areas || []).length; i++) {
      var a = areas[i];
      if (!inArea(a, nx, ny)) continue;
      if (!best || num(a.priority) > num(best.priority)) best = a;
    }
    if (!best) return null;
    return best.id === 'hand' ? ('hand_' + (best.side === 'r' ? 'r' : 'l')) : best.id;
  }

  /* ── 对话背景 → tags（只收结构化信号，不读用户原文） ── */
  function contextTags(ctx, cfg) {
    var c = ctx || {};
    var cc = (cfg && ((cfg.performance && cfg.performance.context) || cfg.context)) || {};
    var out = [];
    var hour = Number.isFinite(Number(c.hour)) ? Number(c.hour) : new Date().getHours();
    var night = cc.lateNightHours || [23, 5];
    if (hour >= night[0] || hour < night[1]) out.push('late_night');

    var now = Number.isFinite(Number(c.now)) ? Number(c.now) : Date.now();
    var lastSpeech = num(c.lastSpeechAt, 0);
    var lastEvent = num(c.lastEventAt, 0);
    if (lastSpeech && now - lastSpeech < num(cc.recentSpeechMs, 480000)) out.push('recent_speech');
    if (!lastSpeech && !lastEvent) out.push('silence');
    else if (now - Math.max(lastSpeech, lastEvent) > num(cc.silenceMs, 900000)) out.push('silence');
    if (c.proactivityMode === 'off') out.push('quiet');
    if (c.busy) out.push('busy');

    var feeling = String((c.userFeeling && c.userFeeling.label) || c.userFeeling || '');
    var needsSupport = !!(c.userFeeling && c.userFeeling.needsSupport);
    if (['sad', 'anxious', 'angry', 'distress'].indexOf(feeling) >= 0 || needsSupport) {
      out.push('user_distress');
    }
    if (feeling === 'tired' || ['tired', 'exhausted'].indexOf(String(c.fatigueStage || '')) >= 0) {
      out.push('user_tired');
    }
    var ev = String(c.event || '');
    if (/praise|compliment|表扬|夸/.test(ev)) out.push('compliment');
    if (/fail|setback|error|失败|挫折/.test(ev)) out.push('setback');
    return out.filter(function (t, i, a) { return a.indexOf(t) === i; });
  }

  /* src 支持两种形状：[[id, weight], ...]（配置里的混音表）或 {id: weight}（偏置表）。 */
  function addExpression(target, src, scale) {
    if (!src) return target;
    var s = num(scale, 1);
    if (Array.isArray(src)) {
      src.forEach(function (pair) {
        if (Array.isArray(pair) && pair.length >= 2) {
          target[pair[0]] = num(target[pair[0]]) + num(pair[1]) * s;
        }
      });
    } else {
      Object.keys(src).forEach(function (k) {
        target[k] = num(target[k]) + num(src[k]) * s;
      });
    }
    return target;
  }

  /* ── 主入口：心境 × 性格 × 背景 → 一帧的表演决策 ── */
  function compose(input) {
    var cfg = input && input.config ? input.config : {};
    var perf = cfg.performance || cfg.mood || {};
    var affect = (input && input.affect) || {};
    var dims = affect.dims || {};
    var fast = affect.fast || {};
    var baseline = affect.baseline || {};
    var persona = typeof input.persona === 'string' ? input.persona
      : ((input.persona && input.persona.id) || (affect.personaId) || 'gentle');
    var ctx = input.context || {};
    var tags = contextTags(ctx, cfg);
    var vadCfg = perf.vad || {};
    var pad = (vadCfg.personaPAD || {})[persona] || [0.35, 0.4, 0.45];
    var weights = vadCfg.weights || {};
    var gain = num(vadCfg.gain, 1);

    /* ① 心境相对「该人格基线」的偏移 → VAD；人格底色先垫底。 */
    var vad = { valence: num(pad[0]), arousal: num(pad[1]), dominance: num(pad[2]) };
    ['valence', 'arousal', 'dominance'].forEach(function (axis) {
      var w = weights[axis] || {};
      var sum = 0;
      Object.keys(w).forEach(function (d) {
        var cur = num(dims[d], 0.5), base = num(baseline[d], 0.5);
        sum += (cur - base) * num(w[d]);
      });
      vad[axis] = clamp(vad[axis] + sum * gain, -1, 1);
    });

    /* ② 人格：表情混音偏置 + 强度 / 微动 / 眨眼 / 视线 / 动作频率 */
    var pBias = (perf.personaBias || {})[persona] || {};
    var pLegacy = ((cfg.mood || {}).persona || {})[persona] || {};
    var intensity = clamp(num(pBias.intensity, num(pLegacy.intensity, 1)), 0.6, 1.5);
    var micro = clamp(num(pBias.micro, num(pLegacy.micro, 1)), 0.5, 1.8);
    var motionGain = num(pBias.motionGain, 1);
    var gazeStability = clamp(num(pBias.gazeStability, 0.7), 0, 1);
    var energy = num(dims.energy, 0.5);
    intensity *= 0.75 + 0.25 * clamp01(energy);
    intensity *= 1 + 0.12 * num(fast.arousal, 0);

    /* ③ 心境 → 连续参数基线（dimParams + VAD → 参数） */
    var params = {};
    var dimParams = (cfg.mood || {}).dimParams || {};
    Object.keys(dimParams).forEach(function (d) {
      var v = clamp01(num(dims[d], 0.5));
      (dimParams[d] || []).forEach(function (row) {
        var id = row[0], lo = num(row[1]), hi = num(row[2]), w = num(row[3], 1);
        params[id] = limit(id, lo + (hi - lo) * v * w);
      });
    });
    (vadCfg.vadParams || []).forEach(function (row) {
      var id = row[0], axis = row[1];
      var value = num(row[2]) + (num(row[3]) - num(row[2])) * pos(vad[axis]);
      params[id] = limit(id, num(params[id]) + value * num(row[4], 1) * micro);
    });

    /* ④ 背景 → 参数偏置（小幅度，保留心境主导） */
    var cc = perf.context || cfg.context || {};
    tags.forEach(function (tag) {
      ((cc.tagParams || {})[tag] || []).forEach(function (row) {
        var id = row[0];
        params[id] = limit(id, num(params[id]) + num(row[1]));
      });
    });

    /* ⑤ 表情：五档打底 → 人格偏置 → 背景偏置；多表情混音，不硬切 */
    var blend = {};
    addExpression(blend, (perf.expressionBlends || {})[affect.mood], 1);
    addExpression(blend, pBias.blend || {}, 1);
    tags.forEach(function (tag) { addExpression(blend, (cc.tagExpressions || {})[tag], 1); });
    Object.keys(blend).forEach(function (k) { blend[k] *= intensity; });
    var blendList = Object.keys(blend)
      .filter(function (k) { return blend[k] >= 0.05; })
      .map(function (k) { return [k, num(blend[k].toFixed(3))]; })
      .sort(function (a, b) { return b[1] - a[1]; })
      .slice(0, 3);
    var total = blendList.reduce(function (s, x) { return s + x[1]; }, 0);
    if (total < 0.12) blendList = [];

    /* ⑥ 眨眼节奏：人格基线 × 能量 × 背景（深夜/疲惫眨得慢一点、busy 快一点） */
    var blinkBase = pLegacy.blinkMs || [2600, 4800];
    var blinkScale = num(pBias.blinkScale, 1) / (0.65 + 0.35 * clamp01(energy));
    tags.forEach(function (t) { blinkScale *= num((cc.blinkBoost || {})[t], 1); });
    var blinkMs = [Math.round(clamp(blinkBase[0] * blinkScale, 1000, 9000)),
                   Math.round(clamp(blinkBase[1] * blinkScale, 1500, 12000))];

    /* ⑦ 视线：人格稳定性 + 快变量抖动 + 硬闸（不游移但仍追随光标） */
    var wander = tags.some(function (t) { return (cc.noGazeWanderTags || []).indexOf(t) >= 0; });
    if (wander) gazeStability = 1;
    var jitter = (1 - gazeStability) * 0.10 * (1 + 0.6 * num(fast.arousal, 0)) * micro;
    var gaze = {
      stability: gazeStability,
      jitter: num(jitter.toFixed(3)),
      biasX: num((vad.dominance * 0.06).toFixed(3)),
      biasY: num((vad.valence * 0.04).toFixed(3)),
      blinkMs: blinkMs,
    };

    /* ⑧ 动作：人格偏好 ∪ 心境偏好，背景硬闸 + 延迟 → 思考动作 */
    var prefer = [].concat(pLegacy.prefer || [], (perf.motionPrefByMood || {})[affect.mood] || []);
    prefer = prefer.filter(function (x, i) { return prefer.indexOf(x) === i; });
    var blocked = tags.some(function (t) {
      return (cc.noProactiveMotionTags || []).indexOf(t) >= 0;
    });
    var delay = num(ctx.delayMs, 0);
    var delayMotion = null;
    (cc.delayThink || []).some(function (r) {
      if (delay >= num(r.minMs) && delay < num(r.maxMs)) { delayMotion = r.motion; return true; }
      return false;
    });
    var motion = {
      prefer: blocked ? [] : prefer,
      gain: clamp(motionGain * (0.7 + 0.3 * clamp01(energy)), 0, 2),
      allowProactive: !blocked,
      cooldownMs: num(cc.motionCooldownMs, 6000),
      delayMotion: (!blocked && delayMotion) || null,
    };

    return {
      vad: { valence: num(vad.valence.toFixed(3)), arousal: num(vad.arousal.toFixed(3)),
             dominance: num(vad.dominance.toFixed(3)) },
      tags: tags, persona: persona,
      params: params,
      expressionBlend: blendList,
      expressionHoldMs: Math.round(num((perf.context || {}).expressionHoldMs || num((cfg.mood || {}).expressionHoldMs, 2400))
        * (0.8 + 0.2 * intensity)),
      intensity: num(intensity.toFixed(3)),
      gaze: gaze, motion: motion,
      debug: { mood: affect.mood || '', energy: energy, fast: fast, blocked: blocked },
    };
  }

  /* ── 把 exp3 表情按 Cubism Blend 规则叠到基线参数上 ──
     locked 参数是更高优先级层（如 TTS 口型）拥有的，绝不写。 */
  function applyExpression(base, defs, blend, weight, locked) {
    var out = {};
    Object.keys(base || {}).forEach(function (k) { out[k] = base[k]; });
    var wAll = clamp01(num(weight, 1));
    /* 参数没被基线写过时，必须从"中性值"起算：眼开合的中性是 1，其余是 0。
       否则 smile 的 Multiply(0.75) 会把眼睛从 0 乘到 0 —— 整张脸变成闭眼。 */
    var NEUTRAL = { ParamEyeLOpen: 1, ParamEyeROpen: 1 };
    (blend || []).forEach(function (item) {
      var def = (defs || {})[item[0]];
      if (!def || !def.Parameters) return;
      var w = clamp01(num(item[1])) * wAll;
      if (w <= 0) return;
      def.Parameters.forEach(function (p) {
        if (!p || !p.Id || (locked && locked.indexOf(p.Id) >= 0)) return;
        var cur = out[p.Id];
        if (cur == null) cur = NEUTRAL[p.Id] != null ? NEUTRAL[p.Id] : 0;
        var val = num(p.Value);
        if (p.Blend === 'Add') out[p.Id] = cur + val * w;
        else if (p.Blend === 'Multiply') out[p.Id] = cur * (1 + (val - 1) * w);
        else out[p.Id] = cur * (1 - w) + val * w;  // Overwrite / 默认
        out[p.Id] = limit(p.Id, out[p.Id]);
      });
    });
    return out;
  }

  return {
    clamp: clamp, clamp01: clamp01, resolvePart: resolvePart,
    contextTags: contextTags, compose: compose, applyExpression: applyExpression,
    RANGES: RANGES,
  };
});
