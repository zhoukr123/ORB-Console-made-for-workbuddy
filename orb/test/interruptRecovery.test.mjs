/* 打断恢复（2026-11-13）：state repair / h1 摘要 / 不自动重放 / 分型
 *
 * 纯逻辑回归：零模型、零 IO、零随机。测的是边界与不变量。
 * 前沿依据见 interruptRecovery.mjs 头部注释（state repair、ContinuityBench Context Paradox、
 * IHBench 分型、不自动重播）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classify, asksToResume, createInterruptTracker, KIND, WINDOW_MS, STALE_MS,
} from '../interruptRecovery.mjs';

const SEC = 1000;
const MIN = 60 * SEC;

test('IR-1 附和不是打断：正鼓励你说的时候停下来，比反应慢更破坏结构', () => {
  for (const t of ['嗯', '嗯嗯', '继续', '对', '好的', 'ok']) {
    const c = classify(t);
    assert.equal(c.isInterruption, false, t + ' 不该被当成打断');
    assert.equal(c.kind, KIND.backchannel, t);
  }
  /* 附和 + 实质内容 → 是打断（用户已经在说别的事）。 */
  assert.equal(classify('嗯，但是我用的是另一个账号').isInterruption, true);
  /* 真正的让位词。 */
  for (const t of ['停一下', '别说了', '等一下', '打断一下']) {
    assert.equal(classify(t).kind, KIND.takeover, t);
  }
  /* 嫌啰嗦 / 纠正 / 换话题 / 不认同，各归各类。 */
  assert.equal(classify('直接说结论吧，太长了').kind, KIND.impatient);
  assert.equal(classify('不对，我是说上周那笔').kind, KIND.correction);
  assert.equal(classify('先不说这个了，换个话题').kind, KIND.topicSwitch);
  assert.equal(classify('你搞错了，我没这么问').kind, KIND.pushback);
  /* 大多数打断根本不说「停」，而是直接问下一个问题。 */
  assert.equal(classify('那我的账单什么时候到').why, 'took-floor');
  assert.equal(classify('').isInterruption, false);
});

test('IR-2 送达边界：单调不减、不超总数、精确值不被估算覆盖', () => {
  let now = 1000;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', intent: 'explain', chars: 120, at: now });

  /* 系统语音 boundary 给的精确位置。 */
  assert.equal(tr.seen({ delivered: 30 }).delivered, 30);
  /* 回退不算（不许把边界往回拨）。 */
  assert.equal(tr.seen({ delivered: 10 }).delivered, 30);
  /* 超过总数的夹住。 */
  assert.equal(tr.seen({ delivered: 999 }).delivered, 120);
  /* 精确值已经拿到，后面的估算不许覆盖。 */
  const back = tr.seen({ delivered: 40, estimated: true });
  assert.equal(back.ignored, 'estimated-after-exact');
  assert.equal(back.delivered, 120);

  /* 估算值先到时照样可用，但会被标出来。 */
  const tr2 = createInterruptTracker({ now: () => now });
  tr2.begin({ turnId: 't2', chars: 100, at: now });
  tr2.seen({ delivered: 25, estimated: true });
  assert.equal(tr2.snapshot().deliveredEstimated, true);
  tr2.seen({ delivered: 25, estimated: true });
  now += 1;
  tr2.noteUserTurn({ text: '停一下' });
  const h = tr2.handoff();
  assert.equal(h.deliveredEstimated === undefined || h.percent === 25, true);
  assert.match(h.text, /估的/, '估算的边界必须如实标注，不许当精确值引用');
});

test('IR-3 状态修复（本轮核心）：只报送达边界，禁止「正如我刚才说的」，绝不搬正文', () => {
  let now = 1000;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', intent: 'explain', chars: 120, at: now });
  tr.seen({ delivered: 20 });
  now += 2 * SEC;
  const r = tr.noteUserTurn({ text: '等一下，我想问别的' });
  assert.equal(r.interruption, true);
  assert.equal(r.ratio, 0.167);

  const h = tr.handoff();
  assert.equal(h.active, true);
  assert.equal(h.delivered, 20);
  assert.equal(h.chars, 120);
  assert.match(h.text, /只听到 20 \/ 120 字/);
  /* 三条禁令：别假设听到、别说「正如我刚才说的」、不要自动重说。 */
  assert.match(h.text, /不要假设他听到了后面/);
  assert.match(h.text, /正如我刚才说的/);
  assert.match(h.text, /不要自动重说/);
  /* 纪律：只出结构化摘要，不出正文、不调模型。 */
  assert.equal(h.containsText, false);
  assert.equal(h.modelCalls, 0);
  assert.equal(tr.snapshot().storesText, false);
});

test('IR-4 恢复动作：问了才接、嫌啰嗦就减半、没问就跟着新话题走', () => {
  let now = 1000;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', chars: 120, at: now });
  tr.seen({ delivered: 40 });
  now += SEC;
  tr.noteUserTurn({ text: '等一下' });

  /* 没问 → 记住边界但这一轮照新话题走，不自动重说。 */
  const keep = tr.resumeHint({});
  assert.equal(keep.action, 'keep');
  assert.equal(keep.autoReplay, false);

  /* 问了 → 从断点继续（不是从头）。 */
  const asked = tr.resumeHint({ text: '你刚才说到哪了' });
  assert.equal(asked.action, 'continue');
  assert.equal(asked.from, 40);
  assert.equal(asked.autoReplay, false);
  assert.equal(asksToResume('接着说'), true);
  assert.equal(asksToResume('今天天气不错'), false);

  /* 嫌太长 → 不接着说，减半重来。 */
  const tr2 = createInterruptTracker({ now: () => now });
  tr2.begin({ turnId: 't2', chars: 200, at: now });
  now += SEC;
  tr2.noteUserTurn({ text: '太长了，直接说结论' });
  assert.equal(tr2.resumeHint({}).action, 'restart-short');

  /* 没有打断记录 → 什么都别做。 */
  const tr3 = createInterruptTracker({ now: () => now });
  assert.equal(tr3.resumeHint({}).action, 'none');
  assert.equal(tr3.handoff().active, false);
});

test('IR-5 窗口与重复：播完了不算打断；连着两轮被打断 = 太啰嗦，下次减半', () => {
  let now = 10 * MIN;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', chars: 100, at: now });
  tr.seen({ delivered: 100, done: true });
  now += 2 * SEC;
  /* 全说完了才来下一句 → 不是打断。 */
  assert.equal(tr.noteUserTurn({ text: '停一下' }).interruption, false);
  assert.equal(tr.noteUserTurn({ text: '停一下' }).why, 'not-in-window');

  /* 窗口外（5 分钟之后）也不再算打断。 */
  const tr2 = createInterruptTracker({ now: () => now });
  tr2.begin({ turnId: 't2', chars: 100, at: now });
  now += WINDOW_MS + SEC;
  assert.equal(tr2.noteUserTurn({ text: '停一下' }).interruption, false);

  /* 连着两轮都被打断 —— 这才是「太啰嗦」的证据。 */
  const tr3 = createInterruptTracker({ now: () => now });
  tr3.begin({ turnId: 't3', chars: 100, at: now });
  now += SEC;
  assert.equal(tr3.noteUserTurn({ text: '等等' }).verbose, false);
  tr3.begin({ turnId: 't4', chars: 100, at: now });
  now += SEC;
  const twice = tr3.noteUserTurn({ text: '别念了，说重点' });
  assert.equal(twice.count, 2);
  assert.equal(twice.verbose, true);
  assert.match(tr3.handoff().text, /减半/);

  /* 中间有一轮平静说完，连续计数就清零（不会一直被当成啰嗦）。 */
  tr3.begin({ turnId: 't5', chars: 100, at: now });
  tr3.seen({ delivered: 100, done: true });
  tr3.finish();
  tr3.begin({ turnId: 't6', chars: 100, at: now });
  now += SEC;
  assert.equal(tr3.noteUserTurn({ text: '停' }).verbose, false);
});

test('IR-7 面板说「声音已停」就不是打断；说「还在念」就是（这一条只有面板知道）', () => {
  let now = 10 * MIN;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', chars: 200, at: now });
  now += 3 * SEC;
  /* 面板明说声音停了 —— 哪怕桥自己还以为在念，也不算打断。 */
  const quiet = tr.noteUserTurn({ text: '那我的账单什么时候到', speaking: false });
  assert.equal(quiet.interruption, false);
  assert.equal(quiet.why, 'not-speaking');

  /* 面板明说还在念 —— 哪怕假定送达是满的，也算打断。 */
  const tr2 = createInterruptTracker({ now: () => now });
  tr2.begin({ turnId: 't2', chars: 200, at: now });
  now += 3 * SEC;
  const live = tr2.noteUserTurn({ text: '那我的账单什么时候到', speaking: true });
  assert.equal(live.interruption, true);
  assert.equal(live.why, 'took-floor');

  /* 没给 speaking（面板没接）→ 退回桥自己的两道门，不猜。 */
  const tr3 = createInterruptTracker({ now: () => now });
  tr3.begin({ turnId: 't3', chars: 200, at: now });
  now += 3 * SEC;
  assert.equal(tr3.noteUserTurn({ text: '那我的账单什么时候到' }).interruption, true);
});

test('IR-6 过期就忘：30 分钟前的打断不再当上下文搬回来', () => {
  let now = 10 * MIN;
  const tr = createInterruptTracker({ now: () => now });
  tr.begin({ turnId: 't1', chars: 100, at: now });
  tr.seen({ delivered: 20 });
  now += SEC;
  tr.noteUserTurn({ text: '停一下' });
  assert.equal(tr.handoff().active, true);
  now += STALE_MS + SEC;
  assert.equal(tr.handoff().active, false);
  assert.equal(tr.handoff().why, 'stale');
  assert.equal(tr.resumeHint({ text: '刚才说到哪' }).why, 'stale');
  /* 清空后连 live 都没有。 */
  tr.clear('test');
  assert.equal(tr.snapshot().active, false);
  assert.equal(tr.snapshot().live, null);
});

/* ---------------- 桥接线 ---------------- */

test('IR-8 真接进桥与面板：两条对话出口都登记槽位，接地段带「他没听到后面」', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const bridge = fs.readFileSync(path.join(root, 'bridge.mjs'), 'utf8');
  const panel = fs.readFileSync(path.join(root, 'desktop', 'panel.html'), 'utf8');
  const cm = fs.readFileSync(path.join(root, 'desktop', 'companionMode.js'), 'utf8');
  const pack = fs.readFileSync(path.join(root, 'pack.cjs'), 'utf8');

  /* 实例化 + 两条对话出口（普通 / 流式）都判打断、都登记槽位。 */
  assert.match(bridge, /const interrupts = createInterruptTracker\(\)/);
  assert.equal((bridge.match(/interrupts\.noteUserTurn\(/g) || []).length, 2, '普通与流式各判一次');
  assert.equal((bridge.match(/interrupts\.begin\(/g) || []).length, 2, '两条出口都要登记槽位');
  assert.match(bridge, /interrupt: irView/);
  assert.match(bridge, /interrupt: irSlot/);
  /* 接地段必须带「他没听到后面」，且排在屏幕证据之后（授权态仍然靠前）。 */
  assert.match(bridge, /intBlock = '\[打断 · 事实\] '/);
  assert.match(bridge, /evBlock, intBlock, thBlock, seen/);
  /* 端点。 */
  assert.match(bridge, /"\/api\/companion\/life\/interrupt"/);
  /* 面板是唯一知道音频进度的一方。 */
  assert.match(panel, /function ttsBusy\(\)/);
  assert.match(panel, /window\.ttsBusy = ttsBusy/);
  assert.match(cm, /payload\.speaking = window\.ttsBusy\(\) === true/);
  /* 打包闭包登记。 */
  assert.ok(pack.includes("'interruptRecovery.mjs'"));
});
