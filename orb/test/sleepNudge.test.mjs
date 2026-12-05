/* 劝睡额度 · 契约测试（2026-11-16）
 *
 * 用户两次口径叠起来：
 *   ① 「整体不要太多的负面情绪，例如引导用户去休息睡觉等。」
 *   ② 「深夜也可以适当的引导用户去睡，但不要每句话都提，只有第一句话提一下
 *      或者当用户问起时间时提一下即可，其他场景说快去睡的情况。你来权衡。」
 *
 * 所以这里锁的不是「禁」也不是「许」，是**额度**：
 *   深夜一晚一次、问时间额外放行一次、其余场景明确禁止、已经在收尾就不劝。
 * 另外锁两件容易写错的事：跨零点算同一晚、白天/下午的判定不能互相串。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NIGHT, isNight, nightKey, clockText, sleepGate, createSleepLedger,
} from '../sleepNudge.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const pack = fs.readFileSync(path.join(ROOT, 'pack.cjs'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');

const at = (day, h, m = 0) => new Date(2026, 10, day, h, m, 0, 0).getTime();

test('SN-1 下午与白天明确禁止劝睡，且下午要往积极走', () => {
  for (const h of [10, 13, 15, 17]) {
    const r = sleepGate({ at: at(16, h), text: '接着改这段代码', personaId: 'gentle' });
    assert.equal(r.allow, false, h + ' 点不该有劝睡额度');
    assert.notEqual(r.reason, 'first-of-night');
    assert.match(r.line, /不要劝睡/, h + ' 点要明写禁止劝睡');
  }
  /* 下午的额外要求：只给正向靶子。提示词里一旦出现「别把它说成 X」这种否定式示例，
     模型容易反手照着 X 说，所以负面措辞必须一个都不留。 */
  const pm = sleepGate({ at: at(16, 15, 30), text: '继续', personaId: 'gentle' });
  assert.equal(pm.reason, 'afternoon');
  assert.match(pm.line, /还能再推一段/);
  assert.match(pm.line, /往前|往亮/);
  assert.doesNotMatch(pm.line, /最难熬|没劲|犯困|歇着/);
});

test('SN-2 深夜首次放行，且只准说一句', () => {
  for (const h of [23, 0, 3, 5]) {
    const r = sleepGate({ at: at(16, h), text: '还在弄', personaId: 'gentle', used: false });
    assert.equal(r.allow, true, h + ' 点应当有那一次额度');
    assert.equal(r.reason, 'first-of-night');
    assert.match(r.line, /一次/);
    assert.match(r.line, /只说一句/);
    assert.match(r.line, /不要说教/);
  }
});

test('SN-3 一晚只提一次：用过之后明确告知不要再提', () => {
  const r = sleepGate({ at: at(16, 23, 50), text: '还在弄', personaId: 'genki', used: true });
  assert.equal(r.allow, false);
  assert.equal(r.reason, 'quota-used');
  assert.match(r.line, /不要再提/);
  assert.match(r.line, /不要评价他的作息/);
});

test('SN-4 用户问时间时额外放行，且只报钟点不说教', () => {
  for (const q of ['几点了', '现在几点', '什么时间了', '是不是很晚了']) {
    const r = sleepGate({ at: at(16, 2, 20), text: q, personaId: 'guide', used: true });
    assert.equal(r.allow, true, '问「' + q + '」应当放行');
    assert.equal(r.askedTime, true);
    assert.equal(r.reason, 'asked-time');
    assert.match(r.line, /如实说出现在几点/);
    assert.match(r.line, /不展开、不劝/);
  }
  /* 已经提过、也没问时间 —— 两条都不成立时才禁。 */
  const no = sleepGate({ at: at(16, 2, 20), text: '这个函数为什么报错', personaId: 'guide', used: true });
  assert.equal(no.allow, false);
});

test('SN-5 用户自己说要去睡了：不劝、不加码', () => {
  for (const t of ['我去睡了', '晚安', '准备睡了', '睡了睡了']) {
    const r = sleepGate({ at: at(16, 1, 0), text: t, personaId: 'gentle', used: false });
    assert.equal(r.allow, false, t + ' 不该再劝');
    assert.equal(r.reason, 'already-going');
    assert.match(r.line, /不要劝/);
    /* 「还没用过的额度」也不能拿来再劝一次 —— 人家都要关灯了。 */
  }
});

test('SN-6 跨零点算同一个晚上，额度不重置', () => {
  const before = nightKey(at(16, 23, 40));
  const after = nightKey(at(17, 1, 10));
  assert.equal(before, after, '23:40 与次日 01:10 必须是同一晚，否则一晚劝两次');
  assert.notEqual(before, nightKey(at(17, 23, 0)), '第二晚要换窗口');
  /* 白天不属于这个窗口：用当天日期，和它前面的那一夜分开。 */
  assert.equal(nightKey(at(16, 10, 0)), '2026-11-16');
  assert.equal(nightKey(at(17, 3, 0)), '2026-11-16');

  const led = createSleepLedger();
  led.mark('s1', at(16, 23, 40));
  assert.equal(led.has('s1', at(17, 1, 10)), true, '跨零点仍算用过');
  assert.equal(led.has('s1', at(17, 23, 30)), false, '第二晚重新有额度');
  assert.equal(led.has('s2', at(16, 23, 50)), false, '别人的额度不该被算掉');
});

test('SN-7 每个人格的口气不同，但都不许变成说教', () => {
  const lines = {};
  for (const pid of ['gentle', 'genki', 'comrade', 'guide', 'tsundere']) {
    const r = sleepGate({ at: at(16, 0, 30), text: '还在弄', personaId: pid, used: false });
    lines[pid] = r.line;
  }
  const uniq = new Set(Object.values(lines));
  assert.equal(uniq.size, 5, '五个人格的劝睡口气不能完全一样');
  assert.match(lines.tsundere, /笨蛋/, '傲娇要说刺一句再收软');
  assert.match(lines.guide, /事实/, '向导要给事实而不是替他决定');
  assert.match(lines.comrade, /明早/, '小战友要给具体理由');
  for (const l of Object.values(lines)) assert.doesNotMatch(l, /对身体不好|建议.*入睡/);
});

test('SN-8 夜间边界：23 点进、6 点出', () => {
  assert.equal(isNight(at(16, 22, 59)), false);
  assert.equal(isNight(at(16, 23, 0)), true);
  assert.equal(isNight(at(16, 5, 59)), true);
  assert.equal(isNight(at(16, 6, 0)), false);
  assert.equal(NIGHT.startHour, 23);
  assert.equal(NIGHT.endHour, 6);
  /* 时钟文本只给事实，不夹评价。 */
  assert.equal(clockText(at(16, 2, 5)), '02:05');
});

test('SN-9 接线：桥注入作息段、账本跟着会话、打包登记、面板走模型', () => {
  assert.match(bridge, /import \{ sleepGate, createSleepLedger \} from "\.\/sleepNudge\.mjs"/);
  assert.match(bridge, /const sleepLedger = createSleepLedger\(\)/);
  assert.match(bridge, /function sleepBlock\(text, personaId, sessionId\)/);
  /* 注入即记账：宁可少提一次，也不要反复念。 */
  assert.match(bridge, /if \(r\.allow\) sleepLedger\.mark\(sid, at\)/);
  /* 两条路径都要带：普通对话 + 主动开口。 */
  assert.match(bridge, /const sleepBlk = sleepBlock\(text, personaId, sessionIdRaw\)/);
  /* 2026-12-05：groundingBlock 取尾部 3000 字，开口理由被挪到首位防截断；
     sleepBlock 仍按 persona+session 注入，只是不再是第一项。 */
  assert.match(bridge, /const gb = \[proactiveContext\(it, proactiveDecision\), clockBlock, st\.block,\s*\n\s*sleepBlock\('', pid/);
  assert.match(pack, /'sleepNudge\.mjs'/);
  /* 问候不再照念模板（用户 2026-11-16：「打招呼不要使用素材库，尽量让 AI 自己生成」）。 */
  assert.match(panel, /if \(r\.utteranceId\) \{/);
  assert.match(panel, /say\(\{ id: r\.utteranceId, text: seed \}\)/);
});
