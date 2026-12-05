/* 回归（2026-11-13）：伙伴说的话不再有字数上限，长短由模型按内容自己决定。
 *
 * 背景：人格规格里写着「句长 10~16 字」「超过 30 字就要砍」，主动开口还写死
 * 「说一句话」，token 上限也只有 160/280。结果是它每句话都被截成一二十个字，
 * 需要讲清楚的时候也讲不了，和真人开口的差别很明显。
 *
 * 这组测试锁四件事：
 *   ① 硬字数区间与「砍字数」禁令不能再回到人格规格里；
 *   ② CHAT_RULES 必须明写「没有字数上限」；
 *   ③ 主动开口信号不得再写死「说一句话」；
 *   ④ token 上限是「防跑飞」而不是目标长度，且桥 / 面板两份人格规格不许漂移。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
const persona = fs.readFileSync(path.join(ROOT, 'companionPersona.mjs'), 'utf8');
const strategy = fs.readFileSync(path.join(ROOT, 'companionStrategy.mjs'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'desktop', 'panel.html'), 'utf8');

test('LN-1 人格规格不再规定句长区间（五种人格全部放开）', () => {
  assert.doesNotMatch(persona, /句长\s*\d+\s*[~-]\s*\d+\s*字/, '桥侧人格规格不应再有硬性句长区间');
  assert.doesNotMatch(panel, /句长\s*\d+\s*[~-]\s*\d+\s*字/, '面板侧人格规格副本也不应再有');
  assert.doesNotMatch(persona, /超过\s*30\s*字就要砍/, '「超过 30 字就要砍」必须删掉');
  assert.doesNotMatch(panel, /超过\s*30\s*字就要砍/, '面板侧同样删掉');
  /* 放开不等于不管：语气与节奏仍要留在人格规格里，否则人格会退化成同一套腔调。 */
  assert.match(persona, /语气/, '人格规格仍须描述语气');
});

test('LN-2 CHAT_RULES 明写「没有字数上限」，同时保留不注水 / 不碎片化', () => {
  const m = persona.match(/'回复保持当前人格的语气[\s\S]{0,400}?'/);
  assert.ok(m, '长度规则必须留在 CHAT_RULES 里');
  const rule = m[0];
  assert.match(rule, /没有字数上限/, '必须明写没有字数上限');
  assert.match(rule, /不必为凑长度注水|不要为凑长度注水/, '不注水');
  assert.match(rule, /砍成碎片/, '不碎片化');
});

test('LN-3 主动开口信号不再写死「说一句话」', () => {
  assert.doesNotMatch(bridge, /说一句话。本句是内部信号/, '旧的「说一句话」信号必须删掉');
  const m = bridge.match(/const PROACTIVE_TURN_TEXT = '([^']*)'/);
  assert.ok(m, 'PROACTIVE_TURN_TEXT 应仍存在');
  assert.match(m[1], /说多少由你/, '主动开口的篇幅交给模型自己决定');
  const d = bridge.match(/const PROACTIVE_DECISION_TEXT = '([^']*)'/);
  assert.ok(d && /说多少由你/.test(d[1]), '待决策那次也不再限死篇幅');
});

test('LN-4 token 上限是硬闸不是目标长度，且比旧版更宽', () => {
  const chat = Number((bridge.match(/const COMPANION_CHAT_MAX_TOKENS = (\d+)/) || [])[1]);
  const pro = Number((bridge.match(/const COMPANION_PROACTIVE_MAX_TOKENS = (\d+)/) || [])[1]);
  const dec = Number((bridge.match(/const COMPANION_PROACTIVE_DECISION_TOKENS = (\d+)/) || [])[1]);
  assert.ok(chat >= 1600, '正常对话上限应放宽到 1600 以上，实际 ' + chat);
  assert.ok(pro >= 700, '主动开口原来是 160，应放宽到 700 以上，实际 ' + pro);
  assert.ok(dec >= 400, '待决策原来是 280，应放宽到 400 以上，实际 ' + dec);
  assert.ok(chat > pro && pro >= dec, '正常对话 > 主动开口 ≥ 待决策');
  /* 所有伙伴对话调用点都必须走常量，不能再出现散落的字面量 500。 */
  assert.doesNotMatch(bridge, /maxTokens: 500/, '不应再残留写死的 500');
  /* 2026-11-16：额度三元式抽成 replyMaxTokens（非流式）与 streamMaxTokens（流式），
     两处定义必须仍是同一套「主动按一条口语、用户发话按整段」的口径。 */
  assert.match(bridge, /const replyMaxTokens = proactiveTurn\s*\?\s*\(proactiveDecision \? COMPANION_PROACTIVE_DECISION_TOKENS : COMPANION_PROACTIVE_MAX_TOKENS\)\s*:\s*COMPANION_CHAT_MAX_TOKENS;/);
  assert.match(bridge, /const streamMaxTokens = proactiveTurn\s*\?\s*\(proactiveDecision \? COMPANION_PROACTIVE_DECISION_TOKENS : COMPANION_PROACTIVE_MAX_TOKENS\)\s*:\s*COMPANION_CHAT_MAX_TOKENS;/);
  assert.match(bridge, /maxTokens: replyMaxTokens/);
  assert.match(bridge, /maxTokens: streamMaxTokens/);
});

test('LN-5 策略层不再用「只说一句」这类硬指令，但保留情境分寸', () => {
  assert.doesNotMatch(strategy, /只说一句短的/, '低状态时不该再硬性限一句');
  assert.match(strategy, /话要少、要轻/, '仍要有分寸约束，防止反过来变啰嗦');
  /* 策略段以前写「句长与句尾按人格语气规格」，人格规格没有句长了，措辞必须跟上。 */
  assert.doesNotMatch(strategy, /句长与句尾按人格语气规格/);
  assert.match(strategy, /语气与节奏按人格规格/);
});

test('LN-6 桥与面板两份人格规格不许漂移', () => {
  /* 抽出桥侧每个人格的 rules / bans 原串，逐条断言面板里存在一模一样的副本。
     面板是另一份手写副本，漂移过一次就会出现「面板预览的人格 ≠ 实际说话的人格」。 */
  const rows = [...persona.matchAll(/^\s{4}(rules|bans): '((?:[^'\\]|\\.)*)'/gm)];
  assert.ok(rows.length >= 10, '应至少抓到 5 人格 × rules/bans，实际 ' + rows.length);
  for (const [, field, text] of rows) {
    assert.ok(panel.includes(text), '面板人格规格缺少同步的 ' + field + '：' + text.slice(0, 30));
  }
});
