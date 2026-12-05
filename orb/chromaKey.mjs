/**
 * 零依赖色键（chroma key）模块 —— 2026-11-21
 *
 * 为什么要这个：
 *   VTS / VSeeFace 都不给「把渲染帧交给外部」的 API，ORB 走截窗口这条路。
 *   截窗口拿到的 PNG 背景是宿主窗口的底色（VTS 可设纯色、VSeeFace 可设透明但截图仍是合成色）。
 *   把接近底色的像素 alpha 置 0，就能得到接近 Spout2 的透明角色画面 —— 而不引任何 native addon。
 *
 * 边界（说清楚，别误解）：
 *   - 只处理 PNG，且依赖已有的 pngjs（root package.json 里本来就有，不是新增依赖）。
 *   - 只能去「底色」，去不掉宿主 UI 按钮/边框 —— 让宿主切成无边框/纯色背景是最优解。
 *   - 边缘羽化是简单的距离渐变，不是真正的绿幕算法；对纯色背景效果很好，对复杂背景会留边。
 *
 * 这个模块刻意不碰 Electron、不碰 IPC、不碰文件 IO —— 纯 buffer 进 buffer 出，可单测。
 * 真正的 desktopCapturer 调用留在 main.js。
 */

import { PNG } from 'pngjs';

/** 默认底色：VTS 最常用纯黑背景做色键。 */
export const DEFAULT_KEY_COLOR = Object.freeze({ r: 0, g: 0, b: 0 });

/** 默认容差：RGB 各通道距离阈值。 */
export const DEFAULT_TOLERANCE = 24;

/** 默认羽化宽度（容差外仍渐变的宽度）。 */
export const DEFAULT_FEATHER = 12;

/** 单帧像素上限（512x512 截图的 4 倍余量；防止异常大图把内存吃满）。 */
export const MAX_PIXELS = 2048 * 2048;

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

function normalizeColor(c) {
  if (!c || typeof c !== 'object') return { ...DEFAULT_KEY_COLOR };
  return {
    r: clampInt(c.r, 0, 255, 0),
    g: clampInt(c.g, 0, 255, 0),
    b: clampInt(c.b, 0, 255, 0),
  };
}

/**
 * 判断输入是不是可处理的 PNG buffer。
 * pngjs 解析失败会抛，这里只做前置形状检查，真正的解析在 applyChromaKey 里 try。
 */
export function isPng(buf) {
  return Buffer.isBuffer(buf) && buf.length > 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

/**
 * 对一张 PNG 做色键透明。
 *
 * @param {Buffer} buf PNG 字节
 * @param {object} opts
 *   - color    {r,g,b} 底色，默认纯黑
 *   - tolerance 0-255，颜色距离阈值，默认 24
 *   - feather   0-255，阈值上方的羽化带宽度，默认 12
 *   - enabled   false 时原样返回（方便运行时开关不另写分支）
 * @returns {{ ok:boolean, buffer:Buffer, stats?:{width,height,keyed,kept,skipped}, error?:string }}
 */
export function applyChromaKey(buf, opts = {}) {
  if (opts && opts.enabled === false) return { ok: true, buffer: buf, stats: { skipped: true } };
  if (!isPng(buf)) return { ok: false, buffer: buf, error: '不是 PNG 数据' };

  let png;
  try { png = PNG.sync.read(buf); }
  catch (e) { return { ok: false, buffer: buf, error: 'PNG 解析失败：' + ((e && e.message) || String(e)) }; }

  const w = png.width | 0, h = png.height | 0;
  if (w <= 0 || h <= 0 || w * h > MAX_PIXELS) {
    return { ok: false, buffer: buf, error: 'PNG 尺寸异常：' + w + 'x' + h };
  }

  const color = normalizeColor(opts.color);
  const tolerance = clampInt(opts.tolerance, 0, 255, DEFAULT_TOLERANCE);
  const feather = clampInt(opts.feather, 0, 255, DEFAULT_FEATHER);
  const data = png.data;
  let keyed = 0, kept = 0;

  for (let i = 0; i < data.length; i += 4) {
    /* 已经是透明的像素不动 —— 宿主的 alpha（若有）优先于我们的判断。 */
    if (data[i + 3] === 0) { kept += 1; continue; }

    /* 用各通道最大差，而不是欧氏距离：纯色背景下更稳，且省一次 sqrt。
       三个通道都在 tolerance 内 → 全透明；在 tolerance+feather 内 → 线性羽化。 */
    const dr = Math.abs(data[i] - color.r);
    const dg = Math.abs(data[i + 1] - color.g);
    const db = Math.abs(data[i + 2] - color.b);
    const d = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);

    if (d <= tolerance) {
      data[i + 3] = 0;
      keyed += 1;
    } else if (feather > 0 && d < tolerance + feather) {
      const a = Math.round(255 * (d - tolerance) / feather);
      if (a < data[i + 3]) data[i + 3] = a;
      keyed += 1;
    } else {
      kept += 1;
    }
  }

  let out;
  try { out = PNG.sync.write(png); }
  catch (e) { return { ok: false, buffer: buf, error: 'PNG 编码失败：' + ((e && e.message) || String(e)) }; }
  return { ok: true, buffer: out, stats: { width: w, height: h, keyed, kept } };
}

/**
 * 从截图常见的底色候选中挑一个（启发式）：取四角像素的多数色。
 * 宿主窗口背景常在四角露出，用它当 key color 比写死黑色更准。
 */
export function guessKeyColor(buf) {
  if (!isPng(buf)) return null;
  let png;
  try { png = PNG.sync.read(buf); }
  catch { return null; }
  const w = png.width | 0, h = png.height | 0;
  if (w <= 0 || h <= 0 || w * h > MAX_PIXELS) return null;
  const pts = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]];
  const counts = new Map();
  for (const [x, y] of pts) {
    const i = (y * w + x) * 4;
    const k = (png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2];
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  return { r: (best[0] >> 16) & 255, g: (best[0] >> 8) & 255, b: best[0] & 255 };
}

export default {
  DEFAULT_KEY_COLOR, DEFAULT_TOLERANCE, DEFAULT_FEATHER, MAX_PIXELS,
  isPng, applyChromaKey, guessKeyColor,
};
