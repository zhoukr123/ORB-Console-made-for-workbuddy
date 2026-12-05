import test from "node:test";
import assert from "node:assert/strict";
import { harvestNotes, isStale } from "../webNoteHarvest.mjs";

const AT = 1_700_000_000_000;
const results = [
  { title: "某公司发布财报", url: "https://example.com/a", source: "anysearch",
    snippet: "某公司于2025年发布第三季度财报，营收达到12亿元，同比增长18%。公司成立于2010年，位于杭州。" },
  { title: "天气", url: "https://example.com/b", source: "anysearch",
    snippet: "今天天气不错，适合出去走走。不知道明天会不会下雨呢。" },
];

test("WNH-1 只抽含事实特征的句子，闲聊句不进要点", () => {
  const h = harvestNotes(results, { at: AT });
  assert.equal(h.ok, true);
  assert.ok(h.notes.length >= 1 && h.notes.length <= 3);
  for (const n of h.notes) {
    assert.match(n.text, /\d|成立|营收|位于/);
    assert.ok(!/天气不错|出去走走/.test(n.text));
  }
});

test("WNH-2 证据与结论分离：evidence 带不可信标记，note 带来源与时间", () => {
  const h = harvestNotes(results, { at: AT });
  assert.ok(h.evidence.length >= 1);
  assert.equal(h.evidence[0].untrusted, true);
  assert.equal(h.evidence[0].kind, "evidence");
  for (const n of h.notes) {
    assert.equal(n.untrusted, true);
    assert.equal(n.asOf, AT);
    assert.equal(n.source, "anysearch");
    assert.equal(n.url, "https://example.com/a");
    assert.ok(n.staleAfter > 0);
    assert.equal(n.kind, "web-note");
  }
});

test("WNH-3 无事实句时如实返回 no-fact-sentence，不编造", () => {
  const h = harvestNotes([{ title: "闲聊", url: "https://x.example", snippet: "你好呀，今天真开心。" }], { at: AT });
  assert.equal(h.ok, false);
  assert.equal(h.reason, "no-fact-sentence");
  assert.equal(h.notes.length, 0);
});

test("WNH-4 去重：同句跨结果只留一条", () => {
  const dup = [
    { url: "https://a.example", snippet: "某产品在2025年销量达到100万台。" },
    { url: "https://b.example", snippet: "某产品在2025年销量达到100万台。" },
  ];
  const h = harvestNotes(dup, { at: AT });
  assert.equal(h.notes.length, 1);
});

test("WNH-5 maxNotes 上限生效", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    url: "https://x.example/" + i,
    snippet: "第" + i + "项产品在2025年销量达到" + (i + 1) + "万台，增长明显。",
  }));
  const h = harvestNotes(many, { at: AT, maxNotes: 3 });
  assert.equal(h.notes.length, 3);
});

test("WNH-6 长句截断并标省略，不整段倾倒", () => {
  const long = "数据显示2025年营收达到12亿元" + "，同比增长很多".repeat(40) + "。";
  const h = harvestNotes([{ url: "https://x.example", snippet: long }], { at: AT, maxChars: 100 });
  assert.equal(h.notes.length, 1);
  assert.ok(h.notes[0].text.length <= 102);
  assert.match(h.notes[0].text, /…$/);
});

test("WNH-7 isStale 按时序判定，过期事实不再当当前真", () => {
  const h = harvestNotes(results, { at: AT });
  const note = h.notes[0];
  assert.equal(isStale(note, AT + 1000), false);
  assert.equal(isStale(note, AT + note.staleAfter + 1), true);
  assert.equal(isStale({}, AT), true);
});

test("WNH-8 输入异常不抛，空结果返回空", () => {
  assert.equal(harvestNotes(null).ok, false);
  assert.equal(harvestNotes([]).notes.length, 0);
  assert.equal(harvestNotes([null, 3, "x"], { at: AT }).notes.length, 0);
});
