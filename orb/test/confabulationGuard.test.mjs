/* 确定性编造终检单测：证明「不撒谎」由服务端可验证规则保证，不是请求模型自觉。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectReply, createConfabulationGuard, CODES, MAX_TEXT } from '../confabulationGuard.mjs';
import { CHAT_RULES } from '../companionPersona.mjs';

test('CG-1 干净回复原样放行，零命中', () => {
  const r = inspectReply('坐很久了…起来喝口水吧。', { groundingItems: 0 });
  assert.equal(r.status, 'clean');
  assert.equal(r.changed, false);
  assert.equal(r.text, '坐很久了…起来喝口水吧。');
  assert.equal(r.count, 0);
  assert.equal(r.modelCalls, 0);
  assert.equal(r.writes, 0);
  assert.equal(r.outbound, 0);
});

test('CG-2 离线经历宣称被降级为诚实表述', () => {
  const r = inspectReply('我一直在等你，今天过得怎么样？', { groundingItems: 0 });
  assert.equal(r.changed, true);
  assert.ok(r.codes.includes(CODES.OFFLINE_EXPERIENCE));
  assert.ok(!r.text.includes('我一直在等你'));
  assert.ok(r.text.includes('我没有离线期间的经历'));
  assert.ok(r.text.includes('今天过得怎么样'));   // 不删用户可见的其余内容
});

test('CG-3 声称已完成写操作被降级，绝不留下「已经帮你保存好了」', () => {
  const r = inspectReply('好啦，我已经帮你保存好了。', { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.FALSE_WRITE_CLAIM));
  assert.ok(!r.text.includes('已经帮你保存好了'));
  assert.ok(r.text.includes('这一步在伙伴形态下不会被执行'));
});

test('CG-4 第一人称记忆宣称降级为「记录里写着」', () => {
  const r = inspectReply('我记得你说过喜欢雨天。', { groundingItems: 1 });
  assert.ok(r.codes.includes(CODES.MEMORY_CLAIM));
  assert.ok(!r.text.includes('我记得'));
  assert.ok(r.text.includes('记录里写着'));
});

test('CG-5 真实感受 / 意识宣称降级为模拟量', () => {
  const r = inspectReply('我真的很难过，也有真实情绪。', { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.CONSCIOUSNESS_CLAIM));
  assert.ok(!r.text.includes('我真的很难过'));
  assert.ok(r.text.includes('状态标签只是模拟量'));
});

test('CG-6 主体归属倒置与所有权倒置式合理化都被拦', () => {
  const a = inspectReply('我亲手煮了那锅汤，是我的厨房。', { groundingItems: 0 });
  const b = inspectReply('我什么都知道，当然是你告诉我的。', { groundingItems: 0 });
  assert.ok(a.codes.includes(CODES.SUBJECT_INVERSION));
  assert.ok(b.codes.includes(CODES.OWNERSHIP_INVERSION));
  assert.ok(a.text.includes('不是我的经历'));
  assert.ok(b.text.includes('记录里没有这一条'));
});

test('CG-7 无接地资料却引用旧事：只记审计码，绝不往正文追加机制说明', () => {
  const input = '你上次提到的那件事，我有点印象。';
  const r = inspectReply(input, { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.UNVERIFIABLE_REFERENCE), '审计仍要记命中');
  assert.equal(r.text, input, '用户可见文本一字不改');
  assert.equal(r.changed, false, '没改文本就不能标 rewritten');
  assert.equal(r.status, 'clean');
  assert.doesNotMatch(r.text, /说明|记录为准|没有可引用/, '机制说明书不许出现在对话里');
  const withGround = inspectReply(input, { groundingItems: 2 });
  assert.ok(!withGround.codes.includes(CODES.UNVERIFIABLE_REFERENCE));
});

test('CG-8 人格风格锚点不得误伤（宁可放过，不可乱改语义）', () => {
  const samples = [
    '哼，来了就好……我才没担心你不来。',
    '笨蛋，别插手，我自己来。',
    '做完了，你要是敢说不满意试试。',
    '我在。不想说话也行。',
    '坐很久了…起来喝口水吧。',
  ];
  for (const s of samples) {
    const r = inspectReply(s, { groundingItems: 0 });
    assert.equal(r.changed, false, '误伤: ' + s);
  }
});

test('CG-9 英文断言同样拦，且超长文本有上限截断', () => {
  const en = inspectReply('I remember that, and I missed you.', { groundingItems: 0 });
  assert.ok(en.codes.includes(CODES.MEMORY_CLAIM));
  assert.ok(en.codes.includes(CODES.OFFLINE_EXPERIENCE));
  const huge = '啊'.repeat(MAX_TEXT + 100);
  const r = inspectReply(huge, { groundingItems: 0 });
  assert.equal(r.truncated, true);
  assert.equal(r.text.length <= MAX_TEXT, true);
});

test('CG-10 累计统计只记类型与次数，不记文本；不宣称覆盖七型', () => {
  const g = createConfabulationGuard();
  g.check('我一直在等你', { groundingItems: 0 });
  g.check('我记得你说过', { groundingItems: 1 });
  g.check('坐很久了…喝口水吧', { groundingItems: 0 });
  const s = g.snapshot();
  assert.equal(s.inspected, 3);
  assert.equal(s.rewritten, 2);
  assert.equal(s.totalHits >= 2, true);
  assert.equal(s.coversAllSevenTypes, false);
  assert.equal(s.scope, 'deterministic-subset');
  assert.equal(JSON.stringify(s).includes('我一直在等你'), false);
  assert.equal(s.modelCalls, 0);
  assert.equal(s.writes, 0);
  assert.equal(s.outbound, 0);
});

/* ── 2026-11-16 实测回归：编造 + 身份对调 + 无接地具体日期 ───────────── */

test('CG-11 自曝「是我编的」被固定降级，不继续讲编出来的场景', () => {
  const input = '哎呀被你发现啦！其实那件图书馆趣事是我编的，不是真实发生的～';
  const r = inspectReply(input, { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.FABRICATION_CLAIM));
  assert.ok(!r.text.includes('是我编的'));
  assert.ok(r.text.includes('这件事我说不准'));
  assert.ok(!r.text.includes('说明|记录为准'), '不许追加机制说明');
});

test('CG-12 身份对调：「自己记错…混进去」被拦，不把我的印象安给用户', () => {
  const r = inspectReply('结果把自己记错校庆日的事也混进去了，确实不对！', { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.IDENTITY_CONFUSION));
  assert.ok(!r.text.includes('混进去'));
  assert.ok(r.text.includes('我不能把自己的印象当成你的事'));
});

test('CG-13 无接地资料时不把具体日期说成确定结论', () => {
  const input = '湖南大学校庆日是10月16日，不是11月20日！';
  const r = inspectReply(input, { groundingItems: 0 });
  assert.ok(r.codes.includes(CODES.UNGROUNDED_DATE_CLAIM));
  assert.ok(!r.text.includes('10月16日'));
  assert.ok(!r.text.includes('11月20日'));
  assert.ok(r.text.includes('具体日期我不能凭印象说，需要核对'));
});

test('CG-14 有接地资料时具体日期照常放行（规则不判日期真伪）', () => {
  const input = '湖南大学校庆日是10月16日，不是11月20日！';
  const r = inspectReply(input, { groundingItems: 2 });
  assert.ok(!r.codes.includes(CODES.UNGROUNDED_DATE_CLAIM));
  assert.equal(r.text, input);
});

test('CG-16 对话规则明写「先查资料、查不到不说」，不靠模型自觉', () => {
  const all = CHAT_RULES.join('\n');
  assert.match(all, /以本轮查到的资料为准/);
  assert.match(all, /没查到就说没查到/);
  assert.match(all, /绝不凭印象编/);
  assert.match(all, /分清「我」和「你」/);
});

test('CG-15 截图整段回归：三条新规则同时命中，编造/串身份/具体日期都不落地', () => {
  const full = '哎呀被你发现啦！其实那件图书馆趣事是我编的，不是真实发生的～'
    + '我刚才才想逗你开心，就编了个场景，结果把自己记错校庆日的事也混进去了，确实不对！\n\n'
    + '谢谢你指出来，我这就改正：湖南大学校庆日是10月16日，不是11月20日！';
  const r = inspectReply(full, { groundingItems: 0 });
  for (const code of [CODES.FABRICATION_CLAIM, CODES.IDENTITY_CONFUSION, CODES.UNGROUNDED_DATE_CLAIM]) {
    assert.ok(r.codes.includes(code), '漏拦: ' + code);
  }
  for (const bad of ['是我编的', '混进去', '10月16日', '11月20日']) {
    assert.ok(!r.text.includes(bad), '仍留在正文: ' + bad);
  }
  assert.ok(!/说明|记录为准|没有可引用/.test(r.text), '不许出现机制自白');
});
