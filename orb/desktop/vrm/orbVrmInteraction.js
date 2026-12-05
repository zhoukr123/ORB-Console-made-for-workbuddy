/* orbVrmInteraction.js — VRM 桌宠分部位实时交互（2026-11-27）
 *
 * 职责：把鼠标落在角色上的位置，翻译成「摸头 / 碰手 / 碰身体 / 戳 / 拖拽」，
 * 并输出两路结果：
 *   ① immediate —— 即时表现层指令（表情 pulse / 视线 glance / 点头 / 动作组），
 *      直接喂给已有的 orbVrmExpression.js 与 playAnim，不等 2s 快照。
 *   ② eventId   —— affectState 白名单事件 id（pet.head / pet.hand / ...），
 *      由主进程 POST 到 bridge，走确定性 EFFECT 表改变九维，
 *      再经 2s 快照回流，长期影响心境 → 表情 / 神态 / 动作。
 *
 * 安全边界（沿用 ORB 现有 design）：
 *   - 本模块只产出**白名单事件 id**，绝不产出数值增量；请求体带 delta 也不接受。
 *   - 部位由 VRM humanoid 骨骼的世界坐标投影判定，不依赖鼠标像素的硬编码区域。
 *   - 冷却 / 频次阈值都在这里，防止连点把心境刷爆（事件层还有 EFFECT 幅度兜底）。
 *
 * 用法：
 *   const I = window.OrbVrmInteraction.create({ vrm, camera, canvas });
 *   const r = I.hit(clientX, clientY);          // 归一化设备坐标 → 部位
 *   const im = I.begin(r.part, nowMs);          // pointerdown
 *   const out = I.end(nowMs);                   // pointerup → { part, eventId, immediate }
 *   I.isAllowed('pet.head');                    // 白名单校验
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OrbVrmInteraction = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 与 affectState.EFFECT 中的 pet.* 一一对应；此处只存 id，不存数值。 */
  var EVENT_IDS = Object.freeze([
    'pet.head', 'pet.hand', 'pet.body', 'pet.poke', 'pet.drag', 'pet.neglect',
  ]);
  var ALLOWED = new Set(EVENT_IDS);

  var PART_EVENT = Object.freeze({
    head: 'pet.head',
    hand: 'pet.hand',
    body: 'pet.body',
    leg:  'pet.body',
    hair: 'pet.head',
    face: 'pet.head',
  });

  /* 即时表现层：部位 → 表情脉冲 / 视线目标 / 头部动作 / 动作组。
     只描述"这一下怎么反应"，长期倾向交给心境回流。 */
  var REACTION = Object.freeze({
    head:  { expr: 'happy',  hold: 1600, glance: null,   headMotion: 'nod',  group: 'greet' },
    hair:  { expr: 'happy',  hold: 1400, glance: null,   headMotion: 'nod',  group: 'greet' },
    face:  { expr: 'surprised', hold: 1100, glance: null, headMotion: null, group: 'surprise' },
    hand:  { expr: 'relaxed', hold: 1300, glance: { x: -0.35, y: -0.05 }, headMotion: null, group: 'greet' },
    body:  { expr: 'surprised', hold: 1200, glance: { x: 0.3, y: -0.2 }, headMotion: 'shake', group: 'surprise' },
    leg:   { expr: 'surprised', hold: 1000, glance: { x: 0, y: -0.4 }, headMotion: null, group: 'surprise' },
    poke:  { expr: 'surprised', hold: 900,  glance: { x: 0.4, y: 0 }, headMotion: 'shake', group: 'surprise' },
    drag:  { expr: 'sad',     hold: 1200, glance: null,   headMotion: null, group: 'idle' },
    none:  { expr: null,      hold: 0,    glance: null,   headMotion: null, group: null },
  });

  var DEFAULT_OPTS = Object.freeze({
    minMoveForDrag: 6,        // px：超过算拖拽，低于算点击
    tapCooldownMs: 450,       // 同一部位连点冷却
    globalCooldownMs: 180,    // 任意交互最小间隔
    longPressMs: 700,         // 长按视为更亲密的抚摸（同一事件 id，但即时表情更强）
    neglectAfterMs: 30 * 60 * 1000, // 30 分钟无交互 → 首次触摸发 pet.neglect
    headRadiusRatio: 0.16,    // 头部判定半径 / 模型高度
    handRadiusRatio: 0.10,
  });

  function num(v, d) { var n = Number(v); return Number.isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* 把 humanoid 骨骼节点的世界坐标投到屏幕像素，用最近部位判定。
     不引入 THREE 依赖：直接调用 node.getWorldPosition(target) 与 target.project(camera)。 */
  function bonePoints(vrm, camera, kinds, vec3) {
    var out = [];
    if (!vrm || !vrm.humanoid || !vrm.humanoid.getRawBoneNode || !camera) return out;
    kinds.forEach(function (k) {
      var node = vrm.humanoid.getRawBoneNode(k.name) || (vrm.humanoid.getNormalizedBoneNode &&
        vrm.humanoid.getNormalizedBoneNode(k.name));
      if (!node || !node.getWorldPosition || !vec3) return;
      var p = vec3.clone();
      try {
        node.getWorldPosition(p);
        p.project(camera);
      } catch (e) { return; }
      out.push({ name: k.part, p: p });
    });
    return out;
  }

  function create(opts) {
    var o = {};
    Object.keys(DEFAULT_OPTS).forEach(function (k) {
      o[k] = num(opts && opts[k], DEFAULT_OPTS[k]);
    });
    var vrm = opts && opts.vrm;
    var camera = opts && opts.camera;
    var canvas = opts && opts.canvas;
    var THREE = opts && opts.THREE;

    var st = {
      down: null,
      lastAt: 0,
      lastPartAt: {},
      lastInteractionAt: 0,
      vec: null,
    };
    if (THREE && THREE.Vector3) st.vec = new THREE.Vector3();

    /* 屏幕坐标 → canvas 内归一化像素。 */
    function local(e) {
      if (!canvas || !canvas.getBoundingClientRect) return { x: 0, y: 0 };
      var r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
    }

    /* 命中判定：优先按 humanoid 骨骼投影点的像素距离取最近部位；
       VRM 尚未加载或取不到骨骼时，退化为按画面比例的经验分区（头/身/手）。 */
    function hit(e) {
      var L = local(e);
      var pts = [];
      if (vrm && camera && st.vec && THREE) {
        var kinds = [
          { name: 'head', part: 'head' },
          { name: 'leftHand', part: 'hand' },
          { name: 'rightHand', part: 'hand' },
          { name: 'hips', part: 'body' },
          { name: 'leftFoot', part: 'leg' },
          { name: 'rightFoot', part: 'leg' },
        ];
        pts = bonePoints(vrm, camera, kinds, st.vec).map(function (it) {
          var p = it.p;
          return {
            name: it.name,
            x: (p.x * 0.5 + 0.5) * L.w,
            y: (-p.y * 0.5 + 0.5) * L.h,
          };
        });
      }
      if (pts.length) {
        var best = null, bd = Infinity;
        pts.forEach(function (q) {
          var d = Math.hypot(q.x - L.x, q.y - L.y);
          if (d < bd) { bd = d; best = q; }
        });
        var H = Math.max(1, L.h);
        if (bd < H * o.headRadiusRatio) return { part: best.name, ok: true, mode: 'bone' };
        return { part: 'body', ok: true, mode: 'bone-near' };
      }
      /* 退化分区：上 1/3 头，左右两侧下部手，中间身体。 */
      if (L.y < L.h * 0.34) return { part: 'head', ok: true, mode: 'fallback' };
      if (L.y > L.h * 0.72) return { part: 'hand', ok: true, mode: 'fallback' };
      return { part: 'body', ok: true, mode: 'fallback' };
    }

    function begin(part, nowMs) {
      var now = num(nowMs, 0);
      st.down = { part: part || 'body', at: now, x: 0, y: 0 };
      return st.down;
    }

    function move(dx, dy) {
      if (!st.down) return;
      st.down.x = num(dx, 0);
      st.down.y = num(dy, 0);
    }

    /* 结束一次交互：算冷却、定事件 id、生成即时表现指令。 */
    function end(nowMs) {
      if (!st.down) return null;
      var d = st.down;
      st.down = null;
      var now = num(nowMs, 0);
      var moved = Math.abs(d.x) + Math.abs(d.y);
      var held = now - d.at;

      if (now - st.lastAt < o.globalCooldownMs) return null;
      var last = num(st.lastPartAt[d.part], -Infinity);
      if (now - last < o.tapCooldownMs) return null;
      st.lastAt = now;
      st.lastPartAt[d.part] = now;

      var part = moved >= o.minMoveForDrag ? 'drag' : d.part;
      var neglect = now - st.lastInteractionAt > o.neglectAfterMs;
      st.lastInteractionAt = now;

      var eventId = ALLOWED.has(PART_EVENT[part]) ? PART_EVENT[part] : 'pet.body';
      var reaction = REACTION[part] || REACTION.none;
      var immediate = {
        expr: reaction.expr,
        hold: held >= o.longPressMs ? Math.round(reaction.hold * 1.4) : reaction.hold,
        glance: reaction.glance,
        headMotion: reaction.headMotion,
        group: reaction.group,
        part: part,
        longPress: held >= o.longPressMs,
      };

      /* 久未互动后的首次触摸：额外补一条 pet.neglect（调用方自行再发一次白名单事件）。 */
      return {
        part: part,
        eventId: eventId,
        extraEventId: neglect ? 'pet.neglect' : null,
        immediate: immediate,
        durationMs: held,
        moved: moved,
      };
    }

    function isAllowed(id) { return ALLOWED.has(String(id || '')); }

    return {
      hit: hit,
      begin: begin,
      move: move,
      end: end,
      isAllowed: isAllowed,
      EVENT_IDS: EVENT_IDS,
      state: st,
    };
  }

  return { create: create, EVENT_IDS: EVENT_IDS, PART_EVENT: PART_EVENT, REACTION: REACTION };
});
