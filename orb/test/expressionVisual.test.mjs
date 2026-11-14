/* 不发声具身层单测：画面槽位在场，但绝不触发下载、绝不出声。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createExpressionMap, EVENT, VISUAL_IDS } from '../expressionMap.mjs';

test('EV-1 每个结构事件都有内建静态画面槽位白名单', () => {
  const m = createExpressionMap();
  /* 6 个结构事件 + 5 个 ambient 主动开口事件（time.tick / period-change /
     idle-long / mood-shift / return，2026-11-13 补齐，否则主动开口无模板文本）。 */
  assert.equal(VISUAL_IDS.length, 11);
  for (const ev of Object.values(EVENT)) {
    const r = m.map(ev, { allowed: true });
    assert.equal(r.ok, true);
    assert.ok(VISUAL_IDS.includes(r.visual), ev + ' 缺 visual');
    assert.equal(r.noSound, true);
    assert.equal(r.downloadAttempts, 0);
  }
});

test('EV-2 素材失败时画面槽位与姿态一起降级为文本，不出声不下载', () => {
  const m = createExpressionMap();
  m.markAssetFailed('done');
  const r = m.map(EVENT.TASK_DONE, { allowed: true });
  assert.equal(r.degraded, true);
  assert.equal(r.gesture, null);
  assert.equal(r.visual, null);
  assert.equal(r.bubble, '这一步完成了。');
  assert.equal(r.noSound, true);
  assert.equal(r.downloadAttempts, 0);
  assert.equal(m.stats().downloadAttempts, 0);
});

test('EV-3 未知事件仍 fail-closed，且不接受外部素材地址', () => {
  const m = createExpressionMap();
  const r = m.map('https://evil.example/a.png', { allowed: true });
  assert.equal(r.ok, false);
  assert.equal(r.gesture, null);
  assert.equal(r.visual, undefined);
  const s = m.stats();
  assert.equal(s.noSound, true);
  assert.equal(s.downloadAttempts, 0);
  assert.equal(s.visualIds.length, 11);
});
