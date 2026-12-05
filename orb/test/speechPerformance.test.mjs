/* 文本驱动表演链路回归锁（2026-11-25）
 *
 * 用户要的是「按 Agent 回复正文」驱动表情/口型/动作，不是音频驱动。
 * 本套件锁住四个环节：解析器输出 → 面板送正文 → 主进程解析并双发 → 桌宠应用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const require = createRequire(import.meta.url);
const OrbSpeech = require(path.join(ROOT, 'desktop/live2d/orbSpeech.js'));

const main = read('desktop/main.js');
const preload = read('desktop/preload.js');
const panel = read('desktop/panel.html');
const companion = read('desktop/companionMode.js');
const pet = read('desktop/pet.html');

test('SP-1 解析器：正文 → 情绪/表情/逐字口型/语义动作', () => {
  const happy = OrbSpeech.compose('太好了，我真的好开心呀！');
  assert.equal(happy.emotion, 'smile');
  assert.equal(happy.expression, 'smile');
  assert.ok(happy.lip.beats.length > 4);
  assert.ok(happy.lip.beats.some((b) => b.o > 0));
  assert.ok(happy.lip.beats.some((b) => b.o === 0));    // 字间闭合/标点停顿

  const ask = OrbSpeech.compose('你觉得这样可以吗？');
  assert.equal(ask.gesture.gesture, 'curious_tilt');

  const comfort = OrbSpeech.compose('别难过，抱抱，没事的。');
  assert.equal(comfort.gesture.gesture, 'comfort_nod');

  const sleepy = OrbSpeech.compose('我困了，晚安。');
  assert.equal(sleepy.gesture.gesture, 'tired_sigh');
});

test('SP-2 面板在任务成功/陪伴对话完成时送最终正文，且同一文本去重', () => {
  assert.match(preload, /speechPerformance: \(payload\) => ipcRenderer\.send\("speech-performance"/);
  /* 2026-12-02：正文可附隐藏 motion 标记，函数升为两参数；断言跟着签名走。 */
  assert.match(panel, /function orbSpeechPerformance\(text, motion\)/);
  assert.match(panel, /now - lastSpeechAt < 4000/);
  assert.match(panel, /orbSpeechPerformance\(txt, motionFromText\)/);
  assert.match(companion, /window\.orbSpeechPerformance\(finalText\)/);
});

test('SP-3 主进程复用 character-expression 通道，向球与桌宠双发', () => {
  assert.match(main, /const OrbSpeech = require\("\.\/live2d\/orbSpeech\.js"\)/);
  const h = main.slice(main.indexOf('ipcMain.on("speech-performance"'), main.indexOf('ipcMain.on("speech-performance"') + 900);
  assert.match(h, /OrbSpeech\.compose\(text/);
  assert.match(h, /sendToAvatar\("character-expression"/);
  /* 2026-12-02：motion DSL 校验后随 character-expression 一起下发。 */
  assert.match(h, /motionDsl/);
  assert.match(h, /gesture: perf\.gesture/);
  assert.match(h, /lip: perf\.lip/);
});

test('SP-4 桌宠按 via=text 应用：表情混音 + 语义动作 + 逐字口型', () => {
  assert.match(pet, /onEvent\('onCharacterExpression'/);
  const h = pet.slice(pet.indexOf("onEvent('onCharacterExpression'"), pet.indexOf("onEvent('onCharacterExpression'") + 1400);
  assert.match(h, /p\.via === 'text'/);
  assert.match(h, /startLip\(p\.lip\)/);
  assert.match(h, /setExpression\(\[\[expressionIdToKey\(id\), 0\.95\]\], 2600\)/);
  assert.match(h, /playSpeechGesture\(p\.gesture\)/);
  assert.match(pet, /const GESTURE_MOTION = \{/);
  assert.match(pet, /const lv = lipValue\(now\)/);
  assert.match(pet, /setParamById\('ParamMouthOpenY', clampN\(lv, 0, 1\)\)/);
});
