import test from "node:test";
import assert from "node:assert/strict";
import { createWebReadRetry, normalizeUrl } from "../webReadRetry.mjs";

function clock() {
  let t = 1_700_000_000_000;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test("WRR-1 登记返回 token，同会话同 URL 只留最新一条", () => {
  const c = clock();
  const m = createWebReadRetry({ now: c.now });
  const a = m.register({ url: "https://example.com/a#x", sessionId: "s1" });
  assert.equal(a.ok, true);
  assert.match(a.token, /^wrr-/);
  c.advance(10);
  const b = m.register({ url: "https://example.com/a", sessionId: "s1" });
  assert.equal(b.ok, true);
  assert.notEqual(b.token, a.token);
  assert.equal(m.stats().intents, 1, "同会话同 URL 去重");
  assert.equal(m.findForUrl("https://example.com/a", "s1").token, b.token);
});

test("WRR-2 跨会话不命中", () => {
  const m = createWebReadRetry({ now: () => 1_700_000_000_000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1" });
  assert.equal(m.findForUrl("https://example.com/p", "s2"), null);
  assert.equal(m.findForUrl("https://example.com/p", "s1").token, r.token);
});

test("WRR-3 complete 接受已净化 data，重读后意图即时作废", () => {
  const m = createWebReadRetry({ now: () => 1_700_000_000_000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1", host: "example.com" });
  const done = m.complete(r.token, {
    title: "渲染后标题",
    data: "[数据]\n正文内容足够长，来自浏览器渲染后的 DOM。\n[/数据]",
    chars: 30,
  });
  assert.equal(done.ok, true);
  assert.equal(m.findForUrl("https://example.com/p", "s1"), null, "意图一次性");
  const got = m.consumeForSession("s1");
  assert.equal(got.token, r.token);
  assert.match(got.data, /正文内容足够长/);
  assert.equal(got.title, "渲染后标题");
});

test("WRR-4 consume 一次即清，不重复注入", () => {
  const m = createWebReadRetry({ now: () => 1_700_000_000_000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1" });
  m.complete(r.token, { data: "x".repeat(50) });
  assert.ok(m.consumeForSession("s1"));
  assert.equal(m.consumeForSession("s1"), null);
});

test("WRR-5 空 data 拒绝登记结果，不编造正文", () => {
  const m = createWebReadRetry({ now: () => 1_700_000_000_000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1" });
  assert.equal(m.complete(r.token, { data: "   " }).reason, "empty-data");
  assert.equal(m.complete(r.token, {}).reason, "empty-data");
  assert.equal(m.consumeForSession("s1"), null);
});

test("WRR-6 TTL 到期后意图与结果都失效", () => {
  const c = clock();
  const m = createWebReadRetry({ now: c.now, ttlMs: 1000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1" });
  c.advance(1001);
  assert.equal(m.findForUrl("https://example.com/p", "s1"), null);
  assert.equal(m.complete(r.token, { data: "x".repeat(50) }).reason, "intent-expired");
});

test("WRR-7 cancel 可显式作废未完成的待读", () => {
  const m = createWebReadRetry({ now: () => 1_700_000_000_000 });
  const r = m.register({ url: "https://example.com/p", sessionId: "s1" });
  assert.equal(m.cancel(r.token).ok, true);
  assert.equal(m.findForUrl("https://example.com/p", "s1"), null);
});

test("WRR-8 normalizeUrl 忽略 hash / 尾斜杠 / host 大小写", () => {
  assert.equal(normalizeUrl("https://Example.COM/a/#frag"), "example.com/a");
  assert.equal(normalizeUrl("https://example.com/a"), "example.com/a");
  assert.equal(normalizeUrl(""), "");
});

test("WRR-9 容量有界，最多保留 200 条待读", () => {
  const c = clock();
  const m = createWebReadRetry({ now: c.now });
  for (let i = 0; i < 230; i++) {
    c.advance(1);
    m.register({ url: "https://example.com/" + i, sessionId: "s" + i });
  }
  assert.equal(m.stats().intents, 200);
});
