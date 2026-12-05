/* 主动开口事件驱动改造的验收契约（2026-11-14，审查报告第 1 + 3 条）
 *
 * 要锁死的核心行为：触发源从「安静了多久」换成「此刻发生了什么」。
 *   · 刚交互过（awayMs=0）时，高价值内容事件仍能投放，普通 time.tick 仍被拦；
 *   · 事件型的 value / interruption 完全不看 awayMs，ambient 仍看；
 *   · 事件新鲜度会衰减；深夜 / 免打扰 / 刚说过话等硬闸一个不松；
 *   · 同一件事刚说过会被 cooldown 拦下，且拦在 M4 之前（不扣预算）；
 *   · 桥侧事件端点复用既有 M4 decision，不重跑导致预算双扣。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createLifeProactivity, senseTime, MODE, EVENT } from '../lifeProactivity.mjs';
import {
  createConsequenceModel, AMBIENT_EVENTS, EVENT_FRESH_MS, REASON, VERDICT,
} from '../consequenceModel.mjs';
import { createDigitalLife } from '../digitalLife.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const HOST = Object.freeze({
  consent: true, reversible: true, proportionate: true, userControl: true,
  frozen: false, hidden: false, userState: 'idle',
});
const DAY = new Date(2026, 10, 14, 13, 0, 0).getTime();
const NIGHT = new Date(2026, 10, 14, 2, 0, 0).getTime();
const MIN = 60 * 1000;

/** 与桥里同构的真实链路：M4+M5 判定链 + 后果预测 + GRANT + auto。 */
function rig(at = DAY) {
  const life = createDigitalLife();
  const cm = createConsequenceModel({ clock: () => at });
  const p = createLifeProactivity({
    chain: (e, ctx) => life.chain(e, ctx),
    predict: (e, ctx) => cm.forecast({
      event: e, at: ctx.at, sense: ctx.sense, userState: ctx.userState,
      freshnessMs: ctx.freshnessMs, decisionRequired: ctx.decisionRequired,
    }),
    clock: () => at,
  });
  p.issueGrant({ actor: 'host', ttlMs: 3600000 });
  assert.equal(p.setMode(MODE.AUTO).ok, true);
  p.noteActivity(at);
  return { p, cm, life };
}

test('刚交互过（awayMs=0）：任务完成能开口，普通节律 tick 仍被拦', () => {
  const { p } = rig();
  const tick = p.tick({ at: DAY, value: 0.381 }, HOST);
  assert.equal(tick.candidates.some((c) => c && c.emitted), false,
    '用户刚说完话，ambient 节律不该插嘴');

  const done = p.observe({ event: EVENT.DONE, at: DAY, source: 'task.done', freshnessMs: 0 }, HOST);
  assert.equal(done.candidate.emitted, true,
    '刚发生的高价值事件，不该因为「没空闲够」就永远说不出来');
  assert.equal(done.candidate.source, 'task.done', '候选要能回答「因为哪件事开口」');
  assert.equal(done.candidate.generatedText, false);
  assert.equal(done.candidate.modelCalls, 0);
  assert.equal(p.drainPending().count, 1);
});

test('事件型口径与 awayMs 无关；ambient 仍随 awayMs 变化', () => {
  const cm = createConsequenceModel({ clock: () => DAY });
  const s0 = senseTime(DAY, DAY);
  const s20 = senseTime(DAY, DAY - 20 * MIN);
  const a = cm.forecast({ event: 'task.done', sense: s0, at: DAY, freshnessMs: 0 });
  const b = cm.forecast({ event: 'task.done', sense: s20, at: DAY, freshnessMs: 0 });
  assert.equal(a.eventDriven, true);
  assert.equal(a.awayMsUsed, false);
  assert.equal(a.value, b.value, '事件价值不该被「离开多久」改动');
  assert.equal(a.interruption, b.interruption, '事件打断成本不该被「离开多久」改动');

  const t0 = cm.forecast({ event: 'time.tick', sense: s0, at: DAY });
  const t20 = cm.forecast({ event: 'time.tick', sense: s20, at: DAY });
  assert.equal(t0.eventDriven, false);
  assert.notEqual(t0.interruption, t20.interruption, 'ambient 曲线必须保持原样');
  assert.ok(AMBIENT_EVENTS.includes('time.tick'));
});

test('事件过期后价值回落、成本上升；深夜与免打扰仍硬压', () => {
  const cm = createConsequenceModel({ clock: () => DAY });
  const s = senseTime(DAY, DAY);
  const fresh = cm.forecast({ event: 'task.done', sense: s, at: DAY, freshnessMs: 0 });
  const stale = cm.forecast({ event: 'task.done', sense: s, at: DAY, freshnessMs: EVENT_FRESH_MS });
  assert.ok(fresh.value > stale.value, '事过境迁，价值该回落');
  assert.ok(fresh.interruption < stale.interruption, '事过境迁再提，打扰感该上升');

  const night = cm.forecast({ event: 'task.done', sense: senseTime(NIGHT, NIGHT),
    at: NIGHT, freshnessMs: 0 });
  assert.equal(night.verdict, VERDICT.HOLD);
  assert.equal(night.reason, REASON.QUIET, '深夜不因「有正事」就破例');
  const dnd = cm.forecast({ event: 'task.done', sense: s, at: DAY,
    userState: 'focus', freshnessMs: 0 });
  assert.equal(dnd.verdict, VERDICT.HOLD);
  assert.equal(dnd.reason, REASON.DND);
});

test('情绪小变化仍不足以打断，避免「有事就刷屏」', () => {
  const cm = createConsequenceModel({ clock: () => DAY });
  const f = cm.forecast({ event: 'affect.mood-shift', sense: senseTime(DAY, DAY),
    at: DAY, freshnessMs: 0 });
  assert.ok(f.value - 0.6 * f.interruption < 0.35,
    '低先验的情绪波动不该越过 M4 阈值');
});

test('刚投放过 / 同一件事重复：冷却在 M4 之前拦下，不消耗预算', () => {
  const { p, life } = rig();
  const first = p.observe({ event: EVENT.DONE, at: DAY, source: 'task.done', freshnessMs: 0 }, HOST);
  assert.equal(first.candidate.emitted, true);
  const budgetAfterFirst = life.snapshot().timing.budgetLeft;

  const again = p.observe({ event: EVENT.DONE, at: DAY + 1000,
    source: 'task.done', freshnessMs: 0 }, HOST);
  assert.equal(again.cooled, true);
  assert.equal(again.candidate.emitted, false);
  assert.equal(again.candidate.reason, 'event-cooldown');
  assert.equal(again.decision, null, '冷却必须拦在 M4 之前');
  assert.equal(life.snapshot().timing.budgetLeft, budgetAfterFirst,
    '被冷却拦下的候选不许扣 ambient 预算');
  assert.equal(p.drainPending().count, 1, '不重复投放');
});

test('冷却只在真的投放过之后生效，被政策拦下的尝试不占用窗口', () => {
  const { p } = rig();
  const blocked = p.observe({ event: EVENT.DONE, at: DAY, source: 'task.done', freshnessMs: 0 },
    { ...HOST, consent: false });
  assert.equal(blocked.candidate.emitted, false);
  const ok = p.observe({ event: EVENT.DONE, at: DAY + 1000,
    source: 'task.done', freshnessMs: 0 }, HOST);
  assert.equal(ok.cooled, undefined, '一次误拦不该让整件事再也说不出来');
  assert.equal(ok.candidate.emitted, true);
});

test('桥侧事件端点复用 M4 decision，不重跑造成预算双扣', () => {
  const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
  const at = bridge.indexOf('url.pathname === "/api/companion/life/event"');
  assert.ok(at > 0, '找不到事件端点');
  const seg = bridge.slice(at, at + 4200);  // 2026-12-05：这段多了触摸分流 + speechShape 参数，窗口再加宽
  assert.equal((seg.match(/digitalLife\.chain\(/g) || []).length, 1,
    '同一个请求里 M4 判定只能跑一次');
  assert.match(seg, /chainDecision:\s*chainResult/, '必须把已有 decision 交给 observe 复用');
  assert.match(seg, /noteLifeEvent\(/, '事件端点必须接到主动开口候选队列');
  assert.equal((seg.match(/EXTERNAL_LIFE_EVENT/g) || []).length >= 1, true);
});

test('宿主内部事件总线只认白名单枚举，且 HTTP 端点不映射开场问候', () => {
  const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
  assert.match(bridge, /const LIFE_EVENT_KIND = Object\.freeze\(\{/);
  assert.match(bridge, /noteLifeEvent\('user\.return'/);
  assert.match(bridge, /noteLifeEvent\("thread\.due"/);
  const ext = bridge.slice(bridge.indexOf('const EXTERNAL_LIFE_EVENT'),
    bridge.indexOf('const RETURN_AFTER_MS'));
  assert.equal(ext.includes("'session.greet'"), false,
    '开场问候不是「观察到的事件」，不该污染主动开口账本');
});

/* ── 领取延迟（审查报告第 5 条）────────────────────────────────────────────
 * 前沿口径：人类轮次间隔 ≈200ms，靠「提前规划」而非事后反应；
 * SSE 投递 ≈RTT，轮询是 interval/2 + RTT，生产实现收敛到「SSE 为主 + 2s 兜底」。
 * 这里锁死：候选一投放就推信号、推的只有信号、前端有 SSE 订阅且兜底 ≤2s。 */
test('低延迟领取：投放即推 SSE 信号，且信号里不带任何文本', () => {
  const bridge = fs.readFileSync(path.join(ROOT, 'bridge.mjs'), 'utf8');
  const creation = bridge.slice(bridge.indexOf('const proactivity = createLifeProactivity('),
    bridge.indexOf('const sayQueue'));
  assert.match(creation, /eventSink:/, '所有投放路径都必须经过统一通知');
  assert.match(creation, /notifyProactive\(\)/);
  const notify = bridge.slice(bridge.indexOf('function notifyProactive()'),
    bridge.indexOf('function sseHead('));
  assert.match(notify, /proactive-ready/);
  assert.equal(/text|bubble|utterance/i.test(notify), false,
    '推的只能是「有新候选」信号，文本必须仍走 drain 领取');
  assert.match(bridge, /\/api\/companion\/life\/proactivity\/stream/,
    '要有常驻 SSE 端点');
  assert.match(bridge, /restQueue\.length > 4[\s\S]{0,200}notifyProactive\(\)/,
    'restQueue 旁路也要推，否则休息提醒仍要等轮询');
});

test('前端 SSE 为主、2 秒轮询兜底；30 秒轮询不许回来', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'desktop', 'companionMode.js'), 'utf8');
  assert.match(ui, /new EventSource\(url\)/);
  assert.match(ui, /proactive-ready/);
  assert.match(ui, /setInterval\(proactiveTick,\s*2000\)/,
    'SSE 断线时要有 2 秒兜底，不能只剩一条没备份的推送');
  assert.equal(/setInterval\(proactiveTick,\s*30000\)/.test(ui), false,
    '30 秒轮询平均等 15 秒，与「适时开口」冲突');
  assert.match(ui, /ensureToken/, 'EventSource 不能带自定义头，必须先取 query token');
});
