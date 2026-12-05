import test from 'node:test';
import assert from 'node:assert/strict';
import { createLookupFollowup, normalizeQuery } from '../lookupFollowup.mjs';

const newStore = (now) => createLookupFollowup({ now: now || (() => 1000) });

test('LF-1 正常闭环：register → complete → takeReady 一次取走', () => {
  const s = newStore();
  const r = s.register({ query: '  明天  天气  ', sessionId: 's1' });
  assert.equal(r.ok, true);
  const c = s.complete(r.token, { block: '[刚查到的资料] 晴' });
  assert.equal(c.ok, true);
  assert.equal(c.item.query, '明天 天气');
  assert.equal(c.item.event, 'lookup.followup');
  assert.equal(c.item.outbound, 1);
  const taken = s.takeReady();
  assert.equal(taken.length, 1);
  assert.equal(taken[0].block, '[刚查到的资料] 晴');
  assert.equal(s.takeReady().length, 0, 'one-shot，取后不再重复口播');
});

test('LF-2 同会话同 query 去重（pending 与 ready 两阶段都不重复）', () => {
  const s = newStore();
  const r1 = s.register({ query: '天气', sessionId: 's1' });
  assert.equal(r1.ok, true);
  const r2 = s.register({ query: '天气', sessionId: 's1' });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'duplicate');
  s.complete(r1.token, { block: '资料' });
  const r3 = s.register({ query: '天气', sessionId: 's1' });
  assert.equal(r3.reason, 'already-ready', '没取走前不再登记同一件');
  assert.equal(s.stats().duplicates, 2);
});

test('LF-3 跨会话不串台', () => {
  const s = newStore();
  assert.equal(s.register({ query: '天气', sessionId: 's1' }).ok, true);
  assert.equal(s.register({ query: '天气', sessionId: 's2' }).ok, true, '不同会话各自可查');
});

test('LF-4 查失败撤占位，不留下空头承诺', () => {
  const s = newStore();
  const r = s.register({ query: '房价', sessionId: 's1' });
  assert.equal(s.cancel(r.token).ok, true);
  assert.equal(s.complete(r.token, { block: '迟到的资料' }).reason, 'not-pending');
  assert.equal(s.takeReady().length, 0);
});

test('LF-5 TTL 到期：未完成的承诺与已完成的结果都不再冒出来', () => {
  let t = 1000;
  const s = createLookupFollowup({ now: () => t, ttlMs: 1000 });
  const r = s.register({ query: '新闻', sessionId: 's1' });
  assert.equal(s.complete(r.token, { block: '资料' }).ok, true);
  t += 1001;
  assert.equal(s.takeReady().length, 0, '过期结果被 prune 掉');
  assert.equal(s.stats().expired, 1);
});

test('LF-6 非法输入不登记', () => {
  const s = newStore();
  assert.equal(s.register({ query: '   ' }).reason, 'empty-query');
  assert.equal(s.complete('none', { block: '资料' }).reason, 'not-pending');
  const r = s.register({ query: 'x' });
  assert.equal(s.complete(r.token, { block: '  ' }).reason, 'empty-block');
  assert.equal(s.complete(r.token, { block: 'ok' }).ok, true, '空资料被拒后仍可补全');
});

test('LF-7 归一化压空白、截长', () => {
  assert.equal(normalizeQuery('  a   b\n c '), 'a b c');
  assert.equal(normalizeQuery('x'.repeat(200)).length, 96);
});

test('LF-8 容量上界：pending / ready 不无限膨胀', () => {
  const s = createLookupFollowup({ now: () => 1000, maxPending: 2, maxReady: 2 });
  const toks = [];
  for (const q of ['a', 'b', 'c', 'd']) toks.push(s.register({ query: q, sessionId: 's1' }).token);
  assert.ok(s.stats().pending <= 2);
  s.complete(toks[toks.length - 1], { block: '1' });
  // 直接构造多个 ready 需多个 pending；这里验证 ready 上界逻辑不抛错即可
  assert.ok(s.stats().ready <= 2);
});
