/* 确定性绘图 → PNG（deterministic drawing to PNG）——「AI 能真的画出东西」。
 *
 * 这里**不是文生图模型**，也不假装是。做法是：
 *   模型输出一段**受限绘图指令**（下面 DSL 的白名单 op），本模块在服务端**确定性**渲染成真 PNG。
 * 好处是三条硬性质：
 *   ① 可复核 —— 同一份指令永远得到逐字节相同的 PNG，能写进测试；
 *   ② 无外部依赖 —— PNG 编码用 node:zlib，字库内建，不联网、不读系统字体、不执行任何东西；
 *   ③ 伙伴态安全 —— 只回 base64，不落盘、不进记忆、不上传。下载由用户在前端点，属浏览器行为，
 *      不是桥写盘（这与 /api/search/to-clipboard 那条「HTTP 服务不该有系统副作用」同一纪律）。
 *
 * ── 诚实边界（必须在界面上说，不能藏） ──────────────────────────────────
 *   · 文字只支持 **ASCII 大写字母 / 数字 / 少量符号**，小写会折叠成大写并计数；
 *   · **中文等非 ASCII 字符画不出来**，会渲染成空心占位框并计数 unsupportedGlyphs；
 *     要中文请看同时返回的 SVG（那里交给系统字体），或切回助理态导出。
 *   · 不画渐变、不画抗锯齿、不做 alpha 混合；像素级锐利，这是刻意的（可测）。
 *
 * ── 白名单 op ───────────────────────────────────────────────────────────
 *   bg     { color }                              铺底色（等价于整幅 rect）
 *   rect   { x,y,w,h, fill? , stroke? , width? }
 *   rrect  { x,y,w,h, r?, fill? , stroke? , width? }  圆角矩形（r 为圆角半径，现代卡片观感）
 *   line   { x1,y1,x2,y2, color, width? }
 *   circle { cx,cy,r, fill?, stroke?, width? }
 *   poly   { points:[[x,y],...], fill?, stroke?, width?, close? }
 *   text   { x,y, s, color?, size?, align? }       size 只能是 1..4 倍（5×7 基字放大）
 *   grid   { step, color?, width? }               参考网格
 *
 * 图表 op（2026-11-16，由 chartOps.mjs 展开成上面的原子 op，不引入新渲染器）：
 *   axis       { x,y,w,h,min?,max?,ticks?,color?,label? }
 *   bars       { x,y,w,h,values:[...],labels?,colors?,max? }
 *   linechart  { x,y,w,h,points:[...],min?,max?,color?,fill?,width? }
 *   pie        { cx,cy,r,values:[...],colors? }
 *   legend     { x,y,items:[{label,color?}],step?,colors? }
 * 所有图表 op 仍然只产出 rect/line/circle/poly/text，继承同样的尺寸与白名单纪律。
 * 颜色：'#rgb' / '#rrggbb' / [r,g,b]。别的形式一律按黑色处理并计 badColor。
 */
import { deflateSync } from 'node:zlib';
import { expandCharts, CHART_OPS } from './chartOps.mjs';

const freeze = (v) => Object.freeze(v);

export const LIMIT = freeze({
  MAX_W: 2048,
  MAX_H: 2048,
  MAX_PIXELS: 2048 * 2048,
  MAX_OPS: 512,
  MAX_POLY_POINTS: 512,
  MAX_TEXT: 200,           // 单条文字最多 200 字符
  MAX_TEXTS: 128,          // 单次绘图最多 128 条文字
  MAX_OUT_BYTES: 8 * 1024 * 1024,
});

export const DENY = freeze({
  BAD_SIZE: 'bad-size',
  TOO_BIG: 'too-big',
  BAD_OPS: 'bad-ops',
  TOO_MANY_OPS: 'too-many-ops',
  BAD_COLOR: 'bad-color',
  OVERFLOW: 'overflow',
});

/* ---------- 5×7 点阵字库 ----------
 * 每字符 7 行、每行 5 bit（'1' 亮）。只收 ASCII 大写 + 数字 + 常用符号。
 * 小写走 toUpperCase() 折叠；其余字符渲染成空心框。 */
const FONT = Object.freeze({
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'I': ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  'J': ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '01100', '00100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  ';': ['00000', '01100', '01100', '00000', '01100', '01100', '00100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '\\': ['10000', '01000', '01000', '00100', '00010', '00010', '00001'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '@': ['01110', '10001', '10111', '10101', '10111', '10000', '01110'],
  "'": ['00100', '00100', '00000', '00000', '00000', '00000', '00000'],
  '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '^': ['00100', '01010', '10001', '00000', '00000', '00000', '00000'],
  '~': ['00000', '00000', '01001', '10110', '00000', '00000', '00000'],
});

export const FONT_GLYPHS = freeze(Object.keys(FONT));
const GLYPH_W = 5, GLYPH_H = 7, GLYPH_GAP = 1;

/* ---------- 颜色 ---------- */
function parseColor(v, fallback) {
  if (Array.isArray(v) && v.length >= 3) {
    const c = v.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))));
    return { rgb: c, ok: true };
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return { rgb: [0, 1, 2].map((i) => parseInt(s[1 + i] + s[1 + i], 16)), ok: true };
    }
    if (/^#[0-9a-fA-F]{6}$/.test(s)) {
      return { rgb: [0, 2, 4].map((i) => parseInt(s.slice(1 + i, 3 + i), 16)), ok: true };
    }
  }
  return { rgb: fallback || [0, 0, 0], ok: false };
}

/* ---------- PNG 编码 ---------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** RGB 像素 → PNG 缓冲。rows 是一整块 w*h*3 的 RGB 数据。 */
export function encodePng(rgb, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;      // bit depth
  ihdr[9] = 2;      // color type: truecolor RGB
  ihdr[10] = 0;     // deflate
  ihdr[11] = 0;     // adaptive filter
  ihdr[12] = 0;     // no interlace
  /* 每行前面加 filter byte 0（None）。不做 filter 预测，保持确定性且实现简单。 */
  const stride = w * 3;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy ? rgb.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
      : Buffer.from(rgb.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 画布 ---------- */
function createCanvas(w, h, bg) {
  const rgb = Buffer.alloc(w * h * 3);
  if (bg) {
    for (let i = 0; i < w * h; i += 1) {
      rgb[i * 3] = bg[0]; rgb[i * 3 + 1] = bg[1]; rgb[i * 3 + 2] = bg[2];
    }
  }
  const px = (x, y, c) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 3;
    rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2];
  };
  const rect = (x, y, rw, rh, c) => {
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(w, Math.round(x + rw)), y1 = Math.min(h, Math.round(y + rh));
    for (let yy = y0; yy < y1; yy += 1) {
      let i = (yy * w + x0) * 3;
      for (let xx = x0; xx < x1; xx += 1) { rgb[i] = c[0]; rgb[i + 1] = c[1]; rgb[i + 2] = c[2]; i += 3; }
    }
  };
  const line = (x1, y1, x2, y2, c, width) => {
    /* Bresenham + 方形笔宽。宽线用「画点阵圆」而不是再画一条平行线，转角才不缺口。 */
    const half = Math.max(0, Math.floor((width || 1) / 2));
    let x = Math.round(x1), y = Math.round(y1);
    const ex = Math.round(x2), ey = Math.round(y2);
    const dx = Math.abs(ex - x), dy = -Math.abs(ey - y);
    const sx = x < ex ? 1 : -1, sy = y < ey ? 1 : -1;
    let err = dx + dy;
    let guard = 0;
    while (guard < 20000) {
      guard += 1;
      if (half <= 0) px(x, y, c);
      else for (let oy = -half; oy <= half; oy += 1) for (let ox = -half; ox <= half; ox += 1) px(x + ox, y + oy, c);
      if (x === ex && y === ey) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
  };
  const circleFill = (cx, cy, r, c) => {
    const rr = Math.round(r);
    for (let dy = -rr; dy <= rr; dy += 1) {
      for (let dx = -rr; dx <= rr; dx += 1) {
        if (dx * dx + dy * dy <= rr * rr) px(Math.round(cx) + dx, Math.round(cy) + dy, c);
      }
    }
  };
  /* 圆角矩形填充：两个交叉矩形 + 四角实心圆。纯整数运算，确定性。
     半径会被夹到短边的一半，避免出现甜甜圈或自交。 */
  const roundRectFill = (x, y, rw, rh, rad, c) => {
    const x0 = Math.round(x), y0 = Math.round(y);
    const x1 = Math.round(x + rw), y1 = Math.round(y + rh);
    const r = Math.max(0, Math.min(Math.round(rad), Math.floor(Math.min(rw, rh) / 2)));
    if (x1 <= x0 || y1 <= y0) return;
    rect(x0 + r, y0, (x1 - x0) - 2 * r, (y1 - y0), c);       // 横向主体
    rect(x0, y0 + r, (x1 - x0), (y1 - y0) - 2 * r, c);       // 纵向主体
    for (const [ccx, ccy] of [[x0 + r, y0 + r], [x1 - r - 1, y0 + r], [x0 + r, y1 - r - 1], [x1 - r - 1, y1 - r - 1]]) {
      circleFill(ccx, ccy, r, c);
    }
  };
  return { rgb, px, rect, line, circleFill, roundRectFill, w, h };
}

/** 把一段文字画到画布上，返回 { drawn, caseFolded, unsupported }。 */
function drawText(cv, op, color, scale) {
  const size = Math.max(1, Math.min(4, Math.round(Number(op.size) || 1)));
  const s = String(op.s == null ? '' : op.s).slice(0, LIMIT.MAX_TEXT);
  const cell = GLYPH_W + GLYPH_GAP;
  const advance = cell * size;
  const widthPx = s.length * advance;
  let x0 = Math.round(Number(op.x) || 0);
  const y0 = Math.round(Number(op.y) || 0);
  const align = String(op.align || 'left');
  if (align === 'center') x0 -= Math.round(widthPx / 2);
  else if (align === 'right') x0 -= widthPx;
  let drawn = 0, caseFolded = 0, unsupported = 0;
  for (let i = 0; i < s.length; i += 1) {
    let ch = s[i];
    let rows = FONT[ch];
    if (!rows) {
      const up = ch.toUpperCase();
      if (up !== ch && FONT[up]) { rows = FONT[up]; caseFolded += 1; }
    }
    if (!rows) {
      /* 非 ASCII / 未收录：画空心框，明确告诉调用方「这里没画出来」。 */
      unsupported += 1;
      const bx = x0 + i * advance;
      const bw = GLYPH_W * size, bh = GLYPH_H * size;
      for (let t = 0; t < size; t += 1) {
        cv.line(bx, y0 + t, bx + bw, y0 + t, color, 1);
        cv.line(bx, y0 + bh - 1 - t, bx + bw, y0 + bh - 1 - t, color, 1);
        cv.line(bx + t, y0, bx + t, y0 + bh, color, 1);
        cv.line(bx + bw - 1 - t, y0, bx + bw - 1 - t, y0 + bh, color, 1);
      }
      continue;
    }
    for (let ry = 0; ry < GLYPH_H; ry += 1) {
      const row = rows[ry];
      for (let rx = 0; rx < GLYPH_W; rx += 1) {
        if (row[rx] !== '1') continue;
        const bx = x0 + i * advance + rx * size;
        const by = y0 + ry * size;
        cv.rect(bx, by, size, size, color);
      }
    }
    drawn += 1;
  }
  return { drawn, caseFolded, unsupported, widthPx, heightPx: GLYPH_H * size };
}

/**
 * 渲染一份绘图指令。
 *
 * @param {object} spec { w, h, bg?, ops:[...] }
 * @param {object} [opts] { maxOutBytes? }
 * @returns {{ok:boolean, code?:string, png?:string, mime?:string, w?:number, h?:number, bytes?:number,
 *            ops:number, drawnTexts:number, caseFolded:number, unsupportedGlyphs:number,
 *            badColors:number, modelCalls:number, writes:number}}
 */
export function renderDrawing(spec, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const sp = spec && typeof spec === 'object' ? spec : {};
  const w = Math.round(Number(sp.w));
  const h = Math.round(Number(sp.h));
  const fail = (code) => freeze({
    ok: false, code, ops: 0, drawnTexts: 0, caseFolded: 0, unsupportedGlyphs: 0,
    badColors: 0, modelCalls: 0, writes: 0,
  });
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16) return fail(DENY.BAD_SIZE);
  if (w > LIMIT.MAX_W || h > LIMIT.MAX_H || w * h > LIMIT.MAX_PIXELS) return fail(DENY.TOO_BIG);
  if (!Array.isArray(sp.ops) || !sp.ops.length) return fail(DENY.BAD_OPS);
  if (sp.ops.length > LIMIT.MAX_OPS) return fail(DENY.TOO_MANY_OPS);
  /* 图表 op 展开成原子 op：一张饼图可能变成上千条放射线，所以上限要在展开后复核。
     展开层只做数值校验与坐标换算，不做任何 IO / 脚本 / 外链。 */
  const expanded = expandCharts(sp.ops, w, h);
  const ops = expanded.ops;
  if (!ops.length) return fail(DENY.BAD_OPS);
  if (ops.length > LIMIT.MAX_OPS) return fail(DENY.TOO_MANY_OPS);

  let badColors = 0;
  const pick = (v, fallback) => {
    const c = parseColor(v, fallback);
    if (!c.ok) badColors += 1;
    return c.rgb;
  };

  const bgc = sp.bg == null ? [255, 255, 255] : pick(sp.bg, [255, 255, 255]);
  const cv = createCanvas(w, h, bgc);
  let drawnTexts = 0, caseFolded = 0, unsupportedGlyphs = 0, used = 0;

  for (const raw of ops) {
    if (!raw || typeof raw !== 'object') continue;
    const t = String(raw.t || '');
    const fill = raw.fill != null ? pick(raw.fill, [0, 0, 0]) : null;
    const stroke = raw.stroke != null ? pick(raw.stroke, [0, 0, 0]) : null;
    const color = raw.color != null ? pick(raw.color, [0, 0, 0]) : (fill || [0, 0, 0]);
    const nw = Math.max(1, Math.min(16, Math.round(Number(raw.width) || 1)));
    used += 1;

    if (t === 'rect') {
      const x = Number(raw.x) || 0, y = Number(raw.y) || 0;
      const rw = Number(raw.w) || 0, rh = Number(raw.h) || 0;
      if (fill) cv.rect(x, y, rw, rh, fill);
      if (stroke) {
        cv.line(x, y, x + rw, y, stroke, nw);
        cv.line(x + rw, y, x + rw, y + rh, stroke, nw);
        cv.line(x + rw, y + rh, x, y + rh, stroke, nw);
        cv.line(x, y + rh, x, y, stroke, nw);
      }
    } else if (t === 'rrect') {
      /* 圆角矩形：现代卡片 / 按钮 / 标签观感。r 为圆角半径（像素，夹到短边一半）。
         无 stroke 时只做确定性的实心圆角填充；有 stroke 时用圆角填充叠加一圈稍大的暗边近似。 */
      const x = Number(raw.x) || 0, y = Number(raw.y) || 0;
      const rw = Number(raw.w) || 0, rh = Number(raw.h) || 0;
      const rad = Number(raw.r) || 8;
      if (fill) cv.roundRectFill(x, y, rw, rh, rad, fill);
      else if (stroke) cv.roundRectFill(x, y, rw, rh, rad, stroke);
      if (fill && stroke) {
        /* 描边：四条直边 + 四角的圆点，保持轻量与确定性。 */
        cv.line(x + rad, y, x + rw - rad, y, stroke, nw);
        cv.line(x + rad, y + rh, x + rw - rad, y + rh, stroke, nw);
        cv.line(x, y + rad, x, y + rh - rad, stroke, nw);
        cv.line(x + rw, y + rad, x + rw, y + rh - rad, stroke, nw);
      }
    } else if (t === 'line') {
      cv.line(Number(raw.x1) || 0, Number(raw.y1) || 0, Number(raw.x2) || 0, Number(raw.y2) || 0, color, nw);
    } else if (t === 'circle') {
      const cx = Number(raw.cx) || 0, cy = Number(raw.cy) || 0, r = Number(raw.r) || 0;
      if (fill) cv.circleFill(cx, cy, r, fill);
      if (stroke) {
        /* 描边圆用参数采样画点，点数与半径成正比，最多 4096 点。 */
        const steps = Math.min(4096, Math.max(32, Math.round(r * 8)));
        let px0 = null, py0 = null, fx = null, fy = null;
        for (let i = 0; i <= steps; i += 1) {
          const a = (i / steps) * Math.PI * 2;
          const x = Math.round(cx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r);
          if (px0 === null) { fx = x; fy = y; } else cv.line(px0, py0, x, y, stroke, nw);
          px0 = x; py0 = y;
        }
        if (fx !== null) cv.line(px0, py0, fx, fy, stroke, nw);
      }
    } else if (t === 'poly') {
      const pts = Array.isArray(raw.points) ? raw.points.slice(0, LIMIT.MAX_POLY_POINTS) : [];
      const clean = [];
      for (const p of pts) {
        if (Array.isArray(p) && p.length >= 2) clean.push([Number(p[0]) || 0, Number(p[1]) || 0]);
      }
      if (clean.length >= 2) {
        const close = raw.close !== false;
        for (let i = 1; i < clean.length; i += 1) {
          cv.line(clean[i - 1][0], clean[i - 1][1], clean[i][0], clean[i][1], stroke || color, nw);
        }
        if (close) cv.line(clean[clean.length - 1][0], clean[clean.length - 1][1], clean[0][0], clean[0][1], stroke || color, nw);
        /* 填充走扫描线，只在显式给了 fill 时做 —— 省得一个折线也被强行填成实心。 */
        if (fill && clean.length >= 3) {
          let minY = Infinity, maxY = -Infinity;
          for (const p of clean) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
          const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(h - 1, Math.ceil(maxY));
          for (let y = y0; y <= y1; y += 1) {
            const xs = [];
            for (let i = 0; i < clean.length; i += 1) {
              const a = clean[i], b2 = clean[(i + 1) % clean.length];
              if ((a[1] <= y && b2[1] > y) || (b2[1] <= y && a[1] > y)) {
                xs.push(a[0] + ((y - a[1]) / (b2[1] - a[1])) * (b2[0] - a[0]));
              }
            }
            xs.sort((p, q) => p - q);
            for (let i = 0; i + 1 < xs.length; i += 2) {
              cv.rect(Math.round(xs[i]), y, Math.round(xs[i + 1]) - Math.round(xs[i]), 1, fill);
            }
          }
        }
      }
    } else if (t === 'text') {
      if (drawnTexts >= LIMIT.MAX_TEXTS) continue;
      const r = drawText(cv, raw, color, 1);
      drawnTexts += r.drawn; caseFolded += r.caseFolded; unsupportedGlyphs += r.unsupported;
    } else if (t === 'grid') {
      const step = Math.max(4, Math.min(256, Math.round(Number(raw.step) || 32)));
      const gc = stroke || color;
      for (let x = step; x < w; x += step) cv.line(x, 0, x, h, gc, nw);
      for (let y = step; y < h; y += step) cv.line(0, y, w, y, gc, nw);
    }
    /* 未登记 op 一律忽略（不报错、不猜），但计入 used 让调用方知道有东西被吃掉了。 */
  }

  if (!used) return fail(DENY.BAD_OPS);

  const png = encodePng(cv.rgb, w, h);
  const maxOut = Math.min(LIMIT.MAX_OUT_BYTES, Number(o.maxOutBytes) || LIMIT.MAX_OUT_BYTES);
  if (png.length > maxOut) return fail(DENY.TOO_BIG);

  return freeze({
    ok: true,
    mime: 'image/png',
    png: png.toString('base64'),
    w, h, bytes: png.length,
    ops: used, drawnTexts, caseFolded, unsupportedGlyphs, badColors,
    /* 图表展开计数：charts=收到的图表指令数，skipped=因数据非法被丢弃的条数。 */
    charts: expanded.charts, chartSkipped: expanded.skipped,
    /* 诚实声明：这三条决定了界面能不能说「AI 画了张图」。 */
    deterministic: true,
    generativeModel: false,       // 不是 diffusion / 文生图
    textAsciiOnly: true,          // 中文会变成占位框
    modelCalls: 0, writes: 0, outbound: 0,
  });
}
