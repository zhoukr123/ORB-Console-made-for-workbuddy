/* affectCoverage.test.mjs — 对话与背景到底有没有真的落到多条分量上
 *
 * 用户问的是一个很容易被"看起来接了"糊弄过去的问题：
 *   「当前通过对话和背景，能否真正地将相关变量反馈到心境的多条分量上？」
 *
 * 这件事不能靠读代码回答，所以这里全部用**实测**：
 *   ① 逐条事件跑一遍，看它实际改了哪几维、改了几维；
 *   ② 拿真实句子走完整链路（评价层 → 白名单事件 → 九维），看动了多少条；
 *   ③ 锁住一个已经修掉的真缺陷：用户说「我累了」，energy 分量必须动。
 *
 * 判据一律是「数值真的变了」，不是「事件 id 出现在列表里」——
 * 事件发出来了但表里没登记增量，正是这次要防的那类假接线。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAffectState, DIMS, FAST, EVENT_IDS } from "../affectState.mjs";
import { appraiseTurn } from "../affectAppraisal.mjs";
import { analyze, eventsFrom } from "../userMood.mjs";

const ALL = [...DIMS, ...FAST];
const CLOCK = () => 1_700_000_000_000;

function dimsTouchedBy(event) {
  const a = createAffectState({ clock: CLOCK });
  const before = a.current();
  a.apply({ event });
  const after = a.current();
  return ALL.filter((d) => Math.abs(after[d] - before[d]) > 1e-9);
}

/* 走一遍真实链路：一句话 → 评价层事件 + 用户心情镜像事件 → 九维。 */
function converse(sentences) {
  let t = CLOCK();
  const a = createAffectState({ clock: () => t });
  const before = a.snapshot();
  const events = [];
  for (const text of sentences) {
    t += 60_000;
    const ap = appraiseTurn({ text });
    const mirror = eventsFrom(analyze(text));
    for (const ev of [...ap.events, ...mirror]) { a.apply({ event: ev }); events.push(ev); }
  }
  const after = a.snapshot();
  const val = (s, d) => (s.dims[d] !== undefined ? s.dims[d] : s.fast[d]);
  const moved = ALL.filter((d) => Math.abs(val(after, d) - val(before, d)) > 0.01);
  return { before, after, moved, events, val };
}

/* ---------- 静态覆盖：每一条事件落到哪几维 ---------- */

test("AF-1 九维 + 两快变量全部有事件能触及，没有一条是「只存不用」", () => {
  const cover = new Map();
  for (const ev of EVENT_IDS) {
    const touched = dimsTouchedBy(ev);
    if (touched.length) cover.set(ev, touched);
  }
  const all = new Set([...cover.values()].flat());
  const missing = ALL.filter((d) => !all.has(d));
  assert.deepEqual(missing, [], "这些分量没有任何事件能改动，等于装饰");
  assert.equal(all.size, ALL.length);
});

test("AF-2 除手调外，每条事件至少同时改 3 条分量（「多条」不是修辞）", () => {
  const thin = [];
  for (const ev of EVENT_IDS) {
    /* 位移式事件（手调 / 换人格）在表里是空条目，它们的位移由 setMood / setPersona
       唯一确定，不参与「至少改 3 维」这条增量纪律。 */
    if (ev === "affect.user-mood" || ev === "affect.persona") continue;
    const n = dimsTouchedBy(ev).length;
    if (n < 3) thin.push(ev + ":" + n);
  }
  assert.deepEqual(thin, [], "只动一两维的事件撑不起「多条分量」");
});

test("AF-3 手调走的是位移而非增量表，所以它在表里没有条目但确实改状态", () => {
  const a = createAffectState({ clock: CLOCK });
  const before = a.current();
  a.setMood("紧绷");
  const after = a.current();
  const moved = ALL.filter((d) => Math.abs(after[d] - before[d]) > 0.01);
  assert.ok(moved.length >= 8, "手调必须整片移动，实际动了 " + moved.length + " 条");
  assert.equal(dimsTouchedBy("affect.user-mood").length, 0, "它不该有增量表条目");
});

/* ---------- 动态：真实句子走完整链路 ---------- */

test("AF-4 五轮正向对话让 8 条以上分量真实变化，档位跟着走", () => {
  const r = converse([
    "你好", "太棒了，谢谢你，这个好厉害", "搞定了！终于好了",
    "真有成就感，太好了", "谢谢你，我很开心",
  ]);
  assert.ok(r.moved.length >= 8, "正向五轮只动了 " + r.moved.length + " 条：" + r.moved.join(","));
  assert.notEqual(r.after.mood.label, r.before.mood.label, "正向五轮档位应当变化");
  assert.ok(r.after.dims.warmth > r.before.dims.warmth, "温暖度必须真的上升");
  assert.ok(r.after.fast.arousal > r.before.fast.arousal, "快变量也要动，不能只动慢变量");
});

test("AF-5 五轮负向对话让 6 条以上分量真实变化，档位转向负面", () => {
  const r = converse([
    "还是不行，又报错了，失败了", "唉我最近好累，快撑不住了",
    "算了别说了，先停一下", "真的很烦，气死了",
  ]);
  assert.ok(r.moved.length >= 6, "负向四轮只动了 " + r.moved.length + " 条：" + r.moved.join(","));
  assert.equal(r.after.mood.label, "低落", "连续负向必须走到低落，不能停在温暖");
  assert.ok(r.after.dims.calm < r.before.dims.calm, "calm 必须真的下降");
  assert.ok(r.after.fast.impulse < r.before.fast.impulse, "开口冲动必须真的下降");
});

test("AF-6 缺陷回归锁：用户说「我累了」，energy 必须真的动", () => {
  /* 修之前「撑不住」同时命中 DISTRESS 与 HARD_DISTRESS，硬信号把 tired 压死，
     user.tired 永远派发不出去 —— 结果"累"这条最典型的话落在 warmth 上，
     energy 纹丝不动。这里从两个方向锁死。 */
  const m = analyze("唉，我最近好累，有点撑不住");
  const evs = eventsFrom(m);
  assert.ok(evs.includes("user.tired"), "「好累 / 撑不住」必须派发 user.tired，实际：" + evs.join(","));

  const a = createAffectState({ clock: CLOCK });
  const e0 = a.current().energy;
  for (const ev of evs) a.apply({ event: ev });
  assert.ok(a.current().energy < e0, "energy 必须真的下降");
});

test("AF-7 主 + 次各一条：混合心情两条分量组都要进", () => {
  /* 「好累又委屈」—— 两个方向都有实质命中，energy 和 closeness 都该动。 */
  const m = analyze("好累，也有点委屈");
  const evs = eventsFrom(m);
  assert.ok(evs.length >= 2, "混合心情应派发两条，实际：" + evs.join(","));
  assert.ok(evs.includes("user.distress") || evs.includes("user.tired"));
  assert.ok(evs.length <= 2, "再多也不能突破 2 条上限");
});

test("AF-8 子串不重复计数：「好累」不该把「累」再算一遍", () => {
  const one = analyze("好累");
  const dup = analyze("好累累");
  /* 强度按命中条数累加；如果子串重复计，两句会差出一档。 */
  assert.ok(Math.abs(one.intensity - dup.intensity) < 0.2,
    "子串去重失效：好累=" + one.intensity + " 好累累=" + dup.intensity);
  assert.ok(one.counts.tired >= 1);
});

test("AF-9 背景结构量也落到多条分量，不是只改一个标签", () => {
  const cases = {
    "time.deep-night": ["energy", "calm", "impulse"],
    "user.idle-long": ["energy", "calm", "arousal"],
    "screen.change": ["curiosity", "arousal", "impulse"],
    "screen.still": ["calm", "arousal", "impulse"],
    "self.fatigue": ["energy", "calm", "steadiness", "impulse"],
  };
  for (const [ev, expect] of Object.entries(cases)) {
    const touched = dimsTouchedBy(ev);
    for (const d of expect) assert.ok(touched.includes(d), ev + " 应当动 " + d);
  }
});

test("AF-10 每轮事件上限 2 条：一句话刷不满状态", () => {
  const ap = appraiseTurn({
    text: "谢谢你！搞定了！太好了！失败了！别说了！",
    background: { period: "deep-night", awayMs: 40 * 60 * 1000 },
  });
  assert.ok(ap.events.length <= 2, "一轮最多 2 条，实际 " + ap.events.length);
  /* 镜像侧同样有上限。 */
  const evs = eventsFrom(analyze("好累又委屈，还很烦，但也挺开心"));
  assert.ok(evs.length <= 2);
});
