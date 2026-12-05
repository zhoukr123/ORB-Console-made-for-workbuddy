/* 取词去视觉化 · L0 光标点取词通道静态契约（2026-11-12）。
 *
 * PART C 的核心可落地项：用 UIA 直读光标下那一个词（零截图 / 零 OCR / 零视觉），
 * 只在读不到时才回落 OCR / 视觉。这里把「通道是否真的接上」四处一起钉死，
 * 防止出现「ps1 写了、preload 没暴露、面板没接」这种半截链路。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const ps1 = read('desktop/uia-point.ps1');
const main = read('desktop/main.js');
const preload = read('desktop/preload.js');
const html = read('desktop/panel.html');

test('L0-1 点取词脚本存在且走 UIA 点取而非 OCR', () => {
  assert.ok(fs.existsSync(path.join(ORB, 'desktop/uia-point.ps1')), 'uia-point.ps1 必须存在');
  assert.ok(ps1.includes('FromPoint'), '必须 ElementFromPoint 取光标下元素');
  assert.ok(ps1.includes('RangeFromPoint'), '必须 RangeFromPoint 定位到光标文本范围');
  assert.ok(ps1.includes('ExpandToEnclosingUnit') && ps1.includes('Word'), '必须收拢到「光标下那一个词」');
  assert.ok(ps1.includes('GetText'), '必须读出词文本');
  assert.ok(ps1.includes('{"ok":true,"text":'), '命中必须回 {ok,text}');
  assert.ok(ps1.includes('{"ok":false,"reason":'), '读不到必须回 {ok:false,reason} 而非抛');
  assert.ok(!ps1.includes('Tesseract') && !ps1.includes('ocrOnce') && !ps1.includes('ocrViaBridge'),
    'L0 脚本本身不调 OCR 引擎');
});

test('L0-2 主进程注册 uia-pick 通道 + 共享取词函数 + 热键', () => {
  assert.ok(main.includes('safeHandle("uia-pick"'), '必须注册 uia-pick IPC');
  assert.ok(main.includes('async function uiaPickWord()'), '取词逻辑抽成共享函数（热键与 IPC 复用）');
  assert.ok(main.includes('async function doUiaPickHotkey()'), '必须有热键处理函数');
  assert.ok(main.includes('pick: "Control+Alt+W"'), 'HOTKEY_DEFAULTS 必须含 pick 热键');
  assert.ok(main.includes('reg(hk.pick, doUiaPickHotkey)'), '热键必须真的注册');
  assert.ok(main.includes('sendToPanel("uia-pick"'), '命中后必须把词推回面板');
  assert.ok(main.includes('uia-point.ps1'), 'IPC 必须调用点取词脚本');
});

test('L0-3 preload 暴露取词入口与订阅', () => {
  assert.ok(preload.includes('uiaPick: () => ipcRenderer.invoke("uia-pick")'), '必须暴露 uiaPick 调用');
  assert.ok(preload.includes('onUiaPick: (cb) => on("uia-pick", cb)'), '面板必须能订阅取词结果');
  assert.ok(preload.includes('onUiaPickEmpty: (cb) => on("uia-pick-empty", cb)'), '未取到也要有订阅');
});

test('L0-4 面板保留 L0 点词 + 监听主进程回推（但不再抢在框选前面）', () => {
  /* ⚠️ 2026-11-15 修订（原断言已废弃，理由必须留在这里）：
   * 原来这条锁的是「runOcrInner 最前必须是 uiaPick 尝试，命中即返回」。
   * 那条约束本身就是一个 bug：光标停在任何有字的地方（含面板自己）UIA 都读得出词，
   * 于是「框选取词」的覆盖层永远弹不出来，用户看到的正是
   * 「取词只有一下，想再划一次范围就没有了」。
   * 现在的分工是：光标点词归热键 Ctrl+Alt+W（doUiaPickHotkey，与面板无关）；
   * 面板按钮先弹覆盖层，拖 = 框选，单击 = 点词（由覆盖层判定后回 point）。
   * 具体契约见 pickAlwaysRegion.test.mjs 的 P1/P1b。
   * 这条只保留「L0 能力还在」的那部分断言。 */
  const m = html.match(/async function runOcrInner\(\)\s*\{([\s\S]*?)\n  \/\* 主进程没这条通道/);
  assert.ok(m, 'runOcrInner 应存在');
  const head = m[1];
  assert.ok(!head.includes('window.orb.uiaPick()'), 'runOcrInner 最前不许再抢答 uiaPick（见上面注释）');
  assert.ok(html.includes('window.orb.uiaPick()'), 'L0 点词能力必须还在，只是改由单击分支走');
  assert.ok(html.includes("addMsg('Orb', '取词（点词"), '点词命中要出气泡并复制');
  assert.ok(html.includes('window.orb.onUiaPick((text) => {'), '面板必须监听 onUiaPick');
  assert.ok(html.includes('window.orb.onUiaPickEmpty((reason)'), '未取到分支也要接住');
  assert.ok(html.includes('Ctrl+Alt+W'), '取词引导里要告诉用户热键');
});
