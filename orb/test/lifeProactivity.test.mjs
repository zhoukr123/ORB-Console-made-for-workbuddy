import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLifeProactivity, senseTime, MODE, GRANT_SCOPE, EVENT, EVENT_IDS, DENY,
} from '../lifeProactivity.mjs';

const HOST = { consent: true, reversible: true, proportionate: true, userControl: true,
  frozen: false, hidden: false, userState: 'idle' };

/* 模拟宿主注入的 M4 + M5 判定链：默认放行，返回白名单模板文本。 */
function chain(emit = true) {
  return () => ({ decision: { emit, reason: emit ? 'value-pass' : 'low-value' },
    text: emit ? '在呢' : null, admitted: emit });
}

test('常驻但默认 observe：tick 产候选，emitted 恒 false，不编造离线叙事', () => {
  const p = createLifeProactivity({ chain: chain(true), clock: () => 1000000 });
  const r = p.tick({ at: 1000000 }, HOST);
  assert.equal(r.ok, true);
  assert.ok(r.candidates.length >= 1);
  for (const c of r.candidates) {
    assert.equal(c.emitted, false);
    assert.equal(c.shadow, true);
    assert.equal(c.generatedText, false);
    assert.equal(c.modelCalls, 0);
    assert.equal(c.narrative, false);
    assert.equal(c.replay, false);
  }
  assert.equal(p.snapshot().autoEmit, false);
  assert.equal(p.snapshot().emitted, 0);
});

test('未签发 GRANT 时 setMode(auto) 明确拒绝，默认 fail-closed', () => {
  const p = createLifeProactivity({ chain: chain(true) });
  const r = p.setMode(MODE.AUTO);
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_GRANT);
  assert.equal(p.snapshot().mode, MODE.OBSERVE);
});

test('GRANT 只能宿主签发；能力面永不签发、scope 越界拒绝', () => {
  const p = createLifeProactivity({ chain: chain(true), actor: 'host' });
  assert.equal(p.issueGrant({ actor: 'web' }).ok, false);
  assert.equal(p.issueGrant({ actor: 'host', scope: 'file.write' }).code, DENY.GRANT_SCOPE);
  const g = p.issueGrant({ actor: 'host', ttlMs: 60000 });
  assert.equal(g.ok, true);
  assert.equal(g.grant.scope, GRANT_SCOPE.AMBIENT_SPEAK);
  assert.equal(Object.values(g.grant.capabilities).some(Boolean), false);
  assert.equal(p.snapshot().capabilityGrantsIssued, false);
});

test('签发有效 GRANT 后 auto 才放行；投放的是模板文本，零模型零写盘零外发', () => {
  let t = 1000;
  const p = createLifeProactivity({ chain: chain(true), clock: () => t });
  p.issueGrant({ actor: 'host', ttlMs: 60000 });
  assert.equal(p.setMode(MODE.AUTO).ok, true);
  const r = p.observe({ event: EVENT.MILESTONE, at: t, value: 0.95 }, HOST);
  assert.equal(r.candidate.emitted, true);
  assert.equal(r.candidate.text, '在呢');
  assert.equal(r.candidate.generatedText, false);
  assert.equal(r.candidate.modelCalls, 0);
  assert.equal(r.candidate.writes, 0);
  assert.equal(r.candidate.outbound, 0);
  const d = p.drainPending();
  assert.equal(d.count, 1);
  assert.equal(p.drainPending().count, 0, '领取即出队，不重复投放');
});

test('GRANT 过期 / 撤销 / policyVersion 漂移会被 revalidate 拦下', () => {
  let t = 1000;
  const p = createLifeProactivity({ chain: chain(true), clock: () => t, policyVersion: 'v1' });
  const g = p.issueGrant({ actor: 'host', ttlMs: 5000 });
  assert.equal(p.setMode(MODE.AUTO).ok, true);
  t = 7000;   // 过期
  assert.equal(p.hasActiveGrant(t), false);
  assert.equal(p.observe({ event: EVENT.DONE, at: t, value: 0.9 }, HOST).candidate.emitted, false);
  const d = p.drainPending();
  assert.equal(d.count, 0);

  const p2 = createLifeProactivity({ chain: chain(true), clock: () => t, policyVersion: 'v1' });
  const g2 = p2.issueGrant({ actor: 'host', ttlMs: 60000 });
  p2.setMode(MODE.AUTO);
  p2.revokeGrant(g2.grant.id);
  assert.equal(p2.observe({ event: EVENT.DONE, at: t, value: 0.9 }, HOST).candidate.emitted, false);
  assert.equal(g.grant.policyVersion, 'v1');
});

test('专注 / 免打扰 / 静默在场 / 急停一律不 emit，且不补发', () => {
  const p = createLifeProactivity({ chain: chain(true), clock: () => 1000 });
  p.issueGrant({ actor: 'host', ttlMs: 60000 });
  p.setMode(MODE.AUTO);
  for (const f of [
    { ...HOST, userState: 'focus' }, { ...HOST, userState: 'dnd' },
    { ...HOST, hidden: true }, { ...HOST, frozen: true },
  ]) {
    const r = p.observe({ event: EVENT.DONE, value: 0.99, at: 1000 }, f);
    assert.equal(r.candidate.emitted, false);
    assert.equal(r.candidate.replay, false);
  }
  assert.equal(p.drainPending().count, 0);
});

test('政策四字段只认显式 true：字符串 / 缺字段 / false 一律拒绝', () => {
  const p = createLifeProactivity({ chain: chain(true), clock: () => 1000 });
  p.issueGrant({ actor: 'host', ttlMs: 60000 });
  p.setMode(MODE.AUTO);
  for (const bad of [
    { ...HOST, consent: 'true' }, { ...HOST, reversible: false },
    { ...HOST, proportionate: 1 }, { ...HOST, userControl: null },
  ]) {
    assert.equal(p.observe({ event: EVENT.DONE, value: 0.99, at: 1000 }, bad).candidate.emitted, false);
  }
  assert.equal(p.observe({ event: EVENT.DONE, value: 0.99, at: 1000 }, HOST).candidate.emitted, true);
});

test('未知事件 fail-closed；没有判定链也 fail-closed', () => {
  const p = createLifeProactivity({ chain: chain(true) });
  assert.equal(p.observe({ event: 'http.injected' }, HOST).code, DENY.BAD_EVENT);
  const bare = createLifeProactivity({});
  const r = bare.observe({ event: EVENT.DONE, value: 0.99 }, HOST);
  assert.equal(r.candidate.wouldEmit, false);
  assert.ok(EVENT_IDS.includes(EVENT.TICK));
});

test('时间感只给结构事实：时段 / 离开时长，深夜提高打断成本，绝不产生叙事', () => {
  const noon = new Date(2026, 10, 11, 13, 0, 0).getTime();
  const night = new Date(2026, 10, 11, 2, 0, 0).getTime();
  assert.equal(senseTime(noon, noon).period, 'day');
  assert.equal(senseTime(night, night).quiet, true);
  assert.equal(senseTime(night, night).narrative, false);
  assert.equal(senseTime(noon, noon - 60000).awayMs, 60000);
});

test('tick 挂既有节律、未新增定时器；noteActivity 重置离开时长', () => {
  let t = new Date(2026, 10, 11, 13, 0, 0).getTime();
  const p = createLifeProactivity({ chain: chain(true), clock: () => t });
  assert.equal(p.snapshot().timerAdded, false);
  assert.equal(p.snapshot().resident, true);
  p.tick({ at: t }, HOST);
  t += 3600000;
  const r = p.tick({ at: t }, HOST);
  assert.equal(r.sense.awayMs, 3600000);
  p.noteActivity(t);
  assert.equal(p.tick({ at: t + 1000 }, HOST).sense.awayMs, 1000);
  assert.ok(p.snapshot().ticks >= 3);
});

/* 回归（2026-11-13）：主动开口「除了第一句再不说话」。
   旧 tick 把打断成本写死 0.5、价值原样继承默认情绪的 0.381，
   score = 0.381 - 0.6*0.5 = 0.081，恒低于阈值 0.35 —— 5 分钟 tick 一句都出不来，
   只剩开场 session.greet（value 0.9）能过。这里用**真实 gateway（digitalLife.chain）**
   而非测试替身，锁死「久离日间开口 / 刚交互不开口 / 深夜不开口」三条行为。 */
test('tick 数值：久离日间会开口，刚交互与深夜不开口（真实 M4 判定链）', async () => {
  const { createDigitalLife } = await import('../digitalLife.mjs');
  const life = createDigitalLife();
  const realChain = (e, ctx) => life.chain(e, ctx);
  const host = HOST;
  const day = new Date(2026, 10, 11, 13, 0, 0).getTime();
  const DEFAULT_VALUE = 0.381;   // 默认情绪经 proactivityValue() 的实际值

  // 日间、刚交互（away≈0）：不应打断
  {
    let t = day;
    const p = createLifeProactivity({ chain: realChain, clock: () => t });
    p.issueGrant({ actor: 'host', ttlMs: 3600000 });
    p.setMode(MODE.AUTO);
    p.noteActivity(t);
    const r = p.tick({ at: t, value: DEFAULT_VALUE }, host);
    assert.equal(r.candidates.some((c) => c.emitted), false, '刚交互不应主动开口');
  }

  // 日间、久离 15 分钟：应开口（旧实现此处恒为 false）
  {
    let t = day;
    const p = createLifeProactivity({ chain: realChain, clock: () => t });
    p.issueGrant({ actor: 'host', ttlMs: 3600000 });
    p.setMode(MODE.AUTO);
    p.noteActivity(t);
    t = day + 15 * 60 * 1000;
    const r = p.tick({ at: t, value: DEFAULT_VALUE }, host);
    assert.equal(r.candidates.some((c) => c.emitted), true, '久离日间应主动开口');
    assert.equal(p.drainPending().count, 1, '开口内容进待领取队列');
  }

  // 深夜、久离 15 分钟：仍不应打扰
  {
    const night = new Date(2026, 10, 11, 2, 0, 0).getTime();
    let t = night;
    const p = createLifeProactivity({ chain: realChain, clock: () => t });
    p.issueGrant({ actor: 'host', ttlMs: 3600000 });
    p.setMode(MODE.AUTO);
    p.noteActivity(t);
    t = night + 15 * 60 * 1000;
    const r = p.tick({ at: t, value: DEFAULT_VALUE }, host);
    assert.equal(r.candidates.some((c) => c.emitted), false, '深夜不打扰');
  }
});
