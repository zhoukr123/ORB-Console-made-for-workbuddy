/* 伙伴形态「默认受限 + 逐项授权」的诚实性契约（2026-11-12 统一收口）。
 *
 * 背景：强制只读早已按用户要求取消，但内核注释、system 提示词、错误原因、
 * 前端徽标仍写着「强制只读 / 请切回助理模式 / 只读锁定」。最要命的是
 * SYSTEM_PROMPT —— 用户明明已经下放了能力，模型仍会回答「当前是只读形态」。
 * 这不是措辞问题，是功能与安全模型打架。
 *
 * 本套件锁死三件事：
 *   ① 内核 readOnly 是派生值，授权 / 收回会真实反映到 guardChat 与 snapshot；
 *   ② 拒绝时给可操作的授权 token，面向用户与模型的文本不再宣称「强制只读」；
 *   ③ 上一轮分析里「屏幕理解解耦 / 高价值开口」两条确实接在线上，不是纸面建议。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createCompanionMode, MODE, SINKS, CHAT,
} from "../companionMode.mjs";
import { CHAT_RULES } from "../companionPersona.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const kernel = read("companionMode.mjs");
const persona = read("companionPersona.mjs");
const bridge = read("bridge.mjs");
const html = read("desktop/panel.html");
const ui = read("desktop/companionMode.js");
const proactivity = read("lifeProactivity.mjs");
const verifyAll = read("tools/verify-all.mjs");

const newMode = () => createCompanionMode({ eventSink: () => {} });

test("内核：readOnly 是派生值，授权与收回都反映到 guardChat / snapshot", () => {
  const m = newMode();
  m.setMode(MODE.COMPANION);
  assert.equal(m.isReadOnly(), true);
  assert.equal(m.snapshot().readOnlyLocked, true);
  assert.equal(m.guardChat({ text: "你好" }).readOnly, true);

  m.grant("sink:file.write");
  assert.equal(m.isReadOnly(), false, "下放具体能力后不再等价于只读");
  assert.equal(m.snapshot().readOnlyLocked, false);
  assert.deepEqual(m.snapshot().granted, ["sink:file.write"]);
  /* 这里曾硬编码 readOnly:true —— 授权后仍对前端与审计谎报只读。 */
  assert.equal(m.guardChat({ text: "你好" }).readOnly, false);

  m.revoke("sink:file.write");
  assert.equal(m.isReadOnly(), true);
  assert.equal(m.guardChat({ text: "你好" }).readOnly, true);
});

test("内核：急停覆盖授权；授权不是「完全权限」", () => {
  const m = newMode();
  m.setMode(MODE.COMPANION);
  m.grant("sink:file.write");
  assert.equal(m.isReadOnly(), false);
  m.freeze();
  assert.equal(m.isReadOnly(), true, "freeze 必须压过任何已下放能力");
  assert.equal(m.guardChat({ text: "你好" }).ok, false);
  m.thaw();
  /* thaw 回中性恢复态，但授权集合仍在内存里，不落盘、不自动复活写行为之外的东西。 */
  assert.equal(m.has("sink:file.write"), true);
  assert.equal("grantFullAccess" in m, false);
});

test("拒绝原因给可操作的授权 token，不再只说「切回助理」", () => {
  const m = newMode();
  m.setMode(MODE.COMPANION);
  const r = m.admit({ capability: SINKS.FILE_WRITE, authId: "test-auth" });
  assert.equal(r.ok, false);
  assert.equal(r.needGrant, "sink:file.write");
  assert.match(r.reason, /sink:file\.write/);
  assert.match(r.reason, /授权管理/);
  assert.doesNotMatch(r.reason, /强制只读/);
  const granted = m.grant("sink:file.write");
  assert.ok(granted.includes("sink:file.write"));
  assert.equal(m.admit({ capability: SINKS.FILE_WRITE, authId: "test-auth" }).ok, true);
});

test("面向模型与用户的文本：不再宣称「强制只读」，但仍不许声称已完成写操作", () => {
  assert.doesNotMatch(CHAT.SYSTEM_PROMPT, /只读形态/);
  assert.doesNotMatch(CHAT.SYSTEM_PROMPT, /请用户切回助理模式/);
  assert.match(CHAT.SYSTEM_PROMPT, /授权管理/);
  assert.match(CHAT.SYSTEM_PROMPT, /绝不声称已经完成任何写操作/);
  /* 回归（2026-11-16）：用户完全授权后，模型仍逐字念出 SYSTEM_PROMPT 里的
     「这次对话只产出文字，没法帮你操作浏览器」。上次只修了 CHAT_RULES，
     底座与测试都漏了；这次三条一起锁。 */
  assert.doesNotMatch(CHAT.SYSTEM_PROMPT, /只产出文字/, "不得无条件声明只产出文字");
  assert.doesNotMatch(CHAT.SYSTEM_PROMPT, /不执行任何工具/, "不得无条件声明不执行任何工具");
  assert.match(CHAT.SYSTEM_PROMPT, /授权状态/, "能力边界以授权状态为准");
  assert.match(CHAT.SYSTEM_PROMPT, /不要向用户复述或解释/, "内部规则不得念给用户");
  assert.ok(CHAT_RULES.some((r) => /绝不声称已经完成任何写操作/.test(r)));
  assert.ok(CHAT_RULES.every((r) => !/只读形态|强制只读/.test(r)));
});

test("CHAT_RULES 全条：不得有任何一条无条件宣称只产出文字 / 不执行任何工具", () => {
  const all = CHAT_RULES.join('\n');
  assert.doesNotMatch(all, /只产出文字/);
  assert.doesNotMatch(all, /不执行任何工具/);
  assert.match(all, /授权状态/, "能力判定必须指向授权状态段");
});

test("静态契约：关键文件里没有面向用户的「伙伴形态强制只读」残留", () => {
  for (const [name, src] of [
    ["companionMode.mjs", kernel], ["companionPersona.mjs", persona],
    ["bridge.mjs", bridge], ["panel.html", html], ["companionMode.js", ui],
    ["verify-all.mjs", verifyAll],
  ]) {
    assert.doesNotMatch(src, /伙伴形态强制只读/, name + " 仍有强制只读口径");
    assert.doesNotMatch(src, /只读锁定/, name + " 仍有只读锁定徽标");
  }
  assert.match(html, /class="cm-lock-badge">默认受限</);
  assert.match(html, /默认受限 \+ 逐项授权/);
  assert.match(verifyAll, /伙伴形态安全闸门（真起桥）/);
});

test("前端徽标读真实授权集合，isReadOnlyEffective 与内核同口径", () => {
  assert.match(ui, /function renderLockLine\(\)/);
  assert.match(ui, /'已授权 ' \+ n \+ ' 项'/);
  assert.match(ui, /var n = lastGranted\.length/);
  assert.match(ui, /renderLockLine\(\);/);
  assert.match(ui, /isReadOnlyEffective: function \(\) \{ return st\.bridge && st\.mode === COMPANION && lastGranted\.length === 0; \}/);
  assert.doesNotMatch(ui, /桥未连接：只读闸门未启用/);
});

test("屏幕理解与门控解耦：回话链路与主动开口都带 screenPercept", () => {
  const g = bridge.slice(bridge.indexOf("function groundingForChat"), bridge.indexOf("function noteUserReturn"));
  assert.match(g, /screenPercept\.block\(\)/, "正常回话必须能带出屏幕理解，不依赖主动开口门控放行");
  assert.match(g, /strategyForChat\(Date\.now\(\)\)/);
  assert.match(bridge, /screenPercept\.note\(/, "观察写入独立于开口门控");
  /* 2026-11-15 修订：主动开口接地段新增第三个 ticket 实参（动作卡双通道授权，
     票号硬指令由桥内常量拼入）。2026-11-22 后又新增 followupBlock（承诺检索回灌，
     仅 lookup.followup 候选才有）。五段本身与顺序一字未改，逐字锁死，只放行新增项。 */
  /* 2026-12-05：proactiveContext 从末位挪到首位（groundingBlock 尾部截断保护），其余四段顺序不变。 */
  assert.match(bridge, /proactiveContext\(it, proactiveDecision\), clockBlock, st\.block/);
  assert.match(bridge, /screenPercept\.block\(\), proactiveRecall, proactiveEvidence\(\), followupBlock,\s*\n\s*\]/);
});

test("高价值开口：只放宽内容与长度，不增加开口次数", () => {
  assert.match(proactivity, /decisionRequired: intent === 'decision-required'/);
  assert.match(bridge, /const PROACTIVE_DECISION_TEXT /);
  assert.match(bridge, /proactiveDecision = it\.decisionRequired === true/);
  /* 2026-11-13：主动开口不再限字数（原 280/160 会把想说的话压成一句），
     改为三个具名常量，且信号文本明确「说多少由你自己决定」。 */
  assert.match(bridge, /proactiveDecision \? COMPANION_PROACTIVE_DECISION_TOKENS : COMPANION_PROACTIVE_MAX_TOKENS/);
  assert.doesNotMatch(bridge, /说一句话。本句是内部信号/);
  assert.match(bridge, /把\*\*待决定的那一件\*\*说清楚/);
  /* 候选仍由 proactivity 的 GRANT + policy 决定；但出口层不再有
     `st.allowProactive` 硬门禁替 agent 拍板说不说（2026-11-21 用户口径：
     由 agent 自己判定何时开口，没有其他过度限制或约束）。安全闸门在
     候选层与 guardChat，不在这道出口层。 */
  assert.doesNotMatch(bridge, /if \(st\.allowProactive !== true\)/);
  assert.match(bridge, /sayQueue\.delete\(uid\)/);
});

/* 回归（2026-11-13）：用户完全授权后，伙伴仍在对话里谎称「没有得到授权」。
   根因：groundingForChat 在已授权（!isReadOnly）时提前 return ""，且从不注入
   grantedList，模型只看到静态「默认受限」规则，于是无依据地宣称未授权。
   修复：实时读取 companionMode.grantedList() 并拼一段「授权状态」内部资料。 */
test("授权态注入：groundingForChat 实时读取 grantedList 并声明授权状态", () => {
  const g = bridge.slice(bridge.indexOf("function groundingForChat"), bridge.indexOf("function noteUserReturn"));
  assert.match(g, /companionMode\.grantedList\(\)/, "必须读取实时授权集合");
  assert.match(g, /\[授权状态 · 内部\]/, "必须向模型声明当前授权状态段");
  assert.match(g, /用户已在本通道显式授权/, "已授权时如实告知已授权能力");
  assert.match(g, /本通道当前未获得任何写授权/, "未授权时如实说明仅陪伴");
  /* 锁死旧 bug：已授权时不得再因 !ro 提前返回空接地段。 */
  assert.doesNotMatch(g, /if \(!ro \|\| companionMode\.getState\(\) === COMPANION_STATE\.FREEZE\) return "";/,
    "不得在已授权时返回空接地段");
});

test("CHAT_RULES 授权规则：不再无条件宣称只产出文字 / 需下放能力", () => {
  const rule = CHAT_RULES.find((r) => /授权状态/.test(r));
  assert.ok(rule, "应有描述授权状态的 CHAT_RULES 条目");
  assert.doesNotMatch(rule, /只产出文字/, "不应无条件说只产出文字");
  assert.match(rule, /已列出的能力可直接执行/, "已授权动作可直接做");
  assert.match(rule, /绝不声称已经完成任何写操作/, "仍锁死不谎称已完成写操作");
});
