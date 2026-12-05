import test from 'node:test';
import assert from 'node:assert/strict';
import { readRenderedPage, shouldFallback, BROWSER_READ_METHOD } from '../browserReadFallback.mjs';

const LONG = '这是一段足够长的正文内容用于通过最短长度校验'.repeat(4);

test('BRF-1 成功：只读方法下发，取回渲染后正文', async () => {
  let seen = null;
  const r = await readRenderedPage({
    command: async (method, params) => {
      seen = { method, params };
      return { ok: true, result: { ok: true, text: LONG, title: '测试页', url: 'https://example.com/p', truncated: false } };
    },
  });
  assert.equal(seen.method, 'dom.get_page_text');
  assert.deepEqual(seen.params, {});
  assert.equal(r.ok, true);
  assert.equal(r.text, LONG);
  assert.equal(r.title, '测试页');
  assert.equal(r.chars, LONG.length);
  assert.equal(r.source, 'browser-extension');
});

test('BRF-2 扩展离线 / 拒绝 → 如实降级，不抛异常', async () => {
  for (const reply of [
    { ok: false, error: { code: 'no-channel', message: '扩展不在线' } },
    { ok: true, result: { ok: false, reasonCode: 'tab-not-owned', message: '标签未接管' } },
    null,
  ]) {
    const r = await readRenderedPage({ command: async () => reply });
    assert.equal(r.ok, false);
    assert.ok(r.reason);
  }
});

test('BRF-3 无正文 / 正文过短 → 降级且带 chars，交给上层退 Jina', async () => {
  const empty = await readRenderedPage({ command: async () => ({ ok: true, result: { ok: true, text: '   ' } }) });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty-text');

  const short = await readRenderedPage({ command: async () => ({ ok: true, result: { ok: true, text: '太短' } }) });
  assert.equal(short.ok, false);
  assert.equal(short.reason, 'text-too-short');
  assert.equal(typeof short.chars, 'number');
});

test('BRF-4 超长正文被夹到 maxChars 且标 truncated', async () => {
  const r = await readRenderedPage({
    command: async () => ({ ok: true, result: { ok: true, text: LONG.repeat(50) } }),
    maxChars: 100,
  });
  assert.equal(r.ok, true);
  assert.equal(r.chars, 100);
  assert.equal(r.truncated, true);
});

test('BRF-5 命令器抛异常 → 降级不冒泡', async () => {
  const r = await readRenderedPage({ command: async () => { throw new Error('boom'); } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'command-failed');
});

test('BRF-6 缺命令器 → no-commander', async () => {
  const r = await readRenderedPage({});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-commander');
});

test('BRF-7 只对「正文抓不到」类降级，安全类不放行', () => {
  assert.equal(shouldFallback('没抓到正文（可能是纯 JS 页面或需要登录）'), true);
  assert.equal(shouldFallback('抓取失败：timeout'), false);
  assert.equal(shouldFallback('只支持 http(s) 网址'), false);
  assert.equal(shouldFallback('内网 / 本机地址禁止抓取'), false);
  assert.equal(shouldFallback('网页返回 HTTP 403'), false);
});

test('BRF-8 只发只读方法，绝不发写方法', () => {
  assert.equal(BROWSER_READ_METHOD, 'dom.get_page_text');
  assert.doesNotMatch(BROWSER_READ_METHOD, /goto|open|click|type|scroll/);
});
