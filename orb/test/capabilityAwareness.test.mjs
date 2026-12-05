/* 能力告知（2026-11-30）：新功能做了，agent 自己也必须知道。
 *
 * 用户口径：「相关能力也要告知控制台 agent，防止她不知道这些新功能」。
 * 根因是提示词与代码不同步：冲浪上线的判定器/JUDGE_SYSTEM 知道 surf，
 * 但 agent 生成回复时看的能力段只教单查标记、能力状态段只列开关，
 * 于是出现「我查不了」「你切回助理形态」这类自我否认。
 * 本套件锁死四处真源，缺一处都会让 agent 重新变成「不知道自己有这个功能」：
 *   ① 能力状态段：检索 / 冲浪 / 开口可查 / 看屏边界四项据实状态；
 *   ② 深挖能力段独立常量：只在自定义模型路线注入（CLI 路线没有 surf，不许空谈）；
 *   ③ 能力段明写"不发标记、不说做不到、不打包票"；
 *   ④ 看屏边界写死"变化不触发即时开口"，与用户口径一致。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const bridge = read('bridge.mjs');

test('CA-1 深挖能力段是独立可导出常量，内容说清"不用发标记/不否认/不打包票"', async () => {
  const m = await import('../agentLookup.mjs');
  assert.equal(typeof m.SURF_CAPABILITY, 'string');
  const s = m.SURF_CAPABILITY;
  assert.match(s, /跨网页深挖 · 不用你发标记/);
  assert.match(s, /多找几个来源总结|把这个主题查清楚/, '给出用户真实会说的触发语');
  assert.match(s, /不用你发标记/);
  assert.match(s, /绝不说「我做不到|我没有上网能力/, '堵死自我否认');
  assert.match(s, /别替后台打包票/, '不许承诺查了几页 / 何时好');
  assert.match(s, /主动开口的形式来/, '结果走主动开口，不强制即时回答');
  /* 单查段不再夹带深挖说明：职责分离，各自随各自开关出现。 */
  assert.doesNotMatch(m.LOOKUP_CAPABILITY, /跨网页深挖/);
});

test('CA-2 桥引入 SURF_CAPABILITY，且只按自定义模型路线注入', () => {
  const imp = bridge.match(/import \{([^}]+)\} from "\.\/agentLookup\.mjs"/);
  assert.ok(imp && imp[1].includes('SURF_CAPABILITY'), 'import 列表缺 SURF_CAPABILITY');
  const fn = bridge.slice(bridge.indexOf('function chatCapabilityBlock()'),
    bridge.indexOf('function chatCapabilityBlock()') + 600);
  assert.match(fn, /if \(!lk\) return DRAW_CAPABILITY/, '检索没开时连深挖段也不给');
  assert.match(fn, /if \(!STOP\.on && readCustomModel\(\)\) surf = SURF_CAPABILITY/,
    '只有自定义模型 + 未急停才注入深挖段');
  assert.match(fn, /DRAW_CAPABILITY \+ '\\n' \+ lk \+ surf/, '三段按顺序拼');
});

test('CA-3 能力状态段四项据实：检索 / 冲浪 / 开口可查 / 看屏边界', () => {
  const fn = bridge.slice(bridge.indexOf('function capabilityBlock(imageEnabled)'),
    bridge.indexOf('function capabilityBlock(imageEnabled)') + 5200);
  assert.match(fn, /- 外界检索（查一件当下的事）：/);
  assert.match(fn, /- 多步网上冲浪（深入调研 \/ 多来源汇总）：/);
  assert.match(fn, /- 主动开口可查：/);
  assert.match(fn, /- 看屏幕：/);
  /* 冲浪状态与深挖段同口径：都要自定义模型，不能只凭检索通道就说能用。 */
  assert.match(fn, /surfOn = lkOn && !!readCustomModel\(\)/, '冲浪状态含自定义模型条件');
  assert.match(fn, /未启用（需要检索通道 \+ 自己配置一个模型）/);
  assert.match(fn, /别把「查一件事」的检索能力误说成能深挖/, '防止单查/深挖串线');
});

test('CA-4 主动开口可查状态据实，且不影响被问到时的回答', () => {
  const fn = bridge.slice(bridge.indexOf('function capabilityBlock(imageEnabled)'),
    bridge.indexOf('function capabilityBlock(imageEnabled)') + 5200);
  assert.match(fn, /proactiveLookupPref\.enabled\(\) === true/);
  assert.match(fn, /这只影响主动开口，不影响你被问到时照常回答/, '关掉不等于整体查不了');
});

test('CA-5 看屏边界：持续看变化，但不因变化立刻开口', () => {
  const fn = bridge.slice(bridge.indexOf('function capabilityBlock(imageEnabled)'),
    bridge.indexOf('function capabilityBlock(imageEnabled)') + 5200);
  assert.match(fn, /看到变化不会让你立刻开口/);
  assert.match(fn, /只作背景素材，要不要说由主动开口按自己的时机决定/);
});
