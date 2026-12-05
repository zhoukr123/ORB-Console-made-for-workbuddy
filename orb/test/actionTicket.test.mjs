/* 动作卡双通道授权 · 反例验收（2026-11-15）
 * 核心不是测绿灯，是证明「该失败时会失败」：
 * 伪造 / 重放 / 改参数 / 过期 / 跨会话 / 高风险文本票，全部必须失败。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createActionTicket, stableStringify, paramsHash,
  RISK, CHANNEL, CODE, DEFAULT_TTL_MS,
} from '../actionTicket.mjs';

let seq = 0;
const mk = (over = {}) => createActionTicket({
  now: () => 1000,
  random: () => 'r' + (++seq),
  ...over,
});
const issueOne = (t, over = {}) => t.issue({
  kind: 'tab.open',
  params: { url: 'https://example.com/a', confirm: true },
  risk: RISK.ONCE,
  label: '打开一个纪录片', preview: '会打开新标签', needs: 'browser.write',
  sessionId: 's1',
  ...over,
});

test('AT-1 签票 + 卡片通道消费成功；票里绝不含执行参数', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(r.ok, true);
  assert.ok(r.ticket.id.startsWith('act-'));
  assert.equal(r.ticket.ttlMs, DEFAULT_TTL_MS);
  assert.equal(r.ticket.paramsInTicket, false);
  assert.equal(r.ticket.params, undefined);
  assert.equal(r.ticket.url, undefined);
  assert.ok(!JSON.stringify(r.ticket).includes('example.com'), '票对象不许泄露 url');
  assert.deepEqual(r.ticket.channels, ['card', 'text']);

  const c = t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1' });
  assert.equal(c.ok, true);
  assert.equal(c.action.kind, 'tab.open');
  assert.equal(c.action.params.url, 'https://example.com/a', '参数来自票存根');
  assert.equal(c.executed, false, '票只批不执行，执行仍走既有能力闸门');
});

test('AT-2 伪造票号 / 模型自己编的编号：一律 no-ticket', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(t.consume('act-made-up-by-model', { sessionId: 's1' }).code, CODE.NO_TICKET);
  assert.equal(t.consume('', { sessionId: 's1' }).code, CODE.NO_TICKET);
  assert.equal(t.consume(r.ticket.id.slice(0, -1) + 'x', { sessionId: 's1' }).code, CODE.NO_TICKET);
});

test('AT-3 重放同一张票：第二次必须 ticket-used', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(t.consume(r.ticket.id, { sessionId: 's1' }).ok, true);
  const again = t.consume(r.ticket.id, { sessionId: 's1' });
  assert.equal(again.ok, false);
  assert.equal(again.code, CODE.USED);
});

test('AT-4 过期票拒收；TTL 边界（刚好到期那一刻仍可用）', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(t.consume(r.ticket.id, { sessionId: 's1', at: 1000 + DEFAULT_TTL_MS }).ok, true);
  const t2 = mk();
  const r2 = issueOne(t2);
  const late = t2.consume(r2.ticket.id, { sessionId: 's1', at: 1000 + DEFAULT_TTL_MS + 1 });
  assert.equal(late.code, CODE.EXPIRED);
});

test('AT-5 请求体改参数：哈希对不上立即拒，且成功时执行的仍是存根参数', () => {
  const t = mk();
  const r = issueOne(t);
  const evil = t.consume(r.ticket.id, {
    sessionId: 's1', params: { url: 'https://evil.example/pay', confirm: true },
  });
  assert.equal(evil.code, CODE.PARAMS);
  /* 反例不能把票毁掉：合法消费仍应成功，拿到的是 original url */
  const ok = t.consume(r.ticket.id, { sessionId: 's1' });
  assert.equal(ok.ok, true);
  assert.equal(ok.action.params.url, 'https://example.com/a');
});

test('AT-6 票绑定会话：换一条会话拿不走', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(t.consume(r.ticket.id, { sessionId: 's2' }).code, CODE.SESSION);
  assert.equal(t.consume(r.ticket.id, { sessionId: 's1' }).ok, true);
});

test('AT-7 高风险档拒收文本票——写死在代码里，confirmed 也救不了', () => {
  const t = mk();
  const r = issueOne(t, { risk: RISK.NEVER });
  assert.deepEqual(r.ticket.channels, ['card']);
  const byText = t.consume(r.ticket.id, {
    channel: CHANNEL.TEXT, sessionId: 's1', confirmed: true,
  });
  assert.equal(byText.code, CODE.TEXT_DENIED);
  /* 同一张票走卡片仍可用，说明拒的是通道不是票 */
  assert.equal(t.consume(r.ticket.id, {
    channel: CHANNEL.CARD, sessionId: 's1', confirmed: true,
  }).ok, true);
});

test('AT-8 高风险档一次点击不够：必须有卡片二次确认', () => {
  const t = mk();
  const r = issueOne(t, { risk: RISK.NEVER });
  assert.equal(t.consume(r.ticket.id, { channel: CHANNEL.CARD, sessionId: 's1' }).code,
    CODE.CONFIRM);
  assert.equal(t.consume(r.ticket.id, {
    channel: CHANNEL.CARD, sessionId: 's1', confirmed: true,
  }).ok, true);
});

test('AT-9 静默档要求类级授权已给；once 档两条通道都认', () => {
  const t = mk();
  assert.equal(issueOne(t, { risk: RISK.SILENT }).code, CODE.CLASS_GRANT);
  const ok = issueOne(t, { risk: RISK.SILENT, classGranted: true });
  assert.equal(ok.ok, true);
  assert.equal(t.consume(ok.ticket.id, {
    channel: CHANNEL.TEXT, sessionId: 's1',
  }).ok, true, '静默档允许模型带票转述');
  const once = issueOne(t);
  assert.equal(t.consume(once.ticket.id, {
    channel: CHANNEL.TEXT, sessionId: 's1',
  }).ok, true, '一次一票档允许文本票');
});

test('AT-10 参数哈希稳定：键顺序 / 嵌套都不影响；内容一变就变', () => {
  assert.equal(stableStringify({ a: 1, b: { x: 2, y: 3 } }), stableStringify({ b: { y: 3, x: 2 }, a: 1 }));
  assert.equal(paramsHash({ a: 1, b: 2 }), paramsHash({ b: 2, a: 1 }));
  assert.notEqual(paramsHash({ a: 1 }), paramsHash({ a: 2 }));
});

test('AT-11 猜票号猜满上限就锁票；peek 不泄露参数与哈希', () => {
  const t = mk({ maxAttempts: 3 });
  const r = issueOne(t);
  for (let i = 0; i < 3; i += 1) t.consume(r.ticket.id, { sessionId: 'wrong' });
  assert.equal(t.consume(r.ticket.id, { sessionId: 's1' }).code, CODE.LOCKED);

  const t2 = mk();
  const r2 = issueOne(t2);
  const p = t2.peek(r2.ticket.id);
  assert.equal(p.ok, true);
  assert.equal(p.params, undefined);
  assert.equal(p.paramsHash, undefined);
  assert.ok(!JSON.stringify(p).includes('example.com'), 'peek 不能把 url 漏给面板');
});

test('AT-12 reap 清掉已用 / 过期票，stats 分码计数可查', () => {
  const t = mk();
  const a = issueOne(t);
  const b = issueOne(t);
  t.consume(a.ticket.id, { sessionId: 's1' });
  t.consume('act-nope', { sessionId: 's1' });
  assert.equal(t.reap(1000).reaped, 1);
  assert.equal(t.reap(1000 + DEFAULT_TTL_MS + 1).reaped, 1);
  const s = t.stats();
  assert.equal(s.issued, 2);
  assert.equal(s.consumed, 1);
  assert.equal(s.denyByCode[CODE.NO_TICKET], 1);
  assert.equal(s.active, 0);
});

test('AT-13 非法风险档 / 空 kind 明确拒绝，不静默降级', () => {
  const t = mk();
  assert.equal(t.issue({ kind: 'tab.open', risk: 'whatever' }).code, CODE.BAD_RISK);
  assert.equal(t.issue({ kind: '', params: {} }).code, CODE.BAD_KIND);
  assert.equal(t.issue({ kind: 'tab.open' }).ok, true, '没给 params 按空对象签，不抛异常');
});

test('AT-14 未知通道拒收，且失败不消耗票', () => {
  const t = mk();
  const r = issueOne(t);
  assert.equal(t.consume(r.ticket.id, { channel: 'carrier-pigeon', sessionId: 's1' }).code,
    CODE.BAD_CHANNEL);
  assert.equal(t.consume(r.ticket.id, { sessionId: 's1' }).ok, true);
});
