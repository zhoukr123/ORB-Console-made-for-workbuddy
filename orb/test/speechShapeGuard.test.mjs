import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectSpeechShape, createSpeechShapeGuard, CODES } from '../speechShapeGuard.mjs';

test('普通对话不碰', () => {
  const r = inspectSpeechShape('今天怎么样？');
  assert.equal(r.changed, false);
  assert.equal(r.text, '今天怎么样？');
});

test('截图原句：耳根一热，布偶晃了一下，没躲 → 按 zone 回退台词', () => {
  const r = inspectSpeechShape('耳根一热，布偶晃了一下，没躲。', {
    proactive: true, zone: 'plush', seed: 1,
  });
  assert.equal(r.changed, true);
  assert.equal(r.fallbackUsed, true);
  assert.equal(r.text, '别把我的小挂件晃来晃去。');
  assert.ok(r.codes.includes(CODES.THIRD_PERSON));
  assert.ok(r.codes.includes(CODES.BODY_DESCRIPTION));
});

test('（没有回应） → 回退台词，不把元评论上屏', () => {
  const r = inspectSpeechShape('（没有回应）', { proactive: true, zone: 'mouth', seed: 0 });
  assert.equal(r.fallbackUsed, true);
  assert.equal(r.text, '唔，我话还没说完呢。');
  assert.ok(r.codes.includes(CODES.META_NO_SPEECH));
});

test('括号动作被剥离，正文保留', () => {
  const r = inspectSpeechShape('（偏过头）别碰那里。', { proactive: true, zone: 'neck', seed: 0 });
  assert.equal(r.changed, true);
  assert.equal(r.text, '别碰那里。');
  assert.equal(r.fallbackUsed, false);
  assert.ok(r.codes.includes(CODES.STAGE_DIRECTION));
});

test('引号台词从描写外壳里抽出来', () => {
  const r = inspectSpeechShape('耳根一热，她轻声说：「别扯我头发呀。」', {
    proactive: true, zone: 'front_hair', seed: 0,
  });
  assert.equal(r.text, '别扯我头发呀。');
  assert.equal(r.fallbackUsed, false);
});

test('照抄接地措辞 → 回退', () => {
  const r = inspectSpeechShape('布偶被拨得晃了晃，软软地撞回来。', {
    proactive: true, zone: 'plush', seed: 0,
  });
  assert.equal(r.fallbackUsed, true);
  assert.ok(r.codes.includes(CODES.GROUNDING_ECHO));
});

test('正常第一人称口语放行', () => {
  const r = inspectSpeechShape('嗯，你又在拨我刘海了？', { proactive: true, zone: 'front_hair', seed: 0 });
  assert.equal(r.changed, false);
  assert.equal(r.text, '嗯，你又在拨我刘海了？');
});

test('静默哨兵与空文本不处理', () => {
  assert.equal(inspectSpeechShape('<<ORB_MUTE>>', { proactive: true }).changed, false);
  assert.equal(inspectSpeechShape('', { proactive: true }).changed, false);
});

test('快照只统计不记正文', () => {
  const g = createSpeechShapeGuard();
  g.check('耳根一热，她没躲。', { proactive: true, zone: 'body', seed: 0 });
  g.check('你好', { proactive: true });
  const s = g.snapshot();
  assert.equal(s.inspected, 2);
  assert.equal(s.changed, 1);
  assert.equal(s.fallbackUsed, 1);
  assert.ok(!JSON.stringify(s).includes('耳根'));
});
