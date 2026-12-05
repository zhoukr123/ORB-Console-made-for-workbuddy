/**
 * 桌宠细粒度手势识别器（2026-12-05）
 *
 * 背景：网上成熟桌宠（Coopanion / Snowcat / PixelPets / whalepal）把鼠标交互拆成
 * 单击=戳、来回划=抚摸、按住拖动=拎起、双击/长按/悬停各有独立含义。本模块对齐这套口径，
 * 并把「同一手势不能多义」做成硬规则： Drag 阈值 5px（对齐 Snowcat），超过即判拖拽，
 * 不会再触发 tap/stroke，避免拖动结束误触点击（DesktopPet 产品规划明确要求）。
 *
 * 识别的 7 类手势（gesture id）：
 *   tap        单击轻触        < 260ms 且位移 < 5px
 *   doubletap  双击            两记 tap 间隔 < 320ms 且落点接近
 *   hold       长按            ≥ 600ms 未移动
 *   stroke     抚摸/来回滑动    按下后在命中区内往复移动，累计路径 > 90px 且换向 ≥ 2 次
 *   drag       拖拽/拎起        位移 > 5px（越过阈值即锁定，不再判为 stroke）
 *   hover      悬停抚摸         光标停在角色上 ≥ 900ms（无需按下）
 *   flick      快速掠过         位移 > 60px 且速度 > 1.2px/ms（鼠标 hunt / 被吓到）
 *
 * 设计约束：
 *   - 纯同步、零 IO、零 DOM 依赖；输入是带时间戳的指针事件，输出 gesture id 或 null。
 *   - 所有阈值集中可配，默认对齐业界常用值，便于调参。
 *   - 每种手势只发一次（edge-triggered），不重复上报。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OrbGesture = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_CFG = Object.freeze({
    dragPx: 5,          // 拖拽阈值：位移 > 5px 即锁定 drag（Snowcat 口径）
    tapMs: 260,         // 短按上限
    doubleTapMs: 320,   // 双击间隔
    doubleTapPx: 24,    // 双击落点容差
    holdMs: 600,        // 长按门槛
    /* 悬停门槛 900→1600ms（2026-12-05）：光标经过桌宠时 900ms 太容易误触，
       一停下就闪神态+心跳 tick 反复判。数字伴侣类桌宠的通行做法是 2~3s 才算
       "驻足注视"；取 1.6s 兼顾"有回应"和"不烦人"。悬停只做轻量神态，不进 agent。 */
    hoverMs: 1600,      // 悬停抚摸门槛
    strokePathPx: 90,   // 抚摸累计路径门槛
    strokeTurns: 2,     // 抚摸换向次数门槛
    flickPx: 60,        // 掠过位移门槛
    flickSpeed: 1.2     // 掠过速度门槛 px/ms
  });

  /** 创建一个识别器实例。同一时刻只跟踪一个指针；多指以最后一个按下为准。 */
  function create(cfg) {
    var C = {};
    Object.keys(DEFAULT_CFG).forEach(function (k) {
      C[k] = cfg && Number.isFinite(Number(cfg[k])) ? Number(cfg[k]) : DEFAULT_CFG[k];
    });

    var st = {
      down: false,
      downAt: 0,
      downX: 0, downY: 0,
      lastX: 0, lastY: 0, lastAt: 0,
      path: 0,
      turns: 0,
      lastDir: 0,
      sameDirSteps: 0,     // 连续同向步数：区分单向拖拽与往复抚摸的关键
      mode: null,          // 'pending' | 'stroke' | 'drag' | 'flick'
      lastTapAt: 0,
      lastTapX: 0, lastTapY: 0,
      hoverAt: 0,
      hoverFired: false,
      holdFired: false,
      wasHold: false
    };

    function dist(x1, y1, x2, y2) {
      var dx = x2 - x1, dy = y2 - y1;
      return Math.sqrt(dx * dx + dy * dy);
    }

    function reset(preserveHold) {
      st.wasHold = !!preserveHold || st.holdFired;
      st.down = false;
      st.mode = null;
      st.path = 0;
      st.turns = 0;
      st.lastDir = 0;
      st.sameDirSteps = 0;
      st.holdFired = false;
    }

    /**
     * 指针按下。返回 gesture 或 null。
     */
    function down(x, y, at, inside) {
      at = Number.isFinite(at) ? at : Date.now();
      if (st.down) return null;
      st.down = true;
      st.downAt = at;
      st.downX = st.lastX = x;
      st.downY = st.lastY = y;
      st.lastAt = at;
      st.path = 0;
      st.turns = 0;
      st.lastDir = 0;
      st.sameDirSteps = 0;
      st.mode = 'pending';
      st.holdFired = false;
      st.wasHold = false;
      /* 悬停在按下瞬间结束（转为潜在 tap/stroke） */
      st.hoverAt = 0;
      st.hoverFired = false;
      return null;
    }

    /**
     * 指针移动。返回 gesture 或 null。stroke / drag / flick 在越过阈值时立即上报一次。
     * @param inside 当前指针是否仍在角色命中区内；stroke 只在区内累计。
     */
    function move(x, y, at, inside) {
      at = Number.isFinite(at) ? at : Date.now();
      if (!st.down) {
        /* 悬停检测：在角色上静止 > hoverMs；移动会重置计时 */
        if (inside) {
          if (!st.hoverAt) { st.hoverAt = at; st.hoverFired = false; }
          else if (!st.hoverFired && at - st.hoverAt >= C.hoverMs) {
            st.hoverFired = true;
            return 'hover';
          }
        } else { st.hoverAt = 0; st.hoverFired = false; }
        return null;
      }

      var dx = x - st.lastX, dy = y - st.lastY;
      var step = Math.sqrt(dx * dx + dy * dy);
      var dt = Math.max(1, at - st.lastAt);
      var travel = dist(st.downX, st.downY, x, y);
      st.lastX = x; st.lastY = y; st.lastAt = at;

      /* 方向连续性：同向步数累加，换向清零。这是区分「来回抚摸」与「单向拎起」的核心：
         抚摸会反复换向（sameDirSteps 始终很小），拎起则持续同向走远。 */
      if (Math.abs(dx) > 0.5) {
        var dir = dx > 0 ? 1 : -1;
        if (st.lastDir && dir !== st.lastDir) { st.turns++; st.sameDirSteps = 0; }
        st.lastDir = dir;
        st.sameDirSteps++;
      }

      /* ① 快速掠过优先：位移大且速度极高（flick 是瞬间的，必须先判） */
      if (st.mode === 'pending' && travel > C.flickPx && step / dt > C.flickSpeed) {
        st.mode = 'flick';
        return 'flick';
      }
      if (st.mode === 'flick') return null;

      /* ② 拖拽：必须「连续同向 ≥2 步」且离起点够远。
         单步越过阈值就判 drag 会把抚摸的第一下往复误判成拎起（实测暴露的问题）。 */
      /* 判据是「方向持续一致」，不是单步大小：stroke 每步换向、drag 持续同向。
         要求同向 ≥2 步且离起点够远，避免抚摸第一下往复被误判成拎起。 */
      if (st.mode === 'pending' && st.sameDirSteps >= 2 && travel > C.dragPx) {
        st.mode = 'drag';
        return 'drag';
      }
      if (st.mode === 'drag') return null;

      /* ③ 抚摸：只在命中区内累计路径与换向；往复会被判为 stroke 而非 drag */
      if (inside !== false) {
        st.path += step;
        if (st.mode === 'pending' && st.path >= C.strokePathPx && st.turns >= C.strokeTurns) {
          st.mode = 'stroke';
          return 'stroke';
        }
      }
      return null;
    }

    /**
     * 指针抬起。返回 gesture 或 null。
     */
    function up(x, y, at) {
      at = Number.isFinite(at) ? at : Date.now();
      if (!st.down) return null;
      var dur = at - st.downAt;
      var travel = dist(st.downX, st.downY, x, y);
      var wasMode = st.mode;
      reset();
      var wasHold = st.wasHold;

      /* drag / stroke / flick 已在 move 阶段上报，up 不再重复 */
      if (wasMode === 'drag' || wasMode === 'stroke' || wasMode === 'flick') return null;
      /* hold 若已由 tick 上报过，up 也不再重复 */
      if (wasHold) return null;
      if (dur >= C.holdMs && travel <= C.dragPx) return 'hold';
      if (dur <= C.tapMs && travel <= C.dragPx) {
        var isDouble = (at - st.lastTapAt <= C.doubleTapMs) &&
          dist(x, y, st.lastTapX, st.lastTapY) <= C.doubleTapPx;
        st.lastTapAt = at;
        st.lastTapX = x; st.lastTapY = y;
        return isDouble ? 'doubletap' : 'tap';
      }
      return null;
    }

    /** 每帧 tick：用于不依赖 move 的长按/悬停超时判定。 */
    function tick(x, y, at, inside) {
      at = Number.isFinite(at) ? at : Date.now();
      if (st.down && !st.holdFired && st.mode === 'pending' &&
          at - st.downAt >= C.holdMs && dist(st.downX, st.downY, x, y) <= C.dragPx) {
        st.holdFired = true;
        return 'hold';
      }
      if (!st.down && inside && st.hoverAt && !st.hoverFired && at - st.hoverAt >= C.hoverMs) {
        st.hoverFired = true;
        return 'hover';
      }
      return null;
    }

    function cancel() { reset(false); st.wasHold = false; st.hoverAt = 0; st.hoverFired = false; }
    function state() {
      return { down: st.down, mode: st.mode, path: st.path, turns: st.turns, hovered: st.hoverFired };
    }

    return Object.freeze({
      down: down, move: move, up: up, tick: tick, cancel: cancel,
      state: state, config: Object.freeze(C), GESTURES: Object.freeze([
        'tap', 'doubletap', 'hold', 'stroke', 'drag', 'hover', 'flick'
      ])
    });
  }

  return Object.freeze({ create: create, DEFAULT_CFG: DEFAULT_CFG });
});
