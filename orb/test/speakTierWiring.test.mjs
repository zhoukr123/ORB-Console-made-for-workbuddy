/* 开口频率档位接线测试（2026-11-22）
 * 背景：面板「安静 / 标准 / 及时」此前有两处断点——
 *   ① 伙伴态 /api/ops 把 affect.status/setTier 判成需要授权，按钮点了回弹；
 *   ② 即便写入成功，档位只改 affectGate 自己的内存参数，生产开口链路不读它。
 * 本文件验证两处都已接通，且 standard 与历史默认值逐字一致（不切档行为不变）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAffectGate, SPEAK_TIERS, DEFAULT_PROACTIVITY } from '../affectGate.mjs';
import { createTimingGate, createBudget, INTENT } from '../timingGate.mjs';
import { createDigitalLife } from '../digitalLife.mjs';
import { createLifeProactivity, MODE, EVENT } from '../lifeProactivity.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');

test('ST-1 三档都带生产节律参数，standard 与历史默认值一致', () => {
  assert.deepEqual(SPEAK_TIERS.standard.proactivity, DEFAULT_PROACTIVITY);
  assert.deepEqual({ ...DEFAULT_PROACTIVITY }, {
    minGapMs: 90_000, dedupeMs: 5 * 60_000, threshold: 0.35, budgetMax: 3,
  });
  for (const id of ['quiet', 'standard', 'prompt']) {
    const p = SPEAK_TIERS[id].proactivity;
    assert.ok(p.minGapMs > 0, `${id} 的间隔必须 > 0，不存在关掉节流的档`);
    assert.ok(p.budgetMax >= 1, `${id} 的预算必须 >= 1`);
    assert.ok(p.threshold > 0 && p.threshold <= 1, `${id} 的阈值必须在 (0,1]`);
  }
  assert.ok(SPEAK_TIERS.quiet.proactivity.minGapMs > SPEAK_TIERS.standard.proactivity.minGapMs);
  assert.ok(SPEAK_TIERS.prompt.proactivity.minGapMs < SPEAK_TIERS.standard.proactivity.minGapMs);
  assert.ok(SPEAK_TIERS.quiet.proactivity.threshold > SPEAK_TIERS.prompt.proactivity.threshold);
});

test('ST-2 setTier 切档后 proactivityParams 跟着变', () => {
  const g = createAffectGate();
  assert.deepEqual(g.proactivityParams(), SPEAK_TIERS.standard.proactivity);
  assert.equal(g.setTier('quiet').ok, true);
  assert.deepEqual(g.proactivityParams(), SPEAK_TIERS.quiet.proactivity);
  assert.equal(g.setTier('prompt').ok, true);
  assert.deepEqual(g.proactivityParams(), SPEAK_TIERS.prompt.proactivity);
  assert.equal(g.options().minConfidence, 0.45, 'prompt 档的门控参数仍是原值 0.45');
});

test('ST-3 timingGate 接受档位阈值 / 预算，且下限护栏不被绕过', () => {
  const budget = createBudget({ max: 3 });
  const gate = createTimingGate({ budget, threshold: 0.35 });
  const ctx = { intent: INTENT.AMBIENT, value: 0.5, interruption: 0 };
  assert.equal(gate.decide({ ...ctx, key: 'a', threshold: 0.8 }).emit, false, '安静档阈值应压下');
  assert.equal(gate.decide({ ...ctx, key: 'b', threshold: 0.2, budgetMax: 1 }).emit, true);
  assert.equal(gate.decide({ ...ctx, key: 'c', threshold: 0.2, budgetMax: 1 }).emit, false, '预算 1 应挡住第二次');
  assert.equal(budget.stats().max, 1);
  /* 非法值退回当前值，不因档位读坏而放开闸门。 */
  const before = gate.stats().threshold;
  gate.decide({ ...ctx, key: 'd', threshold: 9, budgetMax: -5 });
  assert.equal(gate.stats().threshold, before);
  assert.equal(budget.stats().max, 1);
});

test('ST-4 digitalLife.chain 把档位参数透传到 M4 判定', () => {
  const life = createDigitalLife();
  const base = { intent: INTENT.AMBIENT, value: 0.5, interruption: 0 };
  const quiet = life.chain('task.milestone', { ...base, threshold: 0.9, budgetMax: 1 });
  const prompt = life.chain('task.milestone', { ...base, threshold: 0.1, budgetMax: 6 });
  assert.equal(quiet.admitted, false, '安静档阈值应压住');
  assert.equal(prompt.admitted, true, '及时档应放行');
});

test('ST-5 lifeProactivity 的 gaps 回调真的改事件冷却', () => {
  function mk(gaps) {
    let now = 1_000_000;
    let emitted = 0;
    const p = createLifeProactivity({
      clock: () => now,
      gaps: () => gaps,
      actor: 'host',
      chain: () => ({ decision: { emit: true }, text: '一句', admitted: true }),
    });
    /* 顺序与真实链路一致：先由宿主签发 GRANT，再切 auto（反了会被 NO_GRANT 拒）。 */
    p.issueGrant({ actor: 'host' });
    p.setMode(MODE.AUTO);
    return {
      p,
      at: (t) => { now = t; },
      emitted: () => { const n = p.snapshot().emitted - emitted; emitted = p.snapshot().emitted; return n; },
    };
  }
  const form = { consent: true, reversible: true, proportionate: true, userControl: true };
  /* prompt：20s 后就允许下一次；quiet：同一点仍被 600s 冷却挡住。 */
  const fast = mk(SPEAK_TIERS.prompt.proactivity);
  fast.p.observe({ event: EVENT.MILESTONE, at: 1_000_000 }, form);
  fast.at(1_020_000);
  fast.p.observe({ event: EVENT.DONE, at: 1_020_000 }, form);
  assert.ok(fast.p.snapshot().emitted >= 2, '及时档 20s 后应能再开口');

  const slow = mk(SPEAK_TIERS.quiet.proactivity);
  slow.p.observe({ event: EVENT.MILESTONE, at: 1_000_000 }, form);
  slow.at(1_020_000);
  slow.p.observe({ event: EVENT.DONE, at: 1_020_000 }, form);
  assert.equal(slow.p.snapshot().emitted, 1, '安静档 20s 内应仍被冷却挡住');
  assert.equal(slow.p.snapshot().eventCooldownMs, 600_000);
});

test('ST-6 伙伴态放行 affect 档位读写，生产链路接线在源码中可见', () => {
  const read = bridge.slice(bridge.indexOf('const COMPANION_READ_OPS'), bridge.indexOf('const COMPANION_MEMORY_OPS'));
  const mem = bridge.slice(bridge.indexOf('const COMPANION_MEMORY_OPS'), bridge.indexOf('const OPS_SINK_MAP'));
  assert.match(read, /"affect\.status"/);
  assert.match(mem, /"affect\.setTier"/);
  /* setTier 不能混进读表，否则「叫读却写内存」是自欺。 */
  assert.doesNotMatch(read, /"affect\.setTier"/);
  const pc = bridge.slice(bridge.indexOf('function proactivityChain('), bridge.indexOf('function commitTopic('));
  assert.match(pc, /affectGate\.proactivityParams\(\)/);
  assert.match(pc, /threshold: tune\.threshold, budgetMax: tune\.budgetMax/);
  assert.match(bridge, /gaps: \(\) => \{ try \{ return affectGate\.proactivityParams\(\)/);
});
