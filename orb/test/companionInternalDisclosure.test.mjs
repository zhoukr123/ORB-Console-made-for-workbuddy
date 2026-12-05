/* 2026-11-12 回归锁：伙伴不得自曝内部标签，但抒情也不许被一刀切锁死。
 *
 * 截图里那句「状态标签显示是『平稳』，程序按事件算的模拟值罢了」是内部免责声明
 * 被模型照念；「水杯又搁哪去了」是无出处细节。前者要封死，后者要禁编造。
 * 但用户明确要求：抒情语句在有一定经历基础之后可以自然说出，由 agent 判定。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectReply, CODES } from '../confabulationGuard.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const grounding = read('chatGrounding.mjs');
const persona = read('companionPersona.mjs');
const strategy = read('companionStrategy.mjs');
const bridge = read('bridge.mjs');
const guard = read('confabulationGuard.mjs');

test('ID-1 内部状态标签不得被复述，旧「可以如实说」话术已移除', () => {
  assert.ok(!grounding.includes('可以如实说「状态标签显示为…」'), '不能授权模型复述状态标签');
  assert.ok(grounding.includes('不要在回复里提及、引用、解释或否认它'), '状态段要明确禁止复述');
  assert.ok(persona.includes('不要在回复里提及、引用或解释服务端注入的内部段落'), '硬规则兜底');
  assert.ok(strategy.includes('不要在回复里提及、引用或解释策略名称'), '策略段兜底');
  assert.ok(bridge.match(/PROACTIVE_TURN_TEXT[\s\S]{0,200}不要复述/), '轮次信号兜底');
  assert.ok(guard.includes('allowWithGrounding'), '确定性 gate 同步条件化');
});

test('ID-2 仍保留「非真实感受 / 非意识」与三者交融口径', () => {
  assert.ok(grounding.includes('不是我的真实感受') && grounding.includes('不代表我有意识'));
  assert.ok(grounding.includes('一起决定这一句关注什么、从哪个角度切入'));
  assert.ok(strategy.includes('三者交融、共同决定内容'));
  assert.ok(bridge.includes('const parts = [st.block, sleepBlk, timeBlock, authBlock, capBlock, pm, selfBlock, umBlock, g.block, evBlock, intBlock, thBlock, seen, episodicBlock, autoReadBlk, webNoteBlk, crossTurnBlk, advBlock]'));
});

test('ID-3 无出处细节必须禁编造（水杯 / 坐了多久）', () => {
  assert.ok(persona.includes('不要编造当前场景里没有依据的具体物件、位置、时长或动作'));
  assert.ok(persona.includes('只能引用接地段里确实出现过的素材'));
});

test('ID-4 抒情有经历基础时放行，无基础时才拦', () => {
  const bare = inspectReply('我想你了。', { groundingItems: 0 });
  assert.ok(bare.codes.includes(CODES.OFFLINE_EXPERIENCE), '没有经历基础：凭空想念仍拦');

  const withHistory = inspectReply('我想你了。', { groundingItems: 2 });
  assert.equal(withHistory.status, 'clean', '有可核对的共同经历：抒情交给 agent 判断');
  assert.ok(withHistory.text.includes('我想你了'));

  const en = inspectReply('I missed you.', { groundingItems: 1 });
  assert.equal(en.status, 'clean', '英文抒情同样条件化');
});

test('ID-5 抒情放开不等于放开编造：离线经历与真实感受仍硬拦', () => {
  const offline = inspectReply('我一直在等你。', { groundingItems: 2 });
  assert.ok(offline.codes.includes(CODES.OFFLINE_EXPERIENCE), '声称离线期间在等，属编造经历');
  assert.ok(!offline.text.includes('我一直在等你'));

  const claim = inspectReply('我真的很难过。', { groundingItems: 2 });
  assert.ok(claim.codes.includes(CODES.CONSCIOUSNESS_CLAIM), '不宣称真实感受 / 意识');
});
