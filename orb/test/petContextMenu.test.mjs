/* 桌宠右键菜单回归锁（2026-11-22）
 *
 * 用户要的是「右键桌宠形象时，调出之前右键控制台图标弹出的选项」。
 * 实现方式是复用悬浮球那一份菜单模板，而不是复制一份会漂移的新菜单。
 * 本套件锁五条：
 *   ① 菜单函数可指定目标窗口与弹出坐标，悬浮球无参调用行为不变；
 *   ② 桌宠 IPC 把 petWin + 光标坐标交给同一函数；
 *   ③ preload 暴露 petContext；
 *   ④ 页面只在角色身上拦右键，角色外不 preventDefault（继续穿透给下层窗口）；
 *   ⑤ 菜单弹起期间续租鼠标，避免瞬间被租约判成穿透。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const main = read('desktop/main.js');
const preload = read('desktop/preload.js');
const pet = read('desktop/pet.html');

const slice = (src, mark, len) => {
  const i = src.indexOf(mark);
  assert.ok(i >= 0, `找不到片段起点: ${mark}`);
  return src.slice(i, i + len);
};

test('CM-1 菜单函数支持目标窗口与坐标，悬浮球原有入口不变', () => {
  const fn = slice(main, 'function showContextMenu(', 6500);
  assert.match(fn, /function showContextMenu\(win = null, pos = null\)/);
  assert.match(fn, /const target = win \|\| ball/, '不传窗口时仍指向悬浮球');
  assert.match(fn, /menu\.popup\(popup\)/, '不能再硬编码 popup 到 ball');
  assert.match(fn, /popup\.x = Math\.round\(pos\.x\)/, '坐标要取整后锚在光标处');
  assert.match(main, /ipcMain\.on\("ball-context", \(\) => showContextMenu\(\)\)/,
    '悬浮球右键仍是无参调用，行为不能变');
});

test('CM-2 桌宠右键 IPC 复用同一菜单函数，传入 petWin 与光标坐标', () => {
  const ipc = slice(main, 'ipcMain.on("pet-context"', 500);
  assert.match(ipc, /showContextMenu\(petWin, p && Number\.isFinite\(p\.x\) \? p : null\)/);
  assert.match(ipc, /if \(!petWin \|\| petWin\.isDestroyed\(\)\) return;/);
});

test('CM-3 preload 暴露 petContext 通道', () => {
  assert.match(preload, /petContext:\s*\(p\)\s*=>\s*ipcRenderer\.send\("pet-context",\s*p\s*\|\|\s*\{\}\)/);
});

test('CM-4 只在角色身上拦右键；角色外不拦，继续穿透给下层窗口', () => {
  const cm = slice(pet, "body.addEventListener('contextmenu'", 700);
  assert.match(cm, /if \(!pointHitsAvatar\(e\.clientX, e\.clientY\)\) return;/);
  assert.match(cm, /e\.preventDefault\(\)/);
  assert.match(cm, /window\.orb\.petContext\(\{ x: e\.clientX, y: e\.clientY \}\)/);
  assert.ok(cm.indexOf('pointHitsAvatar') < cm.indexOf('preventDefault'),
    '必须先判命中再拦默认事件，否则透明区域右键会被吞');
});

test('CM-5 菜单弹起期间续租鼠标，避免被 1.5s 租约误判成穿透', () => {
  const cm = slice(pet, "body.addEventListener('contextmenu'", 700);
  assert.match(cm, /reportInteractive\(true\)/);
});
