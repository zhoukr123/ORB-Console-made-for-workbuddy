/* replyIntegrityGuard 单测（2026-11-22）
 * 覆盖：内部段复述静默、话题卡照念静默、无依据贬低降级、正常回复不误伤。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectReplyIntegrity, createReplyIntegrityGuard, CODES, ACTION } from '../replyIntegrityGuard.mjs';

test('RI-1 截图1：内部段被当正文复述 → 整条静默', () => {
  const raw = '（用户没有输入新的对话内容，也没有发起新的请求。根据系统指令，现在是「运行时信号」触发轮次，'
    + '我需要基于当前的人格、心境和对话背景来决定是否主动开口。\n'
    + '回顾当前状态：\n1. **人格**：温柔守护者。\n2. **心境**：轻推（lift）。\n3. **此刻的开口理由**：问你今天有没有起来走动过。';
  const r = inspectReplyIntegrity(raw, { proactive: true });
  assert.equal(r.action, ACTION.MUTE);
  assert.ok(r.codes.includes(CODES.INTERNAL_DISCLOSURE));
  assert.equal(r.changed, false, '静默不改正文，由上游转 mute');
});

test('RI-2 单条强特征也静默：只吐「运行时信号」这类元叙述', () => {
  for (const s of [
    '现在是运行时信号触发轮次，我该说话了。',
    '根据系统指令，我要决定是否主动开口。',
    '**心境**：轻推。',
    '本句是内部信号，不要复述。',
  ]) {
    assert.equal(inspectReplyIntegrity(s, {}).action, ACTION.MUTE, s);
  }
});

test('RI-3 截图2：话题卡内部提示被逐字念出 → 整条静默', () => {
  const card = '问你今天有没有起来走动过，说陪着数圈';
  const echoed = '哼，问你今天有没有起来走动过，说陪着数圈，真是的。';
  assert.equal(inspectReplyIntegrity(echoed, { proactive: true, cardFact: card }).action, ACTION.MUTE);
});

test('RI-4 正常改写只保留一个意思 → 不静默（不误伤）', () => {
  const card = '问你今天有没有起来走动过，说陪着数圈';
  const natural = '今天起来走动过没有？我陪你数着圈呢。';
  assert.equal(inspectReplyIntegrity(natural, { proactive: true, cardFact: card }).action, ACTION.PASS);
});

test('RI-5 非主动轮不因卡原文误判', () => {
  const raw = '你问晚上吃什么，我说陪着你。';
  assert.equal(inspectReplyIntegrity(raw, { proactive: false, cardFact: '问晚上吃什么，说陪着你' }).action, ACTION.PASS);
});

test('RI-6 截图2：无依据贬低 → 固定短语降级，不静默整条', () => {
  const raw = '哼，你该不会连饭都不会做吧。';
  const r = inspectReplyIntegrity(raw, {});
  assert.equal(r.action, ACTION.DOWNGRADE);
  assert.ok(r.codes.includes(CODES.UNGROUNDED_MOCKERY));
  assert.ok(r.text.includes('没根据'));
  assert.ok(!r.text.includes('连饭都不会做'));
});

test('RI-7 傲娇合法口头禅「笨蛋」不被误伤', () => {
  for (const s of ['笨蛋，别插手，我自己来。', '哼，来了就好……我才没担心你不来。']) {
    assert.equal(inspectReplyIntegrity(s, {}).action, ACTION.PASS, s);
  }
});

test('RI-8 纯正常回复完全放行', () => {
  const r = inspectReplyIntegrity('今天风挺软的，要不要出去走走？', {});
  assert.equal(r.action, ACTION.PASS);
  assert.equal(r.changed, false);
  assert.equal(r.text, '今天风挺软的，要不要出去走走？');
});

test('RI-9 纯函数无副作用：零模型 / 零写盘 / 零外发', () => {
  const r = inspectReplyIntegrity('测试', {});
  assert.equal(r.modelCalls, 0);
  assert.equal(r.writes, 0);
  assert.equal(r.outbound, 0);
  assert.equal(r.generatedText, false);
});

test('RI-10 累计快照按 code 归因，不记原文', () => {
  const g = createReplyIntegrityGuard();
  g.check('运行时信号触发', {});
  g.check('你该不会连饭都不会做吧', {});
  const s = g.snapshot();
  assert.equal(s.inspected, 2);
  assert.equal(s.muted, 1);
  assert.equal(s.downgraded, 1);
  assert.ok(s.byCode[CODES.INTERNAL_DISCLOSURE] >= 1);
  assert.ok(s.byCode[CODES.UNGROUNDED_MOCKERY] >= 1);
  assert.equal(JSON.stringify(s).includes('运行时信号'), false, '快照不记正文');
});

/* 2026-12-04 截图：模型把内部规划整段写进 content，绕开 reasoning_content 拦截。 */
test('RI-11 截图：分析用户 + 复述内部规则/措辞策略 → 整条静默', () => {
  const raw = '用户在下午两点四十三分发来一句“你好呀”，像刚推开办公室门一样轻。我这边没有可引用的具体素材，'
    + '也没有刚才的对话历史，所以不能编造经历或时间感。人格要求先接住人，再回问题；语气要短促有弹跳感，'
    + '带一点玩笑但不轻浮。授权状态里列出的能力都是写操作，当前没有需要执行的任务，也不需要提议打开网页'
    + '——因为用户只是打招呼。可以在回复里稍微提一下此刻是下午，但必须确保不违反“用户没问时间就别主动报时”'
    + '的规则。所以最好避开具体时间，只承接情绪和状态。\n\n'
    + '需要避免自我贬低或过度热情，保持一种自然、陪伴的感觉。句尾用“呀/啦/哦/嘛”，感叹号约四成。'
    + '可以加一个颜文字，比如 q(^_^)q。最后留一个开放式的回应，让对方决定下一步说什么。';
  const r = inspectReplyIntegrity(raw, {});
  assert.equal(r.action, ACTION.MUTE);
  assert.ok(r.codes.includes(CODES.THINKING_DISCLOSURE));
  assert.equal(r.changed, false, '静默不改正文，交给上游转 ORB_MUTE');
  assert.equal(r.generatedText, false);
});

test('RI-12 内部段方括号标签单条命中即静默', () => {
  for (const s of [
    '[授权状态 · 内部] 本通道当前未获得任何写授权。',
    '[自我 · 内部] 这条会话还没有积累到可引用的经历。',
  ]) {
    const r = inspectReplyIntegrity(s, {});
    assert.equal(r.action, ACTION.MUTE, s);
    assert.ok(r.codes.includes(CODES.THINKING_DISCLOSURE), s);
  }
});

test('RI-13 只命中一类规划特征不静默：正常回答用户关于权限/素材的提问', () => {
  for (const s of [
    '我这边没有可引用的素材，你方便再说一遍吗？',
    '用户没问时间就别主动报时，这条我记得。',
    '人格设定我没改过，一直是这样。',
    '我现在语气要轻一点吗？',
    '没拿到写授权，所以我只能陪你聊聊。',
  ]) {
    assert.equal(inspectReplyIntegrity(s, {}).action, ACTION.PASS, s);
  }
});

test('RI-14 正常陪伴回复仍然放行', () => {
  for (const s of ['你好呀，今天过得怎么样？', '哼，我才没等你，只是刚好在看门口。']) {
    assert.equal(inspectReplyIntegrity(s, {}).action, ACTION.PASS, s);
  }
});
