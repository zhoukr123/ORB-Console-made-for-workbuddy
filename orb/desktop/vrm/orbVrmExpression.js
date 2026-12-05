/* ORB VRM 表情 / 神态 / 视线驱动层（2026-11-27）
 *
 * 定位：表现层，不是决策层。
 *   输入 = window.OrbInteraction.compose() 的整帧决策（九维心境 closeness / trust /
 *          energy / calm / curiosity / warmth / playfulness / guard / steadiness
 *          + 快变量 arousal / impulse + persona + 对话背景 tags + mood + gaze）。
 *   输出 = VRM 连续 morph 权重 + 头部姿态 + 视线目标。
 *
 * 借鉴 SoulLink Emotion 3D 的表现层算法：AU→形变连续映射、保持/指数衰减、
 * 帧率无关的平滑、非周期眨眼与微动、头眼分离。不采用其 VAD 三维作为决策输入：
 * 本模型的神态由 ORB 多维信号直接驱动，VAD 只作为 compose() 派生的中间量参与语气。
 *
 * 依赖：无（纯函数 + 状态机），可在 Node 下做单测。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrbVrmExpression = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var clamp = function (v, lo, hi) {
    var n = Number(v); if (!Number.isFinite(n)) n = 0;
    return Math.max(lo, Math.min(hi, n));
  };
  var clamp01 = function (v) { return clamp(v, 0, 1); };
  var num = function (v, d) { var n = Number(v); return Number.isFinite(n) ? n : (d || 0); };
  var approach = function (cur, target, rate, dt) {
    var k = 1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt));
    return cur + (target - cur) * clamp01(k);
  };
  /* 解析临界阻尼：目标切换时速度保留，换表情/临时视线不出现折返跳变。
   * 借鉴 SoulLink 3D 的表现层 damp（ seconds 为到达目标 95% 的参考时间）。 */
  var damp = function (value, velocity, target, seconds, dt) {
    var omega = 4.75 / Math.max(0.04, seconds);
    var offset = value - target;
    var c = velocity + omega * offset;
    var e = Math.exp(-omega * Math.max(0, dt));
    return { value: target + (offset + c * dt) * e, velocity: (velocity - omega * c * dt) * e };
  };
  /* 起止速度/加速度为零的五次缓动，用于点头、摇头的包络 */
  var ease5 = function (t) { t = clamp01(t); return t * t * t * (10 + t * (-15 + t * 6)); };

  /* ── 模型实际拥有的 morph（VRM 1.0 preset，已核实 binds 非空） ── */
  var MORPHS = ['happy', 'sad', 'angry', 'surprised', 'relaxed',
                'blink', 'blinkLeft', 'blinkRight', 'aa', 'ih', 'ou', 'ee', 'oh'];

  /* ── 多维心境 → 表情通道权重。不走 VAD 降维，直接按语义维度取贡献。
   *   每行：[morph, 维度, 方向(+1/-1), 增益, 死区]。
   *   死区用于保留中性：只有偏离人格基线足够远才显现。 ── */
  var DIM_TO_MORPH = [
    ['happy',     'warmth',       +1, 0.85, 0.45],
    ['happy',     'playfulness',  +1, 0.70, 0.42],
    ['happy',     'closeness',    +1, 0.30, 0.55],
    ['relaxed',   'calm',         +1, 0.75, 0.35],
    ['relaxed',   'trust',        +1, 0.25, 0.50],
    ['surprised', 'curiosity',    +1, 0.55, 0.62],
    ['surprised', 'arousal',      +1, 0.35, 0.28],
    ['sad',       'closeness',    -1, 0.45, 0.35],
    ['sad',       'energy',       -1, 0.45, 0.45],
    ['sad',       'warmth',       -1, 0.25, 0.40],
    ['angry',     'guard',        +1, 0.60, 0.30],
    ['angry',     'trust',        -1, 0.35, 0.35],
    ['angry',     'calm',         -1, 0.25, 0.30],
  ];

  /* ── 快变量 → 眼轮 / 眉眼张力（不直接改情绪通道，避免"打一次招呼就变性格"） ── */
  var FAST_TO_MORPH = [
    ['surprised', 'arousal', 0.20],
    ['angry',     'impulse', 0.10],
  ];

  /* ── 背景标签 → 表情硬偏置（SoulLink 的事件风格残留思路，由 ORB tags 提供） ── */
  var TAG_TO_MORPH = {
    user_distress: { sad: 0.35, relaxed: 0.10 },
    user_tired:    { relaxed: 0.25, sad: 0.10 },
    compliment:    { happy: 0.35 },
    setback:       { sad: 0.25 },
    late_night:    { relaxed: 0.20 },
    silence:       { relaxed: 0.12 },
    quiet:         { relaxed: 0.10 },
    busy:          {},
  };

  /* ── 人格已把表情混音算进 expressionBlend；这里把它当作一次性脉冲源，
   *    而不是持续基线（持续基线由九维自己承担）。 ── */
  var BLEND_ALIAS = {
    joy: 'happy', happy: 'happy', smile: 'happy', love: 'happy',
    angry: 'angry', mad: 'angry', sad: 'sad',
    surprise: 'surprised', surprised: 'surprised',
    relaxed: 'relaxed', calm: 'relaxed',
  };

  var DEFAULT_OPTS = {
    dimGain: 1.0,
    approachRate: 5.5,       // 表情追赶目标速率 s^-1
    decayHalfLife: 6.0,      // 事件残留半衰期 s
    blinkMeanMs: 3200,
    blinkJitterMs: 1900,
    gazeJitter: 0.035,
    headGain: 1.0,
    gazeResponse: 0.30,      // 视线进入/回归的临界阻尼参考时间（秒）
    headResponse: 0.38,      // 头部姿态跟随的参考时间（秒）
  };

  function create(opts) {
    var o = {};
    Object.keys(DEFAULT_OPTS).forEach(function (k) { o[k] = num(opts && opts[k], DEFAULT_OPTS[k]); });
    var st = {
      weights: {},          // 当前 morph 权重
      residual: {},         // 事件残留（另一条独立衰减通道）
      residualUntil: {},
      pulse: {},            // 一次性表情脉冲
      pulseUntil: 0,
      blinkAt: 0,
      blinkPhase: 0,        // 0 不在眨眼，>0  blink 阶段
      lastSnapshot: null,
      head: { x: 0, y: 0, z: 0 },
      gaze: { x: 0, y: 0 },
      headVel: { x: 0, y: 0, z: 0 },   // 临界阻尼速度，换目标不重置
      gazeVel: { x: 0, y: 0 },
      gazePulse: null,        // 临时视线：{x,y,start,until,response}
      headPulse: null,        // 临时头部：{x,y,z,start,until}
    };
    MORPHS.forEach(function (m) { st.weights[m] = 0; st.residual[m] = 0; st.pulse[m] = 0; });
    st.blinkAt = performance.now ? performance.now() + o.blinkMeanMs : o.blinkMeanMs;

    /* 由 compose() 的整帧决策算出目标 morph 权重。 */
    function targets(decision, nowMs) {
      var out = {};
      MORPHS.forEach(function (m) { out[m] = 0; });
      if (!decision) return out;

      var dims = (decision.affect && decision.affect.dims) || decision.dims || {};
      var fast = (decision.affect && decision.affect.fast) || decision.fast || {};
      var dGain = o.dimGain * num(decision.intensity, 1);

      DIM_TO_MORPH.forEach(function (row) {
        var m = row[0], d = row[1], dir = row[2], gain = row[3], dead = row[4];
        var v = clamp01(num(dims[d], 0.5));
        var x = dir > 0 ? (v - dead) / Math.max(0.001, 1 - dead)
                        : (1 - v - dead) / Math.max(0.001, 1 - dead);
        out[m] += clamp01(x) * gain * dGain;
      });
      FAST_TO_MORPH.forEach(function (row) {
        var f = clamp(num(fast[row[1]], 0), -1, 1);
        out[row[0]] += Math.max(0, f) * row[2] * dGain;
      });

      /* 背景偏置 */
      var tags = decision.tags || [];
      tags.forEach(function (t) {
        var m = TAG_TO_MORPH[t] || {};
        Object.keys(m).forEach(function (k) { if (k in out) out[k] += m[k] * dGain; });
      });

      /* ORB 已算好的表情混音：作为额外脉冲，非基线 */
      if (nowMs < st.pulseUntil) {
        Object.keys(st.pulse).forEach(function (k) {
          if (k in out) out[k] += st.pulse[k];
        });
      }

      /* 事件残留：独立指数衰减通道（SoulLink 风格残留，输入源换成 ORB tags） */
      var decay = Math.exp(-Math.LN2 * ((nowMs - (st.residualAt || nowMs)) / 1000) / o.decayHalfLife);
      MORPHS.forEach(function (m) {
        st.residual[m] *= decay;
        out[m] += st.residual[m];
      });
      st.residualAt = nowMs;

      /* 归一化，避免多个维度叠加把权重推爆 */
      MORPHS.forEach(function (m) { out[m] = clamp01(out[m]); });
      return out;
    }

    /* 一次性表情：来自 onCharacterExpression / 点击摸头 / 对话事件。 */
    function pulse(name, weight, holdMs, nowMs) {
      var m = BLEND_ALIAS[String(name || '').toLowerCase()] || '';
      if (!m || !(m in st.pulse)) return false;
      st.pulse[m] = clamp01(num(weight, 1));
      st.pulseUntil = nowMs + Math.max(100, num(holdMs, 1800));
      return true;
    }
    /* 临时视线/头部脉冲：来源是对话背景或语义标签，不是 VAD。
     * x 正值 = 角色自身右侧，y 正值 = 上方。 */
    function glance(x, y, seconds, nowMs) {
      var hold = clamp(num(seconds, 2.5), 0.2, 10);
      st.gazePulse = {
        x: clamp(num(x, 0), -1, 1),
        y: clamp(num(y, 0), -1, 1),
        start: nowMs,
        until: nowMs + hold * 1000,
        response: Math.min(o.gazeResponse, hold * 0.3),
      };
      return true;
    }
    function headMotion(kind, seconds, nowMs) {
      var amp = 0.12;
      var dur = clamp(num(seconds, 1.2), 0.2, 6);
      st.headPulse = {
        x: kind === 'nod' ? amp : 0,
        y: kind === 'shake' ? amp : 0,
        z: 0,
        shake: kind === 'shake',
        start: nowMs,
        until: nowMs + dur * 1000,
      };
      return true;
    }

    function tagResidual(tags, scale, nowMs) {
      var s = num(scale, 1);
      st.residualAt = nowMs;
      (tags || []).forEach(function (t) {
        var m = TAG_TO_MORPH[t] || {};
        Object.keys(m).forEach(function (k) {
          if (k in st.residual) st.residual[k] = clamp01(st.residual[k] + m[k] * s);
        });
      });
    }

    /* 每帧更新：SoulLink 的帧率无关平滑，输出到 state.weights。 */
    function update(decision, dt, nowMs, blinkEnabled, gazeEnabled) {
      var t = targets(decision, nowMs);
      MORPHS.forEach(function (m) {
        st.weights[m] = approach(st.weights[m], t[m], o.approachRate, dt);
      });

      /* 自然眨眼：非周期，且遵循人格 blinkMs（compose 已给） */
      var blinkMs = o.blinkMeanMs;
      if (decision && decision.gaze && decision.gaze.blinkMs) {
        blinkMs = num(decision.gaze.blinkMs[1], o.blinkMeanMs);
      }
      if (blinkEnabled !== false && nowMs >= st.blinkAt) {
        st.blinkPhase = nowMs;
        st.blinkAt = nowMs + blinkMs + (Math.random() * 2 - 1) * o.blinkJitterMs;
      }
      if (st.blinkPhase) {
        var e = nowMs - st.blinkPhase;
        var b = e < 70 ? e / 70 : (e < 170 ? 1 - (e - 70) / 100 : 0);
        st.weights.blink = clamp01(b);
        if (e > 170) st.blinkPhase = 0;
      } else {
        st.weights.blink = approach(st.weights.blink, 0, 16, dt);
      }

      /* 头眼分离：头部低频微动幅度由多维 calm / energy / guard 决定；
       * 视线抖动由 compose().gaze.jitter 提供（人格稳定度 + 快变量）。 */
      var dims = (decision && decision.affect && decision.affect.dims) || {};
      var calm = clamp01(num(dims.calm, 0.5));
      var energy = clamp01(num(dims.energy, 0.5));
      var guard = clamp01(num(dims.guard, 0.35));
      var amp = o.headGain * (0.4 + 0.6 * energy) * (1 - 0.45 * guard);
      var slow = nowMs / 1000;
      var tx = Math.sin(slow / 2.7) * 0.045 * amp + (0.5 - calm) * 0.03;
      var ty = Math.sin(slow / 3.4) * 0.09 * amp;
      var tz = Math.sin(slow / 4.1) * 0.03 * amp;

      /* 临时头部动作：一次点头/摇头，五次缓动包络保证起止速度为零；
       * 到期后目标回到自由游移基线，由临界阻尼平滑交回，不跳变。 */
      if (st.headPulse) {
        if (nowMs < st.headPulse.until) {
          var p = clamp01((nowMs - st.headPulse.start) / Math.max(1, st.headPulse.until - st.headPulse.start));
          var env = ease5(Math.min(p * 2, 1)) * ease5(Math.min((1 - p) * 2, 1));
          var wave = Math.sin(p * Math.PI * (st.headPulse.shake ? 2 : 1));
          tx += st.headPulse.x * wave * env;
          ty += st.headPulse.y * wave * env;
        } else st.headPulse = null;
      }
      var dx = damp(st.head.x, st.headVel.x, tx, o.headResponse, dt);
      var dy = damp(st.head.y, st.headVel.y, ty, o.headResponse, dt);
      var dz = damp(st.head.z, st.headVel.z, tz, o.headResponse, dt);
      st.head.x = dx.value; st.headVel.x = dx.velocity;
      st.head.y = dy.value; st.headVel.y = dy.velocity;
      st.head.z = dz.value; st.headVel.z = dz.velocity;

      /* 视线：自由游移基线 + 临时注视；进入与交回同一个阻尼通道 */
      var jitter = (decision && decision.gaze && num(decision.gaze.jitter, 0)) || o.gazeJitter;
      var gx = Math.sin(slow / 1.9) * jitter;
      var gy = Math.cos(slow / 2.3) * jitter * 0.6;
      var gResp = o.gazeResponse;
      if (st.gazePulse) {
        if (nowMs < st.gazePulse.until) {
          gx = st.gazePulse.x; gy = st.gazePulse.y;
          gResp = st.gazePulse.response;
        } else st.gazePulse = null;
      }
      var qx = damp(st.gaze.x, st.gazeVel.x, gx, gResp, dt);
      var qy = damp(st.gaze.y, st.gazeVel.y, gy, gResp, dt);
      st.gaze.x = qx.value; st.gazeVel.x = qx.velocity;
      st.gaze.y = qy.value; st.gazeVel.y = qy.velocity;

      st.lastSnapshot = decision;
      return st.weights;
    }

    return {
      update: update,
      pulse: pulse,
      glance: glance,
      headMotion: headMotion,
      tagResidual: tagResidual,
      state: st,
      targets: targets,
      MORPHS: MORPHS,
    };
  }

  return { create: create, MORPHS: MORPHS, clamp: clamp, clamp01: clamp01 };
});
