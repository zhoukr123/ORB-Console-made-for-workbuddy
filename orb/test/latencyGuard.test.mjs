/* 首字时延回归（2026-11-13）。用户当面对质「700ms 首字」：此前那数是假模型下的
 * 管道时延，不是真机首 token。这里锁三件事，防止再拿假数字当承诺：
 *   ① 流式端点有真机 TTFT 埋点（首 delta 到达耗时 → 日志 + done 帧 ttftMs）；
 *   ② 只读伙伴态也允许**轻预热**（spawn --help 只加载二进制，不调模型/不执行工具）；
 *   ③ 内置档 prefill 有账可查：历史裁到最近 4 句×240 字，并记录 sys/prompt 字符数。
 * 另外锁一条正确性：授权态必须排在接地段靠前，避免超长时被尾部截断又谎称未授权。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');
const cm = read('desktop/companionMode.js');

const fn = bridge.slice(bridge.indexOf('async function callBuiltinCompanionChat'), bridge.indexOf('async function spawnOnce('));
const grounding = bridge.slice(bridge.indexOf('function groundingForChat'), bridge.indexOf('function noteUserReturn'));

test('TTFT-1 流式端点记录真机首 delta 耗时，并写进 done 帧 ttftMs', () => {
  assert.match(bridge, /\[cmp-stream\] 首字/, '首个 delta 必须落日志');
  assert.match(bridge, /ttftMs: tFirstDelta \|\| null/, 'done 帧要带 ttftMs 供前端/审计复核');
  assert.match(bridge, /if \(obj && obj\.type === "delta" && !tFirstDelta\)/, '只在第一个 delta 计时');
});

test('TTFT-2 只读伙伴态也允许轻预热（spawn --help，不调模型不执行工具）', () => {
  assert.match(bridge, /function prewarmCliLight/, '必须有轻预热函数');
  assert.match(bridge, /"--help"/, '轻预热用 --help，只加载二进制');
  /* 端点：只读时走轻预热，而不是整段跳过。 */
  assert.match(bridge, /if \(ro\) prewarmCliLight\(false\);[\s\S]{0,80}else prewarmCli\(false\);/, '只读态也要预热');
  assert.doesNotMatch(bridge, /if \(!ro\) prewarmCli\(false\);\s*\n\s*send\(res, 200, \{ ok: true, warm, readOnly: ro, skipped: ro/, '不得再整段跳过');
});

test('TTFT-3 内置档 prefill 有账：历史 4×240 裁剪 + sys/prompt 字符日志', () => {
  assert.match(fn, /HIST_MSG_MAX = 4, HIST_CHAR_MAX = 240/, '历史裁剪常量');
  assert.match(fn, /\.slice\(-HIST_MSG_MAX\)/, '只喂最近 4 句');
  assert.match(fn, /\[cmp\] prefill sys=/, '必须记录 prefill 字符数，供真机复盘');
});

test('TTFT-4 授权态前置，避免超长接地段被尾部截断后又谎称未授权', () => {
  /* 2026-11-13：认知层在授权态之后插了两段（自传索引 / 用户模型），
     授权态的位置不变 —— 仍是「仅次于策略 / 会话时间」的靠前段。 */
  assert.match(grounding, /const parts = \[st\.block, timeBlock, authBlock, pm, selfBlock, umBlock, g\.block, evBlock, intBlock, thBlock, seen\]/,
    '授权态必须排在接地段靠前（仅次于策略与会话时间），不能排到最后');
  assert.ok(grounding.indexOf('authBlock, pm') < grounding.indexOf('g.block, evBlock'),
    '授权态要早于记忆资料、屏幕观察与屏幕证据');
});

test('TTFT-5 面板进伙伴态即触发一次预热', () => {
  assert.match(cm, /\/api\/wb-prewarm/, '进伙伴态要触发预热');
  assert.match(cm, /if \(next === COMPANION\) \{[\s\S]{0,220}wb-prewarm/, '在切换成功的伙伴分支里触发');
});
