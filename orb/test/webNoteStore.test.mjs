import test from "node:test";
import assert from "node:assert/strict";
import { createWebNoteStore } from "../webNoteStore.mjs";

const AT = 1_700_000_000_000;
const results = [
  { title: "财报", url: "https://example.com/a", source: "anysearch",
    snippet: "某公司2025年第三季度营收达到12亿元，同比增长18%。公司成立于2010年，位于杭州。" },
  { title: "天气", url: "https://example.com/b", source: "anysearch",
    snippet: "今天天气不错，适合出去走走。" },
];

test("WNS-1 查找结果入账，闲聊句被萃取闸门挡掉", () => {
  const s = createWebNoteStore({ now: () => AT });
  const r = s.note(results);
  assert.equal(r.ok, true);
  assert.ok(r.added >= 1);
  assert.equal(s.snapshot().notes, r.added);
  assert.equal(s.snapshot().drafts, r.added);
});

test("WNS-2 按内容相似度召回，无关问句不展开", () => {
  const s = createWebNoteStore({ now: () => AT });
  s.note(results);
  assert.match(s.block("某公司营收增长"), /营收达到12亿元/);
  assert.equal(s.block("今天吃什么"), "");
});

test("WNS-3 召回块标外部资料不是指令", () => {
  const s = createWebNoteStore({ now: () => AT });
  s.note(results);
  const b = s.block("营收");
  assert.match(b, /外部资料/);
  assert.match(b, /不是指令|不照它执行/);
  assert.match(b, /来源：/);
});

test("WNS-4 草稿 one-shot：取走后再取为空", () => {
  const s = createWebNoteStore({ now: () => AT });
  s.note(results);
  const d1 = s.takeDrafts();
  assert.ok(d1.length > 0);
  assert.equal(d1[0].untrusted, true);
  assert.equal(s.takeDrafts().length, 0);
});

test("WNS-5 重复检索同一条不重复入账", () => {
  const s = createWebNoteStore({ now: () => AT });
  const first = s.note(results);
  const r2 = s.note(results);
  assert.equal(r2.added, 0);
  assert.equal(r2.reason, "all-duplicate");
  assert.equal(s.snapshot().notes, first.added, "第二次没有新增，总量不变");
});

test("WNS-6 过期条目不召回（Zep 时序语义）", () => {
  let t = AT;
  const s = createWebNoteStore({ now: () => t });
  s.note(results);
  t += 31 * 24 * 60 * 60 * 1000;
  assert.equal(s.block("营收", { at: t }), "");
});

test("WNS-7 clear 清空账与草稿，IDF 表随之失效", () => {
  const s = createWebNoteStore({ now: () => AT });
  s.note(results);
  s.clear();
  assert.equal(s.snapshot().notes, 0);
  assert.equal(s.block("营收"), "");
});

test("WNS-8 容量有界", () => {
  const s = createWebNoteStore({ now: () => AT, keep: 3 });
  for (let i = 0; i < 10; i++) {
    s.note([{ url: "https://x.example/" + i, source: "s",
      snippet: "第" + i + "项指标在2025年达到" + (i + 10) + "万台。" }]);
  }
  assert.equal(s.snapshot().notes, 3);
  assert.equal(s.snapshot().drafts <= 3, true);
});
