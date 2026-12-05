/* 前沿补齐五件：时间感 / 心境一致性检索 / 情绪自主调节 / 走神 / 巩固闸门
 * （2026-11-13，用户要求「没补齐的都先搜迁移方案再补齐」）
 *
 * 全部纯逻辑：零模型、零 IO、零随机。测的是「边界与不变量」，不是数值好看。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe as describeGap, dayPart, gapBand, humanize, clock, CLOCK_RULE } from '../temporalGap.mjs';
import { valenceOf, moodDelta, debias, DEBIAS_AT } from '../moodCongruence.mjs';
import { choose as chooseRegulation, FAMILY, RUMINATION_TURNS } from '../emotionRegulation.mjs';
import { plan as planWander, quotaLeft, ENGINE, POLICY } from '../mindWander.mjs';
import { createGate, GATE } from '../consolidationGate.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/* ---------------- 时间感 ---------------- */

test('TG-1 间隔说人话：不糊成「好几天」，也不编「我等了你很久」', () => {
  assert.equal(humanize(47 * MIN), '47 分钟');
  assert.equal(humanize(3 * DAY + 4 * HOUR), '3 天 4 小时');
  assert.equal(gapBand(90 * 1000).id, 'same-turn');
  assert.equal(gapBand(5 * HOUR).id, 'half-day');
  assert.equal(gapBand(20 * DAY).id, 'week');

  const now = 200 * DAY;
  const d = describeGap({ now, lastChatAt: now - 3 * DAY - 4 * HOUR });
  assert.equal(d.gapText, '3 天 4 小时');
  assert.match(d.note, /距上次对话 3 天 4 小时/);
  /* 三条禁令必须写在输出里：它不是情感筹码。 */
  assert.match(d.note, /不要演「我等了你好久」|不要演「我等了你很久」/);
  assert.match(d.note, /不要凭间隔推断/);
  assert.equal(d.modelCalls, 0);
  assert.equal(d.storesText, false);
});

test('TG-2 第一次对话不装熟；两次间隔对比只在大幅变化时才下判断', () => {
  const now = 300 * DAY;
  const first = describeGap({ now, lastChatAt: 0 });
  assert.equal(first.firstTalk, true);
  assert.match(first.note, /不要说「好久不见」/);

  /* 上次隔 10 分钟、这次隔 3 小时 → 「更疏」 */
  const longer = describeGap({ now, lastChatAt: now - 3 * HOUR, prevChatAt: now - 3 * HOUR - 10 * MIN });
  assert.equal(longer.cadence, 'longer');
  /* 上次隔 5 小时、这次隔 20 分钟 → 「更勤」 */
  const shorter = describeGap({ now, lastChatAt: now - 20 * MIN, prevChatAt: now - 20 * MIN - 5 * HOUR });
  assert.equal(shorter.cadence, 'shorter');
  /* 差不太多 → usual，不评价 */
  const usual = describeGap({ now, lastChatAt: now - 2 * HOUR, prevChatAt: now - 2 * HOUR - 100 * MIN });
  assert.equal(usual.cadence, 'usual');

  /* 分层：超过 6 小时才提示「该重新核实时间性事实」 */
  assert.equal(longer.staleHint.refresh, false, '3 小时不算过期，不必重问设定类信息');
  assert.equal(longer.staleHint.keep, true);
  const longAgo = describeGap({ now, lastChatAt: now - 8 * HOUR });
  assert.equal(longAgo.staleHint.refresh, true, '8 小时：时间性事实该重新核实');
  assert.equal(shorter.staleHint.refresh, false);
});

test('TG-3 一天八段各有行为含义，不把凌晨当白天', () => {
  const at = (h) => new Date(2026, 10, 13, h, 30).getTime();
  assert.equal(dayPart(at(3)).id, 'deep-night');
  assert.equal(dayPart(at(9)).id, 'morning');
  assert.equal(dayPart(at(14)).id, 'afternoon');
  assert.equal(dayPart(at(23)).id, 'late-night');
  assert.match(dayPart(at(3)).note, /凌晨|不是常态|还醒着/);
});

/* TG-4~6（2026-11-16，用户截图实测）：系统托盘 00:35，Orb 却说「凌晨四点」。
   根因是注入段只给「后半夜」这种标签、没有绝对钟点，模型自己换算错了。 */
test('TG-4 绝对时钟固定 UTC+8：给钟点真源，不依赖宿主 TZ', () => {
  /* 2026-11-15T16:35:00Z = 北京时间 11-16 00:35 */
  const t = Date.parse('2026-11-15T16:35:00Z');
  const c = clock(t);
  assert.equal(c.hhmm, '00:35');
  assert.equal(c.date, '2026-11-16');
  assert.equal(c.weekday, '周一');
  assert.equal(c.hour, 0);
  assert.equal(c.minute, 35);
  assert.match(c.text, /2026 年 11 月 16 日（周一）00:35/);
  assert.match(c.text, /后半夜/);
  assert.match(c.text, /UTC\+8/);
  /* 同一个时间戳，无论宿主 TZ 怎么设，结果都一样（用 UTC 方法算的）。 */
  assert.equal(clock(t).text, c.text);
});

test('TG-5 首次对话也带时钟，并有「不许自行换算」的硬约束', () => {
  const t = Date.parse('2026-11-15T16:35:00Z');
  const first = describeGap({ now: t, lastChatAt: 0 });
  assert.equal(first.firstTalk, true);
  assert.equal(first.clock.hhmm, '00:35');
  assert.match(first.note, /\[本地时钟\]/);
  assert.match(first.note, /00:35/);
  assert.match(first.note, /不要自行换算/);
  assert.match(first.note, /凌晨四点/, '反例要写进禁令里，模型才知道不能这么说');
  /* 原有的首次禁令不能丢。 */
  assert.match(first.note, /不要说「好久不见」/);

  const again = describeGap({ now: t, lastChatAt: t - 20 * MIN });
  assert.equal(again.clock.hhmm, '00:35');
  assert.match(again.note, /\[本地时钟\]/);
  assert.match(again.note, /00:35/);
  assert.match(again.note, /距上次对话 20 分钟/);
  assert.match(CLOCK_RULE, /不要自行换算/);
});

test('TG-6 桥的注入链路：两条聊天出口都带本地时钟，主动开口也有', () => {
  const bridge = read('bridge.mjs');
  /* import 必须是 clock + CLOCK_RULE，不能只用 dayPart。 */
  assert.match(bridge, /import \{ describe as describeGap, clock as clockNow, CLOCK_RULE \} from "\.\/temporalGap\.mjs";/);
  /* 用户发话路径：groundingForChat 里的 timeBlock 来自 describeGap。 */
  assert.match(bridge, /const gap = describeGap\(\{ now: Date\.now\(\), lastChatAt, prevChatAt \}\);/);
  assert.match(bridge, /timeBlock = '\[会话时间 · 事实\] ' \+ gap\.note/);
  /* 主动开口路径：此前完全没有时间块，单独补一条带 CLOCK_RULE 的。 */
  assert.match(bridge, /const clockBlock = '\[本地时钟 · 事实\] ' \+ clk\.text \+ '。' \+ CLOCK_RULE/);
  /* 2026-12-05：开口理由 proactiveContext 钉首位防尾部截断，clockBlock 跟在其后。 */
  assert.match(bridge, /const gb = \[proactiveContext\(it, proactiveDecision\), clockBlock, st\.block/);
});

/* TG-7（2026-11-18 用户截图实测）：本地 13:00 发消息，模型说「下午三点半」。
   根因是 system 只给数字钟点 13:31，模型自己做 24h→12h 换算时按「13→三点」猜错。
   修法：clock() 直接给可照抄的中文口语说法，并把这两类实测错例写进禁令。 */
test('TG-7 绝对时钟带口语钟点真源：13:31 → 下午一点三十一分，不许换算成三点半', () => {
  const t131 = Date.parse('2026-11-18T05:31:00Z');   // 北京时间 13:31
  const c = clock(t131);
  assert.equal(c.hhmm, '13:31');
  assert.equal(c.spoken, '下午一点三十一分');
  assert.match(c.text, /13:31（下午一点三十一分）/);
  /* 整点 / 凌晨 / 晚上三界都要对，防止口语换算在边界翻车。 */
  assert.equal(clock(Date.parse('2026-11-18T05:00:00Z')).spoken, '下午一点整');
  assert.equal(clock(Date.parse('2026-11-18T04:00:00Z')).spoken, '中午十二点整');
  assert.equal(clock(Date.parse('2026-11-18T11:00:00Z')).spoken, '晚上七点整');
  assert.equal(clock(Date.parse('2026-11-15T16:35:00Z')).spoken, '凌晨十二点三十五分');
  /* 禁令里必须有这两条实测错例，模型才知道不能那么说。 */
  assert.match(CLOCK_RULE, /下午三点半/);
  assert.match(CLOCK_RULE, /凌晨四点/);
  assert.match(CLOCK_RULE, /不要自行换算/);
});

/* ---------------- 心境一致性检索 ---------------- */

test('MC-1 记忆的情绪价由已登记词表给，中性就说中性（不硬判）', () => {
  assert.ok(valenceOf('今天真的撑不住了，很难受').v < -0.3);
  assert.ok(valenceOf('今天特别开心，事情都顺').v > 0.3);
  assert.equal(valenceOf('用户的偏好是简体中文').v, 0, '没有情绪词就是 0，不硬判');
  assert.equal(valenceOf('').v, 0);
});

test('MC-2 偏置量很窄：同向最多 +14%，反向最多 -12%，压不过相关度', () => {
  const up = moodDelta(-0.8, { valence: -0.7, intensity: 1 });
  const down = moodDelta(0.8, { valence: -0.7, intensity: 1 });
  assert.ok(up > 1 && up <= 1.14, '一致时最多 +14%，实际 ' + up);
  assert.ok(down < 1 && down >= 0.88, '不一致时最多 -12%，实际 ' + down);
  assert.equal(moodDelta(-0.8, { valence: 0, intensity: 1 }), 1, '没有情绪价就不偏');
  assert.equal(moodDelta(-0.8, { valence: -0.7, intensity: 0 }), 1, '强度为 0 就不偏');
});

test('MC-3 去偏：强度过高时必须掺一条反向记忆，且只换一条', () => {
  const picked = [
    { id: 'a', score: 5, moodValence: -0.8 },
    { id: 'b', score: 4, moodValence: -0.5 },
    { id: 'c', score: 3, moodValence: -0.6 },
  ];
  const pool = [...picked, { id: 'x', score: 2, moodValence: 0.7 }];
  const r = debias(picked, pool, { valence: -0.7, intensity: DEBIAS_AT + 0.3 });
  assert.equal(r.applied, true, '高强度负面心境下必须去偏');
  assert.equal(r.swapped.out, 'c', '换掉分数最低的那条同向记忆');
  assert.equal(r.swapped.in, 'x');
  assert.equal(r.picked.length, 3, '条数不变，只是换了一条');

  /* 强度不够 → 不动 */
  assert.equal(debias(picked, pool, { valence: -0.7, intensity: 0.2 }).applied, false);
  /* 没有反向候选 → 不乱塞一条不相关的进来 */
  assert.equal(debias(picked, picked, { valence: -0.7, intensity: 1 }).applied, false);
});

/* ---------------- 情绪自主调节 ---------------- */

test('ER-1 按强度与可控性选族：强的先改情境，不可控的先挪注意，反刍先断循环', () => {
  assert.equal(chooseRegulation({ intensity: 0.9, controllability: 0.9, valence: -0.8 }).family, FAMILY.situation);
  assert.equal(chooseRegulation({ intensity: 0.9, controllability: 0.2, valence: -0.8 }).family, FAMILY.attention);
  assert.equal(chooseRegulation({ intensity: 0.5, controllability: 0.5, valence: -0.5 }).family, FAMILY.reappraisal);
  assert.equal(chooseRegulation({ intensity: 0.2, controllability: 0.5, valence: -0.3 }).family, FAMILY.response);
  /* 反刍优先于「继续解释」 */
  const rum = chooseRegulation({ intensity: 0.5, controllability: 0.5, valence: -0.6, repeatTurns: RUMINATION_TURNS });
  assert.equal(rum.family, FAMILY.attention);
  assert.equal(rum.why, 'rumination');
  /* 正面的事不要压掉，要回味 */
  assert.equal(chooseRegulation({ intensity: 0.7, controllability: 0.5, valence: 0.8 }).family, FAMILY.savor);
});

test('ER-2 自我损耗：一轮里调节太多次就停下，只陪着；且不改情绪本体', () => {
  const d = chooseRegulation({ intensity: 0.9, controllability: 0.9, valence: -0.9, attempts: 3 });
  assert.equal(d.regulates, false);
  assert.equal(d.why, 'depleted');
  assert.match(d.action, /只做陪伴/);
  const a = chooseRegulation({ intensity: 0.5, controllability: 0.5, valence: -0.5 });
  assert.equal(a.mutatesAffect, false);
  assert.equal(a.modelCalls, 0);
  assert.ok(a.action.length > 10, '动作必须具体到能立刻做');
});

/* ---------------- 走神 / DMN ---------------- */

test('MW-1 空闲才走神：不空闲、太频繁、超日配额都不走', () => {
  const at = 10 * DAY;
  assert.equal(planWander({ at, idleMs: 5 * MIN }).due, false);
  assert.equal(planWander({ at, idleMs: 5 * MIN }).why, 'not-idle');
  assert.equal(planWander({ at, idleMs: 30 * MIN, lastRunAt: at - 10 * MIN }).why, 'too-soon');
  assert.equal(planWander({ at, idleMs: 30 * MIN, runsToday: POLICY.MAX_PER_DAY }).why, 'daily-cap');
  assert.equal(planWander({ at, idleMs: 30 * MIN }).due, true);
});

test('MW-2 换引擎不绕死；有未解决的问题先孵育；产出是内部念头不是通知', () => {
  const at = 10 * DAY;
  const first = planWander({ at, idleMs: 30 * MIN, seed: 's1' });
  assert.ok(Object.keys(ENGINE).includes(first.engine));
  /* 同一时刻同一会话可复现 */
  assert.equal(planWander({ at, idleMs: 30 * MIN, seed: 's1' }).engine, first.engine);
  /* 上次刚用过同一个引擎 → 必须换 */
  const next = planWander({ at, idleMs: 30 * MIN, seed: 's1', lastEngine: first.engine });
  assert.notEqual(next.engine, first.engine);
  /* 有未解决的问题 → 孵育 */
  assert.equal(planWander({ at, idleMs: 30 * MIN, openQuestion: true }).engine, ENGINE.incubation);
  /* 继承上次线索 + 不像通知 */
  assert.match(next.inherited, /接着上次/);
  assert.equal(next.isNotification, false);
  assert.equal(quotaLeft(1), POLICY.MAX_PER_DAY - 1);
});

/* ---------------- 巩固闸门 ---------------- */

test('CG-1 四道门：材料不够 / 太频繁 / 刚说完话 / 已在跑 —— 都不跑', () => {
  const at = 10 * DAY;
  let t = at;
  const g = createGate({ now: () => t, gate: { MIN_GAP_MS: 24 * HOUR, THROTTLE_MS: 10 * MIN } });
  assert.equal(g.decide({ entries: 1, at }).why, 'not-enough-material');
  assert.equal(g.decide({ entries: 10, at }).run, true);
  assert.equal(g.decide({ entries: 10, at, busy: true }).why, 'busy');
  assert.equal(g.decide({ entries: 10, at, lastTurnAt: at - 5 * 1000 }).why, 'recent-turn');

  assert.equal(g.begin(at), true);
  assert.equal(g.decide({ entries: 10, at }).why, 'locked', '锁门：跑着就不再进');
  assert.equal(g.begin(at), false);
  g.finish(true, at);

  assert.equal(g.decide({ entries: 10, at: at + MIN }).why, 'throttled');
  assert.equal(g.decide({ entries: 10, at: at + 11 * MIN }).why, 'daily-gap');
  const ok = g.decide({ entries: 10, at: at + 25 * HOUR });
  assert.equal(ok.run, true);
  g.finish(true, at + 25 * HOUR);
  assert.equal(g.snapshot().runs, 2);
  assert.equal(g.snapshot().readsContent, false);
});

test('CG-2 一次只用一段材料：日志只报次数与原因，不含内容', () => {
  const g = createGate({ now: () => 0 });
  const snap = g.snapshot();
  assert.equal(snap.modelCalls, 0);
  assert.equal(snap.writes, 0);
  assert.equal(snap.readsContent, false);
  assert.equal(typeof snap.gate.MIN_ENTRIES, 'number');
  assert.ok(GATE.MIN_ENTRIES >= 1);
});

/* ---------------- 桥接线 ---------------- */

test('FB-1 五件都真的接进桥了，且走既有 tick 不新增定时器', () => {
  const b = read('bridge.mjs');
  /* 时间感进接地 */
  assert.match(b, /describeGap\(\{ now: Date\.now\(\), lastChatAt, prevChatAt \}\)/);
  assert.match(b, /\[会话时间 · 事实\]/);
  assert.match(b, /let prevChatAt = 0;/);
  /* 心境一致性检索 */
  assert.match(b, /MOOD_VALENCE/);
  assert.match(b, /mood: recallMood/);
  /* 调节 / 走神 / 巩固 */
  assert.match(b, /chooseRegulation\(\{/);
  assert.match(b, /planWander\(\{/);
  assert.match(b, /createConsolidationGate\(\)/);
  assert.match(b, /dream\.consolidate\(entries, \{ source: "auto", at \}\)/);
  assert.match(b, /"\/api\/companion\/life\/regulation"/);
  assert.match(b, /"\/api\/companion\/life\/wander"/);
  assert.match(b, /"\/api\/companion\/life\/consolidation"/);
  /* 走神与巩固都在既有的 5 分钟 tick 里，没有新 setInterval */
  const tickPart = b.slice(b.indexOf("hookTick = () => {"), b.indexOf("const semanticRouter"));
  assert.match(tickPart, /planWander\(/);
  assert.match(tickPart, /consolidationGate\.decide\(/);

  const p = read('pack.cjs');
  for (const f of ['temporalGap.mjs', 'moodCongruence.mjs', 'emotionRegulation.mjs',
    'mindWander.mjs', 'consolidationGate.mjs', 'screenEvidence.mjs', 'interoception.mjs']) {
    assert.ok(p.includes("'" + f + "'"), f + ' 必须进打包闭包');
  }
});
