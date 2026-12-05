/**
 * 把 anim-alt 里的 animated WebP 拆帧、拼成精灵表图集（sprite sheet）。
 *
 * 输入：desktop/anim-alt/anim/<id>.webp（7 个动作，共 548 帧，15fps）
 * 输出：desktop/anim-alt/atlas/
 *        atlas.json     帧表：每帧所在 sheet / 格坐标 / 时长，含对齐锚点与掩膜路径
 *        <action>-N.webp 图集：8×8 网格，每格 452×640
 *        idle.png       与帧同规格的基态图（greet 首帧，同一套锚点对齐）
 *        mask.png       并集 alpha 掩膜（226×320，白=可见），全动作共用
 *
 * 对齐基准是「人物」而不是「画布」：每个动作取首帧人物包围盒中心，
 * 把它平移到 cell 中心，不做缩放。原 static/pet_idle.png 的人物是
 * 204×628/720，动作帧是 312~443×630/640，同一角色却差一圈；直接用它当
 * 基态图，待机↔动作切换时人物会突然变宽变高。idle.png 从动作帧生成，
 * 比例、位置与所有帧严格一致。原始静态图保留不覆盖。
 *
 * 用法：node tools/webp-to-atlas.mjs
 */
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../desktop/anim-alt');
const OUT = path.join(ROOT, 'atlas');
const CELL_W = 452, CELL_H = 640;   // 取最大动作画布；按人物锚点对齐，不缩放
/* 格子间的透明隔离带：有损 WebP 会把颜色渗过 cell 边界（邻帧残留 → 重影），
   纯用无损则图集从 21MB 涨到 85MB、加载经常失败。折中：有损 + 4px gutter，
   渗色落在透明带里，不进邻格；体积仍是可加载的 ~21MB。 */
const GUTTER = 4;
const STEP_W = CELL_W + GUTTER * 2, STEP_H = CELL_H + GUTTER * 2;
const COLS = 8, ROWS = 8, PER_SHEET = COLS * ROWS;
const MASK_W = 226, MASK_H = 320;
const IDLE_SOURCE = 'greet';        // 基态图取该动作首帧：自然站立，适合待机

const ACTIONS = {
  greet: '1795494037367.webp',
  think: '1795494041306.webp',
  shy: '1795494048787.webp',
  done: '1795494057343.webp',
  loading: '1795494061618.webp',
  sleep: '1795504175933.webp',
  nod: '1795505110563.webp',
};

/** 把一个 ANMF 子帧里的位流（ALPH + VP8/VP8L）重组成一张独立 WebP，
 *  再交给 sharp 单独解码 —— 关键：每帧都从干净画布解，绝不叠加前一帧。 */
function assembleStandaloneFrame(b, fr, w, h) {
  let q = fr.dataStart, end = fr.dataStart + fr.dataSize;
  const chunks = [];
  while (q + 8 <= end) {
    const t = b.toString('latin1', q, q + 4);
    const s = b.readUInt32LE(q + 4);
    chunks.push({ t, s, start: q, total: 8 + s + (s & 1) });
    q += 8 + s + (s & 1);
  }
  const alph = chunks.find((c) => c.t === 'ALPH');
  const vp8 = chunks.find((c) => c.t === 'VP8 ');
  const vp8l = chunks.find((c) => c.t === 'VP8L');
  let body;
  if (vp8l) {
    body = Buffer.concat([Buffer.from('WEBP', 'ascii'), b.subarray(vp8l.start, vp8l.start + vp8l.total)]);
  } else {
    const vp8x = Buffer.alloc(18);
    vp8x.write('VP8X', 0, 'ascii');
    vp8x.writeUInt32LE(10, 4);
    vp8x[8] = alph ? 0x10 : 0;          // 标志位：本帧带 alpha
    vp8x.writeUIntLE(w - 1, 12, 3);      // canvas 宽-1
    vp8x.writeUIntLE(h - 1, 15, 3);      // canvas 高-1
    const parts = [Buffer.from('WEBP', 'ascii'), vp8x];
    if (alph) parts.push(b.subarray(alph.start, alph.start + alph.total));
    parts.push(b.subarray(vp8.start, vp8.start + vp8.total));
    body = Buffer.concat(parts);
  }
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

/**
 * 逐 ANMF 帧独立解码整个 animated WebP，返回「每帧整幅 RGBA + 时长」。
 *
 * 为什么不用 sharp({animated:true}).raw()：源素材每帧都用 ANMF flags.blend=0
 * 的「与前一帧 alpha 混合」模式编码，且从不清理运动部件（挥手的手臂）的旧位置。
 * 按动画语义解码时，这些旧手臂被逐帧叠加上去 —— 一帧里出现 3~4 只手，
 * 也就是用户看到的「重影」。实测：常规解码左区 alpha 从 16413 单调涨到 48157
 * 并冻结；逐帧独立解码后同区域在 1.6万~2.5万之间自然起伏，每帧只有一只手。
 *
 * 每帧本来就是 x=0,y=0 的整幅位图，独立解码后按 (x,y) 贴回整幅画布即可，
 * 不做任何跨帧合成 —— 从根上杜绝运动残影累积。
 */
async function decodeAnimatedWebpFrames(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') {
    throw new Error(`${file}: 不是 WebP`);
  }
  const anmfs = [];
  let canvasW = 0, canvasH = 0;
  let p = 12;
  while (p + 8 <= b.length) {
    const tag = b.toString('latin1', p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (tag === 'VP8X' && p + 8 + 10 <= b.length) {
      canvasW = 1 + b.readUIntLE(p + 8 + 4, 3);
      canvasH = 1 + b.readUIntLE(p + 8 + 7, 3);
    } else if (tag === 'ANMF' && p + 8 + 16 <= b.length) {
      const hdr = p + 8;
      anmfs.push({
        hdr, dataStart: hdr + 16, dataSize: size - 16,
        x: b.readUIntLE(hdr, 3), y: b.readUIntLE(hdr + 3, 3),
        w: b.readUIntLE(hdr + 6, 3) + 1, h: b.readUIntLE(hdr + 9, 3) + 1,
        dur: b.readUIntLE(hdr + 12, 3),
      });
    }
    p += 8 + size + (size & 1);
  }
  if (!anmfs.length) throw new Error(`${file}: 没有 ANMF 帧表`);
  if (!canvasW || !canvasH) {
    canvasW = Math.max(...anmfs.map((f) => f.x + f.w));
    canvasH = Math.max(...anmfs.map((f) => f.y + f.h));
  }
  const frames = [];
  const durations = [];
  for (const fr of anmfs) {
    const webp = assembleStandaloneFrame(b, fr, fr.w, fr.h);
    const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const fw = info.width, fh = info.height;
    // 贴回整幅画布（x,y 通常为 0；子矩形也按偏移摆放，不缩放）
    const canvas = Buffer.alloc(canvasW * canvasH * 4);
    for (let y = 0; y < fh; y++) {
      const dy = y + fr.y;
      if (dy < 0 || dy >= canvasH) continue;
      const c0 = Math.max(0, fr.x), c1 = Math.min(canvasW, fr.x + fw);
      if (c1 <= c0) continue;
      const src = (y * fw + (c0 - fr.x)) * 4;
      data.copy(canvas, (dy * canvasW + c0) * 4, src, src + (c1 - c0) * 4);
    }
    frames.push(canvas);
    durations.push(fr.dur);
  }
  return { frames, durations, width: canvasW, height: canvasH };
}

/** alpha 包围盒（alpha>=32）：用来对齐人物本体，而不是对齐画布。 */
function frameBBox(data, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] >= 32) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/* ---------- 白边根治（Bleed / Matte Contamination） ----------
 * 现象：素材是白底抠图出来的，透明区与淡半透明区里存的 RGB 仍是白色
 * （实测：淡半透像素 0<a<64 里 83% 亮度>200，纯透明区 43.8% 存白）。
 * 这些像素 alpha 很低肉眼看不见，但 Canvas 按 1.33× 放大时双线性插值会把
 * 白色混进角色轮廓，深色头发/裙子边就多出一圈 2~3px 白色光晕 —— 用户看到
 * 的"重影/双层轮廓"。
 *
 * 业界标准两步（TexturePacker / SpriteIlluminator / Unity 图集同一套）：
 *  1) Color Bleed（颜色外扩 / dilate）：把不透明像素的颜色向透明区迭代扩散，
 *     让每个透明像素都携带"最邻近本体色"。插值取到邻居时拿到的是本体色，
 *     而不是白底残留 —— 这是消除渗色光晕的关键，Padding 只能防邻格串色，
 *     挡不住素材自身的白底残留。
 *  2) Matte Kill（白边中和）：alpha 很低却 RGB 很亮的残余像素，压暗到本体量级。
 * 实测（452×640 → 603×854）：边缘白晕从 +59.4 级降到 +14.5 级，与健康素材持平。
 */
const BLEED_ROUNDS = 4;        // 外扩轮数：覆盖最大缩放渗色半径（1.33× 下 2~3px 足够）
const MATTE_ALPHA_MAX = 64;    // 只处理极淡像素，别碰真正的半透明渐变（发梢/薄纱）
const MATTE_LUM_MAX = 200;     // 亮度阈值：超过即视为白底残留
const MATTE_SCALE = 0.30;      // 白底残留压暗系数（保留色相）
/* 去白边总开关：默认关闭（用户要求用最初素材，白边修复会啃掉浅色细节）。
   需要时 ORB_ATLAS_MATTE_FIX=1 启用。 */
const MATTE_FIX = process.env.ORB_ATLAS_MATTE_FIX === '1';

/** 就地做 color bleed + matte kill。按帧处理，避免跨帧染色。 */
function decontaminate(buf, w, h) {
  const C = 4;
  const aAt = (x, y) => buf[(y * w + x) * C + 3];
  // 1) color bleed：每轮把 alpha 从低到高的颜色往外推
  for (let round = 0; round < BLEED_ROUNDS; round++) {
    const snap = Buffer.from(buf);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * C;
        if (snap[o + 3] >= 250) continue;          // 已不透明，跳过
        let bestA = snap[o + 3], bx = -1, by = -1;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const a = snap[(ny * w + nx) * C + 3];
            if (a > bestA) { bestA = a; bx = nx; by = ny; }
          }
        }
        if (bx >= 0) {
          const so = (by * w + bx) * C;
          buf[o] = snap[so]; buf[o + 1] = snap[so + 1]; buf[o + 2] = snap[so + 2];
        }
      }
    }
  }
  // 2) matte kill：极淡且很亮的残余白底压暗
  for (let i = 0, n = w * h; i < n; i++) {
    const o = i * C;
    const a = buf[o + 3];
    if (a === 0 || a > MATTE_ALPHA_MAX) continue;
    const lum = 0.299 * buf[o] + 0.587 * buf[o + 1] + 0.114 * buf[o + 2];
    if (lum <= MATTE_LUM_MAX) continue;
    buf[o] = buf[o] * MATTE_SCALE;
    buf[o + 1] = buf[o + 1] * MATTE_SCALE;
    buf[o + 2] = buf[o + 2] * MATTE_SCALE;
  }
  return buf;
}

/** 按人物锚点把帧贴进空 cell；只平移不缩放，越界部分裁掉（透明区无观感影响）。 */
function placeFrame(cell, frame, fw, fh, ax, ay) {
  const ox = Math.round(CELL_W / 2 - ax);
  const oy = Math.round(CELL_H / 2 - ay);
  for (let y = 0; y < fh; y++) {
    const dy = y + oy;
    if (dy < 0 || dy >= CELL_H) continue;
    const c0 = Math.max(0, ox), c1 = Math.min(CELL_W, ox + fw);
    if (c1 <= c0) continue;
    const src = (y * fw + (c0 - ox)) * 4;
    frame.copy(cell, (dy * CELL_W + c0) * 4, src, src + (c1 - c0) * 4);
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const manifest = {
    schema: 'orb-atlas/1',
    cell: { w: CELL_W, h: CELL_H },
    grid: { cols: COLS, rows: ROWS },
    gutter: GUTTER,   // 每格四周透明隔离带宽度（渲染端按此算源坐标）
    idle: 'atlas/idle.png',
    mask: 'mask.png',
    align: { mode: 'person-anchor', source: `${IDLE_SOURCE}[0]`, anchors: {} },
    /* 未知情绪兜底：与 Q 版 idlePool 同语义，点到了至少要有个反应。 */
    idlePool: ['nod', 'greet'],
    actions: {},
  };
  // 并集掩膜：任一道具帧在某像素可见 → 该像素永久可命中
  const union = new Uint8Array(MASK_W * MASK_H);
  let idleCell = null;

  for (const [id, file] of Object.entries(ACTIONS)) {
    const abs = path.join(ROOT, 'anim', file);
    /* 逐 ANMF 帧独立解码：从根上避免「alpha 混合累积 → 挥手多手重影」。 */
    const { frames: frameBufs, durations, width: fw, height: fh } = await decodeAnimatedWebpFrames(abs);
    // 拼接成与原逻辑一致的整段 raw（仅为了复用下游 frameBBox/逐帧切片）
    const data = Buffer.concat(frameBufs);
    /* 锚点取首帧人物中心：待机↔动作、动作↔动作的切换都发生在首帧，
       所有首帧精确落在 cell 中心才不会"跳一下"。后续帧相对首帧的位移
       是素材本身的表演，原样保留。 */
    const firstBB = frameBBox(data.subarray(0, fw * fh * 4), fw, fh);
    const anchor = firstBB ? [firstBB.x + firstBB.w / 2, firstBB.y + firstBB.h / 2]
                           : [fw / 2, fh / 2];
    manifest.align.anchors[id] = anchor.map(v => Math.round(v * 100) / 100);

    const frames = [];
    for (let i = 0; i < durations.length; i++) {
      const cell = Buffer.alloc(CELL_W * CELL_H * 4);
      /* 原样保留素材像素：不做任何 color bleed / matte 压暗。
         早期版本对着 "白底残留" 方向做过去白处理，会把发丝、浅色衣角、
         薄纱这些本就半透明的细节一并啃掉，肉眼可见「缺损」。
         用户明确要求用最初素材，故默认关闭；需要时置环境变量
         ORB_ATLAS_MATTE_FIX=1 才启用（保留函数以备复用）。 */
      const one = Buffer.from(data.subarray(i * fw * fh * 4, (i + 1) * fw * fh * 4));
      if (MATTE_FIX) decontaminate(one, fw, fh);
      placeFrame(cell, one, fw, fh, anchor[0], anchor[1]);
      frames.push({ cell, ms: durations[i] });
      /* 基态图就是 greet 首帧 cell：与 greet 动作第一帧逐像素同源，切换零跳变。 */
      if (id === IDLE_SOURCE && i === 0) idleCell = cell;
      // 降采样统计 alpha（每 2×2 取一个代表点）
      for (let my = 0; my < MASK_H; my++) {
        const sy = Math.min(CELL_H - 1, Math.floor(my * CELL_H / MASK_H));
        for (let mx = 0; mx < MASK_W; mx++) {
          const sx = Math.min(CELL_W - 1, Math.floor(mx * CELL_W / MASK_W));
          if (cell[((sy * CELL_W + sx) * 4) + 3] >= 32) union[my * MASK_W + mx] = 1;
        }
      }
    }

    // 拼 sheet：8×8，每格 CELL + 四周 GUTTER 透明隔离带
    const sheetCount = Math.ceil(frames.length / PER_SHEET);
    const list = [];
    for (let s = 0; s < sheetCount; s++) {
      const sheets = frames.slice(s * PER_SHEET, (s + 1) * PER_SHEET);
      const sw = STEP_W * COLS, sh = STEP_H * ROWS;
      const sheet = Buffer.alloc(sw * sh * 4);
      sheets.forEach((f, k) => {
        const col = k % COLS, row = Math.floor(k / COLS);
        const ox = col * STEP_W + GUTTER, oy = row * STEP_H + GUTTER;
        for (let y = 0; y < CELL_H; y++) {
          f.cell.copy(sheet, ((y + oy) * sw + ox) * 4, y * CELL_W * 4, (y + 1) * CELL_W * 4);
        }
      });
      const name = `${id}-${s}.webp`;
      /* 有损 + gutter：透明隔离带吸收边界渗色，邻格不会互相染色；
         比 lossless 小 4 倍，加载稳定。quality 90 保住细节。 */
      await sharp(sheet, { raw: { width: sw, height: sh, channels: 4 } })
        .webp({ quality: 90, alphaQuality: 92, effort: 4 })
        .toFile(path.join(OUT, name));
      list.push(name);
    }
    manifest.actions[id] = {
      frames: frames.map((f, i) => {
        const si = Math.floor(i / PER_SHEET), k = i % PER_SHEET;
        return { sheet: si, col: k % COLS, row: Math.floor(k / COLS), ms: f.ms };
      }),
      sheets: list,
      gutter: GUTTER,
    };
    console.log(`${id.padEnd(8)} ${frames.length} 帧 / ${list.length} 张图集 / ${durations[0]}ms/帧`);
  }

  /* 基态图：和帧走同一套锚点、同一个 cell 尺寸，待机↔动作零跳变。
     原始 static/pet_idle.png 不动，仅新增 atlas/idle.png 供精灵表档使用。 */
  if (!idleCell) throw new Error(`基态图来源 ${IDLE_SOURCE} 缺少首帧`);
  await sharp(idleCell, { raw: { width: CELL_W, height: CELL_H, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, 'idle.png'));

  // 并集掩膜输出灰度 PNG（白=可见）
  const maskGray = Buffer.from(union.map(v => v ? 255 : 0));
  await sharp(maskGray, { raw: { width: MASK_W, height: MASK_H, channels: 1 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, 'mask.png'));

  fs.writeFileSync(path.join(OUT, 'atlas.json'), JSON.stringify(manifest, null, 2));
  const visible = union.reduce((s, v) => s + v, 0);
  console.log(`\n总计 ${Object.values(manifest.actions).reduce((s, a) => s + a.frames.length, 0)} 帧`);
  console.log(`掩膜 ${MASK_W}×${MASK_H}，可见像素 ${visible}（${(visible / union.length * 100).toFixed(1)}%）`);
  console.log(`输出目录：${OUT}`);
}

main().catch(e => { console.error('生成失败：', e); process.exitCode = 1; });
