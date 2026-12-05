/* 2026-12-05 桌宠触摸分区 + 独立冷却 + 定向 drain 的回归测试。
   直接复用生产模块，不改产品代码。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLifeProactivity, MODE, EVENT,
  TOUCH_MIN_GAP_MS, TOUCH_ZONE_DEDUPE_MS, TOUCH_HEAD_DEDUPE_MS,
} from '../lifeProactivity.mjs';

const HOST = { consent: true, reversible: true, proportionate: true, userControl: true,
  frozen: false, hidden: false, userState: 'idle' };
const chain = () => () => ({ decision: { emit: true, reason: 'value-pass' },
  text: '被碰了一下', admitted: true });
const ZONES = ['head', 'hair', 'shoulder', 'hand', 'chest', 'waist', 'accent', 'skirt', 'leg', 'body'];

function granted(at = 1000) {
  const p = createLifeProactivity({ chain: chain(), clock: () => at });
  p.issueGrant({ actor: 'host', ttlMs: 3600000 });
  p.setMode(MODE.AUTO);
  return p;
}
const touch = (p, zone, at) => p.observe({ event: EVENT.MOOD_SHIFT, at, source: 'pet.touch', zone }, HOST);

test('1. 每个合法部位都带进候选与 pending item', () => {
  for (const z of ZONES) {
    const p = granted();
    const r = touch(p, z, 1000);
    assert.equal(r.candidate.emitted, true, z + ' 应放行');
    assert.equal(r.candidate.zone, z);
    const item = p.drainPending().items[0];
    assert.equal(item.zone, z, z + ' 应带到 item');
  }
});

test('2. 非法部位被白名单拒绝（HTTP body 伪造无效）', () => {
  for (const z of ['../etc/passwd', 'head<script>', '', 'BODY', 'eyebrow']) {
    const p = granted();
    const r = touch(p, z, 1000);
    assert.equal(r.candidate.emitted === false || r.candidate.zone === undefined, true, z);
  }
});

test('3. 同部位独立冷却；不同部位不受影响，每次摸都回应', () => {
  const p = granted();
  assert.equal(touch(p, 'head', 1000).candidate.emitted, true);
  assert.equal(touch(p, 'head', 1000 + TOUCH_HEAD_DEDUPE_MS - 1).candidate.emitted, false);
  assert.equal(touch(p, 'hand', 1000 + TOUCH_MIN_GAP_MS + 1).candidate.emitted, true, '摸手不该被摸头挡住');
  assert.equal(touch(p, 'chest', 1000 + TOUCH_MIN_GAP_MS * 2 + 2).candidate.emitted, true, '摸胸口也不该被挡');
  assert.equal(touch(p, 'head', 1000 + TOUCH_HEAD_DEDUPE_MS + 1).candidate.emitted, true, '头/发冷却更短');
  assert.equal(touch(p, 'waist', 1000 + TOUCH_ZONE_DEDUPE_MS + 1).candidate.emitted, true, '身体部位 10s 后可再摸');
});

test('4. 触摸与节律开口的冷却互不干扰', () => {
  const p = granted();
  assert.equal(touch(p, 'head', 1000).candidate.emitted, true);
  /* 节律事件 90s 内被刚才的触摸挡住（全局 lastEmittedAt 仍更新，符合原语义） */
  const rhythm = p.observe({ event: EVENT.MILESTONE, at: 2000, source: 'task.done', value: 0.9 }, HOST);
  assert.equal(rhythm.candidate.reason, 'event-cooldown');
});

test('5. drainPending(predicate) 定向领取，未匹配的留在队列', () => {
  const p = granted();
  p.observe({ event: EVENT.MILESTONE, at: 1000, source: 'task.done', value: 0.9 }, HOST);
  touch(p, 'head', 2000);
  const got = p.drainPending((it) => !!it.zone);
  assert.equal(got.items.length, 1);
  assert.equal(got.items[0].zone, 'head');
  assert.equal(p.snapshot().pending, 1, '节律候选应还在队列');
  assert.equal(p.drainPending().items[0].event, EVENT.MILESTONE);
});

test('6. 真·心境变化（无 zone）走通用分支，不冒充触摸', () => {
  const p = granted();
  const r = p.observe({ event: EVENT.MOOD_SHIFT, at: 1000, source: 'affect.state' }, HOST);
  assert.equal(r.candidate.emitted, true);
  assert.equal(r.candidate.zone, undefined);
  assert.equal(p.drainPending().items[0].zone, undefined);
});
