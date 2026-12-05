/* 跨轮去 AI 味观察模块单测。
 * 重点：只报跨轮模式，干净时静默；不改写、不落盘、不含记忆计数前缀。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createCrossTurnNudge, DEFAULT_OPTS } from "../crossTurnNudge.mjs";

test("CTN-1 干净短对话完全静默，零额外 token", () => {
  const g = createCrossTurnNudge();
  assert.equal(g.observe("你好呀"), null);
  assert.equal(g.observe("今天想聊点什么"), null);
  assert.equal(g.observe("我这边刚忙完"), null);
  assert.equal(g.block(), "");
  assert.equal(g.snapshot().observed, 3);
  assert.equal(g.snapshot().nudged, 0);
});

test("CTN-2 句首重复跨三轮命中，报出具体句首", () => {
  const g = createCrossTurnNudge();
  assert.equal(g.observe("那我们现在看看这个方案。"), null);
  assert.equal(g.observe("那我们现在换个角度想想。"), null);
  const n = g.observe("那我们现在试试另一个办法。");
  assert.ok(n, "第三轮应命中句首重复");
  assert.match(n, /句首「那我们现」/);   // 句首取前 4 字
  assert.match(n, /下一句：/);
  assert.match(n, /不是用户指令/);
});

test("CTN-3 句尾重复跨三轮命中", () => {
  const g = createCrossTurnNudge();
  g.observe("好，这件事我知道了。");
  g.observe("行，那个情况我知道了。");
  const n = g.observe("明白，你说的我知道了。");
  assert.ok(n, "第三轮应命中句尾重复");
  assert.match(n, /句尾「我知道了」/);
});

test("CTN-4 通用 N-gram 跨三轮命中，长词优先只报一次", () => {
  const g = createCrossTurnNudge();
  g.observe("先检查一下环境变量配置。");
  g.observe("重新设置环境变量试试。");
  const n = g.observe("环境变量可能有问题。");
  assert.ok(n, "第三轮应命中 N-gram 重复");
  assert.match(n, /「环境变量」/);
  const hits = n.match(/「环境变量」/g) || [];
  assert.equal(hits.length, 1, "同一词不能报两遍");
});

test("CTN-5 高频口语在白名单里，不误判为八股", () => {
  const g = createCrossTurnNudge();
  g.observe("我觉得方案一更稳。");
  g.observe("我觉得那个不错。");
  const n = g.observe("我觉得先别急。");
  assert.equal(n, null, "「我觉得」是自然口语，不该报");
  assert.equal(g.snapshot().nudged, 0);
});

test("CTN-6 垫话跨三轮饱和才报，偶尔说一次不报", () => {
  const g = createCrossTurnNudge();
  assert.equal(g.observe("确实，是这样，可以试试。"), null);
  assert.equal(g.observe("确实，我觉得行。"), null);
  const n = g.observe("确实，没错。");
  assert.ok(n, "第三轮垫话应命中");
  assert.match(n, /垫话/);
});

test("CTN-7 连续四句长陈述且无问号感叹号，报节奏偏平", () => {
  const g = createCrossTurnNudge({ rhythmMinChars: 30 });
  const lines = [
    "今天下午把会议室的白板重新擦了一遍，顺便把散落的马克笔按颜色摆回笔筒里然后关灯离开。",
    "路上经过新开的那家小店，门口摆着几盆绿植，看起来老板花了一些心思打理还挂了牌子。",
    "早上煮了一杯咖啡，味道比昨天那杯稍微淡一点，可能是水放得多了一些所以香气变少很多。",
    "晚上打算把书桌收拾一下，再把搁了很久的那本书翻完，然后早点洗漱休息别熬太晚了。",
  ];
  for (const l of lines.slice(0, 3)) assert.equal(g.observe(l), null);
  const n = g.observe(lines[3]);
  assert.ok(n, "第四句应命中");
  assert.ok((g.snapshot().byRule.rhythm || 0) >= 1, "节奏偏平信号应独立留痕");
});

test("CTN-8 书名号里的同一作品不算重复", () => {
  const g = createCrossTurnNudge();
  g.observe("我在看《斗地主》的规则说明。");
  g.observe("我在研究《斗地主》的计分方式。");
  const n = g.observe("《斗地主》这段挺有意思。");
  assert.equal(n, null, "聊同一作品的不同方面不该被当成八股");
});

test("CTN-9 nudge 一次性：取出即清，且带内部标记", () => {
  const g = createCrossTurnNudge();
  g.observe("那我们先看看这个方案。");
  g.observe("那我们换个角度想想。");
  g.observe("那我们试试另一个办法。");
  const b = g.block();
  assert.match(b, /^\[风格自检 · 内部提醒\] /);
  assert.ok(b.length <= DEFAULT_OPTS.maxNudgeChars + 30);
  assert.equal(g.block(), "", "第二次不得重复注入");
  assert.equal(g.snapshot().pending, false);
});

test("CTN-10 nudge 不含记忆计数前缀，不会被算成可核对依据", () => {
  const g = createCrossTurnNudge();
  g.observe("那我们先看看这个方案。");
  g.observe("那我们换个角度想想。");
  const n = g.observe("那我们试试另一个办法。");
  assert.doesNotMatch(n, /^-\s*（/);
  assert.doesNotMatch(n, /弹幕|直播间|小肥鱼/);
});

test("CTN-11 容量有界且 reset 生效", () => {
  const g = createCrossTurnNudge({ windowSize: 8 });
  for (let i = 0; i < 200; i++) g.observe("第" + i + "次聊的是完全不同的事情" + i);
  assert.equal(g.snapshot().history, 8, "历史必须裁剪到上限");
  assert.equal(g.snapshot().observed, 200);
  g.reset();
  const s = g.snapshot();
  assert.equal(s.observed, 0);
  assert.equal(s.nudged, 0);
  assert.equal(s.history, 0);
  assert.equal(s.pending, false);
});

test("CTN-12 空输入/非字符串不崩不入账", () => {
  const g = createCrossTurnNudge();
  for (const v of [null, undefined, "", "   ", 42, {}, []]) {
    assert.equal(g.observe(v), null);
  }
  assert.equal(g.snapshot().observed, 0);
});

test("CTN-13 换说法动作轮转，不会每次都给同一句", () => {
  const g = createCrossTurnNudge();
  const nudges = [];
  for (let round = 0; round < 2; round++) {
    g.observe("那我们现在看看这个方案。");
    g.observe("那我们现在换个角度想想。");
    nudges.push(g.observe("那我们现在试试另一个办法。"));
  }
  assert.notEqual(nudges[0], nudges[1], "换说法动作应轮转");
});
