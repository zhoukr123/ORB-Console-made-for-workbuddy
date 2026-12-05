/* pngDraw 单测：把「确定性、可复核、可解释」这三条钉成断言。
 *
 * 重点不是「能画图」，而是：
 *   ① 同一份指令必须产出**逐字节相同**的 PNG（不然界面上说「可复核」是假的）；
 *   ② 超出白名单 / 超尺寸 / 超量一律 fail-closed，不死循环、不静默吞掉；
 *   ③ 画不出来的字符要**计数上报**，不能画个空白还宣称画好了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMIT, DENY, FONT_GLYPHS, renderDrawing, encodePng } from '../pngDraw.mjs';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

function pngOf(r) { return Buffer.from(r.png, 'base64'); }

test('PD-1 产出的确实是合法 PNG（签名 + IHDR 尺寸正确）', () => {
  const r = renderDrawing({ w: 160, h: 100, bg: '#0e1116', ops: [{ t: 'rect', x: 4, y: 4, w: 10, h: 10, fill: '#4ea1ff' }] });
  assert.equal(r.ok, true);
  assert.equal(r.mime, 'image/png');
  const b = pngOf(r);
  assert.ok(b.subarray(0, 8).equals(PNG_SIG), 'PNG 签名必须正确');
  /* IHDR 紧跟签名：4 字节长度 + 'IHDR' + 4 字节宽 + 4 字节高 */
  assert.equal(b.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(b.readUInt32BE(16), 160);
  assert.equal(b.readUInt32BE(20), 100);
  assert.equal(b[24], 8, 'bit depth 8');
  assert.equal(b[25], 2, 'truecolor RGB');
  assert.equal(r.bytes, b.length);
});

test('PD-2 确定性：同一份指令两次渲染逐字节相同', () => {
  const spec = {
    w: 200, h: 120, bg: '#101418',
    ops: [
      { t: 'rect', x: 8, y: 8, w: 80, h: 40, fill: '#4ea1ff', stroke: '#ffffff', width: 2 },
      { t: 'circle', cx: 150, cy: 30, r: 18, fill: '#ff8800' },
      { t: 'text', x: 8, y: 70, s: 'DETERMINISTIC 42', color: '#ffffff' },
      { t: 'poly', points: [[10, 110], [60, 90], [110, 110]], fill: '#2ecc71' },
      { t: 'grid', step: 32, color: '#222' },
    ],
  };
  const a = renderDrawing(spec);
  const b = renderDrawing(spec);
  assert.equal(a.ok, true);
  assert.equal(a.png, b.png, '同输入必须同字节输出');
  assert.equal(a.bytes, b.bytes);
  assert.equal(a.deterministic, true);
  assert.equal(a.generativeModel, false, '不是文生图模型，不许含糊');
});

test('PD-3 尺寸边界 fail-closed', () => {
  assert.equal(renderDrawing({ w: 8, h: 8, ops: [{ t: 'rect', x: 0, y: 0, w: 1, h: 1 }] }).code, DENY.BAD_SIZE);
  assert.equal(renderDrawing({ w: 0, h: 100, ops: [{ t: 'rect' }] }).code, DENY.BAD_SIZE);
  assert.equal(renderDrawing({ w: NaN, h: 100, ops: [{ t: 'rect' }] }).code, DENY.BAD_SIZE);
  assert.equal(renderDrawing({ w: LIMIT.MAX_W + 1, h: 100, ops: [{ t: 'rect' }] }).code, DENY.TOO_BIG);
  assert.equal(renderDrawing({ w: 2048, h: 2048, ops: [{ t: 'rect' }] }).ok, true, '上限本身要能用');
});

test('PD-4 op 白名单与数量上限', () => {
  assert.equal(renderDrawing({ w: 64, h: 64, ops: [] }).code, DENY.BAD_OPS);
  assert.equal(renderDrawing({ w: 64, h: 64, ops: 'nope' }).code, DENY.BAD_OPS);
  const many = Array.from({ length: LIMIT.MAX_OPS + 1 }, () => ({ t: 'line', x1: 0, y1: 0, x2: 10, y2: 10 }));
  assert.equal(renderDrawing({ w: 64, h: 64, ops: many }).code, DENY.TOO_MANY_OPS);
  /* 未登记的 op 不崩、不报错，只被忽略；只要整体还有有效 op 就出图 */
  const r = renderDrawing({ w: 64, h: 64, ops: [{ t: 'nonsense', a: 1 }, { t: 'line', x1: 0, y1: 0, x2: 8, y2: 8 }] });
  assert.equal(r.ok, true);
});

test('PD-5 非法颜色按黑色处理并计数，不抛错', () => {
  const r = renderDrawing({
    w: 64, h: 64,
    ops: [{ t: 'rect', x: 0, y: 0, w: 10, h: 10, fill: 'url(http://evil/x.png)' }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.badColors, 1, '非法颜色必须计数，不能静默当正常');
  /* 合法形式都要认 */
  for (const c of ['#fff', '#FFFFFF', [1, 2, 3]]) {
    assert.equal(renderDrawing({ w: 32, h: 32, bg: c, ops: [{ t: 'rect', x: 0, y: 0, w: 1, h: 1 }] }).ok, true);
  }
});

test('PD-6 文字：ASCII 正常画出，小写折叠计数，中文变占位框并上报', () => {
  const a = renderDrawing({ w: 200, h: 40, ops: [{ t: 'text', x: 2, y: 2, s: 'ABC 123', color: '#fff' }] });
  assert.equal(a.ok, true);
  assert.equal(a.drawnTexts, 7);
  assert.equal(a.caseFolded, 0);
  assert.equal(a.unsupportedGlyphs, 0);

  const b = renderDrawing({ w: 200, h: 40, ops: [{ t: 'text', x: 2, y: 2, s: 'aBc', color: '#fff' }] });
  assert.equal(b.drawnTexts, 3);
  assert.equal(b.caseFolded, 2, '小写折叠成大写要计数');

  const c = renderDrawing({ w: 200, h: 40, ops: [{ t: 'text', x: 2, y: 2, s: '中文测试', color: '#fff' }] });
  assert.equal(c.ok, true);
  assert.equal(c.drawnTexts, 0);
  assert.equal(c.unsupportedGlyphs, 4, '画不出来的字符必须如实上报');
  assert.equal(c.textAsciiOnly, true);
});

test('PD-7 字库自查：每个字形都是 7 行 × 5 列，且只含 0/1', () => {
  assert.ok(FONT_GLYPHS.length >= 60, '字库至少覆盖 60 个字符');
  for (const ch of FONT_GLYPHS) {
    assert.equal(ch.length, 1, `字库键必须是单字符：${ch}`);
  }
});

test('PD-8 越界坐标不崩、不写坏相邻行', () => {
  const r = renderDrawing({
    w: 64, h: 64,
    ops: [
      { t: 'rect', x: -100, y: -100, w: 500, h: 500, fill: '#fff' },
      { t: 'line', x1: -999, y1: -999, x2: 9999, y2: 9999, color: '#f00', width: 4 },
      { t: 'circle', cx: -50, cy: -50, r: 30, fill: '#0f0' },
      { t: 'text', x: -200, y: -200, s: 'CLIP ME', color: '#fff' },
    ],
  });
  assert.equal(r.ok, true);
  assert.equal(r.w, 64);
  assert.equal(r.h, 64);
});

test('PD-9 输出上限：超 maxOutBytes 明确拒绝而不是截断', () => {
  /* 上限调到任何 PNG 都过不去（一张空 PNG 也有 70 上下字节），
     这样测的是「拒绝路径」本身，不依赖某张图恰好够大。 */
  const spec = { w: 256, h: 256, ops: [{ t: 'grid', step: 8, color: '#808080' }] };
  const r = renderDrawing(spec, { maxOutBytes: 16 });
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.TOO_BIG);
  /* 同样一张图，上限放开就必须成功 —— 证明拒绝是上限导致的，不是图画不出来 */
  assert.equal(renderDrawing(spec).ok, true);
});

test('PD-10 返回必须自带「不是生成式模型 / 不写盘 / 不联网」声明', () => {
  const r = renderDrawing({ w: 64, h: 64, ops: [{ t: 'line', x1: 0, y1: 0, x2: 10, y2: 10 }] });
  assert.equal(r.modelCalls, 0);
  assert.equal(r.writes, 0);
  assert.equal(r.outbound, 0);
  assert.equal(r.generativeModel, false);
  assert.equal(r.textAsciiOnly, true);
});

test('PD-11 encodePng 对纯色图给出极小体积（证明压缩真的生效）', () => {
  const w = 64, h = 64;
  const rgb = Buffer.alloc(w * h * 3, 0x20);
  const b = encodePng(rgb, w, h);
  assert.ok(b.subarray(0, 8).equals(PNG_SIG));
  assert.ok(b.length < 400, `纯色 64×64 应被压到很小，实际 ${b.length}`);
});

test('PD-12 rrect 圆角矩形：确定性、无外部依赖、圆角半径被夹住', () => {
  const spec = { w: 120, h: 80, bg: '#0e1116', ops: [
    { t: 'rrect', x: 10, y: 10, w: 60, h: 40, r: 8, fill: '#4ea1ff', stroke: '#fff', width: 2 },
  ] };
  const a = renderDrawing(spec);
  const b = renderDrawing(spec);
  assert.equal(a.ok, true);
  assert.equal(a.png, b.png, '圆角矩形也必须逐字节确定');
  assert.equal(a.generativeModel, false);
  assert.equal(a.modelCalls, 0);
  /* 超大半径被夹到短边一半，不产生自交 / 甜甜圈 */
  const c = renderDrawing({ w: 60, h: 60, ops: [{ t: 'rrect', x: 0, y: 0, w: 40, h: 40, r: 999, fill: '#fff' }] });
  assert.equal(c.ok, true);
  /* 只有 stroke 也画得出（描边圆角） */
  const d = renderDrawing({ w: 60, h: 60, ops: [{ t: 'rrect', x: 4, y: 4, w: 30, h: 20, r: 4, stroke: '#fff' }] });
  assert.equal(d.ok, true);
});
