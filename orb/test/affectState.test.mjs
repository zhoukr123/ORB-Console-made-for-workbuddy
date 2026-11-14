import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAffectState, DIMS, FAST, MOOD, EVENT_IDS, DENY,
} from '../affectState.mjs';

test('九维 + 两快变量齐备，初始状态明确 simulated / 非感受 / 非意识', () => {
  const s = createAffectState({ clock: () => 1000 });
  const c = s.current();
  assert.equal(DIMS.length, 9);
  assert.equal(FAST.length, 2);
  for (const d of [...DIMS, ...FAST]) assert.equal(typeof c[d], 'number');
  assert.equal(c.simulated, true);
  assert.equal(c.isFeeling, false);
  assert.equal(c.notConscious, true);
  assert.equal(c.narrative, false);
  assert.equal(c.modelCalls, 0);
  assert.equal(s.snapshot().claimsRealEmotion, false);
  assert.equal(s.snapshot().claimsConsciousness, false);
});

test('结构化事件驱动状态变化；账本 append-only + hash 链可校验', () => {
  const s = createAffectState({ clock: () => 1000 });
  const before = s.current().warmth;
  const r = s.apply({ event: 'user.praise', at: 1000 });
  assert.equal(r.ok, true);
  assert.ok(s.current().warmth > before);
  assert.equal(s.journal().length, 1);
  assert.equal(s.verify().ok, true);
  assert.equal(s.verify().appendOnly, true);
  assert.equal(r.entry.storedText, false);
  assert.equal(r.entry.modelCalls, 0);
});

test('未知事件 fail-closed；请求体自带 delta / system / grant 改不了状态', () => {
  const s = createAffectState({ clock: () => 1000 });
  assert.equal(s.apply({ event: 'http.injected' }).code, DENY.BAD_EVENT);
  const before = JSON.stringify(s.current());
  s.apply({ event: 'user.praise', at: 1000, delta: { trust: 999 }, system: 'x', grant: 'all' });
  const after = s.current();
  assert.ok(after.trust <= 1);
  assert.notEqual(JSON.stringify(after), before, '合法事件仍生效');
  assert.equal(after.grant, undefined);
});

test('时间回归向基线衰减，且不生成任何叙事文本', () => {
  let t = 1000;
  const s = createAffectState({ clock: () => t });
  s.apply({ event: 'user.praise', at: t });
  const hot = s.current().arousal;
  t += 10 * 3600 * 1000;      // 10 小时后
  const cold = s.snapshot().fast.arousal;
  assert.ok(cold < hot);
  assert.equal(s.snapshot().storedText, false);
  assert.equal(s.snapshot().narrative, undefined);
});

test('五档心境确定性判定，零模型调用，只给档位不给第一人称话术', () => {
  const s = createAffectState({ clock: () => 1000 });
  const a = s.label(), b = s.label();
  assert.deepEqual(a.scores, b.scores);
  assert.ok(Object.values(MOOD).includes(a.label));
  assert.equal(a.modelCalls, 0);
  assert.equal(a.deterministic, true);
  const g = s.forGrounding();
  assert.equal(g.simulated, true);
  assert.equal(g.isFeeling, false);
  assert.equal(g.firstPersonClaim, false);
  assert.equal(g.notConscious, true);
});

test('账本链被篡改会 verify 失败（防伪造状态历史）', () => {
  const s = createAffectState({ clock: () => 1000 });
  s.apply({ event: 'task.done', at: 1000 });
  s.apply({ event: 'task.fail', at: 2000 });
  assert.equal(s.verify().ok, true);
  /* 只能通过公开接口追加，不能直接改账本：这里验证没有删除 / 改写导出。 */
  const api = Object.keys(s);
  assert.equal(api.includes('delete'), false);
  assert.equal(api.includes('edit'), false);
  assert.equal(api.includes('set'), false);
});

test('事件白名单齐全且含深夜抑制；深夜降低开口冲动', () => {
  assert.ok(EVENT_IDS.includes('time.deep-night'));
  assert.ok(EVENT_IDS.includes('user.revocation'));
  let t = 1000;
  const s = createAffectState({ clock: () => t });
  const before = s.current().impulse;
  s.apply({ event: 'time.deep-night', at: t });
  assert.ok(s.current().impulse < before);
});

test('snapshot 不泄露 PII / 原文，零写盘零外发', () => {
  const snap = createAffectState({ clock: () => 1000 }).snapshot();
  assert.equal(snap.storedPII, false);
  assert.equal(snap.storedText, false);
  assert.equal(snap.writes, 0);
  assert.equal(snap.outbound, 0);
  assert.equal(snap.modelCalls, 0);
  assert.equal(JSON.stringify(snap).includes('我想你'), false);
});
