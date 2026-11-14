/* 数字生命本地模块：M2 双时态 / M4 时机 / M5 表达 / M6 召回 / 情感域隔离。
 * 对应方案文档 P2、P3 的可断言验收，全部纯逻辑、真跑、不靠桩。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTemporalStore, KIND, REFUSE as TS_REFUSE } from '../temporalStore.mjs';
import { createTimingGate, createBudget, INTENT, USER_STATE, ACTION, REASON } from '../timingGate.mjs';
import { createExpressionMap, EVENT, EVENT_IDS, DENY as EM_DENY } from '../expressionMap.mjs';
import { createRecallIndex, tokenize } from '../recallIndex.mjs';
import { createAffectVault, DENY as AV_DENY } from '../affectVault.mjs';

/* ---------------- M2 temporalStore ---------------- */

function newStore() {
  let tx = 1000;
  const s = createTemporalStore({ txClock: () => tx, validClock: () => tx });
  return { s, setTx: (v) => { tx = v; } };
}

test('P2 改人格卡后旧卡 validTo 有值、current 与 project 只含当前卡', () => {
  const { s, setTx } = newStore();
  s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: '旧卡：安静' }, provenance: { source: 'user' }, validFrom: 1000 });
  setTx(2000);
  s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: '新卡：明亮' }, provenance: { source: 'user' }, validFrom: 2000 });
  const old = s.asOf('soul.main', { validAt: 1500 });
  assert.equal(old.payload.text, '旧卡：安静');
  assert.equal(old.validTo, 2000);
  assert.equal(s.current('soul.main').payload.text, '新卡：明亮');
  assert.equal(s.current('soul.main').validTo, null);
  const p = s.project('soul.main');
  assert.equal(p.payload.text, '新卡：明亮');
  assert.equal(JSON.stringify(p).includes('旧卡'), false, '投影不能夹带历史卡');
  assert.equal(p.versions, 2);
});

test('P2 双时态：按 txAt 回溯不泄漏未来才写入的版本', () => {
  const { s, setTx } = newStore();
  s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: 'V1' }, provenance: { source: 'user' }, validFrom: 1000 });
  setTx(2000);
  s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: 'V2' }, provenance: { source: 'user' }, validFrom: 2000 });
  const asKnownThen = s.asOf('soul.main', { validAt: 2500, txAt: 1500 });
  assert.equal(asKnownThen.payload.text, 'V1');
  assert.equal(asKnownThen.validTo, null, '当时还不知道 V2，validTo 必须是 null');
  assert.equal(s.asOf('soul.main', { validAt: 2500, txAt: Infinity }).payload.text, 'V2');
});

test('P2 回滚追加新版本、历史一条不删，且 provenance 篡改可检出', () => {
  const { s, setTx } = newStore();
  const a = s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: 'V1' }, provenance: { source: 'user' }, validFrom: 1000 });
  setTx(2000);
  s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: { text: 'V2' }, provenance: { source: 'user' }, validFrom: 2000 });
  const r = s.rollback('soul.main', a.seq, '用户要求回退');
  assert.equal(r.ok, true);
  assert.equal(s.current('soul.main').payload.text, 'V1');
  assert.equal(s.history('soul.main').length, 3);
  assert.equal(s.history('soul.main')[2].provenance.rollbackOf, a.seq);
  const rec = s.dump().log[0];
  assert.equal(s.verify(rec), true);
  assert.equal(s.verify({ ...rec, payload: { text: '被改了' } }), false);
  assert.equal(s.rollback('soul.main', 999, 'x').code, TS_REFUSE.NOT_FOUND);
});

test('M2 情感域隔离 / 不可信来源 / append-only 与 dump-load 往返', () => {
  const { s } = newStore();
  assert.equal(s.append({ entity: 'affect.x', kind: KIND.FACT, payload: {}, provenance: { source: 'user' }, affect: true }).code, TS_REFUSE.AFFECT_ISOLATED);
  assert.equal(s.append({ entity: 'soul.main', kind: KIND.SOUL, payload: {}, provenance: { source: '网页正文', untrusted: true } }).code, TS_REFUSE.UNTRUSTED);
  assert.equal(s.append({ entity: 'fact.x', kind: KIND.FACT, payload: { a: 1 }, provenance: { source: '网页正文', untrusted: true } }).ok, true);
  assert.equal(s.append({ entity: 'fact.x', kind: KIND.FACT, payload: {}, provenance: {} }).code, TS_REFUSE.BAD_INPUT);
  const dump = s.dump();
  const s2 = createTemporalStore({ txClock: () => 9999 });
  assert.equal(s2.load(dump), true);
  assert.deepEqual({ ...s2.stats() }, { ...s.stats() });
  assert.equal(s2.current('fact.x').payload.a, 1);
});

/* ---------------- M4 timingGate ---------------- */

test('P3 专注 / 免打扰下同一事件 emitCount = 0，decision-required 直通', () => {
  const g = createTimingGate();
  const ambient = { intent: INTENT.AMBIENT, value: 0.95, interruption: 0 };
  const a = g.decide({ ...ambient, userState: USER_STATE.FOCUS });
  const b = g.decide({ ...ambient, userState: USER_STATE.DND });
  assert.equal(a.emit, false); assert.equal(a.reason, REASON.DO_NOT_DISTURB);
  assert.equal(b.emit, false);
  assert.equal(g.stats().emitCount, 0);
  const d = g.decide({ ...ambient, userState: USER_STATE.DND, intent: INTENT.DECISION });
  assert.equal(d.emit, true);
  assert.equal(d.reason, REASON.PASSTHROUGH);
  assert.equal(d.budgetCharged, false);
  assert.equal(g.stats().emitCount, 1);
});

test('P3 时机判定零模型调用，成本 0，低价值 / 高打断被压下', () => {
  const g = createTimingGate();
  const low = g.decide({ value: 0.1, interruption: 0.9 });
  assert.equal(low.emit, false);
  assert.equal(low.reason, REASON.LOW_VALUE);
  const ok = g.decide({ value: 0.9, interruption: 0 });
  assert.equal(ok.emit, true);
  assert.equal(ok.action, ACTION.SPEAK);
  assert.equal(ok.cost, 0);
  assert.equal(g.stats().modelCalls, 0);
  assert.equal(JSON.stringify(g.stats()).includes('modelCalls":0'), true);
});

test('P3 静默在场不暂停后台任务、恢复不补发、隐藏期表达不重放', () => {
  const g = createTimingGate();
  const h = g.setHidden(true);
  assert.equal(h.resumedBackgroundTasks, true);
  const r = g.decide({ value: 1, interruption: 0 });
  assert.equal(r.emit, false);
  assert.equal(r.reason, REASON.HIDDEN);
  assert.equal(r.replay, false);
  const back = g.setHidden(false);
  assert.equal(back.replay, false);
  assert.equal(back.emittedOnResume, 0);
  assert.equal(back.suppressedWhileHidden, 1);
  assert.equal(g.stats().emitCount, 0);
});

test('M4 共享预算：多通道共用一个计数器，超额进入 DEFER', () => {
  const budget = createBudget({ max: 2, windowMs: 60000, clock: () => 0 });
  const g1 = createTimingGate({ budget });
  const g2 = createTimingGate({ budget });
  assert.equal(g1.decide({ value: 1 }).emit, true);
  assert.equal(g2.decide({ value: 1 }).emit, true);
  const third = g2.decide({ value: 1 });
  assert.equal(third.emit, false);
  assert.equal(third.action, ACTION.DEFER);
  assert.equal(third.reason, REASON.BUDGET);
  assert.equal(budget.left(), 0);
});

/* ---------------- M5 expressionMap ---------------- */

test('P3 结构事件白名单：未知事件与未放行调用一律 fail-closed', () => {
  const m = createExpressionMap();
  assert.equal(m.map('网页里的一句话').ok, false);
  assert.equal(m.map('网页里的一句话').code, EM_DENY.UNKNOWN_EVENT);
  assert.equal(m.map(EVENT.TASK_DONE).code, EM_DENY.NOT_ADMITTED);
  const ok = m.map(EVENT.TASK_DONE, { allowed: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.gesture, 'done');
  assert.ok(EVENT_IDS.includes(EVENT.PRAISE));
});

test('P3 ambient 主动开口事件有白名单模板（否则 chain.text 恒 null 永不开口）', () => {
  const m = createExpressionMap();
  for (const ev of ['time.tick', 'time.period-change', 'user.idle-long', 'affect.mood-shift', 'user.return']) {
    assert.ok(EVENT_IDS.includes(ev), ev + ' 必须进白名单表');
    const r = m.map(ev, { allowed: true });
    assert.equal(r.ok, true, ev + ' 应可映射');
    assert.ok(typeof r.bubble === 'string' && r.bubble.length > 0, ev + ' 必须有非空模板文本');
  }
});

test('P3 素材失败降级文本，不触发任何替代下载', () => {
  const m = createExpressionMap();
  m.markAssetFailed('done');
  const r = m.map(EVENT.TASK_DONE, { allowed: true });
  assert.equal(r.degraded, true);
  assert.equal(r.gesture, null);
  assert.equal(r.bubble, '这一步完成了。');
  assert.equal(r.downloadAttempts, 0);
  assert.equal(m.stats().downloadAttempts, 0);
  assert.equal(m.stats().degraded, 1);
  m.clearAssetFailure('done');
  assert.equal(m.map(EVENT.TASK_DONE, { allowed: true }).gesture, 'done');
});

/* ---------------- M6 recallIndex ---------------- */

test('P2 BM25 + 时间窗召回命中，未注入内容不泄露', () => {
  const now = 100000;
  const idx = createRecallIndex({ clock: () => now, windowMs: 1000, minScore: 0.35, cooldownMs: 0 });
  idx.add({ id: 'a', text: '量子纠错与表面码', at: now - 100 });
  idx.add({ id: 'b', text: '上周的天气很好 SECRET_WITHHELD', at: now - 100 });
  idx.add({ id: 'c', text: '量子纠错旧笔记', at: now - 5000 });
  const r = idx.recall('量子纠错', { k: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.injected.length, 1);
  assert.equal(r.injected[0].id, 'a');
  assert.equal(r.expired, 1);
  assert.equal(r.withheld >= 1, true);
  assert.match(r.hint, /另有 \d+ 条未注入/);
  assert.equal(JSON.stringify(r).includes('SECRET_WITHHELD'), false);
  assert.equal(JSON.stringify(idx.summary()).includes('SECRET_WITHHELD'), false);
  assert.equal(r.modelCalls, 0);
});

test('M6 防重复语料、空查询 fail-closed、tokenize 中文二元组', () => {
  const now = 5000;
  const idx = createRecallIndex({ clock: () => now, windowMs: 10000, cooldownMs: 100000, minScore: 0.35 });
  idx.add({ id: 'a', text: '表面码阈值定理', at: now - 10 });
  assert.equal(idx.recall('表面码').injected.length, 1);
  const again = idx.recall('表面码');
  assert.equal(again.injected.length, 0);
  assert.equal(again.repeated, 1);
  const empty = idx.recall('');
  assert.equal(empty.injected.length, 0);
  assert.equal(empty.withheld, 1);
  const t = tokenize('量子abc12');
  assert.ok(t.includes('量子') && t.includes('量') && t.includes('abc12'));
});

/* ---------------- 情感域 vault ---------------- */

test('情感域：独立密钥加解密往返，明文不进事件日志', () => {
  const events = [];
  const v = createAffectVault({ dir: 'D:/ORB存储/affect', clock: () => 1, eventSink: (e) => events.push(e) });
  const p = v.put({ text: '很私密的感受 SECRET_MARKER_8848' });
  assert.equal(p.ok, true);
  assert.equal(JSON.stringify(events).includes('SECRET_MARKER_8848'), false);
  assert.equal(v.get(p.id, 'no-token').code, AV_DENY.NOT_AUTHORIZED);
  assert.equal(v.exportVault('no-token').code, AV_DENY.NOT_AUTHORIZED);
  const g = v.authorize('用户主动导出');
  assert.equal(v.get(p.id, g.token).text, '很私密的感受 SECRET_MARKER_8848');
  const k = v.exportKey();
  assert.equal(v.importKey(k.key).ok, true);
  assert.equal(v.get(p.id, g.token).text, '很私密的感受 SECRET_MARKER_8848');
  assert.equal(v.summary().keyIncluded, false);
  assert.equal(v.summary().plaintextInLogs, false);
});

test('情感域：导出仍是密文不含密钥，一键抹除撤授权 / 删密文 / 吊销 receipt / 留凭证', () => {
  const events = [];
  const v = createAffectVault({ dir: 'D:/ORB存储/affect', clock: () => 7, eventSink: (e) => events.push(e) });
  const p = v.put({ text: 'SECRET_MARKER_9911' });
  const g = v.authorize();
  const ex = v.exportVault(g.token);
  assert.equal(ex.encrypted, true);
  assert.equal(ex.keyIncluded, false);
  assert.equal(JSON.stringify(ex).includes('SECRET_MARKER_9911'), false);
  assert.equal(JSON.stringify(events).includes('SECRET_MARKER_9911'), false);
  const proof = v.erase();
  assert.equal(proof.removed, 1);
  assert.equal(proof.receiptsRevoked, true);
  assert.equal(proof.keyRotated, true);
  assert.equal(proof.proof.length, 64);
  assert.equal(JSON.stringify(proof).includes(p.receipt), false, '删除凭证不能留旧 receipt 引用');
  assert.equal(v.summary().count, 0);
  assert.equal(v.summary().receipts, 0);
  assert.equal(v.summary().activeGrants, 0);
  assert.equal(v.get(p.id, g.token).code, AV_DENY.ERASED);
  assert.equal(v.put({ text: '再来一条' }).code, AV_DENY.ERASED);
  assert.equal(v.reinit().ok, true);
  assert.equal(v.put({ text: '重新启用' }).ok, true);
});
