/*
 * orbVrmRoam.js — 桌宠屏幕内程序化轻度位移
 *
 * 设计依据：
 *   - ORB 桌宠是「全屏透明窗口 + 页面内绝对定位」架构，改 avatar 的 transform
 *     在视觉上就是屏幕上真实的位置变化（见 main.js:1580 注释）。
 *   - 位移不是靠 VRMA 的 root motion（转换时只烘焙骨骼旋转），而是由本模块
 *     温和地驱动页面坐标 —— 与用户手动拖动走同一条 place() 路径。
 *   - 动作幅度温和：走 / 慢跑 / 转身，速度限制在桌宠漫游量级（约 22~44 px/s）。
 *   - 三维决策：心境(energy/calm/arousal) × 性格(persona) × 对话背景(tags)
 *     共同决定是否漫游、方向与速度。
 *
 * 本文件不改任何心境状态，只消费快照；fail-safe，任何异常都退回静止。
 */
(function (global) {
  'use strict';

  var CFG = {
    speedMin: 22,          // px/s 慢走
    speedMax: 44,          // px/s 活跃
    turnPauseMs: 420,      // 边界掉头停顿
    minRoamMs: 2600,       // 单次漫游最短
    maxRoamMs: 7000,       // 单次漫游最长
    restMinMs: 3500,       // 漫游间休息最短
    restMaxMs: 9000,       // 漫游间休息最长
    edgeMargin: 24,        // 距边界多少 px 开始掉头
    jogThreshold: 0.68,    // energy 超过此值用慢跑替代走
  };

  // 8 方向：dx/dy 为屏幕位移方向，anim 为对应 VRMA 动作名
  var DIRS = {
    left:       { dx: -1, dy: 0,  anim: 'Walk_L_Loop',     jog: 'Jog_Left_Loop' },
    right:      { dx: 1,  dy: 0,  anim: 'Walk_R_Loop',     jog: 'Jog_Right_Loop' },
    up:         { dx: 0,  dy: -1, anim: 'Walk_Bwd_Loop',   jog: 'Jog_Bwd_Loop' },
    down:       { dx: 0,  dy: 1,  anim: 'Walk_Fwd_Loop',   jog: 'Jog_Fwd_Loop' },
    upLeft:     { dx: -1, dy: -1, anim: 'Walk_Bwd_L_Loop', jog: 'Jog_Bwd_L_Loop' },
    upRight:    { dx: 1,  dy: -1, anim: 'Walk_Bwd_R_Loop', jog: 'Jog_Bwd_L_Loop' },
    downLeft:   { dx: -1, dy: 1,  anim: 'Walk_Fwd_L',      jog: 'Jog_Fwd_L_Loop' },
    downRight:  { dx: 1,  dy: 1,  anim: 'Walk_Fwd_R_Loop', jog: 'Jog_Fwd_R_Loop' },
  };

  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function rnd(lo, hi) { return lo + Math.random() * (hi - lo); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  /*
   * 创建漫游实例。
   * opts:
   *   getState()  -> {x,y,dragging}      当前页面坐标与拖动状态
   *   bounds()    -> {minX,maxX,minY,maxY}  place() 的边界（已含 margin）
   *   onFrame(x,y)-> void                 写回坐标并调用 place()
   *   onAnim(name)-> void                 播放对应方向动作
   *   onStop()    -> void                 停止动画回待机
   */
  function create(opts) {
    opts = opts || {};
    var st = {
      active: false,          // 正在漫游
      dirName: null,          // 当前方向
      dir: null,
      speed: 0,
      until: 0,               // 本次漫游结束时间
      nextAt: 0,              // 下次可开始漫游时间
      turnUntil: 0,           // 掉头停顿到
      lastDecision: null,
    };
    var now = function () { return global.performance && global.performance.now ? global.performance.now() : Date.now(); };

    // 三维决策 → 是否允许漫游 + 强度
    function evaluate(decision) {
      var d = decision || {};
      var aff = d.affect || {};
      var dims = aff.dims || {};
      var fast = aff.fast || {};
      var energy = num(dims.energy, 0.5);
      var calm = num(dims.calm, 0.5);
      var arousal = num(fast.arousal, 0.3);
      var guard = num(dims.guard, 0.2);
      var persona = String(d.persona || d.personaId || 'gentle');
      var tags = d.tags || [];

      // 对话背景硬闸：工作/深夜/专注时抑制漫游
      var blocked = tags.some(function (t) {
        return /^(work|study|late_night|focus|thinking|silence)$/i.test(String(t));
      });
      if (blocked) return { allow: false, intensity: 0, reason: 'context-block' };

      // 人格倾向
      var bias = { gentle: 0.5, cheerful: 0.8, calm: 0.35, shy: 0.3, energetic: 1.0 }[persona];
      if (bias === undefined) bias = 0.5;

      // 心境：energy/arousal 正向，calm/guard 负向（很平静时懒得动）
      var intensity = clamp(bias * 0.5 + energy * 0.4 + arousal * 0.2 - calm * 0.15 - guard * 0.1, 0, 1);
      var allow = intensity > 0.34;
      return { allow: allow, intensity: intensity, jog: energy > CFG.jogThreshold };
    }

    function chooseDir(cur, s, b) {
      // 优先远离最近的边界；避免连续同向直到撞墙
      var candidates = [];
      Object.keys(DIRS).forEach(function (k) {
        var d = DIRS[k];
        var nx = s.x + d.dx * 100, ny = s.y + d.dy * 100;
        // 预测 100px 后是否越界
        if (nx < b.minX || nx > b.maxX || ny < b.minY || ny > b.maxY) return;
        candidates.push(k);
      });
      if (!candidates.length) {
        // 全部朝外：选一个回头方向
        candidates = ['left', 'right', 'up', 'down'].filter(function (k) {
          var d = DIRS[k];
          return (d.dx < 0 && s.x > b.minX + 50) || (d.dx > 0 && s.x < b.maxX - 50) ||
                 (d.dy < 0 && s.y > b.minY + 50) || (d.dy > 0 && s.y < b.maxY - 50);
        });
      }
      if (!candidates.length) return 'right';
      // 避免立刻反向：若上次是左，本轮不优先右（概率降低）
      var filtered = candidates.filter(function (k) { return k !== cur; });
      return pick(filtered.length ? filtered : candidates);
    }

    function start(decision, t) {
      var ev = evaluate(decision);
      st.lastDecision = ev;
      if (!ev.allow) { st.nextAt = t + rnd(CFG.restMinMs, CFG.restMaxMs); return false; }
      var s = opts.getState ? opts.getState() : {};
      if (s.dragging) return false;
      var b = opts.bounds ? opts.bounds() : { minX: 0, maxX: 99999, minY: 0, maxY: 99999 };
      st.dirName = chooseDir(st.dirName, s, b);
      st.dir = DIRS[st.dirName];
      st.speed = rnd(CFG.speedMin, CFG.speedMax) * (0.7 + ev.intensity * 0.6);
      st.until = t + rnd(CFG.minRoamMs, CFG.maxRoamMs);
      st.active = true;
      var animName = ev.jog && st.dir.jog ? st.dir.jog : st.dir.anim;
      if (opts.onAnim) opts.onAnim(animName);
      return true;
    }

    function stop(t, reason) {
      if (!st.active) return;
      st.active = false;
      st.dirName = st.dirName; // 保留方向偏好
      st.nextAt = t + rnd(CFG.restMinMs, CFG.restMaxMs);
      if (opts.onStop) opts.onStop(reason);
    }

    function update(dt, decision, t) {
      t = t || now();
      var s = opts.getState ? opts.getState() : {};
      // 手动拖动：立即让位，且暂不自动漫游
      if (s.dragging) {
        if (st.active) stop(t, 'drag');
        else st.nextAt = Math.max(st.nextAt, t + 1200);
        return null;
      }

      if (!st.active) {
        if (t < st.nextAt) return null;
        start(decision, t);
        if (!st.active) return null;
      }

      if (t < st.turnUntil) return null;

      var b = opts.bounds ? opts.bounds() : { minX: 0, maxX: 99999, minY: 0, maxY: 99999 };
      // 归一化方向（斜向按 0.707 处理，保证速度恒定）
      var d = st.dir;
      var nx = d.dx, ny = d.dy;
      if (nx && ny) { nx *= 0.7071; ny *= 0.7071; }
      var step = st.speed * Math.min(0.05, Math.max(0, dt));
      var targetX = s.x + nx * step;
      var targetY = s.y + ny * step;

      // 边界检测 → 掉头（不越界）
      var hit = false;
      if (targetX < b.minX) { targetX = b.minX; hit = true; }
      if (targetX > b.maxX) { targetX = b.maxX; hit = true; }
      if (targetY < b.minY) { targetY = b.minY; hit = true; }
      if (targetY > b.maxY) { targetY = b.maxY; hit = true; }

      if (opts.onFrame) opts.onFrame(targetX, targetY);

      if (hit) {
        // 掉头：选新方向，停顿后继续
        st.dirName = chooseDir(st.dirName, { x: targetX, y: targetY }, b);
        st.dir = DIRS[st.dirName];
        st.turnUntil = t + CFG.turnPauseMs;
        st.until = Math.max(st.until, t + CFG.turnPauseMs + CFG.minRoamMs);
        var ev = st.lastDecision || evaluate(decision);
        var animName = ev.jog && st.dir.jog ? st.dir.jog : st.dir.anim;
        if (opts.onAnim) opts.onAnim(animName);
        return { turned: true, dir: st.dirName, x: targetX, y: targetY };
      }

      if (t >= st.until) stop(t, 'timeout');
      return { active: true, dir: st.dirName, x: targetX, y: targetY };
    }

    function suspend(ms, t) {
      t = t || now();
      if (st.active) stop(t, 'suspend');
      st.nextAt = Math.max(st.nextAt, t + num(ms, 2000));
    }

    return {
      update: update,
      stop: function (reason) { stop(now(), reason || 'manual'); },
      suspend: suspend,
      start: function (decision) { return start(decision, now()); },
      state: st,
      DIRS: DIRS,
    };
  }

  var api = { create: create, DIRS: DIRS, CFG: CFG };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.OrbVrmRoam = api;
})(typeof window !== 'undefined' ? window : globalThis);
