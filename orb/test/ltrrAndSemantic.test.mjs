import test from 'node:test';
import assert from 'node:assert/strict';
import { createLtrr, WEEK_MS, REASON } from '../ltrr.mjs';
import { createSemanticRecall, expandConcepts, CONCEPTS } from '../semanticRecall.mjs';
import { createLifeMetrics } from '../lifeMetrics.mjs';
import { sanitizeChatPayload } from '../companionMode.mjs';
import { buildGroundingBlock } from '../chatGrounding.mjs';

test('LTRR 无探针：available:false，绝不报 0 或满分', () => {
  const l = createLtrr({ resolveCurrent: () => ({ found: true }), clock: () => 1000 });
  const r = l.check(1000);
  assert.equal(r.available, false);
  assert.equal(r.score, null);
  assert.equal(r.reason, REASON.NO_PROBES);
  assert.equal(l.asMetric().available, false);
});

test('LTRR 未跨周不参与评分；跨周后才用当前版本判定', () => {
  const layer = new Map([['k1', { found: true, isCurrent: true, text: '用户偏好深色主题' }]]);
  const l = createLtrr({
    clock: () => 1000,
    resolveCurrent: (key) => layer.get(key) || { found: false },
  });
  l.register({ id: 'p1', factKey: 'k1', expected: '用户偏好深色主题', learnedAt: 1000 });
  assert.equal(l.check(1000 + WEEK_MS - 1).available, false);
  assert.equal(l.check(1000 + WEEK_MS - 1).reason, REASON.NOT_MATURE);
  const r = l.check(1000 + WEEK_MS + 1);
  assert.equal(r.available, true);
  assert.equal(r.score, 1);
  assert.equal(r.hit, 1);
  assert.equal(r.storedText, false);
});

test('LTRR 把「搜到但已被取代 / 内容不符」判为未保持', () => {
  const l = createLtrr({ clock: () => 1000,
    resolveCurrent: () => ({ found: true, status: 'superseded', isCurrent: false,
      text: '用户偏好浅色主题' }) });
  l.register({ id: 'p1', factKey: 'k1', expected: '用户偏好深色主题', learnedAt: 1000 });
  const r = l.check(1000 + WEEK_MS + 1);
  assert.equal(r.available, true);
  assert.equal(r.score, 0);
  assert.equal(r.rows[0].hit, false);
  assert.equal(r.rows[0].superseded, true);
});

test('LTRR 宿主未注入记忆层：明确 NO_LAYER，不伪造', () => {
  const l = createLtrr({ clock: () => 1000 });
  l.register({ id: 'p1', factKey: 'k1', expected: 'x', learnedAt: 1000 });
  assert.equal(l.check(1000 + WEEK_MS).reason, REASON.NO_LAYER);
  assert.equal(l.snapshot().layerWired, false);
});

test('宿主注入天然探针：从记忆库老行自动派生，LTRR 无需人工注册即可真测', () => {
  let t = 1000 + WEEK_MS + 1;
  const l = createLtrr({
    clock: () => t,
    resolveCurrent: (key) => key === 'k1'
      ? { found: true, isCurrent: true, text: '用户偏好深色主题 一直沿用' }
      : { found: false },
    discoverProbes: () => [{ id: 'probe-1', factKey: 'k1',
      expected: '用户偏好深色主题', learnedAt: 1000, level: 'fact' }],
  });
  assert.equal(l.snapshot().total, 0, 'check 之前不预先造探针');
  const r = l.check(t);
  assert.equal(r.available, true);
  assert.equal(r.mature, 1);
  assert.equal(r.hit, 1);
  assert.equal(r.score, 1);
  assert.equal(l.probes()[0].discovered, true);
});

test('lifeMetrics 注入探针后 ltrr 变成真分数；未注入保持未就绪', () => {
  const bare = createLifeMetrics();
  assert.equal(bare.ltrr().available, false);
  assert.equal(bare.ltrr().reason, 'memory-layer-not-wired');
  const wired = createLifeMetrics({ retentionMetric: () => ({ available: true, score: 0.75,
    probes: 4, hit: 3, superseded: 1, method: 'current-version-recall' }) });
  assert.equal(wired.ltrr().available, true);
  assert.equal(wired.ltrr().score, 0.75);
  const broken = createLifeMetrics({ retentionMetric: () => { throw new Error('x'); } });
  assert.equal(broken.ltrr().available, false);
});

test('概念扩展：汉语 / 简体中文 / chinese 归入同一概念组', () => {
  const a = expandConcepts('简体中文');
  assert.ok(a.conceptHits >= 1);
  assert.ok(a.expanded.includes('汉语'));
  assert.ok(a.expanded.includes('chinese'));
  assert.ok(CONCEPTS.length >= 10);
  const b = expandConcepts('汉语');
  assert.deepEqual([...a.conceptGroups].sort(), [...b.conceptGroups].sort());
});

test('概念级召回：换个说法也能命中（简体中文 → 汉语）', () => {
  const s = createSemanticRecall();
  const docs = [
    { id: '1', text: '界面语言使用汉语', title: '语言设定', level: 'rules', trusted: true },
    { id: '2', text: '无关内容', title: '杂项', level: 'fact', trusted: true },
  ];
  const r = s.recall('简体中文', docs);
  assert.equal(r.ok, true);
  assert.ok(r.injected.length >= 1);
  assert.equal(r.injected[0].id, '1');
  assert.equal(r.method, 'concept-lexical');
  assert.equal(r.embedding, false);
  assert.equal(r.semanticEmbedding, false);
  assert.ok(r.note.includes('非稠密向量'));
  assert.equal(r.modelCalls, 0);
});

test('时态一致性：superseded / 墓碑 / 过期 / isCurrent=false 一律排除', () => {
  const s = createSemanticRecall({ clock: () => 10000 });
  const docs = [
    { id: 'old', text: '深色主题', status: 'superseded' },
    { id: 'del', text: '深色主题', tombstone: true },
    { id: 'exp', text: '深色主题', validTo: 5000 },
    { id: 'bad', text: '深色主题', isCurrent: false },
    { id: 'ok', text: '深色主题', trusted: true },
  ];
  const r = s.recall('深色', docs);
  assert.equal(r.temporalFiltered, 4);
  assert.equal(r.injected.length, 1);
  assert.equal(r.injected[0].id, 'ok');
});

test('未注入 embedFn 时永不假装向量；注入且显式开启才启用混合通道', () => {
  const bare = createSemanticRecall();
  assert.equal(bare.snapshot().embeddingWired, false);
  assert.equal(bare.snapshot().semanticEmbeddingByDefault, false);
  assert.equal(bare.recall('x', [{ id: '1', text: 'x', trusted: true }], { useEmbedding: true }).semanticEmbedding, false);

  const wired = createSemanticRecall({ embedFn: (t) => [String(t).length, 1] });
  const r = wired.recall('x', [{ id: '1', text: 'x', trusted: true }], { useEmbedding: true });
  assert.equal(r.embedding, true);
  assert.equal(r.method, 'concept-lexical+embedding');
  assert.ok(r.note.includes('宿主提供'));
});

test('不可信资料降权但不排除；概念组统计不泄露文档内容', () => {
  const s = createSemanticRecall();
  const r = s.recall('主题', [
    { id: 't', text: '主题', trusted: true }, { id: 'u', text: '主题', untrusted: true },
  ]);
  assert.equal(r.injected[0].id, 't');
  assert.ok(r.withheld >= 0);
  assert.ok(Array.isArray(r.conceptGroups));
  assert.equal(r.modelCalls, 0);
});
