import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, CODE, validateProposal, routeDeterministic, proposeProfile,
  evidenceId, snapshot,
} from '../memoryLayering.mjs';

const ev = (suffix) => 'trace:seq-' + suffix;

test('ML-1 七层标签原样保留，不做破坏性迁移', () => {
  assert.deepEqual([...LEVELS], ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);
  assert.equal(snapshot().modelCalls, 0);
  assert.equal(snapshot().writes, 0);
});

test('ML-2 确定性路由：生活痕迹→fact，城市→user，纠正→lesson', () => {
  assert.equal(routeDeterministic('life-trace', { sourceRef: ev(1) }).level, 'fact');
  assert.equal(routeDeterministic('city-slot', { sourceRef: 'city:杭州' }).level, 'user');
  const c = routeDeterministic('correction', { sourceRef: ev(9) });
  assert.equal(c.level, 'lesson');
  assert.equal(c.corrected, 1);
});

test('ML-3 压缩沿用原层级，不重新分级', () => {
  assert.equal(routeDeterministic('compact', { level: 'project' }).level, 'project');
  assert.equal(routeDeterministic('compact', {}).level, 'fact');
  assert.equal(routeDeterministic('unknown', {}), null, '歧义输入交回结构化提议');
});

test('ML-4 合法锚点：证据可达 + 置信度足够 → 按提议层级放行', () => {
  const r = validateProposal({
    level: 'topic', content: '用户常在夜里改前端 bug', title: '作息话题',
    source_ref: ev(3), confidence: 0.9, rationale: '三条痕迹归纳',
  }, { evidenceIds: [ev(1), ev(2), ev(3)] });
  assert.equal(r.ok, true);
  assert.equal(r.level, 'topic');
  assert.equal(r.degraded, false);
  assert.deepEqual([...r.codes], [CODE.OK]);
});

test('ML-5 证据指不到 L0 → 降级 fact 并留审计码', () => {
  const r = validateProposal({
    level: 'user', content: '用户喜欢杭州', source_ref: 'trace:seq-999', confidence: 0.95,
  }, { evidenceIds: [ev(1)] });
  assert.equal(r.ok, false);
  assert.equal(r.level, 'fact');
  assert.equal(r.degraded, true);
  assert.ok(r.codes.includes(CODE.UNRESOLVED_SOURCE));
});

test('ML-6 置信度不足 → 降级 fact', () => {
  const r = validateProposal({
    level: 'user', content: '可能是学生', source_ref: ev(1), confidence: 0.4,
  }, { evidenceIds: [ev(1)] });
  assert.equal(r.level, 'fact');
  assert.ok(r.codes.includes(CODE.LOW_CONFIDENCE));
});

test('ML-7 非法层级 / 空内容一律不写', () => {
  assert.ok(validateProposal({ level: 'vibe', content: 'x', source_ref: ev(1) }, { evidenceIds: [ev(1)] }).codes.includes(CODE.BAD_LEVEL));
  assert.ok(validateProposal({ level: 'fact', content: '  ', source_ref: ev(1) }, { evidenceIds: [ev(1)] }).codes.includes(CODE.NO_SOURCE));
});

test('ML-8 soul / rules 永不自动写，只生成待确认项', () => {
  for (const level of ['soul', 'rules']) {
    const r = validateProposal({
      level, content: '永远不要...', source_ref: ev(1), confidence: 0.99,
    }, { evidenceIds: [ev(1)] });
    assert.equal(r.needsHuman, true);
    assert.equal(r.pending.level, level);
    assert.equal(r.pending.code, CODE.HUMAN_REQUIRED);
    assert.equal(r.ok, false);
  }
});

test('ML-9 归纳画像至少两条证据，且带 evidence 可回溯', () => {
  assert.equal(proposeProfile({ level: 'user', summary: '喜欢夜猫子节奏', evidence: [ev(1)] }), null);
  const p = proposeProfile({ level: 'user', summary: '喜欢夜猫子节奏', evidence: [ev(1), ev(2)] });
  assert.equal(p.apply, true);
  assert.equal(p.evidence.length, 2);
  assert.equal(p.source_ref, ev(1));
});

test('ML-10 归纳出的 soul/rules 只出提案，不落自动写入', () => {
  const p = proposeProfile({ level: 'rules', summary: '必须早睡', evidence: [ev(1), ev(2)] });
  assert.equal(p.apply, false);
  assert.equal(p.needsHuman, true);
  assert.equal(p.pending.code, CODE.HUMAN_REQUIRED);
});

test('ML-11 证据 id 生成稳定且来源白名单', () => {
  assert.equal(evidenceId('trace', 'seq-7'), 'trace:seq-7');
  assert.equal(evidenceId('evil', 'x'), 'manual:x');
  assert.equal(evidenceId('trace', ''), '');
});

test('ML-12 生活痕迹导出行带 source_ref 与 provenance', async () => {
  const { createLifeTraces, KIND } = await import('../lifeTraces.mjs');
  const t = createLifeTraces({ clock: () => 1000 });
  t.append(KIND.CHAT, { ref: 'turn-1' });
  const row = t.memoryRows()[0];
  assert.equal(row.level, 'fact');
  assert.equal(row.source_ref, 'trace:seq-1');
  assert.equal(row.provenance, 'deterministic');
  assert.equal(t.snapshot().memoryTier, 'anchor');
});
