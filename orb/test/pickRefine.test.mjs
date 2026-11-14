/* 取词二次筛选回归（2026-11-12/13）：框选 → 整行点选 → 字符级微调，三层收敛。
 *
 * 用户诉求：第一次划定范围后要能调整，并且能自己划定「其中哪几个字」作为最终提取范围。
 * 这里锁死三件事，防止以后被「简化」掉：
 *   ① 确认台有一个可逐字删改的微调框（#refine），预填当前勾选行的文本；
 *   ② 若用户在框里高亮选了一段，提交时只取那段（字符级定终）；否则取整框；
 *   ③ 计数区分「已选 N 字 / 已编辑 · N 字」与「已选 N / M 块」，且重框复位。
 * 另外编译一次内联脚本，保证改动没引入语法错误。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'desktop', 'pick.html'), 'utf8');

test('RF-1 确认台有字符级微调框 #refine，占位提示说明可选中一段', () => {
  assert.match(html, /<textarea\s+id="refine"/, '必须有微调框');
  assert.match(html, /id="refine"[\s\S]*?placeholder="[^"]*选中[^"]*"/, '占位要说明可选中只提取选中的字');
});

test('RF-2 进入确认台时用当前勾选的整行文本预填微调框', () => {
  assert.match(html, /function toConfirm\(/);
  assert.match(html, /refine\.value = boxes\.filter\(function \(b\) \{ return b\.on; \}\)\.map\(function \(b\) \{ return b\.text; \}\)\.join\('\\n'\)/,
    '预填 = 勾选行文本按行拼接');
  assert.match(html, /refine\.style\.display = 'block'/, '确认台要把微调框显示出来');
});

test('RF-3 提交按「高亮选区」定终：有选区只取那段，否则取整框', () => {
  assert.match(html, /refine\.selectionStart/, '要读选区起点');
  assert.match(html, /refine\.selectionEnd/, '要读选区终点');
  assert.match(html, /var t = \(s !== e\) \? v\.substring\(s, e\) : v;/, '有选区只取 substring，否则取整框');
  assert.match(html, /finish\(\{ kind: 'text', text: t \}\)/);
});

test('RF-4 计数区分「已选 N 字 / 已编辑」与「已选 N / M 块」，重框复位', () => {
  assert.match(html, /已选 ' \+ n \+ ' 字/);
  assert.match(html, /已编辑 · ' \+ n \+ ' 字/);
  assert.match(html, /已选 ' \+ n2 \+ ' \/ ' \+ boxes\.length \+ ' 块/);
  /* toRect / reset 要清空并把 refineTouched 复位，避免下一轮沿用上一轮的编辑态。 */
  assert.match(html, /refineTouched = false;/);
  /* 用户一改字就接管结果；选区变化实时刷新计数。 */
  assert.match(html, /refine\.addEventListener\('input', function \(\) \{ refineTouched = true; updateCnt\(\); \}\)/);
  assert.match(html, /refine\.addEventListener\('mouseup', updateCnt\)/);
  /* 微调框里右键保留原生菜单（粘贴用），不弹自定义框。 */
  assert.match(html, /if \(e\.target === refine\) return;/);
});

test('RF-5 内联脚本可编译（无语法错误）', () => {
  const m = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(m.length >= 1, '找不到内联脚本');
  const js = m[m.length - 1][1];
  assert.doesNotThrow(() => new vm.Script(js), 'pick.html 内联脚本存在语法错误');
});
