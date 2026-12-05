/* 确定性纠错通道：明确纠错 → disputed 清单 → 召回降权 + 记不清提示（2026-12-01）。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORRECTION_RE, detectCorrection, planCorrection,
} from '../memoryCorrection.mjs';

const rows = () => [
  { id: 'm1', level: 'fact', text: '用户偏好简体中文回复', subjective: '用户一直用中文', isCurrent: true },
  { id: 'm2', level: 'fact', text: '今天天气不错', isCurrent: true },
  { id: 'old', level: 'fact', text: '用户偏好简体中文回复', superseded: true },
];

test('MC-1 只认明确纠错说法，含糊语气不误判', () => {
  assert.equal(detectCorrection('要不改成英文？').ok, false);
  const r = detectCorrection('你记错了，我偏好英文');
  assert.equal(r.ok, true);
  assert.equal(r.code, 'explicit-correction');
  assert.match(r.targetHint, /我偏好英文/);
  assert.match(CORRECTION_RE.source, /记错了/);
});

test('MC-2 按事实+理解匹配目标，旧版本不参与，桥侧只回清单不写盘', () => {
  const r = planCorrection('你记错了，我偏好英文', rows());
  assert.equal(r.ok, true);
  assert.equal(r.code, 'disputed');
  assert.equal(r.writes, 0);
  assert.equal(r.needsMemoryUpdate, true);
  assert.equal(r.disputed[0].id, 'm1');
  assert.ok(!r.disputed.some((x) => x.id === 'old'), '旧版本不标 disputed');
  assert.equal(r.hint, '记不太清了');
});

test('MC-3 识别了纠错但没目标也诚实返回 no-target', () => {
  const r = planCorrection('你记错了，火星是方的', rows());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'no-target');
  assert.deepEqual([...r.disputed], []);
  assert.equal(r.hint, '记不太清了');
});
