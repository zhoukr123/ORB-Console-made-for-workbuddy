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

test('TTFT-2 轻预热随时可用（spawn --help，不调模型不执行工具）', () => {
  assert.match(bridge, /function prewarmCliLight/, '必须有轻预热函数');
  assert.match(bridge, /"--help"/, '轻预热用 --help，只加载二进制');
  /* 2026-11-16：预热端点改成「形态 + 显式 light 二选一」。
     只读态一律轻；非只读态默认仍是完整预热（保持既有行为），
     但允许调用方显式要 light —— 助理态的那些触发点全走 light，
     提速绝不能靠偷偷调一次 `-p ok` 去花用户积分。 */
  assert.match(bridge, /const wantLight = ro \|\| \(body && body\.light === true\);/, '只读或显式 light 走轻预热');
  assert.match(bridge, /if \(wantLight\) prewarmCliLight\(false\);/, '轻预热分支存在');
  assert.match(bridge, /else prewarmCli\(false\);/, '非 light 仍走完整预热（行为不变）');
  assert.doesNotMatch(bridge, /if \(!ro\) prewarmCli\(false\);\s*\n\s*send\(res, 200, \{ ok: true, warm, readOnly: ro, skipped: ro/, '不得再整段跳过');
  /* 派活前兜底：一次任务都不预热的话，第一单必然吃满冷启动。 */
  assert.match(bridge, /prewarmCliLight\(false\);\s*\n\s*\/\* prefill 账/, '派活前要兜底轻预热');
});

test('TTFT-3 内置档 prefill 有账：分层上下文裁剪 + sys/prompt 字符日志', () => {
  assert.match(fn, /HIST_CHAR_MAX = 240/, '单句裁剪上限仍在');
  assert.match(fn, /buildContext\(hist, \{ query: prompt, recentMax: 4, recallMax: 2 \}\)/,
    '历史改走分层压缩：最近原文 + 摘要 + 查询召回');
  assert.match(fn, /ctx\.recent/, '只取最近窗口原文');
  assert.match(fn, /\[cmp\] prefill sys=/, '必须记录 prefill 字符数，供真机复盘');
});

test('TTFT-4 授权态前置，避免超长接地段被尾部截断后又谎称未授权', () => {
  /* 2026-11-13：认知层在授权态之后插了两段（自传索引 / 用户模型），
     授权态的位置不变 —— 仍是「仅次于策略 / 会话时间」的靠前段。
     2026-11-14：建议时机门（advBlock）追加在**最尾部** —— 它允许被截断
     （截断就等于没提醒，不比现状差），而授权态绝不能排到后面去。
     2026-11-16：capBlock（能力自述）紧跟 authBlock —— 它是授权态的推论（
     「被授权了什么」→「所以能做什么」），两段拆开会让模型看到割裂的信息；
     它排在 authBlock 之后，不挤掉授权态的靠前位置。 */
  /* 2026-11-16 下半天：sleepBlk（作息额度）紧跟在 st.block 后面。
     它和策略段是同一类东西（「这一句该怎么做」），而且要能被截断 ——
     截断等于这一轮不提睡，比保留更安全，所以放在最靠前的可截断位置。 */
  assert.match(grounding, /const parts = \[st\.block, sleepBlk, timeBlock, authBlock, capBlock, pm, selfBlock, umBlock, g\.block, evBlock, intBlock, thBlock, seen, episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock\]/,
    '授权态必须排在接地段靠前（仅次于策略 / 会话时间）；所见台账在建议时机之前，建议时机放最后允许被截断');
  assert.ok(grounding.indexOf('authBlock, capBlock') < grounding.indexOf('g.block, evBlock'),
    '授权态要早于记忆资料、屏幕观察与屏幕证据');
  /* 新加段只能往尾部追加，不许插到授权态前面。 */
  assert.ok(grounding.indexOf('authBlock, capBlock') < grounding.indexOf('seen, episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock'),
    '运行时信号要排在授权态之后');
});

test('TTFT-5 面板进伙伴态即触发一次预热', () => {
  assert.match(cm, /\/api\/wb-prewarm/, '进伙伴态要触发预热');
  assert.match(cm, /if \(next === COMPANION\) \{[\s\S]{0,220}wb-prewarm/, '在切换成功的伙伴分支里触发');
});
