import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chooseStrategy, STRATEGY, LABEL, FRESH_MS } from '../companionStrategy.mjs';

const run = (ctx) => chooseStrategy(ctx);

/* CS-1 判定顺序即优先级：夜深压过一切（深夜给人推事情最容易掉信任）。 */
test('CS-1 夜深一律 rest，且不允许主动开口', () => {
  for (const period of ['deep-night', 'night']) {
    const r = run({ mood: '明亮', fast: { arousal: 0.9, impulse: 0.9 }, period });
    assert.equal(r.id, STRATEGY.REST, period);
    assert.equal(r.allowProactive, false);
  }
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
test('CS-10 六种策略的正文都非空，且都含禁止性措辞', () => {
  const cases = [
    { mood: '紧绷', period: 'day' },
    { mood: '低落', period: 'day' },
    { mood: '平稳', fast: { arousal: 0.5 }, period: 'day' },
    { mood: '温暖', period: 'day' },
    { mood: '明亮', fast: { arousal: 0.4, impulse: 0.4 }, period: 'day' },
    { mood: '平稳', screen: { has: true, ageMs: 1000 }, period: 'day' },
    { mood: '平稳', period: 'night' },
  ];
  const ids = new Set();
  for (const c of cases) {
    const r = run(c);
    ids.add(r.id);
    assert.ok(r.text.length >= 30, r.id + ' 正文太短');
    assert.ok(/不|别/.test(r.text), r.id + ' 缺反向约束');
    assert.ok(LABEL[r.id], r.id + ' 缺标签');
  }
  for (const id of [STRATEGY.ATTEND, STRATEGY.EXPLORE, STRATEGY.STEADY, STRATEGY.WITNESS, STRATEGY.LIFT, STRATEGY.REST]) {
    assert.ok(ids.has(id), '用例没有覆盖 ' + id);
  }
});
