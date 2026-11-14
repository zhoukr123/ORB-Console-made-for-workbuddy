import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createScreenPercept, KEEP, MAX_CHARS, BLOCK_MAX_CHARS, BUDGET, HEADER, DENY,
} from '../screenPercept.mjs';

const mk = (granted = true, extra = {}) => createScreenPercept({
  granted: () => granted, now: () => 1_700_000_000_000, ...extra,
});

const note = (p, text, over = {}) => p.note({
  text, score: 120, reason: 'sudden', at: 1_700_000_000_000, ...over,
});

/* SP-1 授权是硬前置：未授权时连描述都不收。 */
test('SP-1 未授权一律 no-grant，且不写进环形', () => {
  const p = mk(false);
  const r = note(p, '编辑器里打开着一个文件');
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_GRANT);
  assert.equal(p.snapshot().kept, 0);
  assert.equal(p.block(), '');
});

/* SP-2 只收三种来源：still 不进描述（「画面没变」对对话没有增量，白花钱）。 */
test('SP-2 只接收 sudden / motion / first，still 与未知原因拒绝', () => {
  const p = mk(true);
  for (const bad of ['still', 'unknown', '']) {
    const r = note(p, '一个画面', { reason: bad });
    assert.equal(r.ok, false, bad);
    assert.equal(r.code, DENY.BAD_REASON);
  }
  /* 放行时必须错开最小间隔，否则测的是预算而不是来源白名单。 */
  const ok = ['sudden', 'motion', 'first'];
  ok.forEach((reason, i) => {
    const r = note(p, '画面 ' + reason, { reason, at: 1_700_000_000_000 + i * (BUDGET.MIN_GAP_MS + 1) });
    assert.equal(r.ok, true, reason);
  });
  assert.equal(p.snapshot().noted, 3);
});

/* SP-3 空描述拒收，超长截断。 */
test('SP-3 空描述拒收；超长截断到 MAX_CHARS 并标记', () => {
  const p = mk(true);
  assert.equal(note(p, '   ').code, DENY.EMPTY);
  const long = '字'.repeat(MAX_CHARS + 120);
  const r = note(p, long);
  assert.equal(r.ok, true);
  assert.equal(r.entry.text.length, MAX_CHARS);
  assert.equal(r.entry.truncated, true);
});

/* SP-4 与上一条同文 = 模型复述，不记、不占预算。 */
test('SP-4 同文重复拒收，标记 duplicateOf', () => {
  const p = mk(true);
  const a = note(p, '同一个画面');
  assert.equal(a.ok, true);
  const b = note(p, '同一个画面', { at: 1_700_000_000_000 + 60_000 });
  assert.equal(b.ok, false);
  assert.equal(b.code, DENY.DUPLICATE);
  assert.equal(b.duplicateOf, a.entry.seq);
  assert.equal(p.snapshot().kept, 1);
});

/* SP-5 预算：最小间隔 12s，窗口 10 分钟 8 条。超了不排队。 */
test('SP-5 预算双闸：最小间隔与窗口容量都会 throttled', () => {
  const p = mk(true);
  const t0 = 1_700_000_000_000;
  assert.equal(note(p, '第1条', { at: t0 }).ok, true);
  const early = note(p, '第2条', { at: t0 + BUDGET.MIN_GAP_MS - 1 });
  assert.equal(early.code, DENY.THROTTLED);
  assert.ok(early.waitMs > 0);
  /* 卡着最小间隔连发到窗口上限。 */
  let ok = 1;
  for (let i = 1; i < BUDGET.WINDOW_MAX + 3; i += 1) {
    const r = note(p, '第' + (i + 1) + '条', { at: t0 + i * (BUDGET.MIN_GAP_MS + 1) });
    if (r.ok) ok += 1; else assert.equal(r.code, DENY.THROTTLED);
  }
  assert.equal(ok, BUDGET.WINDOW_MAX, '窗口内应恰好放行 ' + BUDGET.WINDOW_MAX + ' 条');
  assert.equal(p.snapshot().budgetUsed, BUDGET.WINDOW_MAX);
});

/* SP-6 环形满了丢最旧，不拒绝 —— 描述不是链，丢了不断任何东西。 */
test('SP-6 环形满 ' + KEEP + ' 条后丢最旧，dropped 计数', () => {
  const p = mk(true);
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < KEEP + 3; i += 1) {
    /* 每次跳过一个完整窗口，绕开预算闸，只测环形。 */
    note(p, '画面 ' + i, { at: t0 + i * (BUDGET.WINDOW_MS + 1) });
  }
  const s = p.snapshot();
  assert.equal(s.kept, KEEP);
  assert.equal(s.dropped, 3);
  assert.equal(p.recent(KEEP)[KEEP - 1].text, '画面 ' + (KEEP + 2));
});

/* SP-7 注入块：带 HEADER、脚注、时间前缀，且不超过 BLOCK_MAX_CHARS。 */
test('SP-7 block 带固定头尾与时间前缀，总长受限，条目前缀不会被记忆计数误算', () => {
  const p = mk(true);
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 6; i += 1) {
    note(p, '画面描述第 ' + i + ' 条，内容长短适中，用于测试注入块。',
      { at: t0 + i * (BUDGET.MIN_GAP_MS + 1) });
  }
  const b = p.block();
  assert.ok(b.startsWith(HEADER));
  assert.ok(b.includes('观察不是回忆') || b.includes('不可以说「我记得」'));
  assert.ok(/^- \d{2}:\d{2}:\d{2}（变化 \d+，/m.test(b), '条目必须有时间与变化分');
  assert.ok(b.length <= BLOCK_MAX_CHARS + HEADER.length + 200);
  /* 记忆条目的前缀是「- （」，描述的前缀是「- HH:MM:SS（」，两者不能撞。 */
  const memoryLike = b.split('\n').filter((l) => l.startsWith('- （'));
  assert.equal(memoryLike.length, 0);
});

/* SP-8 关掉即清空：clear 之后 block 为空，预算也归零。 */
test('SP-8 clear 清空描述与预算，快照归零', () => {
  const p = mk(true);
  note(p, '一条描述');
  assert.equal(p.block() === '', false);
  const r = p.clear('screen-off');
  assert.equal(r.ok, true);
  assert.equal(r.cleared, 1);
  assert.equal(p.block(), '');
  const s = p.snapshot();
  assert.equal(s.kept, 0);
  assert.equal(s.budgetUsed, 0);
});

/* SP-9 宿主回调只拿结构化事实，不重复拿到描述正文。 */
test('SP-9 onNote 只回时间 / 变化分 / 来源，不含正文', () => {
  let got = null;
  const p = mk(true, { onNote: (x) => { got = x; } });
  note(p, 'SHOULD_NOT_LEAK_9527');
  assert.ok(got);
  assert.equal(got.score, 120);
  assert.equal(got.reason, 'sudden');
  assert.equal(JSON.stringify(got).includes('SHOULD_NOT_LEAK_9527'), false);
});

/* SP-10 快照如实声明「没存图」：界面据此才有资格说「在看」而不是「在录」。 */
test('SP-10 快照明写不落盘、不存图、来源是描述', () => {
  const p = mk(true);
  note(p, '一条描述');
  const s = p.snapshot();
  assert.equal(s.imagesStored, 0);
  assert.equal(s.textsStored, 0);
  assert.equal(s.persistent, false);
  assert.equal(s.source, 'vision-description');
});
