/* 生活痕迹层单测：证明痕迹只由真实事件累积、可核对、不伪造、不落盘。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLifeTraces, KIND, SOURCE, DENY, GENESIS, MAX_ENTRIES } from '../lifeTraces.mjs';

test('LT-1 空账本链完整，明确标注不落盘 / 无照片 / 无叙述', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  const s = t.snapshot();
  assert.equal(s.count, 0);
  assert.equal(s.chainOk, true);
  assert.equal(s.head, GENESIS);
  assert.equal(s.persistent, false);
  assert.equal(s.sessionBound, true);
  assert.equal(s.writes, 0);
  assert.equal(s.photos, false);
  assert.equal(s.location, false);
  assert.equal(s.narrative, false);
  assert.equal(s.generatedText, false);
});

test('LT-2 追加真实事件形成 sha256 链，逐条可核对', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  const a = t.append(KIND.MODE, { source: SOURCE.HOST, ref: 'assistant-to-companion' });
  const b = t.append(KIND.CHAT, { source: SOURCE.HOST, ref: 'turn-1' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.digest !== a.digest, true);
  assert.equal(t.verify().ok, true);
  assert.equal(t.verify().checked, 2);
  assert.equal(t.snapshot().head, b.digest);
  const last = t.recent(1)[0];
  assert.equal(last.prev, a.digest);
  assert.equal(last.seq, 2);
  assert.equal(last.kind, KIND.CHAT);
  assert.equal(last.ref, 'turn-1');
});

test('LT-3 条目被冻结，append-only 不可就地篡改', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  t.append(KIND.CHAT, { ref: 'turn-1' });
  const row = t.recent(1)[0];
  assert.equal(Object.isFrozen(row), true);
  assert.throws(() => { row.ref = 'turn-999'; }, TypeError);
  assert.equal(row.ref, 'turn-1');
  assert.equal(t.verify().ok, true);
});

test('LT-4 自由文本一律忽略并计数，绝不入库', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  t.append(KIND.CHAT, { ref: 'turn-1', text: 'PRIVATE_USER_TEXT_5566', narrative: '她今天去了公园' });
  const s = t.snapshot();
  assert.equal(s.ignoredFields, 2);
  assert.equal(JSON.stringify(s).includes('PRIVATE_USER_TEXT_5566'), false);
  assert.equal(JSON.stringify(s).includes('公园'), false);
  assert.equal(t.recent(1)[0].text, undefined);
});

test('LT-5 未知 kind / source / 危险 ref 一律 fail-closed', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  assert.equal(t.append('photo.generated', { ref: 'x' }).code, DENY.BAD_KIND);
  assert.equal(t.append(KIND.CHAT, { source: 'model', ref: 'x' }).code, DENY.BAD_SOURCE);
  assert.equal(t.append(KIND.CHAT, { ref: 'C:/Users/secret/notes.txt' }).code, DENY.BAD_REF);
  assert.equal(t.append(KIND.CHAT, { ref: 'a'.repeat(65) }).code, DENY.BAD_REF);
  assert.equal(t.snapshot().count, 0);
  assert.equal(t.snapshot().rejected, 4);
});

test('LT-6 事件源按 kind 分桶计数，recent 有上限', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  for (let i = 1; i <= 12; i += 1) t.append(KIND.CHAT, { ref: 'turn-' + i });
  t.append(KIND.IDLE, { source: SOURCE.TIMER, ref: 'digest-1' });
  const s = t.snapshot();
  assert.equal(s.kinds[KIND.CHAT], 12);
  assert.equal(s.kinds[KIND.IDLE], 1);
  assert.equal(s.recent.length, 5);
  assert.equal(t.recent(100).length <= 20, true);
});

test('LT-7 容量上限拒绝而非裁剪（裁剪会断链）', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  for (let i = 0; i < MAX_ENTRIES; i += 1) t.append(KIND.MARK, { ref: 'm-' + i });
  assert.equal(t.snapshot().count, MAX_ENTRIES);
  assert.equal(t.append(KIND.MARK, { ref: 'overflow' }).code, DENY.FULL);
  assert.equal(t.verify().ok, true);
});

test('LT-8 零模型调用 / 零外发 / 零写盘', () => {
  const t = createLifeTraces({ clock: () => 1000 });
  t.append(KIND.LTRR, { source: SOURCE.TIMER, ref: 'probe-1' });
  const s = t.snapshot();
  assert.equal(s.modelCalls, 0);
  assert.equal(s.outbound, 0);
  assert.equal(s.writes, 0);
});
