import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import {
  isPng, applyChromaKey, guessKeyColor, DEFAULT_KEY_COLOR,
  DEFAULT_TOLERANCE, DEFAULT_FEATHER, MAX_PIXELS,
} from '../chromaKey.mjs';

function makePng(w, h, paint) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const p = paint(x, y) || {};
      png.data[i] = p.r ?? 0;
      png.data[i + 1] = p.g ?? 0;
      png.data[i + 2] = p.b ?? 0;
      png.data[i + 3] = p.a ?? 255;
    }
  }
  return PNG.sync.write(png);
}

function decode(buf) { return PNG.sync.read(buf); }
function alphaAt(png, x, y) { return png.data[(y * png.width + x) * 4 + 3]; }

test('CK-01 默认常量合理', () => {
  assert.deepEqual(DEFAULT_KEY_COLOR, { r: 0, g: 0, b: 0 });
  assert.ok(DEFAULT_TOLERANCE > 0 && DEFAULT_TOLERANCE < 64);
  assert.ok(DEFAULT_FEATHER > 0 && DEFAULT_FEATHER < 64);
  assert.ok(MAX_PIXELS >= 1024 * 1024);
});

test('CK-02 isPng 只认真 PNG 魔数', () => {
  assert.equal(isPng(makePng(2, 2, () => ({}))), true);
  assert.equal(isPng(Buffer.from('not png at all')), false);
  assert.equal(isPng(null), false);
  assert.equal(isPng(Buffer.alloc(2)), false);
});

test('CK-03 纯黑背景被抠掉，前景保留', () => {
  const buf = makePng(4, 2, (x) => (x < 2 ? { r: 0, g: 0, b: 0 } : { r: 200, g: 100, b: 50 }));
  const r = applyChromaKey(buf);
  assert.equal(r.ok, true);
  const out = decode(r.buffer);
  assert.equal(alphaAt(out, 0, 0), 0);
  assert.equal(alphaAt(out, 1, 0), 0);
  assert.equal(alphaAt(out, 2, 0), 255);
  assert.equal(alphaAt(out, 3, 0), 255);
  assert.equal(r.stats.keyed, 4);
  assert.equal(r.stats.kept, 4);
});

test('CK-04 自定义底色（绿幕）', () => {
  const buf = makePng(2, 1, (x) => (x === 0 ? { r: 0, g: 255, b: 0 } : { r: 240, g: 30, b: 20 }));
  const r = applyChromaKey(buf, { color: { r: 0, g: 255, b: 0 }, tolerance: 20, feather: 0 });
  const out = decode(r.buffer);
  assert.equal(alphaAt(out, 0, 0), 0);
  assert.equal(alphaAt(out, 1, 0), 255);
});

test('CK-05 容差边界：阈值内全透明，阈值外保留', () => {
  const buf = makePng(3, 1, (x) => [
    { r: 10, g: 0, b: 0 },
    { r: 20, g: 0, b: 0 },
    { r: 60, g: 0, b: 0 },
  ][x]);
  const r = applyChromaKey(buf, { tolerance: 15, feather: 0 });
  const out = decode(r.buffer);
  assert.equal(alphaAt(out, 0, 0), 0);
  assert.equal(alphaAt(out, 1, 0), 255);
  assert.equal(alphaAt(out, 2, 0), 255);
});

test('CK-06 羽化带产生中间 alpha', () => {
  const buf = makePng(1, 1, () => ({ r: 30, g: 0, b: 0 }));
  const r = applyChromaKey(buf, { tolerance: 20, feather: 20 });
  const out = decode(r.buffer);
  const a = alphaAt(out, 0, 0);
  assert.ok(a > 0 && a < 255, 'alpha 应在羽化区间：' + a);
});

test('CK-07 已是透明的像素不被改写', () => {
  const buf = makePng(1, 1, () => ({ r: 0, g: 0, b: 0, a: 0 }));
  const r = applyChromaKey(buf);
  assert.equal(alphaAt(decode(r.buffer), 0, 0), 0);
  assert.equal(r.stats.kept, 1);
});

test('CK-08 enabled:false 原样返回同一个 buffer', () => {
  const buf = makePng(1, 1, () => ({}));
  const r = applyChromaKey(buf, { enabled: false });
  assert.equal(r.ok, true);
  assert.equal(r.buffer, buf);
  assert.equal(r.stats.skipped, true);
});

test('CK-09 非法输入安全失败，不抛', () => {
  assert.equal(applyChromaKey(Buffer.from('junk')).ok, false);
  assert.equal(applyChromaKey(null).ok, false);
  const badPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)]);
  assert.equal(applyChromaKey(badPng).ok, false);
});

test('CK-10 guessKeyColor 取四角多数色', () => {
  const buf = makePng(6, 6, (x, y) => {
    const corner = (x < 2 && y < 2) || (x >= 4 && y < 2);
    return corner ? { r: 12, g: 34, b: 56 } : { r: 200, g: 200, b: 200 };
  });
  assert.deepEqual(guessKeyColor(buf), { r: 12, g: 34, b: 56 });
});

test('CK-11 guessKeyColor 非法输入返回 null', () => {
  assert.equal(guessKeyColor(Buffer.from('x')), null);
  assert.equal(guessKeyColor(null), null);
});

test('CK-12 色键后 PNG 仍可被下游解码并转 data URL', () => {
  const buf = makePng(3, 1, (x) => (x === 1 ? { r: 255, g: 0, b: 0 } : {}));
  const r = applyChromaKey(buf);
  const url = 'data:image/png;base64,' + r.buffer.toString('base64');
  assert.match(url, /^data:image\/png;base64,/);
  const out = decode(Buffer.from(url.split(',')[1], 'base64'));
  assert.equal(out.width, 3);
  assert.equal(alphaAt(out, 1, 0), 255);
});
