/* 翻译模型页（设置 › 通道 › 翻译模型）链路锁（2026-11-18）。
 *
 * 需求：通道页绘图模型下方新增"翻译模型"页，用户填一个 OpenAI 兼容接口
 * （地址/模型名/Key）；留空则跟随控制台主线路。绘图页加"测主力/测备选"，
 * 翻译页加"测试"。本套件静态锁定四层接线，防止某一层漏接变成空壳按钮。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "desktop/panel.html"), "utf8");
const main = fs.readFileSync(path.join(ROOT, "desktop/main.js"), "utf8");
const preload = fs.readFileSync(path.join(ROOT, "desktop/preload.js"), "utf8");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

test('TR-1 UI：翻译页在绘图页下方，单接口字段 + 测试按钮齐全', () => {
  const imgBox = html.indexOf('id="image-tool-box"');
  const trBox = html.indexOf('id="translate-tool-box"');
  const barBox = html.indexOf('划词工具条', trBox);
  assert.ok(imgBox > 0 && trBox > imgBox && barBox > trBox,
    '顺序必须是 绘图模型 → 翻译模型 → 划词工具条');

  const seg = html.slice(trBox, trBox + 2200);
  for (const id of ['tr-base', 'tr-model', 'tr-key', 'tr-test', 'tr-save', 'tr-clear', 'tr-refresh']) {
    assert.ok(seg.includes('id="' + id + '"'), '缺元素 ' + id);
  }
  assert.match(seg, /跟随控制台主线路/, '必须写明留空行为');
  assert.match(seg, /只需准备<b>一个<\/b>接口/, '必须说明只需一个接口');
});

test('TR-2 绘图测试按钮：保存键左侧有测主力/测备选', () => {
  const imgBox = html.slice(html.indexOf('id="image-tool-box"'), html.indexOf('id="translate-tool-box"'));
  const iTestP = imgBox.indexOf('id="im-test-p"');
  const iTestB = imgBox.indexOf('id="im-test-b"');
  const iSave = imgBox.indexOf('id="im-save"');
  assert.ok(iTestP > 0 && iTestB > iTestP && iSave > iTestB,
    '按钮顺序必须是 测主力 → 测备选 → 保存绘图配置');
  assert.match(imgBox, /测主力/);
  assert.match(imgBox, /测备选/);
});

test('TR-3 主进程：独立配置文件 + 三个 IPC + 桥环境变量注入', () => {
  assert.match(main, /function translationFile\(\)/, '独立配置文件路径');
  assert.match(main, /translation-model\.json/, '与桥读取的同名');
  for (const ipc of ['translation-get', 'translation-set', 'translation-clear']) {
    assert.ok(main.includes('safeHandle("' + ipc + '"'), '缺 IPC ' + ipc);
  }
  assert.match(main, /ORB_TRANSLATION_FILE: translationFile\(\)/, '路径要注入桥环境');
  assert.match(main, /configured:\s*!!\(c\.baseUrl && c\.model && c\.key\)/, '三者齐全才算已配置');
});

test('TR-4 preload：面板能调到三个 IPC', () => {
  for (const fn of ['translationGet', 'translationSet', 'translationClear']) {
    assert.ok(preload.includes(fn + ':'), 'preload 未暴露 ' + fn);
  }
});

test('TR-5 桥：读独立配置，优先级 测试显式 > 翻译页 > persona 自定义 > 主线路', () => {
  assert.match(bridge, /function readTranslationModel\(\)/);
  assert.match(bridge, /ORB_TRANSLATION_FILE/, '桥从环境变量读路径');
  assert.match(bridge, /readTranslationModel\(\) \|\| readCustomModel\(\)/,
    '翻译页配置优先于 persona 自定义模型');
  assert.match(bridge, /explicitCustom[\s\S]{0,200}\? explicitCustom/,
    '测试显式接口优先级最高');
  assert.match(bridge, /if \(!baseUrl \|\| !model \|\| !key\) return null/,
    '三者缺一视为未配置，回落主线路');
});

test('TR-6 测试按钮真实调用：绘图走 image-gen，翻译走 /api/translate 带 custom', () => {
  assert.match(html, /post\('\/api\/companion\/image-gen', \{\s*enabled: true, slot: cfg, apiKey: key/,
    '绘图测试用当前槽位真实生图');
  assert.match(html, /post\('\/api\/translate', body\)/, '翻译测试真实调用翻译端点');
  assert.match(html, /body\.custom =/, '翻译测试把当前填的接口透传给桥');
  assert.match(bridge, /body\.custom[\s\S]{0,80}\? body\.custom : null/,
    '桥端点要接收测试透传的 custom');
});
