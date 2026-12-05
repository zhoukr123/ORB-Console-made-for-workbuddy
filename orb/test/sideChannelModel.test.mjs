/* 旁路 CLI 跟随主线路模型（2026-11-18）。
 *
 * 根因：台词生成 / 划词翻译的 CLI 兜底只读 WB_MODEL（环境变量通常为空），
 * 于是回落 CLI 默认档，个人中心出现用户没选过的 hy4 扣费。主线路派发
 * (runWorkbuddy) 明明已选定模型（含 custom-local 解析），却没让旁路复用。
 *
 * 本套件锁死：主线路定档会记进 lastDispatchModel；旁路一律经 effectiveModel
 * 取「显式 > 主线路记忆 > 环境变量」，再也不裸用 WB_MODEL。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

const noteDef = bridge.slice(
  bridge.indexOf("let lastDispatchModel"),
  bridge.indexOf("let lastDispatchModel") + 700);

test('SM-1 主线路定档写入记忆：useModel 之后 noteDispatchModel', () => {
  assert.match(noteDef, /let lastDispatchModel = ""/, '要有主线路模型记忆变量');
  assert.match(noteDef, /function noteDispatchModel\(model\)/, '要有记录函数');
  assert.match(noteDef, /function effectiveModel\(explicit\)/, '要有统一取值函数');
  assert.match(noteDef, /lastDispatchModel \|\| WB_MODEL/, '优先级：主线路记忆高于环境变量');
  assert.match(noteDef, /String\(explicit \|\| ""\)\.trim\(\) \|\| lastDispatchModel/, '优先级：显式最高');

  const rw = bridge.slice(bridge.indexOf('async function runWorkbuddy'),
    bridge.indexOf('async function runWorkbuddy') + 4000);
  assert.match(rw, /noteDispatchModel\(useModel\);/,
    '主线路在 useModel 定档后必须记账，旁路才能跟随');
});

test('SM-2 台词 CLI 兜底跟随主线路，不再裸用 WB_MODEL', () => {
  const pb = bridge.slice(bridge.indexOf('async function runPersonaBundle'),
    bridge.indexOf('async function runPersonaBundle') + 6500);
  assert.match(pb, /effectiveModel\(a && a\.model\)/,
    '台词兜底要经 effectiveModel 取主线路模型');
  assert.doesNotMatch(pb, /\.\.\.\(\(WB_MODEL \|\| ""\)\.trim\(\) \? \["--model"/,
    '不许再直接读 WB_MODEL 当默认档');
});

test('SM-3 翻译 CLI 兜底跟随主线路，且端点透传 model', () => {
  const tr = bridge.slice(bridge.indexOf('async function runTranslate'),
    bridge.indexOf('async function runTranslate') + 4000);
  assert.match(tr, /async function runTranslate\(text, model = "", explicitCustom = null\)/, '翻译签名要收 model 与测试用显式接口');
  assert.match(tr, /effectiveModel\(model\)/, '翻译兜底要经 effectiveModel');
  assert.doesNotMatch(tr, /\.\.\.\(\(WB_MODEL \|\| ""\)\.trim\(\) \? \["--model"/,
    '不许再直接读 WB_MODEL 当默认档');

  assert.match(bridge, /await runTranslate\(\s*String\(\(body && body\.text\) \|\| ""\),\s*String\(\(body && body\.model\) \|\| ""\),/,
    '/api/translate 要把 body.model 与 body.custom 透传给 runTranslate');
});

test('SM-4 主派发出口仍以本次 model 优先（不被记忆覆盖）', () => {
  /* 两个主派发出口是"本次 model || WB_MODEL"，不能被新记忆逻辑改写。 */
  assert.match(bridge, /\.\.\.\(\(model \|\| WB_MODEL\)\.trim\(\) \? \["--model", \(model \|\| WB_MODEL\)\.trim\(\)\] : \[\]\)/);
});
