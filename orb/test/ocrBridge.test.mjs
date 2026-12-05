/* /api/ocr 取词 OCR 的接线锁（静态断言）。
 * 锁住三件容易回退的事：
 *   1) 闸门是否按 dataUrl 区分「用户已框选的图」与「自己抓屏」；
 *   2) 闸门预读 body 后，处理器是否复用同一份（否则取词必拿到空 body）；
 *   3) OCR 输出是否标注 untrusted + 过 textGate 才给下游用。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('companionMode.mjs');

test('OCB-1 闸门仅放行带 dataUrl 的 OCR，无图抓屏仍走授权', () => {
  assert.match(
    cm,
    /path === '\/api\/ocr' && method === 'POST' && request\.ocrHasDataUrl === true/,
    'guardHttp 应按 ocrHasDataUrl 区分，不能整条放行（否则绕过 desktop.observe 抓屏）',
  );
});

test('OCB-2 桥预读 OCR body 并把判据传给闸门', () => {
  assert.match(bridge, /url\.pathname === "\/api\/ocr"[\s\S]{0,200}preReadOcrBody = await readBody\(req\)/,
    '闸门前应预读 /api/ocr 的 body');
  assert.match(bridge, /ocrHasDataUrl: !!\(preReadOcrBody && preReadOcrBody\.dataUrl\)/,
    '应把是否带图传给闸门');
});

test('OCB-3 处理器复用预读 body，不重复 readBody（防取词拿空 body）', () => {
  const from = bridge.indexOf('if (req.method === "POST" && url.pathname === "/api/ocr")');
  assert.ok(from > 0, '找不到 /api/ocr 处理器');
  const to = bridge.indexOf('/* 本地语音识别服务', from);
  assert.ok(to > from, '找不到处理器边界');
  const body = bridge.slice(from, to);
  assert.match(body, /const body = preReadOcrBody \|\| await readBody\(req\)/,
    '处理器必须复用闸门预读的那份 body；再读一次流只会拿到空对象');
  assert.match(body, /ocrPng\(png/, '端点应做本地 OCR');
  assert.match(body, /untrusted: true/, 'OCR 结果必须标注不可信');
  assert.match(body, /textGate\.guard\(String\(r\.text \|\| ""\), "ocr"\)/, 'OCR 文本必须过闸门才给下游');
});

test('OCB-4 翻译 / 纯规划端点在伙伴态放行', () => {
  for (const p of ['/api/translate', '/api/attach/plan', '/api/search/plan']) {
    assert.ok(
      cm.includes(`path === '${p}'`) || cm.includes(`'${p}'`),
      `guardHttp 应登记 ${p}`,
    );
  }
});
