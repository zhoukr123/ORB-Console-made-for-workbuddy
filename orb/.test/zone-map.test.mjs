import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'desktop/anime25d/pet_anime25d.html'), 'utf8');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const life = fs.readFileSync(path.join(ROOT, 'lifeProactivity.mjs'), 'utf8');

// 1) 页面内联脚本语法
const scripts = html.match(/<script[^>]*>([\s\S]*?)<\/script>/g) || [];
let parsed = 0;
for (const s of scripts) {
  const code = s.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  if (!code.trim() || code.includes('src=')) continue;
  new Function(code);
  parsed++;
}
assert.ok(parsed > 0, '页面应有内联脚本');

// 2) ZONE_BOXES 与提示词表 / 白名单完全一致
const boxText = html.match(/var ZONE_BOXES = \[([\s\S]*?)\n  \];/)[1];
const boxes = [...boxText.matchAll(/\['([a-z0-9_]+)',\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\]/g)]
  .map(m => ({ zone: m[1], x0: +m[2], y0: +m[3], x1: +m[4], y1: +m[5] }));
assert.equal(new Set(boxes.map(b => b.zone)).size, 30, '应有 30 个 PSD 图层分区');

const tableText = bridge.match(/const TOUCH_ZONE_CONTEXT = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1];
const tableKeys = new Set([...tableText.matchAll(/^  ([a-z0-9_]+): \{/gm)].map(m => m[1]));
const whitelistSrc = life.match(/const TOUCH_ZONE_RE = \/\^\(([^)]+)\)\$\/;/)[1];
const whitelist = new RegExp('^(' + whitelistSrc + ')$');
for (const b of boxes) {
  assert.ok(tableKeys.has(b.zone), `提示词表缺少分区 ${b.zone}`);
  assert.ok(whitelist.test(b.zone), `白名单缺少分区 ${b.zone}`);
}

// 3) 典型坐标命中（视口坐标 → 画布坐标：cx=(nx-0.125)*1920, cy=ny*1920）
function hit(cx, cy) {
  for (const b of boxes) {
    if (cx >= b.x0 && cx <= b.x1 && cy >= b.y0 && cy <= b.y1) return b.zone;
  }
  return 'body';
}
const cases = [
  [685, 300, 'eye_left'], [780, 290, 'eye_right'], [740, 340, 'mouth'],
  [740, 265, 'forehead'], [670, 320, 'cheek_left'], [800, 320, 'cheek_right'],
  [740, 372, 'chin'], [700, 200, 'headwear'], [740, 300, 'front_hair'],
  [400, 300, 'back_hair_l'], [1000, 300, 'back_hair_r'], [700, 130, 'back_hair_top'],
  [745, 390, 'neck'], [600, 500, 'handwear_1'], [550, 800, 'handwear_2'],
  [500, 980, 'handwear_3'], [870, 500, 'handwear_4'], [900, 800, 'handwear_5'],
  [985, 1000, 'handwear_6'], [790, 900, 'bag'], [600, 1000, 'plush'],
  [655, 860, 'bead'], [740, 500, 'topwear_upper'], [740, 750, 'topwear_lower'],
  [700, 900, 'bottomwear_1'], [400, 1000, 'bottomwear_2'], [900, 1560, 'bottomwear_3'],
  [720, 1600, 'legwear'], [720, 1700, 'footwear'], [100, 100, 'body'],
];
for (const [cx, cy, expected] of cases) {
  assert.equal(hit(cx, cy), expected, `画布点 (${cx},${cy}) 应为 ${expected}`);
}

// 4) 身份与纯台词硬约束必须存在，且必须走不会被接地段截断的 user 文本
assert.match(bridge, /你就是 Orb，正坐在他面前/);
assert.match(bridge, /不要写动作描写、心理描写、旁白/);
assert.match(bridge, /不要让他整理你的东西/);
assert.match(bridge, /const turnText = proactiveTurnText\(it, proactiveDecision\)/);
assert.match(bridge, /chatText = prep\.turnText/);
assert.match(bridge, /const proactiveText = pTurn \? pTurn\.turnText : ""/);
assert.match(bridge, /const gb = \[proactiveContext\(it, proactiveDecision\)/);

console.log(`zone-map OK: ${parsed} 段内联脚本, ${boxes.length} 个分区, ${cases.length} 个命中用例`);
