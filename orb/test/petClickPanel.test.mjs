/* 桌宠「角色身上单击左键调起控制面板」回归锁（2026-11-22）
 *
 * 取代此前的悬停方案。锁五条：
 *   ① 悬停计时器与右键抑制标志彻底清掉，pet-interactive 只剩鼠标租约；
 *   ② 角色身上单击命中后调 window.orb.openPanel()；
 *   ③ 拖动后的 click 被 suppressClick 先拦掉，不会误弹面板；
 *   ④ 角色外点击直接 return，右键走 contextmenu 不弹面板；
 *   ⑤ 复用悬浮球现成的 panel-open 入口，不新增 IPC。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const main = read('desktop/main.js');
const pet = read('desktop/pet.html');
const preload = read('desktop/preload.js');

const slice = (src, mark, len) => {
  const i = src.indexOf(mark);
  assert.ok(i >= 0, `找不到片段起点: ${mark}`);
  return src.slice(i, i + len);
};

/* 取一整个事件处理器：从头到 `\n  });`。固定长度切片的锁会被"处理器里新加逻辑"撑破
   （v5 在 click 里加了连戳计数，openPanel 就被挤出 700 窗口），这里按结构取到结尾。 */
const handler = (src, mark) => {
  const i = src.indexOf(mark);
  assert.ok(i >= 0, `找不到处理器起点: ${mark}`);
  const j = src.indexOf('\n  });', i);
  assert.ok(j > i, `找不到处理器结尾: ${mark}`);
  return src.slice(i, j);
};
const clickHandler = () => handler(pet, "body.addEventListener('click'");

test('CP-1 悬停计时器与右键抑制标志已清理，pet-interactive 只做租约', () => {
  for (const dead of ['PET_HOVER_OPEN_MS', 'petHoverOpenTimer', 'clearPetHoverOpen', 'petMenuOpen']) {
    assert.equal(main.includes(dead), false, `残留悬停方案代码: ${dead}`);
  }
  const fn = slice(main, 'ipcMain.on("pet-interactive"', 600);
  assert.match(fn, /petWantedMouse = !!on;/);
  assert.match(fn, /applyPetMouse\(\);/);
  assert.doesNotMatch(fn, /openPanel\(/);
  assert.doesNotMatch(fn, /setTimeout\(/);
});

test('CP-2 角色身上单击命中后调起控制面板', () => {
  const click = clickHandler();
  assert.match(click, /pointHitsAvatar\(e\.clientX, e\.clientY\)/);
  /* v4 起 paramFeedback 带第 2 参（动作/表情/时长），这里只锁"命中后给了触摸反馈"。 */
  assert.match(click, /paramFeedback\('touch'/);
  assert.match(click, /window\.orb\.openPanel\(\)/);
  assert.ok(click.indexOf('suppressClick') < click.indexOf('openPanel()'),
    'suppressClick 必须排在弹面板之前');
});

test('CP-3 拖动后的 click 被抑制，不会误弹面板', () => {
  const up = slice(pet, 'window.orb.petMove({ phase: \'end\' })', 320);
  assert.match(up, /suppressClick = true/);
  assert.match(up, /> 4/, '位移阈值仍在');
  const click = clickHandler();
  assert.match(click, /if \(suppressClick\) \{ suppressClick = false; return; \}/);
});

test('CP-4 角色外点击不响应，右键只弹菜单不弹面板', () => {
  const click = clickHandler();
  assert.match(click, /if \(!pointHitsAvatar\(e\.clientX, e\.clientY\)\) return;/);
  const ctx = slice(pet, "body.addEventListener('contextmenu'", 700);
  assert.match(ctx, /if \(!pointHitsAvatar\(e\.clientX, e\.clientY\)\) return;/);
  assert.match(ctx, /window\.orb\.petContext\(/);
  assert.doesNotMatch(ctx, /openPanel\(/);
});

test('CP-5 复用悬浮球 panel-open 入口，无新增 IPC', () => {
  assert.match(preload, /openPanel: \(\) => ipcRenderer\.send\("panel-open"\)/);
  assert.match(main, /ipcMain\.on\("panel-open", \(\) => openPanel\(\)\)/);
  const close = slice(main, 'function closePet(', 500);
  assert.doesNotMatch(close, /HoverOpen|petMenuOpen/);
});
