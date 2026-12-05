#!/usr/bin/env node
/* 精灵表基态对齐校验：基态图与各动作首帧必须是同一套人物锚点、同一比例。
 * 防止重新生成图集时退回「静态底图 204×628 / 动作帧 312×630」那种切换跳变。 */
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '../desktop/anim-alt');
const ATLAS = path.join(ROOT, 'atlas');
const manifest = JSON.parse(fs.readFileSync(path.join(ATLAS, 'atlas.json'), 'utf8'));

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.error('FAIL  ' + msg); } };

/** alpha>=32 的包围盒 */
function bbox(data, w, h) {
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
  if (x1 < 0) return null;
  return { w: x1 - x0 + 1, h: y1 - y0 + 1, cx: x0 + (x1 - x0 + 1) / 2, cy: y0 + (y1 - y0 + 1) / 2 };
}
async function cellBBox(file, sx = 0, sy = 0, sw = 0, sh = 0) {
  const img = sharp(file);
  if (sw && sh) img.extract({ left: sx, top: sy, width: sw, height: sh });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  return bbox(data, info.width, info.height);
}

ok(manifest.schema === 'orb-atlas/1', '帧表 schema');
ok(manifest.cell && manifest.cell.w === 452 && manifest.cell.h === 640, 'cell 规格 452×640');
ok(manifest.gutter === 4, 'cell 间 4px 透明隔离带（防有损渗色重影）');
ok(manifest.idle === 'atlas/idle.png', '基态图指向对齐后的 atlas/idle.png');
ok(manifest.align && manifest.align.mode === 'person-anchor', '按人物锚点对齐');
ok(Array.isArray(manifest.idlePool) && manifest.idlePool.length > 0, '未知动作有兜底空闲池');
ok(fs.existsSync(path.join(ROOT, 'static/pet_idle.png')), '用户原始静态图未被覆盖');
ok(fs.existsSync(path.join(ATLAS, 'idle.png')), '对齐基态图已生成');

const idle = await cellBBox(path.join(ATLAS, 'idle.png'));
ok(!!idle, '基态图有人物像素');
if (!idle) { console.log(`ALIGN_CHECK ${fail === 0 ? 'OK' : 'FAIL'}  ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }

const { w: cw, h: ch } = manifest.cell;
/* cell 四周有透明 gutter，取格子必须跳过它，否则 bbox 中心正好偏 gutter 像素。 */
const g = manifest.gutter || 0;
const stepW = cw + g * 2, stepH = ch + g * 2;
let worstCenter = 0, worstH = 0, worstW = 0;
for (const [id, act] of Object.entries(manifest.actions)) {
  const f = act.frames[0];
  ok(!!act.sheets[f.sheet], `${id} 首帧图集存在`);
  const b = await cellBBox(path.join(ATLAS, act.sheets[f.sheet]), f.col * stepW + g, f.row * stepH + g, cw, ch);
  if (!b) { ok(false, `${id} 首帧有人物像素`); continue; }
  const dx = Math.abs(b.cx - idle.cx), dy = Math.abs(b.cy - idle.cy);
  worstCenter = Math.max(worstCenter, dx, dy);
  worstH = Math.max(worstH, Math.abs(b.h - idle.h));
  worstW = Math.max(worstW, Math.abs(b.w - idle.w));
  ok(dx <= 1 && dy <= 1, `${id} 首帧人物中心对齐（dx=${dx.toFixed(1)} dy=${dy.toFixed(1)}）`);
  ok(Math.abs(b.h - idle.h) <= 30, `${id} 身高比例一致（${b.h} vs ${idle.h}）`);
  ok(Math.abs(b.w - idle.w) <= 40, `${id} 身宽比例一致（${b.w} vs ${idle.w}）`);
}

console.log(`ALIGN_CHECK ${fail === 0 ? 'OK' : 'FAIL'}  ${pass} passed, ${fail} failed`
  + `  idle=${idle.w}×${idle.h} 最大中心偏移=${worstCenter.toFixed(1)}px`);
process.exit(fail === 0 ? 0 : 1);
