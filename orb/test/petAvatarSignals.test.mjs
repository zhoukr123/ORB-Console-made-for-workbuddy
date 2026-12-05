/* 桌宠交互信号双发回归锁（2026-11-23）
 *
 * 桌宠与悬浮球是同一个「形象」的两种呈现。main.js 此前 6 类交互信号
 * （busy/recv/gesture/character-expression/motion/panel-state）只发 ball，
 * 开桌宠后 pet.html 的 onEvent 订阅全部收不到 → 思考/点头/手势/表情/动效/
 * 面板状态静默失效。本套件锁住：双发函数存在、6 类信号全走它、通道名对齐。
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

const SIGNALS = ['busy', 'recv', 'gesture', 'character-expression', 'motion', 'panel-state'];

test('AS-1 sendToAvatar 同时发悬浮球与桌宠窗', () => {
  const fn = slice(main, 'function sendToAvatar(', 400);
  assert.match(fn, /sendToBall\(channel, payload\)/);
  assert.match(fn, /petWin && !petWin\.isDestroyed\(\)/);
  assert.match(fn, /petWin\.webContents\.send\(channel, payload\)/);
});

test('AS-2 六类交互信号全部改走 sendToAvatar', () => {
  for (const ch of SIGNALS) {
    assert.match(main, new RegExp(`sendToAvatar\\("${ch}"`), `通道 ${ch} 未走双发`);
  }
  /* 不能有残留：这些通道若还直接 sendToBall，桌宠仍收不到。 */
  for (const ch of SIGNALS) {
    assert.doesNotMatch(main, new RegExp(`sendToBall\\("${ch}"`), `通道 ${ch} 仍有单发残留`);
  }
});

test('AS-3 通道名与主进程发送端、preload 订阅端三方对齐', () => {
  const subs = {
    busy: 'onBusy', motion: 'onMotion', recv: 'onRecv', gesture: 'onGesture',
    'character-expression': 'onCharacterExpression', 'panel-state': 'onPanelState',
  };
  for (const [ch, api] of Object.entries(subs)) {
    assert.ok(pet.includes(`onEvent('${api}'`), `pet.html 未订阅 ${api}`);
    assert.match(preload, new RegExp(`${api}: \\(cb\\) => on\\("${ch}", cb\\)`), `preload ${api} 通道名不符`);
  }
});

test('AS-4 非交互信号仍保留单发，不无谓打扰桌宠', () => {
  /* character / avatar / character-frame 是球专用的 GIF/帧通道，pet 不订阅，
     保持 sendToBall 单发，避免给桌宠灌无用数据。 */
  assert.match(main, /sendToBall\("character"/);
  assert.match(main, /sendToBall\("avatar"/);
  assert.match(main, /sendToBall\("character-frame"/);
});
