/* 检索结果内容抽检（讲义 P0-2，2026-11-17） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CODE, inspectText, inspectItem, filterResults, applyToResult,
} from '../contentQuality.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ORB, 'bridge.mjs'), 'utf8');
const l4 = fs.readFileSync(path.join(ORB, 'searchL4.mjs'), 'utf8');

test('CQ-1 正常中文/英文正文通过', () => {
  assert.equal(inspectText('杭州开发者沙龙上，讲师提到工作流仍然重要。').ok, true);
  assert.equal(inspectText('The workflow still matters for stable enterprise agents.').ok, true);
});

test('CQ-2 二进制乱码与解析失败字符被拒', () => {
  const bad = '\u0000\u0001\u0002\u0003\u0004\u0005\u0006\u0007\uFFFD\uFFFD\uFFFD\uFFFD';
  const r = inspectText(bad);
  assert.equal(r.ok, false);
  assert.equal(r.code, CODE);
  assert.ok(r.controlRatio > 0.05 || r.replacementRatio > 0.02);
});

test('CQ-3 短串不误报：空结果交给调用方按无结果处理', () => {
  assert.equal(inspectText('').ok, true);
  assert.equal(inspectText('ok').ok, true);
});

test('CQ-4 一条结果任一字段坏就整条坏', () => {
  const good = { title: '标题', url: 'https://a.example', snippet: '正常摘要内容', source: 'a.example' };
  assert.equal(inspectItem(good).ok, true);
  const bad = { ...good, snippet: '\u0000\uFFFD\u0001\u0002\u0003\u0004\u0005\u0006\u0007' };
  assert.equal(inspectItem(bad).ok, false);
});

test('CQ-5 整组抽检：有一条坏就整组不带入上下文', () => {
  const good = { title: '标题', snippet: '正常摘要内容' };
  const bad = { title: '标题', snippet: '\uFFFD\uFFFD\uFFFD\uFFFD\u0000\u0001\u0002\u0003\u0004' };
  const allGood = filterResults([good, good]);
  assert.equal(allGood.ok, true);
  assert.equal(allGood.results.length, 2);
  const mixed = filterResults([good, bad]);
  assert.equal(mixed.ok, false);
  assert.equal(mixed.code, CODE);
  assert.deepEqual(mixed.results, []);
  assert.equal(mixed.rejected[0].index, 1);
});

test('CQ-6 applyToResult 只改坏结果，成功结果原样返回', () => {
  const ok = { ok: true, results: [{ title: 'a', snippet: '正常摘要内容' }], reasonCode: '' };
  assert.equal(applyToResult(ok), ok);
  const bad = applyToResult({ ok: true, results: [{ title: 'a', snippet: '\uFFFD\uFFFD\u0000\u0001\u0002\u0003\u0004\u0005' }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.degraded, true);
  assert.equal(bad.reasonCode, CODE);
  assert.deepEqual(bad.results, []);
});

test('CQ-7 L4 契约声明 content-unreadable，桥在四个消费点接抽检', () => {
  assert.match(l4, /CONTENT_UNREADABLE: "content-unreadable"/);
  assert.match(bridge, /import \* as contentQuality from "\.\/contentQuality\.mjs"/);
  const n = (bridge.match(/contentQuality\.applyToL4\(/g) || []).length;
  assert.ok(n >= 4, `lookup/api.search/to-doc/to-clipboard 四处都要接，实得 ${n}`);
});
