/* 2026-11-20 回归锁：视觉模型返回的 <think> 思考块不得混进图片描述。
 *
 * 用户截图实测：读图成功后，伙伴态 AI 复述出
 *   「<think>用户现在需要客观描述图片里的内容，不能推测编造…</think>」
 * 根因两条：
 *   ① callSlot 直接返回模型的 content，glm-4.1v-thinking-flash 把推理过程拼在正文前；
 *   ② 用户在视觉槽位配的 enable_thinking:false 存在 s.extra，但 callSlot 只取
 *      preset.extra（provider 预设），槽位配置从未生效。
 * 另：用户要求「测试成功即视为保存」—— 测主力/测备选通过后自动把 Key 落盘。
 *
 * 测试方式：stripThink 是渲染层闭包函数，用源码抽取 + new Function 做行为测试；
 * 其余用静态接线锁（依赖 panel 渲染上下文，不搭 jsdom）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');
const cmp = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

/* 从 panel.html 精确抽出 stripThink 函数体，直接执行——测的是真代码，不是副本。 */
const fnStart = panel.indexOf('function stripThink(text) {');
assert.ok(fnStart > 0, '找不到 stripThink 定义');
const fnEnd = panel.indexOf('\n}', fnStart);
assert.ok(fnEnd > fnStart, '找不到 stripThink 结束');
const stripThink = new Function('text', panel.slice(fnStart + 'function stripThink(text) {'.length, fnEnd));

test('VT-1 stripThink：剥掉完整 <think>…</think> 块，只留正文', () => {
  const raw = '<think>用户需要描述图片，先看文字…</think>这是一张 GTA6 发售信息的截图。';
  assert.equal(stripThink(raw), '这是一张 GTA6 发售信息的截图。');
});

test('VT-2 stripThink：多行思考块 + 大小写 + 属性标签都能剥', () => {
  const raw = '<THINK class="x">第一行\n第二行</THINK>\n正文内容';
  assert.equal(stripThink(raw), '正文内容');
});

test('VT-3 stripThink：未闭合 think（length 截断）整段丢弃', () => {
  const raw = '<think>推理到一半就被截断了，没有正文';
  assert.equal(stripThink(raw), '');
});

test('VT-4 stripThink：无 think 的正常内容原样保留（折叠空白）', () => {
  assert.equal(stripThink('  一张   PNG 图片  '), '一张 PNG 图片');
});

test('VT-5 stripThink：孤立闭合标签 + 纯思考不应崩溃', () => {
  assert.equal(stripThink('</think>正文'), '正文');
  assert.equal(stripThink(''), '');
  assert.equal(stripThink(null), '');
});

test('VT-6 callSlot 用合并后的 extra（槽位配置覆盖预设），并剥离 think', () => {
  assert.match(panel, /function slotExtra\(slot\)/, '缺少 slotExtra 合并函数');
  /* 合并顺序：预设打底在前、槽位覆盖在后（...s.extra 在后） */
  assert.match(panel, /\{\s*\.\.\.\(preset\.extra \|\| \{\}\),\s*\.\.\.\(s\.extra \|\| \{\}\)\s*\}/,
    'extra 必须预设打底、槽位覆盖，否则用户配的 enable_thinking:false 仍丢失');
  /* callSlot 内必须用 slotExtra，而不是旧的错误写法 preset.extra */
  const from = panel.indexOf('async function callSlot(');
  const to = panel.indexOf('\n/**', from);
  const body = panel.slice(from, to);
  assert.doesNotMatch(body, /extra: preset\.extra/, 'callSlot 不能再只取 preset.extra');
  assert.match(body, /extra: slotExtra\(slot\)/, 'callSlot 必须用合并后的 extra');
  assert.match(body, /const text = stripThink\(rawText\)/, 'callSlot 返回前必须剥离 think');
});

test('VT-7 companionAttachBlock 对 desc 做终极防御性剥离', () => {
  const from = cmp.indexOf('async function companionAttachBlock(');
  assert.ok(from > 0, '找不到 companionAttachBlock');
  const to = cmp.indexOf('\n  /*', from + 50);
  const body = cmp.slice(from, to > from ? to : from + 6000);
  assert.ok(/<\/think\s*>/.test(body) && body.includes('replace(/<think'),
    '附件块必须防御性剥离 think 块（含完整闭合与未闭合两种）');
});

test('VT-8 测试成功后自动保存：测主力/测备选调用 setVision 落盘 Key', () => {
  const from = panel.indexOf("document.getElementById(pre + '-test').addEventListener('click'");
  assert.ok(from > 0, '找不到测试按钮 handler');
  const to = panel.indexOf('\n}', from);
  const body = panel.slice(from, to);
  assert.match(body, /await window\.orb\.setVision\(patch\)/, '测试成功后必须调用 setVision 落盘');
  assert.match(body, /if \(typed\)/, '只在输入框填了新 Key 时才自动保存，避免空值覆盖');
  assert.match(body, /extra: slotExtra\(slot\)/, '测试按钮也要用合并后的 extra');
  assert.match(body, /配置已自动保存/, '应有明确的自动保存提示');
});
