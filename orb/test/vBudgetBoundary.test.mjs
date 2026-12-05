/* 成本四条硬条件 + Super-agent 社区实践机制 契约测试 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HARD, CONDITIONS, CODE, checkTrigger, checkInjection, checkLongTask,
  checkModelCalls, checkCadence, ledgerIo, createBudgetGuard,
} from '../budgetGuard.mjs';
import {
  CODE as SC_CODE, triggerKey, validateSourceKind, createSourceRegistry,
  outboxReceipt, createIdempotency,
} from '../sourceContract.mjs';
import {
  OBSERVE_MIN_DAYS, MERGE_MAX_DIFF_LINES, CODE as RB_CODE, bindGuard, dirtyState,
  observeShadow, mergeBoundary, upgradePolicy, externalGrant, createRuntimeBoundary,
} from '../runtimeBoundary.mjs';

/* ---------- budgetGuard：成本四条硬条件 ---------- */
test('BG-1 拒绝常驻轮询 / 心跳 / 定时器，只认按命令触发', () => {
  for (const m of ['interval-1hz', 'polling', 'heartbeat', 'setInterval', 'cron']) {
    assert.equal(checkTrigger(m).code, CODE.POLLING, m);
  }
  for (const m of ['command', 'explicit', 'user-turn', 'on-demand']) {
    assert.equal(checkTrigger(m).ok, true, m);
  }
});

test('BG-2 注入复用 900 上限，截断标记且不新开独立配额', () => {
  const r = checkInjection('字'.repeat(1200));
  assert.equal(r.chars, 900);
  assert.equal(r.originalChars, 1200);
  assert.equal(r.truncated, true);
  assert.equal(r.independentQuota, false);
  assert.equal(HARD.MAX_INJECT_CHARS, 900);
});

test('BG-3 长任务必须异步且不进首字路径', () => {
  assert.equal(checkLongTask({ async: true, inFirstTokenPath: false }).ok, true);
  assert.equal(checkLongTask({ async: false }).code, CODE.SYNC);
  assert.equal(checkLongTask({ async: true, inFirstTokenPath: true }).code, CODE.SYNC);
});

test('BG-4 模型调用次数不得比落地前多', () => {
  assert.equal(checkModelCalls(0, 0).ok, true);
  assert.equal(checkModelCalls(3, 2).ok, true);
  assert.equal(checkModelCalls(0, 1).code, CODE.MODEL_CALL);
});

test('BG-5 节流复用 screenPercept 预算：10 分钟最多 8 次、最小间隔 12s', () => {
  const now = 100000;
  const stamps = Array.from({ length: 8 }, (_, i) => now - 1000 - i * 20000);
  assert.equal(checkCadence(stamps, { now }).code, CODE.BUDGET);
  assert.equal(checkCadence([now - 1000], { now }).code, CODE.BUDGET, '未达最小间隔');
  assert.equal(checkCadence([now - 13000], { now }).ok, true);
});

test('BG-6 账本 IO 与业务工作量分栏，不合并计数', () => {
  const r = ledgerIo(['a', 'bb']);
  assert.equal(r.count, 2);
  assert.equal(r.bytes, 3);
  assert.ok(r.note.includes('分栏'));
});

test('BG-7 createBudgetGuard 无轮询、四条条件齐备', () => {
  let t = 100000;
  const g = createBudgetGuard({ now: () => t });
  assert.equal(g.trigger('interval-1hz').ok, false);
  assert.equal(g.inject('x'.repeat(1000)).truncated, true);
  assert.equal(g.longTask({ async: true }).ok, true);
  assert.equal(g.modelCalls(0, 0).ok, true);
  assert.equal(g.admit().ok, true);
  t += 13000;
  assert.equal(g.admit().ok, true);
  assert.equal(g.stats().polling, false);
  assert.equal(g.stats().denied, 1);
  assert.deepEqual(CONDITIONS, ['command-only', 'reuse-budget', 'async-longtask', 'zero-model-call']);
});

/* ---------- sourceContract ---------- */
test('SC-1 Trigger 幂等键由 conversation+id 派生', () => {
  assert.equal(triggerKey({ conversation: 'c1', id: 'm2' }), 'c1#m2');
  assert.equal(triggerKey({ id: 'm2' }), '');
});

test('SC-2 SourceKind 契约：缺字段即拒，合法即生成 descriptor', () => {
  assert.equal(validateSourceKind({ name: 'bad name' }).code, SC_CODE.BAD_KIND);
  assert.equal(validateSourceKind({ name: 'ok' }).code, SC_CODE.BAD_FIELDS);
  const v = validateSourceKind({ name: 'webhook', configSchema: { fields: [{ key: 'url', type: 'string' }] },
    health: { id: 'webhook-health' }, admission: {}, replyAdapter: {} });
  assert.equal(v.ok, true);
  assert.equal(v.descriptor.fields[0].key, 'url');
  assert.equal(v.descriptor.healthId, 'webhook-health');
  assert.equal(v.descriptor.hasThreadReader, false);
});

test('SC-3 来源名与 health id 都独占，撞名一律拒', () => {
  const r = createSourceRegistry();
  const kind = (name, health) => ({ name, configSchema: { fields: [{ key: 'a' }] }, health: { id: health } });
  assert.equal(r.register(kind('s1', 'h1')).ok, true);
  assert.equal(r.register(kind('s1', 'h2')).code, SC_CODE.DUPLICATE);
  assert.equal(r.register(kind('s2', 'h1')).code, SC_CODE.DUPLICATE_HEALTH);
  assert.equal(r.stats().rejected, 2);
  assert.equal(r.stats().count, 1);
});

test('SC-4 Outbox 先本地记录；回执只记本地状态', () => {
  assert.equal(outboxReceipt({ localRecord: false }).code, SC_CODE.NO_LOCAL_RECORD);
  const r = outboxReceipt({ localRecord: true, at: 1 });
  assert.equal(r.localOnly, true);
  assert.ok(r.note.includes('不构成'));
});

test('SC-5 同一 Trigger 被接受两次只算一次', () => {
  const idem = createIdempotency();
  const t = { conversation: 'c', id: '1' };
  assert.equal(idem.accept(t).ok, true);
  assert.equal(idem.accept(t).code, 'duplicate');
  assert.equal(idem.stats().size, 1);
});

/* ---------- runtimeBoundary ---------- */
test('RB-1 拒绝 0.0.0.0 / :: 绑定', () => {
  assert.equal(bindGuard('0.0.0.0').code, RB_CODE.BAD_BIND);
  assert.equal(bindGuard('::').code, RB_CODE.BAD_BIND);
  assert.equal(bindGuard('').ok, false);
  assert.equal(bindGuard('127.0.0.1').ok, true);
});

test('RB-2 「存在但未完成」是脏状态，prepare 失败不自动重试', () => {
  assert.equal(dirtyState({ exists: true, prepared: false }).dirty, true);
  assert.equal(dirtyState({ exists: true, prepared: true, prepareFailed: true }).code, RB_CODE.DIRTY);
  assert.equal(dirtyState({ exists: false }).dirty, false);
  assert.equal(dirtyState({ exists: true, prepared: true }).ok, true);
});

test('RB-3 observe 影子期：数周 + 三项失败全 0 才升 auto', () => {
  const full = { observeDays: OBSERVE_MIN_DAYS, takeovers: 0, anchorFallbacks: 0, verifyFailed: 0 };
  assert.equal(observeShadow(full).ok, true);
  assert.equal(observeShadow({ ...full, observeDays: 3 }).code, RB_CODE.OBSERVE);
  assert.equal(observeShadow({ ...full, verifyFailed: 1 }).code, RB_CODE.OBSERVE);
  assert.ok(OBSERVE_MIN_DAYS >= 14);
});

test('RB-4 分支保护是运行时机制，提示词不算安全边界', () => {
  const full = { approvedHead: true, staleApprovalsDismissed: true, diffLines: MERGE_MAX_DIFF_LINES - 1,
    differentAccount: true, branchProtection: true };
  assert.equal(mergeBoundary(full).ok, true);
  assert.equal(mergeBoundary({ ...full, branchProtection: false }).code, RB_CODE.MERGE);
  assert.equal(mergeBoundary({ ...full, diffLines: MERGE_MAX_DIFF_LINES }).code, RB_CODE.MERGE);
});

test('RB-5 仅基座全失败才升级，不默认多套并行', () => {
  assert.equal(upgradePolicy({ baseAllFailed: false }).code, RB_CODE.UPGRADE);
  assert.equal(upgradePolicy({ baseAllFailed: true, parallel: true }).code, RB_CODE.UPGRADE);
  assert.equal(upgradePolicy({ baseAllFailed: true }).ok, true);
});

test('RB-6 外部文本永远不能改变授权', () => {
  assert.equal(externalGrant({ origin: 'external', requestsGrant: true }).code, RB_CODE.INJECTION);
  assert.equal(externalGrant({ trusted: true, origin: 'local', requestsGrant: true }).ok, true);
  assert.equal(externalGrant({ origin: 'external', requestsGrant: false }).ok, true);
});

test('RB-7 createRuntimeBoundary 统计拒绝数', () => {
  const b = createRuntimeBoundary();
  b.bind('0.0.0.0');
  b.observe({ observeDays: 1 });
  b.grant({ origin: 'external', requestsGrant: true });
  assert.equal(b.stats().denied, 3);
});
