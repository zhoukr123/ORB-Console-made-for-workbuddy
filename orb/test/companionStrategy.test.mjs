import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chooseStrategy, STRATEGY, LABEL, FRESH_MS } from '../companionStrategy.mjs';

const run = (ctx) => chooseStrategy(ctx);

/* CS-1 判定顺序即优先级（2026-11-16 改口径）。
 * 原口径：夜深一律 rest 且不许主动开口。用户三次反馈之后推翻：
 *   · 「不要太多的负面情绪，例如引导用户去休息睡觉」
 *   · 「不要每句话都提，只有第一句或问起时间时提一下即可」
 *   · 「下午应当表现得更积极一些」
 * 新口径：夜里走 AMBIENT（陪而不推、不催睡、带点亮色），允许主动开口 ——
 * 「劝睡」的次数由 sleepNudge 的额度管，而不是靠禁止说话来管。
 * 低气压（心境负面）仍然收束，并且仍然不许主动开口 —— 这一条一个字没松。 */
test('CS-1 夜里走「陪伴」而不是「收束」；低气压才收束且不许主动开口', () => {
  for (const period of ['deep-night', 'night']) {
    const r = run({ mood: '明亮', fast: { arousal: 0.9, impulse: 0.9 }, period });
    assert.equal(r.id, STRATEGY.AMBIENT, period);
    assert.equal(r.allowProactive, true, '夜里不该因为「天黑了」就闭嘴');
    /* 只禁「劝他睡」这种实际话术，不禁「不要催他睡」这条禁令本身。 */
    assert.doesNotMatch(r.text, /早点休息|快去睡|该睡了|催他睡觉吧/, '陪伴策略里不许出现劝睡话术');
    assert.match(r.text, /不要催他睡/, '陪伴策略要明写禁止催睡');
  }
  /* 低气压 + 夜里 → 收束；低气压 + 白天 → 在场（原来就是这样，没有改）。 */
  for (const period of ['deep-night', 'night']) {
    const r = run({ mood: '低落', fast: { arousal: 0.2, impulse: 0.1 }, period });
    assert.equal(r.id, STRATEGY.REST, period);
    assert.equal(r.allowProactive, false, '心境负面时仍不许主动开口');
  }
  const dayLow = run({ mood: '低落', fast: { arousal: 0.2, impulse: 0.1 }, period: 'day' });
  assert.equal(dayLow.id, STRATEGY.ATTEND);
  assert.equal(dayLow.allowProactive, false, '心境负面时仍不许主动开口');
});

/* CS-2 负面心境压过屏幕：有具体细节也不该在人家难过时当谈资。 */
test('CS-2 低落 / 紧绷走 attend，即使有新鲜屏幕也不破例', () => {
  for (const mood of ['低落', '紧绷']) {
    const r = run({ mood, fast: { arousal: 0.3, impulse: 0.2 }, screen: { has: true, ageMs: 1000 }, period: 'day' });
    assert.equal(r.id, STRATEGY.ATTEND, mood);
    assert.equal(r.allowProactive, false, mood + ' 时不该主动开口');
    assert.equal(r.text.includes('屏幕'), false, '负面策略里不该提屏幕');
  }
});

/* CS-3 新鲜屏幕优先于轻推：此刻的具体性比泛泛的正向更重要。 */
test('CS-3 有新鲜观察走 witness，并明写细节只能来自观察段', () => {
  const r = run({ mood: '平稳', fast: {}, screen: { has: true, ageMs: 2000 }, period: 'day' });
  assert.equal(r.id, STRATEGY.WITNESS);
  assert.ok(r.text.includes('不能自己补'));
  assert.equal(r.allowProactive, true);
});

/* CS-4 过期观察不再当「此刻」用：否则会说出二十分钟前的事。 */
test('CS-4 超过 ' + FRESH_MS + 'ms 的观察不算新鲜', () => {
  const r = run({ mood: '平稳', fast: {}, screen: { has: true, ageMs: FRESH_MS + 1 }, period: 'day' });
  assert.notEqual(r.id, STRATEGY.WITNESS);
  assert.equal(r.id, STRATEGY.PLAIN);
});

/* CS-5 正向 + 有能量 → 轻推；正向但没劲 → 落地。 */
test('CS-5 正向心境按快变量分流：有劲轻推，没劲落地', () => {
  const lift = run({ mood: '明亮', fast: { arousal: 0.3, impulse: 0.3 }, period: 'day' });
  assert.equal(lift.id, STRATEGY.LIFT);
  const steady = run({ mood: '温暖', fast: { arousal: 0.1, impulse: 0.1 }, period: 'day' });
  assert.equal(steady.id, STRATEGY.STEADY);
});

/* CS-6 中性但被唤醒 → 探因：先弄清卡在哪。 */
test('CS-6 中性 + 高唤醒走 explore', () => {
  const r = run({ mood: '平稳', fast: { arousal: 0.5, impulse: 0.1 }, period: 'day' });
  assert.equal(r.id, STRATEGY.EXPLORE);
});

/* CS-7 没有信号就不套策略：不硬凑一个动作出来。 */
test('CS-7 无信号 → plain，block 为空，不主动开口', () => {
  const r = run({ period: 'day' });
  assert.equal(r.id, STRATEGY.PLAIN);
  assert.equal(r.block, '');
  assert.equal(r.allowProactive, false);
});

/* CS-8 确定性：同输入永远同输出（这是「可核对」的前提，不能有随机）。 */
test('CS-8 同一输入连跑十次结果完全一致', () => {
  const ctx = { mood: '明亮', fast: { arousal: 0.4, impulse: 0.4 }, screen: { has: true, ageMs: 500 }, period: 'day' };
  const first = JSON.stringify(run(ctx));
  for (let i = 0; i < 9; i += 1) assert.equal(JSON.stringify(run(ctx)), first);
});

/* CS-9 策略段与人格段分工明确：策略管做什么，人格管说什么与怎么说。 */
test('CS-9 策略段明写与人格的分工和冲突优先级', () => {
  const r = run({ mood: '紧绷', period: 'day' });
  assert.ok(r.block.includes('[此刻的表达策略]'));
  assert.ok(r.block.includes('做什么'));
  assert.ok(r.block.includes('以人格为准'));
  assert.equal(r.block.includes('语气'), true);
});

/* CS-10 每条策略的正文都带反向约束，不能只说「做什么」不说「别越界」。 */
test('CS-10 七种策略的正文都非空，且都含禁止性措辞', () => {
  const cases = [
    { mood: '紧绷', period: 'day' },
    { mood: '低落', period: 'day' },
    { mood: '平稳', fast: { arousal: 0.5 }, period: 'day' },
    { mood: '温暖', period: 'day' },
    { mood: '明亮', fast: { arousal: 0.4, impulse: 0.4 }, period: 'day' },
    { mood: '平稳', screen: { has: true, ageMs: 1000 }, period: 'day' },
    { mood: '平稳', period: 'night' },
    { mood: '低落', fast: { arousal: 0.1, impulse: 0.1 }, period: 'night' },
  ];
  const ids = new Set();
  for (const c of cases) {
    const r = run(c);
    ids.add(r.id);
    assert.ok(r.text.length >= 30, r.id + ' 正文太短');
    assert.ok(/不|别/.test(r.text), r.id + ' 缺反向约束');
    assert.ok(LABEL[r.id], r.id + ' 缺标签');
  }
  for (const id of [STRATEGY.ATTEND, STRATEGY.EXPLORE, STRATEGY.STEADY, STRATEGY.WITNESS,
    STRATEGY.LIFT, STRATEGY.AMBIENT, STRATEGY.REST]) {
    assert.ok(ids.has(id), '用例没有覆盖 ' + id);
  }
});
