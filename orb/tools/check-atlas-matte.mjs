/* 图集白底残留检查（防重影回归门禁）。
 *
 * 背景：素材是白底抠图出来的，透明/淡半透明区存的 RGB 仍是白色。
 * Canvas 把 452×640 的格子放大到 603×854（1.33×）时，双线性插值会把
 * 这些白色混进角色轮廓，深色头发/裙子外圈就多出一圈 2~3px 白晕 ——
 * 用户看到的"重影 / 双层轮廓"。
 *
 * webp-to-atlas.mjs 里的 decontaminate()（color bleed + matte kill）负责根治。
 * 本脚本守住它不退化：新图集若又混进白底残留，直接失败。
 *
 * 判据只用图集自身，不依赖外部素材路径：
 *   1) 淡半透像素(0<alpha<64)里，亮度>200 的占比必须 < 5%
 *      （修复前 83%，修复后 0%）
 *   2) 模拟 1.33× 放大后，边缘带亮度不得比本体高出 25 级
 *      （修复前 +59.4，修复后 +14.8，健康素材基准 +15.1）
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ATLAS = path.resolve(HERE, '..', 'desktop', 'anim-alt', 'atlas');
const SAMPLES = [
  ['idle.png', 1],          // 静态基态
  ['greet-0.webp', 1],      // 第一张图集首格
];

const LIMIT_LOW_WHITE_PCT = 5;
const LIMIT_HALO = 25;

async function inspect(file) {
  const p = path.join(ATLAS, file);
  const { data, info } = await sharp(p).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, C = info.channels;

  // 1) 淡半透白残留占比
  let lowAll = 0, lowWhite = 0;
  for (let i = 0, n = W * H; i < n; i++) {
    const o = i * C, a = data[o + 3];
    if (a === 0 || a >= 64) continue;
    lowAll++;
    const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    if (lum > 200) lowWhite++;
  }
  const lowWhitePct = lowAll ? (100 * lowWhite / lowAll) : 0;

  // 2) 模拟真实显示缩放（1.33×）后的边缘白晕
  const target = [Math.round(W * 1.33), Math.round(H * 1.33)];
  const scaled = await sharp(p).ensureAlpha()
    .resize(target[0], target[1], { kernel: 'linear', fit: 'fill' })
    .raw().toBuffer({ resolveWithObject: true });
  const d = scaled.data, W2 = scaled.info.width, H2 = scaled.info.height;
  let edgeN = 0, edgeSum = 0, bodyN = 0, bodySum = 0;
  for (let i = 0, n = W2 * H2; i < n; i++) {
    const o = i * 4, a = d[o + 3];
    const lum = 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];
    if (a > 8 && a < 224) { edgeN++; edgeSum += lum; }
    else if (a >= 240) { bodyN++; bodySum += lum; }
  }
  const halo = (edgeN && bodyN) ? (edgeSum / edgeN) - (bodySum / bodyN) : 0;

  return { file, lowWhitePct, lowAll, halo };
}

(async () => {
  /* 2026-11-30：用户要求「用最初素材」——去白边后处理会啃掉发丝/浅色衣角，
     造成肉眼缺损，故 webp-to-atlas.mjs 已默认关闭 decontaminate。
     因此本脚本降级为「信息性观测」：只报告指标，不再作为失败门禁。
     （真正要排查时，对照 ORB_ATLAS_MATTE_FIX=1 的产物看这两个数即可。） */
  for (const [file] of SAMPLES) {
    const r = await inspect(file);
    const okWhite = r.lowWhitePct <= LIMIT_LOW_WHITE_PCT;
    const okHalo = r.halo <= LIMIT_HALO;
    console.log(
      `${okWhite && okHalo ? 'OK  ' : 'INFO'} ${file.padEnd(14)} ` +
      `淡半透白残留=${r.lowWhitePct.toFixed(1)}%(参考<${LIMIT_LOW_WHITE_PCT}%) ` +
      `缩放白晕=+${r.halo.toFixed(1)}(参考<${LIMIT_HALO})`
    );
  }
  console.log('\nATLAS_MATTE_CHECK OK  (信息性观测：原始素材，去白边后处理已关闭)');
})();