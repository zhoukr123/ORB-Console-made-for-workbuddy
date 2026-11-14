/* F-1 等待升值（aging）—— timingGate 的第四道门
 * （2026-11-13 第五轮复查 P0：前沿 Duet should_interrupt / PRISM 成本敏感门控都含 wait 项，
 *   ORB 原来的 score = value - w*interruption 没有时间项，不够值的念头会被永久压住。）
 *
 * 全部纯逻辑：零模型、零 IO、零随机、注入 clock。
 * 测的是「升值不会变成骚扰」这四道约束，不是数值好看。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createTimingGate, createBudget, AGING, REASON, USER_STATE, INTENT } from '../timingGate.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/* 可推进的假时钟：只往前走，不回头。 */
function makeClock(start = Date.UTC(2026, 10, 13, 10, 0, 0)) {
  let t = start;
  return Object.freeze({ now: () => t, advance: (ms) => { t += ms; } });
}

/* 每个用例一套干净的门；budget 与 gate 共用同一个 clock，避免窗口错位。 */
function makeGate(over = {}) {
  const clock = over.clock || makeClock();
  const budget = createBudget({ max: over.max === undefined ? 3 : over.max, windowMs: 10 * MIN, clock: clock.now });
  const gate = createTimingGate({ budget, clock: clock.now, ...(over.gate || {}) });
  return { gate, clock, budget };
}

/* ---------------- 1. 向后兼容 ---------------- */

test('TA-1 不传 key 时行为与旧版完全一致（没有隐式状态）', () => {
  const { gate } = makeGate();
  const low = gate.decide({ value: 0.2, interruption: 0.2 });
  assert.equal(low.emit, false);
  assert.equal(low.reason, REASON.LOW_VALUE);
  assert.equal(low.key, null);
  assert.equal(low.waitMs, 0);
  assert.equal(low.aging, 0);

  const high = gate.decide({ value: 0.9, interruption: 0 });
  assert.equal(high.emit, true);
  assert.equal(high.reason, REASON.PASS);
  assert.equal(high.aging, 0);
  assert.equal(high.agedOut, false);

  /* 连续判十次低价值，不因为没有 key 就偷偷攒出额度 */
  for (let i = 0; i < 10; i += 1) gate.decide({ value: 0.2, interruption: 0.2 });
  assert.equal(gate.pending().length, 0);
});

/* ---------------- 2. 有底子才配升值 ---------------- */

test('TA-2 有底子的念头等到封顶后会开口，且标记是靠升值过的门槛', () => {
  const { gate, clock } = makeGate();
  const ctx = { key: 'idea.refactor', value: 0.2, interruption: 0.2 };

  const first = gate.decide(ctx);
  assert.equal(first.emit, false, '刚提出时不值当打断');
  assert.equal(first.aging, 0);
  assert.equal(first.underFloor, false, '0.2 有底子，不是地板以下的');

  clock.advance(5 * HOUR);
  const later = gate.decide(ctx);
  assert.equal(later.emit, true, '等了五小时，还是同一个念头，值得说了');
  assert.equal(later.aging, AGING.CAP);
  assert.equal(later.agedOut, true, '明确标记：这次是靠等待升上来的');
  assert.equal(gate.stats().agedOut, 1);
});

test('TA-3 没底子的念头等再久也不升值（纯加法会在这里翻车）', () => {
  const { gate, clock } = makeGate();
  const ctx = { key: 'noise', value: 0.1, interruption: 0.2 };

  const first = gate.decide(ctx);
  assert.equal(first.emit, false);
  assert.equal(first.underFloor, true);

  clock.advance(48 * HOUR);
  const later = gate.decide(ctx);
  assert.equal(later.emit, false, '废话等两天还是废话');
  assert.equal(later.aging, 0);
  assert.equal(later.reason, REASON.LOW_VALUE);
});

test('TA-4 升值有封顶：等两周也只加 CAP，不会变成「你非说不可」', () => {
  const { gate, clock } = makeGate();
  const ctx = { key: 'slow', value: 0.3, interruption: 0 };

  gate.decide(ctx);
  clock.advance(14 * 24 * HOUR);
  const r = gate.decide(ctx);
  assert.equal(r.aging, AGING.CAP);
  assert.ok(r.aging <= AGING.CAP + 1e-9);
  assert.ok(r.score <= 0.3 + AGING.CAP + 1e-9);
});

/* ---------------- 3. 升值不对抗「明确不要」 ---------------- */

test('TA-5 专注 / 免打扰下 aging 不生效，解除后才按真实等待时长计算', () => {
  const { gate, clock } = makeGate();
  const busy = { key: 'idea', value: 0.2, interruption: 0.2, userState: USER_STATE.FOCUS };
  const idle = { key: 'idea', value: 0.2, interruption: 0.2 };

  const during = gate.decide(busy);
  assert.equal(during.emit, false);
  assert.equal(during.reason, REASON.DO_NOT_DISTURB);
  assert.equal(during.aging, 0, '忙的时候一分升值都不给');

  clock.advance(5 * HOUR);
  const stillBusy = gate.decide(busy);
  assert.equal(stillBusy.emit, false);
  assert.equal(stillBusy.aging, 0, '忙了五小时也不许升值突破免打扰');

  /* 解除专注：等待是客观发生过的，这时才认这笔账 */
  const after = gate.decide(idle);
  assert.equal(after.aging, AGING.CAP);
  assert.equal(after.emit, true);
});

test('TA-6 静默在场不记账，回场清账（既有「不补发」纪律落到账本上）', () => {
  const { gate, clock } = makeGate();
  gate.decide({ key: 'quiet', value: 0.2, interruption: 0.2 });
  assert.equal(gate.pending().length, 1);

  const hidden = gate.setHidden(true);
  assert.equal(hidden.hidden, true);
  clock.advance(3 * HOUR);
  const inHidden = gate.decide({ key: 'quiet', value: 0.2, interruption: 0.2 });
  assert.equal(inHidden.emit, false);
  assert.equal(inHidden.reason, REASON.HIDDEN);
  assert.equal(inHidden.aging, 0);

  const back = gate.setHidden(false);
  assert.equal(back.replay, false);
  assert.equal(gate.pending().length, 0, '回场清账，静默期攒的等待一律作废');
});

test('TA-7 mute 是终止符：显式否掉的事不会被后来的等待复活', () => {
  const { gate, clock } = makeGate();
  const ctx = { key: 'annoying', value: 0.3, interruption: 0.1 };

  gate.decide(ctx);
  assert.equal(gate.pending().length, 1);

  const m = gate.mute('annoying');
  assert.equal(m.ok, true);
  assert.equal(m.muted, true);
  assert.equal(gate.pending().length, 0);

  clock.advance(24 * HOUR);
  const later = gate.decide(ctx);
  assert.equal(later.aging, 0, 'mute 之后重新计时，不会带着旧等待直接开口');
});

/* ---------------- 4. 账本的收支要清楚 ---------------- */

test('TA-8 说过就清账；同一件事再提是新的一次，从头计时', () => {
  const { gate, clock } = makeGate();
  const ctx = { key: 'once', value: 0.9, interruption: 0 };

  const first = gate.decide(ctx);
  assert.equal(first.emit, true);
  assert.equal(gate.pending().length, 0, '说出口即清账');

  clock.advance(6 * HOUR);
  const second = gate.decide(ctx);
  assert.equal(second.emit, true);
  assert.equal(second.aging, 0, '不能拿上一轮的等待重复兑现');
});

test('TA-9 预算用尽只是 DEFER，等待不清零（否则额度一满就永远说不上）', () => {
  const { gate, clock } = makeGate({ max: 1 });
  /* 先吃掉唯一一份额度 */
  assert.equal(gate.decide({ value: 0.9, interruption: 0 }).emit, true);

  const ctx = { key: 'queued', value: 0.9, interruption: 0 };
  const deferred = gate.decide(ctx);
  assert.equal(deferred.emit, false);
  assert.equal(deferred.reason, REASON.BUDGET);
  assert.equal(deferred.key, 'queued');
  assert.equal(gate.pending().length, 1, 'DEFER 也算没说出口，账继续挂着');

  clock.advance(11 * MIN);   // 跨过预算窗口
  const out = gate.decide(ctx);
  assert.equal(out.emit, true);
  assert.ok(out.aging > 0, '额度回卷后带着等待时长开口');
});

test('TA-10 pending 快照只暴露等待时长，不暴露内容（本来也只存时刻）', () => {
  const { gate, clock } = makeGate();
  gate.decide({ key: 'a', value: 0.2, interruption: 0.3 });
  clock.advance(2 * HOUR);
  const snap = gate.pending();
  assert.equal(snap.length, 1);
  assert.deepEqual(Object.keys(snap[0]).sort(), ['aging', 'key', 'waitMs']);
  assert.equal(snap[0].waitMs, 2 * HOUR);
  assert.ok(Math.abs(snap[0].aging - AGING.RATE * 2) < 1e-9);
});

/* ---------------- 5. 接进调用链 ---------------- */

test('TA-11 digitalLife 的主动表达链把 event 当 key 传下去（升值真的生效）', () => {
  const src = read('digitalLife.mjs');
  assert.match(src, /key:\s*String\(event \|\| ''\)/, 'chain 必须把 event 作为等待账的 key');
  assert.match(src, /agedOut: decision\.agedOut === true/, '升值标记要透传到链顶层，便于解释「为什么现在说」');
});
