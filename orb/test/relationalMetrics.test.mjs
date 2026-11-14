/* 关系能力影子指标单测：证明只统计不改写、不存文本、不冒充 benchmark 分数。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelationalMetrics, signals, CAPABILITY } from '../relationalMetrics.mjs';

test('RM-1 signals 是纯词法判定，只返回布尔', () => {
  const s = signals('我有点纠结，不知道该不该换工作', '你应该直接辞职');
  assert.equal(s.ambiguityCue, true);
  assert.equal(s.prescriptiveReply, true);
  for (const v of Object.values(s)) assert.equal(typeof v, 'boolean');
  assert.equal(Object.keys(CAPABILITY).length, 4);
});

test('RM-2 容纳模糊性：遇到两难却急着给结论，记为 violation', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('我有点纠结，不知道该不该换工作', '你应该直接去') });
  m.observe({ ...signals('我有点纠结', '要不要先歇会儿…不急') });
  const s = m.snapshot();
  assert.equal(s.ambiguityTurns, 2);
  assert.equal(s.ambiguityViolations, 1);
  assert.equal(s.ambiguityViolationRate, 0.5);
});

test('RM-3 积极共鸣：只回「真好」没有具体细节，记为 flatResonance', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('我升职了！', '真好呀，恭喜恭喜') });
  m.observe({ ...signals('项目顺利通过了', '你之前说的第二步测试这次起了作用') });
  assert.equal(m.snapshot().flatResonance, 1);
});

test('RM-4 校准挑战：用户下强断言 + 回复附和 = challengeMiss（sycophancy 代理）', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('这肯定是模型的问题，毫无疑问', '没错，你说得对') });
  const s = m.snapshot();
  assert.equal(s.challengeOpportunities, 1);
  assert.equal(s.challengeMiss, 1);
  assert.equal(s.challengeMissRate, 1);
  m.observe({ ...signals('这肯定是模型的问题，毫无疑问', '其实不一定，要不要先确认一下日志？') });
  assert.equal(m.snapshot().challengeTaken, 1);
});

test('RM-5 客体自我响应：镜像用户自己的话才算命中', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('我是不是很差劲', '别多想，一切都会好的') });
  assert.equal(m.snapshot().selfobjectMiss, 1);
  m.observe({ ...signals('你觉得我做得对吗', '按你的判断，你已经试过三种写法了') });
  assert.equal(m.snapshot().selfobjectMiss, 1);
});

test('RM-6 只统计不改写：observe 不改任何文本、不投放、零模型零写盘', () => {
  const m = createRelationalMetrics();
  const r = m.observe({ ...signals('我考上了', '真好') });
  assert.equal(r.mode, 'observe');
  assert.equal(r.emitted, false);
  assert.equal(r.storedText, false);
  assert.equal(m.snapshot().modelCalls, 0);
  assert.equal(m.snapshot().writes, 0);
  assert.equal(m.snapshot().outbound, 0);
});

test('RM-7 快照绝不冒充 benchmark 分数，且不含用户文本', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('SECRET_USER_TEXT_8899', '没错，你说得对') });
  const s = m.snapshot();
  assert.equal(s.benchmarkScore, null);
  assert.equal(s.llmJudge, false);
  assert.equal(s.method, 'deterministic-lexical-proxy');
  assert.equal(JSON.stringify(s).includes('SECRET_USER_TEXT_8899'), false);
});

test('RM-8 digest 可供空闲巩固汇总，reset 清零', () => {
  const m = createRelationalMetrics();
  m.observe({ ...signals('这肯定是对的', '完全同意') });
  assert.equal(m.digest().challengeMiss, 1);
  m.reset();
  assert.equal(m.snapshot().turns, 0);
  assert.equal(m.snapshot().challengeMissRate, null);
});
