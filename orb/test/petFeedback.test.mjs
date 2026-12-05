/* 桌宠交互反馈回归锁（2026-11-23）
 * ① busy 期间的 think/done 必须有可见的参数反馈（此前 tick 无分支，零反馈）；
 * ② 手势/表情共用一份映射表（此前两份复制粘贴，改一处漏一处）；
 * ③ fail 第三参数必须落到提示（此前两处调用传了第三参被静默丢弃）；
 * ④ smile 死变量已清除（从未赋正值，分支永不执行）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pet = fs.readFileSync(path.join(ROOT, 'desktop/pet.html'), 'utf8');

test('PF-1 busy 期间 think/done 有可见参数反馈分支', () => {
  assert.match(pet, /feedbackKind === 'think'/);
  assert.match(pet, /feedbackKind === 'done'/);
  /* v4 起统一走 setParamById（按真实参数 ID 写，兼容 2.1/4 两套命名），锁意图不变。
     v6 起叠加类写入改成 addParamById（基线+增量）：think 的歪头是叠加量，
     所以这里同时接受两种写法，锁的仍是"think 会歪头、会抬眼"这一意图。 */
  assert.match(pet, /(setParamById|addParamById)\('ParamAngleY'[^\n]*k \* 16\)/, 'think 应歪头');
  assert.match(pet, /setParamById\('ParamEyeBallY'[^\n]*k \* 0\.6\)/, 'think 应抬眼');
});

test('PF-2 手势与表情共用单一映射表', () => {
  assert.equal((pet.match(/EXPR_MAP\s*=/g) || []).length, 1, '只有一份映射表');
  assert.doesNotMatch(pet, /function mapExpr[\s\S]{0,200}const m = \{/, 'mapExpr 不再自带第二份表');
  /* onGesture 已改成 onEvent('onGesture', ...) 的多行处理器，按"同一处理器内调用 mapExpr"锁。 */
  assert.match(pet, /onEvent\('onGesture',[\s\S]{0,260}paramFeedback\(mapExpr\(id\)\)/);
  /* 位置窗口按真实处理器长度放宽到 900 字符：onCharacterExpression 处理器中间
     有一段逐字口型/文本驱动的中文注释（约 726 字符才走到 mapExpr），代码本身
     仍是"同一个处理器里调 mapExpr"。窗口太小会把这条正确的链判成失败。
     这里锚定真实的 onEvent 注册（不是开头注释里提到的名字），避免假阳性。 */
  assert.match(pet, /onEvent\('onCharacterExpression'[\s\S]{0,900}mapExpr/);
  assert.doesNotMatch(pet, /const map = \{ nod:/, 'onGesture 内不再建局部表');
});

test('PF-3 fail 支持第三参数且确实写入提示', () => {
  assert.match(pet, /const fail = \(title, msg, extra\) =>/);
  assert.match(pet, /hintMsg\.textContent = msg \+ \(extra \?/);
  /* 两处原本丢弃第三参的调用仍在传，现在不再丢。 */
  assert.equal((pet.match(/fail\([^;]+确认包内 model3\.json[^;]+\)/gs) || []).length >= 1, true);
});

test('PF-4 smile 死变量已清除', () => {
  assert.doesNotMatch(pet, /smile\s*>=\s*0|smile > 0|let gazeX[^\n]*smile/);
});

/* 2026-12-01：用户反馈「开启时未播放对应动图」「播放逻辑要和 Q 版一致」。
   锁的是 Q(anim) 与 sprite 共用同一份开启首演 + 同一个动效开关判据，
   避免以后只给 Canvas 加闸门（或只给 GIF 加首演）又回到不一致。 */
test('PF-5 开启首演与动效开关在 Q/sprite 两档同源', () => {
  assert.equal((pet.match(/function playBootGreet\(\)/g) || []).length, 1, '开启首演只有一份实现');
  assert.equal((pet.match(/playBootGreet\(\);/g) || []).length, 2, 'anim/sprite 加载完成都接入首演');
  assert.equal((pet.match(/const kind = pool\.includes\('greet'\) \? 'greet' : pool\[0\]/g) || []).length, 2, '两档都优先 greet');
  assert.match(pet, /function animPlay\(kind, holdMs\) \{[\s\S]{0,120}if \(!animImg \|\| !motionAllowed\(\)\) return false;/, 'GIF 档受动效开关约束');
  assert.match(pet, /function spritePlay\(kind, holdMs\) \{[\s\S]{0,120}if \(!spriteMode \|\| !spriteAtlas \|\| !motionAllowed\(\)\) return false;/, 'Canvas 档受同一开关约束');
});
